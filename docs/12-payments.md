# Payments

## Objetivo

Este slice cierra el ciclo comercial de la mesa:

- prepago de ordenes QR con reintento ante fallo
- pago total o parcial de la cuenta abierta desde QR
- registro de pagos por caja, supervisor o admin
- propina opcional en todos los flujos
- sesion `PAYMENT_COMPLETED` al saldar la cuenta, sin cierre automatico de mesa

## Endpoints publicos QR

- `POST /api/v1/qr/tables/:qrToken/orders/:orderId/pay`
- `POST /api/v1/qr/tables/:qrToken/bill/payments`

## Endpoints staff

- `POST /api/v1/payments/bills/:billId` (roles `ADMIN`, `SUPERVISOR`, `CASHIER`)
- `GET /api/v1/payments/bills/:billId` (ademas `WAITER`, para consultar)
- `POST /api/v1/payments/bills/:billId/splits`
- `GET /api/v1/payments/bills/:billId/splits/current`

## Endpoints publicos QR (pagos)

- `POST /api/v1/qr/tables/:qrToken/orders/:orderId/pay`
- `POST /api/v1/qr/tables/:qrToken/bill/payments`
- `POST /api/v1/qr/split-participants/:participantToken/pay`

## Proveedor de pago

Nota (2026-07-27): esta seccion describe el MVP original de un solo
adapter manual. Desde la integracion de Mercado Pago Chile (Checkout API,
marketplace no custodial via OAuth por restaurante) y despues Transbank
Webpay (conexion manual, redireccion), el cobro real pasa por
`ChargePaymentService`, que decide entre el registro manual
(`OFFLINE_PAYMENT_RECORDER`, canal `STAFF_OFFLINE`) y las pasarelas
conectadas del restaurante (`PAYMENT_GATEWAY_RESOLVER`, canal `QR_ONLINE`,
puede resolver mas de una a la vez). El detalle completo vive en doc 23
(`23-arquitectura-multi-proveedor-de-pago.md`, arquitectura general) y doc
21/doc 22 (especifico de cada proveedor); `src/modules/payments/README.md`
sigue siendo la referencia linea a linea de cada endpoint. El resto de esta
pagina (reglas de negocio de prepago QR, split, invariantes) sigue vigente.

## Proveedor de pago (MVP original, historico)

Diseño original antes de Mercado Pago: el cobro estaba aislado detras de un
unico puerto `PAYMENT_PROVIDER` con un solo adapter manual
(`ManualPaymentProviderAdapter`) que aprobaba de inmediato.

Ese puerto y ese adapter ya no existen en el codigo: fueron reemplazados por
`PAYMENT_GATEWAY_RESOLVER` (resuelve la cuenta Mercado Pago conectada del
restaurante, canal `QR_ONLINE`) y `OFFLINE_PAYMENT_RECORDER`
(`OfflinePaymentRecorderAdapter`, canal `STAFF_OFFLINE`), descritos en la
seccion anterior. Los casos de uso, las reglas de negocio y los contratos
HTTP no cambiaron con la migracion.

## Reglas activas

### Prepago de orden QR

- la orden debe estar `AWAITING_PAYMENT` o `PAYMENT_FAILED` y pertenecer a la mesa del `qrToken`
- se crea un `payment_attempt` por cada intento de cobro
- si el proveedor rechaza: attempt `FAILED` con motivo, orden `PAYMENT_FAILED`, y el cliente reintenta con el mismo endpoint sin perder el pedido
- si aprueba, en una sola transaccion: attempt `SUCCEEDED`, se crea el `payment`, se cargan los items a la `Bill`, se asienta el pago y se generan los tickets por estacion; la orden pasa a `ROUTED`
- doble pago protegido: dentro de la transaccion se revalida el estado de la orden

### Pago de cuenta abierta

- la cuenta debe estar `OPEN` o `PARTIALLY_PAID`
- el monto debe ser mayor a cero y no superar el saldo pendiente
- la propina se suma al total de la cuenta y se paga en el mismo movimiento
- pagos parciales dejan la cuenta `PARTIALLY_PAID`
- al saldar la cuenta queda `PAID` y la sesion pasa a `PAYMENT_COMPLETED`

### Split bill simple

- requiere `splitBillEnabled` en la sucursal
- solo un split activo por cuenta
- modo `BY_AMOUNT`: las partes deben sumar exactamente el saldo pendiente
- cada participante recibe un `participantToken` para pagar su parte desde QR
- ver doc 13 para entrega, cancelacion y abandono

### Invariantes protegidas

- la mesa nunca se cierra automaticamente: `PAYMENT_COMPLETED` sigue siendo una sesion activa y el cierre es manual (`floor`)
- un cargo nuevo sobre una sesion ya pagada la devuelve a `OPEN`
- QR no entra a produccion sin pago aprobado

## Salud de cobros (integridad)

`bills.remaining_amount` es un valor derivado que solo mantiene el codigo de la
aplicacion. `CheckPaymentIntegrityService` lo contrasta con los pagos y revisa
otros tres invariantes, solo lectura:

| Codigo | Que detecta |
| --- | --- |
| `BILL_REMAINING_MISMATCH` | `remaining_amount <> total_amount - SUM(payments PAID)` |
| `PAYMENT_REFUND_EXCEEDS_AMOUNT` | `refunded_amount > amount` o `refunded_tip_amount > tip_amount` en un pago |
| `APPROVED_TERMINAL_CHARGE_WITHOUT_PAYMENT` | cobro de terminal `APPROVED` sin `payment_id` (tras 5 min de gracia) |
| `STALE_PENDING_MANUAL_ATTEMPT` | `payment_attempts` `MANUAL` en `PENDING` por mas de 15 min |

- `GET /api/v1/payments/integrity?days=30` (rol ADMIN, 10 por minuto): devuelve
  `{ checkedAt, windowDays, ok, findings[{ code, count, sampleIds[] }] }` solo
  del restaurante del token; `days` va de 1 a 366 y revisa las filas modificadas
  en esa ventana.
  - Sin `days` revisa 30 días. Un `days` fuera de 1 a 366 responde 400. Exige un
    rol `ADMIN` activo en al menos una sucursal (si no, 403 `Debes tener al menos un
    rol ADMIN para ver la salud de los cobros.`), pero revisa todo el restaurante.
  - `findings` trae siempre las cuatro verificaciones, en el orden de la tabla.
    `count` es el total de filas que incumplen y `sampleIds` hasta 10 ids de
    ejemplo (los más recientes primero) para buscarlos en la base. `ok` es `true`
    cuando todos los `count` son 0.
  - La ventana se mide sobre la última modificación de la cuenta, el pago o el
    cobro de terminal, y sobre la fecha de creación del intento de pago.
- `PaymentsMaintenanceScheduler` (cada 6 h, todos los restaurantes, ventana de 2
  dias) escribe un `error` con el marcador `payment_integrity_violation: <codigo>
  count=<n> sample=<ids>` por cada invariante violado; una alerta sobre ese texto
  basta para enterarse. En la misma pasada borra los eventos de webhook de pago
  vencidos (procesados sin error con más de 90 días, o de cualquier estado con más
  de 180). Queda apagado con `NODE_ENV=test` o `PAYMENTS_MAINTENANCE_ENABLED=false`
  (doc 55).
- Datos historicos conocidos en QA, anteriores a la ventana y por eso no
  alertan: las cuentas `3ba28db4-dbd1-483c-bc7c-7034279a0f65` y
  `69635056-7b78-4d4d-82f7-0678e9a80e12` (total 9000, pagos PAID por 13500, de
  una carrera de pagos concurrentes de agosto 2026). Las filas financieras son
  inmutables, no se corrigen.

## Lo que falta despues

- reembolsos y anulaciones con impacto financiero en ordenes prepagadas
- application_fee de plataforma (reservado en el puerto, todavia sin activar)
- reconciliacion completa desde el webhook para el caso raro de un intento
  que quedo `PENDING` de una orden QR o un split participant (hoy el webhook
  finaliza el pago y el saldo de la cuenta, pero no re-ejecuta el ruteo a
  cocina ni la actualizacion del split; ver `src/modules/payments/README.md`)
- ~~split bill no ofrece Transbank~~: resuelto 2026-10-06, el detalle del participante devuelve `options[]` (ver `docs/24-pagos-vision-general.md`).
