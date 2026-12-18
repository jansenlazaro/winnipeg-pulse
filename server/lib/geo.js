// Tiny geometry helpers. Coordinates are GeoJSON order: [lon, lat].

export const WINNIPEG = { lat: 49.8951, lon: -97.1384 };

// Winnipeg plus the Perimeter Highway and the approaches just outside it.
export const REGION = { south: 49.62, north: 50.14, west: -97.62, east: -96.72 };

export function inRegion(lat, lon, box = REGION) {
  return lat >= box.south && lat <= box.north && lon >= box.west && lon <= box.east;
}

const round5 = (n) => Math.round(n * 1e5) / 1e5;
export const roundCoord = ([lon, lat]) => [round5(lon), round5(lat)];

/** Area-weighted centroid of a GeoJSON Polygon/MultiPolygon (largest outer ring). */
export function centroid(geometry) {
  if (!geometry) return null;
  const polygons = geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.type === 'MultiPolygon' ? geometry.coordinates : [];
  let best = null;
  for (const polygon of polygons) {
    const ring = polygon[0];
    if (!ring || ring.length < 4) continue;
    let area = 0;
    let cx = 0;
    let cy = 0;
    for (let i = 0; i < ring.length - 1; i++) {
      const [x0, y0] = ring[i];
      const [x1, y1] = ring[i + 1];
      const cross = x0 * y1 - x1 * y0;
      area += cross;
      cx += (x0 + x1) * cross;
      cy += (y0 + y1) * cross;
    }
    if (!area) continue;
    const size = Math.abs(area / 2);
    if (!best || size > best.size) best = { size, lon: cx / (3 * area), lat: cy / (3 * area) };
  }
  return best ? { lat: round5(best.lat), lon: round5(best.lon) } : null;
}

/** Deterministic small offset so points sharing one location do not stack exactly. */
export function nudge({ lat, lon }, seed, metres = 140) {
  const n = Number(String(seed).replace(/\D/g, '').slice(-6)) || 0;
  const angle = ((n * 137.508) % 360) * (Math.PI / 180);
  const dLat = (metres / 111_320) * Math.cos(angle);
  const dLon = (metres / (111_320 * Math.cos((lat * Math.PI) / 180))) * Math.sin(angle);
  return { lat: round5(lat + dLat), lon: round5(lon + dLon) };
}

/** Great-circle distance in metres. */
export function distance(a, b) {
  const R = 6_371_000;
  const toRad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * toRad;
  const dLon = (b.lon - a.lon) * toRad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * toRad) * Math.cos(b.lat * toRad) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}
