# Branches Module

Responsable de sucursales y reglas configurables por sucursal.

## Propina sugerida

`BranchSettings` no declara las columnas de propina en `schema.prisma`: `BranchTipConfigService` las lee y escribe con SQL directo (`tip_default_percent smallint`, `tip_presets smallint[]`) y primero comprueba en `information_schema` que existan. Mientras la migración no esté aplicada, `GET /branches`, `PATCH /branches/:id` y `GET /qr/tables/:token/payment-config` omiten `tipDefaultPercent` y `tipPresets`, y guardarlos responde `503 TIP_CONFIG_UNAVAILABLE`. Con la migración aplicada, el panel de sucursal (ADMIN) guarda un porcentaje por defecto (0 a 30) y de 1 a 6 botones (0 a 30, distintos); el pago QR los lee desde `payment-config`.

```sql
ALTER TABLE branch_settings ADD COLUMN IF NOT EXISTS tip_default_percent smallint NOT NULL DEFAULT 0;
ALTER TABLE branch_settings ADD COLUMN IF NOT EXISTS tip_presets smallint[] NOT NULL DEFAULT '{0,5,10}';
```
