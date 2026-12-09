# 60 Soporte: "Ver como" (sesión de solo lectura)

Un administrador de plataforma (OWNER o SUPPORT) puede abrir un restaurante en la app de staff **como si fuera su administrador, pero sin poder cambiar nada**. Sirve para reproducir un problema que el cliente describe ("mi caja no cuadra", "no veo mis mesas") sin pedirle su contraseña ni pedirle que comparta pantalla.

Estado: **código y migración listos; la migración `20261209130000_support_sessions` quedó aplicada en QA al cerrar la ronda 7** (según el resumen del dueño, doc raíz 17 sección 8; aplicarla en producción pide el OK del dueño). Los ajustes posteriores de esta ronda (cuenta en vivo permitida, redacciones, lecturas nuevas para soporte, rastro) no agregan migraciones.

## Decisiones

1. **Es un token de acceso normal, no un perfil nuevo.** El token lleva `profileType: staff` (así pasan las guardas de las rutas de staff) y un claim `imp` que lo marca como sesión de soporte. No hay refresh token ni claim `type`: no se puede renovar; a los 30 min el operador abre otra sesión.
2. **Solo lectura, decidido en un solo lugar.** `JwtAuthGuard.handleRequest` rechaza cualquier método que no sea `GET` o `HEAD` con 403 `IMPERSONATION_READ_ONLY`, antes de llegar al controlador. No depende de que cada ruta se acuerde de bloquear. La única excepción es `POST /support-sessions/current/end` (terminar la propia sesión), marcada con `@AllowImpersonationWrite()`.
3. **La base manda, no el token.** El token vale 30 min, pero cada acceso de staff vuelve a comprobar en `support_sessions` que la sesión siga viva (caché de 20 s). Terminar la sesión, desactivar o degradar al operador, o que venza, corta el acceso aunque el token no haya expirado.
4. **Se ve cualquier restaurante, de cualquier estado** (activo, suspendido, sucursales inactivas). Para soporte, ese es justo el caso interesante.
5. **Todo queda registrado.** Inicio y fin escriben en `audit_logs` (el inicio en la misma transacción que la fila de la sesión, y si la auditoría falla no hay sesión) y el dueño del restaurante los ve en su "Registro de actividad" con el nombre del operador y el motivo. Cada request con un token de soporte deja además una línea de log con el `sessionId`.
6. **Lo que no es seguro de leer, no se sirve.** Hay un puñado de lecturas que entregan secretos o archivos (QR de mesa, tokens de comensal, identificadores de cuentas de pago, CSV, PDF de boletas). Se redactan o se bloquean con 403 `IMPERSONATION_FORBIDDEN` (ver más abajo).
7. **El dinero del restaurante se sigue viendo (decisión del dueño, 2026-12-09).** Ventas, cuentas, caja y reportes sin exportar son visibles en la vista: el propósito del rol es atender al cliente. Lo que se oculta son secretos y archivos, no cifras.
8. **Solo lectura de verdad: un `GET` tampoco puede escribir.** Un token de soporte nunca debe crear ni modificar nada, ni siquiera a través de una lectura. Dos casos lo ponían en duda y se resolvieron distinto: la cuenta en vivo creaba la cuenta si faltaba (ahora no la crea con un token de soporte) y el cobro de terminal consulta al proveedor y puede aprobar el cobro (sigue bloqueado). Ver «Lecturas bloqueadas» y «Lecturas que no escriben».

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
| `GET /api/v1/platform/support-sessions/mine?restaurantId=&limit=` | OWNER y SUPPORT, sin `@RequirePlatformOwner` | 200 con la misma forma que el historial completo, **solo las sesiones del propio operador**: el filtro `platformAdminId` sale del token (`authUser.profileId`) y nunca de la consulta; un parámetro extra como `platformAdminId` responde 400 por la validación global. Sirve para encontrar y terminar las que quedaron abiertas cuando el inicio responde 409 `SUPPORT_SESSION_LIMIT` |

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
- La identidad sintética no es un cajero: `GET /branches/:branchId/cash-sessions/current` devuelve siempre `{ session: null }`. La UI no lo usa en una pestaña «Ver como» y muestra las cajas de la sucursal con `cash-sessions` (ver el doc de la UI).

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

- `GET /notifications/device-tokens/me`: datos del dispositivo de quien lo registró.
- `GET /menus/:menuId/export` (exportar carta): descarga de archivo.
- `GET /tax-documents/:id/pdf`: PDF de la boleta.
- `GET /branches/:branchId/terminal-charges/:chargeId` (cobro de terminal): **no se bloquea por los datos que devuelve, sino porque este `GET` no es solo una lectura**: `TerminalChargesService.get` consulta al proveedor del terminal y puede aprobar el cobro (registrar el pago) si el proveedor ya lo confirmó. Un `GET` con ese efecto no puede servirse a una sesión de solo lectura. La lista `GET /branches/:branchId/terminal-charges?billId=` sí está permitida (solo lee la base) y es lo que la UI usa para mostrar los cobros de una cuenta.

Ya no está bloqueada: `GET /billing/table-sessions/:tableSessionId/current-bill`. El motivo anterior («incluye el enlace de pago y datos de comensales») era erróneo: `BillResponseDto` no trae tokens ni enlaces (los tokens de comensal viven en `participantToken`, que se redacta en la división de la cuenta). El riesgo real era otro: el servicio **creaba la cuenta** de una sesión abierta que aún no la tenía, es decir, escribía dentro de un `GET`. Ahora, con un token de soporte, esa rama no se ejecuta: si la sesión está abierta y no tiene cuenta, responde 400 `BILL_NOT_AVAILABLE` («La sesion indicada no tiene una cuenta operativa disponible.») sin escribir nada; si ya hay cuenta, la devuelve tal cual (con `activeSplit`, sin tokens ni enlaces). El mismo 400 con código estable ahora lo reciben también los demás llamadores cuando la sesión está cerrada o abandonada y no tiene cuenta (antes respondía el genérico `BAD_REQUEST` con el mismo mensaje). La UI todavía no tiene un texto propio para el código `BILL_NOT_AVAILABLE` (no figura en `ApiErrors.codes`): en «Ver como» muestra el error genérico de la consulta (pendiente menor de la UI, ver `r7-ver-como-ui.md`).

Solo con `format=csv` (`@NoImpersonation('csv')`, los 14 handlers de reportes que pueden devolver un `StreamableFile`): ventas por orden, por jerarquía, pagos, reembolsos, sesiones de caja, descuentos, mermas, ventas por medio de pago, por mesero y por hora, propinas, cuentas abiertas, KPIs resumen y el resumen del restaurante. El JSON de esos mismos reportes sí se ve.

Un test de contrato (`src/common/http/controller-impersonation-contracts.spec.ts`) exige la lista exacta y revisa que **todo `GET` de staff que devuelva `StreamableFile` declare su política**: si alguien agrega un reporte nuevo con CSV y no lo marca, el test falla.

### Redacciones (se sirve la pantalla, sin el secreto)

El valor se reemplaza por `"[oculto]"` (`IMPERSONATION_REDACTED`) cuando el token es de soporte:

- `qrToken` de cada mesa en `GET /floor/tables` (con ese token cualquiera pide y paga como comensal).
- `participantToken` de cada participante en `GET /payments/bills/:billId/splits/current`.
- Identificadores de las cuentas de pago (Mercado Pago `externalAccountId` y `publicKey`, Transbank `childCommerceCode`): la sesión actúa como ADMIN pero se trata como un rol sin acceso a identificadores, así que salen `null`. **`lastErrorMessage` sí se muestra**, recortado a 200 caracteres (un `null` sigue `null`), porque es justo lo que soporte necesita para entender por qué una cuenta está en `ERROR`; un cajero o supervisor sigue sin ver identificadores ni mensaje, y un ADMIN real sigue viendo todo. `mapPaymentAccountToStatusResponse(account, { redactIdentifiers, showError })` y los dos servicios de estado (`get-payment-account-status` y `get-transbank-account-status`) pasan `showError: context.roles.has(Role.ADMIN)`.

### Lecturas que no escriben

El bloqueo de métodos (`IMPERSONATION_READ_ONLY`) solo mira el verbo HTTP. Si un `GET` escribe por dentro, el bloqueo no lo ve. Se revisaron por nombre los servicios de lectura (`get-`, `list-`, `find-`, `read-`) y aparecieron dos `GET` de staff con efectos. Los servicios con varios métodos (impresión, caja, terminales de tarjeta, documentos tributarios) solo tuvieron una revisión rápida, no exhaustiva:

| `GET` | Efecto | Tratamiento |
| --- | --- | --- |
| `billing/table-sessions/:id/current-bill` | creaba la cuenta (y le asignaba número) si la sesión estaba abierta y no tenía | con token de soporte no se crea: 400 `BILL_NOT_AVAILABLE` sin escribir |
| `branches/:branchId/terminal-charges/:chargeId` | consulta al proveedor y puede aprobar el cobro | bloqueado (`@NoImpersonation()`), ver arriba |

Lo que protege hoy esta regla: `test/support-session-sweep.e2e-spec.ts` recorre todas las rutas registradas con un token de soporte, un Prisma simulado con espías en todas las escrituras (`create`, `update`, `delete`, `upsert`... y las consultas crudas) y exige cero escrituras en cualquier `GET` o `HEAD`. **Ese barrido no es una garantía completa**: con datos simulados vacíos no llega a las ramas que dependen de que exista una fila (por eso no vio la creación de la cuenta). Por eso `test/support-current-bill.e2e-spec.ts` repite el caso con datos realistas, con espías en todos los modelos y en las escrituras crudas. Quien agregue un `GET` de staff que escriba, aunque sea de forma perezosa, debe bloquearlo con `@NoImpersonation()` o saltar la escritura cuando `authUser.imp` esté presente, y dejar una prueba como esa.

Límites por proceso: la lista de sesiones denegadas, la caché de 20 s de `SupportSessionViewService` y la de acceso viven en memoria de cada instancia. Con una sola instancia (el plan gratis de Render) cortan al instante; con varias, una instancia distinta de la que terminó la sesión la corta en hasta 20 s por la comprobación en base.

## Auditoría y registro de actividad

Dos acciones en `audit_logs`, `entityType: SupportSession`, `entityId: <sessionId>`, `actorPlatformAdminId` con el operador, `actorStaffUserId` nulo, `restaurantId` del restaurante visto, `branchId` nulo:

| Acción | Cuándo | `after` | `reason` |
| --- | --- | --- | --- |
| `SUPPORT_SESSION_STARTED` | al abrir (misma transacción, `failClosed`) | `{ sessionId, expiresAt }` | el motivo del operador |
| `SUPPORT_SESSION_ENDED` | al terminar a mano (`end` de plataforma o `current/end`) | n/a | el motivo con que se abrió |

Cómo lo ve el dueño del restaurante (`GET /branches/:branchId/audit-logs`, ver [07](07-staff-management.md)): `actorKind` sigue siendo `PLATFORM` (no cambia el tipo que ya conoce la UI). Solo para las acciones `SUPPORT_SESSION_*`, `actorName` trae el **nombre de pila del operador** (no el apellido ni el id) y `reason` se muestra; el resto de las filas de plataforma siguen anónimas ("Equipo Sazono", `reason: null`). Como `branchId` es nulo, la fila solo la ve el dueño del restaurante, igual que las demás filas de nivel restaurante.

Request log: pino-http agrega `supportSessionId` y `supportPlatformAdminId` a cada línea de una request con token de soporte, y las respuestas exitosas se registran en nivel `info` (el logger normalmente deja solo los errores) para que cada acceso quede trazado.

No se escribe una fila `SUPPORT_SESSION_EXPIRED` cuando una sesión vence sola (no hay un proceso que la cierre). El historial (`GET /platform/support-sessions`) calcula el estado `EXPIRED` al leer. Cuando el equipo de plataforma desactiva o degrada a un operador, el cierre de sus sesiones (`end_reason` `ADMIN_DISABLED` o `ADMIN_ROLE_CHANGED`) lo hace `PlatformAdminsService`; ese camino no escribe `SUPPORT_SESSION_ENDED`, pero el acceso se corta igual porque la comprobación en base exige al operador `ACTIVE`. Lo mismo pasa con `REVOKED`: cerrar todas las sesiones del operador o cambiarle la contraseña (`RefreshSessionService.revokeAllForAuthUser`) cierra también sus sesiones de soporte abiertas y deniega su `sid` al instante, sin fila de auditoría.

### Más acciones con rastro (GAP-03)

Para que soporte (y el dueño) pueda contestar «¿quién cambió esto?» desde «Actividad», estas acciones ahora escriben en `audit_logs` con `AuditService.record(tx, ...)` dentro de la misma transacción del cambio, con `restaurantId` y `branchId` (así aparecen en `GET /branches/:branchId/audit-logs`) y como actor al usuario de staff. Nunca llevan correos, tokens ni PIN: solo ids y nombres de zonas, estaciones y productos.

| Acción | Dónde | `entityType` / `entityId` | `before` → `after` |
| --- | --- | --- | --- |
| `TABLE_ZONE_STAFF_CHANGED` | `PUT /floor/zones/:zoneId/staff` (no se registra si el conjunto no cambió) | `TableZone` / zona | `{ name, staffUserIds }` → `{ name, staffUserIds }` |
| `PREPARATION_STATION_CREATED` | crear estación (la creación y la auditoría van en una sola `$transaction`), rol ADMIN | `PreparationStation` / estación | sin `before` → `{ name, stationType, status }` |
| `PREPARATION_STATION_UPDATED` | editar estación, rol ADMIN | `PreparationStation` / estación | `{ name, stationType, status }` → `{ name, stationType, status }` |
| `MENU_ITEM_DELETED` | borrar un producto de la carta, rol ADMIN | `MENU_ITEM` / producto | `{ name }` → sin `after` |
| `ORDER_CANCELLED` (comensal) | cancelación del pedido QR por el comensal, solo si se canceló | `Order` / pedido | `{ billId }` → `{ status: 'CANCELLED', by: 'DINER' }` |
| `ORDER_CANCELLED` (vencimiento) | el barrido que cancela pedidos QR sin pagar, solo los realmente cancelados | `Order` / pedido | `{ billId }` → `{ status: 'CANCELLED', by: 'EXPIRY' }` |

Las dos cancelaciones QR no tienen actor de staff (`actorStaffUserId` y `actorRole` nulos): la fila se muestra como sistema (`actorKind: SYSTEM`) y `after.by` dice quién fue. Reutilizan la acción `ORDER_CANCELLED` que ya existía para la cancelación del personal. Quedan **sin auditar a propósito** (fase 2 si soporte lo pide): crear, renombrar o borrar zonas, crear mesas, asignar mesas a zonas, grupos de modificadores, editar un producto y entregar un pedido.

## Códigos de error

Ver [50](50-contrato-de-errores-http.md): `IMPERSONATION_READ_ONLY` (403), `IMPERSONATION_FORBIDDEN` (403), `SUPPORT_SESSION_NOT_FOUND` (404), `SUPPORT_SESSION_ENDED` (401), `SUPPORT_SESSION_LIMIT` (409), `BILL_NOT_AVAILABLE` (400, la cuenta en vivo de una sesión sin cuenta cuando no se puede crear; ver arriba). `PLATFORM_OWNER_REQUIRED` y `PLATFORM_ADMIN_INACTIVE` ya existían.

Aviso para la UI: `POST /support-sessions/current/end` revoca el token en memoria, así que **repetir la llamada con el mismo token responde 401 `SUPPORT_SESSION_ENDED`**; trátalo como "ya terminada". La ruta de plataforma `POST /platform/support-sessions/:sessionId/end` sí es idempotente (200 con el mismo `endedAt`).

## Pruebas

- Unitarias: `jwt-auth.guard.spec.ts`, `jwt.strategy.spec.ts` (bloque de tokens de soporte), `support-session-view.service.spec.ts`, `branch-access.service.support.spec.ts`, `support-sessions.service.spec.ts`, `support-sessions.controller.spec.ts`, `support-sessions.dto.spec.ts`, `list-audit-logs.service.spec.ts`, `http-logger-options.spec.ts`, `auth.controller.spec.ts`, y las redacciones en `list-tables.service.spec.ts`, `get-current-bill-split.service.spec.ts`, `get-payment-account-status.service.spec.ts` (incluye el texto del error recortado a 200 caracteres para soporte y nulo para cajero) y `get-transbank-account-status.service.spec.ts`. La cuenta en vivo: `get-current-bill.service.spec.ts` (bloque `support impersonation`: sin cuenta no se crea ni se asigna número y responde `BILL_NOT_AVAILABLE`; con cuenta la devuelve sin escribir). «Mis sesiones»: `support-sessions.service.spec.ts` (`listMine`).
- Contrato: `controller-impersonation-contracts.spec.ts` (lista exacta de bloqueos, que ya no incluye `BillingController.getCurrentBill`, un solo `AllowImpersonationWrite`, toda ruta de escritura que usa `JwtAuthGuard` responde `IMPERSONATION_READ_ONLY`, ningún token de soporte pasa `ProfileTypeGuard` en una ruta de plataforma) y `controller-contracts.spec.ts` (el historial completo figura como solo OWNER y `mine` en la lista exacta de rutas de SUPPORT).
- e2e (`test/app.e2e-spec.ts`, bloque "sesiones de soporte"): inicio, límite, lectura permitida, escrituras rechazadas, bloqueos, rutas de plataforma, sesión terminada, sucursal ajena, claims mal formados, `/auth/me` y fin con revocación inmediata.
- e2e `test/support-current-bill.e2e-spec.ts`: token de soporte sobre la pila real del controlador de cuentas, con espías en todas las escrituras de Prisma y en las consultas crudas: sin cuenta, 400 `BILL_NOT_AVAILABLE` con cero escrituras; con cuenta, 200 con la cuenta y `activeSplit`. `test/support-session-sweep.e2e-spec.ts`: barrido de todas las rutas (ninguna escritura con `GET` ni `HEAD`, toda escritura con 403 `IMPERSONATION_READ_ONLY`).
