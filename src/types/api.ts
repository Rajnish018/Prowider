export interface ApiSuccess<T> {
  ok: true;
  data: T;
}

export interface ApiFailure {
  ok: false;
  error: {
    code: string;
    message: string;
    fieldErrors?: Record<string, string>;
    requestId?: string;
  };
}

export type ApiResponse<T> = ApiSuccess<T> | ApiFailure;

export interface ServiceItem {
  id: number;
  name: string;
}

export interface ProviderMembershipSummary {
  serviceId: number;
  serviceName: string;
  mandatory: boolean;
  optionalOrder: number | null;
}

export interface ProviderSubscriptionSummary {
  storedStatus: 'INACTIVE' | 'ACTIVE';
  effectiveStatus: 'INACTIVE' | 'ACTIVE';
  activeFrom: string | null;
  activeUntil: string | null;
}

export interface ProviderQuotaSummary {
  periodId: string | null;
  capacity: number;
  used: number;
  remaining: number;
  startsAt: string | null;
  endsAt: string | null;
  source: 'INITIAL' | 'ROLLOVER' | 'PAYMENT' | null;
  isExpiredEffective: boolean;
}

export interface ProviderLeadRow {
  assignmentId: string;
  leadId: string;
  customerName: string;
  mobile: string;
  city: string;
  serviceId: number;
  serviceName: string;
  description: string;
  receivedAt: string;
}

export interface PaginatedResult<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

export interface ProviderDashboardCard {
  id: number;
  name: string;
  email: string;
  isActive: boolean;
  memberships: ProviderMembershipSummary[];
  quota: ProviderQuotaSummary;
  lifetimeReceived: number;
  subscription: ProviderSubscriptionSummary;
  hasPendingPayment: boolean;
  leads: PaginatedResult<ProviderLeadRow>;
}

export interface DashboardSnapshot {
  generatedAt: string;
  services: ServiceItem[];
  rotations: Array<{ serviceId: number; serviceName: string; nextIndex: number }>;
  summary: {
    totalLeads: number;
    allocatedLeads: number;
    pendingLeads: number;
    failedNotifications: number;
    pendingNotifications: number;
  };
  providers: ProviderDashboardCard[];
}

export interface PendingLeadRow {
  id: string;
  customerName: string;
  mobile: string;
  city: string;
  serviceId: number;
  serviceName: string;
  description: string;
  pendingReason: string | null;
  allocationAttempts: number;
  createdAt: string;
}

export interface NotificationAttemptSummary {
  attemptNumber: number;
  succeeded: boolean;
  error: string | null;
  attemptedAt: string;
}

export interface NotificationRow {
  id: string;
  assignmentId: string;
  leadId: string;
  customerName: string;
  providerId: number;
  providerName: string;
  serviceName: string;
  status: 'PENDING' | 'FAILED' | 'SENT';
  attempts: number;
  lastError: string | null;
  lastAttemptAt: string | null;
  sentAt: string | null;
  simulateFailuresLeft: number;
  updatedAt: string;
  history: NotificationAttemptSummary[];
}

export interface PaymentEventSummary {
  id: string;
  eventId: string;
  paymentId: string;
  eventType: string;
  outcome: 'APPLIED' | 'IGNORED' | 'REJECTED';
  reason: string | null;
  receivedAt: string;
  providerId: number;
  providerName: string;
  paymentStatus: 'PENDING' | 'SUCCEEDED' | 'FAILED';
  amountMinor: number;
  currency: string;
}

export interface CreateLeadResult {
  leadId: string;
  status: 'ALLOCATED' | 'PENDING';
  message: string;
}

export interface AllocationRetryResult {
  leadId: string;
  status: 'ALLOCATED' | 'PENDING';
  pendingReason: string | null;
  recipientProviderIds: number[];
  alreadyAllocated: boolean;
}

export interface TestLeadsResult {
  serviceId: number;
  mode: 'unique' | 'duplicate';
  requestedCount: number;
  elapsedMs: number;
  counts: {
    allocated: number;
    pending: number;
    duplicate: number;
    error: number;
  };
  results: Array<{
    index: number;
    mobile: string;
    httpStatus: number;
    status: 'ALLOCATED' | 'PENDING' | 'DUPLICATE' | 'ERROR';
    leadId?: string;
    pendingReason?: string | null;
    recipients?: number[];
    code?: string;
    message?: string;
  }>;
}

export interface TestPaymentResult {
  scenario: 'success' | 'failure' | 'duplicate' | 'invalid-signature';
  providerId: number;
  paymentId: string;
  eventId: string;
  httpStatus: number;
  outcome: string;
  duplicate: boolean;
  message: string;
  before: {
    quotaUsed: number;
    quotaRemaining: number;
    subscriptionStatus: 'INACTIVE' | 'ACTIVE';
  };
  after: {
    quotaUsed: number;
    quotaRemaining: number;
    subscriptionStatus: 'INACTIVE' | 'ACTIVE';
  };
  paymentStatus: 'PENDING' | 'SUCCEEDED' | 'FAILED';
  replayDetail?: {
    httpStatus: number;
    duplicate: boolean;
    outcome: string;
    consumedBeforeReplay: number;
    usedAfterReplay: number;
    remainingAfterReplay: number;
  };
}

export interface InvariantDiagnosticsResult {
  checkedAt: string;
  healthy: boolean;
  leadAssignmentMismatches: Array<{ leadId: string; status: string; assignmentCount: number }>;
  quotaUsageMismatches: Array<{ quotaPeriodId: string; used: number; assignmentCount: number }>;
  crossProviderPeriodMismatches: Array<{ assignmentId: string; assignmentProviderId: number; periodProviderId: number }>;
}
