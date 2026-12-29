// api/src/lib/voucher-datos.ts
// Datos del voucher. El PDF NO se guarda: el navegador lo arma con estos datos (generador del sitio).

export const ESTADOS_CON_VOUCHER = ["nueva", "confirmada", "completada"];

import { cfgTexto } from "./config";
import {
  COLS_EXTRAS,
  totalBebidas,
  totalSillas,
  type ExtrasFila,
} from "./extras";

/** Enlace a la página del voucher del sitio (en español va bajo /es). Lleva solo el identificador personal. */
export function urlVoucher(token: string, idioma: string): string {
  const base = cfgTexto("voucher.sitio_url").replace(/\/+$/, "");
  return `${base}${idioma === "en" ? "" : "/es"}/voucher?t=${token}`;
}

export type DatosVoucher = {
  codigo: string;
  esVenta: true;
  idioma: "es" | "en";
  nombre: string;
  email: string;
  telefono: string;
  vehiculo: string;
  // Tarifa, sillas y bebidas en el formato del generador del sitio (pdf.js y pdf-multi.js)
  tarifa: "ECONOMY" | "PREMIUM" | "";
  sillas: { bebe: number; nino: number; booster: number } | null;
  sillasMonto: number;
  bebidas: { agua: number; refresco: number; cerveza: number } | null;
  origen: string;
  destino: string;
  fecha: string;
  hora: string;
  fechaRegreso: string;
  horaRegreso: string;
  vuelo: string;
  vueloRegreso: string;
  pasajeros: number;
  precio: string;
  precioTotal: string;
  cupon: string;
  cuponDiscount: number;
  extraStop: number;
  extraStopR: number;
  pago: string;
  pagoLabel: string;
  notas: string;
  fechaCreacion: string;
  items: { nombre: string; cantidad: number; subtotal: number }[];
};

type Fila = ExtrasFila & {
  codigo: string;
  idioma: string;
  es_venta: number;
  estado: string;
  metodo_pago: string | null;
  estado_pago: string;
  monto: number;
  moneda: string;
  precio_servicio: number | null;
  descuento_pct: number | null;
  paradas_ida: number;
  paradas_regreso: number;
  cupon_codigo: string | null;
  notas_cliente: string | null;
  origen: string;
  destino: string;
  fecha_servicio: string;
  hora_servicio: string;
  fecha_regreso: string | null;
  hora_regreso: string | null;
  vuelo: string | null;
  vuelo_regreso: string | null;
  pasajeros: number;
  created_at: string;
  vehiculo: string | null;
  nombre: string;
  email: string | null;
  telefono: string | null;
};

const PRECIO_PARADA: Record<string, number> = { USD: 25, MXN: 500, CAD: 40 }; // igual que el generador del sitio

const hora12 = (h: string | null) => {
  const m = /^(\d{2}):(\d{2})$/.exec(h ?? "");
  if (!m) return h ?? "";
  const hh = parseInt(m[1], 10);
  return `${hh % 12 || 12}:${m[2]} ${hh >= 12 ? "PM" : "AM"}`;
};
const dinero = (n: number, moneda: string) =>
  `$${Math.round(n * 100) / 100} ${moneda}`;

/** null si la reserva no tiene voucher (cotización, cancelada o inexistente). */
export async function datosVoucher(
  db: D1Database,
  reservaId: number,
  opts: { pagadoPorEnlace?: boolean } = {},
): Promise<DatosVoucher | null> {
  const r = await db
    .prepare(
      `SELECT r.codigo, r.idioma, r.es_venta, r.estado, r.metodo_pago, r.estado_pago, r.monto, r.moneda,
              r.precio_servicio, r.descuento_pct, r.paradas_ida, r.paradas_regreso, r.cupon_codigo, r.notas_cliente,
              r.origen, r.destino, r.fecha_servicio, r.hora_servicio, r.fecha_regreso, r.hora_regreso,
              r.vuelo, r.vuelo_regreso, r.pasajeros, r.created_at,
              ${COLS_EXTRAS},
              v.label AS vehiculo, c.nombre, c.email, c.telefono
       FROM reserva r JOIN cliente c ON c.id = r.cliente_id LEFT JOIN vehiculo v ON v.id = r.vehiculo_id
       WHERE r.id = ?`,
    )
    .bind(reservaId)
    .first<Fila>();
  if (!r) return null;
  if (opts.pagadoPorEnlace) {
    // Stripe ya confirmó el pago (lo verifica el worker); el webhook puede tardar unos segundos.
    if (r.estado === "cancelada") return null;
  } else if (r.es_venta !== 1 || !ESTADOS_CON_VOUCHER.includes(r.estado)) {
    return null;
  }

  const { results: partidas } = await db
    .prepare(
      "SELECT nombre, cantidad, subtotal FROM reserva_item WHERE reserva_id = ? ORDER BY id",
    )
    .bind(reservaId)
    .all<{ nombre: string; cantidad: number; subtotal: number }>();

  const moneda = ["USD", "MXN", "CAD"].includes(r.moneda) ? r.moneda : "USD";
  const es = r.idioma !== "en";
  const total = Number(r.monto) || 0;
  const items = partidas.map((p) => ({
    nombre: p.nombre,
    cantidad: p.cantidad,
    subtotal: Number(p.subtotal) || 0,
  }));
  const sillasMonto = totalSillas(r) ? Number(r.precio_sillas) || 0 : 0;
  // Lo que se suma al servicio además de las paradas: consumibles y sillas.
  const sumItems = items.reduce((a, i) => a + i.subtotal, 0) + sillasMonto;
  const costoParadas =
    (r.paradas_ida + r.paradas_regreso) * PRECIO_PARADA[moneda];

  // Las filas del voucher deben sumar el total. Si el equipo editó el monto a mano (o falta el desglose),
  // el servicio se calcula como lo que resta y se omite el descuento.
  let servicio =
    r.precio_servicio ?? Math.max(0, total - costoParadas - sumItems);
  let descuento = r.cupon_codigo ? (r.descuento_pct ?? 0) : 0;
  if (Math.abs(servicio + costoParadas + sumItems - total) > 0.5) {
    servicio = Math.max(0, total - costoParadas - sumItems);
    descuento = 0;
  }

  let pago = "";
  let pagoLabel = "";
  if (opts.pagadoPorEnlace) {
    pago = "Stripe Checkout";
    pagoLabel = "Stripe";
  } else if (r.metodo_pago === "efectivo") {
    pago = "Cash on Arrival";
    pagoLabel =
      (es ? "Pagará en efectivo al llegar · " : "Will pay cash on arrival · ") +
      moneda;
  } else if (
    r.estado_pago === "pagado" &&
    (r.metodo_pago === "stripe" || r.metodo_pago === "paypal")
  ) {
    pago = r.metodo_pago === "paypal" ? "PayPal" : "Stripe Checkout";
    pagoLabel = r.metodo_pago === "paypal" ? "PayPal" : "Stripe";
  } // transferencia u otros: no se muestra la fila de pago

  return {
    codigo: r.codigo,
    esVenta: true,
    idioma: es ? "es" : "en",
    nombre: r.nombre,
    email: r.email ?? "",
    telefono: r.telefono ?? "",
    vehiculo: r.vehiculo ?? "",
    tarifa:
      r.tarifa === "premium"
        ? "PREMIUM"
        : r.tarifa === "economy"
          ? "ECONOMY"
          : "",
    sillas: totalSillas(r)
      ? { bebe: r.sillas_bebe, nino: r.sillas_nino, booster: r.sillas_booster }
      : null,
    sillasMonto,
    bebidas: totalBebidas(r)
      ? {
          agua: r.bebidas_agua,
          refresco: r.bebidas_refresco,
          cerveza: r.bebidas_cerveza,
        }
      : null,
    origen: r.origen,
    destino: r.destino,
    fecha: r.fecha_servicio,
    hora: hora12(r.hora_servicio),
    fechaRegreso: r.fecha_regreso ?? "",
    horaRegreso: r.fecha_regreso ? hora12(r.hora_regreso) : "",
    vuelo: r.vuelo ?? "",
    vueloRegreso: r.vuelo_regreso ?? "",
    pasajeros: r.pasajeros,
    precio: dinero(servicio, moneda),
    precioTotal: dinero(total, moneda),
    cupon: r.cupon_codigo ?? "",
    cuponDiscount: descuento,
    extraStop: r.paradas_ida,
    extraStopR: r.paradas_regreso,
    pago,
    pagoLabel,
    notas: r.notas_cliente ?? "",
    fechaCreacion: r.created_at.replace(" ", "T") + "Z",
    items,
  };
}
/** Un traslado como lo espera pdf-multi.js: el vehículo lleva su tarifa y el precio ya incluye paradas y extras. */
type TramoVoucher = DatosVoucher & { paradas: number };
export type DatosVoucherGrupo = DatosVoucher & { tramos?: TramoVoucher[] };

/** Si la reserva es un tramo de varios traslados, devuelve los datos del primero con el código y el total
 *  de la reserva completa, y `tramos` con cada servicio vigente. Una reserva normal no cambia. */
export async function datosVoucherGrupo(
  db: D1Database,
  reservaId: number,
  opts: { pagadoPorEnlace?: boolean } = {},
): Promise<DatosVoucherGrupo | null> {
  const fila = await db
    .prepare("SELECT reserva_padre FROM reserva WHERE id = ?")
    .bind(reservaId)
    .first<{ reserva_padre: string | null }>();
  if (!fila?.reserva_padre) return datosVoucher(db, reservaId, opts);

  const { results } = await db
    .prepare(
      "SELECT id FROM reserva WHERE reserva_padre = ? ORDER BY tramo_indice, id",
    )
    .bind(fila.reserva_padre)
    .all<{ id: number }>();
  const tramos: DatosVoucher[] = [];
  for (const r of results) {
    const d = await datosVoucher(db, r.id, opts); // null si el tramo está cancelado o no es venta
    if (d) tramos.push(d);
  }
  if (!tramos.length) return null;

  const monto = (s: string) => Number(/[\d.]+/.exec(s)?.[0]) || 0;
  const moneda = tramos[0].precioTotal.split(" ").pop() ?? "USD";
  const total = tramos.reduce((a, t) => a + monto(t.precioTotal), 0);
  return {
    ...tramos[0],
    codigo: fila.reserva_padre,
    precioTotal: dinero(total, moneda),
    tramos: tramos.map((t) => ({
      ...t,
      vehiculo:
        t.vehiculo +
        (t.tarifa ? (t.tarifa === "PREMIUM" ? " · Premium" : " · Economy") : ""),
      precio: t.precioTotal,
      paradas: t.extraStop + t.extraStopR,
    })),
  };
}
