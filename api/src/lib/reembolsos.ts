// api/src/lib/reembolsos.ts
// El dinero de una reserva (grupo) visto por traslado: lo que le toca de lo cobrado,
// lo ya devuelto, lo retenido por cancelación y de qué cobros de Stripe se puede devolver.
import { r2, resumir, saldosReserva } from "./pagos";
import { montoPolitica } from "./politica-reembolso";
import { reembolsarEnStripe } from "./stripe-reembolso";
import type { Bindings } from "../types";

export type TramoDinero = {
  id: number;
  codigo: string;
  tramo_indice: number | null;
  estado: string;
  monto: number;
  fecha_servicio: string;
  hora_servicio: string | null;
  reembolsado: number;
  retenido: number;
  pagado: number; // lo asignado a este traslado (bruto)
  disponible: number; // lo que todavía se le puede devolver
  excedente: number; // parte de `disponible` que pasa de su precio actual: al cancelar se devuelve completa
};

/** Lo que se puede devolver por Stripe de UN pago a UN traslado: nunca lo que ese pago cubrió de otro. */
export type PoolStripe = {
  reserva_id: number;
  pago_id: number;
  referencia: string;
  disponible: number; // lo aplicado a este traslado, menos lo ya devuelto a él de este pago
  pago: { resto: number; ya: number }; // lo que queda del pago completo y lo ya devuelto (compartido entre traslados)
};

export type DineroGrupo = {
  grupo_id: number;
  grupo_codigo: string;
  moneda: string;
  cobrado: number;
  reembolsado: number;
  retenido: number;
  saldo: number;
  tramos: TramoDinero[];
  stripe: PoolStripe[]; // del pago más antiguo al más reciente
};

export async function dineroGrupo(db: D1Database, reservaId: number): Promise<DineroGrupo | null> {
  const base = await db
    .prepare(
      `SELECT r.grupo_id, r.moneda, g.codigo AS grupo_codigo
       FROM reserva r JOIN reserva_grupo g ON g.id = r.grupo_id WHERE r.id = ?`,
    )
    .bind(reservaId)
    .first<{ grupo_id: number; moneda: string; grupo_codigo: string }>();
  if (!base) return null;

  const s = await saldosReserva(db, reservaId);
  if (!s) return null;
  const { results: d } = await db
    .prepare(
      `SELECT pago_id, reserva_id, SUM(monto) AS n FROM reembolso
       WHERE grupo_id = ? AND pago_id IS NOT NULL GROUP BY pago_id, reserva_id`,
    )
    .bind(base.grupo_id)
    .all<{ pago_id: number; reserva_id: number; n: number }>();

  const tramos: TramoDinero[] = s.tramos.map((t) => ({
    id: t.id,
    codigo: t.codigo,
    tramo_indice: t.tramo_indice,
    estado: t.estado,
    monto: t.monto,
    fecha_servicio: t.fecha_servicio,
    hora_servicio: t.hora_servicio,
    reembolsado: t.reembolsado,
    retenido: t.retenido,
    pagado: t.aplicado,
    disponible: t.estado === "cancelada" ? 0 : t.cobrado,
    excedente: t.estado === "cancelada" ? 0 : t.a_favor,
  }));

  const stripe: PoolStripe[] = [];
  for (const p of s.pagos) {
    if (p.metodo !== "stripe" || !p.referencia) continue;
    const devs = d.filter((x) => x.pago_id === p.id);
    const ya = r2(devs.reduce((n, x) => n + Number(x.n), 0));
    const pago = { resto: r2(Number(p.monto) - ya), ya };
    for (const [reserva_id, n] of s.reparto.get(p.id) ?? []) {
      const disponible = r2(n - Number(devs.find((x) => x.reserva_id === reserva_id)?.n ?? 0));
      if (disponible > 0.005 && pago.resto > 0.005)
        stripe.push({ reserva_id, pago_id: p.id, referencia: p.referencia, disponible, pago });
    }
  }

  const r = resumir(s);
  return {
    grupo_id: base.grupo_id,
    grupo_codigo: base.grupo_codigo,
    moneda: base.moneda,
    cobrado: r.pagado,
    reembolsado: r.reembolsado,
    retenido: r.retenido,
    saldo: r.saldo,
    tramos,
    stripe,
  };
}

/**
 * Cuánto se devuelve de un traslado al cancelarlo. La política solo se aplica hasta su precio actual;
 * lo cobrado de más (por ejemplo, porque se bajó el precio ya pagado) se devuelve siempre completo.
 * `pct`: porcentaje que devuelve la política (100 = todo, 0 = nada).
 */
export function devolucionAlCancelar(
  t: Pick<TramoDinero, "disponible" | "excedente">,
  pct: number,
): number {
  return r2(t.excedente + montoPolitica(r2(t.disponible - t.excedente), pct));
}

/** Cuánto se puede devolver por Stripe de un traslado. */
export const stripeDisponible = (pool: PoolStripe[], reservaId: number): number =>
  r2(
    pool
      .filter((x) => x.reserva_id === reservaId)
      .reduce((s, x) => s + Math.max(0, Math.min(x.disponible, x.pago.resto)), 0),
  );

/** Una devolución por Stripe: de qué pago sale y a qué traslado corresponde. */
export type ParteStripe = {
  reserva_id: number;
  pago_id: number;
  referencia: string;
  monto: number;
  ya: number;
  refund_id: string | null;
};

/**
 * Toma `monto` de los pagos de Stripe de ESE traslado (modifica el pool). null = no alcanza.
 * La usan la cancelación y la devolución de la diferencia.
 */
export function tomarDeStripe(
  pool: PoolStripe[],
  reservaId: number,
  monto: number,
  recientesPrimero = false,
): ParteStripe[] | null {
  if (monto > stripeDisponible(pool, reservaId) + 0.005) return null;
  const suyos = pool.filter((x) => x.reserva_id === reservaId);
  if (recientesPrimero) suyos.reverse();
  let falta = r2(monto);
  const out: ParteStripe[] = [];
  for (const x of suyos) {
    const toma = r2(Math.min(x.disponible, x.pago.resto, falta));
    if (toma <= 0) continue;
    out.push({
      reserva_id: reservaId,
      pago_id: x.pago_id,
      referencia: x.referencia,
      monto: toma,
      ya: x.pago.ya,
      refund_id: null,
    });
    x.disponible = r2(x.disponible - toma);
    x.pago.resto = r2(x.pago.resto - toma);
    x.pago.ya = r2(x.pago.ya + toma);
    falta = r2(falta - toma);
  }
  return out;
}

/**
 * Devuelve cada parte en Stripe, en orden, y se detiene en la primera que falle. `hechas` ya salieron: hay que
 * registrarlas siempre, aunque haya un fallo. La clave evita devolver dos veces si se reintenta lo mismo.
 */
export async function devolverEnStripe(
  env: Bindings,
  partes: ParteStripe[],
  o: { codigo: string; concepto?: string },
): Promise<{ hechas: ParteStripe[]; fallo: string | null }> {
  const hechas: ParteStripe[] = [];
  for (const p of partes) {
    const rs = await reembolsarEnStripe(env, {
      referencia: p.referencia,
      monto: p.monto,
      codigo: o.codigo,
      concepto: o.concepto,
      clave: `crm-${p.reserva_id}-${p.pago_id}-${Math.round(p.monto * 100)}-${Math.round(p.ya * 100)}`,
    });
    if (!rs.ok) return { hechas, fallo: rs.error };
    p.refund_id = rs.refund_id;
    hechas.push(p);
  }
  return { hechas, fallo: null };
}

export const errGuardadoStripe = (ids: string) =>
  `El reembolso SÍ se hizo en Stripe (${ids}) pero no se pudo guardar en el CRM. Espera unos segundos y actualiza: se registrará solo o aparecerá en "Reembolsos de Stripe por asignar". Usa «Solo registrar» únicamente si no aparece en ninguno de los dos.`;

// ── Devolución de la diferencia: lo que sobra en un traslado vivo tras bajar su precio ──

export const METODOS_DEVOLUCION = ["efectivo", "transferencia", "terminal"];

/** Las sentencias que registran la devolución. Van en un solo batch: se guarda todo o nada. */
export const registrarDiferencia = (
  db: D1Database,
  o: {
    reservaId: number;
    moneda: string;
    concepto: string;
    antes: number; // reembolsado hasta ahora
    partes: ParteStripe[];
    manual: { monto: number; metodo: string; nota: string | null } | null;
    usuarioId: number;
    detalle: Record<string, unknown>;
  },
): D1PreparedStatement[] => {
  const total = r2(o.partes.reduce((s, p) => s + p.monto, 0) + (o.manual?.monto ?? 0));
  // Si dos clics llegan a la vez, el segundo deja `monto` en NULL, incumple el NOT NULL y se deshace el batch:
  // por Stripe se reconoce por el identificador; solo manual, porque lo reembolsado ya cambió.
  const fila = (monto: string) =>
    `INSERT INTO reembolso (grupo_id, reserva_id, pago_id, monto, moneda, via, metodo, nota, stripe_refund_id, concepto, motivo, created_by)
     SELECT grupo_id, id, ?2, ${monto}, ?4, ?5, ?6, ?7, ?8, 'diferencia', ?9, ?10 FROM reserva WHERE id = ?1`;
  return [
    ...o.partes.map((p) =>
      db
        .prepare(
          fila("CASE WHEN NOT EXISTS (SELECT 1 FROM reembolso WHERE stripe_refund_id = ?8) THEN ?3 END"),
        )
        .bind(o.reservaId, p.pago_id, p.monto, o.moneda, "stripe", "stripe", null, p.refund_id, o.concepto, o.usuarioId),
    ),
    ...(o.manual
      ? [
          db
            .prepare(
              fila(
                o.partes.length
                  ? "?3"
                  : "CASE WHEN ROUND(COALESCE(monto_reembolsado, 0), 2) = ?11 THEN ?3 END",
              ),
            )
            .bind(
              o.reservaId,
              null,
              o.manual.monto,
              o.moneda,
              "registro",
              o.manual.metodo,
              o.manual.nota,
              null,
              o.concepto,
              o.usuarioId,
              ...(o.partes.length ? [] : [o.antes]),
            ),
        ]
      : []),
    db
      .prepare(
        "UPDATE reserva SET monto_reembolsado = ROUND(COALESCE(monto_reembolsado, 0) + ?, 2), updated_at = datetime('now') WHERE id = ?",
      )
      .bind(total, o.reservaId),
    db
      .prepare("INSERT INTO reserva_evento (reserva_id, usuario_id, tipo, detalle) VALUES (?, ?, 'editada', ?)")
      .bind(o.reservaId, o.usuarioId, JSON.stringify(o.detalle)),
  ];
};

// ── Reembolsos hechos directamente en Stripe (tabla reembolso_stripe) ──
export const MOTIVO_STRIPE = "Reembolso hecho desde Stripe";

/** Lo que todavía se le puede devolver a un traslado, incluido lo retenido si está cancelado. */
export const topeDevolver = (t: { cobrado: number; retenido: number }) => r2(t.cobrado + t.retenido);

/** Lo que ya se devolvió en Stripe y falta indicar a qué traslado corresponde. */
export async function reembolsosPorAsignar(db: D1Database, reservaId?: number) {
  const { results } = await db
    .prepare(
      `SELECT s.id, s.cobro, s.monto, s.por_asignar, s.moneda, s.created_at, g.codigo,
              (SELECT MIN(r.id) FROM reserva r WHERE r.grupo_id = s.grupo_id) AS reserva_id
       FROM reembolso_stripe s JOIN reserva_grupo g ON g.id = s.grupo_id
       WHERE s.por_asignar > 0 AND (?1 IS NULL OR s.grupo_id = (SELECT grupo_id FROM reserva WHERE id = ?1))
       ORDER BY s.id LIMIT 100`,
    )
    .bind(reservaId ?? null)
    .all<{
      id: number;
      cobro: string;
      monto: number;
      por_asignar: number;
      moneda: string;
      created_at: string;
      codigo: string;
      reserva_id: number;
    }>();
  return results;
}

/** Registra en un traslado un reembolso que Stripe ya hizo. No mueve dinero. Va en el batch de quien lo llama. */
export const registrarDeStripe = (
  db: D1Database,
  o: {
    reservaId: number;
    pagoId: number | null;
    refundId?: string | null; // re_…, si se sabe cuál es
    monto: number;
    moneda: string;
    antes: number | null; // reembolsado hasta ahora, para el historial
    usuarioId: number | null;
  },
): D1PreparedStatement[] => [
  db
    .prepare(
      "UPDATE reserva SET monto_reembolsado = ROUND(COALESCE(monto_reembolsado, 0) + ?, 2), updated_at = datetime('now') WHERE id = ?",
    )
    .bind(o.monto, o.reservaId),
  db
    .prepare(
      `INSERT INTO reembolso (grupo_id, reserva_id, pago_id, monto, moneda, via, metodo, concepto, motivo, created_by, stripe_refund_id)
       SELECT grupo_id, id, ?2, ?3, ?4, 'stripe', 'stripe', 'otro', ?5, ?6, ?7 FROM reserva WHERE id = ?1`,
    )
    .bind(o.reservaId, o.pagoId, o.monto, o.moneda, MOTIVO_STRIPE, o.usuarioId, o.refundId ?? null),
  db
    .prepare("INSERT INTO reserva_evento (reserva_id, usuario_id, tipo, detalle) VALUES (?, ?, 'estado', ?)")
    .bind(
      o.reservaId,
      o.usuarioId,
      JSON.stringify({
        monto_reembolsado: { antes: o.antes, despues: r2(Number(o.antes ?? 0) + o.monto) },
        motivo: { antes: null, despues: MOTIVO_STRIPE },
      }),
    ),
];
