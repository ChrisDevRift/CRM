import { m, sq, DB, ins, res, pago } from "../base.mjs";
const env = { DB, CORS_ORIGIN: "http://p.test", CRM_API_TOKEN: "svc", PANEL_ORIGIN: "http://localhost:4321" };
globalThis.fetch = async () => {
  throw new Error("sin red");
};
const ctx = {
  waitUntil(p) {
    Promise.resolve(p).catch(() => {});
  },
  passThroughOnException() {},
};
const call = async (who, met, path, body, h = {}) => {
  const r = await m.default.fetch(
    new Request("http://x" + path, {
      method: met,
      headers: {
        cookie: "__Host-crm_session=" + who,
        origin: "http://p.test",
        "content-type": "application/json",
        ...h,
      },
      body: body && JSON.stringify(body),
    }),
    env,
    ctx,
  );
  return { s: r.status, d: await r.json() };
};
let bad = 0,
  tot = 0;
const ok = (n, c, x) => {
  tot++;
  if (!c) bad++;
  console.log(c ? "OK  " : "FAIL", n, c ? "" : JSON.stringify(x));
};
const P = (w, i, b) => call(w, "PATCH", "/reservas/" + i, b),
  G = async (w, i) => (await call(w, "GET", "/reservas/" + i)).d;
// Último evento del historial, sin contar el cambio automático de estado_pago que le sigue.
const ev = (i) =>
  sq
    .prepare("SELECT detalle FROM reserva_evento WHERE reserva_id=? ORDER BY id DESC")
    .all(i)
    .map((e) => JSON.parse(e.detalle))
    .find((d) => Object.keys(d).join() !== "estado_pago");
const fila = (i) => ({ ...sq.prepare("SELECT * FROM reserva WHERE id=?").get(i) });
const M = "Cambio pedido por el cliente";
let x,
  r,
  n = 0;
const grupo = (...os) => {
  const p = "GG" + ++n;
  return os.map((o, i) => res({ reserva_padre: p, tramo_indice: i + 1, tramos_total: os.length, ...o }));
};
// base
r = res();
x = await P("tage", r, { zona_destino_id: 3, monto: 120, moneda: "MXN", tarifa: "premium" });
ok("sin pagos: edita todo", x.s == 200 && x.d.cambios == 4, x);
r = res();
pago(r, 40, "stripe");
x = await P("tage", r, { zona_destino_id: 3, monto: 120, tarifa: "premium" });
ok("anticipo: edita", x.s == 200, x);
for (const w of ["tage", "tadm"]) {
  x = await P(w, r, { moneda: "MXN", motivo: M });
  ok("anticipo: moneda bloqueada " + w, x.s == 400 && /moneda de una reserva con pagos/.test(x.d.error), x);
}
r = res();
ins("pago", {
  reserva_id: r,
  tipo: "total",
  metodo: "stripe",
  origen: "enlace_crm",
  estado: "pendiente",
  monto: 100,
  moneda: "USD",
});
x = await P("tadm", r, { moneda: "MXN" });
ok("enlace pendiente: moneda bloqueada", x.s == 400, x);
r = res();
ins("pago", {
  reserva_id: r,
  tipo: "total",
  metodo: "efectivo",
  origen: "manual",
  estado: "anulado",
  monto: 100,
  moneda: "USD",
});
x = await P("tage", r, { moneda: "MXN" });
ok("pago anulado: moneda libre", x.s == 200, x);
// pagado
r = res({ tarifa: "premium" });
pago(r, 100);
for (const [k, v] of Object.entries({
  zona_origen_id: 4,
  zona_destino_id: 3,
  vehiculo_id: "sedan",
  vehiculos: 2,
  paradas_ida: 1,
  paradas_regreso: 1,
  monto: 5,
  cupon_codigo: "X",
  tarifa: "economy",
  sillas_bebe: 1,
  sillas_nino: 1,
  sillas_booster: 1,
})) {
  x = await P("tage", r, { [k]: v });
  ok("pagado agente 403 " + k, x.s == 403, x);
  x = await P("tadm", r, { [k]: v });
  ok("pagado admin sin motivo 400 " + k, x.s == 400 && /motivo/.test(x.d.error), x);
}
x = await P("tage", r, {
  origen: "Aeropuerto de Cancún (CUN)",
  lugar_origen: { ancla_id: 0 },
  destino: "Aeropuerto de Tulum (TQO)",
  lugar_destino: { ancla_id: 16 },
  hora_servicio: "12:00",
  pasajeros: 3,
});
ok(
  "otro lugar, misma zona",
  x.s == 200 && fila(r).origen == "Aeropuerto de Cancún (CUN)" && fila(r).zona_origen_id == 1,
  x,
);
x = await P("tage", r, {
  origen: "Playa Mujeres",
  lugar_origen: { ancla_id: 18 },
  zona_origen_id: 5,
});
ok("lugar de otra zona 403", x.s == 403 && fila(r).origen == "Aeropuerto de Cancún (CUN)", x);
x = await P("tadm", r, { vehiculos: 2, motivo: M });
ok("vehiculos admin con motivo", x.s == 200 && ev(r).motivo.despues == M, x);
r = res({
  tipo_viaje: "round_trip",
  fecha_regreso: "2027-01-03",
  hora_regreso: "10:00",
  sillas_bebe: 1,
  tarifa: "premium",
});
pago(r, 100);
x = await P("tage", r, { tipo_viaje: "one_way" });
ok("tipo de viaje con sillas 403", x.s == 403, x);
// grupo de 3
let [a, b, c] = grupo({}, { monto: 50 }, { monto: 50 });
pago(a, 200);
for (const i of [a, b, c]) {
  const g = await G("tage", i);
  ok("grupo 3 protegido " + i, g.pagado_completo && !g.puede_editar_precio && !g.puede_cambiar_moneda, g);
}
x = await P("tage", b, { zona_destino_id: 5 });
ok("grupo 3: agente 403", x.s == 403, x);
x = await P("tage", b, { hora_servicio: "09:00" });
ok("grupo 3: hora ok", x.s == 200, x);
x = await P("tadm", b, { zona_destino_id: 5 });
ok("grupo 3: admin sin motivo", x.s == 400, x);
x = await P("tadm", b, { zona_destino_id: 5, monto: 80, motivo: M });
ok("grupo 3: admin con motivo", x.s == 200 && ev(b).motivo, x);
x = await G("tage", c);
ok("pago SIN aplicación (anterior a la 0033): al subir un precio se abre el grupo, regla documentada", !x.pagado_completo, x);
[a, b, c] = grupo({}, { monto: 50 }, { monto: 50 });
pago(a, 150);
x = await G("tage", a);
ok("grupo 3 parcial: libre", !x.pagado_completo && x.puede_editar_precio, x);
[a, b] = grupo({ estado: "cancelada", monto_reembolsado: 100 }, { monto: 50 });
pago(a, 150);
x = await G("tage", b);
ok("cancelado y devuelto: resto protegido", x.pagado_completo, x);
[a, b] = grupo({ estado: "cancelada", monto_retenido: 100 }, { monto: 50 });
pago(a, 100);
x = await G("tage", b);
ok("retenido no paga al otro", !x.pagado_completo, x);
r = res({ monto: 80, monto_reembolsado: 20 });
pago(r, 100);
ok("neto de reembolso completo", (await G("tage", r)).pagado_completo);
r = res();
pago(r, 99.99);
ok("tolerancia", (await G("tage", r)).pagado_completo);
r = res();
pago(r, 99.98);
ok("fuera de tolerancia", !(await G("tage", r)).pagado_completo);
// confirmar
const conf = () => {
  const i = res({ estado: "nueva", confirmada_at: null });
  pago(i, 100);
  return i;
};
ins("usuario_permiso", { usuario_id: 2, permiso: "reservas.confirmar" });
const A = (w, i, b) => call(w, "POST", `/reservas/${i}/accion`, { accion: "confirmar", ...b });
r = conf();
x = await A("tage", r, { monto: 150 });
ok("confirmar con monto: agente 403", x.s == 403 && fila(r).estado == "nueva", x);
x = await A("tadm", r, { monto: 150 });
ok("confirmar con monto: admin sin motivo 400", x.s == 400, x);
x = await A("tadm", r, { monto: 150, motivo: M });
ok("confirmar con monto y motivo", x.s == 200 && fila(r).monto == 150 && ev(r).motivo.despues == M, x);
r = conf();
x = await A("tage", r, {});
ok("confirmar sin monto", x.s == 200, x);
r = conf();
x = await A("tage", r, { monto: 100 });
ok("confirmar mismo monto", x.s == 200, x);
r = res({ estado: "nueva", confirmada_at: null, monto: 0 });
x = await A("tage", r, { monto: 90 });
ok("confirmar sin pagar pone monto", x.s == 200 && fila(r).monto == 90, x);
// consumibles
sq.exec("UPDATE producto SET activo=1");
const cod = sq.prepare("SELECT codigo FROM producto WHERE precio_usd>0 LIMIT 1").get().codigo;
const I = (w, i, b) => call(w, "POST", `/reservas/${i}/items`, { codigo: cod, cantidad: 1, ...b });
r = res();
pago(r, 100);
x = await I("tage", r);
ok("consumible pagado: agente 403", x.s == 403 && fila(r).monto == 100, x);
x = await I("tage", r, { origen: "incluido" });
ok("consumible incluido: permitido", x.s == 201, x);
x = await I("tadm", r);
ok("consumible: admin sin motivo 400", x.s == 400, x);
x = await I("tadm", r, { motivo: M });
ok("consumible: admin con motivo", x.s == 201 && fila(r).monto > 100 && ev(r).motivo.despues == M, x);
pago(r, fila(r).monto - 100);
const it = sq.prepare("SELECT id FROM reserva_item WHERE reserva_id=? AND origen='staff'").get(r).id;
const D = (w, b) => call(w, "DELETE", `/reservas/${r}/items/${it}`, b);
x = await D("tage");
ok("quitar: agente 403", x.s == 403, x);
x = await D("tadm");
ok("quitar: admin sin motivo 400", x.s == 400, x);
x = await D("tadm", { motivo: M });
ok("quitar: admin con motivo", x.s == 200 && fila(r).monto == 100 && ev(r).motivo, x);
r = res();
x = await I("tage", r);
ok("consumible sin pagos: agente", x.s == 201, x);
const it2 = sq.prepare("SELECT id FROM reserva_item WHERE reserva_id=?").get(r).id;
x = await call("tage", "DELETE", `/reservas/${r}/items/${it2}`);
ok("quitar sin cuerpo", x.s == 200, x);
// worker
const W = (o) =>
  call(
    "no",
    "POST",
    "/reservas",
    {
      codigo: "LT-TESTWEB1",
      nombre: "C",
      email: "w@x.test",
      telefono: "+529981234567",
      origen: "o",
      destino: "d",
      fecha: "2027-02-01",
      hora: "10:00",
      pasajeros: 2,
      vehiculo: "CLASSIC VAN",
      tipoViaje: "one way",
      pago: "Stripe",
      precioTotal: "$100 USD",
      precio: "$100 USD",
      esVenta: true,
      stripeSessionId: "cs_1",
      ...o,
    },
    { authorization: "Bearer svc" },
  );
x = await W();
const w = sq.prepare("SELECT id FROM reserva WHERE codigo='LT-TESTWEB1'").get()?.id;
ok("web: entra pagada", x.s == 200 && fila(w).monto == 100 && (await G("tage", w)).pagado_completo, x);
x = await W({ extraStop: 2 });
ok("web: el reenvío completa lo que falta", fila(w).paradas_ida == 2, x);
await P("tadm", w, { monto: 130, paradas_ida: 3, motivo: M });
x = await W({ extraStop: 2 });
ok("web: el reenvío no pisa el precio", x.s == 200 && fila(w).monto == 130 && fila(w).paradas_ida == 3, [
  x,
  fila(w),
]);
x = await W({ precioTotal: "$1900 MXN", precio: "$1900 MXN" });
ok("web: el reenvío no cambia moneda", fila(w).moneda == "USD" && fila(w).monto == 130, x);
x = await W({
  codigo: "LT-TESTCOT1",
  esVenta: false,
  pago: "",
  precioTotal: "$50 USD",
  precio: "$50 USD",
  stripeSessionId: "",
});
x = await W({ codigo: "LT-TESTCOT1" });
const q = sq.prepare("SELECT * FROM reserva WHERE codigo='LT-TESTCOT1'").get();
ok("web: cotización → venta actualiza monto", q.monto == 100 && q.es_venta == 1, q);
console.log(`total ${tot}, fallos ${bad}`);
