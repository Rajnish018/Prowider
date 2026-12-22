CREATE TYPE "public"."event_outcome" AS ENUM('APPLIED', 'IGNORED', 'REJECTED');--> statement-breakpoint
CREATE TYPE "public"."lead_status" AS ENUM('PENDING', 'ALLOCATED');--> statement-breakpoint
CREATE TYPE "public"."notification_status" AS ENUM('PENDING', 'FAILED', 'SENT');--> statement-breakpoint
CREATE TYPE "public"."payment_status" AS ENUM('PENDING', 'SUCCEEDED', 'FAILED');--> statement-breakpoint
CREATE TYPE "public"."quota_source" AS ENUM('INITIAL', 'ROLLOVER', 'PAYMENT');--> statement-breakpoint
CREATE TYPE "public"."subscription_status" AS ENUM('INACTIVE', 'ACTIVE');--> statement-breakpoint
CREATE TABLE "admin_users" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"uid" text NOT NULL,
	"email" text NOT NULL,
	"display_name" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_login_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "admin_users_uid_unique" UNIQUE("uid"),
	CONSTRAINT "admin_users_email_unique" UNIQUE("email")
);
--> statement-breakpoint
CREATE TABLE "lead_assignments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"lead_id" uuid NOT NULL,
	"provider_id" integer NOT NULL,
	"quota_period_id" uuid NOT NULL,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "leads" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"customer_name" text NOT NULL,
	"mobile" text NOT NULL,
	"city" text NOT NULL,
	"service_id" integer NOT NULL,
	"description" text NOT NULL,
	"status" "lead_status" DEFAULT 'PENDING' NOT NULL,
	"pending_reason" text,
	"allocation_attempts" integer DEFAULT 0 NOT NULL,
	"allocated_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "lead_state_consistency" CHECK (("leads"."status" = 'PENDING' AND "leads"."allocated_at" IS NULL AND "leads"."pending_reason" IS NOT NULL) OR ("leads"."status" = 'ALLOCATED' AND "leads"."allocated_at" IS NOT NULL AND "leads"."pending_reason" IS NULL))
);
--> statement-breakpoint
CREATE TABLE "notification_attempts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"notification_id" uuid NOT NULL,
	"attempt_number" integer NOT NULL,
	"succeeded" boolean NOT NULL,
	"error" text,
	"attempted_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "notifications" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"assignment_id" uuid NOT NULL,
	"status" "notification_status" DEFAULT 'PENDING' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"last_error" text,
	"last_attempt_at" timestamp with time zone,
	"sent_at" timestamp with time zone,
	"simulate_failures_left" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "notifications_assignment_id_unique" UNIQUE("assignment_id"),
	CONSTRAINT "notification_counters" CHECK ("notifications"."attempts" >= 0 AND "notifications"."simulate_failures_left" >= 0)
);
--> statement-breakpoint
CREATE TABLE "payment_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"event_id" text NOT NULL,
	"payment_id" uuid NOT NULL,
	"event_type" text NOT NULL,
	"payload_hash" text NOT NULL,
	"outcome" "event_outcome" NOT NULL,
	"reason" text,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "payment_events_event_id_unique" UNIQUE("event_id")
);
--> statement-breakpoint
CREATE TABLE "payments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"provider_id" integer NOT NULL,
	"amount_minor" integer NOT NULL,
	"currency" text DEFAULT 'INR' NOT NULL,
	"status" "payment_status" DEFAULT 'PENDING' NOT NULL,
	"gateway_payment_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone,
	CONSTRAINT "payments_gateway_payment_id_unique" UNIQUE("gateway_payment_id"),
	CONSTRAINT "positive_amount" CHECK ("payments"."amount_minor" > 0)
);
--> statement-breakpoint
CREATE TABLE "provider_services" (
	"provider_id" integer NOT NULL,
	"service_id" integer NOT NULL,
	"mandatory" boolean DEFAULT false NOT NULL,
	"optional_order" integer,
	CONSTRAINT "provider_services_provider_id_service_id_pk" PRIMARY KEY("provider_id","service_id"),
	CONSTRAINT "membership_order" CHECK (("provider_services"."mandatory" AND "provider_services"."optional_order" IS NULL) OR (NOT "provider_services"."mandatory" AND "provider_services"."optional_order" IS NOT NULL AND "provider_services"."optional_order" >= 0))
);
--> statement-breakpoint
CREATE TABLE "providers" (
	"id" integer PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"email" text NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "providers_name_unique" UNIQUE("name"),
	CONSTRAINT "providers_email_unique" UNIQUE("email")
);
--> statement-breakpoint
CREATE TABLE "quota_periods" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"provider_id" integer NOT NULL,
	"starts_at" timestamp with time zone NOT NULL,
	"ends_at" timestamp with time zone NOT NULL,
	"closed_at" timestamp with time zone,
	"capacity" integer DEFAULT 10 NOT NULL,
	"used" integer DEFAULT 0 NOT NULL,
	"source" "quota_source" NOT NULL,
	"payment_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "quota_periods_payment_id_unique" UNIQUE("payment_id"),
	CONSTRAINT "quota_bounds" CHECK ("quota_periods"."capacity" = 10 AND "quota_periods"."used" BETWEEN 0 AND "quota_periods"."capacity"),
	CONSTRAINT "quota_dates" CHECK ("quota_periods"."ends_at" > "quota_periods"."starts_at" AND ("quota_periods"."closed_at" IS NULL OR "quota_periods"."closed_at" >= "quota_periods"."starts_at"))
);
--> statement-breakpoint
CREATE TABLE "rotation_states" (
	"service_id" integer PRIMARY KEY NOT NULL,
	"next_index" integer DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "nonnegative_cursor" CHECK ("rotation_states"."next_index" >= 0)
);
--> statement-breakpoint
CREATE TABLE "services" (
	"id" integer PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	CONSTRAINT "services_name_unique" UNIQUE("name")
);
--> statement-breakpoint
CREATE TABLE "subscriptions" (
	"provider_id" integer PRIMARY KEY NOT NULL,
	"status" "subscription_status" DEFAULT 'INACTIVE' NOT NULL,
	"active_from" timestamp with time zone,
	"active_until" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "system_locks" (
	"id" integer PRIMARY KEY NOT NULL
);
--> statement-breakpoint
ALTER TABLE "lead_assignments" ADD CONSTRAINT "lead_assignments_lead_id_leads_id_fk" FOREIGN KEY ("lead_id") REFERENCES "public"."leads"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lead_assignments" ADD CONSTRAINT "lead_assignments_provider_id_providers_id_fk" FOREIGN KEY ("provider_id") REFERENCES "public"."providers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lead_assignments" ADD CONSTRAINT "lead_assignments_quota_period_id_quota_periods_id_fk" FOREIGN KEY ("quota_period_id") REFERENCES "public"."quota_periods"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leads" ADD CONSTRAINT "leads_service_id_services_id_fk" FOREIGN KEY ("service_id") REFERENCES "public"."services"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_attempts" ADD CONSTRAINT "notification_attempts_notification_id_notifications_id_fk" FOREIGN KEY ("notification_id") REFERENCES "public"."notifications"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_assignment_id_lead_assignments_id_fk" FOREIGN KEY ("assignment_id") REFERENCES "public"."lead_assignments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_events" ADD CONSTRAINT "payment_events_payment_id_payments_id_fk" FOREIGN KEY ("payment_id") REFERENCES "public"."payments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_provider_id_providers_id_fk" FOREIGN KEY ("provider_id") REFERENCES "public"."providers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "provider_services" ADD CONSTRAINT "provider_services_provider_id_providers_id_fk" FOREIGN KEY ("provider_id") REFERENCES "public"."providers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "provider_services" ADD CONSTRAINT "provider_services_service_id_services_id_fk" FOREIGN KEY ("service_id") REFERENCES "public"."services"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quota_periods" ADD CONSTRAINT "quota_periods_provider_id_providers_id_fk" FOREIGN KEY ("provider_id") REFERENCES "public"."providers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quota_periods" ADD CONSTRAINT "quota_periods_payment_id_payments_id_fk" FOREIGN KEY ("payment_id") REFERENCES "public"."payments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rotation_states" ADD CONSTRAINT "rotation_states_service_id_services_id_fk" FOREIGN KEY ("service_id") REFERENCES "public"."services"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_provider_id_providers_id_fk" FOREIGN KEY ("provider_id") REFERENCES "public"."providers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "lead_assignments_lead_provider_idx" ON "lead_assignments" USING btree ("lead_id","provider_id");--> statement-breakpoint
CREATE INDEX "lead_assignments_provider_received_id_idx" ON "lead_assignments" USING btree ("provider_id","received_at","id");--> statement-breakpoint
CREATE INDEX "lead_assignments_quota_period_idx" ON "lead_assignments" USING btree ("quota_period_id");--> statement-breakpoint
CREATE UNIQUE INDEX "leads_mobile_service_idx" ON "leads" USING btree ("mobile","service_id");--> statement-breakpoint
CREATE INDEX "leads_status_created_id_idx" ON "leads" USING btree ("status","created_at","id");--> statement-breakpoint
CREATE INDEX "leads_service_created_idx" ON "leads" USING btree ("service_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "notification_attempts_notif_number_idx" ON "notification_attempts" USING btree ("notification_id","attempt_number");--> statement-breakpoint
CREATE INDEX "notifications_status_updated_idx" ON "notifications" USING btree ("status","updated_at");--> statement-breakpoint
CREATE INDEX "payment_events_payment_received_idx" ON "payment_events" USING btree ("payment_id","received_at");--> statement-breakpoint
CREATE UNIQUE INDEX "one_pending_payment_per_provider" ON "payments" USING btree ("provider_id") WHERE "payments"."status" = 'PENDING';--> statement-breakpoint
CREATE INDEX "payments_provider_created_idx" ON "payments" USING btree ("provider_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "provider_services_service_optional_order_idx" ON "provider_services" USING btree ("service_id","optional_order");--> statement-breakpoint
CREATE INDEX "provider_services_service_mandatory_idx" ON "provider_services" USING btree ("service_id","mandatory");--> statement-breakpoint
CREATE UNIQUE INDEX "one_open_period_per_provider" ON "quota_periods" USING btree ("provider_id") WHERE "quota_periods"."closed_at" IS NULL;--> statement-breakpoint
CREATE INDEX "quota_periods_provider_starts_idx" ON "quota_periods" USING btree ("provider_id","starts_at");