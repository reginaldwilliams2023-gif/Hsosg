import { Router } from 'express';
import { asyncRoute } from '../async-route.js';
import {
  getRequestActorId,
  requireAdmin,
  requireApprovedVendor,
  requireCsrf,
  requireUser
} from '../middleware.js';
import { pool, withTransaction } from '../db.js';

const router = Router();
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const statuses = new Set(['confirmed', 'picked_up', 'in_transit', 'nearby', 'delivered', 'cancelled']);

function isCoordinate(value, minimum, maximum) {
  const number = Number(value);
  return Number.isFinite(number) && number >= minimum && number <= maximum;
}

async function canViewOrder(orderId, actorId) {
  const result = await pool.query(
    `SELECT 1
     FROM orders o
     WHERE o.id = $1
       AND (
         o.user_id = $2
         OR o.supabase_user_id = $2
         OR EXISTS (
           SELECT 1 FROM order_items oi
           WHERE oi.order_id = o.id AND oi.vendor_id = $2
         )
       )`,
    [orderId, actorId]
  );
  return Boolean(result.rowCount);
}

router.get('/:orderId', requireUser, asyncRoute(async (request, response) => {
  const orderId = request.params.orderId;
  if (!uuidPattern.test(orderId)) {
    response.status(400).json({ error: 'Order ID is invalid.' });
    return;
  }
  const actorId = getRequestActorId(request);
  if (!(await canViewOrder(orderId, actorId))) {
    response.status(404).json({ error: 'This delivery tracking record was not found.' });
    return;
  }
  const result = await pool.query(
    `SELECT o.id, o.public_reference AS reference, o.status,
            r.origin_lat AS "originLat", r.origin_lng AS "originLng",
            r.destination_lat AS "destinationLat", r.destination_lng AS "destinationLng",
            r.origin_label AS "originLabel", r.destination_label AS "destinationLabel",
            r.status AS "deliveryStatus", r.eta_at AS "etaAt", r.updated_at AS "routeUpdatedAt",
            COALESCE(jsonb_agg(jsonb_build_object(
              'id', u.id, 'latitude', u.latitude, 'longitude', u.longitude,
              'status', u.status, 'etaAt', u.eta_at, 'createdAt', u.created_at,
              'accuracyMeters', u.accuracy_meters, 'headingDegrees', u.heading_degrees,
              'speedMps', u.speed_mps
            ) ORDER BY u.created_at DESC) FILTER (WHERE u.id IS NOT NULL), '[]'::jsonb) AS updates
     FROM orders o
     LEFT JOIN order_delivery_routes r ON r.order_id = o.id
     LEFT JOIN delivery_location_updates u ON u.order_id = o.id
     WHERE o.id = $1
     GROUP BY o.id, r.origin_lat, r.origin_lng, r.destination_lat, r.destination_lng,
              r.origin_label, r.destination_label, r.status, r.eta_at, r.updated_at`,
    [orderId]
  );
  response.json({ tracking: result.rows[0] });
}));

router.post('/:orderId/location', requireCsrf, requireApprovedVendor, asyncRoute(async (request, response) => {
  const orderId = request.params.orderId;
  const actorId = getRequestActorId(request);
  const body = request.body || {};
  if (!uuidPattern.test(orderId)
    || !isCoordinate(body.latitude, -90, 90)
    || !isCoordinate(body.longitude, -180, 180)
    || !statuses.has(body.status)) {
    response.status(400).json({ error: 'Provide valid latitude, longitude, and delivery status.' });
    return;
  }
  const ownsOrder = await pool.query(
    `SELECT 1 FROM order_items oi
     JOIN orders o ON o.id = oi.order_id
     WHERE oi.order_id = $1 AND oi.vendor_id = $2`,
    [orderId, actorId]
  );
  if (!ownsOrder.rowCount) {
    response.status(404).json({ error: 'This order is not available for delivery updates.' });
    return;
  }
  const eta = body.etaAt ? new Date(body.etaAt) : null;
  if (eta && Number.isNaN(eta.getTime())) {
    response.status(400).json({ error: 'The estimated arrival time is invalid.' });
    return;
  }
  const accuracy = body.accuracyMeters === undefined ? null : Number(body.accuracyMeters);
  const heading = body.headingDegrees === undefined ? null : Number(body.headingDegrees);
  const speed = body.speedMps === undefined ? null : Number(body.speedMps);
  if ((accuracy !== null && (!Number.isFinite(accuracy) || accuracy < 0 || accuracy > 100000))
    || (heading !== null && (!Number.isFinite(heading) || heading < 0 || heading >= 360))
    || (speed !== null && (!Number.isFinite(speed) || speed < 0))) {
    response.status(400).json({ error: 'GPS accuracy, heading, or speed is invalid.' });
    return;
  }
  const update = await withTransaction(async (client) => {
    await client.query(
      `INSERT INTO order_delivery_routes
         (order_id, status, eta_at, updated_at)
       VALUES ($1,$2,$3,NOW())
       ON CONFLICT (order_id) DO UPDATE
       SET status = EXCLUDED.status, eta_at = EXCLUDED.eta_at, updated_at = NOW()`,
      [orderId, body.status, eta ? eta.toISOString() : null]
    );
    const inserted = await client.query(
      `INSERT INTO delivery_location_updates
         (order_id, actor_id, latitude, longitude, status, eta_at,
          accuracy_meters, heading_degrees, speed_mps, source)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'browser')
       RETURNING id, latitude, longitude, status, eta_at AS "etaAt",
                 accuracy_meters AS "accuracyMeters", heading_degrees AS "headingDegrees",
                 speed_mps AS "speedMps", created_at AS "createdAt"`,
      [orderId, actorId, Number(body.latitude), Number(body.longitude),
       body.status, eta ? eta.toISOString() : null, accuracy, heading, speed]
    );
    await client.query(
      `INSERT INTO delivery_status_history (order_id, actor_id, status, details)
       VALUES ($1,$2,$3,$4)`,
      [orderId, actorId, body.status, body.details ? String(body.details).slice(0, 500) : 'Location and status updated']
    );
    return inserted.rows[0];
  });
  response.status(201).json({ update });
}));

router.patch('/:orderId/route', requireCsrf, requireApprovedVendor, asyncRoute(async (request, response) => {
  const orderId = request.params.orderId;
  const actorId = getRequestActorId(request);
  const body = request.body || {};
  const fields = [
    ['originLat', -90, 90], ['originLng', -180, 180],
    ['destinationLat', -90, 90], ['destinationLng', -180, 180]
  ];
  for (const [key, minimum, maximum] of fields) {
    if (body[key] !== undefined && !isCoordinate(body[key], minimum, maximum)) {
      response.status(400).json({ error: `The ${key} coordinate is invalid.` });
      return;
    }
  }
  if (!uuidPattern.test(orderId)) {
    response.status(400).json({ error: 'Order ID is invalid.' });
    return;
  }
  const ownsOrder = await pool.query(
    `SELECT 1 FROM order_items oi
     WHERE oi.order_id = $1 AND oi.vendor_id = $2`,
    [orderId, actorId]
  );
  if (!ownsOrder.rowCount) {
    response.status(404).json({ error: 'This order is not available for route updates.' });
    return;
  }
  const originLabel = typeof body.originLabel === 'string' ? body.originLabel.trim().slice(0, 200) : '';
  const destinationLabel = typeof body.destinationLabel === 'string'
    ? body.destinationLabel.trim().slice(0, 200)
    : '';
  const result = await pool.query(
    `INSERT INTO order_delivery_routes
       (order_id, origin_lat, origin_lng, destination_lat, destination_lng,
        origin_label, destination_label, updated_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,NOW())
     ON CONFLICT (order_id) DO UPDATE SET
       origin_lat = COALESCE(EXCLUDED.origin_lat, order_delivery_routes.origin_lat),
       origin_lng = COALESCE(EXCLUDED.origin_lng, order_delivery_routes.origin_lng),
       destination_lat = COALESCE(EXCLUDED.destination_lat, order_delivery_routes.destination_lat),
       destination_lng = COALESCE(EXCLUDED.destination_lng, order_delivery_routes.destination_lng),
       origin_label = CASE WHEN $6 = '' THEN order_delivery_routes.origin_label ELSE EXCLUDED.origin_label END,
       destination_label = CASE WHEN $7 = '' THEN order_delivery_routes.destination_label ELSE EXCLUDED.destination_label END,
       updated_at = NOW()
     RETURNING order_id AS "orderId", origin_lat AS "originLat", origin_lng AS "originLng",
               destination_lat AS "destinationLat", destination_lng AS "destinationLng",
               origin_label AS "originLabel", destination_label AS "destinationLabel",
               status AS "deliveryStatus", eta_at AS "etaAt", updated_at AS "routeUpdatedAt"`,
    [orderId,
     body.originLat === undefined ? null : Number(body.originLat),
     body.originLng === undefined ? null : Number(body.originLng),
     body.destinationLat === undefined ? null : Number(body.destinationLat),
     body.destinationLng === undefined ? null : Number(body.destinationLng),
     originLabel, destinationLabel]
  );
  response.json({ route: result.rows[0] });
}));

router.get('/admin/:orderId', requireAdmin, asyncRoute(async (request, response) => {
  const orderId = request.params.orderId;
  if (!uuidPattern.test(orderId)) {
    response.status(400).json({ error: 'Order ID is invalid.' });
    return;
  }
  const result = await pool.query(
    `SELECT o.id, o.public_reference AS reference, o.status,
            r.origin_lat AS "originLat", r.origin_lng AS "originLng",
            r.destination_lat AS "destinationLat", r.destination_lng AS "destinationLng",
            r.origin_label AS "originLabel", r.destination_label AS "destinationLabel",
            r.status AS "deliveryStatus", r.eta_at AS "etaAt", r.updated_at AS "routeUpdatedAt",
            COALESCE(jsonb_agg(jsonb_build_object(
              'latitude', u.latitude, 'longitude', u.longitude, 'status', u.status,
              'etaAt', u.eta_at, 'createdAt', u.created_at
            ) ORDER BY u.created_at DESC) FILTER (WHERE u.id IS NOT NULL), '[]'::jsonb) AS updates
     FROM orders o
     LEFT JOIN order_delivery_routes r ON r.order_id = o.id
     LEFT JOIN delivery_location_updates u ON u.order_id = o.id
     WHERE o.id = $1
     GROUP BY o.id, r.origin_lat, r.origin_lng, r.destination_lat, r.destination_lng,
              r.origin_label, r.destination_label, r.status, r.eta_at, r.updated_at`,
    [orderId]
  );
  if (!result.rowCount) {
    response.status(404).json({ error: 'Order tracking was not found.' });
    return;
  }
  response.json({ tracking: result.rows[0] });
}));

export default router;
