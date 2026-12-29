// api/src/lib/telegram-formato.ts
// Piezas visuales compartidas por los avisos y las respuestas del bot, para que todos se lean igual.
import { escHtml } from "./telegram";

export const SEP = "━━━━━━━━━━━━━━";

/** Nombre corto de un lugar: lo que va antes de la primera coma (las direcciones de Google son largas). */
export const lugar = (s: string) =>
  escHtml(
    String(s || "")
      .split(",")[0]
      .trim()
      .slice(0, 70),
  );

export const dineroTg = (n: number, m: string) =>
  escHtml(`$${Math.round(n * 100) / 100} ${m}`);

// "2026-12-03" → "jue 3 dic 2026"
export function fechaTg(iso: string | null): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso ?? "");
  if (!m) return iso || "N/A";
  try {
    return new Intl.DateTimeFormat("es-MX", {
      weekday: "short",
      day: "numeric",
      month: "short",
      year: "numeric",
      timeZone: "UTC",
    })
      .format(new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])))
      .replace(/\./g, "")
      .replace(/,/g, "")
      .replace(/ de /g, " ");
  } catch {
    return iso ?? "N/A";
  }
}

/** Ruta corta en negritas y, si las direcciones son más largas, completas en un bloque plegable. */
export function rutaTg(origen: string, destino: string): string[] {
  const L = [`<b>${lugar(origen)} → ${lugar(destino)}</b>`];
  if (lugar(origen) !== escHtml(origen) || lugar(destino) !== escHtml(destino))
    L.push(
      `<blockquote expandable>📍 ${escHtml(origen)}\n🏁 ${escHtml(destino)}</blockquote>`,
    );
  return L;
}
