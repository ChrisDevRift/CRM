// panel/src/lib/roles.ts
// Solo decide qué se muestra; quien valida los permisos es la API.
type ConRol = { rol: string } | null | undefined;

/** Administrador o superadministrador. */
export const esAdmin = (u: ConRol): boolean =>
  u?.rol === "admin" || u?.rol === "superadmin";

export const ETIQUETA_ROL: Record<string, string> = {
  superadmin: "Superadministrador",
  admin: "Administrador",
  agente: "Agente",
};
