# 59 Roles de plataforma (OWNER y SUPPORT)

Hasta la ronda 6 todo `platform_admin` activo podía hacerlo todo. Desde la ronda 7 cada administrador de plataforma tiene un rol:

- **OWNER**: el dueño de Sazono. Puede todo lo que podía antes.
- **SUPPORT**: mesa de ayuda de solo lectura. Ve restaurantes, leads, ajustes y estado del sistema. No cambia restaurantes, no cambia el estado de los leads, no cambia ajustes y no ve ni toca dinero.

Estado: **código y migración listos, sin aplicar en QA** (la migración `20261209120000_platform_admin_role` pide el OK del dueño antes de aplicarse).

## Decisiones

1. **Es un rol dentro de `platform_admin`, no un `profileType` nuevo.** `LoginProfileType` sigue siendo `platform_admin` o `staff`; el rol vive en `platform_admins.role`.
2. **El default es OWNER.** Todas las filas existentes pasan a OWNER al migrar, así que nadie pierde acceso. SUPPORT se asigna a mano.
3. **La base manda, no el token.** El access token puede vivir hasta 8 h, así que el claim `platformRole` es solo informativo (la interfaz lo usa para mostrar u ocultar botones). Cada ruta restringida a OWNER vuelve a leer `platform_admins` (estado `ACTIVE` y rol `OWNER`); un token con `platformRole: OWNER` de alguien ya degradado o desactivado recibe 403.
4. **Los estados de cuenta son solo OWNER, también las lecturas.** Son información comercial y financiera (comisión, montos por sucursal, medios de pago). SUPPORT no los ve.
5. **El cambio de estado de un lead (`PATCH /leads/:leadId`) es solo OWNER.** SUPPORT ve los leads y su resumen, pero no los modifica (decisión del dueño, 2026-12-09; antes estaba abierto).
6. **Los tokens anteriores a la función siguen sirviendo.** Un token sin `platformRole` lee igual que antes; en las rutas OWNER no importa el claim porque se mira la base. Al renovar (`/auth/refresh`) o iniciar sesión, el token nuevo ya trae el rol actual de la base.

## Modelo y migración

- `enum PlatformRole { OWNER SUPPORT }` y `PlatformAdmin.role PlatformRole @default(OWNER) @map("role")` en `prisma/schema.prisma`.
- `prisma/migrations/20261209120000_platform_admin_role/migration.sql`, escrita a mano e idempotente:

```sql
DO $$ BEGIN
  CREATE TYPE "PlatformRole" AS ENUM ('OWNER', 'SUPPORT');
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

ALTER TABLE "platform_admins" ADD COLUMN IF NOT EXISTS "role" "PlatformRole" NOT NULL DEFAULT 'OWNER';
```

- Verificación hecha en PGlite en memoria, con un `auth.users` mínimo (la tabla tiene FK a esa tabla de Supabase): la fila existente quedó OWNER, una segunda aplicación y una tercera dentro de `BEGIN/COMMIT` no cambian nada, una fila nueva sin rol queda OWNER, SUPPORT se acepta, un valor fuera del enum se rechaza y la columna es `NOT NULL` con default `OWNER`. No se aplicó a ninguna base real.
- Revertir (solo después de volver al código anterior): `ALTER TABLE platform_admins DROP COLUMN role; DROP TYPE "PlatformRole";`.

### Orden de despliegue

**Aplicar la migración antes de desplegar este código.** El cliente de Prisma ahora incluye `role` en cada lectura de `platform_admins` (`findMany` del login y de `/auth/me`, `findFirst` de las guardas); sin la columna, el login de administradores de plataforma falla con error de base de datos. En el orden inverso (migración primero) no pasa nada: la columna nueva tiene default y el código viejo no la lee.

Aplicarla en QA exige el OK del dueño (`prisma migrate deploy`, previa copia o rama de Supabase).

## Token y `/auth/me`

- `JwtPayload.platformRole?: 'OWNER' | 'SUPPORT'`. Lo ponen `login`, `refresh` y `changePassword` solo en perfiles de plataforma (los de staff no lo llevan). `refresh` y `changePassword` toman el rol de la base (`getCurrentUser`), no del token presentado, así que un cambio de rol se propaga al renovar.
- `GET /auth/me` y la respuesta de login, refresh y cambio de contraseña incluyen `user.platformRole` en perfiles de plataforma (`AuthenticatedProfileDto.platformRole`, opcional; ausente en staff).
- El PIN login es solo de staff y no cambia.

## Autorización

- `RequirePlatformOwner()` (`modules/auth/decorators/require-platform-owner.decorator.ts`) agrega `PlatformOwnerGuard` a la ruta o a la clase.
- `PlatformOwnerGuard` (`modules/auth/guards/platform-owner.guard.ts`) pregunta a `PlatformAccessService.isActiveOwner(user)` y, si no es propietario activo, lanza 403:

```json
{ "statusCode": 403, "error": "Forbidden", "code": "PLATFORM_OWNER_REQUIRED",
  "message": "Esta acción solo la puede hacer un administrador de plataforma con rol propietario." }
```

- `PlatformAccessService` (`common/platform-access/`, módulo `@Global`, registrado en `AppModule` junto a `BranchAccessModule`): busca `platformAdmin.findFirst({ id: profileId, authUserId: sub })` y exige `status = ACTIVE` y `role = OWNER`. Caché de 20 s por administrador sobre `CACHE_STORE` (mismo patrón y TTL que el acceso de staff; incluye los "no" y deduplica consultas simultáneas). La caché es por proceso: tras cambiar un rol por SQL, cada instancia lo nota en hasta 20 s. `invalidate(profileId)` la limpia para quien cambie roles desde código (los endpoints de gestión de administradores deben llamarlo).
- Al ser global, la guarda se resuelve en cualquier módulo sin agregarla a sus `providers`.
- **Orden de las guardas:** `JwtAuthGuard`, `ProfileTypeGuard` y después `PlatformOwnerGuard`. Los decoradores se aplican de abajo hacia arriba, así que `@RequirePlatformOwner()` va **arriba** de `@UseGuards(JwtAuthGuard, ProfileTypeGuard)`. `common/http/controller-contracts.spec.ts` falla si alguien lo pone en otro orden, lo repite o lo usa en una ruta que no es de `platform_admin`.
- `PlatformSettingsService.assertActiveAdmin` (defensa en profundidad dentro de la transacción de escritura de ajustes, sin caché) ahora también exige `OWNER`: un administrador inactivo o inexistente sigue dando 403 `PLATFORM_ADMIN_INACTIVE`, y uno activo que no es OWNER da 403 `PLATFORM_OWNER_REQUIRED`.

## Matriz por endpoint (todas exigen `platform_admin`)

| Endpoint | OWNER | SUPPORT |
|---|---|---|
| `GET /restaurants`, `GET /restaurants/platform-metrics`, `GET /restaurants/:restaurantId` | sí | sí (lectura; el detalle incluye correos del staff, RUT y comisión) |
| `PATCH /restaurants/:restaurantId` | sí | no (403 `PLATFORM_OWNER_REQUIRED`) |
| `POST /restaurants/bootstrap` | sí | no (403 `PLATFORM_OWNER_REQUIRED`) |
| `GET /leads`, `GET /leads/summary` | sí | sí |
| `PATCH /leads/:leadId` (cambiar estado) | sí | no (403 `PLATFORM_OWNER_REQUIRED`) |
| `GET /platform/settings`, `GET /platform/settings/history` | sí | sí |
| `PATCH /platform/settings` | sí | no (403 `PLATFORM_OWNER_REQUIRED`) |
| `GET /platform/system-status` | sí | sí |
| `GET /platform/statements`, `.../export`, `.../:restaurantId` | sí | no (403 `PLATFORM_OWNER_REQUIRED`) |
| `POST /platform/statements/:period/finalize`, `POST .../:restaurantId/:period/reissue`, `PATCH .../:restaurantId/:period` | sí | no (403 `PLATFORM_OWNER_REQUIRED`) |

Sin cambios: `GET /restaurants/search`, `GET /restaurants/by-slug/:slug` y `POST /leads` son públicos; las rutas de staff siguen cerradas a cualquier `platform_admin` (`ProfileTypeGuard`).

## Cómo se asigna un rol

Un propietario lo hace por API (o desde la pantalla `/admin/platform-team`), ver [61 Equipo de plataforma](61-equipo-de-plataforma.md): `PATCH /platform/admins/:adminId` con `{ "role": "SUPPORT" }` o `{ "role": "OWNER" }`. Las reglas (no cambiarse a sí mismo, siempre queda un propietario activo), la revocación de sesiones, la limpieza de la caché de la guarda y la auditoría están en ese documento.

Para el primer propietario y para emergencias (por ejemplo, si la plataforma quedara sin ningún `OWNER` activo y nadie pudiera usar la API), sigue sirviendo el SQL directo en la base (o el editor de Supabase):

```sql
UPDATE platform_admins SET role = 'SUPPORT' WHERE id = '<id del administrador>';
UPDATE platform_admins SET role = 'OWNER' WHERE id = '<id del administrador>';
SELECT id, first_name, last_name, status, role FROM platform_admins;
```

Efecto: las rutas OWNER lo notan en hasta 20 s por instancia; el claim del token y `user.platformRole` se actualizan en el próximo `refresh` o login (la interfaz puede mostrar el rol viejo hasta entonces, pero el backend ya aplica el nuevo). Cuidado con dejar a la plataforma sin ningún OWNER activo: nadie podría cambiar ajustes ni cerrar estados de cuenta, y habría que volver a promover a alguien con SQL.

Crear la cuenta de un SUPPORT ya no es manual: `POST /platform/admins` crea la identidad y la fila `platform_admins` (`ACTIVE`, `SUPPORT`) de una vez. Lo único que sigue siendo manual es el primer `OWNER`.

## Pruebas

- `common/platform-access/platform-access.service.spec.ts`: OWNER activo, SUPPORT, desactivado, invitado, inexistente, el claim del token se ignora, perfiles de staff sin tocar la base, caché y vencimiento, degradación tras vencer la caché y tras `invalidate`, administradores independientes y consulta fallida sin cachear.
- `modules/auth/guards/platform-owner.guard.spec.ts`: permite, rechaza SUPPORT, rechaza un token OWNER con la base en contra y rechaza sin usuario.
- `modules/auth/auth.service.sessions.spec.ts` (bloque `platform role`): login con OWNER y SUPPORT en ambos tokens y en el perfil, sin claim en staff, refresh con el rol de la base (también desde un token antiguo sin claim), cambio de contraseña y `getCurrentUser`.
- `modules/platform-settings/application/platform-settings.service.spec.ts`: `assertActiveAdmin` con administrador desactivado y con SUPPORT.
- `common/http/controller-contracts.spec.ts` (bloque `platform roles`): la lista exacta de rutas solo OWNER y el orden de las guardas.
- `test/app.e2e-spec.ts` (bloque `roles de plataforma`): SUPPORT lee restaurantes, ajustes, estado y leads (200); SUPPORT recibe 403 `PLATFORM_OWNER_REQUIRED` al cambiar el estado de un lead, al cambiar ajustes, en los cinco tipos de ruta de estados de cuenta, al editar y al crear restaurantes sin escribir nada; OWNER pasa las guardas; un token antiguo sin claim lee; la base manda en ambos sentidos (degradado y ascendido); desactivado o inexistente da 403; sin token da 401 antes de llegar a la guarda.

## Fuera de alcance

- Las sesiones de soporte o "ver como restaurante" se construyen aparte. La gestión de administradores (alta, cambio de rol, desactivación) ya existe y está en el doc 61: llama a `PlatformAccessService.invalidate(profileId)` y revoca las sesiones de refresh y de soporte al desactivar o degradar.
- Ocultar `platformFeeBps` o los correos del detalle de restaurante a SUPPORT: hoy los ve (decisión de producto pendiente).
