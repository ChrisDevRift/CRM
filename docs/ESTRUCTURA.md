# Luxury CRM — estructura, decisiones y pendientes

Documento para **retomar el proyecto en otro chat**. Lo ideal es adjuntar este archivo, el `README.md` y el
**Documento maestro** (`Luxury-CRM-Documento-Maestro.docx`, v2.2), decir qué fase sigue y pegar solo los archivos
que se vayan a tocar.

Estado al **7 de noviembre de 2026**: fases 0 a 6 construidas; **4.5** (voucher regenerable), **9.1** (Panel de inicio)
y **9.2** (Stripe de solo lectura) entregadas. Falta probar en línea las fases 2, 4.5, 5, 6 y 9.2. Siguiente: pruebas en
línea y Fase 7 (WhatsApp, ver `docs/WHATSAPP-PREGUNTAS.md`). La hoja de operación (8A) y 9.3 a 9.5 están en pausa hasta que
el cliente las pida.

Documentos de apoyo en `docs/`: `AGENCIAS-Y-CLIENTES-FIELES.md` (fases 10 y 11), `TELEGRAM.md` (Fase 5),
`VOUCHER-Y-OPERACION.md` (4.5 y 8A), `WHATSAPP-PREGUNTAS.md` (Fase 7).

---

## 1. Mapa de archivos

```
Luxury-CRM/
├── README.md                      cómo correrlo, desplegarlo y operarlo
├── docs/                          este archivo y los documentos de apoyo
├── package.json                   workspaces: api, panel
│
├── api/                           Worker de Cloudflare (Hono) + D1 "crm-db"
│   ├── wrangler.toml              config de PRODUCCIÓN: binding D1 "DB", vars, ruta crm-api.<dominio>, cron cada minuto.
│   │                              El binding R2 (VOUCHERS) está COMENTADO y ya no hace falta para vouchers.
│   ├── .dev.vars                  (local, no se sube) secretos y overrides locales
│   ├── migrations/
│   │   ├── 0001_init.sql          zona, vehiculo, cliente, cupon, reserva, log_notificacion (sin uso), usuario
│   │   ├── 0002_sesiones.sql      sesion
│   │   ├── 0003_reserva_vuelos.sql   reserva.vuelo, vuelo_regreso
│   │   ├── 0004_*.sql             ancla, anclas en reserva, fuente, duracion_min, reserva_evento (historial)
│   │   ├── 0005_login_throttle.sql   intento_login
│   │   ├── 0006_anclas_detalle.sql   ancla.codigo/zona_id/tipo/nombre_en/lat/lng
│   │   ├── 0007_cupones.sql       cupon.notas, cupon_regla, cupones semilla                      (Fase 0)
│   │   ├── 0008_usuarios_permisos.sql   admin único, usuario_permiso, actividad                  (Fase 1)
│   │   ├── 0009_productos.sql     producto_categoria, producto, reserva_item, movimiento_inventario (Fase 2)
│   │   ├── 0010_configuracion.sql configuracion, configuracion_historial                         (Fase 3)
│   │   ├── 0011_notificaciones.sql   notificacion (cola y registro) con índice único             (Fase 4A)
│   │   ├── 0012_comentarios.sql   comentario                                                     (Fase 4B)
│   │   ├── 0013_telegram.sql      telegram_enlace, telegram_codigo                               (Fase 5)
│   │   ├── 0014_telegram_grupos.sql  telegram_grupo, telegram_tema, telegram_alerta              (Fase 5)
│   │   ├── 0015_estado_cliente.sql   reserva.estado_token (índice único)                         (Fase 6)
│   │   └── 0016_voucher_desglose.sql reserva.precio_servicio, paradas_ida, paradas_regreso, notas_cliente (4.5)
│   ├── scripts/
│   │   ├── create-admin.mjs       crea o recupera al admin → crear-usuario.sql
│   │   ├── sync-anclas.mjs        zoneAnchors.json del sitio → anclas.sql
│   │   └── import-sheet.mjs       TSV/CSV del Google Sheet → POST /reservas (idempotente)
│   └── src/
│       ├── index.ts               app Hono: config cada 30 s, CORS con credenciales, rutas y cron
│       ├── types.ts               tipo Bindings
│       ├── lib/
│       │   ├── crypto.ts, auth.ts, service-auth.ts, throttle.ts, password.ts   sesión, token de servicio, límites
│       │   ├── permisos.ts        catálogo de permisos (módulos reservas, clientes, cupones, productos, configuracion,
│       │   │                      notificaciones, comentarios, panel, pagos) y plantillas
│       │   ├── actividad.ts       auditoría (tabla actividad)
│       │   ├── codigo.ts, normalizacion.ts, moneda.ts   códigos LTR-…, payload del worker → vocabulario del CRM, conversión
│       │   ├── items.ts           consumibles de una reserva
│       │   ├── config.ts          catálogo de ajustes (clave, tipo, rango, defecto); la base solo guarda cambios; caché 30 s
│       │   ├── correos.ts         plantillas de correo (es/en) con botón de voucher y de estado
│       │   ├── notificaciones.ts  cola, envío con Resend, reintentos, cron
│       │   ├── comentarios.ts, resena-html.ts   solicitud y página de opinión
│       │   ├── estado-cliente.ts, estado-html.ts   consulta de estado del cliente
│       │   ├── voucher-datos.ts   datos del voucher (4.5): reglas, caducidad y urlVoucher(token, idioma)
│       │   └── telegram.ts, telegram-comandos.ts, telegram-alertas.ts   bot interno
│       └── routes/
│           ├── auth.ts            login, logout, /auth/me, cambio de contraseña
│           ├── reservas.ts        POST /reservas (token de servicio, upsert por código), GET lista y detalle
│           ├── gestion.ts         creación manual, sugerir precio, historial, PATCH, GET /catalogos
│           ├── items.ts           consumibles de una reserva
│           ├── clientes.ts        lista, ficha, edición
│           ├── cupones.ts, productos.ts, usuarios.ts, config.ts, consulta.ts
│           ├── notificaciones.ts, comentarios.ts, resena.ts   /r/:token público
│           ├── telegram.ts        webhook (secreto), estado, códigos de vinculación
│           ├── estado.ts          /estado, /e/:token, /estado/api; /e/:token/voucher redirige al sitio
│           ├── voucher.ts         POST /voucher/datos (servicio) y GET /reservas/:id/voucher-enlace (sesión)     (4.5)
│           └── panel.ts           GET /panel/resumen y GET /panel/stripe                                          (9.1, 9.2)
│
└── panel/                         Astro SSR (adapter Cloudflare) → Pages "crm-panel". Los datos se piden desde el navegador.
    └── src/
        ├── layouts/               Layout.astro (tokens claro/oscuro), AppLayout.astro (menú, sesión, permisos en el menú)
        ├── lib/                   api.ts, labels.ts, reservaForm.ts, aviso.ts (modal de confirmación de guardado)
        ├── components/            ReservaForm, CuponForm, UsuarioForm, ProductoForm
        └── pages/
            ├── index.astro        PANEL DE INICIO: tarjetas, ingresos, gráfica, próximos, atención, cupones, sistema, Stripe
            ├── login.astro, mi-cuenta.astro (incluye vinculación de Telegram), actividad.astro
            ├── reservas/          lista, nueva, [id] (detalle, consumibles, botón Voucher), [id]/editar
            ├── clientes/, cupones/, usuarios/, productos/, abastecimiento.astro
            ├── configuracion.astro, notificaciones.astro, comentarios.astro
```

**Fuera del repo** (se mantienen a mano):
- **Worker de pagos** (y su copia de pruebas), en el editor del dashboard de Cloudflare. Rutas: `/process-payment`,
  `/send-to-sheet`, `/validate-coupon`, `/page-coupon`, `/calculate-price`, `/check-payment`, `/config`, `/stripe-webhook`,
  `/webhook`, rutas de administración, **`/voucher-datos` (4.5)** y **`/stripe/resumen` (9.2)**.
- **Apps Script / Google Sheet**: siguen guardando reservas y mandando correos hasta el hito de lanzamiento.
- **Sitio** (repo LuxuryPage): `zoneAnchors.json`, `public/scripts/booking/pdf.js` (generador del voucher),
  `src/components/VoucherPage.astro`, `src/pages/voucher.astro` y `src/pages/es/voucher.astro`.

---

## 2. Modelo de datos (D1)

| Tabla | Qué guarda |
|---|---|
| `zona`, `vehiculo`, `ancla` | catálogos (zonas de precio, tipos de vehículo, lugares del sitio) |
| `cliente` | nombre, email opcional y único, teléfono, idioma, notas internas |
| `reserva` | cotización **y** venta (`es_venta`); ver campos clave abajo |
| `reserva_evento` | historial de cambios (quién, qué, cuándo) |
| `reserva_item`, `producto`, `producto_categoria`, `movimiento_inventario` | consumibles y su abastecimiento |
| `cupon`, `cupon_regla` | cupones con reglas de dónde aparecen y dónde se aceptan |
| `usuario`, `sesion`, `usuario_permiso`, `actividad`, `intento_login` | acceso, permisos y auditoría |
| `configuracion`, `configuracion_historial` | solo los ajustes que alguien cambió |
| `notificacion` | cola y registro de correos/avisos (único por reserva, evento, canal y destinatario) |
| `comentario` | comentarios verificados, uno por reserva |
| `telegram_enlace`, `telegram_codigo`, `telegram_grupo`, `telegram_tema`, `telegram_alerta` | bot interno |
| `log_notificacion` | **sin uso** (reemplazada por `notificacion`) |

Campos clave de `reserva`: `codigo` (único), `estado` (`cotizacion_pendiente | cotizacion_respondida | confirmada |
completada | cancelada`), `tipo_viaje`, `vehiculo_id`, `fecha_servicio`, `hora_servicio`, `monto` + `moneda` (se lee del
sufijo del precio total), `metodo_pago`, `estado_pago`, `referencia_pago_externa`, `fuente` (`web | manual | importada |
chatbot`), `estado_token` (enlace de estado/voucher), y desde la 4.5: `precio_servicio`, `descuento_pct`, `paradas_ida`,
`paradas_regreso`, `notas_cliente` (las `notas` son internas y **nunca** salen al voucher).

Códigos: `LTR-XXXXXX` directa; `LTR-XXXXXX-OODD` con landing (ids de anclas en base 32); `CHAT-XXXXXX` chatbot;
`LTR-M?????` manual. Los ids de `zoneAnchors.json` nunca se reasignan.

---

## 3. Endpoints de la API

| Método y ruta | Acceso | Qué hace |
|---|---|---|
| `GET /`, `GET /health` | público | estado del Worker y de D1 |
| `/auth/*` | mixto | login, logout, `/auth/me` (con permisos), cambio de contraseña |
| `POST /reservas` | token de servicio | recibe del worker de pagos o del importador; upsert por código; guarda el desglose; encola correos |
| `GET /reservas`, `GET /reservas/:id`, gestión, items | sesión | lista, detalle, edición con historial, creación manual, consumibles |
| `GET /reservas/:id/voucher-enlace` | sesión (`reservas.ver`) | enlace al voucher para el equipo (botón de la reserva) |
| `POST /voucher/datos` | token de servicio | datos del voucher para el sitio (por token de estado o por código y contacto) |
| `GET /panel/resumen?periodo=` | sesión (`reservas.ver`) | datos del Panel; cada sección según permisos (`panel.ingresos`, `notificaciones.ver`, `comentarios.ver`, `config.ver`) |
| `GET /panel/stripe` | sesión (`pagos.ver`) | saldo, depósitos y cobros de Stripe, vía el worker de pagos (caché 60 s) |
| `/clientes`, `/cupones`, `/productos`, `/usuarios`, `/config`, `/notificaciones`, `/comentarios`, `/telegram` | sesión / servicio | ver Apéndice A del documento maestro |
| `GET /e/:token`, `/estado`, `POST /estado/api` | público / servicio | consulta de estado del cliente y del chatbot |
| `GET`/`POST /r/:token` | público | página de opinión |
| Cron cada minuto | interno | correos pendientes y alertas de Telegram |

**Panel de inicio (9.1).** Periodos: `hoy`, `7d`, `30d`, `mes` (por defecto), `mes_anterior`. Ingresos por **fecha del
servicio**, solo ventas `confirmada`/`completada`, separados por moneda más un total equivalente en USD (regla de
`lib/moneda.ts`) y comparados con el periodo anterior. "Hoy" y "mañana" en hora de Cancún. Se calcula todo y se guarda 45 s
en memoria; la respuesta se filtra por permisos.

**Stripe (9.2).** El CRM no habla con Stripe: `GET /panel/stripe` llama a `PAYMENTS_WORKER_URL/stripe/resumen` con el
`CRM_API_TOKEN`, y el worker lee Stripe con `STRIPE_LECTURA_KEY` (llave restringida de solo lectura; si no existe usa la
normal, válido solo en pruebas). Cada cobro se enlaza con su reserva por `bookingCode`.

---

## 4. Integración con el worker de pagos

- El worker llama al CRM con `crmSync` desde `/send-to-sheet` y desde el webhook de Stripe. Si falla, queda en KV y el cron
  del worker reintenta; si se agota, avisa por Telegram. Usa el service binding `CRM_SERVICE` (y `CRM_API_URL` de respaldo).
- `_paraCrm` **descarta** `_token` y `pdfBase64`: el CRM ya no recibe el PDF.
- El CRM llama al worker (`PAYMENTS_WORKER_URL`) para `POST /reservas/sugerir-precio` y para `GET /stripe/resumen`.
- **Voucher público (4.5):** el cliente abre el enlace del sitio (`/voucher?t=<token>` o `/es/voucher?t=<token>`), la página
  llama `POST /voucher-datos` del worker (límite de intentos fallidos en `RATE_LIMIT_KV`), el worker llama `POST /voucher/datos`
  del CRM y `pdf.js` arma el PDF en el navegador. Solo hay voucher de **ventas confirmadas o completadas** y vigentes
  (60 días tras el servicio). Interruptor `voucher.habilitado` (apagado por defecto) y `voucher.sitio_url`.

---

## 5. Decisiones de diseño (resumen; el detalle está en el documento maestro, D1 a D68)

- Auth propia con sesiones en D1; cookie `crm_session`; panel y API en subdominios hermanos; token de servicio máquina a máquina.
- Admin único garantizado por la base; permisos por usuario; la API es la autoridad y el panel solo oculta.
- Configuración: catálogo en código, la base guarda solo cambios; los secretos nunca van a la base.
- Notificaciones: una sola tabla como cola y registro; interruptor general apagado por defecto y destinatario de prueba.
- Páginas públicas (opinión, estado, voucher): sin cookies, el permiso es el token; un solo mensaje de error; límites de intentos.
  Se conserva la comprobación de origen del formulario (en local con `wrangler dev` da 403; probar en línea).
- El voucher no se guarda: se regenera con datos del CRM (D53 a D58).
- Stripe: solo lectura, a través del worker, sin reembolsos ni conciliación hasta que el cliente los pida (D65, D66).
- Zona horaria: Cancún es UTC−5 fijo; `created_at` en UTC.
- Todo texto del cliente se pinta escapado (nunca HTML crudo).
- Entrega por fases con código pegable y pruebas en PowerShell: local → worker de pruebas → producción.

---

## 6. Limitaciones conocidas

- Dedupe de clientes solo por email; no hay fusionar ni borrar clientes.
- Varios vehículos: se guarda el tipo y la cantidad en `notas` (falta `reserva_vehiculo`).
- Reservas anteriores a la corrección de moneda conservan USD; se corrigen al reimportar el Sheet.
- Cotizaciones del chatbot sin fecha se guardan con fecha vacía.
- Cloudflare **Workers gratis**: 10 ms de CPU y 100,000 peticiones al día. Pasar a **Workers Paid** antes del lanzamiento
  (y antes de WhatsApp).
- La sección Stripe del Panel requiere `reservas.ver` y `pagos.ver`.
- Wrangler 3.x: el aviso de versión es cosmético.

---

## 7. Pendiente

1. **Probar en línea:** 4.5 (migración 0016 remota, deploy de API y panel, `/voucher-datos` del worker, página del sitio, botón del
   correo, `/enlace`), 9.1 con usuarios de distintos permisos, 9.2 con Stripe en modo de prueba, y las fases 2, 5 y 6.
2. **Fase 7 WhatsApp** (cuestionario en `docs/WHATSAPP-PREGUNTAS.md`).
3. **Hito de lanzamiento:** importar el Sheet real con una base vacía, verificar el dominio en Resend, apagar los correos de
   Apps Script y las alertas del worker, cerrar cupones (desactivar TESTXELHA), confirmar `TIPO_CAMBIO_MXN` y `TIPO_CAMBIO_CAD`,
   cambiar `PAYMENTS_WORKER_URL` y `voucher.sitio_url` a producción, crear `STRIPE_LECTURA_KEY`, pasar a Workers Paid.
4. **Seguridad:** rotar `CRM_API_TOKEN` si alguna vez se pegó el valor real en un chat o archivo compartido.
5. **En pausa hasta que el cliente lo pida:** 8A hoja de operación, 9.3 a 9.5 (webhooks, conciliación, reportes), fases 10 y 11.
6. Fase 8: fusionar clientes, cierre de servicios, `reserva_vehiculo`, filtros y paginación.

---

## 8. Cómo retomar en otro chat

1. Adjuntar `README.md`, este archivo y el documento maestro.
2. Decir en qué fase se va y que se trabaja **arquitectura primero, luego código pegable por subfases con pruebas en PowerShell**.
3. Pegar solo los archivos que se vayan a modificar (el Apéndice D del documento maestro lista los habituales por fase).
4. Nunca pegar tokens ni llaves reales; `wrangler d1 execute` se corre desde `api/`.
