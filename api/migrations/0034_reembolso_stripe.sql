-- Fase S2: reembolsos hechos directamente en Stripe. Una fila por aviso; Stripe manda el acumulado del cobro
-- (`total`), así que (cobro, total) identifica cada uno y un aviso repetido no se guarda dos veces.
-- Aplicar DESPUÉS de la 0033 y ANTES de publicar el código que la usa.
CREATE TABLE reembolso_stripe (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  grupo_id    INTEGER NOT NULL REFERENCES reserva_grupo(id),
  pago_id     INTEGER REFERENCES pago(id),               -- solo si se pagó con un enlace del CRM
  cobro       TEXT NOT NULL,                             -- ch_… de Stripe
  total       REAL NOT NULL CHECK (total > 0),           -- reembolsado acumulado del cobro
  monto       REAL NOT NULL CHECK (monto > 0),           -- lo nuevo de este aviso
  por_asignar REAL NOT NULL DEFAULT 0 CHECK (por_asignar >= 0), -- falta indicar a qué traslado corresponde
  descartado  REAL NOT NULL DEFAULT 0 CHECK (descartado >= 0),  -- no se registró (ya constaba o pasa de lo cobrado)
  moneda      TEXT NOT NULL,
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (cobro, total)
);
CREATE INDEX idx_reembolso_stripe_grupo ON reembolso_stripe(grupo_id);
CREATE INDEX idx_reembolso_stripe_pendiente ON reembolso_stripe(created_at) WHERE por_asignar > 0;
