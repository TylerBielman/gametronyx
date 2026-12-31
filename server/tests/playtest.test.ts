// Playtest seasons (DESIGN §17): the list, the two one-button emails, sign-in links, and booking with the
// required Discord welcome first. Email goes through the outbox; a fake transport stands in for Resend.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Accounts, Identity, Player } from '../src/accounts.js';
import { buildApp } from '../src/app.js';
import { openDb, type Db } from '../src/db.js';
import { sendDue, type Mail } from '../src/playtest/email.js';
import { lastSendTime, parseList, parseTimes, playtestService, timesLabel } from '../src/playtest/service.js';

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

let db: Db;
let clock: number;
let app: ReturnType<typeof buildApp>;
let playtest: ReturnType<typeof playtestService>;
const now = () => new Date(clock);
const S = '/api/playtest';
const A = `${S}/admin/seasons/card-clash`;

beforeEach(() => {
  clock = Date.UTC(2026, 11, 5, 12);
  db = openDb(':memory:', () => now().toISOString());
  playtest = playtestService(db, { site: 'https://gametronyx.com', api: 'https://scores.gametronyx.com' }, now);
  app = buildApp({ db, accounts, corsOrigins: ['https://gametronyx.com'], now, playtest });
});
afterEach(async () => {
  await app.close();
  db.close();
});

const call = (method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, token?: string | null, payload?: object) =>
  app.inject({ method, url, headers: token ? { authorization: `Bearer ${token}` } : {}, ...(payload ? { payload } : {}) });

interface OutRow {
  id: number;
  to_email: string;
  kind: string;
  subject: string;
  text: string;
  html: string | null;
  headers: string | null;
  bulk: number;
  status: string;
}
const outbox = (kind?: string) =>
  (kind
    ? db.prepare('SELECT * FROM pt_outbox WHERE kind = ? ORDER BY id').all(kind)
    : db.prepare('SELECT * FROM pt_outbox ORDER BY id').all()) as unknown as OutRow[];
const linkIn = (row: OutRow, path: string) => new RegExp(`${path}#t=([\\w-]+)`).exec(row.text)![1];

async function addPeople(text: string, interested = false) {
  const res = await call('POST', `${A}/people`, 'tyler', { text, interested });
  expect(res.statusCode).toBe(200);
  return res.json() as { added: number; already: number; invalid: string[] };
}
async function signIn(email: string, agree = true) {
  await addPeople(email, true);
  expect((await call('POST', `${S}/seasons/card-clash/link`, null, { email })).statusCode).toBe(202);
  const mail = outbox('signin_link').find((r) => r.to_email === email)!;
  const res = await call('POST', `${S}/redeem`, null, { token: linkIn(mail, '/signin'), timezone: 'America/Chicago' });
  expect(res.statusCode).toBe(200);
  const { session } = res.json() as { session: string };
  if (agree) expect((await agreeNda(session)).statusCode).toBe(200);
  return session;
}
async function agreeNda(session: string) {
  const { nda } = (await call('GET', `${S}/me`, session)).json() as { nda: { version: string } };
  return call('POST', `${S}/me/nda`, session, { version: nda.version });
}
/** Everyone on the list is past their first round, so each booking gets its own email again (U38). */
const pastFirstRound = () => db.prepare('UPDATE pt_people SET booked_mail_at = ?').run(now().toISOString());

async function slot(kind: 'welcome' | 'session', hoursAhead: number, capacity = 20) {
  const res = await call('POST', `${A}/slots`, 'tyler', {
    kind,
    starts_at: new Date(clock + hoursAhead * 3_600_000).toISOString(),
    capacity,
  });
  expect(res.statusCode).toBe(200);
  return (res.json() as { id: number }).id;
}

describe('the list', () => {
  it('reads a pasted list in the usual shapes and skips repeats', () => {
    const { entries, invalid } = parseList('sam@example.test\nRiley Q <riley@example.test>\njo@example.test, Jo\nSAM@example.test\nno address here');
    expect(entries).toEqual([
      { email: 'sam@example.test', name: null },
      { email: 'riley@example.test', name: 'Riley Q' },
      { email: 'jo@example.test', name: 'Jo' },
    ]);
    expect(invalid).toEqual(['no address here']);
  });

  it('is admin only, and adding again leaves people alone', async () => {
    expect((await call('GET', A, 'ada')).statusCode).toBe(403);
    expect((await call('GET', A)).statusCode).toBe(401);
    expect(await addPeople('a@example.test\nb@example.test')).toEqual({ added: 2, already: 0, invalid: [] });
    expect(await addPeople('A@example.test\nc@example.test')).toEqual({ added: 1, already: 1, invalid: [] });
    const season = (await call('GET', A, 'tyler')).json();
    expect(season.stats).toMatchObject({ people: 3, invite_due: 3, interested: 0 });
    expect(season).toMatchObject({ invite_button: 'Pick my sessions', require_welcome: false, video_url: null });
  });

  it('still sends the playtest email to people added as having said yes, greeting them by first name', async () => {
    // The old "already said yes" box left them waiting for a sign-in email admin no longer sends (U33).
    await addPeople('Sam Lee <sam@example.test>', true);
    await addPeople('Ana María Ruiz <ana@example.test>\nbo@example.test');
    expect((await call('GET', A, 'tyler')).json().stats).toMatchObject({ invite_due: 3 });
    expect((await call('POST', `${A}/send`, 'tyler', { kind: 'invite', expected: 3 })).json().queued).toBe(3);
    expect(outbox('season_invite').map((r) => [r.to_email, r.text.split('\n')[0]])).toEqual([
      ['sam@example.test', 'Hi Sam,'],
      ['ana@example.test', 'Hi Ana,'],
      ['bo@example.test', 'Hi,'],
    ]);
  });
});

describe('the invite email', () => {
  it('needs the count Tyler saw, and goes out as bulk mail with one-click unsubscribe', async () => {
    await addPeople('a@example.test\nb@example.test');
    const wrong = await call('POST', `${A}/send`, 'tyler', { kind: 'invite', expected: 5 });
    expect(wrong.statusCode).toBe(409);
    expect(wrong.json().detail).toMatch(/2 people are due/);
    expect(outbox()).toHaveLength(0);

    const res = await call('POST', `${A}/send`, 'tyler', { kind: 'invite', expected: 2 });
    expect(res.json().queued).toBe(2);
    const rows = outbox('season_invite');
    expect(rows.map((r) => [r.to_email, r.bulk])).toEqual([
      ['a@example.test', 1],
      ['b@example.test', 1],
    ]);
    expect(rows[0].html).toContain('Pick my sessions</a>');
    expect(JSON.parse(rows[0].headers!)).toEqual({
      'List-Unsubscribe': expect.stringMatching(/^<https:\/\/scores\.gametronyx\.com\/api\/playtest\/unsubscribe\/one-click\?t=/),
      'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
    });
    // Nobody gets it twice.
    expect((await call('POST', `${A}/send`, 'tyler', { kind: 'invite', expected: 0 })).statusCode).toBe(400);
  });

  it('can go to just one person, leaving everyone else due for the group send (A94)', async () => {
    await addPeople('Sam Lee <sam@example.test>\nJack O <jack@example.test>\nbo@example.test');
    const people = (await call('GET', `${A}/people`, 'tyler')).json() as { id: number; email: string }[];
    const jack = people.find((p) => p.email === 'jack@example.test')!;
    expect((await call('POST', `${A}/people/${jack.id}/send`, 'ada', { kind: 'invite' })).statusCode).toBe(403);
    expect((await call('POST', `${A}/people/${jack.id}/send`, 'tyler', { kind: 'nope' })).statusCode).toBe(400);
    expect((await call('POST', `${A}/people/9999/send`, 'tyler', { kind: 'invite' })).statusCode).toBe(404);

    const res = await call('POST', `${A}/people/${jack.id}/send`, 'tyler', { kind: 'invite' });
    expect(res.json()).toEqual({ ok: true, to: 'jack@example.test' });
    const rows = outbox('season_invite');
    expect(rows.map((r) => [r.to_email, r.bulk, r.text.split('\n')[0]])).toEqual([['jack@example.test', 0, 'Hi Jack,']]);
    expect(rows[0].html).toContain('Pick my sessions</a>');
    expect(JSON.parse(rows[0].headers!)['List-Unsubscribe-Post']).toBe('List-Unsubscribe=One-Click');
    expect((await call('GET', A, 'tyler')).json().stats).toMatchObject({ invite_due: 2, invited: 1 });

    // The link signs Jack straight in, like the group email's.
    const session = (await call('POST', `${S}/redeem`, null, { token: linkIn(rows[0], '/signin') })).json().session;
    expect((await call('GET', `${S}/me`, session)).statusCode).toBe(200);

    // Again gives a fresh link; the group send later skips Jack.
    await call('POST', `${A}/people/${jack.id}/send`, 'tyler', { kind: 'invite' });
    expect(outbox('season_invite')).toHaveLength(2);
    expect((await call('POST', `${A}/send`, 'tyler', { kind: 'invite', expected: 2 })).json().queued).toBe(2);
    expect(outbox('season_invite').map((r) => r.to_email)).toEqual(['jack@example.test', 'jack@example.test', 'sam@example.test', 'bo@example.test']);
  });

  it("won't send one to someone who unsubscribed, or after the season closes", async () => {
    await addPeople('a@example.test\nb@example.test');
    await call('POST', `${A}/send`, 'tyler', { kind: 'invite', expected: 2 });
    const [a] = outbox('season_invite');
    await call('POST', `${S}/unsubscribe`, null, { token: linkIn(a, '/unsubscribe') });
    const people = (await call('GET', `${A}/people`, 'tyler')).json() as { id: number; email: string }[];
    const id = (email: string) => people.find((p) => p.email === email)!.id;
    const res = await call('POST', `${A}/people/${id('a@example.test')}/send`, 'tyler', { kind: 'invite' });
    expect(res.statusCode).toBe(409);
    expect(res.json().detail).toMatch(/unsubscribed/);
    db.prepare(`UPDATE pt_seasons SET status = 'closed'`).run();
    expect((await call('POST', `${A}/people/${id('b@example.test')}/send`, 'tyler', { kind: 'invite' })).statusCode).toBe(409);
    expect(outbox('season_invite')).toHaveLength(2);
  });

  it('carries the explainer video above the Pick my sessions button, which signs people straight in', async () => {
    expect((await call('PATCH', A, 'tyler', { video_url: 'http://insecure.example' })).statusCode).toBe(400);
    await call('PATCH', A, 'tyler', { video_url: 'https://youtu.be/abc123', video_label: 'Watch how Card Clash plays' });
    await addPeople('a@example.test');
    await call('POST', `${A}/send`, 'tyler', { kind: 'invite', expected: 1 });
    const [mail] = outbox('season_invite');
    expect(mail.text).toContain('Watch how Card Clash plays: https://youtu.be/abc123');
    expect(mail.html).toContain('href="https://youtu.be/abc123"');
    expect(mail.html!.indexOf('youtu.be')).toBeLessThan(mail.html!.indexOf('Pick my sessions</a>'));

    const res = await call('POST', `${S}/redeem`, null, { token: linkIn(mail, '/signin') });
    const page = (await call('GET', `${S}/me`, res.json().session)).json();
    expect(page).toMatchObject({ video_url: 'https://youtu.be/abc123', require_welcome: false });
    expect((await call('GET', A, 'tyler')).json().stats).toMatchObject({ interested: 1, signed_in: 1, invite_due: 0 });
  });

  it("old I'm in links still record a yes", async () => {
    await addPeople('a@example.test');
    const service = playtestService(db, { site: 'https://gametronyx.com', api: 'https://scores.gametronyx.com' }, now);
    expect(service.due(service.season('card-clash'), 'invite')).toHaveLength(1);
    expect((await call('POST', `${S}/interest`, null, { token: 'not-a-real-token' })).statusCode).toBe(400);
  });

  it('unsubscribe (page or one-click) takes people off every later email', async () => {
    await addPeople('a@example.test\nb@example.test');
    await call('POST', `${A}/send`, 'tyler', { kind: 'invite', expected: 2 });
    const [a, b] = outbox('season_invite');
    expect((await call('POST', `${S}/unsubscribe`, null, { token: linkIn(a, '/unsubscribe') })).json()).toEqual({
      ok: true,
      season: 'Card Clash playtest',
    });
    const oneClick = /one-click\?t=([\w-]+)/.exec(JSON.parse(b.headers!)['List-Unsubscribe'])![1];
    const res = await app.inject({
      method: 'POST',
      url: `${S}/unsubscribe/one-click?t=${oneClick}`,
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      payload: 'List-Unsubscribe=One-Click',
    });
    expect(res.statusCode).toBe(200);
    expect((await call('GET', A, 'tyler')).json().stats).toMatchObject({ unsubscribed: 2, signin_due: 0 });
  });
});

describe('sign-in links', () => {
  it("only people on the list get one, and the answer doesn't say who is", async () => {
    await addPeople('a@example.test');
    expect((await call('POST', `${S}/seasons/card-clash/link`, null, { email: 'stranger@example.test' })).statusCode).toBe(202);
    expect((await call('POST', `${S}/seasons/card-clash/link`, null, { email: 'A@example.test' })).statusCode).toBe(202);
    expect(outbox('signin_link').map((r) => r.to_email)).toEqual(['a@example.test']);
    expect((await call('POST', `${S}/seasons/card-clash/link`, null, { email: 'nope' })).statusCode).toBe(400);
  });

  it('a link works more than once until it expires, and a session can sign out', async () => {
    const session = await signIn('a@example.test');
    const token = linkIn(outbox('signin_link')[0], '/signin');
    expect((await call('POST', `${S}/redeem`, null, { token })).statusCode).toBe(200);
    const me = (await call('GET', `${S}/me`, session)).json();
    expect(me).toMatchObject({ slug: 'card-clash', require_welcome: false, me: { email: 'a@example.test' } });
    expect((await call('GET', A, 'tyler')).json().stats.signed_in).toBe(1);

    clock += 25 * 3_600_000;
    expect((await call('POST', `${S}/redeem`, null, { token })).statusCode).toBe(400);
    await call('POST', `${S}/sign-out`, session);
    expect((await call('GET', `${S}/me`, session)).statusCode).toBe(401);
    expect((await call('GET', `${S}/me`, 'tyler')).statusCode).toBe(401); // an account token isn't a playtest session
  });

  it('saves platforms and a Discord name', async () => {
    const session = await signIn('a@example.test');
    const res = await call('PUT', `${S}/me`, session, { platforms: ['pc', 'iphone'], discord_name: ' sam#1 ' });
    expect(res.json().me).toMatchObject({ platforms: ['iphone', 'pc'], discord_name: 'sam#1' });
    expect((await call('PUT', `${S}/me`, session, { platforms: ['switch'] })).statusCode).toBe(400);
  });
});

describe('the NDA', () => {
  const DISCORD = 'https://discord.gg/cardclash';
  const agreements = () => db.prepare('SELECT * FROM pt_nda_agreements').all() as { email: string; nda_text: string; agreed_at: string }[];

  it('holds back the intro, the Discord invite and the sessions until they agree, then emails a copy', async () => {
    await call('PATCH', A, 'tyler', { discord_invite: DISCORD, intro: 'Get the build at example.test' });
    const play = await slot('session', 72);
    const session = await signIn('a@example.test', false);
    const before = (await call('GET', `${S}/me`, session)).json();
    expect(before).toMatchObject({ intro: '', discord_invite_url: null, sessions: [], nda: { agreed_at: null } });
    expect(before.nda.text).toContain('1605168 B.C. Ltd.');
    expect((await call('POST', `${S}/slots/${play}/book`, session)).statusCode).toBe(409);
    expect((await call('POST', `${S}/me/nda`, null, { version: before.nda.version })).statusCode).toBe(401);

    const after = (await agreeNda(session)).json();
    expect(after).toMatchObject({ intro: 'Get the build at example.test', discord_invite_url: DISCORD, nda: { agreed_at: now().toISOString() } });
    expect(after.sessions).toHaveLength(1);
    expect((await call('POST', `${S}/slots/${play}/book`, session)).statusCode).toBe(200);
    // A second tap changes nothing and sends nothing.
    await agreeNda(session);
    expect(agreements()).toHaveLength(1);
    const copies = outbox('season_nda');
    expect(copies).toHaveLength(1);
    expect(copies[0]).toMatchObject({ to_email: 'a@example.test', bulk: 1 });
    expect(copies[0].text).toContain(before.nda.text);
    expect(copies[0].text).toContain('Agreed by a@example.test on 2026-12-05 at 12:00 UTC.');
  });

  it('only takes a yes to the wording that was on screen, and keeps that wording after an edit', async () => {
    const early = await signIn('a@example.test');
    const late = await signIn('b@example.test', false);
    const seen = (await call('GET', `${S}/me`, late)).json().nda;
    await call('PATCH', A, 'tyler', { nda_text: 'New wording.' });
    expect((await call('POST', `${S}/me/nda`, late, { version: seen.version })).statusCode).toBe(409);
    expect((await call('POST', `${S}/me/nda`, late, {})).statusCode).toBe(409);
    expect((await agreeNda(late)).json().nda.text).toBe('New wording.');
    expect((await call('GET', `${S}/me`, early)).json().nda).toMatchObject({ text: seen.text, agreed_at: expect.any(String) });
  });

  it('shows who agreed in admin, and the record outlives taking someone off the list', async () => {
    await signIn('a@example.test');
    await signIn('b@example.test', false);
    expect((await call('GET', A, 'tyler')).json().stats).toMatchObject({ signed_in: 2, nda_agreed: 1 });
    const people = (await call('GET', `${A}/people`, 'tyler')).json() as { id: number; email: string; nda_agreed_at: string | null }[];
    expect(people.map((p) => [p.email, !!p.nda_agreed_at])).toEqual([['b@example.test', false], ['a@example.test', true]]);
    expect((await call('DELETE', `${A}/people/${people[1].id}`, 'tyler')).statusCode).toBe(200);
    expect(agreements().map((a) => a.email)).toEqual(['a@example.test']);
    expect((await call('GET', A, 'tyler')).json().stats.nda_agreed).toBe(0);
  });

  it('someone booked before the NDA keeps their seat, but no email gives them the Discord link until they agree', async () => {
    await call('PATCH', A, 'tyler', { discord_invite: DISCORD, nda_text: '' });
    const mine = await slot('session', 1);
    await slot('session', 5);
    const session = await signIn('a@example.test', false);
    expect((await call('GET', `${S}/me`, session)).json().nda).toBeNull();
    await call('POST', `${S}/slots/${mine}/book`, session);
    await call('PATCH', A, 'tyler', { nda_text: 'Keep it secret.' });

    expect((await call('GET', `${S}/me`, session)).json().sessions.map((x: { id: number }) => x.id)).toEqual([mine]);
    clock += 51 * 60_000;
    expect(playtestService(db, { site: 'https://gametronyx.com', api: '' }, now).queueStartingSoon()).toBe(1);
    const [reminder] = outbox('season_starting');
    expect(reminder.text).not.toContain(DISCORD);
    expect(reminder.text).toContain('agree to the short playtest NDA');
    expect((await call('DELETE', `${S}/slots/${mine}/book`, session)).statusCode).toBe(200);
  });

  it('NDA copies go out ahead of queued invites, inside the daily limit', async () => {
    await call('PATCH', A, 'tyler', { bulk_daily_limit: 1 });
    await addPeople('x@example.test\ny@example.test');
    await call('POST', `${A}/send`, 'tyler', { kind: 'invite', expected: 2 });
    await signIn('a@example.test');
    const sent: Mail[] = [];
    await sendDue(db, async (mail) => `id-${sent.push(mail)}`, now, { bulkPauseMs: 0 });
    expect(sent.map((m) => m.subject)).toEqual(['Your Gametronyx sign-in link', 'Your copy of the Card Clash playtest NDA']);
  });
});

describe('booking', () => {
  it('books play sessions straight away when no welcome is required, and shows the Discord invite', async () => {
    await call('PATCH', A, 'tyler', { discord_invite: 'https://discord.gg/cardclash' });
    const play = await slot('session', 72);
    const session = await signIn('a@example.test');
    expect((await call('GET', `${S}/me`, session)).json().discord_invite_url).toBe('https://discord.gg/cardclash');
    const booked = (await call('POST', `${S}/slots/${play}/book`, session)).json();
    expect(booked.message).toBe("You're booked. Pick any others you'd like: we'll email you all your times together in a few minutes.");
    expect(outbox('season_notice')).toHaveLength(0); // the first round goes in one summary (U38)
    clock += 5 * 60_000;
    playtest.queueSummaries();
    expect(outbox('season_booked')).toHaveLength(1);
    // After the summary, each new booking gets its own email.
    const later = await slot('session', 96);
    expect((await call('POST', `${S}/slots/${later}/book`, session)).json().message).toBe("You're booked. We've emailed you the details.");
    expect(outbox('season_notice')[0].subject).toBe("You're booked: Card Clash playtest session");
  });

  it('(if switched back on) needs the welcome first, shows the Discord invite after it, and moves the welcome on a re-pick', async () => {
    await call('PATCH', A, 'tyler', { discord_invite: 'https://discord.gg/cardclash', require_welcome: true });
    const w1 = await slot('welcome', 24);
    const w2 = await slot('welcome', 48);
    const play = await slot('session', 72);
    const session = await signIn('a@example.test');
    pastFirstRound();

    const page = (await call('GET', `${S}/me`, session)).json();
    expect(page.discord_invite_url).toBeNull();
    expect(page.welcome_slots.map((s: { id: number }) => s.id)).toEqual([w1, w2]);
    const locked = await call('POST', `${S}/slots/${play}/book`, session);
    expect(locked.statusCode).toBe(409);
    expect(locked.json().detail).toBe('Pick a welcome time first, then choose your sessions.');

    const booked = (await call('POST', `${S}/slots/${w1}/book`, session)).json();
    expect(booked.message).toMatch(/welcome is booked/);
    expect(booked.page).toMatchObject({ has_welcome: true, discord_invite_url: 'https://discord.gg/cardclash' });
    expect((await call('POST', `${S}/slots/${play}/book`, session)).statusCode).toBe(200);

    // Picking another welcome moves it; the welcome can't be dropped while sessions are booked.
    const moved = (await call('POST', `${S}/slots/${w2}/book`, session)).json().page;
    expect(moved.welcome_slots.map((s: { my_signup: unknown }) => !!s.my_signup)).toEqual([false, true]);
    expect((await call('DELETE', `${S}/slots/${w2}/book`, session)).statusCode).toBe(409);
    expect((await call('DELETE', `${S}/slots/${play}/book`, session)).statusCode).toBe(200);
    expect((await call('DELETE', `${S}/slots/${w2}/book`, session)).statusCode).toBe(200);

    const notices = outbox('season_notice');
    expect(notices[0].subject).toBe("You're booked: Card Clash: 15-min Discord welcome");
    expect(notices[0].text).toContain('calendar.google.com');
    expect(notices[0].text).toMatch(/at 6:00 AM CST/);
  });

  it('waitlists when full and promotes the next person when a seat frees', async () => {
    const w = await slot('welcome', 24, 1);
    const a = await signIn('a@example.test');
    const b = await signIn('b@example.test');
    pastFirstRound();
    await call('POST', `${S}/slots/${w}/book`, a);
    const waiting = (await call('POST', `${S}/slots/${w}/book`, b)).json();
    expect(waiting.slot.my_signup).toMatchObject({ status: 'waitlisted', position: 1 });
    await call('DELETE', `${S}/slots/${w}/book`, a);
    const page = (await call('GET', `${S}/me`, b)).json();
    expect(page.welcome_slots[0].my_signup.status).toBe('confirmed');
    expect(outbox('season_notice').at(-1)).toMatchObject({ to_email: 'b@example.test', subject: 'A seat opened: Card Clash: 15-min Discord welcome' });
  });

  it('emails the Discord link about 15 minutes before, once', async () => {
    await call('PATCH', A, 'tyler', { discord_invite: 'https://discord.gg/cardclash' });
    const w = await slot('welcome', 1);
    const session = await signIn('a@example.test');
    await call('POST', `${S}/slots/${w}/book`, session);
    const service = playtestService(db, { site: 'https://gametronyx.com', api: 'https://scores.gametronyx.com' }, now);
    expect(service.queueStartingSoon()).toBe(0);
    clock += 50 * 60_000;
    expect(service.queueStartingSoon()).toBe(1);
    expect(service.queueStartingSoon()).toBe(0);
    expect(outbox('season_starting')[0].text).toContain('https://discord.gg/cardclash');
  });

  it('sends the reminder 10 minutes before, and not to someone who turned reminders off', async () => {
    const play = await slot('session', 1);
    const a = await signIn('a@example.test');
    const b = await signIn('b@example.test');
    expect((await call('GET', `${S}/me`, b)).json().me.reminders).toBe(true);
    expect((await call('PUT', `${S}/me`, b, { reminders: false })).json().me.reminders).toBe(false);
    expect((await call('PUT', `${S}/me`, b, { reminders: 'no' })).statusCode).toBe(400);
    await call('POST', `${S}/slots/${play}/book`, a);
    await call('POST', `${S}/slots/${play}/book`, b);
    const service = playtestService(db, { site: 'https://gametronyx.com', api: 'https://scores.gametronyx.com' }, now);
    clock += 49 * 60_000; // 11 minutes before
    expect(service.queueStartingSoon()).toBe(0);
    clock += 60_000; // 10 minutes before
    expect(service.queueStartingSoon()).toBe(1);
    expect(outbox('season_starting').map((r) => r.to_email)).toEqual(['a@example.test']);
    expect(outbox('season_starting')[0].text).toContain('starts in about 10 minutes');
  });

  it('booking emails give the reader\'s zone with its offset, and attach a UTC calendar file', async () => {
    const play = await slot('session', 30);
    const session = await signIn('a@example.test'); // signed in from America/Chicago
    pastFirstRound();
    await call('POST', `${S}/slots/${play}/book`, session);
    const row = db.prepare(`SELECT text, attachments FROM pt_outbox WHERE kind = 'season_notice' ORDER BY id DESC LIMIT 1`).get() as {
      text: string;
      attachments: string;
    };
    expect(row.text).toMatch(/at 12:00 PM CST \(UTC\u22126\)/);
    const [file] = JSON.parse(row.attachments) as { filename: string; content: string; content_type: string }[];
    expect(file).toMatchObject({ filename: 'card-clash-session.ics', content_type: 'text/calendar' });
    const ics = Buffer.from(file.content, 'base64').toString();
    expect(ics).toContain('DTSTART:20261206T180000Z');
    expect(ics).toContain('DTEND:20261206T190000Z');
    expect(ics).toContain('METHOD:PUBLISH');

    // Cancelling the time sends a calendar cancellation for the same event.
    await call('DELETE', `${A}/slots/${play}`, 'tyler');
    clock += 5 * 60_000;
    expect(playtest.queueCancellations()).toBe(1);
    const cancel = db.prepare(`SELECT attachments FROM pt_outbox WHERE kind = 'season_notice' ORDER BY id DESC LIMIT 1`).get() as { attachments: string };
    const cics = Buffer.from((JSON.parse(cancel.attachments) as { content: string }[])[0].content, 'base64').toString();
    expect(cics).toContain('METHOD:CANCEL');
    expect(cics.match(/UID:(.*)/)![1]).toBe(ics.match(/UID:(.*)/)![1]);
  });

  it('a Vancouver reader sees UTC\u22127 in December, and an unknown zone falls back to UTC', async () => {
    const { utcOffset } = await import('../src/playtest/email.js');
    expect(utcOffset(new Date('2026-12-20T02:00:00Z'), 'America/Vancouver')).toBe('UTC\u22127');
    expect(utcOffset(new Date('2026-12-20T02:00:00Z'), 'America/Los_Angeles')).toBe('UTC\u22128');
    expect(utcOffset(new Date('2026-12-20T02:00:00Z'), 'Europe/Berlin')).toBe('UTC+1');
    expect(utcOffset(new Date('2026-12-20T02:00:00Z'), 'Asia/Kolkata')).toBe('UTC+5:30');
  });

  it('admin can see the roster and cancel a time, telling everyone booked', async () => {
    const w = await slot('welcome', 24);
    const session = await signIn('a@example.test');
    await call('PUT', `${S}/me`, session, { discord_name: 'sam' });
    await call('POST', `${S}/slots/${w}/book`, session);
    const roster = (await call('GET', `${A}/slots/${w}/roster`, 'tyler')).json();
    expect(roster).toEqual([expect.objectContaining({ email: 'a@example.test', discord_name: 'sam', status: 'confirmed' })]);
    expect((await call('DELETE', `${A}/slots/${w}`, 'tyler')).statusCode).toBe(200);
    clock += 5 * 60_000;
    playtest.queueCancellations();
    expect(outbox('season_notice').at(-1)!.subject).toMatch(/^Cancelled:/);
    expect((await call('GET', `${S}/me`, session)).json()).toMatchObject({ has_welcome: false, welcome_slots: [] });
  });
});

describe('the session summary (U38)', () => {
  const ics = (row: OutRow) =>
    (JSON.parse((db.prepare('SELECT attachments FROM pt_outbox WHERE id = ?').get(row.id) as { attachments: string }).attachments) as {
      filename: string;
      content: string;
    }[]).map((f) => ({ filename: f.filename, text: Buffer.from(f.content, 'base64').toString() }));

  it('emails the first round once, 5 minutes after the last pick: every time, a calendar link and file each, and the waitlist', async () => {
    await call('PATCH', A, 'tyler', { discord_invite: 'https://discord.gg/cardclash' });
    const [one, two, full] = [await slot('session', 72), await slot('session', 96), await slot('session', 48, 1)];
    const other = await signIn('b@example.test');
    pastFirstRound();
    await call('POST', `${S}/slots/${full}/book`, other);
    const session = await signIn('a@example.test'); // America/Chicago
    expect((await call('GET', `${S}/me`, session)).json().me.summary_pending).toBe(true);

    await call('POST', `${S}/slots/${two}/book`, session);
    await call('POST', `${S}/slots/${one}/book`, session);
    expect((await call('POST', `${S}/slots/${full}/book`, session)).json().message).toBe("That time is full. You're #1 on the waitlist.");
    clock += 3 * 60_000;
    await call('DELETE', `${S}/slots/${one}/book`, session); // changing their mind restarts the wait
    await call('POST', `${S}/slots/${one}/book`, session);
    clock += 4 * 60_000;
    expect(playtest.queueSummaries()).toBe(0);
    clock += 60_000;
    expect(playtest.queueSummaries()).toBe(1);
    expect(playtest.queueSummaries()).toBe(0);

    const mails = outbox().filter((r) => r.to_email === 'a@example.test' && r.kind !== 'season_nda' && r.kind !== 'signin_link');
    expect(mails.map((r) => r.kind)).toEqual(['season_booked']);
    const [mail] = mails;
    expect(mail).toMatchObject({ subject: "You're booked: 2 Card Clash playtest sessions", bulk: 0 });
    expect(mail.text).toContain('Discord: https://discord.gg/cardclash');
    // Soonest first, in the reader's zone; the waitlisted time listed apart, without a calendar file.
    expect(mail.text.indexOf('Tuesday, December 8 at 6:00 AM CST')).toBeLessThan(mail.text.indexOf('Wednesday, December 9 at 6:00 AM CST'));
    expect(mail.text).toMatch(/On the waitlist[^\n]*\nMonday, December 7 at 6:00 AM CST \(UTC\u22126\), 60 minutes \(#1 in line\)/);
    expect(mail.text.match(/Add to Google Calendar: https:\/\/calendar\.google\.com/g)).toHaveLength(2);
    expect(mail.html).toContain('Join the Discord');
    const files = ics(mail);
    expect(files.map((f) => f.filename)).toEqual(['card-clash-session-1.ics', 'card-clash-session-2.ics']);
    expect(files[0].text).toContain('DTSTART:20261208T120000Z');
    expect((await call('GET', `${S}/me`, session)).json().me.summary_pending).toBe(false);

    // Later changes are emailed one at a time, and a time change updates the same calendar event.
    await call('PATCH', `${A}/slots/${one}`, 'tyler', { starts_at: new Date(clock + 80 * 3_600_000).toISOString() });
    const moved = outbox('season_notice').filter((r) => r.to_email === 'a@example.test').at(-1)!;
    expect(moved.subject).toBe('Time changed: Card Clash playtest session');
    expect(ics(moved)[0].text.match(/UID:(.*)/)![1]).toBe(files[0].text.match(/UID:(.*)/)![1]);
  });

  it('goes straight away when a time they picked starts within 20 minutes', async () => {
    const soon = await slot('session', 0.3); // 18 minutes away
    const session = await signIn('a@example.test');
    await call('POST', `${S}/slots/${soon}/book`, session);
    expect(playtest.queueSummaries()).toBe(1);
  });

  it('sends nothing if they cancel everything before it goes, and starts over when they pick again', async () => {
    const play = await slot('session', 72);
    const session = await signIn('a@example.test');
    await call('POST', `${S}/slots/${play}/book`, session);
    await call('DELETE', `${S}/slots/${play}/book`, session);
    clock += 10 * 60_000;
    expect(playtest.queueSummaries()).toBe(0);
    expect(outbox('season_booked')).toHaveLength(0);
    await call('POST', `${S}/slots/${play}/book`, session);
    clock += 5 * 60_000;
    expect(playtest.queueSummaries()).toBe(1);
    expect(outbox('season_booked')[0].subject).toBe("You're booked: 1 Card Clash playtest session");
  });

  it('a seat that opens during the first round shows in the summary instead of its own email', async () => {
    const full = await slot('session', 72, 1);
    const first = await signIn('b@example.test');
    pastFirstRound();
    await call('POST', `${S}/slots/${full}/book`, first);
    const session = await signIn('a@example.test');
    await call('POST', `${S}/slots/${full}/book`, session);
    await call('DELETE', `${S}/slots/${full}/book`, first);
    expect(outbox('season_notice').filter((r) => r.to_email === 'a@example.test')).toHaveLength(0);
    clock += 5 * 60_000;
    playtest.queueSummaries();
    expect(outbox('season_booked')[0].subject).toBe("You're booked: 1 Card Clash playtest session");
    expect(outbox('season_booked')[0].text).not.toContain('waitlist');
  });

  it('only waitlisted: says so, with no calendar file', async () => {
    const full = await slot('session', 72, 1);
    const first = await signIn('b@example.test');
    pastFirstRound();
    await call('POST', `${S}/slots/${full}/book`, first);
    const session = await signIn('a@example.test');
    await call('POST', `${S}/slots/${full}/book`, session);
    clock += 5 * 60_000;
    playtest.queueSummaries();
    const [mail] = outbox('season_booked');
    expect(mail.subject).toBe("You're on the waitlist: Card Clash playtest");
    expect(db.prepare('SELECT attachments FROM pt_outbox WHERE id = ?').get(mail.id)).toEqual({ attachments: null });
  });
});

describe('times Tyler cancels (U42)', () => {
  const notices = (email: string) => outbox('season_notice').filter((r) => r.to_email === email);
  const files = (row: OutRow) =>
    JSON.parse((db.prepare('SELECT attachments FROM pt_outbox WHERE id = ?').get(row.id) as { attachments: string | null }).attachments ?? '[]') as {
      filename: string;
      content: string;
    }[];
  async function booked(email: string, slots: number[]) {
    const session = await signIn(email);
    for (const id of slots) expect((await call('POST', `${S}/slots/${id}/book`, session)).statusCode).toBe(200);
    db.prepare('UPDATE pt_people SET booked_mail_at = ? WHERE email = ?').run(now().toISOString(), email);
    return session;
  }
  const cancel = async (id: number) => expect((await call('DELETE', `${A}/slots/${id}`, 'tyler')).statusCode).toBe(200);

  it('go in one email each, 5 minutes after the last cancel, with what they still have booked', async () => {
    const [one, two, full, kept] = [await slot('session', 48), await slot('session', 72), await slot('session', 96, 1), await slot('session', 120)];
    await booked('b@example.test', [full]);
    await booked('a@example.test', [two, one, full, kept]); // waitlisted on the full one
    await cancel(two);
    clock += 4 * 60_000;
    await cancel(one);
    clock += 4 * 60_000;
    await cancel(full); // the wait is season-wide
    clock += 4 * 60_000;
    expect(playtest.queueCancellations()).toBe(0);
    expect(outbox('season_notice')).toHaveLength(0);
    clock += 60_000;
    expect(playtest.queueCancellations()).toBe(2);
    expect(playtest.queueCancellations()).toBe(0);

    const [mail] = notices('a@example.test');
    expect(notices('a@example.test')).toHaveLength(1);
    expect(mail).toMatchObject({ subject: 'Cancelled: 3 Card Clash playtest sessions', bulk: 0 });
    const [gone, left] = mail.text.split('You still have:');
    // Soonest first, in the reader's zone (America/Chicago).
    expect(gone).toMatch(/Monday, December 7 at 6:00 AM CST[^\n]*\nTuesday, December 8 at 6:00 AM CST[^\n]*\nWednesday, December 9 at 6:00 AM CST[^\n]*\(waitlist\)/);
    expect(left).toContain('Thursday, December 10 at 6:00 AM CST');
    expect(mail.text).toContain('Pick another time: https://gametronyx.com/playtest/card-clash');
    // A calendar cancellation for each seat they held; the waitlisted time never had one.
    expect(files(mail).map((f) => f.filename)).toEqual(['card-clash-cancelled-1.ics', 'card-clash-cancelled-2.ics']);
    for (const f of files(mail)) expect(Buffer.from(f.content, 'base64').toString()).toContain('METHOD:CANCEL');

    const [single] = notices('b@example.test');
    expect(single.subject).toBe('Cancelled: Card Clash playtest session');
    expect(single.text).not.toContain('You still have');
    expect(files(single).map((f) => f.filename)).toEqual(['card-clash-cancelled.ics']);
  });

  it('goes straight away to someone whose cancelled time starts within 20 minutes; the others wait', async () => {
    const [soon, later] = [await slot('session', 0.3), await slot('session', 72)];
    await booked('a@example.test', [soon, later]);
    await booked('b@example.test', [later]);
    await cancel(later);
    await cancel(soon);
    expect(playtest.queueCancellations()).toBe(1);
    expect(notices('a@example.test')[0].subject).toBe('Cancelled: 2 Card Clash playtest sessions');
    expect(notices('b@example.test')).toHaveLength(0);
    clock += 5 * 60_000;
    expect(playtest.queueCancellations()).toBe(1);
    expect(notices('b@example.test')).toHaveLength(1);
  });

  it('leaves out bookings the player dropped, times already started, and people since removed; still goes once the season is closed', async () => {
    const [past, dropped, later] = [await slot('session', 1), await slot('session', 48), await slot('session', 72)];
    const session = await booked('a@example.test', [past, dropped, later]);
    await booked('b@example.test', [later]);
    await call('DELETE', `${S}/slots/${dropped}/book`, session);
    clock += 90 * 60_000;
    for (const id of [past, dropped, later]) await cancel(id);
    const b = db.prepare(`SELECT id FROM pt_people WHERE email = 'b@example.test'`).get() as { id: number };
    expect((await call('DELETE', `${A}/people/${b.id}`, 'tyler')).statusCode).toBe(200);
    db.prepare(`UPDATE pt_seasons SET status = 'closed'`).run();
    clock += 5 * 60_000;
    expect(playtest.queueCancellations()).toBe(1);
    expect(outbox('season_notice').map((r) => [r.to_email, r.subject])).toEqual([['a@example.test', 'Cancelled: Card Clash playtest session']]);
  });
});

describe('inviting chosen people to chosen sessions (U43)', () => {
  const invite = (slot_ids: unknown, person_ids: unknown, again?: boolean) =>
    call('POST', `${A}/session-invites`, 'tyler', { slot_ids, person_ids, again });
  const idOf = async (email: string) =>
    ((await call('GET', `${A}/people`, 'tyler')).json() as { id: number; email: string }[]).find((p) => p.email === email)!.id;
  const seen = async (session: string) =>
    ((await call('GET', `${S}/me`, session)).json() as { sessions: { id: number; invited: boolean }[] }).sessions.map((x) => [x.id, x.invited]);
  const makePrivate = (id: number, on = true) => call('PATCH', `${A}/slots/${id}`, 'tyler', { invite_only: on });

  it('emails only the people ticked, once each, with the ticked times and a button that signs them in', async () => {
    await addPeople('Sam Lee <sam@example.test>\nbo@example.test\ncy@example.test');
    const [one, two, three] = [await slot('session', 48), await slot('session', 24), await slot('session', 72)];
    const res = await invite([one, two], [await idOf('sam@example.test'), await idOf('bo@example.test')]);
    expect(res.json()).toEqual({ queued: 2 });
    const rows = outbox('season_sessions');
    expect(rows.map((r) => [r.to_email, r.bulk])).toEqual([['sam@example.test', 1], ['bo@example.test', 1]]);
    expect(rows[0].text).toContain('Hi Sam,');
    // Never signed in, so no known zone: the season's (Vancouver). Soonest first, and not the unticked one.
    expect(rows[0].text).toMatch(/Sunday, December 6 at \d:00.AM \S+ \(UTC\u2212[78]\), 60 minutes\nMonday, December 7/);
    expect(rows[0].text).not.toContain('December 8');
    expect(rows[0].html).toContain('Monday, December 7');
    const note = 'Times are in Vancouver time. Tap the button to see them in yours.';
    expect(rows[0].text).toContain(note);
    expect(rows[0].html).toContain(note);
    expect(JSON.parse(rows[0].headers!)['List-Unsubscribe-Post']).toBe('List-Unsubscribe=One-Click');
    const redeemed = await call('POST', `${S}/redeem`, null, { token: linkIn(rows[0], '/signin'), timezone: 'America/Chicago' });
    const { session } = redeemed.json() as { session: string };
    await agreeNda(session);
    expect(await seen(session)).toEqual([[two, true], [one, true], [three, false]]);
    // Now their zone is known: their own time, and no note.
    await invite([three], [await idOf('sam@example.test')]);
    const later = outbox('season_sessions').at(-1)!;
    expect(later.text).toContain('December 8 at 6:00');
    expect(later.text + later.html).not.toContain('Vancouver');
    // It isn't the playtest email, so they're still due that one.
    expect((await call('GET', A, 'tyler')).json().stats.invite_due).toBe(3);
  });

  it('hides an invite-only session from everyone else, and refuses their booking', async () => {
    const sam = await signIn('sam@example.test');
    const bo = await signIn('bo@example.test');
    const open = await slot('session', 24);
    const secret = await slot('session', 48);
    expect((await makePrivate(secret)).json()).toMatchObject({ invite_only: true, invited_count: 0 });
    await invite([secret], [await idOf('sam@example.test')]);
    expect(await seen(sam)).toEqual([[open, false], [secret, true]]);
    expect(await seen(bo)).toEqual([[open, false]]);
    expect((await call('POST', `${S}/slots/${secret}/book`, bo)).statusCode).toBe(404);
    expect((await call('POST', `${S}/slots/${secret}/book`, sam)).statusCode).toBe(200);
    // Another edit leaves it private; opening it shows everyone.
    expect((await call('PATCH', `${A}/slots/${secret}`, 'tyler', { capacity: 5 })).json().invite_only).toBe(true);
    await makePrivate(secret, false);
    expect((await seen(bo)).map(([id]) => id)).toEqual([open, secret]);
  });

  it('someone already booked keeps their seat when a session goes invite only', async () => {
    const bo = await signIn('bo@example.test');
    const id = await slot('session', 24);
    await call('POST', `${S}/slots/${id}/book`, bo);
    await makePrivate(id);
    expect(await seen(bo)).toEqual([[id, false]]);
    await call('DELETE', `${S}/slots/${id}/book`, bo);
    expect(await seen(bo)).toEqual([]);
  });

  it('the NDA still comes first', async () => {
    const sam = await signIn('sam@example.test', false);
    const id = await slot('session', 24);
    await makePrivate(id);
    await invite([id], [await idOf('sam@example.test')]);
    expect(await seen(sam)).toEqual([]);
    expect((await call('POST', `${S}/slots/${id}/book`, sam)).statusCode).toBe(409);
  });

  it('a second send needs a clear yes, and shows who was invited and booked', async () => {
    const sam = await signIn('sam@example.test');
    const samId = await idOf('sam@example.test');
    const id = await slot('session', 24);
    await invite([id], [samId]);
    expect((await invite([id], [samId])).statusCode).toBe(409);
    expect(outbox('season_sessions')).toHaveLength(1);
    await call('POST', `${S}/slots/${id}/book`, sam);
    expect((await invite([id], [samId], true)).statusCode).toBe(200);
    expect(outbox('season_sessions')[1].text).toContain("(you're booked)");
    expect((await call('GET', `${A}/people`, 'tyler')).json()[0]).toMatchObject({ booked_slots: [id], invited_slots: [id] });
    expect((await call('GET', `${A}/slots`, 'tyler')).json()[0]).toMatchObject({ invited_count: 1 });
  });

  it('is all or nothing: refuses unsubscribed people, past or cancelled sessions, empty ticks, and a closed season', async () => {
    await addPeople('sam@example.test\nbo@example.test');
    const [samId, boId] = [await idOf('sam@example.test'), await idOf('bo@example.test')];
    const [ok, gone] = [await slot('session', 24), await slot('session', 48)];
    const past = await slot('session', -2);
    await call('DELETE', `${A}/slots/${gone}`, 'tyler');
    db.prepare('UPDATE pt_people SET unsubscribed_at = ? WHERE id = ?').run(now().toISOString(), boId);
    expect((await invite([ok], [samId, boId])).statusCode).toBe(409);
    expect((await invite([ok, gone], [samId])).statusCode).toBe(409);
    expect((await invite([past], [samId])).statusCode).toBe(409);
    expect((await invite([], [samId])).statusCode).toBe(400);
    expect((await invite([ok], [])).statusCode).toBe(400);
    expect((await invite('all', [samId])).statusCode).toBe(400);
    expect((await call('POST', `${A}/session-invites`, 'ada', { slot_ids: [ok], person_ids: [samId] })).statusCode).toBe(403);
    await call('PATCH', A, 'tyler', { status: 'closed' });
    expect((await invite([ok], [samId])).statusCode).toBe(409);
    expect(outbox('season_sessions')).toEqual([]);
    expect(db.prepare('SELECT COUNT(*) AS n FROM pt_slot_invites').get()).toEqual({ n: 0 });
  });

  it('previews and tests the wording, inviting nobody', async () => {
    const id = await slot('session', 24);
    await call('PATCH', A, 'tyler', { sessions_heading: 'Finals night' });
    const preview = (await call('GET', `${A}/preview/sessions?slots=${id}`, 'tyler')).json();
    expect(preview.html).toContain('Finals night');
    expect(preview.html).toContain('December 6');
    expect((await call('GET', `${A}/preview/sessions?slots=`, 'tyler')).json().text).toContain('the sessions you tick');
    expect((await call('POST', `${A}/test/sessions`, 'tyler', { to: 'me@example.test', slot_ids: [id] })).statusCode).toBe(200);
    expect(outbox('season_sessions_test')[0].subject).toMatch(/^\[Test\]/);
    expect(outbox('season_sessions')).toEqual([]);
  });

  it('goes out ahead of a queued playtest email, inside the daily limit, and leaves with the person', async () => {
    await addPeople('sam@example.test\nbo@example.test');
    await call('PATCH', A, 'tyler', { bulk_daily_limit: 1 });
    await call('POST', `${A}/send`, 'tyler', { kind: 'invite', expected: 2 });
    const id = await slot('session', 24);
    const samId = await idOf('sam@example.test');
    await invite([id], [samId]);
    const sent: Mail[] = [];
    await sendDue(db, async (m) => (sent.push(m), 'x'), now, { bulkPauseMs: 0 });
    expect(sent.map((m) => m.subject)).toEqual(["Card Clash: you're invited to a playtest session"]);
    expect((await call('DELETE', `${A}/people/${samId}`, 'tyler')).statusCode).toBe(200);
    expect(db.prepare('SELECT COUNT(*) AS n FROM pt_slot_invites').get()).toEqual({ n: 0 });
  });
});

describe('getting the build (U37)', () => {
  const builds = { builds_on: true, android_url: 'https://example.test/cc.apk', pc_url: 'https://example.test/cc-pc.zip' };
  const tick = () => {
    playtest.queueSummaries();
    playtest.queueBuilds();
    playtest.queueTestflight();
  };

  it('folds the steps into the session summary, with sections for the platforms they picked (U38)', async () => {
    await call('PATCH', A, 'tyler', builds);
    const [one, two] = [await slot('session', 72), await slot('session', 96)];
    const session = await signIn('a@example.test');
    await call('PUT', `${S}/me`, session, { platforms: ['iphone', 'pc'], testflight_to: 'a@example.test' });
    await call('POST', `${S}/slots/${one}/book`, session);
    clock += 4 * 60_000;
    await call('POST', `${S}/slots/${two}/book`, session);
    clock += 4 * 60_000; // 8 minutes after the first pick, 4 after the last
    tick();
    expect(outbox('season_booked')).toHaveLength(0);
    clock += 60_000;
    tick();
    clock += 10 * 60_000;
    tick();
    const [mail] = outbox('season_booked');
    expect(outbox('season_booked')).toHaveLength(1);
    expect(outbox('season_builds')).toHaveLength(0);
    expect(mail.bulk).toBe(0);
    expect(mail.subject).toBe("You're booked: 2 Card Clash playtest sessions");
    expect(mail.text).toContain('== Get Card Clash ==');
    expect(mail.text).toContain('== iPhone (TestFlight) ==');
    expect(mail.text).toContain('install TestFlight from the App Store');
    expect(mail.text).toContain('Your TestFlight invite goes to a@example.test, your Apple ID email');
    expect(mail.text).toContain('Download for PC: https://example.test/cc-pc.zip');
    expect(mail.text).not.toContain('Android');
    expect(mail.html).toContain('tap Accept, then Install');
    const page = (await call('GET', `${S}/me`, session)).json();
    expect(page.builds.ready).toBe(true);
    expect(page.builds.sections.map((x: { title: string }) => x.title)).toEqual(['iPhone (TestFlight)', 'PC']);
  });

  it('offers PC only while it has a link (A81)', async () => {
    await call('PATCH', A, 'tyler', { ...builds, pc_url: null });
    const play = await slot('session', 72);
    const session = await signIn('a@example.test');
    expect((await call('GET', `${S}/me`, session)).json().platforms).toEqual(['iphone', 'android']);
    await call('PUT', `${S}/me`, session, { platforms: ['pc'] }); // ticked before PC was switched off
    await call('POST', `${S}/slots/${play}/book`, session);
    clock += 10 * 60_000;
    tick();
    const [mail] = outbox('season_booked');
    expect(mail.text).toContain('== iPhone (TestFlight) ==');
    expect(mail.text).toContain('== Android ==');
    expect(mail.text).not.toContain('PC');
    const page = (await call('GET', `${S}/me`, session)).json();
    expect(page.builds.sections.map((x: { title: string }) => x.title)).toEqual(['iPhone (TestFlight)', 'Android']);
    expect((await call('GET', `${A}/preview/builds`, 'tyler')).json().text).not.toContain('PC');
  });

  it('waits while the build email is off, then catches up everyone booked; nobody unbooked or without the NDA', async () => {
    const play = await slot('session', 72);
    const booked = await signIn('a@example.test');
    await call('POST', `${S}/slots/${play}/book`, booked);
    await signIn('b@example.test');
    expect((await call('GET', `${S}/me`, booked)).json().builds).toEqual({ ready: false, sections: [] });
    clock += 60 * 60_000;
    tick();
    expect(outbox('season_builds')).toHaveLength(0);
    expect(outbox('season_booked')[0].text).not.toContain('TestFlight'); // the summary went while it was off
    await call('PATCH', A, 'tyler', builds);
    tick();
    expect(outbox('season_builds').map((r) => r.to_email)).toEqual(['a@example.test']);
    // No platform picked: all three, and iPhone players are told to tick iPhone.
    expect(outbox('season_builds')[0].text).toContain('Tick iPhone on the season page');
    expect(outbox('season_builds')[0].text).toContain('Get it for Android: https://example.test/cc.apk');
  });

  it("emails the engineer new iPhone players at the send times with a TestFlight CSV, and a changed address goes on the next list (A83)", async () => {
    await call('PATCH', A, 'tyler', { testflight_engineer: 'eng@example.test' });
    db.prepare(`UPDATE pt_seasons SET testflight_tz = 'UTC'`).run(); // the clock starts at 12:00 UTC, a send time
    const play = await slot('session', 72);
    await addPeople('Riley Q <riley@example.test>', true);
    const riley = await signIn('riley@example.test');
    await call('PUT', `${S}/me`, riley, { platforms: ['iphone'] });
    await call('POST', `${S}/slots/${play}/book`, riley);
    tick();
    expect(outbox('season_testflight')).toHaveLength(0); // ticking iPhone fills in no address (A82)
    expect((await call('GET', `${S}/me`, riley)).json().me.testflight_to).toBeNull();
    await call('PUT', `${S}/me`, riley, { testflight_to: 'riley@example.test' });
    tick();
    expect(outbox('season_testflight')).toHaveLength(0); // 12:00 has been handled: waits for 16:00
    clock += 4 * 3_600_000 - 60_000;
    tick();
    expect(outbox('season_testflight')).toHaveLength(0); // 15:59
    clock += 60_000;
    tick();
    tick();
    const [first] = outbox('season_testflight');
    expect(outbox('season_testflight')).toHaveLength(1); // 16:00, once
    expect(first.to_email).toBe('eng@example.test');
    expect(first.text).toContain('Riley Q <riley@example.test>');
    expect(first.text).toContain('Lists go at 6am, 12pm, 4pm and 10pm UTC time');
    const csv = JSON.parse((db.prepare('SELECT attachments FROM pt_outbox WHERE id = ?').get(first.id) as { attachments: string }).attachments);
    expect(Buffer.from(csv[0].content, 'base64').toString()).toBe('Riley,Q,riley@example.test\r\n');

    const sam = await signIn('sam@example.test');
    await call('PUT', `${S}/me`, sam, { platforms: ['iphone'], testflight_to: 'sam@example.test' });
    await call('POST', `${S}/slots/${play}/book`, sam);
    await call('PUT', `${S}/me`, riley, { testflight_to: 'riley.apple@example.test' });
    tick();
    expect(outbox('season_testflight')).toHaveLength(1);
    expect((await call('GET', `${A}/testflight`, 'tyler')).json().map((r: { listed_at: string | null }) => !!r.listed_at)).toEqual([false, false]); // Riley's new address and Sam are both due
    clock += 6 * 3_600_000; // 22:00
    tick();
    const second = outbox('season_testflight')[1];
    expect(second.text).toContain('<riley.apple@example.test>');
    expect(second.text).toContain('<sam@example.test>');
    clock += 8 * 3_600_000; // 06:00, nobody new: nothing sent
    tick();
    expect(outbox('season_testflight')).toHaveLength(2);
    expect((await call('POST', `${A}/testflight/send`, 'tyler')).statusCode).toBe(400); // nobody new
  });

  it('reads send times the way people type them, in the season zone', async () => {
    expect(parseTimes('22:00, 6am noon 4:30 pm, 6:00')).toBe('06:00,12:00,16:30,22:00');
    expect(parseTimes('midnight')).toBe('00:00');
    expect(() => parseTimes('25:00')).toThrow();
    expect(() => parseTimes('')).toThrow();
    expect(timesLabel('06:00,12:00,16:30,22:00')).toBe('6am, 12pm, 4:30pm and 10pm');
    // New York: 22:00 EDT is 02:00 UTC in summer; 06:00 EST is 11:00 UTC in winter.
    expect(lastSendTime('06:00,22:00', 'America/New_York', new Date('2026-07-01T03:00:00Z'))?.toISOString()).toBe('2026-07-01T02:00:00.000Z');
    expect(lastSendTime('06:00,22:00', 'America/New_York', new Date('2026-01-15T12:00:00Z'))?.toISOString()).toBe('2026-01-15T11:00:00.000Z');
    expect((await call('PATCH', A, 'tyler', { testflight_times: '6am, lunch' })).statusCode).toBe(400);
    expect((await call('PATCH', A, 'tyler', { testflight_times: '7, 19' })).statusCode).toBe(200);
    expect((await call('GET', A, 'tyler')).json()).toMatchObject({ testflight_times: '07:00,19:00', testflight_tz: 'America/Vancouver' });
  });

  it('checks the settings, and admin can preview and test the build email', async () => {
    expect((await call('PATCH', A, 'tyler', { android_url: 'http://insecure.test' })).statusCode).toBe(400);
    expect((await call('PATCH', A, 'tyler', { testflight_engineer: 'nope' })).statusCode).toBe(400);
    expect((await call('PUT', `${S}/me`, await signIn('a@example.test'), { testflight_to: 'nope' })).statusCode).toBe(400);
    expect((await call('PATCH', A, 'ada', builds)).statusCode).toBe(403);
    const preview = (await call('GET', `${A}/preview/builds`, 'tyler')).json();
    expect(preview.subject).toBe('Card Clash: how to get the game');
    expect(preview.html).toContain('iPhone (TestFlight)');
    expect((await call('POST', `${A}/test/builds`, 'tyler', { to: 'tyler@example.test' })).statusCode).toBe(200);
    expect(outbox('season_builds_test')[0].subject).toBe('[Test] Card Clash: how to get the game');
  });
});

describe('sending', () => {
  const sentTo: string[] = [];
  const transport = async (mail: Mail) => {
    sentTo.push(mail.to);
    return `id-${sentTo.length}`;
  };
  beforeEach(() => (sentTo.length = 0));

  it('sends notices first and keeps bulk mail under the daily limit', async () => {
    await call('PATCH', A, 'tyler', { bulk_daily_limit: 2 });
    await addPeople('a@example.test\nb@example.test\nc@example.test');
    await call('POST', `${A}/send`, 'tyler', { kind: 'invite', expected: 3 });
    await call('POST', `${A}/test/invite`, 'tyler', { to: 'tyler@example.test' });

    expect(await sendDue(db, transport, now, { bulkPauseMs: 0 })).toMatchObject({ sent: 3 });
    expect(sentTo).toEqual(['tyler@example.test', 'a@example.test', 'b@example.test']);
    expect(await sendDue(db, transport, now, { bulkPauseMs: 0 })).toMatchObject({ sent: 0 });
    clock += 24 * 3_600_000 + 1000;
    expect(await sendDue(db, transport, now, { bulkPauseMs: 0 })).toMatchObject({ sent: 1 });
    expect(sentTo.at(-1)).toBe('c@example.test');
  });

  it('retries a failure later, and records mail as disabled without a key', async () => {
    await addPeople('a@example.test');
    await call('POST', `${A}/test/signin`, 'tyler', { to: 'tyler@example.test' });
    const failing = async () => {
      throw new Error('Resend 500');
    };
    expect(await sendDue(db, failing, now)).toMatchObject({ retry: 1 });
    expect(await sendDue(db, transport, now)).toMatchObject({ sent: 0 }); // not due yet
    clock += 2 * 60_000;
    expect(await sendDue(db, transport, now)).toMatchObject({ sent: 1 });

    await call('POST', `${A}/test/invite`, 'tyler', { to: 'tyler@example.test' });
    expect(await sendDue(db, null, now)).toMatchObject({ disabled: 1 });
    expect((await call('GET', A, 'tyler')).json().email.disabled).toBe(1);
  });
});
