-- NO ejecutar sin respaldo previo
-- Borra los datos operativos, los choferes y unidades, y TODOS los usuarios del CRM.
-- Pasos completos y cómo volver atrás: scripts/LEEME-reset.md
--
-- Conserva: zona, vehiculo, ancla, cupon, cupon_regla, producto_categoria, producto,
-- configuracion, telegram_grupo, telegram_tema y d1_migrations.
--
-- Requiere las migraciones hasta la 0034 (tabla reembolso_stripe).
-- Los triggers trg_reserva_grupo y trg_pago_grupo solo actúan al insertar: aquí no se disparan.
-- El orden va de las tablas hijas a las padres para respetar las claves foráneas.
-- Las secciones 1 a 6 deben coincidir con src/lib/tablas-operativas.ts: compruébalo con `npm run verificar-reset`.

-- ── 1. Avisos ───────────────────────────────────────────────────────────────
DELETE FROM telegram_alerta;
DELETE FROM log_notificacion;
DELETE FROM notificacion;

-- ── 2. Lo que cuelga de cada reserva ────────────────────────────────────────
DELETE FROM comentario;
DELETE FROM movimiento_inventario;
DELETE FROM reserva_item;
DELETE FROM asignacion;
DELETE FROM reserva_evento;

-- ── 3. Dinero (el reparto y los reembolsos apuntan al pago)──────────────────
DELETE FROM pago_aplicacion;
DELETE FROM reembolso;
DELETE FROM reembolso_stripe;
DELETE FROM pago;

-- ── 4. Reservas y grupos ────────────────────────────────────────────────────
DELETE FROM reserva;
DELETE FROM reserva_grupo;

-- ── 5. Clientes ─────────────────────────────────────────────────────────────
DELETE FROM cliente_correo;
DELETE FROM cliente_telefono;
DELETE FROM cliente_evento;
DELETE FROM cliente;

-- ── 6. Choferes y unidades ──────────────────────────────────────────────────
DELETE FROM chofer;
DELETE FROM unidad;

-- ── 7. Usuarios y acceso ────────────────────────────────────────────────────
-- Las tablas que se conservan dejan de apuntar a los usuarios que se borran.
UPDATE configuracion  SET actualizado_por = NULL WHERE actualizado_por IS NOT NULL;
UPDATE telegram_grupo SET autorizado_por  = NULL WHERE autorizado_por  IS NOT NULL;
DELETE FROM configuracion_historial;

DELETE FROM sesion;
DELETE FROM telegram_codigo;
DELETE FROM telegram_enlace;
DELETE FROM usuario_permiso;
DELETE FROM actividad;
DELETE FROM intento_login;
DELETE FROM usuario;

-- ── 8. Contadores ───────────────────────────────────────────────────────────
-- NO se reinician reserva, pago, reembolso ni notificacion: Stripe y Resend reciben claves
-- contra duplicados hechas con esos ids, y repetirlos podría hacer fallar un cobro o un correo.
DELETE FROM sqlite_sequence WHERE name IN (
  'log_notificacion', 'comentario', 'movimiento_inventario', 'reserva_item', 'asignacion',
  'reserva_evento', 'reserva_grupo', 'reembolso_stripe', 'cliente', 'cliente_correo', 'cliente_telefono',
  'cliente_evento', 'chofer', 'unidad', 'configuracion_historial', 'actividad', 'usuario'
);
