// Weather strip: Environment and Climate Change Canada city page for Winnipeg,
// via the MSC GeoMet OGC API (open, no key).
// https://api.weather.gc.ca/collections/citypageweather-realtime

import { cached } from '../lib/cache.js';
import { fetchUpstream } from '../lib/http.js';

const URL_ = 'https://api.weather.gc.ca/collections/citypageweather-realtime/items/mb-38?f=json';
const en = (v) => (v && typeof v === 'object' && 'en' in v ? v.en : v ?? null);
const val = (v) => en(v?.value);

export const weather = cached('weather', { ttlMs: 5 * 60_000, maxStaleMs: 90 * 60_000 }, async () => {
  const doc = await fetchUpstream(URL_, { timeoutMs: 20_000 });
  const p = doc.properties || {};
  const cc = p.currentConditions || {};
  const today = p.forecastGroup?.forecasts?.[0];
  const warnings = (Array.isArray(p.warnings) ? p.warnings : []).map((w) => ({
    title: en(w.description) || en(w.type) || 'Weather alert',
    type: en(w.type),
    priority: en(w.priority),
    url: en(w.url) || en(p.url),
  }));
  return {
    observedAt: en(cc.timestamp),
    station: val(cc.station) || en(cc.station),
    condition: en(cc.condition),
    iconCode: cc.iconCode?.value ?? null,
    temperature: val(cc.temperature),
    feelsLike: val(cc.windChill) ?? val(cc.humidex) ?? null,
    wind: cc.wind ? { speed: val(cc.wind.speed), gust: val(cc.wind.gust), direction: val(cc.wind.direction) } : null,
    visibility: val(cc.visibility),
    humidity: val(cc.relativeHumidity),
    outlook: today ? { period: en(today.period?.textForecastName), summary: en(today.textSummary) } : null,
    warnings,
    url: en(p.url),
  };
});
