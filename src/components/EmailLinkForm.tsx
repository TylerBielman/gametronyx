import { useState, type FormEvent } from 'react';
import { api, ApiError } from '../lib/api';
import { Field, Notice } from './ui';

/** "Email me a sign-in link": passwordless sign-in (DESIGN §17). */
export default function EmailLinkForm({ next, cta = 'Email me a sign-in link' }: { next?: string; cta?: string }) {
  const [email, setEmail] = useState('');
  const [busy, setBusy] = useState(false);
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api.emailLink(email.trim(), next);
      setSentTo(email.trim());
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Something went wrong. Please try again.');
    } finally {
      setBusy(false);
    }
  }

  if (sentTo) {
    return (
      <Notice tone="success">
        Check your email. If <strong>{sentTo}</strong> has a Gametronyx account or is on a playtest list, a sign-in link
        is on its way. It can take a minute, and might land in spam.
      </Notice>
    );
  }

  return (
    <form onSubmit={submit}>
      {error && <Notice tone="error">{error}</Notice>}
      <Field
        label="Your email"
        type="email"
        value={email}
        onChange={(e) => setEmail(e.target.value)}
        required
        autoComplete="email"
        autoCapitalize="none"
        spellCheck={false}
      />
      <button type="submit" className="btn gold w-full" disabled={busy || !email.trim()}>
        {busy ? 'Sending…' : cta}
      </button>
    </form>
  );
}
