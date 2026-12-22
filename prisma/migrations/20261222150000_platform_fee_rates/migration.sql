CREATE TABLE IF NOT EXISTS "platform_fee_rates" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "restaurant_id" UUID NOT NULL,
  "effective_month" DATE NOT NULL,
  "fee_bps" INTEGER NOT NULL,
  "reason" TEXT NOT NULL,
  "created_by_platform_admin_id" UUID NOT NULL,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "platform_fee_rates_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "platform_fee_rates_restaurant_id_fkey" FOREIGN KEY ("restaurant_id") REFERENCES "restaurants" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "platform_fee_rates_fee_bps_range" CHECK ("fee_bps" BETWEEN 0 AND 10000),
  CONSTRAINT "platform_fee_rates_month_start" CHECK (EXTRACT(DAY FROM "effective_month") = 1),
  CONSTRAINT "platform_fee_rates_reason_length" CHECK (char_length("reason") BETWEEN 3 AND 500)
);

CREATE UNIQUE INDEX IF NOT EXISTS "platform_fee_rates_restaurant_id_effective_month_key" ON "platform_fee_rates" ("restaurant_id", "effective_month");

ALTER TABLE "platform_fee_rates" ENABLE ROW LEVEL SECURITY;
