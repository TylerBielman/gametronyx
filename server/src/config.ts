// Everything the server reads from its environment (deploy/docker-compose.prod.yml sets these on the box).
// Players are identified by asking the accounts API who a session token belongs to. The one secret is the Resend
// key for playtest email (DESIGN §17), read from an env file the go-live script writes on the box, never the repo.

export interface Config {
  host: string;
  port: number;
  /** Holds scores.db and backups/. */
  dataDir: string;
  /** The shared accounts API (EFdungeon backend), reached on the box's loopback. */
  accountsApi: string;
  /** Sites and game builds allowed to call this server from a browser. */
  corsOrigins: string[];
  /** The public site, for links in emails. */
  siteUrl: string;
  /** This server's public address, for the one-click unsubscribe link. */
  publicUrl: string;
  /** Playtest email. Without a key, emails are recorded as `disabled` and nothing is sent. */
  email: { apiKey: string; from: string; replyTo: string };
  /** Private prototypes (DESIGN §18): their host, and the GitHub account whose repos may upload builds. */
  proto: { host: string; githubOwnerId: string } | null;
}

/** TylerBielman on GitHub. A repo's OIDC token carries its owner's id, which (unlike a name) can't be re-registered. */
export const DEFAULT_GITHUB_OWNER_ID = '5009654';

export const DEFAULT_ORIGINS = [
  'https://gametronyx.com',
  'https://www.gametronyx.com',
  'https://tylerbielman.github.io',
  'https://noeasywayup.com',
  'https://www.noeasywayup.com',
];

/** A JSON array or a comma-separated list. */
export function parseOrigins(raw: string | undefined): string[] {
  if (!raw || !raw.trim()) return DEFAULT_ORIGINS;
  const text = raw.trim();
  const list: unknown = text.startsWith('[') ? JSON.parse(text) : text.split(',');
  if (!Array.isArray(list)) throw new Error('CORS_ORIGINS must be a JSON array or a comma-separated list');
  return list.map((origin) => String(origin).trim().replace(/\/$/, '')).filter(Boolean);
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const port = Number(env.PORT ?? 8004);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error(`PORT is not a port: ${env.PORT}`);
  return {
    host: env.HOST || '127.0.0.1',
    port,
    dataDir: env.DATA_DIR || './data',
    accountsApi: (env.ACCOUNTS_API || 'http://127.0.0.1:8001').replace(/\/$/, ''),
    corsOrigins: parseOrigins(env.CORS_ORIGINS),
    siteUrl: (env.SITE_URL || 'https://gametronyx.com').replace(/\/$/, ''),
    publicUrl: (env.PUBLIC_URL || 'https://scores.gametronyx.com').replace(/\/$/, ''),
    email: {
      apiKey: (env.RESEND_API_KEY || '').trim(),
      from: env.EMAIL_FROM || 'Gametronyx <noreply@gametronyx.com>',
      replyTo: (env.EMAIL_REPLY_TO || '').trim(),
    },
    proto: env.PROTO_HOST?.trim()
      ? { host: env.PROTO_HOST.trim(), githubOwnerId: (env.PROTO_GITHUB_OWNER_ID || DEFAULT_GITHUB_OWNER_ID).trim() }
      : null,
  };
}
