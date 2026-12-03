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
 *  button. `footer` is trusted HTML. */
export function buttonHtml(
  heading: string,
  greeting: string,
  body: string,
  button: string,
  url: string,
  footer: string[],
  secondary: SecondaryLink | null = null,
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

export const greeting = (name: string | null | undefined) => (name ? `Hi ${name},` : 'Hi,');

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
  /** The unsubscribe page and the one-click POST address; absent on a test send. */
  unsubscribe?: { page: string; post: string } | null;
}

/** The season's invite and sign-in emails: Tyler's wording, one button, an unsubscribe link. */
export function groupMail(m: GroupMailInput): Mail {
  const why = `You're getting this because Tyler added you to the ${m.season} list.`;
  const text =
    `${greeting(m.name)}\n\n${m.body.trim()}\n\n` +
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
    html: buttonHtml(m.heading, greeting(m.name), m.body, m.button, m.url, footer, m.secondary ?? null),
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
export function noticeMail(to: string, subject: string, name: string | null, lines: string[]): Mail {
  return { to, subject, text: `${greeting(name)}\n\n${lines.filter(Boolean).join('\n\n')}${SIGNATURE}` };
}

// --- outbox --------------------------------------------------------------------------------------------------

export function enqueue(db: Db, mail: Mail, kind: string, now: string, bulk = false): void {
  db.prepare(
    `INSERT INTO pt_outbox (to_email, kind, subject, text, html, headers, bulk, send_after, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(mail.to, kind, mail.subject, mail.text, mail.html ?? null, mail.headers ? JSON.stringify(mail.headers) : null, bulk ? 1 : 0, now, now);
}

interface OutboxRow {
  id: number;
  to_email: string;
  subject: string;
  text: string;
  html: string | null;
  headers: string | null;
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

/** Send what's due: transactional mail first, then bulk mail within the last-24-hours allowance. */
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
            .prepare(`SELECT * FROM pt_outbox WHERE status = 'pending' AND bulk = ? AND send_after <= ? ORDER BY id LIMIT ?`)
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
          { to: row.to_email, subject: row.subject, text: row.text, html: row.html, headers: row.headers ? (JSON.parse(row.headers) as Record<string, string>) : null },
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
