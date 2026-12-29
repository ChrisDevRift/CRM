// api/src/lib/config.ts
// Configuración del CRM. El CATÁLOGO vive aquí (qué ajustes existen, su tipo, rango, valor por
// defecto y quién los edita); la base solo guarda lo que alguien cambió. Cada fase nueva agrega
// aquí sus ajustes y el código los lee con cfgTexto() / cfgNum() / cfgBool().

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export type CategoriaId =
  | "negocio"
  | "notificaciones"
  | "comentarios"
  | "estado"
  | "telegram"
  | "moneda"
  | "operacion"
  | "seguridad"
  | "reembolsos"
  | "pagos";

export const CATEGORIAS: { id: CategoriaId; nombre: string; ayuda: string }[] =
  [
    {
      id: "negocio",
      nombre: "Negocio",
      ayuda: "Datos generales. Los usan los correos al cliente.",
    },
    {
      id: "notificaciones",
      nombre: "Correos",
      ayuda:
        "Correos del CRM (confirmaciones y avisos). Mientras Apps Script siga enviando correos, déjalos apagados o usa un destinatario de prueba para no duplicarlos.",
    },
    {
      id: "comentarios",
      nombre: "Comentarios de clientes",
      ayuda:
        "Solicitud automática de opinión al terminar el servicio. Requiere los correos habilitados.",
    },
    {
      id: "estado",
      nombre: "Estado y voucher (clientes)",
      ayuda:
        "Páginas públicas donde el cliente ve el estado de su reserva y descarga su voucher, con su enlace personal o con código + correo/teléfono.",
    },
    {
      id: "telegram",
      nombre: "Telegram",
      ayuda:
        'Bot interno del CRM. Cada persona vincula su cuenta desde "Mi cuenta"; los grupos se autorizan desde el propio grupo (/autorizar_grupo) y reciben las alertas por temas (/asignar).',
    },
    {
      id: "moneda",
      nombre: "Tipo de cambio",
      ayuda:
        "Regla del negocio: MXN = USD × tasa, y CAD = MXN ÷ tasa. Afecta a los productos y a los totales del CRM. " +
        'El worker de pagos tiene sus propias variables: usa "Verificar con el worker" para comprobar que coinciden.',
    },
    {
      id: "reembolsos",
      nombre: "Política de reembolsos",
      ayuda:
        "Refleja los Términos y Condiciones del sitio. Se usa al cancelar una reserva pagada con «Reembolso parcial».",
    },
    {
      id: "seguridad",
      nombre: "Seguridad",
      ayuda: "Estos ajustes los cambia solo el administrador.",
    },
    {
      id: "operacion",
      nombre: "Operación",
      ayuda: "Alertas de la hoja de servicios y del Panel.",
    },
    {
      id: "pagos",
      nombre: "Pagos y anticipos",
      ayuda:
        "Reglas para pedir anticipos. Son recomendaciones: no bloquean ninguna reserva.",
    },
  ];

export type Definicion = {
  clave: string;
  categoria: CategoriaId;
  etiqueta: string;
  ayuda?: string;
  tipo: "texto" | "email" | "numero" | "entero" | "booleano" | "url";
  unidad?: string;
  defecto: string | number;
  min?: number;
  max?: number;
  maxLen?: number;
  requerido?: boolean;
  /** 'admin': solo el administrador lo cambia, aunque otro usuario tenga config.editar. */
  editablePor: "admin" | "config.editar";
};

export const DEFINICIONES: Definicion[] = [
  {
    clave: "negocio.nombre",
    categoria: "negocio",
    etiqueta: "Nombre del negocio",
    tipo: "texto",
    defecto: "Luxury Transfers Riviera",
    maxLen: 80,
    requerido: true,
    editablePor: "config.editar",
  },
  {
    clave: "negocio.telefono",
    categoria: "negocio",
    etiqueta: "Teléfono de contacto",
    tipo: "texto",
    defecto: "+52 984 241 1158",
    maxLen: 40,
    editablePor: "config.editar",
  },
  {
    clave: "negocio.whatsapp",
    categoria: "negocio",
    etiqueta: "WhatsApp (solo dígitos, con lada de país)",
    tipo: "texto",
    defecto: "529842411158",
    maxLen: 20,
    editablePor: "config.editar",
    ayuda: "Se usa en el botón de WhatsApp de los correos.",
  },
  {
    clave: "negocio.correo",
    categoria: "negocio",
    etiqueta: "Correo de contacto",
    tipo: "email",
    defecto: "",
    maxLen: 120,
    editablePor: "config.editar",
  },

  {
    clave: "notificaciones.correo_habilitado",
    categoria: "notificaciones",
    etiqueta: "Enviar correos desde el CRM",
    tipo: "booleano",
    defecto: "false",
    editablePor: "admin",
    ayuda: "Interruptor general. Apagado: no se genera ningún correo nuevo.",
  },
  {
    clave: "notificaciones.remitente_correo",
    categoria: "notificaciones",
    etiqueta: "Correo remitente",
    tipo: "email",
    defecto: "",
    maxLen: 120,
    editablePor: "admin",
    ayuda:
      "Debe ser de un dominio verificado en Resend. Para pruebas puedes usar onboarding@resend.dev (solo envía a tu propio correo).",
  },
  {
    clave: "notificaciones.remitente_nombre",
    categoria: "notificaciones",
    etiqueta: "Nombre del remitente",
    tipo: "texto",
    defecto: "Luxury Transfers Riviera",
    maxLen: 60,
    requerido: true,
    editablePor: "admin",
  },
  {
    clave: "notificaciones.responder_a",
    categoria: "notificaciones",
    etiqueta: "Responder a (opcional)",
    tipo: "email",
    defecto: "",
    maxLen: 120,
    editablePor: "admin",
    ayuda: "Si el cliente responde el correo, la respuesta llega aquí.",
  },
  {
    clave: "notificaciones.correo_interno",
    categoria: "notificaciones",
    etiqueta: "Correo para avisos internos",
    tipo: "email",
    defecto: "",
    maxLen: 120,
    editablePor: "admin",
    ayuda:
      "Recibe un aviso de cada reserva y cotización nueva. Vacío = no se envían avisos internos.",
  },
  {
    clave: "notificaciones.destinatario_prueba",
    categoria: "notificaciones",
    etiqueta: "Destinatario de prueba",
    tipo: "email",
    defecto: "",
    maxLen: 120,
    editablePor: "admin",
    ayuda:
      "Si lo llenas, TODOS los correos van solo a esta dirección, con el destinatario real en el asunto. Vacíalo para enviar a los clientes.",
  },
  {
    clave: "comentarios.habilitado",
    categoria: "comentarios",
    etiqueta: "Pedir comentarios al terminar el servicio",
    tipo: "booleano",
    defecto: "false",
    editablePor: "admin",
    ayuda:
      "Se pide solo en reservas confirmadas con correo; nunca en reservas importadas.",
  },
  {
    clave: "comentarios.margen_min",
    categoria: "comentarios",
    etiqueta: "Espera después del servicio",
    tipo: "entero",
    unidad: "minutos",
    defecto: 60,
    min: 0,
    max: 1440,
    editablePor: "admin",
    ayuda:
      "Se suma a la duración del servicio. En viajes redondos se cuenta desde el regreso.",
  },
  {
    clave: "comentarios.duracion_defecto_min",
    categoria: "comentarios",
    etiqueta: "Duración supuesta si la reserva no la tiene",
    tipo: "entero",
    unidad: "minutos",
    defecto: 90,
    min: 15,
    max: 1440,
    editablePor: "admin",
  },
  {
    clave: "comentarios.max_retraso_dias",
    categoria: "comentarios",
    etiqueta: "No pedir si el servicio terminó hace más de",
    tipo: "entero",
    unidad: "días",
    defecto: 3,
    min: 0,
    max: 30,
    editablePor: "admin",
    ayuda: "Evita correos tardíos o en ráfaga al corregir fechas viejas.",
  },
  {
    clave: "comentarios.dias_vigencia",
    categoria: "comentarios",
    etiqueta: "Vigencia del enlace",
    tipo: "entero",
    unidad: "días",
    defecto: 30,
    min: 1,
    max: 365,
    editablePor: "admin",
  },
  {
    clave: "comentarios.url_base",
    categoria: "comentarios",
    etiqueta: "Dirección pública del CRM (enlaces de comentarios y de estado)",
    tipo: "url",
    defecto: "https://crm-api.luxurytransfersriviera.com.mx",
    maxLen: 200,
    requerido: true,
    editablePor: "admin",
    ayuda: "En pruebas locales puedes usar http://localhost:8787.",
  },
  {
    clave: "comentarios.link_google",
    categoria: "comentarios",
    etiqueta: "Enlace para reseñar en Google (opcional)",
    tipo: "url",
    defecto: "",
    maxLen: 300,
    editablePor: "admin",
    ayuda:
      "Se muestra a todos al terminar su opinión, no solo a quienes dan buena calificación.",
  },
  {
    clave: "comentarios.link_tripadvisor",
    categoria: "comentarios",
    etiqueta: "Enlace para reseñar en TripAdvisor (opcional)",
    tipo: "url",
    defecto: "",
    maxLen: 300,
    editablePor: "admin",
  },
  {
    clave: "estado.habilitado",
    categoria: "estado",
    etiqueta: "Consulta de estado activa",
    tipo: "booleano",
    defecto: "false",
    editablePor: "admin",
    ayuda:
      "Activa la página pública, el enlace en los correos al cliente y el comando /enlace de Telegram.",
  },
  {
    clave: "estado.dias_despues",
    categoria: "estado",
    etiqueta: "Días que se puede consultar después del servicio",
    tipo: "entero",
    unidad: "días",
    defecto: 60,
    min: 1,
    max: 365,
    editablePor: "admin",
  },
  {
    clave: "voucher.habilitado",
    categoria: "estado",
    etiqueta: "Voucher descargable activo",
    tipo: "booleano",
    defecto: "false",
    editablePor: "admin",
    ayuda:
      "Activa los datos del voucher para la página del sitio, el botón en los correos y el enlace del equipo. Apagado: nada de eso funciona.",
  },
  {
    clave: "voucher.sitio_url",
    categoria: "estado",
    etiqueta: "Dirección del sitio (página del voucher)",
    tipo: "url",
    defecto: "https://luxurytransfersriviera.com.mx",
    maxLen: 200,
    requerido: true,
    editablePor: "admin",
    ayuda:
      "El voucher se abre en {sitio}/voucher o {sitio}/es/voucher. En pruebas locales: http://localhost:4321.",
  },
  {
    clave: "telegram.habilitado",
    categoria: "telegram",
    etiqueta: "Bot de Telegram activo",
    tipo: "booleano",
    defecto: "false",
    editablePor: "admin",
  },
  {
    clave: "telegram.bot_usuario",
    categoria: "telegram",
    etiqueta: "Usuario del bot (sin @)",
    tipo: "texto",
    defecto: "",
    maxLen: 60,
    editablePor: "admin",
    ayuda: "Se llena solo al registrar el webhook (Integraciones).",
  },
  {
    clave: "telegram.alertas_habilitadas",
    categoria: "telegram",
    etiqueta: "Enviar alertas automáticas a los grupos",
    tipo: "booleano",
    defecto: "false",
    editablePor: "admin",
    ayuda: "Solo llegan a los temas asignados con /asignar.",
  },
  {
    clave: "telegram.alerta_cotizacion_min",
    categoria: "telegram",
    etiqueta: "Avisar si una cotización lleva sin responder",
    tipo: "entero",
    unidad: "minutos",
    defecto: 30,
    min: 0,
    max: 1440,
    editablePor: "admin",
    ayuda: "0 = no avisar. Solo cotizaciones de las últimas 24 horas.",
  },
  {
    clave: "telegram.resumen_hora",
    categoria: "telegram",
    etiqueta: "Hora del resumen de los servicios de mañana",
    tipo: "entero",
    unidad: "hora de Cancún (0 a 23)",
    defecto: 20,
    min: 0,
    max: 23,
    editablePor: "admin",
  },
  {
    clave: "moneda.mxn_por_usd",
    categoria: "moneda",
    etiqueta: "MXN por cada USD",
    tipo: "numero",
    defecto: 18.5,
    min: 1,
    max: 1000,
    editablePor: "admin",
  },
  {
    clave: "moneda.mxn_por_cad",
    categoria: "moneda",
    etiqueta: "MXN por cada CAD",
    tipo: "numero",
    defecto: 11.5,
    min: 1,
    max: 1000,
    editablePor: "admin",
    ayuda: "El CAD se calcula como MXN ÷ esta tasa.",
  },
  {
    clave: "operacion.alerta_sin_asignar_horas",
    categoria: "operacion",
    etiqueta: "Avisar de servicios sin chofer cuando faltan menos de",
    tipo: "entero",
    unidad: "horas",
    defecto: 24,
    min: 1,
    max: 168,
    editablePor: "admin",
    ayuda: "Aparece en el Panel y en el aviso del menú Servicios.",
  },
  {
    clave: "operacion.alerta_sin_cerrar_min",
    categoria: "operacion",
    etiqueta: "Avisar de servicios sin cerrar después de",
    tipo: "entero",
    unidad: "minutos",
    defecto: 30,
    min: 0,
    max: 600,
    editablePor: "admin",
    ayuda:
      "Minutos que pasan de la hora del servicio antes de avisar que sigue abierto.",
  },
  {
    clave: "reembolso.porcentaje",
    categoria: "reembolsos",
    etiqueta: "Porcentaje que se reembolsa",
    tipo: "entero",
    unidad: "%",
    defecto: 90,
    min: 0,
    max: 100,
    editablePor: "admin",
    ayuda: "Se calcula sobre lo pagado (pago completo o anticipo).",
  },
  {
    clave: "reembolso.horas_minimas",
    categoria: "reembolsos",
    etiqueta: "Horas mínimas antes del servicio para reembolsar",
    tipo: "entero",
    unidad: "horas",
    defecto: 24,
    min: 0,
    max: 720,
    editablePor: "admin",
    ayuda:
      "Con menos tiempo (o no-show) no corresponde reembolso por política.",
  },
  {
    clave: "seguridad.sesion_dias",
    categoria: "seguridad",
    etiqueta: "Duración de la sesión",
    tipo: "entero",
    unidad: "días",
    defecto: 7,
    min: 1,
    max: 30,
    editablePor: "admin",
    ayuda:
      "Se renueva mientras se use el panel. Aplica a sesiones nuevas y a renovaciones.",
  },
  {
    clave: "seguridad.password_min",
    categoria: "seguridad",
    etiqueta: "Longitud mínima de contraseña",
    tipo: "entero",
    unidad: "caracteres",
    defecto: 10,
    min: 10,
    max: 64,
    editablePor: "admin",
    ayuda: "Solo puede subir de 10. Aplica a contraseñas nuevas o cambiadas.",
  },
  {
    clave: "pagos.anticipo_umbral_usd",
    categoria: "pagos",
    etiqueta: "Pedir anticipo a partir de",
    tipo: "numero",
    unidad: "USD (total de la reserva)",
    defecto: 1000,
    min: 0,
    max: 1000000,
    editablePor: "admin",
    ayuda:
      "Las reservas con un total igual o mayor se marcan para pedir un anticipo. 0 lo desactiva.",
  },
  {
    clave: "pagos.anticipo_sugerido_pct",
    categoria: "pagos",
    etiqueta: "Anticipo sugerido",
    tipo: "entero",
    unidad: "% del total",
    defecto: 20,
    min: 1,
    max: 100,
    editablePor: "admin",
    ayuda:
      "Solo es la cifra que se propone; quien genera el cobro decide el monto.",
  },
];

const porClave = new Map(DEFINICIONES.map((d) => [d.clave, d]));
export const definicionDe = (clave: string) => porClave.get(clave);

export type ResultadoValidar =
  { ok: true; valor: string } | { ok: false; error: string };

export function validar(def: Definicion, raw: unknown): ResultadoValidar {
  const s = raw === null || raw === undefined ? "" : String(raw).trim();
  if (def.requerido && s === "") return { ok: false, error: "es obligatorio" };

  switch (def.tipo) {
    case "texto":
    case "email": {
      if (s.length > (def.maxLen ?? 200))
        return { ok: false, error: `máximo ${def.maxLen ?? 200} caracteres` };
      if (def.tipo === "email" && s !== "" && !EMAIL_RE.test(s))
        return { ok: false, error: "correo con formato inválido" };
      return { ok: true, valor: def.tipo === "email" ? s.toLowerCase() : s };
    }
    case "url": {
      if (s.length > (def.maxLen ?? 300))
        return { ok: false, error: `máximo ${def.maxLen ?? 300} caracteres` };
      if (
        s !== "" &&
        !/^(https:\/\/|http:\/\/localhost(:\d+)?\/?)\S*$/.test(s)
      ) {
        return { ok: false, error: "debe empezar con https://" };
      }
      return { ok: true, valor: s.replace(/\/+$/, "") };
    }
    case "booleano": {
      const t = s.toLowerCase();
      if (["true", "1", "si", "sí", "on"].includes(t))
        return { ok: true, valor: "true" };
      if (["false", "0", "no", "off", ""].includes(t))
        return { ok: true, valor: "false" };
      return { ok: false, error: "debe ser Sí o No" };
    }
    case "numero":
    case "entero": {
      const n = Number(s);
      if (s === "" || !Number.isFinite(n))
        return { ok: false, error: "debe ser un número" };
      if (def.tipo === "entero" && !Number.isInteger(n))
        return { ok: false, error: "debe ser un número entero" };
      if (def.min !== undefined && n < def.min)
        return { ok: false, error: `mínimo ${def.min}` };
      if (def.max !== undefined && n > def.max)
        return { ok: false, error: `máximo ${def.max}` };
      return { ok: true, valor: String(n) };
    }
  }
}

// ── Caché por instancia del worker ────────────────────────────────────────
// Un middleware (index.ts) y el cron la refrescan cada 30 s. Quien guarda un cambio la invalida al instante.
let cache: Map<string, string> | null = null;
let cargadoEn = 0;
const TTL_MS = 30_000;

export async function asegurarConfig(db: D1Database): Promise<void> {
  if (cache && Date.now() - cargadoEn < TTL_MS) return;
  try {
    const { results } = await db
      .prepare("SELECT clave, valor FROM configuracion")
      .all<{ clave: string; valor: string }>();
    cache = new Map(results.map((r) => [r.clave, r.valor]));
  } catch (e) {
    // Sin la tabla (migración pendiente) o con la base caída: se usan los valores por defecto.
    console.error("config:", e);
    if (!cache) cache = new Map();
  }
  cargadoEn = Date.now();
}

export function invalidarConfig(): void {
  cache = null;
  cargadoEn = 0;
}

export function cfgTexto(clave: string): string {
  const guardado = cache?.get(clave);
  if (guardado !== undefined) return guardado;
  const d = porClave.get(clave);
  return d ? String(d.defecto) : "";
}

export function cfgNum(clave: string): number {
  const n = Number(cfgTexto(clave));
  if (Number.isFinite(n)) return n;
  return Number(porClave.get(clave)?.defecto ?? 0);
}

export const cfgBool = (clave: string): boolean => cfgTexto(clave) === "true";
