# 62. Importar, exportar y copiar cartas entre sucursales

El dueño puede sacar una carta como archivo, editarla fuera de Sazono (por ejemplo cambiar precios en una planilla) y volver a cargarla, o copiarla a otra sucursal de su restaurante sin armar todo de nuevo. Importar y copiar siempre crean una carta nueva en `DRAFT`: nunca modifican ni reemplazan una carta existente. Todo es solo para `ADMIN` (los supervisores no exportan ni importan; está pendiente la decisión del dueño, ver "Pendientes").

## Endpoints

Todos exigen JWT de personal (`STAFF`). El rol `ADMIN` se exige en cada sucursal involucrada: la de la carta al exportar, la de destino al importar y ambas al copiar.

| Método y ruta                                    | Respuesta | Límite     | Qué hace                                                                                                          |
| ------------------------------------------------ | --------- | ---------- | ----------------------------------------------------------------------------------------------------------------- |
| `GET /menus/:menuId/export?format=json\|csv`     | 200       | 20 por min | Descarga la carta. Por defecto `json`. Cabecera `Content-Disposition: attachment` y `Cache-Control: no-store`.    |
| `POST /menus/import/preview`                     | 200       | 20 por min | Revisa un archivo sin escribir nada y devuelve el informe.                                                        |
| `POST /menus/import`                             | 201       | 6 por min  | Crea la carta nueva en `DRAFT`. Con errores responde 422 `MENU_IMPORT_INVALID` y no escribe nada.                 |
| `POST /menus/:menuId/copy-to-branch/preview`     | 200       | 20 por min | Revisa la copia sin escribir nada.                                                                                |
| `POST /menus/:menuId/copy-to-branch`             | 201       | 6 por min  | Copia la carta (cualquier estado) a otra sucursal del mismo restaurante como `DRAFT` nuevo.                       |

Los límites son por usuario y por ruta (`RATE_LIMITED`, 429, con `retryAfterSeconds`).

Importar (multipart, campo de archivo `file`, hasta 1 MB):

- `branchId` (uuid, obligatorio): sucursal de destino.
- `name` (opcional, 1 a 120 caracteres): nombre de la carta nueva.
- `createMissingStations` (opcional, texto `'true'` o `'false'`): crea en el destino las estaciones del archivo que no existen.
- `defaultStationId` (opcional, uuid): estación `ACTIVE` del destino para los productos sin estación o cuya estación no existe.

Copiar (JSON): `targetBranchId` (obligatorio), `name`, `createMissingStations` (booleano real; el texto `"false"` se rechaza) y `defaultStationId`.

La respuesta de `import` y de `copy-to-branch` es el informe más `menu` (`MenuListItemResponseDto` de la carta nueva, siempre `DRAFT`, `isDefaultMenu: false`). La de las previews es el informe solo.

## Formato JSON

`format: "sazono-menu"` y `version: 1`. Un archivo con otro `format` responde `FORMAT`; uno con `version` mayor a 1 responde `VERSION`.

```json
{
  "format": "sazono-menu",
  "version": 1,
  "exportedAt": "2026-12-04T23:37:06.979Z",
  "source": { "branchName": "Central", "menuName": "Carta verano" },
  "menu": { "name": "Carta verano", "defaultLanguage": "es" },
  "stations": [{ "name": "Cocina", "stationType": "KITCHEN" }],
  "modifierGroups": [
    {
      "key": "g1",
      "name": "Punto",
      "selectionType": "ONE",
      "minSelect": 1,
      "maxSelect": 1,
      "isRequired": true,
      "translations": { "en": { "name": "Doneness" } },
      "options": [
        {
          "name": "Jugoso",
          "priceDelta": "0",
          "isAvailable": true,
          "imageUrl": null,
          "translations": { "en": { "name": "Juicy" } },
          "childGroups": []
        }
      ]
    }
  ],
  "categories": [
    {
      "name": "Fondos",
      "status": "ACTIVE",
      "availability": { "days": [1, 2, 3, 4, 5], "from": "12:00", "until": "16:00" },
      "translations": { "en": { "name": "Mains" } },
      "items": [
        {
          "name": "Lomo",
          "description": null,
          "price": "12500",
          "sku": null,
          "itemType": "FOOD",
          "station": "Cocina",
          "isAvailable": true,
          "dietaryTags": ["GLUTEN", "LACTOSE"],
          "imageUrl": null,
          "translations": { "en": { "name": "Strip loin", "description": "With fries" } },
          "modifierGroups": ["g1"]
        }
      ],
      "children": []
    }
  ]
}
```

- El archivo no trae ids ni `sortOrder`: el orden es el de los arreglos. Los precios son texto con pesos enteros.
- Las claves `g1`, `g2`... de `modifierGroups` solo sirven para que los productos las referencien; son únicas dentro del archivo.
- Las opciones tienen `childGroups` (hasta 3 niveles, doc 41). Los grupos hijos no llevan `key`.
- `categories[].availability` es la ventana horaria de la categoría (doc r5-d01): `{ days, from, until }` con `days` de 1 (lunes) a 7 (domingo) o `null`, y `from` y `until` en `HH:MM` o `null`. Sin ventana sale `null`. Los grupos y las opciones llevan `translations` (solo `name`, idiomas `es` y `en`, doc r5-d07), siempre presente aunque esté vacío. Los archivos exportados antes de estos campos se siguen importando: lo que falta equivale a `null` o `{}`.
- `dietaryTags` de cada producto sale con los códigos del catálogo de etiquetas dietéticas (`GLUTEN`, `LACTOSE`, `NUTS`, `EGG`, `SEAFOOD`, `VEGETARIAN`, `VEGAN`, `SPICY`).
- La exportación es determinista: el mismo menú da el mismo archivo salvo `exportedAt`. Las categorías, los productos, los grupos y las opciones salen ordenados por `sortOrder`, luego nombre y luego id; los idiomas son `es` y `en`.
- Una categoría `HIDDEN` o `ARCHIVED` se exporta con su estado. Se exportan todas las categorías alcanzables, aunque estén vacías.

## Formato CSV

Una fila por producto, UTF-8 con BOM, separador `;`. Al importar se acepta `;` o `,` (se detecta fuera de comillas en la primera fila), con o sin BOM y comillas estándar RFC 4180. Excel en es-CL entrega `;`. Si Excel guardó en otra codificación, el error es `ENCODING` y el mensaje indica guardar como «CSV UTF-8».

| Columna            | Obligatoria | Contenido                                                                                           |
| ------------------ | ----------- | --------------------------------------------------------------------------------------------------- |
| `categoria`        | sí          | Ruta de categorías separada por ` > ` (hasta 3 niveles), por ejemplo `Fondos > Carnes`.             |
| `producto`         | sí          | Nombre del producto.                                                                                |
| `precio`           | sí          | Pesos enteros. Se acepta `9000`, `9.000`, `$9.000`, `$ 9.000` y `9 000`. No se aceptan decimales.   |
| `descripcion`      | no          | Descripción.                                                                                        |
| `estacion`         | no          | Nombre de la estación de preparación. Sin ella se usa `defaultStationId`.                           |
| `tipo`             | no          | `FOOD`, `DRINK`... Si falta se deduce de la estación (una estación de barra da `DRINK`).            |
| `disponible`       | no          | `sí`/`no` (también `1`, `true`, `x`).                                                               |
| `sku`              | no          | Código interno.                                                                                     |
| `etiquetas`        | no          | Etiquetas dietéticas separadas por `\|`.                                                            |
| `imagen`           | no          | URL de una imagen que ya está en el bucket de Sazono (ver "Imágenes").                              |
| `nombre_en`        | no          | Traducción del nombre al inglés.                                                                    |
| `descripcion_en`   | no          | Traducción de la descripción al inglés.                                                             |
| `categoria_en`     | no          | Ruta de categorías en inglés, con la misma cantidad de niveles que `categoria`.                     |
| `estado_categoria` | no          | `ACTIVE`, `HIDDEN` o `ARCHIVED`.                                                                    |
| `modificadores`    | no          | Nombres de grupos de modificadores **que ya existen** en el destino, separados por `\|`.           |

- Los nombres de columna se normalizan (minúsculas, sin tildes, espacios como `_`). Una columna que no se reconoce genera la advertencia `CSV_COLUMN_IGNORED`; una fila con más celdas que la cabecera es el error `CSV_ROW_COLUMNS`.
- Las filas vacías se omiten pero el número de fila que se informa es el real del archivo (la cabecera es la fila 1).
- Todas las filas de la misma ruta de categoría quedan en la misma categoría; las categorías se unen sin distinguir mayúsculas.
- El CSV no puede definir grupos de modificadores nuevos: los resuelve por nombre contra los grupos raíz del destino (`MODIFIER_GROUP_NOT_FOUND` si no existe, `MODIFIER_GROUP_AMBIGUOUS` si hay dos con el mismo nombre). Una categoría sin productos no aparece en el CSV.
- Para que Excel no ejecute fórmulas, al exportar una celda que empieza con `=`, `+`, `-`, `@` o tabulación lleva un apóstrofe delante, y los textos que parecen números (`0123`, `1e5`) salen como `="0123"`. Al importar se deshace ambas cosas.
- Las estaciones que se crean desde un CSV quedan con tipo `OTHER` (el CSV no trae el tipo). Se pueden editar después (doc 10).

## Reglas de la importación

- **Carta nueva en DRAFT** con la siguiente versión de la sucursal (última versión + 1, bajo el mismo bloqueo que usan duplicar y crear carta). El nombre es `name`, o el del archivo más ` (importada)` (` (copia)` al copiar), recortado para no pasar de 120 caracteres. Un CSV sin nombre se llama `Carta importada`. Un idioma por defecto que no sea `es` ni `en` cae a `es` con la advertencia `DEFAULT_LANGUAGE_FALLBACK`.
- **Estaciones.** Se emparejan por nombre sin distinguir mayúsculas, tildes unificadas y espacios recortados. Resolución por estación: `MATCHED` (existe), `CREATE` (no existe y `createMissingStations`), `FALLBACK` (no existe y hay `defaultStationId`, advertencia `STATION_FALLBACK`) o `MISSING` (error `STATION_NOT_FOUND`). Un producto sin estación usa `defaultStationId` o da `STATION_REQUIRED`. Una estación `INACTIVE` del destino se usa igual con la advertencia `STATION_INACTIVE`. El resumen informa `itemsWithoutStation`. `defaultStationId` debe ser una estación `ACTIVE` de la sucursal de destino; si no, 400 `VALIDATION_FAILED` mencionando `defaultStationId`.
- **Grupos de modificadores (JSON).** Se reutiliza un grupo raíz del destino con la misma firma estructural: nombre (sin mayúsculas ni tildes), tipo de selección, mínimo, máximo efectivo (`ONE` vale siempre 1), obligatorio y las opciones con su costo adicional y sus grupos hijos, sin importar el orden. Si hay varios iguales gana el más antiguo. Si no hay, se crea el árbol completo. Un grupo `ONE` se guarda con `maxSelect = 1`. Los grupos idénticos del archivo se crean una sola vez. Un grupo que ningún producto usa se omite (`MODIFIER_GROUP_UNUSED`). Un grupo con el mismo nombre pero otra configuración se crea nuevo y avisa `MODIFIER_GROUP_SIMILAR_EXISTS`. Un producto que repite un grupo lo usa una vez (`ITEM_GROUP_DUPLICATE`). El resumen informa `modifierGroupsCreated` y `modifierGroupsReused` (grupos raíz) y `optionsCreated` (todas las opciones nuevas).
- **Imágenes.** Solo se conserva la URL de un producto si apunta al bucket `menu-media` del mismo proyecto de Supabase, con la forma `<SUPABASE_URL>/storage/v1/object/public/menu-media/menu-items/<uuid>/<archivo>` (archivo de 1 a 120 caracteres `A-Za-z0-9._-`, solo `?v=<dígitos>` como query, sin credenciales ni fragmento, como máximo 2048 caracteres). La URL debe estar en forma canónica y se guarda tal cual, sin reescribirla. Cualquier otra se omite con `IMAGE_URL_NOT_ALLOWED` y el producto se importa sin imagen. Las imágenes de las opciones de modificadores no se copian (`OPTION_IMAGE_SKIPPED`, una advertencia con la cantidad). No se descarga nada: la fila de imagen apunta al mismo archivo, igual que al duplicar (doc 29).
- **Traducciones.** `es` y `en` para categorías, productos, grupos de modificadores y opciones (los grupos y las opciones solo llevan `name`). El idioma se normaliza con la misma regla que las rutas de traducción (doc r5-d07): `EN` o `en-US` cuentan como `en`; si dos claves colapsan al mismo idioma se usa la primera (`TRANSLATION_LOCALE_DUPLICATE`); otros idiomas se omiten (`TRANSLATION_LOCALE_UNSUPPORTED`). Las traducciones de un grupo se escriben solo cuando el grupo se crea; un grupo reutilizado del destino conserva las suyas y no se toca (la firma estructural no incluye traducciones). Un nombre de traducción vacío se ignora, igual que en categorías y productos.
- **Ventanas horarias de categoría.** Cada `availability` pasa por la misma validación que `PATCH /menus/categories/:menuCategoryId/availability` (`normalizeCategoryAvailability`): días únicos de 1 a 7, `from` y `until` juntos en `HH:MM` y distintos, y la ventana debe limitar algo (no vale «todos los días y todo el día»). Una ventana inválida es el error `CATEGORY_AVAILABILITY_INVALID` con su ruta; `null` o ausente deja la categoría sin ventana. El importador guarda la ventana normalizada (días ordenados). La hora se interpreta en la zona horaria del restaurante, que es la misma al copiar entre sucursales.
- **Etiquetas dietéticas.** Cada código se compara sin distinguir mayúsculas contra el catálogo del dominio (`DIETARY_TAGS`); las repetidas se descartan. Un código que no existe es el error `DIETARY_TAG_UNKNOWN` (nunca se pierde una etiqueta de alérgeno en silencio). Se escriben en `menu_items.dietary_tags` igual que al duplicar.
- **Validación.** Los límites son los de la creación manual: nombre de producto 120, descripción 1000, sku 60, categoría 100, grupo y opción 120, estación 80, precio entero de hasta 9 dígitos, costo adicional entero de -999999999 a 999999999, mínimo y máximo de selección hasta 50. Los textos no pueden tener `U+0000` ni otros caracteres de control. Un test compara cada límite con los DTO de creación.
- **Tamaños.** 1 MB por archivo, 500 productos, 150 categorías, 3 niveles de categorías, 100 grupos raíz, 300 grupos y 2000 opciones en total, 200 opciones por grupo, 2001 filas y 30 columnas en CSV. Al pasarse sale `LIMIT_EXCEEDED` (con `what` y `limit`) y el análisis se detiene ahí.

## Informe

```json
{
  "valid": true,
  "format": "json",
  "menuName": "Carta verano (importada)",
  "summary": {
    "categories": 3, "items": 3, "modifierGroupsCreated": 2, "modifierGroupsReused": 0,
    "optionsCreated": 5, "translations": 3, "imagesKept": 0, "imagesDropped": 0,
    "itemsWithoutStation": 0,
    "stations": [{ "name": "Cocina", "resolution": "CREATE", "targetStationId": null, "itemCount": 2 }]
  },
  "errors": [],
  "warnings": [],
  "totalErrors": 0,
  "totalWarnings": 0,
  "truncated": false
}
```

- `valid` es `false` si hay al menos un error. Las advertencias no bloquean.
- `summary.translations` cuenta las filas de traducción que se van a escribir: categorías, productos y los grupos y las opciones que se crean (no las de grupos reutilizados).
- Cada incidencia trae `code`, `message` (español con tildes), `params` (para armar el mensaje en otro idioma) y su ubicación: `path` en JSON (`categories[1].items[3].price`) o `row` y `column` en CSV. `row` cuenta desde 1 con la cabecera.
- Se informan hasta 200 errores y 200 advertencias; `totalErrors` y `totalWarnings` traen el total real y `truncated` avisa que se recortó.
- `targetStationId` es `null` cuando la estación se va a crear.

Códigos de incidencia:

| Código                            | Tipo        | Cuándo                                                                                       |
| --------------------------------- | ----------- | -------------------------------------------------------------------------------------------- |
| `REQUIRED`                        | error       | Falta un dato obligatorio.                                                                   |
| `TYPE_INVALID`                    | error       | El valor no tiene el tipo esperado.                                                          |
| `TEXT_INVALID`                    | error       | Caracteres de control o `U+0000`.                                                            |
| `TOO_LONG`                        | error       | Supera el máximo (`params.max`).                                                             |
| `PRICE_INVALID`                   | error       | Precio no entero, negativo o de más de 9 dígitos.                                            |
| `PRICE_DELTA_INVALID`             | error       | Costo adicional no entero o fuera de rango.                                                  |
| `ENUM_INVALID`                    | error       | Tipo de producto, selección o estado que no existe.                                          |
| `DIETARY_TAG_UNKNOWN`             | error       | Etiqueta dietética inexistente (`params.tag`).                                               |
| `STATION_REQUIRED`                | error       | Producto sin estación y sin `defaultStationId`.                                              |
| `STATION_NOT_FOUND`               | error       | La estación no existe en el destino (`params.station`).                                      |
| `CATEGORY_NAME_DUPLICATE`         | error       | Dos categorías con el mismo nombre en el mismo nivel.                                        |
| `CATEGORY_DEPTH_EXCEEDED`         | error       | Más de 3 niveles de categorías.                                                              |
| `CATEGORY_AVAILABILITY_INVALID`   | error       | La ventana horaria de una categoría no es válida (ruta `...availability`).                   |
| `MODIFIER_DEPTH_EXCEEDED`         | error       | Más de 3 niveles de opciones anidadas.                                                       |
| `MODIFIER_GROUP_KEY_DUPLICATE`    | error       | Clave de grupo repetida (`params.key`).                                                      |
| `MODIFIER_GROUP_KEY_UNKNOWN`      | error       | Un producto usa una clave que no está definida (`params.key`).                               |
| `MODIFIER_GROUP_NOT_FOUND`        | error       | CSV: el grupo no existe en el destino (`params.group`).                                      |
| `MODIFIER_GROUP_AMBIGUOUS`        | error       | CSV: hay dos grupos con ese nombre en el destino (`params.group`).                           |
| `GROUP_SHAPE_INVALID`             | error       | Combinación inválida de tipo de selección, mínimo y máximo.                                  |
| `CSV_ROW_COLUMNS`                 | error       | CSV: fila con más celdas que la cabecera.                                                    |
| `NO_ITEMS`                        | error       | El archivo no trae productos.                                                                |
| `LIMIT_EXCEEDED`                  | error       | Pasa un límite (`params.limit`, `params.what`).                                              |
| `STATION_FALLBACK`                | advertencia | Se usó `defaultStationId` porque la estación no existe.                                      |
| `STATION_INACTIVE`                | advertencia | La estación del destino está inactiva.                                                       |
| `MODIFIER_GROUP_UNUSED`           | advertencia | Grupo del archivo que ningún producto usa; se omite.                                         |
| `MODIFIER_GROUP_SIMILAR_EXISTS`   | advertencia | Existe un grupo con ese nombre pero otra configuración; se crea uno nuevo.                   |
| `ITEM_GROUP_DUPLICATE`            | advertencia | Un producto repite un grupo.                                                                 |
| `IMAGE_URL_NOT_ALLOWED`           | advertencia | La imagen no es del bucket propio; se omite.                                                 |
| `OPTION_IMAGE_SKIPPED`            | advertencia | Opciones con imagen que no se copian (`params.count`).                                       |
| `TRANSLATION_LOCALE_UNSUPPORTED`  | advertencia | Idioma distinto de `es` y `en`.                                                              |
| `TRANSLATION_LOCALE_DUPLICATE`    | advertencia | Dos claves del mismo idioma.                                                                 |
| `ITEM_NAME_DUPLICATE`             | advertencia | Dos productos con el mismo nombre en la misma categoría.                                     |
| `ITEM_PRICE_ZERO`                 | advertencia | Producto con precio 0.                                                                       |
| `DEFAULT_LANGUAGE_FALLBACK`       | advertencia | Idioma de la carta no soportado; se usa `es`.                                                |
| `CSV_COLUMN_IGNORED`              | advertencia | CSV con columnas que no se usan (`params.columns`).                                          |

## Errores HTTP

La tabla general está en el doc 50. Los de este flujo:

| Código                    | Estado | Cuándo                                                                                                           |
| ------------------------- | ------ | ---------------------------------------------------------------------------------------------------------------- |
| `MENU_IMPORT_INVALID_FILE`| 400    | El archivo no se pudo leer. Trae `reason`: `EMPTY`, `JSON`, `CSV_HEADER`, `ENCODING`, `FORMAT` o `VERSION`.      |
| `MENU_IMPORT_INVALID`     | 422    | `POST /menus/import` o `copy-to-branch` con errores. Trae `report` con el informe completo. No se escribe nada. |
| `MENU_IMPORT_CONFLICT`    | 409    | Otra operación cambió datos al mismo tiempo (`P2002` o `P2003`). Se repite la importación.                       |
| `MENU_COPY_SAME_BRANCH`   | 400    | `copy-to-branch` con la misma sucursal de la carta. Para eso está duplicar (doc 29).                             |
| `MENU_NOT_FOUND`          | 404    | La carta no existe.                                                                                              |
| `PAYLOAD_TOO_LARGE`       | 413    | Archivo de más de 1 MB: `El archivo supera 1 MB.`                                                                |
| `VALIDATION_FAILED`       | 400    | Campo del formulario inválido (`branchId`, `createMissingStations`, `defaultStationId`...).                      |
| `RATE_LIMITED`            | 429    | Se pasó el límite de la ruta.                                                                                    |
| `BRANCH_INACTIVE`         | 403    | La sucursal de destino está desactivada.                                                                         |
| `RESTAURANT_INACTIVE`     | 401    | El restaurante está desactivado.                                                                                 |

Sin rol `ADMIN` en la sucursal (o en la de destino) responde 403. Los roles se revisan antes de leer el archivo, y en `copy-to-branch` el error de misma sucursal solo se informa a quien es `ADMIN` de la carta.

## Cómo se escribe

Todo ocurre en una sola transacción de hasta 30 segundos, con un `createMany` por tabla y por nivel (sin una sentencia por fila), así que el costo no crece con la cantidad de filas. En el peor caso son unas 20 sentencias:

1. Si hay estaciones por crear: bloqueo `menu-import-stations:<branchId>`, se vuelven a leer las estaciones de la sucursal (si alguna apareció mientras tanto se usa esa) y un `createMany`.
2. Grupos y opciones por nivel: grupos nivel 1, opciones nivel 1, grupos nivel 2, opciones nivel 2, grupos nivel 3, opciones nivel 3.
3. Número de versión (`menu-version:<branchId>`, el mismo bloqueo que duplicar) justo antes de crear la carta.
4. Categorías (con su `availability`), productos (con sus `dietaryTags`), imágenes, vínculos producto a grupo y traducciones de categorías, productos, grupos y opciones (`skipDuplicates`, en bloques de hasta 5000 filas para quedar bajo el máximo de parámetros de PostgreSQL; una carta normal usa un solo bloque).
5. Fila de auditoría.

La respuesta se arma desde el plan, sin volver a leer la base. Medido contra la base de QA (unos 215 ms por consulta): importar una carta de 44 productos que reutiliza sus grupos ejecuta 13 sentencias dentro de la transacción (unos 2,9 s en total); con grupos de tres niveles nuevos y una estación nueva el peor caso son 20 sentencias (4 a 5 s). La vista previa hace 3 lecturas.

Auditoría (doc 55): `MENU_IMPORTED` o `MENU_COPIED_TO_BRANCH`, con la sucursal de destino, `entityType: Menu`, `after` con estado, nombre, versión, cantidades, `groupsCreated`, `groupsReused`, `stationsCreated` (hasta 50 nombres), `imagesDropped` y `format` y `fileBytes` (importar) o `sourceMenuId`, `sourceBranchId`, `sourceName` y `sourceStatus` en `before` (copiar). Las previews y las exportaciones no se auditan; quedan en el log del servicio.

## Seguridad

- El archivo se decodifica como UTF-8 estricto; el formato se decide por el primer carácter (`{` o `[` es JSON, otra cosa es CSV).
- El análisis nunca lanza por el contenido: un archivo hostil (valores nulos, tipos cruzados, claves `__proto__`, anidación enorme, textos de 1 MB, `U+0000`) produce un informe, no un error 500.
- Las URL de imagen se validan por origen y ruta exactos; no hay descargas ni solicitudes salientes.
- Los multipart aceptan un archivo, 6 campos y 7 partes.

## Cambiar precios en una planilla

1. `GET /menus/:menuId/export?format=csv` y abrirlo en Excel (UTF-8).
2. Editar la columna `precio` (puede quedar con puntos de miles).
3. `POST /menus/import/preview` con el archivo, revisar el informe y luego `POST /menus/import` con el mismo archivo.
4. Revisar la carta nueva en `DRAFT` y publicarla (doc 10); la anterior queda `ARCHIVED`.

El CSV reutiliza las estaciones y los grupos de modificadores que ya existen por nombre, así que no duplica nada.

## Pendientes y límites conocidos

- Decisión del dueño: hoy solo `ADMIN` exporta e importa. Si los supervisores también deben exportar, se agrega `SUPERVISOR` a los roles de `ExportMenuService`.
- Decisión del dueño: las estaciones creadas desde un CSV quedan en `OTHER`. Se podría deducir el tipo del nombre (por ejemplo «Barra»), pero adivinar sería peor que editarlo después.
- Dos importaciones simultáneas del mismo archivo a la misma sucursal crean cada una su propia copia de los grupos de modificadores, porque la reutilización se decide antes de la transacción. Las estaciones y las versiones sí quedan bien. Los grupos repetidos son inofensivos y el más antiguo gana en la siguiente importación.
- Las imágenes de las opciones de modificadores no se copian (`OPTION_IMAGE_SKIPPED`).
- El CSV no lleva ventanas horarias de categoría ni traducciones de modificadores (solo el JSON y la copia entre sucursales). Al importar un CSV las categorías quedan sin ventana.
- Una carta exportada con la fase 1 (sin `availability` ni `translations` en grupos) se importa sin esos datos; no hay forma de recuperarlos del archivo.
- La advertencia `MODIFIER_TRANSLATIONS_NOT_COPIED`, reservada durante la fase 1, se retiró del catálogo: ya no hay traducciones de modificadores que se pierdan al crear grupos nuevos. Sí se ignoran las del archivo cuando el grupo se reutiliza (el destino conserva las suyas).
- Un menú de 500 productos con textos muy largos puede exportar más de 1 MB en JSON y no se podría importar de vuelta; en ese caso se puede dividir el archivo o usar `copy-to-branch`, que no pasa por el archivo.
