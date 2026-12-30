/**
 * ══════════════════════════════════════════════════════════════════
 *  Cloudflare Worker — Luxury Transfers Riviera  ·  v2 (robusto) + Multi-stop  + CRM
 *
 *  Misma lógica y mismas respuestas que antes. Lo nuevo es SOLO registro:
 *  si algo falla, queda guardado en KV, avisa por Telegram y se reintenta.
 *
 *  RUTAS
 *    POST /process-payment   Stripe (+ PayPal si está habilitado)
 *    POST /webhook           PayPal (se ignora si PayPal está deshabilitado)
 *    POST /stripe-webhook    Respaldo de Stripe
 *    POST /send-to-sheet     Registro de reservas/cotizaciones → Apps Script
 *    POST /validate-coupon · /check-payment · /calculate-price
 *    GET  /config · GET / · GET /health
 *    GET  /failed-bookings   (admin)  reservas que fallaron definitivamente
 *    GET  /booking-status?code=LTR-XXXX   (admin)  qué pasó con un código
 *    GET  /audit             (admin)  pendientes, fallidas, rechazadas, orígenes
 *    CRON /5 * * * *        reintenta pendientes y concilia pagos de PayPal
 *  VARIABLES (Settings → Variables y secretos)
 *    Existentes: STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET, PRICE_SECRET,
 *      SCRIPT_TOKEN, APPS_SCRIPT_URL, TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID,
 *      VALID_COUPONS, TIPO_CAMBIO_MXN, TIPO_CAMBIO_CAD,
 *      PAYPAL_CLIENT_ID, PAYPAL_SECRET, PAYPAL_WEBHOOK_ID
 *    Nuevas (todas opcionales):
 *      ADMIN_TOKEN            token para rutas admin (si falta, usa SCRIPT_TOKEN)
 *      EXTRA_ALLOWED_ORIGINS  orígenes extra permitidos, separados por coma (solo en PRUEBAS)
 *      ENV_LABEL              etiqueta opcional (p. ej. TEST) que se antepone a cada aviso de Telegram
 *      PAYPAL_ENABLED         "false" para apagar PayPal sin borrar su código
 *      PAYPAL_BASE_URL        por defecto https://api-m.paypal.com (producción)
 *    KV (bindings): RATE_LIMIT_KV, FAILED_BOOKINGS_KV
 *    TIPO_CAMBIO_MXN, TIPO_CAMBIO_CAD, PREMIUM_PCT y RECARGOS_FECHAS se configuran en el CRM (Configuración →
 *      Tipo de cambio y Precios del sitio). Estas variables ya son opcionales: solo se usan si el CRM no responde y nunca se han podido leer sus valores.
 *    Recargos: RECARGOS_FECHAS = [{"desde":"2026-12-31","hasta":"2027-01-01","pct":10}] (por fecha del servicio)
 *    Tarifas: PREMIUM_PCT = % que se suma al precio de lista para la tarifa Premium (ej. 15).
 *      Con 0 solo existe Economy y el Worker rechaza "premium".
 *    CRM (opcionales): CRM_API_URL, CRM_API_TOKEN, binding CRM_SERVICE,
 *      CRM_MULTI_MODE = split (por defecto: un registro por tramo, código -1, -2…) | single (un registro con "tramos")
 *
 *  LLAVES EN FAILED_BOOKINGS_KV
 *    pending:<V|C>:<código>   reserva recibida y aún no confirmada por Apps Script
 *    sent:<V|C>:<código>      ya registrada (antiduplicados, 48 h)
 *    failed:<ts>:<código>     falló definitivamente (90 días) → registrar a mano
 *    rejected:<ts>:<código>   rechazada por validación / límite (30 días)
 *    paid:paypal:<código>     pago PayPal recibido, pendiente de conciliar
 *    cors:<origen>            origen no permitido que intentó llamar (7 días)
 *    alert:*                  marcas para no repetir alertas
 *    avisocrm:<ts>:<clave>    alerta pendiente de entregar al bot de Telegram del CRM (2 días)
 *    crmprecios               último tipo de cambio y aumentos leídos del CRM (respaldo si no responde)
 *    crmprecios_falla         desde cuándo no se pueden leer del CRM (1 h)
 *    pdfcrm:<ts>:<código>     voucher pendiente de entregar al bot de Telegram del CRM (2 días)
 *  V = venta · C = cotización (así una cotización ya no bloquea a la venta)
 * ══════════════════════════════════════════════════════════════════
 */

// >>>>>>>>>> INICIO BLOQUE TARIFAS
// >>>>>>>>>> original completo (const _z = ... y const TARIFAS_MATRIZ_USD = {...};)
const _z = (sedan, van, luxVip, sprinter, familyVan) => ({
  sedan,
  van,
  luxVip,
  sprinter,
  familyVan,
});
const TARIFAS_MATRIZ_USD = {
  "AEROPUERTO CANCUN": {
    "ZONA HOTELERA DE CANCUN": _z(42,52,110,101,73),
    "CENTRO DE CANCUN":        _z(42,52,110,101,73),
    "COSTA MUJERES":           _z(66,75,134,125,100),
    "PLAYA MUJERES":           _z(65,73,138,128,101),
    "PUERTO JUAREZ":           _z(52,61,120,110,83),
    "PLAYA PARAISO":           _z(68,79,142,134,106),
    "PUERTO MORELOS":          _z(55,65,120,110,87),
    "PLAYA DEL CARMEN":        _z(79,87,165,156,120),
    "PUERTO AVENTURAS":        _z(92,101,183,175,138),
    "AKUMAL":                  _z(106,120,216,207,162),
    "CENTRO DE TULUM":         _z(128,142,252,238,189),
    "ZONA HOTELERA DE TULUM":  _z(142,156,281,266,207),
    "FELIPE CARRILLO PUERTO":  _z(468,478,1258,1116,515),
    "MAHAHUAL":                _z(571,581,1200,1116,618),
    "BACALAR":                 _z(571,581,1200,1116,618),
    "CHETUMAL":                _z(577,587,1250,1116,624),
    "HOLBOX":                  _z(391,402,886,970,441),
    "VALLADOLID":              _z(366,376,1056,750,416),
    "MERIDA":                  _z(571,581,1150,1027,618),
    "AEROPUERTO CANCUN":       _z(42,52,110,101,73),
    "AEROPUERTO TULUM":        _z(221,230,337,374,259),
  },
  "AEROPUERTO TULUM": {
    "ZONA HOTELERA DE CANCUN": _z(210,228,409,386,302),
    "CENTRO DE CANCUN":        _z(217,232,416,392,311),
    "COSTA MUJERES":           _z(237,250,451,438,337),
    "PLAYA MUJERES":           _z(193,206,368,357,274),
    "PUERTO JUAREZ":           _z(181,193,344,333,258),
    "PLAYA PARAISO":           _z(169,181,330,315,242),
    "PUERTO MORELOS":          _z(186,201,362,347,267),
    "PLAYA DEL CARMEN":        _z(148,161,297,283,216),
    "PUERTO AVENTURAS":        _z(128,141,262,250,186),
    "AKUMAL":                  _z(116,128,242,229,176),
    "CENTRO DE TULUM":         _z(89,105,199,186,141),
    "ZONA HOTELERA DE TULUM":  _z(105,117,221,205,163),
    "FELIPE CARRILLO PUERTO":  _z(121,193,223,240,226),
    "MAHAHUAL":                _z(350,415,650,618,445),
    "BACALAR":                 _z(350,415,650,618,445),
    "CHETUMAL":                _z(450,515,950,918,545),
    "HOLBOX":                  _z(519,584,1050,950,614),
    "VALLADOLID":              _z(366,376,1056,750,416),
    "MERIDA":                  _z(638,645,1100,1025,675),
    "AEROPUERTO CANCUN":       _z(254,265,388,430,298),
    "AEROPUERTO TULUM":        _z(61,76,161,148,106),
  },
  "CENTRO DE CANCUN": {
    "ZONA HOTELERA DE CANCUN": _z(42,52,110,101,73),
    "CENTRO DE CANCUN":        _z(42,52,110,101,73),
    "COSTA MUJERES":           _z(55,63,116,109,84),
    "PLAYA MUJERES":           _z(52,61,120,110,83),
    "PUERTO JUAREZ":           _z(42,52,110,101,73),
    "PLAYA PARAISO":           _z(83,92,165,156,120),
    "PUERTO MORELOS":          _z(68,79,142,134,107),
    "PLAYA DEL CARMEN":        _z(92,101,183,175,138),
    "PUERTO AVENTURAS":        _z(107,120,217,207,162),
    "AKUMAL":                  _z(120,134,230,220,175),
    "CENTRO DE TULUM":         _z(142,156,281,266,207),
    "ZONA HOTELERA DE TULUM":  _z(156,171,308,294,220),
    "FELIPE CARRILLO PUERTO":  _z(535,540,1258,1116,572),
    "MAHAHUAL":                _z(638,643,1150,1116,675),
    "BACALAR":                 _z(638,643,1150,1116,675),
    "CHETUMAL":                _z(644,649,1150,1116,681),
    "HOLBOX":                  _z(399,402,886,970,441),
    "VALLADOLID":              _z(381,386,1056,750,418),
    "MERIDA":                  _z(638,645,1100,1025,675),
    "AEROPUERTO CANCUN":       _z(42,52,110,101,73),
    "AEROPUERTO TULUM":        _z(217,232,416,392,311),
  },
  "ZONA HOTELERA DE CANCUN": {
    "ZONA HOTELERA DE CANCUN": _z(42,52,110,101,73),
    "CENTRO DE CANCUN":        _z(42,52,110,101,73),
    "COSTA MUJERES":           _z(75,84,142,134,109),
    "PLAYA MUJERES":           _z(73,83,147,138,110),
    "PUERTO JUAREZ":           _z(61,68,128,120,93),
    "PLAYA PARAISO":           _z(73,83,147,138,110),
    "PUERTO MORELOS":          _z(61,68,128,120,93),
    "PLAYA DEL CARMEN":        _z(87,97,175,165,128),
    "PUERTO AVENTURAS":        _z(101,110,194,183,148),
    "AKUMAL":                  _z(116,128,226,216,171),
    "CENTRO DE TULUM":         _z(138,152,262,248,197),
    "ZONA HOTELERA DE TULUM":  _z(152,165,289,275,216),
    "FELIPE CARRILLO PUERTO":  _z(535,540,1258,1116,572),
    "MAHAHUAL":                _z(638,643,1150,1116,675),
    "BACALAR":                 _z(638,643,1150,1116,675),
    "CHETUMAL":                _z(644,649,1150,1116,681),
    "HOLBOX":                  _z(391,402,886,970,441),
    "VALLADOLID":              _z(381,386,1056,750,418),
    "MERIDA":                  _z(638,645,1100,1025,675),
    "AEROPUERTO CANCUN":       _z(42,52,110,101,73),
    "AEROPUERTO TULUM":        _z(254,265,388,430,298),
  },
  "PLAYA MUJERES": {
    "ZONA HOTELERA DE CANCUN": _z(73,83,147,138,110),
    "CENTRO DE CANCUN":        _z(52,61,120,110,83),
    "COSTA MUJERES":           _z(42,52,110,101,73),
    "PLAYA MUJERES":           _z(46,57,121,111,80),
    "PUERTO JUAREZ":           _z(56,67,121,111,87),
    "PLAYA PARAISO":           _z(128,141,253,242,188),
    "PUERTO MORELOS":          _z(111,128,222,213,167),
    "PLAYA DEL CARMEN":        _z(147,156,277,268,208),
    "PUERTO AVENTURAS":        _z(167,178,309,298,232),
    "AKUMAL":                  _z(182,193,343,334,257),
    "CENTRO DE TULUM":         _z(178,193,334,323,253),
    "ZONA HOTELERA DE TULUM":  _z(182,193,334,323,253),
    "FELIPE CARRILLO PUERTO":  _z(520,545,1280,1160,560),
    "MAHAHUAL":                _z(620,645,1240,1190,675),
    "BACALAR":                 _z(620,645,1240,1190,675),
    "CHETUMAL":                _z(644,660,1270,1220,690),
    "HOLBOX":                  _z(410,440,1056,1000,460),
    "VALLADOLID":              _z(395,410,1090,1020,440),
    "MERIDA":                  _z(600,645,1180,1060,675),
    "AEROPUERTO CANCUN":       _z(65,73,138,128,101),
    "AEROPUERTO TULUM":        _z(193,206,368,357,274),
  },
  "COSTA MUJERES": {
    "ZONA HOTELERA DE CANCUN": _z(75,84,142,134,109),
    "CENTRO DE CANCUN":        _z(55,63,116,109,84),
    "COSTA MUJERES":           _z(46,57,121,111,80),
    "PLAYA MUJERES":           _z(46,57,121,111,80),
    "PUERTO JUAREZ":           _z(67,75,135,128,101),
    "PLAYA PARAISO":           _z(135,152,273,262,201),
    "PUERTO MORELOS":          _z(121,135,242,232,182),
    "PLAYA DEL CARMEN":        _z(156,167,298,288,222),
    "PUERTO AVENTURAS":        _z(178,188,329,318,249),
    "AKUMAL":                  _z(193,201,363,353,273),
    "CENTRO DE TULUM":         _z(188,201,353,343,268),
    "ZONA HOTELERA DE TULUM":  _z(193,201,353,343,268),
    "FELIPE CARRILLO PUERTO":  _z(550,570,1290,1200,592),
    "MAHAHUAL":                _z(638,670,1280,1250,690),
    "BACALAR":                 _z(638,670,1280,1250,690),
    "CHETUMAL":                _z(660,690,1300,1280,720),
    "HOLBOX":                  _z(420,460,1100,1050,480),
    "VALLADOLID":              _z(410,440,1200,1100,465),
    "MERIDA":                  _z(638,645,1250,1150,675),
    "AEROPUERTO CANCUN":       _z(66,75,134,125,100),
    "AEROPUERTO TULUM":        _z(237,250,451,438,337),
  },
  "PUERTO JUAREZ": {
    "ZONA HOTELERA DE CANCUN": _z(61,68,128,120,93),
    "CENTRO DE CANCUN":        _z(42,52,110,101,73),
    "COSTA MUJERES":           _z(67,75,135,128,101),
    "PLAYA MUJERES":           _z(56,67,121,111,87),
    "PUERTO JUAREZ":           _z(46,57,111,101,80),
    "PLAYA PARAISO":           _z(111,121,222,213,162),
    "PUERTO MORELOS":          _z(96,107,193,182,141),
    "PLAYA DEL CARMEN":        _z(135,147,257,249,193),
    "PUERTO AVENTURAS":        _z(156,167,288,277,217),
    "AKUMAL":                  _z(172,182,323,314,242),
    "CENTRO DE TULUM":         _z(162,178,309,299,232),
    "ZONA HOTELERA DE TULUM":  _z(172,182,314,303,238),
    "FELIPE CARRILLO PUERTO":  _z(500,520,1270,1150,540),
    "MAHAHUAL":                _z(600,610,1220,1170,630),
    "BACALAR":                 _z(600,610,1220,1170,630),
    "CHETUMAL":                _z(620,630,1250,1190,650),
    "HOLBOX":                  _z(400,420,920,980,450),
    "VALLADOLID":              _z(381,386,1080,950,420),
    "MERIDA":                  _z(585,600,1170,1050,620),
    "AEROPUERTO CANCUN":       _z(52,61,120,110,83),
    "AEROPUERTO TULUM":        _z(181,193,344,333,258),
  },
  "PUERTO MORELOS": {
    "ZONA HOTELERA DE CANCUN": _z(61,68,128,120,93),
    "CENTRO DE CANCUN":        _z(68,79,142,134,107),
    "COSTA MUJERES":           _z(110,123,220,211,165),
    "PLAYA MUJERES":           _z(111,128,222,213,167),
    "PUERTO JUAREZ":           _z(96,107,193,182,141),
    "PLAYA PARAISO":           _z(61,72,132,121,96),
    "PUERTO MORELOS":          _z(46,57,111,101,80),
    "PLAYA DEL CARMEN":        _z(75,87,162,152,117),
    "PUERTO AVENTURAS":        _z(101,111,201,193,152),
    "AKUMAL":                  _z(121,135,242,232,182),
    "CENTRO DE TULUM":         _z(132,147,262,253,197),
    "ZONA HOTELERA DE TULUM":  _z(156,167,288,277,217),
    "FELIPE CARRILLO PUERTO":  _z(420,450,1050,1000,470),
    "MAHAHUAL":                _z(525,530,1150,1050,580),
    "BACALAR":                 _z(525,530,1150,1050,580),
    "CHETUMAL":                _z(565,580,1200,1100,600),
    "HOLBOX":                  _z(420,440,830,900,450),
    "VALLADOLID":              _z(420,430,1130,990,480),
    "MERIDA":                  _z(740,790,1250,1200,800),
    "AEROPUERTO CANCUN":       _z(55,65,120,110,87),
    "AEROPUERTO TULUM":        _z(186,201,362,347,267),
  },
  "PLAYA PARAISO": {
    "ZONA HOTELERA DE CANCUN": _z(73,83,147,138,110),
    "CENTRO DE CANCUN":        _z(83,92,165,156,120),
    "COSTA MUJERES":           _z(135,152,273,262,201),
    "PLAYA MUJERES":           _z(128,141,253,242,188),
    "PUERTO JUAREZ":           _z(111,121,222,213,162),
    "PLAYA PARAISO":           _z(59,73,142,131,104),
    "PUERTO MORELOS":          _z(61,72,132,121,96),
    "PLAYA DEL CARMEN":        _z(75,87,162,152,117),
    "PUERTO AVENTURAS":        _z(91,101,188,178,135),
    "AKUMAL":                  _z(107,121,222,213,162),
    "CENTRO DE TULUM":         _z(111,128,232,222,172),
    "ZONA HOTELERA DE TULUM":  _z(141,152,262,253,197),
    "FELIPE CARRILLO PUERTO":  _z(360,370,720,680,420),
    "MAHAHUAL":                _z(500,510,800,750,560),
    "BACALAR":                 _z(500,510,800,750,560),
    "CHETUMAL":                _z(525,575,1025,990,595),
    "HOLBOX":                  _z(430,450,850,820,470),
    "VALLADOLID":              _z(400,420,1120,980,470),
    "MERIDA":                  _z(735,780,1230,1190,790),
    "AEROPUERTO CANCUN":       _z(68,79,142,134,106),
    "AEROPUERTO TULUM":        _z(169,181,330,315,242),
  },
  "PLAYA DEL CARMEN": {
    "ZONA HOTELERA DE CANCUN": _z(87,97,175,165,128),
    "CENTRO DE CANCUN":        _z(92,101,183,175,138),
    "COSTA MUJERES":           _z(156,167,298,288,222),
    "PLAYA MUJERES":           _z(147,156,277,268,208),
    "PUERTO JUAREZ":           _z(135,147,257,249,193),
    "PLAYA PARAISO":           _z(75,87,162,152,117),
    "PUERTO MORELOS":          _z(75,87,162,152,117),
    "PLAYA DEL CARMEN":        _z(46,57,121,111,80),
    "PUERTO AVENTURAS":        _z(61,72,135,128,96),
    "AKUMAL":                  _z(75,87,162,152,117),
    "CENTRO DE TULUM":         _z(91,107,201,193,147),
    "ZONA HOTELERA DE TULUM":  _z(128,135,238,228,178),
    "FELIPE CARRILLO PUERTO":  _z(340,350,710,670,410),
    "MAHAHUAL":                _z(470,495,760,710,525),
    "BACALAR":                 _z(470,495,760,710,525),
    "CHETUMAL":                _z(510,570,1000,970,590),
    "HOLBOX":                  _z(450,470,900,850,490),
    "VALLADOLID":              _z(395,410,1100,960,460),
    "MERIDA":                  _z(730,770,1220,1180,785),
    "AEROPUERTO CANCUN":       _z(79,87,165,156,120),
    "AEROPUERTO TULUM":        _z(148,161,297,283,216),
  },
  "PUERTO AVENTURAS": {
    "ZONA HOTELERA DE CANCUN": _z(101,110,194,183,148),
    "CENTRO DE CANCUN":        _z(107,120,217,207,162),
    "COSTA MUJERES":           _z(178,188,329,318,249),
    "PLAYA MUJERES":           _z(167,178,309,298,232),
    "PUERTO JUAREZ":           _z(156,167,288,277,217),
    "PLAYA PARAISO":           _z(91,101,188,178,135),
    "PUERTO MORELOS":          _z(101,111,201,193,152),
    "PLAYA DEL CARMEN":        _z(61,72,135,128,96),
    "PUERTO AVENTURAS":        _z(46,57,121,111,80),
    "AKUMAL":                  _z(67,75,147,135,101),
    "CENTRO DE TULUM":         _z(72,87,172,162,121),
    "ZONA HOTELERA DE TULUM":  _z(111,121,213,201,156),
    "FELIPE CARRILLO PUERTO":  _z(290,330,700,650,400),
    "MAHAHUAL":                _z(450,490,750,700,520),
    "BACALAR":                 _z(450,490,750,700,520),
    "CHETUMAL":                _z(495,560,980,950,570),
    "HOLBOX":                  _z(470,500,950,890,510),
    "VALLADOLID":              _z(390,400,1080,950,450),
    "MERIDA":                  _z(720,760,1200,1150,780),
    "AEROPUERTO CANCUN":       _z(92,101,183,175,138),
    "AEROPUERTO TULUM":        _z(128,141,262,250,186),
  },
  "AKUMAL": {
    "ZONA HOTELERA DE CANCUN": _z(116,128,226,216,171),
    "CENTRO DE CANCUN":        _z(120,134,230,220,175),
    "COSTA MUJERES":           _z(193,201,363,353,273),
    "PLAYA MUJERES":           _z(182,193,343,334,257),
    "PUERTO JUAREZ":           _z(172,182,323,314,242),
    "PLAYA PARAISO":           _z(107,121,222,213,162),
    "PUERTO MORELOS":          _z(121,135,242,232,182),
    "PLAYA DEL CARMEN":        _z(75,87,162,152,117),
    "PUERTO AVENTURAS":        _z(67,75,147,135,101),
    "AKUMAL":                  _z(46,57,121,111,80),
    "CENTRO DE TULUM":         _z(51,61,132,121,91),
    "ZONA HOTELERA DE TULUM":  _z(96,107,197,188,141),
    "FELIPE CARRILLO PUERTO":  _z(258,278,700,650,310),
    "MAHAHUAL":                _z(420,485,700,659,515),
    "BACALAR":                 _z(420,485,700,659,515),
    "CHETUMAL":                _z(485,555,1000,975,585),
    "HOLBOX":                  _z(480,518,1000,908,548),
    "VALLADOLID":              _z(375,385,1070,940,440),
    "MERIDA":                  _z(650,655,1150,1100,685),
    "AEROPUERTO CANCUN":       _z(106,120,216,207,162),
    "AEROPUERTO TULUM":        _z(116,128,242,229,176),
  },
  "CENTRO DE TULUM": {
    "ZONA HOTELERA DE CANCUN": _z(138,152,262,248,197),
    "CENTRO DE CANCUN":        _z(142,156,281,266,207),
    "COSTA MUJERES":           _z(188,201,353,343,268),
    "PLAYA MUJERES":           _z(178,193,334,323,253),
    "PUERTO JUAREZ":           _z(162,178,309,299,232),
    "PLAYA PARAISO":           _z(111,128,232,222,172),
    "PUERTO MORELOS":          _z(132,147,262,253,197),
    "PLAYA DEL CARMEN":        _z(91,107,201,193,147),
    "PUERTO AVENTURAS":        _z(72,87,172,162,121),
    "AKUMAL":                  _z(51,61,132,121,91),
    "CENTRO DE TULUM":         _z(46,57,121,111,80),
    "ZONA HOTELERA DE TULUM":  _z(46,56,121,111,80),
    "FELIPE CARRILLO PUERTO":  _z(100,165,203,218,195),
    "MAHAHUAL":                _z(400,465,650,618,495),
    "BACALAR":                 _z(400,465,650,618,495),
    "CHETUMAL":                _z(450,515,950,918,545),
    "HOLBOX":                  _z(490,555,1050,950,585),
    "VALLADOLID":              _z(345,355,1045,940,405),
    "MERIDA":                  _z(638,645,1100,1025,675),
    "AEROPUERTO CANCUN":       _z(128,142,252,238,189),
    "AEROPUERTO TULUM":        _z(89,105,199,186,141),
  },
  "ZONA HOTELERA DE TULUM": {
    "ZONA HOTELERA DE CANCUN": _z(152,165,289,275,216),
    "CENTRO DE CANCUN":        _z(156,171,308,294,220),
    "COSTA MUJERES":           _z(193,201,353,343,268),
    "PLAYA MUJERES":           _z(182,193,334,323,253),
    "PUERTO JUAREZ":           _z(172,182,314,303,238),
    "PLAYA PARAISO":           _z(141,152,262,253,197),
    "PUERTO MORELOS":          _z(156,167,288,277,217),
    "PLAYA DEL CARMEN":        _z(128,135,238,228,178),
    "PUERTO AVENTURAS":        _z(111,121,213,201,156),
    "AKUMAL":                  _z(96,107,197,188,141),
    "CENTRO DE TULUM":         _z(46,56,121,111,80),
    "ZONA HOTELERA DE TULUM":  _z(46,57,121,111,80),
    "FELIPE CARRILLO PUERTO":  _z(126,191,245,269,221),
    "MAHAHUAL":                _z(410,475,650,618,505),
    "BACALAR":                 _z(410,475,650,618,505),
    "CHETUMAL":                _z(476,541,992,969,571),
    "HOLBOX":                  _z(516,581,1092,1000,611),
    "VALLADOLID":              _z(355,366,1045,940,416),
    "MERIDA":                  _z(640,645,1100,1025,675),
    "AEROPUERTO CANCUN":       _z(142,156,281,266,207),
    "AEROPUERTO TULUM":        _z(105,117,221,205,163),
  },
  "FELIPE CARRILLO PUERTO": {
    "ZONA HOTELERA DE CANCUN": _z(535,540,1258,1116,572),
    "CENTRO DE CANCUN":        _z(535,540,1258,1116,572),
    "COSTA MUJERES":           _z(550,570,1290,1200,592),
    "PLAYA MUJERES":           _z(520,545,1280,1160,560),
    "PUERTO JUAREZ":           _z(500,520,1270,1150,540),
    "PLAYA PARAISO":           _z(360,370,720,680,420),
    "PUERTO MORELOS":          _z(420,450,1050,1000,470),
    "PLAYA DEL CARMEN":        _z(340,350,710,670,410),
    "PUERTO AVENTURAS":        _z(290,330,700,650,400),
    "AKUMAL":                  _z(258,278,700,650,310),
    "CENTRO DE TULUM":         _z(100,165,203,218,195),
    "ZONA HOTELERA DE TULUM":  _z(126,191,245,269,221),
    "AEROPUERTO CANCUN":       _z(468,478,1258,1116,515),
    "AEROPUERTO TULUM":        _z(110,175,203,218,205),
  },
  "HOLBOX": {
    "ZONA HOTELERA DE CANCUN": _z(391,402,886,970,441),
    "CENTRO DE CANCUN":        _z(399,402,886,970,441),
    "COSTA MUJERES":           _z(420,460,1100,1050,480),
    "PLAYA MUJERES":           _z(410,440,1056,1000,460),
    "PUERTO JUAREZ":           _z(400,420,920,980,450),
    "PLAYA PARAISO":           _z(430,450,850,820,470),
    "PUERTO MORELOS":          _z(420,440,830,900,450),
    "PLAYA DEL CARMEN":        _z(450,470,900,850,490),
    "PUERTO AVENTURAS":        _z(470,500,950,890,510),
    "AKUMAL":                  _z(480,518,1000,908,548),
    "CENTRO DE TULUM":         _z(490,555,1050,950,585),
    "ZONA HOTELERA DE TULUM":  _z(516,581,1092,1000,611),
    "AEROPUERTO CANCUN":       _z(391,402,886,970,441),
    "AEROPUERTO TULUM":        _z(519,584,1050,950,614),
  },
  "MAHAHUAL": {
    "ZONA HOTELERA DE CANCUN": _z(638,643,1150,1116,675),
    "CENTRO DE CANCUN":        _z(638,643,1150,1116,675),
    "COSTA MUJERES":           _z(638,670,1280,1250,690),
    "PLAYA MUJERES":           _z(620,645,1240,1190,675),
    "PUERTO JUAREZ":           _z(600,610,1220,1170,630),
    "PLAYA PARAISO":           _z(500,510,800,750,560),
    "PUERTO MORELOS":          _z(525,530,1150,1050,580),
    "PLAYA DEL CARMEN":        _z(470,495,760,710,525),
    "PUERTO AVENTURAS":        _z(450,490,750,700,520),
    "AKUMAL":                  _z(420,485,700,659,515),
    "CENTRO DE TULUM":         _z(400,465,650,618,495),
    "ZONA HOTELERA DE TULUM":  _z(410,475,650,618,505),
    "AEROPUERTO CANCUN":       _z(571,581,1200,1116,618),
    "AEROPUERTO TULUM":        _z(350,415,650,618,445),
  },
  "BACALAR": {
    "ZONA HOTELERA DE CANCUN": _z(638,643,1150,1116,675),
    "CENTRO DE CANCUN":        _z(638,643,1150,1116,675),
    "COSTA MUJERES":           _z(638,670,1280,1250,690),
    "PLAYA MUJERES":           _z(620,645,1240,1190,675),
    "PUERTO JUAREZ":           _z(600,610,1220,1170,630),
    "PLAYA PARAISO":           _z(500,510,800,750,560),
    "PUERTO MORELOS":          _z(525,530,1150,1050,580),
    "PLAYA DEL CARMEN":        _z(470,495,760,710,525),
    "PUERTO AVENTURAS":        _z(450,490,750,700,520),
    "AKUMAL":                  _z(420,485,700,659,515),
    "CENTRO DE TULUM":         _z(400,465,650,618,495),
    "ZONA HOTELERA DE TULUM":  _z(410,475,650,618,505),
    "AEROPUERTO CANCUN":       _z(571,581,1200,1116,618),
    "AEROPUERTO TULUM":        _z(350,415,650,618,445),
  },
  "CHETUMAL": {
    "ZONA HOTELERA DE CANCUN": _z(644,649,1150,1116,681),
    "CENTRO DE CANCUN":        _z(644,649,1150,1116,681),
    "COSTA MUJERES":           _z(660,690,1300,1280,720),
    "PLAYA MUJERES":           _z(644,660,1270,1220,690),
    "PUERTO JUAREZ":           _z(620,630,1250,1190,650),
    "PLAYA PARAISO":           _z(525,575,1025,990,595),
    "PUERTO MORELOS":          _z(565,580,1200,1100,600),
    "PLAYA DEL CARMEN":        _z(510,570,1000,970,590),
    "PUERTO AVENTURAS":        _z(495,560,980,950,570),
    "AKUMAL":                  _z(485,555,1000,975,585),
    "CENTRO DE TULUM":         _z(450,515,950,918,545),
    "ZONA HOTELERA DE TULUM":  _z(476,541,992,969,571),
    "AEROPUERTO CANCUN":       _z(577,587,1250,1116,624),
    "AEROPUERTO TULUM":        _z(450,515,950,918,545),
  },
  "VALLADOLID": {
    "ZONA HOTELERA DE CANCUN": _z(381,386,1056,750,418),
    "CENTRO DE CANCUN":        _z(381,386,1056,750,418),
    "COSTA MUJERES":           _z(410,440,1200,1100,465),
    "PLAYA MUJERES":           _z(395,410,1090,1020,440),
    "PUERTO JUAREZ":           _z(381,386,1080,950,420),
    "PLAYA PARAISO":           _z(400,420,1120,980,470),
    "PUERTO MORELOS":          _z(420,430,1130,990,480),
    "PLAYA DEL CARMEN":        _z(395,410,1100,960,460),
    "PUERTO AVENTURAS":        _z(390,400,1080,950,450),
    "AKUMAL":                  _z(375,385,1070,940,440),
    "CENTRO DE TULUM":         _z(345,355,1045,940,405),
    "ZONA HOTELERA DE TULUM":  _z(355,366,1045,940,416),
    "AEROPUERTO CANCUN":       _z(366,376,1056,750,416),
    "AEROPUERTO TULUM":        _z(366,376,1056,750,416),
  },
  "MERIDA": {
    "ZONA HOTELERA DE CANCUN": _z(638,645,1100,1025,675),
    "CENTRO DE CANCUN":        _z(638,645,1100,1025,675),
    "COSTA MUJERES":           _z(638,645,1250,1150,675),
    "PLAYA MUJERES":           _z(600,645,1180,1060,675),
    "PUERTO JUAREZ":           _z(585,600,1170,1050,620),
    "PLAYA PARAISO":           _z(735,780,1230,1190,790),
    "PUERTO MORELOS":          _z(740,790,1250,1200,800),
    "PLAYA DEL CARMEN":        _z(730,770,1220,1180,785),
    "PUERTO AVENTURAS":        _z(720,760,1200,1150,780),
    "AKUMAL":                  _z(650,655,1150,1100,685),
    "CENTRO DE TULUM":         _z(638,645,1100,1025,675),
    "ZONA HOTELERA DE TULUM":  _z(640,645,1100,1025,675),
    "AEROPUERTO CANCUN":       _z(571,581,1150,1027,618),
    "AEROPUERTO TULUM":        _z(638,645,1100,1025,675),
  },
};
// <<<<<<<<<< FIN BLOQUE TARIFAS

// ── Configuración ───────────────────────────────────────────────────
const PAYPAL_BASE_URL_DEFAULT = "https://api-m.paypal.com";
// ── Tipos (JSDoc) ─────────────────────────────────
/**
 * @typedef {Object} RejectedMeta
 * @property {number} [status]
 * @property {Object<string, unknown>} [body]
 * @property {string} [raw]
 */
// Orígenes permitidos (CORS y URLs de redirección de Stripe/PayPal).
// El código es IDÉNTICO en pruebas y producción: aquí solo va el sitio real.
//
// En el Worker de PRUEBAS, define la variable EXTRA_ALLOWED_ORIGINS (separada por comas), por ejemplo:
//   http://localhost:4321,http://127.0.0.1:4321,http://192.168.1.12:4321,http://192.168.1.2:4321,http://localhost:8788,http://127.0.0.1:8788,http://192.168.68.52:8788
// En PRODUCCIÓN esa variable debe quedar vacía o sin definir.
const DEFAULT_ALLOWED_ORIGINS = [
  "https://luxurytransfersriviera.com.mx",
  "https://www.luxurytransfersriviera.com.mx",
];

// Si es true, una VENTA con nombre/email con formato malo se registra igual
// (email vacío / nombre recortado) en vez de rechazarse y perder una reserva pagada.
const SOFT_VALIDATE_SALES = true;

const PENDING_TTL = 60 * 60 * 24 * 7; // 7 días
const SENT_TTL = 60 * 60 * 24 * 2; // 48 h
const FAILED_TTL = 60 * 60 * 24 * 90; // 90 días
const REJECTED_TTL = 60 * 60 * 24 * 30; // 30 días
const PAID_TTL = 60 * 60 * 24 * 3; // 3 días
// ── CRM (Worker + D1) ──────────────────────────────────────────────
const CRM_TIMEOUT_MS = 8000; // por intento
const CRM_MAX_ATTEMPTS = 10; // ≈ 50 min de reintentos con el cron
const CRM_RETRY_MIN_GAP_MS = 4 * 60 * 1000; // el cron corre cada 5 min
const CRM_CRON_MAX_PER_TICK = 5;

const INLINE_TIMEOUT_MS = 15000; // 1er intento a Apps Script
const INLINE_RETRY_TIMEOUT_MS = 12000; // 2º intento (solo tras fallo rápido)
const INLINE_MAX_BEFORE_RETRY = 6000; // si el 1º tardó más, no hay 2º intento
const CRON_TIMEOUT_MS = 20000;
const CRON_MAX_PER_TICK = 3;
const MAX_TOTAL_ATTEMPTS = 8; // 2 inline + hasta 6 del cron (~30 min)
const PENDING_MIN_AGE_MS = 3 * 60 * 1000;
const RETRY_MIN_GAP_MS = 4 * 60 * 1000;
const MAX_BODY_BYTES = 4 * 1024 * 1024;
const MAX_PDF_CHARS = 1500000; // Apps Script ignora PDFs más grandes
// ── Multi-vehículo (grupos grandes) ─────────────────────────────────
// Misma regla que fleet.js del front: cantidad = ceil(pax / capacidad), todos del mismo tipo.
const VEHICLE_CAPACITY = {
  "CLASSIC SEDAN": 3,
  "LUXURY VIP": 6,
  "COMFORT VAN": 7,
  "FAMILY VAN": 10,
  "GROUP VAN": 13,
};
const MAX_PAX = 999;

// ── Anticipación mínima (hora de Cancún, UTC-5 todo el año) ──────────
// Normal: 1 h. Si se reserva entre la 1:00 y las 4:59 a.m.: 5 h.
const TZ_CUN_MS = 5 * 3600e3;
const ANTICIPACION_NORMAL_MS = 1 * 3600e3;
const ANTICIPACION_NOCHE_MS = 5 * 3600e3;
const NOCHE_DESDE = 1,
  NOCHE_HASTA = 5;
const MAX_VEHICULOS = 334; // 100 pax / 3 (Classic Sedan, el de menor capacidad)
const MAX_STOPS_POR_VEHICULO = 5;
// ── Silla para bebé (todas las tarifas y vehículos) ──
// Precio POR SILLA: sencillo y cada trayecto de Multi-Route $18 USD; viaje redondo $25 USD (ambos trayectos).
// No lleva descuento de cupón (igual que las paradas). Máximo 5 sillas por reserva (por trayecto en multi).
const MAX_SILLAS = 5;
const SILLA_USD_SENCILLO = 18;
const SILLA_USD_REDONDO = 25;
const SILLA_TIPOS = { bebe: "Bebé 0-1", nino: "Niño 1-4", booster: "Booster 4+" };
// ── Multi-stop (varios traslados en UNA reserva y UN pago) ──────────
// Tope de seguridad del Worker. El sitio decide cuántos tramos ofrece (LTR_MULTI_MAX_LEGS en booking-state.js);
// si algún día subes ese número, este tope (10) ya lo soporta.
const MAX_TRAMOS = 40;

// Tope por cobro, en unidades de cada moneda (antes era 10,000 para todas: en MXN solo ≈ $540 USD
// y rechazaba traslados largos como Mérida o un redondo VIP a Tulum).
const MAX_AMOUNT_BY_CURRENCY = { USD: 80000, MXN: 1500000, CAD: 120000 };

// ════════════════════════════════════════════════════════════════════
//  PUNTO DE ENTRADA
// ════════════════════════════════════════════════════════════════════
export default {
  async fetch(request, env, ctx) {
    const cors = _corsHeaders(request, env);
    try {
      return await handleFetch(request, env, ctx, cors);
    } catch (e) {
      _log("unhandled_exception", {
        path: new URL(request.url).pathname,
        error: String((e && e.stack) || e),
      });
      ctx.waitUntil(
        _alertOnce(
          env,
          "alert:worker_exception",
          600,
          `🚨 <b>EXCEPCIÓN NO CONTROLADA EN EL WORKER</b>\n\n📍 Ruta: <code>${_escH(new URL(request.url).pathname)}</code>\n<blockquote>${_escH(String(e).slice(0, 300))}</blockquote>`,
        ),
      );
      return _error(cors, 500, "Internal error");
    }
  },

  async scheduled(event, env, ctx) {
    ctx.waitUntil(
      cronTick(env).catch((e) =>
        _log("cron_error", { error: String((e && e.stack) || e) }),
      ),
    );
  },
};

async function handleFetch(request, env, ctx, corsHeaders) {
  const url = new URL(request.url);

  // WhatsApp: webhook del bot (Meta no manda Origin; valida firma propia)
  if (url.pathname === "/wa-webhook") return handleWaWebhook(request, env, ctx);

  // Origen no permitido (solo registra; el comportamiento CORS no cambia)
  const origin = request.headers.get("Origin") || "";
  if (
    origin &&
    request.method !== "GET" &&
    !_allowedOrigins(env).includes(origin) &&
    url.pathname !== "/webhook" &&
    url.pathname !== "/stripe-webhook"
  ) {
    ctx.waitUntil(_noteBadOrigin(env, request, origin, url.pathname));
  }

  // Preflight CORS
  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: corsHeaders });
  }

  // /config → tipos de cambio
  if (url.pathname === "/config" && request.method === "GET") {
    // premiumPct: 0 = sin tarifa Premium · recargos por fecha (el sitio los aplica igual)
    const { tcMXN, tcCAD, premiumPct, reglas: recargos } = await _ajustesPrecio(env, ctx);
    return new Response(JSON.stringify({ tcMXN, tcCAD, premiumPct, recargos }), {
      status: 200,
      headers: {
        ...corsHeaders,
        ..._securityHeaders,
        "Content-Type": "application/json",
        "Cache-Control": "public, max-age=60", // corto: el admin puede cambiar los aumentos en el CRM
      },
    });
  }

  // Health check (antes capturaba TODOS los GET y tapaba /failed-bookings)
  if (
    request.method === "GET" &&
    (url.pathname === "/" || url.pathname === "/health")
  ) {
    return new Response(
      JSON.stringify({
        status: "ok",
        service: "Luxury Transfers Payments Worker",
      }),
      {
        status: 200,
        headers: {
          ...corsHeaders,
          ..._securityHeaders,
          "Content-Type": "application/json",
        },
      },
    );
  }

  // Límite por IP al PAGAR y al pedir el PRECIO FINAL (cotizar no pasa por aquí: se calcula en el navegador).
  // Frena bots que prueban tarjetas robadas en el checkout ("card testing") sin estorbar a clientes reales.
  if (
    request.method === "POST" &&
    (url.pathname === "/process-payment" || url.pathname === "/calculate-price")
  ) {
    const ipL = request.headers.get("CF-Connecting-IP") || "unknown";
    const pago = url.pathname === "/process-payment";
    const bloq = await _rateLimit(
      env.RATE_LIMIT_KV,
      `${pago ? "pay" : "calc"}:${ipL}`,
      pago ? 10 : 30, // 10 pagos / 30 precios finales…
      600, // …cada 10 minutos por IP
    );
    if (bloq) {
      ctx.waitUntil(_contarBloqueo(env, pago ? "pago" : "precio_final", ipL));
      return _error(corsHeaders, 429, "Too many requests. Try again later.");
    }
  }

  if (url.pathname === "/webhook")
    return handlePayPalWebhook(request, env, ctx);
  if (url.pathname === "/process-payment")
    return handleProcessPayment(request, env, ctx, corsHeaders);
  if (url.pathname === "/validate-coupon")
    return handleValidateCoupon(request, env, corsHeaders);
  if (url.pathname === "/voucher-datos" && request.method === "POST") {
    return handleVoucherDatos(request, env, corsHeaders);
  }
  if (url.pathname === "/stripe/resumen" && request.method === "GET") {
    return handleStripeResumen(request, env);
  }
  if (url.pathname === "/stripe/sesiones" && request.method === "GET") {
    return handleStripeSesiones(request, env);
  }
  if (url.pathname === "/stripe/reembolso" && request.method === "POST") {
    return handleStripeReembolso(request, env);
  }
  if (url.pathname === "/stripe/cobro" && request.method === "POST") {
    return handleStripeCobro(request, env);
  }
  if (url.pathname === "/stripe/enlace") return handleStripeEnlace(request, env, corsHeaders);
  if (url.pathname === "/stripe/enlace/expirar") return handleStripeEnlaceExpirar(request, env, corsHeaders);
  if (url.pathname === "/crm-voucher")
    return handleCrmVoucher(request, env, ctx, corsHeaders);
  if (url.pathname === "/check-payment")
    return handleCheckPayment(request, env, corsHeaders);
  if (url.pathname === "/calculate-price")
    return handleCalculatePrice(request, env, ctx, corsHeaders);
  if (url.pathname === "/send-to-sheet")
    return handleSendToSheet(request, env, ctx, corsHeaders);
  if (url.pathname === "/stripe-webhook")
    return handleStripeWebhook(request, env, ctx);
  if (url.pathname === "/page-coupon")
    return handlePageCoupon(request, env, corsHeaders);

  if (
    url.pathname === "/failed-bookings" ||
    url.pathname === "/booking-status" ||
    url.pathname === "/audit"
  ) {
    return handleAdmin(request, url, env, corsHeaders);
  }

  return new Response(JSON.stringify({ error: "Route not found" }), {
    status: 404,
    headers: {
      ...corsHeaders,
      ..._securityHeaders,
      "Content-Type": "application/json",
    },
  });
}

// ════════════════════════════════════════════════════════════════════
//  /send-to-sheet
// ════════════════════════════════════════════════════════════════════
async function handleSendToSheet(request, env, ctx, corsHeaders) {
  if (request.method !== "POST")
    return _error(corsHeaders, 405, "Method Not Allowed");

  const ip = request.headers.get("CF-Connecting-IP") || "unknown";

  const contentLength = parseInt(
    request.headers.get("Content-Length") || "0",
    10,
  );
  if (contentLength > MAX_BODY_BYTES) {
    ctx.waitUntil(
      _recordRejected(env, request, "body_too_large", { status: 413 }),
    );
    return _error(corsHeaders, 413, "Payload too large");
  }

  // Límite normal: 5 envíos por IP por minuto (igual que antes)
  let limited = await _rateLimit(env.RATE_LIMIT_KV, `sheet:${ip}`, 5, 60);

  let raw = "";
  try {
    raw = await request.text();
  } catch {}
  let body = null;
  try {
    body = JSON.parse(raw);
  } catch {}
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    ctx.waitUntil(
      _recordRejected(env, request, "invalid_json", { status: 400, raw }),
    );
    return _error(corsHeaders, 400, "Invalid JSON");
  }

  const tipo = _tipo(body);
  const esVenta = tipo === "V";

  // Una venta nunca se pierde por el límite de 5/min: tiene un límite aparte, más amplio
  if (limited && esVenta) {
    const limitedSale = await _rateLimit(
      env.RATE_LIMIT_KV,
      `sheetsale:${ip}`,
      15,
      60,
    );
    if (!limitedSale) {
      limited = false;
      _log("rate_limit_bypass_sale", { codigo: _code(body) });
    }
  }
  if (limited) {
    ctx.waitUntil(
      _recordRejected(env, request, "rate_limited", { status: 429, body }),
    );
    ctx.waitUntil(_contarBloqueo(env, "registro_reserva", ip));
    return _error(corsHeaders, 429, "Too many requests. Try again later.");
  }

  // Validación (mismos mensajes y mismo orden que antes)
  const softFixes = [];
  const emailRe = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
  const nombre = (body.nombre || "").toString().trim();
  const codigo = (body.codigo || "").toString().trim();
  const email = (body.email || "").toString().trim();
  let invalid = "";

  if (nombre.length < 2 || nombre.length > 100) {
    if (esVenta && SOFT_VALIDATE_SALES) {
      body.nombre = nombre.slice(0, 100) || "SIN NOMBRE";
      softFixes.push(`nombre ("${nombre.slice(0, 40)}")`);
    } else invalid = "Invalid: nombre";
  }
  if (!invalid && !/^[A-Z0-9\-]{3,30}$/i.test(codigo))
    invalid = "Invalid: codigo";
  if (!invalid && email && !emailRe.test(email)) {
    if (esVenta && SOFT_VALIDATE_SALES) {
      body.emailOriginal = email.slice(0, 200);
      body.email = "";
      softFixes.push(`email ("${email.slice(0, 60)}")`);
    } else invalid = "Invalid: email";
  }
  if (
    !invalid &&
    typeof body.esVenta !== "boolean" &&
    body.esVenta !== "true" &&
    body.esVenta !== "false"
  ) {
    invalid = "Invalid: esVenta";
  }
  if (invalid) {
    ctx.waitUntil(
      _recordRejected(env, request, invalid, { status: 400, body }),
    );
    return _error(corsHeaders, 400, invalid);
  }

  // Bebidas de cortesía y sillas para bebé → al inicio de las notas (una sola vez)
  body.notas = _conExtrasNotas(body.notas, body.bebidas, body.sillas);
  delete body.bebidas;
  delete body.sillas;

  // Tarifa (Economy / Premium): solo esos dos valores; vacío si el sitio no la manda
  if (body.tarifa !== undefined) body.tarifa = body.tarifa ? _tarifa(body.tarifa) : "";

  // Multi-stop: se limpia la lista de tramos. Nunca se rechaza una venta por esto.
  if (body.tramos !== undefined) {
    const _t = _normTramos(body.tramos);
    if (_t.length) {
      body.tramos = _t;
      if (_t.length > 1) body.tipoViaje = "MULTI";
    } else {
      delete body.tramos;
      softFixes.push("tramos (lista vacía o inválida, se ignoró)");
    }
  }

  if (softFixes.length) {
    _log("soft_validation_fix", { codigo, fixes: softFixes });
    const aviso =
      `ℹ️ <b>RESERVA ACEPTADA CON CAMPOS CORREGIDOS</b>\n\n🔖 <code>${_escH(codigo)}</code>\n` +
          `${softFixes.map((f) => `• ${_escH(f)}`).join("\n")}\n\n👉 <i>Revisa los datos con el cliente.</i>`;
    ctx.waitUntil(_telegram(env, aviso, { html: true, operacion: esVenta && aviso }));
  }

  // 1) Respaldo ANTES de procesar: si el Worker muere a mitad, el cron lo recupera
  await _savePending(env, tipo, codigo, _cleanBody(body), "browser", true);

  // 2) Procesar en segundo plano (misma respuesta de siempre)
  ctx.waitUntil(procesarReserva(env, body, { source: "browser" }));

  // 3) Guardar también en el CRM (independiente de Apps Script)
  ctx.waitUntil(crmSyncReserva(env, body, { source: "browser" }));
  return _json(corsHeaders, { status: "ok" });
}

// ════════════════════════════════════════════════════════════════════
//  Núcleo: procesar una reserva/cotización
//  Intenta mandarla a Apps Script; guarda estado en KV; avisa por Telegram.
// ════════════════════════════════════════════════════════════════════
async function procesarReserva(env, body, opts = {}) {
  const source = opts.source || "unknown";
  const codigo = _code(body);
  const tipo = _tipo(body);
  const esVenta = tipo === "V";
  const id = codigo || opts.refId || "NOCODE";
  const kv = env.FAILED_BOOKINGS_KV;
  const sentKey = _k("sent", tipo, id);
  const pendingKey = _k("pending", tipo, id);
  const t0 = Date.now();

  try {
    // 1. Antiduplicados (navegador, webhook de Stripe y cron pueden coincidir)
    if (kv && (await _kvGet(kv, sentKey))) {
      _log("dedupe_skip", { codigo: id, tipo, source });
      await _kvDelete(kv, pendingKey);
      return "duplicate_skipped";
    }

    let pend = opts.pending || (await _kvGetJSON(kv, pendingKey));
    const prevAttempts = pend ? pend.attempts || 0 : 0;
    const mismoDia = esVenta && _mismoDiaReserva(body);
    // mismoDia: el Apps Script lo usa para marcar el correo como urgente
    const payload = { ...body, mismoDia, _token: env.SCRIPT_TOKEN }; // el token NUNCA se guarda
    const maxAttempts = opts.maxAttempts || 2;

    let attempts = 0,
      lastError = "",
      ok = false,
      uncertain = false;

    // 2. Intentos a Apps Script
    for (let i = 1; i <= maxAttempts; i++) {
      const timeoutMs =
        opts.timeoutMs ||
        _envInt(
          env.APPS_SCRIPT_TIMEOUT_MS,
          i === 1 ? INLINE_TIMEOUT_MS : INLINE_RETRY_TIMEOUT_MS,
        );
      attempts++;
      const r = await _postAppsScript(env, payload, timeoutMs);
      _log("apps_script_attempt", {
        codigo: id,
        tipo,
        source,
        attempt: i,
        kind: r.kind,
        ms: r.ms,
        error: r.error,
      });

      if (r.kind === "ok") {
        ok = true;
        break;
      }

      if (r.kind === "dup") {
        // "duplicado" es legítimo solo si es el primer intento de un registro nunca intentado.
        // Si ya hubo un fallo antes, Apps Script pudo marcar el código sin escribir la fila.
        if (i === 1 && prevAttempts === 0 && source !== "cron") {
          ok = true;
          break;
        }
        uncertain = true;
        break;
      }

      lastError = r.error || "error desconocido";
      if (r.timedOut) break; // no insistir tras timeout: puede seguir procesando
      if (i < maxAttempts && Date.now() - t0 > INLINE_MAX_BEFORE_RETRY) break;
    }

    // 3a. Éxito
    if (ok) {
      await _kvPut(kv, sentKey, "1", SENT_TTL);
      await _kvDelete(kv, pendingKey);
      const recuperada = prevAttempts > 0 || source === "cron";
      const cab = !recuperada
        ? ""
        : prevAttempts > 0
          ? "🔁 RECUPERADA AUTOMÁTICAMENTE tras un fallo previo\n"
          : "🔁 RECUPERADA: el proceso original no alcanzó a terminar\n";
      const titulo = !esVenta
        ? "📝 <b>NUEVA COTIZACIÓN</b>"
        : mismoDia
          ? "🚨 <b>RESERVA PARA HOY</b> 🚨"
          : "✅ <b>NUEVA RESERVA</b>";
      await _telegram(
        env,
        `${_escH(cab)}${titulo}\n\n${_detalleReservaHTML(body)}`,
        { html: true, soloWorker: true }, // el CRM ya avisa por su cuenta de cada reserva nueva
      );
      // …pero si allá se avisó del fallo, hay que decir que ya se resolvió
      if (pend && pend.alerted) {
        const resuelto = `✅ <b>${_titulo(body)} RECUPERADA</b>\n\n🔖 <code>${_escH(id)}</code>\nYa quedó registrada en el Sheet; no hay que hacer nada.`;
        await _alertaCrm(env, resuelto, esVenta && resuelto);
      }
      // El voucher en PDF justo debajo del aviso (si el navegador del cliente lo mandó)
      if (esVenta && body.pdfBase64) await _telegramPdf(env, body.pdfBase64, id);
      if (esVenta) await _avisoWhatsApp(env, body, mismoDia);
      return "ok";
    }

    // 3b. Respuesta ambigua ("duplicado" después de un fallo): no reintentar, que un humano verifique
    if (uncertain) {
      await _saveFailed(env, id, tipo, body, {
        reason: "apps_script_duplicate_after_failure",
        source,
        attempts: prevAttempts + attempts,
        lastError,
      });
      await _kvDelete(kv, pendingKey);
      const aviso = (dinero) =>
        `⚠️ <b>VERIFICAR EN EL SHEET</b>\n${_titulo(body)} <code>${_escH(id)}</code>\n\n${_detalleReservaHTML(body, dinero)}\n${_TG_SEP}\n` +
          `Apps Script respondió "duplicado" después de un fallo, así que no sé si la fila se escribió.\n` +
          `👉 <i>Búscala en el Sheet; si no está, regístrala a mano.</i>`;
      await _telegram(env, aviso(true), { html: true, operacion: esVenta && aviso(false) });
      return "uncertain";
    }

    // 3c. Fallo
    const total = prevAttempts + attempts;
    pend = pend || {
      v: 2,
      at: Date.now(),
      source,
      tipo,
      body: _cleanBody(body),
    };
    pend.attempts = total;
    pend.lastError = lastError;
    pend.lastTryAt = Date.now();

    if (total >= MAX_TOTAL_ATTEMPTS) {
      await _saveFailed(env, id, tipo, body, {
        reason: "max_attempts",
        source,
        attempts: total,
        lastError,
      });
      await _kvDelete(kv, pendingKey);
      const aviso = (dinero) =>
        `🚨 <b>${_titulo(body)} NO REGISTRADA DEFINITIVAMENTE</b>\n🔁 ${total} intentos\n\n${_detalleReservaHTML(body, dinero)}\n${_TG_SEP}\n` +
          `❌ <b>Motivo:</b>\n<blockquote>${_escH(lastError)}</blockquote>\n👉 <i>Contacta al cliente y regístrala a mano.</i>`;
      await _telegram(env, aviso(true), { html: true, operacion: esVenta && aviso(false) });
      return "failed_final";
    }

    const primeraAlerta = !pend.alerted;
    pend.alerted = true;
    const guardada = await _kvPut(kv, pendingKey, pend, PENDING_TTL);
    if (primeraAlerta) {
      const aviso = (dinero) =>
        `⚠️ <b>${_titulo(body)} NO REGISTRADA EN EL SHEET</b>\n\n${_detalleReservaHTML(body, dinero)}\n${_TG_SEP}\n` +
          `❌ <b>Motivo:</b>\n<blockquote>${_escH(lastError)}</blockquote>\n` +
          (guardada
            ? `🔁 <i>El Worker la reintentará solo cada ~5 min (hasta ${MAX_TOTAL_ATTEMPTS} intentos). ` +
              `Si se recupera te llegará un aviso "RECUPERADA".</i>`
            : `🚨 <b>NO se pudo guardar respaldo en KV.</b> Contacta al cliente y regístrala a mano.`);
      await _telegram(env, aviso(true), { html: true, operacion: esVenta && aviso(false) });
    }
    return "failed_retrying";
  } catch (e) {
    _log("procesar_reserva_exception", {
      codigo: id,
      tipo,
      source,
      error: String((e && e.stack) || e),
    });
    await _kvPutIfAbsent(
      kv,
      pendingKey,
      {
        v: 2,
        at: Date.now(),
        source,
        tipo,
        attempts: 0,
        lastError: String(e).slice(0, 300),
        alerted: true,
        body: _cleanBody(body),
      },
      PENDING_TTL,
    );
    const aviso = (dinero) =>
      `🚨 <b>ERROR INESPERADO</b>\nProcesando ${_titulo(body)} <code>${_escH(id)}</code>\n\n${_detalleReservaHTML(body, dinero)}\n${_TG_SEP}\n` +
        `<blockquote>${_escH(String(e).slice(0, 300))}</blockquote>\n🔁 <i>Quedó en la cola; el cron la reintentará.</i>`;
    await _telegram(env, aviso(true), { html: true, operacion: esVenta && aviso(false) });
    return "exception";
  }
}

// Llama a Apps Script con timeout. kind: ok | dup | fail
async function _postAppsScript(env, payload, timeoutMs) {
  const t0 = Date.now();
  if (!env.APPS_SCRIPT_URL)
    return {
      kind: "fail",
      error: "APPS_SCRIPT_URL no está configurada",
      ms: 0,
    };
  try {
    const res = await fetch(env.APPS_SCRIPT_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const text = await res.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {}
    const ms = Date.now() - t0;
    // Apps Script responde HTTP 200 aunque falle por dentro: hay que leer el JSON
    if (res.ok && json && json.status === "success") {
      // "duplicado" a secas es ambiguo (no sabemos si se escribió todo). Pero "duplicado + completo"
      // significa que Apps Script confirma que TODOS los pasos (filas y correos) terminaron bien.
      const dupAmbiguo = json.duplicado === true && json.completo !== true;
      return { kind: dupAmbiguo ? "dup" : "ok", ms };
    }
    const detalle = json
      ? JSON.stringify(json).slice(0, 200)
      : text.slice(0, 200);
    return { kind: "fail", error: `HTTP ${res.status} — ${detalle}`, ms };
  } catch (e) {
    const timedOut =
      !!e && (e.name === "TimeoutError" || e.name === "AbortError");
    return {
      kind: "fail",
      error: timedOut
        ? `timeout (${timeoutMs} ms)`
        : `error de red: ${String(e).slice(0, 150)}`,
      timedOut,
      ms: Date.now() - t0,
    };
  }
}

// ════════════════════════════════════════════════════════════════════
//  CRM — guarda cada reserva/cotización en la base de datos del CRM
//
//  Independiente de Apps Script: si el CRM falla no se afectan Sheet ni
//  correos, y viceversa. Si falla, queda en KV (crm:<V|C>:<código>) y el
//  cron reintenta. El CRM hace upsert por código, así que reenviar es seguro.
//  Variables: CRM_API_URL (sin "/" final) y CRM_API_TOKEN. Sin CRM_API_URL
//  todo esto se apaga solo.
// ════════════════════════════════════════════════════════════════════
async function _crmPost(env, body) {
  const t0 = Date.now();
  try {
    const url = `${String(env.CRM_API_URL).replace(/\/+$/, "")}/reservas`;
    const init = {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${env.CRM_API_TOKEN || ""}`,
      },
      body: JSON.stringify(_paraCrm(body)), // con voucher PDF, sin _token
      signal: AbortSignal.timeout(_envInt(env.CRM_TIMEOUT_MS, CRM_TIMEOUT_MS)),
    };
    // Con el binding CRM_SERVICE la llamada va directo de Worker a Worker, sin pasar por
    // internet (así no choca con el error 1042). Sin binding, usa la URL pública como antes.
    const res = env.CRM_SERVICE
      ? await env.CRM_SERVICE.fetch(url, init)
      : await fetch(url, init);
    const ms = Date.now() - t0;
    if (res.ok) return { ok: true, status: res.status, ms };
    const txt = (await res.text()).slice(0, 200);
    // 400 = el CRM rechazó los datos: reintentar igual no sirve.
    // 401/403 = token mal puesto: sí se reintenta, por si se corrige a tiempo.
    const retryable =
      res.status >= 500 || [401, 403, 404, 408, 429].includes(res.status);
    return {
      ok: false,
      status: res.status,
      retryable,
      error: `HTTP ${res.status} — ${txt}`,
      ms,
    };
  } catch (e) {
    const timedOut =
      !!e && (e.name === "TimeoutError" || e.name === "AbortError");
    return {
      ok: false,
      retryable: true,
      error: timedOut ? "timeout" : `error de red: ${String(e).slice(0, 150)}`,
      ms: Date.now() - t0,
    };
  }
}
// ── Voucher: puerta pública hacia el CRM ─────────────────────────────────
// La página /voucher del sitio pregunta aquí; los clientes nunca tocan el CRM.
async function handleVoucherDatos(request, env, cors) {
  const json = (obj, status = 200) =>
    new Response(JSON.stringify(obj), {
      status,
      headers: {
        ...cors,
        "Content-Type": "application/json",
        "Cache-Control": "no-store",
      },
    });

  const body = await request.json().catch(() => null);
  if (!body) return json({ error: "bad_request" }, 400);
  const token = String(body.token || "")
    .trim()
    .toLowerCase();
  const codigo = String(body.codigo || "")
    .trim()
    .slice(0, 30);
  const contacto = String(body.contacto || "")
    .trim()
    .slice(0, 120);
  const porToken = /^[a-f0-9]{64}$/.test(token);
  if (!porToken && !(codigo && contacto)) {
    const err = body.token
      ? "bad_token"
      : codigo && !contacto
        ? "missing_contact"
        : !codigo && contacto
          ? "missing_code"
          : "bad_request";
    return json({ error: err }, 400);
  }

  // Límite por IP: 30 intentos FALLIDOS cada 10 minutos (solo los fallos escriben en KV).
  const ip = request.headers.get("CF-Connecting-IP") || "x";
  const kvKey = `vch:${ip}:${Math.floor(Date.now() / 600000)}`;
  if (env.RATE_LIMIT_KV) {
    const n = parseInt((await env.RATE_LIMIT_KV.get(kvKey)) || "0", 10);
    if (n >= 30) return json({ error: "rate_limited" }, 429);
  }

  const base = String(env.CRM_API_URL || "").replace(/\/+$/, "");
  if (!base || !env.CRM_API_TOKEN) return json({ error: "unavailable" }, 503);
  const init = {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${env.CRM_API_TOKEN}`,
    },
    body: JSON.stringify(porToken ? { token } : { codigo, contacto }),
  };
  try {
    const res = env.CRM_SERVICE
      ? await env.CRM_SERVICE.fetch(`${base}/voucher/datos`, init)
      : await fetch(`${base}/voucher/datos`, init);
    const data = await res.json().catch(() => ({}));
    if (res.ok && data.datos) {
      // Reserva Multi-stop: deja pasar la lista de tramos y el total, vengan dentro de "datos" o junto a él
      const datos = { ...data.datos };
      if (!Array.isArray(datos.tramos) && Array.isArray(data.tramos))
        datos.tramos = data.tramos;
      if (datos.total === undefined && data.total !== undefined)
        datos.total = data.total;
      return json({ datos });
    }
    if (res.status === 404 || res.status === 410 || res.status === 429) {
      if (env.RATE_LIMIT_KV && res.status !== 429) {
        const n = parseInt((await env.RATE_LIMIT_KV.get(kvKey)) || "0", 10);
        await env.RATE_LIMIT_KV.put(kvKey, String(n + 1), {
          expirationTtl: 900,
        });
      }
      const nombre =
        res.status === 404
          ? "not_found"
          : res.status === 410
            ? "expired"
            : "rate_limited";
      return json({ error: nombre }, res.status);
    }
    return json({ error: "unavailable" }, 503);
  } catch {
    return json({ error: "unavailable" }, 503);
  }
}
// ── GET /stripe/resumen · solo lectura, solo para el CRM (Bearer CRM_API_TOKEN) ──
async function handleStripeResumen(request, env) {
  const json = (obj, status = 200) =>
    new Response(JSON.stringify(obj), {
      status,
      headers: {
        "Content-Type": "application/json",
        "Cache-Control": "no-store",
      },
    });

  // Comparación en tiempo constante del token
  const esperado = `Bearer ${env.CRM_API_TOKEN || ""}`;
  const recibido = request.headers.get("Authorization") || "";
  let dif = esperado.length ^ recibido.length;
  for (let i = 0; i < esperado.length; i++)
    dif |= esperado.charCodeAt(i) ^ (recibido.charCodeAt(i) || 0);
  if (!env.CRM_API_TOKEN || dif !== 0)
    return json({ error: "unauthorized" }, 401);

  // Llave restringida de solo lectura si existe; si no, la normal (sirve para pruebas).
  const llave = env.STRIPE_LECTURA_KEY || env.STRIPE_SECRET_KEY;
  if (!llave) return json({ error: "unavailable" }, 503);

  const get = async (ruta) => {
    const r = await fetch(`https://api.stripe.com/v1/${ruta}`, {
      headers: { Authorization: `Bearer ${llave}` },
    });
    if (!r.ok) throw new Error(`stripe ${r.status}`);
    return r.json();
  };

  try {
    const [bal, pay, chg] = await Promise.all([
      get("balance"),
      get("payouts?limit=5"),
      get("charges?limit=10"),
    ]);
    const m = (x) => ({
      moneda: String(x.currency).toUpperCase(),
      monto: x.amount / 100,
    });
    const dia = (t) => new Date(t * 1000).toISOString().slice(0, 10);

    return json({
      modo: bal.livemode ? "real" : "prueba",
      saldo: {
        disponible: (bal.available || []).map(m),
        pendiente: (bal.pending || []).map(m),
      },
      depositos: (pay.data || []).map((p) => ({
        ...m(p),
        llegada: dia(p.arrival_date),
        estado: p.status,
      })),
      cobros: (chg.data || []).map((c) => ({
        ...m(c),
        estado: c.refunded
          ? "reembolsado"
          : c.amount_refunded > 0
            ? "reembolso_parcial"
            : c.status,
        fecha: dia(c.created),
        tarjeta: c.payment_method_details?.card
          ? `${c.payment_method_details.card.brand} ···· ${c.payment_method_details.card.last4}`
          : null,
        correo: c.billing_details?.email || c.metadata?.customerEmail || null,
        codigo: c.metadata?.bookingCode || null,
      })),
    });
  } catch (e) {
    console.error("stripe_resumen", String(e));
    return json({ error: "stripe_error" }, 502);
  }
}
// ── GET /stripe/sesiones?dias=30 · solo lectura, solo para el CRM ──
// Checkout Sessions pagadas con su cobro (para conciliar contra el CRM).
async function handleStripeSesiones(request, env) {
  const json = (obj, status = 200) =>
    new Response(JSON.stringify(obj), {
      status,
      headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
    });
  if (!_authCrm(request, env)) return json({ error: "unauthorized" }, 401);
  const llave = env.STRIPE_LECTURA_KEY || env.STRIPE_SECRET_KEY;
  if (!llave) return json({ error: "unavailable" }, 503);

  const dias = Math.min(
    Math.max(parseInt(new URL(request.url).searchParams.get("dias"), 10) || 30, 1),
    90,
  );
  const desde = Math.floor(Date.now() / 1000) - dias * 86400;
  const sesiones = [];
  let after = null;
  let truncado = false;

  try {
    for (let pagina = 0; pagina < 3; pagina++) {
      const q = new URLSearchParams({ limit: "100" });
      q.append("created[gte]", String(desde));
      q.append("expand[]", "data.payment_intent.latest_charge");
      if (after) q.append("starting_after", after);
      const r = await fetch(`https://api.stripe.com/v1/checkout/sessions?${q}`, {
        headers: { Authorization: `Bearer ${llave}` },
      });
      if (!r.ok) throw new Error(`stripe ${r.status}`);
      const d = await r.json();
      for (const s of d.data || []) {
        if (s.payment_status !== "paid") continue;
        const pi = s.payment_intent && typeof s.payment_intent === "object" ? s.payment_intent : null;
        const ch = pi && pi.latest_charge && typeof pi.latest_charge === "object" ? pi.latest_charge : null;
        sesiones.push({
          sesion: s.id,
          pi: pi ? pi.id : typeof s.payment_intent === "string" ? s.payment_intent : null,
          monto: (s.amount_total || 0) / 100,
          moneda: String(s.currency || "").toUpperCase(),
          reembolsado: ((ch && ch.amount_refunded) || 0) / 100,
          fecha: new Date(s.created * 1000).toISOString().slice(0, 10),
          correo: (s.customer_details && s.customer_details.email) || s.customer_email || null,
          codigo:
            (s.metadata && (s.metadata.bookingCode || s.metadata.crmReserva)) ||
            (ch && ch.metadata && ch.metadata.bookingCode) ||
            null,
        });
      }
      if (!d.has_more) break;
      after = d.data[d.data.length - 1].id;
      if (pagina === 2) truncado = true;
    }
    return json({ modo: llave.includes("_live_") ? "real" : "prueba", truncado, sesiones });
  } catch (e) {
    console.error("stripe_sesiones", String(e));
    return json({ error: "stripe_error" }, 502);
  }
}
// Auth del CRM: Bearer CRM_API_TOKEN, comparación en tiempo constante.
function _authCrm(request, env) {
  const esperado = `Bearer ${env.CRM_API_TOKEN || ""}`;
  const recibido = request.headers.get("Authorization") || "";
  let dif = esperado.length ^ recibido.length;
  for (let i = 0; i < esperado.length; i++)
    dif |= esperado.charCodeAt(i) ^ (recibido.charCodeAt(i) || 0);
  return !!env.CRM_API_TOKEN && dif === 0;
}

// ── POST /stripe/reembolso · solo para el CRM ──
// Body: { referencia: "cs_…" | "pi_…", monto: 123.45, codigo: "LTR-ABC123", clave: "<idempotencia>" }
async function handleStripeReembolso(request, env) {
  const json = (obj, status = 200) =>
    new Response(JSON.stringify(obj), {
      status,
      headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
    });
  if (!_authCrm(request, env)) return json({ error: "unauthorized" }, 401);
  if (!env.STRIPE_SECRET_KEY) return json({ error: "unavailable" }, 503);

  const b = await request.json().catch(() => null);
  const referencia = String((b && b.referencia) || "").trim();
  const codigo = String((b && b.codigo) || "").trim().toUpperCase();
  const clave = String((b && b.clave) || "").trim().slice(0, 120);
  const monto = Number(b && b.monto);
  const concepto = String((b && b.concepto) || "").replace(/[\r\n\t]+/g, " ").trim().slice(0, 200);
  if (
    !/^(cs|pi)_[A-Za-z0-9_]+$/.test(referencia) ||
    !codigo ||
    !clave ||
    !(monto > 0)
  )
    return json({ error: "bad_request" }, 400);

  const auth = { Authorization: `Bearer ${env.STRIPE_SECRET_KEY}` };
  try {
    // 1) El cobro (payment_intent) de esa referencia
    let piId = referencia;
    if (referencia.startsWith("cs_")) {
      const s = await (
        await fetch(`https://api.stripe.com/v1/checkout/sessions/${referencia}`, {
          headers: auth,
        })
      ).json();
      if (s.error) return json({ error: "stripe", detalle: s.error.message }, 502);
      piId =
        typeof s.payment_intent === "string"
          ? s.payment_intent
          : s.payment_intent && s.payment_intent.id;
      if (!piId) return json({ error: "sin_cobro" }, 409);
    }
    const pi = await (
      await fetch(
        `https://api.stripe.com/v1/payment_intents/${piId}?expand[]=latest_charge`,
        { headers: auth },
      )
    ).json();
    if (pi.error) return json({ error: "stripe", detalle: pi.error.message }, 502);
    const ch = pi.latest_charge;
    if (!ch || typeof ch !== "object" || !ch.paid)
      return json({ error: "sin_cobro" }, 409);

    // 2) Seguridad: el cobro debe ser de esta reserva y alcanzar para el monto
    const dueno = String(
      (pi.metadata && pi.metadata.bookingCode) ||
        (ch.metadata && ch.metadata.bookingCode) ||
        "",
    ).toUpperCase();
    if (dueno && dueno !== codigo) return json({ error: "no_coincide" }, 409);
    const moneda = String(ch.currency).toUpperCase();
    const disponible = (ch.amount - ch.amount_refunded) / 100;
    if (monto > disponible + 0.005)
      return json({ error: "excede", disponible, moneda }, 409);

    // 3) El reembolso. La llave de idempotencia evita duplicarlo si se reintenta.
    const r = await fetch("https://api.stripe.com/v1/refunds", {
      method: "POST",
      headers: {
        ...auth,
        "Content-Type": "application/x-www-form-urlencoded",
        "Idempotency-Key": clave,
      },
      body: new URLSearchParams({
        payment_intent: piId,
        amount: String(Math.round(monto * 100)),
        reason: "requested_by_customer",
        "metadata[bookingCode]": codigo,
        "metadata[origen]": "crm",
        "metadata[crmReembolsoId]": clave,
        ...(concepto ? { "metadata[concepto]": concepto } : {}),
      }),
    });
    const rf = await r.json();
    if (rf.error)
      return json({ error: "stripe", detalle: String(rf.error.message).slice(0, 200) }, 502);
    if (rf.status === "failed" || rf.status === "canceled")
      return json({ error: "stripe", detalle: `reembolso ${rf.status}` }, 502);
    _log("stripe_refund", { codigo, refund: rf.id, monto, estado: rf.status });
    return json({
      ok: true,
      refund_id: rf.id,
      estado: rf.status,
      monto: rf.amount / 100,
      moneda: String(rf.currency).toUpperCase(),
    });
  } catch (e) {
    console.error("stripe_reembolso", String(e));
    return json({ error: "stripe_error" }, 502);
  }
}
// POST /stripe/cobro · solo para el CRM. Devuelve el cobro (pi_…) y si es de prueba o real.
async function handleStripeCobro(request, env) {
  const json = (obj, status = 200) =>
    new Response(JSON.stringify(obj), {
      status,
      headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
    });
  if (!_authCrm(request, env)) return json({ error: "unauthorized" }, 401);
  if (!env.STRIPE_SECRET_KEY) return json({ error: "unavailable" }, 503);
  const b = await request.json().catch(() => null);
  const referencia = String((b && b.referencia) || "").trim();
  if (!/^(cs|pi)_[A-Za-z0-9_]+$/.test(referencia)) return json({ error: "bad_request" }, 400);
  const auth = { Authorization: `Bearer ${env.STRIPE_SECRET_KEY}` };
  try {
    const ruta = referencia.startsWith("cs_") ? "checkout/sessions" : "payment_intents";
    const o = await (await fetch(`https://api.stripe.com/v1/${ruta}/${referencia}`, { headers: auth })).json();
    if (o.error) return json({ error: "stripe", detalle: o.error.message }, 502);
    const pi = referencia.startsWith("pi_")
      ? referencia
      : typeof o.payment_intent === "string" ? o.payment_intent : o.payment_intent && o.payment_intent.id;
    if (!pi) return json({ error: "sin_cobro" }, 409);
    return json({ ok: true, payment_intent: pi, livemode: !!o.livemode });
  } catch (e) {
    return json({ error: "stripe_error" }, 502);
  }
}
// Avisa al CRM de un reembolso hecho en Stripe y lo comunica por Telegram.
async function crmReembolso(env, datos) {
  if (!env.CRM_API_URL) return;
  // Si el reembolso salió del propio CRM, hay que darle tiempo de guardarlo para no avisar de más.
  await new Promise((r) => setTimeout(r, 20000));
  let reembolsos = null; // null: no se pudo leer; el CRM usa el acumulado, como hasta ahora
  try {
    const rl = await fetch(`https://api.stripe.com/v1/refunds?charge=${encodeURIComponent(datos.cobro)}&limit=100`, {
      headers: { Authorization: `Bearer ${env.STRIPE_SECRET_KEY}` },
      signal: AbortSignal.timeout(10000),
    });
    const dl = await rl.json();
    if (rl.ok && !dl.has_more)
      reembolsos = dl.data
        .filter((x) => x.status !== "failed" && x.status !== "canceled")
        .map((x) => ({ id: x.id, monto: x.amount / 100 }));
  } catch {}
  try {
    const res = await _crmCouponFetch(env, "/reservas/stripe-evento", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ tipo: "reembolso", ...datos, ...(reembolsos ? { reembolsos } : {}) }),
    });
    const r = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    if (r.resultado === "registrado")
      await _telegram(
        env,
        `💸 <b>REEMBOLSO EN STRIPE</b>\n✅ Registrado en el CRM\n\n🔖 <code>${_escH(datos.codigo)}</code>\n💰 Reembolsado: <b>${_escH(datos.monto)} ${_escH(datos.moneda)}</b>\n\n👉 <i>Si corresponde, cancela la reserva en el CRM.</i>`,
        { html: true },
      );
    else if (r.resultado === "sin_asignar")
      await _telegram(
        env,
        `⚠️ <b>REEMBOLSO EN STRIPE SIN ASIGNAR</b>\n\n🔖 <code>${_escH(datos.codigo)}</code> · varios traslados\n💰 Reembolsado: <b>${_escH(datos.monto)} ${_escH(datos.moneda)}</b>\n\n👉 <i>Asígnalo desde la reserva en el CRM</i>`,
        { html: true },
      );
    // "ya_registrado": salió del propio CRM, no hay nada que avisar.
  } catch (e) {
    await _alertOnce(
      env,
      `alert:crm_reembolso:${datos.cobro}:${datos.monto}`,
      3600,
      `🚨 <b>REEMBOLSO DE STRIPE SIN AVISAR AL CRM</b>\n\n🔖 <code>${_escH(datos.codigo)}</code>\n💰 Reembolsado: <b>${_escH(datos.monto)} ${_escH(datos.moneda)}</b>\n<blockquote>${_escH(String(e).slice(0, 150))}</blockquote>\n👉 <i>No se pudo avisar al CRM: regístralo a mano.</i>`,
    );
  }
}
async function crmSync(env, body, opts = {}) {
  if (!env.CRM_API_URL) return "disabled";
  const kv = env.FAILED_BOOKINGS_KV;
  const tipo = _tipo(body);
  const id = _code(body) || opts.refId || "NOCODE";
  const key = _k("crm", tipo, id);
  const prev = opts.pending || null;
  const attempts = (prev ? prev.attempts || 0 : 0) + 1;

  try {
    const r = await _crmPost(env, body);
    _log("crm_attempt", {
      codigo: id,
      tipo,
      source: opts.source,
      attempt: attempts,
      ok: r.ok,
      status: r.status,
      ms: r.ms,
      error: r.error,
    });

    if (r.ok) {
      if (prev) {
        await _kvDelete(kv, key);
        if (prev.alerted)
          await _telegram(
            env,
            `✅ <b>${_titulo(body)} YA GUARDADA EN EL CRM</b>\n\n🔖 <code>${_escH(id)}</code>\n🔁 Intento ${attempts}`,
            { html: true },
          );
      }
      return "ok";
    }

    const authError = r.status === 401 || r.status === 403;
    if (authError) {
      await _alertOnce(
        env,
        "alert:crm_auth",
        3600,
        `🚨 <b>EL CRM RECHAZÓ EL TOKEN DEL WORKER</b>\n\n❌ HTTP ${r.status}\n👉 Revisa que <code>CRM_API_TOKEN</code> sea igual en el Worker y en el CRM.\n\n` +
          `<i>Sheet y correos siguen funcionando; las reservas se reintentan solas hacia el CRM.</i>`,
      );
    }

    // Sin remedio (400) o se agotaron los intentos → queda en crmfailed:* para conciliar a mano
    if (!r.retryable || attempts >= CRM_MAX_ATTEMPTS) {
      await _kvPut(
        kv,
        `crmfailed:${Date.now()}:${id}`,
        {
          v: 2,
          at: Date.now(),
          tipo,
          source: opts.source,
          attempts,
          lastError: r.error,
          body: _noPdf(body),
        },
        FAILED_TTL,
      );
      if (prev) await _kvDelete(kv, key);
      const aviso =
        `🚨 <b>${_titulo(body)} NO GUARDADA EN EL CRM</b>\n\n🔖 <code>${_escH(id)}</code>\n<blockquote>${_escH(r.error)}</blockquote>\n` +
          `👉 Regístrala en el CRM a mano (quedó en <code>crmfailed:*</code>).\n<i>Sheet y correos no se afectan.</i>`;
      await _telegram(env, aviso, { html: true, operacion: tipo === "V" && aviso });
      return "failed_final";
    }

    const guardada = await _kvPut(
      kv,
      key,
      {
        v: 2,
        at: prev ? prev.at : Date.now(),
        source: opts.source,
        tipo,
        attempts,
        lastError: r.error,
        lastTryAt: Date.now(),
        alerted: true,
        body: _noPdf(body),
      },
      PENDING_TTL,
    );
    if (!authError && !(prev && prev.alerted)) {
      await _telegram(
        env,
        `⚠️ <b>${_titulo(body)} PENDIENTE DE GUARDAR EN EL CRM</b>\n\n🔖 <code>${_escH(id)}</code>\n<blockquote>${_escH(r.error)}</blockquote>\n` +
          (guardada
            ? `🔁 <i>Se reintenta sola cada ~5 min. Sheet y correos no se afectan.</i>`
            : `🚨 <b>Tampoco se pudo guardar en KV:</b> regístrala en el CRM a mano.`),
        { html: true },
      );
    }
    return "failed_retrying";
  } catch (e) {
    _log("crm_sync_exception", {
      codigo: id,
      tipo,
      error: String((e && e.stack) || e),
    });
    return "exception";
  }
}

// Llamada desde cronTick: reintenta las que quedaron pendientes hacia el CRM
async function crmCronRetry(env, kv, now) {
  if (!env.CRM_API_URL) return;
  let n = 0;
  for (const name of await _listKeys(kv, "crm:", 100)) {
    // no coincide con "crmfailed:"
    if (n >= CRM_CRON_MAX_PER_TICK) break;
    const pend = await _kvGetJSON(kv, name);
    if (!pend || !pend.body) {
      await _kvDelete(kv, name);
      continue;
    }
    if (pend.lastTryAt && now - pend.lastTryAt < CRM_RETRY_MIN_GAP_MS) continue;
    n++;
    await crmSync(env, pend.body, {
      source: "cron",
      pending: pend,
      refId: name.split(":").slice(2).join(":"),
    });
  }
}

// ════════════════════════════════════════════════════════════════════
//  CRON (cada 5 min): reintenta pendientes y concilia pagos de PayPal
// ════════════════════════════════════════════════════════════════════
async function cronTick(env) {
  const kv = env.FAILED_BOOKINGS_KV;
  if (!kv) {
    _log("cron_skip", { reason: "FAILED_BOOKINGS_KV no enlazado" });
    return;
  }
  const now = Date.now();

  // 1) Pendientes
  const pendingKeys = await _listKeys(kv, "pending:", 100);
  let processed = 0;
  for (const name of pendingKeys) {
    if (processed >= CRON_MAX_PER_TICK) break;
    const pend = await _kvGetJSON(kv, name);
    if (!pend || !pend.body) {
      await _kvDelete(kv, name);
      continue;
    }
    if (now - (pend.at || 0) < PENDING_MIN_AGE_MS) continue; // aún en proceso normal
    if (pend.lastTryAt && now - pend.lastTryAt < RETRY_MIN_GAP_MS) continue; // intentado hace poco
    processed++;
    const partes = name.split(":"); // pending:<V|C>:<id>
    const refId = partes.slice(2).join(":");
    _log("cron_retry", { key: name, attempts: pend.attempts || 0 });
    await procesarReserva(env, pend.body, {
      source: "cron",
      pending: pend,
      maxAttempts: 1,
      timeoutMs: _envInt(env.APPS_SCRIPT_TIMEOUT_MS, CRON_TIMEOUT_MS),
      refId,
    });
  }
  // 1b) Reintentos hacia el CRM
  await crmCronRetry(env, kv, now);
  // 1c) Alertas y vouchers que no se pudieron entregar al bot del CRM
  await _reintentarAlertasCrm(env, kv, now);
  await _reintentarVouchersCrm(env, kv);
  // 2) Conciliación de pagos PayPal (pagó pero no hay reserva registrada)
  if (_paypalEnabled(env)) {
    const paidKeys = await _listKeys(kv, "paid:paypal:", 50);
    for (const name of paidKeys) {
      const rec = await _kvGetJSON(kv, name);
      if (!rec) continue;
      if (now - (rec.at || 0) < PENDING_MIN_AGE_MS) continue;
      if (rec.code) {
        const enviada = await _kvGet(kv, _k("sent", "V", rec.code));
        const pendiente = await _kvGet(kv, _k("pending", "V", rec.code));
        if (enviada || pendiente) {
          await _kvDelete(kv, name);
          continue;
        }
      }
      if (!rec.alerted) {
        rec.alerted = true;
        await _kvPut(kv, name, rec, PAID_TTL);
        await _telegram(
          env,
          `🚨 <b>PAGO DE PAYPAL SIN RESERVA REGISTRADA</b>\n\n🔖 <code>${_escH(rec.code || "(sin código)")}</code>\n` +
            `💰 <b>${_escH(rec.amount || "?")} ${_escH(rec.currency || "")}</b>\n🧾 Orden: <code>${_escH(rec.orderID || "?")}</code>\n\n` +
            `PayPal confirmó el cobro pero el sitio no registró la reserva.\n👉 <i>Contacta al cliente y regístrala a mano.</i>`,
          { html: true },
        );
      }
    }
  }
}

// ════════════════════════════════════════════════════════════════════
//  /stripe-webhook
// ════════════════════════════════════════════════════════════════════
async function handleStripeWebhook(request, env, ctx) {
  if (request.method !== "POST")
    return new Response("Method Not Allowed", { status: 405 });

  const rawBody = await request.text();
  const sig = request.headers.get("stripe-signature") || "";
  const valid = await _verificarFirmaStripe(
    rawBody,
    sig,
    env.STRIPE_WEBHOOK_SECRET,
  );
  if (!valid) {
    _log("stripe_webhook_rejected", {
      reason: "firma inválida o STRIPE_WEBHOOK_SECRET incorrecto",
    });
    return new Response("Forbidden: invalid signature", { status: 403 });
  }

  let event;
  try {
    event = JSON.parse(rawBody);
  } catch {
    return new Response("Bad Request", { status: 400 });
  }
  if (
    event.type === "checkout.session.completed" &&
    event.data.object.metadata &&
    event.data.object.metadata.crmPagoId
  ) {
    const ok = await manejarSesionCrm(env, event.data.object);
    return new Response(ok ? "ok" : "crm_error", { status: ok ? 200 : 500 });
  }
  if (event.type === "checkout.session.completed") {
    const session = (event.data && event.data.object) || {};
    const meta = session.metadata || {};

    const datosVenta = {
      esVenta: true,
      codigo: meta.bookingCode || "",
      nombre: meta.customerName || "",
      telefono: meta.customerPhone || "",
      email: meta.customerEmail || "",
      pasajeros: meta.pasajeros || "",
      tipoViaje: meta.tipoViaje || "",
      origen: meta.origen || "",
      destino: meta.destino || "",
      fecha: meta.fecha || "",
      hora: meta.hora || "",
      fechaRegreso: meta.fechaRegreso || "",
      horaRegreso: meta.horaRegreso || "",
      vuelo: meta.vuelo || "",
      vueloRegreso: meta.vueloRegreso || "",
      vehiculo: meta.vehicle || "",
      precio: meta.precio || "",
      precioTotal: meta.precioTotal || "",
      totalExtras: meta.totalExtras || "",
      extraStop: meta.extraStop || 0,
      extraStopR: meta.extraStopR || 0,
      pago: "Stripe Checkout ✅ Paid Online (respaldo vía webhook)",
      cupon: meta.cupon || "",
      notas: meta.notas || "",
      idioma: meta.idioma || "en",
      referenciaPagoExterna: session.id || "",
      tarifa: meta.tarifa || "",
      zonaOrigen: meta.zonaOrigen || "",
      zonaDestino: meta.zonaDestino || "",
    };
    // Multi-stop: los tramos viajan en la metadata de Stripe (tramo1, tramo2, …)
    const _nT = parseInt(meta.nTramos, 10) || 0;
    if (_nT > 1) {
      const _tr = _tramosDeMetadata(meta, _nT);
      if (_tr.length) {
        datosVenta.tramos = _tr;
        datosVenta.tipoViaje = "MULTI";
      }
    }
    const refId = datosVenta.codigo || session.id || "NOCODE";

    // Solo registrar pagos realmente cobrados
    if (session.payment_status && session.payment_status !== "paid") {
      _log("stripe_webhook_not_paid", {
        codigo: refId,
        status: session.payment_status,
      });
      return new Response("OK", { status: 200 });
    }

    // Cobro SIN datos de reserva (sesión creada fuera de este flujo: Payment Link, cobro manual del
    // Dashboard, evento de prueba de Stripe…). No se registra nada: antes se creaban filas, correos y
    // avisos totalmente vacíos ("Cliente:", "Precio: $0"). Solo se avisa una vez para revisarlo en Stripe.
    if (
      !meta.bookingCode &&
      !meta.customerEmail &&
      !meta.origen &&
      !meta.destino
    ) {
      const monto =
        typeof session.amount_total === "number"
          ? `${(session.amount_total / 100).toFixed(2)} ${String(session.currency || "").toUpperCase()}`
          : "desconocido";
      _log("stripe_webhook_sin_datos", {
        session: session.id || null,
        monto,
        livemode: !!event.livemode,
      });
      await _alertOnce(
        env,
        `alert:nometa:${session.id || "sin-id"}`,
        7 * 24 * 3600,
        `⚠️ <b>PAGO EN STRIPE SIN DATOS DE RESERVA</b>\n\n` +
          `💰 <b>${_escH(monto)}</b>\n${event.livemode ? "🟢 Modo: <b>REAL</b>" : "🧪 Modo: <b>PRUEBA</b>"}\n🧾 Sesión: <code>${_escH(session.id || "N/A")}</code>\n\n` +
          `No se registró nada (ni Sheet, ni correos).\n👉 <i>Revisa este pago en el Dashboard de Stripe; ` +
          `si es un cliente real, regístralo a mano.</i>`,
      );
      return new Response("OK", { status: 200 });
    }
    _log("stripe_webhook_completed", { codigo: refId });
    // Respaldo hacia el CRM (el upsert por código evita duplicados con lo del navegador)
    ctx.waitUntil(
      crmSyncReserva(env, datosVenta, { source: "stripe-webhook", refId }),
    );

    // El webhook es solo RESPALDO. No registra por su cuenta: guarda la reserva en la cola y el cron
    // (cada ~5 min) la registra si el navegador no lo hizo. Así el navegador, que sí trae el PDF del
    // voucher, siempre tiene prioridad; si llega, reemplaza este respaldo y el cron no hace nada.
    const kv = env.FAILED_BOOKINGS_KV;
    if (kv && (await _kvGet(kv, _k("sent", "V", refId)))) {
      _log("stripe_webhook_already_registered", { codigo: refId });
    } else {
      const guardada = await _savePending(
        env,
        "V",
        refId,
        _cleanBody(datosVenta),
        "stripe-webhook",
        false,
      );
      if (!guardada) {
        // Sin KV no se puede encolar: intentar registrar de inmediato (si falla, procesarReserva avisa por Telegram)
        _log("stripe_webhook_no_queue", { codigo: refId });
        ctx.waitUntil(
          procesarReserva(env, datosVenta, {
            source: "stripe-webhook",
            maxAttempts: 1,
            refId,
          }),
        );
      }
    }
  }
    if (event.type === "charge.refunded") {
    const ch = (event.data && event.data.object) || {};
    const codigo = String((ch.metadata && (ch.metadata.bookingCode || ch.metadata.crmReserva)) || "").toUpperCase();
    const monto = (ch.amount_refunded || 0) / 100; // acumulado del cobro
    const moneda = String(ch.currency || "").toUpperCase();
    if (!codigo) {
      ctx.waitUntil(
        _alertOnce(
          env,
          `alert:refund_nometa:${ch.id}`,
          7 * 24 * 3600,
          `⚠️ <b>REEMBOLSO EN STRIPE SIN CÓDIGO DE RESERVA</b>\n\n💰 Reembolsado: <b>${monto} ${_escH(moneda)}</b>\n🧾 Cobro: <code>${_escH(ch.id)}</code>\n\n👉 <i>Regístralo a mano en el CRM.</i>`,
        ),
      );
    } else {
      ctx.waitUntil(crmReembolso(env, { codigo, monto, moneda, cobro: ch.id, pagoId: parseInt(ch.metadata && ch.metadata.crmPagoId, 10) || null }));
    }
  }

  if (event.type === "charge.dispute.created") {
    const d = (event.data && event.data.object) || {};
    ctx.waitUntil(
      _alertOnce(
        env,
        `alert:dispute:${d.id}`,
        30 * 24 * 3600,
        `🚨 <b>DISPUTA (CONTRACARGO) EN STRIPE</b>\n\n💰 <b>${(d.amount || 0) / 100} ${_escH(String(d.currency || "").toUpperCase())}</b>\n❓ Motivo: ${_escH(d.reason)}\n🧾 Cobro: <code>${_escH(d.charge)}</code>\n\n👉 <b>Responde en el Dashboard de Stripe antes de la fecha límite.</b>`,
      ),
    );
  }
  // Stripe requiere una respuesta 200 rápida o reintentará el webhook
  return new Response("OK", { status: 200 });
}

// ════════════════════════════════════════════════════════════════════
//  /webhook  (PayPal)  — solo si PayPal está habilitado
// ════════════════════════════════════════════════════════════════════
async function handlePayPalWebhook(request, env, ctx) {
  if (request.method !== "POST")
    return new Response("Method Not Allowed", { status: 405 });

  if (!_paypalEnabled(env)) {
    _log("paypal_webhook_ignored", { reason: "PayPal deshabilitado" });
    return new Response("OK", { status: 200 }); // 200 para que PayPal no reintente
  }

  let rawBody;
  try {
    rawBody = await request.text();
  } catch {
    return new Response("Bad Request: cannot read body", { status: 400 });
  }

  const transmissionId = request.headers.get("paypal-transmission-id") || "";
  const transmissionTime =
    request.headers.get("paypal-transmission-time") || "";
  const certUrl = request.headers.get("paypal-cert-url") || "";
  const authAlgo = request.headers.get("paypal-auth-algo") || "";
  const transmissionSig = request.headers.get("paypal-transmission-sig") || "";

  let isVerified = false;
  try {
    const accessToken = await _getPayPalToken(env);
    const verifyRes = await fetch(
      `${_paypalBase(env)}/v1/notifications/verify-webhook-signature`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          transmission_id: transmissionId,
          transmission_time: transmissionTime,
          cert_url: certUrl,
          auth_algo: authAlgo,
          transmission_sig: transmissionSig,
          webhook_id: env.PAYPAL_WEBHOOK_ID,
          webhook_event: JSON.parse(rawBody),
        }),
      },
    );
    const verifyData = await verifyRes.json();
    isVerified = verifyData.verification_status === "SUCCESS";
  } catch (e) {
    _log("paypal_webhook_verify_error", { error: String(e) });
    return new Response("Verification error", { status: 500 });
  }

  if (!isVerified) {
    _log("paypal_webhook_rejected", {
      reason: "firma inválida o PAYPAL_WEBHOOK_ID incorrecto",
    });
    return new Response("Forbidden: invalid signature", { status: 403 });
  }

  let event;
  try {
    event = JSON.parse(rawBody);
  } catch {
    return new Response("Bad Request: invalid JSON", { status: 400 });
  }

  const eventType = event.event_type || "";
  const resource = event.resource || {};
  const orderID =
    resource.id || resource.supplementary_data?.related_ids?.order_id || "";
  const customId =
    resource.purchase_units?.[0]?.custom_id || resource.custom_id || "";
  const amount =
    resource.amount?.value || resource.purchase_units?.[0]?.amount?.value || "";
  const currency =
    resource.amount?.currency_code ||
    resource.purchase_units?.[0]?.amount?.currency_code ||
    "";

  _log("paypal_webhook", {
    eventType,
    codigo: customId,
    amount,
    currency,
    orderID,
  });

  switch (eventType) {
    case "PAYMENT.CAPTURE.COMPLETED": {
      // Deja constancia del cobro; el cron verifica que exista la reserva
      const key = `paid:paypal:${customId || "NOCODE-" + orderID}`;
      await _kvPut(
        env.FAILED_BOOKINGS_KV,
        key,
        { at: Date.now(), code: customId, amount, currency, orderID },
        PAID_TTL,
      );
      break;
    }
    case "PAYMENT.CAPTURE.DENIED":
      console.warn(
        `❌ PAGO DENEGADO — Booking: ${customId} | ${amount} ${currency}`,
      );
      break;
    case "PAYMENT.CAPTURE.REVERSED":
      console.warn(
        `⚠️ PAGO REVERTIDO — Booking: ${customId} | ${amount} ${currency}`,
      );
      ctx.waitUntil(
        _telegram(
          env,
          `⚠️ <b>PAGO DE PAYPAL REVERTIDO / DISPUTA</b>\n\n🔖 <code>${_escH(customId || "(sin código)")}</code>\n💰 <b>${_escH(amount)} ${_escH(currency)}</b>\n🧾 Orden: <code>${_escH(orderID)}</code>`,
          { html: true },
        ),
      );
      break;
    default:
      _log("paypal_webhook_unhandled", { eventType });
  }

  // PayPal requiere un 200 rápido (< 5 s) o reintentará el webhook
  return new Response("OK", { status: 200 });
}

// ════════════════════════════════════════════════════════════════════
//  /process-payment  (Stripe + PayPal)
// ════════════════════════════════════════════════════════════════════
async function handleProcessPayment(request, env, ctx, corsHeaders) {
  if (request.method !== "POST")
    return _error(corsHeaders, 405, "Method Not Allowed");

  let body;
  try {
    body = await request.json();
  } catch {
    return _error(corsHeaders, 400, "Invalid JSON body");
  }

  let {
    method,
    action,
    amount,
    priceToken,
    currency = "USD",
    bookingCode,
    orderID,
    vehicle = "",
    customerName = "",
    customerPhone = "",
    customerEmail = "",
    origen = "",
    destino = "",
    fecha = "",
    hora = "",
    fechaRegreso = "",
    horaRegreso = "",
    pasajeros = "",
    tipoViaje = "",
    vuelo = "",
    vueloRegreso = "",
    precio = "",
    precioTotal = "",
    idioma = "",
    cupon = "",
    notas = "",
    totalExtras = "",
    extraStop = 0,
    extraStopR = 0,
    tramos = null,
    successUrl = "",
    cancelUrl = "",
    returnUrl = "",
    cancelPayPalUrl = "",
  } = body;

  // El sitio o el chatbot pueden mandar números o null (p. ej. precio: 128). Antes, .slice() sobre un
  // número lanzaba un error y el cliente no podía pagar (500). Se normaliza todo a texto una sola vez.
  const _txt = (v) => (v === null || v === undefined ? "" : String(v));
  vehicle = _txt(vehicle);
  customerName = _txt(customerName);
  customerPhone = _txt(customerPhone);
  customerEmail = _txt(customerEmail);
  origen = _txt(origen);
  destino = _txt(destino);
  fecha = _txt(fecha);
  hora = _txt(hora);
  fechaRegreso = _txt(fechaRegreso);
  horaRegreso = _txt(horaRegreso);
  pasajeros = _txt(pasajeros);
  tipoViaje = _txt(tipoViaje);
  vuelo = _txt(vuelo);
  vueloRegreso = _txt(vueloRegreso);
  precio = _txt(precio);
  precioTotal = _txt(precioTotal);
  idioma = _txt(idioma);
  cupon = _txt(cupon);
  notas = _txt(notas);
  // Bebidas y sillas → al inicio de las notas (más abajo, ya con las sillas del token firmado)
  let _sillasNotas = body.sillas;
  successUrl = _txt(successUrl);
  cancelUrl = _txt(cancelUrl);

  if (!method) return _error(corsHeaders, 400, "Missing: method");
  if (method === "paypal" && !action)
    return _error(corsHeaders, 400, "Missing: action");

  // PayPal apagado: respuesta clara + aviso (para enterarte si el sitio aún lo ofrece)
  if (method === "paypal" && !_paypalEnabled(env)) {
    _log("paypal_blocked", { action });
    ctx.waitUntil(
      _alertOnce(
        env,
        "alert:paypal_disabled",
        3600,
        "⚠️ <b>INTENTO DE PAGO CON PAYPAL</b>\n\nAlguien intentó pagar con PayPal, pero está deshabilitado en el Worker.\n" +
          "👉 <i>Revisa si el sitio o el chatbot aún lo ofrecen.</i>",
      ),
    );
    return _error(corsHeaders, 503, "PayPal is currently unavailable");
  }

  // Verificar el token de precio firmado por el servidor
  let tramosPago = null; // Multi-stop (sale del token firmado)
  let tarifaPago = ""; // ECONOMY / PREMIUM (sale del token firmado)
  let zonasPago = null; // zonas con las que se calculó el precio (salen del token firmado); las guarda el CRM
  let finalAmount = amount;
  let finalCurrency = (currency || "USD").toUpperCase();
  const _needsToken =
    (method === "stripe" && action === "create-checkout-session") ||
    (method === "paypal" && action === "create-order");
  if (_needsToken) {
    if (!env.PRICE_SECRET) {
      _log("config_error", { missing: "PRICE_SECRET" });
      ctx.waitUntil(
        _alertOnce(
          env,
          "alert:price_secret",
          3600,
          "🚨 <b>NO SE PUEDEN COBRAR RESERVAS</b>\n\nFalta la variable <code>PRICE_SECRET</code> en el Worker.",
        ),
      );
      return _error(corsHeaders, 500, "Server misconfigured");
    }
    if (!priceToken) return _error(corsHeaders, 400, "Missing: priceToken");
    const _tok = await _verifyToken(env.PRICE_SECRET, priceToken);
    if (!_tok)
      return _error(corsHeaders, 400, "Invalid or expired price token");
    finalAmount = String(_tok.amountDisplay);
    finalCurrency = _tok.currency;
    tarifaPago = _tok.tarifa ? _tarifa(_tok.tarifa) : "";
    // La descripción de Stripe (y metadata[vehicle], que usa el webhook de respaldo)
    // sale del TOKEN firmado, no de lo que mande el navegador.
    if (_tok.tramos) {
      // Multi-stop: el precio y el vehículo de cada tramo salen del TOKEN firmado, no del navegador.
      // Las sillas de cada tramo salen del TOKEN (lo que se cobró), no de lo que mande el navegador
      const _enviados = _normTramos(
        Array.isArray(tramos)
          ? tramos.map((t, i) => ({
              ...(t || {}),
              sillas: (_tok.tramos[i] || {}).sillas || null,
            }))
          : tramos,
      );
      if (
        !Array.isArray(_tok.tramos) ||
        _enviados.length !== _tok.tramos.length
      ) {
        return _error(corsHeaders, 400, "Legs do not match price token");
      }
      tramosPago = _enviados.map((t, i) => {
        const k = _tok.tramos[i];
        const q = parseInt(k.cantidad, 10) || 1;
        return {
          ...t,
          vehiculo:
            (q > 1 ? q + " × " : "") +
            k.vehiculo +
            (k.tarifa ? (k.tarifa === "PREMIUM" ? " · Premium" : " · Economy") : ""),
          precio: `$${k.amountDisplay} ${_tok.currency}`,
          precioLista: `$${k.listaDisplay !== undefined ? k.listaDisplay : k.amountDisplay} ${_tok.currency}`,
          descuento: String(k.descuento || 0),
          paradas: String(k.stops || 0),
          zonaOrigen: k.zonaOrigen || "",
          zonaDestino: k.zonaDestino || "",
        };
      });
      // Con varios tramos, cada uno lleva sus zonas en su propio dato de metadata
      if (tramosPago.length === 1) zonasPago = _tok.tramos[0];
      vehicle = `Multi-Route (${tramosPago.length} transfers)`;
    } else if (_tok.vehiculo) {
      const _q = parseInt(_tok.cantidad, 10) || 1;
      vehicle = (_q > 1 ? _q + " × " : "") + _tok.vehiculo;
      zonasPago = _tok;
    }
    // La tarifa queda a la vista en Stripe (descripción) y en los respaldos
    if (tarifaPago) vehicle += ` · ${tarifaPago === "PREMIUM" ? "Premium" : "Economy"}`;
    // Multi de UN solo traslado: todo el sistema lo trata como sencillo y lee las notas de arriba
    _sillasNotas = _tok.tramos
      ? _tok.tramos.length === 1
        ? _tok.tramos[0].sillas || null
        : null
      : _tok.sillas || null;
  }
  // también llegan a la metadata de Stripe (respaldo del webhook)
  notas = _conExtrasNotas(notas, body.bebidas, _sillasNotas).slice(0, 490);

  // Recargo por fecha: lo que se cotizó (token) debe coincidir con las fechas reales de la reserva.
  // Evita cotizar un día normal y pagar con fecha de temporada alta (o un sitio viejo sin fecha).
  if (_needsToken) {
    const { reglas: _reglasR } = await _ajustesPrecio(env, ctx);
    const _tokR = await _verifyToken(env.PRICE_SECRET, priceToken);
    const _mal = tramosPago
      ? tramosPago.some((t, i) => _recargoPct(_reglasR, t.fecha) !== (Number(((_tokR.tramos || [])[i] || {}).rec) || 0))
      : _recargoPct(_reglasR, fecha) !== (Number(_tokR.recIda) || 0) ||
        (String(_tokR.tipo || "").toUpperCase() === "REDONDO" &&
          _recargoPct(_reglasR, fechaRegreso) !== (Number(_tokR.recReg) || 0));
    if (_mal) {
      _log("recargo_no_coincide", { bookingCode, fecha, fechaRegreso });
      return _error(corsHeaders, 400, /^es/i.test(idioma)
        ? "El precio cambió para la fecha elegida. Vuelve a cotizar, por favor."
        : "The price changed for the selected date. Please quote again.");
    }
  }

  // Anticipación mínima: 1 h (5 h si se reserva de 1 a 5 a.m., hora de Cancún).
  // Solo al crear el cobro; el sitio ya no deja elegir esas horas, esto es la red de seguridad.
  if (_needsToken) {
    const _ant = tramosPago
      ? tramosPago.map((t) => _reglaAnticipacion(t.fecha, t.hora, idioma)).find(Boolean)
      : _reglaAnticipacion(fecha, hora, idioma);
    if (_ant) {
      _log("anticipacion_rechazada", { bookingCode, fecha, hora });
      return _error(corsHeaders, 400, _ant);
    }
  }

  // ── STRIPE ────────────────────────────────────────────────────────
  if (method === "stripe") {
    if (action === "retrieve-session") {
      try {
        const { sessionId } = body;
        if (!sessionId) return _error(corsHeaders, 400, "Missing: sessionId");

        const stripeHeaders = {
          Authorization: `Bearer ${env.STRIPE_SECRET_KEY}`,
        };

        const sessRes = await fetch(
          `https://api.stripe.com/v1/checkout/sessions/${sessionId}`,
          { headers: stripeHeaders },
        );
        const sess = await sessRes.json();
        if (sess.error) {
          return _json(corsHeaders, {
            last4: null,
            brand: null,
            payerEmail: null,
            status: null,
            _err: "sess:" + sess.error.message,
          });
        }

        const paymentIntentId =
          typeof sess.payment_intent === "string"
            ? sess.payment_intent
            : sess.payment_intent?.id || null;

        let last4 = null,
          brand = null,
          payerEmail = null;

        if (paymentIntentId) {
          const piRes = await fetch(
            `https://api.stripe.com/v1/payment_intents/${paymentIntentId}`,
            { headers: stripeHeaders },
          );
          const pi = await piRes.json();
          if (pi.error) {
            return _json(corsHeaders, {
              last4: null,
              brand: null,
              payerEmail: null,
              status: sess?.payment_status || null,
              _err: "pi:" + pi.error.message,
            });
          }

          const paymentMethodId =
            typeof pi.payment_method === "string"
              ? pi.payment_method
              : pi.payment_method?.id || null;

          if (paymentMethodId) {
            const pmRes = await fetch(
              `https://api.stripe.com/v1/payment_methods/${paymentMethodId}`,
              { headers: stripeHeaders },
            );
            const pm = await pmRes.json();
            last4 = pm?.card?.last4 || null;
            brand = pm?.card?.brand || null;
            payerEmail = pm?.paypal?.payer_email || null;
          }
        }

        if (!last4 && !payerEmail) {
          payerEmail = sess?.customer_details?.email || null;
        }

        return _json(corsHeaders, {
          last4,
          brand,
          payerEmail,
          status: sess?.payment_status || null,
        });
      } catch (e) {
        console.error("retrieve-session error:", e);
        return _error(corsHeaders, 500, "Could not retrieve session");
      }
    }

    // create-checkout-session
    try {
      const amountCents = Math.round(parseFloat(finalAmount) * 100);
      if (!isFinite(amountCents) || isNaN(amountCents) || amountCents < 50)
        return _error(corsHeaders, 400, "Invalid amount (min $0.50)");
      if (amountCents > (MAX_AMOUNT_BY_CURRENCY[finalCurrency] || 10000) * 100)
        return _error(corsHeaders, 400, "Amount exceeds maximum allowed");

      const VALID_CURRENCIES = ["USD", "MXN", "CAD"];
      if (!VALID_CURRENCIES.includes(finalCurrency))
        return _error(corsHeaders, 400, "Invalid currency");

      if (!successUrl || !cancelUrl) {
        return _error(corsHeaders, 400, "Missing: successUrl or cancelUrl");
      }
      if (!_isAllowedUrl(successUrl, env) || !_isAllowedUrl(cancelUrl, env)) {
        return _error(corsHeaders, 400, "Invalid redirect URL");
      }
      if (bookingCode && bookingCode.length > 50)
        return _error(corsHeaders, 400, "Invalid bookingCode");
      if (vehicle && vehicle.length > 100)
        return _error(corsHeaders, 400, "Invalid vehicle");

      const stripeRes = await fetch(
        "https://api.stripe.com/v1/checkout/sessions",
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${env.STRIPE_SECRET_KEY}`,
            "Content-Type": "application/x-www-form-urlencoded",
          },
          body: new URLSearchParams(_sinVaciosMulti({
            mode: "payment",
            "payment_method_types[]": "card",
            // Sin conversión automática de Stripe: el cliente paga en la moneda que eligió en el sitio,
            // con nuestro tipo de cambio (MXN/CAD ya vienen calculados en el token)
            "adaptive_pricing[enabled]": "false",
            "line_items[0][price_data][currency]": finalCurrency.toLowerCase(),
            "line_items[0][price_data][unit_amount]": String(amountCents),
            "line_items[0][price_data][product_data][name]": `Luxury Transfers Riviera`,
            "line_items[0][price_data][product_data][description]":
              vehicle || "Transfer Privado",
            "line_items[0][quantity]": "1",
            success_url: successUrl,
            cancel_url: cancelUrl,
            "metadata[bookingCode]": bookingCode || "",
            "metadata[vehicle]": vehicle || "",
            "metadata[customerName]": customerName.slice(0, 100),
            "metadata[customerPhone]": customerPhone.slice(0, 50),
            "metadata[customerEmail]": customerEmail.slice(0, 200),
            "metadata[origen]": origen.slice(0, 490),
            "metadata[destino]": destino.slice(0, 490),
            "metadata[fecha]": fecha.slice(0, 20),
            "metadata[hora]": hora.slice(0, 10),
            "metadata[fechaRegreso]": fechaRegreso.slice(0, 20),
            "metadata[horaRegreso]": horaRegreso.slice(0, 10),
            "metadata[pasajeros]": String(pasajeros).slice(0, 10),
            "metadata[tipoViaje]": tipoViaje.slice(0, 20),
            "metadata[vuelo]": vuelo.slice(0, 50),
            "metadata[vueloRegreso]": vueloRegreso.slice(0, 50),
            "metadata[precio]": precio.slice(0, 50),
            "metadata[precioTotal]": precioTotal.slice(0, 50),
            "metadata[idioma]": idioma.slice(0, 5),
            "metadata[cupon]": cupon.slice(0, 50),
            "metadata[notas]": notas.slice(0, 490),
            "metadata[totalExtras]": String(totalExtras).slice(0, 100),
            "metadata[extraStop]": String(extraStop).slice(0, 10),
            "metadata[extraStopR]": String(extraStopR).slice(0, 10),
            "metadata[tarifa]": tarifaPago,
            ...(zonasPago
              ? {
                  "metadata[zonaOrigen]": String(zonasPago.zonaOrigen || ""),
                  "metadata[zonaDestino]": String(zonasPago.zonaDestino || ""),
                }
              : {}),
            "payment_intent_data[metadata][bookingCode]": bookingCode || "",
            "payment_intent_data[metadata][vehicle]": vehicle || "",
            "payment_intent_data[metadata][customerName]": customerName.slice(
              0,
              100,
            ),
            "payment_intent_data[metadata][customerPhone]": customerPhone.slice(
              0,
              50,
            ),
            "payment_intent_data[metadata][customerEmail]": customerEmail.slice(
              0,
              200,
            ),
            "payment_intent_data[metadata][origen]": origen.slice(0, 490),
            "payment_intent_data[metadata][destino]": destino.slice(0, 490),
            "payment_intent_data[metadata][fecha]": fecha.slice(0, 20),
            "payment_intent_data[metadata][hora]": hora.slice(0, 10),
            "payment_intent_data[metadata][precioTotal]": precioTotal.slice(
              0,
              50,
            ),
            "payment_intent_data[metadata][tipoViaje]": tipoViaje.slice(0, 20),
            "payment_intent_data[metadata][tarifa]": tarifaPago,
            ..._metaTramos(tramosPago),
            locale: "auto",
          }, !!tramosPago)),
        },
      );

      const session = await stripeRes.json();
      if (session.error || !session.url) {
        console.error("Stripe session error:", session.error);
        return _error(
          corsHeaders,
          502,
          "Payment session could not be created. Please try again.",
        );
      }
      return _json(corsHeaders, { url: session.url, sessionId: session.id });
    } catch (e) {
      console.error("Stripe error:", e);
      return _error(corsHeaders, 500, "Internal Stripe error");
    }
  }

  // ── PAYPAL: create-order ─────────────────────────────────────────
  if (method === "paypal" && action === "create-order") {
    try {
      const amountNum = parseFloat(finalAmount);
      if (!isFinite(amountNum) || isNaN(amountNum) || amountNum <= 0)
        return _error(corsHeaders, 400, "Invalid amount");
      if (amountNum > 100000)
        return _error(corsHeaders, 400, "Amount exceeds maximum allowed");
      const VALID_CURRENCIES_PP = ["USD", "MXN", "CAD"];
      if (!VALID_CURRENCIES_PP.includes(finalCurrency))
        return _error(corsHeaders, 400, "Invalid currency");
      if (bookingCode && bookingCode.length > 50)
        return _error(corsHeaders, 400, "Invalid bookingCode");
      if (vehicle && vehicle.length > 100)
        return _error(corsHeaders, 400, "Invalid vehicle");

      const accessToken = await _getPayPalToken(env);
      const orderRes = await fetch(`${_paypalBase(env)}/v2/checkout/orders`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "Content-Type": "application/json",
          "PayPal-Request-Id": `LTR-${bookingCode || Date.now()}`,
        },
        body: JSON.stringify({
          intent: "CAPTURE",
          purchase_units: [
            {
              amount: {
                currency_code: finalCurrency,
                value: parseFloat(finalAmount).toFixed(2),
              },
              custom_id: bookingCode || "",
              description: `Luxury Transfers Riviera — ${vehicle || "Transfer Privado"}`,
            },
          ],
          application_context: {
            brand_name: "Luxury Transfers Riviera",
            shipping_preference: "NO_SHIPPING",
            user_action: "PAY_NOW",
            return_url:
              returnUrl && _isAllowedUrl(returnUrl, env)
                ? returnUrl
                : `${_allowedOrigins(env)[0]}/?payment=paypal-success`,
            cancel_url:
              cancelPayPalUrl && _isAllowedUrl(cancelPayPalUrl, env)
                ? cancelPayPalUrl
                : `${_allowedOrigins(env)[0]}/?payment=cancelled`,
          },
        }),
      });

      const order = await orderRes.json();
      if (order.error || !order.id) {
        console.error("PayPal create-order error:", order);
        return _error(
          corsHeaders,
          502,
          order.message || "PayPal create-order failed",
        );
      }
      return _json(corsHeaders, { orderID: order.id, status: order.status });
    } catch (e) {
      console.error("PayPal create-order error:", e);
      return _error(corsHeaders, 500, "Internal PayPal error");
    }
  }

  // ── PAYPAL: capture-order ────────────────────────────────────────
  if (method === "paypal" && action === "capture-order") {
    try {
      if (!orderID) return _error(corsHeaders, 400, "Missing: orderID");
      if (!/^[A-Z0-9]{5,30}$/i.test(orderID))
        return _error(corsHeaders, 400, "Invalid orderID format");

      const accessToken = await _getPayPalToken(env);
      const captureRes = await fetch(
        `${_paypalBase(env)}/v2/checkout/orders/${orderID}/capture`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${accessToken}`,
            "Content-Type": "application/json",
            "PayPal-Request-Id": `CAP-${orderID}`,
          },
          body: "{}",
        },
      );

      const capture = await captureRes.json();
      if (capture.error || !capture.status) {
        console.error("PayPal capture error:", capture);
        return _error(
          corsHeaders,
          502,
          capture.message || "PayPal capture failed",
        );
      }
      return _json(corsHeaders, {
        status: capture.status,
        orderID: capture.id,
        payerID: capture.payer?.payer_id || "",
        payerEmail: capture.payer?.email_address || "",
        captures: capture.purchase_units?.[0]?.payments?.captures || [],
      });
    } catch (e) {
      console.error("PayPal capture error:", e);
      return _error(corsHeaders, 500, "Internal PayPal capture error");
    }
  }

  return _error(corsHeaders, 400, `Unknown method/action: ${method}/${action}`);
}
// ════════════════════════════════════════════════════════════════════
//  /crm-voucher — datos del voucher para pagos hechos con enlace del CRM
// ════════════════════════════════════════════════════════════════════
async function handleCrmVoucher(request, env, ctx, corsHeaders) {
  if (request.method !== "POST")
    return _error(corsHeaders, 405, "Method Not Allowed");

  let body;
  try {
    body = await request.json();
  } catch {
    return _error(corsHeaders, 400, "Invalid JSON body");
  }
  const sessionId = String(body.sessionId || "");
  if (!/^cs_(test|live)_[A-Za-z0-9]+$/.test(sessionId))
    return _error(corsHeaders, 400, "Invalid sessionId");

  try {
    // 1) Stripe es la fuente de verdad: la sesión debe estar pagada. Una sola llamada trae también la tarjeta.
    const sessRes = await fetch(
      `https://api.stripe.com/v1/checkout/sessions/${sessionId}?expand[]=payment_intent.payment_method`,
      { headers: { Authorization: `Bearer ${env.STRIPE_SECRET_KEY}` } },
    );
    const sess = await sessRes.json();
    if (sess.error) return _error(corsHeaders, 404, "Session not found");
    if (sess.payment_status !== "paid")
      return _error(corsHeaders, 402, "Payment not completed");

    const pagoId = parseInt(sess.metadata?.crmPagoId, 10);
    if (!pagoId) return _error(corsHeaders, 404, "Not a CRM payment");

    // 2) Datos de la reserva desde el CRM.
    //    COPIA de manejarSesionCrm: la URL base del CRM y el encabezado del token de servicio.
    const crmUrl = `${String(env.CRM_API_URL).replace(/\/+$/, "")}/pagos/${pagoId}/voucher-enlace?sesion=${encodeURIComponent(sessionId)}`;
    const crmInit = {
      headers: { Authorization: `Bearer ${env.CRM_API_TOKEN}` },
      signal: AbortSignal.timeout(10000),
    };
    const crmRes = env.CRM_SERVICE
      ? await env.CRM_SERVICE.fetch(crmUrl, crmInit)
      : await fetch(crmUrl, crmInit);
    if (!crmRes.ok) return _error(corsHeaders, 502, "CRM unavailable");
    const { datos, cobro } = await crmRes.json();
    if (!datos) return _error(corsHeaders, 404, "Booking not found");

    // 3) Etiqueta de pago: "Visa **** 4242", y si fue un anticipo, cuánto se pagó y cuánto falta
    const card = sess.payment_intent?.payment_method?.card;
    let pagoLabel = "";
    if (card?.last4) {
      const marca = (card.brand || "card").toString();
      pagoLabel = `${marca.charAt(0).toUpperCase() + marca.slice(1)} **** ${card.last4}`;
    }
    if (cobro && cobro.saldo > 0.005) {
      const es = datos.idioma !== "en";
      const m = (n) => `$${Math.round(n * 100) / 100} ${cobro.moneda}`;
      const resto = es
        ? `Anticipo ${m(cobro.monto)} · Saldo pendiente ${m(cobro.saldo)}`
        : `Deposit ${m(cobro.monto)} · Balance due ${m(cobro.saldo)}`;
      pagoLabel = pagoLabel ? `${pagoLabel} · ${resto}` : resto;
    }
    if (pagoLabel) datos.pagoLabel = pagoLabel;

    return _json(corsHeaders, { datos, pagoLabel });
  } catch (e) {
    console.error("crm-voucher error:", e);
    return _error(corsHeaders, 500, "Could not load voucher");
  }
}
// ════════════════════════════════════════════════════════════════════
//  CUPONES — los administra el CRM; VALID_COUPONS queda solo como respaldo
// ════════════════════════════════════════════════════════════════════
const COUPON_CRM_TIMEOUT_MS = 3000;

// Id de ancla (entero) o null. El sitio manda los ids de zoneAnchors.json.
function _anchorId(v) {
  const s = v === null || v === undefined ? "" : String(v).trim();
  return /^\d{1,6}$/.test(s) ? parseInt(s, 10) : null;
}

// Llama al CRM (service binding si existe). Lanza si hay timeout o error de red.
async function _crmCouponFetch(env, path, init = {}) {
  const url = `${String(env.CRM_API_URL).replace(/\/+$/, "")}${path}`;
  const opts = {
    ...init,
    headers: {
      ...(init.headers || {}),
      Authorization: `Bearer ${env.CRM_API_TOKEN || ""}`,
    },
    signal:
      init.signal ||
      AbortSignal.timeout(_envInt(env.COUPON_CRM_TIMEOUT_MS, COUPON_CRM_TIMEOUT_MS)),
  };
  return env.CRM_SERVICE ? env.CRM_SERVICE.fetch(url, opts) : fetch(url, opts);
}

async function _crmCouponFailed(env, status, error) {
  _log("coupon_crm_failed", { status, error });
  if (status === 401 || status === 403) {
    await _alertOnce(
      env,
      "alert:coupon_crm_auth",
      3600,
      `🚨 <b>EL CRM RECHAZÓ EL TOKEN AL VALIDAR CUPONES</b>\n\n❌ HTTP ${status}\n👉 Revisa <code>CRM_API_TOKEN</code>.\n\n` +
        `<i>Mientras tanto se usa el respaldo</i> <code>VALID_COUPONS</code>.`,
    );
  }
}

// Pregunta al CRM. Devuelve { valid, discount, code, motivo } o null si el CRM no pudo responder.
async function _validarCuponCRM(env, code, anclaO, anclaD, tramos) {
  if (!env.CRM_API_URL) return null;
  try {
    const res = await _crmCouponFetch(env, "/cupones/validar", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        codigo: code,
        anclaOrigen: anclaO,
        anclaDestino: anclaD,
        ...(tramos >= 2 ? { tramos } : {}),
      }),
    });
    if (!res.ok) {
      await _crmCouponFailed(env, res.status, "");
      return null;
    }
    const data = await res.json();
    return data && typeof data.valid === "boolean" ? data : null;
  } catch (e) {
    await _crmCouponFailed(env, 0, String(e).slice(0, 150));
    return null;
  }
}

// CRM primero; si el CRM no responde, respaldo con la variable VALID_COUPONS.
// Un "no" del CRM es definitivo: el respaldo solo se usa cuando el CRM no contesta.
async function _resolverCupon(env, code, anclaO, anclaD, tramos) {
  const crm = await _validarCuponCRM(env, code, anclaO, anclaD, tramos);
  if (crm) {
    const d = Number(crm.discount);
    if (crm.valid && Number.isFinite(d) && d > 0 && d <= 100) {
      return { valid: true, discount: d, code: crm.code || code, via: "crm" };
    }
    return {
      valid: false,
      discount: 0,
      code,
      via: "crm",
      reason: crm.motivo || "invalid",
    };
  }
  let coupons = {};
  try {
    coupons = JSON.parse(env.VALID_COUPONS || "{}");
  } catch {}
  const d = Number(coupons[code]);
  if (Number.isFinite(d) && d > 0 && d <= 100)
    return { valid: true, discount: d, code, via: "fallback" };
  return { valid: false, discount: 0, code, via: "fallback" };
}

// ════════════════════════════════════════════════════════════════════
//  /validate-coupon   body: { code, anclaOrigen?, anclaDestino? }
// ════════════════════════════════════════════════════════════════════
async function handleValidateCoupon(request, env, corsHeaders) {
  if (request.method !== "POST")
    return _error(corsHeaders, 405, "Method Not Allowed");

  const ip = request.headers.get("CF-Connecting-IP") || "unknown";
  const limited = await _rateLimit(env.RATE_LIMIT_KV, `coupon:${ip}`, 10, 60);
  if (limited) {
    await _contarBloqueo(env, "cupones", ip);
    return _error(corsHeaders, 429, "Too many requests. Try again later.");
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return _error(corsHeaders, 400, "Invalid JSON body");
  }

  const code = (body.code || "").toString().trim().toUpperCase();
  if (!code) return _error(corsHeaders, 400, "Missing: code");
  if (code.length > 50)
    return _json(corsHeaders, { valid: false, discount: 0 });

  // Multi-stop: el cupón se valida UNA vez, sin anclas, indicando cuántos tramos son (el CRM decide mínimos).
  const _nT = Math.min(MAX_TRAMOS, parseInt(body.tramos, 10) || 1);
  const r =
    _nT >= 2
      ? await _resolverCupon(env, code, null, null, _nT)
      : await _resolverCupon(
          env,
          code,
          _anchorId(body.anclaOrigen),
          _anchorId(body.anclaDestino),
        );
  if (!r.valid)
    return _json(corsHeaders, { valid: false, discount: 0, reason: r.reason });
  return _json(corsHeaders, {
    valid: true,
    discount: r.discount,
    code: r.code,
  });
}

// ════════════════════════════════════════════════════════════════════
//  /page-coupon?o=<anclaOrigen>&d=<anclaDestino>  → cupón del popup de esa página
// ════════════════════════════════════════════════════════════════════
async function handlePageCoupon(request, env, corsHeaders) {
  if (request.method !== "GET")
    return _error(corsHeaders, 405, "Method Not Allowed");

  const url = new URL(request.url);
  const o = _anchorId(url.searchParams.get("o"));
  const d = _anchorId(url.searchParams.get("d"));

  if (env.CRM_API_URL) {
    try {
      const qs = new URLSearchParams();
      if (o !== null) qs.set("o", String(o));
      if (d !== null) qs.set("d", String(d));
      const res = await _crmCouponFetch(env, `/cupones/popup?${qs}`);
      if (res.ok) {
        const data = await res.json();
        return _json(
          corsHeaders,
          { code: data.code || null, discount: Number(data.discount) || 0 },
          200,
          { "Cache-Control": "public, max-age=60" },
        );
      }
      await _crmCouponFailed(env, res.status, "");
    } catch (e) {
      await _crmCouponFailed(env, 0, String(e).slice(0, 150));
    }
  }

  // El CRM no respondió: el popup global de siempre, si sigue existiendo en la variable.
  let coupons = {};
  try {
    coupons = JSON.parse(env.VALID_COUPONS || "{}");
  } catch {}
  const d10 = Number(coupons["LTR-10"]);
  const body =
    Number.isFinite(d10) && d10 > 0 && d10 <= 100
      ? { code: "LTR-10", discount: d10, fallback: true }
      : { code: null, discount: 0, fallback: true };
  return _json(corsHeaders, body, 200, { "Cache-Control": "no-store" });
}

// ════════════════════════════════════════════════════════════════════
//  /check-payment
// ════════════════════════════════════════════════════════════════════
async function handleCheckPayment(request, env, corsHeaders) {
  if (request.method !== "POST")
    return _error(corsHeaders, 405, "Method Not Allowed");

  let body;
  try {
    body = await request.json();
  } catch {
    return _error(corsHeaders, 400, "Invalid JSON body");
  }

  const { bookingCode, sessionId } = body;
  if (!bookingCode && !sessionId)
    return _error(corsHeaders, 400, "Missing: bookingCode or sessionId");
  if (
    bookingCode &&
    (bookingCode.length > 50 || !/^[A-Z0-9\-]{3,50}$/i.test(bookingCode))
  ) {
    return _error(corsHeaders, 400, "Invalid bookingCode");
  }

  try {
    if (sessionId && /^cs_[a-zA-Z0-9_]+$/.test(sessionId)) {
      const sessRes = await fetch(
        `https://api.stripe.com/v1/checkout/sessions/${sessionId}`,
        { headers: { Authorization: `Bearer ${env.STRIPE_SECRET_KEY}` } },
      );
      const sess = await sessRes.json();
      if (sess.payment_status === "paid") {
        return _json(corsHeaders, { paid: true, via: "stripe-session" });
      }
    }

    if (bookingCode) {
      const query = `metadata['bookingCode']:'${bookingCode}' AND status:'succeeded'`;
      const searchRes = await fetch(
        `https://api.stripe.com/v1/payment_intents/search?` +
          new URLSearchParams({ query, limit: "1" }),
        { headers: { Authorization: `Bearer ${env.STRIPE_SECRET_KEY}` } },
      );
      const searchData = await searchRes.json();
      if (searchData.data && searchData.data.length > 0) {
        return _json(corsHeaders, { paid: true, via: "stripe-search" });
      }
    }

    return _json(corsHeaders, { paid: false });
  } catch (e) {
    console.error("check-payment error:", e);
    return _json(corsHeaders, { paid: false }); // fail open — muestra botones de pago
  }
}

// ════════════════════════════════════════════════════════════════════
//  /calculate-price
// ════════════════════════════════════════════════════════════════════
// Misma fórmula que cp() del front: unidad convertida y redondeada × cantidad,
// cupón sobre el total UNA sola vez, paradas al final ($25 / $500 MXN / $40 CAD cada una).
// ── Tarifas Economy / Premium ──
// Economy = precio de lista de siempre. Premium = lista + PREMIUM_PCT %, redondeado a dólares enteros
// POR VEHÍCULO Y POR TRAYECTO, antes de convertir de moneda (el front hace exactamente lo mismo).
// Bebidas de cortesía (Premium en LUXURY VIP): { agua, refresco, cerveza } → "Bebidas: Agua x2, Cerveza x1"
// Se agregan al inicio de las notas para que salgan en Sheet, correos, Telegram y Stripe sin tocar el Apps Script.
function _bebidasTxt(b) {
  if (!b || typeof b !== "object" || Array.isArray(b)) return "";
  const nombres = { agua: "Agua", refresco: "Refresco", cerveza: "Cerveza" };
  const partes = [];
  for (const k of Object.keys(nombres)) {
    const n = parseInt(b[k], 10);
    if (Number.isFinite(n) && n > 0 && n <= 100) partes.push(`${nombres[k]} x${n}`);
  }
  return partes.length ? "Bebidas: " + partes.join(", ") : "";
}

// { bebe, nino, booster } → { sillas: {...} | null, n: total }
function _normSillas(s) {
  const out = {};
  let n = 0;
  if (s && typeof s === "object" && !Array.isArray(s)) {
    for (const k of Object.keys(SILLA_TIPOS)) {
      const v = parseInt(s[k], 10);
      if (Number.isFinite(v) && v > 0 && v <= 100) {
        out[k] = v;
        n += v;
      }
    }
  }
  return { sillas: n ? out : null, n };
}
// "Sillas: Bebé 0-1 x1, Booster 4+ x2" (va al inicio de las notas: Sheet, correos, Telegram, Stripe)
function _sillasTxt(s) {
  const { sillas } = _normSillas(s);
  if (!sillas) return "";
  return "Sillas: " + Object.keys(sillas).map((k) => `${SILLA_TIPOS[k]} x${sillas[k]}`).join(", ");
}
// Precio de UNA silla en la moneda elegida (mismo cálculo que cards.js / multi-checkout.js)
function _sillaLocal(usd, cur, tcMXN, tcCAD) {
  if (cur === "MXN") return Math.round(usd * tcMXN);
  if (cur === "CAD") return Math.round(usd * tcCAD);
  return usd;
}
// Agrega "Bebidas: …" y "Sillas: …" al inicio de las notas (sin repetirlos si ya están)
function _conExtrasNotas(notas, bebidas, sillas) {
  const n = String(notas || "");
  const pre = [_bebidasTxt(bebidas), _sillasTxt(sillas)].filter((x) => x && !n.includes(x));
  return pre.length ? pre.join(" · ") + (n ? " · " + n : "") : n;
}
// Lo que se agregó al inicio de las notas (para la metadata de Stripe de cada tramo)
function _prefijoExtras(notas) {
  const out = [];
  for (const p of String(notas || "").split(" · ")) {
    if (/^(Bebidas|Sillas):/.test(p)) out.push(p);
    else break;
  }
  return out.join(" · ");
}

// ── Tipo de cambio y aumentos de precio (Premium y fechas especiales) ──
// Los decide el administrador en el CRM (Configuración → Tipo de cambio y Precios del sitio). Orden:
//   1) CRM (se recuerda 30 s)   2) lo último que se leyó del CRM (memoria o KV)
//   3) las variables del Worker o, si no existen, PRECIOS_DEFECTO (y llega un aviso)
// En el caso 3 el tipo de cambio es el MÁS ALTO entre la variable y el valor por defecto, para no cobrar de menos.
// premiumPct y recargos deben ser los mismos que los valores por defecto de api/src/lib/config.ts
const PRECIOS_DEFECTO = {
  tcMXN: 19.5, // tasas de producción en dic 2026
  tcCAD: 1.46,
  premiumPct: 15,
  recargos: '[{"desde":"2026-12-31","hasta":"2027-01-01","pct":10}]',
};
const PRECIOS_CACHE_MS = 30000;
const PRECIOS_KV = "crmprecios";
// Una tasa fuera de estos límites es un error de captura: se ignora y se sigue con la última buena.
const TC_RANGO = { tcMXN: [10, 40], tcCAD: [1, 2.5] };
const _tcOk = (k, n) => typeof n === "number" && n >= TC_RANGO[k][0] && n <= TC_RANGO[k][1];
const _preciosTxt = (a) => JSON.stringify([a.tcMXN, a.tcCAD, a.premiumPct, a.reglas]);
let _preciosMem = null; // { tcMXN, tcCAD, premiumPct, reglas, hasta, delCrm }

async function _ajustesPrecio(env, ctx) {
  if (_preciosMem && Date.now() < _preciosMem.hasta) return _preciosMem;
  const recordar = (a, delCrm) =>
    (_preciosMem = {
      tcMXN: a.tcMXN,
      tcCAD: a.tcCAD,
      premiumPct: a.premiumPct,
      reglas: a.reglas,
      hasta: Date.now() + PRECIOS_CACHE_MS,
      delCrm,
    });
  const kv = env.FAILED_BOOKINGS_KV;

  if (env.CRM_API_URL) {
    try {
      const res = await _crmCouponFetch(env, "/config/precios");
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const d = await res.json();
      const pct = d.premium_pct;
      if (typeof pct !== "number" || !(pct >= 0 && pct <= 100)) throw new Error("premium_pct inválido");
      if (!_tcOk("tcMXN", d.tc_mxn) || !_tcOk("tcCAD", d.tc_cad)) throw new Error("tipo de cambio inválido");
      const a = { tcMXN: d.tc_mxn, tcCAD: d.tc_cad, premiumPct: pct, reglas: _leerRecargos(d.recargos) };
      const nuevo = !_preciosMem || !_preciosMem.delCrm || _preciosTxt(_preciosMem) !== _preciosTxt(a);
      if (nuevo) ctx.waitUntil(_guardarPreciosKv(kv, a));
      return recordar(a, true);
    } catch (e) {
      _log("crm_precios_error", { error: String(e).slice(0, 150) });
    }
    const g = _preciosMem && _preciosMem.delCrm ? _preciosMem : await _kvGetJSON(kv, PRECIOS_KV);
    if (g && Array.isArray(g.reglas) && _tcOk("tcMXN", g.tcMXN) && _tcOk("tcCAD", g.tcCAD)) {
      ctx.waitUntil(_avisoPreciosCopia(env, g));
      return recordar(g, true);
    }
  }

  const tc = {
    tcMXN: Math.max(parseFloat(env.TIPO_CAMBIO_MXN) || 0, PRECIOS_DEFECTO.tcMXN),
    tcCAD: Math.max(parseFloat(env.TIPO_CAMBIO_CAD) || 0, PRECIOS_DEFECTO.tcCAD),
  };
  const r = _recargosEnv(env);
  if (r.error) {
    _log("recargos_config_error", { error: r.error });
    ctx.waitUntil(_alertOnce(env, "alert:recargos_config", 3600,
      "⚠️ <b>RECARGOS POR FECHA DESACTIVADOS</b>\n\nEl CRM no respondió y la variable <code>RECARGOS_FECHAS</code> del Worker está mal escrita, así que no se está aplicando ningún aumento.\n<blockquote>" +
        _escH(r.error.slice(0, 200)) + "</blockquote>\n👉 <i>Revísala en Cloudflare → Worker → Settings → Variables and Secrets.</i>"));
  } else if (env.CRM_API_URL) {
    ctx.waitUntil(_alertOnce(env, "alert:precios_respaldo", 3600,
      "⚠️ <b>PRECIOS CON VALORES DE RESPALDO</b>\n\nNo se pudieron leer del CRM el tipo de cambio ni los aumentos, así que se cotiza con los valores de respaldo del Worker.\n" +
        `💱 1 USD = <b>${tc.tcMXN} MXN</b> · <b>${tc.tcCAD} CAD</b>\n⭐ Premium: <b>+${_premiumPct(env)}%</b>\n📅 Periodos con recargo: <b>${r.reglas.length}</b>\n👉 <i>Revisa que el CRM responda y que tenga la última versión.</i>`));
  }
  return recordar({ ...tc, premiumPct: _premiumPct(env), reglas: r.reglas }, false);
}
// Se cotiza con la última copia del CRM. Un tropiezo suelto no importa; si a los 15 min sigue fallando, se avisa,
// porque el tipo de cambio puede quedarse viejo.
async function _avisoPreciosCopia(env, a) {
  const kv = env.FAILED_BOOKINGS_KV;
  const f = await _kvGetJSON(kv, "crmprecios_falla");
  if (!f) return void (await _kvPut(kv, "crmprecios_falla", { at: Date.now() }, 3600));
  if (Date.now() - f.at < 15 * 60 * 1000) return;
  await _alertOnce(env, "alert:precios_copia", 6 * 3600,
    "⚠️ <b>PRECIOS CON LA ÚLTIMA COPIA DEL CRM</b>\n\nEl CRM lleva un rato sin responder. El sitio sigue cobrando con los últimos valores que puso el administrador:\n" +
      `💱 1 USD = <b>${a.tcMXN} MXN</b> · <b>${Math.round(a.tcCAD * 10000) / 10000} CAD</b>\n⭐ Premium: <b>+${a.premiumPct}%</b>\n📅 Periodos con recargo: <b>${a.reglas.length}</b>\n👉 <i>Revisa el CRM. Si el dólar cambió mucho, no se puede actualizar hasta que vuelva.</i>`);
}
// Respaldo en KV: solo se escribe si cambió o si la copia tiene más de 30 días (vence al año)
async function _guardarPreciosKv(kv, a) {
  const g = await _kvGetJSON(kv, PRECIOS_KV);
  const igual = g && _preciosTxt(g) === _preciosTxt(a);
  if (igual && Date.now() - g.at < 30 * 24 * 3600 * 1000) return;
  await _kvPut(kv, PRECIOS_KV, { ...a, at: Date.now() }, 365 * 24 * 3600);
}

function _premiumPct(env) {
  if (!String(env.PREMIUM_PCT || "").trim()) return PRECIOS_DEFECTO.premiumPct;
  const p = parseFloat(env.PREMIUM_PCT);
  return Number.isFinite(p) && p > 0 && p <= 100 ? p : 0;
}
function _tarifa(v) {
  return String(v || "").trim().toUpperCase() === "PREMIUM" ? "PREMIUM" : "ECONOMY";
}
function _unitTarifa(unitUSDBase, premiumPct) {
  return premiumPct > 0 ? Math.round(unitUSDBase * (1 + premiumPct / 100)) : unitUSDBase;
}

// ── Recargo por fechas especiales (temporada alta) ──
// Formato (en el CRM y en la variable de respaldo RECARGOS_FECHAS): arreglo JSON. Se aplica por FECHA DEL SERVICIO (hora de Cancún), por trayecto:
//   [{"desde":"2026-12-31","hasta":"2027-01-01","pct":10}]
// Sube el precio de lista del vehículo ANTES de la tarifa Premium y del cupón (sillas y paradas no cambian),
// redondeado a dólares enteros. Si dos reglas coinciden se usa la mayor (no se suman).
// El sitio lee las mismas reglas de /config, así la tarjeta y el cobro siempre coinciden.
// Si se usa la variable y está mal escrita NO se aplica ningún recargo y llega un aviso a Telegram (1 por hora).
function _fechaRecOk(f) {
  return typeof f === "string" && /^\d{4}-\d{2}-\d{2}$/.test(f) && !isNaN(Date.parse(f + "T00:00:00Z"));
}
// Lanza si alguna regla está mal
function _leerRecargos(arr) {
  if (!Array.isArray(arr)) throw new Error("los recargos no son un arreglo [ ]");
  return arr.map((r) => {
    const pct = Number(r && r.pct);
    const desde = r && _fechaRecOk(r.desde) ? r.desde : null;
    const hasta = r && _fechaRecOk(r.hasta) ? r.hasta : desde;
    if (!desde || !(pct > 0 && pct <= 100) || hasta < desde) throw new Error("regla inválida: " + JSON.stringify(r).slice(0, 80));
    return { desde, hasta, pct };
  });
}
function _recargosEnv(env) {
  const raw = String(env.RECARGOS_FECHAS || "").trim() || PRECIOS_DEFECTO.recargos;
  try {
    return { reglas: _leerRecargos(JSON.parse(raw)), error: null };
  } catch (e) {
    return { reglas: [], error: String((e && e.message) || e) };
  }
}
// % de recargo para una fecha "AAAA-MM-DD" (0 si no hay)
function _recargoPct(reglas, fecha) {
  if (!_fechaRecOk(fecha)) return 0;
  let p = 0;
  for (const r of reglas) if (fecha >= r.desde && fecha <= r.hasta && r.pct > p) p = r.pct;
  return p;
}
function _conRecargo(usd, pct) {
  return pct > 0 ? Math.round(usd * (1 + pct / 100)) : usd;
}

function _calcularMontos(unitUSDBase, o) {
  // recIda / recReg: % de recargo por fecha de la ida y del regreso (0 = sin recargo)
  const unitBase = _unitTarifa(_conRecargo(unitUSDBase, o.recIda || 0), o.premiumPct || 0);
  const unitUSD = o.redondo
    ? unitBase + _unitTarifa(_conRecargo(unitUSDBase, o.recReg || 0), o.premiumPct || 0)
    : unitBase;
  const baseUSD = unitUSD * o.cantidad;
  const stopsTot = o.stops + o.stopsR;
  const aplicar = (base) =>
    o.discountPct > 0 ? Math.round(base * (1 - o.discountPct / 100)) : base;
  // Sillas para bebé: sin descuento, precio por silla según sencillo / redondo
  const nS = o.sillas || 0;
  const sillaUSD = o.redondo ? SILLA_USD_REDONDO : SILLA_USD_SENCILLO;
  const sillasLocal = nS * _sillaLocal(sillaUSD, o.cur, o.tcMXN, o.tcCAD);
  const totalUSD = aplicar(baseUSD) + stopsTot * 25 + nS * sillaUSD;
  let amountDisplay;
  if (o.cur === "MXN")
    amountDisplay =
      aplicar(Math.round(unitUSD * o.tcMXN) * o.cantidad) + stopsTot * 500 + sillasLocal;
  else if (o.cur === "CAD")
    amountDisplay =
      aplicar(Math.round(unitUSD * o.tcCAD) * o.cantidad) + stopsTot * 40 + sillasLocal;
  else amountDisplay = totalUSD;
  return { amountDisplay, totalUSD };
}

async function handleCalculatePrice(request, env, ctx, corsHeaders) {
  if (request.method !== "POST")
    return _error(corsHeaders, 405, "Method Not Allowed");

  let body;
  try {
    body = await request.json();
  } catch {
    return _error(corsHeaders, 400, "Invalid JSON");
  }

  if (!Object.keys(TARIFAS_MATRIZ_USD).length) {
    _log("config_error", { missing: "TARIFAS_MATRIZ_USD" });
    return _error(corsHeaders, 500, "Pricing table not loaded");
  }
  if (!env.PRICE_SECRET) {
    _log("config_error", { missing: "PRICE_SECRET" });
    return _error(corsHeaders, 500, "Server misconfigured");
  }

  // Multi-stop: varios tramos en una sola cotización firmada
  if (Array.isArray(body.tramos))
    return handleCalculatePriceMulti(body, env, ctx, corsHeaders);

  const {
    zonaOrigen,
    zonaDestino,
    vehiculo,
    tipo,
    currency = "USD",
    cupon = "",
  } = body;

  // Multi-vehículo: sin "cantidad" (clientes viejos, chatbot) = 1 vehículo, igual que antes.
  const cantidad =
    body.cantidad === undefined || body.cantidad === null
      ? 1
      : Number(body.cantidad);
  const pax =
    body.pax === undefined || body.pax === null || body.pax === ""
      ? null
      : Number(body.pax);
  if (!Number.isInteger(cantidad) || cantidad < 1 || cantidad > MAX_VEHICULOS)
    return _error(corsHeaders, 400, "Invalid quantity");
  if (pax !== null && (!Number.isInteger(pax) || pax < 1 || pax > MAX_PAX))
    return _error(corsHeaders, 400, "Invalid passengers");

  const stopsMax = MAX_STOPS_POR_VEHICULO * cantidad;
  const stops = Math.max(0, Math.min(stopsMax, parseInt(body.stops) || 0));
  const stopsR = Math.max(0, Math.min(stopsMax, parseInt(body.stopsR) || 0));
  const _sil = _normSillas(body.sillas);
  if (_sil.n > MAX_SILLAS) return _error(corsHeaders, 400, "Invalid car seats");

  if (!zonaOrigen || !zonaDestino || !vehiculo)
    return _error(corsHeaders, 400, "Missing required fields");

  // Tarifa: "economy" (por defecto, también si no viene) o "premium"
  const tarifa = _tarifa(body.tarifa);
  const _aj = await _ajustesPrecio(env, ctx);
  const premiumPct = tarifa === "PREMIUM" ? _aj.premiumPct : 0;
  if (tarifa === "PREMIUM" && !premiumPct)
    return _error(corsHeaders, 400, "Premium not available");

  const row = TARIFAS_MATRIZ_USD[zonaOrigen];
  if (!row) return _error(corsHeaders, 400, "Zone not found");
  const prices = row[zonaDestino];
  if (!prices) return _error(corsHeaders, 400, "Route not found");

  const VEH_MAP = {
    "CLASSIC SEDAN": "sedan",
    "COMFORT VAN": "van",
    "LUXURY VIP": "luxVip",
    "GROUP VAN": "sprinter",
    "FAMILY VAN": "familyVan",
  };
  const vehNombre = (vehiculo || "").toUpperCase();
  const vehKey = VEH_MAP[vehNombre];
  if (!vehKey || !(vehKey in prices))
    return _error(corsHeaders, 400, "Invalid vehicle");

  // Si el front manda pax, la cantidad debe ser exactamente la que corresponde a esos pasajeros
  if (pax !== null) {
    const necesarios = Math.max(
      1,
      Math.ceil(pax / VEHICLE_CAPACITY[vehNombre]),
    );
    if (cantidad !== necesarios)
      return _error(corsHeaders, 400, "Quantity does not match passengers");
  }

  let discountPct = 0;
  if (cupon) {
    const r = await _resolverCupon(
      env,
      String(cupon).trim().toUpperCase().slice(0, 50),
      _anchorId(body.anclaOrigen),
      _anchorId(body.anclaDestino),
    );
    if (r.valid) discountPct = r.discount;
  }

  // Recargo por fecha del servicio (ida y, en redondo, regreso)
  const _reglasR = _aj.reglas;
  const _redondo = (tipo || "").toUpperCase() === "REDONDO";
  const recIda = _recargoPct(_reglasR, body.fecha);
  const recReg = _redondo ? _recargoPct(_reglasR, body.fechaRegreso) : 0;
  const cur = (currency || "USD").toUpperCase();
  const { tcMXN, tcCAD } = _aj;
  const { amountDisplay, totalUSD } = _calcularMontos(prices[vehKey], {
    redondo: (tipo || "").toUpperCase() === "REDONDO",
    cantidad,
    stops,
    stopsR,
    sillas: _sil.n,
    cur,
    tcMXN,
    tcCAD,
    discountPct,
    premiumPct,
    recIda,
    recReg,
  });

  const expiresAt = Date.now() + 10 * 60 * 1000;
  const tokenPayload = JSON.stringify({
    tarifa,
    zonaOrigen,
    zonaDestino,
    vehiculo: vehNombre,
    cantidad,
    pax,
    tipo: (tipo || "SENCILLO").toUpperCase(),
    stops,
    stopsR,
    sillas: _sil.sillas,
    currency: cur,
    amountDisplay,
    amountUSD: totalUSD,
    recIda, // % de recargo por fecha que se cobró (se revisa al pagar)
    recReg,
    expiresAt,
  });
  const priceToken = await _signToken(env.PRICE_SECRET, tokenPayload);

  return _json(corsHeaders, {
    priceToken,
    amount: amountDisplay,
    amountUSD: totalUSD,
    currency: cur,
    cantidad,
    tarifa,
    sillas: _sil.n,
  });
}

// ════════════════════════════════════════════════════════════════════
//  RUTAS ADMIN: /failed-bookings · /booking-status · /audit
//  Token por header (X-Admin-Token o Authorization: Bearer) o ?token=
// ════════════════════════════════════════════════════════════════════
async function handleAdmin(request, url, env, corsHeaders) {
  if (request.method !== "GET")
    return _error(corsHeaders, 405, "Method Not Allowed");
  if (!_isAdmin(request, url, env))
    return _error(corsHeaders, 401, "Unauthorized");

  const kv = env.FAILED_BOOKINGS_KV;
  const noStore = { "Cache-Control": "no-store" };
  if (!kv) {
    return _json(
      corsHeaders,
      {
        failed: [],
        warning: "FAILED_BOOKINGS_KV no está enlazado a este Worker",
      },
      200,
      noStore,
    );
  }

  // Reservas que fallaron definitivamente (misma forma de respuesta de siempre)
  if (url.pathname === "/failed-bookings") {
    const items = [];
    for (const name of await _listKeys(kv, "failed:", 200)) {
      const rec = await _kvGetJSON(kv, name);
      if (rec) items.push({ key: name, data: _viewRecord(rec) });
    }
    return _json(
      corsHeaders,
      { failed: items, count: items.length },
      200,
      noStore,
    );
  }

  // ¿Qué pasó con este código?
  if (url.pathname === "/booking-status") {
    const code = (url.searchParams.get("code") || "").trim();
    if (!/^[A-Z0-9\-]{3,50}$/i.test(code))
      return _error(corsHeaders, 400, "Invalid: code");

    const estados = [];
    for (const tipo of ["V", "C"]) {
      const pend = await _kvGetJSON(kv, _k("pending", tipo, code));
      if (pend)
        estados.push({
          estado: "pendiente",
          tipo,
          key: _k("pending", tipo, code),
          detalle: _viewRecord(pend),
        });
      const sent = await _kvGet(kv, _k("sent", tipo, code));
      if (sent)
        estados.push({
          estado: "registrada (sent)",
          tipo,
          key: _k("sent", tipo, code),
        });
    }
    for (const prefix of ["failed:", "rejected:"]) {
      for (const name of await _listKeys(kv, prefix, 500)) {
        if (name.endsWith(":" + code)) {
          const rec = await _kvGetJSON(kv, name);
          estados.push({
            estado:
              prefix === "failed:" ? "falló definitivamente" : "rechazada",
            key: name,
            detalle: rec ? _viewRecord(rec) : null,
          });
        }
      }
    }
    const paid = await _kvGetJSON(kv, `paid:paypal:${code}`);
    if (paid)
      estados.push({
        estado: "pago PayPal recibido",
        key: `paid:paypal:${code}`,
        detalle: paid,
      });

    return _json(
      corsHeaders,
      {
        code,
        estados,
        hint: estados.length
          ? undefined
          : 'Sin rastro en KV. Si la reserva es de hace más de 48 h, la marca "sent" ya expiró. ' +
            "Si es reciente, la petición nunca llegó a /send-to-sheet (revisa logs, CORS y Telegram de rechazos).",
      },
      200,
      noStore,
    );
  }

  // Panorama general
  const now = Date.now();
  const pendientes = [];
  for (const name of await _listKeys(kv, "pending:", 200)) {
    const r = await _kvGetJSON(kv, name);
    if (r)
      pendientes.push({
        key: name,
        edadMin: Math.round((now - (r.at || now)) / 60000),
        intentos: r.attempts || 0,
        ultimoError: r.lastError || "",
        origen: r.source,
        nombre: r.body && r.body.nombre,
        fecha: r.body && r.body.fecha,
      });
  }
  const fallidas = [];
  for (const name of await _listKeys(kv, "failed:", 200)) {
    const r = await _kvGetJSON(kv, name);
    if (r) fallidas.push({ key: name, data: _viewRecord(r) });
  }
  const rechazadas = [];
  for (const name of (await _listKeys(kv, "rejected:", 200)).slice(-50)) {
    const r = await _kvGetJSON(kv, name);
    if (r) rechazadas.push({ key: name, data: _viewRecord(r) });
  }
  const origenes = [];
  for (const name of await _listKeys(kv, "cors:", 50))
    origenes.push(name.slice(5));

  const crmCola = [];
  for (const name of await _listKeys(kv, "crm:", 100)) {
    const r = await _kvGetJSON(kv, name);
    if (r) crmCola.push({ key: name, data: _viewRecord(r) });
  }
  const crmFallidas = [];
  for (const name of await _listKeys(kv, "crmfailed:", 100)) {
    const r = await _kvGetJSON(kv, name);
    if (r) crmFallidas.push({ key: name, data: _viewRecord(r) });
  }
  return _json(
    corsHeaders,
    {
      resumen: {
        pendientes: pendientes.length,
        fallidas: fallidas.length,
        rechazadas: rechazadas.length,
        origenesBloqueados: origenes.length,
        crmEnCola: crmCola.length, 
        crmFallidas: crmFallidas.length
      },
      pendientes,
      fallidas,
      crmCola, 
      crmFallidas,
      rechazadas,
      origenesBloqueados: origenes,
    },
    200,
    noStore,
  );
}

// ════════════════════════════════════════════════════════════════════
//  HELPERS — registro, KV y alertas
// ════════════════════════════════════════════════════════════════════
function _log(evt, data = {}) {
  try {
    console.log(JSON.stringify({ evt, t: new Date().toISOString(), ...data }));
  } catch {
    console.log(evt);
  }
}

function _envInt(value, fallback) {
  const n = parseInt(value, 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

function _allowedOrigins(env) {
  const extra = String((env && env.EXTRA_ALLOWED_ORIGINS) || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  return [...DEFAULT_ALLOWED_ORIGINS, ...extra];
}

function _corsHeaders(request, env) {
  const origin = request.headers.get("Origin") || "";
  const allowed = _allowedOrigins(env);
  return {
    "Access-Control-Allow-Origin": allowed.includes(origin)
      ? origin
      : allowed[0],
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    Vary: "Origin",
  };
}

// Compara el ORIGEN real de la URL (antes startsWith aceptaba "dominio.com.atacante.com")
function _isAllowedUrl(u, env) {
  try {
    const p = new URL(u);
    // La seguridad la da la lista: el ORIGEN exacto (protocolo + host + puerto) debe estar permitido.
    // En producción la lista solo tiene https; en pruebas EXTRA_ALLOWED_ORIGINS puede incluir http://localhost.
    return (
      (p.protocol === "https:" || p.protocol === "http:") &&
      _allowedOrigins(env).includes(p.origin)
    );
  } catch {
    return false;
  }
}

function _paypalEnabled(env) {
  return (
    env.PAYPAL_ENABLED !== "false" &&
    !!env.PAYPAL_CLIENT_ID &&
    !!env.PAYPAL_SECRET
  );
}
function _paypalBase(env) {
  return env.PAYPAL_BASE_URL || PAYPAL_BASE_URL_DEFAULT;
}

function _tipo(body) {
  return body && (body.esVenta === true || body.esVenta === "true") ? "V" : "C";
}
function _code(body) {
  return ((body && body.codigo) || "").toString().trim();
}
function _k(prefix, tipo, id) {
  return `${prefix}:${tipo}:${id}`;
}
function _titulo(body) {
  return _tipo(body) === "V" ? "RESERVA" : "COTIZACIÓN";
}

// Copia sin el token secreto; descarta PDFs que Apps Script ya ignoraría
function _cleanBody(body) {
  const copy = { ...body };
  delete copy._token;
  if (
    typeof copy.pdfBase64 === "string" &&
    copy.pdfBase64.length >= MAX_PDF_CHARS
  )
    delete copy.pdfBase64;
  return copy;
}
// Para el CRM: sin el token y sin el voucher PDF (el CRM lo regenera con sus datos).
function _paraCrm(obj) {
  const copy = { ...obj };
  delete copy._token;
  delete copy.pdfBase64;
  return copy;
}
function _noPdf(obj) {
  const copy = { ...obj };
  delete copy.pdfBase64;
  delete copy._token;
  return copy;
}
function _viewRecord(rec) {
  if (rec && rec.body && typeof rec.body === "object")
    return { ...rec, body: _noPdf(rec.body) };
  return _noPdf(rec || {});
}

// KV: todo "no lanza" — un fallo de KV nunca debe tumbar el flujo
async function _kvGet(kv, key) {
  if (!kv) return null;
  try {
    return await kv.get(key);
  } catch (e) {
    _log("kv_get_error", { key, error: String(e) });
    return null;
  }
}
async function _kvGetJSON(kv, key) {
  const v = await _kvGet(kv, key);
  if (!v) return null;
  try {
    return JSON.parse(v);
  } catch {
    return null;
  }
}
async function _kvPut(kv, key, value, ttl) {
  if (!kv) return false;
  try {
    await kv.put(
      key,
      typeof value === "string" ? value : JSON.stringify(value),
      { expirationTtl: ttl },
    );
    return true;
  } catch (e) {
    _log("kv_put_error", { key, error: String(e) });
    return false;
  }
}
async function _kvPutIfAbsent(kv, key, value, ttl) {
  if (await _kvGet(kv, key)) return true;
  return _kvPut(kv, key, value, ttl);
}
async function _kvDelete(kv, key) {
  if (!kv) return false;
  try {
    await kv.delete(key);
    return true;
  } catch (e) {
    _log("kv_delete_error", { key, error: String(e) });
    return false;
  }
}
async function _listKeys(kv, prefix, max = 200) {
  const out = [];
  let cursor;
  try {
    do {
      const res = await kv.list({
        prefix,
        cursor,
        limit: Math.min(1000, max - out.length),
      });
      for (const k of res.keys) out.push(k.name);
      cursor = res.list_complete ? undefined : res.cursor;
    } while (cursor && out.length < max);
  } catch (e) {
    _log("kv_list_error", { prefix, error: String(e) });
  }
  return out;
}

async function _savePending(env, tipo, id, cleanBody, source, overwrite) {
  const kv = env.FAILED_BOOKINGS_KV;
  if (!kv) return false;
  const key = _k("pending", tipo, id);
  if (!overwrite && (await _kvGet(kv, key))) return true;
  return _kvPut(
    kv,
    key,
    { v: 2, at: Date.now(), source, tipo, attempts: 0, body: cleanBody },
    PENDING_TTL,
  );
}

async function _saveFailed(env, id, tipo, body, info) {
  const key = `failed:${Date.now()}:${id}`;
  return _kvPut(
    env.FAILED_BOOKINGS_KV,
    key,
    { v: 2, at: Date.now(), tipo, ...info, body: _cleanBody(body) },
    FAILED_TTL,
  );
}

// Rechazos de /send-to-sheet: quedan guardados (con tope por IP para que no se abuse del KV)
async function _recordRejected(env, request, reason, options = {}) {
  const { status, body, raw } = options;

  const ip = request.headers.get("CF-Connecting-IP") || "unknown";
  const origin = request.headers.get("Origin") || "";

  const codigo = body ? _code(body) : "";
  const esVenta = body ? _tipo(body) === "V" : false;

  _log("rejected", { reason, status, codigo, esVenta, origin });

  const limited = await _rateLimit(env.RATE_LIMIT_KV, `rejlog:${ip}`, 10, 600);
  if (limited) return;

  const rec = {
    v: 2,
    at: Date.now(),
    reason,
    status,
    esVenta,
    origin,
    ua: (request.headers.get("User-Agent") || "").slice(0, 150),
  };

  if (body) rec.body = _noPdf(body);
  else if (raw) rec.raw = String(raw).slice(0, 1500);

  await _kvPut(
    env.FAILED_BOOKINGS_KV,
    `rejected:${Date.now()}:${codigo || "NOCODE"}`,
    rec,
    REJECTED_TTL,
  );

  if (esVenta) {
    const aviso = (dinero) =>
      `🚫 <b>RESERVA RECHAZADA POR EL WORKER</b>\n❌ ${_escH(reason)}\n\n${_detalleReservaHTML(body, dinero)}\n${_TG_SEP}\n` +
        `El cliente vio su voucher pero esta reserva <b>NO se registró</b>.\n👉 <i>Contáctalo y regístrala a mano.</i>`;
    await _telegram(env, aviso(true), { html: true, operacion: esVenta && aviso(false) });
  }
}

async function _noteBadOrigin(env, request, origin, path) {
  const ip = request.headers.get("CF-Connecting-IP") || "unknown";
  const limited = await _rateLimit(env.RATE_LIMIT_KV, `corslog:${ip}`, 5, 3600);
  if (limited) return;
  const kv = env.FAILED_BOOKINGS_KV;
  const key = `cors:${origin.slice(0, 150)}`;
  if (kv && (await _kvGet(kv, key))) return;
  _log("bad_origin", { origin, path });
  await _kvPut(kv, key, { at: Date.now(), path }, 60 * 60 * 24 * 7);
  if (/luxurytransfers/i.test(origin)) {
    await _telegram(
      env,
      `⚠️ <b>ORIGEN NO PERMITIDO</b>\n\nIntentó usar el Worker:\n🌐 <code>${_escH(origin)}</code>\n📍 Ruta: <code>${_escH(path)}</code>\n\n` +
        `👉 <i>Si es tuyo (www, subdominio, landing), agrégalo en</i> <code>EXTRA_ALLOWED_ORIGINS</code><i>; si no, ignóralo.</i>`,
      { html: true },
    );
  }
}

// Telegram: nunca lanza; devuelve true/false
// opts.html = true → se manda con formato (parse_mode HTML). Si Telegram lo rechaza
// (etiqueta rota, texto cortado…), se reenvía el MISMO texto sin formato: el aviso siempre llega.
// Telegram acepta máximo 4096 caracteres por mensaje. Un aviso más largo (p. ej. Multi-Route con
// muchos traslados y notas largas) se manda en VARIOS mensajes, cortando entre traslados (línea ━━━),
// nunca a la mitad de uno. Solo si un traslado solo no cabe, se corta por renglones.
const _TG_SEP = "━━━━━━━━━━━━━━"; // línea entre secciones; por aquí se corta un aviso largo
const _TG_MAX = 3800; // deja margen para la etiqueta [TEST] y "(2/3)"
function _partesTelegram(text) {
  const t = String(text || "");
  if (t.length <= _TG_MAX) return [t];
  const SEP = "\n━━━━━━━━━━━━━━\n";
  const bloques = t.split(SEP);
  const partes = [];
  let cur = "";
  const meter = (pedazo, sep) => {
    if (!cur) cur = pedazo;
    else if ((cur + sep + pedazo).length <= _TG_MAX) cur += sep + pedazo;
    else {
      partes.push(cur);
      cur = pedazo;
    }
  };
  for (const bl of bloques) {
    if (bl.length <= _TG_MAX) {
      meter(bl, cur ? SEP : "");
      continue;
    }
    // Un solo traslado demasiado largo: por renglones (y un renglón gigante, a la fuerza)
    for (const ln of bl.split("\n")) {
      for (let i = 0; i < ln.length || i === 0; i += _TG_MAX) meter(ln.slice(i, i + _TG_MAX), "\n");
    }
  }
  if (cur) partes.push(cur);
  return partes.length > 1 ? partes.map((p, i) => (i ? `(${i + 1}/${partes.length}) …\n` : "") + p + (i < partes.length - 1 ? `\n… (sigue ${i + 2}/${partes.length})` : "")) : partes;
}

// Las alertas (opts.html) se mandan también al bot del CRM, a la vez y sin depender de este bot:
// si se quitan TELEGRAM_BOT_TOKEN / TELEGRAM_CHAT_ID, siguen llegando por el CRM.
//   opts.operacion   texto sin montos ni pagos para los grupos de operación (sin él, solo administración)
//   opts.soloWorker  no se manda al CRM
async function _telegram(env, text, opts = {}) {
  const crm = opts.html && !opts.soloWorker ? _alertaCrm(env, text, opts.operacion) : null;
  const ok = await _telegramWorker(env, text, opts);
  await crm;
  return ok;
}

// ── Alertas hacia el bot del CRM (tema «sistema») ──
// Se guardan en KV antes de mandarlas y se borran al entregarse. Si el CRM está caído, el cron las
// reintenta hasta por 2 días. La clave evita que el CRM repita una ya entregada. Nunca lanza.
const AVISO_CRM_TTL = 2 * 24 * 3600;
const AVISO_CRM_TIMEOUT_MS = 10000;
const AVISO_CRM_MAX_PER_TICK = 10;
async function _alertaCrm(env, html, operacion) {
  if (!env.CRM_API_URL) return;
  const label = env.ENV_LABEL ? _escH(`[${String(env.ENV_LABEL).slice(0, 20)}] `) : "";
  const at = Date.now();
  const clave = crypto.randomUUID();
  const aviso = {
    at,
    clave,
    html: label + html,
    html_operacion: operacion ? label + operacion : null,
  };
  const key = `avisocrm:${at}:${clave}`;
  await _kvPut(env.FAILED_BOOKINGS_KV, key, aviso, AVISO_CRM_TTL);
  if (["ok", "descartar"].includes(await _postAlertaCrm(env, aviso)))
    await _kvDelete(env.FAILED_BOOKINGS_KV, key);
}
// "ok" | "descartar" (el CRM la rechazó: insistir no sirve) | "reintentar" | "parcial" (faltó algún grupo)
async function _postAlertaCrm(env, { clave, html, html_operacion }) {
  try {
    const res = await _crmCouponFetch(env, "/telegram/alerta-worker", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ clave, html, html_operacion }),
      signal: AbortSignal.timeout(AVISO_CRM_TIMEOUT_MS),
    });
    const r = await res.json().catch(() => ({}));
    if (!res.ok || r.resultado !== "enviada")
      _log("crm_alerta", { status: res.status, resultado: r.resultado || null });
    if (res.ok) return "ok";
    if (r.resultado === "fallo") return "parcial";
    return res.status === 400 ? "descartar" : "reintentar";
  } catch (e) {
    _log("crm_alerta_error", { error: String(e).slice(0, 150) });
    return "reintentar";
  }
}
async function _reintentarAlertasCrm(env, kv, now) {
  if (!env.CRM_API_URL) return;
  for (const key of await _listKeys(kv, "avisocrm:", AVISO_CRM_MAX_PER_TICK)) {
    const a = await _kvGetJSON(kv, key);
    if (!a) continue;
    if (now - a.at < PENDING_MIN_AGE_MS) continue; // aún se está mandando
    const nota = `\n🕓 <i>Aviso atrasado: ocurrió hace ${Math.round((now - a.at) / 60000)} min.</i>`;
    const r = await _postAlertaCrm(env, {
      ...a,
      html: a.html + nota,
      html_operacion: a.html_operacion ? a.html_operacion + nota : null,
    });
    if (r === "reintentar") break; // el CRM sigue sin responder: se prueba en la próxima vuelta
    if (r !== "parcial") await _kvDelete(kv, key);
  }
}

// Voucher hacia el bot del CRM (tema «reservas»). false = hay que reintentar. Nunca lanza.
async function _postVoucherCrm(env, codigo, etiqueta, bytes) {
  try {
    const res = await _crmCouponFetch(
      env,
      `/telegram/voucher-worker?codigo=${encodeURIComponent(codigo)}&etiqueta=${encodeURIComponent(etiqueta)}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/pdf" },
        body: bytes,
        signal: AbortSignal.timeout(20000),
      },
    );
    if (!res.ok) _log("crm_voucher", { codigo, status: res.status });
    return res.ok || res.status === 400; // 400 = el CRM lo rechazó: insistir no sirve
  } catch (e) {
    _log("crm_voucher_error", { codigo, error: String(e).slice(0, 150) });
    return false;
  }
}
async function _reintentarVouchersCrm(env, kv) {
  if (!env.CRM_API_URL) return;
  for (const key of await _listKeys(kv, "pdfcrm:", 3)) {
    const v = await _kvGetJSON(kv, key);
    if (!v) continue;
    const bytes = Uint8Array.from(atob(v.b64), (c) => c.charCodeAt(0));
    if (await _postVoucherCrm(env, v.cod, v.label, bytes)) await _kvDelete(kv, key);
  }
}

async function _telegramWorker(env, text, opts) {
  if (!env.TELEGRAM_BOT_TOKEN || !env.TELEGRAM_CHAT_ID) {
    _log("telegram_not_configured");
    return false;
  }
  const label = env.ENV_LABEL ? `[${String(env.ENV_LABEL).slice(0, 20)}] ` : "";
  const send = (t, asHtml) =>
    fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chat_id: env.TELEGRAM_CHAT_ID,
        text: ((asHtml ? _escH(label) : label) + String(t)).slice(0, 4096),
        ...(asHtml
          ? { parse_mode: "HTML", link_preview_options: { is_disabled: true } }
          : {}),
      }),
      signal: AbortSignal.timeout(6000),
    });
  // Se mandan en orden, uno tras otro (así llegan en el orden correcto)
  let ok = true;
  for (const parte of _partesTelegram(text)) {
    try {
      let res = await send(parte, !!opts.html);
      if (!res.ok && opts.html) {
        _log("telegram_html_fallback", { status: res.status });
        res = await send(_htmlATexto(parte), false);
      }
      if (!res.ok) {
        _log("telegram_http_error", { status: res.status });
        ok = false;
      }
    } catch (e) {
      _log("telegram_error", { error: String((e && e.message) || e) });
      ok = false;
    }
  }
  return ok;
}
function _escH(s) {
  return String(s == null ? "" : s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}
function _htmlATexto(s) {
  return String(s)
    .replace(/<[^>]*>/g, "")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

// Manda el voucher PDF al chat de Telegram como documento. Nunca lanza; devuelve true/false.
// El PDF lo genera el navegador del cliente (mismo que va en el correo): se valida que de verdad
// sea un PDF y que no sea enorme antes de mandarlo.
async function _telegramPdf(env, pdfBase64, codigo) {
  try {
    let b64 = String(pdfBase64 || "");
    const i = b64.indexOf("base64,");
    if (i >= 0) b64 = b64.slice(i + 7); // "data:application/pdf;...;base64,XXXX"
    b64 = b64.replace(/\s/g, "");
    if (!b64 || b64.length > 8_000_000) return false; // ~6 MB máx.
    const bin = atob(b64);
    if (!bin.startsWith("%PDF")) {
      _log("telegram_pdf_invalid", { codigo });
      return false;
    }
    const bytes = new Uint8Array(bin.length);
    for (let k = 0; k < bin.length; k++) bytes[k] = bin.charCodeAt(k);
    const cod = String(codigo || "reserva").replace(/[^A-Za-z0-9_-]/g, "").slice(0, 40) || "reserva";
    const label = env.ENV_LABEL ? `[${String(env.ENV_LABEL).slice(0, 20)}] ` : "";
    // También al bot del CRM; si no se pudo entregar, el cron lo reintenta (2 días)
    if (env.CRM_API_URL && !(await _postVoucherCrm(env, cod, label, bytes))) {
      const at = Date.now();
      await _kvPut(env.FAILED_BOOKINGS_KV, `pdfcrm:${at}:${cod}`, { at, cod, label, b64 }, AVISO_CRM_TTL);
    }
    if (!env.TELEGRAM_BOT_TOKEN || !env.TELEGRAM_CHAT_ID) return false;
    const fd = new FormData();
    fd.append("chat_id", String(env.TELEGRAM_CHAT_ID));
    fd.append("caption", `${label}📄 Voucher ${cod}`);
    fd.append("document", new Blob([bytes], { type: "application/pdf" }), `Voucher-${cod}.pdf`);
    const res = await fetch(
      `https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendDocument`,
      { method: "POST", body: fd, signal: AbortSignal.timeout(15000) },
    );
    if (!res.ok) {
      _log("telegram_pdf_http_error", { codigo, status: res.status });
      return false;
    }
    return true;
  } catch (e) {
    _log("telegram_pdf_error", { codigo, error: String((e && e.message) || e) });
    return false;
  }
}

// Avisa solo una vez por ventana de tiempo
// ── Aviso de ACTIVIDAD INUSUAL ──
// Cuenta las peticiones bloqueadas (límite por IP superado) en ventanas de 10 min. Al llegar a
// BLOQUEOS_ALERTA en una ventana, manda UN aviso a Telegram (máx. 1 por hora) con el motivo y las
// IP que más se repiten. Nunca lanza: si KV falla, simplemente no cuenta.
const BLOQUEOS_ALERTA = 30;
async function _contarBloqueo(env, motivo, ip) {
  const kv = env.RATE_LIMIT_KV;
  if (!kv) return;
  try {
    const ventana = Math.floor(Date.now() / 600000); // bloques de 10 minutos
    const key = `spike:${ventana}`;
    const d = (await kv.get(key, { type: "json" })) || { n: 0, m: {}, ip: {} };
    d.n += 1;
    d.m[motivo] = (d.m[motivo] || 0) + 1;
    if (d.ip[ip] || Object.keys(d.ip).length < 20) d.ip[ip] = (d.ip[ip] || 0) + 1;
    await kv.put(key, JSON.stringify(d), { expirationTtl: 1200 });
    if (d.n >= BLOQUEOS_ALERTA) {
      const nombres = {
        pago: "intentos de pago",
        precio_final: "precio final",
        registro_reserva: "registro de reservas",
        cupones: "prueba de cupones",
      };
      const top = (o) =>
        Object.entries(o)
          .sort((a, b) => b[1] - a[1])
          .slice(0, 4)
          .map(([k, v]) => `• ${nombres[k] || `<code>${_escH(k)}</code>`}: <b>${v}</b>`)
          .join("\n");
      await _alertOnce(
        env,
        "alert:spike",
        3600,
        `⚠️ <b>ACTIVIDAD INUSUAL</b>\n\n🛑 <b>${d.n}</b> peticiones bloqueadas en los últimos 10 min (límite por IP superado).\n\n<b>Por tipo:</b>\n${top(d.m)}\n\n<b>IP que más insisten:</b>\n${top(d.ip)}\n\n<i>Los clientes normales no se ven afectados. Si sigue, revisa Cloudflare → Security y Stripe → Pagos.</i>`,
      );
    }
  } catch (e) {
    _log("spike_count_error", { error: String((e && e.message) || e) });
  }
}

// El texto va con formato HTML de Telegram: todo dato variable debe pasar por _escH
async function _alertOnce(env, key, ttl, text) {
  const kv = env.FAILED_BOOKINGS_KV;
  if (kv && (await _kvGet(kv, key))) return;
  await _kvPut(kv, key, "1", Math.max(60, ttl));
  await _telegram(env, text, { html: true });
}

// ── Telegram con formato: detalle completo de la reserva (aviso de nueva y alertas) ──
function _corto(s) {
  return String(s || "").split(",")[0].trim();
}
// "2026-12-03" → "jue 3 dic 2026"
function _fechaTg(iso) {
  const m = String(iso || "").match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return String(iso || "N/A");
  try {
    return new Intl.DateTimeFormat("es-MX", {
      weekday: "short",
      day: "numeric",
      month: "short",
      year: "numeric",
      timeZone: "UTC",
    })
      .format(new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])))
      .replace(/\./g, "")
      .replace(/,/g, "")
      .replace(/ de /g, " ");
  } catch {
    return iso;
  }
}
function _paradasTg(n) {
  n = parseInt(n, 10) || 0;
  return n > 0 ? ` · 🛑 ${n} ${n === 1 ? "parada" : "paradas"} (20 min c/u)` : "";
}
// dinero = false: sin montos, cupón ni forma de pago (grupos de operación del CRM)
function _detalleReservaHTML(d, dinero = true) {
  const e = _escH;
  const SEP = "━━━━━━━━━━━━━━";
  const L = [];
  const multi = Array.isArray(d.tramos) && d.tramos.length > 1;
  const hoy = _hoyCancun();

  L.push(`🔖 <code>${e(d.codigo || "N/A")}</code>`);
  L.push(`👤 <b>${e(d.nombre || "N/A")}</b>`);
  if (!multi) L.push(`👥 ${e(d.pasajeros || "N/A")} pax`);
  L.push(`📞 ${e(d.telefono || "N/A")}`);
  if (d.email) L.push(`✉️ ${e(d.email)}`);
  L.push("");

  if (multi) {
    L.push(`🔀 <b>Multi-Route</b> · ${d.tramos.length} traslados`);
    d.tramos.forEach((t, i) => {
      const pax = t.pasajeros || d.pasajeros || "?";
      L.push(SEP);
      L.push(`<b>${i + 1}. ${e(_corto(t.origen))} → ${e(_corto(t.destino))}</b>`);
      L.push(
        `📅 ${t.fecha === hoy ? "<b>HOY</b> " : ""}${e(_fechaTg(t.fecha))} · ${e(t.hora || "—")}`,
      );
      L.push(
        `🚘 ${e(t.vehiculo || d.vehiculo || "N/A")} · ${e(pax)} pax${_paradasTg(t.paradas)}`,
      );
      if (t.vuelo) L.push(`✈️ ${e(t.vuelo)}`);
      if (dinero && t.precio) L.push(`💵 ${e(t.precio)}`);
      if (t.notas) L.push(`📝 ${e(t.notas)}`);
      L.push(
        `<blockquote expandable>📍 ${e(t.origen || "N/A")}\n🏁 ${e(t.destino || "N/A")}</blockquote>`,
      );
    });
  } else {
    if (d.tipoViaje) L.push(`🚐 <b>${e(d.tipoViaje)}</b>`);
    L.push(`<b>${e(_corto(d.origen) || "N/A")} → ${e(_corto(d.destino) || "N/A")}</b>`);
    L.push(
      `<blockquote expandable>📍 ${e(d.origen || "N/A")}\n🏁 ${e(d.destino || "N/A")}</blockquote>`,
    );
    L.push(SEP);
    L.push(
      `🛫 <b>Ida:</b> ${d.fecha === hoy ? "<b>HOY</b> " : ""}${e(_fechaTg(d.fecha))} · ${e(d.hora || "—")}`,
    );
    if (d.vuelo) L.push(`✈️ ${e(d.vuelo)}`);
    const stI = parseInt(d.extraStop, 10) || 0;
    if (stI > 0) L.push(`🛑 ${stI} ${stI === 1 ? "parada" : "paradas"} (20 min c/u)`);
    if (d.fechaRegreso) {
      L.push(`🛬 <b>Regreso:</b> ${e(_fechaTg(d.fechaRegreso))} · ${e(d.horaRegreso || "—")}`);
      if (d.vueloRegreso) L.push(`✈️ ${e(d.vueloRegreso)}`);
      const stR = parseInt(d.extraStopR, 10) || 0;
      if (stR > 0) L.push(`🛑 ${stR} ${stR === 1 ? "parada" : "paradas"} (20 min c/u)`);
    }
    L.push(`🚘 ${e(d.vehiculo || "N/A")}`);
    if (dinero && d.precio && d.precioTotal && d.precio !== d.precioTotal)
      L.push(`💵 Servicio: ${e(d.precio)}`);
    if (dinero && d.totalExtras && d.totalExtras !== "$0") L.push(`➕ Extras: ${e(d.totalExtras)}`);
  }

  L.push(SEP);
  if (d.tarifa) L.push(`⭐ Tarifa: <b>${e(d.tarifa === "PREMIUM" ? "Premium" : "Economy")}</b>`);
  if (dinero) L.push(`💰 <b>Total: ${e(d.precioTotal || d.precio || "N/A")}</b>`);
  if (dinero && d.cupon) L.push(`🏷️ Cupón: <code>${e(d.cupon)}</code>`);
  // Efectivo al abordar es solo para Premium: si llega con Economy (página manipulada o versión vieja en caché), se avisa
  if (dinero) {
    const _cash = /cash|efectivo/i.test(String(d.pago || ""));
    const _eco = (x) => String((x && x.tarifa) || "").toUpperCase() === "ECONOMY";
    if (_cash && (_eco(d) || (Array.isArray(d.tramos) && d.tramos.some(_eco))))
      L.push("⚠️ <b>Pago en efectivo con tarifa Economy</b> (el efectivo es solo para Premium). Revisa esta reserva.");
  }
  // Reserva sin hora (el sitio la exige; si su script no cargó bien puede colarse). No se bloquea: se marca para contactar al cliente.
  if (d.esVenta === true || d.esVenta === "true") {
    const _hOk = (h) => /\d{1,2}:\d{2}/.test(String(h || ""));
    const _falta = Array.isArray(d.tramos) && d.tramos.length > 1
      ? d.tramos.some((t) => !_hOk(t && t.hora))
      : !_hOk(d.hora) || (!!String(d.fechaRegreso || "").trim() && !_hOk(d.horaRegreso));
    if (_falta) L.push("🚨 <b>RESERVA SIN HORA</b> — contacta al cliente para confirmarla.");
  }
  if (dinero) L.push(`💳 ${e(d.pago || "N/A")}`);
  if (d.itinerario) L.push(`🗺️ ${e(d.itinerario)}`);
  // En Multi-Route cada traslado ya muestra sus notas (las generales son copia del traslado 1)
  if (d.notas && !multi) L.push(`📝 ${e(d.notas)}`);
  if (L[L.length - 1] === SEP) L.pop(); // sin dinero, la última sección puede quedar vacía
  return L.join("\n");
}

// ── Anticipación mínima y reservas del mismo día ──────────────────────
// "2026-12-03" + "12:00 PM" o "14:30" → milisegundos UTC del servicio (hora de Cancún)
function _servicioUTC(fecha, hora) {
  const f = String(fecha || "").match(/^(\d{4})-(\d{2})-(\d{2})$/);
  const h = String(hora || "").trim().match(/^(\d{1,2}):(\d{2})\s*(AM|PM)?$/i);
  if (!f || !h) return null;
  let hh = +h[1];
  if (h[3]) hh = (hh % 12) + (/pm/i.test(h[3]) ? 12 : 0);
  return Date.UTC(+f[1], +f[2] - 1, +f[3], hh, +h[2]) + TZ_CUN_MS;
}
function _hoyCancun() {
  return new Date(Date.now() - TZ_CUN_MS).toISOString().slice(0, 10);
}
function _esNocheCancun(ms) {
  const h = new Date(ms - TZ_CUN_MS).getUTCHours();
  return h >= NOCHE_DESDE && h < NOCHE_HASTA;
}
// Devuelve el mensaje de error, o null si la hora está bien
function _reglaAnticipacion(fecha, hora, idioma) {
  const srv = _servicioUTC(fecha, hora);
  if (srv == null) return null; // sin hora reconocible no se bloquea (no perder ventas)
  const ahora = Date.now();
  const noche = _esNocheCancun(ahora);
  const min = noche ? ANTICIPACION_NOCHE_MS : ANTICIPACION_NORMAL_MS;
  if (srv - ahora >= min) return null;
  const es = /^es/i.test(String(idioma || ""));
  if (es)
    return noche
      ? "Entre la 1:00 y las 5:00 a.m. (hora de Cancún) las reservas requieren al menos 5 horas de anticipación."
      : "Las reservas requieren al menos 1 hora de anticipación.";
  return noche
    ? "Between 1:00 and 5:00 AM (Cancún time) bookings need at least 5 hours of notice."
    : "Bookings need at least 1 hour of notice.";
}
// ¿Algún servicio de la reserva es hoy (hora de Cancún)?
function _mismoDiaReserva(d) {
  const hoy = _hoyCancun();
  if (Array.isArray(d.tramos) && d.tramos.length)
    return d.tramos.some((t) => t && t.fecha === hoy);
  return d.fecha === hoy;
}

// ── WhatsApp (Cloud API de Meta) — APAGADO hasta que existan los secrets ──
//   WA_TOKEN      token permanente de la app de Meta
//   WA_PHONE_ID   "Phone number ID" del número del bot
//   WA_DESTINOS   números que reciben el aviso, separados por coma (ej. 5219841234567,5219861120264)
//   WA_TPL / WA_TPL_HOY   nombres de las plantillas aprobadas (por defecto nueva_reserva / reserva_urgente)
//   WA_TPL_LANG   idioma de la plantilla (por defecto es_MX)
// Plantilla reserva_urgente (14 variables, mismo orden que el aviso de Telegram):
//  {{1}} código · {{2}} cliente · {{3}} teléfono · {{4}} pax · {{5}} tipo · {{6}} origen · {{7}} destino
//  {{8}} fecha y hora · {{9}} vuelo · {{10}} vehículo · {{11}} tarifa · {{12}} total · {{13}} pago · {{14}} notas/avisos
async function _avisoWhatsApp(env, d, mismoDia) {
  if (!env.WA_TOKEN || !env.WA_PHONE_ID || !env.WA_DESTINOS) return;
  // Solo reservas para HOY (las demás ya llegan por Telegram y correo). WA_TODAS = "1" avisa todas.
  if (!mismoDia && env.WA_TODAS !== "1") return;
  const hoy = _hoyCancun();
  const multi = Array.isArray(d.tramos) && d.tramos.length > 1;
  // En Multi-Route se muestra el traslado de HOY (o el primero)
  const t = multi ? d.tramos.find((x) => x && x.fecha === hoy) || d.tramos[0] : d;
  const nT = multi ? d.tramos.indexOf(t) + 1 : 0;
  const hOk = (h) => /\d{1,2}:\d{2}/.test(String(h || ""));
  // WhatsApp no acepta variables vacías, saltos de línea, tabs ni más de 4 espacios seguidos
  const limpio = (v, max = 150) => {
    const s = String(v == null ? "" : v).replace(/[\n\t\r]+/g, " ").replace(/ {4,}/g, "   ").trim();
    return (s || "—").slice(0, max);
  };
  const tarifa = String(t.tarifa || d.tarifa || "").toUpperCase();

  let tipo = d.tipoViaje || "Traslado";
  if (multi) tipo = `Multi-Route · traslado ${nT} de ${d.tramos.length}`;

  let fecha = `${t.fecha === hoy ? "HOY " : ""}${_fechaTg(t.fecha)} · ${hOk(t.hora) ? t.hora : "⚠️ SIN HORA"}`;
  if (!multi && d.fechaRegreso)
    fecha += ` | Regreso: ${_fechaTg(d.fechaRegreso)} · ${hOk(d.horaRegreso) ? d.horaRegreso : "⚠️ SIN HORA"}`;

  let vuelo = t.vuelo || "";
  if (!multi && d.vueloRegreso) vuelo = `${vuelo || "—"} | Regreso: ${d.vueloRegreso}`;

  const avisos = [];
  const sinHora = multi ? d.tramos.some((x) => !hOk(x && x.hora))
    : !hOk(d.hora) || (!!String(d.fechaRegreso || "").trim() && !hOk(d.horaRegreso));
  if (sinHora) avisos.push("⚠️ RESERVA SIN HORA, contacta al cliente");
  if (/cash|efectivo/i.test(String(d.pago || "")) &&
      (String(d.tarifa || "").toUpperCase() === "ECONOMY" ||
       (multi && d.tramos.some((x) => String((x && x.tarifa) || "").toUpperCase() === "ECONOMY"))))
    avisos.push("⚠️ Efectivo con Economy, revisa");
  if (d.cupon) avisos.push(`Cupón ${d.cupon}`);
  else if (d.cuponNoAplicado) avisos.push(`Cupón ${d.cuponNoAplicado} NO aplicado`);
  if (multi) avisos.push("Los demás traslados están en Telegram");
  const notas = multi ? t.notas : d.notas;
  if (notas) avisos.push(notas);

  const params = [
    limpio(d.codigo, 30),
    limpio(d.nombre, 80),
    limpio(d.telefono, 30),
    limpio(t.pasajeros || d.pasajeros, 10),
    limpio(tipo, 60),
    limpio(t.origen),
    limpio(t.destino),
    limpio(fecha, 100),
    limpio(vuelo, 60),
    limpio(t.vehiculo || d.vehiculo, 60),
    limpio(tarifa === "PREMIUM" ? "Premium" : tarifa === "ECONOMY" ? "Economy" : "", 20),
    limpio(d.precioTotal || d.precio, 30),
    limpio(d.pago, 60),
    limpio(avisos.join(" · "), 250),
  ].map((text) => ({ type: "text", text }));

  const nombre = mismoDia ? env.WA_TPL_HOY || "reserva_urgente" : env.WA_TPL || "nueva_reserva";
  for (const to of _waLista(env.WA_DESTINOS))
    await _waEnviarPlantilla(env, to, nombre, params.map((p) => p.text));
}

// ════════════════════════════════════════════════════════════════════
//  WHATSAPP — bases del bot (webhook, enrutador equipo/cliente, pausa)
//  Todo queda APAGADO hasta que existan los secrets:
//   WA_VERIFY_TOKEN  texto que tú inventas; el mismo se pone en Meta al configurar el webhook
//   WA_APP_SECRET    "Clave secreta de la app" (Configuración de la app → Básica); valida que el POST venga de Meta
//   WA_ADMINS        números del equipo con acceso a comandos, separados por coma (ej. 529861120264)
//   WA_BOT_ACTIVO    "1" para que el bot conteste a clientes (mientras no esté, solo registra)
//   WA_KV (opcional) KV propio para el bot; si no existe se usa RATE_LIMIT_KV con prefijo "wa:"
// ════════════════════════════════════════════════════════════════════
const WA_API_VER = "v21.0";
const WA_PAUSA_HORAS_DEF = 12; // al pasar un chat con humano, el bot se calla este tiempo

function _waKV(env) {
  return env.WA_KV || env.RATE_LIMIT_KV || null;
}
// Meta manda los números mexicanos como 521XXXXXXXXXX; los guardamos/comparamos como 52XXXXXXXXXX
function _waNorm(n) {
  const d = String(n || "").replace(/\D/g, "");
  return d.length === 13 && d.startsWith("521") ? "52" + d.slice(3) : d;
}
function _waLista(v) {
  return String(v || "").split(",").map(_waNorm).filter(Boolean);
}
function _waEsAdmin(env, numero) {
  return _waLista(env.WA_ADMINS).includes(_waNorm(numero));
}

// Llamada genérica a la API de mensajes
async function _waApi(env, payload) {
  if (!env.WA_TOKEN || !env.WA_PHONE_ID) return { ok: false, error: "wa_off" };
  try {
    const res = await fetch(`https://graph.facebook.com/${WA_API_VER}/${env.WA_PHONE_ID}/messages`, {
      method: "POST",
      headers: { Authorization: `Bearer ${env.WA_TOKEN}`, "Content-Type": "application/json" },
      body: JSON.stringify({ messaging_product: "whatsapp", ...payload }),
      signal: AbortSignal.timeout(6000),
    });
    if (!res.ok) {
      const body = (await res.text()).slice(0, 300);
      _log("whatsapp_http_error", { to: payload.to, status: res.status, body });
      return { ok: false, status: res.status, error: body };
    }
    return { ok: true, data: await res.json().catch(() => ({})) };
  } catch (e) {
    _log("whatsapp_error", { to: payload.to, error: String(e) });
    return { ok: false, error: String(e) };
  }
}
// Texto libre: solo funciona si esa persona escribió en las últimas 24 h
function _waEnviarTexto(env, to, texto) {
  return _waApi(env, {
    to: _waNorm(to),
    type: "text",
    text: { body: String(texto || "").slice(0, 4000), preview_url: false },
  });
}
// Plantilla aprobada (funciona siempre, tiene costo)
function _waEnviarPlantilla(env, to, nombre, params, idioma) {
  return _waApi(env, {
    to: _waNorm(to),
    type: "template",
    template: {
      name: nombre,
      language: { code: idioma || env.WA_TPL_LANG || "es_MX" },
      components: params && params.length
        ? [{ type: "body", parameters: params.map((text) => ({ type: "text", text: String(text) })) }]
        : [],
    },
  });
}
function _waMarcarLeido(env, msgId) {
  return _waApi(env, { status: "read", message_id: msgId });
}

// ── Pausa por humano (por número de cliente) ──
async function _waPausar(env, numero, horas = WA_PAUSA_HORAS_DEF) {
  const kv = _waKV(env);
  if (!kv) return;
  const ttl = Math.max(60, Math.round(horas * 3600));
  await kv.put(`wa:pausa:${_waNorm(numero)}`, String(Date.now()), { expirationTtl: ttl });
}
async function _waReanudar(env, numero) {
  const kv = _waKV(env);
  if (kv) await kv.delete(`wa:pausa:${_waNorm(numero)}`);
}
async function _waEnPausa(env, numero) {
  const kv = _waKV(env);
  return kv ? !!(await kv.get(`wa:pausa:${_waNorm(numero)}`)) : false;
}

// Firma X-Hub-Signature-256 = HMAC-SHA256(cuerpo crudo, WA_APP_SECRET)
async function _waFirmaOk(env, raw, header) {
  const firma = String(header || "").replace(/^sha256=/, "");
  if (!env.WA_APP_SECRET || !firma) return false;
  const key = await crypto.subtle.importKey(
    "raw", new TextEncoder().encode(env.WA_APP_SECRET),
    { name: "HMAC", hash: "SHA-256" }, false, ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(raw));
  const hex = [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");
  return _safeEqual(hex, firma);
}

// Texto "plano" de cualquier tipo de mensaje entrante
function _waTextoDe(m) {
  if (!m) return "";
  if (m.type === "text") return (m.text && m.text.body) || "";
  if (m.type === "button") return (m.button && (m.button.text || m.button.payload)) || "";
  if (m.type === "interactive") {
    const i = m.interactive || {};
    const r = i.button_reply || i.list_reply || {};
    return r.title || r.id || "";
  }
  if (m.type === "location") return "[ubicación]";
  return `[${m.type || "mensaje"}]`;
}

// GET (verificación de Meta) y POST (mensajes entrantes)
async function handleWaWebhook(request, env, ctx) {
  const url = new URL(request.url);
  if (request.method === "GET") {
    const ok =
      env.WA_VERIFY_TOKEN &&
      url.searchParams.get("hub.mode") === "subscribe" &&
      _safeEqual(url.searchParams.get("hub.verify_token") || "", env.WA_VERIFY_TOKEN);
    return ok
      ? new Response(url.searchParams.get("hub.challenge") || "", { status: 200 })
      : new Response("Forbidden", { status: 403 });
  }
  if (request.method !== "POST") return new Response("Method not allowed", { status: 405 });

  const raw = await request.text();
  if (!(await _waFirmaOk(env, raw, request.headers.get("X-Hub-Signature-256")))) {
    _log("wa_webhook_firma_invalida", {});
    return new Response("Forbidden", { status: 403 });
  }
  let body;
  try {
    body = JSON.parse(raw);
  } catch {
    return new Response("Bad request", { status: 400 });
  }
  // Se contesta 200 de inmediato (Meta reintenta si tardamos) y se procesa en segundo plano
  ctx.waitUntil(
    _waProcesar(env, body).catch((e) => _log("wa_proceso_error", { error: String((e && e.stack) || e) })),
  );
  return new Response("OK", { status: 200 });
}

async function _waProcesar(env, body) {
  if (!body || body.object !== "whatsapp_business_account") return;
  for (const entry of body.entry || []) {
    for (const ch of entry.changes || []) {
      const v = ch.value || {};
      // Solo el número del bot (por si la cuenta tiene más números)
      if (v.metadata && env.WA_PHONE_ID && v.metadata.phone_number_id !== env.WA_PHONE_ID) continue;

      for (const st of v.statuses || []) {
        if (st.status === "failed")
          _log("wa_entrega_fallida", { to: st.recipient_id, errors: JSON.stringify(st.errors || []).slice(0, 300) });
      }

      const nombres = {};
      for (const c of v.contacts || []) nombres[_waNorm(c.wa_id)] = (c.profile && c.profile.name) || "";

      for (const m of v.messages || []) {
        if (!(await _waPrimeraVez(env, m.id))) continue; // Meta puede reenviar el mismo mensaje
        const msg = {
          id: m.id,
          de: _waNorm(m.from),
          nombre: nombres[_waNorm(m.from)] || "",
          tipo: m.type,
          texto: _waTextoDe(m).trim(),
          raw: m,
        };
        if (_waEsAdmin(env, msg.de)) await _waModoEquipo(env, msg);
        else await _waModoCliente(env, msg);
      }
    }
  }
}
async function _waPrimeraVez(env, msgId) {
  const kv = _waKV(env);
  if (!kv || !msgId) return true;
  const k = `wa:msg:${msgId}`;
  if (await kv.get(k)) return false;
  await kv.put(k, "1", { expirationTtl: 86400 });
  return true;
}

// ── MODO EQUIPO (números en WA_ADMINS) ──
// Aquí irán los comandos (hoy, buscar código, asignar…). Por ahora: ayuda y pausa/reanudar de clientes.
async function _waModoEquipo(env, msg) {
  const [cmd, ...args] = msg.texto.split(/\s+/);
  const c = String(cmd || "").toLowerCase();
  if (c === "pausa" && args[0]) {
    await _waPausar(env, args[0], parseFloat(args[1]) || WA_PAUSA_HORAS_DEF);
    return _waEnviarTexto(env, msg.de, `⏸️ Bot en pausa para ${_waNorm(args[0])}.`);
  }
  if (c === "reanudar" && args[0]) {
    await _waReanudar(env, args[0]);
    return _waEnviarTexto(env, msg.de, `▶️ Bot reactivado para ${_waNorm(args[0])}.`);
  }
  return _waEnviarTexto(
    env,
    msg.de,
    "🛠️ Modo equipo\n• pausa <número> [horas] — el bot deja de contestar a ese cliente\n• reanudar <número>\nMás comandos próximamente.",
  );
}

// ── MODO CLIENTE ──
// Aquí se conectará la lógica del bot de la página. Mientras WA_BOT_ACTIVO no sea "1", solo registra.
async function _waModoCliente(env, msg) {
  _log("wa_cliente_msg", { de: msg.de, tipo: msg.tipo, len: msg.texto.length });
  if (env.WA_BOT_ACTIVO !== "1") return;
  if (await _waEnPausa(env, msg.de)) return; // lo está atendiendo una persona
  await _waMarcarLeido(env, msg.id);
  const respuesta = await _waResponderCliente(env, msg);
  if (respuesta) await _waEnviarTexto(env, msg.de, respuesta);
}
// Punto de enchufe de la lógica del bot: recibe el mensaje y devuelve el texto a contestar (o "" para no contestar)
async function _waResponderCliente(env, msg) {
  return "¡Hola! Gracias por escribir a Luxury Transfers Riviera. En breve te atendemos.";
}

// ════════════════════════════════════════════════════════════════════
//  HELPERS — seguridad, límites, firmas
// ════════════════════════════════════════════════════════════════════
function _safeEqual(a, b) {
  a = String(a);
  b = String(b);
  let diff = a.length ^ b.length;
  const n = Math.max(a.length, b.length);
  for (let i = 0; i < n; i++)
    diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  return diff === 0;
}

function _isAdmin(request, url, env) {
  const expected = env.ADMIN_TOKEN || env.SCRIPT_TOKEN || "";
  if (!expected) return false;
  const header =
    request.headers.get("X-Admin-Token") ||
    (request.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
  const provided = header || url.searchParams.get("token") || "";
  return _safeEqual(provided, expected);
}

// Verifica que un webhook venga de Stripe (HMAC-SHA256); acepta varias firmas v1
async function _verificarFirmaStripe(rawBody, sigHeader, secret) {
  if (!sigHeader || !secret) return false;
  let timestamp = "";
  const firmas = [];
  for (const parte of sigHeader.split(",")) {
    const i = parte.indexOf("=");
    if (i < 0) continue;
    const k = parte.slice(0, i).trim(),
      v = parte.slice(i + 1).trim();
    if (k === "t") timestamp = v;
    else if (k === "v1") firmas.push(v);
  }
  if (!timestamp || !firmas.length) return false;

  const antiguedad = Math.abs(Date.now() / 1000 - parseInt(timestamp, 10));
  if (!isFinite(antiguedad) || antiguedad > 300) return false;

  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sigBuffer = await crypto.subtle.sign(
    "HMAC",
    key,
    enc.encode(`${timestamp}.${rawBody}`),
  );
  const sigCalculada = Array.from(new Uint8Array(sigBuffer))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  return firmas.some((f) => _safeEqual(f, sigCalculada));
}

// true si la IP superó el límite. Si no hay KV o falla, no bloquea al cliente.
async function _rateLimit(kv, key, max, windowSec) {
  if (!kv) return false;
  try {
    const now = Math.floor(Date.now() / 1000);
    const entry = await kv.get(key, { type: "json" });
    if (entry && entry.reset > now) {
      if (entry.count >= max) return true;
      await kv.put(
        key,
        JSON.stringify({ count: entry.count + 1, reset: entry.reset }),
        { expirationTtl: Math.max(60, entry.reset - now) },
      );
    } else {
      await kv.put(key, JSON.stringify({ count: 1, reset: now + windowSec }), {
        expirationTtl: Math.max(60, windowSec),
      });
    }
    return false;
  } catch {
    return false;
  }
}

async function _getPayPalToken(env) {
  const auth = btoa(`${env.PAYPAL_CLIENT_ID}:${env.PAYPAL_SECRET}`);
  const res = await fetch(`${_paypalBase(env)}/v1/oauth2/token`, {
    method: "POST",
    headers: {
      Authorization: `Basic ${auth}`,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: "grant_type=client_credentials",
  });
  const data = await res.json();
  if (!data.access_token)
    throw new Error("PayPal token error: " + JSON.stringify(data));
  return data.access_token;
}

async function _signToken(secret, payload) {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(payload));
  const sigB64 = btoa(String.fromCharCode(...new Uint8Array(sig)));
  const payloadB64 = btoa(unescape(encodeURIComponent(payload)));
  return payloadB64 + "." + sigB64;
}

async function _verifyToken(secret, token) {
  try {
    const dot = (token || "").indexOf(".");
    if (dot < 0) return null;
    const payloadB64 = token.slice(0, dot);
    const sigB64 = token.slice(dot + 1);
    const payload = decodeURIComponent(escape(atob(payloadB64)));
    const enc = new TextEncoder();
    const key = await crypto.subtle.importKey(
      "raw",
      enc.encode(secret),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["verify"],
    );
    const sig = Uint8Array.from(atob(sigB64), (c) => c.charCodeAt(0));
    const valid = await crypto.subtle.verify(
      "HMAC",
      key,
      sig,
      enc.encode(payload),
    );
    if (!valid) return null;
    const data = JSON.parse(payload);
    if (!data.expiresAt || data.expiresAt < Date.now()) return null;
    return data;
  } catch {
    return null;
  }
}

const _securityHeaders = {
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "strict-origin-when-cross-origin",
};

function _json(corsHeaders, data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      ...corsHeaders,
      ..._securityHeaders,
      ...extraHeaders,
      "Content-Type": "application/json",
    },
  });
}

function _error(corsHeaders, status, message) {
  return new Response(JSON.stringify({ error: message }), {
    status,
    headers: {
      ...corsHeaders,
      ..._securityHeaders,
      "Content-Type": "application/json",
    },
  });
}

// ════════════════════════════════════════════════════════════════════
//  MULTI-STOP — varios traslados en una sola reserva
//
//  Contrato (lo que manda el sitio):
//    /calculate-price   { tramos:[{zonaOrigen,zonaDestino,vehiculo,cantidad,anclaOrigen,anclaDestino}],
//                         pax, currency, cupon }          → priceToken único (suma de todos los tramos)
//    /process-payment   igual que siempre + tramos:[{origen,destino,fecha,hora,vuelo,notas,pasajeros}]
//                       (el precio y el vehículo de cada tramo salen del token, no de lo que mande el navegador)
//    /send-to-sheet     igual que siempre + tipoViaje:"MULTI" y tramos:[{origen,destino,fecha,hora,vehiculo,
//                       pasajeros,precio,vuelo,notas}]. Los campos de siempre (origen, destino, fecha, hora…)
//                       llevan los datos del tramo 1; precioTotal = total de la reserva.
//  El cupón se valida tramo por tramo con sus propias anclas (un cupón de landing solo descuenta los tramos
//  que coinciden con su ruta; uno global descuenta todos).
// ════════════════════════════════════════════════════════════════════
const VEH_MAP_TARIFA = {
  "CLASSIC SEDAN": "sedan",
  "COMFORT VAN": "van",
  "LUXURY VIP": "luxVip",
  "GROUP VAN": "sprinter",
  "FAMILY VAN": "familyVan",
};

// Limpia la lista de tramos: solo campos conocidos, texto con largo máximo, máximo MAX_TRAMOS.
function _normTramos(arr) {
  if (!Array.isArray(arr)) return [];
  const s = (v, n) =>
    v === null || v === undefined
      ? ""
      : String(v)
          .replace(/[\r\n\t]+/g, " ")
          .trim()
          .slice(0, n);
  const out = [];
  for (const t of arr.slice(0, MAX_TRAMOS)) {
    if (!t || typeof t !== "object") continue;
    const leg = {
      origen: s(t.origen, 490),
      destino: s(t.destino, 490),
      fecha: s(t.fecha, 20),
      hora: s(t.hora, 10),
      vehiculo: s(t.vehiculo, 100),
      pasajeros: s(t.pasajeros, 10),
      precio: s(t.precio, 50),
      precioLista: s(t.precioLista, 50),
      descuento: s(t.descuento, 10),
      vuelo: s(t.vuelo, 50),
      notas: s(t.notas, 490),
      paradas: s(t.paradas, 4),
    };
    if (t.tarifa) leg.tarifa = _tarifa(t.tarifa); // tarifa de ESTE tramo (CRM y avisos)
    // Bebidas (Premium en LUXURY VIP) y sillas para bebé de ESTE tramo → al inicio de sus notas
    leg.notas = _conExtrasNotas(leg.notas, t.bebidas, t.sillas).slice(0, 490);
    if (!leg.origen && !leg.destino) continue;
    out.push(leg);
  }
  return out;
}

// Stripe: metadata[nTramos] y metadata[tramo1..N] (cada valor ≤ 500 caracteres)
function _metaTramos(tramos) {
  if (!Array.isArray(tramos) || tramos.length < 2) return {};
  const out = {
    "metadata[nTramos]": String(tramos.length),
    "payment_intent_data[metadata][nTramos]": String(tramos.length),
  };
  tramos.forEach((t, i) => {
    const dato = {
      o: (t.origen || "").slice(0, 120),
      d: (t.destino || "").slice(0, 120),
      f: (t.fecha || "").slice(0, 20),
      h: (t.hora || "").slice(0, 10),
      v: (t.vehiculo || "").slice(0, 40),
      p: (t.precio || "").slice(0, 20),
      pl: (t.precioLista || "").slice(0, 20),
      dc: String(t.descuento || "").slice(0, 8),
      vu: (t.vuelo || "").slice(0, 30),
      pa: (t.pasajeros || "").slice(0, 5),
      st: String(t.paradas || "").slice(0, 4),
      b: _prefijoExtras(t.notas).slice(0, 140), // bebidas y sillas
    };
    // Las zonas solo van si caben: un JSON cortado haría perder el tramo completo
    const conZonas = JSON.stringify({ ...dato, zo: t.zonaOrigen || "", zd: t.zonaDestino || "" });
    out[`metadata[tramo${i + 1}]`] =
      conZonas.length <= 500 ? conZonas : JSON.stringify(dato).slice(0, 500);
  });
  return out;
}
// Multi-stop: quita de la metadata de Stripe los campos que en multi-stop siempre van vacíos.
// Stripe acepta máximo 50 datos de metadata; así caben hasta 30 tramos (18 fijos + 30).
function _sinVaciosMulti(params, multi) {
  if (!multi) return params;
  for (const k of [
    "metadata[fechaRegreso]",
    "metadata[horaRegreso]",
    "metadata[vueloRegreso]",
    "metadata[totalExtras]",
    "metadata[extraStop]",
    "metadata[extraStopR]",
  ])
    delete params[k];
  return params;
}
// Webhook de Stripe: reconstruye los tramos desde la metadata
function _tramosDeMetadata(meta, n) {
  const out = [];
  for (let i = 1; i <= Math.min(n, MAX_TRAMOS); i++) {
    try {
      const j = JSON.parse(meta[`tramo${i}`] || "");
      out.push({
        origen: j.o || "",
        destino: j.d || "",
        fecha: j.f || "",
        hora: j.h || "",
        vehiculo: j.v || "",
        precio: j.p || "",
        precioLista: j.pl || "",
        descuento: j.dc || "",
        vuelo: j.vu || "",
        pasajeros: j.pa || "",
        notas: j.b || "",
        paradas: j.st || "",
        zonaOrigen: j.zo || "",
        zonaDestino: j.zd || "",
      });
    } catch {
      /* tramo ilegible: se omite; el resto de la reserva sigue */
    }
  }
  return out;
}

// /calculate-price con "tramos": valida cada tramo, calcula su precio y firma UN token con el total.
// Cupón de Multi-stop: es GLOBAL y se aplica UNA sola vez sobre el total. Se valida una vez, sin anclas,
// indicando cuántos tramos son (el CRM decide mínimos). El descuento se reparte con el mismo porcentaje en
// cada tramo y el último absorbe el redondeo, para que la suma de los tramos cuadre con lo cobrado en Stripe.
async function handleCalculatePriceMulti(body, env, ctx, corsHeaders) {
  const legsIn = body.tramos;
  if (!legsIn.length || legsIn.length > MAX_TRAMOS)
    return _error(corsHeaders, 400, "Invalid legs");

  const cur = String(body.currency || "USD").toUpperCase();
  if (!["USD", "MXN", "CAD"].includes(cur))
    return _error(corsHeaders, 400, "Invalid currency");

  const pax =
    body.pax === undefined || body.pax === null || body.pax === ""
      ? null
      : Number(body.pax);
  if (pax !== null && (!Number.isInteger(pax) || pax < 1 || pax > MAX_PAX))
    return _error(corsHeaders, 400, "Invalid passengers");

  const cupon = String(body.cupon || "")
    .trim()
    .toUpperCase()
    .slice(0, 50);

  // Tarifa POR TRAMO (t.tarifa); si un tramo no la trae, usa body.tarifa; si tampoco, Economy
  // _reglasR: recargo por fecha de cada tramo
  const { tcMXN, tcCAD, premiumPct: _pctEnv, reglas: _reglasR } = await _ajustesPrecio(env, ctx);

  // 1) Validar cada tramo y calcular su precio de lista (sin descuento)
  const legs = [];
  for (const t of legsIn) {
    if (!t || typeof t !== "object")
      return _error(corsHeaders, 400, "Invalid legs");
    const zonaOrigen = t.zonaOrigen,
      zonaDestino = t.zonaDestino;
    const vehNombre = String(t.vehiculo || "").toUpperCase();
    if (!zonaOrigen || !zonaDestino || !vehNombre)
      return _error(corsHeaders, 400, "Missing required fields");

    const row = TARIFAS_MATRIZ_USD[zonaOrigen];
    if (!row) return _error(corsHeaders, 400, "Zone not found");
    const prices = row[zonaDestino];
    if (!prices) return _error(corsHeaders, 400, "Route not found");
    const vehKey = VEH_MAP_TARIFA[vehNombre];
    if (!vehKey || !(vehKey in prices))
      return _error(corsHeaders, 400, "Invalid vehicle");

    const cantidad =
      t.cantidad === undefined || t.cantidad === null ? 1 : Number(t.cantidad);
    if (!Number.isInteger(cantidad) || cantidad < 1 || cantidad > MAX_VEHICULOS)
      return _error(corsHeaders, 400, "Invalid quantity");
    // Pasajeros de ESTE tramo (cada tramo puede llevar distintos); si no viene, se usa el general
    const paxT =
      t.pax === undefined || t.pax === null || t.pax === ""
        ? pax
        : Number(t.pax);
    if (paxT !== null && (!Number.isInteger(paxT) || paxT < 1 || paxT > MAX_PAX))
      return _error(corsHeaders, 400, "Invalid passengers");
    if (paxT !== null) {
      const necesarios = Math.max(
        1,
        Math.ceil(paxT / VEHICLE_CAPACITY[vehNombre]),
      );
      if (cantidad !== necesarios)
        return _error(corsHeaders, 400, "Quantity does not match passengers");
    }
    // Paradas de 20 min de ESTE tramo (no llevan descuento). Tope: 5 por vehículo.
    const stops = Math.max(
      0,
      Math.min(MAX_STOPS_POR_VEHICULO * cantidad, parseInt(t.stops, 10) || 0),
    );
    // Sillas para bebé de ESTE tramo: $18 USD por silla (sin descuento). Tope 5 por tramo.
    const _silL = _normSillas(t.sillas);
    if (_silL.n > MAX_SILLAS) return _error(corsHeaders, 400, "Invalid car seats");
    const stopsDisplay =
      stops * (cur === "MXN" ? 500 : cur === "CAD" ? 40 : 25) +
      _silL.n * _sillaLocal(SILLA_USD_SENCILLO, cur, tcMXN, tcCAD);
    const stopsUSD = stops * 25 + _silL.n * SILLA_USD_SENCILLO;
    const tarifaL = _tarifa(t.tarifa !== undefined ? t.tarifa : body.tarifa);
    const recL = _recargoPct(_reglasR, t.fecha);
    if (tarifaL === "PREMIUM" && !_pctEnv)
      return _error(corsHeaders, 400, "Premium not available");
    const lista = _calcularMontos(prices[vehKey], {
      redondo: false,
      cantidad,
      stops: 0,
      stopsR: 0,
      cur,
      tcMXN,
      tcCAD,
      discountPct: 0,
      premiumPct: tarifaL === "PREMIUM" ? _pctEnv : 0,
      recIda: recL,
    });
    legs.push({
      tarifa: tarifaL,
      rec: recL,
      zonaOrigen,
      zonaDestino,
      vehiculo: vehNombre,
      cantidad,
      listaDisplay: lista.amountDisplay,
      listaUSD: lista.totalUSD,
      stops, stopsDisplay, stopsUSD, // stopsDisplay/USD = paradas + sillas
      sillas: _silL.sillas,
      sillasN: _silL.n,
    });
  }
  const subtotal = legs.reduce((a, l) => a + l.listaDisplay, 0);
  const subtotalUSD = legs.reduce((a, l) => a + l.listaUSD, 0);

  // 2) Cupón global, una sola validación
  let pct = 0;
  let cuponInfo = null;
  if (cupon) {
    const r = await _cuponMulti(env, cupon, legs.length);
    if (r.valid) pct = r.discount;
    cuponInfo = {
      code: cupon,
      valid: !!r.valid,
      discount: r.valid ? r.discount : 0,
      reason: r.valid ? null : r.reason || "invalid",
    };
  }

  // 3) Descuento una sola vez sobre el total; se reparte igual en cada tramo y el último absorbe el redondeo
  const aplicar = (n) => (pct > 0 ? Math.round(n * (1 - pct / 100)) : n);
  const total = aplicar(subtotal);
  const totalUSD = aplicar(subtotalUSD);
  const reparte = (valores, tot) => {
    let acum = 0;
    return valores.map((v, i) => {
      const n = i === valores.length - 1 ? tot - acum : aplicar(v);
      acum += n;
      return n;
    });
  };
  const netos = reparte(
    legs.map((l) => l.listaDisplay),
    total,
  );
  const netosUSD = reparte(
    legs.map((l) => l.listaUSD),
    totalUSD,
  );
  const stopsTot = legs.reduce((a, l) => a + l.stopsDisplay, 0);
  const stopsTotUSD = legs.reduce((a, l) => a + l.stopsUSD, 0);
  const totalFinal = total + stopsTot;
  const totalFinalUSD = totalUSD + stopsTotUSD;
  const detalle = legs.map((l, i) => ({
    tarifa: l.tarifa,
    rec: l.rec,
    zonaOrigen: l.zonaOrigen,
    zonaDestino: l.zonaDestino,
    vehiculo: l.vehiculo,
    cantidad: l.cantidad,
    listaDisplay: l.listaDisplay + l.stopsDisplay,
    amountDisplay: netos[i] + l.stopsDisplay,
    amountUSD: netosUSD[i] + l.stopsUSD,
    stops: l.stops,
    sillas: l.sillas,
    sillasN: l.sillasN,
    descuento: pct,
  }));

  const expiresAt = Date.now() + 10 * 60 * 1000;
  const priceToken = await _signToken(
    env.PRICE_SECRET,
    JSON.stringify({
      tramos: detalle, // cada tramo lleva su tarifa

      pax,
      tipo: "MULTI",
      stops: 0,
      stopsR: 0,
      currency: cur,
      amountDisplay: totalFinal,
      amountUSD: totalFinalUSD,
      cupon: pct > 0 ? cupon : "",
      descuento: pct,
      expiresAt,
    }),
  );

  return _json(corsHeaders, {
    priceToken,
    amount: totalFinal,
    amountUSD: totalFinalUSD,
    currency: cur,
    subtotal,
    descuento: pct,
    cupon: cuponInfo,
    tramos: detalle.map((d) => ({
      amount: d.amountDisplay,
      amountLista: d.listaDisplay,
      amountUSD: d.amountUSD,
      cantidad: d.cantidad,
      descuento: d.descuento,
      stops: d.stops,
      sillas: d.sillasN || 0,
      tarifa: d.tarifa,
    })),
  });
}

// Cupón de Multi-stop (global, una sola validación, sin anclas, con el número de tramos).
// El CRM decide si aplica y si cumple el mínimo de tramos. Con el CRM caído, el respaldo VALID_COUPONS
// solo acepta cupones globales (los de ruta viven en el CRM).
async function _cuponMulti(env, code, nTramos) {
  return _resolverCupon(env, code, null, null, nTramos);
}

// ── Multi-stop hacia el CRM ──────────────────────────────────────────
//  CRM_MULTI_MODE (variable, opcional):
//    "split"  (por defecto) → cada tramo se guarda como una reserva normal con código <CÓDIGO>-1, -2, …
//                             No requiere cambios en el CRM (reservaPadre / tramoIndice / tramosTotal van de extra).
//    "single"               → una sola reserva con la lista "tramos" (solo cuando el CRM ya la entienda).
async function crmSyncReserva(env, body, opts = {}) {
  if (!env.CRM_API_URL) return "disabled";
  const tr = Array.isArray(body.tramos) ? body.tramos : [];
  const modo = String(env.CRM_MULTI_MODE || "split").toLowerCase();
  if (tr.length < 2 || modo === "single") return crmSync(env, body, opts);
  const res = await Promise.all(
    tr.map((t, i) => crmSync(env, _bodyDeTramo(body, t, i, tr.length), opts)),
  );
  return res.every((r) => r === "ok") ? "ok" : res.join(",");
}

function _bodyDeTramo(body, t, i, n) {
  const copy = { ...body };
  delete copy.tramos;
  const base = _code(body);
  Object.assign(copy, {
    codigo: `${base}-${i + 1}`,
    tipoViaje: "SENCILLO",
    origen: t.origen || "",
    destino: t.destino || "",
    zonaOrigen: t.zonaOrigen || "",
    zonaDestino: t.zonaDestino || "",
    fecha: t.fecha || "",
    hora: t.hora || "",
    vuelo: t.vuelo || "",
    vueloRegreso: "",
    fechaRegreso: "",
    horaRegreso: "",
    pasajeros: t.pasajeros || body.pasajeros || "",
    vehiculo: t.vehiculo || body.vehiculo || "",
    precio: t.precio || "", // después del descuento (lo que se cobró de este tramo)
    precioTotal: t.precio || "", // después del descuento
    cuponDiscount: Number(t.descuento) || 0, // % de descuento de ESTE tramo
    extraStop: parseInt(t.paradas, 10) || 0,
    extraStopR: 0,
    totalExtras: "",
    reservaPadre: base,
    tramoIndice: i + 1,
    tramosTotal: n,
    precioTotalReserva: body.precioTotal || body.precio || "",
    tarifa: t.tarifa || body.tarifa || "",
    notasTramo: t.notas || "", // el CRM lee de aquí las sillas y bebidas de ESTE tramo
    notas: [body.notas, t.notas].filter(Boolean).join(" | "), // solo lo que escribió el cliente
  });
  // Los productos / consumibles se cobran una sola vez: van únicamente en el tramo 1
  if (i > 0) {
    delete copy.productos;
    delete copy.items;
  }
  return copy;
}
// ════════════════════════════════════════════════════════════════════
//  ENLACES DE PAGO CREADOS DESDE EL CRM
//  POST /stripe/enlace          { pagoId, codigo, monto, moneda, email?, idioma?, horas }
//  POST /stripe/enlace/expirar  { sesion }
//  Token: Authorization: Bearer <CRM_API_TOKEN>
// ════════════════════════════════════════════════════════════════════
function _tokenCrmValido(request, env) {
  const t = (request.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
  return !!env.CRM_API_TOKEN && _safeEqual(t, env.CRM_API_TOKEN);
}

async function handleStripeEnlace(request, env, corsHeaders) {
  if (request.method !== "POST") return _error(corsHeaders, 405, "Method Not Allowed");
  if (!_tokenCrmValido(request, env)) return _json(corsHeaders, { error: "unauthorized" }, 401);
  if (!env.STRIPE_SECRET_KEY) return _json(corsHeaders, { error: "config" }, 500);

  let b;
  try {
    b = await request.json();
  } catch {
    return _json(corsHeaders, { error: "json" }, 400);
  }
  const pagoId = parseInt(b.pagoId, 10);
  const codigo = String(b.codigo || "");
  const monto = Number(b.monto);
  const moneda = String(b.moneda || "").toUpperCase();
  const horas = Math.max(1, Math.min(23, parseInt(b.horas, 10) || 23));
  const concepto = String(b.concepto || "").replace(/[\r\n\t]+/g, " ").trim().slice(0, 120);
  if (!(pagoId > 0) || !/^[A-Z0-9\-]{3,50}$/i.test(codigo) || !(monto > 0 && monto <= 1000000) || !["USD", "MXN", "CAD"].includes(moneda))
    return _json(corsHeaders, { error: "datos" }, 400);

  const retorno = String(env.PAGO_RETORNO_URL || _allowedOrigins(env)[0]).replace(/\/+$/, "");
  const p = new URLSearchParams({
    mode: "payment",
    "payment_method_types[0]": "card",
    "line_items[0][quantity]": "1",
    "adaptive_pricing[enabled]": "false", // sin conversión automática de Stripe
    "line_items[0][price_data][currency]": moneda.toLowerCase(),
    "line_items[0][price_data][unit_amount]": String(Math.round(monto * 100)),
    "line_items[0][price_data][product_data][name]": concepto || `Luxury Transfers Riviera · ${codigo}`,
    "line_items[0][price_data][product_data][description]": "Pago de traslado privado",
    expires_at: String(Math.floor(Date.now() / 1000) + horas * 3600),
    success_url: `${retorno}/thank-you?session_id={CHECKOUT_SESSION_ID}&crm=1`,
    cancel_url: `${retorno}/?pago=cancelado`,
    locale: b.idioma === "en" ? "en" : "es",
    "metadata[crmPagoId]": String(pagoId),
    "metadata[crmReserva]": codigo,
    "payment_intent_data[description]": concepto ? `${concepto} (enlace CRM)` : `LTR ${codigo} (enlace CRM)`,
    "payment_intent_data[metadata][crmPagoId]": String(pagoId),
    "payment_intent_data[metadata][crmReserva]": codigo,
  });
  if (b.email && /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(String(b.email))) p.set("customer_email", String(b.email));

  try {
    const res = await fetch("https://api.stripe.com/v1/checkout/sessions", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${env.STRIPE_SECRET_KEY}`,
        "Content-Type": "application/x-www-form-urlencoded",
        "Idempotency-Key": `crm-enlace-${pagoId}`,
      },
      body: p,
      signal: AbortSignal.timeout(12000),
    });
    const d = await res.json().catch(() => ({}));
    if (!res.ok || !d.url) {
      _log("enlace_stripe_error", { status: res.status, pagoId });
      return _json(corsHeaders, { error: "stripe", detalle: (d.error && d.error.message) || String(res.status) }, 502);
    }
    return _json(corsHeaders, { ok: true, url: d.url, sesion: d.id });
  } catch (e) {
    _log("enlace_stripe_error", { pagoId, error: String(e).slice(0, 150) });
    return _json(corsHeaders, { error: "stripe", detalle: "sin respuesta" }, 502);
  }
}

async function handleStripeEnlaceExpirar(request, env, corsHeaders) {
  if (request.method !== "POST") return _error(corsHeaders, 405, "Method Not Allowed");
  if (!_tokenCrmValido(request, env)) return _json(corsHeaders, { error: "unauthorized" }, 401);
  let b;
  try {
    b = await request.json();
  } catch {
    return _json(corsHeaders, { error: "json" }, 400);
  }
  const sesion = String(b.sesion || "");
  if (!/^cs_[a-zA-Z0-9_]+$/.test(sesion)) return _json(corsHeaders, { error: "datos" }, 400);
  try {
    const res = await fetch(`https://api.stripe.com/v1/checkout/sessions/${sesion}/expire`, {
      method: "POST",
      headers: { Authorization: `Bearer ${env.STRIPE_SECRET_KEY}` },
      signal: AbortSignal.timeout(10000),
    });
    if (res.ok) return _json(corsHeaders, { ok: true });
    return _json(corsHeaders, { error: "no_expirable" }, 409);
  } catch {
    return _json(corsHeaders, { error: "stripe" }, 502);
  }
}

// Webhook: una sesión creada desde el CRM solo confirma su cobro en el CRM (no crea reserva).
// Devuelve true si el evento quedó atendido y false si Stripe debe reintentar.
async function manejarSesionCrm(env, session) {
  const pagoId = parseInt(session.metadata && session.metadata.crmPagoId, 10);
  if (!pagoId || session.payment_status !== "paid") return true;
  const codigo = (session.metadata && session.metadata.crmReserva) || "";
  const moneda = String(session.currency || "").toUpperCase();
  const monto = (session.amount_total || 0) / 100;
  if (!env.CRM_API_URL || !env.CRM_API_TOKEN) {
    await _alertOnce(env, `crmpago:${pagoId}`, 3600, `⚠️ <b>COBRO POR ENLACE SIN AVISAR AL CRM</b>\n\n🔖 <code>${_escH(codigo)}</code>\n💰 <b>${monto} ${_escH(moneda)}</b>\n\nEl cobro se recibió, pero el Worker no tiene <code>CRM_API_URL</code> / <code>CRM_API_TOKEN</code>.`);
    return false;
  }
  try {
    // ⚠️ Usa el mismo encabezado de autenticación que crmSync hacia el CRM; si es otro, cámbialo aquí.
    const res = await fetch(`${String(env.CRM_API_URL).replace(/\/+$/, "")}/pagos/enlace-confirmado`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${env.CRM_API_TOKEN}` },
      body: JSON.stringify({ pagoId, sesion: session.id, payment_intent: session.payment_intent || null, monto, moneda }),
      signal: AbortSignal.timeout(10000),
    });
    if (res.ok) {
      await _telegram(env, `💳 <b>COBRO POR ENLACE RECIBIDO</b>\n\n🔖 <code>${_escH(codigo)}</code>\n💰 <b>${monto} ${_escH(moneda)}</b>`, { html: true });
      return true;
    }
    _log("crm_enlace_error", { pagoId, status: res.status });
    await _alertOnce(env, `crmpago:${pagoId}`, 3600, `⚠️ <b>COBRO POR ENLACE SIN CONFIRMAR EN EL CRM</b>\n\n🔖 <code>${_escH(codigo)}</code>\n💰 <b>${monto} ${_escH(moneda)}</b> cobrados en Stripe\n❌ El CRM respondió ${res.status}\n\n👉 <i>Revisa el cobro a mano.</i>`);
    return res.status >= 400 && res.status < 500 && res.status !== 429; // 4xx: reintentar no ayuda
  } catch (e) {
    _log("crm_enlace_error", { pagoId, error: String(e).slice(0, 150) });
    return false;
  }
}