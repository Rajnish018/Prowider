'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { AlertCircle, RefreshCw } from 'lucide-react';
import { authFetch } from '../lib/api-client';
import type { ApiResponse, DashboardSnapshot } from '../types/api';
import { ProviderCard } from './ProviderCard';

const POLL_INTERVAL_MS = 3000;

export function DashboardPage() {
  const router = useRouter();
  const [snapshot, setSnapshot] = useState<DashboardSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshError, setRefreshError] = useState<string | null>(null);
  const [lastRefreshedAt, setLastRefreshedAt] = useState<string | null>(null);
  const [pollTick, setPollTick] = useState(0);

  const inFlightRef = useRef(false);
  const abortRef = useRef<AbortController | null>(null);

  const fetchSnapshot = useCallback(async () => {
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    const controller = new AbortController();
    abortRef.current = controller;

    try {
      const res = await authFetch('/api/dashboard', { signal: controller.signal });
      const payload = (await res.json()) as ApiResponse<DashboardSnapshot>;
      if (!res.ok || !payload.ok) {
        setRefreshError(
          !payload.ok ? payload.error.message : 'Unable to refresh dashboard data.',
        );
        return;
      }
      setSnapshot(payload.data);
      setRefreshError(null);
      setLastRefreshedAt(
        new Intl.DateTimeFormat('en-IN', {
          hour: '2-digit',
          minute: '2-digit',
          second: '2-digit',
        }).format(new Date()),
      );
      setPollTick((t) => t + 1);
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return;
      setRefreshError('Live refresh failed. Showing last known database snapshot.');
    } finally {
      inFlightRef.current = false;
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void fetchSnapshot();

    const interval = setInterval(() => {
      if (document.visibilityState === 'visible') {
        void fetchSnapshot();
      }
    }, POLL_INTERVAL_MS);

    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        void fetchSnapshot();
      }
    };

    document.addEventListener('visibilitychange', handleVisibility);
    window.addEventListener('focus', handleVisibility);

    return () => {
      clearInterval(interval);
      document.removeEventListener('visibilitychange', handleVisibility);
      window.removeEventListener('focus', handleVisibility);
      abortRef.current?.abort();
    };
  }, [fetchSnapshot]);

  return (
    <main className="max-w-[1360px] mx-auto px-4 sm:px-6 py-8 space-y-6">
      {/* Page Header */}
      <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-4 border-b border-slate-200 pb-5">
        <div className="space-y-1">
          <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-slate-900">
            Provider Dashboard
          </h1>
          <p className="text-sm text-slate-600">
            All eight providers, shared monthly quotas, and assigned customer leads update
            automatically every 3 seconds.
          </p>
        </div>

        <div className="flex items-center gap-4 shrink-0">
          {lastRefreshedAt && (
            <span className="text-xs text-slate-500 font-mono tabular-nums">
              Refreshed {lastRefreshedAt}
            </span>
          )}
          <button
            type="button"
            onClick={() => void fetchSnapshot()}
            className="h-9 px-3.5 text-xs font-medium text-slate-800 bg-white border border-slate-300 rounded-md hover:bg-slate-50 inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            Refresh
          </button>
          <button
            type="button"
            onClick={() => router.push('/test-tools')}
            className="h-9 px-3.5 text-xs font-semibold text-white bg-blue-700 rounded-md hover:bg-blue-800 whitespace-nowrap cursor-pointer"
          >
            Open test tools
          </button>
        </div>
      </div>

      {/* Refresh error banner — retains last good data */}
      {refreshError && (
        <div
          role="alert"
          className="flex items-start gap-2.5 p-3.5 text-sm text-amber-900 bg-amber-50 border border-amber-200 rounded-md"
        >
          <AlertCircle className="w-4 h-4 mt-0.5 shrink-0 text-amber-700" />
          <span>{refreshError}</span>
        </div>
      )}

      {/* Summary metrics row — flat hairline grid, no nested card soup */}
      {snapshot && (
        <section
          aria-label="Platform summary"
          className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-5 bg-white border border-slate-200 rounded-lg divide-y sm:divide-y-0 sm:divide-x divide-slate-200"
        >
          <div className="p-4">
            <div className="text-xs text-slate-500">Total leads</div>
            <div className="mt-1 text-2xl font-bold font-mono tabular-nums text-slate-900">
              {snapshot.summary.totalLeads}
            </div>
          </div>
          <div className="p-4">
            <div className="text-xs text-slate-500">Allocated</div>
            <div className="mt-1 text-2xl font-bold font-mono tabular-nums text-emerald-700">
              {snapshot.summary.allocatedLeads}
            </div>
          </div>
          <div className="p-4">
            <div className="text-xs text-slate-500">Pending leads</div>
            <div
              className={`mt-1 text-2xl font-bold font-mono tabular-nums ${
                snapshot.summary.pendingLeads > 0 ? 'text-amber-700' : 'text-slate-900'
              }`}
            >
              {snapshot.summary.pendingLeads}
            </div>
          </div>
          <div className="p-4">
            <div className="text-xs text-slate-500">Failed notifications</div>
            <div
              className={`mt-1 text-2xl font-bold font-mono tabular-nums ${
                snapshot.summary.failedNotifications > 0 ? 'text-red-700' : 'text-slate-900'
              }`}
            >
              {snapshot.summary.failedNotifications}
            </div>
          </div>
          <div className="p-4 col-span-2 sm:col-span-4 lg:col-span-1">
            <div className="text-xs text-slate-500">Rotation cursors</div>
            <div className="mt-1.5 flex flex-wrap gap-x-3 gap-y-1 text-xs font-mono tabular-nums text-slate-800">
              {snapshot.rotations.map((r) => (
                <span key={r.serviceId}>
                  S{r.serviceId}: {r.nextIndex}
                </span>
              ))}
            </div>
          </div>
        </section>
      )}

      {/* Initial Loading Skeleton */}
      {loading && !snapshot && (
        <div className="grid grid-cols-1 xl:grid-cols-2 gap-5">
          {Array.from({ length: 4 }).map((_, i) => (
            <div
              key={i}
              className="bg-white border border-slate-200 rounded-lg p-5 h-64 animate-pulse space-y-4"
            >
              <div className="h-5 w-1/3 bg-slate-200 rounded" />
              <div className="h-2 w-full bg-slate-100 rounded" />
              <div className="h-28 w-full bg-slate-100 rounded" />
            </div>
          ))}
        </div>
      )}

      {/* All 8 Providers displayed simultaneously */}
      {snapshot && (
        <div className="grid grid-cols-1 xl:grid-cols-2 gap-5">
          {snapshot.providers.map((provider) => (
            <ProviderCard
              key={provider.id}
              provider={provider}
              services={snapshot.services}
              pollTick={pollTick}
            />
          ))}
        </div>
      )}
    </main>
  );
}
