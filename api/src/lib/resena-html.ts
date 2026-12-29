// api/src/lib/resena-html.ts
// Página pública donde el cliente deja su opinión. HTML puro, sin JavaScript.

export type Vista = 'form' | 'gracias' | 'ya' | 'vencido' | 'noencontrado' | 'limite';

export type DatosPagina = {
  vista: Vista;
  lang: 'es' | 'en';
  marca: string;
  nombreCliente?: string;
  viaje?: string;
  valores?: { calificacion?: number; texto?: string; nombre?: string; consent?: boolean };
  error?: string;
  google?: string;
  tripadvisor?: string;
};

const esc = (v: unknown) =>
  String(v ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

const T = {
  es: {
    titulo: '¿Cómo fue tu traslado?',
    hola: (n: string) => `Hola ${n}`,
    intro: 'Cuéntanos tu experiencia. Solo toma un minuto.',
    viaje: 'Tu traslado',
    calif: 'Tu calificación',
    coment: 'Tu comentario (opcional)',
    comentPh: '¿Qué te gustó? ¿Qué podemos mejorar?',
    nombre: 'Nombre con el que se mostrará',
    consent: 'Autorizo que mi opinión se publique con el nombre indicado.',
    privado: 'Si no lo marcas, tu opinión solo la verá nuestro equipo.',
    enviar: 'Enviar opinión',
    gracias: '¡Gracias por tu opinión!',
    graciasTxt: 'Nos ayuda mucho a mejorar. Esperamos verte pronto.',
    publica: '¿Nos ayudas también con una reseña pública?',
    google: 'Opinar en Google',
    tripadvisor: 'Opinar en TripAdvisor',
    ya: 'Ya recibimos tu opinión. ¡Gracias!',
    vencido: 'Este enlace ya venció.',
    noencontrado: 'No encontramos este enlace. Revisa que esté completo.',
    limite: 'Demasiados intentos. Inténtalo de nuevo en unos minutos.',
    errCalif: 'Elige una calificación de 1 a 5 estrellas.',
    otro: 'English',
  },
  en: {
    titulo: 'How was your transfer?',
    hola: (n: string) => `Hi ${n}`,
    intro: 'Tell us about your experience. It only takes a minute.',
    viaje: 'Your transfer',
    calif: 'Your rating',
    coment: 'Your comment (optional)',
    comentPh: 'What did you like? What can we improve?',
    nombre: 'Name to display',
    consent: 'I authorize publishing my review with the name above.',
    privado: 'If you leave this unchecked, only our team will see your review.',
    enviar: 'Send review',
    gracias: 'Thank you for your review!',
    graciasTxt: 'It really helps us improve. We hope to see you again soon.',
    publica: 'Would you also leave a public review?',
    google: 'Review on Google',
    tripadvisor: 'Review on TripAdvisor',
    ya: 'We already received your review. Thank you!',
    vencido: 'This link has expired.',
    noencontrado: "We couldn't find this link. Please check that it is complete.",
    limite: 'Too many attempts. Please try again in a few minutes.',
    errCalif: 'Please choose a rating from 1 to 5 stars.',
    otro: 'Español',
  },
} as const;

const CSS = `
*{box-sizing:border-box}body{margin:0;background:#f4f5f7;font-family:Helvetica,Arial,sans-serif;color:#333}
.cab{background:#002855;color:#fff;text-align:center;padding:22px 16px}
.cab strong{font-size:18px;letter-spacing:.04em;color:#D4AF37}
.tarjeta{max-width:520px;margin:20px auto;background:#fff;border:1px solid #ddd;border-radius:10px;padding:24px 22px}
h1{margin:0 0 6px;font-size:24px;color:#002855}p{line-height:1.5}.muted{color:#777;font-size:14px}
.viaje{background:#f4f5f7;border-radius:8px;padding:10px 12px;font-size:14px;margin:14px 0}
label.t{display:block;font-weight:bold;margin:18px 0 6px;font-size:14px}
.estrellas{display:inline-flex;flex-direction:row-reverse;justify-content:flex-end}
.estrellas input{position:absolute;opacity:0;width:1px;height:1px}
.estrellas label{font-size:40px;line-height:1;color:#ccc;cursor:pointer;padding:0 3px}
.estrellas input:checked~label,.estrellas label:hover,.estrellas label:hover~label{color:#D4AF37}
.estrellas input:focus-visible+label{outline:2px solid #002855;border-radius:4px}
textarea,input[type=text]{width:100%;padding:10px;border:1px solid #ccc;border-radius:6px;font:inherit;font-size:15px}
textarea{min-height:110px;resize:vertical}
.chk{display:flex;gap:8px;align-items:flex-start;margin-top:16px;font-size:14px}.chk input{margin-top:3px}
button,.boton{display:inline-block;background:#002855;color:#fff;border:none;border-radius:50px;padding:13px 28px;font-size:16px;font-weight:bold;cursor:pointer;text-decoration:none;margin-top:20px}
.boton.sec{background:#fff;color:#002855;border:2px solid #002855;margin:6px 6px 0 0;padding:10px 20px;font-size:14px}
.error{background:#fdecea;color:#b3261e;border-radius:6px;padding:10px 12px;font-size:14px;margin-top:12px}
.idioma{text-align:right;font-size:13px}.idioma a{color:#002855}
.trampa{position:absolute;left:-9999px;height:0;overflow:hidden}
`;

export function paginaResena(d: DatosPagina): string {
  const t = T[d.lang];
  const otro = d.lang === 'es' ? 'en' : 'es';
  let cuerpo: string;

  if (d.vista === 'form') {
    const v = d.valores ?? {};
    const estrellas = [5, 4, 3, 2, 1]
      .map(
        (n) =>
          `<input type="radio" id="e${n}" name="calificacion" value="${n}"${v.calificacion === n ? ' checked' : ''}><label for="e${n}" title="${n}">★</label>`,
      )
      .join('');
    cuerpo = `
      <p class="idioma"><a href="?lang=${otro}">${t.otro}</a></p>
      <h1>${t.titulo}</h1>
      <p>${esc(t.hola(d.nombreCliente ?? ''))}. ${t.intro}</p>
      ${d.viaje ? `<div class="viaje"><strong>${t.viaje}:</strong> ${esc(d.viaje)}</div>` : ''}
      ${d.error ? `<div class="error" role="alert">${esc(d.error)}</div>` : ''}
      <form method="post">
        <input type="hidden" name="lang" value="${d.lang}">
        <div class="trampa" aria-hidden="true"><label>Web <input type="text" name="web" tabindex="-1" autocomplete="off"></label></div>
        <label class="t">${t.calif}</label>
        <div class="estrellas" role="radiogroup">${estrellas}</div>
        <label class="t" for="texto">${t.coment}</label>
        <textarea id="texto" name="texto" maxlength="800" placeholder="${esc(t.comentPh)}">${esc(v.texto ?? '')}</textarea>
        <label class="t" for="nombre">${t.nombre}</label>
        <input type="text" id="nombre" name="nombre" maxlength="40" value="${esc(v.nombre ?? d.nombreCliente ?? '')}">
        <label class="chk"><input type="checkbox" name="consent" value="on"${v.consent ? ' checked' : ''}><span>${t.consent}<br><span class="muted">${t.privado}</span></span></label>
        <button type="submit">${t.enviar}</button>
      </form>`;
  } else if (d.vista === 'gracias') {
    const enlaces = [
      d.google ? `<a class="boton sec" href="${esc(d.google)}" rel="noopener noreferrer" target="_blank">${t.google}</a>` : '',
      d.tripadvisor ? `<a class="boton sec" href="${esc(d.tripadvisor)}" rel="noopener noreferrer" target="_blank">${t.tripadvisor}</a>` : '',
    ].join('');
    cuerpo = `
      <h1>${t.gracias}</h1>
      <p>${t.graciasTxt}</p>
      ${enlaces ? `<p class="muted" style="margin-top:22px">${t.publica}</p><div>${enlaces}</div>` : ''}`;
  } else {
    cuerpo = `<h1>${t.titulo}</h1><p>${t[d.vista]}</p>`;
  }

  return `<!doctype html>
<html lang="${d.lang}"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow"><meta name="referrer" content="no-referrer">
<title>${esc(t.titulo)} | ${esc(d.marca)}</title><style>${CSS}</style></head>
<body><div class="cab"><strong>${esc(d.marca.toUpperCase())}</strong></div>
<div class="tarjeta">${cuerpo}</div></body></html>`;
}