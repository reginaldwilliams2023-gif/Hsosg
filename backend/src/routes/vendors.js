import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import { asyncRoute } from '../async-route.js';
import { pool } from '../db.js';
import { getRequestActorId, optionalUser, requireCsrf, requireUser } from '../middleware.js';
import { getVendorPhotoPath } from '../vendor-photo-storage.js';
import { createReadStream } from 'node:fs';

const router = Router();
const vendorIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const photoCommentLimiter = rateLimit({
  windowMs: 10 * 60 * 1000,
  limit: 10,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { error: 'Too many photo comments. Please try again later.' }
});

router.get('/', asyncRoute(async (request, response) => {
  const search = typeof request.query.search === 'string'
    ? request.query.search.trim().slice(0, 100)
    : '';
  const rawLimit = Number(request.query.limit || 20);
  const rawOffset = Number(request.query.offset || 0);
  if (!Number.isInteger(rawLimit) || rawLimit < 1 || rawLimit > 40
    || !Number.isInteger(rawOffset) || rawOffset < 0 || rawOffset > 10000) {
    response.status(400).json({ error: 'Vendor search pagination is invalid.' });
    return;
  }

  const values = [];
  let searchClause = '';
  if (search) {
    values.push(`%${search.replace(/[\\%_]/g, '\\$&')}%`);
    searchClause = `AND (
      v.business_name ILIKE $1 ESCAPE '\\'
      OR u.display_name ILIKE $1 ESCAPE '\\'
      OR EXISTS (
        SELECT 1 FROM products p
        WHERE p.vendor_id = v.user_id AND p.active = TRUE
          AND (p.stock_quantity IS NULL OR p.stock_quantity > 0)
          AND (p.name ILIKE $1 ESCAPE '\\' OR p.category ILIKE $1 ESCAPE '\\'
            OR p.description ILIKE $1 ESCAPE '\\')
      )
    )`;
  }
  values.push(rawLimit, rawOffset);
  const limitParameter = values.length - 1;
  const offsetParameter = values.length;

  const result = await pool.query(
    `SELECT v.user_id AS id, v.business_name AS "storeName",
            u.display_name AS "vendorName",
            (SELECT COUNT(*)::INTEGER FROM products p
             WHERE p.vendor_id = v.user_id AND p.active = TRUE
               AND (p.stock_quantity IS NULL OR p.stock_quantity > 0)) AS "productCount"
     FROM vendor_profiles v
     JOIN users u ON u.id = v.user_id
     WHERE v.status = 'approved' ${searchClause}
     ORDER BY v.business_name, v.user_id
     LIMIT $${limitParameter} OFFSET $${offsetParameter}`,
    values
  );

  response.json({ vendors: result.rows, hasMore: result.rows.length === rawLimit });
}));

router.get('/:vendorId', optionalUser, asyncRoute(async (request, response) => {
  const vendorId = request.params.vendorId;
  if (!vendorIdPattern.test(vendorId)) {
    response.status(400).json({ error: 'Vendor ID is invalid.' });
    return;
  }

  const vendorResult = await pool.query(
    `SELECT v.user_id AS id, v.business_name AS "storeName",
            u.display_name AS "vendorName", v.description, v.location,
            (SELECT COUNT(*)::INTEGER FROM products p
             WHERE p.vendor_id = v.user_id AND p.active = TRUE) AS "productCount",
            (SELECT COUNT(*)::INTEGER FROM reels r
             WHERE r.vendor_id = v.user_id AND r.status = 'approved') AS "reelCount",
            (SELECT COUNT(*)::INTEGER FROM vendor_photo_posts pp
             WHERE pp.vendor_id = v.user_id AND pp.status = 'approved') AS "photoCount",
            (SELECT COUNT(*)::INTEGER FROM vendor_follows f
             WHERE f.vendor_id = v.user_id) AS "followerCount",
            EXISTS (
              SELECT 1 FROM vendor_follows f
              WHERE f.vendor_id = v.user_id
                AND (f.store_key = $2 OR ($3::uuid IS NOT NULL AND f.user_id = $3))
            ) AS following
     FROM vendor_profiles v JOIN users u ON u.id = v.user_id
     WHERE v.user_id = $1 AND v.status = 'approved'`,
    [vendorId, request.session.storeKey, getRequestActorId(request)]
  );
  if (!vendorResult.rowCount) {
    response.status(404).json({ error: 'Vendor store was not found.' });
    return;
  }

  const productsResult = await pool.query(
    `SELECT p.id, p.slug, p.name, p.category, p.description,
            p.price_ngn AS "price", p.compare_at_ngn AS "originalPrice",
            p.rating, p.badge, p.accent, p.vendor_id AS "vendorId",
            p.stock_quantity AS "stockQuantity",
            v.business_name AS "vendorName"
     FROM products p JOIN vendor_profiles v ON v.user_id = p.vendor_id
     WHERE p.vendor_id = $1 AND p.active = TRUE AND v.status = 'approved'
       AND (p.stock_quantity IS NULL OR p.stock_quantity > 0)
     ORDER BY p.created_at DESC, p.id DESC`,
    [vendorId]
  );

  response.json({ vendor: { ...vendorResult.rows[0], products: productsResult.rows } });
}));

router.get('/:vendorId/photos', optionalUser, asyncRoute(async (request, response) => {
  const vendorId = request.params.vendorId;
  if (!vendorIdPattern.test(vendorId)) {
    response.status(400).json({ error: 'Vendor ID is invalid.' });
    return;
  }
  const actorId = getRequestActorId(request);
  const result = await pool.query(
    `SELECT pp.id, pp.caption, pp.product_id AS "productId",
            pp.created_at AS "createdAt",
            p.name AS "productName", p.slug AS "productSlug",
            '/api/vendors/' || pp.vendor_id || '/photos/' || pp.id || '/media' AS "mediaUrl",
            (SELECT COUNT(*)::INTEGER FROM vendor_photo_likes l WHERE l.post_id = pp.id) AS "likeCount",
            (SELECT COUNT(*)::INTEGER FROM vendor_photo_comments c
             WHERE c.post_id = pp.id AND c.deleted_at IS NULL) AS "commentCount",
            EXISTS (SELECT 1 FROM vendor_photo_likes l WHERE l.post_id = pp.id
              AND (l.store_key = $2 OR ($3::uuid IS NOT NULL AND l.user_id = $3))) AS liked
     FROM vendor_photo_posts pp
     LEFT JOIN products p ON p.id = pp.product_id
     JOIN vendor_profiles v ON v.user_id = pp.vendor_id AND v.status = 'approved'
     WHERE pp.vendor_id = $1 AND pp.status = 'approved'
     ORDER BY pp.created_at DESC, pp.id DESC
     LIMIT 60`,
    [vendorId, request.session.storeKey, actorId]
  );
  response.json({ photos: result.rows });
}));

router.get('/:vendorId/reels', optionalUser, asyncRoute(async (request, response) => {
  const vendorId = request.params.vendorId;
  if (!vendorIdPattern.test(vendorId)) {
    response.status(400).json({ error: 'Vendor ID is invalid.' });
    return;
  }
  const result = await pool.query(
    `SELECT r.id, r.caption, r.created_at AS "createdAt",
            v.user_id AS "vendorId", v.business_name AS "vendorName",
            '/api/reels/' || r.id::text || '/media' AS "mediaUrl",
            CASE WHEN right(r.media_key, 5) = '.webm' THEN 'video/webm' ELSE 'video/mp4' END AS "mediaType",
            (SELECT COUNT(*)::INTEGER FROM reel_likes l WHERE l.reel_id = r.id) AS "likeCount",
            EXISTS (SELECT 1 FROM reel_likes l WHERE l.reel_id = r.id
              AND (l.store_key = $2 OR ($3::uuid IS NOT NULL AND l.user_id = $3))) AS liked,
            EXISTS (SELECT 1 FROM vendor_follows f WHERE f.vendor_id = v.user_id
              AND (f.store_key = $2 OR ($3::uuid IS NOT NULL AND f.user_id = $3))) AS following
     FROM reels r JOIN vendor_profiles v ON v.user_id = r.vendor_id
     WHERE r.vendor_id = $1 AND r.status = 'approved' AND v.status = 'approved'
     ORDER BY r.created_at DESC, r.id DESC
     LIMIT 60`,
    [vendorId, request.session.storeKey, getRequestActorId(request)]
  );
  response.json({ reels: result.rows });
}));

router.get('/:vendorId/photos/:photoId/media', asyncRoute(async (request, response, next) => {
  if (!vendorIdPattern.test(request.params.vendorId)
    || !vendorIdPattern.test(request.params.photoId)) {
    response.status(400).json({ error: 'Photo ID is invalid.' });
    return;
  }
  const result = await pool.query(
    `SELECT pp.media_key
     FROM vendor_photo_posts pp
     JOIN vendor_profiles v ON v.user_id = pp.vendor_id AND v.status = 'approved'
     WHERE pp.id = $1 AND pp.vendor_id = $2 AND pp.status = 'approved'`,
    [request.params.photoId, request.params.vendorId]
  );
  if (!result.rowCount) {
    response.status(404).json({ error: 'Photo was not found.' });
    return;
  }
  const stream = createReadStream(getVendorPhotoPath(result.rows[0].media_key));
  stream.once('error', next);
  stream.pipe(response.type(result.rows[0].media_key.split('.').pop()));
}));

router.post('/:vendorId/photos/:photoId/like', optionalUser, requireCsrf, asyncRoute(async (request, response) => {
  const { vendorId, photoId } = request.params;
  const actorId = getRequestActorId(request);
  if (!vendorIdPattern.test(vendorId) || !vendorIdPattern.test(photoId)) {
    response.status(400).json({ error: 'Photo ID is invalid.' });
    return;
  }
  const result = await pool.query(
    `INSERT INTO vendor_photo_likes (post_id, store_key, user_id)
     SELECT pp.id, $3, $4 FROM vendor_photo_posts pp
     JOIN vendor_profiles v ON v.user_id = pp.vendor_id AND v.status = 'approved'
     WHERE pp.id = $1 AND pp.vendor_id = $2 AND pp.status = 'approved'
     ON CONFLICT DO NOTHING
     RETURNING post_id`,
    [photoId, vendorId, request.session.storeKey, actorId]
  );
  if (!result.rowCount) {
    const exists = await pool.query(
      `SELECT 1 FROM vendor_photo_posts pp
       JOIN vendor_profiles v ON v.user_id = pp.vendor_id AND v.status = 'approved'
       WHERE pp.id = $1 AND pp.vendor_id = $2 AND pp.status = 'approved'`,
      [photoId, vendorId]
    );
    if (!exists.rowCount) {
      response.status(404).json({ error: 'Photo was not found.' });
      return;
    }
  } else if (actorId && actorId !== vendorId) {
    await pool.query(
      `INSERT INTO vendor_notifications (recipient_id, actor_id, event_type, entity_id)
       VALUES ($1, $2, 'photo_like', $3)`,
      [vendorId, actorId, photoId]
    );
  }
  response.json({ liked: true });
}));

router.delete('/:vendorId/photos/:photoId/like', optionalUser, requireCsrf, asyncRoute(async (request, response) => {
  const { vendorId, photoId } = request.params;
  if (!vendorIdPattern.test(vendorId) || !vendorIdPattern.test(photoId)) {
    response.status(400).json({ error: 'Photo ID is invalid.' });
    return;
  }
  await pool.query(
    `DELETE FROM vendor_photo_likes
     WHERE post_id = $1 AND (store_key = $2 OR ($3::uuid IS NOT NULL AND user_id = $3))`,
    [photoId, request.session.storeKey, getRequestActorId(request)]
  );
  response.status(204).end();
}));

router.post('/:vendorId/photos/:photoId/comments', photoCommentLimiter, requireCsrf, requireUser, asyncRoute(async (request, response) => {
  const { vendorId, photoId } = request.params;
  const actorId = getRequestActorId(request);
  const body = typeof request.body.body === 'string' ? request.body.body.trim() : '';
  if (!vendorIdPattern.test(vendorId) || !vendorIdPattern.test(photoId)
    || body.length < 1 || body.length > 1000) {
    response.status(400).json({ error: 'Enter a comment of 1–1000 characters.' });
    return;
  }
  const result = await pool.query(
    `INSERT INTO vendor_photo_comments (post_id, user_id, body)
     SELECT pp.id, $3, $4 FROM vendor_photo_posts pp
     JOIN vendor_profiles v ON v.user_id = pp.vendor_id AND v.status = 'approved'
     WHERE pp.id = $1 AND pp.vendor_id = $2 AND pp.status = 'approved'
     RETURNING id, body, created_at AS "createdAt"`,
    [photoId, vendorId, actorId, body]
  );
  if (!result.rowCount) {
    response.status(404).json({ error: 'Photo was not found.' });
    return;
  }
  await pool.query(
    `INSERT INTO vendor_notifications (recipient_id, actor_id, event_type, entity_id)
     SELECT $1, $2, 'photo_comment', $3 WHERE $1 <> $2`,
    [vendorId, actorId, photoId]
  );
  response.status(201).json({ comment: result.rows[0] });
}));

router.get('/:vendorId/photos/:photoId/comments', asyncRoute(async (request, response) => {
  const { vendorId, photoId } = request.params;
  if (!vendorIdPattern.test(vendorId) || !vendorIdPattern.test(photoId)) {
    response.status(400).json({ error: 'Photo ID is invalid.' });
    return;
  }
  const result = await pool.query(
    `SELECT c.id, c.body, c.created_at AS "createdAt", u.display_name AS "authorName"
     FROM vendor_photo_comments c
     JOIN users u ON u.id = c.user_id
     JOIN vendor_photo_posts pp ON pp.id = c.post_id
     JOIN vendor_profiles v ON v.user_id = pp.vendor_id AND v.status = 'approved'
     WHERE pp.id = $1 AND pp.vendor_id = $2 AND pp.status = 'approved'
       AND c.deleted_at IS NULL
     ORDER BY c.created_at, c.id
     LIMIT 100`,
    [photoId, vendorId]
  );
  response.json({ comments: result.rows });
}));

export default router;