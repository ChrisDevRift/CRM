CREATE TABLE IF NOT EXISTS pago (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  reserva_id      INTEGER NOT NULL REFERENCES reserva(id) ON DELETE CASCADE,
  tipo            TEXT NOT NULL CHECK (tipo IN ('total','anticipo','saldo','extra')),
  metodo          TEXT NOT NULL CHECK (metodo IN ('stripe','paypal','efectivo','terminal','transferencia')),
  proveedor       TEXT CHECK (proveedor IS NULL OR proveedor IN ('stripe','otro')),
  origen          TEXT NOT NULL CHECK (origen IN ('web','enlace_crm','manual','migracion')),
  estado          TEXT NOT NULL DEFAULT 'confirmado'
                    CHECK (estado IN ('pendiente','confirmado','vencido','anulado')),
  monto           REAL NOT NULL CHECK (monto > 0),   -- en la moneda de la reserva
  moneda          TEXT NOT NULL,
  monto_recibido  REAL,                              -- lo que se recibió, si fue otra moneda
  moneda_recibida TEXT,
  referencia      TEXT,                              -- cs_… / pi_… / folio de la terminal
  enlace          TEXT,                              -- P2: enlace de pago
  nota            TEXT,
  registrado_por  INTEGER REFERENCES usuario(id),
  created_at      TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_pago_reserva ON pago(reserva_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_pago_referencia
  ON pago(reserva_id, referencia) WHERE referencia IS NOT NULL;

-- Lo que ya estaba pagado: se toma el monto actual de la reserva (marcado como migración)
INSERT INTO pago (reserva_id, tipo, metodo, proveedor, origen, monto, moneda, referencia, nota)
SELECT id, 'total', COALESCE(metodo_pago, 'efectivo'),
       CASE WHEN metodo_pago = 'stripe' THEN 'stripe' END,
       'migracion', monto, moneda,
       CASE WHEN metodo_pago = 'stripe' THEN referencia_pago_externa END,
       'Migrado: se tomó el monto de la reserva'
FROM reserva
WHERE es_venta = 1 AND estado_pago IN ('pagado','reembolsado') AND monto > 0;