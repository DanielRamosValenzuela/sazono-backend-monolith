# Floor and Table Sessions

## Objetivo

El modulo `floor` cubre la operacion basica del salon:

- mesas
- apertura manual de `TableSession`
- retoma de la sesion activa de una mesa
- cierre manual de una mesa operativa

## Endpoints actuales

- `POST /api/v1/floor/tables`
- `PATCH /api/v1/floor/tables/:tableId` (codigo, nombre, capacidad 1 a 24, `status` `DISABLED` o `AVAILABLE`; ADMIN o SUPERVISOR)
- `POST /api/v1/floor/tables/:tableId/rotate-qr` (solo ADMIN, el QR impreso anterior deja de funcionar)
- `DELETE /api/v1/floor/tables/:tableId` (solo ADMIN, solo mesas que nunca tuvieron cuenta)
- `GET /api/v1/floor/tables` (cada mesa trae `assistanceRequests`, ver "Avisos del comensal")
- `POST /api/v1/floor/tables/:tableId/assistance/acknowledge` (marca atendido el aviso del comensal, ver "Avisos del comensal")
- `POST /api/v1/qr/tables/:qrToken/assistance` (público: el comensal llama al mesero o pide la cuenta, ver "Avisos del comensal")
- `POST /api/v1/floor/table-sessions/open`
- `GET /api/v1/floor/tables/:tableId/current-session`
- `POST /api/v1/floor/table-sessions/:tableSessionId/close`
- `POST /api/v1/floor/table-sessions/:tableSessionId/assign` (ver "Asignacion formal" mas abajo)
- `POST /api/v1/floor/table-sessions/:tableSessionId/move` (cambia la cuenta a otra mesa libre, ver "Mover y unir mesas")
- `POST /api/v1/floor/table-sessions/:tableSessionId/merge` (une esta cuenta a la de otra mesa abierta, ver "Mover y unir mesas")
- `POST /api/v1/floor/counter-sessions`, `GET /api/v1/floor/counter-sessions?branchId=&mine=`, `PATCH /api/v1/floor/counter-sessions/:tableSessionId` (pedidos de mesa virtual, ver doc 26)

## Reglas activas

- una mesa no puede tener mas de una `TableSession` activa. **Excepcion**: las sesiones de mesa virtual (`TableSession.isCounter = true`) viven sobre la unica mesa virtual de la sucursal (`Table.isVirtual`) y pueden ser muchas en simultaneo; el indice unico parcial solo aplica a `is_counter = false` y el numero de ticket es unico entre las activas de la sucursal. La mesa virtual no aparece en el salon ni se abre por los flujos normales. Detalle en doc 26
- para esta primera iteracion, se considera activa una sesion en `OPEN` o `PAYMENT_COMPLETED`
- abrir una sesion marca la mesa como `OCCUPIED`
- abrir una sesion crea automaticamente una `Bill` operativa asociada
- cerrar una sesion exige `Bill.remaining_amount = 0` y toma el candado de la cuenta (`lockBill`) antes de releer sesion y cuenta dentro de la transaccion: si la mesa ya se cerro o abandono responde `409 TABLE_SESSION_NOT_ACTIVE`
- cerrar una sesion con ordenes en cocina sin entregar (`CONFIRMED` a `READY`) responde `409 ORDERS_NOT_DELIVERED` con `items` (nombres) y `orderCount`; `CloseTableSessionDto.force = true` (solo `ADMIN`, `SUPERVISOR` o `CASHIER`) las marca `DELIVERED`; las ordenes que esperan pago del comensal (`DRAFT`, `AWAITING_PAYMENT`, `PAYMENT_FAILED`) se cancelan sin pedir confirmacion. Aplica tambien a mesa virtual
- abandonar una sesion bajo el mismo candado: ordenes que nadie empezo (`CONFIRMED`, `ROUTED`) se anulan y bajan la deuda, ordenes en preparacion o listas pasan a `DELIVERED` y su deuda queda en la cuenta `ABANDONED`, ordenes sin pagar se cancelan; una orden pagada sin empezar responde `409 REFUND_REQUIRED` (reembolsar primero)
- al cerrar, la cuenta queda `PAID`, salvo la que nunca recibio un cobro, suma `0` y no tiene ninguna orden sin cancelar (mesa abierta y cerrada vacia, o con todas sus ordenes canceladas): esa queda `VOID` y los reportes la muestran como anulada
- cerrar una sesion marca la mesa como `AVAILABLE` (no en mesa virtual: la mesa virtual no cambia de estado)
- `open-table-session`, `get-current-session` y `set-zone` sobre la mesa virtual, y `assign-table-session` sobre una sesion de mesa virtual, responden `400`
- no se puede abrir sesion sobre una mesa `DISABLED`; el QR de una mesa `DISABLED` responde como mesa inexistente
- nombres de zona y codigo/nombre de mesa se recortan (`trim`), no pueden quedar vacios (codigo hasta 20 y nombre hasta 60 caracteres) y su unicidad por sucursal ignora mayusculas (`409` si 'm01' ya existe como 'M01'); el indice unico en base de datos queda pendiente
- mover una cuenta a otra mesa cambia solo `table_sessions.table_id` bajo el candado de la cuenta; unir absorbe una cuenta limpia en otra (ver "Mover y unir mesas"); abrir una mesa responde `409 BILL_BUSY` (reintentable) si pierde un interbloqueo contra un mover en vez de un 500
- deshabilitar una mesa o cambiar su codigo exige que no tenga cuenta activa (`409 TABLE_HAS_ACTIVE_SESSION`); el codigo es unico por sucursal sin distinguir mayusculas (`409 TABLE_CODE_TAKEN`); renombrar y cambiar la capacidad se permite siempre
- eliminar una mesa con historial de cuentas responde `409 TABLE_HAS_HISTORY` (se deshabilita en su lugar, porque borrarla arrastraria cuentas y pagos); rotar el QR, editar y eliminar quedan en `audit_logs` (`TABLE_QR_ROTATED`, `TABLE_UPDATED`, `TABLE_DELETED`)

## Gestión de mesas: editar, rotar el QR y eliminar

Las tres rutas buscan la mesa por id (404 `TABLE_NOT_FOUND` si no existe), exigen rol en la sucursal de la mesa y rechazan la mesa virtual con 400 `TABLE_VIRTUAL`. `PATCH` y `rotate-qr` responden la mesa (`TableResponseDto`: `tableId`, `branchId`, `code`, `name`, `capacity`, `status`, `qrToken`, `zoneId`, `currentSession`).

- `PATCH /api/v1/floor/tables/:tableId` (`ADMIN` o `SUPERVISOR`). Body con cualquiera de `code` (hasta 20), `name` (hasta 60), `capacity` (entero de 1 a 24) y `status` (solo `AVAILABLE` o `DISABLED`; `AVAILABLE` rehabilita una mesa `DISABLED`, no cambia el estado de una mesa en servicio). Los textos se recortan y no pueden quedar vacíos. Solo se escribe lo que cambia: si nada cambia responde la mesa sin tocarla y sin auditoría. Conflictos: 409 `TABLE_CODE_TAKEN` (otra mesa de la sucursal ya usa ese código, sin distinguir mayúsculas), 409 `TABLE_HAS_ACTIVE_SESSION` (se intentó deshabilitar o cambiar el código con una cuenta abierta; se verifica bajo `SELECT ... FOR UPDATE` de la fila de la mesa) y 400 `TABLE_CODE_RESERVED` (`MOSTRADOR` es el código de la mesa virtual). Audita `TABLE_UPDATED` con los valores anteriores y los cambios.
- `POST /api/v1/floor/tables/:tableId/rotate-qr` (solo `ADMIN`, sin cuerpo). Genera un `qrToken` nuevo (UUID); el token anterior ya no corresponde a ninguna mesa, así que el QR impreso viejo deja de funcionar y hay que imprimir el nuevo. Audita `TABLE_QR_ROTATED`.
- `DELETE /api/v1/floor/tables/:tableId` (solo `ADMIN`). Responde 204. Solo borra una mesa que nunca tuvo una sesión (cada sesión crea su cuenta); con cualquier historial responde 409 `TABLE_HAS_HISTORY` y la salida es deshabilitarla con `PATCH`. Audita `TABLE_DELETED` con el código y el nombre.

## Mover y unir mesas

Dos operaciones sobre una sesion activa de mesa (nunca de mostrador: `400 COUNTER_SESSION_NOT_MOVABLE`). La sucursal sale siempre de la sesion de origen leida de la base, nunca del cuerpo; `ensureAccess` valida rol y restaurante activo antes de revelar estado.

### Mover (`POST /floor/table-sessions/:tableSessionId/move`)

Roles `ADMIN`, `SUPERVISOR`, `CASHIER`, `WAITER`. Body `{ targetTableId, expectedTableId? }`. Responde 200 con los campos de `TableSessionResponseDto` mas `previousTableId` y `moved`.

- la mesa destino debe ser de la misma sucursal (otra sucursal o inexistente: `404 TABLE_NOT_FOUND`), no virtual (`400 TABLE_VIRTUAL`), no `DISABLED` (`400 TABLE_DISABLED`) y sin sesion activa (`409 TABLE_OCCUPIED`; tambien cuando el indice unico parcial `table_sessions_one_active_per_table` rechaza el UPDATE). Una mesa `OCCUPIED` sin sesion activa (fantasma) se puede usar, igual que al abrir una mesa
- la cuenta, los pedidos y las comandas siguen a la sesion: no se reescribe nada de ellos. La cocina, las cuentas abiertas y los reportes leen la mesa por join en vivo
- orden de candados: la cuenta primero (`lockBill`), despues las escrituras de sesion y mesas. No se toma `SELECT ... FOR UPDATE` de las filas de mesa antes del UPDATE de la sesion: la autoridad es el indice unico parcial. Un interbloqueo contra una apertura simultanea responde `409 BILL_BUSY` y un pool agotado `503 SERVER_BUSY`
- mientras la sesion tenga pedidos `DRAFT`, `AWAITING_PAYMENT` o `PAYMENT_FAILED` responde `409 SESSION_HAS_PENDING_QR_PAYMENT` (`orderCount`): el pago QR exige que la sesion este en la mesa del QR
- idempotente por estado: si la sesion ya esta en la mesa destino responde 200 `moved=false` sin escribir. `expectedTableId` (la mesa desde la que el cliente cree mover) distingue un reintento de otra persona que ya la movio a otro lado: `409 TABLE_SESSION_TABLE_CHANGED` con `currentTableId`
- no cambia `guestCount` ni el mesero asignado. El aviso del comensal (llamar al mesero o pedir la cuenta) se reubica a la mesa nueva despues del commit (`TableAssistanceService.relocate`); si falla solo se registra
- las comandas pendientes de imprimir (`PENDING` o `FAILED`) de los pedidos que siguen en cocina cambian `meta.placeLabel` en su lugar; para las ya impresas (`PRINTED` o `CLAIMED`) con ticket `PENDING` o `IN_PROGRESS` se encola una hoja corta de aviso por impresora (`printVoidSlips` activo), ver doc 48. Las reimpresiones usan siempre la mesa vigente
- audita `TABLE_SESSION_MOVED` con `before { tableId, tableCode, billId }` y `after { tableId, tableCode }`. Mover es reversible: se mueve de vuelta

### Unir (`POST /floor/table-sessions/:tableSessionId/merge`)

Roles `ADMIN`, `SUPERVISOR`, `CASHIER` (el mesero no une). La sesion de la ruta es la que se absorbe (origen); el cuerpo trae `targetTableSessionId`, la que se queda con la cuenta (destino, misma sucursal; si no existe o es de otra sucursal: `404 TABLE_SESSION_NOT_FOUND`). Mismo id: `400 MERGE_SAME_SESSION`.

- origen: cuenta `OPEN` con total igual a lo que falta por cobrar, propina 0 y ningun pago (`PENDING`, `AUTHORIZED`, `PAID` ni `REFUNDED`): si no, `409 MERGE_SOURCE_HAS_PAYMENTS` (la salida es hacerlo al reves: la mesa con el pago se queda con la cuenta). Destino: cuenta `OPEN` o `PARTIALLY_PAID` (`PAID`: `409 MERGE_TARGET_PAID`; sesion cerrada: `409 MERGE_TARGET_NOT_ACTIVE`)
- ninguna de las dos con descuento activo (`409 MERGE_BILL_HAS_DISCOUNT`), division activa (`409 MERGE_BILL_HAS_SPLIT`) ni cobro de terminal activo (`409 BILL_HAS_ACTIVE_CHARGE`); ningun intento de pago `PENDING` de los ultimos 15 minutos (`PAYMENT_IN_PROGRESS_WINDOW_MS`) en cualquiera (`409 PAYMENT_IN_PROGRESS`); el origen sin pedidos QR esperando pago (`409 SESSION_HAS_PENDING_QR_PAYMENT`); ambas con cuenta (`409 MERGE_SESSION_WITHOUT_BILL`)
- una sola transaccion. Candados: las dos cuentas con `lockBillContext` en orden ascendente de id (dos uniones cruzadas no se cruzan), despues la mesa de origen
- `billing/application/merge-bills.ts`: los pedidos pasan a la cuenta y sesion destino, las lineas de cuenta (tambien las anuladas), los intentos de pago y los pagos fallidos o cancelados tambien (una conciliacion tardia acredita la cuenta viva; los pagos sobre cuentas `VOID` se rechazan). Los `bill_discounts` no se mueven (`UNIQUE (bill_id, idempotency_key)`): los anulados quedan como historial de la cuenta absorbida. Destino: `subtotal = subtotal destino + subtotal origen`, `total = subtotal + propina destino`, `remaining = total - pagado`, estado `OPEN` si no hay pagos, `PAID` si no queda saldo y `PARTIALLY_PAID` en otro caso
- el origen queda con la sesion `CLOSED` (`closeReason` "Cuenta unida a la mesa <codigo> (cuenta #<numero>)", cerrada por quien une), la cuenta `VOID` con totales 0 y la mesa `AVAILABLE`; `guestCount` del destino pasa a la suma (null cuenta como 0 si el otro no es null), el mesero asignado del destino se conserva y el aviso del comensal de la mesa de origen se descarta
- impresion igual que al mover (las comandas de los pedidos que pasan a la mesa destino se corrigen o se avisan)
- idempotente por estado: si el origen ya esta `CLOSED` y existe una fila `TABLE_SESSIONS_MERGED` con `after.targetTableSessionId` igual al destino pedido responde 200 `merged=false` (la busqueda va dentro de la transaccion, tras los candados); si no, `409 TABLE_SESSION_NOT_ACTIVE`. Unir **no es reversible**
- audita `TABLE_SESSIONS_MERGED` (entidad origen) y `TABLE_SESSION_MERGE_RECEIVED` (entidad destino)
- respuesta 200: `merged`, `sourceTableSessionId`, `sourceTableId`, `targetTableSessionId`, `targetTableId`, `targetBillId`, `mergedOrderCount`, `mergedItemCount`, `mergedAmount` (subtotal movido) y `bill { billId, status, totalAmount, remainingAmount }` de la cuenta destino

### Limitaciones aceptadas

- el `qrToken` pertenece a la mesa fisica y no se mueve: tras mover o unir, quien escanea la mesa nueva ve la cuenta; quien dejo abierta la pagina del QR de la mesa vieja ve la mesa libre y, si pide algo, abre una sesion nueva ahi. El enlace del recibo QR de la mesa vieja deja de resolver la cuenta
- un pedido de mesero o QR reenviado con la misma clave de idempotencia desde la sesion vieja responde 400 o `IDEMPOTENCY_KEY_REUSED` tras un mover o unir (no duplica el pedido)
- los reportes historicos muestran la mesa final del pedido; el recorrido solo esta en `audit_logs`
- la cuenta absorbida aparece como `VOID` ("Anulada") en los listados de cuentas con su motivo; los reportes de ventas solo cuentan cuentas `PAID`
- no hay deshacer de una union, ni traspaso parcial de productos, ni intercambio de dos mesas ocupadas

## Avisos del comensal (llamar al mesero y pedir la cuenta)

El comensal que escaneó el QR puede avisar al personal sin esperar. Los avisos son efímeros: no hay tabla en la base.

- `POST /api/v1/qr/tables/:qrToken/assistance`. Público, 10 solicitudes por minuto. Body `{ "type": "WAITER" | "BILL" }` (llamar al mesero o pedir la cuenta; otro valor responde 400). Responde `{ type, requestedAt, alreadyRequested }`. Un QR que no existe, de la mesa virtual o de una mesa `DISABLED` responde 404 (`El QR indicado no está disponible.`).
- Enfriamiento: repetir el mismo `type` dentro de 30 segundos (`ASSISTANCE_COOLDOWN_MS`) devuelve el `requestedAt` anterior con `alreadyRequested: true` y no vuelve a notificar. Los dos tipos son independientes.
- Dónde viven: en el caché en memoria del proceso (`CACHE_STORE`, clave `table-assistance:<tableId>`) durante 20 minutos (`ASSISTANCE_TTL_MS`), atados a la sesión de mesa activa en el momento del aviso (o a ninguna si la mesa no tiene sesión). Si la sesión cambia, los avisos de la anterior dejan de mostrarse. Un reinicio del proceso los pierde y varias instancias no los comparten (supuesto de una sola instancia, doc 55).
- Notificación: cada aviso nuevo emite el evento `table-assistance.requested` y envía un push ("Llaman al mesero" o "Piden la cuenta", con el nombre de la mesa) al mesero asignado a la sesión (`assignedStaffUserId`) o, si no hay asignado, a todo el staff `WAITER` y `CASHIER` de la sucursal (doc 19).
- `GET /api/v1/floor/tables` suma `assistanceRequests: [{ type, requestedAt }]` en cada mesa: los avisos vigentes de su sesión actual, o `[]` si no hay ninguno o pertenecen a otra sesión. Las respuestas de `POST /floor/tables`, `PATCH` y `rotate-qr` no lo incluyen.
- `POST /api/v1/floor/tables/:tableId/assistance/acknowledge`. Roles `ADMIN`, `SUPERVISOR`, `WAITER` y `CASHIER` de la sucursal de la mesa; 404 si la mesa no existe. Body opcional `{ "type": "WAITER" | "BILL" }`: con `type` limpia ese aviso y sin `type` limpia los dos. Responde `[{ type, requestedAt }]` con los avisos que siguen pendientes (`[]` si no queda ninguno).

## Asignacion formal (opcional, ver doc 18)

`TableSession` tiene un campo `assignedStaffUserId`, separado de `openedByStaffUserId` (que sigue siendo inmutable). Solo se usa si `BranchSettings.tableAssignmentEnabled` esta en `true` para la sucursal — apagado por defecto, no cambia nada para una sucursal que no lo active. Con la funcion activada: al abrir una sesion se autoasigna a quien la abre; `WAITER`/`CASHIER` solo pueden reasignarse la mesa a si mismos; `ADMIN`/`SUPERVISOR` pueden reasignarla a cualquier staff con rol operativo activo en la sucursal. Detalle completo (schema, migracion, permisos, revision) en doc 18.

## Comensales y zonas de mesa (ver doc 20)

Desde doc 20: abrir una `TableSession` por mesero o cajero (`POST /floor/table-sessions/open`) ahora exige `guestCount` (entero 1 a 30) en el body. Las sesiones abiertas por QR no pasan por este endpoint y quedan sin ese dato.

Endpoints nuevos, todos bajo `/api/v1/floor`, mismo guard que el resto del modulo:

- `GET /zones?branchId=` - lista zonas de una sucursal (roles: `ADMIN`, `SUPERVISOR`, `WAITER`, `CASHIER`, `KITCHEN`)
- `POST /zones` - crea zona (`ADMIN`, `SUPERVISOR`)
- `PATCH /zones/:zoneId` - renombra zona (`ADMIN`, `SUPERVISOR`)
- `DELETE /zones/:zoneId` - elimina zona (`ADMIN`, `SUPERVISOR`)
- `PATCH /tables/:tableId/zone` - asigna/quita zona de una mesa (`ADMIN`, `SUPERVISOR`)
- `PUT /zones/:zoneId/staff` - reemplaza el equipo de una zona (`ADMIN`, `SUPERVISOR`)
- `GET /branch-staff?branchId=` - lista personal de la sucursal para poblar selectores (`ADMIN`, `SUPERVISOR` unicamente)

Ademas, la regla "una mesa solo puede tener una `TableSession` activa" (salvo la mesa virtual) ahora tiene respaldo de un indice unico parcial a nivel de base de datos (antes solo era un chequeo de aplicacion con una condicion de carrera real entre dos aperturas simultaneas). Detalle completo en doc 20.

## Tablero de mesa virtual (`GET /floor/counter-board`)

Endpoint nuevo, mismos roles que `counter-sessions` (`COUNTER_SESSION_ROLES`: ADMIN, SUPERVISOR, WAITER, CASHIER; 403 para cocina, barra o una sucursal ajena). Devuelve en una sola consulta las secciones, los conteos y la búsqueda que antes calculaba el navegador. Detalle y reglas en doc 26.

- Query: `branchId` (uuid), `mine` (opcional), `q` (opcional, máx. 40), `section` (`ready`, `active` o `done`), `limit` (1 a 200, por defecto 50, para `ready` y `active`) y `doneLimit` (0 a 200, por defecto 10). Valores fuera de rango responden `400 VALIDATION_FAILED`.
- `GET /floor/counter-sessions` se conserva con su forma de arreglo para la UI antigua y para el respaldo de la UI nueva; ambos usan la misma carga de una sentencia (`relationLoadStrategy: 'join'`) en vez de cuatro.
- La respuesta no incluye ningún campo de hora: el ETag débil de Express depende del cuerpo, así que un `If-None-Match` repetido recibe 304 mientras no cambien los datos (sin 304 el navegador revalida igual con `cache: no-cache`).

## Abandonar con un pago en curso

`POST /floor/table-sessions/:id/abandon` rechaza con `409 PAYMENT_IN_PROGRESS` si, con el candado de la cuenta ya tomado, existe un `PaymentAttempt` `PENDING` creado hace menos de 30 s (`PAYMENT_DUPLICATE_WINDOW_MS`). Un pago que llega después sobre la cuenta ya abandonada se rechaza con `BILL_NOT_PAYABLE` o, si el dinero ya estaba capturado por redirect o webhook, se registra con la auditoría `PAYMENT_ON_RESOLVED_BILL` (doc 50). El barrido de 12 h de mesas virtuales no hace esta comprobación.

## Permisos actuales

- crear mesas: `ADMIN` o `SUPERVISOR`
- listar mesas y retomar sesion: `ADMIN`, `SUPERVISOR`, `WAITER` o `CASHIER`
- abrir sesion:
  - `WAITER` puede abrir con origen `WAITER`
  - `CASHIER` puede abrir con origen `CASHIER`
  - `ADMIN` y `SUPERVISOR` pueden operar ambos origenes internos
- cerrar sesion manualmente: `ADMIN`, `SUPERVISOR`, `WAITER` o `CASHIER`
- mover una cuenta de mesa: `ADMIN`, `SUPERVISOR`, `WAITER` o `CASHIER`; unir cuentas: `ADMIN`, `SUPERVISOR` o `CASHIER`; `KITCHEN` y `BAR` reciben 403 en ambas
- sesiones de mesa virtual (`/floor/counter-sessions`): `ADMIN`, `SUPERVISOR`, `WAITER`, `CASHIER`, no `KITCHEN`; `WAITER` tambien puede cobrar, cerrar y abandonar solo sesiones de mesa virtual (doc 26)

## Alcance actual

Este slice deja listo:

- catalogo inicial de mesas por sucursal
- apertura manual de mesa
- consulta de la sesion activa para retomar operacion
- cierre manual seguro cuando la cuenta ya no tiene saldo pendiente
- integracion inicial con `Bill`

## Lo que falta despues

- advertencia por ordenes aun no entregadas antes del cierre en mesas normales (en mesa virtual ya es un `409` duro)
- transicion explicita a `PAYMENT_COMPLETED` desde `payments`
- apertura QR
