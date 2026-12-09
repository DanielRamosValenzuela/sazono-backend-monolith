# Staff Management

## Objetivo

El modulo `staff` gestiona usuarios internos del restaurante y sus roles activos por sucursal.

## Endpoints actuales

- `GET /api/v1/staff`
- `POST /api/v1/staff`
- `PATCH /api/v1/staff/:staffUserId`

## Version actual

El contrato publico actual de staff sale en `v1`.

## Regla de acceso actual

Solo un usuario `staff` autenticado con al menos un rol `ADMIN` activo puede usar estos endpoints.

Ademas, solo puede asignar roles sobre sucursales donde el mismo sea `ADMIN`.

## Flujo de creacion de staff

1. el actor autenticado entra como `staff`
2. el backend valida que tenga rol `ADMIN` en las sucursales objetivo
3. si el email ya existe en `auth.users`, se reutiliza esa identidad base
4. si el email no existe, se crea una nueva identidad base en Supabase Auth
5. se crea `staff_user`
6. se crean roles activos en `staff_user_branch_roles`

## Alcance actual

El slice actual resuelve:

- alta de staff interno
- vinculacion con identidad base compartida
- asignacion inicial de roles por sucursal
- listado de staff con roles activos
- edicion de `firstName`/`lastName`, activar/desactivar (`status`) y reemplazo completo del set de roles por sucursal

## Flujo de edicion de staff (`PATCH /api/v1/staff/:staffUserId`)

1. el actor autenticado entra como `staff` con rol `ADMIN` en al menos una sucursal del restaurante
2. `staff_user_id` objetivo debe pertenecer al mismo restaurante del actor (404 si no)
3. si `branchRoles` viene en el body, reemplaza el set completo: los roles actuales pasan a `INACTIVE` y se hace `upsert` de los nuevos a `ACTIVE` (respeta el unique `staffUserId, branchId, role`, sin hard-deletes)
4. el actor no puede desactivarse a si mismo (`status: DISABLED` sobre su propio `staffUserId`) ni dejarse sin ningun rol `ADMIN`
5. la operacion se rechaza (409) si dejaria al restaurante sin ningun `staff_user` `ACTIVE` con rol `ADMIN` activo
6. solo puede asignar roles en sucursales donde el mismo actor es `ADMIN` (mismo criterio que el alta)

## Registro de actividad de la sucursal (`GET /api/v1/branches/:branchId/audit-logs`)

Muestra al dueño quién hizo qué en su sucursal: altas y cambios de staff, cancelaciones de órdenes, reembolsos, descuentos, cambios de mesas y de ajustes, entre otros. Lee la tabla `audit_logs`, que el backend solo escribe (`AuditService.record`); no hay endpoints para editar ni borrar filas.

- Solo `ADMIN` de esa sucursal; cualquier otro rol, sucursal ajena o `platform_admin` responde 403 (una sucursal `INACTIVE` responde 403 `BRANCH_INACTIVE`).
- Lista las filas del restaurante del actor cuyo `branchId` es la sucursal indicada o es nulo (acciones de nivel restaurante, que no pertenecen a una sucursal). Las filas con `branchId` nulo solo las ve el dueño (`ADMIN` de todas las sucursales activas, `isRestaurantOwner` de `getStaffContext`) o el propio actor de la fila: un `ADMIN` de una sola sucursal de un restaurante con varias no ve las altas de staff (que guardan el correo del empleado), las cuentas de pago ni los cambios de plataforma hechos por otros. Un restaurante con una sola sucursal activa siempre es del dueño.
- Orden: `createdAt` descendente y, para desempatar, `id` descendente.

Filtros, todos opcionales (`ListAuditLogsQueryDto`):

| Parámetro | Descripción |
| --- | --- |
| `from`, `to` | Instantes ISO 8601 sobre `createdAt`, ambos inclusivos. También acepta fechas `YYYY-MM-DD`: `from` es el inicio de ese día y `to` incluye el día completo, en la zona horaria del restaurante (una fecha inexistente o un valor ISO que no es un instante real, como `2026-W10`, responde 400 `AUDIT_DATE_INVALID`; `from` posterior a `to` responde 400 `AUDIT_RANGE_INVALID`); se pueden mezclar fecha e instante |
| `action` | Código de la acción, hasta 80 caracteres entre `A-Z`, `0-9` y `_` (por ejemplo `ORDER_CANCELLED`); igualdad exacta |
| `entityType` | Tipo de entidad, hasta 60 caracteres (por ejemplo `Order`, `Table`, `Menu`); igualdad exacta |
| `actorStaffUserId` | UUID del staff que hizo la acción |
| `source` | `STAFF` (acciones de personas del restaurante), `PLATFORM` (cambios hechos por el equipo de Sazono) o `SYSTEM` (automatismos, comensales sin sesión y dispositivos: filas sin actor staff ni de plataforma). Cualquier otro valor responde 400 `VALIDATION_FAILED`; un backend anterior que no conoce el parámetro lo rechaza igual, por eso el backend se despliega antes que la UI |
| `limit` | 1 a 100, default 50 |
| `cursor` | El `nextCursor` de la página anterior, tal cual (hasta 200 caracteres) |

Respuesta (`ListAuditLogsResponseDto`):

```json
{
  "items": [
    {
      "auditLogId": "uuid",
      "createdAt": "2026-12-01T15:04:05.000Z",
      "action": "ORDER_CANCELLED",
      "entityType": "Order",
      "entityId": "uuid",
      "actorStaffUserId": "uuid",
      "actorName": "Ana Diaz",
      "actorRole": "ADMIN",
      "actorKind": "STAFF",
      "reason": "El cliente se fue",
      "before": null,
      "after": null,
      "bill": { "number": 515, "tableName": "Mesa 4", "isCounter": false, "ticketNumber": null }
    }
  ],
  "nextCursor": "<cursor>"
}
```

- `actorKind` es `STAFF` cuando la fila tiene `actorStaffUserId`, `PLATFORM` cuando tiene `actorPlatformAdminId` y `SYSTEM` en otro caso. `actorStaffUserId`, `actorName` y `actorRole` solo se devuelven en filas `STAFF` (`actorName` es `nombre apellido` del `staff_user` del mismo restaurante, o `null` si el actor ya no está entre el staff). En filas `PLATFORM` nunca se expone el id ni el nombre del operador: la UI muestra «Equipo Sazono», `reason` sale `null` y se quita la clave `notes` de `before`/`after` (son notas internas del operador, por ejemplo en `PLATFORM_STATEMENT_STATUS_CHANGED`); se conservan estado, período, montos y datos del restaurante. `reason` también puede ser `null` en las demás filas.
- Excepción: las filas `PLATFORM` con acción `SUPPORT_SESSION_STARTED` o `SUPPORT_SESSION_ENDED` (sesiones de soporte "Ver como", doc 60; `entityType` `SupportSession`, `entityId` el id de la sesión) no son anónimas, porque el dueño tiene derecho a saber quién entró a su restaurante y por qué. `actorKind` sigue siendo `PLATFORM`, pero `actorName` trae el **nombre de pila** del operador de Sazono (nunca el apellido ni su id; `null` si ya no existe) y `reason` trae el motivo que escribió al abrir la sesión. `actorStaffUserId` y `actorRole` siguen en `null`. Tienen `branchId` nulo, así que solo las ve el dueño del restaurante. La UI debe tratar `actorName` de una fila `PLATFORM` como el nombre del operador y mostrar "Equipo Sazono" solo cuando es `null`.
- `bill` (`{ number, tableName, isCounter, ticketNumber }` o `null`) se resuelve en la lectura con una sola consulta por página: toma `billId` de `before`, de `after` o `entityId` cuando `entityType` es `Bill`, y solo busca cuentas de la sucursal pedida (una cuenta de otra sucursal sale `null`). En cuentas del mostrador `tableName` es `null` y `isCounter` es `true`.
- `before` y `after` son el JSON que guardó cada acción (por ejemplo los valores anteriores y nuevos de un ajuste) o `null`. No se exponen `ip` ni `user_agent`, aunque se guardan.
- Redacción (`src/common/audit/audit-redaction.ts`, función pura e idempotente `redactAuditPayload`): se aplica al escribir (`AuditService.record`, así la tabla inmutable nunca guarda secretos) y otra vez al leer (cubre las filas históricas). Las claves se comparan en minúsculas sin símbolos. Se reemplaza por `"[oculto]"` el valor de cualquier clave que contenga `password`, `passwd`, `secret`, `token`, `apikey`, `authorization`, `credential`, `cookie`, `privatekey`, `signature`, `pairingcode`, `cardnumber`, `accesskey`, `phone` o `pinhash`, o que termine en `pin` (los booleanos de esas claves se conservan, por ejemplo `passwordChanged: true`, y `null` también), y de las claves exactas `otp`, `cvv`, `cvc`, `pan`, `customeremail`, `customername`, `payeremail`, `payername`, `buyeremail`, `buyername`, `buyerrut`, `receiverrut` y `receivername` (cualquier tipo, incluidos booleanos). No se redactan `email` (identifica la cuenta del empleado y solo lo ve el administrador), `taxId`, `providerRut`, `idempotencyKey`, `billId` ni `restaurantIds`. Topes: cadenas de 1000 caracteres (se corta a 999 más `…`), arreglos de 200 (el marcador `… +N más` cuenta dentro del tope), objetos de 100 claves, profundidad 8 (`[profundidad máxima]`) y JSON total de 20000 caracteres (si lo supera se guarda `{ truncated, size, preview }` con 900 caracteres). `reason` se recorta y se limita a 500 caracteres al escribir.
- Escritura: con un cliente de transacción la auditoría es atómica con el cambio (si falla, se revierte). Sin transacción (`record(null, …)`) es de mejor esfuerzo: un fallo se registra con `Logger.warn` (acción, tipo de entidad y código o nombre del error, nunca el mensaje ni el payload) y la operación ya confirmada responde con éxito. La excepción es `record(null, input, { failClosed: true })`, que usa `ApprovalPinService` para las filas `*_APPROVAL_FAILED` porque el limitador de PIN de aprobación cuenta esas filas.
- Paginación por cursor: se leen `limit + 1` filas; si hay una más, `nextCursor` apunta a la última fila devuelta (es un valor opaco, base64url de `createdAt|id`) y, si no, vale `null`. Un `cursor` mal formado responde 400 `AUDIT_CURSOR_INVALID` (`El cursor indicado no es válido.`).
- Las acciones automáticas no tienen actor: el barrido de 12 h de mesas virtuales escribe `TABLE_SESSION_ABANDONED` (o `TABLE_SESSION_CLOSED` si la cuenta estaba pagada) con `actorName` y `actorRole` en `null`, `after.automatic = true` y `reason` `auto-expired` o `auto-closed`. Duplicar una carta escribe `MENU_DUPLICATED` (en `before` la carta origen, en `after` la copia) y conectar una pasarela de pago escribe `PAYMENT_ACCOUNT_CONNECTED` (Mercado Pago al terminar el OAuth, con el staff que inició el flujo; Transbank con el código de comercio y el ambiente), además de `PAYMENT_ACCOUNT_DISCONNECTED` que ya existía.
- Las acciones son cadenas en mayúsculas con guion bajo y se describen junto a cada flujo (por ejemplo `TABLE_UPDATED` en el doc 08, `REFUND_SUCCEEDED` en el doc 32, `DISCOUNT_APPLIED` en el doc 38, `TAX_DOCUMENT_ISSUED` en el doc 45 y `TERMINAL_CHARGE_CANCELLED` en el doc 49). Acciones de sucursales y de plataforma: `BRANCH_CREATED` y `BRANCH_STATUS_CHANGED` (con `branchId` nulo para que se lean desde otra sucursal activa), `BRANCH_UPDATED` y `RESTAURANT_UPDATED`, descritas en el doc 05; `MODIFIER_OPTION_UPDATED` y el detalle de precios de `MENU_PUBLISHED`, en el doc 10. `CARD_TERMINAL_UPDATED` guarda solo los campos aplicados (la configuración ya saneada). `SUPPORT_SESSION_STARTED` y `SUPPORT_SESSION_ENDED` (vistas «Ver como») y las acciones de la ronda 7 `TABLE_ZONE_STAFF_CHANGED`, `PREPARATION_STATION_CREATED`, `PREPARATION_STATION_UPDATED`, `MENU_ITEM_DELETED` y `ORDER_CANCELLED` por cancelación QR del comensal o por vencimiento (sin actor de staff, `actorKind: SYSTEM`) están en el doc 60.

## Lo que falta despues

- invitaciones por email en lugar de password temporal
- borrado fisico de `staff_users` (hoy solo existe desactivacion via `status`)
