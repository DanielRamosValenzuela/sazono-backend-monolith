# Horarios de atención y ventanas horarias por categoría (D01)

Cada sucursal puede definir su **horario semanal de atención de pedidos QR** y cada categoría de la carta puede tener una **ventana horaria** (días y horas). Se sigue usando una sola carta publicada por sucursal: no hay que republicar al cambiar de turno.

## Modelo

| Dato | Dónde | Forma |
| --- | --- | --- |
| Horario de atención | `branch_settings.opening_hours` (JSONB, `null` = sin horario) | arreglo de `{ day, open, close }` con `day` 1 a 7 (1 = lunes) y `open`/`close` en `HH:mm` de 24 horas |
| Ventana de categoría | `menu_categories.availability` (JSONB, `null` = siempre disponible) | objeto `{ days: number[1..7] \| null, from: "HH:mm" \| null, until: "HH:mm" \| null }` |

Ambas columnas son anulables y aditivas (migración `20261205000000_round5_features`, doc 57). No hay relleno de datos: hasta que el administrador defina un horario o una ventana, todo funciona como antes.

### Reglas de días y medianoche

- Una franja pertenece al **día en que abre**. Si `close <= open` termina al día siguiente (`close` 00:00 significa fin del día; no existe 24:00).
- `open` igual a `close` se rechaza (`SAME_TIME`). Para atender siempre se deja el horario en `null` o se usa 00:00 a 23:59 por día.
- La hora de cierre es la **última hora en que se aceptan pedidos por QR**. No hay gracia para mesas con cuenta abierta: el comensal debe pedir al mesero; el personal sigue pudiendo tomar pedidos.
- Máximo 4 franjas por día y 28 en total, sin traslapes (incluidas las franjas que cruzan la medianoche y la vuelta de domingo a lunes).
- `businessDayStartHour` no entra al cálculo.
- Ventana de categoría: `from` y `until` van juntos o ambos `null`; deben restringir algo (días o horas); los 7 días sin horas no restringe. `days` en `null` equivale a todos los días.
- El reloj es el del servidor, interpretado en la zona horaria del restaurante (`restaurants.timezone`, con `America/Santiago` si la zona es nula o inválida). En el salto de hora de Chile una franja que empieza en la hora inexistente se mueve a la primera hora válida.

### Interacción con el interruptor manual

`branch_settings.qr_ordering_enabled` apagado **siempre cierra** (`reason: MANUAL`). Encendido, manda el horario si existe; sin horario se comporta como antes. En `GET /qr/tables/:qrToken/menu` el campo `qrOrderingEnabled` pasa a ser el estado **efectivo**, de modo que la UI antigua también muestra el modo lectura.

## API

- `PATCH /api/v1/branches/:branchId` con `settings.openingHours`: `undefined` no toca, `null` borra, arreglo de 1 a 28 franjas. Solo ADMIN de la sucursal. El servidor guarda la lista normalizada y ordenada por `day` y `open`. `GET /branches` y la respuesta del PATCH traen siempre la clave `settings.openingHours` (`null` si no hay horario). `POST /branches` no la recibe.
- `PATCH /api/v1/menus/categories/:menuCategoryId/availability` con `{ availability: { days, from, until } | null }` (la clave es obligatoria). Solo ADMIN de la sucursal dueña de la carta; funciona sobre cartas en borrador y publicadas y responde `409 MENU_CATEGORY_MENU_ARCHIVED` si la carta está archivada. Es idempotente: si el valor normalizado no cambia responde 200 sin escribir ni auditar.
- `GET /menus/:menuId`, `POST /menus/:menuId/publish` y `POST /menus/:menuId/duplicate` traen `categories[].availability` (clave siempre presente, `null` sin ventana). Duplicar una carta copia las ventanas; exportar, importar y copiar a otra sucursal también las llevan en `categories[].availability` (doc 62).
- `GET /qr/tables/:qrToken/menu` agrega `orderingClosedReason` (`MANUAL`, `OUTSIDE_HOURS` o `null`), `nextOpenAt` (ISO UTC, solo con `OUTSIDE_HOURS`), `timeZone`, `hasSchedule` y `hiddenCategories` (máximo 10: las categorías ocultas más altas del árbol, con su próxima disponibilidad). Con la sucursal abierta solo se devuelven las categorías vigentes y sus descendientes; con la sucursal cerrada se devuelve la carta completa en modo lectura.
- `GET /menus/published` (personal) devuelve solo las categorías vigentes y agrega `scheduleHidden` (máximo 10, nombres en el idioma original de la carta), `timeZone` y `hasSchedule`. El horario de atención no se evalúa para el personal.
- `POST /qr/tables/:qrToken/orders`: nuevo código `QR_ORDERING_CLOSED` (400) con `reason` y `nextOpenAt`; mantiene el estado 400 del cierre manual de antes. `POST /orders` y el pedido QR comparten `OrderableMenuItemResolverService`, que rechaza con `ITEM_OUT_OF_SCHEDULE` (400, con `itemName`, `categoryName`, `nextAvailableAt`) cualquier ítem cuya categoría, o la de un ancestro, esté fuera de su ventana. Las ventanas de categoría aplican igual a QR, mesero y mostrador, sin sobrescritura por rol.

### Orden de los chequeos en el pedido QR

Un único chequeo de cierre (manual u horario) **antes** de resolver los ítems. Si está cerrado y llega `Idempotency-Key`, se busca el pedido por clave (1 consulta) y, si existe, se devuelve el original (replay); si no, se responde `400 QR_ORDERING_CLOSED` sin ejecutar el resolver. Con la sucursal abierta no hay consultas nuevas.

### Caché

`QrMenuContent` (clave por sello, TTL 30 s) conserva **todas** las categorías con su `availability`; el filtrado por hora se hace en memoria después de leer el caché y sobre arreglos nuevos (el caché en memoria devuelve la misma referencia: nunca se muta). Cambiar una ventana actualiza el sello del caché. Lo que depende de la hora jamás se cachea.

En producción el proxy de Next responde la carta QR anónima con `Cache-Control: public, s-maxage=30, stale-while-revalidate=60`, así que el comensal puede ver un cambio de horario con hasta 90 s de retraso. El servidor es la autoridad exacta: un pedido fuera de horario siempre se rechaza.

## Errores

Ver `docs/50-contrato-de-errores-http.md`: `QR_ORDERING_CLOSED`, `ITEM_OUT_OF_SCHEDULE`, `OPENING_HOURS_EMPTY`, `OPENING_HOURS_TOO_MANY_PER_DAY`, `OPENING_HOURS_SAME_TIME`, `OPENING_HOURS_OVERLAP`, `OPENING_HOURS_INVALID`, `CATEGORY_AVAILABILITY_ONLY_ONE_TIME`, `CATEGORY_AVAILABILITY_SAME_TIME`, `CATEGORY_AVAILABILITY_NO_RESTRICTION`, `CATEGORY_AVAILABILITY_INVALID` y `MENU_CATEGORY_MENU_ARCHIVED`. Los errores de forma (tipos, rangos, formato `HH:mm`, claves desconocidas) los da `class-validator` como `VALIDATION_FAILED`.

## Auditoría

- `BRANCH_OPENING_HOURS_CHANGED` (`entityType: BranchSettings`, `entityId: branchId`): `before` y `after` con `{ openingHours }` (lista normalizada o `null`), solo si cambia.
- `MENU_CATEGORY_AVAILABILITY_CHANGED` (`entityType: MENU_CATEGORY`): `before` y `after` con `{ availability }` (ventana o `null`), solo si cambia.

## Despliegue y compatibilidad

1. Aplicar la migración ronda 5 **antes** de desplegar este backend: Prisma lee `opening_hours` y `availability` en cada lectura de `branch_settings` y `menu_categories`, y con la columna ausente fallan con `P2022` el QR, los pedidos, el login del personal y el estudio de cartas.
2. Desplegar el backend y después la UI. Todos los campos nuevos de respuesta son aditivos y opcionales para la UI antigua; la UI nueva detecta la función por presencia de campo.
3. Reversa: poner `openingHours` y las ventanas en `null` deja todo como antes; las columnas pueden quedar sin uso.

Un horario o una ventana corruptos en la base (solo posible por SQL manual) se tratan como "sin horario" y "siempre disponible" (el negocio sigue operando) y nunca lanzan.

## Limitaciones

- Solo horario semanal por sucursal: no hay excepciones por fecha, ni «abrir ahora hasta las X», ni varias ventanas por categoría, ni ventanas por ítem.
- `GET /menus/published` filtra por hora: el panel Agotados de cocina solo verá categorías vigentes.
- El editor de la UI etiqueta la hora con `America/Santiago`.

## Cómo probar

- Pruebas unitarias: `npx jest src/common/time src/modules/menus src/modules/orders src/modules/branches` (el dominio puro está en `src/modules/menus/domain/availability-schedule.ts`; todas las pruebas con reloj falso y fechas fijas en `America/Santiago`).
- En vivo, solo sobre un restaurante `AUD-` creado con `POST /restaurants/bootstrap`: ventanas deterministas (el día de mañana, o 00:00 a 23:59 de hoy), nunca relativas a la hora actual.
