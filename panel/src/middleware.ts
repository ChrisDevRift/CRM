// panel/src/middleware.ts
// Cabeceras de seguridad de las páginas. Van aquí y no en public/_headers porque Cloudflare Pages no aplica
// ese archivo a lo que genera el servidor, y todas las páginas del panel se generan así.
import { defineMiddleware } from "astro:middleware";
import { API_URL } from "./lib/api";

// En modo de prueba (Report-Only): no bloquea nada, solo anota en la consola del navegador lo que bloquearía.
const CSP = [
  "default-src 'self'",
  "base-uri 'self'",
  "object-src 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
  // 'unsafe-inline': scripts en línea de Layout, AppLayout y los que Astro incrusta por ser pequeños.
  "script-src 'self' 'unsafe-inline' https://*.googleapis.com https://*.gstatic.com",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' https://fonts.gstatic.com",
  "img-src 'self' data: https://*.googleapis.com https://*.gstatic.com",
  `connect-src 'self' ${API_URL ? new URL(API_URL).origin : ""} https://*.googleapis.com`,
].join("; ");

export const onRequest = defineMiddleware(async (_contexto, next) => {
  const res = await next();
  res.headers.set("X-Frame-Options", "DENY");
  res.headers.set("X-Content-Type-Options", "nosniff");
  // Google Maps valida su clave con el origen del sitio: "no-referrer" lo rompería.
  res.headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
  if (res.headers.get("content-type")?.includes("text/html"))
    res.headers.set("Content-Security-Policy-Report-Only", CSP);
  return res;
});
