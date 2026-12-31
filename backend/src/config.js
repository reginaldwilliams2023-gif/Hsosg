import 'dotenv/config';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

function readInteger(name, fallback, minimum, maximum) {
  const value = process.env[name];
  if (value === undefined || value === '') return fallback;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < minimum || parsed > maximum) {
    throw new Error(`${name} must be an integer between ${minimum} and ${maximum}.`);
  }
  return parsed;
}

function readBoolean(name, fallback) {
  const value = process.env[name];
  if (value === undefined || value === '') return fallback;
  if (value !== 'true' && value !== 'false') {
    throw new Error(`${name} must be either true or false.`);
  }
  return value === 'true';
}

const nodeEnv = process.env.NODE_ENV || 'development';
const sessionSecret = process.env.SESSION_SECRET || '';
const supabaseUrl = process.env.SUPABASE_URL || 'https://littulxxizdayalggumy.supabase.co';
const supabasePublishableKey = process.env.SUPABASE_PUBLISHABLE_KEY || '';
const supabaseSecretKey = process.env.SUPABASE_SECRET_KEY || '';
const googleMapsApiKey = process.env.GOOGLE_MAPS_API_KEY || '';
const paystackSecretKey = process.env.PAYSTACK_SECRET_KEY || '';
const paystackPublicKey = process.env.PAYSTACK_PUBLIC_KEY || '';
const vendorSettlementDays = readInteger('VENDOR_SETTLEMENT_DAYS', 7, 0, 90);
const vendorPlatformFeeBps = readInteger('VENDOR_PLATFORM_FEE_BPS', 0, 0, 5000);
const emailProvider = process.env.EMAIL_PROVIDER || 'none';
const supportedEmailProviders = ['none', 'smtp', 'resend', 'postmark'];
const publicAppUrl = process.env.PUBLIC_APP_URL || 'http://localhost:3000';
const reelStorageDriver = process.env.REEL_STORAGE_DRIVER || (nodeEnv === 'production' ? 'disabled' : 'local');
if (!['disabled', 'local'].includes(reelStorageDriver)) {
  throw new Error('REEL_STORAGE_DRIVER must be either disabled or local.');
}
if (nodeEnv === 'production' && reelStorageDriver === 'local') {
  throw new Error('Local Reel storage is for development only; configure a production media provider.');
}

if (nodeEnv === 'production' && sessionSecret.length < 32) {
  throw new Error('SESSION_SECRET must be at least 32 characters in production.');
}

if (nodeEnv !== 'production' && sessionSecret.length < 32) {
  console.warn('SESSION_SECRET is unset or short; using a development-only secret.');
}

let parsedSupabaseUrl;
try {
  parsedSupabaseUrl = new URL(supabaseUrl);
} catch {
  throw new Error('SUPABASE_URL must be an absolute HTTPS URL.');
}
if (parsedSupabaseUrl.protocol !== 'https:'
  || parsedSupabaseUrl.username
  || parsedSupabaseUrl.password
  || parsedSupabaseUrl.pathname !== '/') {
  throw new Error('SUPABASE_URL must be a clean HTTPS URL.');
}
if (supabaseSecretKey && !supabaseSecretKey.startsWith('sb_secret_')) {
  throw new Error('SUPABASE_SECRET_KEY must be a Supabase secret key.');
}

if (!supportedEmailProviders.includes(emailProvider)) {
  throw new Error(`EMAIL_PROVIDER must be one of: ${supportedEmailProviders.join(', ')}.`);
}

let parsedPublicAppUrl;
try {
  parsedPublicAppUrl = new URL(publicAppUrl);
} catch {
  throw new Error('PUBLIC_APP_URL must be an absolute HTTP(S) URL.');
}
if (!['http:', 'https:'].includes(parsedPublicAppUrl.protocol)
  || parsedPublicAppUrl.username
  || parsedPublicAppUrl.password
  || parsedPublicAppUrl.pathname !== '/'
  || parsedPublicAppUrl.search
  || parsedPublicAppUrl.hash
  || (nodeEnv === 'production' && parsedPublicAppUrl.protocol !== 'https:')) {
  throw new Error('PUBLIC_APP_URL must be a clean URL; production URLs must use HTTPS.');
}

const emailFrom = process.env.EMAIL_FROM || '';
const emailFromName = process.env.EMAIL_FROM_NAME || 'Velmora';
if (emailProvider !== 'none'
  && (!emailFrom || /[\r\n]/.test(emailFrom) || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailFrom))) {
  throw new Error('EMAIL_FROM must be a valid sender email when email delivery is enabled.');
}
if (/[\r\n]/.test(emailFromName)) {
  throw new Error('EMAIL_FROM_NAME cannot contain line breaks.');
}

const smtpUser = process.env.SMTP_USER || '';
const smtpPassword = process.env.SMTP_PASSWORD || '';
if (emailProvider === 'smtp') {
  if (!process.env.SMTP_HOST) throw new Error('SMTP_HOST is required when EMAIL_PROVIDER=smtp.');
  if (Boolean(smtpUser) !== Boolean(smtpPassword)) {
    throw new Error('Set both SMTP_USER and SMTP_PASSWORD, or leave both unset.');
  }
}
if (emailProvider === 'resend' && !process.env.RESEND_API_KEY) {
  throw new Error('RESEND_API_KEY is required when EMAIL_PROVIDER=resend.');
}
if (emailProvider === 'postmark' && !process.env.POSTMARK_SERVER_TOKEN) {
  throw new Error('POSTMARK_SERVER_TOKEN is required when EMAIL_PROVIDER=postmark.');
}

export const config = Object.freeze({
  nodeEnv,
  isProduction: nodeEnv === 'production',
  port: readInteger('PORT', 3000, 1, 65535),
  databaseUrl: process.env.DATABASE_URL || '',
  supabaseUrl: parsedSupabaseUrl.origin,
  supabasePublishableKey,
  supabaseSecretKey,
  googleMapsApiKey,
  paystackSecretKey,
  paystackPublicKey,
  vendorSettlementDays,
  vendorPlatformFeeBps,
  sessionSecret: sessionSecret.length >= 32 ? sessionSecret : 'velmora-development-secret-change-before-deploy',
  trustProxy: readInteger('TRUST_PROXY', 0, 0, 10),
  publicAppUrl: parsedPublicAppUrl.origin,
  emailProvider,
  emailFrom,
  emailFromName,
  resendApiKey: process.env.RESEND_API_KEY || '',
  postmarkServerToken: process.env.POSTMARK_SERVER_TOKEN || '',
  smtpHost: process.env.SMTP_HOST || '',
  smtpPort: readInteger('SMTP_PORT', 587, 1, 65535),
  smtpSecure: readBoolean('SMTP_SECURE', false),
  smtpUser,
  smtpPassword,
  reelStorageDriver,
  reelStoragePath: path.resolve(
    process.env.REEL_STORAGE_PATH || fileURLToPath(new URL('../storage/reels/', import.meta.url))
  ),
  vendorPhotoStoragePath: path.resolve(
    process.env.VENDOR_PHOTO_STORAGE_PATH
      || fileURLToPath(new URL('../storage/vendor-photos/', import.meta.url))
  )
});

if (!config.databaseUrl) {
  throw new Error('DATABASE_URL is required. Copy .env.example to .env and configure PostgreSQL.');
}
