import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import EmailLinkForm from '../components/EmailLinkForm';
import { Notice, PageHeader, Panel, Spinner } from '../components/ui';
import { ApiError, browserTimezone } from '../lib/api';
import { playtestApi, saveSession } from '../lib/playtestApi';
import { useHashParam } from '../lib/useHashParam';

/** /signin#t=… — a playtest season's emailed sign-in link. No password and no account: the link is the key
 *  (DESIGN §17). It lands on the season page. */
export default function SignIn({ fallbackSeason = 'card-clash' }: { fallbackSeason?: string }) {
  const navigate = useNavigate();
  const linkToken = useHashParam('t');
  const [error, setError] = useState<string | null>(linkToken ? null : 'This sign-in link is missing its code.');
  const attempted = useRef<string | null>(null);

  useEffect(() => {
    if (!linkToken || attempted.current === linkToken) return;
    attempted.current = linkToken; // StrictMode runs effects twice in dev
    playtestApi
      .redeem(linkToken, browserTimezone())
      .then((r) => {
        saveSession({ season: r.season, token: r.session });
        navigate(`/playtest/${r.season}`, { replace: true });
      })
      .catch((err) => setError(err instanceof ApiError ? err.message : 'Something went wrong. Please try again.'));
  }, [linkToken, navigate]);

  if (!error) return <Spinner label="Signing you in" />;

  return (
    <div className="mx-auto max-w-lg">
      <PageHeader kicker="Sign in" title="That link didn't work" />
      <Panel>
        <Notice tone="error">{error}</Notice>
        <p className="mb-4 text-fg-2">Get a fresh one. Use the address the playtest email went to.</p>
        <EmailLinkForm season={fallbackSeason} />
      </Panel>
    </div>
  );
}
