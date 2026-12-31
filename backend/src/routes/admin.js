import { Router } from 'express';
import { asyncRoute } from '../async-route.js';
import { pool, withTransaction } from '../db.js';
import {
  getRequestActorId,
  requireAdmin,
  requireCsrf
} from '../middleware.js';
import { parseReelId } from '../reels.js';
import { getReelVideoPath } from '../reel-storage.js';
import { getVendorPhotoPath } from '../vendor-photo-storage.js';
import { allocateVendorPendingEarnings } from './wallet.js';

const router = Router();
const vendorStatuses = new Set(['approved', 'rejected']);

router.get('/orders', requireAdmin, asyncRoute(async (request, response) => {
  const status = typeof request.query.status === 'string'
    ? request.query.status.trim()
    : '';
  const allowedStatuses = new Set(['pending_payment', 'paid', 'cancelled', 'refunded']);
  if (status && !allowedStatuses.has(status)) {
    response.status(400).json({ error: 'Order status is invalid.' });
    return;
  }

  const values = status ? [status] : [];
  const statusClause = status ? 'WHERE o.status = $1' : '';
  const result = await pool.query(
    `SELECT o.id, o.public_reference AS reference, o.status,
            o.payment_provider AS "paymentProvider",
            o.payment_reference AS "paymentReference",
            o.currency, o.subtotal_ngn AS subtotal,
            o.contact_email AS "contactEmail",
            o.created_at AS "createdAt", o.updated_at AS "updatedAt",
            COALESCE(jsonb_agg(jsonb_build_object(
              'productId', oi.product_id,
              'productName', oi.product_name,
              'quantity', oi.quantity,
              'lineTotal', oi.line_total_ngn,
              'vendorId', oi.vendor_id
            ) ORDER BY oi.id) FILTER (WHERE oi.id IS NOT NULL), '[]'::jsonb) AS items
     FROM orders o
     LEFT JOIN order_items oi ON oi.order_id = o.id
     ${statusClause}
     GROUP BY o.id
     ORDER BY o.created_at DESC
     LIMIT 100`,
    values
  );
  response.json({ orders: result.rows });
}));

router.patch('/orders/:orderId/status', requireCsrf, requireAdmin, asyncRoute(async (request, response) => {
  const orderId = request.params.orderId;
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(orderId)) {
    response.status(400).json({ error: 'Order ID is invalid.' });
    return;
  }

  const status = request.body?.status;
  const paymentProvider = typeof request.body?.paymentProvider === 'string'
    ? request.body.paymentProvider.trim().slice(0, 80)
    : null;
  const paymentReference = typeof request.body?.paymentReference === 'string'
    ? request.body.paymentReference.trim().slice(0, 200)
    : null;
  const allowedStatuses = new Set(['pending_payment', 'paid', 'cancelled', 'refunded']);
  if (!allowedStatuses.has(status)) {
    response.status(400).json({ error: 'Choose a valid order status.' });
    return;
  }
  const result = await withTransaction(async (client) => {
    const current = await client.query(
      'SELECT id, status, payment_provider, payment_reference FROM orders WHERE id = $1 FOR UPDATE',
      [orderId]
    );
    if (!current.rowCount) return null;
    const existing = current.rows[0];
    const resolvedProvider = paymentProvider || existing.payment_provider;
    const resolvedReference = paymentReference || existing.payment_reference;
    if (status === 'paid' && (!resolvedProvider || !resolvedReference)) {
      const error = new Error('A trusted payment reference is required before marking an order paid.');
      error.status = 400;
      throw error;
    }
    return client.query(
      `UPDATE orders
       SET status = $2,
           payment_provider = $3,
           payment_reference = $4,
           updated_at = NOW()
       WHERE id = $1
       RETURNING id, public_reference AS reference, status,
                 payment_provider AS "paymentProvider",
                 payment_reference AS "paymentReference",
                 updated_at AS "updatedAt"`,
      [orderId, status, resolvedProvider, resolvedReference]
    ).then((updated) => updated.rows[0]);
  });
  if (!result) {
    response.status(404).json({ error: 'Order was not found.' });
    return;
  }
  if (status === 'paid') {
    await allocateVendorPendingEarnings(orderId);
  }
  response.json({ order: result });
}));

router.get('/vendors', requireAdmin, asyncRoute(async (request, response) => {
  const status = typeof request.query.status === 'string' ? request.query.status : 'pending_review';
  if (!['pending_review', 'approved', 'rejected'].includes(status)) {
    response.status(400).json({ error: 'Vendor status is invalid.' });
    return;
  }
  const result = await pool.query(
    `SELECT u.id, u.email, u.display_name AS "displayName",
            v.business_name AS "businessName", v.status,
            v.created_at AS "appliedAt"
     FROM vendor_profiles v JOIN users u ON u.id = v.user_id
     WHERE v.status = $1 ORDER BY v.created_at ASC`,
    [status]
  );
  response.json({ vendors: result.rows });
}));

router.patch('/vendors/:vendorId', requireCsrf, requireAdmin, asyncRoute(async (request, response) => {
  const actorId = getRequestActorId(request);
  const vendorId = request.params.vendorId;
  const body = request.body && typeof request.body === 'object' && !Array.isArray(request.body)
    ? request.body
    : {};
  const status = body.status;
  const note = typeof body.note === 'string' ? body.note.trim() : '';
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(vendorId)
    || !vendorStatuses.has(status)
    || note.length > 500) {
    response.status(400).json({ error: 'Choose a valid vendor and review status; notes may be at most 500 characters.' });
    return;
  }

  const vendor = await withTransaction(async (client) => {
    const current = await client.query(
      `SELECT user_id, status FROM vendor_profiles WHERE user_id = $1 FOR UPDATE`,
      [vendorId]
    );
    if (!current.rowCount) return null;
    const previousStatus = current.rows[0].status;
    await client.query(
      `UPDATE vendor_profiles SET status = $2, updated_at = NOW() WHERE user_id = $1`,
      [vendorId, status]
    );
    await client.query(
      `INSERT INTO vendor_review_events
         (vendor_user_id, reviewed_by, previous_status, new_status, note)
       VALUES ($1, $2, $3, $4, $5)`,
      [vendorId, actorId, previousStatus, status, note]
    );
    const account = await client.query(
      `SELECT u.id, u.email, u.display_name AS "displayName",
              v.business_name AS "businessName", v.status
       FROM vendor_profiles v JOIN users u ON u.id = v.user_id
       WHERE v.user_id = $1`,
      [vendorId]
    );
    return account.rows[0] || null;
  });
  if (!vendor) {
    response.status(404).json({ error: 'Vendor application was not found.' });
    return;
  }
  response.json({ vendor });
}));

router.get('/reels', requireAdmin, asyncRoute(async (request, response) => {
  const status = typeof request.query.status === 'string' ? request.query.status : 'pending_review';
  if (!['pending_review', 'approved', 'rejected', 'removed'].includes(status)) {
    response.status(400).json({ error: 'Reel status is invalid.' });
    return;
  }
  const result = await pool.query(
    `SELECT r.id, r.caption, r.status, r.created_at AS "createdAt",
            v.business_name AS "vendorName",
            '/api/admin/reels/' || r.id::text || '/media' AS "mediaUrl",
            CASE WHEN right(r.media_key, 5) = '.webm' THEN 'video/webm' ELSE 'video/mp4' END AS "mediaType",
            COALESCE((
              SELECT jsonb_agg(jsonb_build_object('id', p.id, 'name', p.name) ORDER BY rp.position)
              FROM reel_products rp JOIN products p ON p.id = rp.product_id
              WHERE rp.reel_id = r.id
            ), '[]'::jsonb) AS products
     FROM reels r JOIN vendor_profiles v ON v.user_id = r.vendor_id
     WHERE r.status = $1 ORDER BY r.created_at ASC LIMIT 100`,
    [status]
  );
  response.json({ reels: result.rows });
}));

router.get('/reels/:reelId/media', requireAdmin, asyncRoute(async (request, response, next) => {
  const reelId = parseReelId(request.params.reelId);
  if (!reelId) {
    response.status(400).json({ error: 'Reel ID is invalid.' });
    return;
  }
  const result = await pool.query('SELECT media_key FROM reels WHERE id = $1 AND media_key IS NOT NULL', [reelId]);
  if (!result.rowCount) {
    response.status(404).json({ error: 'Reel media was not found.' });
    return;
  }
  response.set('Cache-Control', 'private, no-store');
  response.sendFile(getReelVideoPath(result.rows[0].media_key), (error) => {
    if (error && !response.headersSent) next(error);
  });
}));

router.patch('/reels/:reelId', requireCsrf, requireAdmin, asyncRoute(async (request, response) => {
  const actorId = getRequestActorId(request);
  const reelId = parseReelId(request.params.reelId);
  const { status, note = '' } = request.body;
  if (!reelId
    || !['approved', 'rejected'].includes(status)
    || typeof note !== 'string'
    || note.trim().length > 500) {
    response.status(400).json({ error: 'Choose a valid Reel review status and optional note up to 500 characters.' });
    return;
  }
  const reel = await withTransaction(async (client) => {
    const current = await client.query(
      `SELECT r.status FROM reels r
       JOIN vendor_profiles v ON v.user_id = r.vendor_id
       WHERE r.id = $1 AND r.status = 'pending_review' AND v.status = 'approved'
       FOR UPDATE OF r`,
      [reelId]
    );
    if (!current.rowCount) return null;
    const updated = await client.query(
      `UPDATE reels SET status = $2, reviewed_by = $3, reviewed_at = NOW(), updated_at = NOW()
       WHERE id = $1 RETURNING id, status`,
      [reelId, status, actorId]
    );
    await client.query(
      `INSERT INTO reel_moderation_events
         (reel_id, moderator_id, previous_status, new_status, note)
       VALUES ($1, $2, $3, $4, $5)`,
      [reelId, actorId, current.rows[0].status, status, note.trim()]
    );
    return updated.rows[0];
  });
  if (!reel) {
    response.status(404).json({ error: 'A Reel awaiting review was not found.' });
    return;
  }
  response.json({ reel });
}));

router.get('/vendor-photos', requireAdmin, asyncRoute(async (request, response) => {
  const status = typeof request.query.status === 'string' ? request.query.status : 'pending_review';
  if (!['pending_review', 'approved', 'rejected'].includes(status)) {
    response.status(400).json({ error: 'Photo status is invalid.' });
    return;
  }
  const result = await pool.query(
    `SELECT pp.id, pp.caption, pp.status, pp.created_at AS "createdAt",
            v.business_name AS "vendorName",
            p.name AS "productName",
            '/api/admin/vendor-photos/' || pp.id::text || '/media' AS "mediaUrl"
     FROM vendor_photo_posts pp
     JOIN vendor_profiles v ON v.user_id = pp.vendor_id
     LEFT JOIN products p ON p.id = pp.product_id
     WHERE pp.status = $1
     ORDER BY pp.created_at ASC LIMIT 100`,
    [status]
  );
  response.json({ photos: result.rows });
}));

router.get('/vendor-photos/:photoId/media', requireAdmin, asyncRoute(async (request, response, next) => {
  const photoId = request.params.photoId;
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(photoId)) {
    response.status(400).json({ error: 'Photo ID is invalid.' });
    return;
  }
  const result = await pool.query(
    `SELECT media_key FROM vendor_photo_posts
     WHERE id = $1 AND status = 'pending_review' AND media_key IS NOT NULL`,
    [photoId]
  );
  if (!result.rowCount) {
    response.status(404).json({ error: 'Photo awaiting review was not found.' });
    return;
  }
  response.set('Cache-Control', 'private, no-store');
  response.sendFile(getVendorPhotoPath(result.rows[0].media_key), (error) => {
    if (error && !response.headersSent) next(error);
  });
}));

router.patch('/vendor-photos/:photoId', requireCsrf, requireAdmin, asyncRoute(async (request, response) => {
  const actorId = getRequestActorId(request);
  const photoId = request.params.photoId;
  const { status, note = '' } = request.body;
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(photoId)
    || !['approved', 'rejected'].includes(status)
    || typeof note !== 'string'
    || note.trim().length > 500) {
    response.status(400).json({ error: 'Choose a valid photo review status and optional note up to 500 characters.' });
    return;
  }
  const photo = await withTransaction(async (client) => {
    const current = await client.query(
      `SELECT status FROM vendor_photo_posts
       WHERE id = $1 AND status = 'pending_review' FOR UPDATE`,
      [photoId]
    );
    if (!current.rowCount) return null;
    const updated = await client.query(
      `UPDATE vendor_photo_posts
       SET status = $2, reviewed_by = $3, reviewed_at = NOW(), updated_at = NOW()
       WHERE id = $1 RETURNING id, status`,
      [photoId, status, actorId]
    );
    await client.query(
      `INSERT INTO vendor_photo_moderation_events
         (photo_id, moderator_id, previous_status, new_status, note)
       VALUES ($1, $2, $3, $4, $5)`,
      [photoId, actorId, current.rows[0].status, status, note.trim()]
    );
    return updated.rows[0];
  });
  if (!photo) {
    response.status(404).json({ error: 'A photo awaiting review was not found.' });
    return;
  }
  response.json({ photo });
}));

router.get('/reel-reports', requireAdmin, asyncRoute(async (request, response) => {
  const status = typeof request.query.status === 'string' ? request.query.status : 'pending';
  if (!['pending', 'dismissed', 'actioned'].includes(status)) {
    response.status(400).json({ error: 'Report status is invalid.' });
    return;
  }
  const result = await pool.query(
    `SELECT report.id, report.reason, report.details, report.status,
            report.created_at AS "createdAt", reel.id AS "reelId",
            reel.caption, vendor.business_name AS "vendorName"
     FROM reel_reports report
     JOIN reels reel ON reel.id = report.reel_id
     JOIN vendor_profiles vendor ON vendor.user_id = reel.vendor_id
     WHERE report.status = $1 ORDER BY report.created_at ASC LIMIT 100`,
    [status]
  );
  response.json({ reports: result.rows });
}));

router.patch('/reel-reports/:reportId', requireCsrf, requireAdmin, asyncRoute(async (request, response) => {
  const actorId = getRequestActorId(request);
  const reportId = Number(request.params.reportId);
  const { action, note = '' } = request.body;
  if (!Number.isSafeInteger(reportId)
    || reportId < 1
    || !['dismiss', 'remove'].includes(action)
    || typeof note !== 'string'
    || note.trim().length > 500) {
    response.status(400).json({ error: 'Choose a valid report action and optional note up to 500 characters.' });
    return;
  }
  const report = await withTransaction(async (client) => {
    const current = await client.query(
      `SELECT report.id, report.reel_id, reel.status AS reel_status
       FROM reel_reports report JOIN reels reel ON reel.id = report.reel_id
       WHERE report.id = $1 AND report.status = 'pending'
       FOR UPDATE OF report, reel`,
      [reportId]
    );
    if (!current.rowCount) return null;
    const { reel_id: reelId, reel_status: previousStatus } = current.rows[0];
    const reportStatus = action === 'remove' ? 'actioned' : 'dismissed';
    await client.query(
      `UPDATE reel_reports SET status = $2, reviewed_by = $3, reviewed_at = NOW()
       WHERE id = $1`,
      [reportId, reportStatus, actorId]
    );
    if (action === 'remove' && previousStatus !== 'removed') {
      await client.query(
        `UPDATE reels SET status = 'removed', updated_at = NOW() WHERE id = $1`,
        [reelId]
      );
      await client.query(
        `INSERT INTO reel_moderation_events
           (reel_id, moderator_id, previous_status, new_status, note)
         VALUES ($1, $2, $3, 'removed', $4)`,
        [reelId, actorId, previousStatus, note.trim() || 'Removed after a user report.']
      );
    }
    return { id: reportId, status: reportStatus };
  });
  if (!report) {
    response.status(404).json({ error: 'A pending report was not found.' });
    return;
  }
  response.json({ report });
}));

export default router;
