DO $$ BEGIN
  CREATE TYPE "CardTerminalAdapter" AS ENUM ('SIMULATED');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE "TerminalChargeStatus" AS ENUM ('PENDING', 'SENT', 'APPROVED', 'DECLINED', 'CANCELLED', 'EXPIRED', 'UNKNOWN');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

CREATE TABLE IF NOT EXISTS "card_terminals" (
  "id" UUID NOT NULL,
  "branch_id" UUID NOT NULL,
  "name" TEXT NOT NULL,
  "adapter" "CardTerminalAdapter" NOT NULL,
  "external_id" TEXT,
  "config" JSONB NOT NULL DEFAULT '{}',
  "active" BOOLEAN NOT NULL DEFAULT true,
  "last_seen_at" TIMESTAMPTZ(3),
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(3) NOT NULL,
  CONSTRAINT "card_terminals_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "card_terminals_branch_id_fkey" FOREIGN KEY ("branch_id") REFERENCES "branches"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS "card_terminals_branch_id_name_key" ON "card_terminals" ("branch_id", "name");
CREATE INDEX IF NOT EXISTS "card_terminals_branch_id_active_idx" ON "card_terminals" ("branch_id", "active");

CREATE TABLE IF NOT EXISTS "terminal_charges" (
  "id" UUID NOT NULL,
  "branch_id" UUID NOT NULL,
  "bill_id" UUID NOT NULL,
  "terminal_id" UUID NOT NULL,
  "idempotency_key" TEXT NOT NULL,
  "amount" DECIMAL(12,2) NOT NULL,
  "tip_amount" DECIMAL(12,2) NOT NULL DEFAULT 0,
  "currency" TEXT NOT NULL DEFAULT 'CLP',
  "status" "TerminalChargeStatus" NOT NULL DEFAULT 'PENDING',
  "provider_reference" TEXT,
  "authorization_code" TEXT,
  "card_brand" TEXT,
  "card_last4" TEXT,
  "payment_method" "PaymentMethod",
  "failure_reason" TEXT,
  "manual_resolution" BOOLEAN NOT NULL DEFAULT false,
  "resolution_note" TEXT,
  "requested_by_staff_id" UUID,
  "resolved_by_staff_id" UUID,
  "payment_id" UUID,
  "sent_at" TIMESTAMPTZ(3),
  "expires_at" TIMESTAMPTZ(3),
  "completed_at" TIMESTAMPTZ(3),
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(3) NOT NULL,
  CONSTRAINT "terminal_charges_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "terminal_charges_branch_id_fkey" FOREIGN KEY ("branch_id") REFERENCES "branches"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "terminal_charges_bill_id_fkey" FOREIGN KEY ("bill_id") REFERENCES "bills"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "terminal_charges_terminal_id_fkey" FOREIGN KEY ("terminal_id") REFERENCES "card_terminals"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "terminal_charges_amount_positive" CHECK ("amount" > 0),
  CONSTRAINT "terminal_charges_tip_non_negative" CHECK ("tip_amount" >= 0)
);

CREATE UNIQUE INDEX IF NOT EXISTS "terminal_charges_payment_id_key" ON "terminal_charges" ("payment_id");
CREATE UNIQUE INDEX IF NOT EXISTS "terminal_charges_branch_id_idempotency_key_key" ON "terminal_charges" ("branch_id", "idempotency_key");
CREATE INDEX IF NOT EXISTS "terminal_charges_bill_id_idx" ON "terminal_charges" ("bill_id");
CREATE INDEX IF NOT EXISTS "terminal_charges_terminal_id_status_idx" ON "terminal_charges" ("terminal_id", "status");
CREATE INDEX IF NOT EXISTS "terminal_charges_status_expires_at_idx" ON "terminal_charges" ("status", "expires_at");
CREATE INDEX IF NOT EXISTS "terminal_charges_branch_id_created_at_idx" ON "terminal_charges" ("branch_id", "created_at");

CREATE UNIQUE INDEX IF NOT EXISTS "terminal_charges_one_active_per_terminal" ON "terminal_charges" ("terminal_id") WHERE "status" IN ('PENDING', 'SENT', 'UNKNOWN');
CREATE UNIQUE INDEX IF NOT EXISTS "terminal_charges_one_active_per_bill" ON "terminal_charges" ("bill_id") WHERE "status" IN ('PENDING', 'SENT', 'UNKNOWN');
