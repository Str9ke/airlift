// Météo d'une sortie et effet du vent sur chaque bloc d'effort.
// Deux sources : la station relevée par Garmin et le modèle Open-Meteo (qui ne reçoit qu'une date et une position
// arrondie à ~10 km). Vent : traînée à hauteur de coureur, +6,13 % de dépense par force égale à 1 % du poids.
// Température : −0,35 % par degré hors de 10 à 17,5 °C. Ce sont des estimations : marges « lo » et « hi ».
import { mean, rnd } from './analyse.js';

const RAD = Math.PI / 180, COST = 3.8, K = 0.0613;
const drag = (v, side, T, cda) => 0.5 * 1.293 * 273.15 / (273.15 + T) * cda * Math.hypot(v, side) * v;
const power = (v, head, side, T, cda, kg) => v * COST * (1 + K * drag(v + head, side, T, cda) / (kg * 9.81 * 0.01));
/** Vitesse (m/s) par temps calme à 10 °C qui demande le même effort. */
function still(v, along, side, T, cda, kg) {
  let P = 0; for (let i = 0; i < along.length; i++) P += power(v, -along[i], side[i], T, cda, kg); P /= along.length;
  let lo = 1, hi = 7; for (let i = 0; i < 40; i++) { const m = (lo + hi) / 2; if (power(m, 0, 0, 10, cda, kg) < P) lo = m; else hi = m; }
  return (lo + hi) / 2;
}
export const tempFactor = (T, c = 0.0035) => 1 + c * (Math.max(0, 10 - T) + Math.max(0, T - 17.5));

/** Position lissée seconde par seconde -> direction de course (vx vers l'est, vy vers le nord). null sans GPS. */
function heading(group) {
  const t0 = group[0].s.ts[0], P = [];
  for (const g of group) g.s.ts.forEach((t, i) => { if (g.s.lat[i] != null && g.s.lon[i] != null) P.push([t - t0, g.s.lat[i], g.s.lon[i]]); });
  if (P.length < 60) return null;
  const la0 = mean(P.map(p => p[1])), n = Math.floor(group.at(-1).s.ts.at(-1) - t0) + 1, x = [], y = [];
  for (let i = 0, j = 0; i < n; i++) {
    while (j + 1 < P.length && P[j + 1][0] <= i) j++;
    const a = P[j], b = P[Math.min(j + 1, P.length - 1)], f = b[0] > a[0] ? Math.min(1, Math.max(0, (i - a[0]) / (b[0] - a[0]))) : 0;
    x.push((a[2] + (b[2] - a[2]) * f) * 111320 * Math.cos(la0 * RAD)); y.push((a[1] + (b[1] - a[1]) * f) * 111200);
  }
  const w = []; for (let k = -16; k <= 16; k++) w.push(Math.exp(-0.5 * (k / 4) ** 2)); const W = w.reduce((q, z) => q + z, 0);
  const refl = i => i < 0 ? -i - 1 : i >= n ? 2 * n - 1 - i : i;
  const smooth = a => a.map((_, i) => { let q = 0; for (let k = -16; k <= 16; k++) q += w[k + 16] * a[Math.min(n - 1, Math.max(0, refl(i + k)))]; return q / W; });
  const grad = a => a.map((_, i) => i === 0 ? a[1] - a[0] : i === n - 1 ? a[i] - a[i - 1] : (a[i + 1] - a[i - 1]) / 2);
  return { vx: grad(smooth(x)), vy: grad(smooth(y)), lat: la0, lon: mean(P.map(p => p[2])) };
}
/** Position moyenne arrondie (0,1°, soit ~10 km) : la seule qui sorte du téléphone. */
export function place(group) { const h = heading(group); return h ? { lat: rnd(h.lat, 1), lon: rnd(h.lon, 1) } : null; }

const HOURLY = 'temperature_2m,relative_humidity_2m,precipitation,wind_speed_10m,wind_direction_10m,wind_gusts_10m';
export async function openMeteo({ lat, lon }, ts) {
  const day = d => new Date((ts + d * 86400) * 1000).toISOString().slice(0, 10), end = new Date(Math.min(Date.now(), (ts + 86400) * 1000)).toISOString().slice(0, 10);
  for (const host of ['https://historical-forecast-api.open-meteo.com/v1/forecast', 'https://api.open-meteo.com/v1/forecast']) {
    try {
      const q = new URLSearchParams({ latitude: lat, longitude: lon, start_date: day(-1), end_date: end, hourly: HOURLY, wind_speed_unit: 'ms', timezone: 'UTC' });
      const c = new AbortController(), k = setTimeout(() => c.abort(), 12000), r = await fetch(host + '?' + q, { signal: c.signal, credentials: 'omit', referrerPolicy: 'no-referrer' });
      clearTimeout(k); if (!r.ok) continue;
      const h = (await r.json()).hourly; if (h && omAt(h, ts)) return h;
    } catch (e) { /* source suivante */ }
  }
  return null;
}
const vec = (ws, wd) => [-ws * Math.sin(wd * RAD), -ws * Math.cos(wd * RAD)];
const dirOf = (u, v) => (Math.atan2(-u, -v) / RAD + 360) % 360;
/** Valeurs horaires interpolées à l'instant ts (secondes UTC). */
export function omAt(H, ts) {
  const T = H.time.map(x => Date.parse(x + 'Z') / 1000); let i = -1; while (i + 1 < T.length && T[i + 1] < ts) i++;
  if (i < 0 || i + 1 >= T.length || H.temperature_2m[i] == null || H.temperature_2m[i + 1] == null || H.wind_speed_10m[i + 1] == null) return null;
  const f = (ts - T[i]) / 3600, L = k => (1 - f) * H[k][i] + f * H[k][i + 1];
  const a = vec(H.wind_speed_10m[i], H.wind_direction_10m[i]), b = vec(H.wind_speed_10m[i + 1], H.wind_direction_10m[i + 1]);
  const u = (1 - f) * a[0] + f * b[0], v = (1 - f) * a[1] + f * b[1];
  return { T: L('temperature_2m'), rh: L('relative_humidity_2m'), rain: H.precipitation[i + 1], ws: Math.hypot(u, v), wd: dirOf(u, v), gust: L('wind_gusts_10m') };
}
/** Relevé de la station Garmin (unités américaines) -> °C et m/s. */
const station = w => w && w.temp != null && w.windSpeed != null ? { T: (w.temp - 32) / 1.8, rh: w.relativeHumidity, ws: w.windSpeed * 0.44704, wd: w.windDirection } : null;

/** Fiche météo d'une séance : { T, ws, wd, gust, rain, rh, n, strap, b: [{ tail, c, lo, hi }] } ; vitesses en km/h. */
export function meteoOf(group, sess, garminWx, hourly, kg = 88) {
  const t0 = group[0].s.ts[0], bl = sess.blocks || [], mid = bl.length ? (bl[0].a + bl.at(-1).b) / 2 : sess.dur / 2;
  const om = hourly ? omAt(hourly, t0 + mid) : null, S = [station(garminWx), om].filter(Boolean), h = heading(group);
  const resp = group[0].s.resp, out = { strap: resp.filter(x => x != null).length > resp.length / 2, n: S.length };
  if (!S.length) return out;
  const V = S.map(s => vec(s.ws, s.wd || 0)), u = mean(V.map(v => v[0])), v = mean(V.map(q => q[1]));
  Object.assign(out, { T: rnd(mean(S.map(s => s.T)), 1), ws: rnd(Math.hypot(u, v) * 3.6, 1), wd: rnd(dirOf(u, v)), rh: rnd(mean(S.map(s => s.rh))) });
  if (om) Object.assign(out, { gust: rnd(om.gust * 3.6), rain: rnd(om.rain, 1) });
  if (!h || !bl.length) return out;
  const wind = (b, s, f, cda) => {
    const [x, y] = vec(s.ws * f, s.wd || 0), al = [], si = [];
    for (let i = b.a; i < Math.min(b.b, h.vx.length); i++) { const p = h.vx[i], q = h.vy[i], n = Math.hypot(p, q) + 1e-6; al.push((x * p + y * q) / n); si.push((x * q - y * p) / n); }
    return al.length ? [still(b.gap / 3.6, al, si, s.T, cda, kg) * 3.6, mean(al) * 3.6] : null;
  };
  // sans déplacement mesuré pendant les blocs (tapis, GPS coupé), aucun sens de vent
  if (bl.some(b => { let d = 0; for (let i = b.a; i < Math.min(b.b, h.vx.length); i++) d += Math.hypot(h.vx[i], h.vy[i]); return d < b.dist * 0.5; })) return out;
  out.b = bl.map(b => {
    const c = S.map(s => wind(b, s, 0.6, 0.47)), all = [...c, ...S.map(s => wind(b, s, 0.45, 0.4)), ...S.map(s => wind(b, s, 0.75, 0.55))].map(z => z[0]);
    return { tail: rnd(mean(c.map(z => z[1])), 1), c: rnd(mean(c.map(z => z[0])), 3), lo: rnd(Math.min(...all), 3), hi: rnd(Math.max(...all), 3) };
  });
  return out;
}
export const cardinal = d => ['nord', 'nord-est', 'est', 'sud-est', 'sud', 'sud-ouest', 'ouest', 'nord-ouest'][Math.round(d / 45) % 8];
