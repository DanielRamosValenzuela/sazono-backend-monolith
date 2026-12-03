# Sazono Backend Monolith

Backend principal de Sazono construido con NestJS.

## Arquitectura

- monolito modular
- orientado a dominio
- hexagonal selectiva en bordes como pagos e integraciones externas

## Estructura inicial

```text
src/
  common/
    enums/
  modules/
    restaurants/
    branches/
    staff/
    menus/
    floor/
    orders/
    kitchen/
    billing/
    payments/
```

## Documentacion

- [Backend docs](./docs/README.md)

## Scripts

```bash
npm run start:dev      # API en http://localhost:8080/api/v1 (PORT del .env)
npm run test           # tests unitarios (jest, sin base de datos)
npm run test:e2e       # integracion HTTP con supertest y PrismaService simulado (sin base de datos)
npm run lint           # eslint sin modificar archivos
npm run lint:fix       # eslint --fix
npm run db:drift       # compara prisma/schema.prisma con la base (solo lectura)
```

El backend corre desde `dist/`: tras cambios, `npm run build` y reiniciar.
