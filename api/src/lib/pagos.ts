// api/src/lib/pagos.ts
// Libro de pagos: cuánto se debe, cuánto se pagó y cuánto falta. Un pago pertenece a un traslado,
// pero el saldo se calcula por reserva completa (todos sus traslados).
import { cfgNum } from "./config";

export const r2 = (n: number) => Math.round(n * 100) / 100;
export const MONEDAS = ["USD", "MXN", "CAD"];
export const ETIQ_METODO: Record<string, string> = {
  stripe: "Stripe",
  paypal: "PayPal",
  efectivo: "Efectivo",
  terminal: "Terminal",
  transferencia: "Transferencia",
};

/** Cuántos MXN vale una unidad de cada moneda, según Configuración. */
export const mxnPor = (): Record<string, number> => ({
  MXN: 1,
  USD: cfgNum("moneda.mxn_por_usd"),
  CAD: cfgNum("moneda.mxn_por_cad"),
});

export function convertir(monto: number, de: string, a: string): number {
  const t = mxnPor();
  if (de === a || !t[de] || !t[a]) return r2(monto);
  return r2((monto * t[de]) / t[a]);
}

// El efectivo es solo para la tarifa Premium (misma regla que la web). En multi-ruta basta un traslado Economy.
export const ERR_EFECTIVO_ECONOMY =
  "La tarifa Economy no acepta pago en efectivo: usa enlace de pago, terminal o transferencia (o cambia a Premium)";

/** ¿Alguno de estos traslados vigentes es Economy? `salvo` se omite (por ejemplo, el que se está editando). */
export async function hayEconomy(db: D1Database, ids: number[], salvo = 0): Promise<boolean> {
  if (!ids.length) return false;
  const f = await db
    .prepare(
      `SELECT 1 AS si FROM reserva WHERE tarifa = 'economy' AND estado != 'cancelada' AND id <> ?
       AND id IN (${ids.map(() => "?").join(",")}) LIMIT 1`,
    )
    .bind(salvo, ...ids)
    .first();
  return !!f;
}

export type ResumenPagos = {
  moneda: string;
  total: number; // traslados no cancelados
  pagado: number; // cobros confirmados de todos los traslados
  reembolsado: number;
  retenido: number; // cobrado de traslados cancelados que no se devolvió
  saldo: number; // total − (pagado − reembolsado − retenido)
  ids: number[]; // traslados de la reserva
};

export async function resumenPagos(db: D1Database, reservaId: number): Promise<ResumenPagos | null> {
  const base = await db
    .prepare("SELECT id, grupo_id, moneda FROM reserva WHERE id = ?")
    .bind(reservaId)
    .first<{ id: number; grupo_id: number | null; moneda: string }>();
  if (!base) return null;
  const { results: filas } = await db
    .prepare(
      `SELECT id, monto, estado, monto_reembolsado, monto_retenido FROM reserva
       WHERE ${base.grupo_id ? "grupo_id = ?" : "id = ?"}`,
    )
    .bind(base.grupo_id ?? base.id)
    .all<{ id: number; monto: number; estado: string; monto_reembolsado: number | null; monto_retenido: number | null }>();
  const ids = filas.map((f) => f.id);
  const marcas = ids.map(() => "?").join(",");
  const p = await db
    .prepare(
      `SELECT COALESCE(SUM(monto), 0) AS n FROM pago WHERE estado = 'confirmado' AND reserva_id IN (${marcas})`,
    )
    .bind(...ids)
    .first<{ n: number }>();
  const total = r2(filas.filter((f) => f.estado !== "cancelada").reduce((s, f) => s + Number(f.monto || 0), 0));
  const reembolsado = r2(filas.reduce((s, f) => s + Number(f.monto_reembolsado ?? 0), 0));
  const retenido = r2(
    filas.filter((f) => f.estado === "cancelada").reduce((s, f) => s + Number(f.monto_retenido ?? 0), 0),
  );
  const pagado = r2(Number(p?.n ?? 0));
  return {
    moneda: base.moneda,
    total,
    pagado,
    reembolsado,
    retenido,
    saldo: r2(total - (pagado - reembolsado - retenido)),
    ids,
  };
}

/** Si ya no queda saldo, los traslados pendientes pasan a "pagado". Devuelve los ids que cambiaron. */
export async function recalcularEstadoPago(db: D1Database, reservaId: number): Promise<number[]> {
  const r = await resumenPagos(db, reservaId);
  if (!r || r.total <= 0 || r.saldo > 0.005) return [];
  const marcas = r.ids.map(() => "?").join(",");
  const { results } = await db
    .prepare(
      `SELECT id FROM reserva WHERE id IN (${marcas}) AND estado != 'cancelada' AND estado_pago IN ('pendiente','fallido')`,
    )
    .bind(...r.ids)
    .all<{ id: number }>();
  if (!results.length) return [];
  const cambiar = results.map((x) => x.id);
  await db
    .prepare(
      `UPDATE reserva SET estado_pago = 'pagado', updated_at = datetime('now') WHERE id IN (${cambiar.map(() => "?").join(",")})`,
    )
    .bind(...cambiar)
    .run();
  return cambiar;
}

/** Al anular un cobro: si vuelve a haber saldo, los traslados "pagado" regresan a "pendiente". */
export async function revertirEstadoPago(db: D1Database, reservaId: number): Promise<number[]> {
  const r = await resumenPagos(db, reservaId);
  if (!r || r.saldo <= 0.005) return [];
  const marcas = r.ids.map(() => "?").join(",");
  const { results } = await db
    .prepare(`SELECT id FROM reserva WHERE id IN (${marcas}) AND estado != 'cancelada' AND estado_pago = 'pagado'`)
    .bind(...r.ids)
    .all<{ id: number }>();
  if (!results.length) return [];
  const cambiar = results.map((x) => x.id);
  await db
    .prepare(
      `UPDATE reserva SET estado_pago = 'pendiente', updated_at = datetime('now') WHERE id IN (${cambiar.map(() => "?").join(",")})`,
    )
    .bind(...cambiar)
    .run();
  return cambiar;
}

/** Lo pagado en línea (Stripe/PayPal) de un traslado. null = no hay cobros en línea registrados. */
export async function pagadoEnLinea(db: D1Database, reservaId: number): Promise<number | null> {
  const f = await db
    .prepare(
      `SELECT COUNT(*) AS c, COALESCE(SUM(monto), 0) AS n FROM pago
       WHERE reserva_id = ? AND estado = 'confirmado' AND metodo IN ('stripe','paypal')`,
    )
    .bind(reservaId)
    .first<{ c: number; n: number }>();
  return f && f.c > 0 ? r2(f.n) : null;
}

export type Cobro = {
  metodo: "efectivo" | "terminal" | "transferencia";
  tipo: "total" | "anticipo" | "saldo" | "extra";
  proveedor: "stripe" | "otro" | null;
  monto: number; // equivalente en la moneda de la reserva
  monto_recibido: number;
  moneda_recibida: string;
  referencia: string | null;
  nota: string | null;
};

/** Valida el cuerpo de un cobro manual y calcula el equivalente en la moneda de la reserva. */
export function normalizarCobro(
  b: Record<string, unknown>,
  ctx: { moneda: string; saldo: number; pagado: number },
): { ok: true; v: Cobro } | { ok: false; error: string } {
  const falla = (error: string) => ({ ok: false as const, error });
  const metodo = String(b.metodo ?? "");
  if (!["efectivo", "terminal", "transferencia"].includes(metodo))
    return falla("metodo: efectivo, terminal o transferencia");
  const monedaRec = String(b.moneda_recibida ?? ctx.moneda).toUpperCase();
  if (!MONEDAS.includes(monedaRec)) return falla("moneda_recibida: USD, MXN o CAD");
  const recibido = Number(b.monto_recibido);
  if (!(recibido > 0) || recibido > 10_000_000) return falla("monto_recibido: indica un monto mayor a 0");

  let monto: number;
  if (monedaRec === ctx.moneda) monto = r2(recibido);
  else {
    const calculado = convertir(recibido, monedaRec, ctx.moneda);
    const indicado = b.monto === undefined || b.monto === null || b.monto === "" ? NaN : Number(b.monto);
    monto = Number.isFinite(indicado) && indicado > 0 ? r2(indicado) : calculado;
    // Protección contra un tipo de cambio mal escrito: más de 25 % de diferencia con Configuración.
    if (calculado > 0 && Math.abs(monto / calculado - 1) > 0.25)
      return falla(
        `El equivalente (${monto} ${ctx.moneda}) no coincide con el tipo de cambio de Configuración (≈ ${calculado} ${ctx.moneda}). Revísalo.`,
      );
  }
  if (!(monto > 0)) return falla("monto: inválido");
  if (monto > ctx.saldo + 0.5)
    return falla(
      `El cobro (${monto} ${ctx.moneda}) excede el saldo pendiente (${r2(ctx.saldo)} ${ctx.moneda}). Registra solo el saldo y anota la diferencia.`,
    );

  const t = String(b.tipo ?? "");
  const tipo = (["total", "anticipo", "saldo", "extra"].includes(t)
    ? t
    : ctx.pagado > 0
      ? "saldo"
      : monto >= ctx.saldo - 0.01
        ? "total"
        : "anticipo") as Cobro["tipo"];
  return {
    ok: true,
    v: {
      metodo: metodo as Cobro["metodo"],
      tipo,
      proveedor: metodo === "terminal" ? (b.proveedor === "stripe" ? "stripe" : "otro") : null,
      monto,
      monto_recibido: r2(recibido),
      moneda_recibida: monedaRec,
      referencia: String(b.referencia ?? "").trim().slice(0, 60) || null,
      nota: String(b.nota ?? "").trim().slice(0, 200) || null,
    },
  };
}