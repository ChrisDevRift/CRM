-- Fase B: acceso con Google, opcional. El usuario lo activa desde su sesión y después se le reconoce por `sub`.

-- No se guarda ningún token de Google.
CREATE TABLE usuario_identidad (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  usuario_id   INTEGER NOT NULL REFERENCES usuario(id) ON DELETE CASCADE,
  proveedor    TEXT NOT NULL DEFAULT 'google' CHECK (proveedor IN ('google')),
  sub          TEXT NOT NULL,   -- identificador estable de la cuenta de Google
  email_google TEXT NOT NULL,   -- en minúsculas; al vincular es igual al correo del usuario
  vinculado_en TEXT NOT NULL DEFAULT (datetime('now')),
  ultimo_uso   TEXT,
  UNIQUE (proveedor, sub),
  UNIQUE (usuario_id, proveedor)
);

-- Intentos en curso: un solo uso, vencen a los 10 minutos. Los vencidos se borran al iniciar otro.
CREATE TABLE oauth_estado (
  id            TEXT PRIMARY KEY,   -- aleatorio: es el `state` que viaja a Google y el valor de la cookie
  modo          TEXT NOT NULL CHECK (modo IN ('login', 'vincular')),
  usuario_id    INTEGER REFERENCES usuario(id) ON DELETE CASCADE,
  nonce         TEXT NOT NULL,
  code_verifier TEXT NOT NULL,
  vence_en      TEXT NOT NULL,
  usado         INTEGER NOT NULL DEFAULT 0 CHECK (usado IN (0, 1)),
  CHECK ((modo = 'vincular') = (usuario_id IS NOT NULL))
);
CREATE INDEX idx_oauth_estado_vence ON oauth_estado(vence_en);
