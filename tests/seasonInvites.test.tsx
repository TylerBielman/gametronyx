// Admin → Card Clash → Invite to sessions (U43): tick sessions, tick people, send.
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import Season from '../src/pages/admin/Season';
import { TOKEN_KEY } from '../src/lib/storage';
import { mockApi, PLAYER, renderAt } from './helpers';

const A = '/playtest/admin/seasons/card-clash';
const season = {
  slug: 'card-clash', name: 'Card Clash playtest', game_name: 'Card Clash', dates: '', pitch: '', intro: '', status: 'active',
  require_welcome: false, discord_invite: null, video_url: null, video_label: 'Watch', nda_text: '', bulk_daily_limit: 80, signin_launched_at: null,
  invite_subject: 'a', invite_heading: 'a', invite_body: 'a', invite_button: 'a',
  signin_subject: 'a', signin_heading: 'a', signin_body: 'a', signin_button: 'a',
  sessions_subject: 'Invited', sessions_heading: 'Invited', sessions_body: 'Come play', sessions_button: 'Pick',
  builds_on: 0, build_subject: 'a', build_heading: 'a', build_body: '', ios_note: '', android_url: null, android_note: '', pc_url: null, pc_note: '',
  testflight_engineer: null,
  stats: { people: 3, invite_due: 0, invited: 0, interested: 0, signin_due: 0, signed_in: 0, nda_agreed: 0, unsubscribed: 1, with_session: 0, with_welcome: 0, builds_sent: 0, testflight_due: 0 },
  email: { pending: 0, failed: 0, disabled: 0, bulk_sent_last_day: 0 },
};
const slot = (id: number, year: number, extra = {}) => ({
  id, game_slug: 'card-clash', game_name: 'Card Clash', kind: 'session', starts_at: `${year}-01-0${id}T12:00:00.000Z`, ends_at: `${year}-01-0${id}T13:00:00.000Z`,
  duration_min: 60, capacity: 20, seats_left: 20, waitlist_count: 0, status: 'open', my_signup: null, channel: null, notes: null, invite_only: false, invited_count: 0, ...extra,
});
const person = (id: number, email: string, extra = {}) => ({
  id, email, name: null, source: 'list', invite_sent_at: null, interested_at: null, signin_sent_at: null, first_signin_at: null, nda_agreed_at: null,
  unsubscribed_at: null, platforms: [], discord_name: null, testflight_to: null, testflight_listed_at: null, build_sent_at: null, welcome_at: null,
  sessions: 0, booked_slots: [], invited_slots: [], ...extra,
});

let fetch: ReturnType<typeof mockApi>;
beforeEach(() => {
  localStorage.setItem(TOKEN_KEY, 'tok');
  fetch = mockApi([
    { path: '/auth/me', body: { ...PLAYER, role: 'admin' } },
    { path: A, body: season },
    { path: `${A}/slots`, body: [slot(1, 2020), slot(2, 2031), slot(3, 2031, { invite_only: true, invited_count: 1 })] },
    { path: `${A}/slots/2`, method: 'PATCH', body: {} },
    { path: `${A}/people`, body: [
      person(11, 'sam@example.test', { invited_slots: [3] }), person(12, 'bo@example.test'), person(13, 'gone@example.test', { unsubscribed_at: '2026-12-01' }),
    ] },
    { path: `${A}/testflight`, body: [] },
    { path: `${A}/session-invites`, method: 'POST', body: { queued: 1 } },
  ]);
});
afterEach(() => vi.unstubAllGlobals());

async function panel() {
  renderAt('/s', <Route path="/s" element={<Season />} />);
  const heading = await screen.findByRole('heading', { name: 'Invite to sessions' });
  const box = within(heading.parentElement!);
  await box.findByRole('checkbox', { name: /bo@example\.test/ });
  return box;
}
const sent = (path: string) =>
  fetch.mock.calls.filter(([url, init]) => String(url).endsWith(path) && init?.method !== 'GET' && init?.body).map(([, init]) => JSON.parse(String(init!.body)));

it('invites the ticked people to the ticked sessions, after a confirm', async () => {
  const confirm = vi.fn(() => true);
  vi.stubGlobal('confirm', confirm);
  const box = await panel();
  // Past sessions and unsubscribed people aren't offered.
  expect(box.getAllByRole('checkbox')).toHaveLength(4);
  expect(box.getByRole('button', { name: 'Tick a session first' })).toBeDisabled();
  await userEvent.click(box.getByRole('checkbox', { name: /open to all/ }));
  await userEvent.click(box.getByRole('checkbox', { name: /bo@example\.test/ }));
  await userEvent.click(box.getByRole('button', { name: 'Invite 1 person to 1 session' }));
  await waitFor(() => expect(sent('/session-invites')).toEqual([{ slot_ids: [2], person_ids: [12], again: false }]));
  expect(confirm).toHaveBeenCalledTimes(1);
});

it('says who was already invited, and sending again is explicit', async () => {
  const confirm = vi.fn((_: string) => true);
  vi.stubGlobal('confirm', confirm);
  const box = await panel();
  await userEvent.click(box.getByRole('checkbox', { name: /invite only/ }));
  expect(box.getByRole('checkbox', { name: /sam@example\.test.*already invited/ })).toBeInTheDocument();
  await userEvent.selectOptions(box.getByRole('combobox', { name: 'Show' }), 'uninvited');
  expect(box.queryByRole('checkbox', { name: /sam@example/ })).toBeNull();
  await userEvent.selectOptions(box.getByRole('combobox', { name: 'Show' }), 'all');
  await userEvent.click(box.getByRole('button', { name: 'Tick all 2 shown' }));
  await userEvent.click(box.getByRole('button', { name: 'Invite 2 people to 1 session' }));
  await waitFor(() => expect(sent('/session-invites')).toEqual([{ slot_ids: [3], person_ids: [11, 12], again: true }]));
  expect(confirm.mock.calls[0][0]).toContain('1 of them already had an invite');
});

it('makes a session invite only from the Sessions list', async () => {
  await panel();
  await userEvent.click(screen.getAllByRole('button', { name: 'Make invite only' })[1]);
  await waitFor(() => expect(sent('/slots/2')).toEqual([{ invite_only: true }]));
});
