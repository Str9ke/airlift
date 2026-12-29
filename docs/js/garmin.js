// « Analyser ma sortie » : lit les nouvelles séances chez Garmin depuis le téléphone, sans PC ni IA.
// L'accès au compte vit dans la partie Android (GarminAccess.java), chiffré par la puce de sécurité du téléphone et
// ouvert par empreinte ou code. Cette page ne voit jamais les jetons : elle demande des lectures, une liste fermée
// d'adresses est acceptée côté Android. L'analyse et le rapport sont calculés ici, sur le téléphone.
import { integrate, groupRuns, RUN_TYPES } from './analyse.js';
import { meteoOf, openMeteo, place } from './meteo.js';

const N = () => (typeof window !== 'undefined' && window.AirLiftNative) || null;
/** 'web' : pas dans l'appli Android ; 'old' : appli trop ancienne ; sinon l'état de l'accès. */
export function state() {
  const n = N(); if (!n) return { mode: 'web' }; if (!n.garminState) return { mode: 'old' };
  try { return { mode: 'ok', ...JSON.parse(n.garminState()) }; } catch (e) { return { mode: 'old' }; }
}

// ---------------------------------------------------------------- appels asynchrones vers Android
let seq = 0; const wait = new Map();
if (typeof window !== 'undefined') window.airliftGarmin = (id, ok, body) => { const w = wait.get(id); if (!w) return; wait.delete(id); clearTimeout(w.t); ok ? w.res(body) : w.rej(Object.assign(new Error(body), { native: true })); };
const call = (name, ms, ...a) => new Promise((res, rej) => {
  const id = ++seq; wait.set(id, { res, rej, t: setTimeout(() => { wait.delete(id); rej(new Error('Garmin ne répond pas.')); }, ms) });
  N()[name](id, ...a);
});
export const link = () => call('garminLink', 6e5);
export const unlock = () => call('garminUnlock', 12e4);
export const unlink = () => N().garminUnlink();
export const openGarminApp = () => N()?.openGarminConnect?.();
export const canPrint = () => !!N()?.printReport;
export const print = (title, html) => N().printReport(title, html);
const get = async path => { const t = await call('garminGet', 6e4, path); return t ? JSON.parse(t) : null; };
const soft = p => p.catch(() => null);

const dayOf = a => a.startTimeLocal.slice(0, 10);
const recentRuns = async () => (await get('activitylist-service/activities/search/activities?start=0&limit=30')).filter(a => RUN_TYPES.includes(a.activityType?.typeKey));

/** Identifiants Garmin déjà comptés dans une séance. */
export const idsOf = s => (s.ids || [s.id]).map(String);
/**
 * Jours où Garmin a un enregistrement jamais compté. La comparaison se fait sur l'identifiant unique de chaque
 * enregistrement : relancer l'analyse ne recompte rien, deux sorties du même jour restent deux séances.
 */
export function missingDays(data, runs, ignored = []) {
  const known = new Set(ignored.map(String)), loose = {}, dates = new Set(data.sessions.map(s => s.date));
  for (const s of data.sessions) { for (const id of idsOf(s)) known.add(id); if (!s.ids && s.parts > 1) loose[s.date] = (loose[s.date] || 0) + s.parts - 1; } // ancien format : seul le nombre était noté
  const seen = {}, fresh = {};
  for (const a of runs) { const d = dayOf(a); (seen[d] ||= []).push(a); if (!known.has(String(a.activityId))) fresh[d] = (fresh[d] || 0) + 1; }
  // la page de 30 activités peut couper le jour le plus ancien : il n'est jugé que s'il est absent
  const old = Object.keys(seen).sort()[0];
  return Object.keys(fresh).filter(d => d === old ? !dates.has(d) : fresh[d] > (loose[d] || 0)).sort();
}

async function raw(a) {
  const id = a.activityId, [splits, details] = await Promise.all([soft(get(`activity-service/activity/${id}/splits`)), get(`activity-service/activity/${id}/details?maxChartSize=100000&maxPolylineSize=0`)]);
  return { summary: a, splits: splits || {}, details };
}
async function restingHr(day, name) {
  const r = await soft(get(`userstats-service/wellness/daily/${encodeURIComponent(name)}?fromDate=${day}&untilDate=${day}&metricId=60`));
  return r?.allMetrics?.metricsMap?.WELLNESS_RESTING_HEART_RATE?.[0]?.value ?? null;
}
async function addMeteo(meteo, data, raws) {
  for (const g of groupRuns(raws)) {
    const x = data.sessions.find(s => s.id === String(g[0].a.activityId)); if (!x) continue;
    const p = place(g), [w, h] = await Promise.all([soft(get(`activity-service/activity/${x.id}/weather`)), p ? soft(openMeteo(p, g[0].s.ts[0])) : null]);
    const m = meteoOf(g, x, w, h, data.athlete.weight || 80); if (m.n || !meteo[x.id]?.n) meteo[x.id] = m;
  }
}

/**
 * Cherche les séances absentes de l'analyse et les ajoute.
 * @returns {{ data, meteo, added: string[], last: object|null, late: boolean }} added vide : rien de nouveau chez Garmin.
 */
export async function analyse(data, meteo, say = () => {}, ignored = []) {
  say('Recherche de ta sortie…');
  const runs = await recentRuns(), days = missingDays(data, runs, ignored).slice(-6);
  meteo = { ...meteo };
  if (!days.length) {
    // séance analysée par le PC mais sans météo (ou météo indisponible la dernière fois) : on la complète
    const x = data.sessions.filter(s => !meteo[s.id]?.n && Date.now() - Date.parse(s.date) < 5 * 864e5 && s.stream).at(-1);
    if (x) { say('Météo…'); await addMeteo(meteo, data, await Promise.all(runs.filter(a => dayOf(a) === x.date).map(raw))); }
    return { data, meteo, added: [], last: runs[0] || null, ignored };
  }
  const todo = runs.filter(a => days.includes(dayOf(a))); say(todo.length > 1 ? `Téléchargement de ${todo.length} enregistrements…` : 'Téléchargement de la séance…');
  const raws = []; for (const a of todo) raws.push(await raw(a));
  const rhr = {}; for (const d of days) { const v = await restingHr(d, todo[0].ownerDisplayName); if (v) rhr[d] = v; }
  say('Analyse…');
  const r = integrate(data, raws, rhr), before = new Map(data.sessions.map(s => [s.id, s.parts || 1])), now = new Map(r.data.sessions.map(s => [s.id, s.parts]));
  say('Météo et vent…'); await addMeteo(meteo, r.data, raws);
  // enregistrement vide ou illisible : on ne le redemande pas à chaque appui
  const used = new Set(groupRuns(raws).flat().flatMap(x => x.ids));
  return { data: r.data, meteo, added: r.added.filter(id => before.get(id) !== now.get(id)), last: runs[0], ignored: [...ignored, ...todo.map(a => String(a.activityId)).filter(id => !used.has(id))].slice(-40) };
}
