# 67 Endurecimiento de seguridad: producción estricta y reembolsos (paquetes 3 y 4)

Este documento explica en palabras simples dos cambios de seguridad que salieron de la auditoría y que protegen el dinero real cuando Sazono abra al público (febrero de 2027).

- Paquete 3: con `NODE_ENV=production` el backend se niega a arrancar si la configuración es insegura.
- Paquete 4: un cajero ya no puede devolver plata sin el PIN de un administrador cuando la sucursal no fijó un tope.

El código está en `src/common/config/validate-environment.ts`, `src/modules/card-terminals/**` y `src/modules/payments/application/refund-payment.service.ts`.

## Regla de oro: todo lo nuevo vale solo con NODE_ENV=production

- Sin `NODE_ENV` el backend se comporta como desarrollo (igual que antes).
- `NODE_ENV` solo acepta `development`, `test` o `production`. Cualquier otro valor (`prod`, `Production`, `staging`, `qa`) impide el arranque, para que un error de tipeo no deje el sistema en modo permisivo sin que nadie lo note.
- El QA actual de Render corre sin `NODE_ENV=production`, así que no se rompe: sigue arrancando con Swagger, terminales simuladas y los demás valores de prueba. La página Estado del sistema le va a mostrar advertencias por esos valores, y eso es lo esperado.

## Paquete 3A: qué exige el arranque en producción

Con `NODE_ENV=production` el backend junta todos los problemas en un solo mensaje en español (`Configuración insegura para producción: ...`), nombra las variables y nunca imprime sus valores. Se niega a arrancar si pasa cualquiera de estas cosas:

| Qué se revisa | Regla |
| --- | --- |
| `JWT_ACCESS_TOKEN_SECRET` y `JWT_REFRESH_TOKEN_SECRET` | Mínimo 32 caracteres, no pueden empezar con `change-me` y deben ser distintos entre sí (ya existía) |
| `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `DATABASE_URL` | Obligatorias (ya existía) |
| `PAYMENTS_ENCRYPTION_KEY` | Obligatoria aunque no haya pasarela conectada. Tiene que decodificar a exactamente 32 bytes en base64 (es una clave AES-256, así la usa `SecretCipherService`) y no puede ser un valor de ejemplo: si casi todos sus bytes se repiten (por ejemplo todo ceros) se rechaza |
| `PRINTING_PAIRING_SECRET` | Obligatoria, mínimo 32 caracteres y distinta de `PAYMENTS_ENCRYPTION_KEY`. Antes, si faltaba, se firmaban los códigos de emparejamiento de impresoras con la clave de cifrado de pagos; usar la misma clave para dos cosas distintas es una mala práctica y ya no se acepta |
| `PROXY_SHARED_SECRET` | Obligatoria, mínimo 32 caracteres, igual a `BACKEND_PROXY_SECRET` de la UI. Sin ella el backend no puede saber la IP real del cliente |
| `PAYMENTS_QR_GATEWAY_REQUIRED` | No puede ser `false`. Con `false`, un restaurante sin pasarela conectada registraba pagos QR sin cobrarlos |
| `CARD_TERMINALS_ALLOW_SIMULATED` | No puede ser `true` (las terminales simuladas aprueban cobros que no existen) |
| `SWAGGER_ENABLED` | No puede ser `true` (expone la documentación interna de la API) |
| `MERCADOPAGO_POINT_TEST_ACCESS_TOKEN` | No puede estar definida (es un token de pruebas; ver Paquete 3B) |
| `BRANCH_PULSE_ENABLED` | Sin cambios: en producción parte apagado y se enciende con `true` |

Decisiones que conviene saber:

- No se exige `sslmode` en `DATABASE_URL`. La conexión al pooler de Supabase ya va cifrada y forzar el parámetro podría romper un arranque que hoy funciona.
- Si un campo viene vacío o con solo espacios cuenta como no definido (igual que antes).
- Si `MERCADOPAGO_ENABLED=true` y la clave no mide 32 bytes, sigue saliendo el mensaje propio de Mercado Pago (`debe decodificar a 32 bytes`).

### Página Estado del sistema (`security.*`)

Se mantienen todos los ids existentes (`security.production`, `security.jwtSecrets`, `security.proxySecret`, `security.swagger`, `payments.encryptionKey`, `printing.pairingSecret`). Se agregan tres advertencias nuevas en el grupo `security`:

| Id | Advertencia cuando |
| --- | --- |
| `security.qrGateway` | `PAYMENTS_QR_GATEWAY_REQUIRED=false` (cobro QR sin pasarela) |
| `security.simulatedTerminals` | `CARD_TERMINALS_ALLOW_SIMULATED=true` |
| `security.pointTestToken` | `MERCADOPAGO_POINT_TEST_ACCESS_TOKEN` está definida |

Además `printing.pairingSecret` ahora es `ok` solo si `PRINTING_PAIRING_SECRET` existe y es distinta de `PAYMENTS_ENCRYPTION_KEY` (antes bastaba con la clave de cifrado). Ninguna advertencia muestra valores. La UI necesita una etiqueta (es/en) para cada id nuevo.

## Paquete 3B: modo de prueba de las terminales de tarjeta

El `config.testMode=true` de una terminal Mercado Pago Point usa `MERCADOPAGO_POINT_TEST_ACCESS_TOKEN` y se salta la verificación del ID del terminal. Un ADMIN podía activarlo desde la UI.

Decisión: en producción el modo de prueba se rechaza, no se ignora. Ignorarlo en silencio habría hecho que el cobro saliera por la cuenta real del restaurante con un ID de terminal de prueba.

- Crear o editar una terminal con `testMode: true` responde `400` con `code: TERMINAL_TEST_MODE_DISABLED` y el mensaje "El modo de prueba de los terminales de tarjeta no está permitido en producción." No se guarda nada.
- Una terminal que ya tenía `testMode` guardado falla al cobrar como "no entregado": no se llama a Mercado Pago ni se usa ningún token.
- Con `testMode: false` o sin el campo todo sigue igual.
- Fuera de producción no cambia nada.
- El arranque en producción falla si `MERCADOPAGO_POINT_TEST_ACCESS_TOKEN` está definida, así que ese token tampoco puede quedar olvidado en Render.

## Paquete 4: reembolsos del cajero

Antes: la columna `branch_settings.cashier_refund_limit` aceptaba vacío (`NULL`) y vacío significaba "sin tope". Las dos sucursales reales lo tenían vacío, o sea un cajero podía devolver cualquier monto sin que nadie lo aprobara.

Ahora, para un usuario que no es ADMIN:

| Tope de la sucursal | Qué pasa |
| --- | --- |
| Vacío (`NULL`) | Equivale a 0: todo reembolso exige el PIN de un administrador (`403 REFUND_NEEDS_APPROVAL` con `limit: "0"`). Con `approverStaffUserId` + `approverPin` válidos el reembolso se completa y queda `approvedBy` en el reembolso y `REFUND_APPROVED` en la auditoría |
| Un número, por ejemplo 5000 | Igual que antes: se pide aprobación solo si lo reembolsado hoy por ese cajero (sin aprobación) más el monto pedido supera el tope. Con tope 5000 y un reembolso de 3000 no se pide; si ya devolvió 3000 antes, otro de 3000 sí pide |
| 0 | Igual que vacío |

- El ADMIN sigue sin tope en todos los casos.
- Los reembolsos solo los pueden registrar ADMIN y CASHIER. SUPERVISOR no puede reembolsar, y eso se queda como estaba (puede ver el historial).
- No hay migración ni cambio de default en la base: es una regla del código. Una sucursal nueva creada sin tope queda con `NULL`, es decir, con PIN siempre.
- El mensaje cambia cuando el tope es 0: "Los reembolsos del cajero requieren el PIN de un administrador." (el código de error es el mismo `REFUND_NEEDS_APPROVAL`).
- La respuesta de `GET .../payments/:paymentId/refunds` informa `dailyLimit: { limit: "0", used, remaining: "0" }` a un cajero cuando el tope está vacío, para que la UI avise antes de enviar. `settings.cashierRefundLimit` sigue devolviendo `null` (es el valor guardado).
- Para devolverle autonomía a un cajero el ADMIN tiene que fijar un tope numérico en los ajustes de la sucursal (`settings.cashierRefundLimit`, entero entre 0 y 9999999999).

Quién lee `cashierRefundLimit` en el backend:

| Archivo | Uso |
| --- | --- |
| `src/modules/payments/application/cashier-refund-day-total.ts` | `effectiveCashierRefundLimit`: única regla (ADMIN sin tope, vacío = 0) |
| `src/modules/payments/application/refund-payment.service.ts` | Pide aprobación según el tope efectivo |
| `src/modules/payments/application/list-payment-refunds.service.ts` | `dailyLimit` y `settings.cashierRefundLimit` de la respuesta |
| `src/modules/branches/application/update-branch.service.ts`, `create-branch.service.ts`, `branch-mapper.ts` y los DTO de sucursal | Guardan y devuelven el valor tal cual (texto de ayuda de la API actualizado) |

Los reportes no usan el tope.

## Variables que el dueño debe fijar en Render al pasar a producción

Marcar solo después de probar en el QA. "No definir" significa borrar la variable en Render (o dejarla vacía).

| Variable | Valor en producción | Obligatoria | Si no se cumple |
| --- | --- | --- | --- |
| `NODE_ENV` | `production` | Sí | Sin ella el backend corre como desarrollo y nada de esto se exige |
| `PAYMENTS_ENCRYPTION_KEY` | Una clave nueva de 32 bytes en base64: `openssl rand -base64 32` | Sí | El backend no arranca |
| `PRINTING_PAIRING_SECRET` | Un secreto nuevo de 64 caracteres: `openssl rand -hex 32`, distinto de la clave anterior | Sí | El backend no arranca |
| `PROXY_SHARED_SECRET` | Un secreto de 64 caracteres: `openssl rand -hex 32`. El mismo valor va en `BACKEND_PROXY_SECRET` de la UI en Vercel | Sí | El backend no arranca |
| `JWT_ACCESS_TOKEN_SECRET` | Secreto propio de 32 caracteres o más, distinto del siguiente | Sí | El backend no arranca |
| `JWT_REFRESH_TOKEN_SECRET` | Secreto propio de 32 caracteres o más, distinto del anterior | Sí | El backend no arranca |
| `SUPABASE_URL` | La URL del proyecto Supabase de producción | Sí | El backend no arranca |
| `SUPABASE_ANON_KEY` | La clave anónima de ese proyecto | Sí | El backend no arranca |
| `SUPABASE_SERVICE_ROLE_KEY` | La clave de servicio de ese proyecto | Sí | El backend no arranca |
| `DATABASE_URL` | La conexión del pooler de producción | Sí | El backend no arranca |
| `SWAGGER_ENABLED` | No definir (o `false`) | No definirla | Con `true` el backend no arranca |
| `CARD_TERMINALS_ALLOW_SIMULATED` | No definir (o `false`) | No definirla | Con `true` el backend no arranca |
| `PAYMENTS_QR_GATEWAY_REQUIRED` | No definir (o `true`) | No definirla | Con `false` el backend no arranca |
| `MERCADOPAGO_POINT_TEST_ACCESS_TOKEN` | No definir | No definirla | Si existe el backend no arranca |
| `BRANCH_PULSE_ENABLED` | Sin cambios: `true` solo si se confirmó el plan de Vercel | No | Sin cambios de lógica |

Variables recomendadas que el arranque no exige (detalle en el doc 55): `CORS_ORIGIN` con el origen de la UI, `TRUST_PROXY_HOPS=1`, `PRISMA_CONNECT_ON_STARTUP=true`.

Cómo comprobarlo sin riesgo: antes de cambiar el servicio real, correr el backend localmente con esas variables y `NODE_ENV=production`. Si falta o sobra algo, el mensaje lista todo junto.

## Pruebas

- `src/common/config/validate-environment.hardening.spec.ts`: NODE_ENV inválido, QA sin `NODE_ENV` que sigue arrancando, cada regla de producción, todos los problemas juntos, sin eco de secretos.
- Los otros specs de `validate-environment` actualizaron su configuración de producción con las variables nuevas.
- `src/modules/card-terminals/application/card-terminals-test-mode.spec.ts` y `mercado-pago-point.adapter.spec.ts`: rechazo del modo de prueba en producción y que fuera de producción siga igual.
- `src/modules/platform-settings/application/system-status.service.spec.ts`: advertencias nuevas e ids existentes.
- `src/modules/payments/application/refund-payment.service.spec.ts` y `list-payment-refunds.service.spec.ts`: tope vacío pide aprobación siempre, tope 5000 con reembolso de 3000 no pide, acumulado del día que supera sí pide, ADMIN nunca pide, y la ruta con PIN válido completa el reembolso.
