// Everything in the side panel / bottom sheet: layer toggles, tabs, lists and
// the detail view. Pure rendering from state; main.js owns data and events.

import { state, LAYERS, TRAFFIC_LEVELS, BUS_STATUS, findItem } from './state.js';
import { icon } from './icons.js';
import { esc, ago, shortAge, clock, dateTime, day, minutesUntil, plural, matches, $ } from './util.js';

const TABS = [
  { id: 'overview', label: 'Now', icon: 'overview' },
  { id: 'incidents', label: 'Incidents', icon: 'incidents' },
  { id: 'traffic', label: 'Traffic', icon: 'traffic' },
  { id: 'transit', label: 'Transit', icon: 'transit' },
  { id: 'cameras', label: 'Cameras', icon: 'cameras' },
];

const KEY_HELP = {
  transit: { env: 'WINNIPEG_TRANSIT_API_KEY', where: 'api.winnipegtransit.com', what: 'Live buses, delays and departures' },
  cameras: { env: 'MB511_API_KEY', where: 'manitoba511.ca/developers/doc', what: 'Highway cameras' },
};

// ---- Layer toggles ----------------------------------------------------------

function layerStat(id) {
  const data = state.data[id];
  const meta = state.meta[id];
  if (meta.status === 'off') return { value: '—', unit: '', sub: 'Hidden' };
  if (meta.status === 'loading') return { value: '···', unit: '', sub: 'Loading' };
  if (meta.status === 'nokey') return { value: '—', unit: '', sub: 'Needs a free API key' };
  if (!data) return { value: '—', unit: '', sub: 'Feed offline' };
  if (id === 'traffic') {
    const s = data.summary;
    return { value: s.flowIndex ?? '—', unit: '% flow', sub: s.slow ? `${plural(s.slow, 'slow approach', 'slow approaches')}` : `${s.stations} stations moving` };
  }
  if (id === 'transit') {
    const s = data.summary;
    if (data.live === 'live' || data.live === 'warming') {
      return { value: s.buses ?? 0, unit: 'buses', sub: data.live === 'warming' ? 'Finding buses…' : s.onTime !== null && s.onTime !== undefined ? `${s.onTime}% on time` : plural(s.detours, 'detour') };
    }
    return { value: s.detours, unit: s.detours === 1 ? 'detour' : 'detours', sub: 'Live buses need a key' };
  }
  if (id === 'cameras') return { value: data.summary.cameras, unit: 'live', sub: 'Highway cameras' };
  const s = data.summary;
  const total = s.closures + s.collisionsRecent + s.highway;
  return { value: total, unit: 'active', sub: s.collisionsActive ? plural(s.collisionsActive, 'collision') + ' now' : `${s.fullClosures} full closures` };
}

export function renderLayers() {
  $('#layers').innerHTML = LAYERS.map((l) => {
    const stat = layerStat(l.id);
    const meta = state.meta[l.id];
    const on = state.enabled[l.id];
    return `
      <button type="button" class="layer" data-layer="${l.id}" data-status="${meta.status}" aria-pressed="${on}" title="${on ? 'Hide' : 'Show'} ${esc(l.label.toLowerCase())}">
        <span class="layer-ic">${icon(l.icon, { size: 17 })}</span>
        <span class="layer-name">${esc(l.label)}</span>
        <span class="layer-switch" aria-hidden="true"></span>
        <span class="layer-value">${esc(stat.value)}<small>${esc(stat.unit)}</small></span>
        <span class="layer-sub">${esc(stat.sub)}</span>
      </button>`;
  }).join('');
}

// ---- Tabs ---------------------------------------------------------------------

export function renderTabs() {
  $('#tabs').innerHTML = TABS.map(
    (t) => `
    <button type="button" role="tab" class="tab" data-tab="${t.id}" aria-selected="${state.tab === t.id}" tabindex="${state.tab === t.id ? 0 : -1}">
      ${icon(t.icon, { size: 16 })}<span>${esc(t.label)}</span>
    </button>`,
  ).join('');
}

// ---- Shared pieces --------------------------------------------------------------

function row({ id, tone, glyph, title, sub, meta, metaSub, dim }) {
  return `
    <button type="button" class="row${dim ? ' is-dim' : ''}" data-id="${esc(id)}">
      <span class="row-badge tone-${tone}">${icon(glyph, { size: 16 })}</span>
      <span class="row-main"><span class="row-title">${esc(title)}</span>${sub ? `<span class="row-sub">${esc(sub)}</span>` : ''}</span>
      ${meta || metaSub ? `<span class="row-meta">${meta ? `<b>${meta}</b>` : ''}${metaSub ? `<small>${esc(metaSub)}</small>` : ''}</span>` : ''}
    </button>`;
}

const empty = (title, body = '') => `<div class="empty"><p class="empty-title">${esc(title)}</p>${body ? `<p>${body}</p>` : ''}</div>`;

function layerNotice(id) {
  const meta = state.meta[id];
  const label = LAYERS.find((l) => l.id === id).label;
  if (meta.status === 'loading') return `<div class="notice">Loading ${esc(label.toLowerCase())}…</div>`;
  if (meta.status === 'nokey') {
    const k = KEY_HELP[id];
    return `<div class="notice notice-key"><b>${esc(k.what)} need a free API key.</b> Register at <span class="mono">${esc(k.where)}</span>, set <span class="mono">${esc(k.env)}</span> and restart the server.</div>`;
  }
  if (meta.status === 'offline') return `<div class="notice notice-bad"><b>${esc(label)} feed is not responding.</b> Nothing is shown rather than out-of-date data. Retrying every minute.</div>`;
  if (meta.status === 'stale') return `<div class="notice notice-warn">The ${esc(label.toLowerCase())} feed is slow to update. Showing data from ${esc(ago(meta.fetchedAt))}.</div>`;
  if (!state.enabled[id]) return `<div class="notice">${esc(label)} is hidden on the map. <button type="button" class="link" data-layer-on="${id}">Show it</button></div>`;
  return '';
}

const searchBox = (placeholder) => `
  <label class="search">
    ${icon('search', { size: 16 })}
    <input type="search" id="search" placeholder="${esc(placeholder)}" value="${esc(state.query)}" autocomplete="off" spellcheck="false" aria-label="${esc(placeholder)}">
  </label>`;

function sparkline(trend, freeFlow) {
  const pts = trend.filter((p) => p.speed !== null);
  if (pts.length < 3) return '';
  const w = 132;
  const h = 34;
  const max = Math.max(freeFlow || 0, ...pts.map((p) => p.speed)) * 1.05;
  const min = Math.min(...pts.map((p) => p.speed)) * 0.8;
  const x = (i) => (i / (trend.length - 1)) * (w - 4) + 2;
  const y = (v) => h - 3 - ((v - min) / (max - min || 1)) * (h - 6);
  const line = trend.map((p, i) => (p.speed === null ? null : `${x(i).toFixed(1)},${y(p.speed).toFixed(1)}`)).filter(Boolean).join(' ');
  const last = pts[pts.length - 1];
  const lastIndex = trend.lastIndexOf(last);
  const ff = freeFlow ? `<line x1="2" x2="${w - 2}" y1="${y(freeFlow).toFixed(1)}" y2="${y(freeFlow).toFixed(1)}" class="spark-ref"/>` : '';
  return `<svg class="spark" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" role="img" aria-label="Speed over the last four hours">${ff}<polyline points="${line}" class="spark-line"/><circle cx="${x(lastIndex).toFixed(1)}" cy="${y(last.speed).toFixed(1)}" r="2.6" class="spark-dot"/></svg>`;
}

// ---- Incident helpers -----------------------------------------------------------

const INCIDENT_FILTERS = [
  { id: 'all', label: 'All' },
  { id: 'collision', label: 'Collisions' },
  { id: 'full', label: 'Full closures' },
  { id: 'lane', label: 'Lane closures' },
  { id: 'highway', label: 'Highways' },
];

function incidentMatchesFilter(i, f) {
  if (f === 'all') return true;
  if (f === 'collision') return i.kind === 'collision';
  if (f === 'full') return i.kind === 'closure' && i.full;
  if (f === 'lane') return i.kind === 'closure' && !i.full;
  return i.kind === 'highway';
}

function incidentRow(i) {
  if (i.kind === 'collision') {
    return row({
      id: i.id,
      tone: i.active ? 'collision' : 'muted',
      glyph: 'collision',
      title: i.title,
      sub: i.active ? `${plural(i.units, 'unit')} responding · location approximate` : `Cleared ${clock(i.clearedAt)}`,
      meta: esc(shortAge(i.startedAt)),
      metaSub: 'ago',
      dim: !i.active,
    });
  }
  if (i.kind === 'highway') {
    return row({ id: i.id, tone: 'highway', glyph: 'incidents', title: i.title, sub: i.detail || i.where, meta: i.updatedAt ? esc(shortAge(i.updatedAt)) : '', metaSub: i.updatedAt ? 'ago' : '' });
  }
  return row({
    id: i.id,
    tone: i.full ? 'full' : 'closure',
    glyph: i.full ? 'closureFull' : 'closure',
    title: `${i.title} · ${i.where}`,
    sub: `${i.full ? 'Closed' : 'Lane closure'}${i.direction ? ` · ${i.direction}` : ''}${i.hours ? ` · ${i.hours}` : ''}`,
    dim: !i.activeNow,
    metaSub: i.activeNow ? '' : 'off hours',
  });
}

function sortedIncidents() {
  const rank = (i) => (i.kind === 'collision' ? (i.active ? 0 : 3) : i.kind === 'highway' ? 1 : i.full ? 2 : 4);
  return [...(state.data.incidents?.items || [])].sort((a, b) => rank(a) - rank(b) || (Date.parse(b.startedAt || b.startDate || 0) || 0) - (Date.parse(a.startedAt || a.startDate || 0) || 0));
}

// ---- Tab bodies -------------------------------------------------------------------

function overviewTab() {
  const out = [];
  const w = state.weather;
  if (w) {
    out.push(`
      <section class="wx">
        <div class="wx-temp">${w.temperature !== null ? Math.round(w.temperature) : '–'}<sup>°C</sup></div>
        <div class="wx-main">
          <p class="wx-cond">${esc(w.condition || 'Current conditions')}</p>
          <p class="wx-sub">${w.feelsLike !== null ? `Feels like ${Math.round(w.feelsLike)}° · ` : ''}${w.wind?.speed ? `Wind ${esc(w.wind.direction || '')} ${Math.round(w.wind.speed)}${w.wind.gust ? `–${Math.round(w.wind.gust)}` : ''} km/h` : 'Calm'}</p>
        </div>
        ${(w.warnings || []).map((a) => `<a class="wx-alert" href="${esc(a.url || w.url)}" target="_blank" rel="noopener">${icon('incidents', { size: 15 })}<span>${esc(a.title)}</span>${icon('external', { size: 13 })}</a>`).join('')}
        ${w.outlook ? `<p class="wx-outlook"><b>${esc(w.outlook.period)}.</b> ${esc(w.outlook.summary)}</p>` : ''}
      </section>`);
  }

  const rows = [];
  const inc = state.data.incidents;
  const tr = state.data.traffic;
  const tn = state.data.transit;
  if (inc) {
    for (const i of sortedIncidents().filter((x) => (x.kind === 'collision' && x.active) || x.kind === 'highway').slice(0, 6)) rows.push(incidentRow(i));
  }
  if (tr) {
    const slow = tr.stations
      .flatMap((s) => s.directions.filter((d) => d.level === 'slow' || d.level === 'jam').map((d) => ({ s, d })))
      .sort((a, b) => a.d.ratio - b.d.ratio)
      .slice(0, 5);
    for (const { s, d } of slow) {
      rows.push(row({ id: s.id, tone: d.level, glyph: 'traffic', title: `${s.name}`, sub: `${d.label} · ${Math.round(d.ratio * 100)}% of usual speed`, meta: `${d.speed}`, metaSub: 'km/h' }));
    }
  }
  if (tn) for (const d of tn.detours.slice(0, 3)) rows.push(row({ id: d.id, tone: 'transit', glyph: 'detour', title: d.title, sub: `Bus detour · ${plural(d.stopCount, 'stop')} affected`, meta: esc(shortAge(d.startedAt)), metaSub: 'ago' }));

  out.push(`<h2 class="section-title">Happening now</h2>`);
  out.push(rows.length ? `<div class="rows">${rows.join('')}</div>` : empty('Nothing unusual right now', 'No active collisions, slow count stations or bus detours.'));

  const facts = [];
  if (inc) {
    facts.push(`<button type="button" class="fact" data-goto="incidents" data-filter="full"><b>${inc.summary.fullClosures}</b><span>streets fully closed</span></button>`);
    facts.push(`<button type="button" class="fact" data-goto="incidents" data-filter="lane"><b>${inc.summary.closures - inc.summary.fullClosures}</b><span>lane closures</span></button>`);
    facts.push(`<button type="button" class="fact" data-goto="incidents" data-filter="collision"><b>${inc.summary.collisionsRecent}</b><span>collision calls, last ${inc.summary.collisionWindowHours} h</span></button>`);
  }
  if (tr && tr.summary.flowIndex !== null) facts.push(`<button type="button" class="fact" data-goto="traffic"><b>${tr.summary.flowIndex}%</b><span>of free-flow speed</span></button>`);
  if (tn?.summary.buses) facts.push(`<button type="button" class="fact" data-goto="transit"><b>${tn.summary.buses}</b><span>buses tracked</span></button>`);
  if (tn?.summary.onTime !== null && tn?.summary.onTime !== undefined) facts.push(`<button type="button" class="fact" data-goto="transit"><b>${tn.summary.onTime}%</b><span>buses on time</span></button>`);
  if (facts.length) out.push(`<h2 class="section-title">City at a glance</h2><div class="facts">${facts.join('')}</div>`);

  const notices = LAYERS.map((l) => (['offline', 'stale', 'nokey'].includes(state.meta[l.id].status) ? layerNotice(l.id) : '')).join('');
  if (notices) out.push(`<h2 class="section-title">Feed notes</h2>${notices}`);
  out.push(`<p class="footnote">Live data only, refreshed every minute. Nothing is stored. <button type="button" class="link" data-open="sources">Sources and feed health</button></p>`);
  return out.join('');
}

function incidentsTab() {
  const all = sortedIncidents();
  const counts = Object.fromEntries(INCIDENT_FILTERS.map((f) => [f.id, all.filter((i) => incidentMatchesFilter(i, f.id)).length]));
  const list = all.filter((i) => incidentMatchesFilter(i, state.incidentFilter) && matches(state.query, i.title, i.where, i.detail, i.organization, i.direction));
  const chips = INCIDENT_FILTERS.map((f) => `<button type="button" class="chip" data-filter="${f.id}" aria-pressed="${state.incidentFilter === f.id}">${esc(f.label)} <small>${counts[f.id]}</small></button>`).join('');
  const feeds = state.data.incidents?.feeds || [];
  const feedNote = feeds
    .filter((f) => f.status !== 'live')
    .map((f) => `<div class="notice ${f.status === 'nokey' ? 'notice-key' : 'notice-warn'}">${esc(f.label)}: ${f.status === 'nokey' ? 'needs the free Manitoba 511 key (<span class="mono">MB511_API_KEY</span>).' : 'not responding right now.'}</div>`)
    .join('');
  const limit = 120;
  return `
    ${layerNotice('incidents')}
    ${searchBox('Filter by street or area')}
    <div class="chips" role="group" aria-label="Incident type">${chips}</div>
    ${list.length ? `<div class="rows">${list.slice(0, limit).map(incidentRow).join('')}</div>` : state.data.incidents ? empty(state.query ? 'No matches' : 'Nothing in this category right now') : ''}
    ${list.length > limit ? `<p class="footnote">Showing ${limit} of ${list.length}. Type a street name to narrow it down.</p>` : ''}
    ${feedNote}
    <p class="footnote">Collision calls come from Fire Paramedic dispatch and are located only to the neighbourhood, so their markers are approximate.</p>`;
}

function trafficTab() {
  const data = state.data.traffic;
  const legend = `<div class="legend" aria-label="Traffic colours">${['free', 'moderate', 'slow', 'jam'].map((k) => `<span><i style="background:${TRAFFIC_LEVELS[k].color}"></i>${esc(TRAFFIC_LEVELS[k].label)}</span>`).join('')}</div>`;
  if (!data) return `${layerNotice('traffic')}`;
  const worst = (s) => Math.min(...s.directions.map((d) => d.ratio ?? 9));
  const stations = data.stations.filter((s) => matches(state.query, s.name, s.block)).sort((a, b) => worst(a) - worst(b));
  const rows = stations
    .map((s) => {
      const dirs = s.directions
        .map((d) => `<span class="dir" style="--c:${TRAFFIC_LEVELS[d.level].color}" title="${esc(d.label)}: ${esc(TRAFFIC_LEVELS[d.level].label)}"><i>${esc(d.dir)}</i>${d.speed ?? '–'}</span>`)
        .join('');
      return `
        <button type="button" class="row row-traffic" data-id="${esc(s.id)}">
          <span class="row-main"><span class="row-title">${esc(s.name)}</span><span class="row-sub">${esc(s.block)}</span></span>
          <span class="dirs">${dirs}</span>
        </button>`;
    })
    .join('');
  return `
    ${layerNotice('traffic')}
    ${searchBox('Filter by street')}
    ${legend}
    <p class="footnote tight">Median speed in km/h at each City count station, compared with its usual free-flow speed. 15-minute readings, latest ended ${esc(clock(data.observedTo))}.</p>
    ${rows ? `<div class="rows">${rows}</div>` : empty('No matching stations')}`;
}

function transitTab() {
  const data = state.data.transit;
  if (!data) return layerNotice('transit');
  const out = [layerNotice('transit')];
  const s = data.summary;
  if (data.live === 'nokey') out.push(layerNoticeForKey());
  if (data.live === 'warming') out.push(`<div class="notice">Finding buses in service… ${s.buses ? `${s.buses} placed so far. ` : ''}Winnipeg Transit limits how fast this can go, so the map fills in over the first few minutes.</div>`);
  if (data.live === 'offline') out.push(`<div class="notice notice-bad"><b>Winnipeg Transit's live service is not responding.</b> Detours below are still current.</div>`);
  if ((data.live === 'live' || data.live === 'warming') && s.buses) {
    out.push(`
      <div class="facts facts-3">
        <div class="fact"><b>${s.buses}</b><span>buses tracked</span></div>
        <div class="fact"><b>${s.onTime ?? '–'}%</b><span>on time</span></div>
        <div class="fact"><b>${s.late ?? 0}</b><span>running late</span></div>
      </div>
      <div class="legend" aria-label="Bus colours">${Object.values(BUS_STATUS).map((b) => `<span><i style="background:${b.color}"></i>${esc(b.label)}</span>`).join('')}</div>`);
  }
  if (data.status?.message) out.push(`<div class="notice">${esc(data.status.message)}</div>`);
  out.push(searchBox(data.buses.length ? 'Route, destination or detour' : 'Filter detours'));

  const advisories = (data.advisories || []).filter((a) => matches(state.query, a.title, a.body));
  if (advisories.length) {
    out.push(`<h2 class="section-title">Service advisories</h2>`);
    out.push(advisories.map((a) => `<details class="advisory"><summary>${esc(a.title)}<small>${esc(ago(a.updatedAt))}</small></summary><p>${esc(a.body)}</p></details>`).join(''));
  }

  const detours = data.detours.filter((d) => matches(state.query, d.title, d.routes.join(' ')));
  out.push(`<h2 class="section-title">Detours <small>${detours.length}</small></h2>`);
  out.push(
    detours.length
      ? `<div class="rows">${detours.map((d) => row({ id: d.id, tone: 'transit', glyph: 'detour', title: d.title, sub: `${plural(d.stopCount, 'stop')} affected${d.routes.length ? ` · ${d.routes.join(', ')}` : ''}`, meta: esc(shortAge(d.startedAt)), metaSub: 'ago' })).join('')}</div>`
      : empty(state.query ? 'No matching detours' : 'No detours in effect'),
  );

  if (data.buses.length) {
    const late = data.buses
      .filter((b) => matches(state.query, b.route, b.destination, b.routeName))
      .sort((a, b) => b.delay - a.delay)
      .slice(0, state.query ? 40 : 8);
    out.push(`<h2 class="section-title">${state.query ? 'Matching buses' : 'Furthest behind schedule'}</h2>`);
    out.push(late.length ? `<div class="rows">${late.map(busRow).join('')}</div>` : empty('No matching buses'));
    out.push(`<p class="footnote">Winnipeg Transit publishes live arrival predictions, not GPS positions. Bus markers are placed between stops from those predictions, so treat them as estimates. Zoom in and tap a stop for live departures.</p>`);
  }
  return out.join('');
}

function layerNoticeForKey() {
  const k = KEY_HELP.transit;
  return `<div class="notice notice-key"><b>${esc(k.what)} need a free API key.</b> Register at <span class="mono">${esc(k.where)}</span>, set <span class="mono">${esc(k.env)}</span> and restart the server. Detours work without it.</div>`;
}

export function delayText(delaySeconds) {
  const m = Math.round(delaySeconds / 60);
  if (m >= 1) return `${m} min late`;
  if (m <= -1) return `${-m} min early`;
  return 'On time';
}

function busRow(b) {
  return `
    <button type="button" class="row" data-id="${esc(b.id)}">
      <span class="route-pill" style="--c:${BUS_STATUS[b.status].color}">${esc(b.route)}</span>
      <span class="row-main"><span class="row-title">${esc(b.destination)}</span><span class="row-sub">${b.nextStop ? `Next: ${esc(b.nextStop.name)}` : esc(b.routeName || '')}</span></span>
      <span class="row-meta"><b>${esc(delayText(b.delay).replace(' min', 'm'))}</b></span>
    </button>`;
}

const camSrc = (path) => `${path}?t=${Math.floor(Date.now() / 60_000)}`;

function camerasTab() {
  const data = state.data.cameras;
  if (!data) return layerNotice('cameras');
  const cams = data.cameras.filter((c) => matches(state.query, c.name, c.roadway));
  return `
    ${layerNotice('cameras')}
    ${searchBox('Filter by highway')}
    <div class="cam-head"><p class="footnote tight">${plural(data.cameras.length, 'Manitoba 511 highway camera')} around Winnipeg. Snapshots refresh every minute.</p><button type="button" class="btn" data-open="wall">${icon('expand', { size: 15 })} Camera wall</button></div>
    ${cams.length ? `<div class="cam-grid">${cams.map((c) => `<button type="button" class="cam" data-id="${esc(c.id)}"><img src="${esc(camSrc(c.views[0].image))}" alt="" loading="lazy" decoding="async"><span>${esc(c.name)}</span></button>`).join('')}</div>` : empty('No matching cameras')}`;
}

export function renderFeed() {
  const body = $('#feed-body');
  const focusedSearch = document.activeElement?.id === 'search';
  const caret = focusedSearch ? document.activeElement.selectionStart : null;
  const scroll = body.scrollTop;
  body.innerHTML = { overview: overviewTab, incidents: incidentsTab, traffic: trafficTab, transit: transitTab, cameras: camerasTab }[state.tab]();
  body.scrollTop = scroll;
  if (focusedSearch) {
    const input = $('#search');
    input?.focus();
    input?.setSelectionRange(caret, caret);
  }
}

/** One line for the collapsed mobile sheet. */
export function renderSummary() {
  const inc = state.data.incidents?.summary;
  const tr = state.data.traffic?.summary;
  const tn = state.data.transit;
  const parts = [];
  if (inc) parts.push(inc.collisionsActive ? `<b class="hot">${plural(inc.collisionsActive, 'collision')}</b>` : `<b>${inc.fullClosures}</b> full closures`);
  if (tr && tr.flowIndex !== null) parts.push(`<b>${tr.flowIndex}%</b> flow`);
  if (tn?.summary.buses) parts.push(`<b>${tn.summary.buses}</b> buses`);
  else if (tn) parts.push(`<b>${tn.summary.detours}</b> ${tn.summary.detours === 1 ? 'detour' : 'detours'}`);
  $('#grip-summary').innerHTML = parts.length ? parts.join('<i>·</i>') : 'Loading live data…';
}

// ---- Detail view ------------------------------------------------------------------

const field = (label, value) => (value ? `<div class="field"><dt>${esc(label)}</dt><dd>${value}</dd></div>` : '');

function detailShell({ tone, glyph, kicker, title, body }) {
  return `
    <div class="detail-head">
      <button type="button" class="back" data-close-detail aria-label="Back to the list">${icon('back', { size: 18 })}</button>
      <span class="row-badge tone-${tone}">${icon(glyph, { size: 16 })}</span>
      <div class="detail-title"><p class="kicker">${esc(kicker)}</p><h2>${esc(title)}</h2></div>
    </div>
    <div class="detail-body">${body}</div>`;
}

function trafficDetail(s) {
  const data = state.data.traffic;
  const dirs = s.directions
    .map((d) => {
      const lvl = TRAFFIC_LEVELS[d.level];
      const rated = d.ratio !== null;
      return `
      <section class="approach" style="--c:${lvl.color}">
        <header><h3>${esc(d.label)}</h3><span class="tag">${esc(lvl.label)}</span></header>
        <div class="approach-main">
          <div class="big">${d.speed ?? '–'}<small>km/h</small></div>
          ${sparkline(d.trend, d.freeFlow)}
        </div>
        <dl class="fields">
          ${field('Versus usual', rated ? `${Math.round(d.ratio * 100)}% of ${d.freeFlow} km/h free flow` : d.freeFlow ? `Usual free flow ${d.freeFlow} km/h` : '')}
          ${field('Volume', d.perHour !== null ? `${d.perHour.toLocaleString()} vehicles/h across ${plural(d.lanes, 'lane')}` : '')}
        </dl>
      </section>`;
    })
    .join('');
  return detailShell({
    tone: 'traffic',
    glyph: 'traffic',
    kicker: 'Traffic count station',
    title: s.name,
    body: `
      <p class="lede">${esc(s.block)}</p>
      ${dirs}
      <p class="footnote">Radar reading for ${esc(clock(data.observedFrom))}–${esc(clock(data.observedTo))}. The City publishes a new 15-minute reading about every quarter hour; the dashed line is the usual free-flow speed, the trace is the last four hours.</p>
      <p class="source">Source: City of Winnipeg, Real-Time Midblock Traffic Data</p>`,
  });
}

function incidentDetail(i) {
  if (i.kind === 'collision') {
    return detailShell({
      tone: i.active ? 'collision' : 'muted',
      glyph: 'collision',
      kicker: i.active ? 'Collision · crews responding' : 'Collision · cleared',
      title: i.where,
      body: `
        <p class="lede">${esc(i.detail)}.</p>
        <dl class="fields">
          ${field('Called in', `${esc(clock(i.startedAt))} · ${esc(ago(i.startedAt))}`)}
          ${field('Status', i.active ? 'Crews still on the call' : `Cleared at ${esc(clock(i.clearedAt))}`)}
          ${field('Response', `${esc(i.responseType)} · ${plural(i.units, 'unit')}`)}
          ${field('Ward', esc(i.ward))}
        </dl>
        <div class="notice">${icon('info', { size: 15 })} Dispatch data names only the neighbourhood, so the marker sits inside ${esc(i.where)}, not at the exact address.</div>
        <p class="source">Source: Winnipeg Fire Paramedic Service call log</p>`,
    });
  }
  if (i.kind === 'highway') {
    return detailShell({
      tone: 'highway',
      glyph: 'incidents',
      kicker: `Highway ${i.category}`,
      title: i.title,
      body: `
        <p class="lede">${esc(i.detail || 'No description provided.')}</p>
        <dl class="fields">
          ${field('Direction', esc(i.where))}
          ${field('Lanes', esc(i.lanes))}
          ${field('Started', i.startedAt ? `${esc(clock(i.startedAt))} · ${esc(ago(i.startedAt))}` : '')}
          ${field('Expected to end', i.endsAt ? esc(dateTime(i.endsAt)) : '')}
          ${field('Updated', i.updatedAt ? esc(ago(i.updatedAt)) : '')}
          ${field('Notes', esc(i.comment))}
        </dl>
        <p class="source">Source: Manitoba 511</p>`,
    });
  }
  return detailShell({
    tone: i.full ? 'full' : 'closure',
    glyph: i.full ? 'closureFull' : 'closure',
    kicker: i.full ? 'Street closed' : 'Lane closure',
    title: i.title,
    body: `
      <p class="lede">${esc(i.where)}${i.direction ? ` · ${esc(i.direction)}` : ''}</p>
      <p>${esc(i.detail)}</p>
      <dl class="fields">
        ${field('In effect', `${esc(day(i.startDate))} – ${esc(day(i.endDate))}`)}
        ${field('Hours', i.hours ? `${esc(i.hours)}${i.activeNow ? '' : ' · outside these hours now'}` : 'All day')}
        ${field('Work by', esc(i.organization))}
      </dl>
      <p class="source">Source: City of Winnipeg lane closures</p>`,
  });
}

function cameraDetail(c) {
  return detailShell({
    tone: 'cameras',
    glyph: 'cameras',
    kicker: 'Highway camera',
    title: c.name,
    body: `
      ${c.views.map((v) => `<figure class="snapshot"><img src="${esc(camSrc(v.image))}" alt="Live camera view: ${esc(v.description || c.name)}" decoding="async"><figcaption>${esc(v.description || c.roadway || '')}</figcaption></figure>`).join('')}
      <p class="footnote">Still image from the roadside camera, re-fetched every minute. Cameras themselves update at their own pace, often every few minutes.</p>
      <p class="source">Source: Manitoba 511</p>`,
  });
}

function detourDetail(d) {
  return detailShell({
    tone: 'transit',
    glyph: 'detour',
    kicker: 'Bus detour',
    title: d.title,
    body: `
      ${d.routes.length ? `<p class="pills">${d.routes.map((r) => `<span class="route-pill">${esc(r)}</span>`).join('')}</p>` : ''}
      <dl class="fields">${field('In effect since', esc(dateTime(d.startedAt)))}${field('Stops affected', String(d.stopCount))}</dl>
      <div class="prose">${d.lines.map((l) => (l.startsWith('•') ? `<p class="bullet">${esc(l.slice(1).trim())}</p>` : `<p>${esc(l)}</p>`)).join('')}</div>
      <p class="source">Source: City of Winnipeg / Winnipeg Transit</p>`,
  });
}

function busDetail(b) {
  const st = BUS_STATUS[b.status];
  const stops = (b.upcoming || [])
    .map((s) => {
      const mins = minutesUntil(s.eta);
      return `<li><span>${esc(s.name)}</span><b>${mins <= 0 ? 'now' : `${mins} min`}</b></li>`;
    })
    .join('');
  return detailShell({
    tone: 'transit',
    glyph: 'transit',
    kicker: b.routeName || 'Bus',
    title: `${b.route} to ${b.destination}`,
    body: `
      <div class="approach" style="--c:${st.color}"><header><h3>${esc(delayText(b.delay))}</h3><span class="tag">${esc(st.label)}</span></header></div>
      ${stops ? `<h3 class="section-title">Next stops</h3><ol class="stops">${stops}</ol>` : ''}
      <dl class="fields">
        ${field('Bus', b.bus ? `#${esc(b.bus)}${b.bikeRack ? ' · bike rack' : ''}${b.wifi ? ' · Wi-Fi' : ''}` : '')}
        ${field('Prediction from', esc(ago(b.asOf)))}
      </dl>
      <div class="notice">${icon('info', { size: 15 })} Position is estimated between stops from Winnipeg Transit's live arrival predictions, not read from the bus's GPS.</div>
      <p class="source">Source: Winnipeg Transit Open Data Web Service</p>`,
  });
}

function stopDetail(s) {
  const extra = state.detailExtra?.id === s.id ? state.detailExtra : null;
  let body;
  if (!extra || extra.loading) body = `<div class="notice">Loading live departures…</div>`;
  else if (extra.error) body = `<div class="notice notice-bad">${esc(extra.error)}</div>`;
  else if (!extra.departures.length) body = empty('No departures in the next two hours');
  else {
    body = `<ol class="departures">${extra.departures
      .map((d) => {
        const mins = minutesUntil(d.estimated);
        const delay = Math.round(d.delay / 60);
        return `
        <li class="${d.cancelled ? 'is-cancelled' : ''}">
          <span class="route-pill" style="--c:${BUS_STATUS[d.status].color}">${esc(d.route)}</span>
          <span class="dep-main"><b>${esc(d.destination)}</b><small>${d.cancelled ? 'Cancelled' : `Scheduled ${esc(clock(d.scheduled))}${delay >= 1 ? ` · ${delay} min late` : delay <= -1 ? ` · ${-delay} min early` : ' · on time'}`}</small></span>
          <span class="dep-eta">${d.cancelled ? '—' : mins <= 0 ? 'Due' : `${mins}<small>min</small>`}</span>
        </li>`;
      })
      .join('')}</ol>
      <p class="footnote">Live predictions fetched ${esc(ago(extra.fetchedAt))}.</p>`;
  }
  return detailShell({ tone: 'transit', glyph: 'stop', kicker: `Stop ${s.number}`, title: s.name, body: `${body}<p class="source">Source: Winnipeg Transit Open Data Web Service</p>` });
}

export function renderDetail() {
  const el = $('#detail');
  const found = findItem(state.selectedId);
  if (!found) {
    el.hidden = true;
    el.innerHTML = '';
    document.body.classList.remove('has-detail');
    return false;
  }
  const scroll = $('.detail-body', el)?.scrollTop || 0;
  const sameItem = el.dataset.id === state.selectedId;
  el.innerHTML = { traffic: trafficDetail, incident: incidentDetail, camera: cameraDetail, detour: detourDetail, bus: busDetail, stop: stopDetail }[found.type](found.item);
  el.dataset.id = state.selectedId;
  el.hidden = false;
  document.body.classList.add('has-detail');
  if (sameItem) $('.detail-body', el).scrollTop = scroll;
  return true;
}

// ---- Modals -----------------------------------------------------------------------

export function wallModal() {
  const cams = state.data.cameras?.cameras || [];
  return `
    <header class="modal-head"><h2>Camera wall</h2><p>${plural(cams.length, 'highway camera')} · refreshes every minute</p><button type="button" class="back" data-close-modal aria-label="Close">${icon('close', { size: 18 })}</button></header>
    <div class="wall">${cams.map((c) => `<button type="button" class="cam" data-id="${esc(c.id)}" data-close-modal><img src="${esc(camSrc(c.views[0].image))}" alt="" loading="lazy" decoding="async"><span>${esc(c.name)}</span></button>`).join('')}</div>`;
}

const SOURCES = [
  { layer: 'Traffic', name: 'Real-Time Midblock Traffic Data', by: 'City of Winnipeg Open Data', url: 'https://data.winnipeg.ca/d/bh78-7qpb', feeds: ['traffic'] },
  { layer: 'Incidents', name: 'Lane Closures', by: 'City of Winnipeg Open Data', url: 'https://data.winnipeg.ca/d/h367-iifg', feeds: ['closures'] },
  { layer: 'Incidents', name: 'WFPS Call Logs (motor vehicle incidents)', by: 'City of Winnipeg Open Data', url: 'https://data.winnipeg.ca/d/yg42-q284', feeds: ['collisions'] },
  { layer: 'Incidents', name: 'Highway events', by: 'Manitoba 511', url: 'https://www.manitoba511.ca/developers/doc', feeds: ['mb511-events'], key: 'manitoba511' },
  { layer: 'Cameras', name: 'Highway cameras', by: 'Manitoba 511', url: 'https://www.manitoba511.ca/developers/doc', feeds: ['mb511-cameras'], key: 'manitoba511' },
  { layer: 'Transit', name: 'Open Data Web Service (live predictions, advisories)', by: 'Winnipeg Transit', url: 'https://api.winnipegtransit.com', feeds: ['transit-live'], key: 'winnipegTransit' },
  { layer: 'Transit', name: 'Accessibility Disruptions (bus detours)', by: 'City of Winnipeg Open Data', url: 'https://data.winnipeg.ca/d/fxq5-ign2', feeds: ['transit-detours'] },
  { layer: 'Weather', name: 'City page weather, Winnipeg', by: 'Environment and Climate Change Canada', url: 'https://api.weather.gc.ca/collections/citypageweather-realtime', feeds: ['weather'] },
  { layer: 'Base map', name: 'OpenFreeMap vector tiles', by: 'OpenStreetMap contributors, OpenMapTiles', url: 'https://openfreemap.org', feeds: [] },
];

export function sourcesModal(status) {
  const feeds = new Map((status?.feeds || []).map((f) => [f.name, f]));
  const rows = SOURCES.map((s) => {
    let state_ = 'Live';
    let tone = 'ok';
    if (s.key && status && !status.keys[s.key]) {
      state_ = 'Needs API key';
      tone = 'key';
    } else if (s.feeds.length) {
      const f = feeds.get(s.feeds[0]);
      if (!f || f.ageSeconds === null) {
        state_ = f?.error ? 'Offline' : 'Idle';
        tone = f?.error ? 'bad' : 'idle';
      } else if (f.error) {
        state_ = `Retrying · last good ${f.ageSeconds}s ago`;
        tone = 'warn';
      } else {
        state_ = f.ageSeconds < 120 ? `Live · ${f.ageSeconds}s ago` : `Live · ${Math.round(f.ageSeconds / 60)} min ago`;
      }
    } else state_ = 'Live tiles';
    return `<tr><td><small>${esc(s.layer)}</small><a href="${esc(s.url)}" target="_blank" rel="noopener">${esc(s.name)}</a><small>${esc(s.by)}</small></td><td><span class="pill pill-${tone}">${esc(state_)}</span></td></tr>`;
  }).join('');
  return `
    <header class="modal-head"><h2>Data sources</h2><p>All free and open. Fetched live, cached for about a minute, never stored.</p><button type="button" class="back" data-close-modal aria-label="Close">${icon('close', { size: 18 })}</button></header>
    <table class="sources"><tbody>${rows}</tbody></table>
    <p class="footnote">Contains information licensed under the Open Government Licence – Winnipeg, the OpenMB Information and Data Use Licence, and the Environment and Climate Change Canada Data Servers End-use Licence. Map data © OpenStreetMap contributors.</p>`;
}
