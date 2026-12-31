// Playtest seasons (Card Clash, DESIGN §17) on gametronyx's own server (server/, scores.gametronyx.com).
// Playtesters never make a Gametronyx account: an emailed sign-in link gives them a season session, kept here.
// Admin calls use the admin's normal Gametronyx token; that server asks the accounts API who it is.
import { request, type Slot } from './api';

const configured = import.meta.env.VITE_PLAYTEST_BASE as string | undefined;
export const PLAYTEST_BASE = (configured ?? 'https://scores.gametronyx.com').replace(/\/$/, '');

export type Platform = 'iphone' | 'android' | 'pc';

export interface SeasonSlot extends Slot {
  kind: 'welcome' | 'session';
  /** Tyler invited this player to this session (U43). */
  invited?: boolean;
}

/** What a signed-in playtester sees on /playtest/:slug. */
export interface SeasonPage {
  slug: string;
  name: string;
  dates: string;
  intro: string;
  game_name: string;
  game_pitch: string;
  status: 'active' | 'closed';
  require_welcome: boolean;
  has_welcome: boolean;
  /** Shown once the welcome is booked. */
  discord_invite_url: string | null;
  /** The explainer video (an unlisted YouTube link), if Tyler set one. */
  video_url: string | null;
  video_label: string;
  /** The platforms they can pick (PC only once it has a link, A81). */
  platforms?: Platform[];
  /** The playtest NDA, or null when the season has none. Until `agreed_at` is set, the server holds back the intro,
   *  the Discord invite and every session they haven't already booked. */
  nda?: { text: string; version: string; agreed_at: string | null } | null;
  me: {
    name: string | null;
    email: string;
    platforms: Platform[];
    discord_name: string | null;
    reminders: boolean;
    /** Where Apple sends their TestFlight invite (iPhone players). */
    testflight_to?: string | null;
    /** True once their address has gone to the engineer. */
    testflight_listed?: boolean;
    /** Their first round of picks is emailed together, a few minutes after the last one (U38). */
    summary_pending?: boolean;
  };
  /** How to get the game, once they've agreed and booked (U37). `ready` is false until Tyler switches it on. */
  builds?: { ready: boolean; sections: BuildSection[] } | null;
  welcome_slots: SeasonSlot[];
  sessions: SeasonSlot[];
}

export interface BuildSection {
  title: string;
  body: string;
  button?: { label: string; url: string } | null;
  extra?: string;
}

export interface InterestResult {
  season: string;
  game: string;
  dates: string;
  already: boolean;
  signin_sent: boolean;
  signin_launched: boolean;
}

const SESSION_KEY = 'gtx_playtest_session_v1';

export interface PlaytestSession {
  season: string;
  token: string;
}

export function loadSession(): PlaytestSession | null {
  try {
    const raw = window.localStorage.getItem(SESSION_KEY);
    const parsed = raw ? (JSON.parse(raw) as PlaytestSession) : null;
    return parsed && typeof parsed.token === 'string' && typeof parsed.season === 'string' ? parsed : null;
  } catch {
    return null;
  }
}

export function saveSession(session: PlaytestSession | null): void {
  try {
    if (session) window.localStorage.setItem(SESSION_KEY, JSON.stringify(session));
    else window.localStorage.removeItem(SESSION_KEY);
  } catch {
    /* this tab only, then */
  }
}

const base = PLAYTEST_BASE;

export const playtestApi = {
  interest: (token: string) => request<InterestResult>('/playtest/interest', { json: { token }, base }),
  unsubscribe: (token: string) => request<{ ok: boolean; season: string }>('/playtest/unsubscribe', { json: { token }, base }),
  requestLink: (season: string, email: string) =>
    request<{ ok: boolean }>(`/playtest/seasons/${encodeURIComponent(season)}/link`, { json: { email }, base }),
  redeem: (token: string, timezone: string | null) =>
    request<{ session: string; season: string }>('/playtest/redeem', { json: { token, timezone }, base }),
  me: (session: string) => request<SeasonPage>('/playtest/me', { token: session, base }),
  saveMe: (session: string, patch: { platforms?: Platform[]; discord_name?: string | null; reminders?: boolean; testflight_to?: string }) =>
    request<SeasonPage>('/playtest/me', { method: 'PUT', json: patch, token: session, base }),
  agreeNda: (session: string, version: string) =>
    request<SeasonPage>('/playtest/me/nda', { json: { version }, token: session, base }),
  book: (session: string, slotId: number) =>
    request<{ slot: SeasonSlot; message: string; page: SeasonPage }>(`/playtest/slots/${slotId}/book`, {
      method: 'POST',
      token: session,
      base,
    }),
  cancel: (session: string, slotId: number) =>
    request<SeasonPage>(`/playtest/slots/${slotId}/book`, { method: 'DELETE', token: session, base }),
  signOut: (session: string) => request<{ ok: boolean }>('/playtest/sign-out', { method: 'POST', token: session, base }),
};

// --- admin ------------------------------------------------------------------------------------------------------

export type EmailKind = 'invite' | 'signin';

export interface SeasonCopy {
  invite_subject: string;
  invite_heading: string;
  invite_body: string;
  invite_button: string;
  signin_subject: string;
  signin_heading: string;
  signin_body: string;
  signin_button: string;
  /** The invite to chosen sessions (U43). */
  sessions_subject: string;
  sessions_heading: string;
  sessions_body: string;
  sessions_button: string;
}

export interface BuildSettings {
  builds_on: boolean | number;
  build_subject: string;
  build_heading: string;
  build_body: string;
  ios_note: string;
  android_url: string | null;
  android_note: string;
  pc_url: string | null;
  pc_note: string;
  testflight_engineer: string | null;
  testflight_sent_at?: string | null;
  /** When the engineer's list can go, "06:00,12:00,16:00,22:00", in testflight_tz (A83). */
  testflight_times?: string;
  testflight_tz?: string;
}

export interface AdminSeason extends SeasonCopy, BuildSettings {
  slug: string;
  name: string;
  game_name: string;
  dates: string;
  pitch: string;
  intro: string;
  status: 'active' | 'closed';
  require_welcome: boolean;
  discord_invite: string | null;
  video_url: string | null;
  video_label: string;
  /** Empty for no NDA. */
  nda_text: string;
  bulk_daily_limit: number;
  signin_launched_at: string | null;
  stats: {
    people: number;
    invite_due: number;
    invited: number;
    interested: number;
    signin_due: number;
    signed_in: number;
    nda_agreed: number;
    unsubscribed: number;
    with_session: number;
    with_welcome: number;
    builds_sent: number;
    /** iPhone players booked but not yet sent to the engineer. */
    testflight_due: number;
  };
  email: { pending: number; failed: number; disabled: number; bulk_sent_last_day: number };
}

export interface SeasonPerson {
  id: number;
  email: string;
  name: string | null;
  source: string;
  invite_sent_at: string | null;
  interested_at: string | null;
  signin_sent_at: string | null;
  first_signin_at: string | null;
  nda_agreed_at: string | null;
  unsubscribed_at: string | null;
  platforms: Platform[];
  discord_name: string | null;
  testflight_to: string | null;
  testflight_listed_at: string | null;
  build_sent_at: string | null;
  welcome_at: string | null;
  sessions: number;
  /** Session ids they're booked (or waitlisted) on, and invited to (U43). */
  booked_slots: number[];
  invited_slots: number[];
}

export interface TestflightPerson {
  id: number;
  name: string | null;
  email: string;
  testflight_to: string | null;
  booked: boolean;
  nda_agreed: boolean;
  listed_at: string | null;
}

export interface AdminSlot extends SeasonSlot {
  channel: string | null;
  notes: string | null;
  /** Only invited people see and book it (U43). */
  invite_only: boolean;
  invited_count: number;
}

export interface SlotInput {
  kind?: 'welcome' | 'session';
  starts_at?: string;
  duration_min?: number;
  capacity?: number;
  channel?: string | null;
  notes?: string | null;
  status?: 'open' | 'draft';
  invite_only?: boolean;
}

export interface RosterEntry {
  id: number;
  status: 'confirmed' | 'waitlisted';
  person_id: number;
  name: string | null;
  email: string;
  discord_name: string | null;
  platforms: Platform[];
}

const A = (slug: string) => `/playtest/admin/seasons/${encodeURIComponent(slug)}`;

export const seasonAdmin = {
  season: (t: string, slug: string) => request<AdminSeason>(A(slug), { token: t, base }),
  update: (t: string, slug: string, patch: Partial<Omit<AdminSeason, 'stats' | 'email' | 'builds_on'>> & { builds_on?: boolean }) =>
    request<AdminSeason>(A(slug), { method: 'PATCH', json: patch, token: t, base }),
  // The site can go live moments before the server does: without the U43 fields, nobody is invited yet.
  people: async (t: string, slug: string) =>
    (await request<SeasonPerson[]>(`${A(slug)}/people`, { token: t, base })).map((m) => ({
      ...m,
      booked_slots: m.booked_slots ?? [],
      invited_slots: m.invited_slots ?? [],
    })),
  addPeople: (t: string, slug: string, text: string, interested: boolean) =>
    request<{ added: number; already: number; invalid: string[] }>(`${A(slug)}/people`, {
      json: { text, interested },
      token: t,
      base,
    }),
  removePerson: (t: string, slug: string, id: number) =>
    request<{ ok: boolean }>(`${A(slug)}/people/${id}`, { method: 'DELETE', token: t, base }),
  preview: (t: string, slug: string, kind: EmailKind | 'builds') =>
    request<{ subject: string; html: string; text: string }>(`${A(slug)}/preview/${kind}`, { token: t, base }),
  test: (t: string, slug: string, kind: EmailKind | 'builds', to: string) =>
    request<{ ok: boolean; to: string }>(`${A(slug)}/test/${kind}`, { json: { to }, token: t, base }),
  sendOne: (t: string, slug: string, id: number, kind: EmailKind) =>
    request<{ ok: boolean; to: string }>(`${A(slug)}/people/${id}/send`, { json: { kind }, token: t, base }),
  send: (t: string, slug: string, kind: EmailKind, expected: number) =>
    request<{ queued: number; season: AdminSeason }>(`${A(slug)}/send`, { json: { kind, expected }, token: t, base }),
  previewSessions: (t: string, slug: string, slotIds: number[]) =>
    request<{ subject: string; html: string; text: string }>(`${A(slug)}/preview/sessions?slots=${slotIds.join(',')}`, { token: t, base }),
  testSessions: (t: string, slug: string, slotIds: number[], to: string) =>
    request<{ ok: boolean; to: string }>(`${A(slug)}/test/sessions`, { json: { to, slot_ids: slotIds }, token: t, base }),
  /** `again`: some of them already have an invite to all of these sessions, and Tyler confirmed sending another. */
  inviteToSessions: (t: string, slug: string, slotIds: number[], personIds: number[], again: boolean) =>
    request<{ queued: number }>(`${A(slug)}/session-invites`, { json: { slot_ids: slotIds, person_ids: personIds, again }, token: t, base }),
  testflight: (t: string, slug: string) => request<TestflightPerson[]>(`${A(slug)}/testflight`, { token: t, base }),
  sendTestflight: (t: string, slug: string) =>
    request<{ sent: number; to: string }>(`${A(slug)}/testflight/send`, { method: 'POST', token: t, base }),
  slots: (t: string, slug: string) => request<AdminSlot[]>(`${A(slug)}/slots`, { token: t, base }),
  addSlot: (t: string, slug: string, input: SlotInput) =>
    request<AdminSlot>(`${A(slug)}/slots`, { json: input, token: t, base }),
  editSlot: (t: string, slug: string, id: number, input: SlotInput) =>
    request<AdminSlot>(`${A(slug)}/slots/${id}`, { method: 'PATCH', json: input, token: t, base }),
  cancelSlot: (t: string, slug: string, id: number) =>
    request<{ ok: boolean }>(`${A(slug)}/slots/${id}`, { method: 'DELETE', token: t, base }),
  roster: (t: string, slug: string, id: number) => request<RosterEntry[]>(`${A(slug)}/slots/${id}/roster`, { token: t, base }),
};
