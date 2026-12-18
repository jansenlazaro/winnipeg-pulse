// Shared app state and a tiny event bus.

import { store } from './util.js';

export const LAYERS = [
  { id: 'traffic', label: 'Traffic', icon: 'traffic', endpoint: '/api/traffic' },
  { id: 'transit', label: 'Transit', icon: 'transit', endpoint: '/api/transit' },
  { id: 'cameras', label: 'Cameras', icon: 'cameras', endpoint: '/api/cameras' },
  { id: 'incidents', label: 'Incidents', icon: 'incidents', endpoint: '/api/incidents' },
];

export const REFRESH_MS = 60_000;

export const TRAFFIC_LEVELS = {
  free: { label: 'Free flow', color: '#35c98a' },
  moderate: { label: 'Moderate', color: '#f2c744' },
  slow: { label: 'Slow', color: '#f28c38' },
  jam: { label: 'Heavy', color: '#e5484d' },
  quiet: { label: 'Too few vehicles to rate', color: '#8496a0' },
  nodata: { label: 'No reading', color: '#5a6a72' },
};

export const BUS_STATUS = {
  ontime: { label: 'On time', color: '#2f9bff' },
  late: { label: 'Late', color: '#f2a23a' },
  verylate: { label: 'Very late', color: '#e5484d' },
  early: { label: 'Early', color: '#a98bff' },
};

const savedLayers = store.get('layers', null);

export const state = {
  enabled: Object.fromEntries(LAYERS.map((l) => [l.id, savedLayers ? savedLayers[l.id] !== false : true])),
  /** Per layer: the payload from the server, or null. */
  data: Object.fromEntries(LAYERS.map((l) => [l.id, null])),
  /** Per layer: { status: 'loading'|'live'|'stale'|'offline'|'nokey', fetchedAt, error } */
  meta: Object.fromEntries(LAYERS.map((l) => [l.id, { status: 'loading', fetchedAt: null, error: null }])),
  weather: null,
  tab: 'overview',
  query: '',
  incidentFilter: 'all',
  selectedId: null,
  /** Extra data for the open detail view (for example a stop's departures). */
  detailExtra: null,
  theme: store.get('theme', null) || (window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark'),
  lastRefresh: 0,
  nextRefresh: 0,
};

const listeners = new Map();

export function on(event, fn) {
  if (!listeners.has(event)) listeners.set(event, new Set());
  listeners.get(event).add(fn);
}

export function emit(event, detail) {
  for (const fn of listeners.get(event) || []) fn(detail);
}

/** Every selectable thing on the map, looked up by its id prefix. */
export function findItem(id) {
  if (!id) return null;
  const d = state.data;
  if (id.startsWith('tr-')) return wrap('traffic', d.traffic?.stations.find((s) => s.id === id));
  if (id.startsWith('cam-')) return wrap('camera', d.cameras?.cameras.find((c) => c.id === id));
  if (id.startsWith('dt-')) return wrap('detour', d.transit?.detours.find((x) => x.id === id));
  if (id.startsWith('bus-')) return wrap('bus', d.transit?.buses.find((x) => x.id === id));
  if (id.startsWith('st-')) return wrap('stop', state.stops?.get(id));
  return wrap('incident', d.incidents?.items.find((x) => x.id === id));
}

const wrap = (type, item) => (item ? { type, item } : null);

/** Stops are loaded for the visible map area on demand (transit layer, zoomed in). */
state.stops = new Map();
