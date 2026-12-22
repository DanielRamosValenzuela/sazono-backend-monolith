ALTER TABLE "branch_settings" ADD COLUMN IF NOT EXISTS "tip_zone_attribution" BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE IF NOT EXISTS "tip_agreements" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "branch_id" UUID NOT NULL,
  "version" INTEGER NOT NULL,
  "scope" TEXT NOT NULL,
  "split_method" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'PENDING',
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "created_by_staff_user_id" UUID NOT NULL,
  "activated_at" TIMESTAMPTZ(3),
  "activated_by_staff_user_id" UUID,
  "ended_at" TIMESTAMPTZ(3),
  "ended_by_staff_user_id" UUID,
  CONSTRAINT "tip_agreements_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "tip_agreements_branch_id_fkey" FOREIGN KEY ("branch_id") REFERENCES "branches" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "tip_agreements_created_by_staff_user_id_fkey" FOREIGN KEY ("created_by_staff_user_id") REFERENCES "staff_users" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "tip_agreements_activated_by_staff_user_id_fkey" FOREIGN KEY ("activated_by_staff_user_id") REFERENCES "staff_users" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT "tip_agreements_ended_by_staff_user_id_fkey" FOREIGN KEY ("ended_by_staff_user_id") REFERENCES "staff_users" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT "tip_agreements_version_positive" CHECK ("version" > 0),
  CONSTRAINT "tip_agreements_scope_values" CHECK ("scope" IN ('UNASSIGNED', 'ALL')),
  CONSTRAINT "tip_agreements_split_method_values" CHECK ("split_method" IN ('EQUAL', 'PERCENT')),
  CONSTRAINT "tip_agreements_status_values" CHECK ("status" IN ('PENDING', 'ACTIVE', 'ENDED')),
  CONSTRAINT "tip_agreements_status_dates" CHECK (
    ("status" = 'PENDING' AND "activated_at" IS NULL AND "ended_at" IS NULL)
    OR ("status" = 'ACTIVE' AND "activated_at" IS NOT NULL AND "ended_at" IS NULL)
    OR ("status" = 'ENDED' AND "ended_at" IS NOT NULL)
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS "tip_agreements_branch_id_version_key" ON "tip_agreements" ("branch_id", "version");
CREATE UNIQUE INDEX IF NOT EXISTS "tip_agreements_one_active_per_branch" ON "tip_agreements" ("branch_id") WHERE "status" = 'ACTIVE';
CREATE UNIQUE INDEX IF NOT EXISTS "tip_agreements_one_pending_per_branch" ON "tip_agreements" ("branch_id") WHERE "status" = 'PENDING';

CREATE TABLE IF NOT EXISTS "tip_agreement_members" (
  "agreement_id" UUID NOT NULL,
  "staff_user_id" UUID NOT NULL,
  "percent" DECIMAL(5, 2),
  "accepted_at" TIMESTAMPTZ(3),
  CONSTRAINT "tip_agreement_members_pkey" PRIMARY KEY ("agreement_id", "staff_user_id"),
  CONSTRAINT "tip_agreement_members_agreement_id_fkey" FOREIGN KEY ("agreement_id") REFERENCES "tip_agreements" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "tip_agreement_members_staff_user_id_fkey" FOREIGN KEY ("staff_user_id") REFERENCES "staff_users" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "tip_agreement_members_percent_range" CHECK ("percent" IS NULL OR ("percent" > 0 AND "percent" <= 100))
);

CREATE INDEX IF NOT EXISTS "tip_agreement_members_staff_user_id_idx" ON "tip_agreement_members" ("staff_user_id");

ALTER TABLE "payments" ADD COLUMN IF NOT EXISTS "tip_staff_user_id" UUID;
ALTER TABLE "payments" ADD COLUMN IF NOT EXISTS "tip_agreement_id" UUID;
ALTER TABLE "payments" ADD COLUMN IF NOT EXISTS "tip_assigned_at" TIMESTAMPTZ(3);

DO $$ BEGIN
  ALTER TABLE "payments" ADD CONSTRAINT "payments_tip_staff_user_id_fkey" FOREIGN KEY ("tip_staff_user_id") REFERENCES "staff_users" ("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE "payments" ADD CONSTRAINT "payments_tip_agreement_id_fkey" FOREIGN KEY ("tip_agreement_id") REFERENCES "tip_agreements" ("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE "payments" ADD CONSTRAINT "payments_tip_attribution_requires_assigned_at" CHECK ("tip_assigned_at" IS NOT NULL OR ("tip_staff_user_id" IS NULL AND "tip_agreement_id" IS NULL));
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

CREATE INDEX IF NOT EXISTS "payments_tip_staff_user_id_idx" ON "payments" ("tip_staff_user_id");
CREATE INDEX IF NOT EXISTS "payments_tip_agreement_id_idx" ON "payments" ("tip_agreement_id");
CREATE INDEX IF NOT EXISTS "payments_tip_ledger_idx" ON "payments" ("bill_id") WHERE "tip_assigned_at" IS NOT NULL;

CREATE TABLE IF NOT EXISTS "tip_settlements" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "branch_id" UUID NOT NULL,
  "kind" TEXT NOT NULL,
  "agreement_id" UUID,
  "method" TEXT NOT NULL,
  "cash_movement_id" UUID,
  "total" DECIMAL(12, 2) NOT NULL,
  "note" TEXT,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "created_by_staff_user_id" UUID NOT NULL,
  "voided_at" TIMESTAMPTZ(3),
  "voided_by_staff_user_id" UUID,
  "void_reason" TEXT,
  CONSTRAINT "tip_settlements_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "tip_settlements_branch_id_fkey" FOREIGN KEY ("branch_id") REFERENCES "branches" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "tip_settlements_agreement_id_fkey" FOREIGN KEY ("agreement_id") REFERENCES "tip_agreements" ("id") ON DELETE NO ACTION ON UPDATE CASCADE,
  CONSTRAINT "tip_settlements_cash_movement_id_fkey" FOREIGN KEY ("cash_movement_id") REFERENCES "cash_movements" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "tip_settlements_created_by_staff_user_id_fkey" FOREIGN KEY ("created_by_staff_user_id") REFERENCES "staff_users" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "tip_settlements_voided_by_staff_user_id_fkey" FOREIGN KEY ("voided_by_staff_user_id") REFERENCES "staff_users" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "tip_settlements_kind_values" CHECK ("kind" IN ('OWN', 'POOL')),
  CONSTRAINT "tip_settlements_agreement_matches_kind" CHECK (("kind" = 'POOL') = ("agreement_id" IS NOT NULL)),
  CONSTRAINT "tip_settlements_method_values" CHECK ("method" IN ('CASH_DRAWER', 'CASH_OUTSIDE', 'TRANSFER')),
  CONSTRAINT "tip_settlements_cash_movement_matches_method" CHECK (("method" = 'CASH_DRAWER') = ("cash_movement_id" IS NOT NULL)),
  CONSTRAINT "tip_settlements_total_positive" CHECK ("total" > 0),
  CONSTRAINT "tip_settlements_note_length" CHECK ("note" IS NULL OR char_length("note") <= 500),
  CONSTRAINT "tip_settlements_void_complete" CHECK (
    ("voided_at" IS NULL AND "voided_by_staff_user_id" IS NULL AND "void_reason" IS NULL)
    OR ("voided_at" IS NOT NULL AND "voided_by_staff_user_id" IS NOT NULL AND char_length("void_reason") BETWEEN 3 AND 500)
  )
);

CREATE INDEX IF NOT EXISTS "tip_settlements_branch_id_created_at_idx" ON "tip_settlements" ("branch_id", "created_at");

CREATE TABLE IF NOT EXISTS "tip_settlement_payments" (
  "settlement_id" UUID NOT NULL,
  "payment_id" UUID NOT NULL,
  "amount" DECIMAL(12, 2) NOT NULL,
  CONSTRAINT "tip_settlement_payments_pkey" PRIMARY KEY ("settlement_id", "payment_id"),
  CONSTRAINT "tip_settlement_payments_settlement_id_fkey" FOREIGN KEY ("settlement_id") REFERENCES "tip_settlements" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "tip_settlement_payments_payment_id_fkey" FOREIGN KEY ("payment_id") REFERENCES "payments" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "tip_settlement_payments_amount_positive" CHECK ("amount" > 0)
);

CREATE INDEX IF NOT EXISTS "tip_settlement_payments_payment_id_idx" ON "tip_settlement_payments" ("payment_id");

CREATE TABLE IF NOT EXISTS "tip_settlement_lines" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "settlement_id" UUID NOT NULL,
  "staff_user_id" UUID NOT NULL,
  "amount" DECIMAL(12, 2) NOT NULL,
  "acknowledged_at" TIMESTAMPTZ(3),
  CONSTRAINT "tip_settlement_lines_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "tip_settlement_lines_settlement_id_fkey" FOREIGN KEY ("settlement_id") REFERENCES "tip_settlements" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "tip_settlement_lines_staff_user_id_fkey" FOREIGN KEY ("staff_user_id") REFERENCES "staff_users" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "tip_settlement_lines_amount_not_negative" CHECK ("amount" >= 0)
);

CREATE UNIQUE INDEX IF NOT EXISTS "tip_settlement_lines_settlement_id_staff_user_id_key" ON "tip_settlement_lines" ("settlement_id", "staff_user_id");
CREATE INDEX IF NOT EXISTS "tip_settlement_lines_staff_user_id_idx" ON "tip_settlement_lines" ("staff_user_id");

ALTER TABLE "tip_agreements" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "tip_agreement_members" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "tip_settlements" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "tip_settlement_payments" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "tip_settlement_lines" ENABLE ROW LEVEL SECURITY;
