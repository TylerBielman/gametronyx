import { useState } from 'react';
import { Notice, PageHeader, Panel } from '../components/ui';
import { ApiError } from '../lib/api';
import { playtestApi } from '../lib/playtestApi';
import { useHashParam } from '../lib/useHashParam';

/** /unsubscribe#t=… — from a playtest season email's footer. One tap, so mail
 *  scanners that open links can't unsubscribe anyone by accident. */
export default function Unsubscribe() {
  const linkToken = useHashParam('t');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(linkToken ? null : 'This link is missing its code.');

  async function go() {
    if (!linkToken) return;
    setBusy(true);
    setError(null);
    try {
      const r = await playtestApi.unsubscribe(linkToken);
      setDone(r.season);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Something went wrong. Please try again.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mx-auto max-w-lg">
      <PageHeader kicker="Email" title={done ? "You're unsubscribed" : 'Unsubscribe'} />
      <Panel>
        {error && <Notice tone="error">{error}</Notice>}
        {done ? (
          <p className="text-fg-2">You won't get any more {done} emails. Sorry to see you go.</p>
        ) : (
          <>
            <p className="mb-5 text-fg-2">Stop getting emails about this playtest?</p>
            <button type="button" className="btn primary w-full" onClick={go} disabled={busy || !linkToken}>
              {busy ? 'Unsubscribing…' : 'Unsubscribe me'}
            </button>
          </>
        )}
      </Panel>
    </div>
  );
}
