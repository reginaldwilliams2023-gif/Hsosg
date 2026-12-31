let products = [];

const currencies = {
  NGN: { symbol: '₦', rate: 1, locale: 'en-NG', label: 'Nigerian naira' },
  USD: { symbol: '$', rate: 0.00065, locale: 'en-US', label: 'US dollar' },
  EUR: { symbol: '€', rate: 0.0006, locale: 'de-DE', label: 'Euro' },
  GBP: { symbol: '£', rate: 0.00051, locale: 'en-GB', label: 'British pound' }
};

const storageKey = 'velmora-storefront-demo-v1';
const state = {
  selectedFilter: 'All',
  sortOrder: 'featured',
  cart: {},
  wishlist: [],
  searchTerm: '',
  currency: 'NGN',
  activeDialog: '',
  dashboardSection: 'overview',
  dialogProductId: null,
  orderReference: '',
  accountMode: 'login',
  accountType: null,
  accountFormError: '',
  accountSuccessNotice: '',
  verificationEmail: '',
  verificationNotice: '',
  verificationNoticeType: '',
  checkoutRequiresLogin: false,
  orders: [],
  ordersLoading: false,
  ordersError: '',
  ordersLoaded: false,
  selectedOrder: null,
  selectedOrderId: null,
  orderDetailsLoading: false,
  orderDetailsError: '',
  catalogLoading: true,
  catalogError: '',
  productHasMore: false,
  catalogRequestId: 0,
  catalogController: null,
  vendors: [],
  vendorSearchTerm: '',
  vendorSearchOffset: 0,
  vendorSearchLoading: false,
  vendorSearchError: '',
  vendorSearchHasMore: false,
  vendorSearchRequestId: 0,
  vendorSearchProducts: [],
  vendorStore: null,
  vendorStoreRequestId: 0,
  vendorStoreLoading: false,
  vendorStoreError: '',
  vendorStoreTab: 'products',
  vendorStorePhotos: [],
  vendorStoreReels: [],
  vendorStoreContentLoaded: { videos: false, photos: false },
  vendorStoreContentLoading: false,
  vendorStoreContentRequestId: 0,
  vendorStoreContentError: '',
  vendorReelViewerIndex: -1,
  vendorPhotoComments: {},
  vendorProducts: [],
  vendorProfile: null,
  vendorPhotos: [],
  vendorReels: [],
  reelUploadsEnabled: false,
  pendingVendors: [],
  pendingReels: [],
  pendingPhotos: [],
  pendingReelReports: [],
  adminOrders: [],
  accountWorkspaceGeneration: 0,
  adminWorkspaceLoading: false,
  adminWorkspaceLoaded: false,
  adminWorkspaceError: '',
  vendorWorkspaceLoading: false,
  vendorWorkspaceLoaded: false,
  vendorWorkspaceError: '',
  vendorWallet: null,
  socialInbox: [],
  socialNotifications: [],
  socialInboxLoading: false,
  socialNotificationsLoading: false,
  socialError: '',
  selectedConversationId: '',
  activeConversation: null,
  activeConversationMessages: [],
  messageVendorId: '',
  reels: [],
  reelCursor: null,
  reelHasMore: false,
  reelError: '',
  reelsLoading: false,
  reelComments: {},
  openReelComments: new Set(),
  reportReelId: ''
};

let storageWarningShown = false;
let apiAvailable = false;
let csrfToken = '';
let currentUser = null;
let supabaseClient = null;
let supabaseReady = false;
let supabaseInitError = '';
let supabaseInitializationPromise = null;
let supabaseAccountProfileRequest = null;
let supabaseAccountProfileUserId = null;

function clearPrivateSocialState(clearContact = false) {
  state.vendorPhotos.forEach((photo) => {
    if (photo.displayUrl) URL.revokeObjectURL(photo.displayUrl);
  });
  state.pendingPhotos.forEach((photo) => {
    if (photo.displayUrl) URL.revokeObjectURL(photo.displayUrl);
  });
  state.vendorPhotos = [];
  state.pendingPhotos = [];
  state.socialInbox = [];
  state.socialNotifications = [];
  state.socialInboxLoading = false;
  state.socialNotificationsLoading = false;
  state.activeConversation = null;
  state.activeConversationMessages = [];
  state.selectedConversationId = '';
  state.socialError = '';
  if (clearContact) state.messageVendorId = '';
}

function resolveApiUrl(url) {
  if (!url.startsWith('/api/')) return url;
  const apiBaseUrl = window.VELMORA_SUPABASE_CONFIG?.apiBaseUrl || '';
  return apiBaseUrl ? `${apiBaseUrl}${url}` : url;
}

async function fetchJsonWithTimeout(url, options = {}, timeoutMs = 15000) {
  const controller = new AbortController();
  const timeoutId = window.setTimeout(() => controller.abort(), timeoutMs);
  const externalSignal = options.signal;
  const abortRequest = () => controller.abort();

  if (externalSignal?.aborted) {
    abortRequest();
  } else {
    externalSignal?.addEventListener('abort', abortRequest, { once: true });
  }

  try {
    const response = await fetch(resolveApiUrl(url), { ...options, signal: controller.signal });
    const data = response.status === 204 ? null : await response.json().catch(() => ({}));
    return { response, data };
  } finally {
    window.clearTimeout(timeoutId);
    externalSignal?.removeEventListener('abort', abortRequest);
  }
}

function getProduct(id) {
  const numericId = Number(id);
  return products.find((product) => product.id === numericId)
    || state.vendorStore?.products.find((product) => product.id === numericId);
}

function isOutOfStock(product) {
  return product.stockQuantity !== null
    && product.stockQuantity !== undefined
    && Number(product.stockQuantity) <= 0;
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (character) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  })[character]);
}

async function apiRequest(url, options = {}) {
  const method = (options.method || 'GET').toUpperCase();
  const headers = new Headers(options.headers || {});
  headers.set('Accept', 'application/json');
  if (options.body !== undefined && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  if (currentUser?.usesSupabaseAuth && supabaseClient) {
    const { data, error } = await supabaseClient.auth.getSession();
    if (error) throw new Error('Could not verify your account session. Please sign in again.');
    if (data.session?.access_token) {
      headers.set('Authorization', `Bearer ${data.session.access_token}`);
    }
  }
  if (method !== 'GET' && method !== 'HEAD') {
    if (!csrfToken) {
      const { response: csrfResponse, data: csrfData } = await fetchJsonWithTimeout(
        '/api/auth/csrf',
        { credentials: 'include' }
      );
      if (!csrfResponse.ok) throw new Error('Could not prepare secure API request.');
      csrfToken = csrfData.csrfToken;
    }
    headers.set('X-CSRF-Token', csrfToken);
  }

  const { response, data } = await fetchJsonWithTimeout(url, {
    ...options,
    method,
    headers,
    credentials: 'include'
  });
  if (response.status === 204) return null;

  if (!response.ok) {
    const error = new Error(data.error || `Request failed (${response.status}).`);
    error.status = response.status;
    throw error;
  }
  return data;
}

async function fetchAuthenticatedMedia(url) {
  const headers = new Headers();
  if (currentUser?.usesSupabaseAuth && supabaseClient) {
    const { data, error } = await supabaseClient.auth.getSession();
    if (error) throw new Error('Could not verify your account session. Please sign in again.');
    if (data.session?.access_token) {
      headers.set('Authorization', `Bearer ${data.session.access_token}`);
    }
  }
  const response = await fetch(resolveApiUrl(url), {
    headers,
    credentials: 'include'
  });
  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    throw new Error(data.error || `Media request failed (${response.status}).`);
  }
  return URL.createObjectURL(await response.blob());
}

function authRedirectUrl(parameter) {
  const pageUrl = new URL(window.location.href);
  const baseUrl = ['http:', 'https:'].includes(pageUrl.protocol)
    ? pageUrl
    : new URL(window.VELMORA_SUPABASE_CONFIG.siteUrl);
  const redirectUrl = new URL(baseUrl.href);
  redirectUrl.search = '';
  redirectUrl.hash = '';
  redirectUrl.searchParams.set(parameter, '1');
  return redirectUrl.href;
}

function loadSupabaseAccount(user) {
  if (supabaseAccountProfileRequest && supabaseAccountProfileUserId === user.id) {
    return supabaseAccountProfileRequest;
  }

  supabaseAccountProfileUserId = user.id;
  const trackedRequest = fetchSupabaseAccount(user).finally(() => {
    if (supabaseAccountProfileRequest === trackedRequest) {
      supabaseAccountProfileRequest = null;
      supabaseAccountProfileUserId = null;
    }
  });
  supabaseAccountProfileRequest = trackedRequest;
  return trackedRequest;
}

async function fetchSupabaseAccount(user) {
  state.accountWorkspaceGeneration += 1;
  const workspaceGeneration = state.accountWorkspaceGeneration;
  if (currentUser?.id !== user.id) clearPrivateSocialState();
  const [profileResult, vendorResult, savedResult] = await Promise.all([
    supabaseClient.from('profiles')
      .select('id, display_name, avatar_url, account_role, created_at')
      .eq('id', user.id)
      .maybeSingle(),
    supabaseClient.from('vendor_applications')
      .select('business_name, status, created_at')
      .eq('user_id', user.id)
      .maybeSingle(),
    supabaseClient.from('saved_products')
      .select('product_id')
      .eq('user_id', user.id)
  ]);
  if (state.accountWorkspaceGeneration !== workspaceGeneration) return;
  if (profileResult.error) throw profileResult.error;
  if (vendorResult.error) throw vendorResult.error;
  if (savedResult.error) throw savedResult.error;

  const profile = profileResult.data;
  const application = vendorResult.data;
  const approvedVendor = profile?.account_role === 'vendor' && application?.status === 'approved';
  currentUser = {
    id: user.id,
    email: user.email || '',
    displayName: profile?.display_name || user.user_metadata?.display_name || 'Velmora member',
    avatarUrl: profile?.avatar_url || '',
    accountRole: profile?.account_role || 'customer',
    accountType: approvedVendor || application ? 'vendor' : 'customer',
    vendorStatus: approvedVendor ? 'approved' : application?.status || '',
    businessName: application?.business_name || '',
    isAdmin: profile?.account_role === 'admin',
    emailVerified: Boolean(user.email_confirmed_at),
    createdAt: profile?.created_at || user.created_at,
    usesSupabaseAuth: true
  };
  state.wishlist = savedResult.data
    .map((item) => Number(item.product_id))
    .filter(Number.isSafeInteger);
  state.orders = [];
  state.ordersLoading = false;
  state.ordersLoaded = false;
  state.ordersError = '';
  state.selectedOrder = null;
  state.selectedOrderId = null;
  state.orderDetailsLoading = false;
  state.orderDetailsError = '';
  state.vendorProducts = [];
  state.vendorReels = [];
  state.vendorWorkspaceLoading = false;
  state.vendorWorkspaceLoaded = false;
  state.vendorWorkspaceError = '';
  state.pendingVendors = [];
  state.pendingReels = [];
  state.pendingReelReports = [];
  state.adminOrders = [];
  state.adminWorkspaceLoading = false;
  state.adminWorkspaceLoaded = false;
  state.adminWorkspaceError = '';
  updateHeader();
  if (state.activeDialog === 'account') {
    renderDialog();
    void loadAccountWorkspace();
  }
}

function initializeSupabase() {
  if (supabaseReady) return Promise.resolve();
  if (supabaseInitializationPromise) return supabaseInitializationPromise;

  supabaseInitError = '';
  if (state.activeDialog === 'account') renderDialog();

  supabaseInitializationPromise = (async () => {
    try {
      const config = window.VELMORA_SUPABASE_CONFIG;
      if (!config?.url || !config?.publishableKey) {
        throw new Error('Supabase URL and publishable key are not configured.');
      }
      const { createClient } = await import('https://esm.sh/@supabase/supabase-js@2');
      supabaseClient = createClient(config.url, config.publishableKey, {
        auth: {
          autoRefreshToken: true,
          detectSessionInUrl: true,
          persistSession: true
        }
      });
      const { data, error } = await supabaseClient.auth.getSession();
      if (error) throw error;

      supabaseReady = true;
      supabaseClient.auth.onAuthStateChange((event, session) => {
        if (event === 'INITIAL_SESSION') return;
        if (!session?.user) {
          state.accountWorkspaceGeneration += 1;
          supabaseAccountProfileRequest = null;
          supabaseAccountProfileUserId = null;
          currentUser = null;
          clearPrivateSocialState(true);
          state.accountFormError = '';
          state.accountSuccessNotice = '';
          state.orders = [];
          state.ordersLoading = false;
          state.ordersLoaded = false;
          state.ordersError = '';
          state.selectedOrder = null;
          state.selectedOrderId = null;
          state.orderDetailsLoading = false;
          state.orderDetailsError = '';
          state.wishlist = [];
          state.vendorProducts = [];
          state.vendorReels = [];
          state.vendorWorkspaceLoading = false;
          state.vendorWorkspaceLoaded = false;
          state.vendorWorkspaceError = '';
          state.pendingVendors = [];
          state.pendingReels = [];
          state.pendingReelReports = [];
          state.adminOrders = [];
          state.adminWorkspaceLoading = false;
          state.adminWorkspaceLoaded = false;
          state.adminWorkspaceError = '';
          updateHeader();
          if (state.activeDialog === 'account') renderDialog();
          return;
        }
        setTimeout(() => {
          void loadSupabaseAccount(session.user).catch((error) => {
            console.error('Could not load the Velmora account profile.', error);
            state.accountFormError = 'You are signed in, but account details could not be loaded. Check that the account database setup is complete.';
            if (state.activeDialog === 'account') renderDialog();
          });
        }, 0);
      });

      if (data.session?.user) {
        try {
          await loadSupabaseAccount(data.session.user);
        } catch (error) {
          console.error('Could not load the existing Velmora account profile.', error);
          state.accountFormError = 'Auth is connected, but account details could not be loaded. Check that the account database setup is complete.';
        }
      }
    } catch (error) {
      supabaseInitError = error.message || 'Could not connect to Supabase Auth.';
      console.error('Could not initialize Supabase Auth.', error);
    } finally {
      supabaseInitializationPromise = null;
      if (state.activeDialog === 'account') renderDialog();
    }
  })();

  return supabaseInitializationPromise;
}

async function refreshShoppingState() {
  const workspaceGeneration = state.accountWorkspaceGeneration;
  const userId = currentUser?.id;
  const [cart, wishlist] = await Promise.all([
    apiRequest('/api/cart'),
    apiRequest('/api/wishlist')
  ]);
  if (state.accountWorkspaceGeneration !== workspaceGeneration || currentUser?.id !== userId) return;
  state.cart = Object.fromEntries(cart.items.map((item) => [item.id, item.quantity]));
  if (!currentUser?.usesSupabaseAuth) {
    state.wishlist = wishlist.items.map((item) => item.id);
  }
  updateHeader();
}

async function initializeApi() {
  state.catalogLoading = true;
  state.catalogError = '';
  renderProducts();
  try {
    const catalog = await apiRequest('/api/products?limit=24&offset=0');
    if (!Array.isArray(catalog.products)) {
      throw new Error('The API returned an invalid product catalogue.');
    }
    products = catalog.products.map((product) => ({
      ...product,
      id: Number(product.id),
      price: Number(product.price),
      originalPrice: Number(product.originalPrice),
      rating: Number(product.rating),
      stockQuantity: product.stockQuantity === null || product.stockQuantity === undefined
        ? null
        : Number(product.stockQuantity)
    }));
      state.productHasMore = Boolean(catalog.hasMore);
    if (products.some((product) => !Number.isInteger(product.id)
      || !Number.isFinite(product.price)
      || !Number.isFinite(product.originalPrice)
      || !Number.isFinite(product.rating))) {
      throw new Error('The API product catalogue contains invalid product data.');
    }

    apiAvailable = true;
    state.catalogLoading = false;
    renderProducts();
    if (state.activeDialog === 'account') void loadAccountWorkspace();
    void refreshShoppingState().catch((error) => {
      console.error('Could not refresh the cart and wishlist.', error);
      showToast('Your cart and wishlist could not be refreshed.', 'error');
    });
    void loadReels();
    void loadVendors(false);
    console.info('Velmora API connected.');
  } catch (error) {
    apiAvailable = false;
    state.catalogLoading = false;
    state.catalogError = 'The marketplace could not connect. Check the API and try again.';
    csrfToken = '';
    products = [];
    renderProducts();
    renderReels();
    console.warn('Velmora API is unavailable; published marketplace data could not be loaded.', error);
    showToast('Marketplace data is temporarily unavailable.', 'error');
  }
}

async function loadProducts({ append = false } = {}) {
  if (!apiAvailable) {
    renderProducts();
    return;
  }

  state.catalogController?.abort();
  const requestId = ++state.catalogRequestId;
  const controller = new AbortController();
  state.catalogController = controller;
  const offset = append ? products.length : 0;
  state.catalogLoading = true;
  state.catalogError = '';
  if (!append) products = [];
  renderProducts();

  const query = new URLSearchParams({
    limit: '24',
    offset: String(offset),
    sort: state.sortOrder
  });
  if (state.searchTerm) query.set('search', state.searchTerm);
  if (state.selectedFilter !== 'All') query.set('category', state.selectedFilter);

  try {
    const catalog = await apiRequest(`/api/products?${query}`, { signal: controller.signal });
    if (requestId !== state.catalogRequestId) return;
    if (!Array.isArray(catalog.products)) throw new Error('The API returned an invalid product catalogue.');
    const nextProducts = catalog.products.map((product) => ({
      ...product,
      id: Number(product.id),
      price: Number(product.price),
      originalPrice: Number(product.originalPrice),
      rating: Number(product.rating),
      stockQuantity: product.stockQuantity === null || product.stockQuantity === undefined
        ? null
        : Number(product.stockQuantity)
    }));
    products = append ? [...products, ...nextProducts] : nextProducts;
    state.productHasMore = Boolean(catalog.hasMore);
  } catch (error) {
    if (requestId !== state.catalogRequestId) return;
    state.catalogError = 'Products could not be loaded. Check your connection and try again.';
    console.error('Could not load published products.', error);
  } finally {
    if (requestId === state.catalogRequestId) {
      state.catalogController = null;
      state.catalogLoading = false;
      renderProducts();
    }
  }
}

function renderVendorSearch() {
  const status = document.getElementById('vendorSearchStatus');
  const results = document.getElementById('vendorSearchResults');
  const loadMore = document.getElementById('vendorLoadMore');
  if (!status || !results || !loadMore) return;

  loadMore.hidden = !state.vendorSearchHasMore || state.vendorSearchLoading;
  loadMore.disabled = state.vendorSearchLoading;
  if (!apiAvailable) {
    status.textContent = 'Vendor search is unavailable while the marketplace API is offline.';
    results.replaceChildren();
    loadMore.hidden = true;
    return;
  }
  if (state.vendorSearchLoading && !state.vendors.length) {
    status.textContent = 'Searching approved stores…';
  } else if (state.vendorSearchError) {
    status.textContent = state.vendorSearchError;
  } else {
    const totalMatches = state.vendors.length + state.vendorSearchProducts.length;
    status.textContent = totalMatches
      ? `${state.vendors.length} approved store${state.vendors.length === 1 ? '' : 's'} found${state.vendorSearchTerm ? ' · matching published products shown below' : ''}.`
      : state.vendorSearchTerm
        ? 'No approved stores or published products match this search.'
        : 'No approved vendor stores are available yet.';
  }

  const vendorCards = state.vendors.map((vendor) => `
    <article class="vendor-result-card">
      <span class="vendor-result-monogram" aria-hidden="true">${escapeHtml(vendor.storeName.slice(0, 1).toUpperCase())}</span>
      <div class="vendor-result-copy"><span class="section-kicker">APPROVED STORE</span>
        <h4>${escapeHtml(vendor.storeName)}</h4>
        <p>By ${escapeHtml(vendor.vendorName)} · ${vendor.productCount} available product${vendor.productCount === 1 ? '' : 's'}</p></div>
      <button class="button button-secondary" type="button" data-action="open-vendor"
        data-vendor-id="${escapeHtml(vendor.id)}">Visit store</button>
    </article>`).join('');
  const productCards = state.vendorSearchProducts.map((product) => `
    <article class="vendor-search-product">
      <span class="vendor-product-mark" style="--product-accent: ${escapeHtml(product.accent)}" aria-hidden="true">V</span>
      <div><span>${escapeHtml(product.category)}${product.vendorName ? ` · ${escapeHtml(product.vendorName)}` : ''}</span>
        <h4>${escapeHtml(product.name)}</h4><strong>${formatPrice(product.price)}</strong></div>
      <div class="vendor-search-product-actions">
        ${product.vendorId ? `<button class="shop-text-button" type="button" data-action="open-vendor" data-vendor-id="${escapeHtml(product.vendorId)}">Store</button>` : ''}
        <button class="shop-text-button" type="button" data-action="details" data-id="${product.id}">Details</button>
      </div>
    </article>`).join('');
  results.innerHTML = `${vendorCards ? `<div class="vendor-result-list" aria-label="Matching approved stores">${vendorCards}</div>` : ''}
    ${productCards ? `<div class="vendor-search-products"><h4>Matching products</h4>${productCards}</div>` : ''}`;
}

async function loadVendors(append = false) {
  if (!apiAvailable) {
    renderVendorSearch();
    return;
  }

  const requestId = ++state.vendorSearchRequestId;
  const offset = append ? state.vendorSearchOffset : 0;
  state.vendorSearchLoading = true;
  state.vendorSearchError = '';
  if (!append) {
    state.vendors = [];
    state.vendorSearchProducts = [];
  }
  renderVendorSearch();

  const vendorQuery = new URLSearchParams({
    limit: '20',
    offset: String(offset)
  });
  if (state.vendorSearchTerm) vendorQuery.set('search', state.vendorSearchTerm);
  try {
    const [vendorData, productData] = await Promise.all([
      apiRequest(`/api/vendors?${vendorQuery}`),
      state.vendorSearchTerm
        ? apiRequest(`/api/products?${new URLSearchParams({ search: state.vendorSearchTerm, limit: '8', offset: '0' })}`)
        : Promise.resolve({ products: [] })
    ]);
    if (requestId !== state.vendorSearchRequestId) return;
    if (!Array.isArray(vendorData.vendors) || !Array.isArray(productData.products)) {
      throw new Error('Vendor search returned invalid results.');
    }
    state.vendors = append ? [...state.vendors, ...vendorData.vendors] : vendorData.vendors;
    state.vendorSearchProducts = productData.products.map((product) => ({
      ...product,
      id: Number(product.id),
      price: Number(product.price),
      originalPrice: Number(product.originalPrice),
      rating: Number(product.rating),
      stockQuantity: product.stockQuantity === null || product.stockQuantity === undefined
        ? null
        : Number(product.stockQuantity)
    }));
    state.vendorSearchOffset = offset + vendorData.vendors.length;
    state.vendorSearchHasMore = Boolean(vendorData.hasMore);
  } catch (error) {
    if (requestId !== state.vendorSearchRequestId) return;
    state.vendorSearchError = 'Vendor search could not be completed. Please try again.';
    console.error('Could not search approved vendors.', error);
  } finally {
    if (requestId === state.vendorSearchRequestId) {
      state.vendorSearchLoading = false;
      renderVendorSearch();
    }
  }
}

function renderVendorDialog() {
  if (state.vendorStoreLoading) {
    return '<span class="section-kicker">VELMORA MARKETPLACE</span><h2 id="shopDialogTitle">Loading store…</h2><p role="status">Fetching this approved vendor store.</p>';
  }
  if (state.vendorStoreError || !state.vendorStore) {
    return `<span class="section-kicker">VELMORA MARKETPLACE</span><h2 id="shopDialogTitle">Store unavailable</h2>
      <p class="account-hint" role="status">${escapeHtml(state.vendorStoreError || 'This approved store could not be found.')}</p>
      <button class="shop-text-button" type="button" data-action="close-dialog">Close</button>`;
  }

  const vendor = state.vendorStore;
  const storeUrl = new URL(window.location.href);
  storeUrl.searchParams.set('vendor', vendor.id);
  storeUrl.hash = '';
  const storeProducts = vendor.products.map((product) => `
    <article class="vendor-store-product">
      <div class="shop-item-art" style="--product-accent: ${escapeHtml(product.accent)};" aria-hidden="true">V</div>
      <div class="shop-item-copy"><span>${escapeHtml(product.category)}</span><h3>${escapeHtml(product.name)}</h3>
        <p>${formatPrice(product.price)}</p></div>
      <div class="shop-item-trailing"><button class="button button-secondary shop-small-button" type="button"
        data-action="details" data-id="${product.id}">Details</button>
        <button class="button button-primary shop-small-button" type="button" data-action="add-cart"
          data-id="${product.id}"${isOutOfStock(product) ? ' disabled' : ''}>Add to cart</button></div>
    </article>`).join('');
  const activeTab = state.vendorStoreTab;
  const storeContent = activeTab === 'products'
    ? storeProducts
      ? `<div class="shop-line-items">${storeProducts}</div>`
      : '<div class="shop-empty-state"><p>No available products in this store right now.</p></div>'
    : state.vendorStoreContentLoading
      ? '<p class="vendor-profile-status" role="status">Loading store content…</p>'
      : state.vendorStoreContentError
        ? `<p class="dashboard-error" role="alert">${escapeHtml(state.vendorStoreContentError)}</p>`
        : activeTab === 'videos'
          ? state.vendorReelViewerIndex >= 0
            ? renderVendorReelViewer()
            : state.vendorStoreReels.length
              ? `<div class="vendor-social-grid vendor-video-grid">${state.vendorStoreReels.map((reel, index) => `
                  <button class="vendor-video-card" type="button" data-action="open-vendor-reel"
                    data-index="${index}" aria-label="Play video: ${escapeHtml(reel.caption || 'Vendor video')}">
                    <video src="${escapeHtml(reel.mediaUrl)}" preload="metadata" muted playsinline></video>
                    <span class="vendor-video-play" aria-hidden="true">▶</span>
                    <span class="vendor-social-caption">${escapeHtml(reel.caption || 'Shop this video')}</span>
                    <span class="vendor-social-meta">♥ ${Number(reel.likeCount) || 0}</span>
                  </button>`).join('')}</div>`
              : '<div class="shop-empty-state"><p>This store has not shared any videos yet.</p></div>'
          : state.vendorStorePhotos.length
            ? `<div class="vendor-social-grid">${state.vendorStorePhotos.map((photo) => {
                const comments = state.vendorPhotoComments[photo.id];
                return `<article class="vendor-photo-card">
                  <img src="${escapeHtml(photo.mediaUrl)}" alt="${escapeHtml(photo.caption || `${vendor.storeName} product photo`)}" loading="lazy">
                  <div class="vendor-photo-copy">
                    ${photo.productName ? `<span class="vendor-photo-product">${escapeHtml(photo.productName)}</span>` : ''}
                    <p>${escapeHtml(photo.caption || '')}</p>
                    <div class="vendor-photo-actions">
                      <button type="button" data-action="toggle-vendor-photo-like"
                        data-vendor-id="${escapeHtml(vendor.id)}" data-id="${escapeHtml(photo.id)}"
                        aria-pressed="${photo.liked ? 'true' : 'false'}">${photo.liked ? '♥' : '♡'} ${Number(photo.likeCount) || 0}</button>
                      <button type="button" data-action="toggle-vendor-photo-comments"
                        data-vendor-id="${escapeHtml(vendor.id)}" data-id="${escapeHtml(photo.id)}">
                        Comments ${Number(photo.commentCount) || 0}</button>
                    </div>
                    ${comments?.open ? `<div class="vendor-photo-comment-list">
                      ${comments.loading ? '<p role="status">Loading comments…</p>' : ''}
                      ${comments.error ? `<p class="dashboard-error" role="alert">${escapeHtml(comments.error)}</p>` : ''}
                      ${(comments.items || []).map((comment) => `<p><strong>${escapeHtml(comment.authorName)}</strong> ${escapeHtml(comment.body)}</p>`).join('')}
                      <form class="vendor-photo-comment-form" data-vendor-id="${escapeHtml(vendor.id)}" data-photo-id="${escapeHtml(photo.id)}">
                        <label class="sr-only" for="photoComment-${escapeHtml(photo.id)}">Add a comment</label>
                        <input id="photoComment-${escapeHtml(photo.id)}" name="body" maxlength="1000" placeholder="Add a comment" required>
                        <button type="submit">Post</button>
                      </form>
                    </div>` : ''}
                  </div>
                </article>`;
              }).join('')}</div>`
            : '<div class="shop-empty-state"><p>This store has not shared any photos yet.</p></div>';

  return `<span class="section-kicker">APPROVED VELMORA STORE</span>
    <h2 id="shopDialogTitle">${escapeHtml(vendor.storeName)}</h2>
    <p class="vendor-store-owner">Store by ${escapeHtml(vendor.vendorName)}</p>
    ${vendor.description || vendor.location ? `<p class="vendor-store-description">${escapeHtml(vendor.description || '')}
      ${vendor.location ? `<span>${escapeHtml(vendor.location)}</span>` : ''}</p>` : ''}
    <div class="vendor-profile-stats" aria-label="Vendor profile statistics">
      <span><strong>${Number(vendor.followerCount) || 0}</strong> followers</span>
      <span><strong>${Number(vendor.productCount) || vendor.products.length}</strong> products</span>
      <span><strong>${Number(vendor.reelCount) || 0}</strong> videos</span>
      <span><strong>${Number(vendor.photoCount) || 0}</strong> photos</span>
    </div>
    <div class="vendor-store-actions">
      ${currentUser?.id === vendor.id
    ? '<span class="vendor-profile-status">Your store profile</span>'
    : `<button class="button ${vendor.following ? 'button-secondary' : 'button-primary'}" type="button"
        data-action="toggle-vendor-profile-follow" data-vendor-id="${escapeHtml(vendor.id)}"
        aria-pressed="${vendor.following ? 'true' : 'false'}">${vendor.following ? 'Following' : 'Follow store'}</button>
      <button class="button button-secondary" type="button" data-action="message-vendor"
        data-vendor-id="${escapeHtml(vendor.id)}">Message vendor</button>`}
      <button class="button button-secondary" type="button" data-action="copy-vendor-link"
        data-vendor-id="${escapeHtml(vendor.id)}">Copy store link</button>
      <span class="vendor-store-url">${escapeHtml(storeUrl.href)}</span>
    </div>
    <nav class="vendor-profile-tabs" aria-label="Vendor content">
      ${[['products', 'Products'], ['videos', 'Videos'], ['photos', 'Photos']].map(([tab, label]) => `
        <button type="button" data-action="vendor-store-tab" data-tab="${tab}"
          aria-pressed="${activeTab === tab ? 'true' : 'false'}">${label}</button>`).join('')}
    </nav>
    ${storeContent}`;
}

function renderVendorReelViewer() {
  const reels = state.vendorStoreReels;
  const index = state.vendorReelViewerIndex;
  const reel = reels[index];
  if (!reel) return '';
  return `<section class="vendor-reel-viewer" aria-label="Vendor video viewer">
    <button class="shop-text-button" type="button" data-action="close-vendor-reel">← Back to videos</button>
    <video src="${escapeHtml(reel.mediaUrl)}" controls autoplay playsinline preload="metadata"></video>
    <div class="vendor-reel-viewer-copy">
      <p>${escapeHtml(reel.caption || 'Shop this video')}</p>
      <button class="vendor-reel-like" type="button" data-action="toggle-vendor-reel-like"
        data-id="${escapeHtml(reel.id)}" aria-pressed="${reel.liked ? 'true' : 'false'}">
        ${reel.liked ? '♥' : '♡'} ${Number(reel.likeCount) || 0}</button>
    </div>
    <div class="vendor-reel-navigation">
      <button class="button button-secondary" type="button" data-action="vendor-reel-previous"${index <= 0 ? ' disabled' : ''}>Previous</button>
      <span>${index + 1} / ${reels.length}</span>
      <button class="button button-secondary" type="button" data-action="vendor-reel-next"${index >= reels.length - 1 ? ' disabled' : ''}>Next</button>
    </div>
  </section>`;
}

async function loadVendorStoreContent(tab) {
  const vendorId = state.vendorStore?.id;
  if (!vendorId) return;
  const requestId = ++state.vendorStoreContentRequestId;
  state.vendorStoreTab = tab;
  state.vendorStoreContentError = '';
  if (tab === 'products') {
    renderDialog();
    return;
  }
  const alreadyLoaded = state.vendorStoreContentLoaded[tab];
  if (alreadyLoaded) {
    state.vendorStoreContentLoading = false;
    renderDialog();
    return;
  }
  state.vendorStoreContentLoading = true;
  renderDialog();
  try {
    if (tab === 'videos') {
      const data = await apiRequest(`/api/vendors/${encodeURIComponent(vendorId)}/reels`);
      if (!Array.isArray(data.reels)) throw new Error('Vendor videos returned invalid data.');
      if (requestId !== state.vendorStoreContentRequestId || state.vendorStore?.id !== vendorId) return;
      state.vendorStoreReels = data.reels;
      state.vendorStoreContentLoaded.videos = true;
    } else {
      const data = await apiRequest(`/api/vendors/${encodeURIComponent(vendorId)}/photos`);
      if (!Array.isArray(data.photos)) throw new Error('Vendor photos returned invalid data.');
      if (requestId !== state.vendorStoreContentRequestId || state.vendorStore?.id !== vendorId) return;
      state.vendorStorePhotos = data.photos;
      state.vendorStoreContentLoaded.photos = true;
    }
  } catch (error) {
    if (requestId !== state.vendorStoreContentRequestId || state.vendorStore?.id !== vendorId) return;
    console.error(`Could not load vendor ${tab}.`, error);
    state.vendorStoreContentError = error.message || `Could not load vendor ${tab}.`;
  } finally {
    if (requestId === state.vendorStoreContentRequestId && state.vendorStore?.id === vendorId) {
      state.vendorStoreContentLoading = false;
      renderDialog();
    }
  }
}

async function openVendorStore(vendorId) {
  const requestId = ++state.vendorStoreRequestId;
  state.vendorStore = null;
  state.vendorStoreError = '';
  state.vendorStoreLoading = true;
  state.vendorStoreTab = 'products';
  state.vendorStorePhotos = [];
  state.vendorStoreReels = [];
  state.vendorStoreContentRequestId += 1;
  state.vendorStoreContentLoading = false;
  state.vendorStoreContentLoaded = { videos: false, photos: false };
  state.vendorStoreContentError = '';
  state.vendorReelViewerIndex = -1;
  state.vendorPhotoComments = {};
  const storeUrl = new URL(window.location.href);
  storeUrl.searchParams.set('vendor', vendorId);
  storeUrl.hash = '';
  window.history.replaceState(null, '', `${storeUrl.pathname}${storeUrl.search}${storeUrl.hash}`);
  openDialog('vendor-store');
  try {
    const data = await apiRequest(`/api/vendors/${encodeURIComponent(vendorId)}`);
    if (requestId !== state.vendorStoreRequestId) return;
    if (!data.vendor || !Array.isArray(data.vendor.products)) throw new Error('Store details were incomplete.');
    state.vendorStore = {
      ...data.vendor,
      products: data.vendor.products.map((product) => ({
        ...product,
        id: Number(product.id),
        price: Number(product.price),
        originalPrice: Number(product.originalPrice),
        rating: Number(product.rating),
        stockQuantity: product.stockQuantity === null || product.stockQuantity === undefined
          ? null
          : Number(product.stockQuantity)
      }))
    };
  } catch (error) {
    if (requestId !== state.vendorStoreRequestId) return;
    state.vendorStoreError = 'Could not load this approved vendor store. Try again later.';
    console.error('Could not load vendor store.', error);
  } finally {
    if (requestId === state.vendorStoreRequestId) {
      state.vendorStoreLoading = false;
      renderDialog();
    }
  }
}

function renderProductArtwork(product) {
  const shapes = {
    1: `
      <path d="M60 103V86a60 60 0 0 1 120 0v17" />
      <rect x="48" y="96" width="31" height="56" rx="14" />
      <rect x="161" y="96" width="31" height="56" rx="14" />
      <path d="M79 120h12m70 0h-12" opacity=".55" />`,
    2: `
      <path d="M107 39h26l8 39h-42l8-39Zm-8 73h42l-8 40h-26l-8-40Z" />
      <rect x="87" y="74" width="74" height="52" rx="18" />
      <rect x="99" y="85" width="50" height="30" rx="10" fill="url(#art-surface-${product.id})" />
      <path d="m116 105 9-11 8 8" opacity=".8" />`,
    3: `
      <path d="m87 57 33 15 33-15 25 20-18 23-8-8v64H88V92l-8 8-18-23 25-20Z" />
      <path d="m108 65 12 12 12-12m-12 12v76m-31-51h17m28 0h17" opacity=".65" />
      <path d="m108 77 12 14 12-14" opacity=".75" />`,
    4: `
      <path d="M102 48h36v22l15 15v60a12 12 0 0 1-12 12h-42a12 12 0 0 1-12-12V85l15-15V48Z" />
      <path d="M99 71h42m-53 31h64" opacity=".65" />
      <rect x="106" y="38" width="28" height="12" rx="4" />`,
    5: `
      <path d="M120 45v67m-39 0h78l-13-33h-52l-13 33Z" />
      <path d="M97 84h46m-59 29h72" opacity=".65" />
      <path d="M103 132h34l8 15H95l8-15Z" />`,
    6: `
      <path d="M63 76a14 14 0 0 1 14-14h86a14 14 0 0 1 14 14v42a14 14 0 0 1-14 14H77a14 14 0 0 1-14-14V76Z" />
      <path d="M91 81v29m-14-14h29m40-8h1m12 16h1" opacity=".75" />
      <circle cx="148" cy="88" r="5" /><circle cx="160" cy="103" r="5" />`,
    7: `
      <path d="M99 47h42v20l10 12v67a12 12 0 0 1-12 12h-38a12 12 0 0 1-12-12V79l10-12V47Z" />
      <path d="M99 67h42m-52 40h62m-47-60v-9h22v9" opacity=".7" />`,
    8: `
      <rect x="70" y="54" width="100" height="94" rx="24" />
      <circle cx="120" cy="92" r="22" fill="url(#art-surface-${product.id})" />
      <circle cx="120" cy="92" r="8" />
      <circle cx="120" cy="128" r="7" />
      <path d="M88 66h64" opacity=".5" />`
  };

  return `
    <svg class="product-art-svg" viewBox="0 0 240 190" role="img"
      aria-label="${escapeHtml(product.name)} product illustration">
      <defs>
        <linearGradient id="art-surface-${product.id}" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stop-color="#ffffff" stop-opacity=".48" />
          <stop offset="1" stop-color="var(--product-accent)" stop-opacity=".22" />
        </linearGradient>
      </defs>
      <g fill="rgba(8, 14, 17, .62)" stroke="var(--product-accent)" stroke-width="4"
        stroke-linecap="round" stroke-linejoin="round">
        ${shapes[product.id] || shapes[1]}
      </g>
      <path d="M35 166h170" fill="none" stroke="rgba(255, 255, 255, .12)" stroke-width="2" />
    </svg>`;
}

function formatPrice(value) {
  const currency = currencies[state.currency];
  const convertedValue = value * currency.rate;
  const formattedValue = new Intl.NumberFormat(currency.locale, {
    style: 'currency',
    currency: state.currency,
    maximumFractionDigits: state.currency === 'NGN' ? 0 : 2
  }).format(convertedValue);

  return state.currency === 'NGN' ? formattedValue : `~${formattedValue}`;
}

function showToast(message, type = 'info') {
  const toastContainer = document.getElementById('toastContainer');
  if (!toastContainer) return;

  const toast = document.createElement('div');
  toast.className = `toast toast-${type}`;
  toast.setAttribute('role', type === 'error' ? 'alert' : 'status');
  toast.textContent = message;
  toastContainer.appendChild(toast);

  requestAnimationFrame(() => toast.classList.add('is-visible'));
  window.setTimeout(() => {
    toast.classList.remove('is-visible');
    window.setTimeout(() => toast.remove(), 300);
  }, 2600);
}

function persistState() {
  try {
    localStorage.setItem(storageKey, JSON.stringify({
      cart: state.cart,
      wishlist: state.wishlist,
      currency: state.currency
    }));
    storageWarningShown = false;
  } catch (error) {
    console.error('Velmora could not save this demo session to browser storage.', error);
    if (!storageWarningShown) {
      showToast('Your changes work for this visit but could not be saved on this device.', 'error');
      storageWarningShown = true;
    }
  }
}

function restoreState() {
  let savedState;

  try {
    const rawState = localStorage.getItem(storageKey);
    if (!rawState) return;
    savedState = JSON.parse(rawState);
  } catch (error) {
    console.error('Velmora could not read the saved demo session.', error);
    showToast('Saved demo data could not be read. Starting with an empty cart.', 'error');
    return;
  }

  if (!savedState || typeof savedState !== 'object' || Array.isArray(savedState)) {
    console.error('Velmora found invalid saved demo data.');
    showToast('Saved demo data was invalid. Starting with an empty cart.', 'error');
    return;
  }

  if (savedState.cart && typeof savedState.cart === 'object' && !Array.isArray(savedState.cart)) {
    for (const [id, quantity] of Object.entries(savedState.cart)) {
      if (getProduct(id) && Number.isInteger(quantity) && quantity > 0 && quantity <= 99) {
        state.cart[id] = quantity;
      }
    }
  }

  if (Array.isArray(savedState.wishlist)) {
    state.wishlist = [...new Set(savedState.wishlist.filter((id) => Boolean(getProduct(id))).map(Number))];
  }

  if (Object.prototype.hasOwnProperty.call(currencies, savedState.currency)) {
    state.currency = savedState.currency;
  }
}

function getCartQuantity() {
  return Object.values(state.cart).reduce((total, quantity) => total + quantity, 0);
}

function getCartSubtotal() {
  return Object.entries(state.cart).reduce((total, [id, quantity]) => {
    const product = getProduct(id);
    return product ? total + product.price * quantity : total;
  }, 0);
}

function updateHeader() {
  const cartCount = document.getElementById('cartCount');
  const wishlistCount = document.getElementById('wishlistCount');
  const sidebarCartCount = document.getElementById('sidebarCartCount');
  const mobileCartCount = document.getElementById('mobileCartCount');
  const currencyButton = document.getElementById('currencyButton');
  const adminShortcuts = document.querySelectorAll('.admin-shortcut');
  const currency = currencies[state.currency];
  const quantity = getCartQuantity();

  if (cartCount) cartCount.textContent = String(quantity);
  if (sidebarCartCount) sidebarCartCount.textContent = String(quantity);
  if (mobileCartCount) mobileCartCount.textContent = String(quantity);
  if (wishlistCount) wishlistCount.textContent = String(state.wishlist.length);
  adminShortcuts.forEach((shortcut) => {
    shortcut.hidden = !currentUser?.isAdmin;
  });
  if (currencyButton) {
    currencyButton.textContent = `${state.currency} ${currency.symbol}`;
    currencyButton.setAttribute('aria-label', `Currency: ${currency.label}. Change currency.`);
  }
}

function renderProducts() {
  const grid = document.getElementById('productGrid');
  const resultsCount = document.getElementById('resultsCount');
  if (!grid) return;

  const term = state.searchTerm.toLocaleLowerCase();
  const filteredProducts = products.filter((product) => {
    const matchesFilter = state.selectedFilter === 'All' || product.category === state.selectedFilter;
    const matchesSearch = `${product.name} ${product.category} ${product.description}`
      .toLocaleLowerCase()
      .includes(term);
    return matchesFilter && matchesSearch;
  });
  const sorters = {
    featured: () => 0,
    'price-asc': (left, right) => left.price - right.price,
    'price-desc': (left, right) => right.price - left.price,
    rating: (left, right) => right.rating - left.rating || left.price - right.price
  };
  filteredProducts.sort(sorters[state.sortOrder] || sorters.featured);

  if (resultsCount) {
    resultsCount.textContent = state.catalogLoading
      ? 'Loading published products…'
      : filteredProducts.length
        ? `${filteredProducts.length} product${filteredProducts.length === 1 ? '' : 's'} available`
        : products.length ? 'No products match your search' : 'No published products available';
  }
  const loadMore = document.getElementById('productLoadMore');
  if (loadMore) {
    loadMore.hidden = !state.productHasMore && !state.catalogLoading;
    loadMore.disabled = state.catalogLoading;
    loadMore.textContent = state.catalogLoading ? 'Loading…' : 'Load more products';
  }
  if (!filteredProducts.length) {
    grid.innerHTML = state.catalogLoading
      ? '<div class="catalog-empty-state" role="status">Loading products from the marketplace…</div>'
      : state.catalogError
        ? `<div class="catalog-empty-state" role="status"><p>${escapeHtml(state.catalogError)}</p>
            <button class="button button-secondary" type="button" data-action="retry-catalog">Try again</button></div>`
        : `<div class="catalog-empty-state" role="status"><p>${products.length
          ? 'No products match those filters.'
          : 'There are no published products to show right now.'}</p></div>`;
    return;
  }

  grid.innerHTML = filteredProducts.map((product) => {
    const isSaved = state.wishlist.includes(product.id);
    const outOfStock = isOutOfStock(product);
    return `
      <article class="product-card" data-category="${escapeHtml(product.category)}">
        <div class="product-visual" style="--product-accent: ${product.accent};">
          ${renderProductArtwork(product)}
          <span class="product-badge">${escapeHtml(product.badge)}</span>
          <button class="wishlist-toggle${isSaved ? ' active' : ''}" type="button"
            aria-label="${isSaved ? 'Remove' : 'Add'} ${escapeHtml(product.name)} ${isSaved ? 'from' : 'to'} wishlist"
            aria-pressed="${isSaved}" data-action="toggle-wishlist" data-id="${product.id}">${isSaved ? '♥' : '♡'}</button>
          <button class="product-detail-link" type="button" data-action="details" data-id="${product.id}">View details</button>
        </div>
        <div class="product-info">
          <div class="product-meta">
            <span>${escapeHtml(product.category)}</span>
            <span aria-label="${product.rating} out of 5 stars">★ ${product.rating}</span>
          </div>
          <h3>${escapeHtml(product.name)}</h3>
          ${product.vendorName ? `<p class="product-vendor">By ${escapeHtml(product.vendorName)}</p>` : ''}
          ${product.vendorId ? `<button class="product-store-link" type="button" data-action="open-vendor"
            data-vendor-id="${escapeHtml(product.vendorId)}">Visit store</button>` : ''}
          ${outOfStock ? '<p class="product-stock-status" role="status">Currently unavailable</p>' : ''}
          <div class="product-price-row">
            <strong>${formatPrice(product.price)}</strong>
            <span>${formatPrice(product.originalPrice)}</span>
          </div>
          <button class="button button-primary add-to-cart" type="button" data-action="add-cart" data-id="${product.id}"${outOfStock ? ' disabled' : ''}>
            ${outOfStock ? 'Out of stock' : 'Add to cart'}
          </button>
        </div>
      </article>`;
  }).join('');
}

function renderReels() {
  const feed = document.getElementById('reelFeed');
  const status = document.getElementById('reelFeedStatus');
  const loadMore = document.getElementById('reelLoadMore');
  if (!feed || !status || !loadMore) return;

  if (!apiAvailable) {
    status.textContent = 'Connect to the Velmora API to load published Reels.';
    feed.replaceChildren();
    loadMore.hidden = true;
    return;
  }
  if (state.reelsLoading && !state.reels.length) {
    status.textContent = 'Loading published Reels…';
  } else if (state.reelError) {
    status.textContent = state.reelError;
  } else if (!state.reels.length) {
    status.textContent = 'No published Reels yet. Approved vendor videos will appear here after review.';
  } else {
    status.textContent = '';
  }

  feed.innerHTML = state.reels.map((reel) => {
    const commentsOpen = state.openReelComments.has(reel.id);
    const comments = state.reelComments[reel.id];
    const productTags = reel.products.map((product) => `
      <div class="reel-product-row">
        <button class="reel-product-name" type="button" data-action="reel-product"
          data-id="${product.id}"${product.available ? '' : ' disabled'}>
          ${escapeHtml(product.name)} · ${product.available && product.price !== null
      ? formatPrice(Number(product.price))
      : 'Currently unavailable'}
        </button>
        <button class="button button-secondary shop-small-button" type="button" data-action="add-cart"
          data-id="${product.id}"${product.available ? '' : ' disabled'}>Add</button>
      </div>`).join('');
    const commentsContent = commentsOpen
      ? `<div class="reel-comments">
          ${comments?.error
      ? `<p class="reel-feed-status">${escapeHtml(comments.error)}</p>`
      : comments?.loading
        ? '<p class="reel-feed-status">Loading comments…</p>'
      : comments?.items?.length
        ? comments.items.map((comment) => `
              <p class="reel-comment"><strong>${escapeHtml(comment.authorName)}</strong>${escapeHtml(comment.body)}
                ${comment.canDelete ? `<button class="shop-remove" type="button" data-action="delete-reel-comment"
                  data-id="${reel.id}" data-comment-id="${comment.id}">Delete</button>` : ''}</p>`).join('')
        : '<p class="reel-feed-status">No comments yet.</p>'}
          ${currentUser ? `<form class="reel-comment-form" data-reel-id="${reel.id}">
            <label class="sr-only" for="reelComment-${reel.id}">Write a comment</label>
            <textarea id="reelComment-${reel.id}" name="body" maxlength="1000" required
              placeholder="Add a thoughtful comment…"></textarea>
            <button class="button button-secondary shop-small-button" type="submit">Post comment</button>
          </form>` : '<p class="reel-feed-status">Sign in to join the conversation.</p>'}
        </div>`
      : '';
    const reportForm = state.reportReelId === reel.id
      ? `<form class="reel-report-form" data-reel-id="${reel.id}">
          <label for="reelReportReason-${reel.id}">Why are you reporting this Reel?</label>
          <select id="reelReportReason-${reel.id}" name="reason" required>
            <option value="spam">Spam</option>
            <option value="misleading">Misleading</option>
            <option value="unsafe">Unsafe</option>
            <option value="copyright">Copyright concern</option>
            <option value="other">Other</option>
          </select>
          <textarea name="details" maxlength="500" placeholder="Optional details"></textarea>
          <button class="button button-secondary shop-small-button" type="submit">Submit report</button>
        </form>`
      : '';
    return `
      <article class="reel-card" data-reel-id="${reel.id}">
        <video class="reel-video" controls playsinline preload="none"
          aria-label="Video from ${escapeHtml(reel.vendorName)}">
          <source src="${escapeHtml(reel.mediaUrl)}" type="${escapeHtml(reel.mediaType)}">
          Your browser does not support embedded video.
        </video>
        <div class="reel-card-content">
          <div class="reel-vendor-row">
            <span class="reel-vendor-name">${escapeHtml(reel.vendorName)}</span>
            <button class="reel-action-button" type="button" data-action="follow-vendor"
              data-id="${escapeHtml(reel.vendorId)}" aria-pressed="${reel.followingVendor}">
              ${reel.followingVendor ? 'Following' : 'Follow'}
            </button>
          </div>
          ${reel.caption ? `<p class="reel-caption">${escapeHtml(reel.caption)}</p>` : ''}
          <div class="reel-actions">
            <button class="reel-action-button" type="button" data-action="like-reel"
              data-id="${reel.id}" aria-pressed="${reel.likedByViewer}">
              ${reel.likedByViewer ? '♥' : '♡'} ${reel.likeCount}
            </button>
            <button class="reel-action-button" type="button" data-action="save-reel"
              data-id="${reel.id}" aria-pressed="${reel.savedByViewer}">
              ${reel.savedByViewer ? 'Saved' : 'Save'}
            </button>
            <button class="reel-action-button" type="button" data-action="toggle-reel-comments"
              data-id="${reel.id}" aria-expanded="${commentsOpen}">
              ${commentsOpen ? 'Hide comments' : 'Comments'}
            </button>
            <button class="reel-action-button" type="button" data-action="report-reel"
              data-id="${reel.id}">Report</button>
          </div>
          ${productTags ? `<div class="reel-product-list" aria-label="Tagged products">${productTags}</div>` : ''}
          ${commentsContent}
          ${reportForm}
        </div>
      </article>`;
  }).join('');
  loadMore.hidden = !state.reelError && (!state.reelHasMore || state.reelsLoading);
  loadMore.disabled = state.reelsLoading;
  loadMore.textContent = state.reelError ? 'Retry loading Reels' : 'Load more Reels';
}

async function loadReels(append = false) {
  if (!apiAvailable) {
    renderReels();
    return;
  }
  state.reelsLoading = true;
  state.reelError = '';
  renderReels();
  const query = new URLSearchParams({ limit: '12' });
  if (append && state.reelCursor) query.set('cursor', state.reelCursor);
  try {
    const data = await apiRequest(`/api/reels?${query}`);
    if (!Array.isArray(data.reels)) throw new Error('The Reel feed returned invalid data.');
    const knownIds = new Set(state.reels.map((reel) => reel.id));
    const newReels = data.reels.filter((reel) => !knownIds.has(reel.id));
    state.reels = append ? [...state.reels, ...newReels] : data.reels;
    state.reelCursor = data.nextCursor;
    state.reelHasMore = Boolean(data.nextCursor);
  } catch (error) {
    console.error('Could not load the Reel feed.', error);
    state.reelError = error.message || 'Could not load Reels. Try again.';
  } finally {
    state.reelsLoading = false;
    renderReels();
  }
}

async function toggleReelLike(reelId) {
  const reel = state.reels.find((item) => item.id === reelId);
  if (!reel) return;
  try {
    await apiRequest(`/api/reels/${encodeURIComponent(reelId)}/like`, {
      method: reel.likedByViewer ? 'DELETE' : 'POST'
    });
    reel.likedByViewer = !reel.likedByViewer;
    reel.likeCount = Math.max(0, reel.likeCount + (reel.likedByViewer ? 1 : -1));
    renderReels();
  } catch (error) {
    console.error('Could not update Reel like.', error);
    showToast(error.message || 'Could not update this Reel.', 'error');
  }
}

async function toggleReelSave(reelId) {
  const reel = state.reels.find((item) => item.id === reelId);
  if (!reel) return;
  try {
    await apiRequest(`/api/reels/${encodeURIComponent(reelId)}/save`, {
      method: reel.savedByViewer ? 'DELETE' : 'PUT'
    });
    reel.savedByViewer = !reel.savedByViewer;
    renderReels();
    showToast(reel.savedByViewer ? 'Reel saved.' : 'Reel removed from saved items.');
  } catch (error) {
    console.error('Could not update saved Reel.', error);
    showToast(error.message || 'Could not save this Reel.', 'error');
  }
}

async function toggleVendorFollow(vendorId) {
  const reels = state.reels.filter((reel) => reel.vendorId === vendorId);
  if (!reels.length) return;
  const following = reels[0].followingVendor;
  try {
    await apiRequest(`/api/reels/vendors/${encodeURIComponent(vendorId)}/follow`, {
      method: following ? 'DELETE' : 'PUT'
    });
    reels.forEach((reel) => {
      reel.followingVendor = !following;
    });
    renderReels();
    showToast(following ? 'You unfollowed this seller.' : 'You are following this seller.');
  } catch (error) {
    console.error('Could not update seller follow.', error);
    showToast(error.message || 'Could not update this seller.', 'error');
  }
}

async function toggleVendorProfileFollow() {
  const vendor = state.vendorStore;
  if (!vendor) return;
  const following = Boolean(vendor.following);
  try {
    await apiRequest(`/api/reels/vendors/${encodeURIComponent(vendor.id)}/follow`, {
      method: following ? 'DELETE' : 'PUT'
    });
    vendor.following = !following;
    vendor.followerCount = Math.max(0, Number(vendor.followerCount || 0) + (following ? -1 : 1));
    state.vendorStoreReels.forEach((reel) => { reel.following = vendor.following; });
    state.reels.filter((reel) => reel.vendorId === vendor.id)
      .forEach((reel) => { reel.followingVendor = vendor.following; });
    renderDialog();
    renderReels();
  } catch (error) {
    console.error('Could not update vendor profile follow.', error);
    showToast(error.message || 'Could not update this follow.', 'error');
  }
}

async function toggleVendorPhotoLike(vendorId, photoId) {
  const photo = state.vendorStorePhotos.find((item) => item.id === photoId);
  if (!photo) return;
  const liked = Boolean(photo.liked);
  try {
    await apiRequest(`/api/vendors/${encodeURIComponent(vendorId)}/photos/${encodeURIComponent(photoId)}/like`, {
      method: liked ? 'DELETE' : 'POST'
    });
    photo.liked = !liked;
    photo.likeCount = Math.max(0, Number(photo.likeCount || 0) + (liked ? -1 : 1));
    renderDialog();
  } catch (error) {
    showToast(error.message || 'Could not update this photo.', 'error');
  }
}

async function toggleVendorPhotoComments(vendorId, photoId) {
  const current = state.vendorPhotoComments[photoId];
  if (current?.open) {
    state.vendorPhotoComments[photoId] = { ...current, open: false };
    renderDialog();
    return;
  }
  state.vendorPhotoComments[photoId] = { open: true, loading: true, items: [] };
  renderDialog();
  try {
    const data = await apiRequest(
      `/api/vendors/${encodeURIComponent(vendorId)}/photos/${encodeURIComponent(photoId)}/comments`
    );
    if (!Array.isArray(data.comments)) throw new Error('Photo comments returned invalid data.');
    state.vendorPhotoComments[photoId] = { open: true, items: data.comments };
  } catch (error) {
    console.error('Could not load photo comments.', error);
    state.vendorPhotoComments[photoId] = { open: true, error: error.message, items: [] };
  }
  renderDialog();
}

async function submitVendorPhotoComment(form) {
  if (!currentUser) {
    state.accountMode = 'login';
    openDialog('account');
    showToast('Sign in to comment on photos.');
    return;
  }
  const vendorId = form.dataset.vendorId;
  const photoId = form.dataset.photoId;
  const body = new FormData(form).get('body');
  if (typeof body !== 'string' || !vendorId || !photoId) return;
  try {
    const data = await apiRequest(
      `/api/vendors/${encodeURIComponent(vendorId)}/photos/${encodeURIComponent(photoId)}/comments`,
      { method: 'POST', body: JSON.stringify({ body }) }
    );
    const stateForComments = state.vendorPhotoComments[photoId];
    if (stateForComments) stateForComments.items.push({
      ...data.comment,
      authorName: currentUser.displayName
    });
    const photo = state.vendorStorePhotos.find((item) => item.id === photoId);
    if (photo) photo.commentCount = Number(photo.commentCount || 0) + 1;
    renderDialog();
  } catch (error) {
    showToast(error.message || 'Could not post this comment.', 'error');
  }
}

async function toggleVendorReelLike(reelId) {
  const reel = state.vendorStoreReels.find((item) => item.id === reelId);
  if (!reel) return;
  const liked = Boolean(reel.liked);
  try {
    await apiRequest(`/api/reels/${encodeURIComponent(reelId)}/like`, {
      method: liked ? 'DELETE' : 'POST'
    });
    reel.liked = !liked;
    reel.likeCount = Math.max(0, Number(reel.likeCount || 0) + (liked ? -1 : 1));
    renderDialog();
  } catch (error) {
    showToast(error.message || 'Could not update this video.', 'error');
  }
}

async function toggleReelComments(reelId) {
  if (state.openReelComments.has(reelId)) {
    state.openReelComments.delete(reelId);
    renderReels();
    return;
  }
  state.openReelComments.add(reelId);
  state.reelComments[reelId] = { loading: true, items: [] };
  renderReels();
  try {
    const data = await apiRequest(`/api/reels/${encodeURIComponent(reelId)}/comments`);
    state.reelComments[reelId] = { items: data.comments };
  } catch (error) {
    console.error('Could not load Reel comments.', error);
    state.reelComments[reelId] = { error: error.message || 'Could not load comments.', items: [] };
  }
  renderReels();
}

async function deleteReelComment(reelId, commentId) {
  try {
    await apiRequest(`/api/reels/${encodeURIComponent(reelId)}/comments/${encodeURIComponent(commentId)}`, {
      method: 'DELETE'
    });
    const comments = state.reelComments[reelId]?.items || [];
    state.reelComments[reelId].items = comments.filter((comment) => String(comment.id) !== String(commentId));
    renderReels();
  } catch (error) {
    console.error('Could not delete Reel comment.', error);
    showToast(error.message || 'Could not delete your comment.', 'error');
  }
}

function toggleReelReport(reelId) {
  state.reportReelId = state.reportReelId === reelId ? '' : reelId;
  renderReels();
}

async function submitReelComment(form) {
  const reelId = form.dataset.reelId;
  const submitButton = form.querySelector('button[type="submit"]');
  if (!reelId || !(submitButton instanceof HTMLButtonElement)) return;
  const body = new FormData(form).get('body');
  submitButton.disabled = true;
  try {
    const data = await apiRequest(`/api/reels/${encodeURIComponent(reelId)}/comments`, {
      method: 'POST',
      body: JSON.stringify({ body })
    });
    const comment = {
      ...data.comment,
      authorName: currentUser.accountType === 'vendor' ? currentUser.businessName : 'Velmora shopper',
      canDelete: true
    };
    const comments = state.reelComments[reelId]?.items || [];
    state.reelComments[reelId] = { items: [...comments, comment] };
    renderReels();
  } catch (error) {
    console.error('Could not post Reel comment.', error);
    showToast(error.message || 'Could not post your comment.', 'error');
    submitButton.disabled = false;
  }
}

async function submitReelReport(form) {
  const reelId = form.dataset.reelId;
  const submitButton = form.querySelector('button[type="submit"]');
  if (!reelId || !(submitButton instanceof HTMLButtonElement)) return;
  const formData = new FormData(form);
  submitButton.disabled = true;
  try {
    await apiRequest(`/api/reels/${encodeURIComponent(reelId)}/reports`, {
      method: 'POST',
      body: JSON.stringify({
        reason: formData.get('reason'),
        details: formData.get('details')
      })
    });
    state.reportReelId = '';
    renderReels();
    showToast('Thank you. Your report was sent for review.');
  } catch (error) {
    console.error('Could not submit Reel report.', error);
    showToast(error.message || 'Could not submit this report.', 'error');
    submitButton.disabled = false;
  }
}

async function submitVendorReelForm(form) {
  const submitButton = form.querySelector('button[type="submit"]');
  if (!(submitButton instanceof HTMLButtonElement)) return;
  const formData = new FormData(form);
  const video = formData.get('video');
  const productIds = formData.getAll('productIds').map(Number);
  if (!(video instanceof File)
    || !video.size
    || video.size > 25 * 1024 * 1024
    || !['video/mp4', 'video/webm'].includes(video.type)
    || productIds.length < 1
    || productIds.length > 5) {
    showToast('Choose a valid MP4/WebM video under 25 MB and tag 1 to 5 products.', 'error');
    return;
  }
  submitButton.disabled = true;
  submitButton.textContent = 'Uploading…';
  let reelId = '';
  try {
    const created = await apiRequest('/api/reels/vendor', {
      method: 'POST',
      body: JSON.stringify({
        caption: formData.get('caption'),
        productIds
      })
    });
    reelId = created.reel.id;
    const { response, data } = await fetchJsonWithTimeout(`/api/reels/vendor/${encodeURIComponent(reelId)}/media`, {
      method: 'PUT',
      headers: {
        Accept: 'application/json',
        'Content-Type': video.type,
        'X-CSRF-Token': csrfToken
      },
      credentials: 'include',
      body: video
    }, 90000);
    if (!response.ok) throw new Error(data.error || `Upload failed (${response.status}).`);
    state.vendorReels = (await apiRequest('/api/reels/vendor/mine')).reels;
    renderDialog();
    showToast('Reel submitted. It will appear in the feed after review.', 'success');
  } catch (error) {
    console.error('Could not submit vendor Reel.', error);
    if (reelId) {
      try {
        await apiRequest(`/api/reels/vendor/${encodeURIComponent(reelId)}`, { method: 'DELETE' });
      } catch (cleanupError) {
        console.error('Could not remove the incomplete Reel draft.', cleanupError);
      }
    }
    showToast(error.message || 'Could not submit this Reel.', 'error');
    submitButton.disabled = false;
    submitButton.textContent = 'Submit Reel for review';
  }
}

function setFilter(filter) {
  state.selectedFilter = filter;
  document.querySelectorAll('.filter-chip').forEach((chip) => {
    const active = chip.dataset.filter === filter;
    chip.classList.toggle('active', active);
    chip.setAttribute('aria-pressed', String(active));
  });
  if (apiAvailable) void loadProducts();
  else renderProducts();
}

function getDialog() {
  return document.getElementById('shopDialog');
}

function openDialog(view, productId = null) {
  const dialog = getDialog();
  if (!dialog) {
    showToast('This storefront panel is unavailable.', 'error');
    return;
  }

  state.activeDialog = view;
  state.dialogProductId = productId;
  renderDialog();
  if (!dialog.open) dialog.showModal();
  if (view === 'account') loadAccountWorkspace();
}

function closeDialog() {
  const dialog = getDialog();
  if (dialog?.open) dialog.close();
  state.activeDialog = '';
  state.dialogProductId = null;
  const storeUrl = new URL(window.location.href);
  if (storeUrl.searchParams.has('vendor')) {
    storeUrl.searchParams.delete('vendor');
    window.history.replaceState(null, '', `${storeUrl.pathname}${storeUrl.search}${storeUrl.hash}`);
  }
}

function renderCartDialog() {
  const entries = Object.entries(state.cart)
    .map(([id, quantity]) => ({ product: getProduct(id), quantity }))
    .filter((entry) => entry.product);

  if (!entries.length) {
    return `
      <h2 id="shopDialogTitle">Your cart</h2>
      <div class="shop-empty-state">
        <span class="shop-empty-icon" aria-hidden="true">♧</span>
        <h3>Your cart is ready for a discovery.</h3>
        <p>Add something extraordinary and it will appear here.</p>
        <button class="button button-primary" type="button" data-action="continue-shopping">Explore products</button>
      </div>`;
  }

  return `
    <h2 id="shopDialogTitle">Your cart <span class="shop-dialog-count">${getCartQuantity()} ${getCartQuantity() === 1 ? 'item' : 'items'}</span></h2>
    <div class="shop-line-items">
      ${entries.map(({ product, quantity }) => `
        <article class="shop-line-item">
          <div class="shop-item-art" style="--product-accent: ${product.accent};" aria-hidden="true">V</div>
          <div class="shop-item-copy">
            <h3>${escapeHtml(product.name)}</h3>
            <p>${escapeHtml(product.category)} · ${formatPrice(product.price)}</p>
            <div class="quantity-control" aria-label="Quantity for ${escapeHtml(product.name)}">
              <button type="button" data-action="decrease-quantity" data-id="${product.id}" aria-label="Decrease quantity">−</button>
              <span>${quantity}</span>
              <button type="button" data-action="increase-quantity" data-id="${product.id}" aria-label="Increase quantity">+</button>
            </div>
          </div>
          <div class="shop-item-trailing">
            <strong>${formatPrice(product.price * quantity)}</strong>
            <button class="shop-remove" type="button" data-action="remove-cart" data-id="${product.id}">Remove</button>
          </div>
        </article>`).join('')}
    </div>
    <div class="shop-summary">
      <div><span>Subtotal</span><strong>${formatPrice(getCartSubtotal())}</strong></div>
      <p>Shipping and taxes are not included in this storefront demo.</p>
      <button class="button button-primary shop-wide-button" type="button" data-action="checkout">Continue to demo checkout</button>
      <button class="shop-text-button" type="button" data-action="continue-shopping">Continue exploring</button>
    </div>`;
}

function renderWishlistDialog() {
  const savedProducts = state.wishlist.map(getProduct).filter(Boolean);
  if (!savedProducts.length) {
    return `
      <h2 id="shopDialogTitle">Your wishlist</h2>
      <div class="shop-empty-state">
        <span class="shop-empty-icon" aria-hidden="true">♡</span>
        <h3>Save the finds you love.</h3>
        <p>Tap the heart on any product to keep it close.</p>
        <button class="button button-primary" type="button" data-action="continue-shopping">Explore products</button>
      </div>`;
  }

  return `
    <h2 id="shopDialogTitle">Your wishlist <span class="shop-dialog-count">${savedProducts.length} saved</span></h2>
    <div class="shop-line-items">
      ${savedProducts.map((product) => `
        <article class="shop-line-item">
          <div class="shop-item-art" style="--product-accent: ${product.accent};" aria-hidden="true">V</div>
          <div class="shop-item-copy">
            <h3>${escapeHtml(product.name)}</h3>
            <p>${escapeHtml(product.category)} · ${formatPrice(product.price)}</p>
          </div>
          <div class="shop-item-trailing">
            <button class="button button-primary shop-small-button" type="button" data-action="add-cart" data-id="${product.id}"${isOutOfStock(product) ? ' disabled' : ''}>
              ${isOutOfStock(product) ? 'Out of stock' : 'Add to cart'}
            </button>
            <button class="shop-remove" type="button" data-action="toggle-wishlist" data-id="${product.id}">Remove</button>
          </div>
        </article>`).join('')}
    </div>
    <button class="shop-text-button" type="button" data-action="continue-shopping">Continue exploring</button>`;
}

function renderProductDialog() {
  const product = getProduct(state.dialogProductId);
  if (!product) {
    state.activeDialog = 'wishlist';
    return renderWishlistDialog();
  }

  return `
    <span class="section-kicker">${escapeHtml(product.category)} · ★ ${product.rating}</span>
    <h2 id="shopDialogTitle">${escapeHtml(product.name)}</h2>
    <div class="detail-art" style="--product-accent: ${product.accent};">${renderProductArtwork(product)}</div>
    <p class="detail-description">${escapeHtml(product.description)}</p>
    <div class="detail-prices"><strong>${formatPrice(product.price)}</strong><span>${formatPrice(product.originalPrice)}</span></div>
    <div class="detail-actions">
      <button class="button button-primary" type="button" data-action="add-cart" data-id="${product.id}"${isOutOfStock(product) ? ' disabled' : ''}>
        ${isOutOfStock(product) ? 'Out of stock' : 'Add to cart'}
      </button>
      <button class="button button-secondary" type="button" data-action="toggle-wishlist" data-id="${product.id}">
        ${state.wishlist.includes(product.id) ? '♥ Saved to wishlist' : '♡ Save to wishlist'}
      </button>
    </div>
    ${isOutOfStock(product) ? '<p class="product-stock-status" role="status">Currently unavailable</p>' : ''}
    <p class="demo-disclaimer">Product descriptions and availability are demonstration content.</p>`;
}

const customerDashboardSections = [
  { id: 'overview', label: 'Overview', icon: '◈' },
  { id: 'marketplace', label: 'Marketplace', icon: '⌕', target: '#trending' },
  { id: 'reels', label: 'Reels', icon: '▷', target: '#reels' },
  { id: 'vendors', label: 'Search vendors', icon: '⌖', target: '#vendors' },
  { id: 'orders', label: 'My orders', icon: '↗' },
  { id: 'track-orders', label: 'Track orders', icon: '◎' },
  { id: 'cart', label: 'Shopping cart', icon: '♧' },
  { id: 'saved', label: 'Saved products', icon: '♡' },
  { id: 'profile', label: 'Profile', icon: '◎' },
  { id: 'addresses', label: 'Addresses', icon: '⌖' },
  { id: 'payments', label: 'Payments', icon: '◇' },
  { id: 'notifications', label: 'Notifications', icon: '◌' },
  { id: 'messages', label: 'Messages', icon: '↔' },
  { id: 'reviews', label: 'Reviews', icon: '☆' },
  { id: 'security', label: 'Security', icon: '⌑' }
];

function renderUnavailableDashboardFeature(title, description, dependency) {
  return `
    <div class="dashboard-unavailable" role="status">
      <span class="dashboard-unavailable-mark" aria-hidden="true">—</span>
      <div>
        <span class="dashboard-status-label">Not connected</span>
        <h3>${escapeHtml(title)}</h3>
        <p>${escapeHtml(description)}</p>
        <small>Required: ${escapeHtml(dependency)}</small>
      </div>
    </div>`;
}

function renderAccountSuccessNotice() {
  if (!state.accountSuccessNotice) return '';
  return `<div class="account-auth-success" role="status">
    <span aria-hidden="true">✓</span>
    <p>${escapeHtml(state.accountSuccessNotice)}</p>
    <button type="button" data-action="dismiss-account-success" aria-label="Dismiss account notification">×</button>
  </div>`;
}

function renderCustomerOrders(tracking = false) {
  if (!apiAvailable && !state.ordersLoaded) {
    return `<article class="dashboard-data-card">
      ${renderUnavailableDashboardFeature(
    'Order history unavailable',
    'The marketplace API is offline, so this account’s order history cannot be checked.',
    'Marketplace order API connection'
  )}</article>`;
  }
  if (state.orderDetailsLoading) {
    return '<div class="dashboard-data-card" role="status">Loading your order details…</div>';
  }
  if (state.orderDetailsError) {
    return `<div class="dashboard-data-card"><p class="dashboard-error" role="alert">${escapeHtml(state.orderDetailsError)}</p>
      <button class="shop-text-button" type="button" data-action="retry-order-details">Try again</button>
      <button class="shop-text-button" type="button" data-action="dashboard-section" data-section="orders">Back to orders</button></div>`;
  }
  if (tracking && state.selectedOrder) {
    const order = state.selectedOrder;
    const statusHistory = order.statusHistory?.length
      ? order.statusHistory.map((entry) => `
          <li><span class="order-history-dot" aria-hidden="true"></span>
            <strong>${escapeHtml(entry.status.replaceAll('_', ' '))}</strong>
            <time datetime="${escapeHtml(entry.createdAt)}">${escapeHtml(new Date(entry.createdAt).toLocaleString())}</time></li>`).join('')
      : '<li>No status history has been recorded yet.</li>';
    return `<article class="dashboard-order-detail">
      <button class="shop-text-button" type="button" data-action="dashboard-section" data-section="orders">← My orders</button>
      <div class="dashboard-order-heading"><div><span class="section-kicker">ORDER ${escapeHtml(order.reference)}</span>
        <h3>${escapeHtml(order.status.replaceAll('_', ' '))}</h3></div>
        <span class="dashboard-order-total">${formatPrice(Number(order.subtotal))}</span></div>
      <p class="dashboard-muted">Placed ${escapeHtml(new Date(order.createdAt).toLocaleString())}</p>
      <section class="dashboard-order-block"><h4>Items</h4>${order.items.map((item) => `
        <div class="dashboard-order-item"><span><strong>${escapeHtml(item.productName)}</strong>
          <small>${item.quantity} × ${formatPrice(Number(item.unitPrice))}${item.vendorName ? ` · ${escapeHtml(item.vendorName)}` : ''}</small></span>
          <strong>${formatPrice(Number(item.lineTotal))}</strong></div>`).join('')}</section>
      <section class="dashboard-order-block"><h4>Payment</h4><p>${order.paymentReference
        ? `Payment reference ${escapeHtml(order.paymentReference)}${order.paymentProvider ? ` via ${escapeHtml(order.paymentProvider)}` : ''}.`
        : order.status === 'paid' ? 'Payment is marked paid.' : 'No payment is recorded. This order remains unpaid.'}</p></section>
      <section class="dashboard-order-block"><h4>Order status history</h4>
        <ol class="dashboard-order-history">${statusHistory}</ol></section>
      <section class="dashboard-order-block"><h4>Delivery</h4><p>No carrier or GPS tracking service is configured. The order status above is the latest available information.</p></section>
    </article>`;
  }
  if (state.ordersLoading) return '<div class="dashboard-data-card" role="status">Loading your orders…</div>';
  if (state.ordersError) {
    return `<div class="dashboard-data-card"><p class="dashboard-error" role="alert">${escapeHtml(state.ordersError)}</p>
      <button class="shop-text-button" type="button" data-action="retry-orders">Try again</button></div>`;
  }
  if (!state.orders.length) {
    return `<div class="dashboard-empty-state"><span aria-hidden="true">↗</span><h3>No orders yet</h3>
      <p>Orders you place through Velmora will appear here with their current payment and delivery status.</p>
      <button class="button button-secondary" type="button" data-action="dashboard-section" data-section="marketplace">Browse marketplace</button></div>`;
  }

  return `<div class="dashboard-orders-list">${state.orders.map((order) => `
    <article class="dashboard-order-row"><div><span class="section-kicker">${escapeHtml(order.reference)}</span>
      <strong>${escapeHtml(order.status.replaceAll('_', ' '))}</strong>
      <small>${escapeHtml(new Date(order.createdAt).toLocaleDateString())} · ${formatPrice(Number(order.subtotal))}</small></div>
      <div><button class="button button-secondary" type="button" data-action="open-order" data-order-id="${escapeHtml(order.id)}">Order details</button>
        <button class="shop-text-button" type="button" data-action="open-order" data-order-id="${escapeHtml(order.id)}">Track order</button></div></article>`).join('')}</div>`;
}

async function loadCustomerOrders() {
  if (state.ordersLoading || state.ordersLoaded) return;
  if (!apiAvailable) {
    state.ordersError = 'Order history is unavailable because the marketplace API is offline.';
    renderDialog();
    return;
  }
  state.ordersLoading = true;
  state.ordersError = '';
  const userId = currentUser?.id;
  const workspaceGeneration = state.accountWorkspaceGeneration;
  renderDialog();
  try {
    const data = await apiRequest('/api/orders');
    if (!Array.isArray(data.orders)) throw new Error('Order history returned invalid data.');
    if (currentUser?.id !== userId || state.accountWorkspaceGeneration !== workspaceGeneration) return;
    state.orders = data.orders;
    state.ordersLoaded = true;
    state.ordersError = '';
  } catch (error) {
    if (currentUser?.id === userId && state.accountWorkspaceGeneration === workspaceGeneration) {
      state.ordersError = error.status === 401
        ? 'Your session needs to be refreshed before orders can be loaded.'
        : 'Your orders could not be loaded. Try again.';
      console.error('Could not load customer orders.', error);
    }
  } finally {
    if (currentUser?.id === userId && state.accountWorkspaceGeneration === workspaceGeneration) {
      state.ordersLoading = false;
      renderDialog();
    }
  }
}

async function loadVendorWorkspace() {
  if (!apiAvailable || !currentUser || currentUser.vendorStatus !== 'approved'
    || state.vendorWorkspaceLoading || state.vendorWorkspaceLoaded) return;

  state.vendorWorkspaceLoading = true;
  state.vendorWorkspaceError = '';
  const userId = currentUser.id;
  const workspaceGeneration = state.accountWorkspaceGeneration;
  renderDialog();
  try {
    const [productData, reelData, availability, profileData, photoData, walletData] = await Promise.all([
      apiRequest('/api/vendor/products'),
      apiRequest('/api/reels/vendor/mine'),
      apiRequest('/api/reels/availability'),
      apiRequest('/api/vendor/profile'),
      apiRequest('/api/vendor/photos'),
      apiRequest('/api/wallet')
    ]);
    if (!Array.isArray(productData.products) || !Array.isArray(reelData.reels)
      || typeof availability.uploadsEnabled !== 'boolean'
      || !profileData.profile || !Array.isArray(photoData.photos) || !walletData.wallet) {
      throw new Error('Vendor workspace returned invalid data.');
    }
    if (currentUser?.id !== userId || state.accountWorkspaceGeneration !== workspaceGeneration) return;
    state.vendorProducts = productData.products;
    state.vendorReels = reelData.reels;
    state.vendorProfile = profileData.profile;
    state.vendorWallet = walletData;
    state.vendorPhotos.forEach((photo) => {
      if (photo.displayUrl) URL.revokeObjectURL(photo.displayUrl);
    });
    const vendorPhotos = await Promise.all(photoData.photos.map(async (photo) => ({
      ...photo,
      displayUrl: photo.mediaUrl ? await fetchAuthenticatedMedia(photo.mediaUrl) : ''
    })));
    if (currentUser?.id !== userId || state.accountWorkspaceGeneration !== workspaceGeneration) {
      vendorPhotos.forEach((photo) => { if (photo.displayUrl) URL.revokeObjectURL(photo.displayUrl); });
      return;
    }
    state.vendorPhotos = vendorPhotos;
    state.reelUploadsEnabled = availability.uploadsEnabled;
    state.vendorWorkspaceLoaded = true;
  } catch (error) {
    if (currentUser?.id === userId && state.accountWorkspaceGeneration === workspaceGeneration) {
      state.vendorWorkspaceError = 'Your seller workspace could not be loaded. Try again.';
      console.error('Could not load vendor workspace.', error);
    }
  } finally {
    if (currentUser?.id === userId && state.accountWorkspaceGeneration === workspaceGeneration) {
      state.vendorWorkspaceLoading = false;
      if (state.activeDialog === 'account') renderDialog();
    }
  }
}

async function loadAdminWorkspace() {
  if (!apiAvailable || !currentUser?.isAdmin
    || state.adminWorkspaceLoading || state.adminWorkspaceLoaded) return;

  state.adminWorkspaceLoading = true;
  state.adminWorkspaceError = '';
  const userId = currentUser.id;
  const workspaceGeneration = state.accountWorkspaceGeneration;
  renderDialog();
  try {
    const [vendorData, reelData, reportData, orderData, photoData] = await Promise.all([
      apiRequest('/api/admin/vendors?status=pending_review'),
      apiRequest('/api/admin/reels?status=pending_review'),
      apiRequest('/api/admin/reel-reports?status=pending'),
      apiRequest('/api/admin/orders'),
      apiRequest('/api/admin/vendor-photos?status=pending_review')
    ]);
    if (!Array.isArray(vendorData.vendors) || !Array.isArray(reelData.reels)
      || !Array.isArray(reportData.reports) || !Array.isArray(orderData.orders)
      || !Array.isArray(photoData.photos)) {
      throw new Error('Admin workspace returned invalid data.');
    }
    if (currentUser?.id !== userId || state.accountWorkspaceGeneration !== workspaceGeneration) return;
    state.pendingVendors = vendorData.vendors;
    state.pendingReels = reelData.reels;
    state.pendingReelReports = reportData.reports;
    state.adminOrders = orderData.orders;
    state.pendingPhotos.forEach((photo) => {
      if (photo.displayUrl) URL.revokeObjectURL(photo.displayUrl);
    });
    const pendingPhotos = await Promise.all(photoData.photos.map(async (photo) => ({
      ...photo,
      displayUrl: await fetchAuthenticatedMedia(photo.mediaUrl)
    })));
    if (currentUser?.id !== userId || state.accountWorkspaceGeneration !== workspaceGeneration) {
      pendingPhotos.forEach((photo) => { if (photo.displayUrl) URL.revokeObjectURL(photo.displayUrl); });
      return;
    }
    state.pendingPhotos = pendingPhotos;
    state.adminWorkspaceLoaded = true;
  } catch (error) {
    if (currentUser?.id === userId && state.accountWorkspaceGeneration === workspaceGeneration) {
      state.adminWorkspaceError = 'Review queues could not be loaded. Try again.';
      console.error('Could not load admin review queues.', error);
    }
  } finally {
    if (currentUser?.id === userId && state.accountWorkspaceGeneration === workspaceGeneration) {
      state.adminWorkspaceLoading = false;
      if (state.activeDialog === 'account') renderDialog();
    }
  }
}

function loadAccountWorkspace() {
  if (!currentUser || !apiAvailable) return;
  if (state.dashboardSection === 'messages') void loadSocialInbox();
  if (state.dashboardSection === 'notifications') void loadSocialNotifications();
  if (currentUser.isAdmin) {
    void loadAdminWorkspace();
  } else if (currentUser.accountType === 'vendor') {
    void loadVendorWorkspace();
  } else {
    void loadCustomerOrders();
  }
}

async function loadCustomerOrderDetails(orderId) {
  if (!apiAvailable) {
    state.orderDetailsError = 'Order tracking is unavailable because the marketplace API is offline.';
    renderDialog();
    return;
  }
  state.selectedOrder = null;
  state.selectedOrderId = orderId;
  state.orderDetailsLoading = true;
  state.orderDetailsError = '';
  const userId = currentUser?.id;
  const workspaceGeneration = state.accountWorkspaceGeneration;
  state.dashboardSection = 'track-orders';
  renderDialog();
  try {
    const data = await apiRequest(`/api/orders/${encodeURIComponent(orderId)}`);
    if (!data.order || !Array.isArray(data.order.items) || !Array.isArray(data.order.statusHistory)) {
      throw new Error('Order details returned invalid data.');
    }
    if (currentUser?.id !== userId || state.accountWorkspaceGeneration !== workspaceGeneration) return;
    state.selectedOrder = data.order;
  } catch (error) {
    if (currentUser?.id === userId && state.accountWorkspaceGeneration === workspaceGeneration) {
      state.orderDetailsError = error.status === 404
        ? 'This order is not available in your account.'
        : 'Order details could not be loaded. Try again.';
      console.error('Could not load customer order details.', error);
    }
  } finally {
    if (currentUser?.id === userId && state.accountWorkspaceGeneration === workspaceGeneration) {
      state.orderDetailsLoading = false;
      renderDialog();
    }
  }
}

async function loadSocialInbox() {
  if (!apiAvailable || !currentUser || state.socialInboxLoading) return;
  const userId = currentUser.id;
  const generation = state.accountWorkspaceGeneration;
  state.socialInboxLoading = true;
  state.socialError = '';
  renderDialog();
  try {
    const data = await apiRequest('/api/social/inbox');
    if (!Array.isArray(data.conversations)) throw new Error('Inbox returned invalid data.');
    if (currentUser?.id !== userId || state.accountWorkspaceGeneration !== generation) return;
    state.socialInbox = data.conversations;
  } catch (error) {
    if (currentUser?.id === userId && state.accountWorkspaceGeneration === generation) {
      state.socialError = error.message || 'Messages could not be loaded.';
      console.error('Could not load messages.', error);
    }
  } finally {
    if (currentUser?.id === userId && state.accountWorkspaceGeneration === generation) {
      state.socialInboxLoading = false;
      renderDialog();
    }
  }
}

async function loadSocialNotifications() {
  if (!apiAvailable || !currentUser || state.socialNotificationsLoading) return;
  const userId = currentUser.id;
  const generation = state.accountWorkspaceGeneration;
  state.socialNotificationsLoading = true;
  state.socialError = '';
  renderDialog();
  try {
    const data = await apiRequest('/api/social/notifications');
    if (!Array.isArray(data.notifications)) throw new Error('Notifications returned invalid data.');
    if (currentUser?.id !== userId || state.accountWorkspaceGeneration !== generation) return;
    state.socialNotifications = data.notifications;
  } catch (error) {
    if (currentUser?.id === userId && state.accountWorkspaceGeneration === generation) {
      state.socialError = error.message || 'Notifications could not be loaded.';
      console.error('Could not load notifications.', error);
    }
  } finally {
    if (currentUser?.id === userId && state.accountWorkspaceGeneration === generation) {
      state.socialNotificationsLoading = false;
      renderDialog();
    }
  }
}

async function loadSocialConversation(conversationId) {
  const userId = currentUser?.id;
  const generation = state.accountWorkspaceGeneration;
  if (!userId) return;
  state.selectedConversationId = conversationId;
  state.activeConversation = null;
  state.activeConversationMessages = [];
  renderDialog();
  try {
    const data = await apiRequest(`/api/social/conversations/${encodeURIComponent(conversationId)}`);
    if (!data.conversation || !Array.isArray(data.messages)) {
      throw new Error('Conversation returned invalid data.');
    }
    if (currentUser?.id !== userId || state.accountWorkspaceGeneration !== generation) return;
    state.activeConversation = data.conversation;
    state.activeConversationMessages = data.messages;
    const entry = state.socialInbox.find((conversation) => conversation.id === conversationId);
    if (entry) entry.unreadCount = 0;
  } catch (error) {
    if (currentUser?.id === userId && state.accountWorkspaceGeneration === generation) {
      state.socialError = error.message || 'Conversation could not be loaded.';
      console.error('Could not load conversation.', error);
    }
  }
  if (currentUser?.id === userId && state.accountWorkspaceGeneration === generation) renderDialog();
}

function renderSocialInbox() {
  if (state.socialInboxLoading) return '<p class="dashboard-section-intro" role="status">Loading your inbox…</p>';
  if (state.socialError) {
    return `<p class="dashboard-error" role="alert">${escapeHtml(state.socialError)}</p>
      <button class="shop-text-button" type="button" data-action="load-social-inbox">Try again</button>`;
  }
  const active = state.activeConversation;
  const otherName = active
    ? active.customerId === currentUser.id ? active.storeName || active.vendorName : active.customerName
    : '';
  return `<div class="social-inbox">
    ${state.messageVendorId ? `<form class="account-form social-message-compose" id="newVendorMessageForm">
      <h3>Message ${escapeHtml(state.vendorStore?.storeName || 'this vendor')}</h3>
      <label for="newVendorMessageBody">Your message</label>
      <textarea id="newVendorMessageBody" name="body" rows="3" maxlength="4000" required></textarea>
      <button class="button button-primary" type="submit">Start conversation</button>
    </form>` : ''}
    <div class="social-conversation-list" aria-label="Conversations">
      ${state.socialInbox.length ? state.socialInbox.map((conversation) => `
        <button type="button" class="social-conversation${state.selectedConversationId === conversation.id ? ' is-active' : ''}"
          data-action="open-social-conversation" data-id="${escapeHtml(conversation.id)}">
          <strong>${escapeHtml(conversation.storeName || conversation.otherUserName || 'Velmora member')}</strong>
          <span>${escapeHtml(conversation.lastMessage || 'No messages yet')}</span>
          ${Number(conversation.unreadCount) ? `<small>${Number(conversation.unreadCount)} new</small>` : ''}
        </button>`).join('') : '<p class="dashboard-muted">No conversations yet. Contact a vendor from their store profile.</p>'}
    </div>
    ${active ? `<section class="social-conversation-view" aria-label="Conversation with ${escapeHtml(otherName)}">
      <header><h3>${escapeHtml(otherName || 'Conversation')}</h3></header>
      <div class="social-message-list">
        ${state.activeConversationMessages.map((message) => `<article class="social-message${message.senderId === currentUser.id ? ' is-own' : ''}">
          <strong>${escapeHtml(message.senderName || (message.senderId === currentUser.id ? 'You' : otherName))}</strong>
          <p>${escapeHtml(message.body)}</p>
          <time datetime="${escapeHtml(message.createdAt)}">${escapeHtml(new Date(message.createdAt).toLocaleString())}</time>
        </article>`).join('')}
      </div>
      <form class="account-form social-message-compose" id="conversationMessageForm">
        <label for="conversationMessageBody">Reply</label>
        <textarea id="conversationMessageBody" name="body" rows="2" maxlength="4000" required></textarea>
        <button class="button button-primary" type="submit">Send message</button>
      </form>
    </section>` : ''}
  </div>`;
}

function renderSocialNotifications() {
  if (state.socialNotificationsLoading) return '<p class="dashboard-section-intro" role="status">Loading notifications…</p>';
  if (state.socialError) {
    return `<p class="dashboard-error" role="alert">${escapeHtml(state.socialError)}</p>
      <button class="shop-text-button" type="button" data-action="load-social-notifications">Try again</button>`;
  }
  if (!state.socialNotifications.length) {
    return '<div class="dashboard-empty-state"><span aria-hidden="true">◌</span><h3>You are all caught up</h3><p>New messages and relevant store activity will appear here.</p></div>';
  }
  const labels = {
    follow: 'started following your store',
    reel_like: 'liked your video',
    reel_comment: 'commented on your video',
    photo_like: 'liked your photo',
    photo_comment: 'commented on your photo',
    message: 'sent you a message'
  };
  return `<div class="social-notification-list">${state.socialNotifications.map((notification) => `
    <article class="social-notification${notification.readAt ? '' : ' is-unread'}">
      <button type="button" data-action="open-social-notification" data-type="${escapeHtml(notification.eventType)}"
        data-entity-id="${escapeHtml(notification.entityId || '')}" data-vendor-id="${escapeHtml(notification.vendorId || '')}"
        data-id="${escapeHtml(notification.id)}">
        <strong>${escapeHtml(notification.actorName || 'A Velmora member')}</strong>
        <span>${escapeHtml(labels[notification.eventType] || 'interacted with your store')}</span>
        <time datetime="${escapeHtml(notification.createdAt)}">${escapeHtml(new Date(notification.createdAt).toLocaleString())}</time>
      </button>
      ${!notification.readAt ? `<button class="shop-text-button" type="button" data-action="mark-notification-read"
        data-id="${escapeHtml(notification.id)}">Mark read</button>` : ''}
    </article>`).join('')}</div>
    <button class="shop-text-button" type="button" data-action="mark-notifications-read">Mark all read</button>`;
}

async function startVendorConversation(form) {
  const body = new FormData(form).get('body');
  const vendorId = state.messageVendorId;
  if (typeof body !== 'string' || !vendorId) return;
  try {
    const result = await apiRequest('/api/social/conversations', {
      method: 'POST',
      body: JSON.stringify({ vendorId, body })
    });
    state.messageVendorId = '';
    await loadSocialInbox();
    await loadSocialConversation(result.conversationId);
  } catch (error) {
    showToast(error.message || 'Could not send this message.', 'error');
  }
}

async function submitConversationMessage(form) {
  const body = new FormData(form).get('body');
  if (typeof body !== 'string' || !state.selectedConversationId) return;
  try {
    await apiRequest(
      `/api/social/conversations/${encodeURIComponent(state.selectedConversationId)}/messages`,
      { method: 'POST', body: JSON.stringify({ body }) }
    );
    form.reset();
    await loadSocialConversation(state.selectedConversationId);
  } catch (error) {
    showToast(error.message || 'Could not send this message.', 'error');
  }
}

async function markSocialNotification(notificationId, all = false) {
  try {
    await apiRequest(all
      ? '/api/social/notifications/read-all'
      : `/api/social/notifications/${encodeURIComponent(notificationId)}/read`, {
      method: 'PATCH'
    });
    if (all) state.socialNotifications.forEach((notification) => {
      if (!notification.readAt) notification.readAt = new Date().toISOString();
    });
    else {
      const notification = state.socialNotifications.find((item) => item.id === notificationId);
      if (notification) notification.readAt = new Date().toISOString();
    }
    renderDialog();
  } catch (error) {
    showToast(error.message || 'Could not update this notification.', 'error');
  }
}

function renderCustomerDashboard() {
  const sectionIds = customerDashboardSections.map((section) => section.id);
  const activeSection = sectionIds.includes(state.dashboardSection)
    ? state.dashboardSection
    : 'overview';
  const activeItem = customerDashboardSections.find((section) => section.id === activeSection);
  const savedProducts = state.wishlist.map(getProduct).filter(Boolean);
  const savedProductIds = state.wishlist.length;
  const cartEntries = Object.entries(state.cart)
    .map(([id, quantity]) => ({ product: getProduct(id), quantity }))
    .filter((entry) => entry.product);
  const cartQuantity = getCartQuantity();
  const memberSince = currentUser.createdAt
    ? new Date(currentUser.createdAt).toLocaleDateString()
    : 'Recently';

  const unavailableCard = (title, description, dependency) => `
    <article class="dashboard-data-card">
      ${renderUnavailableDashboardFeature(title, description, dependency)}
    </article>`;
  const orderCount = state.ordersLoaded ? state.orders.length : '—';
  const latestOrder = state.orders[0];

  const sections = {
    overview: `
      <div class="dashboard-welcome">
        <span class="section-kicker">YOUR VELMORA</span>
        <h3>Welcome back, ${escapeHtml(currentUser.displayName.split(/\s+/)[0])}.</h3>
        <p>Your account, saved discoveries, and shopping session in one place.</p>
      </div>
      <div class="dashboard-stat-grid" aria-label="Account summary">
        <button class="dashboard-stat" type="button" data-action="dashboard-section" data-section="cart">
          <span>Current cart</span><strong>${getCartQuantity()}</strong><small>items in this session</small>
        </button>
        <button class="dashboard-stat" type="button" data-action="dashboard-section" data-section="saved">
          <span>Saved products</span><strong>${savedProductIds}</strong><small>in your account</small>
        </button>
        <button class="dashboard-stat" type="button" data-action="dashboard-section" data-section="orders">
          <span>Order history</span><strong>${orderCount}</strong><small>${state.ordersLoaded ? 'orders in your account' : 'loading or unavailable'}</small>
        </button>
      </div>
      <div class="dashboard-overview-grid">
        <article class="dashboard-data-card">
          <div class="dashboard-card-heading"><div><span class="section-kicker">ACCOUNT</span><h3>Profile at a glance</h3></div>
            <button class="shop-text-button" type="button" data-action="dashboard-section" data-section="profile">Edit profile</button></div>
          <p class="dashboard-account-name">${escapeHtml(currentUser.displayName)}</p>
          <p class="dashboard-muted">${escapeHtml(currentUser.email)}</p>
          <div class="dashboard-account-meta"><span class="dashboard-pill${currentUser.emailVerified ? ' is-verified' : ''}">
            ${currentUser.emailVerified ? 'Email verified' : 'Email not verified'}</span><span>Member since ${escapeHtml(memberSince)}</span></div>
        </article>
        <article class="dashboard-data-card">
          <div class="dashboard-card-heading"><div><span class="section-kicker">ORDERS</span><h3>Order activity</h3></div></div>
          ${latestOrder ? `<p class="dashboard-account-name">${escapeHtml(latestOrder.reference)}</p>
            <p class="dashboard-muted">${escapeHtml(latestOrder.status.replaceAll('_', ' '))} · ${formatPrice(Number(latestOrder.subtotal))}</p>`
    : `<p class="dashboard-muted">${state.ordersLoaded ? 'No orders have been placed yet.' : 'Your account order history will appear here when available.'}</p>`}
          <button class="shop-text-button" type="button" data-action="dashboard-section" data-section="orders">View order history</button>
        </article>
      </div>`,
    orders: renderCustomerOrders(),
    'track-orders': renderCustomerOrders(true),
    cart: cartEntries.length ? `
      <p class="dashboard-section-intro">These items belong to your current browser session, not your Supabase account.</p>
      <div class="shop-line-items dashboard-line-items">
        ${cartEntries.map(({ product, quantity }) => `
          <article class="shop-line-item">
            <div class="shop-item-art" style="--product-accent: ${product.accent};" aria-hidden="true">V</div>
            <div class="shop-item-copy"><h3>${escapeHtml(product.name)}</h3>
              <p>${escapeHtml(product.category)} · ${formatPrice(product.price)}</p>
              <div class="quantity-control" aria-label="Quantity for ${escapeHtml(product.name)}">
                <button type="button" data-action="decrease-quantity" data-id="${product.id}" aria-label="Decrease quantity">−</button>
                <span>${quantity}</span>
                <button type="button" data-action="increase-quantity" data-id="${product.id}" aria-label="Increase quantity">+</button>
              </div></div>
            <div class="shop-item-trailing"><strong>${formatPrice(product.price * quantity)}</strong>
              <button class="shop-remove" type="button" data-action="remove-cart" data-id="${product.id}">Remove</button></div>
          </article>`).join('')}
      </div>
      <div class="dashboard-cart-summary"><span>Subtotal</span><strong>${formatPrice(getCartSubtotal())}</strong>
        <button class="button button-primary" type="button" data-action="checkout">Continue to checkout</button></div>`
    : cartQuantity ? `<article class="dashboard-data-card">
      ${renderUnavailableDashboardFeature(
    'Cart items unavailable',
    'The saved cart contains items that are not in the currently loaded catalogue.',
    'Marketplace product catalogue'
  )}</article>` : `
      <div class="dashboard-empty-state"><span aria-hidden="true">♧</span><h3>Your cart is empty</h3>
        <p>Items you add during this browser session will appear here.</p>
        <button class="button button-secondary" type="button" data-action="continue-shopping">Explore products</button></div>`,
    saved: savedProducts.length ? `
      <div class="dashboard-saved-grid">${savedProducts.map((product) => `
        <article class="dashboard-saved-product">
          <div class="shop-item-art" style="--product-accent: ${product.accent};" aria-hidden="true">V</div>
          <div class="dashboard-saved-copy"><span>${escapeHtml(product.category)}</span>
            <h3>${escapeHtml(product.name)}</h3><strong>${formatPrice(product.price)}</strong></div>
          <div class="dashboard-saved-actions">
            <button class="button button-secondary" type="button" data-action="details" data-id="${product.id}">View product</button>
            <button class="shop-remove" type="button" data-action="toggle-wishlist" data-id="${product.id}">Remove from saved</button>
          </div>
        </article>`).join('')}</div>${savedProducts.length < savedProductIds
    ? '<p class="dashboard-section-intro">Some saved products are not in the currently loaded catalogue.</p>'
    : ''}` : savedProductIds ? `<article class="dashboard-data-card">
      ${renderUnavailableDashboardFeature(
    'Saved products unavailable',
    'Your account has saved product references, but their details are not in the currently loaded catalogue.',
    'Marketplace product catalogue'
  )}</article>` : `
      <div class="dashboard-empty-state"><span aria-hidden="true">♡</span><h3>No saved products yet</h3>
        <p>Save a product while exploring and it will be kept with your account.</p>
        <button class="button button-secondary" type="button" data-action="continue-shopping">Explore products</button></div>`,
    profile: `
      <p class="dashboard-section-intro">Manage the profile details linked to your Velmora account.</p>
      <form class="account-form account-profile-form dashboard-form" id="profileForm">
        <label for="profileDisplayName">Full name</label>
        <input id="profileDisplayName" name="displayName" type="text" autocomplete="name" minlength="2" maxlength="80" value="${escapeHtml(currentUser.displayName)}" required>
        <label for="profileEmail">Email address</label>
        <input id="profileEmail" type="email" value="${escapeHtml(currentUser.email)}" readonly aria-describedby="profileEmailHint">
        <p class="account-hint" id="profileEmailHint">Email changes are managed through account support.</p>
        <button class="button button-primary" type="submit">Save profile</button>
      </form>`,
    addresses: unavailableCard(
      'Delivery addresses',
      'No address book is configured. We will not store delivery details in the browser or use the legacy checkout session as an account address.',
      'A customer-owned address table with RLS and address-management endpoints'
    ),
    payments: unavailableCard(
      'Payment methods and transactions',
      'Customer saved-payment methods are not configured. Vendor payout accounts are managed in the Vendor Wallet.',
      'A payment provider, signed payment webhooks, and customer-scoped transaction records'
    ),
    notifications: renderSocialNotifications(),
    messages: renderSocialInbox(),
    reviews: unavailableCard(
      'Product reviews',
      'Product ratings shown in the storefront are catalogue content; customer reviews are not collected or linked to purchases.',
      'A purchase-verified review system and customer-scoped review records'
    ),
    security: `
      <div class="dashboard-security-summary"><span class="dashboard-pill${currentUser.emailVerified ? ' is-verified' : ''}">
        ${currentUser.emailVerified ? 'Email verified' : 'Email not verified'}</span>
        <p>${currentUser.emailVerified ? 'Your email address is confirmed.' : 'Confirm your email to complete account verification.'}</p></div>
      <form class="account-form dashboard-form" id="passwordChangeForm">
        <h3>Change password</h3>
        <label for="currentAccountPassword">Current password</label>
        <input id="currentAccountPassword" name="currentPassword" type="password" autocomplete="current-password" maxlength="128" required>
        <label for="newAccountPassword">New password</label>
        <input id="newAccountPassword" name="newPassword" type="password" autocomplete="new-password" minlength="12" maxlength="128" required>
        <label for="confirmAccountPassword">Confirm new password</label>
        <input id="confirmAccountPassword" name="confirmPassword" type="password" autocomplete="new-password" minlength="12" maxlength="128" required>
        <p class="account-hint">Use at least 12 characters. Other active sessions will be signed out.</p>
        <button class="button button-primary" type="submit">Update password</button>
      </form>
      <div class="dashboard-signout"><div><h3>Sign out</h3><p>End this session on the current device.</p></div>
        <button class="button button-secondary" type="button" data-action="logout">Sign out</button></div>`
  };

  return `
    <div class="customer-dashboard">
      <aside class="dashboard-sidebar">
        <div class="dashboard-brand"><span aria-hidden="true">V</span><div><strong>VELMORA</strong><small>Customer space</small></div></div>
        <nav class="dashboard-nav" aria-label="Customer dashboard">
          ${customerDashboardSections.map((section) => `
            <button type="button" data-action="dashboard-section" data-section="${section.id}"
              aria-current="${activeSection === section.id ? 'page' : 'false'}">
              <span aria-hidden="true">${section.icon}</span>${section.label}
            </button>`).join('')}
        </nav>
        <div class="dashboard-sidebar-account"><span class="dashboard-avatar" aria-hidden="true">${escapeHtml(currentUser.displayName.slice(0, 1).toUpperCase())}</span>
          <div><strong>${escapeHtml(currentUser.displayName)}</strong><small>${escapeHtml(currentUser.email)}</small></div></div>
      </aside>
      <div class="dashboard-main">
        <header class="dashboard-topbar"><div><span class="section-kicker">CUSTOMER DASHBOARD</span>
          <h2 id="shopDialogTitle">${activeItem.label}</h2></div>
          <span class="dashboard-pill${currentUser.emailVerified ? ' is-verified' : ''}">${currentUser.emailVerified ? 'Verified account' : 'Email unverified'}</span></header>
        <main class="dashboard-content" aria-live="polite">
          ${renderAccountSuccessNotice()}
          ${sections[activeSection]}
        </main>
      </div>
    </div>`;
}

function renderAccountDialog() {
  if (!supabaseReady) {
    return `
      <h2 id="shopDialogTitle">${supabaseInitError ? 'Account service unavailable' : 'Connecting to accounts'}</h2>
      <div class="shop-notice">
        <span class="shop-notice-icon" aria-hidden="true">${supabaseInitError ? '!' : '◇'}</span>
        <div><h3>${supabaseInitError ? 'Supabase Auth could not be reached.' : 'Preparing secure account access.'}</h3>
          <p>${escapeHtml(supabaseInitError || 'Please wait while your account service connects.')}</p></div>
      </div>
      ${supabaseInitError
    ? '<button class="button button-primary" type="button" data-action="retry-account-service">Retry connection</button>'
    : ''}
      <button class="shop-text-button" type="button" data-action="continue-shopping">Continue browsing</button>`;
  }

  const vendorProductPanel = () => {
    if (currentUser.accountType !== 'vendor' || currentUser.vendorStatus !== 'approved') return '';
    if (!apiAvailable) {
      return `<section class="account-dashboard-section"><h3 class="account-orders-heading">Seller tools unavailable</h3>
        <p class="account-hint">The marketplace API is offline. Product changes cannot be saved right now.</p></section>`;
    }
    if (state.vendorWorkspaceLoading) {
      return '<section class="account-dashboard-section" role="status">Loading your seller workspace…</section>';
    }
    if (state.vendorWorkspaceError) {
      return `<section class="account-dashboard-section"><p class="dashboard-error" role="alert">${escapeHtml(state.vendorWorkspaceError)}</p>
        <button class="shop-text-button" type="button" data-action="retry-vendor-workspace">Try again</button></section>`;
    }
    return `
      <section class="account-dashboard-section" aria-labelledby="vendorProductsHeading">
        <h3 class="account-orders-heading">Your store profile</h3>
        <form class="account-form" id="vendorProfileForm">
          <label for="vendorProfileDescription">Store description</label>
          <textarea id="vendorProfileDescription" name="description" maxlength="1000" rows="3" required>${escapeHtml(state.vendorProfile?.description || '')}</textarea>
          <label for="vendorProfileLocation">Location</label>
          <input id="vendorProfileLocation" name="location" maxlength="120" value="${escapeHtml(state.vendorProfile?.location || '')}" required>
          <button class="button button-secondary shop-wide-button" type="submit">Save store profile</button>
        </form>
        <h3 class="account-orders-heading" id="vendorProductsHeading">Your product catalogue</h3>
        ${state.vendorProducts.length ? `
          <div class="account-orders">
            ${state.vendorProducts.map((product) => `
              <article class="account-order vendor-product-row">
                <span><strong>${escapeHtml(product.name)}</strong>
                  <small>${formatPrice(Number(product.price))} · ${product.stockQuantity} in stock${product.active ? '' : ' · archived'}</small></span>
                ${product.active ? `<button class="shop-text-button" type="button"
                  data-action="archive-vendor-product" data-id="${product.id}">Archive</button>` : ''}
              </article>`).join('')}
          </div>` : '<p class="account-hint">You have not listed any products yet.</p>'}
        <h3 class="account-orders-heading">Add a product</h3>
        <form class="account-form" id="vendorProductForm">
          <label for="vendorProductName">Product name</label>
          <input id="vendorProductName" name="name" type="text" minlength="2" maxlength="160" required>
          <label for="vendorProductCategory">Category</label>
          <input id="vendorProductCategory" name="category" type="text" minlength="2" maxlength="50" required>
          <label for="vendorProductDescription">Description</label>
          <textarea id="vendorProductDescription" name="description" minlength="10" maxlength="2000" rows="3" required></textarea>
          <div class="vendor-product-fields">
            <div><label for="vendorProductPrice">Price (NGN)</label>
              <input id="vendorProductPrice" name="price" type="number" min="0" max="9999999999.99" step="0.01" required></div>
            <div><label for="vendorProductOriginalPrice">Compare-at price (NGN)</label>
              <input id="vendorProductOriginalPrice" name="originalPrice" type="number" min="0" max="9999999999.99" step="0.01" required></div>
            <div><label for="vendorProductStock">Available stock</label>
              <input id="vendorProductStock" name="stockQuantity" type="number" min="0" max="100000" step="1" required></div>
            <div><label for="vendorProductRating">Rating</label>
              <input id="vendorProductRating" name="rating" type="number" min="0" max="5" step="0.1" value="0" required></div>
          </div>
          <label for="vendorProductAccent">Product accent</label>
          <input id="vendorProductAccent" name="accent" type="color" value="#00e5a8" required>
          <button class="button button-primary shop-wide-button" type="submit">Add product</button>
        </form>
        <p class="account-hint">Listings use current server-side prices and stock. Product photography and payment processing are not configured yet.</p>
        <h3 class="account-orders-heading">Your Reels</h3>
        ${state.vendorReels.length ? `
          <div class="account-orders">
            ${state.vendorReels.map((reel) => `
              <article class="account-order vendor-product-row">
                <span><strong>${escapeHtml(reel.caption || 'Product video')}</strong>
                  <small class="order-status">${escapeHtml(reel.status.replaceAll('_', ' '))}</small></span>
                ${reel.status !== 'removed' ? `<button class="shop-text-button is-danger" type="button"
                  data-action="remove-vendor-reel" data-id="${escapeHtml(reel.id)}">Remove</button>` : ''}
              </article>`).join('')}
          </div>` : '<p class="account-hint">You have not submitted any Reels.</p>'}
        <h3 class="account-orders-heading">Your photo posts</h3>
        ${state.vendorPhotos.length ? `<div class="account-orders">
          ${state.vendorPhotos.map((photo) => `<article class="account-order vendor-product-row">
            <span><strong>${escapeHtml(photo.caption || photo.productName || 'Photo post')}</strong>
              <small class="order-status">${escapeHtml(photo.status.replaceAll('_', ' '))}${photo.productName ? ` · ${escapeHtml(photo.productName)}` : ''}</small>
              ${photo.displayUrl ? `<img class="vendor-dashboard-photo" src="${escapeHtml(photo.displayUrl)}" alt="${escapeHtml(photo.caption || 'Vendor photo')}">` : ''}
            </span>
            <button class="shop-text-button is-danger" type="button" data-action="remove-vendor-photo"
              data-id="${escapeHtml(photo.id)}">Remove</button>
          </article>`).join('')}
        </div>` : '<p class="account-hint">No photo posts yet.</p>'}
        <h3 class="account-orders-heading">Share a photo</h3>
        <form class="account-form" id="vendorPhotoForm">
          <label for="vendorPhotoCaption">Caption</label>
          <textarea id="vendorPhotoCaption" name="caption" maxlength="2000" rows="3"></textarea>
          <label for="vendorPhotoProduct">Tag a product (optional)</label>
          <select id="vendorPhotoProduct" name="productId">
            <option value="">No product</option>
            ${state.vendorProducts.filter((product) => product.active).map((product) => `
              <option value="${product.id}">${escapeHtml(product.name)}</option>`).join('')}
          </select>
          <label for="vendorPhotoFile">Photo (JPEG, PNG, or WebP, up to 10 MB)</label>
          <input id="vendorPhotoFile" name="photo" type="file" accept="image/jpeg,image/png,image/webp" required>
          <button class="button button-primary shop-wide-button" type="submit">Submit photo for review</button>
          <p class="reel-upload-note">Photos are stored locally for development only and remain private until approved.</p>
        </form>
        <h3 class="account-orders-heading">Share a shoppable Reel</h3>
        ${state.reelUploadsEnabled ? state.vendorProducts.some((product) => product.active) ? `
          <form class="account-form" id="vendorReelForm">
            <label for="vendorReelCaption">Caption (optional)</label>
            <textarea id="vendorReelCaption" name="caption" maxlength="2000" rows="3"></textarea>
            <fieldset class="reel-product-choices">
              <legend>Tag 1–5 products from your active catalog</legend>
              ${state.vendorProducts.filter((product) => product.active).map((product) => `
                <label class="reel-product-choice">
                  <input type="checkbox" name="productIds" value="${product.id}">
                  <span>${escapeHtml(product.name)} · ${formatPrice(Number(product.price))}</span>
                </label>`).join('')}
            </fieldset>
            <label for="vendorReelVideo">Video (MP4 or WebM, up to 25 MB)</label>
            <input id="vendorReelVideo" name="video" type="file" accept="video/mp4,video/webm" required>
            <button class="button button-primary shop-wide-button" type="submit">Submit Reel for review</button>
            <p class="reel-upload-note">Local uploads are for development only. Videos are not public until an administrator approves them.</p>
          </form>` : '<p class="account-hint">List an active product before creating a shoppable Reel.</p>'
          : '<p class="account-hint">Video uploads are disabled because no production media provider is configured.</p>'}
      </section>`;
  };

  const adminVendorPanel = () => {
    if (!currentUser.isAdmin) return '';
    if (!apiAvailable) {
      return `<section class="account-dashboard-section"><h3 class="account-orders-heading">Review queues unavailable</h3>
        <p class="account-hint">The marketplace API is offline. Administrative changes cannot be made.</p></section>`;
    }
    if (state.adminWorkspaceLoading) {
      return '<section class="account-dashboard-section" role="status">Loading moderation queues…</section>';
    }
    if (state.adminWorkspaceError) {
      return `<section class="account-dashboard-section"><p class="dashboard-error" role="alert">${escapeHtml(state.adminWorkspaceError)}</p>
        <button class="shop-text-button" type="button" data-action="retry-admin-workspace">Try again</button></section>`;
    }
    return `
      <section class="account-dashboard-section" aria-labelledby="vendorReviewHeading">
        <h3 class="account-orders-heading" id="vendorReviewHeading">Vendor applications</h3>
        ${state.pendingVendors.length ? `
          <div class="account-orders">
            ${state.pendingVendors.map((vendor) => `
              <article class="account-order">
                <span><strong>${escapeHtml(vendor.businessName)}</strong>
                  <small>${escapeHtml(vendor.displayName)} · ${escapeHtml(vendor.email)}</small></span>
                <span class="vendor-review-actions">
                  <button class="shop-text-button" type="button" data-action="review-vendor"
                    data-id="${escapeHtml(vendor.id)}" data-status="approved">Approve</button>
                  <button class="shop-text-button is-danger" type="button" data-action="review-vendor"
                    data-id="${escapeHtml(vendor.id)}" data-status="rejected">Reject</button>
                </span>
              </article>`).join('')}
          </div>` : '<p class="account-hint">There are no vendor applications awaiting review.</p>'}
        <h3 class="account-orders-heading">Reels awaiting review</h3>
        ${state.pendingReels.length ? `
          <div class="account-orders">
            ${state.pendingReels.map((reel) => `
              <article class="account-order reel-review-card">
                <span><strong>${escapeHtml(reel.vendorName)}</strong>
                  <small>${escapeHtml(reel.caption || 'No caption')}</small></span>
                <video class="reel-review-video" controls preload="none" aria-label="Review video from ${escapeHtml(reel.vendorName)}">
                  <source src="${escapeHtml(reel.mediaUrl)}" type="${escapeHtml(reel.mediaType)}">
                </video>
                <span class="vendor-review-actions">
                  <button class="shop-text-button" type="button" data-action="review-reel"
                    data-id="${escapeHtml(reel.id)}" data-status="approved">Approve</button>
                  <button class="shop-text-button is-danger" type="button" data-action="review-reel"
                    data-id="${escapeHtml(reel.id)}" data-status="rejected">Reject</button>
                </span>
              </article>`).join('')}
          </div>` : '<p class="account-hint">There are no Reels awaiting review.</p>'}
        <h3 class="account-orders-heading">Vendor photos awaiting review</h3>
        ${state.pendingPhotos.length ? `<div class="account-orders">
          ${state.pendingPhotos.map((photo) => `<article class="account-order reel-review-card">
            <span><strong>${escapeHtml(photo.vendorName)}</strong>
              <small>${escapeHtml(photo.caption || 'No caption')}${photo.productName ? ` · ${escapeHtml(photo.productName)}` : ''}</small></span>
            <img class="vendor-review-photo" src="${escapeHtml(photo.displayUrl)}" alt="Photo submitted by ${escapeHtml(photo.vendorName)}" loading="lazy">
            <span class="vendor-review-actions">
              <button class="shop-text-button" type="button" data-action="review-vendor-photo"
                data-id="${escapeHtml(photo.id)}" data-status="approved">Approve</button>
              <button class="shop-text-button is-danger" type="button" data-action="review-vendor-photo"
                data-id="${escapeHtml(photo.id)}" data-status="rejected">Reject</button>
            </span>
          </article>`).join('')}
        </div>` : '<p class="account-hint">There are no vendor photos awaiting review.</p>'}
        <h3 class="account-orders-heading">Reel reports</h3>
        ${state.pendingReelReports.length ? `
          <div class="account-orders">
            ${state.pendingReelReports.map((report) => `
              <article class="account-order reel-report-item">
                <span><strong>${escapeHtml(report.reason)}</strong>
                  <small>${escapeHtml(report.vendorName)} · ${escapeHtml(report.caption || 'No caption')}</small>
                  ${report.details ? `<small>${escapeHtml(report.details)}</small>` : ''}</span>
                <span class="vendor-review-actions">
                  <button class="shop-text-button" type="button" data-action="resolve-reel-report"
                    data-id="${report.id}" data-status="dismiss">Dismiss</button>
                  <button class="shop-text-button is-danger" type="button" data-action="resolve-reel-report"
                    data-id="${report.id}" data-status="remove">Remove Reel</button>
                </span>
              </article>`).join('')}
          </div>` : '<p class="account-hint">There are no pending Reel reports.</p>'}
        <h3 class="account-orders-heading">Marketplace orders</h3>
        ${state.adminOrders.length ? `
          <div class="account-orders">
            ${state.adminOrders.map((order) => `
              <article class="account-order admin-order-row">
                <span>
                  <strong>${escapeHtml(order.reference)}</strong>
                  <small>${escapeHtml(order.contactEmail)} · ${formatPrice(Number(order.subtotal))}</small>
                  <small class="order-status">${escapeHtml(order.status.replaceAll('_', ' '))}</small>
                </span>
                <label class="admin-order-status">
                  <span>Status</span>
                  <select data-admin-order-status="${escapeHtml(order.id)}">
                    ${['pending_payment', 'cancelled', 'refunded'].map((status) => `
                      <option value="${status}" ${order.status === status ? 'selected' : ''}>${escapeHtml(status.replaceAll('_', ' '))}</option>`).join('')}
                  </select>
                </label>
                <button class="shop-text-button" type="button" data-action="update-order-status"
                  data-id="${escapeHtml(order.id)}">Update</button>
              </article>`).join('')}
          </div>` : '<p class="account-hint">There are no marketplace orders yet.</p>'}
      </section>`;
  };

  if (state.accountMode === 'verification-sent') {
    return `
      <span class="section-kicker">ACCOUNT SECURITY</span>
      <h2 id="shopDialogTitle">Verify your email</h2>
      ${renderAccountSuccessNotice()}
      <div class="shop-notice">
        <span class="shop-notice-icon" aria-hidden="true">✉</span>
        <div><h3>Check your inbox</h3>
          <p>Check your inbox and spam folder for a verification link. If it does not arrive, try resending. Email delivery must be configured in Supabase Auth. The link expires after 24 hours.</p></div>
      </div>
      <form class="account-form" id="verificationResendForm">
        <label for="verificationEmail">Email address</label>
        <input id="verificationEmail" name="email" type="email" autocomplete="email" maxlength="254"
          value="${escapeHtml(state.verificationEmail)}" required>
        <button class="button button-primary shop-wide-button" type="submit">Resend verification email</button>
      </form>
      ${state.verificationNotice ? `<p class="account-auth-feedback is-${state.verificationNoticeType || 'warning'}" role="${state.verificationNoticeType === 'error' ? 'alert' : 'status'}">${escapeHtml(state.verificationNotice)}</p>` : ''}
      <button class="account-back-button" type="button" data-action="account-mode" data-mode="login">Back to sign in</button>`;
  }

  if (state.accountMode === 'reset') {
    return `
      <span class="section-kicker">ACCOUNT SECURITY</span>
      <h2 id="shopDialogTitle">Choose a new password</h2>
      <p class="account-hint account-type-prompt">Use at least 12 characters. Reset links expire after 30 minutes and can only be used once.</p>
      <form class="account-form" id="passwordResetForm">
        <label for="newPassword">New password</label>
        <input id="newPassword" name="password" type="password" autocomplete="new-password" minlength="12" maxlength="128" required>
        <label for="confirmPassword">Confirm new password</label>
        <input id="confirmPassword" name="confirmPassword" type="password" autocomplete="new-password" minlength="12" maxlength="128" required>
        <button class="button button-primary shop-wide-button" type="submit">Change password</button>
      </form>
      <button class="account-back-button" type="button" data-action="account-mode" data-mode="recover">Request a new reset link</button>`;
  }

  if (currentUser) {
    if (currentUser.isAdmin) {
      return `
        <div class="role-dashboard admin-dashboard">
          <header class="role-dashboard-header">
            <div><span class="section-kicker">VELMORA OPERATIONS</span>
              <h2 id="shopDialogTitle">Admin review center</h2>
              <p>Moderate applications and community content using live review queues.</p></div>
            <span class="dashboard-pill is-verified">Administrator</span>
          </header>
          ${renderAccountSuccessNotice()}
          <div class="dashboard-stat-grid role-dashboard-stats">
            <article class="dashboard-stat"><span>Vendor applications</span>
              <strong>${state.adminWorkspaceLoaded ? state.pendingVendors.length : '—'}</strong>
              <small>awaiting review</small></article>
            <article class="dashboard-stat"><span>Reels</span>
              <strong>${state.adminWorkspaceLoaded ? state.pendingReels.length : '—'}</strong>
              <small>awaiting review</small></article>
            <article class="dashboard-stat"><span>Reports</span>
              <strong>${state.adminWorkspaceLoaded ? state.pendingReelReports.length : '—'}</strong>
              <small>awaiting action</small></article>
          </div>
          ${adminVendorPanel()}
          <div class="dashboard-overview-grid role-dashboard-unavailable">
            ${renderUnavailableDashboardFeature('Platform analytics', 'Revenue and conversion analytics require confirmed sales and reporting data.', 'Admin analytics endpoints')}
            ${renderUnavailableDashboardFeature('Delivery tracking', 'Carrier tracking and shipment events are not configured.', 'Shipping provider integration')}
          </div>
          <div class="dashboard-signout"><div><h3>Signed in as ${escapeHtml(currentUser.displayName)}</h3>
            <p>${escapeHtml(currentUser.email)}</p></div>
            <button class="button button-secondary" type="button" data-action="logout">Sign out</button></div>
        </div>`;
    }
    if (currentUser.accountType === 'customer') return renderCustomerDashboard();
    const vendorAccount = currentUser.accountType === 'vendor';
    const vendorStatus = currentUser.vendorStatus || 'pending_review';
    const vendorStatusMessage = {
      pending_review: 'Your vendor application is awaiting review. Seller tools will be available after approval.',
      approved: 'Your vendor account is approved. You can manage your product catalogue below.',
      rejected: 'Your vendor application was not approved. Contact Velmora support for next steps.'
    }[vendorStatus] || 'Your vendor application status is unavailable.';
    return `
      <div class="role-dashboard vendor-dashboard">
      <header class="role-dashboard-header">
        <div><span class="section-kicker">SELLER WORKSPACE</span>
          <h2 id="shopDialogTitle">${escapeHtml(currentUser.businessName || 'Your store')}</h2>
          <p>Manage your catalogue and shoppable content in one place.</p></div>
        <span class="dashboard-pill">${escapeHtml(vendorStatus.replaceAll('_', ' '))}</span>
      </header>
      ${renderAccountSuccessNotice()}
      <div class="dashboard-stat-grid role-dashboard-stats" aria-label="Seller workspace summary">
        <article class="dashboard-stat"><span>Catalogue listings</span>
          <strong>${state.vendorWorkspaceLoaded ? state.vendorProducts.filter((product) => product.active).length : '—'}</strong>
          <small>active products</small></article>
        <article class="dashboard-stat"><span>Available wallet</span>
          <strong>${state.vendorWallet ? formatPrice(Number(state.vendorWallet.wallet.available)) : '—'}</strong>
          <small>${state.vendorWallet ? `${formatPrice(Number(state.vendorWallet.wallet.pending))} pending` : 'vendor earnings'}</small></article>
        <a class="dashboard-stat" href="/wallet.html">
          <span>Vendor wallet</span><strong>View</strong><small>banking, withdrawals and records</small></a>
        <article class="dashboard-stat"><span>Shoppable Reels</span>
          <strong>${state.vendorWorkspaceLoaded ? state.vendorReels.length : '—'}</strong>
          <small>your submissions</small></article>
        <button class="dashboard-stat" type="button" data-action="dashboard-section" data-section="messages">
          <span>Messages</span><strong>${state.socialInbox.length}</strong><small>open inbox</small></button>
        <button class="dashboard-stat" type="button" data-action="dashboard-section" data-section="notifications">
          <span>Notifications</span><strong>${state.socialNotifications.filter((item) => !item.readAt).length}</strong><small>view activity</small></button>
      </div>
      <div class="shop-notice">
        <span class="shop-notice-icon" aria-hidden="true">✓</span>
        <div>
          <span class="account-type-badge">${vendorAccount ? 'Vendor account' : 'Customer account'}</span>
          <h3>${escapeHtml(currentUser.displayName)}</h3>
          <p>${escapeHtml(currentUser.email)}</p>
          <p class="account-hint">${currentUser.emailVerified ? 'Email verified' : 'Email not verified'}</p>
          <p class="account-member-since">Member since ${escapeHtml(
    currentUser.createdAt ? new Date(currentUser.createdAt).toLocaleDateString() : 'recently'
  )}</p>
          ${vendorAccount
    ? `<p><strong>${escapeHtml(currentUser.businessName || '')}</strong></p>
             <p class="account-vendor-status">Seller status: ${escapeHtml(vendorStatus.replaceAll('_', ' '))}</p>`
    : ''}
        </div>
      </div>
      <h3 class="account-orders-heading">Profile details</h3>
      <form class="account-form account-profile-form" id="profileForm">
        <label for="profileDisplayName">${vendorAccount ? 'Your full name' : 'Your name'}</label>
        <input id="profileDisplayName" name="displayName" type="text" autocomplete="name"
          minlength="2" maxlength="80" value="${escapeHtml(currentUser.displayName)}" required>
        ${vendorAccount ? `
          <label for="profileBusinessName">Business or store name</label>
          <input id="profileBusinessName" name="businessName" type="text" autocomplete="organization"
            minlength="2" maxlength="120" value="${escapeHtml(currentUser.businessName || '')}" required>` : ''}
        <label for="profileEmail">Email address</label>
        <input id="profileEmail" type="email" value="${escapeHtml(currentUser.email)}" readonly aria-describedby="profileEmailHint">
        <p class="account-hint" id="profileEmailHint">Contact support if you need to change your email address.</p>
        <button class="button button-secondary shop-wide-button" type="submit">Save profile</button>
      </form>
      <h3 class="account-orders-heading">Password security</h3>
      <form class="account-form" id="passwordChangeForm">
        <label for="currentAccountPassword">Current password</label>
        <input id="currentAccountPassword" name="currentPassword" type="password" autocomplete="current-password" maxlength="128" required>
        <label for="newAccountPassword">New password</label>
        <input id="newAccountPassword" name="newPassword" type="password" autocomplete="new-password" minlength="12" maxlength="128" required>
        <label for="confirmAccountPassword">Confirm new password</label>
        <input id="confirmAccountPassword" name="confirmPassword" type="password" autocomplete="new-password" minlength="12" maxlength="128" required>
        <p class="account-hint">Use at least 12 characters. Other active sessions will be signed out.</p>
        <button class="button button-secondary shop-wide-button" type="submit">Update password</button>
      </form>
      ${vendorAccount ? `<p class="account-hint account-vendor-note">${escapeHtml(vendorStatusMessage)}</p>` : ''}
      <div class="social-workspace-tabs" role="group" aria-label="Social workspace">
        <button class="button button-secondary" type="button" data-action="dashboard-section" data-section="messages">Messages</button>
        <button class="button button-secondary" type="button" data-action="dashboard-section" data-section="notifications">Notifications</button>
        <button class="shop-text-button" type="button" data-action="dashboard-section" data-section="overview">Seller tools</button>
      </div>
      ${state.dashboardSection === 'messages'
    ? `<section class="account-dashboard-section"><h3 class="account-orders-heading">Customer messages</h3>${renderSocialInbox()}</section>`
    : state.dashboardSection === 'notifications'
      ? `<section class="account-dashboard-section"><h3 class="account-orders-heading">Store notifications</h3>${renderSocialNotifications()}</section>`
      : vendorProductPanel()}
      <div class="dashboard-signout"><div><h3>Password and profile settings</h3>
        <p>Update account details or end this session.</p></div>
        <button class="button button-secondary" type="button" data-action="logout">Sign out</button></div>
      </div>`;
  }

  if (state.accountMode === 'recover') {
    return `
      <span class="section-kicker">ACCOUNT SECURITY</span>
      <h2 id="shopDialogTitle">Reset your password</h2>
      <p class="account-hint account-type-prompt">Enter the email address for your Velmora account. If it matches an account, we’ll send a secure reset link.</p>
      <form class="account-form" id="passwordRecoveryForm">
        <label for="recoveryEmail">Email address</label>
        <input id="recoveryEmail" name="email" type="email" autocomplete="email" maxlength="254" required>
        <button class="button button-primary shop-wide-button" type="submit">Send reset link</button>
      </form>
      <button class="account-back-button" type="button" data-action="account-mode" data-mode="login">← Back to sign in</button>`;
  }

  if (state.accountMode === 'recovery-sent') {
    return `
      <span class="section-kicker">ACCOUNT SECURITY</span>
      <h2 id="shopDialogTitle">Check your inbox</h2>
      <div class="shop-notice">
        <span class="shop-notice-icon" aria-hidden="true">✉</span>
        <div><h3>Recovery request received</h3>
          <p>If an account matches that email, a password reset link will be sent shortly. Check your inbox and spam folder.</p></div>
      </div>
      <button class="button button-secondary shop-wide-button" type="button" data-action="account-mode" data-mode="login">Back to sign in</button>`;
  }

  const registering = state.accountMode === 'register';
  if (registering && !state.accountType) {
    return `
      <h2 id="shopDialogTitle">Create your Velmora account</h2>
      <div class="account-mode-switch" role="group" aria-label="Account action">
        <button type="button" data-action="account-mode" data-mode="login" aria-pressed="false">Sign in</button>
        <button type="button" data-action="account-mode" data-mode="register" aria-pressed="true">Sign up</button>
      </div>
      <p class="account-hint account-type-prompt">Choose the account that matches how you’ll use Velmora.</p>
      <div class="account-type-switch" role="group" aria-label="Choose account type">
        <button type="button" data-action="account-type" data-type="customer">
          <span aria-hidden="true">◇</span>
          <strong>Sign up as a customer</strong>
          <small>Discover products, save favorites and shop independent brands.</small>
          <span class="account-type-cta">Create customer account <span aria-hidden="true">→</span></span>
        </button>
        <button type="button" data-action="account-type" data-type="vendor">
          <span aria-hidden="true">✦</span>
          <strong>Sign up as a vendor</strong>
          <small>Apply to introduce your business to the Velmora marketplace.</small>
          <span class="account-type-cta">Apply as a vendor <span aria-hidden="true">→</span></span>
        </button>
      </div>
      <p class="demo-disclaimer">Vendor accounts are reviewed before seller tools become available.</p>`;
  }

  return `
    <h2 id="shopDialogTitle">${registering
    ? (state.accountType === 'vendor' ? 'Create a vendor account' : 'Create a customer account')
    : 'Welcome back'}</h2>
    ${renderAccountSuccessNotice()}
    <div class="account-mode-switch" role="group" aria-label="Account action">
      <button type="button" data-action="account-mode" data-mode="login" aria-pressed="${!registering}">Sign in</button>
      <button type="button" data-action="account-mode" data-mode="register" aria-pressed="${registering}">Sign up</button>
    </div>
    ${registering ? `
      <button class="account-back-button" type="button" data-action="account-types">← Choose a different account type</button>
      <p class="account-hint account-type-prompt">${state.accountType === 'vendor'
    ? 'Apply to join our marketplace as an independent seller.'
    : 'Create an account to save favorites and keep track of your orders.'}</p>` : ''}
    <form class="account-form" id="accountForm">
      <p id="accountFormFeedback" class="account-auth-feedback is-error" role="alert"
        ${state.accountFormError ? '' : 'hidden'}>${escapeHtml(state.accountFormError)}</p>
      ${registering ? `
        <label for="accountName">${state.accountType === 'vendor' ? 'Your full name' : 'Your name'}</label>
        <input id="accountName" name="displayName" type="text" autocomplete="name" minlength="2" maxlength="80" required>
        ${state.accountType === 'vendor' ? `
          <label for="businessName">Business or store name</label>
          <input id="businessName" name="businessName" type="text" autocomplete="organization" minlength="2" maxlength="120" required>
          <p class="account-hint">Vendor accounts are reviewed before seller tools become available.</p>` : ''}` : ''}
      <label for="accountEmail">Email address</label>
      <input id="accountEmail" name="email" type="email" autocomplete="email" maxlength="254" required>
      <label for="accountPassword">Password</label>
      <input id="accountPassword" name="password" type="password"
        autocomplete="${registering ? 'new-password' : 'current-password'}"
        minlength="${registering ? '12' : '1'}" maxlength="128" required>
      ${registering ? '<p class="account-hint">Use at least 12 characters. Never reuse a password from another site.</p>' : ''}
      <button class="button button-primary shop-wide-button" type="submit">${registering ? 'Create account' : 'Sign in'}</button>
    </form>
    ${registering ? '' : '<button class="account-recovery-link" type="button" data-action="account-mode" data-mode="recover">Forgot your password?</button>'}
    <p class="demo-disclaimer">Account credentials are handled by Supabase Auth. Use a unique password.</p>`;
}

function renderCurrencyDialog() {
  return `
    <h2 id="shopDialogTitle">Choose a currency</h2>
    <p class="dialog-intro">NGN prices are the source prices. Other currencies are approximate display conversions for this demo.</p>
    <div class="currency-options">
      ${Object.entries(currencies).map(([code, currency]) => `
        <button class="currency-option${state.currency === code ? ' is-selected' : ''}" type="button"
          data-action="set-currency" data-currency="${code}" aria-pressed="${state.currency === code}">
          <span><strong>${code} ${currency.symbol}</strong><small>${currency.label}</small></span>
          <span class="currency-check" aria-hidden="true">${state.currency === code ? '✓' : ''}</span>
        </button>`).join('')}
    </div>`;
}

function renderDialog() {
  const content = document.getElementById('shopDialogContent');
  if (!content) return;
  const dialog = getDialog();
  const accountDashboard = state.activeDialog === 'account'
    && Boolean(currentUser)
    && (currentUser.isAdmin || ['customer', 'vendor'].includes(currentUser.accountType));
  dialog?.classList.toggle('shop-dialog-dashboard', accountDashboard);
  dialog?.classList.toggle(
    'shop-dialog-video-viewer',
    state.activeDialog === 'vendor-store' && state.vendorReelViewerIndex >= 0
  );

  const views = {
    cart: renderCartDialog,
    wishlist: renderWishlistDialog,
    details: renderProductDialog,
    'vendor-store': renderVendorDialog,
    currency: renderCurrencyDialog,
    account: () => `
      ${renderAccountDialog()}`,
    checkout: () => `
      <h2 id="shopDialogTitle">Checkout</h2>
      <div class="shop-notice">
        <span class="shop-notice-icon" aria-hidden="true">${apiAvailable && currentUser ? '!' : '◇'}</span>
        <div><h3>${apiAvailable
    ? currentUser ? 'Payment provider not configured.' : 'Sign in to continue.'
    : 'Checkout unavailable.'}</h3>
          <p>${apiAvailable
    ? currentUser
      ? 'The marketplace can save this order as pending payment. No payment will be taken and no shipment will be arranged.'
      : 'Sign in before creating an order. Orders remain pending until a real payment provider is configured.'
    : 'The marketplace API is offline. No order has been created; try again when the service is available.'}</p></div>
      </div>
      <div class="checkout-total"><span>Cart subtotal</span><strong>${formatPrice(getCartSubtotal())}</strong></div>
      ${!apiAvailable
    ? '<p class="account-hint">Checkout will be available when the marketplace API reconnects.</p>'
    : !currentUser
    ? '<button class="button button-primary shop-wide-button" type="button" data-action="checkout-signin">Sign in to continue</button>'
    : '<button class="button button-primary shop-wide-button" type="button" data-action="place-order">Create pending order</button>'}
      <button class="shop-text-button" type="button" data-action="back-to-cart">Return to cart</button>`,
    'order-complete': () => `
      <div class="shop-order-success">
        <span class="order-success-mark" aria-hidden="true">✓</span>
        <h2 id="shopDialogTitle">Order saved as pending payment</h2>
        <p>Order ${escapeHtml(state.orderReference)} was recorded. Nothing was charged or shipped.</p>
        <button class="button button-secondary" type="button" data-action="view-orders">View your orders</button>
        <button class="button button-primary" type="button" data-action="continue-shopping">Continue exploring</button>
      </div>`
  };

  content.innerHTML = (views[state.activeDialog] || views.cart)();
}

async function addToCart(product) {
  if (!product) return;
  if (isOutOfStock(product)) {
    showToast('This product is currently out of stock.', 'error');
    return;
  }
  const currentQuantity = state.cart[product.id] || 0;
  if (currentQuantity >= 99) {
    showToast('The demo cart limit for this product is 99.', 'error');
    return;
  }

  try {
    if (apiAvailable) {
      await apiRequest('/api/cart/items', {
        method: 'POST',
        body: JSON.stringify({ productId: product.id })
      });
    }
    state.cart[product.id] = currentQuantity + 1;
    persistState();
    updateHeader();
    renderProducts();
    showToast(`${product.name} added to cart.`, 'success');
    if (state.activeDialog === 'cart'
      || (state.activeDialog === 'account' && state.dashboardSection === 'cart')) renderDialog();
  } catch (error) {
    console.error('Could not add product to cart.', error);
    showToast(error.message || 'Could not add this product to your cart.', 'error');
  }
}

async function toggleWishlist(product) {
  if (!product) return;
  const saved = state.wishlist.includes(product.id);

  try {
    if (currentUser?.usesSupabaseAuth) {
      const request = supabaseClient.from('saved_products');
      const { error } = saved
        ? await request.delete().eq('user_id', currentUser.id).eq('product_id', String(product.id))
        : await request.insert({ user_id: currentUser.id, product_id: String(product.id) });
      if (error) throw error;
    } else if (apiAvailable) {
      await apiRequest(`/api/wishlist/items/${product.id}`, {
        method: saved ? 'DELETE' : 'PUT'
      });
    }
    state.wishlist = saved
      ? state.wishlist.filter((id) => id !== product.id)
      : [...state.wishlist, product.id];

    if (!currentUser?.usesSupabaseAuth) persistState();
    updateHeader();
    renderProducts();
    showToast(saved ? `${product.name} removed from wishlist.` : `${product.name} saved to wishlist.`, saved ? 'info' : 'success');
    if (state.activeDialog === 'wishlist' || state.activeDialog === 'details'
      || state.activeDialog === 'account') renderDialog();
  } catch (error) {
    console.error('Could not update wishlist.', error);
    showToast(error.message || 'Could not update your wishlist.', 'error');
  }
}

async function updateQuantity(product, delta) {
  if (!product) return;
  const nextQuantity = (state.cart[product.id] || 0) + delta;
  if (nextQuantity > 99) {
    showToast('The demo cart limit for this product is 99.', 'error');
    return;
  }
  try {
    if (apiAvailable) {
      if (nextQuantity <= 0) {
        await apiRequest(`/api/cart/items/${product.id}`, { method: 'DELETE' });
      } else {
        await apiRequest(`/api/cart/items/${product.id}`, {
          method: 'PATCH',
          body: JSON.stringify({ quantity: nextQuantity })
        });
      }
    }
    if (nextQuantity <= 0) {
      delete state.cart[product.id];
    } else {
      state.cart[product.id] = nextQuantity;
    }
    persistState();
    updateHeader();
    renderDialog();
  } catch (error) {
    console.error('Could not update cart quantity.', error);
    showToast(error.message || 'Could not update the cart.', 'error');
  }
}

async function placeOrder() {
  if (!getCartQuantity()) {
    state.activeDialog = 'cart';
    renderDialog();
    return;
  }
  if (!apiAvailable) {
    showToast('Checkout is unavailable while the marketplace API is offline.', 'error');
    return;
  }
  if (!currentUser) {
    state.checkoutRequiresLogin = true;
    state.accountMode = 'login';
    state.activeDialog = 'account';
    renderDialog();
    return;
  }

  let refreshError = null;
  try {
    const data = await apiRequest('/api/orders', {
      method: 'POST',
      body: JSON.stringify({})
    });
    if (!data.order?.reference) throw new Error('The order service did not return an order reference.');
    state.orderReference = data.order.reference;
    state.cart = {};
    state.orders = [];
    state.ordersLoaded = false;
    state.ordersError = '';
    persistState();
    try {
      await refreshShoppingState();
    } catch (error) {
      refreshError = error;
      console.error('Order was recorded, but account data could not be refreshed.', error);
      updateHeader();
    }

    updateHeader();
    renderProducts();
    state.activeDialog = 'order-complete';
    state.checkoutRequiresLogin = false;
    renderDialog();
    if (refreshError) {
      showToast(`Order recorded as pending payment, but cart data could not refresh: ${refreshError.message}`, 'error');
    }
  } catch (error) {
    console.error('Could not create marketplace order.', error);
    showToast(error.message || 'Could not create the order.', 'error');
  }
}

function setupProductFilters() {
  document.querySelectorAll('.filter-chip').forEach((chip) => {
    chip.setAttribute('aria-pressed', String(chip.classList.contains('active')));
    chip.addEventListener('click', () => setFilter(chip.dataset.filter || 'All'));
  });

  document.querySelectorAll('.category-card[data-category]').forEach((card) => {
    card.addEventListener('click', () => {
      const category = card.dataset.category;
      if (category) setFilter(category);
    });
  });

  const sortSelect = document.getElementById('sortProducts');
  sortSelect?.addEventListener('change', () => {
    state.sortOrder = sortSelect.value;
    if (apiAvailable) void loadProducts();
    else renderProducts();
  });
}

function setupSearch() {
  const form = document.getElementById('searchForm');
  const input = document.getElementById('productSearch');
  if (!form || !input) return;

  let searchTimer;
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    clearTimeout(searchTimer);
    state.searchTerm = input.value.trim();
    if (apiAvailable) void loadProducts();
    else renderProducts();
    document.getElementById('trending')?.scrollIntoView({ behavior: 'smooth' });
  });

  input.addEventListener('input', () => {
    state.searchTerm = input.value.trim();
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      if (apiAvailable) void loadProducts();
      else renderProducts();
    }, 250);
  });
}

function setupActionButtons() {
  document.getElementById('wishlistButton')?.addEventListener('click', () => openDialog('wishlist'));
  document.getElementById('cartButton')?.addEventListener('click', () => openDialog('cart'));
  document.getElementById('accountButton')?.addEventListener('click', () => {
    if (!currentUser && !['reset', 'verification-sent', 'recovery-sent'].includes(state.accountMode)) {
      state.accountMode = 'login';
    }
    openDialog('account');
  });
  document.getElementById('currencyButton')?.addEventListener('click', () => openDialog('currency'));

  document.getElementById('aiInfoButton')?.addEventListener('click', () => {
    const message = document.getElementById('aiMessage');
    if (message) {
      message.textContent = 'Velmora AI is a concept feature. Live recommendations will be available when the marketplace services are connected.';
    }
  });
}

function setupStoreActions() {
  document.addEventListener('click', (event) => {
    if (!(event.target instanceof Element)) return;
    const actionButton = event.target.closest('[data-action]');
    if (!actionButton) return;

    const product = actionButton.dataset.id ? getProduct(actionButton.dataset.id) : null;
    switch (actionButton.dataset.action) {
      case 'open-cart':
        openDialog('cart');
        break;
      case 'open-account':
        if (!currentUser && !['reset', 'verification-sent', 'recovery-sent'].includes(state.accountMode)) {
          state.accountMode = 'login';
        }
        openDialog('account');
        break;
      case 'open-account-section':
        if (currentUser
          && ['orders', 'track-orders', 'messages', 'notifications'].includes(actionButton.dataset.section)) {
          state.dashboardSection = actionButton.dataset.section;
          openDialog('account');
          if (state.dashboardSection === 'messages') void loadSocialInbox();
          if (state.dashboardSection === 'notifications') void loadSocialNotifications();
        } else if (!currentUser) {
          state.accountMode = 'login';
          openDialog('account');
        } else {
          showToast(['messages', 'notifications'].includes(actionButton.dataset.section)
            ? 'Messaging and account notifications are not connected yet.'
            : 'Customer order history is not available in this account.', 'error');
        }
        break;
      case 'close-dialog':
        closeDialog();
        break;
      case 'open-vendor':
        if (actionButton.dataset.vendorId) void openVendorStore(actionButton.dataset.vendorId);
        break;
      case 'vendor-store-tab':
        if (['products', 'videos', 'photos'].includes(actionButton.dataset.tab)) {
          void loadVendorStoreContent(actionButton.dataset.tab);
        }
        break;
      case 'toggle-vendor-profile-follow':
        void toggleVendorProfileFollow();
        break;
      case 'message-vendor':
        state.messageVendorId = actionButton.dataset.vendorId || '';
        state.dashboardSection = 'messages';
        if (!currentUser) state.accountMode = 'login';
        openDialog('account');
        if (currentUser) void loadSocialInbox();
        break;
      case 'open-vendor-reel':
        state.vendorReelViewerIndex = Number(actionButton.dataset.index);
        renderDialog();
        break;
      case 'close-vendor-reel':
        state.vendorReelViewerIndex = -1;
        renderDialog();
        break;
      case 'vendor-reel-previous':
        state.vendorReelViewerIndex = Math.max(0, state.vendorReelViewerIndex - 1);
        renderDialog();
        break;
      case 'vendor-reel-next':
        state.vendorReelViewerIndex = Math.min(
          state.vendorStoreReels.length - 1,
          state.vendorReelViewerIndex + 1
        );
        renderDialog();
        break;
      case 'toggle-vendor-reel-like':
        void toggleVendorReelLike(actionButton.dataset.id);
        break;
      case 'toggle-vendor-photo-like':
        void toggleVendorPhotoLike(actionButton.dataset.vendorId, actionButton.dataset.id);
        break;
      case 'toggle-vendor-photo-comments':
        void toggleVendorPhotoComments(actionButton.dataset.vendorId, actionButton.dataset.id);
        break;
      case 'open-social-conversation':
        void loadSocialConversation(actionButton.dataset.id);
        break;
      case 'load-social-inbox':
        void loadSocialInbox();
        break;
      case 'load-social-notifications':
        void loadSocialNotifications();
        break;
      case 'mark-notification-read':
        void markSocialNotification(actionButton.dataset.id);
        break;
      case 'mark-notifications-read':
        void markSocialNotification('', true);
        break;
      case 'open-social-notification':
        {
          const notificationId = actionButton.dataset.id;
          const entityId = actionButton.dataset.entityId;
          const vendorId = actionButton.dataset.vendorId;
          const eventType = actionButton.dataset.type;
          void (async () => {
            if (notificationId) await markSocialNotification(notificationId);
            if (eventType === 'message' && entityId) {
              state.dashboardSection = 'messages';
              state.selectedConversationId = entityId;
              openDialog('account');
              await loadSocialInbox();
              await loadSocialConversation(entityId);
              return;
            }
            if (!vendorId) return;
            await openVendorStore(vendorId);
            if (eventType === 'reel_like' || eventType === 'reel_comment') {
              await loadVendorStoreContent('videos');
              const index = state.vendorStoreReels.findIndex((reel) => reel.id === entityId);
              if (index >= 0) state.vendorReelViewerIndex = index;
            } else if (eventType === 'photo_like' || eventType === 'photo_comment') {
              await loadVendorStoreContent('photos');
            }
            renderDialog();
          })();
        }
        break;
      case 'copy-vendor-link':
        {
          const storeUrl = new URL(window.location.href);
          storeUrl.searchParams.set('vendor', actionButton.dataset.vendorId || '');
          storeUrl.hash = '';
          if (navigator.clipboard?.writeText) {
            void navigator.clipboard.writeText(storeUrl.href)
              .then(() => showToast('Store link copied.', 'success'))
              .catch(() => showToast(storeUrl.href));
          } else {
            showToast(storeUrl.href);
          }
        }
        break;
      case 'continue-shopping':
        closeDialog();
        document.getElementById('trending')?.scrollIntoView({ behavior: 'smooth' });
        break;
      case 'retry-catalog':
        void loadProducts();
        break;
      case 'load-more-products':
        void loadProducts({ append: true });
        break;
      case 'details':
        openDialog('details', actionButton.dataset.id);
        break;
      case 'reel-product':
        if (product) openDialog('details', actionButton.dataset.id);
        break;
      case 'add-cart':
        addToCart(product);
        break;
      case 'toggle-wishlist':
        toggleWishlist(product);
        break;
      case 'increase-quantity':
        updateQuantity(product, 1);
        break;
      case 'decrease-quantity':
        updateQuantity(product, -1);
        break;
      case 'remove-cart':
        if (product) {
          (async () => {
            try {
              if (apiAvailable) {
                await apiRequest(`/api/cart/items/${product.id}`, { method: 'DELETE' });
              }
              delete state.cart[product.id];
              persistState();
              updateHeader();
              renderProducts();
              renderDialog();
            } catch (error) {
              console.error('Could not remove product from cart.', error);
              showToast(error.message || 'Could not remove this product from your cart.', 'error');
            }
          })();
        }
        break;
      case 'checkout':
        state.activeDialog = 'checkout';
        renderDialog();
        break;
      case 'checkout-signin':
        state.checkoutRequiresLogin = true;
        state.accountMode = 'login';
        state.activeDialog = 'account';
        renderDialog();
        break;
      case 'back-to-cart':
        state.activeDialog = 'cart';
        renderDialog();
        break;
      case 'place-order':
        void placeOrder();
        break;
      case 'account-mode':
        state.accountMode = ['register', 'recover'].includes(actionButton.dataset.mode)
          ? actionButton.dataset.mode
          : 'login';
        state.accountType = null;
        state.accountFormError = '';
        state.verificationNotice = '';
        state.verificationNoticeType = '';
        renderDialog();
        break;
      case 'retry-account-service':
        void initializeSupabase();
        break;
      case 'dismiss-account-success':
        state.accountSuccessNotice = '';
        renderDialog();
        break;
      case 'dashboard-section':
        if (customerDashboardSections.some((section) => section.id === actionButton.dataset.section)) {
          state.dashboardSection = actionButton.dataset.section;
          renderDialog();
          if (['orders', 'track-orders'].includes(state.dashboardSection)) void loadCustomerOrders();
          if (state.dashboardSection === 'messages') void loadSocialInbox();
          if (state.dashboardSection === 'notifications') void loadSocialNotifications();
        }
        break;
      case 'open-order':
        if (actionButton.dataset.orderId) void loadCustomerOrderDetails(actionButton.dataset.orderId);
        break;
      case 'retry-orders':
        state.ordersLoaded = false;
        state.ordersError = '';
        void loadCustomerOrders();
        break;
      case 'retry-order-details':
        if (state.selectedOrderId) void loadCustomerOrderDetails(state.selectedOrderId);
        break;
      case 'retry-vendor-workspace':
        state.vendorWorkspaceLoaded = false;
        void loadVendorWorkspace();
        break;
      case 'retry-admin-workspace':
        state.adminWorkspaceLoaded = false;
        void loadAdminWorkspace();
        break;
      case 'view-orders':
        state.dashboardSection = 'orders';
        openDialog('account');
        break;
      case 'account-type':
        state.accountType = actionButton.dataset.type === 'vendor' ? 'vendor' : 'customer';
        state.accountFormError = '';
        renderDialog();
        break;
      case 'account-types':
        state.accountType = null;
        state.accountFormError = '';
        renderDialog();
        break;
      case 'logout':
        (async () => {
          try {
            if (currentUser?.usesSupabaseAuth) {
              const { error } = await supabaseClient.auth.signOut();
              if (error) throw error;
            } else {
              await apiRequest('/api/auth/logout', { method: 'POST', body: JSON.stringify({}) });
              currentUser = null;
              clearPrivateSocialState(true);
            }
            state.checkoutRequiresLogin = false;
            state.accountMode = 'login';
            state.activeDialog = 'account';
            renderDialog();
            showToast('You have signed out.');
          } catch (error) {
            console.error('Could not sign out.', error);
            showToast(error.message || 'Could not sign out.', 'error');
          }
        })();
        break;
      case 'archive-vendor-product':
        void archiveVendorProduct(actionButton.dataset.id);
        break;
      case 'review-vendor':
        void reviewVendorApplication(actionButton.dataset.id, actionButton.dataset.status);
        break;
      case 'update-order-status':
        {
          const orderId = actionButton.dataset.id;
          const statusSelect = [...document.querySelectorAll('[data-admin-order-status]')]
            .find((element) => element.dataset.adminOrderStatus === orderId);
          if (statusSelect instanceof HTMLSelectElement) {
            void updateAdminOrderStatus(
              orderId,
              statusSelect.value
            );
          }
        }
        break;
      case 'like-reel':
        void toggleReelLike(actionButton.dataset.id);
        break;
      case 'save-reel':
        void toggleReelSave(actionButton.dataset.id);
        break;
      case 'follow-vendor':
        void toggleVendorFollow(actionButton.dataset.id);
        break;
      case 'toggle-reel-comments':
        void toggleReelComments(actionButton.dataset.id);
        break;
      case 'report-reel':
        if (!currentUser) {
          state.accountMode = 'login';
          openDialog('account');
          showToast('Sign in to report content.');
        } else {
          toggleReelReport(actionButton.dataset.id);
        }
        break;
      case 'load-more-reels':
        void loadReels(Boolean(state.reelCursor));
        break;
      case 'delete-reel-comment':
        void deleteReelComment(actionButton.dataset.id, actionButton.dataset.commentId);
        break;
      case 'review-reel':
        void reviewVendorReel(actionButton.dataset.id, actionButton.dataset.status);
        break;
      case 'review-vendor-photo':
        void reviewVendorPhoto(actionButton.dataset.id, actionButton.dataset.status);
        break;
      case 'resolve-reel-report':
        void resolveReelReport(actionButton.dataset.id, actionButton.dataset.status);
        break;
      case 'remove-vendor-reel':
        void removeVendorReel(actionButton.dataset.id);
        break;
      case 'remove-vendor-photo':
        void removeVendorPhoto(actionButton.dataset.id);
        break;
      case 'set-currency': {
        const currency = actionButton.dataset.currency;
        if (currency && Object.prototype.hasOwnProperty.call(currencies, currency)) {
          state.currency = currency;
          persistState();
          updateHeader();
          renderProducts();
          renderDialog();
          showToast(`Prices now display in ${currencies[currency].label}. Non-NGN amounts are approximate.`);
        }
        break;
      }
      default:
        break;
    }
  });

  document.addEventListener('submit', (event) => {
    if (!(event.target instanceof HTMLFormElement)) return;
    const form = event.target;
    if (form.classList.contains('reel-comment-form')) {
      event.preventDefault();
      void submitReelComment(form);
      return;
    }
    if (form.classList.contains('reel-report-form')) {
      event.preventDefault();
      void submitReelReport(form);
      return;
    }
    if (form.classList.contains('vendor-photo-comment-form')) {
      event.preventDefault();
      void submitVendorPhotoComment(form);
      return;
    }
    if (![
      'accountForm',
      'profileForm',
      'passwordChangeForm',
      'verificationResendForm',
      'passwordRecoveryForm',
      'passwordResetForm',
      'vendorProductForm',
      'vendorReelForm',
      'vendorProfileForm',
      'vendorPhotoForm',
      'newVendorMessageForm',
      'conversationMessageForm'
    ].includes(form.id)) return;
    event.preventDefault();
    if (form.id === 'accountForm') void submitAccountForm(form);
    if (form.id === 'profileForm') void submitProfileForm(form);
    if (form.id === 'passwordChangeForm') void submitPasswordChangeForm(form);
    if (form.id === 'verificationResendForm') void submitVerificationResendForm(form);
    if (form.id === 'passwordRecoveryForm') void submitPasswordRecoveryForm(form);
    if (form.id === 'passwordResetForm') void submitPasswordResetForm(form);
    if (form.id === 'vendorProductForm') void submitVendorProductForm(form);
    if (form.id === 'vendorReelForm') void submitVendorReelForm(form);
    if (form.id === 'vendorProfileForm') void submitVendorProfileForm(form);
    if (form.id === 'vendorPhotoForm') void submitVendorPhotoForm(form);
    if (form.id === 'newVendorMessageForm') void startVendorConversation(form);
    if (form.id === 'conversationMessageForm') void submitConversationMessage(form);
  });

  const dialog = getDialog();
  dialog?.addEventListener('click', (event) => {
    if (event.target === dialog) closeDialog();
  });
  dialog?.addEventListener('close', () => {
    state.activeDialog = '';
    state.dialogProductId = null;
    const storeUrl = new URL(window.location.href);
    if (storeUrl.searchParams.has('vendor')) {
      storeUrl.searchParams.delete('vendor');
      window.history.replaceState(null, '', `${storeUrl.pathname}${storeUrl.search}${storeUrl.hash}`);
    }
  });
}

async function submitLegacyAccount(registering, email, password, metadata) {
  if (registering) {
    await apiRequest('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify({
        email,
        password,
        displayName: metadata.display_name,
        accountType: metadata.account_type,
        ...(metadata.account_type === 'vendor'
          ? { businessName: metadata.business_name }
          : {})
      })
    });
  }

  const data = await apiRequest('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email, password })
  });
  if (!data.user) throw new Error('The account service did not return a signed-in user.');
  csrfToken = data.csrfToken || csrfToken;
  currentUser = {
    ...data.user,
    accountRole: data.user.accountType,
    approvedVendor: data.user.accountType === 'vendor' && data.user.vendorStatus === 'approved',
    emailVerified: true,
    usesSupabaseAuth: false
  };
  updateHeader();
  if (data.user.accountType === 'vendor') {
    await loadVendorWorkspace();
  }
  if (state.activeDialog === 'account') loadAccountWorkspace();
  return currentUser;
}

async function initializeLegacyAccount() {
  if (!apiAvailable || currentUser) return;
  try {
    const data = await apiRequest('/api/auth/me');
    if (!data.user) return;
    currentUser = {
      ...data.user,
      accountRole: data.user.accountType,
      approvedVendor: data.user.accountType === 'vendor' && data.user.vendorStatus === 'approved',
      emailVerified: Boolean(data.user.emailVerified),
      usesSupabaseAuth: false
    };
    updateHeader();
    if (state.activeDialog === 'account') loadAccountWorkspace();
  } catch (error) {
    console.warn('Could not restore the local Velmora account session.', error);
  }
}

async function submitAccountForm(form) {
  const submitButton = form.querySelector('button[type="submit"]');
  if (!(submitButton instanceof HTMLButtonElement)) return;

  const formData = new FormData(form);
  const registering = state.accountMode === 'register';
  const email = String(formData.get('email') || '').trim().toLowerCase();
  const password = String(formData.get('password') || '');
  const feedback = form.querySelector('#accountFormFeedback');
  state.accountFormError = '';
  if (feedback instanceof HTMLElement) {
    feedback.hidden = true;
    feedback.textContent = '';
  }
  state.accountSuccessNotice = '';

  const metadata = registering ? {
    display_name: String(formData.get('displayName') || '').trim(),
    account_type: state.accountType === 'vendor' ? 'vendor' : 'customer',
    ...(state.accountType === 'vendor'
      ? { business_name: String(formData.get('businessName') || '').trim() }
      : {})
  } : undefined;

  submitButton.disabled = true;
  submitButton.textContent = registering ? 'Creating account…' : 'Signing in…';
  try {
    if (registering) {
      const { data, error } = await supabaseClient.auth.signUp({
        email,
        password,
        options: {
          data: metadata,
          emailRedirectTo: authRedirectUrl('verified')
        }
      });
      if (error) throw error;
      if (!data.user) throw new Error('Supabase did not return the newly created account.');
      if (!data.session && Array.isArray(data.user.identities) && !data.user.identities.length) {
        throw new Error('An account may already exist for this email. Try signing in or resetting your password.');
      }

      state.verificationEmail = email;
      state.accountSuccessNotice = 'Your Velmora account was created successfully.';
      if (data.session?.user) {
        state.verificationNotice = '';
        state.verificationNoticeType = '';
        state.accountMode = 'login';
        try {
          await loadSupabaseAccount(data.session.user);
        } catch (profileError) {
          console.error('The account was created, but its profile could not be loaded.', profileError);
          state.accountFormError = 'Your account was created, but its profile could not be loaded. Check the account database setup or sign in again.';
          renderDialog();
          return;
        }
        renderDialog();
        showToast('Account created successfully. Welcome to Velmora.', 'success');
      } else {
        state.verificationNotice = 'Check your inbox and spam folder for a verification link. You can resend it below if needed.';
        state.verificationNoticeType = 'success';
        state.accountMode = 'verification-sent';
        renderDialog();
        showToast('Account created successfully. Check your email to verify it.', 'success');
      }
      return;
    }

    const { data, error } = await supabaseClient.auth.signInWithPassword({ email, password });
    if (error) throw error;
    if (!data.user) throw new Error('Supabase did not return an account for this sign-in.');
    try {
      await loadSupabaseAccount(data.user);
    } catch (profileError) {
      console.error('Sign-in succeeded, but account details could not be loaded.', profileError);
      state.accountFormError = 'You signed in, but account details could not be loaded. Check the account database setup.';
      renderDialog();
      return;
    }
    state.accountMode = 'login';
    state.accountFormError = '';
    state.activeDialog = state.checkoutRequiresLogin ? 'checkout' : 'account';
    renderDialog();
    showToast('Welcome back.', 'success');
  } catch (error) {
    console.error(`Could not ${registering ? 'create account' : 'sign in'}.`, error);
    if (/Failed to fetch|NetworkError|ERR_NAME_NOT_RESOLVED/i.test(error.message || String(error))) {
      try {
        await submitLegacyAccount(registering, email, password, metadata);
        state.accountMode = 'login';
        state.accountFormError = '';
        state.activeDialog = state.checkoutRequiresLogin ? 'checkout' : 'account';
        renderDialog();
        showToast(registering ? 'Account created successfully. Welcome to Velmora.' : 'Welcome back.', 'success');
        return;
      } catch (fallbackError) {
        state.accountFormError = fallbackError.message || 'Supabase and the local account service are both unavailable.';
      }
    }
    if (!registering && /email not confirmed/i.test(error.message || '')) {
      state.verificationEmail = email;
      state.verificationNotice = 'This account still needs email verification. Check your inbox or request a new verification email below.';
      state.verificationNoticeType = 'warning';
      state.accountSuccessNotice = '';
      state.accountMode = 'verification-sent';
      renderDialog();
      return;
    }
    state.accountFormError = error.message || 'Account request failed. Please try again.';
    if (feedback instanceof HTMLElement && form.isConnected) {
      feedback.textContent = state.accountFormError;
      feedback.hidden = false;
    }
    if (form.isConnected) {
      submitButton.disabled = false;
      submitButton.textContent = registering ? 'Create account' : 'Sign in';
    }
  }
}

async function submitProfileForm(form) {
  const submitButton = form.querySelector('button[type="submit"]');
  if (!(submitButton instanceof HTMLButtonElement)) return;
  const formData = new FormData(form);
  const displayName = String(formData.get('displayName') || '').trim();
  const businessName = String(formData.get('businessName') || '').trim();

  submitButton.disabled = true;
  submitButton.textContent = 'Saving…';
  try {
    const { error: profileError } = await supabaseClient.from('profiles')
      .update({ display_name: displayName })
      .eq('id', currentUser.id);
    if (profileError) throw profileError;
    if (currentUser.vendorStatus === 'pending_review' && businessName) {
      const { error: vendorError } = await supabaseClient.from('vendor_applications')
        .update({ business_name: businessName })
        .eq('user_id', currentUser.id);
      if (vendorError) throw vendorError;
    }
    const { data, error } = await supabaseClient.auth.getUser();
    if (error) throw error;
    await loadSupabaseAccount(data.user);
    renderDialog();
    showToast('Your profile has been updated.', 'success');
  } catch (error) {
    console.error('Could not update account profile.', error);
    showToast(error.message || 'Could not update your profile.', 'error');
    submitButton.disabled = false;
    submitButton.textContent = 'Save profile';
  }
}

async function submitPasswordChangeForm(form) {
  const submitButton = form.querySelector('button[type="submit"]');
  if (!(submitButton instanceof HTMLButtonElement)) return;
  const formData = new FormData(form);
  const newPassword = String(formData.get('newPassword') || '');
  if (newPassword !== formData.get('confirmPassword')) {
    showToast('The new passwords do not match.', 'error');
    return;
  }

  submitButton.disabled = true;
  submitButton.textContent = 'Updating…';
  try {
    const { error: reauthenticationError } = await supabaseClient.auth.signInWithPassword({
      email: currentUser.email,
      password: String(formData.get('currentPassword') || '')
    });
    if (reauthenticationError) throw new Error('Your current password is incorrect.');
    const { error } = await supabaseClient.auth.updateUser({ password: newPassword });
    if (error) throw error;
    renderDialog();
    showToast('Your password has been updated.', 'success');
  } catch (error) {
    console.error('Could not update account password.', error);
    showToast(error.message || 'Could not update your password.', 'error');
    submitButton.disabled = false;
    submitButton.textContent = 'Update password';
  }
}

async function submitVerificationResendForm(form) {
  const submitButton = form.querySelector('button[type="submit"]');
  if (!(submitButton instanceof HTMLButtonElement)) return;
  const formData = new FormData(form);
  const email = String(formData.get('email') || '');
  submitButton.disabled = true;
  submitButton.textContent = 'Sending…';
  try {
    const { error } = await supabaseClient.auth.resend({
      type: 'signup',
      email,
      options: { emailRedirectTo: authRedirectUrl('verified') }
    });
    if (error) throw error;
    state.verificationEmail = email;
    state.verificationNotice = 'If the account needs verification, a new link has been sent.';
    state.verificationNoticeType = 'success';
    renderDialog();
  } catch (error) {
    console.error('Could not request an email verification link.', error);
    state.verificationNotice = error.message || 'Could not request a verification link. Please try again.';
    state.verificationNoticeType = 'error';
    renderDialog();
  }
}

async function submitVendorProductForm(form) {
  const submitButton = form.querySelector('button[type="submit"]');
  if (!(submitButton instanceof HTMLButtonElement)) return;
  const formData = new FormData(form);
  const requestBody = {
    name: formData.get('name'),
    category: formData.get('category'),
    description: formData.get('description'),
    price: formData.get('price'),
    originalPrice: formData.get('originalPrice'),
    stockQuantity: Number(formData.get('stockQuantity')),
    rating: Number(formData.get('rating')),
    accent: formData.get('accent')
  };
  submitButton.disabled = true;
  submitButton.textContent = 'Adding…';
  try {
    const data = await apiRequest('/api/vendor/products', {
      method: 'POST',
      body: JSON.stringify(requestBody)
    });
    const product = {
      ...data.product,
      id: Number(data.product.id),
      price: Number(data.product.price),
      originalPrice: Number(data.product.originalPrice),
      rating: Number(data.product.rating),
      stockQuantity: Number(data.product.stockQuantity),
      vendorName: currentUser.businessName
    };
    state.vendorProducts.unshift(product);
    products.push(product);
    renderProducts();
    renderDialog();
    showToast('Your product has been listed.', 'success');
  } catch (error) {
    console.error('Could not create vendor product.', error);
    showToast(error.message || 'Could not create this product.', 'error');
    submitButton.disabled = false;
    submitButton.textContent = 'Add product';
  }
}

async function submitVendorProfileForm(form) {
  const formData = new FormData(form);
  const description = String(formData.get('description') || '').trim();
  const location = String(formData.get('location') || '').trim();
  try {
    const data = await apiRequest('/api/vendor/profile', {
      method: 'PATCH',
      body: JSON.stringify({ description, location })
    });
    state.vendorProfile = { ...state.vendorProfile, ...data.profile };
    renderDialog();
    showToast('Store profile updated.', 'success');
  } catch (error) {
    showToast(error.message || 'Could not save your store profile.', 'error');
  }
}

async function submitVendorPhotoForm(form) {
  const submitButton = form.querySelector('button[type="submit"]');
  if (!(submitButton instanceof HTMLButtonElement)) return;
  const formData = new FormData(form);
  const photo = formData.get('photo');
  if (!(photo instanceof File) || !photo.size || photo.size > 10 * 1024 * 1024
    || !['image/jpeg', 'image/png', 'image/webp'].includes(photo.type)) {
    showToast('Choose a JPEG, PNG, or WebP photo under 10 MB.', 'error');
    return;
  }
  submitButton.disabled = true;
  submitButton.textContent = 'Uploading…';
  let photoId = '';
  try {
    const created = await apiRequest('/api/vendor/photos', {
      method: 'POST',
      body: JSON.stringify({
        caption: formData.get('caption'),
        productId: formData.get('productId') || null
      })
    });
    photoId = created.photo.id;
    await apiRequest(`/api/vendor/photos/${encodeURIComponent(photoId)}/media`, {
      method: 'PUT',
      headers: { 'Content-Type': photo.type },
      body: photo
    });
    state.vendorPhotos.forEach((item) => {
      if (item.displayUrl) URL.revokeObjectURL(item.displayUrl);
    });
    const photoData = await apiRequest('/api/vendor/photos');
    state.vendorPhotos = await Promise.all(photoData.photos.map(async (item) => ({
      ...item,
      displayUrl: item.mediaUrl ? await fetchAuthenticatedMedia(item.mediaUrl) : ''
    })));
    form.reset();
    renderDialog();
    showToast('Photo submitted for review.', 'success');
  } catch (error) {
    console.error('Could not submit vendor photo.', error);
    if (photoId) {
      try {
        await apiRequest(`/api/vendor/photos/${encodeURIComponent(photoId)}`, { method: 'DELETE' });
      } catch (cleanupError) {
        console.error('Could not remove the incomplete photo draft.', cleanupError);
      }
    }
    showToast(error.message || 'Could not submit this photo.', 'error');
    submitButton.disabled = false;
    submitButton.textContent = 'Submit photo for review';
  }
}

async function archiveVendorProduct(productId) {
  try {
    await apiRequest(`/api/vendor/products/${encodeURIComponent(productId)}`, { method: 'DELETE' });
    const id = Number(productId);
    state.vendorProducts = state.vendorProducts.map((product) => (
      product.id === id ? { ...product, active: false } : product
    ));
    products = products.filter((product) => product.id !== id);
    renderProducts();
    renderDialog();
    showToast('Product archived. It is no longer available to customers.', 'success');
  } catch (error) {
    console.error('Could not archive vendor product.', error);
    showToast(error.message || 'Could not archive this product.', 'error');
  }
}

async function updateAdminOrderStatus(orderId, status, paymentReference = '') {
  if (!orderId || !['pending_payment', 'cancelled', 'refunded'].includes(status)) return;
  try {
    const data = await apiRequest(`/api/admin/orders/${encodeURIComponent(orderId)}/status`, {
      method: 'PATCH',
      body: JSON.stringify({
        status,
      })
    });
    const updated = data.order;
    state.adminOrders = state.adminOrders.map((order) =>
      order.id === orderId ? { ...order, ...updated } : order
    );
    renderDialog();
    showToast(`Order ${updated.reference} updated to ${status.replaceAll('_', ' ')}.`, 'success');
  } catch (error) {
    console.error('Could not update order status.', error);
    showToast(error.message || 'Could not update this order.', 'error');
  }
}

async function reviewVendorApplication(vendorId, status) {
  if (!['approved', 'rejected'].includes(status)) return;
  try {
    await apiRequest(`/api/admin/vendors/${encodeURIComponent(vendorId)}`, {
      method: 'PATCH',
      body: JSON.stringify({ status })
    });
    state.pendingVendors = state.pendingVendors.filter((vendor) => vendor.id !== vendorId);
    renderDialog();
    showToast(`Vendor application ${status}.`, 'success');
  } catch (error) {
    console.error('Could not review vendor application.', error);
    showToast(error.message || 'Could not update the vendor application.', 'error');
  }
}

async function reviewVendorReel(reelId, status) {
  if (!['approved', 'rejected'].includes(status)) return;
  try {
    await apiRequest(`/api/admin/reels/${encodeURIComponent(reelId)}`, {
      method: 'PATCH',
      body: JSON.stringify({ status })
    });
    state.pendingReels = state.pendingReels.filter((reel) => reel.id !== reelId);
    renderDialog();
    showToast(`Reel ${status}.`, 'success');
    if (status === 'approved') void loadReels();
  } catch (error) {
    console.error('Could not review Reel.', error);
    showToast(error.message || 'Could not review this Reel.', 'error');
  }
}

async function reviewVendorPhoto(photoId, status) {
  if (!photoId || !['approved', 'rejected'].includes(status)) return;
  try {
    await apiRequest(`/api/admin/vendor-photos/${encodeURIComponent(photoId)}`, {
      method: 'PATCH',
      body: JSON.stringify({ status })
    });
    const photo = state.pendingPhotos.find((item) => item.id === photoId);
    if (photo?.displayUrl) URL.revokeObjectURL(photo.displayUrl);
    state.pendingPhotos = state.pendingPhotos.filter((item) => item.id !== photoId);
    renderDialog();
    showToast(`Photo ${status}.`, 'success');
  } catch (error) {
    showToast(error.message || 'Could not review this photo.', 'error');
  }
}

async function resolveReelReport(reportId, action) {
  if (!['dismiss', 'remove'].includes(action)) return;
  try {
    await apiRequest(`/api/admin/reel-reports/${encodeURIComponent(reportId)}`, {
      method: 'PATCH',
      body: JSON.stringify({ action })
    });
    const report = state.pendingReelReports.find((item) => String(item.id) === String(reportId));
    state.pendingReelReports = state.pendingReelReports.filter((item) => String(item.id) !== String(reportId));
    if (action === 'remove' && report) {
      state.pendingReels = state.pendingReels.filter((reel) => reel.id !== report.reelId);
      state.reels = state.reels.filter((reel) => reel.id !== report.reelId);
      renderReels();
    }
    renderDialog();
    showToast(action === 'remove' ? 'Reported Reel removed.' : 'Report dismissed.', 'success');
  } catch (error) {
    console.error('Could not resolve Reel report.', error);
    showToast(error.message || 'Could not resolve this report.', 'error');
  }
}

async function removeVendorReel(reelId) {
  try {
    await apiRequest(`/api/reels/vendor/${encodeURIComponent(reelId)}`, { method: 'DELETE' });
    state.vendorReels = state.vendorReels.map((reel) => (
      reel.id === reelId ? { ...reel, status: 'removed' } : reel
    ));
    state.reels = state.reels.filter((reel) => reel.id !== reelId);
    renderDialog();
    renderReels();
    showToast('Reel removed from the marketplace.', 'success');
  } catch (error) {
    console.error('Could not remove vendor Reel.', error);
    showToast(error.message || 'Could not remove this Reel.', 'error');
  }
}

async function removeVendorPhoto(photoId) {
  try {
    await apiRequest(`/api/vendor/photos/${encodeURIComponent(photoId)}`, { method: 'DELETE' });
    const photo = state.vendorPhotos.find((item) => item.id === photoId);
    if (photo?.displayUrl) URL.revokeObjectURL(photo.displayUrl);
    state.vendorPhotos = state.vendorPhotos.filter((item) => item.id !== photoId);
    renderDialog();
    showToast('Photo removed from your store.', 'success');
  } catch (error) {
    showToast(error.message || 'Could not remove this photo.', 'error');
  }
}

async function submitPasswordRecoveryForm(form) {
  const submitButton = form.querySelector('button[type="submit"]');
  if (!(submitButton instanceof HTMLButtonElement)) return;
  const formData = new FormData(form);
  submitButton.disabled = true;
  submitButton.textContent = 'Sending…';
  try {
    const email = String(formData.get('email') || '').trim().toLowerCase();
    const { error } = await supabaseClient.auth.resetPasswordForEmail(email, {
      redirectTo: authRedirectUrl('passwordRecovery')
    });
    if (error) throw error;
    state.verificationEmail = email;
    state.accountMode = 'recovery-sent';
    renderDialog();
  } catch (error) {
    console.error('Could not request a password reset.', error);
    showToast(error.message || 'Could not request a password reset.', 'error');
    submitButton.disabled = false;
    submitButton.textContent = 'Send reset link';
  }
}

async function submitPasswordResetForm(form) {
  const submitButton = form.querySelector('button[type="submit"]');
  if (!(submitButton instanceof HTMLButtonElement)) return;
  const formData = new FormData(form);
  const password = formData.get('password');
  if (password !== formData.get('confirmPassword')) {
    showToast('The passwords do not match.', 'error');
    return;
  }

  submitButton.disabled = true;
  submitButton.textContent = 'Changing password…';
  try {
    const { error } = await supabaseClient.auth.updateUser({ password });
    if (error) throw error;
    const { error: signOutError } = await supabaseClient.auth.signOut();
    if (signOutError) throw signOutError;
    currentUser = null;
    state.orders = [];
    state.accountMode = 'login';
    updateHeader();
    renderDialog();
    showToast('Your password has changed. Sign in with your new password.', 'success');
  } catch (error) {
    console.error('Could not reset account password.', error);
    showToast(error.message || 'Could not reset the password.', 'error');
    submitButton.disabled = false;
    submitButton.textContent = 'Change password';
  }
}

function setupActiveNavigation() {
  const links = [...document.querySelectorAll('.nav-link[href^="#"]')];
  const sections = links
    .map((link) => document.querySelector(link.getAttribute('href')))
    .filter((section) => section instanceof HTMLElement);

  if (!('IntersectionObserver' in window) || !sections.length) return;

  const linkBySection = new Map(
    links.map((link) => [link.getAttribute('href')?.slice(1), link])
  );
  const observer = new IntersectionObserver((entries) => {
    const visibleSections = entries
      .filter((entry) => entry.isIntersecting)
      .sort((left, right) => right.intersectionRatio - left.intersectionRatio);
    const visibleSection = visibleSections[0];
    if (!visibleSection) return;

    links.forEach((link) => {
      const active = link === linkBySection.get(visibleSection.target.id);
      link.classList.toggle('active', active);
      if (active) link.setAttribute('aria-current', 'location');
      else link.removeAttribute('aria-current');
    });
  }, {
    rootMargin: '-20% 0px -60% 0px',
    threshold: [0, 0.15, 0.35, 0.6]
  });

  sections.forEach((section) => observer.observe(section));
}

function setupCurrentYear() {
  const currentYearNode = document.getElementById('currentYear');
  if (currentYearNode) currentYearNode.textContent = String(new Date().getFullYear());
}

window.showDebugLog = function () {
  showToast('Debug log: storefront initialized successfully.');
};

window.startApp = function () {
  const authParams = new URLSearchParams(window.location.search);
  const passwordRecovery = authParams.has('passwordRecovery');
  const verifiedEmail = authParams.has('verified');
  const sharedVendorId = authParams.get('vendor');
  if (passwordRecovery) state.accountMode = 'reset';
  restoreState();
  setupCurrentYear();
  updateHeader();
  renderProducts();
  renderReels();
  setupProductFilters();
  setupSearch();
  setupActionButtons();
  setupStoreActions();
  setupActiveNavigation();
  void initializeApi().then(() => {
    if (sharedVendorId) void openVendorStore(sharedVendorId);
    void initializeLegacyAccount();
  });
  void initializeSupabase().then(() => {
    if (passwordRecovery && supabaseReady) {
      const cleanedUrl = new URL(window.location.href);
      cleanedUrl.searchParams.delete('passwordRecovery');
      window.history.replaceState(null, '', `${cleanedUrl.pathname}${cleanedUrl.search}${cleanedUrl.hash}`);
      if (currentUser) openDialog('account');
      else showToast('The recovery link could not establish a session. Request another password reset.', 'error');
    } else if (verifiedEmail && supabaseReady) {
      const cleanedUrl = new URL(window.location.href);
      cleanedUrl.searchParams.delete('verified');
      window.history.replaceState(null, '', `${cleanedUrl.pathname}${cleanedUrl.search}${cleanedUrl.hash}`);
      state.accountMode = 'login';
      openDialog('account');
      showToast(currentUser ? 'Your email is verified. Welcome to Velmora.' : 'Your email is verified. Sign in to continue.', 'success');
    }
  }).catch((error) => {
    console.error('Velmora could not finish initializing its services.', error);
    showToast('Velmora could not finish initializing. Refresh the page and try again.', 'error');
  });
};

document.addEventListener('DOMContentLoaded', () => {
  window.startApp();
});
