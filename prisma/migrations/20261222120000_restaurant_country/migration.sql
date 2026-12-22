ALTER TABLE "restaurants" ADD COLUMN IF NOT EXISTS "country" TEXT NOT NULL DEFAULT 'CL';

DO $$
BEGIN
  ALTER TABLE "restaurants" ADD CONSTRAINT "restaurants_country_format" CHECK ("country" ~ '^[A-Z]{2}$');
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;
