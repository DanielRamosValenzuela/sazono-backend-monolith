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
- `GET /api/v1/qr/tables/:qrToken/bill/items`, `GET /api/v1/qr/tables/:qrToken/bill/splits/current`, `POST /api/v1/qr/tables/:qrToken/bill/splits` y `POST /api/v1/qr/tables/:qrToken/bill/splits/current/cancel`: división iniciada por el comensal (ver "División iniciada por el comensal")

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

### División iniciada por el comensal

Desde la carta QR cualquier comensal puede dividir la cuenta sin esperar al personal. La división usa el mismo motor y las mismas tablas que la del personal (`bill_splits`, `bill_split_participants`) y el pago de cada parte no cambia: `POST /qr/split-participants/:participantToken/pay` y `/pay/redirect`. Lo nuevo es crear, leer y cancelar la división desde el QR de la mesa y reservar productos para que dos personas no paguen lo mismo.

Endpoints públicos (solo el `qrToken` de la mesa como credencial):

| Método y ruta | Uso | Límite por IP |
| --- | --- | --- |
| `GET /api/v1/qr/tables/:qrToken/bill` | Suma `splitBillEnabled` (`true` solo si la sucursal tiene ajustes y `splitBillEnabled`) y `activeSplit` (`null` o `{ billSplitId, status, splitMode, createdBySource, participantCount, paidCount }`) | el global |
| `GET /api/v1/qr/tables/:qrToken/bill/items` | `{ billId, billRemainingAmount, items[] }` con `billItemId`, `description`, `quantity`, `availableQuantity` y `amountByQuantity[]` (monto CLP de elegir 1, 2, ... unidades); máximo 300 líneas | 60 por minuto |
| `GET /api/v1/qr/tables/:qrToken/bill/splits/current` | La división activa con `participantToken` solo en partes pagables (`PENDING`, `PARTIALLY_PAID`, `FAILED`) o `null` | 120 por minuto |
| `POST /api/v1/qr/tables/:qrToken/bill/splits` | Crea la división (201); cabecera opcional `Idempotency-Key` | 10 por minuto |
| `POST /api/v1/qr/tables/:qrToken/bill/splits/current/cancel` | Cancela la división activa creada por un comensal (200) | 10 por minuto |
| `GET /api/v1/qr/split-participants/:participantToken` | Suma `splitMode` e `items[]` (`description`, `quantity`, `amount`; vacío salvo `BY_ITEM`) | el global |

Un `null` (sin cuenta o sin división activa) viaja como `200` con cuerpo vacío, igual que `GET /qr/tables/:qrToken/bill`: el cliente debe tratar un cuerpo vacío como `null`. Las dos lecturas con tokens y los dos `POST` responden `Cache-Control: private, no-store`. Con una mesa virtual (mostrador), un QR deshabilitado o inexistente las cuatro rutas responden 404 igual que el resto de las rutas QR.

Cuerpo de creación (estricto: los tipos se validan sobre el valor crudo, así que `"3"` o `"false"` responden 400 `VALIDATION_FAILED`):

- `mode: "EQUAL"` con `people` entero de 2 a 10: parte la cuenta en partes iguales (`BillSplitMode.BY_AMOUNT`). Cada parte lleva `floor(saldo / personas)` y las primeras `saldo - base * personas` partes llevan un peso más; la última parte absorbe cualquier fracción, así que la suma es exactamente el saldo bloqueado.
- `mode: "ITEMS"` con `items[]` de 1 a 50 pares `{ billItemId, quantity }` (cantidad 1 a 99): crea la parte 0 con los productos elegidos (`BillSplitMode.BY_ITEM`, sus montos congelados) y, si queda saldo, una parte `Resto` con lo demás. Si lo elegido cubre todo el saldo crea una sola parte.
- `replaceActive` (opcional, `false` por defecto): reemplaza la división activa si la creó un comensal.
- `items` con `EQUAL` o `people` con `ITEMS` responden 400 `VALIDATION_FAILED`; un `billItemId` repetido responde 400 `SPLIT_ITEMS_INVALID`.

Reglas:

- Solo con `splitBillEnabled` en la sucursal (sin fila de ajustes cuenta como apagado) y con la cuenta `OPEN` o `PARTIALLY_PAID` con saldo. El backend no exige una pasarela conectada: la UI oculta las acciones cuando `payment-config` no trae opciones.
- Mínimo `DINER_SPLIT_MIN_SHARE` = 500 CLP por parte pagable, máximo `DINER_SPLIT_MAX_PEOPLE` = 10 personas y máximo `DINER_SPLIT_MAX_PER_BILL` = 30 divisiones creadas por comensales por cuenta en cualquier estado (`bill-split-allocation.ts`). En `ITEMS` el resto también debe ser 0 o al menos 500.
- Una sola división activa por cuenta (`bill_splits_one_active_per_bill_idx`). El comensal solo cancela o reemplaza las divisiones con `created_by_source = DINER`; las del personal solo las cancela el personal (`POST /payments/bills/:billId/splits/current/cancel`, ADMIN, SUPERVISOR o CASHIER).
- Reemplazar o cancelar se bloquea con 409 `SPLIT_PAYMENT_PENDING` mientras haya un intento `PENDING` con `providerReference` de los últimos 15 minutos (`PAYMENT_IN_PROGRESS_WINDOW_MS`), mismo helper (`assertNoSplitPaymentInProgress`) que el cancelar del personal.
- Las partes pagadas se conservan; solo se cancelan las que no se han pagado (`cancelUnpaidSplitShares`).
- Reservas: cada producto elegido queda en `bill_split_participant_items` con cantidad y monto congelado. Cuenta como reservado mientras la parte no esté `CANCELLED` (`PENDING`, `PARTIALLY_PAID`, `FAILED` y `PAID`), así que cancelar libera solo. `availableQuantity = quantity - reservado`; `availableAmount = max(0, total - descuento - reservado)` (un descuento aplicado después de reservar nunca produce montos negativos) y la última unidad toma todo el monto disponible para que la suma de las partes calce al peso. Solo se ofrecen líneas `OPEN` sin reembolsos.
- Idempotencia: `Idempotency-Key` (8 a 100 caracteres `[A-Za-z0-9._:-]`, `bill_splits.idempotency_key` con índice único `(bill_id, idempotency_key)`). La misma clave con el mismo cuerpo devuelve la división ya creada sin insertar otra; con otro modo, otro número de personas u otros productos responde 409 `SPLIT_IDEMPOTENCY_KEY_REUSED`.
- Pago parcial libre: con una división activa, `POST /qr/tables/:qrToken/bill/payments` y `/bill/payments/redirect` con un monto menor al saldo responden 409 `SPLIT_ACTIVE_PARTIAL_BLOCKED` antes de cobrar. Pagar el saldo completo sigue permitido y cancela las partes sin pagar (regla C028, `reconcileBillSplit`). El pago completo por redirección (Webpay) ahora también reconcilia en `finalizeBillApproved`.
- Si la cuenta cambia (más productos, descuento, pago parcial del personal) las partes sin pagar se cancelan solas y `GET .../bill/splits/current` responde `null`; la UI ofrece volver a dividir.

Orden de bloqueo y transacciones: crear y cancelar toman primero la fila de la cuenta (`lockAndReadBill` / `lockBill`, `FOR NO KEY UPDATE`) y leen estado y saldo de esa fila; nunca se bloquea un participante antes que la cuenta. El reemplazo (cancelar y crear) ocurre en la misma transacción. Las validaciones que no necesitan bloqueo (sesión, cuenta, `splitBillEnabled`, forma del cuerpo) corren antes. Un `P2002` aborta la transacción en Postgres, por eso se captura fuera de `prisma.$transaction` y recién ahí se relee con el cliente normal (replay por clave o `SPLIT_ALREADY_ACTIVE`).

Personal: `GET /billing/branches/:branchId/open-bills` (ADMIN, SUPERVISOR, CASHIER) y `GET /billing/table-sessions/:tableSessionId/current-bill` (también WAITER) traen `activeSplit` con la misma forma que el resumen del comensal; es `null` si la cuenta no está `OPEN` ni `PARTIALLY_PAID`, aunque quede una división huérfana. Ambas consultas fijan `relationLoadStrategy: "join"` de forma explícita. Medido contando las sentencias del driver `pg` contra la QA: `open-bills` y `current-bill` quedan en 1 statement con y sin la división (antes y después; el valor por defecto de Prisma 7 ya es join), `GET .../bill` y `splits/current` en 1, `bill/items` en 2 (sesión con cuenta y líneas con reservas) y el detalle del participante en 2 (incluye la lectura de propina existente). Las respuestas de crear y leer la división del personal agregan `createdBySource` (`STAFF` o `DINER`).

Auditoría (misma transacción, actor y rol nulos, `ip` y `userAgent` de la solicitud, nunca un `participantToken`): `BILL_SPLIT_CREATED_BY_DINER` (`after`: `billId`, `mode`, `participantCount`, `amounts`, `items`, `origin: "DINER"`), `BILL_SPLIT_REPLACED_BY_DINER` (`previousSplitId`, `splitId`) y `BILL_SPLIT_CANCELLED_BY_DINER`.

Riesgos conocidos:

- El QR de la mesa es la única credencial: quien lo tenga puede crear, cancelar o reemplazar divisiones del comensal mientras la cuenta tenga saldo. Lo acotan los límites por IP, el tope de 30 por cuenta, que no toca divisiones del personal ni mueve dinero y la auditoría; el personal siempre puede dividir y cancelar.
- Un comensal puede reemplazar la parte sin pagar de otro en el modo productos. Con redirección el intento pendiente lo bloquea 15 minutos; con tarjeta embebida el cobro y el registro están separados por segundos y, si la parte se anuló entre ambos, la compensación existente reembolsa el cobro.
- Si el personal reembolsa el pago de una parte pagada, sus productos reservados no se liberan automáticamente.
- El mínimo de 500 CLP es una constante adoptada sin confirmar con los mínimos de Mercado Pago o Transbank.
- El webhook de Mercado Pago (`finalizeFromWebhook`) no reconcilia divisiones: una división puede quedar `OPEN` en una cuenta ya pagada hasta limpiarse a mano; `activeSplit` y `splits/current` la ocultan si la cuenta no está `OPEN` ni `PARTIALLY_PAID`.
- Crear una división toma unos 10 a 12 statements bajo el bloqueo de la cuenta (unos 2,5 s desde la QA remota, milisegundos en producción) y bloquea los pagos de esa cuenta durante ese tiempo.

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
