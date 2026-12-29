CREATE TABLE reserva_grupo (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  codigo     TEXT NOT NULL UNIQUE,
  cliente_id INTEGER NOT NULL REFERENCES cliente(id),
  moneda     TEXT NOT NULL DEFAULT 'USD',
  fuente     TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_grupo_cliente ON reserva_grupo(cliente_id);

ALTER TABLE reserva ADD COLUMN grupo_id INTEGER REFERENCES reserva_grupo(id);
ALTER TABLE pago    ADD COLUMN grupo_id INTEGER REFERENCES reserva_grupo(id);
CREATE INDEX idx_reserva_grupo ON reserva(grupo_id);
CREATE INDEX idx_pago_grupo    ON pago(grupo_id);

-- Lo que ya existe: un grupo por cada reserva sencilla y uno por cada multi-ruta
INSERT INTO reserva_grupo (codigo, cliente_id, moneda, fuente, created_at)
SELECT COALESCE(reserva_padre, codigo), MIN(cliente_id), MIN(moneda), MIN(fuente), MIN(created_at)
FROM reserva GROUP BY COALESCE(reserva_padre, codigo);

UPDATE reserva SET grupo_id =
  (SELECT g.id FROM reserva_grupo g WHERE g.codigo = COALESCE(reserva.reserva_padre, reserva.codigo));
UPDATE pago SET grupo_id =
  (SELECT r.grupo_id FROM reserva r WHERE r.id = pago.reserva_id);

-- Lo nuevo: cada reserva y cada pago quedan enlazados solos
CREATE TRIGGER trg_reserva_grupo AFTER INSERT ON reserva WHEN NEW.grupo_id IS NULL
BEGIN
  INSERT OR IGNORE INTO reserva_grupo (codigo, cliente_id, moneda, fuente, created_at)
  VALUES (COALESCE(NEW.reserva_padre, NEW.codigo), NEW.cliente_id, NEW.moneda, NEW.fuente, NEW.created_at);
  UPDATE reserva SET grupo_id =
    (SELECT id FROM reserva_grupo WHERE codigo = COALESCE(NEW.reserva_padre, NEW.codigo))
  WHERE id = NEW.id;
END;

CREATE TRIGGER trg_pago_grupo AFTER INSERT ON pago WHEN NEW.grupo_id IS NULL
BEGIN
  UPDATE pago SET grupo_id = (SELECT grupo_id FROM reserva WHERE id = NEW.reserva_id)
  WHERE id = NEW.id;
END;