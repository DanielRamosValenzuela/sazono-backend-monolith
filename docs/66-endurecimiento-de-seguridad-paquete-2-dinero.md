# 66. Endurecimiento de seguridad, paquete 2 (dinero)

Tres ajustes sobre cómo se cobra con Webpay y cómo se piden cuentas y pedidos por QR. No exigen migración ni tablas nuevas. La UI sigue funcionando sin cambios: los dos códigos de error nuevos que ve el comensal (`PAYMENT_TEMPORARILY_BLOCKED` y `QR_PENDING_ORDERS_LIMIT`) caen hoy en el mensaje genérico hasta que la UI los traduzca (ver "Pendientes para la UI").

| # | Tema | Qué cambia | Lo nota el comensal o el personal |
| --- | --- | --- | --- |
| A1 | Doble cobro con Webpay | Los tres inicios de pago con Webpay reservan el intento igual que Mercado Pago; si Transbank autoriza un cobro que la cuenta ya no puede recibir, se devuelve solo, y si no se puede devolver queda marcado para revisión manual con aviso al administrador | Solo en el caso raro: el comensal ve "cobro devuelto"; el administrador recibe un aviso si no se pudo devolver |
| M6 | Frenos en el pago público | Tope por minuto en las rutas públicas de pago y freno por cuenta tras 5 pagos rechazados en 10 minutos | Solo quien intenta muchas veces |
| M11 | Pedidos por QR | Tope por minuto al crear pedidos y máximo de 10 pedidos sin pagar por sesión de mesa | Solo una mesa que acumula pedidos sin pagar |

## A1. Doble cobro con Webpay

### Qué se verificó antes de tocar nada

- Los tres inicios (`startForQrOrder`, `startForQrBill`, `startForSplitParticipant`, en `start-redirect-payment.service.ts`) creaban el intento con un `paymentAttempt.create` directo, sin bloquear la cuenta ni mirar nada. Mercado Pago y los pagos en línea ya usaban `reservePaymentAttempt` (bloqueo de la cuenta, revisión de saldo, ventana contra doble toque, pago en revisión, cobro con terminal activo).
- Al volver de Webpay, `confirm-redirect-payment.service.ts` registraba el pago dentro de una transacción. Si esa transacción fallaba (por ejemplo, porque la cuenta ya estaba pagada y el monto superaba el saldo), el error se propagaba, el intento quedaba PENDING y Transbank ya había autorizado el cobro: dinero cobrado sin registrar. El conciliador reintentaba cada vez con el mismo error.
- El adaptador de Webpay ya sabía devolver (`refund`: reversa o anulación) y consultar el estado de la devolución. No hizo falta cambiarlo. Lo que faltaba era usarlo en este camino.

### Qué cambió

**1. Reserva atómica al iniciar.** Los tres inicios llaman ahora a `reservePaymentAttempt` (mismo código que Mercado Pago):

- bloquea la cuenta con `FOR NO KEY UPDATE`;
- relee estado y saldo ya con el candado puesto (antes se leían sin bloquear);
- rechaza si hay un pago en revisión o un cobro con terminal en curso;
- rechaza si ya hay un intento sin referencia del proveedor en los últimos 30 segundos para la misma orden o el mismo participante (`PAYMENT_IN_PROGRESS`).

Dos toques simultáneos sobre la misma orden o el mismo participante: el segundo recibe 409 `PAYMENT_IN_PROGRESS` y nunca llega a Transbank.

**Límite que se mantiene a propósito.** En el pago de la cuenta completa no se impide que dos personas inicien a la vez un pago por todo el saldo. Es igual que en Mercado Pago, y bloquearlo rompería el caso legítimo de varios comensales pagando partes distintas al mismo tiempo (hay una prueba que lo exige). La garantía en ese caso es el punto siguiente.

**2. Cobro autorizado que la cuenta ya no puede recibir.** Al confirmar el retorno de Webpay (y al conciliar), si el registro del pago falla, el servicio entrega el caso a `ApprovedChargeCompensationService`, el mismo mecanismo que usa Mercado Pago:

| Resultado | Qué queda | Qué ve el comensal |
| --- | --- | --- |
| Transbank devolvió el cobro | Intento FAILED con la razón de devolución automática; auditoría `PAYMENT_CHARGE_AUTO_REFUNDED` | "No pudimos registrar tu pago porque la cuenta cambió mientras pagabas. El cobro fue devuelto automáticamente." |
| No se pudo devolver (Transbank rechazó, quedó pendiente o no respondió) | Intento PENDING marcado `MANUAL_RECONCILIATION`; auditoría `PAYMENT_CHARGE_ORPHANED`; log de error; aviso push a ADMIN y SUPERVISOR de la sucursal | Mensaje de "pago aprobado sin conciliar" (`PAYMENT_APPROVED_UNRECONCILED`) |
| Error pasajero (base caída, tiempo agotado) | El intento sigue PENDING con su referencia guardada; el error se propaga y el conciliador reintenta | Error de servidor, no "aprobado" |

Casos nuevos que ahora se detectan y se devuelven en vez de registrarse dos veces:

- una segunda autorización sobre una orden que otro intento ya pagó (`ORDER_ALREADY_PAID`);
- una segunda autorización de un participante de división que ya pagó todo lo suyo (`PARTICIPANT_NOT_PAYABLE`);
- un monto mayor al saldo (`PAYMENT_EXCEEDS_REMAINING`).

**3. Nada queda sin rastro.** Un intento marcado para revisión manual no se vuelve a procesar: el conciliador de Webpay lo excluye de su consulta, el retorno del comensal lo responde sin tocar Transbank y la compensación no repite ni la auditoría ni el aviso. El resumen del conciliador suma ahora `needsManualReview`, y un conflicto que deja el intento todavía PENDING se cuenta como `stillPending` y se loguea como error, ya no como "resuelto por otra solicitud".

**Cómo se avisa al personal.** Auditoría con actor del sistema más push a ADMIN y SUPERVISOR de la sucursal (mismo patrón que las alertas de impresión y de boletas). No se usó `staff_alerts` porque esa tabla exige un usuario autor y no se puede crear uno sin cambiar el esquema. Texto: "Cobro por conciliar. Un cobro aprobado no se pudo registrar ni devolver. Revísalo con el proveedor de pagos."

### Cómo resolver un cobro marcado

1. Buscar en la auditoría la acción `PAYMENT_CHARGE_ORPHANED` (trae el intento, la cuenta, el monto y el resultado de la devolución).
2. Ver la transacción en el panel de Transbank con la referencia del intento.
3. Devolverla ahí (o registrar el pago a mano si corresponde cobrar) y dejar el intento en su estado final.

### Qué se probó y qué no

Probado con pruebas automáticas (adaptador y base simulados): reserva y rechazo de dos inicios simultáneos de una orden y de un participante; saldo que cambia entre la lectura y el bloqueo; cuenta pagada o abandonada entre ambas; pagos parciales simultáneos que siguen pasando; devolución exitosa, rechazada, pendiente, ambigua y sin cuenta de pasarela disponible; error pasajero que no devuelve ni marca; aviso que falla sin romper la marca; conciliación idempotente (segunda pasada no ve el intento).

**No se pudo probar sin Transbank real:** que la reversa o anulación real acepte el cobro en las condiciones del caso (mismo día, cuotas, tarjeta de débito), los tiempos de respuesta del `refund` y que el push llegue a un celular. Hay que probarlo en el ambiente de integración de Transbank antes de salir a producción.

## M6. Frenos en el pago público

**Tope por minuto.** Las seis rutas públicas que inician o hacen un pago (pagar orden, pagar orden con redirección, pagar cuenta, pagar cuenta con redirección, pagar parte de una división y pagar parte con redirección) llevan `@Throttle` de 10 por minuto. El contador se identifica por IP (`/64` en IPv6) más el token QR o el token del participante (`src/common/http/qr-token-throttle-tracker.ts`), de modo que una mesa muy activa no bloquea a las demás ni se evade rotando cabeceras. Las lecturas siguen con sus topes anteriores.

**Freno por cuenta.** Antes de reservar un intento (`reservePaymentAttempt`), `assertNoRejectedAttemptBurst` cuenta los intentos FAILED de esa cuenta en los últimos 10 minutos. Con 5 o más responde 429 `PAYMENT_TEMPORARILY_BLOCKED` con mensaje en español y `retryAfterSeconds` (más la cabecera `Retry-After`): el tiempo que falta para que el rechazo más antiguo de los cinco salga de la ventana. Sin tablas nuevas: se leen los `payment_attempts` y se usa el índice `[billId, status]`.

**Qué cuenta como rechazo.** Solo los fallos del pago del comensal. No cuentan: abandono del formulario, tiempo agotado, token desconocido, error de red, aprobado sin conciliar, devolución automática, revisión manual y repetición idempotente. Así un problema nuestro o de la red nunca bloquea a un cliente honesto.

**Qué no se hizo y por qué.** No hay captcha ni monto mínimo nuevo: un mínimo rompería las divisiones legítimas (alguien que paga una parte pequeña o solo la propina) y el freno por cuenta ya corta el uso de la ruta para probar tarjetas.

**Efectos a tener en cuenta.**

- El freno vive en `reservePaymentAttempt`, así que también alcanza los cobros en línea que hace el personal. El efectivo y los pagos registrados fuera de línea no pasan por ahí y siguen disponibles aunque la cuenta esté frenada.
- Con 5 rechazos reales (por ejemplo, tarjeta sin fondos varias veces) el comensal espera hasta 10 minutos o pide ayuda al personal, que puede cobrar en efectivo.

## M11. Pedidos por QR

**Tope por minuto.** `POST /qr/tables/:qrToken/orders` lleva `@Throttle` de 10 por minuto, con el mismo contador por IP y token QR.

**Tope de pedidos sin pagar.** Se verificó que no existía ninguno: solo la expiración a los 30 minutos de los pedidos sin pagar. Ahora, dentro de la misma transacción que crea el pedido y después de bloquear la cuenta, se cuentan los pedidos QR de la sesión en `AWAITING_PAYMENT` o `PAYMENT_FAILED`. Con 10 o más se responde 409 `QR_PENDING_ORDERS_LIMIT` ("Esta mesa ya tiene 10 pedidos sin pagar. Paga o cancela alguno antes de pedir más.", con `maxPendingOrders`). Como se cuenta con la cuenta bloqueada, dos pedidos simultáneos no pueden tomar el último cupo.

**Qué no se rompe.** Un comensal solo, o varios en la misma mesa, pagan sus pedidos y el contador baja. Los pedidos ya pagados no cuentan. Un reintento con la misma `Idempotency-Key` devuelve el pedido original y no pasa por el tope. Los pedidos que nadie paga siguen expirando a los 30 minutos y liberan cupo.

## Efectos sobre la operación

- **Sin migración, sin variables de entorno nuevas, sin cambio de contrato** salvo los códigos nuevos: `PAYMENT_TEMPORARILY_BLOCKED` (429), `QR_PENDING_ORDERS_LIMIT` (409) y `ORDER_ALREADY_PAID` (409).
- Mercado Pago en modo órdenes (webhook y conciliador) comparte el mismo registro de pagos aprobados, así que también recibe la devolución automática y el aviso cuando el pago no se puede registrar.
- Los pagos exitosos no cambian.

## Pendientes para la UI

Traducir los tres códigos nuevos. Hoy un código desconocido se muestra como "pago rechazado". El caso "cobro devuelto automáticamente" también se ve como rechazo; el mensaje del servidor ya explica que el dinero fue devuelto, pero la UI podría mostrarlo con un texto propio.

## Riesgos que quedan

- **Devolución en cuotas.** Transbank limita las devoluciones parciales en ventas en cuotas; el caso del cobro completo no se ve afectado, pero la primera vez que ocurra con cuotas conviene revisar el resultado a mano.
- **Orden cancelada mientras el comensal paga.** Si nadie más pagó la orden, el pago se registra en la cuenta como antes (no se devuelve); es el comportamiento anterior y se dejó sin cambios.
- **Conciliador de Mercado Pago.** Un intento de Mercado Pago marcado para revisión manual sigue siendo visible para su conciliador de 48 horas, que puede darlo por fallido pasado ese plazo. Es el comportamiento que ya existía; el aviso al administrador llega antes.
- **Informe de integridad.** No se agregó una revisión que liste los intentos marcados; hoy se encuentran por la auditoría, el log y el aviso push.
- **Dos pagos completos simultáneos de la cuenta.** Siguen pudiendo iniciarse a la vez; solo el primero se registra y el segundo se devuelve al volver de Webpay.
