import { Suspense } from 'react';
import { LoginPage } from '../../components/LoginPage';

export default function LoginRoute() {
  return <Suspense fallback={<main className="max-w-[440px] mx-auto px-4 sm:px-6 py-16 text-sm text-slate-500">Loading sign in...</main>}><LoginPage /></Suspense>;
}
