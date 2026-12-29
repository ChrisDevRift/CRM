// api/src/lib/reembolsos.ts
// El dinero de una reserva (grupo) visto por traslado: lo que le toca de lo cobrado,
// lo ya devuelto, lo retenido por cancelación y de qué cobros de Stripe se puede devolver.
import { r2, resumenPagos } from "./pagos";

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
  pagado: number; // lo que le toca de lo cobrado (bruto)
  disponible: number; // lo que todavía se le puede devolver
};

export type PoolStripe = {
  referencia: string;
  pago_id: number;
  disponible: number;
  ya: number; // ya devuelto de esa sesión desde el CRM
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
  stripe: PoolStripe[];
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

  const [l, p, d] = await db.batch([
    db
      .prepare(
        `SELECT id, codigo, tramo_indice, estado, monto, fecha_servicio, hora_servicio,
                monto_reembolsado, monto_retenido
         FROM reserva WHERE grupo_id = ? ORDER BY COALESCE(tramo_indice, 0), id`,
      )
      .bind(base.grupo_id),
    db
      .prepare(
        `SELECT id, metodo, referencia, monto FROM pago
         WHERE grupo_id = ? AND estado = 'confirmado' ORDER BY id`,
      )
      .bind(base.grupo_id),
    db
      .prepare(
        `SELECT pago_id, COALESCE(SUM(monto), 0) AS n FROM reembolso
         WHERE grupo_id = ? AND pago_id IS NOT NULL GROUP BY pago_id`,
      )
      .bind(base.grupo_id),
  ]);
  const legs = l.results as Record<string, any>[];
  const pagos = p.results as { id: number; metodo: string; referencia: string | null; monto: number }[];
  const devs = new Map((d.results as { pago_id: number; n: number }[]).map((x) => [x.pago_id, Number(x.n)]));

  const cobrado = r2(pagos.reduce((s, x) => s + Number(x.monto), 0));
  const R = r2(legs.reduce((s, x) => s + Number(x.monto_reembolsado ?? 0), 0));
  const cancelados = legs.filter((x) => x.estado === "cancelada");
  const activos = legs.filter((x) => x.estado !== "cancelada");
  const RET = r2(cancelados.reduce((s, x) => s + Number(x.monto_retenido ?? 0), 0));
  const sumAct = activos.reduce((s, x) => s + Number(x.monto || 0), 0);
  const Ract = activos.reduce((s, x) => s + Number(x.monto_reembolsado ?? 0), 0);
  // Dinero que pertenece a los traslados vivos (bruto)
  const pool = Math.max(0, cobrado - R - RET + Ract);

  const tramos: TramoDinero[] = legs.map((x) => {
    const vivo = x.estado !== "cancelada";
    const m = Number(x.monto || 0);
    const rem = Number(x.monto_reembolsado ?? 0);
    const pagado = vivo && sumAct > 0 ? r2(Math.min(m, (pool * m) / sumAct)) : 0;
    return {
      id: x.id,
      codigo: x.codigo,
      tramo_indice: x.tramo_indice,
      estado: x.estado,
      monto: m,
      fecha_servicio: x.fecha_servicio,
      hora_servicio: x.hora_servicio,
      reembolsado: rem,
      retenido: Number(x.monto_retenido ?? 0),
      pagado,
      disponible: vivo ? r2(Math.max(0, pagado - rem)) : 0,
    };
  });

  // Cobros de Stripe agrupados por sesión (cs_…)
  const porRef = new Map<string, PoolStripe>();
  for (const x of pagos) {
    if (x.metodo !== "stripe" || !x.referencia) continue;
    const ya = devs.get(x.id) ?? 0;
    const e = porRef.get(x.referencia);
    if (e) {
      e.disponible = r2(e.disponible + Number(x.monto) - ya);
      e.ya = r2(e.ya + ya);
    } else porRef.set(x.referencia, { referencia: x.referencia, pago_id: x.id, disponible: r2(Number(x.monto) - ya), ya });
  }

  const totalActivo = activos.reduce((s, x) => s + Number(x.monto || 0), 0);
  return {
    grupo_id: base.grupo_id,
    grupo_codigo: base.grupo_codigo,
    moneda: base.moneda,
    cobrado,
    reembolsado: R,
    retenido: RET,
    saldo: r2(totalActivo - (cobrado - R - RET)),
    tramos,
    stripe: [...porRef.values()].filter((x) => x.disponible > 0.005),
  };
}

/**
 * Lo cobrado de UN traslado, neto de reembolsos (informativo; el candado del precio está en candado-precio.ts).
 * Reserva de un solo traslado: todo lo cobrado es suyo. Con varios: el mismo reparto que usan los reembolsos.
 */
export async function cobradoTraslado(
  db: D1Database,
  reservaId: number,
): Promise<number> {
  const s = await resumenPagos(db, reservaId);
  if (!s) return 0;
  if (s.ids.length === 1) return r2(s.pagado - s.reembolsado);
  const t = (await dineroGrupo(db, reservaId))?.tramos.find(
    (x) => x.id === reservaId,
  );
  if (!t) return 0;
  if (t.estado === "cancelada") return t.retenido;
  // Sin saldo en la reserva, cada traslado vigente está cubierto (misma regla que recalcularEstadoPago).
  return s.saldo <= 0.005 ? t.monto : t.disponible;
}

/** Toma `monto` de los cobros de Stripe disponibles (modifica el pool). null = no alcanza. */
export function tomarDeStripe(
  pool: PoolStripe[],
  monto: number,
): { referencia: string; pago_id: number; monto: number; ya: number }[] | null {
  const total = r2(pool.reduce((s, x) => s + x.disponible, 0));
  if (monto > total + 0.005) return null;
  let falta = r2(monto);
  const out: { referencia: string; pago_id: number; monto: number; ya: number }[] = [];
  for (const x of pool) {
    if (falta <= 0.005) break;
    const toma = r2(Math.min(x.disponible, falta));
    if (toma <= 0) continue;
    out.push({ referencia: x.referencia, pago_id: x.pago_id, monto: toma, ya: x.ya });
    x.disponible = r2(x.disponible - toma);
    x.ya = r2(x.ya + toma);
    falta = r2(falta - toma);
  }
  return out;
}