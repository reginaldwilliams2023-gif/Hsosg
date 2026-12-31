const config = window.VELMORA_SUPABASE_CONFIG || {};
const apiBase = config.apiBaseUrl || 'http://127.0.0.1:3000';
let csrfToken = '';
let supabaseClient = null;
let supabaseSession = null;

function resolveApi(url) {
  return url.startsWith('/api/') ? `${apiBase}${url}` : url;
}

function toast(message) {
  const element = document.getElementById('platformToast');
  if (!element) return;
  element.textContent = message;
  element.classList.add('show');
  window.clearTimeout(toast.timeout);
  toast.timeout = window.setTimeout(() => element.classList.remove('show'), 4000);
}

async function initSupabase() {
  if (!config.url || !config.publishableKey) return;
  try {
    const module = await import('https://esm.sh/@supabase/supabase-js@2');
    supabaseClient = module.createClient(config.url, config.publishableKey, {
      auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true }
    });
    const { data } = await supabaseClient.auth.getSession();
    supabaseSession = data.session;
  } catch (error) {
    console.error('Velmora account session could not be initialized.', error);
  }
}

async function apiRequest(url, options = {}) {
  const method = (options.method || 'GET').toUpperCase();
  const headers = new Headers(options.headers || {});
  headers.set('Accept', 'application/json');
  if (options.body !== undefined) headers.set('Content-Type', 'application/json');
  if (supabaseSession?.access_token) {
    headers.set('Authorization', `Bearer ${supabaseSession.access_token}`);
  }
  if (method !== 'GET' && method !== 'HEAD') {
    if (!csrfToken) {
      const csrfResponse = await fetch(resolveApi('/api/auth/csrf'), { credentials: 'include' });
      const csrf = await csrfResponse.json();
      if (!csrfResponse.ok) throw new Error(csrf.error || 'Secure session could not be prepared.');
      csrfToken = csrf.csrfToken;
    }
    headers.set('X-CSRF-Token', csrfToken);
  }
  const response = await fetch(resolveApi(url), {
    ...options,
    method,
    headers,
    credentials: 'include'
  });
  const data = response.status === 204 ? null : await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(data.error || `Request failed (${response.status}).`);
    error.status = response.status;
    throw error;
  }
  return data;
}

function csv(value) {
  return String(value || '').split(',').map((item) => item.trim()).filter(Boolean);
}

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (character) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[character]));
}

async function initAdvertising() {
  const form = document.getElementById('campaignForm');
  const now = new Date();
  const tomorrow = new Date(now.getTime() + 24 * 60 * 60 * 1000);
  const end = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);
  const toLocalInput = (date) => {
    const offset = date.getTimezoneOffset() * 60000;
    return new Date(date.getTime() - offset).toISOString().slice(0, 16);
  };
  form.elements.startAt.value = toLocalInput(tomorrow);
  form.elements.endAt.value = toLocalInput(end);

  await loadVendorProducts();
  await refreshCampaigns();

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const data = new FormData(form);
    const payload = {
      name: data.get('name'),
      productId: Number(data.get('productId')),
      objective: data.get('objective'),
      audience: data.get('audience'),
      countries: csv(data.get('countries')),
      regions: csv(data.get('regions')),
      interests: csv(data.get('interests')),
      budget: Number(data.get('budget')),
      startAt: data.get('startAt'),
      endAt: data.get('endAt')
    };
    try {
      const result = await apiRequest('/api/ads/campaigns', {
        method: 'POST',
        body: JSON.stringify(payload)
      });
      toast(`Campaign submitted: ${result.campaign.status.replaceAll('_', ' ')}`);
      form.reset();
      await refreshCampaigns();
    } catch (error) {
      toast(error.message);
    }
  });
  document.getElementById('refreshCampaigns').addEventListener('click', refreshCampaigns);
  const analyticsRange = document.getElementById('analyticsRange');
  const today = new Date();
  const monthAgo = new Date(today.getTime() - 30 * 86400000);
  analyticsRange.elements.to.value = today.toISOString().slice(0, 10);
  analyticsRange.elements.from.value = monthAgo.toISOString().slice(0, 10);
  analyticsRange.addEventListener('submit', (event) => {
    event.preventDefault();
    const selected = document.querySelector('[data-campaign-report].active');
    if (selected) loadCampaignAnalytics(selected.dataset.campaignReport);
  });
  await loadAdminCampaigns();
}

async function loadCampaignAnalytics(campaignId) {
  const metrics = document.getElementById('analyticsMetrics');
  const chart = document.getElementById('analyticsChart');
  document.querySelectorAll('[data-campaign-report]').forEach((button) => {
    button.classList.toggle('active', button.dataset.campaignReport === campaignId);
  });
  const range = document.getElementById('analyticsRange');
  const from = range.elements.from.value;
  const to = range.elements.to.value;
  const query = new URLSearchParams();
  if (from) query.set('from', from);
  if (to) query.set('to', `${to}T23:59:59`);
  metrics.textContent = 'Loading verified analytics…';
  try {
    const data = await apiRequest(`/api/ads/campaigns/${campaignId}/analytics?${query}`);
    const formatMoney = (value) => `₦${Number(value).toLocaleString(undefined, { maximumFractionDigits: 0 })}`;
    metrics.innerHTML = `
      <article><span>Impressions</span><strong>${Number(data.totals.impressions).toLocaleString()}</strong></article>
      <article><span>Reach</span><strong>${Number(data.totals.reach).toLocaleString()}</strong></article>
      <article><span>Clicks</span><strong>${Number(data.totals.clicks).toLocaleString()}</strong></article>
      <article><span>Conversions</span><strong>${Number(data.totals.conversions).toLocaleString()}</strong></article>
      <article><span>CTR</span><strong>${(data.metrics.ctr * 100).toFixed(2)}%</strong></article>
      <article><span>Conversion rate</span><strong>${(data.metrics.conversionRate * 100).toFixed(2)}%</strong></article>
      <article><span>Revenue</span><strong>${formatMoney(data.totals.revenue)}</strong></article>
      <article><span>ROAS</span><strong>${data.metrics.roas.toFixed(2)}x</strong></article>`;
    const rows = data.daily || [];
    if (!rows.length) {
      chart.innerHTML = '<p class="platform-note">No recorded events in this date range.</p>';
      return;
    }
    const max = Math.max(1, ...rows.map((row) => Number(row.impressions || 0)));
    chart.innerHTML = `<svg viewBox="0 0 ${Math.max(300, rows.length * 44)} 180" role="img" aria-label="Daily impressions chart">
      ${rows.map((row, index) => {
        const height = Math.round(Number(row.impressions || 0) / max * 140);
        const x = index * 44 + 18;
        return `<rect x="${x}" y="${170 - height}" width="26" height="${height}" rx="5">
          <title>${escapeHtml(String(row.date))}: ${Number(row.impressions).toLocaleString()} impressions</title></rect>
          <text x="${x + 13}" y="178" text-anchor="middle">${escapeHtml(String(row.date).slice(5))}</text>`;
      }).join('')}
    </svg>`;
  } catch (error) {
    metrics.innerHTML = `<p class="platform-note">${escapeHtml(error.message)}</p>`;
    chart.innerHTML = '';
  }
}

async function loadVendorProducts() {
  const select = document.getElementById('campaignProduct');
  try {
    const data = await apiRequest('/api/vendor/products');
    select.innerHTML = '<option value="">Select a published product</option>' + data.products
      .filter((product) => product.active)
      .map((product) => `<option value="${product.id}">${escapeHtml(product.name)}</option>`)
      .join('');
  } catch (error) {
    toast(error.message);
  }
}

async function refreshCampaigns() {
  const list = document.getElementById('campaignList');
  list.textContent = 'Loading campaigns…';
  try {
    const data = await apiRequest('/api/ads/campaigns');
    document.getElementById('campaignCount').textContent = data.campaigns.length;
    if (!data.campaigns.length) {
      list.innerHTML = '<p class="platform-note">No campaigns have been created yet.</p>';
      return;
    }
    list.innerHTML = data.campaigns.map((campaign) => `
      <article class="campaign-card">
        <div>
          <strong>${escapeHtml(campaign.name)}</strong>
          <p>${escapeHtml(campaign.productName)} · ${escapeHtml(campaign.status.replaceAll('_', ' '))}</p>
          <p>Budget: ₦${Number(campaign.budget).toLocaleString()} · Spend: ₦${Number(campaign.spend).toLocaleString()}</p>
          <div class="metric-row">
            <span>${Number(campaign.impressions).toLocaleString()} impressions</span>
            <span>${Number(campaign.reach).toLocaleString()} reach</span>
            <span>${Number(campaign.clicks).toLocaleString()} clicks</span>
            <span>${Number(campaign.conversions).toLocaleString()} conversions</span>
          </div>
        </div>
        <div class="campaign-actions">
          <button class="platform-secondary" type="button" data-campaign-report="${campaign.id}">View report</button>
          ${['draft','pending_payment','rejected'].includes(campaign.status)
            ? `<button class="platform-secondary" type="button" data-campaign-wallet-fund="${campaign.id}" data-campaign-budget="${campaign.budget}">Fund from wallet</button>`
            : ''}
          ${campaign.status === 'active'
            ? `<button class="platform-secondary" type="button" data-campaign-action="pause" data-campaign-id="${campaign.id}">Pause</button>
               <button class="platform-secondary" type="button" data-campaign-action="end" data-campaign-id="${campaign.id}">End</button>`
            : campaign.status === 'paused'
              ? `<button class="platform-secondary" type="button" data-campaign-action="resume" data-campaign-id="${campaign.id}">Resume</button>
                 <button class="platform-secondary" type="button" data-campaign-action="end" data-campaign-id="${campaign.id}">End</button>`
              : ['draft', 'pending_payment', 'rejected'].includes(campaign.status)
                ? `<button class="platform-primary" type="button" data-campaign-action="submit_review" data-campaign-id="${campaign.id}">Submit for review</button>`
                : ''}
        </div>
      </article>`).join('');
  } catch (error) {
    list.innerHTML = `<p class="platform-note">${escapeHtml(error.message)} <a href="/index.html">Sign in</a></p>`;
  }
}

document.addEventListener('click', (event) => {
  const button = event.target.closest('[data-campaign-report]');
  if (button) loadCampaignAnalytics(button.dataset.campaignReport);
});

document.addEventListener('click', async (event) => {
  const fundButton = event.target.closest('[data-campaign-wallet-fund]');
  if (!fundButton) return;
  try {
    await apiRequest(`/api/wallet/campaigns/${fundButton.dataset.campaignWalletFund}/fund`, {
      method: 'POST',
      body: JSON.stringify({ amount: Number(fundButton.dataset.campaignBudget) })
    });
    toast('Campaign funded from the vendor wallet.');
    await refreshCampaigns();
  } catch (error) {
    toast(error.message);
  }
});

document.addEventListener('click', async (event) => {
  const button = event.target.closest('[data-campaign-action]');
  if (!button) return;
  try {
    await apiRequest(`/api/ads/campaigns/${button.dataset.campaignId}`, {
      method: 'PATCH',
      body: JSON.stringify({ action: button.dataset.campaignAction })
    });
    toast('Campaign status updated.');
    await refreshCampaigns();
  } catch (error) {
    toast(error.message);
  }
});

async function loadAdminCampaigns() {
  try {
    const data = await apiRequest('/api/ads/admin/campaigns');
    const list = document.getElementById('adminCampaignList');
    document.getElementById('adminCampaignStatus').textContent =
      data.campaigns.length
        ? `${data.campaigns.length} advertisement${data.campaigns.length === 1 ? '' : 's'} available for review.`
        : 'No advertisements are waiting for review.';
    if (!data.campaigns.length) {
      list.innerHTML = '<p class="platform-note">Campaign review is clear.</p>';
      return;
    }
    list.innerHTML = data.campaigns.map((campaign) => `
      <article class="campaign-card">
        <div><strong>${escapeHtml(campaign.name)}</strong><p>${escapeHtml(campaign.vendorName || 'Vendor')} · ${escapeHtml(campaign.status)}</p></div>
        ${campaign.status === 'pending_approval'
          ? `<div class="campaign-actions">
              <button class="platform-primary" type="button" data-admin-action="approved" data-campaign-id="${campaign.id}">Approve</button>
              <button class="platform-secondary" type="button" data-admin-action="rejected" data-campaign-id="${campaign.id}">Reject</button>
            </div>` : ''}
      </article>`).join('');
  } catch (error) {
    document.getElementById('adminCampaignStatus').textContent =
      error.status === 401
        ? 'Sign in with an administrator account to access advertisement review.'
        : error.status === 403
          ? 'Administrator access is required. Your current account is not assigned the admin role.'
          : error.message;
    document.getElementById('adminCampaignList').innerHTML = '';
  }
}

document.addEventListener('click', async (event) => {
  const button = event.target.closest('[data-admin-action]');
  if (!button) return;
  try {
    await apiRequest(`/api/ads/admin/campaigns/${button.dataset.campaignId}`, {
      method: 'PATCH',
      body: JSON.stringify({ status: button.dataset.adminAction, note: '' })
    });
    toast('Advertisement review recorded.');
    await loadAdminCampaigns();
  } catch (error) {
    toast(error.message);
  }
});

let trackingMap;
let trackingGoogle = false;
let trackingMarkers = [];
let gpsWatchId = null;
let trackingPolling = null;
let activeTrackingOrderId = '';
let trackingLastPosition = null;

async function initTrackingMap() {
  try {
    const config = await fetch('/api/config/public', { credentials: 'include' }).then((response) => response.json());
    if (config.googleMapsEnabled && config.googleMapsApiKey) {
      await new Promise((resolve, reject) => {
        if (window.google?.maps) return resolve();
        const script = document.createElement('script');
        script.src = `https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(config.googleMapsApiKey)}&libraries=places`;
        script.async = true;
        script.onload = resolve;
        script.onerror = () => reject(new Error('Google Maps could not load.'));
        document.head.appendChild(script);
      });
      trackingGoogle = true;
      return new window.google.maps.Map(document.getElementById('deliveryMap'), {
        center: { lat: 9.082, lng: 8.6753 },
        zoom: 6,
        mapTypeId: 'roadmap',
        mapTypeControl: false,
        streetViewControl: false,
        fullscreenControl: true
      });
    }
  } catch (error) {
    console.warn(error.message);
  }
  if (window.L) {
    const map = window.L.map('deliveryMap').setView([9.0820, 8.6753], 6);
    window.L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      attribution: '&copy; OpenStreetMap contributors'
    }).addTo(map);
    return map;
  }
  document.getElementById('deliveryMap').textContent = 'Configure GOOGLE_MAPS_API_KEY to enable live maps.';
  return null;
}

async function geocode(query) {
  if (!query?.trim()) throw new Error('Enter an address to search.');
  if (trackingGoogle) {
    return new Promise((resolve, reject) => {
      new window.google.maps.Geocoder().geocode({ address: query }, (results, status) => {
        if (status !== 'OK' || !results?.length) {
          reject(new Error('No matching address was found.'));
          return;
        }
        resolve({
          lat: results[0].geometry.location.lat(),
          lng: results[0].geometry.location.lng(),
          label: results[0].formatted_address
        });
      });
    });
  }
  const url = `https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1&q=${encodeURIComponent(query)}`;
  const response = await fetch(url, { headers: { Accept: 'application/json' } });
  if (!response.ok) throw new Error('Address search is temporarily unavailable.');
  const results = await response.json();
  if (!results.length) throw new Error('No matching address was found.');
  return { lat: Number(results[0].lat), lng: Number(results[0].lon), label: results[0].display_name };
}

async function initTracking() {
  trackingMap = await initTrackingMap();
  const lookup = document.getElementById('trackingLookup');
  const locationForm = document.getElementById('locationForm');
  const routeForm = document.getElementById('routeForm');

  lookup.addEventListener('submit', async (event) => {
    event.preventDefault();
    const orderId = new FormData(lookup).get('orderId').trim();
    await loadTracking(orderId);
  });

  document.querySelectorAll('[data-geocode]').forEach((button) => {
    button.addEventListener('click', async () => {
      const type = button.dataset.geocode;
      const input = routeForm.elements[`${type}Label`];
      try {
        const result = await geocode(input.value);
        input.value = result.label;
        const orderId = new FormData(lookup).get('orderId').trim();
        await apiRequest(`/api/tracking/${encodeURIComponent(orderId)}/route`, {
          method: 'PATCH',
          body: JSON.stringify(type === 'origin'
            ? { originLat: result.lat, originLng: result.lng, originLabel: result.label }
            : { destinationLat: result.lat, destinationLng: result.lng, destinationLabel: result.label })
        });
        toast(`${type === 'origin' ? 'Pickup' : 'Destination'} location saved.`);
        await loadTracking(orderId);
      } catch (error) {
        toast(error.message);
      }
    });
  });

  locationForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const orderId = new FormData(lookup).get('orderId').trim();
    const data = new FormData(locationForm);
    const eta = data.get('etaAt');
    try {
      await apiRequest(`/api/tracking/${encodeURIComponent(orderId)}/location`, {
        method: 'POST',
        body: JSON.stringify({
          latitude: Number(data.get('latitude')),
          longitude: Number(data.get('longitude')),
          status: data.get('status'),
          etaAt: eta ? new Date(eta).toISOString() : null,
          accuracyMeters: trackingLastPosition?.accuracy,
          headingDegrees: trackingLastPosition?.heading,
          speedMps: trackingLastPosition?.speed
        })
      });
      toast('Live location update published.');
      await loadTracking(orderId);
    } catch (error) {
      toast(error.message);
    }
  });

  document.getElementById('gpsCapture').addEventListener('click', () => {
    if (!navigator.geolocation) {
      document.getElementById('gpsStatus').textContent = 'Browser geolocation is not available.';
      return;
    }
    if (gpsWatchId != null) navigator.geolocation.clearWatch(gpsWatchId);
    gpsWatchId = navigator.geolocation.watchPosition(async (position) => {
      trackingLastPosition = position.coords;
      const fields = locationForm.elements;
      fields.latitude.value = position.coords.latitude.toFixed(7);
      fields.longitude.value = position.coords.longitude.toFixed(7);
      const accuracyText = Number.isFinite(position.coords.accuracy)
        ? `Accuracy ±${Math.round(position.coords.accuracy)} m`
        : 'Accuracy unavailable';
      document.getElementById('gpsStatus').textContent = `${accuracyText} · Updated ${new Date(position.timestamp).toLocaleTimeString()}`;
    }, (error) => {
      document.getElementById('gpsStatus').textContent = `GPS unavailable: ${error.message}`;
    }, { enableHighAccuracy: true, maximumAge: 5000, timeout: 15000 });
  });

  document.querySelectorAll('[data-map-view]').forEach((button) => {
    button.addEventListener('click', () => {
      if (trackingGoogle && trackingMap?.setMapTypeId) {
        trackingMap.setMapTypeId(button.dataset.mapView);
      } else {
        toast('Google satellite view is not configured.');
      }
    });
  });
}

async function loadTracking(orderId) {
  const summary = document.getElementById('trackingSummary');
  const routeForm = document.getElementById('routeForm');
  const locationForm = document.getElementById('locationForm');
  summary.textContent = 'Loading tracking…';
  try {
    activeTrackingOrderId = orderId;
    if (trackingPolling) window.clearInterval(trackingPolling);
    trackingPolling = window.setInterval(() => {
      if (activeTrackingOrderId) loadTracking(activeTrackingOrderId).catch(() => {});
    }, 10000);
    const data = await apiRequest(`/api/tracking/${encodeURIComponent(orderId)}`);
    const tracking = data.tracking;
    routeForm.hidden = false;
    locationForm.hidden = false;
    routeForm.elements.originLabel.value = tracking.originLabel || '';
    routeForm.elements.destinationLabel.value = tracking.destinationLabel || '';
    summary.innerHTML = `<strong>${escapeHtml(tracking.reference)}</strong>
      <span>Order status: ${escapeHtml(tracking.status.replaceAll('_', ' '))}</span>
      <span>Delivery: ${escapeHtml((tracking.deliveryStatus || 'pending').replaceAll('_', ' '))}</span>
      <span>ETA: ${tracking.etaAt ? escapeHtml(new Date(tracking.etaAt).toLocaleString()) : 'Not available'}</span>
      <span>Updates: ${tracking.updates.length}</span>`;
    renderTrackingMap(tracking);
  } catch (error) {
    routeForm.hidden = true;
    locationForm.hidden = true;
    summary.textContent = error.message;
  }
}

function renderTrackingMap(tracking) {
  if (!trackingMap) return;
  if (trackingGoogle) {
    trackingMarkers.forEach((marker) => marker.setMap(null));
    trackingMarkers = [];
    const points = [];
    const bounds = new window.google.maps.LatLngBounds();
    const addPoint = (lat, lng, title, icon) => {
      const position = { lat: Number(lat), lng: Number(lng) };
      const marker = new window.google.maps.Marker({ position, map: trackingMap, title, icon });
      trackingMarkers.push(marker);
      points.push(position);
      bounds.extend(position);
    };
    if (tracking.originLat != null && tracking.originLng != null) {
      addPoint(tracking.originLat, tracking.originLng, 'Pickup');
    }
    if (tracking.destinationLat != null && tracking.destinationLng != null) {
      addPoint(tracking.destinationLat, tracking.destinationLng, 'Destination');
    }
    if (tracking.updates[0]) {
      const latest = tracking.updates[0];
      addPoint(latest.latitude, latest.longitude, `Live rider: ${latest.status.replaceAll('_', ' ')}`, {
        path: window.google.maps.SymbolPath.CIRCLE,
        scale: 9,
        fillColor: '#087bff',
        fillOpacity: 1,
        strokeColor: '#ffffff',
        strokeWeight: 3
      });
      const ageMinutes = (Date.now() - new Date(latest.createdAt).getTime()) / 60000;
      if (ageMinutes > 10) {
        document.getElementById('trackingSummary').insertAdjacentHTML('beforeend',
          '<span class="tracking-stale">Last known GPS position may be stale.</span>');
      }
    }
    if (points.length === 1) trackingMap.setCenter(points[0]);
    if (points.length > 1) trackingMap.fitBounds(bounds);
    if (tracking.originLat != null && tracking.destinationLat != null) {
      const renderer = new window.google.maps.DirectionsRenderer({
        map: trackingMap,
        suppressMarkers: true,
        polylineOptions: { strokeColor: '#087bff', strokeWeight: 5 }
      });
      new window.google.maps.DirectionsService().route({
        origin: { lat: Number(tracking.originLat), lng: Number(tracking.originLng) },
        destination: { lat: Number(tracking.destinationLat), lng: Number(tracking.destinationLng) },
        travelMode: window.google.maps.TravelMode.DRIVING
      }, (result, status) => {
        if (status === 'OK') renderer.setDirections(result);
      });
    }
    return;
  }
  trackingMarkers.forEach((marker) => trackingMap.removeLayer(marker));
  trackingMarkers = [];
  const points = [];
  if (tracking.originLat != null && tracking.originLng != null) {
    const marker = window.L.marker([tracking.originLat, tracking.originLng]).addTo(trackingMap).bindPopup('Pickup');
    trackingMarkers.push(marker);
    points.push([tracking.originLat, tracking.originLng]);
  }
  if (tracking.destinationLat != null && tracking.destinationLng != null) {
    const marker = window.L.marker([tracking.destinationLat, tracking.destinationLng]).addTo(trackingMap).bindPopup('Destination');
    trackingMarkers.push(marker);
    points.push([tracking.destinationLat, tracking.destinationLng]);
  }
  if (tracking.updates[0]) {
    const latest = tracking.updates[0];
    const marker = window.L.circleMarker([latest.latitude, latest.longitude], {
      radius: 8, color: '#00d66b', fillColor: '#087bff', fillOpacity: 0.9
    }).addTo(trackingMap).bindPopup(`Latest: ${latest.status.replaceAll('_', ' ')}`);
    trackingMarkers.push(marker);
    points.push([latest.latitude, latest.longitude]);
  }
  if (points.length === 1) trackingMap.setView(points[0], 13);
  if (points.length > 1) trackingMap.fitBounds(points, { padding: [30, 30] });
  if (tracking.originLat != null && tracking.destinationLat != null) {
    const routeUrl = `https://router.project-osrm.org/route/v1/driving/${tracking.originLng},${tracking.originLat};${tracking.destinationLng},${tracking.destinationLat}?overview=full&geometries=geojson`;
    const route = window.L.polyline([[tracking.originLat, tracking.originLng], [tracking.destinationLat, tracking.destinationLng]],
      { color: '#087bff', weight: 4, opacity: 0.55, dashArray: '10 8' }).addTo(trackingMap);
    trackingMarkers.push(route);
    fetch(routeUrl).then((response) => response.ok ? response.json() : null).then((data) => {
      if (!data?.routes?.[0]?.geometry?.coordinates) return;
      trackingMap.removeLayer(route);
      const coordinates = data.routes[0].geometry.coordinates.map(([lng, lat]) => [lat, lng]);
      const roadRoute = window.L.polyline(coordinates, { color: '#087bff', weight: 5, opacity: 0.95 }).addTo(trackingMap);
      trackingMarkers.push(roadRoute);
    }).catch(() => {});
  }
}

async function initWallet() {
  const available = document.getElementById('walletAvailable');
  const pending = document.getElementById('walletPending');
  const status = document.getElementById('walletStatus');
  const transactions = document.getElementById('walletTransactions');
  const bankForm = document.getElementById('vendorBankForm');
  const bankList = document.getElementById('vendorBankList');
  const withdrawalForm = document.getElementById('vendorWithdrawalForm');
  const withdrawalList = document.getElementById('vendorWithdrawalList');
  const withdrawalBank = document.getElementById('withdrawalBank');
  document.getElementById('walletTransactionsCsv').href = '/api/wallet/transactions.csv';

  async function refreshWallet() {
    try {
      const data = await apiRequest('/api/wallet');
      available.textContent = `₦${Number(data.wallet.available).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
      pending.textContent = `₦${Number(data.wallet.pending).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
      status.textContent = data.paystackEnabled
        ? `Withdrawn: ₦${Number(data.wallet.withdrawn).toLocaleString()} · Total earned: ₦${Number(data.wallet.totalEarned).toLocaleString()}`
        : 'Paystack payouts are not configured. Wallet balances and earnings remain active.';
      transactions.innerHTML = data.transactions.length
        ? data.transactions.map((transaction) => `
          <article class="campaign-card">
            <div>
              <strong>${escapeHtml(transaction.type.replaceAll('_', ' '))}</strong>
              <p>${escapeHtml(transaction.status)} · ${escapeHtml(transaction.direction)}</p>
              <p>Reference: ${escapeHtml(transaction.reference)}</p>
            </div>
            <strong>${transaction.direction === 'credit' ? '+' : '-'}₦${Number(transaction.amount).toLocaleString()}</strong>
          </article>`).join('')
        : '<p class="platform-note">No wallet transactions yet.</p>';
      withdrawalList.innerHTML = data.withdrawals.length
        ? data.withdrawals.map((item) => `
          <article class="campaign-card">
            <div><strong>₦${Number(item.amount).toLocaleString()}</strong><p>${escapeHtml(item.status)}${item.failureReason ? ` · ${escapeHtml(item.failureReason)}` : ''}</p></div>
            <small>${escapeHtml(item.providerReference || 'Processing')}</small>
          </article>`).join('')
        : '<p class="platform-note">No withdrawal requests.</p>';
      bankList.innerHTML = data.bankAccounts.length
        ? data.bankAccounts.map((bank) => `
          <article class="campaign-card">
            <div><strong>${escapeHtml(bank.bankName || bank.accountName)}</strong><p>${escapeHtml(bank.accountName)} · ****${escapeHtml(bank.accountLast4)}</p></div>
            <span>${bank.verified ? 'Verified' : 'Unverified'}${bank.isDefault ? ' · Default' : ''}</span>
          </article>`).join('')
        : '<p class="platform-note">No verified payout account.</p>';
      withdrawalBank.innerHTML = '<option value="">Select verified bank</option>' + data.bankAccounts
        .filter((bank) => bank.verified)
        .map((bank) => `<option value="${bank.id}">${escapeHtml(bank.bankName || bank.accountName)} · ****${escapeHtml(bank.accountLast4)}</option>`)
        .join('');
    } catch (error) {
      available.textContent = 'Approved vendor sign-in required';
      pending.textContent = '—';
      status.textContent = error.message;
      transactions.innerHTML = '<p class="platform-note">Sign in to view your wallet.</p>';
    }
  }

  bankForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const data = new FormData(bankForm);
    try {
      await apiRequest('/api/wallet/banks', {
        method: 'POST',
        body: JSON.stringify({
          bankName: data.get('bankName'),
          bankCode: data.get('bankCode'),
          accountNumber: data.get('accountNumber')
        })
      });
      toast('Bank account verified.');
      await refreshWallet();
    } catch (error) {
      toast(error.message);
    }
  });

  withdrawalForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const data = new FormData(withdrawalForm);
    try {
      await apiRequest('/api/wallet/withdrawals', {
        method: 'POST',
        body: JSON.stringify({
          bankAccountId: data.get('bankAccountId'),
          amount: Number(data.get('amount'))
        })
      });
      toast('Withdrawal submitted for processing.');
      await refreshWallet();
    } catch (error) {
      toast(error.message);
    }
  });

  await refreshWallet();
}

async function initCheckout() {
  const cartList = document.getElementById('checkoutCart');
  const form = document.getElementById('checkoutForm');
  try {
    const data = await apiRequest('/api/cart');
    if (!data.items.length) {
      cartList.innerHTML = '<p class="platform-note">Your cart is empty. <a href="/index.html#trending">Continue shopping</a>.</p>';
    } else {
      cartList.innerHTML = data.items.map((item) => `
        <article class="campaign-card">
          <div><strong>${escapeHtml(item.name)}</strong><p>${escapeHtml(item.category)} · Quantity ${item.quantity}</p></div>
          <strong>₦${(Number(item.price) * item.quantity).toLocaleString()}</strong>
        </article>`).join('');
    }
  } catch (error) {
    cartList.textContent = error.message;
  }

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    try {
      const result = await apiRequest('/api/orders', { method: 'POST', body: '{}' });
      document.getElementById('checkoutResult').innerHTML =
        `<strong>${escapeHtml(result.order.reference)}</strong>
         <span>Payment status: pending payment</span>
         <span>No payment was processed.</span>
         <a class="platform-secondary" href="/tracking.html">Open tracking lookup</a>`;
      toast('Pending-payment order created.');
    } catch (error) {
      toast(error.message);
    }
  });

}

await initSupabase();
if (document.body.dataset.platformPage === 'advertising') await initAdvertising();
if (document.body.dataset.platformPage === 'tracking') initTracking();
if (document.body.dataset.platformPage === 'checkout') await initCheckout();
if (document.body.dataset.platformPage === 'wallet') await initWallet();
