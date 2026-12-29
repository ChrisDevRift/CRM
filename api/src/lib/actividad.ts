// api/src/lib/actividad.ts
import type { Context } from 'hono';
import type { Bindings } from '../types';

/** Registra quién hizo qué. Nunca falla ni retrasa la respuesta. */
export function registrarActividad<E extends { Bindings: Bindings }>(
  c: Context<E>,
  usuarioId: number | null,
  accion: string,
  o: { entidad?: string; entidadId?: string | number; detalle?: unknown } = {},
): void {
  const tarea = c.env.DB.prepare(
    'INSERT INTO actividad (usuario_id, accion, entidad, entidad_id, detalle, ip) VALUES (?, ?, ?, ?, ?, ?)',
  )
    .bind(
      usuarioId,
      accion,
      o.entidad ?? null,
      o.entidadId !== undefined ? String(o.entidadId) : null,
      o.detalle !== undefined ? JSON.stringify(o.detalle).slice(0, 2000) : null,
      c.req.header('cf-connecting-ip') ?? null,
    )
    .run()
    .catch((e) => console.error('actividad:', e));
  try {
    c.executionCtx.waitUntil(tarea);
  } catch {
    /* sin executionCtx: la tarea corre igual */
  }
}