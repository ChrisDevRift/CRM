// api/src/routes/resena.ts
// Página pública de opinión: GET /r/:token y POST /r/:token. Sin sesión: el token es el permiso.
import { Hono } from "hono";
import type { Bindings } from "../types";
import { cfgNum, cfgTexto } from "../lib/config";
import { paginaResena, type DatosPagina } from "../lib/resena-html";
import {
  segundosDeEspera,
  registrarFallo,
  MAX_FALLOS_IP,
} from "../lib/throttle";

export const resenaRoutes = new Hono<{ Bindings: Bindings }>();

const CABECERAS = {
  "Content-Security-Policy":
    "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
  "X-Robots-Tag": "noindex, nofollow",
  "Cache-Control": "no-store",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
};

type Fila = {
  id: number;
  estado: string;
  idioma: string;
  created_at: string;
  codigo: string;
  origen: string;
  destino: string;
  fecha_servicio: string;
  cliente_nombre: string;
};

async function cargar(db: D1Database, token: string): Promise<Fila | null> {
  if (!/^[a-f0-9]{64}$/.test(token)) return null;
  return db
    .prepare(
      `SELECT c.id, c.estado, c.idioma, c.created_at, r.codigo, r.origen, r.destino, r.fecha_servicio, k.nombre AS cliente_nombre
       FROM comentario c JOIN reserva r ON r.id = c.reserva_id JOIN cliente k ON k.id = c.cliente_id
       WHERE c.token = ?`,
    )
    .bind(token)
    .first<Fila>();
}

const primerNombre = (n: string) => n.trim().split(/\s+/)[0] ?? "";
const fecha = (f: string) => f.split("-").reverse().join("/");
const idioma = (
  q: string | undefined,
  guardado: string | undefined,
): "es" | "en" =>
  q === "en" || q === "es" ? q : guardado === "en" ? "en" : "es";

function pagina(
  c: { html: (h: string, s?: any, hd?: any) => Response },
  datos: DatosPagina,
  status = 200,
) {
  return c.html(paginaResena(datos), status, CABECERAS);
}

async function manejar(c: any, enviado: boolean) {
  const db: D1Database = c.env.DB;
  const ip = c.req.header("cf-connecting-ip") ?? "desconocida";
  const claveIp = `res:${ip}`;
  const marca = cfgTexto("negocio.nombre");
  const base = {
    marca,
    google: cfgTexto("comentarios.link_google") || undefined,
    tripadvisor: cfgTexto("comentarios.link_tripadvisor") || undefined,
  };
  const lang0 = idioma(c.req.query("lang"), undefined);

  if ((await segundosDeEspera(db, [claveIp])) > 0)
    return pagina(c, { ...base, vista: "limite", lang: lang0 }, 429);

  const fila = await cargar(db, c.req.param("token"));
  if (!fila) {
    await registrarFallo(db, claveIp, MAX_FALLOS_IP);
    return pagina(c, { ...base, vista: "noencontrado", lang: lang0 }, 404);
  }

  const lang = idioma(c.req.query("lang"), fila.idioma);
  const datos: DatosPagina = {
    ...base,
    vista: "form",
    lang,
    nombreCliente: primerNombre(fila.cliente_nombre),
    viaje: `${fila.origen} → ${fila.destino} · ${fecha(fila.fecha_servicio)}`,
  };

  if (fila.estado !== "solicitado") return pagina(c, { ...datos, vista: "ya" });
  const vence =
    new Date(fila.created_at.replace(" ", "T") + "Z").getTime() +
    cfgNum("comentarios.dias_vigencia") * 86_400_000;
  if (Date.now() > vence) return pagina(c, { ...datos, vista: "vencido" });

  if (!enviado) return pagina(c, datos);

  // ── POST ──
  // Con Referrer-Policy: no-referrer el navegador manda "Origin: null" en el POST del propio formulario.
  const origin = c.req.header("origin");
  if (origin && origin !== "null" && origin !== new URL(c.req.url).origin)
    return c.text("Forbidden", 403);

  const body = await c.req.parseBody();
  const langForm = body.lang === "en" ? "en" : "es";
  if (String(body.web ?? "") !== "")
    return pagina(c, { ...datos, vista: "gracias", lang: langForm }); // trampa para bots

  const cal = parseInt(String(body.calificacion ?? ""), 10);
  const texto = String(body.texto ?? "")
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "")
    .trim()
    .slice(0, 800);
  const nombre =
    String(body.nombre ?? "")
      .replace(/[\r\n\t]/g, " ")
      .trim()
      .slice(0, 40) || primerNombre(fila.cliente_nombre);
  const consent = body.consent === "on";
  const valores = { calificacion: cal, texto, nombre, consent };

  if (!(cal >= 1 && cal <= 5)) {
    const msg =
      langForm === "en"
        ? "Please choose a rating from 1 to 5 stars."
        : "Elige una calificación de 1 a 5 estrellas.";
    return pagina(c, { ...datos, lang: langForm, valores, error: msg }, 400);
  }

  const res = await db
    .prepare(
      `UPDATE comentario SET estado = 'recibido', calificacion = ?, texto = ?, nombre_mostrado = ?, consentimiento = ?,
         idioma = ?, respondido_at = datetime('now') WHERE id = ? AND estado = 'solicitado'`,
    )
    .bind(cal, texto || null, nombre, consent ? 1 : 0, langForm, fila.id)
    .run();
  if (res.meta.changes === 0)
    return pagina(c, { ...datos, vista: "ya", lang: langForm });
  return pagina(c, { ...datos, vista: "gracias", lang: langForm });
}

resenaRoutes.get("/:token", (c) => manejar(c, false));
resenaRoutes.post("/:token", (c) => manejar(c, true));
