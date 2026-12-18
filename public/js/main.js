// App controller: polling, selection, layer toggles, the mobile sheet.

import { state, LAYERS, REFRESH_MS, on, emit, findItem } from './state.js';
import { createMap, syncLayer, syncStops, setLayerVisible, setTheme, highlight, focus, goHome, view } from './map.js';
import { renderLayers, renderTabs, renderFeed, renderSummary, renderDetail, wallModal, sourcesModal } from './panel.js';
import { icon } from './icons.js';
import { $, esc, store, debounce, isMobile, shortAge, setCityOffset } from './util.js';

const WEATHER_MS = 5 * 60_000;
const STOPS_MIN_ZOOM = 14;

// ---- Data ---------------------------------------------------------------------

async function getJson(url) {
  const res = await fetch(url, { headers: { accept: 'application/json' }, cache: 'no-store' });
  const body = await res.json().catch(() => null);
  if (!body) throw new Error(`Bad response (${res.status})`);
  return body;
}

// While the server is still finding buses, ask it more often. This reads the
// server's memory only; it does not add calls to Winnipeg Transit.
const WARMUP_POLL_MS = 20_000;
let lastTransitPoll = 0;

async function refreshLayer(id) {
  const layer = LAYERS.find((l) => l.id === id);
  if (!state.enabled[id]) return;
  if (id === 'transit') lastTransitPoll = Date.now();
  let body = null;
  try {
    body = await getJson(layer.endpoint);
  } catch (err) {
    body = { ok: false, error: 'Could not reach the Winnipeg Pulse server', unreachable: true };
  }
  state.serverReachable = !body.unreachable;
  setCityOffset(body.utcOffsetMinutes);
  if (!state.enabled[id]) return; // toggled off while the request was in flight
  if (body.needsKey) {
    state.data[id] = null;
    state.meta[id] = { status: 'nokey', fetchedAt: null, error: null };
  } else if (body.ok && body.data) {
    state.data[id] = body.data;
    state.meta[id] = { status: body.stale ? 'stale' : 'live', fetchedAt: body.fetchedAt, error: body.error };
  } else {
    // Live only: when a feed is down the layer empties instead of freezing in time.
    state.data[id] = null;
    state.meta[id] = { status: 'offline', fetchedAt: null, error: body.error || 'Feed unavailable' };
  }
  emit('data', id);
}

async function refreshWeather() {
  try {
    const body = await getJson('/api/weather');
    state.weather = body.ok ? body.data : null;
  } catch {
    state.weather = null;
  }
  renderWeather();
  if (state.tab === 'overview') renderFeed();
}

let refreshing = false;
async function refreshAll() {
  if (refreshing) return;
  refreshing = true;
  document.body.classList.add('is-refreshing');
  state.nextRefresh = Date.now() + REFRESH_MS;
  await Promise.all(LAYERS.filter((l) => state.enabled[l.id]).map((l) => refreshLayer(l.id)));
  state.lastRefresh = Date.now();
  refreshing = false;
  document.body.classList.remove('is-refreshing');
  if (state.selectedId?.startsWith('st-')) loadDepartures(state.selectedId);
  renderLive();
}

on('data', (id) => {
  syncLayer(id);
  renderLayers();
  renderSummary();
  renderFeed();
  if (state.selectedId) {
    // The selected thing may have ended (a cleared collision, a finished trip).
    if (!findItem(state.selectedId)) select(null);
    else {
      renderDetail();
      highlight(state.selectedId);
    }
  }
  if (id === 'transit') loadStops();
  restoreSharedSelection();
});

// ---- Header: live status and weather ---------------------------------------------

function renderLive() {
  const el = $('#live');
  const text = $('#live-text');
  const metas = LAYERS.filter((l) => state.enabled[l.id]).map((l) => state.meta[l.id]);
  const problem = metas.some((m) => m.status === 'offline' || m.status === 'stale');
  const loading = metas.length && metas.every((m) => m.status === 'loading');
  // navigator.onLine is unreliable, so "offline" means our own server could not be reached.
  const offline = state.serverReachable === false;
  el.dataset.state = offline ? 'offline' : loading ? 'loading' : problem ? 'warn' : 'live';
  if (offline) text.textContent = 'Offline — retrying';
  else if (!metas.length) text.textContent = 'All layers hidden';
  else if (loading) text.textContent = 'Connecting…';
  else {
    const secs = Math.max(0, Math.round((Date.now() - state.lastRefresh) / 1000));
    text.textContent = `${problem ? 'Partly live' : 'Live'} · updated ${secs < 5 ? 'just now' : `${shortAge(new Date(state.lastRefresh).toISOString())} ago`}`;
  }
}

function renderWeather() {
  const el = $('#weather');
  const w = state.weather;
  if (!w || w.temperature === null) {
    el.hidden = true;
    return;
  }
  el.hidden = false;
  const alert = w.warnings?.length;
  el.classList.toggle('has-alert', Boolean(alert));
  el.innerHTML = `<b>${Math.round(w.temperature)}°</b><span>${esc(alert ? w.warnings[0].title : w.condition || '')}</span>`;
  el.title = `${w.condition || ''}${w.feelsLike !== null ? ` · feels like ${Math.round(w.feelsLike)}°` : ''} · ${w.station || 'Winnipeg'}`;
}

// ---- Selection ------------------------------------------------------------------

function select(id, { fly = false } = {}) {
  state.selectedId = id && findItem(id) ? id : null;
  state.detailExtra = null;
  const open = renderDetail();
  highlight(state.selectedId);
  if (open) {
    if (isMobile() && document.body.dataset.sheet === 'peek') setSheet('half');
    if (fly) requestAnimationFrame(() => focus(state.selectedId));
    if (state.selectedId.startsWith('st-')) loadDepartures(state.selectedId);
    $('#detail .back')?.focus({ preventScroll: true });
  }
  writeHash();
}

on('select', (id) => select(id));

async function loadDepartures(id) {
  const stop = state.stops.get(id);
  if (!stop) return;
  if (state.detailExtra?.id !== id) {
    state.detailExtra = { id, loading: true };
    renderDetail();
  }
  try {
    const body = await getJson(`/api/transit/stops/${stop.number}`);
    if (state.selectedId !== id) return;
    state.detailExtra = body.ok ? { id, departures: body.data.departures, fetchedAt: body.fetchedAt } : { id, error: body.error || 'Departures are unavailable right now.' };
  } catch {
    if (state.selectedId !== id) return;
    state.detailExtra = { id, error: 'Departures are unavailable right now.' };
  }
  renderDetail();
}

// Stops for the visible area, only when zoomed in with live transit available.
const loadStops = debounce(async () => {
  const live = state.data.transit?.live;
  if (!state.enabled.transit || (live !== 'live' && live !== 'warming')) return;
  const v = view();
  if (v.zoom < STOPS_MIN_ZOOM) return;
  const b = v.bounds;
  try {
    const body = await getJson(`/api/transit/stops?bbox=${[b.getWest(), b.getSouth(), b.getEast(), b.getNorth()].map((n) => n.toFixed(4)).join(',')}`);
    if (!body.ok) return;
    if (state.stops.size > 1500) {
      const keep = state.selectedId?.startsWith('st-') ? state.stops.get(state.selectedId) : null;
      state.stops.clear();
      if (keep) state.stops.set(keep.id, keep);
    }
    for (const s of body.data.stops) state.stops.set(s.id, s);
    syncStops();
  } catch {
    /* stops are a convenience; try again on the next move */
  }
}, 350);

// ---- Share links: #zoom/lat/lon/selected-id ---------------------------------------

let pendingShared = location.hash.split('/')[3] || null;

function restoreSharedSelection() {
  if (!pendingShared) return;
  if (findItem(pendingShared)) {
    const id = pendingShared;
    pendingShared = null;
    select(id);
  }
}

const writeHash = debounce(() => {
  const v = view();
  const base = `#${v.zoom.toFixed(2)}/${v.center[1].toFixed(5)}/${v.center[0].toFixed(5)}`;
  history.replaceState(null, '', state.selectedId && !state.selectedId.startsWith('bus-') ? `${base}/${state.selectedId}` : base);
}, 300);

on('map-move', () => {
  writeHash();
  loadStops();
});

// ---- Mobile bottom sheet ------------------------------------------------------------

const feed = $('#feed');
const SNAPS = ['peek', 'half', 'full'];

function sheetOffsets() {
  const h = feed.offsetHeight;
  return { full: 0, half: Math.max(0, h - Math.round(window.innerHeight * 0.5)), peek: h - 96 };
}

function setSheet(snap) {
  document.body.dataset.sheet = snap;
  feed.style.removeProperty('--sheet-y');
  $('#sheet-grip').setAttribute('aria-expanded', String(snap !== 'peek'));
}

function initSheet() {
  setSheet('peek');
  const grip = $('#sheet-grip');
  let drag = null;

  const start = (e) => {
    if (!isMobile() || (e.pointerType === 'mouse' && e.button !== 0)) return;
    const offsets = sheetOffsets();
    drag = { y: e.clientY, base: offsets[document.body.dataset.sheet], offsets, moved: 0, last: e.clientY, lastT: e.timeStamp, velocity: 0 };
  };
  const move = (e) => {
    if (!drag) return;
    const dy = e.clientY - drag.y;
    drag.moved = Math.max(drag.moved, Math.abs(dy));
    if (drag.moved < 6) return;
    feed.classList.add('is-dragging');
    const y = Math.min(drag.offsets.peek + 24, Math.max(0, drag.base + dy));
    feed.style.setProperty('--sheet-y', `${y}px`);
    const dt = e.timeStamp - drag.lastT;
    if (dt > 0) drag.velocity = (e.clientY - drag.last) / dt;
    drag.last = e.clientY;
    drag.lastT = e.timeStamp;
    e.preventDefault();
  };
  const end = () => {
    if (!drag) return;
    const d = drag;
    drag = null;
    feed.classList.remove('is-dragging');
    if (d.moved < 6) return;
    const current = parseFloat(feed.style.getPropertyValue('--sheet-y')) || 0;
    // A flick decides direction; otherwise snap to whichever stop is nearest.
    const projected = current + d.velocity * 180;
    const snap = SNAPS.reduce((best, s) => (Math.abs(d.offsets[s] - projected) < Math.abs(d.offsets[best] - projected) ? s : best), 'peek');
    setSheet(snap);
    grip.dataset.dragged = '1';
    setTimeout(() => delete grip.dataset.dragged, 50);
  };

  for (const el of [grip, $('#tabs')]) {
    el.addEventListener('pointerdown', start);
    el.addEventListener('touchmove', (e) => drag && drag.moved >= 6 && e.preventDefault(), { passive: false });
  }
  window.addEventListener('pointermove', move, { passive: false });
  window.addEventListener('pointerup', end);
  window.addEventListener('pointercancel', end);

  const toggle = () => {
    if (grip.dataset.dragged) return;
    setSheet(document.body.dataset.sheet === 'peek' ? 'half' : document.body.dataset.sheet === 'half' ? 'full' : 'peek');
  };
  grip.addEventListener('click', toggle);
  grip.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      toggle();
    }
  });
}

// ---- Modals and toast -----------------------------------------------------------------

const modal = $('#modal');

async function openModal(kind) {
  const inner = $('#modal-inner');
  modal.dataset.kind = kind;
  if (kind === 'wall') inner.innerHTML = wallModal();
  if (kind === 'sources') {
    inner.innerHTML = sourcesModal(null);
    getJson('/api/status')
      .then((status) => {
        if (modal.open && modal.dataset.kind === 'sources') inner.innerHTML = sourcesModal(status);
      })
      .catch(() => {});
  }
  if (!modal.open) modal.showModal();
}

modal.addEventListener('click', (e) => {
  if (e.target === modal) modal.close();
  const cam = e.target.closest('[data-id]');
  if (e.target.closest('[data-close-modal]')) modal.close();
  if (cam) {
    setTab('cameras');
    select(cam.dataset.id, { fly: true });
  }
});

let toastTimer;
function toast(message) {
  const el = $('#toast');
  el.textContent = message;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (el.hidden = true), 2600);
}

// ---- Events ---------------------------------------------------------------------------

function setTab(tab) {
  if (state.tab !== tab) {
    state.tab = tab;
    state.query = '';
  }
  renderTabs();
  renderFeed();
  $('#feed-body').scrollTop = 0;
}

function toggleLayer(id, force) {
  const next = force ?? !state.enabled[id];
  state.enabled[id] = next;
  store.set('layers', state.enabled);
  setLayerVisible(id, next);
  if (next) {
    state.meta[id] = { status: 'loading', fetchedAt: null, error: null };
    refreshLayer(id).then(renderLive);
  } else {
    state.data[id] = null;
    state.meta[id] = { status: 'off', fetchedAt: null, error: null };
    emit('data', id);
  }
  renderLayers();
  renderFeed();
  renderLive();
}

function applyTheme() {
  document.documentElement.dataset.theme = state.theme;
  document.querySelector('meta[name="theme-color"]').content = state.theme === 'dark' ? '#0d1418' : '#f4f1ea';
  $('#tool-theme').innerHTML = icon(state.theme === 'dark' ? 'sun' : 'moon', { size: 18 });
}

function bind() {
  $('#layers').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-layer]');
    if (btn) toggleLayer(btn.dataset.layer);
  });

  $('#tabs').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-tab]');
    if (!btn) return;
    if (state.selectedId) select(null);
    setTab(btn.dataset.tab);
    if (isMobile() && document.body.dataset.sheet === 'peek') setSheet('half');
  });
  $('#tabs').addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
    const tabs = [...$('#tabs').querySelectorAll('[data-tab]')];
    const i = tabs.findIndex((t) => t.dataset.tab === state.tab);
    const next = tabs[(i + (e.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length];
    setTab(next.dataset.tab);
    $(`#tabs [data-tab="${next.dataset.tab}"]`).focus();
  });

  feed.addEventListener('click', (e) => {
    const t = e.target;
    if (t.closest('[data-close-detail]')) return select(null);
    const open = t.closest('[data-open]');
    if (open) return openModal(open.dataset.open);
    const layerOn = t.closest('[data-layer-on]');
    if (layerOn) return toggleLayer(layerOn.dataset.layerOn, true);
    const goto_ = t.closest('[data-goto]');
    if (goto_) {
      if (goto_.dataset.filter) state.incidentFilter = goto_.dataset.filter;
      return setTab(goto_.dataset.goto);
    }
    const chip = t.closest('.chip[data-filter]');
    if (chip) {
      state.incidentFilter = chip.dataset.filter;
      return renderFeed();
    }
    const item = t.closest('[data-id]');
    if (item) select(item.dataset.id, { fly: true });
  });

  feed.addEventListener(
    'input',
    debounce((e) => {
      if (e.target.id !== 'search') return;
      state.query = e.target.value.trim();
      renderFeed();
    }, 120),
  );

  $('#live').addEventListener('click', () => {
    refreshAll();
    refreshWeather();
  });
  $('#weather').addEventListener('click', () => {
    if (state.selectedId) select(null);
    setTab('overview');
    if (isMobile()) setSheet('half');
  });

  $('#tool-home').addEventListener('click', goHome);
  $('#tool-theme').addEventListener('click', () => {
    state.theme = state.theme === 'dark' ? 'light' : 'dark';
    store.set('theme', state.theme);
    applyTheme();
    setTheme(state.theme);
  });
  $('#tool-share').addEventListener('click', async () => {
    const v = view();
    const url = `${location.origin}/#${v.zoom.toFixed(2)}/${v.center[1].toFixed(5)}/${v.center[0].toFixed(5)}${state.selectedId && !state.selectedId.startsWith('bus-') ? `/${state.selectedId}` : ''}`;
    try {
      if (navigator.share && isMobile()) await navigator.share({ title: 'Winnipeg Pulse', url });
      else {
        await navigator.clipboard.writeText(url);
        toast('Link to this view copied');
      }
    } catch {
      toast('Could not copy the link');
    }
  });
  $('#tool-sources').addEventListener('click', () => openModal('sources'));

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && state.selectedId && !modal.open) select(null);
  });

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && Date.now() >= state.nextRefresh) refreshAll();
  });
  window.addEventListener('online', refreshAll);
  window.addEventListener('offline', renderLive);
}

// ---- Boot -----------------------------------------------------------------------------

function boot() {
  $('#tool-home').innerHTML = icon('home', { size: 18 });
  $('#tool-share').innerHTML = icon('share', { size: 18 });
  $('#tool-sources').innerHTML = icon('info', { size: 18 });
  applyTheme();
  for (const l of LAYERS) if (!state.enabled[l.id]) state.meta[l.id] = { status: 'off', fetchedAt: null, error: null };
  renderLayers();
  renderTabs();
  renderFeed();
  renderLive();
  initSheet();
  bind();
  createMap();

  refreshAll();
  refreshWeather();
  // One-second heartbeat: keeps "updated 12s ago" honest and fires the minute refresh.
  // Hidden tabs do not poll; they catch up the moment they become visible again.
  setInterval(() => {
    renderLive();
    if (document.hidden) return;
    if (Date.now() >= state.nextRefresh) refreshAll();
    else if (state.data.transit?.live === 'warming' && Date.now() - lastTransitPoll > WARMUP_POLL_MS) refreshLayer('transit');
  }, 1000);
  setInterval(() => !document.hidden && refreshWeather(), WEATHER_MS);
}

boot();
