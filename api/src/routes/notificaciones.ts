// api/src/routes/notificaciones.ts
import { Hono } from 'hono';
import type { Bindings } from '../types';
import { requireAuth, type UsuarioSesion } from '../lib/auth';
import { procesarPendientes } from '../lib/notificaciones';
import { registrarActividad } from '../lib/actividad';

type Env = { Bindings: Bindings; Variables: { usuario: UsuarioSesion } };
export const notificacionesRoutes = new Hono<Env>();

const ESTADOS = ['pendiente', 'enviando', 'enviado', 'fallido', 'cancelado'];

// GET /notificaciones?estado=&limit=&offset=
notificacionesRoutes.get('/', requireAuth('notificaciones.ver'), async (c) => {
  const estado = c.req.query('estado') ?? '';
  const limit = Math.min(parseInt(c.req.query('limit') ?? '100') || 100, 200);
  const offset = Math.max(parseInt(c.req.query('offset') ?? '0') || 0, 0);
  const filtro = ESTADOS.includes(estado);

  const { results } = await c.env.DB.prepare(
    `SELECT n.id, n.reserva_id, r.codigo AS reserva_codigo, n.evento, n.canal, n.destinatario_tipo, n.destinatario,
            n.estado, n.intentos, n.ultimo_error, n.programada_para, n.enviado_at, n.created_at, n.incluyo_voucher, n.asunto
     FROM notificacion n LEFT JOIN reserva r ON r.id = n.reserva_id
     ${filtro ? 'WHERE n.estado = ?' : ''}
     ORDER BY n.id DESC LIMIT ? OFFSET ?`,
  )
    .bind(...(filtro ? [estado] : []), limit, offset)
    .all();
  const { results: conteo } = await c.env.DB.prepare(
    'SELECT estado, COUNT(*) AS n FROM notificacion GROUP BY estado',
  ).all<{ estado: string; n: number }>();

  return c.json({ notificaciones: results, resumen: Object.fromEntries(conteo.map((x) => [x.estado, x.n])) });
});

// POST /notificaciones/procesar — envía ya lo que toca (útil para probar sin esperar al cron)
notificacionesRoutes.post('/procesar', requireAuth('notificaciones.gestionar'), async (c) => {
  const r = await procesarPendientes(c.env, 50);
  return c.json({ status: 'ok', ...r });
});

// POST /notificaciones/:id/reintentar — vuelve a ponerla en la cola (también sirve para reenviar una ya enviada)
notificacionesRoutes.post('/:id/reintentar', requireAuth('notificaciones.gestionar'), async (c) => {
  const id = parseInt(c.req.param('id'));
  if (!Number.isFinite(id)) return c.json({ error: 'id inválido' }, 400);
  const res = await c.env.DB.prepare(
    `UPDATE notificacion SET estado = 'pendiente', intentos = 0, ultimo_error = NULL, programada_para = datetime('now')
     WHERE id = ? AND estado IN ('fallido', 'cancelado', 'enviado')`,
  )
    .bind(id)
    .run();
  if (res.meta.changes === 0) return c.json({ error: 'No se puede reintentar (no existe o ya está en la cola)' }, 409);
  registrarActividad(c, c.get('usuario').id, 'notificacion.reintentar', { entidad: 'notificacion', entidadId: id });
  c.executionCtx.waitUntil(procesarPendientes(c.env, 5));
  return c.json({ status: 'ok' });
});

// POST /notificaciones/:id/cancelar
notificacionesRoutes.post('/:id/cancelar', requireAuth('notificaciones.gestionar'), async (c) => {
  const id = parseInt(c.req.param('id'));
  if (!Number.isFinite(id)) return c.json({ error: 'id inválido' }, 400);
  const res = await c.env.DB.prepare("UPDATE notificacion SET estado = 'cancelado' WHERE id = ? AND estado = 'pendiente'")
    .bind(id)
    .run();
  if (res.meta.changes === 0) return c.json({ error: 'Solo se pueden cancelar las pendientes' }, 409);
  registrarActividad(c, c.get('usuario').id, 'notificacion.cancelar', { entidad: 'notificacion', entidadId: id });
  return c.json({ status: 'ok' });
});