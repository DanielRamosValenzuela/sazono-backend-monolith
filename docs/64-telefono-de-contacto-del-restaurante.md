# 64 Teléfono de contacto del restaurante

Decisión del dueño (2026-12-09): la plataforma guarda **un teléfono de contacto por restaurante** para poder devolver una llamada, avisar de una caída o identificar quién llama. Hasta ahora el único teléfono del sistema era `Lead.phone` (consultas de la landing), sin relación con un restaurante, y en el detalle solo había correos del equipo.

Estado: **código y pruebas listos; falta aplicar la migración** `20261209140000_restaurant_contact_phone` a la base (la aplica el dueño; este cambio no la aplicó en ninguna base). Hasta entonces el servidor nuevo no debe desplegarse contra una base sin la columna (Prisma la pide en cada lectura de `restaurants`).

## Qué es el dato

- Columna `restaurants.contact_phone` (`Restaurant.contactPhone` en Prisma), texto, **opcional** (`null` = sin teléfono). No es único: dos restaurantes pueden compartir número (mismo dueño).
- Es el teléfono del negocio o de quien lo administra, escrito por el equipo de plataforma. No es el teléfono de un empleado ni el de un cliente final.
- Se guarda siempre en **forma canónica** (ver la tabla más abajo), así que dos formas de escribir el mismo número chileno o con `+país` no se distinguen ni en la lectura ni en la búsqueda (un número extranjero escrito sin `+` ni `00`, o un fijo sin `+56`, se guarda solo con dígitos y se busca tal cual).

## Quién lo ve y quién lo edita

| Quién | Ver | Editar |
|---|---|---|
| Plataforma `OWNER` (super admin) | sí | sí |
| Plataforma `SUPPORT` | sí (decisión del dueño: sirve para atender) | no: recibe 403 `PLATFORM_OWNER_REQUIRED` como en cualquier otra escritura de restaurantes (doc 59) |
| Staff del restaurante (cualquier rol, incluido el administrador) | no | no |
| Comensales, QR, páginas públicas | no | no |

La escritura sigue por las rutas que ya existían, sin rutas nuevas ni cambios de permisos:

- `POST /api/v1/restaurants/bootstrap` (alta): `restaurant.contactPhone` opcional.
- `PATCH /api/v1/restaurants/:restaurantId` (solo `OWNER`): `contactPhone` opcional y anulable.

## Contrato

### Entrada

| Ruta | Campo | Reglas |
|---|---|---|
| `POST /restaurants/bootstrap` | `restaurant.contactPhone?: string` | Se recorta. Vacío o solo espacios equivale a no enviarlo (se guarda `null`) |
| `PATCH /restaurants/:id` | `contactPhone?: string \| null` | Se recorta. `null`, `""` o solo espacios **borra** el teléfono (`null`). Si no se envía la clave, no se toca |

Validación (la misma de `Lead.phone`, extraída a `src/common/validation/phone.ts` como `PHONE_PATTERN`): solo `+` inicial opcional, dígitos, espacios, paréntesis y guiones, de 6 a 30 caracteres. Para el teléfono del restaurante se exige además **al menos 6 dígitos** (así `------` o `()()()` se rechazan). Error `400` con `contactPhone debe ser un telefono valido.` (código habitual de validación, doc 50); un valor que no es texto también da 400.

### Normalización (`normalizeContactPhone`)

Se quitan espacios, paréntesis y guiones y se aplica, en este orden:

| Entrada (ejemplos) | Se guarda | Regla |
|---|---|---|
| `+56 9 1234 5678`, `+56 (9) 1234-5678` | `+56912345678` | Con `+`: se conserva tal cual, sin separadores |
| `+1 (415) 555-0132` | `+14155550132` | Número extranjero con `+`: se conserva |
| `0056 9 1234 5678`, `001 415 555 0132` | `+56912345678`, `+14155550132` | Prefijo internacional `00` pasa a `+` (solo si tras el `00` quedan al menos 6 dígitos) |
| `001234`, `0012345` | `001234`, `0012345` | `00` con menos de 6 dígitos detrás: se deja solo con dígitos, para que lo guardado siempre tenga 6 o más |
| `56 9 1234 5678`, `56912345678` | `+56912345678` | `56` seguido de 9 dígitos (que empiezan en 2 a 9) |
| `9 1234 5678`, `912345678` | `+56912345678` | 9 dígitos que empiezan en 2 a 9: móvil o fijo chileno con código de área, sin país |
| `(2) 2345 6789`, `41 234 5678` | `+56223456789`, `+56412345678` | ídem (fijos de Santiago y de regiones) |
| `2345 6789` (8 dígitos), `15551234567` | `23456789`, `15551234567` | No parece chileno: solo se quitan los separadores y **no** se inventa un país |
| `abc`, `---`, vacío | `null` | No es un teléfono |

La función es idempotente (normalizar lo ya normalizado no cambia nada). El largo máximo guardado es 31 caracteres.

### Salida

Aparece `contactPhone: string | null` (siempre presente, `null` si no hay) en:

- `GET /restaurants/:restaurantId` (detalle), justo después de `taxId`.
- `RestaurantSummaryResponseDto`: ítems de `GET /restaurants` (ambas formas, arreglo y paginada) y respuesta de `PATCH /restaurants/:restaurantId`.

`POST /restaurants/bootstrap` no cambia su respuesta.

### Búsqueda

`GET /api/v1/restaurants?q=` (plataforma, `OWNER` y `SUPPORT`) suma una clave a las que ya tenía (doc 59): si `q`, normalizado con `normalizeContactPhone`, tiene forma de teléfono, se agrega la condición `contactPhone = <q normalizado>` (igualdad exacta, no `contains`). Sirve para identificar quién llama:

```
GET /api/v1/restaurants?q=9%201234-5678     ->  casa con contactPhone '+56912345678'
GET /api/v1/restaurants?q=%2B56912345678    ->  idem
GET /api/v1/restaurants?q=1234              ->  no casa por teléfono (un trozo no sirve)
```

Es igualdad sobre el valor guardado: cubre los números chilenos (con o sin `+56`) y los que llevan `+país` o `00`. Un número extranjero guardado sin `+` ni `00` (o un fijo sin `+56`) solo casa si se busca con los mismos dígitos.

El texto que no parece teléfono (`pedro`, un correo, un nombre) no agrega la condición. La búsqueda **pública** `GET /restaurants/search` (la del login por restaurante, doc 16) **no** busca por teléfono.

## Historial de cambios

`contactPhone` está en `AUDITED_SELECT` de `UpdateRestaurantService` (y por lo tanto en `AUDITED_FIELDS`): un cambio real escribe `RESTAURANT_UPDATED` con `before`/`after` solo con las claves que cambiaron (si el teléfono canónico es el mismo no hay fila). La redacción general de auditoría (`audit-redaction.ts`) oculta cualquier clave que contenga `phone`, así que en la base y en `GET /restaurants/:id/activity` el valor sale como `"[oculto]"`, y `null` sigue saliendo `null`: se ve **que** se puso, cambió o borró el teléfono, pero no el número. Es deliberado (el registro de actividad también lo ve el dueño del restaurante como «Equipo Sazono», doc 05) y no se tocó la regla.

## Dónde NO aparece (verificado)

Revisado con búsqueda en todo `src` (2026-12-09). El teléfono solo sale por las rutas de plataforma de arriba:

- `GET /restaurants/by-slug/:slug`, `/r/:slug` y el login por restaurante: `GetRestaurantBySlugService` selecciona solo `name`, `slug`, `status`.
- Búsqueda pública `GET /restaurants/search`: solo `name` y `slug`.
- Carta pública por QR (`get-published-menu-by-qr`), pago de cuenta y de QR, cuenta compartida, redirecciones de pago y webhooks: leen del restaurante únicamente nombre, moneda, zona horaria o estado, cada uno con `select` explícito o con acceso por propiedad (`...restaurant.currency`); ningún servicio devuelve ni esparce (`...`) el objeto completo del restaurante.
- Boleta impresa (`bill-print`): `select` de `name`, `legalName`, `taxId`, `timezone`.
- Documentos tributarios (`tax-documents`, `tax-provider-account`): `select` explícito de datos fiscales (RUT, razón social, giro, dirección, comuna, actividad). El teléfono **no** es un dato fiscal y no viaja al proveedor ni a la boleta.
- Estados de cuenta de plataforma y exportes: `restaurantSelect` explícito (id, nombre, razón social, RUT, zona horaria, comisión, estado, fecha).
- Sesión «Ver como» (doc 60), login y refresco de tokens, acceso a sucursales: `select` de `status`, `slug`, `name` y conteos.
- Logs: la línea `platform.restaurant.read` (doc 59) sigue siendo exactamente `{ event, platformAdminId, restaurantId, route }`, sin teléfono (hay pruebas que lo exigen). El logger HTTP (pino-http) no registra cuerpos de petición ni de respuesta, solo método, URL sin query, id y dirección; su lista `redact` solo cubre cabeceras, así que **no hizo falta** agregar `contactPhone`.
- Auditoría: el valor sale oculto (sección anterior).

Regla para código futuro: al leer `Restaurant` hacia afuera, usar siempre `select` explícito. Un `include: { restaurant: true }` que se devuelva o se esparza filtraría el teléfono.

## Migración

`prisma/migrations/20261209140000_restaurant_contact_phone/migration.sql`, escrita a mano e idempotente:

```sql
ALTER TABLE "restaurants" ADD COLUMN IF NOT EXISTS "contact_phone" TEXT;

DO $$ BEGIN
  ALTER TABLE "restaurants" ADD CONSTRAINT "restaurants_contact_phone_length" CHECK ("contact_phone" IS NULL OR char_length("contact_phone") BETWEEN 6 AND 32);
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;
```

- Aditiva y sin valor por defecto: las filas existentes quedan en `NULL`. `ADD CONSTRAINT ... CHECK` bloquea la tabla `restaurants` un instante mientras valida el `CHECK` (pocas filas).
- La tabla `restaurants` ya tiene RLS habilitado desde antes; no se crea tabla nueva.
- El `CHECK` es compatible con la validación y la normalización (mínimo 6 dígitos y 6 caracteres guardados, máximo 31): `normalizeContactPhone` nunca deja menos de 6 caracteres (un `00` con menos de 6 dígitos detrás no se convierte a `+`). Prisma no modela los `CHECK`: no genera deriva.
- Sin índice: la búsqueda por teléfono es igualdad sobre una tabla de pocas filas (un restaurante por cliente).
- Esta migración **no se aplicó** a ninguna base al escribirla.

## Pruebas

- `src/common/validation/phone.spec.ts`: normalización (chilenos con espacios, guiones, paréntesis, con y sin `+56`, `00` con pocos o muchos dígitos; extranjeros; vacíos; idempotencia; lo guardado vuelve a pasar la validación) y la validación del DTO.
- `restaurant.dto.spec.ts`: alta y actualización (válidos, `null`, vacío, basura).
- `bootstrap-restaurant.service.spec.ts`, `update-restaurant.service.spec.ts` (normaliza, borra, auditoría y sin fila si no cambia), `list-restaurants.service.spec.ts` (búsqueda exacta), `get-restaurant-detail.service.spec.ts` (devuelve el teléfono y la línea de log no lo lleva).
- `audit-redaction.spec.ts`: el teléfono sale oculto y `null` queda `null`.
- `test/app.e2e-spec.ts`: `SUPPORT` ve `contactPhone` en el detalle y el log no lo incluye.

## Otras capas

- UI (`sazono-ui`): ver `sazono-ui/docs/r7-telefono-de-contacto-ui.md` (campo en el alta y la edición, detalle con enlaces `tel:` y WhatsApp). El campo acepta texto libre: la normalización la hace el servidor.
- Los clientes deben tratar `contactPhone` como opcional y `null` como «sin teléfono».
