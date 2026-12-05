# Menus and Preparation Stations

## Objetivo

Este slice deja la primera base real de carta digital para el MVP:

- estaciones de preparacion por sucursal
- versiones de carta en `DRAFT`
- categorias
- items con precio y estacion por defecto
- publicacion de una carta activa por sucursal

## Endpoints actuales

- `POST /api/v1/menus/preparation-stations`
- `GET /api/v1/menus/preparation-stations` — lectura para `ADMIN`, `SUPERVISOR`, `KITCHEN` y `BAR` (el tablero de cocina filtra por estacion); crear y editar siguen siendo solo `ADMIN`
- `PATCH /api/v1/menus/preparation-stations/:preparationStationId` — edita `name`, `stationType` o `status` (`ACTIVE`/`INACTIVE`)
- `POST /api/v1/menus`
- `GET /api/v1/menus`
- `GET /api/v1/menus/:menuId`
- `POST /api/v1/menus/:menuId/categories`
- `PATCH /api/v1/menus/categories/:menuCategoryId` — edita `name`, `sortOrder` o `status` (`ACTIVE`/`HIDDEN`/`ARCHIVED`)
- `PATCH /api/v1/menus/:menuId/categories/reorder` — reordena todas las categorias de la carta con un solo `UPDATE` (body `{ orderedCategoryIds: [] }`, arreglo completo sin repetidos; solo cartas en borrador, si no `409 MENU_NOT_DRAFT`; ids ajenos o incompletos `400 MENU_REORDER_MISMATCH`; si la carta cambió a mitad `409 MENU_REORDER_STALE`)
- `POST /api/v1/menus/categories/:menuCategoryId/items`
- `PATCH /api/v1/menus/items/:menuItemId` — edita cualquier campo editable de `CreateMenuItemDto` (nombre, descripción, precio, sku, tipo, estación, disponibilidad, `dietaryTags`, `sortOrder`); acepta además `menuCategoryId` para mover el item a otra categoría de la misma carta DRAFT (sin `sortOrder` queda al final)
- `PATCH /api/v1/menus/categories/:menuCategoryId/items/reorder` — reordena todos los items de la categoria con un solo `UPDATE` (body `{ orderedItemIds: [] }`, arreglo completo; mismos códigos de error que las categorías). Medido contra QA con 30 items: antes 31 sentencias en 6,9 s, ahora el `UPDATE` es 1 sentencia en 0,22 s y la llamada completa por la API hace 2 sentencias (leer la categoría y el `UPDATE`) en unos 0,45 s
- `POST /api/v1/menus/items/:menuItemId/media` — multipart (`file`), sube/reemplaza la imagen principal del item en el bucket publico `menu-media` de Supabase Storage; la imagen se procesa antes de guardarse (sección "Imágenes de la carta")
- `DELETE /api/v1/menus/items/:menuItemId/media` — quita la imagen principal
- `PUT /api/v1/menus/categories/:menuCategoryId/translations/:locale` — crea o reemplaza la traduccion de `name` de la categoria para ese locale
- `PUT /api/v1/menus/items/:menuItemId/translations/:locale` — crea o reemplaza la traduccion de `name`/`description` del item para ese locale
- `DELETE /api/v1/menus/categories/:menuCategoryId/translations/:locale` y `DELETE /api/v1/menus/items/:menuItemId/translations/:locale` — quitan la traducción (204, solo carta DRAFT)
- `PUT|DELETE /api/v1/menus/modifier-groups/:modifierGroupId/translations/:locale` y `PUT|DELETE /api/v1/menus/modifier-options/:modifierOptionId/translations/:locale` — traducción del nombre de grupos y opciones de modificadores (sección "Traducción de modificadores")
- `POST /api/v1/menus/:menuId/publish`
- `POST /api/v1/menus/modifier-groups`
- `GET /api/v1/menus/modifier-groups?branchId=`
- `PATCH /api/v1/menus/modifier-groups/:modifierGroupId`
- `POST /api/v1/menus/modifier-groups/:modifierGroupId/options`
- `PATCH /api/v1/menus/modifier-options/:modifierOptionId`
- `PUT /api/v1/menus/items/:menuItemId/modifier-groups` — reemplaza de una vez el conjunto completo de grupos de modificadores asignados a un item (delete+recreate en transaccion)
- `DELETE /api/v1/menus/:menuId` — elimina una carta DRAFT (204, doc 29)
- `DELETE /api/v1/menus/categories/:menuCategoryId?cascade=true|false` — elimina una categoría de una carta DRAFT (204)
- `DELETE /api/v1/menus/items/:menuItemId` — elimina un item de una carta DRAFT (204)
- `DELETE /api/v1/menus/modifier-groups/:modifierGroupId?detach=true|false` — elimina un grupo de modificadores con sus opciones (204)
- `DELETE /api/v1/menus/modifier-options/:modifierOptionId` — elimina una opción de modificador con sus sub-grupos (204)
- `GET /api/v1/menus/:menuId/export?format=json|csv` — descarga la carta como archivo (solo `ADMIN`, doc 62)
- `POST /api/v1/menus/import/preview` y `POST /api/v1/menus/import` — multipart (`file`, `branchId`, `name`, `createMissingStations`, `defaultStationId`): revisan e importan un JSON de Sazono o un CSV como carta nueva en `DRAFT` (solo `ADMIN`, doc 62)
- `POST /api/v1/menus/:menuId/copy-to-branch/preview` y `POST /api/v1/menus/:menuId/copy-to-branch` — copian una carta a otra sucursal del mismo restaurante como `DRAFT` (`ADMIN` en ambas sucursales, doc 62)

`PATCH /menus/modifier-options/:modifierOptionId` (solo `ADMIN`) cambia `name`, `priceDelta`, `isAvailable` y `sortOrder` también en una carta publicada, porque las opciones son compartidas. Solo escribe lo que cambió de verdad (`priceDelta` se compara como decimal, así `1000` y `1000.00` son iguales): si no cambia nada responde con la opción sin abrir transacción, sin auditoría ni invalidar caché. Si cambia algo, el `update` y la fila de auditoría `MODIFIER_OPTION_UPDATED` (`entityType` `MODIFIER_OPTION`, `before`/`after` solo con las claves que cambiaron y el precio como texto) van en una sola transacción, y después de confirmarla se invalida una vez el caché del menú QR de la sucursal (30 s) para que el comensal vea el precio nuevo al instante, porque el pedido toma `priceDelta` de la base de datos. `PATCH .../availability` conserva su acción `MODIFIER_OPTION_AVAILABILITY_CHANGED`.

Los cinco `DELETE` y el detalle de sus conflictos están en "Eliminación de cartas, categorías, items, grupos y opciones".

## Modificadores de producto

Sub-dominio nuevo dentro de `src/modules/menus` (`src/modules/menus/application/*modifier*`). Sigue el patron de Square/Toast en vez de modelar el modificador como un campo del item: el item base se conecta a uno o mas **grupos** de modificadores reutilizables, y cada grupo tiene sus propias **opciones**.

Modelo de datos (4 tablas nuevas):

- `modifier_groups` — `branchId`, `name`, `selectionType` (`ONE`/`MANY`, enum `ModifierSelectionType`), `minSelect`, `maxSelect`, `isRequired`, `sortOrder`. Los grupos estan anclados a la sucursal, no a un producto: un grupo como "Termino de coccion" se crea una vez y se reutiliza en varios items.
- `modifier_options` — `modifierGroupId`, `name`, `priceDelta` (`DECIMAL(12,2)`, puede ser 0 o negativo), `isAvailable`, `sortOrder`.
- `menu_item_modifier_groups` — tabla puente N:N entre `menu_item` y `modifier_group`, con `sortOrder` propio para el orden de despliegue en el item.
- `order_item_modifiers` — snapshot al momento de ordenar: `orderItemId`, `modifierOptionId` (nullable, sobrevive si la opcion se borra despues), `nameSnapshot`, `priceDeltaSnapshot`.

Todos los servicios de escritura (`create-modifier-group`, `update-modifier-group`, `create-modifier-option`, `update-modifier-option`, `set-menu-item-modifier-groups`) exigen `ensureAccess(..., [Role.ADMIN])`, igual que el resto de la administracion de carta. `list-modifier-groups.service.ts` es de lectura.

`menu-mapper.ts` expone `mapModifierGroup`, `mapModifierOption` y `mapMenuItemModifierGroups`. `MenuItemResponseDto` y `MenuItemSummaryResponseDto` ahora incluyen `modifierGroups: ModifierGroupResponseDto[]` — todo query que devuelve detalle de item (`get-menu-detail`, `get-published-menu-by-qr`, `publish-menu`, `update-menu-item`, subir/quitar imagen) incluye la relacion correspondiente.

El consumo en el flujo de ordenes (calculo de precio, validacion de min/max/required, snapshot en `OrderItemModifier`) esta documentado en doc 11.

## Etiquetas dietarias (`dietaryTags`)

Cada item lleva una lista de etiquetas dietarias en `menu_items.dietary_tags` (`text[]`, por defecto `{}`; columna creada por la migración del doc 56).

- **Valores permitidos** (`DIETARY_TAGS`, `src/modules/menus/domain/dietary-tags.ts`): `GLUTEN`, `LACTOSE`, `NUTS`, `EGG`, `SEAFOOD`, `VEGETARIAN`, `VEGAN`, `SPICY`.
- **Entrada**: `dietaryTags?: DietaryTag[]` en `CreateMenuItemDto` (`POST /menus/categories/:menuCategoryId/items`) y en `UpdateMenuItemDto` (`PATCH /menus/items/:menuItemId`). Debe ser un arreglo sin repetidos, de como máximo 8 valores, todos del conjunto de arriba; un valor desconocido, un repetido o más de 8 responden 400 `VALIDATION_FAILED`. Al crear, sin el campo queda `[]`. Al editar, sin el campo no cambia y `[]` borra las etiquetas. Rigen las reglas de siempre de la edición de items: rol `ADMIN` y carta en `DRAFT` (409 si no).
- **Salida**: `dietaryTags: string[]` (siempre presente, `[]` si no hay) en la respuesta de crear y editar un item y de subir o quitar su imagen (`MenuItemResponseDto`), en los items del detalle de carta (`GET /menus/:menuId`, `GET /menus/published?branchId=` para staff y la respuesta de publicar) y en los items de la carta pública por QR (`GET /qr/tables/:qrToken/menu`, doc 11). `GET /menus` (la lista) solo trae conteos y no incluye items. Son códigos fijos: no se traducen con `?locale=` y la UI les pone la etiqueta.
- **Duplicar una carta** (`POST /menus/:menuId/duplicate`, doc 29) copia las `dietaryTags` de cada item.
- **Alérgenos** (`ALLERGEN_TAGS`, mismo archivo): subconjunto `GLUTEN`, `LACTOSE`, `NUTS`, `EGG`, `SEAFOOD`. Los tickets de cocina los exponen como `allergens` por item (ver doc 11) y la comanda impresa los imprime como `CONTIENE: ...` (ver doc 48). `VEGETARIAN`, `VEGAN` y `SPICY` no son alérgenos y no salen en cocina.
- **Limitaciones**: la lista es fija (cambiarla es un cambio de código); las opciones de modificador no tienen etiquetas (un extra como queso no agrega lactosa al aviso de cocina); un plato sin etiquetas puede ser un plato aún no clasificado, así que la carta publicada debe etiquetarse en un borrador antes de publicarla (las etiquetas solo se editan en cartas `DRAFT`).
- Los items de las órdenes no exponen las etiquetas; el ticket de cocina las lee por la relación `order_items.menu_item_id` (si el plato fue eliminado no hay alérgenos).

## Eliminación de cartas, categorías, items, grupos y opciones

Todas exigen rol `ADMIN` en la sucursal y responden 204 sin cuerpo. Un id inexistente responde 404 con el código `MENU_NOT_FOUND`, `MENU_CATEGORY_NOT_FOUND`, `MENU_ITEM_NOT_FOUND`, `MODIFIER_GROUP_NOT_FOUND` o `MODIFIER_OPTION_NOT_FOUND`. Las imágenes que quedan sin ninguna fila que las use se quitan del bucket `menu-media` (un fallo del storage no revierte el borrado).

| Ruta | Regla |
| --- | --- |
| `DELETE /menus/:menuId` | Solo cartas `DRAFT` (409 en otro estado). Borra categorías, items, imágenes y traducciones en una transacción y audita `MENU_DELETED`. Detalle en doc 29 |
| `DELETE /menus/categories/:menuCategoryId` | Solo en una carta `DRAFT` (409). Con subcategorías responde 409 `CATEGORY_HAS_CHILDREN` (`childCount`): hay que eliminarlas o moverlas antes. Con items responde 409 `CATEGORY_HAS_ITEMS` (`itemCount`) salvo `?cascade=true`, que elimina la categoría junto con sus items y las traducciones de ambos |
| `DELETE /menus/items/:menuItemId` | Solo en una carta `DRAFT` (409). Borra el item con su imagen, traducciones y vínculos a grupos de modificadores. Las órdenes ya hechas conservan su snapshot (`order_items.menu_item_id` queda en `NULL`) |
| `DELETE /menus/modifier-groups/:modifierGroupId` | Borra el grupo con sus opciones y sub-grupos. Si está asociado a items responde 409 `MODIFIER_GROUP_IN_USE` con `count`, `items` (hasta 5 nombres) e `inPublishedMenu`. Con `?detach=true` lo quita de los items de las cartas no publicadas y lo elimina; si algún item de la carta `PUBLISHED` lo usa, siempre responde 409 aunque venga `detach` (hay que quitarlo en una carta nueva y publicarla) |
| `DELETE /menus/modifier-options/:modifierOptionId` | Borra la opción con sus sub-grupos. Responde 409 `MODIFIER_OPTION_REQUIRED` si el grupo quedaría con menos opciones que su mínimo (un grupo obligatorio exige al menos una) y el grupo raíz está en la carta publicada: agrega otra opción o márcala como agotada con `PATCH .../availability`. `order_item_modifiers.modifier_option_id` pasa a `NULL` en las órdenes ya hechas |

Los parámetros `cascade` y `detach` aceptan `true` o `false` (`DeleteMenuCategoryQueryDto`, `DeleteModifierGroupQueryDto`); cualquier otro valor responde 400. Los grupos anidados del doc 41 usan las mismas rutas: al eliminar una opción se eliminan en cascada los sub-grupos que cuelgan de ella.

## Imágenes de la carta

`POST /menus/items/:menuItemId/media` y `POST /menus/modifier-options/:modifierOptionId/image` (solo `ADMIN`, la carta debe estar en `DRAFT` en el caso del item) pasan cada archivo por `sharp` antes de guardarlo (`application/process-menu-image.ts`):

- Entrada: campo multipart `file`, hasta 5 MB (413 `PAYLOAD_TOO_LARGE`) y firma real JPEG, PNG o WEBP; el nombre y el `Content-Type` que declara el cliente no cuentan. GIF no se acepta (400 `IMAGE_TYPE_UNSUPPORTED`), como cualquier archivo que no sea una imagen.
- Un archivo con firma válida pero dañado o incompleto responde 400 `IMAGE_INVALID`; uno de más de 40 millones de píxeles responde 400 `IMAGE_DIMENSIONS_TOO_LARGE` (`limitInputPixels`, protege la memoria).
- Se aplica la orientación EXIF, se eliminan todos los metadatos (EXIF, GPS, ICC, XMP: ninguna foto sale del servidor con la ubicación), se reduce con `fit: 'inside'` a un máximo de 1200 px en el lado más largo sin agrandar nunca, y se codifica como WebP calidad 80.
- Se guarda siempre `image/webp` en `menu-items/{menuItemId}/{hash}.webp` o `modifier-options/{modifierOptionId}/{hash}.webp`, donde `hash` son los 16 primeros caracteres del SHA-256 de los bytes ya procesados, con `Cache-Control: public, max-age=31536000` (`MENU_MEDIA_CACHE_CONTROL`). Subir la misma imagen dos veces cae en la misma ruta; al reemplazar se borra el objeto anterior si ninguna otra fila lo usa.
- Medido en QA con una foto de 4000x3000 (4,7 MB, orientación EXIF 6) y un PNG de 320x200 (1,4 KB): salen un WebP de 900x1200 y 641 KB sin metadatos y un WebP de 320x200 y 202 B. El CDN de Supabase puede seguir entregando unos minutos un objeto ya borrado porque lo cachea un año.

## Publicar una carta

`POST /menus/:menuId/publish` valida la carta (`MENU_NOT_PUBLISHABLE`) y luego abre una transacción que solo contiene las escrituras: toma el candado de aviso `menu-publish:{branchId}`, archiva la carta publicada anterior, publica esta con un `updateMany` condicionado a `status = DRAFT`, actualiza `defaultMenuId` y registra la auditoría. La carta de la respuesta se lee después del commit, así que el candado ya no espera una lectura del árbol completo (5 sentencias dentro de la transacción en lugar de 6; en total la ruta ejecuta 7 sentencias, medido con `$on("query")` de Prisma contra QA).

- Dos borradores de la misma sucursal publicados a la vez se serializan por el candado: ambos responden 201 y queda exactamente una carta `PUBLISHED` (la última archiva a la primera).
- Dos publicaciones simultáneas del mismo borrador: una responde 201 y la otra 409 `MENU_PUBLISH_CONFLICT` (también cuando el `updateMany` no cambia ninguna fila o la base responde `P2002` por el índice parcial único `menus_one_published_per_branch`).
- Publicar de nuevo una carta que ya está `PUBLISHED` responde 409 sin cambiar nada (ni estados, ni `defaultMenuId`, ni auditoría).
- La fila `MENU_PUBLISHED` guarda además en `after` el detalle de precios frente a la carta publicada anterior de la sucursal: `priceChangesCount` (total), `priceChanges` (hasta 30, `{ name: "Categoría / Item", from, to }` con los precios como texto y ordenados por nombre), `itemsAdded` e `itemsRemoved`. Los items se comparan por categoría e item (nombres sin mayúsculas ni espacios sobrantes), así que renombrar un item o una categoría cuenta como uno quitado y otro agregado; sin carta anterior todos cuentan como agregados. La carta nueva sale del borrador ya cargado y la anterior se lee con una sola consulta dentro de la transacción, después de tomar el candado y antes de archivarla (items solo se editan en `DRAFT`, por eso publicar es cuando el precio cambia de verdad).
- Pruebas: `application/publish-menu.concurrency.spec.ts` (base de datos simulada que serializa los escritores, con y sin candado).

## Reglas activas

- solo un `ADMIN` de sucursal puede administrar (crear/editar/publicar) la carta
- `GET /menus` y `GET /menus/:id` tambien aceptan rol `WAITER` (solo lectura, sin esto el mesero no puede cargar el menu para armar una comanda; ver doc 15)
- cada `menu_item` debe apuntar a una `PreparationStation` activa de la misma sucursal
- una carta `PUBLISHED` no se edita; los cambios deben ocurrir sobre una nueva version `DRAFT`
- publicar una carta la deja como `defaultMenuId` de la sucursal
- al publicar una nueva carta, la anterior `PUBLISHED` pasa a `ARCHIVED`
- para publicarse, la carta debe tener al menos una categoria `ACTIVE` con items

## Alcance actual

Este slice ya permite:

- crear estaciones de cocina o barra
- crear una nueva version de carta
- cargar categorias e items con precio
- consultar el detalle estructurado de la carta
- publicar una version lista para consumo futuro por QR y staff

## Lo que falta despues

- fallback de idioma mas alla de es/en si se agregan mas locales
- galeria de multiples imagenes por item (hoy es una sola, "imagen principal")

Ya resuelto en el slice de orders y kitchen (ver doc 11):

- lectura publica de carta por QR (`GET /api/v1/qr/tables/:qrToken/menu`)
- integracion con `orders` para snapshot de nombre y precio

Ya resuelto en el slice de huecos incrementales (ver doc frontend 09):

- edicion y archivado de categorias e items existentes, con el mismo guard
  "solo `DRAFT`" que ya aplicaba a create

Ya resuelto en el slice de fase 5 / paquete de carta (ver doc frontend 10):

- `sortOrder` en items (antes solo las categorias lo tenian) y
  reordenamiento en lote para categorias e items
- imagen principal por producto (`MenuItemMedia`, bucket `menu-media`)
- traducciones de nombre/descripcion por locale (`Translation`), con
  sustitucion automatica en la lectura publica via `?locale=`

## Traducción de modificadores

Los nombres de grupos y opciones de modificadores (los tres niveles, también los sub-grupos) se traducen con las rutas `PUT|DELETE /menus/modifier-groups/:modifierGroupId/translations/:locale` y `PUT|DELETE /menus/modifier-options/:modifierOptionId/translations/:locale`.

- Solo `ADMIN` de la sucursal del grupo u opción (`branchId` sale de la fila cargada, nunca del cuerpo). Se pueden editar con la carta publicada porque grupos y opciones son entidades de la sucursal compartidas entre cartas; no se exige carta `DRAFT` (a diferencia de productos y categorías).
- Cuerpo `{ "name": "Medium rare" }` (1 a 120 caracteres, recortado, sin campos extra). Respuesta `200 { locale, name, description: null }`. El `PUT` es idempotente (una sola fila por entidad e idioma, con `pg_advisory_xact_lock` sobre `translation:<TIPO>:<id>:<locale>` dentro de la transacción); el `DELETE` responde `204` aunque no hubiera traducción. No se registra auditoría (igual que las traducciones de productos y categorías).
- Idiomas: solo `es` y `en`. El segmento `:locale` y el `?locale=` del QR se normalizan (`trim`, minúsculas, `_` equivale a `-`, se toma el subtag principal): `EN`, `en-US`, `en_us` y `es-CL` valen. Fuera de `es`/`en` o con forma inválida, las rutas de escritura responden `400 TRANSLATION_LOCALE_UNSUPPORTED` (también los `DELETE` de productos y categorías, que ahora validan el segmento); la lectura del QR cae al idioma original sin error, incluso con `?locale=a&locale=b`. La clave de caché del QR queda en `default`, `es` o `en` por carta.
- Lectura: `GET /menus/modifier-groups` y `GET /menus/published` agregan `translations: [{ locale, name, description: null }]` a grupos y opciones de todos los niveles (`[]` si no hay) y `GET /menus/published` además rellena `translations` de productos y categorías. `GET /menus/:menuId`, publicar y las respuestas de `POST`/`PATCH`/`PUT` de grupos, opciones e items omiten el campo en grupos y opciones (ausente significa no consultado). El QR traduce `name` de grupos y opciones sin agregar campos al DTO.
- Caché QR: guardar o borrar (si borró algo) una traducción y cualquier `PATCH` exitoso de un grupo o de una opción invalidan el caché del menú QR de la sucursal.
- Borrar un grupo u opción elimina en la misma transacción las traducciones de todo su subárbol. No hay FK (la tabla es polimórfica): una carrera `PUT`/borrado puede dejar una fila huérfana inocua, retirable con `prisma/optional-data-fixes/20261205_modifier_translations_orphans.sql`.
- Orden de despliegue: migración combinada de la ronda 5 (valores `MODIFIER_GROUP`/`MODIFIER_OPTION` del enum e índice `translations_entity_id_idx`), luego backend, luego UI. Con el backend nuevo y sin migración las lecturas funcionan y guardar una traducción de modificador responde 500.
- La UI antigua ignora el campo nuevo y la UI nueva oculta el campo de traducción si el listado de grupos no trae `translations` (backend viejo).
