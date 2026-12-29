// api/src/lib/telefono.ts
// Teléfonos en formato internacional (E.164): +52 + 10 dígitos para México.

/** Devuelve "+<dígitos>" o null si no se puede interpretar. Nunca adivina países distintos de México. */
export function normalizarTelefono(raw: unknown): string | null {
  let s = String(raw ?? "").trim();
  if (!s) return null;
  if (/[^\d+\s().\-]/.test(s)) return null; // letras, "ext", etc.
  const conMas = s.startsWith("+") || s.startsWith("00");
  if (s.startsWith("00")) s = s.slice(2);
  const d = s.replace(/\D/g, "");
  if (!d || d.startsWith("0")) return null;

  if (conMas) {
    // Móviles de México con el "1" antiguo: +521XXXXXXXXXX → +52XXXXXXXXXX
    if (d.length === 13 && d.startsWith("521")) return "+52" + d.slice(3);
    return d.length >= 8 && d.length <= 15 ? "+" + d : null;
  }
  // Sin "+": 10 dígitos = número mexicano
  if (d.length === 10) return "+52" + d;
  if (d.length === 13 && d.startsWith("521")) return "+52" + d.slice(3);
  if (d.length === 12 && d.startsWith("52")) return "+" + d;
  return null;
}

/** Solo dígitos, para comparar números sin importar el formato (últimos 10). */
export const claveTelefono = (t: string | null | undefined): string =>
  String(t ?? "").replace(/\D/g, "").slice(-10);