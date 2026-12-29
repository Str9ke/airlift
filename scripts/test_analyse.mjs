// Compare le moteur du téléphone (docs/js/analyse.js) à celui du PC (running.json) sur tout l'historique local.
//   python scripts/garmin_running.py --local --hors-ligne   puis   node scripts/test_analyse.mjs
import fs from 'fs'; import path from 'path'; import { fileURLToPath, pathToFileURL } from 'url';
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..'), base = path.join(root, 'data', 'garmin');
const A = await import(pathToFileURL(path.join(root, 'docs/js/analyse.js')));
const ref = JSON.parse(fs.readFileSync(path.join(base, 'running.json'), 'utf8'));
const raws = fs.readdirSync(path.join(base, 'runs')).map(f => JSON.parse(fs.readFileSync(path.join(base, 'runs', f), 'utf8')));
const diffs = [], cmp = (a, b, p) => {
  if (a && b && typeof a === 'object' && typeof b === 'object') { for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) cmp(a[k], b[k], p + '.' + k); return; }
  if ((a ?? null) !== (b ?? null)) diffs.push([p, a, b]);
};
let t = Date.now(); const groups = A.groupRuns(raws), rhr = Object.fromEntries(ref.athlete.rhr), hrmax = A.hrMaxOf(groups);
const ctx = { hrmax, rhr, rhrDefault: A.median(Object.values(rhr)) }, ss = groups.map(g => A.analyseSession(g, ctx)), { best, recs } = A.compare(ss, ctx);
cmp(ref.athlete.hrmax, hrmax, 'hrmax'); cmp(ref.sessions, ss, 's'); cmp(ref.summary, A.summary(ss, best, recs), 'summary');
console.log(`${ss.length} séances recalculées en ${Date.now() - t} ms ; écarts : ${diffs.length}`);
// intégration : on retire chaque jour récent, puis on l'ajoute comme le ferait le téléphone
let ko = 0; const days = [...new Set(ref.sessions.map(s => s.date))].slice(-12);
for (const d of days) {
  const old = structuredClone(ref); old.sessions = old.sessions.filter(s => s.date !== d);
  const r = A.integrate(old, raws.filter(x => x.summary.startTimeLocal.startsWith(d)), { [d]: rhr[d] }), n0 = diffs.length;
  cmp(ref.sessions, r.data.sessions, 'ajout ' + d); cmp(ref.summary, r.data.summary, 'ajout ' + d); if (diffs.length > n0) ko++;
}
console.log(`ajout d'un jour, ${days.length} essais, ${ko} en écart`);
for (const x of diffs.slice(0, 25)) console.log(...x.map(y => typeof y === 'string' ? y : JSON.stringify(y)));
process.exit(diffs.length ? 1 : 0);
