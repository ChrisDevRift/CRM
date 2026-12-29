// api/src/routes/usuarios.ts
// Gestión de usuarios: SOLO el administrador. El admin es único (índice en la base) y no se
// puede desactivar, degradar ni eliminar desde aquí.
import { Hono } from 'hono';
import type { Bindings } from '../types';
import { requireAdmin, type UsuarioSesion } from '../lib/auth';
import { hashPassword } from '../lib/crypto';
import { MODULOS, PLANTILLAS, esPermisoValido, type Permiso } from '../lib/permisos';
import { errorPassword } from '../lib/password';
import { registrarActividad } from '../lib/actividad';

export const usuariosRoutes = new Hono<{
  Bindings: Bindings;
  Variables: { usuario: UsuarioSesion };
}>();

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

function leerPermisos(raw: unknown): Permiso[] | string {
  if (!Array.isArray(raw)) return 'permisos: debe ser una lista';
  const out: Permiso[] = [];
  for (const p of raw) {
    if (!esPermisoValido(p)) return `permiso desconocido: ${String(p)}`;
    if (!out.includes(p)) out.push(p);
  }
  return out;
}

type UsuarioFila = {
  id: number;
  nombre: string;
  email: string;
  rol: 'admin' | 'agente';
  activo: number;
  debe_cambiar_password: number;
  ultimo_acceso: string | null;
  created_at: string;
};

async function cargarUsuario(db: D1Database, id: number) {
  const u = await db
    .prepare(
      'SELECT id, nombre, email, rol, activo, debe_cambiar_password, ultimo_acceso, created_at FROM usuario WHERE id = ?',
    )
    .bind(id)
    .first<UsuarioFila>();
  if (!u) return null;
  const { results } = await db
    .prepare('SELECT permiso FROM usuario_permiso WHERE usuario_id = ? ORDER BY permiso')
    .bind(id)
    .all<{ permiso: string }>();
  return { ...u, permisos: results.map((r) => r.permiso) };
}

// ── Catálogo para el formulario del panel ─────────────────────────────────
usuariosRoutes.get('/catalogo', requireAdmin(), (c) => c.json({ modulos: MODULOS, plantillas: PLANTILLAS }));

// ── Auditoría (Fase 1.5) ──────────────────────────────────────────────────
usuariosRoutes.get('/actividad', requireAdmin(), async (c) => {
  const limit = Math.min(parseInt(c.req.query('limit') ?? '100') || 100, 200);
  const offset = Math.max(parseInt(c.req.query('offset') ?? '0') || 0, 0);
  const uid = parseInt(c.req.query('usuario_id') ?? '');
  const filtro = Number.isFinite(uid);

  const { results } = await c.env.DB.prepare(
    `SELECT a.id, a.accion, a.entidad, a.entidad_id, a.detalle, a.ip, a.created_at, u.nombre AS usuario
     FROM actividad a LEFT JOIN usuario u ON u.id = a.usuario_id
     ${filtro ? 'WHERE a.usuario_id = ?' : ''}
     ORDER BY a.id DESC LIMIT ? OFFSET ?`,
  )
    .bind(...(filtro ? [uid] : []), limit, offset)
    .all<{ detalle: string | null } & Record<string, unknown>>();

  return c.json({
    actividad: results.map((r) => {
      let detalle: unknown = null;
      try {
        detalle = r.detalle ? JSON.parse(r.detalle) : null;
      } catch {
        /* queda null */
      }
      return { ...r, detalle };
    }),
  });
});

// ── Lista ─────────────────────────────────────────────────────────────────
usuariosRoutes.get('/', requireAdmin(), async (c) => {
  const { results } = await c.env.DB.prepare(
    `SELECT u.id, u.nombre, u.email, u.rol, u.activo, u.debe_cambiar_password, u.ultimo_acceso, u.created_at,
            (SELECT COUNT(*) FROM usuario_permiso p WHERE p.usuario_id = u.id) AS permisos
     FROM usuario u
     ORDER BY (u.rol = 'admin') DESC, u.activo DESC, u.nombre`,
  ).all();
  return c.json({ usuarios: results });
});

// ── Ficha ─────────────────────────────────────────────────────────────────
usuariosRoutes.get('/:id', requireAdmin(), async (c) => {
  const id = parseInt(c.req.param('id'));
  if (!Number.isFinite(id)) return c.json({ error: 'id inválido' }, 400);
  const u = await cargarUsuario(c.env.DB, id);
  if (!u) return c.json({ error: 'No encontrado' }, 404);
  return c.json({ usuario: u });
});

// ── Alta (siempre como agente; el admin es único) ─────────────────────────
usuariosRoutes.post('/', requireAdmin(), async (c) => {
  const body = await c.req.json<Record<string, unknown>>().catch(() => null);
  if (!body || typeof body !== 'object') return c.json({ error: 'JSON inválido' }, 400);

  const nombre = String(body.nombre ?? '').trim();
  const email = String(body.email ?? '').trim().toLowerCase();
  if (nombre.length < 2 || nombre.length > 100) return c.json({ error: 'nombre: entre 2 y 100 caracteres' }, 400);
  if (!EMAIL_RE.test(email) || email.length > 200) return c.json({ error: 'email: formato inválido' }, 400);
  const pwErr = errorPassword(body.password);
  if (pwErr) return c.json({ error: pwErr }, 400);
  const permisos = leerPermisos(body.permisos ?? []);
  if (typeof permisos === 'string') return c.json({ error: permisos }, 400);

  const db = c.env.DB;
  const existe = await db.prepare('SELECT 1 AS x FROM usuario WHERE email = ?').bind(email).first();
  if (existe) return c.json({ error: 'Ya existe un usuario con ese correo' }, 409);

  const hash = await hashPassword(String(body.password));
  try {
    await db.batch([
      db
        .prepare(
          "INSERT INTO usuario (nombre, email, password_hash, rol, debe_cambiar_password) VALUES (?, ?, ?, 'agente', 1)",
        )
        .bind(nombre, email, hash),
      ...permisos.map((p) =>
        db
          .prepare('INSERT INTO usuario_permiso (usuario_id, permiso) SELECT id, ? FROM usuario WHERE email = ?')
          .bind(p, email),
      ),
    ]);
  } catch (e) {
    if (String(e).includes('UNIQUE')) return c.json({ error: 'Ya existe un usuario con ese correo' }, 409);
    throw e;
  }

  const fila = await db.prepare('SELECT id FROM usuario WHERE email = ?').bind(email).first<{ id: number }>();
  registrarActividad(c, c.get('usuario').id, 'usuario.crear', {
    entidad: 'usuario',
    entidadId: fila?.id,
    detalle: { nombre, email, permisos },
  });
  return c.json({ status: 'ok', id: fila?.id }, 201);
});

// ── Edición: nombre, correo, activo y permisos ────────────────────────────
usuariosRoutes.patch('/:id', requireAdmin(), async (c) => {
  const id = parseInt(c.req.param('id'));
  if (!Number.isFinite(id)) return c.json({ error: 'id inválido' }, 400);
  const body = await c.req.json<Record<string, unknown>>().catch(() => null);
  if (!body || typeof body !== 'object') return c.json({ error: 'JSON inválido' }, 400);

  const db = c.env.DB;
  const actual = await cargarUsuario(db, id);
  if (!actual) return c.json({ error: 'No encontrado' }, 404);
  const esAdmin = actual.rol === 'admin';

  const sets: string[] = [];
  const params: unknown[] = [];
  const cambios: Record<string, unknown> = {};
  let permisosNuevos: Permiso[] | null = null;
  let desactiva = false;

  for (const [campo, valor] of Object.entries(body)) {
    switch (campo) {
      case 'nombre': {
        const s = String(valor ?? '').trim();
        if (s.length < 2 || s.length > 100) return c.json({ error: 'nombre: entre 2 y 100 caracteres' }, 400);
        if (s !== actual.nombre) {
          sets.push('nombre = ?');
          params.push(s);
          cambios.nombre = { antes: actual.nombre, despues: s };
        }
        break;
      }
      case 'email': {
        const s = String(valor ?? '').trim().toLowerCase();
        if (!EMAIL_RE.test(s) || s.length > 200) return c.json({ error: 'email: formato inválido' }, 400);
        if (s !== actual.email) {
          const otro = await db.prepare('SELECT 1 AS x FROM usuario WHERE email = ? AND id != ?').bind(s, id).first();
          if (otro) return c.json({ error: 'Ese correo ya pertenece a otro usuario' }, 409);
          sets.push('email = ?');
          params.push(s);
          cambios.email = { antes: actual.email, despues: s };
        }
        break;
      }
      case 'activo': {
        const nuevo = valor === true || valor === 1 || valor === '1' || valor === 'true' ? 1 : 0;
        if (esAdmin && nuevo === 0) return c.json({ error: 'El administrador no se puede desactivar' }, 400);
        if (nuevo !== actual.activo) {
          sets.push('activo = ?');
          params.push(nuevo);
          cambios.activo = { antes: actual.activo, despues: nuevo };
          if (nuevo === 0) desactiva = true;
        }
        break;
      }
      case 'permisos': {
        if (esAdmin) return c.json({ error: 'El administrador tiene todos los permisos; no se editan' }, 400);
        const r = leerPermisos(valor);
        if (typeof r === 'string') return c.json({ error: r }, 400);
        const a = [...actual.permisos].sort().join(',');
        const b = [...r].sort().join(',');
        if (a !== b) {
          permisosNuevos = r;
          cambios.permisos = { antes: actual.permisos, despues: r };
        }
        break;
      }
      default:
        return c.json({ error: `Campo no editable: ${campo}` }, 400);
    }
  }

  const stmts: D1PreparedStatement[] = [];
  if (sets.length) {
    stmts.push(db.prepare(`UPDATE usuario SET ${sets.join(', ')} WHERE id = ?`).bind(...params, id));
  }
  if (permisosNuevos) {
    stmts.push(db.prepare('DELETE FROM usuario_permiso WHERE usuario_id = ?').bind(id));
    for (const p of permisosNuevos) {
      stmts.push(db.prepare('INSERT INTO usuario_permiso (usuario_id, permiso) VALUES (?, ?)').bind(id, p));
    }
  }
  // Un usuario desactivado pierde sus sesiones al instante.
  if (desactiva) stmts.push(db.prepare('DELETE FROM sesion WHERE usuario_id = ?').bind(id));
  if (!stmts.length) return c.json({ status: 'ok', cambios: 0 });

  try {
    await db.batch(stmts);
  } catch (e) {
    if (String(e).includes('UNIQUE')) return c.json({ error: 'Ese correo ya pertenece a otro usuario' }, 409);
    throw e;
  }
  registrarActividad(c, c.get('usuario').id, 'usuario.editar', {
    entidad: 'usuario',
    entidadId: id,
    detalle: { usuario: actual.email, cambios },
  });
  return c.json({ status: 'ok', cambios: Object.keys(cambios).length });
});

// ── Restablecer contraseña (provisional: la cambia en su primer acceso) ───
usuariosRoutes.post('/:id/password', requireAdmin(), async (c) => {
  const id = parseInt(c.req.param('id'));
  if (!Number.isFinite(id)) return c.json({ error: 'id inválido' }, 400);
  if (id === c.get('usuario').id) {
    return c.json({ error: 'Para cambiar tu propia contraseña usa "Mi cuenta"' }, 400);
  }
  const body = await c.req.json<{ password?: string }>().catch(() => null);
  const pwErr = errorPassword(body?.password);
  if (pwErr) return c.json({ error: pwErr }, 400);

  const db = c.env.DB;
  const actual = await cargarUsuario(db, id);
  if (!actual) return c.json({ error: 'No encontrado' }, 404);

  const hash = await hashPassword(String(body!.password));
  await db.batch([
    db.prepare('UPDATE usuario SET password_hash = ?, debe_cambiar_password = 1 WHERE id = ?').bind(hash, id),
    db.prepare('DELETE FROM sesion WHERE usuario_id = ?').bind(id),
  ]);
  registrarActividad(c, c.get('usuario').id, 'usuario.password', {
    entidad: 'usuario',
    entidadId: id,
    detalle: { usuario: actual.email },
  });
  return c.json({ status: 'ok' });
});

// ── Eliminar: solo si nunca hizo nada; si no, se desactiva ────────────────
usuariosRoutes.delete('/:id', requireAdmin(), async (c) => {
  const id = parseInt(c.req.param('id'));
  if (!Number.isFinite(id)) return c.json({ error: 'id inválido' }, 400);
  if (id === c.get('usuario').id) return c.json({ error: 'No puedes eliminar tu propia cuenta' }, 400);

  const db = c.env.DB;
  const actual = await cargarUsuario(db, id);
  if (!actual) return c.json({ error: 'No encontrado' }, 404);
  if (actual.rol === 'admin') return c.json({ error: 'El administrador no se puede eliminar' }, 400);

  const conActividad = {
    error: 'Este usuario tiene actividad registrada. Desactívalo en lugar de eliminarlo.',
  };
  const uso = await db
    .prepare(
      `SELECT (SELECT COUNT(*) FROM reserva_evento WHERE usuario_id = ?1)
            + (SELECT COUNT(*) FROM actividad WHERE usuario_id = ?1) AS n`,
    )
    .bind(id)
    .first<{ n: number }>();
  if ((uso?.n ?? 0) > 0) return c.json(conActividad, 409);

  try {
    await db.batch([
      db.prepare('DELETE FROM sesion WHERE usuario_id = ?').bind(id),
      db.prepare('DELETE FROM usuario_permiso WHERE usuario_id = ?').bind(id),
      db.prepare('DELETE FROM usuario WHERE id = ?').bind(id),
    ]);
  } catch (e) {
    if (String(e).includes('FOREIGN KEY')) return c.json(conActividad, 409);
    throw e;
  }
  registrarActividad(c, c.get('usuario').id, 'usuario.eliminar', {
    entidad: 'usuario',
    entidadId: id,
    detalle: { nombre: actual.nombre, email: actual.email },
  });
  return c.json({ status: 'ok' });
});