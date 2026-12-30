import { m, sq, DB, ins, adm, age, cli, res, pago } from "../base.mjs";
const O = "http://localhost:4399",
  env = {
    DB,
    CRM_API_TOKEN: "svc",
    CORS_ORIGIN: O + ", https://crm.x.mx",
    ENVIRONMENT: "test",
    TELEGRAM_WEBHOOK_SECRET: "s".repeat(20),
    TELEGRAM_CRM_BOT_TOKEN: "T",
  };
globalThis.fetch = async () => {
  throw new Error("sin red");
};
let tareas = [];
const ctx = {
  waitUntil(p) {
    tareas.push(Promise.resolve(p).catch(() => {}));
  },
  passThroughOnException() {},
};
const raw = async (met, path, body, h = {}) => {
  const r = await m.default.fetch(
    new Request("http://x" + path, {
      method: met,
      headers: { "content-type": "application/json", origin: O, "cf-connecting-ip": "1.1.1.1", ...h },
      body: body && (typeof body == "string" ? body : JSON.stringify(body)),
    }),
    env,
    ctx,
  );
  await Promise.all(tareas);
  tareas = [];
  const t = await r.text();
  let d;
  try {
    d = JSON.parse(t);
  } catch {
    d = t;
  }
  return { s: r.status, d, ck: r.headers.get("set-cookie"), h: r.headers };
};
const CK = "__Host-crm_session=";
const call = (w, met, path, body, h = {}) => raw(met, path, body, { cookie: CK + w, ...h });
let bad = 0,
  tot = 0;
const ok = (n, c, x) => {
  tot++;
  if (!c) bad++;
  console.log(c ? "OK  " : "FAIL", n, c ? "" : JSON.stringify(x));
};
const uno = (q, ...p) => sq.prepare(q).get(...p);
const U = (id) => uno("SELECT * FROM usuario WHERE id=?", id);
const S = (id) => uno("SELECT COUNT(*) n FROM sesion WHERE usuario_id=?", id).n;
const act = () => {
  const a = uno("SELECT * FROM actividad ORDER BY id DESC");
  return a && { ...a, detalle: a.detalle && JSON.parse(a.detalle) };
};
const PW = "clave-del-super-1",
  hash = await m.hashPassword(PW);
const sup = ins("usuario", { nombre: "Super", email: "s@x.test", password_hash: hash, rol: "superadmin" });
sq.prepare("UPDATE usuario SET password_hash=?").run(hash);
const ses = async (u, t, o = {}) =>
  ins("sesion", { id: await m.hashSessionToken(t), usuario_id: u, expires_at: "2099-01-01T00:00:00Z", ...o });
await ses(sup, "tsup");
let x;
const N = (rol, e, o = {}) => ({ nombre: "Nuevo", email: e, password: "provisional-123", rol, ...o });
// ── roles y /me
x = await call("tsup", "GET", "/auth/me");
ok(
  "/me superadmin: campos y permisos",
  x.d.es_superadmin === true &&
    x.d.admins_actuales === 2 &&
    x.d.admins_max === 4 &&
    x.d.usuario.permisos.length > 15,
  x.d,
);
x = await call("tadm", "GET", "/auth/me");
ok("/me admin", x.d.es_superadmin === false && x.d.usuario.permisos.length > 15);
x = await call("tadm", "POST", "/usuarios", N("admin", "n1@x.test", { password_actual: PW }));
ok("admin intenta crear admin → 403", x.s == 403, x);
x = await call("tage", "POST", "/usuarios", N("agente", "n1@x.test"));
ok("agente no crea usuarios → 403", x.s == 403, x);
x = await call("tsup", "POST", "/usuarios", N("admin", "n1@x.test"));
ok(
  "superadmin sin contraseña actual → 400",
  x.s == 400 && /contraseña actual/.test(x.d.error) && !uno("SELECT 1 FROM usuario WHERE email='n1@x.test'"),
  x,
);
x = await call("tsup", "POST", "/usuarios", N("admin", "n1@x.test", { password_actual: "mala" }));
ok("contraseña actual equivocada → 400", x.s == 400, x);
x = await call("tsup", "POST", "/usuarios", N("superadmin", "n1@x.test", { password_actual: PW }));
ok("no se crea un segundo superadmin → 400", x.s == 400, x);
x = await call("tsup", "POST", "/usuarios", N("admin", "n3@x.test", { password_actual: PW }));
ok("3.er administrador", x.s == 201 && U(x.d.id).rol == "admin", x);
const a3 = x.d.id;
{
  const rs = await Promise.all(
    [4, 5, 6].map((i) =>
      call("tsup", "POST", "/usuarios", N("admin", `n${i}@x.test`, { password_actual: PW })),
    ),
  );
  ok(
    "tres altas simultáneas para el 4.º lugar: solo entra una",
    rs.filter((r) => r.s == 201).length == 1 && rs.filter((r) => r.s == 409).length == 2,
    rs.map((r) => [r.s, r.d]),
  );
}
x = await call("tsup", "POST", "/usuarios", N("admin", "n7@x.test", { password_actual: PW }));
ok(
  "5.º administrador rechazado con el mensaje",
  x.s == 409 && x.d.error == "Ya existen 4 administradores",
  x,
);
x = await call("tsup", "PATCH", "/usuarios/" + age, { rol: "admin", password_actual: PW });
ok("ascender con el cupo lleno → 409", x.s == 409 && U(age).rol == "agente", x);
x = await call("tadm", "POST", "/usuarios", N("agente", "ag@x.test", { permisos: ["reservas.ver"] }));
const ag = x.d.id;
ok(
  "admin crea agente, provisional a 3 días",
  x.s == 201 &&
    U(ag).debe_cambiar_password == 1 &&
    Math.abs(Date.parse(U(ag).password_expira_at.replace(" ", "T") + "Z") - Date.now() - 3 * 864e5) < 5000,
  x,
);
for (const [n, t] of [
  ["otro admin", a3],
  ["el superadmin", sup],
  ["sí mismo", adm],
])
  for (const [met, ruta, b] of [
    ["PATCH", "", { nombre: "Hackeado" }],
    ["PATCH", "", { activo: false }],
    ["DELETE", ""],
    ["POST", "/password", { password: "otra-clave-123" }],
  ]) {
    if (t == adm && ruta) continue;
    x = await call("tadm", met, `/usuarios/${t}${ruta}`, b);
    ok(
      `admin no toca a ${n}: ${met}${ruta} ${b ? Object.keys(b) : ""}`,
      x.s == 403 && U(t).nombre != "Hackeado",
      x,
    );
  }
x = await call("tadm", "PATCH", "/usuarios/" + ag, { nombre: "Agente X", permisos: ["clientes.ver"] });
ok("admin edita agente", x.s == 200 && U(ag).nombre == "Agente X", x);
x = await call("tadm", "PATCH", "/usuarios/" + ag, { rol: "admin" });
ok("admin no cambia roles → 403", x.s == 403, x);
for (const [w, c] of [
  ["tsup", 400],
  ["tadm", 403],
])
  for (const b of [{ activo: false }, { rol: "agente" }, { rol: "admin" }]) {
    x = await call(w, "PATCH", "/usuarios/" + sup, b);
    ok(
      `nadie desactiva ni degrada al superadmin: ${w} ${JSON.stringify(b)} → ${c}`,
      x.s == c && U(sup).rol == "superadmin" && U(sup).activo == 1,
      x,
    );
  }
x = await call("tsup", "DELETE", "/usuarios/" + sup);
ok("superadmin no se elimina a sí mismo", x.s == 400 && /no se puede eliminar/.test(x.d.error), x);
x = await call("tsup", "PATCH", "/usuarios/" + a3, { rol: "agente", permisos: ["reservas.ver"] });
ok(
  "superadmin degrada a un admin con permisos nuevos",
  x.s == 200 &&
    U(a3).rol == "agente" &&
    uno("SELECT COUNT(*) n FROM usuario_permiso WHERE usuario_id=?", a3).n == 1,
  x,
);
x = await call("tsup", "PATCH", "/usuarios/" + a3, { rol: "admin" });
ok("ascender sin contraseña actual → 400", x.s == 400 && U(a3).rol == "agente", x);
x = await call("tsup", "PATCH", "/usuarios/" + a3, { rol: "admin", password_actual: PW });
ok(
  "ascender con contraseña: borra sus filas de permisos",
  x.s == 200 &&
    U(a3).rol == "admin" &&
    uno("SELECT COUNT(*) n FROM usuario_permiso WHERE usuario_id=?", a3).n == 0,
  x,
);
x = await call("tsup", "PATCH", "/usuarios/" + a3, { activo: false });
ok("superadmin desactiva a un admin", x.s == 200 && U(a3).activo == 0, x);
x = await call("tsup", "POST", "/usuarios", N("admin", "n8@x.test", { password_actual: PW }));
ok("un admin desactivado sigue ocupando lugar", x.s == 409, x);
x = await call("tsup", "DELETE", "/usuarios/" + a3);
ok("superadmin elimina a un admin sin actividad", x.s == 200 && !U(a3), x);
x = await call("tadm", "GET", "/usuarios");
ok(
  "lista: puede_gestionar y plantilla",
  x.d.usuarios[0].rol == "superadmin" &&
    !x.d.usuarios[0].puede_gestionar &&
    x.d.usuarios.find((u) => u.id == ag).puede_gestionar,
  x.d,
);
x = await call("tadm", "GET", "/usuarios/catalogo");
ok("catálogo con password_min", x.d.password_min === 10, x.d);
x = await call("tsup", "PATCH", "/config", { cambios: { "seguridad.max_admins": 5 } });
ok("max_admins es un ajuste", x.s == 200, x);
await call("tsup", "PATCH", "/config", { cambios: { "seguridad.max_admins": 4 } });
// ── origen
const nota = () =>
  raw("PATCH", "/usuarios/" + ag, { nombre: "Origen" }, { cookie: CK + "tadm", origin: "https://malo.test" });
x = await nota();
ok("PATCH con Origin ajeno → 403", x.s == 403 && U(ag).nombre == "Agente X", x);
x = await call("tadm", "POST", "/usuarios", N("agente", "z@x.test"), { origin: "https://www.x.mx" });
ok("POST desde otro subdominio → 403", x.s == 403, x);
x = await call("tadm", "POST", "/usuarios", N("agente", "z@x.test"), { origin: "null" });
ok("Origin null → 403", x.s == 403, x);
{
  const h = { cookie: CK + "tadm", "content-type": "application/json" };
  const r = await m.default.fetch(
    new Request("http://x/usuarios/" + ag, { method: "DELETE", headers: h }),
    env,
    ctx,
  );
  ok("sin Origin → 403", r.status == 403);
}
x = await call("tadm", "GET", "/usuarios", undefined, { origin: "https://malo.test" });
ok(
  "GET con otro Origin: lee, pero sin permiso CORS",
  x.s == 200 && !x.h.get("access-control-allow-origin"),
  x.h,
);
x = await raw("POST", "/auth/login", { email: "s@x.test", password: PW }, { origin: "https://malo.test" });
ok("login con Origin ajeno → 403", x.s == 403, x);
x = await call("tsup", "POST", "/auth/logout", undefined, { origin: "https://malo.test" });
ok("logout con Origin ajeno → 403 y sesión viva", x.s == 403 && S(sup) == 1, x);
{
  const f = async (p, h, b = "{}") =>
    (
      await m.default.fetch(
        new Request("http://x" + p, {
          method: "POST",
          headers: { "content-type": "application/json", ...h },
          body: b,
        }),
        env,
        ctx,
      )
    ).status;
  const T = { authorization: "Bearer svc" };
  const r = {};
  for (const p of [
    "/reservas",
    "/reservas/stripe-evento",
    "/cupones/validar",
    "/productos/cotizar",
    "/pagos/enlace-confirmado",
    "/telegram/alerta-worker",
    "/telegram/voucher-worker",
    "/voucher/datos",
    "/estado/api",
  ])
    r[p] = [await f(p, T), await f(p, {})];
  ok(
    "rutas con token: sin Origin no las frena el origen; sin token → 401",
    Object.values(r).every(([a, b]) => a != 403 && a != 401 && (b == 401 || b == 404)),
    r,
  );
  r.w = await f("/telegram/webhook", { "x-telegram-bot-api-secret-token": "s".repeat(20) });
  ok("webhook de Telegram sin Origin pasa", r.w == 200, r.w);
  r.e = (
    await m.default.fetch(
      new Request("http://x/estado", {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded", origin: "null" },
        body: "codigo=X&contacto=y",
      }),
      env,
      ctx,
    )
  ).status;
  ok("página pública de estado pasa", r.e != 403, r.e);
}
// ── login
const L = (e, p, ip = "2.2.2.2") =>
  raw("POST", "/auth/login", { email: e, password: p }, { "cf-connecting-ip": ip });
x = await L("s@x.test", PW);
ok(
  "login: cookie __Host-, sin Domain",
  x.s == 200 &&
    /^__Host-crm_session=/.test(x.ck) &&
    !/domain/i.test(x.ck) &&
    /HttpOnly/.test(x.ck) &&
    /Secure/.test(x.ck) &&
    /SameSite=Lax/.test(x.ck) &&
    /Path=\//.test(x.ck),
  x.ck,
);
const tk = x.ck.match(/=([0-9a-f]+)/)[1];
x = await call(tk, "GET", "/auth/me");
ok("la cookie nueva sirve", x.s == 200);
x = await raw("GET", "/auth/me", undefined, { cookie: "crm_session=" + tk });
ok("la cookie antigua ya no", x.s == 401);
x = await raw("GET", "/auth/me", undefined, { cookie: `crm_session=viejo; ${CK}${tk}` });
ok("convive con una crm_session vieja", x.s == 200);
x = await call(tk, "POST", "/auth/logout");
ok(
  "cerrar sesión: registrado, sesión y cookie borradas",
  x.s == 200 &&
    act().accion == "login.salida" &&
    act().usuario_id == sup &&
    /Max-Age=0/.test(x.ck) &&
    (await call(tk, "GET", "/auth/me")).s == 401,
  [x, act()],
);
{
  const n = uno("SELECT COUNT(*) n FROM actividad").n;
  await raw("POST", "/auth/logout");
  ok("cerrar sin sesión no registra nada", uno("SELECT COUNT(*) n FROM actividad").n == n);
}
await L("mi contraseña secreta", "x", "3.3.3.1");
ok(
  "bitácora: texto que no es correo → (formato inválido)",
  act().detalle.email == "(formato inválido)" &&
    !JSON.stringify(sq.prepare("SELECT detalle FROM actividad").all()).includes("secreta"),
  act(),
);
await L("nadie@x.test", "x", "3.3.3.1");
ok("bitácora: correo con forma válida se guarda", act().detalle.email == "nadie@x.test", act());
// ── límites
sq.exec("DELETE FROM intento_login");
let r = [];
for (let i = 0; i < 6; i++) r.push((await L("a@x.test", "mal", "4.4.4.4")).s);
ok("correo+IP: 5 fallos y bloqueo", r.join() == "401,401,401,401,401,429", r);
x = await L("a@x.test", PW, "5.5.5.5");
ok("el dueño entra desde otra IP", x.s == 200, x);
ok("su acierto no levanta el bloqueo del atacante", (await L("a@x.test", PW, "4.4.4.4")).s == 429);
sq.exec("DELETE FROM intento_login");
r = [];
for (let i = 0; i < 21; i++) r.push((await L("a@x.test", "mal", "6.6.6." + (i >> 2))).s);
ok("solo correo: bloquea tras 20 desde varias IP", r.slice(0, 20).every((s) => s == 401) && r[20] == 429, r);
sq.exec("DELETE FROM intento_login");
r = [];
for (let i = 0; i < 31; i++) r.push((await L(`u${i}@x.test`, "mal", "7.7.7.7")).s);
ok("solo IP: bloquea tras 30", r.slice(0, 30).every((s) => s == 401) && r[30] == 429, r);
sq.exec("DELETE FROM intento_login");
r = (await Promise.all(Array.from({ length: 25 }, () => L("a@x.test", "mal", "8.8.8.8")))).map((x) => x.s);
ok(
  "25 intentos simultáneos: solo 5 llegan a probar la contraseña",
  r.filter((s) => s == 401).length == 5 && r.filter((s) => s == 429).length == 20,
  r,
);
sq.exec("DELETE FROM intento_login");
for (let i = 0; i < 35; i++) {
  r = (await L("a@x.test", PW, "9.9.9.9")).s;
  if (r != 200) break;
}
ok("35 accesos correctos desde la oficina no gastan el límite por IP", r == 200, r);
sq.exec("DELETE FROM intento_login");
r = await Promise.all(Array.from({ length: 12 }, () => m.registrarFallo(DB, "k", 5)));
ok(
  "conteo atómico: 12 simultáneos dan 1..12",
  r.sort((a, b) => a - b).join() == "1,2,3,4,5,6,7,8,9,10,11,12",
  r,
);
sq.prepare("UPDATE intento_login SET desde=?,bloqueado_hasta=?").run(
  new Date(Date.now() - 16 * 6e4).toISOString(),
  null,
);
ok("pasada la ventana, vuelve a 1", (await m.registrarFallo(DB, "k", 5)) == 1);
// ── tiempo
sq.exec("DELETE FROM intento_login");
{
  const med = (a) => a.sort((x, y) => x - y)[a.length >> 1];
  const t = { si: [], no: [], ina: [] };
  sq.prepare("UPDATE usuario SET activo=0 WHERE id=?").run(ag);
  for (let i = 0; i < 25; i++)
    for (const [k, e] of [
      ["si", "a@x.test"],
      ["no", "noexiste@x.test"],
      ["ina", "ag@x.test"],
    ]) {
      sq.exec("DELETE FROM intento_login");
      const a = performance.now();
      await L(e, "mal", "1.2.3.4");
      t[k].push(performance.now() - a);
    }
  sq.prepare("UPDATE usuario SET activo=1 WHERE id=?").run(ag);
  const [a, b, c] = [med(t.si), med(t.no), med(t.ina)];
  ok(
    `tiempo parecido: existe ${a.toFixed(1)} ms, no existe ${b.toFixed(1)} ms, inactivo ${c.toFixed(1)} ms`,
    Math.abs(a - b) / a < 0.25 && Math.abs(a - c) / a < 0.25,
  );
}
// ── sesiones
sq.exec("DELETE FROM intento_login");
const dias = (d) => new Date(Date.now() + d * 864e5).toISOString(),
  cre = (d) => dias(d).slice(0, 19).replace("T", " ");
await ses(ag, "viejo", { expires_at: dias(-1) });
await ses(ag, "abs", { created_at: cre(-31) });
await ses(ag, "bien", { created_at: cre(-29.5), expires_at: dias(0.2) });
sq.prepare("UPDATE usuario SET debe_cambiar_password=0,password_expira_at=NULL WHERE id=?").run(ag);
x = await call("abs", "GET", "/auth/me");
ok("más de 30 días desde su creación → 401 aunque no haya vencido", x.s == 401 && S(ag) == 2, x);
x = await call("bien", "GET", "/auth/me");
{
  const e = uno("SELECT expires_at FROM sesion WHERE id=?", await m.hashSessionToken("bien")).expires_at;
  const h = (Date.parse(e) - Date.now()) / 36e5;
  ok(
    "la renovación no pasa del límite absoluto",
    x.s == 200 && h > 11 && h < 12.1 && +x.ck.match(/Max-Age=(\d+)/)[1] <= 43200,
    [h, x.ck],
  );
}
x = await call("bien", "GET", "/auth/me");
ok("y no se reescribe en cada petición", !x.ck, x.ck);
await L("s@x.test", PW);
ok("limpieza de vencidas al iniciar sesión", S(ag) == 1, S(ag));
// ── correo y contraseña
await ses(ag, "g1");
await ses(ag, "g2");
x = await call("tadm", "PATCH", "/usuarios/" + ag, { email: "nuevo@x.test" });
const ac = sq.prepare("SELECT accion,detalle FROM actividad ORDER BY id DESC LIMIT 2").all();
ok(
  "cambiar el correo cierra sesiones y queda registrado",
  x.s == 200 &&
    x.d.sesiones_cerradas &&
    S(ag) == 0 &&
    ac.some((a) => a.accion == "usuario.correo" && /ag@x.test.*nuevo@x.test/.test(a.detalle)),
  [x, ac],
);
await ses(ag, "g3");
await call("tadm", "PATCH", "/usuarios/" + ag, { nombre: "Otro" });
ok("cambiar solo el nombre no las cierra", S(ag) == 1);
ins("telegram_enlace", { usuario_id: ag, chat_id: "77" });
ins("telegram_codigo", { codigo: "ABCD", usuario_id: ag, expira_at: "2099-01-01" });
x = await call("tadm", "POST", `/usuarios/${ag}/password`, { password: "provisional-456" });
ok(
  "restablecer: cierra sesiones, desvincula Telegram y pone vencimiento",
  x.s == 200 &&
    x.d.telegram_desvinculado &&
    S(ag) == 0 &&
    !uno("SELECT 1 FROM telegram_enlace WHERE usuario_id=?", ag) &&
    !uno("SELECT 1 FROM telegram_codigo WHERE usuario_id=?", ag) &&
    U(ag).password_expira_at,
  x,
);
x = await L("nuevo@x.test", "provisional-456");
ok("provisional vigente: entra y debe cambiarla", x.s == 200 && x.d.usuario.debeCambiarPassword, x);
const tp = x.ck.match(/=([0-9a-f]+)/)[1];
sq.prepare("UPDATE usuario SET password_expira_at=datetime('now','-1 minute') WHERE id=?").run(ag);
const antes = S(ag);
x = await L("nuevo@x.test", "provisional-456");
ok(
  "provisional vencida → 403 con aviso, sin sesión",
  x.s == 403 && /venció/.test(x.d.error) && !x.ck && S(ag) == antes && act().detalle.motivo,
  x,
);
x = await L("nuevo@x.test", "otra-mala");
ok("vencida y contraseña mala: mensaje genérico", x.s == 401 && x.d.error == "Credenciales inválidas", x);
x = await call(tp, "POST", "/auth/cambiar-password", {
  actual: "provisional-456",
  nueva: "mi-clave-personal",
});
ok("cambiar la provisional quita el vencimiento", x.s == 200 && U(ag).password_expira_at === null, x);
ok("y ya entra normal", (await L("nuevo@x.test", "mi-clave-personal")).s == 200);
r = [];
for (let i = 0; i < 6; i++)
  r.push(
    (await call(tp, "POST", "/auth/cambiar-password", { actual: "mala", nueva: "mi-clave-personal2" })).s,
  );
ok("contraseña actual: 5 fallos y bloqueo", r.join() == "400,400,400,400,400,429", r);
// ── candado de precio y permisos operativos, para los dos
for (const [w, n] of [
  ["tadm", "admin"],
  ["tsup", "superadmin"],
]) {
  const i = res({ tarifa: "premium" });
  pago(i, 100);
  const P = (b) => call(w, "PATCH", "/reservas/" + i, b);
  x = await P({ monto: 130 });
  ok(`candado (${n}): sin motivo → 400`, x.s == 400 && /motivo/.test(x.d.error), x);
  x = await P({ monto: 130, motivo: "Cambio pedido" });
  ok(`candado (${n}): con motivo → 200`, x.s == 200, x);
  pago(i, 30);
  x = await call(w, "GET", "/reservas/" + i);
  ok(`candado (${n}): puede_editar_precio`, x.d.pagado_completo && x.d.puede_editar_precio, x.d);
  x = await call(w, "GET", "/config");
  ok(`${n}: ajustes de seguridad editables`, JSON.stringify(x.d).includes("seguridad.max_admins"), x.s);
}
{
  const i = res({ tarifa: "premium" });
  pago(i, 100);
  x = await call("tage", "PATCH", "/reservas/" + i, { monto: 130, motivo: "Cambio pedido" });
  ok("candado (agente): → 403", x.s == 403, x);
}
console.log(`total ${tot}, fallos ${bad}`);
