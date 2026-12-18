// Private prototypes (DESIGN §18): the master password, the sessions it opens, and each prototype's builds.
// The password is kept only as a scrypt hash. A session is a random token in an HttpOnly cookie, stored hashed.
import { createHash, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import type { Db } from '../db.js';

export const SESSION_DAYS = 30;
export const KEEP_VERSIONS = 3;
/** Lower-case letters, digits and dashes; these are taken by the site's own paths. */
export const SLUG = /^[a-z0-9][a-z0-9-]{1,39}$/;
const RESERVED = new Set(['api', 'ws', 'enter', 'leave', 'robots.txt', 'favicon.ico', '_gtx']);

export const validSlug = (slug: string) => SLUG.test(slug) && !RESERVED.has(slug);
const sha = (text: string) => createHash('sha256').update(text).digest('hex');

export interface ProtoRow {
  slug: string;
  title: string;
  repo: string;
  repo_id: string;
  version: number;
  isolated: number;
  hidden: number;
  created_at: string;
  updated_at: string;
}

export function hashPassword(password: string): string {
  const salt = randomBytes(16);
  const hash = scryptSync(password, salt, 32, { N: 16384, r: 8, p: 1 });
  return `scrypt$${salt.toString('base64')}$${hash.toString('base64')}`;
}

export function passwordMatches(password: string, stored: string | null): boolean {
  if (!stored) return false;
  const [kind, salt, hash] = stored.split('$');
  if (kind !== 'scrypt' || !salt || !hash) return false;
  const want = Buffer.from(hash, 'base64');
  const got = scryptSync(password, Buffer.from(salt, 'base64'), want.length, { N: 16384, r: 8, p: 1 });
  return timingSafeEqual(want, got);
}

export function protoStore(db: Db, now: () => Date) {
  const settings = () =>
    db.prepare('SELECT password_hash, password_set_at FROM proto_settings WHERE id = 1').get() as {
      password_hash: string | null;
      password_set_at: string | null;
    };

  return {
    settings,

    /** A new password signs everyone out. */
    setPassword(password: string) {
      db.prepare('UPDATE proto_settings SET password_hash = ?, password_set_at = ? WHERE id = 1').run(
        hashPassword(password),
        now().toISOString(),
      );
      db.prepare('DELETE FROM proto_sessions').run();
    },

    signOutEveryone() {
      return Number(db.prepare('DELETE FROM proto_sessions').run().changes);
    },

    checkPassword(password: string) {
      return passwordMatches(password, settings().password_hash);
    },

    /** Opens a session; returns the raw token for the cookie. */
    openSession(name: string): string {
      const token = randomBytes(32).toString('base64url');
      const at = now();
      db.prepare('DELETE FROM proto_sessions WHERE expires_at < ?').run(at.toISOString());
      db.prepare('INSERT INTO proto_sessions (hash, name, created_at, expires_at) VALUES (?, ?, ?, ?)').run(
        sha(token),
        name,
        at.toISOString(),
        new Date(at.getTime() + SESSION_DAYS * 86_400_000).toISOString(),
      );
      return token;
    },

    session(token: string | undefined): { name: string } | null {
      if (!token) return null;
      const row = db.prepare('SELECT name, expires_at FROM proto_sessions WHERE hash = ?').get(sha(token)) as
        | { name: string; expires_at: string }
        | undefined;
      return row && row.expires_at > now().toISOString() ? { name: row.name } : null;
    },

    closeSession(token: string | undefined) {
      if (token) db.prepare('DELETE FROM proto_sessions WHERE hash = ?').run(sha(token));
    },

    sessionCount() {
      return (db.prepare('SELECT COUNT(*) AS n FROM proto_sessions WHERE expires_at > ?').get(now().toISOString()) as { n: number }).n;
    },

    /** A new upload key; the raw key is returned once and only its hash is kept. */
    makeKey(label: string): { id: number; key: string } {
      const key = `gtxk_${randomBytes(32).toString('base64url')}`;
      const id = Number(
        db.prepare('INSERT INTO proto_keys (label, hash, created_at) VALUES (?, ?, ?)').run(label, sha(key), now().toISOString()).lastInsertRowid,
      );
      return { id, key };
    },

    /** The live key this is, marked as used; null for an unknown or revoked key. */
    useKey(key: string): { id: number; label: string } | null {
      const row = db.prepare('SELECT id, label FROM proto_keys WHERE hash = ? AND revoked_at IS NULL').get(sha(key)) as
        | { id: number; label: string }
        | undefined;
      if (row) db.prepare('UPDATE proto_keys SET last_used_at = ? WHERE id = ?').run(now().toISOString(), row.id);
      return row ?? null;
    },

    keys() {
      return db.prepare('SELECT id, label, created_at, last_used_at FROM proto_keys WHERE revoked_at IS NULL ORDER BY id').all() as unknown as {
        id: number;
        label: string;
        created_at: string;
        last_used_at: string | null;
      }[];
    },

    revokeKey(id: number) {
      return Number(db.prepare('UPDATE proto_keys SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL').run(now().toISOString(), id).changes) > 0;
    },

    find(slug: string): ProtoRow | null {
      return (db.prepare('SELECT * FROM protos WHERE slug = ?').get(slug) as unknown as ProtoRow | undefined) ?? null;
    },

    /** Prototypes with a build; hidden ones only for admin. */
    list(includeHidden = false): ProtoRow[] {
      return db
        .prepare(`SELECT * FROM protos WHERE version > 0 ${includeHidden ? '' : 'AND hidden = 0'} ORDER BY updated_at DESC`)
        .all() as unknown as ProtoRow[];
    },

    versions(slug: string) {
      return db
        .prepare('SELECT version, sha, ref, files, bytes, uploaded_at FROM proto_versions WHERE slug = ? ORDER BY version DESC')
        .all(slug) as unknown as { version: number; sha: string | null; ref: string | null; files: number; bytes: number; uploaded_at: string }[];
    },

    /** Records a new build as current; returns the versions to delete from disk (all but the newest KEEP_VERSIONS). */
    addVersion(
      p: { slug: string; title: string; repo: string; repo_id: string; isolated: boolean; sha: string | null; ref: string | null },
      version: number,
      files: number,
      bytes: number,
    ): number[] {
      const at = now().toISOString();
      db.exec('BEGIN');
      try {
        db.prepare(
          `INSERT INTO protos (slug, title, repo, repo_id, version, isolated, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT (slug) DO UPDATE SET title = excluded.title, repo = excluded.repo, version = excluded.version,
             isolated = excluded.isolated, updated_at = excluded.updated_at`,
        ).run(p.slug, p.title, p.repo, p.repo_id, version, p.isolated ? 1 : 0, at, at);
        db.prepare('INSERT INTO proto_versions (slug, version, sha, ref, files, bytes, uploaded_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(
          p.slug, version, p.sha, p.ref, files, bytes, at,
        );
        const old = (db.prepare('SELECT version FROM proto_versions WHERE slug = ? ORDER BY version DESC').all(p.slug) as { version: number }[])
          .slice(KEEP_VERSIONS)
          .map((r) => r.version);
        for (const v of old) db.prepare('DELETE FROM proto_versions WHERE slug = ? AND version = ?').run(p.slug, v);
        db.exec('COMMIT');
        return old;
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },

    /** The next version number: never reused, even after a delete of the prototype's newest build. */
    nextVersion(slug: string): number {
      const row = db.prepare('SELECT MAX(version) AS v FROM proto_versions WHERE slug = ?').get(slug) as { v: number | null };
      const cur = this.find(slug)?.version ?? 0;
      return Math.max(row.v ?? 0, cur) + 1;
    },

    setHidden(slug: string, hidden: boolean) {
      return Number(db.prepare('UPDATE protos SET hidden = ? WHERE slug = ?').run(hidden ? 1 : 0, slug).changes) > 0;
    },

    remove(slug: string) {
      return Number(db.prepare('DELETE FROM protos WHERE slug = ?').run(slug).changes) > 0;
    },
  };
}

export type ProtoStore = ReturnType<typeof protoStore>;
