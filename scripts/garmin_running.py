#!/usr/bin/env python3
"""Course à pied : récupère les sorties sur le compte Garmin, les analyse et les envoie à AirLift.

    python scripts/garmin_running.py              nouvelles sorties + analyse + envoi (dépôt privé)
    python scripts/garmin_running.py --local      analyse seulement (pas d'envoi)
    python scripts/garmin_running.py --tout       retélécharge toutes les sorties

Connexion : réutilise les jetons Garmin de l'application Sommeil
(%APPDATA%\\Sommeil\\garmin\\jetons, créés par « Connexion Garmin.cmd ») ; aucun mot de passe ici.
Données brutes : data/garmin/ (jamais versionné). Résultat : data/garmin/running.json,
envoyé dans le dépôt privé de sauvegarde (running.json) où l'onglet Running le lit.

Analyse :
- les activités d'un même jour séparées de moins de 25 min forment une seule séance
  (échauffement / bloc principal / retour au calme enregistrés à part) ;
- les blocs d'effort sont détectés sur la vitesse corrigée de la pente (GAP Garmin) et le cardio,
  pas sur les étiquettes de la montre (souvent inversées effort/récup) ;
- type de séance : 4x4 norvégien (complet, incomplet, tentative), seuil, tempo, footing (plat ou nature),
  fartlek, marche/rando ;
- VO2max estimée : relation vitesse-cardio (ACSM sur l'allure corrigée de la pente, % de FC de réserve),
  à côté de la valeur de la montre ;
- cardio non fiable (ceinture au signal dégradé) : passages repérés, signalés et exclus de tous les calculs de cardio.
"""
import argparse
import bisect
import datetime as dt
import json
import math
import os
import statistics as stx
import sys
import time

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BASE = os.path.join(ROOT, "data", "garmin")
RUNS = os.path.join(BASE, "runs")
JETONS = os.path.join(os.environ.get("APPDATA", os.path.expanduser("~")), "Sommeil", "garmin", "jetons")
REPO = "Str9ke/airlift-data"
RUN_TYPES = ("running", "trail_running", "treadmill_running", "track_running")


# ================================================================ téléchargement

def garmin():
    from garminconnect import Garmin
    g = Garmin()
    g.login(JETONS)
    return g


def download(tout=False):
    g = garmin()
    acts, start = [], 0
    while True:
        b = g.get_activities(start, 100)
        if not b:
            break
        acts += b
        start += len(b)
        if len(b) < 100:
            break
    os.makedirs(RUNS, exist_ok=True)
    json.dump(acts, open(os.path.join(BASE, "activities.json"), "w", encoding="utf-8"), indent=1, default=str)
    runs = [a for a in acts if a["activityType"]["typeKey"] in RUN_TYPES]
    new = 0
    for a in runs:
        p = os.path.join(RUNS, f"{a['activityId']}.json")
        if os.path.exists(p) and not tout:
            continue
        d = {"summary": a}
        for k, f in (("splits", lambda: g.get_activity_splits(a["activityId"])),
                     ("details", lambda: g.get_activity_details(a["activityId"], maxchart=100000, maxpoly=0))):
            try:
                d[k] = f()
            except Exception as e:  # une donnée absente ne bloque pas le reste
                d[k] = {"_erreur": str(e)}
        json.dump(d, open(p, "w", encoding="utf-8"), default=str)
        new += 1
        time.sleep(0.3)
    # profil (FC seuil, puissance seuil, poids) et FC de repos des jours de course
    prof_p = os.path.join(BASE, "profile.json")
    prof = json.load(open(prof_p, encoding="utf-8")) if os.path.exists(prof_p) else {}
    try:
        prof["profile"] = g.get_user_profile()
    except Exception:
        pass
    try:
        prof["lt"] = g.get_lactate_threshold(latest=True)
    except Exception:
        pass
    rhr = prof.get("rhr") or {}
    for day in sorted({a["startTimeLocal"][:10] for a in runs}):
        if rhr.get(day) is not None and day < (dt.date.today() - dt.timedelta(days=2)).isoformat():
            continue
        try:
            rhr[day] = g.get_rhr_day(day)["allMetrics"]["metricsMap"]["WELLNESS_RESTING_HEART_RATE"][0]["value"]
        except Exception:
            rhr.setdefault(day, None)
    prof["rhr"] = rhr
    json.dump(prof, open(prof_p, "w", encoding="utf-8"), indent=1, default=str)
    print(f"Garmin : {len(runs)} sorties de course ({new} nouvelles)")


# ================================================================ flux seconde par seconde

def stream_of(raw):
    det = raw.get("details") or {}
    if not isinstance(det, dict) or not det.get("metricDescriptors"):
        return None
    ix = {m["key"]: m["metricsIndex"] for m in det["metricDescriptors"]}
    rows = det.get("activityDetailMetrics") or []

    def col(k):
        i = ix.get(k)
        return [(r["metrics"][i] if i is not None and i < len(r["metrics"]) else None) for r in rows]
    ts = col("directTimestamp")
    s = {
        "ts": [x / 1000 if x else None for x in ts],
        "d": col("sumDistance"),
        "hr": col("directHeartRate"),
        "v": col("directSpeed"),
        "gap": col("directGradeAdjustedSpeed"),
        "ele": col("directElevation"),
        "pw": col("directPower"),
        "cad": col("directDoubleCadence") if "directDoubleCadence" in ix else col("directRunCadence"),
        "pc": col("directPerformanceCondition"),
        "resp": col("directRespirationRate"),
    }
    keep = [i for i, t in enumerate(s["ts"]) if t]
    for k in s:
        s[k] = [s[k][i] for i in keep]
    return s


def ffill(a):
    out, last = [], None
    for x in a:
        if x is not None:
            last = x
        out.append(last)
    first = next((x for x in a if x is not None), None)
    return [first if x is None else x for x in out]


def merge_streams(parts):
    """Plusieurs activités d'une même séance -> un seul flux (temps réel, distance cumulée)."""
    t0 = parts[0]["ts"][0]
    out = {k: [] for k in ("t", "d", "hr", "v", "gap", "ele", "pw", "cad", "pc", "resp")}
    d_off = 0.0
    for p in parts:
        d = ffill(p["d"])
        for i in range(len(p["ts"])):
            out["t"].append(p["ts"][i] - t0)
            out["d"].append(d_off + (d[i] or 0))
            for k in ("hr", "v", "gap", "ele", "pw", "cad", "pc", "resp"):
                out[k].append(p[k][i])
        d_off += (d[-1] or 0) if d else 0
    for k in ("hr", "ele"):
        out[k] = ffill(out[k])
    for k in ("v", "gap"):
        out[k] = [x if x is not None else 0.0 for x in out[k]]
    # au-delà de 23 km/h ce n'est plus de la course (montre restée allumée en voiture, en scooter…)
    for i in range(len(out["v"])):
        if out["v"][i] > 6.4 or out["gap"][i] > 6.4:
            out["v"][i] = out["gap"][i] = 0.0
    return out


def resample(s, step=1.0):
    """Ré-échantillonne à pas fixe (1 s) pour les fenêtres glissantes."""
    t = s["t"]
    if not t:
        return s
    n = int(t[-1] // step) + 1
    out = {k: [] for k in s}
    j = 0
    for i in range(n):
        tt = i * step
        while j + 1 < len(t) and t[j + 1] <= tt:
            j += 1
        out["t"].append(tt)
        for k in s:
            if k != "t":
                out[k].append(s[k][j])
    # trous (montre en pause) : vitesse nulle
    for i in range(n):
        tt = i * step
        k = bisect.bisect_right(t, tt) - 1
        if 0 <= k < len(t) - 1 and t[k + 1] - t[k] > 10:
            out["v"][i] = out["gap"][i] = 0.0
    return out


def rolling(a, w):
    """Moyenne glissante centrée (w échantillons)."""
    n = len(a)
    if n == 0:
        return []
    c = [0.0]
    for x in a:
        c.append(c[-1] + (x or 0))
    h = w // 2
    return [(c[min(n, i + h + 1)] - c[max(0, i - h)]) / (min(n, i + h + 1) - max(0, i - h)) for i in range(n)]


def rolling_hr(a, w):
    """Comme rolling, pour un cardio à trous : None si moins de 60 % de valeurs fiables dans la fenêtre."""
    n = len(a)
    c, k = [0.0], [0]
    for x in a:
        c.append(c[-1] + (x or 0))
        k.append(k[-1] + (1 if x else 0))
    h = w // 2
    out = []
    for i in range(n):
        lo, hi = max(0, i - h), min(n, i + h + 1)
        m = k[hi] - k[lo]
        out.append((c[hi] - c[lo]) / m if m and m >= 0.6 * (hi - lo) else None)
    return out


def mean(a):
    a = [x for x in a if x is not None]
    return sum(a) / len(a) if a else None


def r1(x, n=1):
    return None if x is None else round(x, n)


# ================================================================ fiabilité du cardio

def solve(A, b):
    """Petit système linéaire (pivot de Gauss)."""
    n = len(b)
    M = [r[:] + [x] for r, x in zip(A, b)]
    for i in range(n):
        p = max(range(i, n), key=lambda k: abs(M[k][i]))
        M[i], M[p] = M[p], M[i]
        if abs(M[i][i]) < 1e-9:
            return None
        for k in range(n):
            if k != i:
                f = M[k][i] / M[i][i]
                M[k] = [x - f * y for x, y in zip(M[k], M[i])]
    return [M[i][n] / M[i][i] for i in range(n)]


def runs_of(flags, start=0):
    """Plages [a, b) où flags est vrai, à partir de start."""
    out, a = [], None
    for i in range(start, len(flags) + 1):
        on = i < len(flags) and flags[i]
        if on and a is None:
            a = i
        if not on and a is not None:
            out.append((a, i))
            a = None
    return out


def bad_hr(s):
    """Passages où la ceinture cardio lit trop haut -> [(a, b, écart en bpm)].

    La ceinture calcule la respiration à partir des battements : quand son signal se dégrade, la respiration
    disparaît du fichier. Seul, ce trou ne prouve rien (le cardio reste souvent juste). On exige en plus que le
    cardio lu s'écarte nettement de celui attendu pour l'effort (puissance lissée + durée, appris sur les passages
    fiables de la même séance), par rapport aux instants fiables juste avant et juste après.
    Sans ceinture (cardio au poignet), pas de respiration, donc pas de contrôle possible.
    """
    n = len(s["hr"])
    resp = s.get("resp") or []
    if n < 900 or s["hr"][0] is None or not any(resp):
        return []
    src = [x or 0 for x in s["pw"]] if sum(1 for x in s["pw"] if x) > n * 0.5 else [x * 100 for x in s["gap"]]
    eff, v = [], src[0]
    for x in src:  # le cardio suit l'effort avec ~40 s de retard
        v += (x - v) / 40
        eff.append(v)
    ok, last = [], -99
    for i in range(n):  # le cardio affiché met ~45 s à redevenir juste après le retour du signal
        if not resp[i]:
            last = i
        ok.append(i - last > 45)
    fit = [i for i in range(240, n) if ok[i]]
    if len(fit) < 480:
        return []
    X = [(1.0, eff[i] / 100, i / 3600) for i in fit]
    A = [[sum(r[j] * r[k] for r in X) + (1e-3 * len(X) if j == k == 2 else 0) for k in range(3)] for j in range(3)]
    c = solve(A, [sum(r[j] * s["hr"][i] for r, i in zip(X, fit)) for j in range(3)])
    if not c or not -5 <= c[1] <= 40:  # relation effort-cardio incohérente (marche, puissance absente) : on s'abstient
        return []
    res = [s["hr"][i] - (c[0] + c[1] * eff[i] / 100 + c[2] * i / 3600) for i in range(n)]
    r60 = [x - 500 for x in rolling([x + 500 for x in res], 60)]
    spans = []
    for a, b in runs_of([not x for x in resp], 60):
        if b - a < 30:
            continue
        if spans and a - spans[-1][1] < 60:
            spans[-1][1] = b
        else:
            spans.append([a, b])
    out = []
    for a, b in spans:
        near = [res[i] for i in range(max(0, a - 120), a) if ok[i]][-60:] + [res[i] for i in range(b, min(n, b + 180)) if ok[i]][:60]
        ref = mean(near) or 0
        parts = [(x + a, y + a) for x, y in runs_of([r60[i] - ref >= 5 for i in range(a, b)])]
        parts = [(x, y) for x, y in parts if y - x >= 40 and max(r60[x:y]) - ref >= 10]
        if not parts:
            continue
        if sum(y - x for x, y in parts) >= 0.4 * (b - a):
            e = b  # tout le passage est douteux, plus le temps que l'affichage redescende
            while e < n and e - b < 60 and res[e] - ref > 5:
                e += 1
            parts = [(a, e)]
        else:
            parts = [(max(a, x - 15), min(b, y + 15)) for x, y in parts]
        out += [(x, y, mean(res[x:y]) - ref) for x, y in parts]
    return out


def prepare(group):
    """Flux d'une séance à 1 s ; « hr » sans les passages non fiables (None), « hrRaw » tel que lu par la montre."""
    s = resample(merge_streams([x["s"] for x in group]))
    s["hrRaw"] = s["hr"]
    s["bad"] = bad_hr(s)
    if s["bad"]:
        s["hr"] = s["hrRaw"][:]
        for a, b, _ in s["bad"]:
            s["hr"][a:b] = [None] * (b - a)
    return s


# ================================================================ statistiques d'un segment

def seg_stats(s, a, b, ctx):
    """Statistiques du segment [a, b) (indices du flux à 1 s)."""
    if b - a < 5:
        return None
    hr = s["hr"][a:b]
    dist = s["d"][b - 1] - s["d"][a]
    dur = b - a
    ele = rolling(s["ele"], 15)[a:b] if s["ele"] and s["ele"][0] is not None else []
    gain = sum(max(0, ele[i] - ele[i - 1]) for i in range(1, len(ele))) if ele else None
    loss = sum(max(0, ele[i - 1] - ele[i]) for i in range(1, len(ele))) if ele else None
    gap = mean(s["gap"][a:b])
    v = dist / dur if dur else 0
    hr_end = mean(hr[-60:])
    out = {
        "a": a, "b": b, "dur": dur, "dist": round(dist), "v": r1(v * 3.6, 2), "gap": r1((gap or 0) * 3.6, 2),
        "hr": r1(mean(hr), 0), "hrMax": max(x for x in hr if x is not None) if any(hr) else None, "hrEnd": r1(hr_end, 0),
        "hrStart": hr[0], "hrOk": round(sum(1 for x in hr if x) / len(hr), 2), "pw": r1(mean([x for x in s["pw"][a:b] if x]), 0), "cad": r1(mean([x for x in s["cad"][a:b] if x]), 0),
        "gain": r1(gain, 0), "loss": r1(loss, 0), "net": r1((ele[-1] - ele[0]) if ele else None, 1),
    }
    out["grade"] = r1(out["net"] / dist * 100, 1) if out["net"] is not None and dist > 50 else None
    # par minute : vitesse corrigée de la pente et cardio
    mins = []
    for k in range(a, b, 60):
        e = min(b, k + 60)
        if e - k < 30:
            break
        d = s["d"][e - 1] - s["d"][k]
        mins.append({"gap": r1(mean(s["gap"][k:e]) * 3.6, 2), "v": r1(d / (e - k) * 3.6, 2), "hr": r1(mean(s["hr"][k:e]), 0),
                     "ele": r1((ele[e - 1 - a] - ele[k - a]) if ele else None, 1)})
    out["mins"] = mins
    # temps à haute intensité (≥ 90 % FCmax) et zone 4x4 (≥ 85 %)
    out["t90"] = sum(1 for x in hr if x and x >= 0.9 * ctx["hrmax"])
    out["t85"] = sum(1 for x in hr if x and x >= 0.85 * ctx["hrmax"])
    return out


def vo2_from(gap_kmh, hr, rhr, hrmax):
    """VO2max estimée : coût ACSM de la course à plat (allure corrigée de la pente) / % de FC de réserve."""
    if not gap_kmh or not hr or not rhr:
        return None
    hrr = (hr - rhr) / (hrmax - rhr)
    if hrr < 0.65 or hrr > 1.0:
        return None
    vo2 = 3.5 + 0.2 * gap_kmh * 1000 / 60
    return 3.5 + (vo2 - 3.5) / hrr


def best_window(s, w):
    """Meilleure vitesse corrigée de la pente tenue pendant w secondes, avec son cardio."""
    n = len(s["gap"])
    if n < w:
        return None
    c = [0.0]
    for x in s["gap"]:
        c.append(c[-1] + x)
    best, bi = -1, 0
    for i in range(0, n - w + 1):
        m = c[i + w] - c[i]
        if m > best:
            best, bi = m, i
    return {"w": w, "gap": r1(best / w * 3.6, 2), "hr": r1(mean(s["hr"][bi:bi + w]), 0), "a": bi,
            "dist": round(s["d"][bi + w - 1] - s["d"][bi])}


def speed_at_hr(s, target=150, rhr=None):
    """Vitesse (corrigée de la pente) attendue à un cardio donné : régression sur des minutes stables."""
    xs, ys = [], []
    gap60, hr60 = rolling(s["gap"], 60), rolling_hr(s["hr"], 60)
    for i in range(300, len(gap60), 30):  # après 5 min (cardio stabilisé)
        if gap60[i] > 1.4 and hr60[i] and 115 <= hr60[i] <= 175:
            xs.append(hr60[i])
            ys.append(gap60[i])
    if len(xs) < 8 or max(xs) - min(xs) < 6:
        if len(xs) >= 8 and abs(stx.mean(xs) - target) < 8:
            return r1(stx.mean(ys) * 3.6 * (1 + 0.012 * (target - stx.mean(xs))), 2)
        return None
    mx, my = stx.mean(xs), stx.mean(ys)
    sxx = sum((x - mx) ** 2 for x in xs)
    slope = sum((x - mx) * (y - my) for x, y in zip(xs, ys)) / sxx
    if slope <= 0:
        return r1(my * 3.6 * (1 + 0.012 * (target - mx)), 2)
    if not (min(xs) - 10 <= target <= max(xs) + 10):
        return None
    return r1((my + slope * (target - mx)) * 3.6, 2)


# ================================================================ détection des blocs d'effort

def lap_bounds(laps, s_t, offset):
    """Tours de la montre -> indices du flux à 1 s."""
    out = []
    for l in laps:
        try:
            st = dt.datetime.fromisoformat(l["startTimeGMT"].replace("Z", "")).replace(tzinfo=dt.timezone.utc).timestamp()
        except Exception:
            continue
        a = int(round(st - offset))
        b = a + int(round(l.get("elapsedDuration") or l.get("duration") or 0))
        out.append({"a": max(0, a), "b": min(len(s_t), b), "type": l.get("intensityType"), "dur": round(l.get("duration") or 0),
                    "step": l.get("wktStepIndex")})
    return [x for x in out if x["b"] - x["a"] > 3]


def detect_blocks(s, laps, ctx):
    """Blocs d'effort (indices) et structure annoncée par la montre."""
    gap30 = rolling(s["gap"], 30)
    moving = [x for x in gap30 if x > 1.2]
    easy = stx.median(moving) if moving else 2.5
    planned = None
    blocks = []
    ref_easy = [mean(s["gap"][l["a"]:l["b"]]) for l in laps if l["type"] in ("WARMUP", "COOLDOWN") and l["b"] - l["a"] > 60]
    n_act = len([l for l in laps if l["type"] == "ACTIVE"])
    for l in laps:
        if l["type"] == "REST":
            l["type"] = "RECOVERY"
    n_rec = len([l for l in laps if l["type"] == "RECOVERY"])
    prog = [l for l in laps if l["type"] == "ACTIVE" and l["step"] is not None and l["b"] - l["a"] >= 30]
    if len(prog) >= 3 and n_rec == 0:
        # effort continu programmé (ex. « 20 min Max » : tours de 4 min sans récupération) -> un seul bloc
        a, b, step = prog[0]["a"], prog[0]["b"], prog[0]["step"]
        for l in prog[1:]:
            if l["a"] - b <= 10 and l["step"] == step:
                b = l["b"]
        planned = {"n": 1, "work": b - a, "rest": 0, "swapped": False, "continuous": True}
        if ref_easy:
            easy = stx.median([x for x in ref_easy if x]) or easy
        return [(a, b)], planned, easy
    wl = [l for l in laps if l["type"] in ("ACTIVE", "RECOVERY") and 120 <= l["dur"] <= 330]
    if n_act >= 2 and n_rec >= 2 and len(wl) >= 4:
        # séance programmée : les tours « effort » sont ceux du groupe nettement plus rapide (la montre inverse parfois)
        act = [l for l in wl if l["type"] == "ACTIVE"]
        rec = [l for l in wl if l["type"] == "RECOVERY"]
        sp = lambda L: stx.mean([mean(s["gap"][l["a"]:l["b"]]) or 0 for l in L]) if L else 0
        swap = sp(rec) > sp(act) * 1.05
        work, rest = (rec, act) if swap else (act, rec)
        planned = {"n": len(work), "work": round(stx.median([l["dur"] for l in work])),
                   "rest": round(stx.median([l["dur"] for l in rest])) if rest else 0, "swapped": swap}
        blocks = [(l["a"], l["b"]) for l in work]
        if ref_easy:
            easy = stx.median([x for x in ref_easy if x]) or easy
        return blocks, planned, easy
    # sortie libre : accélérations nettes (≥ 15 % au-dessus de l'allure habituelle) d'au moins 75 s
    thr = easy * 1.15
    i, n = 0, len(gap30)
    while i < n:
        if gap30[i] >= thr:
            j = i
            while j < n and (gap30[j] >= thr * 0.94 or (j + 15 < n and max(gap30[j:j + 15]) >= thr)):
                j += 1
            if j - i >= 75:
                blocks.append((i, j))
            i = j + 1
        else:
            i += 1
    return blocks, None, easy


def judge_block(st, ref, ctx, easy):
    """Le bloc a-t-il été tenu ? -> statut, seconde de lâchage, commentaire."""
    mins = st["mins"]
    hard_hr = 0.85 * ctx["hrmax"]
    # lâchage : la vitesse corrigée de la pente retombe à l'allure facile pendant ≥ 25 s
    s = ctx["s"]
    gap15 = rolling(s["gap"][st["a"]:st["b"]], 15)
    target = max(easy * 1.12, (ref or 0) * 0.9) if ref else easy * 1.12
    drop_at = None
    run = 0
    for k, g in enumerate(gap15):
        if g < easy * 1.04:
            run += 1
            if run >= 25:
                drop_at = k - 24
                break
        else:
            run = 0
    sustained = sum(1 for g in gap15 if g >= target * 0.97)
    # cardio en grande partie non fiable : on juge l'intensité à la vitesse seule
    intense = (st["gap"] or 0) / 3.6 >= easy * 1.1 and (st["hrOk"] < 0.5 or (st["hrMax"] or 0) >= hard_hr)
    if not intense:
        status = "soft"
    elif drop_at is not None and drop_at < st["dur"] - 20:
        status = "cracked"
    elif mins and len(mins) >= 3 and mins[-1]["gap"] and mins[0]["gap"] and mins[-1]["gap"] < mins[0]["gap"] * 0.88:
        status = "faded"
    else:
        status = "held"
    return {"status": status, "dropAt": drop_at, "sustained": sustained, "target": r1(target * 3.6, 2)}


# ================================================================ séances

def drop_twins(acts):
    """Même sortie enregistrée deux fois (montre + téléphone, import) : les horaires se recouvrent. On garde la plus complète."""
    span = lambda x: x["s"]["ts"][-1] - x["s"]["ts"][0]
    with_hr = lambda x: 1 if sum(1 for h in x["s"]["hr"] if h) >= len(x["s"]["ts"]) / 2 else 0
    out = []
    for x in acts:
        i = next((i for i, y in enumerate(out) if min(x["s"]["ts"][-1], y["s"]["ts"][-1]) - max(x["s"]["ts"][0], y["s"]["ts"][0])
                  > 0.5 * min(span(x), span(y))), None)
        if i is None:
            out.append(x)
            continue
        y = out[i]
        k, d = (x, y) if (with_hr(x) - with_hr(y) or span(x) - span(y)) > 0 else (y, x)
        k["ids"] = k["ids"] + d["ids"]
        out[i] = k
    out.sort(key=lambda x: x["s"]["ts"][0])
    return out


def load_runs():
    acts = []
    for f in os.listdir(RUNS):
        raw = json.load(open(os.path.join(RUNS, f), encoding="utf-8"))
        a = raw["summary"]
        s = stream_of(raw)
        if not s or len(s["ts"]) < 10:
            continue
        acts.append({"a": a, "s": s, "laps": (raw.get("splits") or {}).get("lapDTOs") or [], "ids": [str(a["activityId"])]})
    acts.sort(key=lambda x: x["s"]["ts"][0])
    acts = drop_twins(acts)
    # même séance : même jour, moins de 25 min entre la fin de l'une et le début de la suivante
    groups = []
    for x in acts:
        if groups:
            prev = groups[-1][-1]
            gap = x["s"]["ts"][0] - prev["s"]["ts"][-1]
            if x["a"]["startTimeLocal"][:10] == prev["a"]["startTimeLocal"][:10] and 0 <= gap < 25 * 60:
                groups[-1].append(x)
                continue
        groups.append([x])
    return groups


def analyse_session(group, ctx):
    a0 = group[0]["a"]
    day = a0["startTimeLocal"][:10]
    s = prepare(group)
    t0 = group[0]["s"]["ts"][0]
    laps = []
    for x in group:
        laps += lap_bounds(x["laps"], s["t"], t0)
    rhr = ctx["rhr"].get(day) or ctx["rhr_default"]
    c = dict(ctx, s=s)
    whole = seg_stats(s, 0, len(s["t"]), c)
    blocks, planned, easy = detect_blocks(s, laps, c)
    bst = []
    for (a, b) in blocks:
        st = seg_stats(s, a, b, c)
        if st:
            bst.append(st)
    ref = max([x["gap"] for x in bst], default=0) / 3.6 if bst else None
    for st in bst:
        st.update(judge_block(st, bst[0]["gap"] / 3.6 if bst else ref, c, easy))
        # capteur cardio qui décroche (cardio qui chute alors que la vitesse tient) : pas d'estimation de VO2max
        m = st["mins"]
        st["hrGlitch"] = bool(m and len(m) >= 2 and all(x["gap"] and x["gap"] >= 0.8 * (st["gap"] or 0) for x in m) and st["hrMax"] and m[-1]["hr"] and m[-1]["hr"] < st["hrMax"] - 15 and m[-1]["gap"] and m[-1]["gap"] >= 0.95 * (st["gap"] or 0))
        st["vo2"] = None if st["hrGlitch"] or st["status"] in ("cracked", "soft") or st["dur"] < 180 or st["hrOk"] < 0.8 else r1(vo2_from(mean([m["gap"] for m in st["mins"][-2:]]) if st["mins"] else st["gap"], st["hrEnd"], rhr, ctx["hrmax"]), 1)
    # récupérations entre blocs : cardio en fin de récup, baisse de cardio en 60 s
    for i in range(len(bst) - 1):
        a, b = bst[i]["b"], bst[i + 1]["a"]
        if b - a > 20:
            hr = s["hr"][a:b]
            bst[i]["rec"] = {"dur": b - a, "hrEnd": r1(mean(hr[-15:]), 0), "drop60": r1(mean(hr[:5]) - mean(hr[55:65]), 0) if len(hr) > 65 and mean(hr[:5]) and mean(hr[55:65]) else None,
                             "gap": r1(mean(s["gap"][a:b]) * 3.6, 2)}
    dist_km = whole["dist"] / 1000
    gain_km = (whole["gain"] or 0) / max(dist_km, 0.1)
    hrmax = ctx["hrmax"]
    bw = {w: best_window(s, w) for w in (60, 240, 600, 1200, 1800)}
    # ---- type de séance
    four = [b for b in bst if 200 <= b["dur"] <= 280]
    hard4 = [b for b in four if b["status"] != "soft"]
    hard = [b for b in bst if b["status"] != "soft"]
    # 4x4 sans programme montre : au moins 3 blocs de ~4 min séparés par 2 à 5 min de récupération
    free4 = not planned and len(four) >= 3 and all(100 <= four[i + 1]["a"] - four[i]["b"] <= 300 for i in range(len(four) - 1))
    kind, label, notes = "easy", "Footing", []
    if whole["v"] < 5.5:
        kind, label = "walk", "Marche / rando"
    elif dist_km < 1.6 and whole["dur"] < 600 and len(group) == 1:
        kind, label = "short", "Sortie courte"
    elif planned and planned.get("continuous") and 600 <= planned["work"] <= 1900:
        b = bst[0] if bst else None
        mins = (b["dur"] if b else 0) / 60
        if b and b["dropAt"] is not None and b["dropAt"] < b["dur"] - 20:
            kind, label = "thresholdpart", f"Seuil {mins:.0f} min — lâché à {fmt_t(b['dropAt'])}"
            b["status"] = "cracked"
        else:
            kind, label = "threshold", f"Seuil / test {mins:.0f} min"
    elif planned and 120 <= planned["work"] < 200:
        kind, label = ("intervals", f"Intervalles {planned['n']} × {planned['work'] // 60} min") if hard else ("4x4try", "Intervalles prévus, intensité non atteinte")
        if planned.get("swapped"):
            notes.append("Tours effort/récupération inversés sur la montre : effort reconnu à la vitesse.")
    elif planned and 200 <= planned["work"] <= 280 or free4:
        held = [b for b in hard4 if b["status"] in ("held", "faded")]
        if len(hard4) == 0:
            kind, label = "4x4try", "4x4 prévu, intensité non atteinte"
        elif len(held) >= 4 and len(hard4) >= 4:
            kind, label = "4x4", "4x4 norvégien" + ("" if planned else " (libre)")
        else:
            kind, label = "4x4part", f"4x4 incomplet ({len(held)}/4 tenus)" + ("" if planned else " (libre)")
        if planned and planned.get("swapped"):
            notes.append("Tours effort/récupération inversés sur la montre : effort reconnu à la vitesse.")
        if free4:
            # 4x4 libre : on ne garde que les blocs de ~4 min (pas l'échauffement un peu rapide, pas les accélérations)
            bst = four
            notes.append("4x4 couru sans programme montre : intervalles reconnus à la vitesse et au cardio (début/fin à ±10 s près).")
    else:
        b20 = bw.get(1200)
        cont = max((b["dur"] for b in bst), default=0)
        if b20 and b20["hr"] and b20["hr"] >= 0.86 * hrmax and b20["gap"] / 3.6 >= easy * 1.05 and dist_km < 9:
            kind, label = "threshold", "Seuil (20 min)"
        elif len([b for b in hard if b["hrMax"] and b["hrMax"] >= 0.82 * hrmax]) >= 2:
            kind, label = "fartlek", "Fartlek / accélérations"
        elif whole["hr"] and whole["hr"] >= 0.85 * hrmax and whole["dur"] >= 1500:
            kind, label = "tempo", "Tempo (allure soutenue)"
        elif whole["hr"] and whole["hr"] >= 0.83 * hrmax and whole["dur"] >= 1500:
            kind, label = "steady", "Endurance active"
        elif gain_km >= 5:
            kind, label = "trail", "Footing nature (vallonné)"
        if kind in ("easy", "trail", "steady", "tempo"):
            bst = [b for b in bst if b["status"] != "soft"]  # sortie libre : on ne garde que les vraies accélérations
    for i, b in enumerate(bst):
        if b.get("hrGlitch"):
            notes.append(f"Bloc {i + 1} : le cardio chute en fin de bloc ({fr(b['hrMax'], 0)} → {fr(b['mins'][-1]['hr'], 0)} bpm) alors que la vitesse tient : capteur décroché, cardio de ce passage ignoré.")
    bad = s["bad"]
    hr_bad = None
    if bad:
        tot = sum(b - a for a, b, _ in bad)
        bias = sum((b - a) * d for a, b, d in bad) / tot
        hr_bad = {"spans": [[a, b] for a, b, _ in bad], "dur": tot, "pct": round(tot / whole["dur"] * 100), "bias": r1(bias, 0),
                  "hrWatch": r1(mean(s["hrRaw"]), 0), "hrMaxWatch": max(x for x in s["hrRaw"] if x)}
    # VO2max estimée de la séance
    vo2s = [b["vo2"] for b in bst if b.get("vo2") and b["status"] != "soft"]
    if not vo2s and kind in ("threshold", "tempo", "steady") and bw.get(1200):
        v = vo2_from(bw[1200]["gap"], bw[1200]["hr"], rhr, hrmax)
        if v:
            vo2s = [v]
    sess = {
        "id": str(a0["activityId"]), "date": day, "time": a0["startTimeLocal"][11:16], "name": (a0.get("activityName") or "").encode("utf-8", "replace").decode("utf-8"),
        "place": a0.get("locationName"), "kind": kind, "label": label, "parts": len(group), "ids": [i for x in group for i in x["ids"]],
        "dist": whole["dist"], "dur": whole["dur"], "v": whole["v"], "gap": whole["gap"], "hr": whole["hr"], "hrMax": whole["hrMax"],
        "gain": whole["gain"], "loss": whole["loss"], "gainKm": r1(gain_km, 1), "pw": whole["pw"], "cad": whole["cad"],
        "t85": whole["t85"], "t90": whole["t90"], "rhr": rhr, "easy": r1(easy * 3.6, 2),
        "teAer": r1(a0.get("aerobicTrainingEffect")), "teAn": r1(a0.get("anaerobicTrainingEffect")),
        "garminVo2": a0.get("vO2MaxValue"), "load": r1(sum(x["a"].get("activityTrainingLoad") or 0 for x in group), 0),
        "v150": speed_at_hr(s, 150), "vo2": r1(stx.median(vo2s), 1) if vo2s else None,
        "best": {str(k): v for k, v in bw.items() if v}, "planned": planned, "blocks": bst, "notes": notes,
    }
    if hr_bad:
        sess["hrBad"] = hr_bad
    # flux allégé (toutes les 5 s) pour les graphiques des séances structurées
    if kind not in ("short",):
        step = 5 if kind not in ("easy", "trail", "walk", "steady") else 15
        sess["stream"] = {
            "t": [int(x) for x in s["t"][::step]], "hr": [r1(x, 0) for x in rolling(s["hrRaw"], 5)[::step]],
            "gap": [r1(x * 3.6, 1) for x in rolling(s["gap"], 15)[::step]],
            "ele": [r1(x, 1) for x in rolling(s["ele"], 15)[::step]] if s["ele"] and s["ele"][0] is not None else [],
        }
    for b in bst:
        b.pop("a_", None)
    return sess


# ================================================================ comparaisons et verdicts

def fr(x, d=1):
    return "–" if x is None else f"{x:.{d}f}".replace(".", ",")


def frdate(iso):
    y, m, d = iso.split("-")
    return f"{int(d)}/{int(m)}/{y}"


def fmt_t(sec):
    sec = int(round(sec))
    return f"{sec // 60}:{sec % 60:02d}"


def compare(sessions, ctx):
    fours = [x for x in sessions if x["kind"] in ("4x4", "4x4part", "4x4try")]
    full = [x for x in fours if x["kind"] == "4x4"]
    for x in fours:
        bs = [b for b in x["blocks"] if 200 <= b["dur"] <= 280][:4]
        x["score"] = r1(stx.mean([b["gap"] for b in bs]), 2) if bs else None
        x["scoreHr"] = r1(mean([b["hr"] for b in bs]), 0)
    best = max(full, key=lambda x: x["score"] or 0) if full else None
    for x in fours:
        if best and x["score"]:
            x["pctBest"] = r1(x["score"] / best["score"] * 100, 0)
        verdict(x, best, ctx)
    # meilleures performances par durée tenue (toutes séances)
    recs = {}
    for w in ("60", "240", "600", "1200", "1800"):
        c = [(x["best"][w]["gap"], x) for x in sessions if w in x["best"] and x["kind"] not in ("walk",)]
        if c:
            g, x = max(c, key=lambda y: y[0])
            recs[w] = {"gap": g, "hr": x["best"][w]["hr"], "date": x["date"], "id": x["id"]}
    return best, recs


def verdict(x, best, ctx):
    """Commentaires en clair sur une séance de 4x4."""
    out = x["notes"]
    bs = [b for b in x["blocks"] if 200 <= b["dur"] <= 280][:4]
    hrmax = ctx["hrmax"]
    if not bs:
        return
    if x["kind"] == "4x4try":
        out.append(f"Structure 4x4 lancée mais aucun intervalle à haute intensité : cardio moyen {fr(x['scoreHr'], 0)} bpm "
                   f"({round((x['scoreHr'] or 0) / hrmax * 100)} % de la FC max) pour {fr(x['score'])} km/h. Séance d'endurance de fait.")
    for i, b in enumerate(bs if x["kind"] != "4x4try" else []):
        n = i + 1
        if b["status"] == "cracked":
            out.append(f"Intervalle {n} : lâché à {fmt_t(b['dropAt'])} (vitesse retombée à l'allure facile), {fmt_t(b['sustained'])} tenus à l'allure visée.")
        elif b["status"] == "faded":
            m = b["mins"]
            out.append(f"Intervalle {n} : terminé mais en baisse ({fr(m[0]['gap'])} → {fr(m[-1]['gap'])} km/h de la 1re à la dernière minute).")
        elif b["status"] == "soft":
            out.append(f"Intervalle {n} : pas à haute intensité ({fr(b['gap'])} km/h, max {fr(b['hrMax'], 0)} bpm).")
        if b.get("grade") is not None and abs(b["grade"]) >= 1.5:
            out.append(f"Intervalle {n} : {'en montée' if b['grade'] > 0 else 'en descente'} ({'+' if b['grade'] > 0 else ''}{fr(b['grade'])} %, {fr(b['gain'], 0)} m D+) : la vitesse corrigée de la pente en tient compte.")
    if len(bs) >= 2:
        g = [b["gap"] for b in bs]
        drop = (g[0] - min(g[1:])) / g[0] * 100
        if drop >= 8:
            k = g.index(min(g[1:])) + 1
            out.append(f"Le plus gros fléchissement est à l'intervalle {k} : {fr(g[k - 1])} km/h contre {fr(g[0])} au 1er (−{drop:.0f} %).")
    t90 = sum(b["t90"] for b in bs)
    out.append(f"Temps au-dessus de 90 % de la FC max ({round(0.9 * hrmax)} bpm) : {fmt_t(t90)} sur les intervalles"
               + (" — la cible du 4x4 est d'y passer l'essentiel des 3e et 4e minutes." if t90 < 240 else "."))
    if best and x is not best and x.get("pctBest"):
        dh = (x["scoreHr"] or 0) - (best["scoreHr"] or 0)
        out.append(f"Niveau : {x['pctBest']:.0f} % de ton meilleur 4x4 ({frdate(best['date'])}, {fr(best['score'])} km/h de moyenne, {fr(best['scoreHr'], 0)} bpm)"
                   + (f", avec un cardio moyen plus bas de {-dh:.0f} bpm sur les intervalles." if dh <= -4 and x["scoreHr"] else "."))


def summary(sessions, best, recs, ctx):
    recent = [x for x in sessions if x["date"] >= (dt.date.today() - dt.timedelta(days=42)).isoformat()]
    v150 = [(x["date"], x["v150"]) for x in sessions if x.get("v150")]
    peak150 = max(v150, key=lambda y: y[1]) if v150 else None
    now150 = stx.median([v for d, v in v150[-4:]]) if len(v150) >= 2 else None
    vo2 = [(x["date"], x["vo2"]) for x in sessions if x.get("vo2")]
    gvo2 = [(x["date"], x["garminVo2"]) for x in sessions if x.get("garminVo2")]
    return {
        "nRuns": len(sessions), "nRecent": len(recent),
        "kmRecent": r1(sum(x["dist"] for x in recent) / 1000, 1),
        "v150Now": r1(now150, 2), "v150Peak": peak150[1] if peak150 else None, "v150PeakDate": peak150[0] if peak150 else None,
        "vo2Now": r1(stx.median([v for d, v in vo2[-3:]]), 1) if vo2 else None,
        "vo2Peak": max((v for d, v in vo2), default=None),
        "garminVo2Now": gvo2[-1][1] if gvo2 else None, "garminVo2Peak": max((v for d, v in gvo2), default=None),
        "best4x4": best["id"] if best else None, "records": recs,
    }


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--local", action="store_true", help="ne pas télécharger ni envoyer")
    ap.add_argument("--hors-ligne", action="store_true", help="analyser sans télécharger")
    ap.add_argument("--tout", action="store_true")
    ap.add_argument("--tache", action="store_true", help="lancement par la tâche planifiée (sans fenêtre, journal)")
    a = ap.parse_args()
    if a.tache:
        # tâche planifiée au démarrage du PC : tout le compte rendu va dans un journal
        d = os.path.join(os.environ.get("APPDATA", os.path.expanduser("~")), "AirLift")
        os.makedirs(d, exist_ok=True)
        sys.stdout = sys.stderr = open(os.path.join(d, "running-journal.txt"), "a", encoding="utf-8")
        print("\n==", dt.datetime.now().strftime("%Y-%m-%d %H:%M"))
        time.sleep(60)  # laisse le réseau s'établir après l'ouverture de session
    if not (a.local or a.hors_ligne):
        download(a.tout)
    prof = json.load(open(os.path.join(BASE, "profile.json"), encoding="utf-8"))
    ud = ((prof.get("profile") or {}).get("userData") or {})
    rhr = {k: v for k, v in (prof.get("rhr") or {}).items() if v and 30 <= v <= 100}  # écarte les valeurs aberrantes de Garmin
    groups = load_runs()
    # FC max : plus haute moyenne sur 10 s jamais enregistrée en course (écarte les pics parasites)
    hrmax = 0
    for g in groups:
        for x in g:
            h = ffill(x["s"]["hr"])
            if h and h[0] is not None and max(rolling(h, 10)) > hrmax:
                hrmax = max(hrmax, max((y for y in rolling_hr(prepare([x])["hr"], 10) if y), default=0))
    hrmax = round(hrmax)
    ctx = {"hrmax": hrmax, "rhr": rhr, "rhr_default": stx.median(rhr.values()) if rhr else 60}
    sessions = [analyse_session(g, ctx) for g in groups]
    best, recs = compare(sessions, ctx)
    lt = (prof.get("lt") or {})
    out = {
        "v": 1, "generated": dt.datetime.now().isoformat(timespec="minutes"),
        "athlete": {"hrmax": hrmax, "lthr": ud.get("lactateThresholdHeartRate"),
                    "ltSpeed": r1((ud.get("lactateThresholdSpeed") or 0) * 36, 2),
                    "ftp": ((lt.get("power") or {}).get("functionalThresholdPower")), "weight": r1((ud.get("weight") or 0) / 1000, 1),
                    "rhr": [[k, v] for k, v in sorted(rhr.items())]},
        "summary": summary(sessions, best, recs, ctx),
        "sessions": sessions,
    }
    p = os.path.join(BASE, "running.json")
    txt = json.dumps(out, ensure_ascii=False, separators=(",", ":"))
    open(p, "w", encoding="utf-8").write(txt)
    kinds = {}
    for x in sessions:
        kinds[x["label"]] = kinds.get(x["label"], 0) + 1
    print(f"Analyse : {len(sessions)} séances, FC max {hrmax} · " + ", ".join(f"{k} {v}" for k, v in kinds.items()))
    print(f"running.json : {len(txt) // 1024} Ko")
    if not a.local:
        send(txt)
    return 0


def send(txt):
    """Envoie running.json CHIFFRÉ dans le dépôt privé (clé : %APPDATA%/AirLift/cle.txt)."""
    sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
    import airlift_crypto as AC
    AC.remote_put("running.json", json.dumps(AC.encrypt(txt)), "Running · " + dt.datetime.now().strftime("%d/%m/%Y %H:%M"))
    print("Envoyé chiffré dans le dépôt privé.")


if __name__ == "__main__":
    sys.exit(main())
