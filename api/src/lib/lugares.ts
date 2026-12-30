// api/src/lib/lugares.ts
// Lugares que se pueden elegir como origen o destino (anclas del catálogo o Google Places) y su zona de precio.
import zonaAnchors from "../data/zoneAnchors.json";

type AnchorJson = {
  id: number;
  code: string;
  zone: string;
  type?: string;
  label: { en: string; es: string };
  short?: { en: string; es: string };
  aliases?: string[];
  featured?: boolean;
  rank?: number;
  lat: number;
  lng: number;
};
export const ANCLAS = (zonaAnchors as unknown as { anchors: AnchorJson[] })
  .anchors;

// ── Polígonos de zona del worker de precios (los mismos que usa la web para detectar la zona) ──
type Geo = {
  zonasPoligonos: { nombre: string; poligonos: number[][][] }[];
  zonasBlockeadas: string[];
};
const PRECIOS_URL = "https://precios.luxurytransfersriviera.com.mx/precios";
let geoCache: { t: number; data: Geo } | null = null;
/** Lanza un error si el worker de precios no responde. */
export async function leerZonasGeo(): Promise<Geo> {
  if (geoCache && Date.now() - geoCache.t < 3_600_000) return geoCache.data;
  const res = await fetch(PRECIOS_URL, { signal: AbortSignal.timeout(8000) });
  if (!res.ok) throw new Error(String(res.status));
  const d = (await res.json()) as Partial<Geo>;
  const data = {
    zonasPoligonos: d.zonasPoligonos ?? [],
    zonasBlockeadas: d.zonasBlockeadas ?? [],
  };
  geoCache = { t: Date.now(), data };
  return data;
}

// Misma lógica que zonaPorGPS en panel/src/lib/traslado.ts y pricing.js de la web.
function dentro(lon: number, lat: number, poli: number[][]) {
  let d = false;
  for (let i = 0, j = poli.length - 1; i < poli.length; j = i++) {
    const [xi, yi] = poli[i];
    const [xj, yj] = poli[j];
    if (yi > lat !== yj > lat && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi)
      d = !d;
  }
  return d;
}
function nombreZona(geo: Geo, lat: number, lng: number): string | null {
  for (const z of geo.zonasPoligonos)
    for (const p of z.poligonos)
      if (dentro(lng, lat, p))
        return geo.zonasBlockeadas.includes(z.nombre) ? null : z.nombre;
  return null;
}

// ── Lugar elegido de la lista ──────────────────────────────────────────
export type LugarElegido = { ancla?: AnchorJson; lat: number; lng: number };

/**
 * Lee el lugar que acompaña a un cambio de texto: { ancla_id } o { place_id, lat, lng }.
 * null = el texto no salió de la lista. Con un ancla, el texto debe ser el del catálogo.
 */
export function leerLugar(v: unknown, texto: string): LugarElegido | null {
  if (!v || typeof v !== "object") return null;
  const l = v as Record<string, unknown>;
  if (l.ancla_id != null) {
    const a = ANCLAS.find((x) => x.id === l.ancla_id);
    return a && [a.label.es, a.label.en].includes(texto)
      ? { ancla: a, lat: a.lat, lng: a.lng }
      : null;
  }
  const { place_id, lat, lng } = l;
  return typeof place_id === "string" &&
    /^[\w-]{10,500}$/.test(place_id) &&
    typeof lat === "number" &&
    typeof lng === "number" &&
    Math.abs(lat) <= 90 &&
    Math.abs(lng) <= 180
    ? { lat, lng }
    : null;
}

/** Id de la zona de precio del lugar; null si está fuera de las zonas con tarifa. Lanza si no hay polígonos. */
export async function zonaDeLugar(
  db: D1Database,
  l: LugarElegido,
): Promise<number | null> {
  const buscar = async (nombre: string | null) =>
    nombre
      ? ((
          await db
            .prepare("SELECT id FROM zona WHERE nombre = ?")
            .bind(nombre)
            .first<{ id: number }>()
        )?.id ?? null)
      : null;
  return (
    (l.ancla ? await buscar(l.ancla.zone) : null) ??
    (await buscar(nombreZona(await leerZonasGeo(), l.lat, l.lng)))
  );
}
