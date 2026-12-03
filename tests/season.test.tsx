// Card Clash playtest season (DESIGN §17): the one-button email pages,
// passwordless sign-in, and the season page's required Discord welcome.
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import RequireAuth from '../src/components/RequireAuth';
import ImIn from '../src/pages/ImIn';
import Login from '../src/pages/Login';
import PlaytestGroup from '../src/pages/PlaytestGroup';
import SignIn from '../src/pages/SignIn';
import Unsubscribe from '../src/pages/Unsubscribe';
import { TOKEN_KEY } from '../src/lib/storage';
import { mockApi, PLAYER, renderAt } from './helpers';

const iso = (h: number) => new Date(Date.UTC(2030, 11, 20, h)).toISOString();
const slot = (id: number, kind: 'session' | 'onboarding', extra = {}) => ({
  id,
  game_slug: 'card-clash',
  game_name: 'Card Clash',
  starts_at: iso(10 + id),
  ends_at: iso(11 + id),
  duration_min: kind === 'onboarding' ? 15 : 60,
  capacity: 20,
  seats_left: 5,
  waitlist_count: 0,
  status: 'open',
  kind,
  my_signup: null,
  ...extra,
});
const page = (extra = {}) => ({
  slug: 'card-clash',
  name: 'Card Clash playtest',
  dates: 'Dec 19 to Jan 2',
  intro: 'Tyler hands out the build in the welcome.',
  game_slug: 'card-clash',
  game_name: 'Card Clash',
  game_pitch: 'A card game for phone and PC.',
  game_description: '',
  art_url: null,
  require_onboarding: true,
  has_onboarding: false,
  discord_invite_url: null,
  platforms: [],
  discord_name: null,
  onboarding_slots: [slot(1, 'onboarding')],
  sessions: [slot(2, 'session')],
  ...extra,
});
const bodyOf = (fetch: ReturnType<typeof mockApi>, path: string) => {
  const call = fetch.mock.calls.find(([url]) => String(url).endsWith(path))!;
  return JSON.parse(String((call[1] as RequestInit).body));
};

beforeEach(() => localStorage.clear());
afterEach(() => {
  vi.unstubAllGlobals();
  window.location.hash = '';
});

describe("the invite email's I'm in button", () => {
  it('saves interest from the link with no account', async () => {
    window.location.hash = '#t=abc';
    const fetch = mockApi([
      {
        method: 'POST',
        path: '/groups/interest',
        body: { group: 'Card Clash playtest', game: 'Card Clash', dates: 'Dec 19 to Jan 2', test: false, already: false, signin_sent: false },
      },
    ]);
    renderAt('/im-in#t=abc', <Route path="/im-in" element={<ImIn />} />);
    expect(await screen.findByRole('heading', { name: "You're in!" })).toBeInTheDocument();
    expect(screen.getByText(/Watch your email/)).toBeInTheDocument();
    expect(bodyOf(fetch, '/groups/interest')).toEqual({ token: 'abc' });
    expect(fetch.mock.calls.filter(([url]) => String(url).endsWith('/groups/interest'))).toHaveLength(1);
  });

  it('explains an expired link', async () => {
    window.location.hash = '#t=old';
    mockApi([{ method: 'POST', path: '/groups/interest', status: 400, body: { detail: "That link isn't valid any more." } }]);
    renderAt('/im-in#t=old', <Route path="/im-in" element={<ImIn />} />);
    expect(await screen.findByText("That link isn't valid any more.")).toBeInTheDocument();
  });
});

describe('unsubscribe', () => {
  it('waits for a tap, so link scanners cannot unsubscribe anyone', async () => {
    window.location.hash = '#t=u1';
    const fetch = mockApi([{ method: 'POST', path: '/groups/unsubscribe', body: { ok: true, group: 'Card Clash playtest' } }]);
    renderAt('/unsubscribe#t=u1', <Route path="/unsubscribe" element={<Unsubscribe />} />);
    const button = await screen.findByRole('button', { name: 'Unsubscribe me' });
    expect(fetch).not.toHaveBeenCalled();
    await userEvent.click(button);
    expect(await screen.findByText(/won't get any more Card Clash playtest emails/)).toBeInTheDocument();
    expect(bodyOf(fetch, '/groups/unsubscribe')).toEqual({ token: 'u1' });
  });
});

describe('email sign-in', () => {
  it('signs in from the link and lands on the season page', async () => {
    window.location.hash = '#t=s1';
    const fetch = mockApi([
      { method: 'POST', path: '/auth/email-link/redeem', body: { access_token: 'newtok', next: '/playtest/card-clash', created: true } },
      { path: '/auth/me', body: PLAYER },
    ]);
    renderAt(
      '/signin#t=s1',
      <>
        <Route path="/signin" element={<SignIn />} />
        <Route path="/playtest/:slug" element={<p>season page</p>} />
      </>,
    );
    expect(await screen.findByText('season page')).toBeInTheDocument();
    expect(screen.getByTestId('location')).toHaveTextContent('/playtest/card-clash');
    expect(localStorage.getItem(TOKEN_KEY)).toBe('newtok');
    expect(bodyOf(fetch, '/auth/email-link/redeem').token).toBe('s1');
  });

  it('offers a fresh link when one has expired', async () => {
    window.location.hash = '#t=old';
    const fetch = mockApi([
      { method: 'POST', path: '/auth/email-link/redeem', status: 400, body: { detail: 'That sign-in link has expired.' } },
      { method: 'POST', path: '/auth/email-link', status: 202, body: { ok: true } },
    ]);
    renderAt('/signin#t=old', <Route path="/signin" element={<SignIn />} />);
    expect(await screen.findByText('That sign-in link has expired.')).toBeInTheDocument();
    await userEvent.type(screen.getByLabelText('Your email'), 'sam@example.test');
    await userEvent.click(screen.getByRole('button', { name: 'Email me a sign-in link' }));
    expect(await screen.findByText(/a sign-in link is on its way/)).toBeInTheDocument();
    expect(bodyOf(fetch, '/auth/email-link')).toEqual({ email: 'sam@example.test', next: null });
  });

  it('the log-in page offers a sign-in link that returns to where you were going', async () => {
    const fetch = mockApi([{ method: 'POST', path: '/auth/email-link', status: 202, body: { ok: true } }]);
    renderAt('/login?next=%2Fplaytest%2Fcard-clash', <Route path="/login" element={<Login />} />);
    await userEvent.type(screen.getByLabelText('Your email'), 'sam@example.test');
    await userEvent.click(screen.getByRole('button', { name: 'Email me a sign-in link' }));
    await screen.findByText(/a sign-in link is on its way/);
    expect(bodyOf(fetch, '/auth/email-link')).toEqual({ email: 'sam@example.test', next: '/playtest/card-clash' });
  });
});

describe('the season page', () => {
  const route = (
    <Route
      path="/playtest/:slug"
      element={
        <RequireAuth>
          <PlaytestGroup />
        </RequireAuth>
      }
    />
  );
  beforeEach(() => localStorage.setItem(TOKEN_KEY, 'tok'));

  it('locks play sessions and hides the Discord invite until a welcome is booked', async () => {
    const fetch = mockApi([
      { path: '/auth/me', body: PLAYER },
      { path: '/groups/card-clash', body: page() },
      {
        method: 'POST',
        path: '/playtests/slots/1/signup',
        body: { signup: { id: 9, status: 'confirmed', position: null, remind_4h: false }, slot: slot(1, 'onboarding'), join: null },
      },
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
    expect(fetch.mock.calls.filter(([url]) => String(url).endsWith('/groups/card-clash')).length).toBeGreaterThan(1);
  });

  it('shows the Discord invite and opens sessions once the welcome is booked', async () => {
    mockApi([
      { path: '/auth/me', body: PLAYER },
      {
        path: '/groups/card-clash',
        body: page({
          has_onboarding: true,
          discord_invite_url: 'https://discord.gg/cardclash',
          onboarding_slots: [slot(1, 'onboarding', { my_signup: { id: 9, status: 'confirmed', position: null, remind_4h: false } })],
        }),
      },
    ]);
    renderAt('/playtest/card-clash', route);
    const invite = await screen.findByRole('link', { name: /Join the Discord/ });
    expect(invite).toHaveAttribute('href', 'https://discord.gg/cardclash');
    expect(screen.getByText('Booked ✓')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Pick' })).toBeEnabled();
  });

  it('saves platforms with one tap', async () => {
    const fetch = mockApi([
      { path: '/auth/me', body: PLAYER },
      { path: '/groups/card-clash', body: page() },
      { method: 'PUT', path: '/groups/card-clash/me', body: page({ platforms: ['pc'] }) },
    ]);
    renderAt('/playtest/card-clash', route);
    await userEvent.click(await screen.findByRole('button', { name: 'PC' }));
    await waitFor(() => expect(bodyOf(fetch, '/groups/card-clash/me')).toEqual({ platforms: ['pc'] }));
    expect(await screen.findByRole('button', { name: '✓ PC' })).toHaveAttribute('aria-pressed', 'true');
  });
});
