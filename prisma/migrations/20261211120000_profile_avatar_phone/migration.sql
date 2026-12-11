ALTER TABLE "staff_users" ADD COLUMN IF NOT EXISTS "avatar_url" TEXT;
ALTER TABLE "staff_users" ADD COLUMN IF NOT EXISTS "phone" TEXT;
ALTER TABLE "platform_admins" ADD COLUMN IF NOT EXISTS "avatar_url" TEXT;
ALTER TABLE "platform_admins" ADD COLUMN IF NOT EXISTS "phone" TEXT;

DO $$ BEGIN
  ALTER TABLE "staff_users" ADD CONSTRAINT "staff_users_phone_length" CHECK ("phone" IS NULL OR char_length("phone") BETWEEN 6 AND 32);
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE "platform_admins" ADD CONSTRAINT "platform_admins_phone_length" CHECK ("phone" IS NULL OR char_length("phone") BETWEEN 6 AND 32);
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;
