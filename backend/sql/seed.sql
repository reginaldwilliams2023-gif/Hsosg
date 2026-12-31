INSERT INTO products
  (id, slug, name, category, description, price_ngn, compare_at_ngn, rating, badge, accent)
VALUES
  (1, 'nebula-pro-headphones', 'Nebula Pro Headphones', 'Electronics',
   'Immersive over-ear sound, soft memory-foam cushions and all-day wireless comfort.',
   249000, 320000, 4.9, 'Best Seller', '#00e5a8'),
  (2, 'aether-smartwatch', 'Aether Smartwatch', 'Electronics',
   'A refined everyday smartwatch with wellness tracking and a bright, always-ready display.',
   189000, 240000, 4.8, 'New', '#00d9ff'),
  (3, 'luma-street-jacket', 'Luma Street Jacket', 'Fashion',
   'A versatile streetwear layer with a clean silhouette and thoughtful everyday details.',
   98000, 150000, 4.7, 'Trending', '#a66bff'),
  (4, 'nova-skin-ritual-set', 'Nova Skin Ritual Set', 'Beauty',
   'A considered skincare set for a simple, soothing daily self-care ritual.',
   76000, 98000, 4.9, 'Editor Pick', '#ff4fd8'),
  (5, 'orbit-desk-lamp', 'Orbit Desk Lamp', 'Home',
   'Sculptural ambient lighting that brings a warm glow to your desk or bedside.',
   64000, 86000, 4.6, 'Limited', '#f5d58a'),
  (6, 'pulse-gaming-console', 'Pulse Gaming Console', 'Gaming',
   'A compact console concept for responsive play, shared sessions and big-screen nights.',
   420000, 510000, 4.9, 'Hot Drop', '#4285ff'),
  (7, 'drift-travel-bottle', 'Drift Travel Bottle', 'Lifestyle',
   'A lightweight, reusable bottle designed to keep hydration close wherever you go.',
   29000, 42000, 4.5, 'Daily Essential', '#b8ff5c'),
  (8, 'celeste-studio-speaker', 'Celeste Studio Speaker', 'Electronics',
   'Room-filling sound in a minimal studio-inspired form, made for music and everyday listening.',
   144000, 188000, 4.8, 'Popular', '#00d9ff')
ON CONFLICT (id) DO NOTHING;
