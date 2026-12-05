# Auth and Restaurant Bootstrap

## Decision actual

El backend usa dos piezas separadas:

- Prisma para persistencia del dominio
- Supabase Auth solo para identidad y login externo

La integracion con Supabase Auth no se inyecta directo en los casos de uso. Queda aislada detras del puerto `AUTH_PROVIDER`.

## Detalles de implementacion actuales

- el cliente de Supabase se construye de forma lazy, no durante el bootstrap global de Nest
- si faltan `SUPABASE_URL`, `SUPABASE_ANON_KEY` o `SUPABASE_SERVICE_ROLE_KEY`, la app puede iniciar igual
- los errores de configuracion aparecen cuando realmente se usa un caso de auth que depende de Supabase
- las operaciones admin de auth usan `service_role` y quedan restringidas al backend

## Prisma y conexiones

La configuracion actual sigue el patron recomendado para Supabase con Prisma:

- runtime del backend: `DATABASE_URL` apuntando al pooler
- CLI y migraciones: `DIRECT_URL`

Eso evita mezclar trafico de aplicacion con operaciones de migracion o tooling.

## Por que esta separacion importa

Permite que mas adelante podamos:

- cambiar de provider de auth
- movernos a otro BaaS
- traer auth propia

sin reescribir la logica de negocio de `auth`, `restaurants` o futuros modulos de `staff`.

## Modelo actual de identidad

- `auth.users` guarda la identidad base autenticable
- `platform_admins` representa operadores internos de Sazono
- `staff_users` representa usuarios internos de cada restaurante

Relaciones clave:

- `platform_admins.auth_user_id -> auth.users.id`
- `staff_users.auth_user_id -> auth.users.id`

## Flujo de login actual (con aislamiento por restaurante)

1. el usuario envia email, password, tipo de perfil esperado y, si es `staff`, el `restaurantSlug` de su restaurante a `POST /api/v1/auth/login`
2. el backend autentica contra Supabase Auth
3. si viene `restaurantSlug`, el backend lo resuelve primero a un `restaurantId` (`restaurants.slug` es `@unique`); si el slug no existe, responde 401 generico sin distinguir de una credencial invalida
4. el backend busca el perfil operativo correspondiente, filtrando por ese `restaurantId` si vino resuelto — si la identidad autenticada no tiene un `staff_user` activo en ese restaurante especifico (aunque tenga uno en otro), responde 403
5. se emiten un access token y un refresh token propios del backend con el perfil resuelto (ver seccion de refresh token mas abajo)

### Duracion de sesion y validacion actual

- el backend emite un access token propio con la duración de `JWT_ACCESS_TOKEN_EXPIRES_IN`: el default de `validate-environment.ts` es `15m` y el `.env.example` la fija en `8h` (jornada operativa de un restaurante); `expiresIn` devuelve ese valor y `expiresAt` sale del `exp` del token
- la respuesta de `POST /api/v1/auth/login` incluye `accessToken`, `refreshToken`, `expiresIn`, `expiresAt` y el perfil en `user` (ver "Perfil autenticado")
- `GET /api/v1/auth/me` sigue siendo util para reconstruir el perfil operativo actual, pero no debe usarse como heartbeat agresivo del frontend
- el frontend debe tratar el token como fuente primaria de expiracion local, usar `auth/me` para bootstrap, rehidratacion y revalidaciones puntuales, y usar `POST /auth/refresh` para renovar la sesion sin forzar un re-login completo

Esto evita dos problemas comunes:

- sesiones demasiado cortas para un flujo operativo real de restaurante
- polling innecesario contra backend y Supabase solo para confirmar una sesion que ya tiene expiracion conocida

Esto es lo que garantiza que las credenciales de un restaurante no sirvan para entrar por la pantalla de otro, incluso si tecnicamente son validas contra Supabase Auth. El detalle de que URL usa cada restaurante para loguearse vive en el frontend (ver doc frontend 11) — el slug es publico y resoluble sin auth via `GET /api/v1/restaurants/by-slug/:slug` (solo devuelve `{name, isActive}`, nada sensible), para poder mostrar el nombre del restaurante antes de autenticar.

`platform_admin` no usa `restaurantSlug` — su identidad ya es un modelo separado (`platform_admins`), sin `restaurantId`.

### Perfil autenticado (`user` y `GET /auth/me`)

`POST /auth/login`, `POST /auth/refresh`, `POST /auth/pin/login` y `POST /auth/password/change` devuelven el perfil en `user`; `GET /auth/me` lo devuelve directo (`AuthenticatedProfileDto`).

- Campos comunes: `authIdentityId`, `profileType`, `profileId`, `email`, `firstName`, `lastName`, `restaurantId` (`null` para `platform_admin`) y `branchRoles[]` (`branchId`, `branchName`, `role`, `branchStatus`; solo los roles `ACTIVE`).
- Solo en perfiles `staff` (el de `platform_admin` no los trae):
  - `restaurantSlug`: el `slug` del restaurante del perfil, el mismo valor que el login recibe como `restaurantSlug`. Permite armar el enlace de ingreso del equipo sin otra consulta (`GET /restaurants/by-slug/:slug` solo devuelve nombre y estado).
  - `hasPin`: `true` si ya configuró un PIN.
  - `isRestaurantOwner`: `true` cuando es ADMIN activo de todas las sucursales del restaurante (regla en "Dueño del restaurante"); indica que puede crear sucursales y gestionar pasarelas de pago (un ADMIN de solo algunas sucursales recibe 403 `RESTAURANT_OWNER_REQUIRED` en esas acciones).

### Refresh token (`POST /api/v1/auth/refresh`)

El access token no tiene forma de renovarse a si mismo, asi que existe un endpoint dedicado para eso. No lleva `JwtAuthGuard`: la propia validez del refresh token es la autenticacion.

Request:

```json
{ "refreshToken": "string" }
```

Response: mismo shape que `POST /api/v1/auth/login` (`AuthResponseDto`) — `accessToken`, `refreshToken`, `tokenType`, `expiresIn`, `expiresAt`, `user`.

Detalles de diseno:

- el refresh token es un JWT firmado con un secreto propio (`JWT_REFRESH_TOKEN_SECRET`), distinto del secreto del access token, y lleva `type: 'refresh'` en el payload
- cada llamada a `/auth/refresh` rota ambos tokens: emite un access token y un refresh token nuevos (no se reutiliza el refresh token recibido)
- si el refresh token es invalido, expiro, o no tiene `type: 'refresh'`, responde `401 Unauthorized` con `'Refresh token invalido o expirado.'`
- es **stateless por diseno**: no hay tabla en base de datos ni blacklist de refresh tokens emitidos. Esto significa que no existe revocacion activa — un refresh token filtrado sigue siendo valido hasta que expira por su cuenta. Es una limitacion aceptada para el MVP, no un descuido; si mas adelante se necesita poder invalidar sesiones especificas (por ejemplo al desactivar un `staff_user`), hay que introducir persistencia de refresh tokens

Variables de entorno nuevas:

- `JWT_REFRESH_TOKEN_SECRET` — default `change-me-refresh` (distinto del default del access token, `change-me`)
- `JWT_REFRESH_TOKEN_EXPIRES_IN` — default `30d`

### Resiliencia de `GET /auth/me` ante fallos transitorios de Supabase

`getUserById` en `SupabaseAuthProvider` distingue dos casos que antes se trataban igual:

- usuario que realmente no existe (Supabase responde 404 / `code: 'user_not_found'`) → devuelve `null`, que el caso de uso traduce en `401 Unauthorized` ("Sesion invalida.") como corresponde
- error transitorio de Supabase (timeout, 5xx, etc.) → reintenta una vez con un backoff de 300ms; si el segundo intento tambien falla, la excepcion se propaga en vez de devolver `null`

Antes de este fix, cualquier error de Supabase (incluidos los transitorios) se interpretaba como "usuario no encontrado" y tumbaba la sesion del usuario con un 401 aunque sus credenciales siguieran siendo validas.

## Endpoint de bootstrap actual

`POST /api/v1/restaurants/bootstrap`

Este caso de uso hace lo siguiente:

1. exige JWT valido de un `platform_admin`
2. crea la identidad base del primer admin del restaurante en Supabase Auth
3. crea el `restaurant`, generando un `slug` unico a partir del nombre (colisiones se resuelven con sufijo `-2`, `-3`, ...) y guardando `branchQuota` (default 1, o el valor que mande el `platform_admin` segun lo acordado en el onboarding)
4. crea el `staff_user` inicial asociado al restaurante
5. si falla la transaccion de base de datos, elimina la identidad recien creada en Supabase Auth

El `slug` y el `branchQuota` son editables despues via `PATCH /api/v1/restaurants/:id` (solo `platform_admin`).

`PATCH /restaurants/:id` corre siempre dentro de una transacción: si cambia el `branchQuota` primero toma el candado `FOR NO KEY UPDATE` del restaurante (y comprueba el cupo), luego lee la fila (404 `El restaurante no existe.` si no está), actualiza y escribe `RESTAURANT_UPDATED` con `restaurantId` = el restaurante modificado, `branchId` nulo, `actorStaffUserId` nulo, `actorPlatformAdminId` = el operador (`authUser.profileId`) y `actorRole` nulo. `before`/`after` llevan solo las claves que cambiaron entre `name`, `legalName`, `taxId` (ya normalizado), `businessActivity`, `legalAddress`, `legalCommune`, `legalCity`, `economicActivityCode`, `slug`, `branchQuota`, `defaultLanguage`, `timezone`, `currency` y `status`; sin cambios reales no hay fila. Si la auditoría falla se revierte el cambio; el 409 por slug repetido se captura fuera de la transacción. El dueño ve estas filas como «Equipo Sazono» en el registro de actividad (doc 07), sin identidad del operador. Un restaurante `INACTIVE` no deja leer el registro hasta que se reactive (el login queda bloqueado): la fila queda guardada.

## Estado transitorio permitido

El primer admin del restaurante nace como `staff_user` activo, pero todavia sin rol por sucursal.

Eso es intencional por el flujo de negocio:

1. Sazono crea restaurante, primer admin y define su cupo de sucursales (`branchQuota`)
2. el restaurante crea sus propias sucursales por autoservicio, hasta el cupo asignado
3. cada sucursal que crea, el creador queda como `ADMIN` de ella

`POST /branches` escribe `BRANCH_CREATED` dentro de la misma transacción (con el restaurante ya bloqueado): `entityType` `Branch`, `entityId` la sucursal nueva, `actorRole` `ADMIN` y `after` con `name`, `address`, `qrOrderingEnabled`, `qrPaymentMode` y `requireOpenCashSession`. Va con `branchId` nulo, igual que `BRANCH_STATUS_CHANGED`: una sucursal `INACTIVE` responde 403 `BRANCH_INACTIVE` en `GET /branches/:branchId/audit-logs`, así que una fila ligada a ella nunca se podría leer; con `branchId` nulo el dueño la ve desde cualquier otra sucursal activa (un restaurante con una sola sucursal que se desactiva queda sin lectura hasta reactivarla). `PATCH /branches/:id` escribe `BRANCH_UPDATED` (`name`, `address` y las banderas `qrOrderingEnabled`, `qrPaymentMode`, `splitBillEnabled`, `partialDeliveryEnabled`, `autoDeliverAfterMinutes`, `tableAssignmentEnabled`, `businessDayStartHour`, con `branchId` de la sucursal y solo las claves que cambiaron; `null` como valor anterior si la sucursal no tenía fila de ajustes) y `BRANCH_STATUS_CHANGED` (`before { status }`, `after { status, name }`) en la misma transacción; las cuatro acciones `BRANCH_*_SETTINGS_CHANGED` existentes no cambian. Una sola lectura de `branch_settings` antes del `upsert` reemplaza las tres lecturas condicionales anteriores (caja, descuentos y reembolsos).

## Cupo de sucursales (`branchQuota`)

`POST /api/v1/branches` sigue siendo autoservicio (lo dispara el propio staff, no `platform_admin`), pero ahora esta acotado:

- se permite si el staff aun no tiene ningun rol por sucursal (primera sucursal), o si ya es `ADMIN` de alguna sucursal del mismo restaurante
- ademas, se valida que `branches.count() < restaurant.branchQuota` — si el restaurante ya alcanzo su cupo, responde 403 con el codigo `BRANCH_QUOTA_REACHED` y un mensaje claro pidiendo contactar a Sazono para aumentarlo
- no hay flujo de solicitud de aumento automatizado en el MVP: el aumento de cupo es una accion manual de `platform_admin` via `PATCH /restaurants/:id`
- `PATCH /restaurants/:id` rechaza con 400 `BRANCH_QUOTA_BELOW_COUNT` (trae `branchCount`) un `branchQuota` menor que la cantidad de sucursales existentes (activas e inactivas, las mismas que cuenta `POST /branches`); la comprobacion corre bajo el mismo candado de la fila del restaurante que usa la creacion de sucursales

Con esto se cierra el estado transitorio del primer admin sin roles por sucursal, sin dejar la creacion de sucursales sin limite.

## Flujo actual de staff interno

Despues de tener al menos una sucursal, un usuario con rol `ADMIN` puede:

1. listar usuarios internos del restaurante
2. crear un nuevo `staff_user` con roles por sucursal
3. reutilizar una identidad base ya existente si el email ya vive en `auth.users`

Esto mantiene la decision original del negocio:

- identidad base compartida
- perfiles operativos separados por restaurante

## Restaurante o sucursal desactivados

`restaurants.status = INACTIVE` y `branches.status = INACTIVE` se hacen cumplir en un solo punto:

- login, login con PIN, `/auth/refresh` y `/auth/me`: un `staff_user` de un restaurante INACTIVE no entra. `POST /auth/login` y `POST /auth/pin/login` responden 403 con `code: RESTAURANT_INACTIVE`; `/auth/refresh` y `/auth/me` responden 401 con el mismo código para que la UI cierre la sesión. Una identidad con perfil en otro restaurante activo entra normalmente a ese; `platform_admin` no se ve afectado
- `BranchAccessService` (cacheado 20 s): restaurante INACTIVE responde 401 `RESTAURANT_INACTIVE` en todas las rutas de staff; sucursal INACTIVE responde 403 `BRANCH_INACTIVE` en las rutas de esa sucursal y las demás siguen funcionando. `getStaffContext` no bloquea por sucursal: así un ADMIN puede listar y reactivar su sucursal desde `/admin/branches`
- QR público: el menú y la creación de pedidos de una mesa de una sucursal o restaurante INACTIVE responden 404 `El QR indicado no esta disponible.`. La cuenta, el pago de cuentas ya abiertas y los webhooks de pasarelas siguen funcionando para no dejar dinero a medio camino
- el perfil de `/auth/me` y del login incluye `branchRoles[].branchStatus` (`ACTIVE` | `INACTIVE`)
- solo un platform admin reactiva un restaurante; un ADMIN reactiva su propia sucursal

## Contraseñas, bloqueo de intentos y sesiones

- `POST /auth/login` tiene su propio límite de 10 por minuto por IP (mismo estilo que `pin/login`) y un bloqueo por cuenta: 5 intentos fallidos seguidos para el mismo email bloquean el login por contraseña 15 minutos con 429 `LOGIN_LOCKED`, sin llamar a Supabase. Un login correcto limpia el contador. El contador vive en memoria (`LoginAttemptsService`, un solo proceso); si el API pasa a varias instancias hay que moverlo a un almacén compartido. Mientras tanto el staff puede entrar con su PIN
- el límite por IP solo sirve si el backend ve la IP real del cliente (`TRUST_PROXY_HOPS` y reenvío de `X-Forwarded-For` desde el proxy de la UI); sin eso todos comparten el cupo
- `POST /auth/password/change` (staff y platform admin): `{ currentPassword, newPassword }`, 5 por minuto. Valida la actual (cuenta para el bloqueo), cambia la clave en Supabase y responde un `AuthResponseDto` con tokens nuevos
- `POST /staff/:staffUserId/password` (ADMIN): `{ newPassword? }`. Sin `newPassword` el servidor genera una temporal de 12 caracteres y la devuelve una sola vez en `temporaryPassword`. Registra `STAFF_PASSWORD_RESET` en la auditoría (sin la clave), limpia el bloqueo de login del usuario y se niega (409 `STAFF_IDENTITY_SHARED`) si la identidad también pertenece a otro restaurante o al equipo de plataforma
- `DELETE /staff/:staffUserId/pin` (ADMIN): borra el PIN y los contadores de bloqueo; la persona debe configurar uno nuevo. Registra `STAFF_PIN_RESET`
- revocación de sesiones: al cambiar o reiniciar una contraseña se guarda `app_metadata.sessions_valid_after` en la identidad de Supabase. `/auth/refresh` y `/auth/me` rechazan tokens emitidos antes de esa marca. Los access tokens ya emitidos siguen sirviendo en las demás rutas hasta que expiran (8 h); revocarlos al instante exige una columna en `staff_users` consultada en `BranchAccessService`
- recuperación por correo (staff activo y `platform_admin` activo): `POST /auth/password/forgot` `{ email, locale? }` (público, 5 por minuto por IP, siempre `202 { accepted: true }`; `503 MAIL_NOT_CONFIGURED` si no hay proveedor de correo) y `POST /auth/password/reset` `{ token, newPassword }` (público, 10 por minuto por IP, `200 { reset: true }`; `400 PASSWORD_RESET_TOKEN_INVALID`). El enlace del correo lleva el token de un solo uso en el fragmento (`/{locale}/restablecer#token=...`) y vence a los 30 minutos; al restablecer se aplica `sessions_valid_after` y se limpia `LOGIN_LOCKED`. Detalle, límites y variables en `r5-d09-correo-transaccional.md`

## Alcance del equipo por sucursal

`GET /staff`, `PATCH /staff/:id` y los reinicios de credenciales respetan las sucursales que administra quien llama (`adminBranchIds`):

- un ADMIN solo ve a quienes tienen un rol en sus sucursales o no tienen ningún rol, y solo ve sus roles en esas sucursales; un dueño con ADMIN en todas las sucursales ve todo
- no puede tocar a alguien que tenga rol ADMIN en una sucursal que no administra, ni desactivar (cambiar `status` de) a alguien activo en otras sucursales: 403 `STAFF_OUT_OF_SCOPE`. Un usuario que solo trabaja en otras sucursales responde 404
- al reemplazar roles solo se reescriben los de las sucursales administradas; los de otras sucursales quedan intactos
- reiniciar contraseña o PIN exige que todos los roles activos del usuario estén en sus sucursales y que tenga al menos uno
- crear una sucursal: un staff sin ningún rol solo puede crear la primera sucursal del restaurante

## PIN de aprobación

- `POST /auth/pin/set` (5 por minuto): el PIN debe tener 4 a 6 dígitos y no ser trivial (todos iguales o secuencia ascendente o descendente como `1234`, `4321`, `0000`): 400 `WEAK_PIN`. Un staff desactivado recibe 403 `ACCOUNT_DISABLED` y no se escribe nada
- crear el primer PIN no pide contraseña. Reemplazar un PIN existente exige `currentPassword` (400 `CURRENT_PASSWORD_REQUIRED` si falta, 400 `CURRENT_PASSWORD_INVALID` si no coincide; cuenta para el bloqueo de login), salvo dentro de los 10 minutos siguientes a un login con contraseña (el token lleva `pwdAt`; `/auth/refresh` y el login con PIN no lo propagan)
- cada alta o cambio escribe en la auditoría `PIN_SET` o `PIN_CHANGED` (sin el PIN) y reinicia los contadores de bloqueo del login con PIN y de aprobaciones
- el perfil de `/auth/me`, del login y cada fila de `GET /staff` incluyen `hasPin` para que la UI muestre quién puede aprobar
- `DELETE /staff/:staffUserId/pin` (ADMIN) sigue siendo el reinicio cuando alguien olvidó el suyo

## Alta de staff y errores del proveedor de identidad

- `POST /staff` tiene límite de 20 por minuto. Un correo repetido en el mismo restaurante, una carrera entre dos altas simultáneas o un correo ya registrado en Supabase responden 409 (nunca 500); una contraseña débil o rechazada por el proveedor responde 400. Si Supabase falla al crear la identidad (por ejemplo un 500 porque otra alta simultánea acaba de crear el mismo correo), el servicio vuelve a buscar el correo y, si ya existe, responde 409. Al revertir una identidad recién creada no la borra si otra alta ya le asoció un perfil staff
- si el correo ya existe en la identidad compartida (otro restaurante) se vincula sin consentimiento, decisión vigente hasta tener invitaciones por correo. Nunca se vincula una identidad de platform admin (409) y cada vínculo escribe `STAFF_IDENTITY_LINKED` en la auditoría con el ADMIN que lo hizo
- `PATCH /staff/:id` toma un candado por restaurante (`pg_advisory_xact_lock(hashtext('staff-admin:' || restaurantId))`), bloquea con `FOR UPDATE` la fila del staff editado y las de todos los ADMIN activos del restaurante y verifica dentro de la transacción que quede al menos un ADMIN activo, de modo que dos ediciones simultáneas ni mezclan roles ni dejan al restaurante sin administrador
- desactivar a alguien borra sus tokens de dispositivo y las notificaciones push solo se envían a staff ACTIVE; sus roles se conservan para que reactivarlo no obligue a reasignarlos
- el login por contraseña distingue una caída o limitación de Supabase (429, 5xx o error de red) de credenciales inválidas: responde 503 `AUTH_PROVIDER_UNAVAILABLE` y devuelve el intento al contador de bloqueo, para que una caída del proveedor no bloquee cuentas

## Dueño del restaurante

Dueño = `ADMIN` activo en todas las sucursales activas del restaurante (el admin de un restaurante de una sola sucursal lo es). El perfil de `/auth/me` y del login trae `isRestaurantOwner`. La regla es la misma en el perfil y en `BranchAccessService` (`isOwnerOfAllBranches`): hay al menos un rol `ADMIN` activo y la cantidad de sucursales `ACTIVE` donde lo es alcanza el total de sucursales `ACTIVE` del restaurante (las sucursales `INACTIVE` se ignoran, tengan o no rol del usuario). Al crear una sucursal, `POST /branches` evalúa esta regla dentro de la transacción, con el restaurante bloqueado, así que creaciones paralelas solo pueden ser rechazadas por la cuota de sucursales.

- crear sucursales, conectar, desconectar, pausar, reanudar y elegir pasarela preferida (Mercado Pago y Transbank) exigen ser dueño: un ADMIN de solo algunas sucursales recibe 403 `RESTAURANT_OWNER_REQUIRED`. El primer alta de un restaurante sin sucursales sigue abierta al staff sin roles
- `GET /payment-accounts/mercado-pago` y `GET /payment-accounts/transbank` solo responden a ADMIN, SUPERVISOR y CASHIER; solo ADMIN ve `externalAccountId`, `publicKey`, `childCommerceCode` y `lastErrorMessage`
- `GET /branches` devuelve todas las sucursales al dueño y, a los demás, solo aquellas donde tienen un rol. Los poderes de un ADMIN sobre su propia sucursal no cambian
- el conteo de sucursales viaja en el caché de `BranchAccessService` (20 s); si un dueño crea una sucursal, el resto de admins conserva su condición hasta que expira

## Trazas y observabilidad

La base ya esta preparada con OpenTelemetry.

Recomendacion gratuita para desarrollo:

- local: Jaeger o SigNoz levantado con Docker
- exportacion: OTLP HTTP usando `OTEL_EXPORTER_OTLP_ENDPOINT`

La idea es mantener trazas fuera del dominio, como infraestructura intercambiable.
