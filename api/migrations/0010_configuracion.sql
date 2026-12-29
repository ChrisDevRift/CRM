-- Configuración. La base solo guarda lo que alguien cambió; el catálogo (tipo, rango y
-- valor por defecto de cada ajuste) vive en api/src/lib/config.ts.

CREATE TABLE configuracion (
  clave           TEXT PRIMARY KEY,
  valor           TEXT NOT NULL,
  actualizado_por INTEGER REFERENCES usuario(id),
  updated_at      TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE configuracion_historial (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  clave          TEXT NOT NULL,
  valor_anterior TEXT,            -- NULL = valor por defecto
  valor_nuevo    TEXT,            -- NULL = se restableció al valor por defecto
  usuario_id     INTEGER REFERENCES usuario(id),
  created_at     TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_config_historial ON configuracion_historial(clave, id);