// api/src/routes/reservas.ts
import { Hono } from "hono";
import type { Bindings } from "../types";
import { requireAuth, type UsuarioSesion } from "../lib/auth";
import { esAdmin } from "../lib/roles";
import { requireServiceToken } from "../lib/service-auth";
import { decodificarCodigo } from "../lib/codigo";
import {
  normalizarTipoViaje,
  normalizarVehiculo,
  cantidadVehiculos,
  normalizarMetodoPago,
  parsearMonto,
  normalizarFecha,
  normalizarHora,
  limpiarTelefono,
  textoTipoPersonalizado,
  registroAUtc,
  normalizarMoneda,
} from "../lib/normalizacion";
import { guardarItemsCliente } from "../lib/items";
import {
  extrasDelWorker,
  leerTarifa,
  precioSillas,
  textoBebidas,
  textoSillas,
  totalBebidas,
  totalSillas,
} from "../lib/extras";
import { normalizarTelefono } from "../lib/telefono";
import { encolarReserva, procesarPendientes } from "../lib/notificaciones";
import { sincronizarSolicitudComentario } from "../lib/comentarios";
import { registrarActividad } from "../lib/actividad";
import { cobradoTraslado } from "../lib/reembolsos";
import { estadoCobro } from "../lib/candado-precio";

export const reservasRoutes = new Hono<{
  Bindings: Bindings;
  Variables: { usuario: UsuarioSesion };
}>();

// ════════════════════════════════════════════════════════════════════════
//  POST /reservas — la llama worker.js / worker-test.js (token de servicio,
//  no sesión de usuario). Mismo payload que hoy le llega a Apps Script.
// ════════════════════════════════════════════════════════════════════════
reservasRoutes.post("/", requireServiceToken(), async (c) => {
  const body = await c.req.json<Record<string, unknown>>().catch(() => null);
  if (!body) return c.json({ error: "JSON inválido" }, 400);

  const codigo = String(body.codigo ?? "").trim();
  const email = String(body.email ?? "")
    .trim()
    .toLowerCase();
  const nombre = String(body.nombre ?? "").trim();
  // Multi-stop (modo split): cada tramo llega como una reserva con código -N y estos datos de grupo.
  const padreRaw = String(body.reservaPadre ?? "")
    .trim()
    .toUpperCase();
  const reservaPadre = /^[A-Z0-9-]{3,30}$/.test(padreRaw) ? padreRaw : null;
  const acotar = (v: unknown, min: number, max: number, def: number) =>
    Math.min(Math.max(parseInt(String(v)) || def, min), max);
  const tramoIndice = reservaPadre ? acotar(body.tramoIndice, 1, 9999, 1) : null;
  const tramosTotal = reservaPadre ? acotar(body.tramosTotal, 1, 9999, 1) : null;
  const precioTotalReserva = reservaPadre
    ? parsearMonto(body.precioTotalReserva) || null
    : null;
  if (!codigo) return c.json({ error: "Falta codigo" }, 400);
  if (!nombre) return c.json({ error: "Falta nombre" }, 400);
  // El email es opcional: el worker registra ventas aunque venga vacío o mal
  // escrito (para no perder una reserva pagada).

  // find-or-create de cliente por email (política de dedup del MVP).
  // Si el cliente ya existía solo se completa el teléfono si llega uno; el nombre no se pisa.
  const telefono =
    normalizarTelefono(body.telefono) ?? limpiarTelefono(body.telefono);
  let clienteId: number | null = null;

  if (email) {
    // Si el correo es alterno de un cliente fusionado, la reserva va con ese cliente.
    const alterno = await c.env.DB.prepare(
      "SELECT cliente_id FROM cliente_correo WHERE email = ?",
    )
      .bind(email)
      .first<{ cliente_id: number }>();
    if (alterno) {
      await c.env.DB.prepare(
        "UPDATE cliente SET telefono = COALESCE(?, telefono) WHERE id = ?",
      )
        .bind(telefono, alterno.cliente_id)
        .run();
      clienteId = alterno.cliente_id;
    } else {
      const fila = await c.env.DB.prepare(
        `INSERT INTO cliente (nombre, email, telefono, idioma_preferido)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(email) DO UPDATE SET telefono = COALESCE(excluded.telefono, cliente.telefono)
         RETURNING id`,
      )
        .bind(nombre, email, telefono, body.idioma === "en" ? "en" : "es")
        .first<{ id: number }>();
      clienteId = fila?.id ?? null;
    }
  } else {
    // Sin email no hay con qué deduplicar. Si esta reserva ya existía (el worker
    // puede reenviarla), se reutiliza su cliente en vez de crear uno huérfano nuevo.
    const previa = await c.env.DB.prepare(
      "SELECT cliente_id FROM reserva WHERE codigo = ?1 OR (?2 IS NOT NULL AND reserva_padre = ?2) LIMIT 1",
    )
      .bind(codigo, reservaPadre)
      .first<{ cliente_id: number }>();
    if (previa) {
      clienteId = previa.cliente_id;
    } else {
      const fila = await c.env.DB.prepare(
        "INSERT INTO cliente (nombre, email, telefono, idioma_preferido) VALUES (?, NULL, ?, ?) RETURNING id",
      )
        .bind(nombre, telefono, body.idioma === "en" ? "en" : "es")
        .first<{ id: number }>();
      clienteId = fila?.id ?? null;
    }
  }

  if (clienteId === null)
    return c.json({ error: "No se pudo registrar el cliente" }, 500);

  const esVenta = body.esVenta === true || body.esVenta === "true";
  const tipoViaje = normalizarTipoViaje(body.tipoViaje);
  const vehiculoId = normalizarVehiculo(body.vehiculo);
  const metodoPago = normalizarMetodoPago(body.pago);
  const monto = parsearMonto(body.precioTotal) || parsearMonto(body.precio);
  // La moneda sale del mismo texto del que sale el monto ("$1961 MXN"); sin sufijo se asume USD.
  const moneda = normalizarMoneda(
    parsearMonto(body.precioTotal) ? body.precioTotal : body.precio,
  );
  // Referencia del cobro en Stripe. El sitio manda stripeSessionId; el webhook de respaldo, referenciaPagoExterna.
  const referenciaPago =
    String(body.referenciaPagoExterna || body.stripeSessionId || "")
      .trim()
      .slice(0, 120) || null;

  // Tarifa, sillas y bebidas (el worker manda las dos últimas como texto en las notas).
  const tarifa = leerTarifa(body.vehiculo, body.tarifa);
  const { extras, notas: notasLimpias } = extrasDelWorker(body, tramoIndice);
  const nSillas = totalSillas(extras);
  const costoSillas = await precioSillas(
    c.env,
    nSillas,
    moneda,
    tipoViaje === "round_trip",
  );

  // extraStop/extraStopR no tienen columna propia — se anotan en `notas`
  // para no perder el dato. Si más adelante hace falta reportar sobre esto
  // específicamente, ahí se justifica agregarles columnas.
  const notaExtras = [
    Number(body.extraStop) > 0
      ? `${body.extraStop} parada(s) extra (ida)`
      : null,
    Number(body.extraStopR) > 0
      ? `${body.extraStopR} parada(s) extra (regreso)`
      : null,
  ]
    .filter(Boolean)
    .join(" · ");
  // Si el worker tuvo que vaciar un email mal escrito, se conserva el original en notas.
  const notaEmail = body.emailOriginal
    ? `Email original (inválido): ${body.emailOriginal}`
    : "";
  // Con varios vehículos el sitio manda "34 × CLASSIC SEDAN": el tipo se normaliza arriba
  // y el texto completo queda en las notas para no perder la cantidad.
  const notaVehiculos =
    cantidadVehiculos(body.vehiculo) > 1
      ? `Vehículos: ${String(body.vehiculo).replace(/\s*·\s*(premium|economy)\s*$/i, "")}`
      : "";
  // En cotizaciones a la medida el "tipo de viaje" es el tipo de evento (Boda, Grupo grande…).
  const tipoPersonalizado = textoTipoPersonalizado(body.tipoViaje);
  const notaTipo = tipoPersonalizado
    ? `Tipo de servicio: ${tipoPersonalizado}`
    : "";
  const notaTramo = reservaPadre
    ? `Multi-stop ${reservaPadre} · tramo ${tramoIndice}/${tramosTotal}`
    : "";
  const notas =
    [
      textoBebidas(extras),
      textoSillas(extras),
      notasLimpias,
      notaExtras,
      notaEmail,
      notaVehiculos,
      notaTipo,
      notaTramo,
    ]
      .filter(Boolean)
      .join(" — ") || null;
  // Desglose del precio para el voucher regenerable.
  const clampParadas = (v: unknown) =>
    Math.min(Math.max(parseInt(String(v)) || 0, 0), 9999);
  const paradasIda = clampParadas(body.extraStop);
  const paradasRegreso = clampParadas(body.extraStopR);
  const PRECIO_PARADA: Record<string, number> = { USD: 25, MXN: 500, CAD: 40 };
  // En multi-ruta el precio de cada traslado ya trae sus paradas y sillas sumadas: se restan
  // para que servicio + paradas + sillas + extras = monto y el desglose no marque "ajustado".
  const precioBruto = parsearMonto(body.precio) || null;
  const precioServicio =
    precioBruto !== null && reservaPadre
      ? Math.max(
          0,
          precioBruto -
            (paradasIda + paradasRegreso) * (PRECIO_PARADA[moneda] ?? 25) -
            costoSillas,
        )
      : precioBruto;
  const descuentoPct =
    Math.min(Math.max(Number(body.cuponDiscount) || 0, 0), 100) || null;
  // Solo lo que escribió el cliente: las `notas` del CRM las edita el equipo y no deben salir en el voucher.
  const notasCliente =
    notasLimpias
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 1000) || null;
  // `estado`, `fuente` y `registradoEn` son opcionales y solo los manda el importador del Sheet.
  const ESTADOS = [
    "cotizacion_pendiente",
    "cotizacion_respondida",
    "nueva",
    "confirmada",
    "completada",
    "cancelada",
  ];
  const FUENTES = ["web", "manual", "importada", "chatbot"];
  const fuente = FUENTES.includes(String(body.fuente))
    ? String(body.fuente)
    : codigo.toUpperCase().startsWith("CHAT-")
      ? "chatbot"
      : "web";
  // Web y chatbot entran como "nueva" para que el equipo la revise y la confirme.
  // El importador manda su propio estado; si no lo manda, una importada se da por confirmada.
  const estado = ESTADOS.includes(String(body.estado))
    ? String(body.estado)
    : !esVenta
      ? "cotizacion_pendiente"
      : fuente === "importada"
        ? "confirmada"
        : "nueva";
  // El efectivo se cobra al abordar: queda pendiente hasta que alguien lo marque como pagado.
  const estadoPago = !esVenta
    ? "no_aplica"
    : metodoPago === "efectivo"
      ? "pendiente"
      : "pagado";
  const registradoEn = registroAUtc(body.registradoEn);

  // Upsert por código. El worker puede mandar la misma reserva varias veces
  // (navegador, webhook de Stripe, reintentos del cron), así que reenviar nunca
  // debe deshacer trabajo del staff:
  //  - una cotización que pasa a venta se actualiza (estado, monto, pago);
  //  - si el staff ya la movió a completada/cancelada, el estado NO retrocede;
  //  - una venta nunca se degrada a cotización;
  //  - origen, destino, notas, etc. no se pisan (el staff pudo editarlos);
  //  - una venta que ya tiene pagos conserva su precio, moneda y desglose: el reenvío solo completa lo que falte.
  const previa = await c.env.DB.prepare(
    "SELECT id FROM reserva WHERE codigo = ? AND es_venta = 1",
  )
    .bind(codigo)
    .first<{ id: number }>();
  const conservar =
    previa && (await estadoCobro(c.env.DB, previa.id)).tiene_pagos ? 1 : 0;
  await c.env.DB.prepare(
    `INSERT INTO reserva (
       codigo, cliente_id, es_venta, estado, tipo_viaje, vehiculo_id,
       origen, destino, fecha_servicio, hora_servicio, fecha_regreso, hora_regreso,
       vuelo, vuelo_regreso, pasajeros, notas, monto, moneda, cupon_codigo,
       metodo_pago, estado_pago, referencia_pago_externa, idioma, fuente, created_at,
       reserva_padre, tramo_indice, tramos_total, precio_total_reserva
     ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,COALESCE(?, datetime('now')),?,?,?,?)
     ON CONFLICT(codigo) DO UPDATE SET
       es_venta = MAX(reserva.es_venta, excluded.es_venta),
       estado = CASE
         WHEN reserva.estado IN ('cotizacion_pendiente','cotizacion_respondida')
         THEN excluded.estado ELSE reserva.estado END,
       monto = CASE
         WHEN ? = 1 THEN reserva.monto
         WHEN excluded.es_venta = 1 OR reserva.es_venta = 0
         THEN excluded.monto ELSE reserva.monto END,
       moneda = CASE
         WHEN ? = 1 THEN reserva.moneda
         WHEN excluded.es_venta = 1 OR reserva.es_venta = 0
         THEN excluded.moneda ELSE reserva.moneda END,
       metodo_pago = COALESCE(excluded.metodo_pago, reserva.metodo_pago),
       estado_pago = CASE
         WHEN excluded.estado_pago = 'pagado' THEN 'pagado' ELSE reserva.estado_pago END,
       referencia_pago_externa = COALESCE(excluded.referencia_pago_externa, reserva.referencia_pago_externa),
       reserva_padre = COALESCE(reserva.reserva_padre, excluded.reserva_padre),
       tramo_indice = COALESCE(reserva.tramo_indice, excluded.tramo_indice),
       tramos_total = COALESCE(reserva.tramos_total, excluded.tramos_total),
       precio_total_reserva = CASE
         WHEN ? = 1 THEN COALESCE(reserva.precio_total_reserva, excluded.precio_total_reserva)
         ELSE COALESCE(excluded.precio_total_reserva, reserva.precio_total_reserva) END,
       updated_at = datetime('now')`,
  )
    .bind(
      codigo,
      clienteId,
      esVenta ? 1 : 0,
      estado,
      tipoViaje,
      vehiculoId,
      String(body.origen ?? ""),
      String(body.destino ?? ""),
      normalizarFecha(body.fecha),
      normalizarHora(body.hora),
      body.fechaRegreso ? normalizarFecha(body.fechaRegreso) : null,
      body.horaRegreso ? normalizarHora(body.horaRegreso) : null,
      body.vuelo || null,
      body.vueloRegreso || null,
      parseInt(String(body.pasajeros)) || 1,
      notas,
      monto,
      moneda,
      String(body.cupon ?? "")
        .trim()
        .toUpperCase() || null,
      metodoPago,
      estadoPago,
      referenciaPago,
      body.idioma === "en" ? "en" : "es",
      fuente,
      registradoEn,
      reservaPadre,
      tramoIndice,
      tramosTotal,
      precioTotalReserva,
      conservar,
      conservar,
      conservar,
    )
    .run();
  await c.env.DB.prepare(
    `UPDATE reserva SET confirmada_at = created_at
     WHERE codigo = ? AND confirmada_at IS NULL AND estado IN ('confirmada','completada')`,
  )
    .bind(codigo)
    .run();
  // Cobro de la web (Stripe o PayPal) al libro de pagos. Idempotente: un traslado recibe a lo más
  // un pago "web", sin importar cuántas veces el navegador, el webhook y el cron reenvíen la reserva.
  if (
    esVenta &&
    estadoPago === "pagado" &&
    ["stripe", "paypal"].includes(String(metodoPago)) &&
    monto > 0
  ) {
    await c.env.DB.prepare(
      `INSERT INTO pago (reserva_id, tipo, metodo, proveedor, origen, estado, monto, moneda, referencia)
       SELECT r.id, 'total', ?2, CASE WHEN ?2 = 'stripe' THEN 'stripe' END, ?6, 'confirmado', ?3, ?4, ?5
       FROM reserva r
       WHERE r.codigo = ?1
         AND NOT EXISTS (SELECT 1 FROM pago p WHERE p.reserva_id = r.id AND p.origen IN ('web','migracion'))`,
    )
      .bind(
        codigo,
        metodoPago,
        monto,
        moneda,
        referenciaPago,
        fuente === "importada" ? "migracion" : "web",
      )
      .run();
  }
  // El desglose se completa sin pisar: un reenvío sin esos datos no los borra.
  await c.env.DB.prepare(
    `UPDATE reserva SET
       precio_servicio = CASE WHEN ?18 = 1 THEN COALESCE(precio_servicio, ?1)
                              ELSE COALESCE(?1, precio_servicio) END,
       descuento_pct   = COALESCE(?2, descuento_pct),
       paradas_ida     = CASE WHEN ?3 > 0 AND (?18 = 0 OR paradas_ida = 0) THEN ?3 ELSE paradas_ida END,
       paradas_regreso = CASE WHEN ?4 > 0 AND (?18 = 0 OR paradas_regreso = 0) THEN ?4 ELSE paradas_regreso END,
       notas_cliente   = COALESCE(notas_cliente, ?5),
       vehiculos       = CASE WHEN ?7 > 1 AND (?18 = 0 OR vehiculos = 1) THEN ?7 ELSE vehiculos END,
       tarifa           = CASE WHEN ?18 = 1 THEN COALESCE(tarifa, ?8) ELSE COALESCE(?8, tarifa) END,
       sillas_bebe      = CASE WHEN ?9 > 0 AND (?18 = 0 OR sillas_bebe + sillas_nino + sillas_booster = 0) THEN ?10 ELSE sillas_bebe END,
       sillas_nino      = CASE WHEN ?9 > 0 AND (?18 = 0 OR sillas_bebe + sillas_nino + sillas_booster = 0) THEN ?11 ELSE sillas_nino END,
       sillas_booster   = CASE WHEN ?9 > 0 AND (?18 = 0 OR sillas_bebe + sillas_nino + sillas_booster = 0) THEN ?12 ELSE sillas_booster END,
       precio_sillas    = CASE WHEN ?9 > 0 AND (?18 = 0 OR sillas_bebe + sillas_nino + sillas_booster = 0) THEN ?13 ELSE precio_sillas END,
       bebidas_agua     = CASE WHEN ?14 > 0 THEN ?15 ELSE bebidas_agua END,
       bebidas_refresco = CASE WHEN ?14 > 0 THEN ?16 ELSE bebidas_refresco END,
       bebidas_cerveza  = CASE WHEN ?14 > 0 THEN ?17 ELSE bebidas_cerveza END
     WHERE codigo = ?6`,
  )
    .bind(
      precioServicio,
      descuentoPct,
      paradasIda,
      paradasRegreso,
      notasCliente,
      codigo,
      Math.min(Math.max(cantidadVehiculos(body.vehiculo) || 1, 1), 9999),
      tarifa,
      nSillas,
      extras.sillas_bebe,
      extras.sillas_nino,
      extras.sillas_booster,
      costoSillas,
      totalBebidas(extras),
      extras.bebidas_agua,
      extras.bebidas_refresco,
      extras.bebidas_cerveza,
      conservar,
    )
    .run();
  // Si el código trae landing (LTR-XXXXXX-OODD), se guardan los ids de origen y destino y,
  // con la tabla `ancla`, también las zonas de precio (zona_origen_id / zona_destino_id).
  const ancla = decodificarCodigo(codigo);
  if (ancla) {
    // Si el cliente cambió la ruta, las anclas de la landing se guardan como origen de la visita,
    // pero las zonas de precio NO se derivan de ellas: ya no son la ruta reservada.
    await c.env.DB.prepare(
      `UPDATE reserva SET
         ancla_origen_id  = COALESCE(ancla_origen_id, ?1),
         ancla_destino_id = COALESCE(ancla_destino_id, ?2),
         landing_modificada = ?4,
         zona_origen_id   = CASE WHEN ?4 = 1 THEN zona_origen_id
                                 ELSE COALESCE(zona_origen_id, (SELECT zona_id FROM ancla WHERE id = ?1)) END,
         zona_destino_id  = CASE WHEN ?4 = 1 THEN zona_destino_id
                                 ELSE COALESCE(zona_destino_id, (SELECT zona_id FROM ancla WHERE id = ?2)) END
       WHERE codigo = ?3`,
    )
      .bind(ancla.origenId, ancla.destinoId, codigo, ancla.modificada ? 1 : 0)
      .run();
  }
  // Consumibles pedidos al reservar (opcional). Nunca debe impedir guardar una reserva pagada.
  try {
    await guardarItemsCliente(c.env.DB, codigo, moneda, body.productos);
  } catch (e) {
    console.error("consumibles:", e);
  }
  // Notificaciones. Nada de esto debe impedir guardar una reserva pagada.
  try {
    const fila = await c.env.DB.prepare(
      "SELECT id FROM reserva WHERE codigo = ?",
    )
      .bind(codigo)
      .first<{ id: number }>();
    if (fila) {
      let notificarId: number | null = fila.id;
      if (reservaPadre) {
        // Varios traslados: se avisa una sola vez, cuando ya llegaron todos los tramos.
        const g = await c.env.DB.prepare(
          `SELECT COUNT(*) AS n,
                  (SELECT id FROM reserva WHERE reserva_padre = ?1 ORDER BY tramo_indice, id LIMIT 1) AS primero
           FROM reserva WHERE reserva_padre = ?1`,
        )
          .bind(reservaPadre)
          .first<{ n: number; primero: number }>();
        notificarId =
          (g?.n ?? 0) >= (tramosTotal ?? 1) ? (g?.primero ?? null) : null;
      }
      if (notificarId) {
        await encolarReserva(c.env.DB, notificarId);
        await sincronizarSolicitudComentario(c.env.DB, notificarId);
      }
      c.executionCtx.waitUntil(procesarPendientes(c.env, 10));
    }
  } catch (e) {
    console.error("notificaciones:", e);
  }
  return c.json({ status: "ok", codigo });
});
// ════════════════════════════════════════════════════════════════════════
//  POST /reservas/stripe-evento — el worker de pagos avisa de lo ocurrido en Stripe.
//  Solo reembolsos: si ya están registrados no hace nada; si no, los registra.
// ════════════════════════════════════════════════════════════════════════
reservasRoutes.post("/stripe-evento", requireServiceToken(), async (c) => {
  const b = await c.req.json<Record<string, unknown>>().catch(() => null);
  if (!b || b.tipo !== "reembolso")
    return c.json({ error: "evento no soportado" }, 400);
  const codigo = String(b.codigo ?? "")
    .trim()
    .toUpperCase();
  const total = Number(b.monto); // reembolsado acumulado del cobro
  if (!codigo || !(total > 0)) return c.json({ error: "datos inválidos" }, 400);

  const { results } = await c.env.DB.prepare(
    `SELECT id, codigo, monto, estado_pago, monto_reembolsado
     FROM reserva WHERE (codigo = ?1 OR reserva_padre = ?1) AND es_venta = 1`,
  )
    .bind(codigo)
    .all<{
      id: number;
      codigo: string;
      monto: number;
      estado_pago: string;
      monto_reembolsado: number | null;
    }>();
  if (!results.length) return c.json({ resultado: "no_encontrada" }, 404);

  const yaRegistrado = results.reduce(
    (s, r) => s + Number(r.monto_reembolsado ?? 0),
    0,
  );
  if (total <= yaRegistrado + 0.005)
    return c.json({ resultado: "ya_registrado" });
  // Con varios traslados no se puede saber a cuál corresponde: se avisa para resolverlo a mano.
  if (results.length > 1) return c.json({ resultado: "sin_asignar" });

  const r = results[0];
  const nuevo = Math.min(total, Number(r.monto));
  await c.env.DB.batch([
    c.env.DB.prepare(
      "UPDATE reserva SET estado_pago = 'reembolsado', monto_reembolsado = ?, updated_at = datetime('now') WHERE id = ?",
    ).bind(nuevo, r.id),
    c.env.DB.prepare(
      "INSERT INTO reserva_evento (reserva_id, usuario_id, tipo, detalle) VALUES (?, NULL, 'estado', ?)",
    ).bind(
      r.id,
      JSON.stringify({
        estado_pago: { antes: r.estado_pago, despues: "reembolsado" },
        monto_reembolsado: { antes: r.monto_reembolsado, despues: nuevo },
        reembolso_stripe: {
          antes: null,
          despues: "hecho directamente en Stripe",
        },
      }),
    ),
  ]);
  registrarActividad(c, null, "reserva.reembolso_stripe", {
    entidad: "reserva",
    entidadId: r.id,
    detalle: { codigo: r.codigo, monto: nuevo },
  });
  return c.json({ resultado: "registrado" });
});
// ════════════════════════════════════════════════════════════════════════
//  GET /reservas — lista para el panel, con filtros básicos
// ════════════════════════════════════════════════════════════════════════
reservasRoutes.get("/", requireAuth("reservas.ver"), async (c) => {
  const { estado, desde, hasta, q } = c.req.query();
  const limit = Math.min(parseInt(c.req.query("limit") ?? "50") || 50, 200);
  const offset = Math.max(parseInt(c.req.query("offset") ?? "0") || 0, 0);

  const condiciones: string[] = [];
  const params: unknown[] = [];

  if (estado) {
    condiciones.push("r.estado = ?");
    params.push(estado);
  }
  if (desde) {
    condiciones.push("r.fecha_servicio >= ?");
    params.push(desde);
  }
  if (hasta) {
    condiciones.push("r.fecha_servicio <= ?");
    params.push(hasta);
  }
  if (q) {
    condiciones.push("(r.codigo LIKE ? OR c.nombre LIKE ? OR c.email LIKE ?)");
    const like = `%${q}%`;
    params.push(like, like, like);
  }

  const where = condiciones.length ? `WHERE ${condiciones.join(" AND ")}` : "";

  const { results } = await c.env.DB.prepare(
    `SELECT r.id, r.codigo, r.estado, r.es_venta, r.tipo_viaje, r.vehiculo_id,
            r.origen, r.destino, r.fecha_servicio, r.hora_servicio, r.fecha_regreso, r.hora_regreso,
            r.monto, r.moneda, r.estado_pago, r.created_at, r.vehiculos,
            (SELECT COUNT(*) FROM asignacion a WHERE a.reserva_id = r.id AND a.chofer_id IS NOT NULL) AS asignadas,
            c.nombre AS cliente_nombre, c.email AS cliente_email
     FROM reserva r
     JOIN cliente c ON c.id = r.cliente_id
     ${where}
     ORDER BY r.fecha_servicio DESC, r.id DESC
     LIMIT ? OFFSET ?`,
  )
    .bind(...params, limit, offset)
    .all();

  return c.json({ reservas: results });
});

// ════════════════════════════════════════════════════════════════════════
//  GET /reservas/:id — detalle completo
// ════════════════════════════════════════════════════════════════════════
reservasRoutes.get("/:id", requireAuth("reservas.ver"), async (c) => {
  const id = parseInt(c.req.param("id"));
  if (!Number.isFinite(id)) return c.json({ error: "id inválido" }, 400);

  const reserva = await c.env.DB.prepare(
    `SELECT r.*, c.nombre AS cliente_nombre, c.email AS cliente_email, c.telefono AS cliente_telefono,
            ao.nombre AS ancla_origen_nombre, ad.nombre AS ancla_destino_nombre,
            uc.nombre AS confirmada_por_nombre
     FROM reserva r
     JOIN cliente c ON c.id = r.cliente_id
     LEFT JOIN ancla ao ON ao.id = r.ancla_origen_id
     LEFT JOIN ancla ad ON ad.id = r.ancla_destino_id
     LEFT JOIN usuario uc ON uc.id = r.confirmada_por
     WHERE r.id = ?`,
  )
    .bind(id)
    .first();

  if (!reserva) return c.json({ error: "No encontrada" }, 404);
  const hermanos = reserva.grupo_id
    ? (
        await c.env.DB.prepare(
          `SELECT id, codigo, tramo_indice, estado, es_venta, estado_pago, tipo_viaje,
                  fecha_servicio, hora_servicio, fecha_regreso, hora_regreso, origen, destino,
                  monto, moneda, pasajeros, vehiculos, monto_reembolsado, monto_retenido
           FROM reserva WHERE grupo_id = ? ORDER BY COALESCE(tramo_indice, 0), id`,
        )
          .bind(reserva.grupo_id)
          .all()
      ).results
    : [];
  // Con la reserva pagada por completo, solo un admin cambia lo que afecta el precio (regla en candado-precio.ts).
  const cobrado = await cobradoTraslado(c.env.DB, id);
  const { pagado_completo, tiene_pagos } = await estadoCobro(c.env.DB, id);
  return c.json({
    reserva,
    hermanos,
    cobrado,
    pagado_completo,
    puede_editar_precio: !pagado_completo || esAdmin(c.get("usuario")),
    puede_cambiar_moneda: !tiene_pagos,
  });
});

// ════════════════════════════════════════════════════════════════════════
//  PATCH /reservas/:id — cambiar estado o notas desde el panel
//  (MVP: solo estos dos campos; el resto se agrega si hace falta editar más)
// ════════════════════════════════════════════════════════════════════════
const ESTADOS_VALIDOS = [
  "cotizacion_pendiente",
  "cotizacion_respondida",
  "nueva",
  "confirmada",
  "completada",
  "cancelada",
];
