// Onglet Running : analyse des sorties de course. running.json vient du PC (scripts/garmin_running.py) ou du
// téléphone (bouton « Analyser ma sortie », garmin.js) ; meteo.json : météo et vent de chaque séance.
// Les deux sont chiffrés dans le dépôt privé de sauvegarde et gardés en cache pour l'usage hors ligne.
import { fmt } from './calc.js';
import { lineChart, fdate } from './charts.js';
import * as sync from './sync.js';
import * as garmin from './garmin.js';
import { rapport, hasReport, printable, CSS as RCSS } from './rapport.js';

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const NS = 'http://www.w3.org/2000/svg';
const sv = (tag, attrs = {}, parent) => { const n = document.createElementNS(NS, tag); for (const k in attrs) n.setAttribute(k, attrs[k]); if (parent) parent.appendChild(n); return n; };

let data = null, meteo = {}, state = 'init', errMsg = '';
const run = { filter: 'all', metric: 'gap', bar: 'gap', limit: 25 };
try { Object.assign(run, JSON.parse(localStorage.getItem('airlift.run') || '{}')); } catch (e) { /* */ }
const saveRun = () => { try { localStorage.setItem('airlift.run', JSON.stringify({ filter: run.filter, metric: run.metric })); } catch (e) { /* */ } };

// ---------------------------------------------------------------- données (cache local + dépôt privé)
const CACHE = 'airlift-running', KEY = 'running.json', MKEY = 'meteo.json';
/** Dépose l'analyse du téléphone dans la sauvegarde en ligne (chiffrée). Un échec est rattrapé à la prochaine ouverture. */
const deposit = async () => { try { await sync.pushFile(KEY, data, 'Running (téléphone)'); await sync.pushFile(MKEY, { v: 1, s: meteo }, 'Météo'); } catch (e) { /* hors ligne : gardé en cache */ } };
async function fromCache(k = KEY) { try { const r = await (await caches.open(CACHE)).match(k); return r ? await r.json() : null; } catch (e) { return null; } }
async function toCache(d, k = KEY) { try { await (await caches.open(CACHE)).put(k, new Response(JSON.stringify(d), { headers: { 'Content-Type': 'application/json' } })); } catch (e) { /* */ } }
let loading = null;
const load = (rerender, force) => loading ||= doLoad(rerender, force).finally(() => { loading = null; });
async function doLoad(rerender, force = false) {
  state = 'busy';
  if (!data) { data = await fromCache(); meteo = (await fromCache(MKEY))?.s || {}; }
  if (data && !force) rerender();
  try {
    const d = await sync.pullFile(KEY);
    // le plus récent gagne : une analyse faite ici et pas encore déposée n'est jamais écrasée
    if (d && data && d.generated < data.generated) deposit();
    else if (d) { data = d; await toCache(d); errMsg = ''; }
    else if (!data) errMsg = sync.enabled() ? 'Aucune analyse dans la sauvegarde en ligne : lance « Running Garmin » sur le PC.' : 'Sauvegarde en ligne non configurée (Réglages) : impossible de lire l\'analyse préparée par le PC.';
    const m = await sync.pullFile(MKEY);
    if (m?.s) { for (const k in m.s) if (!((meteo[k]?.n || 0) > (m.s[k].n || 0))) meteo[k] = m.s[k]; await toCache({ v: 1, s: meteo }, MKEY); }
  } catch (e) { errMsg = data ? '' : 'Lecture impossible : ' + e.message; }
  state = 'ok';
  rerender();
}

// ---------------------------------------------------------------- formats
const kmh = (x, d = 1) => x == null ? '–' : fmt(x, d);
const pace = x => { if (!x) return '–'; const s = Math.round(3600 / x); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
const dur = s => { s = Math.round(s || 0); const h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60), x = s % 60; return h ? `${h}h${String(m).padStart(2, '0')}` : `${m}:${String(x).padStart(2, '0')}`; };
const mmss = s => s == null ? '–' : `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, '0')}`;
const n0 = x => x == null ? '–' : fmt(x, 0);
const km = m => fmt(m / 1000, m >= 10000 ? 1 : 2);
const sdate = s => { const d = new Date(s + 'T12:00'); return d.toLocaleDateString('fr-FR', { weekday: 'short', day: 'numeric', month: 'short', year: '2-digit' }); };

const GROUPS = [
  ['all', 'Toutes', () => true],
  ['4x4', '4x4', k => k.startsWith('4x4')],
  ['seuil', 'Seuil / tempo', k => ['threshold', 'thresholdpart', 'tempo', 'steady'].includes(k)],
  ['inter', 'Intervalles / fartlek', k => ['intervals', 'fartlek'].includes(k)],
  ['footing', 'Footing', k => k === 'easy'],
  ['nature', 'Nature / vallonné', k => k === 'trail'],
  ['autre', 'Marche / court', k => ['walk', 'short'].includes(k)],
];
const kindCls = k => k === '4x4' ? 'rk-ok' : k.startsWith('4x4') ? 'rk-part' : k.startsWith('threshold') || k === 'tempo' ? 'rk-thr' : k === 'intervals' || k === 'fartlek' ? 'rk-int' : 'rk-easy';
const STATUS = { held: ['✓', 'tenu'], faded: ['↘', 'tenu, en baisse'], cracked: ['✗', 'lâché'], soft: ['–', 'pas intense'] };
const is4 = x => x.kind === '4x4' || x.kind === '4x4part';
// passages où la ceinture cardio lisait trop haut (repérés sur le PC, exclus des calculs)
const isBad = (x, t) => !!x.hrBad && x.hrBad.spans.some(([a, b]) => t >= a && t < b);
const badSpans = x => x.hrBad.spans.map(([a, b]) => `${mmss(a)} à ${mmss(b)}`).join(', ');
const blocks4 = x => x.blocks.filter(b => b.dur >= 200 && b.dur <= 280).slice(0, 4);

// ---------------------------------------------------------------- onglet
export function renderRunning(v, h) {
  const rerender = () => { if (h.isActive()) renderRunning(v, h); };
  if (state === 'init') { load(rerender); }
  if (!data) {
    v.innerHTML = `<div class="card" style="margin-top:12px"><b>🏃 Course à pied</b><p class="sub" style="margin-top:6px">${state === 'busy' || state === 'init' ? 'Chargement de l\'analyse…' : esc(errMsg)}</p>
      <p class="sub">L'analyse est préparée sur le PC à partir de ton compte Garmin (script <b>Running Garmin</b>), puis déposée dans ta sauvegarde en ligne.</p></div>`;
    return;
  }
  const D = data, A = D.athlete, ss = D.sessions.slice().reverse();
  const fours = ss.filter(x => x.kind.startsWith('4x4'));
  const best = D.sessions.find(x => x.id === D.summary.best4x4);
  const last2 = fours.filter(is4).slice(0, 2);
  const flat = ss.filter(x => x.v150 && !['trail', 'walk', 'short'].includes(x.kind));
  const v150now = median(flat.slice(0, 4).map(x => x.v150)), v150peak = Math.max(...flat.map(x => x.v150));
  const v150peakS = flat.find(x => x.v150 === v150peak);
  const vo2s = ss.filter(x => x.vo2), vo2now = median(vo2s.slice(0, 3).map(x => x.vo2)), vo2peak = Math.max(...vo2s.map(x => x.vo2));
  const rhrNow = median(A.rhr.slice(-7).map(x => x[1])), rhrLow = Math.min(...A.rhr.map(x => x[1]));

  v.innerHTML = `
    <div class="run-head"><div><h2 style="margin:10px 0 0">🏃 Course à pied</h2><div class="sub">${D.sessions.length} séances · analyse du ${esc(fdt(D.generated))}</div></div>
      <button class="btn sm" id="r-refresh">${state === 'busy' ? '…' : '↻ Actualiser'}</button></div>
    ${goCard(ss)}
    <div class="kpis run-kpis">
      <div class="kpi"><b>${D.summary.garminVo2Now ?? '–'}</b><span>VO2max montre<br><small>pic ${D.summary.garminVo2Peak ?? '–'}</small></span></div>
      <div class="kpi"><b>${kmh(vo2now)}</b><span>VO2max estimée<br><small>pic ${kmh(vo2peak)} · contrôle</small></span></div>
      <div class="kpi"><b>${last2[0]?.pctBest != null ? fmt(last2[0].pctBest, 0) + ' %' : '–'}</b><span>Dernier 4x4<br><small>vs ton meilleur</small></span></div>
      <div class="kpi"><b>${kmh(v150now)}</b><span>km/h à 150 bpm<br><small>pic ${kmh(v150peak)} (${v150peakS ? sdate(v150peakS.date) : ''})</small></span></div>
    </div>

    ${last2.length ? `<h2>Tes derniers 4x4</h2>${last2.map(x => fourCard(x, best)).join('')}` : ''}

    ${last2.length ? `<div class="card"><b>Intervalle par intervalle : derniers 4x4 vs meilleur</b><div class="seg" id="r-barm" style="margin:8px 0 4px">${[['gap', 'Vitesse*'], ['hr', 'FC moy.'], ['dist', 'Distance'], ['pw', 'Puissance']].map(([k, l]) => `<button class="${(run.bar || 'gap') === k ? 'on' : ''}" data-m="${k}">${l}</button>`).join('')}</div>
      ${legendHTML([...last2.map((x, i) => [sdate(x.date), SERIES[i]]), ...(best ? [['Meilleur · ' + sdate(best.date), 'var(--series-3)']] : [])])}<div id="r-bars"></div><div class="sub" style="font-size:11px">* vitesse corrigée de la pente</div></div>` : ''}

    ${best ? `<div class="card run-best" data-sid="${best.id}"><div class="sub" style="font-weight:700;text-transform:uppercase;letter-spacing:.05em;font-size:11.5px">🏆 Ton meilleur 4x4 · ${sdate(best.date)}</div>
      ${intervalTable(best, null)}
      <div class="sub" style="margin-top:6px">Moyenne ${kmh(best.score, 2)} km/h corrigés de la pente (${pace(best.score)}/km) · ${n0(best.scoreHr)} bpm · ${km(blocks4(best).reduce((a, b) => a + b.dist, 0))} km d'intervalles · VO2max montre ${best.garminVo2 ?? '–'}</div></div>` : ''}

    <h2>Intervalle par intervalle</h2>
    <p class="sub">Chaque 1er intervalle comparé aux autres 1ers, chaque 2e aux 2es… En or : le meilleur de la colonne.</p>
    <div class="seg" id="r-metric">${[['gap', 'Vitesse (pente corrigée)'], ['v', 'Vitesse réelle'], ['dist', 'Distance'], ['hr', 'FC moy.'], ['hrMax', 'FC max'], ['pw', 'Puissance']].map(([k, l]) => `<button class="${run.metric === k ? 'on' : ''}" data-m="${k}">${l}</button>`).join('')}</div>
    <div class="card" style="padding:6px 8px;margin-top:8px;overflow-x:auto">${compareTable(fours.filter(x => x.kind !== '4x4try'), run.metric, best)}</div>

    <h2>Évolution</h2>
    <div class="card"><b>Niveau des 4x4</b><div class="sub" style="margin:2px 0 8px">Vitesse moyenne des 4 intervalles, corrigée de la pente. Ligne : ton meilleur.</div><div id="r-c4"></div></div>
    <div class="card"><b>VO2max</b><div class="sub" style="margin:2px 0 6px">Courbe : valeur de la montre. Points : estimation de l'appli sur tes efforts intenses (coût de la course à l'allure corrigée de la pente ÷ % de FC de réserve).</div>
      <div class="legend"><span><i style="background:var(--series-1)"></i>Montre</span><span><i style="background:var(--series-2);border-radius:50%;width:8px;height:8px"></i>Estimation</span></div><div id="r-cvo2"></div></div>
    <div class="card"><b>Vitesse à 150 bpm</b><div class="sub" style="margin:2px 0 8px">Ton efficacité d'endurance : la vitesse (corrigée de la pente) que tu tiens à 150 bpm. Sorties sur route/chemins roulants (les sorties nature, au sol plus lent, sont écartées).</div><div id="r-c150"></div></div>
    <div class="card"><b>FC de repos</b><div class="sub" style="margin:2px 0 8px">Actuellement ~${n0(rhrNow)} bpm (au plus bas : ${n0(rhrLow)}). Une FC de repos qui monte réduit ta marge cardio à l'effort.</div><div id="r-crhr"></div></div>

    <h2>Records</h2>
    <div class="card" style="padding:6px 10px"><table><thead><tr><th>Tenu</th><th class="r">Vitesse</th><th class="r">Allure</th><th class="r">FC</th><th class="r">Date</th></tr></thead><tbody>
      ${[['60', '1 min'], ['240', '4 min'], ['600', '10 min'], ['1200', '20 min'], ['1800', '30 min']].map(([k, l]) => { const r = D.summary.records[k]; return r ? `<tr data-sid="${r.id}"><td>${l}</td><td class="r">${kmh(r.gap, 2)} km/h</td><td class="r">${pace(r.gap)}/km</td><td class="r">${n0(r.hr)}</td><td class="r">${sdate(r.date)}</td></tr>` : ''; }).join('')}
    </tbody></table><div class="sub" style="margin:4px 0">Meilleure vitesse corrigée de la pente tenue sur la durée, toutes séances confondues.</div>
      <div class="sub">Profil Garmin : seuil lactique ${A.lthr ?? '–'} bpm à ${kmh(A.ltSpeed)} km/h (${pace(A.ltSpeed)}/km) · puissance seuil ${A.ftp ?? '–'} W · FC max mesurée ${A.hrmax} bpm.</div></div>

    <h2>Séances</h2>
    <div class="chips" id="r-filter">${GROUPS.map(([k, l, f]) => { const n = ss.filter(x => f(x.kind)).length; return n ? `<button class="chip ${run.filter === k ? 'on' : ''}" data-f="${k}">${l} (${n})</button>` : ''; }).join('')}</div>
    <div id="r-list"></div>`;

  const list = () => {
    const f = (GROUPS.find(g => g[0] === run.filter) || GROUPS[0])[2];
    const rows = ss.filter(x => f(x.kind));
    $('#r-list', v).innerHTML = rows.slice(0, run.limit).map(x => `<button class="card run-row" data-sid="${x.id}">
      <div class="rr-top"><b>${sdate(x.date)}</b><span class="rk ${kindCls(x.kind)}">${esc(x.label)}</span></div>
      <div class="rr-meta">${km(x.dist)} km · ${dur(x.dur)} · ${pace(x.v)}/km · ${n0(x.hr)} bpm${x.hrBad ? ' <span class="hr-bad" title="Cardio non fiable par moments, passages exclus">⚠ cardio</span>' : ''}${x.gain ? ` · D+ ${n0(x.gain)} m` : ''}${x.pctBest != null ? ` · <b>${fmt(x.pctBest, 0)} %</b> du meilleur 4x4` : ''}</div></button>`).join('')
      + (rows.length > run.limit ? `<button class="btn block" id="r-more">Afficher plus (${rows.length - run.limit})</button>` : '');
    const m = $('#r-more', v); if (m) m.onclick = () => { run.limit += 25; list(); };
    $$('[data-sid]', $('#r-list', v)).forEach(b => b.onclick = () => openSession(b.dataset.sid, h));
  };
  list();
  $$('#r-filter .chip', v).forEach(b => b.onclick = () => { run.filter = b.dataset.f; run.limit = 25; saveRun(); $$('#r-filter .chip', v).forEach(x => x.classList.toggle('on', x === b)); list(); });
  $$('#r-metric button', v).forEach(b => b.onclick = () => { run.metric = b.dataset.m; saveRun(); rerender(); });
  $$('.run-4, .run-best, tr[data-sid], .cmp tr[data-sid]', v).forEach(b => b.onclick = () => openSession(b.dataset.sid, h));
  bindGo(v, h, rerender);
  $('#r-refresh', v).onclick = () => { load(rerender, true); h.toast('Lecture de la dernière analyse…'); };

  const drawBars = () => {
    const k = run.bar || 'gap', U = { gap: 'km/h', hr: 'bpm', dist: 'm', pw: 'W' }[k];
    const S = [...last2.map((x, i) => ({ name: sdate(x.date), color: SERIES[i], values: [0, 1, 2, 3].map(j => blocks4(x)[j]?.[k] ?? null) })), ...(best ? [{ name: 'meilleur', color: 'var(--series-3)', values: [0, 1, 2, 3].map(j => blocks4(best)[j]?.[k] ?? null) }] : [])];
    if ($('#r-bars', v)) barChart($('#r-bars', v), ['Int. 1', 'Int. 2', 'Int. 3', 'Int. 4'], S, U, k === 'gap' ? 1 : 0);
  };
  drawBars();
  $$('#r-barm button', v).forEach(b => b.onclick = () => { run.bar = b.dataset.m; $$('#r-barm button', v).forEach(x => x.classList.toggle('on', x === b)); drawBars(); });
  const pts4 = D.sessions.filter(is4).map(x => ({ date: x.date, y: x.score, label: `${esc(x.label)} · ${n0(x.scoreHr)} bpm` }));
  lineChart($('#r-c4', v), { points: pts4, unit: 'km/h', decimals: 2, height: 170, area: false, refLine: best ? { y: best.score, label: 'Meilleur ' + fmt(best.score, 1) } : null, aria: 'niveau des 4x4' });
  lineChart($('#r-cvo2', v), { points: D.sessions.filter(x => x.garminVo2).map(x => ({ date: x.date, y: x.garminVo2, label: 'montre' })), scatter: D.sessions.filter(x => x.vo2).map(x => ({ date: x.date, y: x.vo2 })), unit: 'ml/kg/min', decimals: 0, height: 170, area: false, aria: 'VO2max' });
  $$('#r-cvo2 .scatter', v).forEach(c => { c.setAttribute('r', 3.2); c.style.fill = 'var(--series-2)'; c.style.opacity = 1; });
  lineChart($('#r-c150', v), { points: D.sessions.filter(x => x.v150 && !['trail', 'walk', 'short'].includes(x.kind)).map(x => ({ date: x.date, y: x.v150, label: esc(x.label) })), unit: 'km/h', decimals: 1, height: 160, area: false, aria: 'vitesse à 150 bpm' });
  lineChart($('#r-crhr', v), { points: A.rhr.map(([d, y]) => ({ date: d, y })), unit: 'bpm', decimals: 0, height: 140, area: false, aria: 'FC de repos' });
}

// ---------------------------------------------------------------- analyser depuis le téléphone
let going = '', ignored = [];
try { ignored = JSON.parse(localStorage.getItem('airlift.runskip') || '[]'); } catch (e) { /* */ }
function goCard(ss) {
  const r = ss.find(hasReport), st = garmin.state();
  return `<div class="card run-go"><button class="btn primary block" id="r-go" ${going ? 'disabled' : ''}>${going ? esc(going) : 'Analyser ma sortie'}</button>
    ${r ? `<button class="btn block" id="r-last">Dernier rapport : ${esc(r.kind.startsWith('4x4') ? '4x4' : 'footing')} du ${sdate(r.date)}</button>` : ''}
    <div class="sub">${st.linked ? 'Compte Garmin relié, accès protégé par ton empreinte ou ton code. <button class="lnk" id="r-acc">Gérer</button>' : 'Lit ta séance chez Garmin, la compare aux autres et ouvre le rapport.'}</div></div>`;
}
function bindGo(v, h, rerender) {
  const g = $('#r-go', v), l = $('#r-last', v), a = $('#r-acc', v);
  if (g) g.onclick = () => go(h, rerender);
  if (l) l.onclick = () => openReport(data.sessions.filter(hasReport).at(-1).id, h);
  if (a) a.onclick = () => accessSheet(h, rerender);
}
const say = (t, v = $('#r-go')) => { going = t; if (v) { v.textContent = t || 'Analyser ma sortie'; v.disabled = !!t; } };
const infoSheet = (h, title, html, btn, fn, onClose) => { const sh = h.sheet(`<h2 style="margin-top:4px">${title}</h2>${html}${btn ? `<button class="btn primary block" data-go style="margin-top:14px">${btn}</button>` : ''}<button class="btn block" data-close style="margin-top:8px">Fermer</button>`, { onClose }); const b = $('[data-go]', sh); if (b) b.onclick = () => fn(sh); return sh; };

async function go(h, rerender) {
  const st = garmin.state();
  if (st.mode === 'web') return infoSheet(h, 'À lancer depuis l\'appli Android', '<p>Ce bouton lit ton compte Garmin avec un accès gardé dans ton téléphone. Dans un navigateur, tu peux consulter les rapports déjà faits.</p>');
  if (st.mode === 'old') return infoSheet(h, 'Mets l\'appli à jour', '<p>L\'analyse depuis le téléphone demande la nouvelle version de l\'application Android.</p>', 'Chercher la mise à jour', sh => { sh.close(); window.AirLiftNative.checkApkUpdate(); });
  if (!st.secure) return infoSheet(h, 'Verrouille d\'abord ton téléphone', '<p>L\'accès à ton compte Garmin est protégé par ton empreinte ou ton code. Active un verrouillage d\'écran dans les réglages Android, puis reviens ici.</p>');
  if (!st.linked) return linkSheet(h, rerender);
  if (!data) return h.toast('Charge d\'abord ton historique : Réglages, sauvegarde en ligne.', 4000);
  if (going) return;
  try { say('Lecture de ton historique…'); await loading; say('Confirme que c\'est toi…'); await garmin.unlock(); await search(h, rerender); }
  catch (e) { fail(e, h, rerender); } finally { say(''); }
}
function fail(e, h, rerender) {
  if (e.message === 'ANNULE') return;
  if (e.message === 'RELIER') return linkSheet(h, rerender, true);
  infoSheet(h, 'L\'analyse n\'a pas abouti', `<p>${esc(navigator.onLine === false ? 'Pas de connexion internet.' : e.message)}</p><p class="sub">Ton historique n'a pas été modifié.</p>`);
}
/** Garde le résultat d'une recherche ; sans nouveauté, rien n'est réécrit. */
async function keep(r) {
  ignored = r.ignored; try { localStorage.setItem('airlift.runskip', JSON.stringify(ignored)); } catch (e) { /* */ }
  if (r.data === data && JSON.stringify(r.meteo) === JSON.stringify(meteo)) return;
  data = r.data; meteo = r.meteo; await toCache(data); await toCache({ v: 1, s: meteo }, MKEY); deposit();
}
/** Une recherche ; true si une séance a été ajoutée (son rapport s'ouvre). */
async function search(h, rerender, found = null) {
  const r = found || await garmin.analyse(data, meteo, say, ignored);
  await keep(r);
  if (r.added.length) { say(''); rerender(); const x = data.sessions.filter(s => r.added.includes(s.id)).at(-1); hasReport(x) ? openReport(x.id, h) : openSession(x.id, h); return true; }
  nothing(h, rerender, r.last);
  return false;
}
/** Rien de nouveau : sortie déjà analysée, ou pas encore envoyée par la montre. On recherche tant que la fenêtre est ouverte. */
function nothing(h, rerender, last) {
  let n = 0, live = true, t = null;
  const day = last?.startTimeLocal.slice(0, 10), at = last ? esc(last.startTimeLocal.slice(11, 16)) : '', now = new Date(), today = day === new Date(now - now.getTimezoneOffset() * 6e4).toISOString().slice(0, 10);
  const x = last && data.sessions.find(s => garmin.idsOf(s).includes(String(last.activityId)));
  const sh = infoSheet(h, today ? 'Ta sortie est déjà analysée' : 'Ta sortie n\'est pas encore chez Garmin', `<p>${!last ? '' : today ? `Celle d'aujourd'hui à ${at} est enregistrée. Relancer l'analyse ne la compte pas une deuxième fois.` : `La dernière que Garmin connaît : ${sdate(day)} à ${at}. Elle est déjà analysée.`}</p>
    <p>${today ? 'Tu viens d\'en faire une autre ? Elle' : 'Ta montre l\'envoie par l\'application Garmin Connect, Bluetooth allumé. Elle'} arrive en général en une ou deux minutes. Ouvre Garmin Connect si l'envoi tarde.</p><p class="sub" data-st>Je cherche à nouveau toutes les 20 secondes.</p>${x ? '<button class="btn block" data-rep style="margin-top:10px">Voir le rapport de cette sortie</button>' : ''}`, 'Ouvrir Garmin Connect', () => garmin.openGarminApp(), () => { live = false; clearTimeout(t); });
  const b = $('[data-rep]', sh); if (b) b.onclick = () => { live = false; clearTimeout(t); sh.close(); hasReport(x) ? openReport(x.id, h) : openSession(x.id, h); };
  const on = () => live && sh.isConnected; // le bouton retour d'Android ferme la fenêtre sans prévenir
  const again = async () => {
    if (!on()) return;
    if (++n > 15) { $('[data-st]', sh).textContent = 'Toujours rien après 5 minutes. Relance l\'analyse quand Garmin Connect affiche ta séance.'; return; }
    try {
      const r = await garmin.analyse(data, meteo, () => {}, ignored);
      if (!on()) return;
      if (r.added.length) { sh.close(); return void await search(h, rerender, r); }
      await keep(r);
    } catch (e) { if (on()) { sh.close(); fail(e, h, rerender); } return; }
    t = setTimeout(again, 20000);
  };
  t = setTimeout(again, 20000);
}
function linkSheet(h, rerender, lost = false) {
  infoSheet(h, lost ? 'Reconnecte ton compte Garmin' : 'Relie ton compte Garmin', `${lost ? '<p>L\'accès a expiré ou a été coupé. Il expire après 30 jours sans analyse.</p>' : ''}
    <ul class="run-sec"><li>Tu te connectes sur la page officielle de Garmin. AirLift ne garde pas ton mot de passe.</li><li>L'accès est chiffré par la zone sécurisée du téléphone et s'ouvre avec ton empreinte ou ton code.</li><li>L'appli ne peut que lire tes séances. Tu peux couper l'accès quand tu veux.</li></ul>`, 'Continuer vers Garmin', async sh => {
    sh.close();
    try { await garmin.link(); h.toast('Compte Garmin relié'); rerender(); go(h, rerender); } catch (e) { fail(e, h, rerender); }
  });
}
function accessSheet(h, rerender) {
  infoSheet(h, 'Accès à ton compte Garmin', '<p>L\'accès est enregistré uniquement dans ce téléphone, chiffré, et s\'ouvre avec ton empreinte ou ton code.</p><p>Téléphone perdu ou volé : change ton mot de passe Garmin depuis un autre appareil.</p>', 'Couper l\'accès sur ce téléphone', sh => { garmin.unlink(); sh.close(); h.toast('Accès supprimé de ce téléphone'); rerender(); });
}
const Z2 = 140; // plafond cardio des footings en zone 2
function openReport(id, h) {
  const max = Z2, W = Math.min(680, document.documentElement.clientWidth - 32), r = rapport(data, meteo, id, { w: W, max }); if (!r) return openSession(id, h);
  const sh = h.sheet(`<style>${RCSS}</style><div class="sheet-head"><button class="icon-btn" data-close aria-label="Retour"><svg viewBox="0 0 24 24"><path d="M15 5 8 12l7 7"/></svg></button><h2>Rapport</h2><button class="btn sm" id="rp-pdf">PDF</button></div>${r.html}<div style="height:28px"></div>`, { full: true });
  $('#rp-pdf', sh).onclick = () => {
    const doc = printable(rapport(data, meteo, id, { w: 680, max }));
    if (garmin.canPrint()) return garmin.print('AirLift ' + r.title, doc);
    if (window.AirLiftNative) return h.toast('Le PDF demande la nouvelle version de l\'application Android.', 3500);
    const f = document.createElement('iframe'); f.style.cssText = 'position:fixed;width:0;height:0;border:0;visibility:hidden'; f.srcdoc = doc;
    f.onload = () => { f.contentWindow.focus(); f.contentWindow.print(); setTimeout(() => f.remove(), 60000); }; document.body.append(f);
  };
}

function median(a) { a = a.filter(x => x != null).sort((x, y) => x - y); if (!a.length) return null; const m = a.length >> 1; return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2; }
const fdt = s => { const d = new Date(s); return isNaN(d) ? s : d.toLocaleString('fr-FR', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }); };

function fourCard(x, best) {
  return `<div class="card run-4" data-sid="${x.id}">
    <div class="rr-top"><b>${sdate(x.date)}</b><span class="rk ${kindCls(x.kind)}">${esc(x.label)}</span></div>
    ${intervalTable(x, best)}
    <div class="run-notes">${x.hrBad ? `<p class="hr-bad">⚠ Cardio non fiable de ${badSpans(x)} : exclu des calculs.</p>` : ''}${x.notes.map(n => `<p>${esc(n)}</p>`).join('')}</div>
    <div class="sub" style="text-align:right">Détail, minute par minute ›</div></div>`;
}

/** Tableau des 4 intervalles (avec écart au meilleur 4x4, intervalle par intervalle). */
function intervalTable(x, best) {
  const bb = best && best !== x ? blocks4(best) : [];
  return `<table class="itab"><thead><tr><th></th><th class="r">km/h*</th><th class="r">Dist.</th><th class="r">FC moy/max</th><th class="r">W</th>${bb.length ? '<th class="r">vs meilleur</th>' : ''}</tr></thead><tbody>
    ${blocks4(x).map((b, i) => { const ref = bb[i]; const st = STATUS[b.status] || STATUS.soft;
      return `<tr><td><span class="ist ist-${b.status}" title="${st[1]}">${st[0]}</span> ${i + 1}</td><td class="r"><b>${kmh(b.gap)}</b></td><td class="r">${b.dist} m</td><td class="r">${n0(b.hr)}/${n0(b.hrMax)}</td><td class="r">${n0(b.pw)}</td>${bb.length ? `<td class="r">${ref ? `<span class="delta ${b.gap >= ref.gap ? 'up' : 'down'}">${fmt(b.gap / ref.gap * 100, 0)} %</span>` : ''}</td>` : ''}</tr>`; }).join('')}
  </tbody></table><div class="sub" style="font-size:11px">* vitesse corrigée de la pente · ✓ tenu · ↘ tenu en baisse · ✗ lâché</div>`;
}

function compareTable(fours, metric, best) {
  const rows = fours.slice(0, 16);
  if (best && !rows.includes(best)) rows.push(best);
  const val = (b, k) => b ? b[k] : null;
  const colBest = [0, 1, 2, 3].map(i => Math.max(...fours.map(x => val(blocks4(x)[i], metric) ?? -1)));
  const unit = { gap: '', v: '', dist: '', hr: '', hrMax: '', pw: '' }[metric];
  const f = x => x == null ? '–' : metric === 'gap' || metric === 'v' ? fmt(x, 1) : fmt(x, 0);
  return `<table class="cmp"><thead><tr><th>Séance</th><th class="r">1</th><th class="r">2</th><th class="r">3</th><th class="r">4</th><th class="r">%</th></tr></thead><tbody>
    ${rows.map(x => { const bs = blocks4(x); return `<tr data-sid="${x.id}" class="${x === best ? 'is-best' : ''}"><td>${sdate(x.date).replace(/^\S+ /, '')}</td>
      ${[0, 1, 2, 3].map(i => { const b = bs[i], vv = val(b, metric); const top = vv != null && vv >= colBest[i] - 1e-9; return `<td class="r ${top ? 'top' : ''} ${b && b.status === 'cracked' ? 'crk' : ''}">${f(vv)}${unit}</td>`; }).join('')}
      <td class="r">${x.pctBest != null ? fmt(x.pctBest, 0) : '–'}</td></tr>`; }).join('')}
  </tbody></table><div class="sub" style="font-size:11px;margin:4px 2px">% = vitesse moyenne des intervalles par rapport à ton meilleur 4x4 · barré = intervalle lâché.</div>`;
}

// ---------------------------------------------------------------- détail d'une séance
function openSession(id, h) {
  const x = data.sessions.find(s => s.id === id); if (!x) return;
  const best = data.sessions.find(s => s.id === data.summary.best4x4);
  const bl = x.blocks;
  const sh = h.sheet(`<div class="sheet-head"><button class="icon-btn" data-close aria-label="Retour"><svg viewBox="0 0 24 24"><path d="M15 5 8 12l7 7"/></svg></button><h2>${sdate(x.date)} · ${esc(x.time)}</h2></div>
    <div class="rr-top" style="margin-bottom:8px"><span class="rk ${kindCls(x.kind)}">${esc(x.label)}</span><span class="sub">${esc(x.place || '')}${x.parts > 1 ? ` · ${x.parts} enregistrements réunis` : ''}</span></div>
    ${hasReport(x) ? '<button class="btn primary block" id="rs-rep" style="margin-bottom:12px">Voir le rapport complet</button>' : ''}
    <div class="kpis run-kpis">
      <div class="kpi"><b>${km(x.dist)}</b><span>km · ${dur(x.dur)}</span></div>
      <div class="kpi"><b>${pace(x.v)}</b><span>/km (${kmh(x.v)} km/h)<br><small>pente corrigée ${pace(x.gap)}</small></span></div>
      <div class="kpi"><b>${n0(x.hr)}</b><span>bpm moy.${x.hrBad ? ' fiables' : ''}<br><small>max ${n0(x.hrMax)} · ${x.hrBad ? `montre ${n0(x.hrBad.hrWatch)}/${n0(x.hrBad.hrMaxWatch)}` : `repos ${n0(x.rhr)}`}</small></span></div>
      <div class="kpi"><b>${n0(x.gain)} m</b><span>D+ (${fmt(x.gainKm || 0, 1)} m/km)<br><small>D− ${n0(x.loss)} m</small></span></div>
      <div class="kpi"><b>${n0(x.pw)} W</b><span>puissance moy.<br><small>cadence ${n0(x.cad)} pas/min</small></span></div>
      <div class="kpi"><b>${x.vo2 ? kmh(x.vo2) : x.garminVo2 ?? '–'}</b><span>VO2max ${x.vo2 ? 'estimée' : 'montre'}<br><small>montre ${x.garminVo2 ?? '–'} · effet ${fmt(x.teAer || 0, 1)}/${fmt(x.teAn || 0, 1)}</small></span></div>
    </div>
    <div class="sub" style="margin:2px 0 10px">Temps ≥ 85 % FC max : ${mmss(x.t85)} · ≥ 90 % : ${mmss(x.t90)}${x.v150 ? ` · ${kmh(x.v150)} km/h à 150 bpm` : ''}${x.load ? ` · charge ${n0(x.load)}` : ''}</div>
    ${x.hrBad ? `<div class="card hr-warn"><b>⚠ Cardio non fiable pendant ${mmss(x.hrBad.dur)} (${n0(x.hrBad.pct)} % de la séance)</b>
      <p>Le signal de la ceinture s'est dégradé et le cardio affiché dépasse d'environ <b>${n0(x.hrBad.bias)} bpm</b> celui attendu pour ton effort : ${badSpans(x)}.</p>
      <p>Ces passages sont exclus des moyennes, des temps par intensité et des estimations. La charge, l'effet et la VO2max de la montre, eux, utilisent encore le cardio faux.</p></div>` : ''}
    ${x.stream ? `<div class="card" style="padding:8px 6px"><div id="rs-chart"></div><div class="legend" style="margin:4px 6px 0"><span><i class="blk"></i>Blocs d'effort détectés</span>${x.hrBad ? '<span><i class="bad"></i>Cardio non fiable</span>' : ''}</div></div>` : ''}
    ${x.stream && bl.length >= 2 ? `<div class="card"><b>${is4(x) || x.kind === '4x4try' ? 'Intervalles' : 'Blocs'} superposés</b><div class="sub" style="margin:2px 0 4px">Même départ pour chaque ${is4(x) ? 'intervalle' : 'bloc'} : on voit où et quand la vitesse baisse, et comment le cardio monte.</div>
      ${legendHTML(bl.slice(0, 4).map((b, i) => [(is4(x) ? 'Intervalle ' : 'Bloc ') + (i + 1), SERIES[i]]))}
      <div class="sub" style="margin-top:6px;font-weight:700">Vitesse corrigée de la pente (km/h)</div><div id="rs-ov1"></div>
      <div class="sub" style="margin-top:6px;font-weight:700">Fréquence cardiaque (bpm)</div><div id="rs-ov2"></div></div>` : ''}
    ${x.notes.length ? `<div class="card run-notes">${x.notes.map(n => `<p>${esc(n)}</p>`).join('')}</div>` : ''}
    ${bl.length ? `<h2>${is4(x) || x.kind === '4x4try' ? 'Intervalles' : 'Blocs d\'effort'}</h2>${bl.map((b, i) => blockCard(x, b, i, best)).join('')}` : ''}
    <div style="height:20px"></div>`, { full: true });
  const rep = $('#rs-rep', sh); if (rep) rep.onclick = () => openReport(x.id, h);
  if (x.stream) setTimeout(() => {
    runChart($('#rs-chart', sh), x);
    if ($('#rs-ov1', sh)) { overlayChart($('#rs-ov1', sh), x, 'gap', 'km/h', 1); overlayChart($('#rs-ov2', sh), x, 'hr', 'bpm', 0); }
  }, 30);
}

function blockCard(x, b, i, best) {
  const st = STATUS[b.status] || STATUS.soft;
  const ref = best && best !== x && is4(x) ? blocks4(best)[i] : null;
  return `<div class="card blk-card"><div class="rr-top"><b>${is4(x) || x.kind === '4x4try' ? 'Intervalle' : 'Bloc'} ${i + 1}</b><span class="ist ist-${b.status}">${st[0]} ${st[1]}${b.status === 'cracked' && b.dropAt != null ? ` à ${mmss(b.dropAt)}` : ''}</span></div>
    <div class="blk-grid">
      <div><b>${mmss(b.dur)}</b><span>durée</span></div><div><b>${b.dist} m</b><span>distance</span></div>
      <div><b>${kmh(b.v)}</b><span>km/h réel · ${pace(b.v)}</span></div><div><b>${kmh(b.gap)}</b><span>km/h pente corr.</span></div>
      <div><b>${n0(b.hr)}</b><span>FC moy. (début ${n0(b.hrStart)})</span></div><div><b>${n0(b.hrMax)}</b><span>FC max · fin ${n0(b.hrEnd)}</span></div>
      <div><b>${n0(b.pw)} W</b><span>puissance</span></div><div><b>${n0(b.cad)}</b><span>cadence</span></div>
      <div><b>${b.gain ?? '–'}/${b.loss ?? '–'} m</b><span>D+/D− ${b.grade != null ? `(${b.grade > 0 ? '+' : ''}${fmt(b.grade, 1)} %)` : ''}</span></div><div><b>${mmss(b.t90)}</b><span>≥ 90 % FC max</span></div>
    </div>
    ${b.mins?.length ? `<table class="mtab"><thead><tr><th>min</th>${b.mins.map((_, k) => `<th class="r">${k + 1}</th>`).join('')}</tr></thead><tbody>
      <tr><td>km/h*</td>${b.mins.map(m => `<td class="r">${kmh(m.gap)}</td>`).join('')}</tr>
      <tr><td>réel</td>${b.mins.map(m => `<td class="r">${kmh(m.v)}</td>`).join('')}</tr>
      <tr><td>FC</td>${b.mins.map(m => `<td class="r">${n0(m.hr)}</td>`).join('')}</tr>
      <tr><td>dénivelé</td>${b.mins.map(m => `<td class="r">${m.ele == null ? '–' : (m.ele > 0 ? '+' : '') + fmt(m.ele, 1)}</td>`).join('')}</tr></tbody></table>` : ''}
    ${ref ? `<div class="sub" style="margin-top:6px">vs meilleur 4x4 (${sdate(best.date)}), même intervalle : ${kmh(ref.gap)} km/h, ${ref.dist} m, ${n0(ref.hr)}/${n0(ref.hrMax)} bpm → <b>${fmt(b.gap / ref.gap * 100, 0)} %</b> de la vitesse, ${b.dist - ref.dist} m.</div>` : ''}
    ${b.rec ? `<div class="sub" style="margin-top:4px">Récup suivante : ${mmss(b.rec.dur)} à ${kmh(b.rec.gap)} km/h · FC −${n0(b.rec.drop60)} bpm en 60 s · ${n0(b.rec.hrEnd)} bpm au départ de l'intervalle suivant.</div>` : ''}
  </div>`;
}

/** Trois panneaux empilés sur le même axe de temps : vitesse (pente corrigée), cardio, altitude. */
function runChart(host, x) {
  const s = x.stream, W = host.clientWidth || 340;
  const panels = [
    { key: 'gap', label: 'km/h*', h: 96, color: 'var(--series-1)', d: 1 },
    { key: 'hr', label: 'bpm', h: 86, color: 'var(--series-2)', d: 0 },
    ...(s.ele && s.ele.length ? [{ key: 'ele', label: 'm', h: 60, color: 'var(--series-3)', d: 0, area: true }] : []),
  ];
  const m = { l: 34, r: 8 }, gapY = 10, axisH = 18;
  const H = panels.reduce((a, p) => a + p.h + gapY, 0) + axisH;
  const T = s.t.at(-1) || 1;
  const X = t => m.l + t / T * (W - m.l - m.r);
  host.innerHTML = ''; host.classList.add('chart');
  const svg = sv('svg', { viewBox: `0 0 ${W} ${H}`, width: W, height: H, role: 'img', 'aria-label': 'vitesse, cardio et altitude de la séance' }, host);
  let y = 4;
  for (const p of panels) {
    const vals = s[p.key].map(v => (v == null || (p.key === 'gap' && v < 2)) ? null : v);
    const ok = vals.filter(v => v != null);
    let lo = Math.min(...ok), hi = Math.max(...ok);
    if (p.key === 'gap') { lo = Math.max(lo, 4); }
    const pad = (hi - lo) * 0.08 || 1; lo -= pad; hi += pad;
    p.y0 = y; p.Y = v => y + (1 - (v - lo) / (hi - lo)) * p.h; p.lo = lo; p.hi = hi;
    // blocs d'effort
    for (const b of x.blocks) sv('rect', { x: X(b.a), y, width: Math.max(1, X(b.b) - X(b.a)), height: p.h, class: 'blk-band' }, svg);
    if (p.key === 'hr' && x.hrBad) for (const [a, b] of x.hrBad.spans) sv('rect', { x: X(a), y, width: Math.max(1, X(Math.min(b, T)) - X(a)), height: p.h, class: 'bad-band' }, svg);
    for (const tv of ticks(lo, hi)) { sv('line', { x1: m.l, x2: W - m.r, y1: p.Y(tv), y2: p.Y(tv), class: 'grid' }, svg); const t = sv('text', { x: m.l - 4, y: p.Y(tv) + 3.5, class: 'axis', 'text-anchor': 'end' }, svg); t.textContent = fmt(tv, 0); }
    const lab = sv('text', { x: m.l + 4, y: y + 11, class: 'axis' }, svg); lab.textContent = p.label;
    let d = '', pen = false;
    vals.forEach((v, i) => { if (v == null) { pen = false; return; } d += `${pen ? 'L' : 'M'}${X(s.t[i]).toFixed(1)},${p.Y(Math.min(hi, Math.max(lo, v))).toFixed(1)}`; pen = true; });
    if (p.area) sv('path', { d: `${d}L${X(T)},${y + p.h}L${X(0)},${y + p.h}Z`, fill: p.color, opacity: 0.15 }, svg);
    sv('path', { d, class: 'line', stroke: p.color, 'stroke-width': 1.6 }, svg);
    y += p.h + gapY;
  }
  const step = T > 3600 ? 900 : T > 1800 ? 600 : 300;
  for (let t = 0; t <= T; t += step) { const tx = sv('text', { x: X(t), y: H - 4, class: 'axis', 'text-anchor': 'middle' }, svg); tx.textContent = `${Math.round(t / 60)}′`; }
  // réticule commun + infobulle
  const cross = sv('line', { y1: 4, y2: H - axisH, class: 'cross', visibility: 'hidden' }, svg);
  const tip = document.createElement('div'); tip.className = 'tip'; host.appendChild(tip);
  const show = ev => {
    const r = svg.getBoundingClientRect(); const px = (ev.touches ? ev.touches[0].clientX : ev.clientX) - r.left;
    const t = Math.max(0, Math.min(T, (px - m.l) / (W - m.l - m.r) * T));
    let i = 0; while (i < s.t.length - 1 && s.t[i + 1] <= t) i++;
    cross.setAttribute('x1', X(s.t[i])); cross.setAttribute('x2', X(s.t[i])); cross.setAttribute('visibility', 'visible');
    const bi = x.blocks.findIndex(b => s.t[i] >= b.a && s.t[i] < b.b);
    tip.innerHTML = `<b>${Math.floor(s.t[i] / 60)}:${String(s.t[i] % 60).padStart(2, '0')}</b><span>${s.gap[i] != null ? fmt(s.gap[i], 1) + ' km/h* · ' + pace(s.gap[i]) + '/km' : ''}</span><span>${s.hr[i] ?? '–'} bpm${isBad(x, s.t[i]) ? ' (non fiable)' : ''}${s.ele?.length ? ` · ${fmt(s.ele[i] ?? 0, 0)} m` : ''}</span>${bi >= 0 ? `<em>bloc ${bi + 1}</em>` : ''}`;
    tip.style.display = 'block';
    const tw = tip.offsetWidth; tip.style.left = Math.min(W - tw - 2, Math.max(2, X(s.t[i]) - tw / 2)) + 'px'; tip.style.top = '0px';
  };
  svg.addEventListener('pointermove', show); svg.addEventListener('pointerdown', show);
  svg.addEventListener('pointerleave', () => { cross.setAttribute('visibility', 'hidden'); tip.style.display = 'none'; });
}
function ticks(lo, hi) {
  const span = hi - lo, st0 = span / 3, mag = 10 ** Math.floor(Math.log10(st0));
  const st = [1, 2, 2.5, 5, 10].map(k => k * mag).find(k => k >= st0) || mag * 10;
  const out = []; for (let v = Math.ceil(lo / st) * st; v <= hi; v += st) out.push(v); return out;
}

// ---------------------------------------------------------------- graphiques détaillés
const SERIES = ['var(--series-1)', 'var(--series-2)', 'var(--series-3)', 'var(--series-4)'];

/** Intervalles superposés : une courbe par intervalle, temps écoulé dans l'intervalle en abscisse. */
function overlayChart(host, x, key, unit, dec = 1) {
  const s = x.stream, bs = x.blocks.slice(0, 4);
  const lines = bs.map((b, i) => {
    const pts = [];
    for (let k = 0; k < s.t.length; k++) if (s.t[k] >= b.a && s.t[k] < b.b && s[key][k] != null && !(key === 'gap' && s[key][k] < 3) && !(key === 'hr' && isBad(x, s.t[k]))) pts.push([s.t[k] - b.a, s[key][k]]);
    return { i, pts, color: SERIES[i] };
  }).filter(l => l.pts.length > 3);
  if (!lines.length) { host.innerHTML = ''; return; }
  const W = host.clientWidth || 340, H = 170, m = { l: 34, r: 22, t: 10, b: 20 };
  const T = Math.max(...bs.map(b => b.b - b.a));
  const ys = lines.flatMap(l => l.pts.map(p => p[1]));
  let lo = Math.min(...ys), hi = Math.max(...ys); const pad = (hi - lo) * 0.08 || 1; lo -= pad; hi += pad;
  const X = t => m.l + t / T * (W - m.l - m.r), Y = v => m.t + (1 - (v - lo) / (hi - lo)) * (H - m.t - m.b);
  host.innerHTML = ''; host.classList.add('chart');
  const svg = sv('svg', { viewBox: `0 0 ${W} ${H}`, width: W, height: H, role: 'img', 'aria-label': `${unit} des intervalles superposés` }, host);
  for (const tv of ticks(lo, hi)) { sv('line', { x1: m.l, x2: W - m.r, y1: Y(tv), y2: Y(tv), class: 'grid' }, svg); const t = sv('text', { x: m.l - 4, y: Y(tv) + 3.5, class: 'axis', 'text-anchor': 'end' }, svg); t.textContent = fmt(tv, 0); }
  for (let t = 0; t <= T; t += 60) { const tx = sv('text', { x: X(t), y: H - 5, class: 'axis', 'text-anchor': 'middle' }, svg); tx.textContent = `${t / 60}′`; }
  for (const l of lines) {
    sv('path', { d: l.pts.map((p, k) => `${k ? 'L' : 'M'}${X(p[0]).toFixed(1)},${Y(p[1]).toFixed(1)}`).join(''), class: 'line', stroke: l.color, 'stroke-width': 2, fill: 'none' }, svg);
    const e = l.pts.at(-1); const lab = sv('text', { x: X(e[0]) + 4, y: Y(e[1]) + 3.5, class: 'end-lab' }, svg); lab.textContent = l.i + 1;
  }
  const cross = sv('line', { y1: m.t, y2: H - m.b, class: 'cross', visibility: 'hidden' }, svg);
  const tip = document.createElement('div'); tip.className = 'tip'; host.appendChild(tip);
  const show = ev => {
    const r = svg.getBoundingClientRect(); const px = (ev.touches ? ev.touches[0].clientX : ev.clientX) - r.left;
    const t = Math.max(0, Math.min(T, (px - m.l) / (W - m.l - m.r) * T));
    cross.setAttribute('x1', X(t)); cross.setAttribute('x2', X(t)); cross.setAttribute('visibility', 'visible');
    tip.innerHTML = `<b>${mmss(t)}</b>` + lines.map(l => { let best = l.pts[0]; for (const p of l.pts) if (Math.abs(p[0] - t) < Math.abs(best[0] - t)) best = p; return `<span><i class="sw" style="background:${l.color}"></i>Int. ${l.i + 1} : ${fmt(best[1], dec)} ${unit}</span>`; }).join('');
    tip.style.display = 'block'; const tw = tip.offsetWidth; tip.style.left = Math.min(W - tw - 2, Math.max(2, X(t) - tw / 2)) + 'px'; tip.style.top = '0px';
  };
  svg.addEventListener('pointermove', show); svg.addEventListener('pointerdown', show);
  svg.addEventListener('pointerleave', () => { cross.setAttribute('visibility', 'hidden'); tip.style.display = 'none'; });
}

/** Barres groupées : un groupe par intervalle, une barre par séance. */
function barChart(host, groups, series, unit, dec = 1) {
  const W = host.clientWidth || 340, H = 180, m = { l: 34, r: 6, t: 16, b: 22 };
  const all = series.flatMap(s => s.values.filter(v => v != null));
  if (!all.length) { host.innerHTML = ''; return; }
  const lo = 0, hi = Math.max(...all) * 1.06; // barres ancrées à zéro : les écarts ne sont pas grossis
  const Y = v => m.t + (1 - (v - lo) / (hi - lo)) * (H - m.t - m.b);
  const gw = (W - m.l - m.r) / groups.length, bw = Math.min(26, (gw - 10) / series.length - 2);
  host.innerHTML = ''; host.classList.add('chart');
  const svg = sv('svg', { viewBox: `0 0 ${W} ${H}`, width: W, height: H, role: 'img', 'aria-label': 'comparaison par intervalle' }, host);
  for (const tv of ticks(lo, hi)) { sv('line', { x1: m.l, x2: W - m.r, y1: Y(tv), y2: Y(tv), class: 'grid' }, svg); const t = sv('text', { x: m.l - 4, y: Y(tv) + 3.5, class: 'axis', 'text-anchor': 'end' }, svg); t.textContent = fmt(tv, 0); }
  const tip = document.createElement('div'); tip.className = 'tip'; host.appendChild(tip);
  groups.forEach((g, gi) => {
    const x0 = m.l + gi * gw + (gw - series.length * (bw + 2)) / 2;
    const gl = sv('text', { x: m.l + gi * gw + gw / 2, y: H - 6, class: 'axis', 'text-anchor': 'middle' }, svg); gl.textContent = g;
    series.forEach((s, si) => {
      const v = s.values[gi]; if (v == null) return;
      const x = x0 + si * (bw + 2), y = Y(v), h = Y(lo) - y;
      const r = sv('path', { d: `M${x},${y + h}V${y + 3}Q${x},${y} ${x + 3},${y}H${x + bw - 3}Q${x + bw},${y} ${x + bw},${y + 3}V${y + h}Z`, fill: s.color }, svg);
      const hit = sv('rect', { x: x - 1, y: m.t, width: bw + 2, height: H - m.t - m.b, fill: 'transparent' }, svg);
      const on = () => { tip.innerHTML = `<b>${fmt(v, dec)} ${unit}</b><span>${esc(g)} · ${esc(s.name)}</span>`; tip.style.display = 'block'; const tw = tip.offsetWidth; tip.style.left = Math.min(W - tw - 2, Math.max(2, x + bw / 2 - tw / 2)) + 'px'; tip.style.top = Math.max(0, y - 46) + 'px'; r.setAttribute('opacity', 0.8); };
      hit.addEventListener('pointerenter', on); hit.addEventListener('pointerdown', on);
      hit.addEventListener('pointerleave', () => { tip.style.display = 'none'; r.removeAttribute('opacity'); });
    });
  });
}
const legendHTML = items => `<div class="legend">${items.map(([n, c]) => `<span><i style="background:${c}"></i>${esc(n)}</span>`).join('')}</div>`;
