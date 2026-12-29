// api/src/lib/estado-html.ts
// Página pública de estado. HTML puro, sin JavaScript.
import { TEXTO_ESTADO, type VistaCliente } from "./estado-cliente";

export type DatosEstado = {
  vista: "form" | "resultado" | "mensaje";
  lang: "es" | "en";
  marca: string;
  whatsapp: string;
  valores?: { codigo?: string; contacto?: string };
  error?: string;
  mensaje?: { titulo: string; texto: string };
  reserva?: VistaCliente;
  token?: string;
};

const esc = (v: unknown) =>
  String(v ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
const corto = (s: string) => esc(s.split(",")[0].trim().slice(0, 80));
const fecha = (f: string | null) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(f ?? "");
  return m ? `${m[3]}/${m[2]}/${m[1]}` : (f ?? "");
};
const hora12 = (h: string | null) => {
  const m = /^(\d{2}):(\d{2})$/.exec(h ?? "");
  if (!m) return h ?? "";
  const hh = parseInt(m[1], 10);
  return `${hh % 12 || 12}:${m[2]} ${hh >= 12 ? "PM" : "AM"}`;
};

const T = {
  es: {
    titulo: "Estado de tu reserva",
    intro:
      "Escribe tu código de reserva y el correo o teléfono con el que reservaste.",
    codigo: "Código de reserva",
    contacto: "Correo o teléfono",
    consultar: "Consultar",
    cuando: "Servicio",
    regreso: "Regreso",
    ruta: "Ruta",
    vehiculo: "Vehículo",
    pax: "Pasajeros",
    vuelo: "Vuelo",
    vueloReg: "Vuelo de regreso",
    extras: "Consumibles",
    total: "Total",
    pago: "Pago",
    voucher: "Descargar voucher (PDF)",
    wa: "Escribir por WhatsApp",
    otro: "English",
    hola: (n: string) => `Hola ${n}`,
    waMsg: (c: string) => `Hola, tengo una pregunta sobre mi reserva ${c}`,
    traslados: (n: number) => `Tu reserva incluye ${n} traslados`,
    cancelado: "Cancelado",
  },
  en: {
    titulo: "Your booking status",
    intro:
      "Enter your booking code and the email or phone number you booked with.",
    codigo: "Booking code",
    contacto: "Email or phone",
    consultar: "Check status",
    cuando: "Service",
    regreso: "Return",
    ruta: "Route",
    vehiculo: "Vehicle",
    pax: "Passengers",
    vuelo: "Flight",
    vueloReg: "Return flight",
    extras: "Extras",
    total: "Total",
    pago: "Payment",
    voucher: "Download voucher (PDF)",
    wa: "Message us on WhatsApp",
    otro: "Español",
    hola: (n: string) => `Hi ${n}`,
    waMsg: (c: string) => `Hi, I have a question about my booking ${c}`,
    traslados: (n: number) => `Your booking includes ${n} transfers`,
    cancelado: "Cancelled",
  },
} as const;

function textoPago(r: VistaCliente, lang: "es" | "en"): string | null {
  if (r.es_venta !== 1) return null;
  const es = lang === "es";
  if (r.estado_pago === "reembolsado") return es ? "Reembolsado" : "Refunded";
  if (r.estado_pago === "pagado")
    return es ? "Pago recibido" : "Payment received";
  if (r.metodo_pago === "efectivo")
    return es ? "Pago en efectivo al abordar" : "Cash payment on boarding";
  return es ? "Pendiente" : "Pending";
}

const CSS = `
*{box-sizing:border-box}body{margin:0;background:#f4f5f7;font-family:Helvetica,Arial,sans-serif;color:#333}
.cab{background:#002855;color:#fff;text-align:center;padding:22px 16px}.cab strong{font-size:18px;letter-spacing:.04em;color:#D4AF37}
.tarjeta{max-width:560px;margin:20px auto;background:#fff;border:1px solid #ddd;border-radius:10px;padding:24px 22px}
h1{margin:0 0 6px;font-size:24px;color:#002855}p{line-height:1.5}.muted{color:#777;font-size:14px}
.idioma{text-align:right;font-size:13px}.idioma a{color:#002855}
label.t{display:block;font-weight:bold;margin:16px 0 6px;font-size:14px}
input[type=text]{width:100%;padding:10px;border:1px solid #ccc;border-radius:6px;font:inherit;font-size:16px}
button,.boton{display:inline-block;background:#002855;color:#fff;border:none;border-radius:50px;padding:12px 26px;font-size:15px;font-weight:bold;cursor:pointer;text-decoration:none;margin:18px 8px 0 0}
.boton.sec{background:#fff;color:#002855;border:2px solid #002855;padding:10px 20px;font-size:14px}.boton.wa{background:#25d366;color:#fff}
.error{background:#fdecea;color:#b3261e;border-radius:6px;padding:10px 12px;font-size:14px;margin-top:12px}
.estado{display:inline-block;background:#e8f1fb;color:#002855;border-radius:50px;padding:6px 14px;font-weight:bold;font-size:15px;margin:6px 0 10px}
.estado.cancelada{background:#fdecea;color:#b3261e}.estado.confirmada,.estado.completada{background:#e6f4ea;color:#1b6e3c}
.estado.nueva{background:#e8f0fe;color:#1a4fa0}
table{width:100%;border-collapse:collapse;margin-top:14px;font-size:15px}th{text-align:left;color:#777;font-weight:normal;padding:8px 10px 8px 0;vertical-align:top;width:38%}
td{padding:8px 0;border-top:1px solid #eee}tr:first-child td,tr:first-child th{border-top:none}
ol.tramos{margin:14px 0 0;padding-left:20px}ol.tramos li{padding:8px 0;border-top:1px solid #eee;line-height:1.5;font-size:15px}
ol.tramos li:first-child{border-top:none}ol.tramos li.cancelado{color:#999;text-decoration:line-through}
`;

export function paginaEstado(d: DatosEstado): string {
  const t = T[d.lang];
  const otro = d.lang === "es" ? "en" : "es";
  let cuerpo: string;

  if (d.vista === "form") {
    cuerpo = `
      <p class="idioma"><a href="?lang=${otro}${d.valores?.codigo ? "&amp;c=" + encodeURIComponent(d.valores.codigo) : ""}">${t.otro}</a></p>
      <h1>${t.titulo}</h1><p>${t.intro}</p>
      ${d.error ? `<div class="error" role="alert">${esc(d.error)}</div>` : ""}
      <form method="post" action="/estado">
        <input type="hidden" name="lang" value="${d.lang}">
        <label class="t" for="codigo">${t.codigo}</label>
        <input type="text" id="codigo" name="codigo" maxlength="30" autocapitalize="characters" autocomplete="off" value="${esc(d.valores?.codigo ?? "")}" placeholder="LTR-ABC123">
        <label class="t" for="contacto">${t.contacto}</label>
        <input type="text" id="contacto" name="contacto" maxlength="120" autocomplete="off" value="${esc(d.valores?.contacto ?? "")}">
        <button type="submit">${t.consultar}</button>
      </form>`;
  } else if (d.vista === "mensaje") {
    cuerpo = `<h1>${esc(d.mensaje?.titulo ?? t.titulo)}</h1><p>${esc(d.mensaje?.texto ?? "")}</p>
      <a class="boton sec" href="/estado?lang=${d.lang}">${d.lang === "es" ? "Consultar otra reserva" : "Check another booking"}</a>`;
  } else {
    const r = d.reserva!;
    const [titulo, explicacion] = TEXTO_ESTADO[d.lang][r.estado] ?? [
      r.estado,
      "",
    ];
    const varios = r.tramos && r.tramos.length > 1 ? r.tramos : null;
    const filas: [string, string][] = [];
    if (!varios) {
      filas.push([
        t.cuando,
        `${fecha(r.fecha_servicio)} · ${hora12(r.hora_servicio)}`,
      ]);
      if (r.fecha_regreso)
        filas.push([
          t.regreso,
          `${fecha(r.fecha_regreso)} · ${hora12(r.hora_regreso)}`,
        ]);
      filas.push([t.ruta, `${corto(r.origen)} → ${corto(r.destino)}`]);
      if (r.vehiculo) filas.push([t.vehiculo, esc(r.vehiculo)]);
      filas.push([t.pax, String(r.pasajeros)]);
      if (r.vuelo) filas.push([t.vuelo, esc(r.vuelo)]);
      if (r.vuelo_regreso) filas.push([t.vueloReg, esc(r.vuelo_regreso)]);
    }
    if (r.items.length)
      filas.push([
        t.extras,
        r.items.map((i) => `${i.cantidad} × ${esc(i.nombre)}`).join("<br>"),
      ]);
    if (r.es_venta === 1) {
      filas.push([t.total, `$${Math.round(r.monto)} ${esc(r.moneda)}`]);
      const p = textoPago(r, d.lang);
      if (p) filas.push([t.pago, esc(p)]);
    }
    const listaTramos = varios
      ? `<p><strong>${esc(t.traslados(varios.length))}</strong></p><ol class="tramos">${varios
          .map((x) => {
            const det = [
              x.vehiculo ? esc(x.vehiculo) : "",
              `${x.pasajeros} ${t.pax.toLowerCase()}`,
              x.vuelo ? `${t.vuelo} ${esc(x.vuelo)}` : "",
            ]
              .filter(Boolean)
              .join(" · ");
            return `<li class="${x.estado === "cancelada" ? "cancelado" : ""}"><strong>${fecha(x.fecha_servicio)} · ${hora12(x.hora_servicio)}</strong>${x.estado === "cancelada" ? ` (${t.cancelado})` : ""}<br>${corto(x.origen)} → ${corto(x.destino)}<br><span class="muted">${det}</span></li>`;
          })
          .join("")}</ol>`
      : "";
    const tabla = filas
      .map(([k, v]) => `<tr><th>${k}</th><td>${v}</td></tr>`)
      .join("");
    const wa = (d.whatsapp || "").replace(/\D/g, "");
    cuerpo = `
      <p class="idioma"><a href="?lang=${otro}">${t.otro}</a></p>
      <p class="muted">${esc(t.hola(r.nombre))} · <strong>${esc(r.codigo)}</strong></p>
      <div class="estado ${esc(r.estado)}">${esc(titulo)}</div>
      <p>${esc(explicacion)}</p>
      ${listaTramos}<table>${tabla}</table>
      <div>
        ${d.token && r.tiene_voucher ? `<a class="boton" href="/e/${esc(d.token)}/voucher">${t.voucher}</a>` : ""}
        ${wa ? `<a class="boton wa" rel="noopener noreferrer" href="https://wa.me/${wa}?text=${encodeURIComponent(t.waMsg(r.codigo))}">${t.wa}</a>` : ""}
      </div>`;
  }

  return `<!doctype html>
<html lang="${d.lang}"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow"><meta name="referrer" content="no-referrer">
<title>${esc(t.titulo)} | ${esc(d.marca)}</title><style>${CSS}</style></head>
<body><div class="cab"><strong>${esc(d.marca.toUpperCase())}</strong></div>
<div class="tarjeta">${cuerpo}</div></body></html>`;
}
