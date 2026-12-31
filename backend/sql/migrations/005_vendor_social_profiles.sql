ALTER TABLE vendor_profiles
  ADD COLUMN IF NOT EXISTS description TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS location TEXT NOT NULL DEFAULT '';

ALTER TABLE vendor_follows
  ADD COLUMN IF NOT EXISTS user_id UUID REFERENCES users(id) ON DELETE CASCADE;

CREATE UNIQUE INDEX IF NOT EXISTS vendor_follows_user_unique_idx
  ON vendor_follows (vendor_id, user_id) WHERE user_id IS NOT NULL;

ALTER TABLE reel_likes
  ADD COLUMN IF NOT EXISTS user_id UUID REFERENCES users(id) ON DELETE CASCADE;

CREATE UNIQUE INDEX IF NOT EXISTS reel_likes_user_unique_idx
  ON reel_likes (reel_id, user_id) WHERE user_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS vendor_photo_posts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  vendor_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  product_id INTEGER REFERENCES products(id) ON DELETE SET NULL,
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

CREATE INDEX IF NOT EXISTS vendor_photo_posts_public_idx
  ON vendor_photo_posts (vendor_id, created_at DESC)
  WHERE status = 'approved';

CREATE TABLE IF NOT EXISTS vendor_photo_moderation_events (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  photo_id UUID NOT NULL REFERENCES vendor_photo_posts(id) ON DELETE CASCADE,
  moderator_id UUID REFERENCES users(id) ON DELETE SET NULL,
  previous_status TEXT NOT NULL,
  new_status TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '' CHECK (char_length(note) <= 500),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS vendor_photo_likes (
  post_id UUID NOT NULL REFERENCES vendor_photo_posts(id) ON DELETE CASCADE,
  store_key UUID NOT NULL,
  user_id UUID REFERENCES users(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (post_id, store_key)
);

CREATE UNIQUE INDEX IF NOT EXISTS vendor_photo_likes_user_unique_idx
  ON vendor_photo_likes (post_id, user_id) WHERE user_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS vendor_photo_comments (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  post_id UUID NOT NULL REFERENCES vendor_photo_posts(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  body TEXT NOT NULL CHECK (char_length(body) BETWEEN 1 AND 1000),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  deleted_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS vendor_photo_comments_feed_idx
  ON vendor_photo_comments (post_id, created_at) WHERE deleted_at IS NULL;

CREATE TABLE IF NOT EXISTS vendor_conversations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  vendor_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (customer_id, vendor_id),
  CHECK (customer_id <> vendor_id)
);

CREATE INDEX IF NOT EXISTS vendor_conversations_vendor_updated_idx
  ON vendor_conversations (vendor_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS vendor_conversations_customer_updated_idx
  ON vendor_conversations (customer_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS vendor_messages (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  conversation_id UUID NOT NULL REFERENCES vendor_conversations(id) ON DELETE CASCADE,
  sender_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  body TEXT NOT NULL CHECK (char_length(body) BETWEEN 1 AND 4000),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  read_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS vendor_messages_conversation_idx
  ON vendor_messages (conversation_id, created_at, id);

CREATE TABLE IF NOT EXISTS vendor_notifications (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  recipient_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  actor_id UUID REFERENCES users(id) ON DELETE SET NULL,
  event_type TEXT NOT NULL
    CHECK (event_type IN ('follow', 'reel_like', 'reel_comment', 'photo_like', 'photo_comment', 'message')),
  entity_id UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  read_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS vendor_notifications_inbox_idx
  ON vendor_notifications (recipient_id, created_at DESC);
