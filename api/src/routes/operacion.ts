// api/src/routes/operacion.ts
// Choferes, unidades y asignación de vehículos a los servicios.
import { Hono } from "hono";
import type { Bindings } from "../types";
import { requireAuth, tienePermiso, type UsuarioSesion } from "../lib/auth";
import { resumenPagos } from "../lib/pagos";
import { normalizarTelefono } from "../lib/telefono";
import { cfgNum } from "../lib/config";
import {
  COLS_EXTRAS,
  textoBebidas,
  textoSillas,
  type ExtrasFila,
} from "../lib/extras";
import { registrarActividad } from "../lib/actividad";
import { sincronizarSolicitudComentario } from "../lib/comentarios";

type Env = { Bindings: Bindings; Variables: { usuario: UsuarioSesion } };

// ── Validadores ──
type V = { ok: true; v: string | number | null } | { ok: false; error: string };
const texto =
  (min: number, max: number, requerido = false) =>
  (v: unknown): V => {
    const s = v === null || v === undefined ? "" : String(v).trim();
    if (!s)
      return requerido
        ? { ok: false, error: "es obligatorio" }
        : { ok: true, v: null };
    if (s.length < min || s.length > max)
      return { ok: false, error: `entre ${min} y ${max} caracteres` };
    return { ok: true, v: s };
  };
const telefono = (v: unknown): V => {
  const s = String(v ?? "").trim();
  if (!s) return { ok: true, v: null };
  const t = normalizarTelefono(s);
  return t
    ? { ok: true, v: t }
    : {
        ok: false,
        error: "usa formato internacional, por ejemplo +52 998 123 4567",
      };
};
const bandera = (v: unknown): V =>
  v === true || v === 1 || v === "1" || v === "true"
    ? { ok: true, v: 1 }
    : v === false || v === 0 || v === "0" || v === "false"
      ? { ok: true, v: 0 }
      : { ok: false, error: "debe ser sí o no" };

// ════════════════════════════════════════════════════════════════════════
//  Catálogos: /operacion/choferes y /operacion/unidades
// ════════════════════════════════════════════════════════════════════════
export const operacionRoutes = new Hono<Env>();

function catalogo(
  tabla: "chofer" | "unidad",
  campos: Record<string, (v: unknown) => V>,
  sqlLista: string,
) {
  const base = `/${tabla === "chofer" ? "choferes" : "unidades"}`;
  const editables: Record<string, (v: unknown) => V> = {
    ...campos,
    activo: bandera,
  };
  const vehiculoOk = async (db: D1Database, id: unknown) =>
    id === null ||
    id === undefined ||
    !!(await db
      .prepare("SELECT 1 AS ok FROM vehiculo WHERE id = ?")
      .bind(id)
      .first());

  operacionRoutes.get(base, requireAuth("reservas.ver"), async (c) => {
    const todos = c.req.query("todos") === "1";
    const { results } = await c.env.DB.prepare(
      `${sqlLista} ${todos ? "" : "WHERE x.activo = 1"} ORDER BY x.activo DESC, x.nombre`,
    ).all();
    return c.json({ items: results });
  });

  operacionRoutes.post(base, requireAuth("reservas.editar"), async (c) => {
    const b = await c.req.json<Record<string, unknown>>().catch(() => null);
    if (!b) return c.json({ error: "JSON inválido" }, 400);
    const cols: string[] = [];
    const vals: (string | number | null)[] = [];
    for (const [col, val] of Object.entries(campos)) {
      const r = val(b[col]);
      if (!r.ok) return c.json({ error: `${col}: ${r.error}` }, 400);
      cols.push(col);
      vals.push(r.v);
    }
    const i = cols.indexOf("vehiculo_id");
    if (i >= 0 && !(await vehiculoOk(c.env.DB, vals[i])))
      return c.json({ error: "vehiculo_id: no existe" }, 400);
    const fila = await c.env.DB.prepare(
      `INSERT INTO ${tabla} (${cols.join(", ")}) VALUES (${cols.map(() => "?").join(", ")}) RETURNING id`,
    )
      .bind(...vals)
      .first<{ id: number }>();
    registrarActividad(c, c.get("usuario").id, "operacion.catalogo", {
      entidad: tabla,
      entidadId: fila?.id,
      detalle: { accion: "creó", tipo: tabla, nombre: vals[0] },
    });
    return c.json({ status: "ok", id: fila?.id }, 201);
  });

  operacionRoutes.patch(
    `${base}/:id`,
    requireAuth("reservas.editar"),
    async (c) => {
      const id = parseInt(c.req.param("id"));
      const b = await c.req.json<Record<string, unknown>>().catch(() => null);
      if (!Number.isFinite(id) || !b)
        return c.json({ error: "datos inválidos" }, 400);
      const sets: string[] = [];
      const vals: (string | number | null)[] = [];
      for (const [col, val] of Object.entries(editables)) {
        if (b[col] === undefined) continue;
        const r = val(b[col]);
        if (!r.ok) return c.json({ error: `${col}: ${r.error}` }, 400);
        sets.push(`${col} = ?`); // los nombres de columna salen solo de los validadores de arriba
        vals.push(r.v);
      }
      if (!sets.length) return c.json({ status: "ok", cambios: 0 });
      const i = sets.indexOf("vehiculo_id = ?");
      if (i >= 0 && !(await vehiculoOk(c.env.DB, vals[i])))
        return c.json({ error: "vehiculo_id: no existe" }, 400);
      const res = await c.env.DB.prepare(
        `UPDATE ${tabla} SET ${sets.join(", ")} WHERE id = ?`,
      )
        .bind(...vals, id)
        .run();
      if (res.meta.changes === 0)
        return c.json({ error: "No encontrado" }, 404);
      registrarActividad(c, c.get("usuario").id, "operacion.catalogo", {
        entidad: tabla,
        entidadId: id,
        detalle: { accion: "editó", tipo: tabla, campos: Object.keys(b) },
      });
      return c.json({ status: "ok", cambios: sets.length });
    },
  );
}

catalogo(
  "chofer",
  { nombre: texto(2, 100, true), telefono },
  `SELECT x.id, x.nombre, x.telefono, x.activo,
          (SELECT COUNT(*) FROM asignacion a WHERE a.chofer_id = x.id) AS servicios
   FROM chofer x`,
);
catalogo(
  "unidad",
  {
    nombre: texto(2, 60, true),
    placas: texto(3, 20),
    vehiculo_id: texto(1, 30),
  },
  `SELECT x.id, x.nombre, x.placas, x.vehiculo_id, v.label AS vehiculo, x.activo,
          (SELECT COUNT(*) FROM asignacion a WHERE a.unidad_id = x.id) AS servicios
   FROM unidad x LEFT JOIN vehiculo v ON v.id = x.vehiculo_id`,
);
// ════════════════════════════════════════════════════════════════════════
//  Hoja de servicios del día y alertas
//  GET /operacion/hoja?fecha=YYYY-MM-DD   ·   GET /operacion/alertas
//  Un servicio es un traslado: la ida y el regreso de un redondo cuentan por separado.
// ════════════════════════════════════════════════════════════════════════


const hoyLocal = () =>
  new Date(Date.now() - 5 * 3600_000).toISOString().slice(0, 10); // Cancún, UTC-5 todo el año
const fechaValida = (s: string) =>
  /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`));

// Cada reserva aporta su ida y, si es redondo, su regreso (con origen y destino invertidos).
const TRAMOS_SQL = `
  SELECT id, 'ida' AS tramo, fecha_servicio AS fecha, hora_servicio AS hora, origen, destino, vuelo
  FROM reserva
  UNION ALL
  SELECT id, 'regreso', fecha_regreso, hora_regreso, destino, origen, vuelo_regreso
  FROM reserva
  WHERE tipo_viaje = 'round_trip' AND fecha_regreso IS NOT NULL AND hora_regreso IS NOT NULL`;

type ServicioFila = ExtrasFila & {
  id: number;
  codigo: string;
  estado: string;
  reserva_padre: string | null;
  tramo_indice: number | null;
  tramos_total: number | null;
  vehiculos: number;
  pasajeros: number;
  notas: string | null;
  monto: number;
  moneda: string;
  metodo_pago: string | null;
  estado_pago: string;
  vehiculo: string | null;
  cliente: string;
  telefono: string | null;
  tramo: "ida" | "regreso";
  fecha: string;
  hora: string;
  origen: string;
  destino: string;
  vuelo: string | null;
};
type AsigFila = {
  id: number;
  reserva_id: number;
  tramo: string;
  estado_servicio: string;
  chofer_id: number | null;
  chofer: string | null;
  chofer_telefono: string | null;
  unidad_id: number | null;
  unidad: string | null;
  placas: string | null;
};

operacionRoutes.get("/hoja", requireAuth("reservas.ver"), async (c) => {
  const fecha = c.req.query("fecha") ?? hoyLocal();
  if (!fechaValida(fecha)) return c.json({ error: "fecha inválida" }, 400);
  const db = c.env.DB;

  const { results: filas } = await db
    .prepare(
      `SELECT r.id, r.codigo, r.estado, r.reserva_padre, r.tramo_indice, r.tramos_total, r.vehiculos,
              r.pasajeros, r.notas_cliente AS notas, r.monto, r.moneda, r.metodo_pago, r.estado_pago,
              v.label AS vehiculo, cl.nombre AS cliente, cl.telefono, ${COLS_EXTRAS},
              t.tramo, t.fecha, t.hora, t.origen, t.destino, t.vuelo
       FROM (${TRAMOS_SQL}) t
       JOIN reserva r ON r.id = t.id
       JOIN cliente cl ON cl.id = r.cliente_id
       LEFT JOIN vehiculo v ON v.id = r.vehiculo_id
       WHERE r.es_venta = 1 AND r.estado IN ('nueva','confirmada','completada') AND t.fecha = ?1
       ORDER BY t.hora, r.codigo
       LIMIT 300`,
    )
    .bind(fecha)
    .all<ServicioFila>();

  const { results: asigs } = await db
    .prepare(
      `SELECT a.id, a.reserva_id, a.tramo, a.estado_servicio, a.chofer_id, ch.nombre AS chofer,
              ch.telefono AS chofer_telefono, a.unidad_id, un.nombre AS unidad, un.placas
       FROM asignacion a
       LEFT JOIN chofer ch ON ch.id = a.chofer_id
       LEFT JOIN unidad un ON un.id = a.unidad_id
       WHERE a.reserva_id IN (SELECT id FROM reserva WHERE fecha_servicio = ?1 OR fecha_regreso = ?1)
       ORDER BY a.id`,
    )
    .bind(fecha)
    .all<AsigFila>();
  const porServicio = new Map<string, AsigFila[]>();
  for (const a of asigs) {
    const k = `${a.reserva_id}:${a.tramo}`;
    (porServicio.get(k) ?? porServicio.set(k, []).get(k)!).push(a);
  }

  const verPagos = tienePermiso(c.get("usuario"), "pagos.ver");
  const grupoVisto = new Set<string>();
  const porCobrar = new Map<string, number>();
  let vehiculosTotal = 0;
  let sinAsignarTotal = 0;

  const servicios = [];
  for (const s of filas) {
    const asignaciones = porServicio.get(`${s.id}:${s.tramo}`) ?? [];
    const conChofer = asignaciones.filter((a) => a.chofer_id !== null).length;
    const sinAsignar = Math.max(0, s.vehiculos - conChofer);
    vehiculosTotal += s.vehiculos;
    if (s.estado !== "completada") sinAsignarTotal += sinAsignar;

    // El saldo es de la reserva completa: en un grupo de varios traslados sale una sola vez.
    let saldo: { monto: number; moneda: string } | null = null;
    const grupo = s.reserva_padre ?? String(s.id);
    if (verPagos && !grupoVisto.has(grupo)) {
      grupoVisto.add(grupo);
      const rs = await resumenPagos(db, s.id);
      if (rs && rs.por_cobrar > 0.005) {
        saldo = { monto: rs.por_cobrar, moneda: rs.moneda };
        porCobrar.set(rs.moneda, (porCobrar.get(rs.moneda) ?? 0) + rs.por_cobrar);
      }
    }
    servicios.push({
      reserva_id: s.id,
      codigo: s.codigo,
      estado: s.estado,
      tramo: s.tramo,
      hora: s.hora,
      cliente: s.cliente,
      telefono: s.telefono,
      origen: s.origen,
      destino: s.destino,
      vuelo: s.vuelo,
      pasajeros: s.pasajeros,
      vehiculo: s.vehiculo,
      vehiculos: s.vehiculos,
      notas: s.notas,
      tarifa: s.tarifa,
      extras: [textoSillas(s), textoBebidas(s)].filter(Boolean).join(" · "),
      reserva_padre: s.reserva_padre,
      tramo_indice: s.tramo_indice,
      tramos_total: s.tramos_total,
      sin_asignar: sinAsignar,
      saldo,
      asignaciones: asignaciones.map((a) => ({
        id: a.id,
        chofer_id: a.chofer_id,
        chofer: a.chofer,
        chofer_telefono: a.chofer_telefono,
        unidad_id: a.unidad_id,
        unidad: a.unidad,
        placas: a.placas,
        estado_servicio: a.estado_servicio,
      })),
    });
  }

  return c.json({
    fecha,
    servicios,
    resumen: {
      servicios: servicios.length,
      vehiculos: vehiculosTotal,
      sin_asignar: sinAsignarTotal,
      por_cobrar: verPagos
        ? [...porCobrar].map(([moneda, monto]) => ({
            moneda,
            monto: Math.round(monto * 100) / 100,
          }))
        : null,
    },
  });
});

operacionRoutes.get("/alertas", requireAuth("reservas.ver"), async (c) => {
  const { results } = await c.env.DB.prepare(
    `SELECT r.id, r.codigo, r.estado, r.vehiculos, cl.nombre AS cliente,
            t.tramo, t.fecha, t.hora, t.origen, t.destino,
            (SELECT COUNT(*) FROM asignacion a
              WHERE a.reserva_id = r.id AND a.tramo = t.tramo AND a.chofer_id IS NOT NULL) AS asignados,
            (SELECT COUNT(*) FROM asignacion a
              WHERE a.reserva_id = r.id AND a.tramo = t.tramo
                AND a.estado_servicio IN ('completado','no_show')) AS cerrados
     FROM (${TRAMOS_SQL}) t
     JOIN reserva r ON r.id = t.id
     JOIN cliente cl ON cl.id = r.cliente_id
     WHERE r.es_venta = 1 AND r.estado IN ('nueva','confirmada')
       AND t.fecha >= date('now','-5 hours','-1 day') AND t.fecha <= date('now','-5 hours','+2 day')
     ORDER BY t.fecha, t.hora
     LIMIT 500`,
  ).all<{
    id: number;
    codigo: string;
    estado: string;
    vehiculos: number;
    cliente: string;
    tramo: string;
    fecha: string;
    hora: string;
    origen: string;
    destino: string;
    asignados: number;
    cerrados: number;
  }>();

  const ahora = Date.now();
  const limite = ahora + cfgNum("operacion.alerta_sin_asignar_horas") * 3600_000;
  const sinAsignar = [];
  const sinCerrar = [];
  for (const s of results) {
    const inicio = Date.parse(`${s.fecha}T${s.hora}:00-05:00`);
    if (!Number.isFinite(inicio)) continue;
    const base = {
      reserva_id: s.id,
      codigo: s.codigo,
      cliente: s.cliente,
      tramo: s.tramo,
      fecha: s.fecha,
      hora: s.hora,
      origen: s.origen,
      destino: s.destino,
    };
    if (s.asignados < s.vehiculos && inicio >= ahora && inicio <= limite)
      sinAsignar.push({ ...base, faltan: s.vehiculos - s.asignados });
    if (
      s.estado === "confirmada" &&
      inicio + cfgNum("operacion.alerta_sin_cerrar_min") * 60_000 <= ahora &&
      s.cerrados < s.vehiculos
    )
      sinCerrar.push({ ...base, faltan: s.vehiculos - s.cerrados });
  }
  return c.json({
    horas: cfgNum("operacion.alerta_sin_asignar_horas"),
    sin_asignar: sinAsignar,
    sin_cerrar: sinCerrar,
  });
});
// ════════════════════════════════════════════════════════════════════════
//  Asignaciones por reserva: se monta en /reservas
// ════════════════════════════════════════════════════════════════════════
export const asignacionesRoutes = new Hono<Env>();

type ReservaOp = {
  id: number;
  codigo: string;
  es_venta: number;
  estado: string;
  tipo_viaje: string;
  vehiculo_id: string;
  vehiculos: number;
  fecha_servicio: string;
  hora_servicio: string;
  fecha_regreso: string | null;
  hora_regreso: string | null;
  duracion_min: number | null;
};
const reservaOp = (db: D1Database, id: number) =>
  db
    .prepare(
      `SELECT id, codigo, es_venta, estado, tipo_viaje, vehiculo_id, vehiculos, fecha_servicio,
              hora_servicio, fecha_regreso, hora_regreso, duracion_min
       FROM reserva WHERE id = ?`,
    )
    .bind(id)
    .first<ReservaOp>();

const tramosDe = (r: ReservaOp): ("ida" | "regreso")[] =>
  r.tipo_viaje === "round_trip" && r.fecha_regreso && r.hora_regreso
    ? ["ida", "regreso"]
    : ["ida"];
const editable = (r: ReservaOp) =>
  r.es_venta === 1 && ["nueva", "confirmada"].includes(r.estado);
const nombreTramo = (t: string) => (t === "regreso" ? "Regreso" : "Ida");

// Revisa chofer, unidad y empalmes. "error" bloquea; "avisos" se confirman.
async function revisar(
  db: D1Database,
  r: ReservaOp,
  p: {
    tramo: string;
    choferId: number;
    unidadId: number | null;
    excluirId: number;
  },
): Promise<{
  error?: string;
  avisos: string[];
  chofer?: string;
  unidad?: string | null;
}> {
  const avisos: string[] = [];
  const ch = await db
    .prepare("SELECT nombre, activo FROM chofer WHERE id = ?")
    .bind(p.choferId)
    .first<{ nombre: string; activo: number }>();
  if (!ch) return { error: "chofer: no existe", avisos };
  if (!ch.activo) return { error: "Ese chofer está inactivo", avisos };

  let un: {
    nombre: string;
    activo: number;
    vehiculo_id: string | null;
  } | null = null;
  if (p.unidadId !== null) {
    un = await db
      .prepare("SELECT nombre, activo, vehiculo_id FROM unidad WHERE id = ?")
      .bind(p.unidadId)
      .first();
    if (!un) return { error: "unidad: no existe", avisos };
    if (!un.activo) return { error: "Esa unidad está inactiva", avisos };
    if (un.vehiculo_id && r.vehiculo_id && un.vehiculo_id !== r.vehiculo_id)
      avisos.push(
        `La unidad «${un.nombre}» es de otra categoría (${un.vehiculo_id}) que la reservada (${r.vehiculo_id}).`,
      );
  }

  // Un mismo chofer o unidad no puede llevar dos vehículos del mismo tramo.
  const dup = await db
    .prepare(
      `SELECT 1 AS ok FROM asignacion
       WHERE reserva_id = ?1 AND tramo = ?2 AND id != ?3 AND (chofer_id = ?4 OR unidad_id = ?5)`,
    )
    .bind(r.id, p.tramo, p.excluirId, p.choferId, p.unidadId)
    .first();
  if (dup)
    return {
      error: "Ese chofer o esa unidad ya está en otro vehículo de este tramo",
      avisos,
    };

  // Empalmes con otros servicios (mismo día).
  const fecha = p.tramo === "regreso" ? r.fecha_regreso : r.fecha_servicio;
  const hora = p.tramo === "regreso" ? r.hora_regreso : r.hora_servicio;
  const inicio = Date.parse(`${fecha}T${hora}:00-05:00`);
  const porDefecto = cfgNum("comentarios.duracion_defecto_min");
  const dur = (r.duracion_min ?? porDefecto) * 60_000;
  if (Number.isFinite(inicio)) {
    const { results } = await db
      .prepare(
        `SELECT * FROM (
           SELECT a.chofer_id, a.unidad_id, a.tramo, x.codigo, x.duracion_min,
                  CASE a.tramo WHEN 'regreso' THEN x.fecha_regreso ELSE x.fecha_servicio END AS fecha,
                  CASE a.tramo WHEN 'regreso' THEN x.hora_regreso ELSE x.hora_servicio END AS hora
           FROM asignacion a JOIN reserva x ON x.id = a.reserva_id
           WHERE (a.chofer_id = ?1 OR a.unidad_id = ?2) AND a.id != ?3 AND a.reserva_id != ?4
             AND x.estado IN ('nueva','confirmada')
         ) WHERE fecha = ?5`,
      )
      .bind(p.choferId, p.unidadId, p.excluirId, r.id, fecha)
      .all<{
        chofer_id: number | null;
        unidad_id: number | null;
        tramo: string;
        codigo: string;
        duracion_min: number | null;
        hora: string;
      }>();
    for (const o of results) {
      const ini2 = Date.parse(`${fecha}T${o.hora}:00-05:00`);
      const dur2 = (o.duracion_min ?? porDefecto) * 60_000;
      if (!(inicio < ini2 + dur2 && ini2 < inicio + dur)) continue;
      const donde = `${o.codigo} (${nombreTramo(o.tramo).toLowerCase()}) a las ${o.hora}`;
      if (o.chofer_id === p.choferId)
        avisos.push(`El chofer ya tiene ${donde}.`);
      if (p.unidadId !== null && o.unidad_id === p.unidadId)
        avisos.push(`La unidad ya está en ${donde}.`);
    }
  }
  return { avisos, chofer: ch.nombre, unidad: un ? un.nombre : null };
}

const etiqueta = (chofer: string | null, unidad: string | null) =>
  chofer ? `${chofer} · ${unidad ?? "sin unidad"}` : "—";

async function posicion(
  db: D1Database,
  reservaId: number,
  tramo: string,
  asigId: number,
) {
  const f = await db
    .prepare(
      "SELECT COUNT(*) AS n FROM asignacion WHERE reserva_id = ? AND tramo = ? AND id <= ?",
    )
    .bind(reservaId, tramo, asigId)
    .first<{ n: number }>();
  return f?.n ?? 1;
}
const eventoAsig = (
  db: D1Database,
  reservaId: number,
  usuarioId: number,
  tramo: string,
  n: number,
  antes: string,
  despues: string,
) =>
  db
    .prepare(
      "INSERT INTO reserva_evento (reserva_id, usuario_id, tipo, detalle) VALUES (?, ?, 'editada', ?)",
    )
    .bind(
      reservaId,
      usuarioId,
      JSON.stringify({
        [`${nombreTramo(tramo)} · vehículo ${n}`]: { antes, despues },
      }),
    );

// GET /reservas/:id/asignaciones
asignacionesRoutes.get(
  "/:id/asignaciones",
  requireAuth("reservas.ver"),
  async (c) => {
    const id = parseInt(c.req.param("id"));
    if (!Number.isFinite(id)) return c.json({ error: "id inválido" }, 400);
    const r = await reservaOp(c.env.DB, id);
    if (!r) return c.json({ error: "No encontrada" }, 404);
    const { results } = await c.env.DB.prepare(
      `SELECT a.id, a.tramo, a.estado_servicio, a.estado_at, a.chofer_id, ch.nombre AS chofer, a.unidad_id, un.nombre AS unidad, un.placas
     FROM asignacion a
     LEFT JOIN chofer ch ON ch.id = a.chofer_id
     LEFT JOIN unidad un ON un.id = a.unidad_id
     WHERE a.reserva_id = ? ORDER BY a.tramo, a.id`,
    )
      .bind(id)
      .all();
    return c.json({
      vehiculos: r.vehiculos,
      editable: editable(r),
      tramos: tramosDe(r).map((t) => ({
        tramo: t,
        fecha: t === "ida" ? r.fecha_servicio : r.fecha_regreso,
        hora: t === "ida" ? r.hora_servicio : r.hora_regreso,
      })),
      asignaciones: results,
    });
  },
);

// POST /reservas/:id/asignaciones  { tramo, chofer_id, unidad_id?, forzar? }
asignacionesRoutes.post(
  "/:id/asignaciones",
  requireAuth("reservas.editar"),
  async (c) => {
    const id = parseInt(c.req.param("id"));
    const b = await c.req.json<Record<string, unknown>>().catch(() => null);
    if (!Number.isFinite(id) || !b)
      return c.json({ error: "datos inválidos" }, 400);
    const r = await reservaOp(c.env.DB, id);
    if (!r) return c.json({ error: "No encontrada" }, 404);
    if (!editable(r))
      return c.json(
        {
          error:
            "Solo se asigna en reservas vendidas en estado Nueva o Confirmada",
        },
        400,
      );

    const tramo = String(b.tramo ?? "ida");
    if (!(tramosDe(r) as string[]).includes(tramo))
      return c.json({ error: "tramo: esta reserva no tiene ese tramo" }, 400);
    const choferId = parseInt(String(b.chofer_id ?? ""));
    if (!Number.isFinite(choferId))
      return c.json({ error: "chofer_id: elige un chofer" }, 400);
    const unidadId =
      b.unidad_id === null || b.unidad_id === undefined || b.unidad_id === ""
        ? null
        : parseInt(String(b.unidad_id));
    if (unidadId !== null && !Number.isFinite(unidadId))
      return c.json({ error: "unidad_id: inválido" }, 400);

    const n =
      (
        await c.env.DB.prepare(
          "SELECT COUNT(*) AS n FROM asignacion WHERE reserva_id = ? AND tramo = ?",
        )
          .bind(id, tramo)
          .first<{ n: number }>()
      )?.n ?? 0;
    if (n >= r.vehiculos)
      return c.json(
        {
          error: `Ya están asignados los ${r.vehiculos} vehículos de este tramo. Si faltan más, sube «Vehículos requeridos».`,
        },
        400,
      );

    const rev = await revisar(c.env.DB, r, {
      tramo,
      choferId,
      unidadId,
      excluirId: 0,
    });
    if (rev.error) return c.json({ error: rev.error }, 400);
    if (rev.avisos.length && b.forzar !== true)
      return c.json(
        { error: "Hay avisos que confirmar", avisos: rev.avisos },
        409,
      );

    const u = c.get("usuario");
    const res = await c.env.DB.batch([
      c.env.DB.prepare(
        "INSERT INTO asignacion (reserva_id, tramo, chofer_id, unidad_id) VALUES (?, ?, ?, ?)",
      ).bind(id, tramo, choferId, unidadId),
      eventoAsig(
        c.env.DB,
        id,
        u.id,
        tramo,
        n + 1,
        "—",
        etiqueta(rev.chofer ?? null, rev.unidad ?? null),
      ),
    ]);
    registrarActividad(c, u.id, "reserva.asignar", {
      entidad: "reserva",
      entidadId: id,
      detalle: {
        codigo: r.codigo,
        tramo,
        chofer: rev.chofer,
        unidad: rev.unidad,
      },
    });
    return c.json({ status: "ok", id: res[0].meta.last_row_id }, 201);
  },
);

type Fila = {
  id: number;
  tramo: string;
  chofer_id: number | null;
  unidad_id: number | null;
  estado_servicio: string;
};
const cargarFila = (db: D1Database, reservaId: number, asigId: number) =>
  db
    .prepare(
      "SELECT id, tramo, chofer_id, unidad_id, estado_servicio FROM asignacion WHERE id = ? AND reserva_id = ?",
    )
    .bind(asigId, reservaId)
    .first<Fila>();
const nombres = async (
  db: D1Database,
  chofer: number | null,
  unidad: number | null,
) => {
  const ch = chofer
    ? await db
        .prepare("SELECT nombre FROM chofer WHERE id = ?")
        .bind(chofer)
        .first<{ nombre: string }>()
    : null;
  const un = unidad
    ? await db
        .prepare("SELECT nombre FROM unidad WHERE id = ?")
        .bind(unidad)
        .first<{ nombre: string }>()
    : null;
  return etiqueta(ch?.nombre ?? null, un?.nombre ?? null);
};

// PATCH /reservas/:id/asignaciones/:aid  { chofer_id?, unidad_id?, forzar? }
asignacionesRoutes.patch(
  "/:id/asignaciones/:aid",
  requireAuth("reservas.editar"),
  async (c) => {
    const id = parseInt(c.req.param("id"));
    const aid = parseInt(c.req.param("aid"));
    const b = await c.req.json<Record<string, unknown>>().catch(() => null);
    if (!Number.isFinite(id) || !Number.isFinite(aid) || !b)
      return c.json({ error: "datos inválidos" }, 400);
    const r = await reservaOp(c.env.DB, id);
    const a = r ? await cargarFila(c.env.DB, id, aid) : null;
    if (!r || !a) return c.json({ error: "No encontrada" }, 404);
    if (!editable(r))
      return c.json(
        { error: "Esta reserva ya no admite cambios de asignación" },
        400,
      );
    if (a.estado_servicio !== "pendiente")
      return c.json(
        {
          error:
            "El servicio de este vehículo ya inició: regrésalo a «Sin iniciar» para cambiar la asignación",
        },
        400,
      );

    const choferId =
      b.chofer_id === undefined ? a.chofer_id : parseInt(String(b.chofer_id));
    if (choferId === null || !Number.isFinite(choferId))
      return c.json({ error: "chofer_id: elige un chofer" }, 400);
    const unidadId =
      b.unidad_id === undefined
        ? a.unidad_id
        : b.unidad_id === null || b.unidad_id === ""
          ? null
          : parseInt(String(b.unidad_id));
    if (unidadId !== null && !Number.isFinite(unidadId))
      return c.json({ error: "unidad_id: inválido" }, 400);
    if (choferId === a.chofer_id && unidadId === a.unidad_id)
      return c.json({ status: "ok", cambios: 0 });

    const rev = await revisar(c.env.DB, r, {
      tramo: a.tramo,
      choferId,
      unidadId,
      excluirId: aid,
    });
    if (rev.error) return c.json({ error: rev.error }, 400);
    if (rev.avisos.length && b.forzar !== true)
      return c.json(
        { error: "Hay avisos que confirmar", avisos: rev.avisos },
        409,
      );

    const u = c.get("usuario");
    const antes = await nombres(c.env.DB, a.chofer_id, a.unidad_id);
    const n = await posicion(c.env.DB, id, a.tramo, aid);
    await c.env.DB.batch([
      c.env.DB.prepare(
        "UPDATE asignacion SET chofer_id = ?, unidad_id = ?, updated_at = datetime('now') WHERE id = ?",
      ).bind(choferId, unidadId, aid),
      eventoAsig(
        c.env.DB,
        id,
        u.id,
        a.tramo,
        n,
        antes,
        etiqueta(rev.chofer ?? null, rev.unidad ?? null),
      ),
    ]);
    registrarActividad(c, u.id, "reserva.asignar", {
      entidad: "reserva",
      entidadId: id,
      detalle: {
        codigo: r.codigo,
        tramo: a.tramo,
        chofer: rev.chofer,
        unidad: rev.unidad,
      },
    });
    return c.json({ status: "ok", cambios: 1 });
  },
);

// DELETE /reservas/:id/asignaciones/:aid
asignacionesRoutes.delete(
  "/:id/asignaciones/:aid",
  requireAuth("reservas.editar"),
  async (c) => {
    const id = parseInt(c.req.param("id"));
    const aid = parseInt(c.req.param("aid"));
    if (!Number.isFinite(id) || !Number.isFinite(aid))
      return c.json({ error: "datos inválidos" }, 400);
    const r = await reservaOp(c.env.DB, id);
    const a = r ? await cargarFila(c.env.DB, id, aid) : null;
    if (!r || !a) return c.json({ error: "No encontrada" }, 404);
    if (!editable(r))
      return c.json(
        { error: "Esta reserva ya no admite cambios de asignación" },
        400,
      );
    if (a.estado_servicio !== "pendiente")
      return c.json(
        {
          error:
            "El servicio de este vehículo ya inició: regrésalo a «Sin iniciar» para cambiar la asignación",
        },
        400,
      );

    const u = c.get("usuario");
    const antes = await nombres(c.env.DB, a.chofer_id, a.unidad_id);
    const n = await posicion(c.env.DB, id, a.tramo, aid);
    await c.env.DB.batch([
      c.env.DB.prepare("DELETE FROM asignacion WHERE id = ?").bind(aid),
      eventoAsig(c.env.DB, id, u.id, a.tramo, n, antes, "—"),
    ]);
    registrarActividad(c, u.id, "reserva.asignar", {
      entidad: "reserva",
      entidadId: id,
      detalle: { codigo: r.codigo, tramo: a.tramo, quitó: antes },
    });
    return c.json({ status: "ok" });
  },
);
// ── Estado del servicio por vehículo ─────────────────────────────────────
const ETIQ_SERVICIO: Record<string, string> = {
  pendiente: "Sin iniciar",
  en_camino: "En camino",
  en_sitio: "En el punto",
  a_bordo: "Cliente a bordo",
  completado: "Completado",
  no_show: "No se presentó",
};
const PERMITIDOS: Record<string, string[]> = {
  pendiente: ["en_camino"],
  en_camino: ["en_sitio", "pendiente"],
  en_sitio: ["a_bordo", "no_show", "en_camino"],
  a_bordo: ["completado", "en_sitio"],
  completado: ["a_bordo"],
  no_show: ["en_sitio"],
};

// PATCH /reservas/:id/asignaciones/:aid/estado  { estado }
asignacionesRoutes.patch("/:id/asignaciones/:aid/estado", requireAuth("reservas.editar"), async (c) => {
  const id = parseInt(c.req.param("id"));
  const aid = parseInt(c.req.param("aid"));
  const b = await c.req.json<Record<string, unknown>>().catch(() => null);
  if (!Number.isFinite(id) || !Number.isFinite(aid) || !b) return c.json({ error: "datos inválidos" }, 400);
  const r = await reservaOp(c.env.DB, id);
  const a = r ? await cargarFila(c.env.DB, id, aid) : null;
  if (!r || !a) return c.json({ error: "No encontrada" }, 404);

  if (r.estado === "completada")
    return c.json({ error: "La reserva ya está completada. Un administrador puede reabrirla." }, 400);
  if (r.es_venta !== 1 || r.estado !== "confirmada")
    return c.json({ error: "El servicio solo avanza en reservas confirmadas" }, 400);

  const nuevo = String(b.estado ?? "");
  if (!(PERMITIDOS[a.estado_servicio] ?? []).includes(nuevo))
    return c.json({ error: `No se puede pasar de «${ETIQ_SERVICIO[a.estado_servicio]}» a «${ETIQ_SERVICIO[nuevo] ?? nuevo}»` }, 400);
  if ((nuevo === "en_camino" || nuevo === "completado") && (!a.chofer_id || !a.unidad_id))
    return c.json({ error: `Antes de «${ETIQ_SERVICIO[nuevo]}» asigna chofer y unidad a este vehículo.` }, 400);

  const u = c.get("usuario");
  const n = await posicion(c.env.DB, id, a.tramo, aid);
  await c.env.DB.batch([
    c.env.DB.prepare(
      "UPDATE asignacion SET estado_servicio = ?, estado_at = datetime('now'), updated_at = datetime('now') WHERE id = ?",
    ).bind(nuevo, aid),
    c.env.DB.prepare(
      "INSERT INTO reserva_evento (reserva_id, usuario_id, tipo, detalle) VALUES (?, ?, 'editada', ?)",
    ).bind(
      id,
      u.id,
      JSON.stringify({
        [`${nombreTramo(a.tramo)} · vehículo ${n} (servicio)`]: {
          antes: ETIQ_SERVICIO[a.estado_servicio],
          despues: ETIQ_SERVICIO[nuevo],
        },
      }),
    ),
  ]);
  registrarActividad(c, u.id, "reserva.servicio", {
    entidad: "reserva",
    entidadId: id,
    detalle: { codigo: r.codigo, tramo: a.tramo, estado: nuevo },
  });

  // ¿Terminaron todos los vehículos de todos los tramos? Entonces la reserva se completa sola.
  const f = await c.env.DB.prepare(
    `SELECT COUNT(*) AS n,
            COALESCE(SUM(estado_servicio IN ('completado','no_show')), 0) AS cerradas,
            COALESCE(SUM(estado_servicio = 'no_show'), 0) AS no_show
     FROM asignacion WHERE reserva_id = ?`,
  )
    .bind(id)
    .first<{ n: number; cerradas: number; no_show: number }>();
  const esperadas = r.vehiculos * tramosDe(r).length;
  let completada = false;
  if (f && f.n >= esperadas && f.cerradas === f.n) {
    const cambios: Record<string, { antes: unknown; despues: unknown }> = {
      estado: { antes: "confirmada", despues: "completada" },
    };
    if (f.no_show > 0)
      cambios.no_show = {
        antes: null,
        despues: `${f.no_show} de ${f.n} vehículos no se presentaron: no corresponde reembolso`,
      };
    await c.env.DB.batch([
      c.env.DB.prepare(
        "UPDATE reserva SET estado = 'completada', updated_at = datetime('now') WHERE id = ? AND estado = 'confirmada'",
      ).bind(id),
      c.env.DB.prepare(
        "INSERT INTO reserva_evento (reserva_id, usuario_id, tipo, detalle) VALUES (?, ?, 'estado', ?)",
      ).bind(id, u.id, JSON.stringify(cambios)),
    ]);
    await sincronizarSolicitudComentario(c.env.DB, id).catch((e) => console.error("comentarios:", e));
    completada = true;
  }
  return c.json({ status: "ok", estado: nuevo, reserva_completada: completada });
});