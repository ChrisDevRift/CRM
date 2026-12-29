// api/src/lib/stripe-reembolso.ts
// Pide al worker de pagos que haga un reembolso en Stripe. Si falla, el CRM no cambia nada.
import type { Bindings } from "../types";

type Resultado =
  | { ok: true; refund_id: string; monto: number; moneda: string }
  | { ok: false; error: string };

export async function reembolsarEnStripe(
  env: Bindings,
  p: { referencia: string; monto: number; codigo: string; clave: string },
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

export async function crearEnlaceStripe(
  env: Bindings,
  p: { pagoId: number; codigo: string; monto: number; moneda: string; email?: string | null; idioma?: string | null; horas: number },
): Promise<Enlace> {
  const base = (env.PAYMENTS_WORKER_URL || "").replace(/\/+$/, "");
  if (!base || !env.CRM_API_TOKEN) return { ok: false, error: "El enlace de pago no está configurado" };
  try {
    const res = await fetch(`${base}/stripe/enlace`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${env.CRM_API_TOKEN}` },
      body: JSON.stringify(p),
      signal: AbortSignal.timeout(15000),
    });
    const d = (await res.json().catch(() => ({}))) as { ok?: boolean; url?: string; sesion?: string; error?: string; detalle?: string };
    if (res.ok && d.ok && d.url && d.sesion) return { ok: true, url: d.url, sesion: d.sesion };
    return { ok: false, error: `No se pudo crear el enlace${d.detalle ? `: ${d.detalle}` : ""}` };
  } catch {
    return { ok: false, error: "No se pudo contactar al worker de pagos" };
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