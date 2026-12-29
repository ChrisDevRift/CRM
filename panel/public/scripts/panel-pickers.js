// panel/public/scripts/panel-pickers.js
// Fecha y hora con el diseño del sitio. Solo escritorio con mouse; en táctil queda el nativo.
// Opt-out: <input type="date" data-ltr-native>. Cierra al elegir un día: data-instant.
(function () {
  "use strict";
  if (window.__panelPickers) return;
  window.__panelPickers = true;
  if (!window.matchMedia || !window.matchMedia("(hover: hover) and (pointer: fine)").matches) return;

  var LOC = "es-MX";
  var L = {
    fechaVacia: "Selecciona fecha", horaVacia: "Selecciona hora", borrar: "Borrar", listo: "Listo",
    hoy: "Hoy", manana: "Mañana", prev: "Mes anterior", next: "Mes siguiente",
    titFecha: "Selecciona la fecha", titHora: "Selecciona la hora",
  };
  var SVG = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">';
  var ICON_CAL = SVG + '<rect x="3" y="4" width="18" height="18" rx="2"/><path d="M16 2v4M8 2v4M3 10h18"/></svg>';
  var ICON_CLOCK = SVG + '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>';

  var pad = function (n) { return String(n).padStart(2, "0"); };
  var iso = function (y, m, d) { return y + "-" + pad(m + 1) + "-" + pad(d); };
  var parseISO = function (s) {
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s || "");
    return m ? { y: +m[1], m: +m[2] - 1, d: +m[3] } : null;
  };
  var todayISO = function () { var t = new Date(); return iso(t.getFullYear(), t.getMonth(), t.getDate()); };
  var tomorrowISO = function () { var t = new Date(); t.setDate(t.getDate() + 1); return iso(t.getFullYear(), t.getMonth(), t.getDate()); };
  var cap = function (s) { return s.charAt(0).toUpperCase() + s.slice(1); };
  function from24h(val) {
    var p = String(val || "").split(":");
    var h = parseInt(p[0] || 0, 10);
    var m = pad(parseInt(p[1] || 0, 10));
    var ap = h >= 12 ? "PM" : "AM";
    if (h === 0) h = 12; else if (h > 12) h -= 12;
    return { h: pad(h), m: m, ap: ap };
  }
  function fire(input, name) { input.dispatchEvent(new Event(name, { bubbles: true })); }

  // ── Campo visible que reemplaza al input ──
  function makeField(input, icon) {
    var display = document.createElement("div");
    if (input.id) display.id = "wd-display-" + input.id;
    display.className = "wd-display";
    display.tabIndex = 0;
    display.setAttribute("role", "button");
    display.setAttribute("aria-haspopup", "dialog");
    display.setAttribute("aria-expanded", "false");
    var lab = input.getAttribute("aria-label");
    if (lab) display.setAttribute("aria-label", lab);
    var txt = document.createElement("span");
    txt.className = "wd-display-txt";
    var ic = document.createElement("span");
    ic.className = "wd-display-icon";
    ic.setAttribute("aria-hidden", "true");
    ic.innerHTML = icon;
    display.appendChild(txt);
    display.appendChild(ic);
    input.style.display = "none";
    input.parentNode.insertBefore(display, input.nextSibling);
    return { display: display, txt: txt };
  }

  // Si otro script hace input.value = "...", el campo visible se repinta solo
  function hookValue(input, paint) {
    var nv = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value");
    Object.defineProperty(input, "value", {
      configurable: true,
      get: function () { return nv.get.call(this); },
      set: function (v) { nv.set.call(this, v); paint(); },
    });
  }

  function makePop(cls, label) {
    var pop = document.createElement("div");
    pop.className = "wd-pop " + cls;
    pop.hidden = true;
    pop.setAttribute("role", "dialog");
    pop.setAttribute("aria-label", label);
    document.body.appendChild(pop);
    return pop;
  }

  function place(pop, anchor) {
    if (pop.hidden) return;
    var pw = pop.offsetWidth, ph = pop.offsetHeight;
    var a = anchor.getBoundingClientRect();
    var left = Math.max(8, Math.min(a.left, window.innerWidth - pw - 8));
    var top = a.bottom + 6;
    if (top + ph > window.innerHeight - 8 && a.top - ph - 6 >= 8) top = a.top - ph - 6;
    pop.style.left = left + "px";
    pop.style.top = top + "px";
  }

  // Abrir/cerrar, cierre por clic fuera o Escape, y un solo popover abierto a la vez
  function attach(display, pop, input, onOpen) {
    function reposition() { place(pop, display); }
    function onDocDown(e) { if (!pop.contains(e.target) && !display.contains(e.target)) close(); }
    function onKey(e) { if (e.key === "Escape") { close(); display.focus(); } }
    function open() {
      if (input.disabled) return;
      if (window.__wdClose && window.__wdClose !== close) window.__wdClose();
      pop.hidden = false;
      onOpen();
      place(pop, display);
      display.setAttribute("aria-expanded", "true");
      window.__wdClose = close;
      document.addEventListener("mousedown", onDocDown, true);
      document.addEventListener("keydown", onKey, true);
      window.addEventListener("resize", reposition);
      window.addEventListener("scroll", reposition, true);
    }
    function close() {
      pop.hidden = true;
      display.setAttribute("aria-expanded", "false");
      document.removeEventListener("mousedown", onDocDown, true);
      document.removeEventListener("keydown", onKey, true);
      window.removeEventListener("resize", reposition);
      window.removeEventListener("scroll", reposition, true);
      if (window.__wdClose === close) window.__wdClose = null;
    }
    display.addEventListener("click", function () { pop.hidden ? open() : close(); });
    display.addEventListener("keydown", function (e) {
      if (e.key === "Enter" || e.key === " " || e.key === "ArrowDown") { e.preventDefault(); open(); }
    });
    return { open: open, close: close };
  }

  // ═════════ FECHA ═════════
  function convertDate(input) {
    var f = makeField(input, ICON_CAL), display = f.display, txt = f.txt;
    var instant = input.hasAttribute("data-instant");
    var pop = makePop("wd-cal", L.titFecha);
    var monthFmt = new Intl.DateTimeFormat(LOC, { month: "long", year: "numeric" });
    var showFmt = new Intl.DateTimeFormat(LOC, { day: "numeric", month: "short", year: "numeric" });
    var longFmt = new Intl.DateTimeFormat(LOC, { weekday: "short", month: "short", day: "numeric" });
    var wdFmt = new Intl.DateTimeFormat(LOC, { weekday: "short" });
    var weekdays = [];
    for (var i = 0; i < 7; i++) weekdays.push(wdFmt.format(new Date(2023, 0, 1 + i)).replace(".", "").slice(0, 2)); // 2023-01-01 = domingo
    var vy = 0, vm = 0, sel = "", ctl;

    function paint() {
      var p = parseISO(input.value);
      display.classList.toggle("is-empty", !p);
      display.classList.toggle("is-disabled", !!input.disabled);
      txt.textContent = p ? showFmt.format(new Date(p.y, p.m, p.d)) : L.fechaVacia;
    }
    hookValue(input, paint);

    function quickBtn(v, label, min, max) {
      var p = parseISO(v);
      var off = (min && v < min) || (max && v > max);
      return '<button type="button" class="wd-quick' + (v === sel ? " is-on" : "") + '" data-iso="' + v + '"' + (off ? " disabled" : "") + ">" +
        label + "<span>" + wdFmt.format(new Date(p.y, p.m, p.d)).replace(".", "") + " " + p.d + "</span></button>";
    }

    function render() {
      var min = input.min || "", max = input.max || "", today = todayISO();
      var first = new Date(vy, vm, 1).getDay();
      var days = new Date(vy, vm + 1, 0).getDate();
      var minP = parseISO(min);
      var prevOff = minP && vy * 12 + vm <= minP.y * 12 + minP.m;
      var cells = "";
      for (var k = 0; k < first; k++) cells += '<span class="wd-day-empty"></span>';
      for (var d = 1; d <= days; d++) {
        var v = iso(vy, vm, d);
        var off = (min && v < min) || (max && v > max);
        cells += '<button type="button" class="wd-day' + (v === today ? " is-today" : "") + '" data-iso="' + v +
          '" aria-pressed="' + (v === sel) + '"' + (off ? " disabled" : "") + ">" + d + "</button>";
      }
      var sp = parseISO(sel);
      var okLabel = sp ? L.listo + " · " + longFmt.format(new Date(sp.y, sp.m, sp.d)).replace(/\./g, "") : L.listo;
      pop.innerHTML =
        '<div class="wd-cal-quick">' + quickBtn(today, L.hoy, min, max) + quickBtn(tomorrowISO(), L.manana, min, max) + "</div>" +
        '<div class="wd-cal-head">' +
        '<button type="button" class="wd-cal-nav" data-nav="-1" aria-label="' + L.prev + '"' + (prevOff ? " disabled" : "") + ">‹</button>" +
        '<div class="wd-cal-title" aria-live="polite">' + cap(monthFmt.format(new Date(vy, vm, 1))) + "</div>" +
        '<button type="button" class="wd-cal-nav" data-nav="1" aria-label="' + L.next + '">›</button></div>' +
        '<div class="wd-cal-week">' + weekdays.map(function (w) { return "<span>" + w + "</span>"; }).join("") + "</div>" +
        '<div class="wd-cal-grid">' + cells + "</div>" +
        '<div class="wd-pop-foot"><button type="button" class="wd-pop-clear"' + (input.value ? "" : ' style="visibility:hidden"') + ">" + L.borrar +
        '</button><button type="button" class="wd-pop-ok"' + (sel ? "" : " disabled") + ">" + okLabel + "</button></div>";
      place(pop, display);
    }

    function commit(v) {
      input.value = v; // el setter repinta el campo visible
      fire(input, "input");
      fire(input, "change");
      ctl.close();
      display.focus();
    }

    ctl = attach(display, pop, input, function () {
      sel = input.value;
      var base = parseISO(sel) || parseISO(input.min) || parseISO(todayISO());
      vy = base.y; vm = base.m;
      render();
      var t = pop.querySelector('.wd-day[aria-pressed="true"]:not([disabled])') || pop.querySelector(".wd-day:not([disabled])");
      if (t) t.focus();
    });

    pop.addEventListener("click", function (e) {
      var nav = e.target.closest(".wd-cal-nav");
      if (nav && !nav.disabled) {
        var dt = new Date(vy, vm + parseInt(nav.dataset.nav, 10), 1);
        vy = dt.getFullYear(); vm = dt.getMonth();
        render();
        return;
      }
      var pick = e.target.closest(".wd-day, .wd-quick");
      if (pick && !pick.disabled) {
        sel = pick.dataset.iso;
        if (instant) commit(sel); else render();
        return;
      }
      if (e.target.closest(".wd-pop-ok")) { if (sel) commit(sel); return; }
      if (e.target.closest(".wd-pop-clear")) commit("");
    });

    input.addEventListener("input", paint);
    paint();
  }

  // ═════════ HORA ═════════
  function convertTime(input) {
    var f = makeField(input, ICON_CLOCK), display = f.display, txt = f.txt;
    var pop = makePop("wd-time", L.titHora);
    var ctl;

    function paint() {
      display.classList.toggle("is-empty", !input.value);
      display.classList.toggle("is-disabled", !!input.disabled);
      if (input.value) { var t = from24h(input.value); txt.textContent = t.h + ":" + t.m + " " + t.ap; }
      else txt.textContent = L.horaVacia;
    }
    hookValue(input, paint);

    function commit(hhmm) {
      input.value = hhmm;
      fire(input, "input");
      fire(input, "change");
      ctl.close();
      display.focus();
    }

    ctl = attach(display, pop, input, function () {
      pop.textContent = "";
      window.LTR_PICKERS.timePanel(pop, {
        pc: true,
        value: input.value ? input.value.slice(0, 5) : "",
        autofocus: true,
        onLayout: function () { place(pop, display); },
        onDone: commit,
        onClear: function () { commit(""); },
      });
    });

    input.addEventListener("input", paint);
    paint();
  }

  // ═════════ Conversión automática ═════════
  function convert(input) {
    if (input.__wdDone || input.hasAttribute("data-ltr-native") || !input.parentNode) return;
    if (input.type === "date") { input.__wdDone = true; convertDate(input); }
    else if (input.type === "time" && window.LTR_PICKERS && typeof window.LTR_PICKERS.timePanel === "function") {
      input.__wdDone = true; convertTime(input);
    }
  }
  function scan(root) {
    var list = (root || document).querySelectorAll('input[type="date"], input[type="time"]');
    for (var i = 0; i < list.length; i++) convert(list[i]);
  }
  function start() {
    scan(document);
    new MutationObserver(function (muts) {
      muts.forEach(function (m) {
        m.addedNodes.forEach(function (n) {
          if (n.nodeType !== 1) return;
          if (n.matches && n.matches('input[type="date"], input[type="time"]')) convert(n);
          else if (n.querySelectorAll) scan(n);
        });
      });
    }).observe(document.body, { childList: true, subtree: true });
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);
  else start();
})();