# Velmora

Velmora is a static storefront using Supabase Auth for account sign-in and
Supabase PostgreSQL with Row Level Security for profiles, vendor applications,
and saved products. The optional Node.js and PostgreSQL API provides the
catalogue, cart, order history, pending-payment orders, vendor tools, and admin
review queues. The Express API verifies Supabase access tokens and authorizes
customer, approved-vendor, and administrator operations against server-side
account records. Payment processing, shipment tracking, and vendor analytics
are not configured.

## Requirements

- Node.js 20 or later
- PostgreSQL 14 or later

## Local setup

1. Create a PostgreSQL database and user.
2. Copy `.env.example` to `.env` and set `DATABASE_URL`.
3. Replace `SESSION_SECRET` with a randomly generated secret of at least 32 characters.
4. Install dependencies with `npm install`.
5. Create/update the schema and seed missing sample catalog entries with `npm run db:setup`.
6. Start the site and API with `npm start`, then open `http://localhost:3000`.

`db:setup` applies the idempotent baseline schema and any unapplied numbered SQL
migrations in `backend/sql/migrations`. Sample rows are inserted only when their
IDs are unused; rerunning setup will not overwrite catalog edits. Back up the
database before applying schema changes.

The Supabase project URL and publishable key are in `supabase-config.js`; the
publishable key is intended for browser use. Never place a Supabase secret or
service-role key in frontend code. Supabase Auth email confirmation is enabled.
The Express API verifies Supabase access tokens and reads the authenticated
user's profile and vendor application through Supabase Row Level Security.
Approved vendors and administrators can use the existing legacy PostgreSQL
commerce tables through this compatibility bridge; privileged role claims come
from the Supabase `profiles.account_role` and
`vendor_applications.status` records, not from browser state.
The optional `GET /api/supabase/health` endpoint checks Supabase connectivity
from the Express server using `SUPABASE_SECRET_KEY`; set it only in the ignored
local `.env` file or the hosting platform's secret manager. This key bypasses
Row Level Security and is used only by the server-side health check. The
storefront continues to use its publishable key and user-scoped RLS policies.
Auth links return to the current storefront page, so local development at
`http://127.0.0.1:5500/index.html` returns there rather than to the optional
Node server on port 3000. In Supabase Dashboard, set Authentication > URL
Configuration > Site URL to the canonical storefront URL and add
`http://127.0.0.1:5500/**` under Redirect URLs for local development. If you
also use `http://localhost:5500`, allowlist `http://localhost:5500/**` as a
separate URL. If you use the included Express server, also allowlist
`http://localhost:3000/**` (and `http://127.0.0.1:3000/**` if you use that
host). Open the storefront through one of these HTTP URLs, not `file://`, so
email verification links return to a running page. Add the deployed HTTPS
storefront URL and its needed paths before production use. Configure Supabase
SMTP for reliable production verification and recovery email delivery. The
account tables and RLS policies are defined in
`backend/sql/supabase/001_accounts.sql`.
That migration has been applied to the Velmora Supabase project; it is separate
from `npm run db:setup`, which configures the legacy commerce database.

The `EMAIL_PROVIDER` settings in `.env.example` apply only to the legacy
Express authentication endpoints; the storefront account UI does not use them.

`npm run dev` starts the API in Node's watch mode. `npm test` runs the password/security, migration-runner, vendor-input, Reel
and photo validation, and email-provider adapter tests.

Approved vendors can submit short product videos (MP4 or WebM, up to 25 MB)
tagged to their own active listings. The local storage driver is for
development only; uploads are private until an administrator approves the
video. This MVP validates container signatures but does not transcode or scan
media, and does not enforce clip duration. Production uploads stay disabled
until a managed media provider and its processing/safety controls are
configured. Local Reel and photo files are ignored by Git.

Approved vendor profiles also support editable descriptions and locations,
approved photo posts with optional product tags, follows, and customer/vendor
conversations and notifications. Photo uploads accept JPEG, PNG, and WebP up
to 10 MB; submitted photos stay private until an administrator approves them.
Vendor social records live in the legacy PostgreSQL database and are accessed
through Express routes that verify Supabase or legacy sessions and enforce
ownership/participant checks server-side. Do not expose these tables directly
to browser clients. Photo files, like Reel files, use local development
storage only; configure a managed media provider and image safety/processing
controls before production uploads.
The local photo directory can be changed with `VENDOR_PHOTO_STORAGE_PATH`.

## API overview

Legacy Express API writes require a session CSRF token from `GET /api/auth/csrf`
in the `X-CSRF-Token` request header. The browser account UI authenticates
directly with Supabase Auth and does not use the legacy Express auth endpoints.

- `GET /api/health`
- `GET /api/supabase/health` (server-side Supabase connectivity check)
- `GET /api/products?search=...&category=...&sort=featured|price-asc|price-desc|rating`
- `GET /api/products/:id`
- `GET /api/auth/csrf` (legacy API write protection)
- `GET /api/admin/vendors?status=pending_review` and
  `PATCH /api/admin/vendors/:vendorId` (requires an administrator account)
- `GET /api/vendor/products`, `POST /api/vendor/products`,
  `PATCH /api/vendor/products/:productId`,
  `DELETE /api/vendor/products/:productId` (approved vendors only)
- `GET /api/vendors/:vendorId`,
  `GET /api/vendors/:vendorId/photos`, and
  `GET /api/vendors/:vendorId/reels` (approved public content)
- `GET|PATCH /api/vendor/profile`, `GET|POST /api/vendor/photos`,
  `PUT /api/vendor/photos/:photoId/media`,
  `DELETE /api/vendor/photos/:photoId` (approved vendors only)
- `GET /api/social/inbox`, `POST /api/social/conversations`,
  `GET /api/social/conversations/:conversationId`,
  `POST /api/social/conversations/:conversationId/messages`,
  `GET /api/social/notifications`,
  `PATCH /api/social/notifications/:notificationId/read`, and
  `PATCH /api/social/notifications/read-all`
- `GET /api/admin/vendor-photos`, `GET /api/admin/vendor-photos/:photoId/media`,
  `PATCH /api/admin/vendor-photos/:photoId` (administrator photo moderation)
- `GET /api/reels`, `GET /api/reels/:reelId/comments`,
  `POST /api/reels/:reelId/like`, `PUT /api/reels/:reelId/save`,
  `POST /api/reels/:reelId/comments`, `POST /api/reels/:reelId/reports`
- `POST /api/reels/vendor`, `PUT /api/reels/vendor/:reelId/media`,
  `GET /api/reels/vendor/mine`, `DELETE /api/reels/vendor/:reelId`
- `GET /api/admin/reels`, `PATCH /api/admin/reels/:reelId`,
  `GET /api/admin/reel-reports`, `PATCH /api/admin/reel-reports/:reportId`
- `GET /api/cart`, `POST /api/cart/items`, `PATCH /api/cart/items/:productId`,
  `DELETE /api/cart/items/:productId`
- `GET /api/wishlist`, `PUT /api/wishlist/items/:productId`,
  `DELETE /api/wishlist/items/:productId`
- `POST /api/orders` (requires sign-in; creates `pending_payment` only)
- `GET /api/orders` (requires sign-in)
- `GET|POST /api/ads/campaigns` and `PATCH /api/ads/campaigns/:campaignId`
  (approved vendors only)
- `GET /api/ads/sponsored`
- `GET|PATCH /api/ads/admin/campaigns` (administrators only)
- `GET /api/tracking/:orderId` (customer or participating vendor)
- `POST /api/tracking/:orderId/location` and
  `PATCH /api/tracking/:orderId/route` (approved vendors only)
- `POST /api/ads/campaigns/:campaignId/events` (records real platform events)

Shopping state is assigned a random server-side session key. PostgreSQL stores
sessions, carts, wishlists, users, vendor profiles, one-time password reset
token hashes, product records, Reel metadata and interactions, inventory
reservations, moderation events, and order snapshots. Newly listed vendor
products require an administrator-approved vendor and a nonnegative stock count. Stock is reserved when an order
is created and returned if its pending-payment reservation expires after 30
minutes. The existing seed products have no asserted stock count and remain
explicitly demonstration catalog entries.

To provision an administrator, first create the account normally, then use a
trusted database administrator connection to set `is_admin = TRUE` for that
account's exact email. Do not expose an administrator-promotion endpoint or
grant ordinary application users permission to change this flag.

## Production integration still required

Velmora Wallet is exclusively a vendor wallet. Apply
`008_vendor_wallet_ledger.sql` with `npm run db:setup`.
Set `PAYSTACK_SECRET_KEY` and `PAYSTACK_PUBLIC_KEY`, set
`VENDOR_SETTLEMENT_DAYS` and `VENDOR_PLATFORM_FEE_BPS`, then configure the
Paystack signed webhook URL as `/api/wallet/webhook`. The server verifies
bank accounts and payouts, uses idempotent double-entry ledger postings,
holds sale earnings pending until delivery and settlement conditions,
supports verified withdrawals and campaign spending, and returns downloadable
transaction records. Velmora never stores raw vendor card or bank details.

`REEL_STORAGE_DRIVER=local` is rejected in production. Production Reel uploads
are disabled until a storage/video provider is chosen, credentials are
configured server-side, and encoding, duration, content-safety, retention, and
cost controls are verified. The local upload implementation is not a
production-scale media service.

The included catalogue is demonstration data. Before launch, supply real product
content, inventory and seller policies, configure transactional email, choose
shipping/tax providers, and add operational monitoring.
The `/advertising.html` workspace creates database-backed campaigns,
pending transactions and server-calculated date-range reports. It does not
collect money or fabricate campaign metrics; connect a verified payment
provider and signed attribution/purchase webhooks before launch.
Apply `006_ads_and_live_tracking.sql` and `007_operational_tracking_ads.sql`
with `npm run db:setup`.
The `/tracking.html` workspace uses Google Maps JavaScript API when
`GOOGLE_MAPS_API_KEY` is configured, including satellite view and Directions
routing, with a Leaflet/OpenStreetMap fallback for unconfigured development
deployments. Restrict the browser key by exact HTTP referrer and enable only
Maps JavaScript, Places/Geocoding and Directions as needed. Rider GPS updates
require an authorized browser and HTTPS.
Deploy behind HTTPS; set `NODE_ENV=production`, a secure `DATABASE_URL`, a
strong `SESSION_SECRET`, and the correct `TRUST_PROXY` value for the hosting
platform. Configure and verify transactional email delivery before advertising
password recovery. The default session cookie is Secure only in production.

Currency conversions in the existing browser UI remain approximate display
estimates. Orders are denominated in NGN and use server-side database prices;
client-submitted prices are not trusted.
