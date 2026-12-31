import { randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import express, { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import { asyncRoute } from '../async-route.js';
import { pool } from '../db.js';
import {
  getRequestActorId,
  parseProductId,
  requireApprovedVendor,
  requireCsrf
} from '../middleware.js';
import { parseVendorProduct } from '../vendor-product.js';
import { getVendorPhotoPath, removeVendorPhoto, saveVendorPhoto } from '../vendor-photo-storage.js';

const router = Router();
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const photoUploadLimiter = rateLimit({
  windowMs: 10 * 60 * 1000,
  limit: 12,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { error: 'Too many photo uploads. Please try again later.' }
});

router.get('/profile', requireApprovedVendor, asyncRoute(async (request, response) => {
  const actorId = getRequestActorId(request);
  const result = await pool.query(
    `SELECT v.business_name AS "storeName", u.display_name AS "vendorName",
            v.description, v.location,
            (SELECT COUNT(*)::INTEGER FROM vendor_follows f WHERE f.vendor_id = v.user_id) AS "followerCount",
            (SELECT COUNT(*)::INTEGER FROM reels r WHERE r.vendor_id = v.user_id AND r.status = 'approved')
              AS "reelCount",
            (SELECT COUNT(*)::INTEGER FROM vendor_photo_posts p
             WHERE p.vendor_id = v.user_id AND p.status = 'approved') AS "photoCount"
     FROM vendor_profiles v JOIN users u ON u.id = v.user_id
     WHERE v.user_id = $1 AND v.status = 'approved'`,
    [actorId]
  );
  response.json({ profile: result.rows[0] });
}));

router.patch('/profile', requireCsrf, requireApprovedVendor, asyncRoute(async (request, response) => {
  const actorId = getRequestActorId(request);
  const description = typeof request.body.description === 'string'
    ? request.body.description.trim()
    : null;
  const location = typeof request.body.location === 'string'
    ? request.body.location.trim()
    : null;
  if (description === null || location === null
    || description.length > 1000 || location.length > 120) {
    response.status(400).json({ error: 'Enter a profile description up to 1000 characters and location up to 120 characters.' });
    return;
  }
  const result = await pool.query(
    `UPDATE vendor_profiles SET description = $2, location = $3, updated_at = NOW()
     WHERE user_id = $1 AND status = 'approved'
     RETURNING description, location`,
    [actorId, description, location]
  );
  if (!result.rowCount) {
    response.status(404).json({ error: 'Approved vendor profile was not found.' });
    return;
  }
  response.json({ profile: result.rows[0] });
}));

router.get('/products', requireApprovedVendor, asyncRoute(async (request, response) => {
  const actorId = getRequestActorId(request);
  const result = await pool.query(
    `SELECT id, slug, name, category, description, price_ngn AS "price",
            compare_at_ngn AS "originalPrice", rating, badge, accent,
            stock_quantity AS "stockQuantity", active
     FROM products WHERE vendor_id = $1 ORDER BY created_at DESC`,
    [actorId]
  );
  response.json({ products: result.rows });
}));

router.post('/products', requireCsrf, requireApprovedVendor, asyncRoute(async (request, response) => {
  const actorId = getRequestActorId(request);
  const product = parseVendorProduct(request.body);
  if (!product) {
    response.status(400).json({
      error: 'Enter a valid product name, category, description, price, comparison price, rating, stock, and accent color.'
    });
    return;
  }
  const nameSlug = product.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'vendor-product';
  const slug = `${nameSlug}-${randomUUID().slice(0, 8)}`;
  const result = await pool.query(
    `INSERT INTO products
       (slug, name, category, description, price_ngn, compare_at_ngn, rating, badge,
        accent, vendor_id, stock_quantity)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
     RETURNING id, slug, name, category, description, price_ngn AS "price",
               compare_at_ngn AS "originalPrice", rating, badge, accent,
               stock_quantity AS "stockQuantity", active`,
    [
      slug,
      product.name,
      product.category,
      product.description,
      product.price,
      product.originalPrice,
      product.rating,
      product.badge,
      product.accent,
      actorId,
      product.stockQuantity
    ]
  );
  response.status(201).json({ product: result.rows[0] });
}));

router.patch('/products/:productId', requireCsrf, requireApprovedVendor, asyncRoute(async (request, response) => {
  const actorId = getRequestActorId(request);
  const productId = parseProductId(request.params.productId);
  const product = parseVendorProduct(request.body);
  if (!productId || !product) {
    response.status(400).json({ error: 'Enter a valid product ID and complete product details.' });
    return;
  }
  const result = await pool.query(
    `UPDATE products SET
       name = $3, category = $4, description = $5, price_ngn = $6,
       compare_at_ngn = $7, rating = $8, accent = $9, stock_quantity = $10,
       updated_at = NOW()
     WHERE id = $1 AND vendor_id = $2
     RETURNING id, slug, name, category, description, price_ngn AS "price",
               compare_at_ngn AS "originalPrice", rating, badge, accent,
               stock_quantity AS "stockQuantity", active`,
    [
      productId,
      actorId,
      product.name,
      product.category,
      product.description,
      product.price,
      product.originalPrice,
      product.rating,
      product.accent,
      product.stockQuantity
    ]
  );
  if (!result.rowCount) {
    response.status(404).json({ error: 'Product was not found in your vendor catalog.' });
    return;
  }
  response.json({ product: result.rows[0] });
}));

router.delete('/products/:productId', requireCsrf, requireApprovedVendor, asyncRoute(async (request, response) => {
  const actorId = getRequestActorId(request);
  const productId = parseProductId(request.params.productId);
  if (!productId) {
    response.status(400).json({ error: 'Product ID is invalid.' });
    return;
  }
  const result = await pool.query(
    `UPDATE products SET active = FALSE, updated_at = NOW()
     WHERE id = $1 AND vendor_id = $2 AND active = TRUE`,
    [productId, actorId]
  );
  if (!result.rowCount) {
    response.status(404).json({ error: 'Product was not found in your active vendor catalog.' });
    return;
  }
  response.status(204).end();
}));

router.get('/photos', requireApprovedVendor, asyncRoute(async (request, response) => {
  const actorId = getRequestActorId(request);
  const result = await pool.query(
    `SELECT pp.id, pp.caption, pp.product_id AS "productId",
            pp.status, pp.created_at AS "createdAt",
            p.name AS "productName", p.slug AS "productSlug",
            CASE WHEN pp.media_key IS NULL THEN NULL
              ELSE '/api/vendor/photos/' || pp.id || '/media' END AS "mediaUrl"
     FROM vendor_photo_posts pp
     LEFT JOIN products p ON p.id = pp.product_id
     WHERE pp.vendor_id = $1 AND pp.status <> 'removed'
     ORDER BY pp.created_at DESC`,
    [actorId]
  );
  response.json({ photos: result.rows });
}));

router.post('/photos', photoUploadLimiter, requireCsrf, requireApprovedVendor, asyncRoute(async (request, response) => {
  const actorId = getRequestActorId(request);
  const caption = typeof request.body.caption === 'string' ? request.body.caption.trim() : '';
  const productId = request.body.productId === undefined || request.body.productId === null
    || request.body.productId === ''
    ? null
    : parseProductId(request.body.productId);
  if (caption.length > 2000
    || (request.body.productId !== undefined && request.body.productId !== null
      && request.body.productId !== '' && !productId)) {
    response.status(400).json({ error: 'Enter a caption up to 2000 characters and a valid optional product.' });
    return;
  }
  if (productId) {
    const product = await pool.query(
      'SELECT 1 FROM products WHERE id = $1 AND vendor_id = $2 AND active = TRUE',
      [productId, actorId]
    );
    if (!product.rowCount) {
      response.status(400).json({ error: 'Choose an active product from your catalog.' });
      return;
    }
  }
  const result = await pool.query(
    `INSERT INTO vendor_photo_posts (vendor_id, product_id, caption)
     VALUES ($1, $2, $3)
     RETURNING id, caption, product_id AS "productId", status`,
    [actorId, productId, caption]
  );
  response.status(201).json({ photo: result.rows[0] });
}));

router.put(
  '/photos/:photoId/media',
  photoUploadLimiter,
  requireCsrf,
  requireApprovedVendor,
  express.raw({ type: () => true, limit: '10mb' }),
  asyncRoute(async (request, response) => {
    const photoId = request.params.photoId;
    const actorId = getRequestActorId(request);
    if (!uuidPattern.test(photoId) || !Buffer.isBuffer(request.body)) {
      response.status(400).json({ error: 'Photo upload request is invalid.' });
      return;
    }
    const photo = await pool.query(
      `SELECT id FROM vendor_photo_posts
       WHERE id = $1 AND vendor_id = $2 AND status = 'awaiting_upload'`,
      [photoId, actorId]
    );
    if (!photo.rowCount) {
      response.status(404).json({ error: 'Pending photo upload was not found.' });
      return;
    }
    const mediaKey = await saveVendorPhoto(request.get('content-type'), request.body);
    let result;
    try {
      result = await pool.query(
        `UPDATE vendor_photo_posts
         SET media_key = $3, status = 'pending_review', updated_at = NOW()
         WHERE id = $1 AND vendor_id = $2 AND status = 'awaiting_upload'
         RETURNING id, status`,
        [photoId, actorId, mediaKey]
      );
    } catch (error) {
      await removeVendorPhoto(mediaKey);
      throw error;
    }
    if (!result.rowCount) {
      await removeVendorPhoto(mediaKey);
      response.status(409).json({ error: 'Photo upload changed before the media was saved.' });
      return;
    }
    response.status(201).json({ photo: result.rows[0] });
  })
);

router.get('/photos/:photoId/media', requireApprovedVendor, asyncRoute(async (request, response, next) => {
  const photoId = request.params.photoId;
  if (!uuidPattern.test(photoId)) {
    response.status(400).json({ error: 'Photo ID is invalid.' });
    return;
  }
  const result = await pool.query(
    `SELECT media_key FROM vendor_photo_posts
     WHERE id = $1 AND vendor_id = $2 AND status <> 'removed' AND media_key IS NOT NULL`,
    [photoId, getRequestActorId(request)]
  );
  if (!result.rowCount) {
    response.status(404).json({ error: 'Photo was not found.' });
    return;
  }
  const mediaKey = result.rows[0].media_key;
  response.type(mediaKey.split('.').pop());
  const stream = createReadStream(getVendorPhotoPath(mediaKey));
  stream.once('error', next);
  stream.pipe(response);
}));

router.delete('/photos/:photoId', requireCsrf, requireApprovedVendor, asyncRoute(async (request, response) => {
  const photoId = request.params.photoId;
  if (!uuidPattern.test(photoId)) {
    response.status(400).json({ error: 'Photo ID is invalid.' });
    return;
  }
  const result = await pool.query(
    `UPDATE vendor_photo_posts
     SET status = 'removed', updated_at = NOW()
     WHERE id = $1 AND vendor_id = $2 AND status <> 'removed'
     RETURNING media_key`,
    [photoId, getRequestActorId(request)]
  );
  if (!result.rowCount) {
    response.status(404).json({ error: 'Photo was not found.' });
    return;
  }
  if (result.rows[0].media_key) await removeVendorPhoto(result.rows[0].media_key);
  response.status(204).end();
}));

export default router;
