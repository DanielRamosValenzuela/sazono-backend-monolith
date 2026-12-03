# Operación, seguridad e infraestructura del backend

Resumen de las reglas de arranque, cabeceras, errores, salud y jobs en proceso. Las variables están en `.env.example`.

## Configuración que falla cerrado en producción

Con `NODE_ENV=production` el backend no arranca si:

- `JWT_ACCESS_TOKEN_SECRET` o `JWT_REFRESH_TOKEN_SECRET` tienen menos de 32 caracteres, empiezan con `change-me` o son iguales entre sí (`openssl rand -hex 32`).
- Falta `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY` o `DATABASE_URL`.
- Falta `PRINTING_PAIRING_SECRET` y `PAYMENTS_ENCRYPTION_KEY` (regla previa).

El mensaje nombra las variables, nunca imprime sus valores.

Defaults que dependen del entorno (se puede forzar con la variable explícita):

| Variable | Fuera de producción | Producción |
| --- | --- | --- |
| `SWAGGER_ENABLED` | `true` (`/docs`) | `false` |
| `CARD_TERMINALS_ALLOW_SIMULATED` | `true` | `false` |

Un QA que corra con `NODE_ENV=production` debe poner `SWAGGER_ENABLED=true` y `CARD_TERMINALS_ALLOW_SIMULATED=true` si quiere conservar `/docs` y los terminales simulados. Con la bandera en `false`, crear, reactivar o cobrar con un terminal `SIMULATED` responde 400 con `code: SIMULATED_TERMINALS_DISABLED`.

## IP real del cliente detrás del proxy de la UI

El navegador nunca llama al backend directo: todo pasa por `/api/backend` de sazono-ui. Para que el límite de peticiones y la auditoría usen la IP del visitante y no la del proxy:

1. Definir el mismo valor aleatorio de al menos 32 caracteres en el backend (`PROXY_SHARED_SECRET`) y en la UI (`BACKEND_PROXY_SECRET`).
2. La UI agrega `X-Sazono-Client-Ip` y `X-Sazono-Proxy-Secret` solo cuando conoce la IP y tiene el secreto.
3. El backend reemplaza `req.ip` únicamente si el secreto coincide (comparación en tiempo constante) y la IP es válida; el header del secreto se elimina de la petición y se redacta en los logs. Sin `PROXY_SHARED_SECRET` el mecanismo está apagado y se usa la IP del socket. Al arrancar con el mecanismo activo se registra `Forwarded client IP enabled`.

`TRUST_PROXY_HOPS` sigue disponible pero no se recomienda para una URL de backend pública (cualquiera podría enviar su propio `X-Forwarded-For`).

El contador de peticiones agrupa IPv4-mapeadas (`::ffff:a.b.c.d`) con la IPv4 y las IPv6 por prefijo `/64`. Con la IP real, todos los equipos de un mismo local comparten el cupo por ruta: si un restaurante con varias tablets recibe 429, subir `THROTTLE_LIMIT` (por ejemplo 600).

## Cabeceras y CORS

Todas las respuestas llevan `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`, `Strict-Transport-Security` y `X-Permitted-Cross-Domain-Policies`; `X-Powered-By` está desactivado. No se define CSP porque la API solo devuelve JSON y Swagger UI necesita scripts en línea.

CORS: con `CORS_ORIGIN=*` en producción no se emiten cabeceras CORS (se registra una advertencia); fuera de producción se refleja el origen sin credenciales. Una lista explícita separada por comas sigue funcionando con credenciales. La UI llama al backend desde su servidor, por lo que en producción basta `CORS_ENABLED=false` o la lista de orígenes que de verdad necesiten acceso.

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
- `GET /api/v1/health/ready`: readiness; ejecuta `SELECT 1` con un máximo de 2 s y responde 503 `{ status: "down" }` si falla. Úsalo para el monitor de uptime y alertas, no para reiniciar la instancia (un bache de la base no debe reiniciar el servicio).
- `GET /` conserva su respuesta anterior.

## Jobs en proceso e instancias

Los jobs (impresión, documentos tributarios, terminales, conciliaciones de pagos y reembolsos, barrido de mesas virtuales y comisión mensual) corren con `setInterval` dentro de cada instancia, sin bloqueo entre instancias. El diseño asume una sola instancia en producción. Durante un deploy con solapamiento los cambios de estado son idempotentes (updates condicionales, unique en `platform_statements`, `FOR UPDATE SKIP LOCKED` en impresión y documentos tributarios); lo único que se duplica son consultas de estado al proveedor. El contador `reconcileAttempts` de los reembolsos solo avanza si el reembolso no cambió desde que se leyó, así dos instancias no escalan un reembolso a revisión manual antes de tiempo.

Si algún día hay una segunda instancia, apagar sus jobs con `PRINTING_WORKER_ENABLED`, `TAX_DOCUMENTS_WORKER_ENABLED`, `CARD_TERMINAL_WORKER_ENABLED`, `REFUND_RECONCILIATION_ENABLED`, `MERCADOPAGO_RECONCILIATION_ENABLED`, `TRANSBANK_RECONCILIATION_ENABLED`, `COUNTER_SESSIONS_SWEEP_ENABLED`, `READY_ORDERS_AUTO_DELIVER_ENABLED`, `QR_UNPAID_ORDERS_EXPIRE_ENABLED`, `PAYMENTS_MAINTENANCE_ENABLED` y `PLATFORM_FEE_SCHEDULER_ENABLED`, o construir un helper de lock con `pg_try_advisory_lock` sobre una conexión dedicada (no sirve usar `$queryRaw` porque el pool cambia de conexión entre la llamada de lock y la de unlock).

## Cobertura de tests

`npm run test:cov` usa el proveedor `v8` (`coverageProvider` en `package.json`) porque el override de `glob@14` rompe `babel-plugin-istanbul`.
