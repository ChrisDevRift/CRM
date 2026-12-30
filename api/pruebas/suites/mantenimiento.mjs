import { m, sq, DB, ins, adm, age, cli, res, pago } from "../base.mjs";
globalThis.fetch = async () => {
  throw 0;
};
const env = { DB, CORS_ORIGIN: "http://p.test" },
  ctx = {
    waitUntil(p) {
      Promise.resolve(p).catch(() => {});
    },
    passThroughOnException() {},
  };
const PW = "clave-del-super-1",
  FL = "BORRAR DATOS DE PRUEBA",
  FP = "PASAR A PRODUCCION";
const sup = ins("usuario", {
  nombre: "S",
  email: "s@x.test",
  password_hash: await m.hashPassword(PW),
  rol: "superadmin",
});
ins("sesion", { id: await m.hashSessionToken("tsup"), usuario_id: sup, expires_at: "2099-01-01" });
const c = async (w, met, p, b, h = {}) => {
  const r = await m.default.fetch(
    new Request("http://x" + p, {
      method: met,
      headers: {
        cookie: "__Host-crm_session=" + w,
        origin: "http://p.test",
        "content-type": "application/json",
        "cf-connecting-ip": "9.9.9.9",
        ...h,
      },
      body: b && JSON.stringify(b),
    }),
    env,
    ctx,
  );
  return { s: r.status, d: await r.json() };
};
let bad = 0,
  tot = 0;
const ok = (n, v, x) => {
  tot++;
  if (!v) bad++;
  console.log(v ? "OK  " : "FAIL", n, v ? "" : JSON.stringify(x));
};
const OP = [
  "telegram_alerta",
  "log_notificacion",
  "notificacion",
  "comentario",
  "movimiento_inventario",
  "reserva_item",
  "asignacion",
  "reserva_evento",
  "pago_aplicacion",
  "reembolso",
  "reembolso_stripe",
  "pago",
  "reserva",
  "reserva_grupo",
  "cliente_correo",
  "cliente_telefono",
  "cliente_evento",
  "cliente",
  "chofer",
  "unidad",
];
const todas = sq
    .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")
    .all()
    .map((r) => r.name),
  otras = todas.filter((t) => !OP.includes(t));
// una fila al menos en cada tabla
const req = (t, o) => {
  const info = sq.prepare(`SELECT * FROM pragma_table_info('${t}')`).all();
  for (const k of info)
    if (k.notnull && k.dflt_value === null && !k.pk && !(k.name in o))
      o[k.name] = /INT|REAL/.test(k.type) ? 1 : "x";
  return ins(t, o);
};
const llenar = () => {
  const r = res(),
    p = pago(r, 100),
    g = sq.prepare("SELECT grupo_id g FROM reserva WHERE id=?").get(r).g;
  const cl = sq.prepare("SELECT cliente_id c FROM reserva WHERE id=?").get(r).c;
  const ch = req("chofer", { nombre: "x" }),
    un = req("unidad", { nombre: "x", vehiculo_id: "van" });
  ins("asignacion", { reserva_id: r, chofer_id: ch, unidad_id: un });
  ins("pago_aplicacion", { pago_id: p, reserva_id: r, monto: 100 });
  ins("reembolso", { grupo_id: g, reserva_id: r, pago_id: p, monto: 1, moneda: "USD", via: "registro" });
  ins("reembolso_stripe", { grupo_id: g, cobro: "ch_1", total: 1, monto: 1, por_asignar: 1, moneda: "USD" });
  req("reserva_item", { reserva_id: r, producto_id: 1, cantidad: 1 });
  ins("movimiento_inventario", {
    producto_id: 1,
    tipo: "salida",
    cantidad: 1,
    reserva_id: r,
    usuario_id: sup,
  });
  ins("log_notificacion", { reserva_id: r, tipo: "cotizacion", destinatario: "x", estado: "enviado" });
  req("notificacion", {
    reserva_id: r,
    evento: "confirmacion",
    destinatario_tipo: "cliente",
    destinatario: "x",
  });
  req("comentario", { reserva_id: r, cliente_id: cl });
  ins("reserva_evento", { reserva_id: r, usuario_id: sup, tipo: "creada" });
  for (const t of ["cliente_correo", "cliente_telefono", "cliente_evento"]) req(t, { cliente_id: cl });
  ins("telegram_alerta", { clave: "a" + r });
};
try {
  llenar();
} catch (e) {
  console.log("fixture", e.message);
  process.exit(1);
}
ins("telegram_enlace", { usuario_id: sup, chat_id: "1" });
ins("telegram_grupo", { chat_id: "-1", perfil: "operacion", autorizado_por: sup });
ins("telegram_tema", { chat_id: "-1", categoria: "sistema" });
ins("configuracion_historial", { clave: "x", usuario_id: sup });
ins("actividad", { usuario_id: sup, accion: "login.ok" });
const n = (t) => sq.prepare(`SELECT COUNT(*) n FROM ${t}`).get().n,
  cont = () => JSON.stringify(OP.map(n)),
  dump = () =>
    Object.fromEntries(
      otras
        .filter((t) => !["actividad", "intento_login"].includes(t))
        .map((t) => [t, JSON.stringify(sq.prepare(`SELECT * FROM ${t}`).all())]),
    );
const seq = () =>
  JSON.stringify(
    sq.prepare("SELECT name,seq FROM sqlite_sequence WHERE name<>'actividad' ORDER BY name").all(),
  );
const modo = () => sq.prepare("SELECT valor v FROM configuracion WHERE clave='sistema.modo'").get()?.v;
ok(
  "fixture: las 20 tablas tienen filas",
  OP.every((t) => n(t) > 0),
  OP.filter((t) => !n(t)),
);
ok("migración: modo inicial pruebas", modo() == "pruebas");
const c0 = cont(),
  B = { password_actual: PW, frase: FL };
let x;
for (const w of ["tage", "tadm"])
  for (const [me, p, b] of [
    ["GET", "estado"],
    ["GET", "previa"],
    ["POST", "limpiar", B],
    ["POST", "produccion", { ...B, frase: FP }],
  ]) {
    x = await c(w, me, "/mantenimiento/" + p, b);
    ok(
      `${w == "tage" ? "agente" : "admin"} ${me} /${p} → 403`,
      x.s == 403 && cont() == c0 && modo() == "pruebas",
      x,
    );
  }
x = await c("nadie", "GET", "/mantenimiento/estado");
ok("sin sesión → 401", x.s == 401, x);
x = await c("tsup", "POST", "/mantenimiento/limpiar", B, { origin: "https://malo.test" });
ok("Origin ajeno → 403", x.s == 403 && cont() == c0, x);
x = await c("tsup", "GET", "/mantenimiento/estado");
ok(
  "estado: modo y conteos",
  x.d.modo == "pruebas" && OP.every((t) => x.d.conteos[t] === n(t)) && Object.keys(x.d.conteos).length == 20,
  x,
);
x = await c("tsup", "GET", "/mantenimiento/previa");
ok(
  "previa: tablas en orden, filas y total",
  x.d.permitido &&
    x.d.tablas.map((t) => t.tabla).join() == OP.join() &&
    x.d.total == OP.reduce((a, t) => a + n(t), 0) &&
    cont() == c0,
  x,
);
const total = x.d.total,
  porTabla = Object.fromEntries(x.d.tablas.map((t) => [t.tabla, t.filas]));
for (const f of ["borrar datos de prueba", FL + " ", FP, "", undefined]) {
  x = await c("tsup", "POST", "/mantenimiento/limpiar", { ...B, frase: f });
  ok(`frase ${JSON.stringify(f)} → 400`, x.s == 400 && cont() == c0, x);
}
x = await c("tsup", "POST", "/mantenimiento/limpiar", { frase: FL });
ok("sin contraseña → 400", x.s == 400 && cont() == c0, x);
x = await c("tsup", "POST", "/mantenimiento/limpiar", { ...B, password_actual: "mala" });
ok(
  "contraseña incorrecta → 403 y no borra nada",
  x.s == 403 && /no es correcta/.test(x.d.error) && cont() == c0,
  x,
);
for (let i = 0; i < 4; i++)
  await c("tsup", "POST", "/mantenimiento/limpiar", { ...B, password_actual: "mala" });
x = await c("tsup", "POST", "/mantenimiento/limpiar", B);
ok("tras 5 fallos se bloquea → 429", x.s == 429 && cont() == c0, x);
sq.exec("DELETE FROM intento_login");
x = await c("tsup", "PATCH", "/config", { cambios: { "sistema.modo": "produccion" } });
ok("el modo no se cambia desde Configuración", x.s == 400 && modo() == "pruebas", x);
// atomicidad: una falla a la mitad no deja nada a medias
sq.exec("CREATE TRIGGER falla BEFORE DELETE ON cliente BEGIN SELECT RAISE(ABORT,'falla'); END");
const act0 = n("actividad");
let r500;
try {
  r500 = (
    await m.default.fetch(
      new Request("http://x/mantenimiento/limpiar", {
        method: "POST",
        headers: { cookie: "__Host-crm_session=tsup", origin: "http://p.test" },
        body: JSON.stringify(B),
      }),
      env,
      ctx,
    )
  ).status;
} catch {
  r500 = "lanza";
}
ok("falla a mitad: no borra nada ni registra", r500 != 200 && cont() == c0 && n("actividad") == act0, [
  r500,
  cont(),
]);
sq.exec("DROP TRIGGER falla");
// producción bloquea, aunque cambie justo entre la revisión y el borrado
sq.exec("UPDATE configuracion SET valor='produccion' WHERE clave='sistema.modo'");
x = await c("tsup", "POST", "/mantenimiento/limpiar", B);
ok("modo producción → 403", x.s == 403 && /producción/.test(x.d.error) && cont() == c0, x);
x = await c("tsup", "GET", "/mantenimiento/previa");
ok("previa en producción: permitido=false", x.d.permitido === false);
sq.exec("DELETE FROM configuracion WHERE clave='sistema.modo'");
x = await c("tsup", "POST", "/mantenimiento/limpiar", B);
ok("sin la clave se asume producción → 403", x.s == 403 && cont() == c0, x);
sq.exec("INSERT INTO configuracion(clave,valor) VALUES('sistema.modo','pruebas')");
{
  const b0 = DB.batch;
  DB.batch = async (a) => {
    if (a.length > 10) sq.exec("UPDATE configuracion SET valor='produccion' WHERE clave='sistema.modo'");
    return b0(a);
  };
  x = await c("tsup", "POST", "/mantenimiento/limpiar", B);
  DB.batch = b0;
  ok(
    "pasa a producción en el último instante → 403 y no borra",
    x.s == 403 && cont() == c0 && n("actividad") == act0,
    x,
  );
  sq.exec("UPDATE configuracion SET valor='pruebas' WHERE clave='sistema.modo'");
}
// limpieza
const d0 = dump(),
  s0 = seq();
x = await c("tsup", "POST", "/mantenimiento/limpiar", B);
ok("limpieza correcta", x.s == 200 && x.d.total == total && x.d.referencias_rotas === 0, x);
ok(
  "las 20 tablas quedan vacías",
  OP.every((t) => n(t) == 0),
  OP.map(n),
);
const d1 = dump();
for (const t of Object.keys(d0)) if (d0[t] !== d1[t]) ok("cambió " + t, false, [d0[t], d1[t]]);
ok(
  `intactas las otras ${Object.keys(d0).length} tablas (usuarios, sesiones, catálogos, configuración…)`,
  JSON.stringify(d0) == JSON.stringify(d1),
);
ok("contadores conservados", seq() == s0);
ok("claves foráneas sanas", !sq.prepare("PRAGMA foreign_key_check").all().length);
let a = sq.prepare("SELECT * FROM actividad ORDER BY id DESC").get();
ok(
  "queda en actividad: quién, cuándo, IP y conteos",
  a.accion == "mantenimiento.limpiar" &&
    a.usuario_id == sup &&
    a.ip == "9.9.9.9" &&
    a.created_at &&
    JSON.stringify(JSON.parse(a.detalle).filas_borradas) == JSON.stringify(porTabla) &&
    n("actividad") == act0 + 1,
  a,
);
const max = JSON.parse(s0).find((q) => q.name == "reserva").seq,
  cx = ins("cliente", { nombre: "n", email: "n@x" });
ok("la siguiente reserva sigue la numeración", res({ cliente_id: cx }) == max + 1);
// producción
for (const [f, p, s] of [
  ["pasar a produccion", PW, 400],
  [FL, PW, 400],
  [FP, "mala", 403],
]) {
  x = await c("tsup", "POST", "/mantenimiento/produccion", { frase: f, password_actual: p });
  ok(
    `producción con ${f} / ${p == PW ? "clave buena" : "clave mala"} → ${s}`,
    x.s == s && modo() == "pruebas",
    x,
  );
}
x = await c("tsup", "POST", "/mantenimiento/produccion", { frase: FP, password_actual: PW });
a = sq.prepare("SELECT * FROM actividad ORDER BY id DESC").get();
ok(
  "pasa a producción y queda registrado",
  x.s == 200 && modo() == "produccion" && a.accion == "mantenimiento.produccion" && a.usuario_id == sup,
  [x, a],
);
x = await c("tsup", "POST", "/mantenimiento/limpiar", B);
ok("y la limpieza queda bloqueada", x.s == 403 && n("reserva") == 1, x);
x = await c("tsup", "POST", "/mantenimiento/produccion", { frase: FP, password_actual: PW });
ok("repetirlo → 409", x.s == 409, x);
console.log(`total ${tot}, fallos ${bad}`);
