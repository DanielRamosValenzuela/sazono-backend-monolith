# 49. Terminal de pago con tarjeta: contrato y runbook

Módulo `src/modules/card-terminals`. Fase 1: puerto, ciclo de cobro, simulador, pantalla de caja y conciliación. Los adaptadores reales (Mercado Pago Point, Getnet, Klap, Transbank) son fases siguientes.

## 1. Idea

El cajero envía un monto a un terminal físico y el terminal responde. Sazono registra el pago solo cuando el terminal aprueba, por la misma ruta que el resto de los pagos (`FinalizePaymentService` + `applyPaymentToBill`), así que boleta, caja, reportes y reembolsos funcionan sin cambios.

Cada adquirente se integra distinto, por eso hay un puerto y adaptadores intercambiables:

```
CardTerminalPort { start, poll, cancel }   (application/ports/card-terminal.port.ts)
  SimulatedCardTerminalAdapter             (hecho)
  MercadoPagoPointAdapter                  (fase 2: API en la nube)
  Getnet / Klap / Transbank                (fase 3: según lo que entregue cada adquirente)
  agente local en el PC de caja            (para serial/USB, mismo problema que la impresión)
```

El registro de adaptadores es `CARD_TERMINAL_ADAPTERS`; agregar uno es agregarlo a esa lista y al enum `CardTerminalAdapter` con una migración.

## 2. Modelo

- `CardTerminal`: terminal de una sucursal (`name` único por sucursal, `adapter`, `externalId` para el serial o id del proveedor, `config` JSON sin secretos, `active`).
- `TerminalCharge`: un cobro enviado a un terminal. Guarda monto y propina, estado, número de operación, código de autorización, marca, últimos 4, crédito o débito, quién lo pidió, quién lo resolvió a mano, y el `paymentId` cuando se registró.

Dos índices únicos parciales (en la migración) impiden dos cobros activos a la vez: uno por terminal y uno por cuenta (estados `PENDING`, `SENT`, `UNKNOWN`).

## 3. Estados

```
PENDING  creado, aún no confirmado como entregado al terminal
SENT     el terminal lo tiene, espera al cliente
APPROVED aprobado y pago registrado (tiene paymentId)
DECLINED rechazado por el terminal
CANCELLED cancelado (cajero, o el terminal no llegó a recibirlo)
EXPIRED  el cliente no pagó a tiempo y el terminal aceptó cancelar
UNKNOWN  no sabemos si se cobró; bloquea nuevos cobros hasta resolverlo
```

Regla central: ante duda nunca se asume rechazo. Si el terminal no responde al vencer el tiempo, o si el terminal aprobó pero no se pudo registrar el pago (cuenta ya pagada, monto sobre el saldo), el cobro queda `UNKNOWN` con el motivo, y alguien con el voucher lo resuelve.

## 4. API (JWT de staff)

Base `/api/v1/branches/:branchId`.

| Método y ruta | Rol | Descripción |
| --- | --- | --- |
| `GET card-terminals?active=true` | ADMIN, SUPERVISOR, CASHIER, WAITER | Lista terminales |
| `POST card-terminals` | ADMIN | Crea (`name`, `adapter`, `externalId?`, `config?`) |
| `PATCH card-terminals/:id` | ADMIN | Edita o activa/desactiva (no desactiva con cobro en curso) |
| `DELETE card-terminals/:id` | ADMIN | Solo si no tiene cobros |
| `POST terminal-charges` | idem lista | Envía un cobro. Header `Idempotency-Key` obligatorio. Body `{billId, terminalId, amount, tipAmount?}` en CLP entero |
| `GET terminal-charges/:id` | idem | Estado; si sigue en curso consulta al terminal |
| `GET terminal-charges?billId=&active=true` | idem | Últimos 50 |
| `POST terminal-charges/:id/cancel` | idem | Cancela un cobro no pagado |
| `POST terminal-charges/:id/resolve` | ADMIN, SUPERVISOR, CASHIER | Resuelve un `UNKNOWN`: `{resolution:'NOT_CHARGED'}` o `{resolution:'APPROVED', operationNumber, paymentMethod, cardLast4?}` |

Códigos de error en `code`: `TERMINAL_BUSY`, `BILL_HAS_ACTIVE_CHARGE`, `TERMINAL_CANCEL_REFUSED`, `TERMINAL_UNREACHABLE`, `IDEMPOTENCY_KEY_REUSED`, `TERMINAL_CHARGE_NOT_UNKNOWN`, `TERMINAL_HAS_CHARGES`.

Un mesero solo puede cobrar cuentas de mostrador, igual que el cobro manual.

## 5. Conciliación

`TerminalChargeReconcilerService` corre cada `CARD_TERMINAL_WORKER_INTERVAL_MS` (4 s) y avanza los cobros `PENDING` y `SENT` aunque el cajero haya cerrado la pantalla. Todas las transiciones son `updateMany ... where status in (...)`, por lo que el reconciliador y la consulta del cajero pueden coincidir sin duplicar el pago. Además `Payment` tiene único `(provider, providerReference)`.

El pago queda con `provider = TERMINAL_<ADAPTER>`, `method` crédito o débito, `source = CASHIER` y `gatewayMeta` con el id del cobro y los datos de la tarjeta. Los reembolsos de estos pagos son `MANUAL_EXTERNAL` (solo ADMIN, se hace en el terminal).

Una resolución manual queda marcada (`manualResolution`) y en `AuditLog` (`TERMINAL_CHARGE_RESOLVED_MANUALLY`, `TERMINAL_CHARGE_CANCELLED`).

## 6. Variables de entorno

`CARD_TERMINAL_WORKER_ENABLED` (true; apagado con `NODE_ENV=test`), `CARD_TERMINAL_WORKER_INTERVAL_MS` (4000), `CARD_TERMINAL_CHARGE_TIMEOUT_SECONDS` (120, mínimo 20), `CARD_TERMINAL_SIMULATOR_DELAY_MS` (4000; un terminal puede traer `config.delayMs`).

## 7. Simulador

El resultado depende del total (monto + propina), para probar cada camino sin hardware:

| Total termina en | Resultado |
| --- | --- |
| cualquier otro | aprueba tras la demora (crédito o débito según el id) |
| 99 | rechaza |
| 98 | el terminal no responde ni deja cancelar → `UNKNOWN` al vencer |
| 97 | el cliente nunca paga → se cancela o vence |
| 96 | no permite cancelar (`TERMINAL_CANCEL_REFUSED`) pero aprueba después |

Se crea desde `/admin/terminales`. En la caja (mesa virtual), "Tarjeta (terminal)" aparece como medio de pago cuando hay terminales activos.

## 8. Pruebas hechas

- 11 pruebas unitarias (`simulated-outcome.spec.ts`, `advance-terminal-charge.service.spec.ts`); suite completa 1802 pruebas.
- E2E contra el backend local con la base de QA (32 comprobaciones): permisos, idempotencia y su reuso, doble cobro por cuenta y por terminal, monto sobre el saldo y decimales, aprobado, rechazado, cancelar, cancelación rechazada, vencimiento a `UNKNOWN`, bloqueo de nuevos cobros, resolución manual aprobada y no cobrada, número de operación duplicado, borrado y desactivación. Esta prueba detectó que el simulador permitía cancelar con el terminal sin respuesta (corregido).
- Navegador: cobro desde la mesa virtual hasta "Pago aprobado".

## 9. Pendiente

- Adaptador Mercado Pago Point (fase 2): `POST /v1/orders` con terminal en modo PDV, idempotencia y webhooks. Requiere un terminal Point real o cuenta de pruebas.
- Getnet, Klap, Transbank: sin documentación pública. Preguntar a cada adquirente por API o protocolo para integradores, modelo del terminal (Smart POS Android cambia el camino) y costo de habilitación.
- Agente local para terminales serial o USB.
- Cobro con terminal para cuentas de mesa y split desde el salón (hoy solo el mostrador tiene cobro manual en la UI).
- Cobros dudosos que el adquirente puede aclarar solo: consultar al proveedor en vez de pedir resolución manual.
- Alerta al ADMIN cuando un cobro queda `UNKNOWN`.
