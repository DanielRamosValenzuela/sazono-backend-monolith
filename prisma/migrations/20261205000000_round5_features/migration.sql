ALTER TYPE "TranslationEntityType" ADD VALUE IF NOT EXISTS 'MODIFIER_GROUP';
ALTER TYPE "TranslationEntityType" ADD VALUE IF NOT EXISTS 'MODIFIER_OPTION';
ALTER TYPE "PrintJobKind" ADD VALUE IF NOT EXISTS 'PRECUENTA';
ALTER TYPE "PrintJobKind" ADD VALUE IF NOT EXISTS 'RECEIPT';
ALTER TYPE "PrintJobKind" ADD VALUE IF NOT EXISTS 'CREDIT_NOTE';
ALTER TYPE "PrintJobKind" ADD VALUE IF NOT EXISTS 'Z_REPORT';

ALTER TABLE "branch_settings" ADD COLUMN IF NOT EXISTS "opening_hours" JSONB;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'branch_settings_opening_hours_is_array' AND conrelid = 'public.branch_settings'::regclass) THEN
    ALTER TABLE "public"."branch_settings" ADD CONSTRAINT "branch_settings_opening_hours_is_array" CHECK ("opening_hours" IS NULL OR jsonb_typeof("opening_hours") = 'array');
  END IF;
END
$$;

ALTER TABLE "menu_categories" ADD COLUMN IF NOT EXISTS "availability" JSONB;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'menu_categories_availability_is_object' AND conrelid = 'public.menu_categories'::regclass) THEN
    ALTER TABLE "public"."menu_categories" ADD CONSTRAINT "menu_categories_availability_is_object" CHECK ("availability" IS NULL OR jsonb_typeof("availability") = 'object');
  END IF;
END
$$;

CREATE TABLE IF NOT EXISTS "staff_alerts" (
  "id" UUID NOT NULL,
  "branch_id" UUID NOT NULL,
  "created_by_staff_user_id" UUID NOT NULL,
  "created_by_role" "Role" NOT NULL,
  "target_roles" TEXT[] NOT NULL,
  "message" TEXT NOT NULL,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "staff_alerts_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "staff_alerts_branch_id_fkey" FOREIGN KEY ("branch_id") REFERENCES "branches"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "staff_alerts_created_by_staff_user_id_fkey" FOREIGN KEY ("created_by_staff_user_id") REFERENCES "staff_users"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "staff_alerts_message_length" CHECK (char_length("message") BETWEEN 1 AND 140),
  CONSTRAINT "staff_alerts_target_roles_size" CHECK (cardinality("target_roles") BETWEEN 1 AND 6),
  CONSTRAINT "staff_alerts_target_roles_valid" CHECK ("target_roles" <@ ARRAY['ADMIN','SUPERVISOR','WAITER','KITCHEN','BAR','CASHIER']::text[])
);
CREATE INDEX IF NOT EXISTS "staff_alerts_branch_id_created_at_idx" ON "staff_alerts" ("branch_id", "created_at" DESC);
ALTER TABLE "staff_alerts" ENABLE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS "report_saved_views" (
  "id" UUID NOT NULL,
  "staff_user_id" UUID NOT NULL,
  "branch_id" UUID NOT NULL,
  "name" TEXT NOT NULL,
  "name_key" TEXT NOT NULL,
  "tab" TEXT,
  "filters" JSONB NOT NULL,
  "sort" JSONB NOT NULL,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(3) NOT NULL,
  CONSTRAINT "report_saved_views_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "report_saved_views_staff_user_id_fkey" FOREIGN KEY ("staff_user_id") REFERENCES "staff_users"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "report_saved_views_branch_id_fkey" FOREIGN KEY ("branch_id") REFERENCES "branches"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "report_saved_views_name_length_chk" CHECK (char_length("name") BETWEEN 1 AND 40),
  CONSTRAINT "report_saved_views_filters_object_chk" CHECK (jsonb_typeof("filters") = 'object'),
  CONSTRAINT "report_saved_views_sort_object_chk" CHECK (jsonb_typeof("sort") = 'object')
);
CREATE UNIQUE INDEX IF NOT EXISTS "report_saved_views_owner_name_key" ON "report_saved_views" ("staff_user_id", "branch_id", "name_key");
CREATE INDEX IF NOT EXISTS "report_saved_views_branch_id_idx" ON "report_saved_views" ("branch_id");
ALTER TABLE "report_saved_views" ENABLE ROW LEVEL SECURITY;

CREATE INDEX IF NOT EXISTS "translations_entity_id_idx" ON "translations" ("entity_id");

ALTER TABLE "bill_splits" ADD COLUMN IF NOT EXISTS "created_by_source" TEXT NOT NULL DEFAULT 'STAFF';
ALTER TABLE "bill_splits" ADD COLUMN IF NOT EXISTS "idempotency_key" TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS "bill_splits_bill_id_idempotency_key_key" ON "bill_splits" ("bill_id", "idempotency_key");

CREATE TABLE IF NOT EXISTS "bill_split_participant_items" (
  "id" UUID NOT NULL,
  "participant_id" UUID NOT NULL,
  "bill_item_id" UUID NOT NULL,
  "quantity" INTEGER NOT NULL,
  "amount" DECIMAL(12,2) NOT NULL,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "bill_split_participant_items_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "bill_split_participant_items_quantity_check" CHECK ("quantity" > 0),
  CONSTRAINT "bill_split_participant_items_participant_id_fkey" FOREIGN KEY ("participant_id") REFERENCES "bill_split_participants"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "bill_split_participant_items_bill_item_id_fkey" FOREIGN KEY ("bill_item_id") REFERENCES "bill_items"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS "bill_split_participant_items_participant_id_bill_item_id_key" ON "bill_split_participant_items" ("participant_id", "bill_item_id");
CREATE INDEX IF NOT EXISTS "bill_split_participant_items_bill_item_id_idx" ON "bill_split_participant_items" ("bill_item_id");
ALTER TABLE "bill_split_participant_items" ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  CREATE TYPE "EmailOutboxStatus" AS ENUM ('PENDING', 'SENT', 'FAILED');
EXCEPTION WHEN duplicate_object THEN NULL;
END
$$;

CREATE TABLE IF NOT EXISTS "email_outbox" (
  "id" UUID NOT NULL,
  "template" TEXT NOT NULL,
  "locale" TEXT NOT NULL DEFAULT 'es',
  "to_address" TEXT NOT NULL,
  "payload" JSONB NOT NULL DEFAULT '{}',
  "status" "EmailOutboxStatus" NOT NULL DEFAULT 'PENDING',
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "next_attempt_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "last_attempt_at" TIMESTAMPTZ(3),
  "last_error" TEXT,
  "provider_message_id" TEXT,
  "dedupe_key" TEXT,
  "expires_at" TIMESTAMPTZ(3),
  "sent_at" TIMESTAMPTZ(3),
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(3) NOT NULL,
  CONSTRAINT "email_outbox_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "email_outbox_dedupe_key_key" ON "email_outbox" ("dedupe_key");
CREATE INDEX IF NOT EXISTS "email_outbox_status_next_attempt_at_idx" ON "email_outbox" ("status", "next_attempt_at");
CREATE INDEX IF NOT EXISTS "email_outbox_template_created_at_idx" ON "email_outbox" ("template", "created_at");
ALTER TABLE "email_outbox" ENABLE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS "password_reset_tokens" (
  "id" UUID NOT NULL,
  "auth_user_id" UUID NOT NULL,
  "token_hash" TEXT NOT NULL,
  "expires_at" TIMESTAMPTZ(3) NOT NULL,
  "used_at" TIMESTAMPTZ(3),
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "password_reset_tokens_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "password_reset_tokens_token_hash_key" ON "password_reset_tokens" ("token_hash");
CREATE INDEX IF NOT EXISTS "password_reset_tokens_auth_user_id_created_at_idx" ON "password_reset_tokens" ("auth_user_id", "created_at");
ALTER TABLE "password_reset_tokens" ENABLE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS "auth_refresh_tokens" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "family_id" UUID NOT NULL,
  "token_hash" TEXT NOT NULL,
  "auth_user_id" UUID NOT NULL,
  "profile_type" TEXT NOT NULL,
  "profile_id" UUID NOT NULL,
  "restaurant_id" UUID,
  "user_agent" TEXT,
  "issued_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "expires_at" TIMESTAMPTZ(3) NOT NULL,
  "used_at" TIMESTAMPTZ(3),
  "revoked_at" TIMESTAMPTZ(3),
  "revoked_reason" TEXT,
  CONSTRAINT "auth_refresh_tokens_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "auth_refresh_tokens_token_hash_key" ON "auth_refresh_tokens" ("token_hash");
CREATE INDEX IF NOT EXISTS "auth_refresh_tokens_family_id_idx" ON "auth_refresh_tokens" ("family_id");
CREATE INDEX IF NOT EXISTS "auth_refresh_tokens_profile_id_idx" ON "auth_refresh_tokens" ("profile_id");
CREATE INDEX IF NOT EXISTS "auth_refresh_tokens_auth_user_id_idx" ON "auth_refresh_tokens" ("auth_user_id");
ALTER TABLE "auth_refresh_tokens" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "printers" ADD COLUMN IF NOT EXISTS "print_receipts" BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE "staff_device_tokens" ADD COLUMN IF NOT EXISTS "locale" TEXT NOT NULL DEFAULT 'es';

ALTER TABLE "payment_attempts" ADD COLUMN IF NOT EXISTS "idempotency_key" TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS "payment_attempts_idempotency_key_bill_id_key" ON "payment_attempts" ("idempotency_key", "bill_id");
