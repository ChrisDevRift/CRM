// api/src/lib/password.ts
// Mínimo configurable en Configuración (seguridad.password_min); nunca baja de 10.
import { cfgNum } from './config';

export const passwordMin = () => cfgNum('seguridad.password_min');

export function errorPassword(p: unknown): string | null {
  const min = passwordMin();
  if (typeof p !== 'string' || p.length < min) {
    return `La contraseña debe tener al menos ${min} caracteres`;
  }
  if (p.length > 200) return 'La contraseña es demasiado larga';
  return null;
}