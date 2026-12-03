import { useEffect, useRef, useState } from 'react';
import { Notice, PageHeader, Panel, Spinner } from '../components/ui';
import { ApiError } from '../lib/api';
import { playtestApi, type InterestResult } from '../lib/playtestApi';
import { useHashParam } from '../lib/useHashParam';

/** /im-in#t=… — the invite email's one button. No account, no form (DESIGN §17). The link carries who it's for. */
export default function ImIn() {
  const linkToken = useHashParam('t');
  const [result, setResult] = useState<InterestResult | null>(null);
  const [error, setError] = useState<string | null>(linkToken ? null : 'This link is missing its code. Try the button in the email again.');
  const attempted = useRef<string | null>(null);

  useEffect(() => {
    if (!linkToken || attempted.current === linkToken) return;
    attempted.current = linkToken; // StrictMode runs effects twice in dev
    playtestApi
      .interest(linkToken)
      .then(setResult)
      .catch((err) => setError(err instanceof ApiError ? err.message : 'Something went wrong. Please try again.'));
  }, [linkToken]);

  if (!result && !error) return <Spinner label="Saving your spot" />;

  if (error) {
    return (
      <div className="mx-auto max-w-lg">
        <PageHeader kicker="Playtest" title="Hmm, that didn't work" />
        <Notice tone="error">{error}</Notice>
      </div>
    );
  }

  const r = result!;
  return (
    <div className="mx-auto max-w-lg">
      <PageHeader kicker={r.dates ? `Playtest · ${r.dates}` : 'Playtest'} title={r.already ? "You're already in" : "You're in!"}>
        Thanks for joining the {r.game} playtest.
      </PageHeader>
      <Panel>
        {r.signin_sent ? (
          <p className="text-fg-2">
            We've emailed you a sign-in link. Tap its button to pick your sessions and get the Discord invite. There's no
            password to make.
          </p>
        ) : (
          <p className="text-fg-2">
            That's all for now. Watch your email: the next one has a button that signs you in to pick your sessions and
            get the Discord invite. There's no password to make.
          </p>
        )}
      </Panel>
    </div>
  );
}
