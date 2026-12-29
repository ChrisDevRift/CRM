// api/src/lib/extras.ts
// Tarifa (Economy / Premium), sillas para niños y bebidas de cortesía. Reglas iguales a las del worker de pagos:
//  - Sillas: con costo, en cualquier tarifa y vehículo, máximo 5 por traslado, sin descuento de cupón.
//  - Bebidas: sin costo, una por pasajero, solo con tarifa Premium Y vehículo Luxury VIP.
import type { Bindings } from "../types";
import { mxnPorUsd, mxnPorCad } from "./moneda";

export type Tarifa = "economy" | "premium";

export const CAMPOS_SILLAS = [
  "sillas_bebe",
  "sillas_nino",
  "sillas_booster",
] as const;
export const CAMPOS_BEBIDAS = [
  "bebidas_agua",
  "bebidas_refresco",
  "bebidas_cerveza",
] as const;
export type CampoSilla = (typeof CAMPOS_SILLAS)[number];
export type CampoBebida = (typeof CAMPOS_BEBIDAS)[number];
export type Sillas = Record<CampoSilla, number>;
export type Bebidas = Record<CampoBebida, number>;
export type ExtrasFila = Sillas &
  Bebidas & { tarifa: Tarifa | null; precio_sillas: number };

/** Columnas para un SELECT con el alias r de la tabla reserva. */
export const COLS_EXTRAS = [
  "tarifa",
  ...CAMPOS_SILLAS,
  "precio_sillas",
  ...CAMPOS_BEBIDAS,
]
  .map((c) => `r.${c}`)
  .join(", ");
/** Nombre del vehículo con su tarifa ("Luxury VIP · Premium"). Alias r = reserva, v = vehiculo. */
export const SQL_VEHICULO = `v.label || CASE r.tarifa WHEN 'premium' THEN ' · Premium' WHEN 'economy' THEN ' · Economy' ELSE '' END`;

export const MAX_SILLAS = 5; // MAX_SILLAS del worker
const SILLA_USD_SENCILLO = 18; // mantener igual que el worker
const SILLA_USD_REDONDO = 25;
const VEHICULO_CON_BEBIDAS = "luxVip";

// El texto en español es el mismo que escribe el worker en las notas: se usa también para leerlo.
const ETQ: Record<CampoSilla | CampoBebida, { es: string; en: string }> = {
  sillas_bebe: { es: "Bebé 0-1", en: "Infant 0-1" },
  sillas_nino: { es: "Niño 1-4", en: "Toddler 1-4" },
  sillas_booster: { es: "Booster 4+", en: "Booster 4+" },
  bebidas_agua: { es: "Agua", en: "Water" },
  bebidas_refresco: { es: "Refresco", en: "Soft drink" },
  bebidas_cerveza: { es: "Cerveza", en: "Beer" },
};

type Parcial = Partial<Record<CampoSilla | CampoBebida, number | null>>;
const suma = (o: Parcial, campos: readonly (CampoSilla | CampoBebida)[]) =>
  campos.reduce((a, k) => a + (Number(o[k]) || 0), 0);
export const totalSillas = (o: Parcial) => suma(o, CAMPOS_SILLAS);
export const totalBebidas = (o: Parcial) => suma(o, CAMPOS_BEBIDAS);

const lista = (
  o: Parcial,
  campos: readonly (CampoSilla | CampoBebida)[],
  idioma: "es" | "en",
) =>
  campos
    .filter((k) => Number(o[k]) > 0)
    .map((k) => `${ETQ[k][idioma]} x${o[k]}`)
    .join(", ");
/** "Sillas: Bebé 0-1 x1, Booster 4+ x2" ("" si no hay) */
export function textoSillas(o: Parcial, idioma: "es" | "en" = "es"): string {
  const t = lista(o, CAMPOS_SILLAS, idioma);
  return t && `${idioma === "es" ? "Sillas" : "Child seats"}: ${t}`;
}
/** "Bebidas: Agua x2, Cerveza x1" ("" si no hay) */
export function textoBebidas(o: Parcial, idioma: "es" | "en" = "es"): string {
  const t = lista(o, CAMPOS_BEBIDAS, idioma);
  return t && `${idioma === "es" ? "Bebidas" : "Drinks"}: ${t}`;
}

export const listaBebidas = (o: Parcial, idioma: "es" | "en" = "es") =>
  CAMPOS_BEBIDAS.filter((k) => Number(o[k]) > 0).map((k) => ({
    cantidad: Number(o[k]),
    nombre: ETQ[k][idioma],
  }));

/** Las sillas como partidas con su costo (la última absorbe el redondeo para que sumen precio_sillas). */
export function partidasSillas(
  o: Parcial & { precio_sillas?: number | null },
  idioma: "es" | "en" = "es",
): { nombre: string; cantidad: number; subtotal: number }[] {
  const n = totalSillas(o);
  const total = Number(o.precio_sillas) || 0;
  let resto = total;
  const usados = CAMPOS_SILLAS.filter((k) => Number(o[k]) > 0);
  return usados.map((k, i) => {
    const cantidad = Number(o[k]);
    const subtotal =
      i === usados.length - 1
        ? Math.round(resto * 100) / 100
        : Math.round(((total * cantidad) / n) * 100) / 100;
    resto -= subtotal;
    return {
      nombre: `${idioma === "es" ? "Silla" : "Child seat"} ${ETQ[k][idioma]}`,
      cantidad,
      subtotal,
    };
  });
}

/** Comprueba las reglas de una reserva hecha o editada por el equipo. null = todo bien. */
export function validarExtras(
  o: Parcial & {
    tarifa?: unknown;
    vehiculo_id?: unknown;
    pasajeros?: unknown;
  },
): string | null {
  if (totalSillas(o) > MAX_SILLAS)
    return `máximo ${MAX_SILLAS} sillas por traslado`;
  const beb = totalBebidas(o);
  if (!beb) return null;
  if (o.tarifa !== "premium" || o.vehiculo_id !== VEHICULO_CON_BEBIDAS)
    return "las bebidas de cortesía son solo para la tarifa Premium en Luxury VIP";
  if (beb > (Number(o.pasajeros) || 0))
    return "solo se incluye una bebida por pasajero";
  return null;
}

// ── Lo que llega del worker de pagos ─────────────────────────────────────
/** El nombre del vehículo trae la tarifa cobrada ("LUXURY VIP · Premium"); si no, se usa el campo tarifa. */
export function leerTarifa(vehiculo: unknown, tarifa: unknown): Tarifa | null {
  const m = /·\s*(premium|economy)\s*$/i.exec(String(vehiculo ?? ""));
  const t = (m?.[1] ?? String(tarifa ?? "")).trim().toLowerCase();
  return t === "premium" || t === "economy" ? t : null;
}

const vacios = (): Sillas & Bebidas => ({
  sillas_bebe: 0,
  sillas_nino: 0,
  sillas_booster: 0,
  bebidas_agua: 0,
  bebidas_refresco: 0,
  bebidas_cerveza: 0,
});
/** El worker escribe "Bebidas: … · Sillas: … · " al inicio de las notas: se separa de lo que escribió el cliente. */
export function separarExtras(notas: unknown): {
  extras: Sillas & Bebidas;
  resto: string;
} {
  const extras = vacios();
  const partes = String(notas ?? "").split(" · ");
  while (partes.length) {
    const m = /^(Bebidas|Sillas): (.+)$/.exec(partes[0].trim());
    if (!m) break;
    const campos: readonly (CampoSilla | CampoBebida)[] =
      m[1] === "Sillas" ? CAMPOS_SILLAS : CAMPOS_BEBIDAS;
    const leidos = m[2].split(", ").map((x) => {
      const y = /^(.+) x(\d{1,3})$/.exec(x);
      const k = y && campos.find((c) => ETQ[c].es === y[1]);
      return k ? ([k, Number(y![2])] as const) : null;
    });
    if (leidos.some((x) => !x)) break; // no lo escribió el worker: es texto del cliente
    for (const x of leidos) extras[x![0]] = x![1];
    partes.shift();
  }
  return { extras, resto: partes.join(" · ").trim() };
}

/**
 * Extras y notas de una reserva que llega del worker. En multi-ruta las notas son
 * "generales | del traslado" y las generales son copia del traslado 1: solo cuentan las de ESTE traslado,
 * que el worker manda aparte en `notasTramo`.
 */
export function extrasDelWorker(
  body: Record<string, unknown>,
  tramoIndice: number | null,
): { extras: Sillas & Bebidas; notas: string } {
  const notas = String(body.notas ?? "").trim();
  if (tramoIndice === null) {
    const s = separarExtras(notas);
    return { extras: s.extras, notas: s.resto };
  }
  const partes = notas.split(" | ");
  let propias: string;
  if (body.notasTramo !== undefined) propias = String(body.notasTramo ?? "");
  else if (tramoIndice === 1 || partes.length > 1)
    propias = partes[partes.length - 1];
  // Worker sin `notasTramo` y una sola nota: no se sabe si es de este traslado. Se deja el texto intacto.
  else return { extras: vacios(), notas };
  const limpias = partes.map((p) => separarExtras(p).resto).filter(Boolean);
  return {
    extras: separarExtras(propias).extras,
    notas: [...new Set(limpias)].join(" | "),
  };
}

// ── Precio de las sillas ─────────────────────────────────────────────────
// En MXN y CAD el worker convierte con las tasas del CRM o, si no pudo leerlas, con su respaldo: se le pregunta cuáles usa.
let tasas: { t: number; mxn: number; cad: number } | null = null;
async function tasasWorker(env: Bindings): Promise<{ mxn: number; cad: number }> {
  if (tasas && Date.now() - tasas.t < 60_000) return tasas;
  try {
    const base = (env.PAYMENTS_WORKER_URL || "").replace(/\/+$/, "");
    const res = await fetch(`${base}/config`, {
      signal: AbortSignal.timeout(3000),
    });
    const d = (await res.json()) as { tcMXN?: number; tcCAD?: number };
    if (!(Number(d.tcMXN) > 0 && Number(d.tcCAD) > 0)) throw new Error("tasas");
    tasas = { t: Date.now(), mxn: Number(d.tcMXN), cad: Number(d.tcCAD) };
    return tasas;
  } catch {
    return { mxn: mxnPorUsd(), cad: mxnPorUsd() / mxnPorCad() };
  }
}
export async function precioSillas(
  env: Bindings,
  n: number,
  moneda: string,
  redondo: boolean,
): Promise<number> {
  if (!(n > 0)) return 0;
  const usd = redondo ? SILLA_USD_REDONDO : SILLA_USD_SENCILLO;
  if (moneda !== "MXN" && moneda !== "CAD") return n * usd;
  const t = await tasasWorker(env);
  return n * Math.round(usd * (moneda === "MXN" ? t.mxn : t.cad));
}
