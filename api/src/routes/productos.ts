// api/src/routes/productos.ts
import { Hono } from "hono";
import type { Bindings } from "../types";
import { requireAuth, tienePermiso, type UsuarioSesion } from "../lib/auth";
import { requireServiceToken } from "../lib/service-auth";
import { registrarActividad } from "../lib/actividad";
import { monedaValida, precioEnMoneda, type ProductoFila } from "../lib/items";

type Env = { Bindings: Bindings; Variables: { usuario: UsuarioSesion } };
export const productosRoutes = new Hono<Env>();

// ── Validadores ───────────────────────────────────────────────────────────
type R = { ok: true; v: string | number | null } | { ok: false; error: string };
const ok = (v: string | number | null): R => ({ ok: true, v });
const err = (error: string): R => ({ ok: false, error });
const vacio = (v: unknown) =>
  v === null || v === undefined || String(v).trim() === "";

const txt =
  (max: number, requerido = false) =>
  (v: unknown): R => {
    if (vacio(v)) return requerido ? err("es obligatorio") : ok(null);
    const s = String(v).trim();
    return s.length > max ? err(`máximo ${max} caracteres`) : ok(s);
  };
const num =
  (min: number, max: number, nulo = false) =>
  (v: unknown): R => {
    if (vacio(v)) return nulo ? ok(null) : err("es obligatorio");
    const n = Number(v);
    return Number.isFinite(n) && n >= min && n <= max
      ? ok(Math.round(n * 100) / 100)
      : err(`número entre ${min} y ${max}`);
  };
const ent =
  (min: number, max: number, nulo = false) =>
  (v: unknown): R => {
    if (vacio(v)) return nulo ? ok(null) : err("es obligatorio");
    const n = Number(v);
    return Number.isInteger(n) && n >= min && n <= max
      ? ok(n)
      : err(`entero entre ${min} y ${max}`);
  };
const bool = (v: unknown): R =>
  ok(v === true || v === 1 || v === "1" || v === "true" ? 1 : 0);

// Lista blanca: los nombres de columna que llegan al INSERT/UPDATE salen SOLO de aquí.
const CAMPOS: Record<string, (v: unknown) => R> = {
  categoria_id: ent(1, 1_000_000, true),
  nombre_es: txt(100, true),
  nombre_en: txt(100, true),
  descripcion_es: txt(500),
  descripcion_en: txt(500),
  precio_usd: num(0, 100_000),
  precio_mxn: num(0, 10_000_000, true),
  precio_cad: num(0, 1_000_000, true),
  costo_usd: num(0, 100_000, true),
  unidad: txt(20, true),
  restringido_edad: bool,
  cantidad_max: ent(1, 1000),
  controla_stock: bool,
  stock_actual: ent(0, 1_000_000),
  activo: bool,
  orden: ent(-1000, 100_000),
  imagen_key: txt(200),
};
const CAMPOS_CAT: Record<string, (v: unknown) => R> = {
  nombre_es: txt(60, true),
  nombre_en: txt(60, true),
  orden: ent(-1000, 100_000),
  activo: bool,
};
const CODIGO_RE = /^[A-Z0-9-]{2,30}$/;

function leer(
  campos: Record<string, (v: unknown) => R>,
  body: Record<string, unknown>,
): { d: Record<string, string | number | null> } | { error: string } {
  const d: Record<string, string | number | null> = {};
  for (const [campo, valor] of Object.entries(body)) {
    const f = campos[campo];
    if (!f) return { error: `Campo no editable: ${campo}` };
    const r = f(valor);
    if (!r.ok) return { error: `${campo}: ${r.error}` };
    d[campo] = r.v;
  }
  return { d };
}

type Fila = ProductoFila & Record<string, unknown>;

function presentar(p: Fila, editor: boolean) {
  const { costo_usd, ...resto } = p;
  return {
    ...resto,
    ...(editor ? { costo_usd } : {}), // el costo interno solo lo ve quien edita productos
    precios: {
      USD: precioEnMoneda(p, "USD"),
      MXN: precioEnMoneda(p, "MXN"),
      CAD: precioEnMoneda(p, "CAD"),
    },
  };
}

// ════════════════════════════════════════════════════════════════════════
//  PARA EL SITIO Y EL WORKER (token de servicio)
// ════════════════════════════════════════════════════════════════════════

// GET /productos/catalogo?moneda=MXN — productos activos y con existencias, por categoría.
productosRoutes.get("/catalogo", requireServiceToken(), async (c) => {
  const moneda = monedaValida(c.req.query("moneda"));
  const { results } = await c.env.DB.prepare(
    `SELECT p.*, k.id AS cat_id, k.nombre_es AS cat_es, k.nombre_en AS cat_en
     FROM producto p LEFT JOIN producto_categoria k ON k.id = p.categoria_id
     WHERE p.activo = 1 AND (k.id IS NULL OR k.activo = 1)
       AND (p.controla_stock = 0 OR p.stock_actual > 0)
     ORDER BY COALESCE(k.orden, 9999), k.id, p.orden, p.nombre_es`,
  ).all<
    Fila & {
      cat_id: number | null;
      cat_es: string | null;
      cat_en: string | null;
    }
  >();

  const grupos: {
    id: number | null;
    nombre_es: string;
    nombre_en: string;
    productos: unknown[];
  }[] = [];
  for (const p of results) {
    let g = grupos.find((x) => x.id === p.cat_id);
    if (!g) {
      g = {
        id: p.cat_id,
        nombre_es: p.cat_es ?? "Otros",
        nombre_en: p.cat_en ?? "Other",
        productos: [],
      };
      grupos.push(g);
    }
    g.productos.push({
      codigo: p.codigo,
      nombre_es: p.nombre_es,
      nombre_en: p.nombre_en,
      descripcion_es: p.descripcion_es,
      descripcion_en: p.descripcion_en,
      unidad: p.unidad,
      precio: precioEnMoneda(p, moneda),
      restringido_edad: p.restringido_edad === 1,
      cantidad_max: p.cantidad_max,
      imagen_key: p.imagen_key,
    });
  }
  return c.json({ moneda, categorias: grupos });
});

// POST /productos/cotizar  { moneda, items: [{ codigo, cantidad }], mayorEdad? }
// Valida y calcula el subtotal. El worker lo usa para meter los consumibles en el precio firmado.
productosRoutes.post("/cotizar", requireServiceToken(), async (c) => {
  const body = await c.req
    .json<{ moneda?: string; items?: unknown; mayorEdad?: boolean }>()
    .catch(() => null);
  if (!body || !Array.isArray(body.items) || !body.items.length)
    return c.json({ error: "Falta items" }, 400);
  if (body.items.length > 30)
    return c.json({ error: "Demasiadas líneas" }, 400);
  const moneda = monedaValida(body.moneda);

  const juntos = new Map<string, number>();
  for (const it of body.items as Record<string, unknown>[]) {
    const codigo = String(it?.codigo ?? "")
      .trim()
      .toUpperCase();
    const cantidad = Number(it?.cantidad);
    if (
      !CODIGO_RE.test(codigo) ||
      !Number.isInteger(cantidad) ||
      cantidad < 1
    ) {
      return c.json(
        { error: "Producto o cantidad inválidos", motivo: "invalido", codigo },
        400,
      );
    }
    juntos.set(codigo, (juntos.get(codigo) ?? 0) + cantidad);
  }

  const lineas: unknown[] = [];
  let subtotal = 0;
  for (const [codigo, cantidad] of juntos) {
    const p = await c.env.DB.prepare("SELECT * FROM producto WHERE codigo = ?")
      .bind(codigo)
      .first<ProductoFila>();
    if (!p || !p.activo)
      return c.json(
        { error: "Producto no disponible", motivo: "no_disponible", codigo },
        400,
      );
    if (cantidad > p.cantidad_max) {
      return c.json(
        {
          error: `Máximo ${p.cantidad_max} por reserva`,
          motivo: "cantidad_maxima",
          codigo,
        },
        400,
      );
    }
    if (p.restringido_edad && body.mayorEdad !== true) {
      return c.json(
        {
          error: "Debes confirmar que eres mayor de edad",
          motivo: "edad_requerida",
          codigo,
        },
        400,
      );
    }
    if (p.controla_stock && p.stock_actual < cantidad) {
      return c.json(
        { error: "Sin existencias suficientes", motivo: "sin_stock", codigo },
        400,
      );
    }
    const unitario = precioEnMoneda(p, moneda);
    const sub = Math.round(unitario * cantidad * 100) / 100;
    subtotal += sub;
    lineas.push({
      codigo,
      nombre_es: p.nombre_es,
      nombre_en: p.nombre_en,
      cantidad,
      precio_unitario: unitario,
      subtotal: sub,
    });
  }
  return c.json({
    moneda,
    items: lineas,
    subtotal: Math.round(subtotal * 100) / 100,
  });
});

// ════════════════════════════════════════════════════════════════════════
//  PANEL (sesión)
// ════════════════════════════════════════════════════════════════════════

// GET /productos/abastecimiento?desde=&hasta= — qué cargar: consumibles por servicio y totales.
// Por defecto, hoy y mañana (hora de Cancún, UTC-5).
productosRoutes.get(
  "/abastecimiento",
  requireAuth("productos.ver"),
  async (c) => {
    const FECHA = /^\d{4}-\d{2}-\d{2}$/;
    const hoy = new Date(Date.now() - 5 * 3600 * 1000);
    const manana = new Date(hoy.getTime() + 24 * 3600 * 1000);
    const q = c.req.query();
    const desde = FECHA.test(q.desde ?? "")
      ? q.desde
      : hoy.toISOString().slice(0, 10);
    const hasta = FECHA.test(q.hasta ?? "")
      ? q.hasta
      : manana.toISOString().slice(0, 10);

    const { results } = await c.env.DB.prepare(
      `SELECT r.id AS reserva_id, r.codigo, r.fecha_servicio, r.hora_servicio, r.origen, r.destino,
            c.nombre AS cliente, i.codigo_producto, i.nombre, i.cantidad, i.origen AS item_origen
     FROM reserva_item i
     JOIN reserva r ON r.id = i.reserva_id
     JOIN cliente c ON c.id = r.cliente_id
     WHERE r.fecha_servicio >= ? AND r.fecha_servicio <= ? AND r.estado IN ('nueva', 'confirmada', 'completada')
     ORDER BY r.fecha_servicio, r.hora_servicio, r.id, i.nombre`,
    )
      .bind(desde, hasta)
      .all<{
        reserva_id: number;
        codigo: string;
        fecha_servicio: string;
        hora_servicio: string;
        origen: string;
        destino: string;
        cliente: string;
        codigo_producto: string;
        nombre: string;
        cantidad: number;
        item_origen: string;
      }>();

    const servicios = new Map<
      number,
      Record<string, unknown> & { items: unknown[] }
    >();
    const totales = new Map<
      string,
      { codigo: string; nombre: string; cantidad: number }
    >();
    for (const r of results) {
      let s = servicios.get(r.reserva_id);
      if (!s) {
        s = {
          reserva_id: r.reserva_id,
          codigo: r.codigo,
          fecha_servicio: r.fecha_servicio,
          hora_servicio: r.hora_servicio,
          origen: r.origen,
          destino: r.destino,
          cliente: r.cliente,
          items: [],
        };
        servicios.set(r.reserva_id, s);
      }
      s.items.push({
        codigo: r.codigo_producto,
        nombre: r.nombre,
        cantidad: r.cantidad,
        origen: r.item_origen,
      });
      const t = totales.get(r.codigo_producto) ?? {
        codigo: r.codigo_producto,
        nombre: r.nombre,
        cantidad: 0,
      };
      t.cantidad += r.cantidad;
      totales.set(r.codigo_producto, t);
    }
    return c.json({
      desde,
      hasta,
      totales: [...totales.values()],
      servicios: [...servicios.values()],
    });
  },
);

// ── Categorías ────────────────────────────────────────────────────────────
productosRoutes.get("/categorias", requireAuth("productos.ver"), async (c) => {
  const { results } = await c.env.DB.prepare(
    `SELECT k.id, k.nombre_es, k.nombre_en, k.orden, k.activo,
            (SELECT COUNT(*) FROM producto p WHERE p.categoria_id = k.id) AS productos
     FROM producto_categoria k ORDER BY k.orden, k.nombre_es`,
  ).all();
  return c.json({ categorias: results });
});

productosRoutes.post(
  "/categorias",
  requireAuth("productos.editar"),
  async (c) => {
    const body = await c.req.json<Record<string, unknown>>().catch(() => null);
    if (!body || typeof body !== "object")
      return c.json({ error: "JSON inválido" }, 400);
    const r = leer(CAMPOS_CAT, body);
    if ("error" in r) return c.json({ error: r.error }, 400);
    if (!r.d.nombre_es || !r.d.nombre_en)
      return c.json({ error: "nombre_es y nombre_en son obligatorios" }, 400);

    const fila = await c.env.DB.prepare(
      "INSERT INTO producto_categoria (nombre_es, nombre_en, orden, activo) VALUES (?, ?, ?, ?) RETURNING id",
    )
      .bind(r.d.nombre_es, r.d.nombre_en, r.d.orden ?? 0, r.d.activo ?? 1)
      .first<{ id: number }>();
    registrarActividad(c, c.get("usuario").id, "categoria.crear", {
      entidad: "producto_categoria",
      entidadId: fila?.id,
      detalle: { nombre_es: r.d.nombre_es },
    });
    return c.json({ status: "ok", id: fila?.id }, 201);
  },
);

productosRoutes.patch(
  "/categorias/:id",
  requireAuth("productos.editar"),
  async (c) => {
    const id = parseInt(c.req.param("id"));
    if (!Number.isFinite(id)) return c.json({ error: "id inválido" }, 400);
    const body = await c.req.json<Record<string, unknown>>().catch(() => null);
    if (!body || typeof body !== "object")
      return c.json({ error: "JSON inválido" }, 400);
    const r = leer(CAMPOS_CAT, body);
    if ("error" in r) return c.json({ error: r.error }, 400);

    const claves = Object.keys(r.d);
    if (!claves.length) return c.json({ status: "ok", cambios: 0 });
    const res = await c.env.DB.prepare(
      `UPDATE producto_categoria SET ${claves.map((k) => `${k} = ?`).join(", ")} WHERE id = ?`,
    )
      .bind(...Object.values(r.d), id)
      .run();
    if (res.meta.changes === 0) return c.json({ error: "No encontrada" }, 404);
    registrarActividad(c, c.get("usuario").id, "categoria.editar", {
      entidad: "producto_categoria",
      entidadId: id,
      detalle: { campos: claves },
    });
    return c.json({ status: "ok", cambios: claves.length });
  },
);

// ── Productos ─────────────────────────────────────────────────────────────
productosRoutes.get("/", requireAuth("productos.ver"), async (c) => {
  const q = (c.req.query("q") ?? "").trim();
  const categoria = parseInt(c.req.query("categoria_id") ?? "");
  const activo = c.req.query("activo");

  const cond: string[] = [];
  const params: unknown[] = [];
  if (q) {
    cond.push("(p.codigo LIKE ? OR p.nombre_es LIKE ? OR p.nombre_en LIKE ?)");
    const like = `%${q}%`;
    params.push(like, like, like);
  }
  if (Number.isFinite(categoria)) {
    cond.push("p.categoria_id = ?");
    params.push(categoria);
  }
  if (activo === "1" || activo === "0") {
    cond.push("p.activo = ?");
    params.push(Number(activo));
  }
  const where = cond.length ? `WHERE ${cond.join(" AND ")}` : "";

  const { results } = await c.env.DB.prepare(
    `SELECT p.*, k.nombre_es AS categoria_nombre
     FROM producto p LEFT JOIN producto_categoria k ON k.id = p.categoria_id
     ${where}
     ORDER BY COALESCE(k.orden, 9999), k.nombre_es, p.orden, p.nombre_es
     LIMIT 500`,
  )
    .bind(...params)
    .all<Fila>();
  const editor = tienePermiso(c.get("usuario"), "productos.editar");
  return c.json({ productos: results.map((p) => presentar(p, editor)) });
});

productosRoutes.get("/:id", requireAuth("productos.ver"), async (c) => {
  const id = parseInt(c.req.param("id"));
  if (!Number.isFinite(id)) return c.json({ error: "id inválido" }, 400);
  const p = await c.env.DB.prepare("SELECT * FROM producto WHERE id = ?")
    .bind(id)
    .first<Fila>();
  if (!p) return c.json({ error: "No encontrado" }, 404);
  return c.json({
    producto: presentar(p, tienePermiso(c.get("usuario"), "productos.editar")),
  });
});

productosRoutes.post("/", requireAuth("productos.editar"), async (c) => {
  const body = await c.req.json<Record<string, unknown>>().catch(() => null);
  if (!body || typeof body !== "object")
    return c.json({ error: "JSON inválido" }, 400);

  const { codigo: codigoRaw, ...resto } = body;
  const codigo = String(codigoRaw ?? "")
    .trim()
    .toUpperCase();
  if (!CODIGO_RE.test(codigo))
    return c.json(
      { error: "codigo: de 2 a 30 letras, números o guiones" },
      400,
    );

  const r = leer(CAMPOS, resto);
  if ("error" in r) return c.json({ error: r.error }, 400);
  const d = r.d;
  for (const req of ["nombre_es", "nombre_en", "precio_usd"]) {
    if (d[req] === undefined || d[req] === null)
      return c.json({ error: `${req}: es obligatorio` }, 400);
  }
  if (d.categoria_id != null) {
    const k = await c.env.DB.prepare(
      "SELECT 1 AS x FROM producto_categoria WHERE id = ?",
    )
      .bind(d.categoria_id)
      .first();
    if (!k) return c.json({ error: "categoria_id: no existe" }, 400);
  }

  const cols = ["codigo", ...Object.keys(d)];
  const vals = [codigo, ...Object.values(d)];
  try {
    const fila = await c.env.DB.prepare(
      `INSERT INTO producto (${cols.join(", ")}) VALUES (${cols.map(() => "?").join(", ")}) RETURNING id`,
    )
      .bind(...vals)
      .first<{ id: number }>();
    registrarActividad(c, c.get("usuario").id, "producto.crear", {
      entidad: "producto",
      entidadId: fila?.id,
      detalle: { codigo, precio_usd: d.precio_usd },
    });
    return c.json({ status: "ok", id: fila?.id }, 201);
  } catch (e) {
    if (String(e).includes("UNIQUE"))
      return c.json({ error: "Ya existe un producto con ese código" }, 409);
    throw e;
  }
});

productosRoutes.patch("/:id", requireAuth("productos.editar"), async (c) => {
  const id = parseInt(c.req.param("id"));
  if (!Number.isFinite(id)) return c.json({ error: "id inválido" }, 400);
  const body = await c.req.json<Record<string, unknown>>().catch(() => null);
  if (!body || typeof body !== "object")
    return c.json({ error: "JSON inválido" }, 400);

  // El código no se edita: ya viaja en reservas y en el sitio.
  const r = leer(CAMPOS, body);
  if ("error" in r) return c.json({ error: r.error }, 400);

  const actual = await c.env.DB.prepare("SELECT * FROM producto WHERE id = ?")
    .bind(id)
    .first<Record<string, unknown>>();
  if (!actual) return c.json({ error: "No encontrado" }, 404);
  if (r.d.categoria_id != null) {
    const k = await c.env.DB.prepare(
      "SELECT 1 AS x FROM producto_categoria WHERE id = ?",
    )
      .bind(r.d.categoria_id)
      .first();
    if (!k) return c.json({ error: "categoria_id: no existe" }, 400);
  }

  const sets: string[] = [];
  const params: unknown[] = [];
  const cambios: Record<string, { antes: unknown; despues: unknown }> = {};
  for (const [k, v] of Object.entries(r.d)) {
    if (v === (actual[k] ?? null)) continue;
    sets.push(`${k} = ?`);
    params.push(v);
    cambios[k] = { antes: actual[k] ?? null, despues: v };
  }
  if (!sets.length) return c.json({ status: "ok", cambios: 0 });
  sets.push("updated_at = datetime('now')");

  await c.env.DB.prepare(`UPDATE producto SET ${sets.join(", ")} WHERE id = ?`)
    .bind(...params, id)
    .run();
  registrarActividad(c, c.get("usuario").id, "producto.editar", {
    entidad: "producto",
    entidadId: id,
    detalle: { codigo: actual.codigo, cambios },
  });
  return c.json({ status: "ok", cambios: Object.keys(cambios).length });
});
