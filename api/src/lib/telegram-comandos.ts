// api/src/lib/telegram-comandos.ts
// Comandos del bot, en chats privados y en grupos autorizados. Los permisos de la persona vinculada
// deciden qué comandos puede usar; en grupos, el perfil del grupo decide qué datos se muestran.
import type { Bindings } from "../types";
import { tienePermiso, type UsuarioSesion } from "./auth";
import { esAdmin, type Rol } from "./roles";
import { TODOS_LOS_PERMISOS, esPermisoValido, type Permiso } from "./permisos";
import { enviarTelegram, escHtml, partir } from "./telegram";
import { SEP, dineroTg, fechaTg, lugar, rutaTg } from "./telegram-formato";
import {
  segundosDeEspera,
  registrarFallo,
  limpiarFallos,
  MAX_FALLOS_IP,
} from "./throttle";
import { cfgBool, cfgTexto } from "./config";
import { asegurarTokenEstado } from "./estado-cliente";
import {
  COLS_EXTRAS,
  SQL_VEHICULO,
  textoBebidas,
  textoSillas,
  type ExtrasFila,
} from "./extras";
import { urlVoucher } from "./voucher-datos";

export type MensajeTg = {
  text?: string;
  chat: { id: number; type: string; title?: string };
  from?: { id: number; username?: string };
  message_thread_id?: number;
  is_topic_message?: boolean;
};

export type PerfilGrupo = "administracion" | "operacion";
export type Vis = { dinero: boolean; telefono: boolean };

/** Lo que se muestra en un grupo lo decide el perfil del grupo, porque lo ven todos sus miembros. */
export const visGrupo = (p: PerfilGrupo): Vis =>
  p === "operacion"
    ? { dinero: false, telefono: true }
    : { dinero: true, telefono: true };
const visPrivado = (u: UsuarioSesion): Vis => ({
  dinero: true,
  telefono: tienePermiso(u, "clientes.ver"),
});

/** Categorías de alerta que se pueden asignar a un tema, y en qué perfiles de grupo. */
export const CATEGORIAS_TEMA: Record<
  string,
  { etiqueta: string; perfiles: PerfilGrupo[] }
> = {
  reservas: {
    etiqueta: "Reservas nuevas",
    perfiles: ["administracion", "operacion"],
  },
  cotizaciones: {
    etiqueta: "Cotizaciones nuevas y sin responder",
    perfiles: ["administracion"],
  },
  comentarios: {
    etiqueta: "Comentarios por moderar",
    perfiles: ["administracion"],
  },
  sistema: {
    // En operación solo llegan las reservas con problemas, sin montos ni pagos
    etiqueta: "Fallos del sistema (reservas del sitio, cobros y correos)",
    perfiles: ["administracion", "operacion"],
  },
  operacion: {
    etiqueta: "Resumen de los servicios de mañana",
    perfiles: ["administracion", "operacion"],
  },
};

const ESTADO: Record<string, string> = {
  cotizacion_pendiente: "🟡 Cotización pendiente",
  cotizacion_respondida: "🔵 Cotización respondida",
  nueva: "🆕 Reserva nueva",
  confirmada: "✅ Reserva confirmada",
  completada: "🏁 Servicio completado",
  cancelada: "❌ Cancelada",
};
const PAGO: Record<string, string> = {
  no_aplica: "no aplica",
  pendiente: "⏳ pendiente",
  pagado: "✅ pagado",
  fallido: "⚠️ fallido",
  reembolsado: "↩️ reembolsado",
};

const METODO: Record<string, string> = {
  stripe: "Stripe",
  paypal: "PayPal",
  efectivo: "Efectivo",
  terminal: "Terminal",
  transferencia: "Transferencia",
};

export const hora12 = (h: string | null) => {
  const m = /^(\d{2}):(\d{2})$/.exec(h ?? "");
  if (!m) return h ?? "";
  const hh = parseInt(m[1], 10);
  return `${hh % 12 || 12}:${m[2]} ${hh >= 12 ? "PM" : "AM"}`;
};
/** Fecha de Cancún (UTC-5) 'YYYY-MM-DD', con desplazamiento en días. */
export const diaCancun = (dias = 0) =>
  new Date(Date.now() - 5 * 3_600_000 + dias * 86_400_000)
    .toISOString()
    .slice(0, 10);
export function haceTexto(min: number): string {
  return min < 60
    ? `${min} min`
    : min < 1440
      ? `${Math.floor(min / 60)} h ${min % 60} min`
      : `${Math.floor(min / 1440)} d`;
}

// ── Usuario de Telegram ───────────────────────────────────────────────────

/** En chats privados el id del chat es el id de la persona, así que sirve también para identificarla en grupos. */
async function usuarioDeChat(
  db: D1Database,
  telegramId: string,
): Promise<UsuarioSesion | null> {
  const f = await db
    .prepare(
      `SELECT u.id, u.nombre, u.email, u.rol, u.debe_cambiar_password,
              (SELECT GROUP_CONCAT(permiso) FROM usuario_permiso WHERE usuario_id = u.id) AS permisos
       FROM telegram_enlace t JOIN usuario u ON u.id = t.usuario_id
       WHERE t.chat_id = ? AND u.activo = 1`,
    )
    .bind(telegramId)
    .first<{
      id: number;
      nombre: string;
      email: string;
      rol: Rol;
      debe_cambiar_password: number;
      permisos: string | null;
    }>();
  if (!f) return null;
  return {
    id: f.id,
    nombre: f.nombre,
    email: f.email,
    rol: f.rol,
    debeCambiarPassword: f.debe_cambiar_password === 1,
    permisos:
      esAdmin(f)
        ? [...TODOS_LOS_PERMISOS]
        : (f.permisos ?? "").split(",").filter(esPermisoValido),
  } as UsuarioSesion;
}

// ── Consultas ─────────────────────────────────────────────────────────────

type Res = ExtrasFila & {
  id: number;
  codigo: string;
  estado: string;
  origen: string;
  destino: string;
  fecha_servicio: string;
  hora_servicio: string;
  fecha_regreso: string | null;
  hora_regreso: string | null;
  vuelo: string | null;
  vuelo_regreso: string | null;
  pasajeros: number;
  monto: number;
  moneda: string;
  metodo_pago: string | null;
  estado_pago: string;
  vehiculo: string | null;
  cliente: string;
  telefono: string | null;
};

async function buscarReservas(
  db: D1Database,
  codigo: string | null,
  q: string | null,
  limite: number,
): Promise<Res[]> {
  const cond: string[] = [];
  const params: unknown[] = [];
  if (codigo) {
    cond.push("(r.codigo = ? OR r.codigo LIKE ?)");
    params.push(codigo, `${codigo}-%`);
  } else if (q) {
    const like = `%${q.replace(/[\\%_]/g, "\\$&")}%`;
    const partes = [
      `c.nombre LIKE ? ESCAPE '\\'`,
      `c.email LIKE ? ESCAPE '\\'`,
      `r.codigo LIKE ? ESCAPE '\\'`,
    ];
    params.push(like, like, like);
    const dig = q.replace(/\D/g, "");
    if (dig.length >= 6) {
      partes.push(
        `REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(c.telefono, ' ', ''), '-', ''), '+', ''), '(', ''), ')', '') LIKE ?`,
      );
      params.push(`%${dig}%`);
    }
    cond.push(`(${partes.join(" OR ")})`);
  } else return [];

  const { results } = await db
    .prepare(
      `SELECT r.id, r.codigo, r.estado, r.origen, r.destino, r.fecha_servicio, r.hora_servicio,
              r.fecha_regreso, r.hora_regreso, r.vuelo, r.vuelo_regreso, r.pasajeros, r.monto, r.moneda, r.metodo_pago, r.estado_pago, ${SQL_VEHICULO} AS vehiculo, c.nombre AS cliente, c.telefono,
              ${COLS_EXTRAS}
       FROM reserva r JOIN cliente c ON c.id = r.cliente_id LEFT JOIN vehiculo v ON v.id = r.vehiculo_id
       WHERE ${cond.join(" AND ")} ORDER BY r.created_at DESC, r.id DESC LIMIT ?`,
    )
    .bind(...params, limite)
    .all<Res>();
  return results;
}

/** Un bloque por reserva: ficha completa, con el mismo aspecto que el aviso de reserva nueva. */
async function detalles(db: D1Database, vis: Vis, rs: Res[]): Promise<string[]> {
  const { results } = await db
    .prepare(
      `SELECT reserva_id, cantidad, nombre FROM reserva_item
       WHERE reserva_id IN (${rs.map(() => "?").join(",")}) ORDER BY id`,
    )
    .bind(...rs.map((r) => r.id))
    .all<{ reserva_id: number; cantidad: number; nombre: string }>();
  return rs.map((r) => {
    const items = results.filter((i) => i.reserva_id === r.id);
    const L = [
      `<b>${escHtml(ESTADO[r.estado] ?? r.estado)}</b>`,
      `🔖 <code>${escHtml(r.codigo)}</code>`,
      `👤 <b>${escHtml(r.cliente)}</b>`,
    ];
    if (vis.telefono && r.telefono) L.push(`📞 ${escHtml(r.telefono)}`);
    L.push(
      "",
      ...rutaTg(r.origen, r.destino),
      `🛫 <b>Ida:</b> ${escHtml(fechaTg(r.fecha_servicio))} · ${escHtml(hora12(r.hora_servicio) || "—")}`,
    );
    if (r.vuelo) L.push(`✈️ ${escHtml(r.vuelo)}`);
    if (r.fecha_regreso) {
      L.push(
        `🛬 <b>Regreso:</b> ${escHtml(fechaTg(r.fecha_regreso))} · ${escHtml(hora12(r.hora_regreso) || "—")}`,
      );
      if (r.vuelo_regreso) L.push(`✈️ ${escHtml(r.vuelo_regreso)}`);
    }
    L.push(`🚘 ${escHtml(r.vehiculo ?? "—")} · ${r.pasajeros} pax`);
    if (textoSillas(r)) L.push(`🧒 ${escHtml(textoSillas(r))}`);
    if (textoBebidas(r)) L.push(`🥤 ${escHtml(textoBebidas(r))}`);
    if (items.length)
      L.push(
        "🎁 " +
          items.map((i) => `${i.cantidad} × ${escHtml(i.nombre)}`).join(", "),
      );
    if (vis.dinero) {
      const metodo = r.metodo_pago ? (METODO[r.metodo_pago] ?? r.metodo_pago) : "";
      L.push(
        `💰 <b>${dineroTg(r.monto, r.moneda)}</b>`,
        `💳 ${metodo ? escHtml(metodo) + " · " : ""}${escHtml(PAGO[r.estado_pago] ?? r.estado_pago)}`,
      );
    }
    return L.join("\n");
  });
}

/** Un bloque por servicio del día, en orden de hora. */
export async function lineasServicios(
  db: D1Database,
  dia: string,
  vis: Vis,
): Promise<string[]> {
  type S = {
    hora: string;
    codigo: string;
    cliente: string;
    telefono: string | null;
    pasajeros: number;
    vehiculo: string | null;
    origen: string;
    destino: string;
    vuelo: string | null;
    regreso: number;
  };
  const base = `FROM reserva r JOIN cliente c ON c.id = r.cliente_id LEFT JOIN vehiculo v ON v.id = r.vehiculo_id
                WHERE r.es_venta = 1 AND r.estado IN ('nueva', 'confirmada', 'completada')`;
  const { results: ida } = await db
    .prepare(
      `SELECT r.hora_servicio AS hora, r.codigo, c.nombre AS cliente, c.telefono, r.pasajeros, ${SQL_VEHICULO} AS vehiculo,
                     r.origen, r.destino, r.vuelo, 0 AS regreso ${base} AND r.fecha_servicio = ? LIMIT 200`,
    )
    .bind(dia)
    .all<S>();
  const { results: reg } = await db
    .prepare(
      `SELECT r.hora_regreso AS hora, r.codigo, c.nombre AS cliente, c.telefono, r.pasajeros, ${SQL_VEHICULO} AS vehiculo,
                     r.destino AS origen, r.origen AS destino, r.vuelo_regreso AS vuelo, 1 AS regreso ${base} AND r.fecha_regreso = ? LIMIT 200`,
    )
    .bind(dia)
    .all<S>();
  return [...ida, ...reg]
    .sort((a, b) => (a.hora ?? "").localeCompare(b.hora ?? ""))
    .map((s) => {
      const L = [
        SEP,
        `🕐 <b>${escHtml(hora12(s.hora) || "Sin hora")}</b> · ${s.regreso ? "🛬 Regreso" : "🛫 Ida"}`,
        `<b>${lugar(s.origen)} → ${lugar(s.destino)}</b>`,
        `👤 ${escHtml(s.cliente)} · ${s.pasajeros} pax`,
      ];
      if (vis.telefono && s.telefono) L.push(`📞 ${escHtml(s.telefono)}`);
      L.push(`🚘 ${escHtml(s.vehiculo ?? "—")}`);
      if (s.vuelo) L.push(`✈️ ${escHtml(s.vuelo)}`);
      L.push(`🔖 <code>${escHtml(s.codigo)}</code>`);
      return L.join("\n");
    });
}

const cuantos = (n: number, uno: string, varios: string) =>
  `${n} ${n === 1 ? uno : varios}`;

/** Encabezado de una lista de servicios: título, fecha y cuántos hay. */
export const cabeceraServicios = (titulo: string, dia: string, n: number) =>
  `📋 <b>${titulo}</b>\n📅 ${escHtml(fechaTg(dia))} · ${cuantos(n, "servicio", "servicios")}`;

async function cmdServicios(
  db: D1Database,
  dia: string,
  titulo: string,
  vis: Vis,
): Promise<string[]> {
  const bloques = await lineasServicios(db, dia, vis);
  if (!bloques.length)
    return [
      `📋 <b>${titulo}</b>\n📅 ${escHtml(fechaTg(dia))}\n\nNo hay servicios programados.`,
    ];
  return partir(
    [cabeceraServicios(titulo, dia, bloques.length), ...bloques],
    escHtml(fechaTg(dia)),
  );
}

export async function lineasConsumibles(
  db: D1Database,
  desde: string,
  hasta: string,
): Promise<string[]> {
  const { results } = await db
    .prepare(
      `SELECT i.nombre, SUM(i.cantidad) AS total
       FROM reserva_item i JOIN reserva r ON r.id = i.reserva_id
       WHERE r.fecha_servicio BETWEEN ? AND ? AND r.estado IN ('nueva', 'confirmada', 'completada')
       GROUP BY i.codigo_producto, i.nombre ORDER BY i.nombre`,
    )
    .bind(desde, hasta)
    .all<{ nombre: string; total: number }>();
  return results.map((r) => `▫️ <b>${r.total}</b> × ${escHtml(r.nombre)}`);
}

async function cmdConsumibles(db: D1Database): Promise<string[]> {
  const bloques = ["🎁 <b>QUÉ CARGAR</b>"];
  for (const [titulo, dia] of [
    ["Hoy", diaCancun(0)],
    ["Mañana", diaCancun(1)],
  ]) {
    const lineas = await lineasConsumibles(db, dia, dia);
    bloques.push(
      `${SEP}\n📅 <b>${titulo}</b> · ${escHtml(fechaTg(dia))}`,
      ...(lineas.length ? lineas : ["Sin consumibles."]),
    );
  }
  return partir(bloques);
}

async function cmdPendientes(db: D1Database, vis: Vis): Promise<string[]> {
  const { results } = await db
    .prepare(
      `SELECT r.codigo, r.created_at, r.origen, r.destino, r.fecha_servicio, r.pasajeros, c.nombre, c.telefono,
              COUNT(*) OVER () AS total
       FROM reserva r JOIN cliente c ON c.id = r.cliente_id
       WHERE r.estado = 'cotizacion_pendiente' ORDER BY r.created_at LIMIT 30`,
    )
    .all<{
      codigo: string;
      created_at: string;
      origen: string;
      destino: string;
      fecha_servicio: string;
      pasajeros: number;
      nombre: string;
      telefono: string | null;
      total: number;
    }>();
  if (!results.length)
    return ["✅ No hay cotizaciones pendientes por responder."];
  const lineas = results.map((r) => {
    const min = Math.max(
      0,
      Math.round(
        (Date.now() -
          new Date(r.created_at.replace(" ", "T") + "Z").getTime()) /
          60_000,
      ),
    );
    return [
      SEP,
      `⌛ Hace <b>${haceTexto(min)}</b>`,
      ...datosCotizacion(r, vis),
    ].join("\n");
  });
  const total = results[0].total;
  return partir([
    `🟡 <b>COTIZACIONES POR RESPONDER</b>\n${total > results.length ? `Las ${results.length} más antiguas de ${total}` : cuantos(total, "pendiente", "pendientes")}`,
    ...lineas,
  ]);
}

/** Datos de una cotización: los mismos en /pendientes y en las alertas. */
export const datosCotizacion = (
  r: {
    codigo: string;
    nombre: string;
    telefono: string | null;
    origen: string;
    destino: string;
    fecha_servicio: string;
    pasajeros: number;
  },
  vis: { telefono: boolean },
): string[] => [
  `🔖 <code>${escHtml(r.codigo)}</code>`,
  `👤 <b>${escHtml(r.nombre)}</b>`,
  ...(vis.telefono && r.telefono ? [`📞 ${escHtml(r.telefono)}`] : []),
  ...rutaTg(r.origen, r.destino),
  `📅 ${escHtml(fechaTg(r.fecha_servicio))} · ${r.pasajeros} pax`,
];

// ── Vincular cuenta (solo en privado) ─────────────────────────────────────

async function vincular(
  env: Bindings,
  msg: MensajeTg,
  codigo: string,
  responder: (t: string) => Promise<boolean>,
) {
  const chatId = String(msg.chat.id);
  const clave = `tg:${chatId}`;
  if ((await segundosDeEspera(env.DB, [clave])) > 0) {
    await responder("⏳ Demasiados intentos. Espera unos minutos.");
    return;
  }
  const c = codigo.toUpperCase().replace(/[^A-Z0-9]/g, "");
  const fila = c
    ? await env.DB.prepare(
        "SELECT usuario_id FROM telegram_codigo WHERE codigo = ? AND expira_at > datetime('now')",
      )
        .bind(c)
        .first<{ usuario_id: number }>()
    : null;
  if (!fila) {
    await registrarFallo(env.DB, clave, MAX_FALLOS_IP);
    await responder(
      "❌ <b>Código inválido o vencido</b>\nGenera uno nuevo en el panel: Mi cuenta → Telegram.",
    );
    return;
  }
  const usuario = await env.DB.prepare(
    "SELECT nombre FROM usuario WHERE id = ? AND activo = 1",
  )
    .bind(fila.usuario_id)
    .first<{ nombre: string }>();
  if (!usuario) {
    await responder("⛔ Esa cuenta no está activa.");
    return;
  }
  // Un chat = un usuario y un usuario = un chat.
  await env.DB.batch([
    env.DB.prepare(
      "DELETE FROM telegram_enlace WHERE chat_id = ? OR usuario_id = ?",
    ).bind(chatId, fila.usuario_id),
    env.DB.prepare(
      "INSERT INTO telegram_enlace (usuario_id, chat_id, telegram_usuario) VALUES (?, ?, ?)",
    ).bind(fila.usuario_id, chatId, msg.from?.username ?? null),
    env.DB.prepare("DELETE FROM telegram_codigo WHERE usuario_id = ?").bind(
      fila.usuario_id,
    ),
    env.DB.prepare(
      "INSERT INTO actividad (usuario_id, accion, entidad, entidad_id) VALUES (?, 'telegram.vincular', 'usuario', ?)",
    ).bind(fila.usuario_id, fila.usuario_id),
  ]);
  await limpiarFallos(env.DB, clave);
  await responder(
    `✅ <b>Cuenta vinculada</b>\n👤 ${escHtml(usuario.nombre)}\n\nEnvía /ayuda para ver los comandos.`,
  );
}

// ── Administración de grupos (solo el administrador del CRM) ──────────────

async function autorizarGrupo(
  env: Bindings,
  msg: MensajeTg,
  u: UsuarioSesion,
  arg: string,
  responder: (t: string) => Promise<boolean>,
) {
  const p = arg.toLowerCase();
  const perfil: PerfilGrupo | null = [
    "administracion",
    "administración",
    "admin",
  ].includes(p)
    ? "administracion"
    : ["operacion", "operación"].includes(p)
      ? "operacion"
      : null;
  if (!perfil) {
    await responder(
      "👥 <b>Indica el perfil del grupo</b>\n\n💼 <code>/autorizar_grupo administracion</code>\nVe montos, pagos y teléfonos.\n\n🚐 <code>/autorizar_grupo operacion</code>\nVe teléfonos, sin montos ni pagos.",
    );
    return;
  }
  const chatId = String(msg.chat.id);
  const permitidas = Object.entries(CATEGORIAS_TEMA)
    .filter(([, c]) => c.perfiles.includes(perfil))
    .map(([k]) => k);
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO telegram_grupo (chat_id, nombre, perfil, autorizado_por) VALUES (?, ?, ?, ?)
       ON CONFLICT(chat_id) DO UPDATE SET nombre = excluded.nombre, perfil = excluded.perfil, autorizado_por = excluded.autorizado_por`,
    ).bind(chatId, msg.chat.title ?? null, perfil, u.id),
    // Si el perfil cambió, se quitan las asignaciones que ya no le corresponden.
    env.DB.prepare(
      `DELETE FROM telegram_tema WHERE chat_id = ? AND categoria NOT IN (${permitidas.map(() => "?").join(",")})`,
    ).bind(chatId, ...permitidas),
    env.DB.prepare(
      "INSERT INTO actividad (usuario_id, accion, entidad, entidad_id) VALUES (?, 'telegram.autorizar_grupo', 'usuario', ?)",
    ).bind(u.id, u.id),
  ]);
  const cats = permitidas
    .map((k) => `▫️ <code>/asignar ${k}</code>\n${CATEGORIAS_TEMA[k].etiqueta}`)
    .join("\n");
  await responder(
    `✅ <b>Grupo autorizado</b>\n👥 Perfil: <b>${perfil === "operacion" ? "Operación" : "Administración"}</b>\n\n🔔 <b>Elige qué alertas recibe cada tema</b>\nEscribe el comando dentro del tema:\n\n${cats}`,
  );
}

async function comandoGrupo(
  env: Bindings,
  msg: MensajeTg,
  u: UsuarioSesion,
  cmd: string,
  arg: string,
  perfil: PerfilGrupo,
  hilo: number,
  responder: (t: string) => Promise<boolean>,
) {
  const chatId = String(msg.chat.id);
  const disponibles = Object.entries(CATEGORIAS_TEMA).filter(([, c]) =>
    c.perfiles.includes(perfil),
  );
  const lista = disponibles
    .map(([k, c]) => `▫️ <code>${k}</code>\n${c.etiqueta}`)
    .join("\n");

  if (cmd === "/asignar" || cmd === "/desasignar") {
    const cat = arg.toLowerCase();
    const def = CATEGORIAS_TEMA[cat];
    if (!def) {
      await responder(
        `🔔 <b>Indica la categoría</b>\nEjemplo: <code>${cmd} ${disponibles[0][0]}</code>\n\n${lista}`,
      );
      return;
    }
    if (!def.perfiles.includes(perfil)) {
      await responder(
        "⛔ Esa categoría no está disponible en un grupo de este perfil.",
      );
      return;
    }
    if (cmd === "/asignar") {
      await env.DB.prepare(
        `INSERT INTO telegram_tema (chat_id, categoria, thread_id) VALUES (?, ?, ?)
         ON CONFLICT(chat_id, categoria) DO UPDATE SET thread_id = excluded.thread_id`,
      )
        .bind(chatId, cat, hilo)
        .run();
      await responder(
        `✅ <b>Alertas asignadas</b>\n🔔 ${def.etiqueta}\nLlegarán a ${hilo ? "este tema" : "este chat"}.`,
      );
    } else {
      await env.DB.prepare(
        "DELETE FROM telegram_tema WHERE chat_id = ? AND categoria = ?",
      )
        .bind(chatId, cat)
        .run();
      await responder(`🔕 <b>Alertas quitadas</b>\n${def.etiqueta}\nYa no se envían a este grupo.`);
    }
    return;
  }

  if (cmd === "/temas") {
    const { results } = await env.DB.prepare(
      "SELECT categoria, thread_id FROM telegram_tema WHERE chat_id = ? ORDER BY categoria",
    )
      .bind(chatId)
      .all<{ categoria: string; thread_id: number }>();
    const asignadas = results.length
      ? results
          .map(
            (r) =>
              `🔔 ${CATEGORIAS_TEMA[r.categoria]?.etiqueta ?? escHtml(r.categoria)} → <b>${r.thread_id ? "tema " + r.thread_id : "chat general"}</b>`,
          )
          .join("\n")
      : "Todavía no hay alertas asignadas.";
    await responder(
      `👥 <b>Perfil:</b> ${perfil === "operacion" ? "Operación" : "Administración"}\n${SEP}\n<b>Alertas asignadas</b>\n${asignadas}\n${SEP}\n<b>Categorías disponibles</b>\n${lista}`,
    );
    return;
  }

  if (cmd === "/desautorizar_grupo") {
    await env.DB.batch([
      env.DB.prepare("DELETE FROM telegram_tema WHERE chat_id = ?").bind(
        chatId,
      ),
      env.DB.prepare("DELETE FROM telegram_grupo WHERE chat_id = ?").bind(
        chatId,
      ),
    ]);
    await responder(
      "🔕 <b>Grupo desautorizado</b>\nEl bot ya no responde ni envía alertas aquí.",
    );
  }
}

function ayuda(u: UsuarioSesion, perfil: "privado" | PerfilGrupo): string {
  const ver = tienePermiso(u, "reservas.ver");
  const L = [`👋 Hola, <b>${escHtml(u.nombre)}</b>`];
  if (ver) {
    L.push(
      "",
      "🔎 <b>Buscar</b>",
      "/estado <code>CÓDIGO</code> · detalle de una reserva",
      "/buscar <code>TEXTO</code> · nombre, correo, teléfono o código",
      "",
      "📋 <b>Servicios</b>",
      "/hoy · servicios de hoy",
      "/manana · servicios de mañana",
      "/pendientes · cotizaciones por responder",
    );
  }
  if (tienePermiso(u, "productos.ver"))
    L.push("", "🎁 <b>Consumibles</b>", "/consumibles · qué cargar hoy y mañana");
  if (ver)
    L.push(
      "",
      "🔗 <b>Para el cliente</b>",
      "/enlace <code>CÓDIGO</code> · enlaces de estado y voucher (solo en privado)",
    );
  if (perfil === "privado")
    L.push("", "⚙️ <b>Tu cuenta</b>", "/desvincular · desconectar este Telegram");
  if (perfil !== "privado" && esAdmin(u)) {
    L.push(
      "",
      "⚙️ <b>Administrar el grupo</b>",
      "/asignar <code>CATEGORÍA</code> · recibir alertas en este tema",
      "/desasignar <code>CATEGORÍA</code> · dejar de recibirlas",
      "/temas · ver asignaciones",
      "/desautorizar_grupo · desconectar el grupo",
    );
  }
  if (!ver)
    L.push("", "⚠️ Tu usuario aún no tiene permiso para consultar reservas.");
  return L.join("\n");
}

// ── Punto de entrada ──────────────────────────────────────────────────────

export async function manejarMensaje(
  env: Bindings,
  msg: MensajeTg,
): Promise<void> {
  const privado = msg.chat.type === "private";
  const grupo = msg.chat.type === "group" || msg.chat.type === "supergroup";
  if (!privado && !grupo) return;

  const token = env.TELEGRAM_CRM_BOT_TOKEN;
  const chatId = String(msg.chat.id);
  const hilo =
    msg.is_topic_message && msg.message_thread_id ? msg.message_thread_id : 0;
  const responder = (html: string | string[]) =>
    enviarTelegram(token, chatId, html, hilo);

  const texto = (msg.text ?? "").trim();
  if (!texto.startsWith("/")) return;
  const [cmdRaw, ...resto] = texto.split(/\s+/);
  const cmd = cmdRaw.toLowerCase().replace(/@\w+$/, ""); // "/hoy@MiBot" → "/hoy"
  const arg = resto.join(" ").trim();

  if (privado && cmd === "/vincular") {
    await vincular(env, msg, arg, responder);
    return;
  }

  // Quién escribe: en privado es el chat; en grupos, el id de Telegram de la persona.
  const quienId = privado ? chatId : String(msg.from?.id ?? "");
  const u = quienId ? await usuarioDeChat(env.DB, quienId) : null;

  let perfil: "privado" | PerfilGrupo = "privado";
  if (grupo) {
    const puedeAdministrar = esAdmin(u) && !u!.debeCambiarPassword;
    if (cmd === "/autorizar_grupo") {
      if (puedeAdministrar) await autorizarGrupo(env, msg, u!, arg, responder);
      return; // si no es el administrador, silencio
    }
    const g = await env.DB.prepare(
      "SELECT perfil FROM telegram_grupo WHERE chat_id = ?",
    )
      .bind(chatId)
      .first<{ perfil: PerfilGrupo }>();
    if (!g) {
      if (puedeAdministrar) {
        await responder(
          "⛔ <b>Este grupo no está autorizado</b>\n\nUsa uno de estos comandos:\n<code>/autorizar_grupo administracion</code>\n<code>/autorizar_grupo operacion</code>",
        );
      }
      return; // grupo no autorizado: silencio
    }
    if (!u || u.debeCambiarPassword) return; // quien no está vinculado no recibe nada
    perfil = g.perfil;
    if (cmd === "/vincular") {
      await responder(
        "🔒 Por seguridad, envía /vincular por mensaje privado al bot, no aquí en el grupo.",
      );
      return;
    }
    if (
      ["/asignar", "/desasignar", "/temas", "/desautorizar_grupo"].includes(cmd)
    ) {
      if (puedeAdministrar)
        await comandoGrupo(env, msg, u, cmd, arg, g.perfil, hilo, responder);
      else await responder("⛔ Solo el administrador del CRM puede hacer eso.");
      return;
    }
  } else {
    if (!u) {
      await responder(
        "🔒 <b>Bot de uso interno del equipo</b>\n\nPara vincular tu cuenta:\n1. Genera un código en el panel: Mi cuenta → Telegram.\n2. Envía aquí <code>/vincular TU_CODIGO</code>",
      );
      return;
    }
    if (u.debeCambiarPassword) {
      await responder("🔑 Primero cambia tu contraseña en el panel.");
      return;
    }
    if (
      [
        "/autorizar_grupo",
        "/asignar",
        "/desasignar",
        "/temas",
        "/desautorizar_grupo",
      ].includes(cmd)
    ) {
      await responder("👥 Ese comando se usa dentro de un grupo autorizado.");
      return;
    }
  }
  if (!u) return;

  const vis = perfil === "privado" ? visPrivado(u) : visGrupo(perfil);
  const requiere = async (perm: Permiso, fn: () => Promise<string | string[]>) => {
    await responder(
      tienePermiso(u, perm)
        ? await fn()
        : "⛔ No tienes permiso para este comando.",
    );
  };

  switch (cmd) {
    case "/start":
    case "/ayuda":
    case "/help":
      await responder(ayuda(u, perfil));
      return;
    case "/estado":
      await requiere("reservas.ver", async () => {
        const codigo = arg.toUpperCase().replace(/[^A-Z0-9-]/g, "");
        if (!codigo)
          return "🔖 <b>Indica el código</b>\nEjemplo: <code>/estado LTR-ABC123</code>";
        const r = await buscarReservas(env.DB, codigo, null, 99);
        if (!r.length) return `🔎 No encontré <code>${escHtml(codigo)}</code>.`;
        r.sort((a, b) =>
          a.codigo.localeCompare(b.codigo, "es", { numeric: true }),
        );
        const partes = await detalles(env.DB, vis, r);
        if (partes.length === 1) return partir(partes);
        return partir(
          [
            `🔀 <b>RESERVA DE ${partes.length} TRASLADOS</b>`,
            ...partes.map((p) => `${SEP}\n${p}`),
          ],
          `<code>${escHtml(codigo)}</code>`,
        );
      });
      return;
    case "/buscar":
      await requiere("reservas.ver", async () => {
        if (arg.length < 3)
          return "🔎 <b>Escribe al menos 3 caracteres</b>\nEjemplo: <code>/buscar maria</code>";
        const r = await buscarReservas(env.DB, null, arg.slice(0, 60), 8);
        if (!r.length) return `🔎 Sin resultados para “${escHtml(arg)}”.`;
        if (r.length === 1) return partir(await detalles(env.DB, vis, r));
        return partir([
          `🔎 <b>RESULTADOS</b> · ${r.length === 8 ? "los 8 más recientes" : r.length}`,
          ...r.map((x) =>
            [
              SEP,
              `👤 <b>${escHtml(x.cliente)}</b>`,
              `📅 ${escHtml(fechaTg(x.fecha_servicio))}`,
              escHtml(ESTADO[x.estado] ?? x.estado),
              `<code>/estado ${escHtml(x.codigo)}</code>`,
            ].join("\n"),
          ),
          `${SEP}\n<i>Toca un comando para copiarlo y envíalo para ver el detalle.</i>`,
        ]);
      });
      return;
    case "/hoy":
      await requiere("reservas.ver", () =>
        cmdServicios(env.DB, diaCancun(0), "SERVICIOS DE HOY", vis),
      );
      return;
    case "/manana":
    case "/mañana":
      await requiere("reservas.ver", () =>
        cmdServicios(env.DB, diaCancun(1), "SERVICIOS DE MAÑANA", vis),
      );
      return;
    case "/pendientes":
      await requiere("reservas.ver", () => cmdPendientes(env.DB, vis));
      return;
    case "/consumibles":
      await requiere("productos.ver", () => cmdConsumibles(env.DB));
      return;
    case "/enlace":
      await requiere("reservas.ver", async () => {
        // Los enlaces dan acceso a la reserva: en un grupo los vería cualquiera.
        if (perfil !== "privado")
          return "🔒 Por seguridad, pide el enlace por mensaje privado al bot.";
        const codigo = arg.toUpperCase().replace(/[^A-Z0-9-]/g, "");
        if (!codigo)
          return "🔖 <b>Indica el código</b>\nEjemplo: <code>/enlace LTR-ABC123</code>";
        const r = await buscarReservas(env.DB, codigo, null, 1);
        if (!r.length) return `🔎 No encontré <code>${escHtml(codigo)}</code>.`;
        const meta = await env.DB.prepare(
          "SELECT idioma, es_venta FROM reserva WHERE id = ?",
        )
          .bind(r[0].id)
          .first<{ idioma: string; es_venta: number }>();
        const estadoOn = cfgBool("estado.habilitado");
        const voucherOn =
          cfgBool("voucher.habilitado") &&
          meta?.es_venta === 1 &&
          ["nueva", "confirmada", "completada"].includes(r[0].estado);
        if (!estadoOn && !voucherOn) {
          return "⚠️ <b>No hay enlaces disponibles</b>\nLa consulta de estado y el voucher están apagados, o esta reserva no tiene voucher.";
        }
        const tok = await asegurarTokenEstado(env.DB, r[0].id);
        const L = [
          "🔗 <b>ENLACES PARA EL CLIENTE</b>",
          `🔖 <code>${escHtml(r[0].codigo)}</code>`,
          `👤 <b>${escHtml(r[0].cliente)}</b>`,
        ];
        if (estadoOn)
          L.push(
            `\n📍 <b>Estado de la reserva</b>\n${escHtml(`${cfgTexto("comentarios.url_base").replace(/\/+$/, "")}/e/${tok}`)}`,
          );
        if (voucherOn)
          L.push(`\n📄 <b>Voucher</b>\n${escHtml(urlVoucher(tok, meta?.idioma ?? "es"))}`);
        L.push(
          "",
          "🔒 <i>Cualquiera que tenga un enlace puede ver la reserva: envíalo solo al cliente.</i>",
        );
        return L.join("\n");
      });
      return;
    case "/desvincular":
      if (perfil !== "privado") {
        await responder(
          "🔒 Para desvincular tu cuenta, escribe /desvincular por mensaje privado al bot.",
        );
        return;
      }
      await env.DB.batch([
        env.DB.prepare("DELETE FROM telegram_enlace WHERE chat_id = ?").bind(
          chatId,
        ),
        env.DB.prepare(
          "INSERT INTO actividad (usuario_id, accion, entidad, entidad_id) VALUES (?, 'telegram.desvincular', 'usuario', ?)",
        ).bind(u.id, u.id),
      ]);
      await responder(
        "✅ <b>Cuenta desvinculada</b>\nYa no recibirás respuestas de este bot.",
      );
      return;
    default:
      await responder("🤔 No entiendo ese comando. Envía /ayuda para ver la lista.");
  }
}
