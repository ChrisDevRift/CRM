// api/src/routes/telegram.ts
import { Hono } from 'hono';
import type { Bindings } from '../types';
import { requireAuth, requireAdmin, type UsuarioSesion } from '../lib/auth';
import { cfgBool, cfgTexto, invalidarConfig } from '../lib/config';
import { registrarActividad } from '../lib/actividad';
import { tgLlamar } from '../lib/telegram';
import { manejarMensaje } from '../lib/telegram-comandos';
import { enviarAlertaWorker, enviarVoucherWorker } from '../lib/telegram-alertas';
import { requireServiceToken } from '../lib/service-auth';

type Env = { Bindings: Bindings; Variables: { usuario: UsuarioSesion } };
export const telegramRoutes = new Hono<Env>();

function igual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

// Telegram llama aquí. Se responde 200 enseguida y el trabajo sigue en segundo plano.
telegramRoutes.post('/webhook', async (c) => {
  if (!cfgBool('telegram.habilitado') || !c.env.TELEGRAM_CRM_BOT_TOKEN) return c.json({ ok: true });
  const secreto = c.req.header('x-telegram-bot-api-secret-token') ?? '';
  if (!c.env.TELEGRAM_WEBHOOK_SECRET || !igual(secreto, c.env.TELEGRAM_WEBHOOK_SECRET)) {
    return c.json({ error: 'No autorizado' }, 401);
  }
  const update = (await c.req.json().catch(() => null)) as { message?: Parameters<typeof manejarMensaje>[1] } | null;
  const msg = update?.message;
  if (msg?.chat && typeof msg.text === 'string') {
    c.executionCtx.waitUntil(manejarMensaje(c.env, msg).catch((e) => console.error('telegram:', e)));
  }
  return c.json({ ok: true });
});

// POST /telegram/alerta-worker  (solo el worker de pagos): publica su alerta en el tema «sistema».
// 503 = no llegó a todos los destinos; el worker la reintenta con la misma clave.
telegramRoutes.post('/alerta-worker', requireServiceToken(), async (c) => {
  const b = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
  const clave = typeof b?.clave === 'string' ? b.clave : '';
  const html = typeof b?.html === 'string' ? b.html.trim() : '';
  const htmlOperacion = typeof b?.html_operacion === 'string' ? b.html_operacion.trim() : '';
  if (!/^[\w-]{8,80}$/.test(clave) || !html) return c.json({ error: 'clave y html son obligatorios' }, 400);
  const resultado = await enviarAlertaWorker(c.env, { clave, html, htmlOperacion: htmlOperacion || null });
  return c.json({ resultado }, resultado === 'fallo' ? 503 : 200);
});

// POST /telegram/voucher-worker?codigo=LTR-XXXX  (solo el worker de pagos): el cuerpo es el PDF tal cual.
const MAX_PDF = 6_500_000;
telegramRoutes.post('/voucher-worker', requireServiceToken(), async (c) => {
  const codigo = c.req.query('codigo') ?? '';
  if (!/^[A-Za-z0-9_-]{3,40}$/.test(codigo)) return c.json({ error: 'codigo inválido' }, 400);
  const pdf = await c.req.arrayBuffer();
  if (pdf.byteLength > MAX_PDF || new TextDecoder().decode(pdf.slice(0, 4)) !== '%PDF') {
    return c.json({ error: 'No es un PDF válido o es demasiado grande' }, 400);
  }
  const etiqueta = (c.req.query('etiqueta') ?? '').slice(0, 30);
  const resultado = await enviarVoucherWorker(c.env, { codigo, pdf, etiqueta });
  return c.json({ resultado }, resultado === 'fallo' ? 503 : 200);
});

// Estado de la cuenta del usuario con sesión
telegramRoutes.get('/estado', requireAuth(), async (c) => {
  const fila = await c.env.DB.prepare('SELECT telegram_usuario, enlazado_at FROM telegram_enlace WHERE usuario_id = ?')
    .bind(c.get('usuario').id)
    .first<{ telegram_usuario: string | null; enlazado_at: string }>();
  return c.json({
    habilitado: cfgBool('telegram.habilitado') && !!c.env.TELEGRAM_CRM_BOT_TOKEN,
    bot: cfgTexto('telegram.bot_usuario'),
    enlazado: !!fila,
    telegram_usuario: fila?.telegram_usuario ?? null,
  });
});

// Código de vinculación (un solo uso, 10 minutos)
telegramRoutes.post('/codigo', requireAuth(), async (c) => {
  if (!cfgBool('telegram.habilitado') || !c.env.TELEGRAM_CRM_BOT_TOKEN) {
    return c.json({ error: 'El bot de Telegram no está activo' }, 409);
  }
  const alfabeto = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // sin 0/O ni 1/I
  const bytes = crypto.getRandomValues(new Uint8Array(8));
  const codigo = Array.from(bytes, (b) => alfabeto[b % alfabeto.length]).join('');
  const uid = c.get('usuario').id;
  await c.env.DB.batch([
    c.env.DB.prepare('DELETE FROM telegram_codigo WHERE usuario_id = ?').bind(uid),
    c.env.DB.prepare("INSERT INTO telegram_codigo (codigo, usuario_id, expira_at) VALUES (?, ?, datetime('now', '+10 minutes'))")
      .bind(codigo, uid),
  ]);
  return c.json({ codigo, expira_min: 10, bot: cfgTexto('telegram.bot_usuario') });
});

telegramRoutes.post('/desvincular', requireAuth(), async (c) => {
  const uid = c.get('usuario').id;
  await c.env.DB.prepare('DELETE FROM telegram_enlace WHERE usuario_id = ?').bind(uid).run();
  registrarActividad(c, uid, 'telegram.desvincular', { entidad: 'usuario', entidadId: uid });
  return c.json({ status: 'ok' });
});

// Registra el webhook en Telegram con la dirección pública de esta API (solo admin, desde el CRM desplegado).
telegramRoutes.post('/registrar', requireAdmin(), async (c) => {
  const token = c.env.TELEGRAM_CRM_BOT_TOKEN;
  const secreto = c.env.TELEGRAM_WEBHOOK_SECRET;
  if (!token || !secreto) {
    return c.json({ ok: false, mensaje: 'Faltan los secretos TELEGRAM_CRM_BOT_TOKEN y TELEGRAM_WEBHOOK_SECRET.' });
  }
  if (!/^[A-Za-z0-9_-]{16,256}$/.test(secreto)) {
    return c.json({ ok: false, mensaje: 'TELEGRAM_WEBHOOK_SECRET debe tener de 16 a 256 caracteres (letras, números, _ y -).' });
  }
  const origen = new URL(c.req.url).origin;
  if (!origen.startsWith('https://')) {
    return c.json({ ok: false, mensaje: 'Telegram solo acepta direcciones HTTPS públicas: hazlo desde el CRM desplegado.' });
  }

  const yo = await tgLlamar(token, 'getMe');
  if (!yo.ok) return c.json({ ok: false, mensaje: `Telegram rechazó el token: ${yo.error}` });
  const r = await tgLlamar(token, 'setWebhook', {
    url: `${origen}/telegram/webhook`,
    secret_token: secreto,
    allowed_updates: ['message'],
    drop_pending_updates: true,
  });
  if (!r.ok) return c.json({ ok: false, mensaje: `No se pudo registrar el webhook: ${r.error}` });

  const usuario = (yo.resultado as { username?: string }).username ?? '';
  await c.env.DB.prepare(
    `INSERT INTO configuracion (clave, valor, actualizado_por, updated_at) VALUES ('telegram.bot_usuario', ?, ?, datetime('now'))
     ON CONFLICT(clave) DO UPDATE SET valor = excluded.valor, actualizado_por = excluded.actualizado_por, updated_at = excluded.updated_at`,
  )
    .bind(usuario, c.get('usuario').id)
    .run();
  invalidarConfig();
  registrarActividad(c, c.get('usuario').id, 'telegram.registrar', { detalle: { bot: usuario } });
  return c.json({ ok: true, bot: usuario, webhook: `${origen}/telegram/webhook` });
});