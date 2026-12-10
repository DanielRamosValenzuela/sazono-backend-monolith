# Operación, seguridad e infraestructura del backend

Resumen de las reglas de arranque, cabeceras, errores, salud y jobs en proceso. Las variables están en `.env.example` y su validación en `src/common/config/validate-environment.ts`.

## Configuración que falla cerrado en producción

La validación (`validateEnvironment`, enganchada en `ConfigModule.forRoot({ validate })`) corre al arrancar, antes de atender tráfico. Con `NODE_ENV=production` el backend no arranca si:

- `JWT_ACCESS_TOKEN_SECRET` o `JWT_REFRESH_TOKEN_SECRET` tienen menos de 32 caracteres, empiezan con `change-me` (sin distinguir mayúsculas) o son iguales entre sí (`openssl rand -hex 32`).
- Falta `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY` o `DATABASE_URL` (una variable vacía o solo con espacios cuenta como faltante).
- Falta `PAYMENTS_ENCRYPTION_KEY`, no decodifica a 32 bytes en base64 o es un valor de ejemplo (casi todos sus bytes iguales, por ejemplo todo ceros). Se exige aunque no haya pasarela conectada.
- Falta `PRINTING_PAIRING_SECRET` o es igual a `PAYMENTS_ENCRYPTION_KEY`. Ya no se usa la clave de cifrado como respaldo para firmar los códigos de emparejamiento de impresión (fuera de producción sí: sin ninguna de las dos se usa un valor fijo de desarrollo).
- Falta `PROXY_SHARED_SECRET` (mínimo 32 caracteres, igual a `BACKEND_PROXY_SECRET` de la UI).
- `PAYMENTS_QR_GATEWAY_REQUIRED=false` (aprobaría pagos QR sin cobrar), `CARD_TERMINALS_ALLOW_SIMULATED=true` o `SWAGGER_ENABLED=true`.
- Está definida `MERCADOPAGO_POINT_TEST_ACCESS_TOKEN` (token de prueba de los terminales Point).

El mensaje nombra las variables, nunca imprime sus valores, y junta todos los problemas de producción en un solo error (`Configuración insegura para producción: ...`). El detalle y la tabla de lo que debe fijar el dueño en Render están en `docs/67-endurecimiento-de-seguridad-paquete-3-4.md`. Todo esto solo vale con `NODE_ENV=production`: un QA sin esa variable sigue arrancando con los valores permisivos.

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

Un QA que quiera conservar `/docs` y los terminales simulados debe correr SIN `NODE_ENV=production`: con esa variable, `SWAGGER_ENABLED=true` y `CARD_TERMINALS_ALLOW_SIMULATED=true` impiden el arranque. Con la bandera en `false`, crear, reactivar o cobrar con un terminal `SIMULATED` responde 400 con `code: SIMULATED_TERMINALS_DISABLED`.

Otras variables que cambian el comportamiento en producción (el default del código vale en todos los entornos):

| Variable | Default | Comportamiento |
| --- | --- | --- |
| `PAYMENTS_QR_GATEWAY_REQUIRED` | `true` | Con `true`, un pago QR de un restaurante sin pasarela utilizable se rechaza. Con `false` un restaurante sin pasarela conectada registra el pago QR sin cobro real (solo QA o demo); con `NODE_ENV=production` el arranque falla si vale `false`. Un restaurante con cuenta conectada se rechaza igual sin checkout. Detalle en el doc 24 |
| `CORS_ENABLED` y `CORS_ORIGIN` | `true` y `*` | En producción `CORS_ORIGIN=*` se ignora (ver "Cabeceras y CORS") |
| `PROXY_SHARED_SECRET` | sin definir | Apagado: se usa la IP del socket. Definido (mínimo 32 caracteres) activa la IP real reenviada por la UI (ver la sección siguiente) |
| `TRUST_PROXY_HOPS` | `0` (de 0 a 10) | Saltos de proxy confiables para `req.ip`; no se recomienda con una URL de backend pública |
| `PRISMA_CONNECT_ON_STARTUP` | `false` | Con `true` el arranque espera la conexión a la base (`$connect()`); con `false` conecta de forma diferida. El `.env.example` lo sugiere en `true` para producción |

## Referencia de variables de entorno

Toda variable que lee el código está declarada y validada en `validate-environment.ts`, aparece en `.env.example` con su propósito y se describe aquí. Un valor vacío cuenta como no definido. Solo estas son obligatorias en producción: `JWT_ACCESS_TOKEN_SECRET`, `JWT_REFRESH_TOKEN_SECRET`, `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `DATABASE_URL`, `PAYMENTS_ENCRYPTION_KEY`, `PRINTING_PAIRING_SECRET` (distinta de la anterior) y `PROXY_SHARED_SECRET`; además hay valores prohibidos (ver "Configuración que falla cerrado en producción" y el doc 67). Ninguna variable de las rondas 4 y 5 es obligatoria mientras su funcionalidad no se active (el spec `validate-environment.round5.spec.ts` arranca en producción con solo las obligatorias y comprueba que esta tabla, el código y `.env.example` listan las mismas variables).

La columna Producción dice qué debe poner el dueño en Render; "default" significa que no hace falta definirla.

| Variable | Default | Qué hace | Producción |
| --- | --- | --- | --- |
| `NODE_ENV`, `PORT`, `API_PREFIX`, `LOG_LEVEL` | sin definir (fuera de producción), `3000`, `api`, `info` | Entorno, puerto, prefijo de rutas y nivel de log (`fatal`, `error`, `warn`, `info`, `debug`, `trace`, `silent`) | `NODE_ENV=production`; el resto, default (Render inyecta `PORT`) |
| `SWAGGER_ENABLED` | `true` fuera de producción, `false` en producción | Expone `/docs`; con `NODE_ENV=production` y `true` el arranque falla | default (o `false`) |
| `CORS_ENABLED`, `CORS_ORIGIN` | `true`, `*` | CORS (ver "Cabeceras y CORS") | origen de la UI o `CORS_ENABLED=false` |
| `TRUST_PROXY_HOPS`, `PROXY_SHARED_SECRET` | `0` (0 a 10), sin definir (mínimo 32 caracteres) | IP real del cliente detrás del proxy de la UI | obligatoria: `PROXY_SHARED_SECRET` igual a `BACKEND_PROXY_SECRET` de la UI |
| `THROTTLE_TTL_SECONDS`, `THROTTLE_LIMIT` | `60`, `100` | Límite de peticiones por ruta y cliente | subir `THROTTLE_LIMIT` si un local con varias tablets recibe 429 |
| `JWT_ACCESS_TOKEN_SECRET`, `JWT_REFRESH_TOKEN_SECRET` | `change-me`, `change-me-refresh` (solo desarrollo) | Firman access y refresh tokens | obligatorias: secretos propios, distintos, de 32 caracteres o más |
| `JWT_ACCESS_TOKEN_EXPIRES_IN`, `JWT_REFRESH_TOKEN_EXPIRES_IN` | `15m`, `30d` | Duración de los tokens. Formato: número con unidad opcional (`15m`, `8h`, `30d`, `3600`); otro formato impide el arranque. Cuando la variable falta manda el default de la validación (`15m`; el código ya no tiene un respaldo de `8h`); el `.env.example` la fija en `8h` solo como ejemplo | decisión del dueño: `8h` para una jornada sin renovaciones o `15m` con renovación automática de la UI |
| `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY` | vacías | Identidad compartida (Supabase Auth) | obligatorias |
| `DATABASE_URL`, `DIRECT_URL` | sin definir | Pooler de sesión (runtime) y conexión directa (migraciones) | `DATABASE_URL` obligatoria |
| `PRISMA_CONNECT_ON_STARTUP`, `DB_POOL_MAX`, `DB_TX_MAX_WAIT_MS`, `DB_TX_TIMEOUT_MS` | `false`, `10`, `10000`, `15000` | Conexión al arrancar, tamaño del pool y tiempos de las transacciones | `PRISMA_CONNECT_ON_STARTUP=true`; el resto, default |
| `OTEL_ENABLED`, `OTEL_SERVICE_NAME`, `OTEL_EXPORTER_OTLP_ENDPOINT`, `OTEL_DEBUG` | `false`, `sazono-backend-monolith`, sin definir, `false` | Trazas OpenTelemetry opcionales | default |
| `FIREBASE_PROJECT_ID`, `FIREBASE_CLIENT_EMAIL`, `FIREBASE_PRIVATE_KEY` | sin definir | Push FCM a la app Android y a los dispositivos de impresión. Sin las tres el push es un no-op silencioso | las tres, copiadas del JSON de la cuenta de servicio (la clave con `\n` literales) |
| `STAFF_APP_MIN_VERSION_CODE`, `STAFF_APP_LATEST_VERSION_NAME`, `STAFF_APP_DOWNLOAD_URL` | `0`, sin definir, sin definir | Respaldo de los ajustes `staffApp.*` del panel de plataforma, que mandan si existen (ver "Versión mínima de la app Android" y `docs/58`) | subir el mínimo solo después de instalar la versión nueva en todas las tabletas; la URL debe ser `https` |
| `BRANCH_PULSE_ENABLED` | `true` fuera de producción, `false` en producción | Respaldo del ajuste `realtime.branchPulseEnabled` del panel (`docs/r5-d02-avisos-entre-roles.md`, `docs/58`) | `true` solo tras confirmar el plan de Vercel del proxy |
| `MAIL_API_KEY`, `MAIL_FROM`, `UI_PUBLIC_URL` | sin definir | Correo transaccional (`docs/r5-d09-correo-transaccional.md`). Con `MAIL_API_KEY` es obligatoria `UI_PUBLIC_URL`; `MAIL_FROM` es respaldo del ajuste `mail.from` del panel (`docs/58`). Sin clave no se envía nada y la recuperación de contraseña responde 503 `MAIL_NOT_CONFIGURED` | `MAIL_API_KEY` y `UI_PUBLIC_URL` en el entorno y el remitente en el panel (dominio verificado SPF/DKIM); `UI_PUBLIC_URL` con `https` |
| `LEAD_NOTIFY_EMAILS` | sin definir (se avisa a los `platform_admin` activos) | Respaldo del ajuste `mail.leadNotifyEmails` del panel (hasta 5 correos que reciben el aviso de cada lead) | configurarlos en el panel |
| `MAIL_REPLY_TO`, `MAIL_API_BASE_URL` | sin definir, `https://api.resend.com` | Respaldo del ajuste `mail.replyTo` y URL de la API de correo (`https` en producción; nunca editable desde el panel porque recibe la clave) | default |
| `MAIL_TIMEOUT_MS`, `MAIL_WORKER_ENABLED`, `MAIL_WORKER_INTERVAL_MS`, `MAIL_WORKER_BATCH_SIZE`, `MAIL_MAX_ATTEMPTS`, `MAIL_RETRY_BASE_SECONDS` | `10000` (1000 a 60000), `true`, `10000` (2000 a 3600000), `10` (1 a 50), `6` (1 a 20), `30` (1 a 3600) | Ajuste del worker de la bandeja `email_outbox` | default |
| `PAYMENTS_ENCRYPTION_KEY` | sin definir | Clave AES-256-GCM (32 bytes en base64) de los tokens de pasarela y de los tokens tributarios | obligatoria: 32 bytes en base64, no un valor de ejemplo (`openssl rand -base64 32`) |
| `PAYMENTS_QR_GATEWAY_REQUIRED`, `PAYMENTS_APPLICATION_FEE_BPS` | `true`, `0` (0 a 10000) | Exige pasarela en el pago QR (con `false` el arranque en producción falla); comisión reservada en basis points | `true` (o sin definir); `0` |
| `PAYMENTS_OAUTH_UI_RETURN_URL` | sin definir | Página de la UI a la que vuelve el OAuth de Mercado Pago | URL pública de `/admin/payments` si se activa Mercado Pago |
| `MERCADOPAGO_ENABLED` | `false` | Activa Mercado Pago; con `true` exige `MERCADOPAGO_CLIENT_ID`, `MERCADOPAGO_CLIENT_SECRET`, `MERCADOPAGO_OAUTH_REDIRECT_URI`, `MERCADOPAGO_WEBHOOK_URL`, `MERCADOPAGO_WEBHOOK_SECRET`, `PAYMENTS_OAUTH_UI_RETURN_URL` y `PAYMENTS_ENCRYPTION_KEY` | las credenciales de producción del panel de Mercado Pago |
| `MERCADOPAGO_ENVIRONMENT`, `MERCADOPAGO_API_MODE`, `MERCADOPAGO_OAUTH_PKCE_ENABLED`, `MERCADOPAGO_TIMEOUT_MS`, `MERCADOPAGO_WEBHOOK_TOLERANCE_SECONDS` | sin definir (`sandbox` o `production`), `payments` (`orders`), `false`, `15000`, `300` | Ambiente, API usada para cobrar, PKCE, timeout y tolerancia anti-replay del webhook | `production`; `orders`; `false`; default; default |
| `MERCADOPAGO_RECONCILIATION_ENABLED`, `MERCADOPAGO_RECONCILIATION_INTERVAL_MS`, `MERCADOPAGO_RECONCILIATION_MIN_AGE_MINUTES`, `MERCADOPAGO_POINT_TEST_ACCESS_TOKEN` | `true`, `300000`, `5`, sin definir | Conciliación de intentos `PENDING` y token de prueba de los terminales Point con `testMode` (con `NODE_ENV=production` el token impide el arranque y `testMode` se rechaza con `TERMINAL_TEST_MODE_DISABLED`) | default; el token no se define en producción |
| `TRANSBANK_ENABLED` | `false` | Activa Transbank; con `true` exige `TRANSBANK_MALL_COMMERCE_CODE`, `TRANSBANK_API_KEY` y `TRANSBANK_RETURN_URL` | los datos asignados por Transbank |
| `TRANSBANK_ENVIRONMENT`, `TRANSBANK_TIMEOUT_MS`, `TRANSBANK_RECONCILIATION_ENABLED`, `TRANSBANK_RECONCILIATION_INTERVAL_MS`, `TRANSBANK_RECONCILIATION_MIN_AGE_MINUTES` | sin definir (`integration` o `production`), `15000`, `true`, `300000`, `10` | Ambiente, timeout y conciliación | `production`; el resto, default |
| `REFUND_RECONCILIATION_ENABLED`, `REFUND_RECONCILIATION_INTERVAL_MS`, `REFUND_RECONCILIATION_MIN_AGE_MINUTES`, `REFUND_RECONCILIATION_MAX_ATTEMPTS`, `REFUND_RECONCILIATION_MAX_AGE_HOURS` | `true`, `120000`, `2`, `10`, `48` | Conciliación de reembolsos de pasarela pendientes | default |
| `OPENFACTURA_SANDBOX_BASE_URL`, `OPENFACTURA_PRODUCTION_BASE_URL`, `OPENFACTURA_TIMEOUT_MS` | `https://dev-api.haulmer.com`, `https://api.haulmer.com`, `15000` | URLs del proveedor tributario (la API key va cifrada por restaurante) | default |
| `TAX_DOCUMENTS_WORKER_ENABLED`, `TAX_DOCUMENTS_WORKER_INTERVAL_MS`, `TAX_DOCUMENTS_WORKER_BATCH_SIZE`, `TAX_DOCUMENTS_MAX_ATTEMPTS`, `TAX_DOCUMENTS_RETRY_BASE_SECONDS` | `true`, `15000`, `10`, `8`, `30` | Worker de emisión de boletas | default |
| `CARD_TERMINALS_ALLOW_SIMULATED` | `true` fuera de producción, `false` en producción | Permite terminales `SIMULATED`; con `NODE_ENV=production` y `true` el arranque falla | default (o `false`) |
| `CARD_TERMINAL_WORKER_ENABLED`, `CARD_TERMINAL_WORKER_INTERVAL_MS`, `CARD_TERMINAL_IDLE_INTERVAL_MS`, `CARD_TERMINAL_CHARGE_TIMEOUT_SECONDS`, `CARD_TERMINAL_SIMULATOR_DELAY_MS` | `true`, `4000`, `20000`, `120`, `4000` | Reconciliador de cobros con terminal de tarjeta | default |
| `PRINTING_WORKER_ENABLED`, `PRINTING_WORKER_INTERVAL_MS`, `PRINTING_IDLE_INTERVAL_MS`, `PRINTING_RECONCILE_INTERVAL_MS`, `PRINTING_WORKER_BATCH_SIZE`, `PRINTING_MAX_ATTEMPTS`, `PRINTING_RETRY_BASE_SECONDS`, `PRINTING_PENDING_MAX_MINUTES` | `true`, `2000`, `10000`, `60000`, `10`, `6`, `5`, `360` | Worker de impresión y su reconciliador | default |
| `PRINTING_TCP_ENABLED`, `PRINTING_TCP_CONNECT_TIMEOUT_MS`, `PRINTING_TCP_WRITE_TIMEOUT_MS` | `false`, `3000`, `5000` | Transporte TCP 9100 desde el backend (solo redes privadas) | `false` salvo impresoras en la red del backend |
| `PRINTING_PAIRING_SECRET`, `PRINTING_PAIRING_TTL_MINUTES`, `PRINTING_LONGPOLL_MAX_SECONDS`, `PRINTING_DEVICE_POLL_FALLBACK_MS`, `PRINTING_WAKE_PUSH_ENABLED` | sin definir (mínimo 32 caracteres), `10`, `25`, `20000`, `true` | Emparejamiento y espera de los dispositivos de impresión | `PRINTING_PAIRING_SECRET` obligatoria y distinta de `PAYMENTS_ENCRYPTION_KEY`; el resto, default |
| `KITCHEN_READY_VISIBLE_MINUTES`, `KITCHEN_STALE_TICKET_HOURS` | `10`, `12` | Minutos que un ticket `READY` sigue visible y horas tras las que un ticket sin terminar se oculta | default |
| `PLATFORM_FEE_SCHEDULER_ENABLED`, `COUNTER_SESSIONS_SWEEP_ENABLED`, `READY_ORDERS_AUTO_DELIVER_ENABLED`, `QR_UNPAID_ORDERS_EXPIRE_ENABLED`, `PAYMENTS_MAINTENANCE_ENABLED` | `true` cada una | Jobs en proceso (ver "Jobs en proceso e instancias") | default con una sola instancia |

Qué debe poner el dueño en Render por funcionalidad (todo lo demás tiene un default válido):

- Correo (aviso de lead y recuperación de contraseña): en Render `MAIL_API_KEY` y `UI_PUBLIC_URL`; el remitente (`mail.from`) y quién recibe los avisos (`mail.leadNotifyEmails`) se configuran en el panel de plataforma.
- Push y avisos a dispositivos: `FIREBASE_PROJECT_ID`, `FIREBASE_CLIENT_EMAIL`, `FIREBASE_PRIVATE_KEY`.
- Canal en vivo de sucursal: ajuste `realtime.branchPulseEnabled` del panel (o `BRANCH_PULSE_ENABLED=true`).
- Actualización obligatoria de la app Android: ajustes `staffApp.*` del panel (o `STAFF_APP_MIN_VERSION_CODE`, `STAFF_APP_LATEST_VERSION_NAME`, `STAFF_APP_DOWNLOAD_URL`).
- Sesiones: decidir `JWT_ACCESS_TOKEN_EXPIRES_IN` (ver la tabla).
- Pagos y boletas: `PAYMENTS_ENCRYPTION_KEY` y las variables de `MERCADOPAGO_*` o `TRANSBANK_*` de la pasarela que se use.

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

`GET /api/v1/app-config/staff-app` es público (sin token; una cabecera `Authorization` se ignora), lee la copia en memoria de los ajustes de plataforma (sin consulta por petición), no lleva `Cache-Control` y tiene su propio límite de 60 peticiones por minuto por cliente. Responde `{ minVersionCode, latestVersionName, downloadUrl }` a partir de tres ajustes (`staffApp.minVersionCode`, `staffApp.latestVersionName`, `staffApp.downloadUrl`) que se editan en el panel de plataforma y, si no existen en la base, de tres variables de entorno de respaldo:

- `STAFF_APP_MIN_VERSION_CODE`: entero entre 0 y 1000000. Por defecto `0` = nunca bloquear. Un valor negativo, decimal o mayor a 1000000 hace fallar el arranque; uno no numérico se toma como 0.
- `STAFF_APP_LATEST_VERSION_NAME`: texto de hasta 20 caracteres, solo informativo.
- `STAFF_APP_DOWNLOAD_URL`: URL `https` obligatoria si se define. Puede ser un enlace de Play Store (`https://play.google.com/store/apps/details?id=com.sazono.staff`) o un archivo externo; la UI solo pinta el botón si el host es distinto del de la UI.

La versión mínima la aplica solo la UI dentro de la app Android (pantalla Actualiza la app); la web nunca consulta el endpoint y el backend no rechaza peticiones por versión. Cualquier error del endpoint (404 de un backend antiguo, 429, 5xx, red) significa no bloquear.

Orden de despliegue: instalar la versión nueva en TODAS las tabletas antes de subir el mínimo. Para destrabar, poner el ajuste `staffApp.minVersionCode` en 0 desde el panel (vale en menos de 30 s y sin reiniciar) o, si el panel no está disponible, `DELETE FROM platform_settings WHERE key = 'staffApp.minVersionCode'` y `STAFF_APP_MIN_VERSION_CODE=0`. La impresión sigue funcionando mientras se muestra Actualiza la app, porque el cliente de impresión corre fuera del AdminShell. En producción conviene tener `PROXY_SHARED_SECRET` configurado para que el límite sea por cliente y no por la IP del proxy.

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

## Dependencias y auditoría de vulnerabilidades

El 2026-12-05 `npm audit` del backend informa 0 vulnerabilidades (antes 29: 24 altas y 5 moderadas, casi todas por `glob` y `minimatch` anidados en las herramientas de desarrollo). Se logró sin `npm audit fix --force`, con la sección `overrides` de `package.json`:

| Override | Valor | Por qué |
| --- | --- | --- |
| `glob` | `14.0.7` y, dentro de él, `minimatch` `11.0.10` | corrige los avisos de `glob` y de su `minimatch` anidado (sin la parte anidada queda 1 aviso bajo) |
| `@typescript-eslint/typescript-estree`, `test-exclude`, `rimraf` | `minimatch` `11.0.10` | los tres traían un `minimatch` 11 antiguo |
| `effect` | `3.22.6` | dependencia transitiva de Prisma (`@prisma/config`) con un aviso alto |
| `@hono/node-server`, `@opentelemetry/instrumentation-http` | versiones fijas | de rondas anteriores |

Reglas para mantenerlo:

- Después de cambiar una dependencia: `npm install`, `npm audit`, `npx prisma validate`, `npx tsc --noEmit`, `npm run lint`, `npm test` y `npm run build`.
- Al subir de versión Nest, Jest, ESLint o Prisma, revisar si cada override sigue haciendo falta: un override fija la versión también para quien pida un rango distinto y puede romper el paquete que lo pide (por eso `npm run test:cov` usa el proveedor `v8`, más abajo).
- Si aparece un aviso nuevo, primero `npm audit fix` sin `--force`; si propone un cambio mayor, decidirlo aparte y dejarlo anotado aquí.
- `npm install` avisa (`allow-scripts`) que 6 paquetes tienen scripts de instalación sin aprobar: `@firebase/util`, `@prisma/engines`, `@scarf/scarf`, `prisma`, `protobufjs` y `unrs-resolver`. No es una vulnerabilidad. Si npm llega a exigir aprobarlos, usar `npm approve-scripts` (lo indica el propio aviso). El `postinstall` del proyecto es `prisma generate`.

## Cobertura de tests

`npm run test:cov` usa el proveedor `v8` (`coverageProvider` en `package.json`) porque el override de `glob@14` rompe `babel-plugin-istanbul`.

## Regla sin comentarios

El proyecto no lleva comentarios en el código. `npm run lint` ejecuta `project/no-project-comments` sobre `src`, `apps`, `libs`, `test`, `tools`, `scripts/**/*.{js,mjs,cjs}`, `prisma.config.ts`, `eslint.config.mjs` y los demás `*.config.*` de la raíz, y `no-inline-comments` sobre TypeScript. Quedan fuera los archivos generados por herramientas y la migración baseline de Prisma (cambiar su contenido cambia su checksum en `_prisma_migrations`). Los `#` de `.env.example` documentan variables y se mantienen.
