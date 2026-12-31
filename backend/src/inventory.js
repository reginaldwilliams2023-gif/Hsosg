import { pool, withTransaction } from './db.js';

export async function releaseExpiredReservations(client) {
  const expired = await client.query(
    `UPDATE inventory_reservations reservation
     SET released_at = NOW()
     FROM orders order_record
     WHERE reservation.order_id = order_record.id
       AND order_record.status = 'pending_payment'
       AND reservation.released_at IS NULL
       AND reservation.expires_at <= NOW()
     RETURNING reservation.order_id, reservation.product_id, reservation.quantity`
  );
  if (!expired.rowCount) return 0;

  const productQuantities = new Map();
  const expiredOrderIds = new Set();
  for (const reservation of expired.rows) {
    productQuantities.set(
      reservation.product_id,
      (productQuantities.get(reservation.product_id) || 0) + reservation.quantity
    );
    expiredOrderIds.add(reservation.order_id);
  }
  for (const [productId, quantity] of productQuantities) {
    await client.query(
      `UPDATE products SET stock_quantity = stock_quantity + $2, updated_at = NOW()
       WHERE id = $1 AND stock_quantity IS NOT NULL`,
      [productId, quantity]
    );
  }
  await client.query(
    `UPDATE orders SET status = 'cancelled', updated_at = NOW()
     WHERE id = ANY($1::uuid[]) AND status = 'pending_payment'`,
    [[...expiredOrderIds]]
  );
  return expired.rowCount;
}

export async function cleanExpiredReservations() {
  return withTransaction((client) => releaseExpiredReservations(client));
}

export function startInventoryCleanup(intervalMs = 60_000) {
  const timer = setInterval(() => {
    cleanExpiredReservations().then((releasedCount) => {
      if (releasedCount) {
        console.info(`Released ${releasedCount} expired inventory reservation(s).`);
      }
    }).catch((error) => {
      console.error('Could not release expired inventory reservations.', error);
    });
  }, intervalMs);
  timer.unref();
  return timer;
}
