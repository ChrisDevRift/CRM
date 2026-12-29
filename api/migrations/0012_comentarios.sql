-- Fase 4.3: comentarios verificados (uno por reserva).

CREATE TABLE comentario (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  reserva_id      INTEGER NOT NULL UNIQUE REFERENCES reserva(id) ON DELETE CASCADE,
  cliente_id      INTEGER REFERENCES cliente(id),
  token           TEXT NOT NULL UNIQUE,   -- el enlace personal del correo
  estado          TEXT NOT NULL DEFAULT 'solicitado'
                    CHECK (estado IN ('solicitado','recibido','aprobado','rechazado','oculto')),
  calificacion    INTEGER CHECK (calificacion IS NULL OR calificacion BETWEEN 1 AND 5),
  texto           TEXT,
  nombre_mostrado TEXT,
  consentimiento  INTEGER NOT NULL DEFAULT 0 CHECK (consentimiento IN (0,1)),
  idioma          TEXT NOT NULL DEFAULT 'es' CHECK (idioma IN ('es','en')),
  respondido_at   TEXT,
  moderado_por    INTEGER REFERENCES usuario(id),
  moderado_at     TEXT,
  created_at      TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_comentario_estado ON comentario(estado, respondido_at);