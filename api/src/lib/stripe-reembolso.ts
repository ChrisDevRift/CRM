// api/src/lib/stripe-reembolso.ts
// Pide al worker de pagos que haga un reembolso en Stripe. Si falla, el CRM no cambia nada.
import type { Bindings } from "../types";

type Resultado =
  | { ok: true; refund_id: string; monto: number; moneda: string }
  | { ok: false; error: string };

export async function reembolsarEnStripe(
  env: Bindings,
  p: { referencia: string; monto: number; codigo: string; clave: string; concepto?: string },
): Promise<Resultado> {
  const base = (env.PAYMENTS_WORKER_URL || "").replace(/\/+$/, "");
  if (!base || !env.CRM_API_TOKEN)
    return { ok: false, error: "El reembolso por Stripe no está configurado" };
  try {
    const res = await fetch(`${base}/stripe/reembolso`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${env.CRM_API_TOKEN}`,
      },
      body: JSON.stringify(p),
      signal: AbortSignal.timeout(20000),
    });
    const d = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      error?: string;
      detalle?: string;
      refund_id?: string;
      monto?: number;
      moneda?: string;
      disponible?: number;
    };
    if (res.ok && d.ok && d.refund_id)
      return {
        ok: true,
        refund_id: d.refund_id,
        monto: d.monto ?? p.monto,
        moneda: d.moneda ?? "",
      };
    const msg: Record<string, string> = {
      excede: `Stripe solo permite reembolsar hasta ${d.disponible ?? "?"} ${d.moneda ?? ""} de ese cobro`,
      sin_cobro: "Stripe no encontró un cobro pagado para esta reserva",
      no_coincide: "El cobro de Stripe no corresponde a esta reserva",
      stripe: `Stripe respondió: ${d.detalle ?? "error"}`,
      unauthorized: "El token entre el CRM y el worker de pagos no coincide",
    };
    return {
      ok: false,
      error: `${msg[d.error ?? ""] ?? "No se pudo reembolsar"}. No se hizo ningún cambio.`,
    };
  } catch {
    return {
      ok: false,
      error:
        "No se pudo contactar al worker de pagos. No se hizo ningún cambio.",
    };
  }
}
export async function enlaceStripe(
  env: Bindings,
  referencia: string,
): Promise<string | null> {
  const base = (env.PAYMENTS_WORKER_URL || "").replace(/\/+$/, "");
  if (!base || !env.CRM_API_TOKEN) return null;
  try {
    const res = await fetch(`${base}/stripe/cobro`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${env.CRM_API_TOKEN}`,
      },
      body: JSON.stringify({ referencia }),
      signal: AbortSignal.timeout(10000),
    });
    const d = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      payment_intent?: string;
      livemode?: boolean;
    };
    if (!res.ok || !d.ok || !d.payment_intent) return null;
    return `https://dashboard.stripe.com/${d.livemode ? "" : "test/"}payments/${d.payment_intent}`;
  } catch {
    return null;
  }
}
type Enlace = { ok: true; url: string; sesion: string } | { ok: false; error: string };

/** Los mensajes de Stripe pueden traer parte de una clave: se quita antes de mostrarlos. */
const sinClaves = (t: string) => t.replace(/\b(sk|rk|pk|whsec)_[^\s,;"']+/g, "[clave oculta]").slice(0, 200);

export async function crearEnlaceStripe(
  env: Bindings,
  p: { pagoId: number; codigo: string; monto: number; moneda: string; email?: string | null; idioma?: string | null; horas: number; concepto?: string },
): Promise<Enlace> {
  const base = (env.PAYMENTS_WORKER_URL || "").replace(/\/+$/, "");
  if (!base || !env.CRM_API_TOKEN)
    return { ok: false, error: "El cobro con Stripe no está configurado en el CRM" };
  try {
    const res = await fetch(`${base}/stripe/enlace`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${env.CRM_API_TOKEN}` },
      body: JSON.stringify(p),
      signal: AbortSignal.timeout(15000),
    });
    const d = (await res.json().catch(() => ({}))) as { ok?: boolean; url?: string; sesion?: string; error?: string; detalle?: string };
    if (res.ok && d.ok && d.url && d.sesion) return { ok: true, url: d.url, sesion: d.sesion };
    const motivo: Record<string, string> = {
      config: "El cobro con Stripe no está configurado en el worker de pagos",
      unauthorized: "El token entre el CRM y el worker de pagos no coincide",
      datos: "El worker de pagos no aceptó los datos del enlace",
      stripe:
        d.detalle === "sin respuesta"
          ? "Stripe no respondió. Intenta de nuevo en un momento"
          : `Stripe rechazó el enlace: ${sinClaves(d.detalle ?? "sin detalle")}`,
    };
    return { ok: false, error: motivo[d.error ?? ""] ?? `El worker de pagos respondió con error ${res.status}` };
  } catch {
    return { ok: false, error: "El worker de pagos no respondió. Intenta de nuevo en un momento" };
  }
}

type Sesion = { sesion: string; pi: string | null; monto: number; moneda: string };

/** Busca una sesión entre las que Stripe da por pagadas. `pagada` null = Stripe no la tiene como pagada. */
export async function buscarSesionPagada(
  env: Bindings,
  sesion: string,
  dias: number,
): Promise<{ ok: true; pagada: Sesion | null } | { ok: false; error: string }> {
  const base = (env.PAYMENTS_WORKER_URL || "").replace(/\/+$/, "");
  if (!base || !env.CRM_API_TOKEN)
    return { ok: false, error: "El cobro con Stripe no está configurado en el CRM" };
  try {
    const res = await fetch(`${base}/stripe/sesiones?dias=${dias}`, {
      headers: { Authorization: `Bearer ${env.CRM_API_TOKEN}` },
      signal: AbortSignal.timeout(25000),
    });
    if (!res.ok) return { ok: false, error: `No se pudo consultar a Stripe (error ${res.status})` };
    const d = (await res.json()) as { truncado?: boolean; sesiones: Sesion[] };
    const pagada = d.sesiones.find((s) => s.sesion === sesion) ?? null;
    if (!pagada && d.truncado)
      return {
        ok: false,
        error: "Hay demasiados cobros recientes para confirmarlo desde aquí. Revísalo en Stripe.",
      };
    return { ok: true, pagada };
  } catch {
    return { ok: false, error: "El worker de pagos no respondió. Intenta de nuevo en un momento" };
  }
}

export async function expirarEnlaceStripe(
  env: Bindings,
  sesion: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const base = (env.PAYMENTS_WORKER_URL || "").replace(/\/+$/, "");
  if (!base || !env.CRM_API_TOKEN) return { ok: false, error: "El enlace de pago no está configurado" };
  try {
    const res = await fetch(`${base}/stripe/enlace/expirar`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${env.CRM_API_TOKEN}` },
      body: JSON.stringify({ sesion }),
      signal: AbortSignal.timeout(10000),
    });
    if (res.ok) return { ok: true };
    return { ok: false, error: "No se pudo cancelar: el enlace ya se pagó o ya venció. Recarga la página." };
  } catch {
    return { ok: false, error: "No se pudo contactar al worker de pagos" };
  }
}