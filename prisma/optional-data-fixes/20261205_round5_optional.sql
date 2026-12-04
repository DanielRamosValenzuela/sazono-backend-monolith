DELETE FROM "translations" t
WHERE t."entity_type"::text = 'MODIFIER_GROUP'
  AND NOT EXISTS (SELECT 1 FROM "modifier_groups" g WHERE g."id" = t."entity_id");

DELETE FROM "translations" t
WHERE t."entity_type"::text = 'MODIFIER_OPTION'
  AND NOT EXISTS (SELECT 1 FROM "modifier_options" o WHERE o."id" = t."entity_id");
