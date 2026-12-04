# Floor Module

Responsable de mesas, sesiones de mesa y reglas de cierre o abandono.

## Estado actual

- mesas, apertura/retoma de sesion, cierre manual cuando la cuenta esta pagada
- `POST /api/v1/floor/table-sessions/:tableSessionId/abandon`: resolucion de deuda o abandono por caja, supervisor o admin; libera la mesa aunque quede saldo pendiente
- comensales (`guestCount`, requerido al abrir sesion) y zonas de mesas (`/zones`, `/tables/:tableId/zone`, `/zones/:zoneId/staff`, `/branch-staff`): ver doc 20
- `POST /api/v1/floor/table-sessions/:tableSessionId/move` y `/merge`: cambia la cuenta a otra mesa libre (admin, supervisor, caja o mesero) o une dos cuentas abiertas sin pagos en la que se absorbe (admin, supervisor o caja); transaccional, idempotente y auditado; ver doc 08 "Mover y unir mesas" y doc 48 para la hoja de aviso de impresion
