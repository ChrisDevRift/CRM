// Límite de intentos fallidos. Se cuenta por clave en la tabla `intento_login`: al llegar al máximo dentro
// de la ventana, esa clave queda bloqueada 15 minutos. Se consulta ANTES de verificar (que es lo caro).

const VENTANA_MS = 15 * 60 * 1000;
export const VENTANA_SEG = VENTANA_MS / 1000;
/** Fallos del mismo correo desde la misma IP (y de la contraseña actual de un usuario con sesión). */
export const MAX_FALLOS_EMAIL = 5;
/** Fallos del mismo correo desde cualquier IP: más alto, para que un tercero no deje fuera al dueño. */
export const MAX_FALLOS_CORREO_GLOBAL = 20;
export const MAX_FALLOS_IP = 30;

/** Segundos que faltan para que se levante el bloqueo más largo entre las claves (0 = libre). */
export async function segundosDeEspera(db: D1Database, claves: string[]): Promise<number> {
  const { results } = await db
    .prepare(
      `SELECT bloqueado_hasta FROM intento_login
       WHERE clave IN (${claves.map(() => '?').join(',')}) AND bloqueado_hasta IS NOT NULL`,
    )
    .bind(...claves)
    .all<{ bloqueado_hasta: string }>();

  const ahora = Date.now();
  let resta = 0;
  for (const r of results) resta = Math.max(resta, new Date(r.bloqueado_hasta).getTime() - ahora);
  return resta > 0 ? Math.ceil(resta / 1000) : 0;
}

/**
 * Suma un fallo a cada clave y devuelve los conteos, en el mismo orden. Cada clave se resuelve en una sola
 * sentencia, así que dos intentos simultáneos nunca leen el mismo número.
 */
export async function registrarFallos(
  db: D1Database,
  claves: { clave: string; maximo: number }[],
): Promise<number[]> {
  const ahora = Date.now();
  const iso = (ms: number) => new Date(ms).toISOString();
  const sumar = db.prepare(
    `INSERT INTO intento_login (clave, fallos, desde, bloqueado_hasta)
     VALUES (?1, 1, ?2, CASE WHEN 1 >= ?4 THEN ?5 END)
     ON CONFLICT(clave) DO UPDATE SET
       fallos          = CASE WHEN desde > ?3 THEN fallos + 1 ELSE 1 END,
       desde           = CASE WHEN desde > ?3 THEN desde ELSE ?2 END,
       bloqueado_hasta = CASE WHEN (CASE WHEN desde > ?3 THEN fallos + 1 ELSE 1 END) >= ?4 THEN ?5 END
     RETURNING fallos`,
  );
  const res = await db.batch<{ fallos: number }>([
    ...claves.map((k) => sumar.bind(k.clave, iso(ahora), iso(ahora - VENTANA_MS), k.maximo, iso(ahora + VENTANA_MS))),
    // Limpieza: lo que lleva más de un día sin actividad ya no sirve.
    db.prepare('DELETE FROM intento_login WHERE desde < ?').bind(iso(ahora - 24 * 60 * 60 * 1000)),
  ]);
  return claves.map((_, i) => res[i].results[0].fallos);
}

export async function registrarFallo(db: D1Database, clave: string, maximo: number): Promise<number> {
  return (await registrarFallos(db, [{ clave, maximo }]))[0];
}

/** Descuenta un intento que se contó por adelantado y resultó correcto, sin borrar los fallos de los demás. */
export async function devolverIntento(db: D1Database, clave: string, maximo: number): Promise<void> {
  await db
    .prepare(
      `UPDATE intento_login SET fallos = MAX(0, fallos - 1),
         bloqueado_hasta = CASE WHEN fallos - 1 >= ?2 THEN bloqueado_hasta END
       WHERE clave = ?1`,
    )
    .bind(clave, maximo)
    .run();
}

export async function limpiarFallos(db: D1Database, ...claves: string[]): Promise<void> {
  await db
    .prepare(`DELETE FROM intento_login WHERE clave IN (${claves.map(() => '?').join(',')})`)
    .bind(...claves)
    .run();
}
