import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Field, Notice, Panel, Spinner, TextArea } from '../../components/ui';
import { fromLocalInput } from '../../lib/adminApi';
import { useAuth } from '../../lib/auth';
import {
  seasonAdmin,
  type AdminSeason,
  type AdminSlot,
  type EmailKind,
  type RosterEntry,
  type SeasonCopy,
  type SeasonPerson,
} from '../../lib/playtestApi';
import { timeRange, dayLabel } from '../../lib/time';
import { useAction, useAdmin } from './useAdmin';

// Card Clash playtest season (DESIGN §17), on gametronyx's own server: paste the list, set the video link, edit
// the one email (video link + Pick my sessions), preview, send a test, then send. Sending is always Tyler's press.
// Sessions live here too, not in Sessions, because playtesters sign in to the season, not to a Gametronyx account.

const SLUG = 'card-clash';

const EMAILS: { kind: EmailKind; title: string; what: string; due: (s: AdminSeason) => number }[] = [
  {
    kind: 'invite',
    title: 'Playtest email',
    what: 'The video link (set it under Season page), then one button. The button signs them straight in to pick sessions: no account, no password.',
    due: (s) => s.stats.invite_due,
  },
];

const people = (n: number) => (n === 1 ? '1 person' : `${n} people`);

function Stat({ n, label }: { n: number; label: string }) {
  return (
    <div className="rounded-lg border border-line bg-field px-3 py-2">
      <p className="font-mono text-xl text-fg">{n}</p>
      <p className="text-xs uppercase tracking-widest text-fg-3">{label}</p>
    </div>
  );
}

function EmailEditor({ season, kind, title, what, due, onChanged }: {
  season: AdminSeason;
  kind: EmailKind;
  title: string;
  what: string;
  due: number;
  onChanged: () => void;
}) {
  const { token, user } = useAuth();
  const { busy, note, run } = useAction();
  const key = (f: string) => `${kind}_${f}` as keyof SeasonCopy;
  const [copy, setCopy] = useState({
    subject: season[key('subject')],
    heading: season[key('heading')],
    body: season[key('body')],
    button: season[key('button')],
  });
  const [testTo, setTestTo] = useState(user?.email ?? '');
  const [preview, setPreview] = useState<{ subject: string; html: string } | null>(null);
  const dirty =
    copy.subject !== season[key('subject')] ||
    copy.heading !== season[key('heading')] ||
    copy.body !== season[key('body')] ||
    copy.button !== season[key('button')];

  async function save() {
    if (!token) return;
    await seasonAdmin.update(token, SLUG, {
      [key('subject')]: copy.subject,
      [key('heading')]: copy.heading,
      [key('body')]: copy.body,
      [key('button')]: copy.button,
    });
    onChanged();
  }

  return (
    <Panel className="mb-6">
      <h2 className="mb-1 font-display text-lg uppercase tracking-wide">{title}</h2>
      <p className="mb-4 text-sm text-fg-2">{what}</p>
      {note && note.text && <Notice tone={note.tone}>{note.text}</Notice>}
      <Field label="Subject" value={copy.subject} maxLength={150} onChange={(e) => setCopy({ ...copy, subject: e.target.value })} />
      <Field label="Heading" value={copy.heading} maxLength={150} onChange={(e) => setCopy({ ...copy, heading: e.target.value })} />
      <TextArea
        label="Message (a blank line starts a new paragraph; “Hi Name,” is added for you)"
        value={copy.body}
        rows={6}
        maxLength={3000}
        onChange={(e) => setCopy({ ...copy, body: e.target.value })}
      />
      <Field label="Button" value={copy.button} maxLength={40} onChange={(e) => setCopy({ ...copy, button: e.target.value })} />
      <div className="mb-4 flex flex-wrap gap-2">
        <button type="button" className="btn ghost" disabled={busy || !dirty} onClick={() => run(save, 'Saved.')}>
          Save wording
        </button>
        <button
          type="button"
          className="btn ghost"
          disabled={busy}
          onClick={() =>
            token &&
            run(async () => {
              if (dirty) await save();
              setPreview(await seasonAdmin.preview(token, SLUG, kind));
            })
          }
        >
          Preview
        </button>
      </div>
      {preview && (
        <div className="mb-4">
          <p className="mb-2 text-sm text-fg-2">
            <strong>Subject:</strong> {preview.subject}
          </p>
          <iframe
            title={`${title} preview`}
            srcDoc={preview.html}
            sandbox=""
            className="h-[460px] w-full rounded-lg border border-line bg-white"
          />
        </div>
      )}
      <form
        className="mb-4 flex flex-wrap items-end gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (!token) return;
          void run(async () => {
            if (dirty) await save();
            await seasonAdmin.test(token, SLUG, kind, testTo.trim());
          }, `Test sent to ${testTo.trim()}. It can take a minute.`);
        }}
      >
        <div className="min-w-0 flex-1">
          <Field label="Send a test to" type="email" value={testTo} onChange={(e) => setTestTo(e.target.value)} required />
        </div>
        <button type="submit" className="btn gold mb-4" disabled={busy || !testTo.trim()}>
          Send test
        </button>
      </form>
      <div className="border-t border-line pt-4">
        <button
          type="button"
          className="btn primary w-full sm:w-auto"
          disabled={busy || due === 0 || season.status !== 'active'}
          onClick={() => {
            if (!token) return;
            if (!window.confirm(`Send the ${title.toLowerCase()} to ${people(due)}? This can't be undone.`)) return;
            void run(async () => {
              if (dirty) await save();
              await seasonAdmin.send(token, SLUG, kind, due);
              onChanged();
            }, `Sending to ${people(due)}. Up to ${season.bulk_daily_limit} go out a day, so a big list takes a few days.`);
          }}
        >
          {due === 0 ? 'Nobody is due this email' : `Send to ${people(due)}`}
        </button>
        <p className="mt-2 text-sm text-fg-3">To send it to one person only, use Send playtest email beside them under People.</p>
      </div>
    </Panel>
  );
}

function AddPeople({ onChanged }: { onChanged: () => void }) {
  const { token } = useAuth();
  const { busy, note, setNote, run } = useAction();
  const [text, setText] = useState('');
  return (
    <Panel className="mb-6">
      <h2 className="mb-1 font-display text-lg uppercase tracking-wide">Add people</h2>
      <p className="mb-4 text-sm text-fg-2">
        Paste one person per line: <code>sam@example.com</code>, <code>Sam Lee &lt;sam@example.com&gt;</code>, or two
        columns copied from a spreadsheet. Duplicates are skipped, and nobody is emailed until you press Send.
      </p>
      {note && note.text && <Notice tone={note.tone}>{note.text}</Notice>}
      <TextArea label="Email addresses" value={text} rows={6} onChange={(e) => setText(e.target.value)} />
      <button
        type="button"
        className="btn gold"
        disabled={busy || !text.trim()}
        onClick={async () => {
          if (!token) return;
          let msg = '';
          const ok = await run(async () => {
            const r = await seasonAdmin.addPeople(token, SLUG, text, false);
            msg = `Added ${r.added}.${r.already ? ` ${r.already} were already on the list.` : ''}${
              r.invalid.length ? ` Skipped lines with no address: ${r.invalid.join(' · ')}` : ''
            }`;
          });
          if (ok) {
            setText('');
            setNote({ tone: 'success', text: msg });
            onChanged();
          }
        }}
      >
        Add to list
      </button>
    </Panel>
  );
}

function SeasonSettings({ season, onChanged }: { season: AdminSeason; onChanged: () => void }) {
  const { token } = useAuth();
  const { busy, note, run } = useAction();
  const [dates, setDates] = useState(season.dates);
  const [pitch, setPitch] = useState(season.pitch);
  const [intro, setIntro] = useState(season.intro);
  const [invite, setInvite] = useState(season.discord_invite ?? '');
  const [video, setVideo] = useState(season.video_url ?? '');
  const [videoLabel, setVideoLabel] = useState(season.video_label);
  const [limit, setLimit] = useState(String(season.bulk_daily_limit));
  const [open, setOpen] = useState(season.status === 'active');
  return (
    <Panel className="mb-6">
      <h2 className="mb-1 font-display text-lg uppercase tracking-wide">Season page</h2>
      <p className="mb-4 text-sm text-fg-2">
        Where the sign-in button lands: <Link to={`/playtest/${season.slug}`}>gametronyx.com/playtest/{season.slug}</Link>.
      </p>
      {note && note.text && <Notice tone={note.tone}>{note.text}</Notice>}
      <Field label="Dates" value={dates} maxLength={80} onChange={(e) => setDates(e.target.value)} />
      <Field label="One-line pitch" value={pitch} maxLength={300} onChange={(e) => setPitch(e.target.value)} />
      <TextArea label="Intro (how to get the game, what to expect)" value={intro} rows={5} maxLength={2000} onChange={(e) => setIntro(e.target.value)} />
      <Field
        label="Explainer video link"
        hint="An unlisted YouTube link works. It's in the email above the button, and on the season page."
        placeholder="https://youtu.be/…"
        value={video}
        onChange={(e) => setVideo(e.target.value)}
      />
      <Field label="Video link text" value={videoLabel} maxLength={60} onChange={(e) => setVideoLabel(e.target.value)} />
      <Field
        label="Discord invite link"
        hint="On the season page and in every booking email and reminder."
        placeholder="https://discord.gg/…"
        value={invite}
        onChange={(e) => setInvite(e.target.value)}
      />
      <Field
        label="Group emails per day"
        hint="Resend's free plan sends 100 a day; booking emails and sign-in links go first."
        type="number"
        min={1}
        max={100}
        value={limit}
        onChange={(e) => setLimit(e.target.value)}
      />
      <label className="mb-5 flex items-center gap-3 text-sm">
        <input type="checkbox" className="h-5 w-5 accent-[var(--red)]" checked={open} onChange={(e) => setOpen(e.target.checked)} />
        Season open (untick when it's over)
      </label>
      <button
        type="button"
        className="btn ghost"
        disabled={busy}
        onClick={() =>
          token &&
          run(async () => {
            await seasonAdmin.update(token, SLUG, {
              dates,
              pitch,
              intro,
              discord_invite: invite.trim() || null,
              video_url: video.trim() || null,
              video_label: videoLabel.trim(),
              bulk_daily_limit: Number(limit),
              status: open ? 'active' : 'closed',
            });
            onChanged();
          }, 'Saved.')
        }
      >
        Save season page
      </button>
    </Panel>
  );
}

function NdaEditor({ season, onChanged }: { season: AdminSeason; onChanged: () => void }) {
  const { token } = useAuth();
  const { busy, note, run } = useAction();
  const [text, setText] = useState(season.nda_text);
  return (
    <Panel className="mb-6">
      <h2 className="mb-1 font-display text-lg uppercase tracking-wide">NDA</h2>
      <p className="mb-4 text-sm text-fg-2">
        Players agree to this once, right after signing in and before they see the intro, the Discord invite or the
        sessions. Changes only apply to people who haven't agreed yet; everyone else keeps the wording they agreed to.
      </p>
      {note && note.text && <Notice tone={note.tone}>{note.text}</Notice>}
      <TextArea
        label="Agreement (“- ” starts a bullet; a line ending in “:” is a heading; empty for no NDA)"
        value={text}
        rows={14}
        maxLength={8000}
        onChange={(e) => setText(e.target.value)}
      />
      <button
        type="button"
        className="btn ghost"
        disabled={busy || text === season.nda_text}
        onClick={() => {
          if (!token) return;
          if (!text.trim() && !window.confirm('Switch the NDA off? New players will go straight to the sessions.')) return;
          void run(async () => {
            await seasonAdmin.update(token, SLUG, { nda_text: text });
            onChanged();
          }, 'Saved.');
        }}
      >
        Save NDA
      </button>
    </Panel>
  );
}

function BuildsEditor({ season, onChanged }: { season: AdminSeason; onChanged: () => void }) {
  const { token, user } = useAuth();
  const { busy, note, run } = useAction();
  const initial = {
    build_subject: season.build_subject,
    build_heading: season.build_heading,
    build_body: season.build_body,
    ios_note: season.ios_note,
    android_url: season.android_url ?? '',
    android_note: season.android_note,
    pc_url: season.pc_url ?? '',
    pc_note: season.pc_note,
  };
  const [f, setF] = useState(initial);
  const [testTo, setTestTo] = useState(user?.email ?? '');
  const [preview, setPreview] = useState<{ subject: string; html: string } | null>(null);
  const dirty = (Object.keys(initial) as (keyof typeof initial)[]).some((k) => f[k] !== initial[k]);
  const on = !!season.builds_on;
  const set = (k: keyof typeof initial) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });

  async function save() {
    if (!token) return;
    await seasonAdmin.update(token, SLUG, { ...f, android_url: f.android_url.trim() || null, pc_url: f.pc_url.trim() || null });
    onChanged();
  }

  return (
    <Panel className="mb-6">
      <h2 className="mb-1 font-display text-lg uppercase tracking-wide">Build email</h2>
      <p className="mb-4 text-sm text-fg-2">
        How players get the game. Once it's on, it's part of each player's session summary, the one email listing the times they
        picked (5 minutes after their last pick). Anyone whose summary went while it was off gets it on its own. It has a section for
        each platform they picked (every offered platform if they picked none; PC only once it has a link). The same steps show on their season page. iPhone players
        get the TestFlight steps; their addresses go to your engineer (below).
      </p>
      {note && note.text && <Notice tone={note.tone}>{note.text}</Notice>}
      <div className={`mb-4 rounded-lg border p-3 ${on ? 'border-line bg-field' : 'border-line bg-paper'}`}>
        <p className="mb-2 text-sm">
          <strong>{on ? 'On' : 'Off'}</strong>
          {on
            ? ` · ${people(season.stats.builds_sent)} emailed so far.`
            : ' · Nobody gets it yet. When you switch it on, everyone already booked gets it within a minute.'}
        </p>
        <button
          type="button"
          className={`btn ${on ? 'ghost' : 'primary'}`}
          disabled={busy}
          onClick={() => {
            if (!token) return;
            if (!on && !window.confirm(`Switch the build email on? Everyone booked (${people(season.stats.with_session)}) gets it now.`)) return;
            void run(async () => {
              if (dirty) await save();
              await seasonAdmin.update(token, SLUG, { builds_on: !on });
              onChanged();
            }, on ? 'Switched off. Nobody new gets it until you switch it back on.' : 'Switched on.');
          }}
        >
          {on ? 'Switch off' : 'Switch on'}
        </button>
      </div>
      <Field label="Subject" value={f.build_subject} maxLength={150} onChange={set('build_subject')} />
      <Field label="Heading" value={f.build_heading} maxLength={150} onChange={set('build_heading')} />
      <TextArea label="Message (“Hi Name,” is added for you)" value={f.build_body} rows={3} maxLength={3000} onChange={set('build_body')} />
      <TextArea label="iPhone: TestFlight steps" value={f.ios_note} rows={12} maxLength={3000} onChange={set('ios_note')} />
      <Field
        label="Android link"
        hint="A Google Play testing link or a download. A Google Drive link needs General access set to Anyone with the link: a Hotmail or other non-Google address can't open a folder shared only with it (U41). Empty: Android players are told it's coming."
        placeholder="https://…"
        value={f.android_url}
        onChange={set('android_url')}
      />
      <TextArea label="Android steps" value={f.android_note} rows={3} maxLength={1500} onChange={set('android_note')} />
      <Field
        label="PC link"
        hint="Leave empty to keep PC off: players only see iPhone and Android. Add a download link to offer PC."
        placeholder="https://…"
        value={f.pc_url}
        onChange={set('pc_url')}
      />
      <TextArea label="PC steps" value={f.pc_note} rows={3} maxLength={1500} onChange={set('pc_note')} />
      <div className="mb-4 flex flex-wrap gap-2">
        <button type="button" className="btn ghost" disabled={busy || !dirty} onClick={() => run(save, 'Saved.')}>
          Save
        </button>
        <button
          type="button"
          className="btn ghost"
          disabled={busy}
          onClick={() =>
            token &&
            run(async () => {
              if (dirty) await save();
              setPreview(await seasonAdmin.preview(token, SLUG, 'builds'));
            })
          }
        >
          Preview
        </button>
      </div>
      {preview && (
        <div className="mb-4">
          <p className="mb-2 text-sm text-fg-2">
            <strong>Subject:</strong> {preview.subject} <span className="text-fg-3">(shown with every offered platform)</span>
          </p>
          <iframe title="Build email preview" srcDoc={preview.html} sandbox="" className="h-[560px] w-full rounded-lg border border-line bg-white" />
        </div>
      )}
      <form
        className="flex flex-wrap items-end gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (!token) return;
          void run(async () => {
            if (dirty) await save();
            await seasonAdmin.test(token, SLUG, 'builds', testTo.trim());
          }, `Test sent to ${testTo.trim()}. It can take a minute.`);
        }}
      >
        <div className="min-w-0 flex-1">
          <Field label="Send a test to" type="email" value={testTo} onChange={(e) => setTestTo(e.target.value)} required />
        </div>
        <button type="submit" className="btn gold mb-4" disabled={busy || !testTo.trim()}>
          Send test
        </button>
      </form>
    </Panel>
  );
}

const csvCell = (c: string) => (/[",\r\n]/.test(c) ? `"${c.replace(/"/g, '""')}"` : c);

/** "06:00,12:00,16:30" → "6am, 12pm, 4:30pm". */
function clockTimes(times: string): string {
  return times
    .split(',')
    .filter(Boolean)
    .map((t) => {
      const [h, m] = t.split(':').map(Number);
      return `${h % 12 || 12}${m ? `:${String(m).padStart(2, '0')}` : ''}${h < 12 ? 'am' : 'pm'}`;
    })
    .join(', ');
}

function Testflight({ season, version, onChanged }: { season: AdminSeason; version: number; onChanged: () => void }) {
  const { data, reload, token } = useAdmin((t) => seasonAdmin.testflight(t, SLUG), [version]);
  const { busy, note, run } = useAction();
  const [engineer, setEngineer] = useState(season.testflight_engineer ?? '');
  const savedTimes = clockTimes(season.testflight_times ?? '06:00,12:00,16:00,22:00');
  const [times, setTimes] = useState(savedTimes);
  const zone = (season.testflight_tz ?? 'America/Vancouver').split('/').pop()!.replace(/_/g, ' ');
  const ready = (data ?? []).filter((r) => r.booked && r.nda_agreed && r.testflight_to);
  const due = season.stats.testflight_due;

  function download() {
    // App Store Connect's tester import: first name, last name, email; no header.
    const csv = ready
      .map((r) => {
        const [first = '', ...rest] = (r.name ?? '').split(/\s+/).filter(Boolean);
        return [first, rest.join(' '), r.testflight_to ?? ''].map(csvCell).join(',');
      })
      .join('\r\n');
    const url = URL.createObjectURL(new Blob([`${csv}\r\n`], { type: 'text/csv' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `${SLUG}-testflight-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  return (
    <Panel className="mb-6">
      <h2 className="mb-1 font-display text-lg uppercase tracking-wide">iPhone · TestFlight</h2>
      <p className="mb-4 text-sm text-fg-2">
        iPhone players enter their Apple ID email on the season page. Once they've booked, your engineer gets them by
        email at the next send time, only when there's someone new, with a CSV to import in App Store Connect (TestFlight →
        external group → Testers → + → Import from CSV). Apple then emails each player the invite.
      </p>
      {note && note.text && <Notice tone={note.tone}>{note.text}</Notice>}
      <form
        className="mb-4 flex flex-wrap items-end gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (!token) return;
          void run(async () => {
            await seasonAdmin.update(token, SLUG, { testflight_engineer: engineer.trim() || null });
            onChanged();
          }, engineer.trim() ? `Saved. New iPhone players go to ${engineer.trim()}.` : 'Saved. Nobody gets the daily list.');
        }}
      >
        <div className="min-w-0 flex-1">
          <Field label="Engineer's email" type="email" value={engineer} onChange={(e) => setEngineer(e.target.value)} />
        </div>
        <button type="submit" className="btn ghost mb-4" disabled={busy || engineer.trim() === (season.testflight_engineer ?? '')}>
          Save
        </button>
      </form>
      <form
        className="mb-4 flex flex-wrap items-end gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (!token) return;
          void run(async () => {
            const saved = await seasonAdmin.update(token, SLUG, { testflight_times: times });
            setTimes(clockTimes(saved.testflight_times ?? ''));
            onChanged();
          }, 'Saved the send times.');
        }}
      >
        <div className="min-w-0 flex-1">
          <Field label={`Send times (${zone} time)`} value={times} onChange={(e) => setTimes(e.target.value)} />
        </div>
        <button type="submit" className="btn ghost mb-4" disabled={busy || times.trim() === savedTimes}>
          Save
        </button>
      </form>
      <div className="mb-4 flex flex-wrap gap-2">
        <button
          type="button"
          className="btn gold"
          disabled={busy || due === 0 || !season.testflight_engineer}
          onClick={() =>
            token &&
            run(async () => {
              await seasonAdmin.sendTestflight(token, SLUG);
              reload();
              onChanged();
            }, `Sent ${people(due)} to ${season.testflight_engineer}.`)
          }
        >
          {due === 0 ? 'Nobody new for the engineer' : `Send ${people(due)} to the engineer now`}
        </button>
        <button type="button" className="btn ghost" disabled={ready.length === 0} onClick={download}>
          Download CSV ({ready.length})
        </button>
      </div>
      {data === null ? (
        <Spinner />
      ) : data.length === 0 ? (
        <p className="text-sm text-fg-3">Nobody has picked iPhone yet.</p>
      ) : (
        <ul className="divide-y divide-line rounded-lg border border-line bg-paper">
          {data.map((r) => (
            <li key={r.id} className="px-3 py-2 text-sm">
              <strong className="break-all">{r.testflight_to ?? r.email}</strong>
              {r.name && <span className="text-fg-3"> · {r.name}</span>}
              <span className="block text-fg-2">
                {!r.testflight_to
                  ? 'no Apple ID email yet'
                  : !r.nda_agreed
                    ? 'NDA not agreed'
                    : !r.booked
                      ? 'not booked yet'
                      : r.listed_at
                        ? `sent to engineer ${new Date(r.listed_at).toLocaleDateString()}`
                        : 'waiting for the next list'}
              </span>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}

function Roster({ slot }: { slot: AdminSlot }) {
  const { data, error } = useAdmin((t) => seasonAdmin.roster(t, SLUG, slot.id), [slot.id]);
  if (error) return <Notice tone="error">{error}</Notice>;
  if (data === null) return <Spinner />;
  if (data.length === 0) return <p className="mt-2 text-sm text-fg-3">Nobody booked yet.</p>;
  return (
    <ul className="mt-2 space-y-1 text-sm">
      {data.map((r: RosterEntry) => (
        <li key={r.id} className="break-all">
          {r.status === 'waitlisted' && <span className="text-fg-3">(waitlist) </span>}
          <strong>{r.name ?? r.email}</strong>
          {r.name && <span className="text-fg-3"> · {r.email}</span>}
          {r.discord_name && <span className="text-fg-2"> · Discord {r.discord_name}</span>}
          {r.platforms.length > 0 && <span className="text-fg-2"> · {r.platforms.join(', ')}</span>}
        </li>
      ))}
    </ul>
  );
}

function Times({ version, onChanged }: { version: number; onChanged: () => void }) {
  const { data, error, reload, token } = useAdmin((t) => seasonAdmin.slots(t, SLUG), [version]);
  const { busy, note, run } = useAction();
  const [start, setStart] = useState('');
  const [length, setLength] = useState('60');
  const [seats, setSeats] = useState('20');
  const [priv, setPriv] = useState(false);
  const [open, setOpen] = useState<number | null>(null);

  return (
    <Panel className="mb-6">
      <h2 className="mb-1 font-display text-lg uppercase tracking-wide">Sessions</h2>
      <p className="mb-4 text-sm text-fg-2">
        Players pick as many as suit them. Booked players get a reminder with the Discord link 10 minutes before, unless they turned reminders off.
      </p>
      {note && note.text && <Notice tone={note.tone}>{note.text}</Notice>}
      {error && <Notice tone="error">{error}</Notice>}
      <form
        className="mb-5 rounded-lg border border-line bg-field p-3"
        onSubmit={(e) => {
          e.preventDefault();
          if (!token) return;
          void run(async () => {
            await seasonAdmin.addSlot(token, SLUG, {
              kind: 'session',
              starts_at: fromLocalInput(start),
              duration_min: Number(length),
              capacity: Number(seats),
              invite_only: priv,
            });
            setStart('');
            reload();
            onChanged();
          }, 'Added.');
        }}
      >
        <p className="mb-3 font-display text-xs uppercase tracking-widest text-fg-2">Add a session</p>
        <Field label="Starts (your local time)" type="datetime-local" value={start} onChange={(e) => setStart(e.target.value)} required />
        <div className="grid grid-cols-2 gap-3">
          <Field label="Minutes" type="number" min={5} max={480} value={length} onChange={(e) => setLength(e.target.value)} />
          <Field label="Seats" type="number" min={1} max={500} value={seats} onChange={(e) => setSeats(e.target.value)} />
        </div>
        <label className="mb-4 flex items-center gap-3 text-sm">
          <input type="checkbox" className="h-5 w-5 accent-[var(--red)]" checked={priv} onChange={(e) => setPriv(e.target.checked)} />
          Invite only (hidden from everyone you haven't invited)
        </label>
        <button type="submit" className="btn gold" disabled={busy || !start}>
          Add session
        </button>
      </form>
      {data === null ? (
        <Spinner />
      ) : data.length === 0 ? (
        <p className="text-sm text-fg-3">No times yet.</p>
      ) : (
        <ul className="divide-y divide-line rounded-lg border border-line bg-paper">
          {data.map((slot) => (
            <li key={slot.id} className="px-3 py-2 text-sm">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <span>
                  {dayLabel(slot.starts_at)}, <span className="font-mono">{timeRange(slot.starts_at, slot.ends_at)}</span>
                  <span className="block text-fg-2">
                    {slot.capacity - slot.seats_left} of {slot.capacity} booked
                    {slot.waitlist_count ? ` · ${slot.waitlist_count} waiting` : ''}
                    {slot.status === 'draft' ? ' · draft' : ''}
                    {slot.invite_only ? ' · invite only' : ''}
                    {slot.invited_count ? ` · ${slot.invited_count} invited` : ''}
                  </span>
                </span>
                <span className="flex flex-wrap gap-x-3 gap-y-1">
                  <button
                    type="button"
                    className="underline"
                    disabled={busy}
                    onClick={() => {
                      if (!token) return;
                      if (slot.invite_only && !window.confirm('Open this session to everyone on the list?')) return;
                      void run(async () => {
                        await seasonAdmin.editSlot(token, SLUG, slot.id, { invite_only: !slot.invite_only });
                        reload();
                        onChanged();
                      }, slot.invite_only
                        ? 'Everyone on the list can see and book it now.'
                        : 'Invite only: just the people you invite can see it now. Anyone already booked keeps their seat.');
                    }}
                  >
                    {slot.invite_only ? 'Open to all' : 'Make invite only'}
                  </button>
                  <button type="button" className="underline" onClick={() => setOpen(open === slot.id ? null : slot.id)}>
                    {open === slot.id ? 'Hide' : 'Who'}
                  </button>
                  <button
                    type="button"
                    className="text-red-text underline"
                    disabled={busy}
                    onClick={() => {
                      if (!token || !window.confirm('Cancel this time? Everyone booked gets an email. Cancel several in a row and each player gets one email for all of them.')) return;
                      void run(async () => {
                        await seasonAdmin.cancelSlot(token, SLUG, slot.id);
                        reload();
                        onChanged();
                      }, 'Cancelled. Everyone booked is emailed about 5 minutes after your last cancel.');
                    }}
                  >
                    Cancel
                  </button>
                </span>
              </div>
              {open === slot.id && <Roster slot={slot} />}
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}

/** Tick sessions, tick people, send: one email each with those times and a button that signs them in (U43). */
function InviteToSessions({ season, version, onChanged }: { season: AdminSeason; version: number; onChanged: () => void }) {
  const { user } = useAuth();
  const { data: slots, error: slotsError, token } = useAdmin((t) => seasonAdmin.slots(t, SLUG), [version]);
  const { data: list, error: listError } = useAdmin((t) => seasonAdmin.people(t, SLUG), [version]);
  const { busy, note, run } = useAction();
  const [slotIds, setSlotIds] = useState<number[]>([]);
  const [personIds, setPersonIds] = useState<number[]>([]);
  const [q, setQ] = useState('');
  const [show, setShow] = useState<'all' | 'unbooked' | 'uninvited'>('all');
  const [copy, setCopy] = useState({
    sessions_subject: season.sessions_subject,
    sessions_heading: season.sessions_heading,
    sessions_body: season.sessions_body,
    sessions_button: season.sessions_button,
  });
  const [testTo, setTestTo] = useState(user?.email ?? '');
  const [preview, setPreview] = useState<{ subject: string; html: string } | null>(null);
  const dirty = (Object.keys(copy) as (keyof typeof copy)[]).some((k) => copy[k] !== season[k]);

  const upcoming = (slots ?? []).filter((x) => x.kind === 'session' && x.status === 'open' && Date.parse(x.starts_at) > Date.now());
  const canGet = (list ?? []).filter((m) => !m.unsubscribed_at);
  // Only what's still on screen counts, so a session cancelled or a person removed meanwhile drops out by itself.
  const chosenSlots = upcoming.filter((x) => slotIds.includes(x.id));
  const chosen = canGet.filter((m) => personIds.includes(m.id));
  const hasAll = (ids: number[]) => chosenSlots.length > 0 && chosenSlots.every((x) => ids.includes(x.id));
  const hasSome = (ids: number[]) => chosenSlots.some((x) => ids.includes(x.id));
  const rows = canGet.filter(
    (m) =>
      `${m.email} ${m.name ?? ''} ${m.discord_name ?? ''}`.toLowerCase().includes(q.toLowerCase()) &&
      (show === 'all' || (show === 'unbooked' ? m.sessions === 0 : !hasSome(m.invited_slots))),
  );
  const again = chosen.filter((m) => hasAll(m.invited_slots)).length;
  const room = Math.max(0, season.bulk_daily_limit - season.email.bulk_sent_last_day);
  const toggle = (ids: number[], id: number) => (ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id]);
  const sessionsN = chosenSlots.length === 1 ? '1 session' : `${chosenSlots.length} sessions`;

  async function save() {
    if (!token || !dirty) return;
    await seasonAdmin.update(token, SLUG, copy);
    onChanged();
  }

  function send() {
    if (!token) return;
    const ask = [
      `Invite ${people(chosen.length)} to ${sessionsN}? This can't be undone.`,
      again ? `${again} of them already had an invite to ${chosenSlots.length === 1 ? 'it' : 'all of these'} and will get another.` : '',
      chosen.length > room ? `Only about ${room} group emails can still go out today. The rest wait until there's room, which could be after a session starts.` : '',
    ];
    if (!window.confirm(ask.filter(Boolean).join('\n\n'))) return;
    void run(async () => {
      await save();
      await seasonAdmin.inviteToSessions(token, SLUG, chosenSlots.map((x) => x.id), chosen.map((m) => m.id), again > 0);
      setPersonIds([]);
      onChanged();
    }, `Inviting ${people(chosen.length)} to ${sessionsN}. It can take a few minutes.`);
  }

  const legend = 'mb-2 font-display text-xs uppercase tracking-widest text-fg-2';
  return (
    <Panel className="mb-6">
      <h2 className="mb-1 font-display text-lg uppercase tracking-wide">Invite to sessions</h2>
      <p className="mb-4 text-sm text-fg-2">
        Tick sessions, then people. Each person gets one email listing those times, with a button that signs them in to pick.
        To hide a session from everyone else, make it invite only under Sessions.
      </p>
      {(slotsError || listError) && <Notice tone="error">{slotsError ?? listError}</Notice>}
      {slots === null || list === null ? (
        !slotsError && !listError && <Spinner />
      ) : (
        <>
          <fieldset className="mb-5">
            <legend className={legend}>1. Sessions ({chosenSlots.length} ticked)</legend>
            {upcoming.length === 0 ? (
              <p className="text-sm text-fg-3">No upcoming sessions. Add one under Sessions first.</p>
            ) : (
              <ul className="max-h-72 divide-y divide-line overflow-y-auto rounded-lg border border-line bg-paper">
                {upcoming.map((x) => (
                  <li key={x.id}>
                    <label className="flex cursor-pointer items-start gap-3 px-3 py-2 text-sm">
                      <input
                        type="checkbox"
                        className="mt-0.5 h-5 w-5 shrink-0 accent-[var(--red)]"
                        checked={slotIds.includes(x.id)}
                        onChange={() => setSlotIds(toggle(slotIds, x.id))}
                      />
                      <span>
                        {dayLabel(x.starts_at)}, <span className="font-mono">{timeRange(x.starts_at, x.ends_at)}</span>
                        <span className="block text-fg-2">
                          {x.seats_left === 0 ? 'full, so new picks join the waitlist' : `${x.seats_left} of ${x.capacity} seats left`}
                          {x.invite_only ? ' · invite only' : ' · open to all'}
                        </span>
                      </span>
                    </label>
                  </li>
                ))}
              </ul>
            )}
          </fieldset>
          <fieldset className="mb-5">
            <legend className={legend}>2. People ({chosen.length} ticked)</legend>
            <input className="field-input mb-2" placeholder="Search" aria-label="Search people to invite" value={q} onChange={(e) => setQ(e.target.value)} />
            <select className="field-input mb-2" aria-label="Show" value={show} onChange={(e) => setShow(e.target.value as typeof show)}>
              <option value="all">Everyone</option>
              <option value="unbooked">Nothing booked yet</option>
              <option value="uninvited">Not invited to the ticked sessions</option>
            </select>
            <div className="mb-2 flex gap-4 text-sm">
              <button
                type="button"
                className="underline"
                disabled={rows.length === 0}
                onClick={() => setPersonIds([...new Set([...personIds, ...rows.map((m) => m.id)])])}
              >
                Tick all {rows.length} shown
              </button>
              <button type="button" className="underline" disabled={chosen.length === 0} onClick={() => setPersonIds([])}>
                Clear ticks
              </button>
            </div>
            {rows.length === 0 ? (
              <p className="text-sm text-fg-3">Nobody matches.</p>
            ) : (
              <ul className="max-h-96 divide-y divide-line overflow-y-auto rounded-lg border border-line bg-paper">
                {rows.map((m) => (
                  <li key={m.id}>
                    <label className="flex cursor-pointer items-start gap-3 px-3 py-2 text-sm">
                      <input
                        type="checkbox"
                        className="mt-0.5 h-5 w-5 shrink-0 accent-[var(--red)]"
                        checked={personIds.includes(m.id)}
                        onChange={() => setPersonIds(toggle(personIds, m.id))}
                      />
                      <span className="min-w-0">
                        <strong className="break-all">{m.email}</strong>
                        {m.name && <span className="text-fg-3"> · {m.name}</span>}
                        <span className="block text-fg-2">
                          {personStatus(m)}
                          {m.platforms.length ? ` · ${m.platforms.join(', ')}` : ''}
                          {hasSome(m.booked_slots) ? ' · booked on a ticked session' : ''}
                          {hasAll(m.invited_slots) ? ' · already invited' : hasSome(m.invited_slots) ? ' · invited to some of these' : ''}
                        </span>
                      </span>
                    </label>
                  </li>
                ))}
              </ul>
            )}
          </fieldset>
          <details className="mb-5 rounded-lg border border-line bg-field p-3">
            <summary className="cursor-pointer text-sm font-semibold">3. Check the email (wording, preview, test)</summary>
            <div className="pt-4">
              <Field label="Subject" value={copy.sessions_subject} maxLength={150} onChange={(e) => setCopy({ ...copy, sessions_subject: e.target.value })} />
              <Field label="Heading" value={copy.sessions_heading} maxLength={150} onChange={(e) => setCopy({ ...copy, sessions_heading: e.target.value })} />
              <TextArea
                label="Message (“Hi Name,” and the times are added for you)"
                value={copy.sessions_body}
                rows={4}
                maxLength={3000}
                onChange={(e) => setCopy({ ...copy, sessions_body: e.target.value })}
              />
              <Field label="Button" value={copy.sessions_button} maxLength={40} onChange={(e) => setCopy({ ...copy, sessions_button: e.target.value })} />
              <div className="mb-4 flex flex-wrap gap-2">
                <button type="button" className="btn ghost" disabled={busy || !dirty} onClick={() => run(save, 'Saved.')}>
                  Save wording
                </button>
                <button
                  type="button"
                  className="btn ghost"
                  disabled={busy}
                  onClick={() =>
                    token &&
                    run(async () => {
                      await save();
                      setPreview(await seasonAdmin.previewSessions(token, SLUG, chosenSlots.map((x) => x.id)));
                    })
                  }
                >
                  Preview
                </button>
              </div>
              {preview && (
                <div className="mb-4">
                  <p className="mb-2 text-sm text-fg-2">
                    <strong>Subject:</strong> {preview.subject}
                  </p>
                  <iframe title="Session invite preview" srcDoc={preview.html} sandbox="" className="h-[460px] w-full rounded-lg border border-line bg-white" />
                </div>
              )}
              <form
                className="flex flex-wrap items-end gap-2"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (!token) return;
                  void run(async () => {
                    await save();
                    await seasonAdmin.testSessions(token, SLUG, chosenSlots.map((x) => x.id), testTo.trim());
                  }, `Test sent to ${testTo.trim()}. It can take a minute.`);
                }}
              >
                <div className="min-w-0 flex-1">
                  <Field label="Send a test to" type="email" value={testTo} onChange={(e) => setTestTo(e.target.value)} required />
                </div>
                <button type="submit" className="btn gold mb-5" disabled={busy || !testTo.trim()}>
                  Send test
                </button>
              </form>
            </div>
          </details>
          {note && note.text && <Notice tone={note.tone}>{note.text}</Notice>}
          <button
            type="button"
            className="btn primary w-full sm:w-auto"
            disabled={busy || chosen.length === 0 || chosenSlots.length === 0 || season.status !== 'active'}
            onClick={send}
          >
            {chosenSlots.length === 0 ? 'Tick a session first' : chosen.length === 0 ? 'Tick someone to invite' : `Invite ${people(chosen.length)} to ${sessionsN}`}
          </button>
        </>
      )}
    </Panel>
  );
}

function personStatus(m: SeasonPerson): string {
  if (m.unsubscribed_at) return 'unsubscribed';
  if (m.sessions) return `${m.sessions} session${m.sessions > 1 ? 's' : ''} booked`;
  if (m.invited_slots.length) return `invited to ${m.invited_slots.length} session${m.invited_slots.length > 1 ? 's' : ''}`;
  if (m.first_signin_at) return 'signed in';
  if (m.interested_at) return 'said yes';
  if (m.invite_sent_at) return 'emailed';
  return 'not emailed yet';
}

function People({ season, version, onChanged }: { season: AdminSeason; version: number; onChanged: () => void }) {
  const { data, reload, token } = useAdmin((t) => seasonAdmin.people(t, SLUG), [version]);
  const { busy, note, run } = useAction();
  const [q, setQ] = useState('');
  const rows = (data ?? []).filter((m) => `${m.email} ${m.name ?? ''} ${m.discord_name ?? ''}`.toLowerCase().includes(q.toLowerCase()));
  return (
    <Panel className="mb-6">
      <h2 className="mb-4 font-display text-lg uppercase tracking-wide">People ({data?.length ?? 0})</h2>
      {note && note.text && <Notice tone={note.tone}>{note.text}</Notice>}
      <input className="field-input mb-4" placeholder="Search" aria-label="Search people" value={q} onChange={(e) => setQ(e.target.value)} />
      {data === null ? (
        <Spinner />
      ) : rows.length === 0 ? (
        <p className="text-sm text-fg-3">Nobody yet.</p>
      ) : (
        <ul className="divide-y divide-line rounded-lg border border-line bg-paper">
          {rows.map((m) => (
            <li key={m.id} className="flex flex-wrap items-start justify-between gap-2 px-3 py-2 text-sm">
              <span className="min-w-0">
                <strong className="break-all">{m.email}</strong>
                {m.name && <span className="text-fg-3"> · {m.name}</span>}
                <span className="block text-fg-2">
                  {personStatus(m)}
                  {m.nda_agreed_at ? ` · NDA agreed ${new Date(m.nda_agreed_at).toLocaleDateString()}` : m.first_signin_at ? ' · NDA not agreed' : ''}
                  {m.platforms.length ? ` · ${m.platforms.join(', ')}` : ''}
                  {m.discord_name ? ` · Discord ${m.discord_name}` : ''}
                  {m.build_sent_at ? ' · build emailed' : ''}
                </span>
              </span>
              <span className="flex flex-wrap gap-x-4 gap-y-1">
                {/* Just this person (A94): a trial run with one tester, or a fresh link for someone who lost theirs. */}
                {!m.unsubscribed_at && season.status === 'active' && (
                  <button
                    type="button"
                    className="underline"
                    disabled={busy}
                    onClick={() => {
                      const again = !!(m.invite_sent_at || m.signin_sent_at);
                      const ask = again
                        ? `Send the playtest email to ${m.email} again, with a fresh sign-in link? Nobody else gets it.`
                        : `Send the playtest email to ${m.email} only? Nobody else gets it.`;
                      if (!token || !window.confirm(ask)) return;
                      void run(async () => {
                        await seasonAdmin.sendOne(token, SLUG, m.id, 'invite');
                        reload();
                        onChanged();
                      }, `Sending the playtest email to ${m.email}. It can take a minute.`);
                    }}
                  >
                    {m.invite_sent_at || m.signin_sent_at ? 'Send it again' : 'Send playtest email'}
                  </button>
                )}
                <button
                  type="button"
                  className="text-red-text underline"
                  disabled={busy}
                  onClick={() => {
                    if (!token || !window.confirm(`Take ${m.email} off the list? Their bookings are cancelled too.`)) return;
                    void run(async () => {
                      await seasonAdmin.removePerson(token, SLUG, m.id);
                      reload();
                      onChanged();
                    }, `Removed ${m.email}.`);
                  }}
                >
                  Remove
                </button>
              </span>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}

export default function Season() {
  const { data: season, error, reload } = useAdmin((t) => seasonAdmin.season(t, SLUG));
  const [version, setVersion] = useState(0);
  const changed = () => {
    reload();
    setVersion((v) => v + 1);
  };

  if (error) return <Notice tone="error">{error}</Notice>;
  if (season === null) return <Spinner />;
  const s = season.stats;

  return (
    <div className="max-w-2xl">
      <h1 className="mb-1 font-display text-2xl uppercase tracking-wide">{season.name}</h1>
      <p className="mb-4 text-sm text-fg-2">
        {season.dates}
        {season.status !== 'active' && ' · closed'}
      </p>
      {season.email.disabled > 0 && (
        <Notice tone="error">
          Email isn't switched on for the server yet, so {people(season.email.disabled)} weren't emailed. Nothing to do
          here: it comes from the key the accounts server already has, on the next deploy.
        </Notice>
      )}
      {season.email.failed > 0 && <Notice tone="error">{people(season.email.failed)} couldn't be emailed after five tries.</Notice>}
      <div className="mb-2 grid grid-cols-2 gap-2 sm:grid-cols-3">
        <Stat n={s.people} label="On the list" />
        <Stat n={s.invited} label="Emailed" />
        <Stat n={s.signed_in} label="Signed in" />
        <Stat n={s.nda_agreed} label="Agreed to NDA" />
        <Stat n={s.with_session} label="Booked a session" />
        <Stat n={s.builds_sent} label="Got the build email" />
        <Stat n={s.unsubscribed} label="Unsubscribed" />
      </div>
      <p className="mb-6 text-sm text-fg-3">
        {season.email.pending ? `${season.email.pending} emails waiting to go out · ` : ''}
        {season.email.bulk_sent_last_day} of {season.bulk_daily_limit} group emails sent in the last 24 hours
      </p>
      <AddPeople onChanged={changed} />
      {EMAILS.map((e) => (
        <EmailEditor key={e.kind} season={season} kind={e.kind} title={e.title} what={e.what} due={e.due(season)} onChanged={changed} />
      ))}
      <Times version={version} onChanged={changed} />
      <InviteToSessions season={season} version={version} onChanged={changed} />
      <BuildsEditor season={season} onChanged={changed} />
      <Testflight season={season} version={version} onChanged={changed} />
      <NdaEditor season={season} onChanged={changed} />
      <SeasonSettings season={season} onChanged={changed} />
      <People season={season} version={version} onChanged={changed} />
    </div>
  );
}
