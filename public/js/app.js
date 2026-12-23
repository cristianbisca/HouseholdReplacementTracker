// ============================================
// Household Replacement Tracker - Frontend App
// Vanilla JS with WebSocket real-time sync
// ============================================

(function() {
  'use strict';

  // --- SSO callback pickup (#sso_token=… / #sso_error=… from the OIDC redirect) ---
  // Runs before init()/checkAuth so a post-login page load finds the token.
  // The fragment never reaches the server; strip it from the address bar.
  (function consumeSsoFragment() {
    if (!window.location.hash || window.location.hash.length < 2) return;
    const params = new URLSearchParams(window.location.hash.slice(1));
    const token = params.get('sso_token');
    if (token) localStorage.setItem('hrt_auth_token', token);
    const err = params.get('sso_error');
    if (err) sessionStorage.setItem('hrt_sso_error', err);
    history.replaceState(null, '', window.location.pathname + window.location.search);
  })();

  // --- State Management ---
  const state = {
    items: [],
    filteredItems: [],
    currentFilter: 'all',
    searchQuery: '',
    displayView: 'list', // 'list' or 'calendar'
    selectedItem: null,
    ws: null,
    wsConnected: false,
    reconnectAttempts: 0,
    maxReconnectAttempts: 10,
    settings: {},
    telegramStatus: null,
    authToken: localStorage.getItem('hrt_auth_token') || '',
    authenticated: false,
    ssoLogoutUrl: null, // IdP end-session endpoint (from /api/auth/status)
    // Calendar state
    calendarYear: new Date().getFullYear(),
    calendarMonth: new Date().getMonth() // 0-indexed
  };

  // --- Authentication Functions ---
  async function checkAuth() {
    if (state.authToken) {
      try {
        // /api/auth/session is the protected SSO session endpoint (200 = valid)
        const response = await fetch('/api/auth/session', {
          headers: { 'X-HRT-Token': state.authToken }
        });
        if (response.ok) {
          state.authenticated = true;
          hideLoginOverlay();
          return true;
        }
      } catch (error) {
        console.error('Auth verification failed:', error);
      }
    }
    state.authenticated = false;
    state.authToken = '';
    localStorage.removeItem('hrt_auth_token');
    showLoginOverlay();
    return false;
  }

  function showLoginOverlay() {
    const overlay = document.getElementById('loginOverlay');
    if (overlay) overlay.style.display = 'flex';
    const errorEl = document.getElementById('loginError');
    if (errorEl) {
      const err = sessionStorage.getItem('hrt_sso_error');
      if (err) {
        errorEl.textContent = 'SSO login failed: ' + err;
        errorEl.classList.remove('hidden');
        sessionStorage.removeItem('hrt_sso_error');
      } else {
        errorEl.textContent = '';
        errorEl.classList.add('hidden');
      }
    }
  }

  function hideLoginOverlay() {
    const overlay = document.getElementById('loginOverlay');
    if (overlay) overlay.style.display = 'none';
  }

  async function handleLogout() {
    if (!confirm('Are you sure you want to sign out?')) return;
    // 1. Invalidate the app session server-side (best effort, 3 s cap), then
    //    drop local state
    if (state.authToken) {
      try {
        await Promise.race([
          fetch('/api/auth/logout', {
            method: 'POST',
            headers: { 'X-HRT-Token': state.authToken }
          }),
          new Promise((resolve) => setTimeout(resolve, 3000)),
        ]);
      } catch (error) {
        console.error('Logout error:', error); // proceed with local cleanup anyway
      }
    }
    state.authToken = '';
    state.authenticated = false;
    localStorage.removeItem('hrt_auth_token');
    if (state.ws) state.ws.close();
    // 2. Full SSO logout: navigate to the IdP end-session endpoint so the
    //    authentik session ends too — the next login (in ANY app) then runs
    //    the full authentication flow (password + TOTP). Requires the
    //    authentik provider's Invalidation flow = `default-invalidation-flow`
    //    (contains the User Logout stage); with the default
    //    `default-provider-invalidation-flow` the IdP session survives and
    //    this is an app-local logout (next login would be silent).
    if (state.ssoLogoutUrl) {
      window.location.href = state.ssoLogoutUrl;
    } else {
      showLoginOverlay();
    }
  }

  function getAuthHeaders() {
    return { 'X-HRT-Token': state.authToken };
  }

  // --- DOM References ---
  const dom = {};

   function cacheDOMElements() {
    dom.itemsGrid = document.getElementById('itemsGrid');
    dom.emptyState = document.getElementById('emptyState');
    dom.itemsView = document.getElementById('itemsView');
    dom.detailView = document.getElementById('detailView');
    dom.filterNav = document.getElementById('filterNav');
    dom.searchInput = document.getElementById('searchInput');
    dom.connectionStatus = document.getElementById('connectionStatus');
    dom.addNewItemBtn = document.getElementById('addNewItemBtn');
    dom.settingsBtn = document.getElementById('settingsBtn');
    dom.backBtn = document.getElementById('backBtn');
    dom.toastContainer = document.getElementById('toastContainer');

    // Modals
    dom.itemModal = document.getElementById('itemModal');
    dom.replacementModal = document.getElementById('replacementModal');
    dom.usageModal = document.getElementById('usageModal');
    dom.telegramModal = document.getElementById('telegramModal');

    // Forms
    dom.itemForm = document.getElementById('itemForm');
    dom.replacementForm = document.getElementById('replacementForm');
    dom.usageForm = document.getElementById('usageForm');
    dom.telegramForm = document.getElementById('telegramForm');

    // Telegram elements
    dom.telegramStatusDot = document.getElementById('telegramStatusDot');
    dom.telegramStatusText = document.getElementById('telegramStatusText');
    dom.testTelegramBtn = document.getElementById('testTelegramBtn');
    dom.saveTelegramBtn = document.getElementById('saveTelegramBtn');
    dom.disableTelegramBtn = document.getElementById('disableTelegramBtn');
    dom.telegramDisableFooter = document.getElementById('telegramDisableFooter');
    dom.dueItemsPreview = document.getElementById('dueItemsPreview');
    dom.dueItemsList = document.getElementById('dueItemsList');

    // Detail view elements
    dom.detailHeader = document.getElementById('detailHeader');
    dom.detailStatusCard = document.getElementById('detailStatusCard');
    dom.detailActions = document.getElementById('detailActions');
    dom.detailInfoGrid = document.getElementById('detailInfoGrid');
    dom.partSection = document.getElementById('partSection');
    dom.partInfoGrid = document.getElementById('partInfoGrid');
    dom.historySection = document.getElementById('historySection');
    dom.historyList = document.getElementById('historyList');
    dom.editItemBtn = document.getElementById('editItemBtn');
    dom.deleteItemBtn = document.getElementById('deleteItemBtn');

    // View toggle & calendar elements
    dom.viewToggle = document.getElementById('viewToggle');
    dom.listContainer = document.getElementById('listContainer');
    dom.calendarContainer = document.getElementById('calendarContainer');
    dom.calendarTitle = document.getElementById('calendarTitle');
    dom.calendarGrid = document.getElementById('calendarGrid');
    dom.prevMonthBtn = document.getElementById('prevMonthBtn');
    dom.nextMonthBtn = document.getElementById('nextMonthBtn');
  }

  // --- API Helper Functions ---
  async function apiRequest(method, path, body = null) {
    try {
      const options = {
        method,
        headers: { 
          'Content-Type': 'application/json',
          ...getAuthHeaders()
        }
      };
      
      if (body) {
        options.body = JSON.stringify(body);
      }

      const response = await fetch(path, options);
      
      // If unauthorized, redirect to login
      if (response.status === 401) {
        state.authToken = '';
        localStorage.removeItem('hrt_auth_token');
        showLoginOverlay();
        throw new Error('Session expired. Please sign in again.');
      }
      
      const data = await response.json();

      if (!data.success) {
        throw new Error(data.error || 'API request failed');
      }

      return data;
    } catch (error) {
      console.error('API Error:', error);
      if (error.message && !error.message.includes('Session expired')) {
        showToast(error.message, 'error');
      }
      throw error;
    }
  }

  async function loadItems() {
    try {
      const result = await apiRequest('GET', '/api/items');
      state.items = result.data;
      applyFilter();
      renderItems();
    } catch (error) {
      console.error('Failed to load items:', error);
    }
  }

  async function loadSettings() {
    try {
      const result = await apiRequest('GET', '/api/settings');
      state.settings = result.data;
      document.getElementById('appSubtitle').textContent = result.data.app_name || 'Household Replacement Tracker';
    } catch (error) {
      console.error('Failed to load settings:', error);
    }
  }

  // --- Telegram Functions ---
  async function loadTelegramStatus() {
    try {
      const result = await apiRequest('GET', '/api/telegram/status');
      state.telegramStatus = result.data;
      updateTelegramUI();
    } catch (error) {
      console.error('Failed to load Telegram status:', error);
    }
  }

  function updateTelegramUI() {
    if (!state.telegramStatus) return;

    const { isEnabled, isConfigured, botTokenMasked, chatId } = state.telegramStatus;

    // Update status indicator
    if (isEnabled && isConfigured) {
      dom.telegramStatusDot.className = 'status-dot connected';
      dom.telegramStatusText.textContent = `Active (${botTokenMasked})`;
      
      // Hide the form fields but keep the test button visible
      document.getElementById('botToken').closest('.form-group').style.display = 'none';
      document.getElementById('chatId').closest('.form-group').style.display = 'none';
      document.getElementById('telegramInfoBox').style.display = 'none';
      dom.saveTelegramBtn.style.display = 'none';
      dom.testTelegramBtn.style.display = 'inline-block';
      dom.telegramDisableFooter.style.display = 'flex';
      
      // Load due items preview
      loadDueItemsPreview();
    } else if (isConfigured) {
      dom.telegramStatusDot.className = 'status-dot disconnected';
      dom.telegramStatusText.textContent = 'Configured but disabled';
      
      // Show all form elements
      document.getElementById('botToken').closest('.form-group').style.display = 'block';
      document.getElementById('chatId').closest('.form-group').style.display = 'block';
      document.getElementById('telegramInfoBox').style.display = 'block';
      dom.saveTelegramBtn.style.display = 'inline-block';
      dom.testTelegramBtn.style.display = 'inline-block';
      dom.telegramDisableFooter.style.display = 'flex';
      
      // Pre-fill form with existing values
      document.getElementById('botToken').value = botTokenMasked || '';
    } else {
      dom.telegramStatusDot.className = 'status-dot disconnected';
      dom.telegramStatusText.textContent = 'Not configured';
      
      // Show all form elements
      document.getElementById('botToken').closest('.form-group').style.display = 'block';
      document.getElementById('chatId').closest('.form-group').style.display = 'block';
      document.getElementById('telegramInfoBox').style.display = 'block';
      dom.saveTelegramBtn.style.display = 'inline-block';
      dom.testTelegramBtn.style.display = 'inline-block';
      dom.telegramDisableFooter.style.display = 'none';
      dom.dueItemsPreview.style.display = 'none';
    }
  }

  async function loadDueItemsPreview() {
    try {
      const result = await apiRequest('GET', '/api/telegram/due-items');
      const { dueItems, upcomingItems } = result.data;
      
      if (dueItems.length === 0 && upcomingItems.length === 0) {
        dom.dueItemsPreview.style.display = 'none';
        return;
      }

      let html = '';
      
      // Overdue items
      const overdueItems = dueItems.filter(i => i.status === 'overdue');
      if (overdueItems.length > 0) {
        html += '<div class="due-category"><h4>🔴 Overdue</h4>';
        for (const item of overdueItems) {
          html += `<div class="due-item"><span class="item-name">${escapeHtml(item.name)}</span><span class="item-days">${item.daysOverdue} day(s) overdue</span></div>`;
        }
        html += '</div>';
      }

      // Due today
      const dueTodayItems = dueItems.filter(i => i.status === 'due_today');
      if (dueTodayItems.length > 0) {
        html += '<div class="due-category"><h4>🟡 Due Today</h4>';
        for (const item of dueTodayItems) {
          html += `<div class="due-item"><span class="item-name">${escapeHtml(item.name)}</span><span class="item-days">Due today!</span></div>`;
        }
        html += '</div>';
      }

      // Upcoming
      if (upcomingItems.length > 0) {
        html += '<div class="due-category"><h4>🔵 Coming Soon</h4>';
        for (const item of upcomingItems) {
          const daysText = item.days_until_due === 1 ? '1 day' : `${item.days_until_due} days`;
          html += `<div class="due-item"><span class="item-name">${escapeHtml(item.name)}</span><span class="item-days">in ${daysText}</span></div>`;
        }
        html += '</div>';
      }

      dom.dueItemsList.innerHTML = html;
      dom.dueItemsPreview.style.display = 'block';
    } catch (error) {
      console.error('Failed to load due items:', error);
    }
  }

  async function handleTelegramSubmit(e) {
    e.preventDefault();

    const botToken = document.getElementById('botToken').value.trim();
    const chatId = document.getElementById('chatId').value.trim();

    if (!botToken || !chatId) {
      showToast('Please fill in both Bot Token and Chat ID', 'warning');
      return;
    }

    try {
      dom.saveTelegramBtn.disabled = true;
      dom.saveTelegramBtn.textContent = 'Saving...';
      
      await apiRequest('POST', '/api/telegram/configure', { bot_token: botToken, chat_id: chatId });
      
      showToast('Telegram notifications enabled!', 'success');
      await loadTelegramStatus();
    } catch (error) {
      console.error('Failed to configure Telegram:', error);
    } finally {
      dom.saveTelegramBtn.disabled = false;
      dom.saveTelegramBtn.textContent = 'Save & Enable';
    }
  }

  async function handleTestTelegram() {
    try {
      dom.testTelegramBtn.disabled = true;
      dom.testTelegramBtn.textContent = 'Sending...';
      
      await apiRequest('POST', '/api/telegram/test');
      
      showToast('Test message sent! Check your Telegram.', 'success');
    } catch (error) {
      console.error('Failed to send test message:', error);
      showToast('Failed to send test. Check your credentials.', 'error');
    } finally {
      dom.testTelegramBtn.disabled = false;
      dom.testTelegramBtn.textContent = '📨 Test';
    }
  }

  async function handleDisableTelegram() {
    if (!confirm('Are you sure you want to disable Telegram notifications?')) return;

    try {
      await apiRequest('POST', '/api/telegram/disable');
      
      showToast('Telegram notifications disabled', 'info');
      await loadTelegramStatus();
    } catch (error) {
      console.error('Failed to disable Telegram:', error);
    }
  }

  function openTelegramModal() {
    document.getElementById('botToken').value = '';
    document.getElementById('chatId').value = '';
    dom.dueItemsPreview.style.display = 'none';
    
    // Load current status when opening modal
    loadTelegramStatus();
    openModal('telegramModal');
  }

  // --- WebSocket Connection ---
  function connectWebSocket() {
    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const tokenParam = state.authToken ? `?token=${encodeURIComponent(state.authToken)}` : '';
    const wsUrl = `${protocol}//${window.location.host}${tokenParam}`;
    
    state.ws = new WebSocket(wsUrl);

    state.ws.onopen = () => {
      console.log('WebSocket connected');
      state.wsConnected = true;
      state.reconnectAttempts = 0;
      updateConnectionStatus(true);
    };

    state.ws.onclose = (event) => {
      console.log('WebSocket disconnected:', event.code);
      state.wsConnected = false;
      updateConnectionStatus(false);
      
      // Attempt reconnection with exponential backoff
      if (state.reconnectAttempts < state.maxReconnectAttempts) {
        const delay = Math.min(1000 * Math.pow(2, state.reconnectAttempts), 30000);
        setTimeout(() => {
          state.reconnectAttempts++;
          connectWebSocket();
        }, delay);
      }
    };

    state.ws.onerror = (error) => {
      console.error('WebSocket error:', error);
    };

    state.ws.onmessage = (event) => {
      try {
        const message = JSON.parse(event.data);
        handleWebSocketMessage(message);
      } catch (error) {
        console.error('Error processing WebSocket message:', error);
      }
    };
  }

  function handleWebSocketMessage(message) {
    switch (message.type) {
      case 'state_update':
        state.items = message.payload.items || [];
        applyFilter();
        renderItems();
        if (state.displayView === 'calendar') renderCalendar();
        break;

      case 'item_created':
        state.items.push(message.payload.item);
        applyFilter();
        renderItems();
        if (state.displayView === 'calendar') renderCalendar();
        showToast('Item added', 'success');
        break;

      case 'item_updated':
        updateItemInState(message.payload.item);
        applyFilter();
        renderItems();
        if (state.displayView === 'calendar') renderCalendar();
        if (state.selectedItem && state.selectedItem.id === message.payload.item.id) {
          showDetailView(message.payload.item.id);
        }
        break;

      case 'item_deleted':
        state.items = state.items.filter(i => i.id !== message.payload.id);
        applyFilter();
        renderItems();
        if (state.displayView === 'calendar') renderCalendar();
        if (state.selectedItem && state.selectedItem.id === message.payload.id) {
          showListView();
        }
        showToast('Item removed', 'success');
        break;

      case 'replacement_recorded':
        updateItemInState(message.payload.item);
        applyFilter();
        renderItems();
        if (state.displayView === 'calendar') renderCalendar();
        if (state.selectedItem && state.selectedItem.id === message.payload.item.id) {
          showDetailView(message.payload.item.id);
        }
        showToast(`Replacement recorded for ${message.payload.item.name}`, 'success');
        break;

      case 'usage_incremented':
        updateItemInState(message.payload.item);
        applyFilter();
        renderItems();
        if (state.displayView === 'calendar') renderCalendar();
        if (state.selectedItem && state.selectedItem.id === message.payload.item.id) {
          showDetailView(message.payload.item.id);
        }
        break;

      case 'client_disconnected':
        // Update connected clients count if needed
        break;
    }
  }

  function updateItemInState(item) {
    const index = state.items.findIndex(i => i.id === item.id);
    if (index !== -1) {
      state.items[index] = item;
    } else {
      state.items.push(item);
    }
  }

  function updateConnectionStatus(connected) {
    const statusDot = dom.connectionStatus.querySelector('.status-dot');
    const statusText = dom.connectionStatus.querySelector('.status-text');
    
    if (connected) {
      statusDot.className = 'status-dot connected';
      statusText.textContent = 'Connected';
    } else {
      statusDot.className = 'status-dot disconnected';
      statusText.textContent = 'Reconnecting...';
    }
  }

  // --- Filter Logic ---
  function applyFilter() {
    let items = [];

    switch (state.currentFilter) {
      case 'overdue':
        items = state.items.filter(i => i.is_overdue);
        break;
      case 'due-soon':
        items = state.items.filter(i => 
          !i.is_overdue && i.days_until_due !== null && i.days_until_due <= 7
        );
        break;
      case 'usage':
        items = state.items.filter(i => i.usage_enabled);
        break;
      default:
        items = [...state.items];
    }

    // Apply text search filter
    if (state.searchQuery) {
      const query = state.searchQuery.toLowerCase();
      items = items.filter(item => {
        return (item.name && item.name.toLowerCase().includes(query)) ||
               (item.category && item.category.toLowerCase().includes(query)) ||
               (item.description && item.description.toLowerCase().includes(query)) ||
               (item.part_number && item.part_number.toLowerCase().includes(query)) ||
               (item.manufacturer && item.manufacturer.toLowerCase().includes(query));
      });
    }

    state.filteredItems = items;

    // Sort by due date (most urgent first)
    state.filteredItems.sort((a, b) => {
      // Items without next_due_date go to the bottom
      if (!a.next_due_date && !b.next_due_date) return 0;
      if (!a.next_due_date) return 1;
      if (!b.next_due_date) return -1;

      // Compare by days_until_due (ascending, most urgent first)
      const daysA = a.days_until_due ?? Infinity;
      const daysB = b.days_until_due ?? Infinity;
      return daysA - daysB;
    });
  }

  // --- Rendering Functions ---
  function renderItems() {
    if (state.filteredItems.length === 0) {
      dom.itemsGrid.style.display = 'none';
      dom.emptyState.style.display = 'block';
      return;
    }

    dom.itemsGrid.style.display = 'grid';
    dom.emptyState.style.display = 'none';

    dom.itemsGrid.innerHTML = state.filteredItems.map(item => renderItemCard(item)).join('');

    // Set progress bar widths via CSSOM (CSP blocks inline style attributes)
    dom.itemsGrid.querySelectorAll('.progress-bar-fill').forEach(el => {
      el.style.width = el.dataset.pct + '%';
    });
  }

  function renderItemCard(item) {
    const statusInfo = getItemStatus(item);
    
    let cardContent = `
      <div class="card-header">
        <span class="card-title">${escapeHtml(item.name)}</span>
        ${item.category ? `<span class="card-category">${escapeHtml(item.category)}</span>` : ''}
      </div>
    `;

    if (item.description) {
      cardContent += `<div class="card-description">${escapeHtml(item.description)}</div>`;
    }

    // Status display
    cardContent += '<div class="card-status">';
    
    if (item.usage_enabled && item.usage_interval_value) {
      const pct = item.usage_percentage || 0;
      const current = item.current_usage_count || 0;
      const target = item.usage_interval_value;
      cardContent += `
        <span class="status-badge usage">${Math.round(current)}/${target} ${escapeHtml(item.usage_unit || 'units')}</span>
      `;
      
      // Progress bar
      cardContent += `
        <div class="progress-container">
          <div class="progress-bar-bg">
            <div class="progress-bar-fill ${getProgressClass(pct)}" data-pct="${pct}"></div>
          </div>
          <div class="progress-label">
            <span>${Math.round(pct)}% used</span>
            <span>${formatDate(item.last_reset_date)}</span>
          </div>
        </div>
      `;
    } else if (item.next_due_date) {
      cardContent += `<span class="status-badge ${statusInfo.class}">${statusInfo.text}</span>`;
    }

    cardContent += '</div>';

    // Date tags row (last replaced & next due)
    if (item.last_replaced_date || item.next_due_date) {
      cardContent += '<div class="card-date-tags">';
      if (item.last_replaced_date) {
        cardContent += `<span class="date-tag"><span class="date-tag-label">Last replaced</span> <span class="date-tag-value">${formatDate(item.last_replaced_date)}</span></span>`;
      }
      if (item.next_due_date) {
        cardContent += `<span class="date-tag"><span class="date-tag-label">Next due</span> <span class="date-tag-value">${formatDate(item.next_due_date)}</span></span>`;
      }
      cardContent += '</div>';
    }

    // Action buttons
    cardContent += '<div class="card-actions">';
    
    if (item.usage_enabled && item.usage_interval_value) {
      cardContent += `<button class="usage-add-btn" data-item-id="${item.id}" data-action="add-usage">+ Add Usage</button>`;
    }
    
    cardContent += `<button class="replace-btn" data-item-id="${item.id}" data-action="replace-today">✓ Replaced Today</button>`;
    cardContent += '</div>';

    return `
      <div class="item-card ${statusInfo.cardClass}" data-item-id="${item.id}" data-action="show-item">
        ${cardContent}
      </div>
    `;
  }

  function getItemStatus(item) {
    if (item.usage_enabled && item.usage_interval_value) {
      const pct = item.usage_percentage || 0;
      if (pct >= 100) return { text: 'Needs Reset', class: 'overdue', cardClass: 'status-overdue' };
      if (pct >= 80) return { text: `${Math.round(pct)}% used`, class: 'usage', cardClass: 'status-usage' };
      return { text: `${Math.round(pct)}% used`, class: 'usage', cardClass: 'status-ok' };
    }

    if (!item.next_due_date) {
      return { text: 'No due date', class: 'warning', cardClass: 'status-warning' };
    }

    const days = item.days_until_due;
    
    if (days < 0) {
      return { 
        text: `${Math.abs(days)}d overdue`, 
        class: 'overdue', 
        cardClass: 'status-overdue' 
      };
    } else if (days === 0) {
      return { text: 'Due today', class: 'warning', cardClass: 'status-warning' };
    } else if (days <= 7) {
      return { text: `${days}d remaining`, class: 'warning', cardClass: 'status-warning' };
    } else {
      return { text: `${days}d remaining`, class: 'ok', cardClass: 'status-ok' };
    }
  }

  function getProgressClass(pct) {
    if (pct < 30) return 'low';
    if (pct < 60) return 'medium';
    if (pct < 90) return 'high';
    return 'critical';
  }

  // --- Detail View ---
  async function showDetailView(itemId) {
    state.selectedItem = state.items.find(i => i.id === itemId);
    
    if (!state.selectedItem) {
      await loadSingleItem(itemId);
    }

    const item = state.selectedItem;
    if (!item) return;

    // Switch views
    dom.itemsView.classList.remove('active');
    dom.detailView.classList.add('active');

    // Render header
    dom.detailHeader.innerHTML = `
      <h1 class="detail-title">${escapeHtml(item.name)}</h1>
      ${item.category ? `<span class="detail-category">${escapeHtml(item.category)}</span>` : ''}
    `;

    // Render status card
    const statusInfo = getItemStatus(item);
    let statusHTML = '';

    if (item.usage_enabled && item.usage_interval_value) {
      const pct = item.usage_percentage || 0;
      const current = item.current_usage_count || 0;
      const target = item.usage_interval_value;
      const remaining = Math.max(0, target - current);
      
      statusHTML += `
        <div class="status-row">
          <span class="status-label">Usage Progress</span>
          <span class="status-value">${Math.round(current)} / ${target} ${escapeHtml(item.usage_unit || 'units')}</span>
        </div>
        <div class="status-row">
          <span class="status-label">Percentage Used</span>
          <span class="status-value">${Math.round(pct)}%</span>
        </div>
        <div class="status-row">
          <span class="status-label">Remaining</span>
          <span class="status-value">${Math.round(remaining)} ${escapeHtml(item.usage_unit || 'units')}</span>
        </div>
      `;
    }

    if (item.next_due_date) {
      statusHTML += `
        <div class="status-row">
          <span class="status-label">Next Due</span>
          <span class="status-value">${formatDate(item.next_due_date)}</span>
        </div>
        <div class="status-row">
          <span class="status-label">Status</span>
          <span class="status-value"><span class="status-badge ${statusInfo.class}">${statusInfo.text}</span></span>
        </div>
      `;
    }

    if (item.last_replaced_date) {
      statusHTML += `
        <div class="status-row">
          <span class="status-label">Last Replaced</span>
          <span class="status-value">${formatDate(item.last_replaced_date)}</span>
        </div>
      `;
    }

    dom.detailStatusCard.innerHTML = statusHTML || '<p>No tracking data yet.</p>';

    // Render action buttons
    let actionsHTML = '';
    
    if (item.usage_enabled && item.usage_interval_value) {
      actionsHTML += `<button class="btn btn-primary" data-item-id="${item.id}" data-action="add-usage">+ Add Usage</button>`;
    }
    
    actionsHTML += `<button class="btn btn-success" data-item-id="${item.id}" data-action="replace-today">✓ Replaced Today</button>`;
    dom.detailActions.innerHTML = actionsHTML;

    // Render details info
    let infoHTML = '';
    
    if (item.description) {
      infoHTML += createInfoItem('Description', item.description);
    }

    if (item.time_interval_type && item.time_interval_value) {
      infoHTML += createInfoItem('Replacement Interval', `Every ${item.time_interval_value} ${item.time_interval_type}`);
    }

    dom.detailInfoGrid.innerHTML = infoHTML || '<p class="text-muted">No additional details.</p>';

    // Render part information
    const hasPartInfo = item.part_number || item.manufacturer || item.specifications || item.reorder_url;
    dom.partSection.style.display = hasPartInfo ? 'block' : 'none';

    let partHTML = '';
    
    if (item.part_number) {
      partHTML += createInfoItem('Part Number', item.part_number);
    }
    
    if (item.manufacturer) {
      partHTML += createInfoItem('Manufacturer', item.manufacturer);
    }
    
    if (item.specifications) {
      partHTML += createInfoItem('Specifications', item.specifications);
    }
    
    if (item.reorder_url) {
      partHTML += createInfoItem('Reorder Link', `<a href="${escapeHtml(item.reorder_url)}" target="_blank" rel="noopener">Open Reorder Link →</a>`);
    }

    dom.partInfoGrid.innerHTML = partHTML;

    // Load and render history
    await loadHistory(item.id);
  }

  async function loadSingleItem(itemId) {
    try {
      const result = await apiRequest('GET', `/api/items/${itemId}`);
      state.selectedItem = result.data;
    } catch (error) {
      console.error('Failed to load item:', error);
    }
  }

  async function loadHistory(itemId) {
    try {
      const result = await apiRequest('GET', `/api/items/${itemId}/history`);
      renderHistory(result.data);
    } catch (error) {
      console.error('Failed to load history:', error);
      dom.historyList.innerHTML = '<p class="history-empty">Failed to load history</p>';
    }
  }

  function renderHistory(history) {
    if (!history || history.length === 0) {
      dom.historyList.innerHTML = '<p class="history-empty">No replacement history yet.</p>';
      return;
    }

    dom.historyList.innerHTML = history.map(entry => `
      <div class="history-item">
        <div>
          <div class="history-date">${formatDate(entry.replaced_date)}</div>
          ${entry.notes ? `<div class="history-notes">${escapeHtml(entry.notes)}</div>` : ''}
        </div>
        ${entry.replaced_by ? `<span class="card-category">${escapeHtml(entry.replaced_by)}</span>` : ''}
      </div>
    `).join('');
  }

  function showListView() {
    dom.detailView.classList.remove('active');
    dom.itemsView.classList.add('active');
    state.selectedItem = null;
  }

  // --- Modal Functions ---
  window.openModal = function(modalId) {
    document.getElementById(modalId).classList.add('active');
  };

  function closeModal(modalId) {
    document.getElementById(modalId).classList.remove('active');
  }

  function openReplacementModal(itemId) {
    const item = state.items.find(i => i.id === itemId);
    if (!item) return;

    document.getElementById('replacementItemId').value = itemId;
    document.getElementById('confirmationText').textContent = 
      `Confirm that you replaced "${item.name}" today?`;
    document.getElementById('replacementNotes').value = '';
    
    openModal('replacementModal');
  }

  function openUsageModal(itemId) {
    const item = state.items.find(i => i.id === itemId);
    if (!item) return;

    document.getElementById('usageItemId').value = itemId;
    document.getElementById('usageConfirmationText').textContent = 
      `Add usage for "${item.name}" (Current: ${Math.round(item.current_usage_count || 0)} / ${item.usage_interval_value} ${item.usage_unit || 'units'})`;
    document.getElementById('usageAmount').value = 1;
    
    openModal('usageModal');
  }

  function openItemModal(editId = null) {
    // Reset form
    dom.itemForm.reset();
    document.getElementById('editItemId').value = '';
    document.getElementById('itemUsageEnabled').checked = false;
    document.getElementById('usageFields').style.display = 'none';
    document.getElementById('itemIntervalValue').value = state.settings.default_time_interval_value || 6;

    if (editId) {
      const item = state.items.find(i => i.id === editId);
      if (!item) return;

      document.getElementById('itemModalTitle').textContent = 'Edit Item';
      document.getElementById('saveItemBtn').textContent = 'Update Item';
      document.getElementById('editItemId').value = item.id;
      
      // Populate form
      document.getElementById('itemName').value = item.name || '';
      document.getElementById('itemCategory').value = item.category || '';
      document.getElementById('itemDescription').value = item.description || '';
      document.getElementById('itemIntervalType').value = item.time_interval_type || 'months';
      document.getElementById('itemIntervalValue').value = item.time_interval_value || 1;
      document.getElementById('itemLastReplaced').value = item.last_replaced_date || '';
      document.getElementById('itemNextDue').value = item.next_due_date || '';
      
      // Usage fields
      document.getElementById('itemUsageEnabled').checked = !!item.usage_enabled;
      if (item.usage_enabled) {
        document.getElementById('usageFields').style.display = 'block';
        document.getElementById('itemUsageInterval').value = item.usage_interval_value || 0;
        document.getElementById('itemUsageUnit').value = item.usage_unit || '';
        document.getElementById('itemCurrentUsage').value = item.current_usage_count || 0;
      }
      
      // Part info
      document.getElementById('itemPartNumber').value = item.part_number || '';
      document.getElementById('itemManufacturer').value = item.manufacturer || '';
      document.getElementById('itemSpecifications').value = item.specifications || '';
      document.getElementById('itemReorderUrl').value = item.reorder_url || '';
      
      // Notes
      document.getElementById('itemNotes').value = item.notes || '';
    } else {
      document.getElementById('itemModalTitle').textContent = 'Add New Item';
      document.getElementById('saveItemBtn').textContent = 'Save Item';
    }

    openModal('itemModal');
  }

  // --- Event Handlers ---
  // Delegated clicks for dynamically rendered elements (data-action attribute).
  // closest() means the innermost action wins, so buttons inside cards
  // don't also trigger the card's own action.
  function handleDataActionClick(event) {
    const target = event.target.closest('[data-action]');
    if (!target) return;

    const itemId = target.dataset.itemId;
    switch (target.dataset.action) {
      case 'show-item':
        showDetailView(itemId);
        break;
      case 'show-item-popup':
        closeDayPopup();
        showDetailView(itemId);
        break;
      case 'add-usage':
        openUsageModal(itemId);
        break;
      case 'replace-today':
        openReplacementModal(itemId);
        break;
      case 'open-day':
        openDayPopup(
          parseInt(target.dataset.year, 10),
          parseInt(target.dataset.month, 10),
          parseInt(target.dataset.date, 10)
        );
        break;
      case 'close-day-popup':
        closeDayPopup();
        break;
    }
  }

  function setupEventListeners() {
    // Delegated actions (list cards, calendar, day popup)
    document.addEventListener('click', handleDataActionClick);

    // "Add First Item" button in empty state
    const addFirstItemBtn = document.getElementById('addFirstItemBtn');
    if (addFirstItemBtn) {
      addFirstItemBtn.addEventListener('click', () => openModal('itemModal'));
    }

    // Filter tabs
    dom.filterNav.addEventListener('click', (e) => {
      if (e.target.classList.contains('filter-tab')) {
        document.querySelectorAll('.filter-tab').forEach(t => t.classList.remove('active'));
        e.target.classList.add('active');
        state.currentFilter = e.target.dataset.filter;
        applyFilter();
        renderItems();
      }
    });

    // Add new item button
    dom.addNewItemBtn.addEventListener('click', () => openItemModal());

    // Settings button (Telegram)
    dom.settingsBtn.addEventListener('click', openTelegramModal);

    // Back button
    dom.backBtn.addEventListener('click', showListView);

    // Modal close buttons
    document.querySelectorAll('.modal-close, [data-modal-close]').forEach(btn => {
      btn.addEventListener('click', () => {
        const modalId = btn.dataset.modal || btn.dataset.modalClose;
        closeModal(modalId);
      });
    });

    // Close modals on overlay click
    document.querySelectorAll('.modal-overlay').forEach(overlay => {
      overlay.addEventListener('click', (e) => {
        if (e.target === overlay) {
          overlay.classList.remove('active');
        }
      });
    });

    // Usage enabled checkbox toggle
    document.getElementById('itemUsageEnabled').addEventListener('change', (e) => {
      document.getElementById('usageFields').style.display = e.target.checked ? 'block' : 'none';
    });

    // Item form submit
    dom.itemForm.addEventListener('submit', handleItemSubmit);

    // Replacement form submit
    dom.replacementForm.addEventListener('submit', handleReplacementSubmit);

    // Usage form submit
    dom.usageForm.addEventListener('submit', handleUsageSubmit);

    // Telegram form submit
    dom.telegramForm.addEventListener('submit', handleTelegramSubmit);

    // Test Telegram button
    dom.testTelegramBtn.addEventListener('click', (e) => {
      e.preventDefault();
      handleTestTelegram();
    });

    // Disable Telegram button
    dom.disableTelegramBtn.addEventListener('click', handleDisableTelegram);

    // Edit item button
    dom.editItemBtn.addEventListener('click', () => {
      if (state.selectedItem) {
        const itemId = state.selectedItem.id;
        showListView();
        setTimeout(() => openItemModal(itemId), 100);
      }
    });

    // Delete item button
    dom.deleteItemBtn.addEventListener('click', handleDeleteItem);

    // Search input - real-time filtering
    dom.searchInput.addEventListener('input', (e) => {
      state.searchQuery = e.target.value.trim();
      applyFilter();
      renderItems();
    });

    // Keyboard shortcuts
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        document.querySelectorAll('.modal-overlay.active').forEach(m => m.classList.remove('active'));
        closeDayPopup();
      }
      if (e.key === 'n' && !e.target.closest('input, textarea, select')) {
        openItemModal();
      }
    });

    // Setup view toggle & calendar navigation
    setupViewToggle();
    setupCalendarNavigation();
  }

  async function handleItemSubmit(e) {
    e.preventDefault();

    const editId = document.getElementById('editItemId').value;
    const formData = {
      name: document.getElementById('itemName').value.trim(),
      category: document.getElementById('itemCategory').value,
      description: document.getElementById('itemDescription').value.trim(),
      time_interval_type: document.getElementById('itemIntervalType').value,
      time_interval_value: parseInt(document.getElementById('itemIntervalValue').value) || 1,
      last_replaced_date: document.getElementById('itemLastReplaced').value || null,
      next_due_date: document.getElementById('itemNextDue').value || null,
      usage_enabled: document.getElementById('itemUsageEnabled').checked,
      usage_interval_value: parseInt(document.getElementById('itemUsageInterval').value) || 0,
      usage_unit: document.getElementById('itemUsageUnit').value.trim(),
      current_usage_count: parseFloat(document.getElementById('itemCurrentUsage').value) || 0,
      part_number: document.getElementById('itemPartNumber').value.trim(),
      manufacturer: document.getElementById('itemManufacturer').value.trim(),
      specifications: document.getElementById('itemSpecifications').value.trim(),
      reorder_url: document.getElementById('itemReorderUrl').value.trim(),
      notes: document.getElementById('itemNotes').value.trim()
    };

    try {
      if (editId) {
        await apiRequest('PUT', `/api/items/${editId}`, formData);
        showToast('Item updated successfully', 'success');
      } else {
        await apiRequest('POST', '/api/items', formData);
        showToast('Item added successfully', 'success');
      }

      closeModal('itemModal');
      
      if (editId) {
        // Refresh and stay on detail view
        await loadItems();
        showDetailView(editId);
      } else {
        await loadItems();
      }
    } catch (error) {
      console.error('Failed to save item:', error);
    }
  }

  async function handleReplacementSubmit(e) {
    e.preventDefault();

    const itemId = document.getElementById('replacementItemId').value;
    const notes = document.getElementById('replacementNotes').value.trim();

    try {
      await apiRequest('POST', `/api/items/${itemId}/replace`, {
        notes
      });

      closeModal('replacementModal');
      
      // Refresh current view
      if (state.selectedItem && state.selectedItem.id === itemId) {
        showDetailView(itemId);
      } else {
        await loadItems();
      }
    } catch (error) {
      console.error('Failed to record replacement:', error);
    }
  }

  async function handleUsageSubmit(e) {
    e.preventDefault();

    const itemId = document.getElementById('usageItemId').value;
    const amount = parseInt(document.getElementById('usageAmount').value) || 1;

    try {
      await apiRequest('POST', `/api/items/${itemId}/usage`, { amount });

      closeModal('usageModal');
      
      // Refresh current view
      if (state.selectedItem && state.selectedItem.id === itemId) {
        showDetailView(itemId);
      } else {
        await loadItems();
      }
    } catch (error) {
      console.error('Failed to add usage:', error);
    }
  }

  async function handleDeleteItem() {
    if (!state.selectedItem) return;

    const confirmed = confirm(`Are you sure you want to delete "${state.selectedItem.name}"?`);
    if (!confirmed) return;

    try {
      await apiRequest('DELETE', `/api/items/${state.selectedItem.id}`);
      showToast('Item deleted', 'success');
      showListView();
      await loadItems();
    } catch (error) {
      console.error('Failed to delete item:', error);
    }
  }

  // --- View Toggle & Calendar Functions ---
  function setupViewToggle() {
    if (!dom.viewToggle) return;
    
    dom.viewToggle.addEventListener('click', (e) => {
      const btn = e.target.closest('.view-toggle-btn');
      if (!btn) return;
      
      const view = btn.dataset.view;
      switchDisplayView(view);
    });
  }

  function switchDisplayView(view) {
    state.displayView = view;
    
    // Update toggle buttons
    dom.viewToggle.querySelectorAll('.view-toggle-btn').forEach(b => {
      b.classList.toggle('active', b.dataset.view === view);
    });
    
    // Show/hide containers
    dom.listContainer.style.display = view === 'list' ? 'block' : 'none';
    dom.calendarContainer.style.display = view === 'calendar' ? 'block' : 'none';
    
    if (view === 'calendar') {
      renderCalendar();
    }
  }

  function setupCalendarNavigation() {
    dom.prevMonthBtn.addEventListener('click', () => {
      state.calendarMonth--;
      if (state.calendarMonth < 0) {
        state.calendarMonth = 11;
        state.calendarYear--;
      }
      renderCalendar();
    });

    dom.nextMonthBtn.addEventListener('click', () => {
      state.calendarMonth++;
      if (state.calendarMonth > 11) {
        state.calendarMonth = 0;
        state.calendarYear++;
      }
      renderCalendar();
    });
  }

  function renderCalendar() {
    const year = state.calendarYear;
    const month = state.calendarMonth;
    const today = new Date();
    today.setHours(0, 0, 0, 0);

    // Month title
    const monthNames = ['January', 'February', 'March', 'April', 'May', 'June',
      'July', 'August', 'September', 'October', 'November', 'December'];
    dom.calendarTitle.textContent = `${monthNames[month]} ${year}`;

    // Calculate days in the calendar grid
    const firstDay = new Date(year, month, 1);
    const lastDay = new Date(year, month + 1, 0);
    const startWeekday = firstDay.getDay(); // 0=Sun
    const daysInMonth = lastDay.getDate();

    // Previous month padding
    const prevMonthLastDay = new Date(year, month, 0).getDate();

    // Group items by their next_due_date for this calendar
    const eventsByDate = {};
    for (const item of state.items) {
      if (!item.next_due_date) continue;
      
      const dueDate = new Date(item.next_due_date + 'T00:00:00');
      const key = `${dueDate.getFullYear()}-${String(dueDate.getMonth() + 1).padStart(2, '0')}-${String(dueDate.getDate()).padStart(2, '0')}`;
      
      if (!eventsByDate[key]) {
        eventsByDate[key] = [];
      }
      eventsByDate[key].push(item);
    }

    // Build calendar days
    const days = [];
    
    // Previous month padding days
    for (let i = startWeekday - 1; i >= 0; i--) {
      const day = prevMonthLastDay - i;
      const d = new Date(year, month - 1, day);
      const key = dateKey(d);
      days.push({ day, date: d, isCurrentMonth: false, events: eventsByDate[key] || [] });
    }

    // Current month days
    for (let day = 1; day <= daysInMonth; day++) {
      const d = new Date(year, month, day);
      const key = dateKey(d);
      days.push({ day, date: d, isCurrentMonth: true, events: eventsByDate[key] || [] });
    }

    // Next month padding to fill 6 rows (42 cells) or 5 rows (35 cells)
    const totalCellsSoFar = days.length;
    const totalCells = totalCellsSoFar >= 40 ? 42 : 35;
    const remainingDays = totalCells - totalCellsSoFar;
    for (let day = 1; day <= remainingDays; day++) {
      const d = new Date(year, month + 1, day);
      const key = dateKey(d);
      days.push({ day, date: d, isCurrentMonth: false, events: eventsByDate[key] || [] });
    }

    // Render calendar grid
    dom.calendarGrid.innerHTML = days.map(({ day, date, isCurrentMonth, events }) => {
      const isToday = date.getTime() === today.getTime();
      const classes = ['calendar-day'];
      if (!isCurrentMonth) classes.push('other-month');
      if (isToday) classes.push('today');

      // Build event elements (max 3 shown + "more" indicator)
      let eventsHtml = '';
      const maxShow = 3;
      const eventsToRender = events.slice(0, maxShow);
      
      for (const item of eventsToRender) {
        const statusClass = getCalendarEventStatusClass(item);
        const shortName = shortenItemNameForCalendar(item.name);
        eventsHtml += `<div class="calendar-event ${statusClass}" data-item-id="${item.id}" data-action="show-item" title="${escapeHtml(item.name)}">${shortName}</div>`;
      }
      
      if (events.length > maxShow) {
        eventsHtml += `<div class="calendar-more" data-year="${year}" data-month="${date.getMonth()}" data-date="${date.getDate()}" data-action="open-day">+${events.length - maxShow} more</div>`;
      }

      return `
        <div class="${classes.join(' ')}" data-year="${year}" data-month="${date.getMonth()}" data-date="${date.getDate()}" data-action="open-day">
          <div class="calendar-day-header">${day}</div>
          <div class="calendar-events">${eventsHtml}</div>
        </div>
      `;
    }).join('');
  }

  function dateKey(date) {
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
  }

  function getCalendarEventStatusClass(item) {
    if (item.usage_enabled && item.usage_interval_value) {
      return 'usage-based';
    }
    
    const days = item.days_until_due;
    if (days === null || days === undefined) return 'ok';
    if (days < 0) return 'overdue';
    if (days === 0) return 'due-today';
    if (days <= 7) return 'due-soon';
    return 'ok';
  }

  function shortenItemNameForCalendar(name) {
    // Remove common words and abbreviate for calendar display
    let short = name;
    
    // Common abbreviations
    const abbrevs = [
      ['Water Filter', 'Wtr Flt'],
      ['Air Filter', 'Air Flt'],
      ['Oil Change', 'Oil Chg'],
      ['Engine Oil', 'Eng Oil'],
      ['Cabin Air', 'Cabin Air'],
      ['Heating, Ventilation', 'HVAC'],
      ['Refrigerator', 'Fridge'],
      ['Washing Machine', 'Washer'],
      ['Dishwasher', 'DW'],
      ['Smoke Detector', 'Smoke Det'],
      ['Carbon Monoxide', 'CO'],
      ['Battery', 'Batt'],
      ['Replacement', 'Repl'],
    ];
    
    for (const [full, shortForm] of abbrevs) {
      short = short.replace(new RegExp(full, 'gi'), shortForm);
    }
    
    // Truncate to 15 chars max with ellipsis
    if (short.length > 15) {
      short = short.substring(0, 14) + '…';
    }
    
    return escapeHtml(short);
  }

  function openDayPopup(year, month, day) {
    const date = new Date(year, month, day);
    const key = dateKey(date);
    
    // Find events for this day
    const events = [];
    for (const item of state.items) {
      if (!item.next_due_date) continue;
      
      const dueDate = new Date(item.next_due_date + 'T00:00:00');
      const itemKey = dateKey(dueDate);
      
      if (itemKey === key) {
        events.push({ item, statusClass: getCalendarEventStatusClass(item) });
      }
    }

    // Format the date for display
    const monthNames = ['January', 'February', 'March', 'April', 'May', 'June',
      'July', 'August', 'September', 'October', 'November', 'December'];
    const dayNames = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
    const title = `${dayNames[date.getDay()]}, ${monthNames[month]} ${day}`;

    // Create popup dynamically if it doesn't exist
    let popupOverlay = document.getElementById('calendarDayPopupOverlay');
    if (!popupOverlay) {
      popupOverlay = document.createElement('div');
      popupOverlay.id = 'calendarDayPopupOverlay';
      popupOverlay.className = 'calendar-day-popup-overlay';
      popupOverlay.innerHTML = `
        <div class="calendar-day-popup">
          <div class="calendar-day-popup-header">
            <h3 id="calendarPopupTitle"></h3>
            <button class="calendar-day-popup-close" data-action="close-day-popup">&times;</button>
          </div>
          <div class="calendar-day-popup-body" id="calendarPopupBody"></div>
        </div>
      `;
      document.body.appendChild(popupOverlay);
      
      // Close on overlay click
      popupOverlay.addEventListener('click', (e) => {
        if (e.target === popupOverlay) closeDayPopup();
      });
    }

    const popupTitle = document.getElementById('calendarPopupTitle');
    const popupBody = document.getElementById('calendarPopupBody');
    
    popupTitle.textContent = title;
    
    if (events.length === 0) {
      popupBody.innerHTML = '<div class="calendar-day-popup-empty">No items due on this day</div>';
    } else {
      popupBody.innerHTML = events.map(({ item, statusClass }) => {
        const statusText = getItemStatus(item).text;
        return `
          <div class="calendar-popup-event" data-item-id="${item.id}" data-action="show-item-popup">
            <div class="calendar-popup-event-dot ${statusClass}"></div>
            <div class="calendar-popup-event-info">
              <div class="calendar-popup-event-name">${escapeHtml(item.name)}</div>
              <div class="calendar-popup-event-detail">${statusText}${item.category ? ' · ' + escapeHtml(item.category) : ''}</div>
            </div>
          </div>
        `;
      }).join('');
    }

    popupOverlay.classList.add('active');
  }

  window.closeDayPopup = function() {
    const popupOverlay = document.getElementById('calendarDayPopupOverlay');
    if (popupOverlay) popupOverlay.classList.remove('active');
  };

  // --- Toast Notifications ---
  function showToast(message, type = 'info') {
    const toast = document.createElement('div');
    toast.className = `toast ${type}`;
    toast.textContent = message;
    
    dom.toastContainer.appendChild(toast);

    setTimeout(() => {
      toast.style.opacity = '0';
      toast.style.transform = 'translateX(100%)';
      toast.style.transition = 'all 250ms ease';
      
      setTimeout(() => toast.remove(), 250);
    }, 3000);
  }

  // --- Utility Functions ---
  function escapeHtml(text) {
    if (!text) return '';
    const div = document.createElement('div');
    div.textContent = text;
    return div.innerHTML;
  }

  function formatDate(dateStr) {
    if (!dateStr) return 'N/A';
    
    try {
      const date = new Date(dateStr + 'T00:00:00');
      return date.toLocaleDateString('en-US', { 
        year: 'numeric', 
        month: 'short', 
        day: 'numeric' 
      });
    } catch (e) {
      return dateStr;
    }
  }

  function createInfoItem(label, value) {
    return `
      <div class="info-item">
        <div class="info-label">${label}</div>
        <div class="info-value">${value}</div>
      </div>
    `;
  }

  // --- Initialization ---
  function init() {
    cacheDOMElements();
    setupEventListeners();
    
    // Setup logout button
    const logoutBtn = document.getElementById('logoutBtn');
    if (logoutBtn) {
      logoutBtn.addEventListener('click', handleLogout);
    }
    
    // Fetch SSO status (logoutUrl for full SSO logout), then check the session
    fetch('/api/auth/status')
      .then((response) => response.json())
      .then((data) => { state.ssoLogoutUrl = data.logoutUrl || null; })
      .catch(() => { /* best-effort; logout falls back to app-local */ })
      .finally(() => {
        // Check authentication first before loading data
        checkAuth().then((isAuthenticated) => {
          if (isAuthenticated) {
            loadSettings();
            loadItems();
            connectWebSocket();
          }
        });
      });
  }

  // Start the app when DOM is ready
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }


})();
