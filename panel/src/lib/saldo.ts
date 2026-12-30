// panel/src/lib/saldo.ts
// Muestra el saldo de un traslado. Los números los calcula la API (saldoTraslado, en api/src/lib/pagos.ts).
import { formatearMonto } from "./labels";

export type Saldo = {
  id: number;
  codigo: string;
  estado: string;
  es_venta: number;
  moneda: string;
  total: number;
  reembolsado: number;
  retenido: number;
  cobrado: number;
  por_cobrar: number;
  a_favor: number;
  sugerido: number; // por_cobrar menos lo que otros traslados de la reserva tienen a favor
};

/** "Falta cobrar X", "A favor del cliente X" o "Al corriente". */
export function textoDiferencia(s: Pick<Saldo, "moneda" | "por_cobrar" | "a_favor">): string {
  if (s.por_cobrar > 0.005) return `Falta cobrar ${formatearMonto(s.por_cobrar, s.moneda)}`;
  if (s.a_favor > 0.005) return `A favor del cliente ${formatearMonto(s.a_favor, s.moneda)}`;
  return "Al corriente";
}

/** Para el aviso que sale después de guardar un cambio de precio. */
export function fraseDiferencia(s: Saldo): string {
  if (s.es_venta !== 1 || s.estado === "cancelada") return "";
  const cobrado = formatearMonto(s.cobrado, s.moneda);
  if (s.por_cobrar > 0.005)
    return (
      `Falta cobrar ${formatearMonto(s.por_cobrar, s.moneda)} de este traslado (cobrado: ${cobrado}).` +
      (s.sugerido < s.por_cobrar - 0.005
        ? ` Con el saldo a favor de los otros traslados, corresponde cobrar ${formatearMonto(s.sugerido, s.moneda)}.`
        : "")
    );
  if (s.a_favor > 0.005)
    return `Quedan ${formatearMonto(s.a_favor, s.moneda)} a favor del cliente en este traslado (cobrado: ${cobrado}).`;
  return "El traslado queda al corriente: lo cobrado coincide con el precio.";
}

/** Tarjeta de saldo: total del traslado, cobrado y diferencia. Solo informa; no cobra ni reembolsa. */
export function pintarSaldo(caja: HTMLElement, s: Saldo | null) {
  caja.replaceChildren();
  caja.hidden = !s || s.es_venta !== 1;
  if (!s || caja.hidden) return;
  const linea = (txt: string, valor: string) => {
    const d = document.createElement("div");
    const a = document.createElement("span");
    a.textContent = txt;
    const b = document.createElement("span");
    b.textContent = valor;
    d.append(a, b);
    caja.append(d);
  };
  linea("Total del traslado", formatearMonto(s.total, s.moneda));
  linea("Cobrado", formatearMonto(s.cobrado, s.moneda));
  if (s.reembolsado > 0.005) linea("Reembolsado", formatearMonto(s.reembolsado, s.moneda));
  if (s.retenido > 0.005) linea("Retenido por cancelación", formatearMonto(s.retenido, s.moneda));
  const p = document.createElement("p");
  p.textContent =
    s.estado === "cancelada" && s.a_favor <= 0.005 ? "Cancelado: nada por cobrar" : textoDiferencia(s);
  p.dataset.tono = s.por_cobrar > 0.005 ? "debe" : s.a_favor > 0.005 ? "favor" : "bien";
  caja.append(p);
}
