CREATE TABLE IF NOT EXISTS reels (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  vendor_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  caption TEXT NOT NULL DEFAULT '' CHECK (char_length(caption) <= 2000),
  media_key TEXT,
  status TEXT NOT NULL DEFAULT 'awaiting_upload'
    CHECK (status IN ('awaiting_upload', 'pending_review', 'approved', 'rejected', 'removed')),
  reviewed_by UUID REFERENCES users(id) ON DELETE SET NULL,
  reviewed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (
    (status = 'awaiting_upload' AND media_key IS NULL)
    OR (status IN ('pending_review', 'approved', 'rejected') AND media_key IS NOT NULL)
    OR status = 'removed'
  )
);

CREATE INDEX IF NOT EXISTS reels_public_feed_idx
  ON reels (created_at DESC, id DESC) WHERE status = 'approved';
CREATE INDEX IF NOT EXISTS reels_vendor_created_idx
  ON reels (vendor_id, created_at DESC);

CREATE TABLE IF NOT EXISTS reel_products (
  reel_id UUID NOT NULL REFERENCES reels(id) ON DELETE CASCADE,
  product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE RESTRICT,
  position SMALLINT NOT NULL CHECK (position BETWEEN 0 AND 4),
  PRIMARY KEY (reel_id, product_id),
  UNIQUE (reel_id, position)
);

CREATE TABLE IF NOT EXISTS reel_likes (
  reel_id UUID NOT NULL REFERENCES reels(id) ON DELETE CASCADE,
  store_key UUID NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (reel_id, store_key)
);

CREATE TABLE IF NOT EXISTS reel_saves (
  reel_id UUID NOT NULL REFERENCES reels(id) ON DELETE CASCADE,
  store_key UUID NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (reel_id, store_key)
);

CREATE TABLE IF NOT EXISTS vendor_follows (
  vendor_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  store_key UUID NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (vendor_id, store_key)
);

CREATE TABLE IF NOT EXISTS reel_comments (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  reel_id UUID NOT NULL REFERENCES reels(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  body TEXT NOT NULL CHECK (char_length(body) BETWEEN 1 AND 1000),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  deleted_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS reel_comments_feed_idx
  ON reel_comments (reel_id, created_at) WHERE deleted_at IS NULL;

CREATE TABLE IF NOT EXISTS reel_reports (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  reel_id UUID NOT NULL REFERENCES reels(id) ON DELETE CASCADE,
  reporter_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  reason TEXT NOT NULL CHECK (reason IN ('spam', 'misleading', 'unsafe', 'copyright', 'other')),
  details TEXT NOT NULL DEFAULT '' CHECK (char_length(details) <= 500),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'dismissed', 'actioned')),
  reviewed_by UUID REFERENCES users(id) ON DELETE SET NULL,
  reviewed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (reel_id, reporter_id)
);

CREATE INDEX IF NOT EXISTS reel_reports_pending_idx
  ON reel_reports (created_at) WHERE status = 'pending';

CREATE TABLE IF NOT EXISTS reel_moderation_events (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  reel_id UUID NOT NULL REFERENCES reels(id) ON DELETE CASCADE,
  moderator_id UUID REFERENCES users(id) ON DELETE SET NULL,
  previous_status TEXT NOT NULL,
  new_status TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '' CHECK (char_length(note) <= 500),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
