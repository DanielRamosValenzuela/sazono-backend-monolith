# Billing and Manual Table Close

## Objetivo

Este slice conecta por primera vez `TableSession` con `Bill` y completa el flujo basico de cierre operativo del salon.

## Endpoints actuales

- `GET /api/v1/billing/table-sessions/:tableSessionId/current-bill`
- `GET /api/v1/billing/branches/:branchId/open-bills`: todas las cuentas de sesiones activas de la sucursal en una sola consulta (evita N+1 al pedir el saldo mesa por mesa). Cada item suma `isCounter`, `ticketNumber` y `customerLabel`; en sesiones de mesa virtual `tableCode` es `MOSTRADOR`
- `POST /api/v1/floor/table-sessions/:tableSessionId/close`

## Reglas activas

- una `TableSession` nueva crea su `Bill` en el mismo flujo transaccional
- si existe una sesion activa legacy sin `Bill`, el backend la autocorrige al consultar billing o cerrar la mesa
- esa autocorreccion al consultar la cuenta en vivo **no corre con un token de soporte «Ver como»** (solo lectura): sin cuenta responde 400 `BILL_NOT_AVAILABLE` y no escribe nada. Tampoco se crea una cuenta para una sesion cerrada o abandonada (doc 60)
- solo puede existir una `Bill` por `table_session_id`
- una mesa solo puede cerrarse si la cuenta actual no tiene saldo pendiente
- al cerrar la mesa, la `TableSession` pasa a `CLOSED`, la `Bill` se marca `PAID` y la mesa vuelve a `AVAILABLE`

## Permisos actuales

- consultar `Bill` actual: `ADMIN`, `SUPERVISOR`, `WAITER` o `CASHIER`
- cerrar mesa: `ADMIN`, `SUPERVISOR`, `WAITER` o `CASHIER`
- cobrar cuentas de mesa virtual: ademas de caja/supervisor/admin, `WAITER` (doc 26)

## Consumo frontend

`sazono-ui` usa `open-bills` para mostrar el saldo pendiente de cada mesa
directo en la grilla de Floor Console (badge "Debe $X" por tarjeta, mas un
filtro "Solo con saldo pendiente"), sin pantalla de caja/supervisor
separada. Ver doc frontend 08.

## Lo que todavia no resuelve

- cobros reales y conciliacion con proveedor
- transicion a `PAYMENT_COMPLETED`
- split bill
- abandono o deuda pendiente
- advertencia por ordenes no entregadas al cerrar
