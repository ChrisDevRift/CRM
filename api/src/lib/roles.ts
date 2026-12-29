// api/src/lib/roles.ts
// superadmin (uno solo) > admin > agente. Superadmin y admin tienen todos los permisos operativos;
// lo que puede cada agente (operador, atención, solo lectura…) lo deciden sus permisos.
import { cfgNum } from "./config";

export const ROLES = ["superadmin", "admin", "agente"] as const;
export type Rol = (typeof ROLES)[number];

type ConRol = { rol: string } | null | undefined;

/** Administrador o superadministrador. */
export const esAdmin = (u: ConRol): boolean =>
  u?.rol === "admin" || u?.rol === "superadmin";

export const esSuperadmin = (u: ConRol): boolean => u?.rol === "superadmin";

/** Subconsulta: cuántos administradores hay. Cuenta también los desactivados, porque se pueden reactivar. */
export const SQL_TOTAL_ADMINS =
  "(SELECT COUNT(*) FROM usuario WHERE rol IN ('superadmin', 'admin'))";

export const maxAdmins = () => cfgNum("seguridad.max_admins");

export async function contarAdmins(db: D1Database): Promise<number> {
  const f = await db
    .prepare(`SELECT ${SQL_TOTAL_ADMINS} AS n`)
    .first<{ n: number }>();
  return f?.n ?? 0;
}
