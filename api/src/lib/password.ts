// api/src/lib/password.ts
// Mínimo configurable en Configuración (seguridad.password_min); nunca baja de 10.
import { cfgNum } from './config';
import { verifyPassword } from './crypto';
import { limpiarFallos, registrarFallo, segundosDeEspera, MAX_FALLOS_EMAIL, VENTANA_SEG } from './throttle';

/** Vigencia de una contraseña provisional, como modificador de datetime() en SQLite. */
export const VIGENCIA_PROVISIONAL = '+3 days';

export const passwordMin = () => cfgNum('seguridad.password_min');

export function errorPassword(p: unknown): string | null {
  const min = passwordMin();
  if (typeof p !== 'string' || p.length < min) {
    return `La contraseña debe tener al menos ${min} caracteres`;
  }
  if (p.length > 200) return 'La contraseña es demasiado larga';
  return null;
}

/** Texto y segundos de un bloqueo por demasiados intentos. */
export const avisoEspera = (segundos: number) =>
  `Demasiados intentos. Intenta de nuevo en ${Math.ceil(segundos / 60)} min.`;

/**
 * Comprueba la contraseña de quien ya tiene sesión (para cambiarla o para algo delicado). null = correcta.
 * Responde 400 (no 401) si falla, para que el panel no lo confunda con sesión vencida.
 */
export async function errorPasswordActual(
  db: D1Database,
  usuarioId: number,
  password: string,
): Promise<{ status: 400 | 429; error: string; espera?: number } | null> {
  const clave = `pw:${usuarioId}`;
  const bloqueo = (espera: number) => ({ status: 429 as const, error: avisoEspera(espera), espera });
  const espera = await segundosDeEspera(db, [clave]);
  if (espera > 0) return bloqueo(espera);
  // Se cuenta antes de verificar: varios intentos a la vez no pueden pasar del límite.
  if ((await registrarFallo(db, clave, MAX_FALLOS_EMAIL)) > MAX_FALLOS_EMAIL) return bloqueo(VENTANA_SEG);

  const fila = await db
    .prepare('SELECT password_hash FROM usuario WHERE id = ?')
    .bind(usuarioId)
    .first<{ password_hash: string }>();
  if (!fila || !(await verifyPassword(password, fila.password_hash))) {
    return { status: 400, error: 'La contraseña actual no es correcta' };
  }
  await limpiarFallos(db, clave);
  return null;
}
