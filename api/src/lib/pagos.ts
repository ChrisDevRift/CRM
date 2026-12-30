// api/src/lib/pagos.ts
// Libro de pagos: cuánto se debe, cuánto se pagó y cuánto falta. Cada pago queda repartido entre
// los traslados que cubre (pago_aplicacion) al registrarse; pago.reserva_id solo dice desde cuál se registró.
import { cfgNum } from "./config";

export const r2 = (n: number) => Math.round(n * 100) / 100;
export const MONEDAS = ["USD", "MXN", "CAD"];
export const ETIQ_METODO: Record<string, string> = {
  stripe: "Stripe",
  paypal: "PayPal",
  efectivo: "Efectivo",
  terminal: "Terminal",
  transferencia: "Transferencia",
};

/** Cuántos MXN vale una unidad de cada moneda, según Configuración. */
export const mxnPor = (): Record<string, number> => ({
  MXN: 1,
  USD: cfgNum("moneda.mxn_por_usd"),
  CAD: cfgNum("moneda.mxn_por_cad"),
});

export function convertir(monto: number, de: string, a: string): number {
  const t = mxnPor();
  if (de === a || !t[de] || !t[a]) return r2(monto);
  return r2((monto * t[de]) / t[a]);
}

// El efectivo es solo para la tarifa Premium (misma regla que la web). En multi-ruta basta un traslado Economy.
export const ERR_EFECTIVO_ECONOMY =
  "La tarifa Economy no acepta pago en efectivo: usa enlace de pago, terminal o transferencia (o cambia a Premium)";

/** ¿Alguno de estos traslados vigentes es Economy? `salvo` se omite (por ejemplo, el que se está editando). */
export async function hayEconomy(db: D1Database, ids: number[], salvo = 0): Promise<boolean> {
  if (!ids.length) return false;
  const f = await db
    .prepare(
      `SELECT 1 AS si FROM reserva WHERE tarifa = 'economy' AND estado != 'cancelada' AND id <> ?
       AND id IN (${ids.map(() => "?").join(",")}) LIMIT 1`,
    )
    .bind(salvo, ...ids)
    .first();
  return !!f;
}

// ════════════════════════════════════════════════════════════════════════
//  Saldos: la ÚNICA fuente de lo cobrado y lo que falta, por traslado y por reserva
// ════════════════════════════════════════════════════════════════════════

/** Calculada, no se guarda: `estado_pago` solo distingue pendiente, pagado y reembolsado. */
export type Situacion = "no_aplica" | "sin_cobrar" | "parcial" | "pagado" | "sobrepagado";

export type SaldoTraslado = {
  id: number;
  codigo: string;
  tramo_indice: number | null;
  estado: string;
  es_venta: number;
  estado_pago: string;
  fecha_servicio: string;
  hora_servicio: string | null;
  moneda: string;
  monto: number; // precio del traslado, aunque esté cancelado
  total: number; // lo que se debe pagar por él (0 si está cancelado)
  aplicado: number; // pagos asignados a este traslado (bruto)
  reembolsado: number;
  retenido: number; // solo cancelados: lo cobrado que se quedó la empresa
  cobrado: number; // aplicado − reembolsado − retenido
  por_cobrar: number;
  a_favor: number; // cobrado de más, a favor del cliente
  sugerido: number; // lo que conviene cobrarle: por_cobrar menos lo que otros traslados vivos tienen a favor
  situacion: Situacion;
};

/**
 * Situación de pago del conjunto:
 *  - por_cobrar: no se ha cobrado nada
 *  - parcial: hay cobros, pero al menos un traslado todavía debe
 *  - a_favor: nadie debe y en algún traslado se cobró de más
 *  - pagado: todos los traslados vigentes están pagados
 * `por_cobrar` y `a_favor` se informan por separado: lo que sobra en un traslado solo paga otro con compensar().
 */
export type SaldoGrupo = {
  moneda: string;
  total: number;
  cobrado: number;
  por_cobrar: number;
  a_favor: number;
  situacion: "no_aplica" | "por_cobrar" | "parcial" | "a_favor" | "pagado";
};

type FilaReserva = {
  id: number;
  codigo: string;
  grupo_id: number | null;
  tramo_indice: number | null;
  estado: string;
  es_venta: number;
  estado_pago: string;
  fecha_servicio: string;
  hora_servicio: string | null;
  moneda: string;
  monto: number;
  monto_reembolsado: number | null;
  monto_retenido: number | null;
};
type FilaPago = {
  id: number;
  reserva_id: number;
  metodo: string;
  origen: string;
  referencia: string | null;
  monto: number;
};
type FilaAplicacion = { pago_id: number; reserva_id: number; monto: number };

const suma = (n: number[]) => r2(n.reduce((s, x) => s + x, 0));

/** Reparte `monto` en proporción a `pesos`. Trabaja en centavos: la suma siempre es exacta. */
function repartir(monto: number, pesos: number[]): number[] {
  const total = Math.round(monto * 100);
  const base = pesos.reduce((s, x) => s + x, 0);
  let acumulado = 0;
  let dado = 0;
  return pesos.map((p) => {
    acumulado += p;
    const hasta = base > 0 ? Math.round((total * acumulado) / base) : 0;
    const parte = hasta - dado;
    dado = hasta;
    return parte / 100;
  });
}

/**
 * Regla para pagos SIN aplicación guardada (anteriores a la migración 0033). Se calcula al leer, no se escribe:
 *  1. Reserva de un solo traslado, o pago de la web: todo va al traslado del pago.
 *  2. Varios traslados: primero cubre lo ya reembolsado o retenido de los cancelados y el resto se reparte
 *     entre los vigentes en proporción a su precio ACTUAL, como se hacía antes. Estos pagos, por lo tanto,
 *     sí se mueven si cambia un precio; los que tienen aplicación, no.
 */
function repartirSinAplicar(
  filas: FilaReserva[],
  pagos: FilaPago[],
  aplicado: Map<number, number>,
  resto: Map<number, number>,
) {
  const sumar = (id: number, n: number) => aplicado.set(id, r2((aplicado.get(id) ?? 0) + n));
  let comun = 0;
  let ancla = 0;
  for (const p of pagos) {
    const n = resto.get(p.id) ?? 0;
    if (n <= 0.005) continue;
    if (filas.length === 1 || ["web", "migracion"].includes(p.origen)) sumar(p.reserva_id, n);
    else {
      comun = r2(comun + n);
      ancla = p.reserva_id;
    }
  }
  if (comun <= 0) return;
  for (const f of filas.filter((x) => x.estado === "cancelada")) {
    const usado = Number(f.monto_reembolsado ?? 0) + Number(f.monto_retenido ?? 0);
    const toma = r2(Math.min(comun, Math.max(0, usado - (aplicado.get(f.id) ?? 0))));
    sumar(f.id, toma);
    comun = r2(comun - toma);
  }
  const vivos = filas.filter((x) => x.estado !== "cancelada");
  let pesos = vivos.map((f) => Math.max(0, Number(f.monto || 0) - (aplicado.get(f.id) ?? 0)));
  if (!pesos.some((p) => p > 0)) pesos = vivos.map((f) => Number(f.monto || 0));
  if (!pesos.some((p) => p > 0)) return void sumar(ancla, comun);
  repartir(comun, pesos).forEach((n, i) => sumar(vivos[i].id, n));
}

/** Saldos de los traslados de UNA reserva (grupo). */
function calcularSaldos(
  filas: FilaReserva[],
  pagos: FilaPago[],
  aplicaciones: FilaAplicacion[],
): SaldoTraslado[] {
  const aplicado = new Map<number, number>();
  const resto = new Map(pagos.map((p) => [p.id, Number(p.monto)]));
  for (const a of aplicaciones) {
    aplicado.set(a.reserva_id, r2((aplicado.get(a.reserva_id) ?? 0) + Number(a.monto)));
    resto.set(a.pago_id, r2((resto.get(a.pago_id) ?? 0) - Number(a.monto)));
  }
  repartirSinAplicar(filas, pagos, aplicado, resto);

  const tramos = filas.map((f) => {
    const cancelado = f.estado === "cancelada";
    const monto = r2(Number(f.monto || 0));
    const total = cancelado ? 0 : monto;
    const bruto = aplicado.get(f.id) ?? 0;
    const reembolsado = r2(Number(f.monto_reembolsado ?? 0));
    const neto = Math.max(0, r2(bruto - reembolsado));
    // Si después se anuló el pago, no se puede retener lo que ya no está.
    const retenido = cancelado ? Math.min(neto, r2(Number(f.monto_retenido ?? 0))) : 0;
    const cobrado = r2(neto - retenido);
    const por_cobrar = Math.max(0, r2(total - cobrado));
    const a_favor = Math.max(0, r2(cobrado - total));
    const situacion: Situacion =
      a_favor > 0
        ? "sobrepagado"
        : f.es_venta !== 1 || cancelado
          ? "no_aplica"
          : cobrado <= 0
            ? "sin_cobrar"
            : por_cobrar > 0
              ? "parcial"
              : "pagado";
    return {
      id: f.id,
      codigo: f.codigo,
      tramo_indice: f.tramo_indice,
      estado: f.estado,
      es_venta: f.es_venta,
      estado_pago: f.estado_pago,
      fecha_servicio: f.fecha_servicio,
      hora_servicio: f.hora_servicio,
      moneda: f.moneda,
      monto,
      total,
      aplicado: bruto,
      reembolsado,
      retenido,
      cobrado,
      por_cobrar,
      a_favor,
      sugerido: 0,
      situacion,
    };
  });
  for (const t of tramos) if (estaVivo(t)) t.sugerido = sugeridoDe(tramos, t);
  return tramos;
}

// ── Compensación: solo entre traslados vivos de la misma reserva y moneda. No mueve dinero real ──

const estaVivo = (t: Pick<SaldoTraslado, "es_venta" | "estado">) => t.es_venta === 1 && t.estado !== "cancelada";

/** Lo que falta de `t` después de usar lo que los demás traslados vivos tienen a favor. */
function sugeridoDe(tramos: SaldoTraslado[], t: SaldoTraslado): number {
  const otros = tramos.filter((x) => x.id !== t.id && estaVivo(x) && x.moneda === t.moneda);
  return Math.max(0, r2(t.por_cobrar - suma(otros.map((x) => x.a_favor))));
}

/** Lo que el cliente debe en realidad por toda la reserva: por cobrar menos a favor de los traslados vivos. */
export function sugeridoGrupo(tramos: SaldoTraslado[]): number {
  const vivos = tramos.filter(estaVivo);
  return Math.max(0, r2(suma(vivos.map((t) => t.por_cobrar)) - suma(vivos.map((t) => t.a_favor))));
}

export type Movimiento = { de: SaldoTraslado; a: SaldoTraslado; monto: number };

/** Qué se pasaría de un traslado a otro. `primero`: el que se cubre antes (el que se acaba de cobrar). */
export function planCompensacion(tramos: SaldoTraslado[], primero?: number): Movimiento[] {
  const vivos = tramos.filter(estaVivo);
  const favor = new Map(vivos.map((t) => [t.id, t.a_favor]));
  const deudores = vivos
    .filter((t) => t.por_cobrar > 0)
    .sort((x, y) => Number(y.id === primero) - Number(x.id === primero));
  const plan: Movimiento[] = [];
  for (const a of deudores) {
    let falta = a.por_cobrar;
    for (const de of vivos) {
      const monto = r2(Math.min(falta, favor.get(de.id) ?? 0));
      if (monto <= 0 || de.moneda !== a.moneda) continue;
      plan.push({ de, a, monto });
      favor.set(de.id, r2(favor.get(de.id)! - monto));
      falta = r2(falta - monto);
    }
  }
  return plan;
}

export function saldoGrupo(tramos: SaldoTraslado[]): SaldoGrupo {
  const cobrado = suma(tramos.map((t) => t.cobrado));
  const por_cobrar = suma(tramos.map((t) => t.por_cobrar));
  const a_favor = suma(tramos.map((t) => t.a_favor));
  const vigente = tramos.some((t) => t.es_venta === 1 && t.estado !== "cancelada");
  let situacion: SaldoGrupo["situacion"];
  if (!vigente) situacion = a_favor > 0 ? "a_favor" : "no_aplica";
  else if (cobrado <= 0) situacion = "por_cobrar";
  else if (por_cobrar > 0) situacion = "parcial";
  else situacion = a_favor > 0 ? "a_favor" : "pagado";
  return {
    moneda: tramos[0]?.moneda ?? "USD",
    total: suma(tramos.map((t) => t.total)),
    cobrado,
    por_cobrar,
    a_favor,
    situacion,
  };
}

/** Lee reservas, pagos confirmados y aplicaciones. `sel`: subconsulta de ids de reserva con un solo parámetro (?1). */
async function leerDinero(db: D1Database, sel: string, valor: unknown) {
  const [f, p, a] = await db.batch([
    db
      .prepare(
        `SELECT id, codigo, grupo_id, tramo_indice, estado, es_venta, estado_pago, fecha_servicio, hora_servicio,
                moneda, monto, monto_reembolsado, monto_retenido
         FROM reserva WHERE id IN (${sel}) ORDER BY COALESCE(tramo_indice, 0), id`,
      )
      .bind(valor),
    db
      .prepare(
        `SELECT id, reserva_id, metodo, origen, referencia, monto FROM pago
         WHERE estado = 'confirmado' AND reserva_id IN (${sel}) ORDER BY id`,
      )
      .bind(valor),
    db
      .prepare(
        `SELECT a.pago_id, a.reserva_id, a.monto FROM pago_aplicacion a JOIN pago p ON p.id = a.pago_id
         WHERE p.estado = 'confirmado' AND p.reserva_id IN (${sel})`,
      )
      .bind(valor),
  ]);
  return {
    filas: f.results as FilaReserva[],
    pagos: p.results as FilaPago[],
    aplicaciones: a.results as FilaAplicacion[],
  };
}

const SEL_RESERVA =
  "SELECT id FROM reserva WHERE id = ?1 OR grupo_id = (SELECT grupo_id FROM reserva WHERE id = ?1)";

export type SaldosReserva = {
  moneda: string;
  tramos: SaldoTraslado[]; // en el orden de tramo_indice
  pagos: FilaPago[]; // confirmados
  reparto: Map<number, Map<number, number>>; // pago → traslado → monto
};

/** Los saldos de todos los traslados de la reserva a la que pertenece `reservaId`. */
export async function saldosReserva(db: D1Database, reservaId: number): Promise<SaldosReserva | null> {
  const d = await leerDinero(db, SEL_RESERVA, reservaId);
  const base = d.filas.find((f) => f.id === reservaId);
  if (!base) return null;
  const tramos = calcularSaldos(d.filas, d.pagos, d.aplicaciones);
  return {
    moneda: base.moneda,
    tramos,
    pagos: d.pagos,
    reparto: repartoPorPago(d.pagos, d.aplicaciones, tramos),
  };
}

/** Total, cobrado (neto), por cobrar y a favor del cliente de UN traslado. */
export async function saldoTraslado(db: D1Database, reservaId: number): Promise<SaldoTraslado | null> {
  const s = await saldosReserva(db, reservaId);
  return s?.tramos.find((t) => t.id === reservaId) ?? null;
}

/** Saldo de varias reservas (grupos) en una sola lectura, para la lista del panel. */
export async function saldosDeGrupos(db: D1Database, grupos: number[]): Promise<Map<number, SaldoGrupo>> {
  const salida = new Map<number, SaldoGrupo>();
  if (!grupos.length) return salida;
  const d = await leerDinero(
    db,
    "SELECT id FROM reserva WHERE grupo_id IN (SELECT value FROM json_each(?1))",
    JSON.stringify(grupos),
  );
  const grupoDe = new Map(d.filas.map((f) => [f.id, f.grupo_id]));
  for (const g of grupos) {
    const suyo = (x: { reserva_id: number }) => grupoDe.get(x.reserva_id) === g;
    const filas = d.filas.filter((f) => f.grupo_id === g);
    salida.set(g, saldoGrupo(calcularSaldos(filas, d.pagos.filter(suyo), d.aplicaciones.filter(suyo))));
  }
  return salida;
}

export type ResumenPagos = {
  moneda: string;
  total: number; // traslados no cancelados
  pagado: number; // cobros confirmados de todos los traslados
  reembolsado: number;
  retenido: number; // cobrado de traslados cancelados que no se devolvió
  saldo: number; // neto: por_cobrar − a_favor. Para saber si alguien debe, usa por_cobrar
  por_cobrar: number;
  a_favor: number;
  sugerido: number; // lo que el cliente debe en realidad (ya descontado lo que otros traslados tienen a favor)
  compensable: number; // lo que se puede compensar ahora: solo cuando no queda nada que cobrar
  ids: number[]; // traslados de la reserva
};

export function resumir(s: SaldosReserva): ResumenPagos {
  const g = saldoGrupo(s.tramos);
  const sugerido = sugeridoGrupo(s.tramos);
  return {
    moneda: s.moneda,
    total: g.total,
    pagado: suma(s.pagos.map((p) => Number(p.monto))),
    reembolsado: suma(s.tramos.map((t) => t.reembolsado)),
    retenido: suma(s.tramos.map((t) => t.retenido)),
    saldo: r2(g.por_cobrar - g.a_favor),
    por_cobrar: g.por_cobrar,
    a_favor: g.a_favor,
    sugerido,
    compensable: sugerido > 0 ? 0 : suma(planCompensacion(s.tramos).map((m) => m.monto)),
    ids: s.tramos.map((t) => t.id),
  };
}

export async function resumenPagos(db: D1Database, reservaId: number): Promise<ResumenPagos | null> {
  const s = await saldosReserva(db, reservaId);
  return s && resumir(s);
}

// ── Asignar un pago a los traslados que cubre ──

export type Aplicacion = { codigo: string; monto: number };

/**
 * Decide qué cubre un pago EN ESTE MOMENTO. Con `destino` (código), todo va a ese traslado. Si no, se reparte
 * entre los vigentes en proporción a lo que cada uno debe; lo que exceda queda en el último.
 * Sin traslados vigentes (por ejemplo, se pagó un enlace ya cancelado) queda en `ancla`, el traslado del pago.
 */
export function repartirPago(
  tramos: Pick<SaldoTraslado, "codigo" | "estado" | "por_cobrar">[],
  monto: number,
  o: { ancla: string; destino?: string | null },
): Aplicacion[] {
  if (o.destino) return [{ codigo: o.destino, monto: r2(monto) }];
  const vivos = tramos.filter((t) => t.estado !== "cancelada");
  if (!vivos.length) return [{ codigo: o.ancla, monto: r2(monto) }];
  const pesos = vivos.map((t) => t.por_cobrar);
  const debe = suma(pesos);
  const partes = repartir(Math.min(monto, debe), pesos);
  const ultimo = partes.length - 1;
  partes[ultimo] = r2(partes[ultimo] + Math.max(0, r2(monto - debe)));
  return vivos.map((t, i) => ({ codigo: t.codigo, monto: partes[i] })).filter((a) => a.monto > 0);
}

/**
 * Guarda el reparto. Va en el MISMO batch que el pago: o se guardan los dos o ninguno.
 * `pagoId` null = el pago que se acaba de insertar en ese batch. Si el pago ya tiene reparto, no hace nada.
 */
export const guardarAplicaciones = (db: D1Database, pagoId: number | null, aplicaciones: Aplicacion[]) =>
  db
    .prepare(
      `INSERT INTO pago_aplicacion (pago_id, reserva_id, monto)
       SELECT p.id, r.id, json_extract(j.value, '$.monto')
       FROM json_each(?2) j
       JOIN reserva r ON r.codigo = json_extract(j.value, '$.codigo')
       JOIN pago p ON p.id = COALESCE(?1, (SELECT MAX(id) FROM pago))
       WHERE NOT EXISTS (SELECT 1 FROM pago_aplicacion WHERE pago_id = COALESCE(?1, (SELECT MAX(id) FROM pago)))`,
    )
    .bind(pagoId, JSON.stringify(aplicaciones));

/** "LT-1-1: 40 · LT-1-2: 60", para el historial. Vacío si todo fue a un solo traslado. */
export const textoReparto = (a: Aplicacion[]) =>
  a.length > 1 ? a.map((x) => `${x.codigo}: ${x.monto}`).join(" · ") : "";

/** Qué parte de cada pago confirmado cubre a cada traslado: pago → traslado → monto. Incluye los que no tienen reparto guardado. */
function repartoPorPago(
  pagos: FilaPago[],
  aplicaciones: FilaAplicacion[],
  tramos: SaldoTraslado[],
): Map<number, Map<number, number>> {
  const reparto = new Map(pagos.map((p) => [p.id, new Map<number, number>()]));
  for (const a of aplicaciones) reparto.get(a.pago_id)!.set(a.reserva_id, Number(a.monto));
  const implicito = new Map(tramos.map((t) => [t.id, t.aplicado]));
  for (const m of reparto.values())
    for (const [id, n] of m) implicito.set(id, r2((implicito.get(id) ?? 0) - n));
  const propio = (p: FilaPago) => ["web", "migracion"].includes(p.origen);
  for (const p of [...pagos].sort((x, y) => Number(propio(y)) - Number(propio(x)))) {
    const m = reparto.get(p.id)!;
    let resto = r2(Number(p.monto) - suma([...m.values()]));
    for (const id of propio(p) ? [p.reserva_id] : [...implicito.keys()]) {
      const n = r2(Math.min(resto, implicito.get(id) ?? 0));
      if (n <= 0) continue;
      m.set(id, r2((m.get(id) ?? 0) + n));
      implicito.set(id, r2(implicito.get(id)! - n));
      resto = r2(resto - n);
    }
  }
  return reparto;
}

export const textoCompensacion = (m: Movimiento) =>
  `$${m.monto.toFixed(2)} ${m.a.moneda} de ${m.de.codigo} a ${m.a.codigo}`;

/**
 * Pasa lo cobrado de más en un traslado vivo a otro vivo que todavía debe, cambiando el reparto de los pagos
 * (la suma de cada pago no cambia). Deja el evento en los dos traslados. Quien la llame debe recalcular el estado
 * de pago y registrar la actividad. Si no hay nada que compensar no escribe nada.
 */
export async function compensar(
  db: D1Database,
  reservaId: number,
  usuarioId: number | null,
  primero?: number,
): Promise<Movimiento[]> {
  const d = await leerDinero(db, SEL_RESERVA, reservaId);
  const tramos = calcularSaldos(d.filas, d.pagos, d.aplicaciones);
  const plan = planCompensacion(tramos, primero);
  if (!plan.length) return [];

  const reparto = repartoPorPago(d.pagos, d.aplicaciones, tramos);
  const guardado = new Map(d.pagos.map((p) => [p.id, 0]));
  for (const a of d.aplicaciones) guardado.set(a.pago_id, r2(guardado.get(a.pago_id)! + Number(a.monto)));
  // Los pagos sin reparto guardado se fijan tal como se leen hoy; si no, se moverían al cambiar los demás.
  const tocados = new Set(
    d.pagos.filter((p) => suma([...reparto.get(p.id)!.values()]) > guardado.get(p.id)!).map((p) => p.id),
  );
  const sumar = (pago: number, reserva: number, n: number) => {
    const m = reparto.get(pago)!;
    m.set(reserva, r2((m.get(reserva) ?? 0) + n));
    tocados.add(pago);
  };
  // Se toman primero los cobros manuales: así un pago por enlace sigue ligado, si se puede, a un solo traslado.
  const orden = [...d.pagos].sort(
    (x, y) => Number(y.origen === "manual") - Number(x.origen === "manual") || y.id - x.id,
  );
  for (const m of plan) {
    let falta = m.monto;
    for (const p of orden) {
      const n = r2(Math.min(falta, reparto.get(p.id)!.get(m.de.id) ?? 0));
      if (n <= 0) continue;
      sumar(p.id, m.de.id, -n);
      sumar(p.id, m.a.id, n);
      falta = r2(falta - n);
    }
  }
  await db.batch([
    ...[...tocados].flatMap((pago) => [
      db.prepare("DELETE FROM pago_aplicacion WHERE pago_id = ?").bind(pago),
      db
        .prepare(
          `INSERT INTO pago_aplicacion (pago_id, reserva_id, monto)
           SELECT ?1, json_extract(value, '$[0]'), json_extract(value, '$[1]') FROM json_each(?2)`,
        )
        .bind(pago, JSON.stringify([...reparto.get(pago)!].filter(([, n]) => n > 0))),
    ]),
    ...plan.flatMap((m) =>
      [m.de.id, m.a.id].map((id) =>
        db
          .prepare(
            "INSERT INTO reserva_evento (reserva_id, usuario_id, tipo, detalle) VALUES (?, ?, 'editada', ?)",
          )
          .bind(
            id,
            usuarioId,
            JSON.stringify({ "Compensación entre traslados": { antes: "—", despues: textoCompensacion(m) } }),
          ),
      ),
    ),
  ]);
  return plan;
}

// ── estado_pago ──

function estadoPagoDe(t: SaldoTraslado): string {
  if (t.es_venta !== 1) return t.estado_pago;
  // Un cancelado conserva su estado, salvo que se le haya devuelto dinero.
  if (t.estado === "cancelada") return t.reembolsado > 0 ? "reembolsado" : t.estado_pago;
  if (t.cobrado > 0) return t.por_cobrar > 0 ? "pendiente" : "pagado";
  if (t.reembolsado > 0) return "reembolsado";
  return t.estado_pago === "fallido" ? "fallido" : "pendiente";
}

/**
 * Pone el `estado_pago` que corresponde en CADA traslado de la reserva y lo deja en el historial.
 * Toda ruta que cambie dinero (pago, anulación, reembolso, cancelación, monto…) debe llamarla al final.
 */
export async function recalcularEstadoPago(
  db: D1Database,
  reservaId: number,
  usuarioId: number | null,
): Promise<{ id: number; antes: string; despues: string }[]> {
  const s = await saldosReserva(db, reservaId);
  const cambios = (s?.tramos ?? [])
    .map((t) => ({ id: t.id, antes: t.estado_pago, despues: estadoPagoDe(t) }))
    .filter((c) => c.antes !== c.despues);
  if (cambios.length)
    await db.batch(
      cambios.flatMap((c) => [
        db
          .prepare("UPDATE reserva SET estado_pago = ?, updated_at = datetime('now') WHERE id = ?")
          .bind(c.despues, c.id),
        db
          .prepare(
            "INSERT INTO reserva_evento (reserva_id, usuario_id, tipo, detalle) VALUES (?, ?, 'estado', ?)",
          )
          .bind(c.id, usuarioId, JSON.stringify({ estado_pago: { antes: c.antes, despues: c.despues } })),
      ]),
    );
  return cambios;
}

/** Lo pagado en línea (Stripe/PayPal) de un traslado. null = no hay cobros en línea registrados. */
export async function pagadoEnLinea(db: D1Database, reservaId: number): Promise<number | null> {
  const f = await db
    .prepare(
      `SELECT COUNT(*) AS c, COALESCE(SUM(monto), 0) AS n FROM pago
       WHERE reserva_id = ? AND estado = 'confirmado' AND metodo IN ('stripe','paypal')`,
    )
    .bind(reservaId)
    .first<{ c: number; n: number }>();
  return f && f.c > 0 ? r2(f.n) : null;
}

export const CONCEPTOS = ["total", "anticipo", "saldo", "diferencia", "otro"] as const;
export type Concepto = (typeof CONCEPTOS)[number];
type TipoPago = "total" | "anticipo" | "saldo" | "extra";
/** `tipo` es la columna anterior a `concepto`; se conserva para no reconstruir la tabla. */
export const tipoDeConcepto = (c: Concepto): TipoPago =>
  c === "otro" ? "extra" : c === "diferencia" ? "saldo" : c;

export type Cobro = {
  metodo: "efectivo" | "terminal" | "transferencia";
  concepto: Concepto;
  tipo: TipoPago;
  proveedor: "stripe" | "otro" | null;
  monto: number; // equivalente en la moneda de la reserva
  monto_recibido: number;
  moneda_recibida: string;
  referencia: string | null;
  nota: string | null;
};

/** Valida el cuerpo de un cobro manual y calcula el equivalente en la moneda de la reserva. */
export function normalizarCobro(
  b: Record<string, unknown>,
  ctx: { moneda: string; saldo: number; pagado: number },
): { ok: true; v: Cobro } | { ok: false; error: string } {
  const falla = (error: string) => ({ ok: false as const, error });
  const metodo = String(b.metodo ?? "");
  if (!["efectivo", "terminal", "transferencia"].includes(metodo))
    return falla("metodo: efectivo, terminal o transferencia");
  const monedaRec = String(b.moneda_recibida ?? ctx.moneda).toUpperCase();
  if (!MONEDAS.includes(monedaRec)) return falla("moneda_recibida: USD, MXN o CAD");
  const recibido = Number(b.monto_recibido);
  if (!(recibido > 0) || recibido > 10_000_000) return falla("monto_recibido: indica un monto mayor a 0");

  let monto: number;
  if (monedaRec === ctx.moneda) monto = r2(recibido);
  else {
    const calculado = convertir(recibido, monedaRec, ctx.moneda);
    const indicado = b.monto === undefined || b.monto === null || b.monto === "" ? NaN : Number(b.monto);
    monto = Number.isFinite(indicado) && indicado > 0 ? r2(indicado) : calculado;
    // Protección contra un tipo de cambio mal escrito: más de 25 % de diferencia con Configuración.
    if (calculado > 0 && Math.abs(monto / calculado - 1) > 0.25)
      return falla(
        `El equivalente (${monto} ${ctx.moneda}) no coincide con el tipo de cambio de Configuración (≈ ${calculado} ${ctx.moneda}). Revísalo.`,
      );
  }
  if (!(monto > 0)) return falla("monto: inválido");
  if (monto > ctx.saldo + 0.5)
    return falla(
      `El cobro (${monto} ${ctx.moneda}) excede el saldo pendiente (${r2(ctx.saldo)} ${ctx.moneda}). Registra solo el saldo y anota la diferencia.`,
    );

  if (b.concepto && !CONCEPTOS.includes(b.concepto as Concepto))
    return falla(`concepto: ${CONCEPTOS.join(", ")}`);
  const pedido = b.concepto || (b.tipo === "extra" ? "otro" : b.tipo);
  const concepto: Concepto = CONCEPTOS.includes(pedido as Concepto)
    ? (pedido as Concepto)
    : ctx.pagado > 0
      ? "saldo"
      : monto >= ctx.saldo - 0.01
        ? "total"
        : "anticipo";
  return {
    ok: true,
    v: {
      metodo: metodo as Cobro["metodo"],
      concepto,
      tipo: tipoDeConcepto(concepto),
      proveedor: metodo === "terminal" ? (b.proveedor === "stripe" ? "stripe" : "otro") : null,
      monto,
      monto_recibido: r2(recibido),
      moneda_recibida: monedaRec,
      referencia: String(b.referencia ?? "").trim().slice(0, 60) || null,
      nota: String(b.nota ?? "").trim().slice(0, 200) || null,
    },
  };
}