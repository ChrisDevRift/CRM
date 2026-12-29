-- Libro de reembolsos: cada devolución, de qué cobro salió y a qué traslado corresponde
CREATE TABLE reembolso (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  grupo_id         INTEGER NOT NULL REFERENCES reserva_grupo(id),
  reserva_id       INTEGER NOT NULL REFERENCES reserva(id) ON DELETE CASCADE,
  pago_id          INTEGER REFERENCES pago(id),
  monto            REAL NOT NULL CHECK (monto > 0),
  moneda           TEXT NOT NULL,
  via              TEXT NOT NULL CHECK (via IN ('stripe','registro')),
  stripe_refund_id TEXT,
  motivo           TEXT,
  created_by       INTEGER,
  created_at       TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_reembolso_grupo ON reembolso(grupo_id);
CREATE INDEX idx_reembolso_pago  ON reembolso(pago_id);

-- Lo cobrado de un traslado cancelado que NO se devolvió
ALTER TABLE reserva ADD COLUMN monto_retenido REAL NOT NULL DEFAULT 0;

-- Lo que ya existe: reembolsos y retenidos de traslados cancelados
INSERT INTO reembolso (grupo_id, reserva_id, monto, moneda, via, motivo)
SELECT grupo_id, id, monto_reembolsado, moneda, 'registro', 'migración'
FROM reserva WHERE COALESCE(monto_reembolsado, 0) > 0;

UPDATE reserva SET monto_retenido = MAX(0, monto - COALESCE(monto_reembolsado, 0))
WHERE estado = 'cancelada' AND estado_pago IN ('pagado', 'reembolsado');