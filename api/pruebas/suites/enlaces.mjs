// Fase S2: enlace por diferencia, enlaces vencidos o cancelados, "Verificar pago", compensación entre traslados y
// reembolsos de Stripe por asignar. Usa la API y el worker de pagos reales; solo Stripe está simulado.
import { createHmac } from "node:crypto";
import { m, sq, DB, ins, res as crear, pago, age as idAgente, cargarWorker } from "../base.mjs";

const w = (await cargarWorker()).default;
const log = console.log;
console.log = () => {}; // los registros del worker no interesan aquí
console.error = () => {};
// El worker espera 20 s antes de avisar de un reembolso.
const esperar = globalThis.setTimeout;
globalThis.setTimeout = (f, ms, ...a) => esperar(f, ms === 20000 ? 0 : ms, ...a);

ins("usuario_permiso", { usuario_id: idAgente, permiso: "pagos.registrar" });
let nr = 0;
const res = (o = {}) => crear({ codigo: `LTR-R${++nr}`, ...o });
let tot = 0;
let bad = 0;
const ok = (n, c, x) => {
  tot++;
  if (!c) bad++;
  log(c ? "OK  " : "FAIL", n, c ? "" : JSON.stringify(x));
};
const igual = (n, a, b) => ok(n, JSON.stringify(a) === JSON.stringify(b), { obtenido: a, esperado: b });

const env = {
  DB,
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
const sesiones = new Map(); // cs_… → { pagada, form }
let stripeError = null; // { status, message } o "caido"
let hayMas = false;
globalThis.fetch = async (u, o = {}) => {
  u = String(u);
  if (u.startsWith("https://crm.test")) return m.default.fetch(new Request(u, o), env, cx);
  if (u.startsWith("https://w.test")) return w.fetch(new Request(u, o), wenv, cx);
  if (!u.startsWith("https://api.stripe.com/v1/checkout/sessions")) throw new Error("sin red: " + u);
  if (stripeError === "caido") throw new Error("timeout");
  if (stripeError)
    return Response.json({ error: { message: stripeError.message } }, { status: stripeError.status });
  if (u.endsWith("/expire")) {
    const s = sesiones.get(u.split("/").at(-2));
    return s.pagada ? Response.json({}, { status: 400 }) : Response.json({ ok: true });
  }
  if (o.method === "POST") {
    const id = `cs_${sesiones.size + 1}`;
    sesiones.set(id, { pagada: false, form: new URLSearchParams(o.body) });
    return Response.json({ id, url: `https://pago.test/${id}` });
  }
  return Response.json({
    has_more: hayMas,
    data: [...sesiones].map(([id, s]) => ({
      id,
      payment_status: s.pagada ? "paid" : "unpaid",
      payment_intent: "pi_" + id,
      amount_total: s.cobrado ?? Number(s.form.get("line_items[0][price_data][unit_amount]")),
      currency: s.form.get("line_items[0][price_data][currency]"),
      created: Math.floor(Date.now() / 1000),
    })),
  });
};

const llamar = async (cabeceras, met, ruta, body) => {
  const r = await m.default.fetch(
    new Request("https://crm.test" + ruta, {
      method: met,
      headers: { origin: "http://p.test", "content-type": "application/json", ...cabeceras },
      body: body && JSON.stringify(body),
    }),
    env,
    cx,
  );
  await fin();
  return { s: r.status, d: await r.json() };
};
const adm = (met, ruta, b) => llamar({ cookie: "__Host-crm_session=tadm" }, met, ruta, b);
const age = (met, ruta, b) => llamar({ cookie: "__Host-crm_session=tage" }, met, ruta, b);
const svc = (ruta, b) => llamar({ authorization: "Bearer svc" }, "POST", ruta, b);

const webhook = async (type, object) => {
  const texto = JSON.stringify({ id: "evt_" + Math.random(), type, data: { object } });
  const t = Math.floor(Date.now() / 1000);
  const v1 = createHmac("sha256", "inventado").update(`${t}.${texto}`).digest("hex");
  const r = await w.fetch(
    new Request("https://w.test/stripe-webhook", {
      method: "POST",
      body: texto,
      headers: { "stripe-signature": `t=${t},v1=${v1}` },
    }),
    wenv,
    cx,
  );
  await fin();
  return r.status;
};
const metadatos = (form, prefijo) =>
  Object.fromEntries(
    [...form].flatMap(([k, v]) => (k.startsWith(prefijo + "[") ? [[k.slice(prefijo.length + 1, -1), v]] : [])),
  );
const sesionDe = (pid) => sq.prepare("SELECT referencia AS r FROM pago WHERE id=?").get(pid).r;
/** El cliente paga el enlace en Stripe; el aviso al CRM es aparte. */
const pagarEnStripe = (pid, monto) => {
  const s = sesiones.get(sesionDe(pid));
  s.pagada = true;
  if (monto) s.cobrado = Math.round(monto * 100);
};
const avisarPago = (pid) => {
  const id = sesionDe(pid);
  const s = sesiones.get(id);
  return webhook("checkout.session.completed", {
    id,
    payment_status: "paid",
    payment_intent: "pi_" + id,
    amount_total: s.cobrado ?? Number(s.form.get("line_items[0][price_data][unit_amount]")),
    currency: "usd",
    metadata: metadatos(s.form, "metadata"),
  });
};
/** Reembolso hecho a mano en Stripe sobre un cobro de enlace. `monto`: acumulado. */
const reembolsarEnStripe = (pid, monto, ch = "ch_" + pid) =>
  webhook("charge.refunded", {
    id: ch,
    amount_refunded: Math.round(monto * 100),
    currency: "usd",
    metadata: metadatos(sesiones.get(sesionDe(pid)).form, "payment_intent_data[metadata]"),
  });

const fila = (i) => ({ ...sq.prepare("SELECT * FROM reserva WHERE id=?").get(i) });
const S = async (i) => {
  const { saldo: s } = (await adm("GET", "/reservas/" + i)).d;
  return [s.total, s.cobrado, s.por_cobrar, s.a_favor];
};
const pagos = async (i) => (await adm("GET", `/reservas/${i}/pagos`)).d;
const cobrar = (i, monto, o = {}) =>
  adm("POST", `/reservas/${i}/pagos`, { metodo: "efectivo", monto_recibido: monto, ...o });
const precio = (i, monto) => adm("PATCH", "/reservas/" + i, { monto, motivo: "Cambio de prueba" });
const diferencia = (i, b = {}, quien = adm) => quien("POST", `/reservas/${i}/pagos/enlace-diferencia`, b);
const libro = (pid) => ({ ...sq.prepare("SELECT * FROM pago WHERE id=?").get(pid) });
const reparto = (pid) =>
  sq.prepare("SELECT monto FROM pago_aplicacion WHERE pago_id=? ORDER BY reserva_id").all(pid).map((x) => x.monto);
const eventos = (i) =>
  sq.prepare("SELECT detalle, usuario_id FROM reserva_evento WHERE reserva_id=? ORDER BY id").all(i).map((x) => x.detalle);
const actividad = (accion, i) =>
  sq
    .prepare("SELECT detalle, usuario_id FROM actividad WHERE accion=? AND entidad_id=? ORDER BY id")
    .all(accion, String(i))
    .map((x) => ({ ...JSON.parse(x.detalle), usuario: x.usuario_id }));
const reembolsos = (i) =>
  sq
    .prepare("SELECT monto, via, concepto, motivo, pago_id FROM reembolso WHERE reserva_id=? ORDER BY id")
    .all(i)
    .map((x) => ({ ...x }));
const porAsignar = async (i) => (await pagos(i)).reembolsos_stripe;
let ng = 0;
const grupo = (...montos) => {
  const p = "LTR-S2" + ++ng;
  return montos.map((monto, i) =>
    res({ codigo: `${p}-${i + 1}`, reserva_padre: p, tramo_indice: i + 1, tramos_total: montos.length, monto }),
  );
};
let x, r, g, p, y;

log("── 1. Enlace por diferencia");
r = res();
await cobrar(r, 100);
x = await diferencia(r);
ok("sin saldo por cobrar: 400", x.s === 400 && /no tiene saldo/.test(x.d.error), x);
await precio(r, 150);
x = await diferencia(r, { monto: 20 }, age);
ok("agente con otro monto: 403", x.s === 403, x);
x = await diferencia(r, { monto: 60 }, age);
ok("agente con más: 403", x.s === 403, x);
x = await diferencia(r, { monto: 51 });
ok("administrador con más de lo que falta: 400", x.s === 400, x);
for (const monto of [0, -5, "abc"]) {
  x = await diferencia(r, { monto });
  ok(`administrador con ${monto}: 400`, x.s === 400, x);
}
x = await diferencia(r, { monto: 0.5 });
ok("por debajo del mínimo de Stripe: 400 y lo explica", x.s === 400 && /Stripe no permite/.test(x.d.error), x);
x = await diferencia(r, { monto: 50 }, age);
ok("agente con el monto exacto: se crea", x.s === 201 && x.d.monto === 50 && x.d.moneda === "USD", x);
p = x.d.id;
ok("la respuesta trae el enlace y su vencimiento a 23 h",
  x.d.url === `https://pago.test/${sesionDe(p)}` && Math.abs(new Date(x.d.vence) - Date.now() - 23 * 3600e3) < 5000, x);
igual("queda pendiente, con concepto y traslado", [libro(p).estado, libro(p).concepto, libro(p).reserva_id], ["pendiente", "diferencia", r]);
ok("Actividad: quién y cuánto", actividad("pago.enlace", r)[0]?.monto === 50 && actividad("pago.enlace", r)[0]?.usuario === idAgente, actividad("pago.enlace", r));
y = await diferencia(r);
ok("segundo intento: devuelve el mismo", y.s === 200 && y.d.id === p && y.d.existente && y.d.url === x.d.url && !y.d.aviso, y);
await precio(r, 160);
y = await diferencia(r);
ok("si el saldo cambió, devuelve el mismo y lo avisa", y.d.id === p && /cancélalo/.test(y.d.aviso), y);
await precio(r, 150);
ok("el enlace general no convive con el de diferencia", (await adm("POST", `/reservas/${r}/pagos/enlace`, { monto: 10 })).s === 409);
await avisarPago(p);
igual("al pagarse queda al corriente", [await S(r), fila(r).estado_pago], [[150, 150, 0, 0], "pagado"]);
await avisarPago(p);
igual("el aviso repetido no duplica", [reparto(p), eventos(r).filter((e) => e.includes("Stripe (enlace)")).length], [[50], 1]);

r = res();
await cobrar(r, 100);
await precio(r, 150);
x = await diferencia(r, { monto: 30 });
ok("administrador puede bajarlo", x.s === 201 && x.d.monto === 30, x);
r = res();
await cobrar(r, 100);
await precio(r, 150);
x = await Promise.all([diferencia(r), diferencia(r)]);
ok("doble clic: un solo enlace", sq.prepare("SELECT COUNT(*) n FROM pago WHERE reserva_id=? AND origen='enlace_crm'").get(r).n === 1, x);
r = res({ estado: "cancelada" });
ok("traslado cancelado: 400", (await diferencia(r)).s === 400);

g = grupo(100, 200, 300);
await cobrar(g[0], 600);
await precio(g[1], 260);
x = await diferencia(g[1]);
p = x.d.id;
const visible = sesiones.get(sesionDe(p)).form;
igual("concepto que ve el cliente en Stripe",
  [visible.get("line_items[0][price_data][product_data][name]"), visible.get("payment_intent_data[description]")],
  [`Diferencia de reserva LTR-S2${ng} · traslado 2 de 3`, `Diferencia de reserva LTR-S2${ng} · traslado 2 de 3 (enlace CRM)`]);
await precio(g[2], 310);
x = await diferencia(g[2]);
ok("otro traslado puede tener su propio enlace", x.s === 201 && x.d.monto === 10, x);
await avisarPago(p);
igual("en un grupo de tres va completo a su traslado", reparto(p), [60]);
igual("estados: solo T3 debe", g.map((i) => fila(i).estado_pago), ["pagado", "pagado", "pendiente"]);
await avisarPago(x.d.id);
igual("y al cobrar el otro, los tres pagados", g.map((i) => fila(i).estado_pago), ["pagado", "pagado", "pagado"]);

r = res();
x = await adm("POST", `/reservas/${r}/pagos/enlace`, { monto: 40 });
ok("con un enlace general pendiente: 409", (await diferencia(r)).s === 409);
igual("el enlace general conserva su texto", sesiones.get(sesionDe(x.d.id)).form.get("line_items[0][price_data][product_data][name]"),
  `Luxury Transfers Riviera · ${fila(r).codigo}`);
ok("y también devuelve su vencimiento", !!x.d.vence && !!x.d.url, x);

log("── 2. Mensajes de error al crear el enlace");
r = res();
const intento = () => diferencia(r);
const filas = () => sq.prepare("SELECT COUNT(*) n FROM pago WHERE reserva_id=?").get(r).n;
env.PAYMENTS_WORKER_URL = "";
x = await intento();
ok("CRM sin configurar", x.s === 502 && /no está configurado en el CRM/.test(x.d.error), x);
env.PAYMENTS_WORKER_URL = "https://w.test";
wenv.STRIPE_SECRET_KEY = "";
x = await intento();
ok("worker sin configurar", x.s === 502 && /no está configurado en el worker/.test(x.d.error), x);
wenv.STRIPE_SECRET_KEY = "x";
wenv.CRM_API_TOKEN = "otro";
x = await intento();
ok("token distinto", x.s === 502 && /token/.test(x.d.error), x);
wenv.CRM_API_TOKEN = "svc";
stripeError = { status: 401, message: "Invalid API Key provided: sk_test_abc***123" };
x = await intento();
ok("rechazo de Stripe: motivo real, sin la clave", /Stripe rechazó el enlace: Invalid API Key/.test(x.d.error) && !/sk_test/.test(x.d.error), x);
stripeError = "caido";
x = await intento();
ok("Stripe no responde", x.s === 502 && /Stripe no respondió/.test(x.d.error), x);
stripeError = null;
ok("ningún intento fallido deja un enlace pendiente", filas() === 0);

log("── 3. Enlace vencido o cancelado");
r = res();
x = await diferencia(r);
p = x.d.id;
sq.prepare("UPDATE pago SET created_at = datetime('now','-24 hours') WHERE id=?").run(p);
y = (await pagos(r)).pagos.find((k) => k.id === p);
igual("vencido: no se ofrece como vigente", [y.estado, y.enlace, y.vence], ["vencido", null, null]);
ok("el saldo sigue por cobrar", (await S(r))[2] === 100);
y = await diferencia(r);
ok("y se puede generar otro", y.s === 201 && y.d.id !== p, y);
await adm("POST", `/reservas/${r}/pagos/${y.d.id}/cancelar-enlace`);
await avisarPago(p);
await avisarPago(p);
igual("si Stripe confirma el vencido, se registra una sola vez", [await S(r), reparto(p)], [[100, 100, 0, 0], [100]]);
ok("con nota visible", /Cobro recibido en un enlace vencido/.test(libro(p).nota), libro(p));
ok("y alerta en Actividad", actividad("pago.enlace_tarde", r).length === 1 && /vencido/.test(actividad("pago.enlace_tarde", r)[0].motivo));
p = y.d.id;
igual("cancelado: no se ofrece como vigente", (await pagos(r)).pagos.find((k) => k.id === p).enlace, null);
await avisarPago(p);
igual("cancelado y cobrado por Stripe: el exceso queda a favor", await S(r), [100, 200, 0, 100]);
ok("con su nota", /enlace cancelado/.test(libro(p).nota) && actividad("pago.enlace_tarde", r).length === 2, libro(p));

log("── 4. Verificar pago");
const verificar = (i, pid, quien = adm) => quien("POST", `/reservas/${i}/pagos/${pid}/verificar`);
r = res();
p = (await diferencia(r)).d.id;
x = await verificar(r, p, age);
ok("no pagado: sin cambios", x.d.resultado === "sin_pago" && libro(p).estado === "pendiente" && fila(r).estado_pago === "pendiente", x);
hayMas = true;
x = await verificar(r, p);
ok("si la lista de Stripe viene incompleta, no afirma que no se pagó", x.s === 502 && /Revísalo en Stripe/.test(x.d.error), x);
hayMas = false;
stripeError = "caido";
ok("Stripe caído: error y sin cambios", (await verificar(r, p)).s === 502 && libro(p).estado === "pendiente");
stripeError = null;
pagarEnStripe(p);
x = await Promise.all([verificar(r, p), verificar(r, p), avisarPago(p)]);
igual("pagado: se confirma una sola vez aunque coincida con el aviso",
  [libro(p).estado, reparto(p), eventos(r).filter((e) => e.includes("Stripe (enlace)")).length, await S(r)],
  ["confirmado", [100], 1, [100, 100, 0, 0]]);
ok("verificar otra vez: ya estaba", (await verificar(r, p)).d.resultado === "ya_confirmado");
ok("desde otra reserva: 404", (await verificar(res(), p)).s === 404);

log("── 5. Compensación entre traslados");
g = grupo(1000, 1000);
await cobrar(g[0], 2000);
await precio(g[0], 900);
await precio(g[1], 1552);
y = await pagos(g[1]);
igual("propone 452, no 552", [y.resumen.sugerido, y.traslados[1].sugerido, y.traslados[1].por_cobrar, y.resumen.compensable], [452, 452, 552, 0]);
ok("compensar antes de cobrar: 400", (await adm("POST", `/reservas/${g[0]}/pagos/compensar`)).s === 400);
ok("un enlace general tampoco pide de más", (await adm("POST", `/reservas/${g[0]}/pagos/enlace`, { monto: 552 })).s === 400);
x = await diferencia(g[1]);
ok("el enlace es por 452", x.d.monto === 452, x);
await avisarPago(x.d.id);
igual("tras cobrarlo, los dos en cero", [await S(g[0]), await S(g[1])], [[900, 900, 0, 0], [1552, 1552, 0, 0]]);
igual("y pagados", g.map((i) => fila(i).estado_pago), ["pagado", "pagado"]);
y = (await pagos(g[0])).resumen;
igual("el grupo queda en cero y el total cobrado no cambia", [y.por_cobrar, y.a_favor, y.pagado], [0, 0, 2452]);
const texto = `$100.00 USD de LTR-S2${ng}-1 a LTR-S2${ng}-2`;
ok("evento en los dos traslados", g.every((i) => eventos(i).filter((e) => e.includes(texto)).length === 1));
ok("y en Actividad", actividad("pago.compensar", g[1])[0]?.compensacion === texto, actividad("pago.compensar", g[1]));
igual("el enlace sigue completo en su traslado", reparto(x.d.id), [452]);

g = grupo(1000, 1000);
await cobrar(g[0], 2000);
await precio(g[0], 900);
await precio(g[1], 1552);
await cobrar(g[1], 452, { traslado_id: g[1], concepto: "diferencia" });
igual("con un cobro manual, lo mismo", [await S(g[0]), await S(g[1])], [[900, 900, 0, 0], [1552, 1552, 0, 0]]);

g = grupo(100, 100);
await cobrar(g[0], 200);
await precio(g[0], 73);
await precio(g[1], 127);
y = await pagos(g[0]);
igual("27 y 27: nada que cobrar, se puede compensar", [y.resumen.sugerido, y.resumen.compensable], [0, 27]);
x = await diferencia(g[1]);
ok("no genera un enlace", x.s === 400 && /Compensar/.test(x.d.error), x);
ok("un agente no puede compensar", (await age("POST", `/reservas/${g[0]}/pagos/compensar`)).s === 403);
x = await adm("POST", `/reservas/${g[0]}/pagos/compensar`);
igual("compensar los salda", [x.s, await S(g[0]), await S(g[1]), fila(g[1]).estado_pago], [200, [73, 73, 0, 0], [127, 127, 0, 0], "pagado"]);
ok("repetirlo: 400", (await adm("POST", `/reservas/${g[0]}/pagos/compensar`)).s === 400);

g = grupo(100, 100, 100);
await cobrar(g[0], 300);
await adm("POST", `/reservas/${g[2]}/accion`, { accion: "cancelar", motivo: "Prueba", reembolso: "no" });
await precio(g[0], 150);
y = await pagos(g[0]);
igual("lo cobrado de un cancelado no se usa", [y.resumen.sugerido, y.resumen.compensable], [50, 0]);

g = grupo(100, 100);
p = pago(g[0], 200); // sin aplicación, anterior a la 0033
const otro = pago(g[0], 30);
await precio(g[0], 100);
sq.prepare("INSERT INTO pago_aplicacion VALUES (?, ?, 30, datetime('now'))").run(otro, g[0]);
await precio(g[1], 130);
y = await pagos(g[0]);
if (y.resumen.compensable > 0) await adm("POST", `/reservas/${g[0]}/pagos/compensar`);
igual("pagos antiguos sin reparto: la suma se conserva", [(await S(g[0]))[1] + (await S(g[1]))[1], (await S(g[0]))[2], (await S(g[1]))[2]], [230, 0, 0]);

g = grupo(0.1, 0.2, 100);
await cobrar(g[0], 100.3);
await precio(g[0], 0.2);
await precio(g[1], 0.3);
await precio(g[2], 99.8);
await adm("POST", `/reservas/${g[0]}/pagos/compensar`);
igual("centavos exactos", [await S(g[0]), await S(g[1]), await S(g[2])], [[0.2, 0.2, 0, 0], [0.3, 0.3, 0, 0], [99.8, 99.8, 0, 0]]);

log("── 6. Reembolsos hechos en Stripe");
r = res();
p = (await diferencia(r)).d.id;
await avisarPago(p);
await reembolsarEnStripe(p, 40);
igual("enlace del CRM, un traslado: se registra solo", reembolsos(r),
  [{ monto: 40, via: "stripe", concepto: "otro", motivo: "Reembolso hecho desde Stripe", pago_id: p }]);
igual("y vuelve a deber", [await S(r), fila(r).estado_pago], [[100, 60, 40, 0], "pendiente"]);
await reembolsarEnStripe(p, 40);
igual("aviso repetido: no duplica", reembolsos(r).length, 1);
await reembolsarEnStripe(p, 70);
igual("segundo reembolso parcial: solo lo nuevo", reembolsos(r).map((k) => k.monto), [40, 30]);
await reembolsarEnStripe(p, 40);
igual("un aviso atrasado no cambia nada", reembolsos(r).length, 2);
sq.prepare("UPDATE pago SET monto = 60 WHERE id=?").run(p);
sq.prepare("UPDATE pago_aplicacion SET monto = 60 WHERE pago_id=?").run(p);
await reembolsarEnStripe(p, 100);
igual("tope: nunca más de lo cobrado", [reembolsos(r).length, (await porAsignar(r)).length], [2, 0]);
ok("y avisa en Actividad", actividad("reserva.reembolso_stripe", r).at(-1).pendiente?.includes("pasan de lo cobrado"));

r = res();
p = (await diferencia(r)).d.id;
await avisarPago(p);
ins("reembolso", { grupo_id: fila(r).grupo_id, reserva_id: r, pago_id: p, monto: 25, moneda: "USD", via: "stripe" });
sq.prepare("UPDATE reserva SET monto_reembolsado = 25 WHERE id=?").run(r);
await reembolsarEnStripe(p, 25);
igual("reembolso hecho desde el CRM: no se registra otra vez", reembolsos(r).length, 1);

g = grupo(100, 200);
p = (await adm("POST", `/reservas/${g[0]}/pagos/enlace`, { monto: 300 })).d.id;
await avisarPago(p);
await reembolsarEnStripe(p, 150);
await reembolsarEnStripe(p, 150);
y = await porAsignar(g[1]);
igual("varios traslados: queda por asignar, una vez", y.map((k) => [k.por_asignar, k.moneda, k.cobro]), [[150, "USD", "ch_" + p]]);
igual("sin tocar los saldos", [(await S(g[0]))[1], (await S(g[1]))[1]], [100, 200]);
ok("aparece en Inicio", (await age("GET", "/reservas/reembolsos-stripe")).d.reembolsos.some((k) => k.cobro === "ch_" + p));
const rid = y[0].id;
const asignar = (i, monto, quien = adm) =>
  quien("POST", `/reservas/${g[0]}/reembolsos-stripe/${rid}/asignar`, { reserva_id: i, monto });
ok("un agente no puede asignar", (await asignar(g[0], 50, age)).s === 403);
x = await asignar(g[0], 120);
ok("más de lo cobrado en ese traslado: 400", x.s === 400 && /solo tiene 100/.test(x.d.error), x);
ok("más de lo que falta por asignar: 400", (await asignar(g[1], 151)).s === 400);
ok("un traslado de otra reserva: 400", (await asignar(r, 10)).s === 400);
x = await asignar(g[0], 50);
igual("asignar en partes", [x.s, x.d.por_asignar, await S(g[0]), fila(g[0]).estado_pago], [200, 100, [100, 50, 50, 0], "pendiente"]);
x = await Promise.all([asignar(g[1], 100), asignar(g[1], 100)]);
igual("el resto, una sola vez aunque se repita el clic", [x.map((k) => k.s).sort(), await S(g[1])], [[200, 409], [200, 100, 100, 0]]);
igual("ya no queda nada por asignar", await porAsignar(g[0]), []);
ok("evento con quién y motivo", eventos(g[1]).some((e) => e.includes("Reembolso hecho desde Stripe")) && actividad("reserva.reembolso_asignar", g[1]).length === 1);
await reembolsarEnStripe(p, 200);
igual("otro reembolso del mismo cobro: solo la diferencia", (await porAsignar(g[0])).map((k) => k.por_asignar), [50]);
y = (await porAsignar(g[0]))[0].id;
const descartar = (quien, b) => quien("POST", `/reservas/${g[0]}/reembolsos-stripe/${y}/descartar`, b);
ok("descartar: el agente no puede y hace falta motivo", (await descartar(age, { motivo: "ya estaba" })).s === 403 && (await descartar(adm, {})).s === 400);
await descartar(adm, { motivo: "Ya se había registrado" });
igual("descartado: sale de la lista sin cambiar saldos", [await porAsignar(g[0]), (await S(g[0]))[1]], [[], 50]);
await reembolsarEnStripe(p, 200);
igual("y no reaparece", await porAsignar(g[0]), []);

g = grupo(100, 200);
await cobrar(g[0], 300);
await precio(g[1], 250);
p = (await diferencia(g[1])).d.id;
await avisarPago(p);
await reembolsarEnStripe(p, 50);
igual("grupo, pero el enlace era de un traslado: directo a ese", [reembolsos(g[1]).length, reembolsos(g[0]).length], [1, 0]);

r = res({ codigo: "LTR-WEB1", fuente: "web" });
const cobroWeb = (monto, codigo = "LTR-WEB1", cobro = "ch_web") =>
  svc("/reservas/stripe-evento", { tipo: "reembolso", codigo, monto, moneda: "USD", cobro });
ins("pago", { reserva_id: r, tipo: "total", metodo: "stripe", origen: "web", estado: "confirmado", monto: 100, moneda: "USD", referencia: "cs_web" });
await precio(r, 150);
p = (await diferencia(r)).d.id;
await avisarPago(p);
await reembolsarEnStripe(p, 50);
x = await cobroWeb(30);
igual("cobro web y enlace en la misma reserva: cada reembolso cuenta", [x.d.resultado, reembolsos(r).map((k) => k.monto)], ["registrado", [50, 30]]);
ok("cobro web repetido", (await cobroWeb(30)).d.resultado === "ya_registrado");
ok("moneda distinta: 409", (await svc("/reservas/stripe-evento", { tipo: "reembolso", codigo: "LTR-WEB1", monto: 60, moneda: "MXN", cobro: "ch_web" })).s === 409);
x = await svc("/reservas/stripe-evento", { tipo: "reembolso", codigo: "LTR-WEB1", monto: 60, moneda: "USD", cobro: "ch_x", pagoId: 999999 });
ok("enlace desconocido: 404", x.s === 404, x);

log(`total ${tot}, fallos ${bad}`);
process.exit(bad ? 1 : 0);
