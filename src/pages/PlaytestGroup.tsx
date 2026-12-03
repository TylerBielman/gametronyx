import { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { Notice, PageHeader, Panel, Spinner } from '../components/ui';
import { api, ApiError, type GroupPage, type Platform, type Slot } from '../lib/api';
import { useAuth } from '../lib/auth';
import { dayLabel, timeRange } from '../lib/time';
import { ConfirmSheet, SeatLine } from './Schedule';

const PLATFORMS: [Platform, string][] = [
  ['iphone', 'iPhone'],
  ['android', 'Android'],
  ['pc', 'PC'],
];

function StepHead({ n, title, done }: { n: number; title: string; done?: boolean }) {
  return (
    <h2 className="mb-3 flex items-center gap-3 font-display text-lg uppercase tracking-wide">
      <span
        aria-hidden="true"
        className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full font-mono text-sm ${done ? 'bg-lcd text-lcd-ink' : 'bg-char text-fg-inverse'}`}
      >
        {done ? '✓' : n}
      </span>
      {title}
    </h2>
  );
}

function SlotList({ slots, locked, onPick, empty }: { slots: Slot[]; locked: boolean; onPick: (s: Slot) => void; empty: string }) {
  if (slots.length === 0) return <p className="text-sm text-fg-3">{empty}</p>;
  return (
    <ul className="space-y-3">
      {slots.map((slot) => {
        const mine = slot.my_signup;
        return (
          <li key={slot.id} className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-line bg-field p-3">
            <div>
              <p className="text-sm font-semibold text-fg">{dayLabel(slot.starts_at)}</p>
              <p className="font-mono text-sm text-fg">{timeRange(slot.starts_at, slot.ends_at)}</p>
              <p className="text-sm text-fg-2">
                <SeatLine slot={slot} />
              </p>
            </div>
            {mine?.status === 'confirmed' ? (
              <span className="btn cash pointer-events-none" aria-label="You're booked">
                Booked ✓
              </span>
            ) : mine?.status === 'waitlisted' ? (
              <span className="btn ghost pointer-events-none">Waitlist #{mine.position}</span>
            ) : (
              <button
                type="button"
                className={`btn ${slot.seats_left > 0 ? 'primary' : 'ghost'}`}
                disabled={locked}
                onClick={() => onPick(slot)}
              >
                {slot.seats_left > 0 ? 'Pick' : 'Waitlist'}
              </button>
            )}
          </li>
        );
      })}
    </ul>
  );
}

function AboutYou({ page, onSaved }: { page: GroupPage; onSaved: (p: GroupPage) => void }) {
  const { token } = useAuth();
  const [platforms, setPlatforms] = useState<Platform[]>(page.platforms);
  const [discord, setDiscord] = useState(page.discord_name ?? '');
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save(next: { platforms?: Platform[]; discord_name?: string | null }) {
    if (!token) return;
    setBusy(true);
    setError(null);
    try {
      onSaved(await api.saveGroupMe(token, page.slug, next));
      setSaved(true);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not save.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div>
      {error && <Notice tone="error">{error}</Notice>}
      <fieldset className="mb-4">
        <legend className="mb-2 block font-display text-xs uppercase tracking-widest text-fg-2">I'll play on</legend>
        <div className="flex flex-wrap gap-2">
          {PLATFORMS.map(([key, label]) => {
            const on = platforms.includes(key);
            return (
              <button
                key={key}
                type="button"
                aria-pressed={on}
                disabled={busy}
                className={`btn ${on ? 'cash' : 'ghost'}`}
                onClick={() => {
                  const next = on ? platforms.filter((p) => p !== key) : [...platforms, key];
                  setPlatforms(next);
                  save({ platforms: next });
                }}
              >
                {on ? '✓ ' : ''}
                {label}
              </button>
            );
          })}
        </div>
      </fieldset>
      <form
        className="flex flex-wrap items-end gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          save({ discord_name: discord.trim() || null });
        }}
      >
        <div className="min-w-0 flex-1">
          <label htmlFor="discord-name" className="mb-2 block font-display text-xs uppercase tracking-widest text-fg-2">
            Discord username (optional)
          </label>
          <input
            id="discord-name"
            className="field-input"
            value={discord}
            maxLength={40}
            autoCapitalize="none"
            spellCheck={false}
            onChange={(e) => {
              setDiscord(e.target.value);
              setSaved(false);
            }}
          />
        </div>
        <button type="submit" className="btn ghost" disabled={busy}>
          Save
        </button>
      </form>
      {saved && !busy && <p role="status" className="mt-2 text-sm text-ok">Saved.</p>}
    </div>
  );
}

/** /playtest/:slug — one playtest season (Card Clash): the required Discord
 *  welcome first, then play sessions, then the Discord invite (DESIGN §17). */
export default function PlaytestGroup() {
  const { slug = '' } = useParams();
  const { token } = useAuth();
  const [page, setPage] = useState<GroupPage | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [picked, setPicked] = useState<Slot | null>(null);
  const [done, setDone] = useState<string | null>(null);

  const load = useCallback(() => {
    if (!token) return;
    api
      .group(token, slug)
      .then((p) => {
        setPage(p);
        setError(null);
      })
      .catch((err) => setError(err instanceof ApiError ? err.message : 'Could not load this playtest.'));
  }, [token, slug]);
  useEffect(load, [load]);

  if (error && !page) {
    return (
      <>
        <PageHeader kicker="Playtest" title="Not found" />
        <Notice tone="error">{error}</Notice>
        <Link to="/schedule">See other playtests</Link>
      </>
    );
  }
  if (!page) return <Spinner label="Loading the playtest" />;

  const locked = page.require_onboarding && !page.has_onboarding;
  const booked = page.sessions.filter((s) => s.my_signup).length;
  let step = 0;

  return (
    <div className="mx-auto max-w-2xl">
      <PageHeader kicker={page.dates ? `Playtest season · ${page.dates}` : 'Playtest season'} title={page.game_name}>
        {page.game_pitch}
      </PageHeader>
      {page.art_url && (
        <img src={page.art_url} alt="" className="mb-6 aspect-video w-full rounded-lg border border-line object-cover" />
      )}
      {(page.intro || page.game_description) && (
        <Panel className="mb-6">
          <p className="whitespace-pre-line text-fg-2">{page.intro || page.game_description}</p>
        </Panel>
      )}
      {done && <Notice tone="success">{done}</Notice>}
      {error && <Notice tone="error">{error}</Notice>}
      <p className="mb-6 text-sm text-fg-3">
        Times are in your time zone. You can change or cancel any time in <Link to="/me">My sessions</Link>.
      </p>

      {page.require_onboarding && (
        <Panel className="mb-6">
          <StepHead n={++step} title="Pick your Discord welcome" done={page.has_onboarding} />
          <p className="mb-4 text-sm text-fg-2">
            A required 15 minutes on Discord: Tyler gets everyone set up and answers questions. Picking another time moves
            your booking.
          </p>
          <SlotList
            slots={page.onboarding_slots}
            locked={false}
            onPick={setPicked}
            empty="Welcome times are coming soon. Check back shortly."
          />
        </Panel>
      )}

      {page.discord_invite_url && (
        <Panel className="mb-6">
          <StepHead n={++step} title="Join the Discord" />
          <p className="mb-4 text-sm text-fg-2">The welcome and every session happen there. Join now so you're ready.</p>
          <a href={page.discord_invite_url} target="_blank" rel="noreferrer" className="btn primary w-full no-underline sm:w-auto">
            Join the Discord ↗
          </a>
        </Panel>
      )}

      <Panel className="mb-6">
        <StepHead n={++step} title="How you'll play" done={page.platforms.length > 0} />
        <AboutYou page={page} onSaved={setPage} />
      </Panel>

      <Panel className="mb-6">
        <StepHead n={++step} title="Pick play sessions" done={booked > 0} />
        {locked ? (
          <p className="mb-4 text-sm font-semibold text-red-text">Pick a welcome time first, then choose your sessions.</p>
        ) : (
          <p className="mb-4 text-sm text-fg-2">Choose as many as suit you.</p>
        )}
        <SlotList slots={page.sessions} locked={locked} onPick={setPicked} empty="Sessions are coming soon. Check back shortly." />
      </Panel>

      {picked && (
        <ConfirmSheet
          slot={picked}
          onClose={() => setPicked(null)}
          onDone={(msg) => {
            setPicked(null);
            setDone(msg);
            load();
            window.scrollTo(0, 0);
          }}
        />
      )}
    </div>
  );
}
