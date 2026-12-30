import { m, sq, DB, cargarWorker } from "../base.mjs";
const k = await cargarWorker(),
  w = k.default;
const log = console.log;
console.log = (...a) => {
  if (!String(a[0]).startsWith("{")) log(...a);
};
console.error = () => {};
let tot = 0,
  bad = 0;
const ok = (n, c, x = "") => {
  tot++;
  if (!c) bad++;
  log(c ? "ok  " : "FALLA", n, c ? "" : JSON.stringify(x));
};
const KV = () => {
  const d = new Map();
  return {
    d,
    async get(k, o) {
      const v = d.get(k) ?? null;
      return v && (o === "json" || o?.type === "json") ? JSON.parse(v) : v;
    },
    async put(k, v) {
      d.set(k, v);
    },
    async delete(k) {
      d.delete(k);
    },
    async list() {
      return { keys: [], list_complete: true };
    },
  };
};
let off = 0;
const DN = Date.now.bind(Date);
Date.now = () => DN() + off;
const pasa = () => {
  off += 31000;
};
let dbRota = false;
const db = {
  prepare: (q) => {
    if (dbRota) throw new Error("D1 caída");
    return DB.prepare(q);
  },
  batch: (a) => DB.batch(a),
};
const env2 = {
  DB: db,
  CRM_API_TOKEN: "c",
  CORS_ORIGIN: "http://p.test",
  PAYMENTS_WORKER_URL: "https://w.test",
};
let caido = false,
  tg = [],
  llamadas = 0,
  wenv;
const espera = [];
const cx = { waitUntil: (p) => espera.push(p), passThroughOnException() {} };
const fin = async () => {
  while (espera.length) await espera.shift();
};
const J = (o, s = 200) => new Response(JSON.stringify(o), { status: s });
globalThis.fetch = async (u, i = {}) => {
  u = String(u);
  if (u.includes("api.telegram.org")) {
    tg.push(JSON.parse(i.body).text);
    return J({ ok: true });
  }
  if (u.startsWith("https://w.test")) return w.fetch(new Request(u, i), wenv, cx);
  if (u.includes("crm.test")) {
    if (u.endsWith("/config/precios")) llamadas++;
    if (caido) throw new Error("red");
    return m.default.fetch(new Request(u, i), env2, cx);
  }
  if (u.includes("api.stripe.com")) return J({ id: "cs_1", url: "https://stripe/x" });
  throw new Error(u);
};
const E = (o = {}) =>
  (wenv = {
    TELEGRAM_BOT_TOKEN: "t",
    TELEGRAM_CHAT_ID: "1",
    FAILED_BOOKINGS_KV: KV(),
    RATE_LIMIT_KV: null,
    PRICE_SECRET: "p",
    STRIPE_SECRET_KEY: "x",
    CRM_API_URL: "https://crm.test",
    CRM_API_TOKEN: "c",
    ...o,
  });
const cot = async (e, o = {}) => {
  const r = await w.fetch(
    new Request("https://w/calculate-price", {
      method: "POST",
      body: JSON.stringify({
        zonaOrigen: "AEROPUERTO CANCUN",
        zonaDestino: "ZONA HOTELERA DE CANCUN",
        vehiculo: "COMFORT VAN",
        tipo: "SENCILLO",
        currency: "USD",
        fecha: "2027-03-01",
        ...o,
      }),
    }),
    e,
    cx,
  );
  const d = await r.json();
  await fin();
  return d;
};
const conf = async (e) => {
  const r = await w.fetch(new Request("https://w/config"), e, cx);
  const d = await r.json();
  await fin();
  return d;
};
const pone = async (cambios, quien = "tadm") => {
  const r = await m.default.fetch(
    new Request("https://x/config", {
      method: "PATCH",
      headers: {
        cookie: "__Host-crm_session=" + quien,
        origin: "http://p.test",
        "content-type": "application/json",
      },
      body: JSON.stringify({ cambios }),
    }),
    env2,
    cx,
  );
  return { s: r.status, ...(await r.json()) };
};
const P = "precios.premium_pct",
  F = "precios.recargos_fechas";
const DEF = '[{"desde":"2026-12-31","hasta":"2027-01-01","pct":10}]';
let e = E(),
  d;
d = await conf(e);
ok("por defecto: 15 y fin de año", d.premiumPct === 15 && JSON.stringify(d.recargos) === DEF, d);
const lista = (await cot(e)).amount;
ok("economy: precio de lista (52)", lista === 52, lista);
ok("premium +15%", (await cot(e, { tarifa: "premium" })).amount === Math.round(52 * 1.15));
ok("31 dic +10%", (await cot(e, { fecha: "2026-12-31" })).amount === 57);
ok("guarda copia en KV", e.FAILED_BOOKINGS_KV.d.has("crmprecios"));
ok("una sola consulta al CRM en 30 s", llamadas === 1, llamadas);
let r = await pone({
  [P]: 20,
  [F]: JSON.stringify([
    { desde: "2027-04-01", hasta: "2027-04-05", pct: 30 },
    { desde: "2027-03-01", hasta: "2027-03-01", pct: 25 },
  ]),
});
ok("admin guarda", r.s === 200 && r.cambios === 2, r);
pasa();
ok(
  "cambio aplicado: premium 20 sobre 25",
  (await cot(e, { tarifa: "premium" })).amount === Math.round(Math.round(52 * 1.25) * 1.2),
);
ok("31 dic ya sin recargo", (await cot(e, { fecha: "2026-12-31" })).amount === 52);
d = await cot(e, {
  tramos: [
    {
      zonaOrigen: "AEROPUERTO CANCUN",
      zonaDestino: "ZONA HOTELERA DE CANCUN",
      vehiculo: "COMFORT VAN",
      fecha: "2027-04-05",
      tarifa: "premium",
    },
    {
      zonaOrigen: "AEROPUERTO CANCUN",
      zonaDestino: "ZONA HOTELERA DE CANCUN",
      vehiculo: "COMFORT VAN",
      fecha: "2027-05-05",
    },
  ],
});
ok("multiruta: por tramo", d.amount === Math.round(Math.round(52 * 1.3) * 1.2) + 52, d);
ok(
  "redondo: ida y regreso por separado",
  (await cot(e, { tipo: "REDONDO", fechaRegreso: "2027-04-01" })).amount === 65 + 68,
);
// cobro con token y cambio entre cotizar y pagar
const q = await cot(e);
const pagar = (t) =>
  w
    .fetch(
      new Request("https://w/process-payment", {
        method: "POST",
        body: JSON.stringify({
          method: "stripe",
          action: "create-checkout-session",
          priceToken: t,
          amount: 1,
          currency: "USD",
          bookingCode: "LTR-1",
          customerEmail: "a@b.co",
          customerName: "Ana",
          fecha: "2027-03-01",
          hora: "10:00 AM",
          successUrl: "https://luxurytransfersriviera.com.mx/a",
          cancelUrl: "https://luxurytransfersriviera.com.mx/b",
        }),
      }),
      e,
      cx,
    )
    .then(async (r) => ({ s: r.status, ...(await r.json()) }));
d = await pagar(q.priceToken);
ok("se puede pagar lo cotizado", d.s === 200, d);
await pone({ [F]: "[]" });
pasa();
d = await pagar(q.priceToken);
ok("si cambió el recargo pide recotizar", d.s === 400 && /quote again/.test(d.error), d);
// respaldo
await pone({ [P]: 33 });
pasa();
await conf(e);
tg = [];
caido = true;
pasa();
d = await conf(e);
ok("CRM caído: sigue con lo del admin (memoria)", d.premiumPct === 33 && d.recargos.length === 0, d);
k.olvidar();
d = await conf(e);
ok("CRM caído e instancia nueva: usa la copia de KV", d.premiumPct === 33 && d.recargos.length === 0, d);
await fin();
ok("sin avisos falsos", !tg.length, tg);
k.olvidar();
let e2 = E();
d = await conf(e2);
ok(
  "sin copia: valores de respaldo y aviso",
  d.premiumPct === 15 && JSON.stringify(d.recargos) === DEF && tg.length === 1 && /RESPALDO/.test(tg[0]),
  [d, tg],
);
k.olvidar();
d = await conf(E({ PREMIUM_PCT: "12", RECARGOS_FECHAS: "[]" }));
ok("sin copia: respeta las variables del worker", d.premiumPct === 12 && !d.recargos.length, d);
k.olvidar();
e2 = E();
d = await conf(e2);
caido = false;
pasa();
d = await conf(e2);
ok("al volver el CRM usa lo del admin", d.premiumPct === 33, d);
dbRota = true;
pasa();
d = await conf(e2);
ok("base del CRM caída: NO vuelve a los valores por defecto", d.premiumPct === 33, d);
dbRota = false;
await pone({ [P]: 0 });
pasa();
d = await cot(e2, { tarifa: "premium" });
ok("0 = sin Premium", /not available/.test(d.error), d);
ok("economy sigue", (await cot(e2)).amount === 52);
// permisos y validación
r = await pone({ [P]: 50 }, "tage");
ok("agente sin permiso: 403", r.s === 403, r);
sq.prepare(
  "INSERT INTO usuario_permiso(usuario_id,permiso) VALUES((SELECT id FROM usuario WHERE rol='agente'),'config.editar')",
).run();
r = await pone({ [P]: 50 }, "tage");
ok("agente con config.editar: 403, solo admin", r.s === 403 && /administrador/.test(r.error), r);
for (const [n, v] of [
  ["texto", "x"],
  ["no lista", "{}"],
  ["fecha inexistente", '[{"desde":"2027-02-30","hasta":"2027-03-01","pct":5}]'],
  ["sin fecha", '[{"desde":"","hasta":"","pct":5}]'],
  ["al revés", '[{"desde":"2027-03-02","hasta":"2027-03-01","pct":5}]'],
  ["pct 0", '[{"desde":"2027-03-02","hasta":"2027-03-02","pct":0}]'],
  ["pct 101", '[{"desde":"2027-03-02","hasta":"2027-03-02","pct":101}]'],
  ["null", "[null]"],
  ["pct vacío", '[{"desde":"2027-03-02","hasta":"2027-03-02","pct":""}]'],
]) {
  r = await pone({ [F]: v });
  ok("rechaza " + n, r.s === 400, r);
}
r = await pone({ [P]: 101 });
ok("rechaza premium 101", r.s === 400);
ok(
  "/config/precios pide token",
  (
    await m.default.fetch(
      new Request("https://x/config/precios", {
        headers: { cookie: "__Host-crm_session=tadm", origin: "http://p.test" },
      }),
      env2,
      cx,
    )
  ).status === 401,
);
await pone({ [P]: null, [F]: null });
pasa();
d = await conf(e2);
ok("restablecer vuelve a 15 y fin de año", d.premiumPct === 15 && JSON.stringify(d.recargos) === DEF, d);
ok(
  "historial guarda quién",
  sq
    .prepare(
      "SELECT count(*) n FROM configuracion_historial WHERE clave LIKE 'precios.%' AND usuario_id IS NOT NULL",
    )
    .get().n >= 6,
);
const prob = async () =>
  (
    await m.default.fetch(
      new Request("https://x/config/probar/worker", {
        method: "POST",
        headers: { cookie: "__Host-crm_session=tadm", origin: "http://p.test" },
      }),
      env2,
      cx,
    )
  ).json();
wenv = e2;
d = await prob();
ok("verificar: coinciden", d.precios_coinciden === true, d);
await pone({ [P]: 18 });
d = await prob();
ok("verificar: detecta diferencia", d.precios_coinciden === false, d);
// ── tipo de cambio ──
const M = "moneda.mxn_por_usd",
  C = "moneda.mxn_por_cad";
await pone({ [P]: null });
k.olvidar();
e = E({ TIPO_CAMBIO_MXN: "10", TIPO_CAMBIO_CAD: "1" });
ok(
  "TC del CRM, no de la variable",
  (await cot(e, { currency: "MXN" })).amount === Math.round(52 * 18.5) &&
    (await cot(e, { currency: "CAD" })).amount === Math.round((52 * 18.5) / 11.5),
);
r = await pone({ [M]: 20, [C]: 12 });
ok("admin cambia tasas", r.s === 200, r);
pasa();
ok(
  "MXN y CAD nuevos",
  (await cot(e, { currency: "MXN" })).amount === 1040 &&
    (await cot(e, { currency: "CAD" })).amount === Math.round((52 * 20) / 12),
);
ok("USD no cambia", (await cot(e)).amount === 52);
d = await cot(e, {
  currency: "MXN",
  tramos: [
    {
      zonaOrigen: "AEROPUERTO CANCUN",
      zonaDestino: "ZONA HOTELERA DE CANCUN",
      vehiculo: "COMFORT VAN",
      fecha: "2027-05-05",
      sillas: { bebe: 1 },
    },
  ],
});
ok("multiruta con silla en MXN", d.amount === 1040 + 360, d);
tg = [];
caido = true;
pasa();
ok("CRM caído: misma tasa (memoria)", (await cot(e, { currency: "MXN" })).amount === 1040);
k.olvidar();
ok("CRM caído: misma tasa (KV)", (await cot(e, { currency: "CAD" })).amount === Math.round((52 * 20) / 12));
ok("un tropiezo no avisa", !tg.length, tg);
off += 16 * 6e4;
await cot(e);
ok("a los 15 min avisa una vez", tg.length === 1 && /ÚLTIMA COPIA/.test(tg[0]) && /20 MXN/.test(tg[0]), tg);
pasa();
await cot(e);
ok("no repite", tg.length === 1);
k.olvidar();
d = await conf(E({ TIPO_CAMBIO_MXN: "17", TIPO_CAMBIO_CAD: "1.38" }));
ok("sin copia: nunca menos que el respaldo", d.tcMXN === 19.5 && d.tcCAD === 1.46, d);
k.olvidar();
d = await conf(E({ TIPO_CAMBIO_MXN: "20.1", TIPO_CAMBIO_CAD: "1.7" }));
ok("sin copia: usa la variable si es más alta", d.tcMXN === 20.1 && d.tcCAD === 1.7, d);
caido = false;
k.olvidar();
e = E();
await conf(e);
sq.prepare("UPDATE configuracion SET valor='2' WHERE clave=?").run(M);
pasa();
d = await conf(e);
ok("tasa absurda en la base: se ignora", d.tcMXN === 20, d);
sq.prepare("UPDATE configuracion SET valor='20' WHERE clave=?").run(M);
for (const [n, x] of [
  ["1.85", { [M]: 1.85 }],
  ["CAD absurdo", { [M]: 12, [C]: 30 }],
  ["solo una y no cuadra", { [C]: 29 }],
]) {
  r = await pone(x);
  ok("rechaza " + n, r.s === 400, r);
}
r = await pone({ [M]: 21 }, "tage");
ok("TC: agente 403", r.s === 403, r);
wenv = e;
pasa();
d = await prob();
ok("verificar TC coincide", d.coincide === true, d);
await pone({ [M]: null, [C]: null });
ok("restablecer tasas", (await prob()).crm.mxn_por_usd === 18.5);
log(`total ${tot}, fallos ${bad}`);
process.exit(0);
