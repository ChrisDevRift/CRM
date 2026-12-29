-- Fase 4.1: capa común de notificaciones (cola y registro a la vez).
-- log_notificacion (0001) no se usa y se deja intacta.

CREATE TABLE notificacion (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  reserva_id        INTEGER REFERENCES reserva(id) ON DELETE CASCADE,
  evento            TEXT NOT NULL,  -- reserva_recibida | cotizacion_recibida | aviso_reserva | aviso_cotizacion
  canal             TEXT NOT NULL DEFAULT 'email' CHECK (canal IN ('email','whatsapp','telegram')),
  destinatario_tipo TEXT NOT NULL CHECK (destinatario_tipo IN ('cliente','interno')),
  destinatario      TEXT NOT NULL,
  estado            TEXT NOT NULL DEFAULT 'pendiente'
                      CHECK (estado IN ('pendiente','enviando','enviado','fallido','cancelado')),
  programada_para   TEXT NOT NULL DEFAULT (datetime('now')),
  intentos          INTEGER NOT NULL DEFAULT 0,
  reclamada_at      TEXT,
  ultimo_error      TEXT,
  proveedor_id      TEXT,
  incluyo_voucher   INTEGER NOT NULL DEFAULT 0,
  asunto            TEXT,
  created_at        TEXT NOT NULL DEFAULT (datetime('now')),
  enviado_at        TEXT
);

-- Un evento por reserva, canal y destinatario: reenviar una reserva nunca duplica correos.
CREATE UNIQUE INDEX idx_notificacion_unica
  ON notificacion(reserva_id, evento, canal, destinatario_tipo) WHERE reserva_id IS NOT NULL;
CREATE INDEX idx_notificacion_cola ON notificacion(estado, programada_para);
CREATE INDEX idx_notificacion_reserva ON notificacion(reserva_id);