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
- `GET /api/v1/floor/tables`
- `POST /api/v1/floor/table-sessions/open`
- `GET /api/v1/floor/tables/:tableId/current-session`
- `POST /api/v1/floor/table-sessions/:tableSessionId/close`
- `POST /api/v1/floor/table-sessions/:tableSessionId/assign` (ver "Asignacion formal" mas abajo)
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
- deshabilitar una mesa o cambiar su codigo exige que no tenga cuenta activa (`409 TABLE_HAS_ACTIVE_SESSION`); el codigo es unico por sucursal sin distinguir mayusculas (`409 TABLE_CODE_TAKEN`); renombrar y cambiar la capacidad se permite siempre
- eliminar una mesa con historial de cuentas responde `409 TABLE_HAS_HISTORY` (se deshabilita en su lugar, porque borrarla arrastraria cuentas y pagos); rotar el QR, editar y eliminar quedan en `audit_logs` (`TABLE_QR_ROTATED`, `TABLE_UPDATED`, `TABLE_DELETED`)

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

## Permisos actuales

- crear mesas: `ADMIN` o `SUPERVISOR`
- listar mesas y retomar sesion: `ADMIN`, `SUPERVISOR`, `WAITER` o `CASHIER`
- abrir sesion:
  - `WAITER` puede abrir con origen `WAITER`
  - `CASHIER` puede abrir con origen `CASHIER`
  - `ADMIN` y `SUPERVISOR` pueden operar ambos origenes internos
- cerrar sesion manualmente: `ADMIN`, `SUPERVISOR`, `WAITER` o `CASHIER`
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
