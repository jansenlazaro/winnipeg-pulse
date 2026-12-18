// The map: MapLibre GL JS on OpenFreeMap vector tiles (OpenStreetMap data, no key).

import { state, emit, findItem, TRAFFIC_LEVELS, BUS_STATUS } from './state.js';
import { badgeImage, arrowImage, pillImage } from './icons.js';
import { isMobile, reducedMotion } from './util.js';

const STYLES = {
  dark: 'https://tiles.openfreemap.org/styles/dark',
  light: 'https://tiles.openfreemap.org/styles/positron',
};

export const HOME = { center: [-97.1384, 49.8851], zoom: 10.6 };
const BOUNDS = [
  [-98.2, 49.35],
  [-96.1, 50.45],
];

const COLORS = {
  collision: '#e5484d',
  closureFull: '#c2374a',
  closure: '#e39a1c',
  highway: '#f0743e',
  cameras: '#9b7bf0',
  detour: '#2f9bff',
  accent: '#f2b33d',
};

const FONT_BOLD = ['Noto Sans Bold'];
const empty = () => ({ type: 'FeatureCollection', features: [] });
const point = (lon, lat, properties) => ({ type: 'Feature', geometry: { type: 'Point', coordinates: [lon, lat] }, properties });

// Which MapLibre layers belong to each app layer (for the toggles).
const GROUPS = {
  traffic: ['traffic-base', 'traffic-arrows', 'traffic-labels'],
  transit: ['stops', 'detour-stops', 'buses', 'detours'],
  cameras: ['cameras'],
  incidents: ['closure-lines', 'closures-cluster', 'closures-cluster-count', 'closures-point', 'collision-area', 'collision-pulse', 'alerts'],
};
// Layers that respond to taps, highest priority first.
const INTERACTIVE = ['alerts', 'buses', 'cameras', 'detours', 'traffic-arrows', 'traffic-base', 'closures-point', 'closures-cluster', 'stops', 'closure-lines'];

let map;
let ready = false;
let pulseFrame = 0;
let busTimer = 0;

export function createMap() {
  const saved = parseHash();
  map = new maplibregl.Map({
    container: 'map',
    style: STYLES[state.theme],
    center: saved?.center || HOME.center,
    zoom: saved?.zoom ?? (isMobile() ? HOME.zoom - 0.9 : HOME.zoom),
    minZoom: 8,
    maxZoom: 18,
    maxBounds: BOUNDS,
    attributionControl: false,
    dragRotate: false,
    pitchWithRotate: false,
    touchPitch: false,
  });
  map.touchZoomRotate.disableRotation();
  map.setPadding(isMobile() ? { top: 110, bottom: 90, left: 0, right: 0 } : { top: 0, bottom: 0, left: 400, right: 0 });
  map.addControl(new maplibregl.AttributionControl({ compact: true }), 'bottom-right');
  map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-right');
  map.addControl(
    new maplibregl.GeolocateControl({ positionOptions: { enableHighAccuracy: true }, trackUserLocation: true, fitBoundsOptions: { maxZoom: 14 } }),
    'top-right',
  );

  map.on('style.load', () => {
    tuneBasemap();
    installImages();
    installLayers();
    ready = true;
    for (const id of Object.keys(GROUPS)) {
      syncLayer(id);
      setLayerVisible(id, state.enabled[id]);
    }
    highlight(state.selectedId);
  });

  // Basemap styles reference a few sprite images they do not ship; supply a blank.
  map.on('styleimagemissing', (e) => {
    if (/^(arrow|badge|bus)-/.test(e.id)) return; // ours: installed on style load
    if (!map.hasImage(e.id)) map.addImage(e.id, { width: 1, height: 1, data: new Uint8Array(4) });
  });
  map.on('click', onClick);
  map.on('mousemove', onHover);
  map.on('mouseout', () => hideTip());
  map.on('moveend', () => emit('map-move', view()));
  map.on('error', (e) => console.warn('[map]', e?.error?.message || e));
  return map;
}

export const view = () => ({ center: map.getCenter().toArray(), zoom: map.getZoom(), bounds: map.getBounds() });

function parseHash() {
  const m = /^#?(\d+(?:\.\d+)?)\/(-?\d+\.\d+)\/(-?\d+\.\d+)/.exec(location.hash);
  if (!m) return null;
  const [zoom, lat, lon] = m.slice(1).map(Number);
  if (lat < BOUNDS[0][1] || lat > BOUNDS[1][1] || lon < BOUNDS[0][0] || lon > BOUNDS[1][0]) return null;
  return { zoom, center: [lon, lat] };
}

// ---- Basemap --------------------------------------------------------------

// OpenFreeMap's stock "dark" style is near-black on black. Re-ink it so the street
// grid reads clearly under the data, in the app's own palette.
const DARK_PAINT = {
  background: { 'background-color': '#0d1418' },
  water: { 'fill-color': '#14242e' },
  waterway: { 'line-color': '#14242e' },
  water_name: { 'text-color': '#4f6a77', 'text-halo-color': '#0d1418' },
  landuse_residential: { 'fill-color': '#101a1f' },
  landcover_wood: { 'fill-color': '#11201b' },
  landuse_park: { 'fill-color': '#11201b' },
  building: { 'fill-color': '#131e24' },
  'aeroway-area': { 'fill-color': '#131d23' },
  'aeroway-taxiway': { 'line-color': '#1f2c33' },
  'aeroway-runway-casing': { 'line-color': '#1f2c33' },
  'aeroway-runway': { 'line-color': '#26353d' },
  highway_path: { 'line-color': '#1a262c' },
  highway_minor: { 'line-color': '#25343c' },
  highway_major_casing: { 'line-color': '#0d1418' },
  highway_major_inner: { 'line-color': '#384c56' },
  highway_major_subtle: { 'line-color': '#384c56' },
  highway_motorway_casing: { 'line-color': '#0d1418' },
  highway_motorway_inner: { 'line-color': '#4d6573' },
  highway_motorway_subtle: { 'line-color': '#4d6573' },
  railway: { 'line-color': '#222f35' },
  railway_minor: { 'line-color': '#222f35' },
  railway_transit: { 'line-color': '#222f35' },
  highway_name_other: { 'text-color': '#8799a0', 'text-halo-color': '#0d1418' },
  highway_name_motorway: { 'text-color': '#a3b3b9', 'text-halo-color': '#0d1418' },
};
const LIGHT_PAINT = {
  background: { 'background-color': '#f1eee6' },
  water: { 'fill-color': '#c3d6de' },
  waterway: { 'line-color': '#c3d6de' },
  park: { 'fill-color': '#e1e8da' },
  landuse_residential: { 'fill-color': '#ece9e0' },
  building: { 'fill-color': '#e6e2d8' },
};

function tuneBasemap() {
  const dark = state.theme === 'dark';
  const table = dark ? DARK_PAINT : LIGHT_PAINT;
  for (const layer of map.getStyle().layers) {
    // The stock styles compare a road's shield length without checking it exists,
    // which logs a warning for every unnumbered road. Guard the comparison.
    if (layer.id.includes('shield') && layer.filter && layer.filter[1]?.[0] !== 'has') {
      map.setFilter(layer.id, ['all', ['has', 'ref_length'], layer.filter]);
    }
    const paint = table[layer.id] || (dark && layer.id.startsWith('place_') ? { 'text-color': '#9fb0b5', 'text-halo-color': '#0d1418' } : null);
    if (!paint) continue;
    for (const [prop, value] of Object.entries(paint)) {
      try {
        map.setPaintProperty(layer.id, prop, value);
      } catch {
        /* a style revision without this property: keep its default */
      }
    }
  }
}

function installImages() {
  const add = (name, img) => {
    if (map.hasImage(name)) map.removeImage(name);
    const { image, ...options } = img;
    map.addImage(name, image, options);
  };
  const ring = state.theme === 'dark' ? '#0d1418' : '#ffffff';
  add('badge-collision', badgeImage('collision', COLORS.collision, { size: 32, ring }));
  add('badge-collision-cleared', badgeImage('collision', '#8a6a6c', { size: 26, ring }));
  add('badge-closure-full', badgeImage('closureFull', COLORS.closureFull, { size: 26, ring }));
  add('badge-closure', badgeImage('closure', COLORS.closure, { size: 24, ring }));
  add('badge-highway', badgeImage('incidents', COLORS.highway, { size: 30, ring }));
  add('badge-camera', badgeImage('cameras', COLORS.cameras, { size: 30, ring }));
  add('badge-detour', badgeImage('detour', COLORS.detour, { size: 28, ring }));
  for (const [level, { color }] of Object.entries(TRAFFIC_LEVELS)) add(`arrow-${level}`, arrowImage(color, state.theme === 'dark' ? '#0b1114' : '#1b262c'));
  for (const [status, { color }] of Object.entries(BUS_STATUS)) add(`bus-${status}`, pillImage(color, ring));
}

function installLayers() {
  const dark = state.theme === 'dark';
  const halo = dark ? '#0d1418' : '#ffffff';
  const ink = dark ? '#f3f6f2' : '#17232a';
  for (const id of ['closures', 'closure-lines', 'alerts', 'traffic', 'traffic-sites', 'cameras', 'detours', 'detour-stops', 'buses', 'stops', 'selected']) {
    if (map.getSource(id)) continue;
    map.addSource(id, id === 'closures' ? { type: 'geojson', data: empty(), cluster: true, clusterMaxZoom: 12, clusterRadius: 38 } : { type: 'geojson', data: empty() });
  }

  // Incidents: closure geometry, clustered closure points, collisions and highway events.
  map.addLayer({
    id: 'closure-lines',
    type: 'line',
    source: 'closure-lines',
    minzoom: 12,
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: {
      'line-color': ['case', ['get', 'full'], COLORS.closureFull, COLORS.closure],
      'line-width': ['interpolate', ['linear'], ['zoom'], 12, 2.5, 16, 7],
      'line-opacity': ['case', ['get', 'activeNow'], 0.9, 0.45],
    },
  });
  map.addLayer({
    id: 'closures-cluster',
    type: 'circle',
    source: 'closures',
    filter: ['has', 'point_count'],
    paint: {
      'circle-color': COLORS.closure,
      'circle-opacity': 0.92,
      'circle-radius': ['step', ['get', 'point_count'], 13, 10, 16, 40, 20],
      'circle-stroke-width': 2,
      'circle-stroke-color': halo,
    },
  });
  map.addLayer({
    id: 'closures-cluster-count',
    type: 'symbol',
    source: 'closures',
    filter: ['has', 'point_count'],
    layout: { 'text-field': ['get', 'point_count_abbreviated'], 'text-font': FONT_BOLD, 'text-size': 12, 'text-allow-overlap': true },
    paint: { 'text-color': '#1a1204' },
  });
  map.addLayer({
    id: 'closures-point',
    type: 'symbol',
    source: 'closures',
    filter: ['!', ['has', 'point_count']],
    layout: {
      'icon-image': ['case', ['get', 'full'], 'badge-closure-full', 'badge-closure'],
      'icon-size': ['interpolate', ['linear'], ['zoom'], 11, 0.7, 14, 1],
      'icon-allow-overlap': true,
      'symbol-sort-key': ['case', ['get', 'full'], 2, 1],
    },
    paint: { 'icon-opacity': ['case', ['get', 'activeNow'], 1, 0.55] },
  });
  // Collision calls are only located to a neighbourhood: draw the uncertainty.
  map.addLayer({
    id: 'collision-area',
    type: 'circle',
    source: 'alerts',
    filter: ['==', ['get', 'kind'], 'collision'],
    paint: {
      'circle-color': COLORS.collision,
      'circle-opacity': ['case', ['get', 'active'], 0.14, 0.06],
      'circle-radius': ['interpolate', ['exponential', 2], ['zoom'], 9, 6, 12, 30, 15, 220],
      'circle-stroke-color': COLORS.collision,
      'circle-stroke-opacity': ['case', ['get', 'active'], 0.5, 0.2],
      'circle-stroke-width': 1,
    },
  });
  map.addLayer({
    id: 'collision-pulse',
    type: 'circle',
    source: 'alerts',
    filter: ['all', ['==', ['get', 'kind'], 'collision'], ['get', 'active']],
    paint: { 'circle-color': COLORS.collision, 'circle-opacity': 0, 'circle-radius': 16 },
  });
  map.addLayer({
    id: 'alerts',
    type: 'symbol',
    source: 'alerts',
    layout: {
      'icon-image': ['match', ['get', 'kind'], 'collision', ['case', ['get', 'active'], 'badge-collision', 'badge-collision-cleared'], 'badge-highway'],
      'icon-allow-overlap': true,
      'symbol-sort-key': ['case', ['get', 'active'], 2, 1],
    },
  });

  // Traffic: a dot per count station and one arrow per direction, offset to the
  // right of travel like the lanes themselves.
  map.addLayer({
    id: 'traffic-base',
    type: 'circle',
    source: 'traffic-sites',
    paint: {
      'circle-radius': ['interpolate', ['linear'], ['zoom'], 9, 9, 13, 17],
      'circle-color': dark ? '#0d1418' : '#ffffff',
      'circle-opacity': 0.88,
      'circle-stroke-width': 1.5,
      'circle-stroke-color': ['get', 'worstColor'],
    },
  });
  map.addLayer({
    id: 'traffic-arrows',
    type: 'symbol',
    source: 'traffic',
    layout: {
      'icon-image': ['concat', 'arrow-', ['get', 'level']],
      'icon-rotate': ['get', 'bearing'],
      'icon-rotation-alignment': 'map',
      'icon-offset': [9, 0],
      'icon-size': ['interpolate', ['linear'], ['zoom'], 9, 0.52, 13, 0.95],
      'icon-allow-overlap': true,
      'icon-ignore-placement': true,
    },
  });
  map.addLayer({
    id: 'traffic-labels',
    type: 'symbol',
    source: 'traffic',
    minzoom: 11.6,
    filter: ['has', 'speed'],
    layout: {
      'text-field': ['to-string', ['get', 'speed']],
      'text-font': FONT_BOLD,
      'text-size': 12,
      'text-offset': ['match', ['get', 'dir'], 'N', ['literal', [2.4, 0]], 'S', ['literal', [-2.4, 0]], 'E', ['literal', [0, 2.2]], ['literal', [0, -2.2]]],
      'text-allow-overlap': true,
      'text-ignore-placement': true,
    },
    paint: { 'text-color': ink, 'text-halo-color': halo, 'text-halo-width': 1.6 },
  });

  // Transit: stops (zoomed in), detours, and buses as punctuality-coloured route pills.
  map.addLayer({
    id: 'stops',
    type: 'circle',
    source: 'stops',
    minzoom: 14,
    paint: {
      'circle-radius': ['interpolate', ['linear'], ['zoom'], 14, 3, 17, 7],
      'circle-color': dark ? '#0d1418' : '#ffffff',
      'circle-stroke-color': COLORS.detour,
      'circle-stroke-width': 2,
    },
  });
  map.addLayer({
    id: 'detour-stops',
    type: 'circle',
    source: 'detour-stops',
    minzoom: 12.5,
    paint: { 'circle-radius': 4, 'circle-color': COLORS.detour, 'circle-opacity': 0.55, 'circle-stroke-color': halo, 'circle-stroke-width': 1 },
  });
  map.addLayer({
    id: 'buses',
    type: 'symbol',
    source: 'buses',
    layout: {
      'icon-image': ['concat', 'bus-', ['get', 'status']],
      'icon-text-fit': 'both',
      'icon-text-fit-padding': [1, 4, 1, 4],
      'text-field': ['get', 'route'],
      'text-font': FONT_BOLD,
      'text-size': ['interpolate', ['linear'], ['zoom'], 9, 7.5, 11.5, 9.5, 14, 12],
      'icon-allow-overlap': true,
      'text-allow-overlap': true,
      'icon-ignore-placement': true,
      'text-ignore-placement': true,
    },
    paint: { 'text-color': '#ffffff' },
  });
  map.addLayer({
    id: 'detours',
    type: 'symbol',
    source: 'detours',
    layout: { 'icon-image': 'badge-detour', 'icon-allow-overlap': true },
  });

  map.addLayer({
    id: 'cameras',
    type: 'symbol',
    source: 'cameras',
    layout: { 'icon-image': 'badge-camera', 'icon-allow-overlap': true, 'icon-size': ['interpolate', ['linear'], ['zoom'], 9, 0.8, 13, 1.05] },
  });

  // Ring around whatever is open in the detail panel.
  map.addLayer({
    id: 'selected',
    type: 'circle',
    source: 'selected',
    paint: { 'circle-radius': 23, 'circle-color': COLORS.accent, 'circle-opacity': 0.16, 'circle-stroke-color': COLORS.accent, 'circle-stroke-width': 2.5 },
  });
}

// ---- Data -> map ------------------------------------------------------------

const setData = (source, features) => map.getSource(source)?.setData({ type: 'FeatureCollection', features });

const WORST = ['nodata', 'quiet', 'free', 'moderate', 'slow', 'jam'];

export function syncLayer(layerId) {
  if (!ready) return;
  const data = state.data[layerId];
  if (layerId === 'traffic') {
    const stations = data?.stations || [];
    setData(
      'traffic-sites',
      stations.map((s) => {
        const worst = s.directions.reduce((w, d) => (WORST.indexOf(d.level) > WORST.indexOf(w) ? d.level : w), 'nodata');
        return point(s.lon, s.lat, { id: s.id, title: s.name, worstColor: TRAFFIC_LEVELS[worst].color });
      }),
    );
    setData(
      'traffic',
      stations.flatMap((s) =>
        s.directions.map((d) => {
          const props = { id: s.id, title: s.name, dir: d.dir, bearing: d.bearing, level: d.level };
          if (d.speed !== null && d.level !== 'quiet' && d.level !== 'nodata') props.speed = d.speed;
          return point(s.lon, s.lat, props);
        }),
      ),
    );
  }
  if (layerId === 'incidents') {
    const items = data?.items || [];
    const closures = items.filter((i) => i.kind === 'closure');
    setData('closures', closures.map((c) => point(c.lon, c.lat, { id: c.id, title: `${c.title} — ${c.where}`, full: c.full, activeNow: c.activeNow })));
    setData(
      'closure-lines',
      closures
        .filter((c) => c.line)
        .map((c) => ({ type: 'Feature', geometry: { type: 'MultiLineString', coordinates: c.line }, properties: { id: c.id, title: `${c.title} — ${c.where}`, full: c.full, activeNow: c.activeNow } })),
    );
    setData('alerts', items.filter((i) => i.kind !== 'closure').map((i) => point(i.lon, i.lat, { id: i.id, title: i.title, kind: i.kind, active: i.kind === 'collision' ? i.active : true })));
    schedulePulse();
  }
  if (layerId === 'cameras') {
    setData('cameras', (data?.cameras || []).map((c) => point(c.lon, c.lat, { id: c.id, title: c.name })));
  }
  if (layerId === 'transit') {
    const detours = data?.detours || [];
    setData('detours', detours.map((d) => point(d.lon, d.lat, { id: d.id, title: d.title })));
    setData('detour-stops', detours.flatMap((d) => d.stopPoints.map(([lon, lat]) => point(lon, lat, { id: d.id, title: d.title }))));
    drawBuses();
    scheduleBuses();
  }
}

export function syncStops() {
  if (!ready) return;
  setData('stops', [...state.stops.values()].map((s) => point(s.lon, s.lat, { id: s.id, title: `Stop ${s.number} · ${s.name}` })));
}

/** Where a bus is right now, interpolated along its predicted stop times. */
export function busPosition(bus, now = Date.now()) {
  const path = bus.path;
  if (!path?.length) return null;
  if (now <= path[0][0]) return [path[0][1], path[0][2]];
  for (let i = 1; i < path.length; i++) {
    if (now <= path[i][0]) {
      const [t0, x0, y0] = path[i - 1];
      const [t1, x1, y1] = path[i];
      const f = t1 > t0 ? (now - t0) / (t1 - t0) : 1;
      return [x0 + (x1 - x0) * f, y0 + (y1 - y0) * f];
    }
  }
  const last = path[path.length - 1];
  return [last[1], last[2]];
}

function drawBuses() {
  if (!ready) return;
  const now = Date.now();
  const features = [];
  for (const b of state.data.transit?.buses || []) {
    const pos = busPosition(b, now);
    if (pos) features.push(point(pos[0], pos[1], { id: b.id, title: `${b.route} to ${b.destination}`, route: b.route, status: b.status }));
  }
  setData('buses', features);
  if (state.selectedId?.startsWith('bus-')) highlight(state.selectedId);
}

/** Buses glide between polls: redraw every two seconds while the layer is showing. */
function scheduleBuses() {
  clearInterval(busTimer);
  if (!state.enabled.transit || !(state.data.transit?.buses || []).length) return;
  busTimer = setInterval(() => {
    if (!document.hidden) drawBuses();
  }, 2000);
}

function schedulePulse() {
  cancelAnimationFrame(pulseFrame);
  const active = (state.data.incidents?.items || []).some((i) => i.kind === 'collision' && i.active);
  if (!active || !state.enabled.incidents || reducedMotion()) return;
  const tick = (t) => {
    if (ready && map.getLayer('collision-pulse') && !document.hidden) {
      const phase = (t % 2200) / 2200;
      map.setPaintProperty('collision-pulse', 'circle-radius', 14 + phase * 26);
      map.setPaintProperty('collision-pulse', 'circle-opacity', 0.38 * (1 - phase));
    }
    pulseFrame = requestAnimationFrame(tick);
  };
  pulseFrame = requestAnimationFrame(tick);
}

export function setLayerVisible(layerId, visible) {
  if (!ready) return;
  for (const id of GROUPS[layerId]) if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', visible ? 'visible' : 'none');
  if (layerId === 'incidents') schedulePulse();
  if (layerId === 'transit') scheduleBuses();
}

export function setTheme(theme) {
  ready = false;
  map.setStyle(STYLES[theme]);
}

// ---- Selection ------------------------------------------------------------

function itemPosition(found) {
  if (!found) return null;
  if (found.type === 'bus') return busPosition(found.item);
  return [found.item.lon, found.item.lat];
}

export function highlight(id) {
  if (!ready) return;
  const pos = itemPosition(findItem(id));
  setData('selected', pos ? [point(pos[0], pos[1], {})] : []);
}

/** Padding that keeps a focused point clear of the panel (desktop) or sheet (mobile). */
function padding() {
  if (isMobile()) {
    const sheet = document.getElementById('feed').getBoundingClientRect();
    return { top: 120, bottom: Math.max(40, window.innerHeight - sheet.top + 20), left: 30, right: 30 };
  }
  return { top: 60, bottom: 60, left: 430, right: 70 };
}

export function focus(id, { zoom } = {}) {
  const found = findItem(id);
  const pos = itemPosition(found);
  if (!pos) return;
  const target = zoom ?? (found.type === 'incident' && found.item.kind === 'collision' ? 13.2 : found.type === 'camera' ? 12.5 : 14.2);
  map.easeTo({ center: pos, zoom: Math.max(map.getZoom(), target), padding: padding(), duration: reducedMotion() ? 0 : 700 });
}

export function goHome() {
  map.easeTo({ ...HOME, zoom: isMobile() ? HOME.zoom - 0.9 : HOME.zoom, padding: isMobile() ? { top: 110, bottom: 90, left: 0, right: 0 } : { top: 0, bottom: 0, left: 400, right: 0 }, duration: reducedMotion() ? 0 : 700 });
}

// ---- Pointer ----------------------------------------------------------------

function featuresAt(pointXY) {
  const pad = isMobile() ? 10 : 4;
  const box = [
    [pointXY.x - pad, pointXY.y - pad],
    [pointXY.x + pad, pointXY.y + pad],
  ];
  const layers = INTERACTIVE.filter((id) => map.getLayer(id));
  const hits = map.queryRenderedFeatures(box, { layers });
  hits.sort((a, b) => INTERACTIVE.indexOf(a.layer.id) - INTERACTIVE.indexOf(b.layer.id));
  return hits;
}

function onClick(e) {
  if (!ready) return;
  const hit = featuresAt(e.point)[0];
  if (!hit) return emit('select', null);
  if (hit.layer.id === 'closures-cluster') {
    map.getSource('closures')
      .getClusterExpansionZoom(hit.properties.cluster_id)
      .then((zoom) => map.easeTo({ center: hit.geometry.coordinates, zoom: zoom + 0.3, duration: reducedMotion() ? 0 : 500 }));
    return;
  }
  emit('select', hit.properties.id);
}

const tip = document.getElementById('map-tip');
function hideTip() {
  tip.hidden = true;
}

function onHover(e) {
  if (!ready || isMobile()) return;
  const hit = featuresAt(e.point)[0];
  map.getCanvas().style.cursor = hit ? 'pointer' : '';
  if (!hit) return hideTip();
  tip.textContent = hit.layer.id === 'closures-cluster' ? `${hit.properties.point_count} closures — click to zoom in` : hit.properties.title || '';
  tip.hidden = !tip.textContent;
  tip.style.transform = `translate(${Math.round(e.point.x + 14)}px, ${Math.round(e.point.y + 14)}px)`;
}
