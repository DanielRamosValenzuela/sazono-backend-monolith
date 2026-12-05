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
| `TABLE_NOT_FOUND`               | 404    | `PATCH`, `POST rotate-qr` y `DELETE /floor/tables/:tableId`                                                                                                                             |                     |
| `TABLE_VIRTUAL`                 | 400    | las mismas rutas sobre la mesa virtual                                                                                                                                                  |                     |
| `TABLE_CODE_TAKEN`              | 409    | `PATCH /floor/tables/:tableId` con un código repetido en la sucursal (sin distinguir mayúsculas)                                                                                        |                     |
| `TABLE_CODE_RESERVED`           | 400    | código `MOSTRADOR`                                                                                                                                                                      |                     |
| `TABLE_HAS_ACTIVE_SESSION`      | 409    | deshabilitar o cambiar el código con una cuenta abierta                                                                                                                                 |                     |
| `TABLE_HAS_HISTORY`             | 409    | `DELETE` de una mesa que ya tuvo cuentas                                                                                                                                                |                     |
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
