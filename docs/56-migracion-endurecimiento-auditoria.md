# Migración de endurecimiento de la auditoría (20261203120000_audit_hardening)

Una sola migración aditiva e idempotente que reúne todo el esquema que pidieron las correcciones de la auditoría. **No se aplica sola**: la revisa y la aplica el dueño. Estado: **aplicada a la base QA el 2026-12-03 (20:07 UTC)** con `prisma migrate deploy` y el visto bueno del dueño; la limpieza opcional de datos **no** se aplicó por decisión del dueño. Archivos:

- `prisma/migrations/20261203120000_audit_hardening/migration.sql`: el DDL y la preparación mínima de datos que exigen los índices únicos.
- `prisma/optional-data-fixes/20261203_audit_hygiene.sql`: limpieza de datos históricos **opcional**, fuera de la migración, sentencias independientes e idempotentes.
- `prisma/schema.prisma`: refleja todo lo que Prisma sabe expresar; los índices parciales y de expresión quedan solo en la base (como los anteriores) y `npm run db:drift` los vigila.

## Cómo aplicarla

1. Snapshot o rama de Supabase del proyecto QA.
2. Correr las consultas de precondición de la sección siguiente. Las dos que importan (índices únicos) deben dar lo indicado.
3. `npx prisma migrate deploy` contra `DIRECT_URL` (el rol propietario de las tablas, el mismo que corrió las migraciones anteriores; necesita ser dueño de `_prisma_migrations` para activar RLS).
4. Recién después, desplegar el backend nuevo. El cliente Prisma regenerado selecciona `tip_default_percent`, `tip_presets`, `dietary_tags` e `idempotency_key` en cada lectura de `branch_settings`, `menu_items` y `orders`: contra una base sin la migración esas lecturas fallan con "column does not exist". El backend viejo no se rompe con la migración aplicada (todo es aditivo).
5. `npm run db:drift` debe terminar con "Sin drift".
6. Opcional: la limpieza de datos (ver más abajo), después de revisar cada `SELECT count(*)`.

La migración corre en una transacción implícita: si algo falla (por ejemplo un duplicado nuevo que impide un índice único) se revierte completa y no queda nada a medias.

## Qué hace cada bloque

| Bloque | Hallazgo | Detalle |
| --- | --- | --- |
| RLS en `card_terminals`, `terminal_charges` y `_prisma_migrations` | C016 | `ENABLE ROW LEVEL SECURITY` sin políticas (el backend usa el rol propietario, que la ignora; `anon` y `authenticated` quedan sin acceso por PostgREST). `_prisma_migrations` va dentro de un bloque `DO` que solo actúa si la tabla existe. |
| `branch_settings.tip_default_percent smallint NOT NULL DEFAULT 0` y `tip_presets smallint[] NOT NULL DEFAULT '{0,5,10}'` | C178 | `BranchTipConfigService` ya los lee con SQL crudo y detecta su existencia; con las columnas presentes la sugerencia de propina por sucursal queda activa. |
| `branch_settings.require_open_cash_session` DEFAULT true | C091 | Solo cambia el default; las filas existentes conservan su valor. Coincide con el código que ya crea sucursales nuevas con la caja obligatoria. |
| `menu_items.dietary_tags text[] NOT NULL DEFAULT '{}'` | C313 | La UI ya envía y lee `dietaryTags`. El DTO, el mapper, la carta pública QR y el duplicado de cartas se entregaron en la ronda 2 (doc 10). |
| `orders.idempotency_key text` + índice único `(branch_id, idempotency_key)` | C065 fase 2 | Ver "Forma de la clave de órdenes". Las filas viejas y los clientes sin cabecera quedan con NULL (los NULL no chocan). |
| Una sola división activa por cuenta | C144 | Primero cancela, por cuenta, todas las divisiones OPEN/PARTIALLY_PAID salvo la más reciente (`created_at DESC, id DESC`) y sus participantes pagables (PENDING, PARTIALLY_PAID, FAILED), igual que `cancelUnpaidSplitShares`; los participantes PAID y los pagos no se tocan. Luego `bill_splits_one_active_per_bill_idx` (único parcial). |
| `bill_split_participants.participant_token` único | C144 | Índice único `bill_split_participants_participant_token_key`; convierte las tres búsquedas públicas por token en `findUnique`. |
| Una carta publicada por sucursal | C120 | `menus_one_published_per_branch` (único parcial `WHERE status = 'PUBLISHED'`). `PublishMenuService` ya archiva la anterior antes de publicar dentro de la misma transacción. |
| Zonas sin duplicados por nombre | C194 | `table_zones_branch_lower_name_key` sobre `(branch_id, lower(btrim(name)))`. No se crea el índice equivalente de `tables` porque existen dos mesas `m01` duplicadas en QA. |
| Traducciones únicas | C136 | Borra los duplicados conservando el registro más nuevo por `(entity_type, entity_id, locale, field_name)` (`updated_at`, luego `id`), crea `translations_entity_type_entity_id_locale_field_name_key` y elimina el índice no único anterior, que queda redundante (es el mismo cambio de `@@index` a `@@unique` en el esquema). |
| Índices de rendimiento | C147, C155, C183, C321, C176, docs/31 4.7 | Ver la lista siguiente. Todos con `IF NOT EXISTS`; las tablas tienen menos de mil filas, así que un `CREATE INDEX` normal dentro de la transacción es suficiente. |

Índices de rendimiento (nombres por defecto de Prisma salvo los parciales):

- Lecturas calientes: `orders (branch_id, created_at, status)`, `payments (bill_id, status, paid_at)`, `payment_attempts (bill_id, created_at)`, `payment_attempts (created_at)`, `payment_webhook_events (created_at)`, `tax_documents (branch_id, created_at DESC, id DESC)`.
- Parciales (solo en la base): `payments_unpaid_created_at_idx` sobre `payments (created_at) WHERE paid_at IS NULL` (la rama sin `paid_at` del reporte de pagos) y `orders_unpaid_qr_updated_at_idx` sobre `orders (updated_at) WHERE status IN ('AWAITING_PAYMENT','PAYMENT_FAILED')` (el barrido de órdenes QR sin pagar).
- Las 28 claves foráneas sin índice que reporta el advisor de Supabase: `bill_discounts` (applied_by, approved_by, voided_by, restaurant_id), `bills.resolved_by_staff_user_id`, `cash_movements.staff_user_id`, `cash_sessions` (closed_by, restaurant_id), `menu_categories.parent_id`, `order_item_modifiers.modifier_option_id`, `order_items.menu_item_id`, `orders.created_by_staff_user_id`, `payment_attempts.restaurant_payment_account_id`, `payment_oauth_states` (created_by, restaurant_id), `print_jobs.reprint_of_id`, `refunds` (approved_by, requested_by, restaurant_id), `staff_user_zones.zone_id`, `station_ticket_items.order_item_id`, `station_tickets.preparation_station_id`, `table_sessions` (assigned_staff, opened_by, closed_by), `tables.zone_id`, `tax_documents.reference_document_id` y `tax_documents.branch_id` (cubierta por el índice compuesto de arriba).

## Forma de la clave de órdenes: `(branch_id, idempotency_key)`

La especificación de C030 proponía `(table_session_id, idempotency_key)` y la de C065 `(branch_id, idempotency_key)`. Se eligió la de sucursal:

- El cliente genera un UUID por intento, así que no hay choques reales entre sesiones; el alcance solo decide dónde se busca la repetición.
- En la creación por QR la sesión se resuelve (y puede abrirse) después de leer la mesa. Con alcance de sucursal la repetición se detecta con un solo `findUnique({ branchId_idempotencyKey })` antes de abrir nada, también si la sesión se cerró entre el intento original y el reintento. Con alcance de sesión, un reintento tras el cierre abriría una sesión nueva y duplicaría la orden.
- Es el mismo patrón de `terminal_charges (branch_id, idempotency_key)` y el servicio de la ronda 2 compara la sesión de mesa (la mesa en el flujo QR) y el contenido del pedido para responder 409 `IDEMPOTENCY_KEY_REUSED` si la clave se reutiliza con otro pedido (doc 11).

`payment_attempts.idempotency_key` **no** se agrega: el código fusionado guarda la clave del cobro en `payments.provider_reference` (`manual-idem-<billId>-<key>`, ya único por `(provider, provider_reference)`), no en `payment_attempts`.

## Precondiciones medidas en QA (2026-12-03, solo lectura)

| Verificación | Resultado | Efecto |
| --- | --- | --- |
| Cuentas con más de una división OPEN/PARTIALLY_PAID | 2 (`a4ee257d…` con ambas divisiones parcialmente pagadas, `da3d5274…` con ambas abiertas; restos de scripts de carrera de la auditoría) | La preparación cancela la división más antigua de cada una y sus participantes pendientes; los pagos de `a4ee257d…` (6012,50 y 9100) quedan intactos. |
| `participant_token` repetidos | 0 de 44 filas | El índice único se crea sin preparación. |
| Sucursales con más de una carta PUBLISHED | 0 | Se crea el índice sin preparación. No se agregó un archivado automático: si apareciera un duplicado antes de aplicar, la migración falla y revierte en vez de archivar en silencio una carta que ven los comensales. |
| Zonas duplicadas por `lower(btrim(name))` | 0 de 5 | Sin preparación. |
| Traducciones duplicadas | 7 grupos de 2 filas (17 en total); todas restos `AUD-x5` de pruebas | El `DELETE` borra 7 filas y conserva la más nueva de cada grupo. |
| Columnas `tip_default_percent`, `tip_presets`, `dietary_tags`, `orders.idempotency_key` | No existen | Se crean. |
| `_prisma_migrations` | Las 6 migraciones anteriores aplicadas y terminadas | La nueva queda pendiente. |
| Estructura física de QA frente a las migraciones del repositorio | Idéntica (hash por sección de columnas, índices, restricciones, enums y RLS, excluida `_prisma_migrations`) | El resultado de aplicar sobre PGlite es el mismo que sobre QA. |

Consultas para repetir las precondiciones:

```sql
SELECT bill_id, count(*) FROM bill_splits WHERE status IN ('OPEN','PARTIALLY_PAID') GROUP BY 1 HAVING count(*) > 1;
SELECT participant_token FROM bill_split_participants GROUP BY 1 HAVING count(*) > 1;
SELECT branch_id FROM menus WHERE status = 'PUBLISHED' GROUP BY 1 HAVING count(*) > 1;
SELECT branch_id, lower(btrim(name)) FROM table_zones GROUP BY 1, 2 HAVING count(*) > 1;
SELECT entity_type, entity_id, locale, field_name, count(*) FROM translations GROUP BY 1, 2, 3, 4 HAVING count(*) > 1;
```

## Excluido a propósito

- Valores `PRECUENTA` y `RECEIPT` de `PrintJobKind`: ningún código los usa todavía; `ALTER TYPE ... ADD VALUE` además no debe ir mezclado con otras sentencias.
- `CHECK` sobre `payments.method` (C146): el backend viejo desplegado en la QA compartida todavía inserta métodos NULL y la restricción rompería esos cobros. El respaldo de los NULL existentes está en la limpieza opcional.
- Índice único de `tables (branch_id, lower(btrim(code)))` (C194): hay dos mesas `m01` duplicadas.
- `staff_users.auth_valid_after` (C009) y la tabla `auth_sessions` (C078): la revocación de sesiones usa `sessionsValidAfter` del proveedor de autenticación y no hay código que lea esas columnas.
- Índice parcial de `station_tickets` (docs/31 4.7): era opcional y la consulta de cocina fusionada ya no tiene ese filtro.
- Todo el DML de limpieza de datos (va aparte).

## Limpieza de datos opcional

`prisma/optional-data-fixes/20261203_audit_hygiene.sql`. Cada sentencia es independiente e idempotente. Orden recomendado (el del archivo; la que abandona cuentas va antes de la que cancela divisiones para que esta alcance también a esas cuentas). Filas que tocaría hoy en QA:

| Sentencia | Filas |
| --- | --- |
| Cerrar intentos manuales PENDING huérfanos de más de 15 minutos (C348, bloquean descuentos por `DISCOUNT_PAYMENT_IN_PROGRESS`) | 39 |
| Sesiones ABANDONED con `close_reason = 'auto-expired'` y cuenta PAID pasan a CLOSED (C191) | 68 |
| Cuentas OPEN/PARTIALLY_PAID de sesiones ABANDONED pasan a ABANDONED (C190; 2 de las 4 tienen pagos que se conservan) | 4 |
| Cancelar divisiones activas de cuentas PAID/ABANDONED y sus participantes pagables (C144) | 9 divisiones y 16 participantes ejecutada sola; 11 y 20 después de la sentencia anterior |
| Cancelar órdenes QR sin pagar de sesiones CLOSED/ABANDONED (C029) | 0 |
| `payments.method` NULL con estado PAID pasa a OTHER (C146) | 34 |
| Cuentas PAID con total 0, sin descuento, sin pagos y sin órdenes vivas pasan a VOID (C349) | 47 |
| `branch_settings.qr_payment_mode` distinto de `prepaid_order` pasa a `prepaid_order` (C189) | 1 |
| Reembolsos SUCCEEDED con nota de crédito PENDING sin documento pasan a NOT_REQUIRED (C200) | 54 |

Las sentencias que cambian el estado de `bills`, `table_sessions`, `orders`, `bill_splits` y `refunds` actualizan `updated_at`; el respaldo de `payments.method` no toca `updated_at` para no alterar el rastro de filas financieras históricas. Las cifras cambian si la QA recibe datos nuevos: repetir el `SELECT count(*)` equivalente antes de aplicar.

## Verificación posterior

```sql
SELECT relname, relrowsecurity FROM pg_class WHERE relname IN ('card_terminals', 'terminal_charges', '_prisma_migrations');
SELECT column_name, is_nullable, column_default FROM information_schema.columns WHERE (table_name, column_name) IN (('branch_settings', 'tip_default_percent'), ('branch_settings', 'tip_presets'), ('branch_settings', 'require_open_cash_session'), ('menu_items', 'dietary_tags'), ('orders', 'idempotency_key'));
SELECT indexname FROM pg_indexes WHERE schemaname = 'public' AND indexname IN ('bill_splits_one_active_per_bill_idx', 'bill_split_participants_participant_token_key', 'menus_one_published_per_branch', 'table_zones_branch_lower_name_key', 'translations_entity_type_entity_id_locale_field_name_key', 'orders_branch_id_idempotency_key_key', 'payments_unpaid_created_at_idx', 'orders_unpaid_qr_updated_at_idx');
SELECT count(*) FROM translations;
```

Después: `npm run db:drift` ("Sin drift", ahora con 16 invariantes SQL), el advisor de rendimiento de Supabase (las 28 claves foráneas sin índice deben desaparecer) y el de seguridad (los tres errores `rls_disabled_in_public` deben desaparecer; los avisos `rls_enabled_no_policy` de nivel INFO son esperados).

## Validación hecha antes de entregar

- Todas las migraciones del repositorio más esta, aplicadas en orden sobre PGlite en memoria, dos veces: el esquema resultante es idéntico en la segunda pasada. Con datos duplicados sembrados (divisiones, traducciones con empate de `updated_at`) la preparación deja una división activa por cuenta, conserva los participantes PAID y la traducción más nueva, y los índices únicos rechazan después un duplicado.
- `prisma migrate diff` del esquema anterior al nuevo propone exactamente los mismos objetos que la migración, más los cinco índices que solo existen en la base.
- `prisma migrate diff` desde la base PGlite migrada hacia `schema.prisma` no propone nada nuevo. Contra la base real no se puede correr porque Prisma responde `P4002` por las claves foráneas a `auth.users` (ver docs/02); por eso se comparó la estructura física de QA con la de PGlite (idéntica) y se usó `npm run db:drift`, que antes de aplicar reporta exactamente las 4 columnas y los 5 índices que crea esta migración.
- Deriva que existía antes y que **no** corrige esta migración: `platform_fee_statements.updated_at`, `restaurant_tax_provider_accounts.updated_at` y `tax_documents.updated_at` tienen `DEFAULT CURRENT_TIMESTAMP` en la base y no en el esquema. Es inofensivo (Prisma siempre envía el valor) y `prisma migrate diff` lo propone con o sin esta migración.

## Reversa

El DDL se revierte con las sentencias siguientes (el código nuevo y el cliente Prisma regenerado deben retirarse antes, porque seleccionan las columnas nuevas). La preparación de datos no es reversible: las divisiones canceladas y las traducciones borradas no se recuperan sin el snapshot.

```sql
DROP INDEX IF EXISTS "orders_branch_id_idempotency_key_key", "bill_splits_one_active_per_bill_idx", "bill_split_participants_participant_token_key", "menus_one_published_per_branch", "table_zones_branch_lower_name_key", "translations_entity_type_entity_id_locale_field_name_key";
CREATE INDEX IF NOT EXISTS "translations_entity_type_entity_id_locale_field_name_idx" ON "translations" ("entity_type", "entity_id", "locale", "field_name");
ALTER TABLE "orders" DROP COLUMN IF EXISTS "idempotency_key";
ALTER TABLE "menu_items" DROP COLUMN IF EXISTS "dietary_tags";
ALTER TABLE "branch_settings" DROP COLUMN IF EXISTS "tip_default_percent", DROP COLUMN IF EXISTS "tip_presets";
ALTER TABLE "branch_settings" ALTER COLUMN "require_open_cash_session" SET DEFAULT false;
ALTER TABLE "card_terminals" DISABLE ROW LEVEL SECURITY;
ALTER TABLE "terminal_charges" DISABLE ROW LEVEL SECURITY;
```

Los índices de rendimiento no necesitan reversa (solo cuestan escritura); si se quisiera, basta `DROP INDEX IF EXISTS` con los nombres de la lista. Quitar la RLS no se recomienda. Para que Prisma considere la migración como no aplicada tras una reversa manual: `prisma migrate resolve --rolled-back 20261203120000_audit_hardening`.

## Entregado en la ronda 2 y pendiente

Entregado: la lógica de idempotencia de órdenes (header `Idempotency-Key` en `POST /orders` y `POST /qr/tables/:qrToken/orders`, doc 11; la repetición se busca con `findFirst` sobre `(branchId, idempotencyKey)`, el par del índice único) y el manejo de `dietaryTags` en los DTOs, la carta de staff, la carta pública QR y el duplicado de cartas (doc 10).

Sigue pendiente: el uso de `translations` con `upsert` nativo (hoy ningún servicio llama a `translation.upsert`) y el índice redundante `payments (bill_id, status)`, que queda cubierto por el nuevo `(bill_id, status, paid_at)` y puede retirarse en una limpieza posterior.
