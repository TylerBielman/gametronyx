import { useState, type FormEvent } from 'react';
import { Field, Notice, Panel, Spinner } from '../../components/ui';
import { PROTO_BASE, protoAdmin, type Proto } from '../../lib/protoApi';
import { useAction, useAdmin } from './useAdmin';

const host = PROTO_BASE.replace(/^https?:\/\//, '');
const when = (iso: string | null) =>
  iso ? new Date(iso).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '—';
const mb = (bytes: number) => `${(bytes / 1024 / 1024).toFixed(1)} MB`;

/** Admin → Prototypes (DESIGN §18): the one password for proto.gametronyx.com, and the prototypes uploaded there. */
export default function Prototypes() {
  const { data, error, reload, token } = useAdmin((t) => protoAdmin.get(t));
  const { busy, note, run } = useAction();
  const [password, setPassword] = useState('');

  if (error)
    return (
      <Notice tone="error">
        {host} isn't answering: {error} If it's new, its DNS record may not be in yet (Launch checklist, Part J).
      </Notice>
    );
  if (!data) return <Spinner />;

  function savePassword(e: FormEvent) {
    e.preventDefault();
    if (!token) return;
    const replacing = data?.password_set;
    if (replacing && !window.confirm('Change the password? Everyone who is signed in will have to enter the new one.')) return;
    run(() => protoAdmin.setPassword(token, password.trim()), 'Password saved. Send it with the link.').then((ok) => {
      if (ok) {
        reload();
      }
    });
  }

  const act = (fn: (t: string) => Promise<unknown>, done: string) => token && run(() => fn(token), done).then((ok) => ok && reload());

  return (
    <div className="max-w-2xl">
      {note && <Notice tone={note.tone}>{note.text}</Notice>}

      <Panel className="mb-6">
        <h2 className="mb-2 font-display text-lg uppercase tracking-wide">Password</h2>
        <p className="mb-4 text-sm text-fg-2">
          One password opens every prototype on{' '}
          <a href={PROTO_BASE} target="_blank" rel="noreferrer">
            {host}
          </a>
          . You use it too. {data.password_set ? `Set ${when(data.password_set_at)}.` : 'Not set yet, so nobody can get in.'}
        </p>
        <form onSubmit={savePassword}>
          <Field
            label={data.password_set ? 'New password' : 'Password'}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            minLength={8}
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            hint="At least 8 characters. It's shown as you type, so you can copy it into your message. Changing it signs everyone out."
          />
          <button type="submit" className="btn primary" disabled={busy || password.trim().length < 8}>
            Save password
          </button>
        </form>
        <p className="mt-5 text-sm text-fg-2">
          Signed in now: {data.sessions} {data.sessions === 1 ? 'browser' : 'browsers'}.{' '}
          {data.sessions > 0 && (
            <button
              type="button"
              className="underline"
              disabled={busy}
              onClick={() =>
                window.confirm('Sign everyone out? They will need the password again.') &&
                act((t) => protoAdmin.signOutEveryone(t), 'Everyone is signed out.')
              }
            >
              Sign everyone out
            </button>
          )}
        </p>
      </Panel>

      <h2 className="mb-3 font-display text-lg uppercase tracking-wide">Prototypes</h2>
      {data.protos.length === 0 && (
        <Panel className="mb-6">
          <p className="text-sm text-fg-2">
            None yet. A prototype appears here the first time its game repo uploads a build (docs/PROTOTYPES.md in the gametronyx repo).
          </p>
        </Panel>
      )}
      {data.protos.map((p) => (
        <ProtoCard key={p.slug} p={p} rooms={data.rooms.filter((r) => r.key.startsWith(`${p.slug}/`))} busy={busy} act={act} />
      ))}
    </div>
  );
}

function ProtoCard({
  p,
  rooms,
  busy,
  act,
}: {
  p: Proto;
  rooms: { key: string; players: { seat: number; name: string; connected: boolean }[] }[];
  busy: boolean;
  act: (fn: (t: string) => Promise<unknown>, done: string) => unknown;
}) {
  const url = `${PROTO_BASE}/${p.slug}/`;
  const latest = p.versions[0];
  return (
    <Panel className="mb-4">
      <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="font-display text-base uppercase tracking-wide">{p.title}</h3>
        {p.hidden && <span className="text-xs font-bold uppercase tracking-widest text-red-text">Hidden</span>}
      </div>
      <p className="mb-1 break-all text-sm">
        <a href={url} target="_blank" rel="noreferrer">
          {url.replace(/^https?:\/\//, '')}
        </a>
      </p>
      <p className="mb-3 text-sm text-fg-3">
        Build {p.version} · {when(p.updated_at)}
        {latest && ` · ${latest.files} files, ${mb(latest.bytes)}`}
        {latest?.sha && ` · ${latest.sha.slice(0, 7)}`} · from {p.repo}
      </p>
      {rooms.length > 0 && (
        <ul className="mb-3 text-sm">
          {rooms.map((r) => (
            <li key={r.key}>
              Playing now in “{r.key.split('/')[1]}”: {r.players.map((pl) => `${pl.name}${pl.connected ? '' : ' (dropped)'}`).join(' vs ')}
            </li>
          ))}
        </ul>
      )}
      <div className="flex flex-wrap gap-3">
        <button
          type="button"
          className="btn"
          disabled={busy}
          onClick={() => act((t) => protoAdmin.setHidden(t, p.slug, !p.hidden), p.hidden ? `${p.title} is back on.` : `${p.title} is hidden.`)}
        >
          {p.hidden ? 'Show' : 'Hide'}
        </button>
        <button
          type="button"
          className="btn"
          disabled={busy}
          onClick={() =>
            window.confirm(`Delete ${p.title} and its builds? Its repo can upload it again.`) &&
            act((t) => protoAdmin.remove(t, p.slug), `${p.title} is deleted.`)
          }
        >
          Delete
        </button>
      </div>
    </Panel>
  );
}
