-- Reservas de varios traslados (multi-stop, modo split): un servicio por fila, agrupados por reserva_padre.
ALTER TABLE reserva ADD COLUMN reserva_padre TEXT;
ALTER TABLE reserva ADD COLUMN tramo_indice INTEGER;
ALTER TABLE reserva ADD COLUMN tramos_total INTEGER;
ALTER TABLE reserva ADD COLUMN precio_total_reserva REAL;
-- 1 = el cliente cambió el origen y/o destino de la landing (el código lleva el marcador 0)
ALTER TABLE reserva ADD COLUMN landing_modificada INTEGER NOT NULL DEFAULT 0;
CREATE INDEX idx_reserva_padre ON reserva(reserva_padre) WHERE reserva_padre IS NOT NULL;

-- Cupones que solo valen en reservas con al menos N traslados.
ALTER TABLE cupon ADD COLUMN min_tramos INTEGER;