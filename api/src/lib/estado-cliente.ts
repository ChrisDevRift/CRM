// api/src/lib/estado-cliente.ts
// Consulta de estado para el cliente: qué datos se le muestran y cómo se verifica quién es.
import { cfgBool, cfgNum } from "./config";
import { generateSessionToken } from "./crypto";
import {
  COLS_EXTRAS,
  SQL_VEHICULO,
  listaBebidas,
  partidasSillas,
  type ExtrasFila,
} from "./extras";

export type VistaCliente = {
  codigo: string;
  estado: string;
  es_venta: number;
  idioma: "es" | "en";
  nombre: string; // solo el primer nombre
  fecha_servicio: string;
  hora_servicio: string;
  fecha_regreso: string | null;
  hora_regreso: string | null;
  origen: string;
  destino: string;
  vehiculo: string | null;
  pasajeros: number;
  vuelo: string | null;
  vuelo_regreso: string | null;
  items: { cantidad: number; nombre: string }[];
  monto: number;
  moneda: string;
  metodo_pago: string | null;
  estado_pago: string;
  tiene_voucher: boolean;
  tramos?: VistaTramo[];
};
export type VistaTramo = {
  codigo: string;
  estado: string;
  fecha_servicio: string;
  hora_servicio: string;
  fecha_regreso: string | null;
  hora_regreso: string | null;
  origen: string;
  destino: string;
  vehiculo: string | null;
  pasajeros: number;
  vuelo: string | null;
  vuelo_regreso: string | null;
  items: { cantidad: number; nombre: string }[];
  monto: number;
  moneda: string;
};
/** Texto para el cliente según el estado: [título, explicación]. */
export const TEXTO_ESTADO: Record<
  "es" | "en",
  Record<string, [string, string]>
> = {
  es: {
    cotizacion_pendiente: [
      "Solicitud recibida",
      "Recibimos tu solicitud de cotización. Un asesor te contactará a la brevedad con el mejor precio para tu servicio.",
    ],
    cotizacion_respondida: [
      "Cotización enviada",
      "Ya respondimos tu cotización. Revisa tu correo o tu WhatsApp; si tienes dudas, escríbenos.",
    ],
    nueva: [
      "Reserva recibida",
      "Recibimos tu reserva. Un asesor la revisará y te enviará los detalles de tu servicio, como el punto de encuentro.",
    ],
    confirmada: [
      "Reserva confirmada",
      "Tu reserva está confirmada. Un asesor te enviará los detalles de tu servicio, como el punto de encuentro.",
    ],
    completada: [
      "Servicio completado",
      "Gracias por viajar con nosotros. ¡Esperamos verte pronto!",
    ],
    cancelada: [
      "Reserva cancelada",
      "Esta reserva está cancelada. Si crees que es un error, escríbenos por WhatsApp.",
    ],
  },
  en: {
    cotizacion_pendiente: [
      "Request received",
      "We received your quote request. One of our advisors will contact you shortly with the best price for your service.",
    ],
    cotizacion_respondida: [
      "Quote sent",
      "We already replied to your quote. Please check your email or WhatsApp; if you have questions, write to us.",
    ],
    nueva: [
      "Booking received",
      "We received your booking. An advisor will review it and send you the details of your service, such as the meeting point.",
    ],
    confirmada: [
      "Booking confirmed",
      "Your booking is confirmed. One of our advisors will send you the details of your service, such as the meeting point.",
    ],
    completada: [
      "Service completed",
      "Thank you for traveling with us. We hope to see you again soon!",
    ],
    cancelada: [
      "Booking cancelled",
      "This booking is cancelled. If you think this is a mistake, please write to us on WhatsApp.",
    ],
  },
};

type Fila = ExtrasFila & {
  id: number;
  codigo: string;
  estado: string;
  es_venta: number;
  idioma: string;
  fecha_servicio: string;
  hora_servicio: string;
  fecha_regreso: string | null;
  hora_regreso: string | null;
  origen: string;
  destino: string;
  vehiculo: string | null;
  pasajeros: number;
  vuelo: string | null;
  vuelo_regreso: string | null;
  monto: number;
  moneda: string;
  metodo_pago: string | null;
  estado_pago: string;
  voucher_pdf_key: string | null;
  nombre: string;
  email: string | null;
  telefono: string | null;
  reserva_padre: string | null;
  tramo_indice: number | null;
};

const SELECT = `SELECT r.id, r.codigo, r.estado, r.es_venta, r.idioma, r.fecha_servicio, r.hora_servicio, r.fecha_regreso,
    r.hora_regreso, r.origen, r.destino, ${SQL_VEHICULO} AS vehiculo, r.pasajeros, r.vuelo, r.vuelo_regreso, r.monto, r.moneda,
    r.metodo_pago, r.estado_pago, r.voucher_pdf_key, r.reserva_padre, r.tramo_indice, ${COLS_EXTRAS}, c.nombre, c.email, c.telefono
  FROM reserva r JOIN cliente c ON c.id = r.cliente_id LEFT JOIN vehiculo v ON v.id = r.vehiculo_id`;

/** 'LTR-ABC123', 'ltr-abc123' o 'ABC123' → 'LTR-ABC123'. null si no parece un código. */
export function normalizarCodigo(raw: string): string | null {
  const c = raw.toUpperCase().replace(/[^A-Z0-9-]/g, "");
  if (/^[A-Z0-9]{6}$/.test(c)) return `LTR-${c}`;
  return /^[A-Z0-9][A-Z0-9-]{3,29}$/.test(c) ? c : null;
}

/** El correo debe coincidir exacto; el teléfono, en sus últimos dígitos (hasta 10, mínimo 7). */
function coincideContacto(
  contacto: string,
  email: string | null,
  telefono: string | null,
): boolean {
  const c = contacto.trim().toLowerCase();
  if (!c) return false;
  if (c.includes("@")) return !!email && email.toLowerCase() === c;
  const dig = c.replace(/\D/g, "");
  const tel = (telefono ?? "").replace(/\D/g, "");
  const n = Math.min(dig.length, tel.length, 10);
  return n >= 7 && dig.slice(-n) === tel.slice(-n);
}

function ultimaFecha(f: Fila): string {
  return f.fecha_regreso && f.fecha_regreso > f.fecha_servicio
    ? f.fecha_regreso
    : f.fecha_servicio;
}

/** Ya pasó la vigencia (días después del último servicio del grupo, hora de Cancún). */
function vencida(filas: Fila[]): boolean {
  const ultima = filas.map(ultimaFecha).sort().pop()!;
  const limite = new Date(
    Date.now() - 5 * 3_600_000 - cfgNum("estado.dias_despues") * 86_400_000,
  )
    .toISOString()
    .slice(0, 10);
  return ultima < limite;
}

/** Todos los tramos de la reserva (o la fila sola si no es de varios traslados). */
async function cargarGrupo(db: D1Database, f: Fila): Promise<Fila[]> {
  if (!f.reserva_padre) return [f];
  const { results } = await db
    .prepare(
      `${SELECT} WHERE r.reserva_padre = ? ORDER BY r.tramo_indice, r.id`,
    )
    .bind(f.reserva_padre)
    .all<Fila>();
  return results.length ? results : [f];
}

/** Sillas y bebidas como renglones de "Extras" en la página del cliente. */
function itemsExtras(f: Fila): { cantidad: number; nombre: string }[] {
  const idioma = f.idioma === "en" ? "en" : "es";
  return [
    ...partidasSillas(f, idioma).map(({ cantidad, nombre }) => ({
      cantidad,
      nombre,
    })),
    ...listaBebidas(f, idioma),
  ];
}

async function aVista(db: D1Database, f: Fila): Promise<VistaCliente> {
  const { results: items } = await db
    .prepare(
      "SELECT cantidad, nombre FROM reserva_item WHERE reserva_id = ? ORDER BY id",
    )
    .bind(f.id)
    .all<{ cantidad: number; nombre: string }>();
  return {
    codigo: f.codigo,
    estado: f.estado,
    es_venta: f.es_venta,
    idioma: f.idioma === "en" ? "en" : "es",
    nombre: f.nombre.trim().split(/\s+/)[0] ?? "",
    fecha_servicio: f.fecha_servicio,
    hora_servicio: f.hora_servicio,
    fecha_regreso: f.fecha_regreso,
    hora_regreso: f.hora_regreso,
    origen: f.origen,
    destino: f.destino,
    vehiculo: f.vehiculo,
    pasajeros: f.pasajeros,
    vuelo: f.vuelo,
    vuelo_regreso: f.vuelo_regreso,
    items: [...itemsExtras(f), ...items],
    monto: f.es_venta === 1 ? f.monto : 0, // en cotizaciones no se muestra monto
    moneda: f.moneda,
    metodo_pago: f.metodo_pago,
    estado_pago: f.estado_pago,
    tiene_voucher:
      f.es_venta === 1 &&
      ["nueva", "confirmada", "completada"].includes(f.estado) &&
      cfgBool("voucher.habilitado"),
  };
}
/** Vista del cliente para una reserva de varios traslados: estado y monto de toda la reserva, más cada tramo. */
async function aVistaGrupo(
  db: D1Database,
  filas: Fila[],
): Promise<VistaCliente> {
  const vistas = await Promise.all(filas.map((f) => aVista(db, f)));
  if (!filas[0].reserva_padre || filas.length < 2) return vistas[0];

  const vivas = vistas.filter((v) => v.estado !== "cancelada");
  const base = vivas[0] ?? vistas[0];
  const estado = !vivas.length
    ? "cancelada"
    : vivas.some((v) => v.estado === "nueva")
      ? "nueva"
      : vivas.every((v) => v.estado === "completada")
        ? "completada"
        : "confirmada";
  const sinPagar = vivas.find((v) => v.estado_pago !== "pagado");
  return {
    ...base,
    codigo: filas[0].reserva_padre,
    estado,
    monto: vivas.reduce((a, v) => a + v.monto, 0),
    estado_pago: sinPagar ? sinPagar.estado_pago : "pagado",
    tiene_voucher: vivas.some((v) => v.tiene_voucher),
    tramos: vistas.map((v) => ({
      codigo: v.codigo,
      estado: v.estado,
      fecha_servicio: v.fecha_servicio,
      hora_servicio: v.hora_servicio,
      fecha_regreso: v.fecha_regreso,
      hora_regreso: v.hora_regreso,
      origen: v.origen,
      destino: v.destino,
      vehiculo: v.vehiculo,
      pasajeros: v.pasajeros,
      vuelo: v.vuelo,
      vuelo_regreso: v.vuelo_regreso,
      items: v.items,
      monto: v.monto,
      moneda: v.moneda,
    })),
  };
}
/** Consulta manual: código + correo o teléfono. Cualquier fallo devuelve null (sin decir cuál dato falló). */
export async function consultarPorCodigo(
  db: D1Database,
  codigo: string,
  contacto: string,
): Promise<{ id: number; vista: VistaCliente } | null> {
  // El cliente conoce el código de la reserva completa; en varios traslados cada tramo tiene su sufijo.
  const f = await db
    .prepare(
      `${SELECT} WHERE r.codigo = ?1 OR r.reserva_padre = ?1 ORDER BY r.tramo_indice, r.id LIMIT 1`,
    )
    .bind(codigo)
    .first<Fila>();
  if (!f || !coincideContacto(contacto, f.email, f.telefono)) return null;
  const filas = await cargarGrupo(db, f);
  if (vencida(filas)) return null;
  return { id: f.id, vista: await aVistaGrupo(db, filas) };
}

export async function consultarPorToken(
  db: D1Database,
  token: string,
): Promise<
  | { id: number; vista: VistaCliente; voucher_key: string | null }
  | { vencida: true }
  | null
> {
  if (!/^[a-f0-9]{64}$/.test(token)) return null;
  const f = await db
    .prepare(`${SELECT} WHERE r.estado_token = ?`)
    .bind(token)
    .first<Fila>();
  if (!f) return null;
  const filas = await cargarGrupo(db, f);
  if (vencida(filas)) return { vencida: true };
  return {
    id: f.id,
    vista: await aVistaGrupo(db, filas),
    voucher_key: f.voucher_pdf_key,
  };
}
/** El enlace personal de una reserva: se crea la primera vez y después siempre es el mismo. */
export async function asegurarTokenEstado(
  db: D1Database,
  reservaId: number,
): Promise<string> {
  const ex = await db
    .prepare("SELECT estado_token FROM reserva WHERE id = ?")
    .bind(reservaId)
    .first<{ estado_token: string | null }>();
  if (ex?.estado_token) return ex.estado_token;
  const token = generateSessionToken(); // 64 caracteres hexadecimales aleatorios
  await db
    .prepare(
      "UPDATE reserva SET estado_token = ? WHERE id = ? AND estado_token IS NULL",
    )
    .bind(token, reservaId)
    .run();
  const fila = await db
    .prepare("SELECT estado_token FROM reserva WHERE id = ?")
    .bind(reservaId)
    .first<{ estado_token: string | null }>();
  return fila?.estado_token ?? token;
}
