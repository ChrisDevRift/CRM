// api/src/lib/telegram-alertas.ts
// Alertas automáticas a los temas asignados. Las revisa el cron cada minuto; cada alerta se envía una sola
// vez por destino (tabla telegram_alerta). Si el envío falla, se reintenta en la siguiente vuelta.
import type { Bindings } from "../types";
import { asegurarConfig, cfgBool, cfgNum } from "./config";
import { enviarTelegram, escHtml } from "./telegram";
import { avisoReservaHtml, type TramoAviso } from "./telegram-reserva";
import { COLS_EXTRAS, SQL_VEHICULO } from "./extras";
import {
  diaCancun,
  fecha,
  haceTexto,
  hora12,
  lineasConsumibles,
  lineasServicios,
  lugar,
  unir,
  visGrupo,
  type PerfilGrupo,
} from "./telegram-comandos";

type Destino = { chat_id: string; thread_id: number; perfil: PerfilGrupo };

const EVENTOS: Record<string, string> = {
  reserva_recibida: "confirmación al cliente (reserva)",
  cotizacion_recibida: "acuse al cliente (cotización)",
  aviso_reserva: "aviso interno (reserva)",
  aviso_cotizacion: "aviso interno (cotización)",
  solicitud_comentario: "solicitud de comentario",
};

async function destinos(db: D1Database, categoria: string): Promise<Destino[]> {
  const { results } = await db
    .prepare(
      `SELECT t.chat_id, t.thread_id, g.perfil FROM telegram_tema t
       JOIN telegram_grupo g ON g.chat_id = t.chat_id WHERE t.categoria = ?`,
    )
    .bind(categoria)
    .all<Destino>();
  return results;
}

/** Envía la alerta a un destino si no se le había enviado. `texto` puede devolver null = no hay nada que decir. */
async function enviarUnaVez(
  env: Bindings,
  clave: string,
  d: Destino,
  texto: () => Promise<string | null>,
): Promise<void> {
  const k = `${clave}|${d.chat_id}|${d.thread_id}`;
  const ya = await env.DB.prepare(
    "SELECT 1 AS x FROM telegram_alerta WHERE clave = ?",
  )
    .bind(k)
    .first();
  if (ya) return;
  const html = await texto();
  if (html !== null) {
    const ok = await enviarTelegram(
      env.TELEGRAM_CRM_BOT_TOKEN,
      d.chat_id,
      html,
      d.thread_id,
    );
    if (!ok) return; // se reintenta en la siguiente vuelta
  }
  await env.DB.prepare(
    "INSERT OR IGNORE INTO telegram_alerta (clave) VALUES (?)",
  )
    .bind(k)
    .run();
}

export async function procesarAlertasTelegram(env: Bindings): Promise<void> {
  await asegurarConfig(env.DB);
  if (
    !cfgBool("telegram.habilitado") ||
    !cfgBool("telegram.alertas_habilitadas") ||
    !env.TELEGRAM_CRM_BOT_TOKEN
  )
    return;
  const db = env.DB;

  // 1) Cotizaciones sin responder (solo las de las últimas 24 h y nunca las importadas)
  try {
    const min = Math.floor(cfgNum("telegram.alerta_cotizacion_min"));
    const dst = min > 0 ? await destinos(db, "cotizaciones") : [];
    if (dst.length) {
      const { results } = await db
        .prepare(
          `SELECT r.id, r.codigo, r.created_at, r.origen, r.destino, r.fecha_servicio, r.pasajeros, c.nombre, c.telefono
           FROM reserva r JOIN cliente c ON c.id = r.cliente_id
           WHERE r.estado = 'cotizacion_pendiente' AND r.fuente != 'importada'
             AND r.created_at <= datetime('now', ?) AND r.created_at >= datetime('now', '-1 day')
           ORDER BY r.created_at LIMIT 10`,
        )
        .bind(`-${min} minutes`)
        .all<{
          id: number;
          codigo: string;
          created_at: string;
          origen: string;
          destino: string;
          fecha_servicio: string;
          pasajeros: number;
          nombre: string;
          telefono: string | null;
        }>();
      for (const r of results) {
        const edad = Math.max(
          0,
          Math.round(
            (Date.now() -
              new Date(r.created_at.replace(" ", "T") + "Z").getTime()) /
              60_000,
          ),
        );
        const html =
          `⏰ <b>Cotización sin responder</b> (hace ${haceTexto(edad)})\n` +
          `<b>${escHtml(r.codigo)}</b> · ${escHtml(r.nombre)}${r.telefono ? " · 📞 " + escHtml(r.telefono) : ""}\n` +
          `📍 ${lugar(r.origen)} → ${lugar(r.destino)}\n📅 ${fecha(r.fecha_servicio)} · ${r.pasajeros} pax`;
        for (const d of dst)
          await enviarUnaVez(env, `cot:${r.id}`, d, async () => html);
      }
    }
  } catch (e) {
    console.error("alertas cotizaciones:", e);
  }

  // 2) Resumen de los servicios de mañana, a la hora configurada (hora de Cancún)
  try {
    const horaCancun = new Date(Date.now() - 5 * 3_600_000).getUTCHours();
    if (horaCancun >= cfgNum("telegram.resumen_hora")) {
      const dst = await destinos(db, "operacion");
      const dia = diaCancun(1);
      for (const d of dst) {
        await enviarUnaVez(env, `man:${dia}`, d, async () => {
          const lineas = await lineasServicios(db, dia, visGrupo(d.perfil));
          if (!lineas.length) return null; // sin servicios no se manda nada
          const cons = await lineasConsumibles(db, dia, dia);
          return unir([
            `📋 <b>Servicios de mañana</b> · ${fecha(dia)} (${lineas.length})`,
            ...lineas,
            ...(cons.length ? ["", "<b>Consumibles</b>", ...cons] : []),
          ]);
        });
      }
    }
  } catch (e) {
    console.error("alertas resumen:", e);
  }

  // 3) Correos que fallaron definitivamente
  try {
    const dst = await destinos(db, "sistema");
    if (dst.length) {
      const { results } = await db
        .prepare(
          `SELECT n.id, n.evento, n.destinatario, n.ultimo_error, r.codigo
           FROM notificacion n LEFT JOIN reserva r ON r.id = n.reserva_id
           WHERE n.estado = 'fallido' AND n.created_at >= datetime('now', '-2 days')
           ORDER BY n.id LIMIT 10`,
        )
        .all<{
          id: number;
          evento: string;
          destinatario: string;
          ultimo_error: string | null;
          codigo: string | null;
        }>();
      for (const n of results) {
        const html =
          `⚠️ <b>Correo fallido</b>: ${escHtml(EVENTOS[n.evento] ?? n.evento)}\n` +
          `Para ${escHtml(n.destinatario)}${n.codigo ? " · reserva <b>" + escHtml(n.codigo) + "</b>" : ""}\n` +
          `<code>${escHtml((n.ultimo_error ?? "sin detalle").slice(0, 200))}</code>\n` +
          `Se puede reintentar desde Notificaciones en el panel.`;
        for (const d of dst)
          await enviarUnaVez(env, `mail:${n.id}`, d, async () => html);
      }
    }
  } catch (e) {
    console.error("alertas sistema:", e);
  }

  // 4) Comentarios nuevos por moderar
  try {
    const dst = await destinos(db, "comentarios");
    if (dst.length) {
      const { results } = await db
        .prepare(
          `SELECT c.id, c.calificacion, c.texto, c.nombre_mostrado, c.consentimiento, r.codigo
           FROM comentario c JOIN reserva r ON r.id = c.reserva_id
           WHERE c.estado = 'recibido' AND c.respondido_at >= datetime('now', '-3 days')
           ORDER BY c.id LIMIT 10`,
        )
        .all<{
          id: number;
          calificacion: number | null;
          texto: string | null;
          nombre_mostrado: string | null;
          consentimiento: number;
          codigo: string;
        }>();
      for (const c of results) {
        const n = c.calificacion ?? 0;
        const html =
          `⭐ <b>Nuevo comentario por moderar</b>\n${"★".repeat(n)}${"☆".repeat(5 - n)} · ${escHtml(c.nombre_mostrado ?? "—")} · <b>${escHtml(c.codigo)}</b>\n` +
          (c.texto
            ? `“${escHtml(c.texto.slice(0, 250))}${c.texto.length > 250 ? "…" : ""}”\n`
            : "") +
          (c.consentimiento
            ? "Autorizó publicarlo."
            : "No autorizó publicarlo (uso interno).");
        for (const d of dst)
          await enviarUnaVez(env, `com:${c.id}`, d, async () => html);
      }
    }
  } catch (e) {
    console.error("alertas comentarios:", e);
  }
  // 1b) Cotizaciones nuevas, al momento (de la última hora y nunca las importadas)
  try {
    const dst = await destinos(db, "cotizaciones");
    if (dst.length) {
      const { results } = await db
        .prepare(
          `SELECT r.id, r.codigo, r.origen, r.destino, r.fecha_servicio, r.pasajeros, c.nombre, c.telefono
           FROM reserva r JOIN cliente c ON c.id = r.cliente_id
           WHERE r.estado = 'cotizacion_pendiente' AND r.fuente != 'importada' AND r.created_at >= datetime('now', '-1 hour')
           ORDER BY r.id LIMIT 10`,
        )
        .all<{
          id: number;
          codigo: string;
          origen: string;
          destino: string;
          fecha_servicio: string;
          pasajeros: number;
          nombre: string;
          telefono: string | null;
        }>();
      for (const r of results) {
        const html =
          `📝 <b>Nueva cotización</b> · <b>${escHtml(r.codigo)}</b>\n` +
          `👤 ${escHtml(r.nombre)}${r.telefono ? " · 📞 " + escHtml(r.telefono) : ""}\n` +
          `📍 ${lugar(r.origen)} → ${lugar(r.destino)}\n📅 ${fecha(r.fecha_servicio)} · ${r.pasajeros} pax`;
        for (const d of dst)
          await enviarUnaVez(env, `cotn:${r.id}`, d, async () => html);
      }
    }
  } catch (e) {
    console.error("alertas cotizaciones nuevas:", e);
  }

  // 5) Reservas nuevas (últimos 3 días, nunca importadas). Una alerta por reserva: las de varios traslados
  //    se avisan juntas cuando ya llegaron todos sus tramos. En operación no se muestran montos ni pagos.
  try {
    const dst = await destinos(db, "reservas");
    if (dst.length) {
      type R = TramoAviso & {
        id: number;
        estado: string;
        reserva_padre: string | null;
        tramo_indice: number | null;
        tramos_total: number | null;
      };
      const { results } = await db
        .prepare(
          `SELECT r.id, r.codigo, r.estado, r.reserva_padre, r.tramo_indice, r.tramos_total,
                  r.origen, r.destino, r.fecha_servicio, r.hora_servicio, r.fecha_regreso, r.hora_regreso,
                  r.vuelo, r.vuelo_regreso, r.tipo_viaje, r.pasajeros, r.vehiculos,
                  r.paradas_ida, r.paradas_regreso, r.notas_cliente, r.monto, r.moneda,
                  r.precio_servicio, r.cupon_codigo, r.metodo_pago, r.estado_pago, ${COLS_EXTRAS},
                  ${SQL_VEHICULO} AS vehiculo, c.nombre, c.telefono, c.email
           FROM reserva r JOIN cliente c ON c.id = r.cliente_id LEFT JOIN vehiculo v ON v.id = r.vehiculo_id
           WHERE r.es_venta = 1 AND r.estado IN ('nueva', 'confirmada', 'completada') AND r.fuente != 'importada' AND r.created_at >= datetime('now', '-3 days')
           ORDER BY r.id LIMIT 200`,
        )
        .all<R>();

      const grupos = new Map<string, R[]>();
      for (const r of results) {
        const k = r.reserva_padre ?? `id:${r.id}`;
        const g = grupos.get(k);
        if (g) g.push(r);
        else grupos.set(k, [r]);
      }
      for (const filas of grupos.values()) {
        filas.sort(
          (a, b) =>
            (a.tramo_indice ?? 0) - (b.tramo_indice ?? 0) || a.id - b.id,
        );
        const p = filas[0];
        if (p.reserva_padre && filas.length < (p.tramos_total ?? 1)) continue; // faltan tramos por llegar
        const clave = p.reserva_padre
          ? `res:${p.reserva_padre}`
          : `res:${p.id}`;
        for (const d of dst) {
          await enviarUnaVez(env, clave, d, async () =>
            avisoReservaHtml(
              filas,
              p.reserva_padre ?? p.codigo,
              visGrupo(d.perfil),
            ),
          );
        }
      }
    }
  } catch (e) {
    console.error("alertas reservas:", e);
  }
  // Limpieza: las alertas de hace más de 30 días ya no hacen falta.
  await db
    .prepare(
      "DELETE FROM telegram_alerta WHERE enviada_at < datetime('now', '-30 days')",
    )
    .run()
    .catch(() => {});
}
