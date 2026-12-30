// Zonas de las reservas web: cotizar → pagar en Stripe → webhook → CRM, con el worker de pagos y la API reales
// (Stripe simulado). Así un agente puede cambiar el hotel dentro de la zona aunque ya esté pagada.
import { createHmac } from "node:crypto";
import { m, sq, DB, cargarWorker } from "../base.mjs";
const w = (await cargarWorker()).default;
const log = console.log;
console.log = () => {}; // los registros del worker no interesan aquí
console.error = () => {};
let tot = 0,
  bad = 0;
const ok = (n, c, x = "") => {
  tot++;
  if (!c) bad++;
  log(c ? "OK  " : "FAIL", n, c ? "" : JSON.stringify(x));
};
const espera = [];
const cx = { waitUntil: (p) => espera.push(p), passThroughOnException() {} };
const fin = async () => {
  while (espera.length) await espera.shift();
};
const env = { DB, CRM_API_TOKEN: "c", CORS_ORIGIN: "http://p.test", PAYMENTS_WORKER_URL: "https://w.test" };
const wenv = {
  PRICE_SECRET: "p",
  STRIPE_SECRET_KEY: "x",
  STRIPE_WEBHOOK_SECRET: "inventado",
  CRM_API_URL: "https://crm.test",
  CRM_API_TOKEN: "c",
};
let sesion = null; // lo que el worker mandó a Stripe
globalThis.fetch = async (u, i = {}) => {
  u = String(u);
  if (u.startsWith("https://crm.test")) return m.default.fetch(new Request(u, i), env, cx);
  if (u.includes("api.stripe.com")) {
    sesion = new URLSearchParams(i.body);
    return Response.json({ id: "cs_1", url: "https://stripe/x" });
  }
  throw new Error("sin red: " + u);
};
const worker = async (ruta, cuerpo, h = {}) => {
  const texto = JSON.stringify(cuerpo);
  const r = await w.fetch(new Request("https://w" + ruta, { method: "POST", body: texto, headers: h }), wenv, cx);
  await fin();
  const t = await r.text();
  try {
    return { s: r.status, d: JSON.parse(t) };
  } catch {
    return { s: r.status, d: t };
  }
};
const SITIO = "https://luxurytransfersriviera.com.mx";
const pagar = (codigo, token, o) =>
  worker("/process-payment", {
    method: "stripe",
    action: "create-checkout-session",
    priceToken: token,
    bookingCode: codigo,
    customerName: "Cliente Web",
    customerEmail: "web@x.test",
    fecha: "2027-03-01",
    hora: "10:00",
    pasajeros: 2,
    tipoViaje: "ONE WAY",
    precio: "$52 USD",
    precioTotal: "$52 USD",
    successUrl: SITIO + "/thank-you",
    cancelUrl: SITIO + "/",
    ...o,
  });
const meta = () => {
  const r = {};
  for (const [k, v] of sesion) {
    const x = /^metadata\[(.+)\]$/.exec(k);
    if (x) r[x[1]] = v;
  }
  return r;
};
const webhook = () => {
  const ev = {
    type: "checkout.session.completed",
    data: { object: { id: "cs_1", payment_status: "paid", metadata: meta() } },
  };
  const t = Math.floor(Date.now() / 1000);
  const v1 = createHmac("sha256", "inventado").update(`${t}.${JSON.stringify(ev)}`).digest("hex");
  return worker("/stripe-webhook", ev, { "stripe-signature": `t=${t},v1=${v1}` });
};
const crm = async (ruta, met, cuerpo, h) => {
  const r = await m.default.fetch(
    new Request("https://crm.test" + ruta, {
      method: met,
      body: JSON.stringify(cuerpo),
      headers: { "content-type": "application/json", origin: "http://p.test", ...h },
    }),
    env,
    cx,
  );
  await fin();
  return { s: r.status, d: await r.json() };
};
// Lo que manda el navegador del cliente: sin zonas.
const navegador = (codigo, o) =>
  crm(
    "/reservas",
    "POST",
    {
      codigo,
      nombre: "Cliente Web",
      email: "web@x.test",
      origen: "Aeropuerto X",
      destino: "Hotel A",
      fecha: "2027-03-01",
      hora: "10:00",
      pasajeros: 2,
      vehiculo: "COMFORT VAN",
      tipoViaje: "ONE WAY",
      pago: "Stripe",
      precio: "$52 USD",
      precioTotal: "$52 USD",
      esVenta: true,
      ...o,
    },
    { authorization: "Bearer c" },
  );
const fila = (c) => ({ ...sq.prepare("SELECT * FROM reserva WHERE codigo=?").get(c) });
const zona = (n) => sq.prepare("SELECT id FROM zona WHERE nombre=?").get(n).id;
const AERO = zona("AEROPUERTO CANCUN"),
  HOTELERA = zona("ZONA HOTELERA DE CANCUN"),
  PLAYA = zona("PLAYA DEL CARMEN");
const zonas = (c) => [fila(c).zona_origen_id, fila(c).zona_destino_id].join();
const IDA = { zonaOrigen: "AEROPUERTO CANCUN", zonaDestino: "ZONA HOTELERA DE CANCUN", vehiculo: "COMFORT VAN", fecha: "2027-03-01" };
let q, x;

// ── Sencillo ──
q = (await worker("/calculate-price", { ...IDA, tipo: "SENCILLO", currency: "USD" })).d;
x = await pagar("LTR-WEBAAA", q.priceToken, { origen: "Aeropuerto X", destino: "Hotel A", zonaOrigen: "MERIDA" });
ok("se crea el cobro", x.s === 200, x);
ok("la zona sale del token firmado, no del navegador", meta().zonaOrigen === "AEROPUERTO CANCUN", meta());
ok("cabe en los 50 datos de Stripe", Object.keys(meta()).length <= 50);
await navegador("LTR-WEBAAA");
ok("el navegador llega primero, sin zonas", zonas("LTR-WEBAAA") === ",", zonas("LTR-WEBAAA"));
x = await webhook();
ok("el webhook completa las zonas", x.s === 200 && zonas("LTR-WEBAAA") === `${AERO},${HOTELERA}`, [x, zonas("LTR-WEBAAA")]);
ok(
  "sin duplicar el pago ni cambiar el precio",
  sq.prepare("SELECT COUNT(*) n FROM pago WHERE reserva_id=?").get(fila("LTR-WEBAAA").id).n === 1 &&
    fila("LTR-WEBAAA").monto === 52,
);
const agente = (c, b) => crm("/reservas/" + fila(c).id, "PATCH", b, { cookie: "__Host-crm_session=tage" });
x = await agente("LTR-WEBAAA", { destino: "Zona Hotelera de Cancún", lugar_destino: { ancla_id: 1 } });
ok("pagada en la web: el agente cambia el lugar en la misma zona", x.s === 200, x);
x = await agente("LTR-WEBAAA", { destino: "Playa del Carmen", lugar_destino: { ancla_id: 4 } });
ok("pagada en la web: otra zona sigue bloqueada", x.s === 403 && /otra zona/.test(x.d.error), x);

// ── El webhook llega primero ──
await pagar("LTR-WEBBBB", q.priceToken, { origen: "Aeropuerto X", destino: "Hotel A" });
await webhook();
await navegador("LTR-WEBBBB");
ok("webhook primero: el navegador no borra las zonas", zonas("LTR-WEBBBB") === `${AERO},${HOTELERA}`);

// ── No pisa lo que ya hay ──
await navegador("LTR-WEBCCC");
sq.prepare("UPDATE reserva SET destino='Playa del Carmen', zona_destino_id=? WHERE codigo='LTR-WEBCCC'").run(PLAYA);
await navegador("LTR-WEBCCC", { zonaOrigen: "AEROPUERTO CANCUN", zonaDestino: "ZONA HOTELERA DE CANCUN" });
ok("no pisa una zona guardada", zonas("LTR-WEBCCC") === `${AERO},${PLAYA}`, zonas("LTR-WEBCCC"));
await navegador("LTR-WEBDDD");
sq.prepare("UPDATE reserva SET destino='Otro hotel' WHERE codigo='LTR-WEBDDD'").run();
await navegador("LTR-WEBDDD", { zonaDestino: "ZONA HOTELERA DE CANCUN" });
ok("no pone la zona vieja a un lugar que el equipo cambió", fila("LTR-WEBDDD").zona_destino_id === null);
x = await navegador("LTR-WEBEEE", { zonaOrigen: "NO EXISTE" });
ok("zona desconocida: la reserva entra igual, sin zona", x.s === 200 && zonas("LTR-WEBEEE") === ",", x);

// ── Sin zonas del worker (efectivo): lugar del catálogo ──
await navegador("LTR-WEBFFF", { pago: "Cash", origen: "Cancun Airport (CUN)", destino: "Playa del Carmen" });
ok("efectivo con lugares del catálogo: zona por el texto exacto", zonas("LTR-WEBFFF") === `${AERO},${PLAYA}`, zonas("LTR-WEBFFF"));
await navegador("LTR-WEBGGG", { pago: "Cash", origen: "aeropuerto", destino: "playa del" });
ok("un texto parecido no cuenta", zonas("LTR-WEBGGG") === ",");

// ── Varios traslados ──
const LARGO = "Hotel " + "ñ".repeat(150);
const tramos = [
  { origen: "Aeropuerto X", destino: LARGO, fecha: "2027-03-01", hora: "10:00", pasajeros: 2 },
  { origen: LARGO, destino: "Casa en Playa", fecha: "2027-03-03", hora: "10:00", pasajeros: 2 },
];
q = (
  await worker("/calculate-price", {
    currency: "USD",
    tramos: [IDA, { ...IDA, zonaOrigen: "ZONA HOTELERA DE CANCUN", zonaDestino: "PLAYA DEL CARMEN", fecha: "2027-03-03" }],
  })
).d;
x = await pagar("LTR-WEBHHH", q.priceToken, { tramos });
const mt = meta();
ok("multi: sin datos fijos de más (límite de Stripe)", x.s === 200 && !("zonaOrigen" in mt) && mt.nTramos === "2", x);
await webhook();
ok(
  "multi: cada traslado con sus zonas",
  zonas("LTR-WEBHHH-1") === `${AERO},${HOTELERA}` && zonas("LTR-WEBHHH-2") === `${HOTELERA},${PLAYA}`,
  [zonas("LTR-WEBHHH-1"), zonas("LTR-WEBHHH-2")],
);
for (const [i, t] of tramos.entries())
  await navegador("LTR-WEBIII-" + (i + 1), {
    origen: t.origen,
    destino: t.destino,
    reservaPadre: "LTR-WEBIII",
    tramoIndice: i + 1,
    tramosTotal: 2,
  });
await pagar("LTR-WEBIII", q.priceToken, { tramos });
await webhook();
ok(
  "multi: completa aunque Stripe recorte el texto",
  zonas("LTR-WEBIII-1") === `${AERO},${HOTELERA}` && zonas("LTR-WEBIII-2") === `${HOTELERA},${PLAYA}`,
  [zonas("LTR-WEBIII-1"), zonas("LTR-WEBIII-2")],
);
const lleno = tramos.map((t) => ({
  ...t,
  origen: '"'.repeat(80) + "o".repeat(40),
  destino: "d".repeat(120),
  vuelo: "v".repeat(30),
}));
x = await pagar("LTR-WEBJJJ", q.priceToken, { tramos: lleno });
let legible = true;
try {
  JSON.parse(meta().tramo1);
} catch {
  legible = false;
}
ok(
  "multi: si las zonas no caben se omiten y el tramo no se pierde",
  x.s === 200 && meta().tramo1.length <= 500 && legible && !("zo" in JSON.parse(meta().tramo1)),
  meta().tramo1,
);
q = (await worker("/calculate-price", { currency: "USD", tramos: [IDA] })).d;
await pagar("LTR-WEBKKK", q.priceToken, { tramos: [tramos[0]], origen: tramos[0].origen, destino: "Hotel A" });
await webhook();
ok("multi de un solo traslado", zonas("LTR-WEBKKK") === `${AERO},${HOTELERA}`, zonas("LTR-WEBKKK"));

log(`total ${tot}, fallos ${bad}`);
process.exit(0);
