import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Field, Notice, Panel, Spinner, TextArea } from '../../components/ui';
import { admin, shortDate, type AdminGroup, type GroupCopy, type GroupEmailKind, type GroupMember } from '../../lib/adminApi';
import { useAuth } from '../../lib/auth';
import { useAction, useAdmin } from './useAdmin';

// Playtest emails (Card Clash season, DESIGN §17): paste the list, edit the two
// one-button emails, preview, send a test, then send. Sending is always Tyler's press.

const EMAILS: { kind: GroupEmailKind; title: string; what: string; due: (g: AdminGroup) => number }[] = [
  {
    kind: 'invite',
    title: 'Invite email',
    what: 'One button. Tapping it puts them on the list: no account, no password.',
    due: (g) => g.invite_due,
  },
  {
    kind: 'signin',
    title: 'Sign-in email',
    what: "Goes to everyone who said yes. Its button signs them in (making the account behind the scenes) and opens the session page. Anyone who says yes after you send it gets it automatically.",
    due: (g) => g.signin_due,
  },
];

function Stat({ n, label }: { n: number; label: string }) {
  return (
    <div className="rounded-lg border border-line bg-field px-3 py-2">
      <p className="font-mono text-xl text-fg">{n}</p>
      <p className="text-xs uppercase tracking-widest text-fg-3">{label}</p>
    </div>
  );
}

function EmailEditor({ group, kind, title, what, due, onChanged }: {
  group: AdminGroup;
  kind: GroupEmailKind;
  title: string;
  what: string;
  due: number;
  onChanged: () => void;
}) {
  const { token } = useAuth();
  const { busy, note, run } = useAction();
  const key = (f: string) => `${kind}_${f}` as keyof GroupCopy;
  const [copy, setCopy] = useState({
    subject: group[key('subject')],
    heading: group[key('heading')],
    body: group[key('body')],
    button: group[key('button')],
  });
  const [preview, setPreview] = useState<{ subject: string; html: string } | null>(null);
  const dirty =
    copy.subject !== group[key('subject')] ||
    copy.heading !== group[key('heading')] ||
    copy.body !== group[key('body')] ||
    copy.button !== group[key('button')];

  async function save() {
    if (!token) return;
    await admin.editGroup(token, group.id, {
      [key('subject')]: copy.subject,
      [key('heading')]: copy.heading,
      [key('body')]: copy.body,
      [key('button')]: copy.button,
    } as Partial<AdminGroup>);
    onChanged();
  }

  async function showPreview() {
    if (!token) return;
    if (dirty) await save();
    setPreview(await admin.previewGroupEmail(token, group.id, kind));
  }

  return (
    <Panel className="mb-6">
      <h2 className="mb-1 font-display text-lg uppercase tracking-wide">{title}</h2>
      <p className="mb-4 text-sm text-fg-2">{what}</p>
      {note && note.text && <Notice tone={note.tone}>{note.text}</Notice>}
      <Field label="Subject" value={copy.subject} maxLength={150} onChange={(e) => setCopy({ ...copy, subject: e.target.value })} />
      <Field label="Heading" value={copy.heading} maxLength={120} onChange={(e) => setCopy({ ...copy, heading: e.target.value })} />
      <TextArea
        label="Message (a blank line starts a new paragraph; “Hi Name,” is added for you)"
        value={copy.body}
        rows={6}
        maxLength={4000}
        onChange={(e) => setCopy({ ...copy, body: e.target.value })}
      />
      <Field label="Button" value={copy.button} maxLength={40} onChange={(e) => setCopy({ ...copy, button: e.target.value })} />
      <div className="mb-4 flex flex-wrap gap-2">
        <button type="button" className="btn ghost" disabled={busy || !dirty} onClick={() => run(save, 'Saved.')}>
          Save wording
        </button>
        <button type="button" className="btn ghost" disabled={busy} onClick={() => run(showPreview)}>
          Preview
        </button>
        <button
          type="button"
          className="btn gold"
          disabled={busy}
          onClick={() =>
            token &&
            run(async () => {
              if (dirty) await save();
              const r = await admin.testGroupEmail(token, group.id, kind);
              return r;
            }, 'Test sent to your own email. It can take a minute.')
          }
        >
          Send me a test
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
      <div className="border-t border-line pt-4">
        <button
          type="button"
          className="btn primary w-full sm:w-auto"
          disabled={busy || due === 0 || group.status !== 'active'}
          onClick={() => {
            if (!token) return;
            const who = due === 1 ? '1 person' : `${due} people`;
            if (!window.confirm(`Send the ${title.toLowerCase()} to ${who}? This can't be undone.`)) return;
            run(async () => {
              if (dirty) await save();
              await admin.sendGroupEmail(token, group.id, kind, due);
              onChanged();
            }, `Sending to ${who}. A big list goes out over a few days, under the daily limit in Settings.`);
          }}
        >
          {due === 0 ? 'Nobody is due this email' : `Send to ${due === 1 ? '1 person' : `${due} people`}`}
        </button>
        {kind === 'signin' && group.signin_launched_at && (
          <p className="mt-2 text-sm text-fg-3">First sent {shortDate(group.signin_launched_at)}. Late yeses get it automatically.</p>
        )}
      </div>
    </Panel>
  );
}

function AddPeople({ group, onChanged }: { group: AdminGroup; onChanged: () => void }) {
  const { token } = useAuth();
  const { busy, note, setNote, run } = useAction();
  const [text, setText] = useState('');
  const [yes, setYes] = useState(false);
  return (
    <Panel className="mb-6">
      <h2 className="mb-1 font-display text-lg uppercase tracking-wide">Add people</h2>
      <p className="mb-4 text-sm text-fg-2">
        Paste one person per line: <code>sam@example.com</code>, <code>Sam Lee &lt;sam@example.com&gt;</code>, or two
        columns copied from a spreadsheet. Duplicates are skipped, and nobody is emailed until you press Send.
      </p>
      {note && note.text && <Notice tone={note.tone}>{note.text}</Notice>}
      <TextArea label="Email addresses" value={text} rows={6} onChange={(e) => setText(e.target.value)} />
      <label className="mb-4 flex items-start gap-3 text-sm">
        <input type="checkbox" className="mt-0.5 h-5 w-5 accent-[var(--red)]" checked={yes} onChange={(e) => setYes(e.target.checked)} />
        <span>These people already said yes (they skip the invite email and go straight to the sign-in email)</span>
      </label>
      <button
        type="button"
        className="btn gold"
        disabled={busy || !text.trim()}
        onClick={async () => {
          if (!token) return;
          let msg = '';
          const ok = await run(async () => {
            const r = await admin.addGroupMembers(token, group.id, text, yes);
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

function SeasonPage({ group, onChanged }: { group: AdminGroup; onChanged: () => void }) {
  const { token } = useAuth();
  const { busy, note, run } = useAction();
  const [dates, setDates] = useState(group.dates);
  const [intro, setIntro] = useState(group.intro);
  const [required, setRequired] = useState(group.require_onboarding);
  const [open, setOpen] = useState(group.status === 'active');
  return (
    <Panel className="mb-6">
      <h2 className="mb-1 font-display text-lg uppercase tracking-wide">Season page</h2>
      <p className="mb-4 text-sm text-fg-2">
        Where the sign-in button lands: <Link to={`/playtest/${group.slug}`}>gametronyx.com/playtest/{group.slug}</Link>. Add
        welcome times and sessions in <Link to="/admin/slots">Sessions</Link> (tick “Discord welcome” for the 15-minute ones).
      </p>
      {note && note.text && <Notice tone={note.tone}>{note.text}</Notice>}
      <Field label="Dates" value={dates} maxLength={80} onChange={(e) => setDates(e.target.value)} />
      <TextArea
        label="Intro (how to get the game, what to expect)"
        value={intro}
        rows={5}
        maxLength={4000}
        onChange={(e) => setIntro(e.target.value)}
      />
      <label className="mb-3 flex items-center gap-3 text-sm">
        <input type="checkbox" className="h-5 w-5 accent-[var(--red)]" checked={required} onChange={(e) => setRequired(e.target.checked)} />
        Players must book a Discord welcome before other sessions
      </label>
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
            await admin.editGroup(token, group.id, {
              dates,
              intro,
              require_onboarding: required,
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

function memberStatus(m: GroupMember): string {
  if (m.unsubscribed_at) return 'unsubscribed';
  if (m.welcome_at) return `welcome ${shortDate(m.welcome_at)}${m.sessions ? ` · ${m.sessions} session${m.sessions > 1 ? 's' : ''}` : ''}`;
  if (m.first_signin_at) return 'signed in';
  if (m.signin_sent_at) return 'sign-in email sent';
  if (m.interested_at) return 'said yes';
  if (m.invite_sent_at) return 'invited';
  return 'not emailed yet';
}

function People({ group, version, onChanged }: { group: AdminGroup; version: number; onChanged: () => void }) {
  const { data, reload, token } = useAdmin((t) => admin.groupMembers(t, group.id), [group.id, version]);
  const { busy, note, run } = useAction();
  const [q, setQ] = useState('');
  const rows = (data ?? []).filter((m) =>
    `${m.email} ${m.name ?? ''} ${m.username ?? ''} ${m.discord_name ?? ''}`.toLowerCase().includes(q.toLowerCase()),
  );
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
                {(m.name || m.username) && <span className="text-fg-3"> · {m.username ?? m.name}</span>}
                <span className="block text-fg-2">
                  {memberStatus(m)}
                  {m.platforms.length ? ` · ${m.platforms.join(', ')}` : ''}
                  {m.discord_name ? ` · Discord ${m.discord_name}` : ''}
                </span>
              </span>
              <button
                type="button"
                className="text-red-text underline"
                disabled={busy}
                onClick={() => {
                  if (!token || !window.confirm(`Take ${m.email} off the list? Their account and sessions stay.`)) return;
                  run(async () => {
                    await admin.removeGroupMember(token, group.id, m.id);
                    reload();
                    onChanged();
                  }, `Removed ${m.email}.`);
                }}
              >
                Remove
              </button>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}

export default function Groups() {
  const { data, error, reload } = useAdmin((t) => admin.groups(t));
  const [version, setVersion] = useState(0);
  const [id, setId] = useState<number | null>(null);
  useEffect(() => {
    if (data?.length && id === null) setId(data[0].id);
  }, [data, id]);
  const group = data?.find((g) => g.id === id) ?? null;
  const changed = () => {
    reload();
    setVersion((v) => v + 1);
  };

  if (error) return <Notice tone="error">{error}</Notice>;
  if (data === null) return <Spinner />;
  if (!group) return <Notice>No playtest email groups yet.</Notice>;

  return (
    <div className="max-w-2xl">
      {data.length > 1 && (
        <select className="field-input mb-5" aria-label="Group" value={group.id} onChange={(e) => setId(Number(e.target.value))}>
          {data.map((g) => (
            <option key={g.id} value={g.id}>
              {g.name}
            </option>
          ))}
        </select>
      )}
      <h1 className="mb-1 font-display text-2xl uppercase tracking-wide">{group.name}</h1>
      <p className="mb-4 text-sm text-fg-2">
        {group.dates}
        {group.status !== 'active' && ' · closed'}
      </p>
      <div className="mb-6 grid grid-cols-2 gap-2 sm:grid-cols-3">
        <Stat n={group.members} label="On the list" />
        <Stat n={group.invited} label="Invited" />
        <Stat n={group.interested} label="Said yes" />
        <Stat n={group.signed_in} label="Signed in" />
        <Stat n={group.with_welcome} label="Booked welcome" />
        <Stat n={group.unsubscribed} label="Unsubscribed" />
      </div>
      <AddPeople key={`add-${group.id}`} group={group} onChanged={changed} />
      {EMAILS.map((e) => (
        <EmailEditor key={`${e.kind}-${group.id}`} group={group} kind={e.kind} title={e.title} what={e.what} due={e.due(group)} onChanged={changed} />
      ))}
      <SeasonPage key={`season-${group.id}`} group={group} onChanged={changed} />
      <People group={group} version={version} onChanged={reload} />
    </div>
  );
}
