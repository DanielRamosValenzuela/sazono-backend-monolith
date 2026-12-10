# Sazono Backend Monolith - Docs

## Orden recomendado

1. [01 Product Context Backend](01-product-context-backend.md)
2. [02 Backend Architecture](02-backend-architecture.md)
3. [03 Backend AI Context](03-backend-ai-context.md)
4. [04 Implementation Plan](04-implementation-plan.md)
5. [05 Auth and Restaurant Bootstrap](05-auth-and-restaurant-bootstrap.md)
6. [06 API Curl Examples](06-api-curl-examples.md)
7. [07 Staff Management](07-staff-management.md)
8. [08 Floor and Table Sessions](08-floor-and-table-sessions.md)
9. [09 Billing and Manual Table Close](09-billing-and-manual-table-close.md)
10. [10 Menus and Preparation Stations](10-menus-and-preparation-stations.md)
11. [11 Orders and Kitchen](11-orders-and-kitchen.md)
12. [12 Payments](12-payments.md)
13. [13 Payments Split and Resolution](13-payments-split-and-resolution.md)
14. [14 Platform Admin and Analytics](14-platform-admin-and-analytics.md)
15. [15 Branch Access, Waiter Permissions and Stations](15-branch-access-and-waiter-permissions.md)
16. [16 Leads and Restaurant Search](16-leads-and-restaurant-search.md)
17. [17 Modificadores, Cocina Expedita y Notificaciones](17-modificadores-cocina-expedita-y-notificaciones.md)
18. [18 Asignación Formal de Mesas](18-asignacion-formal-de-mesas.md)
19. [19 Notificaciones Push y Login por PIN](19-notificaciones-push-y-login-por-pin.md)
20. [20 Comensales por Sesión y Zonas de Mesas](20-comensales-y-zonas-de-mesa.md)
21. [21 Integración de Mercado Pago](21-mercado-pago-integracion.md)
22. [22 Integración de Transbank Webpay Plus Mall](22-transbank-webpay-integracion.md)
23. [23 Arquitectura Multi-Proveedor de Pago](23-arquitectura-multi-proveedor-de-pago.md)
24. [24 Pagos: Visión General](24-pagos-vision-general.md)
25. [25 Migración de Mercado Pago a Orders API](25-migracion-mercado-pago-orders-api.md)
26. [26 Mesas virtuales (pedidos sin mesa física)](26-pedidos-de-mostrador-mesa-virtual.md)
27. [27 Reportería M1: medio de pago y cierre por comanda](27-reporteria-m1.md)
28. [28 Reportería M2: jerarquía de ventas por categoría](28-reporteria-m2-jerarquia.md)
29. [29 Versiones de carta: duplicar, renombrar y eliminar](29-versiones-de-carta.md)
30. [30 Reportería: filtros libres, detalle de comanda y opciones de filtro](30-reporteria-filtros.md)
31. [31 Estudio de velocidad del backend: mediciones, diagnóstico y plan](31-estudio-de-velocidad.md)
32. [32 Reembolsos (M4): contrato de API, reglas y efectos en los reportes](32-reembolsos.md)
33. [33 Reportería M3: ventas por medio, mesero, hora, propinas, cuentas abiertas y KPIs](33-reporteria-m3.md)
35. [35 Reembolsos por pasarela (M6)](35-reembolsos-por-pasarela.md)
37. [37 Proveedor de boleta electrónica (investigación y recomendación)](37-proveedor-boleta-electronica.md)
38. [38 Descuentos (M8a): contrato](38-descuentos.md)
39. [39 Caja y arqueo (M8b)](39-caja-y-arqueo.md)
40. [40 Reembolso por producto (M8c)](40-reembolso-por-item.md)
41. [41 Opciones anidadas (contrato backend)](41-opciones-anidadas.md)
43. [43 Integración OpenFactura (investigación)](43-openfactura-integracion.md)
44. [44 Servicio DTE propio vs proveedor](44-servicio-dte-propio.md)
45. [45 Documentos tributarios con OpenFactura: contrato y runbook](45-openfactura.md)
46. [46 Sonido de avisos opcional (por dispositivo)](46-sonido-de-avisos.md)
48. [48 Impresión de comandas: contrato y runbook (backend, hitos P0 a P3)](48-impresion-contrato.md)
49. [49 Terminal de pago con tarjeta: contrato y runbook](49-terminal-de-pago-contrato.md)
50. [50 Contrato de errores HTTP](50-contrato-de-errores-http.md)
55. [55 Operación, seguridad e infraestructura del backend](55-operacion-seguridad-e-infraestructura.md)
56. [56 Migración de endurecimiento de la auditoría](56-migracion-endurecimiento-auditoria.md)
57. [57 Migración de las funciones de la ronda 5](57-migracion-funciones-ronda-5.md)
58. [58 Ajustes de plataforma editables por el super admin](58-ajustes-de-plataforma.md)
59. [59 Roles de plataforma (OWNER y SUPPORT)](59-roles-de-plataforma.md)
60. [60 Soporte: "Ver como" (sesión de solo lectura)](60-soporte-ver-como.md)
61. [61 Equipo de plataforma (alta, roles y desactivación)](61-equipo-de-plataforma.md)
62. [62 Importar, exportar y copiar cartas entre sucursales](62-importar-exportar-cartas.md)
63. [63 Reinicio de acceso de emergencia (solo propietarios)](63-reinicio-de-acceso-de-emergencia.md)
64. [64 Teléfono de contacto del restaurante](64-telefono-de-contacto-del-restaurante.md)
65. [65 Endurecimiento de seguridad, paquete 1](65-endurecimiento-de-seguridad-paquete-1.md)
66. [66 Endurecimiento de seguridad: dinero, Webpay y límites del QR (paquete 2)](66-endurecimiento-de-seguridad-paquete-2-dinero.md)
67. [67 Endurecimiento de seguridad: producción estricta y reembolsos (paquetes 3 y 4)](67-endurecimiento-de-seguridad-paquete-3-4.md)

Nota: los números 34, 36, 42 y 47 no existen en esta carpeta: son documentos de diseño del repositorio raíz (estado de cuenta mensual, preparación tributaria, combos y análisis de confirmaciones de UX). El contrato implementado de los estados de cuenta mensuales de plataforma, incluida la reemisión, está en el doc 14.

Nota: dentro del bloque de pagos (12, 13, 21, 22, 23), lee primero el doc 24
aunque quede numerado al final — es el mapa completo (flujos de dinero, por
que hay dos pasarelas, que esta activo por configuracion, matriz de
capacidad) antes de entrar al detalle de cada uno. Quedo con el numero 24
porque se agrego despues, no por orden de lectura.

## Documentos de la ronda 5 (sin número)

Llevan el prefijo `r5-` y la clave de la función (D01 a D19) en vez de un número; otros documentos los enlazan con ese nombre.

- [Horarios de atención y ventanas horarias por categoría (r5-d01)](r5-d01-horarios.md)
- [Avisos entre roles y canal en vivo de sucursal (r5-d02)](r5-d02-avisos-entre-roles.md)
- [Correo transaccional: aviso de lead y recuperación de contraseña (r5-d09)](r5-d09-correo-transaccional.md)

## Objetivo

Estos documentos existen para que una IA que trabaje en backend tenga el contexto de dominio, estados, restricciones y arquitectura que realmente necesita para implementar el sistema sin extrapolar reglas desde el frontend.
