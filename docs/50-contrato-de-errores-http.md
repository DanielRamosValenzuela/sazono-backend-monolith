# Contrato de errores HTTP

Todo error que el backend devuelve a la UI debe poder traducirse sin leer el texto. El texto en español queda como detalle para quien no tenga el código traducido.

## Forma del cuerpo

```json
{
  "statusCode": 400,
  "code": "VALIDATION_FAILED",
  "error": "Bad Request",
  "message": ["..."]
}
```

- `code`: estable, `SNAKE_UPPER`. La UI lo traduce con `ApiErrors.codes.<CODE>`.
- `message`: español con tildes. Un texto o, en validación, una lista de textos.
- Campos extra (`retryAfterSeconds`, `min`, `fields`...) se usan como parámetros ICU o como detalle. Un `retryAfterSeconds` positivo en cualquier excepción HTTP se envía también como cabecera `Retry-After`.

## Códigos transversales (infraestructura)

| Código              | Estado | Origen                                                                                                                                                                                                                                                                                                                                                                                                             | Campos extra                                                             |
| ------------------- | ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------ |
| `RATE_LIMITED`      | 429    | `AppThrottlerGuard` (`src/common/http/app-throttler.guard.ts`), registrado como `APP_GUARD`. El contador se identifica por el `profileId` de un access token verificado (cajeros detrás de una misma IP no comparten límite), por token de dispositivo de impresión o, sin sesión, por IP (`src/common/http/throttle-tracker.ts`); `POST /auth/login` y `/auth/pin/login` limitan a 10 por minuto y `POST /auth/refresh` a 30 por minuto (por perfil cuando el cuerpo trae un refresh token con firma válida; con un token inválido, por IP; la UI no cierra la sesión cuando un refresh recibe 429) | `retryAfterSeconds`; la cabecera `Retry-After` se mantiene               |
| `INVALID_JSON`      | 400    | cuerpo JSON malformado (`invalidJsonErrorHandler` en `src/common/http/invalid-json.ts`, registrado en `main.ts` justo después del parser JSON); el texto del parser nunca se devuelve                                                                                                                                                                                                                              |                                                                          |
| `PAYLOAD_TOO_LARGE` | 413    | cuerpo JSON sobre el límite del parser y `ImageTooLargeFilter` (imágenes sobre 5 MB, con su mensaje propio) y `MenuImportTooLargeFilter` (archivo de importación de carta sobre 1 MB: `El archivo supera 1 MB.`, doc 62)                                                                                                                                                                                                                                                                                                        |                                                                          |
| `LOGIN_LOCKED`      | 429    | `LoginAttemptsService` tras 5 intentos fallidos de contraseña (15 min)                                                                                                                                                                                                                                                                                                                                             | `retryAfterSeconds` y cabecera `Retry-After` con los segundos que faltan |
| `VALIDATION_FAILED` | 400    | `validationExceptionFactory` (`src/common/http/validation-exception.factory.ts`), usado por el `ValidationPipe` global en `main.ts`                                                                                                                                                                                                                                                                                | `fields: [{ field, constraints[] }]`                                     |
| `PASSWORD_RESET_TOKEN_INVALID` | 400    | `POST /auth/password/reset` (`PasswordRecoveryService`): token inexistente, vencido, ya usado o identidad sin ningún perfil activo; también cuando las tablas de recuperación no existen todavía (doc `r5-d09-correo-transaccional`)                                                                                                                                                                               |                                                                          |
| `MAIL_NOT_CONFIGURED` | 503    | `POST /auth/password/forgot` cuando el correo transaccional está apagado por configuración (falta `MAIL_API_KEY`, `MAIL_FROM` o `UI_PUBLIC_URL`); no toca la base y no depende de si la cuenta existe                                                                                                                                                                                                              |                                                                          |

`VALIDATION_FAILED`:

- `message` sigue siendo una lista (compatible con la UI anterior) pero con los textos por defecto de `class-validator` traducidos (`password: debe tener al menos 8 caracteres`). Los mensajes propios de cada DTO (`message:` en el decorador) pasan sin cambios.
- `fields[].field` es la ruta de la propiedad (`lines.0.quantity`) y `fields[].constraints` los nombres de `class-validator` (`isEmail`, `minLength`, `isUuid`, `whitelistValidation`...), para que la UI muestre el error junto al campo.
- Nunca se devuelve el valor recibido.

## Códigos de sesión (autenticación)

Todos responden 401. La UI cierra la sesión con un mensaje propio; ninguno trae campos extra.

| Código                  | Origen                                                                                                                                                                                  |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ACCOUNT_DISABLED`      | perfil desactivado en `POST /auth/login`, `/auth/refresh`, `POST /auth/pin/set`, `POST /branches` y en las rutas de staff protegidas por `BranchAccessService` cuando el token no estaba revocado. Con un access token emitido antes de desactivar a la persona, `/auth/me` y las rutas con Bearer responden `SESSION_REVOKED` (la desactivación ya cerró sus sesiones); la UI pide entonces `/auth/refresh`, que responde `ACCOUNT_DISABLED`, y muestra el aviso de cuenta desactivada. El login con PIN sigue neutro (`PIN_INVALID`) |
| `SESSION_REVOKED`       | la sesión (familia de refresh tokens) fue cerrada por logout, logout-all, desactivación, cambio o reinicio de contraseña o reuso detectado; en rutas con Bearer, en `/auth/me` y en `/auth/refresh` |
| `REFRESH_TOKEN_INVALID` | `POST /auth/refresh` con un token de firma inválida, vencido, sin `type: refresh` o cuya fila no existe o venció                                                                         |
| `REFRESH_TOKEN_REUSED`  | `POST /auth/refresh` con un token ya usado hace más de 120 s: se cierra toda la sesión y queda `AUTH_SESSION_REUSE_DETECTED` en Actividad                                                |
| `SUPPORT_SESSION_ENDED` | el token de una sesión de soporte ("Ver como") en cualquier ruta con Bearer: la sesión se terminó, venció, el operador fue desactivado o su `sid` fue revocado; también al repetir `POST /support-sessions/current/end` con el mismo token. Ese token no se renueva: la UI vuelve a la plataforma (ver doc 60) |

`POST /auth/logout` y `POST /auth/logout-all` responden 204; `POST /auth/refresh` y `POST /auth/logout` limitan 30 por minuto por perfil cuando el cuerpo trae un refresh token válido (si no, por IP) y `logout-all` 5 por minuto.

## Códigos de soporte ("Ver como")

Sesiones de solo lectura que abre un administrador de plataforma sobre un restaurante (doc 60). Todos traen `statusCode`, `error`, `code` y `message` en español, sin campos extra.

| Código                      | Estado | Dónde                                                                                                                                                                              |
| --------------------------- | ------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `IMPERSONATION_READ_ONLY`   | 403    | cualquier método que no sea `GET` o `HEAD` con un token de soporte, antes de llegar al controlador (la única excepción es `POST /support-sessions/current/end`)                      |
| `IMPERSONATION_FORBIDDEN`   | 403    | lecturas que una sesión de soporte no puede hacer: sonido de notificación, exportar carta, PDF de boleta, el detalle de un cobro de terminal (`GET .../terminal-charges/:chargeId`, que consulta al proveedor y puede aprobar el cobro) y los reportes con `format=csv`. La cuenta en vivo ya no figura: con un token de soporte no se crea una cuenta (doc 60)         |
| `SUPPORT_SESSION_NOT_FOUND` | 404    | `POST /platform/support-sessions/:sessionId/end` con una sesión inexistente o que no abrió quien llama (salvo un OWNER); `POST /support-sessions/current/end` con un token que no es de soporte |
| `SUPPORT_SESSION_LIMIT`     | 409    | `POST /platform/support-sessions` cuando el operador ya tiene 3 sesiones abiertas                                                                                                  |

`SUPPORT_SESSION_ENDED` (401) está en la tabla de códigos de sesión. `POST /platform/support-sessions` también puede responder 403 `PLATFORM_ADMIN_INACTIVE` (operador desactivado o invitado, revisado en base), 404 `RESTAURANT_NOT_FOUND`, 400 `VALIDATION_FAILED` (motivo de menos de 10 o más de 500 caracteres) y 429 por el límite de 10 por minuto; `GET /platform/support-sessions` responde 403 `PLATFORM_OWNER_REQUIRED` a SUPPORT.

## Códigos de dominio (sala, leads, caja, propina, pedidos)

| Código                          | Estado | Dónde                                                                                                                                                                                   | Campos extra        |
| ------------------------------- | ------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------- |
| `TABLE_NOT_FOUND`               | 404    | `PATCH`, `POST rotate-qr` y `DELETE /floor/tables/:tableId`; `POST .../move` con una mesa destino inexistente o de otra sucursal                                                                                                                           |                     |
| `TABLE_VIRTUAL`                 | 400    | las mismas rutas sobre la mesa virtual y `move` con la mesa de mostrador como destino                                                                                                                                              |                     |
| `TABLE_CODE_TAKEN`              | 409    | `PATCH /floor/tables/:tableId` con un código repetido en la sucursal (sin distinguir mayúsculas)                                                                                        |                     |
| `TABLE_CODE_RESERVED`           | 400    | código `MOSTRADOR`                                                                                                                                                                      |                     |
| `TABLE_HAS_ACTIVE_SESSION`      | 409    | deshabilitar o cambiar el código con una cuenta abierta                                                                                                                                 |                     |
| `TABLE_HAS_HISTORY`             | 409    | `DELETE` de una mesa que ya tuvo cuentas                                                                                                                                                |                     |
| `TABLE_ASSIGNED_TO_OTHER_STAFF` | 403    | `POST /floor/table-sessions/:id/assign` de un mesero o cajero sobre una mesa que tiene otro responsable activo                                                                          | `assignedStaffUserId`|
| `TABLE_ASSIGN_SELF_ONLY`        | 403    | la misma ruta cuando un mesero o cajero pide asignar la mesa a otra persona                                                                                                             |                     |
| `TABLE_ASSIGNMENT_CHANGED`      | 409    | la misma ruta si el responsable cambió entre la lectura y la escritura; reintentar                                                                                                      |                     |
| `TERMINAL_EXTERNAL_ID_UNKNOWN`  | 422    | `POST` y `PATCH /branches/:branchId/card-terminals` en modo real con un ID que Mercado Pago no lista (antes 400)                                                                        |                     |
| `TERMINAL_PROVIDER_UNAVAILABLE` | 503    | las mismas rutas si no se puede consultar la lista de terminales de Mercado Pago (cuenta sin conectar o proveedor caído); no se guarda nada                                             | `retryAfterSeconds` |
| `MENU_NOT_DRAFT`                | 409    | `PATCH` de reordenar categorías o productos de una carta que no es borrador                                                                                                             |                     |
| `MENU_REORDER_MISMATCH`         | 400    | reordenar con IDs repetidos, de otra carta o categoría, o que no cubren todo el conjunto                                                                                                |                     |
| `MENU_REORDER_STALE`            | 409    | reordenar si la carta cambió mientras se guardaba el orden; recargar y reintentar                                                                                                       |                     |
| `TABLE_SESSION_NOT_FOUND`       | 404    | `POST /floor/table-sessions/:id/move` y `/merge` con una sesión inexistente (o, en `merge`, un destino inexistente o de otra sucursal)                                                  |                     |
| `COUNTER_SESSION_NOT_MOVABLE`   | 400    | `move` y `merge` sobre una sesión de mostrador                                                                                                                                          |                     |
| `TABLE_DISABLED`                | 400    | `move` con la mesa destino deshabilitada                                                                                                                                                |                     |
| `TABLE_OCCUPIED`                | 409    | `move` con la mesa destino con cuenta activa (también cuando el índice único parcial rechaza el UPDATE)                                                                                 |                     |
| `TABLE_SESSION_TABLE_CHANGED`   | 409    | `move` con `expectedTableId` distinto de la mesa actual de la sesión (otra persona ya la movió)                                                                                         | `currentTableId`    |
| `SESSION_HAS_PENDING_QR_PAYMENT` | 409   | `move` y `merge` con pedidos QR `DRAFT`, `AWAITING_PAYMENT` o `PAYMENT_FAILED` en la sesión                                                                                             | `orderCount`        |
| `MERGE_SAME_SESSION`            | 400    | `merge` con origen y destino iguales                                                                                                                                                    |                     |
| `MERGE_TARGET_NOT_ACTIVE`       | 409    | `merge` con la sesión destino cerrada o abandonada                                                                                                                                      |                     |
| `MERGE_TARGET_PAID`             | 409    | `merge` con la cuenta destino pagada                                                                                                                                                    |                     |
| `MERGE_SESSION_WITHOUT_BILL`    | 409    | `merge` con una sesión sin cuenta                                                                                                                                                       |                     |
| `MERGE_SOURCE_HAS_PAYMENTS`     | 409    | `merge` con la cuenta de origen con pagos, propina o distinta de `OPEN`                                                                                                                 |                     |
| `MERGE_BILL_HAS_DISCOUNT`       | 409    | `merge` con un descuento activo en cualquiera de las cuentas                                                                                                                            |                     |
| `MERGE_BILL_HAS_SPLIT`          | 409    | `merge` con una división activa en cualquiera de las cuentas                                                                                                                            |                     |
| `PRINT_NOTICE_NOT_REPRINTABLE`  | 409    | reimprimir una hoja de aviso de cambio de mesa (doc 48)                                                                                                                                 |                     |
| `LEAD_NOT_FOUND`                | 404    | `PATCH /leads/:leadId`                                                                                                                                                                  |                     |
| `CASH_OUT_EXCEEDS_DRAWER`       | 409    | `POST cash-movements` con un CASH_OUT mayor al efectivo esperado                                                                                                                        | `available` (pesos) |
| `CASH_SESSION_ROLE_CANNOT_OPEN` | 409    | cobro en efectivo con `requireOpenCashSession` por un rol que no puede abrir caja                                                                                                       |                     |
| `BRANCH_QUOTA_REACHED`          | 403    | `POST /branches` cuando el restaurante ya usa todo su cupo de sucursales (el aumento lo hace la plataforma con `PATCH /restaurants/:id`), doc 05                                       |                     |
| `BRANCH_QUOTA_BELOW_COUNT`      | 400    | `PATCH /restaurants/:id` con un `branchQuota` menor que las sucursales existentes (activas e inactivas), doc 05                                                                        | `branchCount`       |
| `TIP_CONFIG_UNAVAILABLE`        | 503    | `PATCH /branches/:id` con `tipDefaultPercent` o `tipPresets` antes de aplicar la migración de propina                                                                                   |                     |
| `STAFF_ALERTS_UNAVAILABLE`      | 503    | `POST` y `GET /notifications/alerts` antes de aplicar la migración de la tabla `staff_alerts` (la sonda `to_regclass` se reintenta cada 30 s; `GET /notifications/pulse` no depende de la tabla), `docs/r5-d02-avisos-entre-roles.md` |                     |
| `ORDER_IDEMPOTENCY_KEY_INVALID` | 400    | `POST /orders` y `POST /qr/tables/:qrToken/orders` con un `Idempotency-Key` que no son 8 a 100 caracteres `[A-Za-z0-9._:-]` (doc 11)                                                    |                     |
| `IDEMPOTENCY_KEY_REUSED`        | 409    | las mismas rutas de pedidos con una clave ya usada por otro pedido o por otra sesión de mesa (staff) u otra mesa (QR) de la sucursal (doc 11); también `POST terminal-charges` (doc 49) |                     |
| `MENU_PUBLISH_CONFLICT`         | 409    | `POST /menus/:menuId/publish` cuando otra publicación ganó la carrera o la carta ya no es borrador al entrar a la transacción (doc 10)                                                  |                     |
| `IMAGE_TYPE_UNSUPPORTED`        | 400    | subir imagen de item u opción de modificador cuyo contenido no es JPEG, PNG ni WEBP (se revisa la firma del archivo, no el nombre; GIF no se acepta) (doc 10)                           |                     |
| `IMAGE_INVALID`                 | 400    | las mismas rutas con una imagen dañada o incompleta que `sharp` no puede decodificar (doc 10)                                                                                           |                     |
| `REPORT_VIEW_LIMIT_REACHED`     | 409    | `POST /reports/branches/:branchId/saved-views` con un nombre nuevo cuando el usuario ya tiene 20 vistas en la sucursal (campo extra `limit`) |                     |
| `REPORT_VIEW_NOT_FOUND`         | 404    | `DELETE /reports/branches/:branchId/saved-views/:viewId` de una vista inexistente, de otro usuario o de otra sucursal |                     |
| `REPORT_VIEWS_UNAVAILABLE`      | 503    | rutas de vistas guardadas antes de aplicar la migración de `report_saved_views` |                     |
| `IMAGE_DIMENSIONS_TOO_LARGE`    | 400    | las mismas rutas con una imagen de más de 40 millones de píxeles (doc 10)                                                                                                               |                     |
| `TRANSLATION_LOCALE_UNSUPPORTED` | 400   | rutas `/translations/:locale` de items, categorías, grupos y opciones de modificadores con un idioma de forma inválida o distinto de `es`/`en` tras normalizar (`EN`, `en-US`, `es_CL` valen) (doc 10) |
| `MODIFIER_GROUP_NOT_FOUND`      | 404    | `PATCH`/`DELETE` de un grupo de modificadores, crear una opción en él y `PUT`/`DELETE` de su traducción cuando el grupo no existe (doc 10) |
| `MODIFIER_OPTION_NOT_FOUND`     | 404    | `PATCH`/`DELETE` de una opción de modificador y `PUT`/`DELETE` de su traducción cuando la opción no existe (doc 10) |
| `AUDIT_CURSOR_INVALID`          | 400    | `GET /branches/:branchId/audit-logs` con un `cursor` mal formado (doc 07)                                                                                                               |                     |
| `AUDIT_DATE_INVALID`            | 400    | la misma ruta con una fecha `YYYY-MM-DD` inexistente o un `from`/`to` ISO que no es un instante real (`2026-W10`, `2026-060`) (doc 07)                                                  |                     |
| `AUDIT_RANGE_INVALID`           | 400    | la misma ruta con `from` posterior a `to` (doc 07)                                                                                                                                      |                     |
| `BILL_NOT_PAYABLE`              | 409    | cualquier ruta que registra un pago (efectivo, QR de cuenta y de orden, split, redirect, cobro con terminal) cuando la cuenta no está `OPEN` ni `PARTIALLY_PAID`, y la guarda de `applyPaymentToBill` con la cuenta `ABANDONED` o `VOID` (doc 26) |                     |
| `PAYMENT_TEMPORARILY_BLOCKED`   | 429    | pagos en línea sobre una cuenta con 5 o más intentos rechazados en los últimos 10 minutos (doc 66); la respuesta trae `retryAfterSeconds`. No cuentan los abandonos, tiempos agotados, errores de red, devoluciones automáticas ni reintentos idempotentes |                     |
| `QR_PENDING_ORDERS_LIMIT`       | 409    | `POST /qr/tables/:qrToken/orders` cuando la sesión de mesa ya tiene 10 pedidos QR sin pagar (`AWAITING_PAYMENT` o `PAYMENT_FAILED`); un reintento con la misma `Idempotency-Key` no lo dispara (doc 66) |                     |
| `ORDER_ALREADY_PAID`            | 409    | interno de `confirm-redirect-payment`: Transbank autorizó un segundo cobro sobre una orden ya pagada con otro intento; no llega al comensal, se devuelve o queda en conciliación manual (doc 66) |                     |
| `TERMINAL_TEST_MODE_DISABLED`   | 400    | crear o editar un terminal de tarjeta con `testMode: true` con `NODE_ENV=production` (doc 67) |                     |
| `PAYMENT_IN_PROGRESS`           | 409    | `POST /floor/table-sessions/:id/abandon` con un intento de pago `PENDING` de menos de 30 s sobre la cuenta; también `cancel-qr-order`, la reserva de pagos y los tres pagos del comensal con `Idempotency-Key` cuyo intento sigue `PENDING` sin referencia de pasarela o que pierde la carrera del índice único (doc 26); `POST /floor/table-sessions/:id/merge` con un intento `PENDING` de los últimos 15 minutos en cualquiera de las cuentas (doc 48)                  |                     |
| `PAYMENT_IN_REVIEW`             | 409    | los pagos del comensal (pedido, cuenta y parte de cuenta dividida) mientras un cobro de Mercado Pago sigue en revisión; con `Idempotency-Key`, también cuando el intento de esa clave sigue `PENDING` y ya tiene referencia de pasarela (doc 25) | |
| `PAYMENT_IDEMPOTENCY_KEY_INVALID` | 400  | `POST /payments/bills/:billId`, `POST /qr/tables/:qrToken/orders/:orderId/pay`, `POST /qr/tables/:qrToken/bill/payments` y `POST /qr/split-participants/:participantToken/pay` con un `Idempotency-Key` que no son 8 a 100 caracteres `[A-Za-z0-9._:-]` | |
| `PAYMENT_IDEMPOTENCY_KEY_REUSED` | 409   | el cobro de staff con una clave ya usada por un pago distinto; en los pagos del comensal, una clave ya usada en esa mesa con otro pedido o participante, otra propina, otro monto (ruta de cuenta) o cuyo intento quedó `FAILED` o `CANCELLED` | |
| `CASH_SESSION_NOT_FOUND`        | 404    | `GET /branches/:branchId/cash-sessions/:id/close-preview` con una sesión que no existe en esa sucursal                                                                                 |                     |
| `CASH_SESSION_NOT_OWNER`        | 403    | `close-preview` de un CASHIER sobre la sesión de otra persona (ADMIN y SUPERVISOR pueden)                                                                                              |                     |
| `CASH_SESSION_ALREADY_CLOSED`   | 409    | `close-preview` de una sesión ya cerrada                                                                                                                                               |                     |
| `CONSOLIDATED_ADMIN_REQUIRED`   | 403    | `GET /analytics/restaurant/summary` y `/status` sin rol ADMIN en ninguna sucursal activa (vista consolidada) | |
| `CONSOLIDATED_BRANCH_FORBIDDEN` | 403    | las mismas rutas con `branchIds` de una sucursal donde no eres ADMIN, de otro restaurante o inexistente (misma respuesta para los tres casos) | |
| `CONSOLIDATED_TOO_MANY_BRANCHES` | 400   | las mismas rutas con más de 20 sucursales pedidas o elegibles; campo extra `max` (20) | `max` |
| `PARTICIPANT_NOT_PAYABLE`       | 409    | `POST /qr/split-participants/:participantToken/pay` y `/pay/redirect` cuando el participante ya completó su pago o fue cancelado (comprobación previa, reclamo optimista, reserva del intento y arranque del pago redirect); el mensaje es `Este participante ya completó su pago o fue cancelado.` y la UI refresca el participante al recibirlo (doc 13) |                     |
| `BILL_NOT_OPEN`                 | 409    | imprimir la cuenta (precuenta) de una cuenta que no está OPEN ni PARTIALLY_PAID (doc 48 sección 9.6) |                     |
| `BILL_EMPTY`                    | 409    | imprimir la cuenta de una cuenta sin líneas abiertas (doc 48 sección 9.6) |                     |
| `BILL_NOT_PAID`                 | 409    | imprimir el comprobante de pago de una cuenta sin ningún pago PAID (doc 48 sección 9.6) |                     |
| `BILL_NOT_AVAILABLE`            | 400    | `GET /billing/table-sessions/:tableSessionId/current-bill` cuando la sesión no tiene cuenta y no se puede crear una: con un token de soporte (nunca crea) o con la sesión cerrada o abandonada. Antes respondía `BAD_REQUEST` con el mismo mensaje (doc 60) |                     |
| `REFUND_NOT_COMPLETED`          | 409    | imprimir el comprobante de un reembolso que no está SUCCEEDED (doc 48 sección 9.6) |                     |
| `NO_RECEIPT_PRINTER`            | 409    | imprimir cuenta, comprobante, reembolso o Z sin impresora activa marcada para cuentas y comprobantes (doc 48 sección 9.6) |                     |
| `RECEIPT_PRINTER_REQUIRED`      | 409    | varias impresoras de cuentas y ninguna elegida; el cuerpo trae `printers: [{ id, name }]` (doc 48 sección 9.6) |                     |
| `PRINTER_NOT_FOR_RECEIPTS`      | 409    | `printerId` de una impresora de la sucursal que está inactiva o no imprime cuentas y comprobantes (doc 48 sección 9.6) |                     |
| `PRINTER_NOT_FOUND`             | 404    | impresora inexistente o de otra sucursal en las rutas de impresoras y de impresión de cuentas (doc 48) |                     |
| `STATION_NOT_IN_BRANCH`         | 400    | `PATCH /print/printers/:id` con `stationIds` de una estación que no es de la sucursal; no se guarda nada (doc 48 sección 9.1) |                     |
| `INVALID_DATE`                  | 400    | fecha futura en `GET /daily-z` y `POST /print/z-report` (mensaje «La fecha no puede ser futura.») |                     |
| `PRINTING_TCP_DISABLED`         | 409    | crear o editar una impresora TCP, probarla o imprimir en ella con `PRINTING_TCP_ENABLED=false` (doc 48 sección 6) |                     |
| `MENU_IMPORT_INVALID_FILE`      | 400    | POST /menus/import y /menus/import/preview con un archivo que no se puede leer: vacío, JSON o CSV mal formado, codificación que no es UTF-8, formato que no es sazono-menu o version mayor a 1. Lleva `reason` en el nivel superior (`EMPTY`, `JSON`, `CSV_HEADER`, `ENCODING`, `FORMAT`, `VERSION`) (doc 62) |                     |
| `MENU_IMPORT_INVALID`           | 422    | POST /menus/import y POST /menus/:menuId/copy-to-branch cuando el contenido tiene errores; lleva `report` con el informe completo (errores con fila o ruta) y no escribe nada (doc 62) |                     |
| `MENU_IMPORT_CONFLICT`          | 409    | las mismas rutas cuando otra operación cambió la versión de carta, una estación o un grupo durante la escritura; se repite la importación (doc 62) |                     |
| `MENU_COPY_SAME_BRANCH`         | 400    | POST /menus/:menuId/copy-to-branch con la misma sucursal de la carta; para eso está duplicar (doc 29) |                     |
| `QR_ORDERING_CLOSED` | 400 | `POST /qr/tables/:qrToken/orders` con el interruptor manual apagado (`reason: MANUAL`) o fuera del horario de atención (`reason: OUTSIDE_HOURS`); con `Idempotency-Key` ya usada devuelve el pedido original (doc r5-d01) | `reason`, `nextOpenAt` (ISO UTC, solo `OUTSIDE_HOURS`) |
| `ITEM_OUT_OF_SCHEDULE` | 400 | `POST /orders` y `POST /qr/tables/:qrToken/orders` con un ítem cuya categoría (o la de un ancestro) está fuera de su ventana horaria (doc r5-d01) | `itemName`, `categoryName`, `nextAvailableAt` (ISO UTC o `null`) |
| `OPENING_HOURS_EMPTY` | 400 | `PATCH /branches/:id` con `settings.openingHours` como arreglo vacío (`null` lo borra) | |
| `OPENING_HOURS_TOO_MANY_PER_DAY` | 400 | `PATCH /branches/:id` con más de 4 franjas que abren el mismo día | |
| `OPENING_HOURS_SAME_TIME` | 400 | `PATCH /branches/:id` con una franja de `open` igual a `close` | |
| `OPENING_HOURS_OVERLAP` | 400 | `PATCH /branches/:id` con franjas traslapadas (incluye cruce de medianoche y de domingo a lunes) | |
| `OPENING_HOURS_INVALID` | 400 | `PATCH /branches/:id` con una franja mal formada que el DTO no atrapó (defensivo) | |
| `CATEGORY_AVAILABILITY_ONLY_ONE_TIME` | 400 | `PATCH /menus/categories/:id/availability` con solo `from` o solo `until` | |
| `CATEGORY_AVAILABILITY_SAME_TIME` | 400 | la misma ruta con `from` igual a `until` | |
| `CATEGORY_AVAILABILITY_NO_RESTRICTION` | 400 | la misma ruta sin días ni horas, o con los 7 días sin horas | |
| `CATEGORY_AVAILABILITY_INVALID` | 400 | la misma ruta con una ventana mal formada que el DTO no atrapó (defensivo) | |
| `MENU_CATEGORY_MENU_ARCHIVED` | 409 | la misma ruta sobre una carta archivada | |

### BILL_NOT_PAYABLE y pagos sobre cuentas resueltas

- Las comprobaciones previas de las rutas de pago conservan su texto (`La cuenta indicada no admite pagos en su estado actual.`, `La cuenta asociada al split ya no admite pagos.`) y ahora llevan `code: 'BILL_NOT_PAYABLE'`. La UI en inglés muestra la frase localizada de `ApiErrors.codes`.
- Dentro de la transacción de pago, con el candado de la cuenta tomado, `applyPaymentToBill` rechaza una cuenta `ABANDONED` o `VOID` con `La cuenta ya no admite pagos: fue abandonada o anulada.` antes de crear nada. Una cuenta `PAID` sigue respondiendo `PAYMENT_EXCEEDS_REMAINING`. Si el cobro con pasarela ya estaba aprobado, `ApprovedChargeCompensationService` lo devuelve solo (trata 400 y 409 como conflicto de registro).
- Excepción deliberada: `confirm-redirect-payment` y el webhook de Mercado Pago pasan `allowResolvedBill` porque el dinero ya está capturado y, sobre una cuenta resuelta, no se devuelve automáticamente. Si el registro falla por otra causa (por ejemplo saldo agotado), `confirm-redirect-payment` y el webhook de Mercado Pago compensan con `ApprovedChargeCompensationService`: devuelven el cobro o lo dejan en conciliación manual con aviso al personal (doc 66). El `Payment` queda registrado y reembolsable, la cuenta conserva `ABANDONED` o `VOID`, el saldo baja con piso en 0 (sin `PAYMENT_EXCEEDS_REMAINING`), no se llama a `settleBillIfFullyPaid` (no se emite boleta ni se reabre la cuenta) y se escribe una fila de auditoría `PAYMENT_ON_RESOLVED_BILL` en la misma transacción (`entityType: Bill`, `before: { status, remainingAmount }`, `after: { status, remainingAmount, paidAmount, tipDelta }`). Quien administra revisa esas filas en el visor de auditoría y reembolsa con el flujo normal.
- Abandonar una mesa con un intento de pago `PENDING` de menos de 30 s (`PAYMENT_DUPLICATE_WINDOW_MS`) responde `PAYMENT_IN_PROGRESS`. Los pagos redirect que tardan más quedan cubiertos por la guarda anterior. El barrido de 12 h y el cierre normal no hacen esta comprobación.

### Idempotency-Key en los pagos del comensal

- Los tres pagos públicos del comensal aceptan `Idempotency-Key` opcional (mismo formato que el cobro de staff): `POST /qr/tables/:qrToken/orders/:orderId/pay`, `POST /qr/tables/:qrToken/bill/payments` y `POST /qr/split-participants/:participantToken/pay`. Los endpoints `/pay/redirect` no la usan. Sin la cabecera el comportamiento no cambia.
- La clave identifica la intención de pago (pedido y propina, monto y propina en la ruta de cuenta, participante y propina), nunca la tarjeta: se guarda en `payment_attempts.idempotency_key` con índice único `(idempotency_key, bill_id)`. Antes de reservar el intento y de llamar a la pasarela se busca el intento de esa clave en las últimas 24 horas (`IDEMPOTENT_REPLAY_WINDOW_MS`), acotado a la mesa del `qrToken` (pedido y cuenta) o a la cuenta del participante.
- Intento `SUCCEEDED` con pago y mismo contexto: responde 201 con el pago original (mismo `paymentId` y `providerReference`) y la cuenta y el pedido en su estado actual; no cobra, no rutea a cocina, no imprime ni emite eventos, y funciona aunque el pago haya cerrado la cuenta o el pedido ya esté `ROUTED`. Contexto distinto, intento `FAILED` o `CANCELLED`: `409 PAYMENT_IDEMPOTENCY_KEY_REUSED` (el cliente renueva la clave). Intento `PENDING`: `409 PAYMENT_IN_PROGRESS` o, si ya tiene referencia de pasarela, `409 PAYMENT_IN_REVIEW`.
- Carrera de dos solicitudes con la misma clave: la que pierde el índice único responde `409 PAYMENT_IN_PROGRESS`, nunca 500. El cobro en la pasarela sigue usando el id del intento como clave de idempotencia de Mercado Pago.
- El pago se encuentra a través de `payments.payment_attempt_id`: `FinalizePaymentService` enlaza cada pago nuevo con el intento que lo originó (salvo el cobro manual de staff, que graba el intento después del pago y se deduplica por la referencia del pago). Los pagos anteriores a esta versión no tienen enlace, pero tampoco tienen clave de intento.

### Retorno de Transbank: códigos de falla sin error HTTP

- `POST /payment-accounts/transbank/return` responde siempre `200`; el motivo del resultado no aprobado viaja en `failureCode` (`PAYMENT_ABORTED`, `PAYMENT_TIMEOUT`, `PAYMENT_NOT_FOUND`, `PAYMENT_REJECTED`, `PAYMENT_APPROVED_UNRECONCILED`, `GATEWAY_UNAVAILABLE`), derivado de `status` y de la razón interna sin guardarlo (doc 22). La UI elige el texto por `failureCode` y no muestra `failureReason`.
- Los cuatro campos del cuerpo tienen un máximo de 256 caracteres; el exceso responde `400 VALIDATION_FAILED`.
- `PAYMENT_REJECTED` también es el código de un `409` de `POST /qr/split-participants/:participantToken/pay` cuando la tarjeta es rechazada (no significa «local sin pagos»).

## Códigos de la división de cuenta iniciada por el comensal

Rutas públicas bajo `/qr/tables/:qrToken/bill` (doc 13, sección "División iniciada por el comensal"). Todos tienen traducción en `ApiErrors.codes`.

| Código                             | Estado | Dónde                                                                                                                       | Campos extra                       |
| ---------------------------------- | ------ | --------------------------------------------------------------------------------------------------------------------------- | ---------------------------------- |
| `VALIDATION_FAILED`                | 400    | `POST bill/splits` con tipos inválidos, `people` fuera de 2 a 10, más de 50 productos, campos desconocidos o del otro modo | `fields[]`                         |
| `SPLIT_IDEMPOTENCY_KEY_INVALID`    | 400    | `POST bill/splits` con un `Idempotency-Key` que no son 8 a 100 caracteres `[A-Za-z0-9._:-]`                                 |                                    |
| `SPLIT_ITEMS_INVALID`              | 400    | `POST bill/splits` con un `billItemId` repetido                                                                             |                                    |
| `SPLIT_NO_BALANCE`                 | 400    | `POST bill/splits` con una cuenta sin saldo pendiente                                                                       |                                    |
| `SPLIT_SHARE_TOO_SMALL`            | 400    | alguna parte pagable queda bajo 500 CLP                                                                                     | `minShare` (número)                |
| `SPLIT_REST_TOO_SMALL`             | 400    | modo `ITEMS` y el resto queda entre 1 y 499 CLP                                                                             | `minShare` (número)                |
| `QR_BILL_NOT_FOUND`                | 404    | `POST bill/splits` y `POST bill/splits/current/cancel` con una mesa sin cuenta abierta                                      |                                    |
| `SPLIT_BILL_DISABLED`              | 409    | `POST bill/splits` en una sucursal sin ajustes o con `splitBillEnabled` apagado                                             |                                    |
| `BILL_NOT_SPLITTABLE`              | 409    | `POST bill/splits` con la cuenta fuera de `OPEN` y `PARTIALLY_PAID`                                                         |                                    |
| `SPLIT_ALREADY_ACTIVE`             | 409    | `POST bill/splits` con una división activa y `replaceActive` en `false`                                                     | `canReplace` (true si es del comensal) |
| `SPLIT_REPLACE_NOT_ALLOWED`        | 409    | `replaceActive` sobre una división creada por el personal                                                                   |                                    |
| `SPLIT_PAYMENT_PENDING`            | 409    | reemplazar o cancelar mientras un comensal completa un pago en línea (intento `PENDING` de los últimos 15 minutos); también el cancelar del personal |                                    |
| `DINER_SPLIT_LIMIT_REACHED`        | 409    | la cuenta ya tiene 30 divisiones creadas por comensales en cualquier estado                                                 | `maxPerBill`                       |
| `SPLIT_ITEM_UNAVAILABLE`           | 409    | producto ajeno, no abierto, con reembolsos o con cantidad mayor a la disponible (el mismo código para no revelar ids)       | `billItemId`, `availableQuantity`  |
| `SPLIT_SELECTION_EXCEEDS_BALANCE`  | 409    | la suma elegida en modo `ITEMS` supera el saldo de la cuenta                                                                | `remainingAmount` (texto)          |
| `SPLIT_IDEMPOTENCY_KEY_REUSED`     | 409    | misma clave con otro modo, otro número de personas u otros productos                                                        |                                    |
| `NO_ACTIVE_SPLIT`                  | 409    | `POST bill/splits/current/cancel` sin división activa (la UI lo trata como éxito); también el cancelar del personal         |                                    |
| `SPLIT_CANCEL_NOT_ALLOWED`         | 409    | cancelar desde el QR una división creada por el personal                                                                     |                                    |
| `SPLIT_ACTIVE_PARTIAL_BLOCKED`     | 409    | `POST bill/payments` y `bill/payments/redirect` con un monto menor al saldo y una división activa                           |                                    |
| `RATE_LIMITED`                     | 429    | más de 60 (`bill/items`), 120 (`splits/current`) o 10 (crear y cancelar) solicitudes por minuto desde la misma IP           | `retryAfterSeconds`                |

## Dueño del restaurante

| Código | Estado | Dónde | Campos extra |
| --- | --- | --- | --- |
| `RESTAURANT_OWNER_REQUIRED` | 403 | acciones de dueño (ADMIN de todas las sucursales activas): crear sucursales, conectar, desconectar, pausar, reanudar y elegir pasarela de pago, y `PUT`/`DELETE /branches/:branchId/tax-provider` (conectar o desconectar OpenFactura, doc 65). Un ADMIN de solo algunas sucursales lo recibe; la lectura de estado (`GET .../tax-provider`) sigue abierta a cualquier ADMIN de la sucursal | |

## Reglas para errores nuevos

- Condiciones que la UI debe distinguir: `new XException({ code: 'MI_CODIGO', message: 'Texto en español con tildes.' })`.
- Valores interpolados en campos extra (`{ code, min, itemName }`), no dentro del texto.
- No usar `500` para condiciones esperadas.
- Los códigos nuevos deben tener su traducción en `messages/es.json` y `messages/en.json` (`ApiErrors.codes`).

## PIN: intentos restantes y bloqueo

`POST /auth/pin/login` y la aprobación con PIN de reembolsos, descuentos y anulaciones comparten la forma de los fallos.

| Código | Estado | Cuándo | Campos extra |
| --- | --- | --- | --- |
| `PIN_INVALID` | 401 | PIN incorrecto en el login. Un usuario inexistente, desactivado o sin PIN responde igual pero sin `attemptsRemaining`, para no revelar si existe | `attemptsRemaining` (0 a 4) |
| `PIN_LOCKED` | 401 | 5 fallos seguidos, o intento con el PIN ya bloqueado (aunque sea el correcto) | `attemptsRemaining: 0`, `retryAfterSeconds`, `lockedUntil` (ISO), cabecera `Retry-After` |
| `REFUND_PIN_INVALID`, `DISCOUNT_PIN_INVALID` y equivalentes `*_PIN_INVALID` | 403 | PIN del aprobador incorrecto | `attemptsRemaining`; al llegar a 0 también `retryAfterSeconds`, y `scope: "requester"` cuando el quinto fallo agota la ventana de quien pide (cambiar de administrador no ayuda; la UI avisa que debe esperar) |
| `*_PIN_LOCKED` | 403 | el aprobador está bloqueado (20 fallos globales o 5 en 15 minutos) | `attemptsRemaining: 0`, `retryAfterSeconds`, `lockedUntil` |
| `*_APPROVAL_BLOCKED` | 403 | el solicitante agotó sus 5 intentos en 15 minutos | `retryAfterSeconds` |

`attemptsRemaining` del login cuenta los 5 intentos del PIN del usuario. En la aprobación es el menor entre los intentos que le quedan al solicitante en la ventana de 15 minutos y los que le quedan al PIN del aprobador. `retryAfterSeconds` es un entero de segundos y también viaja en la cabecera `Retry-After`.

## Pendiente

Ya tienen código el login (`INVALID_CREDENTIALS`, `PIN_INVALID` y `PIN_LOCKED`, ver la sección del PIN) y los flujos de caja, descuentos y reembolsos. Quedan excepciones sin `code` en el resto de auth, staff, branches, card-terminals, printing, payments y billing. Se migran por módulo, empezando por las que ve más gente. Mientras no tengan código, la UI muestra el texto en español solo en `es` y una frase genérica por estado en `en`.

## Textos que el backend escribe fuera de los errores

- Cabeceras de CSV con tildes; los valores de estado, rol, motivo y origen salen como etiquetas en español (`src/modules/reports/application/report-labels.ts`). El JSON de los reportes sigue entregando los códigos.
- Los 11 CSV de reportes aceptan `?locale=es|en` (por defecto `es`, otro valor da 400 `VALIDATION_FAILED`): `en` traduce cabeceras, estados, medios de pago, roles, motivos y filas especiales (`src/modules/reports/application/report-text-en.ts`); filas, orden, números y fechas son idénticos y sin `locale` el archivo es byte a byte el de antes. Los valores centinela que viajan como texto en el JSON (`Sin asignar`, `Pagado`, `Boleta afecta`...) se traducen por columna y por igualdad exacta; nombres escritos por el usuario no se tocan. El JSON no cambia y los nombres de archivo siguen en español.
- Nombres de archivo de los CSV en español (`cuentas-abandonadas_...`, `ventas-por-dia-semana_...`).
- Notificaciones push: el texto se redacta en el idioma del dispositivo (`staff_device_tokens.locale`, `es` por defecto, `en` si el cliente lo registró así) con `push-text.ts`, más `data.type` y `data.orderId` para que un cliente pueda localizar. Un payload estático (por ejemplo el aviso de D02) sigue saliendo igual para todos los idiomas.
- `Sin asignar` y `QR/Online` (`CAJA_UNASSIGNED_LABEL`, `CAJA_ONLINE_LABEL`) siguen viajando como texto en el JSON de reportes; la UI puede traducir esos dos valores exactos.

## Recursos inexistentes: 404 con código estable

Todo "no existe" responde `{ statusCode, error, code, message }` con un código propio por entidad en lugar del genérico `NOT_FOUND`. El texto en español se conserva (con tildes) y la UI lo traduce por código con `ApiErrors.codes.<CODE>`. Lo verifica `src/common/http/not-found-codes.spec.ts`.

| Código | Estado | Entidad |
| --- | --- | --- |
| `BILL_NOT_FOUND` | 404 | cuenta (cobro, bloqueo de cuenta, división) |
| `BRANCH_NOT_FOUND` | 404 | sucursal (edición, reportes, impresión del informe Z) |
| `RESTAURANT_NOT_FOUND` | 404 | restaurante (por slug, detalle, edición, alta de sucursal, facturación de plataforma, y `GET /restaurants/:id/attention`, `/activity` y `/fee-summary`) |
| `REFUND_NOT_FOUND` | 404 | reembolso (nota de crédito pendiente) |
| `TERMINAL_NOT_FOUND`, `TERMINAL_CHARGE_NOT_FOUND` | 404 | terminal de tarjeta y cobro por terminal |
| `ZONE_NOT_FOUND` | 404 | zona; `PUT` de zona de una mesa con un `zoneId` ajeno o inexistente pasa de 400 a 404 |
| `TABLE_NOT_FOUND` | 404 | mesa (solicitud de asistencia) |
| `MENU_ITEM_NOT_FOUND`, `MENU_CATEGORY_NOT_FOUND` | 404 | ítem y categoría de la carta; las traducciones y la categoría padre pasan de 400 a 404 |
| `MODIFIER_OPTION_NOT_FOUND` | 404 | opción de modificador; la opción padre del cuerpo pasa de 400 a 404 |
| `SPLIT_PARTICIPANT_NOT_FOUND` | 404 | participante de una cuenta dividida |
| `PAYMENT_ACCOUNT_NOT_FOUND` | 404 | cuenta de pasarela no configurada para el restaurante |
| `PLATFORM_STATEMENT_NOT_FOUND` | 404 | estado de cuenta de plataforma sin emitir |
| `PRINT_DEVICE_NOT_FOUND`, `PRINT_JOB_NOT_FOUND`, `PRINTER_NOT_FOUND`, `PREPARATION_STATION_NOT_FOUND`, `STATION_TICKET_NOT_FOUND` | 404 | dispositivo, trabajo, impresora, estación y comanda de impresión |
| `ORDER_NOT_FOUND` | 404 | pedido del detalle de reportes |
| `STAFF_USER_NOT_FOUND` | 404 | usuario staff del restaurante autenticado |
| `PAYMENT_ACCOUNT_CHANGED` | 409 | pausar o reanudar: la cuenta de pasarela desapareció durante la operación (carrera, no un recurso pedido) |
| `PRINTER_NOT_ASSIGNABLE` | 400 | asignar impresoras a un dispositivo: alguna no existe en la sucursal o su transporte no es atendible por ese tipo de dispositivo |
| `BRANCH_SCOPE_INVALID` | 400 | alta o edición de staff: una o más sucursales no existen o no pertenecen al restaurante (a propósito sin distinguir, para no revelar sucursales de otros restaurantes) |

Los mensajes públicos del QR ("El QR indicado no está disponible", "La sucursal no tiene una carta publicada disponible") no dicen "no existe" y conservan 404 sin código; la UI los trata por estado.

## Equipo de plataforma (ronda 7)

Rutas `/platform/admins` (solo propietarios, doc 61). Forma estándar `{ statusCode, error, code, message }`; la UI traduce por código con `ApiErrors.codes.<CODE>`.

| Código | Estado | Cuándo |
| --- | --- | --- |
| `PLATFORM_OWNER_REQUIRED` | 403 | quien llama no es propietario activo (también en la revalidación dentro de la operación) |
| `PLATFORM_ADMIN_NOT_FOUND` | 404 | `PATCH /platform/admins/:adminId` sobre un id que no existe |
| `PLATFORM_ADMIN_SELF_CHANGE` | 400 | `PATCH` sobre la propia cuenta |
| `PLATFORM_LAST_OWNER` | 409 | desactivar o degradar al único propietario activo |
| `PLATFORM_ADMIN_EMAIL_IN_USE` | 409 | alta con un correo que ya tiene una identidad (administrador o staff); nunca se vincula en silencio |
| `PASSWORD_REJECTED` | 400 | alta: el proveedor de identidad rechazó la contraseña por débil |
| `AUTH_IDENTITY_REJECTED` | 400 | alta: el proveedor rechazó la cuenta por otra razón de cliente |

## Reinicio de acceso de emergencia (ronda 7)

Ruta `POST /restaurants/:restaurantId/staff/:staffUserId/password-reset` (solo propietarios, doc 63). Forma estándar `{ statusCode, error, code, message }`; el diálogo de la UI traduce estos códigos con `RestaurantDetail.accessReset.errors.*`; el resto sigue por `ApiErrors.codes`.

| Código | Estado | Cuándo |
| --- | --- | --- |
| `PLATFORM_OWNER_REQUIRED` | 403 | quien llama no es propietario activo: SUPPORT, propietario desactivado o degradado (la guarda y el servicio lo revisan, el servicio sin caché) |
| `STAFF_USER_NOT_FOUND` | 404 | el empleado no existe en ese restaurante (un id de otro restaurante responde igual, sin decir que existe) |
| `STAFF_RESET_USER_INACTIVE` | 409 | el empleado no está `ACTIVE` (invitado o desactivado) |
| `STAFF_IDENTITY_SHARED` | 409 | la identidad de acceso también pertenece a otro restaurante o a una cuenta de plataforma; la persona debe cambiar su clave desde su propio perfil. Se revisa antes de leer el correo |
| `STAFF_RESET_EMAIL_MISMATCH` | 400 | `confirmEmail` no coincide (sin distinguir mayúsculas ni espacios) con el correo real de la cuenta; el mensaje no revela el correo real |
| `PASSWORD_REJECTED` | 400 | el proveedor de identidad rechazó la clave generada (no debería ocurrir con las 12 letras y números del servidor) |
| `VALIDATION_FAILED` | 400 | `reason` fuera de 10 a 500 caracteres (ya recortado), `confirmEmail` vacío o de más de 254, cualquier campo desconocido (por ejemplo `newPassword`: la clave no se puede elegir) o un id de la ruta que no es uuid |
| `RATE_LIMITED` | 429 | más de 5 llamadas por minuto del mismo administrador |
