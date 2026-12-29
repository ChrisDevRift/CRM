# Actualización de `docs/VOUCHER-Y-OPERACION.md` (7 de noviembre de 2026)

No reemplaces tu archivo completo: conserva la parte de la **hoja de operación (8A)** y sus preguntas **P1 a P9**, tal como están.
Haz solo estos dos cambios.

## 1. Pega esto al inicio, justo debajo del título

```md
> **Estado (7 nov 2026):**
> - **Voucher regenerable (4.5): construido** en el CRM, el worker de pruebas y el sitio. `/voucher/datos` probado en local;
>   falta probar en línea (ver "Cómo quedó" y "Pruebas").
> - **Hoja de operación (8A): en pausa** hasta hablar con el cliente. Ya no se construye la 8A.1 por adelantado. Los campos
>   de texto libre, las decisiones y las preguntas P1 a P9 se conservan abajo para cuando se retome.

## Cómo quedó el voucher (4.5)

**Principio:** el PDF no se guarda. Se arma en el navegador con `public/scripts/booking/pdf.js` del sitio (jsPDF 2.5.1) a partir de
datos que entrega el CRM. El enlace lleva **solo un identificador**, nunca los datos.

**Flujo público:** correo, WhatsApp o Telegram dan el enlace `…/voucher?t=<64 hex>` (inglés) o `…/es/voucher?t=<64 hex>` →
la página del sitio llama `POST /voucher-datos` del **worker de pagos** (puerta pública; límite de intentos fallidos en
`RATE_LIMIT_KV`; acepta el token o código + contacto) → el worker llama `POST /voucher/datos` del **CRM** con el token de
servicio (binding `CRM_SERVICE`) → `pdf.js` genera el PDF.

**Flujo del equipo:** botón **Voucher** en el detalle de la reserva (`GET /reservas/:id/voucher-enlace`, permiso `reservas.ver`,
queda en Actividad) y comando `/enlace CÓDIGO` de Telegram, **solo en privado**.

**Reglas:**
- Solo `es_venta = 1` con estado `confirmada` o `completada`; nunca cotizaciones ni canceladas.
- Vigencia: 60 días después del servicio (`estado.dias_despues`); pasado ese tiempo el enlace responde como vencido.
- Las `notas` internas **nunca** salen; el voucher usa `notas_cliente`.
- Desglose guardado en la reserva (migración `0016_voucher_desglose.sql`): `precio_servicio`, `descuento_pct`,
  `paradas_ida`, `paradas_regreso`, `notas_cliente`. Si el total no cuadra con las filas, se recalcula como respaldo.
- Ajustes en Configuración: `voucher.habilitado` (empieza **apagado**) y `voucher.sitio_url` (dirección del sitio; en pruebas puede
  ser la de local o la de pruebas, y al lanzar la real).
- `/e/:token/voucher` del CRM ahora **redirige** a la página del sitio. El correo lleva un botón en vez del PDF adjunto y sale
  de inmediato (ya no hay espera de 2 minutos).

**Archivos:** CRM `lib/voucher-datos.ts`, `routes/voucher.ts`, cambios en `reservas.ts`, `estado.ts`, `estado-cliente.ts`,
`config.ts`, `correos.ts`, `notificaciones.ts`, `telegram-comandos.ts`; se eliminó `lib/voucher.ts`. Panel `reservas/[id].astro`.
Worker `handleVoucherDatos` y la ruta `/voucher-datos`; `_paraCrm` descarta `_token` y `pdfBase64`. Sitio `VoucherPage.astro`,
`pages/voucher.astro`, `pages/es/voucher.astro` y el ajuste de consumibles en `pdf.js`.

**Pruebas (en este orden):** local → worker de pruebas → producción.
1. `POST /voucher/datos` con token de servicio y la reserva `LTR-PRUEBA20`: debe devolver precio, extra, cupón y total correctos.
   (En PowerShell 5 enviar el cuerpo como bytes UTF-8 para que los acentos no salgan como "�".)
2. Botón Voucher del panel y `/enlace` en privado: abre la página y genera el PDF.
3. Cotización, cancelada, vencida y `voucher.habilitado` apagado: no entregan datos.
4. El correo de confirmación trae el botón, sin adjunto y sin espera.
5. `/e/:token/voucher` redirige al sitio.
```

## 2. Cambia el estado de las decisiones D53 a D58 a "Confirmada"

D56 (un solo generador de PDF, el del sitio) pasa de "Propuesta" a "Confirmada". D59 a D61 (8A) siguen como están.
