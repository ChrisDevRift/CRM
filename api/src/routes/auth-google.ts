// api/src/routes/auth-google.ts
// Acceso con Google. Se activa desde una sesión abierta y después sirve para entrar. Nunca crea usuarios ni
// reconoce a nadie por su correo: al entrar solo cuenta el identificador estable de la cuenta (sub).
import { Hono, type Context } from "hono";
import { getCookie, setCookie, deleteCookie } from "hono/cookie";
import type { Bindings } from "../types";
import {
  idUsuarioConSesion,
  iniciarSesion,
  requireAuth,
  type UsuarioSesion,
} from "../lib/auth";
import { registrarActividad } from "../lib/actividad";
import { origenPanel } from "../lib/origen";
import { errorPasswordActual } from "../lib/password";
import {
  devolverIntento,
  registrarFallo,
  segundosDeEspera,
  MAX_FALLOS_IP,
} from "../lib/throttle";
import {
  aleatorio,
  googleHabilitado,
  pedirIdToken,
  registrarCambioGoogle,
  urlAutorizacion,
  validarIdToken,
  type CuentaGoogle,
} from "../lib/google";

type Env = { Bindings: Bindings; Variables: { usuario: UsuarioSesion } };
export const authGoogleRoutes = new Hono<Env>();

const COOKIE_ESTADO = "__Host-crm_oauth";
const COOKIE_OPTS = {
  httpOnly: true,
  secure: true,
  sameSite: "Lax",
  path: "/",
} as const;
const VIGENCIA_MIN = 10;

type Estado = {
  id: string;
  modo: "login" | "vincular";
  usuario_id: number | null;
  nonce: string;
  code_verifier: string;
  usado: number;
  vigente: number;
};

/** Causa real de un rechazo al entrar: solo se ve en Actividad. */
type Motivo =
  | "estado_invalido"
  | "token_invalido"
  | "correo_no_verificado"
  | "no_vinculado"
  | "usuario_inactivo"
  | "correo_distinto";

const deshabilitado = (c: Context<Env>) =>
  c.json({ error: "El acceso con Google no está disponible" }, 503);

/** Las rutas del panel son fijas: ningún dato de la petición decide a dónde se redirige. */
const alPanel = (c: Context<Env>, ruta: string) =>
  c.redirect(`${origenPanel(c.env)}${ruta}`);

const claveIp = (c: Context<Env>, prefijo: string) =>
  `${prefijo}:${c.req.header("cf-connecting-ip") ?? "desconocida"}`;

/** Cuenta el intento por adelantado. true = esa clave ya pasó del límite. */
async function excedeLimite(db: D1Database, clave: string) {
  if ((await segundosDeEspera(db, [clave])) > 0) return true;
  return (await registrarFallo(db, clave, MAX_FALLOS_IP)) > MAX_FALLOS_IP;
}

/** Un intento que terminó bien (o que la persona canceló) no cuenta: varios usuarios pueden compartir IP. */
async function devolverIntentos(c: Context<Env>) {
  for (const prefijo of ["google-inicio", "google"])
    await devolverIntento(c.env.DB, claveIp(c, prefijo), MAX_FALLOS_IP);
}

/** Guarda el estado del intento, pone su cookie y devuelve la dirección de Google. */
async function crearEstado(
  c: Context<Env>,
  modo: Estado["modo"],
  usuarioId: number | null,
): Promise<string> {
  const e = { state: aleatorio(), nonce: aleatorio(), verifier: aleatorio() };
  const db = c.env.DB;
  await db.batch([
    db
      .prepare(
        "DELETE FROM oauth_estado WHERE vence_en <= datetime('now') OR usuario_id = ?",
      )
      .bind(usuarioId),
    db
      .prepare(
        `INSERT INTO oauth_estado (id, modo, usuario_id, nonce, code_verifier, vence_en)
         VALUES (?, ?, ?, ?, ?, datetime('now', '+${VIGENCIA_MIN} minutes'))`,
      )
      .bind(e.state, modo, usuarioId, e.nonce, e.verifier),
  ]);
  setCookie(c, COOKIE_ESTADO, e.state, {
    ...COOKIE_OPTS,
    maxAge: VIGENCIA_MIN * 60,
  });
  return urlAutorizacion(c, e);
}

// ── GET /auth/google/config: público, para que el login sepa si muestra el botón ──
authGoogleRoutes.get("/config", (c) =>
  c.json({ habilitado: googleHabilitado(c.env) }),
);

// ── GET /auth/google/inicio: entrar (sin sesión) ──────────────────────────
authGoogleRoutes.get("/inicio", async (c) => {
  if (!googleHabilitado(c.env)) return deshabilitado(c);
  if (await excedeLimite(c.env.DB, claveIp(c, "google-inicio")))
    return alPanel(c, "/login?error=google_intentos");
  return c.redirect(await crearEstado(c, "login", null));
});

// ── POST /auth/google/vincular/iniciar: activar desde la sesión ───────────
// requireAuth ya rechaza con 403 a quien todavía tiene la contraseña provisional.
authGoogleRoutes.post("/vincular/iniciar", requireAuth(), async (c) => {
  if (!googleHabilitado(c.env)) return deshabilitado(c);
  const uid = c.get("usuario").id;
  const ya = await c.env.DB.prepare(
    "SELECT 1 AS x FROM usuario_identidad WHERE usuario_id = ? AND proveedor = 'google'",
  )
    .bind(uid)
    .first();
  if (ya) return c.json({ error: "Ya tienes activado el acceso con Google" }, 409);
  return c.json({ url: await crearEstado(c, "vincular", uid) });
});

// ── GET /auth/google/callback: regreso de Google ──────────────────────────
// Es una navegación, no una petición del panel: la protege el estado de un solo uso, atado a la cookie.
authGoogleRoutes.get("/callback", async (c) => {
  const db = c.env.DB;
  const cookie = getCookie(c, COOKIE_ESTADO) ?? "";
  deleteCookie(c, COOKIE_ESTADO, COOKIE_OPTS);
  if (!googleHabilitado(c.env)) return deshabilitado(c);

  const state = c.req.query("state") ?? "";
  // Leer y marcar van en la misma transacción: solo una petición puede encontrarlo sin usar.
  const [leido] = await db.batch<Estado>([
    db
      .prepare(
        `SELECT id, modo, usuario_id, nonce, code_verifier, usado, vence_en > datetime('now') AS vigente
         FROM oauth_estado WHERE id = ?`,
      )
      .bind(state),
    db
      .prepare("UPDATE oauth_estado SET usado = 1 WHERE id IN (?, ?)")
      .bind(state, cookie),
  ]);

  if (await excedeLimite(db, claveIp(c, "google")))
    return alPanel(c, "/login?error=google_intentos");

  const estado = leido.results[0];
  const vincular = estado?.modo === "vincular";
  const terminar = (codigo: string) =>
    alPanel(
      c,
      vincular
        ? `/mi-cuenta?google=${codigo}`
        : `/login?error=google_${codigo}`,
    );
  const rechazar = (
    motivo: Motivo,
    codigo: string,
    usuarioId: number | null = null,
    email?: string,
  ) => {
    if (!vincular)
      registrarActividad(c, usuarioId, "login.fallido", {
        detalle: { metodo: "google", motivo, ...(email ? { email } : {}) },
      });
    return terminar(codigo);
  };

  if (!estado || estado.usado || !estado.vigente || estado.id !== cookie)
    return rechazar("estado_invalido", "vencido");
  // Al vincular, quien regresa debe ser quien lo pidió, todavía con su sesión.
  if (vincular && (await idUsuarioConSesion(c)) !== estado.usuario_id)
    return rechazar("estado_invalido", "vencido");

  const code = c.req.query("code");
  if (!code) {
    // Canceló en la pantalla de Google.
    await devolverIntentos(c);
    return terminar("cancelado");
  }

  let cuenta: CuentaGoogle;
  try {
    const token = await pedirIdToken(c, code, estado.code_verifier);
    cuenta = await validarIdToken(token, c.env.GOOGLE_CLIENT_ID!, estado.nonce);
  } catch (e) {
    console.error("google:", String(e).slice(0, 200));
    return rechazar("token_invalido", "error");
  }
  if (!cuenta.verificado)
    return rechazar("correo_no_verificado", "error", null, cuenta.email);

  if (vincular) {
    const codigo = await vincularCuenta(c, estado.usuario_id!, cuenta);
    if (codigo === "ok") await devolverIntentos(c);
    return terminar(codigo);
  }

  const u = await db
    .prepare(
      `SELECT i.id AS identidad_id, i.email_google, u.id, u.email, u.activo
       FROM usuario_identidad i JOIN usuario u ON u.id = i.usuario_id
       WHERE i.proveedor = 'google' AND i.sub = ?`,
    )
    .bind(cuenta.sub)
    .first<{
      identidad_id: number;
      email_google: string;
      id: number;
      email: string;
      activo: number;
    }>();
  // Mismo código en los tres casos: a quien intenta entrar no se le dice cuál fue.
  if (!u) return rechazar("no_vinculado", "no_activada", null, cuenta.email);
  if (!u.activo)
    return rechazar("usuario_inactivo", "no_activada", u.id, cuenta.email);
  if (u.email_google !== u.email.toLowerCase())
    return rechazar("correo_distinto", "no_activada", u.id, cuenta.email);

  await devolverIntentos(c);
  await db
    .prepare("UPDATE usuario_identidad SET ultimo_uso = datetime('now') WHERE id = ?")
    .bind(u.identidad_id)
    .run();
  await iniciarSesion(c, u.id, "google");
  return alPanel(c, "/");
});

/** Guarda el vínculo si el correo de Google es el del usuario. Devuelve el código para /mi-cuenta?google=. */
async function vincularCuenta(
  c: Context<Env>,
  usuarioId: number,
  cuenta: CuentaGoogle,
): Promise<"ok" | "correo_distinto" | "en_uso"> {
  const db = c.env.DB;
  const u = await db
    .prepare("SELECT id, nombre, email FROM usuario WHERE id = ?")
    .bind(usuarioId)
    .first<{ id: number; nombre: string; email: string }>();
  if (!u || u.email.toLowerCase() !== cuenta.email) return "correo_distinto";
  try {
    // El correo se vuelve a exigir al guardar, por si un administrador lo cambió en ese instante.
    const r = await db
      .prepare(
        `INSERT INTO usuario_identidad (usuario_id, proveedor, sub, email_google)
         SELECT id, 'google', ?, ? FROM usuario WHERE id = ? AND email = ? AND activo = 1`,
      )
      .bind(cuenta.sub, cuenta.email, u.id, u.email)
      .run();
    if (!r.meta.changes) return "correo_distinto";
  } catch (e) {
    if (String(e).includes("UNIQUE")) return "en_uso";
    throw e;
  }
  registrarCambioGoogle(c, u.id, u, "google.vinculado");
  return "ok";
}

// ── POST /auth/google/desvincular  { password_actual } ────────────────────
// Funciona aunque Google esté deshabilitado: siempre se puede quitar un acceso.
authGoogleRoutes.post("/desvincular", requireAuth(), async (c) => {
  const u = c.get("usuario");
  const b = await c.req
    .json<{ password_actual?: unknown }>()
    .catch(() => null);
  if (typeof b?.password_actual !== "string" || !b.password_actual)
    return c.json({ error: "Escribe tu contraseña actual" }, 400);
  const err = await errorPasswordActual(c.env.DB, u.id, b.password_actual);
  if (err) {
    if (err.espera) c.header("Retry-After", String(err.espera));
    return c.json({ error: err.error }, err.status);
  }
  const r = await c.env.DB.prepare(
    "DELETE FROM usuario_identidad WHERE usuario_id = ? AND proveedor = 'google'",
  )
    .bind(u.id)
    .run();
  if (!r.meta.changes)
    return c.json({ error: "No tienes activado el acceso con Google" }, 409);
  registrarCambioGoogle(c, u.id, u, "google.desvinculado");
  return c.json({ status: "ok" });
});
