// Playtest seasons (docs/DESIGN.md §17): Tyler's list of people, the two one-button emails, passwordless
// sign-in and session booking with a required Discord welcome first. Playtesters never make a Gametronyx account:
// each person on a season's list signs in with emailed links, and their session is a random token stored hashed.
import { createHash, randomBytes } from 'node:crypto';
import type { Db } from '../db.js';
import {
  bookedMail, buildMail, bulkSentLastDay, csvRow, enqueue, groupMail, icsEvent, noticeMail, signinLinkMail, utcOffset,
  type BookedTime, type BuildSection, type Mail,
} from './email.js';

export class PlaytestError extends Error {
  constructor(
    public statusCode: number,
    message: string,
  ) {
    super(message);
  }
}

export interface SeasonRow {
  slug: string;
  name: string;
  game_name: string;
  dates: string;
  pitch: string;
  intro: string;
  status: 'active' | 'closed';
  require_welcome: number;
  discord_invite: string | null;
  bulk_daily_limit: number;
  invite_subject: string;
  invite_heading: string;
  invite_body: string;
  invite_button: string;
  signin_subject: string;
  signin_heading: string;
  signin_body: string;
  signin_button: string;
  signin_launched_at: string | null;
  /** The invite to chosen sessions, sent to chosen people (U43). */
  sessions_subject: string;
  sessions_heading: string;
  sessions_body: string;
  sessions_button: string;
  video_url: string | null;
  video_label: string;
  /** What playtesters agree to before anything else; empty for no NDA. */
  nda_text: string;
  /** 1: the build email goes out after each person's first booking (U37). */
  builds_on: number;
  build_subject: string;
  build_heading: string;
  build_body: string;
  /** TestFlight steps for iPhone players. */
  ios_note: string;
  android_url: string | null;
  android_note: string;
  pc_url: string | null;
  pc_note: string;
  /** Who adds iPhone players to TestFlight; gets a list at each send time when there's someone new. */
  testflight_engineer: string | null;
  testflight_sent_at: string | null;
  /** When the engineer's list can go, e.g. "06:00,12:00,16:00,22:00", in testflight_tz (A83). */
  testflight_times: string;
  testflight_tz: string;
  /** The last send time already handled. */
  testflight_slot_at: string | null;
  created_at: string;
}

export interface PersonRow {
  id: number;
  season: string;
  email: string;
  email_lc: string;
  name: string | null;
  source: string;
  invite_sent_at: string | null;
  interested_at: string | null;
  signin_sent_at: string | null;
  first_signin_at: string | null;
  unsubscribed_at: string | null;
  platforms: string;
  discord_name: string | null;
  timezone: string | null;
  /** 1: email a reminder 10 minutes before each booked session. */
  reminders: number;
  /** Where Apple sends their TestFlight invite (iPhone players). */
  testflight_to: string | null;
  /** When they were last on a list sent to the engineer; cleared when the address changes. */
  testflight_listed_at: string | null;
  build_sent_at: string | null;
  /** Their latest pick or cancel while the session summary waits (U38). */
  picked_at: string | null;
  /** When the session summary went; until then, their bookings send no email of their own. */
  booked_mail_at: string | null;
  created_at: string;
}

export interface SlotRow {
  id: number;
  season: string;
  kind: 'session' | 'welcome';
  starts_at: string;
  duration_min: number;
  capacity: number;
  channel: string | null;
  notes: string | null;
  status: 'open' | 'draft' | 'cancelled';
  /** 1: only invited people (and anyone already booked) see and book it (U43). */
  invite_only: number;
  created_at: string;
}

interface SignupRow {
  id: number;
  slot_id: number;
  person_id: number;
  status: 'confirmed' | 'waitlisted' | 'cancelled';
  created_at: string;
  promoted_at: string | null;
  cancelled_at: string | null;
  join_sent_at: string | null;
  /** Set when Tyler cancels the time, to what the booking was, until the cancellation email is queued (U42). */
  cancel_owed: 'confirmed' | 'waitlisted' | null;
}

export type EmailKind = 'invite' | 'signin';
export const EMAIL_KINDS: EmailKind[] = ['invite', 'signin'];
export const PLATFORMS = ['iphone', 'android', 'pc'] as const;
/** The reminder goes this long before a session (Tyler, 2026-12-03). */
export const REMINDER_MINUTES = 10;
/** The build email waits this long after a first booking, so people can tick their platforms first (A75). */
export const BUILD_DELAY_MINUTES = 10;
/** The session summary goes this long after someone's last pick in their first round (Tyler, 2026-12-16, U38)... */
export const SUMMARY_QUIET_MINUTES = 5;
/** ...or straight away if a time they picked starts within this long (A84). */
export const SUMMARY_SOON_MINUTES = 20;
/** Cancellation emails wait this long after Tyler's last cancel, so several go as one (Tyler, 2026-12-22, U42)... */
export const CANCEL_QUIET_MINUTES = 5;
/** ...or go straight away to anyone whose cancelled time starts within this long (A96). */
export const CANCEL_SOON_MINUTES = 20;

const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

const DAY = 86_400_000;
export const TTL = {
  interest: 90 * DAY,
  unsubscribe: 365 * DAY,
  /** The sign-in link in the season's second email: it has to last until people get round to it. */
  groupSignin: 21 * DAY,
  /** A link asked for on the site. */
  signin: DAY,
  session: 90 * DAY,
};

const hash = (token: string) => createHash('sha256').update(token).digest('hex');
/** Names one exact wording of the NDA. */
const ndaVersion = (text: string) => hash(text).slice(0, 16);

export interface Urls {
  /** The public site, e.g. https://gametronyx.com */
  site: string;
  /** This server, e.g. https://scores.gametronyx.com (for the one-click unsubscribe POST). */
  api: string;
}

export function playtestService(db: Db, urls: Urls, now: () => Date = () => new Date()) {
  const iso = () => now().toISOString();
  const tx = <T>(fn: () => T): T => {
    db.exec('BEGIN IMMEDIATE');
    try {
      const out = fn();
      db.exec('COMMIT');
      return out;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  };

  // --- tokens ------------------------------------------------------------------------------------------------

  function mint(kind: string, personId: number, ttlMs: number): string {
    const token = randomBytes(24).toString('base64url');
    db.prepare('INSERT INTO pt_tokens (hash, kind, person_id, expires_at, created_at) VALUES (?, ?, ?, ?, ?)').run(
      hash(token), kind, personId, new Date(now().getTime() + ttlMs).toISOString(), iso(),
    );
    return token;
  }

  function personFor(token: unknown, kind: string): PersonRow | null {
    if (typeof token !== 'string' || token.length < 10 || token.length > 200) return null;
    const row = db
      .prepare(
        `SELECT p.* FROM pt_tokens t JOIN pt_people p ON p.id = t.person_id WHERE t.hash = ? AND t.kind = ? AND t.expires_at > ?`,
      )
      .get(hash(token), kind, iso()) as PersonRow | undefined;
    return row ?? null;
  }

  // --- seasons and people --------------------------------------------------------------------------------------

  function season(slug: string): SeasonRow {
    const row = db.prepare('SELECT * FROM pt_seasons WHERE slug = ?').get(slug) as SeasonRow | undefined;
    if (!row) throw new PlaytestError(404, 'No such playtest.');
    return row;
  }

  const personById = (id: number) => db.prepare('SELECT * FROM pt_people WHERE id = ?').get(id) as PersonRow | undefined;

  const signinUrl = (p: PersonRow, ttl: number) => `${urls.site}/signin#t=${mint('signin', p.id, ttl)}`;
  function unsubscribeLinks(p: PersonRow) {
    const token = mint('unsubscribe', p.id, TTL.unsubscribe);
    return { page: `${urls.site}/unsubscribe#t=${token}`, post: `${urls.api}/api/playtest/unsubscribe/one-click?t=${token}` };
  }

  function copyFor(s: SeasonRow, kind: EmailKind) {
    return kind === 'invite'
      ? { subject: s.invite_subject, heading: s.invite_heading, body: s.invite_body, button: s.invite_button }
      : { subject: s.signin_subject, heading: s.signin_heading, body: s.signin_body, button: s.signin_button };
  }

  // --- the NDA (U36) -------------------------------------------------------------------------------------------

  function agreement(p: PersonRow) {
    return db
      .prepare('SELECT nda_text, nda_version, agreed_at FROM pt_nda_agreements WHERE season = ? AND email_lc = ?')
      .get(p.season, p.email_lc) as { nda_text: string; nda_version: string; agreed_at: string } | undefined;
  }

  /** True while this person still has to agree. Until then they get no intro, Discord invite or session booking. */
  const needsNda = (s: SeasonRow, p: PersonRow) => !!s.nda_text && !agreement(p);
  const discordFor = (s: SeasonRow, p: PersonRow) => (needsNda(s, p) ? null : s.discord_invite);
  const ndaLine = (s: SeasonRow, p: PersonRow) =>
    needsNda(s, p) ? `Before you play, agree to the short playtest NDA to get the Discord link: ${urls.site}/playtest/${s.slug}` : '';

  const video = (s: SeasonRow) => (s.video_url ? { label: s.video_label, url: s.video_url } : null);

  /** Both season emails now open the season page signed in (U33): the invite's button is "Pick my sessions",
   *  with the explainer video linked above it. */
  function seasonMail(s: SeasonRow, kind: EmailKind, p: PersonRow): Mail {
    const url = signinUrl(p, TTL.groupSignin);
    return groupMail({
      to: p.email, name: p.name, season: s.name, ...copyFor(s, kind), url,
      secondary: kind === 'invite' ? video(s) : null,
      unsubscribe: unsubscribeLinks(p),
    });
  }

  function queueSeasonMail(s: SeasonRow, kind: EmailKind, p: PersonRow, bulk: boolean) {
    enqueue(db, seasonMail(s, kind, p), `season_${kind}`, iso(), bulk);
    db.prepare(`UPDATE pt_people SET ${kind}_sent_at = ? WHERE id = ?`).run(iso(), p.id);
  }

  function due(s: SeasonRow, kind: EmailKind): PersonRow[] {
    const where =
      kind === 'invite' ? 'invite_sent_at IS NULL AND signin_sent_at IS NULL' : 'interested_at IS NOT NULL AND signin_sent_at IS NULL';
    return db
      .prepare(`SELECT * FROM pt_people WHERE season = ? AND unsubscribed_at IS NULL AND ${where} ORDER BY id`)
      .all(s.slug) as unknown as PersonRow[];
  }

  // --- slots ---------------------------------------------------------------------------------------------------

  const endsAt = (slot: SlotRow) => new Date(new Date(slot.starts_at).getTime() + slot.duration_min * 60_000).toISOString();

  function counts(slotId: number) {
    return db
      .prepare(
        `SELECT SUM(status = 'confirmed') AS confirmed, SUM(status = 'waitlisted') AS waitlisted FROM pt_signups WHERE slot_id = ?`,
      )
      .get(slotId) as { confirmed: number | null; waitlisted: number | null };
  }

  function liveSignup(slotId: number, personId: number): SignupRow | undefined {
    return db
      .prepare(`SELECT * FROM pt_signups WHERE slot_id = ? AND person_id = ? AND status IN ('confirmed', 'waitlisted')`)
      .get(slotId, personId) as SignupRow | undefined;
  }

  const isInvited = (slotId: number, personId: number) =>
    !!db.prepare('SELECT 1 FROM pt_slot_invites WHERE slot_id = ? AND person_id = ?').get(slotId, personId);
  /** An invite-only session exists only for the people invited to it, and anyone who already has a seat (U43). */
  const canSee = (slot: SlotRow, personId: number) =>
    !slot.invite_only || isInvited(slot.id, personId) || !!liveSignup(slot.id, personId);

  function position(signup: SignupRow): number | null {
    if (signup.status !== 'waitlisted') return null;
    const row = db
      .prepare(`SELECT COUNT(*) AS n FROM pt_signups WHERE slot_id = ? AND status = 'waitlisted' AND id <= ?`)
      .get(signup.slot_id, signup.id) as { n: number };
    return row.n;
  }

  function slotOut(s: SeasonRow, slot: SlotRow, personId: number | null) {
    const c = counts(slot.id);
    const confirmed = c.confirmed ?? 0;
    const mine = personId ? liveSignup(slot.id, personId) : undefined;
    return {
      id: slot.id,
      game_slug: s.slug,
      game_name: s.game_name,
      kind: slot.kind,
      starts_at: slot.starts_at,
      ends_at: endsAt(slot),
      duration_min: slot.duration_min,
      capacity: slot.capacity,
      seats_left: Math.max(0, slot.capacity - confirmed),
      waitlist_count: c.waitlisted ?? 0,
      status: slot.status,
      invited: !!personId && isInvited(slot.id, personId),
      my_signup: mine ? { id: mine.id, status: mine.status, position: position(mine), remind_4h: false } : null,
    };
  }

  function upcomingSlots(slug: string, kind: SlotRow['kind'] | null): SlotRow[] {
    // Sessions stay listed until they end, so someone running late can still see the time.
    const cutoff = iso();
    return (
      db
        .prepare(`SELECT * FROM pt_slots WHERE season = ? AND status = 'open' ${kind ? 'AND kind = ?' : ''} ORDER BY starts_at, id`)
        .all(...(kind ? [slug, kind] : [slug])) as unknown as SlotRow[]
    ).filter((slot) => endsAt(slot) > cutoff);
  }

  function liveWelcome(personId: number): SignupRow | undefined {
    return db
      .prepare(
        `SELECT g.* FROM pt_signups g JOIN pt_slots s ON s.id = g.slot_id
         WHERE g.person_id = ? AND s.kind = 'welcome' AND g.status IN ('confirmed', 'waitlisted') AND s.status != 'cancelled'
         ORDER BY g.id DESC LIMIT 1`,
      )
      .get(personId) as SignupRow | undefined;
  }

  function liveSessionCount(personId: number): number {
    return (
      db
        .prepare(
          `SELECT COUNT(*) AS n FROM pt_signups g JOIN pt_slots s ON s.id = g.slot_id
           WHERE g.person_id = ? AND s.kind = 'session' AND g.status IN ('confirmed', 'waitlisted') AND s.status != 'cancelled'`,
        )
        .get(personId) as { n: number }
    ).n;
  }

  const fmtWhen = (slot: SlotRow, tz: string | null) => {
    const opts: Intl.DateTimeFormatOptions = {
      weekday: 'long', month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short',
    };
    // The reader's zone (from their browser at sign-in), named and with its UTC offset, so "PDT" in December
    // (Vancouver's permanent UTC−7) can't be misread. Unknown zone: UTC.
    const at = new Date(slot.starts_at);
    for (const zone of [tz || 'UTC', 'UTC']) {
      try {
        return `${at.toLocaleString('en-US', { ...opts, timeZone: zone })} (${utcOffset(at, zone)})`;
      } catch {
        /* a zone this server doesn't know: fall back to UTC */
      }
    }
    return at.toISOString();
  };

  const slotLabel = (s: SeasonRow, slot: SlotRow) =>
    slot.kind === 'welcome' ? `${s.game_name}: 15-min Discord welcome` : `${s.game_name} playtest session`;

  function calendarUrl(s: SeasonRow, slot: SlotRow) {
    const stamp = (d: string) => d.replace(/[-:]/g, '').replace(/\.\d{3}/, '');
    const q = new URLSearchParams({
      action: 'TEMPLATE',
      text: slotLabel(s, slot),
      dates: `${stamp(slot.starts_at)}/${stamp(endsAt(slot))}`,
      details: `On Discord. Details: ${urls.site}/playtest/${s.slug}`,
    });
    return `https://calendar.google.com/calendar/render?${q.toString()}`;
  }

  function calendarFile(s: SeasonRow, p: PersonRow, slot: SlotRow, cancelled = false, filename?: string) {
    return icsEvent({
      uid: `pt-${slot.id}-${p.id}@gametronyx.com`,
      start: slot.starts_at,
      end: endsAt(slot),
      title: slotLabel(s, slot),
      description: `On Discord${discordFor(s, p) ? `: ${discordFor(s, p)}` : ''}. Change or cancel: ${urls.site}/playtest/${s.slug}`,
      url: `${urls.site}/playtest/${s.slug}`,
      now: iso(),
      // Seconds since the slot was made: grows with every change, as calendars need.
      sequence: Math.max(0, Math.floor((now().getTime() - Date.parse(slot.created_at)) / 1000)),
      cancelled,
      filename,
    });
  }

  function notify(s: SeasonRow, p: PersonRow, slot: SlotRow, subject: string, lead: string, ics: 'add' | null = 'add') {
    enqueue(
      db,
      noticeMail(p.email, subject, p.name, [
        lead,
        `${slotLabel(s, slot)}\n${fmtWhen(slot, p.timezone)}, ${slot.duration_min} minutes`,
        discordFor(s, p) ? `Discord: ${discordFor(s, p)}` : '',
        ndaLine(s, p),
        ics === 'add' ? `Add it to your calendar: open the attached file, or ${calendarUrl(s, slot)}` : '',
        `Change or cancel: ${urls.site}/playtest/${s.slug}`,
      ], ics ? [calendarFile(s, p, slot)] : null),
      'season_notice',
      iso(),
    );
  }

  /** Fill open seats from the waitlist, oldest first, and tell each person promoted. */
  function promote(s: SeasonRow, slot: SlotRow) {
    for (;;) {
      if ((counts(slot.id).confirmed ?? 0) >= slot.capacity) return;
      const next = db
        .prepare(`SELECT * FROM pt_signups WHERE slot_id = ? AND status = 'waitlisted' ORDER BY id LIMIT 1`)
        .get(slot.id) as SignupRow | undefined;
      if (!next) return;
      db.prepare(`UPDATE pt_signups SET status = 'confirmed', promoted_at = ? WHERE id = ?`).run(iso(), next.id);
      const p = personById(next.person_id);
      // Still in their first round: the summary will show the seat as theirs.
      if (p?.booked_mail_at) notify(s, p, slot, `A seat opened: ${slotLabel(s, slot)}`, "Good news: a seat opened up and it's yours.");
    }
  }

  function cancelSignup(s: SeasonRow, slot: SlotRow, signup: SignupRow) {
    db.prepare(`UPDATE pt_signups SET status = 'cancelled', cancelled_at = ? WHERE id = ?`).run(iso(), signup.id);
    if (signup.status === 'confirmed') promote(s, slot);
  }

  function slotFor(s: SeasonRow, id: number): SlotRow {
    const slot = db.prepare('SELECT * FROM pt_slots WHERE id = ? AND season = ?').get(id, s.slug) as SlotRow | undefined;
    if (!slot) throw new PlaytestError(404, 'No such session.');
    return slot;
  }

  // --- getting the build (U37) --------------------------------------------------------------------------------

  /** The platforms players can pick. PC only once it has a link: Card Clash is for phones, with PC builds handed out
   *  by hand as a backup (A81). */
  function offered(s: SeasonRow) {
    return PLATFORMS.filter((x) => x !== 'pc' || !!s.pc_url);
  }

  /** One section per offered platform they picked (all offered if none): Android and PC are links, iPhone is TestFlight. */
  function buildSections(s: SeasonRow, chosen: string[], testflightTo: string | null, onPage = false): BuildSection[] {
    const where = onPage ? 'above' : 'on the season page';
    const picked = offered(s).filter((x) => chosen.includes(x));
    const show = picked.length ? picked : offered(s);
    const notReady = (what: string) => `The ${what} version isn't ready yet. It'll be ${onPage ? 'here' : 'on the season page'} as soon as it is.`;
    return show.map((platform) => {
      if (platform === 'iphone')
        return {
          title: 'iPhone (TestFlight)',
          body: s.ios_note,
          extra:
            chosen.includes('iphone') && testflightTo
              ? `Your TestFlight invite goes to ${testflightTo}, your Apple ID email. Wrong address? Change it ${where}.`
              : `On iPhone? Tick iPhone ${where} and enter your Apple ID email, so we can add you to TestFlight.`,
        };
      if (platform === 'android')
        return s.android_url
          ? { title: 'Android', button: { label: 'Get it for Android', url: s.android_url }, body: s.android_note }
          : { title: 'Android', body: notReady('Android') };
      return s.pc_url
        ? { title: 'PC', button: { label: 'Download for PC', url: s.pc_url }, body: s.pc_note }
        : { title: 'PC', body: notReady('PC') };
    });
  }

  function buildMailFor(s: SeasonRow, p: PersonRow): Mail {
    return buildMail({
      to: p.email, name: p.name, subject: s.build_subject, heading: s.build_heading, body: s.build_body,
      sections: buildSections(s, splitPlatforms(p.platforms), p.testflight_to),
      pageUrl: `${urls.site}/playtest/${s.slug}`,
    });
  }

  /** iPhone players the engineer hasn't been sent yet: booked, agreed to the NDA, with an address for the invite. */
  function testflightDue(s: SeasonRow): PersonRow[] {
    return (
      db
        .prepare(
          `SELECT * FROM pt_people WHERE season = ? AND testflight_to IS NOT NULL AND testflight_listed_at IS NULL
             AND (',' || platforms || ',') LIKE '%,iphone,%' ORDER BY id`,
        )
        .all(s.slug) as unknown as PersonRow[]
    ).filter((p) => liveSessionCount(p.id) > 0 && !needsNda(s, p));
  }

  /** The engineer's email: the new iPhone players, listed and as a CSV for App Store Connect's tester import. */
  function sendTestflightList(s: SeasonRow, people: PersonRow[]) {
    const day = iso().slice(0, 10);
    const csv = people
      .map((p) => {
        const [first = '', ...rest] = (p.name ?? '').split(/\s+/).filter(Boolean);
        return csvRow([first, rest.join(' '), p.testflight_to]);
      })
      .join('\r\n');
    const n = people.length === 1 ? '1 new iPhone tester' : `${people.length} new iPhone testers`;
    enqueue(
      db,
      {
        ...noticeMail(s.testflight_engineer!, `${s.game_name} playtest: ${n} for TestFlight`, null, [
          `${n} for the ${s.game_name} playtest. Please add them to the external TestFlight group so Apple emails them an invite. ` +
            "They've been told to expect it within a day.",
          people.map((p) => `${p.name ? `${p.name} ` : ''}<${p.testflight_to}>`).join('\n'),
          'The attached CSV (first name, last name, email; no header) is for App Store Connect: TestFlight → your external group → ' +
            'Testers → + → Import from CSV file.',
          `You'll get another email when more people sign up. Lists go at ${timesLabel(s.testflight_times)} ${zoneLabel(s.testflight_tz)} time, only when there's someone new.`,
        ]),
        attachments: [{ filename: `${s.slug}-testflight-${day}.csv`, content: Buffer.from(`${csv}\r\n`).toString('base64'), content_type: 'text/csv' }],
      },
      'season_testflight',
      iso(),
    );
    const mark = db.prepare('UPDATE pt_people SET testflight_listed_at = ? WHERE id = ?');
    for (const p of people) mark.run(iso(), p.id);
    db.prepare('UPDATE pt_seasons SET testflight_sent_at = ? WHERE slug = ?').run(iso(), s.slug);
  }

  // --- the session summary (U38) ----------------------------------------------------------------------------

  /** Their live bookings on times that haven't ended, soonest first. */
  function liveBookings(personId: number) {
    const cutoff = iso();
    return (
      db
        .prepare(
          `SELECT g.id AS signup_id, g.status AS signup_status, s.* FROM pt_signups g JOIN pt_slots s ON s.id = g.slot_id
           WHERE g.person_id = ? AND g.status IN ('confirmed', 'waitlisted') AND s.status != 'cancelled' ORDER BY s.starts_at, s.id`,
        )
        .all(personId) as unknown as (SlotRow & { signup_id: number; signup_status: SignupRow['status'] })[]
    ).filter((slot) => endsAt(slot) > cutoff);
  }

  /** One email with every time from their first round, a calendar link and file for each booked one, and the build
   *  steps when the build email is on (then it doesn't go separately). Null if they've nothing booked any more. */
  function summaryFor(s: SeasonRow, p: PersonRow): { mail: Mail; withBuild: boolean } | null {
    const all = liveBookings(p.id);
    if (!all.length) return null;
    const time = (slot: SlotRow & { signup_id: number }): BookedTime => ({
      when: fmtWhen(slot, p.timezone),
      minutes: slot.duration_min,
      title: slot.kind === 'welcome' ? slotLabel(s, slot) : null,
    });
    const confirmed = all.filter((x) => x.signup_status === 'confirmed');
    const waiting = all.filter((x) => x.signup_status === 'waitlisted');
    const withBuild =
      !!s.builds_on && !p.build_sent_at && !needsNda(s, p) && all.some((x) => x.kind === 'session');
    const mail = bookedMail({
      to: p.email,
      name: p.name,
      game: s.game_name,
      booked: confirmed.map((slot) => ({ ...time(slot), calendarUrl: calendarUrl(s, slot) })),
      waitlisted: waiting.map((slot) => {
        const signup = db.prepare('SELECT * FROM pt_signups WHERE id = ?').get(slot.signup_id) as unknown as SignupRow;
        return { ...time(slot), position: position(signup) };
      }),
      discord: discordFor(s, p),
      reminders: !!p.reminders,
      pageUrl: `${urls.site}/playtest/${s.slug}`,
      build: withBuild
        ? { heading: s.build_heading, body: s.build_body, sections: buildSections(s, splitPlatforms(p.platforms), p.testflight_to) }
        : null,
      attachments: confirmed.map((slot, i) =>
        calendarFile(s, p, slot, false, confirmed.length > 1 ? `${s.slug}-session-${i + 1}.ics` : `${s.slug}-session.ics`),
      ),
    });
    return { mail, withBuild };
  }

  /** One email for every time Tyler cancelled on them, with what they still have booked and a calendar cancellation
   *  for each seat they held (U42). */
  function cancelledMail(s: SeasonRow, p: PersonRow, gone: (SlotRow & { cancel_owed: SignupRow['cancel_owed'] })[]): Mail {
    const many = gone.length > 1;
    const line = (slot: SlotRow, waiting: boolean) =>
      `${slot.kind === 'welcome' ? `${slotLabel(s, slot)}: ` : ''}${fmtWhen(slot, p.timezone)}, ${slot.duration_min} minutes${waiting ? ' (waitlist)' : ''}`;
    const held = gone.filter((slot) => slot.cancel_owed === 'confirmed');
    const left = liveBookings(p.id);
    const files = held.map((slot, i) =>
      calendarFile(s, p, slot, true, held.length > 1 ? `${s.slug}-cancelled-${i + 1}.ics` : `${s.slug}-cancelled.ics`),
    );
    return noticeMail(
      p.email,
      many ? `Cancelled: ${gone.length} ${s.game_name} playtest sessions` : `Cancelled: ${slotLabel(s, gone[0])}`,
      p.name,
      [
        many ? `Sorry, these ${gone.length} ${s.game_name} playtest sessions were cancelled:` : `Sorry, this ${s.game_name} playtest session was cancelled:`,
        gone.map((slot) => line(slot, slot.cancel_owed === 'waitlisted')).join('\n'),
        left.length ? `You still have:\n${left.map((slot) => line(slot, slot.signup_status === 'waitlisted')).join('\n')}` : '',
        files.length
          ? `If you added ${files.length > 1 ? 'them' : 'it'} to your calendar, delete ${files.length > 1 ? 'them' : 'it'} there or open the attached ${files.length > 1 ? 'files' : 'file'}.`
          : '',
        `Pick another time: ${urls.site}/playtest/${s.slug}`,
      ],
      files,
    );
  }

  // --- what a playtester sees ----------------------------------------------------------------------------------

  function page(p: PersonRow) {
    const s = season(p.season);
    const welcome = liveWelcome(p.id);
    const agreed = agreement(p);
    const locked = needsNda(s, p);
    const slotsOf = (kind: SlotRow['kind']) =>
      s.status !== 'active'
        ? []
        : upcomingSlots(s.slug, kind)
            .filter((slot) => canSee(slot, p.id))
            .map((slot) => slotOut(s, slot, p.id))
            // Someone who booked before the NDA existed can still see and cancel their own bookings.
            .filter((slot) => !locked || slot.my_signup);
    return {
      slug: s.slug,
      name: s.name,
      dates: s.dates,
      // The intro says how to get the game, so it waits for the NDA like the Discord invite.
      intro: locked ? '' : s.intro,
      game_name: s.game_name,
      game_pitch: s.pitch,
      status: s.status,
      require_welcome: !!s.require_welcome,
      has_welcome: !!welcome,
      // The invite is shown once the welcome is booked, so everyone arrives knowing when to show up.
      discord_invite_url: !s.require_welcome || welcome ? discordFor(s, p) : null,
      video_url: s.video_url,
      video_label: s.video_label,
      platforms: offered(s),
      // Once agreed, the wording they agreed to, even if it has been edited since.
      nda: agreed
        ? { text: agreed.nda_text, version: agreed.nda_version, agreed_at: agreed.agreed_at }
        : s.nda_text
          ? { text: s.nda_text, version: ndaVersion(s.nda_text), agreed_at: null }
          : null,
      me: {
        name: p.name, email: p.email, platforms: splitPlatforms(p.platforms), discord_name: p.discord_name, reminders: !!p.reminders,
        testflight_to: p.testflight_to, testflight_listed: !!p.testflight_listed_at,
        // Their first round of picks is emailed together, a few minutes after the last one (U38).
        summary_pending: !p.booked_mail_at,
      },
      // How to get the game: once they've agreed and booked. `ready` is false until Tyler switches the build email on.
      builds:
        !locked && liveSessionCount(p.id) > 0
          ? { ready: !!s.builds_on, sections: s.builds_on ? buildSections(s, splitPlatforms(p.platforms), p.testflight_to, true) : [] }
          : null,
      welcome_slots: slotsOf('welcome'),
      sessions: slotsOf('session'),
    };
  }

  // --- inviting chosen people to chosen sessions (U43) ---------------------------------------------------------

  const sessionsCopy = (s: SeasonRow) => ({
    subject: s.sessions_subject, heading: s.sessions_heading, body: s.sessions_body, button: s.sessions_button,
  });

  function idList(raw: unknown, max: number): number[] {
    if (!Array.isArray(raw) || raw.length > max || raw.some((x) => !Number.isInteger(x) || x < 1))
      throw new PlaytestError(400, 'Tick the sessions and people to invite.');
    return [...new Set(raw as number[])];
  }

  /** The ticked sessions, soonest first; each has to be open and still to come. */
  function invitable(s: SeasonRow, raw: unknown): SlotRow[] {
    const slots = idList(raw, 100).map((id) => slotFor(s, id));
    if (slots.some((slot) => slot.status !== 'open' || slot.starts_at <= iso()))
      throw new PlaytestError(409, 'One of those sessions has started or was cancelled. Refresh and tick them again.');
    return slots.sort((a, b) => a.starts_at.localeCompare(b.starts_at) || a.id - b.id);
  }

  /** One time in the invite. Someone who has never signed in has no known zone, so they get the season's (A98). */
  function inviteLine(s: SeasonRow, slot: SlotRow, p: PersonRow | null): string {
    const mine = p ? liveSignup(slot.id, p.id) : undefined;
    const note = !mine ? '' : mine.status === 'confirmed' ? " (you're booked)" : " (you're on the waitlist)";
    return `${fmtWhen(slot, p?.timezone ?? s.testflight_tz)}, ${slot.duration_min} minutes${note}`;
  }

  /** Under the times when they're in the season's zone because we don't know the reader's yet (A99). */
  const zoneNote = (s: SeasonRow, p: PersonRow | null) =>
    p?.timezone ? '' : `Times are in ${zoneLabel(s.testflight_tz)} time. Tap the button to see them in yours.`;

  function sampleTimes(s: SeasonRow, slotIds: unknown): string[] {
    const times = invitable(s, slotIds).map((slot) => inviteLine(s, slot, null));
    return times.length ? times : ['(the sessions you tick are listed here)'];
  }

  function adminSlot(s: SeasonRow, slot: SlotRow) {
    const { n } = db.prepare('SELECT COUNT(*) AS n FROM pt_slot_invites WHERE slot_id = ?').get(slot.id) as { n: number };
    return { ...slotOut(s, slot, null), channel: slot.channel, notes: slot.notes, invite_only: !!slot.invite_only, invited_count: n };
  }

  const splitPlatforms = (raw: string) => raw.split(',').filter(Boolean);

  return {
    season,
    copyFor,
    due,

    // Public, from the emails ------------------------------------------------------------------------------------

    /** The invite email's "I'm in" button. After Tyler has sent the sign-in email, a late yes gets it straight away. */
    interest(token: unknown) {
      return tx(() => {
        const p = personFor(token, 'interest');
        if (!p) throw new PlaytestError(400, "That link isn't valid any more. Ask Tyler for a new one.");
        const s = season(p.season);
        const already = !!p.interested_at;
        if (!already) db.prepare('UPDATE pt_people SET interested_at = ?, unsubscribed_at = NULL WHERE id = ?').run(iso(), p.id);
        let signinSent = false;
        if (s.status === 'active' && s.signin_launched_at && !p.signin_sent_at) {
          queueSeasonMail(s, 'signin', personById(p.id)!, false);
          signinSent = true;
        }
        return { season: s.name, game: s.game_name, dates: s.dates, already, signin_sent: signinSent, signin_launched: !!s.signin_launched_at };
      });
    },

    unsubscribe(token: unknown) {
      const p = personFor(token, 'unsubscribe');
      if (!p) throw new PlaytestError(400, "That link isn't valid any more. Reply to any email and we'll take you off the list.");
      if (!p.unsubscribed_at) db.prepare('UPDATE pt_people SET unsubscribed_at = ? WHERE id = ?').run(iso(), p.id);
      return { ok: true, season: season(p.season).name };
    },

    /** "Email me a sign-in link". Only people on the season's list get one; the reply never says who is. */
    requestLink(slug: string, email: unknown): { sent: boolean } {
      if (typeof email !== 'string' || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email.trim()) || email.length > 254)
        throw new PlaytestError(400, 'Enter your email address.');
      const p = db
        .prepare('SELECT * FROM pt_people WHERE season = ? AND email_lc = ?')
        .get(slug, email.trim().toLowerCase()) as PersonRow | undefined;
      if (!p) return { sent: false };
      enqueue(db, signinLinkMail(p.email, p.name, signinUrl(p, TTL.signin), '24 hours'), 'signin_link', iso());
      return { sent: true };
    },

    /** Swap a sign-in link for a session. Links can be used more than once (phone, then PC) until they expire. */
    redeem(token: unknown, timezone: unknown) {
      return tx(() => {
        const p = personFor(token, 'signin');
        if (!p) throw new PlaytestError(400, 'That sign-in link has expired. Get a fresh one below.');
        const tz = typeof timezone === 'string' && timezone.length <= 64 && validZone(timezone) ? timezone : null;
        db.prepare(
          `UPDATE pt_people SET first_signin_at = COALESCE(first_signin_at, ?), interested_at = COALESCE(interested_at, ?),
             timezone = COALESCE(?, timezone) WHERE id = ?`,
        ).run(iso(), iso(), tz, p.id);
        return { session: mint('session', p.id, TTL.session), season: p.season };
      });
    },

    signOut(token: string) {
      db.prepare(`DELETE FROM pt_tokens WHERE hash = ? AND kind = 'session'`).run(hash(token));
    },

    // Signed-in playtesters --------------------------------------------------------------------------------------

    personForSession: (token: string) => personFor(token, 'session'),
    page,

    saveMe(p: PersonRow, body: { platforms?: unknown; discord_name?: unknown; name?: unknown; reminders?: unknown; testflight_to?: unknown }) {
      if (body.reminders !== undefined) {
        if (typeof body.reminders !== 'boolean') throw new PlaytestError(400, 'Reminders are on or off.');
        db.prepare('UPDATE pt_people SET reminders = ? WHERE id = ?').run(body.reminders ? 1 : 0, p.id);
      }
      if (body.platforms !== undefined) {
        if (!Array.isArray(body.platforms) || body.platforms.some((x) => !(PLATFORMS as readonly unknown[]).includes(x)))
          throw new PlaytestError(400, 'Pick iPhone, Android or PC.');
        const list = PLATFORMS.filter((x) => (body.platforms as unknown[]).includes(x));
        db.prepare('UPDATE pt_people SET platforms = ? WHERE id = ?').run(list.join(','), p.id);
        // Ticking iPhone fills in no address: they type their Apple ID email, and only then go on the engineer's list (A82).
      }
      if (body.testflight_to !== undefined) {
        const to = String(body.testflight_to ?? '').trim();
        if (!EMAIL_RE.test(to) || to.length > 254) throw new PlaytestError(400, 'Enter the email address of your Apple ID.');
        // A new address goes on the engineer's next list.
        if (to.toLowerCase() !== (p.testflight_to ?? '').toLowerCase())
          db.prepare('UPDATE pt_people SET testflight_to = ?, testflight_listed_at = NULL WHERE id = ?').run(to, p.id);
      }
      if (body.discord_name !== undefined) {
        const name = body.discord_name === null ? '' : String(body.discord_name).trim();
        if (name.length > 40) throw new PlaytestError(400, 'That Discord name is too long.');
        db.prepare('UPDATE pt_people SET discord_name = ? WHERE id = ?').run(name || null, p.id);
      }
      if (body.name !== undefined) {
        const name = body.name === null ? '' : String(body.name).trim();
        if (name.length > 80) throw new PlaytestError(400, 'That name is too long.');
        db.prepare('UPDATE pt_people SET name = ? WHERE id = ?').run(name || null, p.id);
      }
      return page(personById(p.id)!);
    },

    /** "I agree". `version` is the wording that was on their screen, so nobody agrees to text they didn't see. */
    agreeNda(p: PersonRow, version: unknown) {
      return tx(() => {
        const s = season(p.season);
        if (agreement(p) || !s.nda_text) return page(p);
        if (version !== ndaVersion(s.nda_text)) throw new PlaytestError(409, 'The agreement was just updated. Read the new version, then agree.');
        db.prepare(
          'INSERT INTO pt_nda_agreements (season, email, email_lc, name, nda_text, nda_version, agreed_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
        ).run(s.slug, p.email, p.email_lc, p.name, s.nda_text, ndaVersion(s.nda_text), iso());
        // Their copy counts as group mail, so it can't use up the room kept for booking emails and sign-in links.
        enqueue(
          db,
          noticeMail(p.email, `Your copy of the ${s.game_name} playtest NDA`, p.name, [
            `Thanks for agreeing to the ${s.game_name} playtest NDA. Here's your copy.`,
            s.nda_text,
            `Agreed by ${p.email} on ${iso().slice(0, 10)} at ${iso().slice(11, 16)} UTC.`,
          ]),
          'season_nda',
          iso(),
          true,
        );
        return page(p);
      });
    },

    /** Book a seat (or the waitlist). Booking another welcome moves the welcome booking. */
    book(p: PersonRow, slotId: number) {
      return tx(() => {
        const s = season(p.season);
        if (s.status !== 'active') throw new PlaytestError(409, 'This playtest has finished.');
        if (needsNda(s, p)) throw new PlaytestError(409, 'Agree to the playtest NDA first. Refresh the page to see it.');
        const slot = slotFor(s, slotId);
        if (!canSee(slot, p.id)) throw new PlaytestError(404, 'No such session.');
        if (slot.status !== 'open' || slot.starts_at <= iso()) throw new PlaytestError(409, "That time isn't open any more.");
        const existing = liveSignup(slot.id, p.id);
        if (existing) return { slot: slotOut(s, slot, p.id), message: "You're already on that one." };
        if (slot.kind === 'welcome') {
          const old = liveWelcome(p.id);
          if (old) cancelSignup(s, slotFor(s, old.slot_id), old);
        } else if (s.require_welcome && !liveWelcome(p.id)) {
          throw new PlaytestError(409, 'Pick a welcome time first, then choose your sessions.');
        }
        const full = (counts(slot.id).confirmed ?? 0) >= slot.capacity;
        db.prepare('INSERT INTO pt_signups (slot_id, person_id, status, created_at) VALUES (?, ?, ?, ?)').run(
          slot.id, p.id, full ? 'waitlisted' : 'confirmed', iso(),
        );
        const label = slotLabel(s, slot);
        // First round: no email per booking. They get one summary a few minutes after their last pick (U38).
        const firstRound = !personById(p.id)?.booked_mail_at;
        if (firstRound) db.prepare('UPDATE pt_people SET picked_at = ? WHERE id = ?').run(iso(), p.id);
        else if (full) notify(s, p, slot, `You're on the waitlist: ${label}`, "That time is full, so you're on the waitlist. We'll email you if a seat opens.", null);
        else notify(s, p, slot, `You're booked: ${label}`, "You're booked. See you there!");
        const out = slotOut(s, slot, p.id);
        const message = full
          ? `That time is full. You're #${out.my_signup?.position} on the waitlist.`
          : slot.kind === 'welcome'
            ? 'Your welcome is booked. Now pick your play sessions.'
            : firstRound
              ? "You're booked. Pick any others you'd like: we'll email you all your times together in a few minutes."
              : "You're booked. We've emailed you the details.";
        return { slot: out, message };
      });
    },

    cancel(p: PersonRow, slotId: number) {
      return tx(() => {
        const s = season(p.season);
        const slot = slotFor(s, slotId);
        const signup = liveSignup(slot.id, p.id);
        if (!signup) throw new PlaytestError(404, "You're not booked on that one.");
        if (slot.kind === 'welcome' && s.require_welcome && liveSessionCount(p.id) > 0)
          throw new PlaytestError(409, 'Pick another welcome time instead, or cancel your play sessions first.');
        cancelSignup(s, slot, signup);
        // Still picking: the summary waits for them to settle.
        if (!personById(p.id)?.booked_mail_at) db.prepare('UPDATE pt_people SET picked_at = ? WHERE id = ?').run(iso(), p.id);
        return page(personById(p.id)!);
      });
    },

    // Admin ------------------------------------------------------------------------------------------------------

    adminSeason(slug: string) {
      const s = season(slug);
      const q = (sql: string) => (db.prepare(sql).get(slug) as { n: number }).n;
      const outbox = db
        .prepare(
          `SELECT SUM(status = 'pending') AS pending, SUM(status = 'failed') AS failed, SUM(status = 'disabled') AS disabled FROM pt_outbox`,
        )
        .get() as Record<string, number | null>;
      return {
        ...s,
        require_welcome: !!s.require_welcome,
        stats: {
          people: q('SELECT COUNT(*) AS n FROM pt_people WHERE season = ?'),
          invite_due: due(s, 'invite').length,
          invited: q('SELECT COUNT(*) AS n FROM pt_people WHERE season = ? AND invite_sent_at IS NOT NULL'),
          interested: q('SELECT COUNT(*) AS n FROM pt_people WHERE season = ? AND interested_at IS NOT NULL'),
          signin_due: due(s, 'signin').length,
          nda_agreed: q(
            `SELECT COUNT(*) AS n FROM pt_people p JOIN pt_nda_agreements a ON a.season = p.season AND a.email_lc = p.email_lc WHERE p.season = ?`,
          ),
          signed_in: q('SELECT COUNT(*) AS n FROM pt_people WHERE season = ? AND first_signin_at IS NOT NULL'),
          unsubscribed: q('SELECT COUNT(*) AS n FROM pt_people WHERE season = ? AND unsubscribed_at IS NOT NULL'),
          with_session: q(
            `SELECT COUNT(DISTINCT g.person_id) AS n FROM pt_signups g JOIN pt_slots s ON s.id = g.slot_id
             WHERE s.season = ? AND s.kind = 'session' AND s.status != 'cancelled' AND g.status IN ('confirmed', 'waitlisted')`,
          ),
          builds_sent: q('SELECT COUNT(*) AS n FROM pt_people WHERE season = ? AND build_sent_at IS NOT NULL'),
          testflight_due: testflightDue(s).length,
          with_welcome: q(
            `SELECT COUNT(DISTINCT g.person_id) AS n FROM pt_signups g JOIN pt_slots s ON s.id = g.slot_id
             WHERE s.season = ? AND s.kind = 'welcome' AND s.status != 'cancelled' AND g.status IN ('confirmed', 'waitlisted')`,
          ),
        },
        email: {
          pending: outbox.pending ?? 0,
          failed: outbox.failed ?? 0,
          disabled: outbox.disabled ?? 0,
          bulk_sent_last_day: bulkSentLastDay(db, now()),
        },
      };
    },

    updateSeason(slug: string, body: Record<string, unknown>) {
      const s = season(slug);
      const text: Record<string, number> = {
        name: 80, game_name: 80, dates: 80, pitch: 300, intro: 2000, nda_text: 8000,
        invite_subject: 150, invite_heading: 150, invite_body: 3000, invite_button: 40,
        signin_subject: 150, signin_heading: 150, signin_body: 3000, signin_button: 40,
        sessions_subject: 150, sessions_heading: 150, sessions_body: 3000, sessions_button: 40,
        build_subject: 150, build_heading: 150, build_body: 3000, ios_note: 3000, android_note: 1500, pc_note: 1500,
      };
      const sets: string[] = [];
      const values: (string | number | null)[] = [];
      for (const [key, max] of Object.entries(text)) {
        if (body[key] === undefined) continue;
        const value = String(body[key] ?? '').replace(/\r\n/g, '\n').trim();
        if (value.length > max) throw new PlaytestError(400, `${key.replace(/_/g, ' ')} is too long (${max} characters at most).`);
        if (!value && !['dates', 'pitch', 'intro', 'nda_text', 'build_body', 'android_note', 'pc_note'].includes(key)) throw new PlaytestError(400, `${key.replace(/_/g, ' ')} can't be empty.`);
        sets.push(`${key} = ?`);
        values.push(value);
      }
      if (body.discord_invite !== undefined) {
        const url = String(body.discord_invite ?? '').trim();
        if (url && !/^https:\/\/(discord\.gg|discord\.com\/invite)\/[\w-]+$/.test(url))
          throw new PlaytestError(400, 'The Discord invite should look like https://discord.gg/abc123.');
        sets.push('discord_invite = ?');
        values.push(url || null);
      }
      if (body.video_url !== undefined) {
        const url = String(body.video_url ?? '').trim();
        if (url && (!/^https:\/\/\S+$/.test(url) || url.length > 300))
          throw new PlaytestError(400, 'The video link should start with https:// (an unlisted YouTube link works).');
        sets.push('video_url = ?');
        values.push(url || null);
      }
      if (body.video_label !== undefined) {
        const label = String(body.video_label ?? '').trim();
        if (!label || label.length > 60) throw new PlaytestError(400, 'The video link text is 1 to 60 characters.');
        sets.push('video_label = ?');
        values.push(label);
      }
      for (const [key, what] of [['android_url', 'Android'], ['pc_url', 'PC']] as const) {
        if (body[key] === undefined) continue;
        const url = String(body[key] ?? '').trim();
        if (url && (!/^https:\/\/\S+$/.test(url) || url.length > 500)) throw new PlaytestError(400, `The ${what} link should start with https://.`);
        sets.push(`${key} = ?`);
        values.push(url || null);
      }
      if (body.testflight_engineer !== undefined) {
        const to = String(body.testflight_engineer ?? '').trim();
        if (to && (!EMAIL_RE.test(to) || to.length > 254)) throw new PlaytestError(400, "Enter the engineer's email address.");
        sets.push('testflight_engineer = ?');
        values.push(to || null);
      }
      if (body.testflight_times !== undefined) {
        sets.push('testflight_times = ?');
        values.push(parseTimes(body.testflight_times));
      }
      if (body.builds_on !== undefined) {
        if (typeof body.builds_on !== 'boolean') throw new PlaytestError(400, 'The build email is on or off.');
        sets.push('builds_on = ?');
        values.push(body.builds_on ? 1 : 0);
      }
      if (body.require_welcome !== undefined) {
        sets.push('require_welcome = ?');
        values.push(body.require_welcome ? 1 : 0);
      }
      if (body.status !== undefined) {
        if (body.status !== 'active' && body.status !== 'closed') throw new PlaytestError(400, 'Status is active or closed.');
        sets.push('status = ?');
        values.push(body.status);
      }
      if (body.bulk_daily_limit !== undefined) {
        const n = Number(body.bulk_daily_limit);
        if (!Number.isInteger(n) || n < 1 || n > 100) throw new PlaytestError(400, 'The daily limit is 1 to 100 (Resend free sends 100 a day).');
        sets.push('bulk_daily_limit = ?');
        values.push(n);
      }
      if (sets.length) db.prepare(`UPDATE pt_seasons SET ${sets.join(', ')} WHERE slug = ?`).run(...values, s.slug);
    },

    people(slug: string) {
      season(slug);
      const rows = db.prepare('SELECT * FROM pt_people WHERE season = ? ORDER BY id DESC').all(slug) as unknown as PersonRow[];
      const welcomeAt = new Map<number, string>();
      const sessions = new Map<number, number>();
      const booked = new Map<number, number[]>();
      for (const r of db
        .prepare(
          `SELECT g.person_id AS pid, s.id AS slot, s.kind AS kind, s.starts_at AS at FROM pt_signups g JOIN pt_slots s ON s.id = g.slot_id
           WHERE s.season = ? AND s.status != 'cancelled' AND g.status IN ('confirmed', 'waitlisted')`,
        )
        .all(slug) as { pid: number; slot: number; kind: string; at: string }[]) {
        if (r.kind === 'welcome') welcomeAt.set(r.pid, r.at);
        else {
          sessions.set(r.pid, (sessions.get(r.pid) ?? 0) + 1);
          booked.set(r.pid, [...(booked.get(r.pid) ?? []), r.slot]);
        }
      }
      const invited = new Map<number, number[]>();
      for (const r of db
        .prepare(
          `SELECT i.person_id AS pid, i.slot_id AS slot FROM pt_slot_invites i JOIN pt_slots s ON s.id = i.slot_id
           WHERE s.season = ? AND s.status != 'cancelled' ORDER BY s.starts_at, s.id`,
        )
        .all(slug) as { pid: number; slot: number }[])
        invited.set(r.pid, [...(invited.get(r.pid) ?? []), r.slot]);
      return rows.map((r) => ({
        id: r.id,
        nda_agreed_at: agreement(r)?.agreed_at ?? null,
        email: r.email,
        name: r.name,
        source: r.source,
        invite_sent_at: r.invite_sent_at,
        interested_at: r.interested_at,
        signin_sent_at: r.signin_sent_at,
        first_signin_at: r.first_signin_at,
        unsubscribed_at: r.unsubscribed_at,
        platforms: splitPlatforms(r.platforms),
        discord_name: r.discord_name,
        testflight_to: r.testflight_to,
        testflight_listed_at: r.testflight_listed_at,
        build_sent_at: r.build_sent_at,
        welcome_at: welcomeAt.get(r.id) ?? null,
        sessions: sessions.get(r.id) ?? 0,
        booked_slots: booked.get(r.id) ?? [],
        invited_slots: invited.get(r.id) ?? [],
      }));
    },

    /** Add pasted addresses. Existing ones are left alone, so an unsubscribed address is never re-subscribed. */
    addPeople(slug: string, text: unknown, interested: boolean) {
      const s = season(slug);
      if (typeof text !== 'string' || text.length > 200_000) throw new PlaytestError(400, 'Paste a list of email addresses.');
      const { entries, invalid } = parseList(text);
      return tx(() => {
        const known = new Set(
          (db.prepare('SELECT email_lc FROM pt_people WHERE season = ?').all(s.slug) as { email_lc: string }[]).map((r) => r.email_lc),
        );
        let added = 0;
        const insert = db.prepare(
          'INSERT INTO pt_people (season, email, email_lc, name, source, interested_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
        );
        for (const { email, name } of entries) {
          if (known.has(email.toLowerCase())) continue;
          insert.run(s.slug, email, email.toLowerCase(), name, 'list', interested ? iso() : null, iso());
          added++;
        }
        return { added, already: entries.length - added, invalid };
      });
    },

    removePerson(slug: string, id: number) {
      return tx(() => {
        const s = season(slug);
        const p = db.prepare('SELECT * FROM pt_people WHERE id = ? AND season = ?').get(id, slug) as PersonRow | undefined;
        if (!p) throw new PlaytestError(404, 'No such person.');
        for (const g of db
          .prepare(`SELECT * FROM pt_signups WHERE person_id = ? AND status IN ('confirmed', 'waitlisted')`)
          .all(p.id) as unknown as SignupRow[]) {
          db.prepare(`UPDATE pt_signups SET status = 'cancelled', cancelled_at = ? WHERE id = ?`).run(iso(), g.id);
          if (g.status === 'confirmed') promote(s, slotFor(s, g.slot_id));
        }
        db.prepare('DELETE FROM pt_people WHERE id = ?').run(p.id);
      });
    },

    preview(slug: string, kind: EmailKind) {
      const s = season(slug);
      const sample = { to: 'you@example.com', name: 'Sam', season: s.name, ...copyFor(s, kind), url: urls.site };
      const mail = groupMail({ ...sample, secondary: kind === 'invite' ? video(s) : null, unsubscribe: { page: `${urls.site}/unsubscribe`, post: urls.api } });
      return { subject: mail.subject, html: mail.html ?? '', text: mail.text };
    },

    /** A test copy to the admin. Its button opens the season page (signed out, it offers a sign-in link). */
    sendTest(slug: string, kind: EmailKind, to: string) {
      const s = season(slug);
      const mail = groupMail({
        to, name: null, season: s.name, ...copyFor(s, kind), url: `${urls.site}/playtest/${s.slug}`,
        secondary: kind === 'invite' ? video(s) : null,
      });
      enqueue(db, { ...mail, subject: `[Test] ${mail.subject}` }, `season_${kind}_test`, iso());
      return { ok: true, to };
    },

    /** Queue one season email for everyone it's due to. `expected` is the count Tyler confirmed on screen. */
    send(slug: string, kind: EmailKind, expected: unknown) {
      return tx(() => {
        const s = season(slug);
        if (s.status !== 'active') throw new PlaytestError(409, 'This playtest is closed.');
        const people = due(s, kind);
        if (people.length !== expected)
          throw new PlaytestError(409, `The list changed: ${people.length} people are due this email now. Check and send again.`);
        if (!people.length) throw new PlaytestError(400, 'Nobody is due this email.');
        for (const p of people) queueSeasonMail(s, kind, p, true);
        if (kind === 'signin' && !s.signin_launched_at) db.prepare('UPDATE pt_seasons SET signin_launched_at = ? WHERE slug = ?').run(iso(), s.slug);
        return people.length;
      });
    },

    /** One season email to one person on the list, for a trial run with one tester (A94). It goes again to someone
     *  who already had it (a fresh link), and ahead of group mail, so a spent daily limit can't hold it back. */
    sendOne(slug: string, id: number, kind: EmailKind) {
      return tx(() => {
        const s = season(slug);
        if (s.status !== 'active') throw new PlaytestError(409, 'This playtest is closed.');
        const p = db.prepare('SELECT * FROM pt_people WHERE id = ? AND season = ?').get(id, slug) as PersonRow | undefined;
        if (!p) throw new PlaytestError(404, 'No such person.');
        if (p.unsubscribed_at) throw new PlaytestError(409, `${p.email} unsubscribed, so they get no more season emails.`);
        queueSeasonMail(s, kind, p, false);
        return { ok: true, to: p.email };
      });
    },

    /** The session invite as a sample player would get it, with the ticked sessions (or a stand-in line). */
    previewSessions(slug: string, slotIds: unknown) {
      const s = season(slug);
      const mail = groupMail({
        to: 'you@example.com', name: 'Sam', season: s.name, ...sessionsCopy(s), url: urls.site,
        times: sampleTimes(s, slotIds), timesNote: zoneNote(s, null), unsubscribe: { page: `${urls.site}/unsubscribe`, post: urls.api },
      });
      return { subject: mail.subject, html: mail.html ?? '', text: mail.text };
    },

    sendSessionsTest(slug: string, slotIds: unknown, to: string) {
      const s = season(slug);
      const mail = groupMail({
        to, name: null, season: s.name, ...sessionsCopy(s), url: `${urls.site}/playtest/${s.slug}`, times: sampleTimes(s, slotIds),
        timesNote: zoneNote(s, null),
      });
      enqueue(db, { ...mail, subject: `[Test] ${mail.subject}` }, 'season_sessions_test', iso());
      return { ok: true, to };
    },

    /** Invite the ticked people to the ticked sessions (U43): one email each, listing the times, whose button signs
     *  them in. It's all or nothing: anyone or anything that can't be invited is an error Tyler sees. `again` is
     *  needed when someone already has an invite to all of these, so a double tap can't email people twice. */
    inviteToSessions(slug: string, slotIds: unknown, personIds: unknown, again: boolean) {
      return tx(() => {
        const s = season(slug);
        if (s.status !== 'active') throw new PlaytestError(409, 'This playtest is closed.');
        const slots = invitable(s, slotIds);
        if (!slots.length) throw new PlaytestError(400, 'Tick at least one session.');
        const ids = idList(personIds, 2000);
        if (!ids.length) throw new PlaytestError(400, 'Tick at least one person.');
        const people = ids.map((id) => {
          const p = personById(id);
          if (!p || p.season !== s.slug) throw new PlaytestError(409, 'Someone you ticked is no longer on the list. Refresh and try again.');
          if (p.unsubscribed_at) throw new PlaytestError(409, `${p.email} unsubscribed, so they get no more season emails.`);
          return p;
        });
        const had = people.filter((p) => slots.every((slot) => isInvited(slot.id, p.id))).length;
        if (had && !again)
          throw new PlaytestError(409, `${had} of them already ${had === 1 ? 'has' : 'have'} an invite to these sessions. Refresh, check and send again.`);
        const invite = db.prepare(
          'INSERT INTO pt_slot_invites (slot_id, person_id, invited_at) VALUES (?, ?, ?) ON CONFLICT (slot_id, person_id) DO UPDATE SET invited_at = excluded.invited_at',
        );
        for (const p of people) {
          for (const slot of slots) invite.run(slot.id, p.id, iso());
          enqueue(
            db,
            groupMail({
              to: p.email, name: p.name, season: s.name, ...sessionsCopy(s), url: signinUrl(p, TTL.groupSignin),
              times: slots.map((slot) => inviteLine(s, slot, p)), timesNote: zoneNote(s, p), unsubscribe: unsubscribeLinks(p),
            }),
            'season_sessions',
            iso(),
            true,
          );
        }
        return { queued: people.length };
      });
    },

    slots(slug: string) {
      const s = season(slug);
      return (db.prepare(`SELECT * FROM pt_slots WHERE season = ? AND status != 'cancelled' ORDER BY starts_at, id`).all(slug) as unknown as SlotRow[]).map(
        (slot) => adminSlot(s, slot),
      );
    },

    saveSlot(slug: string, id: number | null, body: Record<string, unknown>) {
      return tx(() => {
        const s = season(slug);
        const old = id === null ? null : slotFor(s, id);
        const kind = body.kind ?? old?.kind ?? 'session';
        if (kind !== 'session' && kind !== 'welcome') throw new PlaytestError(400, 'Kind is session or welcome.');
        const startsAt = body.starts_at ?? old?.starts_at;
        if (typeof startsAt !== 'string' || Number.isNaN(Date.parse(startsAt))) throw new PlaytestError(400, 'Pick a start time.');
        const duration = Number(body.duration_min ?? old?.duration_min ?? (kind === 'welcome' ? 15 : 60));
        if (!Number.isInteger(duration) || duration < 5 || duration > 480) throw new PlaytestError(400, 'Length is 5 to 480 minutes.');
        const capacity = Number(body.capacity ?? old?.capacity ?? 20);
        if (!Number.isInteger(capacity) || capacity < 1 || capacity > 500) throw new PlaytestError(400, 'Seats are 1 to 500.');
        const status = body.status ?? old?.status ?? 'open';
        if (status !== 'open' && status !== 'draft') throw new PlaytestError(400, 'Status is open or draft.');
        const channel = body.channel === undefined ? (old?.channel ?? null) : String(body.channel ?? '').trim().slice(0, 100) || null;
        const notes = body.notes === undefined ? (old?.notes ?? null) : String(body.notes ?? '').trim().slice(0, 500) || null;
        if (body.invite_only !== undefined && typeof body.invite_only !== 'boolean') throw new PlaytestError(400, 'Invite only is on or off.');
        const inviteOnly = body.invite_only === undefined ? (old?.invite_only ?? 0) : body.invite_only ? 1 : 0;
        const start = new Date(startsAt).toISOString();
        if (old) {
          db.prepare('UPDATE pt_slots SET kind = ?, starts_at = ?, duration_min = ?, capacity = ?, channel = ?, notes = ?, status = ?, invite_only = ? WHERE id = ?').run(
            kind, start, duration, capacity, channel, notes, status, inviteOnly, old.id,
          );
          const slot = slotFor(s, old.id);
          if (old.starts_at !== start) {
            db.prepare(`UPDATE pt_signups SET join_sent_at = NULL WHERE slot_id = ?`).run(slot.id);
            for (const g of db.prepare(`SELECT * FROM pt_signups WHERE slot_id = ? AND status IN ('confirmed', 'waitlisted')`).all(slot.id) as unknown as SignupRow[]) {
              const p = personById(g.person_id);
              if (p) notify(s, p, slot, `Time changed: ${slotLabel(s, slot)}`, 'Heads up: this session has a new time.', g.status === 'confirmed' ? 'add' : null);
            }
          }
          promote(s, slot);
          return adminSlot(s, slot);
        }
        const result = db
          .prepare('INSERT INTO pt_slots (season, kind, starts_at, duration_min, capacity, channel, notes, status, invite_only, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
          .run(s.slug, kind, start, duration, capacity, channel, notes, status, inviteOnly, iso());
        return adminSlot(s, slotFor(s, Number(result.lastInsertRowid)));
      });
    },

    /** Cancel a time. Everyone booked is told by queueCancellations(), in one email if Tyler cancels several (U42). */
    cancelSlot(slug: string, id: number) {
      tx(() => {
        const s = season(slug);
        const slot = slotFor(s, id);
        if (slot.status === 'cancelled') return;
        db.prepare(`UPDATE pt_slots SET status = 'cancelled' WHERE id = ?`).run(slot.id);
        for (const g of db.prepare(`SELECT * FROM pt_signups WHERE slot_id = ? AND status IN ('confirmed', 'waitlisted')`).all(slot.id) as unknown as SignupRow[]) {
          db.prepare(`UPDATE pt_signups SET status = 'cancelled', cancelled_at = ?, cancel_owed = ? WHERE id = ?`).run(
            iso(), slot.starts_at > iso() ? g.status : null, g.id,
          );
        }
      });
    },

    roster(slug: string, id: number) {
      const s = season(slug);
      const slot = slotFor(s, id);
      return db
        .prepare(
          `SELECT g.id, g.status, g.created_at, p.id AS person_id, p.name, p.email, p.discord_name, p.platforms
           FROM pt_signups g JOIN pt_people p ON p.id = g.person_id
           WHERE g.slot_id = ? AND g.status IN ('confirmed', 'waitlisted') ORDER BY g.status, g.id`,
        )
        .all(slot.id)
        .map((r) => ({ ...(r as Record<string, unknown>), platforms: splitPlatforms(String((r as { platforms: string }).platforms)) }));
    },

    /** The build email as a sample player on every offered platform would get it. */
    previewBuilds(slug: string) {
      const s = season(slug);
      const mail = buildMail({
        to: 'you@example.com', name: 'Sam', subject: s.build_subject, heading: s.build_heading, body: s.build_body,
        sections: buildSections(s, [...PLATFORMS], 'sam@example.com'), pageUrl: `${urls.site}/playtest/${s.slug}`,
      });
      return { subject: mail.subject, html: mail.html ?? '', text: mail.text };
    },

    sendBuildsTest(slug: string, to: string) {
      const s = season(slug);
      const mail = buildMail({
        to, name: null, subject: `[Test] ${s.build_subject}`, heading: s.build_heading, body: s.build_body,
        sections: buildSections(s, [...PLATFORMS], to), pageUrl: `${urls.site}/playtest/${s.slug}`,
      });
      enqueue(db, mail, 'season_builds_test', iso());
      return { ok: true, to };
    },

    /** Everyone who ticked iPhone, for the admin list and the CSV download. */
    testflight(slug: string) {
      const s = season(slug);
      return (
        db
          .prepare(`SELECT * FROM pt_people WHERE season = ? AND (',' || platforms || ',') LIKE '%,iphone,%' ORDER BY id`)
          .all(slug) as unknown as PersonRow[]
      ).map((p) => ({
        id: p.id,
        name: p.name,
        email: p.email,
        testflight_to: p.testflight_to,
        booked: liveSessionCount(p.id) > 0,
        nda_agreed: !needsNda(s, p),
        listed_at: p.testflight_listed_at,
      }));
    },

    /** "Send the new ones now", instead of waiting for the daily email. */
    sendTestflightNow(slug: string) {
      return tx(() => {
        const s = season(slug);
        if (!s.testflight_engineer) throw new PlaytestError(400, "Add the engineer's email address first.");
        const people = testflightDue(s);
        if (!people.length) throw new PlaytestError(400, 'Nobody new to add: everyone booked on iPhone has been sent.');
        sendTestflightList(s, people);
        return { sent: people.length, to: s.testflight_engineer };
      });
    },

    /** Every 30 seconds: the session summary for people whose first round of picks has settled: 5 minutes since
     *  their last pick or cancel, or sooner if a time they picked starts within 20 minutes (U38, A84). */
    queueSummaries() {
      const at = now().getTime();
      const rows = db
        .prepare(
          `SELECT p.* FROM pt_people p JOIN pt_seasons s ON s.slug = p.season
           WHERE s.status = 'active' AND p.booked_mail_at IS NULL AND p.picked_at IS NOT NULL AND (
             p.picked_at <= ? OR EXISTS (
               SELECT 1 FROM pt_signups g JOIN pt_slots t ON t.id = g.slot_id
               WHERE g.person_id = p.id AND g.status IN ('confirmed', 'waitlisted') AND t.status = 'open' AND t.starts_at <= ?))
           ORDER BY p.id`,
        )
        .all(
          new Date(at - SUMMARY_QUIET_MINUTES * 60_000).toISOString(),
          new Date(at + SUMMARY_SOON_MINUTES * 60_000).toISOString(),
        ) as unknown as PersonRow[];
      let queued = 0;
      for (const row of rows) {
        tx(() => {
          const p = personById(row.id);
          if (!p || p.booked_mail_at) return;
          const s = season(p.season);
          const summary = summaryFor(s, p);
          if (!summary) {
            // They cancelled everything: wait for their next pick.
            db.prepare('UPDATE pt_people SET picked_at = NULL WHERE id = ?').run(p.id);
            return;
          }
          enqueue(db, summary.mail, 'season_booked', iso());
          db.prepare('UPDATE pt_people SET booked_mail_at = ? WHERE id = ?').run(iso(), p.id);
          if (summary.withBuild) db.prepare('UPDATE pt_people SET build_sent_at = ? WHERE id = ?').run(iso(), p.id);
          queued++;
        });
      }
      return queued;
    },

    /** Every 30 seconds: one email per person for the times Tyler cancelled on them, once he's gone 5 minutes without
     *  cancelling another, or sooner if one of theirs starts within 20 minutes (U42, A96). The wait is season-wide, so
     *  a long run of cancels is still one email each. It goes even if the season has been closed since. */
    queueCancellations() {
      const at = now().getTime();
      const rows = db
        .prepare(
          `SELECT g.id AS signup_id, g.person_id, g.cancel_owed, g.cancelled_at, s.* FROM pt_signups g JOIN pt_slots s ON s.id = g.slot_id
           WHERE g.cancel_owed IS NOT NULL ORDER BY g.person_id, s.starts_at, s.id`,
        )
        .all() as unknown as (SlotRow & { signup_id: number; person_id: number; cancel_owed: SignupRow['cancel_owed']; cancelled_at: string })[];
      const settled = new Date(at - CANCEL_QUIET_MINUTES * 60_000).toISOString();
      const soon = new Date(at + CANCEL_SOON_MINUTES * 60_000).toISOString();
      const lastCancel = new Map<string, string>();
      const byPerson = new Map<number, typeof rows>();
      for (const row of rows) {
        if (row.cancelled_at > (lastCancel.get(row.season) ?? '')) lastCancel.set(row.season, row.cancelled_at);
        byPerson.set(row.person_id, [...(byPerson.get(row.person_id) ?? []), row]);
      }
      let queued = 0;
      for (const [personId, gone] of byPerson) {
        if (lastCancel.get(gone[0].season)! > settled && !gone.some((slot) => slot.starts_at <= soon)) continue;
        tx(() => {
          enqueue(db, cancelledMail(season(gone[0].season), personById(personId)!, gone), 'season_notice', iso());
          const done = db.prepare('UPDATE pt_signups SET cancel_owed = NULL WHERE id = ?');
          for (const slot of gone) done.run(slot.signup_id);
          queued++;
        });
      }
      return queued;
    },

    /** Every 30 seconds: the build email for people whose first booking is at least 10 minutes old, once each, when
     *  the season's build email is on. Someone who hasn't agreed to the NDA waits until they do. */
    queueBuilds() {
      const cutoff = new Date(now().getTime() - BUILD_DELAY_MINUTES * 60_000).toISOString();
      const rows = db
        .prepare(
          `SELECT p.* FROM pt_people p JOIN pt_seasons s ON s.slug = p.season
           WHERE s.status = 'active' AND s.builds_on = 1 AND p.build_sent_at IS NULL
             -- Still in their first round: the steps go in the session summary instead (U38).
             AND p.booked_mail_at IS NOT NULL AND EXISTS (
             SELECT 1 FROM pt_signups g JOIN pt_slots t ON t.id = g.slot_id
             WHERE g.person_id = p.id AND t.kind = 'session' AND t.status != 'cancelled'
               AND g.status IN ('confirmed', 'waitlisted') AND g.created_at <= ?)
           ORDER BY p.id`,
        )
        .all(cutoff) as unknown as PersonRow[];
      let queued = 0;
      for (const p of rows) {
        tx(() => {
          const s = season(p.season);
          if (needsNda(s, p)) return;
          // Group mail, ahead of invites: switching it on with many people booked can't use up the day's sends.
          enqueue(db, buildMailFor(s, p), 'season_builds', iso(), true);
          db.prepare('UPDATE pt_people SET build_sent_at = ? WHERE id = ?').run(iso(), p.id);
          queued++;
        });
      }
      return queued;
    },

    /** Every 30 seconds: at each of the season's send times, the engineer's list of new iPhone players, if any (A83).
     *  Someone who becomes due between times waits for the next one. */
    queueTestflight() {
      const seasons = db
        .prepare(`SELECT * FROM pt_seasons WHERE status = 'active' AND testflight_engineer IS NOT NULL`)
        .all() as unknown as SeasonRow[];
      let sent = 0;
      for (const s of seasons) {
        const slot = lastSendTime(s.testflight_times, s.testflight_tz, now());
        if (!slot || (s.testflight_slot_at && Date.parse(s.testflight_slot_at) >= slot.getTime())) continue;
        db.prepare('UPDATE pt_seasons SET testflight_slot_at = ? WHERE slug = ?').run(slot.toISOString(), s.slug);
        tx(() => {
          const people = testflightDue(s);
          if (!people.length) return;
          sendTestflightList(s, people);
          sent += people.length;
        });
      }
      return sent;
    },

    /** Every 30 seconds: the reminder 10 minutes before, with the Discord link, once per booking. People who turned
     *  reminders off are skipped (and marked, so switching back on later doesn't send a late one). */
    queueStartingSoon() {
      const at = now().getTime();
      const rows = db
        .prepare(
          `SELECT g.id AS signup_id, g.person_id, s.* FROM pt_signups g JOIN pt_slots s ON s.id = g.slot_id
           WHERE g.status = 'confirmed' AND g.join_sent_at IS NULL AND s.status = 'open' AND s.starts_at > ? AND s.starts_at <= ?`,
        )
        .all(new Date(at - 5 * 60_000).toISOString(), new Date(at + REMINDER_MINUTES * 60_000).toISOString()) as unknown as (SlotRow & { signup_id: number; person_id: number })[];
      let queued = 0;
      for (const row of rows) {
        tx(() => {
          const s = season(row.season);
          const p = personById(row.person_id);
          db.prepare('UPDATE pt_signups SET join_sent_at = ? WHERE id = ?').run(iso(), row.signup_id);
          if (!p || !p.reminders) return;
          enqueue(
            db,
            noticeMail(p.email, `Starting soon: ${slotLabel(s, row)}`, p.name, [
              `${slotLabel(s, row)} starts in about ${REMINDER_MINUTES} minutes.`,
              discordFor(s, p) ? `Join on Discord: ${discordFor(s, p)}` : '',
              ndaLine(s, p),
              row.channel ? `Channel: ${row.channel}` : '',
              row.notes ?? '',
              'Running late or can\'t make it? Just reply to this email.',
            ]),
            'season_starting',
            iso(),
          );
          queued++;
        });
      }
      return queued;
    },
  };
}

export type PlaytestService = ReturnType<typeof playtestService>;

/** "6, noon, 4:30 pm, 22:00" → "06:00,12:00,16:30,22:00": sorted, no repeats. */
export function parseTimes(input: unknown): string {
  const bad = new PlaytestError(400, 'Enter send times like 6:00, 12:00, 16:00, 22:00.');
  const out = new Set<string>();
  const words: Record<string, string> = { noon: '12pm', midnight: '12am' };
  for (const raw of String(input ?? '').replace(/(\d)\s+(am|pm)\b/gi, '$1$2').split(/[,;\s]+/).filter(Boolean)) {
    const part = words[raw.toLowerCase()] ?? raw;
    const m = /^(\d{1,2})(?::(\d{2}))?\s*(am|pm)?$/i.exec(part);
    if (!m) throw bad;
    let h = Number(m[1]);
    const min = Number(m[2] ?? 0);
    const ampm = m[3]?.toLowerCase();
    if (ampm) {
      if (h < 1 || h > 12) throw bad;
      h = (h % 12) + (ampm === 'pm' ? 12 : 0);
    }
    if (h > 23 || min > 59) throw bad;
    out.add(`${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}`);
  }
  if (!out.size || out.size > 24) throw bad;
  return [...out].sort().join(',');
}

/** "06:00,12:00,16:30" → "6am, 12pm and 4:30pm". */
export function timesLabel(times: string): string {
  const list = times.split(',').map((t) => {
    const [h, m] = t.split(':').map(Number);
    return `${h % 12 || 12}${m ? `:${String(m).padStart(2, '0')}` : ''}${h < 12 ? 'am' : 'pm'}`;
  });
  return list.length > 1 ? `${list.slice(0, -1).join(', ')} and ${list.at(-1)}` : list[0];
}

/** "America/Vancouver" → "Vancouver". */
export const zoneLabel = (tz: string) => tz.split('/').pop()!.replace(/_/g, ' ');

/** Minutes the zone is ahead of UTC at that moment. */
function zoneOffsetMin(at: number, timeZone: string): number {
  const part = new Intl.DateTimeFormat('en-US', { timeZone, timeZoneName: 'longOffset' }).formatToParts(at).find((p) => p.type === 'timeZoneName')?.value;
  const m = /GMT([+-])(\d{2}):(\d{2})/.exec(part ?? '');
  return m ? (m[1] === '-' ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3])) : 0;
}

/** The latest of today's or yesterday's send times (wall clock in the zone) that isn't after `at`. */
export function lastSendTime(times: string, timeZone: string, at: Date): Date | null {
  let best: number | null = null;
  for (const back of [0, 1]) {
    const day = new Date(at.getTime() - back * 86_400_000);
    const [y, mo, d] = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(day).split('-').map(Number);
    for (const t of times.split(',')) {
      const [h, mi] = t.split(':').map(Number);
      const wall = Date.UTC(y, mo - 1, d, h, mi);
      let utc = wall - zoneOffsetMin(wall, timeZone) * 60_000;
      utc = wall - zoneOffsetMin(utc, timeZone) * 60_000;
      if (utc <= at.getTime() && (best === null || utc > best)) best = utc;
    }
  }
  return best === null ? null : new Date(best);
}

function validZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

const EMAIL_IN_TEXT = /[^@\s<>,;"']+@[^@\s<>,;"']+\.[^@\s<>,;"']+/;

/** One person per line: `email`, `Name <email>`, `email, Name` or `Name, email` (a spreadsheet column pair). */
export function parseList(text: string): { entries: { email: string; name: string | null }[]; invalid: string[] } {
  const entries: { email: string; name: string | null }[] = [];
  const invalid: string[] = [];
  const seen = new Set<string>();
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const match = EMAIL_IN_TEXT.exec(line);
    if (!match || match[0].length > 254) {
      invalid.push(line.slice(0, 120));
      continue;
    }
    const email = match[0].replace(/^\.+|\.+$/g, '');
    const rest = `${line.slice(0, match.index)} ${line.slice(match.index + match[0].length)}`;
    const name = rest.replace(/[<>"',;\t]+/g, ' ').split(/\s+/).filter(Boolean).join(' ').slice(0, 80) || null;
    if (seen.has(email.toLowerCase())) continue;
    seen.add(email.toLowerCase());
    entries.push({ email, name });
  }
  return { entries, invalid };
}
