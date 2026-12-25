#!/usr/bin/env python3
"""Rapport local sur les footings nature (bois) : endurance, zones, dérive cardiaque, montées/descentes.

    python scripts/rapport_footings.py            footings nature depuis 90 jours
    python scripts/rapport_footings.py 2026-11-01 depuis une date

Recalcule à partir des données Garmin brutes (data/garmin/runs) et écrit data/rapports/footings-<date>.html.
Fichier local uniquement : jamais publié ni versionné.
"""
import datetime as dt
import html
import json
import os
import statistics as st
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import garmin_running as G  # noqa: E402
from rapport_4x4 import COL, W, bars, fr, frdate, legend, lines  # noqa: E402

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ZONES = [("Z1 récup", .70, "#6b7a93"), ("Z2 endurance", .80, "#199e70"), ("Z3 tempo", .87, "#f5b942"), ("Z4 seuil", .93, "#d95926"), ("Z5 VO2", 9, "#b464d6")]


def analyse(g, hrmax):
    a = g[0]["a"]
    s = G.prepare(g)  # cardio sans les passages non fiables (None)
    n = len(s["t"])
    hr, gap, ele = s["hr"], s["gap"], G.rolling(s["ele"], 15)
    mv = [i for i in range(n) if gap[i] > 1.3 and hr[i]]
    if n < 900 or len(mv) < 600:
        return None
    z = [0] * 5
    for i in mv:
        p = hr[i] / hrmax
        z[next(k for k, (_, lim, _) in enumerate(ZONES) if p < lim)] += 1
    w = [i for i in mv if s["t"][i] >= 600]  # dérive mesurée après 10 min d'échauffement
    # moitiés du temps de course (cardio fiable ou non), puis on ne garde que les secondes fiables
    run = [i for i in range(n) if gap[i] > 1.3 and s["t"][i] >= 600]
    mid = run[len(run) // 2]
    h1, h2 = [i for i in w if i < mid], [i for i in w if i >= mid]
    ef = lambda ix: st.mean(gap[i] for i in ix) / st.mean(hr[i] for i in ix)
    terr = {"up": [], "dn": [], "fl": []}
    for i in range(30, n - 30, 10):
        dd = s["d"][i + 15] - s["d"][i - 15]
        if gap[i] <= 1.3 or dd < 20 or not hr[i]:
            continue
        gr = (ele[i + 15] - ele[i - 15]) / dd * 100
        terr["up" if gr > 3 else "dn" if gr < -3 else "fl"].append((s["v"][i] * 3.6, gap[i] * 3.6, hr[i]))
    tm = lambda k, j: round(st.mean(x[j] for x in terr[k]), 2) if len(terr[k]) >= 3 else None
    return {
        "date": a["startTimeLocal"][:10], "place": a.get("locationName"), "dist": round(s["d"][-1]), "dur": n,
        "v": s["d"][-1] / n * 3.6, "gap": st.mean(gap[i] for i in mv) * 3.6, "hr": st.mean(hr[i] for i in mv), "hrMax": max(x for x in hr if x), "bad": sum(b - a for a, b, _ in s["bad"]) / 60,
        "gain": sum(max(0, ele[i] - ele[i - 1]) for i in range(1, n)), "z": [x / sum(z) * 100 for x in z],
        "drift": (ef(h1) / ef(h2) - 1) * 100 if min(len(h1), len(h2)) >= 300 else None,
        "eff": st.mean(gap[i] * 60 for i in mv) / st.mean(hr[i] for i in mv),
        "stops": sum(1 for i in range(n) if gap[i] < 1.3) / 60,
        "cad": st.mean(x for x in s["cad"] if x) if any(s["cad"]) else None,
        "up": (tm("up", 1), tm("up", 2)), "dn": (tm("dn", 1), tm("dn", 2)), "fl": (tm("fl", 1), tm("fl", 2)),
        "lat": round(a.get("startLatitude") or 0, 2), "lon": round(a.get("startLongitude") or 0, 2),
    }


def stacked(labels, rows, h=230):
    """Barres empilées 100 % (zones cardio), 2 px d'écart entre segments, infobulle native."""
    m = {"l": 40, "r": 8, "t": 10, "b": 26}
    gw = (W - m["l"] - m["r"]) / len(labels)
    bw = min(40, gw - 8)
    Y = lambda v: m["t"] + (1 - v / 100) * (h - m["t"] - m["b"])
    o = [f'<svg viewBox="0 0 {W} {h}" width="100%" role="img">']
    for t in (0, 25, 50, 75, 100):
        o.append(f'<line x1="{m["l"]}" x2="{W - m["r"]}" y1="{Y(t):.1f}" y2="{Y(t):.1f}" class="g"/><text x="{m["l"] - 6}" y="{Y(t) + 4:.1f}" class="ax" text-anchor="end">{t} %</text>')
    for i, (lab, z) in enumerate(zip(labels, rows)):
        x = m["l"] + i * gw + (gw - bw) / 2
        acc = 0
        for k, v in enumerate(z):
            if v < 0.5:
                continue
            y0, y1 = Y(acc), Y(acc + v)
            o.append(f'<rect x="{x:.1f}" y="{y1 + 1:.1f}" width="{bw:.1f}" height="{max(0.5, y0 - y1 - 2):.1f}" rx="2" fill="{ZONES[k][2]}"><title>{lab} · {ZONES[k][0]} : {fr(v, 0)} %</title></rect>')
            acc += v
        o.append(f'<text x="{x + bw / 2:.1f}" y="{h - 8}" class="ax" text-anchor="middle">{lab}</text>')
    o.append("</svg>")
    return "".join(o)


def main():
    since = next((x for x in sys.argv[1:] if not x.startswith("--")), (dt.date.today() - dt.timedelta(days=90)).isoformat())
    d = json.load(open(os.path.join(ROOT, "data", "garmin", "running.json"), encoding="utf-8"))
    hrmax = d["athlete"]["hrmax"]
    kinds = {x["date"] + x["time"]: x["kind"] for x in d["sessions"]}
    rows = []
    for g in G.load_runs():
        a = g[0]["a"]
        if a["startTimeLocal"][:10] < since or kinds.get(a["startTimeLocal"][:10] + a["startTimeLocal"][11:16]) != "trail":
            continue
        r = analyse(g, hrmax)
        if r:
            rows.append(r)
    if not rows:
        raise SystemExit("Aucun footing nature sur la période.")
    lab = [f"{r['date'][8:10]}/{r['date'][5:7]}" for r in rows]
    z2 = (0.70 * hrmax, 0.80 * hrmax)
    ser = lambda k, n, f=None: [{"n": n, "v": [(f(r) if f else r[k]) for r in rows], "short": ""}]
    last, first = rows[-1], rows[0]
    MOIS = ["janvier", "février", "mars", "avril", "mai", "juin", "juillet", "août", "septembre", "octobre", "novembre", "décembre"]
    bym = {}
    for r in rows:
        bym.setdefault(r["date"][:7], []).append(r)
    months = [(f"{MOIS[int(k[5:7]) - 1]} {k[:4]} ({len(L)} sorties)", L) for k, L in sorted(bym.items())][-4:]
    avg = lambda L, k, j: (lambda v: st.mean(v) if v else None)([r[k][j] for r in L if r[k][j] is not None])
    table = "<table><thead><tr><th>Date</th><th>Lieu</th><th class='r'>km</th><th class='r'>Durée</th><th class='r'>Arrêts</th><th class='r'>Allure*</th><th class='r'>FC</th><th class='r'>% Z2</th><th class='r'>Dérive</th><th class='r'>m/batt.</th><th class='r'>D+</th></tr></thead><tbody>" + "".join(
        f"<tr><td>{frdate(r['date'])}</td><td>{html.escape(r['place'] or '')}</td><td class='r'>{fr(r['dist'] / 1000, 1)}</td><td class='r'>{r['dur'] // 60} min</td><td class='r'>{fr(r['stops'], 1)} min</td>"
        f"<td class='r'>{fr(r['gap'], 1)} km/h</td><td class='r'>{fr(r['hr'], 0)}{' ⚠' if r['bad'] else ''}</td><td class='r'>{fr(r['z'][1], 0)} %</td><td class='r'>{fr(r['drift'], 1)} %</td><td class='r'>{fr(r['eff'], 2)}</td><td class='r'>{fr(r['gain'], 0)} m</td></tr>"
        for r in rows) + "</tbody></table><div class='sub'>* vitesse en mouvement corrigée de la pente · dérive = perte d'efficacité (vitesse ÷ cardio) entre la 1re et la 2e moitié, après 10 min" + (" · ⚠ passages au cardio non fiable exclus (" + ", ".join(f"{r['date'][8:10]}/{r['date'][5:7]} : {fr(r['bad'], 0)} min" for r in rows if r["bad"]) + ")" if any(r["bad"] for r in rows) else "") + "</div>"
    cards = [
        ("Répartition dans les zones cardio", f"Un footing d'endurance doit être surtout en Z2 ({round(z2[0])}–{round(z2[1])} bpm, 70–80 % de ta FC max {hrmax}).",
         '<div class="lg">' + "".join(f'<span><i style="background:{c}"></i>{n}</span>' for n, _, c in ZONES) + "</div>" + stacked(lab, [r["z"] for r in rows])),
        ("Cardio moyen en mouvement", f"Bande cible du footing : {round(z2[0])}–{round(z2[1])} bpm (ligne : plafond Z2).",
         lines(lab, ser("hr", "FC moyenne"), "bpm", 0, ref=(z2[1], f"plafond Z2 {round(z2[1])}"))),
        ("Efficacité : mètres parcourus par battement", "Vitesse corrigée de la pente ÷ cardio. Monte quand l'endurance progresse (même terrain).",
         lines(lab, ser("eff", "m/battement"), "m", 2)),
        ("Dérive cardiaque (1re → 2e moitié)", "Sous 5 % : endurance solide sur la durée. Au-dessus : le cœur s'emballe en fin de sortie pour la même allure.",
         bars(lab, [{"n": "dérive", "v": [r["drift"] for r in rows]}], "%", 1, signed=True, h=200)),
        ("Temps à l'arrêt ou à la marche", "Pauses, marche, franchissements : plus c'est bas, plus la sortie est continue.",
         bars(lab, [{"n": "arrêts", "v": [r["stops"] for r in rows]}], "min", 1, h=200)),
        ("Vitesse selon le terrain (corrigée de la pente), par mois", "Plat, montées (> 3 %) et descentes (< −3 %), moyenne des sorties du mois. En descente, une vitesse corrigée plus basse que sur le plat = tu freines.",
         legend([m for m, _ in months]) + bars(["Plat", "Montées", "Descentes"], [{"n": m, "v": [avg(L, k, 0) for k in ("fl", "up", "dn")]} for m, L in months], "km/h", 1)),
        ("Cardio selon le terrain, par mois", "Même découpage. Un cardio qui bondit en montée sur un footing = tu attaques les côtes.",
         legend([m for m, _ in months]) + bars(["Plat", "Montées", "Descentes"], [{"n": m, "v": [avg(L, k, 1) for k in ("fl", "up", "dn")]} for m, L in months], "bpm", 0)),
        ("Cadence", "Pas par minute. Autour de 170–180 : foulée courte et économique sur terrain irrégulier.",
         lines(lab, ser("cad", "cadence"), "pas/min", 0)),
    ]
    page = f"""<!doctype html><html lang="fr"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Footings nature — {frdate(first['date'])} → {frdate(last['date'])}</title>
<style>
body{{margin:0;background:#0b1220;color:#e7edf7;font:15px/1.45 system-ui,Segoe UI,sans-serif}} main{{max-width:{W + 40}px;margin:0 auto;padding:18px}}
h1{{font-size:22px;margin:4px 0}} h2{{font-size:16px;margin:0 0 2px}} .sub{{color:#9fb0c8;font-size:13px}}
.card{{background:#141f33;border:1px solid #23314d;border-radius:16px;padding:14px 14px 8px;margin:14px 0;overflow-x:auto}}
.lg{{display:flex;flex-wrap:wrap;gap:14px;font-size:12.5px;color:#c9d4e5;margin:8px 0 2px}} .lg i{{display:inline-block;width:10px;height:10px;border-radius:3px;margin-right:6px;vertical-align:-1px}}
svg text{{font-family:inherit}} .ax{{fill:#8696ae;font-size:11px}} .bv{{fill:#c9d4e5;font-size:11px;font-weight:600}} .el{{font-size:11px;font-weight:700}}
.g{{stroke:#23314d}} .base{{stroke:#3a4a66}} .sep{{stroke:#3a4a66;stroke-dasharray:3 4}} .ref{{stroke:#f5b942;stroke-dasharray:5 4}} .reft{{fill:#f5b942;font-size:11px;font-weight:700}}
table{{width:100%;border-collapse:collapse;font-size:12.5px;font-variant-numeric:tabular-nums}} td,th{{padding:5px 5px;border-bottom:1px solid #23314d;text-align:left;white-space:nowrap}} .r{{text-align:right}} th{{color:#9fb0c8;font-weight:600}}
</style><main>
<h1>Footings nature</h1><div class="sub">{len(rows)} sorties, du {frdate(first['date'])} au {frdate(last['date'])}. Vitesses en mouvement, corrigées de la pente. Survole un point ou une barre pour la valeur exacte.</div>
<div class="card"><h2>Toutes les sorties</h2>{table}</div>
{''.join(f'<div class="card"><h2>{t}</h2><div class="sub">{s}</div>{c}</div>' for t, s, c in cards)}
<div class="sub" style="margin:10px 0 30px">Rapport local généré depuis tes données Garmin · jamais publié.</div></main></html>"""
    out = os.path.join(ROOT, "data", "rapports", f"footings-{last['date']}.html")
    os.makedirs(os.path.dirname(out), exist_ok=True)
    open(out, "w", encoding="utf-8").write(page)
    print("Rapport :", out)
    if "--pas-ouvrir" not in sys.argv:
        try:
            os.startfile(out)
        except Exception:
            pass


if __name__ == "__main__":
    sys.exit(main())
