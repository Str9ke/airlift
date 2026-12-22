#!/usr/bin/env python3
"""Rapport local de comparaison des 4x4 : dernier, précédent et meilleur (graphiques détaillés).

    python scripts/rapport_4x4.py              dernier 4x4 vs précédent vs meilleur
    python scripts/rapport_4x4.py 2026-12-22   un 4x4 précis vs le précédent et le meilleur

Lit data/garmin/running.json (préparé par garmin_running.py) et écrit data/rapports/4x4-<date>.html,
qui s'ouvre dans le navigateur. Fichier local uniquement : jamais publié ni versionné.
"""
import html
import json
import os
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
COL = ["#3987e5", "#d95926", "#199e70", "#b464d6"]  # palette de l'appli (validée daltonisme, thème sombre)
W = 680


def fr(x, d=1):
    return "–" if x is None else f"{x:.{d}f}".replace(".", ",")


def frdate(iso):
    y, m, d = iso.split("-")
    mois = ["janv.", "févr.", "mars", "avr.", "mai", "juin", "juil.", "août", "sept.", "oct.", "nov.", "déc."][int(m) - 1]
    return f"{int(d)} {mois} {y}"


def mmss(s):
    s = int(round(s or 0))
    return f"{s // 60}:{s % 60:02d}"


def ticks(lo, hi, n=4):
    import math
    span = (hi - lo) or 1
    st0 = span / n
    mag = 10 ** math.floor(math.log10(st0))
    st = next(k * mag for k in (1, 2, 2.5, 5, 10) if k * mag >= st0)
    v = math.ceil(lo / st) * st
    out = []
    while v <= hi + 1e-9:
        out.append(round(v, 6))
        v += st
    return out


def legend(names):
    return '<div class="lg">' + "".join(f'<span><i style="background:{COL[i]}"></i>{html.escape(n)}</span>' for i, n in enumerate(names)) + "</div>"


def bars(groups, series, unit, dec=1, zero=True, h=220, signed=False):
    """Barres groupées ancrées à zéro ; infobulle native au survol (title)."""
    m = {"l": 46, "r": 8, "t": 18, "b": 26}
    vals = [v for s in series for v in s["v"] if v is not None]
    if not vals:
        return ""
    lo = min(0, min(vals)) if (zero or signed) else min(vals)
    hi = max(0, max(vals)) if signed else max(vals)
    pad = (hi - lo) * 0.1 or 1
    hi += pad
    if signed and lo < 0:
        lo -= pad
    Y = lambda v: m["t"] + (1 - (v - lo) / (hi - lo)) * (h - m["t"] - m["b"])
    gw = (W - m["l"] - m["r"]) / len(groups)
    bw = min(34, (gw - 16) / len(series) - 3)
    o = [f'<svg viewBox="0 0 {W} {h}" width="100%" role="img">']
    for t in ticks(lo, hi):
        o.append(f'<line x1="{m["l"]}" x2="{W - m["r"]}" y1="{Y(t):.1f}" y2="{Y(t):.1f}" class="g"/><text x="{m["l"] - 6}" y="{Y(t) + 4:.1f}" class="ax" text-anchor="end">{fr(t, 0 if abs(t) >= 10 or t == int(t) else 1)}</text>')
    o.append(f'<line x1="{m["l"]}" x2="{W - m["r"]}" y1="{Y(0 if (zero or signed) else lo):.1f}" y2="{Y(0 if (zero or signed) else lo):.1f}" class="base"/>')
    for gi, g in enumerate(groups):
        x0 = m["l"] + gi * gw + (gw - len(series) * (bw + 3)) / 2
        o.append(f'<text x="{m["l"] + gi * gw + gw / 2:.1f}" y="{h - 7}" class="ax" text-anchor="middle">{html.escape(g)}</text>')
        for si, s in enumerate(series):
            v = s["v"][gi]
            if v is None:
                continue
            x = x0 + si * (bw + 3)
            y0, y1 = (Y(0) if (zero or signed) else Y(lo)), Y(v)
            top, hh = min(y0, y1), abs(y0 - y1)
            o.append(f'<rect x="{x:.1f}" y="{top:.1f}" width="{bw:.1f}" height="{max(1, hh):.1f}" rx="3" fill="{COL[si]}"><title>{html.escape(s["n"])} · {html.escape(g)} : {fr(v, dec)} {unit}</title></rect>')
            o.append(f'<text x="{x + bw / 2:.1f}" y="{(top - 4) if v >= 0 else (top + hh + 11):.1f}" class="bv" text-anchor="middle">{fr(v, dec)}</text>')
    o.append("</svg>")
    return "".join(o)


def lines(xlabels, series, unit, dec=1, h=230, seps=None, ref=None):
    """Courbes (même axe) ; points marqués, valeurs au survol ; séparateurs verticaux entre intervalles."""
    m = {"l": 46, "r": 40, "t": 14, "b": 28}
    vals = [v for s in series for v in s["v"] if v is not None] + ([ref[0]] if ref else [])
    lo, hi = min(vals), max(vals)
    pad = (hi - lo) * 0.1 or 1
    lo -= pad
    hi += pad
    n = len(xlabels)
    X = lambda i: m["l"] + (i + 0.5) / n * (W - m["l"] - m["r"])
    Y = lambda v: m["t"] + (1 - (v - lo) / (hi - lo)) * (h - m["t"] - m["b"])
    o = [f'<svg viewBox="0 0 {W} {h}" width="100%" role="img">']
    for t in ticks(lo, hi):
        o.append(f'<line x1="{m["l"]}" x2="{W - m["r"]}" y1="{Y(t):.1f}" y2="{Y(t):.1f}" class="g"/><text x="{m["l"] - 6}" y="{Y(t) + 4:.1f}" class="ax" text-anchor="end">{fr(t, 0 if hi - lo >= 5 else 1 if hi - lo >= 0.5 else 2)}</text>')
    for k in seps or []:
        xs = (X(k - 1) + X(k)) / 2
        o.append(f'<line x1="{xs:.1f}" x2="{xs:.1f}" y1="{m["t"]}" y2="{h - m["b"]}" class="sep"/>')
    step = max(1, n // 10)
    for i, lab in enumerate(xlabels):
        if i % step == 0 or n <= 16:
            o.append(f'<text x="{X(i):.1f}" y="{h - 8}" class="ax" text-anchor="middle">{html.escape(lab)}</text>')
    if ref:
        o.append(f'<line x1="{m["l"]}" x2="{W - m["r"]}" y1="{Y(ref[0]):.1f}" y2="{Y(ref[0]):.1f}" class="ref"/><text x="{W - m["r"]}" y="{Y(ref[0]) - 5:.1f}" class="reft" text-anchor="end">{html.escape(ref[1])}</text>')
    for si, s in enumerate(series):
        pts = [(X(i), Y(v), v, i) for i, v in enumerate(s["v"]) if v is not None]
        if not pts:
            continue
        # segments coupés aux changements d'intervalle (pas de trait par-dessus les récupérations)
        d, prev = "", None
        for x, y, v, i in pts:
            cut = prev is None or (seps and any(prev < k <= i for k in seps)) or i - prev > 1
            d += f'{"M" if cut else "L"}{x:.1f},{y:.1f}'
            prev = i
        c = s.get("c", COL[si])
        o.append(f'<path d="{d}" fill="none" stroke="{c}" stroke-width="2.2" stroke-linejoin="round"/>')
        for x, y, v, i in pts:
            o.append(f'<circle cx="{x:.1f}" cy="{y:.1f}" r="4" fill="{c}" stroke="#141f33" stroke-width="2"><title>{html.escape(s["n"])} · {html.escape(xlabels[i])} : {fr(v, dec)} {unit}</title></circle>')
        x, y, v, i = pts[-1]
        o.append(f'<text x="{x + 8:.1f}" y="{y + 4:.1f}" class="el" fill="{c}">{html.escape(s.get("short", ""))}</text>')
    o.append("</svg>")
    return "".join(o)


def b4(x):
    return [b for b in x["blocks"] if 200 <= b["dur"] <= 280][:4]


def main():
    d = json.load(open(os.path.join(ROOT, "data", "garmin", "running.json"), encoding="utf-8"))
    ss = d["sessions"]
    fours = [x for x in ss if x["kind"] in ("4x4", "4x4part")]
    want = next((a for a in sys.argv[1:] if not a.startswith("--")), None)
    A = next((x for x in reversed(fours) if not want or x["date"] == want), None)
    if not A:
        raise SystemExit("Aucun 4x4 trouvé.")
    B = next((x for x in reversed(fours) if x["date"] < A["date"]), None)
    best = next(x for x in ss if x["id"] == d["summary"]["best4x4"])
    S = [A] + ([B] if B else []) + ([best] if best not in (A, B) else [])
    names = [f"{'Dernier' if i == 0 else 'Précédent' if (x is B) else 'Meilleur'} · {frdate(x['date'])}" for i, x in enumerate(S)]
    short = ["dernier", "précédent", "meilleur"][:len(S)] if B else ["dernier", "meilleur"]
    G = ["Int. 1", "Int. 2", "Int. 3", "Int. 4"]
    hrmax = d["athlete"]["hrmax"]

    def ser(f):
        return [{"n": names[i], "v": [f(b) if b else None for b in (b4(x) + [None] * 4)[:4]]} for i, x in enumerate(S)]

    # minute par minute : 4 intervalles × 4 minutes
    mlab = [f"{i + 1}.{k + 1}" for i in range(4) for k in range(4)]

    def mser(key):
        out = []
        for i, x in enumerate(S):
            v = []
            for b in (b4(x) + [None] * 4)[:4]:
                ms = (b or {}).get("mins") or []
                v += [(ms[k][key] if k < len(ms) else None) for k in range(4)]
            out.append({"n": names[i], "v": v, "short": short[i]})
        return out

    # récupérations
    def rser(key):
        return [{"n": names[i], "v": [((b or {}).get("rec") or {}).get(key) for b in (b4(x) + [None] * 4)[:3]]} for i, x in enumerate(S)]

    eff = lambda b: (b["gap"] * 1000 / 60) / b["hr"] if b.get("hr") else None  # mètres par battement cardiaque
    evo = [x for x in fours if x.get("score")]

    # tableau récapitulatif
    def row(lbl, f, dec=1, unit=""):
        return f"<tr><td>{lbl}</td>" + "".join(f'<td class="r">{fr(f(x), dec)}{unit}</td>' for x in S) + "</tr>"
    avg = lambda x, k: sum(b[k] for b in b4(x)) / len(b4(x)) if b4(x) else None
    recs = lambda x, k: [b["rec"][k] for b in b4(x) if b.get("rec") and b["rec"].get(k) is not None]
    table = f"""<table><thead><tr><th></th>{''.join(f'<th class="r"><i class="sw" style="background:{COL[i]}"></i>{html.escape(n)}</th>' for i, n in enumerate(names))}</tr></thead><tbody>
      {row('Vitesse moyenne des intervalles (pente corrigée)', lambda x: x.get('score'), 2, ' km/h')}
      {row('% du meilleur 4x4', lambda x: x.get('pctBest') or 100, 0, ' %')}
      {row('FC moyenne des intervalles', lambda x: avg(x, 'hr'), 0, ' bpm')}
      {row('FC max atteinte', lambda x: max(b['hrMax'] for b in b4(x)), 0, ' bpm')}
      {row('Temps ≥ 90 % FC max (' + str(round(0.9 * hrmax)) + ' bpm)', lambda x: sum(b['t90'] for b in b4(x)) / 60, 1, ' min')}
      {row('Mètres par battement cardiaque', lambda x: sum(eff(b) for b in b4(x)) / 4, 2, ' m')}
      {row('Puissance moyenne', lambda x: avg(x, 'pw'), 0, ' W')}
      {row('Cadence moyenne', lambda x: avg(x, 'cad'), 0, ' pas/min')}
      {row('Baisse 1er → 4e intervalle', lambda x: (b4(x)[3]['gap'] / b4(x)[0]['gap'] - 1) * 100, 0, ' %')}
      {row('FC au départ des intervalles 2 à 4 (fin de récup)', lambda x: (sum(recs(x, 'hrEnd')) / len(recs(x, 'hrEnd'))) if recs(x, 'hrEnd') else None, 0, ' bpm')}
      {row('Allure de récupération (pente corrigée)', lambda x: (sum(recs(x, 'gap')) / len(recs(x, 'gap'))) if recs(x, 'gap') else None, 1, ' km/h')}
      {row('FC de repos du jour', lambda x: x.get('rhr'), 0, ' bpm')}
      {row('VO2max montre', lambda x: x.get('garminVo2'), 0, '')}
    </tbody></table>"""

    cards = [
        ("Vitesse par intervalle (corrigée de la pente)", "Ce que tu as réellement produit, la pente neutralisée. Barres ancrées à zéro.",
         legend(names) + bars(G, ser(lambda b: b["gap"]), "km/h", 1)),
        ("Vitesse minute par minute", "Les 4 minutes de chaque intervalle, bout à bout (1.1 = intervalle 1, minute 1). On voit où ça accélère et où ça cède.",
         legend(names) + lines(mlab, mser("gap"), "km/h", 1, seps=[4, 8, 12])),
        ("Cardio minute par minute", f"Montée du cardio dans chaque intervalle. Ligne : 90 % de ta FC max ({round(0.9 * hrmax)} bpm), la zone visée en 3e–4e minute.",
         legend(names) + lines(mlab, mser("hr"), "bpm", 0, seps=[4, 8, 12], ref=(0.9 * hrmax, "90 % FC max"))),
        ("FC moyenne par intervalle", "Pour une vitesse donnée, moins de battements = plus économique (ou moins engagé).",
         legend(names) + bars(G, ser(lambda b: b["hr"]), "bpm", 0)),
        ("Efficacité : mètres parcourus par battement cardiaque", "Vitesse corrigée de la pente ÷ cardio. Plus c'est haut, plus tu avances pour un même coût cardiaque.",
         legend(names) + bars(G, ser(eff), "m/battement", 2)),
        ("Récupérations : cardio au départ de l'intervalle suivant", "Fin des 3 min de récup. Plus bas = tu repars plus frais.",
         legend(names) + bars(["Récup 1", "Récup 2", "Récup 3"], rser("hrEnd"), "bpm", 0)),
        ("Récupérations : baisse du cardio en 60 s", "Vitesse à laquelle le cœur redescend après l'effort (dépend aussi du niveau atteint).",
         legend(names) + bars(["Récup 1", "Récup 2", "Récup 3"], rser("drop60"), "bpm", 0)),
        ("Pente moyenne de chaque intervalle", "Positif = montée. Vitesse corrigée de la pente utilisée partout ailleurs.",
         legend(names) + bars(G, ser(lambda b: b.get("grade")), "%", 1, signed=True, h=180)),
        ("Puissance par intervalle", "Puissance de course mesurée par la montre.",
         legend(names) + bars(G, ser(lambda b: b.get("pw")), "W", 0)),
        ("Évolution de tous tes 4x4", "Vitesse moyenne des 4 intervalles, corrigée de la pente. Ligne : ton meilleur.",
         lines([f"{x['date'][8:10]}/{x['date'][5:7]}/{x['date'][2:4]}" for x in evo], [{"n": "4x4", "v": [x["score"] for x in evo], "short": ""}], "km/h", 2, h=240, ref=(best["score"], f"meilleur {fr(best['score'])}"))),
    ]
    page = f"""<!doctype html><html lang="fr"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>4x4 du {frdate(A['date'])} — comparaison</title>
<style>
body{{margin:0;background:#0b1220;color:#e7edf7;font:15px/1.45 system-ui,Segoe UI,sans-serif}} main{{max-width:{W + 40}px;margin:0 auto;padding:18px}}
h1{{font-size:22px;margin:4px 0}} h2{{font-size:16px;margin:0 0 2px}} .sub{{color:#9fb0c8;font-size:13px}}
.card{{background:#141f33;border:1px solid #23314d;border-radius:16px;padding:14px 14px 8px;margin:14px 0}}
.lg{{display:flex;flex-wrap:wrap;gap:14px;font-size:12.5px;color:#c9d4e5;margin:8px 0 2px}} .lg i,.sw{{display:inline-block;width:10px;height:10px;border-radius:3px;margin-right:6px;vertical-align:-1px}}
svg text{{font-family:inherit}} .ax{{fill:#8696ae;font-size:11px}} .bv{{fill:#c9d4e5;font-size:11px;font-weight:600}} .el{{font-size:11px;font-weight:700}}
.g{{stroke:#23314d;stroke-width:1}} .base{{stroke:#3a4a66;stroke-width:1}} .sep{{stroke:#3a4a66;stroke-dasharray:3 4}} .ref{{stroke:#f5b942;stroke-dasharray:5 4}} .reft{{fill:#f5b942;font-size:11px;font-weight:700}}
table{{width:100%;border-collapse:collapse;font-size:13px;font-variant-numeric:tabular-nums}} td,th{{padding:6px 6px;border-bottom:1px solid #23314d;text-align:left}} .r{{text-align:right}} th{{color:#9fb0c8;font-weight:600}}
</style><main>
<h1>4x4 du {frdate(A['date'])}</h1>
<div class="sub">Comparé au {'4x4 précédent (' + frdate(B['date']) + ') et à ' if B else ''}ton meilleur ({frdate(best['date'])}). Vitesses corrigées de la pente. Survole un point ou une barre pour la valeur exacte.</div>
<div class="card"><h2>En chiffres</h2>{table}</div>
{''.join(f'<div class="card"><h2>{t}</h2><div class="sub">{s}</div>{c}</div>' for t, s, c in cards)}
<div class="sub" style="margin:10px 0 30px">Rapport local généré depuis tes données Garmin · {html.escape(d['generated'])} · jamais publié.</div>
</main></html>"""
    out = os.path.join(ROOT, "data", "rapports", f"4x4-{A['date']}.html")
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
