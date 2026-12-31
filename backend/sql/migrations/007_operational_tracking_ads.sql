ALTER TABLE advertising_campaigns
  ALTER COLUMN status SET DEFAULT 'pending_payment';

DO $$
DECLARE
  constraint_name text;
BEGIN
  SELECT conname INTO constraint_name
  FROM pg_constraint
  WHERE conrelid = 'advertising_campaigns'::regclass
    AND contype = 'c'
    AND pg_get_constraintdef(oid) LIKE '%status%';
  IF constraint_name IS NOT NULL THEN
    EXECUTE format('ALTER TABLE advertising_campaigns DROP CONSTRAINT %I', constraint_name);
  END IF;
END $$;

ALTER TABLE advertising_campaigns
  ADD CONSTRAINT advertising_campaigns_status_check
  CHECK (status IN (
    'draft', 'pending_payment', 'pending_approval', 'pending_review',
    'active', 'paused', 'completed', 'rejected', 'cancelled', 'ended'
  ));

CREATE TABLE IF NOT EXISTS advertising_campaign_status_history (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  campaign_id UUID NOT NULL REFERENCES advertising_campaigns(id) ON DELETE CASCADE,
  actor_id UUID REFERENCES users(id) ON DELETE SET NULL,
  from_status TEXT,
  to_status TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS advertising_campaign_status_history_campaign_idx
  ON advertising_campaign_status_history (campaign_id, created_at DESC);

ALTER TABLE advertising_events
  ADD COLUMN IF NOT EXISTS event_id TEXT,
  ADD COLUMN IF NOT EXISTS visitor_key TEXT,
  ADD COLUMN IF NOT EXISTS product_id INTEGER REFERENCES products(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS order_id UUID REFERENCES orders(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS revenue_ngn NUMERIC(12, 2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS metadata JSONB NOT NULL DEFAULT '{}'::jsonb;

ALTER TABLE advertising_metrics
  ADD COLUMN IF NOT EXISTS likes BIGINT NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS shares BIGINT NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS saves BIGINT NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS product_visits BIGINT NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS attributed_revenue_ngn NUMERIC(12, 2) NOT NULL DEFAULT 0;

DO $$
DECLARE
  constraint_name text;
BEGIN
  SELECT conname INTO constraint_name
  FROM pg_constraint
  WHERE conrelid = 'advertising_events'::regclass
    AND contype = 'c'
    AND pg_get_constraintdef(oid) LIKE '%event_type%';
  IF constraint_name IS NOT NULL THEN
    EXECUTE format('ALTER TABLE advertising_events DROP CONSTRAINT %I', constraint_name);
  END IF;
END $$;

ALTER TABLE advertising_events
  ADD CONSTRAINT advertising_events_type_check
  CHECK (event_type IN (
    'impression', 'reach', 'click', 'engagement', 'enquiry', 'conversion',
    'like', 'share', 'save', 'product_visit', 'add_to_cart',
    'checkout_initiated', 'purchase'
  ));

CREATE UNIQUE INDEX IF NOT EXISTS advertising_events_dedup_idx
  ON advertising_events (campaign_id, event_id)
  WHERE event_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS advertising_events_campaign_created_idx
  ON advertising_events (campaign_id, created_at DESC);

ALTER TABLE delivery_location_updates
  ADD COLUMN IF NOT EXISTS accuracy_meters DOUBLE PRECISION,
  ADD COLUMN IF NOT EXISTS heading_degrees DOUBLE PRECISION,
  ADD COLUMN IF NOT EXISTS speed_mps DOUBLE PRECISION,
  ADD COLUMN IF NOT EXISTS source TEXT NOT NULL DEFAULT 'browser';

CREATE TABLE IF NOT EXISTS delivery_assignments (
  order_id UUID PRIMARY KEY REFERENCES orders(id) ON DELETE CASCADE,
  rider_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  vendor_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  assigned_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  released_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS delivery_assignments_rider_idx
  ON delivery_assignments (rider_id, assigned_at DESC);

CREATE TABLE IF NOT EXISTS delivery_status_history (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  order_id UUID NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  actor_id UUID REFERENCES users(id) ON DELETE SET NULL,
  status TEXT NOT NULL,
  details TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS delivery_status_history_order_idx
  ON delivery_status_history (order_id, created_at DESC);
