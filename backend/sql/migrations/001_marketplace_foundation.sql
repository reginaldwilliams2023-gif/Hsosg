ALTER TABLE users
  ADD COLUMN IF NOT EXISTS is_admin BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE products
  ADD COLUMN IF NOT EXISTS vendor_id UUID REFERENCES users(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS stock_quantity INTEGER
    CHECK (stock_quantity IS NULL OR stock_quantity >= 0);

CREATE INDEX IF NOT EXISTS products_vendor_active_idx
  ON products (vendor_id, active);

CREATE TABLE IF NOT EXISTS inventory_reservations (
  order_item_id BIGINT PRIMARY KEY REFERENCES order_items(id) ON DELETE CASCADE,
  order_id UUID NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  product_id INTEGER NOT NULL REFERENCES products(id),
  quantity INTEGER NOT NULL CHECK (quantity BETWEEN 1 AND 99),
  expires_at TIMESTAMPTZ NOT NULL,
  released_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS inventory_reservations_expiry_idx
  ON inventory_reservations (expires_at) WHERE released_at IS NULL;

ALTER TABLE order_items
  ADD COLUMN IF NOT EXISTS vendor_id UUID REFERENCES users(id) ON DELETE SET NULL;

UPDATE order_items item
SET vendor_id = product.vendor_id
FROM products product
WHERE item.product_id = product.id
  AND item.vendor_id IS NULL
  AND product.vendor_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS vendor_review_events (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  vendor_user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  reviewed_by UUID REFERENCES users(id) ON DELETE SET NULL,
  previous_status TEXT NOT NULL CHECK (previous_status IN ('pending_review', 'approved', 'rejected')),
  new_status TEXT NOT NULL CHECK (new_status IN ('pending_review', 'approved', 'rejected')),
  note TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS vendor_review_events_user_created_idx
  ON vendor_review_events (vendor_user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS password_reset_tokens (
  token_hash TEXT PRIMARY KEY CHECK (token_hash ~ '^[a-f0-9]{64}$'),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  used_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS password_reset_tokens_user_created_idx
  ON password_reset_tokens (user_id, created_at DESC);

CREATE SEQUENCE IF NOT EXISTS products_id_seq;
ALTER TABLE products ALTER COLUMN id SET DEFAULT nextval('products_id_seq');
ALTER SEQUENCE products_id_seq OWNED BY products.id;
SELECT setval(
  'products_id_seq',
  GREATEST(
    COALESCE((SELECT MAX(id) + 1 FROM products), 1),
    (SELECT CASE WHEN is_called THEN last_value + 1 ELSE last_value END FROM products_id_seq)
  ),
  FALSE
);
