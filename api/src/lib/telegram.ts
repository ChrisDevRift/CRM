// api/src/lib/telegram.ts
const API = 'https://api.telegram.org';

/** Escapa lo único que Telegram exige en modo HTML. */
export const escHtml = (v: unknown) =>
  String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export async function tgLlamar(
  token: string,
  metodo: string,
  cuerpo: Record<string, unknown> = {},
): Promise<{ ok: boolean; resultado?: unknown; error?: string; esperar?: number }> {
  try {
    const res = await fetch(`${API}/bot${token}/${metodo}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(cuerpo),
      signal: AbortSignal.timeout(10_000),
    });
    const data = (await res.json().catch(() => ({}))) as { ok?: boolean; result?: unknown; description?: string; parameters?: { retry_after?: number } };
    return data.ok
      ? { ok: true, resultado: data.result }
      : { ok: false, error: data.description ?? `HTTP ${res.status}`, esperar: data.parameters?.retry_after };
  } catch (e) {
    return { ok: false, error: `Red: ${String(e).slice(0, 120)}` };
  }
}

/** Envía un PDF como documento. Espera y reintenta una vez si Telegram pide bajar el ritmo. */
export async function enviarPdf(
  token: string,
  chatId: string,
  pdf: ArrayBuffer,
  nombre: string,
  textoHtml: string,
  hilo = 0,
): Promise<boolean> {
  for (let intento = 1; ; intento++) {
    const fd = new FormData();
    fd.append('chat_id', chatId);
    if (hilo) fd.append('message_thread_id', String(hilo));
    fd.append('caption', textoHtml);
    fd.append('parse_mode', 'HTML');
    fd.append('document', new Blob([pdf], { type: 'application/pdf' }), nombre);
    try {
      const res = await fetch(`${API}/bot${token}/sendDocument`, { method: 'POST', body: fd, signal: AbortSignal.timeout(15_000) });
      const data = (await res.json().catch(() => ({}))) as { ok?: boolean; description?: string; parameters?: { retry_after?: number } };
      if (data.ok) return true;
      const esperar = data.parameters?.retry_after;
      if (intento === 1 && esperar && esperar <= 5) {
        await new Promise((ok) => setTimeout(ok, esperar * 1000));
        continue;
      }
      console.error('telegram sendDocument:', data.description ?? `HTTP ${res.status}`);
    } catch (e) {
      console.error('telegram sendDocument:', String(e).slice(0, 120));
    }
    return false;
  }
}

// ── Mensajes largos ──────────────────────────────────────────────────────
// Telegram acepta 4096 caracteres visibles por mensaje y solo respeta las primeras 100 marcas de formato.
const MAX_LETRAS = 3900; // deja lugar para "Parte 2 de 3 · CÓDIGO"
const MAX_MARCAS = 80;
const letras = (h: string) => h.replace(/<[^>]+>/g, '').replace(/&[a-z]+;/g, '_').length;
const marcas = (h: string) => (h.match(/<[a-z]/g) ?? []).length;
const cabe = (h: string) => letras(h) <= MAX_LETRAS && marcas(h) <= MAX_MARCAS;

/** Corta un bloque que no cabe entero, en un espacio o renglón, cerrando y reabriendo sus etiquetas. */
function cortarHtml(html: string): string[] {
  const cerrar = (tags: string[]) => tags.map((t) => `</${/^<([a-z]+)/.exec(t)![1]}>`).reverse().join('');
  const out: string[] = [];
  let cur = '';
  let nLetras = 0;
  let nMarcas = 0;
  let abiertas: string[] = [];
  let corte: { pos: number; abiertas: string[] } | null = null;
  for (const x of html.match(/<[^>]+>|&[a-z]+;|[\s\S]/gu) ?? []) {
    const esTag = x.length > 1 && x[0] === '<';
    const abre = esTag && x[1] !== '/';
    if ((!esTag && nLetras >= MAX_LETRAS) || (abre && nMarcas >= MAX_MARCAS)) {
      const c: { pos: number; abiertas: string[] } = corte ?? { pos: cur.length, abiertas: [...abiertas] };
      out.push(cur.slice(0, c.pos).trimEnd() + cerrar(c.abiertas));
      cur = c.abiertas.join('') + cur.slice(c.pos);
      nLetras = letras(cur);
      nMarcas = marcas(cur);
      corte = null;
    }
    cur += x;
    if (!esTag) nLetras += x.length > 2 ? 1 : x.length;
    else if (abre) {
      abiertas = [...abiertas, x];
      nMarcas++;
    } else abiertas = abiertas.slice(0, -1);
    if (/^\s$/.test(x)) corte = { pos: cur.length, abiertas: [...abiertas] };
  }
  if (cur.trim()) out.push(cur);
  return out;
}

/**
 * Junta bloques (un traslado, un servicio, el total…) en uno o varios mensajes sin perder nada ni partir
 * un bloque a la mitad. Con varios mensajes, cada uno dice qué parte es; `ref` (HTML) identifica la reserva.
 */
export function partir(bloques: string[], ref = ''): string[] {
  const partes: string[] = [];
  let cur: string | null = null;
  for (const b of bloques.flatMap((x) => (cabe(x) ? [x] : cortarHtml(x)))) {
    const junto: string = cur === null ? b : `${cur}\n${b}`;
    if (cur === null || cabe(junto)) cur = junto;
    else {
      partes.push(cur);
      cur = b;
    }
  }
  if (cur !== null) partes.push(cur);
  const limpias = partes.map((p) => p.trim()).filter(Boolean);
  const n = limpias.length;
  if (n < 2) return limpias;
  const cola = ref ? ` · ${ref}` : '';
  return limpias.map((p, i) =>
    i === 0 ? `${p}\n\n<i>Parte 1 de ${n} · sigue abajo ⬇️</i>` : `📄 <b>Parte ${i + 1} de ${n}</b>${cola}\n${p}`,
  );
}

/** Envía un mensaje o varios, en orden. Se detiene en el primero que falle. */
export async function enviarTelegram(
  token: string,
  chatId: string | number,
  mensaje: string | string[],
  hilo = 0,
): Promise<boolean> {
  for (const html of typeof mensaje === 'string' ? partir([mensaje]) : mensaje)
    if (!(await enviarUno(token, chatId, html, hilo))) return false;
  return true;
}

async function enviarUno(
  token: string,
  chatId: string | number,
  html: string,
  hilo = 0, // tema del grupo; 0 = chat general
): Promise<boolean> {
  const cuerpo = {
    chat_id: chatId,
    text: html,
    parse_mode: 'HTML',
    disable_web_page_preview: true,
    ...(hilo ? { message_thread_id: hilo } : {}),
  };
  let r = await tgLlamar(token, 'sendMessage', cuerpo);
  // Demasiados mensajes seguidos: Telegram dice cuántos segundos esperar.
  if (!r.ok && r.esperar && r.esperar <= 10) {
    await new Promise((ok) => setTimeout(ok, r.esperar! * 1000));
    r = await tgLlamar(token, 'sendMessage', cuerpo);
  }
  // Formato inválido: se manda el mismo texto sin formato, para no perder el aviso.
  if (!r.ok && /can't parse entities/i.test(r.error ?? '')) {
    const { parse_mode: _, ...plano } = cuerpo;
    const texto = html.replace(/<[^>]+>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
    r = await tgLlamar(token, 'sendMessage', { ...plano, text: texto });
  }
  if (!r.ok) console.error('telegram sendMessage:', r.error);
  return r.ok;
}