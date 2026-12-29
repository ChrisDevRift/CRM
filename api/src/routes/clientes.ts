//api/src/routes/clientes.ts
import { Hono } from "hono";
import type { Bindings } from "../types";
import { requireAuth, type UsuarioSesion } from "../lib/auth";
import { montoEnUsd, sqlMontoUsd } from "../lib/moneda";
import { normalizarTelefono } from "../lib/telefono";
import { registrarActividad } from "../lib/actividad";

export const clientesRoutes = new Hono<{
  Bindings: Bindings;
  Variables: { usuario: UsuarioSesion };
}>();
type Detalle = Record<string, unknown>;
const evento = (
  db: D1Database,
  clienteId: number,
  usuarioId: number | null,
  tipo: string,
  detalle: Detalle,
) =>
  db
    .prepare(
      "INSERT INTO cliente_evento (cliente_id, usuario_id, tipo, detalle) VALUES (?, ?, ?, ?)",
    )
    .bind(clienteId, usuarioId, tipo, JSON.stringify(detalle));
const ultimos10 = (t: string) => t.replace(/\D/g, "").slice(-10);
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
// Total por moneda de las reservas vigentes (vendidas y no canceladas).
const sumaMoneda = (m: "USD" | "MXN" | "CAD") =>
  `ROUND(COALESCE(SUM(CASE WHEN r.es_venta = 1 AND r.estado != 'cancelada' AND r.moneda = '${m}' THEN r.monto ELSE 0 END), 0), 2)`;
// ── GET /clientes?q=&limit=&offset= ──────────────────────────────────────
// Totales por moneda (usd/mxn/cad). "total_usd" es solo un ESTIMADO con el tipo de cambio de Configuración.
clientesRoutes.get("/", requireAuth("clientes.ver"), async (c) => {
  const q = (c.req.query("q") ?? "").trim();
  const limit = Math.min(parseInt(c.req.query("limit") ?? "50") || 50, 200);
  const offset = Math.max(parseInt(c.req.query("offset") ?? "0") || 0, 0);

  const params: unknown[] = [];
  let where = "";
  if (q) {
    where = `WHERE (c.nombre LIKE ? OR c.email LIKE ? OR c.telefono LIKE ?
         OR c.id IN (SELECT cliente_id FROM cliente_correo WHERE email LIKE ?)
         OR c.id IN (SELECT cliente_id FROM cliente_telefono WHERE telefono LIKE ?))`;
    const like = `%${q}%`;
    params.push(like, like, like, like, like);
  }

  const { results } = await c.env.DB.prepare(
    `SELECT c.id, c.nombre, c.email, c.telefono, c.idioma_preferido, c.fecha_alta,
            COUNT(r.id) AS reservas,
            ${sumaMoneda("USD")} AS usd,
            ${sumaMoneda("MXN")} AS mxn,
            ${sumaMoneda("CAD")} AS cad,
            ROUND(COALESCE(SUM(CASE WHEN r.es_venta = 1 AND r.estado != 'cancelada'
                                  THEN ${sqlMontoUsd()} ELSE 0 END), 0), 2) AS total_usd,
            MAX(r.fecha_servicio) AS ultimo_servicio
     FROM cliente c
     LEFT JOIN reserva r ON r.cliente_id = c.id
     ${where}
     GROUP BY c.id
     ORDER BY ultimo_servicio IS NULL, ultimo_servicio DESC, c.id DESC
     LIMIT ? OFFSET ?`,
  )
    .bind(...params, limit, offset)
    .all();

  return c.json({ clientes: results });
});
// ── POST /clientes/normalizar-telefonos?aplicar=1 ────────────────────────
// Sin "aplicar" solo muestra qué cambiaría. "revisar" = números que no se tocan y hay que mirar a mano.
clientesRoutes.post(
  "/normalizar-telefonos",
  requireAuth("clientes.editar"),
  async (c) => {
    const aplicar = c.req.query("aplicar") === "1";
    const { results } = await c.env.DB.prepare(
      "SELECT id, nombre, telefono FROM cliente WHERE telefono IS NOT NULL AND telefono != ''",
    ).all<{ id: number; nombre: string; telefono: string }>();

    const cambios: {
      id: number;
      nombre: string;
      antes: string;
      despues: string;
    }[] = [];
    const revisar: {
      id: number;
      nombre: string;
      telefono: string;
      motivo: string;
    }[] = [];
    for (const r of results) {
      const n = normalizarTelefono(r.telefono);
      if (n === null)
        revisar.push({
          id: r.id,
          nombre: r.nombre,
          telefono: r.telefono,
          motivo: "formato no reconocido",
        });
      else if (n !== r.telefono)
        cambios.push({
          id: r.id,
          nombre: r.nombre,
          antes: r.telefono,
          despues: n,
        });
      else if (!n.startsWith("+52"))
        revisar.push({
          id: r.id,
          nombre: r.nombre,
          telefono: r.telefono,
          motivo: "número extranjero: confirma que es correcto",
        });
    }

    if (aplicar) {
      for (let i = 0; i < cambios.length; i += 50) {
        await c.env.DB.batch(
          cambios
            .slice(i, i + 50)
            .map((x) =>
              c.env.DB.prepare(
                "UPDATE cliente SET telefono = ? WHERE id = ?",
              ).bind(x.despues, x.id),
            ),
        );
      }
    }
    return c.json({ aplicado: aplicar, cambios, revisar });
  },
);
// ── GET /clientes/duplicados ─────────────────────────────────────────────
// Clientes que comparten teléfono (últimos 10 dígitos). Los teléfonos ya están normalizados.
clientesRoutes.get("/duplicados", requireAuth("clientes.ver"), async (c) => {
  const { results } = await c.env.DB.prepare(
    `SELECT c.id, c.nombre, c.email, c.telefono, substr(c.telefono, -10) AS clave,
            (SELECT COUNT(*) FROM reserva r WHERE r.cliente_id = c.id) AS reservas
     FROM cliente c
     WHERE c.telefono IS NOT NULL AND length(c.telefono) >= 10
       AND substr(c.telefono, -10) IN (
         SELECT substr(telefono, -10) FROM cliente
         WHERE telefono IS NOT NULL AND length(telefono) >= 10
         GROUP BY 1 HAVING COUNT(*) > 1)
     ORDER BY clave, c.id`,
  ).all<{
    id: number;
    nombre: string;
    email: string | null;
    telefono: string;
    clave: string;
    reservas: number;
  }>();

  const grupos = new Map<string, typeof results>();
  for (const r of results) {
    const g = grupos.get(r.clave);
    if (g) g.push(r);
    else grupos.set(r.clave, [r]);
  }
  return c.json({ grupos: [...grupos.values()] });
});
// ── GET /clientes/:id ────────────────────────────────────────────────────
clientesRoutes.get("/:id", requireAuth("clientes.ver"), async (c) => {
  const id = parseInt(c.req.param("id"));
  if (!Number.isFinite(id)) return c.json({ error: "id inválido" }, 400);

  const cliente = await c.env.DB.prepare("SELECT * FROM cliente WHERE id = ?")
    .bind(id)
    .first();
  if (!cliente) return c.json({ error: "No encontrado" }, 404);

  const { results: reservas } = await c.env.DB.prepare(
    `SELECT id, codigo, estado, es_venta, tipo_viaje, origen, destino,
            fecha_servicio, hora_servicio, monto, moneda
     FROM reserva WHERE cliente_id = ?
     ORDER BY fecha_servicio DESC, id DESC LIMIT 200`,
  )
    .bind(id)
    .all<{
      es_venta: number;
      estado: string;
      moneda: string;
      monto: number;
      fecha_servicio: string;
    }>();

  const vigentes = reservas.filter(
    (r) => r.es_venta === 1 && r.estado !== "cancelada",
  );
  const totales: Record<string, number> = { USD: 0, MXN: 0, CAD: 0 };
  let estimado = 0;
  for (const r of vigentes) {
    totales[r.moneda] = (totales[r.moneda] ?? 0) + Number(r.monto);
    estimado += montoEnUsd(r.monto, r.moneda);
  }
  const redondear = (n: number) => Math.round(n * 100) / 100;
  for (const m of Object.keys(totales)) totales[m] = redondear(totales[m]);

  const resumen = {
    reservas: reservas.length,
    totales, // exacto, por moneda
    estimado_usd: redondear(estimado), // solo referencia
    total_usd: redondear(estimado), // compatibilidad con la versión anterior del panel
    ultimo_servicio: reservas.length ? reservas[0].fecha_servicio : null,
  };

  const { results: correos } = await c.env.DB.prepare(
    "SELECT id, email FROM cliente_correo WHERE cliente_id = ? ORDER BY id",
  )
    .bind(id)
    .all<{ id: number; email: string }>();
  const { results: telefonos } = await c.env.DB.prepare(
    "SELECT id, telefono FROM cliente_telefono WHERE cliente_id = ? ORDER BY id",
  )
    .bind(id)
    .all<{ id: number; telefono: string }>();

  return c.json({ cliente, resumen, reservas, correos, telefonos });
});
// ── PATCH /clientes/:id ──────────────────────────────────────────────────
clientesRoutes.patch("/:id", requireAuth("clientes.editar"), async (c) => {
  const id = parseInt(c.req.param("id"));
  if (!Number.isFinite(id)) return c.json({ error: "id inválido" }, 400);

  const body = await c.req.json<Record<string, unknown>>().catch(() => null);
  if (!body || typeof body !== "object")
    return c.json({ error: "JSON inválido" }, 400);

  const vacio = (v: unknown) =>
    v === null || v === undefined || String(v).trim() === "";
  const nuevos: Record<string, string | null> = {};

  for (const [campo, valor] of Object.entries(body)) {
    const s = vacio(valor) ? "" : String(valor).trim();
    switch (campo) {
      case "nombre":
        if (s.length < 2 || s.length > 100)
          return c.json({ error: "nombre: entre 2 y 100 caracteres" }, 400);
        nuevos.nombre = s;
        break;
      case "email": {
        const correo = s.toLowerCase();
        if (correo && !EMAIL_RE.test(correo))
          return c.json({ error: "email: formato inválido" }, 400);
        nuevos.email = correo || null;
        break;
      }
      case "telefono": {
        if (!s) {
          nuevos.telefono = null;
          break;
        }
        const tel = normalizarTelefono(s);
        if (!tel)
          return c.json(
            {
              error:
                "telefono: usa formato internacional, por ejemplo +52 998 123 4567",
            },
            400,
          );
        nuevos.telefono = tel;
        break;
      }
      case "idioma_preferido":
        if (s !== "es" && s !== "en")
          return c.json({ error: "idioma_preferido: es o en" }, 400);
        nuevos.idioma_preferido = s;
        break;
      case "notas_internas":
        if (s.length > 2000)
          return c.json(
            { error: "notas_internas: máximo 2000 caracteres" },
            400,
          );
        nuevos.notas_internas = s || null;
        break;
      default:
        return c.json({ error: `Campo no editable: ${campo}` }, 400);
    }
  }

  const db = c.env.DB;
  const actual = await db
    .prepare(
      "SELECT nombre, email, telefono, idioma_preferido, notas_internas FROM cliente WHERE id = ?",
    )
    .bind(id)
    .first<Record<string, string | null>>();
  if (!actual) return c.json({ error: "No encontrado" }, 404);

  if (nuevos.email) {
    const ocupado = await db
      .prepare(
        "SELECT cliente_id FROM cliente_correo WHERE email = ? AND cliente_id != ?",
      )
      .bind(nuevos.email, id)
      .first();
    if (ocupado)
      return c.json({ error: "Ese correo ya pertenece a otro cliente" }, 409);
  }

  // Solo se guarda lo que cambió. Las notas largas se resumen en el historial.
  const resumir = (campo: string, v: string | null) =>
    campo === "notas_internas" && v && v.length > 80 ? v.slice(0, 77) + "…" : v;
  const cambios: Record<string, { antes: unknown; despues: unknown }> = {};
  const sets: string[] = [];
  const params: unknown[] = [];
  for (const [campo, nuevo] of Object.entries(nuevos)) {
    const antes = actual[campo] ?? null;
    if (antes === nuevo) continue;
    cambios[campo] = {
      antes: resumir(campo, antes),
      despues: resumir(campo, nuevo),
    };
    sets.push(`${campo} = ?`); // los nombres de columna salen solo del switch de arriba
    params.push(nuevo);
  }
  if (!sets.length) return c.json({ status: "ok", cambios: 0 });

  const u = c.get("usuario");
  const st = [
    db
      .prepare(`UPDATE cliente SET ${sets.join(", ")} WHERE id = ?`)
      .bind(...params, id),
    evento(db, id, u.id, "editado", cambios),
  ];
  // Si el nuevo correo principal ya era uno de sus alternos, deja de estar duplicado.
  if (nuevos.email && cambios.email)
    st.push(
      db
        .prepare(
          "DELETE FROM cliente_correo WHERE cliente_id = ? AND email = ?",
        )
        .bind(id, nuevos.email),
    );
  try {
    await db.batch(st);
  } catch (e) {
    if (String(e).includes("UNIQUE"))
      return c.json({ error: "Ese correo ya pertenece a otro cliente" }, 409);
    throw e;
  }
  registrarActividad(c, u.id, "cliente.editar", {
    entidad: "cliente",
    entidadId: id,
    detalle: {
      nombre: nuevos.nombre ?? actual.nombre,
      campos: Object.keys(cambios),
    },
  });
  return c.json({ status: "ok", cambios: Object.keys(cambios).length });
});
// ── Contactos alternos ───────────────────────────────────────────────────
const TIPOS = ["correo", "telefono"] as const;
type Tipo = (typeof TIPOS)[number];
const esTipo = (t: string): t is Tipo =>
  (TIPOS as readonly string[]).includes(t);

// POST /clientes/:id/contactos  { tipo: "correo"|"telefono", valor }
clientesRoutes.post(
  "/:id/contactos",
  requireAuth("clientes.editar"),
  async (c) => {
    const id = parseInt(c.req.param("id"));
    const b = await c.req
      .json<{ tipo?: string; valor?: unknown }>()
      .catch(() => null);
    const tipo = String(b?.tipo ?? "");
    if (!Number.isFinite(id) || !esTipo(tipo))
      return c.json({ error: "datos inválidos" }, 400);
    const db = c.env.DB;
    if (
      !(await db
        .prepare("SELECT 1 AS ok FROM cliente WHERE id = ?")
        .bind(id)
        .first())
    )
      return c.json({ error: "No encontrado" }, 404);

    let valor = String(b?.valor ?? "").trim();
    if (tipo === "correo") {
      valor = valor.toLowerCase();
      if (!EMAIL_RE.test(valor))
        return c.json({ error: "correo: formato inválido" }, 400);
      const d = await db
        .prepare(
          `SELECT id AS cid, nombre FROM cliente WHERE email = ?1
         UNION SELECT k.cliente_id, c.nombre FROM cliente_correo k JOIN cliente c ON c.id = k.cliente_id WHERE k.email = ?1`,
        )
        .bind(valor)
        .first<{ cid: number; nombre: string }>();
      if (d)
        return c.json(
          {
            error:
              d.cid === id
                ? "Ese correo ya está registrado en este cliente"
                : `Ese correo ya pertenece a «${d.nombre}». Si es la misma persona, usa Fusionar.`,
          },
          409,
        );
    } else {
      const tel = normalizarTelefono(valor);
      if (!tel)
        return c.json(
          {
            error:
              "telefono: usa formato internacional, por ejemplo +52 998 123 4567",
          },
          400,
        );
      valor = tel;
      const d = await db
        .prepare(
          `SELECT id AS cid, nombre FROM cliente WHERE substr(telefono, -10) = ?1
         UNION SELECT k.cliente_id, c.nombre FROM cliente_telefono k JOIN cliente c ON c.id = k.cliente_id WHERE substr(k.telefono, -10) = ?1`,
        )
        .bind(ultimos10(tel))
        .first<{ cid: number; nombre: string }>();
      if (d)
        return c.json(
          {
            error:
              d.cid === id
                ? "Ese teléfono ya está registrado en este cliente"
                : `Ese teléfono ya pertenece a «${d.nombre}». Si es la misma persona, usa Fusionar.`,
          },
          409,
        );
    }

    const u = c.get("usuario");
    await db.batch([
      tipo === "correo"
        ? db
            .prepare(
              "INSERT INTO cliente_correo (cliente_id, email) VALUES (?, ?)",
            )
            .bind(id, valor)
        : db
            .prepare(
              "INSERT INTO cliente_telefono (cliente_id, telefono) VALUES (?, ?)",
            )
            .bind(id, valor),
      evento(db, id, u.id, "contacto", { accion: "agregó", tipo, valor }),
    ]);
    registrarActividad(c, u.id, "cliente.contacto", {
      entidad: "cliente",
      entidadId: id,
      detalle: { accion: "agregó", tipo, valor },
    });
    return c.json({ status: "ok" }, 201);
  },
);

// DELETE /clientes/:id/contactos/:tipo/:rowId
clientesRoutes.delete(
  "/:id/contactos/:tipo/:rowId",
  requireAuth("clientes.editar"),
  async (c) => {
    const id = parseInt(c.req.param("id"));
    const rowId = parseInt(c.req.param("rowId"));
    const tipo = c.req.param("tipo");
    if (!Number.isFinite(id) || !Number.isFinite(rowId) || !esTipo(tipo))
      return c.json({ error: "datos inválidos" }, 400);
    const db = c.env.DB;
    const tabla = tipo === "correo" ? "cliente_correo" : "cliente_telefono";
    const col = tipo === "correo" ? "email" : "telefono";
    const fila = await db
      .prepare(
        `SELECT ${col} AS valor FROM ${tabla} WHERE id = ? AND cliente_id = ?`,
      )
      .bind(rowId, id)
      .first<{ valor: string }>();
    if (!fila) return c.json({ error: "No encontrado" }, 404);

    const u = c.get("usuario");
    await db.batch([
      db.prepare(`DELETE FROM ${tabla} WHERE id = ?`).bind(rowId),
      evento(db, id, u.id, "contacto", {
        accion: "quitó",
        tipo,
        valor: fila.valor,
      }),
    ]);
    registrarActividad(c, u.id, "cliente.contacto", {
      entidad: "cliente",
      entidadId: id,
      detalle: { accion: "quitó", tipo, valor: fila.valor },
    });
    return c.json({ status: "ok" });
  },
);

// POST /clientes/:id/contactos/:tipo/:rowId/principal → el alterno pasa a principal y el principal pasa a alterno.
clientesRoutes.post(
  "/:id/contactos/:tipo/:rowId/principal",
  requireAuth("clientes.editar"),
  async (c) => {
    const id = parseInt(c.req.param("id"));
    const rowId = parseInt(c.req.param("rowId"));
    const tipo = c.req.param("tipo");
    if (!Number.isFinite(id) || !Number.isFinite(rowId) || !esTipo(tipo))
      return c.json({ error: "datos inválidos" }, 400);
    const db = c.env.DB;
    const tabla = tipo === "correo" ? "cliente_correo" : "cliente_telefono";
    const col = tipo === "correo" ? "email" : "telefono";
    const alt = await db
      .prepare(
        `SELECT ${col} AS valor FROM ${tabla} WHERE id = ? AND cliente_id = ?`,
      )
      .bind(rowId, id)
      .first<{ valor: string }>();
    const cli = await db
      .prepare(`SELECT ${col} AS valor FROM cliente WHERE id = ?`)
      .bind(id)
      .first<{ valor: string | null }>();
    if (!alt || !cli) return c.json({ error: "No encontrado" }, 404);

    const u = c.get("usuario");
    await db.batch([
      db
        .prepare(`UPDATE cliente SET ${col} = ? WHERE id = ?`)
        .bind(alt.valor, id),
      cli.valor
        ? db
            .prepare(`UPDATE ${tabla} SET ${col} = ? WHERE id = ?`)
            .bind(cli.valor, rowId)
        : db.prepare(`DELETE FROM ${tabla} WHERE id = ?`).bind(rowId),
      evento(db, id, u.id, "contacto", {
        accion: "principal",
        tipo,
        valor: alt.valor,
        anterior: cli.valor,
      }),
    ]);
    registrarActividad(c, u.id, "cliente.contacto", {
      entidad: "cliente",
      entidadId: id,
      detalle: { accion: "principal", tipo, valor: alt.valor },
    });
    return c.json({ status: "ok" });
  },
);

// GET /clientes/:id/eventos
clientesRoutes.get("/:id/eventos", requireAuth("clientes.ver"), async (c) => {
  const id = parseInt(c.req.param("id"));
  if (!Number.isFinite(id)) return c.json({ error: "id inválido" }, 400);
  const { results } = await c.env.DB.prepare(
    `SELECT e.id, e.tipo, e.detalle, e.created_at, u.nombre AS usuario
     FROM cliente_evento e LEFT JOIN usuario u ON u.id = e.usuario_id
     WHERE e.cliente_id = ? ORDER BY e.id DESC LIMIT 100`,
  )
    .bind(id)
    .all<{
      id: number;
      tipo: string;
      detalle: string | null;
      created_at: string;
      usuario: string | null;
    }>();
  return c.json({
    eventos: results.map((e) => {
      let detalle: unknown = null;
      try {
        detalle = e.detalle ? JSON.parse(e.detalle) : null;
      } catch {
        /* queda null */
      }
      return { ...e, detalle };
    }),
  });
});
// ── POST /clientes/:id/fusionar  { origen_id } ───────────────────────────
// El cliente :id se conserva; "origen_id" se elimina y todo pasa al conservado.
// Todo va en un solo lote: o se hace completo o no se toca nada.
clientesRoutes.post(
  "/:id/fusionar",
  requireAuth("clientes.editar"),
  async (c) => {
    const id = parseInt(c.req.param("id"));
    const body = await c.req.json<{ origen_id?: unknown }>().catch(() => null);
    const origenId = parseInt(String(body?.origen_id ?? ""));
    if (!Number.isFinite(id) || !Number.isFinite(origenId))
      return c.json({ error: "ids inválidos" }, 400);
    if (id === origenId)
      return c.json(
        { error: "No se puede fusionar un cliente consigo mismo" },
        400,
      );

    type Fila = {
      id: number;
      nombre: string;
      email: string | null;
      telefono: string | null;
      notas_internas: string | null;
    };
    const db = c.env.DB;
    const sel =
      "SELECT id, nombre, email, telefono, notas_internas FROM cliente WHERE id = ?";
    const [dest, orig] = await Promise.all([
      db.prepare(sel).bind(id).first<Fila>(),
      db.prepare(sel).bind(origenId).first<Fila>(),
    ]);
    if (!dest || !orig) return c.json({ error: "No encontrado" }, 404);

    const nReservas =
      (
        await db
          .prepare("SELECT COUNT(*) AS n FROM reserva WHERE cliente_id = ?")
          .bind(origenId)
          .first<{ n: number }>()
      )?.n ?? 0;

    const u = c.get("usuario");
    // Las notas del duplicado se conservan; la fusión en sí queda en el historial, no en las notas.
    const notas = orig.notas_internas
      ? [
          dest.notas_internas,
          `Notas de «${orig.nombre}»: ${orig.notas_internas}`,
        ]
          .filter(Boolean)
          .join("\n")
          .slice(-2000)
      : dest.notas_internas;

    const emailNuevo = !dest.email && orig.email ? orig.email : null;
    const emailAlterno =
      dest.email && orig.email && dest.email !== orig.email ? orig.email : null;
    const mismoTel =
      !!dest.telefono &&
      !!orig.telefono &&
      ultimos10(dest.telefono) === ultimos10(orig.telefono);
    const telefonoAlterno =
      dest.telefono && orig.telefono && !mismoTel ? orig.telefono : null;

    const st: D1PreparedStatement[] = [
      db
        .prepare("UPDATE reserva SET cliente_id = ? WHERE cliente_id = ?")
        .bind(id, origenId),
      db
        .prepare("UPDATE comentario SET cliente_id = ? WHERE cliente_id = ?")
        .bind(id, origenId),
      db
        .prepare(
          "UPDATE cliente_correo SET cliente_id = ? WHERE cliente_id = ?",
        )
        .bind(id, origenId),
      db
        .prepare(
          "UPDATE cliente_telefono SET cliente_id = ? WHERE cliente_id = ?",
        )
        .bind(id, origenId),
      db
        .prepare(
          "UPDATE cliente_evento SET cliente_id = ? WHERE cliente_id = ?",
        )
        .bind(id, origenId),
      db.prepare("DELETE FROM cliente WHERE id = ?").bind(origenId),
      db
        .prepare(
          "UPDATE cliente SET email = COALESCE(email, ?), telefono = COALESCE(telefono, ?), notas_internas = ? WHERE id = ?",
        )
        .bind(emailNuevo, orig.telefono, notas, id),
    ];
    if (emailAlterno)
      st.push(
        db
          .prepare(
            "INSERT OR IGNORE INTO cliente_correo (cliente_id, email) VALUES (?, ?)",
          )
          .bind(id, emailAlterno),
      );
    if (telefonoAlterno)
      st.push(
        db
          .prepare(
            "INSERT OR IGNORE INTO cliente_telefono (cliente_id, telefono) VALUES (?, ?)",
          )
          .bind(id, telefonoAlterno),
      );
    st.push(
      evento(db, id, u.id, "fusion", {
        origen: {
          id: orig.id,
          nombre: orig.nombre,
          email: orig.email,
          telefono: orig.telefono,
        },
        reservas: nReservas,
      }),
    );

    try {
      await db.batch(st);
    } catch (e) {
      return c.json(
        { error: "No se pudo fusionar: " + String(e).slice(0, 120) },
        500,
      );
    }
    registrarActividad(c, u.id, "cliente.fusionar", {
      entidad: "cliente",
      entidadId: id,
      detalle: {
        conservado: dest.nombre,
        eliminado: orig.nombre,
        reservas: nReservas,
      },
    });
    return c.json({ status: "ok" });
  },
);
