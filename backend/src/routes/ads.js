import { Router } from 'express';
import { asyncRoute } from '../async-route.js';
import { pool, withTransaction } from '../db.js';
import {
  getRequestActorId,
  requireAdmin,
  requireApprovedVendor,
  requireCsrf
} from '../middleware.js';

const router = Router();
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const objectives = new Set(['visibility', 'views', 'enquiries', 'profile_visits', 'followers', 'clicks', 'purchases']);

function textArray(value, limit = 20, itemLimit = 80) {
  if (!Array.isArray(value)) return [];
  return [...new Set(value
    .filter((item) => typeof item === 'string')
    .map((item) => item.trim())
    .filter((item) => item.length > 0 && item.length <= itemLimit))]
    .slice(0, limit);
}

function parseCampaign(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  const productId = Number(body.productId);
  const objective = typeof body.objective === 'string' ? body.objective : '';
  const budget = Number(body.budget);
  const startAt = new Date(body.startAt);
  const endAt = new Date(body.endAt);
  if (name.length < 2 || name.length > 120
    || !Number.isInteger(productId) || productId <= 0
    || !objectives.has(objective)
    || !Number.isFinite(budget) || budget < 100 || budget > 100000000
    || Number.isNaN(startAt.getTime()) || Number.isNaN(endAt.getTime())
    || endAt <= startAt) return null;
  return {
    name,
    productId,
    objective,
    audience: typeof body.audience === 'string' ? body.audience.trim().slice(0, 500) : '',
    countries: textArray(body.countries),
    regions: textArray(body.regions),
    interests: textArray(body.interests),
    budget,
    startAt: startAt.toISOString(),
    endAt: endAt.toISOString()
  };
}

router.get('/campaigns', requireApprovedVendor, asyncRoute(async (request, response) => {
  const vendorId = getRequestActorId(request);
  const result = await pool.query(
    `SELECT c.id, c.name, c.product_id AS "productId", p.name AS "productName",
            c.objective, c.audience, c.countries, c.regions, c.interests,
            c.budget_ngn AS "budget", c.start_at AS "startAt", c.end_at AS "endAt",
            c.status, c.moderation_note AS "moderationNote",
            c.created_at AS "createdAt", c.updated_at AS "updatedAt",
            COALESCE(m.impressions, 0)::BIGINT AS impressions,
            COALESCE(m.reach, 0)::BIGINT AS reach,
            COALESCE(m.clicks, 0)::BIGINT AS clicks,
            COALESCE(m.engagements, 0)::BIGINT AS engagements,
            COALESCE(m.enquiries, 0)::BIGINT AS enquiries,
            COALESCE(m.conversions, 0)::BIGINT AS conversions,
            COALESCE(m.spend_ngn, 0) AS spend
     FROM advertising_campaigns c
     JOIN products p ON p.id = c.product_id
     LEFT JOIN advertising_metrics m ON m.campaign_id = c.id
     WHERE c.vendor_id = $1
     ORDER BY c.created_at DESC`,
    [vendorId]
  );
  response.json({ campaigns: result.rows });
}));

router.post('/campaigns', requireCsrf, requireApprovedVendor, asyncRoute(async (request, response) => {
  const vendorId = getRequestActorId(request);
  const campaign = parseCampaign(request.body);
  if (!campaign) {
    response.status(400).json({ error: 'Enter a valid campaign name, product, objective, budget, and date range.' });
    return;
  }
  const product = await pool.query(
    'SELECT id FROM products WHERE id = $1 AND vendor_id = $2 AND active = TRUE',
    [campaign.productId, vendorId]
  );
  if (!product.rowCount) {
    response.status(404).json({ error: 'Choose one of your active published products.' });
    return;
  }
  const result = await withTransaction(async (client) => {
    const created = await client.query(
      `INSERT INTO advertising_campaigns
         (vendor_id, product_id, name, objective, audience, countries, regions, interests,
          budget_ngn, start_at, end_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
       RETURNING id, name, product_id AS "productId", objective, audience,
                 countries, regions, interests, budget_ngn AS "budget",
                 start_at AS "startAt", end_at AS "endAt", status,
                 created_at AS "createdAt", updated_at AS "updatedAt"`,
      [vendorId, campaign.productId, campaign.name, campaign.objective, campaign.audience,
       campaign.countries, campaign.regions, campaign.interests, campaign.budget,
       campaign.startAt, campaign.endAt]
    );
    await client.query(
      'INSERT INTO advertising_metrics (campaign_id) VALUES ($1)',
      [created.rows[0].id]
    );
    await client.query(
      `INSERT INTO advertising_transactions
         (campaign_id, vendor_id, amount_ngn, status)
       VALUES ($1,$2,$3,'pending')`,
      [created.rows[0].id, vendorId, campaign.budget]
    );
    return created.rows[0];
  });
  response.status(201).json({
    campaign: result,
    payment: { status: 'pending', provider: null, message: 'No payment provider is configured. No money was collected.' }
  });
}));

router.patch('/campaigns/:campaignId', requireCsrf, requireApprovedVendor, asyncRoute(async (request, response) => {
  const vendorId = getRequestActorId(request);
  const campaignId = request.params.campaignId;
  if (!uuidPattern.test(campaignId)) {
    response.status(400).json({ error: 'Campaign ID is invalid.' });
    return;
  }
  const action = typeof request.body?.action === 'string' ? request.body.action : '';
  if (!['pause', 'resume', 'end', 'submit_review'].includes(action)) {
    response.status(400).json({ error: 'Choose a valid campaign action.' });
    return;
  }
  const status = action === 'pause'
    ? 'paused'
    : action === 'resume'
      ? 'active'
      : action === 'submit_review'
        ? 'pending_approval'
        : 'ended';
  const result = await withTransaction(async (client) => {
    const updated = await client.query(
      `UPDATE advertising_campaigns SET status = $3, updated_at = NOW()
       WHERE id = $1 AND vendor_id = $2
         AND ((status = 'active' AND $3 = 'paused')
           OR (status = 'paused' AND $3 = 'active')
           OR (status IN ('active','paused','pending_approval') AND $3 = 'ended')
           OR (status IN ('draft','pending_payment','rejected') AND $3 = 'pending_approval'))
       RETURNING id, status, updated_at AS "updatedAt"`,
      [campaignId, vendorId, status]
    );
    if (updated.rowCount) {
      await client.query(
        `INSERT INTO advertising_campaign_status_history
           (campaign_id, actor_id, from_status, to_status, note)
         VALUES ($1, $2, NULL, $3, $4)`,
        [campaignId, vendorId, status, `Campaign action: ${action}`]
      );
    }
    return updated;
  });
  if (!result.rowCount) {
    response.status(409).json({ error: 'This campaign cannot be changed in its current status.' });
    return;
  }
  response.json({ campaign: result.rows[0] });
}));

router.get('/sponsored', asyncRoute(async (request, response) => {
  const limit = Math.min(12, Math.max(1, Number(request.query.limit) || 6));
  const result = await pool.query(
    `SELECT c.id AS "campaignId", c.name AS "campaignName",
            p.id, p.slug, p.name, p.category, p.description,
            p.price_ngn AS "price", p.compare_at_ngn AS "originalPrice",
            p.rating, p.badge, p.accent, p.stock_quantity AS "stockQuantity"
     FROM advertising_campaigns c
     JOIN products p ON p.id = c.product_id
     WHERE c.status = 'active' AND p.active = TRUE
       AND NOW() BETWEEN c.start_at AND c.end_at
     ORDER BY c.updated_at DESC, c.created_at DESC
     LIMIT $1`,
    [limit]
  );
  response.json({ sponsored: result.rows });
}));

router.post('/campaigns/:campaignId/events', asyncRoute(async (request, response) => {
  const campaignId = request.params.campaignId;
  const eventType = request.body?.eventType;
  const eventId = typeof request.body?.eventId === 'string'
    ? request.body.eventId.trim().slice(0, 128)
    : null;
  const visitorKey = typeof request.body?.visitorKey === 'string'
    ? request.body.visitorKey.trim().slice(0, 128)
    : null;
  const revenue = Number(request.body?.revenueNgN);
  const revenueNgN = Number.isFinite(revenue) && revenue >= 0 ? Math.min(revenue, 100000000) : 0;
  if (!uuidPattern.test(campaignId)
    || !['impression', 'reach', 'click', 'engagement', 'enquiry', 'conversion',
      'like', 'share', 'save', 'product_visit', 'add_to_cart',
      'checkout_initiated', 'purchase'].includes(eventType)) {
    response.status(400).json({ error: 'Campaign event or campaign ID is invalid.' });
    return;
  }
  const campaign = await pool.query(
    `SELECT c.id FROM advertising_campaigns c
     JOIN products p ON p.id = c.product_id
     WHERE c.id = $1 AND c.status = 'active' AND p.active = TRUE
       AND NOW() BETWEEN c.start_at AND c.end_at`,
    [campaignId]
  );
  if (!campaign.rowCount) {
    response.status(404).json({ error: 'Active sponsored campaign was not found.' });
    return;
  }
  await withTransaction(async (client) => {
    const inserted = await client.query(
      `INSERT INTO advertising_events
         (campaign_id, store_key, event_type, event_id, visitor_key, revenue_ngn, metadata)
       VALUES ($1,$2,$3,$4,$5,$6,$7)
       ON CONFLICT DO NOTHING
       RETURNING id`,
      [campaignId, request.session.storeKey || null, eventType, eventId, visitorKey,
       revenueNgN, JSON.stringify(request.body?.metadata && typeof request.body.metadata === 'object'
         ? request.body.metadata
         : {})]
    );
    if (!inserted.rowCount) {
      return;
    }
    const column = {
      impression: 'impressions',
      reach: 'reach',
      click: 'clicks',
      engagement: 'engagements',
      enquiry: 'enquiries',
      conversion: 'conversions',
      like: 'likes',
      share: 'shares',
      save: 'saves',
      product_visit: 'product_visits'
    }[eventType];
    if (column) {
      await client.query(
        `UPDATE advertising_metrics SET ${column} = ${column} + 1,
           attributed_revenue_ngn = attributed_revenue_ngn + $2,
           conversions = conversions + CASE WHEN $3 = 'purchase' OR $3 = 'conversion' THEN 1 ELSE 0 END,
           updated_at = NOW()
         WHERE campaign_id = $1`,
        [campaignId, revenueNgN, eventType]
      );
    } else if (eventType === 'purchase') {
      await client.query(
        `UPDATE advertising_metrics SET conversions = conversions + 1,
           attributed_revenue_ngn = attributed_revenue_ngn + $2, updated_at = NOW()
         WHERE campaign_id = $1`,
        [campaignId, revenueNgN]
      );
    }
  });
  response.status(201).json({ recorded: true, eventType });
}));

router.get('/campaigns/:campaignId/analytics', requireApprovedVendor, asyncRoute(async (request, response) => {
  const campaignId = request.params.campaignId;
  if (!uuidPattern.test(campaignId)) {
    response.status(400).json({ error: 'Campaign ID is invalid.' });
    return;
  }
  const vendorId = getRequestActorId(request);
  const campaign = await pool.query(
    'SELECT id, budget_ngn AS "budget" FROM advertising_campaigns WHERE id = $1 AND vendor_id = $2',
    [campaignId, vendorId]
  );
  if (!campaign.rowCount) {
    response.status(404).json({ error: 'Campaign was not found.' });
    return;
  }
  const from = request.query.from ? new Date(String(request.query.from)) : new Date(Date.now() - 30 * 86400000);
  const to = request.query.to ? new Date(String(request.query.to)) : new Date();
  if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime()) || to < from) {
    response.status(400).json({ error: 'Choose a valid analytics date range.' });
    return;
  }
  const [events, daily, spend] = await Promise.all([
    pool.query(
      `SELECT event_type AS "eventType", COUNT(*)::BIGINT AS count,
              COALESCE(SUM(revenue_ngn), 0) AS revenue
       FROM advertising_events
       WHERE campaign_id = $1 AND created_at >= $2 AND created_at <= $3
       GROUP BY event_type`,
      [campaignId, from.toISOString(), to.toISOString()]
    ),
    pool.query(
      `SELECT (created_at AT TIME ZONE 'UTC')::date AS date,
              COUNT(*) FILTER (WHERE event_type = 'impression')::BIGINT AS impressions,
              COUNT(*) FILTER (WHERE event_type = 'click')::BIGINT AS clicks,
              COUNT(*) FILTER (WHERE event_type IN ('conversion','purchase'))::BIGINT AS conversions,
              COALESCE(SUM(revenue_ngn) FILTER (WHERE event_type IN ('conversion','purchase')), 0) AS revenue
       FROM advertising_events
       WHERE campaign_id = $1 AND created_at >= $2 AND created_at <= $3
       GROUP BY 1 ORDER BY 1`,
      [campaignId, from.toISOString(), to.toISOString()]
    ),
    pool.query(
      `SELECT COALESCE(SUM(amount_ngn) FILTER (WHERE status = 'paid'), 0) AS spend
       FROM advertising_transactions WHERE campaign_id = $1`,
      [campaignId]
    )
  ]);
  const totals = Object.fromEntries(events.rows.map((row) => [row.eventType, Number(row.count)]));
  const impressions = totals.impression || 0;
  const clicks = totals.click || 0;
  const conversions = (totals.conversion || 0) + (totals.purchase || 0);
  const revenue = events.rows.reduce((sum, row) => sum + Number(row.revenue || 0), 0);
  const spendNgN = Number(spend.rows[0]?.spend || 0);
  const safeDivide = (numerator, denominator) => denominator > 0 ? numerator / denominator : 0;
  response.json({
    campaignId,
    range: { from: from.toISOString(), to: to.toISOString() },
    totals: { impressions, reach: totals.reach || 0, clicks, engagements: totals.engagement || 0,
      enquiries: totals.enquiry || 0, conversions, likes: totals.like || 0,
      shares: totals.share || 0, saves: totals.save || 0,
      productVisits: totals.product_visit || 0, spend: spendNgN, revenue },
    metrics: {
      ctr: safeDivide(clicks, impressions),
      conversionRate: safeDivide(conversions, clicks),
      cpc: safeDivide(spendNgN, clicks),
      cpa: safeDivide(spendNgN, conversions),
      roas: safeDivide(revenue, spendNgN)
    },
    daily: daily.rows
  });
}));

router.get('/admin/campaigns', requireAdmin, asyncRoute(async (request, response) => {
  const status = typeof request.query.status === 'string' ? request.query.status : '';
  const allowed = new Set(['pending_payment', 'pending_approval', 'pending_review', 'active', 'paused', 'completed', 'rejected', 'cancelled', 'ended']);
  const values = status && allowed.has(status) ? [status] : [];
  const clause = values.length ? 'WHERE c.status = $1' : '';
  const result = await pool.query(
    `SELECT c.id, c.name, c.product_id AS "productId", p.name AS "productName",
            c.vendor_id AS "vendorId", vp.business_name AS "vendorName",
            c.objective, c.budget_ngn AS "budget", c.status, c.moderation_note AS "moderationNote",
            c.start_at AS "startAt", c.end_at AS "endAt", c.created_at AS "createdAt"
     FROM advertising_campaigns c
     JOIN products p ON p.id = c.product_id
     JOIN users u ON u.id = c.vendor_id
     LEFT JOIN vendor_profiles vp ON vp.user_id = u.id
     ${clause}
     ORDER BY c.created_at DESC`,
    values
  );
  response.json({ campaigns: result.rows });
}));

router.patch('/admin/campaigns/:campaignId', requireCsrf, requireAdmin, asyncRoute(async (request, response) => {
  const campaignId = request.params.campaignId;
  const status = request.body?.status;
  const note = typeof request.body?.note === 'string' ? request.body.note.trim().slice(0, 500) : '';
  if (!uuidPattern.test(campaignId) || !['approved', 'rejected'].includes(status)) {
    response.status(400).json({ error: 'Choose a valid campaign and review decision.' });
    return;
  }
  const newStatus = status === 'approved' ? 'active' : 'rejected';
  const result = await pool.query(
    `UPDATE advertising_campaigns
     SET status = $2, moderation_note = $3, reviewed_by = $4, reviewed_at = NOW(), updated_at = NOW()
     WHERE id = $1 AND status = 'pending_approval'
     RETURNING id, status, moderation_note AS "moderationNote", updated_at AS "updatedAt"`,
    [campaignId, newStatus, note, getRequestActorId(request)]
  );
  if (!result.rowCount) {
    response.status(409).json({ error: 'Only pending campaigns can be reviewed.' });
    return;
  }
  response.json({ campaign: result.rows[0] });
}));

export default router;
