# Notificaciones Push y Login por PIN

## Objetivo

Resuelve los 3 pendientes de código dejados por `sazono-staff-app/docs/03-ai-context.md`
(push en primer plano, infra de push en backend, login por PIN) que no dependían
de la cuenta de Apple Developer Program. Este doc cubre el lado backend; ver doc
16 de `sazono-ui` para el lado frontend.

## A. Infra de push (Firebase Cloud Messaging)

### Modelo de datos

`StaffDeviceToken` (`staff_device_tokens`): `staffUserId` (FK a `StaffUser`,
`onDelete: Cascade`), `fcmToken`, `platform` (`'android' | 'ios' | 'web'`),
`createdAt`, `lastSeenAt`. `@@unique([staffUserId, fcmToken])` — un mismo
dispositivo puede re-registrarse (upsert) sin duplicar filas. Un token pertenece a un
solo usuario a la vez: al registrarlo, `RegisterDeviceTokenService` borra las filas del
mismo `fcmToken` de otros usuarios (dispositivo compartido) y conserva como máximo los
10 tokens más recientes por usuario. El DTO exige `fcmToken` de 20 a 4096 caracteres.

Idioma por dispositivo (ronda 5, D14): `staff_device_tokens.locale` (`'es' | 'en'`, por defecto `'es'`). `POST /notifications/device-tokens` acepta `locale` opcional (`@IsIn(['es','en'])`, otro valor da 400 `VALIDATION_FAILED`); el upsert guarda `locale ?? 'es'` al crear y solo actualiza la columna cuando el cliente envía `locale` (un cliente antiguo que se vuelve a registrar no pisa un `en` guardado).

Los textos de los avisos viven en `src/modules/notifications/domain/push-text.ts` (funciones puras por tipo: nueva orden, pedido listo, ticket reportado, piden la cuenta, llaman al mesero, comanda sin imprimir, impresora sin conexión y en línea, boleta sin emitir). `PushNotificationService.notifyBranchRoles` y `sendToStaffUsers` reciben un `PushPayloadInput`: un payload estático (se envía igual a todos, como el aviso de D02) o una función `(locale) => payload`. Con función, los tokens se agrupan por (sonido, idioma) y se envía un multicast por grupo (máximo 4, en paralelo); un idioma desconocido en la base se trata como `es`. Lo que escribe el usuario (nombre de impresora, motivo del reporte, etiqueta de la mesa) no se traduce.

### Módulo nuevo `src/modules/notifications/`

- `common/firebase/firebase-admin.service.ts` (módulo `FirebaseModule`, `@Global()`,
  mismo patrón que `SupabaseModule`): envuelve `firebase-admin`. **Gateado por env** —
  si `FIREBASE_PROJECT_ID`/`FIREBASE_CLIENT_EMAIL`/`FIREBASE_PRIVATE_KEY` no están
  las 3 presentes, `isEnabled` queda en `false` y loguea una advertencia al arrancar;
  no lanza excepción, no bloquea el arranque de la app.
  **Verificado 2026-10-06:** con las 3 variables cargadas en el `.env` (proyecto
  `sazono-e4d41`) el envío real funciona (ver `Pendiente`).
- `PushNotificationService.sendToStaffUsers(staffUserIds, payload)`: junta los
  `fcmToken` de esos usuarios y llama `messaging().sendEachForMulticast(...)`; si
  `!isEnabled` o no hay tokens, `return` (no-op). Limpia automáticamente los tokens
  que Firebase reporta como `messaging/registration-token-not-registered`.
  El envío se parte en lotes de 500 tokens (límite de `sendEachForMulticast`); un lote
  que falla se registra en el log y no impide limpiar los tokens inválidos de los demás.
  `notifyBranchRoles(branchId, roles, payload)` es un atajo que resuelve
  `staffUserId`s vía `StaffUserBranchRole` (`status: ACTIVE`, rol en la lista).
- `DeviceTokensController`: `POST`/`DELETE /notifications/device-tokens`
  (`JwtAuthGuard` + `RequireProfileType(STAFF)`), usa `user.profileId` del token como
  `staffUserId` — el cliente nunca envía su propio id.

### Eventos de dominio (vía `EventEmitter2`, ya estaba registrado global pero inerte)

- `order.created` (`src/modules/orders/domain/order-events.ts`), emitido en
  `create-waiter-order.service.ts` **después** del `$transaction` (no dentro, para no
  notificar si la transacción falla). Escuchado por `OrderCreatedListener` →
  `notifyBranchRoles(branchId, [KITCHEN, BAR], ...)`.
- `station-ticket.ready` (`src/modules/kitchen/domain/station-ticket-events.ts`),
  emitido en `update-station-ticket-status.service.ts`, condicionado a
  `dto.status === StationTicketStatus.READY`, después del `$transaction`. Escuchado
  por `StationTicketReadyListener` → `sendToStaffUsers([order.createdByStaffUserId], ...)`.

Copy de estas notificaciones: en español, no localizado por perfil/restaurante (el
backend no tiene i18n) — follow-up si se vuelve un problema real.

### Avisos entre roles y canal en vivo (ronda 5, D02)

- `staff-alert.created` (`src/modules/notifications/domain/staff-alert-events.ts`), emitido en `create-staff-alert.service.ts` después del `INSERT`. `StaffAlertPushListener` → `notifyBranchRoles(branchId, targetRoles, ...)` con el nuevo quinto parámetro opcional `excludeStaffUserIds` (el emisor no recibe el push de su propio aviso). Título `Aviso de {nombre} ({rol})`, `data.type = 'staff-alert.created'`. El WebView lo muestra como notificación local sin cambios nativos.
- `GET /notifications/pulse` (canal en vivo de sucursal) y `POST`/`GET /notifications/alerts`: contrato, variable `BRANCH_PULSE_ENABLED`, matriz de quién recibe qué y límites en `docs/r5-d02-avisos-entre-roles.md`.

## B. Login por PIN

### Modelo de datos (`StaffUser`)

`pinHash` (bcrypt, `bcryptjs`), `pinSetAt`, `pinFailedAttempts` (`@default(0)`),
`pinLockedUntil`. Ningún campo es obligatorio — un staff sin PIN configurado
simplemente tiene `pinHash: null`.

### Endpoints (`AuthController`/`AuthService`)

- `POST /auth/pin/set` (`JwtAuthGuard`): guarda `bcrypt.hash(pin, 12)` (costo `PIN_SALT_ROUNDS`; los PIN
  guardados con costo 10 siguen validando y se re-hashean a 12 al primer PIN correcto, doc 65) para el
  `profileId` del token. Rechaza con `403` si el perfil autenticado no es `STAFF`.
- `POST /auth/pin/login` (público, `@Throttle({ limit: 10, ttl: 60_000 })` además del
  `ThrottlerGuard` global): recibe `{ staffUserId, pin }`. El flujo:
  1. Busca el `StaffUser`; si no existe, no está `ACTIVE`, o no tiene `pinHash` →
     `401` genérico (`"PIN invalido."`), sin distinguir el motivo.
  2. Si `pinLockedUntil` está en el futuro → `401` `PIN_LOCKED` sin comparar el PIN.
  3. `bcrypt.compare`; si falla, incrementa `pinFailedAttempts` y, al llegar a
     `PIN_MAX_FAILED_ATTEMPTS` (5), resetea el contador a 0 y fija
     `pinLockedUntil = now + 15min`. El incremento y el bloqueo son un solo `UPDATE ... RETURNING` condicional, así que dos intentos simultáneos no pasan del límite.
  Los fallos llevan códigos estables: `PIN_INVALID` con `attemptsRemaining` (4, 3, 2, 1) y `PIN_LOCKED` con `attemptsRemaining: 0`, `retryAfterSeconds`, `lockedUntil` y la cabecera `Retry-After`. El quinto intento fallido ya responde `PIN_LOCKED`. Un usuario que no existe, está desactivado o no tiene PIN responde `PIN_INVALID` sin `attemptsRemaining`. Detalle en doc 50.
  4. Si acierta, resetea el contador, resuelve el perfil (mismo `mapStaffUser`
     privado que ya usaba `resolveProfile` — se extrajo para reusarlo acá) y firma
     los mismos tokens que el login normal (`signTokens`).
- `staffUserId` es un UUID no enumerable — el lockout es la protección real contra
  fuerza bruta, no la opacidad del id.

## Migraciones — mismo gotcha que doc 18

`prisma migrate dev`/`diff` no funcionan en este proyecto (FK cruzada a
`auth.users` rompe la shadow DB y la introspección — ver doc 18 para el detalle
completo, no se repite acá). Se usó el mismo flujo: `migration.sql` escrito a mano
(`20260721100000_staff_device_tokens`, `20260721180000_staff_user_pin`) +
`prisma migrate deploy` (no usa shadow DB, aplica y registra en
`_prisma_migrations`).

## Bug real encontrado en integración (vive en `sazono-ui`, no acá)

El proxy de `sazono-ui` (`src/app/api/backend/[...path]/route.ts`) forzaba
`Content-Type: application/json` en la respuesta incluso cuando el backend
respondía con body vacío y sin ese header (exactamente el caso de estos 3
endpoints, que devuelven `void`) — el cliente intentaba `response.json()` sobre un
body vacío y tiraba `Unexpected end of JSON input`. Esto hacía que el registro de
token de dispositivo fallara **en silencio** desde el principio. Detalle completo y
fix en doc 16 de `sazono-ui`.

## Verificación

`auth.service.spec.ts` (login/lockout/set) y `push-notification.service.spec.ts`
(no-op sin Firebase, limpieza de tokens inválidos, resolución de roles) nuevos;
`create-waiter-order.service.spec.ts`/`update-station-ticket-status.service.spec.ts`
extendidos para verificar el `emit`. 46 suites / 165 tests, `tsc --noEmit` y
`eslint` limpios.

Verificado además en vivo (emulador Android, cuenta real `mesero1@gmail.com` /
Belifest providencia): login con contraseña → crear PIN → `pin_hash` guardado →
logout borra el device token → siguiente visita entra directo con PIN → PIN
incorrecto incrementa `pin_failed_attempts` y muestra error → PIN correcto entra y
resetea el contador. Confirmado por query directa a la base en cada paso, no solo
por la UI.

## Pendiente

1. **Envío real de push de punta a punta sin probar** *(histórico, a 2026-07-21).*
   Las credenciales se obtienen en Firebase Console → Project Settings → Service
   Accounts → Generate new private key; sin ellas, `PushNotificationService` es un
   no-op silencioso (ver `A.`).
   **Verificado 2026-10-06:** con `FIREBASE_*` cargadas en el `.env`, un mesero
   abrió una mesa virtual (ticket #8, "Push test"), pidió, cocina (API, cuenta
   KITCHEN) marcó el ticket de estación `READY` y el backend envió el push FCM, que
   llegó al emulador Android como "Pedido listo" / "#8 Push test: tu pedido esta
   listo para servir." (audiencia: quien abrió la sesión, vía Firebase Admin). Sin
   verificar por separado: push a otros meseros/cajeros en mesas virtuales y la
   gestión del proyecto/claves Firebase en producción.
2. iOS sigue bloqueado por falta de cuenta Apple Developer Program (sin cambios,
   ver docs de `sazono-staff-app`).
