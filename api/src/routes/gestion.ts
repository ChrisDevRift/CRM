//api/src/routes/gestion.ts
import { Hono } from "hono";
import type { Bindings } from "../types";
import { generarCodigoManual } from "../lib/codigo";
import { requireAuth, tienePermiso, type UsuarioSesion } from "../lib/auth";
import { esAdmin } from "../lib/roles";
import { sincronizarSolicitudComentario } from "../lib/comentarios";
import { normalizarHora } from "../lib/normalizacion";
import { normalizarTelefono } from "../lib/telefono";
import { desglosePago } from "../lib/desglose-pago";
import { registrarActividad } from "../lib/actividad";
import { enlaceStripe } from "../lib/stripe-reembolso";
import { politicaReembolso } from "../lib/politica-reembolso";
import {
  pagadoEnLinea,
  normalizarCobro,
  guardarAplicaciones,
  recalcularEstadoPago,
  ETIQ_METODO,
  type Cobro,
  r2,
  resumenPagos,
  ERR_EFECTIVO_ECONOMY,
} from "../lib/pagos";
import {
  CAMPOS_BEBIDAS,
  CAMPOS_SILLAS,
  MAX_SILLAS,
  precioSillas,
  totalSillas,
  validarExtras,
} from "../lib/extras";
import { ERR_WORKER, extrasCotizacion } from "./nueva-reserva";
import {
  devolucionAlCancelar,
  dineroGrupo,
  tomarDeStripe,
  devolverEnStripe,
  errGuardadoStripe,
  stripeDisponible,
  type ParteStripe,
} from "../lib/reembolsos";
import { estadoCobro, validarCambioPrecio } from "../lib/candado-precio";
import { leerLugar, zonaDeLugar } from "../lib/lugares";

type Env = { Bindings: Bindings; Variables: { usuario: UsuarioSesion } };

export const ESTADOS = [
  "cotizacion_pendiente",
  "cotizacion_respondida",
  "nueva",
  "confirmada",
  "completada",
  "cancelada",
];

// ── Validadores: cada uno devuelve el valor ya limpio o un error ───────────
type R = { ok: true; v: string | number | null } | { ok: false; error: string };
const ok = (v: string | number | null): R => ({ ok: true, v });
const err = (error: string): R => ({ ok: false, error });
const vacio = (v: unknown) =>
  v === null || v === undefined || String(v).trim() === "";

const texto =
  (max: number, requerido = false) =>
  (v: unknown): R => {
    if (vacio(v)) return requerido ? err("es obligatorio") : ok(null);
    const s = String(v).trim();
    return s.length > max ? err(`máximo ${max} caracteres`) : ok(s);
  };
const enumerado =
  (vals: string[], nulo = false) =>
  (v: unknown): R => {
    if (vacio(v) && nulo) return ok(null);
    return vals.includes(String(v))
      ? ok(String(v))
      : err(`valores válidos: ${vals.join(", ")}`);
  };
const fecha =
  (requerido: boolean) =>
  (v: unknown): R => {
    if (vacio(v)) return requerido ? err("es obligatoria") : ok(null);
    return /^\d{4}-\d{2}-\d{2}$/.test(String(v))
      ? ok(String(v))
      : err("formato AAAA-MM-DD");
  };
const hora =
  (requerido: boolean) =>
  (v: unknown): R => {
    if (vacio(v)) return requerido ? err("es obligatoria") : ok(null);
    const h = normalizarHora(v); // acepta "2:30 PM" y lo guarda como "14:30"
    return /^([01]\d|2[0-3]):[0-5]\d$/.test(h) ? ok(h) : err("formato HH:MM");
  };
const entero =
  (min: number, max: number, nulo: boolean) =>
  (v: unknown): R => {
    if (vacio(v)) return nulo ? ok(null) : err("es obligatorio");
    const n = Number(v);
    return Number.isInteger(n) && n >= min && n <= max
      ? ok(n)
      : err(`entero entre ${min} y ${max}`);
  };
const numero =
  (min: number, max: number) =>
  (v: unknown): R => {
    const n = Number(v);
    return !vacio(v) && Number.isFinite(n) && n >= min && n <= max
      ? ok(n)
      : err(`número entre ${min} y ${max}`);
  };

// Campos que se pueden editar / capturar en una reserva (lista blanca: los nombres
// de columna que llegan al UPDATE salen SOLO de aquí).
const CAMPOS: Record<string, (v: unknown) => R> = {
  estado: enumerado(ESTADOS),
  tipo_viaje: enumerado(["one_way", "round_trip", "custom"]),
  vehiculo_id: texto(30, true),
  origen: texto(300, true),
  destino: texto(300, true),
  zona_origen_id: entero(1, 100000, true),
  zona_destino_id: entero(1, 100000, true),
  fecha_servicio: fecha(true),
  hora_servicio: hora(true),
  fecha_regreso: fecha(false),
  hora_regreso: hora(false),
  vuelo: texto(50),
  vuelo_regreso: texto(50),
  pasajeros: entero(1, 999, false),
  vehiculos: entero(1, 334, false),
  paradas_ida: entero(0, 9999, false),
  paradas_regreso: entero(0, 9999, false),
  tarifa: enumerado(["economy", "premium"], true),
  sillas_bebe: entero(0, MAX_SILLAS, false),
  sillas_nino: entero(0, MAX_SILLAS, false),
  sillas_booster: entero(0, MAX_SILLAS, false),
  bebidas_agua: entero(0, 999, false),
  bebidas_refresco: entero(0, 999, false),
  bebidas_cerveza: entero(0, 999, false),
  notas: texto(2000),
  notas_chofer: texto(1000),
  monto: numero(0, 1_000_000),
  moneda: enumerado(["USD", "MXN", "CAD"]),
  metodo_pago: enumerado(
    ["stripe", "paypal", "efectivo", "transferencia"],
    true,
  ),
  estado_pago: enumerado([
    "no_aplica",
    "pendiente",
    "pagado",
    "fallido",
    "reembolsado",
  ]),
  cupon_codigo: texto(50),
  duracion_min: entero(1, 1440, true),
};

// PATCH acepta lo mismo menos el estado y el método de pago: esos los decide el sistema según los cobros.
const {
  estado_pago: _estadoPago,
  metodo_pago: _metodoPago,
  ...CAMPOS_PATCH
} = CAMPOS;
const tieneCampo = (campo: string) =>
  Object.prototype.hasOwnProperty.call(CAMPOS_PATCH, campo);

// ════════════════════════════════════════════════════════════════════════
//  Catálogos para los formularios del panel (zonas, vehículos, estados)
// ════════════════════════════════════════════════════════════════════════
export const catalogosRoutes = new Hono<Env>();

catalogosRoutes.get("/", requireAuth(), async (c) => {
  const [zonas, vehiculos] = await Promise.all([
    c.env.DB.prepare("SELECT id, nombre FROM zona ORDER BY nombre").all(),
    c.env.DB.prepare(
      "SELECT id, label, capacidad FROM vehiculo ORDER BY label",
    ).all(),
  ]);
  return c.json({
    zonas: zonas.results,
    vehiculos: vehiculos.results,
    estados: ESTADOS,
  });
});

// ════════════════════════════════════════════════════════════════════════
//  Crear, editar, historial y precio sugerido — se monta en /reservas
// ════════════════════════════════════════════════════════════════════════
export const gestionRoutes = new Hono<Env>();

// ── POST /reservas/manual ────────────────────────────────────────────────
gestionRoutes.post("/manual", requireAuth("reservas.crear"), async (c) => {
  const body = await c.req.json<Record<string, unknown>>().catch(() => null);
  if (!body || typeof body !== "object")
    return c.json({ error: "JSON inválido" }, 400);

  // Cliente
  const nombre = String(body.nombre ?? "").trim();
  const email = String(body.email ?? "")
    .trim()
    .toLowerCase();
  const telRaw = String(body.telefono ?? "").trim();
  const telefono = telRaw ? normalizarTelefono(telRaw) : null;
  if (telRaw && !telefono)
    return c.json(
      {
        error:
          "telefono: usa formato internacional, por ejemplo +52 998 123 4567",
      },
      400,
    );
  if (nombre.length < 2 || nombre.length > 100)
    return c.json({ error: "nombre: entre 2 y 100 caracteres" }, 400);
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email))
    return c.json({ error: "email: formato inválido" }, 400);

  // Datos de la reserva
  const d: Record<string, string | number | null> = {};
  for (const campo of Object.keys(CAMPOS)) {
    if (body[campo] === undefined) continue;
    const r = CAMPOS[campo](body[campo]);
    if (!r.ok) return c.json({ error: `${campo}: ${r.error}` }, 400);
    d[campo] = r.v;
  }
  for (const req of [
    "tipo_viaje",
    "vehiculo_id",
    "origen",
    "destino",
    "fecha_servicio",
    "hora_servicio",
    "pasajeros",
  ]) {
    if (d[req] === undefined || d[req] === null)
      return c.json({ error: `${req}: es obligatorio` }, 400);
  }
  if (d.tipo_viaje === "round_trip" && (!d.fecha_regreso || !d.hora_regreso)) {
    return c.json(
      { error: "Un viaje redondo necesita fecha y hora de regreso" },
      400,
    );
  }

  const esVenta = body.es_venta === true || body.es_venta === "true";
  const estado =
    (d.estado as string) ?? (esVenta ? "confirmada" : "cotizacion_pendiente");
  const estadoPago =
    (d.estado_pago as string) ?? (esVenta ? "pendiente" : "no_aplica");
  const confirma = estado === "confirmada" || estado === "completada";
  const idioma = body.idioma === "en" ? "en" : "es";
  const usuarioId = c.get("usuario").id;
  if (confirma && !(Number(d.monto) > 0))
    return c.json(
      {
        error: "monto: indica el precio antes de crear una reserva confirmada",
      },
      400,
    );
  if (esVenta && d.estado_pago === "pagado")
    return c.json(
      {
        error:
          "estado_pago: registra el cobro en lugar de marcar la reserva como pagada",
      },
      400,
    );
  // Cobro inicial opcional (anticipo o pago completo), se valida antes de crear nada.
  const monedaRes = String(d.moneda ?? "USD");
  let cobro: Cobro | null = null;
  if (body.pago_inicial && typeof body.pago_inicial === "object") {
    if (!tienePermiso(c.get("usuario"), "pagos.registrar"))
      return c.json({ error: "No tienes permiso para registrar cobros" }, 403);
    if (!esVenta || !(Number(d.monto) > 0))
      return c.json(
        { error: "pago_inicial: solo aplica a una venta con monto" },
        400,
      );
    const n = normalizarCobro(body.pago_inicial as Record<string, unknown>, {
      moneda: monedaRes,
      saldo: Number(d.monto),
      pagado: 0,
    });
    if (!n.ok) return c.json({ error: `pago_inicial: ${n.error}` }, 400);
    cobro = n.v;
  }
  if (
    d.tarifa === "economy" &&
    (d.metodo_pago === "efectivo" || cobro?.metodo === "efectivo")
  )
    return c.json({ error: ERR_EFECTIVO_ECONOMY }, 400);
  // Se comprueba que el vehículo y las zonas existan antes de tocar nada, para no dejar
  // un cliente creado si la reserva después no se puede guardar.
  const veh = await c.env.DB.prepare(
    "SELECT 1 AS ok FROM vehiculo WHERE id = ?",
  )
    .bind(d.vehiculo_id)
    .first();
  if (!veh) return c.json({ error: "vehiculo_id: no existe" }, 400);
  for (const campoZona of ["zona_origen_id", "zona_destino_id"] as const) {
    if (d[campoZona] == null) continue;
    const z = await c.env.DB.prepare("SELECT 1 AS ok FROM zona WHERE id = ?")
      .bind(d[campoZona])
      .first();
    if (!z) return c.json({ error: `${campoZona}: no existe` }, 400);
  }

  // Cliente: si el email ya existe se reutiliza sin pisar su nombre ni su teléfono.
  // Si el correo es alterno de un cliente fusionado, se usa ese cliente.
  const alterno = email
    ? await c.env.DB.prepare(
        "SELECT cliente_id AS id FROM cliente_correo WHERE email = ?",
      )
        .bind(email)
        .first<{ id: number }>()
    : null;
  const cliente =
    alterno ??
    (email
      ? await c.env.DB.prepare(
          `INSERT INTO cliente (nombre, email, telefono, idioma_preferido) VALUES (?, ?, ?, ?)
           ON CONFLICT(email) DO UPDATE SET telefono = COALESCE(cliente.telefono, excluded.telefono)
           RETURNING id`,
        )
          .bind(nombre, email, telefono, idioma)
          .first<{ id: number }>()
      : await c.env.DB.prepare(
          "INSERT INTO cliente (nombre, email, telefono, idioma_preferido) VALUES (?, NULL, ?, ?) RETURNING id",
        )
          .bind(nombre, telefono, idioma)
          .first<{ id: number }>());
  if (!cliente)
    return c.json({ error: "No se pudo registrar el cliente" }, 500);

  // Reserva: se reintenta con otro código si por casualidad ya existe.
  for (let intento = 0; intento < 5; intento++) {
    const codigo = generarCodigoManual();
    try {
      const fila = await c.env.DB.prepare(
        `INSERT INTO reserva (
           codigo, cliente_id, es_venta, estado, tipo_viaje, vehiculo_id, origen, destino,
           zona_origen_id, zona_destino_id, fecha_servicio, hora_servicio, fecha_regreso, hora_regreso,
           vuelo, vuelo_regreso, pasajeros, notas, monto, moneda, cupon_codigo, metodo_pago,
            estado_pago, idioma, duracion_min, fuente, confirmada_por, confirmada_at
         ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?, 'manual', ?, ?)
         RETURNING id`,
      )
        .bind(
          codigo,
          cliente.id,
          esVenta ? 1 : 0,
          estado,
          d.tipo_viaje,
          d.vehiculo_id,
          d.origen,
          d.destino,
          d.zona_origen_id ?? null,
          d.zona_destino_id ?? null,
          d.fecha_servicio,
          d.hora_servicio,
          d.fecha_regreso ?? null,
          d.hora_regreso ?? null,
          d.vuelo ?? null,
          d.vuelo_regreso ?? null,
          d.pasajeros,
          d.notas ?? null,
          d.monto ?? 0,
          d.moneda ?? "USD",
          d.cupon_codigo ?? null,
          d.metodo_pago ??
            (cobro
              ? cobro.metodo === "transferencia"
                ? "transferencia"
                : "efectivo"
              : null),
          estadoPago,
          idioma,
          d.duracion_min ?? null,
          confirma ? usuarioId : null,
          confirma
            ? new Date().toISOString().replace("T", " ").slice(0, 19)
            : null,
        )
        .first<{ id: number }>();

      await c.env.DB.prepare(
        "INSERT INTO reserva_evento (reserva_id, usuario_id, tipo, detalle) VALUES (?, ?, 'creada', ?)",
      )
        .bind(fila!.id, usuarioId, JSON.stringify({ fuente: "manual", codigo }))
        .run();
      await sincronizarSolicitudComentario(c.env.DB, fila!.id).catch((e) =>
        console.error("comentarios:", e),
      );
      registrarActividad(c, usuarioId, "reserva.crear", {
        entidad: "reserva",
        entidadId: fila!.id,
        detalle: { codigo, venta: esVenta },
      });
      if (cobro) {
        const leyenda =
          `${cobro.monto} ${monedaRes}` +
          (cobro.moneda_recibida !== monedaRes
            ? ` (recibido ${cobro.monto_recibido} ${cobro.moneda_recibida})`
            : "");
        await c.env.DB.batch([
          c.env.DB.prepare(
            `INSERT INTO pago (reserva_id, tipo, concepto, metodo, proveedor, origen, estado, monto, moneda,
                               monto_recibido, moneda_recibida, referencia, nota, registrado_por)
             VALUES (?, ?, ?, ?, ?, 'manual', 'confirmado', ?, ?, ?, ?, ?, ?, ?)`,
          ).bind(
            fila!.id,
            cobro.tipo,
            cobro.concepto,
            cobro.metodo,
            cobro.proveedor,
            cobro.monto,
            monedaRes,
            cobro.monto_recibido,
            cobro.moneda_recibida,
            cobro.referencia,
            cobro.nota,
            usuarioId,
          ),
          guardarAplicaciones(c.env.DB, null, [{ codigo, monto: cobro.monto }]),
          c.env.DB.prepare(
            "INSERT INTO reserva_evento (reserva_id, usuario_id, tipo, detalle) VALUES (?, ?, 'editada', ?)",
          ).bind(
            fila!.id,
            usuarioId,
            JSON.stringify({
              [`Cobro · ${ETIQ_METODO[cobro.metodo]}`]: {
                antes: "—",
                despues: leyenda,
              },
            }),
          ),
        ]);
        await recalcularEstadoPago(c.env.DB, fila!.id, usuarioId);
        registrarActividad(c, usuarioId, "pago.registrar", {
          entidad: "reserva",
          entidadId: fila!.id,
          detalle: {
            codigo,
            metodo: cobro.metodo,
            tipo: cobro.tipo,
            monto: cobro.monto,
            moneda: monedaRes,
          },
        });
      }
      return c.json({ status: "ok", id: fila!.id, codigo }, 201);
    } catch (e) {
      const msg = String(e);
      if (msg.includes("UNIQUE")) continue; // código repetido: probar otro
      if (msg.includes("FOREIGN KEY"))
        return c.json({ error: "Vehículo o zona inexistente" }, 400);
      throw e;
    }
  }
  return c.json(
    { error: "No se pudo generar un código único, intenta de nuevo" },
    500,
  );
});

// ── POST /reservas/sugerir-precio ────────────────────────────────────────
// Pregunta al worker de pagos (la única fuente de las tarifas) y devuelve el precio.
gestionRoutes.post(
  "/sugerir-precio",
  requireAuth("reservas.ver"),
  async (c) => {
    const b = await c.req
      .json<{
        zona_origen_id?: number;
        zona_destino_id?: number;
        vehiculo_id?: string;
        tipo_viaje?: string;
        cantidad?: number;
        paradas_ida?: number;
        paradas_regreso?: number;
        moneda?: string;
        cupon?: string;
        tarifa?: string | null;
        sillas_bebe?: number;
        sillas_nino?: number;
        sillas_booster?: number;
        fecha?: string | null;
        fecha_regreso?: string | null;
      }>()
      .catch(() => null);
    if (!b) return c.json({ error: "JSON inválido" }, 400);

    const base = (c.env.PAYMENTS_WORKER_URL || "").replace(/\/+$/, "");
    if (!base)
      return c.json({ error: "PAYMENTS_WORKER_URL no está configurada" }, 503);

    const { results: zonas } = await c.env.DB.prepare(
      "SELECT id, nombre FROM zona WHERE id IN (?, ?)",
    )
      .bind(b.zona_origen_id ?? 0, b.zona_destino_id ?? 0)
      .all<{ id: number; nombre: string }>();
    const zOrigen = zonas.find((z) => z.id === b.zona_origen_id);
    const zDestino = zonas.find((z) => z.id === b.zona_destino_id);
    const veh = await c.env.DB.prepare(
      "SELECT label FROM vehiculo WHERE id = ?",
    )
      .bind(b.vehiculo_id ?? "")
      .first<{ label: string }>();

    if (!zOrigen || !zDestino)
      return c.json({ error: "Elige zona de origen y de destino" }, 400);
    if (!veh || b.vehiculo_id === "custom")
      return c.json(
        { error: "Elige un vehículo con tarifa (no personalizado)" },
        400,
      );

    const cupon = String(b.cupon ?? "").trim();
    const pedir = async (cu: string) => {
      const res = await fetch(`${base}/calculate-price`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          zonaOrigen: zOrigen.nombre,
          zonaDestino: zDestino.nombre,
          vehiculo: veh.label.toUpperCase(),
          tipo: b.tipo_viaje === "round_trip" ? "REDONDO" : "SENCILLO",
          cantidad: Math.min(
            Math.max(Math.floor(Number(b.cantidad)) || 1, 1),
            334,
          ),
          currency: b.moneda ?? "USD",
          cupon: cu,
          ...extrasCotizacion(b),
          fechaRegreso: b.fecha_regreso || undefined,
          stops: b.paradas_ida ?? 0,
          stopsR: b.paradas_regreso ?? 0,
        }),
        signal: AbortSignal.timeout(8000),
      });
      const data = (await res.json().catch(() => ({}))) as {
        amount?: number;
        amountUSD?: number;
        currency?: string;
        error?: string;
      };
      return { res, data };
    };
    try {
      // Con cupón se pregunta también el precio sin él: así se sabe si el descuento se aplicó.
      const [{ res, data }, sin] = await Promise.all([
        pedir(cupon),
        cupon ? pedir("").catch(() => null) : null,
      ]);
      if (!res.ok || typeof data.amount !== "number") {
        return c.json(
          {
            error:
              ERR_WORKER[String(data.error)] ??
              `El worker de precios respondió: ${data.error ?? res.status}`,
          },
          502,
        );
      }
      return c.json({
        monto: data.amount,
        moneda: data.currency,
        monto_usd: data.amountUSD,
        cupon_aplicado: cupon
          ? typeof sin?.data.amount === "number"
            ? sin.data.amount > data.amount
            : null // no se pudo saber
          : null,
      });
    } catch {
      return c.json(
        { error: "No se pudo consultar el worker de precios" },
        502,
      );
    }
  },
);
// ── GET /reservas/:id/pago ───────────────────────────────────────────────
gestionRoutes.get("/:id/pago", requireAuth("reservas.ver"), async (c) => {
  const id = parseInt(c.req.param("id"));
  if (!Number.isFinite(id)) return c.json({ error: "id inválido" }, 400);
  const pago = await desglosePago(c.env.DB, id);
  if (!pago) return c.json({ error: "No encontrada" }, 404);
  return c.json({ pago });
});
// ── GET /reservas/:id/eventos ────────────────────────────────────────────
gestionRoutes.get("/:id/eventos", requireAuth("reservas.ver"), async (c) => {
  const id = parseInt(c.req.param("id"));
  if (!Number.isFinite(id)) return c.json({ error: "id inválido" }, 400);

  const { results } = await c.env.DB.prepare(
    `SELECT e.id, e.tipo, e.detalle, e.created_at, u.nombre AS usuario
     FROM reserva_evento e LEFT JOIN usuario u ON u.id = e.usuario_id
     WHERE e.reserva_id = ? ORDER BY e.id DESC LIMIT 100`,
  )
    .bind(id)
    .all<{
      id: number;
      tipo: string;
      detalle: string | null;
      created_at: string;
      usuario: string | null;
    }>();

  return c.json({
    eventos: results.map((e) => {
      let detalle: unknown = null;
      try {
        detalle = e.detalle ? JSON.parse(e.detalle) : null;
      } catch {
        /* queda null */
      }
      return { ...e, detalle };
    }),
  });
});
// ── POST /reservas/:id/accion ────────────────────────────────────────────
// Cambios de estado con reglas: motivo y reembolso al cancelar, alcance en multi-stop.
const ACCIONES: Record<
  string,
  {
    desde: string[];
    hacia: string;
    permiso: Parameters<typeof tienePermiso>[1];
  }
> = {
  marcar_respondida: {
    desde: ["cotizacion_pendiente"],
    hacia: "cotizacion_respondida",
    permiso: "reservas.editar",
  },
  confirmar: {
    desde: ["cotizacion_pendiente", "cotizacion_respondida", "nueva"],
    hacia: "confirmada",
    permiso: "reservas.confirmar",
  },
  completar: {
    desde: ["confirmada"],
    hacia: "completada",
    permiso: "reservas.editar",
  },
  cancelar: {
    desde: [
      "cotizacion_pendiente",
      "cotizacion_respondida",
      "nueva",
      "confirmada",
    ],
    hacia: "cancelada",
    permiso: "reservas.cancelar",
  },
  reactivar: { desde: ["cancelada"], hacia: "", permiso: "reservas.editar" }, // el destino depende de la reserva
  reabrir: {
    desde: ["completada"],
    hacia: "confirmada",
    permiso: "reservas.editar",
  },
};

gestionRoutes.post("/:id/accion", requireAuth("reservas.ver"), async (c) => {
  const id = parseInt(c.req.param("id"));
  if (!Number.isFinite(id)) return c.json({ error: "id inválido" }, 400);
  const body = await c.req.json<Record<string, unknown>>().catch(() => null);
  if (!body || typeof body !== "object")
    return c.json({ error: "JSON inválido" }, 400);

  const accion = String(body.accion ?? "");
  const def = ACCIONES[accion];
  if (!def) return c.json({ error: "Acción no válida" }, 400);

  const u = c.get("usuario");
  if (!tienePermiso(u, def.permiso))
    return c.json({ error: "No tienes permiso para esta acción" }, 403);
  if (accion === "reabrir" && !esAdmin(u))
    return c.json(
      { error: "Solo un administrador puede reabrir una reserva completada" },
      403,
    );

  const r = await c.env.DB.prepare("SELECT * FROM reserva WHERE id = ?")
    .bind(id)
    .first<Record<string, any>>();
  if (!r) return c.json({ error: "No encontrada" }, 404);
  if (!def.desde.includes(r.estado))
    return c.json(
      { error: `Esa acción no aplica a una reserva en estado ${r.estado}` },
      400,
    );

  // ── Datos propios de cada acción ──
  let hacia = def.hacia;
  if (accion === "reactivar") {
    if (r.estado_pago === "reembolsado")
      return c.json(
        {
          error:
            "Una reserva reembolsada no se puede reactivar: crea una nueva",
        },
        400,
      );
    hacia =
      r.es_venta !== 1
        ? "cotizacion_pendiente"
        : r.confirmada_at
          ? "confirmada"
          : "nueva";
  }

  let montoNuevo: number | null = null;
  let motivoPrecio = "";
  if (accion === "confirmar") {
    if (!vacio(body.monto)) {
      const m = numero(0, 1_000_000)(body.monto);
      if (!m.ok || !(Number(m.v) > 0))
        return c.json({ error: "monto: indica un precio mayor a 0" }, 400);
      montoNuevo = Number(m.v);
    }
    if (!((montoNuevo ?? Number(r.monto)) > 0))
      return c.json(
        {
          error: "Falta el monto: no se puede confirmar un servicio sin precio",
        },
        400,
      );
    if (montoNuevo !== null && montoNuevo !== Number(r.monto)) {
      const permitido = await validarCambioPrecio(c.env.DB, {
        reservaId: id,
        usuario: u,
        campos: ["monto"],
        motivo: body.motivo,
      });
      if (!permitido.ok)
        return c.json({ error: permitido.error }, permitido.status);
      motivoPrecio = permitido.motivo;
    }
  }
  if (accion === "completar") {
    const f = await c.env.DB.prepare(
      `SELECT COALESCE(SUM(chofer_id IS NOT NULL AND unidad_id IS NOT NULL), 0) AS listos
       FROM asignacion WHERE reserva_id = ?`,
    )
      .bind(id)
      .first<{ listos: number }>();
    const tramos =
      r.tipo_viaje === "round_trip" && r.fecha_regreso && r.hora_regreso
        ? 2
        : 1;
    const faltan = Number(r.vehiculos ?? 1) * tramos - Number(f?.listos ?? 0);
    const admin = esAdmin(u);
    if (faltan > 0 && !(admin && body.forzar === true))
      return c.json(
        {
          error: `Faltan ${faltan} asignaciones completas (chofer y unidad) para cerrar el servicio.${admin ? " Como administrador puedes completarla de todos modos." : ""}`,
          puede_forzar: admin,
        },
        400,
      );
  }
  type Pieza = {
    reserva_id: number;
    pago_id: number | null;
    monto: number;
    via: "stripe" | "registro";
    refund_id: string | null;
  };
  let motivo = "";
  let reembolso = "no";
  const montoReembolso = new Map<number, number>(); // id de traslado → monto a reembolsar
  const retenidoDe = new Map<number, number>(); // id de traslado → cobrado que se queda
  const piezas: Pieza[] = [];
  let totalReembolso = 0;
  let alcanceTodos = false;
  let via = "registro";
  let reembolsoStripeId: string | null = null;
  if (accion === "cancelar") {
    motivo = String(body.motivo ?? "").trim();
    if (motivo.length < 2 || motivo.length > 200)
      return c.json({ error: "motivo: entre 2 y 200 caracteres" }, 400);
    reembolso = String(body.reembolso ?? "no");
    if (!["no", "total", "parcial"].includes(reembolso))
      return c.json({ error: "reembolso: valor inválido" }, 400);
    alcanceTodos = String(body.alcance ?? "tramo") === "todos";
  }

  // ── A qué traslados se aplica ──
  let targets: Record<string, any>[] = [r];
  if (r.grupo_id && (alcanceTodos || accion === "confirmar")) {
    const { results } = await c.env.DB.prepare(
      accion === "confirmar"
        ? "SELECT * FROM reserva WHERE grupo_id = ? AND estado = 'nueva' AND id <> ?"
        : "SELECT * FROM reserva WHERE grupo_id = ? AND estado NOT IN ('cancelada','completada') AND id <> ?",
    )
      .bind(r.grupo_id, id)
      .all<Record<string, any>>();
    targets = [r, ...results];
  }

  // ── Cuánto se devuelve de cada traslado y cuánto se retiene ──
  if (accion === "cancelar") {
    const din = await dineroGrupo(c.env.DB, id);
    if (!din)
      return c.json(
        { error: "No se pudo calcular el dinero de la reserva" },
        500,
      );
    const tr = new Map(din.tramos.map((t) => [t.id, t]));
    const dinDe = (tid: number) =>
      tr.get(tid) ?? { disponible: 0, excedente: 0 };
    const dispDe = (tid: number) => dinDe(tid).disponible;
    // Lo cobrado por encima del precio actual se devuelve siempre completo, aunque se elija «no reembolsar».
    if (reembolso === "no")
      for (const t of targets)
        if (dinDe(t.id).excedente > 0.005)
          montoReembolso.set(t.id, devolucionAlCancelar(dinDe(t.id), 0));

    if (reembolso !== "no") {
      const conPago = targets.filter((t) => dispDe(t.id) > 0.005);
      if (!conPago.length)
        return c.json(
          { error: "Ese traslado no tiene cobros registrados que reembolsar" },
          400,
        );
      if (reembolso === "total") {
        for (const t of conPago) montoReembolso.set(t.id, dispDe(t.id));
      } else {
        const manual = String(body.reembolso_monto ?? "").trim();
        if (manual !== "") {
          if (!esAdmin(u))
            return c.json(
              {
                error:
                  "Solo un administrador puede indicar un monto distinto al de la política",
              },
              403,
            );
          if (alcanceTodos)
            return c.json(
              {
                error:
                  "Con «todos los traslados» el reembolso se calcula por política",
              },
              400,
            );
          const m = Number(manual);
          if (!(m > 0 && m < dispDe(r.id)))
            return c.json(
              {
                error:
                  "reembolso_monto: mayor a 0 y menor a lo cobrado de este traslado (para todo, elige reembolso total)",
              },
              400,
            );
          if (m < dinDe(r.id).excedente - 0.005)
            return c.json(
              {
                error: `reembolso_monto: mínimo ${dinDe(r.id).excedente} ${r.moneda}, lo cobrado por encima del precio actual se devuelve completo`,
              },
              400,
            );
          montoReembolso.set(r.id, r2(m));
        } else {
          let sinPolitica = 0;
          let horasMin = 0;
          for (const t of conPago) {
            const pol = politicaReembolso(t.fecha_servicio, t.hora_servicio);
            horasMin = pol.horas_min;
            if (!pol.aplica) sinPolitica++;
            const m = devolucionAlCancelar(
              dinDe(t.id),
              pol.aplica ? pol.pct : 0,
            );
            if (m > 0) montoReembolso.set(t.id, m);
          }
          if (!montoReembolso.size)
            return c.json(
              {
                error: sinPolitica
                  ? `Faltan menos de ${horasMin} h para el servicio: por política no corresponde reembolso.${
                      esAdmin(u)
                        ? " Puedes indicar un monto a mano."
                        : " Un administrador puede indicar un monto."
                    }`
                  : "El porcentaje de reembolso configurado es 0%",
              },
              400,
            );
        }
      }
    }
    for (const t of targets)
      retenidoDe.set(
        t.id,
        r2(Math.max(0, dispDe(t.id) - (montoReembolso.get(t.id) ?? 0))),
      );
    totalReembolso = r2(
      [...montoReembolso.values()].reduce((s, v) => s + v, 0),
    );
    if (totalReembolso > 0 && body.reembolso_via === "stripe") {
      if (!esAdmin(u))
        return c.json(
          {
            error:
              "Solo un administrador puede reembolsar en Stripe desde el CRM",
          },
          403,
        );
      via = "stripe";
    }

    // Reembolso real en Stripe: ANTES de tocar la base. Puede repartirse entre varios cobros.
    const asientos = (ps: Pieza[]) =>
      ps.map((p) =>
        c.env.DB.prepare(
          `INSERT INTO reembolso (grupo_id, reserva_id, pago_id, monto, moneda, via, stripe_refund_id, motivo, created_by)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).bind(
          din.grupo_id,
          p.reserva_id,
          p.pago_id,
          p.monto,
          din.moneda,
          p.via,
          p.refund_id,
          motivo,
          u.id,
        ),
      );
    if (via === "stripe" && totalReembolso > 0) {
      const plan: ParteStripe[] = [];
      for (const [tid, m] of montoReembolso) {
        const partes = tomarDeStripe(din.stripe, tid, m);
        if (!partes)
          return c.json(
            {
              error: `Los cobros de Stripe del traslado ${tr.get(tid)?.codigo} solo permiten devolver ${stripeDisponible(din.stripe, tid)} ${din.moneda}. Usa «Solo registrar» para el resto.`,
            },
            400,
          );
        plan.push(...partes);
      }
      const { hechas, fallo } = await devolverEnStripe(c.env, plan, { codigo: din.grupo_codigo });
      if (fallo) {
        if (hechas.length) {
          // Quedó a medias: se asienta lo ya devuelto para que el CRM y Stripe coincidan.
          const sumas = new Map<number, number>();
          for (const h of hechas)
            sumas.set(
              h.reserva_id,
              r2((sumas.get(h.reserva_id) ?? 0) + h.monto),
            );
          await c.env.DB.batch([
            ...asientos(hechas.map((h) => ({ ...h, via: "stripe" as const }))),
            ...[...sumas].map(([tid, m]) =>
              c.env.DB.prepare(
                "UPDATE reserva SET monto_reembolsado = COALESCE(monto_reembolsado, 0) + ?, updated_at = datetime('now') WHERE id = ?",
              ).bind(m, tid),
            ),
          ]);
          await recalcularEstadoPago(c.env.DB, id, u.id);
          return c.json(
            {
              error: `Se devolvieron ${r2(hechas.reduce((s, h) => s + h.monto, 0))} ${din.moneda} en Stripe, pero falló un cobro posterior: ${fallo} La reserva NO se canceló. Revisa los montos y vuelve a intentarlo.`,
            },
            502,
          );
        }
        return c.json({ error: fallo }, 502);
      }
      piezas.push(...plan.map((p) => ({ ...p, via: "stripe" as const })));
      reembolsoStripeId = plan.map((p) => p.refund_id).join(", ");
    } else {
      for (const [tid, m] of montoReembolso)
        piezas.push({
          reserva_id: tid,
          pago_id: null,
          monto: m,
          via: "registro",
          refund_id: null,
        });
    }
  }
  // ── Sentencias: UPDATE + evento por cada reserva afectada ──
  const sentencias: D1PreparedStatement[] = [];
  for (const t of targets) {
    const cambios: Record<string, { antes: unknown; despues: unknown }> = {};
    const sets: string[] = [];
    const params: unknown[] = [];
    const poner = (col: string, antes: unknown, despues: unknown) => {
      cambios[col] = { antes, despues };
      sets.push(`${col} = ?`);
      params.push(despues);
    };

    poner("estado", t.estado, hacia);
    if (accion === "confirmar") {
      if (t.es_venta !== 1) sets.push("es_venta = 1");
      if (t.estado_pago === "no_aplica")
        poner("estado_pago", "no_aplica", "pendiente");
      if (t.id === id && montoNuevo !== null) {
        poner("monto", t.monto, montoNuevo);
        if (motivoPrecio)
          cambios.motivo = { antes: null, despues: motivoPrecio };
      }
      if (!t.confirmada_at) {
        sets.push("confirmada_por = ?");
        params.push(u.id);
        sets.push("confirmada_at = datetime('now')");
      }
    }
    if (accion === "cancelar") {
      poner("motivo_cancelacion", t.motivo_cancelacion ?? null, motivo);
      const devolver = montoReembolso.get(t.id);
      if (devolver !== undefined) {
        poner("estado_pago", t.estado_pago, "reembolsado");
        poner(
          "monto_reembolsado",
          t.monto_reembolsado ?? null,
          r2(Number(t.monto_reembolsado ?? 0) + devolver),
        );
        if (reembolsoStripeId)
          cambios.reembolso_stripe = {
            antes: null,
            despues: reembolsoStripeId,
          };
      }
      poner("monto_retenido", t.monto_retenido ?? 0, retenidoDe.get(t.id) ?? 0);
    }
    if (accion === "reactivar") {
      poner("motivo_cancelacion", t.motivo_cancelacion ?? null, null);
      poner("monto_retenido", t.monto_retenido ?? 0, 0);
    }
    sets.push("updated_at = datetime('now')");

    sentencias.push(
      c.env.DB.prepare(
        `UPDATE reserva SET ${sets.join(", ")} WHERE id = ?`,
      ).bind(...params, t.id),
      c.env.DB.prepare(
        "INSERT INTO reserva_evento (reserva_id, usuario_id, tipo, detalle) VALUES (?, ?, 'estado', ?)",
      ).bind(t.id, u.id, JSON.stringify(cambios)),
    );
  }
  for (const p of piezas)
    sentencias.push(
      c.env.DB.prepare(
        `INSERT INTO reembolso (grupo_id, reserva_id, pago_id, monto, moneda, via, stripe_refund_id, motivo, created_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).bind(
        r.grupo_id,
        p.reserva_id,
        p.pago_id,
        p.monto,
        r.moneda,
        p.via,
        p.refund_id,
        motivo,
        u.id,
      ),
    );
  if (accion === "completar")
    sentencias.push(
      c.env.DB.prepare(
        `UPDATE asignacion SET estado_servicio = 'completado', estado_at = datetime('now'), updated_at = datetime('now')
         WHERE reserva_id = ? AND estado_servicio <> 'no_show'`,
      ).bind(id),
    );
  if (accion === "reabrir")
    sentencias.push(
      c.env.DB.prepare(
        `UPDATE asignacion SET estado_servicio = 'a_bordo', updated_at = datetime('now')
         WHERE reserva_id = ? AND estado_servicio = 'completado'`,
      ).bind(id),
    );
  try {
    await c.env.DB.batch(sentencias);
  } catch (e) {
    if (reembolsoStripeId)
      return c.json(
        {
          error: errGuardadoStripe(reembolsoStripeId),
        },
        500,
      );
    throw e;
  }
  // Confirmar puede cambiar el monto; cancelar y reactivar mueven lo cobrado.
  if (["confirmar", "cancelar", "reactivar"].includes(accion)) {
    try {
      await recalcularEstadoPago(c.env.DB, id, u.id);
    } catch (e) {
      console.error("estado_pago:", e);
    }
  }
  if (["confirmar", "cancelar", "reactivar", "reabrir"].includes(accion)) {
    const detalle: Record<string, unknown> = { codigo: r.codigo };
    if (accion === "cancelar") {
      detalle.motivo = motivo;
      detalle.reembolso =
        reembolso === "parcial"
          ? `parcial (${totalReembolso} ${r.moneda})`
          : reembolso === "no" && totalReembolso > 0
            ? `solo lo cobrado de más (${totalReembolso} ${r.moneda})`
            : reembolso;
      detalle.via = via;
      if (reembolsoStripeId) detalle.stripe = reembolsoStripeId;
      if (targets.length > 1) detalle.traslados = targets.length;
    }
    registrarActividad(c, u.id, `reserva.${accion}`, {
      entidad: "reserva",
      entidadId: id,
      detalle,
    });
  }

  for (const t of targets)
    await sincronizarSolicitudComentario(c.env.DB, t.id).catch((e) =>
      console.error("comentarios:", e),
    );
  return c.json({
    status: "ok",
    estado: hacia,
    afectadas: targets.length,
    ...(accion === "cancelar" ? { reembolsado: totalReembolso } : {}),
  });
});
// ── PATCH /reservas/:id ─────────────────────────────────────────────────
// Edita cualquier campo de la lista blanca y deja constancia en el historial.
// `motivo` no es un campo de la reserva: solo acompaña a un cambio de precio en un traslado ya pagado.
gestionRoutes.patch("/:id", requireAuth("reservas.ver"), async (c) => {
  const id = parseInt(c.req.param("id"));
  if (!Number.isFinite(id)) return c.json({ error: "id inválido" }, 400);

  const body = await c.req.json<Record<string, unknown>>().catch(() => null);
  if (!body || typeof body !== "object")
    return c.json({ error: "JSON inválido" }, 400);

  const actual = await c.env.DB.prepare("SELECT * FROM reserva WHERE id = ?")
    .bind(id)
    .first<Record<string, unknown>>();
  if (!actual) return c.json({ error: "No encontrada" }, 404);

  const cambios: Record<string, { antes: unknown; despues: unknown }> = {};
  const sets: string[] = [];
  const params: unknown[] = [];

  for (const [campo, valor] of Object.entries(body)) {
    if (["motivo", "lugar_origen", "lugar_destino"].includes(campo)) continue;
    if (!tieneCampo(campo))
      return c.json({ error: `Campo no editable: ${campo}` }, 400);
    const r = CAMPOS_PATCH[campo](valor);
    if (!r.ok) return c.json({ error: `${campo}: ${r.error}` }, 400);
    if (r.v === (actual[campo] ?? null)) continue; // no cambió
    cambios[campo] = { antes: actual[campo] ?? null, despues: r.v };
    sets.push(`${campo} = ?`);
    params.push(r.v);
  }

  if (!sets.length) return c.json({ status: "ok", cambios: 0 });
  // Cancelar y reactivar mueven dinero (retención y reembolso): solo por POST /reservas/:id/accion.
  if (
    cambios.estado &&
    (cambios.estado.despues === "cancelada" || actual.estado === "cancelada")
  )
    return c.json(
      {
        error:
          "Para cancelar o reactivar una reserva usa los botones Cancelar y Reactivar: así se registra qué pasa con lo cobrado.",
      },
      400,
    );
  // Dinero ya cobrado: la regla es la misma para todas las rutas que tocan el precio.
  const u = c.get("usuario");
  const tocados = Object.keys(cambios);
  // El tipo de viaje cambia el costo de las sillas (abajo se recalcula).
  if (cambios.tipo_viaje && CAMPOS_SILLAS.some((k) => Number(actual[k]) > 0))
    tocados.push("precio_sillas");
  // Origen y destino solo cambian eligiendo un lugar de la lista (lugar_origen / lugar_destino).
  // Excepción: sin zona guardada (servicios fuera de tarifa, p. ej. otro estado) un administrador puede escribirlo,
  // con motivo si ya está pagado.
  for (const lado of ["origen", "destino"] as const) {
    const texto = cambios[lado] ? String(cambios[lado].despues) : "";
    if (!texto || texto === String(actual[lado] ?? "").trim()) continue;
    const lugar = leerLugar(body[`lugar_${lado}`], texto);
    const campoZona = `zona_${lado}_id`;
    const sinZona = esAdmin(u) && !actual[campoZona];
    if (sinZona) tocados.push(campoZona); // pide motivo solo si está pagado
    // El texto libre no trae zona: ponerla exige elegir el lugar de la lista.
    if (!lugar && sinZona && !cambios[campoZona]) continue;
    if (!lugar)
      return c.json(
        { error: `${lado}: elige una opción de la lista de lugares` },
        400,
      );
    if (!(await estadoCobro(c.env.DB, id)).pagado_completo) continue;
    // Precio bloqueado: el lugar debe estar en la zona que corresponde.
    let zona: number | null = null;
    let sinPoligonos = false;
    try {
      zona = await zonaDeLugar(c.env.DB, lugar);
    } catch (e) {
      console.error("zonas:", e);
      sinPoligonos = true;
    }
    if (esAdmin(u)) {
      // Un lugar de otra zona pide motivo aunque no se haya declarado el cambio de zona.
      const declarada = cambios[campoZona]?.despues ?? actual[campoZona];
      if (zona && zona !== declarada) tocados.push(campoZona);
      continue;
    }
    if (sinPoligonos)
      return c.json(
        {
          error:
            "No se pudo comprobar la zona de ese lugar. Intenta de nuevo en un momento.",
        },
        503,
      );
    if (!actual[campoZona])
      return c.json(
        {
          error: `Este traslado no tiene zona de ${lado} guardada: solo un administrador puede cambiar ese lugar`,
        },
        403,
      );
    if (!zona)
      return c.json(
        {
          error:
            "Ese lugar está fuera de las zonas con tarifa. Solo un administrador puede usarlo en un traslado pagado",
        },
        403,
      );
    if (zona !== actual[campoZona])
      return c.json(
        {
          error:
            "Ese lugar está en otra zona. Cambiar de zona modifica el precio y solo un administrador puede hacerlo",
        },
        403,
      );
  }
  const permitido = await validarCambioPrecio(c.env.DB, {
    reservaId: id,
    usuario: u,
    campos: tocados,
    motivo: body.motivo,
  });
  if (!permitido.ok)
    return c.json({ error: permitido.error }, permitido.status);
  const motivo = permitido.motivo;
  // El tipo de viaje de un traslado de multi-ruta no se cambia: la estructura es del grupo.
  if (cambios.tipo_viaje && actual.reserva_padre)
    return c.json(
      {
        error:
          "El tipo de viaje de un traslado de multi-ruta no se puede cambiar",
      },
      400,
    );
  // Un viaje redondo necesita fecha y hora de regreso.
  if (cambios.tipo_viaje || cambios.fecha_regreso || cambios.hora_regreso) {
    const tipoFinal = String(cambios.tipo_viaje?.despues ?? actual.tipo_viaje);
    const fReg = cambios.fecha_regreso
      ? cambios.fecha_regreso.despues
      : actual.fecha_regreso;
    const hReg = cambios.hora_regreso
      ? cambios.hora_regreso.despues
      : actual.hora_regreso;
    if (tipoFinal === "round_trip" && (!fReg || !hReg))
      return c.json(
        { error: "Un viaje redondo necesita fecha y hora de regreso" },
        400,
      );
  }
  // Sillas y bebidas: las reglas se revisan solo si se tocó algo relacionado.
  const toca = (campos: readonly string[]) => campos.some((k) => cambios[k]);
  const final = (k: string) => (cambios[k] ? cambios[k].despues : actual[k]);
  if (
    toca([
      "tarifa",
      "vehiculo_id",
      "pasajeros",
      ...CAMPOS_SILLAS,
      ...CAMPOS_BEBIDAS,
    ])
  ) {
    const e = validarExtras(
      Object.fromEntries(
        [
          "tarifa",
          "vehiculo_id",
          "pasajeros",
          ...CAMPOS_SILLAS,
          ...CAMPOS_BEBIDAS,
        ].map((k) => [k, final(k)]),
      ),
    );
    if (e) return c.json({ error: `Extras: ${e}` }, 400);
  }
  // El costo de las sillas (solo para el desglose; el monto lo decide el equipo) sigue a lo editado.
  if (toca([...CAMPOS_SILLAS, "moneda", "tipo_viaje"])) {
    const n = totalSillas(
      Object.fromEntries(CAMPOS_SILLAS.map((k) => [k, Number(final(k))])),
    );
    sets.push("precio_sillas = ?");
    params.push(
      await precioSillas(
        c.env,
        n,
        String(final("moneda")),
        final("tipo_viaje") === "round_trip",
      ),
    );
  }
  // Efectivo solo con Premium. Al pasar un traslado a Economy, el "efectivo" pendiente se quita de toda la reserva;
  // si ya hubo cobros en efectivo, no se permite.
  let quitarEfectivo: number[] = [];
  if (cambios.tarifa) {
    const ids = (await resumenPagos(c.env.DB, id))?.ids ?? [id];
    if (cambios.tarifa.despues === "economy") {
      const marcas = ids.map(() => "?").join(",");
      const cobrado = await c.env.DB.prepare(
        `SELECT 1 AS si FROM pago WHERE metodo = 'efectivo' AND estado = 'confirmado' AND reserva_id IN (${marcas}) LIMIT 1`,
      )
        .bind(...ids)
        .first();
      if (cobrado)
        return c.json(
          {
            error:
              "Esta reserva ya tiene cobros en efectivo y la tarifa Economy no lo acepta. Anula ese cobro o deja la tarifa Premium.",
          },
          400,
        );
      const { results } = await c.env.DB.prepare(
        `SELECT id FROM reserva WHERE metodo_pago = 'efectivo' AND id IN (${marcas})`,
      )
        .bind(...ids)
        .all<{ id: number }>();
      quitarEfectivo = results.map((x) => x.id);
      if (quitarEfectivo.includes(id)) {
        cambios.metodo_pago = { antes: "efectivo", despues: null };
        sets.push("metodo_pago = NULL");
      }
      quitarEfectivo = quitarEfectivo.filter((x) => x !== id);
    }
  }
  const nuevoEstado = cambios.estado?.despues;

  // Una reserva ya confirmada no vuelve a "Nueva".
  if (nuevoEstado === "nueva" && actual.confirmada_at)
    return c.json(
      { error: "Una reserva ya confirmada no puede volver a Nueva" },
      400,
    );
  // Un servicio no se confirma ni se completa sin precio.
  if (nuevoEstado === "confirmada" || nuevoEstado === "completada") {
    const montoFinal = cambios.monto
      ? Number(cambios.monto.despues)
      : Number(actual.monto);
    if (!(montoFinal > 0))
      return c.json(
        {
          error: "Falta el monto: no se puede confirmar un servicio sin precio",
        },
        400,
      );
  }
  // Permisos según lo que realmente cambia:
  //  - confirmar (primera vez que pasa a confirmada/completada) exige "confirmar";
  //  - cualquier otro cambio exige "editar".
  const confirma =
    (nuevoEstado === "confirmada" || nuevoEstado === "completada") &&
    !actual.confirmada_at;
  const otros = Object.keys(cambios).some(
    (k) => !(k === "estado" && confirma),
  );
  if (confirma && !tienePermiso(u, "reservas.confirmar"))
    return c.json({ error: "No tienes permiso para confirmar reservas" }, 403);
  if (otros && !tienePermiso(u, "reservas.editar"))
    return c.json({ error: "No tienes permiso para editar reservas" }, 403);

  // Nueva, confirmada o completada es una venta.
  if (
    (nuevoEstado === "nueva" ||
      nuevoEstado === "confirmada" ||
      nuevoEstado === "completada") &&
    actual.es_venta !== 1
  ) {
    sets.push("es_venta = 1");
  }
  // Se registra quién confirmó y cuándo, solo la primera vez.
  if (confirma) {
    sets.push("confirmada_por = ?");
    params.push(u.id);
    sets.push("confirmada_at = datetime('now')");
  }
  sets.push("updated_at = datetime('now')");

  const soloEstado = Object.keys(cambios).length === 1 && cambios.estado;
  const sentencias: D1PreparedStatement[] = [
    c.env.DB.prepare(`UPDATE reserva SET ${sets.join(", ")} WHERE id = ?`).bind(
      ...params,
      id,
    ),
    c.env.DB.prepare(
      "INSERT INTO reserva_evento (reserva_id, usuario_id, tipo, detalle) VALUES (?, ?, ?, ?)",
    ).bind(
      id,
      c.get("usuario").id,
      soloEstado ? "estado" : "editada",
      JSON.stringify(
        motivo
          ? { ...cambios, motivo: { antes: null, despues: motivo } }
          : cambios,
      ),
    ),
  ];
  for (const otro of quitarEfectivo)
    sentencias.push(
      c.env.DB.prepare(
        "UPDATE reserva SET metodo_pago = NULL, updated_at = datetime('now') WHERE id = ?",
      ).bind(otro),
      c.env.DB.prepare(
        "INSERT INTO reserva_evento (reserva_id, usuario_id, tipo, detalle) VALUES (?, ?, 'editada', ?)",
      ).bind(
        otro,
        u.id,
        JSON.stringify({ metodo_pago: { antes: "efectivo", despues: null } }),
      ),
    );
  // Confirmar un tramo confirma también los demás tramos de su reserva que sigan en "Nueva".
  if (confirma && nuevoEstado === "confirmada" && actual.reserva_padre) {
    sentencias.push(
      c.env.DB.prepare(
        `INSERT INTO reserva_evento (reserva_id, usuario_id, tipo, detalle)
         SELECT id, ?1, 'estado', ?2 FROM reserva
         WHERE reserva_padre = ?3 AND estado = 'nueva' AND id <> ?4`,
      ).bind(
        u.id,
        JSON.stringify({ estado: { antes: "nueva", despues: "confirmada" } }),
        actual.reserva_padre,
        id,
      ),
      c.env.DB.prepare(
        `UPDATE reserva SET estado = 'confirmada', es_venta = 1, confirmada_por = ?1,
                confirmada_at = datetime('now'), updated_at = datetime('now')
         WHERE reserva_padre = ?2 AND estado = 'nueva' AND id <> ?3`,
      ).bind(u.id, actual.reserva_padre, id),
    );
  }
  try {
    await c.env.DB.batch(sentencias);
  } catch (e) {
    if (String(e).includes("FOREIGN KEY"))
      return c.json({ error: "Vehículo o zona inexistente" }, 400);
    throw e;
  }
  // Cambió el precio, la moneda o el estado (una cotización pasa a venta): se compara de nuevo contra lo cobrado.
  if (cambios.monto || cambios.moneda || cambios.estado) {
    try {
      await recalcularEstadoPago(c.env.DB, id, u.id);
    } catch (e) {
      console.error("estado_pago:", e);
    }
  }
  // Cambió el estado, la fecha o la duración: la solicitud de comentario se cancela o se reprograma.
  await sincronizarSolicitudComentario(c.env.DB, id).catch((e) =>
    console.error("comentarios:", e),
  );
  return c.json({ status: "ok", cambios: Object.keys(cambios).length });
});
// ── GET :id/stripe-enlace ─────────────────────────────────────────────────
// Manda al registro del dinero dentro de stripe
gestionRoutes.get(
  "/:id/stripe-enlace",
  requireAuth("reservas.ver"),
  async (c) => {
    const id = Number(c.req.param("id"));
    const r = await c.env.DB.prepare(
      "SELECT metodo_pago, referencia_pago_externa FROM reserva WHERE id = ?",
    )
      .bind(id)
      .first<{
        metodo_pago: string | null;
        referencia_pago_externa: string | null;
      }>();
    if (!r?.referencia_pago_externa || r.metodo_pago !== "stripe")
      return c.json({ error: "Esta reserva no tiene un cobro de Stripe" }, 404);
    const url = await enlaceStripe(c.env, r.referencia_pago_externa);
    if (!url)
      return c.json({ error: "No se pudo obtener el enlace de Stripe" }, 502);
    return c.json({ url });
  },
);
// ── GET /:id/reembolso-politica ─────────────────────────────────────────────────
// Permite editar la politica de reembolsos.
gestionRoutes.get(
  "/:id/reembolso-politica",
  requireAuth("reservas.ver"),
  async (c) => {
    const id = Number(c.req.param("id"));
    const r = await c.env.DB.prepare(
      "SELECT fecha_servicio, hora_servicio, monto FROM reserva WHERE id = ?",
    )
      .bind(id)
      .first<{
        fecha_servicio: string;
        hora_servicio: string | null;
        monto: number;
      }>();
    if (!r) return c.json({ error: "Reserva no encontrada" }, 404);
    const din = await dineroGrupo(c.env.DB, id);
    const t = din?.tramos.find((x) => x.id === id);
    const pol = politicaReembolso(r.fecha_servicio, r.hora_servicio);
    return c.json({
      ...pol,
      base: t?.disponible ?? 0,
      excedente: t?.excedente ?? 0, // se devuelve siempre completo
      excedente_grupo: r2(
        (din?.tramos ?? []).reduce((s, x) => s + x.excedente, 0),
      ), // si se cancelan todos los traslados
      sugerido: t ? devolucionAlCancelar(t, pol.aplica ? pol.pct : 0) : 0,
      stripe: stripeDisponible(din?.stripe ?? [], id), // solo lo que pagó este traslado
      stripe_grupo: r2(
        (din?.tramos ?? []).reduce((s, x) => s + stripeDisponible(din!.stripe, x.id), 0),
      ), // si se cancelan todos
    });
  },
);
