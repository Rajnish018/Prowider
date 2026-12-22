import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  index,
  integer,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

export const leadStatusEnum = pgEnum('lead_status', ['PENDING', 'ALLOCATED']);
export const paymentStatusEnum = pgEnum('payment_status', ['PENDING', 'SUCCEEDED', 'FAILED']);
export const subscriptionStatusEnum = pgEnum('subscription_status', ['INACTIVE', 'ACTIVE']);
export const quotaSourceEnum = pgEnum('quota_source', ['INITIAL', 'ROLLOVER', 'PAYMENT']);
export const eventOutcomeEnum = pgEnum('event_outcome', ['APPLIED', 'IGNORED', 'REJECTED']);
export const notificationStatusEnum = pgEnum('notification_status', ['PENDING', 'FAILED', 'SENT']);

export const systemLocks = pgTable('system_locks', {
  id: integer('id').primaryKey(),
});

export const services = pgTable('services', {
  id: integer('id').primaryKey(),
  name: text('name').notNull().unique(),
});

export const providers = pgTable('providers', {
  id: integer('id').primaryKey(),
  name: text('name').notNull().unique(),
  email: text('email').notNull().unique(),
  isActive: boolean('is_active').notNull().default(true),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const providerServices = pgTable(
  'provider_services',
  {
    providerId: integer('provider_id')
      .notNull()
      .references(() => providers.id),
    serviceId: integer('service_id')
      .notNull()
      .references(() => services.id),
    mandatory: boolean('mandatory').notNull().default(false),
    optionalOrder: integer('optional_order'),
  },
  (t) => [
    primaryKey({ columns: [t.providerId, t.serviceId] }),
    uniqueIndex('provider_services_service_optional_order_idx').on(t.serviceId, t.optionalOrder),
    index('provider_services_service_mandatory_idx').on(t.serviceId, t.mandatory),
    check(
      'membership_order',
      sql`(${t.mandatory} AND ${t.optionalOrder} IS NULL) OR (NOT ${t.mandatory} AND ${t.optionalOrder} IS NOT NULL AND ${t.optionalOrder} >= 0)`,
    ),
  ],
);

export const rotationStates = pgTable(
  'rotation_states',
  {
    serviceId: integer('service_id')
      .primaryKey()
      .references(() => services.id),
    nextIndex: integer('next_index').notNull().default(0),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [check('nonnegative_cursor', sql`${t.nextIndex} >= 0`)],
);

export const leads = pgTable(
  'leads',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    customerName: text('customer_name').notNull(),
    mobile: text('mobile').notNull(),
    city: text('city').notNull(),
    serviceId: integer('service_id')
      .notNull()
      .references(() => services.id),
    description: text('description').notNull(),
    status: leadStatusEnum('status').notNull().default('PENDING'),
    pendingReason: text('pending_reason'),
    allocationAttempts: integer('allocation_attempts').notNull().default(0),
    allocatedAt: timestamp('allocated_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('leads_mobile_service_idx').on(t.mobile, t.serviceId),
    index('leads_status_created_id_idx').on(t.status, t.createdAt, t.id),
    index('leads_service_created_idx').on(t.serviceId, t.createdAt),
    check(
      'lead_state_consistency',
      sql`(${t.status} = 'PENDING' AND ${t.allocatedAt} IS NULL AND ${t.pendingReason} IS NOT NULL) OR (${t.status} = 'ALLOCATED' AND ${t.allocatedAt} IS NOT NULL AND ${t.pendingReason} IS NULL)`,
    ),
  ],
);

export const payments = pgTable(
  'payments',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    providerId: integer('provider_id')
      .notNull()
      .references(() => providers.id),
    amountMinor: integer('amount_minor').notNull(),
    currency: text('currency').notNull().default('INR'),
    status: paymentStatusEnum('status').notNull().default('PENDING'),
    gatewayPaymentId: text('gateway_payment_id').unique(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    completedAt: timestamp('completed_at', { withTimezone: true }),
  },
  (t) => [
    uniqueIndex('one_pending_payment_per_provider')
      .on(t.providerId)
      .where(sql`${t.status} = 'PENDING'`),
    index('payments_provider_created_idx').on(t.providerId, t.createdAt),
    check('positive_amount', sql`${t.amountMinor} > 0`),
  ],
);

export const quotaPeriods = pgTable(
  'quota_periods',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    providerId: integer('provider_id')
      .notNull()
      .references(() => providers.id),
    startsAt: timestamp('starts_at', { withTimezone: true }).notNull(),
    endsAt: timestamp('ends_at', { withTimezone: true }).notNull(),
    closedAt: timestamp('closed_at', { withTimezone: true }),
    capacity: integer('capacity').notNull().default(10),
    used: integer('used').notNull().default(0),
    source: quotaSourceEnum('source').notNull(),
    paymentId: uuid('payment_id')
      .unique()
      .references(() => payments.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('one_open_period_per_provider')
      .on(t.providerId)
      .where(sql`${t.closedAt} IS NULL`),
    index('quota_periods_provider_starts_idx').on(t.providerId, t.startsAt),
    check('quota_bounds', sql`${t.capacity} = 10 AND ${t.used} BETWEEN 0 AND ${t.capacity}`),
    check(
      'quota_dates',
      sql`${t.endsAt} > ${t.startsAt} AND (${t.closedAt} IS NULL OR ${t.closedAt} >= ${t.startsAt})`,
    ),
  ],
);

export const leadAssignments = pgTable(
  'lead_assignments',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    leadId: uuid('lead_id')
      .notNull()
      .references(() => leads.id),
    providerId: integer('provider_id')
      .notNull()
      .references(() => providers.id),
    quotaPeriodId: uuid('quota_period_id')
      .notNull()
      .references(() => quotaPeriods.id),
    receivedAt: timestamp('received_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('lead_assignments_lead_provider_idx').on(t.leadId, t.providerId),
    index('lead_assignments_provider_received_id_idx').on(t.providerId, t.receivedAt, t.id),
    index('lead_assignments_quota_period_idx').on(t.quotaPeriodId),
  ],
);

export const subscriptions = pgTable('subscriptions', {
  providerId: integer('provider_id')
    .primaryKey()
    .references(() => providers.id),
  status: subscriptionStatusEnum('status').notNull().default('INACTIVE'),
  activeFrom: timestamp('active_from', { withTimezone: true }),
  activeUntil: timestamp('active_until', { withTimezone: true }),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const paymentEvents = pgTable(
  'payment_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    eventId: text('event_id').notNull().unique(),
    paymentId: uuid('payment_id')
      .notNull()
      .references(() => payments.id),
    eventType: text('event_type').notNull(),
    payloadHash: text('payload_hash').notNull(),
    outcome: eventOutcomeEnum('outcome').notNull(),
    reason: text('reason'),
    receivedAt: timestamp('received_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('payment_events_payment_received_idx').on(t.paymentId, t.receivedAt)],
);

export const notifications = pgTable(
  'notifications',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    assignmentId: uuid('assignment_id')
      .notNull()
      .unique()
      .references(() => leadAssignments.id),
    status: notificationStatusEnum('status').notNull().default('PENDING'),
    attempts: integer('attempts').notNull().default(0),
    lastError: text('last_error'),
    lastAttemptAt: timestamp('last_attempt_at', { withTimezone: true }),
    sentAt: timestamp('sent_at', { withTimezone: true }),
    simulateFailuresLeft: integer('simulate_failures_left').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('notifications_status_updated_idx').on(t.status, t.updatedAt),
    check(
      'notification_counters',
      sql`${t.attempts} >= 0 AND ${t.simulateFailuresLeft} >= 0`,
    ),
  ],
);

export const notificationAttempts = pgTable(
  'notification_attempts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    notificationId: uuid('notification_id')
      .notNull()
      .references(() => notifications.id),
    attemptNumber: integer('attempt_number').notNull(),
    succeeded: boolean('succeeded').notNull(),
    error: text('error'),
    attemptedAt: timestamp('attempted_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('notification_attempts_notif_number_idx').on(t.notificationId, t.attemptNumber),
  ],
);

export const adminUsers = pgTable('admin_users', {
  id: uuid('id').primaryKey().defaultRandom(),
  uid: text('uid').notNull().unique(),
  email: text('email').notNull().unique(),
  displayName: text('display_name'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  lastLoginAt: timestamp('last_login_at', { withTimezone: true }).notNull().defaultNow(),
});

export type LeadStatus = (typeof leadStatusEnum.enumValues)[number];
export type PaymentStatus = (typeof paymentStatusEnum.enumValues)[number];
export type SubscriptionStatus = (typeof subscriptionStatusEnum.enumValues)[number];
export type QuotaSource = (typeof quotaSourceEnum.enumValues)[number];
export type EventOutcome = (typeof eventOutcomeEnum.enumValues)[number];
export type NotificationStatus = (typeof notificationStatusEnum.enumValues)[number];
