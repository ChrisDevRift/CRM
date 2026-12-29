// public/scripts/home/ltr-pickers.js
//
// Fecha y hora en celular: ventana de pantalla completa (ltr-sheet.js) con el MISMO diseño y la misma lógica
// que tus selectores de escritorio (replaceDateInput / replaceTimeInput en ui-widgets.js).
//
//  · LTR_PICKERS.date(inputId) / LTR_PICKERS.time(inputId) → devuelven true si tomaron el campo.
//    ui-widgets.js los llama justo donde antes salía con `return` en pantallas táctiles.
//  · Se apagan con window.LTR_SHEET_DATE = false / window.LTR_SHEET_TIME = false (el campo nativo vuelve a salir).
//  · PC no cambia: ahí siguen los popovers de escritorio.
//
// ── CÓMO PEDIR CAMBIOS AL CLIENTE (todo vive aquí) ──────────────────────────────────────────────────
//  1) Números y comportamiento  → bloque CFG de abajo (o window.LTR_PICKERS_CFG = { ... } en booking-state.js).
//  2) Colores / bordes          → variables --ltr-pk-* (ver bloque CSS), por ejemplo en global.css:
//        :root { --ltr-pk-main: #002855; --ltr-pk-accent: #d4af37; --ltr-pk-radius: 14px; }
//     El encabezado de la ventana usa las variables --ltr-sheet-* de ltr-sheet.js.
//  3) Textos                    → objeto L de cada selector.
(function () {
  "use strict";
  if (window.LTR_PICKERS) return;

  var CFG = {
    months: 18, // meses que se pueden recorrer hacia adelante (si el campo trae max, manda el max)
    weekStart: 0, // 0 = domingo, 1 = lunes
    showToday: true, // accesos rápidos "Hoy" y "Mañana" arriba del calendario
    pickDelay: 140, // ms que se ve marcado el día elegido antes de cerrar
    timeAutofocus: true, // hora: al abrirla con un toque, el cursor queda en la hora con el teclado numérico
    defaultPM: false, // hora: true = el selector abre con PM marcado cuando aún no hay hora (por defecto AM)
    confirmDay: true, // true: elegir un día solo lo marca y se confirma con "Listo". false: tocar un día lo guarda y cierra
    openTimeAfterDate: true, // al elegir la fecha se abre el selector de la hora de ese mismo servicio (si está vacía)
    timeOf: {
      fechaIda: "horaIda",
      fechaIdaRT: "horaIdaRT",
      fechaVuelta: "horaVuelta",
    }, // qué hora acompaña a cada fecha
    // Ida y vuelta en UN solo campo: se eligen las dos fechas en el mismo calendario.
    // Los dos <input> (ida y regreso) siguen existiendo con los mismos ids; solo se oculta el de regreso.
    // type: id del campo que dice si el viaje es redondo (vacío = el campo de inicio solo existe en redondo).
    // Al terminar un campo, abre el siguiente si está vacío (solo si lo hizo el cliente). enabled:false lo apaga.
    flow: { enabled: true, order: ["hq-from", "hq-to", "hq-date"], delay: 380 },
    range: true,
    ranges: [
      {
        start: "fechaIdaRT",
        end: "fechaVuelta",
        type: "",
        label: {
          sel: "#label-fecha-rt",
          es: "Fechas del servicio",
          en: "Service dates",
        },
      },
      {
        start: "hq-date",
        end: "hq-return",
        type: "hq-type",
        label: {
          sel: 'label[for="hq-date"] .hq-rt',
          es: "Llegada y salida",
          en: "Arrival & departure",
        },
      },
    ],
  };
  try {
    var user = window.LTR_PICKERS_CFG;
    if (user) for (var k in user) CFG[k] = user[k];
  } catch (e) {}

  var es =
    String(document.documentElement.lang || "")
      .toLowerCase()
      .indexOf("es") === 0;

  function mq(q) {
    try {
      return !!(window.matchMedia && window.matchMedia(q).matches);
    } catch (e) {
      return false;
    }
  }
  // Mismas condiciones que la ventana de lugares: celular o tableta chica con pantalla táctil
  function enabled(flag) {
    return (
      window[flag] !== false &&
      !!(window.LTR_SHEET && window.LTR_SHEET.open) &&
      mq("(hover: none) and (pointer: coarse)") &&
      mq("(max-width: 932px)")
    );
  }
  // ¿Hay otra ventana encima que no deja abrir esta? (la de "Datos y pago" sí permite abrir fecha/hora encima)
  function busy() {
    var S = window.LTR_SHEET;
    return S.canOpen ? !S.canOpen() : S.isOpen();
  }
  function el(tag, cls, html) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (html != null) n.innerHTML = html;
    return n;
  }
  var cap = function (s) {
    return s.charAt(0).toUpperCase() + s.slice(1);
  };
  var pad = function (n) {
    return String(n).padStart(2, "0");
  };

  // ═════════════════════════════════════════════════════════════
  //  RANGO (ida y vuelta en un solo campo) — lo comparten el calendario de celular (aquí) y el de PC (ui-widgets.js)
  // ═════════════════════════════════════════════════════════════
  var RT = {
    es: es,
    text: es
      ? {
          ph: "Selecciona fechas",
          ret: "Regreso",
          ida: "Ida",
          pick: "Elige el regreso",
          title: "Ida y regreso",
        }
      : {
          ph: "Select dates",
          ret: "Return",
          ida: "Start",
          pick: "Pick the return date",
          title: "Trip dates",
        },
    parse: function (v) {
      var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v || "");
      return m ? new Date(+m[1], +m[2] - 1, +m[3]) : null;
    },
    short: function (v, withYear) {
      var d = RT.parse(v);
      if (!d) return "";
      var o = { day: "numeric", month: "short" };
      if (withYear) o.year = "numeric";
      return new Intl.DateTimeFormat(es ? "es-MX" : "en-US", o)
        .format(d)
        .replace(/\./g, "");
    },
    // "19 nov → 24 nov 2026"
    label: function (a, b) {
      if (a && b) return RT.short(a) + " \u2192 " + RT.short(b, true);
      if (a) return RT.short(a) + " \u2192 " + RT.text.ret;
      return RT.text.ph;
    },
    pairOf: function (id) {
      if (CFG.range === false) return null;
      var l = CFG.ranges || [];
      for (var i = 0; i < l.length; i++) if (l[i].start === id) return l[i];
      return null;
    },
    endOf: function (id) {
      var l = CFG.ranges || [];
      for (var i = 0; i < l.length; i++) if (l[i].end === id) return l[i];
      return null;
    },
    // ¿el viaje es redondo ahora mismo? (en el hero el mismo campo sirve para sencillo y redondo)
    active: function (pair) {
      if (!pair) return false;
      if (!pair.type) return true;
      var t = document.getElementById(pair.type);
      return !!t && t.value === "REDONDO";
    },
    // Un toque en el calendario: devuelve el nuevo estado. done = ya hay ida y regreso
    step: function (st, v) {
      var a = st.a,
        b = st.b;
      if (!a || b) return { a: v, b: "", done: false }; // empieza de nuevo
      if (v < a) return { a: v, b: "", done: false }; // eligió una ida más temprana
      return { a: a, b: v, done: true };
    },
    // Se llama cuando el campo de inicio ya fue reemplazado por el visible: oculta el de regreso y ensancha el de inicio
    enable: function (pair, repaint) {
      pair.repaint = repaint;
      RT.css();
      var s = document.getElementById(pair.start),
        e = document.getElementById(pair.end);
      if (!s || !e) return;
      var q = ".input-wrapper, .hq-field";
      var sw = s.closest && s.closest(q),
        ew = e.closest && e.closest(q);
      if (sw) sw.classList.add("ltr-range-start");
      if (ew) ew.classList.add("ltr-range-end");
      var lb = pair.label && document.querySelector(pair.label.sel);
      if (lb) lb.textContent = es ? pair.label.es : pair.label.en;
      var t = pair.type && document.getElementById(pair.type);
      if (t) t.addEventListener("change", repaint);
      repaint();
    },
    // Alguien cambió el valor de un campo (ida o regreso): se repinta el campo visible
    changed: function (id) {
      var p = RT.pairOf(id) || RT.endOf(id);
      if (p && p.repaint) p.repaint();
    },
    // Si la validación apunta al campo de regreso (oculto), que apunte al de inicio
    errorTarget: function (el) {
      var p = el && RT.endOf(el.id);
      var s = p && document.getElementById(p.start);
      return p &&
        s &&
        RT.active(p) &&
        s.closest &&
        document.getElementById("wd-display-" + p.start)
        ? s
        : el;
    },
    css: function () {
      if (document.getElementById("ltr-range-css")) return;
      var st = document.createElement("style");
      st.id = "ltr-range-css";
      st.textContent =
        ".ltr-range-end{display:none!important}" +
        ".row-bottom-rt>.ltr-range-start{grid-column:span 2}" +
        "@media (max-width:550px){.ltr-time3 .row-bottom-rt>.ltr-range-start{grid-column:auto}}" +
        ".hq-dates>.ltr-range-start{grid-column:1/-1}" +
        /* PC: barra Ida | Regreso y días del rango */
        ".wd-rbar{display:-webkit-box;display:-webkit-flex;display:flex;margin-bottom:12px}" +
        ".wd-rc{-webkit-box-flex:1;-webkit-flex:1 1 0;flex:1 1 0;min-width:0;padding:8px 12px;border:1.5px solid #d6dbe3;border-radius:12px;background:#fff;text-align:left;cursor:pointer;font-family:var(--font-body)}" +
        ".wd-rc+.wd-rc{margin-left:8px}" +
        ".wd-rc small{display:block;font:700 10.5px var(--font-title,inherit);letter-spacing:.4px;text-transform:uppercase;color:#667085}" +
        ".wd-rc b{display:block;font:800 14px var(--font-body,inherit);color:var(--navy-bg,#002855);white-space:nowrap}" +
        ".wd-rc.is-on{border-color:var(--navy-bg,#002855);background:#e8eef8}" +
        ".wd-cal .wd-day.is-mid{background:var(--ltr-pk-range,rgba(212,175,55,.32));color:var(--navy-bg,#002855);font-weight:800}" +
        ".wd-cal .wd-day.is-start,.wd-cal .wd-day.is-end{background:var(--navy-bg,#002855);border-color:var(--navy-bg,#002855);color:#fff}";
      document.head.appendChild(st);
    },
  };
  window.LTR_RANGE = RT;

  // ═════════════════════════════════════════════════════════════
  //  AVANCE AUTOMÁTICO — al terminar un campo se abre el siguiente (si está vacío)
  //  Lo llaman: hero-quote.js (al elegir un lugar) y los calendarios (al confirmar la fecha).
  //  Nunca encadena más de un paso, nunca abre algo si hay una ventana abierta y solo reacciona
  //  a acciones del cliente (tocar/teclear en los últimos segundos), no a datos precargados.
  // ═════════════════════════════════════════════════════════════
  var lastGesture = 0;
  ["pointerdown", "touchstart", "keydown", "click"].forEach(function (ev) {
    document.addEventListener(
      ev,
      function () {
        lastGesture = Date.now();
      },
      true,
    );
  });
  function flowCfg() {
    var f = CFG.flow || {};
    return {
      enabled: f.enabled !== false,
      order: f.order || ["hq-from", "hq-to", "hq-date"],
      delay: f.delay == null ? 380 : f.delay,
    };
  }
  function flowVisible(el) {
    var box = el.closest && el.closest(".hq-ctl, .input-wrapper, .hq-field");
    var n = box || el;
    return !!(
      n.offsetParent ||
      (n.getClientRects && n.getClientRects().length)
    );
  }
  function flowOpen(id) {
    var el = document.getElementById(id);
    if (!el || el.value) return false; // ya tiene algo: no se molesta
    var disp = document.getElementById("wd-display-" + id);
    if (disp) {
      disp.click(); // fecha u hora (calendario propio)
      return true;
    }
    if (el.readOnly && el.hasAttribute("inputmode")) {
      // campo de lugar en celular: abre su ventana de búsqueda
      el.dispatchEvent(new Event("ltr:refresh"));
      return true;
    }
    if (mq("(hover: hover) and (pointer: fine)")) {
      el.focus(); // PC: el cursor pasa al siguiente campo (abre su lista de sugerencias)
      return true;
    }
    return false; // celular sin ventana: no se abre el teclado por sorpresa
  }
  var FLOW = {
    done: function (id) {
      var cfg = flowCfg();
      if (!cfg.enabled || Date.now() - lastGesture > 5000) return;
      var i = cfg.order.indexOf(id);
      var nextId = i < 0 ? "" : cfg.order[i + 1];
      if (!nextId) return;
      var tries = 0;
      (function attempt() {
        var el = document.getElementById(nextId);
        if (!el || el.value || !flowVisible(el)) return;
        var sheetBusy =
          window.LTR_SHEET &&
          window.LTR_SHEET.isOpen &&
          window.LTR_SHEET.isOpen();
        if (sheetBusy || document.querySelector(".wd-pop:not([hidden])")) {
          if (++tries < 8) setTimeout(attempt, 150); // espera a que termine de cerrarse la ventana anterior
          return;
        }
        flowOpen(nextId);
      })();
      // el primer intento ocurre tras el retraso: da tiempo a que la ventana actual se cierre
    },
  };
  window.LTR_ADVANCE = {
    done: function (id) {
      setTimeout(function () {
        FLOW.done(id);
      }, flowCfg().delay);
    },
  };

  // ── CSS (variables --ltr-pk-* para cambiar el look sin tocar el resto) ──
  var CSS =
    ".ltr-pk{" +
    "--lp-range:var(--ltr-pk-range,rgba(212,175,55,.32));--lp-main:var(--ltr-pk-main,var(--navy-bg,#002855));--lp-accent:var(--ltr-pk-accent,var(--gold,#d4af37));" +
    "--lp-on-main:var(--ltr-pk-on-main,#fff);--lp-day:var(--ltr-pk-day,#222);--lp-off:var(--ltr-pk-off,#c9ccd1);" +
    "--lp-soft:var(--ltr-pk-soft,#eef2f9);--lp-line:var(--ltr-pk-line,#ececec);--lp-muted:var(--ltr-pk-muted,#70757a);" +
    "--lp-r:var(--ltr-pk-radius,12px);--lp-bad:var(--ltr-pk-bad,#c0392b)}" +
    /* ── calendario ── */
    ".lp-week{flex:0 0 auto;display:grid;grid-template-columns:repeat(7,1fr);padding:10px 10px 6px;" +
    "background:#fff;border-bottom:1px solid var(--lp-line)}" +
    ".lp-week span{text-align:center;font:800 11px var(--font-title,inherit);text-transform:uppercase;color:#999}" +
    ".lp-scroll{position:relative;flex:1 1 auto;min-height:0;overflow-y:auto;overscroll-behavior:contain;" +
    "-webkit-overflow-scrolling:touch;padding:0 10px 16px}" +
    ".lp-m{padding-top:18px}" +
    ".lp-m h3{margin:0 0 8px 6px;font:800 16px var(--font-title,inherit);color:var(--lp-main)}" +
    ".lp-grid{display:grid;grid-template-columns:repeat(7,1fr);gap:4px 0}" +
    ".lp-d{justify-self:center;width:100%;max-width:46px;aspect-ratio:1;min-height:40px;padding:0;" +
    "border:1.5px solid transparent;border-radius:50%;background:transparent;font:600 16px var(--font-body,inherit);" +
    "color:var(--lp-day);cursor:pointer;-webkit-tap-highlight-color:transparent}" +
    ".lp-d:active:not(:disabled){background:var(--lp-soft)}" +
    ".lp-d.is-today{border-color:var(--lp-accent)}" +
    ".lp-d.is-ref{background:var(--lp-soft);color:var(--lp-main);font-weight:800}" +
    ".lp-d[aria-pressed=true]{background:var(--lp-main);border-color:var(--lp-main);color:var(--lp-on-main);font-weight:800}" +
    ".lp-d:disabled{color:var(--lp-off);text-decoration:line-through;cursor:default}" +
    ".lp-rbar{flex:0 0 auto;display:-webkit-box;display:-webkit-flex;display:flex;padding:12px 14px 6px;background:#fff}" +
    ".lp-rc{flex:1 1 0;min-width:0;padding:8px 12px;border:1.5px solid #e0e0e0;border-radius:var(--lp-r);background:#fff;text-align:left}" +
    ".lp-rc+.lp-rc{margin-left:10px}" +
    ".lp-rc small{display:block;font:700 11px var(--font-title,inherit);letter-spacing:.4px;text-transform:uppercase;color:var(--lp-muted)}" +
    ".lp-rc b{display:block;font:800 16px var(--font-body,inherit);color:var(--lp-main);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}" +
    ".lp-rc.is-on{border-color:var(--lp-main);background:var(--lp-soft)}" +
    ".lp-d.is-mid{background:var(--lp-range);color:var(--lp-main);font-weight:800}" +
    ".lp-d.is-start,.lp-d.is-end{background:var(--lp-main);border-color:var(--lp-main);color:var(--lp-on-main);font-weight:800}" +
    ".lp-quick{flex:0 0 auto;display:grid;grid-template-columns:1fr 1fr;gap:10px;padding:12px 14px 6px;background:#fff}" +
    ".lp-q{display:flex;align-items:center;justify-content:center;gap:6px;min-height:46px;padding:0 8px;" +
    "border:1.5px solid #e0e0e0;border-radius:999px;background:#fff;color:var(--lp-main);" +
    "font:800 15px var(--font-title,inherit);cursor:pointer;-webkit-tap-highlight-color:transparent}" +
    ".lp-q span{font:500 15px var(--font-body,inherit);color:var(--lp-muted)}" +
    ".lp-q:active:not(:disabled){background:var(--lp-soft)}" +
    ".lp-q:disabled{opacity:.4;cursor:default}" +
    ".lp-q[aria-pressed=true]{border-color:var(--lp-main);background:var(--lp-soft)}" +
    ".lp-foot{flex:0 0 auto;display:flex;align-items:center;justify-content:space-between;gap:10px;" +
    "padding:10px 14px;border-top:1px solid var(--lp-line);background:#fff}" +
    ".lp-link{min-height:44px;padding:0 14px;border:0;border-radius:var(--lp-r);background:transparent;" +
    "font:700 15px var(--font-body,inherit);color:var(--lp-muted);cursor:pointer}" +
    ".lp-link.is-main{color:var(--lp-main)}" +
    ".lp-link:disabled{opacity:.35;cursor:default}" +
    ".lp-link[hidden]{display:block;visibility:hidden}" +
    /* ── hora ── */
    ".lp-tabs{flex:0 0 auto;display:grid;grid-template-columns:repeat(4,1fr);gap:4px;margin:12px 14px 4px;padding:4px;" +
    "background:var(--light-gray,#f4f4f4);border-radius:var(--lp-r)}" +
    ".lp-tab{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:1px;min-height:52px;" +
    "padding:4px 2px;border:0;border-radius:calc(var(--lp-r) - 3px);background:transparent;color:#555;" +
    "font:700 13px var(--font-title,inherit);cursor:pointer;-webkit-tap-highlight-color:transparent}" +
    ".lp-tab small{font:600 10.5px var(--font-body,inherit);opacity:.75;white-space:nowrap}" +
    ".lp-tab[aria-pressed=true]{background:var(--lp-main);color:var(--lp-on-main)}" +
    ".lp-slots{flex:1 1 auto;min-height:0;overflow-y:auto;overscroll-behavior:contain;-webkit-overflow-scrolling:touch;" +
    "display:grid;grid-template-columns:repeat(3,1fr);gap:10px;align-content:start;padding:12px 14px 16px}" +
    ".lp-slot{min-height:54px;padding:0;border:1.5px solid #e0e0e0;border-radius:var(--lp-r);background:#fff;" +
    "font:700 16px var(--font-body,inherit);color:var(--lp-main);cursor:pointer;-webkit-tap-highlight-color:transparent}" +
    ".lp-slot:active{background:var(--lp-soft)}" +
    ".lp-slot[aria-pressed=true]{background:var(--lp-main);border-color:var(--lp-main);color:var(--lp-on-main)}" +
    ".lp-slot[aria-pressed=true]::before{content:'\\2713\\00a0';font-weight:800}" +
    /* escribir la hora (arriba, como en la propuesta) */
    ".lp-type{flex:0 0 auto;padding:14px 14px 0}" +
    ".lp-type label{display:block;margin:0 0 6px;font:800 14px var(--font-title,inherit);color:var(--lp-main)}" +
    ".lp-type input{display:block;width:100%;box-sizing:border-box;height:52px;padding:0 14px;border:1.5px solid #ccc;" +
    "border-radius:var(--lp-r);background:#fff;outline:0;font:600 16px var(--font-body,inherit);color:#333}" /* 16px: Safari no hace zoom */ +
    ".lp-type input:focus{border-color:var(--lp-main);box-shadow:0 0 0 2px rgba(0,40,85,.2)}" +
    ".lp-prev{min-height:22px;margin-top:6px;font:700 13.5px var(--font-body,inherit);color:var(--ltr-pk-good,#1a7f37)}" +
    ".lp-prev:not(:empty)::before{content:'\\2713\\00a0'}" +
    ".lp-prev.is-error{color:var(--lp-bad)}" +
    ".lp-prev.is-error::before{content:'!\\00a0'}" +
    /* pie: Borrar + Listo · hora */
    ".lp-tfoot{flex:0 0 auto;display:flex;gap:10px;padding:10px 14px 12px;border-top:1px solid var(--lp-line);background:#fff}" +
    ".lp-clear{flex:0 0 auto;min-width:92px;height:52px;padding:0 16px;border:1.5px solid #e0e0e0;border-radius:var(--lp-r);" +
    "background:#fff;color:var(--lp-main);font:700 15px var(--font-body,inherit);cursor:pointer}" +
    ".lp-clear[hidden]{display:block;visibility:hidden}" +
    ".lp-ok{flex:1 1 auto;min-width:0;height:52px;padding:0 18px;border:0;border-radius:var(--lp-r);" +
    "background:var(--lp-main);color:var(--lp-on-main);font:800 16px var(--font-title,inherit);cursor:pointer}" +
    ".lp-ok:disabled{opacity:.35;cursor:default}" +
    /* ── hora: se escriben la hora y los minutos con el teclado (numérico en celular) ── */
    ".lp-tp{display:block;box-sizing:border-box;padding:14px;flex:0 1 auto;min-height:0;overflow-y:auto;-webkit-overflow-scrolling:touch}" +
    ".lp-th{display:flex;align-items:flex-end;justify-content:space-between;gap:12px}" +
    ".lp-tb{display:flex;align-items:flex-end;gap:8px}" +
    ".lp-tf{display:flex;flex-direction:column;gap:6px}" +
    ".lp-tl{font:800 12px var(--font-title,inherit);letter-spacing:.4px;text-transform:uppercase;color:var(--lp-muted)}" +
    ".lp-tin{width:88px;height:64px;box-sizing:border-box;padding:0;text-align:center;border:2px solid var(--lp-line);" +
    "border-radius:var(--lp-r);outline:0;background:#fff;font:800 30px var(--font-title,inherit);color:var(--lp-main);" +
    "-moz-appearance:textfield;appearance:textfield;caret-color:var(--lp-accent)}" /* 30px: Safari no hace zoom */ +
    ".lp-tin::placeholder{color:#c3c7cc}" +
    ".lp-tin:focus{border-color:var(--lp-accent);background:var(--ltr-pk-hi,rgba(212,175,55,.12));box-shadow:0 0 0 3px rgba(212,175,55,.25)}" +
    ".lp-tc{padding-bottom:12px;font:800 28px var(--font-title,inherit);color:var(--lp-main)}" +
    ".lp-ap{display:flex;flex-direction:column;gap:6px;padding:6px;background:var(--light-gray,#f4f4f4);border-radius:calc(var(--lp-r) + 4px)}" +
    ".lp-apb{min-width:112px;height:48px;padding:0 16px;border:0;border-radius:var(--lp-r);background:transparent;" +
    "font:800 20px var(--font-title,inherit);color:#555;cursor:pointer;-webkit-tap-highlight-color:transparent}" +
    ".lp-apb[aria-pressed=true]{background:var(--lp-main);color:var(--lp-on-main)}" +
    ".lp-mt{margin:12px 0 0;font:500 13px var(--font-body,inherit);color:var(--lp-muted)}" +
    ".lp-mt.is-error{color:var(--lp-bad);font-weight:700}" +
    ".lp-pv{min-height:22px;margin-top:6px;font:700 14px var(--font-body,inherit);color:var(--ltr-pk-good,#1a7f37)}" +
    ".lp-pv:not(:empty)::before{content:'\\2713\\00a0'}" +
    ".lp-tp .lp-tfoot{margin-top:12px;padding:12px 0 0}" +
    ".lp-tp.is-pc{padding:2px}" +
    ".lp-tp.is-pc .lp-tin{height:52px;width:80px;font-size:26px}" +
    ".lp-tp.is-pc .lp-clear,.lp-tp.is-pc .lp-ok{height:44px}" +
    ".lp-tp.is-pc .lp-tfoot{padding-top:10px}" +
    ".lp-tp.is-pc .lp-tfoot{padding-top:10px}" +
    ".lp-tp.is-pc .lp-apb{min-width:84px;height:36px;font-size:16px}";

  function injectCSS() {
    if (document.getElementById("ltr-pk-css")) return;
    var s = document.createElement("style");
    s.id = "ltr-pk-css";
    s.textContent = CSS;
    document.head.appendChild(s);
  }

  // ── Campo visible: idéntico al de escritorio (.wd-display) para que se vea igual que el resto ──
  function makeField(inputId, icon, paint, open) {
    var input = document.getElementById(inputId);
    if (!input || document.getElementById("wd-display-" + inputId)) return null;
    var display = el("div", "wd-display");
    display.id = "wd-display-" + inputId;
    display.tabIndex = 0;
    display.setAttribute("role", "button");
    display.setAttribute("aria-haspopup", "dialog");
    display.setAttribute("aria-expanded", "false");
    display.innerHTML =
      '<span id="wd-txt-' +
      inputId +
      '"></span><i class="far ' +
      icon +
      ' wd-display-icon" aria-hidden="true"></i>';
    var txt = display.firstElementChild;
    var f = {
      input: input,
      display: display,
      txt: txt,
      repaint: function () {
        paint(input.value, txt);
      },
    };

    // Si otro script asigna input.value (toggleVuelta, precarga…), el campo visible se actualiza solo
    var nv = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    );
    Object.defineProperty(input, "value", {
      configurable: true,
      get: function () {
        return nv.get.call(this);
      },
      set: function (v) {
        nv.set.call(this, v);
        f.repaint();
        RT.changed(input.id);
      },
    });
    input.addEventListener("input", function () {
      f.repaint();
      RT.changed(input.id);
    });
    input.style.display = "none";
    input.parentNode.insertBefore(display, input.nextSibling);
    f.repaint();

    // Todo el recuadro del campo recibe el toque (no solo el texto)
    var wrap =
      (input.closest && input.closest(".input-wrapper, .hq-ctl")) || display;
    wrap.addEventListener("click", function (e) {
      var t = e.target;
      if (
        t &&
        t.closest &&
        !display.contains(t) &&
        t.closest("button,select,a")
      )
        return;
      e.preventDefault();
      if (busy()) return;
      open(f, e.isTrusted);
    });
    display.addEventListener("keydown", function (e) {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        if (!busy()) open(f, true);
      }
    });
    return f;
  }

  function fire(input, change) {
    input.dispatchEvent(new Event("input", { bubbles: true }));
    if (change) input.dispatchEvent(new Event("change", { bubbles: true }));
  }

  // Al elegir la fecha de un servicio se abre su hora (si ya está en pantalla y todavía vacía)
  function openPairedTime(dateId) {
    if (!CFG.openTimeAfterDate) return;
    var tid = CFG.timeOf && CFG.timeOf[dateId];
    if (!tid) return;
    var t = document.getElementById(tid);
    var d = document.getElementById("wd-display-" + tid);
    if (!t || !d || t.value || !d.offsetParent) return;
    setTimeout(function () {
      if (!busy()) d.click();
    }, 120);
  }

  // ════════════════════════════════════════════════════════════════════
  //  FECHA
  // ════════════════════════════════════════════════════════════════════
  function date(inputId) {
    if (!enabled("LTR_SHEET_DATE")) return false;
    if (document.getElementById("wd-display-" + inputId)) return true;
    var input0 = document.getElementById(inputId);
    if (!input0) return false;
    injectCSS();

    var loc = es ? "es-MX" : "en-US";
    var isReturn = /vuelta|return/i.test(inputId);
    var L = es
      ? {
          title: isReturn ? "Fecha de regreso" : "Selecciona la fecha",
          placeholder: "Selecciona fecha",
          clear: "Borrar",
          ok: "Listo",
          today: "Hoy",
          tomorrow: "Mañana",
        }
      : {
          title: isReturn ? "Return date" : "Select a date",
          placeholder: "Select date",
          clear: "Clear",
          ok: "Done",
          today: "Today",
          tomorrow: "Tomorrow",
        };
    var iso = function (y, m, d) {
      return y + "-" + pad(m + 1) + "-" + pad(d);
    };
    var parseISO = function (s) {
      var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s || "");
      return m ? { y: +m[1], m: +m[2] - 1, d: +m[3] } : null;
    };
    var todayISO = function () {
      var t = new Date();
      return iso(t.getFullYear(), t.getMonth(), t.getDate());
    };
    var monthFmt = new Intl.DateTimeFormat(loc, {
      month: "long",
      year: "numeric",
    });
    var showFmt = new Intl.DateTimeFormat(loc, {
      day: "numeric",
      month: "short",
      year: "numeric",
    });
    var wdFmt = new Intl.DateTimeFormat(loc, { weekday: "short" });
    var longFmt = new Intl.DateTimeFormat(loc, {
      weekday: "short",
      month: "short",
      day: "numeric",
    });
    var clean = function (t) {
      return t.replace(/\./g, "");
    };
    var weekdays = [];
    for (var i = 0; i < 7; i++)
      weekdays.push(
        wdFmt
          .format(new Date(2023, 0, 1 + ((i + CFG.weekStart) % 7))) // 2023-01-01 es domingo
          .replace(".", "")
          .slice(0, 2),
      );

    // Ida de la que depende esta fecha de regreso (la vuelta no puede ser antes de la ida)
    var depId =
      inputId === "fechaVuelta"
        ? "fechaIda"
        : inputId === "hq-return"
          ? "hq-date"
          : null;
    function depISO() {
      var d = depId && document.getElementById(depId);
      return d && d.value ? d.value : "";
    }
    function minISO(input) {
      var min = input.min || todayISO();
      var dep = depISO();
      if (dep && dep > min) min = dep;
      return min;
    }

    var pair = RT.pairOf(inputId); // si este campo es el inicio de un rango (ida y regreso en uno)
    function paint(v, txt) {
      if (pair && RT.active(pair)) {
        var eEl = document.getElementById(pair.end);
        txt.textContent = RT.label(v, eEl ? eEl.value : "");
        txt.style.color = v ? "#333" : "#aaa";
        return;
      }
      var p = parseISO(v);
      if (p) {
        txt.textContent = showFmt.format(new Date(p.y, p.m, p.d));
        txt.style.color = "#333";
      } else {
        txt.textContent = L.placeholder;
        txt.style.color = "#aaa";
      }
    }

    function open(f) {
      var input = f.input;
      var min = minISO(input);
      var max = input.max || "";
      var sel = input.value;
      var rng = pair && RT.active(pair); // modo rango: se eligen ida y regreso aquí mismo
      var endIn = rng ? document.getElementById(pair.end) : null;
      var ra = sel,
        rb = endIn ? endIn.value : "";
      var today = todayISO();
      var ref = rng ? "" : depISO();
      var minP = parseISO(min) || parseISO(today);
      var maxP = parseISO(max);
      var selP = parseISO(sel);
      var lastP = parseISO(rb) || selP;

      // Rango de meses: desde el mínimo; hasta el max del campo, o CFG.months, o hasta incluir la fecha elegida
      var count = CFG.months;
      if (maxP)
        count = Math.min(36, (maxP.y - minP.y) * 12 + (maxP.m - minP.m) + 1);
      if (lastP)
        count = Math.max(
          count,
          (lastP.y - minP.y) * 12 + (lastP.m - minP.m) + 1,
        );
      count = Math.max(1, count);

      var html = "";
      for (var k = 0; k < count; k++) {
        var base = new Date(minP.y, minP.m + k, 1);
        var vy = base.getFullYear(),
          vm = base.getMonth();
        var days = new Date(vy, vm + 1, 0).getDate();
        // el primer mes empieza en la semana de hoy: sin filas enteras de días pasados
        var first = 1;
        if (k === 0) {
          var wd0 =
            (new Date(minP.y, minP.m, minP.d).getDay() - CFG.weekStart + 7) % 7;
          first = Math.max(1, minP.d - wd0);
        }
        var lead = (new Date(vy, vm, first).getDay() - CFG.weekStart + 7) % 7;
        var cells = "";
        for (var e = 0; e < lead; e++) cells += "<span></span>";
        for (var d = first; d <= days; d++) {
          var v = iso(vy, vm, d);
          var off = v < min || (max && v > max);
          cells +=
            '<button type="button" class="lp-d' +
            (v === today ? " is-today" : "") +
            (ref && v === ref && v !== sel ? " is-ref" : "") +
            (rng ? rangeCls(v, ra, rb) : "") +
            '" data-iso="' +
            v +
            '" aria-pressed="' +
            (rng ? v === ra || v === rb : v === sel) +
            '"' +
            (off ? " disabled" : "") +
            ">" +
            d +
            "</button>";
        }
        html +=
          '<section class="lp-m" data-m="' +
          vy +
          "-" +
          pad(vm + 1) +
          '"><h3>' +
          cap(monthFmt.format(base)) +
          '</h3><div class="lp-grid">' +
          cells +
          "</div></section>";
      }
      var tmw = (function () {
        var t = new Date();
        t.setDate(t.getDate() + 1);
        return iso(t.getFullYear(), t.getMonth(), t.getDate());
      })();
      var quickOff = function (v) {
        return v < min || (max && v > max);
      };
      var chip = function (v, label) {
        var p = parseISO(v);
        var dt = new Date(p.y, p.m, p.d);
        return (
          '<button type="button" class="lp-q" data-iso="' +
          v +
          '" aria-pressed="' +
          (v === sel) +
          '"' +
          (quickOff(v) ? " disabled" : "") +
          ">" +
          label +
          "<span>" +
          clean(wdFmt.format(dt)) +
          " " +
          p.d +
          "</span></button>"
        );
      };
      var committed = false; // true si se eligió una fecha (para abrir la hora después)
      function rangeCls(v, a, b) {
        if (v === a) return " is-start";
        if (v === b) return " is-end";
        return a && b && v > a && v < b ? " is-mid" : "";
      }
      var rbarHTML = function () {
        return (
          '<div class="lp-rbar"><div class="lp-rc" data-k="a"><small>' +
          RT.text.ida +
          "</small><b></b></div>" +
          '<div class="lp-rc" data-k="b"><small>' +
          RT.text.ret +
          "</small><b></b></div></div>"
        );
      };

      f.display.setAttribute("aria-expanded", "true");
      window.LTR_SHEET.open({
        title: rng ? RT.text.title : L.title,
        icon: "close",
        onClose: function () {
          f.display.setAttribute("aria-expanded", "false");
          if (committed) {
            openPairedTime(inputId);
            if (window.LTR_ADVANCE) window.LTR_ADVANCE.done(inputId);
          }
        },
        build: function (body, api) {
          body.classList.add("ltr-pk");
          body.innerHTML =
            (rng
              ? rbarHTML()
              : CFG.showToday
                ? '<div class="lp-quick">' +
                  chip(today, L.today) +
                  chip(tmw, L.tomorrow) +
                  "</div>"
                : "") +
            '<div class="lp-week">' +
            weekdays
              .map(function (w) {
                return "<span>" + w + "</span>";
              })
              .join("") +
            "</div>" +
            '<div class="lp-scroll">' +
            html +
            "</div>" +
            '<div class="lp-tfoot"><button type="button" class="lp-clear"' +
            (sel || rb ? "" : " hidden") +
            ">" +
            L.clear +
            '</button><button type="button" class="lp-ok" disabled>' +
            L.ok +
            "</button></div>";
          var scroll = body.querySelector(".lp-scroll");
          var ok = body.querySelector(".lp-ok");
          var mark = sel; // fecha marcada ahora mismo

          function syncOk() {
            if (rng) {
              ok.disabled = !(ra && rb);
              ok.textContent =
                ra && rb
                  ? L.ok + " · " + RT.label(ra, rb)
                  : ra
                    ? RT.text.pick
                    : L.ok;
              return;
            }
            ok.disabled = !mark;
            var p = parseISO(mark);
            ok.textContent = p
              ? L.ok + " · " + clean(longFmt.format(new Date(p.y, p.m, p.d)))
              : L.ok;
          }
          function apply(v) {
            f.input.value = v; // el setter repinta el campo visible
            fire(f.input, true);
          }
          // ── rango ──
          function paintRange() {
            var all = body.querySelectorAll(".lp-d");
            for (var q = 0; q < all.length; q++) {
              var v = all[q].dataset.iso;
              all[q].className =
                all[q].className.replace(/\s?is-(start|end|mid)/g, "") +
                rangeCls(v, ra, rb);
              all[q].setAttribute("aria-pressed", String(v === ra || v === rb));
            }
            var cells = body.querySelectorAll(".lp-rc");
            if (cells.length) {
              cells[0].querySelector("b").textContent = ra ? RT.short(ra) : "—";
              cells[1].querySelector("b").textContent = rb
                ? RT.short(rb, true)
                : "—";
              cells[0].className = "lp-rc" + (ra && !rb ? "" : " is-on");
              cells[1].className = "lp-rc" + (ra && !rb ? " is-on" : "");
            }
            body.querySelector(".lp-clear").hidden = !(ra || rb);
            syncOk();
          }
          function applyRange(a, b) {
            f.input.value = a;
            fire(f.input, true);
            endIn.value = b; // el setter repinta el campo visible
            fire(endIn, true);
          }
          function chooseRange(v) {
            var st = RT.step({ a: ra, b: rb }, v);
            ra = st.a;
            rb = st.b;
            paintRange();
            if (st.done && !CFG.confirmDay) {
              applyRange(ra, rb);
              committed = true;
              setTimeout(api.close, CFG.pickDelay);
            }
          }
          function choose(v) {
            mark = v;
            var all = body.querySelectorAll(".lp-d,.lp-q");
            for (var q = 0; q < all.length; q++)
              all[q].setAttribute(
                "aria-pressed",
                String(all[q].dataset.iso === v),
              );
            syncOk();
            if (!CFG.confirmDay) {
              apply(v);
              committed = true;
              setTimeout(api.close, CFG.pickDelay);
            }
          }
          body.addEventListener("click", function (ev) {
            var b = ev.target.closest && ev.target.closest(".lp-d,.lp-q");
            if (!b || b.disabled) return;
            if (rng) chooseRange(b.dataset.iso);
            else choose(b.dataset.iso);
          });
          ok.addEventListener("click", function () {
            if (rng) {
              if (!(ra && rb)) return;
              applyRange(ra, rb);
              committed = true;
              api.close();
              return;
            }
            if (!mark) return;
            apply(mark);
            committed = true;
            api.close();
          });
          body
            .querySelector(".lp-clear")
            .addEventListener("click", function () {
              if (rng) applyRange("", "");
              else apply("");
              api.close();
            });
          if (rng) paintRange();
          else syncOk();

          // Abre en el mes de la fecha elegida (o del mínimo) sin animación
          var key = selP ? selP.y + "-" + pad(selP.m + 1) : "";
          var target =
            key && scroll.querySelector('.lp-m[data-m="' + key + '"]');
          if (target) scroll.scrollTop = Math.max(0, target.offsetTop - 4);
        },
      });
    }

    var field = makeField(inputId, "fa-calendar", paint, open);
    if (field && pair) RT.enable(pair, field.repaint); // oculta el campo de regreso y ensancha este
    return !!field;
  }

  // ════════════════════════════════════════════════════════════════════
  //  HORA
  //  Panel compartido (celular en ventana de pantalla completa + popover de PC en ui-widgets.js):
  //  1) se toca la hora (1–12)  2) se escriben los minutos (00–59) con teclado numérico.  AM/PM siempre a la vista.
  // ════════════════════════════════════════════════════════════════════
  var tpUid = 0;
  function timePanel(container, o) {
    injectCSS();
    o = o || {};
    var T = es
      ? {
          hint: "Escribe la hora y los minutos (00 a 59)",
          bad: "Los minutos van de 00 a 59",
          pick: "Recogida a las ",
          clear: "Borrar",
          ok: "Listo",
          hr: "Hora",
          mn: "Minutos",
        }
      : {
          hint: "Type the hour and the minutes (00 to 59)",
          bad: "Minutes go from 00 to 59",
          pick: "Pickup at ",
          clear: "Clear",
          ok: "Done",
          hr: "Hour",
          mn: "Minutes",
        };
    var uid = "lp-t" + ++tpUid;
    var root = el("div", "ltr-pk lp-tp" + (o.pc ? " is-pc" : ""));
    root.setAttribute("role", "group");
    var attrs =
      ' type="text" inputmode="numeric" pattern="[0-9]*" maxlength="2" autocomplete="off" autocorrect="off" spellcheck="false"';
    root.innerHTML =
      '<div class="lp-th"><div class="lp-tb">' +
      '<div class="lp-tf"><label class="lp-tl" for="' +
      uid +
      'h">' +
      T.hr +
      "</label>" +
      '<input id="' +
      uid +
      'h" class="lp-tin lp-hin"' +
      attrs +
      ' enterkeyhint="next" placeholder="--"></div>' +
      '<span class="lp-tc">:</span>' +
      '<div class="lp-tf"><label class="lp-tl" for="' +
      uid +
      'm">' +
      T.mn +
      "</label>" +
      '<input id="' +
      uid +
      'm" class="lp-tin lp-min"' +
      attrs +
      ' enterkeyhint="done" placeholder="00"></div></div>' +
      '<div class="lp-ap"><button type="button" class="lp-apb" data-ap="AM">AM</button>' +
      '<button type="button" class="lp-apb" data-ap="PM">PM</button></div></div>' +
      '<div class="lp-mt"></div><div class="lp-pv" aria-live="polite"></div>' +
      '<div class="lp-tfoot"><button type="button" class="lp-clear">' +
      T.clear +
      "</button>" +
      '<button type="button" class="lp-ok" disabled>' +
      T.ok +
      "</button></div>";
    container.appendChild(root);

    var q = function (s) {
      return root.querySelector(s);
    };
    var hin = q(".lp-hin"),
      min = q(".lp-min"),
      mt = q(".lp-mt"),
      pv = q(".lp-pv"),
      ok = q(".lp-ok");
    var aps = root.querySelectorAll(".lp-apb");

    var st = { h: 0, m: "", ap: CFG.defaultPM ? "PM" : "AM" };
    var v = /^(\d{1,2}):(\d{2})/.exec(o.value || "");
    if (v) {
      var h24 = +v[1];
      st.h = h24 % 12 || 12;
      st.ap = h24 >= 12 ? "PM" : "AM";
      st.m = v[2];
    }

    function minOk() {
      return st.m === "" || +st.m <= 59;
    }
    function current() {
      if (!st.h || !minOk()) return "";
      return (
        pad((st.h % 12) + (st.ap === "PM" ? 12 : 0)) +
        ":" +
        pad(st.m === "" ? 0 : +st.m)
      );
    }
    function label() {
      return st.h + ":" + pad(st.m === "" ? 0 : +st.m) + " " + st.ap;
    }
    function render() {
      var hv = st.h ? String(st.h) : "";
      if (hin.value !== hv) hin.value = hv;
      if (min.value !== st.m) min.value = st.m;
      for (var j = 0; j < aps.length; j++)
        aps[j].setAttribute(
          "aria-pressed",
          String(aps[j].getAttribute("data-ap") === st.ap),
        );
      var bad = !minOk();
      mt.textContent = bad ? T.bad : T.hint;
      mt.className = "lp-mt" + (bad ? " is-error" : "");
      pv.textContent = current() ? T.pick + label() : "";
      ok.disabled = !current();
      ok.textContent = current() ? T.ok + " · " + label() : T.ok;
      if (o.onLayout) o.onLayout();
    }
    function focusEl(n, sel) {
      try {
        n.focus({ preventScroll: true });
        if (sel && n.select) n.select();
      } catch (e) {}
    }
    function setMin(d) {
      if (d.length === 1 && +d > 5) d = "0" + d; // 7 → 07 (no puede haber 70+ minutos)
      st.m = d;
    }

    // Hora: 2–9 pasa solo a los minutos; "1" espera al segundo dígito (10, 11, 12). Si después del 1 llega 3–9
    // ("135", "1035"), el dígito ya es de los minutos. ":", espacio, punto o Enter también pasan a los minutos.
    hin.addEventListener("input", function () {
      var d = hin.value.replace(/\D/g, "").slice(0, 2);
      var go = false,
        carry = "";
      if (d.length === 1) {
        if (d === "0") {
          st.h = 0;
        } else {
          st.h = +d;
          go = +d >= 2;
        }
      } else if (d.length === 2) {
        var n = +d;
        if (d.charAt(0) === "0") {
          st.h = +d.charAt(1);
          go = st.h > 0;
        } else if (n >= 10 && n <= 12) {
          st.h = n;
          go = true;
        } else {
          st.h = +d.charAt(0);
          carry = d.charAt(1);
          go = true;
        }
      } else st.h = 0;
      if (carry) setMin(carry);
      render();
      if (go) focusEl(min, !carry);
    });
    hin.addEventListener("keydown", function (ev) {
      var k = ev.key;
      if (k === "Enter" || k === ":" || k === "." || k === " " || k === ",") {
        ev.preventDefault();
        if (st.h) focusEl(min, true);
      }
    });
    min.addEventListener("input", function () {
      setMin(min.value.replace(/\D/g, "").slice(0, 2));
      render();
    });
    min.addEventListener("keydown", function (ev) {
      if (ev.key === "Enter") {
        ev.preventDefault();
        if (current() && o.onDone) o.onDone(current());
        else if (!st.h) focusEl(hin, true);
      } else if (ev.key === "Backspace" && min.value === "") {
        ev.preventDefault();
        focusEl(hin, true); // sin minutos que borrar: regresa a la hora
      }
    });
    // En ambos campos: "a" / "p" cambian AM / PM (teclado físico)
    function ampmKey(ev) {
      var k = (ev.key || "").toLowerCase();
      if (k === "a" || k === "p") {
        ev.preventDefault();
        st.ap = k === "p" ? "PM" : "AM";
        render();
      }
    }
    hin.addEventListener("keydown", ampmKey);
    min.addEventListener("keydown", ampmKey);
    // Tocar un campo con hora/minutos ya escritos los selecciona: lo que se teclee los reemplaza
    [hin, min].forEach(function (n) {
      n.addEventListener("click", function () {
        try {
          if (n.value && n.select) n.select();
        } catch (e) {}
      });
    });
    root.querySelector(".lp-ap").addEventListener("click", function (ev) {
      var b = ev.target.closest && ev.target.closest(".lp-apb");
      if (!b) return;
      st.ap = b.getAttribute("data-ap");
      render();
    });
    ok.addEventListener("click", function () {
      if (current() && o.onDone) o.onDone(current());
    });
    q(".lp-clear").addEventListener("click", function () {
      if (o.onClear) o.onClear();
    });

    render();
    if (o.autofocus) focusEl(hin, true);
    return {
      root: root,
      focus: function () {
        focusEl(hin, true);
      },
    };
  }

  function time(inputId) {
    if (!enabled("LTR_SHEET_TIME")) return false;
    if (document.getElementById("wd-display-" + inputId)) return true;
    var input0 = document.getElementById(inputId);
    if (!input0) return false;
    injectCSS();

    var isReturn = /vuelta|return/i.test(inputId);
    var L = es
      ? {
          title: isReturn ? "Hora de regreso" : "Selecciona la hora",
          empty: "Selecciona la hora",
        }
      : {
          title: isReturn ? "Return time" : "Select a time",
          empty: "Select a time",
        };

    function from24h(val) {
      var parts = String(val).split(":");
      var h = parseInt(parts[0] || 0, 10);
      var m = pad(parseInt(parts[1] || 0, 10));
      var ap = h >= 12 ? "PM" : "AM";
      if (h === 0) h = 12;
      else if (h > 12) h -= 12;
      return { h: pad(h), m: m, ap: ap };
    }
    function paint(v, txt) {
      if (v) {
        var t = from24h(v);
        txt.textContent = t.h + ":" + t.m + " " + t.ap;
        txt.style.color = "#333";
      } else {
        txt.textContent = L.empty;
        txt.style.color = "#aaa";
      }
    }

    function open(f, trusted) {
      var cur = String(f.input.value || "").slice(0, 5);
      f.display.setAttribute("aria-expanded", "true");
      window.LTR_SHEET.open({
        title: L.title,
        icon: "close",
        onClose: function () {
          f.display.setAttribute("aria-expanded", "false");
        },
        build: function (body, api) {
          body.classList.add("ltr-pk");
          // El teclado numérico se abre solo si la ventana la abrió un toque real del cliente (en iPhone, un foco que no
          // viene de un toque deja el campo "enfocado" sin teclado). Si la abrió el avance automático, se toca la hora.
          timePanel(body, {
            value: cur,
            autofocus: !!trusted && CFG.timeAutofocus !== false,
            onDone: function (hhmm) {
              f.input.value = hhmm; // el setter repinta el campo visible
              fire(f.input, false);
              api.close();
            },
            onClear: function () {
              f.input.value = "";
              fire(f.input, false);
              api.close();
            },
          });
        },
      });
    }

    return !!makeField(inputId, "fa-clock", paint, open);
  }

  // Red de seguridad: toma los campos fecha/hora que ui-widgets.js no haya convertido todavía.
  // Para dejar un campo nativo a propósito: <input type="date" data-ltr-native>
  function scan() {
    var list = document.querySelectorAll(
      'input[type="date"], input[type="time"]',
    );
    for (var i = 0; i < list.length; i++) {
      var n = list[i];
      if (
        !n.id ||
        n.hasAttribute("data-ltr-native") ||
        document.getElementById("wd-display-" + n.id)
      )
        continue;
      try {
        if (n.type === "time") time(n.id);
        else date(n.id);
      } catch (e) {}
    }
  }
  if (document.readyState === "loading")
    document.addEventListener("DOMContentLoaded", scan);
  else scan();
  window.addEventListener("load", scan);

  window.LTR_PICKERS = {
    date: date,
    time: time,
    timePanel: timePanel,
    scan: scan,
    config: CFG,
  };
})();
