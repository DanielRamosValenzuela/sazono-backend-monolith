# Backend Architecture

## Recomendacion principal

No te recomiendo empezar con hexagonal pura en todo el proyecto.

Te recomiendo algo mas pragmatica y sostenible para este caso:

- monolito modular
- orientado a dominio
- con ideas de hexagonal en los bordes importantes

En otras palabras:

- **modular monolith first**
- **ports and adapters where it matters**

## Por que no hexagonal pura desde el dia uno

Porque hoy el proyecto esta recien partiendo y una hexagonal estricta puede meterte:

- demasiadas interfaces vacias
- mucho boilerplate
- capas ceremoniales
- lentitud para iterar

Para Sazono, el verdadero valor temprano no esta en tener 40 adapters perfectos. Esta en fijar bien:

- estados
- permisos
- invariantes
- transiciones

## Donde si aplicaria pensamiento hexagonal

Si lo aplicaria en fronteras que probablemente cambien:

- pagos
- almacenamiento de media
- autenticacion externa
- notificaciones
- observabilidad y trazas

Ahi si conviene usar puertos y adapters.

## Estructura sugerida

```text
src/
  modules/
    restaurants/
    branches/
    staff/
    menus/
    floor/
    orders/
    kitchen/
    billing/
    payments/
  common/
    auth/
    db/
    events/
    errors/
    types/
```

Dentro de cada modulo:

```text
module-name/
  application/
  domain/
  infrastructure/
  presentation/
```

## Significado de cada capa

### `domain`

- entidades de dominio
- value objects
- reglas invariantes
- enums de estado

### `application`

- casos de uso
- orquestacion
- comandos
- permisos de alto nivel

### `infrastructure`

- persistencia
- integracion con Supabase/Postgres
- gateways externos
- provider de auth actual
- exportacion de trazas

### `presentation`

- controllers
- dtos
- mappers request/response
- versionado de contratos HTTP

## Recomendacion concreta para NestJS

Nest funciona muy bien si cada modulo de negocio expone:

- controller
- service de caso de uso
- repository abstraction donde tenga sentido

Pero no todo necesita interface desde el principio. Mi consejo:

- interfaces en pagos y servicios externos
- menos ceremonia en repos internos mientras el dominio aun se estabiliza

## Decision aplicada en este repo

Hoy la arquitectura activa del backend sigue ese criterio pragmatica:

- Prisma maneja persistencia del dominio en Postgres
- Supabase Auth queda aislado detras de un puerto `AUTH_PROVIDER`
- los modulos de negocio no dependen directamente del SDK de Supabase
- OpenTelemetry queda como capa de observabilidad desacoplada del dominio
- los endpoints HTTP salen versionados por URI como `/api/v1/...`

Esto deja abierta una futura migracion de auth sin reescribir casos de uso ni contratos del dominio.

## Control de drift del esquema

`prisma db pull` y `prisma migrate diff` no sirven contra la base real: `staff_users` y `platform_admins` tienen llaves foraneas a `auth.users` (P4002), por eso las migraciones se escriben a mano. Para detectar divergencias entre `prisma/schema.prisma` y la base existe `npm run db:drift` (`scripts/check-schema-drift.mjs`), de solo lectura (`BEGIN READ ONLY`, solo SELECT sobre `information_schema`, `pg_enum`, `pg_indexes`). Usa `DIRECT_URL` o `DATABASE_URL`, termina con codigo 1 si hay diferencias y deberia correrse despues de cada `prisma migrate deploy` (y en CI cuando exista).

Verifica: tablas, nombres de columna y nulabilidad (las columnas lista `String[]` quedan nulables en Postgres, se omiten), valores de cada enum y los 11 indices parciales o de expresion que viven solo en SQL y que `schema.prisma` no puede representar:

| Indice | Tabla | Migracion |
| --- | --- | --- |
| `bill_discounts_one_active_per_bill_idx` | `bill_discounts` | `20261126130000_baseline` |
| `bill_discounts_one_active_per_item_idx` | `bill_discounts` | `20261126130000_baseline` |
| `cash_sessions_one_open_per_cashier_idx` | `cash_sessions` | `20261126130000_baseline` |
| `cash_sessions_one_open_per_register_idx` (usa `lower(register_label)`) | `cash_sessions` | `20261126130000_baseline` |
| `table_sessions_counter_branch_status_idx` | `table_sessions` | `20261126130000_baseline` |
| `table_sessions_one_active_counter_ticket` | `table_sessions` | `20261126130000_baseline` |
| `table_sessions_one_active_per_table` | `table_sessions` | `20261126130000_baseline` |
| `tables_one_virtual_per_branch` | `tables` | `20261126130000_baseline` |
| `tax_documents_one_active_boleta_per_bill` | `tax_documents` | `20261127120000_tax_provider_integration` |
| `terminal_charges_one_active_per_bill` | `terminal_charges` | `20261130120000_card_terminals` |
| `terminal_charges_one_active_per_terminal` | `terminal_charges` | `20261130120000_card_terminals` |

Si una migracion toca una de estas tablas hay que revisar a mano que el indice siga igual: Prisma no lo regenera. Al agregar un indice parcial nuevo, sumarlo a `RAW_SQL_INVARIANTS` en el script. Tipos de columna y llaves foraneas no se comparan (el DMMF de ejecucion de Prisma 7 no los expone).

## Reglas de diseno

1. No poner toda la logica en services gigantes de Nest.
2. No dejar las reglas de negocio solo en controllers o DTOs.
3. No acoplar pagos, ordenes y billings en un solo modulo monstruo.
4. Cada modulo debe conocer bien su responsabilidad.
5. Las transiciones de estado deben vivir en application/domain, no repartidas al azar.

## Migraciones de base de datos

Toda migracion que cree una tabla en el esquema public debe incluir `ALTER TABLE "<tabla>" ENABLE ROW LEVEL SECURITY;` sin politicas: el backend se conecta con el rol propietario (que ignora RLS) y el rol anon de Supabase queda sin acceso por PostgREST. Las migraciones de card_terminals y terminal_charges lo omitieron y se corrigen en la migracion `20261203120000_audit_hardening` (docs/56), pendiente de aprobacion del dueño.

## Recomendacion arquitectonica final

Si me preguntas de forma directa:

- **Backend**: modular monolith con estilo domain-driven y hexagonal selectiva

No haria microservicios ahora.
No haria hexagonal purista ahora.
No haria solo controllers + services + repositories anemicos tampoco.
