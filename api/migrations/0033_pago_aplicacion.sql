-- Fase S1: cada pago queda asignado de forma fija a los traslados que cubre.
-- Así, cambiar después el precio de un traslado no altera lo ya cubierto en los demás.
-- Aplicar ANTES de publicar el código que la usa.
CREATE TABLE pago_aplicacion (
  pago_id    INTEGER NOT NULL REFERENCES pago(id) ON DELETE CASCADE,
  reserva_id INTEGER NOT NULL REFERENCES reserva(id) ON DELETE CASCADE,
  monto      REAL NOT NULL CHECK (monto > 0),   -- en la moneda de la reserva
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (pago_id, reserva_id)
);
CREATE INDEX idx_pago_aplicacion_reserva ON pago_aplicacion(reserva_id);

-- Para qué fue el pago. "diferencia" (fase S2) va completo al traslado de pago.reserva_id.
ALTER TABLE pago ADD COLUMN concepto TEXT
  CHECK (concepto IN ('total','anticipo','saldo','diferencia','otro'));
UPDATE pago SET concepto = CASE tipo WHEN 'extra' THEN 'otro' ELSE tipo END;

-- Por qué se devolvió. "diferencia" es para la fase S3; "otro", para lo hecho directo en Stripe.
ALTER TABLE reembolso ADD COLUMN concepto TEXT NOT NULL DEFAULT 'cancelacion'
  CHECK (concepto IN ('cancelacion','diferencia','otro'));

-- Pagos anteriores que no dejan duda: los de la web (uno por traslado) y los de reservas de un solo traslado.
-- Los demás se quedan sin aplicación y se reparten al leer (repartirSinAplicar, en src/lib/pagos.ts).
INSERT INTO pago_aplicacion (pago_id, reserva_id, monto)
SELECT p.id, p.reserva_id, p.monto
FROM pago p JOIN reserva r ON r.id = p.reserva_id
WHERE p.estado = 'confirmado'
  AND (p.origen IN ('web','migracion')
       OR (SELECT COUNT(*) FROM reserva x WHERE x.grupo_id = r.grupo_id) = 1);
