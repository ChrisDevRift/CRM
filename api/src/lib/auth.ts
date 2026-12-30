//api/src/lib/auth.ts
import type { Context, MiddlewareHandler } from "hono";
import { getCookie, setCookie, deleteCookie } from "hono/cookie";
import type { Bindings } from "../types";
import { generateSessionToken, hashSessionToken } from "./crypto";
import { TODOS_LOS_PERMISOS, esPermisoValido, type Permiso } from "./permisos";
import { cfgNum } from "./config";
import { esAdmin, esSuperadmin, type Rol } from "./roles";
import { rechazoPorOrigen } from "./origen";
import { registrarActividad } from "./actividad";

// Con el prefijo __Host- el navegador solo la acepta sin Domain: es exclusiva del host de la API y ningún otro
// subdominio la recibe ni la puede pisar. El nombre nuevo evita chocar con la crm_session que quedó en los navegadores.
const COOKIE_NAME = "__Host-crm_session";
const sesionSeg = () => cfgNum("seguridad.sesion_dias") * 24 * 60 * 60; // se edita en Configuración
const RENEW_THRESHOLD_SEC = 24 * 60 * 60; // renueva si queda menos de 1 día
const SESION_MAX_DIAS = 30; // desde que se creó, aunque se siga usando

const RUTAS_SIN_CAMBIO = ["/auth/me", "/auth/cambiar-password"];

export type UsuarioSesion = {
  id: number;
  nombre: string;
  email: string;
  rol: Rol;
  /** Permisos efectivos. Superadmin y admin los tienen todos. */
  permisos: Permiso[];
  /** El admin definió su contraseña y debe cambiarla en el primer acceso. */
  debeCambiarPassword: boolean;
};

/** ¿Puede este usuario hacer esto? Superadmin y admin siempre pueden. */
export function tienePermiso(u: UsuarioSesion, permiso: Permiso): boolean {
  return esAdmin(u) || u.permisos.includes(permiso);
}

type Env = { Bindings: Bindings; Variables: { usuario: UsuarioSesion } };

const COOKIE_OPTS = {
  httpOnly: true,
  secure: true,
  sameSite: "Lax",
  path: "/",
} as const;

/** Borra las sesiones vencidas o que pasaron del límite absoluto. Se llama en cada inicio de sesión. */
export async function limpiarSesionesVencidas(db: D1Database): Promise<void> {
  await db
    .prepare(
      `DELETE FROM sesion WHERE expires_at < ? OR created_at < datetime('now', '-${SESION_MAX_DIAS} days')`,
    )
    .bind(new Date().toISOString())
    .run();
}

/** Crea una sesión nueva en D1 y pone la cookie en la respuesta. */
export async function crearSesion<E extends { Bindings: Bindings }>(
  c: Context<E>,
  usuarioId: number,
) {
  const token = generateSessionToken();
  const tokenHash = await hashSessionToken(token);
  const expiresAt = new Date(Date.now() + sesionSeg() * 1000).toISOString();

  await c.env.DB.prepare(
    "INSERT INTO sesion (id, usuario_id, expires_at, user_agent) VALUES (?, ?, ?, ?)",
  )
    .bind(tokenHash, usuarioId, expiresAt, c.req.header("user-agent") ?? null)
    .run();

  setCookie(c, COOKIE_NAME, token, { ...COOKIE_OPTS, maxAge: sesionSeg() });
}

/** Lo que ocurre en todo inicio de sesión correcto, sea con contraseña o con Google. */
export async function iniciarSesion<E extends { Bindings: Bindings }>(
  c: Context<E>,
  usuarioId: number,
  metodo?: "google",
) {
  await limpiarSesionesVencidas(c.env.DB);
  await crearSesion(c, usuarioId);
  await c.env.DB.prepare(
    "UPDATE usuario SET ultimo_acceso = datetime('now') WHERE id = ?",
  )
    .bind(usuarioId)
    .run();
  registrarActividad(
    c,
    usuarioId,
    "login.ok",
    metodo ? { detalle: { metodo } } : {},
  );
}

/** Usuario activo, y sin contraseña provisional, de la sesión de esta petición; null si no hay. */
export async function idUsuarioConSesion<E extends { Bindings: Bindings }>(
  c: Context<E>,
): Promise<number | null> {
  const id = await idSesionActual(c);
  if (!id) return null;
  const fila = await c.env.DB.prepare(
    `SELECT u.id FROM sesion s JOIN usuario u ON u.id = s.usuario_id
     WHERE s.id = ? AND s.expires_at > ? AND s.created_at >= datetime('now', '-${SESION_MAX_DIAS} days')
       AND u.activo = 1 AND u.debe_cambiar_password = 0`,
  )
    .bind(id, new Date().toISOString())
    .first<{ id: number }>();
  return fila?.id ?? null;
}

/** Borra la sesión actual de D1 y limpia la cookie. Devuelve de quién era, o null si no había. */
export async function cerrarSesion<E extends { Bindings: Bindings }>(
  c: Context<E>,
): Promise<number | null> {
  const token = getCookie(c, COOKIE_NAME);
  let usuarioId: number | null = null;
  if (token) {
    const tokenHash = await hashSessionToken(token);
    const fila = await c.env.DB.prepare(
      "DELETE FROM sesion WHERE id = ? RETURNING usuario_id",
    )
      .bind(tokenHash)
      .first<{ usuario_id: number }>();
    usuarioId = fila?.usuario_id ?? null;
  }
  deleteCookie(c, COOKIE_NAME, COOKIE_OPTS);
  return usuarioId;
}

/**
 * Exige sesión válida y, si se indica, un permiso. Cuelga el usuario (con sus permisos
 * efectivos) en el contexto (c.get('usuario')) y renueva la sesión si queda poco tiempo.
 *
 *   requireAuth()                 → basta con tener sesión
 *   requireAuth('clientes.ver')   → además exige ese permiso (superadmin y admin siempre pasan)
 *
 * Si la petición modifica datos, exige además que venga del panel (cabecera Origin).
 *
 * Los permisos se leen de la base en cada petición: un cambio o una desactivación
 * surte efecto de inmediato, sin invalidar sesiones.
 */
export function requireAuth(
  permiso?: Permiso | "admin" | "superadmin",
): MiddlewareHandler<Env> {
  return async (c, next) => {
    const rechazo = rechazoPorOrigen(c);
    if (rechazo) return rechazo;

    const token = getCookie(c, COOKIE_NAME);
    if (!token) return c.json({ error: "No autenticado" }, 401);

    const tokenHash = await hashSessionToken(token);
    const sesion = await c.env.DB.prepare(
      `SELECT s.usuario_id, s.expires_at, s.created_at, u.nombre, u.email, u.rol, u.debe_cambiar_password,
              (SELECT GROUP_CONCAT(permiso) FROM usuario_permiso WHERE usuario_id = u.id) AS permisos
       FROM sesion s JOIN usuario u ON u.id = s.usuario_id
       WHERE s.id = ? AND u.activo = 1`,
    )
      .bind(tokenHash)
      .first<{
        usuario_id: number;
        expires_at: string;
        created_at: string;
        nombre: string;
        email: string;
        rol: Rol;
        debe_cambiar_password: number;
        permisos: string | null;
      }>();

    if (!sesion) return c.json({ error: "Sesión inválida" }, 401);

    const expiresAtMs = new Date(sesion.expires_at).getTime();
    const limiteMs =
      new Date(sesion.created_at.replace(" ", "T") + "Z").getTime() +
      SESION_MAX_DIAS * 24 * 60 * 60 * 1000;
    if (Math.min(expiresAtMs, limiteMs) < Date.now()) {
      await c.env.DB.prepare("DELETE FROM sesion WHERE id = ?")
        .bind(tokenHash)
        .run();
      return c.json({ error: "Sesión expirada" }, 401);
    }

    // Se renueva con el uso, sin pasar nunca del límite absoluto.
    const renovadaMs = Math.min(Date.now() + sesionSeg() * 1000, limiteMs);
    if (
      expiresAtMs - Date.now() <
        Math.min(RENEW_THRESHOLD_SEC, sesionSeg() / 2) * 1000 &&
      renovadaMs > expiresAtMs
    ) {
      const nuevaExpiracion = new Date(renovadaMs).toISOString();
      c.executionCtx.waitUntil(
        c.env.DB.prepare("UPDATE sesion SET expires_at = ? WHERE id = ?")
          .bind(nuevaExpiracion, tokenHash)
          .run(),
      );
      setCookie(c, COOKIE_NAME, token, {
        ...COOKIE_OPTS,
        maxAge: Math.floor((renovadaMs - Date.now()) / 1000),
      });
    }

    const usuario: UsuarioSesion = {
      id: sesion.usuario_id,
      nombre: sesion.nombre,
      email: sesion.email,
      rol: sesion.rol,
      debeCambiarPassword: sesion.debe_cambiar_password === 1,
      permisos:
        esAdmin(sesion)
          ? [...TODOS_LOS_PERMISOS]
          : (sesion.permisos ?? "").split(",").filter(esPermisoValido),
    };
    c.set("usuario", usuario);

    if (usuario.debeCambiarPassword && !RUTAS_SIN_CAMBIO.includes(c.req.path)) {
      return c.json(
        {
          error: "Debes cambiar tu contraseña para continuar",
          codigo: "cambiar_password",
        },
        403,
      );
    }

    if (permiso === "superadmin") {
      if (!esSuperadmin(usuario)) {
        return c.json(
          { error: "Solo el superadministrador puede hacer esto" },
          403,
        );
      }
    } else if (permiso === "admin") {
      if (!esAdmin(usuario)) {
        return c.json({ error: "Solo el administrador puede hacer esto" }, 403);
      }
    } else if (permiso && !tienePermiso(usuario, permiso)) {
      return c.json({ error: "No tienes permiso para hacer esto" }, 403);
    }
    await next();
  };
}

/** Atajo: administradores (incluye al superadministrador). */
export const requireAdmin = () => requireAuth("admin");

/** Atajo: solo el superadministrador. */
export const requireSuperadmin = () => requireAuth("superadmin");

/** Id (hash en D1) de la sesión de esta petición, o null. */
export async function idSesionActual<E extends { Bindings: Bindings }>(
  c: Context<E>,
): Promise<string | null> {
  const token = getCookie(c, COOKIE_NAME);
  return token ? hashSessionToken(token) : null;
}
