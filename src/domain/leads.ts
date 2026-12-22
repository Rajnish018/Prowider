import { and, asc, count, desc, eq, ilike, isNull, or, sql } from 'drizzle-orm';
import { db, type DbTransaction } from '../db/index.ts';
import {
  leadAssignments,
  leads,
  notifications,
  payments,
  providerServices,
  providers,
  quotaPeriods,
  rotationStates,
  services,
  subscriptions,
} from '../db/schema.ts';
import { AppError, extractPgCode, extractPgConstraint } from '../lib/errors.ts';
import { withBusinessTransaction, withConsistentRead } from '../lib/transaction.ts';
import { normalizeMobile } from '../lib/validation.ts';
import type {
  AllocationRetryResult,
  CreateLeadResult,
  DashboardSnapshot,
  PaginatedResult,
  PendingLeadRow,
  ProviderLeadRow,
  ServiceItem,
} from '../types/api.ts';
import { allocateExistingLead, type AllocationInternalOptions } from './allocation.ts';
import { dispatchNotificationBatch } from './notifications.ts';
import { computeEffectiveQuotaView, computeEffectiveSubscriptionView } from './quota.ts';

export interface CreateEnquiryInput {
  customerName: string;
  mobile: string;
  city: string;
  serviceId: number;
  description: string;
}

export interface CreateEnquiryDetailedResult extends CreateLeadResult {
  pendingReason: string | null;
  recipientProviderIds: number[];
  newNotificationIds: string[];
  normalizedMobile: string;
}

export async function getServices(): Promise<ServiceItem[]> {
  return db
    .select({ id: services.id, name: services.name })
    .from(services)
    .orderBy(asc(services.id));
}

export async function createEnquiry(
  input: CreateEnquiryInput,
  internalOptions?: AllocationInternalOptions,
): Promise<CreateEnquiryDetailedResult> {
  const normalizedMobile = normalizeMobile(input.mobile);
  if (!normalizedMobile) {
    throw new AppError(422, 'VALIDATION_ERROR', 'Invalid mobile number.', {
      mobile: 'Enter a valid 10-digit Indian mobile number (with optional +91 prefix).',
    });
  }

  let outcome;
  try {
    outcome = await withBusinessTransaction(async (tx) => {
      const svc = await tx
        .select({ id: services.id })
        .from(services)
        .where(eq(services.id, input.serviceId))
        .limit(1);
      if (svc.length !== 1) {
        throw new AppError(422, 'VALIDATION_ERROR', 'Selected service does not exist.', {
          serviceId: 'Please choose one of the three available services.',
        });
      }

      const inserted = await tx
        .insert(leads)
        .values({
          customerName: input.customerName.trim(),
          mobile: normalizedMobile,
          city: input.city.trim(),
          serviceId: input.serviceId,
          description: input.description.trim(),
          status: 'PENDING',
          pendingReason: 'NOT_ATTEMPTED',
          allocationAttempts: 0,
        })
        .returning({ id: leads.id });

      const leadId = inserted[0]?.id;
      if (!leadId) {
        throw new AppError(500, 'LEAD_CREATE_FAILED', 'Could not persist enquiry.');
      }

      return allocateExistingLead(tx, leadId, internalOptions);
    });
  } catch (error) {
    if (error instanceof AppError) throw error;
    const pgCode = extractPgCode(error);
    const pgConstraint = extractPgConstraint(error);
    if (pgCode === '23505' && (pgConstraint === 'leads_mobile_service_idx' || !pgConstraint)) {
      throw new AppError(
        409,
        'DUPLICATE_ENQUIRY',
        'An enquiry already exists for this mobile number and service.',
      );
    }
    throw error;
  }

  // Post-commit simulated notification dispatch (never rolls back saved lead)
  if (outcome.newNotificationIds.length > 0) {
    await dispatchNotificationBatch(outcome.newNotificationIds);
  }

  return {
    leadId: outcome.leadId,
    status: outcome.status,
    pendingReason: outcome.pendingReason,
    recipientProviderIds: outcome.recipientProviderIds,
    newNotificationIds: outcome.newNotificationIds,
    normalizedMobile,
    message:
      outcome.status === 'ALLOCATED'
        ? 'Your enquiry has been received.'
        : 'Your enquiry is saved and awaiting allocation.',
  };
}

export async function retryPendingLead(leadId: string): Promise<AllocationRetryResult> {
  const outcome = await withBusinessTransaction(async (tx) => allocateExistingLead(tx, leadId));

  if (outcome.newNotificationIds.length > 0) {
    await dispatchNotificationBatch(outcome.newNotificationIds);
  }

  return {
    leadId: outcome.leadId,
    status: outcome.status,
    pendingReason: outcome.pendingReason,
    recipientProviderIds: outcome.recipientProviderIds,
    alreadyAllocated: outcome.alreadyAllocated,
  };
}

export async function toggleProviderActive(
  providerId: number,
  isActive: boolean,
): Promise<{ id: number; name: string; isActive: boolean }> {
  return withBusinessTransaction(async (tx) => {
    const updated = await tx
      .update(providers)
      .set({ isActive, updatedAt: new Date() })
      .where(eq(providers.id, providerId))
      .returning({ id: providers.id, name: providers.name, isActive: providers.isActive });

    if (!updated[0]) {
      throw new AppError(404, 'PROVIDER_NOT_FOUND', `Provider ${providerId} not found.`);
    }
    return updated[0];
  });
}

export async function listPendingLeads(
  page: number,
  pageSize: number,
): Promise<PaginatedResult<PendingLeadRow>> {
  const totalRes = await db
    .select({ total: count() })
    .from(leads)
    .where(eq(leads.status, 'PENDING'));
  const total = Number(totalRes[0]?.total ?? 0);
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const safePage = Math.min(Math.max(1, page), totalPages);
  const offset = (safePage - 1) * pageSize;

  const rows = await db
    .select({
      id: leads.id,
      customerName: leads.customerName,
      mobile: leads.mobile,
      city: leads.city,
      serviceId: leads.serviceId,
      serviceName: services.name,
      description: leads.description,
      pendingReason: leads.pendingReason,
      allocationAttempts: leads.allocationAttempts,
      createdAt: leads.createdAt,
    })
    .from(leads)
    .innerJoin(services, eq(leads.serviceId, services.id))
    .where(eq(leads.status, 'PENDING'))
    .orderBy(desc(leads.createdAt), desc(leads.id))
    .limit(pageSize)
    .offset(offset);

  return {
    items: rows.map((r) => ({
      ...r,
      createdAt: r.createdAt.toISOString(),
    })),
    total,
    page: safePage,
    pageSize,
    totalPages,
  };
}

async function queryProviderLeadsWithTx(
  tx: DbTransaction,
  providerId: number,
  params: { search?: string; serviceId?: number; page: number; pageSize: number },
): Promise<PaginatedResult<ProviderLeadRow>> {
  const conditions = [eq(leadAssignments.providerId, providerId)];

  if (params.serviceId !== undefined) {
    conditions.push(eq(leads.serviceId, params.serviceId));
  }

  const trimmedSearch = params.search?.trim();
  if (trimmedSearch) {
    const pattern = `%${trimmedSearch}%`;
    const searchCond = or(
      ilike(leads.customerName, pattern),
      ilike(leads.mobile, pattern),
      ilike(leads.city, pattern),
      ilike(leads.description, pattern),
    );
    if (searchCond) conditions.push(searchCond);
  }

  const whereClause = and(...conditions);

  const totalRes = await tx
    .select({ total: count() })
    .from(leadAssignments)
    .innerJoin(leads, eq(leadAssignments.leadId, leads.id))
    .where(whereClause);

  const total = Number(totalRes[0]?.total ?? 0);
  const totalPages = Math.max(1, Math.ceil(total / params.pageSize));
  const safePage = Math.min(Math.max(1, params.page), totalPages);
  const offset = (safePage - 1) * params.pageSize;

  const rows = await tx
    .select({
      assignmentId: leadAssignments.id,
      leadId: leads.id,
      customerName: leads.customerName,
      mobile: leads.mobile,
      city: leads.city,
      serviceId: leads.serviceId,
      serviceName: services.name,
      description: leads.description,
      receivedAt: leadAssignments.receivedAt,
    })
    .from(leadAssignments)
    .innerJoin(leads, eq(leadAssignments.leadId, leads.id))
    .innerJoin(services, eq(leads.serviceId, services.id))
    .where(whereClause)
    .orderBy(desc(leadAssignments.receivedAt), desc(leadAssignments.id))
    .limit(params.pageSize)
    .offset(offset);

  return {
    items: rows.map((r) => ({
      ...r,
      receivedAt: r.receivedAt.toISOString(),
    })),
    total,
    page: safePage,
    pageSize: params.pageSize,
    totalPages,
  };
}

export async function getProviderLeads(
  providerId: number,
  params: { search?: string; serviceId?: number; page: number; pageSize: number },
): Promise<PaginatedResult<ProviderLeadRow>> {
  return withConsistentRead(async (tx) => {
    const exists = await tx
      .select({ id: providers.id })
      .from(providers)
      .where(eq(providers.id, providerId))
      .limit(1);
    if (exists.length !== 1) {
      throw new AppError(404, 'PROVIDER_NOT_FOUND', `Provider ${providerId} not found.`);
    }
    return queryProviderLeadsWithTx(tx, providerId, params);
  });
}

export async function getDashboardSnapshot(): Promise<DashboardSnapshot> {
  return withConsistentRead(async (tx) => {
    const timeRes = await tx.execute<{ now: Date }>(sql`SELECT NOW() AS now`);
    const now = timeRes.rows[0]?.now ? new Date(timeRes.rows[0].now) : new Date();

    const serviceRows = await tx
      .select({ id: services.id, name: services.name })
      .from(services)
      .orderBy(asc(services.id));
    const serviceMap = new Map(serviceRows.map((s) => [s.id, s.name]));

    const rotationRows = await tx
      .select({ serviceId: rotationStates.serviceId, nextIndex: rotationStates.nextIndex })
      .from(rotationStates)
      .orderBy(asc(rotationStates.serviceId));

    const providerRows = await tx
      .select({
        id: providers.id,
        name: providers.name,
        email: providers.email,
        isActive: providers.isActive,
      })
      .from(providers)
      .orderBy(asc(providers.id));

    const membershipRows = await tx
      .select({
        providerId: providerServices.providerId,
        serviceId: providerServices.serviceId,
        mandatory: providerServices.mandatory,
        optionalOrder: providerServices.optionalOrder,
      })
      .from(providerServices)
      .orderBy(asc(providerServices.serviceId));

    const openPeriodRows = await tx
      .select({
        id: quotaPeriods.id,
        providerId: quotaPeriods.providerId,
        startsAt: quotaPeriods.startsAt,
        endsAt: quotaPeriods.endsAt,
        closedAt: quotaPeriods.closedAt,
        capacity: quotaPeriods.capacity,
        used: quotaPeriods.used,
        source: quotaPeriods.source,
        paymentId: quotaPeriods.paymentId,
      })
      .from(quotaPeriods)
      .where(isNull(quotaPeriods.closedAt));

    const periodByProvider = new Map(openPeriodRows.map((p) => [p.providerId, p]));

    const subRows = await tx
      .select({
        providerId: subscriptions.providerId,
        status: subscriptions.status,
        activeFrom: subscriptions.activeFrom,
        activeUntil: subscriptions.activeUntil,
      })
      .from(subscriptions);
    const subByProvider = new Map(subRows.map((s) => [s.providerId, s]));

    const pendingPayRows = await tx
      .select({ providerId: payments.providerId })
      .from(payments)
      .where(eq(payments.status, 'PENDING'));
    const pendingPaySet = new Set(pendingPayRows.map((p) => p.providerId));

    const lifetimeRows = await tx
      .select({
        providerId: leadAssignments.providerId,
        total: count(),
      })
      .from(leadAssignments)
      .groupBy(leadAssignments.providerId);
    const lifetimeMap = new Map(lifetimeRows.map((r) => [r.providerId, Number(r.total)]));

    const leadStatusCounts = await tx
      .select({
        status: leads.status,
        total: count(),
      })
      .from(leads)
      .groupBy(leads.status);

    let allocatedLeads = 0;
    let pendingLeads = 0;
    for (const row of leadStatusCounts) {
      if (row.status === 'ALLOCATED') allocatedLeads = Number(row.total);
      else if (row.status === 'PENDING') pendingLeads = Number(row.total);
    }

    const notifCounts = await tx
      .select({
        status: notifications.status,
        total: count(),
      })
      .from(notifications)
      .groupBy(notifications.status);

    let failedNotifications = 0;
    let pendingNotifications = 0;
    for (const row of notifCounts) {
      if (row.status === 'FAILED') failedNotifications = Number(row.total);
      else if (row.status === 'PENDING') pendingNotifications = Number(row.total);
    }

    const providerCards = [];
    for (const prov of providerRows) {
      const memberships = membershipRows
        .filter((m) => m.providerId === prov.id)
        .map((m) => ({
          serviceId: m.serviceId,
          serviceName: serviceMap.get(m.serviceId) ?? `Service ${m.serviceId}`,
          mandatory: m.mandatory,
          optionalOrder: m.optionalOrder,
        }));

      const firstPageLeads = await queryProviderLeadsWithTx(tx, prov.id, {
        page: 1,
        pageSize: 5,
      });

      providerCards.push({
        id: prov.id,
        name: prov.name,
        email: prov.email,
        isActive: prov.isActive,
        memberships,
        quota: computeEffectiveQuotaView(periodByProvider.get(prov.id), now),
        lifetimeReceived: lifetimeMap.get(prov.id) ?? 0,
        subscription: computeEffectiveSubscriptionView(subByProvider.get(prov.id), now),
        hasPendingPayment: pendingPaySet.has(prov.id),
        leads: firstPageLeads,
      });
    }

    return {
      generatedAt: now.toISOString(),
      services: serviceRows,
      rotations: rotationRows.map((r) => ({
        serviceId: r.serviceId,
        serviceName: serviceMap.get(r.serviceId) ?? `Service ${r.serviceId}`,
        nextIndex: r.nextIndex,
      })),
      summary: {
        totalLeads: allocatedLeads + pendingLeads,
        allocatedLeads,
        pendingLeads,
        failedNotifications,
        pendingNotifications,
      },
      providers: providerCards,
    };
  });
}
