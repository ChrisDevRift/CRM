// api/src/routes/comentarios.ts
import { Hono } from 'hono';
import type { Bindings } from '../types';
import { requireAuth, type UsuarioSesion } from '../lib/auth';
import { requireServiceToken } from '../lib/service-auth';
import { registrarActividad } from '../lib/actividad';

type Env = { Bindings: Bindings; Variables: { usuario: UsuarioSesion } };
export const comentariosRoutes = new Hono<Env>();

const ESTADOS = ['solicitado', 'recibido', 'aprobado', 'rechazado', 'oculto'];

// GET /comentarios/publicos?lang=&min=&limit= — comentarios aprobados, para las páginas del sitio (token de servicio)
comentariosRoutes.get('/publicos', requireServiceToken(), async (c) => {
  const limit = Math.min(parseInt(c.req.query('limit') ?? '30') || 30, 100);
  const min = Math.min(Math.max(parseInt(c.req.query('min') ?? '1') || 1, 1), 5);
  const lang = c.req.query('lang');
  const filtroLang = lang === 'es' || lang === 'en';

  const { results } = await c.env.DB.prepare(
    `SELECT c.id, c.nombre_mostrado AS nombre, c.calificacion, c.texto, c.idioma, c.respondido_at,
            zo.nombre AS zona_origen, zd.nombre AS zona_destino
     FROM comentario c
     JOIN reserva r ON r.id = c.reserva_id
     LEFT JOIN zona zo ON zo.id = r.zona_origen_id
     LEFT JOIN zona zd ON zd.id = r.zona_destino_id
     WHERE c.estado = 'aprobado' AND c.consentimiento = 1 AND c.texto IS NOT NULL AND c.calificacion >= ?
       ${filtroLang ? 'AND c.idioma = ?' : ''}
     ORDER BY c.moderado_at DESC, c.id DESC LIMIT ?`,
  )
    .bind(...(filtroLang ? [min, lang, limit] : [min, limit]))
    .all<{ respondido_at: string | null } & Record<string, unknown>>();

  return c.json({
    comentarios: results.map(({ respondido_at, ...r }) => ({ ...r, mes: respondido_at ? respondido_at.slice(0, 7) : null })),
  });
});

// GET /comentarios?estado=&limit=&offset=
comentariosRoutes.get('/', requireAuth('comentarios.ver'), async (c) => {
  const estado = c.req.query('estado') ?? '';
  const limit = Math.min(parseInt(c.req.query('limit') ?? '100') || 100, 200);
  const offset = Math.max(parseInt(c.req.query('offset') ?? '0') || 0, 0);
  const filtro = ESTADOS.includes(estado);

  const { results } = await c.env.DB.prepare(
    `SELECT c.id, c.estado, c.calificacion, c.texto, c.nombre_mostrado, c.consentimiento, c.idioma,
            c.created_at, c.respondido_at, c.moderado_at, u.nombre AS moderado_por,
            r.id AS reserva_id, r.codigo, r.origen, r.destino, r.fecha_servicio
     FROM comentario c JOIN reserva r ON r.id = c.reserva_id LEFT JOIN usuario u ON u.id = c.moderado_por
     ${filtro ? 'WHERE c.estado = ?' : ''}
     ORDER BY COALESCE(c.respondido_at, c.created_at) DESC LIMIT ? OFFSET ?`,
  )
    .bind(...(filtro ? [estado] : []), limit, offset)
    .all();
  const { results: conteo } = await c.env.DB.prepare('SELECT estado, COUNT(*) AS n FROM comentario GROUP BY estado').all<{ estado: string; n: number }>();
  const prom = await c.env.DB.prepare("SELECT AVG(calificacion) AS p FROM comentario WHERE estado = 'aprobado'").first<{ p: number | null }>();

  return c.json({
    comentarios: results,
    resumen: Object.fromEntries(conteo.map((x) => [x.estado, x.n])),
    promedio_aprobados: prom?.p ? Math.round(prom.p * 10) / 10 : null,
  });
});

// PATCH /comentarios/:id  { estado: 'aprobado' | 'rechazado' | 'oculto' }
comentariosRoutes.patch('/:id', requireAuth('comentarios.moderar'), async (c) => {
  const id = parseInt(c.req.param('id'));
  if (!Number.isFinite(id)) return c.json({ error: 'id inválido' }, 400);
  const body = await c.req.json<{ estado?: string }>().catch(() => null);
  const nuevo = body?.estado;
  if (!nuevo || !['aprobado', 'rechazado', 'oculto'].includes(nuevo)) {
    return c.json({ error: 'estado: aprobado, rechazado u oculto' }, 400);
  }

  const actual = await c.env.DB.prepare('SELECT estado, consentimiento, calificacion FROM comentario WHERE id = ?')
    .bind(id)
    .first<{ estado: string; consentimiento: number; calificacion: number | null }>();
  if (!actual) return c.json({ error: 'No encontrado' }, 404);
  if (actual.estado === 'solicitado') return c.json({ error: 'El cliente todavía no responde' }, 409);
  if (nuevo === 'aprobado' && (!actual.consentimiento || actual.calificacion === null)) {
    return c.json({ error: 'El cliente no autorizó la publicación de su opinión' }, 409);
  }

  await c.env.DB.prepare("UPDATE comentario SET estado = ?, moderado_por = ?, moderado_at = datetime('now') WHERE id = ?")
    .bind(nuevo, c.get('usuario').id, id)
    .run();
  registrarActividad(c, c.get('usuario').id, 'comentario.moderar', {
    entidad: 'comentario',
    entidadId: id,
    detalle: { antes: actual.estado, despues: nuevo },
  });
  return c.json({ status: 'ok' });
});