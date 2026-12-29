// api/src/lib/telegram-reserva.ts
// Aviso de reserva nueva. Mismo formato que _detalleReservaHTML del worker, armado con datos del CRM.
import { escHtml } from "./telegram";
import { textoBebidas, textoSillas, type ExtrasFila } from "./extras";
import { diaCancun, hora12, unir, type Vis } from "./telegram-comandos";

export type TramoAviso = ExtrasFila & {
  codigo: string;
  origen: string;
  destino: string;
  fecha_servicio: string;
  hora_servicio: string | null;
  fecha_regreso: string | null;
  hora_regreso: string | null;
  vuelo: string | null;
  vuelo_regreso: string | null;
  tipo_viaje: string;
  pasajeros: number;
  vehiculos: number | null;
  vehiculo: string | null;
  paradas_ida: number;
  paradas_regreso: number;
  notas_cliente: string | null;
  monto: number;
  moneda: string;
  precio_servicio: number | null;
  cupon_codigo: string | null;
  metodo_pago: string | null;
  estado_pago: string;
  nombre: string;
  telefono: string | null;
  email: string | null;
};

const SEP = "━━━━━━━━━━━━━━";
const e = escHtml;
const corto = (s: string) => e(String(s || "").split(",")[0].trim().slice(0, 70));
const dinero = (n: number, m: string) => `$${Math.round(n * 100) / 100} ${m}`;
const TIPO: Record<string, string> = {
  one_way: "SENCILLO",
  round_trip: "REDONDO",
  custom: "PERSONALIZADO",
};

// "2026-12-03" → "jue 3 dic 2026"
function fechaTg(iso: string | null): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso ?? "");
  if (!m) return iso ?? "N/A";
  try {
    return new Intl.DateTimeFormat("es-MX", {
      weekday: "short",
      day: "numeric",
      month: "short",
      year: "numeric",
      timeZone: "UTC",
    })
      .format(new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])))
      .replace(/\./g, "")
      .replace(/,/g, "")
      .replace(/ de /g, " ");
  } catch {
    return iso ?? "N/A";
  }
}
const paradasTg = (n: number) =>
  n > 0 ? ` · 🛑 ${n} ${n === 1 ? "parada" : "paradas"} (20 min c/u)` : "";
const extrasTg = (t: TramoAviso) => [
  ...(textoSillas(t) ? [`🧒 ${e(textoSillas(t))}`] : []),
  ...(textoBebidas(t) ? [`🥤 ${e(textoBebidas(t))}`] : []),
];
const vehiculoTxt = (t: TramoAviso) =>
  `${(t.vehiculos ?? 1) > 1 ? t.vehiculos + " × " : ""}${t.vehiculo ?? "—"}`;

// En cada traslado, notas_cliente = nota general + " | " + nota del traslado.
// Lo común a todos va una sola vez al final; lo propio de cada uno, en su traslado.
function separarNotas(filas: TramoAviso[]): { general: string; propias: string[] } {
  const partes = filas.map((f) =>
    (f.notas_cliente ?? "").split(" | ").map((s) => s.trim()).filter(Boolean),
  );
  let n = 0;
  while (
    partes.length > 1 &&
    partes.every((p) => p.length > n && p[n] === partes[0][n])
  )
    n++;
  if (partes.length === 1) return { general: partes[0].join(" · "), propias: [""] };
  return {
    general: partes[0].slice(0, n).join(" · "),
    propias: partes.map((p) => p.slice(n).join(" · ")),
  };
}

function pagoTxt(filas: TramoAviso[]): string {
  const p = filas[0];
  if (p.metodo_pago === "efectivo") return "Efectivo · pago al llegar";
  const pagada = filas.every((f) => f.estado_pago === "pagado");
  const metodo =
    p.metodo_pago === "stripe"
      ? "Stripe"
      : p.metodo_pago === "paypal"
        ? "PayPal"
        : (p.metodo_pago ?? "Pago");
  return pagada ? `${metodo} ✅ Pagado en línea` : `${metodo} · pendiente de cobro`;
}

export function avisoReservaHtml(
  filas: TramoAviso[],
  codigo: string,
  vis: Vis & { dinero: boolean },
): string {
  const p = filas[0];
  const multi = filas.length > 1;
  const hoy = diaCancun(0);
  const esHoy = filas.some(
    (f) => f.fecha_servicio === hoy || f.fecha_regreso === hoy,
  );
  const L: string[] = [
    esHoy ? "🚨 <b>RESERVA PARA HOY</b> 🚨" : "✅ <b>NUEVA RESERVA</b>",
    "",
    `🔖 <code>${e(codigo)}</code>`,
    `👤 <b>${e(p.nombre)}</b>`,
  ];
  if (!multi) L.push(`👥 ${p.pasajeros} pax`);
  if (vis.telefono && p.telefono) L.push(`📞 ${e(p.telefono)}`);
  if (vis.telefono && p.email) L.push(`✉️ ${e(p.email)}`);
  L.push("");

  const notas = separarNotas(filas);
  if (multi) {
    L.push(`🔀 <b>Multi-Route</b> · ${filas.length} traslados`);
    filas.forEach((t, i) => {
      L.push(SEP);
      L.push(`<b>${i + 1}. ${corto(t.origen)} → ${corto(t.destino)}</b>`);
      L.push(
        `📅 ${t.fecha_servicio === hoy ? "<b>HOY</b> " : ""}${e(fechaTg(t.fecha_servicio))} · ${e(hora12(t.hora_servicio) || "—")}`,
      );
      L.push(
        `🚘 ${e(vehiculoTxt(t))} · ${t.pasajeros} pax${paradasTg(t.paradas_ida)}`,
        ...extrasTg(t),
      );
      if (t.vuelo) L.push(`✈️ ${e(t.vuelo)}`);
      if (vis.dinero) L.push(`💵 ${e(dinero(t.monto, t.moneda))}`);
      if (notas.propias[i]) L.push(`📝 ${e(notas.propias[i])}`);
      L.push(
        `<blockquote expandable>📍 ${e(t.origen)}\n🏁 ${e(t.destino)}</blockquote>`,
      );
    });
  } else {
    L.push(`🚐 <b>${e(TIPO[p.tipo_viaje] ?? p.tipo_viaje)}</b>`);
    L.push(`<b>${corto(p.origen)} → ${corto(p.destino)}</b>`);
    L.push(
      `<blockquote expandable>📍 ${e(p.origen)}\n🏁 ${e(p.destino)}</blockquote>`,
    );
    L.push(SEP);
    L.push(
      `🛫 <b>Ida:</b> ${p.fecha_servicio === hoy ? "<b>HOY</b> " : ""}${e(fechaTg(p.fecha_servicio))} · ${e(hora12(p.hora_servicio) || "—")}`,
    );
    if (p.vuelo) L.push(`✈️ ${e(p.vuelo)}`);
    if (p.paradas_ida > 0)
      L.push(`🛑 ${p.paradas_ida} ${p.paradas_ida === 1 ? "parada" : "paradas"} (20 min c/u)`);
    if (p.fecha_regreso) {
      L.push(
        `🛬 <b>Regreso:</b> ${e(fechaTg(p.fecha_regreso))} · ${e(hora12(p.hora_regreso) || "—")}`,
      );
      if (p.vuelo_regreso) L.push(`✈️ ${e(p.vuelo_regreso)}`);
      if (p.paradas_regreso > 0)
        L.push(`🛑 ${p.paradas_regreso} ${p.paradas_regreso === 1 ? "parada" : "paradas"} (20 min c/u)`);
    }
    L.push(`🚘 ${e(vehiculoTxt(p))}`, ...extrasTg(p));
    if (vis.dinero && p.precio_servicio != null && p.precio_servicio + 0.5 < p.monto) {
      L.push(`💵 Servicio: ${e(dinero(p.precio_servicio, p.moneda))}`);
      L.push(`➕ Extras: ${e(dinero(p.monto - p.precio_servicio, p.moneda))}`);
    }
  }

  L.push(SEP);
  if (vis.dinero) {
    const total = filas.reduce((a, f) => a + f.monto, 0);
    L.push(`💰 <b>Total: ${e(dinero(total, p.moneda))}</b>`);
    if (p.cupon_codigo) L.push(`🏷️ Cupón: <code>${e(p.cupon_codigo)}</code>`);
    L.push(`💳 ${e(pagoTxt(filas))}`);
  }
  const general = multi ? notas.general : notas.general;
  if (general) L.push(`📝 ${e(general)}`);
  return unir(L);
}