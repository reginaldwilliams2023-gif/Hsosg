export async function checkSupabaseConnection(
  { url, secretKey },
  { fetchImpl = fetch, timeoutMs = 5000 } = {}
) {
  if (!secretKey) return { status: 'not_configured' };

  let response;
  try {
    response = await fetchImpl(new URL('/auth/v1/health', url), {
      method: 'GET',
      headers: {
        apikey: secretKey,
        accept: 'application/json'
      },
      signal: AbortSignal.timeout(timeoutMs)
    });
  } catch {
    return { status: 'unavailable' };
  }

  if (response.ok) return { status: 'connected' };
  if (response.status === 401 || response.status === 403) {
    return { status: 'invalid_credentials' };
  }
  if (response.status === 429) return { status: 'rate_limited' };
  return { status: 'unavailable' };
}

export async function verifySupabaseAccessToken(
  { url, publishableKey, accessToken },
  { fetchImpl = fetch, timeoutMs = 5000 } = {}
) {
  if (!publishableKey) return { status: 'not_configured' };
  if (typeof accessToken !== 'string' || !accessToken) return { status: 'invalid_token' };

  let response;
  try {
    response = await fetchImpl(new URL('/auth/v1/user', url), {
      method: 'GET',
      headers: {
        apikey: publishableKey,
        authorization: `Bearer ${accessToken}`,
        accept: 'application/json'
      },
      signal: AbortSignal.timeout(timeoutMs)
    });
  } catch {
    return { status: 'unavailable' };
  }

  if (response.status === 401 || response.status === 403) return { status: 'invalid_token' };
  if (response.status === 429) return { status: 'rate_limited' };
  if (!response.ok) return { status: 'unavailable' };

  try {
    const user = await response.json();
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(user.id)
      || typeof user.email !== 'string') {
      return { status: 'invalid_response' };
    }
    return {
      status: 'verified',
      user: { id: user.id, email: user.email }
    };
  } catch {
    return { status: 'invalid_response' };
  }
}

export async function getSupabaseAccountMetadata(
  { url, publishableKey, accessToken, userId },
  { fetchImpl = fetch, timeoutMs = 5000 } = {}
) {
  if (!publishableKey) return { status: 'not_configured' };
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(userId)) {
    return { status: 'invalid_response' };
  }

  const authorization = `Bearer ${accessToken}`;
  const headers = {
    apikey: publishableKey,
    authorization,
    accept: 'application/json'
  };
  const profileUrl = new URL('/rest/v1/profiles', url);
  profileUrl.searchParams.set('id', `eq.${userId}`);
  profileUrl.searchParams.set('select', 'display_name,account_role');
  profileUrl.searchParams.set('limit', '1');

  const applicationUrl = new URL('/rest/v1/vendor_applications', url);
  applicationUrl.searchParams.set('user_id', `eq.${userId}`);
  applicationUrl.searchParams.set('select', 'business_name,status');
  applicationUrl.searchParams.set('limit', '1');

  try {
    const [profileResponse, applicationResponse] = await Promise.all([
      fetchImpl(profileUrl, { method: 'GET', headers, signal: AbortSignal.timeout(timeoutMs) }),
      fetchImpl(applicationUrl, { method: 'GET', headers, signal: AbortSignal.timeout(timeoutMs) })
    ]);
    if (profileResponse.status === 401 || profileResponse.status === 403
      || applicationResponse.status === 401 || applicationResponse.status === 403) {
      return { status: 'invalid_token' };
    }
    if (!profileResponse.ok || !applicationResponse.ok) {
      if (profileResponse.status === 429 || applicationResponse.status === 429) {
        return { status: 'rate_limited' };
      }
      return { status: 'unavailable' };
    }

    const [profiles, applications] = await Promise.all([
      profileResponse.json(),
      applicationResponse.json()
    ]);
    if (!Array.isArray(profiles) || !Array.isArray(applications)) {
      return { status: 'invalid_response' };
    }
    const profile = profiles[0];
    if (!profile || typeof profile.account_role !== 'string') {
      return { status: 'invalid_response' };
    }
    const application = applications[0];
    return {
      status: 'verified',
      accountRole: ['customer', 'vendor', 'admin'].includes(profile.account_role)
        ? profile.account_role
        : 'customer',
      displayName: typeof profile.display_name === 'string' ? profile.display_name : '',
      businessName: application && typeof application.business_name === 'string'
        ? application.business_name
        : '',
      vendorStatus: application && typeof application.status === 'string'
        ? application.status
        : ''
    };
  } catch {
    return { status: 'unavailable' };
  }
}