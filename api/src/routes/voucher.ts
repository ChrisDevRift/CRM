// api/src/routes/voucher.ts
// /voucher/datos: lo consulta el worker de pagos (puerta pública) con el token de servicio.
// /reservas/:id/voucher-enlace: el panel y Telegram dan al equipo el enlace a la página del voucher.
import { Hono } from "hono";
import type { Bindings } from "../types";
import { requireAuth, type UsuarioSesion } from "../lib/auth";
import { requireServiceToken } from "../lib/service-auth";
import { cfgBool } from "../lib/config";
import {
  asegurarTokenEstado,
  consultarPorCodigo,
  consultarPorToken,
  normalizarCodigo,
} from "../lib/estado-cliente";
import {
  datosVoucherGrupo,
  urlVoucher,
  ESTADOS_CON_VOUCHER,
} from "../lib/voucher-datos";
import {
  segundosDeEspera,
  registrarFallo,
  MAX_FALLOS_IP,
} from "../lib/throttle";
import { registrarActividad } from "../lib/actividad";

type Env = { Bindings: Bindings; Variables: { usuario: UsuarioSesion } };
export const voucherRoutes = new Hono<Env>(); // se monta en /voucher
export const voucherReservaRoutes = new Hono<Env>(); // se monta en /reservas

// POST /voucher/datos  { token } o { codigo, contacto }
voucherRoutes.post("/datos", requireServiceToken(), async (c) => {
  if (!cfgBool("voucher.habilitado"))
    return c.json({ error: "El voucher está desactivado" }, 503);
  const db = c.env.DB;
  const body = await c.req
    .json<{ token?: string; codigo?: string; contacto?: string }>()
    .catch(() => null);
  if (!body) return c.json({ error: "JSON inválido" }, 400);

  let id: number | null = null;
  if (body.token) {
    const r = await consultarPorToken(db, String(body.token));
    if (r && "vencida" in r) return c.json({ error: "Enlace vencido" }, 410);
    id = r ? r.id : null;
  } else {
    const codigo = normalizarCodigo(String(body.codigo ?? ""));
    const contacto = String(body.contacto ?? "").slice(0, 120);
    if (!codigo || !contacto)
      return c.json({ error: "Faltan codigo y contacto" }, 400);
    const clave = `vou:cod:${codigo}`;
    if ((await segundosDeEspera(db, [clave])) > 0)
      return c.json({ error: "Demasiados intentos" }, 429);
    const r = await consultarPorCodigo(db, codigo, contacto);
    if (!r) await registrarFallo(db, clave, MAX_FALLOS_IP);
    id = r ? r.id : null;
  }
  // Mismo mensaje para "no existe", "no coincide" y "no tiene voucher".
  const datos = id ? await datosVoucherGrupo(db, id) : null;
  if (!datos) return c.json({ error: "No encontrado" }, 404);
  return c.json({ datos });
});

// GET /reservas/:id/voucher-enlace  (panel)
voucherReservaRoutes.get(
  "/:id/voucher-enlace",
  requireAuth("reservas.ver"),
  async (c) => {
    const id = parseInt(c.req.param("id"));
    if (!Number.isFinite(id)) return c.json({ error: "id inválido" }, 400);
    const r = await c.env.DB.prepare(
      "SELECT es_venta, estado, idioma FROM reserva WHERE id = ?",
    )
      .bind(id)
      .first<{ es_venta: number; estado: string; idioma: string }>();
    if (!r) return c.json({ error: "No encontrada" }, 404);
    if (r.es_venta !== 1 || !ESTADOS_CON_VOUCHER.includes(r.estado)) {
      return c.json(
        {
          error:
            "Solo las reservas nuevas, confirmadas o completadas tienen voucher",
        },
        409,
      );
    }
    const token = await asegurarTokenEstado(c.env.DB, id);
    registrarActividad(c, c.get("usuario").id, "voucher.enlace", {
      entidad: "reserva",
      entidadId: id,
    });
    return c.json({
      url: urlVoucher(token, r.idioma),
      activo: cfgBool("voucher.habilitado"),
    });
  },
);
