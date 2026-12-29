// panel/src/lib/aviso.ts
// Modal de confirmación para guardados y acciones del panel. Se crea solo: no depende del HTML
// de la página ni de AppLayout. Todo el texto entra por textContent.

type Opciones = {
  /** Por defecto: "Cambios guardados". */
  titulo?: string;
  mensaje: string;
  /** Botón principal: a dónde vuelve (la lista de donde se trabajaba). */
  volverHref: string;
  volverTexto: string;
  /** Botón secundario. Por defecto: "Seguir aquí". */
  seguirTexto?: string;
  /** Si se indica, "seguir" navega ahí (p. ej. a la ficha recién creada). Si no, solo cierra el modal. */
  seguirHref?: string;
  /** Sin botón de seguir (p. ej. tras eliminar algo que ya no existe). */
  soloVolver?: boolean;
};

const ESTILO_ID = 'ltr-aviso-estilo';

function asegurarEstilo() {
  if (document.getElementById(ESTILO_ID)) return;
  const s = document.createElement('style');
  s.id = ESTILO_ID;
  s.textContent = `
    .ltr-aviso { position: fixed; inset: 0; z-index: 1000; display: grid; place-items: center;
      padding: 20px; background: rgba(0, 0, 0, 0.45); }
    .ltr-aviso__caja { background: var(--surface); color: var(--text); border: 1px solid var(--border);
      border-radius: calc(var(--radius) * 2); max-width: 420px; width: 100%; padding: 28px 24px 22px;
      text-align: center; box-shadow: 0 18px 48px rgba(0, 0, 0, 0.35); }
    .ltr-aviso__icono { width: 44px; height: 44px; margin: 0 auto 14px; border-radius: 50%;
      display: grid; place-items: center; background: var(--accent); color: var(--on-accent); }
    .ltr-aviso__titulo { font-size: 1.1rem; font-weight: 600; margin: 0 0 6px; }
    .ltr-aviso__mensaje { color: var(--text-muted); font-size: 0.92rem; margin: 0 0 22px;
      line-height: 1.45; word-break: break-word; }
    .ltr-aviso__botones { display: flex; gap: 10px; justify-content: center; flex-wrap: wrap; }
    .ltr-aviso__btn { border-radius: var(--radius); padding: 10px 18px; font-size: 0.9rem;
      font-weight: 600; cursor: pointer; font-family: var(--font-body); }
    .ltr-aviso__btn--principal { background: var(--accent); color: var(--on-accent); border: 1px solid var(--accent); }
    .ltr-aviso__btn--principal:hover { background: var(--accent-hover); }
    .ltr-aviso__btn--sec { background: transparent; color: var(--text); border: 1px solid var(--border); }
    .ltr-aviso__btn--sec:hover { border-color: var(--accent); color: var(--accent); }
  `;
  document.head.append(s);
}

/** Muestra el modal y resuelve con la opción elegida. "Volver" navega a volverHref. */
export function confirmarGuardado(o: Opciones): Promise<'volver' | 'seguir'> {
  asegurarEstilo();
  return new Promise((resolve) => {
    const previo = document.activeElement as HTMLElement | null;

    const fondo = document.createElement('div');
    fondo.className = 'ltr-aviso';

    const caja = document.createElement('div');
    caja.className = 'ltr-aviso__caja';
    caja.setAttribute('role', 'dialog');
    caja.setAttribute('aria-modal', 'true');
    caja.setAttribute('aria-labelledby', 'ltr-aviso-titulo');

    const icono = document.createElement('div');
    icono.className = 'ltr-aviso__icono';
    icono.innerHTML =
      '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';

    const titulo = document.createElement('h2');
    titulo.id = 'ltr-aviso-titulo';
    titulo.className = 'ltr-aviso__titulo';
    titulo.textContent = o.titulo ?? 'Cambios guardados';

    const mensaje = document.createElement('p');
    mensaje.className = 'ltr-aviso__mensaje';
    mensaje.textContent = o.mensaje;

    const botones = document.createElement('div');
    botones.className = 'ltr-aviso__botones';

    const btnVolver = document.createElement('button');
    btnVolver.type = 'button';
    btnVolver.className = 'ltr-aviso__btn ltr-aviso__btn--principal';
    btnVolver.textContent = o.volverTexto;

    let btnSeguir: HTMLButtonElement | null = null;
    if (!o.soloVolver) {
      btnSeguir = document.createElement('button');
      btnSeguir.type = 'button';
      btnSeguir.className = 'ltr-aviso__btn ltr-aviso__btn--sec';
      btnSeguir.textContent = o.seguirTexto ?? 'Seguir aquí';
    }

    const cerrar = () => {
      document.removeEventListener('keydown', alTeclear);
      fondo.remove();
      previo?.focus?.();
    };
    const volver = () => {
      cerrar();
      resolve('volver');
      window.location.href = o.volverHref;
    };
    const seguir = () => {
      if (o.soloVolver) return volver();
      cerrar();
      resolve('seguir');
      if (o.seguirHref) window.location.href = o.seguirHref;
    };

    function alTeclear(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        e.preventDefault();
        seguir();
      } else if (e.key === 'Tab') {
        // El foco se queda dentro del modal.
        const orden = btnSeguir ? [btnVolver, btnSeguir] : [btnVolver];
        const i = orden.indexOf(document.activeElement as HTMLButtonElement);
        e.preventDefault();
        const sig = e.shiftKey ? (i <= 0 ? orden.length - 1 : i - 1) : (i + 1) % orden.length;
        orden[sig].focus();
      }
    }

    btnVolver.addEventListener('click', volver);
    btnSeguir?.addEventListener('click', seguir);
    fondo.addEventListener('click', (e) => {
      if (e.target === fondo) seguir();
    });
    document.addEventListener('keydown', alTeclear);

    botones.append(btnVolver);
    if (btnSeguir) botones.append(btnSeguir);
    caja.append(icono, titulo, mensaje, botones);
    fondo.append(caja);
    document.body.append(fondo);
    btnVolver.focus();
  });
}