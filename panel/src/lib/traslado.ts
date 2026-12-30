// panel/src/lib/traslado.ts
// Piezas compartidas por "Nueva reserva" y "Editar reserva": catálogo, zona por polígonos,
// sugerencias propias + Google Places, selector de lugar con zona y botones de vehículo.
import { API_URL } from "./api";

// ── Tipos ──────────────────────────────────────────────────────────────
export type Ancla = {
  id: number;
  code: string;
  zona: string;
  zona_id: number | null;
  tipo: string;
  etiqueta: { en: string; es: string };
  corto: { en: string; es: string };
  alias: string[];
  destacado: boolean;
  rank: number;
  lat: number;
  lng: number;
};
export type Zona = { id: number; nombre: string };
export type Veh = { id: string; label: string; capacidad: string; cap: number };
export type Lugar = {
  texto: string;
  zona_id: number | null;
  ancla_id: number | null;
  tipo: string | null;
  auto: boolean;
  ref?: RefLugar | null; // de qué opción de la lista salió el texto (null = escrito a mano)
};
/** Lo que pide la API para aceptar un cambio de origen o destino. */
export type RefLugar =
  | { ancla_id: number }
  | { place_id: string; lat: number; lng: number };
type Geo = {
  zonasPoligonos: { nombre: string; poligonos: number[][][] }[];
  zonasBlockeadas: string[];
};

// ── Utilidades ─────────────────────────────────────────────────────────
export const $ = <T extends HTMLElement = HTMLElement>(
  s: string,
  r: ParentNode = document,
) => r.querySelector(s) as T;
export const norm = (s: string) =>
  s
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[-_/.,()]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
export const num = (s: string) => (s.trim() === "" ? NaN : Number(s));
export const lugarVacio = (): Lugar => ({
  texto: "",
  zona_id: null,
  ancla_id: null,
  tipo: null,
  auto: true,
});

const TIPOS_PL: Record<string, string> = {
  airport: "Aeropuertos",
  hotel: "Hoteles",
  attraction: "Atracciones",
  zone: "Zonas",
};
const SV = (p: string) =>
  `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${p}</svg>`;
const ICONOS: Record<string, string> = {
  airport: SV(
    '<path d="M17.8 19.2 16 11l3.5-3.5C21 6 21.5 4 21 3c-1-.5-3 0-4.5 1.5L13 8 4.8 6.2c-.5-.1-.9.1-1.1.5l-.3.5c-.2.5-.1 1 .3 1.3L9 12l-2 3H4l-1 1 3 2 2 3 1-1v-3l3-2 3.5 5.3c.3.4.8.5 1.3.3l.5-.2c.4-.3.6-.7.5-1.2z"/>',
  ),
  hotel: SV(
    '<rect x="4" y="2" width="16" height="20" rx="2"/><path d="M9 22v-4h6v4M8 6h.01M12 6h.01M16 6h.01M8 10h.01M12 10h.01M16 10h.01M8 14h.01M12 14h.01M16 14h.01"/>',
  ),
  attraction: SV(
    '<path d="m12 2 3.1 6.3 6.9 1-5 4.9 1.2 6.8-6.2-3.3-6.2 3.3L7 14.2 2 9.3l6.9-1z"/>',
  ),
  zone: SV(
    '<path d="M20 10c0 6-8 12-8 12S4 16 4 10a8 8 0 0 1 16 0z"/><circle cx="12" cy="10" r="3"/>',
  ),
};

// ── Catálogo (zonas, vehículos, anclas, polígonos) ─────────────────────
export const ORDEN_VEH = ["sedan", "van", "familyVan", "sprinter", "luxVip"];
export const catalogo = {
  anclas: [] as Ancla[],
  zonas: [] as Zona[],
  vehiculos: [] as Veh[],
  geo: null as Geo | null,
};

async function pedir(ruta: string) {
  const res = await fetch(`${API_URL}${ruta}`, {
    credentials: "include",
  }).catch(() => null);
  if (res && res.status === 401) {
    window.location.href = "/login";
    throw new Error("401");
  }
  const data = res ? await res.json().catch(() => ({})) : {};
  return { ok: !!res && res.ok, data };
}

/** Carga zonas, vehículos (sin "custom"), anclas y polígonos. false si no hay catálogo. */
export async function cargarCatalogo(): Promise<boolean> {
  const [cat, an, gg] = await Promise.all([
    pedir("/catalogos"),
    pedir("/catalogos/anclas"),
    pedir("/catalogos/zonas-geo"),
  ]);
  if (!cat.ok) return false;
  catalogo.zonas = cat.data.zonas;
  catalogo.vehiculos = (cat.data.vehiculos as any[])
    .filter((v) => v.id !== "custom")
    .map((v) => ({
      ...v,
      cap: Math.max(...String(v.capacidad).match(/\d+/g)!.map(Number)),
    }))
    .sort((a, b) => ORDEN_VEH.indexOf(a.id) - ORDEN_VEH.indexOf(b.id));
  catalogo.anclas = an.ok ? an.data.anclas : [];
  catalogo.geo = gg.ok ? gg.data : null;
  return true;
}

export const zonaNombre = (id: number | null) =>
  catalogo.zonas.find((z) => z.id === id)?.nombre ?? "";
export const esAeropuerto = (l: Lugar) =>
  l.tipo === "airport" || /aeropuerto|airport/i.test(zonaNombre(l.zona_id));

// ── Google Places (API clásica, igual que la web) ──────────────────────
const GKEY = (import.meta.env as any).PUBLIC_GOOGLE_MAPS_KEY as
  string | undefined;
const LIM = { south: 17.9, west: -91.5, north: 21.8, east: -86.5 }; // mismos límites que autocomplete.js
let gListo: Promise<boolean> | null = null;
let gToken: any = null,
  gSvc: any = null,
  gDet: any = null,
  gGeo: any = null;
const enZona = (lat: number, lng: number) =>
  lat >= LIM.south && lat <= LIM.north && lng >= LIM.west && lng <= LIM.east;
function cargarGoogle(): Promise<boolean> {
  if (!GKEY) return Promise.resolve(false);
  gListo ??= new Promise<boolean>((ok) => {
    if ((window as any).google?.maps?.places) return ok(true);
    (window as any).__crmMapsListo = () => ok(true);
    const sc = document.createElement("script");
    sc.src = `https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(GKEY)}&libraries=places&callback=__crmMapsListo`;
    sc.async = true;
    sc.onerror = () => ok(false);
    document.head.appendChild(sc);
  });
  return gListo;
}
// La web pide "establishment" y "geocode"; la API clásica no deja mezclarlos en una sola petición, así que van dos y se juntan.
async function buscarGoogle(q: string): Promise<any[]> {
  if (!(await cargarGoogle())) return [];
  const g = (window as any).google.maps;
  gSvc ??= new g.places.AutocompleteService();
  gToken ??= new g.places.AutocompleteSessionToken();
  const pedirTipos = (types: string[]) =>
    new Promise<any[]>((ok) =>
      gSvc.getPlacePredictions(
        {
          input: q,
          sessionToken: gToken,
          types,
          componentRestrictions: { country: "mx" },
          locationRestriction: new g.LatLngBounds(
            { lat: LIM.south, lng: LIM.west },
            { lat: LIM.north, lng: LIM.east },
          ),
        },
        (res: any[] | null) => ok(res ?? []),
      ),
    );
  const [a, b] = await Promise.all([
    pedirTipos(["establishment"]),
    pedirTipos(["geocode"]),
  ]);
  const vistos = new Set<string>();
  const out: any[] = [];
  for (const p of [
    ...a.slice(0, 3),
    ...b.slice(0, 3),
    ...a.slice(3),
    ...b.slice(3),
  ])
    if (!vistos.has(p.place_id)) {
      vistos.add(p.place_id);
      out.push(p);
    }
  return out.slice(0, 5);
}
// Coordenadas y estado del lugar elegido (mismos campos que la web: name, geometry, address_components)
function detallesGoogle(
  p: any,
): Promise<{ lat: number; lng: number; comps: any[] } | null> {
  const g = (window as any).google.maps;
  gDet ??= new g.places.PlacesService(document.createElement("div"));
  const tok = gToken;
  gToken = null; // pedir los detalles cierra la sesión de búsqueda
  return new Promise((ok) =>
    gDet.getDetails(
      {
        placeId: p.place_id,
        fields: ["name", "geometry", "address_components"],
        sessionToken: tok,
      },
      (pl: any, st: string) => {
        if (st !== "OK" || !pl?.geometry) return ok(null);
        ok({
          lat: pl.geometry.location.lat(),
          lng: pl.geometry.location.lng(),
          comps: pl.address_components ?? [],
        });
      },
    ),
  );
}
// Corrección de la web (fixGeo): si Places ubica el lugar fuera de toda zona de precio, el Geocoder busca por el TEXTO.
// Solo se usa si cae en la región, en el mismo estado, a más de 2 km, no es aproximado y sí cae en una zona de precio.
const admin1 = (c: any[]) =>
  c.find((x) => x.types.includes("administrative_area_level_1"))?.short_name ??
  "";
const distKm = (a: number, b: number, c: number, d: number) => {
  const r = Math.PI / 180,
    x = (c - a) * r,
    y = (d - b) * r;
  const h =
    Math.sin(x / 2) ** 2 +
    Math.cos(a * r) * Math.cos(c * r) * Math.sin(y / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(h));
};
function corregirConGeocoder(
  texto: string,
  lat: number,
  lng: number,
  comps: any[],
): Promise<{ zona: number; lat: number; lng: number } | null> {
  const g = (window as any).google.maps;
  gGeo ??= new g.Geocoder();
  return new Promise((ok) =>
    gGeo.geocode(
      { address: texto, componentRestrictions: { country: "MX" } },
      (res: any[] | null, st: string) => {
        if (st !== "OK" || !res?.[0]?.geometry) return ok(null);
        const r = res[0],
          la = r.geometry.location.lat(),
          ln = r.geometry.location.lng();
        if (!enZona(la, ln) || distKm(lat, lng, la, ln) < 2) return ok(null);
        const s1 = admin1(comps),
          s2 = admin1(r.address_components ?? []);
        if (s1 && s2 && s1 !== s2) return ok(null);
        if (r.geometry.location_type === "APPROXIMATE") return ok(null);
        const zona = zonaPorGPS(la, ln);
        ok(zona ? { zona, lat: la, lng: ln } : null);
      },
    ),
  );
}

// ── Zona por polígonos (misma lógica que la web: pricing.js) ───────────
function dentro(lon: number, lat: number, poli: number[][]) {
  let d = false;
  for (let i = 0, j = poli.length - 1; i < poli.length; j = i++) {
    const [xi, yi] = poli[i],
      [xj, yj] = poli[j];
    if (yi > lat !== yj > lat && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi)
      d = !d;
  }
  return d;
}
export function zonaPorGPS(lat: number, lng: number): number | null {
  const geo = catalogo.geo;
  if (!geo || !lat || !lng) return null;
  for (const z of geo.zonasPoligonos)
    for (const p of z.poligonos)
      if (dentro(lng, lat, p))
        return geo.zonasBlockeadas.includes(z.nombre)
          ? null
          : (catalogo.zonas.find((x) => x.nombre === z.nombre)?.id ?? null);
  return null;
}

// ── Sugerencias propias (zoneAnchors) ──────────────────────────────────
function puntaje(a: Ancla, q: string) {
  const campos = [
    a.etiqueta.es,
    a.etiqueta.en,
    a.corto.es,
    a.corto.en,
    a.code,
    ...a.alias,
  ].map(norm);
  let mejor = 0;
  for (const c of campos) {
    if (c === q) mejor = Math.max(mejor, 100);
    else if (c.startsWith(q)) mejor = Math.max(mejor, 80);
    else if (c.split(" ").some((w) => w.startsWith(q)))
      mejor = Math.max(mejor, 60);
    else if (c.includes(q)) mejor = Math.max(mejor, 40);
  }
  return mejor;
}
function propias(
  rol: "o" | "d",
  texto: string,
  zona: number | null = null, // solo lugares de esta zona
): Ancla[] {
  const orden =
    rol === "o"
      ? ["airport", "hotel", "attraction", "zone"]
      : ["hotel", "airport", "attraction", "zone"];
  const rt = (t: string) => {
    const i = orden.indexOf(t);
    return i < 0 ? 9 : i;
  };
  const q = norm(texto);
  const anclas = zona
    ? catalogo.anclas.filter(
        (a) => (a.zona_id ?? zonaPorGPS(a.lat, a.lng)) === zona,
      )
    : catalogo.anclas;
  const base = q
    ? anclas
        .map((a) => ({ a, s: puntaje(a, q) }))
        .filter((x) => x.s > 0)
    : anclas.filter((a) => a.destacado).map((a) => ({ a, s: 0 }));
  return base
    .sort(
      (x, y) => y.s - x.s || rt(x.a.tipo) - rt(y.a.tipo) || x.a.rank - y.a.rank,
    )
    .slice(0, 8)
    .map((x) => x.a);
}

// ── Control de lugar (origen / destino) ────────────────────────────────
export function iniciarLugar(
  raiz: HTMLElement,
  rol: "o" | "d",
  L: () => Lugar,
  alCambiar: () => void,
  opciones: {
    // Se puede cambiar el lugar (p. ej. el hotel) pero nunca la zona, que es la que fija el precio.
    zonaFija?: () => boolean;
    // Lugar guardado. Con él, un texto distinto solo vale si se eligió de la lista (la API también lo exige).
    original?: () => Lugar;
    // Excepción a lo anterior: se acepta el texto escrito a mano, sin zona.
    textoLibre?: () => boolean;
  } = {},
) {
  const zonaFija = () => opciones.zonaFija?.() === true;
  // El texto cambió y no salió de la lista
  const aMano = () =>
    !!opciones.original &&
    !L().ref &&
    L().texto !== opciones.original().texto;
  let rechazo = ""; // por qué no se aceptó la última opción elegida
  const input = $<HTMLInputElement>(".lg-input", raiz);
  const pop = $<HTMLDivElement>(".lg-pop", raiz);
  const ul = $<HTMLUListElement>(".lg-ul", raiz);
  const pie = $<HTMLDivElement>(".lg-pie", raiz);
  const chip = $(".chip", raiz);
  const btn = $<HTMLButtonElement>(".lg-cambiar", raiz);
  const sel = $<HTMLSelectElement>(".lg-sel", raiz);
  let t: number | undefined;
  let cierre: number | undefined;
  let escribiendo = false; // mientras teclea no se marca error: primero debe poder elegir una sugerencia

  sel.replaceChildren(
    new Option("Elige la zona…", ""),
    ...catalogo.zonas.map((z) => new Option(z.nombre, String(z.id))),
  );

  function pintarChip() {
    const l = L();
    if (rechazo || aMano()) {
      const libre = !rechazo && !!l.texto && opciones.textoLibre?.() === true;
      chip.textContent = libre
        ? "Texto libre, sin zona de precio"
        : rechazo || "Elige una opción de la lista";
      chip.className = libre ? "chip" : "chip mal";
      btn.hidden = true;
      sel.hidden = true;
      return;
    }
    if (!l.texto) {
      chip.textContent = "Sin elegir";
      chip.className = "chip";
      btn.hidden = true;
      sel.hidden = true;
      return;
    }
    if (zonaFija()) {
      chip.textContent = l.zona_id
        ? `📍 ${zonaNombre(l.zona_id)} (zona fija)`
        : "Sin zona";
      chip.className = l.zona_id ? "chip ok" : "chip";
      btn.hidden = true;
      sel.hidden = true;
      return;
    }
    if (l.zona_id) {
      chip.textContent = `📍 ${zonaNombre(l.zona_id)}${l.auto ? "" : " (manual)"}`;
      chip.className = "chip ok";
      btn.hidden = false;
    } else if (escribiendo) {
      chip.textContent = "Elige una sugerencia de la lista";
      chip.className = "chip";
      btn.hidden = true;
      sel.hidden = true;
      return;
    } else {
      chip.textContent = "⚠ Sin zona: elígela para calcular el precio";
      chip.className = "chip mal";
      btn.hidden = false;
      sel.hidden = false;
    }
    sel.value = l.zona_id ? String(l.zona_id) : "";
  }
  function fijar(p: Partial<Lugar>) {
    escribiendo = false;
    rechazo = "";
    Object.assign(
      L(),
      zonaFija() ? { texto: p.texto ?? L().texto, ref: p.ref ?? L().ref } : p,
    );
    pintarChip();
    alCambiar();
  }
  // La opción elegida no se acepta: vuelve el lugar guardado y se explica por qué.
  function rechazar(motivo: string) {
    Object.assign(L(), opciones.original?.());
    input.value = L().texto;
    escribiendo = false;
    rechazo = motivo;
    pintarChip();
    alCambiar();
  }
  /** Con la zona fija: motivo por el que ese lugar no se acepta ("" = se acepta). La API repite esta regla. */
  function motivoRechazo(zona: number | null) {
    if (!zonaFija()) return "";
    const actual = opciones.original?.().zona_id ?? L().zona_id;
    if (!actual)
      return "Este traslado no tiene zona guardada: solo un administrador puede cambiar ese lugar";
    if (!zona)
      return "Ese lugar está fuera de las zonas con tarifa. Solo un administrador puede usarlo en un traslado pagado";
    return zona === actual
      ? ""
      : "Ese lugar está en otra zona. Cambiar de zona modifica el precio y solo un administrador puede hacerlo";
  }
  function cerrar() {
    pop.hidden = true;
    ul.replaceChildren();
  }

  function cab(texto: string) {
    const li = document.createElement("li");
    li.className = "cab";
    li.textContent = texto;
    return li;
  }
  function item(icono: string, titulo: string, sub: string, fn: () => void) {
    const li = document.createElement("li");
    li.className = "it";
    const ic = document.createElement("span");
    ic.className = "ic";
    ic.innerHTML = icono;
    const tx = document.createElement("span");
    tx.className = "tx";
    const b = document.createElement("b");
    b.textContent = titulo;
    tx.append(b);
    if (sub) {
      const s = document.createElement("small");
      s.textContent = sub;
      tx.append(s);
    }
    li.append(ic, tx);
    li.addEventListener("mousedown", (e) => {
      e.preventDefault();
      fn();
    });
    return li;
  }
  function pintarPie(google: boolean) {
    pie.className = google ? "lg-pie" : "lg-pie hint";
    pie.replaceChildren();
    if (google) {
      const img = document.createElement("img");
      img.src =
        "https://maps.gstatic.com/mapfiles/api-3/images/powered-by-google-on-white3_hdpi.png";
      img.alt = "powered by Google";
      pie.append(img);
    } else pie.textContent = "Escribe para buscar un hotel o una dirección";
  }

  async function pintarLista(texto: string) {
    // Lugares propios, agrupados por tipo como en la web
    const grupos = new Map<string, Ancla[]>();
    for (const a of propias(
      rol,
      texto,
      zonaFija() ? L().zona_id : null,
    )) {
      if (!grupos.has(a.tipo)) grupos.set(a.tipo, []);
      grupos.get(a.tipo)!.push(a);
    }
    const nodos: HTMLElement[] = [];
    for (const [tipo, arr] of grupos) {
      nodos.push(cab(TIPOS_PL[tipo] ?? "Otros"));
      for (const a of arr)
        nodos.push(
          item(
            ICONOS[tipo] ?? ICONOS.zone,
            a.etiqueta.es,
            a.zona && a.zona !== a.etiqueta.es ? a.zona : "",
            () => {
              const zona = a.zona_id ?? zonaPorGPS(a.lat, a.lng);
              cerrar();
              const no = motivoRechazo(zona);
              if (no) return rechazar(no);
              input.value = a.etiqueta.es;
              fijar({
                texto: a.etiqueta.es,
                zona_id: zona,
                ancla_id: a.id,
                tipo: a.tipo,
                auto: true,
                ref: { ancla_id: a.id },
              });
            },
          ),
        );
    }
    ul.replaceChildren(...nodos);
    pintarPie(false);
    pop.hidden = !nodos.length;

    if (texto.trim().length >= 3) {
      const g = await buscarGoogle(texto);
      if (input.value !== texto || !g.length) return;
      ul.append(cab("Más resultados"));
      for (const s of g) {
        const titulo: string =
          s.structured_formatting?.main_text ?? s.description;
        const sub: string = s.structured_formatting?.secondary_text ?? "";
        ul.append(
          item(ICONOS.zone, titulo, sub, async () => {
            const nombre: string = s.description;
            input.value = nombre;
            cerrar();
            const det = await detallesGoogle(s);
            let zona: number | null = null;
            let ref: RefLugar | null = null;
            if (det) {
              zona = zonaPorGPS(det.lat, det.lng);
              const corregido = zona
                ? null
                : await corregirConGeocoder(
                    nombre,
                    det.lat,
                    det.lng,
                    det.comps,
                  );
              if (corregido) zona = corregido.zona;
              const { lat, lng } = corregido ?? det;
              ref = { place_id: s.place_id, lat, lng };
            }
            if (input.value !== nombre) return; // la persona cambió el campo mientras tanto
            if (opciones.original && !ref)
              return rechazar(
                "No se pudieron leer los datos de ese lugar. Elígelo de nuevo",
              );
            const no = motivoRechazo(zona);
            if (no) return rechazar(no);
            fijar({
              texto: nombre,
              zona_id: zona,
              ancla_id: null,
              tipo: null,
              auto: true,
              ref,
            });
          }),
        );
      }
      pintarPie(true);
      pop.hidden = false;
    }
  }

  input.addEventListener("focus", () => {
    window.clearTimeout(cierre);
    pintarLista(input.value);
  });
  input.addEventListener("blur", () => {
    cierre = window.setTimeout(cerrar, 150);
    escribiendo = false;
    pintarChip();
  });
  input.addEventListener("input", () => {
    // Al teclear se pierde la zona detectada: hay que volver a elegir una sugerencia o una zona.
    // Con zona fija solo cambia el texto.
    escribiendo = !zonaFija();
    rechazo = "";
    const texto = input.value.trim();
    const guardado = opciones.original?.();
    if (guardado && texto === guardado.texto.trim()) {
      // Volvió al texto guardado: no hay cambio.
      escribiendo = false;
      Object.assign(L(), guardado);
    } else
      Object.assign(
        L(),
        zonaFija()
          ? { texto, ref: null }
          : {
              texto,
              zona_id: null,
              ancla_id: null,
              tipo: null,
              auto: true,
              ref: null,
            },
      );
    pintarChip();
    alCambiar();
    window.clearTimeout(t);
    t = window.setTimeout(() => pintarLista(input.value), 220);
  });
  btn.addEventListener("click", () => {
    sel.hidden = !sel.hidden;
  });
  sel.addEventListener("change", () => {
    fijar({ zona_id: sel.value ? Number(sel.value) : null, auto: false });
    if (sel.value) sel.hidden = true;
  });
  pintarChip();
  return {
    // Para copiar un lugar (regreso, traslado encadenado) o cargar el de una reserva existente.
    poner(l: Lugar) {
      Object.assign(L(), l);
      input.value = l.texto;
      escribiendo = false;
      rechazo = "";
      pintarChip();
    },
  };
}

// ── Pasajeros y vehículos ──────────────────────────────────────────────
export const limitarPax = (n: number) =>
  Math.min(Math.max(Math.floor(n) || 1, 1), 999);
/** Desde 14 pasajeros se usan varios vehículos de la misma categoría. */
export function cantidadVeh(vehId: string, p: number) {
  const v = catalogo.vehiculos.find((x) => x.id === vehId);
  return v && p >= 14 ? Math.ceil(p / v.cap) : 1;
}
/** Vehículo sugerido para ese número de pasajeros. */
export function vehiculoParaPax(p: number): string | undefined {
  const fit = ORDEN_VEH.map((id) =>
    catalogo.vehiculos.find((v) => v.id === id),
  ).filter(Boolean) as Veh[];
  return (
    p >= 14
      ? fit.find((v) => v.id === "sprinter")
      : fit.find((v) => v.cap >= p)
  )?.id;
}
/** El worker de precios acepta 5 paradas de 20 min por vehículo. */
export const maxParadas = (cantidad: number) => 5 * Math.max(1, cantidad);
export function pintarBotonesVeh(
  cont: HTMLElement,
  actual: string,
  elegir: (id: string) => void,
  p: number,
) {
  cont.replaceChildren(
    ...catalogo.vehiculos.map((v) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className =
        (v.id === actual ? "on " : "") + (p < 14 && p > v.cap ? "no" : "");
      b.textContent = v.label;
      const s = document.createElement("small");
      s.textContent = `hasta ${v.cap} pax`;
      b.append(s);
      b.addEventListener("click", () => elegir(v.id));
      return b;
    }),
  );
}

// ── Tarifa, sillas y bebidas ───────────────────────────────────────────
export type Extras = {
  tarifa: "economy" | "premium" | null; // null = reserva anterior a las tarifas
  sillas_bebe: number;
  sillas_nino: number;
  sillas_booster: number;
  bebidas_agua: number;
  bebidas_refresco: number;
  bebidas_cerveza: number;
};
type CampoNum = Exclude<keyof Extras, "tarifa">;
const SILLAS: [CampoNum, string][] = [
  ["sillas_bebe", "Bebé 0-1"],
  ["sillas_nino", "Niño 1-4"],
  ["sillas_booster", "Booster 4+"],
];
const BEBIDAS: [CampoNum, string][] = [
  ["bebidas_agua", "Agua"],
  ["bebidas_refresco", "Refresco"],
  ["bebidas_cerveza", "Cerveza"],
];
export const MAX_SILLAS = 5; // igual que la API y el worker de pagos
const VEH_CON_BEBIDAS = "luxVip";
export const TARIFAS: Record<string, string> = {
  economy: "Economy",
  premium: "Premium",
};
const listar = (x: Extras, campos: [CampoNum, string][]) =>
  campos
    .filter(([k]) => Number(x[k]) > 0)
    .map(([k, et]) => `${et} ×${x[k]}`)
    .join(", ");
export const textoSillas = (x: Extras) => listar(x, SILLAS);
export const textoBebidas = (x: Extras) => listar(x, BEBIDAS);

// ── Notas: las frases que escribe el CRM solo (bebidas, sillas, paradas, vehículos) ──
/** Mismas frases que guarda la API al crear la reserva ("" si no aplica). El orden importa: se comparan por posición. */
export function frasesNotas(
  x: Extras,
  paradas: number,
  paradasR: number,
  vehiculos: number,
  vehiculo: string,
): string[] {
  const con = (titulo: string, t: string) =>
    t && `${titulo}: ${t.replaceAll("×", "x")}`;
  return [
    con("Bebidas", textoBebidas(x)),
    con("Sillas", textoSillas(x)),
    paradas > 0 ? `${paradas} parada(s) extra (ida)` : "",
    paradasR > 0 ? `${paradasR} parada(s) extra (regreso)` : "",
    vehiculos > 1 && vehiculo
      ? `Vehículos: ${vehiculos} × ${vehiculo.toUpperCase()}`
      : "",
  ];
}
/** Cambia en las notas solo las frases que ya no corresponden; lo escrito por una persona no se toca. */
export function actualizarNotas(
  texto: string,
  antes: string[],
  ahora: string[],
): string {
  const partes = texto.split(/( — | · | \| |\n)/); // pares: frases; impares: separadores
  const nuevas: string[] = [];
  antes.forEach((a, i) => {
    const b = ahora[i];
    if (a === b) return;
    if (!a) return void nuevas.push(b);
    // Si la frase ya no está, alguien la quitó a propósito: no se vuelve a poner.
    for (let k = 0; k < partes.length; k += 2) {
      if (partes[k].trim() !== a) continue;
      if (b) partes[k] = b;
      else {
        partes.splice(k ? k - 1 : 0, 2);
        k -= 2;
      }
    }
  });
  return [...nuevas, partes.join("")].filter(Boolean).join(" — ");
}

/**
 * Dibuja en `cont` la tarifa, las sillas y las bebidas de un traslado.
 * Las bebidas solo aparecen con Premium + Luxury VIP (una por pasajero).
 */
export function iniciarExtras(
  cont: HTMLElement,
  alCambiar: () => void,
  inicial: Partial<Extras> = { tarifa: "economy" },
) {
  let tarifa = inicial.tarifa ?? null;
  let veh = "";
  let pax = 1;
  let bloqueado = false; // tarifa y sillas (con costo) no se pueden cambiar
  // Una reserva guardada conserva sus bebidas mientras no se cambie su tarifa ni su vehículo.
  let origen: { tarifa: Extras["tarifa"]; veh: string } | null = null;
  const campos = {} as Record<CampoNum, HTMLInputElement>;

  const caja = (titulo: string) => {
    const d = document.createElement("div");
    d.className = "campo";
    const s = document.createElement("span");
    s.textContent = titulo;
    d.append(s);
    return d;
  };
  const numeros = (defs: [CampoNum, string][], max: number) => {
    const fila = document.createElement("div");
    fila.style.cssText =
      "display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px";
    for (const [k, et] of defs) {
      const l = document.createElement("label");
      const s = document.createElement("small");
      s.className = "muted";
      s.textContent = et;
      const i = document.createElement("input");
      i.type = "number";
      i.min = "0";
      i.max = String(max);
      i.value = String(inicial[k] ?? 0);
      i.addEventListener("input", (e) => {
        e.stopPropagation();
        alCambiar();
      });
      campos[k] = i;
      l.append(s, i);
      fila.append(l);
    }
    return fila;
  };

  const cTarifa = caja("Tarifa *");
  const botones = document.createElement("div");
  botones.className = "veh";
  cTarifa.append(botones);
  const cSillas = caja(`Sillas para niños (con costo, máx. ${MAX_SILLAS})`);
  cSillas.append(numeros(SILLAS, MAX_SILLAS));
  const cBeb = caja("Bebidas de cortesía");
  cBeb.append(numeros(BEBIDAS, 999));
  const nota = document.createElement("small");
  nota.className = "muted";
  cBeb.append(nota);
  cont.classList.add("rejilla");
  cont.replaceChildren(cTarifa, cSillas, cBeb);

  const conBebidas = () =>
    (tarifa === "premium" && veh === VEH_CON_BEBIDAS) ||
    (!!origen && origen.tarifa === tarifa && origen.veh === veh);
  function pintar() {
    botones.replaceChildren(
      ...(["economy", "premium"] as const).map((t) => {
        const b = document.createElement("button");
        b.type = "button";
        b.className = t === tarifa ? "on" : "";
        b.textContent = TARIFAS[t];
        b.disabled = bloqueado;
        b.addEventListener("click", () => {
          tarifa = t;
          pintar();
          alCambiar();
        });
        return b;
      }),
    );
    cBeb.hidden = !conBebidas();
    nota.textContent = `Una por pasajero: hasta ${pax}.`;
  }
  const entero = (k: CampoNum) =>
    Math.max(0, Math.floor(num(campos[k].value)) || 0);
  function leer(): Extras {
    const x = { tarifa } as Extras;
    for (const [k] of SILLAS) x[k] = entero(k);
    for (const [k] of BEBIDAS) x[k] = conBebidas() ? entero(k) : 0;
    return x;
  }
  pintar();
  return {
    leer,
    /** Bloquea lo que afecta el precio: tarifa y sillas. Las bebidas de cortesía siguen editables. */
    bloquear(no: boolean) {
      bloqueado = no;
      for (const [k] of SILLAS) campos[k].disabled = no;
      pintar();
    },
    /** Avisa del vehículo y los pasajeros actuales: de ellos dependen las bebidas. */
    actualizar(v: string, p: number) {
      if (v === veh && p === pax) return;
      veh = v;
      pax = p;
      pintar();
    },
    /** Carga lo guardado en una reserva. */
    poner(x: Extras, v: string, p: number) {
      tarifa = x.tarifa;
      veh = v;
      pax = p;
      for (const [k] of [...SILLAS, ...BEBIDAS]) campos[k].value = String(x[k]);
      origen = BEBIDAS.some(([k]) => x[k] > 0) ? { tarifa, veh } : null;
      pintar();
    },
    errores(): string[] {
      const x = leer();
      const suma = (c: [CampoNum, string][]) =>
        c.reduce((a, [k]) => a + x[k], 0);
      const e: string[] = [];
      if (suma(SILLAS) > MAX_SILLAS) e.push(`máximo ${MAX_SILLAS} sillas`);
      if (suma(BEBIDAS) > pax) e.push("solo una bebida por pasajero");
      return e;
    },
  };
}
export type ControlExtras = ReturnType<typeof iniciarExtras>;
