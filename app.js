'use strict';

// Anti-clickjacking defense-in-depth (GitHub Pages cannot send X-Frame-Options headers).
try {
  if (window.top !== window.self) {
    window.top.location = window.self.location.href;
  }
} catch {
  document.documentElement.style.display = 'none';
}

const state = {
  token: localStorage.getItem('tz_survey_token') || '',
  user: JSON.parse(localStorage.getItem('tz_survey_user') || 'null'),
  section: 'home',
  surveyTab: 'RECCE',
  builderType: 'RECCE',
  builderFields: [],
  builderTitle: '',
  projects: [],
  users: [],
  boreholes: [],
  assignments: [],
  tanzaniaCodes: [],
  overviewSurveys: [],
  overviewShowSurveys: true,
  bhStatusFilter: '',
  bhSelectedTypes: new Set(),
  bhSelectedId: null,
  formsHistory: [],
  surveys: [],
  overviewPreset: '30d',
  overviewFrom: '',
  overviewTo: '',
  activityMode: 'daily',
  lastOverviewData: null,
  notifications: [],
  unreadNotifications: 0,
  notifSeenIds: new Set(),
  notifAbort: null,
  notifPollTimer: null,
  notifPollInFlight: false,
  lastNotifPollAt: 0,
  formEditToken: '',
  formEditExpiresAt: 0,
  lastRefLoadedAt: 0,
  activeSurveyDetail: null,
  activeSurveySectionKey: null,
  detailReturnSection: 'surveys',
  cachedForms: {},
};

const DASH_CACHE_PREFIX = 'tz_survey_cache_v1_';
function readCache(key) {
  try {
    const raw = localStorage.getItem(DASH_CACHE_PREFIX + key);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed.data : null;
  } catch {
    return null;
  }
}
function writeCache(key, data) {
  try {
    localStorage.setItem(DASH_CACHE_PREFIX + key, JSON.stringify({ t: Date.now(), data }));
  } catch {}
}
function clearDashCache() {
  try {
    Object.keys(localStorage)
      .filter((k) => k.startsWith(DASH_CACHE_PREFIX))
      .forEach((k) => localStorage.removeItem(k));
  } catch {}
}
function hydrateStateFromCache() {
  const ref = readCache('ref');
  if (ref) {
    if (Array.isArray(ref.projects)) state.projects = ref.projects;
    if (Array.isArray(ref.users)) state.users = ref.users;
    if (Array.isArray(ref.boreholes)) state.boreholes = ref.boreholes;
    if (Array.isArray(ref.tanzaniaCodes)) state.tanzaniaCodes = ref.tanzaniaCodes;
    if (Array.isArray(ref.assignments)) state.assignments = ref.assignments;
  }
  const ov = readCache('overview');
  if (ov && ov.data) {
    state.lastOverviewData = ov.data;
    if (Array.isArray(ov.surveys)) state.overviewSurveys = ov.surveys;
  }
}

// Google Drive (Apps Script Web App) endpoint for live GitHub Pages hosting.
const GOOGLE_DRIVE_API_URL = 'https://script.google.com/macros/s/AKfycbzUJTahRU0XmKTsDysRFuOZkmTDhW7UPw7nYecqAMwSyd9IhtaMQjaVMXamUFEbnqF1/exec';

const isLocalHost = ['localhost', '127.0.0.1'].includes(window.location.hostname);
function isTrustedApiBase(url) {
  try {
    const parsed = new URL(url);
    if (isLocalHost && ['localhost', '127.0.0.1'].includes(parsed.hostname)) return true;
    return parsed.protocol === 'https:' &&
      ['script.google.com', 'script.googleusercontent.com'].includes(parsed.hostname) &&
      parsed.pathname.startsWith('/macros/');
  } catch {
    return false;
  }
}

function resolveApiBase() {
  try {
    if (!isLocalHost && GOOGLE_DRIVE_API_URL) {
      return GOOGLE_DRIVE_API_URL.trim().replace(/\/+$/, '');
    }
    const params = new URLSearchParams(window.location.search);
    const qp = params.get('api');
    if (qp) {
      const cleaned = qp.trim().replace(/\/+$/, '');
      if (isTrustedApiBase(cleaned)) {
        localStorage.setItem('tz_survey_api_url', cleaned);
      }
      params.delete('api');
      const nextUrl = window.location.pathname + (params.toString() ? `?${params.toString()}` : '') + window.location.hash;
      window.history.replaceState({}, '', nextUrl);
      if (isTrustedApiBase(cleaned)) return cleaned;
    }
    if (!isLocalHost) {
      const saved = (localStorage.getItem('tz_survey_api_url') || '').trim().replace(/\/+$/, '');
      if (saved && isTrustedApiBase(saved)) return saved;
    }
  } catch {}
  return '';
}

let API_BASE = resolveApiBase();
function isAppsScriptMode() {
  return Boolean(API_BASE && API_BASE.includes('script.google.com/macros/'));
}
function apiUrl(path) {
  if (!path) return path;
  if (/^https?:\/\//i.test(path)) return path;
  return API_BASE ? `${API_BASE}${path.startsWith('/') ? path : `/${path}`}` : path;
}

async function callAppsScript(action, payload = {}, method = 'POST') {
  if (method === 'GET') {
    const qs = new URLSearchParams({ action, ...(state.token ? { token: state.token } : {}), ...payload });
    const res = await fetch(`${API_BASE}?${qs.toString()}`, { cache: 'no-store' });
    const json = await res.json();
    if (json && json.error) {
      if (json.status === 401) logout();
      throw new Error(json.error);
    }
    return json;
  }
  const res = await fetch(API_BASE, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify({ action, token: state.token || '', ...payload }),
  });
  const json = await res.json();
  if (json && json.error) {
    if (json.status === 401) logout();
    throw new Error(json.error);
  }
  return json;
}

const esc = (s) => window.Charts.escapeHtml(s);
const safeUrl = (u) => (window.Charts.safeUrl ? window.Charts.safeUrl(u) : '');

function toast(msg, isError = false) {
  const el = document.getElementById('global-toast');
  el.textContent = msg;
  el.classList.toggle('is-error', isError);
  el.classList.remove('hidden');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => el.classList.add('hidden'), isError ? 6000 : 3200);
}

const _inflightGets = new Map();
window.__aqwaPerf = window.__aqwaPerf || [];

function recordApiPerf(method, path, clientMs, serverPerf) {
  const entry = {
    at: new Date().toISOString(),
    method,
    path,
    clientMs: Math.round(clientMs),
    server: serverPerf || null,
  };
  window.__aqwaPerf.push(entry);
  if (window.__aqwaPerf.length > 50) window.__aqwaPerf.shift();
  if (clientMs >= 2000) {
    console.info('[AQWA Perf]', `${method} ${path} ${Math.round(clientMs)}ms`, serverPerf || '');
  }
}

function debounce(fn, waitMs = 250) {
  let timer = null;
  return (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), waitMs);
  };
}

async function api(path, options = {}) {
  const method = (options.method || 'GET').toUpperCase();
  const dedupKey = method === 'GET' ? `${method}:${path}` : null;
  if (dedupKey && _inflightGets.has(dedupKey)) {
    return _inflightGets.get(dedupKey);
  }

  const run = (async () => {
    const t0 = performance.now();
    if (isAppsScriptMode()) {
      const parsedBody = options.body ? JSON.parse(options.body) : {};
      const [pathname, queryStr = ''] = path.split('?');
      const query = Object.fromEntries(new URLSearchParams(queryStr).entries());
      const json = await callAppsScript('route', { method, path: pathname, query, body: parsedBody }, 'POST');
      recordApiPerf(method, pathname, performance.now() - t0, json?._perf);
      return json;
    }
    const res = await fetch(apiUrl(path), {
      ...options,
      headers: {
        ...(options.body ? { 'Content-Type': 'application/json' } : {}),
        ...(state.token ? { Authorization: `Bearer ${state.token}` } : {}),
        ...(options.headers || {}),
      },
    });
    if (res.status === 401) {
      logout();
      throw new Error('Session expired. Please sign in again.');
    }
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch {}
    if (!res.ok) throw new Error(json?.error || json?.message || `HTTP ${res.status}`);
    recordApiPerf(method, path.split('?')[0], performance.now() - t0, json?._perf);
    return json;
  })();

  if (dedupKey) {
    _inflightGets.set(dedupKey, run);
    run.finally(() => _inflightGets.delete(dedupKey)).catch(() => {});
  }
  return run;
}

function isoDate(daysAgo = 0) {
  const d = new Date();
  d.setDate(d.getDate() - daysAgo);
  return d.toISOString().slice(0, 10);
}

function initials(name) {
  return String(name || 'AD')
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((p) => p[0] || '')
    .join('')
    .toUpperCase() || 'AD';
}

function applyPreset(preset) {
  state.overviewPreset = preset;
  const today = isoDate(0);
  if (preset === 'today') {
    state.overviewFrom = today;
    state.overviewTo = today;
  } else if (preset === '7d') {
    state.overviewFrom = isoDate(6);
    state.overviewTo = today;
  } else if (preset === '30d') {
    state.overviewFrom = isoDate(29);
    state.overviewTo = today;
  } else if (preset === 'month') {
    state.overviewFrom = today.slice(0, 8) + '01';
    state.overviewTo = today;
  } else {
    state.overviewFrom = '';
    state.overviewTo = '';
  }
  const fromEl = document.getElementById('overview-from');
  const toEl = document.getElementById('overview-to');
  if (fromEl) fromEl.value = state.overviewFrom;
  if (toEl) toEl.value = state.overviewTo;
  document.querySelectorAll('#date-presets .chip').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.preset === preset);
  });
}

function syncBadge(status) {
  if (status === 'synced') return '<span class="pill pill-success">Synced</span>';
  if (status === 'failed') return '<span class="pill pill-danger">Failed</span>';
  if (status === 'syncing') return '<span class="pill pill-info">Syncing</span>';
  return '<span class="pill pill-warning">Pending</span>';
}

function bhStatusClass(status) {
  if (status === 'Active') return 'pill-success';
  if (status === 'Needs Repair') return 'pill-warning';
  return 'pill-danger';
}

async function loadLoginStats() {
  try {
    const stats = isAppsScriptMode()
      ? await callAppsScript('publicStats', {}, 'GET')
      : await fetch(apiUrl('/api/public/stats'), { cache: 'no-store' }).then((r) => (r.ok ? r.json() : null));
    if (!stats) return;
    window._lastPublicStats = stats;
    hmAnimateNumber(document.getElementById('login-stat-rehab'), stats.rehabCompleted, 850);
    hmAnimateNumber(document.getElementById('login-stat-boreholes'), stats.boreholesTracked, 850);
    hmAnimateNumber(document.getElementById('login-stat-surveys'), stats.surveysCompleted, 850);
    hmAnimateNumber(document.getElementById('login-stat-households'), stats.householdsServed, 850);
  } catch {}
}

// Interactive login UX: password visibility toggle + subtle parallax orbs
(function bindLoginInteractiveUi() {
  const unlockNoAutofill = (el) => {
    if (!el) return;
    const clearRo = () => el.removeAttribute('readonly');
    el.addEventListener('pointerdown', clearRo, { passive: true });
    el.addEventListener('touchstart', clearRo, { passive: true });
    el.addEventListener('focus', clearRo, { passive: true });
    el.addEventListener('keydown', clearRo, { passive: true });
  };
  const passInput = document.getElementById('login-password');
  unlockNoAutofill(passInput);
  unlockNoAutofill(document.getElementById('fb-unlock-password'));
  document.getElementById('login-username')?.addEventListener('input', () => passInput?.removeAttribute('readonly'), { once: true });
  const toggleBtn = document.getElementById('login-toggle-pass');
  if (toggleBtn && passInput) {
    toggleBtn.addEventListener('click', () => {
      const showing = passInput.type === 'text';
      passInput.type = showing ? 'password' : 'text';
      toggleBtn.setAttribute('aria-label', showing ? 'Show password' : 'Hide password');
      toggleBtn.setAttribute('title', showing ? 'Show password' : 'Hide password');
      toggleBtn.innerHTML = showing
        ? '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/></svg>'
        : '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M9.88 9.88a3 3 0 1 0 4.24 4.24"/><path d="M10.73 5.08A10.43 10.43 0 0 1 12 5c7 0 10 7 10 7a13.16 13.16 0 0 1-1.67 2.68"/><path d="M6.61 6.61A13.526 13.526 0 0 0 2 12s3 7 10 7a9.74 9.74 0 0 0 5.39-1.61"/><line x1="2" y1="2" x2="22" y2="22"/></svg>';
    });
  }

  const aside = document.getElementById('login-aside');
  if (aside && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    const orbs = aside.querySelectorAll('.lg-orb');
    let rafId = 0;
    aside.addEventListener('pointermove', (ev) => {
      if (rafId) return;
      rafId = requestAnimationFrame(() => {
        rafId = 0;
        const rect = aside.getBoundingClientRect();
        const nx = (ev.clientX - rect.left) / Math.max(1, rect.width) - 0.5;
        const ny = (ev.clientY - rect.top) / Math.max(1, rect.height) - 0.5;
        orbs.forEach((orb, idx) => {
          const depth = (idx + 1) * 16;
          orb.style.transform = `translate3d(${(nx * depth).toFixed(1)}px, ${(ny * depth).toFixed(1)}px, 0)`;
        });
      });
    });
    aside.addEventListener('pointerleave', () => {
      orbs.forEach((orb) => { orb.style.transform = ''; });
    });
  }
})();

// ----- Auth & Session Idle Timeout -----
const SESSION_IDLE_MS = 60 * 60 * 1000; // 60 minutes
let idleTimeoutTimer = null;
let idleListenersBound = false;

function resetIdleTimer() {
  clearTimeout(idleTimeoutTimer);
  if (!state.token) return;
  idleTimeoutTimer = setTimeout(() => {
    if (state.token) {
      toast('Signed out after 60 minutes of inactivity for security.', true);
      logout();
    }
  }, SESSION_IDLE_MS);
}

function bindIdleMonitor() {
  if (idleListenersBound) return;
  idleListenersBound = true;
  ['mousemove', 'keydown', 'click', 'touchstart'].forEach((evt) => {
    document.addEventListener(evt, resetIdleTimer, { passive: true });
  });
}

function logout() {
  const prevToken = state.token;
  clearTimeout(idleTimeoutTimer);
  stopNotificationStream();
  if (prevToken && isAppsScriptMode() && API_BASE) {
    fetch(API_BASE, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({ action: 'logout', token: prevToken }),
    }).catch(() => {});
  }
  state.token = '';
  state.user = null;
  state.formEditToken = '';
  state.formEditExpiresAt = 0;
  state.notifications = [];
  state.unreadNotifications = 0;
  state.notifSeenIds = new Set();
  renderNotifications();
  localStorage.removeItem('tz_survey_token');
  localStorage.removeItem('tz_survey_user');
  localStorage.removeItem('oyu_gh_publish_token');
  clearDashCache();
  state.lastRefLoadedAt = 0;
  const pwEl = document.getElementById('login-password');
  if (pwEl) pwEl.value = '';
  document.getElementById('notif-dropdown')?.classList.add('hidden');
  document.getElementById('app-shell').classList.add('hidden');
  document.getElementById('login-view').classList.remove('hidden');
  loadLoginStats();
}

async function initApp() {
  if (!state.token) {
    logout();
    return;
  }
  if (state.user && String(state.user.role || '').toLowerCase() !== 'admin') {
    logout();
    const errEl = document.getElementById('login-error');
    if (errEl) {
      errEl.textContent = 'Access denied. This dashboard is restricted to administrators.';
      errEl.classList.remove('hidden');
    }
    return;
  }
  bindIdleMonitor();
  resetIdleTimer();
  document.getElementById('login-view').classList.add('hidden');
  document.getElementById('app-shell').classList.remove('hidden');
  const fullName = state.user?.fullName || 'User';
  document.getElementById('current-user-name').textContent = fullName;
  document.getElementById('current-user-avatar').textContent = initials(fullName);
  document.getElementById('current-user-role').textContent = state.user?.role || '';
  applyPreset('30d');
  bindNotificationUI();
  // Paint immediately from cached data while fresh data syncs in parallel.
  hydrateStateFromCache();
  if (state.users.length || state.boreholes.length || state.tanzaniaCodes.length) {
    populateFilterDropdowns();
  }
  if (state.section === 'overview' && state.lastOverviewData) {
    renderOverviewData(state.lastOverviewData);
  }
  const initialSection = resolveInitialSection();
  state.section = initialSection;
  await Promise.all([
    loadReferenceData().catch(() => {}),
    switchSection(initialSection, { replace: true }).catch(() => {}),
    loadNotifications(true).catch(() => {}),
    checkAdminBroadcasts().catch(() => {}),
  ]);
  startNotificationStream();
}

// ----- Real-Time Survey Notifications -----
function relativeTime(iso) {
  if (!iso) return '';
  const diffSec = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 1000));
  if (diffSec < 60) return 'just now';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
  return `${Math.floor(diffSec / 86400)}d ago`;
}

function updateDesktopAlertButton() {
  const btn = document.getElementById('notif-enable-desktop-btn');
  if (!btn) return;
  const supported = typeof window.Notification !== 'undefined';
  btn.classList.toggle('hidden', !supported || Notification.permission !== 'default');
}

function renderNotifications() {
  const badge = document.getElementById('notif-badge');
  const listEl = document.getElementById('notif-list');
  const readAllBtn = document.getElementById('notif-read-all-btn');
  const unread = Number(state.unreadNotifications || 0);
  if (badge) {
    badge.textContent = unread > 99 ? '99+' : String(unread);
    badge.classList.toggle('hidden', unread <= 0);
  }
  if (readAllBtn) readAllBtn.classList.toggle('hidden', unread <= 0);
  updateDesktopAlertButton();
  if (!listEl) return;

  if (!state.notifications.length) {
    listEl.innerHTML = '<div class="notif-empty">No new survey notifications yet.</div>';
    return;
  }
  listEl.innerHTML = state.notifications.map((n) => `
    <button class="notif-item ${n.isRead ? '' : 'is-unread'}" type="button" data-notif-id="${esc(n.id)}" data-survey-id="${esc(n.surveyId || '')}">
      <span class="notif-dot"></span>
      <div class="notif-content">
        <div class="notif-title-row">
          <span class="notif-title">${esc(n.title)}</span>
          <span class="notif-time">${esc(relativeTime(n.createdAt))}</span>
        </div>
        <div class="notif-msg">${esc(n.message)}</div>
      </div>
    </button>
  `).join('');
}

async function loadNotifications(initial = false) {
  if (!state.token || state.notifPollInFlight) return;
  state.notifPollInFlight = true;
  state.lastNotifPollAt = Date.now();
  try {
    const res = await api('/api/notifications?limit=40');
    const items = Array.isArray(res.notifications) ? res.notifications : [];
    if (!initial) {
      const fresh = items.filter((n) => !state.notifSeenIds.has(n.id) && !n.isRead);
      for (const n of fresh.slice().reverse()) {
        handleIncomingNotification(n, false);
      }
    }
    state.notifications = items;
    state.unreadNotifications = Number(res.unreadCount || 0);
    items.forEach((n) => state.notifSeenIds.add(n.id));
    renderNotifications();
  } catch {} finally {
    state.notifPollInFlight = false;
  }
}

function handleIncomingNotification(n, prepend = true) {
  if (!n || !n.id || state.notifSeenIds.has(n.id)) return;
  state.notifSeenIds.add(n.id);
  if (prepend) {
    state.notifications = [n, ...state.notifications].slice(0, 40);
    if (!n.isRead) state.unreadNotifications += 1;
    renderNotifications();
  }
  const bell = document.getElementById('notif-bell-btn');
  if (bell) {
    bell.classList.remove('has-pulse');
    void bell.offsetWidth;
    bell.classList.add('has-pulse');
  }
  toast(n.message || n.title || 'New survey submitted.');

  if (typeof window.Notification !== 'undefined' && Notification.permission === 'granted' && document.hidden) {
    try {
      const desktop = new Notification(n.title || 'New Survey Submitted', { body: n.message || '' });
      desktop.onclick = () => {
        window.focus();
        desktop.close();
        if (n.surveyId) openNotificationSurvey(n.id, n.surveyId);
      };
    } catch {}
  }

  if (n.type === 'survey_submitted') {
    if (state.section === 'overview') loadOverview().catch(() => {});
    else if (state.section === 'surveys') loadSurveys().catch(() => {});
    else if (state.section === 'attendance') loadAttendance().catch(() => {});
  } else if (String(n.type || '').startsWith('attendance') && state.section === 'attendance') {
    loadAttendance().catch(() => {});
  }
}

async function openNotificationSurvey(notifId, surveyId) {
  document.getElementById('notif-dropdown')?.classList.add('hidden');
  document.getElementById('notif-bell-btn')?.setAttribute('aria-expanded', 'false');
  const item = state.notifications.find((x) => x.id === notifId);
  if (item && !item.isRead) {
    item.isRead = true;
    state.unreadNotifications = Math.max(0, state.unreadNotifications - 1);
    renderNotifications();
    api(`/api/notifications/${encodeURIComponent(notifId)}/read`, { method: 'PATCH' }).catch(() => {});
  }
  if (!surveyId) return;
  try {
    const res = await api(`/api/surveys/${encodeURIComponent(surveyId)}`);
    if (res?.survey) openSurveyDetail(res.survey);
  } catch (err) {
    toast(err.message || 'Could not load survey details.', true);
  }
}

function stopNotificationStream() {
  if (state.notifAbort) {
    try { state.notifAbort.abort(); } catch {}
    state.notifAbort = null;
  }
  if (state.notifPollTimer) {
    clearInterval(state.notifPollTimer);
    state.notifPollTimer = null;
  }
}

function startNotificationStream() {
  stopNotificationStream();
  if (!state.token) return;

  // Fast non-overlapping polling keeps dashboard notifications & active views live without manual refresh.
  const pollMs = isAppsScriptMode() ? 12000 : 8000;
  state.notifPollTimer = setInterval(() => {
    if (state.token && !document.hidden) loadNotifications(false);
  }, pollMs);

  if (isAppsScriptMode()) return;

  const connect = async () => {
    if (!state.token) return;
    const ctrl = new AbortController();
    state.notifAbort = ctrl;
    try {
      const res = await fetch(apiUrl('/api/notifications/stream'), {
        headers: { Authorization: `Bearer ${state.token}` },
        signal: ctrl.signal,
      });
      if (!res.ok || !res.body) return;
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buf = '';
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        const parts = buf.split('\n\n');
        buf = parts.pop() || '';
        for (const chunk of parts) {
          const dataLine = chunk.split('\n').find((l) => l.startsWith('data: '));
          if (!dataLine) continue;
          try {
            const payload = JSON.parse(dataLine.slice(6));
            handleIncomingNotification(payload, true);
          } catch {}
        }
      }
    } catch (err) {
      if (ctrl.signal.aborted) return;
    }
    if (!ctrl.signal.aborted && state.token) {
      setTimeout(connect, 5000);
    }
  };
  connect();
}

function bindNotificationUI() {
  if (bindNotificationUI._bound) return;
  bindNotificationUI._bound = true;

  const wrap = document.getElementById('notif-bell-wrap');
  const bellBtn = document.getElementById('notif-bell-btn');
  const dropdown = document.getElementById('notif-dropdown');
  const readAllBtn = document.getElementById('notif-read-all-btn');
  const desktopBtn = document.getElementById('notif-enable-desktop-btn');
  const listEl = document.getElementById('notif-list');

  bellBtn?.addEventListener('click', (e) => {
    e.stopPropagation();
    const open = dropdown.classList.toggle('hidden') === false;
    bellBtn.setAttribute('aria-expanded', String(open));
    if (open) loadNotifications(true);
  });

  // Immediately refresh notifications when returning to the dashboard tab/window.
  const triggerResumeCheck = () => {
    if (!state.token || document.hidden) return;
    if (Date.now() - (state.lastNotifPollAt || 0) >= 4000) {
      loadNotifications(false);
    }
  };
  document.addEventListener('visibilitychange', triggerResumeCheck);
  window.addEventListener('focus', triggerResumeCheck);

  dropdown?.addEventListener('click', (e) => e.stopPropagation());

  document.addEventListener('click', (e) => {
    if (!wrap || wrap.contains(e.target)) return;
    dropdown?.classList.add('hidden');
    bellBtn?.setAttribute('aria-expanded', 'false');
  });

  readAllBtn?.addEventListener('click', async () => {
    try {
      await api('/api/notifications/read-all', { method: 'POST' });
      state.notifications.forEach((n) => { n.isRead = true; });
      state.unreadNotifications = 0;
      renderNotifications();
    } catch (err) {
      toast(err.message, true);
    }
  });

  desktopBtn?.addEventListener('click', async () => {
    if (typeof window.Notification === 'undefined') return;
    try {
      const perm = await Notification.requestPermission();
      updateDesktopAlertButton();
      if (perm === 'granted') toast('Desktop alerts enabled for submitted surveys.');
    } catch {}
  });

  listEl?.addEventListener('click', (e) => {
    const item = e.target.closest('[data-notif-id]');
    if (!item) return;
    openNotificationSurvey(item.dataset.notifId, item.dataset.surveyId);
  });
}

async function fetchStaticTanzaniaCodes() {
  try {
    const res = await fetch('data/tanzania_codes.json?v=20261228a', { cache: 'default' });
    if (!res.ok) return [];
    const data = await res.json();
    return Array.isArray(data) ? data : (Array.isArray(data?.codes) ? data.codes : []);
  } catch {
    return [];
  }
}

async function loadReferenceData() {
  const appsMode = isAppsScriptMode();
  const [prjRes, usrRes, bhRes, cfgRes, codeRes] = await Promise.all([
    api('/api/projects'),
    api('/api/users'),
    api('/api/boreholes'),
    api('/api/config'),
    appsMode
      ? fetchStaticTanzaniaCodes().then((codes) => ({ codes }))
      : api('/api/codes/tanzania').catch(() => fetchStaticTanzaniaCodes().then((codes) => ({ codes }))),
  ]);
  state.projects = prjRes.projects;
  state.users = usrRes.users;
  state.boreholes = bhRes.boreholes;
  if (Array.isArray(codeRes?.codes) && codeRes.codes.length) {
    state.tanzaniaCodes = codeRes.codes;
  } else if (!state.tanzaniaCodes.length) {
    state.tanzaniaCodes = await fetchStaticTanzaniaCodes();
  }
  state.lastRefLoadedAt = Date.now();
  writeCache('ref', {
    projects: state.projects,
    users: state.users,
    boreholes: state.boreholes,
    tanzaniaCodes: state.tanzaniaCodes,
    assignments: state.assignments,
  });

  const badge = document.getElementById('onedrive-badge');
  const dot = document.getElementById('onedrive-dot');
  const mode = cfgRes?.onedrive?.mode;
  const isGoogleDrive = mode === 'google_drive';
  const isLive = mode === 'graph' || isGoogleDrive;
  badge.textContent = isGoogleDrive ? 'Google Drive: Live' : isLive ? 'OneDrive: Graph Live' : 'OneDrive: Local Staging';
  dot.classList.toggle('local', !isLive);

  populateFilterDropdowns();
  if (state.section === 'overview' && state.lastOverviewData) {
    renderOverviewData(state.lastOverviewData);
  } else if (state.section === 'boreholes') {
    loadBoreholes();
  }
}

function getLocationCatalog() {
  const entries = [];
  for (const c of (state.tanzaniaCodes || [])) {
    entries.push({ region: String(c.region || '').trim(), district: String(c.district || '').trim(), council: String(c.localCouncil || '').trim() });
  }
  for (const b of (state.boreholes || [])) {
    entries.push({ region: String(b.province || '').trim(), district: String(b.district || '').trim(), council: String(b.municipality || '').trim() });
  }
  for (const s of [...(state.overviewSurveys || []), ...(state.surveys || [])]) {
    entries.push({
      region: String(s.province || s.answers?.province || '').trim(),
      district: String(s.district || s.answers?.district || '').trim(),
      council: String(s.municipality || s.answers?.local_municipality || '').trim(),
    });
  }
  return entries.filter((e) => e.region || e.district || e.council);
}

function populateFilterDropdowns() {
  const regSel = document.getElementById('srv-province');
  const prevRegion = regSel ? regSel.value : '';
  const regions = [...new Set(getLocationCatalog().map((e) => e.region).filter(Boolean))].sort();
  regSel.innerHTML = '<option value="">All Regions</option>' + regions.map((p) => `<option value="${esc(p)}">${esc(p)}</option>`).join('');
  if (prevRegion && regions.includes(prevRegion)) regSel.value = prevRegion;
  syncSurveyDistrictDropdown();

  const surveyors = state.users.filter((u) => u.role === 'surveyor');
  document.getElementById('srv-surveyor').innerHTML = '<option value="">All Creators</option>' + surveyors.map((u) => `<option value="${esc(u.id)}">${esc(u.fullName)}</option>`).join('');
  const assignedSel = document.getElementById('srv-assigned');
  if (assignedSel) {
    assignedSel.innerHTML = '<option value="">All Assignees</option>' + surveyors.map((u) => `<option value="${esc(u.fullName)}">${esc(u.fullName)}</option>`).join('');
  }
}

function syncSurveyDistrictDropdown() {
  const region = document.getElementById('srv-province').value;
  const distSel = document.getElementById('srv-district');
  const prevDist = distSel.value;
  const districts = [...new Set(
    getLocationCatalog()
      .filter((e) => (!region || e.region === region) && e.district)
      .map((e) => e.district)
  )].sort();
  distSel.innerHTML = '<option value="">All Districts</option>' + districts.map((d) => `<option value="${esc(d)}">${esc(d)}</option>`).join('');
  distSel.disabled = false;
  if (prevDist && districts.includes(prevDist)) {
    distSel.value = prevDist;
  }
  syncSurveyCouncilDropdown();
}

function syncSurveyCouncilDropdown() {
  const region = document.getElementById('srv-province').value;
  const district = document.getElementById('srv-district').value;
  const councilSel = document.getElementById('srv-council');
  if (!councilSel) return;
  const prevCouncil = councilSel.value;
  const councils = [...new Set(
    getLocationCatalog()
      .filter((e) => (!region || e.region === region) && (!district || e.district === district) && e.council)
      .map((e) => e.council)
  )].sort();
  councilSel.innerHTML = '<option value="">All Local Councils</option>' + councils.map((c) => `<option value="${esc(c)}">${esc(c)}</option>`).join('');
  councilSel.disabled = false;
  if (prevCouncil && councils.includes(prevCouncil)) {
    councilSel.value = prevCouncil;
  }
}

// ----- Navigation -----
const SECTION_META = {
  home: ['Home', 'Oyu Green — Tanzania Borehole Project command center & impact overview.', 'Home'],
  overview: ['Overview', 'Real-time summary of Recce, Baseline & Rehab field surveys across Tanzania.', 'Overview'],
  analytics: ['Graphs & Statistics', 'Configure monthly and yearly targets — all progress rings, charts, and Home lifecycle bars react automatically.', 'Graphs & Statistics'],
  targets: ['Assign Monthly Targets', 'Assign separate monthly Recce, Baseline, and Rehab targets to each field surveyor and track achievement.', 'Assign Targets'],
  surveys: ['Survey Management', '', 'Surveys'],
  boreholes: ['Boreholes & GIS Map', 'Interactive spatial map and master dataset used for 500m GPS validation.', 'Boreholes & Map'],
  team: ['Team Members', 'Manage field team members, module permissions, KYC approval, and assigned locations.', 'Team Members'],
  attendance: ['Field Attendance & Activity Tracking', 'Daily check-in/out oversight, GPS movement routes, chronological timelines, and Excel reporting.', 'Field Attendance'],
  wash: ['WASH', 'Water, Sanitation, and Hygiene module workspace.', 'WASH'],
  chlorination: ['Chlorination', 'Chlorination dosing and water treatment module workspace.', 'Chlorination'],
  lsc: ['LSC', 'LSC module workspace and submissions.', 'LSC'],
  'water-testing': ['Water Testing', 'Water quality testing results and module workspace.', 'Water Testing'],
  grievance: ['Grievance', 'Community grievance tracking, resolution status, and field reports.', 'Grievance'],
  'form-builder': ['Form Builder', 'Manage versioned Recce, Baseline, and Rehab schemas with conditional logic.', 'Form Builder'],
  admins: ['Admin Control', 'Create and manage dashboard administrator accounts and access status.', 'Admin Control'],
  notifications: ['Send Mobile Notification', 'Broadcast a notification to mobile field apps or selected users.', 'Notifications'],
  'audit-logs': ['Audit Logs', 'Complete chronological trail of backend logins, logouts, surveys, approvals, and team actions.', 'Audit Logs'],
  updates: ['App Updates', 'Publish new Android APK releases for automatic verified updates on field devices.', 'App Updates'],
};

let _auditRefreshTimer = null;

function resolveInitialSection() {
  const hashSec = String(window.location.hash || '').replace(/^#/, '').trim();
  if (hashSec && SECTION_META[hashSec]) return hashSec;
  try {
    const saved = String(sessionStorage.getItem('tz_active_section') || '').trim();
    if (saved && SECTION_META[saved]) return saved;
  } catch {}
  return 'home';
}

window.addEventListener('popstate', (ev) => {
  if (!state.token) return;
  const raw = String(ev.state?.section || window.location.hash.replace(/^#/, '') || '').trim();
  if (raw === 'survey-detail' || raw === 'survey-edit') {
    const fallback = ev.state?.returnSection || state.detailReturnSection || 'surveys';
    switchSection(SECTION_META[fallback] ? fallback : 'surveys', { fromPopState: true }).catch(() => {});
    return;
  }
  const target = SECTION_META[raw] ? raw : 'home';
  switchSection(target, { fromPopState: true }).catch(() => {});
});

async function switchSection(section, opts = {}) {
  if (!SECTION_META[section]) section = 'home';
  if (section !== 'audit-logs' && _auditRefreshTimer) {
    clearInterval(_auditRefreshTimer);
    _auditRefreshTimer = null;
    const autoEl = document.getElementById('audit-auto-refresh');
    if (autoEl) autoEl.checked = false;
  }
  state.section = section;
  state.activeSurveyDetail = null;
  try { sessionStorage.setItem('tz_active_section', section); } catch {}
  if (!opts.fromPopState) {
    const targetHash = `#${section}`;
    try {
      if (opts.replace) {
        history.replaceState({ section }, '', targetHash);
      } else if (window.location.hash !== targetHash || history.state?.section !== section) {
        history.pushState({ section }, '', targetHash);
      }
    } catch {}
  }
  document.querySelectorAll('.section-panel').forEach((el) => el.classList.add('hidden'));
  document.getElementById(`section-${section}`).classList.remove('hidden');
  document.querySelectorAll('#main-nav .nav-item').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.section === section);
  });
  const topbar = document.querySelector('header.topbar');
  if (topbar) topbar.classList.remove('hidden');
  const [title, sub, crumb] = SECTION_META[section];
  document.getElementById('page-title').textContent = title;
  const subEl = document.getElementById('page-subtitle');
  subEl.textContent = sub;
  subEl.classList.toggle('hidden', !sub);
  const bcCurrent = document.getElementById('breadcrumb-current');
  if (bcCurrent) {
    bcCurrent.textContent = crumb;
    bcCurrent.classList.remove('breadcrumb-link');
    bcCurrent.onclick = null;
  }
  document.getElementById('breadcrumb-sub-sep')?.classList.add('hidden');
  const bcSub = document.getElementById('breadcrumb-sub');
  if (bcSub) {
    bcSub.textContent = '';
    bcSub.classList.add('hidden');
  }

  const isSurveys = section === 'surveys';
  const isTeam = section === 'team';
  document.getElementById('topbar-actions-default')?.classList.toggle('hidden', isSurveys || isTeam);
  document.getElementById('topbar-actions-surveys')?.classList.toggle('hidden', !isSurveys);
  document.getElementById('topbar-actions-team')?.classList.toggle('hidden', !isTeam);

  if (section === 'home') await loadHome();
  if (section === 'overview') await loadOverview();
  if (section === 'analytics') await loadAnalytics();
  if (section === 'targets') await loadTargets();
  if (section === 'surveys') await loadSurveys();
  if (section === 'team') await loadTeamMembers();
  if (section === 'attendance') await loadAttendance();
  if (section === 'form-builder') await loadFormBuilder();
  if (section === 'boreholes') await loadBoreholes();
  syncAdminLockBanners();
  if (section === 'admins') await loadAdmins();
  if (section === 'notifications') await loadBroadcastStudio();
  if (section === 'audit-logs') await loadAuditLogs();
  if (section === 'updates') await loadAppUpdates();
}

// ----- Home (Oyu Green Animated Showcase) -----
const HOME_STAGE_META = {
  RECCE: {
    kicker: 'Stage 01 · Identification & Assessment',
    title: 'Borehole Recce Assessment',
    desc: 'Initial field inspection capturing borehole functionality, pump subtype, water reliance, verified GPS location, and timestamped site photographs to qualify boreholes for rehabilitation.',
    highlights: ['GPS-Tagged Inspection', 'Pump & Status Checks', 'Water Reliance & Hygiene', 'Front & Side Photos'],
    cta: 'View Recce Surveys',
    color: '#0f766e',
    targetKey: 'recce',
    fallbackLbl: 'Recce Completed',
  },
  BASELINE: {
    kicker: 'Stage 02 · Community & Household Data',
    title: 'Household & Community Baseline',
    desc: 'Captures household water fetching effort (min/day & meters), boiling & stove fuel usage (TZS), health impacts, National ID, beneficiary signature, and an optional Community Representative survey.',
    highlights: ['Household Q1–Q38', 'Optional Community Rep Q1–Q18', 'National ID & Signature Pad', 'Conditional Smart Logic'],
    cta: 'View Baseline Surveys',
    color: '#2563eb',
    targetKey: 'baseline',
    fallbackLbl: 'Baseline Completed',
  },
  REHAB: {
    kicker: 'Stage 03 · 6-Stage Rehabilitation Lifecycle',
    title: 'Borehole Rehabilitation & Handover',
    desc: 'Complete 6-stage lifecycle tracking from pre-rehab water quality and mechanical repairs to post-rehab flow testing, site clearing, community handover, and carbon compliance documentation.',
    highlights: ['Pre / During / Post Photos', 'Water Quality & Flow Tests', '3 Verified Signatures', 'Carbon Compliance Ready'],
    cta: 'View Rehab Surveys',
    color: '#7c3aed',
    targetKey: 'rehab',
    fallbackLbl: 'Rehab Completed',
  },
};

let _hmActiveStage = 'RECCE';
let _hmLastStats = { total: 0, recce: 0, baseline: 0, rehab: 0, boreholes: 0, households: 0 };

function hmAnimateNumber(el, target, duration = 700) {
  if (!el) return;
  const end = Math.max(0, Math.round(Number(target) || 0));
  const start = Math.max(0, Number(String(el.textContent || '0').replace(/,/g, '')) || 0);
  if (start === end || window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    el.textContent = end.toLocaleString();
    return;
  }
  const t0 = performance.now();
  const step = (now) => {
    const p = Math.min(1, (now - t0) / duration);
    const eased = 1 - Math.pow(1 - p, 3);
    el.textContent = Math.round(start + (end - start) * eased).toLocaleString();
    if (p < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

function renderHomeStageDetail(stageKey) {
  const key = HOME_STAGE_META[stageKey] ? stageKey : 'RECCE';
  _hmActiveStage = key;
  const meta = HOME_STAGE_META[key];
  document.querySelectorAll('.hm-stage-card').forEach((btn) => {
    btn.classList.toggle('is-active', btn.dataset.hmStage === key);
  });
  const box = document.getElementById('hm-stage-detail');
  if (box) {
    box.classList.add('is-switching');
    setTimeout(() => {
      const kEl = document.getElementById('hm-sd-kicker');
      const tEl = document.getElementById('hm-sd-title');
      const dEl = document.getElementById('hm-sd-desc');
      const hEl = document.getElementById('hm-sd-highlights');
      const sEl = document.getElementById('hm-sd-share');
      const cta = document.getElementById('hm-sd-cta');
      if (kEl) { kEl.textContent = meta.kicker; kEl.style.color = meta.color; }
      if (tEl) tEl.textContent = meta.title;
      if (dEl) dEl.textContent = meta.desc;
      if (hEl) hEl.innerHTML = meta.highlights.map((h) => `<span>${esc(h)}</span>`).join('');
      const stageCount = key === 'RECCE' ? _hmLastStats.recce : key === 'BASELINE' ? _hmLastStats.baseline : _hmLastStats.rehab;
      const tCfg = loadTargetConfig();
      const activeMode = tCfg.mode === 'yearly' ? 'yearly' : 'monthly';
      const activeTargets = activeMode === 'yearly' ? tCfg.yearly : tCfg.monthly;
      const stageTarget = Math.max(0, Math.round(Number(activeTargets?.[meta.targetKey] || 0)));
      const lblEl = document.querySelector('.hm-sd-metric-lbl');
      if (stageTarget > 0) {
        const pct = Math.min(100, Math.round((stageCount / stageTarget) * 100));
        if (lblEl) lblEl.textContent = `${activeMode === 'yearly' ? 'Yearly' : 'Monthly'} Target Achieved`;
        if (sEl) { sEl.textContent = `${pct}%`; sEl.style.color = meta.color; }
      } else {
        if (lblEl) lblEl.textContent = meta.fallbackLbl;
        if (sEl) { sEl.textContent = stageCount.toLocaleString(); sEl.style.color = meta.color; }
      }
      if (cta) {
        cta.style.background = meta.color;
        cta.innerHTML = `${esc(meta.cta)} <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12h14"/><path d="m12 5 7 7-7 7"/></svg>`;
        cta.onclick = async () => {
          const typeSel = document.getElementById('srv-type');
          if (typeSel) typeSel.value = key;
          await switchSection('surveys');
        };
      }
      box.classList.remove('is-switching');
    }, 120);
  }
}

function buildDistributionFromSurveys(surveys) {
  const provMap = new Map();
  const distMap = new Map();
  const survMap = new Map();
  const list = Array.isArray(surveys) ? surveys : [];
  for (const s of list) {
    const prov = String(s?.province || s?.answers?.province || '').trim();
    if (prov) provMap.set(prov, (provMap.get(prov) || 0) + 1);
    const dist = String(s?.district || s?.answers?.district || '').trim();
    if (dist) distMap.set(dist, (distMap.get(dist) || 0) + 1);
    const name = String(s?.surveyorName || 'Unknown').trim() || 'Unknown';
    const cur = survMap.get(name) || { name, total: 0, recce: 0, baseline: 0, rehab: 0 };
    cur.total++;
    const st = String(s?.surveyType || 'RECCE').toUpperCase();
    if (st === 'BASELINE') cur.baseline++;
    else if (st === 'REHAB') cur.rehab++;
    else cur.recce++;
    survMap.set(name, cur);
  }
  const toRanked = (m) => Array.from(m.entries()).map(([label, count]) => ({ label, count })).sort((a, b) => b.count - a.count);
  return {
    byProvince: toRanked(provMap),
    byDistrict: toRanked(distMap),
    bySurveyor: Array.from(survMap.values()).sort((a, b) => b.total - a.total),
  };
}

function renderHomeData(data, publicStats) {
  const s = data?.summary || {};
  const bh = data?.boreholes || {};
  const recce = Number(s.totalRecce || 0);
  const baseline = Number(s.totalBaseline || 0);
  const rehab = Number(s.totalRehab || 0);
  const total = Number(s.totalSurveys || (recce + baseline + rehab));
  const boreholes = Number(bh.total || state.boreholes?.length || publicStats?.boreholesTracked || 0);
  const households = Number(publicStats?.householdsServed || 0);

  _hmLastStats = { total, recce, baseline, rehab, boreholes, households };

  hmAnimateNumber(document.getElementById('hm-hero-surveys'), total);
  hmAnimateNumber(document.getElementById('hm-hero-boreholes'), boreholes);
  hmAnimateNumber(document.getElementById('hm-hero-rehab'), rehab);

  hmAnimateNumber(document.getElementById('hm-stat-boreholes'), recce);
  hmAnimateNumber(document.getElementById('hm-stat-baseline'), baseline);
  hmAnimateNumber(document.getElementById('hm-stat-rehab'), rehab);
  hmAnimateNumber(document.getElementById('hm-stat-households'), households);

  const subB = document.getElementById('hm-stat-boreholes-sub');
  if (subB) subB.textContent = (boreholes || recce) ? `${recce} recce · ${bh.active || 0} active · ${bh.needsRepair || 0} need repair` : 'Ready for registration';
  const subBs = document.getElementById('hm-stat-baseline-sub');
  if (subBs) subBs.textContent = baseline ? `${baseline} baseline record${baseline === 1 ? '' : 's'} submitted` : 'Baseline assessments pending';
  const subR = document.getElementById('hm-stat-rehab-sub');
  if (subR) subR.textContent = rehab ? `${rehab} rehab record${rehab === 1 ? '' : 's'} submitted` : '6-stage lifecycle ready';
  const subH = document.getElementById('hm-stat-households-sub');
  if (subH) subH.textContent = households ? 'Verified community reach' : 'Updated from Recce & Baseline';

  const tCfg = loadTargetConfig();
  const activeMode = tCfg.mode === 'yearly' ? 'yearly' : 'monthly';
  const activeTargets = activeMode === 'yearly' ? tCfg.yearly : tCfg.monthly;
  const targetLabel = activeMode === 'yearly' ? 'Yearly Target' : 'Monthly Target';
  const setBar = (countId, barId, val, targetVal) => {
    const rawT = Number(targetVal);
    const t = Number.isFinite(rawT) ? Math.max(0, Math.round(rawT)) : 0;
    const pct = t > 0 ? Math.min(100, Math.round((val / t) * 100)) : 0;
    const cEl = document.getElementById(countId);
    if (cEl) {
      cEl.textContent = `${val.toLocaleString()} / ${t.toLocaleString()}`;
      if (cEl.parentElement) {
        const meta = t > 0 ? `${pct}% (${targetLabel})` : `No target (${targetLabel})`;
        cEl.parentElement.innerHTML = `<strong id="${countId}">${val.toLocaleString()} / ${t.toLocaleString()}</strong> · ${meta}`;
      }
    }
    const bEl = document.getElementById(barId);
    if (bEl) {
      const visualPct = t > 0 && val > 0 ? Math.max(4, pct) : 0;
      requestAnimationFrame(() => { bEl.style.width = `${visualPct}%`; });
    }
  };
  setBar('hm-stage-recce-count', 'hm-stage-recce-bar', recce, activeTargets.recce);
  setBar('hm-stage-base-count', 'hm-stage-base-bar', baseline, activeTargets.baseline);
  setBar('hm-stage-rehab-count', 'hm-stage-rehab-bar', rehab, activeTargets.rehab);

  const rawRegions = data?.distribution?.byProvince || data?.byProvince || [];
  const regions = (rawRegions.length ? rawRegions : buildDistributionFromSurveys(state.overviewSurveys || state.surveys || []).byProvince).slice(0, 5);
  const regList = document.getElementById('hm-regions-list');
  const regBadge = document.getElementById('hm-regions-badge');
  if (regBadge) {
    regBadge.textContent = regions.length
      ? `${regions.length} active region${regions.length === 1 ? '' : 's'} · 189 councils`
      : '31 Regions · 189 Councils';
  }
  if (regList) {
    if (!regions.length) {
      regList.innerHTML = '<div class="muted small">Regional coverage updates automatically as field surveys sync.</div>';
    } else {
      const maxCnt = Math.max(1, ...regions.map((r) => Number(r.count || 0)));
      regList.innerHTML = regions.map((r) => {
        const cnt = Number(r.count || 0);
        const w = Math.max(8, Math.round((cnt / maxCnt) * 100));
        return `
          <div class="hm-reg-row">
            <div class="hm-reg-meta"><span>${esc(r.label || r.name || 'Unknown')}</span><strong>${cnt}</strong></div>
            <div class="hm-reg-track"><div class="hm-reg-fill" style="width:${w}%;"></div></div>
          </div>`;
      }).join('');
    }
  }

  renderHomeStageDetail(_hmActiveStage);
}

async function loadHome() {
  if (state.lastOverviewData) {
    renderHomeData(state.lastOverviewData, window._lastPublicStats || null);
  }
  try {
    const ov = await api('/api/dashboard/overview').catch(() => state.lastOverviewData);
    if (ov) {
      state.lastOverviewData = ov;
      writeCache('overview_default', ov);
    }
    let stats = window._lastPublicStats || null;
    if (!stats && typeof API_BASE === 'string' && API_BASE) {
      try {
        const r = await fetch(
          isAppsScriptMode() ? API_BASE : `${API_BASE}/api/public/stats`,
          isAppsScriptMode()
            ? { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify({ action: 'publicStats' }) }
            : { cache: 'no-store' }
        );
        if (r.ok) {
          stats = await r.json();
          window._lastPublicStats = stats;
        }
      } catch {}
    }
    renderHomeData(ov || state.lastOverviewData || {}, stats);
  } catch {}
}

// ----- Graphs & Statistics (Monthly / Yearly Target-Driven Module) -----
const TARGETS_STORAGE_KEY = 'oyu_targets_v1';
const AN_MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const AN_MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function defaultTargetConfig() {
  return {
    mode: 'monthly',
    monthly: { recce: 50, baseline: 50, rehab: 25 },
    yearly: { recce: 600, baseline: 600, rehab: 300 },
  };
}

function parseNonNegTarget(value, fallback) {
  if (value === undefined || value === null || String(value).trim() === '') return fallback;
  const n = Number(value);
  return Number.isFinite(n) ? Math.max(0, Math.round(n)) : fallback;
}

function loadTargetConfig() {
  const def = defaultTargetConfig();
  try {
    const raw = localStorage.getItem(TARGETS_STORAGE_KEY);
    if (!raw) return def;
    const parsed = JSON.parse(raw);
    return {
      mode: parsed.mode === 'yearly' ? 'yearly' : 'monthly',
      monthly: {
        recce: parseNonNegTarget(parsed.monthly?.recce, def.monthly.recce),
        baseline: parseNonNegTarget(parsed.monthly?.baseline, def.monthly.baseline),
        rehab: parseNonNegTarget(parsed.monthly?.rehab, def.monthly.rehab),
      },
      yearly: {
        recce: parseNonNegTarget(parsed.yearly?.recce, def.yearly.recce),
        baseline: parseNonNegTarget(parsed.yearly?.baseline, def.yearly.baseline),
        rehab: parseNonNegTarget(parsed.yearly?.rehab, def.yearly.rehab),
      },
    };
  } catch {
    return def;
  }
}

function saveTargetConfig(cfg) {
  try { localStorage.setItem(TARGETS_STORAGE_KEY, JSON.stringify(cfg)); } catch {}
}

let _anState = {
  surveys: [],
  bound: false,
  year: new Date().getFullYear(),
  month: new Date().getMonth(),
};

function initAnalyticsControls() {
  const cfg = loadTargetConfig();
  const monthSel = document.getElementById('an-month');
  const yearSel = document.getElementById('an-year');
  const nowYear = new Date().getFullYear();

  if (monthSel && !monthSel.options.length) {
    monthSel.innerHTML = AN_MONTH_NAMES.map((m, i) => `<option value="${i}" ${i === _anState.month ? 'selected' : ''}>${m}</option>`).join('');
  }
  if (yearSel && !yearSel.options.length) {
    const years = [nowYear - 2, nowYear - 1, nowYear, nowYear + 1];
    yearSel.innerHTML = years.map((y) => `<option value="${y}" ${y === _anState.year ? 'selected' : ''}>${y}</option>`).join('');
  }

  const syncFormInputs = () => {
    const cur = loadTargetConfig();
    const m = cur.mode === 'yearly' ? 'yearly' : 'monthly';
    const tgt = m === 'yearly' ? cur.yearly : cur.monthly;
    document.querySelectorAll('#an-mode-toggle .chip').forEach((b) => {
      b.classList.toggle('active', b.dataset.anMode === m);
    });
    const mWrap = document.getElementById('an-month-wrap');
    if (mWrap) mWrap.classList.toggle('hidden', m === 'yearly');
    const titleEl = document.getElementById('an-targets-title');
    if (titleEl) titleEl.textContent = m === 'yearly' ? 'Configure Yearly Targets' : 'Configure Monthly Targets';
    const rIn = document.getElementById('an-tgt-recce');
    const bIn = document.getElementById('an-tgt-baseline');
    const hIn = document.getElementById('an-tgt-rehab');
    if (rIn) rIn.value = tgt.recce;
    if (bIn) bIn.value = tgt.baseline;
    if (hIn) hIn.value = tgt.rehab;
  };
  syncFormInputs();

  if (_anState.bound) return;
  _anState.bound = true;

  document.querySelectorAll('#an-mode-toggle .chip').forEach((btn) => {
    btn.addEventListener('click', () => {
      const cur = loadTargetConfig();
      cur.mode = btn.dataset.anMode === 'yearly' ? 'yearly' : 'monthly';
      saveTargetConfig(cur);
      syncFormInputs();
      renderAnalytics();
    });
  });

  monthSel?.addEventListener('change', () => {
    _anState.month = Number(monthSel.value);
    renderAnalytics();
  });

  yearSel?.addEventListener('change', () => {
    _anState.year = Number(yearSel.value);
    renderAnalytics();
  });

  document.getElementById('an-targets-form')?.addEventListener('submit', (ev) => {
    ev.preventDefault();
    const cur = loadTargetConfig();
    const nextRecce = parseNonNegTarget(document.getElementById('an-tgt-recce')?.value, 0);
    const nextBase = parseNonNegTarget(document.getElementById('an-tgt-baseline')?.value, 0);
    const nextRehab = parseNonNegTarget(document.getElementById('an-tgt-rehab')?.value, 0);
    if (cur.mode === 'yearly') {
      cur.yearly = { recce: nextRecce, baseline: nextBase, rehab: nextRehab };
    } else {
      cur.monthly = { recce: nextRecce, baseline: nextBase, rehab: nextRehab };
    }
    saveTargetConfig(cur);
    const ind = document.getElementById('an-saved-indicator');
    if (ind) ind.textContent = `Saved · ${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
    renderAnalytics();
    if (state.lastOverviewData) renderHomeData(state.lastOverviewData, window._lastPublicStats || null);
    toast(`${cur.mode === 'yearly' ? 'Yearly' : 'Monthly'} targets saved & applied to graphs!`);
  });
}

function renderAnalyticsRings(actual, targets, modeLabel) {
  const host = document.getElementById('an-rings-grid');
  if (!host) return;
  const r = 38;
  const circ = 2 * Math.PI * r;
  const items = [
    { key: 'recce', label: 'Borehole Recce', tone: 'teal', color: '#0f766e', act: actual.recce, tgt: targets.recce },
    { key: 'baseline', label: 'Baseline Survey', tone: 'blue', color: '#2563eb', act: actual.baseline, tgt: targets.baseline },
    { key: 'rehab', label: 'Borehole Rehab', tone: 'purple', color: '#7c3aed', act: actual.rehab, tgt: targets.rehab },
  ];
  host.innerHTML = items.map((it) => {
    const hasTarget = it.tgt > 0;
    const pctRaw = hasTarget ? Math.round((it.act / it.tgt) * 100) : 0;
    const pctRing = hasTarget ? Math.min(100, pctRaw) : 0;
    const offset = circ - (pctRing / 100) * circ;
    const rem = Math.max(0, it.tgt - it.act);
    const badge = !hasTarget
      ? { cls: 'none', txt: 'No Target' }
      : pctRaw >= 100
        ? { cls: 'met', txt: 'Target Met' }
        : pctRaw >= 60
          ? { cls: 'track', txt: 'On Track' }
          : pctRaw >= 25
            ? { cls: 'progress', txt: 'In Progress' }
            : { cls: 'low', txt: 'Needs Push' };
    const subText = !hasTarget
      ? `No target set (${modeLabel})`
      : rem > 0
        ? `${rem.toLocaleString()} remaining (${modeLabel})`
        : it.act === it.tgt
          ? `Target reached (${modeLabel})`
          : `Exceeded by ${(it.act - it.tgt).toLocaleString()}`;
    return `
      <div class="an-ring-card tone-${it.tone}">
        <div class="an-ring-wrap">
          <svg class="an-ring-svg" viewBox="0 0 96 96">
            <circle class="an-ring-bg" cx="48" cy="48" r="${r}" />
            <circle class="an-ring-fg" cx="48" cy="48" r="${r}" stroke="${it.color}"
              stroke-dasharray="${circ.toFixed(2)}" stroke-dashoffset="${offset.toFixed(2)}" />
          </svg>
          <div class="an-ring-center">${hasTarget ? `${pctRaw}%` : '—'}</div>
        </div>
        <div class="an-ring-meta">
          <div class="an-ring-title">${esc(it.label)}</div>
          <div class="an-ring-nums">${it.act.toLocaleString()} <span>/ ${it.tgt.toLocaleString()}</span></div>
          <div class="an-ring-sub">${subText}</div>
          <span class="an-status-badge ${badge.cls}">${badge.txt}</span>
        </div>
      </div>`;
  }).join('');
}

function renderAnalyticsVsChart(actual, targets) {
  const host = document.getElementById('an-chart-vs');
  if (!host) return;
  const groups = [
    { label: 'Recce', act: actual.recce, tgt: targets.recce, color: '#0f766e', soft: '#ccfbf1' },
    { label: 'Baseline', act: actual.baseline, tgt: targets.baseline, color: '#2563eb', soft: '#dbeafe' },
    { label: 'Rehab', act: actual.rehab, tgt: targets.rehab, color: '#7c3aed', soft: '#ede9fe' },
  ];
  const maxVal = Math.max(10, ...groups.flatMap((g) => [g.act, g.tgt]));
  const niceMax = Math.ceil(maxVal / 10) * 10;
  const W = 520;
  const H = 250;
  const pad = { top: 24, right: 20, bottom: 38, left: 44 };
  const plotW = W - pad.left - pad.right;
  const plotH = H - pad.top - pad.bottom;

  let grid = '';
  for (let i = 0; i <= 4; i++) {
    const val = Math.round((niceMax * i) / 4);
    const y = pad.top + plotH - (plotH * i) / 4;
    grid += `<line x1="${pad.left}" y1="${y}" x2="${W - pad.right}" y2="${y}" stroke="#e2e8f0" stroke-dasharray="${i === 0 ? '' : '3 3'}" />`;
    grid += `<text x="${pad.left - 8}" y="${y + 4}" text-anchor="end" font-size="11" fill="#64748b">${val}</text>`;
  }

  const slotW = plotW / groups.length;
  let bars = '';
  groups.forEach((g, idx) => {
    const cx = pad.left + slotW * idx + slotW / 2;
    const bw = 36;
    const gap = 8;
    const tH = g.tgt > 0 ? Math.max(2, (g.tgt / niceMax) * plotH) : 0;
    const aH = g.act > 0 ? Math.max(3, (g.act / niceMax) * plotH) : 0;
    const tY = pad.top + plotH - tH;
    const aY = pad.top + plotH - aH;
    if (tH > 0) {
      bars += `<rect x="${cx - bw - gap / 2}" y="${tY}" width="${bw}" height="${tH}" rx="6" fill="${g.soft}" stroke="${g.color}" stroke-dasharray="4 2" stroke-opacity="0.6" />`;
    }
    bars += `<text x="${cx - bw / 2 - gap / 2}" y="${tY - 6}" text-anchor="middle" font-size="11" font-weight="600" fill="#475569">${g.tgt}</text>`;
    if (aH > 0) {
      bars += `<rect x="${cx + gap / 2}" y="${aY}" width="${bw}" height="${aH}" rx="6" fill="${g.color}" />`;
    }
    bars += `<text x="${cx + bw / 2 + gap / 2}" y="${aY - 6}" text-anchor="middle" font-size="11.5" font-weight="800" fill="${g.color}">${g.act}</text>`;
    bars += `<text x="${cx}" y="${H - 14}" text-anchor="middle" font-size="12" font-weight="700" fill="#0f172a">${g.label}</text>`;
  });

  host.innerHTML = `
    <svg class="an-svg-chart" viewBox="0 0 ${W} ${H}">${grid}${bars}</svg>
    <div class="an-legend">
      <span class="an-legend-item"><span class="an-legend-swatch" style="background:#f0fdfa;border:1px dashed #0f766e;"></span>Target</span>
      <span class="an-legend-item"><span class="an-legend-swatch" style="background:#0f766e;"></span>Recce Actual</span>
      <span class="an-legend-item"><span class="an-legend-swatch" style="background:#2563eb;"></span>Baseline Actual</span>
      <span class="an-legend-item"><span class="an-legend-swatch" style="background:#7c3aed;"></span>Rehab Actual</span>
    </div>`;
}

function renderAnalyticsTrendChart(buckets, combinedTarget) {
  const host = document.getElementById('an-chart-trend');
  if (!host) return;
  const maxStack = Math.max(4, ...buckets.map((b) => b.recce + b.baseline + b.rehab));
  const niceMax = Math.ceil(maxStack * 1.25);
  const W = 520;
  const H = 250;
  const pad = { top: 24, right: 20, bottom: 38, left: 40 };
  const plotW = W - pad.left - pad.right;
  const plotH = H - pad.top - pad.bottom;

  let grid = '';
  for (let i = 0; i <= 4; i++) {
    const val = Math.round((niceMax * i) / 4);
    const y = pad.top + plotH - (plotH * i) / 4;
    grid += `<line x1="${pad.left}" y1="${y}" x2="${W - pad.right}" y2="${y}" stroke="#e2e8f0" stroke-dasharray="${i === 0 ? '' : '3 3'}" />`;
    grid += `<text x="${pad.left - 8}" y="${y + 4}" text-anchor="end" font-size="11" fill="#64748b">${val}</text>`;
  }

  const slotW = plotW / Math.max(1, buckets.length);
  const bw = Math.min(34, slotW * 0.56);
  let bars = '';
  buckets.forEach((b, idx) => {
    const cx = pad.left + slotW * idx + slotW / 2;
    let curY = pad.top + plotH;
    const drawSeg = (v, color) => {
      if (v <= 0) return;
      const h = (v / niceMax) * plotH;
      curY -= h;
      bars += `<rect x="${cx - bw / 2}" y="${curY}" width="${bw}" height="${h}" rx="3" fill="${color}"><title>${esc(b.label)}: Recce ${b.recce}, Baseline ${b.baseline}, Rehab ${b.rehab}</title></rect>`;
    };
    drawSeg(b.rehab, '#7c3aed');
    drawSeg(b.baseline, '#2563eb');
    drawSeg(b.recce, '#0f766e');
    const tot = b.recce + b.baseline + b.rehab;
    if (tot > 0) {
      bars += `<text x="${cx}" y="${curY - 5}" text-anchor="middle" font-size="10.5" font-weight="700" fill="#0f172a">${tot}</text>`;
    }
    bars += `<text x="${cx}" y="${H - 14}" text-anchor="middle" font-size="10.5" font-weight="600" fill="#64748b">${esc(b.label)}</text>`;
  });

  const perBucketTarget = combinedTarget / Math.max(1, buckets.length);
  let paceLine = '';
  if (perBucketTarget > 0 && perBucketTarget <= niceMax) {
    const py = pad.top + plotH - (perBucketTarget / niceMax) * plotH;
    paceLine = `<line x1="${pad.left}" y1="${py}" x2="${W - pad.right}" y2="${py}" stroke="#d97706" stroke-width="1.8" stroke-dasharray="5 4" />` +
      `<text x="${W - pad.right}" y="${py - 5}" text-anchor="end" font-size="10" font-weight="700" fill="#b45309">Pace ~${Math.round(perBucketTarget)}/${buckets.length === 12 ? 'mo' : 'wk'}</text>`;
  }

  host.innerHTML = `
    <svg class="an-svg-chart" viewBox="0 0 ${W} ${H}">${grid}${bars}${paceLine}</svg>
    <div class="an-legend">
      <span class="an-legend-item"><span class="an-legend-swatch" style="background:#0f766e;"></span>Recce</span>
      <span class="an-legend-item"><span class="an-legend-swatch" style="background:#2563eb;"></span>Baseline</span>
      <span class="an-legend-item"><span class="an-legend-swatch" style="background:#7c3aed;"></span>Rehab</span>
      <span class="an-legend-item"><span class="an-legend-swatch" style="background:#d97706;"></span>Target Pace</span>
    </div>`;
}

function renderAnalytics() {
  const cfg = loadTargetConfig();
  const isYearly = cfg.mode === 'yearly';
  const targets = isYearly ? cfg.yearly : cfg.monthly;
  const periodLabel = isYearly ? `${_anState.year} (Yearly)` : `${AN_MONTH_NAMES[_anState.month]} ${_anState.year}`;

  const badge = document.getElementById('an-period-badge');
  if (badge) badge.textContent = periodLabel;
  const vsSub = document.getElementById('an-vs-sub');
  if (vsSub) vsSub.textContent = `Actual vs ${isYearly ? 'yearly' : 'monthly'} target for ${periodLabel}`;
  const trTitle = document.getElementById('an-trend-title');
  if (trTitle) trTitle.textContent = isYearly ? `Monthly Trend (${_anState.year})` : `Weekly Trend (${AN_MONTH_NAMES[_anState.month]} ${_anState.year})`;
  const trSub = document.getElementById('an-trend-sub');
  if (trSub) trSub.textContent = isYearly ? '12-month stacked submissions vs monthly target pace' : 'Week-by-week submissions vs weekly target pace';
  const rgSub = document.getElementById('an-region-sub');
  if (rgSub) rgSub.textContent = `Submissions by region during ${periodLabel}`;

  const filtered = (_anState.surveys || []).filter((s) => {
    const d = new Date(s.submittedAt || '');
    if (Number.isNaN(d.getTime())) return false;
    if (d.getFullYear() !== _anState.year) return false;
    if (!isYearly && d.getMonth() !== _anState.month) return false;
    return true;
  });

  const actual = { recce: 0, baseline: 0, rehab: 0 };
  const byRegion = new Map();
  const buckets = isYearly
    ? AN_MONTH_SHORT.map((label) => ({ label, recce: 0, baseline: 0, rehab: 0 }))
    : ['W1', 'W2', 'W3', 'W4', 'W5'].map((label) => ({ label, recce: 0, baseline: 0, rehab: 0 }));

  for (const s of filtered) {
    const t = String(s.surveyType || 'RECCE').toUpperCase();
    const key = t === 'BASELINE' ? 'baseline' : t === 'REHAB' ? 'rehab' : 'recce';
    actual[key]++;

    const d = new Date(s.submittedAt);
    const bIdx = isYearly ? d.getMonth() : Math.min(4, Math.floor((d.getDate() - 1) / 7));
    buckets[bIdx][key]++;

    const reg = String(s.province || 'Unspecified').trim() || 'Unspecified';
    if (!byRegion.has(reg)) byRegion.set(reg, { name: reg, recce: 0, baseline: 0, rehab: 0, total: 0 });
    const entry = byRegion.get(reg);
    entry[key]++;
    entry.total++;
  }

  renderAnalyticsRings(actual, targets, isYearly ? 'Yearly' : 'Monthly');
  renderAnalyticsVsChart(actual, targets);
  renderAnalyticsTrendChart(buckets, targets.recce + targets.baseline + targets.rehab);

  const regHost = document.getElementById('an-regions-list');
  if (regHost) {
    const sorted = Array.from(byRegion.values()).sort((a, b) => b.total - a.total).slice(0, 8);
    if (!sorted.length) {
      regHost.innerHTML = `<div class="muted small" style="padding:12px 0;">No surveys recorded in ${esc(periodLabel)}. Try switching Month/Year or target mode.</div>`;
    } else {
      const maxTot = Math.max(1, sorted[0].total);
      regHost.innerHTML = sorted.map((r) => {
        const wRec = (r.recce / maxTot) * 100;
        const wBase = (r.baseline / maxTot) * 100;
        const wReh = (r.rehab / maxTot) * 100;
        return `
          <div class="an-reg-row">
            <div class="an-reg-top">
              <span class="an-reg-name">${esc(r.name)}</span>
              <span class="an-reg-counts">Recce ${r.recce} · Baseline ${r.baseline} · Rehab ${r.rehab} · <strong>${r.total} total</strong></span>
            </div>
            <div class="an-reg-track">
              <div class="an-reg-seg recce" style="width:${wRec}%;"></div>
              <div class="an-reg-seg baseline" style="width:${wBase}%;"></div>
              <div class="an-reg-seg rehab" style="width:${wReh}%;"></div>
            </div>
          </div>`;
      }).join('');
    }
  }
}

async function loadAnalytics() {
  initAnalyticsControls();
  try {
    const res = await api('/api/surveys');
    _anState.surveys = Array.isArray(res?.surveys) ? res.surveys : [];
  } catch {
    _anState.surveys = state.overviewSurveys || state.surveys || [];
  }
  renderAnalytics();
}

// ----- Overview -----
function renderOverviewActivityBlock(data) {
  const daily = data.dailyActivity || [];
  const total = data.summary.totalSurveys || 0;
  const recce = data.summary.totalRecce || 0;
  const base = data.summary.totalBaseline || 0;
  const rehab = data.summary.totalRehab || 0;
  const days = Math.max(1, daily.length);
  const dailyAvg = (total / days).toFixed(1);
  const peakDay = daily.reduce((best, cur) => (cur.total > (best?.total || 0) ? cur : best), null);
  const peakLabel = peakDay && peakDay.total > 0 ? `${peakDay.total} (${window.Charts._fmtShortMonthDay(peakDay.date)})` : '0';

  const stripEl = document.getElementById('ov-activity-stats');
  if (stripEl) {
    stripEl.innerHTML = `
      <div class="ov-stat-item"><span>Period Total</span><strong>${total}</strong></div>
      <div class="ov-stat-item"><span class="dot-recce">Recce</span><strong>${recce}</strong></div>
      <div class="ov-stat-item"><span class="dot-base">Baseline</span><strong>${base}</strong></div>
      <div class="ov-stat-item"><span class="dot-rehab">Rehab</span><strong>${rehab}</strong></div>
      <div class="ov-stat-item"><span>Daily Avg</span><strong>${dailyAvg}</strong></div>
      <div class="ov-stat-item"><span>Peak Day</span><strong>${esc(peakLabel)}</strong></div>`;
  }

  window.Charts.renderActivityChart(
    document.getElementById('chart-daily-activity'),
    daily,
    data.cumulativeActivity || [],
    state.activityMode || 'daily'
  );
}

function renderOverviewRecentTable(recent) {
  const tbody = document.querySelector('#ov-recent-table tbody');
  if (!tbody) return;
  if (!recent || !recent.length) {
    tbody.innerHTML = '<tr><td colspan="6" class="muted" style="text-align:center;padding:34px 16px;">No field submissions yet. Entries from the mobile app will appear here live.</td></tr>';
    return;
  }

  tbody.innerHTML = recent.map((r) => `
    <tr class="ov-feed-row" data-ov-survey-id="${esc(r.surveyId)}" title="Click to inspect submission">
      <td>
        <div class="srv-bh-id">${esc(r.boreholeId)}</div>
      </td>
      <td>${surveyTypePill(r.surveyType)}</td>
      <td class="small">${esc(r.district || r.province || '—')}</td>
      <td class="small">${esc(r.surveyorName || '—')}</td>
      <td class="small tabular">±${Number(r.gpsAccuracy || 0).toFixed(1)}m · ${Number(r.distanceMeters || 0).toFixed(1)}m</td>
      <td>${approvalStatusPill(r.approvalStatus)}</td>
    </tr>`).join('');

  tbody.querySelectorAll('[data-ov-survey-id]').forEach((row) => {
    row.addEventListener('click', () => {
      const id = row.dataset.ovSurveyId;
      const full = state.overviewSurveys.find((x) => x.surveyId === id);
      if (full) openSurveyDetail(full);
    });
  });
}

async function loadOverview() {
  const qs = new URLSearchParams();
  if (state.overviewFrom) qs.set('from', state.overviewFrom);
  if (state.overviewTo) qs.set('to', state.overviewTo);

  const [data, allSurveysRes] = await Promise.all([
    api(`/api/dashboard/overview?${qs.toString()}`),
    api('/api/surveys'),
  ]);

  state.lastOverviewData = data;
  state.overviewSurveys = allSurveysRes.surveys || [];
  writeCache('overview', { data, surveys: state.overviewSurveys });
  renderOverviewData(data);
}

function renderOverviewData(data) {
  const allSurveys = Array.isArray(state.overviewSurveys) ? state.overviewSurveys : [];
  const localDayKey = (raw) => {
    if (!raw) return '';
    const d = new Date(raw);
    if (Number.isNaN(d.getTime())) {
      const m = String(raw).match(/^(\d{4}-\d{2}-\d{2})/);
      return m ? m[1] : '';
    }
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  };
  const todayKey = localDayKey(Date.now());

  // Compute live today counts, 14-day dailyActivity, and active team from real surveys
  let liveTodayRecce = 0;
  let liveTodayBase = 0;
  let liveTodayRehab = 0;
  const dayBuckets = new Map();
  for (let i = 13; i >= 0; i--) {
    const dt = new Date();
    dt.setDate(dt.getDate() - i);
    const k = localDayKey(dt);
    dayBuckets.set(k, { date: k, recce: 0, baseline: 0, rehab: 0, total: 0 });
  }
  const activeSurveyorNames = new Set();
  allSurveys.forEach((sv) => {
    const t = String(sv.surveyType || 'RECCE').toUpperCase();
    const k = localDayKey(sv.submittedAt || sv.createdAt || '');
    if (sv.surveyorName) activeSurveyorNames.add(String(sv.surveyorName).trim().toLowerCase());
    if (k === todayKey) {
      if (t === 'BASELINE') liveTodayBase++;
      else if (t === 'REHAB') liveTodayRehab++;
      else liveTodayRecce++;
    }
    if (k && dayBuckets.has(k)) {
      const b = dayBuckets.get(k);
      if (t === 'BASELINE') b.baseline++;
      else if (t === 'REHAB') b.rehab++;
      else b.recce++;
      b.total++;
    }
  });
  const liveActiveTeam = (state.users || []).filter((u) => String(u.role || '').toLowerCase() !== 'admin' && u.active !== false).length || activeSurveyorNames.size;

  const s = {
    totalSurveys: 0,
    totalRecce: 0,
    totalBaseline: 0,
    totalRehab: 0,
    todayRecce: 0,
    todayBaseline: 0,
    todayRehab: 0,
    activeSurveyors: 0,
    pendingSync: 0,
    failedSync: 0,
    openConflicts: 0,
    ...(data.summary || {}),
  };
  if (allSurveys.length) {
    s.todayRecce = liveTodayRecce;
    s.todayBaseline = liveTodayBase;
    s.todayRehab = liveTodayRehab;
    if (!s.activeSurveyors) s.activeSurveyors = liveActiveTeam;
  }

  const bh = data.boreholeHealth || { total: state.boreholes.length, active: 0, needsRepair: 0, inactive: 0 };
  const syncH = data.syncHealth || {
    synced: s.syncedCount ?? s.totalSurveys,
    pending: s.pendingSync ?? s.pendingCount ?? 0,
    failed: s.failedSync ?? s.failedCount ?? 0,
    openConflicts: s.openConflicts ?? 0,
    successRate: 100,
  };

  const updatedEl = document.getElementById('ov-last-updated');
  if (updatedEl) {
    const t = new Date(data.generatedAt || Date.now());
    const hh = String(t.getHours()).padStart(2, '0');
    const mm = String(t.getMinutes()).padStart(2, '0');
    updatedEl.innerHTML = `<span class="ov-live-dot"></span>Live · ${hh}:${mm}`;
  }

  const daily = (Array.isArray(data.dailyActivity) && data.dailyActivity.length)
    ? data.dailyActivity
    : Array.from(dayBuckets.values());
  const totalSeries = daily.map((d) => d.total);
  const recceSeries = daily.map((d) => d.recce || 0);
  const baseSeries = daily.map((d) => d.baseline || 0);
  const rehabSeries = daily.map((d) => d.rehab || 0);
  const todayTotal = (s.todayRecce || 0) + (s.todayBaseline || 0) + (s.todayRehab || 0);
  const recceShare = s.totalSurveys ? ((s.totalRecce / s.totalSurveys) * 100).toFixed(0) : '0';
  const baseShare = s.totalSurveys ? ((s.totalBaseline / s.totalSurveys) * 100).toFixed(0) : '0';
  const rehabShare = s.totalSurveys ? (((s.totalRehab || 0) / s.totalSurveys) * 100).toFixed(0) : '0';

  const cards = [
    {
      label: 'Recce Surveys',
      val: s.totalRecce,
      tone: 'recce',
      sub: `${recceShare}% share · ${s.todayRecce} today`,
      spark: window.Charts.sparklineSvg(recceSeries, '#0f766e', 'rec'),
      icon: '<circle cx="12" cy="12" r="9"/><path d="M12 8v4l2.5 2.5"/>',
    },
    {
      label: 'Baseline Surveys',
      val: s.totalBaseline,
      tone: 'baseline',
      sub: `${baseShare}% share · ${s.todayBaseline} today`,
      spark: window.Charts.sparklineSvg(baseSeries, '#2563eb', 'bas'),
      icon: '<path d="M3 3v18h18"/><path d="m7 14 4-4 4 4 5-6"/>',
    },
    {
      label: 'Rehab Surveys',
      val: s.totalRehab || 0,
      tone: 'rehab',
      sub: `${rehabShare}% share · ${s.todayRehab || 0} today`,
      spark: window.Charts.sparklineSvg(rehabSeries, '#7c3aed', 'reh'),
      icon: '<path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z"/>',
    },
    {
      label: 'Registered Boreholes',
      val: bh.total,
      tone: 'teal',
      sub: bh.total ? `${bh.active} active · ${bh.needsRepair} repair` : 'Ready for registration',
      spark: '',
      icon: '<path d="M12 2.69l5.66 5.66a8 8 0 1 1-11.31 0z"/>',
    },
    {
      label: 'Active Team',
      val: s.activeSurveyors,
      tone: 'slate',
      sub: s.openConflicts ? `${s.openConflicts} open conflict(s)` : 'Zero open conflicts',
      subCls: s.openConflicts ? 'warn' : 'ok',
      spark: '',
      icon: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/>',
    },
    {
      label: 'Sync Health',
      val: `${Math.round(syncH.successRate)}%`,
      tone: s.failedSync > 0 ? 'danger' : s.pendingSync > 0 ? 'warn' : 'success',
      sub: `${s.pendingSync} pending · ${s.failedSync} failed`,
      subCls: s.failedSync > 0 ? 'danger' : s.pendingSync > 0 ? 'warn' : '',
      spark: '',
      icon: '<path d="M21 12a9 9 0 0 0-9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/><path d="M3 12a9 9 0 0 0 9 9 9.75 9.75 0 0 0 6.74-2.74L21 16"/><path d="M16 16h5v5"/>',
    },
  ];

  document.getElementById('kpi-grid').innerHTML = cards
    .map(
      (c) => `<div class="kpi-card kpi-card-pro">
        <div class="kpi-pro-head">
          <span class="kpi-icon-badge tone-${c.tone}">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">${c.icon}</svg>
          </span>
          <span class="kpi-label">${esc(c.label)}</span>
        </div>
        <div class="kpi-pro-mid">
          <div class="kpi-value">${c.val}</div>
          ${c.spark || ''}
        </div>
        <div class="kpi-sub ${c.subCls || ''}">${esc(c.sub)}</div>
      </div>`
    )
    .join('');

  const computedDist = buildDistributionFromSurveys(state.overviewSurveys || state.surveys || []);
  const apiDist = data.distribution || {};
  const pickList = (a, b, fallback) => (Array.isArray(a) && a.length ? a : (Array.isArray(b) && b.length ? b : fallback));
  const dist = {
    byProvince: pickList(apiDist.byProvince, data.byProvince, computedDist.byProvince),
    byDistrict: pickList(apiDist.byDistrict, data.byDistrict, computedDist.byDistrict),
    bySurveyor: pickList(apiDist.bySurveyor, data.bySurveyor, computedDist.bySurveyor),
  };
  const recentList = Array.isArray(data.recentSurveys)
    ? data.recentSurveys
    : state.overviewSurveys.slice(0, 10);

  renderOverviewActivityBlock(data);
  window.Charts.renderDonutAndCoverage(
    document.getElementById('chart-donut'),
    s.totalRecce,
    s.totalBaseline,
    data.completion,
    s.totalRehab || 0
  );
  window.Charts.renderHorizontalBars(document.getElementById('chart-by-province'), dist.byProvince || [], 'baseline');
  window.Charts.renderHorizontalBars(document.getElementById('chart-by-district'), dist.byDistrict || []);
  window.Charts.renderSurveyorBars(document.getElementById('chart-by-surveyor'), dist.bySurveyor || []);
  renderOverviewRecentTable(recentList);

  // Overview GIS Map
  const toggleBtn = document.getElementById('ov-toggle-surveys');
  if (toggleBtn) toggleBtn.classList.toggle('btn-primary', state.overviewShowSurveys);
  if (toggleBtn) toggleBtn.classList.toggle('btn-outline', !state.overviewShowSurveys);

  const { photosByBh } = collectBoreholeMedia();
  window.GisMap.renderBoreholes('overview-map', state.boreholes, {
    basemap: getActiveBasemap('overview-map'),
    photosByBorehole: photosByBh,
    fit: true,
    onSelect: (b) => {
      state.bhSelectedId = b.boreholeId;
    },
  });
  window.GisMap.renderSurveyPoints('overview-map', state.overviewSurveys, {
    visible: state.overviewShowSurveys,
  });
  window.GisMap.invalidate('overview-map');
}

function getActiveBasemap(mapId) {
  const active = document.querySelector(`[data-basemap-group="${mapId}"] .chip.active`);
  return active?.dataset?.basemap || 'street';
}

// ----- Survey Management Table (Clean Enterprise Layout) -----
function parseSurveyTimestamp(raw) {
  if (!raw) return 0;
  if (raw instanceof Date) return Number.isNaN(raw.getTime()) ? 0 : raw.getTime();
  const s = String(raw).trim();
  if (!s) return 0;
  const ms = Date.parse(s);
  return Number.isNaN(ms) ? 0 : ms;
}

function toIsoDateKey(raw) {
  if (!raw) return '';
  const s = String(raw).trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  const ms = parseSurveyTimestamp(s);
  if (!ms) return '';
  const dt = new Date(ms);
  const y = dt.getFullYear();
  const m = String(dt.getMonth() + 1).padStart(2, '0');
  const d = String(dt.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function fmtShortDate(iso) {
  if (!iso) return '—';
  const d = toIsoDateKey(iso);
  if (!d) return String(iso).slice(0, 10);
  const [y, m, day] = d.split('-');
  return `${m}/${day}/${y}`;
}

function fmtDate(iso) {
  if (!iso) return '—';
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return fmtShortDate(iso);
  return parsed.toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function findAssigneeForSurvey(s) {
  const match = (state.assignments || []).find((a) => {
    if (a.boreholeId && a.boreholeId.toLowerCase() === (s.boreholeId || '').toLowerCase()) return true;
    if (a.region.toLowerCase() !== (s.province || '').toLowerCase()) return false;
    if (a.district && a.district.toLowerCase() !== (s.district || '').toLowerCase()) return false;
    if (a.localCouncil && a.localCouncil.toLowerCase() !== (s.municipality || '').toLowerCase()) return false;
    return true;
  });
  return match?.surveyorName || '';
}

function surveyStatusPill(status) {
  if (status === 'synced') return '<span class="pill pill-status-completed">Synced</span>';
  if (status === 'syncing') return '<span class="pill pill-status-submitted">Syncing</span>';
  if (status === 'failed') return '<span class="pill pill-status-failed">Flagged</span>';
  return '<span class="pill pill-status-pending">Pending</span>';
}

function approvalStatusPill(status) {
  const s = String(status || 'pending').toLowerCase();
  if (s === 'approved') return '<span class="pill pill-approval-approved">Approved</span>';
  if (s === 'rejected') return '<span class="pill pill-approval-rejected">Rejected</span>';
  return '<span class="pill pill-approval-pending">Pending Review</span>';
}

function surveyTypePill(type) {
  if (type === 'BASELINE') return '<span class="pill pill-type-baseline">BASELINE</span>';
  if (type === 'REHAB') return '<span class="pill pill-type-rehab">REHAB</span>';
  return '<span class="pill pill-type-recce">RECCE</span>';
}

function buildSurveyQuery() {
  const qs = new URLSearchParams();
  const typeEl = document.getElementById('srv-type');
  const typeVal = typeEl ? typeEl.value : '';
  if (typeVal) qs.set('type', typeVal);

  const search = document.getElementById('srv-search').value.trim();
  if (search) qs.set('search', search);
  const pairs = [
    ['approvalStatus', 'srv-status'],
    ['province', 'srv-province'],
    ['district', 'srv-district'],
    ['municipality', 'srv-council'],
    ['surveyorId', 'srv-surveyor'],
    ['from', 'srv-from'],
    ['to', 'srv-to'],
  ];
  for (const [k, id] of pairs) {
    const el = document.getElementById(id);
    if (el && !el.disabled && el.value) qs.set(k, el.value);
  }
  return qs;
}

async function loadSurveys() {
  if (!state.assignments?.length) {
    try {
      const aRes = await api('/api/assignments');
      state.assignments = aRes.assignments || [];
    } catch {}
  }

  const qs = buildSurveyQuery();
  const data = await api(`/api/surveys?${qs.toString()}`);

  const typeFilter = (document.getElementById('srv-type')?.value || '').trim().toUpperCase();
  const approvalFilter = (document.getElementById('srv-approval')?.value || '').trim().toLowerCase();
  const statusFilter = (document.getElementById('srv-status')?.value || '').trim().toLowerCase();
  const regionFilter = (document.getElementById('srv-province')?.value || '').trim().toLowerCase();
  const districtFilter = (document.getElementById('srv-district')?.value || '').trim().toLowerCase();
  const councilFilter = (document.getElementById('srv-council')?.value || '').trim().toLowerCase();
  const surveyorIdFilter = (document.getElementById('srv-surveyor')?.value || '').trim();
  const surveyorUser = surveyorIdFilter ? state.users.find((u) => String(u.id) === surveyorIdFilter) : null;
  const surveyorNameFilter = (surveyorUser?.fullName || '').trim().toLowerCase();
  const fromFilter = (document.getElementById('srv-from')?.value || '').trim();
  const toFilter = (document.getElementById('srv-to')?.value || '').trim();
  const searchFilter = (document.getElementById('srv-search')?.value || '').trim().toLowerCase();
  const assigneeFilter = (document.getElementById('srv-assigned')?.value || '').trim().toLowerCase();

  let rows = (data.surveys || []).map((s) => ({ ...s, assignedTo: findAssigneeForSurvey(s) }));
  if (!state.tanzaniaCodes.length) {
    state.tanzaniaCodes = await fetchStaticTanzaniaCodes();
  }
  // Keep Region/District/Council options populated even on first load
  if (document.getElementById('srv-province')?.options.length <= 1) {
    populateFilterDropdowns();
  }

  rows = rows.filter((s) => {
    if (typeFilter && String(s.surveyType || '').toUpperCase() !== typeFilter) return false;
    if (approvalFilter && String(s.approvalStatus || 'pending').toLowerCase() !== approvalFilter) return false;
    if (statusFilter && String(s.approvalStatus || 'pending').toLowerCase() !== statusFilter) return false;
    if (assigneeFilter && String(s.assignedTo || '').trim().toLowerCase() !== assigneeFilter) return false;

    const sReg = String(s.province || s.answers?.province || '').trim().toLowerCase();
    const sDist = String(s.district || s.answers?.district || '').trim().toLowerCase();
    const sCouncil = String(s.municipality || s.answers?.local_municipality || '').trim().toLowerCase();
    if (regionFilter && sReg !== regionFilter) return false;
    if (districtFilter && sDist !== districtFilter) return false;
    if (councilFilter && sCouncil !== councilFilter) return false;

    if (surveyorNameFilter && String(s.surveyorName || '').trim().toLowerCase() !== surveyorNameFilter) return false;

    if (fromFilter || toFilter) {
      const rawDate = toIsoDateKey(s.submittedAt);
      if (fromFilter && (!rawDate || rawDate < fromFilter)) return false;
      if (toFilter && (!rawDate || rawDate > toFilter)) return false;
    }

    if (searchFilter) {
      const hay = [
        s.surveyId, s.boreholeId, s.boreholeName, s.surveyorName,
        s.province, s.district, s.municipality, s.assignedTo,
      ].filter(Boolean).join(' ').toLowerCase();
      if (!hay.includes(searchFilter)) return false;
    }
    return true;
  });

  // Sort chronologically (newest submitted/updated first) so Date strings like "Wed Dec 30" never sort above ISO timestamps
  rows.sort((a, b) => {
    const aMs = Math.max(parseSurveyTimestamp(a.submittedAt), parseSurveyTimestamp(a.updatedAt || a.syncedAt));
    const bMs = Math.max(parseSurveyTimestamp(b.submittedAt), parseSurveyTimestamp(b.updatedAt || b.syncedAt));
    if (bMs !== aMs) return bMs - aMs;
    return String(b.surveyId || '').localeCompare(String(a.surveyId || ''));
  });

  state.surveys = rows;
  const srvCountEl = document.getElementById('surveys-count');
  if (srvCountEl) srvCountEl.textContent = `${rows.length} survey${rows.length === 1 ? '' : 's'}`;

  const filterKey = `${qs.toString()}|${document.getElementById('srv-search')?.value || ''}`;
  if (state.srvFilterKey !== filterKey) {
    state.srvFilterKey = filterKey;
    state.srvPage = 1;
  }
  renderSurveysPage();
}

const SURVEYS_PAGE_SIZE = 20;

function bindSurveysPagination() {
  if (bindSurveysPagination._bound) return;
  bindSurveysPagination._bound = true;
  document.getElementById('srv-prev-btn')?.addEventListener('click', () => {
    if ((state.srvPage || 1) <= 1) return;
    state.srvPage = (state.srvPage || 1) - 1;
    renderSurveysPage();
    document.getElementById('surveys-table')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  });
  document.getElementById('srv-next-btn')?.addEventListener('click', () => {
    const totalPages = Math.max(1, Math.ceil((state.surveys || []).length / SURVEYS_PAGE_SIZE));
    if ((state.srvPage || 1) >= totalPages) return;
    state.srvPage = (state.srvPage || 1) + 1;
    renderSurveysPage();
    document.getElementById('surveys-table')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  });
}

function renderSurveysPage() {
  bindSurveysPagination();
  const rows = state.surveys || [];
  const tbody = document.querySelector('#surveys-table tbody');
  const pagBar = document.getElementById('surveys-pagination');
  const prevBtn = document.getElementById('srv-prev-btn');
  const nextBtn = document.getElementById('srv-next-btn');
  const countEl = document.getElementById('srv-page-count');
  if (!tbody) return;

  if (!rows.length) {
    tbody.innerHTML = '<tr><td colspan="8" class="muted" style="text-align:center;padding:36px;">No surveys match the current filters.</td></tr>';
    pagBar?.classList.add('hidden');
    return;
  }

  const totalPages = Math.max(1, Math.ceil(rows.length / SURVEYS_PAGE_SIZE));
  state.srvPage = Math.min(Math.max(1, state.srvPage || 1), totalPages);
  const startIdx = (state.srvPage - 1) * SURVEYS_PAGE_SIZE;
  const pageRows = rows.slice(startIdx, startIdx + SURVEYS_PAGE_SIZE);
  const endIdx = startIdx + pageRows.length;

  pagBar?.classList.remove('hidden');
  if (prevBtn) prevBtn.disabled = state.srvPage <= 1;
  if (nextBtn) nextBtn.disabled = state.srvPage >= totalPages;
  if (countEl) {
    countEl.textContent = `${startIdx + 1}–${endIdx} of ${rows.length} survey${rows.length === 1 ? '' : 's'}`;
  }

  tbody.innerHTML = pageRows
    .map((s, localIdx) => {
      const i = startIdx + localIdx;
      const scoreVal = s.answers?.score ?? s.answers?.total_score ?? '';
      const apStatus = String(s.approvalStatus || 'pending').toLowerCase();
      const syncHint = s.syncStatus && s.syncStatus !== 'synced'
        ? `<div class="status-sub-hint">Sync: ${esc(s.syncStatus)}</div>`
        : '';
      return `<tr>
        <td>
          <div class="srv-bh-id">${esc(s.boreholeId)}</div>
        </td>
        <td>${surveyTypePill(s.surveyType)}</td>
        <td>${s.assignedTo ? esc(s.assignedTo) : '<span class="muted">—</span>'}</td>
        <td>${esc(s.surveyorName || '—')}</td>
        <td>
          <div class="date-stack">
            <div><span class="d-label">S - </span><span class="d-val">${fmtShortDate(s.submittedAt)}</span></div>
            <div class="d-lu">LU - ${fmtShortDate(s.updatedAt || s.syncedAt)}</div>
          </div>
        </td>
        <td style="text-align:center;font-weight:600;">${scoreVal !== '' ? esc(scoreVal) : '<span class="muted">—</span>'}</td>
        <td>${approvalStatusPill(apStatus)}${syncHint}</td>
        <td style="text-align:right;">
          <div class="action-icons">
            <button type="button" class="action-icon-btn" data-view-idx="${i}" title="View survey details">
              <svg class="icon icon-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round">
                <path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z" /><circle cx="12" cy="12" r="3" />
              </svg>
            </button>
            <button type="button" class="action-icon-btn is-edit" data-edit-idx="${i}" title="Edit submitted form">
              <svg class="icon icon-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round">
                <path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z" /><path d="m15 5 4 4" />
              </svg>
            </button>
            <button type="button" class="action-icon-btn is-approve" data-srv-approve="${esc(s.surveyId)}" title="Approve survey"${apStatus === 'approved' ? ' style="opacity:0.45;"' : ''}>
              <svg class="icon icon-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round">
                <circle cx="12" cy="12" r="10" /><path d="m9 12 2 2 4-4" />
              </svg>
            </button>
            <button type="button" class="action-icon-btn is-reject" data-reject-idx="${i}" title="Reject survey"${apStatus === 'rejected' ? ' style="opacity:0.45;"' : ''}>
              <svg class="icon icon-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round">
                <circle cx="12" cy="12" r="10" /><path d="m15 9-6 6M9 9l6 6" />
              </svg>
            </button>
            <button type="button" class="action-icon-btn is-delete" data-srv-del="${esc(s.surveyId)}" title="Delete survey">
              <svg class="icon icon-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round">
                <path d="M3 6h18" /><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6" /><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
              </svg>
            </button>
          </div>
        </td>
      </tr>`;
    })
    .join('');

  tbody.querySelectorAll('[data-view-idx]').forEach((btn) => {
    btn.addEventListener('click', () => openSurveyDetail(state.surveys[Number(btn.dataset.viewIdx)]));
  });

  tbody.querySelectorAll('[data-edit-idx]').forEach((btn) => {
    btn.addEventListener('click', () => openEditSurveyModal(state.surveys[Number(btn.dataset.editIdx)]));
  });

  tbody.querySelectorAll('[data-srv-approve]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.dataset.srvApprove;
      await updateSurveyApproval(id, 'approved', '');
    });
  });

  tbody.querySelectorAll('[data-reject-idx]').forEach((btn) => {
    btn.addEventListener('click', () => openRejectSurveyModal(state.surveys[Number(btn.dataset.rejectIdx)]));
  });

  tbody.querySelectorAll('[data-srv-del]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.dataset.srvDel;
      if (!confirm(`Delete survey ${id} permanently?`)) return;
      try {
        await api(`/api/surveys/${encodeURIComponent(id)}`, { method: 'DELETE' });
        toast(`Survey ${id} deleted.`);
        await loadSurveys();
      } catch (err) {
        toast(err.message, true);
      }
    });
  });
}

async function updateSurveyApproval(surveyId, approvalStatus, reviewNotes = '', reopenDetail = false, notesOnly = false) {
  try {
    const res = await api(`/api/surveys/${encodeURIComponent(surveyId)}/approval`, {
      method: 'PATCH',
      body: JSON.stringify({ approvalStatus, reviewNotes }),
    });
    if (notesOnly) {
      toast(`Remarks saved for ${surveyId}.`);
    } else {
      const label = approvalStatus === 'approved'
        ? 'Approved'
        : approvalStatus === 'rejected'
          ? 'Rejected'
          : 'reset to Pending Review';
      toast(`Survey ${surveyId} ${label}.`);
    }
    await refreshCurrentSurveyViews();
    if (reopenDetail && res.survey) {
      openSurveyDetail(res.survey, true);
    }
    return res.survey || null;
  } catch (err) {
    toast(err.message, true);
    return null;
  }
}

async function refreshCurrentSurveyViews() {
  const target = state.activeSurveyDetail ? state.detailReturnSection : state.section;
  if (target === 'surveys') {
    await loadSurveys();
  } else if (target === 'overview') {
    await loadOverview();
  }
}

const SECTION_DESCRIPTIONS = {
  sec_1: 'Identify, locate, and document the borehole before assessment.',
  sec_2: 'Assess current operational functionality and non-functional duration.',
  sec_2a: 'Physical inspection of handpump parts, flow rate, maintenance, and operation.',
  sec_2b: 'Condition assessment of open borehole opening, casing, and required safety work.',
  sec_3: 'Evaluate community water reliance, alternatives, quality, and hygiene practices.',
  sec_4: 'Record site access constraints, nearby boreholes, and rehabilitation recommendations.',
  bl_sec_1: 'Household respondent identity and family demographics.',
  bl_sec_2: 'Primary drinking water source and outage duration for the household.',
  bl_sec_3: 'Daily water fetching effort, distance, frequency, and household consumption.',
  bl_sec_4: 'Water boiling habits, stove type, fuel usage, and daily fuel expenditure.',
  bl_sec_5: 'Waterborne health impacts, attached photos, and beneficiary consent.',
  bl_sec_6: 'Community representative feedback, water committee, and project agreement.',
  rh_sec_1: 'Existing borehole identity, location, GPS, contractor, and technician details.',
  rh_sec_2: 'Operational status, faults, water quality, flow test, and photos before rehabilitation.',
  rh_sec_3: 'Parts repaired/replaced, civil works, duration, site safety, and during-work photos.',
  rh_sec_4: 'Post-rehab water quality, flow test, leakage check, functionality, and after photos.',
  rh_sec_5: 'Official community handover, representative, training, and water committee details.',
  rh_sec_6: 'OYU plate ID, demographics, compliance agreement, and verified signatures.',
};

function getSurveyFieldSchema(s) {
  if (Array.isArray(s.formSnapshot) && s.formSnapshot.length) return s.formSnapshot;
  return null;
}

async function loadFormSchemaForSurvey(s) {
  const snapshot = getSurveyFieldSchema(s);
  if (snapshot) return snapshot;
  const type = String(s.surveyType || 'RECCE').toUpperCase();
  if (state.cachedForms[type]?.length) return state.cachedForms[type];

  const staticPath = type === 'BASELINE'
    ? 'data/forms/baseline_v2.json?v=20261230v15'
    : type === 'REHAB'
      ? 'data/forms/rehab_v1.json?v=20261230v2'
      : 'data/forms/recce_v2.json?v=20261228v5';
  try {
    const r = await fetch(staticPath, { cache: 'no-store' });
    if (r.ok) {
      const fields = await r.json();
      if (Array.isArray(fields) && fields.length) {
        state.cachedForms[type] = fields;
        return fields;
      }
    }
  } catch {}

  try {
    const formRes = await api(`/api/forms?type=${encodeURIComponent(type)}`);
    const active = (formRes.forms || []).find((f) => f.isActive) || formRes.forms?.[0];
    if (active?.fields?.length) {
      state.cachedForms[type] = active.fields;
      return active.fields;
    }
  } catch {}
  return [];
}

function isFormFieldVisible(field, answers) {
  if (!field || !field.showIf) return true;
  const evalCond = (cond) => {
    if (!cond) return true;
    if (Array.isArray(cond.all)) return cond.all.every(evalCond);
    if (Array.isArray(cond.any)) return cond.any.some(evalCond);
    const actual = answers?.[cond.fieldId];
    const actualStr = Array.isArray(actual) ? actual.join(', ') : String(actual ?? '');
    const expected = String(cond.value ?? '');
    switch (cond.operator) {
      case 'eq': return actualStr === expected;
      case 'neq': return actualStr !== expected;
      case 'in': return Array.isArray(cond.values) && cond.values.map(String).includes(actualStr);
      case 'includes':
        if (Array.isArray(actual)) return actual.map(String).includes(expected);
        return actualStr.split(',').map((x) => x.trim()).includes(expected);
      default: return true;
    }
  };
  return evalCond(field.showIf);
}

function hasRecordedValue(val) {
  if (val === null || val === undefined) return false;
  if (Array.isArray(val)) return val.length > 0;
  return String(val).trim() !== '';
}

function computeSurveyScore(s, schema) {
  const explicit = s.answers?.score ?? s.answers?.total_score;
  if (explicit !== undefined && explicit !== null && String(explicit).trim() !== '') {
    return explicit;
  }
  if (!Array.isArray(schema) || !schema.length) return 0;
  const answers = s.answers || {};
  let total = 0;
  for (const f of schema) {
    if (!f || f.type === 'section') continue;
    if (!isFormFieldVisible(f, answers)) continue;
    const val = answers[f.id];
    if (!hasRecordedValue(val)) continue;
    if (f.scoreMap && typeof f.scoreMap === 'object') {
      const k = String(val);
      if (f.scoreMap[k] !== undefined) total += Number(f.scoreMap[k]) || 0;
    } else if (typeof f.score === 'number') {
      total += f.score;
    }
  }
  return total;
}

function cleanSectionTitle(label) {
  return String(label || 'Section').replace(/^\s*\d+[A-Z]?\.\s*/i, '').trim() || String(label || 'Section');
}

function extractDriveFileId(url) {
  const s = String(url || '').trim();
  if (!s) return '';
  let m = s.match(/\/file\/d\/([a-zA-Z0-9_-]{10,})/);
  if (m) return m[1];
  m = s.match(/[?&]id=([a-zA-Z0-9_-]{10,})/);
  if (m) return m[1];
  m = s.match(/\/d\/([a-zA-Z0-9_-]{10,})(?:[=/]|$)/);
  if (m) return m[1];
  return '';
}

function getPhotoDisplayUrls(rawUrl) {
  const clean = safeUrl(String(rawUrl || '').trim());
  if (!clean) return { openUrl: '', primary: '', fallback1: '', fallback2: '' };
  const resolved = /^https?:\/\//i.test(clean)
    ? clean
    : `${apiUrl(clean)}${isAppsScriptMode() ? '' : `?token=${encodeURIComponent(state.token)}`}`;
  const driveId = extractDriveFileId(resolved);
  if (driveId) {
    return {
      openUrl: safeUrl(resolved),
      primary: `https://drive.google.com/thumbnail?id=${encodeURIComponent(driveId)}&sz=w1200`,
      fallback1: `https://lh3.googleusercontent.com/d/${encodeURIComponent(driveId)}=w1200`,
      fallback2: `https://drive.google.com/uc?export=view&id=${encodeURIComponent(driveId)}`,
    };
  }
  return { openUrl: safeUrl(resolved), primary: safeUrl(resolved), fallback1: '', fallback2: '' };
}

function parseUrlList(val) {
  if (!val) return [];
  if (Array.isArray(val)) return val.map((x) => String(x || '').trim()).filter((x) => /^https?:\/\//i.test(x) || x.startsWith('/'));
  return String(val)
    .split(/[\r\n,]+/)
    .map((x) => x.trim())
    .filter((x) => /^https?:\/\//i.test(x) || x.startsWith('/'));
}

function buildSurveySections(s, schema) {
  const answers = s.answers || {};
  const photos = Array.isArray(s.photos) ? s.photos : [];
  const usedPhotoUrls = new Set();
  const usedKeys = new Set();
  const sections = [];

  const claimMatchingPhotos = (fieldId) => {
    const direct = parseUrlList(answers[fieldId]);
    if (direct.length) {
      direct.forEach((u) => usedPhotoUrls.add(u));
      return direct;
    }
    const lowId = String(fieldId || '').toLowerCase();
    const matched = [];
    for (const p of photos) {
      const u = String(p?.url || '').trim();
      if (!u || usedPhotoUrls.has(u)) continue;
      const hint = `${p.fileName || ''} ${p.fieldId || ''} ${p.onedrivePath || ''}`.toLowerCase();
      const isFrontMatch = (lowId.includes('q9a') || lowId.includes('front')) && (hint.includes('q9a') || hint.includes('front'));
      const isBackMatch = (lowId.includes('q9b') || lowId.includes('additional') || lowId.includes('rear') || lowId.includes('back')) && (hint.includes('q9b') || hint.includes('rear') || hint.includes('back') || hint.includes('additional'));
      const isOpenMatch = (lowId.includes('q15') || lowId.includes('open')) && (hint.includes('q15') || hint.includes('open'));
      const isStoveMatch = (lowId.includes('q58') || lowId.includes('stove')) && (hint.includes('q58') || hint.includes('stove'));
      const isBenMatch = (lowId.includes('q59') || lowId.includes('beneficiary')) && (hint.includes('q59') || hint.includes('beneficiary'));
      const isRhPreMatch = lowId === 'rh_pre_photos' && (hint.includes('rh_pre_photos') || hint.includes('pre-rehab') || hint.includes('pre_photo'));
      const isRhDuringMatch = lowId === 'rh_during_photos' && (hint.includes('rh_during_photos') || hint.includes('during rehab') || hint.includes('during_rehab') || hint.includes('during_photo'));
      const isRhPostMatch = lowId === 'rh_post_photos' && (hint.includes('rh_post_photos') || hint.includes('post-rehab') || hint.includes('post_photo') || hint.includes('after'));
      const isRhPlateMatch = lowId === 'rh_doc_plate_image' && (hint.includes('rh_doc_plate_image') || hint.includes('oyu plate') || hint.includes('plate_image') || hint.includes('plate'));
      const isRhCommSigMatch = lowId === 'rh_doc_comm_rep_signature' && (hint.includes('rh_doc_comm_rep_signature') || hint.includes('community rep signature') || hint.includes('comm_rep'));
      const isRhOrgSigMatch = lowId === 'rh_doc_org_rep_signature' && (hint.includes('rh_doc_org_rep_signature') || hint.includes('organisation rep signature') || hint.includes('org_rep'));
      const isRhFieldSigMatch = lowId === 'rh_doc_field_member_signature' && (hint.includes('rh_doc_field_member_signature') || hint.includes('field member signature') || hint.includes('field_member'));
      const isExactFieldMatch = lowId && hint.includes(lowId);
      if (
        isFrontMatch || isBackMatch || isOpenMatch || isStoveMatch || isBenMatch ||
        isRhPreMatch || isRhDuringMatch || isRhPostMatch || isRhPlateMatch ||
        isRhCommSigMatch || isRhOrgSigMatch || isRhFieldSigMatch ||
        isExactFieldMatch
      ) {
        matched.push(u);
        usedPhotoUrls.add(u);
      }
    }
    if (matched.length) return matched;
    // Positional fallback for the next unclaimed photo so images always appear inline
    if (lowId.includes('q9a') || lowId.includes('front') || lowId.includes('q58')) {
      const first = photos.find((p) => p?.url && !usedPhotoUrls.has(String(p.url).trim()));
      if (first) {
        const u = String(first.url).trim();
        usedPhotoUrls.add(u);
        return [u];
      }
    } else if (lowId.includes('q9b') || lowId.includes('additional') || lowId.includes('rear') || lowId.includes('q59')) {
      const next = photos.find((p) => p?.url && !usedPhotoUrls.has(String(p.url).trim()));
      if (next) {
        const u = String(next.url).trim();
        usedPhotoUrls.add(u);
        return [u];
      }
    }
    return [];
  };

  if (Array.isArray(schema) && schema.length) {
    let current = null;
    const flush = () => {
      if (!current || !current.fields.length) return;
      const recordedCount = current.fields.filter((f) =>
        (f.type === 'photo' || f.type === 'signature') ? (f.photoUrls && f.photoUrls.length > 0) : hasRecordedValue(f.value)
      ).length;
      if (current.visible || recordedCount > 0) {
        sections.push({
          ...current,
          recordedCount,
          totalCount: current.fields.length,
        });
      }
      current = null;
    };

    for (const f of schema) {
      if (!f || !f.id) continue;
      if (f.type === 'section') {
        flush();
        current = {
          key: f.id,
          title: cleanSectionTitle(f.label),
          fullTitle: f.label,
          description: SECTION_DESCRIPTIONS[f.id] || 'Verified field parameters recorded for this section.',
          visible: isFormFieldVisible(f, answers),
          fields: [],
        };
        continue;
      }
      if (!current) {
        current = {
          key: 'sec_general',
          title: 'Survey Details',
          fullTitle: 'Survey Details',
          description: 'Core details recorded during field survey.',
          visible: true,
          fields: [],
        };
      }
      usedKeys.add(f.id);
      const isPhoto = f.type === 'photo' || f.type === 'signature';
      const photoUrls = isPhoto ? claimMatchingPhotos(f.id) : [];
      const val = isPhoto ? photoUrls.join('\n') : answers[f.id];
      const fieldVisible = isFormFieldVisible(f, answers);
      if (fieldVisible || (isPhoto ? photoUrls.length > 0 : hasRecordedValue(val))) {
        current.fields.push({
          id: f.id,
          label: f.label || f.id,
          type: f.type || 'text',
          value: val,
          photoUrls,
        });
      }
    }
    flush();
  }

  // Keep Survey Detail View clean: only display real form sections (never show leaked/duplicate extra keys).
  if (!sections.length) {
    const extraEntries = Object.entries(answers).filter(([k, v]) => !usedKeys.has(k) && k !== 'score' && k !== 'total_score' && hasRecordedValue(v));
    if (extraEntries.length) {
      sections.push({
        key: 'sec_extra',
        title: 'Form Responses',
        fullTitle: 'Form Responses',
        description: 'Attributes recorded with this submission.',
        visible: true,
        fields: extraEntries.map(([k, v]) => ({
          id: k,
          label: k.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()),
          type: 'text',
          value: v,
        })),
        recordedCount: extraEntries.length,
        totalCount: extraEntries.length,
      });
    }
  }

  return sections;
}

function fmtSurveyTimestamp(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  return d.toLocaleString('en-US', {
    month: 'numeric', day: 'numeric', year: 'numeric',
    hour: 'numeric', minute: '2-digit', second: '2-digit', hour12: true,
  });
}

function formatSurveyFieldLabel(key, schemaMap) {
  const f = schemaMap.get(key);
  if (f?.label) return f.label;
  return key.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
}

function openRejectSurveyModal(s, fromDetail = false) {
  if (!s) return;
  document.getElementById('quick-modal-title').textContent = `Reject Survey — ${s.surveyId}`;
  document.getElementById('quick-modal-body').innerHTML = `
    <form id="reject-survey-form">
      <p class="small muted" style="margin-top:0;">
        Submitted by <strong>${esc(s.surveyorName || '—')}</strong> for borehole <strong>${esc(s.boreholeId)}</strong>.
      </p>
      <label class="field">
        <span>Reason / Review Notes</span>
        <textarea id="reject-review-notes" rows="4" style="width:100%;padding:8px 10px;border:1px solid var(--border);border-radius:8px;font:inherit;font-size:0.85rem;user-select:text;" placeholder="Describe what needs correction or why this submission is rejected...">${esc(s.reviewNotes || '')}</textarea>
      </label>
      <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:14px;">
        <button type="button" class="btn btn-ghost btn-sm" data-close-modal="quick-modal">Cancel</button>
        <button type="submit" class="btn btn-danger-outline btn-sm">Confirm Rejection</button>
      </div>
    </form>
  `;
  const modal = document.getElementById('quick-modal');
  modal.classList.remove('hidden');
  document.getElementById('reject-survey-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const notes = document.getElementById('reject-review-notes').value.trim();
    modal.classList.add('hidden');
    await updateSurveyApproval(s.surveyId, 'rejected', notes, fromDetail);
  });
}

function openRemarksSurveyModal(s) {
  if (!s) return;
  document.getElementById('quick-modal-title').textContent = `Add Remarks — ${s.boreholeId}`;
  document.getElementById('quick-modal-body').innerHTML = `
    <form id="remarks-survey-form">
      <p class="small muted" style="margin-top:0;">
        Record admin review remarks for <strong>${esc(s.surveyId)}</strong> without changing its approval status.
      </p>
      <label class="field">
        <span>Admin Remarks</span>
        <textarea id="admin-remarks-input" rows="4" style="width:100%;padding:8px 10px;border:1px solid var(--border);border-radius:8px;font:inherit;font-size:0.85rem;user-select:text;" placeholder="Enter verification remarks, follow-up notes, or observations...">${esc(s.reviewNotes || '')}</textarea>
      </label>
      <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:14px;">
        <button type="button" class="btn btn-ghost btn-sm" data-close-modal="quick-modal">Cancel</button>
        <button type="submit" class="sd-btn sd-btn-remarks">Save Remarks</button>
      </div>
    </form>
  `;
  const modal = document.getElementById('quick-modal');
  modal.classList.remove('hidden');
  document.getElementById('remarks-survey-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const notes = document.getElementById('admin-remarks-input').value.trim();
    modal.classList.add('hidden');
    await updateSurveyApproval(s.surveyId, s.approvalStatus || 'pending', notes, true, true);
  });
}

function downloadSurveyPdf(s, sections, totalRecorded, score) {
  const typeLabel = s.surveyType === 'BASELINE' ? 'Household Baseline' : s.surveyType === 'REHAB' ? 'Borehole Rehabilitation' : 'Borehole Recce';
  const apStatus = String(s.approvalStatus || 'pending').toLowerCase();
  const statusLabel = apStatus === 'approved' ? 'Approved' : apStatus === 'rejected' ? 'Rejected' : 'Submitted';
  const photoHtml = (s.photos || []).length
    ? `<div class="pdf-sec"><h3>Field Photographs (${s.photos.length})</h3><div class="pdf-photos">${s.photos.map((p) => {
        const u = getPhotoDisplayUrls(p.url);
        return `<div class="pdf-photo"><img src="${esc(u.primary)}" /><div class="cap">${esc(p.fileName || 'Photo')}</div></div>`;
      }).join('')}</div></div>`
    : '';
  const secHtml = sections.map((sec, idx) => `
    <div class="pdf-sec">
      <h3>${idx + 1}. ${esc(sec.title)} <span>(${sec.recordedCount} of ${sec.totalCount})</span></h3>
      <table><tbody>
        ${sec.fields.map((f) => {
          if ((f.type === 'photo' || f.type === 'signature') && f.photoUrls?.length) {
            const imgs = f.photoUrls.map((raw) => `<img src="${esc(getPhotoDisplayUrls(raw).primary)}" style="max-width:240px;max-height:170px;border-radius:6px;border:1px solid #cbd5e1;margin:2px 6px 2px 0;" />`).join('');
            return `<tr><th>${esc(f.label)}</th><td>${imgs}</td></tr>`;
          }
          const v = Array.isArray(f.value) ? f.value.join(', ') : (hasRecordedValue(f.value) ? String(f.value) : '—');
          return `<tr><th>${esc(f.label)}</th><td>${esc(v)}</td></tr>`;
        }).join('')}
      </tbody></table>
    </div>
  `).join('');

  const w = window.open('', '_blank', 'width=960,height=780');
  if (!w) {
    toast('Allow pop-ups to download/print the PDF report.', true);
    return;
  }
  try { w.opener = null; } catch {}
  w.document.write(`<!DOCTYPE html><html><head><meta charset="utf-8" /><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src https: data:; style-src 'unsafe-inline';" /><title>${esc(s.boreholeId)} - ${esc(typeLabel)} Report</title>
  <style>
    body{font-family:Inter,Segoe UI,Arial,sans-serif;color:#0f172a;margin:28px;font-size:12px;line-height:1.45;}
    .head{display:flex;justify-content:space-between;align-items:flex-start;border-bottom:2px solid #00897b;padding-bottom:12px;margin-bottom:18px;}
    .head h1{margin:0;font-size:20px;color:#00695c;}
    .sub{color:#64748b;font-size:11px;margin-top:3px;}
    .grid{display:grid;grid-template-columns:1fr 1fr;gap:14px;margin-bottom:18px;}
    .box{border:1px solid #cbd5e1;border-radius:8px;padding:12px 14px;background:#f8fafc;}
    .box h2{margin:0 0 8px;font-size:13px;color:#0f172a;}
    .row{display:flex;justify-content:space-between;margin:4px 0;gap:10px;}
    .row span:first-child{color:#64748b;}
    .pdf-sec{margin-bottom:16px;page-break-inside:avoid;}
    .pdf-sec h3{margin:0 0 6px;font-size:13px;color:#00796b;border-bottom:1px solid #e2e8f0;padding-bottom:4px;}
    .pdf-sec h3 span{color:#64748b;font-weight:500;font-size:11px;}
    table{width:100%;border-collapse:collapse;}
    th,td{border:1px solid #e2e8f0;padding:6px 8px;text-align:left;vertical-align:top;}
    th{width:42%;background:#f8fafc;font-weight:600;color:#334155;}
    .pdf-photos{display:grid;grid-template-columns:repeat(2,1fr);gap:10px;}
    .pdf-photo{border:1px solid #e2e8f0;border-radius:6px;overflow:hidden;}
    .pdf-photo img{width:100%;height:180px;object-fit:cover;display:block;}
    .cap{padding:5px 7px;font-size:10px;color:#475569;}
    @media print{body{margin:14px;}}
  </style></head><body>
    <div class="head">
      <div><h1>OYU Green — ${esc(typeLabel)} Report</h1><div class="sub">Generated ${esc(new Date().toLocaleString())}</div></div>
      <div style="text-align:right;"><strong>${esc(s.boreholeId)}</strong></div>
    </div>
    <div class="grid">
      <div class="box">
        <h2>Survey Summary</h2>
        <div class="row"><span>Survey Type</span><strong>${esc(typeLabel)}</strong></div>
        <div class="row"><span>Status</span><strong>${esc(statusLabel)}</strong></div>
        <div class="row"><span>Score</span><strong>${esc(score)}</strong></div>
        <div class="row"><span>Submitted By</span><strong>${esc(s.surveyorName || '—')}</strong></div>
        <div class="row"><span>Submitted At</span><strong>${esc(fmtSurveyTimestamp(s.submittedAt))}</strong></div>
      </div>
      <div class="box">
        <h2>Report Overview</h2>
        <p style="margin:0 0 8px;">${esc(typeLabel)} recorded for borehole <strong>${esc(s.boreholeId)}</strong> with <strong>${totalRecorded}</strong> parameters verified by field staff. Submission is currently marked as ${esc(statusLabel.toLowerCase())}.</p>
        <div class="row"><span>Location</span><strong>${esc([s.province, s.district, s.municipality].filter(Boolean).join(' / ') || '—')}</strong></div>
        <div class="row"><span>GPS</span><strong>${Number(s.latitude || 0).toFixed(6)}, ${Number(s.longitude || 0).toFixed(6)} (±${Number(s.gpsAccuracy || 0).toFixed(1)}m)</strong></div>
        ${s.reviewNotes ? `<div style="margin-top:8px;padding:6px 8px;background:#f5f3ff;border:1px solid #ddd6fe;border-radius:6px;"><strong>Remarks:</strong> ${esc(s.reviewNotes)}</div>` : ''}
      </div>
    </div>
    ${secHtml}
    ${photoHtml}
  </body></html>`);
  w.document.close();
  try { w.addEventListener('load', () => setTimeout(() => w.print(), 400)); } catch {}
}

function renderInlinePhotoHtml(rawUrl, altText) {
  const u = getPhotoDisplayUrls(rawUrl);
  return `
    <div class="sd-inline-photo-wrap">
      <img
        class="sd-inline-photo"
        src="${esc(u.primary)}"
        alt="${esc(altText || 'Survey photo')}"
        data-sd-photo="${esc(u.openUrl)}"
        data-fb1="${esc(u.fallback1)}"
        data-fb2="${esc(u.fallback2)}"
        referrerpolicy="no-referrer"
        loading="lazy"
      />
      <a class="sd-photo-link" href="${esc(u.openUrl)}" target="_blank" rel="noopener">
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/></svg>
        Open full photo
      </a>
    </div>`;
}

function renderSurveyDetailPage(s, schema) {
  const container = document.getElementById('section-survey-detail');
  if (!container || !s) return;

  const apStatus = String(s.approvalStatus || 'pending').toLowerCase();
  const statusLabel = apStatus === 'approved' ? 'Approved' : apStatus === 'rejected' ? 'Rejected' : 'Submitted';
  const typeLabel = s.surveyType === 'BASELINE' ? 'Household Baseline' : s.surveyType === 'REHAB' ? 'Borehole Rehabilitation' : 'Borehole Recce';
  const pdfBtnLabel = s.surveyType === 'BASELINE' ? 'Download Baseline PDF' : s.surveyType === 'REHAB' ? 'Download Rehab PDF' : 'Download Recce PDF';

  const sections = buildSurveySections(s, schema);
  const totalRecorded = sections.reduce((sum, sec) => sum + sec.recordedCount, 0);
  const score = computeSurveyScore(s, schema);

  if (
    !state.activeSurveySectionKey ||
    (state.activeSurveySectionKey !== '__all__' && !sections.some((sec) => sec.key === state.activeSurveySectionKey))
  ) {
    state.activeSurveySectionKey = sections[0]?.key || '__all__';
  }
  const activeKey = state.activeSurveySectionKey;
  const isAll = activeKey === '__all__';
  const visibleSections = isAll ? sections : sections.filter((sec) => sec.key === activeKey);

  const checkSvg = '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><path d="m9 12 2 2 4-4"/></svg>';

  const stepperHtml = sections.map((sec, idx) => `
    <button type="button" class="sd-step-pill ${!isAll && activeKey === sec.key ? 'active' : ''}" data-sd-sec="${esc(sec.key)}">
      ${checkSvg}
      <span>${esc(sec.title)}</span>
      <span class="sd-step-count">${sec.recordedCount}</span>
    </button>
    ${idx < sections.length - 1 ? '<span class="sd-step-arrow" aria-hidden="true">&rarr;</span>' : ''}
  `).join('');

  const dataCardsHtml = visibleSections.length
    ? visibleSections.map((sec) => {
        const secIdx = sections.findIndex((x) => x.key === sec.key);
        const secNum = secIdx + 1;
        const prevSec = !isAll && secIdx > 0 ? sections[secIdx - 1] : null;
        const nextSec = !isAll && secIdx < sections.length - 1 ? sections[secIdx + 1] : null;

        const rowsHtml = sec.fields.map((f) => {
          let valHtml = '';
          let isEmpty = false;

          if (f.type === 'photo' || f.type === 'signature') {
            if (f.photoUrls && f.photoUrls.length > 0) {
              valHtml = `<div class="sd-inline-photos">${f.photoUrls.map((u) => renderInlinePhotoHtml(u, f.label)).join('')}</div>`;
            } else {
              isEmpty = true;
              valHtml = f.type === 'signature'
                ? 'No signature attached'
                : `No photo attached <button type="button" class="sd-map-link" data-sd-sync-photos="1" style="background:none;border:0;padding:0;margin-left:8px;cursor:pointer;font:inherit;font-size:0.8rem;font-weight:600;">Sync from Drive</button>`;
            }
          } else if (f.id === 'q7_gps_location' || String(f.label).toLowerCase().includes('gps location')) {
            const lat = Number(s.latitude || 0);
            const lon = Number(s.longitude || 0);
            const coordText = hasRecordedValue(f.value)
              ? String(f.value)
              : (lat || lon ? `${lat.toFixed(6)}, ${lon.toFixed(6)}` : '');
            if (coordText) {
              const mapHref = (lat || lon)
                ? `https://www.google.com/maps?q=${encodeURIComponent(`${lat},${lon}`)}`
                : `https://www.google.com/maps?q=${encodeURIComponent(coordText.replace(/\s*\(.*?\)/g, ''))}`;
              valHtml = `
                <div class="sd-gps-inline">
                  <span class="sd-gps-pill">${esc(coordText)}</span>
                  <a class="sd-map-link" href="${esc(mapHref)}" target="_blank" rel="noopener">
                    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z"/><circle cx="12" cy="10" r="3"/></svg>
                    View Map
                  </a>
                </div>`;
            } else {
              isEmpty = true;
              valHtml = '—';
            }
          } else {
            const hasVal = hasRecordedValue(f.value);
            isEmpty = !hasVal;
            valHtml = esc(hasVal ? (Array.isArray(f.value) ? f.value.join(', ') : String(f.value)) : '—');
          }

          return `
            <div class="sd-param-row">
              <div class="sd-param-row-label">${esc(f.label)}</div>
              <div class="sd-param-row-val ${isEmpty ? 'is-empty' : ''}">${valHtml}</div>
            </div>`;
        }).join('');

        const footerHtml = (prevSec || nextSec)
          ? `
            <div class="sd-card-footer">
              ${prevSec ? `<button type="button" class="sd-nav-btn is-prev" data-sd-sec="${esc(prevSec.key)}">&larr; Previous: ${esc(prevSec.title)}</button>` : '<span></span>'}
              ${nextSec ? `<button type="button" class="sd-nav-btn is-next" data-sd-sec="${esc(nextSec.key)}">Next: ${esc(nextSec.title)} &rarr;</button>` : ''}
            </div>`
          : '';

        return `
          <div class="sd-card">
            <div class="sd-data-head">
              <div>
                <div class="sd-eyebrow sd-eyebrow-teal">Section ${secNum} Data</div>
                <h3 class="sd-data-title">${esc(sec.title)}</h3>
                <p class="sd-data-sub">${esc(sec.description)}</p>
              </div>
              <span class="sd-count-pill">${sec.recordedCount} of ${sec.totalCount} parameters recorded</span>
            </div>
            <div class="sd-param-table">${rowsHtml || '<p class="muted small">No parameters recorded in this section.</p>'}</div>
            ${footerHtml}
          </div>`;
      }).join('')
    : `<div class="sd-card"><p class="muted small" style="margin:0;">No form responses recorded for this survey.</p></div>`;

  const photos = Array.isArray(s.photos) ? s.photos : [];
  const inlineDisplayedUrls = new Set();
  visibleSections.forEach((sec) => {
    sec.fields.forEach((f) => {
      if ((f.type === 'photo' || f.type === 'signature') && Array.isArray(f.photoUrls)) {
        f.photoUrls.forEach((u) => inlineDisplayedUrls.add(u));
      }
    });
  });
  const galleryPhotos = photos.filter((p) => !inlineDisplayedUrls.has(String(p?.url || '').trim()));
  const photosCardHtml = galleryPhotos.length
    ? `
      <div class="sd-card">
        <div class="sd-data-head">
          <div>
            <div class="sd-eyebrow sd-eyebrow-teal">Field Media</div>
            <h3 class="sd-data-title">Attached Photographs</h3>
            <p class="sd-data-sub">GPS-stamped images uploaded from the field device.</p>
          </div>
          <span class="sd-count-pill">${galleryPhotos.length} photo${galleryPhotos.length === 1 ? '' : 's'}</span>
        </div>
        <div class="sd-photo-grid">
          ${galleryPhotos.map((p) => {
            const u = getPhotoDisplayUrls(p.url);
            return `
              <div class="sd-photo-card">
                <img
                  src="${esc(u.primary)}"
                  alt="${esc(p.fileName || 'Survey photo')}"
                  data-sd-photo="${esc(u.openUrl)}"
                  data-fb1="${esc(u.fallback1)}"
                  data-fb2="${esc(u.fallback2)}"
                  referrerpolicy="no-referrer"
                  loading="lazy"
                />
                <div class="sd-photo-meta">
                  <strong>${esc(p.fileName || 'Photo')}</strong>
                  <a class="sd-photo-link" href="${esc(u.openUrl)}" target="_blank" rel="noopener">Open full photo</a>
                </div>
              </div>`;
          }).join('')}
        </div>
      </div>`
    : '';

  const locationStr = [s.province, s.district, s.municipality].filter(Boolean).join(' / ') || '—';

  container.innerHTML = `
    <div class="sd-page">
      <div class="sd-action-bar">
        <button type="button" class="sd-btn-back" id="sd-back-btn">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m12 19-7-7 7-7"/><path d="M19 12H5"/></svg>
          Back to List
        </button>
        <div class="sd-actions">
          <button type="button" class="sd-btn sd-btn-edit" id="sd-edit-btn">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z"/><path d="m15 5 4 4"/></svg>
            Edit Survey
          </button>
          <button type="button" class="sd-btn sd-btn-pdf" id="sd-pdf-btn">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/></svg>
            ${esc(pdfBtnLabel)}
          </button>
          ${apStatus !== 'approved' ? `
            <button type="button" class="sd-btn sd-btn-approve" id="sd-approve-btn">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><path d="m9 12 2 2 4-4"/></svg>
              Approve Survey
            </button>` : ''}
          ${apStatus !== 'rejected' ? `
            <button type="button" class="sd-btn sd-btn-reject" id="sd-reject-btn">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><path d="m15 9-6 6M9 9l6 6"/></svg>
              Reject Survey
            </button>` : ''}
          ${apStatus !== 'pending' ? `
            <button type="button" class="sd-btn sd-btn-reset" id="sd-reset-btn">
              Reset Status
            </button>` : ''}
          <button type="button" class="sd-btn sd-btn-remarks" id="sd-remarks-btn">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>
            Add Remarks
          </button>
        </div>
      </div>

      <div class="sd-top-grid">
        <div class="sd-card">
          <h3 class="sd-card-title">Survey Summary</h3>
          <div class="sd-summary-block">
            <div class="sd-eyebrow">Borehole</div>
            <div class="sd-bh-id">${esc(s.boreholeId || '—')}</div>
          </div>
          <div class="sd-summary-block">
            <div class="sd-eyebrow">Survey Type</div>
            <div class="sd-survey-type-val">${esc(typeLabel)}</div>
          </div>
          <hr class="sd-divider" />
          <div class="sd-kv-row">
            <span class="sd-kv-label">Status</span>
            <span class="sd-status-pill is-${esc(apStatus)}">${esc(statusLabel)}</span>
          </div>
          <div class="sd-kv-row">
            <span class="sd-kv-label">Score</span>
            <span class="sd-score-val">${esc(score)}</span>
          </div>
          <hr class="sd-divider" />
          <div class="sd-meta-item">
            <svg class="sd-meta-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/></svg>
            <div>
              <div class="sd-eyebrow">Submitted By</div>
              <div class="sd-meta-val">${esc(s.surveyorName || '—')}</div>
            </div>
          </div>
          <div class="sd-meta-item">
            <svg class="sd-meta-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="18" rx="2" ry="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/></svg>
            <div>
              <div class="sd-eyebrow">Submitted At</div>
              <div class="sd-meta-val">${esc(fmtSurveyTimestamp(s.submittedAt))}</div>
            </div>
          </div>
        </div>

        <div class="sd-card">
          <h3 class="sd-card-title">Report Overview</h3>
          <p class="sd-overview-text">
            ${esc(typeLabel)} recorded for borehole <strong>${esc(s.boreholeId || '—')}</strong> with <strong>${totalRecorded}</strong> parameters verified by field staff. Submission is currently marked as ${esc(statusLabel.toLowerCase())}.
          </p>
          <div class="sd-overview-meta">
            <span>Location: <strong>${esc(locationStr)}</strong></span>
            <span>GPS: <code>${Number(s.latitude || 0).toFixed(6)}, ${Number(s.longitude || 0).toFixed(6)}</code> (±${Number(s.gpsAccuracy || 0).toFixed(1)}m)</span>
            <span>Distance: <strong>${Number(s.distanceMeters || 0).toFixed(1)}m</strong></span>
            ${s.reviewedBy ? `<span>Reviewed by: <strong>${esc(s.reviewedBy)}</strong></span>` : ''}
          </div>
          ${s.reviewNotes ? `<div class="sd-remarks-box"><strong>Admin Remarks</strong>${esc(s.reviewNotes)}</div>` : ''}
          <div id="detail-mini-map" class="sd-mini-map"></div>
        </div>
      </div>

      <div class="sd-card">
        <div class="sd-sections-head">
          <div>
            <div class="sd-eyebrow">Survey Sections</div>
            <p class="sd-sections-sub">Click any section below to inspect the exact step data submitted by field staff</p>
          </div>
          <button type="button" class="sd-all-btn ${isAll ? 'active' : ''}" id="sd-all-sections-btn">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="12 2 2 7 12 12 22 7 12 2"/><polyline points="2 17 12 22 22 17"/><polyline points="2 12 12 17 22 12"/></svg>
            All Sections (${totalRecorded})
          </button>
        </div>
        <div class="sd-stepper">${stepperHtml}</div>
      </div>

      ${dataCardsHtml}
      ${photosCardHtml}
    </div>
  `;

  document.getElementById('sd-back-btn')?.addEventListener('click', () => {
    switchSection(state.detailReturnSection || 'surveys');
  });
  document.getElementById('sd-edit-btn')?.addEventListener('click', () => {
    openEditSurveyModal(s, true);
  });
  document.getElementById('sd-pdf-btn')?.addEventListener('click', () => {
    downloadSurveyPdf(s, sections, totalRecorded, score);
  });
  document.getElementById('sd-approve-btn')?.addEventListener('click', async () => {
    await updateSurveyApproval(s.surveyId, 'approved', s.reviewNotes || '', true);
  });
  document.getElementById('sd-reject-btn')?.addEventListener('click', () => {
    openRejectSurveyModal(s, true);
  });
  document.getElementById('sd-reset-btn')?.addEventListener('click', async () => {
    await updateSurveyApproval(s.surveyId, 'pending', s.reviewNotes || '', true);
  });
  document.getElementById('sd-remarks-btn')?.addEventListener('click', () => {
    openRemarksSurveyModal(s);
  });
  document.getElementById('sd-all-sections-btn')?.addEventListener('click', () => {
    state.activeSurveySectionKey = '__all__';
    renderSurveyDetailPage(s, schema);
  });
  container.querySelectorAll('[data-sd-sec]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.activeSurveySectionKey = btn.dataset.sdSec;
      renderSurveyDetailPage(s, schema);
    });
  });
  container.querySelectorAll('[data-sd-sync-photos]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const origText = btn.textContent;
      btn.disabled = true;
      btn.textContent = 'Syncing...';
      try {
        await syncDrivePhotosFromDashboard(s.surveyId);
      } finally {
        if (btn.isConnected) {
          btn.disabled = false;
          btn.textContent = origText;
        }
      }
    });
  });
  container.querySelectorAll('[data-sd-photo]').forEach((img) => {
    img.addEventListener('click', () => window.open(img.dataset.sdPhoto, '_blank', 'noopener'));
    img.addEventListener('error', () => {
      const fb1 = img.dataset.fb1 || '';
      const fb2 = img.dataset.fb2 || '';
      const step = Number(img.dataset.fbStep || '0');
      if (step === 0 && fb1) {
        img.dataset.fbStep = '1';
        img.src = fb1;
      } else if (step <= 1 && fb2) {
        img.dataset.fbStep = '2';
        img.src = fb2;
      } else {
        const a = document.createElement('a');
        a.className = 'sd-photo-fallback';
        a.href = img.dataset.sdPhoto;
        a.target = '_blank';
        a.rel = 'noopener';
        a.textContent = 'View photo in Google Drive →';
        img.replaceWith(a);
      }
    });
  });

  const refBh = state.boreholes.find((b) => b.boreholeId === s.boreholeId);
  setTimeout(() => {
    const mapEl = document.getElementById('detail-mini-map');
    if (mapEl && window.GisMap?.renderSurveyDetailMap) {
      window.GisMap.renderSurveyDetailMap('detail-mini-map', s, refBh);
    }
  }, 60);
}

async function openSurveyDetail(s, preserveSection = false) {
  if (!s) return;
  document.getElementById('detail-modal')?.classList.add('hidden');
  if (!state.activeSurveyDetail) {
    state.detailReturnSection = state.section && state.section !== 'survey-detail' ? state.section : 'surveys';
  }
  state.activeSurveyDetail = s;
  if (!preserveSection) state.activeSurveySectionKey = null;
  try {
    if (history.state?.section !== 'survey-detail') {
      history.pushState({ section: 'survey-detail', returnSection: state.detailReturnSection || 'surveys' }, '', '#survey-detail');
    }
  } catch {}

  document.querySelectorAll('.section-panel').forEach((el) => el.classList.add('hidden'));
  document.getElementById('section-survey-detail')?.classList.remove('hidden');
  document.querySelector('header.topbar')?.classList.add('hidden');
  document.querySelectorAll('#main-nav .nav-item').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.section === 'surveys');
  });

  const bcCurrent = document.getElementById('breadcrumb-current');
  if (bcCurrent) {
    bcCurrent.textContent = 'Surveys';
    bcCurrent.classList.add('breadcrumb-link');
    bcCurrent.onclick = () => switchSection('surveys');
  }
  document.getElementById('breadcrumb-sub-sep')?.classList.remove('hidden');
  const bcSub = document.getElementById('breadcrumb-sub');
  if (bcSub) {
    bcSub.textContent = s.surveyId || s.boreholeId || 'Survey Detail';
    bcSub.classList.remove('hidden');
  }

  window.scrollTo({ top: 0, behavior: 'smooth' });

  const type = String(s.surveyType || 'RECCE').toUpperCase();
  const initialSchema = getSurveyFieldSchema(s) || state.cachedForms[type] || [];
  renderSurveyDetailPage(s, initialSchema);

  if (!initialSchema.length) {
    const loaded = await loadFormSchemaForSurvey(s);
    if (state.activeSurveyDetail?.surveyId === s.surveyId && loaded.length) {
      renderSurveyDetailPage(s, loaded);
    }
  }
}

async function openEditSurveyModal(s, reopenDetail = false) {
  if (!s) return;
  const schema = await loadFormSchemaForSurvey(s);
  const draftKey = `oyu_srv_edit_draft_${s.surveyId}`;
  let savedDraft = null;
  try {
    const raw = localStorage.getItem(draftKey);
    if (raw) savedDraft = JSON.parse(raw);
  } catch {}

  const typeKey = String(s.surveyType || 'RECCE').toUpperCase();
  const moduleLabel = typeKey === 'BASELINE'
    ? 'Baseline Survey'
    : typeKey === 'REHAB'
      ? 'Borehole Rehab'
      : 'Borehole Recce';
  const statusLabel = s.approvalStatus === 'approved'
    ? 'Approved'
    : s.approvalStatus === 'rejected'
      ? 'Rejected'
      : 'Submitted';
  const statusCls = s.approvalStatus === 'approved'
    ? 'approved'
    : s.approvalStatus === 'rejected'
      ? 'rejected'
      : '';
  const submittedDate = s.submittedAt
    ? new Date(s.submittedAt).toLocaleDateString()
    : '—';

  // Working editable copy (restores draft automatically if saved earlier)
  const workingAnswers = { ...(s.answers || {}), ...(savedDraft?.answers || {}) };
  const workingMeta = {
    boreholeName: savedDraft?.boreholeName ?? (s.boreholeName || ''),
    province: savedDraft?.province ?? (s.province || ''),
    district: savedDraft?.district ?? (s.district || ''),
    municipality: savedDraft?.municipality ?? (s.municipality || ''),
    latitude: savedDraft?.latitude ?? (s.latitude ?? ''),
    longitude: savedDraft?.longitude ?? (s.longitude ?? ''),
    gpsAccuracy: savedDraft?.gpsAccuracy ?? (s.gpsAccuracy ?? ''),
  };

  // Build ordered section list from schema + extra unmapped keys
  const sections = [];
  const usedKeys = new Set();
  if (Array.isArray(schema) && schema.length) {
    let cur = { title: 'General Parameters', subtitle: 'Review and update recorded survey values.', fields: [] };
    for (const f of schema) {
      if (!f || !f.id) continue;
      if (f.type === 'section') {
        if (cur.fields.length) sections.push(cur);
        cur = {
          title: f.label || 'Section',
          subtitle: f.description || `Edit parameters recorded under ${f.label || 'this section'}.`,
          fields: [],
        };
      } else if (f.type === 'signature') {
        usedKeys.add(f.id);
      } else {
        usedKeys.add(f.id);
        cur.fields.push(f);
      }
    }
    if (cur.fields.length) sections.push(cur);
  }

  // Keep Survey Editor clean: only display real form sections (hide leaked legacy/extra keys & redundant site/GPS card).
  if (!sections.length) {
    const fallbackEntries = Object.entries(workingAnswers).filter(([k]) => !usedKeys.has(k));
    if (fallbackEntries.length) {
      sections.push({
        title: 'Form Responses',
        subtitle: 'Parameters saved with this submission.',
        fields: fallbackEntries.map(([k]) => ({
          id: k,
          label: k.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()),
          type: k === 'q1_surveyor_name' ? 'readonly' : 'text',
        })),
      });
    }
  }

  // Hide topbar & other panels; show full-page editor section
  const host = document.getElementById('section-survey-edit');
  if (!host) return;
  try {
    if (history.state?.section !== 'survey-edit') {
      history.pushState({ section: 'survey-edit', returnSection: state.detailReturnSection || state.section || 'surveys' }, '', '#survey-edit');
    }
  } catch {}
  document.querySelectorAll('.section-panel').forEach((el) => el.classList.add('hidden'));
  document.querySelector('header.topbar')?.classList.add('hidden');
  host.classList.remove('hidden');

  const bcCurrent = document.getElementById('breadcrumb-current');
  const bcSubSep = document.getElementById('breadcrumb-sub-sep');
  const bcSub = document.getElementById('breadcrumb-sub');
  if (bcCurrent) bcCurrent.textContent = 'Surveys';
  if (bcSubSep) bcSubSep.classList.remove('hidden');
  if (bcSub) {
    bcSub.textContent = `Edit ${s.surveyId}`;
    bcSub.classList.remove('hidden');
  }

  let activeSectionIdx = 0;
  let showAllSections = false;

  const getDropdownOptions = (field, curVal) => {
    let opts = Array.isArray(field.options) ? [...field.options] : [];
    if (field.dependsOn && field.optionsMap && typeof field.optionsMap === 'object') {
      const parentVal = String(workingAnswers[field.dependsOn] || '').trim();
      if (parentVal && Array.isArray(field.optionsMap[parentVal])) {
        opts = [...field.optionsMap[parentVal]];
      } else if (parentVal) {
        const matchKey = Object.keys(field.optionsMap).find((k) => k.toLowerCase() === parentVal.toLowerCase());
        if (matchKey && Array.isArray(field.optionsMap[matchKey])) opts = [...field.optionsMap[matchKey]];
      }
    }
    if (curVal && !opts.includes(curVal)) opts.unshift(curVal);
    return opts;
  };

  const renderRowControl = (field) => {
    const id = field.id;
    const isLockedName = id === 'q1_surveyor_name' || field.prefill === 'surveyorName';
    const rawVal = isLockedName ? (s.surveyorName || workingAnswers[id] || '') : (workingAnswers[id] ?? '');
    const strVal = Array.isArray(rawVal) ? rawVal.join(', ') : String(rawVal ?? '');
    const label = esc(field.label || id);
    const hint = field.dependsOn
      ? `Choices are filtered by the selected ${esc(String(field.dependsOn).replace(/^q\d+_/, '').replace(/_/g, ' '))}.`
      : (isLockedName ? 'Locked to creator' : (field.required ? 'Required parameter' : ''));

    let ctrl = '';
    if (isLockedName || field.type === 'readonly') {
      ctrl = `<input type="text" data-edit-ans="${esc(id)}" data-edit-type="readonly" value="${esc(strVal)}" readonly disabled />`;
    } else if (field.type === 'textarea') {
      ctrl = `<textarea data-edit-ans="${esc(id)}" data-edit-type="text">${esc(strVal)}</textarea>`;
    } else if (field.type === 'number') {
      ctrl = `<input type="number" step="any" data-edit-ans="${esc(id)}" data-edit-type="number" value="${esc(strVal)}" />`;
    } else if (field.type === 'date') {
      ctrl = `<input type="date" data-edit-ans="${esc(id)}" data-edit-type="text" value="${esc(strVal ? strVal.slice(0, 10) : '')}" />`;
    } else if (field.type === 'dropdown') {
      const opts = getDropdownOptions(field, strVal);
      ctrl = `
        <select data-edit-ans="${esc(id)}" data-edit-type="text">
          <option value="">— Select —</option>
          ${opts.map((o) => `<option value="${esc(o)}" ${o === strVal ? 'selected' : ''}>${esc(o)}</option>`).join('')}
        </select>`;
    } else if (field.type === 'multiselect') {
      const selected = new Set(Array.isArray(rawVal) ? rawVal.map(String) : (strVal ? strVal.split(',').map((x) => x.trim()).filter(Boolean) : []));
      const opts = Array.isArray(field.options) ? [...field.options] : [];
      for (const sel of selected) {
        if (!opts.includes(sel)) opts.push(sel);
      }
      ctrl = `
        <div class="edit-checkbox-grid" data-edit-multi="${esc(id)}">
          ${opts.map((o) => `
            <label class="checkbox-pill">
              <input type="checkbox" value="${esc(o)}" ${selected.has(o) ? 'checked' : ''} />
              <span>${esc(o)}</span>
            </label>`).join('')}
        </div>`;
    } else if (field.type === 'consent') {
      const checked = rawVal === true || String(rawVal).toLowerCase() === 'true' || String(rawVal).toLowerCase() === 'yes';
      ctrl = `
        <label class="checkbox-pill">
          <input type="checkbox" data-edit-ans="${esc(id)}" data-edit-type="boolean" ${checked ? 'checked' : ''} />
          <span>Confirmed / Yes</span>
        </label>`;
    } else if (field.type === 'photo') {
      const rawUrls = parseUrlList(rawVal);
      if (!rawUrls.length && Array.isArray(s.photos)) {
        const fidLow = String(id || '').toLowerCase();
        s.photos.forEach((p) => {
          const pHint = `${p?.fieldId || ''} ${p?.fileName || ''}`.toLowerCase();
          if (p?.url && (pHint.includes(fidLow) || (fidLow.includes('front') && pHint.includes('front')) || (fidLow.includes('additional') && pHint.includes('additional')))) {
            if (!rawUrls.includes(p.url)) rawUrls.push(p.url);
          }
        });
      }
      // Deduplicate by Drive fileId/URL so the same photo never renders twice
      const seenKeys = new Set();
      const urls = rawUrls.filter((u) => {
        const m = String(u).match(/\/d\/([a-zA-Z0-9_-]{10,})/) || String(u).match(/[?&]id=([a-zA-Z0-9_-]{10,})/);
        const key = m ? `id:${m[1]}` : String(u).trim();
        if (seenKeys.has(key)) return false;
        seenKeys.add(key);
        return true;
      });
      const maxPhotos = Number(field.maxPhotos || 0) > 0 ? Number(field.maxPhotos) : 4;
      const canAddMore = urls.length < maxPhotos;
      ctrl = `
        <div class="sve-photo-list" data-sve-photo-field="${esc(id)}">
          ${urls.map((u, idx) => {
            const disp = getPhotoDisplayUrls(u);
            return `
              <div class="sve-photo-item">
                <a href="${esc(disp.open)}" target="_blank" rel="noopener noreferrer" class="sve-photo-link">
                  <img class="sve-photo-thumb" src="${esc(disp.primary)}" data-fb1="${esc(disp.fb1 || '')}" data-fb2="${esc(disp.fb2 || '')}" alt="Photo ${idx + 1}" />
                </a>
                <div class="sve-photo-meta">
                  <span class="sve-photo-label">Image ${idx + 1}</span>
                  <div class="sve-photo-actions">
                    <button type="button" class="btn btn-outline btn-xs sve-replace-btn" data-sve-replace-field="${esc(id)}" data-sve-old-url="${esc(u)}">Replace Image</button>
                    <button type="button" class="btn btn-xs sve-remove-btn" data-sve-delete-field="${esc(id)}" data-sve-del-url="${esc(u)}">Remove</button>
                  </div>
                </div>
              </div>`;
          }).join('')}
          ${canAddMore ? `<button type="button" class="btn btn-secondary btn-xs sve-add-photo-btn" data-sve-replace-field="${esc(id)}" data-sve-old-url="">+ Upload New Photo</button>` : ''}
        </div>`;
    } else {
      ctrl = `<input type="text" data-edit-ans="${esc(id)}" data-edit-type="text" value="${esc(strVal)}" />`;
    }

    return `
      <div class="sve-row">
        <div class="sve-row-lbl">
          <strong>${label}</strong>
          ${hint ? `<span>${hint}</span>` : ''}
        </div>
        <div class="sve-row-ctrl">${ctrl}</div>
      </div>`;
  };

  const renderSiteMetaRows = () => `
    <div class="sve-row">
      <div class="sve-row-lbl"><strong>Borehole Name</strong><span>Display name for this borehole</span></div>
      <div class="sve-row-ctrl"><input type="text" data-sve-meta="boreholeName" value="${esc(workingMeta.boreholeName)}" /></div>
    </div>
    <div class="sve-row">
      <div class="sve-row-lbl"><strong>Region</strong><span>Administrative region</span></div>
      <div class="sve-row-ctrl"><input type="text" data-sve-meta="province" value="${esc(workingMeta.province)}" /></div>
    </div>
    <div class="sve-row">
      <div class="sve-row-lbl"><strong>District</strong><span>Administrative district</span></div>
      <div class="sve-row-ctrl"><input type="text" data-sve-meta="district" value="${esc(workingMeta.district)}" /></div>
    </div>
    <div class="sve-row">
      <div class="sve-row-lbl"><strong>Local Council / Municipality</strong><span>Local government council</span></div>
      <div class="sve-row-ctrl"><input type="text" data-sve-meta="municipality" value="${esc(workingMeta.municipality)}" /></div>
    </div>
    <div class="sve-row">
      <div class="sve-row-lbl"><strong>Latitude</strong><span>Decimal degrees</span></div>
      <div class="sve-row-ctrl"><input type="number" step="any" data-sve-meta="latitude" value="${esc(workingMeta.latitude)}" /></div>
    </div>
    <div class="sve-row">
      <div class="sve-row-lbl"><strong>Longitude</strong><span>Decimal degrees</span></div>
      <div class="sve-row-ctrl"><input type="number" step="any" data-sve-meta="longitude" value="${esc(workingMeta.longitude)}" /></div>
    </div>
    <div class="sve-row">
      <div class="sve-row-lbl"><strong>GPS Accuracy (m)</strong><span>Recorded accuracy in metres</span></div>
      <div class="sve-row-ctrl"><input type="number" step="any" data-sve-meta="gpsAccuracy" value="${esc(workingMeta.gpsAccuracy)}" /></div>
    </div>`;

  const captureLiveInputs = () => {
    host.querySelectorAll('[data-sve-meta]').forEach((el) => {
      workingMeta[el.dataset.sveMeta] = el.value;
    });
    host.querySelectorAll('[data-edit-ans]').forEach((el) => {
      const k = el.dataset.editAns;
      const t = el.dataset.editType;
      if (t === 'readonly') return;
      if (t === 'boolean') workingAnswers[k] = el.checked;
      else if (t === 'number') workingAnswers[k] = el.value === '' ? '' : Number(el.value);
      else workingAnswers[k] = el.value;
    });
    host.querySelectorAll('[data-edit-multi]').forEach((wrap) => {
      const k = wrap.dataset.editMulti;
      workingAnswers[k] = [...wrap.querySelectorAll('input[type="checkbox"]:checked')].map((c) => c.value);
    });
  };

  const exitEditor = (updatedSurvey = null) => {
    host.classList.add('hidden');
    host.innerHTML = '';
    document.querySelector('header.topbar')?.classList.remove('hidden');
    if (bcSubSep) bcSubSep.classList.add('hidden');
    if (bcSub) bcSub.classList.add('hidden');
    if (reopenDetail) {
      openSurveyDetail(updatedSurvey || s, true);
    } else {
      switchSection('surveys');
    }
  };

  const renderEditor = () => {
    const visibleSections = showAllSections ? sections : [sections[activeSectionIdx]].filter(Boolean);
    host.innerHTML = `
      <div class="sve-topbar">
        <div>
          <button type="button" class="sve-back-btn" id="sve-back-btn">&larr; Back</button>
          <div class="sve-title-row">
            <h2>Edit ${esc(moduleLabel)}</h2>
            <span class="sve-status-pill ${statusCls}">${esc(statusLabel)}</span>
          </div>
          <p class="sve-sub">Modify parameters recorded by field staff. Borehole Code is immutable. Attached photos (${(s.photos || []).length}) are preserved.</p>
        </div>
        <div class="sve-actions">
          <button type="button" class="btn btn-ghost btn-sm" id="sve-cancel-btn">Cancel</button>
          <button type="button" class="btn btn-secondary btn-sm" id="sve-draft-btn">Save as Draft</button>
          <button type="button" class="btn btn-primary btn-sm" id="sve-submit-btn">Save &amp; Submit</button>
        </div>
      </div>

      ${savedDraft ? `
        <div class="sve-draft-banner">
          <span>Draft restored from ${esc(new Date(savedDraft.savedAt || Date.now()).toLocaleString())}. Review your changes and click Save &amp; Submit to update the server.</span>
          <button type="button" class="btn btn-ghost btn-sm" id="sve-discard-draft">Discard Draft</button>
        </div>` : ''}

      <div class="sve-card">
        <div class="sve-eyebrow">Identification &amp; Record Context</div>
        <div class="sve-ctx-grid">
          <div class="sve-ctx-box">
            <div class="sve-ctx-head">
              <span>Borehole Code</span>
              <span class="sve-lock-pill">&#128274; Locked</span>
            </div>
            <div class="sve-ctx-val mono">${esc(s.boreholeId || s.surveyId)}</div>
            <div class="sve-ctx-foot">System generated &amp; immutable</div>
          </div>
          <div class="sve-ctx-box">
            <div class="sve-ctx-head"><span>Submitted By</span></div>
            <div class="sve-ctx-val">${esc(s.surveyorName || '—')}</div>
            <div class="sve-ctx-foot">${esc(submittedDate)}</div>
          </div>
          <div class="sve-ctx-box">
            <div class="sve-ctx-head"><span>Survey Module</span></div>
            <div class="sve-ctx-val">${esc(moduleLabel)}</div>
            <div class="sve-ctx-foot">${esc(typeKey)}</div>
          </div>
        </div>
      </div>

      <div class="sve-card">
        <div class="sve-stepper-head">
          <div>
            <h4>Survey Sections</h4>
            <p>Select any step below to edit the parameters for that section</p>
          </div>
          <button type="button" class="sd-all-btn ${showAllSections ? 'active' : ''}" id="sve-all-toggle">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="12 2 2 7 12 12 22 7 12 2"/><polyline points="2 17 12 22 22 17"/><polyline points="2 12 12 17 22 12"/></svg>
            ${showAllSections ? 'Single Section View' : 'All Sections'}
          </button>
        </div>
        <div class="sve-stepper">
          ${sections.map((sec, idx) => `
            <button type="button" class="sve-step-pill ${!showAllSections && idx === activeSectionIdx ? 'active' : ''}" data-sve-step="${idx}">
              <span class="sve-step-check">&#10003;</span>
              <span>${esc(sec.title)}</span>
              <span class="sve-step-count">${sec.isSiteMeta ? 7 : sec.fields.length}</span>
            </button>
            ${idx < sections.length - 1 ? '<span class="sve-step-arrow">&rarr;</span>' : ''}`).join('')}
        </div>
      </div>

      ${visibleSections.map((sec) => {
        const idx = sections.indexOf(sec);
        return `
          <div class="sve-card">
            <div class="sve-editor-eyebrow">Section ${idx + 1} Editor</div>
            <h3 class="sve-editor-title">${esc(sec.title)}</h3>
            <p class="sve-editor-sub">${esc(sec.subtitle)}</p>
            <div class="sve-rows">
              ${sec.isSiteMeta
                ? renderSiteMetaRows()
                : sec.fields.filter((f) => isFormFieldVisible(f, workingAnswers)).map(renderRowControl).join('')}
            </div>
          </div>`;
      }).join('')}
    `;

    attachDriveImageFallbacks(host);

    // Replace or upload photo directly to backend (Google Drive + Sheets + Answers JSON)
    host.querySelectorAll('[data-sve-replace-field]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const fieldId = btn.dataset.sveReplaceField || '';
        const oldUrl = btn.dataset.sveOldUrl || '';
        const picker = document.createElement('input');
        picker.type = 'file';
        picker.accept = 'image/jpeg,image/png,image/webp';
        picker.addEventListener('change', async () => {
          const file = picker.files?.[0];
          if (!file) return;
          if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) {
            toast('Only JPEG, PNG, and WebP images are supported.', true);
            return;
          }
          if (file.size > 12 * 1024 * 1024) {
            toast('Image must be 12 MB or smaller.', true);
            return;
          }
          const origLabel = btn.textContent;
          btn.disabled = true;
          btn.textContent = 'Uploading…';
          try {
            captureLiveInputs();
            const b64 = await new Promise((resolve, reject) => {
              const reader = new FileReader();
              reader.onload = () => {
                const res = String(reader.result || '');
                resolve(res.includes(',') ? res.split(',')[1] : res);
              };
              reader.onerror = () => reject(new Error('Could not read selected image.'));
              reader.readAsDataURL(file);
            });
            const res = await api(`/api/surveys/${encodeURIComponent(s.surveyId)}/replace-photo`, {
              method: 'POST',
              body: JSON.stringify({
                fieldId,
                oldUrl,
                fileName: file.name || 'photo.jpg',
                contentType: file.type,
                base64Data: b64,
                surveyType: typeKey,
              }),
            });
            const newUrl = res?.newUrl || '';
            if (newUrl) {
              const prevUrls = parseUrlList(workingAnswers[fieldId]);
              if (oldUrl) {
                const nextUrls = Array.from(new Set(prevUrls.map((u) => (u === oldUrl ? newUrl : u))));
                if (!nextUrls.includes(newUrl)) nextUrls.push(newUrl);
                workingAnswers[fieldId] = nextUrls.join('\n');
                if (Array.isArray(s.photos)) {
                  const pIdx = s.photos.findIndex((p) => p?.url === oldUrl);
                  if (pIdx >= 0) s.photos[pIdx] = { ...s.photos[pIdx], url: newUrl, fileName: file.name };
                  else s.photos.push({ fieldId, fileName: file.name, url: newUrl });
                }
              } else {
                const nextUrls = Array.from(new Set([...prevUrls, newUrl]));
                workingAnswers[fieldId] = nextUrls.join('\n');
                if (!Array.isArray(s.photos)) s.photos = [];
                s.photos.push({ fieldId, fileName: file.name, url: newUrl });
              }
              if (res?.survey) {
                Object.assign(s, res.survey);
                if (res.survey.answers && res.survey.answers[fieldId] !== undefined) {
                  workingAnswers[fieldId] = Array.from(new Set(parseUrlList(res.survey.answers[fieldId]))).join('\n');
                }
              }
            }
            toast(oldUrl ? 'Image replaced and updated on backend!' : 'New image uploaded and saved on backend!');
            renderEditor();
          } catch (err) {
            toast(err.message || 'Image replacement failed.', true);
            btn.disabled = false;
            btn.textContent = origLabel;
          }
        });
        picker.click();
      });
    });

    // Remove photo completely from backend (Google Drive Trash + Sheet + Answers JSON)
    host.querySelectorAll('[data-sve-delete-field]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const fieldId = btn.dataset.sveDeleteField || '';
        const photoUrl = btn.dataset.sveDelUrl || '';
        if (!photoUrl) return;
        if (!confirm('Remove this photo from the survey and move it to Google Drive Trash?')) return;
        const origLabel = btn.textContent;
        btn.disabled = true;
        btn.textContent = 'Removing...';
        try {
          const res = await api(`/api/surveys/${encodeURIComponent(s.surveyId)}/delete-photo`, {
            method: 'POST',
            body: JSON.stringify({
              fieldId,
              photoUrl,
              surveyType: typeKey,
            }),
          });
          const nextUrls = parseUrlList(workingAnswers[fieldId]).filter((u) => u !== photoUrl);
          workingAnswers[fieldId] = nextUrls.join('\n');
          if (Array.isArray(s.photos)) {
            s.photos = s.photos.filter((p) => p?.url !== photoUrl);
          }
          if (res?.survey) {
            Object.assign(s, res.survey);
            if (res.survey.answers && res.survey.answers[fieldId] !== undefined) {
              workingAnswers[fieldId] = res.survey.answers[fieldId];
            } else {
              workingAnswers[fieldId] = nextUrls.join('\n');
            }
          }
          toast('Photo removed from backend!');
          renderEditor();
        } catch (err) {
          toast(err.message || 'Could not remove photo.', true);
          btn.disabled = false;
          btn.textContent = origLabel;
        }
      });
    });

    document.getElementById('sve-back-btn')?.addEventListener('click', () => exitEditor());
    document.getElementById('sve-cancel-btn')?.addEventListener('click', () => exitEditor());
    document.getElementById('sve-discard-draft')?.addEventListener('click', () => {
      try { localStorage.removeItem(draftKey); } catch {}
      savedDraft = null;
      openEditSurveyModal(s, reopenDetail);
    });
    document.getElementById('sve-all-toggle')?.addEventListener('click', () => {
      captureLiveInputs();
      showAllSections = !showAllSections;
      renderEditor();
    });
    host.querySelectorAll('[data-sve-step]').forEach((btn) => {
      btn.addEventListener('click', () => {
        captureLiveInputs();
        activeSectionIdx = Number(btn.dataset.sveStep || 0);
        showAllSections = false;
        renderEditor();
      });
    });

    // Re-render dependent cascading dropdowns & conditional showIf fields when a parent dropdown changes
    const parentIds = new Set();
    const collectShowIfParents = (cond) => {
      if (!cond) return;
      if (cond.fieldId) parentIds.add(cond.fieldId);
      if (Array.isArray(cond.all)) cond.all.forEach(collectShowIfParents);
      if (Array.isArray(cond.any)) cond.any.forEach(collectShowIfParents);
    };
    sections.forEach((sec) => {
      sec.fields.forEach((f) => {
        if (f.dependsOn) parentIds.add(f.dependsOn);
        if (f.showIf) collectShowIfParents(f.showIf);
      });
    });
    host.querySelectorAll('select[data-edit-ans]').forEach((sel) => {
      if (!parentIds.has(sel.dataset.editAns)) return;
      sel.addEventListener('change', () => {
        captureLiveInputs();
        renderEditor();
      });
    });

    document.getElementById('sve-draft-btn')?.addEventListener('click', () => {
      captureLiveInputs();
      savedDraft = {
        ...workingMeta,
        answers: { ...workingAnswers },
        savedAt: new Date().toISOString(),
      };
      try {
        localStorage.setItem(draftKey, JSON.stringify(savedDraft));
        toast('Draft saved locally. Click Save & Submit when ready to push.');
      } catch {
        toast('Could not save draft in browser storage.', true);
      }
      renderEditor();
    });

    document.getElementById('sve-submit-btn')?.addEventListener('click', async () => {
      captureLiveInputs();
      const saveBtn = document.getElementById('sve-submit-btn');
      if (saveBtn) {
        saveBtn.disabled = true;
        saveBtn.textContent = 'Saving...';
      }
      const payload = {
        boreholeName: String(workingMeta.boreholeName || '').trim(),
        province: String(workingMeta.province || '').trim(),
        district: String(workingMeta.district || '').trim(),
        municipality: String(workingMeta.municipality || '').trim(),
        answers: workingAnswers,
      };
      if (workingMeta.latitude !== '') payload.latitude = Number(workingMeta.latitude);
      if (workingMeta.longitude !== '') payload.longitude = Number(workingMeta.longitude);
      if (workingMeta.gpsAccuracy !== '') payload.gpsAccuracy = Number(workingMeta.gpsAccuracy);

      try {
        const res = await api(`/api/surveys/${encodeURIComponent(s.surveyId)}`, {
          method: 'PATCH',
          body: JSON.stringify(payload),
        });
        try { localStorage.removeItem(draftKey); } catch {}
        toast(`${moduleLabel} ${s.surveyId} updated successfully.`);
        await refreshCurrentSurveyViews();
        exitEditor(res.survey || s);
      } catch (err) {
        toast(err.message || 'Could not save changes.', true);
        if (saveBtn) {
          saveBtn.disabled = false;
          saveBtn.textContent = 'Save & Submit';
        }
      }
    });
  };

  renderEditor();
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

function csvCell(v) {
  const s = v === null || v === undefined ? '' : Array.isArray(v) ? v.join(', ') : String(v);
  return `"${s.replace(/"/g, '""')}"`;
}

function xmlEscape(v) {
  const s = v === null || v === undefined ? '' : Array.isArray(v) ? v.join(', ') : String(v);
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, '');
}

const REHAB_EXPORT_SPEC = [
  ['Borehole ID *', (s, a) => s.boreholeId || a.rh_existing_borehole_id || ''],
  ['GPS Latitude', (s) => s.latitude ?? ''],
  ['GPS Longitude', (s) => s.longitude ?? ''],
  ['Survey Done By The Team Member', (s, a) => s.surveyorName || a.rh_technician_name || ''],
  ['On Which Date The Survey Has Been Done', (s, a) => (a.rh_visit_date || s.submittedAt || '').toString().slice(0, 10)],
  ['Borehole Details :: Existing Borehole ID [borehole_reference]', (s, a) => a.borehole_reference || a.rh_existing_borehole_id || s.boreholeId || ''],
  ['Borehole Details :: Country [country]', (s, a) => a.country || a.rh_country || 'Tanzania'],
  ['Borehole Details :: Province [province]', (s, a) => a.province || a.rh_province || s.province || ''],
  ['Borehole Details :: If Other, Specify Province [province_other]', (s, a) => a.province_other || ''],
  ['Borehole Details :: District Municipality [district]', (s, a) => a.district || a.rh_district_municipality || s.district || ''],
  ['Borehole Details :: If Other, Specify District Municipality [district_other]', (s, a) => a.district_other || ''],
  ['Borehole Details :: Local Municipality [local_municipality]', (s, a) => a.local_municipality || a.rh_local_municipality || s.municipality || ''],
  ['Borehole Details :: If Other, Specify Local Municipality [local_municipality_other]', (s, a) => a.local_municipality_other || ''],
  ['Borehole Details :: Village / Locality Name [village]', (s, a) => a.village || a.rh_village_name || ''],
  ['Borehole Details :: Ward Number [ward_no]', (s, a) => a.ward_no || a.rh_ward_number || ''],
  ['Borehole Details :: GPS coordinates (latitude / longitude) [village_gps]', (s, a) => a.village_gps || a.rh_gps_coordinates || ((s.latitude && s.longitude) ? `${s.latitude}, ${s.longitude}` : '')],
  ['Borehole Details :: Previous Pump type [Previous pump_type ]', (s, a) => a['Previous pump_type'] || a.previous_pump_type || a.rh_previous_pump_type || ''],
  ['Borehole Details :: Borehole depth (metres) [borehole_depth]', (s, a) => a.borehole_depth ?? ''],
  ['Borehole Details :: Depth not measured this visit [depth_not_measured]', (s, a) => a.depth_not_measured || a.rh_depth_not_measured || ''],
  ['Borehole Details :: Date of rehabilitation visit [start_date]', (s, a) => a.start_date || a.rh_visit_date || ''],
  ['Borehole Details :: Contractor / agency name [agency_name]', (s, a) => a.agency_name || a.rh_contractor_name || ''],
  ['Borehole Details :: Technician / field staff name [technician_name]', (s, a) => a.technician_name || a.rh_technician_name || s.surveyorName || ''],
  ['Borehole Details :: Technician contact number [technician_contact]', (s, a) => a.technician_contact || a.rh_technician_phone || ''],
  ['Pre-Rehabilitation Assessment :: Operational status prior to rehabilitation [pre_rehab_status]', (s, a) => a.pre_rehab_status || a.rh_pre_operational_status || ''],
  ['Pre-Rehabilitation Assessment :: How long has it been non-functional? [non_functional_duration]', (s, a) => a.non_functional_duration || ''],
  ['Pre-Rehabilitation Assessment :: Technical faults or issues found [technical_faults]', (s, a) => a.technical_faults || a.rh_pre_faults || ''],
  ['Pre-Rehabilitation Assessment :: Colour / appearance of the water (before) [pre_water_appearance]', (s, a) => a.pre_water_appearance || a.rh_pre_water_colour || ''],
  ['Pre-Rehabilitation Assessment :: Odour / smell of the water (before) [pre_water_odour]', (s, a) => a.pre_water_odour || a.rh_pre_water_odour || ''],
  ['Pre-Rehabilitation Assessment :: Is a pre-rehabilitation flow-rate test being done? [pre_flow_test]', (s, a) => a.pre_flow_test || a.rh_pre_flow_test_done || ''],
  ["Pre-Rehabilitation Assessment :: If No — reason the test wasn't done [pre_flow_test_no_reason]", (s, a) => a.pre_flow_test_no_reason || a.rh_pre_flow_test_no_reason || ''],
  ['Pre-Rehabilitation Assessment :: If Yes — method used [pre_flow_method]', (s, a) => a.pre_flow_method || ''],
  ['Pre-Rehabilitation Assessment :: If Bucket method — volume collected (litres) [pre_flow_bucket_volume]', (s, a) => a.pre_flow_bucket_volume ?? ''],
  ['Pre-Rehabilitation Assessment :: If Bucket method — time taken (seconds) [pre_flow_bucket_time]', (s, a) => a.pre_flow_bucket_time ?? ''],
  ['Pre-Rehabilitation Assessment :: Flow rate reading (litres/min) [pre_flow_rate]', (s, a) => a.pre_flow_rate ?? ''],
  ['Pre-Rehabilitation Assessment :: Pump movements counted in 1 minute [pre_pump_movements]', (s, a) => a.pre_pump_movements ?? a.rh_pre_pump_movements_1min ?? ''],
  ['Pre-Rehabilitation Assessment :: Water discharge condition (before) [pre_discharge_condition]', (s, a) => a.pre_discharge_condition || a.rh_pre_water_discharge || ''],
  ['Pre-Rehabilitation Assessment :: Photos of the borehole before rehabilitation [before_rehab_photos]', (s, a) => a.before_rehab_photos || a.rh_pre_photos || ''],
  ['Pre-Rehabilitation Assessment :: pH [pre_water_ph]', (s, a) => a.pre_water_ph ?? ''],
  ['Pre-Rehabilitation Assessment :: ORP (mV) [pre_water_orp]', (s, a) => a.pre_water_orp ?? ''],
  ['Pre-Rehabilitation Assessment :: H₂ (ppb) [pre_water_h2]', (s, a) => a.pre_water_h2 ?? ''],
  ['Pre-Rehabilitation Assessment :: Resistivity (MΩ) [pre_water_resistivity]', (s, a) => a.pre_water_resistivity ?? ''],
  ['Pre-Rehabilitation Assessment :: EC (µS/cm) [pre_water_ec]', (s, a) => a.pre_water_ec ?? ''],
  ['Pre-Rehabilitation Assessment :: TDS (ppm) [pre_water_tds]', (s, a) => a.pre_water_tds ?? ''],
  ['Rehabilitation Activities :: Mechanical parts repaired [mechanical_parts_repaired]', (s, a) => a.mechanical_parts_repaired || a.rh_parts_repaired || ''],
  ['Rehabilitation Activities :: Mechanical parts replaced [mechanical_parts_replaced]', (s, a) => a.mechanical_parts_replaced || a.rh_parts_replaced || ''],
  ['Rehabilitation Activities :: Civil works completed [civil_works]', (s, a) => a.civil_works || a.rh_civil_works || ''],
  ['Rehabilitation Activities :: Are any new components installed? [new_components_installed]', (s, a) => a.new_components_installed || a.rh_new_components_installed || ''],
  ['Rehabilitation Activities :: If Yes — specify the new component(s) [new_components_details]', (s, a) => a.new_components_details || ''],
  ['Rehabilitation Activities :: Duration of rehabilitation work (days) [work_duration_days]', (s, a) => a.work_duration_days ?? a.rh_duration_days ?? ''],
  ['Rehabilitation Activities :: Duration of rehabilitation work (hours) [work_duration_hours]', (s, a) => a.work_duration_hours ?? a.rh_duration_hours ?? ''],
  ['Rehabilitation Activities :: Photos taken during the rehabilitation work [during_rehab_photos]', (s, a) => a.during_rehab_photos || a.rh_during_photos || ''],
  ['Rehabilitation Activities :: Was the area cleared of grass and debris, and the pathway made safe? [site_cleared_safe]', (s, a) => a.site_cleared_safe || a.rh_area_cleared || ''],
  ['Rehabilitation Activities :: If Yes or Partially — photo of the cleared area [cleared_area_photo]', (s, a) => a.cleared_area_photo || ''],
  ["Rehabilitation Activities :: If Partially or No — what's left to do [clearing_remaining_work]", (s, a) => a.clearing_remaining_work || ''],
  ['Post-Rehabilitation Testing :: Colour / appearance of the water (after) [post_water_appearance]', (s, a) => a.post_water_appearance || a.rh_post_water_colour || ''],
  ['Post-Rehabilitation Testing :: Odour / smell of the water (after) [post_water_odour]', (s, a) => a.post_water_odour || a.rh_post_water_odour || ''],
  ['Post-Rehabilitation Testing :: Is a post-rehabilitation flow-rate test being done? [post_flow_test]', (s, a) => a.post_flow_test || a.rh_post_flow_test_done || ''],
  ["Post-Rehabilitation Testing :: If No — reason the test wasn't done [post_flow_test_no_reason]", (s, a) => a.post_flow_test_no_reason || a.rh_post_flow_test_no_reason || ''],
  ['Post-Rehabilitation Testing :: Method used [post_test_method]', (s, a) => a.post_test_method || ''],
  ['Post-Rehabilitation Testing :: If Bucket method — volume collected (litres) [post_flow_bucket_volume]', (s, a) => a.post_flow_bucket_volume ?? ''],
  ['Post-Rehabilitation Testing :: If Bucket method — time taken (seconds) [post_flow_bucket_time]', (s, a) => a.post_flow_bucket_time ?? ''],
  ['Post-Rehabilitation Testing :: Flow rate reading (litres/min) [post_flow_rate]', (s, a) => a.post_flow_rate ?? ''],
  ['Post-Rehabilitation Testing :: Pump movements counted in 1 minute [post_pump_movements]', (s, a) => a.post_pump_movements ?? a.rh_post_pump_movements_1min ?? ''],
  ['Post-Rehabilitation Testing :: Water discharge condition (after) [post_discharge_status]', (s, a) => a.post_discharge_status || a.rh_post_water_discharge || ''],
  ['Post-Rehabilitation Testing :: Is any leakage observed after the repair? [post_repair_leakage]', (s, a) => a.post_repair_leakage || a.rh_post_leakage_observed || ''],
  ['Post-Rehabilitation Testing :: If Yes — where is it coming from? [post_leakage_location]', (s, a) => a.post_leakage_location || ''],
  ['Post-Rehabilitation Testing :: Is the pump operating smoothly, with no unusual noise? [pump_smooth]', (s, a) => a.pump_smooth || a.rh_post_smooth_operation || ''],
  ['Post-Rehabilitation Testing :: If No — what was observed? [pump_noise_details]', (s, a) => a.pump_noise_details || ''],
  ['Post-Rehabilitation Testing :: Functionality status after this visit [post_functionality]', (s, a) => a.post_functionality || a.rh_post_status || ''],
  ['Post-Rehabilitation Testing :: Photos of the borehole after rehabilitation [after_rehab_photos]', (s, a) => a.after_rehab_photos || a.rh_post_photos || ''],
  ['Post-Rehabilitation Testing :: pH [post_water_ph]', (s, a) => a.post_water_ph ?? ''],
  ['Post-Rehabilitation Testing :: ORP (mV) [post_water_orp]', (s, a) => a.post_water_orp ?? ''],
  ['Post-Rehabilitation Testing :: H₂ (ppb) [post_water_h2]', (s, a) => a.post_water_h2 ?? ''],
  ['Post-Rehabilitation Testing :: Resistivity (MΩ) [post_water_resistivity]', (s, a) => a.post_water_resistivity ?? ''],
  ['Post-Rehabilitation Testing :: EC (µS/cm) [post_water_ec]', (s, a) => a.post_water_ec ?? ''],
  ['Post-Rehabilitation Testing :: TDS (ppm) [post_water_tds]', (s, a) => a.post_water_tds ?? ''],
  ['Community Handover & Training :: Has the borehole been officially handed over to the community? [community_handover]', (s, a) => a.community_handover || a.rh_handover_completed || ''],
  ['Community Handover & Training :: If No — reason, and expected follow-up date [handover_pending_reason]', (s, a) => a.handover_pending_reason || ''],
  ['Community Handover & Training :: Expected handover follow-up date [handover_followup_date]', (s, a) => a.handover_followup_date || ''],
  ['Community Handover & Training :: Name of community representative [community_representative]', (s, a) => a.community_representative || a.rh_handover_rep_name || ''],
  ['Community Handover & Training :: Is training being provided on operation and maintenance? [training_provided]', (s, a) => a.training_provided || a.rh_training_provided || ''],
  ['Community Handover & Training :: If Yes — type of training provided [training_types]', (s, a) => a.training_types || ''],
  ['Community Handover & Training :: Is there an existing water committee in the area? [water_committee_exists]', (s, a) => a.water_committee_exists || a.rh_water_committee_exists || ''],
  ['Documentation & Carbon Compliance :: OYU Borehole ID [borehole_serial_number]', (s, a) => a.borehole_serial_number || a.rh_doc_oyu_borehole_id || ''],
  ['Documentation & Carbon Compliance :: OYU Borehole Plate Image [oyu_borehole_plate_image]', (s, a) => a.oyu_borehole_plate_image || a.rh_doc_plate_image || ''],
  ['Documentation & Carbon Compliance :: No of households [no_of_households]', (s, a) => a.no_of_households ?? a.rh_doc_households ?? ''],
  ['Documentation & Carbon Compliance :: Date Fixed [date_fixed]', (s, a) => a.date_fixed || a.rh_doc_date_fixed || ''],
  ['Documentation & Carbon Compliance :: Average family size [average_family_size]', (s, a) => a.average_family_size ?? a.rh_doc_avg_family_size ?? ''],
  ['Documentation & Carbon Compliance :: Community Representative Name [community_rep_name]', (s, a) => a.community_rep_name || a.rh_doc_comm_rep_name || ''],
  ['Documentation & Carbon Compliance :: Community Representative Contact Number [community_rep_contact]', (s, a) => a.community_rep_contact || a.rh_doc_comm_rep_phone || ''],
  ['Documentation & Carbon Compliance :: Community Representative Signature [community_rep_signature]', (s, a) => a.community_rep_signature || a.rh_doc_comm_rep_signature || ''],
  ['Documentation & Carbon Compliance :: Capacity [community_rep_capacity]', (s, a) => a.community_rep_capacity || a.rh_doc_capacity || ''],
  ['Documentation & Carbon Compliance :: Complete Address [complete_address]', (s, a) => a.complete_address || a.rh_doc_complete_address || ''],
  ['Documentation & Carbon Compliance :: Province [doc_province]', (s, a) => a.doc_province || a.rh_doc_province || ''],
  ['Documentation & Carbon Compliance :: If Other, Specify Province [doc_province_other]', (s, a) => a.doc_province_other || ''],
  ['Documentation & Carbon Compliance :: Municipality [doc_municipality]', (s, a) => a.doc_municipality || a.rh_doc_municipality || ''],
  ['Documentation & Carbon Compliance :: If Other, Specify Municipality [doc_municipality_other]', (s, a) => a.doc_municipality_other || ''],
  ['Documentation & Carbon Compliance :: District [doc_district]', (s, a) => a.doc_district || a.rh_doc_district || ''],
  ['Documentation & Carbon Compliance :: If Other, Specify District [doc_district_other]', (s, a) => a.doc_district_other || ''],
  ['Documentation & Carbon Compliance :: Region [doc_region]', (s, a) => a.doc_region || a.rh_doc_region || ''],
  ['Documentation & Carbon Compliance :: If Other, Specify Region [doc_region_other]', (s, a) => a.doc_region_other || ''],
  ['Documentation & Carbon Compliance :: Ward No [doc_ward_no]', (s, a) => a.doc_ward_no || a.rh_doc_ward_no || ''],
  ['Documentation & Carbon Compliance :: If Other, Specify Ward No [doc_ward_no_other]', (s, a) => a.doc_ward_no_other || ''],
  ['Documentation & Carbon Compliance :: Spares Used [spares_used]', (s, a) => a.spares_used || ''],
  ['Documentation & Carbon Compliance :: Organisation that dug this borehole [org_dug_borehole]', (s, a) => a.org_dug_borehole || a.rh_doc_dug_by_org || ''],
  ['Documentation & Carbon Compliance :: The year this borehole was dug [year_borehole_dug]', (s, a) => a.year_borehole_dug ?? a.rh_doc_dug_year ?? ''],
  ['Documentation & Carbon Compliance :: When did this borehole stop working? [date_borehole_stopped_working]', (s, a) => a.date_borehole_stopped_working || a.rh_doc_stopped_working_date || ''],
  ['Documentation & Carbon Compliance :: Organisation Representative Name [org_rep_name]', (s, a) => a.org_rep_name || a.rh_doc_org_rep_name || ''],
  ['Documentation & Carbon Compliance :: Organisation Representative Contact Details [org_rep_contact]', (s, a) => a.org_rep_contact || a.rh_doc_org_rep_contact || ''],
  ['Documentation & Carbon Compliance :: Organisation Representative Signature [org_rep_signature]', (s, a) => a.org_rep_signature || a.rh_doc_org_rep_signature || ''],
  ['Documentation & Carbon Compliance :: Field Member Name [field_member_name]', (s, a) => a.field_member_name || a.rh_doc_field_member_name || s.surveyorName || ''],
  ['Documentation & Carbon Compliance :: Field Member Signature [field_member_signature]', (s, a) => a.field_member_signature || a.rh_doc_field_member_signature || ''],
  ['Documentation & Carbon Compliance :: Field Member Contact Number [field_member_contact]', (s, a) => a.field_member_contact || a.rh_doc_field_member_phone || ''],
  ['Documentation & Carbon Compliance :: Date [date_completed]', (s, a) => a.date_completed || a.rh_doc_agreement_date || ''],
  ['Documentation & Carbon Compliance :: I confirm that I have read and agree to the Community Borehole Rehabilitation Agreement Receipt [agreement_receipt_confirmed]', (s, a) => a.agreement_receipt_confirmed ?? a.rh_doc_agreement_consent ?? ''],
];

function formatExportCell(val) {
  if (val === null || val === undefined) return '';
  if (Array.isArray(val)) return val.join(', ');
  if (typeof val === 'boolean') return val ? 'Yes' : 'No';
  return String(val);
}

function findPhotoUrlFallback(s, ans, fieldId, hintWord) {
  const direct = ans[fieldId];
  if (direct && (Array.isArray(direct) ? direct.length : String(direct).trim())) return direct;
  if (!Array.isArray(s.photos)) return '';
  const fLow = String(fieldId || '').toLowerCase();
  const hLow = String(hintWord || '').toLowerCase();
  const matched = s.photos
    .filter((p) => {
      const ph = `${p?.fieldId || ''} ${p?.fileName || ''}`.toLowerCase();
      return p?.url && (ph.includes(fLow) || (hLow && ph.includes(hLow)));
    })
    .map((p) => p.url);
  return matched.join('\n');
}

const BASELINE_EXPORT_SPEC = [
  ['Borehole ID *', (s) => s.boreholeId || ''],
  ['GPS Latitude', (s) => s.latitude ?? ''],
  ['GPS Longitude', (s) => s.longitude ?? ''],
  ['Survey Done By The Team Member', (s) => s.surveyorName || ''],
  ['On Which Date The Survey Has Been Done', (s, a) => (a.survey_date || a.q32_survey_date || s.submittedAt || '').toString().slice(0, 10)],
  ['Household Baseline Survey :: Date of Survey [survey_date]', (s, a) => a.survey_date || a.q32_survey_date || (s.submittedAt || '').toString().slice(0, 10)],
  ['Household Baseline Survey :: Respondent Name [respondent_name]', (s, a) => a.respondent_name || a.q33_respondent_name || ''],
  ['Household Baseline Survey :: Gender [gender]', (s, a) => a.gender || a.q34_gender || ''],
  ['Household Baseline Survey :: Contact Number [contact_number]', (s, a) => a.contact_number || a.q35_contact_number || ''],
  ['Household Baseline Survey :: Type of Community [community_type]', (s, a) => a.community_type || a.q37_community_type || ''],
  ['Household Baseline Survey :: Number of Household Members [household_members]', (s, a) => a.household_members ?? a.q38_household_members ?? ''],
  ['Household Baseline Survey :: National ID [national_id]', (s, a) => a.national_id || a.q_national_id || ''],
  ['Household Baseline Survey :: National ID Image [national_id_image]', (s, a) => findPhotoUrlFallback(s, a, 'national_id_image', 'national') || findPhotoUrlFallback(s, a, 'national_id_photo', 'national_id')],
  ['Household Baseline Survey :: Country [country]', (s, a) => a.country || 'Tanzania'],
  ['Household Baseline Survey :: Province [province]', (s, a) => a.province || s.province || s.region || ''],
  ['Household Baseline Survey :: District Municipality [district_municipality]', (s, a) => a.district_municipality || a.district || s.district || ''],
  ['Household Baseline Survey :: Local Municipality [local_municipality]', (s, a) => a.local_municipality || s.municipality || s.localCouncil || ''],
  ['Household Baseline Survey :: Village / Locality Name [village]', (s, a) => a.village || s.village || s.boreholeName || ''],
  ['Household Baseline Survey :: Ward Number [ward_no]', (s, a) => a.ward_no || s.wardNo || ''],
  ['Household Baseline Survey :: What is the nearby primary drinking water source for the household? [primary_drinking_source]', (s, a) => a.primary_drinking_source || a.q39_primary_water_source || ''],
  ['Household Baseline Survey :: Since how many months has the borehole been non-functional? [months_non_functional]', (s, a) => a.months_non_functional ?? a.q40_non_func_months ?? ''],
  ['Household Baseline Survey :: Time taken to fetch water (minutes/day) [time_to_fetch_water]', (s, a) => a.time_to_fetch_water ?? a.q41_fetch_time_hrs ?? ''],
  ['Household Baseline Survey :: What is the distance to the water source (meters)? [distance_to_source]', (s, a) => a.distance_to_source ?? a.q42_distance_km ?? ''],
  ['Household Baseline Survey :: Who mostly fetches water in the family? [who_fetches_water]', (s, a) => a.who_fetches_water || a.q43_who_fetches || ''],
  ['Household Baseline Survey :: Frequency of fetching water (times/day) [fetching_frequency]', (s, a) => a.fetching_frequency ?? a.q44_fetch_frequency ?? ''],
  ['Household Baseline Survey :: Water consumption (litres/day) [water_consumption_daily]', (s, a) => a.water_consumption_daily ?? a.q45_water_consumption_lpd ?? ''],
  ['Household Baseline Survey :: Do you boil water for drinking? [boil_drinking_water]', (s, a) => a.boil_drinking_water || a.q46_boils_water || ''],
  ['Household Baseline Survey :: Mention the type of stove/device used for boiling water [stove_type_boiling]', (s, a) => a.stove_type_boiling || a.q47_stove_type || ''],
  ['Household Baseline Survey :: Time spent boiling water (minutes/day) [time_spent_boiling]', (s, a) => a.time_spent_boiling ?? a.q48_boiling_time_mins ?? ''],
  ['Household Baseline Survey :: Water boiled (litres/day) [water_boiled_quantity]', (s, a) => a.water_boiled_quantity ?? a.q49_water_boiled_lpd ?? ''],
  ['Household Baseline Survey :: Fuel type used in the stove [fuel_type_boiling]', (s, a) => a.fuel_type_boiling || a.q50_fuel_type || ''],
  ['Household Baseline Survey :: Fuel quantity/day (kg) [fuel_quantity_daily]', (s, a) => a.fuel_quantity_daily ?? a.q51_fuel_qty_kg ?? ''],
  ['Household Baseline Survey :: What is the daily fuel cost? [daily_fuel_cost]', (s, a) => a.daily_fuel_cost ?? a.q52_daily_fuel_cost ?? ''],
  ['Household Baseline Survey :: Any illness due to water in the family? [illness_water_family]', (s, a) => a.illness_water_family || a.q53_water_illness || ''],
  ['Household Baseline Survey :: Who mostly gets affected? [who_gets_affected]', (s, a) => a.who_gets_affected || a.q54_affected_members || ''],
  ['Household Baseline Survey :: Common illnesses [common_illnesses]', (s, a) => a.common_illnesses || a.q55_common_illnesses || ''],
  ['Household Baseline Survey :: Issues faced due to boiling [boiling_issues_faced]', (s, a) => a.boiling_issues_faced || a.q56_boiling_issues || ''],
  ['Household Baseline Survey :: Any extra medical expenses due to illness? [extra_medical_expenses]', (s, a) => a.extra_medical_expenses || a.q57_extra_medical_cost || ''],
  ['Household Baseline Survey :: Upload stove image [upload_stove_image]', (s, a) => findPhotoUrlFallback(s, a, 'upload_stove_image', 'stove') || findPhotoUrlFallback(s, a, 'q58_stove_photo', 'stove')],
  ['Household Baseline Survey :: Upload photo of beneficiary [upload_beneficiary_photo]', (s, a) => findPhotoUrlFallback(s, a, 'upload_beneficiary_photo', 'beneficiary') || findPhotoUrlFallback(s, a, 'q59_beneficiary_photo', 'beneficiary')],
  ['Household Baseline Survey :: Beneficiary Consent Declaration [beneficiary_consent]', (s, a) => a.beneficiary_consent ?? a.q60_beneficiary_consent ?? ''],
  ['Household Baseline Survey :: Name of Beneficiary [beneficiary_name]', (s, a) => a.beneficiary_name || a.respondent_name || a.q33_respondent_name || ''],
  ['Household Baseline Survey :: Signature of Beneficiary [beneficiary_signature]', (s, a) => a.beneficiary_signature || a.q60_beneficiary_signature || ''],
  ['Community Representative Survey :: Name [rep_name]', (s, a) => a.rep_name || a.cr59_name || ''],
  ['Community Representative Survey :: Role [rep_role]', (s, a) => a.rep_role || a.cr60_role || ''],
  ['Community Representative Survey :: Is the borehole functional? [is_borehole_functional]', (s, a) => a.is_borehole_functional || a.cr61_functional || ''],
  ['Community Representative Survey :: Reason for breakdown of borehole [breakdown_reason]', (s, a) => a.breakdown_reason || a.cr62_breakdown_reason || ''],
  ['Community Representative Survey :: Is the borehole used for drinking? [used_for_drinking]', (s, a) => a.used_for_drinking || a.cr63_used_for_drinking || ''],
  ['Community Representative Survey :: Total number of households using the borehole [households_using_borehole]', (s, a) => a.households_using_borehole ?? a.cr64_hh_dependency ?? ''],
  ['Community Representative Survey :: Who is mainly responsible for water collection? [mainly_responsible_collection]', (s, a) => a.mainly_responsible_collection || a.cr65_water_collection_resp || ''],
  ['Community Representative Survey :: Any alternative water source nearby? [alternative_water_source]', (s, a) => a.alternative_water_source || a.cr66_alt_source_nearby || ''],
  ['Community Representative Survey :: Do people boil water before consuming it? [boil_water_practice]', (s, a) => a.boil_water_practice || a.cr67_boiling_practice || ''],
  ['Community Representative Survey :: Commonly used fuel for boiling water [commonly_used_fuel]', (s, a) => a.commonly_used_fuel || a.cr68_common_fuel || ''],
  ['Community Representative Survey :: Is illness from unsafe water consumption common in the area? [illness_common_unsafe_water]', (s, a) => a.illness_common_unsafe_water || a.cr69_illness_common || ''],
  ['Community Representative Survey :: Total time to collect water daily (minutes) [total_time_collect_daily]', (s, a) => a.total_time_collect_daily ?? a.cr70_collect_time_mins ?? ''],
  ['Community Representative Survey :: Does any water committee exist for borehole maintenance? [water_committee_exists]', (s, a) => a.water_committee_exists || a.cr71_water_committee || ''],
  ['Community Representative Survey :: Is any maintenance fee collected? [maintenance_fee_collected]', (s, a) => a.maintenance_fee_collected || a.cr72_maintenance_fee || ''],
  ['Community Representative Survey :: Do you agree to rehabilitation of the borehole? [agree_rehabilitation]', (s, a) => a.agree_rehabilitation || a.cr73_agree_rehab || ''],
  ['Community Representative Survey :: Can you give consent for the carbon project? [consent_carbon_project]', (s, a) => a.consent_carbon_project || a.cr74_carbon_consent || ''],
  ['Community Representative Survey :: Community Representative Agreement Details [agreement_details]', (s, a) => a.agreement_details || a.cr75_agreement_details || ''],
  ['Community Representative Survey :: Community Representative Signature [rep_signature]', (s, a) => a.rep_signature || a.cr75_agreement_signature || ''],
];

function buildExportTable(surveys) {
  const allRehab = surveys.length > 0 && surveys.every((s) => String(s.surveyType || '').toUpperCase() === 'REHAB');
  if (allRehab) {
    const headers = REHAB_EXPORT_SPEC.map(([h]) => h);
    const rows = surveys.map((s) => {
      const ans = s.answers && typeof s.answers === 'object' ? s.answers : {};
      return REHAB_EXPORT_SPEC.map(([, getter]) => formatExportCell(getter(s, ans)));
    });
    return { headers, rows };
  }

  const allBaseline = surveys.length > 0 && surveys.every((s) => String(s.surveyType || '').toUpperCase() === 'BASELINE');
  if (allBaseline) {
    const headers = BASELINE_EXPORT_SPEC.map(([h]) => h);
    const rows = surveys.map((s) => {
      const ans = s.answers && typeof s.answers === 'object' ? s.answers : {};
      return BASELINE_EXPORT_SPEC.map(([, getter]) => formatExportCell(getter(s, ans)));
    });
    return { headers, rows };
  }

  const answerKeys = new Set();
  for (const s of surveys) {
    const ans = s.answers && typeof s.answers === 'object' ? s.answers : {};
    Object.keys(ans).forEach((k) => answerKeys.add(k));
  }
  const sortedAnsKeys = Array.from(answerKeys).sort();
  const headers = [
    'Survey ID', 'Borehole ID', 'Survey Type', 'Surveyor', 'Region', 'District', 'Local Council',
    'Latitude', 'Longitude', 'GPS Accuracy (m)', 'Distance (m)',
    'Sync Status', 'Approval Status', 'Submitted At', 'Photo Count', 'Photo Links',
    ...sortedAnsKeys,
  ];
  const rows = surveys.map((s) => {
    const ans = s.answers && typeof s.answers === 'object' ? s.answers : {};
    const photoLinks = Array.isArray(s.photos)
      ? s.photos.map((p) => p.url || p.onedrivePath || '').filter(Boolean).join('\n')
      : '';
    return [
      s.surveyId || '',
      s.boreholeId || '',
      s.surveyType || '',
      s.surveyorName || '',
      s.province || '',
      s.district || '',
      s.municipality || '',
      s.latitude ?? '',
      s.longitude ?? '',
      s.gpsAccuracy ?? '',
      s.distanceMeters ?? '',
      s.syncStatus || '',
      s.approvalStatus || 'pending',
      s.submittedAt || '',
      s.photoCount ?? (Array.isArray(s.photos) ? s.photos.length : 0),
      photoLinks,
      ...sortedAnsKeys.map((k) => formatExportCell(ans[k])),
    ];
  });
  return { headers, rows };
}

function triggerClientExportDownload(surveys, format, typeFilter, surveyorLabel) {
  const { headers, rows } = buildExportTable(surveys);
  const stamp = new Date().toISOString().slice(0, 10);
  const typeSlug = (typeFilter || 'all').toLowerCase().replace(/[^a-z0-9]+/g, '_');
  const survSlug = (surveyorLabel || 'all_surveyors').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 32) || 'all';
  const isExcel = format === 'excel' || format === 'xls' || format === 'xlsx';

  let blob;
  let filename;
  if (isExcel) {
    const sheetName = xmlEscape(typeFilter ? `${typeFilter} Surveys` : 'All Surveys').slice(0, 31);
    const headerRow = `<Row>${headers.map((h) => `<Cell ss:StyleID="hdr"><Data ss:Type="String">${xmlEscape(h)}</Data></Cell>`).join('')}</Row>`;
    const dataRows = rows.map((r) => `<Row>${r.map((v) => `<Cell><Data ss:Type="String">${xmlEscape(v)}</Data></Cell>`).join('')}</Row>`).join('\n');
    const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<?mso-application progid="Excel.Sheet"?>\n<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">\n<Styles><Style ss:ID="hdr"><Font ss:Bold="1"/><Interior ss:Color="#E6F4F1" ss:Pattern="Solid"/></Style></Styles>\n<Worksheet ss:Name="${sheetName}"><Table>\n${headerRow}\n${dataRows}\n</Table></Worksheet></Workbook>`;
    blob = new Blob([xml], { type: 'application/vnd.ms-excel;charset=utf-8;' });
    filename = `aqwa_tanzania_${typeSlug}_${survSlug}_${stamp}.xls`;
  } else {
    const csvLines = [headers.map(csvCell).join(',')];
    for (const r of rows) csvLines.push(r.map(csvCell).join(','));
    blob = new Blob(['\uFEFF' + csvLines.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
    filename = `aqwa_tanzania_${typeSlug}_${survSlug}_${stamp}.csv`;
  }

  const objUrl = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = objUrl;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(objUrl), 2500);
}

async function openDownloadExportModal(defaultFormat = 'csv') {
  const modal = document.getElementById('quick-modal');
  const titleEl = document.getElementById('quick-modal-title');
  const bodyEl = document.getElementById('quick-modal-body');
  if (!modal || !titleEl || !bodyEl) return;

  titleEl.textContent = 'Download Survey Data';
  bodyEl.innerHTML = '<div class="muted" style="padding:18px 0;text-align:center;">Loading surveys and surveyors...</div>';
  modal.classList.remove('hidden');

  let allSurveys = [];
  try {
    const res = await api('/api/surveys');
    allSurveys = Array.isArray(res.surveys) ? res.surveys : [];
  } catch (err) {
    allSurveys = Array.isArray(state.surveys) ? state.surveys : [];
    if (!allSurveys.length) {
      bodyEl.innerHTML = `<div class="muted" style="padding:18px 0;color:var(--danger);">Failed to load surveys: ${esc(err.message)}</div>`;
      return;
    }
  }

  // Build unique surveyor options from users + actual submitted surveys
  const surveyorMap = new Map();
  (state.users || [])
    .filter((u) => u.role === 'surveyor')
    .forEach((u) => {
      const name = String(u.fullName || u.username || '').trim();
      const id = String(u.id || name).trim();
      if (name) surveyorMap.set(name.toLowerCase(), { id, name });
    });
  for (const s of allSurveys) {
    const name = String(s.surveyorName || '').trim();
    const id = String(s.surveyorId || name).trim();
    if (name && !surveyorMap.has(name.toLowerCase())) {
      surveyorMap.set(name.toLowerCase(), { id, name });
    }
  }
  const surveyors = Array.from(surveyorMap.values()).sort((a, b) => a.name.localeCompare(b.name));

  // Prefill from current Surveys page filters if set
  const preType = document.getElementById('srv-type')?.value || '';
  const preSurvId = document.getElementById('srv-surveyor')?.value || '';
  const preSurvMatch = surveyors.find((u) => u.id === preSurvId || u.name === preSurvId);
  const preSurvKey = preSurvMatch ? preSurvMatch.id : '';

  bodyEl.innerHTML = `
    <form id="export-filter-form" style="display:flex;flex-direction:column;gap:14px;">
      <p class="small muted" style="margin:0;">
        Choose which surveys to include in your export file.
      </p>
      <label class="field">
        <span>Survey Type</span>
        <select id="exp-type">
          <option value="" ${preType === '' ? 'selected' : ''}>All Types (Recce, Baseline &amp; Rehab)</option>
          <option value="RECCE" ${preType === 'RECCE' ? 'selected' : ''}>Recce</option>
          <option value="BASELINE" ${preType === 'BASELINE' ? 'selected' : ''}>Baseline</option>
          <option value="REHAB" ${preType === 'REHAB' ? 'selected' : ''}>Rehab</option>
        </select>
      </label>
      <label class="field">
        <span>Surveyor</span>
        <select id="exp-surveyor">
          <option value="">All Surveyors</option>
          ${surveyors.map((u) => `<option value="${esc(u.id)}" data-name="${esc(u.name)}" ${u.id === preSurvKey ? 'selected' : ''}>${esc(u.name)}</option>`).join('')}
        </select>
      </label>
      <label class="field">
        <span>File Format</span>
        <select id="exp-format">
          <option value="csv" ${defaultFormat === 'csv' ? 'selected' : ''}>CSV (.csv)</option>
          <option value="excel" ${defaultFormat === 'excel' ? 'selected' : ''}>Excel (.xls)</option>
        </select>
      </label>
      <div id="exp-match-count" style="background:#f8fafc;border:1px solid var(--border);border-radius:10px;padding:10px 12px;font-size:0.84rem;font-weight:600;color:var(--text);"></div>
      <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:4px;">
        <button type="button" class="btn btn-ghost btn-sm" data-close-modal="quick-modal">Cancel</button>
        <button type="submit" id="exp-submit-btn" class="btn btn-primary btn-sm">Download</button>
      </div>
    </form>
  `;

  const typeSel = document.getElementById('exp-type');
  const survSel = document.getElementById('exp-surveyor');
  const fmtSel = document.getElementById('exp-format');
  const countEl = document.getElementById('exp-match-count');
  const submitBtn = document.getElementById('exp-submit-btn');

  function getFiltered() {
    const t = typeSel.value;
    const sId = survSel.value;
    const sOpt = survSel.selectedOptions[0];
    const sName = sOpt ? (sOpt.dataset.name || sOpt.textContent || '').trim().toLowerCase() : '';
    return allSurveys.filter((s) => {
      if (t && String(s.surveyType || '').toUpperCase() !== t) return false;
      if (sId) {
        const matchId = s.surveyorId && String(s.surveyorId) === sId;
        const matchName = sName && String(s.surveyorName || '').trim().toLowerCase() === sName;
        if (!matchId && !matchName) return false;
      }
      return true;
    });
  }

  function updateCount() {
    const matched = getFiltered();
    const n = matched.length;
    countEl.textContent = n === 0
      ? 'No surveys match the selected filters.'
      : `${n} survey${n === 1 ? '' : 's'} ready to download`;
    countEl.style.color = n === 0 ? 'var(--danger, #dc2626)' : 'var(--text)';
    submitBtn.disabled = n === 0;
  }

  typeSel.addEventListener('change', updateCount);
  survSel.addEventListener('change', updateCount);
  updateCount();

  document.getElementById('export-filter-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const format = fmtSel.value || 'csv';
    const typeVal = typeSel.value;
    const survVal = survSel.value;
    const survOpt = survSel.selectedOptions[0];
    const survName = survVal && survOpt ? (survOpt.dataset.name || survOpt.textContent || '').trim() : '';
    const matched = getFiltered();
    if (!matched.length) {
      toast('No surveys match the selected filters.', true);
      return;
    }

    if (isAppsScriptMode()) {
      triggerClientExportDownload(matched, format, typeVal, survName);
    } else {
      const qs = new URLSearchParams();
      if (typeVal) qs.set('type', typeVal);
      if (survVal) qs.set('surveyorId', survVal);
      qs.set('format', format);
      qs.set('token', state.token);
      const url = apiUrl(`/api/surveys/export?${qs.toString()}`);
      const a = document.createElement('a');
      a.href = url;
      a.download = '';
      document.body.appendChild(a);
      a.click();
      a.remove();
    }

    modal.classList.add('hidden');
    const descParts = [typeVal || 'ALL'];
    if (survName) descParts.push(survName);
    toast(`Downloaded ${matched.length} ${descParts.join(' · ')} survey${matched.length === 1 ? '' : 's'} as ${format.toUpperCase()}.`);
  });
}

async function downloadExport(format) {
  return openDownloadExportModal(format);
}

// ----- Dynamic Form Builder -----
const FORM_FALLBACK_ASSETS = {
  RECCE: { file: 'assets/forms/recce_v2.json', title: 'Borehole Recce Survey Form', baseVersion: 2 },
  BASELINE: { file: 'assets/forms/baseline_v2.json', title: 'Household Baseline Survey Form', baseVersion: 2 },
  REHAB: { file: 'assets/forms/rehab_v1.json', title: 'Borehole Rehabilitation Survey Form', baseVersion: 1 },
};

async function loadFormBuilder() {
  const type = state.builderType || 'RECCE';
  const badge = document.getElementById('builder-version-badge');
  const histEl = document.getElementById('builder-history');
  const listEl = document.getElementById('builder-fields-list');
  if (listEl) listEl.innerHTML = '<div class="muted small" style="padding:18px;text-align:center;">Loading form schema...</div>';

  let serverForms = [];
  try {
    const res = await api(`/api/forms?history=true&type=${encodeURIComponent(type)}`);
    serverForms = Array.isArray(res.forms) ? res.forms : [];
  } catch (err) {
    toast(err.message || 'Could not reach server forms API.', true);
  }

  state.formsHistory = serverForms;
  const active = serverForms.find((f) => f.isActive) || serverForms[0];

  if (active && Array.isArray(active.fields) && active.fields.length) {
    state.builderTitle = active.title || `${type} Survey Form`;
    state.builderFields = JSON.parse(JSON.stringify(active.fields));
    if (badge) badge.textContent = `Active: v${active.version}`;
    if (histEl) {
      histEl.innerHTML = serverForms
        .map(
          (f) => `<div class="list-item">
            <div><strong>v${f.version}</strong> — ${esc(f.title)} <span class="muted">(${f.fields.length} fields)</span> ${f.isActive ? '<span class="pill pill-success">Active</span>' : ''}</div>
            <div class="muted">${esc(f.publishedBy || 'System')} · ${esc(String(f.createdAt || '').slice(0, 16).replace('T', ' '))}</div>
          </div>`
        )
        .join('');
    }
  } else {
    // Load the exact bundled mobile form schema so admins can edit all real questions immediately.
    const meta = FORM_FALLBACK_ASSETS[type] || FORM_FALLBACK_ASSETS.RECCE;
    try {
      const resp = await fetch(`${meta.file}?v=20261230c`);
      const fields = await resp.json();
      state.builderTitle = meta.title;
      state.builderFields = Array.isArray(fields) ? fields : [];
      if (badge) badge.textContent = `Default: v${meta.baseVersion} (${state.builderFields.length} fields)`;
      if (histEl) {
        histEl.innerHTML = `<div class="list-item">
          <div><strong>Default Mobile Schema (v${meta.baseVersion})</strong> — ${esc(meta.title)} <span class="muted">(${state.builderFields.length} fields)</span> <span class="pill pill-info">Ready to Publish</span></div>
          <div class="muted">Edit any question below and click <strong>Publish Version</strong> to push updates to all mobile apps.</div>
        </div>`;
      }
    } catch {
      state.builderTitle = meta.title;
      state.builderFields = [];
      if (badge) badge.textContent = 'Empty';
      if (histEl) histEl.innerHTML = '<div class="muted small" style="padding:12px;">No saved versions yet.</div>';
    }
  }

  renderBuilderFields();
}

function isFormBuilderUnlocked() {
  return Boolean(state.formEditToken && Date.now() < state.formEditExpiresAt);
}

function updateFormBuilderLockUI() {
  const unlocked = isFormBuilderUnlocked();
  const banner = document.getElementById('fb-lock-banner');
  const title = document.getElementById('fb-lock-title');
  const sub = document.getElementById('fb-lock-sub');
  const unlockBtn = document.getElementById('fb-unlock-btn');
  const lockBtn = document.getElementById('fb-lock-btn');
  const addBtn = document.getElementById('builder-add-field');
  const pubBtn = document.getElementById('builder-publish-btn');

  if (banner) {
    banner.classList.toggle('is-locked', !unlocked);
    banner.classList.toggle('is-unlocked', unlocked);
  }
  if (title) title.textContent = unlocked ? 'Editing Unlocked' : 'View-Only Mode (Protected)';
  if (sub) {
    sub.textContent = unlocked
      ? 'You can edit questions and publish new Recce, Baseline, and Rehab versions. Click Lock Now when finished.'
      : 'Everyone can view Recce, Baseline, and Rehab forms. Enter your dashboard password to edit or publish changes.';
  }
  unlockBtn?.classList.toggle('hidden', unlocked);
  lockBtn?.classList.toggle('hidden', !unlocked);
  if (addBtn) addBtn.disabled = !unlocked;
  if (pubBtn) pubBtn.disabled = !unlocked;
}

const ADMIN_PROTECTED_SECTIONS = ['analytics', 'targets', 'admins', 'notifications', 'audit-logs', 'updates'];

function syncAdminLockBanners() {
  const unlocked = isFormBuilderUnlocked();
  ADMIN_PROTECTED_SECTIONS.forEach((secId) => {
    const host = document.getElementById(`section-${secId}`);
    if (!host) return;
    host.classList.toggle('admin-locked-view', !unlocked);
    let banner = host.querySelector('.admin-sec-lock-banner');
    if (!banner) {
      banner = document.createElement('div');
      banner.className = 'fb-lock-banner admin-sec-lock-banner';
      banner.innerHTML = `
        <div class="fb-lock-info">
          <div class="fb-lock-title"></div>
          <div class="fb-lock-sub"></div>
        </div>
        <div class="fb-lock-actions">
          <button type="button" class="btn btn-primary btn-sm admin-sec-unlock-btn">Unlock Editing</button>
          <button type="button" class="btn btn-outline btn-sm admin-sec-lock-btn hidden">Lock Now</button>
        </div>`;
      banner.querySelector('.admin-sec-unlock-btn')?.addEventListener('click', () => {
        document.getElementById('fb-unlock-btn')?.click();
      });
      banner.querySelector('.admin-sec-lock-btn')?.addEventListener('click', () => lockFormBuilder(true));
      host.prepend(banner);
    }
    banner.classList.toggle('is-locked', !unlocked);
    banner.classList.toggle('is-unlocked', unlocked);
    const titleEl = banner.querySelector('.fb-lock-title');
    const subEl = banner.querySelector('.fb-lock-sub');
    if (titleEl) titleEl.textContent = unlocked ? 'Editing Unlocked' : 'View-Only Mode (Protected)';
    if (subEl) {
      subEl.textContent = unlocked
        ? 'All Administration modules are unlocked for editing (30 minutes). Click Lock Now when finished.'
        : 'Everyone can view this module. Enter your dashboard password to edit, add, delete, or change settings.';
    }
    banner.querySelector('.admin-sec-unlock-btn')?.classList.toggle('hidden', unlocked);
    banner.querySelector('.admin-sec-lock-btn')?.classList.toggle('hidden', !unlocked);
  });
}

// Intercept mutating actions inside Administration modules while in View-Only Mode
function bindAdminLockGuard() {
  if (bindAdminLockGuard._bound) return;
  bindAdminLockGuard._bound = true;

  const isMutatingTarget = (el) => {
    if (!el || el.closest('.admin-sec-lock-banner') || el.closest('#form-unlock-modal')) return false;
    // Always allow read-only / viewing controls
    if (el.matches('a[download], [download], #tgt-refresh-btn, #an-refresh-btn, #audit-refresh-btn, #adm-refresh-btn, #notif-refresh-btn, #upd-refresh-btn')) return false;
    if (el.hasAttribute('data-tgt-delete') || el.hasAttribute('data-tgt-edit') || el.hasAttribute('data-delete-id') || el.hasAttribute('data-del-id') || el.hasAttribute('data-remove-id')) return true;
    if (el.matches('button[type="submit"], #tgt-save-btn, #adm-add-btn, #admin-add-btn, #notif-clear-all, #notif-mark-all-read, #an-save-targets-btn')) return true;
    const txt = String(el.textContent || '').trim().toLowerCase();
    const isBtn = el.tagName === 'BUTTON' || (el.tagName === 'A' && el.classList.contains('btn'));
    if (!isBtn) return false;
    if (/(refresh|export|download|cancel|close|filter|prev|next|unlock|lock now|view)/.test(txt)) return false;
    return /^(save|delete|remove|edit|set target|add |create |send|publish|clear all|mark all|broadcast|reset|disable|enable|approve|reject)/.test(txt);
  };

  document.addEventListener('click', (ev) => {
    if (isFormBuilderUnlocked()) return;
    const sec = ev.target?.closest?.(ADMIN_PROTECTED_SECTIONS.map((s) => `#section-${s}`).join(','));
    if (!sec) return;
    const btn = ev.target.closest('button, a.btn');
    if (!btn || !isMutatingTarget(btn)) return;
    ev.preventDefault();
    ev.stopImmediatePropagation();
    toast('View-Only Mode: Enter your dashboard password to make changes.', true);
    document.getElementById('fb-unlock-btn')?.click();
  }, true);

  document.addEventListener('submit', (ev) => {
    if (isFormBuilderUnlocked()) return;
    const sec = ev.target?.closest?.(ADMIN_PROTECTED_SECTIONS.map((s) => `#section-${s}`).join(','));
    if (!sec) return;
    ev.preventDefault();
    ev.stopImmediatePropagation();
    toast('View-Only Mode: Enter your dashboard password to save changes.', true);
    document.getElementById('fb-unlock-btn')?.click();
  }, true);
}
bindAdminLockGuard();

function lockFormBuilder(showToast = false) {
  state.formEditToken = '';
  state.formEditExpiresAt = 0;
  updateFormBuilderLockUI();
  syncAdminLockBanners();
  renderBuilderFields();
  if (showToast) toast('Administration modules locked back to View-Only mode.');
}

function renderBuilderFields() {
  updateFormBuilderLockUI();
  const unlocked = isFormBuilderUnlocked();
  const dis = unlocked ? '' : 'disabled';
  const types = ['section', 'readonly', 'text', 'textarea', 'number', 'date', 'dropdown', 'multiselect', 'photo', 'signature', 'consent'];
  const container = document.getElementById('builder-fields-list');
  if (!container) return;
  if (!state.builderFields.length) {
    container.innerHTML = '<div class="muted small" style="padding:24px;text-align:center;">No questions yet. Unlock editing and click <strong>Add Question</strong> to start building this form.</div>';
    return;
  }
  container.innerHTML = state.builderFields
    .map((f, idx) => {
      const showOpts = f.type === 'dropdown' || f.type === 'multiselect';
      const showPhoto = f.type === 'photo';
      const hasComplexRule = f.showIf && (Array.isArray(f.showIf.all) || Array.isArray(f.showIf.any));
      const hasCascade = Boolean(f.dependsOn && f.optionsMap);
      return `<div class="builder-item${unlocked ? '' : ' is-locked'}" data-idx="${idx}">
        <div>
          <div class="builder-grid">
            <input type="text" data-k="label" value="${esc(f.label || '')}" placeholder="Question label" ${dis} />
            <input type="text" data-k="id" value="${esc(f.id || '')}" placeholder="field_id" ${dis} />
            <select data-k="type" ${dis}>${types.map((t) => `<option value="${t}" ${f.type === t ? 'selected' : ''}>${t}</option>`).join('')}</select>
            <label style="display:flex;align-items:center;gap:6px;font-size:0.81rem;color:var(--text-secondary);">
              <input type="checkbox" data-k="required" ${f.required ? 'checked' : ''} ${dis} /> Mandatory
            </label>
          </div>
          <div class="builder-sub">
            ${showOpts
              ? (hasCascade
                ? `<span class="muted small" style="align-self:center;">Dynamic options linked to <code>${esc(f.dependsOn)}</code> (preserved)</span>`
                : `<input type="text" data-k="options" value="${esc((f.options || []).join(', '))}" placeholder="Options (comma-separated)" ${dis} />`)
              : showPhoto
                ? `<input type="number" data-k="minPhotos" value="${f.minPhotos ?? 1}" min="0" max="10" placeholder="Min photos" ${dis} />`
                : `<span class="muted small" style="align-self:center;">Standard ${esc(f.type)} field</span>`}
            ${hasComplexRule
              ? `<span class="muted small" style="align-self:center;grid-column:span 2;">Complex conditional rule preserved automatically</span>`
              : `<input type="text" data-k="showIfField" value="${esc(f.showIf?.fieldId || '')}" placeholder="Show if field_id (optional)" ${dis} />
                 <input type="text" data-k="showIfValue" value="${esc(f.showIf?.value || '')}" placeholder="Equals value" ${dis} />`}
          </div>
        </div>
        <div class="builder-actions">
          <button type="button" class="btn btn-outline btn-xs" data-act="up" ${(!unlocked || idx === 0) ? 'disabled' : ''}>Up</button>
          <button type="button" class="btn btn-outline btn-xs" data-act="down" ${(!unlocked || idx === state.builderFields.length - 1) ? 'disabled' : ''}>Down</button>
          <button type="button" class="btn btn-danger-outline btn-xs" data-act="del" ${dis}>Remove</button>
        </div>
      </div>`;
    })
    .join('');

  if (!unlocked) return;

  container.querySelectorAll('.builder-item').forEach((row) => {
    const idx = Number(row.dataset.idx);
    row.querySelectorAll('input, select').forEach((inp) => {
      inp.addEventListener('change', () => {
        const k = inp.dataset.k;
        const f = state.builderFields[idx];
        if (k === 'required') f.required = inp.checked;
        else if (k === 'options') f.options = inp.value.split(',').map((s) => s.trim()).filter(Boolean);
        else if (k === 'minPhotos') f.minPhotos = Number(inp.value) || 0;
        else if (k === 'showIfField' || k === 'showIfValue') {
          const fid = row.querySelector('[data-k="showIfField"]')?.value.trim() || '';
          const fval = row.querySelector('[data-k="showIfValue"]')?.value.trim() || '';
          if (fid) f.showIf = { fieldId: fid, operator: 'eq', value: fval };
          else delete f.showIf;
        } else {
          f[k] = inp.value;
          if (k === 'type') renderBuilderFields();
        }
      });
    });
    row.querySelectorAll('[data-act]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const act = btn.dataset.act;
        if (act === 'del') state.builderFields.splice(idx, 1);
        if (act === 'up' && idx > 0) [state.builderFields[idx - 1], state.builderFields[idx]] = [state.builderFields[idx], state.builderFields[idx - 1]];
        if (act === 'down' && idx < state.builderFields.length - 1) [state.builderFields[idx + 1], state.builderFields[idx]] = [state.builderFields[idx], state.builderFields[idx + 1]];
        renderBuilderFields();
      });
    });
  });
}

// ----- Boreholes & GIS Map -----
function getAllMapRecords() {
  const records = [];
  const bhWithSurveys = new Set();
  const seenSurveyIds = new Set();
  const combined = [...(state.surveys || []), ...(state.overviewSurveys || [])];

  for (const s of combined) {
    if (!s) continue;
    const sType = String(s.surveyType || '').toUpperCase();
    if (sType !== 'RECCE' && sType !== 'BASELINE' && sType !== 'REHAB') continue;
    const sid = String(s.surveyId || s.id || `${s.boreholeId}-${sType}-${s.submittedAt}`);
    if (seenSurveyIds.has(sid)) continue;
    seenSurveyIds.add(sid);
    if (s.boreholeId) bhWithSurveys.add(String(s.boreholeId));
    records.push({
      recordKey: `${sType}:${sid}`,
      boreholeId: s.boreholeId || sid,
      surveyId: sid,
      surveyType: sType,
      name: s.boreholeName || s.answers?.village || '',
      province: s.province || s.answers?.province || '',
      provinceCode: '',
      district: s.district || s.answers?.district || '',
      districtCode: '',
      municipality: s.municipality || s.answers?.local_municipality || '',
      municipalityCode: '',
      surveyorName: s.surveyorName || '',
      latitude: Number(s.latitude || 0),
      longitude: Number(s.longitude || 0),
      status: s.approvalStatus || 'pending',
      photos: Array.isArray(s.photos) ? s.photos : [],
      submittedAt: s.submittedAt || '',
      surveyObj: s,
    });
  }

  for (const b of state.boreholes || []) {
    if (!b || bhWithSurveys.has(String(b.boreholeId))) continue;
    records.push({
      recordKey: `BH:${b.boreholeId}`,
      boreholeId: b.boreholeId,
      surveyId: '',
      surveyType: '',
      name: b.name || '',
      province: b.province || '',
      provinceCode: b.provinceCode || '',
      district: b.district || '',
      districtCode: b.districtCode || '',
      municipality: b.municipality || '',
      municipalityCode: b.municipalityCode || '',
      surveyorName: '',
      latitude: Number(b.latitude || 0),
      longitude: Number(b.longitude || 0),
      status: b.status || 'Active',
      photos: [],
      submittedAt: '',
      surveyObj: null,
    });
  }

  records.sort((a, b) => parseSurveyTimestamp(b.submittedAt) - parseSurveyTimestamp(a.submittedAt));
  return records;
}

function syncBhTypeFilterPills() {
  const selected = state.bhSelectedTypes || new Set();
  const isAll = selected.size === 0;
  document.querySelectorAll('#bh-status-filters [data-bh-status], #bh-table-type-filters [data-bh-status]').forEach((btn) => {
    const val = String(btn.dataset.bhStatus || '').toUpperCase();
    btn.classList.toggle('active', val === '' ? isAll : selected.has(val));
  });
}

function updateBoreholeCounts(records = null) {
  const all = records || getAllMapRecords();
  const counts = {
    all: all.length,
    recce: all.filter((r) => r.surveyType === 'RECCE').length,
    baseline: all.filter((r) => r.surveyType === 'BASELINE').length,
    rehab: all.filter((r) => r.surveyType === 'REHAB').length,
  };
  document.querySelectorAll('[data-bh-count]').forEach((el) => {
    const k = el.dataset.bhCount;
    if (counts[k] !== undefined) el.textContent = counts[k];
  });
}

function collectBoreholeMedia() {
  const photosByBh = new Map();
  const latestSurveyByBh = new Map();
  const allSurveys = [...(state.surveys || []), ...(state.overviewSurveys || [])];
  const seenSurveyIds = new Set();

  for (const s of allSurveys) {
    if (!s || !s.boreholeId) continue;
    const sid = s.surveyId || `${s.boreholeId}-${s.submittedAt}`;
    if (seenSurveyIds.has(sid)) continue;
    seenSurveyIds.add(sid);

    const existingLatest = latestSurveyByBh.get(s.boreholeId);
    if (!existingLatest || String(s.submittedAt || '') > String(existingLatest.submittedAt || '')) {
      latestSurveyByBh.set(s.boreholeId, s);
    }

    const urlsSeen = new Set((photosByBh.get(s.boreholeId) || []).map((x) => x.url));
    const list = photosByBh.get(s.boreholeId) || [];
    const addUrl = (url, fileName) => {
      const clean = String(url || '').trim();
      if (!clean || !(/^https?:\/\//i.test(clean) || clean.startsWith('/')) || urlsSeen.has(clean)) return;
      urlsSeen.add(clean);
      list.push({ url: clean, fileName: fileName || 'Borehole photo', surveyId: s.surveyId });
    };

    if (Array.isArray(s.photos)) {
      s.photos.forEach((p) => addUrl(p?.url, p?.fileName));
    }
    ['q9a_front_photo', 'q9b_additional_photo', 'q15_open_bh_photo', 'q58_stove_photo', 'q59_beneficiary_photo'].forEach((fid) => {
      parseUrlList(s.answers?.[fid]).forEach((u) => addUrl(u, fid.replace(/_/g, ' ')));
    });
    if (list.length) photosByBh.set(s.boreholeId, list);
  }
  return { photosByBh, latestSurveyByBh };
}

function attachDriveImageFallbacks(container) {
  if (!container) return;
  container.querySelectorAll('img[data-fb1], img[data-fb2]').forEach((img) => {
    if (img.dataset.fbBound === '1') return;
    img.dataset.fbBound = '1';
    img.addEventListener('error', () => {
      const step = Number(img.dataset.fbStep || '0');
      if (step === 0 && img.dataset.fb1) {
        img.dataset.fbStep = '1';
        img.src = img.dataset.fb1;
      } else if (step <= 1 && img.dataset.fb2) {
        img.dataset.fbStep = '2';
        img.src = img.dataset.fb2;
      } else if (img.classList.contains('bh-thumb')) {
        const ph = document.createElement('div');
        ph.className = 'bh-thumb-empty';
        ph.textContent = 'Link';
        img.replaceWith(ph);
      } else if (img.dataset.sdPhoto) {
        const a = document.createElement('a');
        a.className = 'sd-photo-fallback';
        a.href = img.dataset.sdPhoto;
        a.target = '_blank';
        a.rel = 'noopener';
        a.textContent = 'View photo in Google Drive →';
        img.replaceWith(a);
      }
    });
  });
}

function renderSelectedBoreholeCard(b, photosByBh, latestSurveyByBh) {
  const card = document.getElementById('borehole-selected-card');
  if (!card) return;
  if (!b) {
    card.classList.add('hidden');
    card.innerHTML = '';
    return;
  }
  const photos = (Array.isArray(b.photos) && b.photos.length ? b.photos : photosByBh.get(b.boreholeId)) || [];
  const latest = b.surveyObj || latestSurveyByBh.get(b.boreholeId) || null;
  const lat = Number(b.latitude || 0);
  const lon = Number(b.longitude || 0);
  const hasCoords = Math.abs(lat) > 0.0001 || Math.abs(lon) > 0.0001;
  const mapHref = hasCoords ? `https://www.google.com/maps?q=${encodeURIComponent(`${lat},${lon}`)}` : '';

  const photosHtml = photos.length
    ? `
      <div class="bh-detail-photos">
        ${photos.map((p) => {
          const u = getPhotoDisplayUrls(p.url);
          return `
            <div class="bh-detail-photo-card">
              <img
                src="${esc(u.primary)}"
                alt="${esc(p.fileName || b.boreholeId)}"
                data-sd-photo="${esc(u.openUrl)}"
                data-fb1="${esc(u.fallback1)}"
                data-fb2="${esc(u.fallback2)}"
                referrerpolicy="no-referrer"
                loading="lazy"
              />
              <div class="bh-detail-photo-meta">
                <span>${esc(p.fileName || 'Photo')}</span>
                <a class="sd-photo-link" href="${esc(u.openUrl)}" target="_blank" rel="noopener">Open</a>
              </div>
            </div>`;
        }).join('')}
      </div>`
    : `<p class="muted small" style="margin:0;">No borehole photos uploaded yet for ${esc(b.boreholeId)}.</p>`;

  card.innerHTML = `
    <div class="bh-detail-head">
      <div>
        <div class="bh-detail-title">
          <h3>${esc(b.boreholeId)}</h3>
          ${b.surveyType ? surveyTypePill(b.surveyType) : `<span class="pill ${bhStatusClass(b.status)}">${esc(b.status)}</span>`}
          <span class="sd-count-pill">${photos.length} photo${photos.length === 1 ? '' : 's'}</span>
        </div>
        <div class="bh-detail-sub">
          ${esc(b.name || '—')} · ${esc([b.province, b.district, b.municipality].filter(Boolean).join(' / ') || '—')}${b.surveyorName ? ` · <strong>${esc(b.surveyorName)}</strong>` : ''} ·
          ${hasCoords ? `<code>${lat.toFixed(5)}, ${lon.toFixed(5)}</code> <a class="sd-map-link" href="${esc(mapHref)}" target="_blank" rel="noopener" style="margin-left:6px;">View Map</a>` : '<span class="muted">No GPS</span>'}
        </div>
      </div>
      <div class="bh-detail-actions">
        ${latest ? `<button type="button" class="btn btn-primary btn-sm" id="bh-view-latest-survey">View Latest Survey &rarr;</button>` : ''}
        <button type="button" class="btn btn-ghost btn-sm" id="bh-close-selected">Close</button>
      </div>
    </div>
    ${photosHtml}
  `;
  card.classList.remove('hidden');

  attachDriveImageFallbacks(card);
  card.querySelectorAll('img[data-sd-photo]').forEach((img) => {
    img.addEventListener('click', () => window.open(img.dataset.sdPhoto, '_blank', 'noopener'));
  });
  document.getElementById('bh-close-selected')?.addEventListener('click', () => {
    state.bhSelectedId = null;
    highlightBoreholeRow('');
    renderSelectedBoreholeCard(null, photosByBh, latestSurveyByBh);
  });
  document.getElementById('bh-view-latest-survey')?.addEventListener('click', () => {
    if (latest) openSurveyDetail(latest);
  });
}

async function loadBoreholes() {
  if (!state.overviewSurveys?.length && !state.surveys?.length) {
    try {
      const sRes = await api('/api/surveys');
      if (Array.isArray(sRes?.surveys)) state.overviewSurveys = sRes.surveys;
    } catch {}
  }
  const { photosByBh, latestSurveyByBh } = collectBoreholeMedia();
  const allRecords = getAllMapRecords();
  updateBoreholeCounts(allRecords);

  const q = document.getElementById('bh-search').value.trim().toLowerCase();
  const selectedTypes = state.bhSelectedTypes || new Set();
  syncBhTypeFilterPills();

  const filtered = allRecords.filter((b) => {
    if (selectedTypes.size > 0 && !selectedTypes.has(b.surveyType)) return false;
    if (!q) return true;
    return [
      b.boreholeId, b.surveyId, b.surveyType, b.name,
      b.district, b.province, b.municipality, b.surveyorName,
    ].filter(Boolean).join(' ').toLowerCase().includes(q);
  });

  window.GisMap.renderBoreholes('borehole-map', filtered, {
    basemap: getActiveBasemap('borehole-map'),
    coordsElId: 'bh-map-coords',
    photosByBorehole: photosByBh,
    fit: true,
    onSelect: (b) => {
      state.bhSelectedId = b.recordKey;
      highlightBoreholeRow(b.recordKey);
      renderSelectedBoreholeCard(b, photosByBh, latestSurveyByBh);
    },
  });

  const selectedBh = state.bhSelectedId ? filtered.find((x) => x.recordKey === state.bhSelectedId) || null : null;
  renderSelectedBoreholeCard(selectedBh, photosByBh, latestSurveyByBh);

  const tbody = document.querySelector('#boreholes-table tbody');
  if (!filtered.length) {
    tbody.innerHTML = '<tr><td colspan="11" class="muted" style="text-align:center;padding:28px;">No records match the current filter.</td></tr>';
    return;
  }

  tbody.innerHTML = filtered
    .map((b) => {
      const bhPhotos = (Array.isArray(b.photos) && b.photos.length ? b.photos : photosByBh.get(b.boreholeId)) || [];
      const thumbHtml = bhPhotos.length
        ? (() => {
            const u = getPhotoDisplayUrls(bhPhotos[0].url);
            return `<img class="bh-thumb" src="${esc(u.primary)}" alt="${esc(b.boreholeId)}" data-fb1="${esc(u.fallback1)}" data-fb2="${esc(u.fallback2)}" referrerpolicy="no-referrer" loading="lazy" />`;
          })()
        : '<div class="bh-thumb-empty">—</div>';
      const typeCell = b.surveyType ? surveyTypePill(b.surveyType) : '<span class="pill pill-neutral">Borehole</span>';
      const statusCell = b.surveyObj
        ? approvalStatusPill(String(b.status || 'pending').toLowerCase())
        : `<span class="pill ${bhStatusClass(b.status)}">${esc(b.status)}</span>`;
      const hasCoords = Math.abs(b.latitude) > 0.0001 || Math.abs(b.longitude) > 0.0001;
      return `<tr class="is-clickable${state.bhSelectedId === b.recordKey ? ' is-selected' : ''}" data-bh-id="${esc(b.recordKey)}">
        <td class="bh-thumb-cell">${thumbHtml}</td>
        <td><strong>${esc(b.boreholeId)}</strong></td>
        <td>${typeCell}</td>
        <td>${esc(b.name || '—')}</td>
        <td>${esc(b.province || '—')}${b.provinceCode ? ` <span class="muted">(${esc(b.provinceCode)})</span>` : ''}</td>
        <td>${esc(b.district || '—')}${b.districtCode ? ` <span class="muted">(${esc(b.districtCode)})</span>` : ''}</td>
        <td>${esc(b.municipality || '—')}${b.municipalityCode ? ` <span class="muted">(${esc(b.municipalityCode)})</span>` : ''}</td>
        <td>${esc(b.surveyorName || '—')}</td>
        <td>${hasCoords ? `<code>${Number(b.latitude).toFixed(5)}</code>` : '<span class="muted">—</span>'}</td>
        <td>${hasCoords ? `<code>${Number(b.longitude).toFixed(5)}</code>` : '<span class="muted">—</span>'}</td>
        <td>${statusCell}</td>
      </tr>`;
    })
    .join('');

  attachDriveImageFallbacks(tbody);

  tbody.querySelectorAll('tr[data-bh-id]').forEach((row) => {
    row.addEventListener('click', () => {
      const key = row.dataset.bhId;
      const b = filtered.find((x) => x.recordKey === key);
      if (!b) return;
      state.bhSelectedId = key;
      highlightBoreholeRow(key);
      renderSelectedBoreholeCard(b, photosByBh, latestSurveyByBh);
      window.GisMap.selectBorehole('borehole-map', key, { fly: true, openPopup: true });
      document.getElementById('borehole-selected-card')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    });
  });
}

function highlightBoreholeRow(id) {
  document.querySelectorAll('#boreholes-table tbody tr[data-bh-id]').forEach((r) => {
    r.classList.toggle('is-selected', r.dataset.bhId === id);
  });
}

// ----- Team Members Module -----
function moduleChipClass(name) {
  const n = String(name || '').toLowerCase();
  if (n.includes('recce')) return 'recce';
  if (n.includes('baseline')) return 'baseline';
  if (n.includes('rehab')) return 'rehab';
  if (n.includes('borehole')) return 'new-bh';
  return '';
}

function formatLocationChip(memberAssignments, memberId) {
  if (!memberAssignments.length) {
    return `<button type="button" class="location-chip is-empty" data-team-loc="${esc(memberId)}" title="Click to assign Tanzania locations to this member">
      <svg class="icon icon-sm" style="width:13px;height:13px;" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
        <path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0Z" /><circle cx="12" cy="10" r="3" />
      </svg>
      <span>Assign Location</span>
    </button>`;
  }
  const first = memberAssignments[0];
  const labelParts = [first.localCouncil || first.district || first.region];
  if (first.ward) labelParts.push(`Ward ${first.ward}`);
  const line1 = labelParts.join(' / ');
  const parent = first.district && first.localCouncil ? ` (${first.district}, ${first.region})` : first.region ? ` (${first.region})` : '';
  const extra = memberAssignments.length > 1 ? `<span class="location-chip-more">+${memberAssignments.length - 1} more</span>` : '';
  return `<button type="button" class="location-chip" data-team-loc="${esc(memberId)}" title="Click to view, add, or remove locations for this member">
    <svg class="icon icon-sm" style="width:13px;height:13px;flex-shrink:0;" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">
      <path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0Z" /><circle cx="12" cy="10" r="3" />
    </svg>
    <span>${esc(line1 + parent)}${extra}</span>
  </button>`;
}

async function loadTeamMembers() {
  const refFresh = Date.now() - state.lastRefLoadedAt < 30000;
  const [usrRes, asgRes] = await Promise.all([
    refFresh && state.users.length
      ? Promise.resolve({ users: state.users })
      : api('/api/users'),
    refFresh && state.assignments.length
      ? Promise.resolve({ assignments: state.assignments })
      : api('/api/assignments'),
  ]);
  state.users = usrRes.users || [];
  state.assignments = asgRes.assignments || [];
  writeCache('ref', {
    projects: state.projects,
    users: state.users,
    boreholes: state.boreholes,
    tanzaniaCodes: state.tanzaniaCodes,
    assignments: state.assignments,
  });

  const membersAll = state.users.filter((u) => u.role === 'surveyor');
  const superAdminCount = membersAll.filter((u) => (u.createdBy || 'Super Admin').toLowerCase().includes('admin')).length;
  document.getElementById('team-kpi-total').textContent = membersAll.length;
  document.getElementById('team-kpi-admin').textContent = superAdminCount;

  const q = (document.getElementById('team-search')?.value || '').trim().toLowerCase();
  const from = document.getElementById('team-from')?.value || '';
  const to = document.getElementById('team-to')?.value || '';
  const statusFilter = document.getElementById('team-filter-status')?.value || '';

  const filtered = membersAll.filter((m) => {
    if (statusFilter === 'active' && !m.active) return false;
    if (statusFilter === 'inactive' && m.active) return false;
    if (from && (m.createdAt || '').slice(0, 10) < from) return false;
    if (to && (m.createdAt || '').slice(0, 10) > to) return false;
    if (q) {
      const hay = `${m.fullName} ${m.username} ${m.email || ''} ${m.phone || ''} ${m.address || ''}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  const tbody = document.querySelector('#team-table tbody');
  if (!filtered.length) {
    tbody.innerHTML = '<tr><td colspan="9" class="muted" style="text-align:center;padding:36px;">No field team members match the current filters.</td></tr>';
    return;
  }

  tbody.innerHTML = filtered.map((m) => {
    const memberAsg = state.assignments.filter((a) => a.userId === m.id);
    const mods = Array.isArray(m.allowedModules) && m.allowedModules.length ? m.allowedModules : ['All Modules'];
    const kycColor = m.kycStatus === 'Approved' ? 'var(--text)' : m.kycStatus === 'Rejected' ? 'var(--danger)' : 'var(--warning)';
    const avatarUrls = m.photoUrl ? getPhotoDisplayUrls(m.photoUrl) : null;
    const avatarInner = avatarUrls?.primary
      ? `<img class="member-avatar-img" src="${esc(avatarUrls.primary)}" data-avatar-fb1="${esc(avatarUrls.fallback1)}" data-avatar-fb2="${esc(avatarUrls.fallback2)}" data-avatar-initials="${esc(initials(m.fullName))}" alt="${esc(m.fullName)}" />`
      : esc(initials(m.fullName));

    return `<tr>
      <td>
        <div class="member-cell">
          <div class="member-avatar">${avatarInner}</div>
          <div>
            <div class="member-name">${esc(m.fullName)}</div>
            <div class="member-sub">${m.address ? esc(m.address.slice(0, 34)) : 'Field Team'}</div>
          </div>
        </div>
      </td>
      <td>${m.email ? esc(m.email) : `<span class="muted">@${esc(m.username)}</span>`}</td>
      <td>${m.phone ? esc(m.phone) : '<span class="muted">—</span>'}</td>
      <td>${formatLocationChip(memberAsg, m.id)}</td>
      <td>
        <div class="module-chips">
          ${mods.map((mod) => `<span class="mod-chip ${moduleChipClass(mod)}">${esc(mod)}</span>`).join('')}
        </div>
      </td>
      <td>
        <span class="creator-pill">
          <svg class="icon icon-sm" style="width:12px;height:12px;" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10Z" />
          </svg>
          ${esc(m.createdBy || 'Super Admin')}
        </span>
      </td>
      <td style="font-weight:500;color:${kycColor};">${esc(m.kycStatus || 'Approved')}</td>
      <td>
        <span class="pill ${m.active ? 'pill-status-completed' : 'pill-status-failed'}">${m.active ? 'Active' : 'Inactive'}</span>
      </td>
      <td style="text-align:right;white-space:nowrap;">
        <div class="team-actions">
          <button type="button" class="btn-member-icon" data-team-view="${esc(m.id)}" title="View member profile">
            <svg class="icon icon-sm" style="width:14px;height:14px;" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
              <path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2" /><circle cx="12" cy="7" r="4" />
            </svg>
          </button>
          <button type="button" class="btn-manage" data-team-manage="${esc(m.id)}">
            <svg class="icon icon-sm" style="width:13px;height:13px;" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
              <circle cx="9" cy="7" r="4" /><path d="M3 21v-2a4 4 0 0 1 4-4h4a4 4 0 0 1 4 4v2" /><path d="m16 11 2 2 4-4" />
            </svg>
            Manage
          </button>
        </div>
      </td>
    </tr>`;
  }).join('');

  tbody.querySelectorAll('[data-team-loc]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const m = state.users.find((x) => x.id === btn.dataset.teamLoc);
      if (m) openMemberLocationsModal(m);
    });
  });

  tbody.querySelectorAll('[data-team-view]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const m = state.users.find((x) => x.id === btn.dataset.teamView);
      if (m) openTeamMemberProfile(m);
    });
  });

  tbody.querySelectorAll('[data-team-manage]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const m = state.users.find((x) => x.id === btn.dataset.teamManage);
      if (m) openTeamMemberModal(m);
    });
  });

  bindAvatarFallbacks(tbody);
}

function bindAvatarFallbacks(root) {
  if (!root) return;
  root.querySelectorAll('img[data-avatar-initials]').forEach((img) => {
    img.addEventListener('error', () => {
      const fb1 = img.dataset.avatarFb1 || '';
      const fb2 = img.dataset.avatarFb2 || '';
      const step = Number(img.dataset.fbStep || '0');
      if (step === 0 && fb1) {
        img.dataset.fbStep = '1';
        img.src = fb1;
      } else if (step <= 1 && fb2) {
        img.dataset.fbStep = '2';
        img.src = fb2;
      } else {
        const parent = img.parentElement;
        if (parent) parent.textContent = img.dataset.avatarInitials || '?';
      }
    });
  });
}

function compressProfileImageFile(file) {
  return new Promise((resolve, reject) => {
    const allowed = ['image/jpeg', 'image/png', 'image/webp'];
    if (!allowed.includes((file.type || '').toLowerCase())) {
      reject(new Error('Please select a JPG, PNG, or WebP image.'));
      return;
    }
    if (file.size > 10 * 1024 * 1024) {
      reject(new Error('Image is too large (max 10 MB before compression).'));
      return;
    }
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Could not read the selected image.'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('Invalid image file.'));
      img.onload = () => {
        const maxSide = 480;
        const scale = Math.min(1, maxSide / Math.max(img.width, img.height));
        const w = Math.max(1, Math.round(img.width * scale));
        const h = Math.max(1, Math.round(img.height * scale));
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0, w, h);
        const dataUrl = canvas.toDataURL('image/jpeg', 0.85);
        const base64 = dataUrl.split(',')[1] || '';
        resolve({ dataUrl, base64, contentType: 'image/jpeg' });
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  });
}

async function openMemberLocationsModal(member) {
  if (!state.tanzaniaCodes.length) {
    try {
      if (!isAppsScriptMode()) {
        const codeRes = await api('/api/codes/tanzania');
        state.tanzaniaCodes = codeRes.codes || [];
      }
      if (!state.tanzaniaCodes.length) {
        state.tanzaniaCodes = await fetchStaticTanzaniaCodes();
      }
    } catch {
      state.tanzaniaCodes = await fetchStaticTanzaniaCodes();
    }
  }

  const regions = [...new Set(state.tanzaniaCodes.map((c) => c.region))].sort();
  const defaultProjectId = state.projects[0]?.id || 'prj-tz-01';

  const renderModalContent = () => {
    const memberAsg = state.assignments.filter((a) => a.userId === member.id);
    document.getElementById('quick-modal-title').textContent = `Assign Locations — ${member.fullName}`;
    document.getElementById('quick-modal-body').innerHTML = `
      <div class="modal-section-title" style="margin-top:0;">Assigned Locations (${memberAsg.length})</div>
      <div class="member-loc-list" id="mloc-list">
        ${memberAsg.length
          ? memberAsg.map((a) => {
              const area = [a.localCouncil || a.district || a.region, a.district && a.localCouncil ? `(${a.district}, ${a.region})` : a.region && a.district ? `(${a.region})` : ''].filter(Boolean).join(' ');
              const metaParts = [];
              if (a.ward) metaParts.push(`Ward ${a.ward}`);
              if (a.boreholeId) metaParts.push(a.boreholeId);
              if (a.dueDate) metaParts.push(`Due ${a.dueDate}`);
              if (a.notes) metaParts.push(a.notes);
              const nextStatus = a.status === 'completed' ? 'active' : 'completed';
              return `<div class="member-loc-item">
                <div class="member-loc-main">
                  <div class="member-loc-title">${esc(area)}</div>
                  ${metaParts.length ? `<div class="member-loc-meta">${esc(metaParts.join(' · '))}</div>` : ''}
                </div>
                <div class="member-loc-actions">
                  <span class="pill ${a.status === 'completed' ? 'pill-status-completed' : 'pill-info'}">${esc(a.status)}</span>
                  <button type="button" class="btn btn-outline btn-xs" data-mloc-toggle="${esc(a.id)}" data-next-status="${nextStatus}">${a.status === 'completed' ? 'Reopen' : 'Done'}</button>
                  <button type="button" class="btn btn-danger-outline btn-xs" data-mloc-del="${esc(a.id)}">Remove</button>
                </div>
              </div>`;
            }).join('')
          : '<p class="muted small" style="margin:6px 0;">No locations assigned to this member yet. Add one below.</p>'}
      </div>

      <div class="member-loc-divider"></div>
      <div class="modal-section-title" style="margin-top:0;">Assign Local Municipalities for ${esc(member.fullName)}</div>
      <p class="muted small" style="margin:0 0 10px;">Select one or multiple Regions, Districts, or Local Municipalities at once. Field users can only view, select, and submit Recce &amp; Baseline surveys inside their assigned Local Municipalities.</p>
      <form id="mloc-form">
        <div class="mloc-grid">
          <div class="mloc-picker">
            <div class="mloc-picker-head">
              <span>Regions <small id="mloc-reg-count">(0)</small></span>
              <div class="mloc-picker-actions">
                <button type="button" class="mloc-link-btn" id="mloc-reg-all">All</button>
                <button type="button" class="mloc-link-btn" id="mloc-reg-clear">Clear</button>
              </div>
            </div>
            <input type="text" class="mloc-search" id="mloc-reg-search" placeholder="Search region..." autocomplete="off" />
            <div class="mloc-list" id="mloc-reg-list"></div>
          </div>

          <div class="mloc-picker">
            <div class="mloc-picker-head">
              <span>Districts <small id="mloc-dist-count">(0)</small></span>
              <div class="mloc-picker-actions">
                <button type="button" class="mloc-link-btn" id="mloc-dist-all">All</button>
                <button type="button" class="mloc-link-btn" id="mloc-dist-clear">Clear</button>
              </div>
            </div>
            <input type="text" class="mloc-search" id="mloc-dist-search" placeholder="Search district..." autocomplete="off" />
            <div class="mloc-list" id="mloc-dist-list"></div>
          </div>
        </div>

        <div class="mloc-picker" style="margin-top:10px;">
          <div class="mloc-picker-head">
            <span>Local Municipalities / Councils <small id="mloc-muni-count">(0)</small></span>
            <div class="mloc-picker-actions">
              <button type="button" class="mloc-link-btn" id="mloc-muni-all">Select All</button>
              <button type="button" class="mloc-link-btn" id="mloc-muni-clear">Clear</button>
            </div>
          </div>
          <input type="text" class="mloc-search" id="mloc-muni-search" placeholder="Search local municipality..." autocomplete="off" />
          <div class="mloc-list mloc-list-tall" id="mloc-muni-list"></div>
        </div>

        <div class="mloc-selected-wrap" id="mloc-selected-wrap" style="display:none;">
          <div class="mloc-selected-label" id="mloc-selected-label">Selected locations</div>
          <div class="mloc-chips" id="mloc-selected-chips"></div>
        </div>

        <div class="grid-2" style="gap:10px;margin-top:10px;">
          <label class="field"><span>Ward (Optional)</span>
            <input id="mloc-ward" placeholder="e.g. 01" />
          </label>
          <label class="field"><span>Due Date (Optional)</span>
            <input id="mloc-due" type="date" />
          </label>
        </div>
        <div class="grid-2" style="gap:10px;">
          <label class="field"><span>Specific Borehole (Optional)</span>
            <select id="mloc-borehole">
              <option value="">All matching boreholes</option>
            </select>
          </label>
          <label class="field"><span>Notes (Optional)</span>
            <input id="mloc-notes" placeholder="Instructions for ${esc(member.fullName)}" />
          </label>
        </div>
        <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:12px;">
          <button type="button" class="btn btn-ghost btn-sm" data-close-modal="quick-modal">Close</button>
          <button type="submit" class="btn btn-primary btn-sm" id="mloc-submit-btn" disabled>Assign Selected (0)</button>
        </div>
      </form>`;

    const selectedRegions = new Set();
    const selectedDistricts = new Set(); // "region||district"
    const selectedMunis = new Set();     // "region||district||localCouncil"

    const regSearchEl = document.getElementById('mloc-reg-search');
    const distSearchEl = document.getElementById('mloc-dist-search');
    const muniSearchEl = document.getElementById('mloc-muni-search');
    const regListEl = document.getElementById('mloc-reg-list');
    const distListEl = document.getElementById('mloc-dist-list');
    const muniListEl = document.getElementById('mloc-muni-list');
    const bhSel = document.getElementById('mloc-borehole');
    const submitBtn = document.getElementById('mloc-submit-btn');
    const selWrap = document.getElementById('mloc-selected-wrap');
    const selLabel = document.getElementById('mloc-selected-label');
    const selChips = document.getElementById('mloc-selected-chips');

    const getAvailableDistricts = () => {
      const seen = new Map();
      state.tanzaniaCodes.forEach((c) => {
        if (selectedRegions.size && !selectedRegions.has(c.region)) return;
        const k = `${c.region}||${c.district}`;
        if (!seen.has(k)) seen.set(k, { key: k, region: c.region, district: c.district });
      });
      return [...seen.values()].sort((a, b) => a.district.localeCompare(b.district) || a.region.localeCompare(b.region));
    };

    const getAvailableMunis = () => {
      const seen = new Map();
      state.tanzaniaCodes.forEach((c) => {
        if (selectedRegions.size && !selectedRegions.has(c.region)) return;
        const dKey = `${c.region}||${c.district}`;
        if (selectedDistricts.size && !selectedDistricts.has(dKey)) return;
        const k = `${c.region}||${c.district}||${c.localCouncil}`;
        if (!seen.has(k)) seen.set(k, { key: k, region: c.region, district: c.district, localCouncil: c.localCouncil });
      });
      return [...seen.values()].sort((a, b) => a.localCouncil.localeCompare(b.localCouncil) || a.district.localeCompare(b.district));
    };

    const buildSelectionEntries = () => {
      if (selectedMunis.size) {
        return [...selectedMunis].map((k) => {
          const [region, district, localCouncil] = k.split('||');
          return { key: k, kind: 'muni', region, district, localCouncil, label: localCouncil };
        });
      }
      if (selectedDistricts.size) {
        return [...selectedDistricts].map((k) => {
          const [region, district] = k.split('||');
          return { key: k, kind: 'dist', region, district, localCouncil: '', label: `${district} (All Councils)` };
        });
      }
      if (selectedRegions.size) {
        return [...selectedRegions].map((region) => ({
          key: region, kind: 'reg', region, district: '', localCouncil: '', label: `${region} (All Districts)`,
        }));
      }
      return [];
    };

    const existingKeys = new Set(
      memberAsg.map((a) => `${String(a.region || '').trim().toLowerCase()}||${String(a.district || '').trim().toLowerCase()}||${String(a.localCouncil || '').trim().toLowerCase()}||${String(a.boreholeId || '').trim().toLowerCase()}||${String(a.ward || '').trim().toLowerCase()}`)
    );

    const syncSummaryAndBoreholes = () => {
      const entries = buildSelectionEntries();
      const count = entries.length;
      submitBtn.disabled = count === 0;
      submitBtn.textContent = count === 1 ? 'Assign Selected (1)' : `Assign Selected (${count})`;
      document.getElementById('mloc-reg-count').textContent = `(${selectedRegions.size})`;
      document.getElementById('mloc-dist-count').textContent = `(${selectedDistricts.size})`;
      document.getElementById('mloc-muni-count').textContent = `(${selectedMunis.size})`;

      if (count > 0) {
        selWrap.style.display = 'block';
        selLabel.textContent = `${count} location${count === 1 ? '' : 's'} ready to assign`;
        selChips.innerHTML = entries.map((en) => `
          <span class="mloc-chip">
            <span>${esc(en.label)}</span>
            <button type="button" class="mloc-chip-x" data-rm-kind="${en.kind}" data-rm-key="${esc(en.key)}" aria-label="Remove">&times;</button>
          </span>`).join('');
        selChips.querySelectorAll('[data-rm-key]').forEach((btn) => {
          btn.addEventListener('click', () => {
            const k = btn.dataset.rmKey;
            const kind = btn.dataset.rmKind;
            if (kind === 'muni') selectedMunis.delete(k);
            else if (kind === 'dist') selectedDistricts.delete(k);
            else selectedRegions.delete(k);
            renderPickers();
          });
        });
      } else {
        selWrap.style.display = 'none';
        selChips.innerHTML = '';
      }

      if (bhSel) {
        const matches = state.boreholes.filter((b) => {
          if (!entries.length) return false;
          const bReg = String(b.province || '').trim().toLowerCase();
          const bDist = String(b.district || '').trim().toLowerCase();
          const bMuni = String(b.municipality || '').trim().toLowerCase();
          return entries.some((en) =>
            (!en.region || bReg === en.region.toLowerCase()) &&
            (!en.district || bDist === en.district.toLowerCase()) &&
            (!en.localCouncil || bMuni === en.localCouncil.toLowerCase())
          );
        });
        const prev = bhSel.value;
        bhSel.innerHTML = '<option value="">All matching boreholes</option>' +
          matches.map((b) => `<option value="${esc(b.boreholeId)}">${esc(b.boreholeId)} — ${esc(b.name)}</option>`).join('');
        if (matches.some((b) => b.boreholeId === prev)) bhSel.value = prev;
      }
    };

    const renderPickers = () => {
      const rq = regSearchEl.value.trim().toLowerCase();
      const visRegs = regions.filter((r) => !rq || r.toLowerCase().includes(rq));
      regListEl.innerHTML = visRegs.length
        ? visRegs.map((r) => `
          <label class="mloc-opt">
            <input type="checkbox" value="${esc(r)}" ${selectedRegions.has(r) ? 'checked' : ''} />
            <span>${esc(r)}</span>
          </label>`).join('')
        : '<div class="mloc-empty">No matching regions</div>';
      regListEl.querySelectorAll('input[type="checkbox"]').forEach((cb) => {
        cb.addEventListener('change', () => {
          if (cb.checked) selectedRegions.add(cb.value);
          else {
            selectedRegions.delete(cb.value);
            [...selectedDistricts].forEach((dk) => { if (dk.startsWith(`${cb.value}||`)) selectedDistricts.delete(dk); });
            [...selectedMunis].forEach((mk) => { if (mk.startsWith(`${cb.value}||`)) selectedMunis.delete(mk); });
          }
          renderPickers();
        });
      });

      const availDists = getAvailableDistricts();
      const availDistKeys = new Set(availDists.map((d) => d.key));
      [...selectedDistricts].forEach((k) => { if (!availDistKeys.has(k)) selectedDistricts.delete(k); });
      const dq = distSearchEl.value.trim().toLowerCase();
      const visDists = availDists.filter((d) => !dq || d.district.toLowerCase().includes(dq) || d.region.toLowerCase().includes(dq));
      distListEl.innerHTML = visDists.length
        ? visDists.map((d) => `
          <label class="mloc-opt">
            <input type="checkbox" value="${esc(d.key)}" ${selectedDistricts.has(d.key) ? 'checked' : ''} />
            <span>${esc(d.district)}${selectedRegions.size !== 1 ? ` <small class="muted">· ${esc(d.region)}</small>` : ''}</span>
          </label>`).join('')
        : '<div class="mloc-empty">No matching districts</div>';
      distListEl.querySelectorAll('input[type="checkbox"]').forEach((cb) => {
        cb.addEventListener('change', () => {
          if (cb.checked) selectedDistricts.add(cb.value);
          else {
            selectedDistricts.delete(cb.value);
            [...selectedMunis].forEach((mk) => { if (mk.startsWith(`${cb.value}||`)) selectedMunis.delete(mk); });
          }
          renderPickers();
        });
      });

      const availMunis = getAvailableMunis();
      const availMuniKeys = new Set(availMunis.map((m) => m.key));
      [...selectedMunis].forEach((k) => { if (!availMuniKeys.has(k)) selectedMunis.delete(k); });
      const mq = muniSearchEl.value.trim().toLowerCase();
      const visMunis = availMunis.filter((m) =>
        !mq || m.localCouncil.toLowerCase().includes(mq) || m.district.toLowerCase().includes(mq) || m.region.toLowerCase().includes(mq)
      );
      muniListEl.innerHTML = visMunis.length
        ? visMunis.map((m) => {
            const alreadyAssigned = existingKeys.has(`${m.region.toLowerCase()}||${m.district.toLowerCase()}||${m.localCouncil.toLowerCase()}||||`);
            return `
            <label class="mloc-opt ${alreadyAssigned ? 'is-assigned' : ''}">
              <input type="checkbox" value="${esc(m.key)}" ${selectedMunis.has(m.key) ? 'checked' : ''} />
              <span>${esc(m.localCouncil)} <small class="muted">· ${esc(m.district)}, ${esc(m.region)}${alreadyAssigned ? ' (Assigned)' : ''}</small></span>
            </label>`;
          }).join('')
        : '<div class="mloc-empty">No matching municipalities</div>';
      muniListEl.querySelectorAll('input[type="checkbox"]').forEach((cb) => {
        cb.addEventListener('change', () => {
          if (cb.checked) selectedMunis.add(cb.value);
          else selectedMunis.delete(cb.value);
          syncSummaryAndBoreholes();
        });
      });

      syncSummaryAndBoreholes();
    };

    regSearchEl.addEventListener('input', renderPickers);
    distSearchEl.addEventListener('input', renderPickers);
    muniSearchEl.addEventListener('input', renderPickers);

    document.getElementById('mloc-reg-all').addEventListener('click', () => {
      const rq = regSearchEl.value.trim().toLowerCase();
      regions.filter((r) => !rq || r.toLowerCase().includes(rq)).forEach((r) => selectedRegions.add(r));
      renderPickers();
    });
    document.getElementById('mloc-reg-clear').addEventListener('click', () => {
      selectedRegions.clear();
      selectedDistricts.clear();
      selectedMunis.clear();
      renderPickers();
    });
    document.getElementById('mloc-dist-all').addEventListener('click', () => {
      const dq = distSearchEl.value.trim().toLowerCase();
      getAvailableDistricts()
        .filter((d) => !dq || d.district.toLowerCase().includes(dq) || d.region.toLowerCase().includes(dq))
        .forEach((d) => selectedDistricts.add(d.key));
      renderPickers();
    });
    document.getElementById('mloc-dist-clear').addEventListener('click', () => {
      selectedDistricts.clear();
      selectedMunis.clear();
      renderPickers();
    });
    document.getElementById('mloc-muni-all').addEventListener('click', () => {
      const mq = muniSearchEl.value.trim().toLowerCase();
      getAvailableMunis()
        .filter((m) => !mq || m.localCouncil.toLowerCase().includes(mq) || m.district.toLowerCase().includes(mq) || m.region.toLowerCase().includes(mq))
        .forEach((m) => selectedMunis.add(m.key));
      renderPickers();
    });
    document.getElementById('mloc-muni-clear').addEventListener('click', () => {
      selectedMunis.clear();
      renderPickers();
    });

    renderPickers();

    document.getElementById('mloc-list').querySelectorAll('[data-mloc-toggle]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        try {
          await api(`/api/assignments/${encodeURIComponent(btn.dataset.mlocToggle)}`, {
            method: 'PATCH',
            body: JSON.stringify({ status: btn.dataset.nextStatus }),
          });
          toast(`Location marked ${btn.dataset.nextStatus}.`);
          await loadTeamMembers();
          renderModalContent();
        } catch (err) {
          toast(err.message, true);
        }
      });
    });

    document.getElementById('mloc-list').querySelectorAll('[data-mloc-del]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        try {
          await api(`/api/assignments/${encodeURIComponent(btn.dataset.mlocDel)}`, { method: 'DELETE' });
          toast('Location removed.');
          await loadTeamMembers();
          renderModalContent();
        } catch (err) {
          toast(err.message, true);
        }
      });
    });

    document.getElementById('quick-modal-body').querySelector('[data-close-modal="quick-modal"]')?.addEventListener('click', () => {
      document.getElementById('quick-modal').classList.add('hidden');
    });

    document.getElementById('mloc-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const entries = buildSelectionEntries();
      if (!entries.length) {
        toast('Select at least one Region, District, or Local Municipality.', true);
        return;
      }
      const wardVal = document.getElementById('mloc-ward').value.trim();
      const bhVal = document.getElementById('mloc-borehole').value;
      const dueVal = document.getElementById('mloc-due').value;
      const notesVal = document.getElementById('mloc-notes').value.trim();

      const toCreate = entries.filter((en) => {
        const dupKey = `${en.region.toLowerCase()}||${en.district.toLowerCase()}||${en.localCouncil.toLowerCase()}||${bhVal.toLowerCase()}||${wardVal.toLowerCase()}`;
        return !existingKeys.has(dupKey);
      });
      const skipped = entries.length - toCreate.length;
      if (!toCreate.length) {
        toast('All selected locations are already assigned to this member.');
        return;
      }

      submitBtn.disabled = true;
      let createdCount = 0;
      try {
        for (let i = 0; i < toCreate.length; i++) {
          const en = toCreate[i];
          submitBtn.textContent = `Assigning ${i + 1}/${toCreate.length}...`;
          await api('/api/assignments', {
            method: 'POST',
            body: JSON.stringify({
              userId: member.id,
              projectId: defaultProjectId,
              region: en.region,
              district: en.district,
              localCouncil: en.localCouncil,
              ward: wardVal,
              boreholeId: bhVal,
              dueDate: dueVal,
              notes: notesVal,
            }),
          });
          createdCount++;
        }
        toast(
          `Assigned ${createdCount} location${createdCount === 1 ? '' : 's'} to ${member.fullName}` +
          (skipped ? ` (${skipped} already assigned skipped).` : '.')
        );
        await loadTeamMembers();
        renderModalContent();
      } catch (err) {
        toast(
          createdCount > 0
            ? `Assigned ${createdCount}/${toCreate.length} before error: ${err.message}`
            : err.message,
          true
        );
        if (createdCount > 0) await loadTeamMembers();
        renderModalContent();
      }
    });
  };

  renderModalContent();
  document.getElementById('quick-modal').classList.remove('hidden');
}

function openTeamMemberProfile(m) {
  const memberAsg = state.assignments.filter((a) => a.userId === m.id);
  const avatarUrls = m.photoUrl ? getPhotoDisplayUrls(m.photoUrl) : null;
  const avatarInner = avatarUrls?.primary
    ? `<img src="${esc(avatarUrls.primary)}" data-avatar-fb1="${esc(avatarUrls.fallback1)}" data-avatar-fb2="${esc(avatarUrls.fallback2)}" data-avatar-initials="${esc(initials(m.fullName))}" alt="${esc(m.fullName)}" />`
    : esc(initials(m.fullName));
  document.getElementById('quick-modal-title').textContent = m.fullName;
  document.getElementById('quick-modal-body').innerHTML = `
    <div class="profile-hero-header">
      <div class="profile-hero-avatar">${avatarInner}</div>
      <div>
        <div style="font-size:1rem;font-weight:700;color:var(--text);">${esc(m.fullName)}</div>
        <div class="muted small">@${esc(m.username)} · ${esc(m.role || 'surveyor')}</div>
      </div>
    </div>
    <dl class="detail-kv">
      <dt>Username</dt><dd><code>@${esc(m.username)}</code></dd>
      <dt>Email</dt><dd>${esc(m.email || '—')}</dd>
      <dt>Phone</dt><dd>${esc(m.phone || '—')}</dd>
      <dt>Address</dt><dd style="white-space:pre-line;">${esc(m.address || '—')}</dd>
      <dt>Total Surveys</dt><dd><strong>${m.totalSurveys || 0}</strong></dd>
      <dt>KYC Status</dt><dd>${esc(m.kycStatus || 'Approved')}</dd>
      <dt>Status</dt><dd><span class="pill ${m.active ? 'pill-status-completed' : 'pill-status-failed'}">${m.active ? 'Active' : 'Inactive'}</span></dd>
      <dt>Last Seen</dt><dd>${m.lastSeenAt ? esc(m.lastSeenAt.slice(0, 16).replace('T', ' ')) : 'Never'}</dd>
    </dl>
    <div class="modal-section-title">Assigned Locations (${memberAsg.length})</div>
    ${memberAsg.length
      ? memberAsg.map((a) => `<div class="list-item"><div><strong>${esc([a.region, a.district, a.localCouncil].filter(Boolean).join(' / '))}</strong>${a.ward ? ` · Ward ${esc(a.ward)}` : ''}<div class="muted small">${esc(a.notes || '')}</div></div><span class="pill ${a.status === 'completed' ? 'pill-status-completed' : 'pill-info'}">${esc(a.status)}</span></div>`).join('')
      : '<p class="muted small">No locations assigned yet.</p>'}
    <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:16px;">
      <button type="button" class="btn btn-outline btn-sm" id="prof-assign-btn">Assign Location</button>
      <button type="button" class="btn btn-primary btn-sm" id="prof-manage-btn">Manage Member</button>
    </div>`;
  const modalBody = document.getElementById('quick-modal-body');
  bindAvatarFallbacks(modalBody);
  document.getElementById('quick-modal').classList.remove('hidden');
  document.getElementById('prof-assign-btn')?.addEventListener('click', () => openMemberLocationsModal(m));
  document.getElementById('prof-manage-btn')?.addEventListener('click', () => openTeamMemberModal(m));
}

function openTeamMemberModal(existing = null) {
  const isEdit = Boolean(existing);
  const currentMods = new Set(existing?.allowedModules || ['All Modules']);
  let pendingPhotoBase64 = '';
  let pendingPhotoType = 'image/jpeg';
  let removeExistingPhoto = false;
  const existingPhotoUrls = existing?.photoUrl ? getPhotoDisplayUrls(existing.photoUrl) : null;
  const hasInitialPhoto = Boolean(existingPhotoUrls?.primary);
  const initialLetters = initials(existing?.fullName || 'TM');

  document.getElementById('quick-modal-title').textContent = isEdit ? `Manage — ${existing.fullName}` : 'Add Team Member';
  document.getElementById('quick-modal-body').innerHTML = `
    <form id="tm-form" autocomplete="off">
      <div class="tm-photo-section">
        <div class="tm-photo-preview" id="tm-photo-preview">
          ${hasInitialPhoto
            ? `<img src="${esc(existingPhotoUrls.primary)}" data-avatar-fb1="${esc(existingPhotoUrls.fallback1)}" data-avatar-fb2="${esc(existingPhotoUrls.fallback2)}" data-avatar-initials="${esc(initialLetters)}" alt="${esc(existing?.fullName || 'Profile photo')}" />`
            : esc(initialLetters)}
        </div>
        <div class="tm-photo-meta">
          <div class="tm-photo-title">Profile Photo</div>
          <div class="tm-photo-actions">
            <input id="tm-photo-file" type="file" accept="image/jpeg,image/png,image/webp" class="hidden" />
            <button type="button" id="tm-photo-pick-btn" class="btn btn-outline btn-xs">${hasInitialPhoto ? 'Change Photo' : 'Upload Photo'}</button>
            <button type="button" id="tm-photo-remove-btn" class="btn btn-danger-outline btn-xs ${hasInitialPhoto ? '' : 'hidden'}">Remove</button>
          </div>
          <div class="tm-photo-hint">JPG, PNG, or WebP · Optional (auto-resized)</div>
        </div>
      </div>
      <div class="grid-2" style="gap:10px;">
        <label class="field"><span>Full Name *</span><input id="tm-name" name="member_full_name" autocomplete="off" required value="${esc(existing?.fullName || '')}" placeholder="Neema Juma" /></label>
        <label class="field"><span>Username *</span><input id="tm-user" name="member_username" autocomplete="off" ${isEdit ? 'disabled' : 'required'} value="${esc(existing?.username || '')}" placeholder="surveyor4" /></label>
      </div>
      <div class="grid-2" style="gap:10px;">
        <label class="field"><span>Email</span><input id="tm-email" name="member_email" autocomplete="off" type="email" value="${esc(existing?.email || '')}" placeholder="name@oyugreen.com" /></label>
        <label class="field"><span>Phone</span><input id="tm-phone" name="member_phone" autocomplete="off" value="${esc(existing?.phone || '')}" placeholder="+255 7..." /></label>
      </div>
      <label class="field"><span>Address</span><textarea id="tm-address" name="member_address" autocomplete="off" rows="2" maxlength="500" placeholder="Street, Ward, District, Region...">${esc(existing?.address || '')}</textarea></label>
      <div class="grid-2" style="gap:10px;">
        <label class="field"><span>${isEdit ? 'New Password (optional)' : 'Password *'}</span><input id="tm-pass" name="member_password" autocomplete="new-password" type="password" minlength="8" ${isEdit ? '' : 'required'} placeholder="${isEdit ? 'Leave blank to keep' : 'Min. 8 characters'}" /></label>
        <label class="field"><span>KYC Status</span>
          <select id="tm-kyc">
            ${['Approved', 'Pending', 'Rejected'].map((k) => `<option value="${k}" ${(existing?.kycStatus || 'Approved') === k ? 'selected' : ''}>${k}</option>`).join('')}
          </select>
        </label>
      </div>
      <div class="field">
        <span>Allowed Modules (Tasks)</span>
        <div class="checkbox-row">
          ${['All Modules', 'Recce', 'Baseline', 'Rehab', 'New Borehole', 'WASH', 'Chlorination', 'LSC', 'Water Testing'].map((mod) => `
            <label class="checkbox-pill">
              <input type="checkbox" name="tm-mod" value="${mod}" ${currentMods.has(mod) ? 'checked' : ''} />
              ${mod}
            </label>`).join('')}
        </div>
        <div class="muted small" style="margin-top:4px;">Uncheck <strong>All Modules</strong> to restrict this member to specific tasks. Unchecked tasks (e.g. Rehab, WASH, Chlorination, LSC, Water Testing) will be locked in the mobile app.</div>
      </div>
      ${isEdit ? `
      <label class="checkbox-pill" style="margin-bottom:14px;">
        <input id="tm-active" type="checkbox" ${existing.active ? 'checked' : ''} /> Account Active
      </label>` : ''}
      <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;margin-top:8px;">
        ${isEdit ? `<button type="button" id="tm-delete-btn" class="btn btn-danger-outline btn-sm">Delete / Deactivate</button>` : '<span></span>'}
        <button class="btn btn-primary" type="submit" id="tm-submit-btn">${isEdit ? 'Save Changes' : 'Create Team Member'}</button>
      </div>
    </form>`;

  const modalBody = document.getElementById('quick-modal-body');
  bindAvatarFallbacks(modalBody);
  document.getElementById('quick-modal').classList.remove('hidden');

  const previewEl = document.getElementById('tm-photo-preview');
  const fileInput = document.getElementById('tm-photo-file');
  const pickBtn = document.getElementById('tm-photo-pick-btn');
  const removeBtn = document.getElementById('tm-photo-remove-btn');
  const nameInput = document.getElementById('tm-name');

  const renderPreviewInitials = () => {
    const label = initials(nameInput.value.trim() || 'TM');
    previewEl.textContent = label;
  };

  nameInput?.addEventListener('input', () => {
    if (!previewEl.querySelector('img')) renderPreviewInitials();
  });

  const modChecks = [...document.querySelectorAll('input[name="tm-mod"]')];
  const allModCb = modChecks.find((cb) => cb.value === 'All Modules');
  modChecks.forEach((cb) => {
    cb.addEventListener('change', () => {
      if (cb === allModCb && cb.checked) {
        modChecks.forEach((other) => { if (other !== allModCb) other.checked = false; });
      } else if (cb !== allModCb && cb.checked && allModCb) {
        allModCb.checked = false;
      }
    });
  });

  pickBtn?.addEventListener('click', () => fileInput?.click());

  fileInput?.addEventListener('change', async () => {
    const file = fileInput.files?.[0];
    if (!file) return;
    try {
      const processed = await compressProfileImageFile(file);
      pendingPhotoBase64 = processed.base64;
      pendingPhotoType = processed.contentType;
      removeExistingPhoto = false;
      previewEl.innerHTML = '';
      const img = document.createElement('img');
      img.src = processed.dataUrl;
      img.alt = 'Profile photo preview';
      previewEl.appendChild(img);
      pickBtn.textContent = 'Change Photo';
      removeBtn.classList.remove('hidden');
    } catch (err) {
      toast(err.message, true);
      fileInput.value = '';
    }
  });

  removeBtn?.addEventListener('click', () => {
    pendingPhotoBase64 = '';
    removeExistingPhoto = true;
    if (fileInput) fileInput.value = '';
    renderPreviewInitials();
    pickBtn.textContent = 'Upload Photo';
    removeBtn.classList.add('hidden');
  });

  document.getElementById('tm-delete-btn')?.addEventListener('click', async () => {
    if (!confirm(`Remove or deactivate ${existing.fullName}?`)) return;
    try {
      const res = await api(`/api/users/${encodeURIComponent(existing.id)}`, { method: 'DELETE' });
      document.getElementById('quick-modal').classList.add('hidden');
      toast(res.deactivated ? 'Member deactivated (surveys preserved).' : 'Team member deleted.');
      await loadReferenceData();
      await loadTeamMembers();
    } catch (err) {
      toast(err.message, true);
    }
  });

  document.getElementById('tm-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const submitBtn = document.getElementById('tm-submit-btn');
    const origText = submitBtn.textContent;
    submitBtn.disabled = true;
    submitBtn.textContent = pendingPhotoBase64 ? 'Uploading...' : 'Saving...';

    const mods = [...document.querySelectorAll('input[name="tm-mod"]:checked')].map((el) => el.value);
    const defaultPrjs = state.projects.length ? state.projects.map((p) => p.id) : ['prj-tz-01'];
    const payload = {
      fullName: document.getElementById('tm-name').value.trim(),
      email: document.getElementById('tm-email').value.trim(),
      phone: document.getElementById('tm-phone').value.trim(),
      address: document.getElementById('tm-address').value.trim(),
      kycStatus: document.getElementById('tm-kyc').value,
      allowedModules: mods.length ? mods : ['All Modules'],
      assignedProjectIds: defaultPrjs,
    };
    const pw = document.getElementById('tm-pass').value.trim();
    if (pw) payload.password = pw;
    if (pendingPhotoBase64) {
      payload.photoBase64 = pendingPhotoBase64;
      payload.photoContentType = pendingPhotoType;
    } else if (isEdit && removeExistingPhoto) {
      payload.removePhoto = true;
    }

    try {
      if (isEdit) {
        payload.active = document.getElementById('tm-active').checked;
        const res = await api(`/api/users/${encodeURIComponent(existing.id)}`, {
          method: 'PATCH',
          body: JSON.stringify(payload),
        });
        if (!res.user && !res.updated) {
          throw new Error('Update not saved. Please re-deploy the updated Google Apps Script (Code.gs) as a New version.');
        }
        toast('Team member updated.');
      } else {
        payload.username = document.getElementById('tm-user').value.trim();
        payload.role = 'surveyor';
        const res = await api('/api/users', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        if (!res.user && !res.created) {
          throw new Error('Member was not saved. Please re-deploy the updated Google Apps Script (Code.gs) as a New version.');
        }
        toast('Team member added.');
      }
      document.getElementById('quick-modal').classList.add('hidden');
      await loadReferenceData();
      await loadTeamMembers();
    } catch (err) {
      toast(err.message, true);
      submitBtn.disabled = false;
      submitBtn.textContent = origText;
    }
  });
}

// ----- Event Binding -----
document.getElementById('login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const errEl = document.getElementById('login-error');
  errEl.classList.add('hidden');
  try {
    const username = document.getElementById('login-username').value.trim();
    const password = document.getElementById('login-password').value;
    let json = null;
    if (isAppsScriptMode()) {
      json = await callAppsScript('login', { username, password }, 'POST');
    } else if (!API_BASE && window.location.hostname.endsWith('github.io')) {
      throw new Error('Google Drive dataset URL is not connected yet. Paste your Google Apps Script Web App URL to finish connecting.');
    } else {
      const res = await fetch(apiUrl('/api/auth/login'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password }),
      });
      const text = await res.text();
      try { json = JSON.parse(text); } catch {}
      if (!res.ok) throw new Error(json?.error || `Login failed (HTTP ${res.status})`);
    }
    if (String(json?.user?.role || '').toLowerCase() !== 'admin') {
      if (json?.token && isAppsScriptMode() && API_BASE) {
        fetch(API_BASE, {
          method: 'POST',
          headers: { 'Content-Type': 'text/plain;charset=utf-8' },
          body: JSON.stringify({ action: 'logout', token: json.token }),
        }).catch(() => {});
      }
      throw new Error('Access denied. This dashboard is restricted to administrators. Surveyors should use the AQWA Tanzania mobile app.');
    }
    state.token = json.token;
    state.user = json.user;
    localStorage.setItem('tz_survey_token', json.token);
    localStorage.setItem('tz_survey_user', JSON.stringify(json.user));
    document.getElementById('login-password').value = '';
    await initApp();
  } catch (err) {
    const pwEl = document.getElementById('login-password');
    if (pwEl) pwEl.value = '';
    errEl.textContent = err.message;
    errEl.classList.remove('hidden');
  }
});

document.getElementById('logout-btn').addEventListener('click', logout);
document.getElementById('refresh-btn').addEventListener('click', async () => {
  state.lastRefLoadedAt = 0;
  await Promise.all([loadReferenceData(), switchSection(state.section)]);
  toast('Dashboard refreshed.');
});

document.querySelectorAll('#main-nav .nav-item').forEach((btn) => {
  btn.addEventListener('click', () => switchSection(btn.dataset.section));
});

// Collapsible Sidebar (Icon-Only Rail)
(function initSidebarToggle() {
  const shell = document.getElementById('app-shell');
  const toggleBtn = document.getElementById('sidebar-toggle-btn');
  if (!shell || !toggleBtn) return;
  const KEY = 'oyu_sidebar_collapsed_v1';
  const apply = (collapsed) => {
    shell.classList.toggle('sidebar-collapsed', collapsed);
    toggleBtn.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
    toggleBtn.setAttribute('aria-label', collapsed ? 'Expand sidebar' : 'Collapse sidebar');
    toggleBtn.setAttribute('title', collapsed ? 'Expand sidebar' : 'Collapse sidebar');
    const badgeEl = document.getElementById('onedrive-badge');
    const statusRow = badgeEl?.closest('.status-row');
    if (statusRow && badgeEl) statusRow.title = badgeEl.textContent || '';
  };
  let saved = false;
  try { saved = localStorage.getItem(KEY) === '1'; } catch {}
  apply(saved);
  toggleBtn.addEventListener('click', () => {
    const next = !shell.classList.contains('sidebar-collapsed');
    apply(next);
    try { localStorage.setItem(KEY, next ? '1' : '0'); } catch {}
    setTimeout(() => window.dispatchEvent(new Event('resize')), 260);
  });
})();

// Basemap switcher buttons (Overview & Boreholes maps)
document.querySelectorAll('[data-basemap-group]').forEach((group) => {
  const mapId = group.dataset.basemapGroup;
  group.querySelectorAll('[data-basemap]').forEach((btn) => {
    btn.addEventListener('click', () => {
      group.querySelectorAll('[data-basemap]').forEach((b) => b.classList.toggle('active', b === btn));
      window.GisMap.setBasemap(mapId, btn.dataset.basemap);
    });
  });
});

// Fit All buttons
document.querySelectorAll('[data-fit-map]').forEach((btn) => {
  btn.addEventListener('click', () => window.GisMap.fitAll(btn.dataset.fitMap));
});

// Boundary panel visibility toggle buttons
document.querySelectorAll('[data-toggle-boundaries-panel]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const mapId = btn.dataset.toggleBoundariesPanel;
    const panel = document.querySelector(`[data-boundary-panel="${mapId}"]`);
    if (!panel) return;
    const isHidden = panel.classList.toggle('hidden');
    btn.classList.toggle('btn-primary', !isHidden);
    btn.classList.toggle('btn-outline', isHidden);
  });
});

function syncBoundaryAllButton(mapId) {
  const allBtn = document.querySelector(`[data-boundary-all="${mapId}"]`);
  if (!allBtn) return;
  const checks = Array.from(document.querySelectorAll(`[data-boundary-tier][data-map-id="${mapId}"]`));
  const anyOn = checks.some((cb) => cb.checked);
  allBtn.textContent = anyOn ? 'Off' : 'On';
}

// Individual boundary tier checkboxes
document.querySelectorAll('[data-boundary-tier][data-map-id]').forEach((cb) => {
  cb.addEventListener('change', async () => {
    const mapId = cb.dataset.mapId;
    const tier = cb.dataset.boundaryTier;
    const enabled = cb.checked;
    const statusEl = document.querySelector(`[data-boundary-status="${mapId}:${tier}"]`);
    syncBoundaryAllButton(mapId);

    if (enabled && statusEl) statusEl.textContent = '…';
    try {
      await window.GisMap.setBoundaryTier(mapId, tier, enabled);
      if (statusEl) statusEl.textContent = '';
    } catch (err) {
      console.error('Failed to load boundary tier:', tier, err);
      cb.checked = false;
      syncBoundaryAllButton(mapId);
      if (statusEl) statusEl.textContent = 'Err';
    }
  });
});

// Quick Off / On toggle for all boundary tiers in a panel
document.querySelectorAll('[data-boundary-all]').forEach((btn) => {
  btn.addEventListener('click', async () => {
    const mapId = btn.dataset.boundaryAll;
    const checks = Array.from(document.querySelectorAll(`[data-boundary-tier][data-map-id="${mapId}"]`));
    const anyOn = checks.some((cb) => cb.checked);
    const statusEl = document.querySelector(`[data-boundary-status="${mapId}:adm3"]`);

    if (anyOn) {
      checks.forEach((cb) => { cb.checked = false; });
      if (statusEl) statusEl.textContent = '';
      await window.GisMap.setAllBoundaries(mapId, false);
    } else {
      checks.forEach((cb) => {
        cb.checked = cb.dataset.boundaryTier === 'adm1' || cb.dataset.boundaryTier === 'adm2';
      });
      await window.GisMap.setAllBoundaries(mapId, true);
    }
    syncBoundaryAllButton(mapId);
  });
});

// Overview survey pins toggle
document.getElementById('ov-toggle-surveys')?.addEventListener('click', (e) => {
  state.overviewShowSurveys = !state.overviewShowSurveys;
  const btn = e.currentTarget;
  btn.classList.toggle('btn-primary', state.overviewShowSurveys);
  btn.classList.toggle('btn-outline', !state.overviewShowSurveys);
  window.GisMap.renderSurveyPoints('overview-map', state.overviewSurveys, {
    visible: state.overviewShowSurveys,
  });
});

// Borehole & GIS Map multi-select type filter pills (synced between map header and table header)
document.querySelectorAll('#bh-status-filters [data-bh-status], #bh-table-type-filters [data-bh-status]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const val = String(btn.dataset.bhStatus || '').toUpperCase();
    if (!state.bhSelectedTypes) state.bhSelectedTypes = new Set();
    if (!val) {
      state.bhSelectedTypes.clear();
    } else if (state.bhSelectedTypes.has(val)) {
      state.bhSelectedTypes.delete(val);
    } else {
      state.bhSelectedTypes.add(val);
      // If all 3 types are selected manually, normalize to "All" so unregistered boreholes also show.
      if (state.bhSelectedTypes.size === 3) {
        state.bhSelectedTypes.clear();
      }
    }
    state.bhStatusFilter = [...state.bhSelectedTypes].join(',');
    syncBhTypeFilterPills();
    loadBoreholes();
  });
});

// Fullscreen map toggle
document.getElementById('bh-fullscreen-btn')?.addEventListener('click', (e) => {
  const card = document.getElementById('borehole-map-card');
  const isFull = card.classList.toggle('map-fullscreen');
  e.currentTarget.textContent = isFull ? 'Exit Fullscreen' : 'Expand';
  window.GisMap.invalidate('borehole-map');
});

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    const card = document.getElementById('borehole-map-card');
    if (card?.classList.contains('map-fullscreen')) {
      card.classList.remove('map-fullscreen');
      const btn = document.getElementById('bh-fullscreen-btn');
      if (btn) btn.textContent = 'Expand';
      window.GisMap.invalidate('borehole-map');
    }
  }
});

document.getElementById('breadcrumb-home')?.addEventListener('click', () => switchSection('home'));
document.querySelectorAll('[data-hm-nav]').forEach((btn) => {
  btn.addEventListener('click', () => switchSection(btn.dataset.hmNav));
});
document.querySelectorAll('[data-hm-stage]').forEach((btn) => {
  btn.addEventListener('click', () => renderHomeStageDetail(btn.dataset.hmStage));
});
document.getElementById('ov-view-all-surveys')?.addEventListener('click', () => switchSection('surveys'));
document.querySelectorAll('#activity-mode-toggle .chip').forEach((btn) => {
  btn.addEventListener('click', () => {
    state.activityMode = btn.dataset.actMode || 'daily';
    document.querySelectorAll('#activity-mode-toggle .chip').forEach((b) => b.classList.toggle('active', b === btn));
    if (state.lastOverviewData) renderOverviewActivityBlock(state.lastOverviewData);
  });
});
let _ovResizeTimer = null;
window.addEventListener('resize', () => {
  if (state.section !== 'overview' || !state.lastOverviewData) return;
  clearTimeout(_ovResizeTimer);
  _ovResizeTimer = setTimeout(() => {
    renderOverviewActivityBlock(state.lastOverviewData);
  }, 150);
});

['srv-search', 'srv-type', 'srv-approval', 'srv-status', 'srv-assigned', 'srv-province', 'srv-district', 'srv-council', 'srv-surveyor', 'srv-from', 'srv-to'].forEach((id) => {
  const el = document.getElementById(id);
  if (!el) return;
  el.addEventListener(id === 'srv-search' ? 'input' : 'change', () => {
    if (id === 'srv-province') syncSurveyDistrictDropdown();
    if (id === 'srv-district') syncSurveyCouncilDropdown();
    loadSurveys();
  });
});
document.getElementById('srv-clear-filters').addEventListener('click', () => {
  ['srv-search', 'srv-type', 'srv-approval', 'srv-status', 'srv-assigned', 'srv-province', 'srv-district', 'srv-council', 'srv-surveyor', 'srv-from', 'srv-to'].forEach((id) => {
    const el = document.getElementById(id);
    if (el) el.value = '';
  });
  syncSurveyDistrictDropdown();
  loadSurveys();
});

// ----- Audit Logs -----
let _auditLogsCache = [];

function formatAuditTime(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso).slice(0, 19).replace('T', ' ');
  return d.toLocaleString(undefined, {
    year: 'numeric', month: 'short', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
  });
}

function auditStatusPill(status) {
  const s = String(status || 'success').toLowerCase();
  if (s === 'error') return '<span class="pill pill-status-failed">Error</span>';
  if (s === 'warning') return '<span class="pill pill-status-pending">Warning</span>';
  return '<span class="pill pill-status-completed">Success</span>';
}

function openAuditLogDetail(entry) {
  if (!entry) return;
  document.getElementById('quick-modal-title').textContent = `Audit Event — ${entry.action}`;
  const detailsText = entry.details && Object.keys(entry.details).length
    ? JSON.stringify(entry.details, null, 2)
    : '{}';
  document.getElementById('quick-modal-body').innerHTML = `
    <dl class="detail-kv">
      <dt>Event ID</dt><dd><code>${esc(entry.id || '—')}</code></dd>
      <dt>Timestamp</dt><dd>${esc(formatAuditTime(entry.timestamp))}<div class="muted small">${esc(entry.timestamp || '')}</div></dd>
      <dt>Actor</dt><dd><strong>${esc(entry.actorName || 'System')}</strong> <span class="muted">(${esc(entry.actorRole || 'system')})</span>${entry.actorId ? `<div class="muted small">ID: ${esc(entry.actorId)}</div>` : ''}</dd>
      <dt>Category</dt><dd><span class="audit-cat-pill audit-cat-${esc(entry.category || 'SYSTEM')}">${esc(entry.category || 'SYSTEM')}</span></dd>
      <dt>Action</dt><dd><span class="audit-action-code">${esc(entry.action || '')}</span></dd>
      <dt>Target</dt><dd>${esc([entry.entityType, entry.entityId].filter(Boolean).join(': ') || '—')}</dd>
      <dt>Status</dt><dd>${auditStatusPill(entry.status)}</dd>
      <dt>Summary</dt><dd>${esc(entry.summary || '—')}</dd>
    </dl>
    <div class="modal-section-title" style="margin-top:14px;">Metadata</div>
    <pre class="audit-details-pre">${esc(detailsText)}</pre>
  `;
  document.getElementById('quick-modal').classList.remove('hidden');
}

function exportAuditLogsCsv() {
  if (!_auditLogsCache.length) {
    toast('No audit log rows to export.', true);
    return;
  }
  const cols = ['id', 'timestamp', 'actorName', 'actorRole', 'actorId', 'category', 'action', 'entityType', 'entityId', 'status', 'summary', 'details'];
  const csvEsc = (v) => {
    const raw = typeof v === 'object' ? JSON.stringify(v) : String(v ?? '');
    const safe = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
    return `"${safe.replaceAll('"', '""')}"`;
  };
  const lines = [cols.join(',')];
  for (const r of _auditLogsCache) {
    lines.push(cols.map((c) => csvEsc(r[c])).join(','));
  }
  const blob = new Blob([lines.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `audit-logs-${new Date().toISOString().slice(0, 10)}.csv`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
  toast(`Exported ${_auditLogsCache.length} audit log events.`);
}

async function loadAuditLogs() {
  const banner = document.getElementById('audit-status-banner');
  const tbody = document.querySelector('#audit-table tbody');
  const countEl = document.getElementById('audit-count');
  if (!tbody) return;

  const qs = new URLSearchParams();
  qs.set('limit', '300');
  const search = (document.getElementById('audit-search')?.value || '').trim();
  const category = (document.getElementById('audit-category')?.value || '').trim();
  const status = (document.getElementById('audit-status')?.value || '').trim();
  const from = (document.getElementById('audit-from')?.value || '').trim();
  const to = (document.getElementById('audit-to')?.value || '').trim();
  if (search) qs.set('search', search);
  if (category) qs.set('category', category);
  if (status) qs.set('status', status);
  if (from) qs.set('from', from);
  if (to) qs.set('to', to);

  try {
    const res = await api(`/api/audit-logs?${qs.toString()}`);
    if (banner) {
      banner.classList.add('hidden');
      banner.textContent = '';
    }
    const logs = Array.isArray(res?.logs) ? res.logs : [];
    const counts = res?.counts || {};
    _auditLogsCache = logs;

    document.getElementById('audit-kpi-total').textContent = counts.total ?? logs.length;
    document.getElementById('audit-kpi-auth').textContent = counts.auth ?? logs.filter((x) => x.category === 'AUTH').length;
    document.getElementById('audit-kpi-survey').textContent = counts.survey ?? logs.filter((x) => x.category === 'SURVEY').length;
    document.getElementById('audit-kpi-alerts').textContent = (counts.warnings || 0) + (counts.errors || 0);

    if (countEl) {
      countEl.textContent = `Showing ${logs.length} of ${res?.total ?? logs.length} event${(res?.total ?? logs.length) === 1 ? '' : 's'}`;
    }

    if (!logs.length) {
      tbody.innerHTML = '<tr><td colspan="7" class="muted" style="text-align:center;padding:36px;">No audit events match the current filters.</td></tr>';
      return;
    }

    tbody.innerHTML = logs.map((e, i) => `
      <tr class="audit-row" data-audit-idx="${i}">
        <td style="white-space:nowrap;font-size:0.78rem;">${esc(formatAuditTime(e.timestamp))}</td>
        <td>
          <div style="font-weight:600;font-size:0.82rem;color:var(--text);">${esc(e.actorName || 'System')}</div>
          <div class="muted" style="font-size:0.68rem;text-transform:uppercase;">${esc(e.actorRole || 'system')}</div>
        </td>
        <td><span class="audit-cat-pill audit-cat-${esc(e.category || 'SYSTEM')}">${esc(e.category || 'SYSTEM')}</span></td>
        <td><span class="audit-action-code">${esc(e.action || '')}</span></td>
        <td style="font-size:0.78rem;white-space:nowrap;">${esc([e.entityType, e.entityId].filter(Boolean).join(': ') || '—')}</td>
        <td style="max-width:340px;font-size:0.8rem;">${esc(e.summary || '—')}</td>
        <td style="text-align:right;white-space:nowrap;">${auditStatusPill(e.status)}</td>
      </tr>`).join('');

    tbody.querySelectorAll('[data-audit-idx]').forEach((row) => {
      row.addEventListener('click', () => {
        const entry = _auditLogsCache[Number(row.dataset.auditIdx)];
        if (entry) openAuditLogDetail(entry);
      });
    });
  } catch (err) {
    _auditLogsCache = [];
    if (banner) {
      banner.classList.remove('hidden');
      banner.textContent = /not found|404/i.test(String(err.message || ''))
        ? 'Backend audit log endpoint is not live yet. Paste and redeploy the updated Code.gs as a New version in Google Apps Script.'
        : `Could not load audit logs: ${err.message}`;
    }
    tbody.innerHTML = '<tr><td colspan="7" class="muted" style="text-align:center;padding:36px;">Audit logs unavailable until the updated backend is deployed.</td></tr>';
  }
}

['audit-search', 'audit-category', 'audit-status', 'audit-from', 'audit-to'].forEach((id) => {
  const el = document.getElementById(id);
  if (!el) return;
  el.addEventListener(id === 'audit-search' ? 'input' : 'change', () => {
    clearTimeout(window._auditSearchTimer);
    window._auditSearchTimer = setTimeout(() => loadAuditLogs(), id === 'audit-search' ? 220 : 0);
  });
});

document.getElementById('audit-clear-btn')?.addEventListener('click', () => {
  ['audit-search', 'audit-category', 'audit-status', 'audit-from', 'audit-to'].forEach((id) => {
    const el = document.getElementById(id);
    if (el) el.value = '';
  });
  loadAuditLogs();
});

document.getElementById('audit-refresh-btn')?.addEventListener('click', () => loadAuditLogs());
document.getElementById('audit-export-btn')?.addEventListener('click', exportAuditLogsCsv);
document.getElementById('audit-auto-refresh')?.addEventListener('change', (e) => {
  if (_auditRefreshTimer) {
    clearInterval(_auditRefreshTimer);
    _auditRefreshTimer = null;
  }
  if (e.target.checked && state.section === 'audit-logs') {
    _auditRefreshTimer = setInterval(() => {
      if (state.section === 'audit-logs') loadAuditLogs();
    }, 30000);
    toast('Audit Logs auto-refresh enabled (every 30s).');
  }
});

// ----- Admin Control -----
async function loadAdmins(forceRefresh = false) {
  const tbody = document.querySelector('#admins-table tbody');
  if (!tbody) return;
  try {
    if (forceRefresh || !state.users.length) {
      const res = await api('/api/users');
      state.users = res.users || [];
      state.lastRefLoadedAt = Date.now();
    }
  } catch (err) {
    tbody.innerHTML = `<tr><td colspan="7" class="muted" style="text-align:center;padding:36px;">Could not load admins: ${esc(err.message)}</td></tr>`;
    return;
  }

  const adminsAll = state.users.filter((u) => String(u.role || '').toLowerCase() === 'admin');
  const activeCount = adminsAll.filter((u) => u.active).length;
  const inactiveCount = adminsAll.length - activeCount;
  document.getElementById('admins-kpi-total').textContent = adminsAll.length;
  document.getElementById('admins-kpi-active').textContent = activeCount;
  document.getElementById('admins-kpi-inactive').textContent = inactiveCount;

  const q = (document.getElementById('admins-search')?.value || '').trim().toLowerCase();
  const statusFilter = document.getElementById('admins-filter-status')?.value || '';
  const filtered = adminsAll.filter((a) => {
    if (statusFilter === 'active' && !a.active) return false;
    if (statusFilter === 'inactive' && a.active) return false;
    if (q) {
      const hay = `${a.fullName} ${a.username} ${a.email || ''} ${a.phone || ''} ${a.address || ''}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  if (!filtered.length) {
    tbody.innerHTML = '<tr><td colspan="7" class="muted" style="text-align:center;padding:36px;">No administrators match the current filters.</td></tr>';
    return;
  }

  const currentUserId = String(state.user?.id || '');
  tbody.innerHTML = filtered.map((a) => {
    const isSelf = String(a.id) === currentUserId;
    const isPrimary = String(a.id) === 'usr-admin';
    const avatarUrls = a.photoUrl ? getPhotoDisplayUrls(a.photoUrl) : null;
    const avatarInner = avatarUrls?.primary
      ? `<img class="member-avatar-img" src="${esc(avatarUrls.primary)}" data-avatar-fb1="${esc(avatarUrls.fallback1)}" data-avatar-fb2="${esc(avatarUrls.fallback2)}" data-avatar-initials="${esc(initials(a.fullName))}" alt="${esc(a.fullName)}" />`
      : esc(initials(a.fullName));
    const badges = `${isPrimary ? '<span class="admin-badge admin-badge-primary">Primary</span>' : ''}${isSelf ? '<span class="admin-badge admin-badge-you">You</span>' : ''}`;
    const createdStr = a.createdAt ? String(a.createdAt).slice(0, 10) : '—';
    return `<tr>
      <td>
        <div class="member-cell">
          <div class="member-avatar">${avatarInner}</div>
          <div>
            <div class="member-name">${esc(a.fullName)}${badges}</div>
            <div class="member-sub">${a.address ? esc(a.address.slice(0, 34)) : 'Administrator'}</div>
          </div>
        </div>
      </td>
      <td>
        <div style="font-size:0.82rem;font-weight:500;">${esc(a.email || '—')}</div>
        <div class="muted" style="font-size:0.72rem;">@${esc(a.username)}</div>
      </td>
      <td>${a.phone ? esc(a.phone) : '<span class="muted">—</span>'}</td>
      <td>
        <span class="creator-pill">
          <svg class="icon icon-sm" style="width:12px;height:12px;" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10Z" />
          </svg>
          ${esc(a.createdBy || 'System')}
        </span>
      </td>
      <td style="font-size:0.78rem;white-space:nowrap;">${esc(createdStr)}</td>
      <td><span class="pill ${a.active ? 'pill-status-completed' : 'pill-status-failed'}">${a.active ? 'Active' : 'Inactive'}</span></td>
      <td style="text-align:right;white-space:nowrap;">
        <button type="button" class="btn-manage" data-admin-manage="${esc(a.id)}">Manage</button>
      </td>
    </tr>`;
  }).join('');

  bindAvatarFallbacks(tbody);
  tbody.querySelectorAll('[data-admin-manage]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = state.users.find((x) => String(x.id) === String(btn.dataset.adminManage));
      if (target) openAdminModal(target);
    });
  });
}

function openAdminModal(existing = null) {
  const isEdit = Boolean(existing);
  const isSelf = isEdit && String(existing.id) === String(state.user?.id || '');
  const isPrimary = isEdit && String(existing.id) === 'usr-admin';
  let pendingPhotoBase64 = '';
  let pendingPhotoType = 'image/jpeg';
  let removeExistingPhoto = false;
  const existingPhotoUrls = existing?.photoUrl ? getPhotoDisplayUrls(existing.photoUrl) : null;
  const hasInitialPhoto = Boolean(existingPhotoUrls?.primary);
  const initialLetters = initials(existing?.fullName || 'AD');

  document.getElementById('quick-modal-title').textContent = isEdit ? `Manage Admin — ${existing.fullName}` : 'Add Dashboard Admin';
  document.getElementById('quick-modal-body').innerHTML = `
    <form id="adm-form" autocomplete="off">
      <div class="tm-photo-section">
        <div class="tm-photo-preview" id="adm-photo-preview">
          ${hasInitialPhoto
            ? `<img src="${esc(existingPhotoUrls.primary)}" data-avatar-fb1="${esc(existingPhotoUrls.fallback1)}" data-avatar-fb2="${esc(existingPhotoUrls.fallback2)}" data-avatar-initials="${esc(initialLetters)}" alt="${esc(existing?.fullName || 'Admin photo')}" />`
            : esc(initialLetters)}
        </div>
        <div class="tm-photo-meta">
          <div class="tm-photo-title">Profile Photo</div>
          <div class="tm-photo-actions">
            <input id="adm-photo-file" type="file" accept="image/jpeg,image/png,image/webp" class="hidden" />
            <button type="button" id="adm-photo-pick-btn" class="btn btn-outline btn-xs">${hasInitialPhoto ? 'Change Photo' : 'Upload Photo'}</button>
            <button type="button" id="adm-photo-remove-btn" class="btn btn-danger-outline btn-xs ${hasInitialPhoto ? '' : 'hidden'}">Remove</button>
          </div>
          <div class="tm-photo-hint">JPG, PNG, or WebP · Optional (auto-resized)</div>
        </div>
      </div>
      <div style="padding:8px 10px;border-radius:8px;background:#f3e8ff;color:#5b21b6;font-size:0.75rem;margin-bottom:12px;">
        <strong>Full Dashboard Access:</strong> Administrators can manage surveys, approvals, boreholes, team members, audit logs, and other admins.
      </div>
      <div class="grid-2" style="gap:10px;">
        <label class="field"><span>Full Name *</span><input id="adm-name" autocomplete="off" required value="${esc(existing?.fullName || '')}" placeholder="Amina Hassan" /></label>
        <label class="field"><span>Username *</span><input id="adm-user" autocomplete="off" ${isEdit ? 'disabled' : 'required'} value="${esc(existing?.username || '')}" placeholder="admin.amina" /></label>
      </div>
      <div class="grid-2" style="gap:10px;">
        <label class="field"><span>Email *</span><input id="adm-email" autocomplete="off" type="email" required value="${esc(existing?.email || '')}" placeholder="admin@oyugreen.com" /></label>
        <label class="field"><span>Phone</span><input id="adm-phone" autocomplete="off" value="${esc(existing?.phone || '')}" placeholder="+255 7..." /></label>
      </div>
      <label class="field"><span>Address</span><textarea id="adm-address" autocomplete="off" rows="2" maxlength="500" placeholder="Office or residential address...">${esc(existing?.address || '')}</textarea></label>
      <label class="field"><span>${isEdit ? 'Reset Password (optional, min. 8 chars)' : 'Password * (min. 8 characters)'}</span><input id="adm-pass" autocomplete="new-password" type="password" minlength="8" ${isEdit ? '' : 'required'} placeholder="${isEdit ? 'Leave blank to keep current password' : 'Strong password (min. 8 chars)'}" /></label>
      ${isEdit ? `
      <label class="checkbox-pill" style="margin-bottom:14px;${isSelf ? 'opacity:0.6;' : ''}">
        <input id="adm-active" type="checkbox" ${existing.active ? 'checked' : ''} ${isSelf ? 'disabled' : ''} /> Account Active ${isSelf ? '(cannot deactivate yourself)' : ''}
      </label>` : ''}
      <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;margin-top:8px;">
        ${isEdit && !isSelf && !isPrimary ? '<button type="button" id="adm-delete-btn" class="btn btn-danger-outline btn-sm">Delete / Deactivate</button>' : '<span></span>'}
        <button class="btn btn-primary" type="submit" id="adm-submit-btn">${isEdit ? 'Save Admin Changes' : 'Create Admin Account'}</button>
      </div>
    </form>`;

  const modalBody = document.getElementById('quick-modal-body');
  bindAvatarFallbacks(modalBody);
  document.getElementById('quick-modal').classList.remove('hidden');

  const previewEl = document.getElementById('adm-photo-preview');
  const fileInput = document.getElementById('adm-photo-file');
  const pickBtn = document.getElementById('adm-photo-pick-btn');
  const removeBtn = document.getElementById('adm-photo-remove-btn');
  const nameInput = document.getElementById('adm-name');

  nameInput?.addEventListener('input', () => {
    if (!previewEl.querySelector('img')) previewEl.textContent = initials(nameInput.value.trim() || 'AD');
  });
  pickBtn?.addEventListener('click', () => fileInput?.click());
  fileInput?.addEventListener('change', async () => {
    const file = fileInput.files?.[0];
    if (!file) return;
    try {
      const processed = await compressProfileImageFile(file);
      pendingPhotoBase64 = processed.base64;
      pendingPhotoType = processed.contentType;
      removeExistingPhoto = false;
      previewEl.innerHTML = '';
      const img = document.createElement('img');
      img.src = processed.dataUrl;
      img.alt = 'Admin photo preview';
      previewEl.appendChild(img);
      pickBtn.textContent = 'Change Photo';
      removeBtn.classList.remove('hidden');
    } catch (err) {
      toast(err.message, true);
      fileInput.value = '';
    }
  });
  removeBtn?.addEventListener('click', () => {
    pendingPhotoBase64 = '';
    removeExistingPhoto = true;
    if (fileInput) fileInput.value = '';
    previewEl.textContent = initials(nameInput.value.trim() || 'AD');
    pickBtn.textContent = 'Upload Photo';
    removeBtn.classList.add('hidden');
  });

  document.getElementById('adm-delete-btn')?.addEventListener('click', async () => {
    if (!confirm(`Delete or deactivate administrator ${existing.fullName}?`)) return;
    try {
      const res = await api(`/api/users/${encodeURIComponent(existing.id)}`, { method: 'DELETE' });
      document.getElementById('quick-modal').classList.add('hidden');
      toast(res.deactivated ? 'Admin deactivated.' : 'Admin account deleted.');
      await loadAdmins(true);
    } catch (err) {
      toast(err.message, true);
    }
  });

  document.getElementById('adm-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const submitBtn = document.getElementById('adm-submit-btn');
    const origText = submitBtn.textContent;
    submitBtn.disabled = true;
    submitBtn.textContent = pendingPhotoBase64 ? 'Uploading...' : 'Saving...';

    const payload = {
      fullName: document.getElementById('adm-name').value.trim(),
      email: document.getElementById('adm-email').value.trim(),
      phone: document.getElementById('adm-phone').value.trim(),
      address: document.getElementById('adm-address').value.trim(),
      kycStatus: 'Approved',
      allowedModules: ['All Modules'],
      assignedProjectIds: state.projects.length ? state.projects.map((p) => p.id) : ['prj-tz-01'],
    };
    const pw = document.getElementById('adm-pass').value.trim();
    if (pw) payload.password = pw;
    if (pendingPhotoBase64) {
      payload.photoBase64 = pendingPhotoBase64;
      payload.photoContentType = pendingPhotoType;
    } else if (isEdit && removeExistingPhoto) {
      payload.removePhoto = true;
    }

    try {
      if (isEdit) {
        if (!isSelf) payload.active = document.getElementById('adm-active').checked;
        const res = await api(`/api/users/${encodeURIComponent(existing.id)}`, {
          method: 'PATCH',
          body: JSON.stringify(payload),
        });
        if (!res.user && !res.updated) {
          throw new Error('Admin update not saved. Ensure updated Code.gs is deployed.');
        }
        if (isSelf && res.user) {
          state.user = res.user;
          document.getElementById('current-user-name').textContent = res.user.fullName;
        }
        toast('Administrator updated.');
      } else {
        payload.username = document.getElementById('adm-user').value.trim();
        payload.role = 'admin';
        const res = await api('/api/users', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        if (!res.user && !res.created) {
          throw new Error('Admin was not created. Ensure updated Code.gs is deployed.');
        }
        toast('New administrator created.');
      }
      document.getElementById('quick-modal').classList.add('hidden');
      await loadAdmins(true);
    } catch (err) {
      toast(err.message, true);
      submitBtn.disabled = false;
      submitBtn.textContent = origText;
    }
  });
}

document.getElementById('admins-add-btn')?.addEventListener('click', () => openAdminModal(null));
document.getElementById('admins-refresh-btn')?.addEventListener('click', () => loadAdmins(true));
document.getElementById('admins-search')?.addEventListener('input', () => loadAdmins(false));
document.getElementById('admins-filter-status')?.addEventListener('change', () => loadAdmins(false));

// ----- Send Mobile Notification Studio -----
const _brcState = {
  audience: 'mobile',
  targetMode: 'all',
  selectedIds: new Set(),
  stats: null,
  history: [],
};

function getBroadcastAudienceUsers() {
  const all = Array.isArray(state.users) ? state.users : [];
  return all.filter((u) => {
    const isAdmin = String(u.role || '').toLowerCase() === 'admin';
    return _brcState.audience === 'admin' ? isAdmin : !isAdmin;
  });
}

function updateBroadcastUiLabels() {
  const isAdminAud = _brcState.audience === 'admin';
  const heading = document.getElementById('brc-form-heading');
  const statsHeading = document.getElementById('brc-stats-heading');
  const sendLabel = document.getElementById('brc-send-label');
  const pickerPanel = document.getElementById('brc-picker-panel');
  const selPill = document.getElementById('brc-selected-pill');

  if (heading) heading.textContent = isAdminAud ? 'Web admin notification form' : 'Mobile push form';
  if (statsHeading) statsHeading.textContent = isAdminAud ? 'Admin delivery status' : 'Mobile delivery status';

  if (document.getElementById('brc-stat-active-lbl')) {
    document.getElementById('brc-stat-active-lbl').textContent = isAdminAud ? 'ACTIVE ADMINS' : 'ACTIVE USERS';
    document.getElementById('brc-stat-devices-lbl').textContent = isAdminAud ? 'ADMIN SESSIONS' : 'MOBILE DEVICES';
    document.getElementById('brc-stat-users-lbl').textContent = isAdminAud ? 'ADMIN USERS' : 'MOBILE USERS';
    document.getElementById('brc-stat-none-lbl').textContent = isAdminAud ? 'NO SESSION' : 'NO MOBILE APP';
  }

  document.querySelectorAll('[data-brc-audience]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.brcAudience === _brcState.audience);
  });
  document.querySelectorAll('[data-brc-mode]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.brcMode === _brcState.targetMode);
  });

  if (pickerPanel) pickerPanel.classList.toggle('hidden', _brcState.targetMode !== 'selected');
  if (selPill) selPill.textContent = `${_brcState.selectedIds.size} selected`;

  if (sendLabel) {
    if (_brcState.targetMode === 'selected') {
      const n = _brcState.selectedIds.size;
      const targetWord = isAdminAud ? 'admin' : 'user';
      sendLabel.textContent = n > 0
        ? `Send to ${n} selected ${targetWord}${n === 1 ? '' : 's'}`
        : `Select ${targetWord}s to send`;
    } else {
      sendLabel.textContent = isAdminAud ? 'Send to web admins' : 'Send to mobile apps';
    }
  }
}

function renderBroadcastStats(stats) {
  const isAdminAud = _brcState.audience === 'admin';
  const s = stats || {};
  const setVal = (id, val) => {
    const el = document.getElementById(id);
    if (el) el.textContent = String(Number(val || 0));
  };
  if (isAdminAud) {
    setVal('brc-stat-active', s.activeAdmins);
    setVal('brc-stat-devices', s.adminSessions);
    setVal('brc-stat-users', s.adminUsers);
    setVal('brc-stat-none', s.noAdminSession);
  } else {
    setVal('brc-stat-active', s.activeUsers);
    setVal('brc-stat-devices', s.mobileDevices);
    setVal('brc-stat-users', s.mobileUsers);
    setVal('brc-stat-none', s.noMobileApp);
  }
}

function renderBroadcastRecipients() {
  const listEl = document.getElementById('brc-recipient-list');
  if (!listEl) return;
  const q = (document.getElementById('brc-recipient-search')?.value || '').trim().toLowerCase();
  const pool = getBroadcastAudienceUsers().filter((u) => {
    if (!q) return true;
    return `${u.fullName || ''} ${u.username || ''} ${u.email || ''}`.toLowerCase().includes(q);
  });

  if (!pool.length) {
    listEl.innerHTML = `<div class="muted small" style="padding:14px;text-align:center;">No ${_brcState.audience === 'admin' ? 'web admins' : 'mobile users'} found.</div>`;
    return;
  }

  listEl.innerHTML = pool.map((u) => {
    const checked = _brcState.selectedIds.has(String(u.id)) ? 'checked' : '';
    const inactiveTag = u.active ? '' : ' (Inactive)';
    return `<label class="brc-user-row">
      <input type="checkbox" data-brc-uid="${esc(u.id)}" ${checked} />
      <div class="brc-user-info">
        <span class="brc-user-name">${esc(u.fullName || u.username)}${esc(inactiveTag)}</span>
        <span class="brc-user-sub">@${esc(u.username || '')}${u.email ? ' · ' + esc(u.email) : ''}</span>
      </div>
    </label>`;
  }).join('');

  listEl.querySelectorAll('[data-brc-uid]').forEach((cb) => {
    cb.addEventListener('change', () => {
      const uid = String(cb.dataset.brcUid);
      if (cb.checked) _brcState.selectedIds.add(uid);
      else _brcState.selectedIds.delete(uid);
      updateBroadcastUiLabels();
    });
  });
}

function renderBroadcastHistory() {
  const tbody = document.querySelector('#brc-history-table tbody');
  if (!tbody) return;
  const items = _brcState.history || [];
  if (!items.length) {
    tbody.innerHTML = '<tr><td colspan="7" class="muted" style="text-align:center;padding:30px;">No notifications sent yet.</td></tr>';
    return;
  }
  tbody.innerHTML = items.map((item) => {
    const audClass = item.audience === 'admin' ? 'brc-aud-admin' : 'brc-aud-mobile';
    const audLabel = item.audience === 'admin' ? 'Web admins' : 'Mobile';
    const recipText = item.targetMode === 'selected'
      ? `${item.targetUserIds?.length || 0} user(s): ${item.targetNames || ''}`
      : (item.targetNames || (item.audience === 'admin' ? 'All Web Admins' : 'All Mobile Users'));
    return `<tr>
      <td style="white-space:nowrap;font-size:0.78rem;">${esc(formatAuditTime(item.createdAt))}</td>
      <td><span class="brc-aud-pill ${audClass}">${esc(audLabel)}</span></td>
      <td style="max-width:210px;font-size:0.78rem;">${esc(recipText)}</td>
      <td style="max-width:340px;">
        <div style="font-weight:600;font-size:0.82rem;color:var(--text);">${esc(item.title || '')}</div>
        <div class="muted" style="font-size:0.76rem;line-height:1.35;">${esc(item.body || '')}</div>
      </td>
      <td style="white-space:nowrap;font-size:0.78rem;">${esc(item.sentByName || 'Admin')}</td>
      <td style="text-align:right;font-variant-numeric:tabular-nums;font-weight:600;">${Number(item.deliveredCount || 0)}</td>
      <td style="text-align:right;white-space:nowrap;">
        <button type="button" class="btn btn-danger-outline btn-xs" data-brc-del="${esc(item.id)}" data-brc-title="${esc(item.title || 'notification')}">Delete</button>
      </td>
    </tr>`;
  }).join('');

  tbody.querySelectorAll('[data-brc-del]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.dataset.brcDel;
      const title = btn.dataset.brcTitle || 'this notification';
      if (!id) return;
      if (!window.confirm(`Delete "${title}" from the backend permanently?`)) return;
      const orig = btn.textContent;
      btn.disabled = true;
      btn.textContent = 'Deleting...';
      try {
        const res = await api(`/api/broadcasts/${encodeURIComponent(id)}`, { method: 'DELETE' });
        _brcState.history = (_brcState.history || []).filter((x) => String(x.id) !== String(id));
        if (res?.stats) {
          _brcState.stats = res.stats;
          renderBroadcastStats(res.stats);
        }
        renderBroadcastHistory();
        toast('Notification deleted from backend.');
      } catch (err) {
        btn.disabled = false;
        btn.textContent = orig;
        toast(err.message || 'Failed to delete notification.', true);
      }
    });
  });
}

async function loadBroadcastStudio(forceUsers = false) {
  const banner = document.getElementById('brc-status-banner');
  updateBroadcastUiLabels();
  try {
    if (forceUsers || !state.users.length) {
      const uRes = await api('/api/users');
      state.users = uRes.users || [];
    }
  } catch {}
  renderBroadcastRecipients();

  try {
    const res = await api('/api/broadcasts');
    if (banner) {
      banner.classList.add('hidden');
      banner.textContent = '';
    }
    _brcState.stats = res?.stats || {};
    _brcState.history = Array.isArray(res?.history) ? res.history : [];
    renderBroadcastStats(_brcState.stats);
    renderBroadcastHistory();
  } catch (err) {
    if (banner) {
      banner.classList.remove('hidden');
      banner.textContent = /not found|404|unknown/i.test(String(err.message || ''))
        ? 'Broadcast notification endpoint is not live yet. Paste and redeploy the updated Code.gs as a New version in Google Apps Script.'
        : `Could not load notification status: ${err.message}`;
    }
    renderBroadcastStats({});
    renderBroadcastHistory();
  }
}

async function sendBroadcast(e) {
  e.preventDefault();
  const title = (document.getElementById('brc-title')?.value || '').trim();
  const body = (document.getElementById('brc-body')?.value || '').trim();
  if (!title || !body) {
    toast('Enter both a title and description.', true);
    return;
  }
  if (_brcState.targetMode === 'selected' && _brcState.selectedIds.size === 0) {
    toast('Select at least one recipient user.', true);
    return;
  }

  const sendBtn = document.getElementById('brc-send-btn');
  if (sendBtn) sendBtn.disabled = true;
  try {
    const payload = {
      audience: _brcState.audience,
      targetMode: _brcState.targetMode,
      targetUserIds: _brcState.targetMode === 'selected' ? Array.from(_brcState.selectedIds) : [],
      title,
      body,
    };
    const res = await api('/api/broadcasts', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    if (!res?.sent && !res?.broadcast) {
      throw new Error('Notification was not saved. Ensure updated Code.gs is deployed.');
    }
    document.getElementById('brc-title').value = '';
    document.getElementById('brc-body').value = '';
    _brcState.selectedIds.clear();
    if (res.stats) _brcState.stats = res.stats;
    if (res.broadcast) _brcState.history = [res.broadcast, ...(_brcState.history || [])];
    updateBroadcastUiLabels();
    renderBroadcastRecipients();
    renderBroadcastStats(_brcState.stats);
    renderBroadcastHistory();
    toast(
      _brcState.audience === 'admin'
        ? 'Notification sent to web admin(s).'
        : 'Notification queued for mobile app delivery on next sync.'
    );
  } catch (err) {
    toast(err.message, true);
  } finally {
    if (sendBtn) sendBtn.disabled = false;
  }
}

async function checkAdminBroadcasts() {
  if (!state.token) return;
  const SEEN_KEY = 'oyu_seen_admin_broadcasts';
  let seen = [];
  try { seen = JSON.parse(localStorage.getItem(SEEN_KEY) || '[]'); } catch { seen = []; }
  const seenSet = new Set(Array.isArray(seen) ? seen.map(String) : []);
  try {
    const res = await api('/api/broadcasts/mine');
    const items = Array.isArray(res?.broadcasts) ? res.broadcasts : [];
    const fresh = items.filter((m) => m?.id && !seenSet.has(String(m.id)));
    if (!fresh.length) return;
    fresh.slice(0, 2).forEach((m) => {
      toast(`${m.title}: ${m.body}`);
    });
    items.forEach((m) => { if (m?.id) seenSet.add(String(m.id)); });
    try { localStorage.setItem(SEEN_KEY, JSON.stringify(Array.from(seenSet).slice(-100))); } catch {}
  } catch {}
}

document.querySelectorAll('[data-brc-audience]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const next = btn.dataset.brcAudience === 'admin' ? 'admin' : 'mobile';
    if (_brcState.audience === next) return;
    _brcState.audience = next;
    _brcState.selectedIds.clear();
    updateBroadcastUiLabels();
    renderBroadcastRecipients();
    renderBroadcastStats(_brcState.stats);
  });
});

document.querySelectorAll('[data-brc-mode]').forEach((btn) => {
  btn.addEventListener('click', () => {
    _brcState.targetMode = btn.dataset.brcMode === 'selected' ? 'selected' : 'all';
    updateBroadcastUiLabels();
    renderBroadcastRecipients();
  });
});

document.getElementById('brc-recipient-search')?.addEventListener('input', () => renderBroadcastRecipients());
document.getElementById('brc-select-all-btn')?.addEventListener('click', () => {
  const q = (document.getElementById('brc-recipient-search')?.value || '').trim().toLowerCase();
  getBroadcastAudienceUsers().forEach((u) => {
    if (!q || `${u.fullName || ''} ${u.username || ''} ${u.email || ''}`.toLowerCase().includes(q)) {
      _brcState.selectedIds.add(String(u.id));
    }
  });
  updateBroadcastUiLabels();
  renderBroadcastRecipients();
});
document.getElementById('brc-clear-sel-btn')?.addEventListener('click', () => {
  _brcState.selectedIds.clear();
  updateBroadcastUiLabels();
  renderBroadcastRecipients();
});
document.getElementById('brc-refresh-btn')?.addEventListener('click', () => loadBroadcastStudio(true));
document.getElementById('brc-form')?.addEventListener('submit', sendBroadcast);

async function syncDrivePhotosFromDashboard(reopenSurveyId = '') {
  try {
    const res = await api('/api/admin/sync-photos', { method: 'POST', body: JSON.stringify({}) });
    if (res && res.ok) {
      toast(`Drive photo sync done: ${res.matchedCount || 0} matched, ${res.linkedCount || 0} newly linked.`);
    } else {
      toast('Update & redeploy Code.gs in Google Apps Script to enable automatic Drive photo linking.', true);
    }
    if (state.section === 'surveys' || reopenSurveyId) {
      await loadSurveys();
    }
    if (state.section === 'overview' || reopenSurveyId) {
      await loadOverview().catch(() => {});
    }
    if (reopenSurveyId) {
      const updated = (state.surveys || []).find((x) => x.surveyId === reopenSurveyId)
        || (state.overviewSurveys || []).find((x) => x.surveyId === reopenSurveyId);
      if (updated) openSurveyDetail(updated, true);
    }
  } catch (err) {
    toast(`Drive photo sync failed: ${err.message}`, true);
  }
}

document.getElementById('export-csv-btn').addEventListener('click', () => openDownloadExportModal('csv'));
document.getElementById('export-xls-btn').addEventListener('click', () => openDownloadExportModal('excel'));

document.querySelectorAll('[data-builder-type]').forEach((btn) => {
  btn.addEventListener('click', () => {
    state.builderType = btn.dataset.builderType;
    document.querySelectorAll('[data-builder-type]').forEach((b) => b.classList.toggle('active', b === btn));
    loadFormBuilder();
  });
});

document.getElementById('fb-unlock-btn')?.addEventListener('click', () => {
  const errEl = document.getElementById('fb-unlock-error');
  const pwEl = document.getElementById('fb-unlock-password');
  if (errEl) errEl.textContent = '';
  if (pwEl) pwEl.value = '';
  document.getElementById('form-unlock-modal')?.classList.remove('hidden');
  setTimeout(() => pwEl?.focus(), 60);
});

document.getElementById('fb-lock-btn')?.addEventListener('click', () => lockFormBuilder(true));

document.getElementById('form-unlock-form')?.addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const pw = document.getElementById('fb-unlock-password')?.value || '';
  const errEl = document.getElementById('fb-unlock-error');
  const btn = document.getElementById('fb-unlock-submit');
  if (errEl) errEl.textContent = '';
  if (btn) { btn.disabled = true; btn.textContent = 'Verifying...'; }
  try {
    const res = await api('/api/forms/unlock', {
      method: 'POST',
      body: JSON.stringify({ password: pw }),
    });
    state.formEditToken = res.editToken;
    state.formEditExpiresAt = Date.now() + ((res.expiresInSeconds || 1800) * 1000);
    document.getElementById('form-unlock-modal')?.classList.add('hidden');
    document.getElementById('fb-unlock-password').value = '';
    syncAdminLockBanners();
    renderBuilderFields();
    toast('Administration modules unlocked for editing (30 minutes).');
  } catch (err) {
    if (errEl) errEl.textContent = err.message || 'Incorrect dashboard password.';
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = 'Unlock Editing'; }
  }
});

document.getElementById('builder-add-field').addEventListener('click', () => {
  if (!isFormBuilderUnlocked()) {
    toast('Unlock Form Builder with your dashboard password to add questions.', true);
    document.getElementById('fb-unlock-btn')?.click();
    return;
  }
  state.builderFields.push({
    id: `question_${state.builderFields.length + 1}`,
    label: 'New Survey Question',
    type: 'text',
    required: false,
  });
  renderBuilderFields();
});

document.getElementById('builder-publish-btn').addEventListener('click', async () => {
  if (!isFormBuilderUnlocked()) {
    toast('Unlock Form Builder with your dashboard password to publish changes.', true);
    document.getElementById('fb-unlock-btn')?.click();
    return;
  }
  const btn = document.getElementById('builder-publish-btn');
  if (!state.builderFields.length) {
    toast('Add at least one question before publishing.', true);
    return;
  }
  const missingLabel = state.builderFields.find((f) => !String(f.label || '').trim());
  if (missingLabel) {
    toast(`Question "${missingLabel.id || 'unnamed'}" is missing a label.`, true);
    return;
  }
  if (btn) { btn.disabled = true; btn.textContent = 'Publishing...'; }
  try {
    const res = await api(`/api/forms/${state.builderType}`, {
      method: 'PUT',
      body: JSON.stringify({
        title: state.builderTitle,
        fields: state.builderFields,
        editToken: state.formEditToken,
      }),
    });
    toast(`Published ${state.builderType} form v${res.version}! Mobile apps will sync it automatically.`);
    await loadFormBuilder();
  } catch (err) {
    if (String(err.message || '').toLowerCase().includes('locked')) {
      lockFormBuilder(false);
    }
    toast(err.message || 'Could not publish form version.', true);
  } finally {
    if (btn) { btn.disabled = !isFormBuilderUnlocked(); btn.textContent = 'Publish Version'; }
  }
});

document.getElementById('bh-search').addEventListener('input', debounce(loadBoreholes, 250));

document.getElementById('team-add-btn')?.addEventListener('click', () => openTeamMemberModal(null));
document.getElementById('team-search')?.addEventListener('input', debounce(loadTeamMembers, 250));
['team-from', 'team-to', 'team-filter-status'].forEach((id) => {
  document.getElementById(id)?.addEventListener('change', loadTeamMembers);
});

// Delegated listener so both static and dynamically injected Cancel/Close buttons and backdrops close modals reliably.
document.addEventListener('click', (e) => {
  const closeTrigger = e.target.closest?.('[data-close-modal]');
  if (!closeTrigger) return;
  const targetId = closeTrigger.dataset.closeModal;
  if (targetId) document.getElementById(targetId)?.classList.add('hidden');
});

// ----- App Updates (Self-hosted APK Releases) -----
function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes < 1024) return `${bytes || 0} B`;
  const mb = bytes / (1024 * 1024);
  if (mb >= 1) return `${mb.toFixed(2)} MB`;
  return `${(bytes / 1024).toFixed(1)} KB`;
}

const GH_OWNER = 'by-sachin';
const GH_REPO = 'tanzania-survey-dashboard';
const GH_APK_BRANCH = 'apk-releases';
const GH_TOKEN_STORAGE_KEY = 'oyu_gh_publish_token';

function getStoredGhToken() {
  try { return localStorage.getItem(GH_TOKEN_STORAGE_KEY) || ''; } catch { return ''; }
}

function setGhTokenFeedback(msg, isError = false) {
  const el = document.getElementById('gh-token-feedback');
  if (!el) return;
  if (!msg) {
    el.classList.add('hidden');
    el.textContent = '';
    return;
  }
  el.classList.remove('hidden');
  el.textContent = msg;
  el.style.background = isError ? '#fef2f2' : '#ecfdf5';
  el.style.border = `1px solid ${isError ? '#fecaca' : '#a7f3d0'}`;
  el.style.color = isError ? '#991b1b' : '#065f46';
}

function formatGhError(status, message, isRepoCheck = false) {
  const raw = String(message || '').trim();
  const lower = raw.toLowerCase();
  if (status === 401 || lower.includes('bad credentials')) {
    return 'GitHub token is invalid or expired. Generate a new token and save it above.';
  }
  if (
    status === 403 ||
    lower.includes('resource not accessible by personal access token') ||
    lower.includes('must have push access')
  ) {
    return `Token lacks write permission for ${GH_OWNER}/${GH_REPO}. In GitHub Fine-grained tokens, change Repository access from "Public Repositories (read-only)" to "Only select repositories → ${GH_REPO}", set Repository permissions → Contents: Read and write, then save the updated token. (Classic tokens require the "repo" scope.)`;
  }
  if (isRepoCheck && status === 404) {
    return `Repository ${GH_OWNER}/${GH_REPO} is not accessible with this token. Verify Repository access includes ${GH_REPO}.`;
  }
  return raw || `GitHub request failed (HTTP ${status})`;
}

async function verifyGhTokenAccess(token) {
  const res = await ghJsonRequest('GET', '', token);
  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(formatGhError(res.status, json.message, true));
  }
  const scopesHeader = res.headers.get('x-oauth-scopes');
  if (scopesHeader !== null) {
    const scopes = scopesHeader
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    if (!scopes.includes('repo') && !scopes.includes('public_repo')) {
      throw new Error(
        `Classic GitHub token is missing the "repo" (or "public_repo") scope needed to publish to ${GH_OWNER}/${GH_REPO}.`
      );
    }
  } else if (json.permissions && json.permissions.push === false) {
    throw new Error(formatGhError(403, 'Resource not accessible by personal access token', true));
  }
  return json;
}

function updateGhTokenUi() {
  const statusEl = document.getElementById('gh-token-status');
  const clearBtn = document.getElementById('gh-token-clear');
  const inputEl = document.getElementById('gh-token-input');
  const hasToken = Boolean(getStoredGhToken());
  if (statusEl) {
    statusEl.className = hasToken ? 'pill pill-success' : 'pill pill-warning';
    statusEl.textContent = hasToken ? 'Token saved' : 'Not set';
  }
  if (clearBtn) clearBtn.classList.toggle('hidden', !hasToken);
  if (inputEl && hasToken && !inputEl.value) {
    inputEl.placeholder = 'Token saved in this browser (paste new one to replace)';
  } else if (inputEl && !hasToken) {
    inputEl.placeholder = 'github_pat_... (stored only in this browser)';
  }
}

document.getElementById('gh-token-save')?.addEventListener('click', async () => {
  const inputEl = document.getElementById('gh-token-input');
  const saveBtn = document.getElementById('gh-token-save');
  const statusEl = document.getElementById('gh-token-status');
  const val = (inputEl?.value || '').trim();
  if (!val) return toast('Paste your GitHub token first.', true);

  if (saveBtn) saveBtn.disabled = true;
  setGhTokenFeedback('Checking token permissions with GitHub...', false);
  try {
    await verifyGhTokenAccess(val);
    try { localStorage.setItem(GH_TOKEN_STORAGE_KEY, val); } catch {}
    if (inputEl) inputEl.value = '';
    updateGhTokenUi();
    setGhTokenFeedback(`Token verified for ${GH_OWNER}/${GH_REPO} and saved in this browser.`, false);
    toast('GitHub publish token verified & saved.');
  } catch (err) {
    if (statusEl) {
      statusEl.className = 'pill pill-danger';
      statusEl.textContent = 'Invalid / Read-only';
    }
    const msg = err.message || 'Could not verify GitHub token.';
    setGhTokenFeedback(msg, true);
    toast(msg.length > 110 ? 'GitHub token lacks write access — see instructions below the token box.' : msg, true);
  } finally {
    if (saveBtn) saveBtn.disabled = false;
  }
});

document.getElementById('gh-token-clear')?.addEventListener('click', () => {
  try { localStorage.removeItem(GH_TOKEN_STORAGE_KEY); } catch {}
  setGhTokenFeedback('', false);
  updateGhTokenUi();
  toast('GitHub token removed from this browser.');
});

function arrayBufferToBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  const parts = [];
  for (let i = 0; i < bytes.length; i += chunkSize) {
    parts.push(String.fromCharCode.apply(null, bytes.subarray(i, i + chunkSize)));
  }
  return btoa(parts.join(''));
}

async function sha256Hex(buffer) {
  const digest = await crypto.subtle.digest('SHA-256', buffer);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function ghJsonRequest(method, path, token, body) {
  return fetch(`https://api.github.com/repos/${GH_OWNER}/${GH_REPO}${path}`, {
    method,
    headers: {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: body ? JSON.stringify(body) : undefined,
  });
}

function ghUploadBlobWithProgress(token, base64Content, onProgress) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', `https://api.github.com/repos/${GH_OWNER}/${GH_REPO}/git/blobs`, true);
    xhr.setRequestHeader('Accept', 'application/vnd.github+json');
    xhr.setRequestHeader('Authorization', `Bearer ${token}`);
    xhr.setRequestHeader('Content-Type', 'application/json');
    xhr.upload.onprogress = (ev) => {
      if (ev.lengthComputable) onProgress(ev.loaded / ev.total);
    };
    xhr.onload = () => {
      let json = {};
      try { json = JSON.parse(xhr.responseText || '{}'); } catch {}
      if (xhr.status >= 200 && xhr.status < 300 && json.sha) {
        resolve(json.sha);
      } else {
        reject(new Error(formatGhError(xhr.status, json.message)));
      }
    };
    xhr.onerror = () => reject(new Error('Network error while uploading APK to GitHub.'));
    xhr.send(JSON.stringify({ content: base64Content, encoding: 'base64' }));
  });
}

async function fetchLatestCloudManifest() {
  const res = await fetch(
    `https://api.github.com/repos/${GH_OWNER}/${GH_REPO}/contents/latest.json?ref=${GH_APK_BRANCH}&t=${Date.now()}`,
    {
      headers: { Accept: 'application/vnd.github.raw+json' },
      cache: 'no-store',
    }
  );
  if (!res.ok) return null;
  const data = await res.json();
  if (!data || !data.downloadUrl) return null;
  return { ...data, source: 'cloud' };
}

async function loadAppUpdates() {
  const latestBody = document.getElementById('latest-release-body');
  const latestBadge = document.getElementById('latest-release-badge');
  const tbody = document.querySelector('#releases-table tbody');
  const countEl = document.getElementById('releases-count');
  const cloudMeta = document.getElementById('cloud-release-meta');
  const subEl = document.getElementById('rel-file-sub');

  const cloudMode = isAppsScriptMode();
  if (cloudMeta) cloudMeta.classList.toggle('hidden', !cloudMode);
  if (subEl && !relFileInput?.files?.[0]) {
    subEl.textContent = cloudMode
      ? 'Android package (.apk) · maximum 70 MB (direct in-app push updates)'
      : 'Android package (.apk) · maximum 200 MB';
  }
  if (cloudMode) updateGhTokenUi();

  try {
    let releases = [];
    if (cloudMode) {
      const [cloudLatest, ghRes] = await Promise.all([
        fetchLatestCloudManifest().catch(() => null),
        fetch(`https://api.github.com/repos/${GH_OWNER}/${GH_REPO}/releases`, { cache: 'no-store' }).catch(() => null),
      ]);
      if (cloudLatest) releases.push(cloudLatest);
      if (ghRes && ghRes.ok) {
        const ghList = await ghRes.json();
        const ghItems = (Array.isArray(ghList) ? ghList : []).flatMap((rel) =>
          (rel.assets || [])
            .filter((a) => String(a.name || '').toLowerCase().endsWith('.apk'))
            .map((a) => ({
              id: `gh-${a.id}`,
              versionName: rel.name || rel.tag_name || 'Release',
              versionCode: rel.tag_name || '',
              fileName: a.name,
              sizeBytes: a.size,
              uploadedAt: a.updated_at || rel.published_at || '',
              downloadUrl: a.browser_download_url,
              source: 'github',
            }))
        );
        releases = releases.concat(ghItems);
      }
      releases.sort((a, b) => String(b.uploadedAt || '').localeCompare(String(a.uploadedAt || '')));
    } else {
      const res = await api('/api/app/releases');
      releases = res.releases || [];
    }
    releases = releases.slice(0, 2);
    countEl.textContent = `${releases.length} release(s) (latest 2 kept)`;

    const latest = releases[0] || null;

    if (latest) {
      latestBadge.className = 'pill pill-success';
      latestBadge.textContent = latest.source === 'github'
        ? `Live: ${latest.versionName}`
        : `Live: v${latest.versionName} (Build ${latest.versionCode})`;
      latestBody.innerHTML = `
        <div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:14px;">
          <div>
            <div style="font-size:1rem;font-weight:600;color:var(--text);">
              ${latest.source === 'github' ? esc(latest.versionName) : `v${esc(latest.versionName)}`}
              ${latest.versionCode ? `<span class="muted" style="font-weight:400;">(${latest.source === 'github' ? esc(latest.versionCode) : `Build ${esc(latest.versionCode)}`})</span>` : ''}
              ${latest.forceUpdate ? ' <span class="pill pill-danger" style="font-size:0.65rem;vertical-align:middle;">Force Update</span>' : ''}
            </div>
            <div class="muted" style="margin-top:4px;">
              <code>${esc(latest.fileName)}</code> · <strong>${esc(formatBytes(latest.sizeBytes))}</strong> ·
              Uploaded ${esc((latest.uploadedAt || '').slice(0, 16).replace('T', ' '))}
            </div>
            ${latest.releaseNotes ? `<div style="margin-top:6px;font-size:0.82rem;color:var(--text);">${esc(latest.releaseNotes)}</div>` : ''}
          </div>
          <a class="btn btn-primary btn-sm" href="${esc(latest.downloadUrl)}" download>Download APK</a>
        </div>`;
    } else {
      latestBadge.className = 'pill pill-warning';
      latestBadge.textContent = 'No update uploaded';
      latestBody.innerHTML = 'No APK uploaded yet. Drop an APK above and click Upload &amp; Publish to push it to field phones.';
    }

    tbody.innerHTML = releases.length
      ? releases
          .map(
            (r) => `<tr>
              <td><strong>${r.source === 'github' ? esc(r.versionName) : `v${esc(r.versionName)}`}</strong><div class="muted" style="font-size:0.71rem;">${r.source === 'github' ? esc(r.versionCode) : `Build ${esc(r.versionCode)}${r.forceUpdate ? ' · Force' : ''}`}</div></td>
              <td><code>${esc(r.fileName)}</code></td>
              <td>${esc(formatBytes(r.sizeBytes))}</td>
              <td class="small">${esc((r.uploadedAt || '').slice(0, 16).replace('T', ' '))}</td>
              <td>
                <div style="display:flex;gap:6px;">
                  <a class="btn btn-outline btn-xs" href="${esc(r.downloadUrl)}" download>Download</a>
                  ${r.source === 'local' || (!r.source && !cloudMode) ? `<button class="btn btn-danger-outline btn-xs" data-del-release="${esc(r.id)}">Delete</button>` : ''}
                </div>
              </td>
            </tr>`
          )
          .join('')
      : '<tr><td colspan="5" class="muted" style="text-align:center;padding:24px;">No previous releases yet.</td></tr>';

    tbody.querySelectorAll('[data-del-release]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const id = btn.dataset.delRelease;
        try {
          await api(`/api/app/releases/${encodeURIComponent(id)}`, { method: 'DELETE' });
          toast('Release deleted.');
          await loadAppUpdates();
        } catch (err) {
          toast(err.message, true);
        }
      });
    });
  } catch (err) {
    latestBadge.className = 'pill pill-danger';
    latestBadge.textContent = 'Error';
    latestBody.textContent = err.message;
  }
}

const relDropzone = document.getElementById('rel-dropzone');
const relFileInput = document.getElementById('rel-file');
const relFileLabel = document.getElementById('rel-file-label');
const relFileSub = document.getElementById('rel-file-sub');

function updateSelectedApkLabel(file) {
  if (file) {
    relFileLabel.textContent = file.name;
    relFileSub.textContent = `${formatBytes(file.size)} — ready to publish`;
    relDropzone.classList.add('is-active');
  } else {
    relFileLabel.textContent = 'Select or drop an APK file';
    relFileSub.textContent = isAppsScriptMode()
      ? 'Android package (.apk) · maximum 70 MB (direct in-app push updates)'
      : 'Android package (.apk) · maximum 200 MB';
    relDropzone.classList.remove('is-active');
  }
}

relFileInput?.addEventListener('change', () => updateSelectedApkLabel(relFileInput.files[0]));
relDropzone?.addEventListener('dragover', (e) => {
  e.preventDefault();
  relDropzone.classList.add('is-active');
});
relDropzone?.addEventListener('dragleave', () => updateSelectedApkLabel(relFileInput.files[0]));
relDropzone?.addEventListener('drop', (e) => {
  e.preventDefault();
  const dropped = e.dataTransfer?.files?.[0];
  if (dropped) {
    const dt = new DataTransfer();
    dt.items.add(dropped);
    relFileInput.files = dt.files;
    updateSelectedApkLabel(dropped);
  }
});

async function handleCloudApkPublish(file) {
  const token = getStoredGhToken();
  if (!token) {
    document.getElementById('gh-token-input')?.focus();
    throw new Error('Paste & save your one-time GitHub Publish Token above first.');
  }
  if (file.size > 70 * 1024 * 1024) {
    throw new Error('APK exceeds 70 MB direct-upload limit. Shrink APK or upload via GitHub Releases.');
  }
  const versionName = (document.getElementById('rel-version-name')?.value || '').trim();
  const versionCodeRaw = (document.getElementById('rel-version-code')?.value || '').trim();
  const versionCode = Number(versionCodeRaw);
  const releaseNotes = (document.getElementById('rel-notes')?.value || '').trim();
  const forceUpdate = Boolean(document.getElementById('rel-force-update')?.checked);

  if (!versionName) {
    document.getElementById('rel-version-name')?.focus();
    throw new Error('Enter Version Name (for example: 1.2).');
  }
  if (!Number.isInteger(versionCode) || versionCode < 1) {
    document.getElementById('rel-version-code')?.focus();
    throw new Error('Enter a valid Build Number (for example: 3).');
  }

  const bar = document.getElementById('rel-progress-bar');
  const pctEl = document.getElementById('rel-progress-pct');
  const lblEl = document.getElementById('rel-progress-label');

  lblEl.textContent = 'Verifying token & preparing APK...';
  bar.style.width = '5%';
  pctEl.textContent = '5%';

  setGhTokenFeedback('', false);
  await verifyGhTokenAccess(token);

  const buffer = await file.arrayBuffer();
  const sha256 = await sha256Hex(buffer);

  const uploadedAt = new Date().toISOString();
  const shortSha = sha256.slice(0, 8);
  const manifest = {
    id: `cloud-${versionCode}-${shortSha}`,
    versionCode,
    versionName,
    releaseNotes,
    forceUpdate,
    fileName: file.name,
    sizeBytes: file.size,
    sha256,
    uploadedAt,
    downloadUrl: `https://raw.githubusercontent.com/${GH_OWNER}/${GH_REPO}/${GH_APK_BRANCH}/app-update.apk?v=${shortSha}`,
  };

  // Upload tiny metadata blob FIRST to validate Contents write permission before uploading the full APK.
  lblEl.textContent = 'Checking write access with metadata...';
  const metaBlobRes = await ghJsonRequest('POST', '/git/blobs', token, {
    content: JSON.stringify(manifest, null, 2),
    encoding: 'utf-8',
  });
  const metaBlobJson = await metaBlobRes.json().catch(() => ({}));
  if (!metaBlobRes.ok || !metaBlobJson.sha) {
    throw new Error(formatGhError(metaBlobRes.status, metaBlobJson.message));
  }

  lblEl.textContent = `Uploading ${file.name}...`;
  bar.style.width = '8%';
  pctEl.textContent = '8%';
  const b64 = arrayBufferToBase64(buffer);
  const apkBlobSha = await ghUploadBlobWithProgress(token, b64, (ratio) => {
    const pct = Math.min(90, Math.max(8, Math.round(8 + ratio * 82)));
    bar.style.width = `${pct}%`;
    pctEl.textContent = `${pct}%`;
  });

  lblEl.textContent = 'Publishing release metadata...';
  bar.style.width = '94%';
  pctEl.textContent = '94%';

  // Create orphan tree & commit so previous APKs are replaced instead of bloating git history.
  const treeRes = await ghJsonRequest('POST', '/git/trees', token, {
    tree: [
      { path: 'app-update.apk', mode: '100644', type: 'blob', sha: apkBlobSha },
      { path: 'latest.json', mode: '100644', type: 'blob', sha: metaBlobJson.sha },
    ],
  });
  const treeJson = await treeRes.json().catch(() => ({}));
  if (!treeRes.ok || !treeJson.sha) {
    throw new Error(formatGhError(treeRes.status, treeJson.message));
  }

  const commitRes = await ghJsonRequest('POST', '/git/commits', token, {
    message: `Publish APK v${versionName} (Build ${versionCode})`,
    tree: treeJson.sha,
    parents: [],
  });
  const commitJson = await commitRes.json().catch(() => ({}));
  if (!commitRes.ok || !commitJson.sha) {
    throw new Error(formatGhError(commitRes.status, commitJson.message));
  }

  let refRes = await ghJsonRequest('PATCH', `/git/refs/heads/${GH_APK_BRANCH}`, token, {
    sha: commitJson.sha,
    force: true,
  });
  if (refRes.status === 404 || refRes.status === 422) {
    refRes = await ghJsonRequest('POST', '/git/refs', token, {
      ref: `refs/heads/${GH_APK_BRANCH}`,
      sha: commitJson.sha,
    });
  }
  const refJson = await refRes.json().catch(() => ({}));
  if (!refRes.ok) {
    throw new Error(formatGhError(refRes.status, refJson.message));
  }

  bar.style.width = '100%';
  pctEl.textContent = '100%';
  return manifest;
}

document.getElementById('release-upload-form')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const file = relFileInput.files[0];

  if (!file) return toast('Please choose an .apk file.', true);
  if (!file.name.toLowerCase().endsWith('.apk')) return toast('Only .apk files are supported.', true);

  const btn = document.getElementById('rel-upload-btn');
  const wrap = document.getElementById('rel-progress-wrap');
  const bar = document.getElementById('rel-progress-bar');
  const pctEl = document.getElementById('rel-progress-pct');
  const lblEl = document.getElementById('rel-progress-label');

  if (isAppsScriptMode()) {
    btn.disabled = true;
    wrap.classList.remove('hidden');
    bar.style.width = '0%';
    pctEl.textContent = '0%';
    try {
      const rel = await handleCloudApkPublish(file);
      toast(`Published v${rel.versionName} (Build ${rel.versionCode})! All phones will now get the update popup.`);
      document.getElementById('release-upload-form').reset();
      updateSelectedApkLabel(null);
      await loadAppUpdates();
    } catch (err) {
      const msg = err.message || 'APK publish failed.';
      if (msg.toLowerCase().includes('token')) {
        setGhTokenFeedback(msg, true);
      }
      toast(msg.length > 110 ? 'GitHub token lacks write access — see instructions under the token box.' : msg, true);
    } finally {
      btn.disabled = false;
      wrap.classList.add('hidden');
    }
    return;
  }

  btn.disabled = true;
  wrap.classList.remove('hidden');
  bar.style.width = '0%';
  pctEl.textContent = '0%';
  lblEl.textContent = `Uploading ${file.name}...`;

  const xhr = new XMLHttpRequest();
  xhr.open('POST', apiUrl('/api/app/releases'), true);
  xhr.setRequestHeader('Authorization', `Bearer ${state.token}`);
  xhr.setRequestHeader('Content-Type', 'application/vnd.android.package-archive');
  xhr.setRequestHeader('X-File-Name', encodeURIComponent(file.name));

  xhr.upload.onprogress = (ev) => {
    if (ev.lengthComputable) {
      const pct = Math.round((ev.loaded / ev.total) * 100);
      bar.style.width = `${pct}%`;
      pctEl.textContent = `${pct}%`;
    }
  };

  xhr.onload = async () => {
    btn.disabled = false;
    wrap.classList.add('hidden');
    let json = {};
    try { json = JSON.parse(xhr.responseText || '{}'); } catch {}
    if (xhr.status >= 200 && xhr.status < 300) {
      const rel = json.release || {};
      toast(`Published v${rel.versionName || '?'} (Build ${rel.versionCode || '?'})! Users can now update.`);
      document.getElementById('release-upload-form').reset();
      updateSelectedApkLabel(null);
      await loadAppUpdates();
    } else if (xhr.status === 401) {
      logout();
    } else {
      toast(json.error || `Upload failed (HTTP ${xhr.status})`, true);
    }
  };

  xhr.onerror = () => {
    btn.disabled = false;
    wrap.classList.add('hidden');
    toast('Network error during APK upload.', true);
  };

  xhr.send(file);
});

// ----- Client-side Anti-Copy & Framing Protection -----
(function enableClientProtection() {
  if (window.top !== window.self) {
    try { window.top.location = window.self.location; } catch {}
  }
  const isEditable = (el) => {
    if (!el) return false;
    const tag = (el.tagName || '').toLowerCase();
    return tag === 'input' || tag === 'textarea' || tag === 'select' || el.isContentEditable;
  };
  document.addEventListener('contextmenu', (e) => {
    if (!isEditable(e.target)) e.preventDefault();
  });
  document.addEventListener('dragstart', (e) => {
    if (!isEditable(e.target)) e.preventDefault();
  });
  document.addEventListener('copy', (e) => {
    if (!isEditable(e.target)) e.preventDefault();
  });
  document.addEventListener('cut', (e) => {
    if (!isEditable(e.target)) e.preventDefault();
  });
  document.addEventListener('keydown', (e) => {
    const k = (e.key || '').toLowerCase();
    const ctrlOrMeta = e.ctrlKey || e.metaKey;
    if (
      k === 'f12' ||
      (ctrlOrMeta && e.shiftKey && (k === 'i' || k === 'j' || k === 'c')) ||
      (ctrlOrMeta && (k === 'u' || k === 's' || k === 'p'))
    ) {
      e.preventDefault();
      return false;
    }
  });
})();

if (!state.token) {
  loadLoginStats();
}
setInterval(() => {
  const loginView = document.getElementById('login-view');
  if (!document.hidden && loginView && !loginView.classList.contains('hidden')) loadLoginStats();
}, 30000);
initApp();

// =====================================================================
// Field Attendance & GPS Activity Tracking Module
// =====================================================================
const _attState = {
  bound: false,
  data: null,
  selectedAttId: null,
  selectedDetail: null,
  historyUserId: null,
  map: null,
  tileLayer: null,
  labelLayer: null,
  routeLayer: null,
  basemap: 'street',
};

function attFmtTime(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

function attFmtDuration(mins) {
  const m = Math.max(0, Math.round(Number(mins || 0)));
  if (!m) return '0m';
  const h = Math.floor(m / 60);
  const rem = m % 60;
  return h > 0 ? `${h}h ${rem}m` : `${rem}m`;
}

function attFmtDist(meters) {
  const m = Number(meters || 0);
  if (m >= 1000) return `${(m / 1000).toFixed(2)} km`;
  return `${Math.round(m)} m`;
}

function attStatusBadge(status) {
  const s = String(status || 'absent').toLowerCase();
  const label = s === 'active'
    ? 'Active'
    : s === 'completed'
      ? 'Completed'
      : (s === 'auto_closed' || s === 'incomplete')
        ? 'Auto-Closed'
        : 'Absent';
  const cls = ['active', 'completed', 'auto_closed', 'incomplete', 'absent'].includes(s) ? s : 'neutral';
  return `<span class="att-badge ${cls}">${esc(label)}</span>`;
}

function initAttendanceControls() {
  if (_attState.bound) return;
  _attState.bound = true;

  document.getElementById('att-apply-filters')?.addEventListener('click', () => loadAttendance());
  ['att-filter-date', 'att-filter-member', 'att-filter-municipality', 'att-filter-survey-type'].forEach((id) => {
    document.getElementById(id)?.addEventListener('change', () => {
      if (id === 'att-filter-survey-type' && _attState.data) {
        renderAttendanceOverview(_attState.data);
      } else {
        loadAttendance();
      }
    });
  });
  document.getElementById('att-filter-district')?.addEventListener('change', () => {
    populateAttendanceFilterOptions(_attState.data);
    loadAttendance();
  });
  document.getElementById('att-reset-filters')?.addEventListener('click', () => {
    const d = document.getElementById('att-filter-date');
    const m = document.getElementById('att-filter-member');
    const dist = document.getElementById('att-filter-district');
    const muni = document.getElementById('att-filter-municipality');
    const st = document.getElementById('att-filter-survey-type');
    if (d) d.value = '';
    if (m) m.value = '';
    if (dist) dist.value = '';
    if (muni) muni.value = '';
    if (st) st.value = '';
    populateAttendanceFilterOptions(_attState.data);
    loadAttendance();
  });
  document.getElementById('att-export-xlsx')?.addEventListener('click', exportAttendanceExcel);
  document.getElementById('att-history-close')?.addEventListener('click', () => {
    document.getElementById('att-history-card')?.classList.add('hidden');
  });

  document.querySelectorAll('#att-route-mode-toggle .chip').forEach((btn) => {
    btn.addEventListener('click', () => {
      _attState.routeMode = btn.dataset.attRm === 'chronological' ? 'chronological' : 'nearest';
      document.querySelectorAll('#att-route-mode-toggle .chip').forEach((b) => b.classList.toggle('active', b === btn));
      if (_attState.selectedDetail) renderAttendanceMapAndTimeline(_attState.selectedDetail);
    });
  });

  document.querySelectorAll('#att-basemap-toggle .chip').forEach((btn) => {
    btn.addEventListener('click', () => {
      _attState.basemap = btn.dataset.attBm === 'satellite' ? 'satellite' : 'street';
      document.querySelectorAll('#att-basemap-toggle .chip').forEach((b) => b.classList.toggle('active', b === btn));
      applyAttendanceBasemap();
    });
  });

  document.getElementById('att-table-body')?.addEventListener('click', (ev) => {
    const histBtn = ev.target.closest('[data-att-history]');
    if (histBtn) {
      ev.stopPropagation();
      openMemberAttendanceHistory(histBtn.dataset.attHistory, histBtn.dataset.attName || 'Member');
      return;
    }
    const row = ev.target.closest('tr[data-att-id]');
    if (row && row.dataset.attId) {
      selectAttendanceDay(row.dataset.attId);
    }
  });

  document.getElementById('att-history-body')?.addEventListener('click', (ev) => {
    const row = ev.target.closest('tr[data-att-id]');
    if (row && row.dataset.attId) {
      selectAttendanceDay(row.dataset.attId);
      document.getElementById('att-detail-panel')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  });
}

function ensureAttendanceMap() {
  const el = document.getElementById('att-map');
  if (!el || typeof window.L === 'undefined') return null;
  if (!_attState.map) {
    _attState.map = window.L.map(el, { center: [-6.369, 34.8888], zoom: 6, zoomControl: true });
    _attState.routeLayer = window.L.layerGroup().addTo(_attState.map);
    applyAttendanceBasemap();
  }
  setTimeout(() => _attState.map?.invalidateSize(), 150);
  return _attState.map;
}

function applyAttendanceBasemap() {
  if (!_attState.map || typeof window.L === 'undefined') return;
  if (_attState.tileLayer) _attState.map.removeLayer(_attState.tileLayer);
  if (_attState.labelLayer) {
    _attState.map.removeLayer(_attState.labelLayer);
    _attState.labelLayer = null;
  }
  if (_attState.basemap === 'satellite') {
    _attState.tileLayer = window.L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', {
      maxZoom: 19,
      attribution: 'Esri Satellite',
    }).addTo(_attState.map);
    _attState.labelLayer = window.L.tileLayer('https://services.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}', {
      maxZoom: 19,
    }).addTo(_attState.map);
  } else {
    _attState.tileLayer = window.L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      attribution: '&copy; OpenStreetMap',
    }).addTo(_attState.map);
  }
}

function makeAttPinIcon(color, label) {
  const text = label ? String(label) : '';
  return window.L.divIcon({
    className: 'att-marker-pin',
    html: `<span style="display:flex;align-items:center;justify-content:center;width:24px;height:24px;border-radius:999px;background:${color};border:2.5px solid #fff;box-shadow:0 2px 8px rgba(0,0,0,0.38);color:${color === '#eab308' ? '#0f172a' : '#fff'};font-size:10.5px;font-weight:800;font-family:Inter,sans-serif;">${esc(text)}</span>`,
    iconSize: [24, 24],
    iconAnchor: [12, 12],
    popupAnchor: [0, -13],
  });
}

function attHaversineMeters(lat1, lon1, lat2, lon2) {
  const R = 6371000;
  const dLat = (lat2 - lat1) * Math.PI / 180;
  const dLon = (lon2 - lon1) * Math.PI / 180;
  const sa = Math.sin(dLat / 2);
  const so = Math.sin(dLon / 2);
  const h = sa * sa + Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) * so * so;
  return R * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(Math.max(0, 1 - h)));
}

function attOrderStopsNearest(stops) {
  if (stops.length <= 2) return stops.slice();
  const start = stops.find((s) => s.et === 'ATTENDANCE_STARTED') || stops[0];
  const end = stops.slice().reverse().find((s) => s.et === 'ATTENDANCE_ENDED' && s !== start) || null;
  const pool = stops.filter((s) => s !== start && s !== end);
  const ordered = [start];
  let cur = start;
  while (pool.length) {
    let bestIdx = 0;
    let bestDist = Infinity;
    for (let i = 0; i < pool.length; i++) {
      const d = attHaversineMeters(cur.lat, cur.lon, pool[i].lat, pool[i].lon);
      if (d < bestDist) { bestDist = d; bestIdx = i; }
    }
    const next = pool.splice(bestIdx, 1)[0];
    ordered.push(next);
    cur = next;
  }
  if (end) ordered.push(end);
  return ordered;
}

async function fetchOsrmLeg(from, to) {
  if (!_attState.routeCache) _attState.routeCache = new Map();
  const key = `${from.lat.toFixed(5)},${from.lon.toFixed(5)}->${to.lat.toFixed(5)},${to.lon.toFixed(5)}`;
  if (_attState.routeCache.has(key)) return _attState.routeCache.get(key);

  const directMeters = attHaversineMeters(from.lat, from.lon, to.lat, to.lon);
  if (directMeters < 20) {
    const res = { coords: [[from.lat, from.lon], [to.lat, to.lon]], distanceMeters: directMeters, durationSec: 0, direct: true };
    _attState.routeCache.set(key, res);
    return res;
  }
  try {
    const url = `https://router.project-osrm.org/route/v1/driving/${from.lon},${from.lat};${to.lon},${to.lat}?overview=full&geometries=geojson`;
    const resp = await fetch(url, { method: 'GET' });
    if (resp.ok) {
      const data = await resp.json();
      const route = data?.routes?.[0];
      if (route?.geometry?.coordinates?.length >= 2) {
        const coords = route.geometry.coordinates.map(([lon, lat]) => [lat, lon]);
        const res = {
          coords,
          distanceMeters: Number(route.distance || directMeters),
          durationSec: Number(route.duration || 0),
          direct: false,
        };
        _attState.routeCache.set(key, res);
        return res;
      }
    }
  } catch {}
  const fallback = { coords: [[from.lat, from.lon], [to.lat, to.lon]], distanceMeters: directMeters, durationSec: 0, direct: true };
  _attState.routeCache.set(key, fallback);
  return fallback;
}

async function renderAttendanceMapAndTimeline(detail) {
  const att = detail?.attendance;
  const events = Array.isArray(detail?.events) ? detail.events : [];
  const rawTimeline = Array.isArray(detail?.timeline) ? detail.timeline : events.filter((e) => e.eventType !== 'GPS_POINT');
  // Merge redundant LOCATION_VISITED entries when a SURVEY_SUBMITTED event exists for the same borehole,
  // deduplicate repeated surveyId submissions, sort chronologically, and pin Day Started FIRST
  // and Work Ended / Automatic Timeout LAST (suppressing stale Work Ended if session is active/reopened).
  const surveyBhSet = new Set(rawTimeline.filter((e) => String(e.eventType || '').toUpperCase() === 'SURVEY_SUBMITTED' && e.boreholeId).map((e) => e.boreholeId));
  const toEvMs = (ev) => {
    const t = Date.parse(ev?.eventTime || ev?.serverCreatedAt || '');
    return Number.isFinite(t) ? t : 0;
  };
  const seenSurveyIds = new Set();
  const startEvents = [];
  const middleEvents = [];
  const endEvents = [];
  for (const e of rawTimeline) {
    const et = String(e.eventType || '').toUpperCase();
    if (et === 'LOCATION_VISITED' && surveyBhSet.has(e.boreholeId)) continue;
    if (et === 'SURVEY_SUBMITTED' && e.surveyId) {
      const sid = String(e.surveyId).trim();
      if (seenSurveyIds.has(sid)) continue;
      seenSurveyIds.add(sid);
    }
    if (et === 'ATTENDANCE_STARTED') startEvents.push(e);
    else if (et === 'ATTENDANCE_ENDED' || et === 'AUTO_TIMEOUT') endEvents.push(e);
    else middleEvents.push(e);
  }
  startEvents.sort((a, b) => toEvMs(a) - toEvMs(b));
  middleEvents.sort((a, b) => toEvMs(a) - toEvMs(b));
  endEvents.sort((a, b) => toEvMs(a) - toEvMs(b));

  const attStatus = String(att?.status || '').toLowerCase();
  const latestStart = startEvents.length ? [startEvents[0]] : [];
  const lastMiddleMs = middleEvents.length ? toEvMs(middleEvents[middleEvents.length - 1]) : 0;
  let finalEnd = [];
  if (endEvents.length && attStatus !== 'active') {
    const candidate = endEvents[endEvents.length - 1];
    // Only pin Work Ended / Auto-Closed at the end when not reopened with a newer survey while active
    finalEnd = [
      lastMiddleMs > toEvMs(candidate)
        ? { ...candidate, eventTime: middleEvents[middleEvents.length - 1].eventTime }
        : candidate,
    ];
  }
  const timeline = [...latestStart, ...middleEvents, ...finalEnd];

  const mapTitle = document.getElementById('att-map-title');
  const mapSub = document.getElementById('att-map-sub');
  const tlTitle = document.getElementById('att-tl-title');
  const tlSub = document.getElementById('att-tl-sub');
  const tlCount = document.getElementById('att-tl-count');
  const tlHost = document.getElementById('att-timeline');
  const legsPanel = document.getElementById('att-legs-panel');

  if (!att) {
    if (tlHost) tlHost.innerHTML = '<div class="muted small" style="padding:18px 0;text-align:center;">Select an attendance row to view timeline.</div>';
    if (legsPanel) legsPanel.classList.add('hidden');
    return;
  }

  const routeMode = _attState.routeMode || 'nearest';
  if (mapTitle) mapTitle.textContent = `${att.memberName} — ${routeMode === 'nearest' ? 'Nearest Road Path' : 'Visit Order Route'} (${att.attendanceDate})`;
  if (mapSub) mapSub.textContent = `Calculating exact road route & leg distances…`;
  if (tlTitle) tlTitle.textContent = `Activity Timeline — ${att.memberName}`;
  if (tlSub) tlSub.textContent = `${att.attendanceDate} · ${events.filter((e) => e.eventType === 'GPS_POINT').length} background GPS trail points`;
  if (tlCount) tlCount.textContent = `${timeline.length} event${timeline.length === 1 ? '' : 's'}`;

  if (tlHost) {
    if (!timeline.length) {
      tlHost.innerHTML = '<div class="muted small" style="padding:18px 0;text-align:center;">No timeline events logged yet.</div>';
    } else {
      tlHost.innerHTML = timeline.map((ev, idx) => {
        const et = String(ev.eventType || '').toUpperCase();
        const dotCls = et === 'ATTENDANCE_STARTED'
          ? 'green'
          : et === 'SURVEY_SUBMITTED'
            ? 'yellow'
            : (et === 'ATTENDANCE_ENDED' || et === 'AUTO_TIMEOUT')
              ? 'red'
              : 'blue';
        const label = et === 'ATTENDANCE_STARTED'
          ? 'Day Started'
          : et === 'ATTENDANCE_ENDED'
            ? 'Work Ended'
            : et === 'AUTO_TIMEOUT'
              ? 'Automatic Timeout'
              : et === 'SURVEY_SUBMITTED'
                ? `${ev.surveyType ? ev.surveyType.charAt(0) + ev.surveyType.slice(1).toLowerCase() : 'Survey'} Submitted`
                : 'Location Visited';
        const loc = ev.boreholeId || (et === 'ATTENDANCE_STARTED' ? 'Starting Location' : (et === 'ATTENDANCE_ENDED' || et === 'AUTO_TIMEOUT') ? 'Last Survey Location' : 'Field Location');
        const isLast = idx === timeline.length - 1;
        return `
          <div class="att-tl-item">
            <div class="att-tl-time">${esc(attFmtTime(ev.eventTime))}</div>
            <div class="att-tl-rail">
              <span class="att-tl-dot ${dotCls}"></span>
              ${isLast ? '' : '<span class="att-tl-line"></span>'}
            </div>
            <div class="att-tl-body">
              <div class="att-tl-head"><span>${esc(label)}</span>${ev.surveyStatus ? `<span class="att-badge neutral">${esc(ev.surveyStatus)}</span>` : ''}</div>
              <div class="att-tl-loc">${esc(loc)}</div>
              <div class="att-tl-meta">${Number(ev.latitude || 0).toFixed(5)}, ${Number(ev.longitude || 0).toFixed(5)}${ev.notes ? ' · ' + esc(ev.notes) : ''}</div>
            </div>
          </div>`;
      }).join('');
    }
  }

  const map = ensureAttendanceMap();
  if (!map || !_attState.routeLayer) return;
  _attState.routeLayer.clearLayers();
  const mySeq = (_attState.renderSeq = (_attState.renderSeq || 0) + 1);

  const validPt = (lat, lon) => Number.isFinite(Number(lat)) && Number.isFinite(Number(lon)) && (Math.abs(Number(lat)) > 0.0001 || Math.abs(Number(lon)) > 0.0001);

  // Build clean stop list (Start, visited/survey stops, End / auto-ended last visit)
  const rawStops = [];
  timeline.forEach((ev) => {
    const lat = Number(ev.latitude);
    const lon = Number(ev.longitude);
    if (!validPt(lat, lon)) return;
    const et = String(ev.eventType || '').toUpperCase();
    rawStops.push({
      lat, lon, et,
      ev,
      label: ev.boreholeId || (et === 'ATTENDANCE_STARTED' ? 'Start' : et === 'ATTENDANCE_ENDED' ? 'End' : 'Visit'),
    });
  });
  if (att.autoEnded && validPt(att.endLat, att.endLon) && !rawStops.some((s) => s.et === 'ATTENDANCE_ENDED')) {
    rawStops.push({
      lat: Number(att.endLat),
      lon: Number(att.endLon),
      et: 'ATTENDANCE_ENDED',
      autoEnded: true,
      label: att.autoEndedBoreholeId || 'Last Visit (Auto-Ended)',
      ev: { attendanceDate: att.attendanceDate, eventTime: att.endTime, boreholeId: att.autoEndedBoreholeId || '' },
    });
  }

  const orderedStops = routeMode === 'nearest' ? attOrderStopsNearest(rawStops) : rawStops;
  let stopNum = 0;
  const boundsPts = [];

  orderedStops.forEach((s) => {
    boundsPts.push([s.lat, s.lon]);
    const isStart = s.et === 'ATTENDANCE_STARTED';
    const isEnd = s.et === 'ATTENDANCE_ENDED';
    const badge = isStart ? 'S' : isEnd ? 'E' : String(++stopNum);
    s.badge = badge;
    const color = isStart ? '#16a34a' : isEnd ? '#dc2626' : s.et === 'SURVEY_SUBMITTED' ? '#eab308' : '#2563eb';
    const title = s.autoEnded
      ? 'Last Location (Auto-Ended)'
      : isStart
        ? 'Day Started (Check-In)'
        : isEnd
          ? 'Work Ended (Check-Out)'
          : s.et === 'SURVEY_SUBMITTED'
            ? `${s.ev.surveyType || 'Survey'} Submitted`
            : 'Visited Borehole / Location';

    const popupHtml = `
      <div style="min-width:220px;font-family:Inter,sans-serif;font-size:12px;line-height:1.45;">
        <div style="font-weight:800;color:${isEnd ? '#b91c1c' : '#0f172a'};margin-bottom:4px;">[${esc(badge)}] ${esc(title)}</div>
        <div><strong>Field Member:</strong> ${esc(att.memberName)}</div>
        ${s.ev.surveyType ? `<div><strong>Survey Type:</strong> ${esc(s.ev.surveyType)}</div>` : ''}
        ${s.ev.surveyId ? `<div><strong>Survey ID:</strong> <code>${esc(s.ev.surveyId)}</code></div>` : ''}
        <div><strong>Borehole ID:</strong> ${esc(s.ev.boreholeId || '—')}</div>
        <div><strong>Date &amp; Time:</strong> ${esc(s.ev.attendanceDate || att.attendanceDate)} · ${esc(attFmtTime(s.ev.eventTime))}</div>
        <div><strong>GPS:</strong> <code>${s.lat.toFixed(5)}, ${s.lon.toFixed(5)}</code>${Number(s.ev.accuracy || 0) > 0 ? ` (±${Math.round(Number(s.ev.accuracy))}m)` : ''}</div>
        ${s.autoEnded ? '<div style="margin-top:4px;color:#b45309;">Automatic timeout using last successfully submitted survey.</div>' : ''}
      </div>`;

    window.L.marker([s.lat, s.lon], { icon: makeAttPinIcon(color, badge), zIndexOffset: isStart || isEnd ? 500 : 200 })
      .bindPopup(popupHtml)
      .addTo(_attState.routeLayer);
  });

  if (boundsPts.length) {
    map.fitBounds(window.L.latLngBounds(boundsPts).pad(0.22), { maxZoom: 15 });
  }

  // Fetch exact road route leg-by-leg via OSRM (with graceful direct fallback)
  if (orderedStops.length < 2) {
    if (mapSub) mapSub.textContent = `${attFmtTime(att.startTime)} → ${att.endTime ? attFmtTime(att.endTime) : 'Active'} · ${orderedStops.length} recorded point`;
    if (legsPanel) legsPanel.classList.add('hidden');
    return;
  }

  const legResults = [];
  let totalMeters = 0;
  let totalDurationSec = 0;
  let anyDirect = false;

  for (let i = 1; i < orderedStops.length; i++) {
    const from = orderedStops[i - 1];
    const to = orderedStops[i];
    const leg = await fetchOsrmLeg(from, to);
    if (mySeq !== _attState.renderSeq) return; // stale async draw cancelled

    totalMeters += leg.distanceMeters;
    totalDurationSec += leg.durationSec;
    if (leg.direct) anyDirect = true;
    legResults.push({ from, to, ...leg });

    // Casing + main polyline
    if (!leg.direct) {
      window.L.polyline(leg.coords, { color: '#ffffff', weight: 6.5, opacity: 0.9 }).addTo(_attState.routeLayer);
      window.L.polyline(leg.coords, { color: '#0f766e', weight: 4, opacity: 0.95 }).addTo(_attState.routeLayer);
    } else {
      window.L.polyline(leg.coords, { color: '#64748b', weight: 2.8, opacity: 0.8, dashArray: '6 5' }).addTo(_attState.routeLayer);
    }

    leg.coords.forEach((pt) => boundsPts.push(pt));

    // Midpoint distance pill badge
    const midIdx = Math.floor(leg.coords.length / 2);
    const midPt = leg.coords[midIdx];
    if (midPt && leg.distanceMeters >= 20) {
      const distLbl = attFmtDist(leg.distanceMeters) + (leg.direct ? ' direct' : '');
      window.L.marker(midPt, {
        interactive: false,
        icon: window.L.divIcon({
          className: '',
          html: `<span class="att-dist-pill${leg.direct ? ' is-direct' : ''}">${esc(distLbl)}</span>`,
          iconSize: [0, 0],
        }),
      }).addTo(_attState.routeLayer);
    }
  }

  if (mySeq !== _attState.renderSeq) return;
  if (boundsPts.length) {
    map.fitBounds(window.L.latLngBounds(boundsPts).pad(0.18), { maxZoom: 15 });
  }

  const totalMin = Math.round(totalDurationSec / 60);
  if (mapSub) {
    mapSub.textContent = `${routeMode === 'nearest' ? 'Nearest Path' : 'Visit Order'} · Exact Distance: ${attFmtDist(totalMeters)}${totalMin > 0 ? ` (~${attFmtDuration(totalMin)} drive)` : ''}${anyDirect ? ' · dashed = direct fallback' : ''}`;
  }

  if (legsPanel) {
    legsPanel.classList.remove('hidden');
    legsPanel.innerHTML = `
      <div class="att-legs-head">
        <span>${routeMode === 'nearest' ? 'Nearest Path Segments' : 'Route Segments (Visit Order)'}</span>
        <span>Total: ${esc(attFmtDist(totalMeters))}${totalMin > 0 ? ` · ~${esc(attFmtDuration(totalMin))}` : ''}</span>
      </div>
      <div class="att-legs-list">
        ${legResults.map((l) => {
          const mins = Math.round(l.durationSec / 60);
          return `
            <div class="att-leg-row">
              <span class="att-leg-path">[${esc(l.from.badge)}] ${esc(l.from.label)} &rarr; [${esc(l.to.badge)}] ${esc(l.to.label)}</span>
              <span class="att-leg-dist${l.direct ? ' direct' : ''}">${esc(attFmtDist(l.distanceMeters))}${mins > 0 ? ` · ${mins}m` : (l.direct ? ' (direct)' : '')}</span>
            </div>`;
        }).join('')}
      </div>`;
  }
}

async function selectAttendanceDay(attId) {
  _attState.selectedAttId = attId;
  const myDetailSeq = (_attState.detailSeq = (_attState.detailSeq || 0) + 1);
  // Cancel any in-flight OSRM route drawing from the previous member immediately
  _attState.renderSeq = (_attState.renderSeq || 0) + 1;

  document.querySelectorAll('#att-table-body tr, #att-history-body tr').forEach((tr) => {
    tr.classList.toggle('att-row-active', tr.dataset.attId === attId);
  });

  // Lookup member name & date right away for crisp loading headers
  const pool = (_attState.data?.records || []).concat(_attState.data?.historyAll || []);
  const rowMeta = pool.find((r) => String(r.id) === String(attId));
  const mName = rowMeta?.memberName || 'Field Member';
  const mDate = rowMeta?.attendanceDate || '';

  const mapTitle = document.getElementById('att-map-title');
  const mapSub = document.getElementById('att-map-sub');
  const mapLoader = document.getElementById('att-map-loading');
  const mapLoaderTitle = document.getElementById('att-map-loading-title');
  const tlTitle = document.getElementById('att-tl-title');
  const tlSub = document.getElementById('att-tl-sub');
  const tlCount = document.getElementById('att-tl-count');
  const tlHost = document.getElementById('att-timeline');
  const legsPanel = document.getElementById('att-legs-panel');

  // Clear previous member's route & segments immediately so stale data is NEVER shown
  if (_attState.routeLayer) _attState.routeLayer.clearLayers();
  if (legsPanel) { legsPanel.classList.add('hidden'); legsPanel.innerHTML = ''; }
  if (mapTitle) mapTitle.textContent = `${mName} — Loading GPS Route…`;
  if (mapSub) mapSub.textContent = `${mDate ? mDate + ' · ' : ''}Fetching attendance locations & route…`;
  if (mapLoaderTitle) mapLoaderTitle.textContent = `Loading ${mName}…`;
  if (mapLoader) mapLoader.classList.remove('hidden');

  if (tlTitle) tlTitle.textContent = `Activity Timeline — ${mName}`;
  if (tlSub) tlSub.textContent = `${mDate ? mDate + ' · ' : ''}Syncing chronological events…`;
  if (tlCount) tlCount.textContent = 'Loading…';
  if (tlHost) {
    tlHost.innerHTML = `
      <div class="att-tl-loading" aria-live="polite">
        <div class="att-tl-loading-head">
          <div class="att-loader-ring"></div>
          <div>
            <div class="att-loader-title">Loading ${esc(mName)}</div>
            <div class="att-loader-sub">${mDate ? esc(mDate) + ' · ' : ''}Fetching visits, surveys &amp; timestamps…</div>
          </div>
        </div>
        ${[1, 2, 3, 4].map(() => `
          <div class="att-tl-skel-row">
            <div class="att-skel att-skel-time"></div>
            <div class="att-skel att-skel-dot"></div>
            <div class="att-skel att-skel-card"></div>
          </div>`).join('')}
      </div>`;
  }

  try {
    const detail = await api(`/api/attendance/${encodeURIComponent(attId)}/detail`);
    if (myDetailSeq !== _attState.detailSeq) return; // user clicked another row meanwhile
    _attState.selectedDetail = detail;
    if (mapLoader) mapLoader.classList.add('hidden');
    renderAttendanceMapAndTimeline(detail);
  } catch (err) {
    if (myDetailSeq !== _attState.detailSeq) return;
    if (mapLoader) mapLoader.classList.add('hidden');
    if (tlHost) {
      tlHost.innerHTML = `<div class="muted small" style="padding:20px 0;text-align:center;color:#b91c1c;">${esc(err.message || 'Could not load activity timeline.')}</div>`;
    }
    if (tlCount) tlCount.textContent = 'Error';
    toast(err.message || 'Could not load attendance route.', true);
  }
}

function openMemberAttendanceHistory(userId, name) {
  _attState.historyUserId = userId;
  const card = document.getElementById('att-history-card');
  const title = document.getElementById('att-history-title');
  const body = document.getElementById('att-history-body');
  if (!card || !body) return;
  if (title) title.textContent = `Field Member: ${name} — Attendance History`;
  const all = dedupeAttendanceRecords(
    (_attState.data?.historyAll || []).filter((r) => r.userId === userId)
  ).sort((a, b) => (b.attendanceDate || '').localeCompare(a.attendanceDate || ''));
  if (!all.length) {
    body.innerHTML = '<tr><td colspan="8" class="muted" style="text-align:center;padding:18px;">No historical attendance records found for this member.</td></tr>';
  } else {
    body.innerHTML = all.map((r) => `
      <tr class="att-clickable-row" data-att-id="${esc(r.id)}">
        <td><strong>${esc(r.attendanceDate)}</strong></td>
        <td>${esc(attFmtTime(r.startTime))}</td>
        <td>${r.endTime ? esc(attFmtTime(r.endTime)) : (r.status === 'active' ? 'Active' : '—')}</td>
        <td>${r.summary?.locationsVisited || 0}</td>
        <td>${r.summary?.totalSurveys || 0}</td>
        <td>${esc(attFmtDist(r.summary?.totalDistanceMeters || 0))}</td>
        <td>${r.status === 'active' ? 'Active' : esc(attFmtDuration(r.summary?.totalDurationMinutes || 0))}</td>
        <td>${attStatusBadge(r.status)}</td>
      </tr>`).join('');
  }
  card.classList.remove('hidden');
  card.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

function populateAttendanceFilterOptions(data) {
  const memberSel = document.getElementById('att-filter-member');
  const distSel = document.getElementById('att-filter-district');
  const muniSel = document.getElementById('att-filter-municipality');

  // 1. Field Members: merge API members + cached state.users (non-admin)
  const memMap = new Map();
  (data?.members || []).forEach((m) => {
    if (m?.id) memMap.set(String(m.id), m.fullName || m.username || m.email || String(m.id));
  });
  (state.users || [])
    .filter((u) => String(u.role || '').toLowerCase() !== 'admin' && u.active !== false)
    .forEach((u) => {
      if (u?.id && !memMap.has(String(u.id))) memMap.set(String(u.id), u.fullName || u.username || u.email || String(u.id));
    });
  const members = Array.from(memMap.entries())
    .map(([id, fullName]) => ({ id, fullName }))
    .sort((a, b) => a.fullName.localeCompare(b.fullName));

  // 2. Districts & cascading Municipalities: merge API + boreholes + Tanzania codes
  const distSet = new Set();
  const muniByDist = new Map();
  const allMuniSet = new Set();
  const addPair = (d, m) => {
    const dc = String(d || '').trim();
    const mc = String(m || '').trim();
    if (dc) {
      distSet.add(dc);
      if (!muniByDist.has(dc.toLowerCase())) muniByDist.set(dc.toLowerCase(), new Set());
      if (mc) muniByDist.get(dc.toLowerCase()).add(mc);
    }
    if (mc) allMuniSet.add(mc);
  };
  (data?.filters?.districts || []).forEach((d) => addPair(d, ''));
  (data?.filters?.municipalities || []).forEach((m) => addPair('', m));
  (data?.records || []).forEach((r) => addPair(r.district, r.municipality));
  (state.boreholes || []).forEach((b) => addPair(b.district, b.municipality));
  (state.tanzaniaCodes || []).forEach((c) => addPair(c.district, c.localCouncil));

  const fillSel = (sel, items, placeholder, getVal, getLbl) => {
    if (!sel) return;
    const prev = sel.value;
    sel.innerHTML = `<option value="">${placeholder}</option>` +
      items.map((x) => `<option value="${esc(getVal(x))}">${esc(getLbl(x))}</option>`).join('');
    if (prev && items.some((x) => String(getVal(x)) === prev)) {
      sel.value = prev;
    } else {
      sel.value = '';
    }
  };

  fillSel(memberSel, members, 'All Members', (m) => m.id, (m) => m.fullName);
  const districts = Array.from(distSet).sort((a, b) => a.localeCompare(b));
  fillSel(distSel, districts, 'All Districts', (x) => x, (x) => x);

  const chosenDist = String(distSel?.value || '').trim().toLowerCase();
  const munis = chosenDist && muniByDist.has(chosenDist) && muniByDist.get(chosenDist).size
    ? Array.from(muniByDist.get(chosenDist)).sort((a, b) => a.localeCompare(b))
    : Array.from(allMuniSet).sort((a, b) => a.localeCompare(b));
  fillSel(muniSel, munis, 'All Municipalities', (x) => x, (x) => x);
}

function dedupeAttendanceRecords(records) {
  const rank = (status) => {
    const s = String(status || '').toLowerCase();
    if (s === 'completed') return 4;
    if (s === 'active') return 3;
    if (s === 'auto_closed' || s === 'incomplete') return 2;
    return 1;
  };
  const ts = (iso) => {
    const t = new Date(iso || 0).getTime();
    return Number.isFinite(t) ? t : 0;
  };
  const byKey = new Map();
  for (const r of (records || [])) {
    const who = String(r.userId || r.memberName || '').trim().toLowerCase();
    const day = String(r.attendanceDate || '').trim();
    if (!who || !day) continue;
    const key = `${who}|${day}`;
    const prev = byKey.get(key);
    if (!prev) {
      byKey.set(key, r);
      continue;
    }
    const rScore = rank(r.status);
    const pScore = rank(prev.status);
    const rTime = Math.max(ts(r.endTime), ts(r.serverUpdatedAt), ts(r.startTime));
    const pTime = Math.max(ts(prev.endTime), ts(prev.serverUpdatedAt), ts(prev.startTime));
    const rWork = (r.summary?.totalSurveys || 0) + (r.summary?.locationsVisited || 0);
    const pWork = (prev.summary?.totalSurveys || 0) + (prev.summary?.locationsVisited || 0);
    const replace = rScore > pScore || (rScore === pScore && (rTime > pTime || (rTime === pTime && rWork > pWork)));
    if (replace) byKey.set(key, r);
  }
  return Array.from(byKey.values()).sort((a, b) =>
    (String(b.attendanceDate || '') + String(b.startTime || '')).localeCompare(String(a.attendanceDate || '') + String(a.startTime || ''))
  );
}

function renderAttendanceOverview(data) {
  const rawRecords = data?.records || [];
  const dedupedRecords = dedupeAttendanceRecords(rawRecords);
  if (data) data.records = dedupedRecords;
  const surveyTypeFilter = String(document.getElementById('att-filter-survey-type')?.value || '').trim().toUpperCase();
  const records = surveyTypeFilter
    ? dedupedRecords.filter((r) => {
        const s = r.summary || {};
        if (surveyTypeFilter === 'RECCE') return (s.recceCount || 0) > 0;
        if (surveyTypeFilter === 'BASELINE') return (s.baselineCount || 0) > 0;
        if (surveyTypeFilter === 'REHAB') return (s.rehabCount || 0) > 0;
        return true;
      })
    : dedupedRecords;
  const k = data?.kpis || {};
  const activeCount = records.filter((r) => String(r.status || '').toLowerCase() === 'active').length;
  const completedCount = records.filter((r) => String(r.status || '').toLowerCase() === 'completed').length;
  const totalMinutes = records.reduce((acc, r) => acc + Number(r.summary?.totalDurationMinutes || 0), 0);
  const totalLocations = records.reduce((acc, r) => acc + Number(r.summary?.locationsVisited || 0), 0);
  const totalSurveys = records.reduce((acc, r) => acc + Number(r.summary?.totalSurveys || 0), 0);
  const set = (id, val) => { const el = document.getElementById(id); if (el) el.textContent = val; };
  set('att-kpi-total', k.totalRegisteredMembers ?? 0);
  set('att-kpi-active', activeCount);
  set('att-kpi-completed', completedCount);
  set('att-kpi-absent', k.absentCount ?? 0);
  set('att-kpi-hours', `${Math.round((totalMinutes / 60) * 10) / 10}h`);
  set('att-kpi-locations', totalLocations);
  set('att-kpi-surveys', totalSurveys);

  populateAttendanceFilterOptions(data);

  const absent = surveyTypeFilter ? [] : (data?.absentMembers || []);
  const rows = records.concat(absent);
  const countEl = document.getElementById('att-table-count');
  if (countEl) countEl.textContent = surveyTypeFilter ? `${records.length} with ${surveyTypeFilter}` : `${records.length} present · ${absent.length} absent`;

  const tbody = document.getElementById('att-table-body');
  if (!tbody) return;
  if (!rows.length) {
    tbody.innerHTML = '<tr><td colspan="13" class="muted" style="text-align:center;padding:24px;">No attendance records found for the selected filters.</td></tr>';
    return;
  }

  tbody.innerHTML = rows.map((r) => {
    const s = r.summary || {};
    const clickable = Boolean(r.id);
    const activeCls = r.id && r.id === _attState.selectedAttId ? ' att-row-active' : '';
    const totalSrv = s.totalSurveys ?? ((s.recceCount || 0) + (s.baselineCount || 0) + (s.rehabCount || 0));
    return `
      <tr class="${clickable ? 'att-clickable-row' : ''}${activeCls}" ${clickable ? `data-att-id="${esc(r.id)}"` : ''}>
        <td><strong>${esc(r.memberName)}</strong></td>
        <td>${esc(r.attendanceDate)}</td>
        <td>${esc(attFmtTime(r.startTime))}</td>
        <td>${r.endTime ? esc(attFmtTime(r.endTime)) : (r.status === 'active' ? 'Active' : '—')}</td>
        <td>${r.status === 'active' ? esc(attFmtDuration(s.totalDurationMinutes)) + ' *' : esc(attFmtDuration(s.totalDurationMinutes))}</td>
        <td><strong>${totalSrv}</strong></td>
        <td>${s.recceCount || 0}</td>
        <td>${s.baselineCount || 0}</td>
        <td>${s.rehabCount || 0}</td>
        <td>${s.locationsVisited || 0}</td>
        <td>${esc(attFmtDist(s.totalDistanceMeters || 0))}</td>
        <td>${attStatusBadge(r.status)}</td>
        <td>
          <div style="display:flex;gap:6px;">
            <button type="button" class="btn btn-ghost btn-sm" data-att-history="${esc(r.userId)}" data-att-name="${esc(r.memberName)}">History</button>
          </div>
        </td>
      </tr>`;
  }).join('');

  if (records.length && (!_attState.selectedAttId || !records.some((r) => r.id === _attState.selectedAttId))) {
    selectAttendanceDay(records[0].id);
  }
}

async function loadAttendance() {
  initAttendanceControls();
  if (!state.tanzaniaCodes?.length || !state.users?.length) {
    try { await loadReferenceData(); } catch {}
  }
  populateAttendanceFilterOptions(_attState.data);

  const params = new URLSearchParams();
  const d = document.getElementById('att-filter-date')?.value;
  const m = document.getElementById('att-filter-member')?.value;
  const dist = document.getElementById('att-filter-district')?.value;
  const muni = document.getElementById('att-filter-municipality')?.value;
  if (d) params.set('date', d);
  if (m) params.set('userId', m);
  if (dist) params.set('district', dist);
  if (muni) params.set('municipality', muni);
  const qs = params.toString();

  try {
    const data = await api(`/api/attendance${qs ? '?' + qs : ''}`);
    _attState.data = data;
    renderAttendanceOverview(data);
    ensureAttendanceMap();
  } catch (err) {
    const tbody = document.getElementById('att-table-body');
    if (tbody) tbody.innerHTML = `<tr><td colspan="12" style="text-align:center;padding:24px;color:#b91c1c;">${esc(err.message || 'Attendance endpoint unavailable. Redeploy Code.gs to enable.')}</td></tr>`;
    toast(err.message || 'Could not load attendance data.', true);
  }
}

function exportAttendanceExcel() {
  const data = _attState.data;
  if (!data) { toast('Load attendance data first.', true); return; }
  const rows = (data.records || []).concat(data.absentMembers || []);
  const summaryRows = [
    ['Metric', 'Value'],
    ['Registered Field Members', data.kpis?.totalRegisteredMembers ?? 0],
    ['Active in Field', data.kpis?.activeInField ?? 0],
    ['Completed', data.kpis?.completedCount ?? 0],
    ['Not Marked / Absent', data.kpis?.absentCount ?? 0],
    ['Total Working Hours', data.kpis?.totalWorkingHours ?? 0],
    ['Total Unique Locations Visited', data.kpis?.totalLocationsVisited ?? 0],
    ['Total Surveys Submitted', data.kpis?.totalSurveysSubmitted ?? 0],
    ['Total Distance (km)', data.kpis?.totalDistanceKm ?? 0],
  ];
  const memberRows = rows.map((r) => ({
    'Member Name': r.memberName,
    'Date': r.attendanceDate,
    'Start Time': attFmtTime(r.startTime),
    'End Time': r.endTime ? attFmtTime(r.endTime) : (r.status === 'active' ? 'Active' : ''),
    'Duration (mins)': r.summary?.totalDurationMinutes || 0,
    'Duration': attFmtDuration(r.summary?.totalDurationMinutes || 0),
    'Unique Locations Visited': r.summary?.locationsVisited || 0,
    'Recce Surveys': r.summary?.recceCount || 0,
    'Baseline Surveys': r.summary?.baselineCount || 0,
    'Rehab Surveys': r.summary?.rehabCount || 0,
    'Total Surveys': r.summary?.totalSurveys || 0,
    'Distance (m)': Math.round(r.summary?.totalDistanceMeters || 0),
    'Status': r.status,
    'District': r.district || '',
    'Municipality': r.municipality || '',
    'Start GPS': r.startLat ? `${r.startLat}, ${r.startLon}` : '',
    'End GPS': r.endLat != null ? `${r.endLat}, ${r.endLon}` : '',
  }));
  const timelineRows = (_attState.selectedDetail?.timeline || []).map((e) => ({
    'Date': e.attendanceDate,
    'Time': attFmtTime(e.eventTime),
    'Member': _attState.selectedDetail?.attendance?.memberName || '',
    'Activity': e.eventType,
    'Borehole ID': e.boreholeId || '',
    'Survey ID': e.surveyId || '',
    'Survey Type': e.surveyType || '',
    'Survey Status': e.surveyStatus || '',
    'Latitude': e.latitude,
    'Longitude': e.longitude,
    'Notes': e.notes || '',
  }));

  const stamp = new Date().toISOString().slice(0, 10);
  if (typeof window.XLSX !== 'undefined') {
    const wb = window.XLSX.utils.book_new();
    window.XLSX.utils.book_append_sheet(wb, window.XLSX.utils.aoa_to_sheet(summaryRows), 'Summary');
    window.XLSX.utils.book_append_sheet(wb, window.XLSX.utils.json_to_sheet(memberRows), 'Member Attendance');
    if (timelineRows.length) {
      window.XLSX.utils.book_append_sheet(wb, window.XLSX.utils.json_to_sheet(timelineRows), 'Activity Timeline');
    }
    window.XLSX.writeFile(wb, `OyuGreen_Field_Attendance_${stamp}.xlsx`);
    toast('Excel attendance report exported!');
  } else {
    // Graceful CSV fallback if SheetJS CDN is blocked/offline
    const headers = Object.keys(memberRows[0] || { 'Member Name': '' });
    const csv = [headers.join(',')]
      .concat(memberRows.map((r) => headers.map((h) => `"${String(r[h] ?? '').replace(/"/g, '""')}"`).join(',')))
      .join('\r\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `OyuGreen_Field_Attendance_${stamp}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    toast('Exported CSV fallback (Excel library unavailable).');
  }
}

// =========================================================================
// Monthly Surveyor Targets Module (Recce / Baseline / Rehab)
// =========================================================================
const _tgtState = {
  bound: false,
  data: null,
  editingId: '',
};

function currentMonthIso() {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  return `${y}-${m}`;
}

function tgtPct(done, target) {
  if (!target || target <= 0) return null;
  return Math.min(100, Math.round((done / target) * 100));
}

function tgtProgressCell(done, target, kind) {
  const pct = tgtPct(done, target);
  const label = pct === null ? (done > 0 ? `${done} done` : 'No target') : `${pct}%`;
  const width = pct === null ? (done > 0 ? 100 : 0) : pct;
  return `
    <div class="tgt-prog-cell">
      <div class="tgt-prog-top">
        <span>${done} / ${target}</span>
        <span class="muted" style="font-weight:500;">${esc(label)}</span>
      </div>
      <div class="tgt-prog-bar">
        <div class="tgt-prog-fill ${kind}" style="width:${width}%;"></div>
      </div>
    </div>`;
}

function tgtStatusPill(row) {
  const hasTarget = (row.recceTarget + row.baselineTarget + row.rehabTarget) > 0;
  if (!row.id || !hasTarget) return '<span class="pill pill-info">No Target</span>';
  const recceOk = row.recceTarget === 0 || row.recceAchieved >= row.recceTarget;
  const baseOk = row.baselineTarget === 0 || row.baselineAchieved >= row.baselineTarget;
  const rehabOk = row.rehabTarget === 0 || row.rehabAchieved >= row.rehabTarget;
  if (recceOk && baseOk && rehabOk) return '<span class="pill pill-success">Achieved</span>';
  const pct = tgtPct(row.totalAchieved, row.totalTarget) || 0;
  if (pct >= 50) return '<span class="pill pill-warning">In Progress</span>';
  return '<span class="pill pill-danger">Behind</span>';
}

function setTargetPickerValue(prefix, ym) {
  const val = /^\d{4}-\d{2}$/.test(String(ym || '')) ? String(ym) : currentMonthIso();
  const [y, m] = val.split('-');
  const hid = document.getElementById(`tgt-${prefix}-month`);
  const mSel = document.getElementById(`tgt-${prefix}-m`);
  const ySel = document.getElementById(`tgt-${prefix}-y`);
  if (hid) hid.value = val;
  if (mSel) mSel.value = m;
  if (ySel) {
    if (!Array.from(ySel.options).some((o) => o.value === y)) {
      const opt = document.createElement('option');
      opt.value = y; opt.textContent = y;
      ySel.appendChild(opt);
    }
    ySel.value = y;
  }
}

function readTargetPickerValue(prefix) {
  const y = document.getElementById(`tgt-${prefix}-y`)?.value || currentMonthIso().slice(0, 4);
  const m = document.getElementById(`tgt-${prefix}-m`)?.value || currentMonthIso().slice(5, 7);
  const val = `${y}-${m}`;
  const hid = document.getElementById(`tgt-${prefix}-month`);
  if (hid) hid.value = val;
  return val;
}

function initTargetsControls() {
  if (_tgtState.bound) return;
  _tgtState.bound = true;

  const defMonth = currentMonthIso();
  setTargetPickerValue('input', document.getElementById('tgt-input-month')?.value || defMonth);
  setTargetPickerValue('filter', document.getElementById('tgt-filter-month')?.value || defMonth);

  const onInputPickerChange = () => readTargetPickerValue('input');
  document.getElementById('tgt-input-m')?.addEventListener('change', onInputPickerChange);
  document.getElementById('tgt-input-y')?.addEventListener('change', onInputPickerChange);

  const onFilterPickerChange = () => {
    const fm = readTargetPickerValue('filter');
    if (fm && !_tgtState.editingId) setTargetPickerValue('input', fm);
    loadTargets();
  };
  document.getElementById('tgt-filter-m')?.addEventListener('change', onFilterPickerChange);
  document.getElementById('tgt-filter-y')?.addEventListener('change', onFilterPickerChange);
  document.getElementById('tgt-filter-month')?.addEventListener('change', () => {
    const fm = document.getElementById('tgt-filter-month')?.value;
    if (fm) setTargetPickerValue('filter', fm);
    if (fm && !_tgtState.editingId) setTargetPickerValue('input', fm);
    loadTargets();
  });
  document.getElementById('tgt-filter-user')?.addEventListener('change', () => loadTargets());
  document.getElementById('tgt-refresh-btn')?.addEventListener('click', () => loadTargets());
  document.getElementById('tgt-reset-btn')?.addEventListener('click', resetTargetForm);

  document.getElementById('tgt-form')?.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const userId = document.getElementById('tgt-input-user')?.value || '';
    const month = document.getElementById('tgt-input-month')?.value || currentMonthIso();
    const recceTarget = Math.max(0, Math.floor(Number(document.getElementById('tgt-input-recce')?.value || 0)));
    const baselineTarget = Math.max(0, Math.floor(Number(document.getElementById('tgt-input-baseline')?.value || 0)));
    const rehabTarget = Math.max(0, Math.floor(Number(document.getElementById('tgt-input-rehab')?.value || 0)));
    const notes = (document.getElementById('tgt-input-notes')?.value || '').trim();
    if (!userId) { toast('Please select a surveyor.', true); return; }

    const saveBtn = document.getElementById('tgt-save-btn');
    if (saveBtn) { saveBtn.disabled = true; saveBtn.textContent = 'Saving...'; }
    try {
      await api('/api/targets', {
        method: 'POST',
        body: JSON.stringify({ userId, month, recceTarget, baselineTarget, rehabTarget, notes }),
      });
      toast('Monthly target saved!');
      setTargetPickerValue('filter', month);
      resetTargetForm();
      await loadTargets();
    } catch (err) {
      toast(err.message || 'Could not save target.', true);
    } finally {
      if (saveBtn) { saveBtn.disabled = false; saveBtn.textContent = 'Save Target'; }
    }
  });

  document.getElementById('tgt-table-body')?.addEventListener('click', async (ev) => {
    const editBtn = ev.target.closest('[data-tgt-edit]');
    if (editBtn) {
      const uid = editBtn.dataset.tgtUser || '';
      const pool = (_tgtState.data?.targets || []).concat(_tgtState.data?.unassignedMembers || []);
      const row = pool.find((r) => String(r.userId) === String(uid));
      if (!row) return;
      _tgtState.editingId = row.id || '';
      document.getElementById('tgt-form-title').textContent = row.id ? `Edit Target — ${row.memberName}` : `Assign Target — ${row.memberName}`;
      document.getElementById('tgt-input-user').value = row.userId;
      setTargetPickerValue('input', row.month || currentMonthIso());
      document.getElementById('tgt-input-recce').value = row.recceTarget ?? 0;
      document.getElementById('tgt-input-baseline').value = row.baselineTarget ?? 0;
      document.getElementById('tgt-input-rehab').value = row.rehabTarget ?? 0;
      document.getElementById('tgt-input-notes').value = row.notes || '';
      document.getElementById('tgt-form')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      return;
    }

    const delBtn = ev.target.closest('[data-tgt-delete]');
    if (delBtn) {
      const id = delBtn.dataset.tgtDelete;
      if (!id) return;
      if (!window.confirm('Delete this monthly target assignment?')) return;
      try {
        await api(`/api/targets/${encodeURIComponent(id)}`, { method: 'DELETE' });
        toast('Target removed.');
        await loadTargets();
      } catch (err) {
        toast(err.message || 'Could not delete target.', true);
      }
    }
  });
}

function resetTargetForm() {
  _tgtState.editingId = '';
  const title = document.getElementById('tgt-form-title');
  if (title) title.textContent = 'Assign Monthly Target';
  const u = document.getElementById('tgt-input-user');
  if (u) u.value = '';
  const fm = document.getElementById('tgt-filter-month')?.value;
  setTargetPickerValue('input', fm || currentMonthIso());
  document.getElementById('tgt-input-recce').value = '0';
  document.getElementById('tgt-input-baseline').value = '0';
  document.getElementById('tgt-input-rehab').value = '0';
  document.getElementById('tgt-input-notes').value = '';
}

function populateTargetSurveyorDropdowns(members) {
  const list = (members || []).slice().sort((a, b) => String(a.fullName || '').localeCompare(String(b.fullName || '')));
  const inSel = document.getElementById('tgt-input-user');
  const fltSel = document.getElementById('tgt-filter-user');
  if (inSel) {
    const prev = inSel.value;
    inSel.innerHTML = '<option value="">Select surveyor...</option>' +
      list.map((m) => `<option value="${esc(m.id)}">${esc(m.fullName)}</option>`).join('');
    if (prev && list.some((m) => String(m.id) === String(prev))) inSel.value = prev;
  }
  if (fltSel) {
    const prev = fltSel.value;
    fltSel.innerHTML = '<option value="">All Surveyors</option>' +
      list.map((m) => `<option value="${esc(m.id)}">${esc(m.fullName)}</option>`).join('');
    if (prev && list.some((m) => String(m.id) === String(prev))) fltSel.value = prev;
  }
}

function mergedTargetMembers(apiMembers) {
  const byId = new Map();
  const add = (u) => {
    if (!u || !u.id) return;
    if (String(u.role || '').toLowerCase() === 'admin') return;
    if (u.active === false) return;
    const id = String(u.id);
    const fullName = String(u.fullName || u.username || u.email || id).trim();
    if (!fullName) return;
    if (!byId.has(id)) byId.set(id, { id, fullName });
  };
  (apiMembers || []).forEach(add);
  (state.users || []).forEach(add);
  return Array.from(byId.values()).sort((a, b) => a.fullName.localeCompare(b.fullName));
}

function renderTargets(data) {
  const t = data?.totals || {};
  const set = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = v; };
  set('tgt-kpi-assigned', t.assignedCount ?? 0);
  set('tgt-kpi-month-sub', data?.month || currentMonthIso());
  set('tgt-kpi-recce', `${t.recceAchieved ?? 0} / ${t.recceTarget ?? 0}`);
  set('tgt-kpi-baseline', `${t.baselineAchieved ?? 0} / ${t.baselineTarget ?? 0}`);
  set('tgt-kpi-rehab', `${t.rehabAchieved ?? 0} / ${t.rehabTarget ?? 0}`);
  const rPct = tgtPct(t.recceAchieved ?? 0, t.recceTarget ?? 0);
  const bPct = tgtPct(t.baselineAchieved ?? 0, t.baselineTarget ?? 0);
  const hPct = tgtPct(t.rehabAchieved ?? 0, t.rehabTarget ?? 0);
  set('tgt-kpi-recce-pct', rPct === null ? 'No target set' : `${rPct}% achieved`);
  set('tgt-kpi-baseline-pct', bPct === null ? 'No target set' : `${bPct}% achieved`);
  set('tgt-kpi-rehab-pct', hPct === null ? 'No target set' : `${hPct}% achieved`);

  populateTargetSurveyorDropdowns(mergedTargetMembers(data?.members));

  const assigned = data?.targets || [];
  const unassigned = data?.unassignedMembers || [];
  const allRows = assigned.concat(unassigned);
  set('tgt-table-count', `${assigned.length} assigned · ${unassigned.length} unassigned`);

  const tbody = document.getElementById('tgt-table-body');
  if (!tbody) return;
  if (!allRows.length) {
    tbody.innerHTML = '<tr><td colspan="8" class="muted" style="text-align:center;padding:24px;">No surveyors found.</td></tr>';
    return;
  }

  tbody.innerHTML = allRows.map((r) => {
    const overall = tgtPct(r.totalAchieved || 0, r.totalTarget || 0);
    return `
      <tr class="${r.id ? '' : 'tgt-row-unassigned'}">
        <td><strong>${esc(r.memberName || '—')}</strong><div class="muted small">${esc(r.month || '')}</div></td>
        <td>${tgtProgressCell(r.recceAchieved || 0, r.recceTarget || 0, 'recce')}</td>
        <td>${tgtProgressCell(r.baselineAchieved || 0, r.baselineTarget || 0, 'baseline')}</td>
        <td>${tgtProgressCell(r.rehabAchieved || 0, r.rehabTarget || 0, 'rehab')}</td>
        <td><strong>${overall === null ? '—' : `${overall}%`}</strong></td>
        <td>${tgtStatusPill(r)}</td>
        <td class="small muted">${esc(r.notes || '—')}</td>
        <td>
          <div style="display:flex;gap:6px;">
            <button type="button" class="btn btn-outline btn-xs" data-tgt-edit="1" data-tgt-user="${esc(r.userId)}">${r.id ? 'Edit' : 'Set Target'}</button>
            ${r.id ? `<button type="button" class="btn btn-ghost btn-xs" style="color:#b91c1c;" data-tgt-delete="${esc(r.id)}">Delete</button>` : ''}
          </div>
        </td>
      </tr>`;
  }).join('');
}

async function loadTargets() {
  initTargetsControls();
  // Immediately populate surveyor dropdowns from cached/reference users so they are never empty.
  if (!state.users?.length) {
    try { await loadReferenceData(); } catch {}
  }
  populateTargetSurveyorDropdowns(mergedTargetMembers(_tgtState.data?.members));

  const month = document.getElementById('tgt-filter-month')?.value || currentMonthIso();
  const userId = document.getElementById('tgt-filter-user')?.value || '';
  const qs = new URLSearchParams({ month });
  if (userId) qs.set('userId', userId);
  try {
    const data = await api(`/api/targets?${qs.toString()}`);
    _tgtState.data = data;
    renderTargets(data);
  } catch (err) {
    populateTargetSurveyorDropdowns(mergedTargetMembers([]));
    const tbody = document.getElementById('tgt-table-body');
    if (tbody) tbody.innerHTML = `<tr><td colspan="8" style="text-align:center;padding:24px;color:#b91c1c;">${esc(err.message || 'Targets endpoint unavailable. Redeploy Code.gs to enable.')}</td></tr>`;
    toast(err.message || 'Could not load targets.', true);
  }
}

