// api/src/lib/moneda.ts
// Regla de conversión del negocio: MXN = USD × tasa y CAD = MXN ÷ tasa. Las tasas se editan
// en Configuración (moneda.mxn_por_usd y moneda.mxn_por_cad). Solo para productos y reportes.
import { cfgNum } from "./config";

export const mxnPorUsd = () => cfgNum("moneda.mxn_por_usd");
export const mxnPorCad = () => cfgNum("moneda.mxn_por_cad");

export function montoEnUsd(monto: number, moneda: string): number {
  if (moneda === "MXN") return monto / mxnPorUsd();
  if (moneda === "CAD") return (monto * mxnPorCad()) / mxnPorUsd();
  return monto; // USD
}

/** La misma conversión como fragmento SQL (usa el alias r de la tabla reserva). Las tasas son números validados. */
export function sqlMontoUsd(): string {
  const usd = mxnPorUsd();
  const cad = mxnPorCad();
  return `CASE r.moneda
    WHEN 'MXN' THEN r.monto / ${usd}
    WHEN 'CAD' THEN r.monto * ${cad} / ${usd}
    ELSE r.monto END`;
}
