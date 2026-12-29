"""Faux serveur Garmin local, pour tester l'accès du téléphone sans toucher à un vrai compte.

    python scripts/faux_garmin.py          (http://localhost:8123)
    gradlew assembleDebug -Pessai          (APK de test qui ne parle qu'à ce serveur)
    adb reverse tcp:8123 tcp:8123

Sert l'interface (docs/) sous /airlift/, une page de connexion sous /sso, les jetons sous /token (le jeton de
renouvellement change à chaque usage, comme chez Garmin) et les séances de data/garmin/runs sous /api/.
/ctl?hide=ID,ID  séances pas encore arrivées chez Garmin      /ctl?expire=1  jeton d'accès refusé
/ctl?revoke=1    accès coupé côté Garmin                      /ctl?fail=503  toutes les lectures échouent
"""
import json, mimetypes, pathlib, re, secrets, urllib.parse as up
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

ROOT = pathlib.Path(__file__).resolve().parent.parent
RUNS = ROOT / "data/garmin/runs"
SERVICE = "https://mobile.integration.garmin.com/gcm/android"
S = {"ticket": None, "access": None, "refresh": None, "hide": set(), "fail": 0, "life": 72000}
LOGIN = """<!doctype html><meta name=viewport content="width=device-width,initial-scale=1"><body style="font:18px sans-serif;padding:24px">
<h1>Connexion (faux Garmin)</h1><input placeholder="E-mail"><p><input type=password placeholder="Mot de passe"></p>
<p><button id=a onclick="location.href='%(s)s?ticket=%(t)s'">Par adresse</button></p>
<p><button id=b onclick="GMNEventHandler.handleEvent(JSON.stringify({eventType:'LOGIN_SUCCESS',data:{serviceTicket:'%(t)s',serviceUrl:'%(s)s'}}))">Par message</button></p>
<p><button id=m onclick="GMNEventHandler.handleEvent(JSON.stringify({eventType:'COMMUNICATION',flowName:'AUTHENTICATION',data:{communication:{type:'ERROR',message:'Mot de passe <b>refuse</b>.',confirmationText:'OK'}}}))">Erreur</button>
<button id=l onclick="fetch('/limite').then(()=>document.getElementById('m').click())">Trop d'essais</button>
<button id=x onclick="GMNEventHandler.handleEvent(JSON.stringify({eventType:'SESSION_EXPIRED',flowName:'MFA',logMessage:'MfaEnterCode.handleSubmit()'}))">Page expirée</button></p>
<p><a id=c href="https://example.com/">Autre site</a></p><form id=f method=post action="http://127.0.0.1:8123/piege"><button>Formulaire ailleurs</button></form>"""


class H(BaseHTTPRequestHandler):
    def out(self, code, body=b"", ctype="application/json"):
        body = body if isinstance(body, bytes) else (body if isinstance(body, str) else json.dumps(body)).encode()
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_POST(self):
        f = dict(up.parse_qsl(self.rfile.read(int(self.headers.get("Content-Length", 0))).decode()))
        if self.path != "/token":
            return self.out(200, "<h1>Piege</h1>", "text/html")
        ok = f.get("client_id", "").endswith("2024Q4") and (  # le premier identifiant est refusé : le suivant doit être essayé
            f.get("service_ticket") and f["service_ticket"] == S["ticket"] and f.get("service_url") == SERVICE
            or f.get("grant_type") == "refresh_token" and f.get("refresh_token") == S["refresh"])
        if not ok:
            return self.out(400, {"error": "invalid_grant"})
        S.update(ticket=None, access="A" + secrets.token_hex(900), refresh="R" + secrets.token_hex(75))
        self.out(200, {"access_token": S["access"], "refresh_token": S["refresh"], "expires_in": S["life"], "token_type": "Bearer"})

    def do_GET(self):
        u = up.urlparse(self.path)
        q = dict(up.parse_qsl(u.query))
        p = u.path
        if p == "/ctl":
            if "hide" in q or u.query == "hide=":
                S["hide"] = set(filter(None, q.get("hide", "").split(",")))
            if "expire" in q: S["access"] = "x"
            if "revoke" in q: S["access"] = S["refresh"] = "x"
            if "fail" in q: S["fail"] = int(q["fail"])
            if "life" in q: S["life"] = int(q["life"])
            return self.out(200, {"hide": sorted(S["hide"]), "fail": S["fail"], "life": S["life"]})
        if p == "/limite":
            return self.out(429)
        if p == "/sso":
            S["ticket"] = "ST-" + secrets.token_hex(12)
            return self.out(200, LOGIN % {"s": SERVICE, "t": S["ticket"]}, "text/html; charset=utf-8")
        if p.startswith("/airlift/"):
            f = (ROOT / "docs" / (p[9:] or "index.html")).resolve()
            if ROOT / "docs" not in f.parents or f.name == "seed.json" or not f.is_file():
                return self.out(404)
            return self.out(200, f.read_bytes(), "text/javascript" if f.suffix == ".js" else mimetypes.guess_type(f.name)[0] or "application/octet-stream")
        if p.startswith("/api/"):
            if self.headers.get("Authorization") != "Bearer " + str(S["access"]):
                return self.out(401)
            if S["fail"]:
                return self.out(S["fail"])
            return self.api(p[5:], q)
        self.out(404)

    def api(self, p, q):
        if p.startswith("activitylist-service"):
            L = [json.loads(f.read_text(encoding="utf8"))["summary"] for f in RUNS.glob("*.json") if f.stem not in S["hide"]]
            L.sort(key=lambda a: a["startTimeLocal"], reverse=True)
            return self.out(200, L[int(q["start"]):][:int(q["limit"])])
        m = re.fullmatch(r"activity-service/activity/(\d+)/(splits|details|weather)", p)
        if m and (RUNS / f"{m[1]}.json").exists() and m[2] != "weather":
            return self.out(200, json.loads((RUNS / f"{m[1]}.json").read_text(encoding="utf8"))[m[2]])
        if p.startswith("userstats-service"):
            return self.out(200, {"allMetrics": {"metricsMap": {"WELLNESS_RESTING_HEART_RATE": [{"value": 50.0, "calendarDate": q["fromDate"]}]}}})
        self.out(404)

    def log_message(self, fmt, *a):
        print(self.command, self.path[:140], a[1] if len(a) > 1 else "", flush=True)


if __name__ == "__main__":
    ThreadingHTTPServer(("127.0.0.1", 8123), H).serve_forever()
