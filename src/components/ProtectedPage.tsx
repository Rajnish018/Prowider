'use client';

import { onAuthStateChanged } from 'firebase/auth';
import { useEffect, useState } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { auth } from '../lib/firebase';

export function ProtectedPage({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const [ready, setReady] = useState(false);
  useEffect(() => onAuthStateChanged(auth, (user) => { setReady(true); if (!user) router.replace(`/login?next=${encodeURIComponent(pathname)}`); }), [pathname, router]);
  if (!ready || !auth.currentUser) return <main className="max-w-[1360px] mx-auto px-4 sm:px-6 py-16 text-sm text-slate-500">Checking session...</main>;
  return <>{children}</>;
}
