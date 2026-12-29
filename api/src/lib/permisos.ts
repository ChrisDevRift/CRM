// api/src/lib/permisos.ts
// Catálogo de permisos. Superadmin y admin los tienen todos sin necesidad de filas en usuario_permiso.
// Los permisos de gestión de usuarios NO están aquí: solo los administradores pueden gestionarlos.

export const MODULOS = [
  {
    id: "reservas",
    nombre: "Reservas",
    permisos: [
      { id: "reservas.ver", etiqueta: "Ver" },
      { id: "reservas.crear", etiqueta: "Crear" },
      { id: "reservas.editar", etiqueta: "Editar" },
      { id: "reservas.cancelar", etiqueta: "Cancelar" },
      { id: "reservas.confirmar", etiqueta: "Confirmar nuevas" },
    ],
  },
  {
    id: "clientes",
    nombre: "Clientes",
    permisos: [
      { id: "clientes.ver", etiqueta: "Ver" },
      { id: "clientes.editar", etiqueta: "Editar" },
    ],
  },
  {
    id: "cupones",
    nombre: "Cupones",
    permisos: [
      { id: "cupones.ver", etiqueta: "Ver" },
      { id: "cupones.editar", etiqueta: "Crear y editar" },
    ],
  },
  {
    id: "productos",
    nombre: "Productos",
    permisos: [
      { id: "productos.ver", etiqueta: "Ver" },
      { id: "productos.editar", etiqueta: "Crear y editar" },
    ],
  },
  {
    id: "configuracion",
    nombre: "Configuración",
    permisos: [
      { id: "config.ver", etiqueta: "Ver" },
      { id: "config.editar", etiqueta: "Editar" },
    ],
  },
  {
    id: "notificaciones",
    nombre: "Notificaciones",
    permisos: [
      { id: "notificaciones.ver", etiqueta: "Ver" },
      { id: "notificaciones.gestionar", etiqueta: "Reintentar y cancelar" },
    ],
  },
  {
    id: "comentarios",
    nombre: "Comentarios",
    permisos: [
      { id: "comentarios.ver", etiqueta: "Ver" },
      { id: "comentarios.moderar", etiqueta: "Aprobar y rechazar" },
    ],
  },
  {
    id: "panel",
    nombre: "Panel",
    permisos: [{ id: "panel.ingresos", etiqueta: "Ver ingresos" }],
  },
    {
    id: "pagos",
    nombre: "Pagos",
    permisos: [
      { id: "pagos.ver", etiqueta: "Ver Stripe" },
      { id: "pagos.registrar", etiqueta: "Registrar cobros (efectivo, terminal, transferencia)" },
    ],
  },
] as const;

export type Permiso = (typeof MODULOS)[number]["permisos"][number]["id"];

export const TODOS_LOS_PERMISOS: Permiso[] = MODULOS.flatMap((m) =>
  m.permisos.map((p) => p.id),
);

export function esPermisoValido(p: unknown): p is Permiso {
  return typeof p === "string" && (TODOS_LOS_PERMISOS as string[]).includes(p);
}

// Atajos para asignar permisos más rápido. El admin puede ajustar cada usuario después.
export const PLANTILLAS: Record<
  string,
  { nombre: string; permisos: Permiso[] }
> = {
  operador: {
    nombre: "Operador",
    permisos: [
      "reservas.ver",
      "reservas.crear",
      "reservas.editar",
      "reservas.cancelar",
      "clientes.ver",
      "clientes.editar",
      "cupones.ver",
      "productos.ver",
    ],
  },
  atencion: {
    nombre: "Atención al cliente",
    permisos: [
      "reservas.ver",
      "reservas.editar",
      "clientes.ver",
      "clientes.editar",
      "cupones.ver",
      "productos.ver",
    ],
  },
  lectura: {
    nombre: "Solo lectura",
    permisos: ["reservas.ver", "clientes.ver", "cupones.ver", "productos.ver"],
  },
};

/** Nombre de la plantilla que coincide exactamente con estos permisos, o null si son a medida. */
export function plantillaDe(permisos: string[]): string | null {
  const clave = (l: readonly string[]) => [...l].sort().join(",");
  const buscada = clave(permisos);
  return (
    Object.values(PLANTILLAS).find((p) => clave(p.permisos) === buscada)
      ?.nombre ?? null
  );
}
