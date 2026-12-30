// panel/src/lib/enlace-pago.ts
// Enlaces de pago de Stripe: la ventana que los muestra y el botón que genera el de la diferencia. Lo usan el detalle
// y Editar reserva. La API decide si se puede y por cuánto. Todo el texto entra por textContent.
import { API_URL } from "./api";
import { formatearMonto } from "./labels";
import type { Saldo } from "./saldo";

/** Lo que devuelven POST /reservas/:id/pagos/enlace y /enlace-diferencia. */
export type Enlace = {
  id: number;
  url: string;
  concepto: string;
  codigo: string;
  monto: number;
  moneda: string;
  vence: string;
  aviso?: string | null;
};

/** Un pago de GET /reservas/:id/pagos (solo lo que se usa aquí). */
type PagoEnlace = {
  id: number;
  reserva_id: number;
  codigo: string;
  origen: string;
  estado: string;
  concepto: string | null;
  concepto_enlace?: string;
  monto: number;
  moneda: string;
  enlace: string | null;
  vence: string | null;
};

export const cuandoVence = (iso: string) =>
  new Date(iso).toLocaleString("es-MX", {
    timeZone: "America/Cancun",
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });

export const enlaceDePago = (p: PagoEnlace): Enlace => ({
  id: p.id,
  url: p.enlace ?? "",
  concepto: p.concepto_enlace ?? `Pago de la reserva ${p.codigo}`,
  codigo: p.codigo,
  monto: p.monto,
  moneda: p.moneda,
  vence: p.vence ?? "",
});

export async function pedir(metodo: string, ruta: string, cuerpo?: unknown) {
  const res = await fetch(`${API_URL}${ruta}`, {
    method: metodo,
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo),
  }).catch(() => null);
  if (res && res.status === 401) window.location.href = "/login";
  const data = res ? await res.json().catch(() => ({})) : { error: "Sin conexión. Intenta de nuevo." };
  return { ok: !!res && res.ok, data };
}

/** Pide confirmación y cancela. Devuelve true si el enlace quedó cancelado. */
export async function cancelarEnlace(reservaId: number | string, pagoId: number): Promise<boolean> {
  if (!confirm("¿Cancelar este enlace? El cliente ya no podrá usarlo.")) return false;
  const { ok, data } = await pedir("POST", `/reservas/${reservaId}/pagos/${pagoId}/cancelar-enlace`, {});
  if (!ok) alert(data.error ?? "No se pudo cancelar el enlace.");
  return ok;
}

const ESTILO_ID = "ltr-enlace-estilo";
function asegurarEstilo() {
  if (document.getElementById(ESTILO_ID)) return;
  const s = document.createElement("style");
  s.id = ESTILO_ID;
  s.textContent = `
    .ltr-enlace { background: var(--surface); color: var(--text); border: 1px solid var(--border);
      border-radius: calc(var(--radius) * 2); width: min(480px, calc(100vw - 32px)); padding: 0;
      margin: auto; box-shadow: 0 18px 48px rgba(0, 0, 0, 0.35); }
    .ltr-enlace::backdrop { background: rgba(0, 0, 0, 0.45); }
    .ltr-enlace__caja { padding: 24px; }
    .ltr-enlace h2 { font-size: 1.1rem; font-weight: 600; margin: 0 0 14px; }
    .ltr-enlace dl { display: grid; grid-template-columns: auto 1fr; gap: 6px 14px; margin: 0 0 16px; font-size: 0.9rem; }
    .ltr-enlace dt { color: var(--text-muted); }
    .ltr-enlace dd { margin: 0; text-align: right; overflow-wrap: anywhere; }
    .ltr-enlace dd.monto { font-weight: 600; font-size: 1.05rem; }
    .ltr-enlace input { width: 100%; box-sizing: border-box; padding: 10px 12px; border: 1px solid var(--border);
      border-radius: var(--radius); background: var(--bg); color: var(--text); font: inherit; font-size: 0.85rem; }
    .ltr-enlace__aviso { font-size: 0.86rem; margin: 12px 0 0; padding: 10px 12px; border: 1px solid var(--border);
      border-radius: var(--radius); }
    .ltr-enlace__botones { display: flex; gap: 10px; flex-wrap: wrap; margin-top: 18px; }
    .ltr-enlace__btn, .ltr-enlace-saldo button { border-radius: var(--radius); padding: 10px 16px; font-size: 0.88rem;
      font-weight: 600; cursor: pointer; font-family: var(--font-body); background: transparent; color: var(--text);
      border: 1px solid var(--border); }
    .ltr-enlace__btn--principal, .ltr-enlace-saldo button.principal { background: var(--accent);
      color: var(--on-accent); border-color: var(--accent); }
    .ltr-enlace__btn--peligro { color: var(--error); }
    .ltr-enlace-saldo { margin-top: 10px; font-size: 0.86rem; }
    .ltr-enlace-saldo p { margin: 0 0 8px; }
    .ltr-enlace-saldo .fila { display: flex; gap: 8px; flex-wrap: wrap; align-items: end; }
    .ltr-enlace-saldo button { padding: 8px 14px; }
    .ltr-enlace-saldo label { display: grid; gap: 4px; color: var(--text-muted); }
    .ltr-enlace-saldo input { width: 120px; padding: 8px 10px; border: 1px solid var(--border);
      border-radius: var(--radius); background: var(--surface); color: var(--text); font: inherit; }
    .ltr-enlace-saldo .error { color: var(--error); margin: 8px 0 0; }
  `;
  document.head.append(s);
}

const crear = <K extends keyof HTMLElementTagNameMap>(tag: K, texto = "", clase = "") => {
  const x = document.createElement(tag);
  if (texto) x.textContent = texto;
  if (clase) x.className = clase;
  return x;
};

/**
 * Ventana "Enlace de pago". <dialog> modal: el navegador retiene el foco dentro y cierra con Escape.
 * `alCancelar`: se llama después de cancelar el enlace, para volver a cargar la pantalla.
 */
export function abrirVentanaEnlace(e: Enlace, reservaId: number | string, alCancelar: () => void) {
  asegurarEstilo();
  const previo = document.activeElement as HTMLElement | null;
  const dlg = crear("dialog", "", "ltr-enlace");
  dlg.setAttribute("aria-labelledby", "ltr-enlace-titulo");
  const cerrar = () => {
    if (!dlg.isConnected) return;
    dlg.close();
    dlg.remove();
    if (previo?.isConnected) previo.focus();
  };
  const caja = crear("div", "", "ltr-enlace__caja");
  const titulo = crear("h2", "Enlace de pago");
  titulo.id = "ltr-enlace-titulo";

  const datos = crear("dl");
  const dato = (k: string, v: string, clase = "") => datos.append(crear("dt", k), crear("dd", v, clase));
  dato("Concepto", e.concepto);
  dato("Traslado", e.codigo);
  dato("Monto", formatearMonto(e.monto, e.moneda), "monto");
  dato("Vence", `${cuandoVence(e.vence)} (hora de Cancún)`);

  const campo = crear("input");
  campo.type = "text";
  campo.readOnly = true;
  campo.value = e.url;
  campo.setAttribute("aria-label", "Enlace de pago");
  campo.addEventListener("focus", () => campo.select());

  const botones = crear("div", "", "ltr-enlace__botones");
  const boton = (texto: string, clase: string, fn: () => void) => {
    const x = crear("button", texto, `ltr-enlace__btn ${clase}`.trim());
    x.type = "button";
    x.addEventListener("click", fn);
    botones.append(x);
    return x;
  };
  const copiar = boton("Copiar enlace", "ltr-enlace__btn--principal", async () => {
    try {
      await navigator.clipboard.writeText(e.url);
      copiar.textContent = "Copiado";
    } catch {
      campo.focus(); // sin permiso para copiar: queda seleccionado para hacerlo a mano
      copiar.textContent = "Cópialo del recuadro";
    }
    setTimeout(() => (copiar.textContent = "Copiar enlace"), 2500);
  });
  copiar.setAttribute("aria-live", "polite");
  boton("Cancelar enlace", "ltr-enlace__btn--peligro", async () => {
    if (!(await cancelarEnlace(reservaId, e.id))) return;
    cerrar();
    alCancelar();
  });
  boton("Cerrar", "", cerrar);

  caja.append(titulo, datos, campo);
  if (e.aviso) caja.append(crear("p", e.aviso, "ltr-enlace__aviso"));
  caja.append(botones);
  dlg.append(caja);
  dlg.addEventListener("click", (ev) => {
    if (ev.target === dlg) cerrar(); // clic fuera de la caja
  });
  dlg.addEventListener("close", cerrar); // Escape
  document.body.append(dlg);
  dlg.showModal();
  copiar.focus();
}

/**
 * Debajo de la tarjeta de saldo: el enlace pendiente (Ver, Cancelar) o el botón para generar el de la diferencia.
 * `datos`: la respuesta de GET /reservas/:id/pagos. `alCambiar`: vuelve a cargar la pantalla.
 */
export function pintarEnlaceSaldo(
  caja: HTMLElement,
  o: {
    reservaId: number;
    datos: { puede_registrar: boolean; traslados: Saldo[]; pagos: PagoEnlace[] } | null;
    admin: boolean; // puede bajar el monto
    alCambiar: () => void;
  },
) {
  asegurarEstilo();
  caja.replaceChildren();
  caja.className = "ltr-enlace-saldo";
  const s = o.datos?.traslados.find((t) => t.id === o.reservaId);
  const vendido = !!s && s.es_venta === 1 && ["nueva", "confirmada", "completada"].includes(s.estado);
  caja.hidden = !(o.datos?.puede_registrar && vendido && s!.por_cobrar > 0.005);
  if (caja.hidden || !s) return;

  const boton = (texto: string, clase: string, fn: (b: HTMLButtonElement) => void) => {
    const b = crear("button", texto, clase);
    b.type = "button";
    b.addEventListener("click", () => fn(b));
    return b;
  };
  const fila = crear("div", "", "fila");
  // El de este traslado; si no hay, uno general de la reserva (impide generar otro).
  const pendientes = o.datos!.pagos.filter((p) => p.origen === "enlace_crm" && p.estado === "pendiente" && p.enlace);
  const p =
    pendientes.find((x) => x.concepto === "diferencia" && x.reserva_id === s.id) ??
    pendientes.find((x) => x.concepto !== "diferencia");
  if (p) {
    const e = enlaceDePago(p);
    caja.append(
      crear("p", `Enlace pendiente de ${formatearMonto(e.monto, e.moneda)} · vence ${cuandoVence(e.vence)}`),
    );
    fila.append(
      boton("Ver enlace", "principal", () => abrirVentanaEnlace(e, o.reservaId, o.alCambiar)),
      boton("Cancelar", "", async () => {
        if (await cancelarEnlace(o.reservaId, e.id)) o.alCambiar();
      }),
    );
    caja.append(fila);
    return;
  }
  if (s.sugerido <= 0.005) {
    caja.append(crear("p", "No hay nada que cobrar: lo cubre el saldo a favor de otro traslado de la reserva."));
    return;
  }

  let monto: HTMLInputElement | null = null;
  if (o.admin) {
    // Solo un administrador puede cobrar menos de lo que falta (la API lo valida).
    const etiqueta = crear("label", `Monto (${s.moneda})`);
    monto = crear("input");
    monto.type = "number";
    monto.min = "0";
    monto.step = "0.01";
    monto.max = String(s.sugerido);
    monto.value = String(s.sugerido);
    etiqueta.append(monto);
    fila.append(etiqueta);
  } else caja.append(crear("p", `Se cobrarán ${formatearMonto(s.sugerido, s.moneda)}.`));
  const error = crear("p", "", "error");
  error.setAttribute("role", "alert");
  error.hidden = true;
  fila.append(
    boton("Generar enlace de pago por la diferencia", "principal", async (b) => {
      b.disabled = true;
      error.hidden = true;
      const { ok, data } = await pedir(
        "POST",
        `/reservas/${o.reservaId}/pagos/enlace-diferencia`,
        monto ? { monto: Number(monto.value) } : {},
      );
      b.disabled = false;
      if (!ok) {
        error.textContent = data.error ?? "No se pudo generar el enlace.";
        error.hidden = false;
        return;
      }
      abrirVentanaEnlace(data as Enlace, o.reservaId, o.alCambiar);
      o.alCambiar();
    }),
  );
  caja.append(fila, error);
}
