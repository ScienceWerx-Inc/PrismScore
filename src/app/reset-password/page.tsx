'use client';

import { Suspense, useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { KeyRound } from 'lucide-react';

const LABEL = 'block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1.5';
const FIELD =
  'w-full px-4 py-2.5 rounded-xl border border-slate-300 focus:outline-none focus:ring-2 focus:ring-brand-500 text-sm bg-white';
const MIN = 10;

function ResetForm() {
  const token = useSearchParams().get('token') ?? '';
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [expired, setExpired] = useState(!token);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (password.length < MIN) return setError(`Use at least ${MIN} characters.`);
    if (password !== confirm) return setError('The two passwords do not match.');
    setBusy(true);
    try {
      const res = await fetch('/api/auth/reset-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token, password }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        if (data.expired) setExpired(true);
        throw new Error(data.error || 'Could not reset the password.');
      }
      // Signed in by the reset; the dashboard routes each role on from there.
      window.location.assign('/dashboard');
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  };

  if (expired) {
    return (
      <div className="space-y-4 text-sm text-slate-700">
        <p role="alert">{error ?? 'This reset link is missing, has expired, or was already used.'}</p>
        <Link
          href="/forgot-password"
          className="w-full py-3 rounded-xl font-bold bg-gradient-to-r from-brand-600 to-brand-500 text-white text-sm flex items-center justify-center"
        >
          Send me a new link
        </Link>
      </div>
    );
  }

  return (
    <form onSubmit={submit} className="space-y-4" noValidate>
      <div>
        <label htmlFor="rp-password" className={LABEL}>New password</label>
        <input
          id="rp-password"
          type="password"
          required
          minLength={MIN}
          autoComplete="new-password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          className={FIELD}
        />
        <p className="text-xs text-slate-500 mt-1">At least {MIN} characters.</p>
      </div>
      <div>
        <label htmlFor="rp-confirm" className={LABEL}>Type it again</label>
        <input
          id="rp-confirm"
          type="password"
          required
          autoComplete="new-password"
          value={confirm}
          onChange={(e) => setConfirm(e.target.value)}
          className={FIELD}
        />
      </div>
      {error && (
        <p role="alert" className="text-sm text-red-700 bg-red-50 border border-red-200 rounded-xl px-3 py-2">{error}</p>
      )}
      <button
        type="submit"
        disabled={busy || !password || !confirm}
        className="w-full py-3 rounded-xl font-bold bg-gradient-to-r from-brand-600 to-brand-500 hover:brightness-110 text-white text-sm flex items-center justify-center gap-2 disabled:opacity-50"
      >
        <KeyRound className="w-4 h-4" />
        {busy ? 'Saving…' : 'Set new password and sign in'}
      </button>
      <p className="text-xs text-slate-500">This signs you out on every other device.</p>
    </form>
  );
}

export default function ResetPasswordPage() {
  return (
    <div className="flex-1 bg-paper py-16 px-4">
      <div className="max-w-md mx-auto bg-white rounded-3xl p-8 border border-slate-200 shadow-md">
        <h1 className="text-2xl font-extrabold text-slate-900 tracking-tight mb-6">Choose a new password</h1>
        <Suspense fallback={null}>
          <ResetForm />
        </Suspense>
      </div>
    </div>
  );
}
