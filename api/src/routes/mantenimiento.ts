// api/src/routes/mantenimiento.ts
// Herramientas del superadministrador: ver el modo de operación, limpiar los datos de prueba y pasar a producción.
import { Hono, type Context } from "hono";
import type { Bindings } from "../types";
import { requireSuperadmin, type UsuarioSesion } from "../lib/auth";
import { errorPasswordActual } from "../lib/password";
import { registrarActividad } from "../lib/actividad";
import {
  TABLAS_OPERATIVAS,
  type TablaOperativa,
} from "../lib/tablas-operativas";

type Env = { Bindings: Bindings; Variables: { usuario: UsuarioSesion } };
export const mantenimientoRoutes = new Hono<Env>();

type Modo = "pruebas" | "produccion";
type Conteos = Record<TablaOperativa, number>;

const FRASE_LIMPIAR = "BORRAR DATOS DE PRUEBA";
const FRASE_PRODUCCION = "PASAR A PRODUCCION";
const ERROR_PRODUCCION =
  "El sistema está en modo producción: la limpieza de datos está bloqueada";

// Se lee siempre de la base (no de la caché de configuración). Sin un valor claro se asume producción.
const SQL_MODO =
  "(SELECT CASE WHEN valor = 'pruebas' THEN 'pruebas' ELSE 'produccion' END FROM configuracion WHERE clave = 'sistema.modo')";
const SI_PRUEBAS = `WHERE ${SQL_MODO} = 'pruebas'`;

const SQL_ESTADO = `SELECT COALESCE(${SQL_MODO}, 'produccion') AS modo, ${TABLAS_OPERATIVAS.map(
  (t) => `(SELECT COUNT(*) FROM ${t}) AS ${t}`,
).join(", ")}`;

type FilaEstado = { modo: Modo } & Conteos;

function separar({ modo, ...conteos }: FilaEstado) {
  const total = Object.values(conteos).reduce((a, n) => a + n, 0);
  return { modo, conteos: conteos as Conteos, total };
}

async function leerEstado(db: D1Database) {
  return separar((await db.prepare(SQL_ESTADO).first<FilaEstado>())!);
}

/** Conteos como JSON dentro de SQL. Va por partes porque D1 admite 32 argumentos por función. */
function sqlConteosJson(): string {
  const partes: string[] = [];
  for (let i = 0; i < TABLAS_OPERATIVAS.length; i += 10) {
    const pares = TABLAS_OPERATIVAS.slice(i, i + 10).map(
      (t) => `'${t}', (SELECT COUNT(*) FROM ${t})`,
    );
    partes.push(`json_object(${pares.join(", ")})`);
  }
  return partes.reduce((a, b) => `json_patch(${a}, ${b})`);
}

/** Revisa la frase exacta y la contraseña de quien lo pide. null = puede seguir. */
async function errorConfirmacion(
  c: Context<Env>,
  frase: string,
): Promise<Response | null> {
  const b = await c.req
    .json<{ password_actual?: unknown; frase?: unknown }>()
    .catch(() => null);
  if (b?.frase !== frase)
    return c.json({ error: `Escribe la frase exacta: ${frase}` }, 400);
  if (typeof b.password_actual !== "string" || !b.password_actual)
    return c.json({ error: "Escribe tu contraseña actual" }, 400);
  const err = await errorPasswordActual(
    c.env.DB,
    c.get("usuario").id,
    b.password_actual,
  );
  if (!err) return null;
  if (err.espera) c.header("Retry-After", String(err.espera));
  return c.json({ error: err.error }, err.status === 429 ? 429 : 403);
}

// ── GET /mantenimiento/estado ─────────────────────────────────────────────
mantenimientoRoutes.get("/estado", requireSuperadmin(), async (c) =>
  c.json(await leerEstado(c.env.DB)),
);

// ── GET /mantenimiento/previa: qué borraría la limpieza, en orden ─────────
mantenimientoRoutes.get("/previa", requireSuperadmin(), async (c) => {
  const { modo, conteos, total } = await leerEstado(c.env.DB);
  return c.json({
    permitido: modo === "pruebas",
    tablas: TABLAS_OPERATIVAS.map((tabla) => ({
      tabla,
      filas: conteos[tabla],
    })),
    total,
  });
});

// ── POST /mantenimiento/limpiar  { password_actual, frase } ───────────────
mantenimientoRoutes.post("/limpiar", requireSuperadmin(), async (c) => {
  const db = c.env.DB;
  if ((await leerEstado(db)).modo !== "pruebas")
    return c.json({ error: ERROR_PRODUCCION }, 403);
  const rechazo = await errorConfirmacion(c, FRASE_LIMPIAR);
  if (rechazo) return rechazo;

  // Todo o nada. Cada sentencia vuelve a exigir el modo pruebas, por si alguien pasó a producción mientras tanto.
  // El registro va dentro: no puede haber una limpieza sin él, y sus conteos son los de ese instante.
  const [antes] = await db.batch<FilaEstado>([
    db.prepare(SQL_ESTADO),
    db
      .prepare(
        `INSERT INTO actividad (usuario_id, accion, entidad, detalle, ip)
         SELECT ?, 'mantenimiento.limpiar', 'sistema', json_object('filas_borradas', ${sqlConteosJson()}), ? ${SI_PRUEBAS}`,
      )
      .bind(c.get("usuario").id, c.req.header("cf-connecting-ip") ?? null),
    ...TABLAS_OPERATIVAS.map((t) =>
      db.prepare(`DELETE FROM ${t} ${SI_PRUEBAS}`),
    ),
  ]);
  const { modo, conteos, total } = separar(antes.results[0]);
  if (modo !== "pruebas") return c.json({ error: ERROR_PRODUCCION }, 403);

  const { results: rotas } = await db
    .prepare("PRAGMA foreign_key_check")
    .all<{ table: string }>();
  if (rotas.length) {
    registrarActividad(
      c,
      c.get("usuario").id,
      "mantenimiento.referencias_rotas",
      {
        entidad: "sistema",
        detalle: {
          filas: rotas.length,
          tablas: [...new Set(rotas.map((r) => r.table))],
        },
      },
    );
  }
  return c.json({
    status: "ok",
    borradas: conteos,
    total,
    referencias_rotas: rotas.length,
  });
});

// ── POST /mantenimiento/produccion  { password_actual, frase } ────────────
// Desde el panel no hay vuelta atrás; ver «Modo de operación» en scripts/LEEME-reset.md.
mantenimientoRoutes.post("/produccion", requireSuperadmin(), async (c) => {
  const db = c.env.DB;
  const yaEsta = () =>
    c.json({ error: "El sistema ya está en modo producción" }, 409);
  if ((await leerEstado(db)).modo !== "pruebas") return yaEsta();
  const rechazo = await errorConfirmacion(c, FRASE_PRODUCCION);
  if (rechazo) return rechazo;

  const uid = c.get("usuario").id;
  const [registro] = await db.batch([
    db
      .prepare(
        `INSERT INTO actividad (usuario_id, accion, entidad, detalle, ip)
         SELECT ?, 'mantenimiento.produccion', 'sistema', json_object('modo', json_object('antes', 'pruebas', 'despues', 'produccion')), ? ${SI_PRUEBAS}`,
      )
      .bind(uid, c.req.header("cf-connecting-ip") ?? null),
    db
      .prepare(
        `UPDATE configuracion SET valor = 'produccion', actualizado_por = ?, updated_at = datetime('now')
         WHERE clave = 'sistema.modo' AND valor = 'pruebas'`,
      )
      .bind(uid),
  ]);
  if (!registro.meta.changes) return yaEsta();
  return c.json({ status: "ok", modo: "produccion" });
});
