-- Tarifa (Economy / Premium), sillas para niños y bebidas de cortesía, como datos propios de cada traslado.
-- tarifa NULL = reserva anterior a las tarifas (o servicio personalizado).
ALTER TABLE reserva ADD COLUMN tarifa TEXT CHECK (tarifa IN ('economy','premium'));
ALTER TABLE reserva ADD COLUMN sillas_bebe INTEGER NOT NULL DEFAULT 0;
ALTER TABLE reserva ADD COLUMN sillas_nino INTEGER NOT NULL DEFAULT 0;
ALTER TABLE reserva ADD COLUMN sillas_booster INTEGER NOT NULL DEFAULT 0;
-- Lo que se cobró por TODAS las sillas del traslado, en la moneda de la reserva.
ALTER TABLE reserva ADD COLUMN precio_sillas REAL NOT NULL DEFAULT 0;
ALTER TABLE reserva ADD COLUMN bebidas_agua INTEGER NOT NULL DEFAULT 0;
ALTER TABLE reserva ADD COLUMN bebidas_refresco INTEGER NOT NULL DEFAULT 0;
ALTER TABLE reserva ADD COLUMN bebidas_cerveza INTEGER NOT NULL DEFAULT 0;
