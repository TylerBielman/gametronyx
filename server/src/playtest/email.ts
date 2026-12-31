// Playtest email (docs/DESIGN.md §17): rendering, an outbox in SQLite, and the Resend sender.
// Emails are rendered when queued, so a retry sends exactly what was queued. Group (bulk) emails are paced under
// the season's daily limit; everything else goes first. Without RESEND_API_KEY rows are marked `disabled`.
import type { Db } from '../db.js';

export interface Mail {
  to: string;
  subject: string;
  text: string;
  html?: string | null;
  headers?: Record<string, string> | null;
  /** Small files, base64 (the booking email's calendar file). */
  attachments?: Attachment[] | null;
}

export interface Attachment {
  filename: string;
  content: string;
  content_type: string;
}

/** Sends one email; returns the provider's id. Swapped out in tests. */
export type Transport = (mail: Mail, idempotencyKey: string) => Promise<string>;

export interface EmailConfig {
  apiKey: string;
  from: string;
  replyTo: string;
}

export function resendTransport(config: EmailConfig, fetchFn: typeof fetch = fetch): Transport {
  return async (mail, idempotencyKey) => {
    const body: Record<string, unknown> = { from: config.from, to: [mail.to], subject: mail.subject, text: mail.text };
    if (mail.html) body.html = mail.html;
    if (mail.headers) body.headers = mail.headers;
    if (mail.attachments?.length) body.attachments = mail.attachments;
    if (config.replyTo) body.reply_to = config.replyTo;
    const response = await fetchFn('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${config.apiKey}`, 'Content-Type': 'application/json', 'Idempotency-Key': idempotencyKey },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(15_000),
    });
    const text = await response.text();
    if (!response.ok) throw new Error(`Resend ${response.status}: ${text.slice(0, 300)}`);
    return String((JSON.parse(text || '{}') as { id?: string }).id ?? '');
  };
}

// --- rendering -----------------------------------------------------------------------------------------------

const escape = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#x27;');

const paragraphs = (body: string) =>
  body
    .replace(/\r\n/g, '\n')
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean);

const SIGNATURE = '\n\n— Gametronyx\nhttps://gametronyx.com';

export interface SecondaryLink {
  label: string;
  url: string;
}

/** A plain, phone-friendly HTML email: heading, paragraphs, an optional secondary link (the video) and ONE main
 *  button. `times` are listed in a box above the button. `footer` is trusted HTML. */
export function buttonHtml(
  heading: string,
  greeting: string,
  body: string,
  button: string,
  url: string,
  footer: string[],
  secondary: SecondaryLink | null = null,
  times: string[] = [],
  timesNote = '',
): string {
  const paras = [greeting, ...paragraphs(body)]
    .filter(Boolean)
    .map((p) => `<p style="margin:0 0 16px;font-size:16px;line-height:1.5;color:#262521">${escape(p).replace(/\n/g, '<br>')}</p>`)
    .join('');
  const foot = footer.map((line) => `<p style="margin:0 0 6px;font-size:12px;line-height:1.5;color:#57524a">${line}</p>`).join('');
  return (
    '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>' +
    '<body style="margin:0;padding:0;background:#e6e0cf">' +
    '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#e6e0cf"><tr><td align="center" style="padding:24px 12px">' +
    '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;background:#f1ecdf;border:1px solid #a9a18b;border-radius:10px">' +
    '<tr><td style="padding:28px 24px 8px;font-family:Arial,Helvetica,sans-serif">' +
    '<p style="margin:0 0 18px;font-size:12px;letter-spacing:2px;color:#57524a">GAMETRONYX</p>' +
    `<h1 style="margin:0 0 18px;font-size:24px;line-height:1.25;color:#262521">${escape(heading)}</h1>` +
    paras +
    (times.length
      ? '<div style="margin:0 0 20px;padding:14px 16px;border:1px solid #a9a18b;border-radius:8px;background:#f8f5ec">' +
        times.map((t) => `<p style="margin:4px 0;font-size:16px;line-height:1.4;color:#262521;font-weight:bold">${escape(t)}</p>`).join('') +
        (timesNote ? `<p style="margin:8px 0 2px;font-size:14px;line-height:1.4;color:#57524a">${escape(timesNote)}</p>` : '') +
        '</div>'
      : '') +
    (secondary
      ? '<p style="margin:0 0 20px;font-size:17px;line-height:1.5">' +
        `<a href="${escape(secondary.url)}" style="color:#bf3a1b;font-weight:bold;text-decoration:underline">&#9654; ${escape(secondary.label)}</a></p>`
      : '') +
    '<table role="presentation" cellpadding="0" cellspacing="0" style="margin:8px 0 24px"><tr>' +
    '<td align="center" bgcolor="#bf3a1b" style="border-radius:8px">' +
    `<a href="${escape(url)}" style="display:inline-block;padding:16px 32px;font-family:Arial,Helvetica,sans-serif;font-size:18px;` +
    `font-weight:bold;color:#ffffff;text-decoration:none;border-radius:8px">${escape(button)}</a></td></tr></table>` +
    foot +
    '</td></tr></table></td></tr></table></body></html>'
  );
}

/** "Hi Sam," from "Sam Lee" (or "Lee, Sam"): emails greet people by first name. */
export function firstName(name: string | null | undefined): string {
  const text = (name ?? '').trim();
  const given = text.includes(',') ? text.slice(text.indexOf(',') + 1) : text;
  return given.trim().split(/\s+/)[0] ?? '';
}

export const greeting = (name: string | null | undefined) => {
  const first = firstName(name);
  return first ? `Hi ${first},` : 'Hi,';
};

export interface GroupMailInput {
  to: string;
  name: string | null;
  season: string;
  subject: string;
  heading: string;
  body: string;
  button: string;
  url: string;
  /** The explainer video, shown above the button. */
  secondary?: SecondaryLink | null;
  /** Session times, listed above the button (the session invite, U43). */
  times?: string[];
  /** A line under the times, e.g. whose time zone they're in. */
  timesNote?: string;
  /** The unsubscribe page and the one-click POST address; absent on a test send. */
  unsubscribe?: { page: string; post: string } | null;
}

/** The season's invite and sign-in emails: Tyler's wording, one button, an unsubscribe link. */
export function groupMail(m: GroupMailInput): Mail {
  const why = `You're getting this because Tyler added you to the ${m.season} list.`;
  const text =
    `${greeting(m.name)}\n\n${m.body.trim()}\n\n` +
    (m.times?.length ? `${m.times.join('\n')}\n\n${m.timesNote ? `${m.timesNote}\n\n` : ''}` : '') +
    (m.secondary ? `${m.secondary.label}: ${m.secondary.url}\n\n` : '') +
    `${m.button}: ${m.url}\n\n` +
    (m.unsubscribe ? `${why} Unsubscribe: ${m.unsubscribe.page}` : 'This is a test email.') +
    SIGNATURE;
  const footer = [
    escape(why),
    m.unsubscribe ? `<a href="${escape(m.unsubscribe.page)}" style="color:#57524a">Unsubscribe</a>` : 'This is a test email.',
  ];
  return {
    to: m.to,
    subject: m.subject,
    text,
    html: buttonHtml(m.heading, greeting(m.name), m.body, m.button, m.url, footer, m.secondary ?? null, m.times ?? [], m.timesNote),
    headers: m.unsubscribe
      ? { 'List-Unsubscribe': `<${m.unsubscribe.post}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' }
      : null,
  };
}

export function signinLinkMail(to: string, name: string | null, url: string, ttl: string): Mail {
  const body = `Tap the button to sign in to Gametronyx. No password needed. The link works for ${ttl}.`;
  return {
    to,
    subject: 'Your Gametronyx sign-in link',
    text: `${greeting(name)}\n\n${body}\n\nSign in: ${url}\n\nIf you didn't ask for this, you can ignore it.${SIGNATURE}`,
    html: buttonHtml('Sign in to Gametronyx', greeting(name), body, 'Sign me in', url, [escape("If you didn't ask for this, you can ignore it.")]),
  };
}

/** Plain-text notices about bookings (confirmed, waitlisted, a seat opened, the 10-minute reminder, changes). */
export function noticeMail(to: string, subject: string, name: string | null, lines: string[], attachments: Attachment[] | null = null): Mail {
  return { to, subject, text: `${greeting(name)}\n\n${lines.filter(Boolean).join('\n\n')}${SIGNATURE}`, attachments };
}

export interface BuildSection {
  title: string;
  /** Paragraphs (blank line between); a line break inside one is kept, for numbered steps. */
  body: string;
  button?: SecondaryLink | null;
  /** One extra line under the body, e.g. where the TestFlight invite goes. */
  extra?: string;
}

const para = (text: string, style = 'margin:0 0 16px;font-size:16px;line-height:1.5;color:#262521') =>
  `<p style="${style}">${escape(text).replace(/\n/g, '<br>')}</p>`;
const smallPara = (html: string) => `<p style="margin:0 0 6px;font-size:12px;line-height:1.5;color:#57524a">${html}</p>`;

function redButton(label: string, url: string, size = 17) {
  return (
    '<table role="presentation" cellpadding="0" cellspacing="0" style="margin:0 0 14px"><tr><td align="center" bgcolor="#bf3a1b" style="border-radius:8px">' +
    `<a href="${escape(url)}" style="display:inline-block;padding:14px 26px;font-family:Arial,Helvetica,sans-serif;font-size:${size}px;font-weight:bold;color:#ffffff;text-decoration:none;border-radius:8px">${escape(label)}</a></td></tr></table>`
  );
}

/** The card every richer email sits in: the wordmark, a heading, then `inner` (trusted HTML). */
function cardHtml(heading: string, inner: string): string {
  return (
    '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>' +
    '<body style="margin:0;padding:0;background:#e6e0cf">' +
    '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#e6e0cf"><tr><td align="center" style="padding:24px 12px">' +
    '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;background:#f1ecdf;border:1px solid #a9a18b;border-radius:10px">' +
    '<tr><td style="padding:28px 24px 12px;font-family:Arial,Helvetica,sans-serif">' +
    '<p style="margin:0 0 18px;font-size:12px;letter-spacing:2px;color:#57524a">GAMETRONYX</p>' +
    `<h1 style="margin:0 0 18px;font-size:24px;line-height:1.25;color:#262521">${escape(heading)}</h1>` +
    inner +
    '</td></tr></table></td></tr></table></body></html>'
  );
}

const boxHtml = (inner: string) =>
  `<div style="margin:0 0 20px;padding:16px;border:1px solid #a9a18b;border-radius:8px;background:#e6e0cf">${inner}</div>`;

const sectionHtml = (s: BuildSection) =>
  boxHtml(
    `<h2 style="margin:0 0 10px;font-size:19px;color:#262521">${escape(s.title)}</h2>` +
      (s.button ? redButton(s.button.label, s.button.url) : '') +
      paragraphs(s.body).map((x) => para(x, 'margin:0 0 10px;font-size:15px;line-height:1.5;color:#262521')).join('') +
      (s.extra ? para(s.extra, 'margin:0;font-size:15px;line-height:1.5;color:#262521;font-weight:bold') : ''),
  );

const sectionText = (s: BuildSection) =>
  [`== ${s.title} ==`, s.button ? `${s.button.label}: ${s.button.url}` : '', s.body.trim(), s.extra ?? ''].filter(Boolean).join('\n\n');

const NDA_FOOTER = "Please keep these links and the game to yourself: they're covered by the playtest NDA.";

/** The build email (U37): Tyler's intro, then one section per platform with its own button and steps. */
export function buildMail(m: {
  to: string;
  name: string | null;
  subject: string;
  heading: string;
  body: string;
  sections: BuildSection[];
  pageUrl: string;
}): Mail {
  const html = cardHtml(
    m.heading,
    [greeting(m.name), ...paragraphs(m.body)].map((x) => para(x)).join('') +
      m.sections.map(sectionHtml).join('') +
      smallPara(escape(NDA_FOOTER)) +
      smallPara(`Your sessions and these steps are always on <a href="${escape(m.pageUrl)}" style="color:#57524a">the season page</a>.`),
  );
  const text =
    `${greeting(m.name)}\n\n${m.body.trim()}\n\n` +
    m.sections.map(sectionText).join('\n\n') +
    `\n\n${NDA_FOOTER}\nYour sessions and these steps are always on the season page: ${m.pageUrl}${SIGNATURE}`;
  return { to: m.to, subject: m.subject, text, html };
}

/** One booked (or waitlisted) time in the session summary. */
export interface BookedTime {
  /** "Saturday, December 19 at 7:00 PM PDT (UTC−7)". */
  when: string;
  minutes: number;
  /** Only when it isn't a plain play session (the old Discord welcome). */
  title?: string | null;
  /** Booked times: an Add to Google Calendar link. */
  calendarUrl?: string | null;
  /** Waitlisted times: their place in line. */
  position?: number | null;
}

/** The session summary (U38): every time someone picked in their first round, in one email, with a calendar link
 *  for each and the build steps folded in when the build email is on. */
export function bookedMail(m: {
  to: string;
  name: string | null;
  game: string;
  booked: BookedTime[];
  waitlisted: BookedTime[];
  discord: string | null;
  reminders: boolean;
  pageUrl: string;
  build: { heading: string; body: string; sections: BuildSection[] } | null;
  attachments: Attachment[];
}): Mail {
  const n = m.booked.length;
  const sessions = (k: number) => (k === 1 ? 'session' : 'sessions');
  const subject = n
    ? `You're booked: ${n} ${m.game} playtest ${sessions(n)}`
    : `You're on the waitlist: ${m.game} playtest`;
  const lead = n
    ? `You're booked for ${n} ${m.game} playtest ${sessions(n)}. Every session is on Discord.`
    : `Those times are full, so you're on the waitlist. We'll email you if a seat opens.`;
  const timeLine = (t: BookedTime) => `${t.title ? `${t.title}: ` : ''}${t.when}, ${t.minutes} minutes`;
  const after = [
    n ? (m.attachments.length > 1 ? 'The attached calendar files add each session to your calendar.' : 'The attached calendar file adds it to your calendar.') : '',
    n && m.reminders ? `We'll also email you a reminder 10 minutes before each one.` : '',
  ].filter(Boolean).join(' ');

  const text = [
    greeting(m.name),
    lead,
    m.discord ? `Discord: ${m.discord}` : '',
    m.booked.map((t) => `${timeLine(t)}\nAdd to Google Calendar: ${t.calendarUrl}`).join('\n\n'),
    m.waitlisted.length
      ? `On the waitlist (we'll email you if a seat opens):\n${m.waitlisted.map((t) => `${timeLine(t)} (#${t.position} in line)`).join('\n')}`
      : '',
    after,
    `Change or cancel: ${m.pageUrl}`,
    m.build ? [`== ${m.build.heading} ==`, m.build.body.trim(), ...m.build.sections.map(sectionText), NDA_FOOTER].filter(Boolean).join('\n\n') : '',
  ].filter(Boolean).join('\n\n') + SIGNATURE;

  const timeHtml = (t: BookedTime, waiting: boolean) =>
    '<div style="margin:0 0 10px;padding:12px 14px;border:1px solid #a9a18b;border-radius:8px;background:#f8f5ec">' +
    (t.title ? para(t.title, 'margin:0 0 2px;font-size:13px;line-height:1.4;color:#57524a') : '') +
    para(t.when, 'margin:0 0 2px;font-size:16px;line-height:1.4;color:#262521;font-weight:bold') +
    para(`${t.minutes} minutes${waiting ? ` · #${t.position} on the waitlist` : ''}`, 'margin:0;font-size:14px;line-height:1.4;color:#57524a') +
    (t.calendarUrl
      ? `<p style="margin:8px 0 0;font-size:14px"><a href="${escape(t.calendarUrl)}" style="color:#bf3a1b;font-weight:bold">Add to Google Calendar</a></p>`
      : '') +
    '</div>';
  const html = cardHtml(
    n ? `Your ${m.game} sessions` : `You're on the waitlist`,
    para(greeting(m.name)) +
      para(lead) +
      (m.discord ? redButton('Join the Discord', m.discord) : '') +
      m.booked.map((t) => timeHtml(t, false)).join('') +
      (m.waitlisted.length
        ? para("On the waitlist (we'll email you if a seat opens):", 'margin:16px 0 8px;font-size:15px;line-height:1.5;color:#262521;font-weight:bold') +
          m.waitlisted.map((t) => timeHtml(t, true)).join('')
        : '') +
      (after ? para(after, 'margin:12px 0 16px;font-size:15px;line-height:1.5;color:#262521') : '') +
      para('Change or cancel any time on the season page.', 'margin:0 0 8px;font-size:15px;line-height:1.5;color:#262521') +
      `<p style="margin:0 0 24px;font-size:15px"><a href="${escape(m.pageUrl)}" style="color:#bf3a1b;font-weight:bold">Open the season page</a></p>` +
      (m.build
        ? `<h2 style="margin:8px 0 12px;font-size:21px;color:#262521">${escape(m.build.heading)}</h2>` +
          paragraphs(m.build.body).map((x) => para(x)).join('') +
          m.build.sections.map(sectionHtml).join('') +
          smallPara(escape(NDA_FOOTER))
        : ''),
  );
  return { to: m.to, subject, text, html, attachments: m.attachments };
}

/** One CSV row, quoted where needed. */
export const csvRow = (cells: (string | null | undefined)[]) =>
  cells.map((c) => (/[",\r\n]/.test(c ?? '') ? `"${(c ?? '').replace(/"/g, '""')}"` : (c ?? ''))).join(',');

/** "UTC−7", "UTC+1", "UTC+5:30" for a zone at a moment. */
export function utcOffset(at: Date, timeZone: string): string {
  const part = new Intl.DateTimeFormat('en-US', { timeZone, timeZoneName: 'longOffset' })
    .formatToParts(at)
    .find((p) => p.type === 'timeZoneName')?.value;
  const m = /GMT([+-])(\d{2}):(\d{2})/.exec(part ?? '');
  if (!m) return 'UTC';
  return `UTC${m[1] === '-' ? '\u2212' : '+'}${Number(m[2])}${m[3] === '00' ? '' : `:${m[3]}`}`;
}

const icsText = (s: string) => s.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
const icsStamp = (iso: string) => iso.replace(/[-:]/g, '').replace(/\.\d{3}/, '');

/** A one-event calendar file in UTC, so Apple Calendar, Outlook and Google all place it in the reader's own zone.
 *  `sequence` goes up when the time changes, so calendars update the event rather than add a second one. */
export function icsEvent(e: { uid: string; start: string; end: string; title: string; description: string; url: string; now: string; sequence: number; cancelled?: boolean; filename?: string }): Attachment {
  const lines = [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Gametronyx//Playtest//EN', 'CALSCALE:GREGORIAN',
    `METHOD:${e.cancelled ? 'CANCEL' : 'PUBLISH'}`,
    'BEGIN:VEVENT',
    `UID:${e.uid}`, `DTSTAMP:${icsStamp(e.now)}`, `SEQUENCE:${e.sequence}`,
    `DTSTART:${icsStamp(e.start)}`, `DTEND:${icsStamp(e.end)}`,
    `SUMMARY:${icsText(e.title)}`, `DESCRIPTION:${icsText(e.description)}`, `URL:${e.url}`, 'LOCATION:Discord',
    `STATUS:${e.cancelled ? 'CANCELLED' : 'CONFIRMED'}`,
    'END:VEVENT', 'END:VCALENDAR', '',
  ];
  return { filename: e.filename ?? 'card-clash-session.ics', content: Buffer.from(lines.join('\r\n')).toString('base64'), content_type: 'text/calendar' };
}

// --- outbox --------------------------------------------------------------------------------------------------

export function enqueue(db: Db, mail: Mail, kind: string, now: string, bulk = false): void {
  db.prepare(
    `INSERT INTO pt_outbox (to_email, kind, subject, text, html, headers, attachments, bulk, send_after, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    mail.to, kind, mail.subject, mail.text, mail.html ?? null, mail.headers ? JSON.stringify(mail.headers) : null,
    mail.attachments?.length ? JSON.stringify(mail.attachments) : null, bulk ? 1 : 0, now, now,
  );
}

interface OutboxRow {
  id: number;
  to_email: string;
  subject: string;
  text: string;
  html: string | null;
  headers: string | null;
  attachments: string | null;
  bulk: number;
  attempts: number;
}

const MAX_ATTEMPTS = 5;

export function bulkSentLastDay(db: Db, now: Date): number {
  const since = new Date(now.getTime() - 86_400_000).toISOString();
  return (db.prepare(`SELECT COUNT(*) AS n FROM pt_outbox WHERE bulk = 1 AND status = 'sent' AND sent_at >= ?`).get(since) as { n: number }).n;
}

/** The lowest daily limit of any active season (one season at a time in practice). */
export function bulkDailyLimit(db: Db): number {
  const row = db.prepare(`SELECT MIN(bulk_daily_limit) AS n FROM pt_seasons WHERE status = 'active'`).get() as { n: number | null };
  return row.n ?? 80;
}

let sending = false;

/** Send what's due: transactional mail first, then bulk mail within the last-24-hours allowance (NDA copies and
 *  build emails and session invites ahead of the playtest email, so they don't wait days behind a big list). */
export async function sendDue(
  db: Db,
  transport: Transport | null,
  now: () => Date = () => new Date(),
  { limit = 50, bulkPauseMs = 600 }: { limit?: number; bulkPauseMs?: number } = {},
): Promise<{ sent: number; retry: number; failed: number; disabled: number }> {
  const counts = { sent: 0, retry: 0, failed: 0, disabled: 0 };
  if (sending) return counts; // one sender at a time in this process
  sending = true;
  try {
    const at = now().toISOString();
    const due = (bulk: number, n: number) =>
      n <= 0
        ? []
        : (db
            .prepare(`SELECT * FROM pt_outbox WHERE status = 'pending' AND bulk = ? AND send_after <= ? ORDER BY kind IN ('season_nda', 'season_builds', 'season_sessions') DESC, id LIMIT ?`)
            .all(bulk, at, n) as unknown as OutboxRow[]);
    const rows = due(0, limit);
    const room = Math.min(limit - rows.length, bulkDailyLimit(db) - bulkSentLastDay(db, now()));
    const bulkRows = due(1, room);
    let first = true;
    for (const row of [...rows, ...bulkRows]) {
      if (!transport) {
        db.prepare(`UPDATE pt_outbox SET status = 'disabled', last_error = 'RESEND_API_KEY not configured' WHERE id = ?`).run(row.id);
        counts.disabled++;
        continue;
      }
      if (row.bulk && !first && bulkPauseMs) await new Promise((r) => setTimeout(r, bulkPauseMs));
      first = false;
      const attempts = row.attempts + 1;
      try {
        const id = await transport(
          { to: row.to_email, subject: row.subject, text: row.text, html: row.html, headers: row.headers ? (JSON.parse(row.headers) as Record<string, string>) : null,
            attachments: row.attachments ? (JSON.parse(row.attachments) as Attachment[]) : null },
          `gtx-pt-${row.id}`,
        );
        db.prepare(`UPDATE pt_outbox SET status = 'sent', attempts = ?, provider_id = ?, sent_at = ?, last_error = NULL WHERE id = ?`).run(
          attempts, id, now().toISOString(), row.id,
        );
        counts.sent++;
      } catch (error) {
        const message = String((error as Error).message ?? error).slice(0, 500);
        if (attempts >= MAX_ATTEMPTS) {
          db.prepare(`UPDATE pt_outbox SET status = 'failed', attempts = ?, last_error = ? WHERE id = ?`).run(attempts, message, row.id);
          counts.failed++;
        } else {
          const later = new Date(now().getTime() + 2 ** (attempts - 1) * 60_000).toISOString();
          db.prepare(`UPDATE pt_outbox SET attempts = ?, last_error = ?, send_after = ? WHERE id = ?`).run(attempts, message, later, row.id);
          counts.retry++;
        }
      }
    }
    return counts;
  } finally {
    sending = false;
  }
}
