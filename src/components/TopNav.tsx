'use client';

import type { User } from 'firebase/auth';
import { usePathname, useRouter } from 'next/navigation';
import { logOut } from '../lib/firebase';

export function TopNav({ user }: { user: User | null }) {
  const pathname = usePathname();
  const router = useRouter();
  const navigate = (route: string) => router.push(route);
  const linkClass = (active: boolean) =>
    `text-sm font-medium whitespace-nowrap shrink-0 transition-colors border-b-2 py-1 ${
      active
        ? 'text-slate-900 border-blue-700'
        : 'text-slate-600 border-transparent hover:text-slate-900 hover:border-slate-300'
    }`;

  return (
    <header className="sticky top-0 z-30 bg-white/95 backdrop-blur-xs border-b border-slate-200">
      <div className="max-w-[1360px] mx-auto px-3 sm:px-6 h-16 flex items-center justify-between gap-4 sm:gap-8">
        {/* Zone 1: Single text element wordmark */}
        <button
          type="button"
          onClick={() => navigate('/request-service')}
          className="text-base sm:text-lg font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0 cursor-pointer"
          style={{ fontFamily: 'var(--font-display)' }}
        >
          Prowider
        </button>

        {/* Zone 2: Clean single-line text navigation links */}
        <nav className="flex items-center gap-3.5 sm:gap-7 overflow-x-auto" aria-label="Primary">
          <button
            type="button"
            onClick={() => navigate('/request-service')}
            className={`${linkClass(pathname === '/' || pathname === '/request-service')} text-xs sm:text-sm cursor-pointer`}
          >
            Request Service
          </button>
          <button
            type="button"
            onClick={() => navigate('/dashboard')}
            className={`${linkClass(pathname === '/dashboard')} text-xs sm:text-sm cursor-pointer`}
          >
            Dashboard
          </button>
          <button
            type="button"
            onClick={() => navigate('/test-tools')}
            className={`${linkClass(pathname === '/test-tools')} text-xs sm:text-sm cursor-pointer`}
          >
            Test Tools
          </button>
        </nav>

        {/* Zone 3: Single primary action */}
        <div className="flex items-center shrink-0">
          {user ? (
            <button
              type="button"
              onClick={() => void logOut().then(() => router.push('/request-service'))}
              className="px-4 py-2 text-xs font-semibold text-slate-800 bg-white border border-slate-300 rounded-md hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              Sign out
            </button>
          ) : (
            <button
              type="button"
              onClick={() => navigate('/login')}
              className="px-4 py-2 text-xs font-semibold text-white bg-blue-700 rounded-md hover:bg-blue-800 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              Sign in
            </button>
          )}
        </div>
      </div>
    </header>
  );
}
