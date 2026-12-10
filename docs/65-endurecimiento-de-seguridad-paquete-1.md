# 65. Endurecimiento de seguridad, paquete 1 (sin cambio de operación)

Siete ajustes que salieron de la auditoría y que no cambian cómo opera el local. Ninguno exige migración de base de datos ni cambios en la UI. Las sesiones abiertas siguen valiendo.

| # | Tema | Qué cambia | Lo nota el personal |
| --- | --- | --- | --- |
| 1 | PIN | El PIN se guarda con un candado más fuerte (costo 12) y los PIN viejos se mejoran solos | No |
| 2 | Logs | Los tokens QR ya no aparecen en la ruta de los logs | No |
| 3 | JWT | El algoritmo de las sesiones queda fijo en HS256 | No |
| 4 | Dependencias | `protobufjs` sube de 7.6.5 a 7.6.6 (parche) | No |
| 5 | OpenFactura | Conectar o desconectar el proveedor tributario exige ser dueño del restaurante | Solo un ADMIN de algunas sucursales |
| 6 | Webhook de Mercado Pago | Se compara monto, moneda, referencia y restaurante antes de marcar pagado | No (los pagos legítimos pasan igual) |
| 7 | Ajustes de plataforma | El enlace de descarga de la app del personal pide motivo | Solo el super admin |

## 1. PIN con costo 12

**Qué se cambió.** `PIN_SALT_ROUNDS` (en `src/modules/auth/auth.service.ts`) pasó de 10 a 12 y es la única constante: la usa `POST /auth/pin/set` al guardar el PIN. El PIN de aprobación (descuentos, reembolsos, anulaciones) es el mismo PIN del administrador y se verifica con `verifyStaffPin`, así que no hay otro lugar donde se haga el hash.

**Por qué.** Un costo 12 cuesta 4 veces más a quien intente adivinar PIN si alguna vez se filtra la base. Con PIN de 4 a 6 dígitos el bloqueo por intentos (5 fallos, 15 minutos) sigue siendo la defensa principal; esto es una capa más.

**Hashes viejos.** El costo viaja dentro del propio hash, por eso los PIN guardados con costo 10 (o 4, en pruebas) siguen validando sin tocar nada. Además, la primera vez que alguien entra con un PIN correcto cuyo hash tiene un costo menor, el sistema lo vuelve a guardar con costo 12:

- la escritura solo ocurre si el PIN fue correcto;
- es condicional (`WHERE id = ... AND pinHash = <hash viejo>`): si el PIN cambió entre medio, no pisa el nuevo;
- no toca `pinSetAt` ni los contadores;
- si la escritura falla, el ingreso igual se completa y queda un aviso en el log.

**Efecto operativo.** Cada verificación de PIN usa cerca de 160 ms de CPU en vez de 45 ms (medido con `bcryptjs`). Es imperceptible para quien entra, pero conviene recordarlo si alguna vez se mide la CPU del servidor gratuito en hora punta de ingresos.

## 2. Tokens fuera de los logs HTTP

**Qué se cambió.** El serializador de la petición (`src/common/observability/http-logger-options.ts`) ya descartaba el `?query`. Ahora además reemplaza por `[token]` el segmento secreto de las dos rutas públicas que lo llevan en el path:

- `/api/v1/qr/tables/<qrToken>/...` (menú, pedidos, cuenta, divisiones, pagos, boleta)
- `/api/v1/qr/split-participants/<participantToken>/...` (enlace de pago de cada comensal en una división)

Son los únicos parámetros de ruta con valor secreto en los controladores (se revisaron todos los `@Controller`; el resto son UUID de recursos que exigen sesión). Las rutas del personal que comparten la palabra `tables` (por ejemplo `floor/tables/:tableId`) no se tocan: el patrón exige el prefijo `/qr/`. La comparación no distingue mayúsculas, igual que el router.

**Por qué.** Quien ve el log (soporte, el proveedor de logs) podía armar la URL de una mesa o pagar por un comensal.

**Efecto operativo.** Para investigar una petición se busca por `x-request-id` (que sigue en el log y en la respuesta) o por la hora; ya no se puede buscar por el token. Si más adelante se trazan las peticiones con OpenTelemetry (`OTEL_ENABLED=true`), el atributo de ruta de los spans sí llevaría el token: está pendiente, ver "Lo que quedó fuera".

## 3. JWT fijo en HS256

**Qué se cambió.** El algoritmo se declara una sola vez (`JWT_ALGORITHM` en `src/modules/auth/application/jwt-algorithm.ts`) y se exige en todos los sitios:

| Sitio | Qué hace |
| --- | --- |
| `auth.module.ts` (`buildJwtModuleOptions`) | `signOptions.algorithm` y `verifyOptions.algorithms`: cubre el access token, el refresh token (login, refresh, logout) y toda verificación con `JwtService` |
| `jwt.strategy.ts` | `algorithms: ['HS256']` en la estrategia de Passport (cada petición autenticada) |
| `support-sessions.service.ts` | El token de "Ver como" se firma con `algorithm: 'HS256'` (usa su propio `JwtModule.register({})`) |
| `throttle-tracker.ts` | Los dos `JwtService` que leen el `profileId` para el rate limit verifican solo HS256 |

Se revisaron todas las firmas (`signAsync` en `auth.service.ts` y en `support-sessions.service.ts`): ninguna usaba otro algoritmo. Con un secreto de texto, `jsonwebtoken` ya firmaba HS256 por defecto, por eso los tokens emitidos antes de este cambio son idénticos y siguen válidos.

**Por qué.** Sin lista de algoritmos, un token firmado con HS384 o HS512 y el mismo secreto se aceptaba. No era explotable sin el secreto, pero deja de depender de los valores por defecto de la librería.

**Efecto operativo.** Ninguno: no se invalida ninguna sesión y "Ver como" sigue funcionando (hay una prueba que firma el token de impersonación y lo pasa por la estrategia real).

**Diferido a propósito.** No se agregó `iss` ni `aud`. Al exigirlos, todos los tokens ya emitidos (sin esas claves) dejarían de valer y habría que cerrar todas las sesiones. Se hará el día de la rotación de secretos, cuando de todos modos se cierran todas las sesiones: ahí se firman los tokens nuevos con `issuer` y `audience` y se exigen en `verifyOptions` y en la estrategia.

## 4. Dependencias

`npm audit --omit=dev` marcaba `protobufjs <=7.6.5` (moderada, entra por `firebase-admin` y por OpenTelemetry). Se corrió `npm audit fix` sin `--force`: cambió una sola línea del lock (`protobufjs` 7.6.5 a 7.6.6, mismo mayor y menor). `package.json` no cambió y `firebase-admin` sigue en 14.5.1.

Resultado: `npm audit --omit=dev` y `npm audit` completo dan 0 vulnerabilidades. Las pruebas de notificaciones push (`push-notification.service.spec.ts`) y de estado del sistema (`system-status.service.spec.ts`) siguen pasando y `firebase-admin` carga bien.

**Efecto operativo.** Ninguno. En el próximo despliegue se instala 7.6.6 (hay que desplegar el `package-lock.json` nuevo).

## 5. OpenFactura: solo el dueño conecta o desconecta

**Qué se cambió.** `PUT` y `DELETE /v1/branches/:branchId/tax-provider` (`TaxProviderAccountService.put` y `.disconnect`) seguían el control de `ensureAccess(branchId, [ADMIN])`, pero escriben a nivel de restaurante: la API key sirve para todas las sucursales y desactiva la cuenta de todas. Ahora, además de ser ADMIN de esa sucursal, se exige ser dueño (ADMIN de todas las sucursales activas), con la misma función que usan las pasarelas de pago (`assertRestaurantOwner`). Si no lo es: `403 RESTAURANT_OWNER_REQUIRED` con el mensaje "Solo un ADMIN de todas las sucursales del restaurante puede conectar (o desconectar) el proveedor de documentos tributarios." El chequeo corre antes de verificar la key con el proveedor, así que un no dueño no gasta llamadas al proveedor.

`GET .../tax-provider` (estado) queda como estaba: cualquier ADMIN de la sucursal. El resto de las escrituras de `tax-documents` (reintentar, reemitir) no tocan credenciales y no cambian.

**Efecto operativo.** Un ADMIN de una sola sucursal de un restaurante con varias sucursales ya no puede cambiar la key ni desconectar la boleta electrónica de todo el restaurante; lo hace el dueño. Un restaurante de una sola sucursal no nota nada, porque su ADMIN es el dueño. La sesión "Ver como" de soporte conserva el comportamiento de dueño que ya tiene para las pasarelas. La pantalla actual muestra el mensaje del servidor al fallar; opcionalmente la UI puede ocultar los botones a quien no es dueño con `isRestaurantOwner`, como ya hace el panel de pagos.

Contrato: ver `45-openfactura.md` (tabla de endpoints) y `50-contrato-de-errores-http.md` (sección "Dueño del restaurante").

## 6. Webhook de Mercado Pago: se compara contra el intento

**Qué había.** El webhook reconsulta el pago a Mercado Pago, pero el resultado (monto, moneda, `external_reference`) no se comparaba con el intento. En el camino de respaldo por `user_id`, un dueño con su propia cuenta de Mercado Pago que conociera el id de un intento de otro restaurante podía crear un pago con ese `external_reference` y el sistema lo habría marcado pagado (el id es un UUID, no se adivina, pero tampoco debía bastar).

**Qué se exige ahora** (`handle-mercado-pago-webhook.service.ts`, función `findWebhookMismatches`), para cualquier notificación antes de aplicar nada (pagar, fallar, registrar estado o conciliar reembolsos):

- **Restaurante:** el restaurante de la cuenta de Mercado Pago que envió la notificación es el del intento.
- **Monto:** el monto del pago es igual a `attempt.amount`. Ese valor es lo que se envió a la pasarela: principal más propina (`paidAmount = principal + tip`), tanto en pago completo como parcial, de una orden QR o de un participante de una división. Se compara a 2 decimales y acepta formatos equivalentes (`11800`, `11800.0`, `11800.00`). Si el intento no tiene monto guardado no se compara (ese caso ya se revisa a mano más adelante).
- **Moneda:** la del pago es la del restaurante (sin distinguir mayúsculas).
- **Referencia:** el `external_reference` es el id del intento. Falta de monto, moneda o referencia cuenta como discrepancia.

**Qué pasa si no coincide.** No se marca pagado ni fallido, no se registra estado del proveedor y no se concilian reembolsos. Se deja:

- un log `webhook_mismatch` (nivel warn) con el id de la notificación, el id del intento, los ids de restaurante involucrados y la lista de discrepancias; sin correo, nombre ni datos del pagador;
- una fila de auditoría `PAYMENT_WEBHOOK_MISMATCH` (sin autor, entidad `PaymentAttempt`) en el restaurante dueño del intento, con `mismatches`, monto y moneda esperados y recibidos, y el resultado reportado (`after`);
- la notificación marcada como procesada con `processError` "Discrepancia de seguridad (...)" (queda visible en `payment_webhook_events`).

Mercado Pago recibe 200 igual que siempre (el controlador no cambia), así que no hay reintentos. El servicio devuelve el estado interno nuevo `MISMATCH`.

**Efecto operativo.** Un pago legítimo no cambia: el cobro por tarjeta en línea se resuelve en la misma llamada de cobro y el webhook solo es la red de seguridad para cobros que quedaron pendientes; y esos traen el monto exacto que cobró Sazono. Para vigilar, el super admin puede buscar `action = 'PAYMENT_WEBHOOK_MISMATCH'` en `audit_logs`. Cualquier fila es una señal que hay que mirar: o alguien probó algo, o Mercado Pago devolvió un pago con otro monto (por ejemplo si se cambió el redondeo de la propina), y en ese caso el cobro queda sin conciliar hasta revisarlo.

No cambió el adaptador (`mercado-pago-gateway.adapter.ts`): ya entrega monto, moneda y referencia en la foto del pago, en los dos modos (`payments` y `orders`).

## 7. Enlace de descarga de la app del personal

**Qué se cambió.** `staffApp.downloadUrl` pasó de sensibilidad normal a alta (`settings-registry.ts`): cambiar o restablecer el enlace exige motivo de 10 a 500 caracteres, queda en la auditoría con el motivo y la API lo informa con `requiresReason: true`. Quedan con motivo `mail.from`, `staffApp.minVersionCode` y `staffApp.downloadUrl`.

La validación de `https` ya existía al escribir (`https_required`, sin credenciales en la URL, sin espacios, hasta 500 caracteres). Faltaba en la lectura del entorno: ahora un `STAFF_APP_DOWNLOAD_URL` que no cumpla se ignora (el ajuste queda sin enlace) en lugar de publicarse tal cual en la pantalla de actualización.

**Por qué.** Este enlace es público y es adonde la app manda al personal a instalar una actualización: cambiarlo a un sitio falso sería una vía de ataque.

**UI.** No necesita cambios. El diálogo de edición (`setting-edit-dialog.tsx`) decide si muestra el motivo con `item.requiresReason` que viene del servidor, no con una lista fija de claves.

**Efecto operativo.** Cambiar el enlace desde Ajustes de plataforma pide ahora un motivo. No afecta a las tablets.

## Lo que quedó fuera (para decidir)

- **Trazas con OpenTelemetry:** si se activa `OTEL_ENABLED`, el instrumentador HTTP registra la ruta completa en los spans. Hay que enmascarar los mismos segmentos en esa configuración antes de encenderlo.
- **Conciliación periódica de Mercado Pago:** `ReconcileMercadoPagoPaymentsService` y `ConfirmRedirectPaymentService.applySnapshotOutcome` aplican el resultado de un pago sin comparar el monto. Ahí el intento ya trae la referencia que guardó Sazono al cobrar (no es un dato que entra desde afuera), por eso el riesgo es menor que en el webhook, pero conviene la misma comparación cuando se toque esa zona.
- **`iss` y `aud` en el JWT:** el día de la rotación de secretos (ver el punto 3).
- **UI:** ocultar los botones de OpenFactura a quien no es dueño.

## Pruebas

| Tema | Archivo |
| --- | --- |
| PIN | `auth.service.spec.ts` (costo 12 al guardar; re-hash desde costo 4 y 10; sin re-hash con costo 12, con PIN malo, bloqueado o sin PIN; falla de escritura; carrera con un cambio de PIN), `auth.service.sessions.spec.ts` y `approval-pin.service.spec.ts` (mocks al día) |
| Logs | `http-logger-options.spec.ts` |
| JWT | `auth.module.spec.ts` (firma HS256, rechazo de HS384/HS512, refresh), `jwt.strategy.spec.ts` (acepta HS256 y token de impersonación, rechaza HS384/HS512 y token sin firma), `support-sessions.service.spec.ts` |
| OpenFactura | `tax-provider-account.service.spec.ts` |
| Webhook | `handle-mercado-pago-webhook.service.spec.ts` (coincidencia legítima con propina y con pago parcial, formatos de monto, cada discrepancia por separado, cuenta de otro restaurante, sin datos personales en log ni auditoría, 200 sin reintento) |
| Ajustes | `settings-registry.spec.ts`, `platform-settings.service.spec.ts` |
