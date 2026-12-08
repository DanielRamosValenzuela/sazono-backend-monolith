# Correo transaccional: aviso de lead y recuperación de contraseña (D09)

Sazono puede enviar correos mediante una API HTTPS compatible con Resend. Hoy se usan dos plantillas: el aviso de un contacto nuevo de la landing (`LEAD_NOTIFICATION`) y el enlace de "olvidé mi contraseña" (`PASSWORD_RESET`). Sin configurar el proveedor todo queda apagado y no rompe nada: los leads se guardan igual y la recuperación responde 503 `MAIL_NOT_CONFIGURED`.

## Arquitectura

```
CreateLeadService ─┐                       ┌─ HttpApiMailTransport ─▶ POST {MAIL_API_BASE_URL}/emails
                   ├─▶ MailService ─▶ email_outbox ─▶ EmailWorkerService ─┤        (Authorization: Bearer, Idempotency-Key)
PasswordRecovery ──┘   (enqueue)        (tabla)         (claim, reintentos)
```

- **Puerto** `MailTransport` (`src/modules/mail/application/ports/mail-transport.port.ts`): `send(email, idempotencyKey)`. El único adaptador es `HttpApiMailTransport` (`fetch` global, sin dependencias nuevas). Un adaptador SMTP sería otra clase detrás del mismo puerto; hoy no existe porque Render gratis bloquea los puertos SMTP salientes.
- **Bandeja** `email_outbox` (patrón outbox de `tax_documents`): `MailService.enqueue` inserta con `createMany({ skipDuplicates: true })`. Con `dedupeKey` repetida no inserta (`reason: "DUPLICATE"`). Acepta el cliente de una transacción para que el correo nazca junto con su causa.
- **Worker** `EmailWorkerService.runOnce`: reclama hasta `MAIL_WORKER_BATCH_SIZE` filas con una sola sentencia `UPDATE ... FROM (SELECT ... FOR UPDATE SKIP LOCKED) RETURNING`, que suma el intento y fija un arriendo (`next_attempt_at = now() + max(120 s, lote x timeout + 30 s)`). `MailScheduler` lo ejecuta cada `MAIL_WORKER_INTERVAL_MS` y `MailService.enqueue` dispara un tick inmediato tras confirmar la fila (`kick`), así el correo de recuperación llega en 1-2 segundos.
- **Idempotencia**: la cabecera `Idempotency-Key` es el id de la fila de la bandeja. Un reintento tras un corte entre "el proveedor aceptó" y "marcamos SENT" no duplica el correo (el proveedor retiene la clave 24 h).
- **Plantillas** puras en `src/modules/mail/domain/email-templates.ts` (HTML con estilos en línea y versión de texto siempre). Los datos del lead son anónimos y no confiables: se escapan y nunca se convierten en enlaces (solo el botón "Abrir leads" apunta a `UI_PUBLIC_URL`). El asunto no admite saltos de línea y se corta a 150 caracteres.

### Estados y reintentos

| Situación | Resultado |
| --- | --- |
| Éxito | `SENT`, `sent_at`, `provider_message_id`, `payload = {}` |
| Error reintentable | sigue `PENDING`; `next_attempt_at = ahora + max(30 s x 2^(intento-1) con tope de 1 h, Retry-After)` |
| Error no reintentable o último intento (`MAIL_MAX_ATTEMPTS`) | `FAILED` con `last_error = "[CODIGO] mensaje"` y `payload = {}` |
| Reclamada más veces que el máximo (cuelgues repetidos) | `FAILED [MAX_ATTEMPTS]` sin enviar |
| `expires_at` vencido (recuperación: 20 min; lead: 24 h) | `FAILED [EXPIRED]` sin enviar |
| Plantilla o datos inválidos | `FAILED [RENDER_FAILED]` |
| `PENDING` de más de 24 h | `FAILED [STALE]` (mantenimiento horario) |
| `SENT`/`FAILED` de más de 30 días | se borran (mantenimiento horario, una vez por hora por instancia) |

El contenido sensible (enlace de recuperación, datos del lead) vive en `payload` solo mientras el correo espera: toda transición terminal lo vacía.

### Mapeo de errores del proveedor (`HttpApiMailTransport`)

| Respuesta | Código | Reintenta |
| --- | --- | --- |
| 401 | `MAIL_AUTH_FAILED` | no |
| 403 con `name: validation_error` (dominio o destinatario no verificado) | `MAIL_DOMAIN_NOT_VERIFIED` | no |
| otros 403 | `MAIL_AUTH_FAILED` | no |
| 400, 422, otros 4xx | `MAIL_REJECTED` | no |
| 409 `concurrent_idempotent_requests` o `resource_locked` | `MAIL_PROVIDER_BUSY` | sí |
| 409 `invalid_idempotent_request` | `MAIL_REJECTED` | no |
| 408 | `MAIL_PROVIDER_TIMEOUT` | sí |
| 429 `rate_limit_exceeded` | `MAIL_RATE_LIMITED` (respeta `Retry-After` en segundos, tope 1 h) | sí |
| 429 `daily_quota_exceeded` | `MAIL_QUOTA_DAILY` (espera 1 h) | sí |
| 429 `monthly_quota_exceeded` | `MAIL_QUOTA_MONTHLY` | no |
| 5xx | `MAIL_PROVIDER_ERROR` | sí |
| `fetch` falla, aborta o vence | `MAIL_NETWORK_ERROR` | sí |

El mensaje del error guarda solo el estado HTTP y el `name` del proveedor: nunca el cuerpo, la clave, el destinatario ni el contenido. Los códigos `MAIL_AUTH_FAILED`, `MAIL_DOMAIN_NOT_VERIFIED` y `MAIL_QUOTA_*` además dejan un `logger.error` con texto fijo, como máximo una vez por hora.

## Variables de entorno

Sin `MAIL_API_KEY` el correo queda apagado (no hay worker ni escrituras). Si `MAIL_API_KEY` existe, `UI_PUBLIC_URL` es obligatoria: el proceso aborta al arrancar con "MAIL_API_KEY requiere la variable: UI_PUBLIC_URL" sin imprimir la clave. El remitente (`MAIL_FROM`), el responder a y los destinatarios de leads pueden venir del panel de plataforma (`docs/58-ajustes-de-plataforma.md`), que manda sobre el entorno; el correo queda habilitado cuando existen clave, remitente y `UI_PUBLIC_URL`. Los valores en blanco se ignoran.

| Variable | Obligatoria | Ejemplo / valida |
| --- | --- | --- |
| `MAIL_API_KEY` | no | `re_xxxxxxxx`, mínimo 8 caracteres; secreto |
| `MAIL_FROM` | respaldo de `mail.from` (panel) | `Sazono <no-responder@sazono.cl>` o solo el correo, hasta 200 caracteres |
| `MAIL_REPLY_TO` | no | correo válido |
| `MAIL_API_BASE_URL` | no | `https://api.resend.com` (por defecto); con `NODE_ENV=production` exige `https` |
| `UI_PUBLIC_URL` | con la clave | `https://sazono-ui.vercel.app`; el enlace de recuperación se arma siempre con este origen, nunca con `Host`/`Origin` de la petición; con `NODE_ENV=production` exige `https` |
| `LEAD_NOTIFY_EMAILS` | respaldo de `mail.leadNotifyEmails` (panel) | hasta 5 correos separados por coma; si falta, el aviso va a los `platform_admin` activos (correo leído con `AUTH_PROVIDER.getUsersByIds`) |
| `MAIL_TIMEOUT_MS` | no | entero >= 1000, defecto 10000 |
| `MAIL_WORKER_ENABLED` | no | booleano, defecto `true`; siempre apagado con `NODE_ENV=test` o sin proveedor |
| `MAIL_WORKER_INTERVAL_MS` | no | entero >= 2000, defecto 10000 |
| `MAIL_WORKER_BATCH_SIZE` | no | 1 a 50, defecto 10 |
| `MAIL_MAX_ATTEMPTS` | no | 1 a 20, defecto 6 |
| `MAIL_RETRY_BASE_SECONDS` | no | entero >= 1, defecto 30 |

## Aviso de lead

`CreateLeadService` dispara `LeadNotificationService.notify(lead)` en segundo plano (`void ... .catch(warn genérico)`) justo después de `prisma.lead.create`. No lo disparan el camino honeypot, la coalescencia de 60 s ni el duplicado de 24 h. Un fallo del correo nunca hace fallar el alta del lead y el lead siempre queda visible en `/admin/leads`.

- Destinatarios: el ajuste `mail.leadNotifyEmails` del panel, `LEAD_NOTIFY_EMAILS` o, si no existen, los `platform_admin` con estado `ACTIVE` (hasta 5).
- Topes por destinatario leídos con una sola consulta a `email_outbox`: 10 avisos por hora y 30 en 24 h; el destinatario que los supera se omite y los demás siguen. Protegen la cuota del plan gratuito (100 correos al día) para que un abuso del formulario no bloquee las recuperaciones.
- `dedupeKey = lead:<leadId>:<correo>`: dos avisos del mismo lead al mismo destinatario son imposibles.
- Idioma: siempre es. `reply_to` es el correo del lead, así que responder el aviso le escribe a la persona.

## Recuperación de contraseña por correo

Reemplaza la nota anterior de que los operadores recuperaban su acceso desde el panel de Supabase. Aplica a staff activo de restaurante activo y a `platform_admin` activo. El PIN no se toca (lo restablece un ADMIN, doc 05).

### `POST /api/v1/auth/password/forgot` (público)

Cuerpo `{ email, locale? }` (`locale`: `es` por defecto o `en`). Responde siempre `202 { accepted: true }` con `Cache-Control: no-store`, exista o no la cuenta. Las únicas excepciones: `503 MAIL_NOT_CONFIGURED` (correo apagado por configuración, igual para todos, sin tocar la base) y `429 RATE_LIMITED` (5 por minuto por IP). La búsqueda y el envío corren en segundo plano, así que el tiempo de respuesta no revela si la cuenta existe.

En segundo plano: busca la identidad por correo, comprueba que tenga un perfil activo y, dentro de una transacción con un bloqueo asesor por identidad, aplica el tope de 3 tokens por hora, crea el token, encola el correo y registra la auditoría `PASSWORD_RESET_REQUESTED` (una fila por perfil activo). Tope global adicional: 20 correos `PASSWORD_RESET` por hora. Si el correo no se puede encolar la transacción se revierte (no queda token huérfano).

El token son 32 bytes aleatorios en base64url (43 caracteres); en la base solo se guarda su SHA-256 (`password_reset_tokens.token_hash`) y vence a los 30 minutos. El correo expira a los 20 minutos (no se envía un enlace con menos de 10 minutos de vida). El enlace tiene la forma `{UI_PUBLIC_URL}/{locale}/restablecer#token=<43 caracteres>`: el token va en el fragmento, que no viaja al servidor, no queda en logs de solicitudes, no sale en `Referer` y no lo consumen los escáneres de enlaces de los correos.

### `POST /api/v1/auth/password/reset` (público, el token es la credencial)

Cuerpo `{ token, newPassword }` (token de 43 caracteres base64url; contraseña de 8 a 72). Responde `200 { reset: true }` con `Cache-Control: no-store`; no inicia sesión. Errores:

| Estado | Código | Cuándo |
| --- | --- | --- |
| 400 | `VALIDATION_FAILED` | token con formato inválido, contraseña fuera de 8 a 72 o campos extra |
| 400 | `PASSWORD_RESET_TOKEN_INVALID` | token inexistente, vencido, ya usado o identidad sin ningún perfil activo |
| 400 | `PASSWORD_REJECTED` | el proveedor de identidad rechaza la contraseña (por ejemplo, por débil); el token queda reutilizable. Repetir la contraseña actual no se rechaza: el proveedor de QA (Supabase, vía el API de administración) la acepta y el restablecimiento termina bien |
| 429 | `RATE_LIMITED` | más de 10 por minuto por IP |

Orden: (1) `UPDATE password_reset_tokens SET used_at = now() WHERE token_hash = $1 AND used_at IS NULL AND expires_at > now() RETURNING auth_user_id` consume el token de forma atómica (dos canjes simultáneos: solo uno obtiene fila); (2) vuelve a comprobar los perfiles activos (un empleado desactivado después de pedir el enlace no puede cambiar una contraseña que puede ser compartida con otro restaurante); (3) `AUTH_PROVIDER.updatePassword`, que fija `sessions_valid_after`; si falla se restaura `used_at = null`; (4) revoca todas las familias de refresh de la identidad (`revokeAllForAuthUser(authUserId, PASSWORD_RESET)`, D10); (5) invalida los demás tokens vigentes de la identidad; (6) limpia el bloqueo `LOGIN_LOCKED` del correo; (7) audita `PASSWORD_RESET_COMPLETED` por cada perfil activo. Los pasos 4 a 7 no hacen fallar la respuesta si fallan: la contraseña ya cambió y se deja un log genérico. Si la respuesta se pierde y la persona reintenta recibe `PASSWORD_RESET_TOKEN_INVALID`: debe iniciar sesión con la contraseña que acaba de guardar.

Cierre de sesiones: los refresh tokens y las llamadas a `GET /auth/me` emitidos antes del restablecimiento dejan de servir (401, `sessions_valid_after`) y, con D10, todas las familias de refresh de la identidad quedan revocadas, de modo que los access tokens con `sid` dejan de servir de inmediato (401 `SESSION_REVOKED`). Los access tokens emitidos antes del despliegue de D10 (sin `sid`) siguen valiendo hasta que vencen (`JWT_ACCESS_TOKEN_EXPIRES_IN`).

Nunca se registra en logs el correo, el token, el enlace ni la contraseña.

## Límites contra abuso

`@Throttle` por IP con `ipOnlyThrottleTracker` (`src/common/http/ip-throttle-tracker.ts`): `forgot` 5/min, `reset` 10/min y `POST /leads` 3/min. El tracker global acepta cualquier `Authorization: Device <20-200 caracteres>` sin verificarlo para crear un cubo por cada valor, de modo que un anónimo evadía el límite rotando esa cabecera; este tracker la ignora. Los topes contables (3 tokens por identidad por hora, 20 correos de recuperación por hora, 10/hora y 30/24 h por destinatario de lead) viven en la base: sobreviven a reinicios y valen con varias instancias. Para que el límite por IP vea la IP real en producción deben estar definidos `PROXY_SHARED_SECRET` (backend) y `BACKEND_PROXY_SECRET` (UI), doc 55.

## Tolerancia a tablas sin migrar

`isMissingTableError` (`src/common/prisma/is-missing-table-error.ts`) reconoce `P2021` y `P2010` con `42P01`/`does not exist` (el adaptador `pg` reporta así un `$queryRaw` sobre una tabla inexistente). Con las tablas ausentes: `MailService.enqueue` devuelve `{ queued: false, reason: "TABLE_MISSING" }` y avisa una vez por hora; el worker lo captura en el claim y en el mantenimiento; `forgot` responde 202 sin enviar; `reset` responde 400 `PASSWORD_RESET_TOKEN_INVALID`; los leads se guardan normalmente. El backend nunca falla al arrancar por las tablas nuevas.

## Cómo agregar una plantilla

1. Agregar la clave a `EmailTemplateKey` en `mail.types.ts` y una función de render en `email-templates.ts` (validar el payload y lanzar `EMAIL_PAYLOAD_INVALID`).
2. Encolar con `MailService.enqueue({ template, to, locale, payload, dedupeKey?, expiresAt? }, client?)`. Dentro de una transacción pasar el cliente `tx` y llamar `mail.kick()` después del commit. Poner en `payload` lo mínimo necesario: se vacía al terminar.
3. Definir un tope por plantilla si el disparador es público (la cuota del plan gratuito es compartida).
4. Candidatas ya identificadas: `STAFF_INVITATION` (invitaciones de personal por correo) y `QR_RECEIPT_LINK` (comprobante al comensal; exige consentimiento y límite por cuenta).

## Operación

- Estado del canal: `SELECT status, count(*) FROM email_outbox GROUP BY 1;` y `last_error` de las filas `FAILED` (`[MAIL_DOMAIN_NOT_VERIFIED]`, `[MAIL_QUOTA_DAILY]`, `[STALE]`, ...). No hay pantalla de administración de la bandeja.
- Deshacer una cola atascada: `UPDATE email_outbox SET status = 'FAILED', payload = '{}' WHERE status = 'PENDING';`.
- Para pruebas locales apuntar `MAIL_API_BASE_URL` a un servidor falso que responda `200 {"id":"..."}` a `POST /emails`; nunca se envía correo real sin clave.
- Backend en Render gratis: la instancia duerme; la bandeja es durable y se reintenta al despertar. La UI usa un timeout de 60 s para `forgot`/`reset` por el arranque en frío.

### Pasos del dueño

1. Crear la cuenta del proveedor (se adoptó Resend: plan gratuito de 3000 correos al mes y 100 al día) y verificar el dominio remitente (SPF y DKIM de `sazono.cl`); sin eso los correos solo llegan al dueño de la cuenta (`MAIL_DOMAIN_NOT_VERIFIED`).
2. Desactivar el seguimiento de clics y aperturas del dominio en el panel del proveedor: el enlace de recuperación no debe pasar por un rastreador.
3. Con la migración de la ronda 5 ya aplicada, definir en Render `MAIL_API_KEY`, `MAIL_FROM`, `UI_PUBLIC_URL` (`https://sazono-ui.vercel.app`) y `LEAD_NOTIFY_EMAILS` (un buzón propio).
4. Definir `PROXY_SHARED_SECRET` (Render) y `BACKEND_PROXY_SECRET` (Vercel) con el mismo valor.
5. Evitar `MAIL_API_KEY` en QA o probar con direcciones propias: las cuentas de prueba tienen correos ajenos y la recuperación les enviaría correo real.

## Integración con D10 (sesiones)

Integrado: `PasswordRecoveryService` recibe `RefreshSessionService` como último parámetro del constructor y llama `revokeAllForAuthUser(authUserId, PASSWORD_RESET)` justo después de un `updatePassword` exitoso, como paso de mejor esfuerzo (un fallo no cambia la respuesta 200). Las pruebas cubren que se llama una vez con ese motivo, que no se llama si el proveedor rechaza la contraseña y que su fallo no rompe el restablecimiento. `PASSWORD_RESET_REQUESTED` y `PASSWORD_RESET_COMPLETED` figuran en el catálogo de acciones con nombre del visor de auditoría (D12).

## Pruebas

`npx jest src/modules/mail src/modules/auth src/modules/leads src/common`. Para una prueba de punta a punta levantar una instancia con el proveedor apuntando a un servidor falso (variables de la sección anterior) y observar `email_outbox`.
