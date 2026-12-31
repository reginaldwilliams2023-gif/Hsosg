import test from 'node:test';
import assert from 'node:assert/strict';
import {
  checkSupabaseConnection,
  getSupabaseAccountMetadata,
  verifySupabaseAccessToken
} from '../src/supabase.js';

const config = {
  url: 'https://project.supabase.co',
  secretKey: 'sb_secret_test-only'
};

test('Supabase connectivity check sends a server-side health request', async () => {
  let request;
  const result = await checkSupabaseConnection(config, {
    fetchImpl: async (url, options) => {
      request = { url: String(url), options };
      return { ok: true, status: 200 };
    }
  });

  assert.equal(result.status, 'connected');
  assert.equal(request.url, 'https://project.supabase.co/auth/v1/health');
  assert.equal(request.options.method, 'GET');
  assert.equal(request.options.headers.apikey, config.secretKey);
  assert.equal(request.options.headers.accept, 'application/json');
  assert.ok(request.options.signal instanceof AbortSignal);
  assert.equal(JSON.stringify(result).includes(config.secretKey), false);
});

test('Supabase connectivity check skips requests when no secret is configured', async () => {
  let requested = false;
  const result = await checkSupabaseConnection({ ...config, secretKey: '' }, {
    fetchImpl: async () => {
      requested = true;
      return { ok: true, status: 200 };
    }
  });

  assert.deepEqual(result, { status: 'not_configured' });
  assert.equal(requested, false);
});

test('Supabase connectivity check classifies rejected credentials and rate limits', async () => {
  const unauthorized = await checkSupabaseConnection(config, {
    fetchImpl: async () => ({ ok: false, status: 401 })
  });
  const rateLimited = await checkSupabaseConnection(config, {
    fetchImpl: async () => ({ ok: false, status: 429 })
  });

  assert.deepEqual(unauthorized, { status: 'invalid_credentials' });
  assert.deepEqual(rateLimited, { status: 'rate_limited' });
});

test('Supabase connectivity check handles upstream and network failures safely', async () => {
  const upstreamError = await checkSupabaseConnection(config, {
    fetchImpl: async () => ({ ok: false, status: 503 })
  });
  const networkError = await checkSupabaseConnection(config, {
    fetchImpl: async () => {
      throw new Error(`failed with ${config.secretKey}`);
    }
  });

  assert.deepEqual(upstreamError, { status: 'unavailable' });
  assert.deepEqual(networkError, { status: 'unavailable' });
  assert.equal(JSON.stringify(networkError).includes(config.secretKey), false);
});

test('Supabase access token verification asks Auth for the user identity', async () => {
  let request;
  const result = await verifySupabaseAccessToken({
    url: config.url,
    publishableKey: 'sb_publishable_test-only',
    accessToken: 'user-access-token'
  }, {
    fetchImpl: async (url, options) => {
      request = { url: String(url), options };
      return {
        ok: true,
        status: 200,
        async json() {
          return {
            id: '16f6c2b1-19cc-4ce4-8b9e-237d70b538a0',
            email: 'customer@example.com',
            role: 'authenticated'
          };
        }
      };
    }
  });

  assert.equal(result.status, 'verified');
  assert.deepEqual(result.user, {
    id: '16f6c2b1-19cc-4ce4-8b9e-237d70b538a0',
    email: 'customer@example.com'
  });
  assert.equal(request.url, 'https://project.supabase.co/auth/v1/user');
  assert.equal(request.options.headers.apikey, 'sb_publishable_test-only');
  assert.equal(request.options.headers.authorization, 'Bearer user-access-token');
});

test('Supabase access token verification rejects invalid responses and hides upstream details', async () => {
  const invalidToken = await verifySupabaseAccessToken({
    url: config.url,
    publishableKey: 'sb_publishable_test-only',
    accessToken: 'bad-token'
  }, {
    fetchImpl: async () => ({ ok: false, status: 401 })
  });
  const invalidResponse = await verifySupabaseAccessToken({
    url: config.url,
    publishableKey: 'sb_publishable_test-only',
    accessToken: 'user-access-token'
  }, {
    fetchImpl: async () => ({ ok: true, status: 200, async json() { return { id: 'not-a-uuid' }; } })
  });
  const unavailable = await verifySupabaseAccessToken({
    url: config.url,
    publishableKey: 'sb_publishable_test-only',
    accessToken: 'user-access-token'
  }, {
    fetchImpl: async () => { throw new Error('upstream detail'); }
  });

  assert.deepEqual(invalidToken, { status: 'invalid_token' });
  assert.deepEqual(invalidResponse, { status: 'invalid_response' });
  assert.deepEqual(unavailable, { status: 'unavailable' });
});

test('Supabase account metadata returns profile and vendor role data', async () => {
  let requests = [];
  const result = await getSupabaseAccountMetadata({
    url: config.url,
    publishableKey: 'sb_publishable_test-only',
    accessToken: 'user-access-token',
    userId: '16f6c2b1-19cc-4ce4-8b9e-237d70b538a0'
  }, {
    fetchImpl: async (url, options) => {
      requests.push({ url: String(url), options });
      const isProfile = String(url).includes('/rest/v1/profiles');
      return {
        ok: true,
        status: 200,
        async json() {
          return isProfile
            ? [{ display_name: 'Velmora Vendor', account_role: 'vendor' }]
            : [{ business_name: 'Velmora Studio', status: 'approved' }];
        }
      };
    }
  });

  assert.equal(result.status, 'verified');
  assert.equal(result.accountRole, 'vendor');
  assert.equal(result.businessName, 'Velmora Studio');
  assert.equal(result.vendorStatus, 'approved');
  assert.equal(requests.length, 2);
  assert.ok(requests.every((request) =>
    request.options.headers.apikey === 'sb_publishable_test-only'
    && request.options.headers.authorization === 'Bearer user-access-token'
  ));
});