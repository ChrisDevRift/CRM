# Cambios del worker de pagos (`worker-con-crm.js`)

Lista de todo lo que cambió en el worker durante estas fases, para pasarlo al worker de producción.

- **Punto de partida:** el worker del commit `ce7e0cf`. Si el de producción es anterior a ese commit o se editó directamente en Cloudflare, compáralo antes de copiar.
- **Para ver el detalle línea por línea:** `git diff ce7e0cf -- worker-con-crm.js`.
- **Variables:** no hay ninguna nueva. Se usan las que ya existen (`STRIPE_SECRET_KEY`, `CRM_API_URL`).
- **Rutas:** no hay ninguna nueva.

## Orden de publicación

1. **Respaldo** de la base y copia del worker que está en producción.
2. **Migraciones**, en orden: `0033_pago_aplicacion.sql`, `0034_reembolso_stripe.sql`, `0035_reembolso_diferencia.sql`.
3. **API**. No funciona sin las migraciones, por eso va después.
4. **Panel**.
5. **Worker**, al final.

Entre el paso 3 y el 5, la API nueva trabaja con el worker viejo sin romperse; solo faltan las mejoras de la columna «Si la API es nueva y el worker no». No publiques el worker antes que la API.

## Resumen

| # | Cambio | Funciones | ¿Depende de la API? | Si la API es nueva y el worker no |
|---|---|---|---|---|
| 1 | Zonas de precio de las reservas web | `handleProcessPayment`, `handleStripeWebhook`, `_metaTramos`, `_tramosDeMetadata`, `_bodyDeTramo` | Sí: la API guarda las zonas | La zona solo se completa si el lugar es del catálogo |
| 2 | Concepto en el enlace de pago | `handleStripeEnlace` | Sí: la API manda `concepto` | El enlace muestra el nombre genérico |
| 3 | Reembolsos de enlaces del CRM (`crmReserva` y `pagoId`) | `handleStripeWebhook` | Sí: la API usa `pagoId` | Un reembolso hecho en Stripe sobre un enlace no llega al CRM |
| 4 | Texto del aviso «sin asignar» | `crmReembolso` | No en lo técnico; el texto manda a una pantalla del panel nuevo | Telegram muestra la instrucción anterior |
| 5 | Concepto e identificador en el reembolso (S3) | `handleStripeReembolso` | Sí: la API manda `concepto` | El reembolso se hace igual, sin concepto en Stripe |
| 6 | Lista de reembolsos con identificadores (S3) | `crmReembolso` | Sí: la API lee `reembolsos` | Se compara solo el total acumulado (ver el cambio 6) |

## 1. Zonas de precio de las reservas web

Las zonas con las que se calculó el precio ya venían en el token firmado. Ahora viajan por la metadata de Stripe hasta el CRM.

**`handleProcessPayment`**

Junto a `let tarifaPago = "";`:

```js
let zonasPago = null; // zonas con las que se calculó el precio (salen del token firmado); las guarda el CRM
```

En el objeto que se arma por cada tramo de `tramosPago`, después de `paradas`:

```js
zonaOrigen: k.zonaOrigen || "",
zonaDestino: k.zonaDestino || "",
```

Justo después de armar `tramosPago`, antes de la línea `vehicle = … Multi-Route …`:

```js
// Con varios tramos, cada uno lleva sus zonas en su propio dato de metadata
if (tramosPago.length === 1) zonasPago = _tok.tramos[0];
```

Al final del bloque `else if (_tok.vehiculo)`:

```js
zonasPago = _tok;
```

En la sesión de Stripe, después de `"metadata[tarifa]": tarifaPago,`:

```js
...(zonasPago
  ? {
      "metadata[zonaOrigen]": String(zonasPago.zonaOrigen || ""),
      "metadata[zonaDestino]": String(zonasPago.zonaDestino || ""),
    }
  : {}),
```

**`handleStripeWebhook`**, en los datos de la reserva, después de `tarifa: meta.tarifa || "",`:

```js
zonaOrigen: meta.zonaOrigen || "",
zonaDestino: meta.zonaDestino || "",
```

**`_metaTramos`**: el objeto que antes iba directo en `JSON.stringify({ … }).slice(0, 500)` se guarda primero en `const dato = { … };`, con los mismos campos. Después:

```js
// Las zonas solo van si caben: un JSON cortado haría perder el tramo completo
const conZonas = JSON.stringify({ ...dato, zo: t.zonaOrigen || "", zd: t.zonaDestino || "" });
out[`metadata[tramo${i + 1}]`] =
  conZonas.length <= 500 ? conZonas : JSON.stringify(dato).slice(0, 500);
```

**`_tramosDeMetadata`**, después de `paradas: j.st || "",`:

```js
zonaOrigen: j.zo || "",
zonaDestino: j.zd || "",
```

**`_bodyDeTramo`**, después de `destino: t.destino || "",`:

```js
zonaOrigen: t.zonaOrigen || "",
zonaDestino: t.zonaDestino || "",
```

## 2. Concepto en el enlace de pago

**`handleStripeEnlace`**. Al leer los datos, después de `horas`:

```js
const concepto = String(b.concepto || "").replace(/[\r\n\t]+/g, " ").trim().slice(0, 120);
```

Estas dos líneas de la sesión de Stripe reemplazan a las que había. Sin `concepto`, el resultado es el de antes:

```js
"line_items[0][price_data][product_data][name]": concepto || `Luxury Transfers Riviera · ${codigo}`,
"payment_intent_data[description]": concepto ? `${concepto} (enlace CRM)` : `LTR ${codigo} (enlace CRM)`,
```

## 3. Reembolsos de enlaces del CRM: `crmReserva` y `pagoId`

**`handleStripeWebhook`**, evento `charge.refunded`. Los enlaces del CRM guardan el código en `crmReserva`, no en `bookingCode`; por eso sus reembolsos no se reconocían. Reemplaza estas dos líneas:

```js
const codigo = String((ch.metadata && (ch.metadata.bookingCode || ch.metadata.crmReserva)) || "").toUpperCase();
```

```js
ctx.waitUntil(crmReembolso(env, { codigo, monto, moneda, cobro: ch.id, pagoId: parseInt(ch.metadata && ch.metadata.crmPagoId, 10) || null }));
```

## 4. Texto del aviso de reembolso sin asignar

**`crmReembolso`**, mensaje de Telegram «REEMBOLSO EN STRIPE SIN ASIGNAR». Solo cambia la última línea del texto:

- Antes: `Cancela el traslado que corresponda en el CRM con «Solo registrar».`
- Ahora: `Asígnalo desde la reserva en el CRM`

## 5. Concepto e identificador en el reembolso (S3)

**`handleStripeReembolso`**. Al leer los datos, después de `monto`:

```js
const concepto = String((b && b.concepto) || "").replace(/[\r\n\t]+/g, " ").trim().slice(0, 200);
```

En la petición a Stripe, después de `"metadata[origen]": "crm",`:

```js
"metadata[crmReembolsoId]": clave,
...(concepto ? { "metadata[concepto]": concepto } : {}),
```

`crmReembolsoId` es la clave que manda la API para que un mismo reembolso no se haga dos veces. No es el número de fila del CRM, porque esa fila se crea después de que Stripe confirma.

## 6. Lista de reembolsos con identificadores (S3)

**`crmReembolso`**. Después de la espera de 20 segundos y antes de avisar al CRM:

```js
let reembolsos = null; // null: no se pudo leer; el CRM usa el acumulado, como hasta ahora
try {
  const rl = await fetch(`https://api.stripe.com/v1/refunds?charge=${encodeURIComponent(datos.cobro)}&limit=100`, {
    headers: { Authorization: `Bearer ${env.STRIPE_SECRET_KEY}` },
    signal: AbortSignal.timeout(10000),
  });
  const dl = await rl.json();
  if (rl.ok && !dl.has_more)
    reembolsos = dl.data
      .filter((x) => x.status !== "failed" && x.status !== "canceled")
      .map((x) => ({ id: x.id, monto: x.amount / 100 }));
} catch {}
```

Y el cuerpo del aviso a `/reservas/stripe-evento` queda así:

```js
body: JSON.stringify({ tipo: "reembolso", ...datos, ...(reembolsos ? { reembolsos } : {}) }),
```

**Para qué sirve:** si se devuelven 50 a mano y luego 50 desde Stripe, el total acumulado no permite saber si son el mismo dinero. Con los identificadores, el CRM sí los distingue. Si la lista no se puede leer, el aviso sale igual y el CRM usa el acumulado.

**Permiso de la clave:** si `STRIPE_SECRET_KEY` es una clave restringida, debe poder leer reembolsos además de crearlos.

## Comprobación después de publicar

1. Crea un enlace de pago desde el CRM: la página de Stripe debe mostrar el concepto.
2. Haz una reserva web de prueba: en el CRM debe aparecer con sus zonas.
3. Devuelve una diferencia pequeña desde el CRM: en Stripe, el reembolso debe llevar `concepto` y `crmReembolsoId` en su metadata, y en el CRM no debe aparecer un segundo reembolso pasado un minuto.
4. Haz un reembolso pequeño directamente en Stripe sobre un enlace del CRM: debe llegar a la reserva o quedar «por asignar».

Los pasos 3 y 4 mueven dinero real si se hacen en producción.
