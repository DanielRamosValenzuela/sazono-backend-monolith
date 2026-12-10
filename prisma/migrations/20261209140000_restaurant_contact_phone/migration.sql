ALTER TABLE "restaurants" ADD COLUMN IF NOT EXISTS "contact_phone" TEXT;

DO $$ BEGIN
  ALTER TABLE "restaurants" ADD CONSTRAINT "restaurants_contact_phone_length" CHECK ("contact_phone" IS NULL OR char_length("contact_phone") BETWEEN 6 AND 32);
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;
