// Fase S3: devolver la diferencia (Stripe y a mano), tope de Stripe por traslado también al cancelar y
// reconocimiento de los reembolsos del CRM en el aviso de Stripe. API y worker reales; solo Stripe está simulado.
import { createHmac } from "node:crypto";
import { m, sq, DB, ins, res as crear, adm as idAdmin, cargarWorker } from "../base.mjs";

const w = (await cargarWorker()).default;
const log = console.log;
console.log = () => {}; // los registros del worker no interesan aquí
console.error = () => {};
// El worker espera 20 s antes de avisar de un reembolso.
const esperar = globalThis.setTimeout;
globalThis.setTimeout = (f, ms, ...a) => esperar(f, ms === 20000 ? 0 : ms, ...a);

let tot = 0;
let bad = 0;
const ok = (n, c, x) => {
  tot++;
  if (!c) bad++;
  log(c ? "OK  " : "FAIL", n, c ? "" : JSON.stringify(x));
};
const igual = (n, a, b) => ok(n, JSON.stringify(a) === JSON.stringify(b), { obtenido: a, esperado: b });

let guardadoFalla = false;
const base = {
  ...DB,
  batch: async (l) => {
    if (guardadoFalla && l.some((s) => /INSERT INTO reembolso /.test(s.q))) throw new Error("D1_ERROR: sin espacio");
    return DB.batch(l);
  },
};
const env = {
  DB: base,
  CORS_ORIGIN: "http://p.test",
  PANEL_ORIGIN: "http://localhost:4321",
  CRM_API_TOKEN: "svc",
  PAYMENTS_WORKER_URL: "https://w.test",
};
const wenv = {
  STRIPE_SECRET_KEY: "x",
  STRIPE_WEBHOOK_SECRET: "inventado",
  CRM_API_URL: "https://crm.test",
  CRM_API_TOKEN: "svc",
};
const espera = [];
const cx = { waitUntil: (p) => void espera.push(Promise.resolve(p).catch(() => {})), passThroughOnException() {} };
const fin = async () => {
  while (espera.length) await espera.shift();
};

// ── Stripe simulado ──
const cobros = new Map(); // cs_… → { n, monto, meta, reembolsos }
const porClave = new Map(); // idempotencia
let nre = 0;
let falla = 0; // falla la devolución número N
let conLista = true; // ¿el worker consigue leer la lista de reembolsos?
const devuelto = (k) => k.reembolsos.reduce((s, x) => s + x.amount, 0);
const reembolsar = (k, centavos, metadata = {}) => {
  const x = { id: `re_${++nre}`, amount: centavos, currency: "usd", status: "succeeded", metadata };
  k.reembolsos.push(x);
  return x;
};
globalThis.fetch = async (u, o = {}) => {
  u = String(u);
  if (u.startsWith("https://crm.test")) return m.default.fetch(new Request(u, o), env, cx);
  if (u.startsWith("https://w.test")) return w.fetch(new Request(u, o), wenv, cx);
  const url = new URL(u);
  const p = url.pathname.split("/");
  if (url.host !== "api.stripe.com") throw new Error("sin red: " + u);
  if (p[2] === "checkout") return Response.json({ payment_intent: p[4].replace("cs_", "pi_") });
  if (p[2] === "payment_intents") {
    const k = cobros.get(p[3].replace("pi_", "cs_"));
    return Response.json({
      metadata: k.meta,
      latest_charge: { paid: true, amount: k.monto, amount_refunded: devuelto(k), currency: "usd", metadata: k.meta },
    });
  }
  if (p[2] === "refunds" && o.method === "POST") {
    const clave = o.headers["Idempotency-Key"];
    if (porClave.has(clave)) return Response.json(porClave.get(clave));
    if (falla && --falla === 0) return Response.json({ error: { message: "saldo insuficiente" } }, { status: 400 });
    const f = new URLSearchParams(o.body);
    const meta = Object.fromEntries([...f].filter(([k]) => k.startsWith("metadata[")).map(([k, v]) => [k.slice(9, -1), v]));
    const x = reembolsar(cobros.get(f.get("payment_intent").replace("pi_", "cs_")), Number(f.get("amount")), meta);
    porClave.set(clave, x);
    return Response.json(x);
  }
  if (p[2] === "refunds") {
    if (!conLista) return Response.json({ error: {} }, { status: 500 });
    return Response.json({ has_more: false, data: cobros.get(url.searchParams.get("charge").replace("ch_", "cs_")).reembolsos });
  }
  throw new Error("sin red: " + u);
};
/** Stripe manda charge.refunded al worker, sea quien sea quien hizo el reembolso. */
const avisar = async (cs) => {
  const k = cobros.get(cs);
  const object = { id: cs.replace("cs_", "ch_"), amount_refunded: devuelto(k), currency: "usd", metadata: k.meta };
  const texto = JSON.stringify({ id: "evt", type: "charge.refunded", data: { object } });
  const t = Math.floor(Date.now() / 1000);
  const v1 = createHmac("sha256", "inventado").update(`${t}.${texto}`).digest("hex");
  await w.fetch(
    new Request("https://w.test/stripe-webhook", { method: "POST", body: texto, headers: { "stripe-signature": `t=${t},v1=${v1}` } }),
    wenv,
    cx,
  );
  await fin();
};
const desdeStripe = async (cs, monto) => {
  reembolsar(cobros.get(cs), monto * 100);
  await avisar(cs);
};

const llamar = async (token, met, ruta, body) => {
  const r = await m.default.fetch(
    new Request("https://crm.test" + ruta, {
      method: met,
      headers: { origin: "http://p.test", "content-type": "application/json", cookie: `__Host-crm_session=${token}` },
      body: body && JSON.stringify(body),
    }),
    env,
    cx,
  );
  await fin();
  return { s: r.status, d: await r.json() };
};
const adm = (...a) => llamar("tadm", ...a);
const age = (...a) => llamar("tage", ...a);

let ng = 0;
let codigo = "";
/** Reserva con un traslado por cada precio. */
const reserva = (...montos) => {
  codigo = `LTR-S3${++ng}`;
  return montos.map((monto, i) =>
    crear(
      montos.length === 1
        ? { codigo, monto }
        : { codigo: `${codigo}-${i + 1}`, reserva_padre: codigo, tramo_indice: i + 1, tramos_total: montos.length, monto },
    ),
  );
};
let nc = 0;
/** Pago por enlace de Stripe repartido: `partes` = [[traslado, monto], …]. Devuelve la sesión. */
const stripe = (...partes) => {
  const monto = partes.reduce((s, [, x]) => s + x, 0);
  const cs = `cs_${++nc}`;
  const id = ins("pago", {
    reserva_id: partes[0][0], tipo: "total", concepto: "total", metodo: "stripe", origen: "enlace_crm",
    estado: "confirmado", monto, moneda: "USD", referencia: cs,
  });
  for (const [r, x] of partes) ins("pago_aplicacion", { pago_id: id, reserva_id: r, monto: x });
  cobros.set(cs, { monto: monto * 100, meta: { crmPagoId: String(id), crmReserva: codigo }, reembolsos: [] });
  return cs;
};
/** Pago hecho en la web: una sesión, una fila por traslado. */
const web = (...partes) => {
  const cs = `cs_${++nc}`;
  for (const [r, monto] of partes)
    ins("pago", { reserva_id: r, tipo: "total", metodo: "stripe", origen: "web", estado: "confirmado", monto, moneda: "USD", referencia: cs });
  cobros.set(cs, { monto: partes.reduce((s, [, x]) => s + x, 0) * 100, meta: { bookingCode: codigo }, reembolsos: [] });
  return cs;
};
const efectivo = (r, monto) => adm("POST", `/reservas/${r}/pagos`, { metodo: "efectivo", monto_recibido: monto });
const precio = (r, monto) => adm("PATCH", "/reservas/" + r, { monto, motivo: "Cambio de prueba" });
const devolver = (r, b = {}, quien = adm) => quien("POST", `/reservas/${r}/pagos/devolver-diferencia`, b);
const cancelar = (r, o = {}) =>
  adm("POST", `/reservas/${r}/accion`, { accion: "cancelar", motivo: "Prueba", reembolso: "total", reembolso_via: "stripe", ...o });
const S = async (r) => {
  const { saldo: s } = (await adm("GET", "/reservas/" + r)).d;
  return [s.total, s.cobrado, s.por_cobrar, s.a_favor];
};
const fila = (r) => ({ ...sq.prepare("SELECT * FROM reserva WHERE id=?").get(r) });
const libro = (r) =>
  sq.prepare("SELECT monto, via, metodo, concepto FROM reembolso WHERE reserva_id=? ORDER BY id").all(r).map((x) => Object.values(x));
const vista = async (r, quien = adm) => (await quien("GET", `/reservas/${r}/pagos`)).d.devolucion;
const pendientes = async (r) => (await adm("GET", `/reservas/${r}/pagos`)).d.reembolsos_stripe.map((x) => x.por_asignar);
const enStripe = (cs) => cobros.get(cs).reembolsos.map((x) => x.amount / 100);
const actividad = (r) =>
  sq.prepare("SELECT detalle, usuario_id FROM actividad WHERE accion='reserva.devolver_diferencia' AND entidad_id=?").all(String(r)).map((x) => ({ ...JSON.parse(x.detalle), usuario: x.usuario_id }));
const eventos = (r) => sq.prepare("SELECT detalle FROM reserva_evento WHERE reserva_id=? ORDER BY id").all(r).map((x) => x.detalle);
let x, r, g, cs, cs2, v;

log("── 1. Permisos y límites");
[r] = reserva(100);
cs = stripe([r, 100]);
x = await devolver(r);
ok("sin saldo a favor: 400", x.s === 400 && /no tiene saldo a favor/.test(x.d.error), x);
await precio(r, 70);
igual("estado antes: pagado, con 30 a favor", [await S(r), fila(r).estado_pago], [[70, 100, 0, 30], "pagado"]);
x = await devolver(r, {}, age);
ok("un agente no puede: 403", x.s === 403 && enStripe(cs).length === 0, x);
igual("ni ve las cifras de la devolución", await vista(r, age), null);
v = await vista(r);
igual("el diálogo recibe máximos y concepto", [v.maximo, v.stripe, v.concepto, v.por_cobrar_otros], [30, 30, `Reembolso por diferencia de reserva ${codigo}`, 0]);
for (const b of [{ monto: 31 }, { monto: 0 }, { monto: -1 }, { monto: "abc" }, { stripe: 20, manual: 11, metodo: "efectivo" }, { stripe: -5, manual: 10, metodo: "efectivo" }, { monto: 10, stripe: 10, manual: 5, metodo: "efectivo" }]) {
  x = await devolver(r, b);
  ok(`${JSON.stringify(b)}: 400`, x.s === 400, x);
}
x = await devolver(r, { monto: 10, stripe: 0 });
ok("parte manual sin método: 400", x.s === 400 && /metodo/.test(x.d.error), x);
x = await devolver(r, { monto: 0.5, stripe: 0.5 });
ok("Stripe por debajo de su mínimo: 400 y ofrece la vía manual", x.s === 400 && /manual/.test(x.d.error), x);
igual("nada de esto movió dinero", [enStripe(cs), libro(r)], [[], []]);

log("── 2. Devolución parcial y total por Stripe");
x = await devolver(r, { monto: 10 });
igual("parcial", [x.s, x.d.stripe, x.d.manual, await S(r)], [200, 10, 0, [70, 90, 0, 20]]);
x = await devolver(r);
igual("el resto, por defecto todo por Stripe", [x.s, x.d.devuelto, await S(r), fila(r).estado_pago], [200, 20, [70, 70, 0, 0], "pagado"]);
igual("en el libro, con concepto diferencia", libro(r), [[10, "stripe", "stripe", "diferencia"], [20, "stripe", "stripe", "diferencia"]]);
const md = cobros.get(cs).reembolsos[0].metadata;
ok("concepto e identificador en Stripe", md.concepto === `Reembolso por diferencia de reserva ${codigo}` && /^crm-/.test(md.crmReembolsoId) && md.origen === "crm", md);
ok("evento en el historial", eventos(r).some((e) => e.includes("Reembolso por diferencia") && e.includes("re_1")), eventos(r));
ok("Actividad: quién, monto y vías", actividad(r).length === 2 && actividad(r)[0].monto === 10 && /Stripe 10 USD/.test(actividad(r)[0].vias) && actividad(r)[0].usuario === idAdmin, actividad(r));
await avisar(cs);
await avisar(cs);
igual("el aviso de Stripe de lo que hizo el CRM no duplica", [libro(r).length, await S(r)], [2, [70, 70, 0, 0]]);

log("── 3. Caso de referencia y grupos");
g = reserva(1000, 1000);
cs = stripe([g[0], 1000], [g[1], 1000]);
await precio(g[0], 900);
x = await devolver(g[0]);
igual("1000 y 1000, T1 baja a 900: devuelve 100 y no toca T2", [x.d.stripe, await S(g[0]), await S(g[1])], [100, [900, 900, 0, 0], [1000, 1000, 0, 0]]);
await avisar(cs);
igual("con el aviso, sin duplicar ni dejar nada por asignar", [await S(g[0]), await S(g[1]), await pendientes(g[0])], [[900, 900, 0, 0], [1000, 1000, 0, 0], []]);
g = reserva(100, 200, 300);
cs = stripe([g[0], 100], [g[1], 200], [g[2], 300]);
await precio(g[1], 150);
await precio(g[2], 340);
v = await vista(g[1]);
igual("grupo de tres: concepto y aviso de por cobrar en otro", [v.concepto, v.por_cobrar_otros], [`Reembolso por diferencia de reserva ${codigo} · traslado 2 de 3`, 40]);
x = await devolver(g[1], { monto: 50 });
igual("se devuelve sin bloquear", [x.s, await S(g[0]), await S(g[1]), await S(g[2])], [200, [100, 100, 0, 0], [150, 150, 0, 0], [340, 300, 40, 0]]);
igual("estados", g.map((i) => fila(i).estado_pago), ["pagado", "pagado", "pendiente"]);

log("── 4. Tope de Stripe por traslado");
g = reserva(100, 100);
cs = stripe([g[0], 30], [g[1], 100]);
await adm("POST", `/reservas/${g[0]}/pagos`, { metodo: "efectivo", monto_recibido: 70, traslado_id: g[0] });
await precio(g[0], 50);
v = await vista(g[0]);
igual("solo la parte aplicada a este traslado", [v.maximo, v.stripe], [50, 30]);
x = await devolver(g[0], { stripe: 50, manual: 0 });
ok("más que eso por Stripe: 400", x.s === 400 && enStripe(cs).length === 0, x);
x = await devolver(g[0], { metodo: "transferencia", nota: "SPEI 123" });
igual("mixto: Stripe hasta el máximo y el resto a mano", [x.d.stripe, x.d.manual, await S(g[0]), await S(g[1])], [30, 20, [50, 50, 0, 0], [100, 100, 0, 0]]);
igual("las dos filas en el libro", libro(g[0]), [[30, "stripe", "stripe", "diferencia"], [20, "registro", "transferencia", "diferencia"]]);
ok("con la nota", sq.prepare("SELECT nota FROM reembolso WHERE reserva_id=? AND via='registro'").get(g[0]).nota === "SPEI 123");
await avisar(cs);
igual("aviso tras una mixta: nada nuevo", [libro(g[0]).length, await pendientes(g[0])], [2, []]);

[r] = reserva(100);
cs = stripe([r, 40]);
cs2 = stripe([r, 60]);
await precio(r, 20);
x = await devolver(r);
igual("varios pagos: del más reciente al más antiguo, cada uno con su tope", [enStripe(cs2), enStripe(cs), x.d.pagos.map((p) => [p.referencia, p.monto, p.estado])], [[60], [20], [[cs2, 60, "devuelto"], [cs, 20, "devuelto"]]]);

[r] = reserva(100);
await efectivo(r, 100);
await precio(r, 60);
v = await vista(r);
igual("pagado en efectivo: solo manual", [v.maximo, v.stripe], [40, 0]);
x = await devolver(r, { metodo: "efectivo" });
igual("todo a mano", [x.d.stripe, x.d.manual, await S(r), libro(r)], [0, 40, [60, 60, 0, 0], [[40, "registro", "efectivo", "diferencia"]]]);
[r] = reserva(100);
cs = stripe([r, 100]);
await precio(r, 60);
x = await devolver(r, { stripe: 0, manual: 40, metodo: "terminal" });
igual("pagado por Stripe pero devuelto a mano", [enStripe(cs), await S(r)], [[], [60, 60, 0, 0]]);
[r] = reserva(100);
cs = stripe([r, 100]);
await precio(r, 99.5);
v = await vista(r);
igual("diferencia menor al mínimo de Stripe: propone solo manual", [v.maximo, v.stripe, v.bajo_minimo], [0.5, 0, true]);
x = await devolver(r, { metodo: "efectivo" });
igual("y se registra a mano", [x.s, await S(r)], [200, [99.5, 99.5, 0, 0]]);
[r] = reserva(100);
await efectivo(r, 100);
await precio(r, 60);
const una = { monto: 20, a_favor: 40, metodo: "efectivo" };
x = await Promise.all([devolver(r, una), devolver(r, una)]);
igual("doble clic a mano: una sola vez", [x.map((k) => k.s).sort(), await S(r)], [[200, 409], [60, 80, 0, 20]]);
[r] = reserva(100);
cs = stripe([r, 100]);
await precio(r, 60);
x = await Promise.all([devolver(r, { monto: 20, a_favor: 40 }), devolver(r, { monto: 20, a_favor: 40 })]);
igual("doble clic por Stripe: una sola vez", [x.map((k) => k.s).sort(), enStripe(cs), await S(r)], [[200, 409], [20], [60, 80, 0, 20]]);

log("── 5. Fallos");
[r] = reserva(100);
cs = stripe([r, 100]);
await precio(r, 60);
falla = 1;
x = await devolver(r, { stripe: 30, manual: 10, metodo: "efectivo" });
ok("Stripe falla: motivo claro", x.s === 502 && /saldo insuficiente/.test(x.d.error) && /No se hizo ningún cambio/.test(x.d.error), x);
igual("y no se guarda nada, ni la parte manual", [libro(r), await S(r), actividad(r).length], [[], [60, 100, 0, 40], 0]);

[r] = reserva(100);
cs = stripe([r, 40]);
cs2 = stripe([r, 60]);
await precio(r, 10);
falla = 2;
x = await devolver(r, { stripe: 80, manual: 10, metodo: "efectivo" });
igual("falla el segundo pago: dice cuánto salió y cuánto no", [x.s, x.d.parcial, x.d.devuelto, x.d.pendiente, x.d.pagos.map((p) => [p.monto, p.estado])], [502, true, 60, 30, [[60, "devuelto"], [20, "fallo"]]]);
ok("en palabras", /Se devolvieron 60 USD/.test(x.d.error) && /NO se devolvieron 30 USD/.test(x.d.error), x.d.error);
igual("se registra lo que salió y el resto queda a favor", [libro(r), await S(r)], [[[60, "stripe", "stripe", "diferencia"]], [10, 40, 0, 30]]);
x = await devolver(r);
igual("al reintentar sale el resto, sin repetir lo anterior", [x.s, enStripe(cs), enStripe(cs2), await S(r)], [200, [30], [60], [10, 10, 0, 0]]);

[r] = reserva(100);
cs = stripe([r, 100]);
await precio(r, 60);
guardadoFalla = true;
x = await devolver(r);
guardadoFalla = false;
ok("Stripe sí, guardado no: el mensaje de recuperación que ya existía", x.s === 500 && /SÍ se hizo en Stripe \(re_\d+\)/.test(x.d.error) && /por asignar/.test(x.d.error), x);
igual("todavía sin registrar", libro(r).length, 0);
await avisar(cs);
igual("el aviso de Stripe lo registra solo", [libro(r), await S(r)], [[[40, "stripe", "stripe", "otro"]], [60, 60, 0, 0]]);
ok("con su identificador", /^re_/.test(sq.prepare("SELECT stripe_refund_id AS i FROM reembolso WHERE reserva_id=?").get(r).i));
await avisar(cs);
igual("y no se repite", libro(r).length, 1);

[r] = reserva(100);
cs = stripe([r, 100]);
await precio(r, 60);
guardadoFalla = true;
await devolver(r);
guardadoFalla = false;
x = await devolver(r);
igual("reintentar antes del aviso no devuelve dos veces", [x.s, enStripe(cs), await S(r)], [200, [40], [60, 60, 0, 0]]);
await avisar(cs);
igual("ni cuando llega el aviso", libro(r).length, 1);

g = reserva(100, 100);
cs = stripe([g[0], 100], [g[1], 100]);
await precio(g[0], 60);
guardadoFalla = true;
await devolver(g[0]);
guardadoFalla = false;
await avisar(cs);
igual("si el cobro cubría varios, queda por asignar", await pendientes(g[0]), [40]);
x = await devolver(g[0]);
ok("y hasta asignarlo no se devuelve otra vez", x.s === 409 && enStripe(cs).length === 1, x);

log("── 6. Aviso de Stripe: con lista y con acumulado");
for (const lista of [true, false]) {
  conLista = lista;
  const n = lista ? "con lista" : "sin lista";
  [r] = reserva(100);
  cs = web([r, 100]);
  await precio(r, 50);
  await devolver(r, { monto: 20 });
  await avisar(cs);
  igual(`${n}: lo que hizo el CRM no se duplica`, [libro(r).length, await S(r)], [1, [50, 80, 0, 30]]);
  await desdeStripe(cs, 30);
  igual(`${n}: lo hecho en Stripe sí se registra`, [libro(r).map((k) => k[0]), await S(r)], [[20, 30], [50, 50, 0, 0]]);
  await avisar(cs);
  igual(`${n}: repetido, nada`, libro(r).length, 2);
}
conLista = true;
[r] = reserva(100);
cs = web([r, 100]);
await precio(r, 50);
await devolver(r, { stripe: 0, manual: 50, metodo: "efectivo" });
await desdeStripe(cs, 50);
igual("50 a mano y 50 desde Stripe, con lista: cuentan los dos", [libro(r).map((k) => [k[0], k[1]]), await S(r)], [[[50, "registro"], [50, "stripe"]], [50, 0, 50, 0]]);
conLista = false;
[r] = reserva(100);
cs = web([r, 100]);
await precio(r, 50);
await devolver(r, { stripe: 0, manual: 50, metodo: "efectivo" });
await desdeStripe(cs, 50);
igual("sin lista: el acumulado no los distingue (como hasta ahora)", libro(r).length, 1);
conLista = true;
await avisar(cs);
igual("y al llegar la lista se corrige", [libro(r).map((k) => k[0]), (await S(r))[1]], [[50, 50], 0]);
// Mezcla: el primero se registró por el acumulado (sin identificador) y el segundo llega con lista.
conLista = false;
[r] = reserva(100);
cs = web([r, 100]);
await desdeStripe(cs, 25);
conLista = true;
await desdeStripe(cs, 15);
igual("de acumulado a lista: solo lo nuevo", libro(r).map((k) => k[0]), [25, 15]);
[r] = reserva(100);
cs = web([r, 100]);
reembolsar(cobros.get(cs), 3000);
sq.prepare("UPDATE reserva SET monto_reembolsado=30 WHERE id=?").run(r); // versión anterior: sin fila en el libro
await avisar(cs);
igual("reembolso anterior a S1, sin fila: no se cuenta otra vez", [libro(r).length, fila(r).monto_reembolsado], [0, 30]);

log("── 7. Cancelar: nunca se devuelve lo que pagó otro traslado");
g = reserva(100, 200, 300);
cs = stripe([g[0], 100], [g[1], 200], [g[2], 300]);
x = await cancelar(g[1]);
igual("un cobro de tres, se cancela uno: solo su parte", [x.s, enStripe(cs), await S(g[0]), await S(g[2])], [200, [200], [100, 100, 0, 0], [300, 300, 0, 0]]);
await avisar(cs);
igual("y el aviso no deja nada por asignar", await pendientes(g[0]), []);
g = reserva(100, 200);
cs = stripe([g[1], 200]);
await adm("POST", `/reservas/${g[0]}/pagos`, { metodo: "efectivo", monto_recibido: 100, traslado_id: g[0] });
igual("el diálogo de cancelar ofrece solo lo suyo", (({ stripe, stripe_grupo }) => [stripe, stripe_grupo])((await adm("GET", `/reservas/${g[0]}/reembolso-politica`)).d), [0, 200]);
x = await cancelar(g[0]);
ok("pagado en efectivo: no toma lo que otro pagó por Stripe", x.s === 400 && enStripe(cs).length === 0 && fila(g[0]).estado === "confirmada", x);
x = await cancelar(g[0], { reembolso_via: "registro" });
igual("a mano sí", [x.s, await S(g[1])], [200, [200, 200, 0, 0]]);
g = reserva(100, 200);
cs = web([g[0], 100], [g[1], 200]);
x = await cancelar(g[0], { alcance: "todos" });
igual("cancelar todos con un cobro de la web: cada uno lo suyo", [x.s, enStripe(cs), libro(g[0]).map((k) => k[0]), libro(g[1]).map((k) => k[0])], [200, [100, 200], [100], [200]]);
await avisar(cs);
igual("sin duplicados", [libro(g[0]).length, libro(g[1]).length, await pendientes(g[0])], [1, 1, []]);
[r] = reserva(100);
stripe([r, 100]);
await precio(r, 60);
await cancelar(r, { reembolso_via: "registro" });
ok("un traslado cancelado no tiene diferencia que devolver", (await devolver(r)).s === 400);

log("── 8. Cobro manual de la diferencia");
g = reserva(100, 100);
await efectivo(g[0], 200);
await precio(g[0], 90);
await precio(g[1], 140);
const t = (await adm("GET", `/reservas/${g[1]}/pagos`)).d.traslados.find((k) => k.id === g[1]);
// Lo mismo que deja relleno el botón de la tarjeta: concepto, traslado y monto sugerido.
x = await adm("POST", `/reservas/${g[1]}/pagos`, { metodo: "efectivo", concepto: "diferencia", traslado_id: t.id, monto_recibido: t.sugerido });
igual("con los datos de la tarjeta queda todo en cero", [t.sugerido, x.s, await S(g[0]), await S(g[1])], [30, 201, [90, 90, 0, 0], [140, 140, 0, 0]]);

log(`total ${tot}, fallos ${bad}`);
process.exit(bad ? 1 : 0);
