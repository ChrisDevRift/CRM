// api/src/routes/panel.ts
import { Hono } from "hono";
import type { Bindings } from "../types";
import { requireAuth, type UsuarioSesion } from "../lib/auth";
import { esAdmin } from "../lib/roles";
import { sqlMontoUsd } from "../lib/moneda";
import { cfgBool } from "../lib/config";

export const panelRoutes = new Hono<{
  Bindings: Bindings;
  Variables: { usuario: UsuarioSesion };
}>();

const ZONA = "America/Cancun"; // UTC-5 todo el año, sin horario de verano
const PERIODOS = ["hoy", "7d", "30d", "mes", "mes_anterior"] as const;
type Periodo = (typeof PERIODOS)[number];
const VENDIDA =
  "r.es_venta = 1 AND r.estado IN ('nueva','confirmada','completada')";

const pad = (n: number) => String(n).padStart(2, "0");

function hoyLocal(): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: ZONA }).format(
    new Date(),
  ); // AAAA-MM-DD
}

function sumarDias(ymd: string, n: number): string {
  const d = new Date(`${ymd}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

function rangos(periodo: Periodo, hoy: string) {
  const [y, m] = hoy.split("-").map(Number);
  const mes = (yy: number, mm: number): [string, string] => {
    const ult = new Date(Date.UTC(yy, mm, 0)).getUTCDate();
    return [`${yy}-${pad(mm)}-01`, `${yy}-${pad(mm)}-${pad(ult)}`];
  };
  const ant = (yy: number, mm: number): [number, number] =>
    mm === 1 ? [yy - 1, 12] : [yy, mm - 1];

  if (periodo === "mes") {
    const [py, pm] = ant(y, m);
    return { actual: mes(y, m), previo: mes(py, pm) };
  }
  if (periodo === "mes_anterior") {
    const [py, pm] = ant(y, m);
    const [qy, qm] = ant(py, pm);
    return { actual: mes(py, pm), previo: mes(qy, qm) };
  }
  const dias = periodo === "hoy" ? 1 : periodo === "7d" ? 7 : 30;
  const desde = sumarDias(hoy, -(dias - 1));
  return {
    actual: [desde, hoy] as [string, string],
    previo: [sumarDias(desde, -dias), sumarDias(desde, -1)] as [string, string],
  };
}

const redondear = (n: number) => Math.round((Number(n) || 0) * 100) / 100;

async function calcular(db: D1Database, periodo: Periodo, hoy: string) {
  const { actual, previo } = rangos(periodo, hoy);
  const manana = sumarDias(hoy, 1);
  const en3 = sumarDias(hoy, 3);
  const en7 = sumarDias(hoy, 7);
  const usd = sqlMontoUsd();

  const [tarj, ingr, prox, dias, pagos, avisos, cup, sinConf, vencidas] =
    await db.batch([
      // 0 · tarjetas del día
      db
        .prepare(
          `SELECT
           SUM(CASE WHEN es_venta = 1 AND estado IN ('nueva','confirmada','completada')
                    THEN (fecha_servicio = ?1) + COALESCE(fecha_regreso = ?1, 0) ELSE 0 END) AS hoy,
           SUM(CASE WHEN es_venta = 1 AND estado IN ('nueva','confirmada','completada')
                    THEN (fecha_servicio = ?2) + COALESCE(fecha_regreso = ?2, 0) ELSE 0 END) AS manana,
           SUM(CASE WHEN es_venta = 1 AND created_at >= datetime('now','-1 day') THEN 1 ELSE 0 END) AS nuevas,
           SUM(CASE WHEN es_venta = 1 AND estado NOT IN ('cancelada','completada')
                    AND estado_pago = 'pendiente' THEN 1 ELSE 0 END) AS pendientes_pago,
           SUM(CASE WHEN es_venta = 0 AND estado IN ('cotizacion_pendiente','cotizacion_respondida')
                    THEN 1 ELSE 0 END) AS cotizaciones,
           SUM(CASE WHEN es_venta = 1 AND estado = 'nueva' THEN 1 ELSE 0 END) AS por_confirmar,           SUM(CASE WHEN es_venta = 1 AND estado = 'nueva'
                    AND COALESCE(fecha_regreso, fecha_servicio) < ?1 THEN 1 ELSE 0 END) AS vencidas
         FROM reserva`,
        )
        .bind(hoy, manana),
      // 1 · ingresos por moneda, periodo actual y anterior (por fecha del servicio)
      db
        .prepare(
          `SELECT r.moneda,
           SUM(CASE WHEN r.fecha_servicio BETWEEN ?1 AND ?2 THEN r.monto ELSE 0 END) AS actual,
           SUM(CASE WHEN r.fecha_servicio BETWEEN ?3 AND ?4 THEN r.monto ELSE 0 END) AS previo,
           SUM(CASE WHEN r.fecha_servicio BETWEEN ?1 AND ?2 THEN 1 ELSE 0 END) AS n_actual,
           SUM(CASE WHEN r.fecha_servicio BETWEEN ?3 AND ?4 THEN 1 ELSE 0 END) AS n_previo,
           SUM(CASE WHEN r.fecha_servicio BETWEEN ?1 AND ?2 THEN ${usd} ELSE 0 END) AS usd_actual,
           SUM(CASE WHEN r.fecha_servicio BETWEEN ?3 AND ?4 THEN ${usd} ELSE 0 END) AS usd_previo
         FROM reserva r
         WHERE ${VENDIDA} AND r.fecha_servicio BETWEEN ?3 AND ?2
         GROUP BY r.moneda`,
        )
        .bind(actual[0], actual[1], previo[0], previo[1]),
      // 2 · próximos servicios (7 días)
      db
        .prepare(
          `SELECT r.id, r.codigo, c.nombre AS cliente, r.fecha_servicio, r.hora_servicio,
                r.origen, r.destino, r.vehiculo_id, r.pasajeros, r.estado_pago
         FROM reserva r JOIN cliente c ON c.id = r.cliente_id
         WHERE ${VENDIDA} AND r.fecha_servicio BETWEEN ?1 AND ?2
         ORDER BY r.fecha_servicio, r.hora_servicio LIMIT 15`,
        )
        .bind(hoy, en7),
      // 3 · servicios por día en el periodo
      db
        .prepare(
          `SELECT r.fecha_servicio AS dia, COUNT(*) AS n
         FROM reserva r
         WHERE ${VENDIDA} AND r.fecha_servicio BETWEEN ?1 AND ?2
         GROUP BY r.fecha_servicio`,
        )
        .bind(actual[0], actual[1]),
      // 4 · atención: servicio en 3 días sin pago confirmado (el efectivo se cobra al servicio)
      db
        .prepare(
          `SELECT r.id, r.codigo, c.nombre AS cliente, r.fecha_servicio, r.hora_servicio,
                r.estado_pago, r.monto, r.moneda
         FROM reserva r JOIN cliente c ON c.id = r.cliente_id
         WHERE r.es_venta = 1 AND r.estado IN ('nueva','confirmada','completada')
           AND r.estado_pago IN ('pendiente','fallido')
           AND COALESCE(r.metodo_pago,'') <> 'efectivo'
           AND r.fecha_servicio BETWEEN ?1 AND ?2
         ORDER BY r.fecha_servicio, r.hora_servicio LIMIT 8`,
        )
        .bind(hoy, en3),
      // 5 · correos fallidos (7 días) y comentarios por moderar
      db.prepare(
        `SELECT
         (SELECT COUNT(*) FROM notificacion
            WHERE estado = 'fallido' AND created_at >= datetime('now','-7 day')) AS correos_fallidos,
         (SELECT COUNT(*) FROM comentario WHERE estado = 'recibido') AS comentarios`,
      ),
      // 6 · cupones más usados en el periodo
      db
        .prepare(
          `SELECT UPPER(r.cupon_codigo) AS codigo, COUNT(DISTINCT COALESCE(r.reserva_padre, r.codigo)) AS usos
         FROM reserva r
         WHERE ${VENDIDA} AND r.cupon_codigo IS NOT NULL AND r.cupon_codigo <> ''
           AND r.fecha_servicio BETWEEN ?1 AND ?2
         GROUP BY UPPER(r.cupon_codigo) ORDER BY usos DESC LIMIT 5`,
        )
        .bind(actual[0], actual[1]),
      // 7 · reservas nuevas sin confirmar hace más de 4 horas
      db.prepare(
        `SELECT r.id, r.codigo, c.nombre AS cliente, r.fecha_servicio, r.hora_servicio
       FROM reserva r JOIN cliente c ON c.id = r.cliente_id
       WHERE r.es_venta = 1 AND r.estado = 'nueva' AND r.created_at <= datetime('now','-4 hours')
       ORDER BY r.fecha_servicio, r.hora_servicio LIMIT 8`,
      ),
      // 8 · reservas nuevas cuyo servicio ya pasó (nadie las confirmó ni las cerró)
      db
        .prepare(
          `SELECT r.id, r.codigo, c.nombre AS cliente, r.fecha_servicio, r.hora_servicio
         FROM reserva r JOIN cliente c ON c.id = r.cliente_id
         WHERE r.es_venta = 1 AND r.estado = 'nueva'
           AND COALESCE(r.fecha_regreso, r.fecha_servicio) < ?1
         ORDER BY r.fecha_servicio, r.hora_servicio LIMIT 8`,
        )
        .bind(hoy),
    ]);

  // Ingresos
  const filas = (ingr.results ?? []) as any[];
  const usdActual = redondear(filas.reduce((s, f) => s + f.usd_actual, 0));
  const usdPrevio = redondear(filas.reduce((s, f) => s + f.usd_previo, 0));
  const reservas = filas.reduce((s, f) => s + f.n_actual, 0);
  const reservasPrevio = filas.reduce((s, f) => s + f.n_previo, 0);

  // Gráfica con todos los días del rango (los vacíos en 0)
  const porDia = new Map(
    ((dias.results ?? []) as any[]).map((f) => [f.dia, f.n as number]),
  );
  const grafica: { dia: string; n: number }[] = [];
  for (let d = actual[0]; d <= actual[1]; d = sumarDias(d, 1)) {
    grafica.push({ dia: d, n: porDia.get(d) ?? 0 });
  }

  const av = ((avisos.results ?? [])[0] ?? {}) as any;
  const t = ((tarj.results ?? [])[0] ?? {}) as any;

  return {
    rango: { desde: actual[0], hasta: actual[1] },
    tarjetas: {
      hoy: t.hoy ?? 0,
      manana: t.manana ?? 0,
      nuevas: t.nuevas ?? 0,
      pendientesPago: t.pendientes_pago ?? 0,
      cotizaciones: t.cotizaciones ?? 0,
      porConfirmar: t.por_confirmar ?? 0,
    },
    ingresos: {
      porMoneda: filas
        .filter((f) => f.n_actual > 0 || f.n_previo > 0)
        .map((f) => ({
          moneda: f.moneda,
          actual: redondear(f.actual),
          previo: redondear(f.previo),
          reservas: f.n_actual,
        })),
      usdActual,
      usdPrevio,
      reservas,
      reservasPrevio,
      ticketUsd: reservas ? redondear(usdActual / reservas) : 0,
    },
    proximos: prox.results ?? [],
    grafica,
    cupones: cup.results ?? [],
    pagos: pagos.results ?? [],
    sinConfirmar: sinConf.results ?? [],
    vencidas: t.vencidas ?? 0,
    vencidasLista: vencidas.results ?? [],
    correosFallidos: av.correos_fallidos ?? 0,
    comentarios: av.comentarios ?? 0,
  };
}

// ── GET /panel/resumen?periodo=hoy|7d|30d|mes|mes_anterior ─────────────────
// Se calcula en cada consulta; cada usuario recibe solo lo que sus permisos permiten.
panelRoutes.get("/resumen", requireAuth("reservas.ver"), async (c) => {
  const u = c.get("usuario") as any;
  const tiene = (p: string) =>
    esAdmin(u) || ((u.permisos ?? []) as string[]).includes(p);

  const pedido = c.req.query("periodo") ?? "mes";
  const periodo: Periodo = (PERIODOS as readonly string[]).includes(pedido)
    ? (pedido as Periodo)
    : "mes";

  const hoy = hoyLocal();
  const d = await calcular(c.env.DB, periodo, hoy);

  const salida: Record<string, unknown> = {
    periodo,
    hoy,
    rango: d.rango,
    tarjetas: d.tarjetas,
    proximos: d.proximos,
    grafica: d.grafica,
    cupones: d.cupones,
    atencion: {
      sinConfirmar: d.sinConfirmar,
      vencidas: d.vencidasLista ?? [],
      pagos: d.pagos,
      ...(tiene("notificaciones.ver")
        ? { correosFallidos: d.correosFallidos }
        : {}),
      ...(tiene("comentarios.ver") ? { comentarios: d.comentarios } : {}),
    },
  };
  if (tiene("panel.ingresos")) salida.ingresos = d.ingresos;
  if (tiene("config.ver")) {
    salida.sistema = {
      correoHabilitado: cfgBool("notificaciones.correo_habilitado"),
      voucherHabilitado: cfgBool("voucher.habilitado"),
    };
  }

  c.header("Cache-Control", "no-store");
  return c.json(salida);
});

// ── GET /panel/lista?tipo=… · las reservas detrás de cada tarjeta del Panel ──
// Mismas reglas que las tarjetas de calcular(); sin caché para que la lista siempre sea actual.
const LISTAS: Record<
  string,
  { donde: string; orden: string; fecha?: "hoy" | "manana" }
> = {
  por_confirmar: {
    donde: "r.es_venta = 1 AND r.estado = 'nueva'",
    orden: "r.created_at ASC", // las más viejas primero
  },
  hoy: {
    donde: `${VENDIDA} AND (r.fecha_servicio = ?1 OR r.fecha_regreso = ?1)`,
    orden: "r.hora_servicio",
    fecha: "hoy",
  },
  manana: {
    donde: `${VENDIDA} AND (r.fecha_servicio = ?1 OR r.fecha_regreso = ?1)`,
    orden: "r.hora_servicio",
    fecha: "manana",
  },
  nuevas: {
    donde: "r.es_venta = 1 AND r.created_at >= datetime('now','-1 day')",
    orden: "r.created_at DESC",
  },
  pendientes_pago: {
    donde:
      "r.es_venta = 1 AND r.estado NOT IN ('cancelada','completada') AND r.estado_pago = 'pendiente'",
    orden: "r.fecha_servicio, r.hora_servicio",
  },
  cotizaciones: {
    donde:
      "r.es_venta = 0 AND r.estado IN ('cotizacion_pendiente','cotizacion_respondida')",
    orden: "r.created_at DESC",
  },
  vencidas: {
    donde:
      "r.es_venta = 1 AND r.estado = 'nueva' AND COALESCE(r.fecha_regreso, r.fecha_servicio) < ?1",
    orden: "r.fecha_servicio, r.hora_servicio",
    fecha: "hoy",
  },
};
const LIMITE_LISTA = 100;

panelRoutes.get("/lista", requireAuth("reservas.ver"), async (c) => {
  const def = LISTAS[c.req.query("tipo") ?? ""];
  if (!def) return c.json({ error: "tipo inválido" }, 400);

  const hoy = hoyLocal();
  const fecha =
    def.fecha === "hoy"
      ? hoy
      : def.fecha === "manana"
        ? sumarDias(hoy, 1)
        : null;

  const stmt = c.env.DB.prepare(
    `SELECT r.id, r.codigo, c.nombre AS cliente, r.estado, r.estado_pago,
            r.fecha_servicio, r.hora_servicio, r.fecha_regreso, r.hora_regreso,
            r.origen, r.destino, r.monto, r.moneda
     FROM reserva r JOIN cliente c ON c.id = r.cliente_id
     WHERE ${def.donde}
     ORDER BY ${def.orden}
     LIMIT ${LIMITE_LISTA}`,
  );
  const { results } = await (fecha ? stmt.bind(fecha) : stmt).all();

  c.header("Cache-Control", "no-store");
  return c.json({ fecha, limite: LIMITE_LISTA, reservas: results ?? [] });
});

// ── GET /panel/stripe · saldo, cobros y depósitos (vía el worker de pagos, caché 60 s) ──
let cacheStripe: { t: number; datos: any } | null = null;

panelRoutes.get("/stripe", requireAuth("pagos.ver"), async (c) => {
  const base = (c.env.PAYMENTS_WORKER_URL || "").replace(/\/$/, "");
  if (!base || !c.env.CRM_API_TOKEN)
    return c.json({ error: "Stripe no está configurado en el CRM" }, 503);

  if (!cacheStripe || Date.now() - cacheStripe.t > 60_000) {
    try {
      const res = await fetch(`${base}/stripe/resumen`, {
        headers: { Authorization: `Bearer ${c.env.CRM_API_TOKEN}` },
        signal: AbortSignal.timeout(8000),
      });
      if (!res.ok)
        return c.json(
          { error: `El worker de pagos respondió ${res.status}` },
          502,
        );
      cacheStripe = { t: Date.now(), datos: await res.json() };
    } catch {
      return c.json({ error: "No se pudo contactar al worker de pagos" }, 502);
    }
  }

  // Une cada cobro con su reserva (si existe) para poder enlazarla.
  const datos = cacheStripe.datos;
  const codigos: string[] = datos.cobros
    .map((x: any) => x.codigo)
    .filter(Boolean);
  const ids = new Map<string, number>();
  if (codigos.length) {
    const marcas = codigos.map(() => "?").join(",");
    const { results } = await c.env.DB.prepare(
      `SELECT id, codigo, reserva_padre FROM reserva
       WHERE codigo IN (${marcas}) OR reserva_padre IN (${marcas})
       ORDER BY COALESCE(tramo_indice, 0), id`,
    )
      .bind(...codigos, ...codigos)
      .all<{ id: number; codigo: string; reserva_padre: string | null }>();
    for (const r of results) {
      if (!ids.has(r.codigo)) ids.set(r.codigo, r.id);
      if (r.reserva_padre && !ids.has(r.reserva_padre))
        ids.set(r.reserva_padre, r.id); // enlaza al tramo 1
    }
  }
  c.header("Cache-Control", "no-store");
  return c.json({
    ...datos,
    cobros: datos.cobros.map((x: any) => ({
      ...x,
      reservaId: x.codigo ? (ids.get(x.codigo) ?? null) : null,
    })),
  });
});
