// api/src/lib/tablas-operativas.ts
// Única lista de las tablas con datos operativos, en orden de borrado (de hijas a padres, por las claves foráneas).
// La usa /mantenimiento; `npm run verificar-reset` comprueba que scripts/reset-datos.sql coincida.
// Sin imports: ese script la carga directamente con Node.
export const TABLAS_OPERATIVAS = [
  // Avisos
  "telegram_alerta",
  "log_notificacion",
  "notificacion",
  // Lo que cuelga de cada reserva
  "comentario",
  "movimiento_inventario",
  "reserva_item",
  "asignacion",
  "reserva_evento",
  // Dinero (el reparto y los reembolsos apuntan al pago)
  "pago_aplicacion",
  "reembolso",
  "reembolso_stripe",
  "pago",
  // Reservas y grupos
  "reserva",
  "reserva_grupo",
  // Clientes
  "cliente_correo",
  "cliente_telefono",
  "cliente_evento",
  "cliente",
  // Choferes y unidades
  "chofer",
  "unidad",
] as const;

export type TablaOperativa = (typeof TABLAS_OPERATIVAS)[number];
