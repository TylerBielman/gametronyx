// Card Clash playtest season (DESIGN §17): the one-button email pages, the emailed sign-in link and the
// season page's required Discord welcome. All of it talks to gametronyx's own server (/api/playtest).
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import ImIn from '../src/pages/ImIn';
import PlaytestSeason from '../src/pages/PlaytestSeason';
import SignIn from '../src/pages/SignIn';
import Unsubscribe from '../src/pages/Unsubscribe';
import { loadSession, saveSession } from '../src/lib/playtestApi';
import { mockApi, renderAt } from './helpers';

const iso = (h: number) => new Date(Date.UTC(2030, 11, 20, h)).toISOString();
const slot = (id: number, kind: 'session' | 'welcome', extra = {}) => ({
  id,
  game_slug: 'card-clash',
  game_name: 'Card Clash',
  kind,
  starts_at: iso(10 + id),
  ends_at: iso(11 + id),
  duration_min: kind === 'welcome' ? 15 : 60,
  capacity: 20,
  seats_left: 5,
  waitlist_count: 0,
  status: 'open',
  my_signup: null,
  ...extra,
});
const page = (extra = {}) => ({
  slug: 'card-clash',
  name: 'Card Clash playtest',
  dates: 'Dec 19 to Jan 2',
  intro: 'Tyler hands out the build in the welcome.',
  game_name: 'Card Clash',
  game_pitch: 'A card game for phone and PC.',
  status: 'active',
  require_welcome: true,
  has_welcome: false,
  discord_invite_url: null,
  video_url: null,
  video_label: 'Watch the video',
  me: { name: 'Sam', email: 'sam@example.test', platforms: [], discord_name: null, reminders: true },
  welcome_slots: [slot(1, 'welcome')],
  sessions: [slot(2, 'session')],
  ...extra,
});
const bodyOf = (fetch: ReturnType<typeof mockApi>, path: string) => {
  const call = fetch.mock.calls.find(([url, init]) => String(url).endsWith(path) && (init as RequestInit | undefined)?.body)!;
  return JSON.parse(String((call[1] as RequestInit).body));
};

beforeEach(() => localStorage.clear());
afterEach(() => {
  vi.unstubAllGlobals();
  window.location.hash = '';
});

describe("the invite email's I'm in button", () => {
  it('saves interest from the link with no account, on the Gametronyx server', async () => {
    window.location.hash = '#t=abc';
    const fetch = mockApi([
      {
        method: 'POST',
        path: '/playtest/interest',
        body: { season: 'Card Clash playtest', game: 'Card Clash', dates: 'Dec 19 to Jan 2', already: false, signin_sent: false, signin_launched: false },
      },
    ]);
    renderAt('/im-in#t=abc', <Route path="/im-in" element={<ImIn />} />);
    expect(await screen.findByRole('heading', { name: "You're in!" })).toBeInTheDocument();
    expect(screen.getByText(/Watch your email/)).toBeInTheDocument();
    expect(String(fetch.mock.calls[0][0])).toBe('https://scores.gametronyx.com/api/playtest/interest');
    expect(bodyOf(fetch, '/playtest/interest')).toEqual({ token: 'abc' });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('explains an expired link', async () => {
    window.location.hash = '#t=old';
    mockApi([{ method: 'POST', path: '/playtest/interest', status: 400, body: { detail: "That link isn't valid any more." } }]);
    renderAt('/im-in#t=old', <Route path="/im-in" element={<ImIn />} />);
    expect(await screen.findByText("That link isn't valid any more.")).toBeInTheDocument();
  });
});

describe('unsubscribe', () => {
  it('waits for a tap, so link scanners cannot unsubscribe anyone', async () => {
    window.location.hash = '#t=u1';
    const fetch = mockApi([{ method: 'POST', path: '/playtest/unsubscribe', body: { ok: true, season: 'Card Clash playtest' } }]);
    renderAt('/unsubscribe#t=u1', <Route path="/unsubscribe" element={<Unsubscribe />} />);
    const button = await screen.findByRole('button', { name: 'Unsubscribe me' });
    expect(fetch).not.toHaveBeenCalled();
    await userEvent.click(button);
    expect(await screen.findByText(/won't get any more Card Clash playtest emails/)).toBeInTheDocument();
    expect(bodyOf(fetch, '/playtest/unsubscribe')).toEqual({ token: 'u1' });
  });
});

describe('email sign-in', () => {
  it('signs in from the link, keeps the season session, and lands on the season page', async () => {
    window.location.hash = '#t=s1';
    const fetch = mockApi([{ method: 'POST', path: '/playtest/redeem', body: { session: 'sess', season: 'card-clash' } }]);
    renderAt(
      '/signin#t=s1',
      <>
        <Route path="/signin" element={<SignIn />} />
        <Route path="/playtest/:slug" element={<p>season page</p>} />
      </>,
    );
    expect(await screen.findByText('season page')).toBeInTheDocument();
    expect(screen.getByTestId('location')).toHaveTextContent('/playtest/card-clash');
    expect(loadSession()).toEqual({ season: 'card-clash', token: 'sess' });
    expect(bodyOf(fetch, '/playtest/redeem').token).toBe('s1');
  });

  it('offers a fresh link when one has expired', async () => {
    window.location.hash = '#t=old';
    const fetch = mockApi([
      { method: 'POST', path: '/playtest/redeem', status: 400, body: { detail: 'That sign-in link has expired.' } },
      { method: 'POST', path: '/playtest/seasons/card-clash/link', status: 202, body: { ok: true } },
    ]);
    renderAt('/signin#t=old', <Route path="/signin" element={<SignIn />} />);
    expect(await screen.findByText('That sign-in link has expired.')).toBeInTheDocument();
    await userEvent.type(screen.getByLabelText('Your email'), 'sam@example.test');
    await userEvent.click(screen.getByRole('button', { name: 'Email me a sign-in link' }));
    expect(await screen.findByText(/a sign-in link is on its way/)).toBeInTheDocument();
    expect(bodyOf(fetch, '/playtest/seasons/card-clash/link')).toEqual({ email: 'sam@example.test' });
  });
});

describe('the season page', () => {
  const route = <Route path="/playtest/:slug" element={<PlaytestSeason />} />;

  it('asks for a sign-in link when signed out, with no account or password', async () => {
    mockApi([]);
    renderAt('/playtest/card-clash', route);
    expect(await screen.findByRole('button', { name: 'Email me a sign-in link' })).toBeInTheDocument();
    expect(screen.queryByLabelText(/password/i)).not.toBeInTheDocument();
  });

  it('with no welcome: shows the video and the Discord invite, and sessions are open to pick', async () => {
    saveSession({ season: 'card-clash', token: 'sess' });
    mockApi([
      {
        path: '/playtest/me',
        body: page({
          require_welcome: false,
          welcome_slots: [],
          discord_invite_url: 'https://discord.gg/cardclash',
          video_url: 'https://youtu.be/abc123',
          video_label: 'Watch how Card Clash plays',
        }),
      },
    ]);
    renderAt('/playtest/card-clash', route);
    expect(await screen.findByRole('link', { name: /Watch how Card Clash plays/ })).toHaveAttribute('href', 'https://youtu.be/abc123');
    expect(screen.getByRole('link', { name: /Join the Discord/ })).toBeInTheDocument();
    expect(screen.queryByText(/Discord welcome/)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Pick' })).toBeEnabled();
  });

  it('(if a welcome is switched on) locks play sessions and hides the Discord invite until it is booked', async () => {
    saveSession({ season: 'card-clash', token: 'sess' });
    const booked = page({
      has_welcome: true,
      discord_invite_url: 'https://discord.gg/cardclash',
      welcome_slots: [slot(1, 'welcome', { my_signup: { id: 9, status: 'confirmed', position: null, remind_4h: false } })],
    });
    const fetch = mockApi([
      { path: '/playtest/me', body: page() },
      { method: 'POST', path: '/playtest/slots/1/book', body: { slot: slot(1, 'welcome'), message: 'Your welcome is booked. Now pick your play sessions.', page: booked } },
    ]);
    renderAt('/playtest/card-clash', route);
    expect(await screen.findByRole('heading', { name: 'Card Clash' })).toBeInTheDocument();
    expect(screen.getByText('Pick a welcome time first, then choose your sessions.')).toBeInTheDocument();
    const [welcomePick, sessionPick] = screen.getAllByRole('button', { name: 'Pick' });
    expect(sessionPick).toBeDisabled();
    expect(screen.queryByRole('link', { name: /Join the Discord/ })).not.toBeInTheDocument();

    await userEvent.click(welcomePick);
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('Card Clash: 15-min Discord welcome')).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Confirm' }));
    expect(await screen.findByText(/Your welcome is booked/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Join the Discord/ })).toHaveAttribute('href', 'https://discord.gg/cardclash');
    expect(screen.getByRole('button', { name: 'Pick' })).toBeEnabled();
    const call = fetch.mock.calls.find(([url]) => String(url).endsWith('/slots/1/book'))!;
    expect((call[1] as RequestInit).headers).toMatchObject({ Authorization: 'Bearer sess' });
  });

  it("offers no Pick on a session that's already under way", async () => {
    saveSession({ season: 'card-clash', token: 'sess' });
    const started = { ...slot(2, 'session'), starts_at: new Date(Date.now() - 600_000).toISOString(), ends_at: new Date(Date.now() + 3_000_000).toISOString() };
    mockApi([{ path: '/playtest/me', body: page({ require_welcome: false, welcome_slots: [], sessions: [started] }) }]);
    renderAt('/playtest/card-clash', route);
    expect(await screen.findByText('Under way')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Pick' })).not.toBeInTheDocument();
  });

  it('tells first-time pickers their times come in one email (U38)', async () => {
    saveSession({ season: 'card-clash', token: 'sess' });
    const open = { require_welcome: false, welcome_slots: [], discord_invite_url: 'https://discord.gg/cardclash' };
    mockApi([{ path: '/playtest/me', body: page({ ...open, me: { ...page().me, summary_pending: true } }) }]);
    renderAt('/playtest/card-clash', route);
    await userEvent.click(await screen.findByRole('button', { name: 'Pick' }));
    const dialog = await screen.findByRole('dialog');
    expect(
      within(dialog).getByText(
        "Pick all the times you'd like. A few minutes after your last pick, we'll email them to you together, with calendar links, and a reminder with the Discord link 10 minutes before each one.",
      ),
    ).toBeInTheDocument();
  });

  it('shows the NDA first, and one tap opens the sessions', async () => {
    saveSession({ season: 'card-clash', token: 'sess' });
    const nda = { text: 'Keep it secret.\n\nYou agree not to:\n- Stream it.\n- Share it.', version: 'v1', agreed_at: null };
    const open = { require_welcome: false, welcome_slots: [] };
    const fetch = mockApi([
      { path: '/playtest/me', body: page({ ...open, intro: '', sessions: [], nda }) },
      {
        method: 'POST',
        path: '/playtest/me/nda',
        body: page({ ...open, discord_invite_url: 'https://discord.gg/cardclash', nda: { ...nda, agreed_at: iso(1) } }),
      },
    ]);
    renderAt('/playtest/card-clash', route);
    expect(await screen.findByRole('heading', { name: 'You agree not to' })).toBeInTheDocument();
    expect(screen.getAllByRole('listitem').map((li) => li.textContent)).toEqual(['Stream it.', 'Share it.']);
    expect(screen.queryByText('Pick play sessions')).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'I agree' }));
    expect(await screen.findByRole('button', { name: 'Pick' })).toBeEnabled();
    expect(screen.getByRole('link', { name: /Join the Discord/ })).toBeInTheDocument();
    expect(screen.getByText(/You agreed to the playtest NDA on/)).toBeInTheDocument();
    expect(bodyOf(fetch, '/playtest/me/nda')).toEqual({ version: 'v1' });
  });

  it('saves platforms with one tap', async () => {
    saveSession({ season: 'card-clash', token: 'sess' });
    const fetch = mockApi([
      { path: '/playtest/me', body: page() },
      { method: 'PUT', path: '/playtest/me', body: page({ me: { ...page().me, platforms: ['pc'] } }) },
    ]);
    renderAt('/playtest/card-clash', route);
    await userEvent.click(await screen.findByRole('button', { name: 'PC' }));
    await waitFor(() => expect(bodyOf(fetch, '/playtest/me')).toEqual({ platforms: ['pc'] }));
    expect(await screen.findByRole('button', { name: '✓ PC' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('turns reminders off with one tap', async () => {
    saveSession({ season: 'card-clash', token: 'sess' });
    const fetch = mockApi([
      { path: '/playtest/me', body: page() },
      { method: 'PUT', path: '/playtest/me', body: page({ me: { ...page().me, reminders: false } }) },
    ]);
    renderAt('/playtest/card-clash', route);
    const box = await screen.findByRole('checkbox', { name: 'Email me a reminder 10 minutes before each session' });
    expect(box).toBeChecked();
    await userEvent.click(box);
    await waitFor(() => expect(bodyOf(fetch, '/playtest/me')).toEqual({ reminders: false }));
    await waitFor(() => expect(box).not.toBeChecked());
  });

  it('an ended session goes back to the sign-in form', async () => {
    saveSession({ season: 'card-clash', token: 'old' });
    mockApi([{ path: '/playtest/me', status: 401, body: { detail: 'Your sign-in has ended.' } }]);
    renderAt('/playtest/card-clash', route);
    expect(await screen.findByText('Your sign-in ended. Get a fresh link below.')).toBeInTheDocument();
    expect(loadSession()).toBeNull();
  });
});

describe('the Apple ID box (#49, A97)', () => {
  const show = (testflight_to: string | null) => {
    saveSession({ season: 'card-clash', token: 'sess' });
    const me = { name: 'Sam', email: 'sam@example.test', platforms: ['iphone'], discord_name: null, reminders: true, testflight_to };
    mockApi([{ method: 'GET', path: '/playtest/me', body: page({ me }) }]);
    renderAt('/playtest/card-clash', <Route path="/playtest/:slug" element={<PlaytestSeason />} />);
    return screen.findByLabelText('Your Apple ID email (for TestFlight)');
  };

  it('says "Not saved yet" until an address is saved', async () => {
    expect(await show(null)).toHaveValue('');
    expect(screen.getByText(/^Not saved yet\. We can't add you/)).toBeInTheDocument();
  });

  it('says so again when a saved address is changed or emptied, and where the invite goes meanwhile', async () => {
    const box = await show('sam@icloud.test');
    expect(screen.queryByText(/^Not saved yet/)).not.toBeInTheDocument();
    await userEvent.clear(box);
    expect(screen.getByText(/^Not saved yet\. Until you save a new address, your invite goes to sam@icloud\.test\.$/)).toBeInTheDocument();
    await userEvent.type(box, 'sam@icloud.test');
    expect(screen.queryByText(/^Not saved yet/)).not.toBeInTheDocument();
  });
});
