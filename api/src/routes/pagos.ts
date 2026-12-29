// api/src/routes/pagos.ts
// Libro de pagos de una reserva: ver, registrar cobros (efectivo, terminal, transferencia) y anular. Se monta en /reservas.
import { Hono } from "hono";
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
  recalcularEstadoPago,
  revertirEstadoPago,
  normalizarCobro,
  hayEconomy,
  ERR_EFECTIVO_ECONOMY,
  ETIQ_METODO,
} from "../lib/pagos";
import { requireServiceToken } from "../lib/service-auth";
import {
  crearEnlaceStripe,
  expirarEnlaceStripe,
} from "../lib/stripe-reembolso";
import { datosVoucherGrupo } from "../lib/voucher-datos";

type Env = { Bindings: Bindings; Variables: { usuario: UsuarioSesion } };
export const pagosRoutes = new Hono<Env>();

const VENDIDA = ["nueva", "confirmada", "completada"];
const ENLACE_HORAS = 23; // Stripe permite máximo 24 h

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
const eventosEstadoPago = (
  db: D1Database,
  ids: number[],
  usuarioId: number,
  antes: string,
  despues: string,
) =>
  ids.map((rid) =>
    db
      .prepare(
        "INSERT INTO reserva_evento (reserva_id, usuario_id, tipo, detalle) VALUES (?, ?, 'estado', ?)",
      )
      .bind(
        rid,
        usuarioId,
        JSON.stringify({ estado_pago: { antes, despues } }),
      ),
  );

// GET /reservas/:id/pagos
pagosRoutes.get("/:id/pagos", requireAuth("reservas.ver"), async (c) => {
  const id = parseInt(c.req.param("id"));
  if (!Number.isFinite(id)) return c.json({ error: "id inválido" }, 400);
  const r = await c.env.DB.prepare(
    "SELECT es_venta, estado, metodo_pago FROM reserva WHERE id = ?",
  )
    .bind(id)
    .first<{ es_venta: number; estado: string; metodo_pago: string | null }>();
  const resumen = r ? await resumenPagos(c.env.DB, id) : null;
  if (!r || !resumen) return c.json({ error: "No encontrada" }, 404);

  const marcas = resumen.ids.map(() => "?").join(",");
  await vencerEnlaces(c.env.DB, resumen.ids);
  const cliente = await c.env.DB.prepare(
    `SELECT cl.nombre, cl.email, cl.telefono, r.idioma
     FROM reserva r JOIN cliente cl ON cl.id = r.cliente_id WHERE r.id = ?`,
  )
    .bind(id)
    .first();
  const { results } = await c.env.DB.prepare(
    `SELECT p.id, p.reserva_id, x.codigo, p.tipo, p.metodo, p.proveedor, p.origen, p.estado, p.monto, p.moneda,
            p.monto_recibido, p.moneda_recibida, p.referencia,p.enlace, p.nota, p.created_at, u.nombre AS registrado_por
     FROM pago p JOIN reserva x ON x.id = p.reserva_id LEFT JOIN usuario u ON u.id = p.registrado_por
     WHERE p.reserva_id IN (${marcas}) ORDER BY p.id DESC`,
  )
    .bind(...resumen.ids)
    .all();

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
    pagos: results,
    sin_efectivo: sinEfectivo, // tarifa Economy: no se cobra en efectivo
    llego_en_efectivo: sinEfectivo && r.metodo_pago === "efectivo", // por ejemplo, desde una página vieja en caché
    puede_registrar: tienePermiso(c.get("usuario"), "pagos.registrar"),
    tipos_cambio: mxnPor(), // MXN por cada unidad de moneda
    recomienda_anticipo: recomienda,
    anticipo: { umbral_usd: umbral, sugerido: r2((resumen.total * pct) / 100) },
    cliente,
  });
});

// POST /reservas/:id/pagos  { metodo, monto_recibido, moneda_recibida?, monto?, tipo?, proveedor?, referencia?, nota? }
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
  const resumen = await resumenPagos(c.env.DB, id);
  if (!resumen) return c.json({ error: "No encontrada" }, 404);
  if (resumen.saldo <= 0.005)
    return c.json({ error: "Esta reserva no tiene saldo pendiente" }, 400);

  const n = normalizarCobro(b, {
    moneda: r.moneda,
    saldo: resumen.saldo,
    pagado: resumen.pagado,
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

  let pagoId: number;
  try {
    const res = await c.env.DB.batch([
      c.env.DB.prepare(
        `INSERT INTO pago (reserva_id, tipo, metodo, proveedor, origen, estado, monto, moneda,
                           monto_recibido, moneda_recibida, referencia, nota, registrado_por)
         VALUES (?, ?, ?, ?, 'manual', 'confirmado', ?, ?, ?, ?, ?, ?, ?)`,
      ).bind(
        id,
        v.tipo,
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
      c.env.DB.prepare(
        "INSERT INTO reserva_evento (reserva_id, usuario_id, tipo, detalle) VALUES (?, ?, 'editada', ?)",
      ).bind(
        id,
        u.id,
        JSON.stringify({
          [`Cobro · ${ETIQ_METODO[v.metodo]}`]: { antes: "—", despues: texto },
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

  const cambiadas = await recalcularEstadoPago(c.env.DB, id);
  if (cambiadas.length)
    await c.env.DB.batch(
      eventosEstadoPago(c.env.DB, cambiadas, u.id, "pendiente", "pagado"),
    );
  registrarActividad(c, u.id, "pago.registrar", {
    entidad: "reserva",
    entidadId: id,
    detalle: {
      codigo: r.codigo,
      metodo: v.metodo,
      tipo: v.tipo,
      monto: v.monto,
      moneda: r.moneda,
    },
  });
  const nuevo = await resumenPagos(c.env.DB, id);
  return c.json(
    {
      status: "ok",
      id: pagoId,
      saldo: nuevo?.saldo ?? null,
      pagada: cambiadas.length > 0,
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
      "SELECT id, metodo, origen, estado, monto, moneda FROM pago WHERE id = ? AND reserva_id = ?",
    )
      .bind(pid, id)
      .first<{
        id: number;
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
        id,
        u.id,
        JSON.stringify({
          [`Cobro · ${ETIQ_METODO[p.metodo] ?? p.metodo}`]: {
            antes: `${p.monto} ${p.moneda}`,
            despues: "Anulado",
          },
        }),
      ),
    ]);
    const cambiadas = await revertirEstadoPago(c.env.DB, id);
    if (cambiadas.length)
      await c.env.DB.batch(
        eventosEstadoPago(c.env.DB, cambiadas, u.id, "pagado", "pendiente"),
      );
    registrarActividad(c, u.id, "pago.anular", {
      entidad: "reserva",
      entidadId: id,
      detalle: { pago: pid, metodo: p.metodo, monto: p.monto, motivo },
    });
    return c.json({ status: "ok" });
  },
);
// POST /reservas/:id/pagos/enlace  { monto, tipo?, nota? }
pagosRoutes.post(
  "/:id/pagos/enlace",
  requireAuth("pagos.registrar"),
  async (c) => {
    const id = parseInt(c.req.param("id"));
    const b = await c.req.json<Record<string, unknown>>().catch(() => null);
    if (!Number.isFinite(id) || !b)
      return c.json({ error: "datos inválidos" }, 400);
    const r = await c.env.DB.prepare(
      `SELECT r.id, r.codigo, r.es_venta, r.estado, r.moneda, r.idioma, cl.email
     FROM reserva r JOIN cliente cl ON cl.id = r.cliente_id WHERE r.id = ?`,
    )
      .bind(id)
      .first<{
        id: number;
        codigo: string;
        es_venta: number;
        estado: string;
        moneda: string;
        idioma: string | null;
        email: string | null;
      }>();
    if (!r) return c.json({ error: "No encontrada" }, 404);
    if (r.es_venta !== 1 || !VENDIDA.includes(r.estado))
      return c.json(
        {
          error:
            "Solo se generan enlaces en reservas vendidas (Nueva, Confirmada o Completada)",
        },
        400,
      );
    const resumen = await resumenPagos(c.env.DB, id);
    if (!resumen) return c.json({ error: "No encontrada" }, 404);
    if (resumen.saldo <= 0.005)
      return c.json({ error: "Esta reserva no tiene saldo pendiente" }, 400);

    await vencerEnlaces(c.env.DB, resumen.ids);
    const monto = r2(Number(b.monto));
    if (!(monto >= (r.moneda === "MXN" ? 10 : 1)))
      return c.json(
        { error: `monto: mínimo ${r.moneda === "MXN" ? 10 : 1} ${r.moneda}` },
        400,
      );
    if (monto > resumen.saldo + 0.005)
      return c.json(
        {
          error: `El enlace (${monto} ${r.moneda}) excede el saldo pendiente (${resumen.saldo} ${r.moneda})`,
        },
        400,
      );

    const marcas = resumen.ids.map(() => "?").join(",");
    const pend = await c.env.DB.prepare(
      `SELECT COUNT(*) AS n FROM pago WHERE estado = 'pendiente' AND origen = 'enlace_crm' AND reserva_id IN (${marcas})`,
    )
      .bind(...resumen.ids)
      .first<{ n: number }>();
    if ((pend?.n ?? 0) > 0)
      return c.json(
        {
          error:
            "Ya hay un enlace pendiente en esta reserva. Cancélalo antes de generar otro.",
        },
        409,
      );

    const t = String(b.tipo ?? "");
    const tipo = ["total", "anticipo", "saldo", "extra"].includes(t)
      ? t
      : resumen.pagado > 0
        ? "saldo"
        : monto >= resumen.saldo - 0.01
          ? "total"
          : "anticipo";
    const nota =
      String(b.nota ?? "")
        .trim()
        .slice(0, 200) || null;
    const u = c.get("usuario");

    const ins = await c.env.DB.prepare(
      `INSERT INTO pago (reserva_id, tipo, metodo, proveedor, origen, estado, monto, moneda, nota, registrado_por)
     VALUES (?, ?, 'stripe', 'stripe', 'enlace_crm', 'pendiente', ?, ?, ?, ?)`,
    )
      .bind(id, tipo, monto, r.moneda, nota, u.id)
      .run();
    const pagoId = ins.meta.last_row_id as number;

    const e = await crearEnlaceStripe(c.env, {
      pagoId,
      codigo: r.codigo,
      monto,
      moneda: r.moneda,
      email: r.email,
      idioma: r.idioma,
      horas: ENLACE_HORAS,
    });
    if (!e.ok) {
      await c.env.DB.prepare("DELETE FROM pago WHERE id = ?")
        .bind(pagoId)
        .run();
      return c.json({ error: e.error }, 502);
    }
    await c.env.DB.batch([
      c.env.DB.prepare(
        "UPDATE pago SET referencia = ?, enlace = ? WHERE id = ?",
      ).bind(e.sesion, e.url, pagoId),
      c.env.DB.prepare(
        "INSERT INTO reserva_evento (reserva_id, usuario_id, tipo, detalle) VALUES (?, ?, 'editada', ?)",
      ).bind(
        id,
        u.id,
        JSON.stringify({
          "Enlace de pago": {
            antes: "—",
            despues: `${monto} ${r.moneda} (pendiente)`,
          },
        }),
      ),
    ]);
    registrarActividad(c, u.id, "pago.enlace", {
      entidad: "reserva",
      entidadId: id,
      detalle: { codigo: r.codigo, monto, moneda: r.moneda },
    });
    return c.json({ status: "ok", id: pagoId, url: e.url }, 201);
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
      "SELECT id, estado, origen, referencia, monto, moneda FROM pago WHERE id = ? AND reserva_id = ?",
    )
      .bind(pid, id)
      .first<{
        id: number;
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
        id,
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
      entidadId: id,
      detalle: { pago: pid },
    });
    return c.json({ status: "ok" });
  },
);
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
            r.codigo, r.monto_reembolsado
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

    const p = await c.env.DB.prepare(
      "SELECT id, reserva_id, estado, moneda, referencia FROM pago WHERE id = ? AND origen = 'enlace_crm'",
    )
      .bind(pagoId)
      .first<{
        id: number;
        reserva_id: number;
        estado: string;
        moneda: string;
        referencia: string | null;
      }>();
    if (!p) return c.json({ error: "pago no encontrado" }, 404);
    if (p.referencia !== b.sesion)
      return c.json({ error: "la sesión no corresponde a este pago" }, 409);
    if (p.estado === "confirmado") return c.json({ status: "ok", ya: true });
    const moneda = String(b.moneda ?? "").toUpperCase();
    const monto = r2(Number(b.monto));
    if (moneda !== p.moneda || !(monto > 0))
      return c.json(
        {
          error: `moneda o monto inesperado (${monto} ${moneda}, se esperaba ${p.moneda})`,
        },
        409,
      );

    // Lo que Stripe cobró manda: si el enlace estaba vencido o cancelado y aun así se pagó, el dinero entró.
    await c.env.DB.batch([
      c.env.DB.prepare(
        `UPDATE pago SET estado = 'confirmado', monto = ?,
              nota = CASE WHEN nota IS NULL THEN '' ELSE nota || ' · ' END || ?
       WHERE id = ?`,
      ).bind(
        monto,
        `Stripe ${b.payment_intent ?? ""}`.trim() +
          (p.estado !== "pendiente"
            ? ` (llegó con el enlace ${p.estado})`
            : ""),
        pagoId,
      ),
      c.env.DB.prepare(
        "INSERT INTO reserva_evento (reserva_id, usuario_id, tipo, detalle) VALUES (?, NULL, 'editada', ?)",
      ).bind(
        p.reserva_id,
        JSON.stringify({
          "Cobro · Stripe (enlace)": {
            antes: "Pendiente",
            despues: `${monto} ${moneda}`,
          },
        }),
      ),
    ]);
    const cambiadas = await recalcularEstadoPago(c.env.DB, p.reserva_id);
    if (cambiadas.length)
      await c.env.DB.batch(
        cambiadas.map((rid) =>
          c.env.DB.prepare(
            "INSERT INTO reserva_evento (reserva_id, usuario_id, tipo, detalle) VALUES (?, NULL, 'estado', ?)",
          ).bind(
            rid,
            JSON.stringify({
              estado_pago: { antes: "pendiente", despues: "pagado" },
            }),
          ),
        ),
      );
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
    return c.json({ status: "ok", saldo: s?.saldo ?? null });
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
