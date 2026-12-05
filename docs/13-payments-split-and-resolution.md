# Payments and Operational Resolution

## Objetivo

Este slice cierra los flujos operativos finales del MVP backend:

- split bill simple dentro de la misma cuenta
- entrega de ordenes listas
- cancelacion de ordenes antes o durante produccion
- resolucion de abandono o deuda por supervisor o caja

## Endpoints split bill

### Staff

- `POST /api/v1/payments/bills/:billId/splits`
- `GET /api/v1/payments/bills/:billId/splits/current`

### QR publico

- `GET /api/v1/qr/split-participants/:participantToken`: detalle y contexto de la parte (ver "Detalle del participante")
- `POST /api/v1/qr/split-participants/:participantToken/pay`: cobro con pasarela embebida (Mercado Pago)
- `POST /api/v1/qr/split-participants/:participantToken/pay/redirect`: cobro con pasarela de redirección (Transbank)

## Endpoints orders (staff)

- `POST /api/v1/orders/:orderId/deliver`
- `POST /api/v1/orders/:orderId/cancel`

## Endpoints floor (staff)

- `POST /api/v1/floor/table-sessions/:tableSessionId/abandon`

## Reglas activas

### Split bill simple

- solo si la sucursal tiene `splitBillEnabled`
- la cuenta debe estar `OPEN` o `PARTIALLY_PAID` con saldo pendiente
- solo un split activo por cuenta
- modo `BY_AMOUNT`: la suma de las partes debe coincidir exactamente con el saldo pendiente
- cada participante recibe un `participantToken` para pagar su parte desde QR
- el pago del participante liquida su parte asignada restante mas propina opcional
- el split y sus participantes avanzan a `PARTIALLY_PAID` o `PAID` segun corresponda

### Detalle del participante (`GET /api/v1/qr/split-participants/:participantToken`)

Endpoint público, sin JWT: el `participantToken` que entrega el personal en el enlace `/split/<token>` identifica la parte. Un token inexistente responde 404 (`El participante del split indicado no existe.`). La respuesta (`BillSplitParticipantDetailResponseDto`) trae todo lo que necesita la página pública de pago, sin otra llamada:

| Campo | Descripción |
| --- | --- |
| `participantId`, `displayName` | Id del participante y su nombre (`string \| null`) |
| `allocatedAmount`, `paidAmount`, `status` | Su parte, lo que ya pagó (strings) y su estado (`PENDING`, `PARTIALLY_PAID`, `PAID`, `FAILED`, `CANCELLED`) |
| `currency` | Moneda del restaurante (por ejemplo `CLP`) |
| `restaurantName`, `branchName` | Nombre del restaurante y de la sucursal |
| `tableLabel` | Código de la mesa (por ejemplo `M01`); `null` cuando la cuenta es de una mesa virtual de mostrador |
| `billStatus` | Estado de la cuenta (`BillStatus`) |
| `billTotal` | Total de la cuenta que se está dividiendo |
| `groupPaidAmount` | Lo ya pagado de la cuenta completa: `billTotal` menos el saldo, nunca menor que 0 |
| `payableAmount` | Lo que puede pagar ahora (ver abajo) |
| `outOfSync` | `true` si la cuenta cambió después de dividirla (ver abajo) |
| `paidAt` | Fecha y hora (ISO) del último pago aprobado del participante; `null` mientras no tiene pagos |
| `tipAmount` | Suma de las propinas de sus pagos aprobados en CLP (`"0"` sin pagos) |
| `paymentReference` | Referencia del último pago aprobado solo cuando el proveedor es `MERCADO_PAGO`; `null` en `MANUAL`, `TRANSBANK` y sin pagos |
| `receiptCode` | Últimos 8 caracteres del id del último pago aprobado (misma convención `slice(-8)` que el panel de reembolsos del personal); `null` sin pagos |
| `options[]` | Pasarelas disponibles para pagar (ver abajo) |
| `tipDefaultPercent`, `tipPresets` | Propina sugerida y botones de propina de la sucursal, los mismos valores que `GET /qr/tables/:qrToken/payment-config`; se omiten mientras el servidor no tenga la configuración de propina |

- `payableAmount` es `min(parte pendiente, saldo de la cuenta)`. La parte pendiente es `allocatedAmount - paidAmount` (nunca menor que 0) solo si el participante está en `PENDING`, `PARTIALLY_PAID` o `FAILED`; en `PAID` o `CANCELLED` es 0.
- `outOfSync` es `true` cuando la parte pendiente supera el saldo real de la cuenta (la cuenta cambió después de dividirla). El pago se rechaza con 409 `SPLIT_OUT_OF_SYNC` (trae `remainingAmount`) y hay que pedir un enlace nuevo al personal.
- `options[]` son las cuentas de pasarela `CONNECTED` del restaurante, ordenadas por `displayPriority` descendente, luego `connectedAt` y `id`. Cada opción trae `provider`, `checkoutMode` (`embedded` o `redirect`), `publicKey` (solo en las embebidas), `environment` e `isPreferred` (la primera de la lista). Una pasarela embebida sin llave pública se omite. Si no queda ninguna, el arreglo va vacío y solo se puede pagar con el personal. Tiene la misma forma que `GET /qr/tables/:qrToken/payment-config` (se arma con `buildPaymentOptions`): una opción `embedded` se cobra con `POST .../pay` y una `redirect`, con `POST .../pay/redirect`.
- Comprobante: `paidAt`, `tipAmount`, `paymentReference` y `receiptCode` salen de los pagos `PAID` del participante, leídos en la misma sentencia que el participante (`relationLoadStrategy: 'join'`), ordenados por `paidAt` descendente con los nulos al final y desempate por `id`, con una cota defensiva de 50 filas. `paidAt`, `receiptCode` y `paymentReference` salen del primero; `tipAmount` suma todos (un participante puede tener más de un pago aprobado). `paymentReference` nunca expone el `token_ws` de Webpay (en Transbank `providerReference` es ese token, que autoriza `POST transbank/return`) ni las referencias internas de los pagos manuales. No incluye datos de otros participantes ni ids completos.
- Pago de un participante que ya completó su parte o fue cancelado: `POST .../pay` y `POST .../pay/redirect` responden `409` con `code: 'PARTICIPANT_NOT_PAYABLE'` y el mensaje `Este participante ya completó su pago o fue cancelado.` en los cuatro sitios donde se detecta (comprobación previa y reclamo optimista de `pay-bill-split-participant.service.ts`, `reserve-payment-attempt.ts` y `start-redirect-payment.service.ts`). Si el reclamo se pierde después del cobro (carrera de dos pagos con tarjeta), la compensación automática reembolsa el segundo cobro aprobado: el primer pago es el que vale. `PAYMENT_REJECTED` en estas rutas significa tarjeta rechazada. No hay `Idempotency-Key`: el doble pago lo cierran el reclamo del participante, la ventana de 30 s de `reserve-payment-attempt.ts` y la clave de idempotencia de Mercado Pago por intento.

### Entrega

- solo se puede entregar una orden en estado `READY`
- marca la orden y sus items activos como `DELIVERED`

### Cancelacion de orden

- antes de produccion (`DRAFT`, `AWAITING_PAYMENT`, `PAYMENT_FAILED`): cualquier staff operativo puede cancelar
- en produccion: solo `ADMIN` o `SUPERVISOR`; revierte bill items abiertos, recalcula la cuenta y cancela tickets
- ordenes prepagadas en produccion no se anulan desde aqui (requieren reembolso)

### Abandono o deuda

- solo `ADMIN`, `SUPERVISOR` o `CASHIER`
- requiere motivo obligatorio
- la sesion y la cuenta pasan a `ABANDONED` aunque quede saldo pendiente
- la mesa vuelve a `AVAILABLE`

## Consumo frontend

`sazono-ui` ya tiene UI real para split bill y abandono: division desde
Floor Console (`widgets/floor-console/ui/split-bill-dialog.tsx`, con
verificacion de `splitBillEnabled` antes de mostrar el boton) y pago de cada
participante en una pagina publica nueva (`widgets/split-payment`, ruta
`/[locale]/split?token=`, consume el `GET /qr/split-participants/:token`
agregado para esto). Abandono tiene su propio dialog con motivo obligatorio
(`widgets/floor-console/ui/abandon-session-dialog.tsx`). Ver doc frontend 07
para el detalle.

Pasarelas en el pago del participante: el detalle del participante lista en
`options[]` todas las pasarelas conectadas (Mercado Pago embebido y
Transbank por redirección) y el cobro con redirección es
`POST split-participants/:token/pay/redirect`. El gap que describía este
párrafo (el detalle resolvía solo Mercado Pago) está resuelto en el backend;
la matriz de capacidad está en `docs/24-pagos-vision-general.md`.

## Definition of Done alcanzada

Con este slice el backend MVP cubre el flujo completo:

1. carta publicada
2. mesa abierta
3. pedidos QR y mesero
4. tickets por estacion
5. pagos totales, parciales y split
6. cierre manual o abandono de mesa
