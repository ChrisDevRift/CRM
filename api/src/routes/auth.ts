//api/src/routes/auth.ts
import { Hono } from 'hono';
import type { Bindings } from '../types';
import { verifyPassword, hashPassword, HASH_FICTICIO } from '../lib/crypto';
import {
  iniciarSesion, cerrarSesion, requireAuth, idSesionActual, type UsuarioSesion,
} from '../lib/auth';
import {
  segundosDeEspera, registrarFallos, limpiarFallos, devolverIntento,
  MAX_FALLOS_EMAIL, MAX_FALLOS_CORREO_GLOBAL, MAX_FALLOS_IP, VENTANA_SEG,
} from '../lib/throttle';
import { avisoEspera, errorPassword, errorPasswordActual } from '../lib/password';
import { contarAdmins, esSuperadmin, maxAdmins, type Rol } from '../lib/roles';
import { exigirOrigen } from '../lib/origen';
import { EMAIL_RE } from '../lib/config';
import { registrarActividad } from '../lib/actividad';

export const authRoutes = new Hono<{
  Bindings: Bindings;
  Variables: { usuario: UsuarioSesion };
}>();

authRoutes.post('/login', exigirOrigen(), async (c) => {
  const body = await c.req.json<{ email?: string; password?: string }>().catch(() => null);
  if (typeof body?.email !== 'string' || typeof body.password !== 'string' || !body.email || !body.password) {
    return c.json({ error: 'Falta email o password' }, 400);
  }

  const correo = body.email.toLowerCase().trim().slice(0, 200);
  const ip = c.req.header('cf-connecting-ip') ?? 'desconocida';
  const clavePar = `par:${correo}|${ip}`;
  const claveCorreo = `email:${correo}`;
  const claveIp = `ip:${ip}`;
  const claves = [
    { clave: clavePar, maximo: MAX_FALLOS_EMAIL },
    { clave: claveCorreo, maximo: MAX_FALLOS_CORREO_GLOBAL },
    { clave: claveIp, maximo: MAX_FALLOS_IP },
  ];
  const bloqueado = (espera: number) => {
    c.header('Retry-After', String(espera));
    return c.json({ error: avisoEspera(espera), retry_after: espera }, 429);
  };

  // Primero el límite de intentos: es barato y evita gastar CPU verificando contraseñas.
  const espera = await segundosDeEspera(c.env.DB, claves.map((k) => k.clave));
  if (espera > 0) return bloqueado(espera);

  // Se cuenta como fallo por adelantado y se descuenta si acierta: así, muchos intentos lanzados a la vez
  // tampoco pasan del límite.
  const conteos = await registrarFallos(c.env.DB, claves);
  if (conteos.some((n, i) => n > claves[i].maximo)) return bloqueado(VENTANA_SEG);

  const usuario = await c.env.DB.prepare(
    `SELECT id, nombre, email, password_hash, rol, activo, debe_cambiar_password,
            (debe_cambiar_password = 1 AND password_expira_at IS NOT NULL
             AND password_expira_at <= datetime('now')) AS provisional_vencida
     FROM usuario WHERE email = ?`,
  )
    .bind(correo)
    .first<{
      id: number;
      nombre: string;
      email: string;
      password_hash: string;
      rol: Rol;
      activo: number;
      debe_cambiar_password: number;
      provisional_vencida: number;
    }>();

  // Mismo mensaje y mismo tiempo tanto si el usuario no existe como si la contraseña es incorrecta:
  // no le damos pistas a quien intenta adivinar credenciales.
  const correcta = await verifyPassword(body.password, usuario?.password_hash ?? HASH_FICTICIO);
  if (!usuario || !usuario.activo || !correcta) {
    // Quien teclea la contraseña en el campo del correo no debe dejarla escrita en la bitácora.
    const email = EMAIL_RE.test(correo) ? correo : '(formato inválido)';
    registrarActividad(c, usuario?.id ?? null, 'login.fallido', { detalle: { email } });
    return c.json({ error: 'Credenciales inválidas' }, 401);
  }

  await limpiarFallos(c.env.DB, clavePar, claveCorreo);
  await devolverIntento(c.env.DB, claveIp, MAX_FALLOS_IP);

  // Solo se dice a quien ya demostró conocer la contraseña.
  if (usuario.provisional_vencida) {
    registrarActividad(c, usuario.id, 'login.fallido', {
      detalle: { email: correo, motivo: 'contraseña provisional vencida' },
    });
    return c.json(
      {
        error: 'Tu contraseña provisional venció. Pide a un administrador que te genere una nueva.',
        codigo: 'provisional_vencida',
      },
      403,
    );
  }

  await iniciarSesion(c, usuario.id);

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

authRoutes.post('/logout', exigirOrigen(), async (c) => {
  const usuarioId = await cerrarSesion(c);
  if (usuarioId !== null) registrarActividad(c, usuarioId, 'login.salida');
  return c.json({ status: 'ok' });
});

// Para que el panel confirme al cargar si sigue habiendo sesión activa.
authRoutes.get('/me', requireAuth(), async (c) => {
  const usuario = c.get('usuario');
  const google = await c.env.DB.prepare(
    "SELECT email_google, vinculado_en FROM usuario_identidad WHERE usuario_id = ? AND proveedor = 'google'",
  )
    .bind(usuario.id)
    .first<{ email_google: string; vinculado_en: string }>();
  return c.json({
    usuario,
    google: google
      ? { activado: true, email: google.email_google, desde: google.vinculado_en }
      : { activado: false },
    es_superadmin: esSuperadmin(usuario),
    admins_actuales: await contarAdmins(c.env.DB),
    admins_max: maxAdmins(),
  });
});

// Cambio de contraseña propio. Cierra las demás sesiones del usuario y quita la marca de provisional.
authRoutes.post('/cambiar-password', requireAuth(), async (c) => {
  const u = c.get('usuario');
  const body = await c.req.json<{ actual?: string; nueva?: string }>().catch(() => null);
  if (!body?.actual || !body?.nueva) {
    return c.json({ error: 'Falta la contraseña actual o la nueva' }, 400);
  }

  const malActual = await errorPasswordActual(c.env.DB, u.id, String(body.actual));
  if (malActual) {
    if (malActual.espera) c.header('Retry-After', String(malActual.espera));
    return c.json({ error: malActual.error }, malActual.status);
  }

  const err = errorPassword(body.nueva);
  if (err) return c.json({ error: err }, 400);
  if (body.nueva === body.actual) {
    return c.json({ error: 'La nueva contraseña debe ser distinta de la actual' }, 400);
  }

  const hash = await hashPassword(body.nueva);
  const sesionActual = (await idSesionActual(c)) ?? '';
  await c.env.DB.batch([
    c.env.DB.prepare('UPDATE usuario SET password_hash = ?, debe_cambiar_password = 0, password_expira_at = NULL WHERE id = ?').bind(hash, u.id),
    c.env.DB.prepare('DELETE FROM sesion WHERE usuario_id = ? AND id != ?').bind(u.id, sesionActual),
  ]);
  registrarActividad(c, u.id, 'password.cambiar', { entidad: 'usuario', entidadId: u.id });

  return c.json({ status: 'ok' });
});