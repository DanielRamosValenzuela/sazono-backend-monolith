UPDATE "payment_attempts" pa
SET "status" = 'FAILED', "failure_reason" = 'Intento abandonado', "updated_at" = now()
WHERE pa."provider" = 'MANUAL'
  AND pa."status" = 'PENDING'
  AND pa."provider_reference" IS NULL
  AND pa."created_at" < now() - interval '15 minutes'
  AND NOT EXISTS (SELECT 1 FROM "payments" p WHERE p."payment_attempt_id" = pa."id");

UPDATE "table_sessions" ts
SET "status" = 'CLOSED', "close_reason" = 'auto-closed', "updated_at" = now()
FROM "bills" b
WHERE b."table_session_id" = ts."id"
  AND ts."status" = 'ABANDONED'
  AND ts."close_reason" = 'auto-expired'
  AND b."status" = 'PAID';

UPDATE "bills" b
SET "status" = 'ABANDONED', "updated_at" = now()
FROM "table_sessions" ts
WHERE ts."id" = b."table_session_id"
  AND ts."status" = 'ABANDONED'
  AND b."status" IN ('OPEN', 'PARTIALLY_PAID');

WITH "stale" AS (
  UPDATE "bill_splits"
  SET "status" = 'CANCELLED', "updated_at" = now()
  WHERE "status" IN ('OPEN', 'PARTIALLY_PAID')
    AND "bill_id" IN (SELECT "id" FROM "bills" WHERE "status" IN ('PAID', 'ABANDONED'))
  RETURNING "id"
)
UPDATE "bill_split_participants"
SET "status" = 'CANCELLED', "updated_at" = now()
WHERE "bill_split_id" IN (SELECT "id" FROM "stale")
  AND "status" IN ('PENDING', 'PARTIALLY_PAID', 'FAILED');

UPDATE "orders"
SET "status" = 'CANCELLED', "updated_at" = now()
WHERE "status" IN ('AWAITING_PAYMENT', 'PAYMENT_FAILED')
  AND "table_session_id" IN (SELECT "id" FROM "table_sessions" WHERE "status" IN ('CLOSED', 'ABANDONED'));

UPDATE "payments"
SET "method" = 'OTHER'
WHERE "status" = 'PAID'
  AND "method" IS NULL;

UPDATE "bills" b
SET "status" = 'VOID', "updated_at" = now()
WHERE b."status" = 'PAID'
  AND b."total_amount" = 0
  AND b."discount_amount" = 0
  AND NOT EXISTS (SELECT 1 FROM "payments" p WHERE p."bill_id" = b."id")
  AND NOT EXISTS (SELECT 1 FROM "orders" o WHERE o."bill_id" = b."id" AND o."status" <> 'CANCELLED');

UPDATE "branch_settings"
SET "qr_payment_mode" = 'prepaid_order'
WHERE "qr_payment_mode" <> 'prepaid_order';

UPDATE "refunds" r
SET "credit_note_status" = 'NOT_REQUIRED', "updated_at" = now()
WHERE r."credit_note_status" = 'PENDING'
  AND r."status" = 'SUCCEEDED'
  AND NOT EXISTS (SELECT 1 FROM "tax_documents" t WHERE t."refund_id" = r."id");
