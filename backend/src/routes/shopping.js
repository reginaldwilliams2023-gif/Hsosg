import { Router } from 'express';
import { asyncRoute } from '../async-route.js';
import { pool, withTransaction } from '../db.js';
import { releaseExpiredReservations } from '../inventory.js';
import { parseProductId, requireCsrf, requireCustomerAuth } from '../middleware.js';

const router = Router();

async function getShoppingList(storeKey, table) {
  const result = await pool.query(
    `SELECT p.id, p.slug, p.name, p.category, p.description,
            p.price_ngn AS "price", p.compare_at_ngn AS "originalPrice",
            p.rating, p.badge, p.accent, p.stock_quantity AS "stockQuantity",
            ${table === 'cart_items' ? 'i.quantity' : 'NULL::INTEGER AS quantity'}
     FROM ${table} i JOIN products p ON p.id = i.product_id
     WHERE i.store_key = $1 AND p.active = TRUE
       AND (p.vendor_id IS NULL OR EXISTS (
         SELECT 1 FROM vendor_profiles v
         WHERE v.user_id = p.vendor_id AND v.status = 'approved'
       ))
     ORDER BY ${table === 'cart_items' ? 'i.updated_at DESC' : 'i.created_at DESC'}`,
    [storeKey]
  );
  return result.rows;
}

router.get('/cart', asyncRoute(async (request, response) => {
  const items = await getShoppingList(request.session.storeKey, 'cart_items');
  const subtotalResult = await pool.query(
    `SELECT COALESCE(SUM(p.price_ngn * c.quantity), 0)::TEXT AS subtotal
     FROM cart_items c JOIN products p ON p.id = c.product_id
     WHERE c.store_key = $1 AND p.active = TRUE
       AND (p.vendor_id IS NULL OR EXISTS (
         SELECT 1 FROM vendor_profiles v
         WHERE v.user_id = p.vendor_id AND v.status = 'approved'
       ))`,
    [request.session.storeKey]
  );
  response.json({
    items,
    itemCount: items.reduce((sum, item) => sum + item.quantity, 0),
    subtotal: subtotalResult.rows[0].subtotal
  });
}));

router.post('/cart/items', requireCsrf, asyncRoute(async (request, response) => {
  const productId = parseProductId(request.body.productId);
  const quantity = request.body.quantity === undefined ? 1 : Number(request.body.quantity);
  if (!productId || !Number.isInteger(quantity) || quantity < 1 || quantity > 99) {
    response.status(400).json({ error: 'Choose a valid product and quantity from 1 to 99.' });
    return;
  }

  const result = await pool.query(
    `INSERT INTO cart_items (store_key, product_id, quantity)
     SELECT $1, p.id, $3 FROM products p
     WHERE p.id = $2 AND p.active = TRUE
       AND (p.stock_quantity IS NULL OR p.stock_quantity >= $3)
       AND (p.vendor_id IS NULL OR EXISTS (
         SELECT 1 FROM vendor_profiles v
         WHERE v.user_id = p.vendor_id AND v.status = 'approved'
       ))
     ON CONFLICT (store_key, product_id) DO UPDATE
       SET quantity = cart_items.quantity + EXCLUDED.quantity, updated_at = NOW()
       WHERE EXISTS (
         SELECT 1 FROM products p
         WHERE p.id = EXCLUDED.product_id
           AND cart_items.quantity + EXCLUDED.quantity <= 99
           AND (p.stock_quantity IS NULL OR p.stock_quantity >= cart_items.quantity + EXCLUDED.quantity)
           AND (p.vendor_id IS NULL OR EXISTS (
             SELECT 1 FROM vendor_profiles v
             WHERE v.user_id = p.vendor_id AND v.status = 'approved'
           ))
       )
     RETURNING product_id, quantity`,
    [request.session.storeKey, productId, quantity]
  );
  if (!result.rowCount) {
    response.status(409).json({ error: 'Product is unavailable or there is not enough stock for this quantity.' });
    return;
  }

  response.status(201).json({ item: result.rows[0] });
}));

router.patch('/cart/items/:productId', requireCsrf, asyncRoute(async (request, response) => {
  const productId = parseProductId(request.params.productId);
  const quantity = Number(request.body.quantity);
  if (!productId || !Number.isInteger(quantity) || quantity < 1 || quantity > 99) {
    response.status(400).json({ error: 'Quantity must be a whole number from 1 to 99.' });
    return;
  }

  const result = await pool.query(
    `UPDATE cart_items c SET quantity = $3, updated_at = NOW()
     WHERE store_key = $1 AND product_id = $2
       AND EXISTS (
         SELECT 1 FROM products p WHERE p.id = c.product_id
           AND (p.stock_quantity IS NULL OR p.stock_quantity >= $3)
           AND (p.vendor_id IS NULL OR EXISTS (
             SELECT 1 FROM vendor_profiles v
             WHERE v.user_id = p.vendor_id AND v.status = 'approved'
           ))
       )
     RETURNING product_id, quantity`,
    [request.session.storeKey, productId, quantity]
  );
  if (!result.rowCount) {
    const exists = await pool.query(
      'SELECT 1 FROM cart_items WHERE store_key = $1 AND product_id = $2',
      [request.session.storeKey, productId]
    );
    response.status(exists.rowCount ? 409 : 404).json({
      error: exists.rowCount
        ? 'Requested quantity exceeds available stock.'
        : 'Cart item was not found.'
    });
    return;
  }
  response.json({ item: result.rows[0] });
}));

router.delete('/cart/items/:productId', requireCsrf, asyncRoute(async (request, response) => {
  const productId = parseProductId(request.params.productId);
  if (!productId) {
    response.status(400).json({ error: 'Product ID is invalid.' });
    return;
  }
  await pool.query(
    'DELETE FROM cart_items WHERE store_key = $1 AND product_id = $2',
    [request.session.storeKey, productId]
  );
  response.status(204).end();
}));

router.get('/wishlist', asyncRoute(async (request, response) => {
  response.json({ items: await getShoppingList(request.session.storeKey, 'wishlist_items') });
}));

router.put('/wishlist/items/:productId', requireCsrf, asyncRoute(async (request, response) => {
  const productId = parseProductId(request.params.productId);
  if (!productId) {
    response.status(400).json({ error: 'Product ID is invalid.' });
    return;
  }
  const result = await pool.query(
    `INSERT INTO wishlist_items (store_key, product_id)
     SELECT $1, p.id FROM products p WHERE p.id = $2 AND p.active = TRUE
       AND (p.vendor_id IS NULL OR EXISTS (
         SELECT 1 FROM vendor_profiles v
         WHERE v.user_id = p.vendor_id AND v.status = 'approved'
       ))
     ON CONFLICT (store_key, product_id) DO NOTHING
     RETURNING product_id`,
    [request.session.storeKey, productId]
  );
  const exists = result.rowCount || await pool.query(
    `SELECT 1 FROM wishlist_items i JOIN products p ON p.id = i.product_id
     WHERE i.store_key = $1 AND i.product_id = $2 AND p.active = TRUE
       AND (p.vendor_id IS NULL OR EXISTS (
         SELECT 1 FROM vendor_profiles v
         WHERE v.user_id = p.vendor_id AND v.status = 'approved'
       ))`,
    [request.session.storeKey, productId]
  ).then((queryResult) => queryResult.rowCount);
  if (!exists) {
    response.status(404).json({ error: 'Product is unavailable.' });
    return;
  }
  response.status(result.rowCount ? 201 : 200).json({ productId });
}));

router.delete('/wishlist/items/:productId', requireCsrf, asyncRoute(async (request, response) => {
  const productId = parseProductId(request.params.productId);
  if (!productId) {
    response.status(400).json({ error: 'Product ID is invalid.' });
    return;
  }
  await pool.query(
    'DELETE FROM wishlist_items WHERE store_key = $1 AND product_id = $2',
    [request.session.storeKey, productId]
  );
  response.status(204).end();
}));

router.post('/orders', requireCsrf, requireCustomerAuth, asyncRoute(async (request, response) => {
  const result = await withTransaction(async (client) => {
    await releaseExpiredReservations(client);
    const cart = await client.query(
      `SELECT p.id, p.name, p.price_ngn, p.vendor_id, p.stock_quantity,
              p.price_ngn * c.quantity AS line_total_ngn, c.quantity
       FROM cart_items c JOIN products p ON p.id = c.product_id
       WHERE c.store_key = $1 AND p.active = TRUE
         AND (p.vendor_id IS NULL OR EXISTS (
           SELECT 1 FROM vendor_profiles v
           WHERE v.user_id = p.vendor_id AND v.status = 'approved'
         ))
       ORDER BY p.id
       FOR UPDATE OF c, p`,
      [request.session.storeKey]
    );
    if (!cart.rowCount) return null;
    if (cart.rows.some((item) => item.stock_quantity !== null && item.stock_quantity < item.quantity)) {
      return { stockUnavailable: true };
    }

    const subtotalResult = await client.query(
      `SELECT COALESCE(SUM(p.price_ngn * c.quantity), 0)::TEXT AS subtotal
       FROM cart_items c JOIN products p ON p.id = c.product_id
       WHERE c.store_key = $1 AND p.active = TRUE
         AND (p.vendor_id IS NULL OR EXISTS (
           SELECT 1 FROM vendor_profiles v
           WHERE v.user_id = p.vendor_id AND v.status = 'approved'
         ))`,
      [request.session.storeKey]
    );
    const subtotal = subtotalResult.rows[0].subtotal;
    const reference = `VM-${Date.now().toString(36).toUpperCase()}-${Math.random().toString(36).slice(2, 7).toUpperCase()}`;
    const order = request.customerAuth.type === 'supabase'
      ? await client.query(
        `INSERT INTO orders
           (public_reference, supabase_user_id, contact_email, status, subtotal_ngn)
         VALUES ($1, $2, $3, 'pending_payment', $4)
         RETURNING id, public_reference AS "reference", status,
                   subtotal_ngn AS "subtotal", created_at AS "createdAt"`,
        [reference, request.customerAuth.id, request.customerAuth.email, subtotal]
      )
      : await client.query(
        `INSERT INTO orders (public_reference, user_id, contact_email, status, subtotal_ngn)
         SELECT $1, u.id, u.email, 'pending_payment', $2 FROM users u WHERE u.id = $3
         RETURNING id, public_reference AS "reference", status,
                   subtotal_ngn AS "subtotal", created_at AS "createdAt"`,
        [reference, subtotal, request.customerAuth.id]
      );
    if (!order.rowCount) throw new Error('Authenticated user record was not found while creating the order.');

    for (const item of cart.rows) {
      const orderItem = await client.query(
        `INSERT INTO order_items
           (order_id, product_id, product_name, quantity, unit_price_ngn, line_total_ngn, vendor_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         RETURNING id`,
        [order.rows[0].id, item.id, item.name, item.quantity, item.price_ngn, item.line_total_ngn, item.vendor_id]
      );
      if (item.stock_quantity !== null) {
        const inventory = await client.query(
          `UPDATE products SET stock_quantity = stock_quantity - $2, updated_at = NOW()
           WHERE id = $1 AND stock_quantity >= $2 RETURNING id`,
          [item.id, item.quantity]
        );
        if (!inventory.rowCount) {
          const error = new Error('One or more cart items no longer have enough stock.');
          error.status = 409;
          throw error;
        }
        await client.query(
          `INSERT INTO inventory_reservations
             (order_item_id, order_id, product_id, quantity, expires_at)
           VALUES ($1, $2, $3, $4, NOW() + INTERVAL '30 minutes')`,
          [orderItem.rows[0].id, order.rows[0].id, item.id, item.quantity]
        );
      }
    }

    await client.query('DELETE FROM cart_items WHERE store_key = $1', [request.session.storeKey]);
    return order.rows[0];
  });

  if (result?.stockUnavailable) {
    response.status(409).json({ error: 'One or more cart items no longer have enough stock.' });
    return;
  }
  if (!result) {
    response.status(400).json({ error: 'Your cart is empty.' });
    return;
  }
  response.status(202).json({
    order: result,
    paymentRequired: true,
    message: 'Order recorded as pending payment. Payment processing is not configured.'
  });
}));

router.get('/orders', requireCustomerAuth, asyncRoute(async (request, response) => {
  const result = await pool.query(
    `SELECT id, public_reference AS reference, status, subtotal_ngn AS subtotal,
            currency, created_at AS "createdAt"
     FROM orders
     WHERE ($1 = 'legacy' AND user_id = $2::uuid)
        OR ($1 = 'supabase' AND supabase_user_id = $3::uuid)
     ORDER BY created_at DESC LIMIT 50`,
    [request.customerAuth.type, request.customerAuth.type === 'legacy' ? request.customerAuth.id : null,
      request.customerAuth.type === 'supabase' ? request.customerAuth.id : null]
  );
  response.json({ orders: result.rows });
}));

router.get('/orders/:orderId', requireCustomerAuth, asyncRoute(async (request, response) => {
  const orderId = request.params.orderId;
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(orderId)) {
    response.status(400).json({ error: 'Order ID is invalid.' });
    return;
  }

  const ownerColumn = request.customerAuth.type === 'supabase' ? 'supabase_user_id' : 'user_id';
  const orderResult = await pool.query(
    `SELECT id, public_reference AS reference, status, payment_provider AS "paymentProvider",
            payment_reference AS "paymentReference", currency,
            subtotal_ngn AS subtotal, created_at AS "createdAt"
     FROM orders WHERE id = $1 AND ${ownerColumn} = $2`,
    [orderId, request.customerAuth.id]
  );
  if (!orderResult.rowCount) {
    response.status(404).json({ error: 'Order was not found in your account.' });
    return;
  }

  const [itemsResult, historyResult] = await Promise.all([
    pool.query(
      `SELECT oi.product_id AS "productId", oi.product_name AS "productName",
              oi.quantity, oi.unit_price_ngn AS "unitPrice", oi.line_total_ngn AS "lineTotal",
              oi.vendor_id AS "vendorId", v.business_name AS "vendorName"
       FROM order_items oi LEFT JOIN vendor_profiles v ON v.user_id = oi.vendor_id
       WHERE oi.order_id = $1 ORDER BY oi.id`,
      [orderId]
    ),
    pool.query(
      `SELECT status, created_at AS "createdAt"
       FROM order_status_history WHERE order_id = $1 ORDER BY created_at, id`,
      [orderId]
    )
  ]);

  response.json({
    order: { ...orderResult.rows[0], items: itemsResult.rows, statusHistory: historyResult.rows }
  });
}));

export default router;
