// api/pruebas/correr.mjs
// npm test: arma la API y el worker de pagos en una carpeta temporal y corre todas las suites, cada una con su
// propia base en memoria. Sin red, sin secretos y sin tocar D1.
// Una sola suite, con todo su detalle:  npm test -- saldos
import { build } from "esbuild";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const AQUI = path.dirname(fileURLToPath(import.meta.url));
const SUITES = path.join(AQUI, "suites");
const filtro = process.argv[2] ?? "";
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "crm-pruebas-"));

// Del entorno solo pasa lo que Node necesita: ninguna variable con claves llega a las suites.
const ENTORNO = Object.fromEntries(
  ["PATH", "Path", "SystemRoot", "TEMP", "TMP", "HOME", "USERPROFILE"]
    .filter((k) => process.env[k])
    .map((k) => [k, process.env[k]]),
);

const correr = (archivo, rol = "") =>
  new Promise((listo) => {
    const nombre = path.basename(archivo, ".mjs") + (rol ? ` (${rol})` : "");
    const h = spawn(process.execPath, ["--disable-warning=ExperimentalWarning", archivo], {
      cwd: path.dirname(AQUI),
      env: {
        ...ENTORNO,
        PRUEBAS_PAQUETE: path.join(tmp, "api.mjs"),
        PRUEBAS_WORKER: path.join(tmp, "worker.mjs"),
        PRUEBAS_ROL: rol,
      },
    });
    let txt = "";
    h.stdout.on("data", (d) => (txt += d));
    h.stderr.on("data", (d) => (txt += d));
    h.on("close", (codigo) => {
      // Cada suite termina con «total N, fallos M»: si no llega a esa línea, se cayó a la mitad.
      const f = /total (\d+), fallos (\d+)\s*$/.exec(txt.trim());
      const ok = codigo === 0 && !!f && Number(f[1]) > 0 && f[2] === "0";
      console.log(
        `${ok ? "OK   " : "FALLA"} ${nombre}: ${f ? `${f[1]} pruebas, ${f[2]} fallos` : `terminó antes de tiempo (código ${codigo})`}`,
      );
      if (filtro) console.log(txt);
      else if (!ok) {
        const malas = txt.split("\n").filter((l) => /^(FAIL|FALLA)/.test(l));
        console.log((malas.length ? malas.join("\n") : txt.slice(-2000)).slice(0, 6000));
      }
      listo({ ok, total: Number(f?.[1] ?? 0) });
    });
  });

let salida = 1;
try {
  await build({
    entryPoints: [path.join(AQUI, "entrada.ts")],
    outfile: path.join(tmp, "api.mjs"),
    bundle: true,
    format: "esm",
    platform: "neutral",
    mainFields: ["module", "main"],
    logLevel: "error",
  });
  // El worker de pagos no exporta sus funciones internas: se agregan solo en la copia temporal.
  fs.writeFileSync(
    path.join(tmp, "worker.mjs"),
    fs.readFileSync(path.join(AQUI, "../../worker-con-crm.js"), "utf8") +
      "\nexport const olvidar = () => { _preciosMem = null; };\n",
  );

  const archivos = fs
    .readdirSync(SUITES)
    .filter((f) => f.endsWith(".mjs") && f.includes(filtro))
    .map((f) => path.join(SUITES, f));
  if (!archivos.length) throw new Error(`No hay ninguna suite que contenga «${filtro}»`);
  // «acceso» compara tiempos de respuesta: va sola para que las demás no la alteren.
  const sola = archivos.filter((f) => path.basename(f) === "acceso.mjs");
  const r = [];
  for (const f of sola) r.push(await correr(f));
  const resto = archivos.filter((f) => !sola.includes(f)).map((f) => [
    f,
    // Los ajustes de precios solo los cambia el superadministrador.
    path.basename(f) === "precios.mjs" ? "superadmin" : "",
  ]);
  // El superadministrador debe pasar por las mismas reglas de candado y devoluciones que un administrador.
  for (const f of archivos) if (["candado.mjs", "devoluciones.mjs"].includes(path.basename(f))) resto.push([f, "superadmin"]);
  const cola = [...resto];
  await Promise.all(
    Array.from({ length: Math.min(4, os.availableParallelism()) }, async () => {
      while (cola.length) r.push(await correr(...cola.shift()));
    }),
  );
  const malas = r.filter((x) => !x.ok).length;
  console.log(
    `\n${r.reduce((s, x) => s + x.total, 0)} pruebas en ${r.length} suites; ${malas ? `${malas} con fallos` : "todo bien"}.`,
  );
  salida = malas ? 1 : 0;
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
process.exit(salida);
