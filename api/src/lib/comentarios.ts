// api/src/lib/comentarios.ts
import { cfgBool, cfgNum } from "./config";
import { generateSessionToken } from "./crypto";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

type ReservaCom = {
  es_venta: number;
  estado: string;
  fuente: string;
  fecha_servicio: string;
  hora_servicio: string;
  fecha_regreso: string | null;
  hora_regreso: string | null;
  duracion_min: number | null;
  email: string | null;
};

/** Cuándo termina el servicio, en UTC ('YYYY-MM-DD HH:MM:SS'), más el margen. Cancún es UTC-5 todo el año. */
function momentoDeSolicitud(r: ReservaCom): string | null {
  const redondo = !!r.fecha_regreso && !!r.hora_regreso;
  const fecha = /^(\d{4})-(\d{2})-(\d{2})$/.exec(
    (redondo ? r.fecha_regreso : r.fecha_servicio) ?? "",
  );
  const hora = /^(\d{2}):(\d{2})$/.exec(
    (redondo ? r.hora_regreso : r.hora_servicio) ?? "",
  );
  if (!fecha || !hora) return null;
  const dur =
    r.duracion_min && r.duracion_min > 0
      ? r.duracion_min
      : cfgNum("comentarios.duracion_defecto_min");
  const ms =
    Date.UTC(+fecha[1], +fecha[2] - 1, +fecha[3], +hora[1] + 5, +hora[2]) +
    (dur + cfgNum("comentarios.margen_min")) * 60_000;
  return new Date(ms).toISOString().slice(0, 19).replace("T", " ");
}

async function sincronizarUna(
  db: D1Database,
  reservaId: number,
  permitido = true,
): Promise<void> {
  const r = await db
    .prepare(
      `SELECT r.es_venta, r.estado, r.fuente, r.fecha_servicio, r.hora_servicio, r.fecha_regreso, r.hora_regreso,
              r.duracion_min, c.email
       FROM reserva r JOIN cliente c ON c.id = r.cliente_id WHERE r.id = ?`,
    )
    .bind(reservaId)
    .first<ReservaCom>();
  if (!r) return;

  const previa = await db
    .prepare(
      `SELECT id, estado, ultimo_error FROM notificacion
       WHERE reserva_id = ? AND evento = 'solicitud_comentario' AND canal = 'email' AND destinatario_tipo = 'cliente'`,
    )
    .bind(reservaId)
    .first<{ id: number; estado: string; ultimo_error: string | null }>();

  const aplica =
    permitido &&
    cfgBool("comentarios.habilitado") &&
    cfgBool("notificaciones.correo_habilitado") &&
    r.es_venta === 1 &&
    ["confirmada", "completada"].includes(r.estado) &&
    r.fuente !== "importada" &&
    !!r.email &&
    EMAIL_RE.test(r.email);

  const cuando = aplica ? momentoDeSolicitud(r) : null;
  // No se piden comentarios de servicios que terminaron hace mucho (evita ráfagas al importar o corregir fechas viejas).
  const limite = new Date(
    Date.now() - cfgNum("comentarios.max_retraso_dias") * 86_400_000,
  )
    .toISOString()
    .slice(0, 19)
    .replace("T", " ");
  const valido = !!cuando && cuando >= limite;

  if (!valido) {
    if (previa?.estado === "pendiente") {
      await db
        .prepare(
          "UPDATE notificacion SET estado = 'cancelado', ultimo_error = 'Ya no aplica' WHERE id = ?",
        )
        .bind(previa.id)
        .run();
    }
    return;
  }

  if (!previa) {
    await db
      .prepare(
        `INSERT OR IGNORE INTO notificacion (reserva_id, evento, canal, destinatario_tipo, destinatario, programada_para)
         VALUES (?, 'solicitud_comentario', 'email', 'cliente', ?, ?)`,
      )
      .bind(reservaId, r.email, cuando)
      .run();
  } else if (
    previa.estado === "pendiente" ||
    (previa.estado === "cancelado" && previa.ultimo_error === "Ya no aplica")
  ) {
    // Se reprograma (cambió la fecha o la duración) o se reactiva si la cancelación fue automática.
    await db
      .prepare(
        `UPDATE notificacion SET estado = 'pendiente', programada_para = ?, ultimo_error = NULL, intentos = 0, destinatario = ?
         WHERE id = ?`,
      )
      .bind(cuando, r.email, previa.id)
      .run();
  }
}
/**
 * Programa la solicitud de comentario. En una reserva de varios traslados hay UNA sola, ligada al último
 * servicio vigente (la fecha de envío es después de ese servicio); los demás tramos no piden comentario.
 */
export async function sincronizarSolicitudComentario(
  db: D1Database,
  reservaId: number,
): Promise<void> {
  const fila = await db
    .prepare("SELECT reserva_padre FROM reserva WHERE id = ?")
    .bind(reservaId)
    .first<{ reserva_padre: string | null }>();
  if (!fila?.reserva_padre) return sincronizarUna(db, reservaId);

  const { results } = await db
    .prepare(
      `SELECT id, estado FROM reserva WHERE reserva_padre = ?
       ORDER BY COALESCE(fecha_regreso, fecha_servicio) DESC, COALESCE(hora_regreso, hora_servicio) DESC, id DESC`,
    )
    .bind(fila.reserva_padre)
    .all<{ id: number; estado: string }>();
  const ultima = results.find((x) => x.estado !== "cancelada")?.id;
  for (const x of results) await sincronizarUna(db, x.id, x.id === ultima);
}
/** Comprobación de último momento, justo antes de enviar. */
export async function solicitudAunAplica(
  db: D1Database,
  reservaId: number | null,
): Promise<boolean> {
  if (!reservaId || !cfgBool("comentarios.habilitado")) return false;
  const r = await db
    .prepare(
      `SELECT r.es_venta, r.estado, r.fuente, (SELECT estado FROM comentario WHERE reserva_id = r.id) AS comentario
       FROM reserva r WHERE r.id = ?`,
    )
    .bind(reservaId)
    .first<{
      es_venta: number;
      estado: string;
      fuente: string;
      comentario: string | null;
    }>();
  if (!r) return false;
  return (
    r.es_venta === 1 &&
    ["confirmada", "completada"].includes(r.estado) &&
    r.fuente !== "importada" &&
    (r.comentario === null || r.comentario === "solicitado")
  );
}

/** El enlace personal de la reserva: se crea la primera vez y después siempre es el mismo. */
export async function asegurarComentario(
  db: D1Database,
  reservaId: number,
): Promise<string> {
  const existente = await db
    .prepare("SELECT token FROM comentario WHERE reserva_id = ?")
    .bind(reservaId)
    .first<{ token: string }>();
  if (existente) return existente.token;

  const token = generateSessionToken(); // 64 caracteres hexadecimales aleatorios
  await db
    .prepare(
      `INSERT OR IGNORE INTO comentario (reserva_id, cliente_id, token, idioma)
       SELECT r.id, r.cliente_id, ?, r.idioma FROM reserva r WHERE r.id = ?`,
    )
    .bind(token, reservaId)
    .run();
  const fila = await db
    .prepare("SELECT token FROM comentario WHERE reserva_id = ?")
    .bind(reservaId)
    .first<{ token: string }>();
  return fila?.token ?? token;
}
