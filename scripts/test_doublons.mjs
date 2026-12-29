// Une sortie n'est jamais comptée deux fois, deux sorties différentes ne sont jamais confondues.
// Rejoue garmin.js avec un faux Android et des copies décalées des séances locales : node scripts/test_doublons.mjs
import fs from 'fs'; import path from 'path'; import os from 'os'; import { execFileSync } from 'child_process'; import { fileURLToPath, pathToFileURL } from 'url';
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..'), base = path.join(root, 'data', 'garmin');
const full = JSON.parse(fs.readFileSync(path.join(base, 'running.json'), 'utf8'));
const all = fs.readdirSync(path.join(base, 'runs')).map(f => JSON.parse(fs.readFileSync(path.join(base, 'runs', f), 'utf8')));
let raws = [], reads = 0, ko = 0;
const T = (n, c, x = '') => { if (!c) ko++; console.log(c ? 'OK   ' : 'ECHEC', n, x); };
globalThis.window = { AirLiftNative: { garminGet: (id, p) => setTimeout(() => {
  let o = null; const m = p.match(/activity\/(\d+)\/(\w+)/);
  if (p.startsWith('activitylist')) o = raws.map(r => r.summary).sort((a, b) => a.startTimeLocal < b.startTimeLocal ? 1 : -1).slice(0, 30);
  else if (m) { if (m[2] === 'details') reads++; o = raws.find(r => String(r.summary.activityId) === m[1])[m[2]] || null; }
  window.airliftGarmin(id, true, JSON.stringify(o));
}) } };
const g = await import(pathToFileURL(path.join(root, 'docs/js/garmin.js'))), A = await import(pathToFileURL(path.join(root, 'docs/js/analyse.js')));
/** Copie d'une séance, décalée de s secondes, avec un autre identifiant ; keep : garder une fraction des mesures. */
const copy = (raw, s, id, { from = 0, to = 1, hr = true } = {}) => {
  const r = structuredClone(raw), D = r.details, k = D.metricDescriptors, ts = k.find(x => x.key === 'directTimestamp').metricsIndex, h = k.find(x => x.key === 'directHeartRate')?.metricsIndex;
  let L = D.activityDetailMetrics; L = L.slice(Math.floor(L.length * from), Math.ceil(L.length * to));
  for (const x of L) { x.metrics[ts] += s * 1000; if (!hr && h != null) x.metrics[h] = null; }
  D.activityDetailMetrics = L; r.summary.activityId = id;
  const off = Date.parse(r.summary.startTimeLocal.replace(' ', 'T') + 'Z') - raw.details.activityDetailMetrics[0].metrics[ts];
  r.summary.startTimeLocal = new Date(L[0].metrics[ts] + off).toISOString().slice(0, 19).replace('T', ' '); r.splits = null; return r;
};
const last = full.sessions.at(-1), one = all.find(r => String(r.summary.activityId) === last.id), others = all.filter(r => !r.summary.startTimeLocal.startsWith(last.date));
const len = last.dur, start = { ...structuredClone(full), sessions: full.sessions.filter(s => s.date !== last.date) }, n0 = start.sessions.length;
const day = d => d.sessions.filter(s => s.date === last.date), run = (d, ig = []) => { reads = 0; return g.analyse(d, {}, () => {}, ig); };

raws = [...others, one]; let r = await run(start); const d1 = r.data;
T('première analyse : une séance ajoutée', r.added.length === 1 && d1.sessions.length === n0 + 1);
let same = true, d = d1, ig = r.ignored; for (let i = 0; i < 10; i++) { const x = await run(d, ig); if (x.added.length || x.data !== d || reads > 1) same = false; d = x.data; ig = x.ignored; }
T('10 autres appuis : rien d\'ajouté, historique inchangé', same && d.sessions.length === n0 + 1);
const old = structuredClone(d1); for (const s of old.sessions) delete s.ids; r = await run(old);
T('historique à l\'ancien format : rien recompté', !r.added.length && r.data === old);

// le décalage reste dans la journée : la deuxième sortie est placée avant la première
raws = [...others, one, copy(one, -(len + 3 * 3600), 900000001)]; r = await run(d1);
T('2e sortie le même jour (3 h d\'écart) : deux séances', r.added.length === 1 && r.added[0] === '900000001' && day(r.data).length === 2 && r.data.sessions.length === n0 + 2);
const d2 = r.data; r = await run(d2); T('nouvel appui après deux sorties : rien', !r.added.length && r.data === d2);
raws.push(copy(one, -2 * (len + 3 * 3600), 900000002)); r = await run(d2); T('3e sortie le même jour : trois séances', r.added.length === 1 && day(r.data).length === 3);
raws = [...others, one, copy(one, -(len + 26 * 60), 900000003)]; r = await run(d1); T('26 min de pause : deux séances', day(r.data).length === 2);
raws = [...others, one, copy(one, -(len + 10 * 60), 900000004)]; r = await run(d1); T('10 min de pause : une séance en deux parties, annoncée', day(r.data).length === 1 && day(r.data)[0].parts === 2 && r.added.length === 1);
r = await run(r.data); T('  puis nouvel appui : rien', !r.added.length);

raws = [...others, one, copy(one, 4, 900000005, { hr: false })]; r = await run(d1);
T('même sortie enregistrée aussi par un autre appareil : comptée une fois', !r.added.length && day(r.data).length === 1 && day(r.data)[0].id === last.id && day(r.data)[0].dist === last.dist);
d = r.data; r = await run(d); T('  puis nouvel appui : rien', !r.added.length && r.data === d);
raws = [...others, copy(one, 0, 900000006)]; r = await run(d1); T('supprimée puis renvoyée avec un autre identifiant : comptée une fois', day(r.data).length === 1 && r.data.sessions.length === n0 + 1);
// deux sorties le même jour, l'une supprimée chez Garmin et une autre ajoutée : même nombre, sortie différente
raws = [...others, copy(one, -(len + 3 * 3600), 900000007)]; r = await run(d1); T('même nombre de sorties mais une différente : détectée', r.added[0] === '900000007');

// le PC doit regrouper exactement comme le téléphone
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'airlift-')), set = [one, copy(one, 4, 900000005, { hr: false }), copy(one, -(len + 3 * 3600), 900000001), copy(one, -(len + 3 * 3600), 900000008, { from: 0.1, to: 0.6 }), copy(one, -(len + 3 * 3600), 900000009, { from: 0.55 })];
set.forEach(x => fs.writeFileSync(path.join(tmp, x.summary.activityId + '.json'), JSON.stringify(x)));
const pc = JSON.parse(execFileSync('python', ['-c', 'import sys,json;sys.path.insert(0,sys.argv[1]);import garmin_running as g;g.RUNS=sys.argv[2];print(json.dumps([[x["ids"] for x in q] for q in g.load_runs()]))', path.join(root, 'scripts'), tmp]).toString());
fs.rmSync(tmp, { recursive: true });
const tel = A.groupRuns(set.sort((a, b) => String(a.summary.activityId) < String(b.summary.activityId) ? -1 : 1)).map(q => q.map(x => x.ids));
T('PC et téléphone regroupent pareil', JSON.stringify(pc) === JSON.stringify(tel) && tel.length === 2, JSON.stringify(tel.map(q => q.map(x => x.length))));
process.exit(ko ? 1 : 0);
