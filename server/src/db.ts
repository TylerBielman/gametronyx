// SQLite storage (Node's built-in node:sqlite). One file, scores.db, in DATA_DIR. Migrations are forward-only and
// never delete rows; each runs once, in order, recorded in meta.schema_version.
import { DatabaseSync } from 'node:sqlite';
import { CARD_CLASH_NDA } from './playtest/nda.js';

export type Db = DatabaseSync;

/** Jerboa's default settings as of Playtest 6 (3-minutes-to-midnight src/game.ts DEFAULTS). The seed may vary. */
export const JERBOA_RANKED_SETTINGS = {
  duration: 180,
  grid: 19,
  hopMs: 450,
  nodeCount: 10,
  spawn: 'random',
  roadLimit: 25,
  hitRadius: 0.1,
  boostSpeed: 1.4,
  boostMs: 7000,
  freezeMs: 6000,
  slots: 2,
};

const MIGRATIONS: ((db: Db, now: string) => void)[] = [
  (db, now) => {
    db.exec(`
      CREATE TABLE games (
        slug TEXT PRIMARY KEY,
        enabled INTEGER NOT NULL DEFAULT 0,
        season TEXT NOT NULL,
        ranked_settings TEXT,
        free_settings TEXT NOT NULL DEFAULT '[]',
        updated_at TEXT NOT NULL
      );
      CREATE TABLE scores (
        id INTEGER PRIMARY KEY,
        game TEXT NOT NULL REFERENCES games (slug),
        season TEXT NOT NULL,
        user_id INTEGER NOT NULL,
        username TEXT NOT NULL,
        run_id TEXT NOT NULL,
        score INTEGER NOT NULL,
        stats TEXT NOT NULL,
        settings TEXT NOT NULL,
        build TEXT,
        build_sha TEXT,
        created_at TEXT NOT NULL,
        hidden_at TEXT,
        hidden_reason TEXT
      );
      CREATE UNIQUE INDEX scores_run ON scores (game, user_id, run_id);
      CREATE INDEX scores_board ON scores (game, season, score DESC);
      CREATE INDEX scores_user ON scores (user_id);
    `);
    db.prepare(
      `INSERT INTO games (slug, enabled, season, ranked_settings, free_settings, updated_at) VALUES (?, 1, ?, ?, ?, ?)`,
    ).run('jerboa', 'Playtest 6', JSON.stringify(JERBOA_RANKED_SETTINGS), JSON.stringify(['seed']), now);
  },
  // 2: playtest seasons (docs/DESIGN.md §17, Card Clash Dec 2026). The season's list, its one-button emails,
  // passwordless sign-in for players, sessions with a required Discord welcome, and an email outbox.
  (db, now) => {
    db.exec(`
      CREATE TABLE pt_seasons (
        slug TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        game_name TEXT NOT NULL,
        dates TEXT NOT NULL DEFAULT '',
        pitch TEXT NOT NULL DEFAULT '',
        intro TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'active',
        require_welcome INTEGER NOT NULL DEFAULT 1,
        discord_invite TEXT,
        bulk_daily_limit INTEGER NOT NULL DEFAULT 80,
        invite_subject TEXT NOT NULL,
        invite_heading TEXT NOT NULL,
        invite_body TEXT NOT NULL,
        invite_button TEXT NOT NULL,
        signin_subject TEXT NOT NULL,
        signin_heading TEXT NOT NULL,
        signin_body TEXT NOT NULL,
        signin_button TEXT NOT NULL,
        signin_launched_at TEXT,
        created_at TEXT NOT NULL
      );
      CREATE TABLE pt_people (
        id INTEGER PRIMARY KEY,
        season TEXT NOT NULL REFERENCES pt_seasons (slug),
        email TEXT NOT NULL,
        email_lc TEXT NOT NULL,
        name TEXT,
        source TEXT NOT NULL DEFAULT 'list',
        invite_sent_at TEXT,
        interested_at TEXT,
        signin_sent_at TEXT,
        first_signin_at TEXT,
        unsubscribed_at TEXT,
        platforms TEXT NOT NULL DEFAULT '',
        discord_name TEXT,
        timezone TEXT,
        created_at TEXT NOT NULL
      );
      CREATE UNIQUE INDEX pt_people_email ON pt_people (season, email_lc);
      CREATE TABLE pt_tokens (
        hash TEXT PRIMARY KEY,
        kind TEXT NOT NULL,
        person_id INTEGER NOT NULL REFERENCES pt_people (id) ON DELETE CASCADE,
        expires_at TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX pt_tokens_person ON pt_tokens (person_id);
      CREATE TABLE pt_slots (
        id INTEGER PRIMARY KEY,
        season TEXT NOT NULL REFERENCES pt_seasons (slug),
        kind TEXT NOT NULL DEFAULT 'session',
        starts_at TEXT NOT NULL,
        duration_min INTEGER NOT NULL,
        capacity INTEGER NOT NULL,
        channel TEXT,
        notes TEXT,
        status TEXT NOT NULL DEFAULT 'open',
        created_at TEXT NOT NULL
      );
      CREATE INDEX pt_slots_season ON pt_slots (season, starts_at);
      CREATE TABLE pt_signups (
        id INTEGER PRIMARY KEY,
        slot_id INTEGER NOT NULL REFERENCES pt_slots (id),
        person_id INTEGER NOT NULL REFERENCES pt_people (id) ON DELETE CASCADE,
        status TEXT NOT NULL,
        created_at TEXT NOT NULL,
        promoted_at TEXT,
        cancelled_at TEXT,
        join_sent_at TEXT
      );
      CREATE UNIQUE INDEX pt_signups_live ON pt_signups (slot_id, person_id) WHERE status IN ('confirmed', 'waitlisted');
      CREATE INDEX pt_signups_person ON pt_signups (person_id);
      CREATE TABLE pt_outbox (
        id INTEGER PRIMARY KEY,
        to_email TEXT NOT NULL,
        kind TEXT NOT NULL,
        subject TEXT NOT NULL,
        text TEXT NOT NULL,
        html TEXT,
        headers TEXT,
        bulk INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'pending',
        attempts INTEGER NOT NULL DEFAULT 0,
        last_error TEXT,
        provider_id TEXT,
        send_after TEXT NOT NULL,
        sent_at TEXT,
        created_at TEXT NOT NULL
      );
      CREATE INDEX pt_outbox_due ON pt_outbox (status, bulk, send_after);
    `);
    db.prepare(
      `INSERT INTO pt_seasons (slug, name, game_name, dates, pitch, invite_subject, invite_heading, invite_body, invite_button,
         signin_subject, signin_heading, signin_body, signin_button, created_at)
       VALUES ('card-clash', 'Card Clash playtest', 'Card Clash', 'Dec 19 to Jan 2', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      'A card game for phone and PC.',
      'Want to playtest Card Clash? Dec 19 to Jan 2',
      'Play Card Clash before anyone else',
      'Tyler is running a two-week playtest of Card Clash, a new card game you can play on your phone or PC, ' +
        'from December 19 to January 2.\n\nWant in? Tap the button. That\'s all for now. We\'ll send one more email ' +
        'with the session times and the Discord invite.',
      "I'm in",
      'Card Clash: pick your playtest sessions',
      'Pick your Card Clash sessions',
      'Thanks for signing up for the Card Clash playtest. The button below opens Gametronyx and signs you in. ' +
        'There\'s no password to make.\n\nFirst pick a 15-minute welcome on Discord, where Tyler gets everyone set up ' +
        'and answers questions. Then choose the play sessions that suit you, and you\'ll get the Discord invite.',
      'Pick my sessions',
      now,
    );
  },
  // 3: Card Clash's one email (Tyler, 2026-12-03, U33): an explainer video link plus the Pick sessions sign-in
  // button, and no Discord welcome. Wording Tyler already edited is left alone.
  (db) => {
    db.exec(`
      ALTER TABLE pt_seasons ADD COLUMN video_url TEXT;
      ALTER TABLE pt_seasons ADD COLUMN video_label TEXT NOT NULL DEFAULT 'Watch the video';
    `);
    db.prepare(`UPDATE pt_seasons SET require_welcome = 0 WHERE slug = 'card-clash'`).run();
    const old = db.prepare(`SELECT invite_body, invite_button FROM pt_seasons WHERE slug = 'card-clash'`).get() as
      | { invite_body: string; invite_button: string }
      | undefined;
    if (old && old.invite_body.startsWith('Tyler is running a two-week playtest of Card Clash') && old.invite_body.includes("Tap the button. That's all for now")) {
      db.prepare(`UPDATE pt_seasons SET invite_body = ? WHERE slug = 'card-clash'`).run(
        'Tyler is running a two-week playtest of Card Clash, a new card game you can play on your phone or PC, ' +
          'from December 19 to January 2.\n\nWatch the short video to see how it plays. Then tap the button to pick ' +
          "the sessions that suit you. There's no password to make.",
      );
    }
    if (old && old.invite_button === "I'm in") {
      db.prepare(`UPDATE pt_seasons SET invite_button = 'Pick my sessions' WHERE slug = 'card-clash'`).run();
    }
  },
  // 4: reminder opt-out (Tyler, 2026-12-03). Everyone starts opted in; existing people and bookings are untouched.
  (db) => {
    db.exec('ALTER TABLE pt_people ADD COLUMN reminders INTEGER NOT NULL DEFAULT 1');
  },
  // 5: email attachments (the booking email's calendar file). Nothing else changes.
  (db) => {
    db.exec('ALTER TABLE pt_outbox ADD COLUMN attachments TEXT');
  },
  // 6: the playtest NDA (U36). Each yes keeps the exact wording agreed to, by address rather than person id, so the
  // record outlives removing someone from the list. An empty nda_text means the season has no NDA.
  (db) => {
    db.exec(`
      ALTER TABLE pt_seasons ADD COLUMN nda_text TEXT NOT NULL DEFAULT '';
      CREATE TABLE pt_nda_agreements (
        id INTEGER PRIMARY KEY,
        season TEXT NOT NULL REFERENCES pt_seasons (slug),
        email TEXT NOT NULL,
        email_lc TEXT NOT NULL,
        name TEXT,
        nda_text TEXT NOT NULL,
        nda_version TEXT NOT NULL,
        agreed_at TEXT NOT NULL
      );
      CREATE UNIQUE INDEX pt_nda_agreements_email ON pt_nda_agreements (season, email_lc);
    `);
    db.prepare(`UPDATE pt_seasons SET nda_text = ? WHERE slug = 'card-clash'`).run(CARD_CLASH_NDA);
  },
  // 7: getting the build to playtesters (Tyler, 2026-12-15, U37). One email after someone's first booking with a
  // section per platform: Android and PC are links; iPhone goes through TestFlight by invite, so iPhone players
  // give the address for their TestFlight invite and the engineer gets a daily list to add. Off until Tyler switches it on.
  (db) => {
    db.exec(`
      ALTER TABLE pt_seasons ADD COLUMN builds_on INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE pt_seasons ADD COLUMN build_subject TEXT NOT NULL DEFAULT 'Card Clash: how to get the game';
      ALTER TABLE pt_seasons ADD COLUMN build_heading TEXT NOT NULL DEFAULT 'Get Card Clash';
      ALTER TABLE pt_seasons ADD COLUMN build_body TEXT NOT NULL DEFAULT '';
      ALTER TABLE pt_seasons ADD COLUMN ios_note TEXT NOT NULL DEFAULT '';
      ALTER TABLE pt_seasons ADD COLUMN android_url TEXT;
      ALTER TABLE pt_seasons ADD COLUMN android_note TEXT NOT NULL DEFAULT '';
      ALTER TABLE pt_seasons ADD COLUMN pc_url TEXT;
      ALTER TABLE pt_seasons ADD COLUMN pc_note TEXT NOT NULL DEFAULT '';
      ALTER TABLE pt_seasons ADD COLUMN testflight_engineer TEXT;
      ALTER TABLE pt_seasons ADD COLUMN testflight_sent_at TEXT;
      ALTER TABLE pt_people ADD COLUMN testflight_to TEXT;
      ALTER TABLE pt_people ADD COLUMN testflight_listed_at TEXT;
      ALTER TABLE pt_people ADD COLUMN build_sent_at TEXT;
    `);
    db.prepare(`UPDATE pt_seasons SET build_body = ?, ios_note = ?, android_note = ?, pc_note = ?`).run(
      "Thanks for booking! Here's how to get the game. Install it before your first session so you're ready to play.",
      IOS_NOTE,
      'Open the link on your Android phone and follow the steps.',
      'Open the link on your PC to download the game.',
    );
    // People who already ticked iPhone get their TestFlight invite at their list address unless they change it.
    db.exec(`UPDATE pt_people SET testflight_to = email WHERE (',' || platforms || ',') LIKE '%,iphone,%'`);
  },
  // 8: the engineer's TestFlight list goes at set times of day instead of once a day (Tyler, 2026-12-16, A83).
  // testflight_slot_at is the last send time already handled, so each time goes at most once.
  (db) => {
    db.exec(`
      ALTER TABLE pt_seasons ADD COLUMN testflight_times TEXT NOT NULL DEFAULT '06:00,12:00,16:00,22:00';
      ALTER TABLE pt_seasons ADD COLUMN testflight_tz TEXT NOT NULL DEFAULT 'America/Vancouver';
      ALTER TABLE pt_seasons ADD COLUMN testflight_slot_at TEXT;
    `);
  },
  // 9: one summary email for a tester's first round of picks instead of one per session (Tyler, 2026-12-16, U38).
  // picked_at is their latest pick or cancel while it waits; booked_mail_at is when it went. Anyone who has booked
  // before this already had an email per session, so they count as sent.
  (db, now) => {
    db.exec(`
      ALTER TABLE pt_people ADD COLUMN picked_at TEXT;
      ALTER TABLE pt_people ADD COLUMN booked_mail_at TEXT;
    `);
    db.prepare('UPDATE pt_people SET booked_mail_at = ? WHERE id IN (SELECT person_id FROM pt_signups)').run(now);
  },
  // 10: private prototypes on proto.gametronyx.com (Tyler, 2026-12-17, U39; DESIGN §18). One master password (stored
  // hashed), the sessions it opens, and each prototype with its uploaded builds. A prototype belongs to the GitHub
  // repo that first uploaded it.
  (db) => {
    db.exec(`
      CREATE TABLE proto_settings (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        password_hash TEXT,
        password_set_at TEXT
      );
      INSERT INTO proto_settings (id) VALUES (1);
      CREATE TABLE proto_sessions (
        hash TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        created_at TEXT NOT NULL,
        expires_at TEXT NOT NULL
      );
      CREATE TABLE protos (
        slug TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        repo TEXT NOT NULL,
        repo_id TEXT NOT NULL,
        version INTEGER NOT NULL DEFAULT 0,
        isolated INTEGER NOT NULL DEFAULT 0,
        hidden INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE proto_versions (
        id INTEGER PRIMARY KEY,
        slug TEXT NOT NULL REFERENCES protos (slug) ON DELETE CASCADE,
        version INTEGER NOT NULL,
        sha TEXT,
        ref TEXT,
        files INTEGER NOT NULL,
        bytes INTEGER NOT NULL,
        uploaded_at TEXT NOT NULL
      );
      CREATE UNIQUE INDEX proto_versions_slug ON proto_versions (slug, version);
    `);
  },
  // 11: upload keys for prototypes (Tyler, 2026-12-17, U40): builds are published from Tyler's PC with a key made in
  // Admin → Prototypes, so the game's repo spends no GitHub Actions minutes. Stored hashed; revoked keys are kept.
  (db) => {
    db.exec(`
      CREATE TABLE proto_keys (
        id INTEGER PRIMARY KEY,
        label TEXT NOT NULL,
        hash TEXT NOT NULL UNIQUE,
        created_at TEXT NOT NULL,
        last_used_at TEXT,
        revoked_at TEXT
      );
    `);
  },
  // 12: times Tyler cancels are emailed together instead of one email each (Tyler, 2026-12-22, U42). cancel_owed is
  // what the booking was ('confirmed' or 'waitlisted') until its cancellation email is queued, then null again.
  (db) => {
    db.exec('ALTER TABLE pt_signups ADD COLUMN cancel_owed TEXT');
  },
  // 13: inviting chosen people to chosen sessions (Tyler, 2026-12-31, U43). An invite_only session is seen and booked
  // only by people with a pt_slot_invites row (or a seat they already had). Existing sessions stay open to everyone.
  (db) => {
    db.exec(`
      ALTER TABLE pt_slots ADD COLUMN invite_only INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE pt_seasons ADD COLUMN sessions_subject TEXT NOT NULL DEFAULT 'You''re invited to a playtest session';
      ALTER TABLE pt_seasons ADD COLUMN sessions_heading TEXT NOT NULL DEFAULT 'You''re invited to play';
      ALTER TABLE pt_seasons ADD COLUMN sessions_body TEXT NOT NULL DEFAULT '';
      ALTER TABLE pt_seasons ADD COLUMN sessions_button TEXT NOT NULL DEFAULT 'Pick my sessions';
      CREATE TABLE pt_slot_invites (
        slot_id INTEGER NOT NULL REFERENCES pt_slots (id),
        person_id INTEGER NOT NULL REFERENCES pt_people (id) ON DELETE CASCADE,
        invited_at TEXT NOT NULL,
        PRIMARY KEY (slot_id, person_id)
      );
      CREATE INDEX pt_slot_invites_person ON pt_slot_invites (person_id);
    `);
    db.prepare(`UPDATE pt_seasons SET sessions_subject = ?, sessions_heading = ?, sessions_body = ? WHERE slug = 'card-clash'`).run(
      "Card Clash: you're invited to a playtest session",
      "You're invited to play Card Clash",
      "Tyler would like you at the Card Clash playtest sessions below. Tap the button and pick the ones that suit you. " +
        'Seats are first come, first served.',
    );
  },
];

/** The first TestFlight instructions (Tyler, 2026-12-15): editable in Admin → Card Clash → Builds. */
const IOS_NOTE = [
  "The iPhone version comes through TestFlight, Apple's free app for trying games before they launch. We add you as a " +
    'tester, then Apple emails you an invite, usually within a day.',
  'How to install:\n' +
    '1. On your iPhone, install TestFlight from the App Store (it\'s free, made by Apple).\n' +
    '2. Open the email from TestFlight (it says you\'ve been invited to test Card Clash) and tap View in TestFlight.\n' +
    '3. In TestFlight, tap Accept, then Install. Card Clash appears on your home screen like any other app.',
  "Can't find the email? Search your inbox and spam for \"TestFlight\". If the button doesn't work, open TestFlight, " +
    'tap Redeem and type the code from the email.',
  'New versions: TestFlight lets you know when there is one. Open TestFlight and tap Update before each session.',
].join('\n\n');

export const SCHEMA_VERSION = MIGRATIONS.length;

export function openDb(path: string, now = () => new Date().toISOString()): Db {
  const db = new DatabaseSync(path);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 3000;');
  migrate(db, now());
  return db;
}

function migrate(db: Db, now: string) {
  db.exec('CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
  const row = db.prepare(`SELECT value FROM meta WHERE key = 'schema_version'`).get() as { value: string } | undefined;
  for (let version = row ? Number(row.value) : 0; version < MIGRATIONS.length; version++) {
    db.exec('BEGIN');
    try {
      MIGRATIONS[version](db, now);
      db.prepare(
        `INSERT INTO meta (key, value) VALUES ('schema_version', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
      ).run(String(version + 1));
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }
}
