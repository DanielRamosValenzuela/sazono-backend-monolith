ALTER TABLE "card_terminals" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "terminal_charges" ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF to_regclass('public._prisma_migrations') IS NOT NULL THEN
    ALTER TABLE "public"."_prisma_migrations" ENABLE ROW LEVEL SECURITY;
  END IF;
END $$;

ALTER TABLE "branch_settings" ADD COLUMN IF NOT EXISTS "tip_default_percent" SMALLINT NOT NULL DEFAULT 0;
ALTER TABLE "branch_settings" ADD COLUMN IF NOT EXISTS "tip_presets" SMALLINT[] NOT NULL DEFAULT '{0,5,10}';
ALTER TABLE "branch_settings" ALTER COLUMN "require_open_cash_session" SET DEFAULT true;

ALTER TABLE "menu_items" ADD COLUMN IF NOT EXISTS "dietary_tags" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];

ALTER TABLE "orders" ADD COLUMN IF NOT EXISTS "idempotency_key" TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS "orders_branch_id_idempotency_key_key" ON "orders" ("branch_id", "idempotency_key");

WITH "ranked" AS (
  SELECT "id", row_number() OVER (PARTITION BY "bill_id" ORDER BY "created_at" DESC, "id" DESC) AS "rn"
  FROM "bill_splits"
  WHERE "status" IN ('OPEN', 'PARTIALLY_PAID')
), "cancelled" AS (
  UPDATE "bill_splits"
  SET "status" = 'CANCELLED', "updated_at" = now()
  WHERE "id" IN (SELECT "id" FROM "ranked" WHERE "rn" > 1)
  RETURNING "id"
)
UPDATE "bill_split_participants"
SET "status" = 'CANCELLED', "updated_at" = now()
WHERE "bill_split_id" IN (SELECT "id" FROM "cancelled")
  AND "status" IN ('PENDING', 'PARTIALLY_PAID', 'FAILED');

CREATE UNIQUE INDEX IF NOT EXISTS "bill_splits_one_active_per_bill_idx" ON "bill_splits" ("bill_id") WHERE "status" IN ('OPEN', 'PARTIALLY_PAID');
CREATE UNIQUE INDEX IF NOT EXISTS "bill_split_participants_participant_token_key" ON "bill_split_participants" ("participant_token");

CREATE UNIQUE INDEX IF NOT EXISTS "menus_one_published_per_branch" ON "menus" ("branch_id") WHERE "status" = 'PUBLISHED';

CREATE UNIQUE INDEX IF NOT EXISTS "table_zones_branch_lower_name_key" ON "table_zones" ("branch_id", lower(btrim("name")));

DELETE FROM "translations" t
USING "translations" n
WHERE t."entity_type" = n."entity_type"
  AND t."entity_id" = n."entity_id"
  AND t."locale" = n."locale"
  AND t."field_name" = n."field_name"
  AND (t."updated_at", t."id") < (n."updated_at", n."id");

CREATE UNIQUE INDEX IF NOT EXISTS "translations_entity_type_entity_id_locale_field_name_key" ON "translations" ("entity_type", "entity_id", "locale", "field_name");
DROP INDEX IF EXISTS "translations_entity_type_entity_id_locale_field_name_idx";

CREATE INDEX IF NOT EXISTS "orders_branch_id_created_at_status_idx" ON "orders" ("branch_id", "created_at", "status");
CREATE INDEX IF NOT EXISTS "orders_created_by_staff_user_id_idx" ON "orders" ("created_by_staff_user_id");
CREATE INDEX IF NOT EXISTS "orders_unpaid_qr_updated_at_idx" ON "orders" ("updated_at") WHERE "status" IN ('AWAITING_PAYMENT', 'PAYMENT_FAILED');
CREATE INDEX IF NOT EXISTS "order_items_menu_item_id_idx" ON "order_items" ("menu_item_id");
CREATE INDEX IF NOT EXISTS "order_item_modifiers_modifier_option_id_idx" ON "order_item_modifiers" ("modifier_option_id");

CREATE INDEX IF NOT EXISTS "payments_bill_id_status_paid_at_idx" ON "payments" ("bill_id", "status", "paid_at");
CREATE INDEX IF NOT EXISTS "payments_unpaid_created_at_idx" ON "payments" ("created_at") WHERE "paid_at" IS NULL;
CREATE INDEX IF NOT EXISTS "payment_attempts_created_at_idx" ON "payment_attempts" ("created_at");
CREATE INDEX IF NOT EXISTS "payment_attempts_bill_id_created_at_idx" ON "payment_attempts" ("bill_id", "created_at");
CREATE INDEX IF NOT EXISTS "payment_attempts_restaurant_payment_account_id_idx" ON "payment_attempts" ("restaurant_payment_account_id");
CREATE INDEX IF NOT EXISTS "payment_oauth_states_created_by_staff_user_id_idx" ON "payment_oauth_states" ("created_by_staff_user_id");
CREATE INDEX IF NOT EXISTS "payment_oauth_states_restaurant_id_idx" ON "payment_oauth_states" ("restaurant_id");
CREATE INDEX IF NOT EXISTS "payment_webhook_events_created_at_idx" ON "payment_webhook_events" ("created_at");

CREATE INDEX IF NOT EXISTS "refunds_approved_by_staff_user_id_idx" ON "refunds" ("approved_by_staff_user_id");
CREATE INDEX IF NOT EXISTS "refunds_requested_by_staff_user_id_idx" ON "refunds" ("requested_by_staff_user_id");
CREATE INDEX IF NOT EXISTS "refunds_restaurant_id_idx" ON "refunds" ("restaurant_id");

CREATE INDEX IF NOT EXISTS "bill_discounts_applied_by_staff_user_id_idx" ON "bill_discounts" ("applied_by_staff_user_id");
CREATE INDEX IF NOT EXISTS "bill_discounts_approved_by_staff_user_id_idx" ON "bill_discounts" ("approved_by_staff_user_id");
CREATE INDEX IF NOT EXISTS "bill_discounts_voided_by_staff_user_id_idx" ON "bill_discounts" ("voided_by_staff_user_id");
CREATE INDEX IF NOT EXISTS "bill_discounts_restaurant_id_idx" ON "bill_discounts" ("restaurant_id");
CREATE INDEX IF NOT EXISTS "bills_resolved_by_staff_user_id_idx" ON "bills" ("resolved_by_staff_user_id");

CREATE INDEX IF NOT EXISTS "cash_movements_staff_user_id_idx" ON "cash_movements" ("staff_user_id");
CREATE INDEX IF NOT EXISTS "cash_sessions_closed_by_staff_user_id_idx" ON "cash_sessions" ("closed_by_staff_user_id");
CREATE INDEX IF NOT EXISTS "cash_sessions_restaurant_id_idx" ON "cash_sessions" ("restaurant_id");

CREATE INDEX IF NOT EXISTS "tax_documents_branch_id_created_at_id_idx" ON "tax_documents" ("branch_id", "created_at" DESC, "id" DESC);
CREATE INDEX IF NOT EXISTS "tax_documents_reference_document_id_idx" ON "tax_documents" ("reference_document_id");

CREATE INDEX IF NOT EXISTS "station_tickets_preparation_station_id_idx" ON "station_tickets" ("preparation_station_id");
CREATE INDEX IF NOT EXISTS "station_ticket_items_order_item_id_idx" ON "station_ticket_items" ("order_item_id");
CREATE INDEX IF NOT EXISTS "print_jobs_reprint_of_id_idx" ON "print_jobs" ("reprint_of_id");

CREATE INDEX IF NOT EXISTS "table_sessions_assigned_staff_user_id_idx" ON "table_sessions" ("assigned_staff_user_id");
CREATE INDEX IF NOT EXISTS "table_sessions_opened_by_staff_user_id_idx" ON "table_sessions" ("opened_by_staff_user_id");
CREATE INDEX IF NOT EXISTS "table_sessions_closed_by_staff_user_id_idx" ON "table_sessions" ("closed_by_staff_user_id");
CREATE INDEX IF NOT EXISTS "tables_zone_id_idx" ON "tables" ("zone_id");
CREATE INDEX IF NOT EXISTS "staff_user_zones_zone_id_idx" ON "staff_user_zones" ("zone_id");
CREATE INDEX IF NOT EXISTS "menu_categories_parent_id_idx" ON "menu_categories" ("parent_id");
