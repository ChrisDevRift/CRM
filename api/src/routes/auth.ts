//api/src/routes/auth.ts
import { Hono } from 'hono';
import type { Bindings } from '../types';
import { verifyPassword, hashPassword } from '../lib/crypto';
import {
  crearSesion, cerrarSesion, requireAuth, idSesionActual, type UsuarioSesion,
} from '../lib/auth';
import {
  segundosDeEspera, registrarFallo, limpiarFallos, MAX_FALLOS_EMAIL, MAX_FALLOS_IP,
} from '../lib/throttle';
import { errorPassword } from '../lib/password';
import { registrarActividad } from '../lib/actividad';

export const authRoutes = new Hono<{
  Bindings: Bindings;
  Variables: { usuario: UsuarioSesion };
}>();

authRoutes.post('/login', async (c) => {
  const body = await c.req.json<{ email?: string; password?: string }>().catch(() => null);
  if (!body?.email || !body?.password) {
    return c.json({ error: 'Falta email o password' }, 400);
  }

  const correo = body.email.toLowerCase().trim().slice(0, 200);
  const ip = c.req.header('cf-connecting-ip') ?? 'desconocida';
  const claveCorreo = `email:${correo}`;
  const claveIp = `ip:${ip}`;

  // Primero el límite de intentos: es barato y evita gastar CPU verificando contraseñas.
  const espera = await segundosDeEspera(c.env.DB, [claveCorreo, claveIp]);
  if (espera > 0) {
    c.header('Retry-After', String(espera));
    return c.json(
      { error: `Demasiados intentos. Intenta de nuevo en ${Math.ceil(espera / 60)} min.`, retry_after: espera },
      429,
    );
  }

  const usuario = await c.env.DB.prepare(
    'SELECT id, nombre, email, password_hash, rol, activo, debe_cambiar_password FROM usuario WHERE email = ?',
  )
    .bind(correo)
    .first<{
      id: number;
      nombre: string;
      email: string;
      password_hash: string;
      rol: 'admin' | 'agente';
      activo: number;
      debe_cambiar_password: number;
    }>();

  // Mismo mensaje tanto si el usuario no existe como si la contraseña es
  // incorrecta — no le damos pistas a quien intenta adivinar credenciales.
  const rechazar = async () => {
    await registrarFallo(c.env.DB, claveCorreo, MAX_FALLOS_EMAIL);
    await registrarFallo(c.env.DB, claveIp, MAX_FALLOS_IP);
    registrarActividad(c, usuario?.id ?? null, 'login.fallido', { detalle: { email: correo } });
    return c.json({ error: 'Credenciales inválidas' }, 401);
  };

  if (!usuario || !usuario.activo) return rechazar();
  if (!(await verifyPassword(body.password, usuario.password_hash))) return rechazar();

  await limpiarFallos(c.env.DB, claveCorreo);
  await crearSesion(c, usuario.id);
  await c.env.DB.prepare("UPDATE usuario SET ultimo_acceso = datetime('now') WHERE id = ?")
    .bind(usuario.id)
    .run();
  registrarActividad(c, usuario.id, 'login.ok');

  return c.json({
    usuario: {
      id: usuario.id,
      nombre: usuario.nombre,
      email: usuario.email,
      rol: usuario.rol,
      debeCambiarPassword: usuario.debe_cambiar_password === 1,
    },
  });
});

authRoutes.post('/logout', async (c) => {
  await cerrarSesion(c);
  return c.json({ status: 'ok' });
});

// Para que el panel confirme al cargar si sigue habiendo sesión activa.
authRoutes.get('/me', requireAuth(), async (c) => {
  return c.json({ usuario: c.get('usuario') });
});

// Cambio de contraseña propio. Cierra las demás sesiones del usuario y quita la marca de provisional.
// Responde 400 (no 401) si la contraseña actual falla, para que el panel no lo confunda con sesión vencida.
authRoutes.post('/cambiar-password', requireAuth(), async (c) => {
  const u = c.get('usuario');
  const body = await c.req.json<{ actual?: string; nueva?: string }>().catch(() => null);
  if (!body?.actual || !body?.nueva) {
    return c.json({ error: 'Falta la contraseña actual o la nueva' }, 400);
  }

  const clave = `pw:${u.id}`;
  const espera = await segundosDeEspera(c.env.DB, [clave]);
  if (espera > 0) {
    c.header('Retry-After', String(espera));
    return c.json({ error: `Demasiados intentos. Intenta de nuevo en ${Math.ceil(espera / 60)} min.` }, 429);
  }

  const fila = await c.env.DB.prepare('SELECT password_hash FROM usuario WHERE id = ?')
    .bind(u.id)
    .first<{ password_hash: string }>();
  if (!fila || !(await verifyPassword(body.actual, fila.password_hash))) {
    await registrarFallo(c.env.DB, clave, MAX_FALLOS_EMAIL);
    return c.json({ error: 'La contraseña actual no es correcta' }, 400);
  }

  const err = errorPassword(body.nueva);
  if (err) return c.json({ error: err }, 400);
  if (body.nueva === body.actual) {
    return c.json({ error: 'La nueva contraseña debe ser distinta de la actual' }, 400);
  }

  const hash = await hashPassword(body.nueva);
  const sesionActual = (await idSesionActual(c)) ?? '';
  await c.env.DB.batch([
    c.env.DB.prepare('UPDATE usuario SET password_hash = ?, debe_cambiar_password = 0 WHERE id = ?').bind(hash, u.id),
    c.env.DB.prepare('DELETE FROM sesion WHERE usuario_id = ? AND id != ?').bind(u.id, sesionActual),
  ]);
  await limpiarFallos(c.env.DB, clave);
  registrarActividad(c, u.id, 'password.cambiar', { entidad: 'usuario', entidadId: u.id });

  return c.json({ status: 'ok' });
});