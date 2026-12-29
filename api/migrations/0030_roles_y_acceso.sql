-- Fase A: roles superadmin / admin / agente, tope de administradores y vencimiento de la contraseña provisional.

-- La columna `rol` tenía un CHECK que solo admitía 'admin' y 'agente'. En vez de rehacer la tabla (a la que
-- apuntan muchas otras, varias con borrado en cascada) se cambia la columna por una nueva con el mismo nombre.
ALTER TABLE usuario ADD COLUMN rol_nuevo TEXT NOT NULL DEFAULT 'agente'
  CHECK (rol_nuevo IN ('superadmin', 'admin', 'agente'));

-- El único administrador que existe hoy (lo garantizaba idx_usuario_admin_unico) pasa a superadministrador.
UPDATE usuario SET rol_nuevo = CASE rol WHEN 'admin' THEN 'superadmin' ELSE rol END;

DROP INDEX idx_usuario_admin_unico;
ALTER TABLE usuario DROP COLUMN rol;
ALTER TABLE usuario RENAME COLUMN rol_nuevo TO rol;

-- Un solo superadministrador, garantizado por la base.
CREATE UNIQUE INDEX idx_usuario_superadmin_unico ON usuario(rol) WHERE rol = 'superadmin';

-- La contraseña provisional vence (UTC). NULL = contraseña personal, no vence.
ALTER TABLE usuario ADD COLUMN password_expira_at TEXT;
UPDATE usuario SET password_expira_at = datetime('now', '+3 days') WHERE debe_cambiar_password = 1;

-- Máximo de administradores, contando al superadministrador.
INSERT OR IGNORE INTO configuracion (clave, valor) VALUES ('seguridad.max_admins', '4');
