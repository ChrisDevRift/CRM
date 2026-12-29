// api/src/routes/cupones.ts
import { Hono } from "hono";
import type { Bindings } from "../types";
import { requireAuth, type UsuarioSesion } from "../lib/auth";
import { requireServiceToken } from "../lib/service-auth";
import { registrarActividad } from "../lib/actividad";

export const cuponesRoutes = new Hono<{
  Bindings: Bindings;
  Variables: { usuario: UsuarioSesion };
}>();

type Regla = {
  accion: "muestra" | "acepta";
  tipo: "todas" | "ancla" | "ruta";
  ancla_a: number | null;
  ancla_b: number | null;
};

type CuponFila = {
  id: number;
  codigo: string;
  descuento_pct: number;
  activo: number;
  fecha_inicio: string | null;
  fecha_fin: string | null;
  usos_maximos: number | null;
  min_tramos: number | null;
};

const FECHA = /^\d{4}-\d{2}-\d{2}$/;

// Una regla coincide con la página (?1 = ancla origen, ?2 = ancla destino) si es global,
// si alguna de las dos anclas es la de la regla, o si el par origen→destino es el de la regla.
const COINCIDE = `(r.tipo = 'todas'
  OR (r.tipo = 'ancla' AND (r.ancla_a = ?1 OR r.ancla_a = ?2))
  OR (r.tipo = 'ruta'  AND r.ancla_a = ?1 AND r.ancla_b = ?2))`;

function idONull(v: unknown): number | null {
  if (v === null || v === undefined || String(v).trim() === "") return null;
  const n = parseInt(String(v), 10);
  return Number.isInteger(n) && n >= 0 ? n : null;
}

// Cancún es UTC-5 fijo; las fechas del cupón se comparan como AAAA-MM-DD (fin inclusivo).
function vigenciaFallida(c: {
  fecha_inicio: string | null;
  fecha_fin: string | null;
}): string | null {
  const hoy = new Date(Date.now() - 5 * 3600 * 1000).toISOString().slice(0, 10);
  if (c.fecha_inicio && hoy < c.fecha_inicio) return "aun_no_vigente";
  if (c.fecha_fin && hoy > c.fecha_fin) return "vencido";
  return null;
}

async function usosDe(db: D1Database, codigo: string): Promise<number> {
  const f = await db
    .prepare(
      `SELECT COUNT(DISTINCT COALESCE(reserva_padre, codigo)) AS n FROM reserva
       WHERE cupon_codigo = ?1 COLLATE NOCASE AND es_venta = 1 AND estado != 'cancelada'`,
    )
    .bind(codigo)
    .first<{ n: number }>();
  return f?.n ?? 0;
}

type Evaluacion =
  | { valid: true; discount: number; code: string }
  | { valid: false; discount: 0; motivo: string; minTramos?: number };

async function evaluarCupon(
  db: D1Database,
  codigo: string,
  o: number | null,
  d: number | null,
  tramos = 1,
): Promise<Evaluacion> {
  const cup = await db
    .prepare(
      `SELECT id, codigo, descuento_pct, activo, fecha_inicio, fecha_fin, usos_maximos, min_tramos
       FROM cupon WHERE codigo = ?1 COLLATE NOCASE`,
    )
    .bind(codigo)
    .first<CuponFila>();
  if (!cup) return { valid: false, discount: 0, motivo: "no_existe" };
  if (!cup.activo) return { valid: false, discount: 0, motivo: "inactivo" };

  const vig = vigenciaFallida(cup);
  if (vig) return { valid: false, discount: 0, motivo: vig };

  if (
    cup.usos_maximos !== null &&
    (await usosDe(db, cup.codigo)) >= cup.usos_maximos
  ) {
    return { valid: false, discount: 0, motivo: "agotado" };
  }
  if (cup.min_tramos !== null && tramos < cup.min_tramos) {
    return {
      valid: false,
      discount: 0,
      motivo: "requiere_tramos",
      minTramos: cup.min_tramos,
    };
  }
  const ok = await db
    .prepare(
      `SELECT 1 AS ok FROM cupon_regla r
       WHERE r.cupon_id = ?3 AND r.accion = 'acepta' AND ${COINCIDE} LIMIT 1`,
    )
    .bind(o, d, cup.id)
    .first();
  if (!ok) return { valid: false, discount: 0, motivo: "no_aplica_aqui" };

  return { valid: true, discount: cup.descuento_pct, code: cup.codigo };
}

// ── Validación de entrada ────────────────────────────────────────────────
function leerReglas(raw: unknown): Regla[] | string {
  if (!Array.isArray(raw)) return "reglas: debe ser una lista";
  if (raw.length > 200) return "reglas: máximo 200";
  const vistas = new Set<string>();
  const out: Regla[] = [];
  for (const r of raw as Record<string, unknown>[]) {
    const accion = String(r?.accion) as Regla["accion"];
    const tipo = String(r?.tipo) as Regla["tipo"];
    if (accion !== "muestra" && accion !== "acepta")
      return "regla: accion debe ser muestra o acepta";
    if (tipo !== "todas" && tipo !== "ancla" && tipo !== "ruta")
      return "regla: tipo debe ser todas, ancla o ruta";
    const a = idONull(r.ancla_a);
    const b = idONull(r.ancla_b);
    if (tipo === "ancla" && a === null) return 'regla "ancla": falta ancla_a';
    if (tipo === "ruta" && (a === null || b === null))
      return 'regla "ruta": faltan ancla_a y ancla_b';
    const regla: Regla = {
      accion,
      tipo,
      ancla_a: tipo === "todas" ? null : a,
      ancla_b: tipo === "ruta" ? b : null,
    };
    const clave = `${regla.accion}|${regla.tipo}|${regla.ancla_a}|${regla.ancla_b}`;
    if (vistas.has(clave)) continue; // duplicada: se ignora
    vistas.add(clave);
    out.push(regla);
  }
  if (!out.some((r) => r.accion === "acepta"))
    return 'reglas: hace falta al menos una regla "acepta"';
  return out;
}

function leerCampos(
  b: Record<string, unknown>,
): { error: string } | { valores: Record<string, unknown> } {
  const v: Record<string, unknown> = {};
  const vacio = (x: unknown) =>
    x === null || x === undefined || String(x).trim() === "";

  if ("descuento_pct" in b) {
    const n = Number(b.descuento_pct);
    if (!Number.isFinite(n) || n <= 0 || n > 100)
      return { error: "descuento_pct: entre 1 y 100" };
    v.descuento_pct = n;
  }
  if ("activo" in b) {
    v.activo =
      b.activo === true ||
      b.activo === 1 ||
      b.activo === "1" ||
      b.activo === "true"
        ? 1
        : 0;
  }
  for (const f of ["fecha_inicio", "fecha_fin"] as const) {
    if (!(f in b)) continue;
    if (vacio(b[f])) v[f] = null;
    else if (!FECHA.test(String(b[f]).trim()))
      return { error: `${f}: formato AAAA-MM-DD` };
    else v[f] = String(b[f]).trim();
  }
  if ("usos_maximos" in b) {
    if (vacio(b.usos_maximos)) v.usos_maximos = null;
    else {
      const n = parseInt(String(b.usos_maximos), 10);
      if (!Number.isInteger(n) || n < 1)
        return { error: "usos_maximos: entero mayor o igual a 1" };
      v.usos_maximos = n;
    }
  }
  if ("min_tramos" in b) {
    if (vacio(b.min_tramos)) v.min_tramos = null;
    else {
      const n = parseInt(String(b.min_tramos), 10);
      if (!Number.isInteger(n) || n < 2 || n > 10)
        return { error: "min_tramos: entero entre 2 y 10" };
      v.min_tramos = n;
    }
  }
  if ("notas" in b) {
    const s = vacio(b.notas) ? "" : String(b.notas).trim();
    if (s.length > 500) return { error: "notas: máximo 500 caracteres" };
    v.notas = s || null;
  }
  if (
    v.fecha_inicio &&
    v.fecha_fin &&
    String(v.fecha_inicio) > String(v.fecha_fin)
  ) {
    return { error: "fecha_inicio no puede ser posterior a fecha_fin" };
  }
  return { valores: v };
}

function sentenciasReglas(db: D1Database, codigo: string, reglas: Regla[]) {
  return reglas.map((r) =>
    db
      .prepare(
        `INSERT INTO cupon_regla (cupon_id, accion, tipo, ancla_a, ancla_b)
         VALUES ((SELECT id FROM cupon WHERE codigo = ?1), ?2, ?3, ?4, ?5)`,
      )
      .bind(codigo, r.accion, r.tipo, r.ancla_a, r.ancla_b),
  );
}

// ════════════════════════════════════════════════════════════════════════
//  SERVICIO (token) — las consume el worker de pagos
// ════════════════════════════════════════════════════════════════════════

// POST /cupones/validar  { codigo, anclaOrigen?, anclaDestino? }
cuponesRoutes.post("/validar", requireServiceToken(), async (c) => {
  const body = await c.req.json<Record<string, unknown>>().catch(() => null);
  const codigo = String(body?.codigo ?? "")
    .trim()
    .toUpperCase();
  if (!codigo) return c.json({ error: "Falta codigo" }, 400);
  const tramos = Math.min(
    Math.max(parseInt(String(body?.tramos ?? 1)) || 1, 1),
    10,
  );
  const res = await evaluarCupon(
    c.env.DB,
    codigo,
    idONull(body?.anclaOrigen),
    idONull(body?.anclaDestino),
    tramos,
  );
  return c.json(res);
});

// GET /cupones/popup?o=<anclaOrigen>&d=<anclaDestino>
// Devuelve el cupón a mostrar en esa página: gana la regla más específica (ruta > ancla > todas).
cuponesRoutes.get("/popup", requireServiceToken(), async (c) => {
  const o = idONull(c.req.query("o"));
  const d = idONull(c.req.query("d"));
  const { results } = await c.env.DB.prepare(
    `SELECT c.codigo,
            MIN(CASE r.tipo WHEN 'ruta' THEN 0 WHEN 'ancla' THEN 1 ELSE 2 END) AS especificidad
     FROM cupon c JOIN cupon_regla r ON r.cupon_id = c.id
     WHERE c.activo = 1 AND r.accion = 'muestra' AND ${COINCIDE}
     GROUP BY c.id
     ORDER BY especificidad ASC, c.descuento_pct DESC, c.id ASC`,
  )
    .bind(o, d)
    .all<{ codigo: string }>();

  // Un cupón solo se muestra si además se puede canjear aquí (vigente, con usos, regla "acepta").
  for (const cup of results) {
    const ev = await evaluarCupon(c.env.DB, cup.codigo, o, d);
    if (ev.valid) return c.json({ code: ev.code, discount: ev.discount });
  }
  return c.json({ code: null, discount: 0 });
});

// ════════════════════════════════════════════════════════════════════════
//  PANEL (sesión)
// ════════════════════════════════════════════════════════════════════════

// GET /cupones/anclas — para el selector de reglas
cuponesRoutes.get("/anclas", requireAuth("cupones.ver"), async (c) => {
  const { results } = await c.env.DB.prepare(
    "SELECT id, codigo, nombre, tipo FROM ancla ORDER BY tipo, nombre",
  ).all();
  return c.json({ anclas: results });
});

// GET /cupones
cuponesRoutes.get("/", requireAuth("cupones.ver"), async (c) => {
  const { results } = await c.env.DB.prepare(
    `SELECT c.id, c.codigo, c.descuento_pct, c.activo, c.fecha_inicio, c.fecha_fin,
            c.usos_maximos, c.notas,c.min_tramos,
            (SELECT COUNT(DISTINCT COALESCE(r.reserva_padre, r.codigo)) FROM reserva r WHERE r.cupon_codigo = c.codigo COLLATE NOCASE
                AND r.es_venta = 1 AND r.estado != 'cancelada') AS usos,
            (SELECT COUNT(*) FROM cupon_regla g WHERE g.cupon_id = c.id AND g.accion = 'muestra') AS reglas_muestra,
            (SELECT COUNT(*) FROM cupon_regla g WHERE g.cupon_id = c.id AND g.accion = 'acepta')  AS reglas_acepta
     FROM cupon c
     ORDER BY c.activo DESC, c.codigo`,
  ).all();
  return c.json({ cupones: results });
});

// GET /cupones/:id
cuponesRoutes.get("/:id", requireAuth("cupones.ver"), async (c) => {
  const id = parseInt(c.req.param("id"));
  if (!Number.isFinite(id)) return c.json({ error: "id inválido" }, 400);

  const cupon = await c.env.DB.prepare("SELECT * FROM cupon WHERE id = ?")
    .bind(id)
    .first<CuponFila>();
  if (!cupon) return c.json({ error: "No encontrado" }, 404);

  const { results: reglas } = await c.env.DB.prepare(
    `SELECT g.id, g.accion, g.tipo, g.ancla_a, g.ancla_b,
            aa.nombre AS nombre_a, ab.nombre AS nombre_b
     FROM cupon_regla g
     LEFT JOIN ancla aa ON aa.id = g.ancla_a
     LEFT JOIN ancla ab ON ab.id = g.ancla_b
     WHERE g.cupon_id = ?
     ORDER BY g.accion, g.tipo, g.id`,
  )
    .bind(id)
    .all();

  return c.json({ cupon, usos: await usosDe(c.env.DB, cupon.codigo), reglas });
});

// POST /cupones
cuponesRoutes.post("/", requireAuth("cupones.editar"), async (c) => {
  const body = await c.req.json<Record<string, unknown>>().catch(() => null);
  if (!body || typeof body !== "object")
    return c.json({ error: "JSON inválido" }, 400);

  const codigo = String(body.codigo ?? "")
    .trim()
    .toUpperCase();
  if (!/^[A-Z0-9-]{3,30}$/.test(codigo))
    return c.json({ error: "codigo: 3 a 30 letras, números o guiones" }, 400);

  const campos = leerCampos(body);
  if ("error" in campos) return c.json({ error: campos.error }, 400);
  const v = campos.valores;
  if (v.descuento_pct === undefined)
    return c.json({ error: "Falta descuento_pct" }, 400);

  const reglas = leerReglas(body.reglas);
  if (typeof reglas === "string") return c.json({ error: reglas }, 400);

  const db = c.env.DB;
  try {
    await db.batch([
      db
        .prepare(
          `INSERT INTO cupon (codigo, descuento_pct, activo, fecha_inicio, fecha_fin, usos_maximos, notas,min_tramos)
           VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)`,
        )
        .bind(
          codigo,
          v.descuento_pct,
          v.activo ?? 1,
          v.fecha_inicio ?? null,
          v.fecha_fin ?? null,
          v.usos_maximos ?? null,
          v.notas ?? null,
          v.min_tramos ?? null
        ),
      ...sentenciasReglas(db, codigo, reglas),
    ]);
  } catch (e) {
    if (String(e).includes("UNIQUE"))
      return c.json({ error: "Ya existe un cupón con ese código" }, 409);
    if (String(e).includes("FOREIGN KEY"))
      return c.json({ error: "Alguna ancla de las reglas no existe" }, 400);
    throw e;
  }

  const fila = await db
    .prepare("SELECT id FROM cupon WHERE codigo = ?")
    .bind(codigo)
    .first<{ id: number }>();
  registrarActividad(c, c.get("usuario").id, "cupon.crear", {
    entidad: "cupon",
    entidadId: fila?.id,
    detalle: { codigo, descuento_pct: v.descuento_pct },
  });
  return c.json({ status: "ok", id: fila?.id }, 201);
});

// PATCH /cupones/:id — campos sueltos; si viene "reglas", reemplaza TODAS las reglas del cupón
cuponesRoutes.patch("/:id", requireAuth("cupones.editar"), async (c) => {
  const id = parseInt(c.req.param("id"));
  if (!Number.isFinite(id)) return c.json({ error: "id inválido" }, 400);

  const body = await c.req.json<Record<string, unknown>>().catch(() => null);
  if (!body || typeof body !== "object")
    return c.json({ error: "JSON inválido" }, 400);

  const db = c.env.DB;
  const cup = await db
    .prepare("SELECT id, codigo FROM cupon WHERE id = ?")
    .bind(id)
    .first<{ id: number; codigo: string }>();
  if (!cup) return c.json({ error: "No encontrado" }, 404);

  // El código no se edita: las reservas ya guardaron ese texto.
  if (
    "codigo" in body &&
    String(body.codigo).trim().toUpperCase() !== cup.codigo
  ) {
    return c.json(
      { error: "El código no se puede cambiar; crea un cupón nuevo" },
      400,
    );
  }
  const { codigo: _ignorado, reglas: reglasRaw, ...resto } = body;

  const campos = leerCampos(resto);
  if ("error" in campos) return c.json({ error: campos.error }, 400);

  let reglas: Regla[] | null = null;
  if (reglasRaw !== undefined) {
    const r = leerReglas(reglasRaw);
    if (typeof r === "string") return c.json({ error: r }, 400);
    reglas = r;
  }

  const claves = Object.keys(campos.valores);
  const stmts: D1PreparedStatement[] = [];
  if (claves.length) {
    stmts.push(
      db
        .prepare(
          `UPDATE cupon SET ${claves.map((k) => `${k} = ?`).join(", ")} WHERE id = ?`,
        )
        .bind(...Object.values(campos.valores), id),
    );
  }
  if (reglas) {
    stmts.push(
      db.prepare("DELETE FROM cupon_regla WHERE cupon_id = ?").bind(id),
    );
    stmts.push(...sentenciasReglas(db, cup.codigo, reglas));
  }
  if (!stmts.length) return c.json({ status: "ok", cambios: 0 });

  try {
    await db.batch(stmts);
  } catch (e) {
    if (String(e).includes("FOREIGN KEY"))
      return c.json({ error: "Alguna ancla de las reglas no existe" }, 400);
    throw e;
  }
  registrarActividad(c, c.get("usuario").id, "cupon.editar", {
    entidad: "cupon",
    entidadId: id,
    detalle: {
      codigo: cup.codigo,
      campos: Object.keys(campos.valores),
      reglas: reglas !== null,
    },
  });
  return c.json({ status: "ok", cambios: stmts.length });
});
