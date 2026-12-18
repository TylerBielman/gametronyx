// proto.gametronyx.com (DESIGN §18): private prototypes behind one master password, with a match relay.
//   GET  /                 password page, or the list of prototypes once signed in
//   POST /enter            name + password → session cookie (30 days)
//   GET  /leave            sign out
//   GET  /<slug>/…         the prototype's current build (signed in)
//   GET  /api/me           { name } of the signed-in player
//   WS   /ws/<slug>?room=  the match relay (signed in, same origin)
//   POST /api/upload/<slug>  a build as .tar.gz, from a GitHub Actions run in one of Tyler's repos (OIDC)
//   /api/admin/…           Admin → Prototypes on gametronyx.com (a Gametronyx admin's token)
// In production every route is tied to the proto host, so scores.gametronyx.com never serves them.
import websocket from '@fastify/websocket';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import type { Player } from '../accounts.js';
import { SlidingWindow } from '../ratelimit.js';
import { findFile, readStream, unpack } from './files.js';
import type { Verify } from './oidc.js';
import { listPage, notFoundPage, passwordPage } from './pages.js';
import type { Relay } from './relay.js';
import { ROOM } from './relay.js';
import { SESSION_DAYS, validSlug, type ProtoStore } from './store.js';

const COOKIE = 'gtx_proto';
export const MAX_UPLOAD = 200 * 1024 * 1024;
export const MIN_PASSWORD = 8;

export interface ProtoRouteOptions {
  /** The host these routes answer on (proto.gametronyx.com). Null answers on any host: the local dev server. */
  host: string | null;
  /** Builds go in <dataDir>/protos. */
  dataDir: string;
  store: ProtoStore;
  relay: Relay;
  verify: Verify;
  admin: (request: FastifyRequest, reply: FastifyReply) => Promise<Player | null>;
  now: () => Date;
  /** The local dev server: one prototype from a folder, no password, no uploads. */
  dev?: { slug: string; dir: string; title: string };
}

function cookie(request: FastifyRequest, name: string): string | undefined {
  for (const part of (request.headers.cookie ?? '').split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) return decodeURIComponent(v.join('='));
  }
  return undefined;
}

/** A path on this site to go to after the password; anything else goes home. */
export const safeNext = (next: unknown) =>
  typeof next === 'string' && /^\/(?![/\\])[^\s\\]*$/.test(next) && next.length < 300 ? next : '/';

const html = (reply: FastifyReply, code: number, body: string) =>
  reply.code(code).header('content-type', 'text/html; charset=utf-8').header('cache-control', 'no-store').header('x-robots-tag', 'noindex').send(body);

export async function protoRoutes(app: FastifyInstance, o: ProtoRouteOptions) {
  const { store, relay, now, dev } = o;
  const C = o.host ? { constraints: { host: o.host } } : {};
  const tries = new SlidingWindow(10, 15 * 60_000, () => now().getTime());
  const uploads = new SlidingWindow(30, 60 * 60_000, () => now().getTime());
  const busy = new Set<string>();
  const buildsDir = join(o.dataDir, 'protos');

  await app.register(websocket, { options: { maxPayload: 256 * 1024 } });

  await app.register(async (scope) => {
    // The playtest routes already parse forms (as the raw string) on the box; /enter takes either.
    if (!scope.hasContentTypeParser('application/x-www-form-urlencoded'))
      scope.addContentTypeParser('application/x-www-form-urlencoded', { parseAs: 'string', bodyLimit: 4096 }, (_req, body, done) => done(null, body));
    scope.addContentTypeParser(['application/gzip', 'application/x-gzip', 'application/octet-stream'], { parseAs: 'buffer', bodyLimit: MAX_UPLOAD }, (_req, body, done) =>
      done(null, body),
    );

    const who = (request: FastifyRequest): { name: string } | null => {
      if (dev) return { name: 'Player' };
      return store.session(cookie(request, COOKIE));
    };

    scope.get('/robots.txt', C, async (_request, reply) => reply.type('text/plain').send('User-agent: *\nDisallow: /\n'));

    scope.get<{ Querystring: { next?: string } }>('/', C, async (request, reply) => {
      const me = who(request);
      if (!me) return html(reply, 200, passwordPage({ next: safeNext(request.query.next), ready: Boolean(store.settings().password_hash) }));
      const protos = dev
        ? [{ slug: dev.slug, title: dev.title, version: 1, updated_at: now().toISOString() } as never]
        : store.list();
      return html(reply, 200, listPage({ name: me.name, protos }));
    });

    scope.post<{ Body: string | Record<string, string> | undefined }>('/enter', C, async (request, reply) => {
      const body: Record<string, string> =
        typeof request.body === 'string' ? Object.fromEntries(new URLSearchParams(request.body)) : (request.body ?? {});
      const next = safeNext(body.next);
      const name = String(body.name ?? '').replace(/\s+/g, ' ').trim().slice(0, 24);
      const ready = Boolean(store.settings().password_hash);
      const again = (error: string, code = 400) => html(reply, code, passwordPage({ next, error, name, ready }));
      if (!ready) return again('Prototypes aren’t open yet.', 403);
      if (!name) return again('Type your name.');
      const wait = tries.take(`ip:${request.ip}`);
      if (wait) return again(`Too many tries. Wait ${Math.ceil(wait / 60)} minutes and try again.`, 429);
      if (!store.checkPassword(String(body.password ?? ''))) return again('That password isn’t right.', 401);
      const token = store.openSession(name);
      const secure = request.protocol === 'https' ? '; Secure' : '';
      return reply
        .header('set-cookie', `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_DAYS * 86400}${secure}`)
        .redirect(next, 303);
    });

    scope.get('/leave', C, async (request, reply) => {
      store.closeSession(cookie(request, COOKIE));
      return reply.header('set-cookie', `${COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`).redirect('/', 303);
    });

    scope.get('/api/me', C, async (request, reply) => {
      const me = who(request);
      return me ? { name: me.name } : reply.code(401).send({ detail: 'Not signed in.' });
    });

    // --- the match relay --------------------------------------------------------------------------------------
    scope.get<{ Params: { slug: string }; Querystring: { room?: string; players?: string; rejoin?: string; name?: string } }>(
      '/ws/:slug',
      {
        ...C,
        websocket: true,
        preValidation: async (request, reply) => {
          if (!who(request)) return reply.code(401).send({ detail: 'Not signed in.' });
          // Only pages on this site may open a match with the visitor's cookie.
          const origin = request.headers.origin;
          const ok = dev ? !origin || /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin) : origin === `https://${o.host}`;
          if (!ok) return reply.code(403).send({ detail: 'Wrong origin.' });
          if (!(dev ? request.params.slug === dev.slug : store.find(request.params.slug)?.hidden === 0))
            return reply.code(404).send({ detail: 'No such prototype.' });
          if (!ROOM.test(request.query.room ?? 'main')) return reply.code(400).send({ detail: 'Room names are letters, digits, - and _ (up to 32).' });
        },
      },
      (socket, request) => {
        const me = who(request)!;
        const name = dev ? String(request.query.name ?? '').trim().slice(0, 24) || me.name : me.name;
        const seat = relay.join(
          request.params.slug,
          request.query.room ?? 'main',
          { name, size: Number(request.query.players) || 2, rejoin: request.query.rejoin },
          socket,
        );
        if (!seat) return;
        const ping = setInterval(() => socket.ping(), 25_000);
        socket.on('message', (data: Buffer, isBinary: boolean) => {
          if (!isBinary) seat.message(data.toString('utf8'));
        });
        socket.on('close', () => {
          clearInterval(ping);
          seat.close();
        });
      },
    );

    // --- uploads (GitHub Actions) -------------------------------------------------------------------------------
    if (!dev) {
      scope.post<{ Params: { slug: string } }>('/api/upload/:slug', { ...C, bodyLimit: MAX_UPLOAD }, async (request, reply) => {
        const slug = request.params.slug;
        if (!validSlug(slug))
          return reply.code(400).send({ detail: 'The name in the address must be 2–40 lower-case letters, digits or dashes.' });
        const auth = request.headers.authorization ?? '';
        if (!/^Bearer\s+\S+$/i.test(auth)) return reply.code(401).send({ detail: 'Send your upload key as a Bearer token.' });
        const bearer = auth.replace(/^Bearer\s+/i, '');
        // An upload key from Admin → Prototypes (U40) may publish any prototype; a GitHub OIDC token (A87) only its own.
        let up: { repo: string; repo_id: string; sha: string | null; ref: string | null };
        let byKey = false;
        if (bearer.startsWith('gtxk_')) {
          const key = store.useKey(bearer);
          if (!key) return reply.code(401).send({ detail: 'That upload key isn’t valid (it may have been revoked in Admin → Prototypes).' });
          const q = request.query as { sha?: string };
          up = { repo: `upload key “${key.label}”`, repo_id: `key:${key.id}`, sha: /^[0-9a-f]{7,40}$/.test(q.sha ?? '') ? q.sha! : null, ref: null };
          byKey = true;
        } else {
          const checked = await o.verify(bearer);
          if (!checked.ok) return reply.code(401).send({ detail: checked.detail });
          up = checked.uploader;
        }
        const existing = store.find(slug);
        if (existing && !byKey && existing.repo_id !== up.repo_id)
          return reply.code(409).send({ detail: `“${slug}” belongs to ${existing.repo}. Pick another name, or delete it in Admin → Prototypes.` });
        if (!Buffer.isBuffer(request.body) || request.body.length === 0)
          return reply.code(400).send({ detail: 'Send the build as a .tar.gz body (Content-Type: application/gzip).' });
        const wait = uploads.take(`repo:${up.repo_id}`);
        if (wait) return reply.code(429).header('Retry-After', String(wait)).send({ detail: 'Too many uploads; try again later.' });
        if (busy.has(slug)) return reply.code(409).send({ detail: 'Another upload of this prototype is still running.' });
        busy.add(slug);
        try {
          const version = store.nextVersion(slug);
          const dir = join(buildsDir, slug, String(version));
          const result = await unpack(request.body, dir);
          if (!result.ok) {
            await rm(dir, { recursive: true, force: true });
            return reply.code(400).send({ detail: result.detail });
          }
          const title = result.manifest.title || existing?.title || slug;
          const old = store.addVersion(
            { slug, title, repo: up.repo, repo_id: up.repo_id, isolated: Boolean(result.manifest.isolated), sha: up.sha, ref: up.ref },
            version,
            result.files,
            result.bytes,
          );
          for (const v of old) await rm(join(buildsDir, slug, String(v)), { recursive: true, force: true });
          request.log.info({ slug, version, repo: up.repo, sha: up.sha, files: result.files }, 'prototype uploaded');
          return reply.code(201).send({ slug, version, title, files: result.files, bytes: result.bytes, url: `https://${o.host ?? 'localhost'}/${slug}/` });
        } finally {
          busy.delete(slug);
        }
      });

      // --- admin (gametronyx.com → Admin → Prototypes) ------------------------------------------------------------
      scope.get('/api/admin/protos', C, async (request, reply) => {
        if (!(await o.admin(request, reply))) return reply;
        const s = store.settings();
        return {
          password_set: Boolean(s.password_hash),
          password_set_at: s.password_set_at,
          sessions: store.sessionCount(),
          keys: store.keys(),
          rooms: relay.rooms(),
          protos: store.list(true).map((p) => ({ ...p, isolated: p.isolated === 1, hidden: p.hidden === 1, versions: store.versions(p.slug) })),
        };
      });

      scope.put<{ Body: { password?: unknown } }>('/api/admin/password', C, async (request, reply) => {
        if (!(await o.admin(request, reply))) return reply;
        const password = typeof request.body?.password === 'string' ? request.body.password.trim() : '';
        if (password.length < MIN_PASSWORD) return reply.code(400).send({ detail: `Use at least ${MIN_PASSWORD} characters.` });
        if (password.length > 200) return reply.code(400).send({ detail: 'That password is too long.' });
        store.setPassword(password);
        return { ok: true };
      });

      scope.get('/api/admin/keys', C, async (request, reply) => ((await o.admin(request, reply)) ? store.keys() : reply));

      // The key is shown once, here; only its hash is kept.
      scope.post<{ Body: { label?: unknown } }>('/api/admin/keys', C, async (request, reply) => {
        if (!(await o.admin(request, reply))) return reply;
        const label = typeof request.body?.label === 'string' ? request.body.label.replace(/\s+/g, ' ').trim().slice(0, 40) : '';
        return reply.code(201).send(store.makeKey(label || 'Upload key'));
      });

      scope.delete<{ Params: { id: string } }>('/api/admin/keys/:id', C, async (request, reply) => {
        if (!(await o.admin(request, reply))) return reply;
        return store.revokeKey(Number(request.params.id)) ? { ok: true } : reply.code(404).send({ detail: 'No such key.' });
      });

      scope.post('/api/admin/sign-out-everyone', C, async (request, reply) => {
        if (!(await o.admin(request, reply))) return reply;
        return { signed_out: store.signOutEveryone() };
      });

      for (const action of ['hide', 'show'] as const) {
        scope.post<{ Params: { slug: string } }>(`/api/admin/protos/:slug/${action}`, C, async (request, reply) => {
          if (!(await o.admin(request, reply))) return reply;
          return store.setHidden(request.params.slug, action === 'hide') ? { ok: true } : reply.code(404).send({ detail: 'No such prototype.' });
        });
      }

      scope.delete<{ Params: { slug: string } }>('/api/admin/protos/:slug', C, async (request, reply) => {
        if (!(await o.admin(request, reply))) return reply;
        const slug = request.params.slug;
        if (!validSlug(slug) || !store.remove(slug)) return reply.code(404).send({ detail: 'No such prototype.' });
        await rm(join(buildsDir, slug), { recursive: true, force: true });
        return { ok: true };
      });
    }

    // --- the builds ---------------------------------------------------------------------------------------------
    scope.get<{ Params: { slug: string } }>('/:slug', C, async (request, reply) =>
      validSlug(request.params.slug) ? reply.redirect(`/${request.params.slug}/`, 301) : html(reply, 404, notFoundPage()),
    );

    scope.get<{ Params: { slug: string; '*': string } }>('/:slug/*', C, async (request, reply) => {
      const slug = request.params.slug;
      const rest = request.params['*'] ?? '';
      const me = who(request);
      if (!me) {
        const page = rest === '' || rest.endsWith('/') || rest.endsWith('.html');
        return page ? reply.redirect(`/?next=${encodeURIComponent(`/${slug}/${rest}`)}`, 303) : reply.code(401).send({ detail: 'Not signed in.' });
      }
      let dir: string;
      let tag: string;
      let isolated = false;
      if (dev) {
        if (slug !== dev.slug) return html(reply, 404, notFoundPage());
        dir = dev.dir;
        tag = 'dev';
      } else {
        const p = validSlug(slug) ? store.find(slug) : null;
        if (!p || p.hidden || p.version === 0) return html(reply, 404, notFoundPage());
        dir = join(buildsDir, slug, String(p.version));
        tag = `v${p.version}`;
        isolated = p.isolated === 1;
      }
      const found = await findFile(dir, rest.split('?')[0]);
      if (!found) return rest === '' || rest.endsWith('/') ? html(reply, 404, notFoundPage()) : reply.code(404).send({ detail: 'Not found' });
      const etag = `"${tag}-${found.size}-${found.mtime.getTime()}"`;
      reply.headers({ ...found.headers, etag, 'cache-control': 'no-cache', 'x-robots-tag': 'noindex', 'x-content-type-options': 'nosniff' });
      if (isolated) reply.headers({ 'cross-origin-opener-policy': 'same-origin', 'cross-origin-embedder-policy': 'require-corp' });
      if (request.headers['if-none-match'] === etag) return reply.code(304).send();
      reply.header('content-length', String(found.size));
      return reply.send(readStream(found.file));
    });
  });
}

/** Builds that survived on disk (for checks). */
export const buildExists = async (dataDir: string, slug: string, version: number) =>
  Boolean(await stat(join(dataDir, 'protos', slug, String(version), 'index.html')).catch(() => null));
