DO $$ BEGIN
  CREATE TYPE "PlatformRole" AS ENUM ('OWNER', 'SUPPORT');
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

ALTER TABLE "platform_admins" ADD COLUMN IF NOT EXISTS "role" "PlatformRole" NOT NULL DEFAULT 'OWNER';
