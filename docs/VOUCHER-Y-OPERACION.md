# Voucher regenerable y hoja de operación (subfases 4.5 y 8A)

Diseño acordado el 7 de noviembre de 2026, antes de escribir código.

- **Estado:** diseño aprobado; sin código. Lo que depende del cliente está marcado "Por verificar" y **no se construye hasta hablar con él**.
- **Relacionado:** `Luxury-CRM-Documento-Maestro.docx` (plan y decisiones), `docs/TELEGRAM.md`, `docs/AGENCIAS-Y-CLIENTES-FIELES.md`.

---

## 1. Resumen

1. El CRM **deja de guardar el PDF del voucher** (subfase 4.5). El voucher se arma en el navegador, con los datos que entrega el CRM, usando el mismo `pdf.js` del sitio.
2. El CRM suma una **hoja de operación** (subfase 8A) con las columnas del Excel que usan hoy, vacías al inicio para que el equipo las llene.

Motivos para cambiar el voucher:
- El plan gratuito de Workers permite 10 ms de CPU por petición y por ejecución del cron, 100,000 peticiones al día y 50 llamadas externas por petición. Convertir PDF a base64 y de vuelta puede pasar de 10 ms (no se midió; en local no hay límite).
- Las reservas manuales, las del chatbot y las de WhatsApp nunca tuvieron voucher.
- El voucher guardado es una foto vieja: si se edita la reserva, queda desactualizado.
- Desaparece la espera de 2 minutos en pagos en línea y R2 deja de ser requisito de lanzamiento.

## 2. Diseño del voucher

### 2.1 Quién lo pide y cómo se verifica

| Quién | Cómo lo pide | Cómo se verifica |
|---|---|---|
| Equipo | Botón en el detalle de la reserva, o `/enlace CÓDIGO` en Telegram (solo en privado) | Sesión del panel o cuenta de Telegram vinculada, con permiso `reservas.ver` |
| Cliente, chatbot web | El chatbot pide código y correo o teléfono; la página arma el PDF con los datos recibidos | Código más dato de contacto |
| Cliente, correo o WhatsApp | Botón o enlace con el identificador personal de la reserva, a una página del sitio | Identificador aleatorio de 64 caracteres |

### 2.2 Reglas de acceso

- **El enlace lleva solo un identificador, nunca los datos del voucher.** Si los datos viajaran en la URL, cualquiera podría armar un enlace falso y generar un voucher sin reserva.
- La página **siempre pide los datos al CRM**, y el CRM solo los entrega si la reserva existe, es venta, está confirmada o completada, no está cancelada y no venció la vigencia (60 días después del servicio, configurable).
- **Una cotización no tiene voucher.** Una reserva cancelada tampoco.
- Límite de intentos por IP y por código, con un único mensaje de error.
- **El voucher es una comodidad, no una prueba.** Un PDF se puede editar. El día del servicio se verifica el código en el CRM (`/estado CÓDIGO` en Telegram).

### 2.3 Quién habla con quién

```
Cliente → página del sitio → worker de pagos (puerta pública) → CRM (token de servicio)
Equipo  → panel o Telegram (privado) → enlace a la misma página del sitio
```

- **El worker de pagos es la puerta pública:** ya es público, tiene límites de intentos y el binding hacia el CRM. El CRM no tiene ninguna página de voucher para clientes.
- **Un solo generador de PDF:** el del sitio (`pdf.js`). El panel no lleva copia; abre la página del sitio con el identificador de la reserva. Así no hay que duplicar imágenes ni lógica.
- Las páginas de estado y opinión que ya viven en el CRM **no se mueven**. Se puede revisar más adelante.

### 2.4 Qué cambia en lo ya construido

Se elimina:
- `guardarVoucher` (`lib/voucher.ts`) y su llamada en `routes/reservas.ts`, junto con `adelantarPendientes`.
- El adjunto del PDF en `lib/notificaciones.ts` y la espera por voucher (`notificaciones.demora_seg` y su lógica en `encolarReserva`).
- El uso de R2 para vouchers. R2 queda solo para un posible guardado de fotos y audios de WhatsApp.
- La función `_paraCrm` del worker de **pruebas**: vuelve a quitar el PDF. El worker de producción nunca se tocó.

Se agrega:
- El correo al cliente lleva un botón "Descargar voucher" en lugar del adjunto.
- La ruta `/e/:token/voucher` de la página de estado pasa a ser un enlace a la página del sitio.
- Un botón "Descargar voucher" en el detalle de la reserva del panel.
- `/enlace CÓDIGO` entrega, además del enlace de estado, el del voucher.

### 2.5 Desglose del precio

El worker ya manda `precio`, `precioTotal`, `cupon`, `cuponDiscount`, `extraStop`, `extraStopR` y `totalExtras`, pero el CRM hoy guarda solo el monto total, la moneda y el cupón. Las paradas quedan como texto en `notas`, y la columna `descuento_pct` existe pero no se llena.

- **Nuevas columnas en `reserva`:** `precio_servicio`, `paradas_ida` y `paradas_regreso`, más llenar `descuento_pct`.
- Se llenan al recibir la reserva. Un reenvío **no** pisa lo que el equipo haya editado.
- Las reservas manuales o antiguas muestran solo el total.
- Los consumibles salen de `reserva_item` y el voucher los incluye (hoy no los muestra).

### 2.6 Efectos posteriores

- Cuando Apps Script se apague (hito de lanzamiento), el sitio deja de generar el PDF al pagar y deja de mandar `pdfBase64`. Esto probablemente acorte la pantalla "generando tu reserva" (sin medir).
- La copia del voucher que hoy llega al Gmail interno continúa mientras Apps Script envíe. Después, el aviso interno lleva el enlace al voucher.

## 3. Plan de Cloudflare

- El plan gratuito de Workers permite 100,000 peticiones al día para toda la cuenta y 10 ms de CPU. La bandeja de WhatsApp (3 personas actualizando cada pocos segundos), el cron cada minuto, Telegram y el panel se acercan a ese tope.
- **Recomendación: pasar la cuenta a Workers Paid (unos 5 USD al mes; verificar en el panel) antes del lanzamiento.** Con el voucher en el navegador, el PDF deja de ser un motivo; sigue siéndolo WhatsApp.

## 4. Lo que muestra el Excel de operación

Revisado el 7 de noviembre de 2026. Solo totales, sin datos de clientes.

- **945 filas en 18 hojas mensuales, 477 códigos distintos.** Cada fila es un **servicio** (tramo). 302 códigos tienen 2 filas (redondos), unos 50 tienen entre 3 y 13 (varios tramos o vehículos) y 70 tienen filas en meses distintos.
- Las hojas tienen 18 columnas: Fecha Viaje, Hora Viaje, Idioma, CÓDIGO, Nombre, WhatsApp, Email, Tipo Viaje, Vehículo/Servicio, MONTO A PAGAR, Origen, Destino, Vuelo, Notas, Pax, OPERADOR, BALANCE RESTANTE y ACCIÓN. Agosto usa DRIVER en lugar de OPERADOR. "Seguimientos" es una hoja aparte (cotizaciones, 17 columnas distintas).
- **Tipo Viaje** tiene 9 valores: salida (283), llegada (248), transfer (92), entrada (81), local (28), interhotel (12) y otros.
- **Vehículo/Servicio** mezcla el nombre comercial, la unidad real (Transporter, Expedition, JAC, Hiace, GL, Ertiga, Sprinter) y anotaciones como "compró Transporter".
- **OPERADOR** casi no se usa (23 de 747 filas revisadas; agosto no entró en el conteo). **BALANCE RESTANTE** nunca se llena. **ACCIÓN** tiene 19 valores, todos parecen control de efectivo ("entregó [persona]", descuento de nómina, gasolina).
- **Colores de fila:** naranja (la gran mayoría), blanco o sin relleno, rojo y cian. Christopher cree que se pusieron en el momento y no se estandarizaron (se repiten en unos casos y en otros no). **No se usan como estado.**
- **Suciedad a limpiar al importar:** horas en dos formatos, notas escritas en la columna de correo (por ejemplo "CANCELADO"), idioma "EN ESPERA" o "FR.", y 65 códigos que no siguen `LTR-XXXXXX`.

## 5. Diseño de la hoja de operación (8A)

### 5.1 Versión inicial (no depende del cliente)

- **Tabla `servicio`:** una fila por tramo (ida o regreso), creada y mantenida automáticamente desde la reserva. Más adelante, una por vehículo.
- Fecha, hora, ruta, vuelo y pasajeros **siguen siendo de la reserva** (una sola fuente de verdad). Los campos operativos son propios y editables.
- **Campos como en el Excel, vacíos y de texto libre:** sentido (se sugiere salida o llegada y se puede cambiar), vehículo o unidad, monto a pagar (texto generado y editable), operador, balance restante, acción y notas internas.
- **Vista "Operación" en el panel**, con las mismas columnas y el mismo orden que el Excel, por día, edición directa de los campos operativos, filtros, impresión y exportación a CSV.
- Permisos `operacion.ver` y `operacion.editar` (solo admin por defecto).
- Telegram: `/hoy` y el resumen de mañana muestran el operador cuando exista.

### 5.2 Por verificar con el cliente (no se construye antes)

| Tema | Idea |
|---|---|
| Estado operativo | Estados propios (por atender, atendido, en espera, cancelado) en lugar de colores |
| Catálogo de sentido | Salida, llegada, transfer, local, interhotel… con sus significados |
| Catálogo de flota | Unidad asignada (Transporter, Expedition…) separada del vehículo comercial |
| Catálogo de operadores | Nombre, teléfono y activo, si deciden registrar quién maneja |
| Control de efectivo | Cobrado por, entregado a y descuentos (nómina, gasolina), a partir de lo que hoy se escribe en ACCIÓN |
| Importación | Del Excel anotado, con una simulación primero |

### 5.3 Importación del lanzamiento

- Primero una **simulación sin escribir nada**, con un reporte de lo que se mapearía y limpiaría y de las filas dudosas (códigos no estándar, "CANCELADO" en la columna de correo, "EN ESPERA").
- **Los colores no se interpretan.** Las filas dudosas se revisan a mano; nada se cancela solo.
- Varias filas con el mismo código se agrupan en una reserva con varios servicios.

## 6. Preguntas pendientes para el cliente

Cada una trae una respuesta por defecto.

| # | Pregunta | Por defecto | Respuesta |
|---|---|---|---|
| P1 | ¿Qué significan los colores de fila? | Sin estándar; no se usan | |
| P2 | ¿Qué diferencia hay entre entrada y llegada, y entre transfer, local e interhotel? | Entrada = llegada; el resto, catálogo editable | |
| P3 | ¿ACCIÓN es el control del efectivo que cobra el chofer? ¿Quién lo recibe y cómo se liquida? | Texto libre | |
| P4 | ¿Registran quién maneja cada servicio (operador)? | Campo opcional de texto libre | |
| P5 | ¿Se necesita BALANCE RESTANTE (nunca se llena)? | Se conserva el campo, vacío | |
| P6 | ¿Cómo se relacionan las unidades de flota con los vehículos del sitio? | Campo de texto libre | |
| P7 | ¿Para qué se usa la hoja "Seguimientos"? ¿Se importa? | No se importa en el primer lanzamiento | |
| P8 | ¿Qué meses se importan y cómo se tratan los códigos no estándar? | Todos los meses; códigos tal cual | |
| P9 | ¿Acepta el cliente el botón de voucher en lugar del adjunto? ¿Vigencia del enlace? | Sí; 60 días después del servicio | |

## 7. Decisiones (continúan D1 a D52)

| # | Decisión | Estado |
|---|---|---|
| D53 | El voucher no se guarda: se arma en el navegador con los datos del CRM. | Confirmada |
| D54 | El enlace del voucher lleva solo un identificador; los datos siempre vienen del CRM. | Confirmada |
| D55 | El worker de pagos es la puerta pública del voucher; el CRM no sirve páginas de voucher a clientes. | Confirmada |
| D56 | Un solo generador de PDF (el del sitio); el equipo lo abre desde el panel o Telegram privado. | Propuesta |
| D57 | Sin voucher para cotizaciones, reservas canceladas o enlaces vencidos. | Confirmada |
| D58 | El desglose del precio se guarda al recibir la reserva. | Confirmada |
| D59 | La unidad de la hoja de operación es el servicio (tramo), no la reserva. | Confirmada |
| D60 | La hoja de operación arranca con campos de texto libre iguales a los del Excel. | Confirmada |
| D61 | Los colores del Excel no se usan como estado ni se importan. | Confirmada |
| D62 | Pasar a Workers Paid antes del lanzamiento. | Propuesta |

## 8. Plan por subfases

### 4.5 Voucher regenerable
| Parte | Contenido | Estado |
|---|---|---|
| 4.5.1 | Migración 0016: columnas del desglose; llenarlas en la ingestión | Propuesto |
| 4.5.2 | Datos del voucher en el CRM (servicio y panel) y reglas de acceso | Propuesto |
| 4.5.3 | Puerta pública en el worker de pagos (pruebas primero) | Propuesto |
| 4.5.4 | Página `/voucher` del sitio (es y en) con `pdf.js`, incluido el desglose y los consumibles | Propuesto |
| 4.5.5 | Botón en el panel, `/enlace` en Telegram, botón en el correo y limpieza de lo antiguo | Propuesto |

### 8A Hoja de operación
| Parte | Contenido | Estado |
|---|---|---|
| 8A.1 | Tabla `servicio`, vista Operación con campos de texto libre y permisos | Propuesto |
| 8A.2 | Catálogos, estados y control de efectivo | Por verificar |
| 8A.3 | Importación del Excel, con simulación | Por verificar |

Orden: 4.5, luego 8A.1 y WhatsApp (el diseño de WhatsApp queda para después de las respuestas pendientes).

## 9. Riesgos y notas

- Una página pública que entrega datos por identificador tiene el mismo riesgo que cualquier enlace personal: hay que mandarlo solo al cliente. Por eso `/enlace` es solo privado.
- Al quitar el adjunto, quien quiera el PDF debe abrir el enlace. Conviene probar en Gmail y en celular antes del lanzamiento.
- El generador del sitio y el diseño del voucher son responsabilidad del repositorio del sitio: cualquier cambio de diseño se hace allí.
- Hasta hablar con el cliente, **no se cambia nada de lo operativo que dependa de las preguntas P1 a P8**.

## 10. Bitácora

| Fecha | Qué pasó |
|---|---|
| 2026-11-07 | Se acuerda regenerar el voucher en el navegador y no guardarlo; se revisa el Excel de operación |
| 2026-11-07 | Se decide dejar los colores y la estructura de ACCIÓN para hablarlos con el cliente antes de entregar |
| | |