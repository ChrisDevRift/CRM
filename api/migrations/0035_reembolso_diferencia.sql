-- Fase S3: devolución de la diferencia. Cómo se devolvió la parte manual y su nota.
-- Aplicar DESPUÉS de la 0034 y ANTES de publicar el código que la usa. No cambia datos existentes.
ALTER TABLE reembolso ADD COLUMN metodo TEXT
  CHECK (metodo IS NULL OR metodo IN ('stripe','efectivo','transferencia','terminal')); -- NULL = anterior a S3 o cancelación
ALTER TABLE reembolso ADD COLUMN nota TEXT;
-- El aviso de Stripe reconoce por este identificador los reembolsos que hizo el CRM.
CREATE INDEX idx_reembolso_stripe_id ON reembolso(stripe_refund_id) WHERE stripe_refund_id IS NOT NULL;
