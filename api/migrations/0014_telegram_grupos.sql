-- Fase 5: grupos de Telegram autorizados, sus temas y las alertas ya enviadas.

CREATE TABLE telegram_grupo (
  chat_id        TEXT PRIMARY KEY,
  nombre         TEXT,
  perfil         TEXT NOT NULL CHECK (perfil IN ('administracion', 'operacion')),
  autorizado_por INTEGER REFERENCES usuario(id),
  autorizado_at  TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Qué categoría de alerta llega a qué tema. thread_id = 0 significa "el chat general del grupo".
CREATE TABLE telegram_tema (
  chat_id   TEXT NOT NULL REFERENCES telegram_grupo(chat_id) ON DELETE CASCADE,
  categoria TEXT NOT NULL,
  thread_id INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (chat_id, categoria)
);

-- Evita repetir una alerta: una fila por alerta y destino.
CREATE TABLE telegram_alerta (
  clave      TEXT PRIMARY KEY,
  enviada_at TEXT NOT NULL DEFAULT (datetime('now'))
);