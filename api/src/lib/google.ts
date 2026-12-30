// api/src/lib/google.ts
// Acceso con Google: dirección de autorización, intercambio del código y validación del id_token (OpenID Connect).
// Los tokens de Google se usan aquí y se descartan: nunca se guardan.
import type { Context } from "hono";
import type { Bindings } from "../types";
import { registrarActividad } from "./actividad";
import { cfgBool } from "./config";
import { origenPanel } from "./origen";
import { enviarTelegram, escHtml } from "./telegram";

const URL_AUTORIZAR = "https://accounts.google.com/o/oauth2/v2/auth";
const URL_TOKEN = "https://oauth2.googleapis.com/token";
const URL_LLAVES = "https://www.googleapis.com/oauth2/v3/certs";
const EMISORES = ["https://accounts.google.com", "accounts.google.com"];
const TOLERANCIA_SEG = 60; // diferencia de reloj aceptada al revisar el vencimiento

/** Sin alguna de estas variables, la función queda deshabilitada. */
export const googleHabilitado = (env: Bindings) =>
  !!env.GOOGLE_CLIENT_ID && !!env.GOOGLE_CLIENT_SECRET && !!origenPanel(env);

const urlRetorno = <E extends { Bindings: Bindings }>(c: Context<E>) =>
  c.env.GOOGLE_REDIRECT_URI ||
  `${new URL(c.req.url).origin}/auth/google/callback`;

function aBase64Url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

const deBase64Url = (s: string) =>
  Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (x) =>
    x.charCodeAt(0),
  );

/** Valor aleatorio de 256 bits, apto para una URL. */
export const aleatorio = () =>
  aBase64Url(crypto.getRandomValues(new Uint8Array(32)));

export async function urlAutorizacion<E extends { Bindings: Bindings }>(
  c: Context<E>,
  e: { state: string; nonce: string; verifier: string },
): Promise<string> {
  const reto = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(e.verifier),
  );
  const q = new URLSearchParams({
    client_id: c.env.GOOGLE_CLIENT_ID!,
    redirect_uri: urlRetorno(c),
    response_type: "code",
    scope: "openid email profile",
    prompt: "select_account",
    state: e.state,
    nonce: e.nonce,
    code_challenge: aBase64Url(new Uint8Array(reto)),
    code_challenge_method: "S256",
  });
  return `${URL_AUTORIZAR}?${q}`;
}

/** Cambia el código por el id_token. Lanza si Google lo rechaza. */
export async function pedirIdToken<E extends { Bindings: Bindings }>(
  c: Context<E>,
  code: string,
  verifier: string,
): Promise<string> {
  const res = await fetch(URL_TOKEN, {
    method: "POST",
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code,
      code_verifier: verifier,
      client_id: c.env.GOOGLE_CLIENT_ID!,
      client_secret: c.env.GOOGLE_CLIENT_SECRET!,
      redirect_uri: urlRetorno(c),
    }),
    signal: AbortSignal.timeout(10_000),
  });
  const d = (await res.json().catch(() => ({}))) as {
    id_token?: unknown;
    error?: unknown;
  };
  if (!res.ok || typeof d.id_token !== "string")
    throw new Error(`token: HTTP ${res.status} ${String(d.error ?? "")}`);
  return d.id_token;
}

// ── Llaves públicas de Google, en memoria hasta que venza su Cache-Control ──
type Llave = JsonWebKey & { kid?: string };
let llaves: Llave[] = [];
let llavesHasta = 0;
let llavesDesde = 0;

async function llavePublica(kid: string): Promise<CryptoKey> {
  const buscar = () => llaves.find((k) => k.kid === kid && k.kty === "RSA");
  const ahora = Date.now();
  // Una llave desconocida puede ser una rotación: se vuelve a pedir, como mucho una vez por minuto.
  if (ahora >= llavesHasta || (!buscar() && ahora - llavesDesde > 60_000)) {
    const res = await fetch(URL_LLAVES, { signal: AbortSignal.timeout(10_000) });
    if (!res.ok) throw new Error(`llaves: HTTP ${res.status}`);
    llaves = ((await res.json()) as { keys: Llave[] }).keys;
    const seg = Number(
      /max-age=(\d+)/.exec(res.headers.get("cache-control") ?? "")?.[1] ?? 300,
    );
    llavesDesde = ahora;
    llavesHasta = ahora + Math.min(seg, 24 * 60 * 60) * 1000;
  }
  const llave = buscar();
  if (!llave) throw new Error("llave desconocida");
  return crypto.subtle.importKey(
    "jwk",
    { kty: "RSA", n: llave.n, e: llave.e },
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["verify"],
  );
}

export type CuentaGoogle = { sub: string; email: string; verificado: boolean };

/** Comprueba firma, emisor, destinatario, vencimiento y nonce. Lanza si algo no cuadra. */
export async function validarIdToken(
  token: string,
  clientId: string,
  nonce: string,
): Promise<CuentaGoogle> {
  const partes = token.split(".");
  if (partes.length !== 3) throw new Error("id_token: formato");
  const leer = (s: string): Record<string, unknown> =>
    JSON.parse(new TextDecoder().decode(deBase64Url(s)));

  const cab = leer(partes[0]);
  if (cab.alg !== "RS256" || typeof cab.kid !== "string")
    throw new Error("id_token: algoritmo");
  const firmaOk = await crypto.subtle.verify(
    "RSASSA-PKCS1-v1_5",
    await llavePublica(cab.kid),
    deBase64Url(partes[2]),
    new TextEncoder().encode(`${partes[0]}.${partes[1]}`),
  );
  if (!firmaOk) throw new Error("id_token: firma");

  const d = leer(partes[1]);
  if (!EMISORES.includes(String(d.iss))) throw new Error("id_token: iss");
  if (d.aud !== clientId) throw new Error("id_token: aud");
  if (typeof d.exp !== "number" || d.exp + TOLERANCIA_SEG <= Date.now() / 1000)
    throw new Error("id_token: exp");
  if (d.nonce !== nonce) throw new Error("id_token: nonce");
  if (typeof d.sub !== "string" || !d.sub || typeof d.email !== "string")
    throw new Error("id_token: datos");
  return {
    sub: d.sub,
    email: d.email.trim().toLowerCase(),
    verificado: d.email_verified === true,
  };
}

/**
 * Deja en actividad la activación o desactivación, y avisa por Telegram al usuario y al superadministrador si
 * tienen su cuenta vinculada. El aviso no retrasa ni hace fallar la respuesta.
 */
export function registrarCambioGoogle<E extends { Bindings: Bindings }>(
  c: Context<E>,
  autorId: number,
  usuario: { id: number; nombre: string; email: string },
  accion: "google.vinculado" | "google.desvinculado",
  motivo?: string,
): void {
  registrarActividad(c, autorId, accion, {
    entidad: "usuario",
    entidadId: usuario.id,
    detalle: { usuario: usuario.email, ...(motivo ? { motivo } : {}) },
  });
  const env = c.env;
  if (!cfgBool("telegram.habilitado") || !env.TELEGRAM_CRM_BOT_TOKEN) return;

  const activo = accion === "google.vinculado";
  const html = [
    `🔐 <b>Acceso con Google ${activo ? "activado" : "desactivado"}</b>`,
    `👤 ${escHtml(usuario.nombre)} (${escHtml(usuario.email)})`,
    ...(motivo ? [`📝 ${escHtml(motivo)}`] : []),
    "",
    "<i>Si no reconoces este cambio, avisa al superadministrador.</i>",
  ].join("\n");
  const avisar = async () => {
    const { results } = await env.DB.prepare(
      `SELECT t.chat_id FROM telegram_enlace t JOIN usuario u ON u.id = t.usuario_id
       WHERE u.activo = 1 AND (u.id = ? OR u.rol = 'superadmin')`,
    )
      .bind(usuario.id)
      .all<{ chat_id: string }>();
    await Promise.all(
      results.map((r) =>
        enviarTelegram(env.TELEGRAM_CRM_BOT_TOKEN, r.chat_id, html),
      ),
    );
  };
  c.executionCtx.waitUntil(
    avisar().catch((e) => console.error("aviso google:", e)),
  );
}
