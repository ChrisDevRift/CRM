-- Fase 5: bot de Telegram del CRM. Un usuario = un chat.

CREATE TABLE telegram_enlace (
  usuario_id       INTEGER PRIMARY KEY REFERENCES usuario(id) ON DELETE CASCADE,
  chat_id          TEXT NOT NULL UNIQUE,
  telegram_usuario TEXT,
  alertas          INTEGER NOT NULL DEFAULT 1 CHECK (alertas IN (0, 1)),  -- para la Parte B
  enlazado_at      TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Códigos de vinculación: un solo uso, vencen a los 10 minutos.
CREATE TABLE telegram_codigo (
  codigo     TEXT PRIMARY KEY,
  usuario_id INTEGER NOT NULL REFERENCES usuario(id) ON DELETE CASCADE,
  expira_at  TEXT NOT NULL
);
CREATE INDEX idx_telegram_codigo_usuario ON telegram_codigo(usuario_id);