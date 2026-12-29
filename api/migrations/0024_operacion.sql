CREATE TABLE IF NOT EXISTS chofer (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  nombre     TEXT NOT NULL,
  telefono   TEXT,
  activo     INTEGER NOT NULL DEFAULT 1 CHECK (activo IN (0,1)),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS unidad (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  nombre      TEXT NOT NULL,
  placas      TEXT,
  vehiculo_id TEXT REFERENCES vehiculo(id),
  activo      INTEGER NOT NULL DEFAULT 1 CHECK (activo IN (0,1)),
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Un vehículo en un tramo de una reserva. El estado del servicio se agregará aquí en D2.
CREATE TABLE IF NOT EXISTS asignacion (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  reserva_id INTEGER NOT NULL REFERENCES reserva(id) ON DELETE CASCADE,
  tramo      TEXT NOT NULL DEFAULT 'ida' CHECK (tramo IN ('ida','regreso')),
  chofer_id  INTEGER REFERENCES chofer(id),
  unidad_id  INTEGER REFERENCES unidad(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_asignacion_reserva ON asignacion(reserva_id);
CREATE INDEX IF NOT EXISTS idx_asignacion_chofer  ON asignacion(chofer_id);
CREATE INDEX IF NOT EXISTS idx_asignacion_unidad  ON asignacion(unidad_id);

-- Cuántos vehículos pide la reserva (el sitio manda "34 × CLASSIC SEDAN").
ALTER TABLE reserva ADD COLUMN vehiculos INTEGER NOT NULL DEFAULT 1;
UPDATE reserva
SET vehiculos = MIN(100, MAX(1, CAST(substr(notas, instr(notas, 'Vehículos: ') + 11) AS INTEGER)))
WHERE notas LIKE '%Vehículos: %';