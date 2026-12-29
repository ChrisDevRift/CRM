-- Mejora 4.6: estado "nueva" en reserva + quién y cuándo confirmó.
-- SQLite no permite cambiar un CHECK: se reconstruye la tabla. Las hijas se respaldan y restauran
-- porque DROP TABLE las vacía (borrado en cascada).
PRAGMA defer_foreign_keys = on;

CREATE TABLE _bk_log_notificacion     AS SELECT * FROM log_notificacion;
CREATE TABLE _bk_reserva_evento       AS SELECT * FROM reserva_evento;
CREATE TABLE _bk_reserva_item         AS SELECT * FROM reserva_item;
CREATE TABLE _bk_movimiento_inventario AS SELECT * FROM movimiento_inventario;
CREATE TABLE _bk_notificacion         AS SELECT * FROM notificacion;
CREATE TABLE _bk_comentario           AS SELECT * FROM comentario;

CREATE TABLE reserva_nueva (
  id                      INTEGER PRIMARY KEY AUTOINCREMENT,
  codigo                  TEXT NOT NULL UNIQUE,
  cliente_id              INTEGER NOT NULL REFERENCES cliente(id),
  es_venta                INTEGER NOT NULL CHECK (es_venta IN (0,1)),
  estado                  TEXT NOT NULL DEFAULT 'cotizacion_pendiente'
                            CHECK (estado IN (
                              'cotizacion_pendiente','cotizacion_respondida',
                              'nueva','confirmada','completada','cancelada'
                            )),
  tipo_viaje              TEXT NOT NULL CHECK (tipo_viaje IN ('one_way','round_trip','custom')),
  vehiculo_id             TEXT NOT NULL REFERENCES vehiculo(id),
  origen                  TEXT NOT NULL,
  destino                 TEXT NOT NULL,
  zona_origen_id          INTEGER REFERENCES zona(id),
  zona_destino_id         INTEGER REFERENCES zona(id),
  fecha_servicio          TEXT NOT NULL,
  hora_servicio           TEXT NOT NULL,
  fecha_regreso           TEXT,
  hora_regreso            TEXT,
  pasajeros               INTEGER NOT NULL,
  notas                   TEXT,
  itinerario              TEXT,
  monto                   REAL NOT NULL DEFAULT 0,
  moneda                  TEXT NOT NULL DEFAULT 'USD',
  cupon_codigo            TEXT,
  descuento_pct           REAL,
  metodo_pago             TEXT CHECK (metodo_pago IS NULL OR metodo_pago IN
                            ('stripe','paypal','efectivo','transferencia')),
  estado_pago             TEXT NOT NULL DEFAULT 'no_aplica'
                            CHECK (estado_pago IN ('no_aplica','pendiente','pagado','fallido','reembolsado')),
  referencia_pago_externa TEXT,
  voucher_pdf_key         TEXT,
  idioma                  TEXT NOT NULL DEFAULT 'es' CHECK (idioma IN ('es','en')),
  created_at              TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at              TEXT NOT NULL DEFAULT (datetime('now')),
  vuelo                   TEXT,
  vuelo_regreso           TEXT,
  ancla_origen_id         INTEGER,
  ancla_destino_id        INTEGER,
  fuente                  TEXT NOT NULL DEFAULT 'web'
                            CHECK (fuente IN ('web','manual','importada','chatbot')),
  duracion_min            INTEGER,
  estado_token            TEXT,
  precio_servicio         REAL,
  paradas_ida             INTEGER NOT NULL DEFAULT 0,
  paradas_regreso         INTEGER NOT NULL DEFAULT 0,
  notas_cliente           TEXT,
  confirmada_por          INTEGER REFERENCES usuario(id),
  confirmada_at           TEXT
);

INSERT INTO reserva_nueva (
  id, codigo, cliente_id, es_venta, estado, tipo_viaje, vehiculo_id, origen, destino,
  zona_origen_id, zona_destino_id, fecha_servicio, hora_servicio, fecha_regreso, hora_regreso,
  pasajeros, notas, itinerario, monto, moneda, cupon_codigo, descuento_pct, metodo_pago,
  estado_pago, referencia_pago_externa, voucher_pdf_key, idioma, created_at, updated_at,
  vuelo, vuelo_regreso, ancla_origen_id, ancla_destino_id, fuente, duracion_min, estado_token,
  precio_servicio, paradas_ida, paradas_regreso, notas_cliente, confirmada_por, confirmada_at
)
SELECT
  id, codigo, cliente_id, es_venta, estado, tipo_viaje, vehiculo_id, origen, destino,
  zona_origen_id, zona_destino_id, fecha_servicio, hora_servicio, fecha_regreso, hora_regreso,
  pasajeros, notas, itinerario, monto, moneda, cupon_codigo, descuento_pct, metodo_pago,
  estado_pago, referencia_pago_externa, voucher_pdf_key, idioma, created_at, updated_at,
  vuelo, vuelo_regreso, ancla_origen_id, ancla_destino_id, fuente, duracion_min, estado_token,
  precio_servicio, paradas_ida, paradas_regreso, notas_cliente,
  NULL,
  CASE WHEN estado IN ('confirmada','completada') THEN created_at END
FROM reserva;
-- Vaciar las hijas (ya están respaldadas) para que borrar reserva no deje referencias colgando.
-- El orden va de las que dependen de otras a las que no.
DELETE FROM movimiento_inventario;
DELETE FROM reserva_item;
DELETE FROM comentario;
DELETE FROM notificacion;
DELETE FROM reserva_evento;
DELETE FROM log_notificacion;

DROP TABLE reserva;
ALTER TABLE reserva_nueva RENAME TO reserva;

CREATE INDEX idx_reserva_cliente        ON reserva(cliente_id);
CREATE INDEX idx_reserva_estado         ON reserva(estado);
CREATE INDEX idx_reserva_fecha_servicio ON reserva(fecha_servicio);
CREATE INDEX idx_reserva_zona_origen    ON reserva(zona_origen_id);
CREATE INDEX idx_reserva_zona_destino   ON reserva(zona_destino_id);
CREATE INDEX idx_reserva_cupon          ON reserva(cupon_codigo COLLATE NOCASE);
CREATE UNIQUE INDEX idx_reserva_estado_token ON reserva(estado_token) WHERE estado_token IS NOT NULL;

-- Restaurar en orden inverso
INSERT INTO log_notificacion      SELECT * FROM _bk_log_notificacion;
INSERT INTO reserva_evento        SELECT * FROM _bk_reserva_evento;
INSERT INTO notificacion          SELECT * FROM _bk_notificacion;
INSERT INTO comentario            SELECT * FROM _bk_comentario;
INSERT INTO reserva_item          SELECT * FROM _bk_reserva_item;
INSERT INTO movimiento_inventario SELECT * FROM _bk_movimiento_inventario;

DROP TABLE _bk_log_notificacion;
DROP TABLE _bk_reserva_evento;
DROP TABLE _bk_reserva_item;
DROP TABLE _bk_movimiento_inventario;
DROP TABLE _bk_notificacion;
DROP TABLE _bk_comentario;