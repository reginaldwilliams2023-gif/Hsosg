import 'dotenv/config';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import connectPgSimple from 'connect-pg-simple';
import express from 'express';
import session from 'express-session';
import { rateLimit } from 'express-rate-limit';
import helmet from 'helmet';
import { asyncRoute } from './async-route.js';
import { config } from './config.js';
import { pool } from './db.js';
import { startInventoryCleanup } from './inventory.js';
import { checkSupabaseConnection } from './supabase.js';
import { attachStoreKey } from './store-session.js';
import authRoutes from './routes/auth.js';
import adminRoutes from './routes/admin.js';
import productRoutes from './routes/products.js';
import reelRoutes from './routes/reels.js';
import shoppingRoutes from './routes/shopping.js';
import vendorsRoutes from './routes/vendors.js';
import vendorRoutes from './routes/vendor.js';
import socialRoutes from './routes/social.js';
import adsRoutes from './routes/ads.js';
import trackingRoutes from './routes/tracking.js';
import walletRoutes, {
  handlePaystackWebhook,
  settleVendorPendingEarnings
} from './routes/wallet.js';

const projectRoot = fileURLToPath(new URL('../../', import.meta.url));
const app = express();
const PgSessionStore = connectPgSimple(session);
const inventoryCleanup = startInventoryCleanup();

app.disable('x-powered-by');
app.use((request, response, next) => {
  const origin = request.headers.origin;
  const allowedOrigins = new Set([
    'http://localhost:3000',
    'http://127.0.0.1:3000',
    'http://localhost:5500',
    'http://127.0.0.1:5500',
    'http://localhost:4173',
    'http://127.0.0.1:4173'
  ]);
  if (origin && allowedOrigins.has(origin)) {
    response.setHeader('Access-Control-Allow-Origin', origin);
    response.setHeader('Access-Control-Allow-Credentials', 'true');
    response.setHeader('Vary', 'Origin');
  }
  if (request.method === 'OPTIONS') {
    response.setHeader('Access-Control-Allow-Methods', 'GET,HEAD,POST,PUT,PATCH,DELETE,OPTIONS');
    response.setHeader('Access-Control-Allow-Headers', 'Accept,Authorization,Content-Type,X-CSRF-Token');
    response.status(204).end();
    return;
  }
  next();
});
if (config.trustProxy > 0) app.set('trust proxy', config.trustProxy);

app.post('/api/wallet/webhook',
  express.raw({ type: 'application/json', limit: '64kb' }),
  asyncRoute(handlePaystackWebhook));

app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      baseUri: ["'self'"],
      connectSrc: [
        "'self'",
        'https://esm.sh',
        'https://maps.googleapis.com',
        'https://*.googleapis.com',
        'https://router.project-osrm.org',
        'https://littulxxizdayalggumy.supabase.co',
        'wss://littulxxizdayalggumy.supabase.co',
        'https://nominatim.openstreetmap.org',
        'https://*.tile.openstreetmap.org'
      ],
      fontSrc: ["'self'", 'https://fonts.gstatic.com'],
      formAction: ["'self'"],
      frameAncestors: ["'none'"],
      imgSrc: ["'self'", 'data:', 'blob:', 'https://*.tile.openstreetmap.org', 'https://maps.gstatic.com', 'https://*.googleapis.com'],
      objectSrc: ["'none'"],
      scriptSrc: ["'self'", 'https://esm.sh', 'https://unpkg.com', 'https://maps.googleapis.com', 'https://*.googleapis.com'],
      styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com', 'https://unpkg.com']
    }
  },
  crossOriginEmbedderPolicy: false,
  referrerPolicy: { policy: 'strict-origin-when-cross-origin' }
}));
app.use(express.json({ limit: '32kb', strict: true }));
app.use((request, response, next) => {
  if (!request.body || typeof request.body !== 'object' || Array.isArray(request.body)) {
    request.body = {};
  }
  next();
});
app.use(session({
  name: 'velmora.sid',
  secret: config.sessionSecret,
  store: new PgSessionStore({
    pool,
    tableName: 'user_sessions',
    createTableIfMissing: false,
    pruneSessionInterval: 15 * 60
  }),
  resave: false,
  saveUninitialized: false,
  rolling: true,
  cookie: {
    httpOnly: true,
    sameSite: 'lax',
    secure: config.isProduction,
    maxAge: 12 * 60 * 60 * 1000,
    path: '/'
  }
}));
app.use(attachStoreKey);

const apiLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 180,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { error: 'Too many requests. Please slow down.' }
});
app.use('/api', apiLimiter);

app.use('/shared', express.static(path.join(projectRoot, 'shared'), {
  fallthrough: true,
  index: false,
  maxAge: config.isProduction ? '1h' : 0
}));

app.get('/api/health', asyncRoute(async (request, response) => {
  await pool.query('SELECT 1');
  response.json({ status: 'ok', database: 'connected' });
}));
app.get('/api/config/public', (request, response) => {
  response.json({
    googleMapsApiKey: config.googleMapsApiKey,
    googleMapsEnabled: Boolean(config.googleMapsApiKey),
    paystackEnabled: Boolean(config.paystackSecretKey && config.paystackPublicKey),
    paystackPublicKey: config.paystackPublicKey
  });
});
app.get('/api/supabase/health', asyncRoute(async (request, response) => {
  const result = await checkSupabaseConnection({
    url: config.supabaseUrl,
    secretKey: config.supabaseSecretKey
  });
  if (result.status === 'connected') {
    response.json({ status: 'ok', provider: 'supabase' });
    return;
  }

  const statusCode = result.status === 'not_configured' || result.status === 'rate_limited'
    ? 503
    : 502;
  response.status(statusCode).json({
    status: 'error',
    provider: 'supabase',
    reason: result.status
  });
}));
app.use('/api/auth', authRoutes);
app.use('/api/admin', adminRoutes);
app.use('/api/vendor', vendorRoutes);
app.use('/api/social', socialRoutes);
app.use('/api/products', productRoutes);
app.use('/api/reels', reelRoutes);
app.use('/api/vendors', vendorsRoutes);
app.use('/api/ads', adsRoutes);
app.use('/api/tracking', trackingRoutes);
app.use('/api/wallet', walletRoutes);
app.use('/api', shoppingRoutes);

const frontendFiles = new Map([
  ['/style.css', 'style.css'],
  ['/storefront.css', 'storefront.css'],
  ['/platform.css', 'platform.css'],
  ['/platform.js', 'platform.js'],
  ['/supabase-config.js', 'supabase-config.js'],
  ['/script.js', 'script.js']
]);

app.get(['/', '/index.html'], (request, response, next) => {
  response.sendFile(path.join(projectRoot, 'index.html'), (error) => {
    if (error) next(error);
  });
});
for (const page of ['advertising.html', 'tracking.html', 'checkout.html', 'wallet.html', 'support.html']) {
  app.get([`/${page}`], (request, response, next) => {
    response.sendFile(path.join(projectRoot, page), (error) => {
      if (error) next(error);
    });
  });
}
for (const [url, filename] of frontendFiles) {
  app.get(url, (request, response, next) => {
    response.sendFile(path.join(projectRoot, filename), (error) => {
      if (error) next(error);
    });
  });
}

app.use((request, response) => {
  response.status(404).json({ error: 'The requested resource was not found.' });
});

app.use((error, request, response, next) => {
  if (response.headersSent) {
    next(error);
    return;
  }

  const status = Number.isInteger(error.status) && error.status >= 400 && error.status < 500
    ? error.status
    : 500;
  if (status >= 500) {
    console.error('Unhandled Velmora API error.', error);
  }
  response.status(status).json({
    error: status === 500 ? 'The server could not complete the request.' : error.message
  });
});

const vendorSettlementInterval = setInterval(() => {
  settleVendorPendingEarnings().catch((error) => {
    console.error('Vendor pending earnings settlement could not run.', error);
  });
}, 60 * 60 * 1000);

const server = await new Promise((resolve, reject) => {
  pool.query('SELECT 1').then(() => {
    const listener = app.listen(config.port, () => resolve(listener));
    listener.once('error', reject);
  }).catch(reject);
});

console.info(`Velmora server listening on port ${config.port} (${config.nodeEnv}).`);

async function shutdown(signal) {
  console.info(`${signal} received; closing Velmora server.`);
  clearInterval(inventoryCleanup);
  clearInterval(vendorSettlementInterval);
  server.close(async (error) => {
    if (error) {
      console.error('HTTP server did not close cleanly.', error);
      process.exitCode = 1;
    }
    try {
      await pool.end();
    } catch (poolError) {
      console.error('PostgreSQL pool did not close cleanly.', poolError);
      process.exitCode = 1;
    }
  });
}

process.once('SIGINT', () => shutdown('SIGINT'));
process.once('SIGTERM', () => shutdown('SIGTERM'));
