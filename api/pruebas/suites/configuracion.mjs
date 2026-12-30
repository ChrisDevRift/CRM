import { m, sq, DB, ins } from "../base.mjs";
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
const s = ins("usuario", { nombre: "S", email: "s@x.test", password_hash: "x", rol: "superadmin" });
ins("sesion", { id: await m.hashSessionToken("tsup"), usuario_id: s, expires_at: "2099-01-01" });
for (const p of ["config.ver", "config.editar"]) ins("usuario_permiso", { usuario_id: 2, permiso: p });
const c = async (w, met, b) => {
  const r = await m.default.fetch(
    new Request("http://x/config", {
      method: met,
      headers: {
        cookie: "__Host-crm_session=" + w,
        origin: "http://p.test",
        "content-type": "application/json",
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
const V = {
  "seguridad.sesion_dias": 8,
  "seguridad.password_min": 12,
  "seguridad.max_admins": 3,
  "notificaciones.destinatario_prueba": "p@x.co",
  "notificaciones.remitente_correo": "r@x.co",
  "notificaciones.responder_a": "q@x.co",
  "notificaciones.correo_interno": "i@x.co",
  "comentarios.url_base": "https://a.co",
  "voucher.sitio_url": "https://b.co",
  "moneda.mxn_por_usd": 19,
  "moneda.mxn_por_cad": 13,
  "precios.premium_pct": 16,
  "precios.recargos_fechas": "[]",
  "reembolso.porcentaje": 40,
  "reembolso.horas_minimas": 30,
};
const n = () => sq.prepare("SELECT COUNT(*) n FROM configuracion_historial").get().n;
for (const [k, v] of Object.entries(V)) {
  const r = [];
  for (const w of ["tage", "tadm"])
    for (const x of [v, null]) r.push(await c(w, "PATCH", { cambios: { [k]: x } }));
  const h = n(),
    g = await c("tsup", "PATCH", { cambios: { [k]: v } });
  ok(
    k + ": agente y admin 403 (también restablecer), superadmin 200",
    r.every((x) => x.s == 403 && /superadministrador/.test(x.d.error)) && g.s == 200 && n() == h + 1,
    [r, g],
  );
}
let r = await c("tadm", "PATCH", { cambios: { "voucher.habilitado": true } });
ok("admin sigue cambiando los demás", r.s == 200, r);
r = await c("tadm", "PATCH", { cambios: { "voucher.habilitado": false, "reembolso.porcentaje": 1 } });
ok(
  "mezclado con uno reservado: 403 y no guarda ninguno",
  r.s == 403 &&
    sq.prepare("SELECT valor FROM configuracion WHERE clave='voucher.habilitado'").get().valor == "true",
  r,
);
r = await c("tage", "PATCH", { cambios: { "negocio.nombre": "Otro" } });
ok("config.editar sigue igual", r.s == 200, r);
const it = (await c("tadm", "GET")).d.categorias.flatMap((x) => x.items);
ok(
  "solo esos 15 reservados y no editables para admin",
  it
    .filter((i) => i.solo_superadmin)
    .map((i) => i.clave)
    .sort()
    .join() == Object.keys(V).sort().join() && it.every((i) => i.editable != i.solo_superadmin),
  it.map((i) => [i.clave, i.editable]),
);
console.log(`total ${tot}, fallos ${bad}`);
