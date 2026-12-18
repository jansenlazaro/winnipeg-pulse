// One set of 24x24 stroke paths drives both the UI icons (inline SVG) and the
// map badges (drawn to canvas), so the panel and the map always match.

export const PATHS = {
  traffic: 'M3 17a9 9 0 1 1 18 0 M12 17l4.5-6.5 M12 17h.01',
  transit: 'M6 3.5h12a2 2 0 0 1 2 2V16a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 16V5.5a2 2 0 0 1 2-2z M4 11h16 M7.5 17.5V20 M16.5 17.5V20 M8 14.2h.01 M16 14.2h.01',
  cameras: 'M22.5 7.5l-6.5 4.5 6.5 4.5v-9z M3.5 5.5h10.5a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H3.5a2 2 0 0 1-2-2v-9a2 2 0 0 1 2-2z',
  incidents: 'M10.3 3.9L1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z M12 9v4.5 M12 17.2h.01',
  collision: 'M13 2L4 13.5h7l-1 8.5 9-11.5h-7l1-8.5z',
  closureFull: 'M12 2.5a9.5 9.5 0 1 0 0 19 9.5 9.5 0 0 0 0-19z M7 12h10',
  closure: 'M10 3.5h4l4.6 15H5.4L10 3.5z M7.6 11.5h8.8 M3 21h18',
  highway: 'M8 2.5L4.5 21.5 M16 2.5l3.5 19 M12 4v3 M12 10.5v3 M12 17v3',
  detour: 'M15 14.5l5-5-5-5 M4 20.5v-7a4 4 0 0 1 4-4h12',
  stop: 'M12 21.5s7-6.1 7-11.5a7 7 0 1 0-14 0c0 5.4 7 11.5 7 11.5z M12 12.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5z',
  overview: 'M2 12.5h4l3-8 5 15 3.2-9 1.8 2H22',
  search: 'M10.5 18a7.5 7.5 0 1 0 0-15 7.5 7.5 0 0 0 0 15z M21 21l-5.2-5.2',
  back: 'M15 5l-7 7 7 7',
  close: 'M5 5l14 14 M19 5L5 19',
  home: 'M3.5 11L12 3.5l8.5 7.5 M5.5 9.5V20a.5.5 0 0 0 .5.5h4v-6h4v6h4a.5.5 0 0 0 .5-.5V9.5',
  sun: 'M12 16.5a4.5 4.5 0 1 0 0-9 4.5 4.5 0 0 0 0 9z M12 2v2.5 M12 19.5V22 M2 12h2.5 M19.5 12H22 M4.9 4.9l1.8 1.8 M17.3 17.3l1.8 1.8 M4.9 19.1l1.8-1.8 M17.3 6.7l1.8-1.8',
  moon: 'M20.5 14.2A8.5 8.5 0 1 1 9.8 3.5a7 7 0 0 0 10.7 10.7z',
  share: 'M9.5 14.5l5-5 M13 6l1.5-1.5a4 4 0 0 1 5.6 5.6L18 12.2 M11 18l-1.5 1.5a4 4 0 0 1-5.6-5.6L6 11.8',
  info: 'M12 21.5a9.5 9.5 0 1 0 0-19 9.5 9.5 0 0 0 0 19z M12 11v6 M12 7.5h.01',
  external: 'M14 4h6v6 M20 4l-9 9 M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5',
  clock: 'M12 21.5a9.5 9.5 0 1 0 0-19 9.5 9.5 0 0 0 0 19z M12 7v5.2l3.3 2',
  wind: 'M3 9h10.5a3 3 0 1 0-3-3 M3 14h15.5a3 3 0 1 1-3 3 M3 19h7',
  bike: 'M6 19.5a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7z M18 19.5a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7z M6 16l4-8h5l3 8 M9 8H7 M10 8l4 8',
  expand: 'M4 9V4h5 M20 9V4h-5 M4 15v5h5 M20 15v5h-5',
};

export function icon(name, { size = 18, cls = '' } = {}) {
  const d = PATHS[name] || PATHS.info;
  return `<svg class="ic ${cls}" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${d}"/></svg>`;
}

/** Circular map badge: coloured disc, light ring, white glyph. Returns ImageData at 2x. */
export function badgeImage(name, fill, { size = 30, ring = '#ffffff', glyph = '#ffffff' } = {}) {
  const scale = 2;
  const px = size * scale;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = px;
  const ctx = canvas.getContext('2d');
  const r = px / 2;
  ctx.beginPath();
  ctx.arc(r, r, r - 2 * scale, 0, Math.PI * 2);
  ctx.fillStyle = fill;
  ctx.fill();
  ctx.lineWidth = 1.6 * scale;
  ctx.strokeStyle = ring;
  ctx.stroke();
  const glyphSize = px * 0.56;
  const k = glyphSize / 24;
  ctx.translate(r - glyphSize / 2, r - glyphSize / 2);
  ctx.scale(k, k);
  ctx.lineWidth = 2.1;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.strokeStyle = glyph;
  ctx.stroke(new Path2D(PATHS[name]));
  return { image: ctx.getImageData(0, 0, px, px), pixelRatio: scale };
}

/** Direction arrow for a traffic approach, pointing up; rotated on the map by bearing. */
export function arrowImage(fill, outline) {
  const scale = 2;
  const w = 20 * scale;
  const h = 26 * scale;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  ctx.scale(scale, scale);
  ctx.beginPath();
  ctx.moveTo(10, 2);
  ctx.lineTo(18, 13);
  ctx.lineTo(13, 13);
  ctx.lineTo(13, 24);
  ctx.lineTo(7, 24);
  ctx.lineTo(7, 13);
  ctx.lineTo(2, 13);
  ctx.closePath();
  ctx.lineJoin = 'round';
  ctx.lineWidth = 2.4;
  ctx.strokeStyle = outline;
  ctx.stroke();
  ctx.fillStyle = fill;
  ctx.fill();
  return { image: ctx.getImageData(0, 0, w, h), pixelRatio: scale };
}

/** Rounded pill used behind bus route numbers. */
export function pillImage(fill, outline) {
  const scale = 2;
  const w = 34 * scale;
  const h = 20 * scale;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  ctx.scale(scale, scale);
  ctx.beginPath();
  ctx.roundRect(1.5, 1.5, 31, 17, 8.5);
  ctx.fillStyle = fill;
  ctx.fill();
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = outline;
  ctx.stroke();
  // Stretchable so longer route names still fit: MapLibre stretches the middle band.
  return {
    image: ctx.getImageData(0, 0, w, h),
    pixelRatio: scale,
    stretchX: [[10 * scale, 24 * scale]],
    stretchY: [[8 * scale, 12 * scale]],
    content: [6 * scale, 2 * scale, 28 * scale, 18 * scale],
  };
}
