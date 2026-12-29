ALTER TABLE asignacion ADD COLUMN estado_servicio TEXT NOT NULL DEFAULT 'pendiente'
  CHECK (estado_servicio IN ('pendiente','en_camino','en_sitio','a_bordo','completado','no_show'));
ALTER TABLE asignacion ADD COLUMN estado_at TEXT;

-- Lo que ya estaba completado antes de este cambio
UPDATE asignacion SET estado_servicio = 'completado'
WHERE reserva_id IN (SELECT id FROM reserva WHERE estado = 'completada');