# 49. Terminal de pago con tarjeta: contrato y runbook

Módulo `src/modules/card-terminals`. Fase 1: puerto, ciclo de cobro, simulador, pantalla de caja y conciliación. Los adaptadores reales (Mercado Pago Point, Getnet, Klap, Transbank) son fases siguientes.

## 1. Idea

El cajero envía un monto a un terminal físico y el terminal responde. Sazono registra el pago solo cuando el terminal aprueba, por la misma ruta que el resto de los pagos (`FinalizePaymentService` + `applyPaymentToBill`), así que boleta, caja, reportes y reembolsos funcionan sin cambios.

Cada adquirente se integra distinto, por eso hay un puerto y adaptadores intercambiables:

```
CardTerminalPort { start, poll, cancel }   (application/ports/card-terminal.port.ts)
  SimulatedCardTerminalAdapter             (hecho)
  MercadoPagoPointAdapter                  (fase 2: validado contra la API real con el dispositivo virtual)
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
| `POST terminal-charges/:id/cancel` | ADMIN, SUPERVISOR, CASHIER; un WAITER solo el cobro que él inició (`403 TERMINAL_CANCEL_FORBIDDEN`) | Cancela un cobro no pagado |
| `POST terminal-charges/:id/resolve` | ADMIN directo; SUPERVISOR y CASHIER con PIN de un ADMIN | Resuelve un `UNKNOWN`: `{resolution:'NOT_CHARGED'}` o `{resolution:'APPROVED', operationNumber, paymentMethod, cardLast4?}`, más `approverStaffUserId` y `approverPin` cuando quien resuelve no es ADMIN de la sucursal (aplica a ambas resoluciones) |

Códigos de error en `code`: `TERMINAL_BUSY` (el terminal tiene un cobro de otra cuenta), `BILL_HAS_ACTIVE_CHARGE` (la cuenta ya tiene un cobro en curso, aunque sea en el mismo terminal; trae `chargeId` para retomarlo), `TERMINAL_CANCEL_FORBIDDEN`, `TERMINAL_CANCEL_REFUSED`, `TERMINAL_UNREACHABLE`, `IDEMPOTENCY_KEY_REUSED`, `TERMINAL_CHARGE_NOT_UNKNOWN`, `TERMINAL_HAS_CHARGES`, `TERMINAL_RESOLVE_NEEDS_APPROVAL` (403, trae `approvers`), `TERMINAL_RESOLVE_APPROVER_INVALID`, `TERMINAL_RESOLVE_PIN_INVALID`, `TERMINAL_RESOLVE_PIN_LOCKED`, `TERMINAL_RESOLVE_APPROVAL_BLOCKED` (mismo mecanismo de aprobación por PIN que los descuentos grandes).

Un mesero solo puede cobrar cuentas de mostrador, igual que el cobro manual.

### Cobro en curso de una cuenta

- La lista del mostrador (`GET /api/v1/floor/counter-sessions`, doc 26) trae por cuenta `activeTerminalChargeId`: el id del cobro más reciente en `PENDING`, `SENT` o `UNKNOWN`, o `null`. Con ese id la caja retoma el cobro tras recargar, sin pedir antes `GET terminal-charges?billId=&active=true`.
- Mientras la cuenta tiene un cobro en esos tres estados, estas operaciones responden 409 con `code: BILL_HAS_ACTIVE_CHARGE` (sin `chargeId`; el mensaje distingue "en curso" de "sin confirmar" para `UNKNOWN`): aplicar o anular un descuento (la vista previa no), abandonar la sesión de mesa, cancelar una orden, cancelar un ticket de estación de una orden pospago y pagar la parte de un participante del split. La creación de otro cobro responde el mismo código con el `chargeId` del cobro que bloquea, como se indica arriba.

## 5. Conciliación

`TerminalChargeReconcilerService` corre con un bucle adaptativo: cada `CARD_TERMINAL_WORKER_INTERVAL_MS` (4 s) mientras haya cobros `PENDING` o `SENT` y durante 30 s despues del ultimo, y cada `CARD_TERMINAL_IDLE_INTERVAL_MS` (20 s) en reposo. Crear un cobro adelanta el siguiente ciclo a unos 25 ms. Avanza los cobros `PENDING` y `SENT` aunque el cajero haya cerrado la pantalla. Todas las transiciones son `updateMany ... where status in (...)`, por lo que el reconciliador y la consulta del cajero pueden coincidir sin duplicar el pago. Además `Payment` tiene único `(provider, providerReference)`.

El pago queda con `provider = TERMINAL_<ADAPTER>`, `method` crédito o débito, `source = CASHIER` y `gatewayMeta` con el id del cobro y los datos de la tarjeta. Los reembolsos de estos pagos son `MANUAL_EXTERNAL` (solo ADMIN, se hace en el terminal).

Una resolución manual queda marcada (`manualResolution`) y en `AuditLog` (`TERMINAL_CHARGE_RESOLVED_MANUALLY` con `approverStaffUserId` cuando hubo aprobación, `TERMINAL_RESOLVE_DENIED`, `TERMINAL_RESOLVE_APPROVAL_FAILED`, `TERMINAL_CHARGE_CANCELLED`).

## 6. Variables de entorno

`CARD_TERMINAL_WORKER_ENABLED` (true; apagado con `NODE_ENV=test`), `CARD_TERMINAL_WORKER_INTERVAL_MS` (4000, ritmo ocupado), `CARD_TERMINAL_IDLE_INTERVAL_MS` (20000, 1000-120000; 4000 restaura el ritmo anterior), `CARD_TERMINAL_CHARGE_TIMEOUT_SECONDS` (120, mínimo 20), `CARD_TERMINAL_SIMULATOR_DELAY_MS` (4000; un terminal puede traer `config.delayMs`).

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

## 9. Mercado Pago Point (fase 2)

Adaptador `infrastructure/mercado-pago-point.adapter.ts`, lógica pura en `domain/mercado-pago-point.ts`. Usa `fetch` directo a `api.mercadopago.com`.

- **Enviar:** `POST /v1/orders` (`type: point`, `external_reference` = id del cobro, `expiration_time` desde el tiempo máximo, monto entero CLP, `config.point.terminal_id` = `externalId` del terminal, `print_on_terminal` `no_ticket` por defecto). `X-Idempotency-Key` = id del cobro. Un 4xx (por ejemplo `already_queued_order_for_terminal`) cuenta como no entregado; un 5xx o corte de red queda `UNKNOWN`.
- **Consultar:** `GET /v1/orders/{id}`. `processed` aprueba (crédito o débito según `payment_method.type`, marca desde `payment_method.id`); `failed` rechaza; `canceled` y `expired` cancelan; `created`, `at_terminal` y `action_required` esperan. No usa webhooks: el conciliador consulta cada 4 s.
- **Cancelar:** `POST /v1/orders/{id}/cancel`. Con la orden en `created` se cancela; si el terminal ya la tomó la API responde 4xx y se informa que hay que cancelar en el terminal.
- **Credenciales:** terminal con `config.testMode=true` usa `MERCADOPAGO_POINT_TEST_ACCESS_TOKEN` (token de prueba APP_USR del .env, nunca productivo). Sin modo de prueba usa el token OAuth de la cuenta de Mercado Pago conectada del restaurante, con cobro real. **En producción (`NODE_ENV=production`) el modo de prueba no existe:** crear o editar un terminal con `config.testMode=true` responde `400` `TERMINAL_TEST_MODE_DISABLED`, un terminal que ya lo traía guardado falla al cobrar como "no entregado" (sin llamar a Mercado Pago ni usar ningún token), y el backend no arranca si `MERCADOPAGO_POINT_TEST_ACCESS_TOKEN` está definido (doc 67). Los scopes de terminal ya están en la conexión OAuth actual.
- **Dispositivo virtual de pruebas:** `NEWLAND_N950__SBX0000001`. Con token de prueba el estado se simula con `POST /v1/orders/{id}/events` (`status`: processed, failed, canceled, expired, refunded, action_required; opcional `payment_method_type`, `installments`, `payment_method_id`). Tarda hasta 10 s (40 s en action_required). No sirve para la medición de calidad de integración que Mercado Pago pide antes de producción: eso exige un terminal real.
- Migración `20261201120000_card_terminal_mercado_pago_point` (valor nuevo del enum).
- Estado: 19 pruebas unitarias con `fetch` simulado y 15 comprobaciones E2E contra la API real de Mercado Pago (aplicación Sazono Orders, token de prueba, dispositivo virtual `NEWLAND_N950__SBX0000001`): crear la orden, aprobar con crédito y con débito, rechazo, cancelar (la orden en `created` se cancela por API), expiración, ID de terminal obligatorio, config saneada y dos pagos registrados sin duplicar. Respuesta real de aprobación: marca `Visa`, `reference_id` como código de autorización, sin últimos 4 dígitos.

### Alta de terminales en modo real

`POST` y `PATCH /branches/:branchId/card-terminals` verifican el `externalId` contra la lista de terminales de la cuenta de Mercado Pago conectada cuando el terminal no está en `testMode`. Falla cerrado: un ID que no aparece responde `422` `TERMINAL_EXTERNAL_ID_UNKNOWN`, y si la lista no se puede leer (cuenta sin conectar, token vencido, Mercado Pago caído) responde `503` `TERMINAL_PROVIDER_UNAVAILABLE` con `retryAfterSeconds: 10`. En ambos casos no se guarda ni se modifica nada. Con `testMode: true` no se consulta al proveedor.

## 10. Pendiente

- Mercado Pago Point: medición de calidad y salida a producción con un terminal real (el dispositivo virtual no sirve para eso); webhooks opcionales en lugar de consultar cada 4 s; probar el cobro real con la cuenta OAuth conectada del restaurante (hoy desconectada en QA).
- Getnet, Klap, Transbank: sin documentación pública. Preguntar a cada adquirente por API o protocolo para integradores, modelo del terminal (Smart POS Android cambia el camino) y costo de habilitación.
- Agente local para terminales serial o USB.
- Cobro con terminal para cuentas de mesa y split desde el salón (hoy solo el mostrador tiene cobro manual en la UI).
- Cobros dudosos que el adquirente puede aclarar solo: consultar al proveedor en vez de pedir resolución manual.
- Aviso activo al ADMIN cuando un cobro queda `UNKNOWN`: hoy el panel de atención de la sucursal (`GET /api/v1/analytics/branches/:branchId/attention`, `TERMINAL_CHARGES_UNKNOWN`, doc 14) cuenta esos cobros y muestra ejemplos, pero no se envía ninguna notificación.
