-- Cupones administrados desde el CRM: reglas de dónde se muestran y dónde se aceptan.
ALTER TABLE cupon ADD COLUMN notas TEXT;

CREATE TABLE cupon_regla (
  id        INTEGER PRIMARY KEY AUTOINCREMENT,
  cupon_id  INTEGER NOT NULL REFERENCES cupon(id) ON DELETE CASCADE,
  accion    TEXT NOT NULL CHECK (accion IN ('muestra','acepta')),
  tipo      TEXT NOT NULL CHECK (tipo IN ('todas','ancla','ruta')),
  ancla_a   INTEGER REFERENCES ancla(id),
  ancla_b   INTEGER REFERENCES ancla(id),
  CHECK ((tipo = 'todas' AND ancla_a IS NULL     AND ancla_b IS NULL)
      OR (tipo = 'ancla' AND ancla_a IS NOT NULL AND ancla_b IS NULL)
      OR (tipo = 'ruta'  AND ancla_a IS NOT NULL AND ancla_b IS NOT NULL))
);
CREATE INDEX idx_cupon_regla_cupon ON cupon_regla(cupon_id);
CREATE INDEX idx_reserva_cupon ON reserva(cupon_codigo COLLATE NOCASE);

-- Semilla: los cupones que hoy viven en VALID_COUPONS (códigos en mayúsculas).
-- Revisa si SEP15 sigue vigente; si no, bórralo de aquí o desactívalo luego en el panel.
INSERT OR IGNORE INTO cupon (codigo, descuento_pct) VALUES
  ('LTR-10', 10), ('LTR10', 10), ('COURTESY20', 20), ('SEP15', 15), ('MITTAL17', 12);

INSERT INTO cupon_regla (cupon_id, accion, tipo)
  SELECT id, 'acepta', 'todas' FROM cupon
  WHERE codigo IN ('LTR-10','LTR10','COURTESY20','SEP15','MITTAL17');

INSERT INTO cupon_regla (cupon_id, accion, tipo)
  SELECT id, 'muestra', 'todas' FROM cupon WHERE codigo = 'LTR-10';