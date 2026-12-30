// api/src/routes/pagos.ts
// Libro de pagos de una reserva: ver, registrar cobros (efectivo, terminal, transferencia) y anular. Se monta en /reservas.
import { Hono, type Context } from "hono";
import type { Bindings } from "../types";
import { requireAuth, tienePermiso, type UsuarioSesion } from "../lib/auth";
import { esAdmin } from "../lib/roles";
import { registrarActividad } from "../lib/actividad";
import { cfgNum } from "../lib/config";
import {
  r2,
  mxnPor,
  convertir,
  resumenPagos,
  resumir,
  saldosReserva,
  repartirPago,
  guardarAplicaciones,
  textoReparto,
  recalcularEstadoPago,
  compensar,
  textoCompensacion,
  tipoDeConcepto,
  type Concepto,
  normalizarCobro,
  hayEconomy,
  ERR_EFECTIVO_ECONOMY,
  ETIQ_METODO,
} from "../lib/pagos";
import { requireServiceToken } from "../lib/service-auth";
import {
  buscarSesionPagada,
  crearEnlaceStripe,
  expirarEnlaceStripe,
} from "../lib/stripe-reembolso";
import {
  METODOS_DEVOLUCION,
  devolverEnStripe,
  dineroGrupo,
  errGuardadoStripe,
  reembolsosPorAsignar,
  registrarDiferencia,
  stripeDisponible,
  tomarDeStripe,
  type ParteStripe,
} from "../lib/reembolsos";
import { datosVoucherGrupo } from "../lib/voucher-datos";

type Env = { Bindings: Bindings; Variables: { usuario: UsuarioSesion } };
export const pagosRoutes = new Hono<Env>();

const VENDIDA = ["nueva", "confirmada", "completada"];
const ENLACE_HORAS = 23; // Stripe permite máximo 24 h
const SQL_VENCE = `strftime('%Y-%m-%dT%H:%M:%SZ', p.created_at, '+${ENLACE_HORAS} hours')`;
/** Lo mínimo que Stripe permite cobrar con un enlace. */
const minimoEnlace = (moneda: string) => (moneda === "MXN" ? 10 : 1);
// ?2 = cualquier traslado de la reserva
const EN_LA_RESERVA =
  "reserva_id IN (SELECT id FROM reserva WHERE id = ?2 OR grupo_id = (SELECT grupo_id FROM reserva WHERE id = ?2))";

// Los enlaces sin pagar pasan a "vencido" al cumplirse su vigencia.
async function vencerEnlaces(db: D1Database, ids: number[]) {
  if (!ids.length) return;
  await db
    .prepare(
      `UPDATE pago SET estado = 'vencido'
       WHERE estado = 'pendiente' AND origen = 'enlace_crm'
         AND created_at < datetime('now', '-${ENLACE_HORAS} hours')
         AND reserva_id IN (${ids.map(() => "?").join(",")})`,
    )
    .bind(...ids)
    .run();
}

/** "Diferencia de reserva LTR-XXXXXX · traslado 2 de 3": lo que ve el cliente al pagar y el equipo en la ventana. */
const textoDiferencia = (grupo: string, ids: number[], id: number, inicio = "Diferencia") =>
  `${inicio} de reserva ${grupo}` +
  (ids.length > 1 ? ` · traslado ${ids.indexOf(id) + 1} de ${ids.length}` : "");

async function codigoGrupo(db: D1Database, id: number): Promise<string> {
  const g = await db
    .prepare(
      "SELECT COALESCE(g.codigo, r.codigo) AS codigo FROM reserva r LEFT JOIN reserva_grupo g ON g.id = r.grupo_id WHERE r.id = ?",
    )
    .bind(id)
    .first<{ codigo: string }>();
  return g?.codigo ?? "";
}

/** Tras un cobro: lo que sobra en un traslado cubre lo que falte en otro. Va antes de recalcular el estado de pago. */
async function compensarYRegistrar(
  c: Context<Env>,
  id: number,
  usuarioId: number | null,
  primero?: number,
) {
  const movimientos = await compensar(c.env.DB, id, usuarioId, primero);
  for (const m of movimientos)
    registrarActividad(c, usuarioId, "pago.compensar", {
      entidad: "reserva",
      entidadId: m.a.id,
      detalle: {
        codigo: m.a.codigo,
        compensacion: textoCompensacion(m), // el panel la titula «Compensación entre traslados»
      },
    });
  return movimientos;
}

/** Lo que el diálogo "Devolver diferencia" necesita, o null si ese traslado no tiene nada que devolver. */
async function datosDevolucion(db: D1Database, id: number, grupo: string) {
  const din = await dineroGrupo(db, id);
  const saldos = din && (await saldosReserva(db, id));
  const t = saldos?.tramos.find((x) => x.id === id);
  if (!din || !saldos || !t || t.es_venta !== 1 || !VENDIDA.includes(t.estado)) return null;
  const maximo = r2(Math.min(t.a_favor, t.cobrado));
  if (maximo <= 0) return null;
  const otros = saldos.tramos.filter((x) => x.id !== id && x.es_venta === 1 && x.estado !== "cancelada");
  const minimo = minimoEnlace(t.moneda);
  const stripe = r2(Math.min(maximo, stripeDisponible(din.stripe, id)));
  const ids = saldos.tramos.map((x) => x.id);
  return {
    din,
    t,
    vista: {
      moneda: t.moneda,
      maximo,
      stripe: stripe < minimo ? 0 : stripe, // lo máximo por Stripe; por debajo de su mínimo, solo manual
      stripe_minimo: minimo,
      bajo_minimo: stripe > 0 && stripe < minimo,
      concepto: textoDiferencia(grupo, ids, id, "Reembolso por diferencia"),
      por_cobrar_otros: r2(otros.reduce((s, x) => s + x.por_cobrar, 0)),
      compensable: resumir(saldos).compensable,
    },
  };
}

// GET /reservas/:id/pagos
pagosRoutes.get("/:id/pagos", requireAuth("reservas.ver"), async (c) => {
  const id = parseInt(c.req.param("id"));
  if (!Number.isFinite(id)) return c.json({ error: "id inválido" }, 400);
  const r = await c.env.DB.prepare(
    "SELECT es_venta, estado, metodo_pago FROM reserva WHERE id = ?",
  )
    .bind(id)
    .first<{ es_venta: number; estado: string; metodo_pago: string | null }>();
  const saldos = r ? await saldosReserva(c.env.DB, id) : null;
  if (!r || !saldos) return c.json({ error: "No encontrada" }, 404);

  const resumen = resumir(saldos);
  const marcas = resumen.ids.map(() => "?").join(",");
  await vencerEnlaces(c.env.DB, resumen.ids);
  const cliente = await c.env.DB.prepare(
    `SELECT cl.nombre, cl.email, cl.telefono, r.idioma
     FROM reserva r JOIN cliente cl ON cl.id = r.cliente_id WHERE r.id = ?`,
  )
    .bind(id)
    .first();
  const { results } = await c.env.DB.prepare(
    `SELECT p.id, p.reserva_id, x.codigo, p.tipo, p.concepto, p.metodo, p.proveedor, p.origen, p.estado, p.monto, p.moneda,
            p.monto_recibido, p.moneda_recibida, p.referencia, p.nota,
            CASE WHEN p.estado = 'pendiente' THEN p.enlace END AS enlace,
            CASE WHEN p.estado = 'pendiente' AND p.origen = 'enlace_crm' THEN ${SQL_VENCE} END AS vence, p.created_at, u.nombre AS registrado_por,
            (SELECT group_concat(y.codigo || ': ' || a.monto, ' · ')
             FROM pago_aplicacion a JOIN reserva y ON y.id = a.reserva_id WHERE a.pago_id = p.id) AS reparto
     FROM pago p JOIN reserva x ON x.id = p.reserva_id LEFT JOIN usuario u ON u.id = p.registrado_por
     WHERE p.reserva_id IN (${marcas}) ORDER BY p.id DESC`,
  )
    .bind(...resumen.ids)
    .all();

  const grupo = await codigoGrupo(c.env.DB, id);
  for (const p of results)
    if (p.concepto === "diferencia" && p.origen === "enlace_crm")
      p.concepto_enlace = textoDiferencia(grupo, resumen.ids, Number(p.reserva_id));

  const umbral = cfgNum("pagos.anticipo_umbral_usd");
  const pct = cfgNum("pagos.anticipo_sugerido_pct");
  const recomienda =
    umbral > 0 &&
    r.es_venta === 1 &&
    ["nueva", "confirmada"].includes(r.estado) &&
    resumen.pagado <= 0 &&
    convertir(resumen.total, resumen.moneda, "USD") >= umbral;

  const sinEfectivo = await hayEconomy(c.env.DB, resumen.ids);
  return c.json({
    resumen,
    traslados: saldos.tramos, // el saldo de cada uno, para elegir a cuál se aplica un cobro
    pagos: results,
    reembolsos_stripe: await reembolsosPorAsignar(c.env.DB, id),
    // Solo para administradores: cuánto se puede devolver de este traslado y por qué vía
    devolucion: esAdmin(c.get("usuario")) ? ((await datosDevolucion(c.env.DB, id, grupo))?.vista ?? null) : null,
    sin_efectivo: sinEfectivo, // tarifa Economy: no se cobra en efectivo
    llego_en_efectivo: sinEfectivo && r.metodo_pago === "efectivo", // por ejemplo, desde una página vieja en caché
    puede_registrar: tienePermiso(c.get("usuario"), "pagos.registrar"),
    tipos_cambio: mxnPor(), // MXN por cada unidad de moneda
    recomienda_anticipo: recomienda,
    anticipo: { umbral_usd: umbral, sugerido: r2((resumen.total * pct) / 100) },
    cliente,
  });
});

// POST /reservas/:id/pagos
// { metodo, monto_recibido, moneda_recibida?, monto?, concepto?, traslado_id?, proveedor?, referencia?, nota? }
// Sin traslado_id se reparte entre los traslados vigentes, en proporción a lo que debe cada uno.
pagosRoutes.post("/:id/pagos", requireAuth("pagos.registrar"), async (c) => {
  const id = parseInt(c.req.param("id"));
  const b = await c.req.json<Record<string, unknown>>().catch(() => null);
  if (!Number.isFinite(id) || !b)
    return c.json({ error: "datos inválidos" }, 400);
  const r = await c.env.DB.prepare(
    "SELECT id, codigo, es_venta, estado, moneda FROM reserva WHERE id = ?",
  )
    .bind(id)
    .first<{
      id: number;
      codigo: string;
      es_venta: number;
      estado: string;
      moneda: string;
    }>();
  if (!r) return c.json({ error: "No encontrada" }, 404);
  if (r.es_venta !== 1 || !VENDIDA.includes(r.estado))
    return c.json(
      {
        error:
          "Solo se registran cobros en reservas vendidas (Nueva, Confirmada o Completada)",
      },
      400,
    );
  const saldos = await saldosReserva(c.env.DB, id);
  if (!saldos) return c.json({ error: "No encontrada" }, 404);
  const resumen = resumir(saldos);
  // Una diferencia es siempre de un traslado: si no se indica cuál, el que está abierto.
  const elegido = b.traslado_id || (b.concepto === "diferencia" ? id : null);
  const destino = elegido
    ? saldos.tramos.find((t) => t.id === Number(elegido))
    : null;
  if (elegido && (!destino || destino.estado === "cancelada"))
    return c.json(
      { error: "traslado_id: elige un traslado vigente de esta reserva" },
      400,
    );
  const debe = destino ? destino.por_cobrar : resumen.por_cobrar;
  if (debe <= 0.005)
    return c.json(
      {
        error: destino
          ? `El traslado ${destino.codigo} no tiene saldo pendiente`
          : "Esta reserva no tiene saldo pendiente",
      },
      400,
    );

  const n = normalizarCobro(b, {
    moneda: r.moneda,
    saldo: debe,
    pagado: destino ? destino.cobrado : resumen.pagado,
  });
  if (!n.ok) return c.json({ error: n.error }, 400);
  const v = n.v;
  if (v.metodo === "efectivo" && (await hayEconomy(c.env.DB, resumen.ids)))
    return c.json({ error: ERR_EFECTIVO_ECONOMY }, 400);
  const u = c.get("usuario");
  const texto =
    `${v.monto} ${r.moneda}` +
    (v.moneda_recibida !== r.moneda
      ? ` (recibido ${v.monto_recibido} ${v.moneda_recibida})`
      : "");
  const anclaId = destino?.id ?? id;
  const reparto = repartirPago(saldos.tramos, v.monto, {
    ancla: r.codigo,
    destino: destino?.codigo,
  });
  const repartoTxt = textoReparto(reparto);

  let pagoId: number;
  try {
    const res = await c.env.DB.batch([
      c.env.DB.prepare(
        `INSERT INTO pago (reserva_id, tipo, concepto, metodo, proveedor, origen, estado, monto, moneda,
                           monto_recibido, moneda_recibida, referencia, nota, registrado_por)
         VALUES (?, ?, ?, ?, ?, 'manual', 'confirmado', ?, ?, ?, ?, ?, ?, ?)`,
      ).bind(
        anclaId,
        v.tipo,
        v.concepto,
        v.metodo,
        v.proveedor,
        v.monto,
        r.moneda,
        v.monto_recibido,
        v.moneda_recibida,
        v.referencia,
        v.nota,
        u.id,
      ),
      guardarAplicaciones(c.env.DB, null, reparto),
      c.env.DB.prepare(
        "INSERT INTO reserva_evento (reserva_id, usuario_id, tipo, detalle) VALUES (?, ?, 'editada', ?)",
      ).bind(
        anclaId,
        u.id,
        JSON.stringify({
          [`Cobro · ${ETIQ_METODO[v.metodo]}`]: { antes: "—", despues: texto },
          ...(repartoTxt
            ? { "Reparto del cobro": { antes: "—", despues: repartoTxt } }
            : {}),
        }),
      ),
    ]);
    pagoId = res[0].meta.last_row_id as number;
  } catch (e) {
    if (String(e).includes("UNIQUE"))
      return c.json(
        { error: "Ya hay un cobro con ese folio en esta reserva" },
        409,
      );
    throw e;
  }

  await compensarYRegistrar(c, id, u.id, destino?.id);
  const cambiadas = await recalcularEstadoPago(c.env.DB, id, u.id);
  registrarActividad(c, u.id, "pago.registrar", {
    entidad: "reserva",
    entidadId: anclaId,
    detalle: {
      codigo: destino?.codigo ?? r.codigo,
      metodo: v.metodo,
      concepto: v.concepto,
      monto: v.monto,
      moneda: r.moneda,
    },
  });
  const nuevo = await resumenPagos(c.env.DB, id);
  return c.json(
    {
      status: "ok",
      id: pagoId,
      saldo: nuevo?.por_cobrar ?? null,
      reparto,
      pagada: cambiadas.some((x) => x.despues === "pagado"),
    },
    201,
  );
});

// POST /reservas/:id/pagos/:pid/anular  { motivo }  (solo administrador; solo cobros manuales)
pagosRoutes.post(
  "/:id/pagos/:pid/anular",
  requireAuth("pagos.registrar"),
  async (c) => {
    const u = c.get("usuario");
    if (!esAdmin(u))
      return c.json(
        { error: "Solo un administrador puede anular un cobro" },
        403,
      );
    const id = parseInt(c.req.param("id"));
    const pid = parseInt(c.req.param("pid"));
    const b = await c.req.json<{ motivo?: string }>().catch(() => null);
    const motivo = String(b?.motivo ?? "").trim();
    if (!Number.isFinite(id) || !Number.isFinite(pid))
      return c.json({ error: "datos inválidos" }, 400);
    if (motivo.length < 2 || motivo.length > 200)
      return c.json({ error: "motivo: entre 2 y 200 caracteres" }, 400);

    const p = await c.env.DB.prepare(
      // El pago puede estar registrado en otro traslado de la misma reserva.
      `SELECT id, reserva_id, metodo, origen, estado, monto, moneda FROM pago WHERE id = ?1 AND ${EN_LA_RESERVA}`,
    )
      .bind(pid, id)
      .first<{
        id: number;
        reserva_id: number;
        metodo: string;
        origen: string;
        estado: string;
        monto: number;
        moneda: string;
      }>();
    if (!p) return c.json({ error: "No encontrado" }, 404);
    if (p.estado !== "confirmado")
      return c.json({ error: "Ese cobro ya no está confirmado" }, 400);
    if (p.origen !== "manual")
      return c.json(
        {
          error:
            "Los cobros de Stripe no se anulan: se devuelven con un reembolso",
        },
        400,
      );

    await c.env.DB.batch([
      c.env.DB.prepare(
        `UPDATE pago SET estado = 'anulado',
              nota = CASE WHEN nota IS NULL THEN '' ELSE nota || ' · ' END || 'Anulado: ' || ?
       WHERE id = ?`,
      ).bind(motivo, pid),
      c.env.DB.prepare(
        "INSERT INTO reserva_evento (reserva_id, usuario_id, tipo, detalle) VALUES (?, ?, 'editada', ?)",
      ).bind(
        p.reserva_id,
        u.id,
        JSON.stringify({
          [`Cobro · ${ETIQ_METODO[p.metodo] ?? p.metodo}`]: {
            antes: `${p.monto} ${p.moneda}`,
            despues: "Anulado",
          },
          motivo: { antes: null, despues: motivo },
        }),
      ),
    ]);
    await recalcularEstadoPago(c.env.DB, id, u.id);
    registrarActividad(c, u.id, "pago.anular", {
      entidad: "reserva",
      entidadId: p.reserva_id,
      detalle: { pago: pid, metodo: p.metodo, monto: p.monto, motivo },
    });
    return c.json({ status: "ok" });
  },
);

type ReservaEnlace = {
  id: number;
  codigo: string;
  es_venta: number;
  estado: string;
  moneda: string;
  idioma: string | null;
  email: string | null;
};
const leerParaEnlace = (db: D1Database, id: number) =>
  db
    .prepare(
      `SELECT r.id, r.codigo, r.es_venta, r.estado, r.moneda, r.idioma, cl.email
       FROM reserva r JOIN cliente cl ON cl.id = r.cliente_id WHERE r.id = ?`,
    )
    .bind(id)
    .first<ReservaEnlace>();

const ERR_ENLACE_NO_VENDIDA =
  "Solo se generan enlaces en reservas vendidas (Nueva, Confirmada o Completada)";
const ERR_ENLACE_PENDIENTE =
  "Ya hay un enlace pendiente en esta reserva. Cancélalo antes de generar otro.";

/** Crea el enlace en Stripe y lo deja pendiente en el libro. null = ya había otro que lo impide. */
async function generarEnlace(
  c: Context<Env>,
  r: ReservaEnlace,
  o: { ids: number[]; monto: number; concepto: Concepto; nota: string | null; texto?: string },
): Promise<{ ok: true; id: number; url: string } | { ok: false; error: string } | null> {
  const db = c.env.DB;
  const u = c.get("usuario");
  // La comprobación va dentro del INSERT: un doble clic no crea dos enlaces. Los de diferencia de traslados
  // distintos pueden convivir; uno general no convive con ninguno.
  const choca =
    o.concepto === "diferencia" ? "AND (x.concepto IS NOT 'diferencia' OR x.reserva_id = ?1)" : "";
  const ins = await db
    .prepare(
      // Pendiente: el reparto entre traslados se guarda al cobrarse (confirmarEnlace).
      `INSERT INTO pago (reserva_id, tipo, concepto, metodo, proveedor, origen, estado, monto, moneda, nota, registrado_por)
       SELECT ?1, ?2, ?3, 'stripe', 'stripe', 'enlace_crm', 'pendiente', ?4, ?5, ?6, ?7
       WHERE NOT EXISTS (SELECT 1 FROM pago x WHERE x.estado = 'pendiente' AND x.origen = 'enlace_crm'
         AND x.reserva_id IN (SELECT value FROM json_each(?8)) ${choca})`,
    )
    .bind(r.id, tipoDeConcepto(o.concepto), o.concepto, o.monto, r.moneda, o.nota, u.id, JSON.stringify(o.ids))
    .run();
  if (!ins.meta.changes) return null;
  const pagoId = ins.meta.last_row_id as number;

  const e = await crearEnlaceStripe(c.env, {
    pagoId,
    codigo: r.codigo,
    monto: o.monto,
    moneda: r.moneda,
    email: r.email,
    idioma: r.idioma,
    horas: ENLACE_HORAS,
    concepto: o.texto,
  });
  if (!e.ok) {
    await db.prepare("DELETE FROM pago WHERE id = ?").bind(pagoId).run();
    return { ok: false, error: e.error };
  }
  await db.batch([
    db.prepare("UPDATE pago SET referencia = ?, enlace = ? WHERE id = ?").bind(e.sesion, e.url, pagoId),
    db
      .prepare(
        "INSERT INTO reserva_evento (reserva_id, usuario_id, tipo, detalle) VALUES (?, ?, 'editada', ?)",
      )
      .bind(
        r.id,
        u.id,
        JSON.stringify({
          [o.texto ? "Enlace de pago por diferencia" : "Enlace de pago"]: {
            antes: "—",
            despues: `${o.monto} ${r.moneda} (pendiente)`,
          },
        }),
      ),
  ]);
  registrarActividad(c, u.id, "pago.enlace", {
    entidad: "reserva",
    entidadId: r.id,
    detalle: { codigo: r.codigo, monto: o.monto, moneda: r.moneda, ...(o.texto ? { concepto: o.texto } : {}) },
  });
  return { ok: true, id: pagoId, url: e.url };
}

/** Lo que muestra la ventana "Enlace de pago". */
async function datosEnlace(db: D1Database, pagoId: number, texto?: string) {
  const p = await db
    .prepare(
      `SELECT p.id, p.enlace AS url, p.monto, p.moneda, ${SQL_VENCE} AS vence, r.codigo
       FROM pago p JOIN reserva r ON r.id = p.reserva_id WHERE p.id = ?`,
    )
    .bind(pagoId)
    .first<{ id: number; url: string | null; monto: number; moneda: string; vence: string; codigo: string }>();
  return p && { ...p, concepto: texto ?? `Pago de la reserva ${p.codigo}` };
}

// POST /reservas/:id/pagos/enlace-diferencia  { monto? }
// Cobra lo que falta de UN traslado. Si ya hay un enlace de diferencia pendiente para él, devuelve ese.
pagosRoutes.post(
  "/:id/pagos/enlace-diferencia",
  requireAuth("pagos.registrar"),
  async (c) => {
    const id = parseInt(c.req.param("id"));
    if (!Number.isFinite(id)) return c.json({ error: "id inválido" }, 400);
    const b = await c.req.json<{ monto?: unknown }>().catch(() => null);
    const r = await leerParaEnlace(c.env.DB, id);
    const saldos = r && (await saldosReserva(c.env.DB, id));
    if (!r || !saldos) return c.json({ error: "No encontrada" }, 404);
    if (r.es_venta !== 1 || !VENDIDA.includes(r.estado))
      return c.json({ error: ERR_ENLACE_NO_VENDIDA }, 400);

    const t = saldos.tramos.find((x) => x.id === id)!;
    if (t.por_cobrar <= 0.005)
      return c.json({ error: `El traslado ${r.codigo} no tiene saldo por cobrar` }, 400);
    if (t.sugerido <= 0.005)
      return c.json(
        {
          error:
            "No hay nada que cobrar: lo que falta en este traslado ya está cubierto con el saldo a favor de otro. Un administrador puede usar «Compensar entre traslados».",
        },
        400,
      );
    const pedido = b?.monto === undefined || b.monto === null || b.monto === "" ? null : r2(Number(b.monto));
    if (pedido !== null && pedido !== t.sugerido) {
      if (!esAdmin(c.get("usuario")))
        return c.json(
          { error: `Solo un administrador puede cambiar el monto: debe ser ${t.sugerido} ${r.moneda}` },
          403,
        );
      if (!(pedido > 0) || pedido > t.sugerido)
        return c.json(
          { error: `monto: mayor a 0 y no más de lo que falta por cobrar (${t.sugerido} ${r.moneda})` },
          400,
        );
    }
    const monto = pedido ?? t.sugerido;

    const ids = saldos.tramos.map((x) => x.id);
    await vencerEnlaces(c.env.DB, ids);
    const texto = textoDiferencia(await codigoGrupo(c.env.DB, id), ids, id);
    const pendiente = () =>
      c.env.DB.prepare(
        `SELECT id, enlace, monto FROM pago WHERE reserva_id = ? AND estado = 'pendiente'
         AND origen = 'enlace_crm' AND concepto = 'diferencia'`,
      )
        .bind(id)
        .first<{ id: number; enlace: string | null; monto: number }>();
    const devolver = async (p: { id: number; enlace: string | null; monto: number }) =>
      p.enlace
        ? c.json({
            status: "ok",
            existente: true,
            ...(await datosEnlace(c.env.DB, p.id, texto)),
            aviso:
              Number(p.monto) !== monto
                ? `Este enlace ya existía y es por ${p.monto} ${r.moneda}; ahora corresponde cobrar ${monto} ${r.moneda}. Para cambiar el monto, cancélalo y genera otro.`
                : null,
          })
        : c.json({ error: "El enlace se está generando. Espera unos segundos y vuelve a intentarlo." }, 409);

    const previo = await pendiente();
    if (previo) return devolver(previo);
    if (monto < minimoEnlace(r.moneda))
      return c.json(
        {
          error: `Stripe no permite cobrar menos de ${minimoEnlace(r.moneda)} ${r.moneda} con un enlace. Registra la diferencia como cobro manual.`,
        },
        400,
      );
    const e = await generarEnlace(c, r, { ids, monto, concepto: "diferencia", nota: null, texto });
    if (!e) {
      const otro = await pendiente(); // lo creó otra petición al mismo tiempo
      return otro ? devolver(otro) : c.json({ error: ERR_ENLACE_PENDIENTE }, 409);
    }
    if (!e.ok) return c.json({ error: e.error }, 502);
    return c.json(
      { status: "ok", existente: false, ...(await datosEnlace(c.env.DB, e.id, texto)), aviso: null },
      201,
    );
  },
);

// POST /reservas/:id/pagos/devolver-diferencia  { monto?, stripe?, manual?, metodo?, nota?, a_favor? }  (solo administrador)
// `a_favor`: el que se veía en pantalla. Si ya cambió, se rechaza: evita repetir una devolución parcial con doble clic.
// Devuelve lo que sobra en un traslado vivo, sin retención. Sin importes propone Stripe hasta donde se pueda y el
// resto manual. La parte manual solo se registra: el dinero se entrega a mano.
pagosRoutes.post("/:id/pagos/devolver-diferencia", requireAuth("reservas.ver"), async (c) => {
  const u = c.get("usuario");
  if (!esAdmin(u))
    return c.json({ error: "Solo un administrador puede devolver una diferencia" }, 403);
  const db = c.env.DB;
  const id = parseInt(c.req.param("id"));
  const b = await c.req.json<Record<string, unknown>>().catch(() => null);
  if (!Number.isFinite(id) || !b) return c.json({ error: "datos inválidos" }, 400);
  const d = await datosDevolucion(db, id, await codigoGrupo(db, id));
  if (!d)
    return c.json({ error: "Este traslado no tiene saldo a favor del cliente que devolver" }, 400);
  if ((await reembolsosPorAsignar(db, id)).length)
    return c.json(
      { error: "Hay un reembolso de Stripe por asignar en esta reserva. Asígnalo antes: puede ser esta misma devolución." },
      409,
    );
  const { din, t, vista } = d;
  if (b.a_favor !== undefined && r2(Number(b.a_favor)) !== vista.maximo)
    return c.json(
      { error: `El saldo a favor cambió: ahora es de ${vista.maximo} ${t.moneda}. Actualiza la página y revisa el monto.` },
      409,
    );

  const importe = (v: unknown, defecto: number) =>
    v === undefined || v === null || v === "" ? defecto : r2(Number(v));
  const tope = importe(b.monto, vista.maximo);
  if (!(tope > 0) || tope > vista.maximo)
    return c.json({ error: `monto: mayor a 0 y hasta ${vista.maximo} ${t.moneda}, lo que hay a favor` }, 400);
  const propuesto = Math.min(vista.stripe, tope);
  const porStripe = importe(b.stripe, propuesto < vista.stripe_minimo ? 0 : propuesto);
  const manual = importe(b.manual, r2(tope - porStripe));
  const total = r2(porStripe + manual);
  if (!(porStripe >= 0) || !(manual >= 0) || !(total > 0) || total > tope)
    return c.json({ error: `La parte de Stripe y la manual deben sumar más de 0 y como máximo ${tope} ${t.moneda}` }, 400);
  if (porStripe > 0 && porStripe < vista.stripe_minimo)
    return c.json(
      { error: `Por Stripe se devuelven como mínimo ${vista.stripe_minimo} ${t.moneda}. Regístralo como devolución manual.` },
      400,
    );
  if (porStripe > vista.stripe)
    return c.json(
      { error: `Por Stripe solo se pueden devolver ${vista.stripe} ${t.moneda} de este traslado: el resto, a mano` },
      400,
    );
  const metodo = String(b.metodo ?? "");
  if (manual > 0 && !METODOS_DEVOLUCION.includes(metodo))
    return c.json({ error: "metodo: indica cómo se devuelve la parte manual (efectivo, transferencia o terminal)" }, 400);
  const nota = String(b.nota ?? "").trim().slice(0, 200) || null;

  // Primero Stripe: si falla, no se guarda nada. Si salió una parte, esa parte se registra siempre.
  const partes: ParteStripe[] =
    porStripe > 0 ? (tomarDeStripe(din.stripe, id, porStripe, true) ?? []) : [];
  const { hechas, fallo } = await devolverEnStripe(c.env, partes, {
    codigo: din.grupo_codigo,
    concepto: vista.concepto,
  });
  const pagos = partes.map((p, i) => ({
    referencia: p.referencia,
    monto: p.monto,
    estado: i < hechas.length ? "devuelto" : i === hechas.length ? "fallo" : "no_intentado",
    refund_id: p.refund_id,
  }));
  if (fallo && !hechas.length) return c.json({ error: fallo, pagos }, 502);

  const devueltoStripe = r2(hechas.reduce((s, p) => s + p.monto, 0));
  const aMano = fallo || manual <= 0 ? null : { monto: manual, metodo, nota };
  const devuelto = r2(devueltoStripe + (aMano?.monto ?? 0));
  const ids = hechas.map((p) => p.refund_id).join(", ");
  const vias = [
    ...(devueltoStripe > 0 ? [`Stripe ${devueltoStripe} ${t.moneda} (${ids})`] : []),
    ...(aMano ? [`${ETIQ_METODO[metodo]} ${aMano.monto} ${t.moneda} (a mano)`] : []),
  ].join(" · ");
  try {
    await db.batch(
      registrarDiferencia(db, {
        reservaId: id,
        moneda: t.moneda,
        concepto: vista.concepto,
        antes: t.reembolsado,
        partes: hechas,
        manual: aMano,
        usuarioId: u.id,
        detalle: {
          [vista.concepto]: { antes: `A favor ${t.a_favor} ${t.moneda}`, despues: `Devuelto ${devuelto} ${t.moneda}: ${vias}` },
          ...(aMano?.nota ? { nota: { antes: null, despues: aMano.nota } } : {}),
        },
      }),
    );
  } catch (e) {
    if (/NOT NULL constraint failed: reembolso\.monto/.test(String(e)))
      return c.json({ error: "Esa devolución ya se había registrado. Actualiza la página." }, 409);
    if (hechas.length) return c.json({ error: errGuardadoStripe(ids), pagos }, 500);
    throw e;
  }
  await recalcularEstadoPago(db, id, u.id);
  registrarActividad(c, u.id, "reserva.devolver_diferencia", {
    entidad: "reserva",
    entidadId: id,
    detalle: { codigo: t.codigo, concepto: vista.concepto, monto: devuelto, moneda: t.moneda, vias, ...(nota ? { nota } : {}) },
  });
  const pendiente = r2(total - devuelto);
  if (fallo)
    return c.json(
      {
        error: `Se devolvieron ${devuelto} ${t.moneda} por Stripe y quedaron registrados. NO se devolvieron ${pendiente} ${t.moneda}: siguen a favor del cliente y puedes reintentarlo. ${fallo.replace(" No se hizo ningún cambio.", "")}`,
        parcial: true,
        devuelto,
        pendiente,
        pagos,
      },
      502,
    );
  return c.json({ status: "ok", devuelto, stripe: devueltoStripe, manual: aMano?.monto ?? 0, pagos });
});

// POST /reservas/:id/pagos/compensar  (solo administrador)
pagosRoutes.post("/:id/pagos/compensar", requireAuth("pagos.registrar"), async (c) => {
  const u = c.get("usuario");
  if (!esAdmin(u))
    return c.json({ error: "Solo un administrador puede compensar entre traslados" }, 403);
  const id = parseInt(c.req.param("id"));
  if (!Number.isFinite(id)) return c.json({ error: "id inválido" }, 400);
  const resumen = await resumenPagos(c.env.DB, id);
  if (!resumen) return c.json({ error: "No encontrada" }, 404);
  if (resumen.compensable <= 0)
    return c.json(
      {
        error:
          resumen.sugerido > 0
            ? `Todavía falta cobrar ${resumen.sugerido} ${resumen.moneda}: al cobrarlo, el saldo a favor se compensa solo`
            : "No hay saldo a favor que compensar entre los traslados vigentes",
      },
      400,
    );
  const movimientos = await compensarYRegistrar(c, id, u.id);
  await recalcularEstadoPago(c.env.DB, id, u.id);
  return c.json({ status: "ok", movimientos: movimientos.map(textoCompensacion) });
});

// POST /reservas/:id/pagos/enlace  { monto, tipo?, nota? }
pagosRoutes.post(
  "/:id/pagos/enlace",
  requireAuth("pagos.registrar"),
  async (c) => {
    const id = parseInt(c.req.param("id"));
    const b = await c.req.json<Record<string, unknown>>().catch(() => null);
    if (!Number.isFinite(id) || !b)
      return c.json({ error: "datos inválidos" }, 400);
    const r = await leerParaEnlace(c.env.DB, id);
    if (!r) return c.json({ error: "No encontrada" }, 404);
    if (r.es_venta !== 1 || !VENDIDA.includes(r.estado))
      return c.json({ error: ERR_ENLACE_NO_VENDIDA }, 400);
    const resumen = await resumenPagos(c.env.DB, id);
    if (!resumen) return c.json({ error: "No encontrada" }, 404);
    if (resumen.por_cobrar <= 0.005)
      return c.json({ error: "Esta reserva no tiene saldo pendiente" }, 400);

    if (resumen.sugerido <= 0.005)
      return c.json(
        { error: "No hay nada que cobrar: lo que falta ya está cubierto con el saldo a favor de otro traslado" },
        400,
      );

    await vencerEnlaces(c.env.DB, resumen.ids);
    const monto = r2(Number(b.monto));
    if (!(monto >= minimoEnlace(r.moneda)))
      return c.json({ error: `monto: mínimo ${minimoEnlace(r.moneda)} ${r.moneda}` }, 400);
    if (monto > resumen.sugerido + 0.005)
      return c.json(
        {
          error: `El enlace (${monto} ${r.moneda}) excede el saldo pendiente (${resumen.sugerido} ${r.moneda})`,
        },
        400,
      );

    const pedido = b.tipo === "extra" ? "otro" : String(b.tipo ?? "");
    const concepto = (
      ["total", "anticipo", "saldo", "otro"].includes(pedido)
        ? pedido
        : resumen.pagado > 0
          ? "saldo"
          : monto >= resumen.sugerido - 0.01
            ? "total"
            : "anticipo"
    ) as Concepto;
    const nota =
      String(b.nota ?? "")
        .trim()
        .slice(0, 200) || null;
    const e = await generarEnlace(c, r, { ids: resumen.ids, monto, concepto, nota });
    if (!e) return c.json({ error: ERR_ENLACE_PENDIENTE }, 409);
    if (!e.ok) return c.json({ error: e.error }, 502);
    return c.json({ status: "ok", ...(await datosEnlace(c.env.DB, e.id)) }, 201);
  },
);

// POST /reservas/:id/pagos/:pid/cancelar-enlace
pagosRoutes.post(
  "/:id/pagos/:pid/cancelar-enlace",
  requireAuth("pagos.registrar"),
  async (c) => {
    const id = parseInt(c.req.param("id"));
    const pid = parseInt(c.req.param("pid"));
    if (!Number.isFinite(id) || !Number.isFinite(pid))
      return c.json({ error: "datos inválidos" }, 400);
    const p = await c.env.DB.prepare(
      `SELECT id, reserva_id, estado, origen, referencia, monto, moneda FROM pago WHERE id = ?1 AND ${EN_LA_RESERVA}`,
    )
      .bind(pid, id)
      .first<{
        id: number;
        reserva_id: number;
        estado: string;
        origen: string;
        referencia: string | null;
        monto: number;
        moneda: string;
      }>();
    if (!p) return c.json({ error: "No encontrado" }, 404);
    if (p.origen !== "enlace_crm" || p.estado !== "pendiente")
      return c.json({ error: "Ese enlace ya no está pendiente" }, 400);
    if (p.referencia) {
      const x = await expirarEnlaceStripe(c.env, p.referencia);
      if (!x.ok) return c.json({ error: x.error }, 409);
    }
    const u = c.get("usuario");
    await c.env.DB.batch([
      c.env.DB.prepare(
        "UPDATE pago SET estado = 'anulado', nota = CASE WHEN nota IS NULL THEN '' ELSE nota || ' · ' END || 'Enlace cancelado' WHERE id = ?",
      ).bind(pid),
      c.env.DB.prepare(
        "INSERT INTO reserva_evento (reserva_id, usuario_id, tipo, detalle) VALUES (?, ?, 'editada', ?)",
      ).bind(
        p.reserva_id,
        u.id,
        JSON.stringify({
          "Enlace de pago": {
            antes: `${p.monto} ${p.moneda} (pendiente)`,
            despues: "Cancelado",
          },
        }),
      ),
    ]);
    registrarActividad(c, u.id, "pago.enlace_cancelar", {
      entidad: "reserva",
      entidadId: p.reserva_id,
      detalle: { pago: pid },
    });
    return c.json({ status: "ok" });
  },
);

// POST /reservas/:id/pagos/:pid/verificar — pregunta a Stripe si el enlace ya se pagó (por si no llegó el aviso)
pagosRoutes.post("/:id/pagos/:pid/verificar", requireAuth("pagos.registrar"), async (c) => {
  const id = parseInt(c.req.param("id"));
  const pid = parseInt(c.req.param("pid"));
  if (!Number.isFinite(id) || !Number.isFinite(pid)) return c.json({ error: "datos inválidos" }, 400);
  const p = await c.env.DB.prepare(
    `SELECT id, reserva_id, estado, referencia, julianday('now') - julianday(created_at) AS dias FROM pago
     WHERE id = ?1 AND origen = 'enlace_crm' AND ${EN_LA_RESERVA}`,
  )
    .bind(pid, id)
    .first<{ id: number; reserva_id: number; estado: string; referencia: string | null; dias: number }>();
  if (!p) return c.json({ error: "No encontrado" }, 404);
  if (p.estado === "confirmado") return c.json({ resultado: "ya_confirmado" });
  if (!p.referencia) return c.json({ error: "Este enlace no llegó a crearse en Stripe" }, 400);
  const dias = Math.ceil(p.dias) + 1;
  if (dias > 90)
    return c.json({ error: "El enlace tiene más de 90 días: revísalo directamente en Stripe" }, 400);

  const x = await buscarSesionPagada(c.env, p.referencia, dias);
  if (!x.ok) return c.json({ error: x.error }, 502);
  if (!x.pagada) return c.json({ resultado: "sin_pago" });
  const r = await confirmarEnlace(c, pid, {
    sesion: x.pagada.sesion,
    payment_intent: x.pagada.pi,
    monto: x.pagada.monto,
    moneda: x.pagada.moneda,
  });
  if (!r.ok) return c.json({ error: r.error }, r.estado);
  if (r.ya) return c.json({ resultado: "ya_confirmado" });
  registrarActividad(c, c.get("usuario").id, "pago.verificar", {
    entidad: "reserva",
    entidadId: p.reserva_id,
    detalle: { pago: pid, monto: x.pagada.monto, moneda: x.pagada.moneda },
  });
  return c.json({ resultado: "confirmado", saldo: r.saldo });
});
// ── Rutas generales de pagos (se montan en /pagos) ──
export const pagosGeneralRoutes = new Hono<Env>();

// GET /pagos/config → umbral y tipos de cambio para los formularios
pagosGeneralRoutes.get("/config", requireAuth(), (c) =>
  c.json({
    umbral_usd: cfgNum("pagos.anticipo_umbral_usd"),
    sugerido_pct: cfgNum("pagos.anticipo_sugerido_pct"),
    tipos_cambio: mxnPor(),
  }),
);
// GET /pagos/conciliacion?dias=30[&fresco=1] → cruza las sesiones pagadas de Stripe contra el libro de pagos
const cacheConc = new Map<number, { t: number; datos: any }>();
const TOL_CONC = 0.01;

pagosGeneralRoutes.get("/conciliacion", requireAuth("pagos.ver"), async (c) => {
  const base = (c.env.PAYMENTS_WORKER_URL || "").replace(/\/+$/, "");
  if (!base || !c.env.CRM_API_TOKEN)
    return c.json({ error: "Stripe no está configurado en el CRM" }, 503);
  const dias = Math.min(Math.max(parseInt(c.req.query("dias") ?? "30") || 30, 1), 90);
  const previo = cacheConc.get(dias);
  c.header("Cache-Control", "no-store");
  if (c.req.query("fresco") !== "1" && previo && Date.now() - previo.t < 300_000)
    return c.json(previo.datos);

  let ses: { modo: string; truncado: boolean; sesiones: any[] };
  try {
    const res = await fetch(`${base}/stripe/sesiones?dias=${dias}`, {
      headers: { Authorization: `Bearer ${c.env.CRM_API_TOKEN}` },
      signal: AbortSignal.timeout(25000),
    });
    if (!res.ok) return c.json({ error: `El worker de pagos respondió ${res.status}` }, 502);
    ses = await res.json();
  } catch {
    return c.json({ error: "No se pudo contactar al worker de pagos" }, 502);
  }

  type Fila = {
    id: number; reserva_id: number; estado: string; monto: number; moneda: string;
    referencia: string; created_at: string; codigo: string; monto_reembolsado: number | null;
  };
  const { results } = await c.env.DB.prepare(
    `SELECT p.id, p.reserva_id, p.estado, p.monto, p.moneda, p.referencia, p.created_at,
            r.codigo,
            -- Una diferencia devuelta a mano no pasa por Stripe: no se compara con él.
            r.monto_reembolsado - (SELECT COALESCE(SUM(x.monto), 0) FROM reembolso x
              WHERE x.reserva_id = r.id AND x.concepto = 'diferencia' AND x.via = 'registro') AS monto_reembolsado
     FROM pago p JOIN reserva r ON r.id = p.reserva_id
     WHERE p.metodo = 'stripe' AND p.referencia LIKE 'cs_%'
       AND p.estado IN ('confirmado','pendiente')
       AND p.created_at >= datetime('now', ?)`,
  )
    .bind(`-${dias + 1} days`)
    .all<Fila>();

  const grupos = new Map<string, Fila[]>();
  const sesPorReserva = new Map<number, Set<string>>();
  for (const p of results) {
    if (!grupos.has(p.referencia)) grupos.set(p.referencia, []);
    grupos.get(p.referencia)!.push(p);
    if (p.estado === "confirmado") {
      if (!sesPorReserva.has(p.reserva_id)) sesPorReserva.set(p.reserva_id, new Set());
      sesPorReserva.get(p.reserva_id)!.add(p.referencia);
    }
  }
  const corte = new Date(Date.now() - (dias - 1) * 86400000).toISOString().slice(0, 19).replace("T", " ");
  const pagadas = new Set(ses.sesiones.map((s) => s.sesion));
  const dif: any[] = [];

  for (const s of ses.sesiones) {
    const g = grupos.get(s.sesion) ?? [];
    const conf = g.filter((p) => p.estado === "confirmado");
    const sumaCrm = r2(conf.reduce((a, p) => a + Number(p.monto), 0));
    const monedas = [...new Set(conf.map((p) => p.moneda))];
    const reservas = new Map(g.map((p) => [p.reserva_id, p] as const));
    const crmReemb = r2([...reservas.values()].reduce((a, p) => a + Number(p.monto_reembolsado ?? 0), 0));
    const comun = {
      sesion: s.sesion, pi: s.pi, fecha: s.fecha, correo: s.correo,
      codigo: g[0]?.codigo ?? s.codigo ?? null, reservaId: g[0]?.reserva_id ?? null,
      stripe: { monto: s.monto, moneda: s.moneda, reembolsado: s.reembolsado },
      crm: { monto: sumaCrm, moneda: monedas.join("/") || null, reembolsado: crmReemb },
    };
    if (!g.length) dif.push({ ...comun, tipo: "stripe_sin_crm" });
    else if (!conf.length) dif.push({ ...comun, tipo: "enlace_sin_confirmar" });
    else {
      if (monedas.length !== 1 || monedas[0] !== s.moneda || Math.abs(sumaCrm - s.monto) > TOL_CONC)
        dif.push({ ...comun, tipo: "monto" });
      // Solo si cada traslado tiene un único cobro de Stripe (con anticipo + saldo no se puede atribuir).
      const simple = [...reservas.keys()].every((id) => (sesPorReserva.get(id)?.size ?? 0) <= 1);
      if (simple && Math.abs(crmReemb - s.reembolsado) > TOL_CONC)
        dif.push({ ...comun, tipo: "reembolso" });
    }
  }

  // Pago confirmado en el CRM cuya sesión no está pagada en Stripe (solo si la lista de Stripe está completa).
  if (!ses.truncado) {
    for (const [ref, g] of grupos) {
      if (pagadas.has(ref)) continue;
      const conf = g.filter((p) => p.estado === "confirmado" && p.created_at >= corte);
      if (!conf.length) continue;
      dif.push({
        tipo: "crm_sin_stripe", sesion: ref, pi: null, fecha: conf[0].created_at.slice(0, 10), correo: null,
        codigo: conf[0].codigo, reservaId: conf[0].reserva_id, stripe: null,
        crm: { monto: r2(conf.reduce((a, p) => a + Number(p.monto), 0)), moneda: conf[0].moneda, reembolsado: 0 },
      });
    }
  }

  const datos = {
    dias, modo: ses.modo, truncado: ses.truncado,
    resumen: { sesiones: ses.sesiones.length, diferencias: dif.length },
    diferencias: dif,
  };
  cacheConc.set(dias, { t: Date.now(), datos });
  return c.json(datos);
});
// GET /pagos/sin-anticipo → reservas grandes, aún sin ningún cobro, que se cobrarán en efectivo/terminal/transferencia
pagosGeneralRoutes.get(
  "/sin-anticipo",
  requireAuth("reservas.ver"),
  async (c) => {
    const umbral = cfgNum("pagos.anticipo_umbral_usd");
    if (!(umbral > 0)) return c.json({ umbral_usd: 0, reservas: [] });
    const { results } = await c.env.DB.prepare(
      `SELECT r.id, r.codigo, r.reserva_padre, r.monto, r.moneda, r.fecha_servicio, r.hora_servicio, cl.nombre AS cliente
     FROM reserva r JOIN cliente cl ON cl.id = r.cliente_id
     WHERE r.es_venta = 1 AND r.estado IN ('nueva','confirmada')
       AND r.fecha_servicio >= date('now', '-5 hours')
       AND COALESCE(r.metodo_pago, 'efectivo') NOT IN ('stripe','paypal')
       AND NOT EXISTS (
         SELECT 1 FROM pago p JOIN reserva x ON x.id = p.reserva_id
         WHERE p.estado = 'confirmado'
           AND (x.id = r.id OR (r.reserva_padre IS NOT NULL AND x.reserva_padre = r.reserva_padre)))
     ORDER BY r.fecha_servicio, r.hora_servicio LIMIT 300`,
    ).all<{
      id: number;
      codigo: string;
      reserva_padre: string | null;
      monto: number;
      moneda: string;
      fecha_servicio: string;
      hora_servicio: string | null;
      cliente: string;
    }>();

    // Los traslados de una misma reserva se suman: el umbral se mide sobre el total.
    const grupos = new Map<string, (typeof results)[number]>();
    for (const r of results) {
      const k = r.reserva_padre ?? String(r.id);
      const g = grupos.get(k);
      if (g) g.monto = r2(g.monto + r.monto);
      else grupos.set(k, { ...r });
    }
    const reservas = [...grupos.values()]
      .filter((g) => convertir(g.monto, g.moneda, "USD") >= umbral)
      .slice(0, 20);
    return c.json({ umbral_usd: umbral, reservas });
  },
);
/**
 * Un enlace del CRM se cobró en Stripe: lo confirma, lo reparte, compensa y recalcula. La usan el aviso del worker
 * y "Verificar pago"; si los dos llegan a la vez, solo uno lo registra.
 */
async function confirmarEnlace(
  c: Context<Env>,
  pagoId: number,
  b: { sesion: string; payment_intent?: string | null; monto?: number; moneda?: string },
): Promise<
  | { ok: true; ya: boolean; saldo: number | null }
  | { ok: false; estado: 404 | 409; error: string }
> {
  const p = await c.env.DB.prepare(
    `SELECT p.id, p.reserva_id, p.estado, p.concepto, p.moneda, p.referencia, r.codigo
     FROM pago p JOIN reserva r ON r.id = p.reserva_id WHERE p.id = ? AND p.origen = 'enlace_crm'`,
  )
    .bind(pagoId)
    .first<{
      id: number;
      reserva_id: number;
      estado: string;
      concepto: string | null;
      moneda: string;
      referencia: string | null;
      codigo: string;
    }>();
  if (!p) return { ok: false, estado: 404, error: "pago no encontrado" };
  if (p.referencia !== b.sesion)
    return { ok: false, estado: 409, error: "la sesión no corresponde a este pago" };
  if (p.estado === "confirmado") return { ok: true, ya: true, saldo: null };
  const moneda = String(b.moneda ?? "").toUpperCase();
  const monto = r2(Number(b.monto));
  if (moneda !== p.moneda || !(monto > 0))
    return {
      ok: false,
      estado: 409,
      error: `moneda o monto inesperado (${monto} ${moneda}, se esperaba ${p.moneda})`,
    };

  // El reparto se decide con lo que debe cada traslado AHORA y con el monto que cobró Stripe.
  const saldos = await saldosReserva(c.env.DB, p.reserva_id);
  const reparto = repartirPago(saldos?.tramos ?? [], monto, {
    ancla: p.codigo,
    destino: p.concepto === "diferencia" ? p.codigo : null,
  });
  const repartoTxt = textoReparto(reparto);
  // Lo que Stripe cobró manda: si el enlace estaba vencido o cancelado y aun así se pagó, el dinero entró.
  const tarde =
    p.estado === "pendiente"
      ? null
      : `Cobro recibido en un enlace ${p.estado === "vencido" ? "vencido" : "cancelado"}`;
  try {
    await c.env.DB.batch([
      c.env.DB.prepare(
        // Si otra petición lo confirmó antes, el NULL incumple el NOT NULL y se deshace todo el batch.
        `UPDATE pago SET estado = CASE WHEN estado = 'confirmado' THEN NULL ELSE 'confirmado' END, monto = ?,
              nota = CASE WHEN nota IS NULL THEN '' ELSE nota || ' · ' END || ?
       WHERE id = ?`,
      ).bind(
        monto,
        `Stripe ${b.payment_intent ?? ""}`.trim() + (tarde ? ` · ${tarde}` : ""),
        pagoId,
      ),
      guardarAplicaciones(c.env.DB, pagoId, reparto),
      c.env.DB.prepare(
        "INSERT INTO reserva_evento (reserva_id, usuario_id, tipo, detalle) VALUES (?, NULL, 'editada', ?)",
      ).bind(
        p.reserva_id,
        JSON.stringify({
          "Cobro · Stripe (enlace)": {
            antes: "Pendiente",
            despues: `${monto} ${moneda}`,
          },
          ...(tarde ? { "Enlace de pago": { antes: "—", despues: tarde } } : {}),
          ...(repartoTxt
            ? { "Reparto del cobro": { antes: "—", despues: repartoTxt } }
            : {}),
        }),
      ),
    ]);
  } catch (e) {
    if (/NOT NULL constraint failed: pago\.estado/.test(String(e))) return { ok: true, ya: true, saldo: null };
    throw e;
  }
  if (tarde)
    registrarActividad(c, null, "pago.enlace_tarde", {
      entidad: "reserva",
      entidadId: p.reserva_id,
      detalle: { codigo: p.codigo, monto, moneda, motivo: tarde },
    });
  await compensarYRegistrar(
    c,
    p.reserva_id,
    null,
    p.concepto === "diferencia" ? p.reserva_id : undefined,
  );
  await recalcularEstadoPago(c.env.DB, p.reserva_id, null);
  // Reservas creadas por el equipo: al cobrarse el enlace quedan como pago en línea (Stripe),
  // guardan la referencia para consultar el movimiento y pasan solas de Nueva a Confirmada.
  const { results: grupo } = await c.env.DB.prepare(
    `SELECT id, estado, fuente FROM reserva
   WHERE id = ?1 OR (reserva_padre IS NOT NULL AND reserva_padre = (SELECT reserva_padre FROM reserva WHERE id = ?1))`,
  )
    .bind(p.reserva_id)
    .all<{ id: number; estado: string; fuente: string }>();
  const extra: D1PreparedStatement[] = [];
  for (const h of grupo) {
    extra.push(
      c.env.DB.prepare(
        `UPDATE reserva SET metodo_pago = 'stripe',
              referencia_pago_externa = COALESCE(referencia_pago_externa, ?), updated_at = datetime('now')
       WHERE id = ?`,
      ).bind(b.sesion, h.id),
    );
    if (h.estado === "nueva" && h.fuente === "manual")
      extra.push(
        c.env.DB.prepare(
          `UPDATE reserva SET estado = 'confirmada', confirmada_at = COALESCE(confirmada_at, datetime('now')),
                updated_at = datetime('now') WHERE id = ?`,
        ).bind(h.id),
        c.env.DB.prepare(
          "INSERT INTO reserva_evento (reserva_id, usuario_id, tipo, detalle) VALUES (?, NULL, 'estado', ?)",
        ).bind(
          h.id,
          JSON.stringify({
            estado: { antes: "nueva", despues: "confirmada" },
            motivo: { antes: null, despues: "Se cobró el enlace de pago" },
          }),
        ),
      );
  }
  if (extra.length) await c.env.DB.batch(extra);
  const s = await resumenPagos(c.env.DB, p.reserva_id);
  return { ok: true, ya: false, saldo: s?.por_cobrar ?? null };
}

// POST /pagos/enlace-confirmado  (solo el worker de pagos)
pagosGeneralRoutes.post(
  "/enlace-confirmado",
  requireServiceToken(),
  async (c) => {
    const b = await c.req
      .json<{
        pagoId?: number;
        sesion?: string;
        payment_intent?: string | null;
        monto?: number;
        moneda?: string;
      }>()
      .catch(() => null);
    const pagoId = Number(b?.pagoId);
    if (!b || !Number.isFinite(pagoId) || !b.sesion)
      return c.json({ error: "datos inválidos" }, 400);

    const x = await confirmarEnlace(c, pagoId, { ...b, sesion: b.sesion });
    if (!x.ok) return c.json({ error: x.error }, x.estado);
    return c.json(x.ya ? { status: "ok", ya: true } : { status: "ok", saldo: x.saldo });
  },
);
// GET /pagos/:id/voucher-enlace?sesion=cs_...  — datos del voucher de un pago hecho con enlace del CRM (solo el worker de pagos)
pagosGeneralRoutes.get(
  "/:id/voucher-enlace",
  requireServiceToken(),
  async (c) => {
    const id = Number(c.req.param("id"));
    const sesion = c.req.query("sesion") ?? "";
    if (!Number.isInteger(id) || id <= 0 || !sesion)
      return c.json({ error: "datos inválidos" }, 400);

    const p = await c.env.DB.prepare(
      "SELECT reserva_id, referencia, estado, monto, moneda FROM pago WHERE id = ? AND origen = 'enlace_crm'",
    )
      .bind(id)
      .first<{
        reserva_id: number;
        referencia: string | null;
        estado: string;
        monto: number;
        moneda: string;
      }>();
    if (!p || p.referencia !== sesion)
      return c.json({ error: "pago no encontrado" }, 404);

    const datos = await datosVoucherGrupo(c.env.DB, p.reserva_id, {
      pagadoPorEnlace: true,
    });
    if (!datos) return c.json({ error: "sin voucher" }, 404);

    // Cuánto lleva pagado la reserva contando este cobro (el webhook puede no haberlo confirmado todavía)
    const s = await resumenPagos(c.env.DB, p.reserva_id);
    const otros = (s?.pagado ?? 0) - (p.estado === "confirmado" ? p.monto : 0);
    const pagado = r2(otros + p.monto);
    const total = s?.total ?? pagado;
    const saldo = Math.max(0, r2(total - pagado));
    return c.json({
      datos,
      cobro: { monto: p.monto, moneda: p.moneda, pagado, total, saldo },
    });
  },
);
