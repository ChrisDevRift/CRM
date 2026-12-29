// api/src/lib/candado-precio.ts
// Única regla que decide si se puede cambiar el precio de un traslado (o algo que lo afecta).
// Toda ruta que escriba reserva.monto o un precio derivado pasa por aquí.
import type { UsuarioSesion } from "./auth";
import { esAdmin } from "./roles";
import { r2, resumenPagos } from "./pagos";

/** Con la reserva pagada por completo, estos campos solo los cambia un admin y con motivo. */
export const CAMPOS_PRECIO = [
  "zona_origen_id",
  "zona_destino_id",
  "vehiculo_id",
  "vehiculos",
  "paradas_ida",
  "paradas_regreso",
  "tarifa",
  "sillas_bebe",
  "sillas_nino",
  "sillas_booster",
  "precio_sillas", // derivado: no se edita directo, pero cambia con el tipo de viaje
  "monto",
  "moneda",
  "cupon_codigo",
];

export type EstadoCobro = {
  pagado_completo: boolean;
  tiene_pagos: boolean; // cobros confirmados o un enlace pendiente (se puede pagar en cualquier momento)
};

/**
 * El candado es de TODA la reserva (grupo): si está pagada por completo, todos sus traslados quedan protegidos.
 * Los traslados cancelados no suman a lo que se debe, y lo retenido por ellos no cuenta como pago de los demás.
 *
 * Provisional: hoy un pago no pertenece a un traslado concreto. Por eso, si un admin sube el precio de uno,
 * el grupo vuelve a tener saldo y se abre el candado de todos. La solución definitiva (pago asignado a un
 * traslado) llega en la fase del enlace de diferencia.
 */
export async function estadoCobro(
  db: D1Database,
  reservaId: number,
): Promise<EstadoCobro> {
  const s = await resumenPagos(db, reservaId);
  if (!s) return { pagado_completo: false, tiene_pagos: false };
  const p = await db
    .prepare(
      `SELECT 1 AS si FROM pago WHERE estado IN ('confirmado','pendiente')
       AND reserva_id IN (${s.ids.map(() => "?").join(",")}) LIMIT 1`,
    )
    .bind(...s.ids)
    .first();
  return {
    pagado_completo: r2(s.pagado - s.reembolsado) > 0 && s.saldo <= 0.01,
    tiene_pagos: !!p,
  };
}

/** `motivo` viene con texto solo cuando era obligatorio: hay que guardarlo en reserva_evento. */
export type Veredicto =
  | { ok: true; motivo: string }
  | { ok: false; status: 400 | 403; error: string };

/** `campos`: columnas que de verdad cambian (no las que solo llegaron en el cuerpo). */
export async function validarCambioPrecio(
  db: D1Database,
  p: {
    reservaId: number;
    usuario: UsuarioSesion;
    campos: string[];
    motivo: unknown;
  },
): Promise<Veredicto> {
  if (!p.campos.some((k) => CAMPOS_PRECIO.includes(k)))
    return { ok: true, motivo: "" };
  const { pagado_completo, tiene_pagos } = await estadoCobro(db, p.reservaId);
  if (tiene_pagos && p.campos.includes("moneda"))
    return {
      ok: false,
      status: 400,
      error:
        "No se puede cambiar la moneda de una reserva con pagos. Cancela el traslado y crea uno nuevo.",
    };
  if (!pagado_completo) return { ok: true, motivo: "" };
  if (!esAdmin(p.usuario))
    return {
      ok: false,
      status: 403,
      error:
        "Este traslado ya está pagado. Solo un administrador puede cambiar ruta, vehículo, paradas o precio.",
    };
  const motivo = typeof p.motivo === "string" ? p.motivo.trim() : "";
  if (motivo.length < 5)
    return { ok: false, status: 400, error: "Indica el motivo del cambio" };
  if (motivo.length > 500)
    return { ok: false, status: 400, error: "motivo: máximo 500 caracteres" };
  return { ok: true, motivo };
}
