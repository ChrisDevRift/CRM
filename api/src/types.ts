//api/src/types.ts
export type Bindings = {
  DB: D1Database;
  ENVIRONMENT: string;
  /**
   * Origen(es) del panel permitidos para CORS con credenciales y para modificar
   * datos con la cookie de sesión (lib/origen.ts), separados
   * por coma. En dev: "http://localhost:4321". En producción, el dominio
   * real del panel una vez que exista (Fase 4/5).
   */
  CORS_ORIGIN: string;
  /**
   * Token de servicio — lo usa worker.js/worker-test.js para autenticar
   * POST /reservas (no es una sesión de usuario). Se define con
   * `wrangler secret put CRM_API_TOKEN`, nunca en wrangler.toml en texto plano.
   */
  CRM_API_TOKEN: string;
  /** URL del worker de pagos (sin "/" final). El CRM le pide los precios sugeridos. */
  PAYMENTS_WORKER_URL: string;
  /** Llave de Resend para enviar correos (secreto: `wrangler secret put RESEND_API_KEY`). */
  RESEND_API_KEY: string;
  /** Token del bot de Telegram del CRM (secreto: `wrangler secret put TELEGRAM_CRM_BOT_TOKEN`). */
  TELEGRAM_CRM_BOT_TOKEN: string;
  /** Secreto que Telegram envía en cada petición al webhook (16 a 256 caracteres: letras, números, _ y -). */
  TELEGRAM_WEBHOOK_SECRET: string;
  /** Acceso con Google: id de cliente OAuth (no es secreto, va en wrangler.toml). Vacío = función deshabilitada. */
  GOOGLE_CLIENT_ID?: string;
  /** Secreto del cliente OAuth (`wrangler secret put GOOGLE_CLIENT_SECRET`). */
  GOOGLE_CLIENT_SECRET?: string;
  /** Solo en desarrollo. Por defecto: <origen de la API>/auth/google/callback. */
  GOOGLE_REDIRECT_URI?: string;
};
