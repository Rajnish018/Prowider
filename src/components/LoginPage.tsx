'use client';

import { useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { AlertCircle } from 'lucide-react';
import { signInWithGoogle } from '../lib/firebase';

export function LoginPage() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const next = searchParams.get('next');
  const destination = next === '/test-tools' ? '/test-tools' : '/dashboard';
  const redirectLabel = destination === '/test-tools' ? 'test tools' : 'the provider dashboard';
  const [signingIn, setSigningIn] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleGoogleSignIn() {
    setSigningIn(true);
    setError(null);
    try {
      await signInWithGoogle();
      router.replace(destination);
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'Unable to complete sign-in. Please try again.';
      setError(message.includes('popup-closed') ? 'Sign-in window was closed before completing.' : message);
    } finally {
      setSigningIn(false);
    }
  }

  return (
    <main className="max-w-[440px] mx-auto px-4 sm:px-6 py-16 sm:py-24">
      <div className="bg-white border border-slate-200 rounded-lg p-8 space-y-6">
        <div className="space-y-2">
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">Admin sign in</h1>
          <p className="text-sm text-slate-600 leading-relaxed">
            Sign in with your Google account to access {redirectLabel}, provider quotas, pending
            allocations, webhook simulation, and notification recovery.
          </p>
        </div>

        {error && (
          <div className="flex items-start gap-2.5 p-3.5 text-sm text-red-800 bg-red-50 border border-red-200 rounded-md">
            <AlertCircle className="w-4 h-4 mt-0.5 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        <button
          type="button"
          onClick={handleGoogleSignIn}
          disabled={signingIn}
          className="w-full h-11 px-4 text-sm font-semibold text-white bg-blue-700 rounded-md hover:bg-blue-800 disabled:opacity-60 disabled:cursor-not-allowed transition-colors cursor-pointer"
        >
          {signingIn ? 'Signing in...' : 'Continue with Google'}
        </button>

        <p className="text-xs text-slate-500 leading-relaxed">
          All dashboard and test-tool requests verify your Firebase ID token on the server before
          reading or modifying PostgreSQL records.
        </p>
      </div>
    </main>
  );
}
