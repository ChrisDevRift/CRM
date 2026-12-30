import { m, sq, DB, ins, adm, age, res, pago } from "../base.mjs";
import { G, red, aceptar } from "../google-simulado.mjs";
import fs from "node:fs";
globalThis.fetch = red;
console.error = () => {};
const env = {
  DB,
  CORS_ORIGIN: "http://p.test,http://otro.test",
  GOOGLE_CLIENT_ID: G.id,
  GOOGLE_CLIENT_SECRET: G.sec,
  TELEGRAM_CRM_BOT_TOKEN: "t",
};
let pend = [];
const ctx = {
  waitUntil(p) {
    pend.push(Promise.resolve(p).catch(() => {}));
  },
  passThroughOnException() {},
};
const PW = "clave-de-prueba-1",
  H = await m.hashPassword(PW);
sq.prepare("UPDATE usuario SET password_hash=?").run(H);
const sup = ins("usuario", { nombre: "S", email: "s@x.test", password_hash: H, rol: "superadmin" }),
  ad2 = ins("usuario", { nombre: "A2", email: "a2@x.test", password_hash: H, rol: "admin" }),
  prov = ins("usuario", {
    nombre: "P",
    email: "p@x.test",
    password_hash: H,
    rol: "agente",
    debe_cambiar_password: 1,
  });
for (const [u, t] of [
  [sup, "tsup"],
  [ad2, "tad2"],
  [prov, "tprov"],
])
  ins("sesion", { id: await m.hashSessionToken(t), usuario_id: u, expires_at: "2099-01-01T00:00:00Z" });
sq.exec(
  "INSERT INTO configuracion(clave,valor) VALUES('telegram.habilitado','true') ON CONFLICT(clave) DO UPDATE SET valor='true'",
);
m.invalidarConfig?.();
let ip = "1.1.1.1";
let bad = 0,
  tot = 0;
const ok = (n, v, x) => {
  tot++;
  if (!v) bad++;
  console.log(v ? "OK  " : "FAIL", n, v ? "" : JSON.stringify(x));
};
const c = async (met, p, { s, o, b, h = {} } = {}) => {
  const ck = [s && "__Host-crm_session=" + s, o && "__Host-crm_oauth=" + o].filter(Boolean).join("; ");
  const r = await m.default.fetch(
    new Request("https://api.test" + p, {
      method: met,
      headers: {
        ...(ck ? { cookie: ck } : {}),
        ...(met == "GET" ? {} : { origin: "http://p.test" }),
        "content-type": "application/json",
        "cf-connecting-ip": ip,
        ...h,
      },
      body: b && JSON.stringify(b),
    }),
    env,
    ctx,
  );
  const t = await r.text();
  await Promise.all(pend);
  pend = [];
  const sc = r.headers.getSetCookie();
  const val = (n) => {
    const l = sc.find((x) => x.startsWith(n + "="));
    return l && l.split(";")[0].slice(n.length + 1);
  };
  let d;
  try {
    d = JSON.parse(t);
  } catch {}
  return {
    s: r.status,
    d,
    loc: r.headers.get("location"),
    sc,
    ses: val("__Host-crm_session"),
    est: val("__Host-crm_oauth"),
  };
};
const cb = (code, state, x) => c("GET", `/auth/google/callback?code=${code}&state=${state}`, x);
const act = () => {
    const a = sq.prepare("SELECT * FROM actividad ORDER BY id DESC").get();
    return { ...a, d: JSON.parse(a.detalle ?? "null") };
  },
  N = (t) => sq.prepare(`SELECT COUNT(*) n FROM ${t}`).get().n;
const cta = (sub, email, x = {}) => {
  G.cuenta = { sub, email };
  G.claims = x;
};
const vincular = async (s) => {
  const i = await c("POST", "/auth/google/vincular/iniciar", { s });
  const a = aceptar(i.d.url);
  return cb(a.code, a.state, { s, o: i.est });
};
const entrar = async () => {
  const i = await c("GET", "/auth/google/inicio");
  const a = aceptar(i.loc);
  return { ...(await cb(a.code, a.state, { o: i.est })), a, i };
};
const usado = (st) => sq.prepare("SELECT usado FROM oauth_estado WHERE id=?").get(st)?.usado;
let x, i, a;
const borrada = (r) => /crm_oauth=;.*Max-Age=0/.test(r.sc.join("|"));
// config / inicio
x = await c("GET", "/auth/google/config");
ok("config: solo {habilitado:true}", JSON.stringify(x.d) == '{"habilitado":true}', x);
x = await c("GET", "/auth/google/inicio?redirect=https://malo.test&state=zz");
const u = new URL(x.loc),
  q = (k) => u.searchParams.get(k);
ok(
  "inicio: dirección de Google completa",
  u.origin == "https://accounts.google.com" &&
    q("scope") == "openid email profile" &&
    q("prompt") == "select_account" &&
    q("code_challenge_method") == "S256" &&
    q("redirect_uri") == "https://api.test/auth/google/callback" &&
    q("state") == x.est &&
    q("nonce") &&
    !x.loc.includes("malo"),
  x.loc,
);
ok(
  "inicio: cookie HttpOnly, Secure, Lax, corta y sin Domain",
  /Max-Age=600.*Path=\/.*HttpOnly.*Secure.*SameSite=Lax/.test(x.sc[0]) && !/Domain/.test(x.sc[0]),
  x.sc,
);
// activar
x = await c("POST", "/auth/google/vincular/iniciar");
ok("activar sin sesión → 401", x.s == 401, x);
x = await c("POST", "/auth/google/vincular/iniciar", { s: "tage", h: { origin: "https://malo.test" } });
ok("activar con Origin ajeno → 403", x.s == 403, x);
x = await c("POST", "/auth/google/vincular/iniciar", { s: "tprov" });
ok("activar con provisional pendiente → 403", x.s == 403 && /cambiar tu contraseña/.test(x.d.error), x);
cta("sub-b", "otro@x.test");
x = await vincular("tage");
ok(
  "correo de Google distinto → rechazado, nada guardado",
  x.loc == "http://p.test/mi-cuenta?google=correo_distinto" && N("usuario_identidad") == 0,
  x,
);
cta("sub-b", "b@x.test", { email_verified: false });
x = await vincular("tage");
ok("correo no verificado → rechazado", x.loc.endsWith("google=error") && N("usuario_identidad") == 0, x);
cta("sub-b", "b@x.test", { email_verified: "true" });
x = await vincular("tage");
ok("email_verified como texto → rechazado", N("usuario_identidad") == 0, x);
cta("sub-b", "b@x.test");
i = await c("POST", "/auth/google/vincular/iniciar", { s: "tage" });
a = aceptar(i.d.url);
x = await cb(a.code, a.state, { s: "tadm", o: i.est });
ok(
  "volver con la sesión de otro → rechazado",
  x.loc.endsWith("google=vencido") && N("usuario_identidad") == 0,
  x,
);
i = await c("POST", "/auth/google/vincular/iniciar", { s: "tage" });
a = aceptar(i.d.url);
x = await cb(a.code, a.state, { o: i.est });
ok("volver sin sesión → rechazado, y no inicia una", N("usuario_identidad") == 0 && !x.ses, x);
ins("telegram_enlace", { usuario_id: sup, chat_id: "100" });
ins("telegram_enlace", { usuario_id: age, chat_id: "200" });
ins("telegram_enlace", { usuario_id: ad2, chat_id: "300" });
cta("sub-b", "B@X.test");
x = await vincular("tage");
const f = sq.prepare("SELECT * FROM usuario_identidad").get();
ok(
  "correo coincidente → vinculado",
  x.loc == "http://p.test/mi-cuenta?google=ok" &&
    f.usuario_id == age &&
    f.sub == "sub-b" &&
    f.email_google == "b@x.test",
  [x, f],
);
ok(
  "queda google.vinculado en actividad",
  act().accion == "google.vinculado" && act().usuario_id == age,
  act(),
);
ok(
  "aviso por Telegram al usuario y al superadmin, a nadie más",
  G.tg
    .map((t) => t.chat_id)
    .sort()
    .join() == "100,200" && /activado/.test(G.tg[0].text),
  G.tg,
);
x = await c("POST", "/auth/google/vincular/iniciar", { s: "tage" });
ok("ya activado → 409", x.s == 409, x);
cta("sub-b", "a@x.test");
x = await vincular("tadm");
ok(
  "sub ya usado por otro usuario → rechazado",
  x.loc.endsWith("google=en_uso") && N("usuario_identidad") == 1,
  x,
);
x = await c("GET", "/auth/me", { s: "tage" });
ok(
  "/auth/me: google activado, correo y fecha",
  x.d.google.activado && x.d.google.email == "b@x.test" && x.d.google.desde,
  x.d,
);
x = await c("GET", "/auth/me", { s: "tadm" });
ok("/auth/me: sin activar", JSON.stringify(x.d.google) == '{"activado":false}', x.d);
// login
cta("sub-b", "b@x.test");
const s0 = N("sesion"),
  lk0 = G.pedidasLlaves;
x = await entrar();
const tokG = x.ses;
ok(
  "vinculado y activo → sesión y al panel",
  x.loc == "http://p.test/" && !!tokG && N("sesion") == s0 + 1 && borrada(x),
  x,
);
a = act();
ok(
  "login.ok con método google, ultimo_acceso y ultimo_uso",
  a.accion == "login.ok" &&
    a.usuario_id == age &&
    a.d.metodo == "google" &&
    sq.prepare("SELECT ultimo_acceso z FROM usuario WHERE id=?").get(age).z &&
    sq.prepare("SELECT ultimo_uso z FROM usuario_identidad").get().z,
  a,
);
ok("las llaves públicas se guardan en caché", G.pedidasLlaves == lk0, G.pedidasLlaves);
const usado1 = { code: x.a.code, state: x.a.state, o: x.i.est };
x = await cb(usado1.code, usado1.state, { o: usado1.o });
ok(
  "state reutilizado → rechazo",
  x.loc == "http://p.test/login?error=google_vencido" && !x.ses && act().d.motivo == "estado_invalido",
  x,
);
i = await c("GET", "/auth/google/inicio");
a = aceptar(i.loc);
sq.prepare("UPDATE oauth_estado SET vence_en=datetime('now','-1 second') WHERE id=?").run(a.state);
x = await cb(a.code, a.state, { o: i.est });
ok(
  "state vencido → rechazo, usado y cookie borrada",
  x.loc.endsWith("google_vencido") && !x.ses && usado(a.state) == 1 && borrada(x),
  x,
);
x = await cb("c", "inventado", { o: "inventado" });
ok("state inexistente → rechazo", x.loc.endsWith("google_vencido") && !x.ses, x);
x = await c("GET", "/auth/google/callback");
ok("callback sin nada → rechazo sin error", x.s == 302 && x.loc.endsWith("google_vencido"), x);
i = await c("GET", "/auth/google/inicio");
a = aceptar(i.loc);
x = await cb(a.code, a.state);
ok(
  "sin cookie → rechazo, y el state queda usado",
  x.loc.endsWith("google_vencido") && !x.ses && usado(a.state) == 1,
  x,
);
i = await c("GET", "/auth/google/inicio");
const i2 = await c("GET", "/auth/google/inicio");
a = aceptar(i.loc);
x = await cb(a.code, a.state, { o: i2.est });
ok("cookie de otro intento → rechazo", x.loc.endsWith("google_vencido") && !x.ses, x);
i = await c("GET", "/auth/google/inicio");
a = aceptar(i.loc);
const par = await Promise.all([cb(a.code, a.state, { o: i.est }), cb(a.code, a.state, { o: i.est })]);
ok("dos regresos simultáneos → una sola sesión", par.filter((r) => r.ses).length == 1, par);
ip = "2.2.2.2";
const tok = async (n, cl, antes = () => {}, desp = () => {}) => {
  cta("sub-b", "b@x.test", cl);
  antes();
  const r = await entrar();
  desp();
  ok(
    n + " → rechazo",
    r.loc == "http://p.test/login?error=google_error" &&
      !r.ses &&
      ["token_invalido", "correo_no_verificado"].includes(act().d.motivo) &&
      usado(r.a.state) == 1 &&
      borrada(r),
    [r, act()],
  );
};
await tok("nonce incorrecto", { nonce: "otro" });
const bk = G.llave;
await tok(
  "firma inválida",
  {},
  () => {
    G.llave = G.otra;
  },
  () => {
    G.llave = bk;
  },
);
await tok("aud incorrecta", { aud: "otro-cliente" });
await tok("aud como lista", { aud: [G.id, "otro"] });
await tok("iss incorrecto", { iss: "https://malo.test" });
await tok("id_token vencido", { exp: Date.now() / 1000 - 120 });
await tok(
  "llave desconocida",
  {},
  () => {
    G.kid = "k9";
  },
  () => {
    G.kid = "k1";
  },
);
await tok(
  "alg none",
  {},
  () => {
    G.alg = "none";
  },
  () => {
    G.alg = "RS256";
  },
);
await tok("correo no verificado", { email_verified: false });
await tok(
  "Google caído",
  {},
  () => {
    G.cae = true;
  },
  () => {
    G.cae = false;
  },
);
const rech = [];
cta("sub-nadie", "a@x.test");
x = await entrar();
rech.push(x.loc);
ok(
  "no vinculado, aunque el correo sea de un usuario → rechazo",
  !x.ses && act().d.motivo == "no_vinculado" && N("usuario") == 5,
  [x, act()],
);
sq.prepare("UPDATE usuario SET activo=0 WHERE id=?").run(age);
cta("sub-b", "b@x.test");
x = await entrar();
rech.push(x.loc);
ok("usuario inactivo → rechazo", !x.ses && act().d.motivo == "usuario_inactivo", act());
sq.prepare("UPDATE usuario SET activo=1 WHERE id=?").run(age);
sq.prepare("UPDATE usuario SET email='nuevo@x.test' WHERE id=?").run(age);
x = await entrar();
rech.push(x.loc);
ok("correo del usuario cambiado → rechazo", !x.ses && act().d.motivo == "correo_distinto", act());
sq.prepare("UPDATE usuario SET email='b@x.test' WHERE id=?").run(age);
ok(
  "los tres rechazos son idénticos hacia afuera",
  new Set(rech).size == 1 && rech[0] == "http://p.test/login?error=google_no_activada",
  rech,
);
i = await c("GET", "/auth/google/inicio");
x = await c("GET", `/auth/google/callback?error=access_denied&state=${i.est}`, { o: i.est });
ok("cancelar en Google", x.loc.endsWith("google_cancelado") && usado(i.est) == 1, x);
ip = "3.3.3.3";
for (let k = 0; k < 30; k++) await c("GET", "/auth/google/callback?state=x");
cta("sub-b", "b@x.test");
x = await entrar();
ok("límite por IP en el regreso", x.loc.endsWith("google_intentos") && !x.ses, x);
x = await c("POST", "/auth/login", { b: { email: "b@x.test", password: PW } });
ok("ese bloqueo no afecta a la contraseña", x.s == 200, x);
const tokP = x.ses;
ip = "3.3.3.4";
let ul;
for (let k = 0; k < 31; k++) ul = await c("GET", "/auth/google/inicio");
ok("límite por IP al iniciar", ul.loc == "http://p.test/login?error=google_intentos" && !ul.est, ul);
ip = "4.4.4.4";
for (let k = 0; k < 32; k++) x = await entrar();
ok(
  "entrar bien muchas veces no agota el límite del regreso",
  (sq.prepare("SELECT fallos n FROM intento_login WHERE clave='google:4.4.4.4'").get()?.n ?? 0) == 0,
  x,
);
ip = "5.5.5.5";
// equivalencia
const filaS = async (t) => {
  const r = { ...sq.prepare("SELECT * FROM sesion WHERE id=?").get(await m.hashSessionToken(t)) };
  delete r.id;
  delete r.created_at;
  r.expires_at = r.expires_at.slice(0, 15);
  return JSON.stringify(r);
};
ok("misma fila de sesión que con contraseña", (await filaS(tokG)) == (await filaS(tokP)), [
  await filaS(tokG),
  await filaS(tokP),
]);
const rv = res({ estado_pago: "pagado" });
pago(rv, 100);
const cmp = async (n, met, p, b) => {
  const g = await c(met, p, { s: tokG, b }),
    w = await c(met, p, { s: tokP, b });
  const z = (r) => JSON.stringify([r.s, r.d]);
  ok(`${n}: igual con Google y con contraseña (${g.s})`, z(g) == z(w), [g, w]);
};
await cmp("/auth/me", "GET", "/auth/me");
await cmp("lista de reservas", "GET", "/reservas");
await cmp("sin permiso de clientes", "GET", "/clientes");
await cmp("usuarios, solo admin", "GET", "/usuarios");
await cmp("mantenimiento, solo superadmin", "GET", "/mantenimiento/estado");
x = await c("PATCH", "/reservas/" + rv, { s: tokG, b: { monto: 500, motivo: "Cambio pedido" } });
ok("el rechazo es del candado de precio: " + x.d.error, x.s == 403 && /pagad/.test(x.d.error), x);
await cmp("candado de precio", "PATCH", "/reservas/" + rv, { monto: 500, motivo: "Cambio pedido" });
ok(
  "el candado no dejó cambiar el monto",
  sq.prepare("SELECT monto z FROM reserva WHERE id=?").get(rv).z == 100,
);
// tokens de Google
const todo = sq
  .prepare("SELECT name FROM sqlite_master WHERE type='table'")
  .all()
  .map((t) => JSON.stringify(sq.prepare(`SELECT * FROM "${t.name}"`).all()))
  .join();
ok(
  "ningún token de Google en la base",
  !/ACCESO-GOOGLE|REFRESCO-GOOGLE|eyJ/.test(todo) && !todo.includes(G.sec),
);
// desvincular propio
const D = "/auth/google/desvincular";
x = await c("POST", D, { s: "tage", b: {} });
ok("desvincular sin contraseña → 400", x.s == 400 && N("usuario_identidad") == 1, x);
x = await c("POST", D, { s: "tage", b: { password_actual: PW }, h: { origin: "https://malo.test" } });
ok("desvincular con Origin ajeno → 403", x.s == 403 && N("usuario_identidad") == 1, x);
x = await c("POST", D, { s: "tage", b: { password_actual: "mala" } });
ok(
  "contraseña mala → no desvincula y cuenta para el límite",
  x.s == 400 &&
    N("usuario_identidad") == 1 &&
    sq.prepare("SELECT fallos n FROM intento_login WHERE clave=?").get("pw:" + age)?.n == 1,
  x,
);
for (let k = 0; k < 4; k++) await c("POST", D, { s: "tage", b: { password_actual: "mala" } });
x = await c("POST", D, { s: "tage", b: { password_actual: PW } });
ok("tras 5 fallos → 429", x.s == 429 && N("usuario_identidad") == 1, x);
sq.exec("DELETE FROM intento_login");
G.tg = [];
x = await c("POST", D, { s: "tage", b: { password_actual: PW } });
ok(
  "contraseña correcta → desvinculado, registrado y avisado",
  x.s == 200 && N("usuario_identidad") == 0 && act().accion == "google.desvinculado" && G.tg.length == 2,
  [x, act(), G.tg],
);
x = await entrar();
ok("ya no entra con Google", !x.ses && x.loc == rech[0], x);
// jerarquía
const pon = (id, e) => ins("usuario_identidad", { usuario_id: id, sub: "sub-" + id, email_google: e }),
  tiene = (id) => !!sq.prepare("SELECT 1 FROM usuario_identidad WHERE usuario_id=?").get(id);
pon(age, "b@x.test");
pon(adm, "a@x.test");
pon(ad2, "a2@x.test");
pon(sup, "s@x.test");
const Q = (s, id) => c("POST", `/usuarios/${id}/google/desvincular`, { s });
x = await Q("tage", adm);
ok("agente → 403", x.s == 403 && tiene(adm), x);
x = await Q("tadm", ad2);
ok("admin sobre otro admin → 403", x.s == 403 && tiene(ad2), x);
x = await Q("tadm", sup);
ok("admin sobre el superadmin → 403", x.s == 403 && tiene(sup), x);
x = await Q("tadm", adm);
ok("admin sobre sí mismo → 400, en Mi cuenta", x.s == 400 && tiene(adm), x);
x = await Q("tadm", age);
ok(
  "admin sobre un agente → sí",
  x.s == 200 &&
    !tiene(age) &&
    act().accion == "google.desvinculado" &&
    act().usuario_id == adm &&
    act().entidad_id == age,
  x,
);
x = await Q("tsup", ad2);
ok("superadmin sobre un admin → sí", x.s == 200 && !tiene(ad2), x);
x = await Q("tsup", ad2);
ok("si no lo tenía → 409", x.s == 409, x);
x = await c("GET", "/usuarios", { s: "tsup" });
ok(
  "la lista dice quién lo tiene",
  x.d.usuarios
    .filter((z) => z.google)
    .map((z) => z.email)
    .sort()
    .join() == "a@x.test,s@x.test",
  x.d,
);
x = await c("GET", "/usuarios/" + adm, { s: "tsup" });
ok("la ficha también", x.d.usuario.google === 1, x.d);
// restablecer y correo
pon(age, "b@x.test");
x = await c("PATCH", "/usuarios/" + age, { s: "tadm", b: { nombre: "Beto" } });
ok("editar el nombre no lo quita", x.s == 200 && tiene(age) && x.d.google_desvinculado === false, x);
x = await c("PATCH", "/usuarios/" + age, { s: "tadm", b: { email: "b2@x.test" } });
ok(
  "cambiar el correo desvincula y registra",
  x.s == 200 &&
    !tiene(age) &&
    x.d.google_desvinculado &&
    sq
      .prepare(
        "SELECT COUNT(*) n FROM actividad WHERE accion='google.desvinculado' AND detalle LIKE '%correo del usuario%'",
      )
      .get().n == 1,
  x,
);
pon(age, "b2@x.test");
x = await c("POST", `/usuarios/${age}/password`, { s: "tadm", b: { password: "provisional-123" } });
ok("restablecer la contraseña desvincula", x.s == 200 && !tiene(age) && x.d.google_desvinculado, x);
// deshabilitado
pon(age, "b2@x.test");
for (const k of ["GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET"]) {
  const v = env[k];
  delete env[k];
  x = await c("GET", "/auth/google/config");
  const r = [
    await c("GET", "/auth/google/inicio"),
    await c("POST", "/auth/google/vincular/iniciar", { s: "tad2" }),
    await c("GET", "/auth/google/callback?code=a&state=b"),
  ];
  ok(
    `sin ${k}: habilitado:false y 503 en las rutas`,
    x.d.habilitado === false && r.every((y) => y.s == 503 && y.d.error),
    r,
  );
  env[k] = v;
}
x = await c("GET", "/auth/me", { s: "tad2" });
ok("/auth/me sigue funcionando", x.s == 200);
env.GOOGLE_REDIRECT_URI = "http://localhost:8787/auth/google/callback";
cta("sub-" + sup, "s@x.test");
x = await entrar();
ok(
  "GOOGLE_REDIRECT_URI se usa al ir y al volver",
  new URL(x.i.loc).searchParams.get("redirect_uri") == env.GOOGLE_REDIRECT_URI && !!x.ses,
  x,
);
// limpieza y reset
sq.exec("UPDATE oauth_estado SET vence_en=datetime('now','-1 day')");
await c("GET", "/auth/google/inicio");
ok("los estados vencidos se borran al iniciar otro", N("oauth_estado") == 1, N("oauth_estado"));
sq.exec(fs.readFileSync(new URL("../../scripts/reset-datos.sql", import.meta.url), "utf8"));
ok("reset-datos.sql también vacía los vínculos", N("usuario_identidad") == 0 && N("usuario") == 0);
console.log(`total ${tot}, fallos ${bad}`);
