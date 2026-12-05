# Orders and Kitchen

## Objetivo

Este slice conecta la carta publicada con la operacion real de la mesa:

- ordenes pospago de mesero que entran directo a produccion
- ordenes prepago QR que esperan aprobacion de pago
- lectura publica de carta y ordenes por `qrToken`
- tickets por estacion para cocina y barra
- avance de estados de produccion con sincronizacion de orden e items

## Endpoints staff

- `POST /api/v1/orders` — acepta el header opcional `Idempotency-Key` (ver "Idempotencia de órdenes")
- `GET /api/v1/orders?tableSessionId=<TABLE_SESSION_ID>`
- `GET /api/v1/orders/branch-ready-summary?branchId=<BRANCH_ID>` — registrado antes de `GET /orders/:orderId` en el controller para no chocar con la ruta parametrizada
- `GET /api/v1/orders/:orderId`
- `POST /api/v1/orders/:orderId/deliver` (cuerpo opcional `{ stationTicketIds }` para entrega parcial)
- `GET /api/v1/kitchen/station-tickets?branchId=<BRANCH_ID>`
- `POST /api/v1/kitchen/station-tickets/:stationTicketId/status`
- `POST /api/v1/kitchen/station-tickets/:stationTicketId/report` (`ADMIN`, `SUPERVISOR`, `KITCHEN`, `BAR`)

## Endpoints publicos QR

- `GET /api/v1/qr/tables/:qrToken/menu`
- `POST /api/v1/qr/tables/:qrToken/orders` — también acepta `Idempotency-Key`; hasta 30 líneas por pedido (31 responde 400; el pedido de staff admite hasta 50)
- `GET /api/v1/qr/tables/:qrToken/orders`

## Reglas activas

### Orden de mesero (pospago)

- requiere sesion de mesa activa
- los items deben pertenecer a la carta publicada de la sucursal, con categoria activa, item disponible y estacion activa
- se snapshotea nombre y precio del item al momento de ordenar
- cada item puede llevar `modifierOptionIds?: string[]` (`CreateOrderItemDto`, opcional); `orderable-menu-item-resolver.service.ts` valida la seleccion contra cada grupo de modificadores adjunto al item (`minSelect`/`maxSelect`/`isRequired`) y suma el `priceDelta` de cada opcion seleccionada al precio base. Sin `modifierOptionIds` el `priceSnapshot` es identico al de antes (verificado con test de no-regresion)
- se crean filas `OrderItemModifier` (snapshot de `name`/`priceDelta`) en la misma transaccion que crea el `OrderItem`; `OrderItemResponseDto` expone `modifiers: OrderItemModifierResponseDto[]`
- en la misma transaccion: se crean los `bill_items`, se recalculan totales de la `Bill` y se generan los `station_tickets` agrupados por estacion
- la orden nace `ROUTED`

### Orden QR (prepago)

- el endpoint es publico y se resuelve por `qrToken` de la mesa
- la sucursal debe tener `qrOrderingEnabled`
- si la mesa no tiene sesion activa, el pedido abre la `TableSession` (origen `QR`) y su `Bill`; esa sesion queda sin `guestCount` (el frontend muestra una etiqueta explicativa en vez de dejarlo en blanco, ver doc 20)
- la orden nace `AWAITING_PAYMENT`: no genera cargos en la cuenta ni tickets hasta que payments apruebe el pago
- el cliente puede consultar sus ordenes de la sesion activa con el mismo `qrToken`
- tambien soporta `modifierOptionIds` por item, con la misma validacion y snapshot que la orden de mesero (mismo `orderable-menu-item-resolver.service.ts`); `create-qr-order.service.ts` crea los `order_items` con un loop de `orderItem.create` individuales (antes `createMany`), necesario para poder anidar la creacion de sus modificadores por item

### Idempotencia de órdenes (header `Idempotency-Key`)

`POST /api/v1/orders` (staff) y `POST /api/v1/qr/tables/:qrToken/orders` (público) aceptan el header opcional `Idempotency-Key`, para que un reintento tras un corte de red no cree una segunda orden. La UI lo envía en ambos flujos. Código: `src/modules/orders/application/order-idempotency.ts`, `create-waiter-order.service.ts` y `create-qr-order.service.ts`.

- **Formato**: de 8 a 100 caracteres `[A-Za-z0-9._:-]` (el mismo estilo que los cobros, descuentos y reembolsos). Si el header llega y no cumple (también vacío): 400 con `code: ORDER_IDEMPOTENCY_KEY_INVALID`. Se valida antes de leer la sesión o la mesa.
- **Unicidad**: la clave se guarda en `orders.idempotency_key` y el índice único `orders_branch_id_idempotency_key_key` sobre `(branch_id, idempotency_key)` (migración del doc 56) es el árbitro. El alcance es la sucursal, no la sesión: con una clave nueva por intento no hay choques entre sesiones, y en el flujo QR la repetición se encuentra aunque la sesión se haya cerrado entre el intento original y el reintento. Las órdenes sin clave guardan `NULL` y no chocan entre sí. La clave no se devuelve en la respuesta de la orden.
- **Repetición** (misma clave, misma sesión de mesa en staff o misma mesa en QR, mismo pedido): responde la orden ya creada con la misma forma y el mismo estado HTTP (201) que una creación nueva, tal como está ahora (su estado pudo avanzar o haberse anulado). No crea otra orden, ni otro ticket de cocina, ni otro cargo a la cuenta, ni vuelve a emitir el evento de orden creada. En staff exige además un rol de toma de pedidos en la sucursal de la orden (403 si no).
- **Mismo pedido** = misma firma: las notas de la orden y, por línea, producto, cantidad, notas y opciones de modificador. Las líneas y las opciones se comparan sin importar el orden y las notas sin espacios en los extremos. No hay columna de huella: la firma se reconstruye desde las filas guardadas, así que si el producto de una línea se borró después (`menu_item_id` nulo) una repetición ya no coincide y responde 409.
- **Conflicto**: la misma clave con otro pedido, o ya usada por una orden de otra sesión de mesa (staff) u otra mesa (QR) de la misma sucursal: 409 con `code: IDEMPOTENCY_KEY_REUSED`. En staff el choque con otra sesión se detecta al insertar, después de validar la sesión y los productos.
- **Concurrencia**: dos solicitudes simultáneas con la misma clave crean una sola orden. La que pierde recibe la violación del índice único (`P2002`), busca la orden ganadora por `(branchId, key)` y la devuelve como repetición, sin escribir nada; en QR esto ocurre dentro del mismo ciclo de reintentos que ya resolvía las carreras de apertura de sesión.
- **Orden de comprobaciones**: la repetición se resuelve antes de validar la sesión y los productos (en staff, en paralelo con la lectura de la sesión), por lo que funciona aunque la mesa se haya cerrado o la cuenta se haya pagado entre medio y no vuelve a validar la carta. En QR la mesa sigue debiendo existir y estar disponible (404) y la sucursal tener `qrOrderingEnabled` (400).
- **Sin header**: comportamiento anterior, cada llamada crea una orden.

Ver también `docs/50-contrato-de-errores-http.md` (forma del error) y `docs/56-migracion-endurecimiento-auditoria.md` (índice).

### Tickets de estacion

- transiciones validas: `PENDING -> IN_PROGRESS|CANCELLED`, `IN_PROGRESS -> READY|CANCELLED` (`StationTicketStatus` ya no tiene `ACCEPTED`, ver doc 17)
- cancelar un ticket requiere rol `ADMIN` o `SUPERVISOR`; repetir el mismo estado es idempotente (201 con el ticket actual, sin escribir ni auditar) y los 409 usan etiquetas en espanol
- cancelar un ticket de una orden pospago anula sus `bill_items` y recalcula la cuenta con `voidOrderItemsFromBill` (mismo helper que `POST /orders/:id/cancel`, toma primero el lock de la cuenta); si la cuenta ya cobro mas que el nuevo total responde 409 `REFUND_REQUIRED` y no escribe nada, y con productos reembolsados 409 `ORDER_HAS_REFUNDED_ITEMS`
- cancelar un ticket de una orden `PREPAID` (QR pagado en linea) solo descarta el ticket: la cuenta sigue cobrada, el ticket responde `refundRequired: true` y el reembolso se hace desde Caja
- si todos los tickets de la orden quedan cancelados la orden pasa a `CANCELLED`; si el resto ya estaba entregado pasa a `DELIVERED`
- un ticket cuyos items ya fueron entregados no se puede devolver (409)
- `POST /kitchen/station-tickets/:id/report { reason }` (3 a 250 caracteres) avisa por push a `ADMIN` y `SUPERVISOR` de un problema en un ticket `PENDING` o `IN_PROGRESS` y deja auditoria `STATION_TICKET_REPORTED`; no cancela ni toca la cuenta (cocina y barra no pueden cancelar)
- al avanzar un ticket se sincronizan los `station_ticket_items` y los `order_items`
- el estado comercial de la orden se recalcula desde sus tickets: todos listos -> `READY`, algunos listos -> `PARTIALLY_READY`, alguno en progreso -> `IN_PREPARATION`
- alérgenos y aviso de alergia (`GET /kitchen/station-tickets` y `POST /kitchen/station-tickets/:id/status`, incluida la rama ya aplicada): cada item trae `allergens: string[]` (códigos `GLUTEN`, `LACTOSE`, `NUTS`, `EGG`, `SEAFOOD` tomados de `menu_items.dietary_tags`, ordenados; `[]` si no hay o el plato fue eliminado) y cada ticket trae `allergyAlert: boolean`, siempre presentes
- `allergyAlert` es verdadero cuando `orders.notes` o la nota de algún plato del ticket coincide con palabras clave, sin distinguir tildes ni mayúsculas y solo al inicio de palabra: `alerg*`/`allerg*`, `anafila*`/`anaphyla*`, `celiac*`/`celiaq*`/`coeliac*`, `intoleran*`, `gluten`, `lactos*`. La nota del pedido marca todos sus tickets (cocina y barra); la nota de un plato solo marca el ticket de su estación. A propósito no disparan huevo, maní ni mariscos como palabras sueltas (aparecen como agregados): 'sin maní' sin la palabra alergia no activa el aviso. Es una ayuda, no un control médico

### Visibilidad en el tablero de cocina/barra

- `GET` de tickets de estacion (`list-station-tickets.service.ts`) filtra en la query (WHERE), sin migracion: un ticket `READY` solo se ve hasta `KITCHEN_READY_VISIBLE_MINUTES` (por defecto 10, entero 1..1440) despues de `completedAt`, que se escribe al pasar a `READY`; despues desaparece solo (el tablero hace polling)
- tickets no `READY` (pendientes, en progreso, cancelados) mas viejos que `KITCHEN_STALE_TICKET_HOURS` (por defecto 12, entero 1..720, medido desde `createdAt`) tambien se ocultan; siguen en la base de datos
- ordenes `DELIVERED` o `CANCELLED` nunca aparecen; la entrega por pago completo no cambia
- sin filtro `status` los tickets `CANCELLED` no se devuelven (`?status=CANCELLED` los sigue listando); la query usa `relationLoadStrategy: 'join'` con `select` y trae los trabajos de impresion en el mismo viaje (2 sentencias en vez de 10)
- ambas variables son opcionales y se validan en `validate-environment.ts`

### Entrega y notificacion de "listo"

- `POST /orders/:orderId/deliver` — marca la orden como `DELIVERED`. Roles permitidos: `ADMIN`, `SUPERVISOR`, `CASHIER`, `WAITER`, `KITCHEN`, `BAR` (`deliver-order.service.ts`; `WAITER`/`KITCHEN` se agregaron en la ronda de doc 17 y `BAR` en la auditoria 2026-12, igual que el resumen de listos). Si la orden ya estaba `DELIVERED` (por ejemplo la entrego antes la auto-entrega) devuelve la orden sin cambios (201) en vez de 409. Con `{ stationTicketIds }` y `BranchSettings.partialDeliveryEnabled` activo (por defecto true) entrega solo esas estaciones ya listas: sus items pasan a `DELIVERED` y la orden queda `PARTIALLY_READY` hasta que todo este entregado; con el flag apagado responde 409
- al marcar listo un ticket con entrega parcial activa y otras estaciones aun pendientes se envia el push "<etiqueta>: <estacion> listo para servir." (`station-ticket-ready.listener.ts`); sin entrega parcial el push sale solo cuando todas las estaciones estan listas, y tambien cuando una cancelacion deja la orden en `READY`
- `GET /orders/branch-ready-summary?branchId=` — por cada `TableSession` activa de la sucursal devuelve `{ tableSessionId, tableId, tableCode, isCounter, ticketNumber, customerLabel, openedByStaffUserId, assignedStaffUserId, readyUndeliveredCount }` (cantidad de ordenes en `READY` sin entregar; con entrega parcial activa tambien cuenta las `PARTIALLY_READY` que tienen items listos), en una sola query agregada. Roles: `ADMIN`, `SUPERVISOR`, `WAITER`, `CASHIER`, `KITCHEN`, `BAR`. `openedByStaffUserId` es un campo de `TableSession` que ya existia en el schema pero no se exponia en ningun DTO de respuesta; este endpoint es el primero en exponerlo (el frontend lo usa para el filtro "mis mesas")
- la auto-entrega (auditoria 2026-12, C188) ya no ocurre dentro del GET: `GET /orders/branch-ready-summary` es de solo lectura (lee `branch_settings` y las ordenes en paralelo y omite las ordenes `READY` que ya cumplieron el plazo). `auto-deliver-ready-orders.service.ts` + `auto-deliver-ready-orders.scheduler.ts` (cada 30 s, sin solaparse) pasan a `DELIVERED` (orden + items no cancelados, una transaccion por orden con guarda `status = READY`) toda orden `READY` de una sucursal con `BranchSettings.autoDeliverAfterMinutes` configurado (nullable, por defecto requiere confirmacion manual) cuyo ultimo `StationTicket` se completo hace mas de ese umbral, y registran la auditoria `ORDER_AUTO_DELIVERED` (sin actor). Nunca aplica a sesiones de mesa virtual (doc 26). `autoDeliverAfterMinutes` acepta 1..1440
- push "Pedido listo" (auditoria 2026-12, C193): `station-ticket-ready.listener.ts` avisa al creador de la orden, a quien abrio la mesa y, si la asignacion formal de mesas esta activa, al mesero asignado (sin repetir usuarios); si la orden no tiene a nadie (orden QR en una mesa sin abridor) avisa a todos los `WAITER` de la sucursal. En mostrador sigue avisando a `WAITER`/`CASHIER` mas quien abrio la sesion. Un fallo de Firebase se registra y nunca rompe el cambio de estado del ticket.
- `POST /orders/:orderId/cancel`: un `WAITER`, `KITCHEN` o `BAR` recibe 403 con el mensaje "Solo caja, supervisor o admin puede anular una orden; avisa a caja." (antes el mensaje generico de permisos)

## Impuestos

La politica tributaria del MVP vive aislada en `src/modules/billing/domain/tax-policy.ts`:

- los precios de carta ya incluyen el impuesto local (IVA en Chile)
- `taxAmount` queda en 0 como campo informativo
- una futura expansion a paises con otra regla se resuelve en ese archivo, sin tocar los casos de uso

## Consumo frontend

`sazono-ui` ya tiene UI real para ambos endpoints staff: pedido de mesero
(`widgets/floor-console/ui/add-order-sheet.tsx`, `POST /orders`) y tablero de
cocina/barra (`widgets/kitchen-board`, ruta `/staff/kitchen`, consume listado
y avance de tickets). Ver doc frontend 06 para el detalle. Cambios de forma
en `OrderResponseDto`/`StationTicketResponseDto` ahora rompen una pantalla
real, no solo contratos documentados.

## Lo que falta despues

- edicion de ordenes antes de produccion (solo cancelacion implementada por ahora)

## Concurrencia y anulacion

- `lockBill` usa `FOR NO KEY UPDATE`: no choca con el `FOR KEY SHARE` que toma cualquier insercion con FK a `bills`, asi dos ordenes o cobros simultaneos sobre la misma cuenta se serializan en vez de abortar con deadlock. Toda transaccion que escribe filas de una cuenta toma `lockBill` primero y la mesa/sesion nunca se usa como punto de serializacion
- crear una orden de mesero toma el candado de la cuenta, relee sesion y cuenta y responde `409 TABLE_SESSION_NOT_ACTIVE` si la mesa se cerro mientras tanto o `400` si la cuenta ya quedo pagada
- los errores de bloqueo de Postgres (`40P01`, `55P03`, P2034) en crear orden, anular, cerrar y abandonar se responden `409 BILL_BUSY`; un timeout de transaccion `503 SERVER_BUSY`
- entregar y anular reclaman la fila de la orden con un `UPDATE ... WHERE status` (compare-and-set): si pierden la carrera responden `409` y no tocan items ni cuenta
- anular una orden sobre una cuenta `ABANDONED` o `VOID` recalcula montos pero conserva el estado de la cuenta
- una orden pagada (`PREPAID`) sin reembolso sigue respondiendo `409 REFUND_REQUIRED`; despues de reembolsar todas sus lineas se puede anular (mismos permisos que antes) y la anulacion solo cancela cocina e impresion, sin tocar la cuenta ni el reembolso; con reembolso parcial responde `409 ORDER_HAS_REFUNDED_ITEMS`
