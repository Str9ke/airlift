// Moteur d'analyse des sorties de course, sur le téléphone : transposition fidèle de scripts/garmin_running.py
// (mêmes règles, mêmes arrondis ; vérifiée sur tout l'historique par scripts/test_analyse.mjs).
// Fonctions pures : aucune lecture réseau, aucun affichage.

// ---------------------------------------------------------------- petits outils (comportement de Python)
/** round() de Python : au plus proche, exactement à mi-chemin -> chiffre pair. */
export function rnd(x, n = 0) {
  if (x == null || !isFinite(x)) return null;
  const p = 10 ** n, y = x * p;
  if (Math.abs(y % 1) === 0.5 && Number.isInteger(x * 2 ** (n + 1))) return 2 * Math.round(y / 2) / p + 0;
  return +x.toFixed(n) + 0;
}
export const r1 = (x, n = 1) => x == null ? null : rnd(x, n);
/** Somme compensée (Neumaier), comme sum() de Python. */
function sum(a) {
  let s = 0, c = 0;
  for (const x of a) { const t = s + x; c += Math.abs(s) >= Math.abs(x) ? (s - t) + x : (x - t) + s; s = t; }
  return s + c;
}
export const mean = a => { a = a.filter(x => x != null); return a.length ? sum(a) / a.length : null; };
export const median = a => { a = a.slice().sort((x, y) => x - y); const m = a.length >> 1; return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2; };
const maxOf = (a, d = 0) => { let m = null; for (const x of a) if (x != null && (m === null || x > m)) m = x; return m === null ? d : m; };
const fr = (x, d = 1) => x == null ? '–' : rnd(x, d).toFixed(d).replace('.', ',');
const frdate = iso => { const [y, m, d] = iso.split('-'); return `${+d}/${+m}/${y}`; };
const fmtT = sec => { sec = rnd(sec); return `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`; };

// ---------------------------------------------------------------- flux seconde par seconde
const KEYS = ['hr', 'v', 'gap', 'ele', 'pw', 'cad', 'pc', 'resp'];
export function streamOf(raw) {
  const det = raw.details || {};
  if (!det.metricDescriptors?.length) return null;
  const ix = {}; for (const m of det.metricDescriptors) ix[m.key] = m.metricsIndex;
  const rows = det.activityDetailMetrics || [];
  const col = k => rows.map(r => { const i = ix[k]; return i != null && i < r.metrics.length ? r.metrics[i] ?? null : null; });
  const s = {
    ts: col('directTimestamp').map(x => x ? x / 1000 : null), d: col('sumDistance'), hr: col('directHeartRate'), v: col('directSpeed'),
    gap: col('directGradeAdjustedSpeed'), ele: col('directElevation'), pw: col('directPower'),
    cad: 'directDoubleCadence' in ix ? col('directDoubleCadence') : col('directRunCadence'), pc: col('directPerformanceCondition'),
    resp: col('directRespirationRate'), lat: col('directLatitude'), lon: col('directLongitude'),
  };
  const keep = s.ts.map((t, i) => t ? i : -1).filter(i => i >= 0);
  for (const k in s) s[k] = keep.map(i => s[k][i]);
  return s;
}
function ffill(a) {
  let last = null; const out = a.map(x => { if (x != null) last = x; return last; });
  const first = a.find(x => x != null) ?? null;
  return out.map(x => x === null ? first : x);
}
function mergeStreams(parts) {
  const t0 = parts[0].ts[0], out = { t: [], d: [] }; for (const k of KEYS) out[k] = [];
  let off = 0;
  for (const p of parts) {
    const d = ffill(p.d);
    for (let i = 0; i < p.ts.length; i++) { out.t.push(p.ts[i] - t0); out.d.push(off + (d[i] || 0)); for (const k of KEYS) out[k].push(p[k][i]); }
    off += d.length ? d.at(-1) || 0 : 0;
  }
  for (const k of ['hr', 'ele']) out[k] = ffill(out[k]);
  for (const k of ['v', 'gap']) out[k] = out[k].map(x => x ?? 0);
  // au-delà de 23 km/h ce n'est plus de la course (montre restée allumée en voiture…)
  for (let i = 0; i < out.v.length; i++) if (out.v[i] > 6.4 || out.gap[i] > 6.4) out.v[i] = out.gap[i] = 0;
  return out;
}
function resample(s) {
  const t = s.t, ks = Object.keys(s).filter(k => k !== 't'); if (!t.length) return s;
  const n = Math.floor(t.at(-1)) + 1, out = { t: [] }; for (const k of ks) out[k] = [];
  for (let i = 0, j = 0; i < n; i++) {
    while (j + 1 < t.length && t[j + 1] <= i) j++;
    out.t.push(i); for (const k of ks) out[k].push(s[k][j]);
    if (j < t.length - 1 && t[j + 1] - t[j] > 10) out.v[i] = out.gap[i] = 0; // montre en pause
  }
  return out;
}
export function rolling(a, w) {
  const n = a.length, c = [0], h = w >> 1; if (!n) return [];
  for (const x of a) c.push(c.at(-1) + (x || 0));
  return a.map((_, i) => { const hi = Math.min(n, i + h + 1), lo = Math.max(0, i - h); return (c[hi] - c[lo]) / (hi - lo); });
}
export function rollingHr(a, w) {
  const n = a.length, c = [0], k = [0], h = w >> 1;
  for (const x of a) { c.push(c.at(-1) + (x || 0)); k.push(k.at(-1) + (x ? 1 : 0)); }
  return a.map((_, i) => { const lo = Math.max(0, i - h), hi = Math.min(n, i + h + 1), m = k[hi] - k[lo]; return m && m >= 0.6 * (hi - lo) ? (c[hi] - c[lo]) / m : null; });
}

// ---------------------------------------------------------------- fiabilité du cardio (ceinture)
function solve(A, b) {
  const n = b.length, M = A.map((r, i) => [...r, b[i]]);
  for (let i = 0; i < n; i++) {
    let p = i; for (let k = i + 1; k < n; k++) if (Math.abs(M[k][i]) > Math.abs(M[p][i])) p = k;
    [M[i], M[p]] = [M[p], M[i]];
    if (Math.abs(M[i][i]) < 1e-9) return null;
    for (let k = 0; k < n; k++) if (k !== i) { const f = M[k][i] / M[i][i]; M[k] = M[k].map((x, j) => x - f * M[i][j]); }
  }
  return M.map((r, i) => r[n] / r[i]);
}
function runsOf(flags, start = 0) {
  const out = []; let a = null;
  for (let i = start; i <= flags.length; i++) {
    const on = i < flags.length && flags[i];
    if (on && a === null) a = i;
    if (!on && a !== null) { out.push([a, i]); a = null; }
  }
  return out;
}
/** Passages où la ceinture lit trop haut : [[début, fin, écart en bpm]]. Impossible sans ceinture (pas de respiration). */
function badHr(s) {
  const n = s.hr.length, resp = s.resp || [];
  if (n < 900 || s.hr[0] == null || !resp.some(x => x)) return [];
  const src = s.pw.filter(x => x).length > n * 0.5 ? s.pw.map(x => x || 0) : s.gap.map(x => x * 100);
  const eff = []; let v = src[0]; for (const x of src) { v += (x - v) / 40; eff.push(v); }
  const ok = []; let last = -99; for (let i = 0; i < n; i++) { if (!resp[i]) last = i; ok.push(i - last > 45); }
  const fit = []; for (let i = 240; i < n; i++) if (ok[i]) fit.push(i);
  if (fit.length < 480) return [];
  const X = fit.map(i => [1, eff[i] / 100, i / 3600]);
  const A = [0, 1, 2].map(j => [0, 1, 2].map(k => sum(X.map(r => r[j] * r[k])) + (j === 2 && k === 2 ? 1e-3 * X.length : 0)));
  const c = solve(A, [0, 1, 2].map(j => sum(X.map((r, i) => r[j] * s.hr[fit[i]]))));
  if (!c || !(c[1] >= -5 && c[1] <= 40)) return [];
  const res = s.hr.map((h, i) => h - (c[0] + c[1] * eff[i] / 100 + c[2] * i / 3600));
  const r60 = rolling(res.map(x => x + 500), 60).map(x => x - 500);
  const spans = [];
  for (const [a, b] of runsOf(resp.map(x => !x), 60)) {
    if (b - a < 30) continue;
    if (spans.length && a - spans.at(-1)[1] < 60) spans.at(-1)[1] = b; else spans.push([a, b]);
  }
  const out = [];
  for (const [a, b] of spans) {
    const av = [], ap = [];
    for (let i = Math.max(0, a - 120); i < a; i++) if (ok[i]) av.push(res[i]);
    for (let i = b; i < Math.min(n, b + 180); i++) if (ok[i]) ap.push(res[i]);
    const ref = mean([...av.slice(-60), ...ap.slice(0, 60)]) || 0;
    const fl = []; for (let i = a; i < b; i++) fl.push(r60[i] - ref >= 5);
    let parts = runsOf(fl).map(([x, y]) => [x + a, y + a]).filter(([x, y]) => y - x >= 40 && maxOf(r60.slice(x, y)) - ref >= 10);
    if (!parts.length) continue;
    if (parts.reduce((q, [x, y]) => q + y - x, 0) >= 0.4 * (b - a)) {
      let e = b; while (e < n && e - b < 60 && res[e] - ref > 5) e++;
      parts = [[a, e]];
    } else parts = parts.map(([x, y]) => [Math.max(a, x - 15), Math.min(b, y + 15)]);
    for (const [x, y] of parts) out.push([x, y, mean(res.slice(x, y)) - ref]);
  }
  return out;
}
export function prepare(group) {
  const s = resample(mergeStreams(group.map(x => x.s)));
  s.hrRaw = s.hr; s.bad = badHr(s);
  if (s.bad.length) { s.hr = s.hrRaw.slice(); for (const [a, b] of s.bad) for (let i = a; i < b; i++) s.hr[i] = null; }
  return s;
}

// ---------------------------------------------------------------- statistiques d'un segment
function segStats(s, a, b, ctx) {
  if (b - a < 5) return null;
  const hr = s.hr.slice(a, b), dist = s.d[b - 1] - s.d[a], dur = b - a, hasEle = s.ele.length && s.ele[0] != null;
  const ele = hasEle ? rolling(s.ele, 15).slice(a, b) : [];
  const dif = f => ele.length ? sum(ele.slice(1).map((x, i) => Math.max(0, f * (x - ele[i])))) : null;
  const gain = dif(1), loss = dif(-1), gap = mean(s.gap.slice(a, b)), v = dur ? dist / dur : 0, some = hr.some(x => x);
  const out = {
    a, b, dur, dist: rnd(dist), v: r1(v * 3.6, 2), gap: r1((gap || 0) * 3.6, 2), hr: r1(mean(hr), 0), hrMax: some ? maxOf(hr) : null,
    hrEnd: r1(mean(hr.slice(-60)), 0), hrStart: hr[0], hrOk: rnd(hr.filter(x => x).length / hr.length, 2),
    pw: r1(mean(s.pw.slice(a, b).filter(x => x)), 0), cad: r1(mean(s.cad.slice(a, b).filter(x => x)), 0),
    gain: r1(gain, 0), loss: r1(loss, 0), net: r1(ele.length ? ele.at(-1) - ele[0] : null, 1),
  };
  out.grade = out.net != null && dist > 50 ? r1(out.net / dist * 100, 1) : null;
  out.mins = [];
  for (let k = a; k < b; k += 60) {
    const e = Math.min(b, k + 60); if (e - k < 30) break;
    out.mins.push({ gap: r1(mean(s.gap.slice(k, e)) * 3.6, 2), v: r1((s.d[e - 1] - s.d[k]) / (e - k) * 3.6, 2), hr: r1(mean(s.hr.slice(k, e)), 0),
      ele: r1(ele.length ? ele[e - 1 - a] - ele[k - a] : null, 1) });
  }
  out.t90 = hr.filter(x => x && x >= 0.9 * ctx.hrmax).length; out.t85 = hr.filter(x => x && x >= 0.85 * ctx.hrmax).length;
  return out;
}
function vo2From(gapKmh, hr, rhr, hrmax) {
  if (!gapKmh || !hr || !rhr) return null;
  const hrr = (hr - rhr) / (hrmax - rhr); if (hrr < 0.65 || hrr > 1) return null;
  return 3.5 + (3.5 + 0.2 * gapKmh * 1000 / 60 - 3.5) / hrr;
}
function bestWindow(s, w) {
  const n = s.gap.length; if (n < w) return null;
  const c = [0]; for (const x of s.gap) c.push(c.at(-1) + x);
  let best = -1, bi = 0; for (let i = 0; i <= n - w; i++) { const m = c[i + w] - c[i]; if (m > best) { best = m; bi = i; } }
  return { w, gap: r1(best / w * 3.6, 2), hr: r1(mean(s.hr.slice(bi, bi + w)), 0), a: bi, dist: rnd(s.d[bi + w - 1] - s.d[bi]) };
}
function speedAtHr(s, target = 150) {
  const xs = [], ys = [], g = rolling(s.gap, 60), h = rollingHr(s.hr, 60);
  for (let i = 300; i < g.length; i += 30) if (g[i] > 1.4 && h[i] && h[i] >= 115 && h[i] <= 175) { xs.push(h[i]); ys.push(g[i]); }
  const mx = xs.length ? sum(xs) / xs.length : 0, my = ys.length ? sum(ys) / ys.length : 0;
  if (xs.length < 8 || maxOf(xs) - Math.min(...xs) < 6)
    return xs.length >= 8 && Math.abs(mx - target) < 8 ? r1(my * 3.6 * (1 + 0.012 * (target - mx)), 2) : null;
  const slope = sum(xs.map((x, i) => (x - mx) * (ys[i] - my))) / sum(xs.map(x => (x - mx) ** 2));
  if (slope <= 0) return r1(my * 3.6 * (1 + 0.012 * (target - mx)), 2);
  if (!(Math.min(...xs) - 10 <= target && target <= maxOf(xs) + 10)) return null;
  return r1((my + slope * (target - mx)) * 3.6, 2);
}

// ---------------------------------------------------------------- détection des blocs d'effort
function lapBounds(laps, n, offset) {
  const out = [];
  for (const l of laps) {
    const st = Date.parse(String(l.startTimeGMT || '').replace('Z', '') + 'Z') / 1000; if (!isFinite(st)) continue;
    const a = rnd(st - offset), b = a + rnd(l.elapsedDuration || l.duration || 0);
    out.push({ a: Math.max(0, a), b: Math.min(n, b), type: l.intensityType, dur: rnd(l.duration || 0), step: l.wktStepIndex ?? null });
  }
  return out.filter(x => x.b - x.a > 3);
}
function detectBlocks(s, laps) {
  const g30 = rolling(s.gap, 30), moving = g30.filter(x => x > 1.2), seg = l => mean(s.gap.slice(l.a, l.b));
  let easy = moving.length ? median(moving) : 2.5;
  const ref = laps.filter(l => ['WARMUP', 'COOLDOWN'].includes(l.type) && l.b - l.a > 60).map(seg);
  const easyRef = () => ref.length ? median(ref.filter(x => x)) || easy : easy;
  const nAct = laps.filter(l => l.type === 'ACTIVE').length;
  for (const l of laps) if (l.type === 'REST') l.type = 'RECOVERY';
  const nRec = laps.filter(l => l.type === 'RECOVERY').length;
  const prog = laps.filter(l => l.type === 'ACTIVE' && l.step != null && l.b - l.a >= 30);
  if (prog.length >= 3 && nRec === 0) { // effort continu programmé (tours sans récupération) -> un seul bloc
    const { a, step } = prog[0]; let b = prog[0].b;
    for (const l of prog.slice(1)) if (l.a - b <= 10 && l.step === step) b = l.b;
    return { blocks: [[a, b]], planned: { n: 1, work: b - a, rest: 0, swapped: false, continuous: true }, easy: easyRef() };
  }
  const wl = laps.filter(l => ['ACTIVE', 'RECOVERY'].includes(l.type) && l.dur >= 120 && l.dur <= 330);
  if (nAct >= 2 && nRec >= 2 && wl.length >= 4) { // séance programmée : l'effort est le groupe le plus rapide
    const act = wl.filter(l => l.type === 'ACTIVE'), rec = wl.filter(l => l.type === 'RECOVERY');
    const sp = L => L.length ? sum(L.map(l => seg(l) || 0)) / L.length : 0;
    const swapped = sp(rec) > sp(act) * 1.05, [work, rest] = swapped ? [rec, act] : [act, rec];
    return { blocks: work.map(l => [l.a, l.b]), easy: easyRef(),
      planned: { n: work.length, work: rnd(median(work.map(l => l.dur))), rest: rest.length ? rnd(median(rest.map(l => l.dur))) : 0, swapped } };
  }
  const thr = easy * 1.15, n = g30.length, blocks = []; // sortie libre : accélérations nettes d'au moins 75 s
  for (let i = 0; i < n;) {
    if (g30[i] >= thr) {
      let j = i; while (j < n && (g30[j] >= thr * 0.94 || (j + 15 < n && maxOf(g30.slice(j, j + 15)) >= thr))) j++;
      if (j - i >= 75) blocks.push([i, j]);
      i = j + 1;
    } else i++;
  }
  return { blocks, planned: null, easy };
}
function judgeBlock(st, ref, ctx, easy, s) {
  const mins = st.mins, g15 = rolling(s.gap.slice(st.a, st.b), 15), target = ref ? Math.max(easy * 1.12, ref * 0.9) : easy * 1.12;
  let dropAt = null, run = 0;
  for (let k = 0; k < g15.length; k++) { if (g15[k] < easy * 1.04) { if (++run >= 25) { dropAt = k - 24; break; } } else run = 0; }
  const sustained = g15.filter(g => g >= target * 0.97).length;
  const intense = (st.gap || 0) / 3.6 >= easy * 1.1 && (st.hrOk < 0.5 || (st.hrMax || 0) >= 0.85 * ctx.hrmax);
  const status = !intense ? 'soft' : dropAt !== null && dropAt < st.dur - 20 ? 'cracked'
    : mins.length >= 3 && mins.at(-1).gap && mins[0].gap && mins.at(-1).gap < mins[0].gap * 0.88 ? 'faded' : 'held';
  return { status, dropAt, sustained, target: r1(target * 3.6, 2) };
}

// ---------------------------------------------------------------- séances
export const RUN_TYPES = ['running', 'trail_running', 'treadmill_running', 'track_running'];
const spanOf = x => x.s.ts.at(-1) - x.s.ts[0], withHr = x => x.s.hr.filter(h => h).length >= x.s.ts.length / 2 ? 1 : 0;
/** Même sortie enregistrée deux fois (montre + téléphone, import) : les horaires se recouvrent. On garde la plus complète. */
function dropTwins(acts) {
  const out = [];
  for (const x of acts) {
    const i = out.findIndex(y => Math.min(x.s.ts.at(-1), y.s.ts.at(-1)) - Math.max(x.s.ts[0], y.s.ts[0]) > 0.5 * Math.min(spanOf(x), spanOf(y)));
    if (i < 0) { out.push(x); continue; }
    const y = out[i], better = withHr(x) - withHr(y) || spanOf(x) - spanOf(y), [k, d] = better > 0 ? [x, y] : [y, x];
    k.ids = [...k.ids, ...d.ids]; out[i] = k;
  }
  return out.sort((x, y) => x.s.ts[0] - y.s.ts[0]);
}
/** Activités brutes -> groupes (même jour, moins de 25 min entre deux enregistrements = une seule séance). */
export function groupRuns(raws) {
  const acts = dropTwins(raws.map(raw => ({ a: raw.summary, s: streamOf(raw), laps: raw.splits?.lapDTOs || [], ids: [String(raw.summary.activityId)] })).filter(x => x.s && x.s.ts.length >= 10)
    .sort((x, y) => x.s.ts[0] - y.s.ts[0]));
  const groups = [];
  for (const x of acts) {
    const prev = groups.at(-1)?.at(-1);
    if (prev) { const gap = x.s.ts[0] - prev.s.ts.at(-1); if (x.a.startTimeLocal.slice(0, 10) === prev.a.startTimeLocal.slice(0, 10) && gap >= 0 && gap < 1500) { groups.at(-1).push(x); continue; } }
    groups.push([x]);
  }
  return groups;
}
/** FC max : plus haute moyenne sur 10 s (écarte les pics parasites). */
export function hrMaxOf(groups) {
  let m = 0;
  for (const g of groups) for (const x of g) {
    const h = ffill(x.s.hr);
    if (h.length && h[0] != null && maxOf(rolling(h, 10)) > m) m = Math.max(m, maxOf(rollingHr(prepare([x]).hr, 10)));
  }
  return rnd(m);
}

export function analyseSession(group, ctx) {
  const a0 = group[0].a, day = a0.startTimeLocal.slice(0, 10), s = prepare(group), t0 = group[0].s.ts[0];
  const laps = group.flatMap(x => lapBounds(x.laps, s.t.length, t0));
  const rhr = ctx.rhr[day] || ctx.rhrDefault, hrmax = ctx.hrmax, whole = segStats(s, 0, s.t.length, ctx);
  const { blocks, planned, easy } = detectBlocks(s, laps);
  let bst = blocks.map(([a, b]) => segStats(s, a, b, ctx)).filter(Boolean);
  for (const st of bst) {
    Object.assign(st, judgeBlock(st, bst[0].gap / 3.6, ctx, easy, s));
    const m = st.mins, L = m.at(-1), g = st.gap || 0;
    st.hrGlitch = !!(m.length >= 2 && m.every(x => x.gap && x.gap >= 0.8 * g) && st.hrMax && L.hr && L.hr < st.hrMax - 15 && L.gap && L.gap >= 0.95 * g);
    st.vo2 = st.hrGlitch || ['cracked', 'soft'].includes(st.status) || st.dur < 180 || st.hrOk < 0.8 ? null
      : r1(vo2From(m.length ? mean(m.slice(-2).map(x => x.gap)) : st.gap, st.hrEnd, rhr, hrmax), 1);
  }
  for (let i = 0; i < bst.length - 1; i++) {
    const a = bst[i].b, b = bst[i + 1].a;
    if (b - a > 20) {
      const hr = s.hr.slice(a, b), h0 = mean(hr.slice(0, 5)), h1 = mean(hr.slice(55, 65));
      bst[i].rec = { dur: b - a, hrEnd: r1(mean(hr.slice(-15)), 0), drop60: hr.length > 65 && h0 && h1 ? r1(h0 - h1, 0) : null, gap: r1(mean(s.gap.slice(a, b)) * 3.6, 2) };
    }
  }
  const distKm = whole.dist / 1000, gainKm = (whole.gain || 0) / Math.max(distKm, 0.1), bw = {};
  for (const w of [60, 240, 600, 1200, 1800]) bw[w] = bestWindow(s, w);
  // ---- type de séance
  const four = bst.filter(b => b.dur >= 200 && b.dur <= 280), hard4 = four.filter(b => b.status !== 'soft'), hard = bst.filter(b => b.status !== 'soft');
  const free4 = !planned && four.length >= 3 && four.slice(1).every((b, i) => { const g = b.a - four[i].b; return g >= 100 && g <= 300; });
  let kind = 'easy', label = 'Footing'; const notes = [], SWAP = 'Tours effort/récupération inversés sur la montre : effort reconnu à la vitesse.';
  if (whole.v < 5.5) [kind, label] = ['walk', 'Marche / rando'];
  else if (distKm < 1.6 && whole.dur < 600 && group.length === 1) [kind, label] = ['short', 'Sortie courte'];
  else if (planned?.continuous && planned.work >= 600 && planned.work <= 1900) {
    const b = bst[0], min = rnd((b ? b.dur : 0) / 60);
    if (b && b.dropAt !== null && b.dropAt < b.dur - 20) { [kind, label] = ['thresholdpart', `Seuil ${min} min — lâché à ${fmtT(b.dropAt)}`]; b.status = 'cracked'; }
    else [kind, label] = ['threshold', `Seuil / test ${min} min`];
  } else if (planned && planned.work >= 120 && planned.work < 200) {
    [kind, label] = hard.length ? ['intervals', `Intervalles ${planned.n} × ${Math.floor(planned.work / 60)} min`] : ['4x4try', 'Intervalles prévus, intensité non atteinte'];
    if (planned.swapped) notes.push(SWAP);
  } else if ((planned && planned.work >= 200 && planned.work <= 280) || free4) {
    const held = hard4.filter(b => ['held', 'faded'].includes(b.status)), libre = planned ? '' : ' (libre)';
    [kind, label] = !hard4.length ? ['4x4try', '4x4 prévu, intensité non atteinte'] : held.length >= 4 && hard4.length >= 4 ? ['4x4', '4x4 norvégien' + libre] : ['4x4part', `4x4 incomplet (${held.length}/4 tenus)` + libre];
    if (planned?.swapped) notes.push(SWAP);
    if (free4) { bst = four; notes.push('4x4 couru sans programme montre : intervalles reconnus à la vitesse et au cardio (début/fin à ±10 s près).'); }
  } else {
    const b20 = bw[1200];
    if (b20 && b20.hr && b20.hr >= 0.86 * hrmax && b20.gap / 3.6 >= easy * 1.05 && distKm < 9) [kind, label] = ['threshold', 'Seuil (20 min)'];
    else if (hard.filter(b => b.hrMax && b.hrMax >= 0.82 * hrmax).length >= 2) [kind, label] = ['fartlek', 'Fartlek / accélérations'];
    else if (whole.hr && whole.hr >= 0.85 * hrmax && whole.dur >= 1500) [kind, label] = ['tempo', 'Tempo (allure soutenue)'];
    else if (whole.hr && whole.hr >= 0.83 * hrmax && whole.dur >= 1500) [kind, label] = ['steady', 'Endurance active'];
    else if (gainKm >= 5) [kind, label] = ['trail', 'Footing nature (vallonné)'];
    if (['easy', 'trail', 'steady', 'tempo'].includes(kind)) bst = bst.filter(b => b.status !== 'soft');
  }
  bst.forEach((b, i) => { if (b.hrGlitch) notes.push(`Bloc ${i + 1} : le cardio chute en fin de bloc (${fr(b.hrMax, 0)} → ${fr(b.mins.at(-1).hr, 0)} bpm) alors que la vitesse tient : capteur décroché, cardio de ce passage ignoré.`); });
  let hrBad = null;
  if (s.bad.length) {
    const tot = s.bad.reduce((q, [a, b]) => q + b - a, 0), bias = s.bad.reduce((q, [a, b, d]) => q + (b - a) * d, 0) / tot;
    hrBad = { spans: s.bad.map(([a, b]) => [a, b]), dur: tot, pct: rnd(tot / whole.dur * 100), bias: r1(bias, 0), hrWatch: r1(mean(s.hrRaw), 0), hrMaxWatch: maxOf(s.hrRaw) };
  }
  let vo2s = bst.filter(b => b.vo2 && b.status !== 'soft').map(b => b.vo2);
  if (!vo2s.length && ['threshold', 'tempo', 'steady'].includes(kind) && bw[1200]) { const v = vo2From(bw[1200].gap, bw[1200].hr, rhr, hrmax); if (v) vo2s = [v]; }
  const best = {}; for (const w in bw) if (bw[w]) best[w] = bw[w];
  const sess = {
    id: String(a0.activityId), date: day, time: a0.startTimeLocal.slice(11, 16), name: a0.activityName || '', place: a0.locationName ?? null, kind, label, parts: group.length, ids: group.flatMap(x => x.ids),
    dist: whole.dist, dur: whole.dur, v: whole.v, gap: whole.gap, hr: whole.hr, hrMax: whole.hrMax, gain: whole.gain, loss: whole.loss, gainKm: r1(gainKm, 1), pw: whole.pw, cad: whole.cad,
    t85: whole.t85, t90: whole.t90, rhr, easy: r1(easy * 3.6, 2), teAer: r1(a0.aerobicTrainingEffect), teAn: r1(a0.anaerobicTrainingEffect), garminVo2: a0.vO2MaxValue ?? null,
    load: r1(sum(group.map(x => x.a.activityTrainingLoad || 0)), 0), v150: speedAtHr(s, 150), vo2: vo2s.length ? r1(median(vo2s), 1) : null, best, planned, blocks: bst, notes,
  };
  if (hrBad) sess.hrBad = hrBad;
  if (kind !== 'short') {
    const st = ['easy', 'trail', 'walk', 'steady'].includes(kind) ? 15 : 5, pick = a => a.filter((_, i) => i % st === 0);
    sess.stream = { t: pick(s.t), hr: pick(rolling(s.hrRaw, 5)).map(x => r1(x, 0)), gap: pick(rolling(s.gap, 15)).map(x => r1(x * 3.6, 1)),
      ele: s.ele.length && s.ele[0] != null ? pick(rolling(s.ele, 15)).map(x => r1(x, 1)) : [] };
  }
  return sess;
}

// ---------------------------------------------------------------- comparaisons et verdicts
const FOURS = ['4x4', '4x4part', '4x4try'];
const four4 = x => x.blocks.filter(b => b.dur >= 200 && b.dur <= 280).slice(0, 4);
/** Phrases ajoutées par verdict() : retirées avant chaque nouvelle comparaison (le meilleur 4x4 a pu changer). */
const VERDICT = /^(Structure 4x4 lancée|Intervalle \d+ :|Le plus gros fléchissement|Temps au-dessus de 90 %|Niveau :)/;

export function compare(sessions, ctx) {
  const fours = sessions.filter(x => FOURS.includes(x.kind)); let best = null;
  for (const x of fours) {
    x.notes = x.notes.filter(n => !VERDICT.test(n));
    const bs = four4(x); x.score = bs.length ? r1(sum(bs.map(b => b.gap)) / bs.length, 2) : null; x.scoreHr = r1(mean(bs.map(b => b.hr)), 0);
    if (x.kind === '4x4' && (!best || (x.score || 0) > (best.score || 0))) best = x;
  }
  for (const x of fours) { if (best && x.score) x.pctBest = r1(x.score / best.score * 100, 0); verdict(x, best, ctx); }
  const recs = {};
  for (const w of ['60', '240', '600', '1200', '1800']) for (const x of sessions)
    if (x.best[w] && x.kind !== 'walk' && (!recs[w] || x.best[w].gap > recs[w].gap)) recs[w] = { gap: x.best[w].gap, hr: x.best[w].hr, date: x.date, id: x.id };
  return { best, recs };
}
function verdict(x, best, ctx) {
  const out = x.notes, bs = four4(x), hrmax = ctx.hrmax; if (!bs.length) return;
  if (x.kind === '4x4try') out.push(`Structure 4x4 lancée mais aucun intervalle à haute intensité : cardio moyen ${fr(x.scoreHr, 0)} bpm (${rnd((x.scoreHr || 0) / hrmax * 100)} % de la FC max) pour ${fr(x.score)} km/h. Séance d'endurance de fait.`);
  else bs.forEach((b, i) => {
    const n = i + 1, m = b.mins;
    if (b.status === 'cracked') out.push(`Intervalle ${n} : lâché à ${fmtT(b.dropAt)} (vitesse retombée à l'allure facile), ${fmtT(b.sustained)} tenus à l'allure visée.`);
    else if (b.status === 'faded') out.push(`Intervalle ${n} : terminé mais en baisse (${fr(m[0].gap)} → ${fr(m.at(-1).gap)} km/h de la 1re à la dernière minute).`);
    else if (b.status === 'soft') out.push(`Intervalle ${n} : pas à haute intensité (${fr(b.gap)} km/h, max ${fr(b.hrMax, 0)} bpm).`);
    if (b.grade != null && Math.abs(b.grade) >= 1.5) out.push(`Intervalle ${n} : ${b.grade > 0 ? 'en montée' : 'en descente'} (${b.grade > 0 ? '+' : ''}${fr(b.grade)} %, ${fr(b.gain, 0)} m D+) : la vitesse corrigée de la pente en tient compte.`);
  });
  if (bs.length >= 2) {
    const g = bs.map(b => b.gap), lo = Math.min(...g.slice(1)), drop = (g[0] - lo) / g[0] * 100, k = g.indexOf(lo) + 1;
    if (drop >= 8) out.push(`Le plus gros fléchissement est à l'intervalle ${k} : ${fr(g[k - 1])} km/h contre ${fr(g[0])} au 1er (−${rnd(drop)} %).`);
  }
  const t90 = bs.reduce((q, b) => q + b.t90, 0);
  out.push(`Temps au-dessus de 90 % de la FC max (${rnd(0.9 * hrmax)} bpm) : ${fmtT(t90)} sur les intervalles` + (t90 < 240 ? " — la cible du 4x4 est d'y passer l'essentiel des 3e et 4e minutes." : '.'));
  if (best && x !== best && x.pctBest) {
    const dh = (x.scoreHr || 0) - (best.scoreHr || 0);
    out.push(`Niveau : ${rnd(x.pctBest)} % de ton meilleur 4x4 (${frdate(best.date)}, ${fr(best.score)} km/h de moyenne, ${fr(best.scoreHr, 0)} bpm)` + (dh <= -4 && x.scoreHr ? `, avec un cardio moyen plus bas de ${rnd(-dh)} bpm sur les intervalles.` : '.'));
  }
}
export function summary(sessions, best, recs, today = new Date()) {
  const lim = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 42, 12).toISOString().slice(0, 10);
  const recent = sessions.filter(x => x.date >= lim), of = k => sessions.filter(x => x[k]).map(x => [x.date, x[k]]);
  const v150 = of('v150'), vo2 = of('vo2'), g = of('garminVo2'), top = a => a.reduce((m, y) => !m || y[1] > m[1] ? y : m, null);
  return {
    nRuns: sessions.length, nRecent: recent.length, kmRecent: r1(recent.reduce((q, x) => q + x.dist, 0) / 1000, 1),
    v150Now: v150.length >= 2 ? r1(median(v150.slice(-4).map(y => y[1])), 2) : null, v150Peak: top(v150)?.[1] ?? null, v150PeakDate: top(v150)?.[0] ?? null,
    vo2Now: vo2.length ? r1(median(vo2.slice(-3).map(y => y[1])), 1) : null, vo2Peak: top(vo2)?.[1] ?? null,
    garminVo2Now: g.at(-1)?.[1] ?? null, garminVo2Peak: top(g)?.[1] ?? null, best4x4: best ? best.id : null, records: recs,
  };
}

/** Ajoute à l'analyse existante toutes les séances des jours donnés (réanalysées en entier) et refait les comparaisons. */
export function integrate(data, raws, rhrNew = {}) {
  const D = structuredClone(data), A = D.athlete, groups = groupRuns(raws);
  const rhr = Object.fromEntries(A.rhr); for (const k in rhrNew) if (rhrNew[k] >= 30 && rhrNew[k] <= 100) rhr[k] = rhrNew[k];
  A.rhr = Object.entries(rhr).sort((a, b) => a[0] < b[0] ? -1 : 1); A.hrmax = Math.max(A.hrmax, hrMaxOf(groups));
  const ctx = { hrmax: A.hrmax, rhr, rhrDefault: A.rhr.length ? median(A.rhr.map(x => x[1])) : 60 };
  const add = groups.map(g => analyseSession(g, ctx)), days = new Set(raws.map(r => r.summary.startTimeLocal.slice(0, 10)));
  D.sessions = [...D.sessions.filter(x => !days.has(x.date)), ...add].sort((a, b) => a.date + a.time < b.date + b.time ? -1 : 1);
  const { best, recs } = compare(D.sessions, ctx);
  D.summary = summary(D.sessions, best, recs);
  const n = new Date(); D.generated = new Date(n - n.getTimezoneOffset() * 6e4).toISOString().slice(0, 16);
  return { data: D, added: add.map(x => x.id) };
}
