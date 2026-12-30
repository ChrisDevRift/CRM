//api/src/index.ts
import { Hono } from "hono";
import { cors } from "hono/cors";
import type { Bindings } from "./types";
import { authRoutes } from "./routes/auth";
import { authGoogleRoutes } from "./routes/auth-google";
import { reservasRoutes } from "./routes/reservas";
import { gestionRoutes, catalogosRoutes } from "./routes/gestion";
import { clientesRoutes } from "./routes/clientes";
import { cuponesRoutes } from "./routes/cupones";
import { consultaRoutes } from "./routes/consulta";
import { usuariosRoutes } from "./routes/usuarios";
import { productosRoutes } from "./routes/productos";
import { itemsRoutes } from "./routes/items";
import { origenPermitido } from "./lib/origen";
import { asegurarConfig } from "./lib/config";
import { configRoutes } from "./routes/config";
import { notificacionesRoutes } from "./routes/notificaciones";
import { procesarPendientes } from "./lib/notificaciones";
import { comentariosRoutes } from "./routes/comentarios";
import { resenaRoutes } from "./routes/resena";
import { telegramRoutes } from "./routes/telegram";
import { procesarAlertasTelegram } from "./lib/telegram-alertas";
import { estadoRoutes, enlaceEstadoRoutes } from "./routes/estado";
import { voucherRoutes, voucherReservaRoutes } from "./routes/voucher";
import { panelRoutes } from "./routes/panel";
import { operacionRoutes, asignacionesRoutes } from "./routes/operacion";
import { pagosRoutes, pagosGeneralRoutes } from "./routes/pagos";
import { nuevaReservaRoutes, anclasRoutes } from "./routes/nueva-reserva";
import { gruposRoutes } from "./routes/grupos";
import { mantenimientoRoutes } from "./routes/mantenimiento";

const app = new Hono<{ Bindings: Bindings }>();
// Mantiene al día (cada 30 s) la configuración que leen auth, moneda y contraseñas.
app.use("*", async (c, next) => {
  await asegurarConfig(c.env.DB);
  await next();
});
app.use("*", async (c, next) => {
  await next();
  if (!c.res.headers.has("Cache-Control"))
    c.header("Cache-Control", "no-store");
});
// El panel (otro origen: crm. vs crm-api.) necesita CORS con credenciales
// para poder mandar/recibir la cookie de sesión. Solo se permiten los
// orígenes listados en CORS_ORIGIN — nunca "*", porque con credentials:true
// el navegador lo rechaza de todas formas, y sin restringir sería abrir la
// API a cualquier sitio.
app.use("*", (c, next) =>
  cors({
    origin: (origin) => (origenPermitido(c.env, origin) ? origin : ""),
    credentials: true,
    allowMethods: ["GET", "POST", "PATCH", "DELETE", "OPTIONS"],
    allowHeaders: ["Content-Type", "Authorization"],
  })(c, next),
);

// Solo confirma que el Worker está vivo y que el binding de D1 llegó bien.
app.get("/health", async (c) => {
  try {
    await c.env.DB.prepare("SELECT 1").first();
    return c.json({ status: "ok", db: "connected", env: c.env.ENVIRONMENT });
  } catch (e) {
    console.error("D1 no responde:", e);
    return c.json({ status: "error", db: "unreachable" }, 500);
  }
});
// Raíz: para que abrir la URL del Worker no muestre un 404 que parezca una falla.
app.get("/", (c) =>
  c.json({ service: "Luxury Transfers CRM API", status: "ok" }),
);
app.route("/auth", authRoutes);
app.route("/auth/google", authGoogleRoutes);
app.route("/reservas", reservasRoutes);
app.route("/reservas", gestionRoutes);
app.route("/catalogos", catalogosRoutes);
app.route("/clientes", clientesRoutes);
app.route("/cupones", cuponesRoutes);
app.route("/consulta", consultaRoutes);
app.route("/usuarios", usuariosRoutes);
app.route("/productos", productosRoutes);
app.route("/reservas", itemsRoutes);
app.route("/config", configRoutes);
app.route("/notificaciones", notificacionesRoutes);
app.route("/comentarios", comentariosRoutes);
app.route("/r", resenaRoutes);
app.route("/telegram", telegramRoutes);
app.route("/estado", estadoRoutes);
app.route("/e", enlaceEstadoRoutes);
app.route("/voucher", voucherRoutes);
app.route("/reservas", voucherReservaRoutes);
app.route("/panel", panelRoutes);
app.route("/operacion", operacionRoutes);
app.route("/reservas", asignacionesRoutes);
app.route("/reservas", pagosRoutes);
app.route("/pagos", pagosGeneralRoutes);
app.route("/reservas", nuevaReservaRoutes);
app.route("/catalogos", anclasRoutes);
app.route("/grupos", gruposRoutes);
app.route("/mantenimiento", mantenimientoRoutes);

export default {
  fetch: app.fetch,
  // Cron (cada minuto): envía las notificaciones que ya tocan.
  async scheduled(
    _event: ScheduledEvent,
    env: Bindings,
    ctx: ExecutionContext,
  ) {
    // Cada minuto: correos pendientes y alertas de Telegram. Una falla en uno no detiene al otro.
    ctx.waitUntil(
      Promise.allSettled([
        procesarPendientes(env, 20),
        procesarAlertasTelegram(env),
      ]),
    );
  },
};
