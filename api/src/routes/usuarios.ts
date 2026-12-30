// api/src/routes/usuarios.ts
// Gestión de usuarios. Un admin gestiona agentes; a los admins solo los gestiona el superadmin, que es
// único (índice en la base) y no se puede desactivar, degradar ni eliminar, ni siquiera por él mismo.
import { Hono } from 'hono';
import type { Bindings } from '../types';
import { requireAdmin, type UsuarioSesion } from '../lib/auth';
import { hashPassword } from '../lib/crypto';
import { MODULOS, PLANTILLAS, esPermisoValido, plantillaDe, type Permiso } from '../lib/permisos';
import { errorPassword, errorPasswordActual, passwordMin, VIGENCIA_PROVISIONAL } from '../lib/password';
import { SQL_TOTAL_ADMINS, contarAdmins, esAdmin, esSuperadmin, maxAdmins, type Rol } from '../lib/roles';
import { EMAIL_RE } from '../lib/config';
import { registrarActividad } from '../lib/actividad';
import { registrarCambioGoogle } from '../lib/google';

export const usuariosRoutes = new Hono<{
  Bindings: Bindings;
  Variables: { usuario: UsuarioSesion };
}>();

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
  rol: Rol;
  activo: number;
  debe_cambiar_password: number;
  password_expira_at: string | null;
  ultimo_acceso: string | null;
  created_at: string;
  google: number;
};

async function cargarUsuario(db: D1Database, id: number) {
  const u = await db
    .prepare(
      `SELECT id, nombre, email, rol, activo, debe_cambiar_password, password_expira_at, ultimo_acceso, created_at,
              EXISTS (SELECT 1 FROM usuario_identidad WHERE usuario_id = usuario.id) AS google
       FROM usuario WHERE id = ?`,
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

/** Un admin solo gestiona agentes; el superadmin, a todos. */
const puedeGestionar = (yo: UsuarioSesion, otro: { rol: Rol }) => esSuperadmin(yo) || !esAdmin(otro);
const ERROR_GESTION = 'Solo el superadministrador puede gestionar a un administrador';
const errorTope = (n: number) => `Ya existen ${n} administradores`;

/** Da de alta o asciende a un admin: solo el superadmin, con lugar disponible y con su contraseña. null = puede. */
async function errorNuevoAdmin(
  db: D1Database,
  yo: UsuarioSesion,
  passwordActual: unknown,
): Promise<{ status: 400 | 403 | 409 | 429; error: string; espera?: number } | null> {
  if (!esSuperadmin(yo)) return { status: 403, error: 'Solo el superadministrador puede nombrar administradores' };
  const n = await contarAdmins(db);
  if (n >= maxAdmins()) return { status: 409, error: errorTope(n) };
  if (typeof passwordActual !== 'string' || !passwordActual) {
    return { status: 400, error: 'Escribe tu contraseña actual para nombrar a un administrador' };
  }
  return errorPasswordActual(db, yo.id, passwordActual);
}

// ── Catálogo para el formulario del panel ─────────────────────────────────
usuariosRoutes.get('/catalogo', requireAdmin(), (c) =>
  c.json({ modulos: MODULOS, plantillas: PLANTILLAS, password_min: passwordMin() }),
);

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
            (SELECT GROUP_CONCAT(permiso) FROM usuario_permiso p WHERE p.usuario_id = u.id) AS permisos,
            EXISTS (SELECT 1 FROM usuario_identidad i WHERE i.usuario_id = u.id) AS google
     FROM usuario u
     ORDER BY CASE u.rol WHEN 'superadmin' THEN 0 WHEN 'admin' THEN 1 ELSE 2 END, u.activo DESC, u.nombre`,
  ).all<{ rol: Rol; permisos: string | null }>();
  const yo = c.get('usuario');
  return c.json({
    usuarios: results.map((u) => {
      const permisos = u.permisos ? u.permisos.split(',') : [];
      return {
        ...u,
        permisos: permisos.length,
        plantilla: esAdmin(u) ? null : plantillaDe(permisos),
        puede_gestionar: puedeGestionar(yo, u),
      };
    }),
  });
});

// ── Ficha ─────────────────────────────────────────────────────────────────
usuariosRoutes.get('/:id', requireAdmin(), async (c) => {
  const id = parseInt(c.req.param('id'));
  if (!Number.isFinite(id)) return c.json({ error: 'id inválido' }, 400);
  const u = await cargarUsuario(c.env.DB, id);
  if (!u) return c.json({ error: 'No encontrado' }, 404);
  return c.json({ usuario: { ...u, puede_gestionar: puedeGestionar(c.get('usuario'), u) } });
});

// ── Alta: { nombre, email, password, rol?, permisos?, password_actual? (solo para rol admin) } ──
usuariosRoutes.post('/', requireAdmin(), async (c) => {
  const body = await c.req.json<Record<string, unknown>>().catch(() => null);
  if (!body || typeof body !== 'object') return c.json({ error: 'JSON inválido' }, 400);

  const yo = c.get('usuario');
  const rol = body.rol ?? 'agente';
  if (rol === 'superadmin') return c.json({ error: 'Solo puede existir un superadministrador' }, 400);
  if (rol !== 'admin' && rol !== 'agente') return c.json({ error: 'rol: debe ser admin o agente' }, 400);
  if (rol === 'admin' && !esSuperadmin(yo)) {
    return c.json({ error: 'Solo el superadministrador puede nombrar administradores' }, 403);
  }

  const nombre = String(body.nombre ?? '').trim();
  const email = String(body.email ?? '').trim().toLowerCase();
  if (nombre.length < 2 || nombre.length > 100) return c.json({ error: 'nombre: entre 2 y 100 caracteres' }, 400);
  if (!EMAIL_RE.test(email) || email.length > 200) return c.json({ error: 'email: formato inválido' }, 400);
  const pwErr = errorPassword(body.password);
  if (pwErr) return c.json({ error: pwErr }, 400);
  const permisos = rol === 'admin' ? [] : leerPermisos(body.permisos ?? []); // el admin los tiene todos
  if (typeof permisos === 'string') return c.json({ error: permisos }, 400);

  const db = c.env.DB;
  const existe = await db.prepare('SELECT 1 AS x FROM usuario WHERE email = ?').bind(email).first();
  if (existe) return c.json({ error: 'Ya existe un usuario con ese correo' }, 409);

  if (rol === 'admin') {
    const err = await errorNuevoAdmin(db, yo, body.password_actual);
    if (err?.espera) c.header('Retry-After', String(err.espera));
    if (err) return c.json({ error: err.error }, err.status);
  }

  const hash = await hashPassword(String(body.password));
  let creado: D1Result;
  try {
    // El tope se vuelve a comprobar dentro del INSERT: dos altas simultáneas no pueden rebasarlo.
    [creado] = await db.batch([
      db
        .prepare(
          `INSERT INTO usuario (nombre, email, password_hash, rol, debe_cambiar_password, password_expira_at)
           SELECT ?1, ?2, ?3, ?4, 1, datetime('now', '${VIGENCIA_PROVISIONAL}')
           WHERE ?4 != 'admin' OR ${SQL_TOTAL_ADMINS} < ?5`,
        )
        .bind(nombre, email, hash, rol, maxAdmins()),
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
  if (!creado.meta.changes) return c.json({ error: errorTope(await contarAdmins(db)) }, 409);

  const fila = await db.prepare('SELECT id FROM usuario WHERE email = ?').bind(email).first<{ id: number }>();
  registrarActividad(c, yo.id, 'usuario.crear', {
    entidad: 'usuario',
    entidadId: fila?.id,
    detalle: { nombre, email, rol, permisos },
  });
  return c.json({ status: 'ok', id: fila?.id }, 201);
});

// ── Edición: nombre, correo, activo, rol y permisos (password_actual, solo para ascender a admin) ──
usuariosRoutes.patch('/:id', requireAdmin(), async (c) => {
  const id = parseInt(c.req.param('id'));
  if (!Number.isFinite(id)) return c.json({ error: 'id inválido' }, 400);
  const body = await c.req.json<Record<string, unknown>>().catch(() => null);
  if (!body || typeof body !== 'object') return c.json({ error: 'JSON inválido' }, 400);

  const db = c.env.DB;
  const actual = await cargarUsuario(db, id);
  if (!actual) return c.json({ error: 'No encontrado' }, 404);
  const yo = c.get('usuario');
  if (!puedeGestionar(yo, actual)) return c.json({ error: ERROR_GESTION }, 403);
  const rolFinal = body.rol ?? actual.rol;

  const sets: string[] = [];
  const params: unknown[] = [];
  const cambios: Record<string, unknown> = {};
  let permisosNuevos: Permiso[] | null = null;
  let cierraSesiones = false;
  let asciende = false;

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
          cierraSesiones = true;
        }
        break;
      }
      case 'activo': {
        const nuevo = valor === true || valor === 1 || valor === '1' || valor === 'true' ? 1 : 0;
        if (esSuperadmin(actual) && nuevo === 0) {
          return c.json({ error: 'El superadministrador no se puede desactivar' }, 400);
        }
        if (nuevo !== actual.activo) {
          sets.push('activo = ?');
          params.push(nuevo);
          cambios.activo = { antes: actual.activo, despues: nuevo };
          if (nuevo === 0) cierraSesiones = true;
        }
        break;
      }
      case 'rol': {
        if (valor === actual.rol) break;
        if (!esSuperadmin(yo)) return c.json({ error: 'Solo el superadministrador puede cambiar roles' }, 403);
        if (esSuperadmin(actual)) return c.json({ error: 'El superadministrador no se puede degradar' }, 400);
        if (valor === 'superadmin') return c.json({ error: 'Solo puede existir un superadministrador' }, 400);
        if (valor !== 'admin' && valor !== 'agente') return c.json({ error: 'rol: debe ser admin o agente' }, 400);
        asciende = valor === 'admin';
        sets.push('rol = ?');
        params.push(valor);
        cambios.rol = { antes: actual.rol, despues: valor };
        break;
      }
      case 'password_actual':
        break; // se comprueba abajo, solo si asciende a admin
      case 'permisos': {
        if (rolFinal !== 'agente') return c.json({ error: 'El administrador tiene todos los permisos; no se editan' }, 400);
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

  if (asciende) {
    const err = await errorNuevoAdmin(db, yo, body.password_actual);
    if (err?.espera) c.header('Retry-After', String(err.espera));
    if (err) return c.json({ error: err.error }, err.status);
  }

  const stmts: D1PreparedStatement[] = [];
  if (sets.length) {
    // Al ascender, el tope se vuelve a comprobar dentro del UPDATE (dos ascensos simultáneos).
    const tope = asciende ? ` AND ${SQL_TOTAL_ADMINS} < ?` : '';
    stmts.push(
      db
        .prepare(`UPDATE usuario SET ${sets.join(', ')} WHERE id = ?${tope}`)
        .bind(...params, id, ...(asciende ? [maxAdmins()] : [])),
    );
  }
  // Un administrador no usa filas de permisos: si algún día vuelve a ser agente, se eligen de nuevo.
  if (asciende) {
    stmts.push(
      db
        .prepare("DELETE FROM usuario_permiso WHERE usuario_id = ?1 AND (SELECT rol FROM usuario WHERE id = ?1) = 'admin'")
        .bind(id),
    );
  }
  if (permisosNuevos) {
    stmts.push(db.prepare('DELETE FROM usuario_permiso WHERE usuario_id = ?').bind(id));
    for (const p of permisosNuevos) {
      stmts.push(db.prepare('INSERT INTO usuario_permiso (usuario_id, permiso) VALUES (?, ?)').bind(id, p));
    }
  }
  // Al desactivar o cambiar el correo se pierden las sesiones al instante.
  if (cierraSesiones) stmts.push(db.prepare('DELETE FROM sesion WHERE usuario_id = ?').bind(id));
  if (!stmts.length) return c.json({ status: 'ok', cambios: 0 });
  // El vínculo con Google era para el correo anterior. Va al final para leer su resultado.
  if (cambios.email) {
    stmts.push(
      db
        .prepare('DELETE FROM usuario_identidad WHERE usuario_id = ?1 AND email_google != (SELECT email FROM usuario WHERE id = ?1)')
        .bind(id),
    );
  }

  let sinGoogle = false;
  try {
    const res = await db.batch(stmts);
    sinGoogle = !!cambios.email && res[res.length - 1].meta.changes > 0;
    if (asciende && !res[0].meta.changes) return c.json({ error: errorTope(await contarAdmins(db)) }, 409);
  } catch (e) {
    if (String(e).includes('UNIQUE')) return c.json({ error: 'Ese correo ya pertenece a otro usuario' }, 409);
    throw e;
  }
  if (cambios.email) {
    registrarActividad(c, yo.id, 'usuario.correo', {
      entidad: 'usuario',
      entidadId: id,
      detalle: { ...(cambios.email as object), sesiones_cerradas: true },
    });
  }
  registrarActividad(c, yo.id, 'usuario.editar', {
    entidad: 'usuario',
    entidadId: id,
    detalle: { usuario: actual.email, cambios },
  });
  if (sinGoogle) {
    const { nombre, email } = (await cargarUsuario(db, id))!;
    registrarCambioGoogle(c, yo.id, { id, nombre, email }, 'google.desvinculado', 'Se cambió el correo del usuario');
  }
  return c.json({
    status: 'ok',
    cambios: Object.keys(cambios).length,
    sesiones_cerradas: cierraSesiones,
    google_desvinculado: sinGoogle,
  });
});

// ── Restablecer contraseña (provisional: vence y la cambia en su primer acceso) ───
usuariosRoutes.post('/:id/password', requireAdmin(), async (c) => {
  const id = parseInt(c.req.param('id'));
  if (!Number.isFinite(id)) return c.json({ error: 'id inválido' }, 400);
  if (id === c.get('usuario').id) {
    return c.json({ error: 'Para cambiar tu propia contraseña usa "Mi cuenta"' }, 400);
  }
  const db = c.env.DB;
  const actual = await cargarUsuario(db, id);
  if (!actual) return c.json({ error: 'No encontrado' }, 404);
  if (!puedeGestionar(c.get('usuario'), actual)) return c.json({ error: ERROR_GESTION }, 403);

  const body = await c.req.json<{ password?: string }>().catch(() => null);
  const pwErr = errorPassword(body?.password);
  if (pwErr) return c.json({ error: pwErr }, 400);

  const hash = await hashPassword(String(body!.password));
  const res = await db.batch([
    db
      .prepare(
        `UPDATE usuario SET password_hash = ?, debe_cambiar_password = 1,
           password_expira_at = datetime('now', '${VIGENCIA_PROVISIONAL}') WHERE id = ?`,
      )
      .bind(hash, id),
    db.prepare('DELETE FROM sesion WHERE usuario_id = ?').bind(id),
    db.prepare('DELETE FROM telegram_codigo WHERE usuario_id = ?').bind(id),
    db.prepare('DELETE FROM telegram_enlace WHERE usuario_id = ?').bind(id),
    db.prepare('DELETE FROM usuario_identidad WHERE usuario_id = ?').bind(id),
  ]);
  const telegram = res[3].meta.changes > 0;
  registrarActividad(c, c.get('usuario').id, 'usuario.password', {
    entidad: 'usuario',
    entidadId: id,
    detalle: { usuario: actual.email, telegram_desvinculado: telegram },
  });
  const google = res[4].meta.changes > 0;
  if (google) {
    registrarCambioGoogle(c, c.get('usuario').id, actual, 'google.desvinculado', 'Se restableció la contraseña del usuario');
  }
  return c.json({ status: 'ok', telegram_desvinculado: telegram, google_desvinculado: google });
});

// ── Quitar el acceso con Google de un usuario (p. ej. si perdió esa cuenta) ──
usuariosRoutes.post('/:id/google/desvincular', requireAdmin(), async (c) => {
  const id = parseInt(c.req.param('id'));
  if (!Number.isFinite(id)) return c.json({ error: 'id inválido' }, 400);
  const yo = c.get('usuario');
  if (id === yo.id) return c.json({ error: 'Para desactivar tu propio acceso con Google usa "Mi cuenta"' }, 400);
  const db = c.env.DB;
  const actual = await cargarUsuario(db, id);
  if (!actual) return c.json({ error: 'No encontrado' }, 404);
  if (!puedeGestionar(yo, actual)) return c.json({ error: ERROR_GESTION }, 403);

  const r = await db.prepare('DELETE FROM usuario_identidad WHERE usuario_id = ?').bind(id).run();
  if (!r.meta.changes) return c.json({ error: 'Este usuario no tiene activado el acceso con Google' }, 409);
  registrarCambioGoogle(c, yo.id, actual, 'google.desvinculado', `Lo quitó ${yo.nombre}`);
  return c.json({ status: 'ok' });
});

// ── Eliminar: solo si nunca hizo nada; si no, se desactiva ────────────────
usuariosRoutes.delete('/:id', requireAdmin(), async (c) => {
  const id = parseInt(c.req.param('id'));
  if (!Number.isFinite(id)) return c.json({ error: 'id inválido' }, 400);

  const db = c.env.DB;
  const actual = await cargarUsuario(db, id);
  if (!actual) return c.json({ error: 'No encontrado' }, 404);
  if (!puedeGestionar(c.get('usuario'), actual)) return c.json({ error: ERROR_GESTION }, 403);
  if (esSuperadmin(actual)) return c.json({ error: 'El superadministrador no se puede eliminar' }, 400);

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