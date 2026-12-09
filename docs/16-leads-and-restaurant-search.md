# Leads y Búsqueda Pública de Restaurantes

## Objetivo

Este slice sostiene la landing de marketing (ver doc frontend 12): un formulario de contacto/demo real con backend, y un buscador publico para que un cliente existente encuentre la URL de login de su restaurante sin tener que recordarla.

## Módulo `leads`

Tabla nueva `leads` (Prisma model `Lead`), sin relacion con `restaurants` — es intencional: un lead es una persona interesada, no necesariamente alguien con un restaurante ya creado en Sazono.

Campos: `name`, `email`, `phone?`, `businessName?`, `intent` (`DEMO_REQUEST` | `GENERAL_INQUIRY`), `message?`, `status` (`NEW` | `CONTACTED` | `CLOSED`; se actualiza a mano con `PATCH`, ver "Estados y seguimiento").

Endpoints:

| Método y ruta | Quién | Descripción |
| --- | --- | --- |
| `POST /api/v1/leads` | público | Registra un lead desde la landing |
| `GET /api/v1/leads` | `platform_admin` | Lista los leads, más recientes primero |
| `GET /api/v1/leads/summary` | `platform_admin` | Conteo de leads por estado |
| `PATCH /api/v1/leads/:leadId` | `platform_admin` | Cambia el estado de seguimiento |

Los tres endpoints de gestión exigen JWT de `platform_admin` (`ProfileTypeGuard`); sin esa identidad responden 401 o 403. Sin el listado el formulario "real" no serviría de nada: la data quedaría muerta en la base.

### `POST /api/v1/leads`

Sin autenticación. Limitado a 3 requests/minuto (`@Throttle`, más estricto que el default global de 100/60s) para frenar spam de un formulario expuesto sin captcha.

Body (`CreateLeadDto`): `name` (obligatorio, hasta 120), `email` (válido, hasta 254; se guarda en minúsculas), `intent` (`DEMO_REQUEST` | `GENERAL_INQUIRY`) y, opcionales, `phone` (`+` opcional al inicio y de 6 a 30 caracteres entre dígitos, espacios, paréntesis y guion), `businessName` (hasta 160), `message` (hasta 2000) y `website`. Los textos se recortan. El lead queda con `status` `NEW`. Responde `LeadResponseDto`: `leadId`, `name`, `email`, `phone`, `businessName`, `intent`, `message`, `status`, `createdAt`.

Antispam, sin que el cliente lo note (la respuesta es la misma):

- `website` es un campo trampa: el formulario lo deja oculto y vacío. Si llega con texto, el lead se descarta en silencio (no se guarda; el `leadId` devuelto es un UUID al azar).
- Un lead con el mismo `email` e `intent` que otro creado en las últimas 24 horas no crea una fila nueva: responde con el `leadId` del existente y los datos recién enviados (`status` `NEW`).
- Dos envíos idénticos en menos de 60 segundos comparten la misma llamada (caché en memoria del proceso).

### Aviso por correo

Con el correo transaccional configurado (`MAIL_API_KEY`, `MAIL_FROM`, `UI_PUBLIC_URL`; doc `r5-d09-correo-transaccional`), cada lead nuevo dispara en segundo plano un aviso a `LEAD_NOTIFY_EMAILS` (o, si falta, a los `platform_admin` activos) con los datos del contacto y `reply_to` igual al correo del lead. No lo disparan el honeypot, la coalescencia de 60 s ni el duplicado de 24 horas, y un fallo del correo nunca hace fallar el alta. Hay un tope de 10 avisos por hora y 30 por 24 horas por destinatario. El límite de 3 por minuto de `POST /leads` cuenta solo por IP: una cabecera `Authorization: Device ...` rotativa ya no lo evade.

### Estados y seguimiento

`status`: `NEW` (recién llegado) → `CONTACTED` (ya se le escribió) → `CLOSED` (cerrado). Es un seguimiento manual del equipo de plataforma: no hay flujo automático y el cambio acepta cualquier valor desde cualquier estado (se puede volver de `CLOSED` a `NEW`). No deja registro de auditoría.

`PATCH /api/v1/leads/:leadId` recibe `{ "status": "NEW" | "CONTACTED" | "CLOSED" }` y responde el lead actualizado (`LeadResponseDto`). Un valor de estado desconocido o un `leadId` que no es UUID responde 400; un lead inexistente, 404 con `code: LEAD_NOT_FOUND`.

`GET /api/v1/leads/summary` responde `{ NEW, CONTACTED, CLOSED, total }` (enteros; un estado sin leads vale 0), para mostrar los contadores sin traer la lista.

### `GET /api/v1/leads`: filtros y paginación

Ordena por `createdAt` descendente (y `id` ascendente para desempatar). Tiene dos modos:

- Sin parámetros: devuelve un arreglo con hasta 200 leads (el contrato original, se mantiene por compatibilidad).
- Con al menos uno de `q`, `status`, `limit` u `offset`: devuelve `{ items, total, limit, offset }`, donde `total` es el conteo con el filtro aplicado (no la cantidad de `items`).

Parámetros (`ListLeadsQueryDto`):

| Parámetro | Descripción |
| --- | --- |
| `q` | Hasta 80 caracteres, sin distinguir mayúsculas. Busca el texto dentro de `name`, `email`, `businessName` o `phone` (el teléfono se compara tal como se guardó, sin normalizar dígitos) |
| `status` | `NEW`, `CONTACTED` o `CLOSED` |
| `limit` | 1 a 200, default 50 |
| `offset` | 0 a 100000, default 0 |

Para recorrer páginas se pide `offset = offset + limit` hasta que `offset + items.length >= total`. Un valor fuera de rango, un `status` desconocido o un `q` de más de 80 caracteres responde 400.

## Búsqueda pública de restaurantes

`GET /api/v1/restaurants/search?q=` — **público**, sin autenticacion. Prefijo de nombre (`startsWith`, case-insensitive), solo restaurantes `ACTIVE`, maximo 5 resultados, minimo 2 caracteres de busqueda (querys mas cortas devuelven `[]` sin tocar la base). Limitado a 10 requests/minuto.

Devuelve solo `{name, slug}` — nada sensible (ni `restaurantId`, ni cantidad de sucursales, ni datos de contacto). El slug es lo unico que necesita el frontend para armar el link a `/r/:slug/login`.

**Por que no es un problema de seguridad, pero si de exposicion de negocio:** el login real sigue exigiendo credenciales validas contra ESE restaurante especifico (ver doc 05) — nadie entra solo por saber el nombre. El riesgo real es que un buscador libre podria dejar enumerar la lista completa de clientes de Sazono (informacion de negocio, no de seguridad). Por eso: solo prefijo (no `contains` libre), resultados topados a 5, y throttle dedicado — no es una defensa perfecta contra scraping deliberado, pero sube el costo lo suficiente para un formulario de uso normal.

## Verificación

Tests unitarios para `CreateLeadService`, `ListLeadsService`, `UpdateLeadStatusService` y `SearchRestaurantsService`. Verificado end-to-end con Playwright: envio real del formulario de contacto desde la landing, el lead aparece en `GET /leads`, la busqueda de restaurante encuentra un restaurante real y no encuentra uno inexistente.
