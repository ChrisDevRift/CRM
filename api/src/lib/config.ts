// api/src/lib/config.ts
// Configuración del CRM. El CATÁLOGO vive aquí (qué ajustes existen, su tipo, rango, valor por
// defecto y quién los edita); la base solo guarda lo que alguien cambió. Cada fase nueva agrega
// aquí sus ajustes y el código los lee con cfgTexto() / cfgNum() / cfgBool().

export const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export type CategoriaId =
  | "negocio"
  | "notificaciones"
  | "comentarios"
  | "estado"
  | "telegram"
  | "moneda"
  | "precios"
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
        "Regla del negocio: MXN = USD × tasa, y CAD = MXN ÷ tasa. Se usa para cobrar en el sitio, en los productos y en los totales del CRM. " +
        "No cambia reservas ya hechas. Un cambio tarda uno o dos minutos en verse en el sitio.",
    },
    {
      id: "precios",
      nombre: "Precios del sitio",
      ayuda:
        "Aumentos sobre la lista de precios. Se usan al cotizar en el sitio y en el CRM; no cambian reservas ya hechas. " +
        "Un cambio tarda uno o dos minutos en verse en el sitio.",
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
      ayuda: "Estos ajustes los cambia solo el superadministrador.",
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
  tipo:
    "texto" | "email" | "numero" | "entero" | "booleano" | "url" | "recargos";
  unidad?: string;
  defecto: string | number;
  min?: number;
  max?: number;
  maxLen?: number;
  requerido?: boolean;
  /**
   * 'admin': solo los administradores, aunque otro usuario tenga config.editar.
   * 'superadmin': acceso, destino de los correos, enlaces a clientes y dinero.
   */
  editablePor: "superadmin" | "admin" | "config.editar";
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
    editablePor: "superadmin",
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
    editablePor: "superadmin",
    ayuda: "Si el cliente responde el correo, la respuesta llega aquí.",
  },
  {
    clave: "notificaciones.correo_interno",
    categoria: "notificaciones",
    etiqueta: "Correo para avisos internos",
    tipo: "email",
    defecto: "",
    maxLen: 120,
    editablePor: "superadmin",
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
    editablePor: "superadmin",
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
    editablePor: "superadmin",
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
    editablePor: "superadmin",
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
    min: 10,
    max: 40,
    editablePor: "superadmin",
    ayuda: "Más alto = se cobra más en pesos.",
  },
  {
    clave: "moneda.mxn_por_cad",
    categoria: "moneda",
    etiqueta: "MXN por cada CAD",
    tipo: "numero",
    defecto: 11.5,
    min: 7,
    max: 30,
    editablePor: "superadmin",
    ayuda:
      "El CAD se calcula como MXN ÷ esta tasa, así que va al revés: más alto = se cobra menos en dólares canadienses.",
  },
  // Los valores por defecto deben ser los mismos que PRECIOS_DEFECTO en worker-con-crm.js
  {
    clave: "precios.premium_pct",
    categoria: "precios",
    etiqueta: "Aumento de la tarifa Premium",
    tipo: "numero",
    unidad: "% sobre Economy",
    defecto: 15,
    min: 0,
    max: 100,
    editablePor: "superadmin",
    ayuda: "0 quita la tarifa Premium del sitio: solo se podrá reservar Economy.",
  },
  {
    clave: "precios.recargos_fechas",
    categoria: "precios",
    etiqueta: "Aumentos por fecha del servicio",
    tipo: "recargos",
    defecto: '[{"desde":"2026-12-31","hasta":"2027-01-01","pct":10}]',
    editablePor: "superadmin",
    ayuda:
      "Incluye el primer y el último día. Se aplica por separado a la ida y al regreso, antes del aumento Premium y del cupón. Si dos periodos coinciden, se usa el mayor.",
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
    editablePor: "superadmin",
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
    editablePor: "superadmin",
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
    editablePor: "superadmin",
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
    editablePor: "superadmin",
    ayuda: "Solo puede subir de 10. Aplica a contraseñas nuevas o cambiadas.",
  },
  {
    clave: "seguridad.max_admins",
    categoria: "seguridad",
    etiqueta: "Máximo de administradores",
    tipo: "entero",
    unidad: "cuentas",
    defecto: 4,
    min: 1,
    max: 20,
    editablePor: "superadmin",
    ayuda:
      "Cuenta al superadministrador y a los administradores desactivados. Bajarlo no quita a los que ya existen.",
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

export type Recargo = { desde: string; hasta: string; pct: number };
const MAX_RECARGOS = 50;
const esFecha = (f: unknown): f is string => {
  if (typeof f !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(f)) return false;
  const d = new Date(`${f}T00:00:00Z`);
  return !isNaN(d.getTime()) && d.toISOString().startsWith(f); // rechaza 2026-02-30
};

function validarRecargos(s: string): ResultadoValidar {
  let lista: unknown;
  try {
    lista = JSON.parse(s || "[]");
  } catch {
    return { ok: false, error: "formato inválido" };
  }
  if (!Array.isArray(lista)) return { ok: false, error: "formato inválido" };
  if (lista.length > MAX_RECARGOS)
    return { ok: false, error: `máximo ${MAX_RECARGOS} periodos` };
  const limpios: Recargo[] = [];
  for (const [i, r] of lista.entries()) {
    const n = `periodo ${i + 1}`;
    if (!esFecha(r?.desde) || !esFecha(r?.hasta))
      return { ok: false, error: `${n}: faltan las fechas o no son válidas` };
    if (r.hasta < r.desde)
      return { ok: false, error: `${n}: la fecha final es anterior a la inicial` };
    const pct = Number(r.pct);
    if (!(pct > 0 && pct <= 100))
      return { ok: false, error: `${n}: el aumento debe ser mayor que 0 y hasta 100 %` };
    limpios.push({ desde: r.desde, hasta: r.hasta, pct });
  }
  limpios.sort((a, b) => a.desde.localeCompare(b.desde));
  return { ok: true, valor: JSON.stringify(limpios) };
}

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
    case "recargos":
      return validarRecargos(s);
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

// CAD por USD que resulta de las dos tasas. El worker rechaza lo que se salga de este rango (mismo que TC_RANGO allá).
const CAD_POR_USD = { min: 1, max: 2.5 };

/** Revisa las dos tasas juntas: cada una puede ser válida y aun así dar un CAD absurdo. null = todo bien. */
export function errorTipoCambio(
  valor: (clave: string) => string | undefined,
): string | null {
  const n = (clave: string) =>
    Number(valor(clave) ?? porClave.get(clave)!.defecto);
  const cad = n("moneda.mxn_por_usd") / n("moneda.mxn_por_cad");
  if (cad >= CAD_POR_USD.min && cad <= CAD_POR_USD.max) return null;
  return `Tipo de cambio: con esas tasas 1 USD serían ${Math.round(cad * 100) / 100} CAD. Revisa las dos.`;
}

/**
 * Tipo de cambio y aumentos de precio para el worker de pagos. Lee la base directamente y lanza si falla: con la caché de abajo,
 * una base caída devolvería los valores por defecto como si fueran los del administrador.
 */
export async function leerAjustesPrecio(db: D1Database): Promise<{
  tc_mxn: number; // MXN por USD
  tc_cad: number; // CAD por USD
  premium_pct: number;
  recargos: Recargo[];
}> {
  const { results } = await db
    .prepare("SELECT clave, valor FROM configuracion WHERE clave LIKE 'precios.%' OR clave LIKE 'moneda.%'")
    .all<{ clave: string; valor: string }>();
  const guardados = new Map(results.map((r) => [r.clave, r.valor]));
  const leer = (clave: string) => {
    const def = porClave.get(clave)!;
    const v = validar(def, guardados.get(clave) ?? def.defecto);
    if (!v.ok) throw new Error(`${clave}: ${v.error}`);
    return v.valor;
  };
  const mxn = Number(leer("moneda.mxn_por_usd"));
  return {
    tc_mxn: mxn,
    tc_cad: mxn / Number(leer("moneda.mxn_por_cad")),
    premium_pct: Number(leer("precios.premium_pct")),
    recargos: JSON.parse(leer("precios.recargos_fechas")) as Recargo[],
  };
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
