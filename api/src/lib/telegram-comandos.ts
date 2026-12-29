// api/src/lib/telegram-comandos.ts
// Comandos del bot, en chats privados y en grupos autorizados. Los permisos de la persona vinculada
// deciden qué comandos puede usar; en grupos, el perfil del grupo decide qué datos se muestran.
import type { Bindings } from "../types";
import { tienePermiso, type UsuarioSesion } from "./auth";
import { TODOS_LOS_PERMISOS, esPermisoValido, type Permiso } from "./permisos";
import { enviarTelegram, escHtml } from "./telegram";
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
    etiqueta: "Fallos del sistema (correos)",
    perfiles: ["administracion"],
  },
  operacion: {
    etiqueta: "Resumen de los servicios de mañana",
    perfiles: ["administracion", "operacion"],
  },
};

const ESTADO: Record<string, string> = {
  cotizacion_pendiente: "Cotización pendiente",
  cotizacion_respondida: "Cotización respondida",
  nueva: "Reserva nueva",
  confirmada: "Reserva confirmada",
  completada: "Servicio completado",
  cancelada: "Cancelada",
};
const PAGO: Record<string, string> = {
  no_aplica: "no aplica",
  pendiente: "pendiente",
  pagado: "pagado",
  fallido: "fallido",
  reembolsado: "reembolsado",
};

export const fecha = (f: string | null) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(f ?? "");
  return m ? `${m[3]}/${m[2]}/${m[1]}` : (f ?? "");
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
/** Nombre corto de un lugar: lo que va antes de la primera coma (las direcciones de Google son largas). */
export const lugar = (s: string) =>
  escHtml(s.split(",")[0].trim().slice(0, 70));
export function haceTexto(min: number): string {
  return min < 60
    ? `${min} min`
    : min < 1440
      ? `${Math.floor(min / 60)} h ${min % 60} min`
      : `${Math.floor(min / 1440)} d`;
}

/** Une líneas sin pasar del límite de Telegram (4096 caracteres). */
export function unir(lineas: string[], max = 3800): string {
  let out = "";
  let usadas = 0;
  for (const l of lineas) {
    if ((out + l + "\n").length > max) break;
    out += l + "\n";
    usadas++;
  }
  const faltan = lineas.length - usadas;
  return out.trimEnd() + (faltan > 0 ? `\n… y ${faltan} más` : "");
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
      rol: string;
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
      f.rol === "admin"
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
      `SELECT r.id, r.codigo, r.estado, r.origen, r.destino, r.fecha_servicio, r.hora_servicio, r.pasajeros,
              r.monto, r.moneda, r.metodo_pago, r.estado_pago, ${SQL_VEHICULO} AS vehiculo, c.nombre AS cliente, c.telefono,
              ${COLS_EXTRAS}
       FROM reserva r JOIN cliente c ON c.id = r.cliente_id LEFT JOIN vehiculo v ON v.id = r.vehiculo_id
       WHERE ${cond.join(" AND ")} ORDER BY r.created_at DESC, r.id DESC LIMIT ?`,
    )
    .bind(...params, limite)
    .all<Res>();
  return results;
}

async function detalle(db: D1Database, vis: Vis, r: Res): Promise<string> {
  const { results: items } = await db
    .prepare(
      "SELECT cantidad, nombre FROM reserva_item WHERE reserva_id = ? ORDER BY id",
    )
    .bind(r.id)
    .all<{ cantidad: number; nombre: string }>();
  const tel = vis.telefono && r.telefono ? ` · 📞 ${escHtml(r.telefono)}` : "";
  const L = [
    `<b>${escHtml(r.codigo)}</b> · ${escHtml(ESTADO[r.estado] ?? r.estado)}`,
    `👤 ${escHtml(r.cliente)}${tel}`,
    `📅 ${fecha(r.fecha_servicio)} ${hora12(r.hora_servicio)}`,
    `📍 ${escHtml(r.origen)} → ${escHtml(r.destino)}`,
    `🚐 ${escHtml(r.vehiculo ?? "—")} · ${r.pasajeros} pax`,
    ...(textoSillas(r) ? [`🧒 ${escHtml(textoSillas(r))}`] : []),
    ...(textoBebidas(r) ? [`🥤 ${escHtml(textoBebidas(r))}`] : []),
  ];
  if (vis.dinero) {
    L.push(
      `💰 $${Math.round(r.monto)} ${escHtml(r.moneda)}${r.metodo_pago ? " · " + escHtml(r.metodo_pago) : ""} (${PAGO[r.estado_pago] ?? escHtml(r.estado_pago)})`,
    );
  }
  if (items.length)
    L.push(
      "🎁 " +
        items.map((i) => `${i.cantidad} × ${escHtml(i.nombre)}`).join(", "),
    );
  return L.join("\n");
}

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
                     r.origen, r.destino, r.vuelo, 0 AS regreso ${base} AND r.fecha_servicio = ? LIMIT 40`,
    )
    .bind(dia)
    .all<S>();
  const { results: reg } = await db
    .prepare(
      `SELECT r.hora_regreso AS hora, r.codigo, c.nombre AS cliente, c.telefono, r.pasajeros, ${SQL_VEHICULO} AS vehiculo,
                     r.destino AS origen, r.origen AS destino, r.vuelo_regreso AS vuelo, 1 AS regreso ${base} AND r.fecha_regreso = ? LIMIT 40`,
    )
    .bind(dia)
    .all<S>();
  return [...ida, ...reg]
    .sort((a, b) => (a.hora ?? "").localeCompare(b.hora ?? ""))
    .map(
      (s) =>
        `${hora12(s.hora)} ${s.regreso ? "↩ " : ""}<b>${escHtml(s.codigo)}</b> · ${escHtml(s.cliente)}${vis.telefono && s.telefono ? " · 📞 " + escHtml(s.telefono) : ""} · ${s.pasajeros} pax · ${escHtml(s.vehiculo ?? "—")}\n   ${lugar(s.origen)} → ${lugar(s.destino)}${s.vuelo ? " ✈ " + escHtml(s.vuelo) : ""}`,
    );
}

async function cmdServicios(
  db: D1Database,
  dia: string,
  titulo: string,
  vis: Vis,
): Promise<string> {
  const lineas = await lineasServicios(db, dia, vis);
  if (!lineas.length) return `${titulo}: no hay servicios.`;
  return unir([
    `<b>${titulo}</b> · ${fecha(dia)} (${lineas.length})`,
    ...lineas,
  ]);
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
  return results.map((r) => `• ${r.total} × ${escHtml(r.nombre)}`);
}

async function cmdConsumibles(db: D1Database): Promise<string> {
  const hoy = diaCancun(0);
  const manana = diaCancun(1);
  const lineas = await lineasConsumibles(db, hoy, manana);
  if (!lineas.length)
    return `Sin consumibles para ${fecha(hoy)} y ${fecha(manana)}.`;
  return unir([
    `<b>Qué cargar</b> · ${fecha(hoy)} y ${fecha(manana)}`,
    ...lineas,
  ]);
}

async function cmdPendientes(db: D1Database, vis: Vis): Promise<string> {
  const { results } = await db
    .prepare(
      `SELECT r.codigo, r.created_at, r.origen, r.destino, r.fecha_servicio, c.nombre, c.telefono
       FROM reserva r JOIN cliente c ON c.id = r.cliente_id
       WHERE r.estado = 'cotizacion_pendiente' ORDER BY r.created_at LIMIT 30`,
    )
    .all<{
      codigo: string;
      created_at: string;
      origen: string;
      destino: string;
      fecha_servicio: string;
      nombre: string;
      telefono: string | null;
    }>();
  if (!results.length)
    return "✅ No hay cotizaciones pendientes por responder.";
  const lineas = results.map((r) => {
    const min = Math.max(
      0,
      Math.round(
        (Date.now() -
          new Date(r.created_at.replace(" ", "T") + "Z").getTime()) /
          60_000,
      ),
    );
    const tel =
      vis.telefono && r.telefono ? ` · 📞 ${escHtml(r.telefono)}` : "";
    return `• <b>${escHtml(r.codigo)}</b> · ${escHtml(r.nombre)}${tel} · hace ${haceTexto(min)}\n   ${lugar(r.origen)} → ${lugar(r.destino)} · ${fecha(r.fecha_servicio)}`;
  });
  return unir([
    `<b>Cotizaciones por responder</b> (${results.length})`,
    ...lineas,
  ]);
}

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
    await responder("Demasiados intentos. Espera unos minutos.");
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
      "Código inválido o vencido. Genera uno nuevo en el panel (Mi cuenta → Telegram).",
    );
    return;
  }
  const usuario = await env.DB.prepare(
    "SELECT nombre FROM usuario WHERE id = ? AND activo = 1",
  )
    .bind(fila.usuario_id)
    .first<{ nombre: string }>();
  if (!usuario) {
    await responder("Esa cuenta no está activa.");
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
    `✅ Vinculado como <b>${escHtml(usuario.nombre)}</b>. Envía /ayuda para ver los comandos.`,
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
      "Indica el perfil:\n<code>/autorizar_grupo administracion</code> (ve montos, pagos y teléfonos)\n<code>/autorizar_grupo operacion</code> (ve teléfonos, sin montos ni pagos)",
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
  const cats = permitidas.map((k) => `<code>${k}</code>`).join(", ");
  await responder(
    `✅ Grupo autorizado con perfil <b>${perfil === "operacion" ? "Operación" : "Administración"}</b>.\nAhora, dentro de cada tema, usa <code>/asignar CATEGORÍA</code> para elegir qué alertas recibe. Categorías disponibles: ${cats}.`,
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
    .map(([k, c]) => `<code>${k}</code> · ${c.etiqueta}`)
    .join("\n");

  if (cmd === "/asignar" || cmd === "/desasignar") {
    const cat = arg.toLowerCase();
    const def = CATEGORIAS_TEMA[cat];
    if (!def) {
      await responder(
        `Indica la categoría. Ejemplo: <code>${cmd} ${disponibles[0][0]}</code>\n\n${lista}`,
      );
      return;
    }
    if (!def.perfiles.includes(perfil)) {
      await responder(
        "Esa categoría no está disponible en un grupo de este perfil.",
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
        `✅ Las alertas de «${def.etiqueta}» llegarán a ${hilo ? "este tema" : "este chat"}.`,
      );
    } else {
      await env.DB.prepare(
        "DELETE FROM telegram_tema WHERE chat_id = ? AND categoria = ?",
      )
        .bind(chatId, cat)
        .run();
      await responder(`Listo: «${def.etiqueta}» ya no se envía a este grupo.`);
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
              `• ${CATEGORIAS_TEMA[r.categoria]?.etiqueta ?? r.categoria} → ${r.thread_id ? "tema " + r.thread_id : "chat general"}`,
          )
          .join("\n")
      : "Todavía no hay alertas asignadas.";
    await responder(
      `<b>Perfil:</b> ${perfil === "operacion" ? "Operación" : "Administración"}\n${asignadas}\n\n<b>Disponibles</b>\n${lista}`,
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
      "Grupo desautorizado. El bot ya no responde ni envía alertas aquí.",
    );
  }
}

function ayuda(u: UsuarioSesion, perfil: "privado" | PerfilGrupo): string {
  const ver = tienePermiso(u, "reservas.ver");
  const L = [`Hola <b>${escHtml(u.nombre)}</b>. Comandos disponibles:`];
  if (ver) {
    L.push(
      "/estado CÓDIGO · estado de una reserva o cotización",
      "/buscar TEXTO · por nombre, correo, teléfono o código",
      "/hoy · servicios de hoy",
      "/manana · servicios de mañana",
      "/pendientes · cotizaciones por responder",
      "/enlace CÓDIGO · enlaces de estado y voucher para mandar al cliente (solo en privado)",
    );
  }
  if (tienePermiso(u, "productos.ver"))
    L.push("/consumibles · qué cargar hoy y mañana");
  if (perfil === "privado")
    L.push("/desvincular · desconectar esta cuenta de Telegram");
  if (perfil !== "privado" && u.rol === "admin") {
    L.push(
      "\n<b>Administrador del grupo</b>",
      "/asignar CATEGORÍA · alertas en este tema",
      "/desasignar CATEGORÍA",
      "/temas · ver asignaciones",
      "/desautorizar_grupo",
    );
  }
  if (!ver)
    L.push("\nTu usuario aún no tiene permiso para consultar reservas.");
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
  const responder = (html: string) => enviarTelegram(token, chatId, html, hilo);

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
    const esAdmin = !!u && u.rol === "admin" && !u.debeCambiarPassword;
    if (cmd === "/autorizar_grupo") {
      if (esAdmin) await autorizarGrupo(env, msg, u!, arg, responder);
      return; // si no es el administrador, silencio
    }
    const g = await env.DB.prepare(
      "SELECT perfil FROM telegram_grupo WHERE chat_id = ?",
    )
      .bind(chatId)
      .first<{ perfil: PerfilGrupo }>();
    if (!g) {
      if (esAdmin) {
        await responder(
          "Este grupo no está autorizado. Usa <code>/autorizar_grupo administracion</code> o <code>/autorizar_grupo operacion</code>.",
        );
      }
      return; // grupo no autorizado: silencio
    }
    if (!u || u.debeCambiarPassword) return; // quien no está vinculado no recibe nada
    perfil = g.perfil;
    if (cmd === "/vincular") {
      await responder(
        "Por seguridad, envía /vincular por mensaje privado al bot, no aquí en el grupo.",
      );
      return;
    }
    if (
      ["/asignar", "/desasignar", "/temas", "/desautorizar_grupo"].includes(cmd)
    ) {
      if (esAdmin)
        await comandoGrupo(env, msg, u, cmd, arg, g.perfil, hilo, responder);
      else await responder("Solo el administrador del CRM puede hacer eso.");
      return;
    }
  } else {
    if (!u) {
      await responder(
        "Este bot es de uso interno del equipo. Para vincular tu cuenta, genera un código en el panel (Mi cuenta → Telegram) y envía:\n<code>/vincular TU_CODIGO</code>",
      );
      return;
    }
    if (u.debeCambiarPassword) {
      await responder("Primero cambia tu contraseña en el panel.");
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
      await responder("Ese comando se usa dentro de un grupo autorizado.");
      return;
    }
  }
  if (!u) return;

  const vis = perfil === "privado" ? visPrivado(u) : visGrupo(perfil);
  const requiere = async (perm: Permiso, fn: () => Promise<string>) => {
    await responder(
      tienePermiso(u, perm)
        ? await fn()
        : "No tienes permiso para este comando.",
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
          return "Indica el código. Ejemplo: <code>/estado LTR-ABC123</code>";
        const r = await buscarReservas(env.DB, codigo, null, 10);
        if (!r.length) return `No encontré <b>${escHtml(codigo)}</b>.`;
        r.sort((a, b) =>
          a.codigo.localeCompare(b.codigo, "es", { numeric: true }),
        );
        const partes = await Promise.all(r.map((x) => detalle(env.DB, vis, x)));
        return partes.length === 1
          ? partes[0]
          : unir([
              `<b>Reserva de ${partes.length} servicios</b>`,
              ...partes.flatMap((p) => [p, ""]),
            ]);
      });
      return;
    case "/buscar":
      await requiere("reservas.ver", async () => {
        if (arg.length < 3)
          return "Escribe al menos 3 caracteres. Ejemplo: <code>/buscar maria</code>";
        const r = await buscarReservas(env.DB, null, arg.slice(0, 60), 8);
        if (!r.length) return `Sin resultados para “${escHtml(arg)}”.`;
        if (r.length === 1) return detalle(env.DB, vis, r[0]);
        return unir([
          `<b>Resultados</b> (${r.length})`,
          ...r.map(
            (x) =>
              `• <b>${escHtml(x.codigo)}</b> · ${escHtml(ESTADO[x.estado] ?? x.estado)} · ${fecha(x.fecha_servicio)} · ${escHtml(x.cliente)}`,
          ),
          "Detalle: <code>/estado CÓDIGO</code>",
        ]);
      });
      return;
    case "/hoy":
      await requiere("reservas.ver", () =>
        cmdServicios(env.DB, diaCancun(0), "Hoy", vis),
      );
      return;
    case "/manana":
    case "/mañana":
      await requiere("reservas.ver", () =>
        cmdServicios(env.DB, diaCancun(1), "Mañana", vis),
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
          return "Por seguridad, pide el enlace por mensaje privado al bot.";
        const codigo = arg.toUpperCase().replace(/[^A-Z0-9-]/g, "");
        if (!codigo)
          return "Indica el código. Ejemplo: <code>/enlace LTR-ABC123</code>";
        const r = await buscarReservas(env.DB, codigo, null, 1);
        if (!r.length) return `No encontré <b>${escHtml(codigo)}</b>.`;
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
          return "No hay enlaces disponibles: la consulta de estado y el voucher están apagados, o esta reserva no tiene voucher.";
        }
        const tok = await asegurarTokenEstado(env.DB, r[0].id);
        const L = [
          `🔗 Enlaces para ${escHtml(r[0].cliente)} (<b>${escHtml(r[0].codigo)}</b>):`,
        ];
        if (estadoOn)
          L.push(
            `Estado: ${escHtml(`${cfgTexto("comentarios.url_base").replace(/\/+$/, "")}/e/${tok}`)}`,
          );
        if (voucherOn)
          L.push(`Voucher: ${escHtml(urlVoucher(tok, meta?.idioma ?? "es"))}`);
        L.push(
          "",
          "Cualquiera que tenga un enlace puede ver la reserva: envíalo solo al cliente.",
        );
        return L.join("\n");
      });
      return;
    case "/desvincular":
      if (perfil !== "privado") {
        await responder(
          "Para desvincular tu cuenta, escribe /desvincular por mensaje privado al bot.",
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
        "Cuenta desvinculada. Ya no recibirás respuestas de este bot.",
      );
      return;
    default:
      await responder("No entiendo ese comando. Envía /ayuda.");
  }
}
