// Kiosk device sign-in (development/admin). Uses the kiosk's own dedicated
// Supabase Auth account — never patient/therapist credentials or server keys.

import { useState, type FormEvent } from 'react';

import { signIn } from '../services/kiosk';

export function LoginView() {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (submitting) return;
    setSubmitting(true);
    setError(null);
    const result = await signIn(email, password);
    setPassword('');
    if (result) setError(result);
    setSubmitting(false); // on success the auth listener switches the view
  }

  return (
    <main className="screen">
      <h1 className="title">Kiosk Sign-in</h1>
      <p className="subtitle">Sign in with this MIRA kiosk&apos;s device account.</p>
      <form className="card login" onSubmit={handleSubmit}>
        <label className="field">
          Kiosk email
          <input type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} required />
        </label>
        <label className="field">
          Password
          <input
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            required
          />
        </label>
        {error ? <p className="message message-error">{error}</p> : null}
        <button className="btn btn-primary" type="submit" disabled={submitting}>
          {submitting ? 'Signing in…' : 'Sign in'}
        </button>
      </form>
    </main>
  );
}
