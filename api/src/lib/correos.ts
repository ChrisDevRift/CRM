// api/src/lib/correos.ts
// Plantillas de los correos de reserva y cotización. Replican los que hoy envía Apps Script
// (mismos textos en español e inglés), con los datos leídos de la base del CRM.
export type TramoCorreo = {
  origen: string;
  destino: string;
  fecha_servicio: string;
  hora_servicio: string;
  vehiculo: string | null;
  pasajeros: number;
  vuelo: string | null;
  monto: number;
};
const corto = (s: string) => limpio(s.split(",")[0]).slice(0, 70);
export type DatosCorreo = {
  codigo: string;
  idioma: string;
  es_venta: number;
  metodo_pago: string | null;
  vehiculo: string | null;
  origen: string;
  destino: string;
  fecha_servicio: string;
  hora_servicio: string;
  fecha_regreso: string | null;
  hora_regreso: string | null;
  vuelo: string | null;
  vuelo_regreso: string | null;
  pasajeros: number;
  notas: string | null;
  monto: number;
  moneda: string;
  cupon_codigo: string | null;
  nombre: string;
  email: string | null;
  telefono: string | null;
  items: { cantidad: number; nombre: string }[];
  tramos?: TramoCorreo[];
};

export type Marca = { nombre: string; whatsapp: string; telefono: string };
export type Mensaje = { asunto: string; html?: string; texto: string };

const SITIO = "https://luxurytransfersriviera.com.mx";

const esc = (v: unknown) =>
  String(v ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
const limpio = (v: unknown) =>
  String(v ?? "")
    .replace(/[\r\n\t]/g, " ")
    .trim();

function fecha(f: string | null): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(f ?? "");
  return m ? `${m[3]}/${m[2]}/${m[1]}` : (f ?? "");
}

function hora12(h: string | null): string {
  const m = /^(\d{2}):(\d{2})$/.exec(h ?? "");
  if (!m) return h ?? "";
  const hh = parseInt(m[1], 10);
  return `${hh % 12 || 12}:${m[2]} ${hh >= 12 ? "PM" : "AM"}`;
}

const TYC_ES = `
  <hr style="border:0;border-top:1px solid #ccc;margin:30px 0;">
  <p style="font-size:12px;color:#444;font-family:Arial,sans-serif;line-height:1.6;text-align:center;">
    Puede consultar nuestros <a href="${SITIO}/es/terminos" style="color:#002855;font-weight:bold;">Términos y Condiciones</a> y nuestra <a href="${SITIO}/es/privacidad" style="color:#002855;font-weight:bold;">Política de Privacidad</a>, donde encontrará las políticas vigentes de pago, cancelación y reembolso.
  </p>`;

const TYC_EN = `
  <hr style="border:0;border-top:1px solid #ccc;margin:30px 0;">
  <p style="font-size:12px;color:#444;font-family:Arial,sans-serif;line-height:1.6;text-align:center;">
    You can read our <a href="${SITIO}/terms" style="color:#002855;font-weight:bold;">Terms &amp; Conditions</a> and <a href="${SITIO}/privacy" style="color:#002855;font-weight:bold;">Privacy Policy</a>, where you will find the current payment, cancellation and refund policies.
  </p>`;

/** Correo al cliente: confirmación de pago, reserva recibida o solicitud de cotización recibida. */
export function correoCliente(
  d: DatosCorreo,
  m: Marca,
  enlaceEstado?: string,
  enlaceVoucher?: string,
): Mensaje {
  const es = d.idioma !== "en";
  const nombre = esc(d.nombre);
  const marca = esc(m.nombre);
  const online = d.metodo_pago === "stripe" || d.metodo_pago === "paypal";
  const cod = limpio(d.codigo);

  let asunto: string;
  let titulo: string;
  let cuerpo: string;
  let tyc = "";

  if (d.es_venta === 1 && online) {
    if (es) {
      asunto = `✅ Pago Confirmado [${cod}] - ${m.nombre}`;
      titulo = "✅ ¡Pago Confirmado!";
      cuerpo = `Estimado/a <strong>${nombre}</strong>,<br><br>Gracias por elegir <strong>${marca}</strong>. Nos complace confirmarle que hemos recibido su pago exitosamente y su reserva ha sido registrada. Uno de nuestros asesores se pondrá en contacto con usted a la brevedad posible para proporcionarle todos los detalles de su servicio.<br><br>Si necesita asistencia inmediata, no dude en contactarnos por WhatsApp.<br><br><em>Si no encuentra este correo en su bandeja de entrada, por favor revise su carpeta de spam o correo no deseado.</em>`;
    } else {
      asunto = `✅ Payment Confirmed [${cod}] - ${m.nombre}`;
      titulo = "✅ Payment Confirmed!";
      cuerpo = `Dear <strong>${nombre}</strong>,<br><br>Thank you for choosing <strong>${marca}</strong>. We are pleased to confirm that your payment has been successfully received and your reservation is registered. One of our agents will contact you as soon as possible to provide you with all the details to ensure a successful service. If your service is to or from an airport, our agent will send you the meeting point through this channel. We invite you to download the WhatsApp app and contact us at ${esc(m.telefono)} to make the process faster.<br><br><em>If you don't see this email in your inbox, please check your spam or junk folder.</em>`;
    }
  } else if (d.es_venta === 1) {
    if (es) {
      asunto = `Reserva Recibida [${cod}] - ${m.nombre}`;
      titulo = "¡Reserva Recibida!";
      cuerpo = `Estimado/a <strong>${nombre}</strong>,<br><br>Gracias por elegir <strong>${marca}</strong>. Hemos recibido su solicitud de reserva. Uno de nuestros asesores se pondrá en contacto con usted en breve para verificar los datos de su reserva y, si aplica, indicarle cómo realizar el anticipo para confirmarla.<br><br><em>Si no encuentra este correo en su bandeja de entrada, por favor revise su carpeta de spam.</em>`;
      tyc = TYC_ES;
    } else {
      asunto = `Booking Received [${cod}] - ${m.nombre}`;
      titulo = "Booking Received!";
      cuerpo = `Dear <strong>${nombre}</strong>,<br><br>Thank you for choosing <strong>${marca}</strong>. We have received your booking request. One of our advisors will contact you shortly to verify your booking details and, if applicable, tell you how to pay the deposit to confirm it.<br><br><em>If you don't see this email in your inbox, please check your spam or junk folder.</em>`;
      tyc = TYC_EN;
    }
  } else if (es) {
    asunto = `Solicitud Recibida [${cod}] - ${m.nombre}`;
    titulo = "¡Solicitud Recibida!";
    cuerpo = `Estimado/a <strong>${nombre}</strong>,<br><br>Gracias por contactar a <strong>${marca}</strong>. Hemos recibido su solicitud de cotización. Uno de nuestros asesores se pondrá en contacto con usted a la brevedad posible con el mejor precio para su servicio.<br><br><em>Si no encuentra este correo en su bandeja de entrada, por favor revise su carpeta de spam.</em>`;
    tyc = TYC_ES;
  } else {
    asunto = `Request Received [${cod}] - ${m.nombre}`;
    titulo = "Request Received!";
    cuerpo = `Dear <strong>${nombre}</strong>,<br><br>Thank you for contacting <strong>${marca}</strong>. We have received your quote request. One of our advisors will contact you shortly with the best price for your service.<br><br><em>If you don't see this email in your inbox, please check your spam or junk folder.</em>`;
    tyc = TYC_EN;
  }
  const grupo = d.tramos && d.tramos.length > 1 ? d.tramos : null;
  const tituloTramos = es
    ? `Tu reserva incluye ${grupo?.length} traslados:`
    : `Your booking includes ${grupo?.length} transfers:`;
  const lineasTramos = (grupo ?? []).map(
    (t) =>
      `${fecha(t.fecha_servicio)} ${hora12(t.hora_servicio)} · ${corto(t.origen)} → ${corto(t.destino)} · ${t.pasajeros} pax`,
  );
  const htmlTramos = grupo
    ? `<p style="margin:18px 0 6px;font-weight:bold;">${esc(tituloTramos)}</p><ol style="margin:0;padding-left:20px;font-size:14px;line-height:1.7;">${lineasTramos.map((l) => `<li>${esc(l)}</li>`).join("")}</ol>`
    : "";
  const wa = (m.whatsapp || "").replace(/\D/g, "");
  const lblBtn = es ? "Contactar por WhatsApp" : "Contact via WhatsApp";
  const rapida = es
    ? "💬 ¿Necesitas respuesta rápida? Contáctanos por WhatsApp — estamos aquí para ayudarte."
    : "💬 Need a quick response? Contact us via WhatsApp — we're here to help.";
  const boton = wa
    ? `<div style="text-align:center;margin:25px 0;"><a href="https://wa.me/${wa}" style="background:#25d366;color:white;padding:14px 30px;text-decoration:none;border-radius:50px;font-weight:bold;font-size:15px;">${lblBtn}</a></div>
       <p style="text-align:center;font-size:12px;color:#888;margin-top:8px;">${rapida}</p>`
    : "";

  const sujeto = es
    ? d.es_venta === 1
      ? "mi reserva"
      : "mi solicitud"
    : d.es_venta === 1
      ? "my booking"
      : "my request";
  const etiquetaEstado = es
    ? `Ver el estado de ${sujeto}`
    : `View the status of ${sujeto}`;
  const verEstado = enlaceEstado
    ? `<p style="text-align:center;margin:18px 0 0;"><a href="${esc(enlaceEstado)}" style="color:#002855;font-weight:bold;font-size:14px;">${etiquetaEstado}</a></p>`
    : "";
  const etiquetaVoucher = es ? "Descargar mi voucher" : "Download my voucher";
  const botonVoucher = enlaceVoucher
    ? `<div style="text-align:center;margin:25px 0 0;"><a href="${esc(enlaceVoucher)}" style="background:#002855;color:#D4AF37;padding:14px 30px;text-decoration:none;border-radius:50px;font-weight:bold;font-size:15px;">🎫 ${etiquetaVoucher}</a></div>`
    : "";
  const html = `
    <div style="font-family:'Helvetica',sans-serif;color:#333;max-width:600px;margin:0 auto;border:1px solid #ddd;border-radius:8px;overflow:hidden;">
      <div style="background:#002855;padding:25px;text-align:center;color:white;">
        <h1 style="margin:0;font-size:26px;">${titulo}</h1>
        <p style="margin:8px 0 0;font-size:14px;opacity:0.85;">Ref: <strong>${esc(d.codigo)}</strong></p>
      </div>
      <div style="padding:25px;background:#fff;">
        <p>${cuerpo}</p>${htmlTramos}
        ${botonVoucher}
        ${boton}
        ${verEstado}
        ${tyc}
        <hr style="border:none;border-top:1px solid #eee;margin:20px 0;">
        <p style="font-size:11px;color:#999;text-align:center;">${marca} | luxurytransfersriviera.com.mx</p>
      </div>
    </div>`;

  const texto =
    cuerpo.replace(/<br\s*\/?>/gi, "\n").replace(/<[^>]+>/g, "") +
    (grupo
      ? `\n\n${tituloTramos}\n${lineasTramos.map((l, i) => `${i + 1}. ${l}`).join("\n")}`
      : "") +
    `\n\nRef: ${cod}` +
    (wa ? `\nWhatsApp: https://wa.me/${wa}` : "") +
    (enlaceEstado ? `\n${etiquetaEstado}: ${enlaceEstado}` : "") +
    (enlaceVoucher ? `\n${etiquetaVoucher}: ${enlaceVoucher}` : "") +
    `\n\n${m.nombre} | luxurytransfersriviera.com.mx`;
  return { asunto, html, texto };
}

/** Aviso interno (texto plano) de una reserva o cotización nueva. */
export function correoInterno(d: DatosCorreo, enlaceVoucher?: string): Mensaje {
  const venta = d.es_venta === 1;
  const grupo = d.tramos && d.tramos.length > 1 ? d.tramos : null;
  const asunto = `${venta ? "💰 NUEVA RESERVA" : "📝 COTIZACIÓN"}${grupo ? ` (${grupo.length} traslados)` : ""}: ${limpio(d.nombre)} [${limpio(d.codigo)}]`;
  const L: string[] = [
    "NUEVO REGISTRO EN LA WEB",
    "--------------------------------",
  ];

  if (grupo) {
    L.push(
      `👤 Cliente: ${limpio(d.nombre)}`,
      `📞 Teléfono: ${limpio(d.telefono ?? "")}`,
      `📧 Email: ${limpio(d.email ?? "")}`,
      `🌐 Idioma: ${d.idioma.toUpperCase()}`,
      "",
      `🧭 TRASLADOS (${grupo.length}):`,
    );
    grupo.forEach((t, i) => {
      L.push(
        `${i + 1}. 📅 ${fecha(t.fecha_servicio)} a las ${hora12(t.hora_servicio)} · 👥 ${t.pasajeros} pax · 🚐 ${limpio(t.vehiculo ?? "")}`,
        `   📍 ${limpio(t.origen)} → ${limpio(t.destino)}${t.vuelo ? ` · ✈️ ${limpio(t.vuelo)}` : ""}`,
        ...(venta ? [`   💰 $${Math.round(t.monto)} ${d.moneda}`] : []),
      );
    });
  } else {
    L.push(
      `👤 Cliente: ${limpio(d.nombre)}`,
      `👥 Pax: ${d.pasajeros}`,
      `${venta ? "🚐 Vehículo" : "🎪 Tipo de Servicio"}: ${limpio(d.vehiculo ?? "")}`,
      `📞 Teléfono: ${limpio(d.telefono ?? "")}`,
      `📧 Email: ${limpio(d.email ?? "")}`,
      `📍 Origen: ${limpio(d.origen)}`,
      `📍 Destino: ${limpio(d.destino)}`,
      `🌐 Idioma: ${d.idioma.toUpperCase()}`,
      "",
      `📅 ${venta ? "IDA" : "FECHA"}: ${fecha(d.fecha_servicio)} a las ${hora12(d.hora_servicio)}`,
    );
    if (venta) L.push(`✈️ Vuelo Ida: ${limpio(d.vuelo || "N/A")}`);
    if (d.fecha_regreso) {
      L.push(
        "",
        `📅 REGRESO: ${fecha(d.fecha_regreso)} a las ${hora12(d.hora_regreso)}`,
      );
      if (venta)
        L.push(`✈️ Vuelo Regreso: ${limpio(d.vuelo_regreso || "N/A")}`);
    }
  }
  if (d.items.length) {
    L.push("", "🎁 CONSUMIBLES:");
    for (const it of d.items)
      L.push(`   ${it.cantidad} × ${limpio(it.nombre)}`);
  }
  if (venta) {
    L.push(
      "",
      `💰 Precio Final: $${Math.round(d.monto)} ${d.moneda}${d.cupon_codigo ? ` (cupón ${limpio(d.cupon_codigo)})` : ""}`,
      `💳 Método de Pago: ${limpio(d.metodo_pago ?? "N/A")}`,
    );
  }
  if (venta && enlaceVoucher) L.push("", `🎫 Voucher: ${enlaceVoucher}`);
  if (d.notas) L.push("", `📝 Notas: ${limpio(d.notas)}`);
  return { asunto, texto: L.join("\n") };
}
/** Correo "¿Cómo fue tu traslado?" con el enlace personal para dejar la opinión. */
export function correoSolicitudComentario(
  d: DatosCorreo,
  m: Marca,
  enlace: string,
  dias: number,
): Mensaje {
  const es = d.idioma !== "en";
  const nombre = esc(d.nombre.trim().split(/\s+/)[0] ?? "");
  const marca = esc(m.nombre);
  const origen = esc(d.origen.slice(0, 80));
  const destino = esc(d.destino.slice(0, 80));
  const cod = limpio(d.codigo);

  const asunto = es
    ? `¿Cómo fue tu traslado? [${cod}] - ${m.nombre}`
    : `How was your transfer? [${cod}] - ${m.nombre}`;
  const titulo = es ? "¿Cómo fue tu traslado?" : "How was your transfer?";
  const varios = d.tramos && d.tramos.length > 1 ? d.tramos.length : 0;
  const cuerpo = es
    ? `Hola <strong>${nombre}</strong>,<br><br>Gracias por viajar con <strong>${marca}</strong>. ${varios ? `Esperamos que hayas disfrutado tus ${varios} traslados.` : `Esperamos que hayas disfrutado tu traslado de <strong>${origen}</strong> a <strong>${destino}</strong>.`}<br><br>Tu opinión nos ayuda a mejorar y a que otros viajeros decidan con confianza. Solo toma un minuto.`
    : `Hi <strong>${nombre}</strong>,<br><br>Thank you for traveling with <strong>${marca}</strong>. ${varios ? `We hope you enjoyed your ${varios} transfers.` : `We hope you enjoyed your transfer from <strong>${origen}</strong> to <strong>${destino}</strong>.`}<br><br>Your feedback helps us improve and helps other travelers decide with confidence. It only takes a minute.`;
  const boton = es ? "Dejar mi opinión" : "Leave my review";
  const nota = es
    ? `Este enlace es personal y estará disponible durante ${dias} días.`
    : `This link is personal and will be available for ${dias} days.`;

  const html = `
    <div style="font-family:'Helvetica',sans-serif;color:#333;max-width:600px;margin:0 auto;border:1px solid #ddd;border-radius:8px;overflow:hidden;">
      <div style="background:#002855;padding:25px;text-align:center;color:white;">
        <h1 style="margin:0;font-size:26px;">${titulo}</h1>
        <p style="margin:8px 0 0;font-size:14px;opacity:0.85;">Ref: <strong>${esc(d.codigo)}</strong></p>
      </div>
      <div style="padding:25px;background:#fff;">
        <p>${cuerpo}</p>
        <div style="text-align:center;margin:25px 0;">
          <a href="${esc(enlace)}" style="background:#D4AF37;color:#002855;padding:14px 30px;text-decoration:none;border-radius:50px;font-weight:bold;font-size:15px;">★ ${boton}</a>
        </div>
        <p style="text-align:center;font-size:12px;color:#888;">${nota}</p>
        <hr style="border:none;border-top:1px solid #eee;margin:20px 0;">
        <p style="font-size:11px;color:#999;text-align:center;">${marca} | luxurytransfersriviera.com.mx</p>
      </div>
    </div>`;

  const texto = `${cuerpo.replace(/<br\s*\/?>/gi, "\n").replace(/<[^>]+>/g, "")}\n\n${boton}: ${enlace}\n\n${nota}\n\n${m.nombre}`;
  return { asunto, html, texto };
}
