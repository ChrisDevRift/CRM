-- Fase 1.1: admin único, permisos por usuario y auditoría.

-- Un solo admin, garantizado por la base. Falla si hay más de uno.
CREATE UNIQUE INDEX idx_usuario_admin_unico ON usuario(rol) WHERE rol = 'admin';

-- El admin define la contraseña inicial; el usuario debe cambiarla en su primer acceso.
ALTER TABLE usuario ADD COLUMN debe_cambiar_password INTEGER NOT NULL DEFAULT 0;
ALTER TABLE usuario ADD COLUMN ultimo_acceso TEXT;

-- Permisos por usuario. El admin no necesita filas: lo puede todo.
CREATE TABLE usuario_permiso (
  usuario_id INTEGER NOT NULL REFERENCES usuario(id) ON DELETE CASCADE,
  permiso    TEXT NOT NULL,
  PRIMARY KEY (usuario_id, permiso)
);

-- Auditoría: quién hizo qué.
CREATE TABLE actividad (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  usuario_id  INTEGER REFERENCES usuario(id),
  accion      TEXT NOT NULL,   -- p. ej. 'usuario.crear', 'cupon.editar'
  entidad     TEXT,            -- 'usuario', 'cupon', 'reserva'...
  entidad_id  TEXT,
  detalle     TEXT,            -- JSON corto con lo que cambió
  ip          TEXT,
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_actividad_usuario ON actividad(usuario_id, created_at);
CREATE INDEX idx_actividad_fecha   ON actividad(created_at);

-- Los agentes existentes conservan lo que hoy pueden hacer. En cupones solo "ver":
-- editar cupones afecta ingresos y se concede a propósito desde el panel.
INSERT OR IGNORE INTO usuario_permiso (usuario_id, permiso) SELECT id, 'reservas.ver'      FROM usuario WHERE rol = 'agente';
INSERT OR IGNORE INTO usuario_permiso (usuario_id, permiso) SELECT id, 'reservas.crear'    FROM usuario WHERE rol = 'agente';
INSERT OR IGNORE INTO usuario_permiso (usuario_id, permiso) SELECT id, 'reservas.editar'   FROM usuario WHERE rol = 'agente';
INSERT OR IGNORE INTO usuario_permiso (usuario_id, permiso) SELECT id, 'reservas.cancelar' FROM usuario WHERE rol = 'agente';
INSERT OR IGNORE INTO usuario_permiso (usuario_id, permiso) SELECT id, 'clientes.ver'      FROM usuario WHERE rol = 'agente';
INSERT OR IGNORE INTO usuario_permiso (usuario_id, permiso) SELECT id, 'clientes.editar'   FROM usuario WHERE rol = 'agente';
INSERT OR IGNORE INTO usuario_permiso (usuario_id, permiso) SELECT id, 'cupones.ver'       FROM usuario WHERE rol = 'agente';