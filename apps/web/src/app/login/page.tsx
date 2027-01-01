'use client';

import React, { useState } from 'react';
import { useRouter } from 'next/navigation';
import { Leaf, Lock } from 'lucide-react';

export default function LoginPage() {
  const router = useRouter();
  const [pin, setPin] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pin.trim()) return;
    setSubmitting(true);
    setError(null);
    try {
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pin: pin.trim() }),
      });
      const json = (await res.json()) as { error?: string };
      if (!res.ok) {
        setError(json.error ?? 'Could not sign in. Please check your PIN.');
        return;
      }
      router.replace('/');
      router.refresh();
    } catch {
      setError('Could not reach the clinic server. Please try again.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <main className="flex min-h-screen w-full items-center justify-center bg-[#F6F8F7] px-4 py-12">
      <div className="w-full max-w-sm overflow-hidden rounded-3xl border border-[#E6ECE9] bg-white shadow-xl">
        <div className="bg-[#0F3D33] px-6 py-7 text-center text-white">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-[#1C574A] ring-1 ring-[#D4A74A]/50">
            <Leaf className="h-6 w-6 text-[#D4A74A]" />
          </div>
          <h1 className="mt-3 text-xl font-bold tracking-tight">Rasayani Desk</h1>
          <p className="mt-1 text-xs text-[#C7DFD7]">
            Clinic Operations &amp; WhatsApp Workspace
          </p>
        </div>

        <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4 p-6">
          <div>
            <label
              htmlFor="clinic-pin"
              className="block text-sm font-semibold text-[#0F1F1B]"
            >
              Clinic Sign-In PIN
            </label>
            <p className="mt-0.5 text-xs text-[#5B6E68]">
              Enter your desk PIN to open patient messages and clinic records.
            </p>
            <div className="relative mt-3">
              <Lock className="pointer-events-none absolute left-3.5 top-3 h-4 w-4 text-[#849690]" />
              <input
                id="clinic-pin"
                type="password"
                autoComplete="current-password"
                required
                value={pin}
                onChange={(e) => setPin(e.target.value)}
                placeholder="Enter Clinic PIN"
                className="w-full rounded-xl border border-[#E6ECE9] bg-[#F6F8F7] py-2.5 pl-10 pr-4 text-sm text-[#0F1F1B] focus:border-[#0D8A5B] focus:bg-white focus:outline-none"
              />
            </div>
          </div>

          {error && (
            <div
              role="alert"
              className="rounded-xl border border-[#FECACA] bg-[#FEE2E2]/70 px-3.5 py-2.5 text-xs font-medium text-[#991B1B]"
            >
              {error}
            </div>
          )}

          <button
            type="submit"
            disabled={submitting || !pin.trim()}
            className="w-full rounded-xl bg-[#0D8A5B] py-3 text-sm font-semibold text-white shadow-sm transition hover:bg-[#0A734B] disabled:opacity-50"
          >
            {submitting ? 'Signing In...' : 'Open Clinic Desk'}
          </button>
        </form>
      </div>
    </main>
  );
}
