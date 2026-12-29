-- Correos alternativos de un cliente (se llenan al fusionar duplicados).
CREATE TABLE cliente_correo (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  cliente_id INTEGER NOT NULL REFERENCES cliente(id) ON DELETE CASCADE,
  email      TEXT    NOT NULL UNIQUE,
  created_at TEXT    NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_cliente_correo_cliente ON cliente_correo(cliente_id);