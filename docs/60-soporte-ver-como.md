# 60 Soporte: "Ver como" (sesión de solo lectura)

Un administrador de plataforma (OWNER o SUPPORT) puede abrir un restaurante en la app de staff **como si fuera su administrador, pero sin poder cambiar nada**. Sirve para reproducir un problema que el cliente describe ("mi caja no cuadra", "no veo mis mesas") sin pedirle su contraseña ni pedirle que comparta pantalla.

Estado: **código y migración listos, sin aplicar en QA** (la migración `20261209130000_support_sessions` pide el OK del dueño antes de aplicarse).

## Decisiones

1. **Es un token de acceso normal, no un perfil nuevo.** El token lleva `profileType: staff` (así pasan las guardas de las rutas de staff) y un claim `imp` que lo marca como sesión de soporte. No hay refresh token ni claim `type`: no se puede renovar; a los 30 min el operador abre otra sesión.
2. **Solo lectura, decidido en un solo lugar.** `JwtAuthGuard.handleRequest` rechaza cualquier método que no sea `GET` o `HEAD` con 403 `IMPERSONATION_READ_ONLY`, antes de llegar al controlador. No depende de que cada ruta se acuerde de bloquear. La única excepción es `POST /support-sessions/current/end` (terminar la propia sesión), marcada con `@AllowImpersonationWrite()`.
3. **La base manda, no el token.** El token vale 30 min, pero cada acceso de staff vuelve a comprobar en `support_sessions` que la sesión siga viva (caché de 20 s). Terminar la sesión, desactivar o degradar al operador, o que venza, corta el acceso aunque el token no haya expirado.
4. **Se ve cualquier restaurante, de cualquier estado** (activo, suspendido, sucursales inactivas). Para soporte, ese es justo el caso interesante.
5. **Todo queda registrado.** Inicio y fin escriben en `audit_logs` (el inicio en la misma transacción que la fila de la sesión, y si la auditoría falla no hay sesión) y el dueño del restaurante los ve en su "Registro de actividad" con el nombre del operador y el motivo. Cada request con un token de soporte deja además una línea de log con el `sessionId`.
6. **Lo que no es seguro de leer, no se sirve.** Hay un puñado de lecturas que entregan secretos o archivos (QR de mesa, tokens de comensal, identificadores de cuentas de pago, CSV, PDF de boletas). Se redactan o se bloquean con 403 `IMPERSONATION_FORBIDDEN` (ver más abajo).

## Modelo y migración

`SupportSession` en `prisma/schema.prisma` (tabla `support_sessions`):

| Columna | Detalle |
| --- | --- |
| `id` | UUID, es también el `sessionId` y el `sid` del token |
| `platform_admin_id` | operador que abrió la sesión (FK a `platform_admins`, `ON DELETE CASCADE`) |
| `restaurant_id` | restaurante que ve (FK a `restaurants`, `ON DELETE CASCADE`) |
| `reason` | motivo escrito por el operador, 10 a 500 caracteres (`CHECK`) |
| `started_at`, `expires_at` | `expires_at` es exactamente el `exp` del token (30 min) y debe ser posterior al inicio (`CHECK`) |
| `ended_at`, `end_reason` | nulos mientras está abierta. `end_reason`: `MANUAL`, `REVOKED`, `ADMIN_DISABLED` o `ADMIN_ROLE_CHANGED` (`CHECK`) |
| `ip`, `user_agent` | de quien la abrió (no se exponen en ninguna respuesta) |

Índices: `(restaurant_id, started_at)` para el historial por restaurante y `(platform_admin_id, ended_at, expires_at)` para contar las abiertas de un operador. RLS activado y sin políticas: solo el backend (rol de servicio) lee y escribe.

`prisma/migrations/20261209130000_support_sessions/migration.sql` está escrita a mano e idempotente (`CREATE TABLE IF NOT EXISTS`, `CREATE INDEX IF NOT EXISTS`, `ENABLE ROW LEVEL SECURITY` es repetible). Verificada en PGlite en memoria: se aplica tres veces seguidas (también dentro de `BEGIN/COMMIT`), rechaza motivos de 9 y 501 caracteres, rechaza un `end_reason` fuera de la lista, las FK y el borrado en cascada funcionan, queda con RLS y sin políticas. **No se aplicó a ninguna base real** y por eso `npm run db:drift` no se pudo correr.

Revertir (solo después de volver al código anterior): `DROP TABLE support_sessions;`.

### Orden de despliegue

**Aplicar la migración antes de desplegar este código.** Con el código nuevo y sin la tabla, cada acceso de staff con token de soporte fallaría (pero esos tokens solo existen si alguien pudo abrir una sesión, y abrirla ya exige la tabla), y el módulo de equipo de plataforma pregunta primero si la tabla existe antes de cerrar sesiones de soporte al desactivar a alguien. En el orden inverso (migración primero) no pasa nada: el código viejo no la conoce.

Aplicarla en QA exige el OK del dueño (`prisma migrate deploy`, previa copia o rama de Supabase).

## Token

Access token JWT firmado con `JWT_ACCESS_TOKEN_SECRET`, vigencia 1800 s:

```json
{
  "sub": "<auth user id del operador>",
  "profileType": "staff",
  "profileId": "<sessionId>",
  "restaurantId": "<restaurante visto>",
  "sid": "<sessionId>",
  "imp": { "sessionId": "<sessionId>", "platformAdminId": "<operador>" }
}
```

- `profileId` y `sid` valen el `sessionId`. Como `sid` es el mismo id, `RefreshSessionService.deny([sessionId])` revoca el token **al instante en esa instancia**; en otras instancias o tras un reinicio lo corta la comprobación en base (hasta 20 s).
- No lleva `type` ni `platformRole`.
- `JwtStrategy.validate` descarta con 401 un `imp` mal formado (le falta `sessionId` o `platformAdminId`, o `sid` y `profileId` no coinciden con `imp.sessionId`, o no trae `restaurantId`). Un `sid` denegado en una sesión de soporte responde 401 `SUPPORT_SESSION_ENDED`.

## Endpoints

Plataforma (`profileType: platform_admin`, OWNER o SUPPORT, estado `ACTIVE` revisado en base):

| Método y ruta | Quién | Respuesta |
| --- | --- | --- |
| `POST /api/v1/platform/support-sessions` | OWNER y SUPPORT. Límite 10 por minuto por operador | 201 `{ sessionId, accessToken, expiresAt, restaurant: { id, name, slug }, operatorFirstName }` |
| `POST /api/v1/platform/support-sessions/:sessionId/end` | quien la abrió, o cualquier OWNER activo | 200 `{ sessionId, endedAt }`. Idempotente: repetirla devuelve el mismo `endedAt` |
| `GET /api/v1/platform/support-sessions?restaurantId=&limit=` | solo OWNER (`@RequirePlatformOwner`) | 200 `{ items: [{ sessionId, restaurant, operator: { id, firstName, lastName }, reason, startedAt, expiresAt, endedAt, status }] }`, `limit` 1 a 50 (default 20), más nuevas primero, `status`: `ACTIVE`, `ENDED` o `EXPIRED` |

Staff (con el token de soporte):

| Método y ruta | Respuesta |
| --- | --- |
| `POST /api/v1/support-sessions/current/end` | 200 `{ sessionId, endedAt }`. Solo con token de soporte; con un token de staff normal responde 404 `SUPPORT_SESSION_NOT_FOUND` |
| `GET /api/v1/auth/me` | perfil sintético, ver más abajo |

Cuerpo de `POST /platform/support-sessions`: `{ restaurantId: uuid, reason: string }`. `reason` se recorta y debe tener 10 a 500 caracteres después del recorte.

Reglas del inicio (en una transacción, con `pg_advisory_xact_lock` por operador para que dos clics simultáneos no pasen el límite):

1. el operador debe estar `ACTIVE` en `platform_admins` (si no, 403 `PLATFORM_ADMIN_INACTIVE`);
2. el restaurante debe existir (404 `RESTAURANT_NOT_FOUND`), con cualquier estado;
3. máximo **3 sesiones abiertas por operador** (sin terminar y sin vencer); la cuarta responde 409 `SUPPORT_SESSION_LIMIT`;
4. se firma el token, se inserta la fila y se escribe la auditoría `SUPPORT_SESSION_STARTED` en la misma transacción (`failClosed`).

### `GET /auth/me` con un token de soporte

Devuelve la forma de siempre de un perfil de staff, sintético, más `viewAs`:

```json
{
  "authIdentityId": "<sub>",
  "profileType": "staff",
  "profileId": "<sessionId>",
  "email": "",
  "firstName": "<nombre del operador>",
  "lastName": "Soporte Sazono",
  "restaurantId": "<id>",
  "restaurantSlug": "<slug>",
  "hasPin": false,
  "isRestaurantOwner": true,
  "branchRoles": [{ "branchId": "<id>", "branchName": "Centro", "role": "ADMIN", "branchStatus": "ACTIVE" }],
  "viewAs": { "sessionId": "<id>", "restaurantName": "Casa Sur", "operatorFirstName": "Camila", "expiresAt": "2026-12-09T12:30:00.000Z", "readOnly": true }
}
```

`branchRoles` trae ADMIN en todas las sucursales del restaurante (también las inactivas). `viewAs` es aditivo: la UI lo usa para mostrar la franja "Estás viendo X como soporte" y la cuenta regresiva.

## Qué ve la sesión

`BranchAccessService.ensureAccess` y `getStaffContext` tienen una rama para tokens con `imp` (los servicios de las rutas de staff no cambian). Esa rama **no lee `staff_users`**: valida que la sesión esté viva (`SupportSessionViewService`, caché de 20 s, se invalida al terminar), que el restaurante del token sea el de la sesión y, en `ensureAccess`, que la sucursal pertenezca a ese restaurante (si no, 403). Devuelve un contexto sintético:

- `roles: [ADMIN]`, `staffUserId` centinela `00000000-0000-0000-0000-000000000000` (no corresponde a ningún `staff_user`), todas las sucursales como miembro y administrador, `isRestaurantOwner: true`.
- Una ruta cuyos roles permitidos **no incluyen ADMIN** responde 403 como siempre (la sesión no se hace pasar por mesero ni cocina).
- Sucursales inactivas y restaurantes suspendidos se pueden ver.

Si la sesión ya no está viva: 401 `SUPPORT_SESSION_ENDED`. La UI debe volver a la plataforma.

## Reglas de solo lectura

| Situación con un token de soporte | Resultado |
| --- | --- |
| `GET` o `HEAD` en una ruta de staff | se atiende con el contexto sintético |
| `POST`, `PUT`, `PATCH`, `DELETE` en cualquier ruta (de staff o de plataforma) | 403 `IMPERSONATION_READ_ONLY`, antes del controlador y de cualquier consulta |
| `POST /support-sessions/current/end` | permitido (`@AllowImpersonationWrite`, es el único handler) |
| `GET` con `@NoImpersonation()` | 403 `IMPERSONATION_FORBIDDEN` |
| `GET` con `@NoImpersonation('csv')` y `?format=csv` (sin distinguir mayúsculas, también dentro de un arreglo) | 403 `IMPERSONATION_FORBIDDEN`; sin `format=csv` se sirve el JSON |
| cualquier ruta de `platform_admin` | 403 por `ProfileTypeGuard` (el token es de perfil `staff`) |
| ruta con `@RequirePlatformOwner()` | 403 (también por tipo de perfil, antes de mirar el rol) |

### Lecturas bloqueadas (`IMPERSONATION_FORBIDDEN`)

Siempre (`@NoImpersonation()`):

- `GET /billing/table-sessions/:tableSessionId/current-bill`: la cuenta en vivo incluye el enlace de pago y datos de comensales.
- `GET /notifications/device-tokens/me`: datos del dispositivo de quien lo registró.
- `GET /menus/:menuId/export` (exportar carta): descarga de archivo.
- `GET /tax-documents/:id/pdf`: PDF de la boleta.
- `GET /branches/:branchId/terminal-charges/:chargeId` (cobro de terminal): datos del cobro en el proveedor.

Solo con `format=csv` (`@NoImpersonation('csv')`, los 14 handlers de reportes que pueden devolver un `StreamableFile`): ventas por orden, por jerarquía, pagos, reembolsos, sesiones de caja, descuentos, mermas, ventas por medio de pago, por mesero y por hora, propinas, cuentas abiertas, KPIs resumen y el resumen del restaurante. El JSON de esos mismos reportes sí se ve.

Un test de contrato (`src/common/http/controller-impersonation-contracts.spec.ts`) exige la lista exacta y revisa que **todo `GET` de staff que devuelva `StreamableFile` declare su política**: si alguien agrega un reporte nuevo con CSV y no lo marca, el test falla.

### Redacciones (se sirve la pantalla, sin el secreto)

El valor se reemplaza por `"[oculto]"` (`IMPERSONATION_REDACTED`) cuando el token es de soporte:

- `qrToken` de cada mesa en `GET /floor/tables` (con ese token cualquiera pide y paga como comensal).
- `participantToken` de cada participante en `GET /payments/bills/:billId/splits/current`.
- Identificadores de las cuentas de pago (Mercado Pago `externalAccountId` y `publicKey`, Transbank `childCommerceCode`, y `lastErrorMessage`): la sesión actúa como ADMIN pero se trata como un rol sin acceso a identificadores.

## Auditoría y registro de actividad

Dos acciones en `audit_logs`, `entityType: SupportSession`, `entityId: <sessionId>`, `actorPlatformAdminId` con el operador, `actorStaffUserId` nulo, `restaurantId` del restaurante visto, `branchId` nulo:

| Acción | Cuándo | `after` | `reason` |
| --- | --- | --- | --- |
| `SUPPORT_SESSION_STARTED` | al abrir (misma transacción, `failClosed`) | `{ sessionId, expiresAt }` | el motivo del operador |
| `SUPPORT_SESSION_ENDED` | al terminar a mano (`end` de plataforma o `current/end`) | n/a | el motivo con que se abrió |

Cómo lo ve el dueño del restaurante (`GET /branches/:branchId/audit-logs`, ver [07](07-staff-management.md)): `actorKind` sigue siendo `PLATFORM` (no cambia el tipo que ya conoce la UI). Solo para las acciones `SUPPORT_SESSION_*`, `actorName` trae el **nombre de pila del operador** (no el apellido ni el id) y `reason` se muestra; el resto de las filas de plataforma siguen anónimas ("Equipo Sazono", `reason: null`). Como `branchId` es nulo, la fila solo la ve el dueño del restaurante, igual que las demás filas de nivel restaurante.

Request log: pino-http agrega `supportSessionId` y `supportPlatformAdminId` a cada línea de una request con token de soporte, y las respuestas exitosas se registran en nivel `info` (el logger normalmente deja solo los errores) para que cada acceso quede trazado.

No se escribe una fila `SUPPORT_SESSION_EXPIRED` cuando una sesión vence sola (no hay un proceso que la cierre). El historial (`GET /platform/support-sessions`) calcula el estado `EXPIRED` al leer. Cuando el equipo de plataforma desactiva o degrada a un operador, el cierre de sus sesiones (`end_reason` `ADMIN_DISABLED` o `ADMIN_ROLE_CHANGED`) lo hace `PlatformAdminsService`; ese camino no escribe `SUPPORT_SESSION_ENDED`, pero el acceso se corta igual porque la comprobación en base exige al operador `ACTIVE`. Lo mismo pasa con `REVOKED`: cerrar todas las sesiones del operador o cambiarle la contraseña (`RefreshSessionService.revokeAllForAuthUser`) cierra también sus sesiones de soporte abiertas y deniega su `sid` al instante, sin fila de auditoría.

## Códigos de error

Ver [50](50-contrato-de-errores-http.md): `IMPERSONATION_READ_ONLY` (403), `IMPERSONATION_FORBIDDEN` (403), `SUPPORT_SESSION_NOT_FOUND` (404), `SUPPORT_SESSION_ENDED` (401), `SUPPORT_SESSION_LIMIT` (409). `PLATFORM_OWNER_REQUIRED` y `PLATFORM_ADMIN_INACTIVE` ya existían.

Aviso para la UI: `POST /support-sessions/current/end` revoca el token en memoria, así que **repetir la llamada con el mismo token responde 401 `SUPPORT_SESSION_ENDED`**; trátalo como "ya terminada". La ruta de plataforma `POST /platform/support-sessions/:sessionId/end` sí es idempotente (200 con el mismo `endedAt`).

## Pruebas

- Unitarias: `jwt-auth.guard.spec.ts`, `jwt.strategy.spec.ts` (bloque de tokens de soporte), `support-session-view.service.spec.ts`, `branch-access.service.support.spec.ts`, `support-sessions.service.spec.ts`, `support-sessions.controller.spec.ts`, `support-sessions.dto.spec.ts`, `list-audit-logs.service.spec.ts`, `http-logger-options.spec.ts`, `auth.controller.spec.ts`, y las redacciones en `list-tables.service.spec.ts`, `get-current-bill-split.service.spec.ts`, `get-payment-account-status.service.spec.ts` y `get-transbank-account-status.service.spec.ts`.
- Contrato: `controller-impersonation-contracts.spec.ts` (lista exacta de bloqueos, un solo `AllowImpersonationWrite`, toda ruta de escritura que usa `JwtAuthGuard` responde `IMPERSONATION_READ_ONLY`, ningún token de soporte pasa `ProfileTypeGuard` en una ruta de plataforma) y `controller-contracts.spec.ts` (el historial figura como solo OWNER).
- e2e (`test/app.e2e-spec.ts`, bloque "sesiones de soporte"): inicio, límite, lectura permitida, escrituras rechazadas, bloqueos, rutas de plataforma, sesión terminada, sucursal ajena, claims mal formados, `/auth/me` y fin con revocación inmediata.
