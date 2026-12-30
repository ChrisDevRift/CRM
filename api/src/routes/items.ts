// api/src/routes/items.ts
// Consumibles de una reserva. Se monta en /reservas (rutas /:id/items).
import { Hono } from 'hono';
import type { Bindings } from '../types';
import { requireAuth, type UsuarioSesion } from '../lib/auth';
import { precioEnMoneda, type ProductoFila } from '../lib/items';
import { validarCambioPrecio } from '../lib/candado-precio';
import { recalcularEstadoPago } from '../lib/pagos';

type Env = { Bindings: Bindings; Variables: { usuario: UsuarioSesion } };
export const itemsRoutes = new Hono<Env>();
const r2 = (n: number) => Math.round(n * 100) / 100;

// GET /reservas/:id/items
itemsRoutes.get('/:id/items', requireAuth('reservas.ver'), async (c) => {
  const id = parseInt(c.req.param('id'));
  if (!Number.isFinite(id)) return c.json({ error: 'id inválido' }, 400);
  const { results } = await c.env.DB.prepare(
    `SELECT id, producto_id, codigo_producto, nombre, cantidad, precio_unitario, moneda, subtotal, origen, created_at
     FROM reserva_item WHERE reserva_id = ? ORDER BY id`,
  )
    .bind(id)
    .all();
  return c.json({ items: results });
});

// POST /reservas/:id/items  { codigo, cantidad, origen?: 'staff' | 'incluido', motivo? }
// Agregar un consumible suma su subtotal al monto de la reserva (salvo los "incluidos", que van a 0).
itemsRoutes.post('/:id/items', requireAuth('reservas.editar'), async (c) => {
  const id = parseInt(c.req.param('id'));
  if (!Number.isFinite(id)) return c.json({ error: 'id inválido' }, 400);
  const body = await c.req.json<{ codigo?: string; cantidad?: unknown; origen?: string; motivo?: unknown }>().catch(() => null);
  const codigo = String(body?.codigo ?? '').trim().toUpperCase();
  const cantidad = Number(body?.cantidad);
  const origen = body?.origen === 'incluido' ? 'incluido' : 'staff';
  if (!codigo) return c.json({ error: 'Falta el producto' }, 400);
  if (!Number.isInteger(cantidad) || cantidad < 1) return c.json({ error: 'cantidad: entero mayor o igual a 1' }, 400);

  const db = c.env.DB;
  const reserva = await db
    .prepare('SELECT id, monto, moneda FROM reserva WHERE id = ?')
    .bind(id)
    .first<{ id: number; monto: number; moneda: string }>();
  if (!reserva) return c.json({ error: 'Reserva no encontrada' }, 404);

  const p = await db.prepare('SELECT * FROM producto WHERE codigo = ?').bind(codigo).first<ProductoFila & { nombre_es: string }>();
  if (!p) return c.json({ error: 'Producto no encontrado' }, 404);
  if (!p.activo) return c.json({ error: 'El producto está desactivado' }, 400);
  if (cantidad > p.cantidad_max) return c.json({ error: `Máximo ${p.cantidad_max} por línea` }, 400);

  const unitario = origen === 'incluido' ? 0 : precioEnMoneda(p, reserva.moneda);
  const subtotal = r2(unitario * cantidad);
  const montoNuevo = r2(reserva.monto + subtotal);
  const permitido = await validarCambioPrecio(db, {
    reservaId: id,
    usuario: c.get('usuario'),
    campos: subtotal > 0 ? ['monto'] : [],
    motivo: body?.motivo,
  });
  if (!permitido.ok) return c.json({ error: permitido.error }, permitido.status);

  const cambios: Record<string, { antes: unknown; despues: unknown }> = {
    consumible: { antes: '—', despues: `${cantidad} × ${p.nombre_es}${origen === 'incluido' ? ' (incluido)' : ''}` },
  };
  if (subtotal > 0) cambios.monto = { antes: reserva.monto, despues: montoNuevo };
  if (permitido.motivo) cambios.motivo = { antes: null, despues: permitido.motivo };

  const stmts: D1PreparedStatement[] = [
    db
      .prepare(
        `INSERT INTO reserva_item
           (reserva_id, producto_id, codigo_producto, nombre, cantidad, precio_unitario, moneda, subtotal, origen)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(reserva_id, codigo_producto, origen) DO UPDATE SET
           cantidad = cantidad + excluded.cantidad,
           subtotal = subtotal + excluded.subtotal,
           precio_unitario = ROUND((subtotal + excluded.subtotal) / (cantidad + excluded.cantidad), 2)`,
      )
      .bind(id, p.id, p.codigo, p.nombre_es, cantidad, unitario, reserva.moneda, subtotal, origen),
  ];
  if (subtotal > 0) {
    stmts.push(db.prepare("UPDATE reserva SET monto = ?, updated_at = datetime('now') WHERE id = ?").bind(montoNuevo, id));
  }
  stmts.push(
    db
      .prepare("INSERT INTO reserva_evento (reserva_id, usuario_id, tipo, detalle) VALUES (?, ?, 'editada', ?)")
      .bind(id, c.get('usuario').id, JSON.stringify(cambios)),
  );
  await db.batch(stmts);
  if (subtotal > 0) await recalcularEstadoPago(db, id, c.get('usuario').id);
  return c.json({ status: 'ok', monto: montoNuevo }, 201);
});

// DELETE /reservas/:id/items/:itemId  { motivo? } — quita el consumible y descuenta su subtotal del monto
itemsRoutes.delete('/:id/items/:itemId', requireAuth('reservas.editar'), async (c) => {
  const id = parseInt(c.req.param('id'));
  const itemId = parseInt(c.req.param('itemId'));
  if (!Number.isFinite(id) || !Number.isFinite(itemId)) return c.json({ error: 'id inválido' }, 400);

  const db = c.env.DB;
  const item = await db
    .prepare('SELECT id, nombre, cantidad, subtotal, moneda, origen FROM reserva_item WHERE id = ? AND reserva_id = ?')
    .bind(itemId, id)
    .first<{ id: number; nombre: string; cantidad: number; subtotal: number; moneda: string; origen: string }>();
  if (!item) return c.json({ error: 'No encontrado' }, 404);
  const reserva = await db
    .prepare('SELECT monto, moneda FROM reserva WHERE id = ?')
    .bind(id)
    .first<{ monto: number; moneda: string }>();
  if (!reserva) return c.json({ error: 'Reserva no encontrada' }, 404);

  // Solo se ajusta el monto si el consumible cobraba y está en la misma moneda que la reserva.
  const ajusta = item.subtotal > 0 && item.origen !== 'incluido' && item.moneda === reserva.moneda;
  const montoNuevo = ajusta ? Math.max(r2(reserva.monto - item.subtotal), 0) : reserva.monto;
  const body = await c.req.json<{ motivo?: unknown }>().catch(() => null); // el cuerpo es opcional
  const permitido = await validarCambioPrecio(db, {
    reservaId: id,
    usuario: c.get('usuario'),
    campos: ajusta ? ['monto'] : [],
    motivo: body?.motivo,
  });
  if (!permitido.ok) return c.json({ error: permitido.error }, permitido.status);

  const cambios: Record<string, { antes: unknown; despues: unknown }> = {
    consumible: { antes: `${item.cantidad} × ${item.nombre}`, despues: '—' },
  };
  if (ajusta) cambios.monto = { antes: reserva.monto, despues: montoNuevo };
  if (permitido.motivo) cambios.motivo = { antes: null, despues: permitido.motivo };

  const stmts: D1PreparedStatement[] = [db.prepare('DELETE FROM reserva_item WHERE id = ?').bind(itemId)];
  if (ajusta) {
    stmts.push(db.prepare("UPDATE reserva SET monto = ?, updated_at = datetime('now') WHERE id = ?").bind(montoNuevo, id));
  }
  stmts.push(
    db
      .prepare("INSERT INTO reserva_evento (reserva_id, usuario_id, tipo, detalle) VALUES (?, ?, 'editada', ?)")
      .bind(id, c.get('usuario').id, JSON.stringify(cambios)),
  );
  await db.batch(stmts);
  if (ajusta) await recalcularEstadoPago(db, id, c.get('usuario').id);
  return c.json({ status: 'ok', monto: montoNuevo, monto_ajustado: ajusta });
});