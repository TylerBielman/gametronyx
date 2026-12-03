import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import EmailLinkForm from '../components/EmailLinkForm';
import { safeNext } from '../components/RequireAuth';
import { Notice, PageHeader, Panel, Spinner } from '../components/ui';
import { api, ApiError, browserTimezone } from '../lib/api';
import { useAuth } from '../lib/auth';
import { useHashParam } from '../lib/useHashParam';

/** /signin#t=… — an emailed sign-in link. No password: the link is the key
 *  (DESIGN §17). Creates the account on first use for playtest-list members. */
export default function SignIn() {
  const { acceptToken } = useAuth();
  const navigate = useNavigate();
  const linkToken = useHashParam('t');
  const [error, setError] = useState<string | null>(linkToken ? null : 'This sign-in link is missing its code.');
  const attempted = useRef<string | null>(null);

  useEffect(() => {
    if (!linkToken || attempted.current === linkToken) return;
    attempted.current = linkToken; // StrictMode runs effects twice in dev
    api
      .redeemEmailLink(linkToken, browserTimezone())
      .then(async (r) => {
        await acceptToken(r.access_token);
        navigate(safeNext(r.next), { replace: true });
      })
      .catch((err) => setError(err instanceof ApiError ? err.message : 'Something went wrong. Please try again.'));
  }, [linkToken, acceptToken, navigate]);

  if (!error) return <Spinner label="Signing you in" />;

  return (
    <div className="mx-auto max-w-lg">
      <PageHeader kicker="Sign in" title="That link didn't work" />
      <Panel>
        <Notice tone="error">{error}</Notice>
        <p className="mb-4 text-fg-2">Get a fresh one. Use the address the playtest email went to.</p>
        <EmailLinkForm />
      </Panel>
    </div>
  );
}
