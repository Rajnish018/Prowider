'use client';

import { useCallback, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { AlertCircle, CheckCircle2, RefreshCw } from 'lucide-react';
import { authFetch } from '../lib/api-client';
import type {
  AllocationRetryResult,
  ApiResponse,
  DashboardSnapshot,
  InvariantDiagnosticsResult,
  NotificationRow,
  PaginatedResult,
  PaymentEventSummary,
  PendingLeadRow,
  TestLeadsResult,
  TestPaymentResult,
} from '../types/api';

export function TestToolsPage() {
  const router = useRouter();
  const [snapshot, setSnapshot] = useState<DashboardSnapshot | null>(null);
  const [pending, setPending] = useState<PaginatedResult<PendingLeadRow> | null>(null);
  const [notifs, setNotifs] = useState<PaginatedResult<NotificationRow> | null>(null);
  const [notifStatusFilter, setNotifStatusFilter] = useState<'ALL' | 'FAILED' | 'PENDING' | 'SENT'>('ALL');
  const [paymentEvents, setPaymentEvents] = useState<PaymentEventSummary[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);

  // Lead burst controls
  const [burstServiceId, setBurstServiceId] = useState<1 | 2 | 3>(1);
  const [burstMode, setBurstMode] = useState<'unique' | 'duplicate'>('unique');
  const [burstRunning, setBurstRunning] = useState(false);
  const [burstResult, setBurstResult] = useState<TestLeadsResult | null>(null);

  // Payment webhook simulator controls
  const [selectedProviderId, setSelectedProviderId] = useState<number>(1);
  const [paymentRunning, setPaymentRunning] = useState(false);
  const [paymentResult, setPaymentResult] = useState<TestPaymentResult | null>(null);
  const [checkoutMessage, setCheckoutMessage] = useState<string | null>(null);

  // Action feedback
  const [actionBusyId, setActionBusyId] = useState<string | null>(null);
  const [actionMessage, setActionMessage] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const [diagnostics, setDiagnostics] = useState<InvariantDiagnosticsResult | null>(null);
  const [diagnosticsBusy, setDiagnosticsBusy] = useState(false);

  const loadAll = useCallback(async () => {
    try {
      const [dashRes, pendRes, notifRes, evtRes] = await Promise.all([
        authFetch('/api/dashboard'),
        authFetch('/api/admin/pending?page=1&pageSize=25'),
        authFetch(`/api/admin/notifications?status=${notifStatusFilter}&page=1&pageSize=20`),
        authFetch('/api/admin/payment-events'),
      ]);

      const dashJson = (await dashRes.json()) as ApiResponse<DashboardSnapshot>;
      const pendJson = (await pendRes.json()) as ApiResponse<PaginatedResult<PendingLeadRow>>;
      const notifJson = (await notifRes.json()) as ApiResponse<PaginatedResult<NotificationRow>>;
      const evtJson = (await evtRes.json()) as ApiResponse<{ events: PaymentEventSummary[] }>;

      if (dashJson.ok) setSnapshot(dashJson.data);
      if (pendJson.ok) setPending(pendJson.data);
      if (notifJson.ok) setNotifs(notifJson.data);
      if (evtJson.ok) setPaymentEvents(evtJson.data.events);

      if (!dashJson.ok) setLoadError(dashJson.error.message);
      else setLoadError(null);
    } catch {
      setLoadError('Failed to load operational test data. Please check your connection.');
    }
  }, [notifStatusFilter]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  async function runLeadBurst(count: 1 | 10 | 20) {
    setBurstRunning(true);
    setActionMessage(null);
    try {
      const res = await authFetch('/api/test/leads', {
        method: 'POST',
        body: JSON.stringify({ count, serviceId: burstServiceId, mode: burstMode }),
      });
      const json = (await res.json()) as ApiResponse<TestLeadsResult>;
      if (!res.ok || !json.ok) {
        setActionMessage({ kind: 'err', text: !json.ok ? json.error.message : 'Test burst failed.' });
        return;
      }
      setBurstResult(json.data);
      await loadAll();
    } catch {
      setActionMessage({ kind: 'err', text: 'Network error running concurrent lead burst.' });
    } finally {
      setBurstRunning(false);
    }
  }

  async function handleCreatePendingCheckout() {
    setPaymentRunning(true);
    setCheckoutMessage(null);
    try {
      const res = await authFetch('/api/subscribe', {
        method: 'POST',
        body: JSON.stringify({ providerId: selectedProviderId }),
      });
      const json = (await res.json()) as ApiResponse<{
        id: string;
        amountMinor: number;
        currency: string;
        status: string;
        existing: boolean;
      }>;
      if (!res.ok || !json.ok) {
        setActionMessage({ kind: 'err', text: !json.ok ? json.error.message : 'Checkout failed.' });
        return;
      }
      setCheckoutMessage(
        `${json.data.existing ? 'Existing pending payment returned' : 'Pending payment created'}: ${json.data.id} (${json.data.currency} ${(json.data.amountMinor / 100).toFixed(2)}). Quota and subscription remain unchanged until a signed success webhook arrives.`,
      );
      await loadAll();
    } finally {
      setPaymentRunning(false);
    }
  }

  async function runWebhookScenario(scenario: 'success' | 'failure' | 'duplicate' | 'invalid-signature') {
    setPaymentRunning(true);
    setActionMessage(null);
    setCheckoutMessage(null);
    try {
      const res = await authFetch('/api/test/payments', {
        method: 'POST',
        body: JSON.stringify({ providerId: selectedProviderId, scenario }),
      });
      const json = (await res.json()) as ApiResponse<TestPaymentResult>;
      if (!res.ok || !json.ok) {
        setActionMessage({ kind: 'err', text: !json.ok ? json.error.message : 'Webhook test failed.' });
        return;
      }
      setPaymentResult(json.data);
      await loadAll();
    } catch {
      setActionMessage({ kind: 'err', text: 'Network error executing webhook scenario.' });
    } finally {
      setPaymentRunning(false);
    }
  }

  async function handleToggleProvider(providerId: number, currentActive: boolean) {
    setActionBusyId(`prov-${providerId}`);
    setActionMessage(null);
    try {
      const res = await authFetch(`/api/admin/providers/${providerId}`, {
        method: 'PATCH',
        body: JSON.stringify({ isActive: !currentActive }),
      });
      const json = (await res.json()) as ApiResponse<{ id: number; name: string; isActive: boolean }>;
      if (!res.ok || !json.ok) {
        setActionMessage({ kind: 'err', text: !json.ok ? json.error.message : 'Update failed.' });
        return;
      }
      setActionMessage({
        kind: 'ok',
        text: `${json.data.name} is now ${json.data.isActive ? 'active' : 'inactive'}.`,
      });
      await loadAll();
    } finally {
      setActionBusyId(null);
    }
  }

  async function handleRetryLead(leadId: string) {
    setActionBusyId(`lead-${leadId}`);
    setActionMessage(null);
    try {
      const res = await authFetch(`/api/admin/leads/${leadId}/retry`, { method: 'POST' });
      const json = (await res.json()) as ApiResponse<AllocationRetryResult>;
      if (!res.ok || !json.ok) {
        setActionMessage({ kind: 'err', text: !json.ok ? json.error.message : 'Retry failed.' });
        return;
      }
      setActionMessage({
        kind: json.data.status === 'ALLOCATED' ? 'ok' : 'err',
        text:
          json.data.status === 'ALLOCATED'
            ? `Lead allocated to providers ${json.data.recipientProviderIds.map((p) => `P${p}`).join(', ')}.`
            : `Lead remains PENDING: ${json.data.pendingReason}.`,
      });
      await loadAll();
    } finally {
      setActionBusyId(null);
    }
  }

  async function handleCreateFailOnceNotification() {
    setActionBusyId('create-fail-notif');
    setActionMessage(null);
    try {
      const res = await authFetch('/api/test/notification-failure', {
        method: 'POST',
        body: JSON.stringify({ serviceId: burstServiceId }),
      });
      const json = (await res.json()) as ApiResponse<{ message: string; status: string }>;
      if (!res.ok || !json.ok) {
        setActionMessage({ kind: 'err', text: !json.ok ? json.error.message : 'Could not run test.' });
        return;
      }
      setActionMessage({
        kind: json.data.status === 'ALLOCATED' ? 'ok' : 'err',
        text: json.data.message,
      });
      await loadAll();
    } finally {
      setActionBusyId(null);
    }
  }

  async function handleRetryNotification(notifId: string) {
    setActionBusyId(`notif-${notifId}`);
    setActionMessage(null);
    try {
      const res = await authFetch(`/api/admin/notifications/${notifId}/retry`, { method: 'POST' });
      const json = (await res.json()) as ApiResponse<{
        status: string;
        attempts: number;
        noOp: boolean;
      }>;
      if (!res.ok || !json.ok) {
        setActionMessage({ kind: 'err', text: !json.ok ? json.error.message : 'Retry failed.' });
        return;
      }
      setActionMessage({
        kind: json.data.status === 'SENT' ? 'ok' : 'err',
        text: json.data.noOp
          ? 'Notification was already SENT (no-op).'
          : `Notification retry finished with status ${json.data.status} (attempt ${json.data.attempts}).`,
      });
      await loadAll();
    } finally {
      setActionBusyId(null);
    }
  }

  async function handleRetryAllNotifications() {
    setActionBusyId('notif-retry-all');
    setActionMessage(null);
    try {
      const res = await authFetch('/api/admin/notifications/retry-all', { method: 'POST' });
      const json = (await res.json()) as ApiResponse<{
        attempted: number;
        sent: number;
        failed: number;
      }>;
      if (!res.ok || !json.ok) {
        setActionMessage({ kind: 'err', text: !json.ok ? json.error.message : 'Retry-all failed.' });
        return;
      }
      setActionMessage({
        kind: 'ok',
        text: `Retried ${json.data.attempted} notifications (${json.data.sent} sent, ${json.data.failed} failed).`,
      });
      await loadAll();
    } finally {
      setActionBusyId(null);
    }
  }

  async function handleRunDiagnostics() {
    setDiagnosticsBusy(true);
    try {
      const res = await authFetch('/api/admin/diagnostics');
      const json = (await res.json()) as ApiResponse<InvariantDiagnosticsResult>;
      if (json.ok) {
        setDiagnostics(json.data);
      } else {
        setActionMessage({ kind: 'err', text: json.error.message });
      }
    } finally {
      setDiagnosticsBusy(false);
    }
  }

  return (
    <main className="max-w-[1360px] mx-auto px-4 sm:px-6 py-8 space-y-8">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-4 border-b border-slate-200 pb-5">
        <div className="space-y-1">
          <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-slate-900">
            Test Tools
          </h1>
          <p className="text-sm text-slate-600">
            Exercise concurrent lead allocation, signed payment webhooks, quota recovery, and
            durable notification retries against PostgreSQL.
          </p>
        </div>
        <div className="flex items-center gap-3 shrink-0">
          <button
            type="button"
            onClick={() => void loadAll()}
            className="h-9 px-3.5 text-xs font-medium text-slate-800 bg-white border border-slate-300 rounded-md hover:bg-slate-50 inline-flex items-center gap-1.5 cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            Refresh
          </button>
          <button
            type="button"
            onClick={() => router.push('/dashboard')}
            className="h-9 px-3.5 text-xs font-semibold text-white bg-blue-700 rounded-md hover:bg-blue-800 cursor-pointer"
          >
            View dashboard
          </button>
        </div>
      </div>

      {loadError && (
        <div className="flex items-start gap-2.5 p-3.5 text-sm text-red-900 bg-red-50 border border-red-200 rounded-md">
          <AlertCircle className="w-4 h-4 mt-0.5 shrink-0" />
          <span>{loadError}</span>
        </div>
      )}

      {actionMessage && (
        <div
          role="status"
          className={`flex items-start gap-2.5 p-3.5 text-sm rounded-md border ${
            actionMessage.kind === 'ok'
              ? 'text-emerald-900 bg-emerald-50 border-emerald-200'
              : 'text-amber-900 bg-amber-50 border-amber-200'
          }`}
        >
          {actionMessage.kind === 'ok' ? (
            <CheckCircle2 className="w-4 h-4 mt-0.5 shrink-0 text-emerald-700" />
          ) : (
            <AlertCircle className="w-4 h-4 mt-0.5 shrink-0 text-amber-700" />
          )}
          <span>{actionMessage.text}</span>
        </div>
      )}

      {/* 1. Concurrent Lead Bursts */}
      <section className="bg-white border border-slate-200 rounded-lg p-6 space-y-5">
        <div className="space-y-1">
          <h2 className="text-lg font-semibold text-slate-900">1. Concurrent Lead Submission</h2>
          <p className="text-sm text-slate-600">
            Fires independent parallel database transactions with Promise.allSettled. Each request
            contends on the PostgreSQL lock, unique constraint, and atomic quota update.
          </p>
        </div>

        <div className="flex flex-wrap items-end gap-4">
          <div>
            <label htmlFor="burstService" className="block text-xs font-medium text-slate-700 mb-1">
              Target service
            </label>
            <select
              id="burstService"
              value={burstServiceId}
              onChange={(e) => setBurstServiceId(Number(e.target.value) as 1 | 2 | 3)}
              className="h-9 px-3 text-xs bg-white border border-slate-300 rounded-md"
            >
              <option value={1}>Service 1</option>
              <option value={2}>Service 2</option>
              <option value={3}>Service 3</option>
            </select>
          </div>

          <div>
            <label htmlFor="burstMode" className="block text-xs font-medium text-slate-700 mb-1">
              Mode
            </label>
            <select
              id="burstMode"
              value={burstMode}
              onChange={(e) => setBurstMode(e.target.value as 'unique' | 'duplicate')}
              className="h-9 px-3 text-xs bg-white border border-slate-300 rounded-md"
            >
              <option value="unique">Unique mobiles</option>
              <option value="duplicate">Identical mobile (duplicate test)</option>
            </select>
          </div>

          <div className="flex flex-wrap gap-2">
            {([1, 10, 20] as const).map((cnt) => (
              <button
                key={cnt}
                type="button"
                disabled={burstRunning}
                onClick={() => void runLeadBurst(cnt)}
                className="h-9 px-4 text-xs font-semibold text-white bg-blue-700 rounded-md hover:bg-blue-800 disabled:opacity-50 cursor-pointer whitespace-nowrap"
              >
                {burstRunning ? 'Running...' : `Send ${cnt} ${cnt === 1 ? 'lead' : 'parallel'}`}
              </button>
            ))}
          </div>
        </div>

        {burstResult && (
          <div className="space-y-3 border-t border-slate-200 pt-4">
            <div className="flex flex-wrap gap-x-6 gap-y-2 text-xs font-mono tabular-nums">
              <span>Service {burstResult.serviceId} ({burstResult.mode})</span>
              <span>Submitted: {burstResult.requestedCount}</span>
              <span className="text-emerald-700 font-semibold">
                Allocated: {burstResult.counts.allocated}
              </span>
              <span className="text-amber-700 font-semibold">
                Pending: {burstResult.counts.pending}
              </span>
              <span className="text-slate-700 font-semibold">
                Duplicate (409): {burstResult.counts.duplicate}
              </span>
              <span className={burstResult.counts.error > 0 ? 'text-red-700 font-semibold' : 'text-slate-500'}>
                Errors: {burstResult.counts.error}
              </span>
              <span className="text-slate-500">Elapsed: {burstResult.elapsedMs}ms</span>
            </div>

            <div className="max-h-60 overflow-y-auto border border-slate-200 rounded-md">
              <table className="w-full text-left border-collapse text-xs">
                <thead className="sticky top-0 bg-slate-50 border-b border-slate-200 text-slate-600">
                  <tr>
                    <th className="py-2 px-3">#</th>
                    <th className="py-2 px-3">Mobile</th>
                    <th className="py-2 px-3">HTTP</th>
                    <th className="py-2 px-3">Outcome</th>
                    <th className="py-2 px-3">Recipients / Reason</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 font-mono tabular-nums">
                  {burstResult.results.map((r) => (
                    <tr key={r.index}>
                      <td className="py-1.5 px-3 text-slate-500">{r.index}</td>
                      <td className="py-1.5 px-3 text-slate-800">{r.mobile}</td>
                      <td className="py-1.5 px-3">{r.httpStatus}</td>
                      <td
                        className={`py-1.5 px-3 font-semibold ${
                          r.status === 'ALLOCATED'
                            ? 'text-emerald-700'
                            : r.status === 'PENDING'
                              ? 'text-amber-700'
                              : r.status === 'DUPLICATE'
                                ? 'text-slate-600'
                                : 'text-red-700'
                        }`}
                      >
                        {r.status}
                      </td>
                      <td className="py-1.5 px-3 text-slate-600">
                        {r.recipients && r.recipients.length > 0
                          ? r.recipients.map((id) => `P${id}`).join(', ')
                          : r.pendingReason ?? r.code ?? r.message ?? '—'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </section>

      {/* 2. Payment Checkout & Signed Webhook Simulator */}
      <section className="bg-white border border-slate-200 rounded-lg p-6 space-y-5">
        <div className="space-y-1">
          <h2 className="text-lg font-semibold text-slate-900">
            2. Subscription Checkout & Signed Webhook Simulator
          </h2>
          <p className="text-sm text-slate-600">
            Signs canonical raw JSON bytes with HMAC-SHA256 on the server and runs the exact same
            verification and idempotent transaction handler as POST /api/webhook/payment-success.
          </p>
        </div>

        <div className="flex flex-wrap items-end gap-3">
          <div>
            <label htmlFor="webhookProvider" className="block text-xs font-medium text-slate-700 mb-1">
              Provider
            </label>
            <select
              id="webhookProvider"
              value={selectedProviderId}
              onChange={(e) => setSelectedProviderId(Number(e.target.value))}
              className="h-9 px-3 text-xs bg-white border border-slate-300 rounded-md"
            >
              {[1, 2, 3, 4, 5, 6, 7, 8].map((id) => (
                <option key={id} value={id}>
                  Provider {id}
                </option>
              ))}
            </select>
          </div>

          <button
            type="button"
            disabled={paymentRunning}
            onClick={() => void handleCreatePendingCheckout()}
            className="h-9 px-3.5 text-xs font-medium text-slate-800 bg-white border border-slate-300 rounded-md hover:bg-slate-50 disabled:opacity-50 cursor-pointer"
          >
            Create pending checkout
          </button>
          <button
            type="button"
            disabled={paymentRunning}
            onClick={() => void runWebhookScenario('success')}
            className="h-9 px-3.5 text-xs font-semibold text-white bg-emerald-700 rounded-md hover:bg-emerald-800 disabled:opacity-50 cursor-pointer"
          >
            Signed success
          </button>
          <button
            type="button"
            disabled={paymentRunning}
            onClick={() => void runWebhookScenario('failure')}
            className="h-9 px-3.5 text-xs font-semibold text-white bg-amber-700 rounded-md hover:bg-amber-800 disabled:opacity-50 cursor-pointer"
          >
            Signed failure
          </button>
          <button
            type="button"
            disabled={paymentRunning}
            onClick={() => void runWebhookScenario('duplicate')}
            className="h-9 px-3.5 text-xs font-semibold text-white bg-blue-700 rounded-md hover:bg-blue-800 disabled:opacity-50 cursor-pointer"
          >
            Duplicate replay
          </button>
          <button
            type="button"
            disabled={paymentRunning}
            onClick={() => void runWebhookScenario('invalid-signature')}
            className="h-9 px-3.5 text-xs font-semibold text-white bg-red-700 rounded-md hover:bg-red-800 disabled:opacity-50 cursor-pointer"
          >
            Invalid signature
          </button>
        </div>

        {checkoutMessage && (
          <p className="text-xs text-slate-700 bg-slate-50 border border-slate-200 rounded-md p-3 font-mono">
            {checkoutMessage}
          </p>
        )}

        {paymentResult && (
          <div className="border-t border-slate-200 pt-4 space-y-2 text-xs">
            <div className="flex flex-wrap gap-x-5 gap-y-1 font-mono tabular-nums">
              <span className="font-semibold text-slate-900">
                Scenario: {paymentResult.scenario} (P{paymentResult.providerId})
              </span>
              <span>HTTP: {paymentResult.httpStatus}</span>
              <span>Outcome: {paymentResult.outcome}</span>
              <span>Duplicate: {paymentResult.duplicate ? 'Yes' : 'No'}</span>
              <span>Payment: {paymentResult.paymentStatus}</span>
              {paymentResult.scenario === 'invalid-signature' && paymentResult.httpStatus === 401 && (
                <span className="text-emerald-700 font-semibold">
                  Expected rejection verified
                </span>
              )}
              {paymentResult.scenario === 'failure' && paymentResult.paymentStatus === 'FAILED' && (
                <span className="text-emerald-700 font-semibold">
                  Expected terminal failure verified
                </span>
              )}
              {paymentResult.scenario === 'duplicate' && paymentResult.duplicate && (
                <span className="text-emerald-700 font-semibold">
                  Expected duplicate protection verified
                </span>
              )}
            </div>
            <p className="text-slate-700">{paymentResult.message}</p>
            <div className="flex flex-wrap gap-x-6 gap-y-1 text-slate-600 font-mono tabular-nums">
              <span>
                Before: used {paymentResult.before.quotaUsed}/10 · remaining{' '}
                {paymentResult.before.quotaRemaining} · sub {paymentResult.before.subscriptionStatus}
              </span>
              <span>
                After: used {paymentResult.after.quotaUsed}/10 · remaining{' '}
                {paymentResult.after.quotaRemaining} · sub {paymentResult.after.subscriptionStatus}
              </span>
            </div>
            {paymentResult.replayDetail && (
              <p className="text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-md p-2.5 font-mono tabular-nums">
                Replay verification: consumed {paymentResult.replayDetail.consumedBeforeReplay} slot(s)
                after first success, replayed identical event (HTTP {paymentResult.replayDetail.httpStatus},
                duplicate={String(paymentResult.replayDetail.duplicate)}), used remained{' '}
                {paymentResult.replayDetail.usedAfterReplay}/10 (remaining{' '}
                {paymentResult.replayDetail.remainingAfterReplay}).
              </p>
            )}
          </div>
        )}

        {paymentEvents.length > 0 && (
          <div className="space-y-2 border-t border-slate-200 pt-4">
            <h3 className="text-xs font-semibold text-slate-700">Recent durable webhook events</h3>
            <div className="max-h-52 overflow-y-auto border border-slate-200 rounded-md">
              <table className="w-full text-left border-collapse text-xs">
                <thead className="sticky top-0 bg-slate-50 border-b border-slate-200 text-slate-600">
                  <tr>
                    <th className="py-2 px-3">Event ID</th>
                    <th className="py-2 px-3">Provider</th>
                    <th className="py-2 px-3">Type</th>
                    <th className="py-2 px-3">Outcome</th>
                    <th className="py-2 px-3">Reason</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 font-mono tabular-nums">
                  {paymentEvents.map((ev) => (
                    <tr key={ev.id}>
                      <td className="py-1.5 px-3 text-slate-700 truncate max-w-[180px]" title={ev.eventId}>
                        {ev.eventId}
                      </td>
                      <td className="py-1.5 px-3">{ev.providerName}</td>
                      <td className="py-1.5 px-3">{ev.eventType}</td>
                      <td
                        className={`py-1.5 px-3 font-semibold ${
                          ev.outcome === 'APPLIED'
                            ? 'text-emerald-700'
                            : ev.outcome === 'IGNORED'
                              ? 'text-amber-700'
                              : 'text-red-700'
                        }`}
                      >
                        {ev.outcome}
                      </td>
                      <td className="py-1.5 px-3 text-slate-600">{ev.reason ?? '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </section>

      {/* 3. Quotas & Provider Activation Table */}
      {snapshot && (
        <section className="bg-white border border-slate-200 rounded-lg p-6 space-y-4">
          <div className="space-y-1">
            <h2 className="text-lg font-semibold text-slate-900">
              3. Provider Quotas & Active Controls
            </h2>
            <p className="text-sm text-slate-600">
              Toggle active state to test mandatory inactivity blocking or optional provider skipping.
            </p>
          </div>
          <div className="overflow-x-auto border border-slate-200 rounded-md">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-slate-600 font-semibold">
                  <th className="py-2.5 px-3">Provider</th>
                  <th className="py-2.5 px-3">Status</th>
                  <th className="py-2.5 px-3">Subscription</th>
                  <th className="py-2.5 px-3 text-right">Used</th>
                  <th className="py-2.5 px-3 text-right">Remaining</th>
                  <th className="py-2.5 px-3 text-right">Lifetime</th>
                  <th className="py-2.5 px-3 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {snapshot.providers.map((p) => (
                  <tr key={p.id}>
                    <td className="py-2 px-3 font-medium text-slate-900">{p.name}</td>
                    <td
                      className={`py-2 px-3 font-semibold ${
                        p.isActive ? 'text-emerald-700' : 'text-red-700'
                      }`}
                    >
                      {p.isActive ? 'Active' : 'Inactive'}
                    </td>
                    <td className="py-2 px-3 text-slate-700">
                      {p.subscription.effectiveStatus === 'ACTIVE' ? 'Active' : 'Inactive'}
                    </td>
                    <td className="py-2 px-3 text-right font-mono tabular-nums">
                      {p.quota.used}/10
                    </td>
                    <td
                      className={`py-2 px-3 text-right font-mono tabular-nums font-semibold ${
                        p.quota.remaining === 0 ? 'text-red-700' : 'text-emerald-700'
                      }`}
                    >
                      {p.quota.remaining}
                    </td>
                    <td className="py-2 px-3 text-right font-mono tabular-nums">
                      {p.lifetimeReceived}
                    </td>
                    <td className="py-2 px-3 text-right">
                      <button
                        type="button"
                        disabled={actionBusyId === `prov-${p.id}`}
                        onClick={() => void handleToggleProvider(p.id, p.isActive)}
                        className="h-7 px-3 text-xs font-medium border border-slate-300 rounded-md bg-white hover:bg-slate-50 disabled:opacity-50 cursor-pointer whitespace-nowrap"
                      >
                        {p.isActive ? 'Deactivate' : 'Activate'}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* 4. Pending Allocations Queue */}
      <section className="bg-white border border-slate-200 rounded-lg p-6 space-y-4">
        <div className="space-y-1">
          <h2 className="text-lg font-semibold text-slate-900">
            4. Pending Allocations ({pending?.total ?? 0})
          </h2>
          <p className="text-sm text-slate-600">
            All-or-nothing leads saved without partial assignment. Retry the exact same lead after
            renewing quota or reactivating blocked providers.
          </p>
        </div>

        <div className="overflow-x-auto border border-slate-200 rounded-md">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="bg-slate-50 border-b border-slate-200 text-slate-600 font-semibold">
                <th className="py-2.5 px-3">Customer</th>
                <th className="py-2.5 px-3">Service</th>
                <th className="py-2.5 px-3">Pending reason</th>
                <th className="py-2.5 px-3 text-right">Attempts</th>
                <th className="py-2.5 px-3 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200">
              {!pending || pending.items.length === 0 ? (
                <tr>
                  <td colSpan={5} className="py-6 px-3 text-center text-slate-500">
                    No pending leads waiting for allocation.
                  </td>
                </tr>
              ) : (
                pending.items.map((row) => (
                  <tr key={row.id}>
                    <td className="py-2 px-3">
                      <div className="font-medium text-slate-900">{row.customerName}</div>
                      <div className="font-mono text-[11px] text-slate-500">{row.mobile}</div>
                    </td>
                    <td className="py-2 px-3 text-slate-700">{row.serviceName}</td>
                    <td className="py-2 px-3 font-mono text-amber-800">{row.pendingReason}</td>
                    <td className="py-2 px-3 text-right font-mono tabular-nums">
                      {row.allocationAttempts}
                    </td>
                    <td className="py-2 px-3 text-right">
                      <button
                        type="button"
                        disabled={actionBusyId === `lead-${row.id}`}
                        onClick={() => void handleRetryLead(row.id)}
                        className="h-7 px-3 text-xs font-semibold text-white bg-blue-700 rounded-md hover:bg-blue-800 disabled:opacity-50 cursor-pointer whitespace-nowrap"
                      >
                        Retry allocation
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* 5. Durable Notification Outbox */}
      <section className="bg-white border border-slate-200 rounded-lg p-6 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3">
          <div className="space-y-1">
            <h2 className="text-lg font-semibold text-slate-900">
              5. Notification Outbox & Recovery ({notifs?.total ?? 0})
            </h2>
            <p className="text-sm text-slate-600">
              Simulated email transport runs after allocation commits. Failures never roll back lead
              assignments and remain safely retryable without duplicates.
            </p>
          </div>
          <div className="flex flex-wrap gap-2 shrink-0">
            <button
              type="button"
              disabled={actionBusyId === 'create-fail-notif'}
              onClick={() => void handleCreateFailOnceNotification()}
              className="h-9 px-3.5 text-xs font-semibold text-white bg-amber-700 rounded-md hover:bg-amber-800 disabled:opacity-50 cursor-pointer whitespace-nowrap"
            >
              Simulate fail-once test
            </button>
            <button
              type="button"
              disabled={actionBusyId === 'notif-retry-all'}
              onClick={() => void handleRetryAllNotifications()}
              className="h-9 px-3.5 text-xs font-medium text-slate-800 bg-white border border-slate-300 rounded-md hover:bg-slate-50 disabled:opacity-50 cursor-pointer whitespace-nowrap"
            >
              Retry all failed
            </button>
          </div>
        </div>

        <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-md w-fit">
          {(['ALL', 'FAILED', 'PENDING', 'SENT'] as const).map((status) => (
            <button
              key={status}
              type="button"
              onClick={() => setNotifStatusFilter(status)}
              className={`px-3 py-1 text-xs font-medium rounded transition-colors cursor-pointer ${
                notifStatusFilter === status
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {status === 'ALL' ? 'All' : status[0] + status.slice(1).toLowerCase()}
            </button>
          ))}
        </div>

        <div className="overflow-x-auto border border-slate-200 rounded-md">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="bg-slate-50 border-b border-slate-200 text-slate-600 font-semibold">
                <th className="py-2.5 px-3">Provider</th>
                <th className="py-2.5 px-3">Lead</th>
                <th className="py-2.5 px-3">Status</th>
                <th className="py-2.5 px-3 text-right">Attempts</th>
                <th className="py-2.5 px-3">Last error</th>
                <th className="py-2.5 px-3 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200">
              {!notifs || notifs.items.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-6 px-3 text-center text-slate-500">
                    No notification records for this filter.
                  </td>
                </tr>
              ) : (
                notifs.items.map((n) => (
                  <tr key={n.id}>
                    <td className="py-2 px-3 font-medium text-slate-900 whitespace-nowrap">
                      {n.providerName}
                    </td>
                    <td className="py-2 px-3 text-slate-700 whitespace-nowrap">
                      {n.customerName} · {n.serviceName}
                    </td>
                    <td
                      className={`py-2 px-3 font-semibold ${
                        n.status === 'SENT'
                          ? 'text-emerald-700'
                          : n.status === 'FAILED'
                            ? 'text-red-700'
                            : 'text-amber-700'
                      }`}
                    >
                      {n.status}
                    </td>
                    <td className="py-2 px-3 text-right font-mono tabular-nums">{n.attempts}</td>
                    <td className="py-2 px-3 text-slate-600 max-w-[280px]">
                      <div className="truncate" title={n.lastError ?? ''}>
                        {n.lastError ?? '—'}
                      </div>
                      {n.history.length > 0 && (
                        <div className="mt-0.5 text-[11px] font-mono text-slate-500">
                          {[...n.history]
                            .reverse()
                            .map((h) => `#${h.attemptNumber} ${h.succeeded ? 'sent' : 'failed'}`)
                            .join(' · ')}
                        </div>
                      )}
                    </td>
                    <td className="py-2 px-3 text-right">
                      <button
                        type="button"
                        disabled={n.status === 'SENT' || actionBusyId === `notif-${n.id}`}
                        onClick={() => void handleRetryNotification(n.id)}
                        className="h-7 px-3 text-xs font-medium border border-slate-300 rounded-md bg-white hover:bg-slate-50 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer whitespace-nowrap"
                      >
                        {n.status === 'SENT' ? 'Sent' : 'Retry'}
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* 6. Database Invariant Diagnostics */}
      <section className="bg-white border border-slate-200 rounded-lg p-6 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div className="space-y-1">
            <h2 className="text-lg font-semibold text-slate-900">6. Integrity Diagnostics</h2>
            <p className="text-sm text-slate-600">
              Executes the three SQL consistency checks across leads, quota periods, and provider
              ownership directly in PostgreSQL.
            </p>
          </div>
          <button
            type="button"
            disabled={diagnosticsBusy}
            onClick={() => void handleRunDiagnostics()}
            className="h-9 px-4 text-xs font-semibold text-slate-900 bg-white border border-slate-300 rounded-md hover:bg-slate-50 disabled:opacity-50 cursor-pointer whitespace-nowrap"
          >
            {diagnosticsBusy ? 'Checking...' : 'Run integrity check'}
          </button>
        </div>

        {diagnostics && (
          <div
            className={`p-4 rounded-md border text-xs font-mono tabular-nums space-y-1 ${
              diagnostics.healthy
                ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                : 'bg-red-50 border-red-200 text-red-900'
            }`}
          >
            <p className="font-semibold">
              {diagnostics.healthy
                ? 'All PostgreSQL consistency checks returned 0 mismatches.'
                : 'Invariant mismatch detected — inspect details below.'}
            </p>
            <p>Lead assignment count mismatches: {diagnostics.leadAssignmentMismatches.length}</p>
            <p>Quota period usage mismatches: {diagnostics.quotaUsageMismatches.length}</p>
            <p>Cross-provider period mismatches: {diagnostics.crossProviderPeriodMismatches.length}</p>
          </div>
        )}
      </section>
    </main>
  );
}
