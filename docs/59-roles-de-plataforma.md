# 59 Roles de plataforma (OWNER y SUPPORT)

Hasta la ronda 6 todo `platform_admin` activo podía hacerlo todo. Desde la ronda 7 cada administrador de plataforma tiene un rol:

- **OWNER**: el dueño de Sazono. Puede todo lo que podía antes.
- **SUPPORT**: mesa de ayuda de solo lectura, pensada para atender al cliente. Ve restaurantes (con los correos del equipo, el RUT, la comisión y un diagnóstico de acceso por persona), leads, ajustes y estado del sistema, y puede abrir «Ver como». No cambia restaurantes, no cambia el estado de los leads, no cambia ajustes y no entra a facturación ni a los estados de cuenta.

Los datos de dinero y de contacto que SUPPORT ve (ventas dentro de «Ver como», comisión, correos del equipo, RUT) **se mantienen visibles por decisión del dueño (2026-12-09)**: el propósito del rol es apoyar al cliente. Esa decisión no es un permiso de escritura: **no hay ninguna escritura de SUPPORT aprobada**, fuera de abrir y cerrar sus propias vistas «Ver como» (doc 60).

Estado: **código y migración listos; la migración `20261209120000_platform_admin_role` quedó aplicada en QA al cerrar la ronda 7** (según el resumen del dueño, doc raíz 17 sección 8; aplicarla en producción pide el OK del dueño). La ampliación de lecturas para soporte descrita más abajo **no agrega ninguna migración ni cambia el esquema de Prisma**.

## Decisiones

1. **Es un rol dentro de `platform_admin`, no un `profileType` nuevo.** `LoginProfileType` sigue siendo `platform_admin` o `staff`; el rol vive en `platform_admins.role`.
2. **El default es OWNER.** Todas las filas existentes pasan a OWNER al migrar, así que nadie pierde acceso. SUPPORT se asigna a mano.
3. **La base manda, no el token.** El access token puede vivir hasta 8 h, así que el claim `platformRole` es solo informativo (la interfaz lo usa para mostrar u ocultar botones). Cada ruta restringida a OWNER vuelve a leer `platform_admins` (estado `ACTIVE` y rol `OWNER`); un token con `platformRole: OWNER` de alguien ya degradado o desactivado recibe 403.
4. **Los estados de cuenta son solo OWNER, también las lecturas.** Son información comercial y financiera (montos por sucursal, por día y por medio de pago, notas, bruto, propinas, descuentos). SUPPORT no los ve. La excepción es un resumen angosto y de solo lectura de la comisión de un restaurante (`GET /restaurants/:restaurantId/fee-summary`, ver más abajo), que el dueño aprobó para SUPPORT con la decisión 7: la ruta es nueva y no mueve la guarda de `PlatformStatementsController`, que sigue entera detrás de `@RequirePlatformOwner()`.
5. **El cambio de estado de un lead (`PATCH /leads/:leadId`) es solo OWNER.** SUPPORT ve los leads y su resumen, pero no los modifica (decisión del dueño, 2026-12-09; antes estaba abierto). Reenviar un enlace de recuperación o levantar un bloqueo de ingreso desde soporte se rechazó: el enlace ya lo pide el propio usuario en la ruta pública de olvido de contraseña, y levantar el bloqueo invita a la ingeniería social por teléfono.
6. **Los tokens anteriores a la función siguen sirviendo.** Un token sin `platformRole` lee igual que antes; en las rutas OWNER no importa el claim porque se mira la base. Al renovar (`/auth/refresh`) o iniciar sesión, el token nuevo ya trae el rol actual de la base.
7. **SUPPORT sigue viendo dinero y contacto (decisión del dueño, 2026-12-09).** Correos del equipo, RUT, comisión, ventas y cuentas dentro de «Ver como» no se ocultan: sirven para atender al cliente. La contrapartida es la rendición de cuentas: «Ver como» queda auditado en `audit_logs` y cada lectura del detalle de un restaurante deja una línea de log (ver «Rastro de las lecturas»).
8. **Ninguna escritura nueva para SUPPORT.** Un contrato lo garantiza: `controller-contracts.spec.ts` compara con `toEqual` la lista exacta de rutas `platform_admin` sin `PlatformOwnerGuard` (`SUPPORT_CAN_USE`) y exige que las no-`GET` sean exactamente `SUPPORT_WRITES` (abrir y terminar su propia sesión «Ver como»). Una ruta nueva de plataforma sin `@RequirePlatformOwner()` hace fallar el test hasta que alguien la agregue a esa lista a propósito.

## Modelo y migración

- `enum PlatformRole { OWNER SUPPORT }` y `PlatformAdmin.role PlatformRole @default(OWNER) @map("role")` en `prisma/schema.prisma`.
- `prisma/migrations/20261209120000_platform_admin_role/migration.sql`, escrita a mano e idempotente:

```sql
DO $$ BEGIN
  CREATE TYPE "PlatformRole" AS ENUM ('OWNER', 'SUPPORT');
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

ALTER TABLE "platform_admins" ADD COLUMN IF NOT EXISTS "role" "PlatformRole" NOT NULL DEFAULT 'OWNER';
```

- Verificación hecha en PGlite en memoria, con un `auth.users` mínimo (la tabla tiene FK a esa tabla de Supabase): la fila existente quedó OWNER, una segunda aplicación y una tercera dentro de `BEGIN/COMMIT` no cambian nada, una fila nueva sin rol queda OWNER, SUPPORT se acepta, un valor fuera del enum se rechaza y la columna es `NOT NULL` con default `OWNER`. No se aplicó a ninguna base real.
- Revertir (solo después de volver al código anterior): `ALTER TABLE platform_admins DROP COLUMN role; DROP TYPE "PlatformRole";`.

### Orden de despliegue

**Aplicar la migración antes de desplegar este código.** El cliente de Prisma ahora incluye `role` en cada lectura de `platform_admins` (`findMany` del login y de `/auth/me`, `findFirst` de las guardas); sin la columna, el login de administradores de plataforma falla con error de base de datos. En el orden inverso (migración primero) no pasa nada: la columna nueva tiene default y el código viejo no la lee.

Aplicarla en QA exige el OK del dueño (`prisma migrate deploy`, previa copia o rama de Supabase).

## Token y `/auth/me`

- `JwtPayload.platformRole?: 'OWNER' | 'SUPPORT'`. Lo ponen `login`, `refresh` y `changePassword` solo en perfiles de plataforma (los de staff no lo llevan). `refresh` y `changePassword` toman el rol de la base (`getCurrentUser`), no del token presentado, así que un cambio de rol se propaga al renovar.
- `GET /auth/me` y la respuesta de login, refresh y cambio de contraseña incluyen `user.platformRole` en perfiles de plataforma (`AuthenticatedProfileDto.platformRole`, opcional; ausente en staff).
- El PIN login es solo de staff y no cambia.

## Autorización

- `RequirePlatformOwner()` (`modules/auth/decorators/require-platform-owner.decorator.ts`) agrega `PlatformOwnerGuard` a la ruta o a la clase.
- `PlatformOwnerGuard` (`modules/auth/guards/platform-owner.guard.ts`) pregunta a `PlatformAccessService.isActiveOwner(user)` y, si no es propietario activo, lanza 403:

```json
{ "statusCode": 403, "error": "Forbidden", "code": "PLATFORM_OWNER_REQUIRED",
  "message": "Esta acción solo la puede hacer un administrador de plataforma con rol propietario." }
```

- `PlatformAccessService` (`common/platform-access/`, módulo `@Global`, registrado en `AppModule` junto a `BranchAccessModule`): busca `platformAdmin.findFirst({ id: profileId, authUserId: sub })` y exige `status = ACTIVE` y `role = OWNER`. Caché de 20 s por administrador sobre `CACHE_STORE` (mismo patrón y TTL que el acceso de staff; incluye los "no" y deduplica consultas simultáneas). La caché es por proceso: tras cambiar un rol por SQL, cada instancia lo nota en hasta 20 s. `invalidate(profileId)` la limpia para quien cambie roles desde código (los endpoints de gestión de administradores deben llamarlo).
- Al ser global, la guarda se resuelve en cualquier módulo sin agregarla a sus `providers`. El mismo servicio se usa para una decisión que no es 403 sino de campos: `GET /restaurants/platform-metrics` lo llama para omitir la comisión propia de Sazono a quien no es propietario activo.
- **Orden de las guardas:** `JwtAuthGuard`, `ProfileTypeGuard` y después `PlatformOwnerGuard`. Los decoradores se aplican de abajo hacia arriba, así que `@RequirePlatformOwner()` va **arriba** de `@UseGuards(JwtAuthGuard, ProfileTypeGuard)`. `common/http/controller-contracts.spec.ts` falla si alguien lo pone en otro orden, lo repite o lo usa en una ruta que no es de `platform_admin`.
- `PlatformSettingsService.assertActiveAdmin` (defensa en profundidad dentro de la transacción de escritura de ajustes, sin caché) ahora también exige `OWNER`: un administrador inactivo o inexistente sigue dando 403 `PLATFORM_ADMIN_INACTIVE`, y uno activo que no es OWNER da 403 `PLATFORM_OWNER_REQUIRED`.

## Matriz por endpoint (todas exigen `platform_admin`)

| Endpoint | OWNER | SUPPORT |
|---|---|---|
| `GET /restaurants` | sí | sí (búsqueda ampliada, ver «Lecturas de soporte») |
| `GET /restaurants/platform-metrics` | sí, completo | sí, sin `lastClosedMonthFee` ni `pendingStatementsCount` (la comisión propia de Sazono) |
| `GET /restaurants/:restaurantId` | sí | sí (incluye correos del equipo, RUT, comisión y el diagnóstico de acceso por persona) |
| `GET /restaurants/:restaurantId/attention`, `GET .../activity`, `GET .../fee-summary` | sí | sí |
| `PATCH /restaurants/:restaurantId` | sí | no (403 `PLATFORM_OWNER_REQUIRED`) |
| `POST /restaurants/bootstrap` | sí | no (403 `PLATFORM_OWNER_REQUIRED`) |
| `POST /restaurants/:restaurantId/staff/:staffUserId/password-reset` (doc 63) | sí | no (403 `PLATFORM_OWNER_REQUIRED`) |
| `GET /leads`, `GET /leads/summary` | sí | sí |
| `PATCH /leads/:leadId` (cambiar estado) | sí | no (403 `PLATFORM_OWNER_REQUIRED`) |
| `GET /platform/settings`, `GET /platform/settings/history` | sí | sí (solo lectura) |
| `PATCH /platform/settings` | sí | no (403 `PLATFORM_OWNER_REQUIRED`) |
| `GET /platform/system-status` | sí | sí |
| `POST /platform/support-sessions`, `POST .../:sessionId/end` | sí | sí (únicas escrituras de SUPPORT; la de terminar, solo sobre sus propias sesiones) |
| `GET /platform/support-sessions/mine` | sí | sí (siempre las propias) |
| `GET /platform/support-sessions` (historial de todos) | sí | no (403 `PLATFORM_OWNER_REQUIRED`) |
| `GET /platform/statements`, `.../export`, `.../:restaurantId` | sí | no (403 `PLATFORM_OWNER_REQUIRED`) |
| `POST /platform/statements/:period/finalize`, `POST .../:restaurantId/:period/reissue`, `PATCH .../:restaurantId/:period` | sí | no (403 `PLATFORM_OWNER_REQUIRED`) |
| `GET /platform/admins`, `POST /platform/admins`, `PATCH /platform/admins/:adminId` (doc 61) | sí | no (403 `PLATFORM_OWNER_REQUIRED`) |

Sin cambios: `GET /restaurants/search`, `GET /restaurants/by-slug/:slug` y `POST /leads` son públicos; las rutas de staff siguen cerradas a cualquier `platform_admin` (`ProfileTypeGuard`).

## Lecturas de soporte (contrato)

Todas estas rutas exigen `platform_admin` (OWNER o SUPPORT activo), son `GET`, no escriben en la base y no necesitan migración. Un restaurante inexistente responde 404 `RESTAURANT_NOT_FOUND` («El restaurante no existe.») y un `:restaurantId` que no es uuid, 400.

### Búsqueda: `GET /api/v1/restaurants?q=&status=&limit=&offset=`

Sin parámetros devuelve un arreglo de hasta 200; con `q`, `status`, `limit` u `offset`, `{ items, total, limit, offset }`. `q` se recorta y admite hasta 80 caracteres. Casa (sin distinguir mayúsculas, con `contains` salvo que se indique), unidas con OR:

| Clave | Cómo casa |
|---|---|
| nombre, razón social y slug | como antes |
| RUT | el texto tal como se escribió contra `taxId`, y además igualdad exacta con el RUT normalizado cuando `q` es un RUT válido en cualquier formato (`76086428-5`, `76.086.428-5`, con espacios). `Restaurant.taxId` se guarda normalizado con puntos |
| nombre de sucursal | `branches.some.name contains q` |
| teléfono de contacto | igualdad exacta con `contactPhone` cuando `q`, normalizado con la misma función que al guardar (`+56 9 1234 5678`, `9 1234-5678` y `56912345678` dan `+56912345678`), tiene forma de teléfono. Un trozo de número no casa. Ver [64](64-telefono-de-contacto-del-restaurante.md) |
| correo | **solo** si `q` tiene forma completa de correo (`algo@dominio.tld`): se resuelve la identidad exacta con `AuthProvider.findUserByEmail` y se buscan los restaurantes donde esa identidad es staff. Un trozo (`pedro@`, `@x.cl`) nunca llama al proveedor. Si la consulta falla se ignora en silencio y la búsqueda sigue con las otras claves (nunca se registra `q`) |

Aviso de costo: si el SQL de `findUserByEmail` sobre `auth.users` falla, el proveedor cae a `scanUserByEmail` (recorre todos los usuarios de Supabase por páginas). Hoy ese camino es alcanzable desde el cuadro de búsqueda de un SUPPORT con un correo completo; no se bloqueó.

`GET /api/v1/leads?q=` ahora también busca por `phone` (`contains` sobre el valor guardado, sin normalizar dígitos: `912345678` no encuentra `+56 9 1234 5678`).

### Métricas: `GET /api/v1/restaurants/platform-metrics`

El controlador pregunta a `PlatformAccessService.isActiveOwner` (la base manda, caché de 20 s) y pasa un booleano a `GetPlatformMetricsService.execute(includePlatformRevenue)`. Para SUPPORT (o un token OWNER de alguien ya degradado) `totals.lastClosedMonthFee` y `totals.pendingStatementsCount` **no vienen** (las claves están ausentes, no son `null`) y no se ejecutan las dos consultas a `platform_fee_statements`. El resto se mantiene (`lastClosedMonthPeriod`, `newLeadsCount`, ventas por mes, top de restaurantes). Los dos campos son opcionales en OpenAPI.

```json
{ "totals": { "restaurants": 7, "activeRestaurants": 6, "branches": 9, "staffUsers": 30,
  "paymentsAmount": "1040000.00", "paymentsCount": 120, "lastClosedMonthPeriod": "2026-11", "newLeadsCount": 3 } }
```

OWNER agrega `"lastClosedMonthFee": "10116.00", "pendingStatementsCount": 2`.

### Detalle: `GET /api/v1/restaurants/:restaurantId`

Mismos campos de siempre y, en cada elemento de `staff[]`, un diagnóstico de acceso:

| Campo | Tipo | Significado |
|---|---|---|
| `isRestaurantOwner` | boolean | tiene rol ADMIN activo en todas las sucursales activas (`isOwnerOfAllBranches`) |
| `hasPin` | boolean | `pinHash != null` (el hash nunca sale) |
| `pinLockedUntil`, `approvalPinLockedUntil` | ISO o null | solo si el bloqueo sigue en el futuro |
| `emailLoginLockedSeconds` | number | segundos que faltan del bloqueo de ingreso (5 fallos en 15 min); 0 si no hay o la persona no tiene correo. Sale de `LoginAttemptsService.peek(email)`, que solo lee |
| `lastActiveAt` | ISO o null | máximo `issuedAt` de `auth_refresh_tokens` del staff (cada login, login por PIN y refresh emite una fila). Las filas se purgan unas 24 h después del TTL de 30 días: **`null` significa «sin sesión en unos 31 días», no «nunca ingresó»** |
| `lastResetEmail` | `{ status, attempts, createdAt, sentAt }` o null | última fila de `email_outbox` con plantilla `PASSWORD_RESET` hacia el correo de la persona en las últimas 24 h. `status`: `PENDING`, `SENT` o `FAILED` |
| `resetRequestsLastHour` | number | solicitudes en `password_reset_tokens` de la última hora (el tope es 3 por hora por identidad, más 20 por hora global) |
| `pushDevices` | `{ platform, soundEnabled, lastSeenAt }[]` | dispositivos de notificación de la persona, el más reciente primero, máximo 10; nunca el token FCM ni el idioma |

```json
{
  "staffUserId": "7b0c...", "email": "ana@casasur.cl", "firstName": "Ana", "lastName": "Diaz", "status": "ACTIVE",
  "branchRoles": [{ "branchId": "4a8b...", "branchName": "Centro", "role": "ADMIN" }],
  "isRestaurantOwner": true, "hasPin": true,
  "pinLockedUntil": "2026-12-09T15:10:00.000Z", "approvalPinLockedUntil": null,
  "emailLoginLockedSeconds": 840, "lastActiveAt": "2026-12-08T10:00:00.000Z",
  "lastResetEmail": { "status": "FAILED", "attempts": 3, "createdAt": "2026-12-09T14:30:00.000Z", "sentAt": null },
  "resetRequestsLastHour": 1,
  "pushDevices": [{ "platform": "android", "soundEnabled": true, "lastSeenAt": "2026-12-09T14:00:00.000Z" }]
}
```

Higiene de datos (las pruebas comprueban los argumentos exactos de Prisma): `email_outbox` se lee con un solo `findMany` y `select` de `toAddress, status, attempts, createdAt, sentAt` (nunca `payload`, `lastError` ni `providerMessageId`); `password_reset_tokens` con `groupBy` y solo `_count` (no puede salir `tokenHash`); `staff_device_tokens` con `select` sin `fcmToken` ni `locale`. El e2e verifica que el cuerpo no contiene `fcmToken`, `payload`, `lastError`, `tokenHash` ni `pinHash`. No hay N+1 contra la base: restaurante, `getUsersByIds` y tres lecturas agrupadas en paralelo (más la bandeja de correo cuando hay correos), y un `peek` de caché por persona.

**Límites por proceso.** El bloqueo de ingreso (`LoginAttemptsService`), la lista de sesiones denegadas y las cachés de acceso de 20 s viven en memoria de cada instancia. Con más de una instancia de backend, `emailLoginLockedSeconds` y «sesión revocada» pueden estar atrasados o equivocados; la UI lo presenta como una foto del momento y ofrece «Actualizar».

### Estado operativo: `GET /api/v1/restaurants/:restaurantId/attention`

Sin parámetros. Reutiliza `GetBranchAttentionService.loadCached` (la misma fuente y la misma caché de 15 s por sucursal y por proceso que el panel del restaurante).

```json
{
  "branches": [
    { "branchId": "4a8bd1b7-6473-4ae9-92bd-0c476b8ca676", "name": "Centro", "items": [
      { "kind": "PRINTERS_OFFLINE", "count": 2, "samples": ["Cocina"] },
      { "kind": "PAYMENT_ACCOUNT_ERROR", "count": 1, "samples": ["Mercado Pago"] } ] },
    { "branchId": "5b9ce2c8-7584-4bf0-83ce-1d587c9db787", "name": "Costanera", "items": [] }
  ],
  "lastOrderAt": "2026-12-09T01:30:00.000Z",
  "lastPaidAt": "2026-12-08T21:15:00.000Z"
}
```

- `branches`: solo sucursales `ACTIVE`, la más antigua primero. `items[].kind`: `TAX_DOCUMENTS_FAILED`, `PRINTERS_OFFLINE`, `TERMINAL_CHARGES_UNKNOWN`, `PAYMENT_ACCOUNT_ERROR`, `STALE_TABLES` o `UNAVAILABLE_MENU_ITEMS`; solo aparecen los de `count > 0`; `samples` (máximo 3) son nombres legibles. Sin ids (salvo `branchId`), sin texto de error y sin `Printer.connection`.
- `PAYMENT_ACCOUNT_ERROR` es del restaurante y se repite en cada sucursal que lo tiene; la UI lo muestra una sola vez.
- `lastOrderAt`: último pedido que no es `DRAFT` en sucursales activas (`createdAt`), o `null`. `lastPaidAt`: último `Payment.status = PAID` (`paidAt`), o `null`. Las sucursales inactivas se ignoran.
- Costo: por sucursal, 6 consultas de atención (con caché) más 2 `findFirst`. No se midió con `EXPLAIN` sobre una base real; si la consulta de pagos (por `bill.branchId`) fuera lenta en una tabla muy grande, el seguimiento es un índice (requeriría migración).

### Historial de cambios: `GET /api/v1/restaurants/:restaurantId/activity?limit=10`

`limit` entero de 1 a 50 (default 10; otro valor, 400). Lee `audit_logs` con `entityType = 'Restaurant'` y `action = 'RESTAURANT_UPDATED'`, más nuevas primero. **No devuelve filas `SUPPORT_SESSION_*`** (el historial de sesiones sigue solo OWNER).

```json
{ "items": [ { "id": "0b8f6c3e-...", "createdAt": "2026-12-08T15:00:00.000Z", "operatorFirstName": "Camila",
  "changes": [ { "field": "status", "before": "ACTIVE", "after": "INACTIVE" }, { "field": "branchQuota", "before": 1, "after": 3 } ] } ] }
```

- `operatorFirstName`: solo el nombre de pila (segunda consulta a `platform_admins`); `null` si el operador ya no existe. Nunca el id, el apellido, la ip ni el user agent.
- `changes`: una entrada por clave del `after` auditado que esté en `AUDITED_FIELDS` (`name`, `legalName`, `taxId`, `contactPhone` (el valor sale oculto, ver [64](64-telefono-de-contacto-del-restaurante.md)), `businessActivity`, `legalAddress`, `legalCommune`, `legalCity`, `economicActivityCode`, `slug`, `branchQuota`, `defaultLanguage`, `timezone`, `currency`, `status`) y cuyo valor sea texto, número o `null`; lo demás se descarta. No hay campo `reason`: `RESTAURANT_UPDATED` no lo guarda.

### Resumen de comisión: `GET /api/v1/restaurants/:restaurantId/fee-summary`

Una sola consulta a `PlatformFeeStatement` por la relación `restaurant.feeStatements`: `status != DRAFT`, `periodMonth` descendente, `take 6`, y `select` solo de `periodMonth, netSales, carryOverIn, feeBps, feeAmount, status`. Los `DRAFT` se excluyen a propósito: son fotos viejas y las cifras vivas se recalculan hasta emitir el período (la misma regla que `PlatformStatementsService.isFrozen`).

```json
{ "items": [
  { "period": "2026-11", "netSales": "1011624.00", "carryOver": "0.00", "feeBps": 100, "feeAmount": "10116.00", "status": "ISSUED" },
  { "period": "2026-10", "netSales": "-5000.00", "carryOver": "-20000.00", "feeBps": 100, "feeAmount": "0.00", "status": "WAIVED" } ] }
```

`period` es `YYYY-MM`, los montos son texto con 2 decimales y `status` es `ISSUED`, `PAID`, `WAIVED` o `VOID`. Sin períodos emitidos, `items: []`. Nunca salen `notes`, `breakdown`, bruto, propinas, descuentos, reembolsos, fechas de emisión o pago, RUT ni datos por sucursal, día o medio de pago. Es un `GET` aparte para no mover la guarda de `PlatformStatementsController`; el e2e comprueba que SUPPORT sigue recibiendo 403 `PLATFORM_OWNER_REQUIRED` en `/platform/statements`.

### Mis sesiones «Ver como»: `GET /api/v1/platform/support-sessions/mine?restaurantId=&limit=`

OWNER y SUPPORT. Misma forma que el historial completo (doc 60), pero el filtro `platformAdminId` sale **siempre del token**; cualquier otro parámetro (por ejemplo `platformAdminId`) lo rechaza la validación global con 400. La UI lo usa cuando el inicio responde 409 `SUPPORT_SESSION_LIMIT`: lista las suyas `ACTIVE` y llama a la ruta existente `POST /platform/support-sessions/:sessionId/end` para cada «Terminar».

### Rastro de las lecturas

Solo «Ver como» escribe en `audit_logs`. Para que el detalle de un restaurante (correos, RUT, comisión, bloqueos de acceso) no quede sin rastro, cada lectura exitosa de `GET /restaurants/:restaurantId` emite **una línea de log `info`** (pino en producción) con exactamente `{ event: 'platform.restaurant.read', platformAdminId, restaurantId, route: 'GET /restaurants/:restaurantId' }`: sin cuerpo, sin correos, sin nombres y sin tocar la base. No se registra en un 404. Es un rastro de operación (depende de dónde se guarden los logs), no una fila de auditoría consultable desde la API; las demás lecturas de esta sección no dejan línea propia.

## Cómo se asigna un rol

Un propietario lo hace por API (o desde la pantalla `/admin/platform-team`), ver [61 Equipo de plataforma](61-equipo-de-plataforma.md): `PATCH /platform/admins/:adminId` con `{ "role": "SUPPORT" }` o `{ "role": "OWNER" }`. Las reglas (no cambiarse a sí mismo, siempre queda un propietario activo), la revocación de sesiones, la limpieza de la caché de la guarda y la auditoría están en ese documento.

Para el primer propietario y para emergencias (por ejemplo, si la plataforma quedara sin ningún `OWNER` activo y nadie pudiera usar la API), sigue sirviendo el SQL directo en la base (o el editor de Supabase):

```sql
UPDATE platform_admins SET role = 'SUPPORT' WHERE id = '<id del administrador>';
UPDATE platform_admins SET role = 'OWNER' WHERE id = '<id del administrador>';
SELECT id, first_name, last_name, status, role FROM platform_admins;
```

Efecto: las rutas OWNER lo notan en hasta 20 s por instancia; el claim del token y `user.platformRole` se actualizan en el próximo `refresh` o login (la interfaz puede mostrar el rol viejo hasta entonces, pero el backend ya aplica el nuevo). Cuidado con dejar a la plataforma sin ningún OWNER activo: nadie podría cambiar ajustes ni cerrar estados de cuenta, y habría que volver a promover a alguien con SQL.

Crear la cuenta de un SUPPORT ya no es manual: `POST /platform/admins` crea la identidad y la fila `platform_admins` (`ACTIVE`, `SUPPORT`) de una vez. Lo único que sigue siendo manual es el primer `OWNER`.

## Pruebas

- `common/platform-access/platform-access.service.spec.ts`: OWNER activo, SUPPORT, desactivado, invitado, inexistente, el claim del token se ignora, perfiles de staff sin tocar la base, caché y vencimiento, degradación tras vencer la caché y tras `invalidate`, administradores independientes y consulta fallida sin cachear.
- `modules/auth/guards/platform-owner.guard.spec.ts`: permite, rechaza SUPPORT, rechaza un token OWNER con la base en contra y rechaza sin usuario.
- `modules/auth/auth.service.sessions.spec.ts` (bloque `platform role`): login con OWNER y SUPPORT en ambos tokens y en el perfil, sin claim en staff, refresh con el rol de la base (también desde un token antiguo sin claim), cambio de contraseña y `getCurrentUser`.
- `modules/platform-settings/application/platform-settings.service.spec.ts`: `assertActiveAdmin` con administrador desactivado y con SUPPORT.
- `common/http/controller-contracts.spec.ts` (bloque `platform roles`): la lista exacta de rutas solo OWNER, el orden de las guardas, la lista **exacta** de rutas que SUPPORT puede usar (`SUPPORT_CAN_USE`, 14 entradas, comparada con `toEqual`) y que las únicas escrituras de plataforma sin guarda OWNER sean `SUPPORT_WRITES` (abrir y terminar una sesión «Ver como»). Una ruta nueva de plataforma sin `@RequirePlatformOwner()` obliga a decidirla en este archivo.
- `test/app.e2e-spec.ts` (bloque `roles de plataforma`): SUPPORT lee restaurantes, ajustes, estado y leads (200); SUPPORT recibe 403 `PLATFORM_OWNER_REQUIRED` al cambiar el estado de un lead, al cambiar ajustes, en los cinco tipos de ruta de estados de cuenta, al editar y al crear restaurantes sin escribir nada; OWNER pasa las guardas; un token antiguo sin claim lee; la base manda en ambos sentidos (degradado y ascendido); desactivado o inexistente da 403; sin token da 401 antes de llegar a la guarda. Bloques nuevos: `metricas de plataforma` (SUPPORT sin comisión propia y sin leerla, OWNER completo, token OWNER de alguien degradado), `detalle de restaurante` (diagnóstico de acceso sin campos prohibidos, la línea de rastro sin escribir en `audit_logs`, 404) y `lecturas por restaurante` (estado operativo, actividad y comisión con cuerpo exacto, `/platform/statements` sigue en 403, validaciones 400, `mine` con el operador tomado del token y el historial completo solo OWNER, 401 y 403 con token de staff).
- Unitarias de las lecturas: `list-restaurants.service.spec.ts` (claves de búsqueda), `get-restaurant-detail.service.spec.ts` (diagnóstico, argumentos exactos de Prisma, línea de rastro), `login-attempts.service.spec.ts` (`peek` no reserva ni cuenta), `get-platform-metrics.service.spec.ts`, `get-restaurant-attention.service.spec.ts`, `list-restaurant-activity.service.spec.ts`, `get-restaurant-fee-summary.service.spec.ts` y `support-sessions.service.spec.ts` (`listMine`).

## Fuera de alcance y pendientes del dueño

- Las sesiones de soporte o "ver como restaurante" están en el doc 60. La gestión de administradores (alta, cambio de rol, desactivación) está en el doc 61: llama a `PlatformAccessService.invalidate(profileId)` y revoca las sesiones de refresh y de soporte al desactivar o degradar.
- Ocultar `platformFeeBps`, los correos del equipo o el RUT a SUPPORT: **decidido que no** (decisión 7). Si el dueño cambiara de opinión, habría que filtrar en `GetRestaurantDetailService` por rol, como ya se hace en las métricas.
- **Pregunta abierta GAP-05:** un reinicio de contraseña «de emergencia» para un administrador de restaurante que perdió su acceso, solo para OWNER (hoy se resuelve con SQL en Supabase). Es una escritura nueva y delicada; no se construyó sin la aprobación del dueño.
- **Pregunta abierta S9:** un teléfono de contacto del restaurante en `restaurants` para poder devolver la llamada a un número registrado. Exige una migración y datos personales nuevos; no se construyó. Mientras tanto, la guía de ayuda dice devolver la llamada a un número que ya se tenga (por ejemplo, el de un lead) o escribir al correo de la persona.
- Sin autoservicio de SUPPORT sobre cuentas del restaurante: reiniciar contraseña o PIN, levantar un bloqueo de ingreso o enviar un enlace de recuperación quedan en manos del administrador del restaurante (rutas de staff, que SUPPORT no puede usar).
