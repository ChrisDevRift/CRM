// panel/src/lib/labels.ts
export const ESTADO_LABELS: Record<string, string> = {
  cotizacion_pendiente: "Cotización pendiente",
  cotizacion_respondida: "Cotización respondida",
  nueva: "Nueva",
  confirmada: "Confirmada",
  completada: "Completada",
  cancelada: "Cancelada",
  consumible: "Consumible",
};

export const TIPO_VIAJE_LABELS: Record<string, string> = {
  one_way: "Sencillo",
  round_trip: "Redondo",
  custom: "Personalizado",
};

// Mismas claves que la tabla `vehiculo` en D1 (api/migrations/0001_init.sql).
export const VEHICULO_LABELS: Record<string, string> = {
  sedan: "Classic Sedan",
  van: "Comfort Van",
  luxVip: "Luxury VIP",
  sprinter: "Group Van",
  familyVan: "Family Van",
  custom: "Servicio personalizado",
};

export const ESTADO_PAGO_LABELS: Record<string, string> = {
  no_aplica: "No aplica",
  pendiente: "Pendiente",
  pagado: "Pagado",
  fallido: "Fallido",
  reembolsado: "Reembolsado",
};

// Para qué fue cada pago (pago.concepto).
export const CONCEPTO_LABELS: Record<string, string> = {
  total: "Pago completo",
  anticipo: "Anticipo",
  saldo: "Saldo",
  diferencia: "Diferencia de precio",
  otro: "Otro",
};

export function formatearMonto(n: number, moneda: string): string {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: moneda || "USD",
  }).format(n);
}

export const FUENTE_LABELS: Record<string, string> = {
  web: "Sitio web",
  manual: "Creada a mano",
  importada: "Importada",
  chatbot: "Chatbot",
};

// Nombres legibles de los campos, para mostrar el historial de cambios.
export const CAMPO_LABELS: Record<string, string> = {
  estado: "Estado",
  tipo_viaje: "Tipo de viaje",
  vehiculo_id: "Vehículo",
  origen: "Origen",
  destino: "Destino",
  zona_origen_id: "Zona de origen",
  zona_destino_id: "Zona de destino",
  fecha_servicio: "Fecha",
  hora_servicio: "Hora",
  fecha_regreso: "Fecha de regreso",
  hora_regreso: "Hora de regreso",
  vuelo: "Vuelo",
  vuelo_regreso: "Vuelo de regreso",
  pasajeros: "Pasajeros",
  tarifa: "Tarifa",
  sillas_bebe: "Sillas (bebé 0-1)",
  sillas_nino: "Sillas (niño 1-4)",
  sillas_booster: "Sillas (booster 4+)",
  bebidas_agua: "Bebidas: agua",
  bebidas_refresco: "Bebidas: refresco",
  bebidas_cerveza: "Bebidas: cerveza",
  notas: "Notas internas",
  notas_chofer: "Nota para el chofer",
  monto: "Monto",
  moneda: "Moneda",
  metodo_pago: "Método de pago",
  estado_pago: "Estado del pago",
  cupon_codigo: "Cupón",
  duracion_min: "Duración (min)",
  motivo_cancelacion: "Motivo de cancelación",
  monto_reembolsado: "Monto reembolsado",
  monto_retenido: "Monto retenido",
  motivo: "Motivo",
  reembolso_stripe: "Reembolso en Stripe",
  no_show: "No-show",
};
export const ORIGEN_ITEM_LABELS: Record<string, string> = {
  cliente: "Pedido por el cliente",
  incluido: "Incluido",
  staff: "Agregado por el equipo",
};
// Siempre HH:MM en 24 h, aunque llegue "2:30 PM" de datos viejos.
export function formatearHora(h: string | null | undefined): string {
  const t = String(h ?? "").trim();
  const m = /^(\d{1,2}):(\d{2})(?::\d{2})?\s*([AaPp])?\.?[Mm]?\.?$/.exec(t);
  if (!m) return t || "—";
  let hh = parseInt(m[1], 10);
  const s = (m[3] ?? "").toUpperCase();
  if (s === "P" && hh < 12) hh += 12;
  if (s === "A" && hh === 12) hh = 0;
  return `${String(hh).padStart(2, "0")}:${m[2]}`;
}
