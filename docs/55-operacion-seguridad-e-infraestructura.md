# Operación, seguridad e infraestructura del backend

Resumen de las reglas de arranque, cabeceras, errores, salud y jobs en proceso. Las variables están en `.env.example` y su validación en `src/common/config/validate-environment.ts`.

## Configuración que falla cerrado en producción

La validación (`validateEnvironment`, enganchada en `ConfigModule.forRoot({ validate })`) corre al arrancar, antes de atender tráfico. Con `NODE_ENV=production` el backend no arranca si:

- `JWT_ACCESS_TOKEN_SECRET` o `JWT_REFRESH_TOKEN_SECRET` tienen menos de 32 caracteres, empiezan con `change-me` (sin distinguir mayúsculas) o son iguales entre sí (`openssl rand -hex 32`).
- Falta `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY` o `DATABASE_URL` (una variable vacía o solo con espacios cuenta como faltante).
- Faltan a la vez `PRINTING_PAIRING_SECRET` y `PAYMENTS_ENCRYPTION_KEY`: basta con una de las dos. `PRINTING_PAIRING_SECRET` firma los códigos de emparejamiento de impresión y, si no está, se usa `PAYMENTS_ENCRYPTION_KEY` (fuera de producción, sin ninguna de las dos, se usa un valor fijo de desarrollo).

El mensaje nombra las variables, nunca imprime sus valores, y junta los problemas de secretos JWT y de variables obligatorias en un solo error (`Configuración insegura para producción: ...`).

Validaciones que cortan el arranque en cualquier entorno:

- `NODE_ENV`, si se define, debe ser `development`, `test` o `production`; otro valor (por ejemplo `staging`) no arranca.
- Las variables opcionales con una línea vacía o solo con espacios (`PROXY_SHARED_SECRET=`, `PRINTING_PAIRING_SECRET=`, `MERCADOPAGO_ENVIRONMENT=`...) se tratan como no definidas: `validateEnvironment` descarta todo valor en blanco antes de validar, de modo que el `.env.example` copiado sin cambios, o una variable de Render dejada vacía, arranca igual que si faltara. Un valor no vacío sí se valida (`PROXY_SHARED_SECRET` y `PRINTING_PAIRING_SECRET`, si existen, necesitan al menos 32 caracteres) y los chequeos de producción siguen intactos.
- `MERCADOPAGO_ENABLED=true` exige `MERCADOPAGO_CLIENT_ID`, `MERCADOPAGO_CLIENT_SECRET`, `MERCADOPAGO_OAUTH_REDIRECT_URI`, `MERCADOPAGO_WEBHOOK_URL`, `MERCADOPAGO_WEBHOOK_SECRET`, `PAYMENTS_OAUTH_UI_RETURN_URL` y `PAYMENTS_ENCRYPTION_KEY`, que debe decodificar a 32 bytes en base64 (`openssl rand -base64 32`).
- `TRANSBANK_ENABLED=true` exige `TRANSBANK_MALL_COMMERCE_CODE`, `TRANSBANK_API_KEY` y `TRANSBANK_RETURN_URL`.
- Un número o un booleano que no se puede interpretar (`PORT=abc`) no corta el arranque: toma el valor por defecto de la variable. Los booleanos aceptan `true`, `1`, `yes`, `on`, `false`, `0`, `no` y `off`, sin distinguir mayúsculas.

Defaults que dependen del entorno (se puede forzar con la variable explícita). Sin `NODE_ENV` cuenta como fuera de producción, y el default solo se aplica si la variable no está definida o viene vacía; un valor explícito manda en cualquier entorno:

| Variable | Fuera de producción | Producción |
| --- | --- | --- |
| `SWAGGER_ENABLED` | `true` (`/docs`) | `false` |
| `CARD_TERMINALS_ALLOW_SIMULATED` | `true` | `false` |
| `BRANCH_PULSE_ENABLED` | `true` | `false` |

`BRANCH_PULSE_ENABLED` enciende el canal en vivo de sucursal (`GET /notifications/pulse`, espera de hasta 25 s por pantalla visible en `/staff` y `/staff/kitchen`). En producción viene apagado hasta que el dueño ponga `BRANCH_PULSE_ENABLED=true` en Render, después de confirmar el plan de Vercel del proxy (cada dispositivo mantiene una invocación abierta hasta 25 s). Apagado, el endpoint responde `{ enabled: false }` y las pantallas siguen con el sondeo. Estado en memoria de un solo proceso. Detalle en `docs/r5-d02-avisos-entre-roles.md`.

Un QA que corra con `NODE_ENV=production` debe poner `SWAGGER_ENABLED=true` y `CARD_TERMINALS_ALLOW_SIMULATED=true` si quiere conservar `/docs` y los terminales simulados. Con la bandera en `false`, crear, reactivar o cobrar con un terminal `SIMULATED` responde 400 con `code: SIMULATED_TERMINALS_DISABLED`.

Otras variables que cambian el comportamiento en producción (el default del código vale en todos los entornos):

| Variable | Default | Comportamiento |
| --- | --- | --- |
| `PAYMENTS_QR_GATEWAY_REQUIRED` | `true` | Con `true`, un pago QR de un restaurante sin pasarela utilizable se rechaza. Con `false` un restaurante sin pasarela conectada registra el pago QR sin cobro real (solo QA o demo) y en producción el arranque solo registra una advertencia: no falla. Un restaurante con cuenta conectada se rechaza igual sin checkout. Detalle en el doc 24 |
| `CORS_ENABLED` y `CORS_ORIGIN` | `true` y `*` | En producción `CORS_ORIGIN=*` se ignora (ver "Cabeceras y CORS") |
| `PROXY_SHARED_SECRET` | sin definir | Apagado: se usa la IP del socket. Definido (mínimo 32 caracteres) activa la IP real reenviada por la UI (ver la sección siguiente) |
| `TRUST_PROXY_HOPS` | `0` (de 0 a 10) | Saltos de proxy confiables para `req.ip`; no se recomienda con una URL de backend pública |
| `PRISMA_CONNECT_ON_STARTUP` | `false` | Con `true` el arranque espera la conexión a la base (`$connect()`); con `false` conecta de forma diferida. El `.env.example` lo sugiere en `true` para producción |

## IP real del cliente detrás del proxy de la UI

El navegador nunca llama al backend directo: todo pasa por `/api/backend` de sazono-ui. Para que el límite de peticiones y la auditoría usen la IP del visitante y no la del proxy:

1. Definir el mismo valor aleatorio de al menos 32 caracteres en el backend (`PROXY_SHARED_SECRET`) y en la UI (`BACKEND_PROXY_SECRET`). Si `PROXY_SHARED_SECRET` existe con menos de 32 caracteres, el backend no arranca.
2. La UI agrega `X-Sazono-Client-Ip` y `X-Sazono-Proxy-Secret` solo cuando conoce la IP y tiene el secreto.
3. El backend reemplaza `req.ip` únicamente si el secreto coincide (comparación en tiempo constante) y la IP es válida; el header del secreto se elimina de la petición y se redacta en los logs. Sin `PROXY_SHARED_SECRET` (variable ausente o en blanco) el mecanismo está apagado y se usa la IP del socket. Al arrancar con el mecanismo activo se registra `Forwarded client IP enabled`.

`TRUST_PROXY_HOPS` sigue disponible pero no se recomienda para una URL de backend pública (cualquiera podría enviar su propio `X-Forwarded-For`).

El contador de peticiones agrupa IPv4-mapeadas (`::ffff:a.b.c.d`) con la IPv4 y las IPv6 por prefijo `/64`; los dispositivos de impresión (`Authorization: Device <token>`) cuentan por token y no por IP. El cupo por defecto es `THROTTLE_LIMIT` (100) peticiones cada `THROTTLE_TTL_SECONDS` (60) por ruta y cliente; las rutas que declaran su propio `@Throttle` (por ejemplo el alta pública de leads, 3 por minuto) usan ese límite. Con la IP real, todos los equipos de un mismo local comparten el cupo por ruta: si un restaurante con varias tablets recibe 429, subir `THROTTLE_LIMIT` (por ejemplo 600).

## Tracker de límites sin sesión

El tracker global (`createThrottleTracker`) crea un cubo por cada `Authorization: Device <20-200 caracteres>` sin verificar el token, así que un anónimo evade un límite por IP rotando esa cabecera. Las rutas públicas sensibles (`POST /auth/password/forgot`, `POST /auth/password/reset` y `POST /leads`) usan `ipOnlyThrottleTracker` (`src/common/http/ip-throttle-tracker.ts`), que ignora `Authorization` y cuenta solo por IP. Para que sea la IP real del cliente deben estar definidos `PROXY_SHARED_SECRET` y `BACKEND_PROXY_SECRET`.

## Cabeceras y CORS

Todas las respuestas llevan `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`, `Strict-Transport-Security` y `X-Permitted-Cross-Domain-Policies`; `X-Powered-By` está desactivado. No se define CSP porque la API solo devuelve JSON y Swagger UI necesita scripts en línea.

CORS (`CORS_ENABLED`, por defecto `true`, y `CORS_ORIGIN`, por defecto `*`): con `CORS_ORIGIN=*` en producción el comodín se ignora y no se emiten cabeceras CORS (el arranque registra la advertencia `CORS_ORIGIN=* se ignora en produccion`); fuera de producción se refleja el origen sin credenciales. Una lista explícita separada por comas sigue funcionando con credenciales. La UI llama al backend desde su servidor, por lo que en producción basta `CORS_ENABLED=false` o la lista de orígenes que de verdad necesiten acceso.

Las respuestas JSON de 1 KiB o más se comprimen con gzip cuando el cliente acepta `gzip`, y todo lo que cuelga de `/api/v1/reports` responde con `Cache-Control: private, no-store`.

## Sesiones y refresh tokens

- La tabla `auth_refresh_tokens` (migración de la ronda 5) guarda una fila por refresh token emitido; ver doc 05, "Sesiones de refresco en el servidor". Sin la tabla el backend sigue en modo sin estado y avisa una vez en el log.
- **Kill switch**: rotar `JWT_REFRESH_TOKEN_SECRET` cierra todas las sesiones de golpe (también los tokens anteriores al despliegue, que no tienen fila). Hacerlo a mitad de turno saca a todo el personal; por defecto no se rota.
- **Límite de refresh por perfil**: `POST /auth/refresh` y `POST /auth/logout` limitan 30 por minuto por `profileId` cuando el cuerpo trae un refresh token con firma válida y no vencido; con un token inválido el límite cae a la IP. Quien tenga un refresh token válido (aunque revocado) puede consumir el cupo de su dueño en esas dos rutas durante un minuto.
- **Lista de sesiones cerradas en memoria**: vive en cada proceso (hoy hay un solo proceso, ver "Jobs en proceso e instancias"). Con más de una instancia, otra instancia no la conoce hasta reiniciar; el respaldo es la consulta a la base de datos de `/auth/me` y `/auth/refresh` y el vencimiento del access token. Mover la lista a un almacén compartido junto con el caché de `BranchAccessService` cuando haya una segunda instancia.
- **Rama legacy de refresh**: `AuthService.refresh` canjea por una familia nueva los refresh tokens sin `sid` o sin `jti`; debe eliminarse 30 días después del despliegue (los últimos vencen entonces).
- **Consultas útiles**: reuso detectado: `SELECT created_at, entity_id, restaurant_id, ip FROM audit_logs WHERE action = 'AUTH_SESSION_REUSE_DETECTED' ORDER BY created_at DESC`; cierres globales: `action = 'AUTH_LOGOUT_ALL'`. Sesiones vivas de una persona: `SELECT family_id, max(issued_at) FROM auth_refresh_tokens WHERE profile_id = '<id>' AND revoked_at IS NULL AND expires_at > now() GROUP BY family_id`.
- Con `JWT_ACCESS_TOKEN_EXPIRES_IN` más corto se generan más filas y renovaciones por día (unas 120 por día con 10 personas y access de 1 h; unas 480 con 15 min); la purga por familia mantiene la tabla pequeña.

## Contrato de errores

Un filtro global (`AllExceptionsFilter`) normaliza toda respuesta de error a:

```json
{ "statusCode": 409, "error": "Conflict", "code": "UNIQUE_VIOLATION", "message": "..." }
```

- Los errores de dominio conservan su `code` y sus campos extra; si no traen `code` se asigna uno por estado (`BAD_REQUEST`, `UNAUTHORIZED`, `FORBIDDEN`, `NOT_FOUND`, `CONFLICT`, `PAYLOAD_TOO_LARGE`, `RATE_LIMITED`, ...).
- Validación de DTOs: `code: VALIDATION_FAILED` y `message` sigue siendo un arreglo de textos (compatibilidad con clientes antiguos).
- 429 del limitador: `code: RATE_LIMITED`, mensaje en español y `retryAfterSeconds` cuando el header `Retry-After` está presente.
- Prisma: `P2002` es 409 `UNIQUE_VIOLATION` (con `fields`), `P2003` es 409 `FOREIGN_KEY_VIOLATION`, `P2025` es 404 `NOT_FOUND`, `P2023` es 400 `INVALID_INPUT`, `P2024`/`P2028` son 503 `SERVICE_BUSY` con `Retry-After: 2`, `P2034` es 503 `WRITE_CONFLICT` con `Retry-After: 1`, base inalcanzable es 503 `DATABASE_UNAVAILABLE`.
- Todo lo demás es 500 `INTERNAL_ERROR` con un mensaje genérico en español y `requestId` (el mismo `x-request-id` de los logs). El detalle solo queda en el log.

## Salud

- `GET /api/v1/health`: liveness constante, sin base de datos y sin límite de peticiones. Es el que debe usar un health check de plataforma.
- `GET /api/v1/health/ready`: readiness; ejecuta `SELECT 1` con un máximo de 2 s y, si falla, responde 503 con `status: "down"` y `code: DATABASE_UNAVAILABLE` (más `statusCode`, `error`, `message` y `requestId` del contrato de errores). Úsalo para el monitor de uptime y alertas, no para reiniciar la instancia (un bache de la base no debe reiniciar el servicio).
- `GET /` conserva su respuesta anterior.

## Versión mínima de la app Android

`GET /api/v1/app-config/staff-app` es público (sin token; una cabecera `Authorization` se ignora), no consulta la base de datos, no lleva `Cache-Control` y tiene su propio límite de 60 peticiones por minuto por cliente. Responde `{ minVersionCode, latestVersionName, downloadUrl }` a partir de tres variables de entorno:

- `STAFF_APP_MIN_VERSION_CODE`: entero entre 0 y 1000000. Por defecto `0` = nunca bloquear. Un valor negativo, decimal o mayor a 1000000 hace fallar el arranque; uno no numérico se toma como 0.
- `STAFF_APP_LATEST_VERSION_NAME`: texto de hasta 20 caracteres, solo informativo.
- `STAFF_APP_DOWNLOAD_URL`: URL `https` obligatoria si se define. Puede ser un enlace de Play Store (`https://play.google.com/store/apps/details?id=com.sazono.staff`) o un archivo externo; la UI solo pinta el botón si el host es distinto del de la UI.

La versión mínima la aplica solo la UI dentro de la app Android (pantalla Actualiza la app); la web nunca consulta el endpoint y el backend no rechaza peticiones por versión. Cualquier error del endpoint (404 de un backend antiguo, 429, 5xx, red) significa no bloquear.

Orden de despliegue: instalar la versión nueva en TODAS las tabletas antes de subir el mínimo. Para destrabar, poner `STAFF_APP_MIN_VERSION_CODE=0` y redesplegar (cambiar el valor requiere reiniciar). La impresión sigue funcionando mientras se muestra Actualiza la app, porque el cliente de impresión corre fuera del AdminShell. En producción conviene tener `PROXY_SHARED_SECRET` configurado para que el límite sea por cliente y no por la IP del proxy.

## Jobs en proceso e instancias

Los jobs corren con `setInterval` (`SchedulerRegistry` de `@nestjs/schedule`) dentro de cada instancia, sin bloqueo entre instancias. Cada uno tiene su bandera `*_ENABLED` (por defecto `true`):

| Bandera | Qué hace | Frecuencia por defecto | Condición adicional |
| --- | --- | --- | --- |
| `PRINTING_WORKER_ENABLED` | worker de transportes de impresión y su reconciliador | 10 s en reposo (`PRINTING_IDLE_INTERVAL_MS`), 2 s con actividad (`PRINTING_WORKER_INTERVAL_MS`) y 60 s (`PRINTING_RECONCILE_INTERVAL_MS`) | siempre apagado con `NODE_ENV=test` |
| `TAX_DOCUMENTS_WORKER_ENABLED` | emisión de documentos tributarios (outbox) | 15 s (`TAX_DOCUMENTS_WORKER_INTERVAL_MS`) | siempre apagado con `NODE_ENV=test` |
| `CARD_TERMINAL_WORKER_ENABLED` | reconciliador de cobros con terminal de tarjeta | 20 s en reposo (`CARD_TERMINAL_IDLE_INTERVAL_MS`), 4 s con cobros activos (`CARD_TERMINAL_WORKER_INTERVAL_MS`) | siempre apagado con `NODE_ENV=test` |
| `REFUND_RECONCILIATION_ENABLED` | conciliación de reembolsos de pasarela pendientes | 2 min (`REFUND_RECONCILIATION_INTERVAL_MS`) | siempre apagado con `NODE_ENV=test` |
| `MERCADOPAGO_RECONCILIATION_ENABLED` | conciliación de intentos de pago `PENDING` en Mercado Pago | 5 min (`MERCADOPAGO_RECONCILIATION_INTERVAL_MS`) | solo con `MERCADOPAGO_ENABLED=true` y `MERCADOPAGO_API_MODE=orders` |
| `TRANSBANK_RECONCILIATION_ENABLED` | conciliación de intentos de pago `PENDING` en Transbank | 5 min (`TRANSBANK_RECONCILIATION_INTERVAL_MS`) | solo con `TRANSBANK_ENABLED=true` |
| `COUNTER_SESSIONS_SWEEP_ENABLED` | vence las mesas virtuales abiertas hace más de 12 h sin órdenes en curso recientes | 15 min (fijo) | |
| `READY_ORDERS_AUTO_DELIVER_ENABLED` | entrega automática de órdenes listas según el ajuste de la sucursal (no aplica a mesas virtuales) | 30 s (fijo) | |
| `QR_UNPAID_ORDERS_EXPIRE_ENABLED` | expira las órdenes QR sin pagar que llevan más de 30 min sin cambios | 5 min (fijo) | |
| `PAYMENTS_MAINTENANCE_ENABLED` | verificación de integridad de cobros y purga de eventos de webhook (doc 12) | 6 h (fijo) | siempre apagado con `NODE_ENV=test` |
| `MAIL_WORKER_ENABLED` | envío de la bandeja de correo `email_outbox` (aviso de lead y recuperación de contraseña, doc `r5-d09-correo-transaccional`) | 10 s (`MAIL_WORKER_INTERVAL_MS`) más un tick inmediato al encolar | solo con `MAIL_API_KEY`, `MAIL_FROM` y `UI_PUBLIC_URL` definidas; siempre apagado con `NODE_ENV=test` |
| `PLATFORM_FEE_SCHEDULER_ENABLED` | borradores mensuales de estados de cuenta de plataforma (doc 14) | revisa cada 15 min y crea los del mes anterior desde el día 1 a las 03:00 `America/Santiago` | siempre apagado con `NODE_ENV=test` |

El diseño asume una sola instancia en producción. Durante un deploy con solapamiento los cambios de estado son idempotentes (updates condicionales, unique `(restaurant_id, period_month)` en `platform_fee_statements`, `FOR UPDATE SKIP LOCKED` en impresión y documentos tributarios); lo único que se duplica son consultas de estado al proveedor. El contador `reconcileAttempts` de los reembolsos solo avanza si el reembolso no cambió desde que se leyó, así dos instancias no escalan un reembolso a revisión manual antes de tiempo.

Si algún día hay una segunda instancia, apagar sus jobs con `PRINTING_WORKER_ENABLED`, `TAX_DOCUMENTS_WORKER_ENABLED`, `CARD_TERMINAL_WORKER_ENABLED`, `REFUND_RECONCILIATION_ENABLED`, `MERCADOPAGO_RECONCILIATION_ENABLED`, `TRANSBANK_RECONCILIATION_ENABLED`, `COUNTER_SESSIONS_SWEEP_ENABLED`, `READY_ORDERS_AUTO_DELIVER_ENABLED`, `QR_UNPAID_ORDERS_EXPIRE_ENABLED`, `PAYMENTS_MAINTENANCE_ENABLED`, `MAIL_WORKER_ENABLED` y `PLATFORM_FEE_SCHEDULER_ENABLED`, o construir un helper de lock con `pg_try_advisory_lock` sobre una conexión dedicada (no sirve usar `$queryRaw` porque el pool cambia de conexión entre la llamada de lock y la de unlock).

Apagar los jobs no cubre el estado que cada instancia guarda en su propia memoria (se pierde al reiniciar y no se comparte):

- Los contadores del limitador de peticiones (`ThrottlerModule` con su almacenamiento por defecto).
- El `CACHE_STORE` (`InMemoryCacheStore`, un `Map` de hasta 5000 entradas): los intentos fallidos de login (5 seguidos por correo bloquean el login con 429 `LOGIN_LOCKED` durante 15 min), los roles del staff y el estado activo de su restaurante y sus sucursales (20 s), los ajustes de piso de la sucursal (asignación de mesas, entrega automática y entrega parcial; 30 s), la zona horaria de la sucursal (5 min), la carta pública del QR (30 s; la clave incluye una marca por sucursal que se renueva al instante cuando alguien marca un producto u opción como agotado o lo reactiva, así que el cambio no espera los 30 s), el correo de la identidad en Supabase (10 min), los avisos del comensal (20 min, doc 08) y el panel de atención (15 s, doc 14).
- El aviso que despierta a los dispositivos de impresión que esperan una comanda (`PrintWakeService`, un `EventEmitter` del proceso).

Con dos instancias activas cada una llevaría sus propios contadores y cachés (por ejemplo, un aviso del comensal registrado en una no se vería desde la otra): es parte del supuesto de una sola instancia.

## Cobertura de tests

`npm run test:cov` usa el proveedor `v8` (`coverageProvider` en `package.json`) porque el override de `glob@14` rompe `babel-plugin-istanbul`.

## Regla sin comentarios

El proyecto no lleva comentarios en el código. `npm run lint` ejecuta `project/no-project-comments` sobre `src`, `apps`, `libs`, `test`, `tools`, `scripts/**/*.{js,mjs,cjs}`, `prisma.config.ts`, `eslint.config.mjs` y los demás `*.config.*` de la raíz, y `no-inline-comments` sobre TypeScript. Quedan fuera los archivos generados por herramientas y la migración baseline de Prisma (cambiar su contenido cambia su checksum en `_prisma_migrations`). Los `#` de `.env.example` documentan variables y se mantienen.
