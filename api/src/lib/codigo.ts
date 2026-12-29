// Código de reserva del sitio:  LTR-XXXXXX            (sin landing)
//                               LTR-XXXXXX-OODD       (con landing)
// OO y DD son los ids de origen y destino (anclas), cada uno en 2 símbolos de base 32,
// con el mismo alfabeto que usa generarCodigo() en el sitio. No es cifrado: es una
// búsqueda en la tabla `ancla`.

export const ALFABETO = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // 32 símbolos, sin I, O, 0, 1

const S = "[ABCDEFGHJKLMNPQRSTUVWXYZ2-9]";
// LTR-XXXXXX [-OODD[0]] [-N]
//  · OODD: ids de origen y destino de la landing
//  · 0 tras OODD: el cliente cambió origen y/o destino (el 0 no existe en el alfabeto)
//  · -N: número de tramo en reservas de varios traslados (1 a 10)
const RE_LANDING = new RegExp(
  `^LTR-${S}{6}-(${S}{2})(${S}{2})(0)?(?:-(\\d{1,2}))?$`,
);
const decodificar = (par: string) =>
  ALFABETO.indexOf(par[0]) * 32 + ALFABETO.indexOf(par[1]);
/** Ids de origen y destino de la landing, o null si el código no trae landing.
 *  `modificada` = true: la ruta reservada ya no es la de la landing. */
export function decodificarCodigo(
  codigo: string,
): { origenId: number; destinoId: number; modificada: boolean } | null {
  const m = RE_LANDING.exec(String(codigo).trim().toUpperCase());
  if (!m) return null;
  return {
    origenId: decodificar(m[1]),
    destinoId: decodificar(m[2]),
    modificada: m[3] === "0",
  };
}

/** id (0–1023) → 2 símbolos. Lo usa el CRM solo en pruebas; el sitio tiene su propia copia. */
export function codificarId(id: number): string {
  return ALFABETO[Math.floor(id / 32)] + ALFABETO[id % 32];
}

/** Código para reservas creadas a mano: LTR-M + 5 símbolos (10 caracteres, como los del sitio sin landing). */
export function generarCodigoManual(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(5));
  return "LTR-M" + [...bytes].map((b) => ALFABETO[b % 32]).join("");
}
