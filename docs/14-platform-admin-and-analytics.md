# Platform Admin CRUD, Branches CRUD y Analytics

## Objetivo

Este slice le da a `platform_admin` visibilidad y control real sobre los restaurantes registrados (mas alla del bootstrap inicial), completa el CRUD de sucursales para `staff`, y agrega lectura agregada (metricas) para los dos dashboards administrativos del frontend.

No agrega tablas nuevas al esquema Prisma. Todo es lectura/agregacion sobre datos existentes mas edicion parcial (`PATCH`) de campos ya modelados.

## Endpoints actuales

### Restaurantes (`platform_admin`)

- `POST /api/v1/restaurants/bootstrap` (ya existia)
- `GET /api/v1/restaurants` — lista todos los restaurantes, con `branchCount`/`staffCount`. `q` busca por nombre, razón social, slug, RUT (con o sin puntos), nombre de sucursal, correo completo de alguien del equipo y teléfono de contacto exacto (doc 59, «Lecturas de soporte», y doc 64)
- `GET /api/v1/restaurants/platform-metrics` — totales de plataforma, ventas netas por mes (ultimos 12) y top 5 restaurantes por ventas netas. Las ventas netas son pagos `PAID` sin propinas menos reembolsos `SUCCEEDED`, con el mes calculado en la zona horaria de cada restaurante (misma base que los estados de cuenta). Los totales incluyen ademas `lastClosedMonthPeriod`, `lastClosedMonthFee` (comision de Sazono del ultimo mes cerrado: estados DRAFT, ISSUED o PAID), `pendingStatementsCount` (estados ISSUED sin cobrar) y `newLeadsCount` (leads NEW). Para un `platform_admin` con rol SUPPORT `lastClosedMonthFee` y `pendingStatementsCount` no vienen en la respuesta (doc 59)
- `GET /api/v1/restaurants/:restaurantId` — detalle: datos del restaurante (incluye `branchQuota`, `branchCount` con todas sus sucursales y `platformFeeBps`, la comisión de plataforma en puntos base), sus `branches` y su `staff` completo (con email resuelto contra Supabase Auth, igual que `GET /staff`, más un diagnóstico de acceso por persona: bloqueos de PIN y de ingreso, último ingreso, estado del correo de recuperación y dispositivos de notificación; ver doc 59). Rutas hermanas de solo lectura para OWNER y SUPPORT: `GET /api/v1/restaurants/:restaurantId/attention` (estado operativo por sucursal activa, último pedido y último pago), `.../activity` (cambios de datos hechos desde la plataforma) y `.../fee-summary` (últimos 6 períodos emitidos de comisión)
- `PATCH /api/v1/restaurants/:restaurantId` — edita `name`, `legalName`, `contactPhone` (opcional, `null` lo borra; doc 64), `defaultLanguage`, `timezone`, `currency`, `status` (`ACTIVE`/`INACTIVE`)

Orden de rutas importante: `platform-metrics` esta declarada antes que `:restaurantId` en el controller para que no la capture el param dinamico.

### Sucursales (`staff`)

- `POST /api/v1/branches` (ya existia)
- `GET /api/v1/branches` — si el actor es `ADMIN` en alguna sucursal, devuelve todas las del restaurante; si no, solo las sucursales donde tiene algun rol activo
- `PATCH /api/v1/branches/:branchId` — requiere rol `ADMIN` en esa sucursal especifica. Edita `name`, `address`, `status` y hace merge parcial de `branch_settings` (`qrOrderingEnabled`, `qrPaymentMode`, `splitBillEnabled`, `partialDeliveryEnabled`)

### Analytics (`staff`, rol `ADMIN` o `SUPERVISOR` de la sucursal)

- `GET /api/v1/analytics/branches/:branchId/summary` — mesas totales/ocupadas, sesiones abiertas, ventas de hoy (monto y cantidad de pagos `PAID`), ticket promedio, serie diaria (`dailySeries`), ordenes agrupadas por estado, y top 5 productos
  - acepta `from`/`to` opcionales (`YYYY-MM-DD`, inclusive, deben venir juntos, maximo 92 dias entre ambos). Cuando se pasan, ese mismo rango se usa para `dailySeries`, `ordersByStatus` y `topItems`
  - sin `from`/`to`, cada metrica usa su ventana historica por defecto: `dailySeries` los ultimos 7 dias, `ordersByStatus` el dia de hoy, `topItems` los ultimos 30 dias (comportamiento identico al de antes de aceptar rango)
  - `todayRevenue`, `todayPaymentsCount` y `averageTicket` siempre reflejan el dia de hoy, sin importar el rango pedido

#### Panel de atención (`GET /api/v1/analytics/branches/:branchId/attention`)

Lista lo que el dueño o el supervisor deberían revisar ahora en la sucursal. Roles: `ADMIN` y `SUPERVISOR` de esa sucursal (`BranchAccessService`); otro rol o sucursal ajena responde 403. No lleva parámetros de consulta.

Respuesta:

```json
{
  "items": [
    { "kind": "PRINTERS_OFFLINE", "count": 2, "samples": ["Barra", "Cocina"] },
    { "kind": "UNAVAILABLE_MENU_ITEMS", "count": 5, "samples": ["Ceviche", "Mojito", "Pisco Sour"] }
  ]
}
```

- `items` trae **solo** los tipos con `count > 0`; con todo en orden responde `{ "items": [] }`. El orden es siempre el de la tabla.
- `samples` son hasta 3 textos cortos y legibles (nombres o etiquetas de cuenta, sin repetidos); el campo se omite cuando no hay ejemplos. No son ids: sirven para mostrar el motivo en el panel.
- Los seis tipos se calculan en paralelo (un conteo y una lectura de ejemplos por tipo) y el resultado se guarda 15 s en memoria por sucursal (`branch-attention:<branchId>`, `ATTENTION_CACHE_TTL_MS`). La verificación de rol corre en cada llamada, antes del caché. Las cargas simultáneas de una misma sucursal comparten la misma consulta y un fallo no se guarda. Un cambio puede tardar hasta 15 s en reflejarse.

| `kind` | Qué cuenta | `samples` |
| --- | --- | --- |
| `TAX_DOCUMENTS_FAILED` | Documentos tributarios de la sucursal en `REJECTED` o detenidos: `PENDING` sin próximo intento (`nextAttemptAt` nulo, necesitan reintento manual) o creados hace más de 18 h (el horizonte de reintento automático, doc 45) | Etiqueta de la cuenta (`Ticket #N`, `Mesa virtual` o nombre de la mesa); si no hay, `Folio N`; si tampoco, `Boleta`. Más recientes primero |
| `PRINTERS_OFFLINE` | Impresoras activas de la sucursal con estado `OFFLINE` o `ERROR` (doc 48) | Nombre de la impresora, en orden alfabético |
| `TERMINAL_CHARGES_UNKNOWN` | Cobros con terminal de tarjeta en estado `UNKNOWN` de la sucursal (doc 49) | Etiqueta de la cuenta o, si no hay, nombre del terminal. Más recientes primero |
| `PAYMENT_ACCOUNT_ERROR` | Cuentas de pago **del restaurante** (no de la sucursal) en `ERROR`, o `CONNECTED` con el token de acceso ya vencido | `Mercado Pago` o `Transbank` |
| `STALE_TABLES` | Sesiones de mesa activas de mesas reales (sin mesas virtuales) abiertas hace más de 30 minutos (constante `STALE_TABLE_SESSION_MINUTES`) | Nombre de la mesa, las más antiguas primero |
| `UNAVAILABLE_MENU_ITEMS` | Productos con `isAvailable = false` de la carta publicada de la sucursal | Nombre del producto, en orden alfabético |

Implementación: `src/modules/analytics` (`domain/attention.ts`, `application/get-branch-attention.service.ts`, `infrastructure/prisma/branch-attention.prisma.repository.ts`).

### Estados de cuenta de plataforma (`platform_admin`)

Comisión mensual de Sazono sobre las ventas netas de cada restaurante (módulo `src/modules/platform-billing`). El diseño y la fórmula están en `docs/34-estado-de-cuenta-mensual.md` del repositorio raíz; aquí queda el contrato implementado. Todas las rutas son `/api/v1/platform/statements`, solo para `PLATFORM_ADMIN`, y reciben el período como `YYYY-MM` (un período mal formado o futuro responde 400).

| Método y ruta | Descripción |
| --- | --- |
| `GET ?period=YYYY-MM` | `{ period, rows[], totals }`: una fila por restaurante facturable del mes. Montos como string con 2 decimales. Fila: `restaurantId`, `restaurantName`, `legalName`, `taxId`, `restaurantStatus`, `period`, `branches[{ branchId, name, netSales }]`, `grossSales`, `tipsTotal`, `refunds`, `discounts`, `carryOver`, `netSales`, `feeBps`, `feeAmount`, `status`, `frozen`, `notes`, `issuedAt`, `paidAt` |
| `GET export?period=&format=csv` | CSV `;` con BOM, archivo `estado-de-cuenta-<período>.csv`. Declarada antes de `:restaurantId` |
| `GET :restaurantId?period=` | Detalle de auditoría `{ statement, branches[], days[], methods[] }`; si el estado ya está congelado usa el desglose guardado |
| `POST :period/finalize` | Congela el mes como `ISSUED` para los restaurantes que aún no lo están. Solo meses terminados. Idempotente. Responde `{ period, finalized, alreadyFrozen }` y audita `PLATFORM_STATEMENTS_FINALIZED` |
| `POST :restaurantId/:period/reissue` | Reemite un estado `VOID` (ver abajo) |
| `PATCH :restaurantId/:period` | Cuerpo `{ status: PAID \| WAIVED \| VOID, notes? }` (`notes` hasta 500 caracteres). Responde la fila actualizada y audita `PLATFORM_STATEMENT_STATUS_CHANGED` |

La lista incluye los restaurantes `INACTIVE` que tuvieron ventas en el período (`restaurantStatus: INACTIVE`), los mismos que `finalize` congela; comprobado en QA desactivando y reactivando un restaurante de prueba.

Estados: `DRAFT` (calculado en vivo con los datos actuales; la fila que guarda el programador es solo un marcador) → `ISSUED` (congelado) → `PAID`, `WAIVED` o `VOID`. Con `PATCH` solo se permiten `ISSUED` → `PAID`/`WAIVED`/`VOID`, `PAID` → `VOID` y `WAIVED` → `VOID`; cualquier otra transición responde 400 (`Transición no permitida`), una fila inexistente 404, exonerar o anular sin `notes` 400 y una fila que cambió mientras se editaba 409. El neto del mes es ventas brutas menos reembolsos más el arrastre del mes anterior; los descuentos se informan pero no se restan. Un neto negativo da comisión 0 y se arrastra al mes siguiente.

#### Reemisión de un estado anulado

`POST /api/v1/platform/statements/:restaurantId/:period/reissue` (sin cuerpo) devuelve a `ISSUED` un estado de cuenta que se anuló por error o con cifras que cambiaron.

- Solo para un mes ya terminado (en `America/Santiago`) y para una fila guardada en estado `VOID`. Un mes en curso responde 400; un restaurante inexistente o sin fila para ese período, 404; una fila que no está `VOID`, 400 (`Solo se puede reemitir un estado de cuenta anulado.`).
- Recalcula con los datos de hoy (ventas, propinas, descuentos, reembolsos y arrastre), toma el `platformFeeBps` actual del restaurante y reemplaza el desglose guardado. La fila queda `ISSUED` con `issuedAt` nuevo, `paidAt` y `notes` en `null`.
- El cambio es condicional al estado `VOID` en la misma transacción: si otra persona la modificó entre tanto responde 409 y no escribe nada.
- Audita `PLATFORM_STATEMENT_REISSUED`: `before` con el período, el estado, las notas, las ventas netas y la comisión de antes; `after` con el período, el estado, las ventas netas y la comisión de después.
- Responde la fila actualizada, igual que `PATCH`. No hay otra forma de salir de `VOID`.

Programador: `PlatformStatementsScheduler` revisa cada 15 minutos y, desde el día 1 a las 03:00 (`America/Santiago`), crea las filas `DRAFT` del mes anterior de los restaurantes facturables que aún no tienen fila (si el día 1 no corrió, lo hace en la primera revisión posterior). Queda apagado con `NODE_ENV=test` o `PLATFORM_FEE_SCHEDULER_ENABLED=false` (doc 55).

## Reglas activas

- `platform_admin` no administra restaurantes distintos del bootstrap salvo por estos endpoints; no hay borrado fisico de restaurantes, solo `status: INACTIVE`
- `PATCH /branches/:branchId` exige `ADMIN` de esa sucursal puntual (no basta ser `ADMIN` de otra sucursal del mismo restaurante)
- `PATCH /staff/:staffUserId` tiene sus propias reglas de proteccion (ver doc 07)
- todos los montos de analytics/metrics son strings numericos con 2 decimales, igual que el resto de la API de dinero

## Alcance actual

- el platform admin puede ver y editar cualquier restaurante, ver su equipo completo con correos, y activarlo/desactivarlo
- un `ADMIN` de restaurante puede ver y editar sus sucursales sin pasar por soporte
- ambos dashboards del frontend (plataforma y restaurante) tienen datos reales que consumir en vez de placeholders

## Lo que falta despues

- listado/gestion de sucursales inactivas o archivadas con filtros
- borrado fisico o purga de restaurantes/sucursales
- monetizacion real de la plataforma: `platform-metrics` muestra las ventas netas de los restaurantes y la comision mensual de Sazono segun los estados de cuenta (`/platform/statements`); el cobro automatico de esa comision sigue pendiente

Ya resuelto en el slice de huecos incrementales (ver doc frontend 09):

- filtro de rango de fechas custom en `GET .../summary` (antes eran ventanas fijas: hoy, 7 dias, 30 dias)
