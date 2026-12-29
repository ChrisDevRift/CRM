// api/src/lib/items.ts
import { mxnPorUsd, mxnPorCad } from "./moneda";

export type ProductoFila = {
  id: number;
  codigo: string;
  nombre_es: string;
  nombre_en: string;
  precio_usd: number;
  precio_mxn: number | null;
  precio_cad: number | null;
  activo: number;
  cantidad_max: number;
  restringido_edad: number;
  controla_stock: number;
  stock_actual: number;
};

export type Moneda = "USD" | "MXN" | "CAD";

export function monedaValida(m: unknown): Moneda {
  const s = String(m ?? "USD").toUpperCase();
  return s === "MXN" || s === "CAD" ? s : "USD";
}

/**
 * Precio de un producto en una moneda: el fijo si existe; si no, la regla del negocio
 * (MXN = USD × 18.5; CAD = MXN ÷ 11.5). Esta es la ÚNICA fuente de precios de productos.
 */
export function precioEnMoneda(
  p: Pick<ProductoFila, "precio_usd" | "precio_mxn" | "precio_cad">,
  moneda: string,
): number {
  if (moneda === "MXN")
    return p.precio_mxn ?? Math.round(p.precio_usd * mxnPorUsd());
  if (moneda === "CAD")
    return (
      p.precio_cad ?? Math.round((p.precio_usd * mxnPorUsd()) / mxnPorCad())
    );
  return Math.round(p.precio_usd * 100) / 100;
}

/**
 * Guarda los consumibles que vienen en el POST /reservas del worker.
 * Opcional, a prueba de reenvíos (INSERT OR IGNORE) y tolerante: un producto desconocido se guarda
 * igual como línea (con el precio que mande el sitio) para no perder lo que el cliente pidió.
 */
export async function guardarItemsCliente(
  db: D1Database,
  codigoReserva: string,
  moneda: string,
  productos: unknown,
): Promise<void> {
  if (!Array.isArray(productos) || !productos.length) return;
  const reserva = await db
    .prepare("SELECT id FROM reserva WHERE codigo = ?")
    .bind(codigoReserva)
    .first<{ id: number }>();
  if (!reserva) return;

  const mon = monedaValida(moneda);
  const stmts: D1PreparedStatement[] = [];
  for (const it of productos.slice(0, 30) as Record<string, unknown>[]) {
    const codigo = String(it?.codigo ?? "")
      .trim()
      .toUpperCase();
    const cantidad = Number(it?.cantidad);
    if (
      !/^[A-Z0-9-]{2,30}$/.test(codigo) ||
      !Number.isInteger(cantidad) ||
      cantidad < 1 ||
      cantidad > 1000
    )
      continue;

    const p = await db
      .prepare(
        "SELECT id, nombre_es, precio_usd, precio_mxn, precio_cad FROM producto WHERE codigo = ?",
      )
      .bind(codigo)
      .first<
        Pick<
          ProductoFila,
          "id" | "nombre_es" | "precio_usd" | "precio_mxn" | "precio_cad"
        >
      >();

    const conPrecio =
      it?.precio !== undefined && it?.precio !== null && it?.precio !== "";
    const precioPayload = Number(it?.precio);
    const unitario =
      conPrecio && Number.isFinite(precioPayload) && precioPayload >= 0
        ? precioPayload
        : p
          ? precioEnMoneda(p, mon)
          : 0;

    stmts.push(
      db
        .prepare(
          `INSERT OR IGNORE INTO reserva_item
             (reserva_id, producto_id, codigo_producto, nombre, cantidad, precio_unitario, moneda, subtotal, origen)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'cliente')`,
        )
        .bind(
          reserva.id,
          p?.id ?? null,
          codigo,
          p?.nombre_es ?? codigo,
          cantidad,
          unitario,
          mon,
          Math.round(unitario * cantidad * 100) / 100,
        ),
    );
  }
  if (stmts.length) await db.batch(stmts);
}
