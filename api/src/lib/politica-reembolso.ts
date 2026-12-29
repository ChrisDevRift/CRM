// api/src/lib/politica-reembolso.ts
// Política de reembolsos de los Términos y Condiciones (porcentaje y plazo configurables).
import { cfgNum } from "./config";

// La fecha y hora del servicio son hora de Cancún (UTC-5 fijo, como en el resto del CRM).
function horasParaServicio(fecha: string, hora: string | null): number {
  const h = /^\d{2}:\d{2}$/.test(hora ?? "") ? hora : "00:00";
  const t = Date.parse(`${fecha}T${h}:00-05:00`);
  return Number.isFinite(t) ? (t - Date.now()) / 3_600_000 : NaN;
}

export function politicaReembolso(fecha: string, hora: string | null) {
  const pct = cfgNum("reembolso.porcentaje");
  const horasMin = cfgNum("reembolso.horas_minimas");
  const horas = horasParaServicio(fecha, hora);
  return {
    pct,
    horas_min: horasMin,
    horas_restantes: Number.isFinite(horas) ? Math.round(horas * 10) / 10 : null,
    // "Más de 24 horas de anticipación". Sin fecha válida no se bloquea.
    aplica: Number.isFinite(horas) ? horas > horasMin : true,
  };
}

export const montoPolitica = (pagado: number, pct: number) =>
  Math.round(pagado * pct) / 100;