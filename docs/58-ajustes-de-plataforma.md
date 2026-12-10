# 58 Ajustes de plataforma (super admin)

Desde la ronda 6 los valores operativos de la plataforma se guardan en la base y los cambia el `platform_admin` desde el panel (`/admin/settings`), con historial. El entorno (Render) queda para secretos y valores de arranque. Estado de la migración: **aplicada en QA el 2026-12-08** (`20261208120000_platform_settings`).

## Regla

1. **Secreto** (credencial, clave, token, URL con credenciales): solo entorno. Nunca en la base, en una API, en un log, en un correo ni en una auditoría.
2. **Arranque o perímetro** (`NODE_ENV`, `PORT`, `CORS_*`, `TRUST_PROXY_HOPS`, `THROTTLE_*`, `JWT_*_EXPIRES_IN`, jobs `*_ENABLED` e intervalos, modos de Mercado Pago y Transbank): solo entorno, porque se leen al arrancar o porque un valor equivocado abre el perímetro.
3. **Ajuste operativo** (negocio u operación con efecto acotado): base de datos, editable y auditado.

`UI_PUBLIC_URL` se queda en entorno a propósito: con ella se arma el enlace del correo de recuperación de contraseña y también la URL de retorno de pagos. Si fuera editable, un administrador de plataforma comprometido podría desviar esos enlaces a otro dominio.

## Precedencia y lectura

`base de datos > variable de entorno > valor por defecto`. Una lista vacía guardada en la base (por ejemplo, destinatarios de leads) es un valor: significa "avisar a los administradores de plataforma activos" y gana sobre el entorno. "Restablecer" borra la fila y vuelve al entorno o al defecto.

`PlatformSettingsService` mantiene una copia en memoria con vigencia de 30 s y la refresca tras cada escritura en la propia instancia; otras instancias (por ejemplo una local y Render contra la misma base) se enteran en hasta 30 s. La lectura es síncrona (`settings.get('mail.from')`). Si la tabla no existe o la base no responde, se usan el entorno y los defaults, se conserva la última lectura buena y se registra un aviso por hora; una fila inválida o desconocida se ignora con aviso. Al arrancar se espera la primera lectura hasta 3 s.

## Ajustes disponibles

| Clave | Entorno de respaldo | Tipo | Notas |
|---|---|---|---|
| `mail.from` | `MAIL_FROM` | correo o `Nombre <correo>` | sensible: exige motivo; dominio verificado en el proveedor |
| `mail.replyTo` | `MAIL_REPLY_TO` | correo | opcional |
| `mail.leadNotifyEmails` | `LEAD_NOTIFY_EMAILS` | lista de hasta 5 correos | vacía = administradores de plataforma activos |
| `staffApp.minVersionCode` | `STAFF_APP_MIN_VERSION_CODE` | entero 0 a 1000000 | sensible y público; subirlo bloquea las tablets con versión menor |
| `staffApp.latestVersionName` | `STAFF_APP_LATEST_VERSION_NAME` | texto hasta 20 | público |
| `staffApp.downloadUrl` | `STAFF_APP_DOWNLOAD_URL` | URL `https` sin credenciales | sensible (exige motivo) y público; un valor `http` del entorno se ignora (doc 65) |
| `realtime.branchPulseEnabled` | `BRANCH_PULSE_ENABLED` | booleano | apagarlo es siempre seguro: las pantallas vuelven al sondeo |

Todas las variables de entorno de la tabla siguen declaradas (siguen funcionando como respaldo). Se pueden quitar de Render sin romper nada una vez configuradas desde el panel. Para añadir un ajuste: una entrada en `src/modules/platform-settings/application/settings-registry.ts` (tipo, validación, etiquetas es/en, entorno de respaldo) y un cambio de consumidor; no hace falta migración.

## API (solo `platform_admin`, respuestas `no-store`)

- `GET /api/v1/platform/settings`: `{ tableMissing, items[] }`. Cada ítem trae `value`, `source` (`db`, `env`, `default`), `dbValue`, `envValue`, `defaultValue`, `version`, `updatedAt`, `updatedBy`, `public`, `sensitivity`, `requiresReason`, `constraints`, `invalidInDb` y las etiquetas en es y en.
- `PATCH /api/v1/platform/settings` (10 por minuto por administrador): `{ changes: [{ key, expectedVersion, value | reset: true }], reason? }`. Todo o nada. `expectedVersion` es la versión leída (0 si no hay fila). Responde `{ items, warnings }`; `warnings` incluye `MIN_VERSION_RAISED` cuando sube la versión mínima.
- `GET /api/v1/platform/settings/history?key=&limit=` (máximo 50): cambios auditados con antes, después, motivo y autor.
- `GET /api/v1/platform/system-status`: estado de integraciones y de la seguridad de la configuración. Solo niveles `ok`, `warning` u `off` y datos no secretos (origen, conteos, `NODE_ENV`).
- `GET /api/v1/app-config/staff-app` sigue siendo público y con la misma forma; ahora lee los tres ajustes de la app.

Errores (`{ statusCode, error, code, message }`): 400 `SETTING_INVALID_VALUE` (con `key` y `rule`: `invalid_type`, `blank`, `invalid_email`, `header_injection`, `max_items`, `https_required`, `invalid_url`, `too_long`, `invalid_characters`, `not_integer`, `out_of_range`, `value_or_reset`), 400 `SETTING_UNKNOWN`, 400 `SETTING_DUPLICATE_KEY`, 400 `SETTING_REASON_REQUIRED`, 403 `PLATFORM_ADMIN_INACTIVE`, 409 `SETTING_VERSION_CONFLICT` (con `key` y `currentVersion`), 503 `SETTINGS_TABLE_MISSING`.

## Seguridad

- Guardas de clase `JwtAuthGuard` + `ProfileTypeGuard` + `@RequireProfileType(platform_admin)`, y en cada escritura se vuelve a comprobar en la base que el administrador siga `ACTIVE`.
- Validación estricta del tipo JSON, sin coerción (`"5"` no es un entero, `"false"` no es un booleano); los correos usan `isEmailAddress` / `isMailFrom` (sin saltos de línea: sin inyección de cabeceras); la URL de descarga exige `https`, sin credenciales ni hosts sin punto.
- Concurrencia: bloqueo asesor de transacción y versión esperada por clave; ante cualquier conflicto se revierte todo.
- Auditoría en la misma transacción: una fila `PLATFORM_SETTING_UPDATED` o `PLATFORM_SETTING_RESET` por clave en `audit_logs` (inmutable), con antes y después como `{ value }`, motivo, IP y agente. El motivo (10 a 500 caracteres) es obligatorio en los ajustes sensibles.
- Los secretos no están en el registro; una prueba falla si un nombre de entorno de respaldo parece una clave.

## Migración

`prisma/migrations/20261208120000_platform_settings/migration.sql`: tabla `platform_settings(key, value jsonb, version, updated_by_platform_admin_id, created_at, updated_at)` con CHECK de formato de clave, valor no nulo, hasta 4096 bytes y versión positiva; RLS activada sin políticas (como el resto: solo el rol propietario que usa el backend la lee). Aditiva e idempotente (probada dos veces y dentro de `BEGIN/COMMIT` en PGlite). Si el backend nuevo corre antes de aplicarla, usa el entorno y `PATCH` responde 503 `SETTINGS_TABLE_MISSING`.

Revertir un valor sin la interfaz: `DELETE FROM platform_settings WHERE key = 'staffApp.minVersionCode';` (vuelve al entorno). Revertir la migración completa: `DROP TABLE platform_settings;` (el código sigue funcionando con el entorno).

## Correo sin variables obligatorias de remitente

`MAIL_API_KEY` ya no obliga a definir `MAIL_FROM` (puede venir del panel); solo exige `UI_PUBLIC_URL`. El correo queda habilitado cuando existen clave, remitente (panel o entorno) y `UI_PUBLIC_URL`. El worker de la bandeja se programa siempre que `MAIL_WORKER_ENABLED` sea verdadero y cada pasada se omite hasta que el correo esté habilitado, así que configurar el remitente en el panel basta, sin reiniciar.
