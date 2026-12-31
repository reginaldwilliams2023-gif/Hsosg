import { Router } from 'express';
import { asyncRoute } from '../async-route.js';
import { pool } from '../db.js';

const router = Router();
const allowedSorts = {
  featured: 'p.id ASC',
  'price-asc': 'p.price_ngn ASC, p.id ASC',
  'price-desc': 'p.price_ngn DESC, p.id ASC',
  rating: 'p.rating DESC, p.price_ngn ASC'
};

router.get('/', asyncRoute(async (request, response) => {
  const limit = Number(request.query.limit || 24);
  const offset = Number(request.query.offset || 0);
  if (!Number.isInteger(limit) || limit < 1 || limit > 40
    || !Number.isInteger(offset) || offset < 0 || offset > 100000) {
    response.status(400).json({ error: 'Product pagination is invalid.' });
    return;
  }
  const clauses = [
    'p.active = TRUE',
    '(p.vendor_id IS NULL OR v.user_id IS NOT NULL)'
  ];
  const values = [];
  const search = typeof request.query.search === 'string' ? request.query.search.trim().slice(0, 100) : '';
  const category = typeof request.query.category === 'string' ? request.query.category.trim().slice(0, 50) : '';

  if (search) {
    values.push(`%${search.replace(/[\\%_]/g, '\\$&')}%`);
    clauses.push(`(p.name ILIKE $${values.length} ESCAPE '\\' OR p.category ILIKE $${values.length} ESCAPE '\\' OR p.description ILIKE $${values.length} ESCAPE '\\')`);
  }
  if (category && category !== 'All') {
    values.push(category);
    clauses.push(`p.category = $${values.length}`);
  }

  const requestedSort = typeof request.query.sort === 'string' ? request.query.sort : 'featured';
  const sort = Object.hasOwn(allowedSorts, requestedSort)
    ? allowedSorts[requestedSort]
    : allowedSorts.featured;
  values.push(limit + 1, offset);
  const limitParameter = values.length - 1;
  const offsetParameter = values.length;
  const result = await pool.query(
    `SELECT p.id, p.slug, p.name, p.category, p.description,
            p.price_ngn AS "price", p.compare_at_ngn AS "originalPrice",
            p.rating, p.badge, p.accent, p.vendor_id AS "vendorId",
            p.stock_quantity AS "stockQuantity",
            v.business_name AS "vendorName",
            campaign.id AS "sponsoredCampaignId",
            campaign.name AS "sponsoredCampaignName"
     FROM products p LEFT JOIN vendor_profiles v
       ON v.user_id = p.vendor_id AND v.status = 'approved'
     LEFT JOIN LATERAL (
       SELECT c.id, c.name
       FROM advertising_campaigns c
       WHERE c.product_id = p.id AND c.status = 'active'
         AND NOW() BETWEEN c.start_at AND c.end_at
       ORDER BY c.updated_at DESC, c.created_at DESC
       LIMIT 1
     ) campaign ON TRUE
     WHERE ${clauses.join(' AND ')}
     ORDER BY ${sort}
     LIMIT $${limitParameter} OFFSET $${offsetParameter}`,
    values
  );
  const hasMore = result.rows.length > limit;
  response.json({ products: result.rows.slice(0, limit), hasMore });
}));

router.get('/:id', asyncRoute(async (request, response) => {
  const id = Number(request.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    response.status(400).json({ error: 'Product ID is invalid.' });
    return;
  }
  const result = await pool.query(
    `SELECT p.id, p.slug, p.name, p.category, p.description,
            p.price_ngn AS "price", p.compare_at_ngn AS "originalPrice",
            p.rating, p.badge, p.accent, p.vendor_id AS "vendorId",
            p.stock_quantity AS "stockQuantity",
            v.business_name AS "vendorName"
     FROM products p LEFT JOIN vendor_profiles v
       ON v.user_id = p.vendor_id AND v.status = 'approved'
     WHERE p.id = $1 AND p.active = TRUE
       AND (p.vendor_id IS NULL OR v.user_id IS NOT NULL)`,
    [id]
  );
  if (!result.rowCount) {
    response.status(404).json({ error: 'Product was not found.' });
    return;
  }
  response.json({ product: result.rows[0] });
}));

export default router;
