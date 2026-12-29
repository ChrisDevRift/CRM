-- Subfase 4.5: desglose del precio para regenerar el voucher (descuento_pct ya existe desde la 0001).
ALTER TABLE reserva ADD COLUMN precio_servicio REAL;
ALTER TABLE reserva ADD COLUMN paradas_ida INTEGER NOT NULL DEFAULT 0;
ALTER TABLE reserva ADD COLUMN paradas_regreso INTEGER NOT NULL DEFAULT 0;
ALTER TABLE reserva ADD COLUMN notas_cliente TEXT;