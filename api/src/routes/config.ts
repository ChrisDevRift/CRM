// api/src/routes/config.ts
import { Hono } from "hono";
import type { Bindings } from "../types";
import { requireAuth, tienePermiso, type UsuarioSesion } from "../lib/auth";
import { esAdmin, esSuperadmin } from "../lib/roles";
import {
  CATEGORIAS,
  DEFINICIONES,
  definicionDe,
  validar,
  cfgNum,
  cfgTexto,
  invalidarConfig,
  leerAjustesPrecio,
  errorTipoCambio,
  type Definicion,
} from "../lib/config";
import { registrarActividad } from "../lib/actividad";
import { requireServiceToken } from "../lib/service-auth";
import { enviarResend, remitente } from "../lib/notificaciones";

type Env = { Bindings: Bindings; Variables: { usuario: UsuarioSesion } };
export const configRoutes = new Hono<Env>();

// Lo más sensible solo lo cambia el superadmin; casi todo lo demás, los administradores; el resto, quien tenga config.editar.
function puedeEditar(u: UsuarioSesion, d: Definicion): boolean {
  if (d.editablePor === "superadmin") return esSuperadmin(u);
  return d.editablePor === "admin"
    ? esAdmin(u)
    : tienePermiso(u, "config.editar");
}
// Envía un correo de prueba directo (sin pasar por la cola) para comprobar Resend y el remitente.
configRoutes.post("/probar/correo", requireAuth("config.editar"), async (c) => {
  if (!c.env.RESEND_API_KEY)
    return c.json({ ok: false, mensaje: "Falta el secreto RESEND_API_KEY." });
  const from = remitente();
  if (!from)
    return c.json({
      ok: false,
      mensaje: "Falta el correo remitente (categoría Correos).",
    });

  const para =
    cfgTexto("notificaciones.destinatario_prueba") || c.get("usuario").email;
  const r = await enviarResend(
    c.env.RESEND_API_KEY,
    {
      from,
      to: para,
      subject: "Prueba de correo del CRM",
      text: "Si lees esto, el envío de correos del CRM funciona correctamente.",
    },
    `prueba-${Date.now()}`,
  );
  return c.json(r.ok ? { ok: true, para } : { ok: false, mensaje: r.error });
});
// GET /config/precios (solo el worker de pagos): tipo de cambio, aumento Premium y recargos por fecha.
// 503 = no se pudieron leer; el worker sigue con los últimos que conoce.
configRoutes.get("/precios", requireServiceToken(), async (c) => {
  try {
    return c.json(await leerAjustesPrecio(c.env.DB));
  } catch (e) {
    console.error("config/precios:", e);
    return c.json({ error: "No se pudieron leer los precios" }, 503);
  }
});
// Valores que el panel necesita aunque el usuario no tenga permiso de configuración.
configRoutes.get("/publica", requireAuth(), (c) =>
  c.json({
    mxn_por_usd: cfgNum("moneda.mxn_por_usd"),
    mxn_por_cad: cfgNum("moneda.mxn_por_cad"),
    password_min: cfgNum("seguridad.password_min"),
    nombre_negocio: cfgTexto("negocio.nombre"),
  }),
);

// Historial de cambios
configRoutes.get("/historial", requireAuth("config.ver"), async (c) => {
  const limit = Math.min(parseInt(c.req.query("limit") ?? "30") || 30, 100);
  const { results } = await c.env.DB.prepare(
    `SELECT h.id, h.clave, h.valor_anterior, h.valor_nuevo, h.created_at, u.nombre AS usuario
     FROM configuracion_historial h LEFT JOIN usuario u ON u.id = h.usuario_id
     ORDER BY h.id DESC LIMIT ?`,
  )
    .bind(limit)
    .all<{ clave: string } & Record<string, unknown>>();
  return c.json({
    historial: results.map((r) => ({
      ...r,
      etiqueta: definicionDe(r.clave)?.etiqueta ?? r.clave,
    })),
  });
});

// Verifica la conexión con el worker de pagos y que su tipo de cambio y sus aumentos coincidan con los del CRM.
configRoutes.post("/probar/worker", requireAuth("config.ver"), async (c) => {
  const base = (c.env.PAYMENTS_WORKER_URL || "").replace(/\/+$/, "");
  if (!base)
    return c.json({
      ok: false,
      mensaje: "PAYMENTS_WORKER_URL no está configurada en la API.",
    });
  try {
    // El parámetro evita que una copia en caché (el worker la sirve 5 min) oculte un cambio reciente.
    const res = await fetch(`${base}/config?cb=${Date.now()}`, {
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok)
      return c.json({
        ok: false,
        mensaje: `El worker respondió HTTP ${res.status}.`,
      });
    const w = (await res.json()) as {
      tcMXN?: number;
      tcCAD?: number;
      premiumPct?: number;
      recargos?: unknown;
    };
    const precios = await leerAjustesPrecio(c.env.DB);

    const mxn = precios.tc_mxn;
    const cadPorUsd = precios.tc_cad;
    const okMxn = Math.abs(Number(w.tcMXN) - mxn) < 0.001;
    const okCad = Math.abs(Number(w.tcCAD) - cadPorUsd) < 0.001;
    return c.json({
      ok: true,
      coincide: okMxn && okCad,
      detalle: { mxn: okMxn, cad: okCad },
      precios_coinciden:
        w.premiumPct === precios.premium_pct &&
        JSON.stringify(w.recargos) === JSON.stringify(precios.recargos),
      worker: { tcMXN: w.tcMXN, tcCAD: w.tcCAD },
      crm: {
        mxn_por_usd: mxn,
        cad_por_usd: Math.round(cadPorUsd * 10000) / 10000,
      },
    });
  } catch {
    return c.json({
      ok: false,
      mensaje: "No se pudo conectar con el worker de pagos.",
    });
  }
});

// Todos los ajustes por categoría, con su valor actual
configRoutes.get("/", requireAuth("config.ver"), async (c) => {
  const u = c.get("usuario");
  const { results } = await c.env.DB.prepare(
    `SELECT g.clave, g.valor, g.updated_at, u.nombre AS por
     FROM configuracion g LEFT JOIN usuario u ON u.id = g.actualizado_por`,
  ).all<{
    clave: string;
    valor: string;
    updated_at: string;
    por: string | null;
  }>();
  const guardados = new Map(results.map((r) => [r.clave, r]));

  const categorias = CATEGORIAS.map((cat) => ({
    id: cat.id,
    nombre: cat.nombre,
    ayuda: cat.ayuda,
    items: DEFINICIONES.filter((d) => d.categoria === cat.id).map((d) => {
      const g = guardados.get(d.clave);
      return {
        clave: d.clave,
        etiqueta: d.etiqueta,
        ayuda: d.ayuda ?? null,
        tipo: d.tipo,
        unidad: d.unidad ?? null,
        min: d.min,
        max: d.max,
        requerido: d.requerido ?? false,
        valor: g ? g.valor : String(d.defecto),
        defecto: String(d.defecto),
        personalizado: !!g,
        editable: puedeEditar(u, d),
        solo_superadmin: d.editablePor === "superadmin",
        actualizado: g ? { fecha: g.updated_at, por: g.por } : null,
      };
    }),
  }));

  // Solo se informa si está configurado, nunca el valor.
  return c.json({
    categorias,
    integraciones: {
      worker_pagos: !!c.env.PAYMENTS_WORKER_URL,
      token_servicio: !!c.env.CRM_API_TOKEN,
      resend: !!c.env.RESEND_API_KEY,
      telegram_bot: !!c.env.TELEGRAM_CRM_BOT_TOKEN,
      telegram_secreto: !!c.env.TELEGRAM_WEBHOOK_SECRET,
    },
  });
});

// Guardar uno o varios ajustes: { cambios: { clave: valor } }. Un valor null restablece el valor por defecto.
configRoutes.patch("/", requireAuth("config.editar"), async (c) => {
  const u = c.get("usuario");
  const body = await c.req
    .json<{ cambios?: Record<string, unknown> }>()
    .catch(() => null);
  const cambios = body?.cambios;
  if (!cambios || typeof cambios !== "object" || Array.isArray(cambios)) {
    return c.json({ error: "Falta cambios" }, 400);
  }
  const claves = Object.keys(cambios);
  if (!claves.length || claves.length > 30)
    return c.json({ error: "cambios: entre 1 y 30 ajustes" }, 400);

  const db = c.env.DB;
  const { results } = await db
    .prepare("SELECT clave, valor FROM configuracion")
    .all<{ clave: string; valor: string }>();
  const actuales = new Map(results.map((r) => [r.clave, r.valor]));

  const stmts: D1PreparedStatement[] = [];
  const registro: Record<string, { antes: unknown; despues: unknown }> = {};

  for (const clave of claves) {
    const def = definicionDe(clave);
    if (!def) return c.json({ error: `Ajuste desconocido: ${clave}` }, 400);
    if (!puedeEditar(u, def)) {
      return c.json(
        { error: `Solo el ${def.editablePor === "superadmin" ? "superadministrador" : "administrador"} puede cambiar "${def.etiqueta}"` },
        403,
      );
    }

    const antes = actuales.get(clave); // undefined = está en su valor por defecto
    const crudo = cambios[clave];

    if (crudo === null) {
      if (antes === undefined) continue;
      stmts.push(
        db.prepare("DELETE FROM configuracion WHERE clave = ?").bind(clave),
        db
          .prepare(
            "INSERT INTO configuracion_historial (clave, valor_anterior, valor_nuevo, usuario_id) VALUES (?, ?, NULL, ?)",
          )
          .bind(clave, antes, u.id),
      );
      registro[clave] = { antes, despues: null };
      continue;
    }

    const v = validar(def, crudo);
    if (!v.ok) return c.json({ error: `${def.etiqueta}: ${v.error}` }, 400);
    if (v.valor === (antes ?? String(def.defecto))) continue; // no cambió

    stmts.push(
      db
        .prepare(
          `INSERT INTO configuracion (clave, valor, actualizado_por, updated_at) VALUES (?, ?, ?, datetime('now'))
           ON CONFLICT(clave) DO UPDATE SET valor = excluded.valor,
             actualizado_por = excluded.actualizado_por, updated_at = excluded.updated_at`,
        )
        .bind(clave, v.valor, u.id),
      db
        .prepare(
          "INSERT INTO configuracion_historial (clave, valor_anterior, valor_nuevo, usuario_id) VALUES (?, ?, ?, ?)",
        )
        .bind(clave, antes ?? null, v.valor, u.id),
    );
    registro[clave] = { antes: antes ?? null, despues: v.valor };
  }

  if (!stmts.length) return c.json({ status: "ok", cambios: 0 });
  if (Object.keys(registro).some((k) => k.startsWith("moneda."))) {
    const error = errorTipoCambio((k) =>
      k in registro ? (registro[k].despues as string | null) ?? undefined : actuales.get(k),
    );
    if (error) return c.json({ error }, 400);
  }
  await db.batch(stmts);
  invalidarConfig();
  registrarActividad(c, u.id, "config.editar", {
    entidad: "configuracion",
    detalle: { cambios: registro },
  });
  return c.json({ status: "ok", cambios: Object.keys(registro).length });
});
