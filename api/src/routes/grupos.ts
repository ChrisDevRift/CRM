// api/src/routes/grupos.ts
// Lectura de una reserva como grupo: sus traslados, el dinero del conjunto y los pagos.
import { Hono } from "hono";
import type { Bindings } from "../types";
import { requireAuth, type UsuarioSesion } from "../lib/auth";
import { resumir, saldoGrupo, saldosDeGrupos, saldosReserva } from "../lib/pagos";
import { devolucionAlCancelar, dineroGrupo } from "../lib/reembolsos";
import { politicaReembolso } from "../lib/politica-reembolso";

export const gruposRoutes = new Hono<{
  Bindings: Bindings;
  Variables: { usuario: UsuarioSesion };
}>();

const COTIZACION = ["cotizacion_pendiente", "cotizacion_respondida"];

/** Estado del conjunto, calculado a partir del de cada traslado. */
function estadoGrupo(estados: string[]): string {
  const vivos = estados.filter((e) => e !== "cancelada");
  if (!vivos.length) return "cancelada";
  const cot = vivos.find((e) => COTIZACION.includes(e));
  if (cot) return cot;
  if (vivos.includes("nueva")) return "nueva";
  if (vivos.every((e) => e === "completada")) return "completada";
  return "confirmada";
}

async function armarGrupo(db: D1Database, grupoId: number) {
  const g = await db
    .prepare(
      `SELECT g.id, g.codigo, g.moneda, g.fuente, g.created_at,
              c.id AS cliente_id, c.nombre AS cliente_nombre,
              c.email AS cliente_email, c.telefono AS cliente_telefono
       FROM reserva_grupo g JOIN cliente c ON c.id = g.cliente_id WHERE g.id = ?`,
    )
    .bind(grupoId)
    .first<Record<string, any>>();
  if (!g) return null;

  const { results: tramos } = await db
    .prepare(
      `SELECT r.id, r.codigo, r.tramo_indice, r.estado, r.estado_pago, r.es_venta,
              r.origen, r.destino, r.fecha_servicio, r.hora_servicio, r.fecha_regreso, r.hora_regreso,
              r.vuelo, r.pasajeros, r.vehiculos, r.vehiculo_id, v.label AS vehiculo,
              r.paradas_ida, r.paradas_regreso, r.monto, r.moneda, r.monto_reembolsado,
              r.cupon_codigo, r.metodo_pago, r.motivo_cancelacion,
              (SELECT COUNT(*) FROM asignacion a WHERE a.reserva_id = r.id AND a.chofer_id IS NOT NULL) AS asignadas
       FROM reserva r LEFT JOIN vehiculo v ON v.id = r.vehiculo_id
       WHERE r.grupo_id = ? ORDER BY COALESCE(r.tramo_indice, 0), r.id`,
    )
    .bind(grupoId)
    .all<Record<string, any>>();
  if (!tramos.length) return null;

  const { results: pagos } = await db
    .prepare(
      `SELECT p.id, p.reserva_id, r.codigo, p.tipo, p.metodo, p.proveedor, p.origen, p.estado,
              p.monto, p.moneda, p.monto_recibido, p.moneda_recibida, p.referencia, p.enlace, p.nota, p.created_at
       FROM pago p JOIN reserva r ON r.id = p.reserva_id
       WHERE p.grupo_id = ? ORDER BY p.id`,
    )
    .bind(grupoId)
    .all();

  const saldos = await saldosReserva(db, tramos[0].id as number);
  const dinero = await dineroGrupo(db, tramos[0].id as number);
  const porTramo = (dinero?.tramos ?? []).map((t) => {
    const pol = politicaReembolso(t.fecha_servicio, t.hora_servicio);
    return {
      ...t,
      sugerido: devolucionAlCancelar(t, pol.aplica ? pol.pct : 0),
      politica_aplica: pol.aplica,
    };
  });
  return {
    grupo: {
      id: g.id,
      codigo: g.codigo,
      moneda: g.moneda,
      fuente: g.fuente,
      created_at: g.created_at,
      estado: estadoGrupo(tramos.map((t) => String(t.estado))),
      cliente: {
        id: g.cliente_id,
        nombre: g.cliente_nombre,
        email: g.cliente_email,
        telefono: g.cliente_telefono,
      },
    },
    tramos,
    resumen: saldos && resumir(saldos),
    pago: saldos && saldoGrupo(saldos.tramos), // situación de pago del conjunto
    dinero: dinero && { ...dinero, tramos: porTramo },
    pagos,
  };
}
// GET /grupos — una fila por reserva (grupo), con los totales de todos sus traslados
gruposRoutes.get("/", requireAuth("reservas.ver"), async (c) => {
  const { estado, desde, hasta, q } = c.req.query();
  const limit = Math.min(parseInt(c.req.query("limit") ?? "50") || 50, 200);
  const offset = Math.max(parseInt(c.req.query("offset") ?? "0") || 0, 0);

  // Los filtros eligen QUÉ reservas salen; los totales siempre cuentan todos sus traslados.
  const cond: string[] = [];
  const params: unknown[] = [];
  if (estado) { cond.push("r2.estado = ?"); params.push(estado); }
  if (desde) { cond.push("r2.fecha_servicio >= ?"); params.push(desde); }
  if (hasta) { cond.push("r2.fecha_servicio <= ?"); params.push(hasta); }
  if (q) {
    cond.push("(r2.codigo LIKE ? OR c2.nombre LIKE ? OR c2.email LIKE ?)");
    const like = `%${q}%`;
    params.push(like, like, like);
  }
  const filtro = cond.length
    ? `WHERE g.id IN (SELECT r2.grupo_id FROM reserva r2 JOIN cliente c2 ON c2.id = r2.cliente_id WHERE ${cond.join(" AND ")})`
    : "";

  const { results } = await c.env.DB.prepare(
    `SELECT g.id, g.codigo, g.moneda, c.nombre AS cliente_nombre, c.email AS cliente_email,
            COUNT(r.id) AS traslados,
            SUM(CASE WHEN r.estado <> 'cancelada' THEN 1 ELSE 0 END) AS vivos,
            GROUP_CONCAT(r.estado) AS estados,
            MIN(r.fecha_servicio) AS fecha_inicio,
            MAX(COALESCE(r.fecha_regreso, r.fecha_servicio)) AS fecha_fin,
            SUM(CASE WHEN r.estado <> 'cancelada' THEN r.monto ELSE 0 END) AS monto,
            SUM(r.monto) AS monto_todos,
            SUM(CASE WHEN r.estado <> 'cancelada' AND r.estado_pago = 'pagado' THEN 1 ELSE 0 END) AS pagados,
            MAX(r.es_venta) AS es_venta,
            SUM(CASE WHEN r.es_venta = 1 AND r.estado IN ('nueva','confirmada')
                     THEN MAX(0, COALESCE(r.vehiculos, 1) * (CASE WHEN r.tipo_viaje = 'round_trip' AND r.fecha_regreso IS NOT NULL THEN 2 ELSE 1 END)
                                 - (SELECT COUNT(*) FROM asignacion a WHERE a.reserva_id = r.id AND a.chofer_id IS NOT NULL))
                     ELSE 0 END) AS faltan,
            (SELECT x.id FROM reserva x WHERE x.grupo_id = g.id ORDER BY COALESCE(x.tramo_indice, 0), x.id LIMIT 1) AS primero_id,
            (SELECT x.hora_servicio FROM reserva x WHERE x.grupo_id = g.id ORDER BY COALESCE(x.tramo_indice, 0), x.id LIMIT 1) AS primera_hora,
            (SELECT x.tipo_viaje FROM reserva x WHERE x.grupo_id = g.id ORDER BY COALESCE(x.tramo_indice, 0), x.id LIMIT 1) AS tipo_viaje
     FROM reserva_grupo g
     JOIN reserva r ON r.grupo_id = g.id
     JOIN cliente c ON c.id = g.cliente_id
     ${filtro}
     GROUP BY g.id
     ORDER BY fecha_inicio DESC, g.id DESC
     LIMIT ? OFFSET ?`,
  )
    .bind(...params, limit, offset)
    .all<Record<string, any>>();

  // Situación de pago del conjunto: pagado, parcial, por_cobrar o a_favor (ver SaldoGrupo en lib/pagos.ts).
  const saldos = await saldosDeGrupos(
    c.env.DB,
    results.map((g) => Number(g.id)),
  );
  return c.json({
    grupos: results.map((g) => ({
      ...g,
      pago: saldos.get(Number(g.id)) ?? null,
      estado: estadoGrupo(String(g.estados).split(",")),
    })),
  });
});
// GET /grupos/de-reserva/:id — el grupo al que pertenece un traslado (lo que usa el detalle del panel)
gruposRoutes.get("/de-reserva/:id", requireAuth("reservas.ver"), async (c) => {
  const id = parseInt(c.req.param("id"));
  if (!Number.isFinite(id)) return c.json({ error: "id inválido" }, 400);
  const f = await c.env.DB.prepare("SELECT grupo_id FROM reserva WHERE id = ?")
    .bind(id)
    .first<{ grupo_id: number | null }>();
  if (!f?.grupo_id) return c.json({ error: "No encontrada" }, 404);
  const data = await armarGrupo(c.env.DB, f.grupo_id);
  return data ? c.json(data) : c.json({ error: "No encontrada" }, 404);
});

// GET /grupos/:id
gruposRoutes.get("/:id", requireAuth("reservas.ver"), async (c) => {
  const id = parseInt(c.req.param("id"));
  if (!Number.isFinite(id)) return c.json({ error: "id inválido" }, 400);
  const data = await armarGrupo(c.env.DB, id);
  return data ? c.json(data) : c.json({ error: "No encontrada" }, 404);
});
