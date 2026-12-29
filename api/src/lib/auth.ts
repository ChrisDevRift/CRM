//api/src/lib/auth.ts
import type { Context, MiddlewareHandler } from "hono";
import { getCookie, setCookie, deleteCookie } from "hono/cookie";
import type { Bindings } from "../types";
import { generateSessionToken, hashSessionToken } from "./crypto";
import { TODOS_LOS_PERMISOS, esPermisoValido, type Permiso } from "./permisos";
import { cfgNum } from "./config";

const COOKIE_NAME = "crm_session";
const sesionSeg = () => cfgNum("seguridad.sesion_dias") * 24 * 60 * 60; // se edita en Configuración
const RENEW_THRESHOLD_SEC = 24 * 60 * 60; // renueva si queda menos de 1 día

const RUTAS_SIN_CAMBIO = ["/auth/me", "/auth/cambiar-password"];

export type UsuarioSesion = {
  id: number;
  nombre: string;
  email: string;
  rol: "admin" | "agente";
  /** Permisos efectivos. El admin los tiene todos. */
  permisos: Permiso[];
  /** El admin definió su contraseña y debe cambiarla en el primer acceso. */
  debeCambiarPassword: boolean;
};

/** ¿Puede este usuario hacer esto? El admin siempre puede. */
export function tienePermiso(u: UsuarioSesion, permiso: Permiso): boolean {
  return u.rol === "admin" || u.permisos.includes(permiso);
}

type Env = { Bindings: Bindings; Variables: { usuario: UsuarioSesion } };

function cookieOpts<E extends { Bindings: Bindings }>(
  c: Context<E>,
  maxAge: number,
) {
  return {
    httpOnly: true as const,
    secure: true as const,
    sameSite: "Lax" as const,
    // vacío en local/dev = cookie host-only, funciona con localhost
    domain: c.env.COOKIE_DOMAIN || undefined,
    path: "/",
    maxAge,
  };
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

  setCookie(c, COOKIE_NAME, token, cookieOpts(c, sesionSeg()));
}

/** Borra la sesión actual de D1 y limpia la cookie. */
export async function cerrarSesion<E extends { Bindings: Bindings }>(
  c: Context<E>,
) {
  const token = getCookie(c, COOKIE_NAME);
  if (token) {
    const tokenHash = await hashSessionToken(token);
    await c.env.DB.prepare("DELETE FROM sesion WHERE id = ?")
      .bind(tokenHash)
      .run();
  }
  deleteCookie(c, COOKIE_NAME, {
    domain: c.env.COOKIE_DOMAIN || undefined,
    path: "/",
  });
}

/**
 * Exige sesión válida y, si se indica, un permiso. Cuelga el usuario (con sus permisos
 * efectivos) en el contexto (c.get('usuario')) y renueva la sesión si queda poco tiempo.
 *
 *   requireAuth()                 → basta con tener sesión
 *   requireAuth('clientes.ver')   → además exige ese permiso (el admin siempre pasa)
 *
 * Los permisos se leen de la base en cada petición: un cambio o una desactivación
 * surte efecto de inmediato, sin invalidar sesiones.
 */
export function requireAuth(
  permiso?: Permiso | "admin",
): MiddlewareHandler<Env> {
  return async (c, next) => {
    const token = getCookie(c, COOKIE_NAME);
    if (!token) return c.json({ error: "No autenticado" }, 401);

    const tokenHash = await hashSessionToken(token);
    const sesion = await c.env.DB.prepare(
      `SELECT s.usuario_id, s.expires_at, u.nombre, u.email, u.rol, u.debe_cambiar_password,
              (SELECT GROUP_CONCAT(permiso) FROM usuario_permiso WHERE usuario_id = u.id) AS permisos
       FROM sesion s JOIN usuario u ON u.id = s.usuario_id
       WHERE s.id = ? AND u.activo = 1`,
    )
      .bind(tokenHash)
      .first<{
        usuario_id: number;
        expires_at: string;
        nombre: string;
        email: string;
        rol: "admin" | "agente";
        debe_cambiar_password: number;
        permisos: string | null;
      }>();

    if (!sesion) return c.json({ error: "Sesión inválida" }, 401);

    const expiresAtMs = new Date(sesion.expires_at).getTime();
    if (expiresAtMs < Date.now()) {
      await c.env.DB.prepare("DELETE FROM sesion WHERE id = ?")
        .bind(tokenHash)
        .run();
      return c.json({ error: "Sesión expirada" }, 401);
    }

    if (
      expiresAtMs - Date.now() <
      Math.min(RENEW_THRESHOLD_SEC, sesionSeg() / 2) * 1000
    ) {
      const nuevaExpiracion = new Date(
        Date.now() + sesionSeg() * 1000,
      ).toISOString();
      c.executionCtx.waitUntil(
        c.env.DB.prepare("UPDATE sesion SET expires_at = ? WHERE id = ?")
          .bind(nuevaExpiracion, tokenHash)
          .run(),
      );
      setCookie(c, COOKIE_NAME, token, cookieOpts(c, sesionSeg()));
    }

    const usuario: UsuarioSesion = {
      id: sesion.usuario_id,
      nombre: sesion.nombre,
      email: sesion.email,
      rol: sesion.rol,
      debeCambiarPassword: sesion.debe_cambiar_password === 1,
      permisos:
        sesion.rol === "admin"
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

    if (permiso === "admin") {
      if (usuario.rol !== "admin") {
        return c.json({ error: "Solo el administrador puede hacer esto" }, 403);
      }
    } else if (permiso && !tienePermiso(usuario, permiso)) {
      return c.json({ error: "No tienes permiso para hacer esto" }, 403);
    }
    await next();
  };
}

/** Atajo: solo el administrador. */
export const requireAdmin = () => requireAuth("admin");

/** Id (hash en D1) de la sesión de esta petición, o null. */
export async function idSesionActual<E extends { Bindings: Bindings }>(
  c: Context<E>,
): Promise<string | null> {
  const token = getCookie(c, COOKIE_NAME);
  return token ? hashSessionToken(token) : null;
}
