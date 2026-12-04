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
| `RATE_LIMITED`      | 429    | `AppThrottlerGuard` (`src/common/http/app-throttler.guard.ts`), registrado como `APP_GUARD`. El contador se identifica por el `profileId` de un access token verificado (cajeros detrás de una misma IP no comparten límite), por token de dispositivo de impresión o, sin sesión, por IP (`src/common/http/throttle-tracker.ts`); `POST /auth/login` y `/auth/pin/login` limitan a 10 por minuto y `POST /auth/refresh` a 30 por minuto (por IP: los equipos de un mismo local comparten el cupo, y la UI no cierra la sesión cuando un refresh recibe 429) | `retryAfterSeconds`; la cabecera `Retry-After` se mantiene               |
| `INVALID_JSON`      | 400    | cuerpo JSON malformado (`invalidJsonErrorHandler` en `src/common/http/invalid-json.ts`, registrado en `main.ts` justo después del parser JSON); el texto del parser nunca se devuelve                                                                                                                                                                                                                              |                                                                          |
| `PAYLOAD_TOO_LARGE` | 413    | cuerpo JSON sobre el límite del parser y `ImageTooLargeFilter` (imágenes sobre 5 MB, con su mensaje propio)                                                                                                                                                                                                                                                                                                        |                                                                          |
| `LOGIN_LOCKED`      | 429    | `LoginAttemptsService` tras 5 intentos fallidos de contraseña (15 min)                                                                                                                                                                                                                                                                                                                                             | `retryAfterSeconds` y cabecera `Retry-After` con los segundos que faltan |
| `VALIDATION_FAILED` | 400    | `validationExceptionFactory` (`src/common/http/validation-exception.factory.ts`), usado por el `ValidationPipe` global en `main.ts`                                                                                                                                                                                                                                                                                | `fields: [{ field, constraints[] }]`                                     |

`VALIDATION_FAILED`:

- `message` sigue siendo una lista (compatible con la UI anterior) pero con los textos por defecto de `class-validator` traducidos (`password: debe tener al menos 8 caracteres`). Los mensajes propios de cada DTO (`message:` en el decorador) pasan sin cambios.
- `fields[].field` es la ruta de la propiedad (`lines.0.quantity`) y `fields[].constraints` los nombres de `class-validator` (`isEmail`, `minLength`, `isUuid`, `whitelistValidation`...), para que la UI muestre el error junto al campo.
- Nunca se devuelve el valor recibido.

## Códigos de dominio (sala, leads, caja, propina, pedidos)

| Código                          | Estado | Dónde                                                                                                                                                                                   | Campos extra        |
| ------------------------------- | ------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------- |
| `TABLE_NOT_FOUND`               | 404    | `PATCH`, `POST rotate-qr` y `DELETE /floor/tables/:tableId`; `POST .../move` con una mesa destino inexistente o de otra sucursal                                                                                                                           |                     |
| `TABLE_VIRTUAL`                 | 400    | las mismas rutas sobre la mesa virtual y `move` con la mesa de mostrador como destino                                                                                                                                              |                     |
| `TABLE_CODE_TAKEN`              | 409    | `PATCH /floor/tables/:tableId` con un código repetido en la sucursal (sin distinguir mayúsculas)                                                                                        |                     |
| `TABLE_CODE_RESERVED`           | 400    | código `MOSTRADOR`                                                                                                                                                                      |                     |
| `TABLE_HAS_ACTIVE_SESSION`      | 409    | deshabilitar o cambiar el código con una cuenta abierta                                                                                                                                 |                     |
| `TABLE_HAS_HISTORY`             | 409    | `DELETE` de una mesa que ya tuvo cuentas                                                                                                                                                |                     |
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
| `PAYMENT_IN_PROGRESS`           | 409    | `merge` con un intento de pago `PENDING` de los últimos 15 minutos en cualquiera de las cuentas                                                                                         |                     |
| `PRINT_NOTICE_NOT_REPRINTABLE`  | 409    | reimprimir una hoja de aviso de cambio de mesa (doc 48)                                                                                                                                 |                     |
| `LEAD_NOT_FOUND`                | 404    | `PATCH /leads/:leadId`                                                                                                                                                                  |                     |
| `CASH_OUT_EXCEEDS_DRAWER`       | 409    | `POST cash-movements` con un CASH_OUT mayor al efectivo esperado                                                                                                                        | `available` (pesos) |
| `CASH_SESSION_ROLE_CANNOT_OPEN` | 409    | cobro en efectivo con `requireOpenCashSession` por un rol que no puede abrir caja                                                                                                       |                     |
| `BRANCH_QUOTA_REACHED`          | 403    | `POST /branches` cuando el restaurante ya usa todo su cupo de sucursales (el aumento lo hace la plataforma con `PATCH /restaurants/:id`), doc 05                                       |                     |
| `BRANCH_QUOTA_BELOW_COUNT`      | 400    | `PATCH /restaurants/:id` con un `branchQuota` menor que las sucursales existentes (activas e inactivas), doc 05                                                                        | `branchCount`       |
| `TIP_CONFIG_UNAVAILABLE`        | 503    | `PATCH /branches/:id` con `tipDefaultPercent` o `tipPresets` antes de aplicar la migración de propina                                                                                   |                     |
| `ORDER_IDEMPOTENCY_KEY_INVALID` | 400    | `POST /orders` y `POST /qr/tables/:qrToken/orders` con un `Idempotency-Key` que no son 8 a 100 caracteres `[A-Za-z0-9._:-]` (doc 11)                                                    |                     |
| `IDEMPOTENCY_KEY_REUSED`        | 409    | las mismas rutas de pedidos con una clave ya usada por otro pedido o por otra sesión de mesa (staff) u otra mesa (QR) de la sucursal (doc 11); también `POST terminal-charges` (doc 49) |                     |
| `MENU_PUBLISH_CONFLICT`         | 409    | `POST /menus/:menuId/publish` cuando otra publicación ganó la carrera o la carta ya no es borrador al entrar a la transacción (doc 10)                                                  |                     |
| `IMAGE_TYPE_UNSUPPORTED`        | 400    | subir imagen de item u opción de modificador cuyo contenido no es JPEG, PNG ni WEBP (se revisa la firma del archivo, no el nombre; GIF no se acepta) (doc 10)                           |                     |
| `IMAGE_INVALID`                 | 400    | las mismas rutas con una imagen dañada o incompleta que `sharp` no puede decodificar (doc 10)                                                                                           |                     |
| `IMAGE_DIMENSIONS_TOO_LARGE`    | 400    | las mismas rutas con una imagen de más de 40 millones de píxeles (doc 10)                                                                                                               |                     |

## Reglas para errores nuevos

- Condiciones que la UI debe distinguir: `new XException({ code: 'MI_CODIGO', message: 'Texto en español con tildes.' })`.
- Valores interpolados en campos extra (`{ code, min, itemName }`), no dentro del texto.
- No usar `500` para condiciones esperadas.
- Los códigos nuevos deben tener su traducción en `messages/es.json` y `messages/en.json` (`ApiErrors.codes`).

## Pendiente

Ya tienen código el login (`INVALID_CREDENTIALS`, `PIN_INVALID`, `PIN_LOCKED` con `retryAfterSeconds` y la cabecera `Retry-After`; falta `attemptsRemaining` en el PIN) y los flujos de caja, descuentos y reembolsos. Quedan excepciones sin `code` en el resto de auth, staff, branches, card-terminals, printing, payments y billing. Se migran por módulo, empezando por las que ve más gente. Mientras no tengan código, la UI muestra el texto en español solo en `es` y una frase genérica por estado en `en`.

## Textos que el backend escribe fuera de los errores

- Cabeceras de CSV con tildes; los valores de estado, rol, motivo y origen salen como etiquetas en español (`src/modules/reports/application/report-labels.ts`). El JSON de los reportes sigue entregando los códigos.
- Nombres de archivo de los CSV en español (`cuentas-abandonadas_...`, `ventas-por-dia-semana_...`).
- Notificaciones push: texto en español con tildes más `data.type` y `data.orderId` para que un cliente pueda localizar. Hoy no hay idioma por dispositivo.
- `Sin asignar` y `QR/Online` (`CAJA_UNASSIGNED_LABEL`, `CAJA_ONLINE_LABEL`) siguen viajando como texto en el JSON de reportes; la UI puede traducir esos dos valores exactos.
