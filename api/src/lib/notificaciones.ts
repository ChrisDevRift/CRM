// api/src/lib/notificaciones.ts
// Capa común de notificaciones: cola en D1 + envío por Resend + reintentos.
// El voucher ya NO se adjunta ni se guarda: los correos llevan un enlace a la página del voucher del sitio (4.5).
import type { Bindings } from "../types";
import { asegurarConfig, cfgBool, cfgNum, cfgTexto } from "./config";
import {
  correoCliente,
  correoInterno,
  correoSolicitudComentario,
  type DatosCorreo,
  type Marca,
  type Mensaje,
  type TramoCorreo,
} from "./correos";
import { asegurarComentario, solicitudAunAplica } from "./comentarios";
import { asegurarTokenEstado } from "./estado-cliente";
import { SQL_VEHICULO } from "./extras";
import { ESTADOS_CON_VOUCHER, urlVoucher } from "./voucher-datos";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const MAX_INTENTOS = 6;
const ESPERAS_MIN = [2, 5, 15, 30, 60]; // espera tras el intento 1, 2, 3...

// ── Encolar ───────────────────────────────────────────────────────────────

/**
 * Crea las notificaciones de una reserva o cotización (una por evento y destinatario; reenviar la
 * reserva no duplica nada). Solo si el interruptor general está encendido.
 */
export async function encolarReserva(
  db: D1Database,
  reservaId: number,
): Promise<void> {
  if (!cfgBool("notificaciones.correo_habilitado")) return;
  const r = await db
    .prepare(
      `SELECT r.es_venta, c.email
       FROM reserva r JOIN cliente c ON c.id = r.cliente_id WHERE r.id = ?`,
    )
    .bind(reservaId)
    .first<{ es_venta: number; email: string | null }>();
  if (!r) return;

  const venta = r.es_venta === 1;
  const insertar = (
    evento: string,
    tipo: "cliente" | "interno",
    destino: string,
  ) =>
    db
      .prepare(
        `INSERT OR IGNORE INTO notificacion (reserva_id, evento, canal, destinatario_tipo, destinatario)
         VALUES (?, ?, 'email', ?, ?)`,
      )
      .bind(reservaId, evento, tipo, destino);

  const stmts: D1PreparedStatement[] = [];
  if (r.email && EMAIL_RE.test(r.email)) {
    stmts.push(
      insertar(
        venta ? "reserva_recibida" : "cotizacion_recibida",
        "cliente",
        r.email,
      ),
    );
  }
  const interno = cfgTexto("notificaciones.correo_interno");
  if (interno)
    stmts.push(
      insertar(
        venta ? "aviso_reserva" : "aviso_cotizacion",
        "interno",
        interno,
      ),
    );
  if (stmts.length) await db.batch(stmts);
}

// ── Resend ────────────────────────────────────────────────────────────────

export function remitente(): string | null {
  const correo = cfgTexto("notificaciones.remitente_correo");
  if (!correo) return null;
  const nombre = cfgTexto("notificaciones.remitente_nombre").replace(
    /[<>"]/g,
    "",
  );
  return nombre ? `${nombre} <${correo}>` : correo;
}

export type ResultadoEnvio =
  | { ok: true; id: string }
  | { ok: false; error: string; permanente: boolean };

export async function enviarResend(
  apiKey: string,
  payload: Record<string, unknown>,
  claveIdempotencia: string,
): Promise<ResultadoEnvio> {
  try {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
        "Idempotency-Key": claveIdempotencia,
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(15_000),
    });
    const data = (await res.json().catch(() => ({}))) as {
      id?: string;
      message?: string;
      name?: string;
    };
    if (res.ok && data.id) return { ok: true, id: data.id };
    // 4xx (salvo 408 y 429) = algo de configuración o de datos: reintentar igual no lo arregla.
    const permanente =
      res.status >= 400 &&
      res.status < 500 &&
      res.status !== 408 &&
      res.status !== 429;
    return {
      ok: false,
      error: `HTTP ${res.status}: ${data.message ?? data.name ?? "error"}`,
      permanente,
    };
  } catch (e) {
    return {
      ok: false,
      error: `Red: ${String(e).slice(0, 150)}`,
      permanente: false,
    };
  }
}

// ── Procesar la cola ──────────────────────────────────────────────────────

type Fila = {
  id: number;
  reserva_id: number | null;
  evento: string;
  destinatario_tipo: "cliente" | "interno";
  destinatario: string;
  enviado_at: string | null;
};

type DatosEnvio = DatosCorreo & { estado: string };

async function cargarDatos(
  db: D1Database,
  reservaId: number,
): Promise<DatosEnvio | null> {
  const r = await db
    .prepare(
      `SELECT r.codigo, r.reserva_padre, r.idioma, r.es_venta, r.estado, r.metodo_pago, ${SQL_VEHICULO} AS vehiculo, r.origen, r.destino,
              r.fecha_servicio, r.hora_servicio, r.fecha_regreso, r.hora_regreso, r.vuelo, r.vuelo_regreso,
              r.pasajeros, r.notas, r.monto, r.moneda, r.cupon_codigo,
              c.nombre, c.email, c.telefono
       FROM reserva r JOIN cliente c ON c.id = r.cliente_id LEFT JOIN vehiculo v ON v.id = r.vehiculo_id
       WHERE r.id = ?`,
    )
    .bind(reservaId)
    .first<
      Omit<DatosEnvio, "items" | "tramos"> & { reserva_padre: string | null }
    >();
  if (!r) return null;
  const { reserva_padre, ...datos } = r;

  // Varios traslados: el correo habla de toda la reserva (código, total, consumibles y cada tramo).
  if (reserva_padre) {
    const { results: ts } = await db
      .prepare(
        `SELECT r.origen, r.destino, r.fecha_servicio, r.hora_servicio, ${SQL_VEHICULO} AS vehiculo,
                r.pasajeros, r.vuelo, r.monto
         FROM reserva r LEFT JOIN vehiculo v ON v.id = r.vehiculo_id
         WHERE r.reserva_padre = ? AND r.estado != 'cancelada' ORDER BY r.tramo_indice, r.id`,
      )
      .bind(reserva_padre)
      .all<TramoCorreo>();
    if (ts.length > 1) {
      const { results: items } = await db
        .prepare(
          `SELECT cantidad, nombre FROM reserva_item
           WHERE reserva_id IN (SELECT id FROM reserva WHERE reserva_padre = ?) ORDER BY id`,
        )
        .bind(reserva_padre)
        .all<{ cantidad: number; nombre: string }>();
      return {
        ...datos,
        codigo: reserva_padre,
        monto: ts.reduce((a, t) => a + t.monto, 0),
        tramos: ts,
        items,
      };
    }
  }
  const { results } = await db
    .prepare(
      "SELECT cantidad, nombre FROM reserva_item WHERE reserva_id = ? ORDER BY id",
    )
    .bind(reservaId)
    .all<{ cantidad: number; nombre: string }>();
  return { ...datos, items: results };
}

async function marcarFallo(
  env: Bindings,
  id: number,
  intento: number,
  error: string,
  permanente: boolean,
) {
  const definitivo = permanente || intento >= MAX_INTENTOS;
  const espera = ESPERAS_MIN[Math.min(intento - 1, ESPERAS_MIN.length - 1)];
  await env.DB.prepare(
    `UPDATE notificacion SET estado = ?, ultimo_error = ?, programada_para = datetime('now', ?) WHERE id = ?`,
  )
    .bind(
      definitivo ? "fallido" : "pendiente",
      error.slice(0, 300),
      `+${espera} minutes`,
      id,
    )
    .run();
}

async function enviarUna(
  env: Bindings,
  id: number,
  intento: number,
): Promise<"enviado" | "fallido" | "reintento" | "omitido"> {
  const n = await env.DB.prepare(
    "SELECT id, reserva_id, evento, destinatario_tipo, destinatario, enviado_at FROM notificacion WHERE id = ?",
  )
    .bind(id)
    .first<Fila>();
  if (!n) return "fallido";

  const falla = async (error: string, permanente: boolean) => {
    await marcarFallo(env, id, intento, error, permanente);
    return permanente || intento >= MAX_INTENTOS
      ? ("fallido" as const)
      : ("reintento" as const);
  };

  const from = remitente();
  if (!from)
    return falla("Falta el correo remitente (Configuración → Correos).", true);
  if (!env.RESEND_API_KEY)
    return falla("Falta el secreto RESEND_API_KEY.", true);
  if (!n.reserva_id) return falla("Notificación sin reserva.", true);

  const d = await cargarDatos(env.DB, n.reserva_id);
  if (!d) return falla("La reserva ya no existe.", true);

  const marca: Marca = {
    nombre: cfgTexto("negocio.nombre"),
    whatsapp: cfgTexto("negocio.whatsapp"),
    telefono: cfgTexto("negocio.telefono"),
  };
  let msg: Mensaje;
  if (n.evento === "solicitud_comentario") {
    // Se vuelve a comprobar al enviar: la reserva pudo cancelarse o el cliente ya pudo opinar.
    if (!(await solicitudAunAplica(env.DB, n.reserva_id))) {
      await env.DB.prepare(
        "UPDATE notificacion SET estado = 'cancelado', ultimo_error = 'Ya no aplica' WHERE id = ?",
      )
        .bind(id)
        .run();
      return "omitido";
    }
    const token = await asegurarComentario(env.DB, n.reserva_id);
    const base = cfgTexto("comentarios.url_base").replace(/\/+$/, "");
    msg = correoSolicitudComentario(
      d,
      marca,
      `${base}/r/${token}`,
      cfgNum("comentarios.dias_vigencia"),
    );
  } else {
    // Enlaces personales: estado (solo cliente) y voucher (cliente y aviso interno), si están activos.
    const conVoucher =
      d.es_venta === 1 &&
      ESTADOS_CON_VOUCHER.includes(d.estado) &&
      cfgBool("voucher.habilitado");
    const conEstado =
      n.destinatario_tipo === "cliente" && cfgBool("estado.habilitado");
    let enlaceEstado: string | undefined;
    let enlaceVoucher: string | undefined;
    if (conVoucher || conEstado) {
      const tok = await asegurarTokenEstado(env.DB, n.reserva_id);
      if (conEstado)
        enlaceEstado = `${cfgTexto("comentarios.url_base").replace(/\/+$/, "")}/e/${tok}`;
      if (conVoucher) enlaceVoucher = urlVoucher(tok, d.idioma);
    }
    msg =
      n.destinatario_tipo === "cliente"
        ? correoCliente(d, marca, enlaceEstado, enlaceVoucher)
        : correoInterno(d, enlaceVoucher);
  }

  const prueba = cfgTexto("notificaciones.destinatario_prueba");
  const responderA = cfgTexto("notificaciones.responder_a");
  const payload: Record<string, unknown> = {
    from,
    to: prueba || n.destinatario,
    subject: prueba ? `[PRUEBA → ${n.destinatario}] ${msg.asunto}` : msg.asunto,
    text: msg.texto,
    ...(msg.html ? { html: msg.html } : {}),
    ...(responderA ? { reply_to: responderA } : {}),
  };

  // La clave evita duplicados si el proceso se cae después de enviar. Un reenvío manual cambia
  // enviado_at, así que usa otra clave y sí sale.
  const r = await enviarResend(
    env.RESEND_API_KEY,
    payload,
    `notif-${n.id}-${n.enviado_at ?? "x"}`,
  );
  if (!r.ok) return falla(r.error, r.permanente);

  await env.DB.prepare(
    `UPDATE notificacion SET estado = 'enviado', proveedor_id = ?, enviado_at = datetime('now'),
       ultimo_error = NULL, asunto = ? WHERE id = ?`,
  )
    .bind(r.id, String(payload.subject).slice(0, 300), id)
    .run();
  return "enviado";
}

/** Envía lo que ya toca. Lo llaman el cron (cada minuto), la ingesta de reservas y el botón del panel. */
export async function procesarPendientes(
  env: Bindings,
  limite = 20,
): Promise<{ enviados: number; fallidos: number; reintentos: number }> {
  const out = { enviados: 0, fallidos: 0, reintentos: 0 };
  await asegurarConfig(env.DB);
  if (!cfgBool("notificaciones.correo_habilitado")) return out;

  // Una notificación atascada en "enviando" (el proceso se cayó) vuelve a la cola.
  await env.DB.prepare(
    `UPDATE notificacion SET estado = 'pendiente' WHERE estado = 'enviando' AND reclamada_at < datetime('now', '-10 minutes')`,
  ).run();

  const { results } = await env.DB.prepare(
    `SELECT id FROM notificacion WHERE estado = 'pendiente' AND programada_para <= datetime('now') ORDER BY id LIMIT ?`,
  )
    .bind(limite)
    .all<{ id: number }>();

  for (const { id } of results) {
    // Se "reclama" antes de enviar: si dos procesos coinciden, solo uno la toma.
    const reclamada = await env.DB.prepare(
      `UPDATE notificacion SET estado = 'enviando', intentos = intentos + 1, reclamada_at = datetime('now')
       WHERE id = ? AND estado = 'pendiente' RETURNING intentos`,
    )
      .bind(id)
      .first<{ intentos: number }>();
    if (!reclamada) continue;
    try {
      const r = await enviarUna(env, id, reclamada.intentos);
      if (r === "enviado") out.enviados++;
      else if (r === "fallido") out.fallidos++;
      else if (r === "reintento") out.reintentos++;
    } catch (e) {
      console.error("notificacion", id, e);
      await marcarFallo(
        env,
        id,
        reclamada.intentos,
        `Error inesperado: ${String(e).slice(0, 150)}`,
        false,
      );
      out.reintentos++;
    }
  }
  return out;
}
