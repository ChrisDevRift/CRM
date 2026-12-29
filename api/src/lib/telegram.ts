// api/src/lib/telegram.ts
const API = 'https://api.telegram.org';

/** Escapa lo único que Telegram exige en modo HTML. */
export const escHtml = (v: unknown) =>
  String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export async function tgLlamar(
  token: string,
  metodo: string,
  cuerpo: Record<string, unknown> = {},
): Promise<{ ok: boolean; resultado?: unknown; error?: string }> {
  try {
    const res = await fetch(`${API}/bot${token}/${metodo}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(cuerpo),
      signal: AbortSignal.timeout(10_000),
    });
    const data = (await res.json().catch(() => ({}))) as { ok?: boolean; result?: unknown; description?: string };
    return data.ok ? { ok: true, resultado: data.result } : { ok: false, error: data.description ?? `HTTP ${res.status}` };
  } catch (e) {
    return { ok: false, error: `Red: ${String(e).slice(0, 120)}` };
  }
}

export async function enviarTelegram(
  token: string,
  chatId: string | number,
  html: string,
  hilo = 0, // tema del grupo; 0 = chat general
): Promise<boolean> {
  const r = await tgLlamar(token, 'sendMessage', {
    chat_id: chatId,
    text: html,
    parse_mode: 'HTML',
    disable_web_page_preview: true,
    ...(hilo ? { message_thread_id: hilo } : {}),
  });
  if (!r.ok) console.error('telegram sendMessage:', r.error);
  return r.ok;
}