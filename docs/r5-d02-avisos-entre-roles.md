# Avisos entre roles y canal en vivo de sucursal (R5-D02)

## Objetivo

Dos piezas del módulo `notifications`, sin servicios externos nuevos:

1. **Canal en vivo (`GET /api/v1/notifications/pulse`)**: espera larga (long-poll de hasta 25 s) que avisa a la pantalla qué tema cambió en su sucursal (`kitchen`, `floor`, `alerts`) para que refresque solo esas consultas. Reduce de unos 8 s a 1-3 s lo que tarda cocina en ver un pedido nuevo y el salón en ver un ticket listo. Los sondeos actuales de la UI se mantienen como red de seguridad.
2. **Avisos entre roles (`POST` y `GET /api/v1/notifications/alerts`)**: cualquier persona del equipo manda un aviso corto (1 a 140 caracteres) a uno o más roles de su sucursal («Agotado: salmón» de cocina a meseros). Llega como push FCM a la app Android y queda en una lista de las últimas 24 horas.

La UI (campana en el encabezado) y la documentación de la app Android están en `sazono-ui` y `sazono-staff-app`. El estado de leído/no leído vive en el navegador, no en el servidor.

## Variable de entorno `BRANCH_PULSE_ENABLED`

Misma mecánica que `SWAGGER_ENABLED` y `CARD_TERMINALS_ALLOW_SIMULATED` (`validate-environment.ts`):

| Entorno | Valor por defecto |
| --- | --- |
| `NODE_ENV` distinto de `production` (desarrollo, QA local, test) | `true` |
| `NODE_ENV=production` | `false` |

Un valor explícito manda siempre. Si la variable viene vacía o ausente se aplica el default por entorno.

**Instrucción para el dueño:** el canal viene apagado en producción. Para encenderlo, poner `BRANCH_PULSE_ENABLED=true` en Render, después de confirmar el plan de Vercel (ver "Costo"). Con el canal apagado, `GET /notifications/pulse` responde de inmediato `{ "enabled": false, "cursor": 0, "changed": [] }` (después de validar el acceso) y la UI no vuelve a intentarlo durante 10 minutos; las pantallas siguen con el sondeo de siempre y los avisos con campana funcionan igual. Al arrancar, el backend deja en el log si el canal está habilitado.

## Canal en vivo

### Contrato

`GET /api/v1/notifications/pulse?branchId=<uuid>&cursor=<int>&wait=<0..28>`

- Auth: JWT de staff (`JwtAuthGuard` + `ProfileTypeGuard` STAFF) y `BranchAccessService.ensureAccess` sobre `branchId` con los 6 roles. El acceso se revisa antes de esperar; no se retiene ninguna conexión de base durante la espera.
- `cursor` (entero de 0 a `Number.MAX_SAFE_INTEGER`, opcional): sin cursor responde de inmediato con el cursor actual y `changed: []`. Con cursor responde en cuanto algún tema cambió después de él, o al vencer `wait` con `changed: []` y el mismo cursor.
- `wait` (entero de 0 a 28, por defecto 25): segundos de espera. `wait=0` responde de inmediato.
- Respuesta 200: `{ enabled: boolean, cursor: number, changed: ('kitchen' | 'floor' | 'alerts')[] }`. El cliente pasa `cursor` tal cual en la siguiente llamada.
- Cabecera `Cache-Control: private, no-store`.
- Errores: 400 `VALIDATION_FAILED` (parámetros inválidos o no permitidos), 401 `UNAUTHORIZED` o `RESTAURANT_INACTIVE`, 403 `FORBIDDEN` o `BRANCH_INACTIVE` (sin rol en la sucursal, otro restaurante, `branchId` inexistente o platform admin), 429 `RATE_LIMITED`.
- Límite: 60 llamadas por minuto por usuario (`@Throttle`, cubeta propia de la ruta). El cliente nunca abre dos esperas con menos de 1,5 s de diferencia (máximo 40 por minuto).

### Cursor, temas y resincronización

`BranchPulseHub` (`application/branch-pulse.hub.ts`) guarda en memoria, por sucursal, un contador `seq` y el último valor de `seq` de cada tema. El contador parte del instante de arranque del proceso (`Date.now()`), así que el cursor es monótono y comparable entre reinicios:

- `bump(branchId, topics)` suma 1 a `seq` y marca solo los temas pedidos; despierta las esperas de esa sucursal.
- Un cursor **anterior al arranque** del proceso (reinicio) o **mayor que el cursor actual** (otra instancia o reloj atrasado) fuerza una resincronización completa: responde de inmediato los 3 temas. Nunca se pierde un cambio por un cursor desalineado.
- La espera es at-least-once (un cambio puede notificar dos veces, nunca ninguna) y el cliente es idempotente porque solo invalida consultas.
- Dos `bump` del mismo turno del event loop se ven en una sola respuesta (el cursor se evalúa en un microtask posterior al despertar).
- La espera se cancela con `request.on('close')` y al apagar el proceso (`OnModuleDestroy` despierta todas). Cada espera limpia siempre su listener, su temporizador y su señal de aborto.

### Mapa evento a tema

`BranchPulseListener` traduce eventos de dominio (`EventEmitter2`) a temas. Los handlers son síncronos, no esperan nada y cada uno atrapa sus errores (`Logger.warn`, nunca propagan).

| Evento | Temas | Origen |
| --- | --- | --- |
| `order.created` | `kitchen`, `floor` | ya existía |
| `station-ticket.status-changed` | `kitchen`, `floor` | nuevo, `update-station-ticket-status.service.ts`: tras cualquier cambio de estado aplicado (no en el no-op de mismo estado ni en un duplicado concurrente ya aplicado). Pasar un ticket a `IN_PROGRESS` cambia el estado de la orden a `IN_PREPARATION`, que es lo que muestran salón y mostrador |
| `station-ticket.reported` | `kitchen` | ya existía |
| `order.cancelled` | `kitchen`, `floor` | nuevo, `cancel-order.service.ts`: solo cuando la orden se anuló |
| `table-assistance.requested` | `floor` | ya existía |
| `table-assistance.acknowledged` | `floor` | nuevo, `table-assistance.service.ts`: solo si había una solicitud que borrar |
| `staff-alert.created` | `alerts` | nuevo, `create-staff-alert.service.ts` |
| `branch-pulse.bump` | los que traiga `{ branchId, topics }` | genérico: cualquier otra unidad puede emitirlo tras su commit para sumar un cambio sin editar el hub |

Los eventos se emiten siempre después del commit y nunca dentro de `$transaction` (mismo patrón que `order.created`). Lo que no emite (entregar orden, cerrar mesa, mover o unir mesas, pagos) sigue por sondeo.

### Supuestos y límites

- Estado en memoria de **un solo proceso** (misma hipótesis que la planificación de jobs del doc 55): con una segunda instancia o un reinicio el canal degrada al sondeo, no se rompe nada.
- Varias pestañas del mismo usuario abren cada una su espera; el tope de 60 por minuto lo contiene.
- Render con plan gratis se duerme a los 15 minutos sin tráfico; con el canal encendido y una pantalla visible el servicio deja de dormirse.

### Costo en Vercel

La UI llega al backend a través del proxy `/api/backend/*` de Next, que corre en Vercel con `maxDuration` de 60 s. Cada dispositivo visible en `/staff` o `/staff/kitchen` mantiene una invocación abierta hasta 25 s. No se pudo verificar el plan ni su facturación desde el desarrollo; en el plan Hobby exceder el límite pausa el proyecto entero (también el QR y el login). Por eso el canal viene apagado en producción hasta que el dueño confirme su plan.

## Avisos entre roles

### Tabla `staff_alerts`

Creada por la migración consolidada de la ronda 5 (doc 57): `id`, `branch_id`, `created_by_staff_user_id`, `created_by_role`, `target_roles TEXT[]`, `message`, `created_at`, índice `(branch_id, created_at DESC)`, `CHECK` de largo del mensaje (1 a 140), de cantidad de roles (1 a 6) y de que los roles sean valores del enum `Role`. FK en cascada a `branches` y `staff_users`; sin estado de leído. `target_roles` es `TEXT[]` y no `"Role"[]` porque `@prisma/adapter-pg` lee los arreglos de enum como string; el mapper devuelve `Role[]` con un cast tipado.

### Endpoints

`POST /api/v1/notifications/alerts` (201) con `{ branchId, message, targetRoles }`:

- `message`: se recorta y las secuencias de 2 o más espacios pasan a uno (no se tocan tabuladores ni saltos de línea); de 1 a 140 unidades UTF-16. Se rechaza con 400 cualquier carácter de control Unicode `Cc` (NUL, saltos de línea, tabuladores, C1), U+2028, U+2029 y los controles bidireccionales U+202A a U+202E y U+2066 a U+2069. Los emojis y las secuencias con ZWJ se aceptan.
- `targetRoles`: de 1 a 6 roles sin repetir (`ADMIN`, `SUPERVISOR`, `CASHIER`, `WAITER`, `KITCHEN`, `BAR`).
- Pueden enviar los 6 roles activos de la sucursal. El emisor, su rol (el más alto que tiene en la sucursal) y el `branchId` de la fila salen del servidor, nunca del body.
- 201: `{ alertId, branchId, message, targetRoles, createdAt, sender: { staffUserId, name, role }, mine: true }`.
- Límite de 12 por minuto por usuario. Sin `Idempotency-Key`: reenviar tras perder la respuesta duplica el aviso (inofensivo, aceptado).
- Un único `INSERT` en autocommit, sin `include` (una ida y vuelta). No escribe `audit_logs`: la propia fila registra quién, cuándo y a qué roles. El push y el pulse ocurren después y no bloquean la respuesta.

`GET /api/v1/notifications/alerts?branchId=<uuid>` devuelve un arreglo de hasta 50 avisos (más recientes primero) de las últimas 24 horas, solo los dirigidos a algún rol que la persona tiene en esa sucursal o enviados por ella (`mine: true`). Una sola sentencia con `relationLoadStrategy: 'join'`. ADMIN y SUPERVISOR ven solo lo que va a su rol, no todo. No hay purga automática: la lista solo lee 24 h con índice.

Ambos con `Cache-Control: private, no-store`. Errores comunes: 400 `VALIDATION_FAILED`, 401 `UNAUTHORIZED`, 403 `FORBIDDEN` o `BRANCH_INACTIVE`, 429 `RATE_LIMITED` y 503 `STAFF_ALERTS_UNAVAILABLE`.

### `STAFF_ALERTS_UNAVAILABLE` (503)

`StaffAlertsAvailabilityService` consulta `to_regclass('staff_alerts')` (mismo patrón que `BranchTipConfigService.isAvailable`), cachea el sí para siempre y reintenta el no cada 30 s. Si la tabla aún no está migrada, `POST` y `GET` de avisos responden 503 con `code: STAFF_ALERTS_UNAVAILABLE`; el pulse no depende de la tabla. La UI oculta la campana y vuelve a probar cada 5 minutos.

### Push FCM

`StaffAlertPushListener` escucha `staff-alert.created` y llama `PushNotificationService.notifyBranchRoles` con título `Aviso de {nombre} ({rol})` (rol en español: Administrador, Supervisor, Cajero, Mesero, Cocina, Barra), cuerpo igual al mensaje y `data: { type: 'staff-alert.created', alertId, branchId }`. Destinatarios: usuarios `ACTIVE` con rol `ACTIVE` en la sucursal y un rol destino, **menos el emisor** (quinto parámetro opcional `excludeStaffUserIds` de `notifyBranchRoles`; la firma anterior sigue igual). Respeta `soundEnabled` y los canales `sazono_alerts` y `sazono_silent`. Es un no-op seguro si Firebase no está configurado (`FIREBASE_*` en Render). El push de avisos sale en español, sin localizar por dispositivo.

La app Android no requiere cambios nativos: el WebView ya muestra notificaciones locales para cualquier `data.type`.

## Matriz de quién recibe qué

| Quién | Pulse | Push | Lista de avisos |
| --- | --- | --- | --- |
| Rol destino en la sucursal | tema `alerts` | sí (si Firebase y token) | sí |
| Emisor | tema `alerts` | no | sí (`mine: true`) |
| Otros roles de la sucursal (incluidos ADMIN y SUPERVISOR) | tema `alerts` (solo nombre de tema, sin contenido) | no | no |
| Personas de otra sucursal u otro restaurante, platform admin | no (403) | no | no (403) |

## Pruebas en QA

- Etiquetar todo con `AUD-D02`.
- En Belifest hay tokens FCM Android reales de roles `WAITER` y `SUPERVISOR`: no enviar avisos de prueba a esos roles allí. Probar en una sucursal AUD creada con la API de administración de plataforma.
- Las filas de prueba no se borran por API: salen de la lista a las 24 h y se eliminan con la sucursal por la FK en cascada.
- Specs: `npx jest src/modules/notifications src/modules/kitchen src/modules/orders src/modules/floor src/common/config`.
