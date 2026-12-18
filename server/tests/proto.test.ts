// Private prototypes (DESIGN §18): the password, uploads from GitHub Actions, serving builds, and the match relay.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { create, WriteEntry } from 'tar';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Accounts, Identity, Player } from '../src/accounts.js';
import { buildApp } from '../src/app.js';
import { openDb, type Db } from '../src/db.js';
import { cleanPath } from '../src/proto/files.js';
import type { Uploader, Verify } from '../src/proto/oidc.js';
import { relay, type Socket } from '../src/proto/relay.js';
import { playtestService } from '../src/playtest/service.js';
import { safeNext } from '../src/proto/routes.js';

const HOST = 'proto.gametronyx.com';
const PLAYERS: Record<string, Player> = {
  tyler: { id: 9, username: 'Tyler', role: 'admin' },
  ada: { id: 1, username: 'ada', role: 'player' },
};
const accounts: Accounts = {
  async identify(token): Promise<Identity> {
    const player = PLAYERS[token];
    return player ? { ok: true, player } : { ok: false, status: 401 };
  },
};
const REPOS: Record<string, Uploader> = {
  'gh-zones': { repo: 'TylerBielman/zones', repo_id: '111', sha: 'abc', ref: 'refs/heads/main' },
  'gh-other': { repo: 'TylerBielman/other', repo_id: '222', sha: 'def', ref: 'refs/heads/main' },
};
const verify: Verify = async (token) => (REPOS[token] ? { ok: true, uploader: REPOS[token] } : { ok: false, detail: 'bad token' });

let db: Db;
let dir: string;
let app: ReturnType<typeof buildApp>;
const now = () => new Date(Date.UTC(2026, 11, 17, 12));

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'gtx-proto-'));
  db = openDb(':memory:', () => now().toISOString());
  app = buildApp({ db, accounts, corsOrigins: ['https://gametronyx.com'], now, proto: { host: HOST, dataDir: dir, verify } });
});
afterEach(async () => {
  await app.close();
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

const get = (url: string, cookie?: string, host = HOST) => app.inject({ method: 'GET', url, headers: { host, ...(cookie ? { cookie } : {}) } });
const admin = (method: 'GET' | 'PUT' | 'POST' | 'DELETE', url: string, payload?: object, token = 'tyler') =>
  app.inject({ method, url, headers: { host: HOST, authorization: `Bearer ${token}` }, ...(payload ? { payload } : {}) });

async function tgz(files: Record<string, string>): Promise<Buffer> {
  const stream = create({ gzip: true }, Object.entries(files).map(([path, body]) => new WriteEntry({ path }, body)));
  return Buffer.from(await new Response(stream as ReadableStream).arrayBuffer());
}
const upload = async (slug: string, files: Record<string, string>, token = 'gh-zones') =>
  app.inject({
    method: 'POST',
    url: `/api/upload/${slug}`,
    headers: { host: HOST, authorization: `Bearer ${token}`, 'content-type': 'application/gzip' },
    payload: await tgz(files),
  });

async function enter(password = 'cards-on-the-table', name = 'Sam') {
  const res = await app.inject({
    method: 'POST',
    url: '/enter',
    headers: { host: HOST, 'content-type': 'application/x-www-form-urlencoded' },
    payload: new URLSearchParams({ name, password, next: '/zones/' }).toString(),
  });
  const set = String(res.headers['set-cookie'] ?? '');
  return { res, cookie: set.split(';')[0] };
}

describe('alongside the rest of the server', () => {
  it('starts with playtests and leaderboards on, as on the box', async () => {
    const full = buildApp({
      db,
      accounts,
      corsOrigins: [],
      now,
      playtest: playtestService(db, { site: 'https://gametronyx.com', api: 'https://scores.gametronyx.com' }, now),
      proto: { host: HOST, dataDir: dir, verify },
    });
    await full.ready();
    const res = await full.inject({ method: 'POST', url: '/enter', headers: { host: HOST, 'content-type': 'application/x-www-form-urlencoded' }, payload: 'name=Sam&password=x' });
    expect(res.statusCode).toBe(403); // no password set yet, but the form was read
    expect((await full.inject({ method: 'GET', url: '/api/leaderboards/health' })).statusCode).toBe(200);
    await full.close();
  });
});

describe('password', () => {
  it('is closed until Tyler sets a password', async () => {
    expect((await get('/')).body).toContain('Not open yet');
    expect((await enter()).res.statusCode).toBe(403);
  });

  it('opens a session with the right password and sends them where they were going', async () => {
    expect((await admin('PUT', '/api/admin/password', { password: 'short' })).statusCode).toBe(400);
    expect((await admin('PUT', '/api/admin/password', { password: 'cards-on-the-table' }, 'ada')).statusCode).toBe(403);
    expect((await admin('PUT', '/api/admin/password', { password: 'cards-on-the-table' })).statusCode).toBe(200);
    expect((await get('/')).body).toContain('Private prototype');

    const wrong = await enter('nope');
    expect(wrong.res.statusCode).toBe(401);
    expect(wrong.res.body).toContain('isn’t right');

    const { res, cookie } = await enter();
    expect(res.statusCode).toBe(303);
    expect(res.headers.location).toBe('/zones/');
    expect(String(res.headers['set-cookie'])).toMatch(/HttpOnly; SameSite=Lax/);
    expect((await get('/api/me', cookie)).json()).toEqual({ name: 'Sam' });
    expect((await get('/', cookie)).body).toContain('Signed in as Sam');

    // A new password signs everyone out.
    await admin('PUT', '/api/admin/password', { password: 'a-new-password' });
    expect((await get('/api/me', cookie)).statusCode).toBe(401);
  });

  it('limits password tries per address', async () => {
    await admin('PUT', '/api/admin/password', { password: 'cards-on-the-table' });
    for (let i = 0; i < 10; i++) expect((await enter('wrong')).res.statusCode).toBe(401);
    expect((await enter()).res.statusCode).toBe(429);
  });

  it('only redirects to paths on this site', () => {
    expect(safeNext('/zones/')).toBe('/zones/');
    expect(safeNext('//evil.com')).toBe('/');
    expect(safeNext('/\\evil.com')).toBe('/');
    expect(safeNext('https://evil.com')).toBe('/');
  });
});

describe('uploads and builds', () => {
  beforeEach(async () => {
    await admin('PUT', '/api/admin/password', { password: 'cards-on-the-table' });
  });

  it('takes a build from the repo that owns the name and serves it to signed-in players', async () => {
    expect((await upload('zones', { 'index.html': 'x' }, 'forged')).statusCode).toBe(401);
    const res = await upload('zones', { 'index.html': '<h1>Zones</h1>', 'js/game.js': 'go()', 'gtx-proto.json': '{"title":"Zones"}' });
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({ slug: 'zones', version: 1, title: 'Zones', files: 3, url: 'https://proto.gametronyx.com/zones/' });

    // Signed out: the page goes to the password, files are refused.
    const out = await get('/zones/');
    expect(out.statusCode).toBe(303);
    expect(out.headers.location).toBe('/?next=%2Fzones%2F');
    expect((await get('/zones/js/game.js')).statusCode).toBe(401);

    const { cookie } = await enter();
    const page = await get('/zones/', cookie);
    expect(page.statusCode).toBe(200);
    expect(page.body).toBe('<h1>Zones</h1>');
    expect(page.headers['content-type']).toContain('text/html');
    const js = await get('/zones/js/game.js', cookie);
    expect(js.headers['content-type']).toContain('text/javascript');
    expect((await get('/zones/js/game.js', cookie)).headers.etag).toBe(js.headers.etag);
    expect((await get('/zones/../../etc/passwd', cookie)).statusCode).toBe(404);
    expect((await get('/zones/%2e%2e/%2e%2e/scores.db', cookie)).statusCode).toBe(404);
    expect((await get('/zones', cookie)).headers.location).toBe('/zones/');
    expect((await get('/', cookie)).body).toContain('Zones');

    // Another repo can't take the name.
    expect((await upload('zones', { 'index.html': 'mine' }, 'gh-other')).statusCode).toBe(409);
  });

  it('never answers on the scores host', async () => {
    await upload('zones', { 'index.html': 'hi' });
    const { cookie } = await enter();
    expect((await get('/zones/', cookie, 'scores.gametronyx.com')).statusCode).toBe(404);
    expect((await get('/', undefined, 'scores.gametronyx.com')).statusCode).toBe(404);
  });

  it('steps into a single top folder, needs an index.html, and keeps three builds', async () => {
    expect((await upload('zones', { 'dist/index.html': 'v1' })).statusCode).toBe(201);
    expect((await upload('zones', { 'readme.txt': 'no page' })).json().detail).toContain('index.html');
    for (const v of ['v2', 'v3', 'v4']) await upload('zones', { 'index.html': v });
    const { cookie } = await enter();
    expect((await get('/zones/', cookie)).body).toBe('v4');
    const list = (await admin('GET', '/api/admin/protos')).json();
    expect(list.protos[0].versions.map((v: { version: number }) => v.version)).toEqual([4, 3, 2]);
    expect(list.password_set).toBe(true);
  });

  it('refuses unsafe paths', () => {
    expect(cleanPath('../x')).toBeNull();
    expect(cleanPath('a/../../x')).toBeNull();
    expect(cleanPath('a\\..\\x')).toBeNull();
    expect(cleanPath('/abs/x.js')).toBe('abs/x.js');
    expect(cleanPath('./a/./b.js')).toBe('a/b.js');
  });

  it('sends cross-origin isolation headers when the build asks', async () => {
    await upload('zones', { 'index.html': 'x', 'gtx-proto.json': '{"isolated":true}' });
    const { cookie } = await enter();
    const page = await get('/zones/', cookie);
    expect(page.headers['cross-origin-embedder-policy']).toBe('require-corp');
    expect(page.headers['cross-origin-opener-policy']).toBe('same-origin');
  });

  it('lets admin hide, show and delete a prototype', async () => {
    await upload('zones', { 'index.html': 'x' });
    const { cookie } = await enter();
    await admin('POST', '/api/admin/protos/zones/hide');
    expect((await get('/zones/', cookie)).statusCode).toBe(404);
    await admin('POST', '/api/admin/protos/zones/show');
    expect((await get('/zones/', cookie)).statusCode).toBe(200);
    await admin('DELETE', '/api/admin/protos/zones');
    expect((await get('/zones/', cookie)).statusCode).toBe(404);
    // Deleted, the name is free for another repo.
    expect((await upload('zones', { 'index.html': 'y' }, 'gh-other')).statusCode).toBe(201);
  });

  it('signs everyone out on request', async () => {
    const { cookie } = await enter();
    expect((await admin('POST', '/api/admin/sign-out-everyone')).json()).toEqual({ signed_out: 1 });
    expect((await get('/api/me', cookie)).statusCode).toBe(401);
  });
});

describe('upload keys', () => {
  const keyUpload = async (slug: string, key: string, files: Record<string, string> = { 'index.html': 'k' }) =>
    app.inject({
      method: 'POST',
      url: `/api/upload/${slug}?sha=abc1234`,
      headers: { host: HOST, authorization: `Bearer ${key}`, 'content-type': 'application/gzip' },
      payload: await tgz(files),
    });

  it('publishes with a key from admin, shown once and stored hashed, until it is revoked', async () => {
    expect((await admin('POST', '/api/admin/keys', { label: 'My PC' }, 'ada')).statusCode).toBe(403);
    const made = await admin('POST', '/api/admin/keys', { label: 'My PC' });
    expect(made.statusCode).toBe(201);
    const { id, key } = made.json() as { id: number; key: string };
    expect(key).toMatch(/^gtxk_[\w-]{40,}$/);
    expect(JSON.stringify(db.prepare('SELECT * FROM proto_keys').all())).not.toContain(key);

    expect((await keyUpload('zones', 'gtxk_wrong')).statusCode).toBe(401);
    const res = await keyUpload('zones', key);
    expect(res.statusCode).toBe(201);
    const listed = (await admin('GET', '/api/admin/protos')).json();
    expect(listed.protos[0]).toMatchObject({ repo: 'upload key “My PC”', versions: [{ sha: 'abc1234' }] });
    expect(listed.keys[0]).toMatchObject({ id, label: 'My PC' });
    expect(listed.keys[0].last_used_at).not.toBeNull();

    // A key may also update a prototype a repo uploaded.
    await upload('other', { 'index.html': 'from actions' });
    expect((await keyUpload('other', key)).statusCode).toBe(201);

    expect((await admin('DELETE', `/api/admin/keys/${id}`)).statusCode).toBe(200);
    expect((await keyUpload('zones', key)).statusCode).toBe(401);
    expect((await admin('GET', '/api/admin/keys')).json()).toEqual([]);
  });
});

describe('match relay', () => {
  class FakeSocket implements Socket {
    got: Record<string, unknown>[] = [];
    closed: number | null = null;
    send(data: string) {
      this.got.push(JSON.parse(data) as Record<string, unknown>);
    }
    close(code?: number) {
      this.closed = code ?? 1000;
    }
    last(type: string) {
      return [...this.got].reverse().find((m) => m.type === type);
    }
  }

  it('seats two players, relays messages, holds a dropped seat and gives it back', () => {
    let t = 0;
    const r = relay({ rejoinMs: 1000, clock: () => t });
    const a = new FakeSocket();
    const b = new FakeSocket();
    const ha = r.join('zones', 'main', { name: 'Tyler', size: 2 }, a)!;
    const hb = r.join('zones', 'main', { name: 'Sam', size: 2 }, b)!;
    const welcomeA = a.last('welcome') as { you: { seat: number }; seed: number; rejoin: string };
    const welcomeB = b.last('welcome') as { you: { seat: number }; seed: number };
    expect(welcomeA.you.seat).toBe(0);
    expect(welcomeB.you.seat).toBe(1);
    expect(welcomeA.seed).toBe(welcomeB.seed);
    expect(a.last('joined')).toMatchObject({ player: { seat: 1, name: 'Sam' } });

    // A third is turned away.
    const c = new FakeSocket();
    expect(r.join('zones', 'main', { name: 'Eve', size: 2 }, c)).toBeNull();
    expect(c.closed).toBe(4001);

    hb.message(JSON.stringify({ type: 'send', data: { card: 12 } }));
    expect(a.last('message')).toEqual({ type: 'message', from: 1, data: { card: 12 } });
    expect(b.last('message')).toBeUndefined();

    // Tyler drops and comes back to seat 0 with the rejoin token.
    ha.close();
    expect(b.last('left')).toMatchObject({ player: { seat: 0, connected: false } });
    const a2 = new FakeSocket();
    r.join('zones', 'main', { name: 'Tyler', size: 2, rejoin: welcomeA.rejoin }, a2);
    expect((a2.last('welcome') as { you: { seat: number } }).you.seat).toBe(0);
    expect(b.last('back')).toMatchObject({ player: { seat: 0 } });

    // Leaving gives the seat up at once.
    hb.message(JSON.stringify({ type: 'leave' }));
    expect(a2.last('gone')).toMatchObject({ player: { seat: 1 } });
    expect(r.join('zones', 'main', { name: 'Eve', size: 2 }, new FakeSocket())).not.toBeNull();
  });

  it('rate-limits and size-limits messages', () => {
    const t = 0;
    const r = relay({ clock: () => t });
    const a = new FakeSocket();
    const ha = r.join('zones', 'r1', { name: 'A', size: 2 }, a)!;
    r.join('zones', 'r1', { name: 'B', size: 2 }, new FakeSocket());
    ha.message('x'.repeat(70 * 1024));
    expect(a.last('error')).toMatchObject({ detail: expect.stringContaining('64 KB') });
    for (let i = 0; i < 200; i++) ha.message('{"type":"send","data":1}');
    expect(a.last('error')).toMatchObject({ detail: expect.stringContaining('slow down') });
  });
});

describe('websocket', () => {
  it('refuses a relay connection without a session or from another site', async () => {
    await admin('PUT', '/api/admin/password', { password: 'cards-on-the-table' });
    await upload('zones', { 'index.html': 'x' });
    const { cookie } = await enter();
    const ws = (headers: Record<string, string>) =>
      app.inject({ method: 'GET', url: '/ws/zones?room=main', headers: { host: HOST, connection: 'upgrade', upgrade: 'websocket', 'sec-websocket-version': '13', 'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==', ...headers } });
    expect((await ws({ origin: `https://${HOST}` })).statusCode).toBe(401);
    expect((await ws({ origin: 'https://evil.example', cookie })).statusCode).toBe(403);
  });
});
