# 61 Equipo de plataforma (alta, roles y desactivación)

Desde la ronda 7 los propietarios de Sazono (rol `OWNER`, ver [59](59-roles-de-plataforma.md)) administran el equipo de plataforma por API, sin SQL: listan a los administradores, crean cuentas `SUPPORT`, activan y desactivan cuentas y cambian roles. Módulo `src/modules/platform-admins`.

Estado: **código y pruebas listos; no requiere migración propia.** Depende de la migración `20261209120000_platform_admin_role` (columna `role`, doc 59). El cierre de sesiones de "Ver como" necesita además la tabla `support_sessions` del trabajo de sesiones de soporte; mientras esa tabla no exista en la base, el cambio de estado o de rol funciona igual y simplemente no hay nada que cerrar (ver más abajo).

Todas las rutas exigen `platform_admin` **y** rol `OWNER` activo (`@RequirePlatformOwner()` arriba de `@UseGuards(JwtAuthGuard, ProfileTypeGuard)`, ver el orden en el doc 59). Un `SUPPORT` recibe 403 `PLATFORM_OWNER_REQUIRED`; sin token, 401. Además, cada escritura vuelve a leer la base dentro de su operación y exige que quien llama siga siendo `OWNER` activo (sin caché), así que la caché de 20 s de la guarda no sirve para operar tras una degradación.

Lo que un `SUPPORT` sí puede hacer sobre su propia cuenta no está aquí: abrir, terminar y listar **sus propias** sesiones «Ver como» (`GET /platform/support-sessions/mine`) está en el doc 60. El equipo de plataforma lo administra solo un propietario; un `SUPPORT` no puede ver, crear ni cambiar cuentas del equipo, ni el historial de sesiones de otras personas.

## Endpoints (prefijo `/api/v1`)

| Método y ruta | Qué hace | Límite |
|---|---|---|
| `GET /platform/admins` | Lista el equipo, de la cuenta más antigua a la más nueva | 100/min (global) |
| `POST /platform/admins` | Crea una cuenta `SUPPORT` activa con contraseña inicial | 10/min por administrador |
| `PATCH /platform/admins/:adminId` | Cambia estado (`ACTIVE` o `DISABLED`) y/o rol (`OWNER` o `SUPPORT`) | 10/min por administrador |

### GET

Respuesta `200`:

```json
{ "items": [
  { "id": "uuid", "email": "dueno@sazono.cl", "firstName": "Ana", "lastName": "Rojas",
    "role": "OWNER", "status": "ACTIVE", "createdAt": "2026-12-01T10:00:00.000Z", "isSelf": true }
] }
```

- Los correos no están en `platform_admins`: salen de `auth.users` con **una sola consulta por lote** (`AuthProvider.getUsersByIds`, que ya existía: SQL directo sobre `auth.users` con caché de 10 minutos por identidad y, si el SQL falla, una consulta por identidad al API de administración). No hay N+1.
- `isSelf` es `true` en la fila de quien consulta. Si una identidad no se pudiera resolver, `email` viene como cadena vacía.
- Estados posibles: `INVITED`, `ACTIVE`, `DISABLED` (hoy nada crea `INVITED`; solo se ve si alguien lo insertó a mano).

### POST

Cuerpo (validación estricta: propiedades desconocidas dan 400 `VALIDATION_FAILED`):

| Campo | Regla |
|---|---|
| `email` | correo válido, máximo 254; se recorta y pasa a minúsculas |
| `firstName`, `lastName` | texto no vacío, máximo 80, recortado |
| `password` | de 8 a 72 caracteres (mismas reglas que cambio y restablecimiento de contraseña); además el proveedor de identidad rechaza las contraseñas débiles o comunes |
| `role` | opcional; solo se acepta `SUPPORT` (un propietario se crea ascendiendo a un `SUPPORT` con `PATCH`) |

Pasos: (1) revisa que quien llama siga siendo propietario activo; (2) busca el correo en la identidad base y, **si ya existe cualquier identidad (administrador de plataforma o staff de algún restaurante), responde 409 `PLATFORM_ADMIN_EMAIL_IN_USE` sin vincularla** (a diferencia del alta de staff, aquí nunca se reutiliza una identidad ajena: daría a un staff acceso de plataforma sin que él lo sepa); (3) crea la identidad con el correo confirmado; (4) en una transacción crea la fila `platform_admins` (`ACTIVE`, `SUPPORT`) y la auditoría. Si el paso 4 falla, **se borra la identidad recién creada** (compensación; si el borrado también falla queda un `error` en el log con el id de la identidad, nunca con la contraseña).

Respuesta `201` con la misma forma de un ítem del GET (`isSelf: false`). **La contraseña no se devuelve ni se registra** (ni en el log ni en la auditoría, que además la redactaría). La persona debe cambiarla al entrar (`POST /auth/password/change`).

### PATCH

Cuerpo: `status?: 'ACTIVE' | 'DISABLED'`, `role?: 'OWNER' | 'SUPPORT'`, `reason?: string` (máx. 500, va a la auditoría). `INVITED` no se acepta. Un cuerpo sin cambios reales (o con los valores que ya tiene) responde 200 con la fila actual, sin escribir ni auditar.

Reglas, dentro de una transacción con `pg_advisory_xact_lock(hashtext('platform-admins'))` (mismo patrón que los ajustes de plataforma):

1. **No puedes cambiarte a ti mismo**: 400 `PLATFORM_ADMIN_SELF_CHANGE` (cualquier `PATCH` sobre tu propio id, antes de tocar la base). Otro propietario debe hacerlo.
2. **Debe quedar al menos un propietario activo**: desactivar o degradar a un `OWNER` activo cuando es el único da 409 `PLATFORM_LAST_OWNER`. El candado serializa dos cambios simultáneos, de modo que dos propietarios no pueden degradarse mutuamente a la vez.
3. 404 `PLATFORM_ADMIN_NOT_FOUND` si el id no existe.
4. `adminId` debe ser un uuid (400 si no).

Al **desactivar** o **degradar a SUPPORT** (efecto inmediato, en la misma transacción salvo el último paso):

- se revocan las sesiones de refresh del objetivo (`RefreshSessionService.revokeForProfile`, motivo `ACCOUNT_DISABLED` o el nuevo `ROLE_CHANGED`) y, tras confirmar, sus familias entran a la lista de sesiones negadas (`deny`), de modo que sus access token con `sid` dejan de servir al instante (401 `SESSION_REVOKED`). Si la tabla `auth_refresh_tokens` aún no existe, se omite este paso, igual que en el staff;
- se cierran sus sesiones activas de "Ver como" (`support_sessions` con `ended_at` nulo y `expires_at` futuro: `ended_at = now`, `end_reason = ADMIN_DISABLED` o `ADMIN_ROLE_CHANGED`) y sus ids (el `sid` de esos tokens) también se niegan. Solo se hace si la tabla existe (se comprueba con `to_regclass`); si no existe, se omite sin error;
- se limpia la caché de la guarda (`PlatformAccessService.invalidate`), así que en la instancia que atendió la petición el cambio rige al instante; en otras instancias en hasta 20 s.

Ascender a `OWNER` o reactivar una cuenta no revoca nada (solo limpia la caché); una cuenta reactivada vuelve a entrar con su contraseña. El rol del token (`platformRole`) y `user.platformRole` se actualizan en el próximo login o refresh; el backend ya aplica el rol nuevo desde la base.

Respuesta `200` con el ítem actualizado.

## Auditoría

Una fila de `audit_logs` por cambio, dentro de la misma transacción (si la auditoría falla, el cambio se revierte), con `entityType = 'PlatformAdmin'`, `entityId` = id del administrador afectado, `actorPlatformAdminId` = quien actuó, sin restaurante ni sucursal, más `ip` y `userAgent`:

| Acción | `before` → `after` | Cuándo |
|---|---|---|
| `PLATFORM_ADMIN_CREATED` | sin `before`; `after = { email, firstName, lastName, role, status }` | alta |
| `PLATFORM_ADMIN_STATUS_CHANGED` | `{ status }` → `{ status }` | cambió el estado |
| `PLATFORM_ADMIN_ROLE_CHANGED` | `{ role }` → `{ role }` | cambió el rol |

Un `PATCH` que cambia estado y rol a la vez escribe las dos filas. `reason` se guarda recortada a 500 caracteres. Nunca se guarda la contraseña.

Estas filas no se muestran en "Actividad" de ningún restaurante (no tienen `restaurantId`).

## Errores

Forma estándar `{ statusCode, error, code, message }`:

| Código | Estado | Cuándo |
|---|---|---|
| `PLATFORM_OWNER_REQUIRED` | 403 | quien llama no es propietario activo (guarda o revalidación dentro de la operación) |
| `PLATFORM_ADMIN_NOT_FOUND` | 404 | `PATCH` sobre un id que no existe |
| `PLATFORM_ADMIN_SELF_CHANGE` | 400 | `PATCH` sobre tu propia cuenta |
| `PLATFORM_LAST_OWNER` | 409 | desactivar o degradar al único propietario activo |
| `PLATFORM_ADMIN_EMAIL_IN_USE` | 409 | el correo ya tiene una identidad (administrador o staff), o el proveedor informa duplicado, o hubo una carrera con otra alta |
| `PASSWORD_REJECTED` | 400 | el proveedor de identidad rechazó la contraseña por débil (código ya existente en el flujo de contraseñas) |
| `AUTH_IDENTITY_REJECTED` | 400 | el proveedor rechazó el alta por otra razón de cliente (por ejemplo un correo que no acepta) |
| `VALIDATION_FAILED` | 400 | cuerpo, uuid o campos inválidos |

## Cómo se prueba

- `modules/platform-admins/application/platform-admins.service.spec.ts`: lista con una sola consulta de correos; alta (identidad, fila, auditoría sin contraseña, siempre `SUPPORT`), los 409 y 400 del proveedor, compensación al fallar la fila (también cuando el borrado falla, y cuando la identidad ya tiene perfil), rechazo de quien dejó de ser propietario antes de tocar el proveedor; cambio (propio, inexistente, candado y revalidación, desactivar con revocación, negación de sids y cierre de sesiones de soporte, degradar con `ROLE_CHANGED`, dos auditorías, ascender y reactivar sin revocar, sin cambios, último propietario con `disable` y `demote`, tabla de soporte inexistente, falla de la consulta de correo después del cambio).
- `modules/platform-admins/presentation/http/platform-admins.controller.spec.ts`: ruta, orden de guardas, límite de 10 por minuto, `ParseUUIDPipe`, actor y metadatos.
- `modules/platform-admins/presentation/http/dto/platform-admins.dto.spec.ts`: normalización de correo, `SUPPORT` sí y `OWNER` no al crear, contraseña, estados y rol del `PATCH`, propiedades desconocidas.
- `common/http/controller-contracts.spec.ts`: las tres rutas están en la lista exacta de rutas solo propietario y respetan el orden de guardas; ninguna figura en `SUPPORT_CAN_USE` (la lista exacta de rutas de plataforma que un `SUPPORT` puede usar, doc 59).
- `test/platform-admins.e2e-spec.ts` (con la aplicación real y Prisma simulado): 401 sin token o con token falso, 403 a un perfil de staff, 403 `PLATFORM_OWNER_REQUIRED` a un `SUPPORT` en las tres rutas sin escribir nada, 403 a un propietario desactivado, lista, alta 201 (sin contraseña en respuesta ni auditoría), 409, compensación, validaciones 400, y `PATCH` (desactivar con revocación y cierre de sesiones de soporte, ascender, propio, uuid inválido, inexistente, último propietario, cuerpos inválidos).

## Qué falta y decisiones

- **El primer propietario** sigue naciendo por SQL o desde el panel de Supabase (no hay forma de crear un `OWNER` por API a propósito; ver doc 05). Todo lo demás ya se hace por la interfaz (`/admin/platform-team`).
- **Sin invitación por correo**: el propietario define la contraseña inicial y se la entrega a la persona por un canal seguro. Una invitación con enlace (reutilizando el flujo de recuperación de contraseña) se puede agregar después sin cambiar el contrato.
- **Sin paginación** en la lista: el equipo de plataforma es de unas pocas personas.
- **Los motivos de cierre** `ADMIN_DISABLED` y `ADMIN_ROLE_CHANGED` quedan en `support_sessions.end_reason` (texto libre, sin restricción en el esquema).
- **Sin escrituras de SUPPORT sobre cuentas de restaurante.** Reiniciar la contraseña o el PIN de alguien, levantar un bloqueo de ingreso o reenviar un enlace de recuperación no son acciones de plataforma: las hace el administrador del restaurante, o la propia persona con «¿Olvidaste tu contraseña?». Está abierta la pregunta del dueño GAP-05 (doc 59): un reinicio de contraseña de emergencia, solo para `OWNER`, para un administrador de restaurante que perdió su acceso; hoy se resuelve por SQL o desde el panel de Supabase.
