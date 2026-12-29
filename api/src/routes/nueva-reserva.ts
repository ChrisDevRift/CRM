// api/src/routes/nueva-reserva.ts
// Pantalla "Nueva reserva": anclas para el autocompletado, cotización y creación
// (sencillo, redondo o varios traslados; uno o varios vehículos). Se monta en /reservas y /catalogos.
import { Hono } from "hono";
import type { Bindings } from "../types";
import { requireAuth, tienePermiso, type UsuarioSesion } from "../lib/auth";
import { generarCodigoManual } from "../lib/codigo";
import { normalizarTelefono } from "../lib/telefono";
import { normalizarHora } from "../lib/normalizacion";
import { sincronizarSolicitudComentario } from "../lib/comentarios";
import { registrarActividad } from "../lib/actividad";
import {
  normalizarCobro,
  recalcularEstadoPago,
  ERR_EFECTIVO_ECONOMY,
  ETIQ_METODO,
  MONEDAS,
  r2,
  type Cobro,
} from "../lib/pagos";
import {
  CAMPOS_BEBIDAS,
  CAMPOS_SILLAS,
  precioSillas,
  textoBebidas,
  textoSillas,
  totalSillas,
  validarExtras,
  type Bebidas,
  type Sillas,
  type Tarifa,
} from "../lib/extras";
import zonaAnchors from "../data/zoneAnchors.json";

type Env = { Bindings: Bindings; Variables: { usuario: UsuarioSesion } };

const MAX_TRAMOS = 99; // igual que la ingesta de la web (reservas.ts); si lo subes, súbelo en los dos
const MULTI_DESDE_PAX = 14; // fleet.js de la web: antes de 14 pasajeros es 1 vehículo

// ── Anclas (aeropuertos, hoteles, atracciones, zonas) para el autocompletado propio ──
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
const ANCLAS = (zonaAnchors as unknown as { anchors: AnchorJson[] }).anchors;

export const anclasRoutes = new Hono<Env>();
anclasRoutes.get("/anclas", requireAuth(), async (c) => {
  const { results } = await c.env.DB.prepare(
    "SELECT id, nombre FROM zona",
  ).all<{ id: number; nombre: string }>();
  const porNombre = new Map(results.map((z) => [z.nombre, z.id]));
  c.header("Cache-Control", "private, max-age=300");
  return c.json({
    anclas: ANCLAS.map((a) => ({
      id: a.id,
      code: a.code,
      zona: a.zone,
      zona_id: porNombre.get(a.zone) ?? null,
      tipo: a.type ?? "zone",
      etiqueta: a.label,
      corto: a.short ?? a.label,
      alias: a.aliases ?? [],
      destacado: !!a.featured,
      rank: a.rank ?? 999,
      lat: a.lat,
      lng: a.lng,
    })),
  });
});

export const nuevaReservaRoutes = new Hono<Env>();

// ── POST /reservas/cotizar ───────────────────────────────────────────────
// Pregunta al worker de precios (la única fuente de tarifas). Un tramo = sencillo o redondo; 2+ = multi-ruta.
type TramoCot = {
  zona_origen_id?: number;
  zona_destino_id?: number;
  vehiculo_id?: string;
  cantidad?: number;
  pax?: number;
  paradas?: number;
  paradas_regreso?: number;
  ancla_origen_id?: number | null;
  ancla_destino_id?: number | null;
  tarifa?: string;
  fecha?: string; // el worker sube el precio en fechas de temporada alta
  fecha_regreso?: string;
} & Partial<Sillas>;
/** Tarifa, fecha y sillas en el formato que espera /calculate-price. */
export const extrasCotizacion = (
  t: Partial<Sillas> & { tarifa?: string | null; fecha?: string | null },
) => ({
  tarifa: t.tarifa === "premium" ? "premium" : "economy",
  fecha: t.fecha || undefined,
  sillas: {
    bebe: Number(t.sillas_bebe) || 0,
    nino: Number(t.sillas_nino) || 0,
    booster: Number(t.sillas_booster) || 0,
  },
});
export const ERR_WORKER: Record<string, string> = {
  "Route not found":
    "No hay tarifa para esa combinación de zonas. Usa precio manual.",
  "Zone not found": "Una de las zonas no tiene tarifa.",
  "Invalid vehicle": "Ese vehículo no tiene tarifa en esa ruta.",
  "Quantity does not match passengers":
    "La cantidad de vehículos no corresponde a los pasajeros.",
  "Invalid passengers": "Pasajeros inválidos (1 a 999).",
  "Invalid quantity": "Cantidad de vehículos inválida.",
  "Premium not available":
    "La tarifa Premium no está activada en el worker de precios (PREMIUM_PCT).",
  "Invalid car seats": "Máximo 5 sillas por traslado.",
};

nuevaReservaRoutes.post("/cotizar", requireAuth("reservas.ver"), async (c) => {
  const b = await c.req
    .json<{
      tramos?: TramoCot[];
      tipo_viaje?: string;
      pax?: number;
      moneda?: string;
      cupon?: string;
    }>()
    .catch(() => null);
  const tramos = b?.tramos;
  if (
    !b ||
    !Array.isArray(tramos) ||
    !tramos.length ||
    tramos.length > MAX_TRAMOS
  )
    return c.json({ error: `tramos: de 1 a ${MAX_TRAMOS}` }, 400);
  const base = (c.env.PAYMENTS_WORKER_URL || "").replace(/\/+$/, "");
  if (!base)
    return c.json({ error: "PAYMENTS_WORKER_URL no está configurada" }, 503);

  const moneda = MONEDAS.includes(String(b.moneda)) ? String(b.moneda) : "USD";
  const cupon = String(b.cupon ?? "")
    .trim()
    .toUpperCase()
    .slice(0, 50);
  const paxN = Math.floor(Number(b.pax));
  // El worker solo valida cantidad contra pasajeros cuando se le manda pax; la web lo hace desde 14.
  const pax = paxN >= MULTI_DESDE_PAX && paxN <= 999 ? paxN : undefined;

  const zonaIds = new Set<number>();
  const vehIds = new Set<string>();
  for (const [i, t] of tramos.entries()) {
    if (
      !Number.isInteger(t.zona_origen_id) ||
      !Number.isInteger(t.zona_destino_id)
    )
      return c.json(
        { error: `Tramo ${i + 1}: elige la zona de origen y la de destino` },
        400,
      );
    if (!t.vehiculo_id || t.vehiculo_id === "custom")
      return c.json(
        { error: `Tramo ${i + 1}: elige un vehículo con tarifa` },
        400,
      );
    zonaIds.add(t.zona_origen_id!);
    zonaIds.add(t.zona_destino_id!);
    vehIds.add(t.vehiculo_id);
  }
  const zs = [...zonaIds];
  const vs = [...vehIds];
  const [zr, vr] = await Promise.all([
    c.env.DB.prepare(
      `SELECT id, nombre FROM zona WHERE id IN (${zs.map(() => "?").join(",")})`,
    )
      .bind(...zs)
      .all<{ id: number; nombre: string }>(),
    c.env.DB.prepare(
      `SELECT id, label FROM vehiculo WHERE id IN (${vs.map(() => "?").join(",")})`,
    )
      .bind(...vs)
      .all<{ id: string; label: string }>(),
  ]);
  const zona = new Map(zr.results.map((z) => [z.id, z.nombre]));
  const veh = new Map(vr.results.map((v) => [v.id, v.label.toUpperCase()]));
  const legs: {
    t: TramoCot;
    zonaOrigen: string;
    zonaDestino: string;
    vehiculo: string;
    cantidad: number;
    paxL?: number;
  }[] = [];
  for (const [i, t] of tramos.entries()) {
    const zo = zona.get(t.zona_origen_id!);
    const zd = zona.get(t.zona_destino_id!);
    const vh = veh.get(t.vehiculo_id!);
    if (!zo || !zd || !vh)
      return c.json(
        { error: `Tramo ${i + 1}: zona o vehículo inexistente` },
        400,
      );
    legs.push({
      t,
      zonaOrigen: zo,
      zonaDestino: zd,
      vehiculo: vh,
      cantidad: Math.min(
        Math.max(Math.floor(Number(t.cantidad)) || 1, 1),
        334,
      ),
      paxL: (() => {
        const p = Math.floor(Number(t.pax));
        return p >= MULTI_DESDE_PAX && p <= 999 ? p : undefined;
      })(),
    });
  }
  const multi = legs.length >= 2;

  const pedir = async (conCupon: boolean) => {
    const cu = conCupon ? cupon : "";
    const cuerpo = multi
      ? {
          tramos: legs.map((l) => ({
            zonaOrigen: l.zonaOrigen,
            zonaDestino: l.zonaDestino,
            vehiculo: l.vehiculo,
            cantidad: l.cantidad,
            stops: Number(l.t.paradas) || 0,
            ...extrasCotizacion(l.t),
            ...(l.paxL ? { pax: l.paxL } : {}),
          })),
          pax,
          currency: moneda,
          cupon: cu,
        }
      : {
          zonaOrigen: legs[0].zonaOrigen,
          zonaDestino: legs[0].zonaDestino,
          vehiculo: legs[0].vehiculo,
          tipo: b.tipo_viaje === "round_trip" ? "REDONDO" : "SENCILLO",
          cantidad: legs[0].cantidad,
          pax,
          currency: moneda,
          cupon: cu,
          ...extrasCotizacion(legs[0].t),
          fechaRegreso: legs[0].t.fecha_regreso || undefined,
          stops: Number(legs[0].t.paradas) || 0,
          stopsR:
            b.tipo_viaje === "round_trip"
              ? Number(legs[0].t.paradas_regreso) || 0
              : 0,
          anclaOrigen: legs[0].t.ancla_origen_id ?? null,
          anclaDestino: legs[0].t.ancla_destino_id ?? null,
        };
    try {
      const res = await fetch(`${base}/calculate-price`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(cuerpo),
        signal: AbortSignal.timeout(8000),
      });
      // deno-lint-ignore no-explicit-any
      const data = (await res.json().catch(() => ({}))) as any;
      return {
        ok: res.ok && typeof data.amount === "number",
        status: res.status,
        data,
      };
    } catch {
      return { ok: false, status: 0, data: {} as any };
    }
  };

  const [con, sin] = await Promise.all([
    pedir(true),
    cupon ? pedir(false) : Promise.resolve(null),
  ]);
  if (!con.ok) {
    const msg = ERR_WORKER[String(con.data.error)];
    return c.json(
      {
        error:
          msg ??
          `El worker de precios respondió: ${con.data.error ?? (con.status || "sin respuesta")}`,
      },
      msg ? 400 : 502,
    );
  }
  const d = con.data;
  const lista = sin?.ok ? sin.data.amount : d.amount;
  const aplicado = multi ? !!d.cupon?.valid : !!cupon && lista > d.amount;
  return c.json({
    monto: d.amount,
    moneda: d.currency ?? moneda,
    monto_usd: d.amountUSD,
    monto_lista: lista,
    cupon: cupon
      ? {
          codigo: cupon,
          aplicado,
          descuento_pct: multi ? (d.descuento ?? 0) : null,
          motivo: aplicado ? null : (d.cupon?.reason ?? "no aplica"),
        }
      : null,
    tramos: multi
      ? (d.tramos as { amount: number; amountLista: number }[]).map((x) => ({
          monto: x.amount,
          monto_lista: x.amountLista,
        }))
      : [{ monto: d.amount, monto_lista: lista }],
  });
});

// ── Cliente: existente por id, o find-or-create por correo (misma política que /manual) ──
// deno-lint-ignore no-explicit-any
async function resolverCliente(
  db: D1Database,
  b: Record<string, any>,
): Promise<{ id: number } | { error: string }> {
  if (b.cliente_id !== undefined && b.cliente_id !== null) {
    const f = await db
      .prepare("SELECT id FROM cliente WHERE id = ?")
      .bind(Number(b.cliente_id))
      .first<{ id: number }>();
    return f ? { id: f.id } : { error: "cliente_id: no existe" };
  }
  const nombre = String(b.nombre ?? "").trim();
  const email = String(b.email ?? "")
    .trim()
    .toLowerCase();
  const telRaw = String(b.telefono ?? "").trim();
  const telefono = telRaw ? normalizarTelefono(telRaw) : null;
  const idioma = b.idioma === "en" ? "en" : "es";
  if (telRaw && !telefono)
    return {
      error:
        "telefono: usa formato internacional, por ejemplo +52 998 123 4567",
    };
  if (nombre.length < 2 || nombre.length > 100)
    return { error: "nombre: entre 2 y 100 caracteres" };
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email))
    return { error: "email: formato inválido" };
  const alterno = email
    ? await db
        .prepare("SELECT cliente_id AS id FROM cliente_correo WHERE email = ?")
        .bind(email)
        .first<{ id: number }>()
    : null;
  const fila =
    alterno ??
    (email
      ? await db
          .prepare(
            `INSERT INTO cliente (nombre, email, telefono, idioma_preferido) VALUES (?, ?, ?, ?)
             ON CONFLICT(email) DO UPDATE SET telefono = COALESCE(cliente.telefono, excluded.telefono) RETURNING id`,
          )
          .bind(nombre, email, telefono, idioma)
          .first<{ id: number }>()
      : await db
          .prepare(
            "INSERT INTO cliente (nombre, email, telefono, idioma_preferido) VALUES (?, NULL, ?, ?) RETURNING id",
          )
          .bind(nombre, telefono, idioma)
          .first<{ id: number }>());
  return fila ? { id: fila.id } : { error: "No se pudo registrar el cliente" };
}

const COLS = [
  "codigo",
  "cliente_id",
  "es_venta",
  "estado",
  "tipo_viaje",
  "vehiculo_id",
  "origen",
  "destino",
  "zona_origen_id",
  "zona_destino_id",
  "fecha_servicio",
  "hora_servicio",
  "fecha_regreso",
  "hora_regreso",
  "vuelo",
  "vuelo_regreso",
  "pasajeros",
  "notas",
  "monto",
  "moneda",
  "cupon_codigo",
  "metodo_pago",
  "estado_pago",
  "idioma",
  "duracion_min",
  "fuente",
  "confirmada_por",
  "confirmada_at",
  "reserva_padre",
  "tramo_indice",
  "tramos_total",
  "precio_total_reserva",
  "vehiculos",
  "paradas_ida",
  "paradas_regreso",
  "tarifa",
  ...CAMPOS_SILLAS,
  "precio_sillas",
  ...CAMPOS_BEBIDAS,
];
const SQL_RESERVA = `INSERT INTO reserva (${COLS.join(", ")}) VALUES (${COLS.map(() => "?").join(", ")})`;

// ── POST /reservas/nueva ─────────────────────────────────────────────────
// {
//   cliente_id? | nombre, email, telefono, idioma,
//   tipo_viaje: "one_way" | "round_trip" | "multi",
//   pasajeros, moneda, cupon?, notas?, duracion_min?,
//   tramos: [{ origen, destino, zona_origen_id, zona_destino_id, fecha, hora, vuelo?, vehiculo_id, cantidad,
//              paradas?, monto, fecha_regreso?, hora_regreso?, vuelo_regreso?, paradas_regreso?,
//              tarifa?, sillas_bebe?, sillas_nino?, sillas_booster?, bebidas_agua?, bebidas_refresco?, bebidas_cerveza? }],
//   precio: { manual: boolean, motivo? },
//   cobro: { modo: "cotizacion" | "efectivo" | "terminal" | "enlace", pago_inicial?: { metodo, monto_recibido, ... } }
// }
nuevaReservaRoutes.post("/nueva", requireAuth("reservas.crear"), async (c) => {
  const u = c.get("usuario");
  // deno-lint-ignore no-explicit-any
  const b = await c.req.json<Record<string, any>>().catch(() => null);
  if (!b || typeof b !== "object")
    return c.json({ error: "JSON inválido" }, 400);
  const bad = (error: string) => c.json({ error }, 400);

  const tipo = String(b.tipo_viaje ?? "");
  if (!["one_way", "round_trip", "multi"].includes(tipo))
    return bad("tipo_viaje: one_way, round_trip o multi");
  const tIn: Record<string, any>[] = Array.isArray(b.tramos) ? b.tramos : [];
  if (
    tipo === "multi"
      ? tIn.length < 2 || tIn.length > MAX_TRAMOS
      : tIn.length !== 1
  )
    return bad(
      tipo === "multi"
        ? `tramos: de 2 a ${MAX_TRAMOS}`
        : "tramos: debe haber exactamente 1",
    );

  const modo = String(b.cobro?.modo ?? "cotizacion");
  // "terminal": venta confirmada que se cobra con terminal o transferencia (lo único posible, además del enlace, en Economy)
  if (!["cotizacion", "efectivo", "terminal", "enlace"].includes(modo))
    return bad("cobro.modo: cotizacion, efectivo, terminal o enlace");
  const puedeCobrar = tienePermiso(u, "pagos.registrar");
  if (modo === "enlace" && !puedeCobrar)
    return c.json(
      { error: "No tienes permiso para generar enlaces de pago" },
      403,
    );

  const moneda = String(b.moneda ?? "USD");
  if (!MONEDAS.includes(moneda)) return bad("moneda: USD, MXN o CAD");
  const pasajeros = Math.floor(Number(b.pasajeros));
  if (!(pasajeros >= 1 && pasajeros <= 999))
    return bad("pasajeros: entre 1 y 999");
  const manual = b.precio?.manual === true;
  const motivo = String(b.precio?.motivo ?? "").trim();
  if (manual && (motivo.length < 2 || motivo.length > 200))
    return bad("precio.motivo: entre 2 y 200 caracteres");
  const cupon =
    String(b.cupon ?? "")
      .trim()
      .toUpperCase()
      .slice(0, 50) || null;
  const idioma = b.idioma === "en" ? "en" : "es";
  const duracion = b.duracion_min ? Math.floor(Number(b.duracion_min)) : null;
  if (duracion !== null && !(duracion >= 1 && duracion <= 1440))
    return bad("duracion_min: entre 1 y 1440");
  const notasEquipo = String(b.notas ?? "")
    .trim()
    .slice(0, 2000);

  // ── Tramos ──
  const reFecha = /^\d{4}-\d{2}-\d{2}$/;
  const reHora = /^([01]\d|2[0-3]):[0-5]\d$/;
  const hh = (v: unknown) => (v ? normalizarHora(v) : "");
  const entero = (v: unknown, min: number, max: number, def: number) =>
    Math.min(Math.max(Math.floor(Number(v)) || def, min), max);
  type Tramo = {
    origen: string;
    destino: string;
    zo: number | null;
    zd: number | null;
    fecha: string;
    hora: string;
    fechaR: string | null;
    horaR: string | null;
    vuelo: string | null;
    vueloR: string | null;
    veh: string;
    cant: number;
    pax: number;
    nota: string;
    paradas: number;
    paradasR: number;
    monto: number;
    tarifa: Tarifa | null;
    extras: Sillas & Bebidas;
    costoSillas: number;
    man: string | null; // motivo del precio manual de ESTE tramo (null = precio de tarifa)
  };
  const tramos: Tramo[] = [];
  for (let i = 0; i < tIn.length; i++) {
    const t = tIn[i];
    const p = `Tramo ${i + 1}`;
    const origen = String(t.origen ?? "").trim();
    const destino = String(t.destino ?? "").trim();
    if (!origen || !destino || origen.length > 300 || destino.length > 300)
      return bad(`${p}: origen y destino son obligatorios`);
    const zo = Number.isInteger(t.zona_origen_id)
      ? (t.zona_origen_id as number)
      : null;
    const zd = Number.isInteger(t.zona_destino_id)
      ? (t.zona_destino_id as number)
      : null;
    // Precio manual: global (como antes) o solo de este tramo ({ manual: true, motivo })
    const manT = manual || t.manual === true;
    const motivoT = manual ? motivo : String(t.motivo ?? "").trim();
    if (manT && (motivoT.length < 2 || motivoT.length > 200))
      return bad(
        `${p}: indica el motivo del precio manual (2 a 200 caracteres)`,
      );
    if (!manT && (zo === null || zd === null))
      return bad(
        `${p}: elige la zona de origen y la de destino (o usa precio manual)`,
      );
    const fecha = String(t.fecha ?? "");
    const hora = hh(t.hora);
    if (!reFecha.test(fecha) || !reHora.test(hora))
      return bad(`${p}: fecha u hora inválida`);
    let fechaR: string | null = null;
    let horaR: string | null = null;
    if (tipo === "round_trip") {
      fechaR = String(t.fecha_regreso ?? "");
      horaR = hh(t.hora_regreso);
      if (!reFecha.test(fechaR) || !reHora.test(horaR))
        return bad("Un viaje redondo necesita fecha y hora de regreso");
    }
    const veh = String(t.vehiculo_id ?? "").trim();
    if (!veh) return bad(`${p}: elige el vehículo`);
    const monto = Number(t.monto ?? 0);
    if (!(monto >= 0 && monto <= 1_000_000)) return bad(`${p}: monto inválido`);
    const paxT = Math.floor(Number(t.pasajeros ?? b.pasajeros));
    if (!(paxT >= 1 && paxT <= 999))
      return bad(`${p}: pasajeros entre 1 y 999`);
    const tarifa: Tarifa | null =
      t.tarifa === "premium" || t.tarifa === "economy" ? t.tarifa : null;
    const extras = Object.fromEntries(
      [...CAMPOS_SILLAS, ...CAMPOS_BEBIDAS].map((k) => [
        k,
        entero(t[k], 0, 999, 0),
      ]),
    ) as Sillas & Bebidas;
    const errExtras = validarExtras({
      ...extras,
      tarifa,
      vehiculo_id: veh,
      pasajeros: paxT,
    });
    if (errExtras) return bad(`${p}: ${errExtras}`);
    tramos.push({
      origen,
      destino,
      zo,
      zd,
      fecha,
      hora,
      fechaR,
      horaR,
      vuelo:
        String(t.vuelo ?? "")
          .trim()
          .slice(0, 50) || null,
      vueloR:
        tipo === "round_trip"
          ? String(t.vuelo_regreso ?? "")
              .trim()
              .slice(0, 50) || null
          : null,
      veh,
      pax: paxT,
      nota: String(t.notas ?? "")
        .trim()
        .slice(0, 300),
      cant: entero(t.cantidad, 1, 334, 1),
      paradas: entero(t.paradas, 0, 9999, 0),
      paradasR:
        tipo === "round_trip" ? entero(t.paradas_regreso, 0, 9999, 0) : 0,
      monto: r2(monto),
      tarifa,
      extras,
      costoSillas: await precioSillas(
        c.env,
        totalSillas(extras),
        moneda,
        tipo === "round_trip",
      ),
      man: manT ? motivoT : null,
    });
  }

  const vIds = [...new Set(tramos.map((t) => t.veh))];
  const { results: vRows } = await c.env.DB.prepare(
    `SELECT id, label FROM vehiculo WHERE id IN (${vIds.map(() => "?").join(",")})`,
  )
    .bind(...vIds)
    .all<{ id: string; label: string }>();
  if (vRows.length !== vIds.length) return bad("vehiculo_id: no existe");
  const etiqueta = new Map(vRows.map((v) => [v.id, v.label]));
  const zIds = [
    ...new Set(
      tramos
        .flatMap((t) => [t.zo, t.zd])
        .filter((x): x is number => x !== null),
    ),
  ];
  if (zIds.length) {
    const z = await c.env.DB.prepare(
      `SELECT COUNT(*) AS n FROM zona WHERE id IN (${zIds.map(() => "?").join(",")})`,
    )
      .bind(...zIds)
      .first<{ n: number }>();
    if ((z?.n ?? 0) !== zIds.length)
      return bad("zona_origen_id / zona_destino_id: no existe");
  }

  const economy = tramos.some((t) => t.tarifa === "economy");
  if (modo === "efectivo" && economy) return bad(ERR_EFECTIVO_ECONOMY);

  const total = r2(tramos.reduce((s, t) => s + t.monto, 0));
  if (modo !== "cotizacion" && !(total > 0))
    return bad("monto: indica el precio antes de crear una venta");

  // ── Cobro inicial (anticipo o pago completo), opcional ──
  let cobro: Cobro | null = null;
  if (b.cobro?.pago_inicial && typeof b.cobro.pago_inicial === "object") {
    if (modo === "cotizacion")
      return bad("pago_inicial: solo aplica a una venta");
    if (!puedeCobrar)
      return c.json({ error: "No tienes permiso para registrar cobros" }, 403);
    const n = normalizarCobro(b.cobro.pago_inicial, {
      moneda,
      saldo: total,
      pagado: 0,
    });
    if (!n.ok) return bad(`pago_inicial: ${n.error}`);
    if (n.v.metodo === "efectivo" && economy) return bad(ERR_EFECTIVO_ECONOMY);
    cobro = n.v;
  }

  const cliente = await resolverCliente(c.env.DB, { ...b, idioma });
  if ("error" in cliente) return bad(cliente.error);

  const esVenta = modo !== "cotizacion";
  const estado = !esVenta
    ? "cotizacion_pendiente"
    : modo === "enlace"
      ? "nueva"
      : "confirmada";
  const estadoPago = esVenta ? "pendiente" : "no_aplica";
  const metodoPago =
    modo === "enlace"
      ? "stripe"
      : cobro?.metodo === "transferencia" && esVenta
        ? "transferencia"
        : modo === "efectivo"
          ? "efectivo"
          : null; // terminal: el método de la reserva queda por definir; cada cobro lleva el suyo
  const confirma = estado === "confirmada";
  const ahora = new Date().toISOString().replace("T", " ").slice(0, 19);
  const n = tramos.length;
  const leyenda = cobro
    ? `${cobro.monto} ${moneda}` +
      (cobro.moneda_recibida !== moneda
        ? ` (recibido ${cobro.monto_recibido} ${cobro.moneda_recibida})`
        : "")
    : "";

  for (let intento = 0; intento < 5; intento++) {
    const base = generarCodigoManual();
    const codigos =
      tipo === "multi" ? tramos.map((_, i) => `${base}-${i + 1}`) : [base];
    const stmts: D1PreparedStatement[] = [];
    tramos.forEach((t, i) => {
      const codigo = codigos[i];
      const notas =
        [
          textoBebidas(t.extras),
          textoSillas(t.extras),
          notasEquipo,
          t.nota,
          t.cant > 1
            ? `Vehículos: ${t.cant} × ${(etiqueta.get(t.veh) ?? t.veh).toUpperCase()}`
            : "",
          t.paradas > 0 ? `${t.paradas} parada(s) extra (ida)` : "",
          t.paradasR > 0 ? `${t.paradasR} parada(s) extra (regreso)` : "",
          tipo === "multi" ? `Multi-stop ${base} · tramo ${i + 1}/${n}` : "",
        ]
          .filter(Boolean)
          .join(" — ") || null;
      const v: Record<string, unknown> = {
        codigo,
        cliente_id: cliente.id,
        es_venta: esVenta ? 1 : 0,
        estado,
        tipo_viaje: tipo === "round_trip" ? "round_trip" : "one_way",
        vehiculo_id: t.veh,
        origen: t.origen,
        destino: t.destino,
        zona_origen_id: t.zo,
        zona_destino_id: t.zd,
        fecha_servicio: t.fecha,
        hora_servicio: t.hora,
        fecha_regreso: t.fechaR,
        hora_regreso: t.horaR,
        vuelo: t.vuelo,
        vuelo_regreso: t.vueloR,
        pasajeros: t.pax,
        notas,
        monto: t.monto,
        moneda,
        cupon_codigo: t.man ? null : cupon,
        metodo_pago: metodoPago,
        estado_pago: estadoPago,
        idioma,
        duracion_min: duracion,
        fuente: "manual",
        confirmada_por: confirma ? u.id : null,
        confirmada_at: confirma ? ahora : null,
        reserva_padre: tipo === "multi" ? base : null,
        tramo_indice: tipo === "multi" ? i + 1 : null,
        tramos_total: tipo === "multi" ? n : null,
        precio_total_reserva: tipo === "multi" ? total : null,
        vehiculos: t.cant,
        paradas_ida: t.paradas,
        paradas_regreso: t.paradasR,
        tarifa: t.tarifa,
        ...t.extras,
        precio_sillas: t.costoSillas,
      };
      stmts.push(
        c.env.DB.prepare(SQL_RESERVA).bind(...COLS.map((k) => v[k] ?? null)),
        c.env.DB.prepare(
          "INSERT INTO reserva_evento (reserva_id, usuario_id, tipo, detalle) VALUES ((SELECT id FROM reserva WHERE codigo = ?), ?, 'creada', ?)",
        ).bind(
          codigo,
          u.id,
          JSON.stringify({
            fuente: "manual",
            codigo,
            cobro: modo,
            ...(t.man ? { precio_manual: t.man } : {}),
            ...(tipo === "multi" ? { tramo: `${i + 1}/${n}` } : {}),
          }),
        ),
      );
    });
    if (cobro) {
      stmts.push(
        c.env.DB.prepare(
          `INSERT INTO pago (reserva_id, tipo, metodo, proveedor, origen, estado, monto, moneda,
                             monto_recibido, moneda_recibida, referencia, nota, registrado_por)
           VALUES ((SELECT id FROM reserva WHERE codigo = ?), ?, ?, ?, 'manual', 'confirmado', ?, ?, ?, ?, ?, ?, ?)`,
        ).bind(
          codigos[0],
          cobro.tipo,
          cobro.metodo,
          cobro.proveedor,
          cobro.monto,
          moneda,
          cobro.monto_recibido,
          cobro.moneda_recibida,
          cobro.referencia,
          cobro.nota,
          u.id,
        ),
        c.env.DB.prepare(
          "INSERT INTO reserva_evento (reserva_id, usuario_id, tipo, detalle) VALUES ((SELECT id FROM reserva WHERE codigo = ?), ?, 'editada', ?)",
        ).bind(
          codigos[0],
          u.id,
          JSON.stringify({
            [`Cobro · ${ETIQ_METODO[cobro.metodo]}`]: {
              antes: "—",
              despues: leyenda,
            },
          }),
        ),
      );
    }
    try {
      await c.env.DB.batch(stmts); // todo o nada
    } catch (e) {
      const msg = String(e);
      if (msg.includes("UNIQUE") && !msg.includes("pago")) continue; // código repetido: otro
      if (msg.includes("FOREIGN KEY"))
        return bad("Vehículo, zona o cliente inexistente");
      throw e;
    }

    const { results: creadas } = await c.env.DB.prepare(
      `SELECT id, codigo FROM reserva WHERE codigo IN (${codigos.map(() => "?").join(",")}) ORDER BY tramo_indice, id`,
    )
      .bind(...codigos)
      .all<{ id: number; codigo: string }>();
    const ids = creadas.map((r) => r.id);

    if (cobro) {
      const cambiadas = await recalcularEstadoPago(c.env.DB, ids[0]);
      if (cambiadas.length)
        await c.env.DB.batch(
          cambiadas.map((rid) =>
            c.env.DB.prepare(
              "INSERT INTO reserva_evento (reserva_id, usuario_id, tipo, detalle) VALUES (?, ?, 'estado', ?)",
            ).bind(
              rid,
              u.id,
              JSON.stringify({
                estado_pago: { antes: "pendiente", despues: "pagado" },
              }),
            ),
          ),
        );
      registrarActividad(c, u.id, "pago.registrar", {
        entidad: "reserva",
        entidadId: ids[0],
        detalle: {
          codigo: base,
          metodo: cobro.metodo,
          tipo: cobro.tipo,
          monto: cobro.monto,
          moneda,
        },
      });
    }
    for (const id of ids)
      await sincronizarSolicitudComentario(c.env.DB, id).catch((e) =>
        console.error("comentarios:", e),
      );
    registrarActividad(c, u.id, "reserva.crear", {
      entidad: "reserva",
      entidadId: ids[0],
      detalle: {
        codigo: base,
        venta: esVenta,
        tramos: n,
        cobro: modo,
        ...(tramos.some((t) => t.man) ? { precio_manual: true } : {}),
      },
    });
    return c.json(
      {
        status: "ok",
        id: ids[0],
        codigo: base,
        ids,
        codigos,
        total,
        moneda,
        modo,
        estado,
        saldo: r2(total - (cobro?.monto ?? 0)),
      },
      201,
    );
  }
  return c.json(
    { error: "No se pudo generar un código único, intenta de nuevo" },
    500,
  );
});
// Polígonos de zona del worker de precios (los mismos que usa la web para detectar la zona)
const PRECIOS_URL = "https://precios.luxurytransfersriviera.com.mx/precios";
let geoCache: { t: number; data: unknown } | null = null;
anclasRoutes.get("/zonas-geo", requireAuth(), async (c) => {
  if (geoCache && Date.now() - geoCache.t < 3_600_000)
    return c.json(geoCache.data);
  try {
    const res = await fetch(PRECIOS_URL, { signal: AbortSignal.timeout(8000) });
    if (!res.ok) throw new Error(String(res.status));
    // deno-lint-ignore no-explicit-any
    const d = (await res.json()) as any;
    const data = {
      zonasPoligonos: d.zonasPoligonos ?? [],
      zonasBlockeadas: d.zonasBlockeadas ?? [],
    };
    geoCache = { t: Date.now(), data };
    return c.json(data);
  } catch {
    return c.json(
      { error: "No se pudieron leer las zonas del worker de precios" },
      502,
    );
  }
});
