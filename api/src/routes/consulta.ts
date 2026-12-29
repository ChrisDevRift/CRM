// api/src/routes/consulta.ts
import { Hono } from "hono";
import type { Bindings } from "../types";
import { requireServiceToken } from "../lib/service-auth";

export const consultaRoutes = new Hono<{ Bindings: Bindings }>();

const ESTADO_TEXTO: Record<string, string> = {
  cotizacion_pendiente: "Cotización recibida, pendiente de responder",
  cotizacion_respondida: "Cotización respondida",
  nueva: "Reserva nueva",
  confirmada: "Reserva confirmada",
  completada: "Servicio completado",
  cancelada: "Cancelada",
};

const PAGO_TEXTO: Record<string, string> = {
  no_aplica: "No aplica",
  pendiente: "Pendiente",
  pagado: "Pagado",
  fallido: "Fallido",
  reembolsado: "Reembolsado",
};

const COLUMNAS = `r.codigo, r.estado, r.es_venta, r.tipo_viaje, r.vehiculo_id, r.origen, r.destino,r.reserva_padre, r.tramo_indice, r.tramos_total,
  r.fecha_servicio, r.hora_servicio, r.fecha_regreso, r.hora_regreso, r.pasajeros,
  r.monto, r.moneda, r.estado_pago, r.metodo_pago, r.cupon_codigo, r.created_at,
  c.nombre AS cliente_nombre, c.email AS cliente_email, c.telefono AS cliente_telefono`;

// GET /consulta?codigo=LTR-XXXXXX   o   GET /consulta?q=texto&limit=5
//
// USO INTERNO (bot de Telegram del equipo): devuelve datos del cliente, así que va solo
// con token de servicio. No se debe exponer a clientes finales; para ellos habrá un
// endpoint aparte con verificación de identidad y datos mínimos (fase 4).
consultaRoutes.get("/", requireServiceToken(), async (c) => {
  const codigo = (c.req.query("codigo") ?? "").trim().toUpperCase();
  const q = (c.req.query("q") ?? "").trim();
  const limit = Math.min(parseInt(c.req.query("limit") ?? "5") || 5, 10);

  const condiciones: string[] = [];
  const params: unknown[] = [];

  if (codigo) {
    if (!/^[A-Z0-9-]{3,50}$/.test(codigo))
      return c.json({ error: "codigo inválido" }, 400);
    // El código de reserva puede traer el sufijo de landing (-OODD): se acepta con o sin él.
    condiciones.push(`(r.codigo = ? OR r.codigo LIKE ?)`);
    params.push(codigo, `${codigo}-%`);
  } else if (q) {
    if (q.length < 3) return c.json({ error: "q: mínimo 3 caracteres" }, 400);
    const like = `%${q.replace(/[\\%_]/g, "\\$&")}%`;
    const partes = [
      `c.nombre LIKE ? ESCAPE '\\'`,
      `c.email LIKE ? ESCAPE '\\'`,
      `r.codigo LIKE ? ESCAPE '\\'`,
    ];
    params.push(like, like, like);
    // Teléfono: se compara solo con dígitos, sin espacios, guiones, paréntesis ni "+".
    const digitos = q.replace(/\D/g, "");
    if (digitos.length >= 6) {
      partes.push(
        `REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(c.telefono, ' ', ''), '-', ''), '+', ''), '(', ''), ')', '') LIKE ?`,
      );
      params.push(`%${digitos}%`);
    }
    condiciones.push(`(${partes.join(" OR ")})`);
  } else {
    return c.json({ error: "Manda codigo o q" }, 400);
  }

  const { results } = await c.env.DB.prepare(
    `SELECT ${COLUMNAS}
     FROM reserva r JOIN cliente c ON c.id = r.cliente_id
     WHERE ${condiciones.join(" AND ")}
     ORDER BY r.created_at DESC, r.id DESC
     LIMIT ?`,
  )
    .bind(...params, limit)
    .all<Record<string, unknown>>();

  const reservas = results.map((r) => ({
    ...r,
    tipo: r.es_venta === 1 ? "reserva" : "cotizacion",
    estado_texto: ESTADO_TEXTO[String(r.estado)] ?? r.estado,
    estado_pago_texto: PAGO_TEXTO[String(r.estado_pago)] ?? r.estado_pago,
  }));

  return c.json({ total: reservas.length, reservas });
});
