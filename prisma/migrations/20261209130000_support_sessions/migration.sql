CREATE TABLE IF NOT EXISTS "support_sessions" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "platform_admin_id" UUID NOT NULL,
  "restaurant_id" UUID NOT NULL,
  "reason" TEXT NOT NULL,
  "started_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "expires_at" TIMESTAMPTZ(3) NOT NULL,
  "ended_at" TIMESTAMPTZ(3),
  "end_reason" TEXT,
  "ip" TEXT,
  "user_agent" TEXT,
  CONSTRAINT "support_sessions_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "support_sessions_platform_admin_id_fkey" FOREIGN KEY ("platform_admin_id") REFERENCES "platform_admins" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "support_sessions_restaurant_id_fkey" FOREIGN KEY ("restaurant_id") REFERENCES "restaurants" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "support_sessions_reason_length" CHECK (char_length("reason") BETWEEN 10 AND 500),
  CONSTRAINT "support_sessions_end_reason_values" CHECK ("end_reason" IS NULL OR "end_reason" IN ('MANUAL', 'REVOKED', 'ADMIN_DISABLED', 'ADMIN_ROLE_CHANGED')),
  CONSTRAINT "support_sessions_expires_after_start" CHECK ("expires_at" > "started_at")
);

CREATE INDEX IF NOT EXISTS "support_sessions_restaurant_id_started_at_idx" ON "support_sessions" ("restaurant_id", "started_at");
CREATE INDEX IF NOT EXISTS "support_sessions_platform_admin_id_ended_at_expires_at_idx" ON "support_sessions" ("platform_admin_id", "ended_at", "expires_at");

ALTER TABLE "support_sessions" ENABLE ROW LEVEL SECURITY;
