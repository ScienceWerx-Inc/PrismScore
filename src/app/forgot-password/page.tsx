'use client';

import { useState } from 'react';
import Link from 'next/link';
import { Mail } from 'lucide-react';

const LABEL = 'block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1.5';
const FIELD =
  'w-full px-4 py-2.5 rounded-xl border border-slate-300 focus:outline-none focus:ring-2 focus:ring-brand-500 text-sm bg-white';

export default function ForgotPasswordPage() {
  const [email, setEmail] = useState('');
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const res = await fetch('/api/auth/forgot-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email }),
      });
      if (!res.ok) throw new Error();
      setSent(true);
    } catch {
      setError('Something went wrong. Please try again.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex-1 bg-paper py-16 px-4">
      <div className="max-w-md mx-auto bg-white rounded-3xl p-8 border border-slate-200 shadow-md">
        <h1 className="text-2xl font-extrabold text-slate-900 tracking-tight">Reset your password</h1>
        {sent ? (
          <div className="mt-4 space-y-3 text-sm text-slate-700" role="status">
            <p>
              If <strong>{email}</strong> has a PrismScore account, a reset link is on its way. It works once, for 30 minutes.
            </p>
            <p className="text-slate-500">No email after a few minutes? Check spam, or make sure it is the work email you signed up with.</p>
          </div>
        ) : (
          <>
            <p className="text-sm text-slate-600 mt-1 mb-6">Enter the work email you signed up with and we&apos;ll email you a link to choose a new password.</p>
            <form onSubmit={submit} className="space-y-4" noValidate>
              <div>
                <label htmlFor="fp-email" className={LABEL}>Work email</label>
                <input
                  id="fp-email"
                  type="email"
                  required
                  autoComplete="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  className={FIELD}
                />
              </div>
              {error && (
                <p role="alert" className="text-sm text-red-700 bg-red-50 border border-red-200 rounded-xl px-3 py-2">{error}</p>
              )}
              <button
                type="submit"
                disabled={busy || !email.includes('@')}
                className="w-full py-3 rounded-xl font-bold bg-gradient-to-r from-brand-600 to-brand-500 hover:brightness-110 text-white text-sm flex items-center justify-center gap-2 disabled:opacity-50"
              >
                <Mail className="w-4 h-4" />
                {busy ? 'Sending…' : 'Email me a reset link'}
              </button>
            </form>
          </>
        )}
        <p className="text-xs text-slate-500 mt-6 text-center">
          <Link href="/sign-in" className="text-brand-700 underline">Back to sign in</Link>
        </p>
      </div>
    </div>
  );
}
