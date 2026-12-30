#!/usr/bin/env node
//api/scripts/create-admin.mjs
// Crea al SUPERADMINISTRADOR del CRM, o recupera su acceso si ya existe con ese correo. No toca otros roles:
// a los demás los crea y restablece el superadministrador desde el panel. Requiere las migraciones hasta la 0032.
//
// Uso (desde api/):   node scripts/create-admin.mjs
//
// Pide nombre y correo, genera una contraseña aleatoria y la muestra UNA sola vez en la consola.
// La contraseña nunca se escribe en un archivo; al SQL solo va su hash. Es provisional: el CRM
// obliga a cambiarla en el primer acceso y vence a los 3 días.
//
// El script solo escribe scripts/salida/crear-admin.sql (carpeta ignorada por git); no toca D1.

import { webcrypto as crypto, randomInt } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline/promises';

const PBKDF2_ITERATIONS = 100_000; // debe coincidir con src/lib/crypto.ts
const LARGO_PASSWORD = 24;
const ALFABETO = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789'; // sin 0/O ni 1/l/I

const toBase64 = (bytes) => Buffer.from(bytes).toString('base64');

async function hashPassword(password) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', salt, iterations: PBKDF2_ITERATIONS, hash: 'SHA-256' }, key, 256);
  return `pbkdf2_sha256$${PBKDF2_ITERATIONS}$${toBase64(salt)}$${toBase64(new Uint8Array(bits))}`;
}

function salir(mensaje) {
  console.error(`\n${mensaje} No se creó nada.`);
  process.exit(1);
}

// Con la salida redirigida (> archivo, | Tee-Object) la contraseña acabaría escrita en disco.
if (!process.stdin.isTTY || !process.stdout.isTTY) {
  salir('Ejecútalo directamente en una consola, sin redirigir la entrada ni la salida.');
}
if (process.argv.length > 2) {
  salir('Este script ya no recibe argumentos: pide el nombre y el correo por consola.');
}

const rl = createInterface({ input: process.stdin, output: process.stdout });
const nombre = (await rl.question('Nombre completo: ')).trim();
const correo = (await rl.question('Correo: ')).trim().toLowerCase();
rl.close();

if (!nombre || nombre.length > 120) salir('Escribe un nombre de 1 a 120 caracteres.');
if (correo.length > 200 || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(correo)) salir('El correo no es válido.');

const password = Array.from({ length: LARGO_PASSWORD }, () => ALFABETO[randomInt(ALFABETO.length)]).join('');
const hash = await hashPassword(password);
const esc = (s) => s.replace(/'/g, "''");

const sql = `-- Contiene el hash de una contraseña: borra este archivo después de aplicarlo.
INSERT INTO usuario (nombre, email, password_hash, rol, activo, debe_cambiar_password, password_expira_at)
VALUES ('${esc(nombre)}', '${esc(correo)}', '${hash}', 'superadmin', 1, 1, datetime('now', '+3 days'))
ON CONFLICT(email) DO UPDATE SET nombre = excluded.nombre, password_hash = excluded.password_hash,
  activo = 1, debe_cambiar_password = 1, password_expira_at = excluded.password_expira_at
  WHERE usuario.rol = 'superadmin';

-- Si ese correo es de un admin o de un agente, se detiene aquí con el error
-- "NOT NULL constraint failed: usuario_permiso.usuario_id" y no se cambia nada.
INSERT INTO usuario_permiso (usuario_id, permiso)
SELECT NULL, 'ese correo no es del superadministrador'
WHERE NOT EXISTS (SELECT 1 FROM usuario WHERE email = '${esc(correo)}' AND rol = 'superadmin');

-- Si el usuario ya existía, se cierran todas sus sesiones y se desactiva su acceso con Google (migración 0032).
DELETE FROM sesion WHERE usuario_id = (SELECT id FROM usuario WHERE email = '${esc(correo)}');
DELETE FROM usuario_identidad WHERE usuario_id = (SELECT id FROM usuario WHERE email = '${esc(correo)}');
`;

const carpeta = new URL('./salida/', import.meta.url);
mkdirSync(carpeta, { recursive: true });
writeFileSync(new URL('crear-admin.sql', carpeta), sql, 'utf-8');

const archivo = 'scripts/salida/crear-admin.sql';
console.log(`\nSe creó ${archivo} para ${correo} (superadministrador).`);
console.log('\nContraseña provisional (vence en 3 días y no se volverá a mostrar; guárdala en tu gestor de contraseñas):\n');
console.log(`  ${password}\n`);
console.log('Aplica el archivo desde api/ y bórralo después:\n');
console.log(`  Local:       npx wrangler d1 execute crm-db --local --file=${archivo}`);
console.log(`  Producción:  npx wrangler d1 execute crm-db --remote --file=${archivo}`);
console.log(`  Borrar:      Remove-Item ${archivo}\n`);
