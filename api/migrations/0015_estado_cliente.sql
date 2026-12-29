-- Fase 6: enlace personal de estado. El identificador se crea la primera vez que hace falta.
ALTER TABLE reserva ADD COLUMN estado_token TEXT;
CREATE UNIQUE INDEX idx_reserva_estado_token ON reserva(estado_token) WHERE estado_token IS NOT NULL;