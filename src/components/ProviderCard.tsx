'use client';

import { useEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, Search, X } from 'lucide-react';
import { authFetch } from '../lib/api-client';
import type {
  ApiResponse,
  PaginatedResult,
  ProviderDashboardCard,
  ProviderLeadRow,
  ServiceItem,
} from '../types/api';

interface ProviderCardProps {
  provider: ProviderDashboardCard;
  services: ServiceItem[];
  pollTick: number;
}

function formatDateTime(iso: string): string {
  try {
    return new Intl.DateTimeFormat('en-IN', {
      day: '2-digit',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
    }).format(new Date(iso));
  } catch {
    return iso;
  }
}

export function ProviderCard({ provider, services, pollTick }: ProviderCardProps) {
  const [searchInput, setSearchInput] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [serviceFilter, setServiceFilter] = useState<string>('');
  const [page, setPage] = useState(1);
  const pageSize = 5;

  const [leadsData, setLeadsData] = useState<PaginatedResult<ProviderLeadRow>>(provider.leads);
  const [loadingLeads, setLoadingLeads] = useState(false);
  const [fetchError, setFetchError] = useState<string | null>(null);

  const isFilteredOrPaged =
    debouncedSearch !== '' || serviceFilter !== '' || page !== 1;

  // Debounce search input ~250ms
  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedSearch(searchInput.trim());
      setPage(1);
    }, 250);
    return () => clearTimeout(timer);
  }, [searchInput]);

  // Sync default page 1 unfiltered snapshot when parent polls
  useEffect(() => {
    if (!isFilteredOrPaged) {
      setLeadsData(provider.leads);
      setFetchError(null);
    }
  }, [provider.leads, isFilteredOrPaged]);

  const activeRequestId = useRef(0);

  // Fetch filtered / paginated leads when filters, page, or pollTick changes
  useEffect(() => {
    if (!isFilteredOrPaged) return;
    const reqId = ++activeRequestId.current;
    const controller = new AbortController();
    setLoadingLeads(true);

    const params = new URLSearchParams({
      page: String(page),
      pageSize: String(pageSize),
    });
    if (debouncedSearch) params.set('search', debouncedSearch);
    if (serviceFilter) params.set('serviceId', serviceFilter);

    authFetch(`/api/providers/${provider.id}/leads?${params.toString()}`, {
      signal: controller.signal,
    })
      .then((res) => res.json() as Promise<ApiResponse<PaginatedResult<ProviderLeadRow>>>)
      .then((payload) => {
        if (reqId !== activeRequestId.current) return;
        if (payload.ok) {
          setLeadsData(payload.data);
          setFetchError(null);
          if (payload.data.page !== page) {
            setPage(payload.data.page);
          }
        } else {
          setFetchError(payload.error.message);
        }
      })
      .catch((err) => {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        if (reqId !== activeRequestId.current) return;
        setFetchError('Failed to refresh leads.');
      })
      .finally(() => {
        if (reqId === activeRequestId.current) setLoadingLeads(false);
      });

    return () => controller.abort();
  }, [provider.id, debouncedSearch, serviceFilter, page, pollTick, isFilteredOrPaged]);

  const usedPercent = Math.min(100, Math.round((provider.quota.used / provider.quota.capacity) * 100));
  const quotaBarColor =
    provider.quota.remaining === 0
      ? 'bg-red-600'
      : provider.quota.remaining <= 2
        ? 'bg-amber-600'
        : 'bg-blue-700';

  const serviceSummary = provider.memberships
    .map((m) => `${m.serviceName} (${m.mandatory ? 'Mandatory' : 'Optional'})`)
    .join(' · ');

  return (
    <section
      aria-label={provider.name}
      className="bg-white border border-slate-200 rounded-lg p-5 space-y-4"
    >
      {/* Header row — zero pills, clean inline metadata */}
      <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3 border-b border-slate-200 pb-4">
        <div className="space-y-1 min-w-0">
          <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-1">
            <h2 className="text-base font-bold text-slate-900">{provider.name}</h2>
            <span
              className={`text-xs font-semibold ${
                provider.isActive ? 'text-emerald-700' : 'text-red-700'
              }`}
            >
              {provider.isActive ? 'Active' : 'Inactive'}
            </span>
            <span className="text-xs text-slate-300" aria-hidden="true">·</span>
            <span
              className={`text-xs font-medium ${
                provider.subscription.effectiveStatus === 'ACTIVE'
                  ? 'text-emerald-700'
                  : 'text-slate-500'
              }`}
            >
              Subscription: {provider.subscription.effectiveStatus === 'ACTIVE' ? 'Active' : 'Inactive'}
              {provider.hasPendingPayment ? ' (payment pending)' : ''}
            </span>
          </div>
          <p className="text-xs text-slate-600">{serviceSummary}</p>
        </div>

        <div className="grid grid-cols-4 gap-4 sm:gap-5 text-right shrink-0">
          <div>
            <div className="text-[11px] text-slate-500">Quota</div>
            <div className="text-sm font-semibold font-mono tabular-nums text-slate-900">
              {provider.quota.capacity}
            </div>
          </div>
          <div>
            <div className="text-[11px] text-slate-500">Used</div>
            <div className="text-sm font-semibold font-mono tabular-nums text-slate-900">
              {provider.quota.used}
            </div>
          </div>
          <div>
            <div className="text-[11px] text-slate-500">Remaining</div>
            <div
              className={`text-sm font-semibold font-mono tabular-nums ${
                provider.quota.remaining === 0 ? 'text-red-700' : 'text-emerald-700'
              }`}
            >
              {provider.quota.remaining}
            </div>
          </div>
          <div>
            <div className="text-[11px] text-slate-500">Lifetime</div>
            <div className="text-sm font-semibold font-mono tabular-nums text-slate-900">
              {provider.lifetimeReceived}
            </div>
          </div>
        </div>
      </div>

      {/* Quota bar */}
      <div className="space-y-1">
        <div className="w-full h-2 bg-slate-100 rounded-sm overflow-hidden">
          <div
            className={`h-full transition-all duration-300 ${quotaBarColor}`}
            style={{ width: `${usedPercent}%` }}
          />
        </div>
        <div className="flex items-center justify-between text-[11px] text-slate-500">
          <span>
            Period source: {provider.quota.source ?? 'Pending'}
            {provider.quota.isExpiredEffective ? ' (effective rollover ready)' : ''}
          </span>
          <span className="font-mono tabular-nums">
            {provider.quota.used}/{provider.quota.capacity} used ({usedPercent}%)
          </span>
        </div>
      </div>

      {/* Search + Service filter bar */}
      <div className="flex flex-col sm:flex-row gap-2.5">
        <div className="relative flex-1 min-w-0">
          <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="search"
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
            placeholder="Search name, mobile, city, or description"
            aria-label={`Search leads for ${provider.name}`}
            className="w-full h-9 pl-8 pr-3 text-xs text-slate-900 bg-white border border-slate-300 rounded-md focus:border-blue-700 focus:ring-2 focus:ring-blue-700/15"
          />
        </div>

        <select
          value={serviceFilter}
          onChange={(e) => {
            setServiceFilter(e.target.value);
            setPage(1);
          }}
          aria-label={`Filter service for ${provider.name}`}
          className="h-9 px-2.5 text-xs text-slate-900 bg-white border border-slate-300 rounded-md focus:border-blue-700 focus:ring-2 focus:ring-blue-700/15 sm:w-36"
        >
          <option value="">All services</option>
          {services
            .filter((s) => provider.memberships.some((m) => m.serviceId === s.id))
            .map((svc) => (
              <option key={svc.id} value={String(svc.id)}>
                {svc.name}
              </option>
            ))}
        </select>

        {(searchInput !== '' || serviceFilter !== '') && (
          <button
            type="button"
            onClick={() => {
              setSearchInput('');
              setDebouncedSearch('');
              setServiceFilter('');
              setPage(1);
            }}
            className="h-9 px-3 text-xs font-medium text-slate-700 bg-slate-100 rounded-md hover:bg-slate-200 inline-flex items-center justify-center gap-1 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <X className="w-3 h-3" />
            Clear
          </button>
        )}
      </div>

      {fetchError && (
        <p className="text-xs text-red-700">{fetchError}</p>
      )}

      {/* Leads table */}
      <div className="overflow-x-auto border border-slate-200 rounded-md">
        <table className="w-full text-left border-collapse text-xs">
          <thead>
            <tr className="bg-slate-50 border-b border-slate-200 text-slate-600 font-semibold">
              <th className="py-2.5 px-3 whitespace-nowrap">Customer</th>
              <th className="py-2.5 px-3 whitespace-nowrap">Mobile</th>
              <th className="py-2.5 px-3 whitespace-nowrap">City</th>
              <th className="py-2.5 px-3 whitespace-nowrap">Service</th>
              <th className="py-2.5 px-3">Description</th>
              <th className="py-2.5 px-3 whitespace-nowrap text-right">Received</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-200">
            {leadsData.items.length === 0 ? (
              <tr>
                <td colSpan={6} className="py-6 px-3 text-center text-slate-500">
                  {loadingLeads
                    ? 'Loading leads...'
                    : searchInput || serviceFilter
                      ? 'No leads match your current filter.'
                      : 'No leads assigned to this provider yet.'}
                </td>
              </tr>
            ) : (
              leadsData.items.map((lead) => (
                <tr key={lead.assignmentId} className="hover:bg-slate-50/70 transition-colors">
                  <td className="py-2.5 px-3 font-medium text-slate-900 whitespace-nowrap">
                    {lead.customerName}
                  </td>
                  <td className="py-2.5 px-3 font-mono tabular-nums text-slate-700 whitespace-nowrap">
                    {lead.mobile}
                  </td>
                  <td className="py-2.5 px-3 text-slate-700 whitespace-nowrap">{lead.city}</td>
                  <td className="py-2.5 px-3 text-slate-700 whitespace-nowrap">{lead.serviceName}</td>
                  <td className="py-2.5 px-3 text-slate-600 min-w-[200px] max-w-[320px] truncate" title={lead.description}>
                    {lead.description}
                  </td>
                  <td className="py-2.5 px-3 font-mono tabular-nums text-slate-500 whitespace-nowrap text-right">
                    {formatDateTime(lead.receivedAt)}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      {/* Pagination footer */}
      <div className="flex items-center justify-between text-xs text-slate-600">
        <span className="tabular-nums">
          {leadsData.total} {leadsData.total === 1 ? 'lead' : 'leads'}
          {loadingLeads ? ' · updating...' : ''}
        </span>
        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={leadsData.page <= 1}
            onClick={() => setPage((p) => Math.max(1, p - 1))}
            className="h-8 px-2.5 inline-flex items-center gap-1 border border-slate-300 rounded-md bg-white text-slate-700 hover:bg-slate-50 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
          >
            <ChevronLeft className="w-3.5 h-3.5" />
            Prev
          </button>
          <span className="font-mono tabular-nums text-slate-700 px-1">
            {leadsData.page} / {leadsData.totalPages}
          </span>
          <button
            type="button"
            disabled={leadsData.page >= leadsData.totalPages}
            onClick={() => setPage((p) => Math.min(leadsData.totalPages, p + 1))}
            className="h-8 px-2.5 inline-flex items-center gap-1 border border-slate-300 rounded-md bg-white text-slate-700 hover:bg-slate-50 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
          >
            Next
            <ChevronRight className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>
    </section>
  );
}
