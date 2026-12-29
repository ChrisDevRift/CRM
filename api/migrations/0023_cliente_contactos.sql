-- Teléfonos alternos (p. ej. el del duplicado que se fusionó) e historial por cliente.
CREATE TABLE IF NOT EXISTS cliente_telefono (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  cliente_id INTEGER NOT NULL REFERENCES cliente(id) ON DELETE CASCADE,
  telefono   TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_cliente_telefono ON cliente_telefono(telefono);
CREATE INDEX IF NOT EXISTS idx_cliente_telefono_cliente ON cliente_telefono(cliente_id);

CREATE TABLE IF NOT EXISTS cliente_evento (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  cliente_id INTEGER NOT NULL,
  usuario_id INTEGER REFERENCES usuario(id),
  tipo       TEXT NOT NULL,
  detalle    TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_cliente_evento_cliente ON cliente_evento(cliente_id, id);