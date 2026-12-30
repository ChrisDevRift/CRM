// Fase S1: pagos asignados a cada traslado, saldo por traslado y estado de pago siempre al día.
import fs from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { m, sq, DB, ins, res, pago } from "../base.mjs";

const env = {
  DB,
  CORS_ORIGIN: "http://p.test",
  PANEL_ORIGIN: "http://localhost:4321",
  CRM_API_TOKEN: "svc",
  PAYMENTS_WORKER_URL: "http://worker.test",
};
// Worker de pagos simulado: crea y vence enlaces, y acepta reembolsos. Nada sale a la red.
let sesion = 0;
let stripeFalla = 0; // falla el reembolso número N
const reembolsosStripe = [];
globalThis.fetch = async (u, o) => {
  const ruta = new URL(String(u)).pathname;
  const b = JSON.parse(o?.body ?? "{}");
  if (ruta === "/stripe/enlace") {
    sesion++;
    return Response.json({ ok: true, url: `http://pago.test/${sesion}`, sesion: `cs_${sesion}` });
  }
  if (ruta === "/stripe/enlace/expirar") return Response.json({ ok: true });
  if (ruta === "/stripe/reembolso") {
    reembolsosStripe.push(b);
    if (stripeFalla && --stripeFalla === 0)
      return Response.json({ error: "stripe", detalle: "no" }, { status: 400 });
    return Response.json({ ok: true, refund_id: `re_${reembolsosStripe.length}`, monto: b.monto });
  }
  throw new Error(`sin red: ${ruta}`);
};
const pendientes = [];
const ctx = {
  waitUntil: (p) => void pendientes.push(Promise.resolve(p).catch(() => {})),
  passThroughOnException() {},
};
const llamar = async (cabeceras, met, ruta, body) => {
  const r = await m.default.fetch(
    new Request("http://x" + ruta, {
      method: met,
      headers: { origin: "http://p.test", "content-type": "application/json", ...cabeceras },
      body: body && JSON.stringify(body),
    }),
    env,
    ctx,
  );
  await Promise.all(pendientes.splice(0));
  return { s: r.status, d: await r.json() };
};
const adm = (met, ruta, b) => llamar({ cookie: "__Host-crm_session=tadm" }, met, ruta, b);
const age = (met, ruta, b) => llamar({ cookie: "__Host-crm_session=tage" }, met, ruta, b);
const worker = (ruta, b) => llamar({ authorization: "Bearer svc" }, "POST", ruta, b);

let bad = 0;
let tot = 0;
const ok = (n, c, x) => {
  tot++;
  if (!c) bad++;
  console.log(c ? "OK  " : "FAIL", n, c ? "" : JSON.stringify(x));
};
const igual = (n, a, b) => ok(n, JSON.stringify(a) === JSON.stringify(b), { obtenido: a, esperado: b });

const M = "Cambio pedido por el cliente";
const fila = (i) => ({ ...sq.prepare("SELECT * FROM reserva WHERE id=?").get(i) });
const ver = async (i) => (await adm("GET", "/reservas/" + i)).d;
/** [total, cobrado, por cobrar, a favor] del traslado */
const S = async (i) => {
  const { saldo: s } = await ver(i);
  return [s.total, s.cobrado, s.por_cobrar, s.a_favor];
};
const estado = (i) => fila(i).estado_pago;
const cobrar = (i, monto, o = {}) =>
  adm("POST", `/reservas/${i}/pagos`, { metodo: "efectivo", monto_recibido: monto, ...o });
const precio = (i, monto) => adm("PATCH", "/reservas/" + i, { monto, motivo: M });
const accion = (i, b) => adm("POST", `/reservas/${i}/accion`, b);
const cancelar = (i, o) => accion(i, { accion: "cancelar", motivo: "Prueba", ...o });
const reparto = (pid) =>
  sq
    .prepare("SELECT monto FROM pago_aplicacion WHERE pago_id=? ORDER BY reserva_id")
    .all(pid)
    .map((x) => x.monto);
const reembolsos = (i) =>
  sq
    .prepare("SELECT monto, via, concepto, motivo, pago_id FROM reembolso WHERE reserva_id=? ORDER BY id")
    .all(i)
    .map((x) => ({ ...x }));
const eventos = (i) =>
  sq
    .prepare("SELECT detalle FROM reserva_evento WHERE reserva_id=? ORDER BY id")
    .all(i)
    .map((x) => JSON.parse(x.detalle));
let ng = 0;
const grupo = (...montos) => {
  const p = "SG" + ++ng;
  return montos.map((x, i) =>
    res({
      codigo: `${p}-${i + 1}`,
      reserva_padre: p,
      tramo_indice: i + 1,
      tramos_total: montos.length,
      ...(typeof x === "object" ? x : { monto: x }),
    }),
  );
};
let x;
let r;
let g;

console.log("── 1. Un solo traslado");
r = res();
igual("sin cobrar", await S(r), [100, 0, 100, 0]);
x = await cobrar(r, 100);
ok("se cobra completo", x.s === 201 && x.d.pagada === true && estado(r) === "pagado", x);
igual("reparto guardado", reparto(x.d.id), [100]);
igual("al corriente", await S(r), [100, 100, 0, 0]);
await precio(r, 130);
igual("sube el precio: falta la diferencia", await S(r), [130, 100, 30, 0]);
ok("sube el precio: vuelve a pendiente", estado(r) === "pendiente", estado(r));
ok("la situación es parcial", (await ver(r)).saldo.situacion === "parcial");
await precio(r, 80);
igual("baja el precio: hay saldo a favor", await S(r), [80, 100, 0, 20]);
ok("baja el precio: sigue pagado", estado(r) === "pagado", estado(r));
ok("la situación es sobrepagado", (await ver(r)).saldo.situacion === "sobrepagado");
ok(
  "el cambio de estado queda en el historial",
  eventos(r).some((e) => e.estado_pago?.antes === "pagado" && e.estado_pago?.despues === "pendiente"),
);

console.log("── estado_pago tras consumibles y confirmar con monto");
r = res();
await cobrar(r, 100);
ins("producto", { codigo: "PRUEBA", nombre_es: "Prueba", nombre_en: "Test", precio_usd: 15 });
const prod = "PRUEBA";
x = await adm("POST", `/reservas/${r}/items`, { codigo: prod, cantidad: 1, motivo: M });
ok("agregar un consumible a lo pagado: pendiente", x.s < 300 && estado(r) === "pendiente", x);
const item = sq.prepare("SELECT id, subtotal FROM reserva_item WHERE reserva_id=?").get(r);
igual("falta justo el consumible", await S(r), [100 + item.subtotal, 100, item.subtotal, 0]);
x = await adm("DELETE", `/reservas/${r}/items/${item.id}`, { motivo: M });
ok("quitarlo: pagado otra vez", x.s === 200 && estado(r) === "pagado", x);
r = res({ estado: "nueva", confirmada_at: null });
await cobrar(r, 100);
x = await accion(r, { accion: "confirmar", monto: 150, motivo: M });
ok("confirmar subiendo el monto: pendiente", x.s === 200 && estado(r) === "pendiente", x);
igual("y falta la diferencia", await S(r), [150, 100, 50, 0]);
r = res({ estado: "nueva", confirmada_at: null });
await cobrar(r, 60);
x = await accion(r, { accion: "confirmar", monto: 60, motivo: M });
ok("confirmar bajando el monto a lo cobrado: pagado", x.s === 200 && estado(r) === "pagado", x);

console.log("── 2. Grupo de tres con un pago único");
g = grupo(100, 200, 300);
x = await cobrar(g[0], 600);
igual("reparto guardado", reparto(x.d.id), [100, 200, 300]);
ok(
  "los tres quedan pagados",
  g.every((i) => estado(i) === "pagado"),
  g.map(estado),
);
await precio(g[0], 180);
igual("T1 sube: falta en T1", await S(g[0]), [180, 100, 80, 0]);
igual("T2 no se mueve", await S(g[1]), [200, 200, 0, 0]);
igual("T3 no se mueve", await S(g[2]), [300, 300, 0, 0]);
igual("estados: solo T1 pendiente", g.map(estado), ["pendiente", "pagado", "pagado"]);
for (const i of [g[1], g[2]]) {
  x = await age("PATCH", "/reservas/" + i, { monto: 1 });
  ok("T2 y T3 siguen protegidos para el agente", x.s === 403 && fila(i).monto > 1, x);
}
x = await age("PATCH", "/reservas/" + g[1], { moneda: "MXN" });
ok("moneda bloqueada con cualquier pago del grupo", x.s >= 400 && fila(g[1]).moneda === "USD", x);
x = await cobrar(g[1], 80, { concepto: "diferencia" });
ok("T2 no debe nada: no acepta una diferencia", x.s === 400, x);
x = await cobrar(g[1], 80, { traslado_id: g[0], concepto: "diferencia" });
ok("se cobra la diferencia de T1 desde T2", x.s === 201, x);
igual("y va completa a T1", await S(g[0]), [180, 180, 0, 0]);
ok(
  "concepto guardado",
  sq.prepare("SELECT concepto FROM pago WHERE id=?").get(x.d.id).concepto === "diferencia",
);

console.log("── Reparto con centavos y pagos parciales");
g = grupo(33.33, 33.33, 33.34);
x = await cobrar(g[0], 10);
igual("10 entre tres suma 10 exactos", Math.round(reparto(x.d.id).reduce((a, b) => a + b, 0) * 100), 1000);
x = await cobrar(g[1], 90);
igual(
  "al completar, cada uno queda en cero",
  (await Promise.all(g.map(S))).map((s) => [s[2], s[3]]),
  [
    [0, 0],
    [0, 0],
    [0, 0],
  ],
);
ok(
  "y los tres pagados",
  g.every((i) => estado(i) === "pagado"),
);
g = grupo(100, 100);
await cobrar(g[0], 100, { traslado_id: g[1] });
igual(
  "cobro a T2: T1 no recibe nada",
  [await S(g[0]), await S(g[1])],
  [
    [100, 0, 100, 0],
    [100, 100, 0, 0],
  ],
);
x = await cobrar(g[0], 50);
igual(
  "sin elegir traslado, solo cubre al que debe",
  [await S(g[0]), await S(g[1])],
  [
    [100, 50, 50, 0],
    [100, 100, 0, 0],
  ],
);
x = await cobrar(g[0], 60, { traslado_id: g[0] });
ok("no se cobra más de lo que debe el traslado", x.s === 400, x);
x = await cobrar(g[0], 10, { traslado_id: res() });
ok("no acepta un traslado de otra reserva", x.s === 400, x);
x = await cobrar(g[0], 10, { concepto: "propina" });
ok("no acepta un concepto desconocido", x.s === 400, x);

console.log("── 3. Anticipo del 10 %");
r = res({ monto: 200 });
x = await cobrar(r, 20);
ok(
  "se registra como anticipo",
  sq.prepare("SELECT concepto FROM pago WHERE id=?").get(x.d.id).concepto === "anticipo",
);
x = await age("PATCH", "/reservas/" + r, { monto: 250 });
ok("el agente edita con normalidad", x.s === 200, x);
igual("el saldo es contra lo cobrado", await S(r), [250, 20, 230, 0]);
ok("sigue pendiente", estado(r) === "pendiente");

console.log("── 4. Cancelar un traslado de un grupo pagado");
g = grupo(100, 200, 300);
await cobrar(g[0], 600);
x = await cancelar(g[1], { reembolso: "total" });
ok(
  "reembolso total: 200",
  x.s === 200 && fila(g[1]).monto_reembolsado === 200 && estado(g[1]) === "reembolsado",
  x,
);
igual(
  "los demás no cambian",
  [await S(g[0]), await S(g[2])],
  [
    [100, 100, 0, 0],
    [300, 300, 0, 0],
  ],
);
x = await cancelar(g[2], { reembolso: "no" });
ok(
  "sin reembolso: se retienen 300",
  x.s === 200 && fila(g[2]).monto_retenido === 300 && !reembolsos(g[2]).length,
  fila(g[2]),
);
x = await accion(g[2], { accion: "reactivar" });
ok("reactivar: recupera lo pagado", x.s === 200 && estado(g[2]) === "pagado", x);
igual("saldo tras reactivar", await S(g[2]), [300, 300, 0, 0]);
sq.exec("UPDATE configuracion SET valor='50' WHERE clave='reembolso.porcentaje'");
if (!sq.prepare("SELECT 1 FROM configuracion WHERE clave='reembolso.porcentaje'").get())
  ins("configuracion", { clave: "reembolso.porcentaje", valor: "50" });
m.invalidarConfig?.();
x = await cancelar(g[2], { reembolso: "parcial" });
ok(
  "política del 50 %: devuelve 150 y retiene 150",
  fila(g[2]).monto_reembolsado === 150 && fila(g[2]).monto_retenido === 150,
  [x, fila(g[2])],
);

console.log("── Excedente al cancelar (precio rebajado después de pagar: 100 → 60)");
const conExcedente = async (o = {}) => {
  const i = res(o);
  await cobrar(i, 100);
  await precio(i, 60);
  return i;
};
const politica = (pct) => {
  sq.prepare("UPDATE configuracion SET valor=? WHERE clave='reembolso.porcentaje'").run(String(pct));
  m.invalidarConfig?.();
};
const queda = (i) => [fila(i).monto_reembolsado, fila(i).monto_retenido];
r = await conExcedente();
x = (await adm("GET", `/reservas/${r}/reembolso-politica`)).d;
igual("la política informa excedente y sugerido (50 %)", [x.base, x.excedente, x.sugerido], [100, 40, 70]);
await cancelar(r, { reembolso: "parcial" });
igual("con retención del 50 %: 40 + 30", queda(r), [70, 30]);
politica(100);
r = await conExcedente();
await cancelar(r, { reembolso: "parcial" });
igual("sin retención: se devuelve todo", queda(r), [100, 0]);
politica(0);
r = await conExcedente();
await cancelar(r, { reembolso: "parcial" });
igual("retención total: solo el excedente", queda(r), [40, 60]);
politica(50);
r = await conExcedente();
x = await cancelar(r, { reembolso: "no" });
igual("«no reembolsar»: el excedente se devuelve igual", queda(r), [40, 60]);
ok("y la respuesta lo dice", x.d.reembolsado === 40, x);
r = await conExcedente();
await cancelar(r, { reembolso: "total" });
igual("reembolso total", queda(r), [100, 0]);
r = await conExcedente();
x = await cancelar(r, { reembolso: "parcial", reembolso_monto: 30 });
ok(
  "monto a mano por debajo del excedente: 400 y no cancela",
  x.s === 400 && fila(r).estado === "confirmada",
  x,
);
x = await cancelar(r, { reembolso: "parcial", reembolso_monto: 45 });
igual("monto a mano por encima", queda(r), [45, 55]);
// Un servicio de hoy ya está fuera del plazo de la política.
const hoy = new Date(Date.now() - 5 * 36e5).toISOString().slice(0, 10);
r = await conExcedente({ fecha_servicio: hoy, hora_servicio: "00:00" });
await cancelar(r, { reembolso: "parcial" });
igual("fuera de plazo: solo el excedente", queda(r), [40, 60]);
g = grupo(100, 100);
await cobrar(g[0], 200);
await precio(g[0], 60);
x = (await adm("GET", `/reservas/${g[1]}/reembolso-politica`)).d;
igual("la política informa el excedente de todo el grupo", [x.excedente, x.excedente_grupo], [0, 40]);
await cancelar(g[0], { reembolso: "parcial", alcance: "todos" });
igual("cancelar todos: cada traslado con su excedente", g.map(queda), [
  [70, 30],
  [50, 50],
]);

console.log("── 5. Pago sin aplicación (anterior a la 0033)");
g = grupo(100, 300);
pago(g[0], 200);
igual(
  "se reparte en proporción al precio",
  [await S(g[0]), await S(g[1])],
  [
    [100, 50, 50, 0],
    [300, 150, 150, 0],
  ],
);
await precio(g[0], 300);
igual(
  "regla documentada: sigue al precio actual",
  [await S(g[0]), await S(g[1])],
  [
    [300, 100, 200, 0],
    [300, 100, 200, 0],
  ],
);
x = await cobrar(g[0], 400);
igual(
  "el siguiente cobro completa ambos",
  [await S(g[0]), await S(g[1])],
  [
    [300, 300, 0, 0],
    [300, 300, 0, 0],
  ],
);
g = grupo(0, 0);
pago(g[1], 50);
igual("con precios en cero no falla", await S(g[1]), [0, 50, 0, 50]);

console.log("── Anular y cancelar enlaces desde otro traslado");
g = grupo(100, 100);
x = await cobrar(g[0], 200);
const pid = x.d.id;
x = await age("POST", `/reservas/${g[1]}/pagos/${pid}/anular`, { motivo: "Error" });
ok("un agente no puede anular", x.s === 403, x);
x = await adm("POST", `/reservas/${res()}/pagos/${pid}/anular`, { motivo: "Error" });
ok("desde otra reserva: 404", x.s === 404, x);
x = await adm("POST", `/reservas/${g[1]}/pagos/${pid}/anular`, { motivo: "Se capturó dos veces" });
ok("desde otro traslado de la misma reserva: se anula", x.s === 200, x);
igual("los dos vuelven a deber", g.map(estado), ["pendiente", "pendiente"]);
ok(
  "el motivo queda en el historial",
  eventos(g[0]).some((e) => e.motivo?.despues === "Se capturó dos veces"),
);
x = await adm("POST", `/reservas/${g[0]}/pagos/enlace`, { monto: 150 });
ok("enlace creado", x.s === 201, x);
let enlace = x.d.id;
igual("pendiente: todavía sin reparto", reparto(enlace), []);
x = await adm("POST", `/reservas/${g[1]}/pagos/${enlace}/cancelar-enlace`);
ok("se cancela desde el otro traslado", x.s === 200, x);

console.log("── Enlace pagado y aviso repetido");
x = await adm("POST", `/reservas/${g[0]}/pagos/enlace`, { monto: 100 });
enlace = x.d.id;
const aviso = { pagoId: enlace, sesion: `cs_${sesion}`, payment_intent: "pi_1", monto: 100, moneda: "usd" };
x = await worker("/pagos/enlace-confirmado", aviso);
ok("confirmado", x.s === 200, x);
igual("se reparte al cobrarse", reparto(enlace), [50, 50]);
x = await worker("/pagos/enlace-confirmado", aviso);
ok("el aviso repetido no hace nada", x.s === 200 && x.d.ya === true, x);
igual("ni duplica el reparto", reparto(enlace), [50, 50]);
igual(
  "saldo por traslado",
  [await S(g[0]), await S(g[1])],
  [
    [100, 50, 50, 0],
    [100, 50, 50, 0],
  ],
);

console.log("── PATCH de estado");
r = res();
await cobrar(r, 100);
x = await adm("PATCH", "/reservas/" + r, { estado: "cancelada", motivo: M });
ok("no cancela", x.s === 400 && fila(r).estado === "confirmada", x);
await cancelar(r, { reembolso: "no" });
x = await adm("PATCH", "/reservas/" + r, { estado: "confirmada", motivo: M });
ok("no reactiva", x.s === 400 && fila(r).estado === "cancelada", x);
r = res();
x = await adm("PATCH", "/reservas/" + r, { estado: "completada", motivo: M });
ok("los demás estados siguen igual", x.s === 200 && fila(r).estado === "completada", x);

console.log("── Situación de pago del grupo en la lista");
const situacion = async (i) => {
  const { grupos } = (await adm("GET", "/grupos?limit=100")).d;
  return grupos.find((k) => k.id === fila(i).grupo_id)?.pago;
};
g = grupo(100, 100);
ok("por_cobrar", (await situacion(g[0])).situacion === "por_cobrar", await situacion(g[0]));
await cobrar(g[0], 100, { traslado_id: g[0] });
x = await situacion(g[0]);
igual("parcial, con lo que falta", [x.situacion, x.cobrado, x.por_cobrar], ["parcial", 100, 100]);
await cobrar(g[0], 100);
ok("pagado", (await situacion(g[0])).situacion === "pagado");
await precio(g[0], 70);
x = await situacion(g[0]);
igual("a_favor", [x.situacion, x.a_favor], ["a_favor", 30]);
await precio(g[1], 120);
x = await situacion(g[0]);
igual("lo que sobra en uno no paga al otro", [x.situacion, x.por_cobrar, x.a_favor], ["parcial", 20, 30]);
igual("el detalle dice lo mismo", (await ver(g[0])).saldo_grupo, x);

console.log("── Reserva de la web y su reenvío");
const web = {
  codigo: "WEB-9",
  nombre: "Cliente Web",
  email: "web@x.test",
  esVenta: true,
  tipoViaje: "SENCILLO",
  vehiculo: "Premium Van",
  origen: "A",
  destino: "B",
  fecha: "2099-01-01",
  hora: "10:00",
  pasajeros: 2,
  precioTotal: "$100 USD",
  pago: "Stripe",
  stripeSessionId: "cs_web",
};
x = await worker("/reservas", web);
r = sq.prepare("SELECT id FROM reserva WHERE codigo='WEB-9'").get()?.id;
ok("se guarda pagada", x.s < 300 && estado(r) === "pagado", x);
const pw = sq.prepare("SELECT id FROM pago WHERE reserva_id=?").get(r).id;
igual("con su pago asignado", reparto(pw), [100]);
await precio(r, 130);
await worker("/reservas", web);
igual(
  "el reenvío no cambia precio, saldo ni duplica el pago",
  [await S(r), sq.prepare("SELECT COUNT(*) n FROM pago WHERE reserva_id=?").get(r).n],
  [[130, 100, 30, 0], 1],
);
ok("ni lo vuelve a marcar pagado", estado(r) === "pendiente", estado(r));
await precio(r, 100);
x = await worker("/reservas", { ...web, codigo: "WEB-10", pago: "Transferencia" });
ok(
  "por transferencia queda pendiente hasta registrar el cobro",
  sq.prepare("SELECT estado_pago e FROM reserva WHERE codigo='WEB-10'").get()?.e === "pendiente",
  x,
);

console.log("── Reembolso hecho directo en Stripe");
const actividad = (i) =>
  sq
    .prepare("SELECT detalle FROM actividad WHERE accion='reserva.reembolso_stripe' AND entidad_id=?")
    .all(String(i))
    .map((a) => JSON.parse(a.detalle));
x = await worker("/reservas/stripe-evento", { tipo: "reembolso", codigo: "WEB-9", monto: 40 });
ok("se registra", x.d.resultado === "registrado", x);
igual("fila de reembolso ligada al pago web", reembolsos(r), [
  { monto: 40, via: "stripe", concepto: "otro", motivo: "Reembolso hecho desde Stripe", pago_id: pw },
]);
ok(
  "motivo en Actividad",
  actividad(r).length === 1 && actividad(r)[0].motivo === "Reembolso hecho desde Stripe",
  actividad(r),
);
ok(
  "motivo en el historial de la reserva",
  eventos(r).some((e) => e.motivo?.despues === "Reembolso hecho desde Stripe"),
);
igual("saldo: vuelve a deber 40", await S(r), [100, 60, 40, 0]);
x = await worker("/reservas/stripe-evento", { tipo: "reembolso", codigo: "WEB-9", monto: 40 });
ok(
  "aviso repetido: no se duplica",
  x.d.resultado === "ya_registrado" && reembolsos(r).length === 1 && actividad(r).length === 1,
  x,
);
g = grupo(100, 100);
for (let k = 0; k < 2; k++)
  x = await worker("/reservas/stripe-evento", { tipo: "reembolso", codigo: `SG${ng}`, monto: 50 });
ok(
  "varios traslados: por asignar, una sola nota en Actividad aunque se repita el aviso",
  x.d.resultado === "ya_registrado" &&
    sq.prepare("SELECT por_asignar AS n FROM reembolso_stripe ORDER BY id DESC").get().n === 50 &&
    actividad(g[0]).length === 1 &&
    actividad(g[0])[0].motivo === "Reembolso hecho desde Stripe",
  [x, actividad(g[0])],
);

console.log("── Reembolso por Stripe desde el CRM");
politica(50);
r = res();
for (const [monto, ref] of [
  [60, "cs_a"],
  [40, "cs_b"],
]) {
  const p = ins("pago", {
    reserva_id: r,
    tipo: "saldo",
    metodo: "stripe",
    origen: "enlace_crm",
    estado: "confirmado",
    monto,
    moneda: "USD",
    referencia: ref,
  });
  ins("pago_aplicacion", { pago_id: p, reserva_id: r, monto });
}
stripeFalla = 2; // el primer cobro se devuelve, el segundo falla
x = await cancelar(r, { reembolso: "total", reembolso_via: "stripe" });
ok("falla a la mitad: no se cancela", x.s >= 400 && fila(r).estado === "confirmada", x);
igual("y el saldo refleja lo que sí se devolvió", await S(r), [100, 40, 60, 0]);
ok("estado_pago al día", estado(r) === "pendiente", estado(r));
stripeFalla = 0;
x = await cancelar(r, { reembolso: "total", reembolso_via: "stripe" });
ok(
  "reintento: devuelve solo el resto",
  x.s === 200 && reembolsosStripe.at(-1).monto === 40 && fila(r).monto_reembolsado === 100,
  [x, reembolsosStripe],
);

console.log("── Nueva reserva con varios traslados y cobro inicial");
const tramo = (monto) => ({
  origen: "A",
  destino: "B",
  zona_origen_id: 1,
  zona_destino_id: 2,
  fecha: "2099-01-01",
  hora: "10:00",
  vehiculo_id: "van",
  cantidad: 1,
  monto,
  tarifa: "premium",
});
x = await adm("POST", "/reservas/nueva", {
  nombre: "Cliente Prueba",
  email: "nuevo@x.test",
  tipo_viaje: "multi",
  pasajeros: 2,
  moneda: "USD",
  tramos: [tramo(100), tramo(300)],
  precio: { manual: true, motivo: "Prueba" },
  cobro: { modo: "efectivo", pago_inicial: { metodo: "efectivo", monto_recibido: 200 } },
});
ok("se crea", x.s === 201, x);
const ultimo = sq.prepare("SELECT id, reserva_id, concepto FROM pago ORDER BY id DESC LIMIT 1").get();
igual("el anticipo queda repartido", [ultimo.concepto, reparto(ultimo.id)], ["anticipo", [50, 150]]);

console.log("── Migración 0033 sobre datos anteriores");
{
  const dir = new URL("../../migrations/", import.meta.url);
  const viejo = new DatabaseSync(":memory:");
  const archivos = fs
    .readdirSync(dir)
    .filter((f) => f.endsWith(".sql"))
    .sort();
  const aplicar = (f) => viejo.exec(fs.readFileSync(new URL(f, dir), "utf8"));
  archivos.filter((f) => f < "0033").forEach(aplicar);
  const meter = (t, o) =>
    Number(
      viejo
        .prepare(`INSERT INTO ${t} (${Object.keys(o)}) VALUES (${Object.keys(o).map(() => "?")})`)
        .run(...Object.values(o)).lastInsertRowid,
    );
  const c = meter("cliente", { nombre: "C", email: "c@x.test" });
  const rv = (codigo, o = {}) =>
    meter("reserva", {
      codigo,
      cliente_id: c,
      es_venta: 1,
      estado: "confirmada",
      tipo_viaje: "one_way",
      vehiculo_id: "van",
      origen: "o",
      destino: "d",
      fecha_servicio: "2099-01-01",
      hora_servicio: "10:00",
      pasajeros: 2,
      monto: 100,
      moneda: "USD",
      estado_pago: "pendiente",
      idioma: "es",
      fuente: "manual",
      ...o,
    });
  const pg = (reserva_id, o = {}) =>
    meter("pago", {
      reserva_id,
      tipo: "total",
      metodo: "efectivo",
      origen: "manual",
      estado: "confirmado",
      monto: 100,
      moneda: "USD",
      ...o,
    });
  const solo = pg(rv("V1"));
  const [a, b] = [1, 2].map((i) => rv(`V2-${i}`, { reserva_padre: "V2", tramo_indice: i, tramos_total: 2 }));
  const manual = pg(a, { monto: 200, tipo: "extra" });
  const deWeb = pg(b, { origen: "web", metodo: "stripe", referencia: "cs_v" });
  const anulado = pg(rv("V3"), { estado: "anulado" });
  const antes = viejo.prepare("SELECT COUNT(*) n, SUM(monto) s FROM pago").get();
  archivos.filter((f) => f >= "0033").forEach(aplicar);
  const ap = (p) =>
    viejo
      .prepare("SELECT reserva_id, monto FROM pago_aplicacion WHERE pago_id=?")
      .all(p)
      .map((z) => ({ ...z }));
  ok("un traslado: se asigna", ap(solo).length === 1 && ap(solo)[0].monto === 100, ap(solo));
  igual("web: a su traslado", ap(deWeb), [{ reserva_id: b, monto: 100 }]);
  igual("manual de varios: se deja sin asignar", ap(manual), []);
  igual("anulado: no se asigna", ap(anulado), []);
  igual(
    "concepto desde el tipo",
    viejo
      .prepare("SELECT concepto FROM pago WHERE id IN (?,?) ORDER BY id")
      .all(solo, manual)
      .map((z) => z.concepto),
    ["total", "otro"],
  );
  igual(
    "los pagos no cambian",
    { ...viejo.prepare("SELECT COUNT(*) n, SUM(monto) s FROM pago").get() },
    { ...antes },
  );
}

console.log(`\ntotal ${tot}, fallos ${bad}`);
process.exit(bad ? 1 : 0);
