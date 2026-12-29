-- Fase 2.1: productos y consumibles.

CREATE TABLE producto_categoria (
  id        INTEGER PRIMARY KEY AUTOINCREMENT,
  nombre_es TEXT NOT NULL,
  nombre_en TEXT NOT NULL,
  orden     INTEGER NOT NULL DEFAULT 0,
  activo    INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE producto (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  codigo           TEXT NOT NULL UNIQUE,          -- corto y estable, p. ej. AGUA-500
  categoria_id     INTEGER REFERENCES producto_categoria(id),
  nombre_es        TEXT NOT NULL,
  nombre_en        TEXT NOT NULL,
  descripcion_es   TEXT,
  descripcion_en   TEXT,
  precio_usd       REAL NOT NULL CHECK (precio_usd >= 0),
  precio_mxn       REAL CHECK (precio_mxn IS NULL OR precio_mxn >= 0),  -- fijo opcional; si falta, regla 18.5
  precio_cad       REAL CHECK (precio_cad IS NULL OR precio_cad >= 0),  -- fijo opcional; si falta, MXN ÷ 11.5
  costo_usd        REAL,                           -- interno, para márgenes
  unidad           TEXT NOT NULL DEFAULT 'pieza',
  restringido_edad INTEGER NOT NULL DEFAULT 0,
  cantidad_max     INTEGER NOT NULL DEFAULT 20 CHECK (cantidad_max >= 1),
  controla_stock   INTEGER NOT NULL DEFAULT 0,
  stock_actual     INTEGER NOT NULL DEFAULT 0,
  activo           INTEGER NOT NULL DEFAULT 1,
  orden            INTEGER NOT NULL DEFAULT 0,
  imagen_key       TEXT,
  created_at       TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at       TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_producto_categoria ON producto(categoria_id, orden);

-- Partidas de una reserva. Guarda copia del nombre y el precio al reservar: un cambio
-- de precio después no altera el historial. reserva.monto sigue siendo el total.
CREATE TABLE reserva_item (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  reserva_id      INTEGER NOT NULL REFERENCES reserva(id) ON DELETE CASCADE,
  producto_id     INTEGER REFERENCES producto(id),
  codigo_producto TEXT NOT NULL,
  nombre          TEXT NOT NULL,
  cantidad        INTEGER NOT NULL CHECK (cantidad >= 1),
  precio_unitario REAL NOT NULL CHECK (precio_unitario >= 0),
  moneda          TEXT NOT NULL DEFAULT 'USD',
  subtotal        REAL NOT NULL,
  origen          TEXT NOT NULL DEFAULT 'cliente' CHECK (origen IN ('cliente','incluido','staff')),
  created_at      TEXT NOT NULL DEFAULT (datetime('now'))
);
-- Una línea por producto y origen: reenviar la reserva nunca duplica consumibles.
CREATE UNIQUE INDEX idx_reserva_item_unico ON reserva_item(reserva_id, codigo_producto, origen);
CREATE INDEX idx_reserva_item_producto ON reserva_item(producto_id);

-- Inventario real (subfase 2.6, opcional): se crea desde ahora, no se usa todavía.
CREATE TABLE movimiento_inventario (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  producto_id INTEGER NOT NULL REFERENCES producto(id),
  tipo        TEXT NOT NULL CHECK (tipo IN ('entrada','salida','ajuste','merma')),
  cantidad    INTEGER NOT NULL,
  reserva_id  INTEGER REFERENCES reserva(id),
  nota        TEXT,
  usuario_id  INTEGER REFERENCES usuario(id),
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_movimiento_producto ON movimiento_inventario(producto_id, created_at);

-- Los agentes existentes pueden ver productos (editar se concede desde el panel).
INSERT OR IGNORE INTO usuario_permiso (usuario_id, permiso) SELECT id, 'productos.ver' FROM usuario WHERE rol = 'agente';

-- Datos de EJEMPLO, todos desactivados: ajusta precios y actívalos desde el panel.
INSERT INTO producto_categoria (nombre_es, nombre_en, orden) VALUES ('Bebidas', 'Beverages', 1);
INSERT INTO producto_categoria (nombre_es, nombre_en, orden) VALUES ('Botanas', 'Snacks', 2);
INSERT INTO producto_categoria (nombre_es, nombre_en, orden) VALUES ('Bebidas con alcohol', 'Alcoholic drinks', 3);

INSERT INTO producto (codigo, categoria_id, nombre_es, nombre_en, precio_usd, activo, orden)
  VALUES ('AGUA-500', (SELECT id FROM producto_categoria WHERE nombre_es = 'Bebidas'), 'Agua natural 500 ml', 'Still water 500 ml', 2, 0, 1);
INSERT INTO producto (codigo, categoria_id, nombre_es, nombre_en, precio_usd, activo, orden)
  VALUES ('REFRESCO-355', (SELECT id FROM producto_categoria WHERE nombre_es = 'Bebidas'), 'Refresco 355 ml', 'Soft drink 355 ml', 3, 0, 2);
INSERT INTO producto (codigo, categoria_id, nombre_es, nombre_en, precio_usd, activo, orden)
  VALUES ('BOTANA-MIX', (SELECT id FROM producto_categoria WHERE nombre_es = 'Botanas'), 'Botana mixta', 'Mixed snacks', 4, 0, 1);
INSERT INTO producto (codigo, categoria_id, nombre_es, nombre_en, precio_usd, restringido_edad, activo, orden)
  VALUES ('CERVEZA-355', (SELECT id FROM producto_categoria WHERE nombre_es = 'Bebidas con alcohol'), 'Cerveza 355 ml', 'Beer 355 ml', 4, 1, 0, 1);