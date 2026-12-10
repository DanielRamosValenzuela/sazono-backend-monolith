# 63 Reinicio de acceso de emergencia (solo propietarios)

Hasta la ronda 7, si el único administrador de un restaurante olvidaba su contraseña y además no tenía acceso al correo con que se registró (o lo escribió mal al crear la cuenta), nadie podía ayudarlo por el producto: ni él, ni otro empleado, ni siquiera el equipo de Sazono. La salida era entrar a la base de datos o al panel del proveedor de identidad a mano. Esta ruta cierra ese hueco con un paso corto, auditado y limitado al propietario de la plataforma.

Estado: **código y pruebas listos; no requiere migración.** Decisión del dueño (2026-12-09): el reinicio de emergencia existe y es **solo para el propietario (`OWNER`)**, nunca para `SUPPORT`.

## Cuándo usarlo

Solo cuando se cumplen las dos cosas:

1. La persona **no puede entrar** y ninguna vía normal le sirve: no hay otro administrador del restaurante que pueda restablecerla (`POST /staff/:id/password`), y el correo de recuperación (`POST /auth/password/forgot`) no le llega porque ya no tiene ese buzón, está mal escrito o el correo del sistema está apagado (503 `MAIL_NOT_CONFIGURED`).
2. Alguien del equipo de Sazono pudo **comprobar quién es** esa persona por un canal que no es la propia aplicación (ver la sección siguiente).

Si otro administrador del restaurante puede restablecerla, que lo haga él. Si la persona todavía tiene su correo, que use «Olvidé mi contraseña». Esta ruta es el último recurso.

## Verificación de identidad fuera de banda

La ruta cambia la contraseña de una cuenta y entrega la clave nueva a quien la usa, así que es, por diseño, una forma de tomar una cuenta. Por eso la identidad se verifica **antes y fuera de la aplicación**, y lo que se hizo se anota en el motivo. Ejemplos de verificación válida: una videollamada donde la persona muestra su cédula y el dueño del negocio la reconoce, o una llamada de vuelta al teléfono que figura en el contrato o en el registro del restaurante. No sirve un mensaje que llega desde el mismo correo o teléfono que se quiere reemplazar sin otra comprobación. Quien opera escribe de nuevo el correo de la cuenta (`confirmEmail`) para no tocar a la persona equivocada.

## Contrato (prefijo `/api/v1`)

`POST /restaurants/:restaurantId/staff/:staffUserId/password-reset`

- Guardas: `@RequirePlatformOwner()` por encima de `@UseGuards(JwtAuthGuard, ProfileTypeGuard)` y `@RequireProfileType(platform_admin)`, igual que las demás rutas solo-propietario de restaurantes. `SUPPORT` recibe 403 `PLATFORM_OWNER_REQUIRED`; un token de staff o de «Ver como», 403; sin token, 401. El servicio vuelve a leer la base (sin caché) y exige que quien llama siga siendo `OWNER` activo.
- Límite: 5 por minuto por administrador (429 `RATE_LIMITED`).
- Cuerpo (`reason` y `confirmEmail` se recortan; cualquier otra propiedad da 400 `VALIDATION_FAILED`, en particular no se acepta una clave elegida):

```json
{ "reason": "La administradora perdió su correo; verificada por videollamada con el dueño.", "confirmEmail": "ana@resto.cl" }
```

| Campo | Regla |
|---|---|
| `reason` | texto de 10 a 500 caracteres (una vez recortado) |
| `confirmEmail` | de 1 a 254 caracteres; debe ser el correo real de la cuenta, sin distinguir mayúsculas ni espacios |

- Respuesta `200` con `Cache-Control: no-store`:

```json
{ "staffUserId": "uuid", "email": "ana@resto.cl", "temporaryPassword": "Kq7mTz4RpWx2" }
```

`temporaryPassword` (12 caracteres, mismo generador y alfabeto del reinicio normal: sin `I`, `O`, `l`, `0` ni `1`) **solo viaja en esta respuesta**: no se guarda, no se registra y no se puede volver a consultar. Si se pierde, se repite el reinicio. `email` es el correo real de la cuenta.

- Errores (todos con `{ statusCode, error, code, message }`, ver el doc 50): 403 `PLATFORM_OWNER_REQUIRED`, 404 `STAFF_USER_NOT_FOUND`, 409 `STAFF_RESET_USER_INACTIVE`, 409 `STAFF_IDENTITY_SHARED`, 400 `STAFF_RESET_EMAIL_MISMATCH`, 400 `PASSWORD_REJECTED`, 400 `VALIDATION_FAILED`, 429 `RATE_LIMITED`.

## Qué hace, en orden

1. Confirma en la base que quien llama es `OWNER` activo.
2. Busca al empleado **dentro de ese restaurante**. Si el id no pertenece a `restaurantId` responde 404, igual que si no existiera.
3. Exige que el empleado esté `ACTIVE` (409 si está invitado o desactivado).
4. Exige que la identidad de acceso **no se comparta con otro restaurante ni con una cuenta de plataforma** (409 `STAFF_IDENTITY_SHARED`). Es la protección más importante: sin ella, el reinicio de un «empleado» cuyo acceso es también un administrador de plataforma serviría para apoderarse de esa cuenta. Es el mismo chequeo del reinicio normal (`assertIdentityBelongsOnlyToRestaurant`, compartido), y se hace antes de leer el correo.
5. Lee el correo real de la identidad y lo compara con `confirmEmail` (400 si no coincide; el mensaje no lo revela).
6. Escribe la auditoría (ver abajo) **antes de tocar la cuenta** y con `failClosed`: si no se puede escribir (la base caída, o un motivo con caracteres que la base no admite), la solicitud falla (500) y la cuenta queda intacta; nunca hay un cambio de credencial sin rastro. Costo aceptado: si el proveedor rechaza la clave en el paso siguiente, la fila del intento ya quedó escrita.
7. Genera la clave temporal en el servidor y la fija en el proveedor de identidad. Si el proveedor la rechaza, 400 `PASSWORD_REJECTED`.
8. Cierra todas las sesiones de esa identidad (`revokeAllForAuthUser` con motivo `PASSWORD_RESET`). Los access tokens ya emitidos se rechazan en `JwtStrategy` por la lista de sesiones cerradas que vive en la memoria de cada proceso (ver el doc 05); `GET /auth/me` y `POST /auth/refresh` además consultan la base y `sessions_valid_after`. Con varias instancias hay una ventana, hasta que el access token expire, en la que otra instancia puede seguir aceptándolo en rutas que no consultan la base.
9. Deja sin uso los enlaces de recuperación pendientes de esa cuenta (`password_reset_tokens` con `used_at` en blanco), igual que `PasswordRecoveryService.afterPasswordChanged`, para que un enlace pedido antes del reinicio (vence a los 30 minutos) no se pueda canjear por quien controla un buzón ajeno. Y borra el bloqueo de ingreso por intentos fallidos de ese correo. Ambos pasos son de **mejor esfuerzo**: si fallan, se registra un error sin datos y el reinicio termina bien.
10. Escribe una línea de log de seguridad `platform.staff.password_reset` con `platformAdminId`, `restaurantId` y `staffUserId` (sin correo ni clave).
11. Encola un aviso al correo de la cuenta («Tu contraseña de Sazono fue restablecida», plantilla `PLATFORM_PASSWORD_RESET_NOTICE`, español, vence en 24 horas). **Es de mejor esfuerzo**: no lleva la clave ni ningún enlace, y si el correo del sistema no está configurado o falla, el reinicio igual termina bien. Sirve para que el dueño real del buzón se entere si alguien hizo el reinicio sin su conocimiento.

## Qué NO hace

- **No** acepta una clave elegida por quien opera: la genera el servidor.
- **No** está disponible para `SUPPORT`, ni dentro de «Ver como».
- **No** cambia el correo de la cuenta, ni el PIN, ni el rol o los permisos del empleado. Como el correo no cambia, quien controle ese buzón puede pedir enlaces de recuperación nuevos después del reinicio: solo se cierran los que ya estaban emitidos.
- **No** toca cuentas de plataforma ni identidades compartidas con otro restaurante.
- **No** obliga a la persona a cambiar la clave temporal al entrar: hoy no existe un mecanismo de «cambio obligatorio» en el sistema. La clave temporal sigue valiendo hasta que la persona la cambie desde su perfil (`POST /auth/password/change`), por eso se le debe pedir que lo haga de inmediato y entregarle la clave por un canal privado.
- **No** guarda la clave ni el correo en la auditoría, en los logs o en el aviso por correo.

## Rastro de auditoría

Cada reinicio, y cada intento que llega al paso 6, deja una fila en `audit_logs`:

| Campo | Valor |
|---|---|
| `action` | `PLATFORM_STAFF_PASSWORD_RESET` |
| `entityType` / `entityId` | `StaffUser` / id del empleado |
| `restaurantId` | el restaurante del empleado |
| `actorPlatformAdminId` | el propietario que lo hizo (actor de plataforma, `actorKind: PLATFORM`) |
| `reason` | el motivo escrito (hasta 500 caracteres) |
| `after` | `{ "method": "TEMPORARY_PASSWORD" }` |
| `ip`, `userAgent` | del origen de la solicitud |

Igual que `SUPPORT_SESSION_STARTED`, la fila **la ve el dueño del restaurante** en su historial de auditoría (`GET /branches/:branchId/audit-logs`), con el **nombre de pila** del operador y el motivo (`ListAuditLogsService` trata esta acción como las de «Ver como»; el resto de las acciones de plataforma sigue sin mostrar operador ni motivo). El id interno del operador y las notas internas no salen. La clave y el correo nunca están en la fila, y `redactAuditPayload` además oculta cualquier clave del `after` cuyo nombre sugiera una credencial.

## Pruebas

- `src/modules/restaurants/application/platform-reset-staff-password.service.spec.ts`: todos los caminos (correcto, otro restaurante, inactivo, identidad compartida con otro restaurante o con plataforma, confirmación distinta, clave rechazada, aviso que falla, enlaces de recuperación dejados sin uso, pasos de mejor esfuerzo que fallan, auditoría antes del cambio de clave y sin tocar la cuenta si no se puede escribir, auditoría y logs sin clave ni correo, propietario degradado).
- `src/modules/restaurants/presentation/http/restaurant-staff-credentials.controller.spec.ts` y `dto/platform-staff-password-reset.dto.spec.ts`: guardas y su orden, `no-store`, límite, ids uuid y reglas del cuerpo.
- `src/common/http/controller-contracts.spec.ts`: la ruta está en `OWNER_ONLY` y no en `SUPPORT_CAN_USE`.
- `src/modules/staff/application/staff-credential-reset.spec.ts`: el generador de claves y la guarda de identidad compartida (extraídos del reinicio normal sin cambiar su comportamiento).
- `test/platform-staff-password-reset.e2e-spec.ts`: la ruta completa sobre la aplicación real con la base simulada (401, staff 403, SUPPORT 403 `PLATFORM_OWNER_REQUIRED`, respuesta y cabecera, auditoría sin clave, aviso, errores y límite de 5 por minuto).
