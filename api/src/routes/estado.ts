// api/src/routes/estado.ts
// Consulta de estado para el cliente. Públicas: GET/POST /estado, GET /e/:token y /e/:token/voucher.
// Para el chatbot: POST /estado/api con el token de servicio.
import { Hono } from "hono";
import type { Bindings } from "../types";
import { cfgBool, cfgTexto } from "../lib/config";
import {
  asegurarTokenEstado,
  consultarPorCodigo,
  consultarPorToken,
  normalizarCodigo,
  TEXTO_ESTADO,
} from "../lib/estado-cliente";
import { paginaEstado, type DatosEstado } from "../lib/estado-html";
import {
  segundosDeEspera,
  registrarFallo,
  MAX_FALLOS_IP,
} from "../lib/throttle";
import { urlVoucher } from "../lib/voucher-datos";

export const estadoRoutes = new Hono<{ Bindings: Bindings }>(); // montada en /estado
export const enlaceEstadoRoutes = new Hono<{ Bindings: Bindings }>(); // montada en /e

const CABECERAS = {
  "Content-Security-Policy":
    "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
  "X-Robots-Tag": "noindex, nofollow",
  "Cache-Control": "no-store",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
};

const idioma = (q: string | undefined, guardado?: string): "es" | "en" =>
  q === "en" || q === "es" ? q : guardado === "en" ? "en" : "es";

const base = () => ({
  marca: cfgTexto("negocio.nombre"),
  whatsapp: cfgTexto("negocio.whatsapp"),
});

const MENSAJES = {
  apagado: {
    es: [
      "No disponible",
      "Esta consulta no está disponible por ahora. Escríbenos por WhatsApp.",
    ],
    en: [
      "Not available",
      "This service is not available right now. Please message us on WhatsApp.",
    ],
  },
  limite: {
    es: ["Demasiados intentos", "Inténtalo de nuevo en unos minutos."],
    en: ["Too many attempts", "Please try again in a few minutes."],
  },
  noencontrado: {
    es: ["No encontramos este enlace", "Revisa que el enlace esté completo."],
    en: [
      "We couldn't find this link",
      "Please check that the link is complete.",
    ],
  },
  vencido: {
    es: [
      "Enlace vencido",
      "Esta reserva ya no está disponible para consulta. Si necesitas ayuda, escríbenos por WhatsApp.",
    ],
    en: [
      "Link expired",
      "This booking is no longer available for lookup. If you need help, message us on WhatsApp.",
    ],
  },
} as const;

function mensaje(
  c: any,
  clave: keyof typeof MENSAJES,
  lang: "es" | "en",
  status: number,
) {
  const [titulo, texto] = MENSAJES[clave][lang];
  return c.html(
    paginaEstado({
      ...base(),
      vista: "mensaje",
      lang,
      mensaje: { titulo, texto },
    }),
    status,
    CABECERAS,
  );
}

function igual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

// Con "Referrer-Policy: no-referrer" el navegador manda "Origin: null" en los POST de la misma página.
const mismoOrigen = (c: any): boolean => {
  const origin = c.req.header("origin");
  return !origin || origin === "null" || origin === new URL(c.req.url).origin;
};

// ── Formulario ────────────────────────────────────────────────────────────

estadoRoutes.get("/", (c) => {
  const lang = idioma(c.req.query("lang"));
  if (!cfgBool("estado.habilitado")) return mensaje(c, "apagado", lang, 404);
  const codigo = normalizarCodigo(c.req.query("c") ?? "") ?? "";
  return c.html(
    paginaEstado({ ...base(), vista: "form", lang, valores: { codigo } }),
    200,
    CABECERAS,
  );
});

estadoRoutes.post("/", async (c) => {
  const form = await c.req.parseBody();
  const lang = form.lang === "en" ? "en" : "es";
  if (!cfgBool("estado.habilitado")) return mensaje(c, "apagado", lang, 404);
  if (!mismoOrigen(c)) return c.text("Forbidden", 403);

  const db = c.env.DB;
  const ip = c.req.header("cf-connecting-ip") ?? "desconocida";
  const codigo = normalizarCodigo(String(form.codigo ?? ""));
  const contacto = String(form.contacto ?? "").slice(0, 120);
  const claveIp = `est:ip:${ip}`;
  const claveCod = `est:cod:${codigo ?? "x"}`;

  if ((await segundosDeEspera(db, [claveIp, claveCod])) > 0)
    return mensaje(c, "limite", lang, 429);

  const r = codigo ? await consultarPorCodigo(db, codigo, contacto) : null;
  if (!r) {
    // Siempre el mismo mensaje: no se revela cuál dato falló ni si el código existe.
    await registrarFallo(db, claveIp, MAX_FALLOS_IP);
    if (codigo) await registrarFallo(db, claveCod, MAX_FALLOS_IP);
    const error =
      lang === "es"
        ? "No encontramos una reserva con esos datos. Revisa el código y el correo o teléfono."
        : "We couldn't find a booking with those details. Please check the code and the email or phone.";
    const datos: DatosEstado = {
      ...base(),
      vista: "form",
      lang,
      error,
      valores: { codigo: codigoPresentado(form.codigo), contacto },
    };
    return c.html(paginaEstado(datos), 404, CABECERAS);
  }
  // Acierto: se redirige al enlace personal, que es la misma vista (con voucher) y se puede guardar.
  const token = await asegurarTokenEstado(db, r.id);
  return c.redirect(`/e/${token}?lang=${lang}`, 303);
});

const codigoPresentado = (v: unknown) =>
  String(v ?? "")
    .toUpperCase()
    .replace(/[^A-Z0-9-]/g, "")
    .slice(0, 30);

// ── Para el chatbot (token de servicio) ───────────────────────────────────

estadoRoutes.post("/api", async (c) => {
  const h = c.req.header("authorization") ?? "";
  const esperado = c.env.CRM_API_TOKEN;
  if (!esperado || !h.startsWith("Bearer ") || !igual(h.slice(7), esperado))
    return c.json({ error: "No autorizado" }, 401);
  if (!cfgBool("estado.habilitado"))
    return c.json({ error: "La consulta de estado está desactivada" }, 503);

  const body = await c.req
    .json<{ codigo?: string; contacto?: string }>()
    .catch(() => null);
  const codigo = normalizarCodigo(String(body?.codigo ?? ""));
  const contacto = String(body?.contacto ?? "").slice(0, 120);
  if (!codigo || !contacto)
    return c.json(
      { error: "Faltan codigo y contacto (correo o teléfono)" },
      400,
    );

  // Aquí no se limita por IP (todas las peticiones vienen del chatbot), solo por código.
  const claveCod = `est:cod:${codigo}`;
  if ((await segundosDeEspera(c.env.DB, [claveCod])) > 0)
    return c.json({ error: "Demasiados intentos para este código" }, 429);

  const r = await consultarPorCodigo(c.env.DB, codigo, contacto);
  if (!r) {
    await registrarFallo(c.env.DB, claveCod, MAX_FALLOS_IP);
    return c.json({ error: "No encontramos una reserva con esos datos" }, 404);
  }
  const t = TEXTO_ESTADO;
  return c.json({
    reserva: r.vista,
    texto: {
      es: t.es[r.vista.estado] ?? null,
      en: t.en[r.vista.estado] ?? null,
    },
  });
});

// ── Enlace personal ───────────────────────────────────────────────────────

async function porToken(c: any) {
  const lang0 = idioma(c.req.query("lang"));
  if (!cfgBool("estado.habilitado"))
    return { resp: mensaje(c, "apagado", lang0, 404) };
  const ip = c.req.header("cf-connecting-ip") ?? "desconocida";
  const claveIp = `est:ip:${ip}`;
  if ((await segundosDeEspera(c.env.DB, [claveIp])) > 0)
    return { resp: mensaje(c, "limite", lang0, 429) };

  const r = await consultarPorToken(c.env.DB, c.req.param("token"));
  if (!r) {
    await registrarFallo(c.env.DB, claveIp, MAX_FALLOS_IP);
    return { resp: mensaje(c, "noencontrado", lang0, 404) };
  }
  if ("vencida" in r) return { resp: mensaje(c, "vencido", lang0, 410) };
  return { r };
}

enlaceEstadoRoutes.get("/:token", async (c) => {
  const x = await porToken(c);
  if (x.resp) return x.resp;
  const r = x.r!;
  const lang = idioma(c.req.query("lang"), r.vista.idioma);
  return c.html(
    paginaEstado({
      ...base(),
      vista: "resultado",
      lang,
      reserva: r.vista,
      token: c.req.param("token"),
    }),
    200,
    CABECERAS,
  );
});

// El voucher ya no se guarda: se redirige a la página del sitio, que lo arma en el navegador.
enlaceEstadoRoutes.get("/:token/voucher", async (c) => {
  const x = await porToken(c);
  if (x.resp) return x.resp;
  const r = x.r!;
  if (!r.vista.tiene_voucher) return c.text("Not found", 404, CABECERAS);
  return c.redirect(urlVoucher(c.req.param("token"), r.vista.idioma), 302);
});
