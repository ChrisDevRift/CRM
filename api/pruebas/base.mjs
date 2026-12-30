// api/pruebas/base.mjs
// Base de cada suite: aplica TODAS las migraciones a una base SQLite en memoria y la presenta como D1.
// No usa red ni secretos: los tokens y contraseñas de las suites son inventados.
import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import { pathToFileURL } from "node:url";

if (!process.env.PRUEBAS_PAQUETE) {
  console.error("Ejecuta las pruebas con: npm test");
  process.exit(1);
}
globalThis.fetch = async (u) => {
  throw new Error(`sin red: ${u}`);
};

export const m = await import(pathToFileURL(process.env.PRUEBAS_PAQUETE).href);
/** El worker de pagos (worker-con-crm.js) con las funciones internas que usan las pruebas. */
export const cargarWorker = () => import(pathToFileURL(process.env.PRUEBAS_WORKER).href);

const MIGRACIONES = new URL("../migrations/", import.meta.url);
export const sq = new DatabaseSync(":memory:");
for (const f of fs.readdirSync(MIGRACIONES).sort())
  if (f.endsWith(".sql")) sq.exec(fs.readFileSync(new URL(f, MIGRACIONES), "utf8"));
sq.exec("PRAGMA foreign_keys=ON");

class Sentencia {
  constructor(q, p = []) {
    this.q = q;
    this.p = p;
  }
  bind(...p) {
    if (p.length > 100) throw new Error("D1 admite 100 parámetros como máximo");
    return new Sentencia(this.q, p);
  }
  ejecutar() {
    const s = sq.prepare(this.q);
    const args = this.p.map((x) => (x === undefined ? null : x));
    if (/^\s*(SELECT|WITH|PRAGMA)|RETURNING/i.test(this.q))
      return { results: s.all(...args).map((x) => ({ ...x })), meta: {} };
    const r = s.run(...args);
    return {
      results: [],
      meta: { last_row_id: Number(r.lastInsertRowid), changes: Number(r.changes) },
    };
  }
  async all() {
    return this.ejecutar();
  }
  async run() {
    return this.ejecutar();
  }
  async first() {
    return this.ejecutar().results[0] ?? null;
  }
}
export const DB = {
  prepare: (q) => new Sentencia(q),
  // Como en D1: todo o nada.
  batch: async (lista) => {
    sq.exec("BEGIN");
    try {
      const r = lista.map((s) => s.ejecutar());
      sq.exec("COMMIT");
      return r;
    } catch (e) {
      sq.exec("ROLLBACK");
      throw e;
    }
  },
};

/** Inserta una fila y devuelve su id. */
export const ins = (tabla, o) => {
  const k = Object.keys(o);
  return Number(
    sq.prepare(`INSERT INTO ${tabla} (${k}) VALUES (${k.map(() => "?")})`).run(...Object.values(o))
      .lastInsertRowid,
  );
};
// PRUEBAS_ROL=superadmin repite la suite con el superadministrador en lugar del administrador.
export const adm = ins("usuario", {
  nombre: "A",
  email: "a@x.test",
  password_hash: "x",
  rol: process.env.PRUEBAS_ROL || "admin",
});
export const age = ins("usuario", { nombre: "B", email: "b@x.test", password_hash: "x", rol: "agente" });
for (const permiso of ["reservas.ver", "reservas.editar"])
  ins("usuario_permiso", { usuario_id: age, permiso });
for (const [u, t] of [
  [adm, "tadm"],
  [age, "tage"],
])
  ins("sesion", { id: await m.hashSessionToken(t), usuario_id: u, expires_at: "2099-01-01T00:00:00Z" });
export const cli = ins("cliente", { nombre: "C", email: "c@x.test" });

let n = 0;
/** Crea un traslado vendido de 100 USD; `o` cambia lo que haga falta. */
export const res = (o = {}) =>
  ins("reserva", {
    codigo: "T" + ++n,
    cliente_id: cli,
    es_venta: 1,
    estado: "confirmada",
    confirmada_at: "2026-01-01",
    tipo_viaje: "one_way",
    vehiculo_id: "van",
    origen: "o",
    destino: "d",
    zona_origen_id: 1,
    zona_destino_id: 2,
    fecha_servicio: "2099-01-01",
    hora_servicio: "10:00",
    pasajeros: 2,
    monto: 100,
    moneda: "USD",
    estado_pago: "pendiente",
    metodo_pago: "stripe",
    idioma: "es",
    fuente: "manual",
    ...o,
  });
/** Pago confirmado SIN aplicación (como los anteriores a la migración 0033). */
export const pago = (reserva_id, monto, metodo = "efectivo") =>
  ins("pago", {
    reserva_id,
    tipo: "total",
    metodo,
    origen: "manual",
    estado: "confirmado",
    monto,
    moneda: "USD",
  });
