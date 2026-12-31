import { safeEqual } from './security.js';
import { pool } from './db.js';
import { config } from './config.js';
import {
  getSupabaseAccountMetadata,
  verifySupabaseAccessToken
} from './supabase.js';

async function getSupabaseAuthorization(request) {
  const authorization = request.get('authorization') || '';
  if (!authorization) return null;
  const match = /^Bearer\s+(.+)$/i.exec(authorization);
  if (!match) return { status: 'invalid_token' };
  const verification = await verifySupabaseAccessToken({
    url: config.supabaseUrl,
    publishableKey: config.supabasePublishableKey,
    accessToken: match[1]
  });
  if (verification.status !== 'verified') return verification;
  const metadata = await getSupabaseAccountMetadata({
    url: config.supabaseUrl,
    publishableKey: config.supabasePublishableKey,
    accessToken: match[1],
    userId: verification.user.id
  });
  if (metadata.status !== 'verified') return metadata;
  return {
    status: 'verified',
    id: verification.user.id,
    email: verification.user.email,
    ...metadata
  };
}

async function ensureLegacyIdentity(identity, accountType = 'customer', isAdmin = false) {
  const displayName = typeof identity.displayName === 'string' && identity.displayName.trim()
    ? identity.displayName.trim().slice(0, 80)
    : 'Velmora member';
  try {
    await pool.query(
      `INSERT INTO users
         (id, email, display_name, password_hash, account_type, is_admin)
       VALUES ($1, $2, $3, '!supabase-auth-only', $4, $5)
       ON CONFLICT (id) DO UPDATE SET
         email = EXCLUDED.email,
         display_name = EXCLUDED.display_name,
         account_type = EXCLUDED.account_type,
         is_admin = users.is_admin OR EXCLUDED.is_admin,
         updated_at = NOW()`,
      [identity.id, identity.email, displayName, accountType, isAdmin]
    );
    return true;
  } catch (error) {
    if (error.code === '23505') return false;
    throw error;
  }
}

export function getRequestActorId(request) {
  return request.supabaseAuth?.id || request.session?.userId || null;
}

export function requireCsrf(request, response, next) {
  const origin = request.get('origin');
  if (origin) {
    let requestOrigin;
    try {
      requestOrigin = new URL(origin).origin;
    } catch {
      response.status(403).json({ error: 'Request origin is not allowed.' });
      return;
    }
    const allowedDevelopmentOrigins = new Set([
      'http://localhost:3000',
      'http://127.0.0.1:3000',
      'http://localhost:5500',
      'http://127.0.0.1:5500'
    ]);
    if (requestOrigin !== `${request.protocol}://${request.get('host')}`
      && !allowedDevelopmentOrigins.has(requestOrigin)) {
      response.status(403).json({ error: 'Request origin is not allowed.' });
      return;
    }
  }

  const suppliedToken = request.get('x-csrf-token') || '';
  const expectedToken = request.session.csrfToken || '';
  if (!expectedToken || !safeEqual(suppliedToken, expectedToken)) {
    response.status(403).json({ error: 'Request verification failed. Refresh and try again.' });
    return;
  }
  next();
}

export async function requireUser(request, response, next) {
  const supabaseAuth = await getSupabaseAuthorization(request);
  if (supabaseAuth?.status === 'verified') {
    try {
      const accountType = supabaseAuth.accountRole === 'vendor' ? 'vendor' : 'customer';
      const ok = await ensureLegacyIdentity(supabaseAuth, accountType);
      if (!ok) {
        response.status(409).json({ error: 'This account conflicts with an existing Velmora identity.' });
        return;
      }
    } catch (error) {
      next(error);
      return;
    }
    request.supabaseAuth = supabaseAuth;
    next();
    return;
  }
  if (request.session.userId) {
    next();
    return;
  }
  if (supabaseAuth && ['invalid_token', 'invalid_response'].includes(supabaseAuth.status)) {
    response.status(401).json({ error: 'Your session is invalid. Sign in again.' });
    return;
  }
  if (supabaseAuth && ['not_configured', 'unavailable', 'rate_limited'].includes(supabaseAuth.status)) {
    response.status(503).json({ error: 'Account authentication is temporarily unavailable.' });
    return;
  }
  response.status(401).json({ error: 'Sign in to continue.' });
}

export function optionalUser(request, response, next) {
  if (!request.get('authorization')) {
    next();
    return;
  }
  return requireUser(request, response, next);
}

export async function requireCustomerAuth(request, response, next) {
  const authorization = request.get('authorization') || '';
  if (authorization) {
    const match = /^Bearer\s+(.+)$/i.exec(authorization);
    if (!match) {
      response.status(401).json({ error: 'Sign in to continue.' });
      return;
    }

    const result = await verifySupabaseAccessToken({
      url: config.supabaseUrl,
      publishableKey: config.supabasePublishableKey,
      accessToken: match[1]
    });
    if (result.status === 'verified') {
      request.customerAuth = { type: 'supabase', id: result.user.id, email: result.user.email };
      next();
      return;
    }
    if (result.status === 'not_configured' || result.status === 'unavailable' || result.status === 'rate_limited') {
      response.status(503).json({ error: 'Customer authentication is temporarily unavailable.' });
      return;
    }
    response.status(401).json({ error: 'Your session is invalid. Sign in again.' });
    return;
  }

  if (request.session.userId) {
    request.customerAuth = { type: 'legacy', id: request.session.userId };
    next();
    return;
  }
  response.status(401).json({ error: 'Sign in to continue.' });
}

export async function requireAdmin(request, response, next) {
  const supabaseAuth = await getSupabaseAuthorization(request);
  if (supabaseAuth?.status === 'verified') {
    if (supabaseAuth.accountRole !== 'admin') {
      response.status(403).json({ error: 'Administrator access is required.' });
      return;
    }
    try {
      const ok = await ensureLegacyIdentity(supabaseAuth, 'customer', true);
      if (!ok) {
        response.status(409).json({ error: 'This account conflicts with an existing Velmora identity.' });
        return;
      }
    } catch (error) {
      next(error);
      return;
    }
    request.supabaseAuth = supabaseAuth;
    next();
    return;
  }
  if (request.session.userId) {
    try {
      const result = await pool.query(
        'SELECT is_admin FROM users WHERE id = $1',
        [request.session.userId]
      );
      if (!result.rowCount || !result.rows[0].is_admin) {
        response.status(403).json({ error: 'Administrator access is required.' });
        return;
      }
      next();
    } catch (error) {
      next(error);
    }
    return;
  }
  if (supabaseAuth && ['invalid_token', 'invalid_response'].includes(supabaseAuth.status)) {
    response.status(401).json({ error: 'Your session is invalid. Sign in again.' });
    return;
  }
  if (supabaseAuth && ['not_configured', 'unavailable', 'rate_limited'].includes(supabaseAuth.status)) {
    response.status(503).json({ error: 'Account authentication is temporarily unavailable.' });
    return;
  }
  response.status(401).json({ error: 'Sign in to continue.' });
}

export async function requireApprovedVendor(request, response, next) {
  const supabaseAuth = await getSupabaseAuthorization(request);
  if (supabaseAuth?.status === 'verified') {
    if (supabaseAuth.accountRole !== 'vendor' || supabaseAuth.vendorStatus !== 'approved') {
      response.status(403).json({ error: 'An approved vendor account is required.' });
      return;
    }
    try {
      const ok = await ensureLegacyIdentity(supabaseAuth, 'vendor');
      if (!ok) {
        response.status(409).json({ error: 'This account conflicts with an existing Velmora identity.' });
        return;
      }
      await pool.query(
        `INSERT INTO vendor_profiles
           (user_id, business_name, status)
         VALUES ($1, $2, 'approved')
         ON CONFLICT (user_id) DO UPDATE SET
           business_name = EXCLUDED.business_name,
           status = 'approved',
           updated_at = NOW()`,
        [supabaseAuth.id, supabaseAuth.businessName || 'Velmora vendor']
      );
    } catch (error) {
      next(error);
      return;
    }
    request.supabaseAuth = supabaseAuth;
    next();
    return;
  }
  if (request.session.userId) {
    try {
      const result = await pool.query(
        `SELECT 1 FROM users u JOIN vendor_profiles v ON v.user_id = u.id
         WHERE u.id = $1 AND u.account_type = 'vendor' AND v.status = 'approved'`,
        [request.session.userId]
      );
      if (!result.rowCount) {
        response.status(403).json({ error: 'An approved vendor account is required.' });
        return;
      }
      next();
    } catch (error) {
      next(error);
    }
    return;
  }
  if (supabaseAuth && ['invalid_token', 'invalid_response'].includes(supabaseAuth.status)) {
    response.status(401).json({ error: 'Your session is invalid. Sign in again.' });
    return;
  }
  if (supabaseAuth && ['not_configured', 'unavailable', 'rate_limited'].includes(supabaseAuth.status)) {
    response.status(503).json({ error: 'Account authentication is temporarily unavailable.' });
    return;
  }
  response.status(401).json({ error: 'Sign in to continue.' });
}

export function validateEmail(value) {
  return typeof value === 'string'
    && value.length <= 254
    && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
}

export function validatePassword(value) {
  return typeof value === 'string' && value.length >= 12 && value.length <= 128;
}

export function validateDisplayName(value) {
  return typeof value === 'string'
    && value.trim().length >= 2
    && value.trim().length <= 80;
}

export function validateBusinessName(value) {
  return typeof value === 'string'
    && value.trim().length >= 2
    && value.trim().length <= 120;
}

export function parseProductId(value) {
  const id = Number(value);
  return Number.isInteger(id) && id > 0 ? id : null;
}
