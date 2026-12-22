'use client';

import { onAuthStateChanged, type User } from 'firebase/auth';
import { useEffect, useState } from 'react';
import { TopNav } from './TopNav';
import { auth } from '../lib/firebase';

export function AppShell({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  useEffect(() => onAuthStateChanged(auth, setUser), []);
  return <div className="min-h-screen bg-slate-50 text-slate-900 flex flex-col"><TopNav user={user} /><div className="flex-1">{children}</div><footer className="border-t border-slate-200 bg-white mt-12"><div className="max-w-[1360px] mx-auto px-4 sm:px-6 py-5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 text-xs text-slate-500"><span>Prowider · Lead Distribution Platform</span><span>PostgreSQL transactional allocation · Rolling 30-day quotas · Simulated email notifications</span></div></footer></div>;
}
