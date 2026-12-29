#!/usr/bin/env node
//api/scripts/verificar-reset.mjs
// Comprueba que scripts/reset-datos.sql borre las mismas tablas operativas, y en el mismo orden, que
// /mantenimiento (src/lib/tablas-operativas.ts). No toca ninguna base.
//
// Uso (desde api/):   npm run verificar-reset      (Node 22.18 o posterior)

import { readFileSync } from 'node:fs';
import { TABLAS_OPERATIVAS } from '../src/lib/tablas-operativas.ts';

// Lo que reset-datos.sql borra ADEMÁS y /mantenimiento conserva: usuarios, acceso, historial y contadores.
const SOLO_RESET = [
  'configuracion_historial', 'sesion', 'telegram_codigo', 'telegram_enlace', 'usuario_permiso',
  'actividad', 'intento_login', 'usuario', 'sqlite_sequence',
];

const sql = readFileSync(new URL('./reset-datos.sql', import.meta.url), 'utf-8').replace(/--.*$/gm, '');
const borradas = [...sql.matchAll(/\bDELETE\s+FROM\s+"?(\w+)"?/gi)].map((m) => m[1]);
const operativas = borradas.filter((t) => !SOLO_RESET.includes(t));

const faltan = TABLAS_OPERATIVAS.filter((t) => !operativas.includes(t));
const sobran = operativas.filter((t) => !TABLAS_OPERATIVAS.includes(t));
if (faltan.length) console.error(`Faltan en reset-datos.sql: ${faltan.join(', ')}`);
if (sobran.length) console.error(`Faltan en tablas-operativas.ts: ${sobran.join(', ')}`);
if (faltan.length || sobran.length) process.exit(1);
if (operativas.join() !== TABLAS_OPERATIVAS.join()) {
  console.error('Las tablas son las mismas, pero en distinto orden (o alguna está repetida).');
  process.exit(1);
}
console.log(`OK: las ${operativas.length} tablas operativas coinciden, en el mismo orden.`);
