// Origen y destino solo cambian eligiendo un lugar de la lista; con el traslado pagado, en la misma zona.
import { m, sq, DB, res, pago } from "../base.mjs";
const env = { DB, CORS_ORIGIN: "http://p.test", CRM_API_TOKEN: "svc", PANEL_ORIGIN: "http://localhost:4321" };
const ctx = {
  waitUntil(p) {
    Promise.resolve(p).catch(() => {});
  },
  passThroughOnException() {},
};
const caja = (a, b, c, d) => [[[a, b], [c, b], [c, d], [a, d]]]; // lng, lat
let geoCaida = true;
globalThis.fetch = async (u) => {
  if (!String(u).endsWith("/precios") || geoCaida) throw new Error("sin red");
  return Response.json({
    zonasPoligonos: [
      { nombre: "PLAYA DEL CARMEN", poligonos: caja(-87.2, 20.55, -87.0, 20.7) },
      { nombre: "AKUMAL", poligonos: caja(-87.4, 20.35, -87.27, 20.45) },
      { nombre: "HOLBOX", poligonos: caja(-87.5, 21.4, -87.2, 21.6) },
    ],
    zonasBlockeadas: ["HOLBOX"],
  });
};
const P = async (who, id, body) => {
  const r = await m.default.fetch(
    new Request("http://x/reservas/" + id, {
      method: "PATCH",
      headers: {
        cookie: "__Host-crm_session=" + who,
        origin: "http://p.test",
        "content-type": "application/json",
      },
      body: JSON.stringify(body),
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
const fila = (i) => ({ ...sq.prepare("SELECT * FROM reserva WHERE id=?").get(i) });
const evento = (i) =>
  JSON.parse(
    sq.prepare("SELECT detalle FROM reserva_evento WHERE reserva_id=? AND tipo='editada' ORDER BY id DESC").get(i)
      ?.detalle ?? "{}",
  );
const zona = (n) => sq.prepare("SELECT id FROM zona WHERE nombre=?").get(n).id;
const PLAYA = zona("PLAYA DEL CARMEN"),
  AKUMAL = zona("AKUMAL");
const M = "Cambio pedido por el cliente";
const google = (lat, lng) => ({ place_id: "ChIJ0123456789_-abc", lat, lng });
const enPlaya = google(20.63, -87.07),
  enAkumal = google(20.4, -87.32);
const nueva = (o) =>
  res({ origen: "Aeropuerto de Cancún (CUN)", destino: "Hotel A, Playa", zona_destino_id: PLAYA, ...o });
const pagada = (o) => {
  const i = nueva(o);
  pago(i, 100);
  return i;
};
let r, x;

// ── Agente, traslado pagado ──
r = pagada();
for (const [n, lugar] of Object.entries({
  "sin lugar": undefined,
  "lugar nulo": null,
  "lugar vacío": {},
  "ancla inexistente": { ancla_id: 99999 },
  "ancla con otro texto": { ancla_id: 4 },
  "solo coordenadas": { lat: 20.63, lng: -87.07 },
  "solo identificador": { place_id: enPlaya.place_id },
  "coordenadas como texto": { ...enPlaya, lat: "20.63" },
})) {
  x = await P("tage", r, { destino: "playa de", lugar_destino: lugar });
  ok("pagado, agente: rechazado " + n, x.s == 400 && /lista/.test(x.d.error) && fila(r).destino == "Hotel A, Playa", x);
}
x = await P("tage", r, { destino: "playa de", lugar_origen: enPlaya });
ok("el lugar del otro lado no sirve", x.s == 400, x);
x = await P("tage", r, { destino: "Hotel B, Playa", lugar_destino: enPlaya });
ok("sin polígonos no se puede comprobar: 503 y no guarda", x.s == 503 && fila(r).destino == "Hotel A, Playa", x);
x = await P("tage", r, { destino: "Playa del Carmen", lugar_destino: { ancla_id: 4 } });
ok("ancla de la misma zona: permitido (no necesita polígonos)", x.s == 200 && fila(r).destino == "Playa del Carmen", x);
geoCaida = false;
x = await P("tage", r, { destino: "Hotel B, Playa", lugar_destino: enPlaya });
ok(
  "Google en la misma zona: permitido y guarda el texto",
  x.s == 200 && fila(r).destino == "Hotel B, Playa" && fila(r).zona_destino_id == PLAYA && fila(r).monto == 100,
  x,
);
ok("queda en el historial", evento(r).destino?.despues == "Hotel B, Playa", evento(r));
x = await P("tage", r, { destino: "Hotel C, Akumal", lugar_destino: enAkumal });
ok("Google en otra zona: rechazado", x.s == 403 && /otra zona/.test(x.d.error) && fila(r).destino == "Hotel B, Playa", x);
x = await P("tage", r, { destino: "Akumal", lugar_destino: { ancla_id: 6 } });
ok("ancla de otra zona: rechazado", x.s == 403 && /otra zona/.test(x.d.error), x);
x = await P("tage", r, { destino: "Akumal", zona_destino_id: AKUMAL, lugar_destino: { ancla_id: 6 }, motivo: M });
ok("declarar la otra zona no lo salva", x.s == 403 && fila(r).zona_destino_id == PLAYA, x);
x = await P("tage", r, { destino: "Hotel D", zona_destino_id: AKUMAL, lugar_destino: enPlaya });
ok("lugar de la zona pero otra zona declarada: rechazado", x.s == 403 && fila(r).zona_destino_id == PLAYA, x);
x = await P("tage", r, { destino: "Lejos", lugar_destino: google(19, -99) });
ok("fuera de toda zona: rechazado", x.s == 403, x);
x = await P("tage", r, { destino: "Isla", lugar_destino: google(21.5, -87.38) });
ok("zona bloqueada: rechazado", x.s == 403, x);
x = await P("tage", r, { origen: "Playa del Carmen", lugar_origen: { ancla_id: 4 } });
ok("la regla también vale en el origen", x.s == 403 && fila(r).origen == "Aeropuerto de Cancún (CUN)", x);
r = pagada({ zona_destino_id: null });
x = await P("tage", r, { destino: "Hotel B, Playa", lugar_destino: enPlaya });
ok("traslado sin zona guardada: solo un administrador", x.s == 403 && /no tiene zona/.test(x.d.error), x);

// ── Texto sin cambios: lo demás se guarda, aunque el texto guardado sea malo ──
r = pagada({ destino: "playa de" });
x = await P("tage", r, { destino: "playa de", hora_servicio: "12:30", notas: "Silla" });
ok("mismo texto: se guardan otros campos", x.s == 200 && x.d.cambios == 2 && fila(r).hora_servicio == "12:30", x);
x = await P("tage", r, { vuelo: "AM 123" });
ok("sin mandar el texto: se guardan otros campos", x.s == 200 && fila(r).destino == "playa de", x);

// ── Administrador, traslado pagado ──
r = pagada();
const aAkumal = { destino: "Hotel C, Akumal", zona_destino_id: AKUMAL, lugar_destino: enAkumal };
x = await P("tadm", r, aAkumal);
ok("admin, otra zona sin motivo: rechazado", x.s == 400 && /motivo/.test(x.d.error) && fila(r).zona_destino_id == PLAYA, x);
x = await P("tadm", r, { destino: "Hotel C, Akumal", lugar_destino: enAkumal });
ok("admin, otra zona sin declararla ni motivo: rechazado", x.s == 400 && /motivo/.test(x.d.error), x);
x = await P("tadm", r, { destino: "xx", motivo: M });
ok("admin, texto sin lugar: rechazado", x.s == 400 && /lista/.test(x.d.error), x);
x = await P("tadm", r, { ...aAkumal, motivo: M });
ok(
  "admin, otra zona con motivo: permitido",
  x.s == 200 && fila(r).destino == "Hotel C, Akumal" && fila(r).zona_destino_id == AKUMAL && evento(r).motivo?.despues == M,
  x,
);
x = await P("tadm", r, { destino: "Hotel E, Akumal", lugar_destino: enAkumal });
ok("admin, misma zona: no pide motivo", x.s == 200, x);

// ── Sin precio bloqueado ──
r = nueva();
x = await P("tage", r, { destino: "pla" });
ok("sin pago: texto sin lugar rechazado", x.s == 400 && fila(r).destino == "Hotel A, Playa", x);
x = await P("tage", r, aAkumal);
ok("sin pago: con lugar y otra zona permitido", x.s == 200 && fila(r).zona_destino_id == AKUMAL, x);
r = nueva();
pago(r, 40);
x = await P("tage", r, { destino: "pla" });
ok("con anticipo: texto sin lugar rechazado", x.s == 400, x);
x = await P("tage", r, aAkumal);
ok("con anticipo: con lugar permitido", x.s == 200, x);

// ── Sin zona guardada (servicios fuera de tarifa): el administrador puede escribir el lugar ──
const fuera = { destino: "Villahermosa, Tabasco", zona_destino_id: null };
const otro = { destino: "Centro de Villahermosa, Tabasco" };
r = nueva(fuera);
x = await P("tage", r, otro);
ok("sin zona, sin pago, agente: texto libre rechazado", x.s == 400 && /lista/.test(x.d.error), x);
x = await P("tadm", r, otro);
ok(
  "sin zona, sin pago, admin: texto libre permitido sin motivo",
  x.s == 200 && fila(r).destino == otro.destino && fila(r).zona_destino_id === null,
  x,
);
x = await P("tadm", r, { destino: "playa de", zona_destino_id: PLAYA });
ok("sin zona, admin: texto libre no puede traer zona", x.s == 400 && fila(r).zona_destino_id === null, x);
x = await P("tadm", r, { origen: "aero" });
ok("la excepción es por lado: el origen con zona sigue pidiendo la lista", x.s == 400 && /^origen/.test(x.d.error), x);
r = pagada(fuera);
x = await P("tage", r, { ...otro, motivo: M });
ok("sin zona, pagado, agente: rechazado", x.s == 400 && fila(r).destino == fuera.destino, x);
x = await P("tadm", r, otro);
ok("sin zona, pagado, admin sin motivo: rechazado", x.s == 400 && /motivo/.test(x.d.error) && fila(r).destino == fuera.destino, x);
x = await P("tadm", r, { ...otro, motivo: M });
ok(
  "sin zona, pagado, admin con motivo: permitido y queda en el historial",
  x.s == 200 && fila(r).destino == otro.destino && evento(r).motivo?.despues == M && fila(r).monto == 100,
  x,
);
x = await P("tadm", r, { destino: "Hotel B, Playa", zona_destino_id: PLAYA, lugar_destino: enPlaya, motivo: M });
ok("sin zona, admin: eligiendo de la lista se guarda la zona", x.s == 200 && fila(r).zona_destino_id == PLAYA, x);
x = await P("tadm", r, { destino: "otra vez libre", motivo: M });
ok("ya con zona, el texto libre deja de valer", x.s == 400 && /lista/.test(x.d.error), x);

console.log(`total ${tot}, fallos ${bad}`);
