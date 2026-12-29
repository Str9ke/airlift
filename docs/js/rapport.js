// Rapport complet d'une séance (4x4 ou zone 2) : textes à règles fixes, graphiques SVG. Aucune IA, aucun réseau.
// rapport(data, meteo, id, { w }) -> { title, html } (null si le type de séance n'a pas de rapport). w = largeur des graphiques.
import { mean, median, rnd } from './analyse.js';
import { tempFactor, cardinal } from './meteo.js';

const f = (x, n = 2) => x == null ? '–' : rnd(x, n).toFixed(n).replace('.', ',').replace('-', '−');
const sg = (x, n = 2) => (rnd(x, n) > 0 ? '+' : '') + f(x, n);
const ms = s => s == null ? '–' : s < 60 ? `${Math.round(s)} s` : `${Math.floor(s / 60)} min ${String(Math.round(s % 60)).padStart(2, '0')}`;
const pace = v => { const s = Math.round(3600 / v); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
const MOIS = ['janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre'];
const MO = ['janv.', 'févr.', 'mars', 'avr.', 'mai', 'juin', 'juil.', 'août', 'sept.', 'oct.', 'nov.', 'déc.'];
const day = (iso, y = null) => { const [a, m, d] = iso.split('-'); return `${+d === 1 ? '1er' : +d} ${MOIS[m - 1]}${y !== a ? ' ' + a : ''}`; };
const short = iso => iso.split('-').reverse().join('/').replace(/\/20(\d\d)$/, '/$1');
const days = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 864e5);
const ord = n => n === 1 ? '1er' : n + 'e';
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const NOW = 'var(--series-2)', PREV = 'var(--series-1)', BEST = 'var(--series-3)', MUT = 'var(--muted)';

export const hasReport = x => !!x.stream && ((x.kind.startsWith('4x4') && x.score != null) || ['easy', 'trail', 'steady'].includes(x.kind));

// ---------------------------------------------------------------- petits composants
const tx = (x, y, s, a = 'middle', c = '') => `<text x="${x.toFixed(1)}" y="${y.toFixed(1)}" text-anchor="${a}" class="${c}">${s}</text>`;
const svg = (w, h, b, label) => `<svg viewBox="0 0 ${w} ${h}" role="img" aria-label="${esc(label)}">${b}</svg>`;
const legend = L => `<div class="lg">${L.map(([n, c, k]) => `<span><i class="${k || ''}" style="${k === 'ring' ? 'border-color' : 'background'}:${c}"></i>${n}</span>`).join('')}</div>`;
const table = (head, rows, cls = '') => `<table class="${cls}"><thead><tr>${head.map(h => `<th>${h}</th>`).join('')}</tr></thead><tbody>${rows.map(r => `<tr class="${r.cls || ''}">${(r.c || r).map((x, i) => `<td${i === 1 && !cls ? ' class="s"' : ''}>${x}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
const sec = (h, b) => `<section><h2>${h}</h2>${b}</section>`;
const box = t => `<div class="box"><p>${t}</p></div>`, small = t => `<p class="m">${t}</p>`;
const grid = (lo, hi, n = 4) => { const st = [0.1, 0.2, 0.25, 0.5, 1, 2, 5, 10, 20, 50].find(k => (hi - lo) / k <= n) || 100, o = []; for (let v = Math.ceil(lo / st - 1e-9) * st; v <= hi + 1e-9; v += st) o.push(+v.toFixed(3)); return [o, st < 1 ? (st === 0.25 ? 2 : 1) : 0]; };
const axes = (w, x0, y, lo, hi, n) => { const [g, d] = grid(lo, hi, n); return g.map(v => `<path d="M${x0} ${y(v).toFixed(1)}H${w}" class="ax"/>` + tx(x0 - 7, y(v) + 4, f(v, d), 'end')).join(''); };

/** Deux points reliés par bloc (avant -> après). */
function pairs(w, L, c1, c2, sub, dec, label) {
  const all = L.flat().filter(v => v != null), lo = Math.min(...all) - 0.35, hi = Math.max(...all) + 0.35, x0 = 34, h = sub ? 214 : 200, b = h - (sub ? 38 : 24), y = v => b - (v - lo) / (hi - lo) * (b - 8), gw = (w - x0) / L.length;
  return svg(w, h, axes(w, x0, y, lo, hi) + L.map(([a, c], i) => {
    const x = x0 + gw * (i + 0.5), q = Math.min(gw * 0.2, 26), up = c > a;
    return `<path d="M${x - q} ${y(a)}L${x + q} ${y(c)}" stroke="${MUT}" stroke-width="2"/><circle cx="${x - q}" cy="${y(a)}" r="6.5" fill="${c1}" class="pt"/><circle cx="${x + q}" cy="${y(c)}" r="6.5" fill="${c2}" class="pt"/>`
      + tx(x - q, y(a) + (up ? 21 : -12), f(a, dec), 'middle', 'halo') + tx(x + q, y(c) + (up ? -12 : 21), f(c, dec), 'middle', 'bt halo') + tx(x, h - (sub ? 19 : 5), 'bloc ' + (i + 1)) + (sub ? tx(x, h - 4, sub[i], 'middle', 'xs') : '');
  }).join(''), label);
}
/** Minute par minute dans chaque bloc, deux séances. */
function minutes(w, A, C) {
  const S = [[C, BEST], [A, NOW]], all = S.flatMap(([q]) => q.b.flatMap(b => b.mins.slice(0, 4).map(m => m.gap))), lo = Math.min(...all) - 0.25, hi = Math.max(...all) + 0.25, x0 = 30, h = 206, y = v => h - 26 - (v - lo) / (hi - lo) * (h - 38), n = Math.max(A.b.length, C.b.length), gw = (w - x0) / n;
  let o = axes(w, x0, y, lo, hi);
  for (const [q, c] of S) q.b.forEach((b, i) => { const P = b.mins.slice(0, 4).map((m, j) => [x0 + i * gw + 14 + j * (gw - 28) / 3, y(m.gap)]); o += `<path d="M${P.map(p => p.map(z => z.toFixed(1)).join(' ')).join('L')}" fill="none" stroke="${c}" stroke-width="2.4" stroke-linejoin="round"/>` + P.map(p => `<circle cx="${p[0]}" cy="${p[1]}" r="3.8" fill="${c}" class="pt"/>`).join(''); });
  for (let i = 0; i < n; i++) o += tx(x0 + i * gw + gw / 2, h - 5, 'bloc ' + (i + 1));
  return svg(w, h, o, 'vitesse minute par minute');
}
/** Un point par séance, dans l'ordre ; groupes séparés quand la course s'est arrêtée plus de 35 jours. */
function serie(w, L, cur, unitLabel) {
  const v = L.flatMap(r => [r.lo ?? r.y, r.hi ?? r.y, r.raw ?? r.y]), lo = Math.min(...v) - 0.2, hi = Math.max(...v) + 0.35, x0 = 26, h = 250, y = z => h - 40 - (z - lo) / (hi - lo) * (h - 52);
  let g = 0; const G = L.map((r, i) => i && days(L[i - 1].d, r.d) > 35 ? ++g : g), cw = (w - x0 - g * 10 - 6) / L.length, R = Math.min(4.6, cw * 0.36), ex = []; let o = axes(w, x0, y, lo, hi, 5);
  const top = L.reduce((m, r) => !m || r.y > m.y ? r : m, null);
  L.forEach((r, i) => {
    const x = x0 + cw / 2 + i * cw + G[i] * 10; (ex[G[i]] ||= []).push([x, r.d]);
    if (r.lo != null) o += `<path d="M${x} ${y(r.lo)}V${y(r.hi)}" stroke="${NOW}" stroke-width="2" opacity=".45"/>`;
    if (r.raw != null) o += `<path d="M${x - R - 2} ${y(r.raw)}h${2 * R + 4}" stroke="${MUT}" stroke-width="2.2"/>`;
    o += `<circle cx="${x}" cy="${y(r.y)}" r="${R}" fill="${r.full ? NOW : 'var(--card)'}" stroke="${r.full ? 'var(--card)' : NOW}" stroke-width="${r.full ? 1.2 : 2}"/>`;
    if (r === cur || r === top) o += tx(Math.min(x, w - 14), y(Math.max(r.hi ?? r.y, r.raw ?? r.y)) - 8, f(r.y, 1), 'middle', 'bt halo');
  });
  let right = 0;
  for (const e of ex) {
    const a = e[0], b = e.at(-1), m = d => MO[d.slice(5, 7) - 1], t = (a[1].slice(0, 7) === b[1].slice(0, 7) ? '' : m(a[1]) + '–') + m(b[1]) + ' ' + b[1].slice(2, 4);
    const half = t.length * 3, c = Math.max(x0 + half, Math.min(w - half, (a[0] + b[0]) / 2));
    o += `<path d="M${a[0] - R} ${h - 24}H${b[0] + R}" class="ax"/>`;
    if (c - half > right + 4) { o += tx(c, h - 8, t, 'middle', 'xs'); right = c + half; } // une étiquette qui en toucherait une autre est omise
  }
  return svg(w, h, o, unitLabel);
}
/** Courbe d'une grandeur sur toute la sortie. */
function curve(w, x, key, { band = [], line = null, labels = null, h = 150 } = {}) {
  const s = x.stream, P = s.t.map((t, i) => [t, s[key][i]]).filter(p => p[1] != null && !(key === 'gap' && p[1] < 3)), T = s.t.at(-1), q = P.map(p => p[1]).sort((a, b) => a - b);
  const lo = key === 'hr' ? Math.min(q[Math.floor(q.length * 0.03)], 120) - 5 : q[Math.floor(q.length * 0.04)] - 0.5, hi = q.at(-1) + (key === 'hr' ? 5 : 0.5), x0 = 30, X = t => x0 + t / T * (w - x0), Y = v => h - 24 - (Math.max(lo, v) - lo) / (hi - lo) * (h - 34);
  let o = band.map(([a, b], i) => `<rect x="${X(a).toFixed(1)}" y="6" width="${(X(b) - X(a)).toFixed(1)}" height="${h - 30}" fill="${NOW}" opacity=".14"/>`).join('') + axes(w, x0, Y, lo, hi);
  if (line) o += `<path d="M${x0} ${Y(line)}H${w}" stroke="${BEST}" stroke-width="2"/>`;
  o += `<path d="M${P.map(p => X(p[0]).toFixed(1) + ' ' + Y(p[1]).toFixed(1)).join('L')}" fill="none" stroke="${NOW}" stroke-width="2" stroke-linejoin="round"/>`;
  if (labels) band.forEach(([a, b], i) => { o += tx((X(a) + X(b)) / 2, h - 30, labels[i], 'middle', 'bt halo'); });
  const st = T > 5400 ? 1200 : 600; for (let t = 0; t <= T; t += st) o += tx(X(t), h - 6, Math.round(t / 60) + ' min', t ? (X(t) > w - 20 ? 'end' : 'middle') : 'start', 'xs');
  return svg(w, h, o, key === 'hr' ? 'fréquence cardiaque' : 'vitesse');
}

// ---------------------------------------------------------------- mesures tirées de l'analyse
const isBad = (x, t) => !!x.hrBad?.spans.some(([a, b]) => t >= a && t < b);
const hrIn = (x, a, b) => mean(x.stream.t.map((t, i) => t >= a && t < b && !isBad(x, t) ? x.stream.hr[i] : null));
const volume = (D, d, back) => D.sessions.filter(s => { const n = days(s.date, d); return n >= back && n < back + 7; }).reduce((q, s) => q + s.dist, 0) / 1000;

/** Chiffres d'un 4x4, météo retirée. */
export function four(x, meteo) {
  const b = x.blocks.filter(q => q.dur >= 200 && q.dur <= 280).slice(0, 4), m = meteo?.[x.id] || null, tf = m?.T != null ? tempFactor(m.T) : 1, t4 = m?.T != null ? tempFactor(m.T, 0.004) : 1;
  const W = b.map(q => m?.b?.[x.blocks.indexOf(q)] || null), c = b.map((q, i) => (W[i] ? W[i].c : q.gap) * tf), avg = k => mean(b.map((q, i) => W[i] ? W[i][k] : q.gap)), step = x.stream ? x.stream.t[1] - x.stream.t[0] : 5;
  const rec = b.slice(0, -1).map((q, i) => { const n = b[i + 1]; return { h60: hrIn(x, q.b + 53, q.b + 68), h3: hrIn(x, n.a - 17, n.a), pk: hrIn(x, q.b - 12, q.b + 3), walk: x.stream.t.filter((t, k) => t >= q.b && t < q.b + 100 && x.stream.gap[k] < 6.3).length * step }; });
  return { x, m, b, c, tail: W.map(q => q?.tail ?? null), raw: x.score, cw: avg('c'), ct: mean(c), clo: Math.min(avg('lo'), avg('lo') * t4), chi: Math.max(avg('hi'), avg('hi') * t4), hr: x.scoreHr, mpb: mean(c) * 1000 / 60 / x.scoreHr,
    t90: b.reduce((q, z) => q + z.t90, 0), last: b.map(q => hrIn(x, q.b - 120, q.b)), rec, walk: mean(rec.map(r => r.walk)), h60: mean(rec.map(r => r.h60)), h3: mean(rec.map(r => r.h3)), pk: mean(rec.map(r => r.pk)), full: x.kind === '4x4' };
}
/** Chiffres d'un footing : temps sous le plafond, dérive, vitesse ramenée à 135 bpm. */
export function zone2(x, max = 140) {
  const s = x.stream, step = s.t[1] - s.t[0], ok = s.t.map((t, i) => s.hr[i] != null && !isBad(x, t)), H = s.hr.filter((_, i) => ok[i]), part = (a, b) => H.filter(h => h > a && h <= b).length / H.length;
  const mv = s.t.map((t, i) => i).filter(i => ok[i] && s.t[i] >= 600 && s.gap[i] > 5), half = Math.floor(mv.length / 2), eff = I => mean(I.map(i => s.gap[i])) / mean(I.map(i => s.hr[i]));
  const e = mv.length > 20 ? eff(mv) : null, dr = mv.length * step >= 1200 ? [mv.slice(0, half), mv.slice(half)] : null;
  return { x, in: part(0, max), z: [part(0, 125), part(125, max), part(max, max + 10), part(max + 10, 999)], v135: e ? e * 135 : null, eff: e, drift: dr ? (1 - eff(dr[1]) / eff(dr[0])) * 100 : null,
    h: dr ? dr.map(I => [mean(I.map(i => s.gap[i])), mean(I.map(i => s.hr[i]))]) : null };
}

const meteoTable = m => table(['Météo pendant la sortie', ''], [['Température', f(m.T, 0) + ' °C'], [`Vent${m.ws >= 3 ? ', ' + cardinal(m.wd) : ''}`, f(m.ws, 0) + ' km/h'], ...(m.gust != null ? [['Rafales', f(m.gust, 0) + ' km/h'], ['Pluie', m.rain >= 0.3 ? f(m.rain, 1) + ' mm/h' : 'aucune ou presque']] : [])]);
const loadNote = (D, x) => { const a = volume(D, x.date, 0), b = volume(D, x.date, 7); return { a, b, jump: a > 22 && b > 0 && a > b * 1.3, t: `${f(a, 0)} km sur 7 jours, contre ${f(b, 0)} les 7 jours d'avant` }; };
const steps = A => `<ol class="st">${A.map(([h, t]) => `<li><b>${h}</b><span>${t}</span></li>`).join('')}</ol>`;
const LIMITS = `<h3>Ce que valent ces calculs</h3>${small('Météo : moyenne de la station relevée par Garmin et du modèle Open-Meteo. Les haies et les maisons du parcours ne sont pas prises en compte. L\'effet du vent et de la température est une estimation tirée d\'études sur d\'autres coureurs.')}`;

// ---------------------------------------------------------------- rapport 4x4
function rapport4(D, meteo, x, w) {
  const all = D.sessions.filter(s => s.kind.startsWith('4x4') && s.score != null && s.stream && s.blocks.some(b => b.dur >= 200 && b.dur <= 280)).map(s => four(s, meteo)), i = all.findIndex(q => q.x === x), A = all[i], y = x.date.slice(0, 4), before = all.slice(0, i), B = before.filter(q => q.x.kind !== '4x4try').at(-1) || null;
  const top = L => L.reduce((m, q) => !m || q.raw > m.raw ? q : m, null), rec = A.full && top(all.filter(q => q.full)) === A, C = top((rec ? before : all).filter(q => q.full && q !== A)), wx = !!A.m?.b, hrmax = D.athlete.hrmax, n = A.b.length;
  let j = i; while (j > 0 && days(all[j - 1].x.date, all[j].x.date) <= 35) j--; const S = j < i ? all[j] : null, L = loadNote(D, x);
  // --- en-tête
  const since = before.filter(q => q.raw >= A.raw).at(-1), held = A.b.filter(b => ['held', 'faded'].includes(b.status)).length;
  const head = x.kind === '4x4try' ? 'Séance 4x4 sans haute intensité : c\'est de l\'endurance.' : !A.full ? `${held} bloc${held > 1 ? 's' : ''} tenu${held > 1 ? 's' : ''} sur 4 : séance incomplète.` : rec ? 'Record : ton meilleur 4x4.' : since && days(since.x.date, x.date) >= 21 ? `Ton meilleur 4x4 depuis le ${day(since.x.date, y)}.` : !since ? 'Ton meilleur 4x4 à ce jour.' : 'Les 4 blocs sont tenus.';
  const same = (P, Q) => Math.max(0.1, (P.chi - P.clo + Q.chi - Q.clo) / 4), cards = [];
  if (B) { const d = A.ct - B.ct, t = same(A, B), dr = A.raw - B.raw; cards.push([Math.abs(d) <= t ? '≈ égal' : sg(d, 1), `${Math.abs(d) <= t ? 'au' : 'km/h sur le'} ${day(B.x.date, y)}`,
    Math.abs(d) <= t ? (Math.abs(dr) > 0.12 ? `Au chrono, l'écart est de ${sg(dr)} km/h. Météo retirée, il est dans la marge d'erreur : même niveau.` : 'Même niveau que ton dernier 4x4, à la marge d\'erreur près.') : `Météo retirée. Au chrono, l'écart est de ${sg(dr)} km/h.`]); }
  if (C && !rec) cards.push([f(A.raw / C.raw * 100, 0) + ' %', `de ton meilleur, ${short(C.x.date)}`, `Il te manque ${f(C.raw - A.raw)} km/h au chrono${wx && C.m?.b ? `, ${f(Math.max(0, C.ct - A.ct))} météo retirée` : ''}.`]);
  if (C && rec) cards.push([sg(A.raw - C.raw), `km/h sur l'ancien, ${short(C.x.date)}`, 'Ton ancien meilleur est battu au chrono.']);
  if (S && S !== B) { const wks = Math.round(days(S.x.date, x.date) / 7); cards.push([sg(A.ct - S.ct, 1), `km/h depuis le ${day(S.x.date, y)}`, `En ${wks} semaine${wks > 1 ? 's' : ''} et ${i - j + 1} séances, météo retirée.${A.full && !S.full ? ' La première était incomplète : une partie du gain vient de là.' : ''}`]); }
  let o = `<header><h1>4x4 du ${day(x.date)}</h1><p class="sub">${esc(x.place || '')} · ${x.time.replace(':', ' h ')} · ${f(x.dist / 1000)} km</p><div class="big">${f(A.raw)} <small>km/h</small></div><p>${pace(A.raw)} par km en moyenne sur ${n} blocs, pente corrigée, à ${f(A.hr, 0)} bpm.<br><b>${head}</b></p>${cards.map(c => `<div class="cmp"><div><b>${c[0]}</b><span>${c[1]}</span></div><p>${c[2]}</p></div>`).join('')}</header>`;
  // --- météo
  const fade = a => (a.at(-1) / a[0] - 1) * 100, raw = A.b.map(b => b.gap), f1 = fade(raw), f2 = fade(A.c), slow = raw.indexOf(Math.min(...raw)), rank = [...A.c].sort((a, b) => b - a).indexOf(A.c[slow]) + 1, first = n >= 3 ? A.c[0] / mean(A.c.slice(1, 3)) - 1 : 0;
  const pct = v => Math.abs(v) < 0.5 ? 'ton allure ne bouge pas' : v < 0 ? `tu perds ${f(-v, 0)} %` : `tu gagnes ${f(v, 0)} %`, T = [];
  if (n >= 3) {
    if (wx && Math.abs(f1 - f2) >= 2.5) T.push(`<b>Au chrono, ${pct(f1)} entre le premier et le dernier bloc. Météo retirée, ${pct(f2)}.</b>${rank <= 2 && slow === n - 1 && A.tail[slow] < -3 ? ` Ton ${ord(n)} bloc est le plus lent au chrono, mais couru face au vent : corrigé, c'est ton ${rank === 1 ? 'meilleur' : ord(rank) + ' meilleur'}.` : ''}`);
    else T.push(`<b>Entre le premier et le dernier bloc, ${pct(f2)}.</b> ${f2 < -6 ? 'La baisse est nette : tu as fini dans le dur.' : f2 < -3 ? 'La baisse est modérée.' : 'Ton allure est restée régulière.'}`);
    if (first >= 0.04) T.push(`Ton 1er bloc est parti vite : ${f(first * 100, 0)} % au-dessus de la moyenne des 2e et 3e.`);
  }
  const tails = A.tail.map(t => t == null ? '' : t > 3 ? 'dans le dos' : t < -3 ? 'de face' : 'vent faible');
  if (A.m?.T != null) o += sec(wx && A.m.ws >= 10 ? 'Le vent et ton allure' : 'Météo et allure', `${meteoTable(A.m)}<h3>Vitesse de chaque bloc (km/h)</h3>${wx ? legend([['au chrono', MUT], ['météo retirée', NOW]]) + pairs(w, raw.map((g, k) => [g, A.c[k]]), MUT, NOW, tails, 1, 'vitesse au chrono et corrigée') : ''}${box(T.join('</p><p>'))}${wx ? small(`Vent mesuré à 10 m du sol ; à ta hauteur, il en reste environ 60 %. Vitesse météo retirée : entre ${f(A.clo, 1)} et ${f(A.chi, 1)} km/h selon les hypothèses.`) : small('Pas de sens du vent mesurable sur cette séance : seule la température est prise en compte.')}`);
  else o += sec('Ton allure', box(T.join('</p><p>') || 'Trop peu de blocs pour juger la régularité.') + small('Météo introuvable pour cette séance : les vitesses ne sont pas corrigées.'));
  // --- séance précédente
  const cmpRows = (P, Q) => [['Vitesse au chrono', f(P.raw), f(Q.raw), sg(rnd(P.raw, 2) - rnd(Q.raw, 2))], ...(P.m?.T != null && Q.m?.T != null ? [['Météo retirée', f(P.ct), f(Q.ct), sg(rnd(P.ct, 2) - rnd(Q.ct, 2))]] : []), ['Cardio moyen (bpm)', f(P.hr, 0), f(Q.hr, 0), sg(P.hr - Q.hr, 0)], ['Temps au-dessus de 90 %', ms(P.t90), ms(Q.t90), ''], ['Mètres par battement', f(P.mpb), f(Q.mpb), sg((P.mpb / Q.mpb - 1) * 100, 1) + ' %']];
  const sensor = (P, Q) => P.m && Q.m && P.m.strap !== Q.m.strap ? small(`Prudence sur le cardio : ceinture d'un côté, poignet de l'autre. Quelques battements d'écart peuvent venir du capteur.`) : '';
  if (B) {
    const k = Math.min(n, B.b.length), d = A.ct - B.ct, t = same(A, B), dh = A.hr - B.hr, sp = q => (Math.max(...q.c) - Math.min(...q.c)) / q.ct * 100;
    const v = Math.abs(d) <= t ? (dh >= 4 ? 'Même vitesse, avec un cœur plus haut.' : dh <= -4 ? 'Même vitesse, avec un cœur plus bas : c\'est un progrès.' : 'Même vitesse, même cardio.') : d > 0 ? (dh <= 2 ? 'Plus rapide sans que le cœur monte davantage : c\'est un vrai progrès.' : 'Plus rapide, avec un cœur plus haut : tu as poussé plus fort.') : dh <= -4 ? 'Moins rapide, mais avec un cœur nettement plus bas : tu as moins poussé.' : 'Moins rapide à cardio comparable : jour moins bon ou fatigue.';
    const reg = Math.abs(sp(A) - sp(B)) >= 3 ? ` Tu étais ${sp(A) < sp(B) ? 'plus' : 'moins'} régulier que la fois d'avant.` : '';
    o += sec(`Contre le ${day(B.x.date, y)}`, `<h3>Vitesse de chaque bloc, météo retirée (km/h)</h3>${legend([[short(B.x.date), PREV], [short(x.date), NOW]])}${pairs(w, Array.from({ length: k }, (_, q) => [B.c[q], A.c[q]]), PREV, NOW, null, w > 480 ? 2 : 1, 'comparaison à la séance précédente')}${table(['', short(x.date), short(B.x.date), 'Écart'], cmpRows(A, B))}${box(`<b>${v}</b>${reg}`)}${sensor(A, B)}${small(`Charge : ${L.t}.`)}`);
  }
  // --- meilleur
  if (C) {
    const near = A.m?.T != null && C.m?.T != null && Math.abs(A.m.T - C.m.T) <= 4 && wx && C.m.b && mean(A.tail.map((t, q) => Math.abs(t - (C.tail[q] ?? t)))) <= 4, r = (A.ct / C.ct - 1) * 100, h = (A.hr / C.hr - 1) * 100, e = (A.mpb / C.mpb - 1) * 100;
    const why = rec ? `<b>${sg(r, 1)} % de vitesse, météo retirée</b>, avec un cardio ${Math.abs(A.hr - C.hr) < 2 ? 'identique' : A.hr > C.hr ? 'plus haut' : 'plus bas'}.` : !A.full ? 'Séance incomplète : l\'écart vient d\'abord des blocs interrompus ou ralentis.' : r > -1.5 ? 'Tu es au niveau de ta meilleure séance.' : `<b>D'où viennent les ${f(-r, 0)} % d'écart ?</b> ${Math.abs(h) >= 1 ? `Environ ${f(Math.abs(h), 1)} % viennent d'un cœur monté ${h < 0 ? 'moins' : 'plus'} haut, et ` : 'Pas du cardio, qui est le même : '}${f(Math.abs(e), 1)} % de la distance parcourue à chaque battement. ${e < -3 ? 'C\'est surtout l\'endurance de fond qui reste à reconstruire.' : ''}`;
    o += sec(rec ? 'Contre ton ancien meilleur' : 'Contre ton meilleur', `<p>${day(C.x.date)}${C.m?.T != null ? ` : ${f(C.m.T, 0)} °C, ${f(C.m.ws, 0)} km/h de vent${C.m.ws >= 3 ? ' de ' + cardinal(C.m.wd) : ''}` : ''}. ${near ? 'La météo était presque la même : les chiffres se comparent directement.' : C.m?.T != null && A.m?.T != null ? 'La météo était différente : regarde surtout la ligne « météo retirée ».' : ''}</p><h3>Minute par minute, au chrono (km/h, pente corrigée)</h3>${legend([[short(x.date), NOW], [short(C.x.date), BEST]])}${minutes(w, A, C)}${table(['', short(x.date), short(C.x.date), 'Écart'], cmpRows(A, C))}${box(why)}${sensor(A, C)}`);
  }
  // --- évolution
  const pts = all.map(q => ({ d: q.x.date, y: q.ct, lo: q.clo, hi: q.chi, raw: q.raw, full: q.full, q })), last3 = all.slice(Math.max(j, i - 2), i + 1).map(q => q.ct);
  o += sec(S ? `Depuis le ${day(S.x.date, y)} : ${sg(A.ct - S.ct, 1)} km/h` : 'Tous tes 4x4', `${legend([['4 blocs tenus', NOW, 'dot'], ['séance incomplète', NOW, 'ring'], ['au chrono', MUT, 'dash']])}${serie(w, pts, pts[i], 'niveau de tous les 4x4')}${small('Vitesse moyenne des blocs en km/h, météo retirée. La barre verticale montre la marge d\'erreur.')}${last3.length === 3 ? box(Math.max(...last3) - Math.min(...last3) <= 0.15 ? 'Tes trois dernières séances se valent. C\'est trop peu pour parler de plateau.' : last3[2] > last3[0] ? `Sur tes trois dernières séances, tu gagnes ${f(last3[2] - last3[0], 1)} km/h.` : `Sur tes trois dernières séances, tu perds ${f(last3[0] - last3[2], 1)} km/h.`) : ''}`);
  // --- cœur
  if (n >= 2) {
    const K = [A, B, C].filter((q, k, a) => q && a.indexOf(q) === k && q.b.length >= 2), walkDiff = C && !rec && C.walk >= 25 && A.walk < 15;
    o += sec('Cœur et récupération', `<h3>Ta fréquence cardiaque (bpm)</h3>${small('En gras : moyenne des deux dernières minutes de chaque bloc.')}${curve(w, x, 'hr', { band: A.b.map(b => [b.a, b.b]), labels: A.last.map(v => f(v, 0)) })}${table(['', ...K.map((q, k) => k && q === C ? 'Meilleur' : short(q.x.date))], [['Fin de bloc', ...K.map(q => f(mean(q.last), 0))], ['Après 1 min de récup', ...K.map(q => f(q.h60, 0))], ['Au départ du bloc suivant', ...K.map(q => f(q.h3, 0))], ['Marche au début de la récup', ...K.map(q => ms(q.walk))]])}${box(walkDiff ? `<b>Tu ne marches plus au début des récupérations.</b> Le jour de ton meilleur 4x4, tu marchais environ ${f(C.walk, 0)} s après chaque bloc. Ton cœur descendait donc plus vite.` : A.h3 != null && A.h3 > 0.8 * hrmax ? 'Tu repars avec un cœur encore haut : la récupération est trop courte ou trop rapide.' : 'Ton cœur redescend assez avant chaque nouveau bloc.')}${A.m && !A.m.strap ? small('Cardio mesuré au poignet : la montre n\'a pas vu la ceinture. Le poignet réagit avec quelques secondes de retard.') : ''}`);
  }
  // --- conseils
  const V = [], go = Math.min(A.c[0], A.ct + 0.15), lohi = `${f(hrmax * 0.9, 0)} à ${f(hrmax * 0.925, 0)} bpm`, med = median(D.athlete.rhr.slice(-15).map(r => r[1]));
  if (x.kind === '4x4try') V.push(['Monte l\'intensité', `Un 4x4 se court entre ${f(hrmax * 0.85, 0)} et ${f(hrmax * 0.95, 0)} bpm. Si tu n'y arrives pas, repose-toi un jour de plus et fais plutôt un footing facile.`]);
  else if (!A.full) V.push(['Tiens d\'abord les 4 blocs', `Pars à ${f(A.c[0] * 0.95, 1)} km/h au lieu de ${f(A.c[0], 1)}, et garde cette vitesse jusqu'au bout du 4e bloc.`]);
  else if (first >= 0.04) V.push([`Pars à ${f(go, 1)} km/h, pas à ${f(A.c[0], 1)}`, 'Par temps calme. Le but est que les 2e et 3e blocs ne baissent plus.']);
  else if (Math.min(...A.c) >= A.ct * 0.975) V.push([`Monte à ${f(A.ct + 0.15, 1)} km/h`, 'Tes blocs sont réguliers : tu peux viser un peu plus vite sur les quatre.']);
  else V.push([`Vise ${f(A.ct, 1)} km/h sur chaque bloc`, 'Par temps calme. La régularité d\'abord, la vitesse ensuite.']);
  if (A.full && A.t90 < 240) V.push(['Va chercher la fin de bloc', `Tu n'as passé que ${ms(A.t90)} au-dessus de 90 %. Vise ${lohi} sur les deux dernières minutes.`]);
  if (A.tail.some(t => t < -5)) V.push(['Face au vent, regarde ton cœur, pas ta vitesse', `Vise ${lohi} en fin de bloc : la vitesse baisse, l'effort reste le même.`]);
  if (C && !rec && C.walk >= 25 && A.walk < 15) V.push(['Marche 45 secondes au début de chaque récupération', 'Puis trottine, comme à ton meilleur niveau. Garde cette habitude si tes derniers blocs tiennent mieux.']);
  if (x.rhr && med && x.rhr >= med + 6) V.push(['Surveille ta fatigue', `Ta fréquence de repos (${f(x.rhr, 0)}) dépasse ta valeur habituelle (${f(med, 0)}). Garde un ou deux jours faciles.`]);
  V.push(L.jump ? ['N\'ajoute pas de kilomètres cette semaine', `Tu as couru ${L.t}. Laisse ton corps absorber avant de monter encore.`] : ['Entre deux 4x4, reste facile', 'Un ou deux footings sous 140 bpm, puis le prochain 4x4 dans environ une semaine.']);
  if (A.m && !A.m.strap) V.push(['Vérifie ta ceinture', 'Humidifie les électrodes et assure-toi que la montre l\'affiche avant de partir.']);
  o += sec('Pour ton prochain 4x4', steps(V.slice(0, 5)) + LIMITS);
  // --- tableau complet
  o += sec('Tous tes 4x4 et leur météo', table(['Date', 'Temp.', 'Vent', 'Chrono', 'Corrigé', 'Cardio'], all.slice().reverse().map(q => ({ cls: q === A ? 'now' : q === C ? 'top' : '', c: [short(q.x.date) + (q.full ? '' : ' *'), q.m?.T != null ? f(q.m.T, 0) + '°' : '–', q.m?.T != null ? `${f(q.m.ws, 0)} ${cardinal(q.m.wd).split('-').map(z => z[0].toUpperCase()).join('')}` : '–', f(q.raw), q.m?.T != null ? f(q.ct) : '–', f(q.hr, 0)] })), 'all') + small('Vitesses et vent en km/h. * Séance incomplète. En couleur : cette séance et ton meilleur 4x4.'));
  return { title: '4x4 du ' + day(x.date), html: o };
}

// ---------------------------------------------------------------- rapport zone 2
function rapport2(D, meteo, x, w, max) {
  const all = D.sessions.filter(s => s.kind === x.kind && s.stream && s.dur >= 1200).map(s => zone2(s, max)), i = all.findIndex(q => q.x === x), A = i >= 0 ? all[i] : zone2(x, max), y = x.date.slice(0, 4), m = meteo?.[x.id], before = i > 0 ? all.slice(0, i).filter(q => q.v135) : [], B = before.at(-1) || null, five = before.slice(-5), C = before.filter(q => days(q.x.date, x.date) <= 400).reduce((t, q) => !t || q.v135 > t.v135 ? q : t, null), L = loadNote(D, x), P = v => f(v * 100, 0) + ' %';
  const verdict = A.in >= 0.8 ? 'Zone 2 respectée.' : A.in >= 0.6 ? 'Zone 2 en bonne partie, avec des passages trop rapides.' : 'Trop intense pour de la zone 2.', sort = x.kind === 'trail' ? 'footings nature' : x.kind === 'steady' ? 'sorties soutenues' : 'footings', med5 = five.length >= 3 ? median(five.map(q => q.v135)) : null, cards = [];
  cards.push([P(A.in), `du temps sous ${max} bpm`, A.in >= 0.8 ? 'L\'objectif de 80 % est atteint.' : 'L\'objectif est d\'au moins 80 %.']);
  if (A.drift != null) cards.push([sg(A.drift, 0) + ' %', 'de dérive cardiaque', A.drift <= 5 ? 'Ton cœur est resté stable à allure égale : l\'effort était bien dosé.' : A.drift <= 8 ? 'Ton cœur monte un peu en seconde moitié pour la même allure.' : 'Ton cœur s\'emballe en seconde moitié pour la même allure.']);
  if (A.v135 && med5) { const d = (A.v135 / med5 - 1) * 100; cards.push([Math.abs(d) < 2 ? '≈ égal' : sg(d, 0) + ' %', `à tes ${five.length} derniers ${sort}`, Math.abs(d) < 2 ? 'À cardio égal, tu cours à la même vitesse.' : d > 0 ? 'À cardio égal, tu cours plus vite : tu progresses.' : 'À cardio égal, tu cours moins vite : fatigue, terrain ou chaleur.']); }
  let o = `<header><h1>${x.kind === 'trail' ? 'Footing nature' : 'Footing'} du ${day(x.date)}</h1><p class="sub">${esc(x.place || '')} · ${x.time.replace(':', ' h ')}${x.gain ? ` · ${f(x.gain, 0)} m de montée` : ''}</p><div class="big">${f(x.dist / 1000)} <small>km</small></div><p>en ${ms(x.dur)}, à ${pace(x.v)} par km (${f(x.v, 1)} km/h) et ${f(x.hr, 0)} bpm.<br><b>${verdict}</b></p>${cards.map(c => `<div class="cmp"><div><b>${c[0]}</b><span>${c[1]}</span></div><p>${c[2]}</p></div>`).join('')}</header>`;
  const names = ['125 ou moins', `126 à ${max}`, `${max + 1} à ${max + 10}`, `plus de ${max + 10}`], top = Math.max(...A.z);
  o += sec('Ton cœur pendant la sortie', `<h3>Fréquence cardiaque (bpm)</h3>${legend([['ton cœur', NOW], [`plafond zone 2 : ${max}`, BEST, 'dash']])}${curve(w, x, 'hr', { line: max })}<h3>Vitesse, pente corrigée (km/h)</h3>${curve(w, x, 'gap', { h: 130 })}<div class="bars"><h3>Temps passé par niveau de cardio</h3>${A.z.map((v, k) => `<div class="bar"><span>${names[k]}</span><div><i style="width:${(v / top * 100).toFixed(0)}%;background:${k < 2 ? BEST : NOW}"></i></div><b>${P(v)}</b></div>`).join('')}</div>${x.hrBad ? small('Le signal de la ceinture s\'est dégradé par moments : ces passages sont exclus.') : ''}${m && !m.strap ? small('Cardio mesuré au poignet.') : ''}`);
  if (A.h) o += sec('Première moitié, seconde moitié', table(['Après 10 min', '1re moitié', '2e moitié'], [['Vitesse (km/h)', f(A.h[0][0], 1), f(A.h[1][0], 1)], ['Cardio (bpm)', f(A.h[0][1], 0), f(A.h[1][1], 0)]]) + box(A.drift <= 5 ? '<b>Dérive faible.</b> C\'est le signe d\'une bonne endurance à cette allure.' : `<b>Dérive de ${f(A.drift, 0)} %.</b> ${m?.T >= 18 ? `Il faisait ${f(m.T, 0)} °C : la chaleur en explique une partie.` : 'Un départ trop rapide, la fatigue ou un manque d\'endurance en sont les causes habituelles.'}`) + (m?.T != null ? meteoTable(m) : ''));
  if (A.v135 && B) {
    const K = [B, ...(C && C !== B ? [C] : [])], pts = all.filter(q => q.v135).map(q => ({ d: q.x.date, y: q.v135, full: true, q }));
    o += sec(`Comparé à tes autres ${sort}`, table(['', short(x.date), ...K.map(q => q === C && q !== B ? 'Meilleur ' + short(q.x.date) : short(q.x.date))], [['Vitesse à 135 bpm (km/h)', f(A.v135), ...K.map(q => f(q.v135))], ['Cardio moyen (bpm)', f(x.hr, 0), ...K.map(q => f(q.x.hr, 0))], ['Temps sous le plafond', P(A.in), ...K.map(q => P(q.in))], ['Dérive', A.drift == null ? '–' : sg(A.drift, 0) + ' %', ...K.map(q => q.drift == null ? '–' : sg(q.drift, 0) + ' %')], ['Montée (m/km)', f(x.gainKm, 0), ...K.map(q => f(q.x.gainKm, 0))]]) + `<h3>Vitesse ramenée à 135 bpm (km/h)</h3>${serie(w, pts, pts.find(q => q.q === A), 'vitesse à 135 bpm')}` + small('Ta vitesse, pente corrigée, ramenée au même cardio pour comparer les sorties. Le sol (boue, sable, racines) n\'est pas corrigé.'));
  }
  const V = [];
  if (A.in < 0.8 && A.eff) V.push([`Ralentis vers ${f(A.eff * (max - 7), 1)} km/h`, `Soit ${pace(A.eff * (max - 7))} par km sur le plat. En montée, regarde ton cœur et marche s'il dépasse ${max}.`]);
  if (A.drift > 5) V.push(['Pars plus lentement', 'Garde les 10 premières minutes sous 130 bpm : ton cœur montera moins en fin de sortie.']);
  if (A.in >= 0.8 && (A.drift ?? 0) <= 5 && !L.jump) V.push(['Ajoute 5 à 10 minutes', 'L\'allure est bien dosée. Allonge la sortie avant de courir plus vite.']);
  V.push(L.jump ? ['N\'ajoute pas de kilomètres cette semaine', `Tu as couru ${L.t}.`] : ['Garde un seul 4x4 par semaine', `Le reste en facile. Ta charge : ${L.t}.`]);
  if (m && !m.strap) V.push(['Vérifie ta ceinture', 'Humidifie les électrodes et assure-toi que la montre l\'affiche avant de partir.']);
  o += sec('Pour la prochaine fois', steps(V.slice(0, 4)));
  return { title: `Footing du ${day(x.date)}`, html: o };
}

/** @returns {{title: string, html: string} | null} */
export function rapport(data, meteo, id, { w = 340, max = 140 } = {}) {
  const x = data.sessions.find(s => s.id === id); if (!x || !hasReport(x)) return null;
  const r = x.kind.startsWith('4x4') ? rapport4(data, meteo, x, w) : rapport2(data, meteo, x, w, max);
  r.html = `<article class="rp">${r.html.replace(/ (?=[:;?!%»](?:[\s<).,]|$))/g, '\u00a0').replace(/(\d) (km\/h|km|bpm|min|°C|h |s )/g, '$1\u00a0$2')}</article>`;
  return r;
}

export const CSS = `.rp{max-width:680px;margin:0 auto;font-size:15px;line-height:1.5}.rp section{padding:26px 0 0}.rp h1{font-size:30px;line-height:1.1;margin:4px 0 6px;letter-spacing:-.02em;text-wrap:balance}.rp h2{font-size:22px;line-height:1.15;margin:0 0 10px;letter-spacing:-.01em;text-wrap:balance}.rp h3{font-size:15px;line-height:1.3;margin:18px 0 6px}
.rp p{margin:0 0 10px}.rp .sub,.rp .m{color:var(--text2);font-size:13px;line-height:1.45}.rp .big{font-size:68px;line-height:1;font-weight:800;letter-spacing:-.03em;margin:18px 0 8px;font-variant-numeric:tabular-nums}.rp .big small{font-size:22px;letter-spacing:0;font-weight:600}
.rp .cmp{border-top:1px solid var(--line);padding:13px 0 11px;display:grid;grid-template-columns:118px 1fr;gap:16px}.rp .cmp b{display:block;font-size:24px;line-height:1.1}.rp .cmp span{font-size:12.5px;line-height:1.3;color:var(--text2);display:block;margin-top:3px}.rp .cmp p{margin:0}
.rp svg{display:block;width:100%;height:auto;overflow:visible}.rp text{font-size:12px;fill:var(--text2);font-family:inherit}.rp text.xs{font-size:11px}.rp text.bt{font-weight:800;fill:var(--text)}.rp text.halo{paint-order:stroke;stroke:var(--bg);stroke-width:4px;stroke-linejoin:round}.rp .ax{stroke:var(--line);fill:none}.rp .pt{stroke:var(--bg);stroke-width:2}
.rp .lg{display:flex;flex-wrap:wrap;gap:4px 16px;font-size:12.5px;margin:2px 0 6px;color:var(--text2)}.rp .lg i{display:inline-block;width:11px;height:11px;border-radius:3px;margin-right:6px;vertical-align:-1px}.rp .lg i.dot{border-radius:50%}.rp .lg i.ring{border-radius:50%;border:2px solid;background:none}.rp .lg i.dash{height:3px;vertical-align:3px;border-radius:0}
.rp table{border-collapse:collapse;width:100%;font-size:14px;font-variant-numeric:tabular-nums;margin:8px 0 12px}.rp th,.rp td{padding:7px 4px;text-align:right;border-bottom:1px solid var(--line);vertical-align:bottom}.rp th{font-weight:600;color:var(--text2);font-size:12.5px;line-height:1.2;text-transform:none;letter-spacing:0}.rp th:first-child,.rp td:first-child{text-align:left;padding-left:0}.rp td.s{font-weight:800}
.rp table.all{font-size:12.5px}.rp table.all td{padding:5px 3px}.rp table.all tr.now td,.rp table.all tr.top td{font-weight:800}.rp table.all tr.now td{background:color-mix(in srgb,var(--series-2) 20%,transparent)}.rp table.all tr.top td{background:color-mix(in srgb,var(--series-3) 20%,transparent)}
.rp .box{background:var(--card2);border-radius:12px;padding:12px 14px;margin:12px 0}.rp .box p{margin:0}.rp .box p+p{margin-top:8px}.rp .bar{display:grid;grid-template-columns:104px 1fr 48px;gap:10px;align-items:center;font-size:13px;margin:6px 0}.rp .bar i{display:block;height:16px;border-radius:0 4px 4px 0}.rp .bar b{text-align:right}
.rp .st{list-style:none;counter-reset:s;margin:4px 0 0;padding:0}.rp .st li{counter-increment:s;position:relative;padding:0 0 13px 38px}.rp .st li::before{content:counter(s);position:absolute;left:0;top:-3px;font-size:24px;font-weight:800;color:var(--series-2)}.rp .st b,.rp .st span{display:block}`;

/** Page autonome claire, format A4, pour l'enregistrement en PDF. */
export const printable = r => `<!DOCTYPE html><html lang="fr"><head><meta charset="utf-8"><title>${esc(r.title)}</title><style>@page{size:A4;margin:14mm 15mm}:root{--bg:#fff;--card:#fff;--card2:#eef4ef;--line:#d3ddd6;--text:#12261c;--text2:#4a6153;--muted:#8fa596;--series-1:#1c6fb8;--series-2:#e8590c;--series-3:#1a8f6b}*{box-sizing:border-box;-webkit-print-color-adjust:exact;print-color-adjust:exact}body{margin:0;color:var(--text);background:#fff;font-family:Roboto,"Segoe UI",sans-serif}${CSS}
.rp{max-width:none;font-size:14px}.rp section{padding-top:24px}.rp .lg{break-after:avoid}.rp table,.rp svg,.rp .box,.rp .cmp,.rp .bars,.rp li{break-inside:avoid}.rp h2,.rp h3{break-after:avoid}</style></head><body>${r.html}</body></html>`;
