# API Curl Examples

## Notas

- Base URL local versionada: `http://localhost:3000/api/v1`
- si cambias `PORT` o `API_PREFIX`, actualiza estos ejemplos
- si cambias la version, actualiza `v1`
- para endpoints protegidos usa `Bearer <TOKEN>`

## Auth login

```bash
curl --request POST "http://localhost:3000/api/v1/auth/login" \
  --header "Content-Type: application/json" \
  --data '{
    "email": "platform-admin@sazono.cl",
    "password": "ChangeMe123!",
    "profileType": "platform_admin"
  }'
```

## Respuesta esperada de auth login

```json
{
  "accessToken": "jwt-token",
  "refreshToken": "jwt-refresh-token",
  "tokenType": "Bearer",
  "expiresIn": "8h",
  "expiresAt": "2026-07-14T18:00:00.000Z",
  "user": {
    "authIdentityId": "uuid",
    "profileType": "platform_admin",
    "profileId": "uuid",
    "email": "platform-admin@sazono.cl",
    "firstName": "Daniel",
    "lastName": "Ramos",
    "restaurantId": null,
    "branchRoles": []
  }
}
```

## Auth refresh

```bash
curl --request POST "http://localhost:3000/api/v1/auth/refresh" \
  --header "Content-Type: application/json" \
  --data '{
    "refreshToken": "jwt-refresh-token"
  }'
```

Sin `Authorization` header: el propio `refreshToken` es la credencial. La respuesta tiene el mismo shape que `POST /auth/login` (ver arriba), con `accessToken` y `refreshToken` nuevos — cada refresh rota ambos tokens y el token recibido deja de servir pasados 120 s desde su primer uso (dentro de ese plazo un reintento se acepta). Errores 401 con `code`: `REFRESH_TOKEN_INVALID`, `SESSION_REVOKED`, `REFRESH_TOKEN_REUSED`, `ACCOUNT_DISABLED`.

## Auth logout

```bash
curl --request POST "http://localhost:3000/api/v1/auth/logout" \
  --header "Content-Type: application/json" \
  --data '{
    "refreshToken": "jwt-refresh-token"
  }'
```

Público: la posesión del refresh token es la credencial, así que funciona aunque el access token ya haya vencido. Responde `204` sin cuerpo siempre que el cuerpo sea válido, sin revelar si el token servía. Revoca la sesión (la familia) y el access token de esa sesión deja de servir de inmediato (401 `SESSION_REVOKED`).

## Auth logout-all

```bash
curl --request POST "http://localhost:3000/api/v1/auth/logout-all" \
  --header "Authorization: Bearer <TOKEN>"
```

Cierra todas las sesiones de la identidad en todos sus dispositivos. Responde `204`; límite de 5 por minuto.

## Auth me

```bash
curl --request GET "http://localhost:3000/api/v1/auth/me" \
  --header "Authorization: Bearer <TOKEN>"
```

## Nota de sesion

- el frontend no deberia consultar `auth/me` cada minuto
- la expiracion real ya viene en `expiresAt`, por lo que basta con revalidar al enfocar la app, al refrescar manualmente o al reconstruir la sesion tras recargar la pagina
- cuando el access token esta por expirar (o ya expiro), el frontend usa `POST /auth/refresh` con el `refreshToken` guardado en vez de forzar un login completo

## Restaurants bootstrap

```bash
curl --request POST "http://localhost:3000/api/v1/restaurants/bootstrap" \
  --header "Authorization: Bearer <TOKEN>" \
  --header "Content-Type: application/json" \
  --data '{
    "restaurant": {
      "name": "Sazono Demo Providencia",
      "legalName": "Sazono Demo SpA",
      "defaultLanguage": "es",
      "timezone": "America/Santiago",
      "currency": "CLP"
    },
    "admin": {
      "email": "admin@sazonodemo.cl",
      "password": "Sazono1234!",
      "firstName": "Daniel",
      "lastName": "Perez"
    }
  }'
```

## Respuesta esperada del bootstrap

```json
{
  "restaurantId": "uuid",
  "restaurantName": "Sazono Demo Providencia",
  "firstAdmin": {
    "authUserId": "uuid",
    "staffUserId": "uuid",
    "email": "admin@sazonodemo.cl",
    "firstName": "Daniel",
    "lastName": "Perez"
  }
}
```

## Branches create

```bash
curl --request POST "http://localhost:3000/api/v1/branches" \
  --header "Authorization: Bearer <TOKEN_STAFF>" \
  --header "Content-Type: application/json" \
  --data '{
    "name": "Providencia",
    "address": "Av. Providencia 1234, Santiago",
    "settings": {
      "qrOrderingEnabled": true,
      "qrPaymentMode": "prepaid_order",
      "splitBillEnabled": true,
      "partialDeliveryEnabled": true
    }
  }'
```

## Respuesta esperada de branch create

```json
{
  "branchId": "uuid",
  "restaurantId": "uuid",
  "name": "Providencia",
  "address": "Av. Providencia 1234, Santiago",
  "assignedRole": "ADMIN",
  "settings": {
    "qrOrderingEnabled": true,
    "qrPaymentMode": "prepaid_order",
    "splitBillEnabled": true,
    "partialDeliveryEnabled": true
  }
}
```

## Staff list

```bash
curl --request GET "http://localhost:3000/api/v1/staff" \
  --header "Authorization: Bearer <TOKEN_STAFF_ADMIN>"
```

## Respuesta esperada de staff list

```json
[
  {
    "staffUserId": "uuid",
    "authUserId": "uuid",
    "restaurantId": "uuid",
    "email": "admin@sazonodemo.cl",
    "firstName": "Daniel",
    "lastName": "Perez",
    "status": "ACTIVE",
    "branchRoles": [
      {
        "branchId": "uuid",
        "branchName": "Providencia",
        "role": "ADMIN"
      }
    ]
  }
]
```

## Staff create

```bash
curl --request POST "http://localhost:3000/api/v1/staff" \
  --header "Authorization: Bearer <TOKEN_STAFF_ADMIN>" \
  --header "Content-Type: application/json" \
  --data '{
    "email": "ana@sazonodemo.cl",
    "password": "Temporal123!",
    "firstName": "Ana",
    "lastName": "Diaz",
    "branchRoles": [
      {
        "branchId": "<BRANCH_ID>",
        "role": "WAITER"
      }
    ]
  }'
```

## Respuesta esperada de staff create

```json
{
  "staffUserId": "uuid",
  "authUserId": "uuid",
  "restaurantId": "uuid",
  "email": "ana@sazonodemo.cl",
  "firstName": "Ana",
  "lastName": "Diaz",
  "status": "ACTIVE",
  "branchRoles": [
    {
      "branchId": "uuid",
      "branchName": "Providencia",
      "role": "WAITER"
    }
  ]
}
```

## Floor create table

```bash
curl --request POST "http://localhost:3000/api/v1/floor/tables" \
  --header "Authorization: Bearer <TOKEN_STAFF_ADMIN_OR_SUPERVISOR>" \
  --header "Content-Type: application/json" \
  --data '{
    "branchId": "<BRANCH_ID>",
    "code": "M01",
    "name": "Mesa terraza 1",
    "capacity": 4
  }'
```

## Respuesta esperada de floor create table

```json
{
  "tableId": "uuid",
  "branchId": "uuid",
  "code": "M01",
  "name": "Mesa terraza 1",
  "capacity": 4,
  "zoneId": null,
  "status": "AVAILABLE",
  "qrToken": "uuid",
  "currentSession": null
}
```

## Floor list tables

```bash
curl --request GET "http://localhost:3000/api/v1/floor/tables?branchId=<BRANCH_ID>" \
  --header "Authorization: Bearer <TOKEN_STAFF>"
```

## Respuesta esperada de floor list tables

```json
[
  {
    "tableId": "uuid",
    "branchId": "uuid",
    "code": "M01",
    "name": "Mesa terraza 1",
    "capacity": 4,
    "zoneId": null,
    "status": "OCCUPIED",
    "qrToken": "uuid",
    "currentSession": {
      "tableSessionId": "uuid",
      "status": "OPEN",
      "openedBySource": "WAITER",
      "openedAt": "2026-07-03T12:00:00.000Z",
      "guestCount": 4
    }
  }
]
```

## Floor open table session

```bash
curl --request POST "http://localhost:3000/api/v1/floor/table-sessions/open" \
  --header "Authorization: Bearer <TOKEN_STAFF>" \
  --header "Content-Type: application/json" \
  --data '{
    "tableId": "<TABLE_ID>",
    "openedBySource": "WAITER",
    "guestCount": 4
  }'
```

## Respuesta esperada de floor open table session

```json
{
  "tableSessionId": "uuid",
  "tableId": "uuid",
  "branchId": "uuid",
  "status": "OPEN",
  "openedBySource": "WAITER",
  "openedAt": "2026-07-03T12:00:00.000Z",
  "closeReason": null,
  "closedAt": null,
  "guestCount": 4
}
```

## Floor get current table session

```bash
curl --request GET "http://localhost:3000/api/v1/floor/tables/<TABLE_ID>/current-session" \
  --header "Authorization: Bearer <TOKEN_STAFF>"
```

## Respuesta esperada de floor get current table session

```json
{
  "tableSessionId": "uuid",
  "tableId": "uuid",
  "branchId": "uuid",
  "status": "OPEN",
  "openedBySource": "WAITER",
  "openedAt": "2026-07-03T12:00:00.000Z",
  "closeReason": null,
  "closedAt": null,
  "guestCount": 4
}
```

## Billing get current bill

```bash
curl --request GET "http://localhost:3000/api/v1/billing/table-sessions/<TABLE_SESSION_ID>/current-bill" \
  --header "Authorization: Bearer <TOKEN_STAFF>"
```

## Respuesta esperada de billing get current bill

```json
{
  "billId": "uuid",
  "tableSessionId": "uuid",
  "branchId": "uuid",
  "status": "OPEN",
  "subtotalAmount": "0",
  "taxAmount": "0",
  "tipAmount": "0",
  "totalAmount": "0",
  "remainingAmount": "0",
  "openedAt": "2026-07-03T12:00:00.000Z",
  "closedAt": null,
  "closeReason": null
}
```

## Floor close table session

```bash
curl --request POST "http://localhost:3000/api/v1/floor/table-sessions/<TABLE_SESSION_ID>/close" \
  --header "Authorization: Bearer <TOKEN_STAFF>" \
  --header "Content-Type: application/json" \
  --data '{
    "closeReason": "Cuenta cerrada manualmente por caja."
  }'
```

## Respuesta esperada de floor close table session

```json
{
  "tableSessionId": "uuid",
  "tableId": "uuid",
  "branchId": "uuid",
  "status": "CLOSED",
  "openedBySource": "WAITER",
  "openedAt": "2026-07-03T12:00:00.000Z",
  "closeReason": "Cuenta cerrada manualmente por caja.",
  "closedAt": "2026-07-03T13:00:00.000Z",
  "guestCount": 4
}
```

## Menus create preparation station

```bash
curl --request POST "http://localhost:3000/api/v1/menus/preparation-stations" \
  --header "Authorization: Bearer <TOKEN_STAFF_ADMIN>" \
  --header "Content-Type: application/json" \
  --data '{
    "branchId": "<BRANCH_ID>",
    "name": "Barra principal",
    "stationType": "BAR"
  }'
```

## Menus list preparation stations

```bash
curl --request GET "http://localhost:3000/api/v1/menus/preparation-stations?branchId=<BRANCH_ID>" \
  --header "Authorization: Bearer <TOKEN_STAFF_ADMIN>"
```

## Menus create draft menu

```bash
curl --request POST "http://localhost:3000/api/v1/menus" \
  --header "Authorization: Bearer <TOKEN_STAFF_ADMIN>" \
  --header "Content-Type: application/json" \
  --data '{
    "branchId": "<BRANCH_ID>",
    "name": "Carta invierno 2026",
    "defaultLanguage": "es"
  }'
```

## Respuesta esperada de menus create draft menu

```json
{
  "menuId": "uuid",
  "branchId": "uuid",
  "name": "Carta invierno 2026",
  "status": "DRAFT",
  "version": 1,
  "defaultLanguage": "es",
  "publishedAt": null,
  "isDefaultMenu": false,
  "categoryCount": 0,
  "itemCount": 0
}
```

## Menus create category

```bash
curl --request POST "http://localhost:3000/api/v1/menus/<MENU_ID>/categories" \
  --header "Authorization: Bearer <TOKEN_STAFF_ADMIN>" \
  --header "Content-Type: application/json" \
  --data '{
    "name": "Cocteles",
    "sortOrder": 0
  }'
```

## Menus create item

```bash
curl --request POST "http://localhost:3000/api/v1/menus/categories/<MENU_CATEGORY_ID>/items" \
  --header "Authorization: Bearer <TOKEN_STAFF_ADMIN>" \
  --header "Content-Type: application/json" \
  --data '{
    "name": "Pisco Sour",
    "description": "Pisco, limon y goma.",
    "price": "5900",
    "itemType": "DRINK",
    "preparationStationId": "<PREPARATION_STATION_ID>",
    "isAvailable": true
  }'
```

## Menus get detail

```bash
curl --request GET "http://localhost:3000/api/v1/menus/<MENU_ID>" \
  --header "Authorization: Bearer <TOKEN_STAFF_ADMIN>"
```

## Menus publish menu

```bash
curl --request POST "http://localhost:3000/api/v1/menus/<MENU_ID>/publish" \
  --header "Authorization: Bearer <TOKEN_STAFF_ADMIN>"
```

## QR get published menu (publico)

```bash
curl --request GET "http://localhost:3000/api/v1/qr/tables/<QR_TOKEN>/menu"
```

## QR create prepaid order (publico)

```bash
curl --request POST "http://localhost:3000/api/v1/qr/tables/<QR_TOKEN>/orders" \
  --header "Content-Type: application/json" \
  --data '{
    "items": [
      {
        "menuItemId": "<MENU_ITEM_ID>",
        "quantity": 2,
        "notes": "Sin hielo."
      }
    ],
    "notes": "Pedido desde la mesa."
  }'
```

## Respuesta esperada de QR create prepaid order

```json
{
  "orderId": "uuid",
  "tableSessionId": "uuid",
  "billId": "uuid",
  "branchId": "uuid",
  "source": "QR",
  "paymentPolicy": "PREPAID",
  "status": "AWAITING_PAYMENT",
  "notes": "Pedido desde la mesa.",
  "submittedAt": "2026-07-07T12:00:00.000Z",
  "createdAt": "2026-07-07T12:00:00.000Z",
  "orderTotalAmount": "11800",
  "items": [
    {
      "orderItemId": "uuid",
      "menuItemId": "uuid",
      "name": "Pisco Sour",
      "unitPrice": "5900",
      "quantity": 2,
      "totalPrice": "11800",
      "status": "PENDING",
      "notes": "Sin hielo.",
      "preparationStation": {
        "preparationStationId": "uuid",
        "name": "Barra principal",
        "stationType": "BAR",
        "status": "ACTIVE"
      }
    }
  ],
  "stationTickets": []
}
```

## QR list session orders (publico)

```bash
curl --request GET "http://localhost:3000/api/v1/qr/tables/<QR_TOKEN>/orders"
```

## Orders create waiter order

```bash
curl --request POST "http://localhost:3000/api/v1/orders" \
  --header "Authorization: Bearer <TOKEN_STAFF>" \
  --header "Content-Type: application/json" \
  --data '{
    "tableSessionId": "<TABLE_SESSION_ID>",
    "items": [
      {
        "menuItemId": "<MENU_ITEM_ID>",
        "quantity": 1,
        "notes": "Sin cebolla."
      }
    ],
    "notes": "Ronda dos."
  }'
```

## Respuesta esperada de orders create waiter order

```json
{
  "orderId": "uuid",
  "tableSessionId": "uuid",
  "billId": "uuid",
  "branchId": "uuid",
  "source": "WAITER",
  "paymentPolicy": "POSTPAID",
  "status": "ROUTED",
  "notes": "Ronda dos.",
  "submittedAt": "2026-07-07T12:00:00.000Z",
  "createdAt": "2026-07-07T12:00:00.000Z",
  "orderTotalAmount": "11900",
  "items": [
    {
      "orderItemId": "uuid",
      "menuItemId": "uuid",
      "name": "Lomo saltado",
      "unitPrice": "11900",
      "quantity": 1,
      "totalPrice": "11900",
      "status": "PENDING",
      "notes": "Sin cebolla.",
      "preparationStation": {
        "preparationStationId": "uuid",
        "name": "Cocina caliente",
        "stationType": "KITCHEN",
        "status": "ACTIVE"
      }
    }
  ],
  "stationTickets": [
    {
      "stationTicketId": "uuid",
      "preparationStationId": "uuid",
      "stationName": "Cocina caliente",
      "stationType": "KITCHEN",
      "status": "PENDING",
      "sentAt": "2026-07-07T12:00:00.000Z"
    }
  ]
}
```

## Orders list by table session

```bash
curl --request GET "http://localhost:3000/api/v1/orders?tableSessionId=<TABLE_SESSION_ID>" \
  --header "Authorization: Bearer <TOKEN_STAFF>"
```

## Orders get detail

```bash
curl --request GET "http://localhost:3000/api/v1/orders/<ORDER_ID>" \
  --header "Authorization: Bearer <TOKEN_STAFF>"
```

## QR pay prepaid order (publico)

```bash
curl --request POST "http://localhost:3000/api/v1/qr/tables/<QR_TOKEN>/orders/<ORDER_ID>/pay" \
  --header "Content-Type: application/json" \
  --data '{
    "tipAmount": "1000"
  }'
```

## Respuesta esperada de QR pay prepaid order

```json
{
  "paymentId": "uuid",
  "billId": "uuid",
  "amount": "12800",
  "currency": "CLP",
  "provider": "MANUAL",
  "providerReference": "manual-uuid",
  "status": "PAID",
  "paidAt": "2026-07-07T12:00:00.000Z",
  "bill": {
    "billId": "uuid",
    "status": "PAID",
    "subtotalAmount": "11800",
    "tipAmount": "1000",
    "totalAmount": "12800",
    "remainingAmount": "0"
  },
  "order": {
    "orderId": "uuid",
    "status": "ROUTED"
  }
}
```

## QR pay open bill (publico)

```bash
curl --request POST "http://localhost:3000/api/v1/qr/tables/<QR_TOKEN>/bill/payments" \
  --header "Content-Type: application/json" \
  --data '{
    "amount": "10000",
    "tipAmount": "1000"
  }'
```

## Payments pay bill (staff)

```bash
curl --request POST "http://localhost:3000/api/v1/payments/bills/<BILL_ID>" \
  --header "Authorization: Bearer <TOKEN_STAFF_CASHIER>" \
  --header "Content-Type: application/json" \
  --data '{
    "amount": "13600"
  }'
```

## Payments list bill payments (staff)

```bash
curl --request GET "http://localhost:3000/api/v1/payments/bills/<BILL_ID>" \
  --header "Authorization: Bearer <TOKEN_STAFF>"
```

## Payments create bill split (staff)

```bash
curl --request POST "http://localhost:3000/api/v1/payments/bills/<BILL_ID>/splits" \
  --header "Authorization: Bearer <TOKEN_STAFF>" \
  --header "Content-Type: application/json" \
  --data '{
    "participants": [
      { "displayName": "Ana", "amount": "11800" },
      { "displayName": "Luis", "amount": "11800" }
    ]
  }'
```

## QR pay split participant (publico)

```bash
curl --request POST "http://localhost:3000/api/v1/qr/split-participants/<PARTICIPANT_TOKEN>/pay" \
  --header "Content-Type: application/json" \
  --data '{
    "tipAmount": "500"
  }'
```

## Orders deliver

```bash
curl --request POST "http://localhost:3000/api/v1/orders/<ORDER_ID>/deliver" \
  --header "Authorization: Bearer <TOKEN_STAFF>"
```

## Orders cancel

```bash
curl --request POST "http://localhost:3000/api/v1/orders/<ORDER_ID>/cancel" \
  --header "Authorization: Bearer <TOKEN_STAFF>" \
  --header "Content-Type: application/json" \
  --data '{
    "reason": "Cliente cambio de opinion."
  }'
```

## Floor abandon table session

```bash
curl --request POST "http://localhost:3000/api/v1/floor/table-sessions/<TABLE_SESSION_ID>/abandon" \
  --header "Authorization: Bearer <TOKEN_STAFF_CASHIER>" \
  --header "Content-Type: application/json" \
  --data '{
    "closeReason": "Clientes se retiraron sin pagar."
  }'
```

## Floor counter sessions (mesa virtual)

Roles: `ADMIN`, `SUPERVISOR`, `WAITER`, `CASHIER` (no `KITCHEN`). Detalle en doc 26.

```bash
curl --request POST "http://localhost:3000/api/v1/floor/counter-sessions"   --header "Authorization: Bearer <TOKEN_STAFF_WAITER>"   --header "Content-Type: application/json"   --data '{ "branchId": "<BRANCH_ID>", "customerLabel": "Ana" }'
```

Respuesta (`CounterSessionResponseDto`):

```json
{
  "tableSessionId": "<TABLE_SESSION_ID>",
  "tableId": "<VIRTUAL_TABLE_ID>",
  "branchId": "<BRANCH_ID>",
  "billId": "<BILL_ID>",
  "ticketNumber": 12,
  "customerLabel": "Ana",
  "status": "OPEN",
  "openedByStaffUserId": "<STAFF_ID>",
  "assignedStaffUserId": null,
  "openedAt": "2026-07-03T12:00:00.000Z"
}
```

```bash
curl --request GET "http://localhost:3000/api/v1/floor/counter-sessions?branchId=<BRANCH_ID>&mine=true"   --header "Authorization: Bearer <TOKEN_STAFF_WAITER>"
```

Cada item: `{ tableSessionId, billId, activeTerminalChargeId, ticketNumber, customerLabel, status, openedByStaffUserId, openedAt, bill: { status, discount, total, paid, remaining }, orders: [{ orderId, status }], readiness, readyAt? }` (`readyAt` solo con `readiness = READY`; `activeTerminalChargeId` es `null` si la cuenta no tiene un cobro con terminal en curso, ver doc 26 y doc 49).

```bash
curl --request PATCH "http://localhost:3000/api/v1/floor/counter-sessions/<TABLE_SESSION_ID>"   --header "Authorization: Bearer <TOKEN_STAFF_WAITER>"   --header "Content-Type: application/json"   --data '{ "customerLabel": "Ana M." }'
```

En sesiones de mesa virtual un `WAITER` tambien puede cobrar (`POST /payments/bills/<BILL_ID>`), cerrar y abandonar. El cierre responde `409` si queda alguna orden no cancelada sin entregar y `400` si hay saldo pendiente. `open-bills` y los tickets de cocina suman `isCounter`, `ticketNumber`, `customerLabel` (con `tableCode = "MOSTRADOR"`).

## Kitchen list station tickets

```bash
curl --request GET "http://localhost:3000/api/v1/kitchen/station-tickets?branchId=<BRANCH_ID>&preparationStationId=<PREPARATION_STATION_ID>&status=PENDING" \
  --header "Authorization: Bearer <TOKEN_STAFF_KITCHEN>"
```

## Kitchen update station ticket status

```bash
curl --request POST "http://localhost:3000/api/v1/kitchen/station-tickets/<STATION_TICKET_ID>/status" \
  --header "Authorization: Bearer <TOKEN_STAFF_KITCHEN>" \
  --header "Content-Type: application/json" \
  --data '{
    "status": "IN_PROGRESS"
  }'
```

## Respuesta esperada de kitchen update station ticket status

```json
{
  "stationTicketId": "uuid",
  "orderId": "uuid",
  "branchId": "uuid",
  "preparationStationId": "uuid",
  "stationName": "Cocina caliente",
  "stationType": "KITCHEN",
  "status": "IN_PROGRESS",
  "orderSource": "WAITER",
  "tableCode": "M01",
  "orderNotes": "Ronda dos.",
  "sentAt": "2026-07-07T12:00:00.000Z",
  "startedAt": "2026-07-07T12:05:00.000Z",
  "completedAt": null,
  "items": [
    {
      "stationTicketItemId": "uuid",
      "orderItemId": "uuid",
      "name": "Lomo saltado",
      "quantity": 1,
      "status": "IN_PREPARATION",
      "notes": "Sin cebolla."
    }
  ]
}
```

## Respuesta esperada de menus publish menu

```json
{
  "menuId": "uuid",
  "branchId": "uuid",
  "name": "Carta invierno 2026",
  "status": "PUBLISHED",
  "version": 1,
  "defaultLanguage": "es",
  "publishedAt": "2026-07-07T12:00:00.000Z",
  "isDefaultMenu": true,
  "categories": [
    {
      "menuCategoryId": "uuid",
      "name": "Cocteles",
      "sortOrder": 0,
      "status": "ACTIVE",
      "items": [
        {
          "menuItemId": "uuid",
          "name": "Pisco Sour",
          "description": "Pisco, limon y goma.",
          "price": "5900",
          "sku": null,
          "itemType": "DRINK",
          "isAvailable": true,
          "preparationStation": {
            "preparationStationId": "uuid",
            "name": "Barra principal",
            "stationType": "BAR",
            "status": "ACTIVE"
          }
        }
      ]
    }
  ]
}
```

## Ejemplos de la ronda 2 y posteriores

Estos ejemplos usan variables de shell en lugar de valores reales: define `TOKEN` (access token del perfil que llama; `PLATFORM_TOKEN` para plataforma), `BRANCH_ID` y los ids que cada ejemplo nombra. La base es `http://localhost:3000/api/v1`. Los ids dentro de un cuerpo JSON van con la forma `'"$ID"'` para que el shell los reemplace.

### Orden con `Idempotency-Key` (doc 11)

`IDEMPOTENCY_KEY` es una cadena de 8 a 100 caracteres `[A-Za-z0-9._:-]` que el cliente genera una vez por intento de crear la orden y repite en los reintentos.

```bash
curl --request POST "http://localhost:3000/api/v1/orders" \
  --header "Authorization: Bearer $TOKEN" \
  --header "Content-Type: application/json" \
  --header "Idempotency-Key: $IDEMPOTENCY_KEY" \
  --data '{
    "tableSessionId": "'"$TABLE_SESSION_ID"'",
    "items": [{ "menuItemId": "'"$MENU_ITEM_ID"'", "quantity": 1 }]
  }'
```

```bash
curl --request POST "http://localhost:3000/api/v1/qr/tables/$QR_TOKEN/orders" \
  --header "Content-Type: application/json" \
  --header "Idempotency-Key: $IDEMPOTENCY_KEY" \
  --data '{
    "items": [{ "menuItemId": "'"$MENU_ITEM_ID"'", "quantity": 2 }]
  }'
```

Repetir el mismo pedido con la misma clave devuelve la orden ya creada. La misma clave con otro pedido responde `409 IDEMPOTENCY_KEY_REUSED` y una clave que no cumple el formato, `400 ORDER_IDEMPOTENCY_KEY_INVALID`.

### Etiquetas dietarias (doc 10)

```bash
curl --request POST "http://localhost:3000/api/v1/menus/categories/$MENU_CATEGORY_ID/items" \
  --header "Authorization: Bearer $TOKEN" \
  --header "Content-Type: application/json" \
  --data '{
    "name": "Ceviche de reineta",
    "price": "9800",
    "itemType": "FOOD",
    "preparationStationId": "'"$PREPARATION_STATION_ID"'",
    "dietaryTags": ["SEAFOOD", "SPICY"]
  }'
```

```bash
curl --request PATCH "http://localhost:3000/api/v1/menus/items/$MENU_ITEM_ID" \
  --header "Authorization: Bearer $TOKEN" \
  --header "Content-Type: application/json" \
  --data '{ "dietaryTags": [] }'
```

Valores permitidos: `GLUTEN`, `LACTOSE`, `NUTS`, `EGG`, `SEAFOOD`, `VEGETARIAN`, `VEGAN`, `SPICY`. Un arreglo vacío borra las etiquetas; sin el campo no cambian. La respuesta trae `dietaryTags` siempre.

### Eliminar cartas, categorías, ítems, grupos y opciones (doc 10 y doc 29)

Todas responden 204 y exigen `ADMIN`.

```bash
curl --request DELETE "http://localhost:3000/api/v1/menus/$MENU_ID" \
  --header "Authorization: Bearer $TOKEN"
```

```bash
curl --request DELETE "http://localhost:3000/api/v1/menus/categories/$MENU_CATEGORY_ID?cascade=true" \
  --header "Authorization: Bearer $TOKEN"
```

```bash
curl --request DELETE "http://localhost:3000/api/v1/menus/items/$MENU_ITEM_ID" \
  --header "Authorization: Bearer $TOKEN"
```

```bash
curl --request DELETE "http://localhost:3000/api/v1/menus/modifier-groups/$MODIFIER_GROUP_ID?detach=true" \
  --header "Authorization: Bearer $TOKEN"
```

```bash
curl --request DELETE "http://localhost:3000/api/v1/menus/modifier-options/$MODIFIER_OPTION_ID" \
  --header "Authorization: Bearer $TOKEN"
```

Sin `cascade=true`, una categoría con productos responde `409 CATEGORY_HAS_ITEMS`. Un grupo de modificadores asociado a productos responde `409 MODIFIER_GROUP_IN_USE` salvo `detach=true`, que lo quita de las cartas no publicadas; si lo usa la carta publicada responde 409 aunque venga `detach`.

### Panel de atención (doc 14)

```bash
curl --request GET "http://localhost:3000/api/v1/analytics/branches/$BRANCH_ID/attention" \
  --header "Authorization: Bearer $TOKEN"
```

```json
{
  "items": [
    { "kind": "PRINTERS_OFFLINE", "count": 2, "samples": ["Barra", "Cocina"] },
    { "kind": "STALE_TABLES", "count": 1, "samples": ["Mesa 4"] }
  ]
}
```

Solo `ADMIN` y `SUPERVISOR`. Los tipos sin casos no aparecen y todo en orden responde `{ "items": [] }`.

### Reemitir un estado de cuenta anulado (doc 14)

```bash
curl --request PATCH "http://localhost:3000/api/v1/platform/statements/$RESTAURANT_ID/$PERIOD" \
  --header "Authorization: Bearer $PLATFORM_TOKEN" \
  --header "Content-Type: application/json" \
  --data '{ "status": "VOID", "notes": "Cifras por corregir" }'
```

```bash
curl --request POST "http://localhost:3000/api/v1/platform/statements/$RESTAURANT_ID/$PERIOD/reissue" \
  --header "Authorization: Bearer $PLATFORM_TOKEN"
```

`PERIOD` es `YYYY-MM`. La reemisión exige un mes ya terminado y un estado de cuenta `VOID`: lo recalcula con los datos actuales y lo deja `ISSUED`.

### Lista de mostrador con cobro de terminal en curso (doc 26 y doc 49)

```bash
curl --request GET "http://localhost:3000/api/v1/floor/counter-sessions?branchId=$BRANCH_ID" \
  --header "Authorization: Bearer $TOKEN"
```

```json
[
  {
    "tableSessionId": "uuid",
    "billId": "uuid",
    "activeTerminalChargeId": "uuid",
    "ticketNumber": 12,
    "customerLabel": "Ana",
    "status": "OPEN",
    "openedByStaffUserId": "uuid",
    "openedAt": "2026-12-01T15:00:00.000Z",
    "bill": { "status": "OPEN", "discount": "500", "total": "4500", "paid": "0", "remaining": "4500" },
    "orders": [{ "orderId": "uuid", "status": "READY" }],
    "readiness": "READY",
    "readyAt": "2026-12-01T15:08:00.000Z"
  }
]
```

### Documentos tributarios con `billLabel` (doc 45)

```bash
curl --request GET "http://localhost:3000/api/v1/branches/$BRANCH_ID/tax-documents?limit=25" \
  --header "Authorization: Bearer $TOKEN"
```

```json
[
  {
    "id": "uuid",
    "type": "BOLETA_AFECTA",
    "status": "ISSUED",
    "billId": "uuid",
    "billLabel": "Ticket #12",
    "branchId": "uuid",
    "refundId": null,
    "referenceDocumentId": null,
    "referenceCode": null,
    "folio": 1234,
    "issuedAt": "2026-12-01T15:10:00.000Z",
    "netAmount": "3782",
    "vatAmount": "718",
    "tipAmount": "0",
    "totalAmount": "4500",
    "provider": "OPENFACTURA",
    "providerStatus": "Aceptado",
    "attempts": 1,
    "nextAttemptAt": null,
    "lastAttemptAt": "2026-12-01T15:10:00.000Z",
    "lastError": null,
    "needsManualRetry": false,
    "canRetry": false,
    "hasPdf": true,
    "pdfUrl": "/v1/tax-documents/uuid/pdf",
    "reason": null,
    "createdAt": "2026-12-01T15:09:58.000Z"
  }
]
```

```bash
curl --request POST "http://localhost:3000/api/v1/branches/$BRANCH_ID/tax-documents/retry-all" \
  --header "Authorization: Bearer $TOKEN"
```

`billLabel` es `Ticket #N` en una cuenta de mostrador (`Mesa virtual` si la sesión no tiene número de ticket), el nombre de la mesa en el salón y `null` si la cuenta no tiene sesión de mesa. El listado lo ven `ADMIN`, `SUPERVISOR` y `CASHIER`; `retry-all` exige `ADMIN` y responde `{ "requeued": 3, "needsReissue": 1 }`.

### Tope diario del cajero en el estado de reembolso (doc 32)

```bash
curl --request GET "http://localhost:3000/api/v1/branches/$BRANCH_ID/payments/$PAYMENT_ID/refunds" \
  --header "Authorization: Bearer $TOKEN"
```

Fragmento de la respuesta de un cajero con tope configurado:

```json
{
  "settings": { "cashierRefundLimit": "50000", "refundTipDefault": false },
  "dailyLimit": { "limit": "50000", "used": "12000", "remaining": "38000" }
}
```

`dailyLimit` es `null` para un `ADMIN` y para un `SUPERVISOR` sin rol `CASHIER` (no puede reembolsar). Si la sucursal no configuró `cashierRefundLimit`, un cajero recibe `dailyLimit` con `limit: "0"` (vacío equivale a 0: todo reembolso exige el PIN de un administrador).

### Contexto del participante de un split (doc 13)

```bash
curl --request GET "http://localhost:3000/api/v1/qr/split-participants/$PARTICIPANT_TOKEN"
```

```json
{
  "participantId": "uuid",
  "displayName": "Ana",
  "allocatedAmount": "11800",
  "paidAmount": "0",
  "status": "PENDING",
  "currency": "CLP",
  "billStatus": "OPEN",
  "restaurantName": "Bistro Sazono",
  "branchName": "Providencia",
  "tableLabel": "M01",
  "billTotal": "35400",
  "groupPaidAmount": "0",
  "payableAmount": "11800",
  "outOfSync": false,
  "options": [
    { "provider": "TRANSBANK", "checkoutMode": "redirect", "environment": "sandbox", "isPreferred": true }
  ]
}
```

### Perfil staff con `restaurantSlug` e `isRestaurantOwner` (doc 05)

```bash
curl --request POST "http://localhost:3000/api/v1/auth/login" \
  --header "Content-Type: application/json" \
  --data '{
    "email": "admin@sazonodemo.cl",
    "password": "'"$PASSWORD"'",
    "profileType": "staff",
    "restaurantSlug": "sazono-demo-providencia"
  }'
```

Fragmento de `user` en la respuesta (la misma forma en `GET /auth/me`):

```json
{
  "profileType": "staff",
  "restaurantId": "uuid",
  "restaurantSlug": "sazono-demo-providencia",
  "hasPin": true,
  "isRestaurantOwner": true,
  "branchRoles": [
    { "branchId": "uuid", "branchName": "Providencia", "role": "ADMIN", "branchStatus": "ACTIVE" }
  ]
}
```

### Leads (doc 16)

```bash
curl --request POST "http://localhost:3000/api/v1/leads" \
  --header "Content-Type: application/json" \
  --data '{
    "name": "Ana Diaz",
    "email": "ana@mirestaurante.cl",
    "phone": "+56912345678",
    "businessName": "Mi Restaurante",
    "intent": "DEMO_REQUEST",
    "message": "Nos interesa probar Sazono en 2 sucursales."
  }'
```

```bash
curl --request GET "http://localhost:3000/api/v1/leads?status=NEW&q=ana&limit=20&offset=0" \
  --header "Authorization: Bearer $PLATFORM_TOKEN"
```

```bash
curl --request GET "http://localhost:3000/api/v1/leads/summary" \
  --header "Authorization: Bearer $PLATFORM_TOKEN"
```

```bash
curl --request PATCH "http://localhost:3000/api/v1/leads/$LEAD_ID" \
  --header "Authorization: Bearer $PLATFORM_TOKEN" \
  --header "Content-Type: application/json" \
  --data '{ "status": "CONTACTED" }'
```

Con `status`, `q`, `limit` u `offset` el listado responde `{ "items": [], "total": 0, "limit": 20, "offset": 0 }`; sin parámetros, un arreglo de hasta 200. El resumen responde `{ "NEW": 4, "CONTACTED": 2, "CLOSED": 1, "total": 7 }`.

### Gestión de mesas (doc 08)

```bash
curl --request PATCH "http://localhost:3000/api/v1/floor/tables/$TABLE_ID" \
  --header "Authorization: Bearer $TOKEN" \
  --header "Content-Type: application/json" \
  --data '{ "name": "Mesa terraza 2", "capacity": 6 }'
```

```bash
curl --request PATCH "http://localhost:3000/api/v1/floor/tables/$TABLE_ID" \
  --header "Authorization: Bearer $TOKEN" \
  --header "Content-Type: application/json" \
  --data '{ "status": "DISABLED" }'
```

```bash
curl --request POST "http://localhost:3000/api/v1/floor/tables/$TABLE_ID/rotate-qr" \
  --header "Authorization: Bearer $TOKEN"
```

```bash
curl --request DELETE "http://localhost:3000/api/v1/floor/tables/$TABLE_ID" \
  --header "Authorization: Bearer $TOKEN"
```

`PATCH` lo puede hacer `ADMIN` o `SUPERVISOR`; rotar el QR y eliminar, solo `ADMIN`. Una mesa con historial responde `409 TABLE_HAS_HISTORY` al eliminarla.

### Avisos del comensal (doc 08)

```bash
curl --request POST "http://localhost:3000/api/v1/qr/tables/$QR_TOKEN/assistance" \
  --header "Content-Type: application/json" \
  --data '{ "type": "WAITER" }'
```

```json
{ "type": "WAITER", "requestedAt": "2026-12-01T15:00:00.000Z", "alreadyRequested": false }
```

`type` es `WAITER` (llamar al mesero) o `BILL` (pedir la cuenta). Repetir el mismo aviso dentro de 30 segundos responde `alreadyRequested: true` y no vuelve a notificar al staff. El aviso queda en memoria 20 minutos (doc 08).

```bash
curl --request GET "http://localhost:3000/api/v1/floor/tables?branchId=$BRANCH_ID" \
  --header "Authorization: Bearer $TOKEN"
```

Cada mesa trae `assistanceRequests`, por ejemplo `[{ "type": "WAITER", "requestedAt": "2026-12-01T15:00:00.000Z" }]`.

```bash
curl --request POST "http://localhost:3000/api/v1/floor/tables/$TABLE_ID/assistance/acknowledge" \
  --header "Authorization: Bearer $TOKEN" \
  --header "Content-Type: application/json" \
  --data '{ "type": "WAITER" }'
```

Lo pueden hacer `ADMIN`, `SUPERVISOR`, `WAITER` y `CASHIER`. Responde los avisos que siguen pendientes; sin `type` limpia ambos (`WAITER` y `BILL`).

### Registro de actividad de la sucursal (doc 07)

```bash
curl --request GET "http://localhost:3000/api/v1/branches/$BRANCH_ID/audit-logs?action=ORDER_CANCELLED&limit=20" \
  --header "Authorization: Bearer $TOKEN"
```

```bash
curl --request GET "http://localhost:3000/api/v1/branches/$BRANCH_ID/audit-logs?action=ORDER_CANCELLED&limit=20&cursor=$NEXT_CURSOR" \
  --header "Authorization: Bearer $TOKEN"
```

Solo `ADMIN`. `NEXT_CURSOR` es el `nextCursor` de la página anterior; cuando vale `null` no hay más páginas.

### Salud de cobros (doc 12)

```bash
curl --request GET "http://localhost:3000/api/v1/payments/integrity?days=30" \
  --header "Authorization: Bearer $TOKEN"
```

```json
{
  "checkedAt": "2026-12-01T15:00:00.000Z",
  "windowDays": 30,
  "ok": true,
  "findings": [
    { "code": "BILL_REMAINING_MISMATCH", "count": 0, "sampleIds": [] },
    { "code": "PAYMENT_REFUND_EXCEEDS_AMOUNT", "count": 0, "sampleIds": [] },
    { "code": "APPROVED_TERMINAL_CHARGE_WITHOUT_PAYMENT", "count": 0, "sampleIds": [] },
    { "code": "STALE_PENDING_MANUAL_ATTEMPT", "count": 0, "sampleIds": [] }
  ]
}
```
