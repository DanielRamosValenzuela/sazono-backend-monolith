# Migración de las funciones de la ronda 5 (20261205000000_round5_features)

Una sola migración aditiva e idempotente con todo el esquema que piden los diseños de la ronda 5 (D01, D02, D06, D07, D08, D09, D10, D11, D14 y el borrador de D17). **No se aplica sola**: la revisa y la aplica el dueño. Estado: **pendiente de aprobación, no aplicada a ninguna base** (verificada solo sobre PGlite en memoria y contra la estructura de QA con consultas de solo lectura). Archivos:

- `prisma/migrations/20261205000000_round5_features/migration.sql`: solo DDL; no hay ninguna sentencia de datos.
- `prisma/optional-data-fixes/20261205_round5_optional.sql`: limpieza de datos opcional (huérfanos de traducciones de modificadores), fuera de la migración.
- `prisma/schema.prisma`: refleja todo lo que Prisma sabe expresar. Esta migración no tiene índices parciales ni de expresión; los `CHECK` y la RLS solo existen en la base, como en las migraciones anteriores.

## Cómo aplicarla

1. Snapshot o rama de Supabase del proyecto QA.
2. Correr las consultas de precondición de la sección siguiente (todas deben dar lo indicado).
3. `npx prisma migrate deploy` contra `DIRECT_URL` (el rol propietario de las tablas y de los enums, el mismo que corrió las migraciones anteriores).
4. Recién después, desplegar el backend. **No empujar ni desplegar `master` antes de aplicar la migración**: `schema.prisma` ya incluye las columnas nuevas y el cliente Prisma regenerado las selecciona en cada lectura de `branch_settings`, `menu_categories`, `bill_splits`, `printers`, `staff_device_tokens` y `payment_attempts`. Contra una base sin la migración esas lecturas fallan con `P2022` (columna inexistente), o sea casi toda la aplicación. El backend viejo que sirve Render hoy sigue funcionando con la migración ya aplicada (todo es aditivo).
5. `npm run db:drift` debe terminar con "Sin drift".
6. Opcional: la limpieza de datos (ver más abajo).

La migración corre en una transacción implícita: si algo falla se revierte completa. Los seis `ALTER TYPE ... ADD VALUE IF NOT EXISTS` van primero y ninguna sentencia posterior usa un valor nuevo (PostgreSQL no permite usar un valor agregado en la misma transacción). `EmailOutboxStatus` se crea con `CREATE TYPE` dentro del mismo archivo y su valor `'PENDING'` sí se usa como default de `email_outbox.status`: es legal porque el tipo nace en la misma transacción (la restricción solo afecta a `ADD VALUE` sobre un tipo que ya existía).

## Qué hace cada bloque

| Función | Sentencias | Para qué |
| --- | --- | --- |
| D07 modificadores traducidos | `ALTER TYPE "TranslationEntityType" ADD VALUE IF NOT EXISTS 'MODIFIER_GROUP'` y `'MODIFIER_OPTION'`; `CREATE INDEX "translations_entity_id_idx" ON "translations" ("entity_id")` | Permite traducir grupos y opciones de modificadores y buscar o borrar traducciones por `entity_id` sin conocer el tipo (la clave única existente empieza por `entity_type` y no sirve para eso). |
| D11 impresión de cuenta y comprobantes | `ALTER TYPE "PrintJobKind" ADD VALUE IF NOT EXISTS` con `PRECUENTA`, `RECEIPT`, `CREDIT_NOTE`, `Z_REPORT`; `printers.print_receipts BOOLEAN NOT NULL DEFAULT false` | Cuatro tipos nuevos de trabajo de impresión y la marca de la impresora que imprime cuentas, comprobantes, reembolsos y Z. Sin backfill: el administrador marca la impresora desde la pantalla. |
| D01 horarios | `branch_settings.opening_hours JSONB` con `CHECK` de arreglo; `menu_categories.availability JSONB` con `CHECK` de objeto | Horario semanal de pedidos QR por sucursal y ventana horaria por categoría. `NULL` significa "sin horario / siempre disponible": todo queda como hoy. |
| D02 avisos entre roles | tabla `staff_alerts`, índice `(branch_id, created_at DESC)`, RLS | Avisos cortos de un rol a otros dentro de una sucursal. `target_roles` es `TEXT[]` (no `"Role"[]`) porque `@prisma/adapter-pg` lee los arreglos de enum como texto; un `CHECK` exige valores del enum `Role`, entre 1 y 6 roles y mensaje de 1 a 140 caracteres. |
| D06 vistas guardadas | tabla `report_saved_views`, único `(staff_user_id, branch_id, name_key)`, índice por `branch_id`, RLS | Vistas guardadas de reportes por usuario y sucursal; `name_key` es el nombre en minúsculas para que no se repita sin distinguir mayúsculas. |
| D08 división iniciada por el comensal | `bill_splits.created_by_source TEXT NOT NULL DEFAULT 'STAFF'`, `bill_splits.idempotency_key TEXT`, único `(bill_id, idempotency_key)`; tabla `bill_split_participant_items` con único `(participant_id, bill_item_id)`, índice por `bill_item_id`, `CHECK (quantity > 0)`, RLS | Distinguir divisiones del comensal de las del personal, reintentos idempotentes de la creación y reservar los productos que paga cada parte para no cobrar dos veces el mismo producto. Los valores `STAFF` y `DINER` son constantes del código. |
| D09 correo y recuperación de contraseña | enum `EmailOutboxStatus`; tablas `email_outbox` (único por `dedupe_key`, índices `(status, next_attempt_at)` y `(template, created_at)`) y `password_reset_tokens` (único `token_hash`, índice `(auth_user_id, created_at)`); RLS en ambas | Bandeja de salida de correos (mismo patrón outbox que `tax_documents`) y tokens de un solo uso para recuperar contraseña. Solo se guarda el SHA-256 del token; no hay llave foránea a `auth.users` (no es una tabla Prisma y Prisma responde `P4002` con referencias entre esquemas). |
| D10 sesiones de refresco | tabla `auth_refresh_tokens` con `id` por defecto `gen_random_uuid()`, único `token_hash`, índices `family_id`, `profile_id`, `auth_user_id`, RLS | Una fila por refresh token emitido (solo el hash), agrupadas por familia para rotación, detección de reuso y cierre de sesión inmediato. Sin llaves foráneas a propósito (`profile_type` distingue staff de platform admin). |
| D14 idioma de los avisos push | `staff_device_tokens.locale TEXT NOT NULL DEFAULT 'es'` | Redactar el aviso push en el idioma del dispositivo. Los dispositivos ya registrados y los clientes antiguos que no envían `locale` siguen recibiendo español. |
| D17 pagos idempotentes (**provisional**) | `payment_attempts.idempotency_key TEXT`; único `(idempotency_key, bill_id)` | Guardar la `Idempotency-Key` opcional del pago del comensal y evitar dos intentos simultáneos con la misma clave sobre la misma cuenta. Proviene del borrador de D17 (la especificación final aún no está cerrada). Revierte la decisión del doc 56 de no agregar esta columna, porque el diseño nuevo ya no guarda la clave en `payments.provider_reference`. |

Todas las columnas nuevas de tablas existentes son anulables o tienen default constante, así que el backend viejo no se rompe: las filas existentes quedan con `NULL` o con el default y los `INSERT` del código viejo (que no mencionan las columnas) siguen funcionando. Los índices únicos nuevos sobre tablas existentes cubren columnas recién creadas y todas `NULL` (en PostgreSQL los `NULL` no chocan), por lo que no hay nada que preparar en los datos.

## Reconciliaciones entre diseños

- **Una sola carpeta y un solo timestamp** (`20261205000000_round5_features`) en lugar de tres que se pisaban: D06 proponía `20261205120000_report_saved_views`, D11 `20261205120000_print_bill_documents` (mismo prefijo que D06) y D10 `20261205140000_auth_refresh_tokens`.
- **Enums**: los seis `ADD VALUE` de D07 y D11 van juntos al comienzo y ninguna sentencia los usa. `EmailOutboxStatus` (D09) es un `CREATE TYPE` en un bloque `DO` con `duplicate_object`, por lo que es idempotente.
- **Relaciones inversas**: `Branch` suma `staffAlerts` (D02) y `reportSavedViews` (D06); `StaffUser` suma `createdAlerts` (D02, relación con nombre `StaffAlertCreatedBy`) y `reportSavedViews` (D06); `BillSplitParticipant` suma `items` y `BillItem` suma `splitClaims` (D08).
- **Estilo SQL**: D08 proponía tipos en minúsculas y D06 un `name` sin default; todo se normalizó al estilo del repositorio (`UUID`, `TEXT`, `TIMESTAMPTZ(3)`, `DECIMAL(12,2)`, nombres entre comillas, `CREATE TABLE IF NOT EXISTS` con claves foráneas dentro de la misma sentencia).
- **`target_roles`** queda `NOT NULL`. Si Prisma genera el DDL desde cero emite la columna anulable; contra una base con la columna `NOT NULL` Prisma no propone ningún cambio (verificado), igual que `tip_presets`.
- **`created_by_source` y `locale`** no llevan `CHECK` de valores permitidos: los diseños dejan esa validación al DTO y la lista de valores puede crecer sin migrar.
- **D01** no usa `@map("availability")` ni `@map` donde el nombre de la columna coincide con el del campo.
- **D07** el borrado de huérfanos pasó al archivo opcional (usa `entity_type::text` para que no falle ni siquiera si se corre antes de la migración).
- **D10** no incluye el índice por `expires_at` del borrador (ninguna consulta lo usa). El modelo usa `dbgenerated("gen_random_uuid()")` para que `prisma migrate diff` no proponga quitar el default, que la rotación necesita en su SQL crudo.
- **RLS**: cada tabla nueva lleva `ENABLE ROW LEVEL SECURITY` sin políticas, igual que `card_terminals`, `terminal_charges` y el resto. No se agregan `GRANT` ni `REVOKE` (ninguna migración del repositorio los usa).
- **Numeración de documentos**: este documento toma el número 57. Los diseños D01, D02, D03 y D09 también planeaban un `docs/57-*` y D02 un `docs/63-*`; esas unidades deben renumerar sus documentos de funcionalidad.

## Precondiciones medidas en QA (2026-12-04, solo lectura)

| Verificación | Resultado |
| --- | --- |
| Versión y propietario | PostgreSQL 17.6; tablas y enums afectados pertenecen a `postgres`; `gen_random_uuid()` disponible; `auth.users` existe |
| Tablas nuevas (`staff_alerts`, `report_saved_views`, `bill_split_participant_items`, `email_outbox`, `password_reset_tokens`, `auth_refresh_tokens`) y tipo `EmailOutboxStatus` | No existen |
| Columnas nuevas (`branch_settings.opening_hours`, `menu_categories.availability`, `bill_splits.created_by_source` y `idempotency_key`, `printers.print_receipts`, `staff_device_tokens.locale`, `payment_attempts.idempotency_key`) | No existen |
| Índices y `CHECK` con los nombres nuevos | No existen |
| Valores del enum | `TranslationEntityType`: MENU, MENU_CATEGORY, MENU_ITEM. `PrintJobKind`: COMANDA, VOID, TEST. Ninguno de los seis valores nuevos existe |
| Filas de las tablas que reciben columnas o índices | `branch_settings` 27, `menu_categories` 71, `translations` 10, `bill_splits` 41, `bill_split_participants` 85, `bill_items` 823, `printers` 2, `print_jobs` 0, `staff_device_tokens` 2, `payment_attempts` 485 (`staff_users` 81, `branches` 27) |
| Transacciones largas o `idle in transaction` | 0 (los `ALTER TABLE` toman `ACCESS EXCLUSIVE` por milisegundos) |
| `_prisma_migrations` | Las 7 migraciones anteriores aplicadas y terminadas; esta quedaría pendiente |
| Estructura física de QA frente a las migraciones del repositorio | Idéntica: huella md5 por sección (columnas, índices, restricciones, enums y RLS) igual a la de PGlite con todas las migraciones anteriores a esta |
| Asesor de seguridad de Supabase (base de comparación) | 53 avisos `rls_enabled_no_policy` de nivel INFO (todas las tablas de `public`), 0 errores `rls_disabled_in_public`, 1 aviso ajeno al esquema (`auth_leaked_password_protection`). Después de aplicar deben ser 59 INFO y ningún error |

Consultas para repetir las precondiciones:

```sql
SELECT table_name, column_name FROM information_schema.columns WHERE table_schema = 'public' AND (table_name, column_name) IN (('branch_settings','opening_hours'),('menu_categories','availability'),('bill_splits','created_by_source'),('bill_splits','idempotency_key'),('printers','print_receipts'),('staff_device_tokens','locale'),('payment_attempts','idempotency_key'));
SELECT to_regclass('public.staff_alerts'), to_regclass('public.report_saved_views'), to_regclass('public.bill_split_participant_items'), to_regclass('public.email_outbox'), to_regclass('public.password_reset_tokens'), to_regclass('public.auth_refresh_tokens'), to_regtype('public."EmailOutboxStatus"');
SELECT t.typname, string_agg(e.enumlabel, ',' ORDER BY e.enumsortorder) FROM pg_type t JOIN pg_enum e ON e.enumtypid = t.oid WHERE t.typname IN ('TranslationEntityType', 'PrintJobKind') GROUP BY 1;
```

Las dos primeras deben devolver cero filas y solo nulos; la tercera, las listas de la tabla de arriba. Si alguna columna o tabla ya existiera (por ejemplo por una aplicación manual previa) la migración sigue siendo segura: todo es `IF NOT EXISTS`.

## Verificación posterior

```sql
SELECT table_name, column_name, is_nullable, column_default FROM information_schema.columns WHERE table_schema = 'public' AND (table_name, column_name) IN (('branch_settings','opening_hours'),('menu_categories','availability'),('bill_splits','created_by_source'),('bill_splits','idempotency_key'),('printers','print_receipts'),('staff_device_tokens','locale'),('payment_attempts','idempotency_key')) ORDER BY 1, 2;
SELECT relname, relrowsecurity FROM pg_class WHERE relname IN ('staff_alerts','report_saved_views','bill_split_participant_items','email_outbox','password_reset_tokens','auth_refresh_tokens');
SELECT indexname FROM pg_indexes WHERE schemaname = 'public' AND indexname IN ('translations_entity_id_idx','bill_splits_bill_id_idempotency_key_key','payment_attempts_idempotency_key_bill_id_key','staff_alerts_branch_id_created_at_idx','report_saved_views_owner_name_key','email_outbox_dedupe_key_key','password_reset_tokens_token_hash_key','auth_refresh_tokens_token_hash_key');
SELECT t.typname, string_agg(e.enumlabel, ',' ORDER BY e.enumsortorder) FROM pg_type t JOIN pg_enum e ON e.enumtypid = t.oid WHERE t.typname IN ('TranslationEntityType', 'PrintJobKind', 'EmailOutboxStatus') GROUP BY 1;
```

Después: `npm run db:drift` ("Sin drift"), y el asesor de seguridad (sin errores `rls_disabled_in_public`; 59 avisos INFO `rls_enabled_no_policy`).

## Qué pasa si el backend nuevo corre antes de la migración

Depende del diseño; el orden recomendado (migración, backend, UI) evita todos estos casos:

- D01, D08, D11, D14 y D17: **falla** (`P2022`) porque Prisma selecciona las columnas nuevas en lecturas que ya existen. Son precondición dura.
- D02, D06, D09 y D10: el código nuevo detecta la ausencia de las tablas (`to_regclass` / error de tabla inexistente) y degrada: avisos y vistas guardadas responden 503 con código estable, el correo no se encola y la sesión de refresco cae al modo sin estado.
- D07: las lecturas funcionan; guardar una traducción de modificador falla con 500 hasta que existan los valores del enum.

## Excluido a propósito

- D03, D04, D05, D12, D13, D15, D16, D18 y D19: sus diseños no necesitan esquema (`schemaDelta` vacío).
- Índices parciales o de expresión: ninguno; no hubo que ampliar la lista de invariantes de `npm run db:drift`.
- `CHECK` de valores en `bill_splits.created_by_source` y `staff_device_tokens.locale`, purga programada de `staff_alerts`, llaves foráneas desde `password_reset_tokens` y `auth_refresh_tokens` hacia `auth.users` (ver arriba) y cualquier `GRANT`/`REVOKE`.
- Todo DML: el único dato propuesto por un diseño (huérfanos de traducciones) va aparte.

## Limpieza de datos opcional

`prisma/optional-data-fixes/20261205_round5_optional.sql`, sin comentarios, dos sentencias independientes e idempotentes. Se corre **después** de aplicar y confirmar la migración y de la limpieza AUD, y solo tras revisar el `SELECT count(*)` equivalente.

| Sentencia | Filas que tocaría hoy en QA |
| --- | --- |
| Borrar traducciones `MODIFIER_GROUP` cuyo grupo ya no existe en `modifier_groups` (carrera entre guardar traducción y borrar el grupo, o grupos borrados por SQL, por ejemplo por el runner de limpieza AUD) | 0 (hoy no existe ninguna traducción de ese tipo porque el valor del enum aún no existe) |
| Borrar traducciones `MODIFIER_OPTION` cuya opción ya no existe en `modifier_options` | 0 (ídem) |

Comprobado sobre PGlite con huérfanos y filas vivas sembrados: borra solo los huérfanos, conserva las traducciones vivas y las de otros tipos, y una segunda corrida no cambia nada.

```sql
SELECT count(*) FROM translations t WHERE t.entity_type::text = 'MODIFIER_GROUP' AND NOT EXISTS (SELECT 1 FROM modifier_groups g WHERE g.id = t.entity_id);
SELECT count(*) FROM translations t WHERE t.entity_type::text = 'MODIFIER_OPTION' AND NOT EXISTS (SELECT 1 FROM modifier_options o WHERE o.id = t.entity_id);
```

## Validación hecha antes de entregar

- Todas las migraciones del repositorio más esta, aplicadas en orden sobre PGlite en memoria **dos veces**, y además dentro de un `BEGIN ... COMMIT` explícito dos veces: el esquema resultante es idéntico en la segunda pasada.
- Comparación con lo que Prisma generaría: `prisma migrate diff --from-schema <schema anterior> --to-schema <schema nuevo> --script` propone exactamente los mismos objetos que la migración (tablas, columnas, enums, índices y llaves foráneas con los mismos nombres). La única diferencia estructural son los `CHECK` y la RLS, que Prisma no modela.
- `prisma migrate diff --from-config-datasource` desde PGlite con todas las migraciones anteriores hacia el esquema nuevo propone solo esos mismos objetos; desde PGlite **con** esta migración aplicada no propone nada nuevo, salvo la deriva anterior ya documentada en el doc 56 (`updated_at` con `DEFAULT CURRENT_TIMESTAMP` en `platform_fee_statements`, `restaurant_tax_provider_accounts` y `tax_documents`; inofensiva, no se corrige aquí).
- Contra la base real `prisma migrate diff --from-config-datasource` responde `P4002` (claves foráneas hacia `auth.users`, ver doc 02), como antes. En su lugar: `npm run db:drift` contra QA con el cliente regenerado reporta exactamente 6 tablas, 7 columnas y 3 enums (dos con valores nuevos y `EmailOutboxStatus`) que crea esta migración y nada más; y la huella física de QA es idéntica a la de PGlite antes de la migración, así que aplicar sobre QA da el mismo resultado que sobre PGlite. Sobre PGlite ya migrada `npm run db:drift` termina con "Sin drift".
- Pruebas de comportamiento sobre PGlite con filas previas sembradas: las filas existentes quedan con los defaults esperados, los `INSERT` sin las columnas nuevas siguen funcionando, los `NULL` repetidos no chocan en los únicos nuevos, y los `CHECK`, las llaves foráneas, los únicos y los `ON DELETE CASCADE` rechazan o actúan como indican los diseños.
- `tsc`, `eslint` (sin errores) y `jest` completo (325 suites, 3509 pruebas) en verde con el cliente regenerado.

## Reversa

El DDL se revierte con las sentencias siguientes (el código nuevo y el cliente Prisma regenerado deben retirarse antes). Las tablas nuevas contienen solo datos operativos derivados (avisos, vistas guardadas, bandeja de correo, tokens), pero `DROP TABLE` los pierde: hacerlo solo si se descarta la función completa.

```sql
DROP TABLE IF EXISTS "auth_refresh_tokens", "password_reset_tokens", "email_outbox", "bill_split_participant_items", "report_saved_views", "staff_alerts";
DROP TYPE IF EXISTS "EmailOutboxStatus";
DROP INDEX IF EXISTS "translations_entity_id_idx", "bill_splits_bill_id_idempotency_key_key", "payment_attempts_idempotency_key_bill_id_key";
ALTER TABLE "branch_settings" DROP CONSTRAINT IF EXISTS "branch_settings_opening_hours_is_array", DROP COLUMN IF EXISTS "opening_hours";
ALTER TABLE "menu_categories" DROP CONSTRAINT IF EXISTS "menu_categories_availability_is_object", DROP COLUMN IF EXISTS "availability";
ALTER TABLE "bill_splits" DROP COLUMN IF EXISTS "created_by_source", DROP COLUMN IF EXISTS "idempotency_key";
ALTER TABLE "printers" DROP COLUMN IF EXISTS "print_receipts";
ALTER TABLE "staff_device_tokens" DROP COLUMN IF EXISTS "locale";
ALTER TABLE "payment_attempts" DROP COLUMN IF EXISTS "idempotency_key";
```

Los seis valores agregados a `TranslationEntityType` y `PrintJobKind` no se pueden quitar fácilmente de un enum de PostgreSQL y son inertes sin el código nuevo (no hay filas que los usen). Para que Prisma considere la migración como no aplicada tras una reversa manual: `prisma migrate resolve --rolled-back 20261205000000_round5_features`. Si se revierte solo el backend, las filas `PENDING` de `email_outbox` quedan sin procesar; los enlaces del payload se invalidan con `UPDATE email_outbox SET status = 'FAILED', payload = '{}' WHERE status = 'PENDING'`.

## D17 provisional

La columna `payment_attempts.idempotency_key` y su único `(idempotency_key, bill_id)` salen del borrador de D17. Si la especificación final cambia el nombre, el alcance del único o descarta la función, esas dos sentencias (las últimas del archivo) y las líneas `idempotencyKey` y `@@unique([idempotencyKey, billId])` de `PaymentAttempt` en `schema.prisma` deben ajustarse o retirarse **antes de aplicar**; una vez aplicada, cualquier cambio sería una migración nueva.
