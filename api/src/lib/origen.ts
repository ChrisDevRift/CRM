// api/src/lib/origen.ts
// Orígenes del panel que pueden usar la API con cookie de sesión (variable CORS_ORIGIN).
import type { Context, MiddlewareHandler } from "hono";
import type { Bindings } from "../types";

export function origenPermitido(env: Bindings, origen: string | undefined) {
  if (!origen) return false;
  return (env.CORS_ORIGIN || "")
    .split(",")
    .map((s) => s.trim())
    .includes(origen);
}

/** Dirección del panel: el primer origen de CORS_ORIGIN. */
export const origenPanel = (env: Bindings) =>
  (env.CORS_ORIGIN || "").split(",")[0].trim();

const SOLO_LECTURA = ["GET", "HEAD", "OPTIONS"];

/** 403 si la petición modifica datos y no viene del panel; null si puede seguir. */
export function rechazoPorOrigen<E extends { Bindings: Bindings }>(
  c: Context<E>,
): Response | null {
  if (SOLO_LECTURA.includes(c.req.method)) return null;
  if (origenPermitido(c.env, c.req.header("origin"))) return null;
  return c.json({ error: "Origen no permitido" }, 403);
}

/** Para las rutas que usan la cookie sin pasar por requireAuth (entrar y salir). */
export const exigirOrigen =
  (): MiddlewareHandler<{ Bindings: Bindings }> => async (c, next) => {
    const rechazo = rechazoPorOrigen(c);
    if (rechazo) return rechazo;
    await next();
  };
