import { m, sq, DB, ins, adm, age, cli, res, pago } from "../base.mjs";
let env = { DB, TELEGRAM_CRM_BOT_TOKEN: "T", TELEGRAM_WEBHOOK_SECRET: "s".repeat(20), CORS_ORIGIN: "" };
let sent = [],
  falla = () => null;
globalThis.fetch = async (u, o) => {
  if (!String(u).includes("api.telegram.org")) throw new Error("sin red");
  const b = JSON.parse(o.body);
  const f = falla(b);
  if (f) return new Response(JSON.stringify(f), { status: f.error_code });
  sent.push(b);
  return new Response(JSON.stringify({ ok: true, result: {} }));
};
let bad = 0,
  tot = 0;
const ok = (n, c, x = "") => {
  tot++;
  if (!c) bad++;
  console.log(c ? "OK  " : "FAIL", n, c ? "" : x);
};
// valida como Telegram: 4096 visibles, etiquetas permitidas y balanceadas, <=100 marcas
const val = (h) => {
  const p = [];
  let n = 0;
  for (const t of h.match(/<[^>]*>/g) ?? []) {
    const x = /^<(\/?)(b|i|code|blockquote)( expandable)?>$/.exec(t);
    if (!x) return "tag " + t;
    if (x[1]) {
      if (p.pop() !== x[2]) return "desbalance " + t;
    } else {
      p.push(x[2]);
      n++;
    }
  }
  if (p.length) return "abierta " + p;
  const v = h.replace(/<[^>]*>/g, "");
  if (/&(?!amp;|lt;|gt;)/.test(v)) return "& suelto";
  const l = v.replace(/&\w+;/g, "_").length;
  return l > 4096 ? "largo " + l : n > 100 ? "marcas " + n : !v.trim() ? "vacio" : "";
};
const valida = (n) => {
  const e = sent.map((s) => val(s.text)).filter(Boolean);
  ok(n + " · " + sent.length + " mensaje(s) válidos", sent.length > 0 && !e.length, e.join());
};
for (const [k, v] of [
  ["telegram.habilitado", "true"],
  ["telegram.alertas_habilitadas", "true"],
  ["telegram.resumen_hora", "0"],
  ["telegram.alerta_cotizacion_min", "30"],
  ["notificaciones.correo_habilitado", "false"],
  ["estado.habilitado", "true"],
  ["voucher.habilitado", "true"],
])
  sq.prepare("INSERT OR REPLACE INTO configuracion(clave,valor) VALUES(?,?)").run(k, v);
ins("telegram_enlace", { usuario_id: adm, chat_id: "11", telegram_usuario: "a" });
const wait = [];
const ctx = {
  waitUntil(p) {
    wait.push(p);
  },
  passThroughOnException() {},
};
const fin = async () => {
  while (wait.length) await wait.shift();
};
const bot = async (text, chat = { id: 11, type: "private" }) => {
  sent = [];
  await m.default.fetch(
    new Request("http://x/telegram/webhook", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-telegram-bot-api-secret-token": env.TELEGRAM_WEBHOOK_SECRET,
      },
      body: JSON.stringify({ message: { text, chat, from: { id: 11 } } }),
    }),
    env,
    ctx,
  );
  await fin();
  return sent.map((s) => s.text);
};
const cron = async () => {
  sent = [];
  await m.default.scheduled({}, env, ctx);
  await fin();
  return sent.map((s) => s.text);
};
const dia = (n) => new Date(Date.now() - 5 * 36e5 + n * 864e5).toISOString().slice(0, 10);
const D = (i) =>
  `Hotel ${i} & Spa <Riviera>, Carretera Federal 307 km ${i}, Solidaridad, 77710 Playa del Carmen, Q.R., México`;
const multi = (p, n) => {
  const ids = [];
  for (let i = 1; i <= n; i++)
    ids.push(
      res({
        codigo: `${p}-${i}`,
        reserva_padre: p,
        tramo_indice: i,
        tramos_total: n,
        origen: D(i),
        destino: D(i + 1),
        fecha_servicio: dia(1),
        monto: 100 + i,
        sillas_bebe: 1,
        tarifa: "premium",
        vuelo: "AM " + i,
        notas_cliente: "Nota general | propia " + i,
        created_at: new Date().toISOString().slice(0, 19).replace("T", " "),
      }),
    );
  return ids;
};
sq.prepare("UPDATE cliente SET telefono='+52 998 123 4567', nombre='María & <José>' WHERE id=?").run(cli);
let t = await bot("/ayuda");
valida("/ayuda");
console.log(t[0]);
await bot("/autorizar_grupo administracion", { id: -5, type: "supergroup", title: "G" });
valida("autorizar");
console.log("\n" + sent[0].text);
for (const c of ["reservas", "operacion", "sistema", "comentarios", "cotizaciones"]) {
  await bot("/asignar " + c, { id: -5, type: "supergroup" });
  if (c == "reservas") valida("asignar");
}
await bot("/temas", { id: -5, type: "supergroup" });
valida("/temas");
t = await bot("/hoy");
valida("/hoy vacío");
multi("MULTI25", 25);
t = await cron();
const av = t.filter((x) => /MULTI25/.test(x) && !/SERVICIOS/.test(x) && !/🕐/.test(x));
valida("cron multi-ruta 25 + resumen");
const todo = t.join("\n");
ok(
  "aviso: están los 25 traslados",
  [...Array(25)].every((_, i) => todo.includes(`<b>${i + 1}. Hotel`)),
);
ok("aviso: total y pago", /Total: \$2825 USD/.test(todo) && /💳/.test(todo));
ok(
  "aviso: ningún traslado partido",
  sent.every(
    (s) =>
      (s.text.match(/<b>\d+\. Hotel/g) ?? []).length === (s.text.match(/propia \d+/g) ?? []).length ||
      /🕐/.test(s.text),
  ),
);
ok("resumen: 25 servicios", (todo.match(/🕐/g) ?? []).length === 25);
ok("numeración de partes", /Parte 1 de \d/.test(todo) && /Parte 2 de \d+<\/b> · <code>MULTI25/.test(todo));
console.log("\n--- fin de parte 1:\n" + av[0].slice(-330) + "\n--- parte 2:\n" + av[1].slice(0, 420));
ok("no se repite", (await cron()).length === 0);
// fallo a mitad: no repite lo enviado
multi("FALLA20", 20);
let k = 0;
falla = (b) =>
  /FALLA20/.test(b.text) && ++k >= 2 && k < 3 ? { ok: false, error_code: 500, description: "x" } : null;
const a1 = (await cron()).length;
falla = () => null;
const a2 = await cron();
ok(
  "fallo a mitad: continúa en la parte 2",
  a1 === 1 && /^📄 <b>Parte 2/.test(a2[0]) && !a2.some((x) => /Parte 1 de/.test(x)),
  a1 + "/" + a2.length,
);
let v = 0;
falla = () =>
  v++ === 0 ? { ok: false, error_code: 429, description: "Too Many", parameters: { retry_after: 1 } } : null;
await bot("/ayuda");
ok("429: espera y reintenta", sent.length === 1);
falla = () => null;
t = await bot("/estado MULTI25");
valida("/estado 25 traslados");
ok(
  "/estado: los 25",
  [...Array(25)].every((_, i) => t.join().includes(`<code>MULTI25-${i + 1}</code>`)),
);
const u = res({
  codigo: "SOLA1",
  origen: "Aeropuerto Internacional de Cancún, Q.R.",
  destino: D(3),
  tipo_viaje: "round_trip",
  fecha_regreso: dia(4),
  hora_regreso: "16:30",
  vuelo: "AM 123",
  vuelo_regreso: "AM 456",
  fecha_servicio: dia(1),
  estado_pago: "pagado",
});
t = await bot("/estado SOLA1");
valida("/estado una");
console.log("\n" + t[0]);
t = await bot("/manana");
valida("/manana");
ok("/manana: 46", (t.join().match(/🕐/g) ?? []).length === 46);
console.log("\n" + t[0].slice(0, 520));
await bot("/buscar mar");
valida("/buscar");
console.log("\n" + sent[0].text.slice(0, 300));
await bot("/enlace SOLA1");
valida("/enlace");
await bot("/consumibles");
valida("/consumibles");
await bot("/xx");
valida("desconocido");
for (let i = 0; i < 35; i++)
  res({
    codigo: "COT" + i,
    es_venta: 0,
    estado: "cotizacion_pendiente",
    created_at: new Date(Date.now() - 40 * 6e4).toISOString().slice(0, 19).replace("T", " "),
    origen: D(i),
    destino: D(i + 1),
  });
t = await bot("/pendientes");
valida("/pendientes");
console.log("\n" + t[0].slice(0, 430));
await cron();
valida("cron cotizaciones");
console.log("\n" + sent[0].text);
ins("notificacion", {
  reserva_id: u,
  evento: "aviso_reserva",
  destinatario_tipo: "interno",
  destinatario: "x@x.test",
  estado: "fallido",
  ultimo_error: "HTTP 422 <bad> & más",
});
ins("comentario", {
  reserva_id: u,
  token: "tk",
  estado: "recibido",
  calificacion: 4,
  texto: "Muy & bien <3 ".repeat(700),
  nombre_mostrado: "Ana",
  consentimiento: 1,
  respondido_at: new Date().toISOString().slice(0, 19).replace("T", " "),
});
await cron();
valida("cron correo fallido y comentario de 9,800 letras");
console.log("\n" + sent.find((s) => /FALLIDO/.test(s.text)).text);
await bot("/pendientes");
await bot("/desvincular");
valida("/desvincular");
await bot("/hoy");
valida("sin vincular");
console.log(`\ntotal ${tot}, fallos ${bad}`);
