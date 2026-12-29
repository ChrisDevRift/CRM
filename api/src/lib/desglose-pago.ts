// api/src/lib/desglose-pago.ts
// Desglose del cobro para el panel. Misma regla que el voucher (voucher-datos.ts, que no se toca):
// las filas deben sumar el monto; si el equipo lo editó a mano, el servicio se calcula como lo que resta.
import { COLS_EXTRAS, partidasSillas, type ExtrasFila } from "./extras";

const PRECIO_PARADA: Record<string, number> = { USD: 25, MXN: 500, CAD: 40 }; // mantener igual que voucher-datos.ts
const r2 = (n: number) => Math.round(n * 100) / 100;

export type LineaPago = {
  tipo: "servicio" | "descuento" | "paradas" | "silla" | "item";
  etiqueta: string;
  monto: number; // el descuento va en negativo
};

export type DesglosePago = {
  moneda: string;
  total: number;
  lineas: LineaPago[];
  ajustado: boolean; // el monto se editó a mano: cupón y paradas no se pueden desglosar con certeza
  metodo_pago: string | null;
  estado_pago: string;
  referencia: string | null;
  reembolsado: number | null;
  total_grupo: number | null; // total de la reserva completa si es multi-stop
  tramos_total: number | null;
};

type Fila = ExtrasFila & {
  monto: number;
  moneda: string;
  precio_servicio: number | null;
  descuento_pct: number | null;
  paradas_ida: number;
  paradas_regreso: number;
  cupon_codigo: string | null;
  metodo_pago: string | null;
  estado_pago: string;
  referencia_pago_externa: string | null;
  monto_reembolsado: number | null;
  precio_total_reserva: number | null;
  tramos_total: number | null;
};

export async function desglosePago(
  db: D1Database,
  reservaId: number,
): Promise<DesglosePago | null> {
  const r = await db
    .prepare(
      `SELECT monto, moneda, precio_servicio, descuento_pct, paradas_ida, paradas_regreso, cupon_codigo,
              metodo_pago, estado_pago, referencia_pago_externa, monto_reembolsado,
              precio_total_reserva, tramos_total, ${COLS_EXTRAS}
       FROM reserva r WHERE id = ?`,
    )
    .bind(reservaId)
    .first<Fila>();
  if (!r) return null;

  const { results: partidas } = await db
    .prepare(
      "SELECT nombre, cantidad, subtotal FROM reserva_item WHERE reserva_id = ? ORDER BY id",
    )
    .bind(reservaId)
    .all<{ nombre: string; cantidad: number; subtotal: number }>();

  const moneda = ["USD", "MXN", "CAD"].includes(r.moneda) ? r.moneda : "USD";
  const total = Number(r.monto) || 0;
  const nParadas = (r.paradas_ida || 0) + (r.paradas_regreso || 0);
  const costoParadas = nParadas * PRECIO_PARADA[moneda];
  const sillas = partidasSillas(r);
  const costoSillas = Number(r.precio_sillas) || 0;
  const sumItems = partidas.reduce((a, i) => a + (Number(i.subtotal) || 0), costoSillas);

  let servicio = r.precio_servicio ?? Math.max(0, total - costoParadas - sumItems);
  let pct = r.cupon_codigo ? (r.descuento_pct ?? 0) : 0;
  let ajustado = false;
  if (Math.abs(servicio + costoParadas + sumItems - total) > 0.5) {
    servicio = Math.max(0, total - costoParadas - sumItems);
    pct = 0;
    ajustado = true;
  }

  const lineas: LineaPago[] = [];
  // precio_servicio ya viene con el descuento aplicado: la tarifa de lista se reconstruye con el porcentaje.
  if (pct > 0 && pct < 100) {
    const lista = r2(servicio / (1 - pct / 100));
    lineas.push({ tipo: "servicio", etiqueta: "Servicio (tarifa)", monto: lista });
    lineas.push({
      tipo: "descuento",
      etiqueta: `Cupón ${r.cupon_codigo} (−${pct}%)`,
      monto: -r2(lista - servicio),
    });
  } else {
    lineas.push({ tipo: "servicio", etiqueta: "Servicio", monto: r2(servicio) });
  }
  if (nParadas > 0)
    lineas.push({
      tipo: "paradas",
      etiqueta: `Paradas extra (${nParadas})`,
      monto: r2(costoParadas),
    });
  for (const s of sillas)
    lineas.push({
      tipo: "silla",
      etiqueta: `${s.cantidad} × ${s.nombre}`,
      monto: s.subtotal,
    });
  for (const p of partidas)
    lineas.push({
      tipo: "item",
      etiqueta: `${p.cantidad} × ${p.nombre}`,
      monto: r2(Number(p.subtotal) || 0),
    });

  return {
    moneda,
    total: r2(total),
    lineas,
    ajustado,
    metodo_pago: r.metodo_pago,
    estado_pago: r.estado_pago,
    referencia: r.referencia_pago_externa,
    reembolsado: r.monto_reembolsado,
    total_grupo: r.precio_total_reserva,
    tramos_total: r.tramos_total,
  };
}