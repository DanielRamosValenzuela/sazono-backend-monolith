CREATE TABLE IF NOT EXISTS "platform_settings" (
  "key" TEXT NOT NULL,
  "value" JSONB NOT NULL,
  "version" INTEGER NOT NULL DEFAULT 1,
  "updated_by_platform_admin_id" UUID,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(3) NOT NULL,
  CONSTRAINT "platform_settings_pkey" PRIMARY KEY ("key"),
  CONSTRAINT "platform_settings_key_format" CHECK (char_length("key") <= 80 AND "key" ~ '^[a-z][A-Za-z0-9]*(\.[a-z][A-Za-z0-9]*)+$'),
  CONSTRAINT "platform_settings_value_not_json_null" CHECK (jsonb_typeof("value") <> 'null'),
  CONSTRAINT "platform_settings_value_size" CHECK (octet_length("value"::text) <= 4096),
  CONSTRAINT "platform_settings_version_positive" CHECK ("version" >= 1)
);
ALTER TABLE "platform_settings" ENABLE ROW LEVEL SECURITY;
