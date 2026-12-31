import { Router, raw } from 'express';
import { rateLimit } from 'express-rate-limit';
import { asyncRoute } from '../async-route.js';
import { pool, withTransaction } from '../db.js';
import { config } from '../config.js';
import {
  parseReelComment,
  parseReelCursor,
  parseReelId,
  parseReelInput,
  encodeReelCursor
} from '../reels.js';
import { getReelVideoPath, removeReelVideo, saveReelVideo, validateReelVideo } from '../reel-storage.js';
import {
  getRequestActorId,
  optionalUser,
  parseProductId,
  requireApprovedVendor,
  requireCsrf,
  requireUser
} from '../middleware.js';

const router = Router();
const supportedVideoTypes = new Set(['video/mp4', 'video/webm']);
const uploadLimiter = rateLimit({
  windowMs: 10 * 60 * 1000,
  limit: 4,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { error: 'Too many video uploads. Please try again later.' }
});
const commentLimiter = rateLimit({
  windowMs: 10 * 60 * 1000,
  limit: 10,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { error: 'Too many comments. Please try again later.' }
});
const reportLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: 6,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { error: 'Too many reports. Please try again later.' }
});

function isPublicReelQuery() {
  return `r.status = 'approved' AND v.status = 'approved'`;
}

router.get('/', optionalUser, asyncRoute(async (request, response) => {
  const rawLimit = Number(request.query.limit || 12);
  if (!Number.isInteger(rawLimit) || rawLimit < 1 || rawLimit > 24) {
    response.status(400).json({ error: 'Feed limit must be a whole number from 1 to 24.' });
    return;
  }
  const cursor = request.query.cursor === undefined ? null : parseReelCursor(request.query.cursor);
  if (request.query.cursor !== undefined && !cursor) {
    response.status(400).json({ error: 'Feed cursor is invalid.' });
    return;
  }

  const values = [request.session.storeKey, getRequestActorId(request), rawLimit + 1];
  const cursorClause = cursor
    ? 'AND (r.created_at, r.id) < ($4::timestamptz, $5::uuid)'
    : '';
  if (cursor) values.push(cursor.createdAt, cursor.id);
  const result = await pool.query(
    `SELECT r.id, r.caption, r.created_at AS "createdAt",
            v.user_id AS "vendorId", v.business_name AS "vendorName",
            '/api/reels/' || r.id::text || '/media' AS "mediaUrl",
            CASE WHEN right(r.media_key, 5) = '.webm' THEN 'video/webm' ELSE 'video/mp4' END AS "mediaType",
            (SELECT COUNT(*)::INTEGER FROM reel_likes l WHERE l.reel_id = r.id) AS "likeCount",
            EXISTS (
              SELECT 1 FROM reel_likes l
              WHERE l.reel_id = r.id
                AND (l.store_key = $1 OR ($2::uuid IS NOT NULL AND l.user_id = $2))
            ) AS "likedByViewer",
            EXISTS (
              SELECT 1 FROM reel_saves s
              WHERE s.reel_id = r.id AND s.store_key = $1
            ) AS "savedByViewer",
            EXISTS (
              SELECT 1 FROM vendor_follows f
              WHERE f.vendor_id = v.user_id
                AND (f.store_key = $1 OR ($2::uuid IS NOT NULL AND f.user_id = $2))
            ) AS "followingVendor",
            COALESCE((
              SELECT jsonb_agg(jsonb_build_object(
                'id', p.id,
                'name', p.name,
                'category', p.category,
                'price', CASE WHEN p.active AND (p.vendor_id IS NULL OR tagged_vendor.status = 'approved')
                  THEN p.price_ngn ELSE NULL END,
                'stockQuantity', p.stock_quantity,
                'available', p.active AND (p.vendor_id IS NULL OR tagged_vendor.status = 'approved')
                  AND (p.stock_quantity IS NULL OR p.stock_quantity > 0),
                'vendorName', tagged_vendor.business_name
              ) ORDER BY rp.position)
              FROM reel_products rp
              JOIN products p ON p.id = rp.product_id
              LEFT JOIN vendor_profiles tagged_vendor ON tagged_vendor.user_id = p.vendor_id
              WHERE rp.reel_id = r.id
            ), '[]'::jsonb) AS products
     FROM reels r
     JOIN vendor_profiles v ON v.user_id = r.vendor_id
     WHERE ${isPublicReelQuery()} ${cursorClause}
     ORDER BY r.created_at DESC, r.id DESC
     LIMIT $3`,
    values
  );
  const hasMore = result.rows.length > rawLimit;
  const reels = result.rows.slice(0, rawLimit);
  response.json({
    reels,
    nextCursor: hasMore
      ? encodeReelCursor(reels[reels.length - 1].createdAt, reels[reels.length - 1].id)
      : null
  });
}));

router.get('/availability', (request, response) => {
  response.json({ uploadsEnabled: config.reelStorageDriver === 'local' });
});

router.get('/:reelId/media', asyncRoute(async (request, response, next) => {
  const reelId = parseReelId(request.params.reelId);
  if (!reelId) {
    response.status(400).json({ error: 'Reel ID is invalid.' });
    return;
  }
  const result = await pool.query(
    `SELECT r.media_key, right(r.media_key, 5) = '.webm' AS is_webm FROM reels r
     JOIN vendor_profiles v ON v.user_id = r.vendor_id
     WHERE r.id = $1 AND ${isPublicReelQuery()}`,
    [reelId]
  );
  if (!result.rowCount) {
    response.status(404).json({ error: 'Reel media was not found.' });
    return;
  }
  const mediaPath = getReelVideoPath(result.rows[0].media_key);
  response.type(result.rows[0].is_webm ? 'video/webm' : 'video/mp4');
  response.set('Cache-Control', 'public, max-age=300');
  response.sendFile(mediaPath, { acceptRanges: true }, (error) => {
    if (error && !response.headersSent) next(error);
  });
}));

router.post('/:reelId/like', optionalUser, requireCsrf, asyncRoute(async (request, response) => {
  const reelId = parseReelId(request.params.reelId);
  if (!reelId) {
    response.status(400).json({ error: 'Reel ID is invalid.' });
    return;
  }
  const result = await pool.query(
    `INSERT INTO reel_likes (reel_id, store_key, user_id)
     SELECT r.id, $2, $3 FROM reels r JOIN vendor_profiles v ON v.user_id = r.vendor_id
     WHERE r.id = $1 AND ${isPublicReelQuery()}
     ON CONFLICT DO NOTHING RETURNING reel_id`,
    [reelId, request.session.storeKey, getRequestActorId(request)]
  );
  if (!result.rowCount) {
    const exists = await pool.query(
      `SELECT 1 FROM reels r JOIN vendor_profiles v ON v.user_id = r.vendor_id
       WHERE r.id = $1 AND ${isPublicReelQuery()}`,
      [reelId]
    );
    if (!exists.rowCount) {
      response.status(404).json({ error: 'Reel was not found.' });
      return;
    }
  } else {
    const actorId = getRequestActorId(request);
    if (actorId) {
      await pool.query(
        `INSERT INTO vendor_notifications (recipient_id, actor_id, event_type, entity_id)
         SELECT r.vendor_id, $2, 'reel_like', r.id
         FROM reels r
         WHERE r.id = $1 AND r.vendor_id <> $2`,
        [reelId, actorId]
      );
    }
  }
  response.json({ liked: true });
}));

router.delete('/:reelId/like', optionalUser, requireCsrf, asyncRoute(async (request, response) => {
  const reelId = parseReelId(request.params.reelId);
  if (!reelId) {
    response.status(400).json({ error: 'Reel ID is invalid.' });
    return;
  }
  await pool.query(`DELETE FROM reel_likes
    WHERE reel_id = $1 AND (store_key = $2 OR ($3::uuid IS NOT NULL AND user_id = $3))`, [
    reelId,
    request.session.storeKey,
    getRequestActorId(request)
  ]);
  response.status(204).end();
}));

router.put('/:reelId/save', requireCsrf, asyncRoute(async (request, response) => {
  const reelId = parseReelId(request.params.reelId);
  if (!reelId) {
    response.status(400).json({ error: 'Reel ID is invalid.' });
    return;
  }
  const result = await pool.query(
    `INSERT INTO reel_saves (reel_id, store_key)
     SELECT r.id, $2 FROM reels r JOIN vendor_profiles v ON v.user_id = r.vendor_id
     WHERE r.id = $1 AND ${isPublicReelQuery()}
     ON CONFLICT DO NOTHING RETURNING reel_id`,
    [reelId, request.session.storeKey]
  );
  if (!result.rowCount) {
    const exists = await pool.query(
      `SELECT 1 FROM reels r JOIN vendor_profiles v ON v.user_id = r.vendor_id
       WHERE r.id = $1 AND ${isPublicReelQuery()}`,
      [reelId]
    );
    if (!exists.rowCount) {
      response.status(404).json({ error: 'Reel was not found.' });
      return;
    }
  }
  response.json({ saved: true });
}));

router.delete('/:reelId/save', requireCsrf, asyncRoute(async (request, response) => {
  const reelId = parseReelId(request.params.reelId);
  if (!reelId) {
    response.status(400).json({ error: 'Reel ID is invalid.' });
    return;
  }
  await pool.query('DELETE FROM reel_saves WHERE reel_id = $1 AND store_key = $2', [
    reelId,
    request.session.storeKey
  ]);
  response.status(204).end();
}));

router.put('/vendors/:vendorId/follow', optionalUser, requireCsrf, asyncRoute(async (request, response) => {
  const vendorId = parseReelId(request.params.vendorId);
  const actorId = getRequestActorId(request);
  if (!vendorId) {
    response.status(400).json({ error: 'Vendor ID is invalid.' });
    return;
  }
  if (actorId === vendorId) {
    response.status(400).json({ error: 'You cannot follow your own vendor store.' });
    return;
  }
  const result = await pool.query(
    `INSERT INTO vendor_follows (vendor_id, store_key, user_id)
     SELECT user_id, $2, $3 FROM vendor_profiles
     WHERE user_id = $1 AND status = 'approved'
     ON CONFLICT DO NOTHING RETURNING vendor_id`,
    [vendorId, request.session.storeKey, actorId]
  );
  if (!result.rowCount) {
    const exists = await pool.query(
      "SELECT 1 FROM vendor_profiles WHERE user_id = $1 AND status = 'approved'",
      [vendorId]
    );
    if (!exists.rowCount) {
      response.status(404).json({ error: 'Vendor was not found.' });
      return;
    }
  } else {
    const actorId = getRequestActorId(request);
    if (actorId && actorId !== vendorId) {
      await pool.query(
        `INSERT INTO vendor_notifications (recipient_id, actor_id, event_type, entity_id)
         VALUES ($1, $2, 'follow', $1)`,
        [vendorId, actorId]
      );
    }
  }
  response.json({ following: true });
}));

router.delete('/vendors/:vendorId/follow', optionalUser, requireCsrf, asyncRoute(async (request, response) => {
  const vendorId = parseReelId(request.params.vendorId);
  if (!vendorId) {
    response.status(400).json({ error: 'Vendor ID is invalid.' });
    return;
  }
  await pool.query(`DELETE FROM vendor_follows
    WHERE vendor_id = $1 AND (store_key = $2 OR ($3::uuid IS NOT NULL AND user_id = $3))`, [
    vendorId,
    request.session.storeKey,
    getRequestActorId(request)
  ]);
  response.status(204).end();
}));

router.get('/:reelId/comments', asyncRoute(async (request, response) => {
  const reelId = parseReelId(request.params.reelId);
  if (!reelId) {
    response.status(400).json({ error: 'Reel ID is invalid.' });
    return;
  }
  const result = await pool.query(
    `SELECT c.id, c.body, c.created_at AS "createdAt",
            c.user_id = $2 AS "canDelete",
            CASE WHEN u.account_type = 'vendor' THEN v.business_name ELSE 'Velmora shopper' END AS "authorName"
     FROM reel_comments c
     JOIN users u ON u.id = c.user_id
     LEFT JOIN vendor_profiles v ON v.user_id = u.id
     JOIN reels r ON r.id = c.reel_id
     JOIN vendor_profiles reel_vendor ON reel_vendor.user_id = r.vendor_id
     WHERE c.reel_id = $1 AND c.deleted_at IS NULL
       AND r.status = 'approved' AND reel_vendor.status = 'approved'
     ORDER BY c.created_at ASC, c.id ASC LIMIT 50`,
    [reelId, getRequestActorId(request)]
  );
  response.json({ comments: result.rows });
}));

router.post(
  '/:reelId/comments',
  requireCsrf,
  requireUser,
  commentLimiter,
  asyncRoute(async (request, response) => {
    const reelId = parseReelId(request.params.reelId);
    const comment = parseReelComment(request.body);
    if (!reelId || !comment) {
      response.status(400).json({ error: 'Enter a comment of up to 1,000 characters.' });
      return;
    }
    const result = await pool.query(
      `INSERT INTO reel_comments (reel_id, user_id, body)
       SELECT r.id, $2, $3 FROM reels r
       JOIN vendor_profiles v ON v.user_id = r.vendor_id
       WHERE r.id = $1 AND ${isPublicReelQuery()}
       RETURNING id, body, created_at AS "createdAt"`,
      [reelId, getRequestActorId(request), comment]
    );
    if (!result.rowCount) {
      response.status(404).json({ error: 'Reel was not found.' });
      return;
    }
    await pool.query(
      `INSERT INTO vendor_notifications (recipient_id, actor_id, event_type, entity_id)
       SELECT r.vendor_id, $2, 'reel_comment', r.id
       FROM reels r
       WHERE r.id = $1 AND r.vendor_id <> $2`,
      [reelId, getRequestActorId(request)]
    );
    response.status(201).json({ comment: { ...result.rows[0], authorName: 'Velmora shopper' } });
  })
);

router.delete('/:reelId/comments/:commentId', requireCsrf, requireUser, asyncRoute(async (request, response) => {
  const reelId = parseReelId(request.params.reelId);
  const commentId = Number(request.params.commentId);
  if (!reelId || !Number.isSafeInteger(commentId) || commentId < 1) {
    response.status(400).json({ error: 'Comment ID is invalid.' });
    return;
  }
  const result = await pool.query(
    `UPDATE reel_comments SET deleted_at = NOW()
     WHERE id = $1 AND reel_id = $2 AND user_id = $3 AND deleted_at IS NULL`,
    [commentId, reelId, getRequestActorId(request)]
  );
  if (!result.rowCount) {
    response.status(404).json({ error: 'Comment was not found in your account.' });
    return;
  }
  response.status(204).end();
}));

router.post('/:reelId/reports', requireCsrf, requireUser, reportLimiter, asyncRoute(async (request, response) => {
  const reelId = parseReelId(request.params.reelId);
  const { reason, details } = request.body;
  if (!reelId
    || !['spam', 'misleading', 'unsafe', 'copyright', 'other'].includes(reason)
    || (details !== undefined && (typeof details !== 'string' || details.trim().length > 500))) {
    response.status(400).json({ error: 'Choose a valid report reason and optional details up to 500 characters.' });
    return;
  }
  const result = await pool.query(
    `INSERT INTO reel_reports (reel_id, reporter_id, reason, details)
     SELECT r.id, $2, $3, $4 FROM reels r
     JOIN vendor_profiles v ON v.user_id = r.vendor_id
     WHERE r.id = $1 AND ${isPublicReelQuery()}
     ON CONFLICT (reel_id, reporter_id) DO NOTHING
     RETURNING id`,
    [reelId, getRequestActorId(request), reason, details?.trim() || '']
  );
  if (!result.rowCount) {
    response.status(409).json({ error: 'This Reel could not be reported, or you have already reported it.' });
    return;
  }
  response.status(201).json({ reportId: result.rows[0].id });
}));

router.get('/vendor/mine', requireApprovedVendor, asyncRoute(async (request, response) => {
  const actorId = getRequestActorId(request);
  const result = await pool.query(
    `SELECT id, caption, status, created_at AS "createdAt"
     FROM reels WHERE vendor_id = $1 ORDER BY created_at DESC LIMIT 50`,
    [actorId]
  );
  response.json({ reels: result.rows });
}));

router.post('/vendor', requireCsrf, requireApprovedVendor, asyncRoute(async (request, response) => {
  const actorId = getRequestActorId(request);
  if (config.reelStorageDriver !== 'local') {
    response.status(503).json({ error: 'Reel uploads are disabled until a production media provider is configured.' });
    return;
  }
  const input = parseReelInput(request.body);
  if (!input) {
    response.status(400).json({ error: 'Add a caption up to 2,000 characters and select 1 to 5 distinct products.' });
    return;
  }
  const reel = await withTransaction(async (client) => {
    const products = await client.query(
      `SELECT id FROM products
       WHERE id = ANY($1::integer[]) AND vendor_id = $2 AND active = TRUE
       ORDER BY id FOR SHARE`,
      [input.productIds, actorId]
    );
    if (products.rowCount !== input.productIds.length) return null;
    const inserted = await client.query(
      `INSERT INTO reels (vendor_id, caption)
       VALUES ($1, $2) RETURNING id, caption, status, created_at AS "createdAt"`,
      [actorId, input.caption]
    );
    await client.query(
      `INSERT INTO reel_products (reel_id, product_id, position)
       SELECT $1, product_id, position::SMALLINT
       FROM unnest($2::integer[]) WITH ORDINALITY AS tagged(product_id, position)`,
      [inserted.rows[0].id, input.productIds]
    );
    return inserted.rows[0];
  });
  if (!reel) {
    response.status(400).json({ error: 'Every tagged product must be active and belong to your vendor catalog.' });
    return;
  }
  response.status(201).json({ reel });
}));

router.put(
  '/vendor/:reelId/media',
  uploadLimiter,
  requireCsrf,
  requireApprovedVendor,
  (request, response, next) => {
    const contentType = (request.get('content-type') || '').split(';')[0].trim().toLowerCase();
    if (!supportedVideoTypes.has(contentType)) {
      response.status(415).json({ error: 'Upload a video/mp4 or video/webm file.' });
      return;
    }
    request.reelContentType = contentType;
    next();
  },
  raw({ type: ['video/mp4', 'video/webm'], limit: '25mb' }),
  asyncRoute(async (request, response) => {
    const actorId = getRequestActorId(request);
    const reelId = parseReelId(request.params.reelId);
    if (!reelId) {
      response.status(400).json({ error: 'Reel ID is invalid.' });
      return;
    }
    if (!validateReelVideo(request.reelContentType, request.body)) {
      response.status(415).json({ error: 'The video file is invalid or uses an unsupported format.' });
      return;
    }
    const ownedReel = await pool.query(
      `SELECT id FROM reels
       WHERE id = $1 AND vendor_id = $2 AND status = 'awaiting_upload'`,
      [reelId, actorId]
    );
    if (!ownedReel.rowCount) {
      response.status(404).json({ error: 'An upload-ready Reel was not found in your account.' });
      return;
    }
    const key = await saveReelVideo(request.reelContentType, request.body);
    try {
      const result = await pool.query(
        `UPDATE reels r SET media_key = $3, status = 'pending_review', updated_at = NOW()
         WHERE r.id = $1 AND r.vendor_id = $2 AND r.status = 'awaiting_upload'
           AND EXISTS (
             SELECT 1 FROM vendor_profiles v
             WHERE v.user_id = r.vendor_id AND v.status = 'approved'
           )
         RETURNING id, status`,
        [reelId, actorId, key]
      );
      if (!result.rowCount) {
        await removeReelVideo(key);
        response.status(409).json({ error: 'The Reel could not be submitted. Refresh and try again.' });
        return;
      }
      response.status(202).json({ reel: result.rows[0] });
    } catch (error) {
      await removeReelVideo(key);
      throw error;
    }
  })
);

router.delete('/vendor/:reelId', requireCsrf, requireApprovedVendor, asyncRoute(async (request, response) => {
  const actorId = getRequestActorId(request);
  const reelId = parseReelId(request.params.reelId);
  if (!reelId) {
    response.status(400).json({ error: 'Reel ID is invalid.' });
    return;
  }
  const result = await withTransaction(async (client) => {
    const current = await client.query(
      `SELECT status FROM reels WHERE id = $1 AND vendor_id = $2 FOR UPDATE`,
      [reelId, actorId]
    );
    if (!current.rowCount) return false;
    await client.query(
      `UPDATE reels SET status = 'removed', updated_at = NOW() WHERE id = $1`,
      [reelId]
    );
    await client.query(
      `INSERT INTO reel_moderation_events
         (reel_id, moderator_id, previous_status, new_status, note)
       VALUES ($1, $2, $3, 'removed', 'Removed by the owning vendor.')`,
      [reelId, actorId, current.rows[0].status]
    );
    return true;
  });
  if (!result) {
    response.status(404).json({ error: 'Reel was not found in your vendor account.' });
    return;
  }
  response.status(204).end();
}));

export default router;
