CREATE TABLE IF NOT EXISTS advertising_campaigns (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  vendor_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  name TEXT NOT NULL CHECK (char_length(name) BETWEEN 2 AND 120),
  objective TEXT NOT NULL CHECK (objective IN (
    'visibility', 'views', 'enquiries', 'profile_visits',
    'followers', 'clicks', 'purchases'
  )),
  audience TEXT NOT NULL DEFAULT '',
  countries TEXT[] NOT NULL DEFAULT '{}',
  regions TEXT[] NOT NULL DEFAULT '{}',
  interests TEXT[] NOT NULL DEFAULT '{}',
  budget_ngn NUMERIC(12, 2) NOT NULL CHECK (budget_ngn >= 100),
  start_at TIMESTAMPTZ NOT NULL,
  end_at TIMESTAMPTZ NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending_approval'
    CHECK (status IN ('pending_approval', 'active', 'paused', 'completed', 'rejected', 'ended')),
  moderation_note TEXT NOT NULL DEFAULT '',
  reviewed_by UUID REFERENCES users(id) ON DELETE SET NULL,
  reviewed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (end_at > start_at)
);

CREATE INDEX IF NOT EXISTS advertising_campaigns_vendor_idx
  ON advertising_campaigns (vendor_id, created_at DESC);
CREATE INDEX IF NOT EXISTS advertising_campaigns_status_idx
  ON advertising_campaigns (status, start_at, end_at);

CREATE TABLE IF NOT EXISTS advertising_transactions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  campaign_id UUID NOT NULL REFERENCES advertising_campaigns(id) ON DELETE CASCADE,
  vendor_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  amount_ngn NUMERIC(12, 2) NOT NULL CHECK (amount_ngn >= 0),
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'verified', 'failed', 'refunded')),
  provider TEXT,
  provider_reference TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS advertising_transactions_vendor_idx
  ON advertising_transactions (vendor_id, created_at DESC);

CREATE TABLE IF NOT EXISTS advertising_events (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  campaign_id UUID NOT NULL REFERENCES advertising_campaigns(id) ON DELETE CASCADE,
  store_key UUID,
  event_type TEXT NOT NULL CHECK (event_type IN (
    'impression', 'reach', 'click', 'engagement', 'enquiry', 'conversion'
  )),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS advertising_events_campaign_type_idx
  ON advertising_events (campaign_id, event_type, created_at DESC);

CREATE TABLE IF NOT EXISTS advertising_metrics (
  campaign_id UUID PRIMARY KEY REFERENCES advertising_campaigns(id) ON DELETE CASCADE,
  impressions BIGINT NOT NULL DEFAULT 0 CHECK (impressions >= 0),
  reach BIGINT NOT NULL DEFAULT 0 CHECK (reach >= 0),
  clicks BIGINT NOT NULL DEFAULT 0 CHECK (clicks >= 0),
  engagements BIGINT NOT NULL DEFAULT 0 CHECK (engagements >= 0),
  enquiries BIGINT NOT NULL DEFAULT 0 CHECK (enquiries >= 0),
  conversions BIGINT NOT NULL DEFAULT 0 CHECK (conversions >= 0),
  spend_ngn NUMERIC(12, 2) NOT NULL DEFAULT 0 CHECK (spend_ngn >= 0),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS order_delivery_routes (
  order_id UUID PRIMARY KEY REFERENCES orders(id) ON DELETE CASCADE,
  origin_lat DOUBLE PRECISION,
  origin_lng DOUBLE PRECISION,
  destination_lat DOUBLE PRECISION,
  destination_lng DOUBLE PRECISION,
  origin_label TEXT NOT NULL DEFAULT '',
  destination_label TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'confirmed', 'picked_up', 'in_transit', 'nearby', 'delivered', 'cancelled')),
  eta_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS delivery_location_updates (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  order_id UUID NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  actor_id UUID REFERENCES users(id) ON DELETE SET NULL,
  latitude DOUBLE PRECISION NOT NULL CHECK (latitude BETWEEN -90 AND 90),
  longitude DOUBLE PRECISION NOT NULL CHECK (longitude BETWEEN -180 AND 180),
  status TEXT NOT NULL
    CHECK (status IN ('confirmed', 'picked_up', 'in_transit', 'nearby', 'delivered', 'cancelled')),
  eta_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS delivery_location_updates_order_idx
  ON delivery_location_updates (order_id, created_at DESC);
