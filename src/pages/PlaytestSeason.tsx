import { useCallback, useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import EmailLinkForm from '../components/EmailLinkForm';
import Modal from '../components/Modal';
import NdaText from '../components/NdaText';
import { Notice, PageHeader, Panel, Spinner } from '../components/ui';
import { ApiError } from '../lib/api';
import {
  loadSession,
  playtestApi,
  saveSession,
  type BuildSection,
  type Platform,
  type SeasonPage,
  type SeasonSlot,
} from '../lib/playtestApi';
import { dayLabel, lengthLabel, localZoneLabel, timeRange, whenLabel } from '../lib/time';
import { SeatLine } from './Schedule';

const PLATFORMS: [Platform, string][] = [
  ['iphone', 'iPhone'],
  ['android', 'Android'],
  ['pc', 'PC'],
];

const slotTitle = (page: SeasonPage, slot: SeasonSlot) =>
  slot.kind === 'welcome' ? `${page.game_name}: ${slot.duration_min}-min Discord welcome` : `${page.game_name} playtest`;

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

function SlotList({
  slots,
  locked,
  onPick,
  onCancel,
  empty,
}: {
  slots: SeasonSlot[];
  locked: boolean;
  onPick: (s: SeasonSlot) => void;
  onCancel: (s: SeasonSlot) => void;
  empty: string;
}) {
  if (slots.length === 0) return <p className="text-sm text-fg-3">{empty}</p>;
  return (
    <ul className="space-y-3">
      {slots.map((slot) => {
        const mine = slot.my_signup;
        return (
          <li key={slot.id} className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-line bg-field p-3">
            <div>
              {slot.invited && !mine && <p className="text-xs font-semibold uppercase tracking-widest text-red-text">You're invited</p>}
              <p className="text-sm font-semibold text-fg">{dayLabel(slot.starts_at)}</p>
              <p className="font-mono text-sm text-fg">{timeRange(slot.starts_at, slot.ends_at)}</p>
              <p className="text-sm text-fg-2">
                <SeatLine slot={slot} />
              </p>
            </div>
            {mine ? (
              <div className="flex items-center gap-2">
                <span className={`btn ${mine.status === 'confirmed' ? 'cash' : 'ghost'} pointer-events-none`}>
                  {mine.status === 'confirmed' ? 'Booked ✓' : `Waitlist #${mine.position}`}
                </span>
                <button type="button" className="btn ghost" onClick={() => onCancel(slot)} aria-label={`Cancel ${dayLabel(slot.starts_at)}`}>
                  Cancel
                </button>
              </div>
            ) : Date.parse(slot.starts_at) <= Date.now() ? (
              // Still listed until it ends, for anyone running late, but too late to book.
              <span className="text-sm font-semibold text-fg-3">Under way</span>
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

function AboutYou({ page, session, onSaved }: { page: SeasonPage; session: string; onSaved: (p: SeasonPage) => void }) {
  const [platforms, setPlatforms] = useState<Platform[]>(page.me.platforms);
  const [discord, setDiscord] = useState(page.me.discord_name ?? '');
  const [tfTo, setTfTo] = useState(page.me.testflight_to ?? '');
  const savedTo = page.me.testflight_to ?? '';
  // Nothing saved yet, or the box no longer matches what is (including emptied).
  const tfUnsaved = !savedTo || tfTo.trim() !== savedTo;
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save(next: { platforms?: Platform[]; discord_name?: string | null; reminders?: boolean; testflight_to?: string }) {
    setBusy(true);
    setError(null);
    try {
      const saved = await playtestApi.saveMe(session, next);
      onSaved(saved);
      if (saved.me.testflight_to) setTfTo(saved.me.testflight_to);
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
          {PLATFORMS.filter(([key]) => !page.platforms || page.platforms.includes(key)).map(([key, label]) => {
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
                  void save({ platforms: next });
                }}
              >
                {on ? '✓ ' : ''}
                {label}
              </button>
            );
          })}
        </div>
      </fieldset>
      {platforms.includes('iphone') && (
        <form
          className="mb-4 rounded-lg border border-line bg-field p-3"
          onSubmit={(e) => {
            e.preventDefault();
            void save({ testflight_to: tfTo.trim() });
          }}
        >
          <label htmlFor="testflight-to" className="mb-2 block font-display text-xs uppercase tracking-widest text-fg-2">
            Your Apple ID email (for TestFlight)
          </label>
          <p className="mb-2 text-sm text-fg-2">
            The iPhone version comes through Apple's TestFlight app. Enter the email of the Apple ID on your iPhone: we add it
            as a tester and Apple emails you an invite there, usually within a day.
          </p>
          <div className="flex flex-wrap items-end gap-2">
            <input
              id="testflight-to"
              type="email"
              className="field-input min-w-0 flex-1"
              value={tfTo}
              maxLength={254}
              autoCapitalize="none"
              autoComplete="email"
              placeholder="you@icloud.com"
              spellCheck={false}
              onChange={(e) => {
                setTfTo(e.target.value);
                setSaved(false);
              }}
              required
            />
            <button type="submit" className="btn ghost" disabled={busy || tfTo.trim() === savedTo}>
              Save
            </button>
          </div>
          {tfUnsaved && (
            <p className="mt-2 text-sm font-semibold text-red-text">
              {savedTo
                ? `Not saved yet. Until you save a new address, your invite goes to ${savedTo}.`
                : "Not saved yet. We can't add you to TestFlight until you save it."}
            </p>
          )}
          {page.me.testflight_listed && !tfUnsaved && (
            <p className="mt-2 text-sm text-ok">Sent to the team. Watch for an email from TestFlight.</p>
          )}
        </form>
      )}
      <form
        className="flex flex-wrap items-end gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          void save({ discord_name: discord.trim() || null });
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
      <label className="mt-5 flex cursor-pointer items-start gap-3">
        <input
          type="checkbox"
          className="mt-1 h-5 w-5 accent-[var(--red)]"
          checked={page.me.reminders}
          disabled={busy}
          onChange={(e) => void save({ reminders: e.target.checked })}
        />
        <span>Email me a reminder 10 minutes before each session</span>
      </label>
      {saved && !busy && (
        <p role="status" className="mt-2 text-sm text-ok">
          Saved.
        </p>
      )}
    </div>
  );
}

function BuildCard({ section }: { section: BuildSection }) {
  return (
    <div className="rounded-lg border border-line bg-field p-4">
      <h3 className="mb-3 font-display text-base uppercase tracking-wide">{section.title}</h3>
      {section.button && (
        <a href={section.button.url} target="_blank" rel="noreferrer" className="btn primary mb-3 w-full no-underline sm:w-auto">
          {section.button.label} ↗
        </a>
      )}
      {section.body
        .split(/\n\s*\n/)
        .filter((p) => p.trim())
        .map((p, i) => (
          <p key={i} className="mb-2 whitespace-pre-line text-sm text-fg-2">
            {p.trim()}
          </p>
        ))}
      {section.extra && <p className="text-sm font-semibold text-fg">{section.extra}</p>}
    </div>
  );
}

function ConfirmSheet({
  page,
  slot,
  session,
  onClose,
  onDone,
}: {
  page: SeasonPage;
  slot: SeasonSlot;
  session: string;
  onClose: () => void;
  onDone: (message: string, page: SeasonPage) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const moving = slot.kind === 'welcome' && page.has_welcome;

  async function confirm() {
    setBusy(true);
    setError(null);
    try {
      const r = await playtestApi.book(session, slot.id);
      onDone(r.message, r.page);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not book that. Try again.');
      setBusy(false);
    }
  }

  return (
    <Modal title={slot.seats_left > 0 ? (moving ? 'Move your welcome here?' : 'Grab this seat?') : 'Join the waitlist?'} onClose={onClose}>
      {error && <Notice tone="error">{error}</Notice>}
      <dl className="mb-5 space-y-1 text-fg-2">
        <div>
          <dt className="sr-only">What</dt>
          <dd className="font-display text-lg uppercase text-fg">{slotTitle(page, slot)}</dd>
        </div>
        <div>
          <dt className="sr-only">When</dt>
          <dd>{whenLabel(slot.starts_at, slot.ends_at)}</dd>
        </div>
        <div>
          <dt className="sr-only">Length</dt>
          <dd>{lengthLabel(slot.duration_min)} on Discord</dd>
        </div>
      </dl>
      <p className="mb-6 text-sm text-fg-3">
        {page.me.summary_pending
          ? "Pick all the times you'd like. A few minutes after your last pick, we'll email them to you together, with calendar links"
          : "We'll email you the details"}
        {page.me.reminders ? ', and a reminder with the Discord link 10 minutes before each one' : ''}.
      </p>
      <div className="flex flex-wrap gap-3">
        <button type="button" className="btn primary flex-1" onClick={confirm} disabled={busy}>
          {busy ? 'Saving…' : slot.seats_left > 0 ? 'Confirm' : 'Join waitlist'}
        </button>
        <button type="button" className="btn ghost" onClick={onClose}>
          Back
        </button>
      </div>
    </Modal>
  );
}

/** The first thing a signed-in playtester sees: the whole NDA on the page, and one button right under it. */
function NdaStep({ page, session, onAgreed, onStale }: { page: SeasonPage; session: string; onAgreed: (p: SeasonPage) => void; onStale: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const nda = page.nda!;

  async function agree() {
    setBusy(true);
    setError(null);
    try {
      onAgreed(await playtestApi.agreeNda(session, nda.version));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not save that. Try again.');
      setBusy(false);
      // Reworded while they were reading (409), or signed out (401): fetch the page again.
      if (err instanceof ApiError && (err.status === 409 || err.status === 401)) onStale();
    }
  }

  return (
    <Panel className="mb-6">
      <h2 className="mb-1 font-display text-lg uppercase tracking-wide">First, a quick NDA</h2>
      <p className="mb-4 text-sm text-fg-3">A one-minute read. Agree, then pick your sessions.</p>
      <NdaText text={nda.text} />
      <div className="mt-5 border-t border-line pt-5">
        {error && <Notice tone="error">{error}</Notice>}
        <p className="mb-4 text-sm text-fg">
          By tapping <strong>I agree</strong>, you accept the agreement above as {page.me.email}. We'll email you a copy.
        </p>
        <button type="button" className="btn primary w-full" onClick={agree} disabled={busy}>
          {busy ? 'Saving…' : 'I agree'}
        </button>
      </div>
    </Panel>
  );
}

function SignedOut({ slug, ended }: { slug: string; ended: boolean }) {
  return (
    <div className="mx-auto max-w-lg">
      <PageHeader kicker="Playtest" title="Pick your sessions">
        Use the button in your playtest email, or get a sign-in link here. There's no password.
      </PageHeader>
      {ended && <Notice>Your sign-in ended. Get a fresh link below.</Notice>}
      <Panel>
        <EmailLinkForm season={slug} />
      </Panel>
    </div>
  );
}

/** /playtest/:slug — one playtest season (Card Clash): the NDA first (U36), then the Discord
 *  invite, how you'll play, and play sessions (DESIGN §17). Signed in by an emailed link, no account. */
export default function PlaytestSeason() {
  const { slug = '' } = useParams();
  const [session, setSession] = useState(() => {
    const s = loadSession();
    return s && s.season === slug ? s.token : null;
  });
  const [ended, setEnded] = useState(false);
  const [page, setPage] = useState<SeasonPage | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [picked, setPicked] = useState<SeasonSlot | null>(null);
  const [done, setDone] = useState<string | null>(null);

  const load = useCallback(() => {
    if (!session) return;
    playtestApi
      .me(session)
      .then((p) => {
        setPage(p);
        setError(null);
      })
      .catch((err) => {
        if (err instanceof ApiError && err.status === 401) {
          saveSession(null);
          setSession(null);
          setEnded(true);
        } else setError(err instanceof ApiError ? err.message : 'Could not load this playtest.');
      });
  }, [session]);
  useEffect(load, [load]);

  async function cancel(slot: SeasonSlot) {
    if (!session) return;
    setError(null);
    setDone(null);
    try {
      setPage(await playtestApi.cancel(session, slot.id));
      setDone('Cancelled.');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not cancel. Try again.');
    }
  }

  if (!session) return <SignedOut slug={slug} ended={ended} />;
  if (error && !page) return <Notice tone="error">{error}</Notice>;
  if (!page) return <Spinner label="Loading the playtest" />;

  const locked = page.require_welcome && !page.has_welcome;
  const needsNda = !!page.nda && !page.nda.agreed_at;
  const myBookings = [...page.welcome_slots, ...page.sessions].filter((s) => s.my_signup);
  const booked = page.sessions.filter((s) => s.my_signup).length;
  let step = 0;

  return (
    <div className="mx-auto max-w-2xl">
      <PageHeader kicker={page.dates ? `Playtest season · ${page.dates}` : 'Playtest season'} title={page.game_name}>
        {page.game_pitch}
      </PageHeader>
      {(page.intro || page.video_url) && (
        <Panel className="mb-6">
          {page.intro && <p className="whitespace-pre-line text-fg-2">{page.intro}</p>}
          {page.video_url && (
            <a
              href={page.video_url}
              target="_blank"
              rel="noreferrer"
              className={`btn ghost w-full no-underline sm:w-auto ${page.intro ? 'mt-4' : ''}`}
            >
              ▶ {page.video_label} ↗
            </a>
          )}
        </Panel>
      )}
      {done && <Notice tone="success">{done}</Notice>}
      {error && <Notice tone="error">{error}</Notice>}
      {page.status !== 'active' ? (
        <Panel>
          <p className="text-fg-2">This playtest has finished. Thanks for playing!</p>
        </Panel>
      ) : needsNda ? (
        <>
          <NdaStep
            page={page}
            session={session}
            onStale={load}
            onAgreed={(next) => {
              setPage(next);
              setDone("Thanks! You're all set to pick your sessions.");
              window.scrollTo(0, 0);
            }}
          />
          {myBookings.length > 0 && (
            <Panel className="mb-6">
              <h2 className="mb-3 font-display text-lg uppercase tracking-wide">Your bookings</h2>
              <p className="mb-4 text-sm text-fg-2">These are saved. Agree above to get the Discord link.</p>
              <SlotList slots={myBookings} locked onPick={setPicked} onCancel={cancel} empty="" />
            </Panel>
          )}
        </>
      ) : (
        <>
          <p className="mb-6 text-sm text-fg-3">
            Times are shown for <strong className="text-fg-2">{localZoneLabel()}</strong>, from your device. If that's not
            where you are, fix your device's time zone. You can change or cancel here any time.
          </p>

          {page.require_welcome && (
            <Panel className="mb-6">
              <StepHead n={++step} title="Pick your Discord welcome" done={page.has_welcome} />
              <p className="mb-4 text-sm text-fg-2">
                A required 15 minutes on Discord: Tyler gets everyone set up and answers questions. Picking another time
                moves your booking.
              </p>
              <SlotList
                slots={page.welcome_slots}
                locked={false}
                onPick={setPicked}
                onCancel={cancel}
                empty="Welcome times are coming soon. Check back shortly."
              />
            </Panel>
          )}

          {page.discord_invite_url && (
            <Panel className="mb-6">
              <StepHead n={++step} title="Join the Discord" />
              <p className="mb-4 text-sm text-fg-2">{page.require_welcome ? 'The welcome and every session happen there.' : 'Every session happens there.'} Join now so you're ready.</p>
              <a href={page.discord_invite_url} target="_blank" rel="noreferrer" className="btn primary w-full no-underline sm:w-auto">
                Join the Discord ↗
              </a>
            </Panel>
          )}

          <Panel className="mb-6">
            <StepHead n={++step} title="How you'll play" done={page.me.platforms.length > 0} />
            <AboutYou page={page} session={session} onSaved={setPage} />
          </Panel>

          <Panel className="mb-6">
            <StepHead n={++step} title="Pick play sessions" done={booked > 0} />
            {locked ? (
              <p className="mb-4 text-sm font-semibold text-red-text">Pick a welcome time first, then choose your sessions.</p>
            ) : (
              <p className="mb-4 text-sm text-fg-2">Choose as many as suit you.</p>
            )}
            <SlotList
              slots={page.sessions}
              locked={locked}
              onPick={setPicked}
              onCancel={cancel}
              empty="Sessions are coming soon. Check back shortly."
            />
          </Panel>

          {page.builds && (
            <Panel className="mb-6">
              <StepHead n={++step} title="Get the game" />
              {page.builds.ready ? (
                <>
                  <p className="mb-4 text-sm text-fg-2">Install it before your first session. Please keep the game and these links to yourself (the NDA).</p>
                  <div className="space-y-3">
                    {page.builds.sections.map((section) => (
                      <BuildCard key={section.title} section={section} />
                    ))}
                  </div>
                </>
              ) : (
                <p className="text-sm text-fg-2">We'll email you how to get the game before the playtest starts, and it'll be here too.</p>
              )}
            </Panel>
          )}
        </>
      )}

      {page.nda?.agreed_at && (
        <details className="mb-4 text-sm text-fg-3">
          <summary className="cursor-pointer">You agreed to the playtest NDA on {new Date(page.nda.agreed_at).toLocaleDateString()}. Read it again</summary>
          <Panel className="mt-3">
            <NdaText text={page.nda.text} />
          </Panel>
        </details>
      )}
      <p className="text-sm text-fg-3">
        Signed in as {page.me.email}.{' '}
        <button
          type="button"
          className="underline"
          onClick={() => {
            void playtestApi.signOut(session).catch(() => undefined);
            saveSession(null);
            setSession(null);
            setPage(null);
          }}
        >
          Sign out
        </button>
      </p>

      {picked && (
        <ConfirmSheet
          page={page}
          slot={picked}
          session={session}
          onClose={() => setPicked(null)}
          onDone={(message, next) => {
            setPicked(null);
            setPage(next);
            setDone(message);
            window.scrollTo(0, 0);
          }}
        />
      )}
    </div>
  );
}
