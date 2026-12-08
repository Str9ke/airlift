#!/usr/bin/env python3
"""Chiffrement de bout en bout de la sauvegarde en ligne AirLift (même format que docs/js/crypt.js).

    python scripts/airlift_crypto.py cle                 affiche la clé (la crée la première fois)
    python scripts/airlift_crypto.py lire airlift.json   télécharge et déchiffre un fichier du dépôt privé
                                                         (-> data/dechiffre/airlift.json, jamais versionné)
    python scripts/airlift_crypto.py chiffrer airlift.json
                                                         chiffre un fichier du dépôt resté en clair

AES-256-GCM, clé dérivée par PBKDF2-SHA256 (250 000 tours, sel aléatoire), données compressées (gzip).
La clé est rangée dans %APPDATA%\\AirLift\\cle.txt (hors du projet et de git) et saisie une fois dans
l'appli (Réglages › Sauvegarde en ligne). Sans elle, le contenu du dépôt est illisible.
"""
import base64
import gzip
import hashlib
import json
import os
import secrets
import subprocess
import sys

DOSSIER = os.path.join(os.environ.get("APPDATA", os.path.expanduser("~")), "AirLift")
CLE = os.path.join(DOSSIER, "cle.txt")
REPO = "Str9ke/airlift-data"
NOWIN = {"creationflags": 0x08000000} if os.name == "nt" else {}  # pas de fenêtre noire (tâche planifiée)
ITER = 250000
ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"  # sans 0/O ni 1/I : facile à recopier


def norm(k):
    return "".join(c for c in k.upper() if c.isalnum())


def cle(creer=True):
    if os.path.exists(CLE):
        return open(CLE, encoding="utf-8").read().strip()
    if not creer:
        raise SystemExit("Pas de clé de chiffrement sur ce PC (python scripts/airlift_crypto.py cle).")
    k = "".join(secrets.choice(ALPHABET) for _ in range(25))  # 125 bits
    k = "-".join(k[i:i + 5] for i in range(0, 25, 5))
    os.makedirs(DOSSIER, exist_ok=True)
    with open(CLE, "w", encoding="utf-8") as f:
        f.write(k)
    return k


def _key(passw, salt):
    return hashlib.pbkdf2_hmac("sha256", norm(passw).encode(), salt, ITER, 32)


def encrypt(text, passw=None):
    from cryptography.hazmat.primitives.ciphers.aead import AESGCM
    passw = passw or cle(False)
    salt, iv = secrets.token_bytes(16), secrets.token_bytes(12)
    ct = AESGCM(_key(passw, salt)).encrypt(iv, gzip.compress(text.encode("utf-8")), None)
    b = lambda x: base64.b64encode(x).decode()
    return {"enc": "airlift-v1", "kdf": "PBKDF2-SHA256", "it": ITER, "salt": b(salt), "iv": b(iv), "z": "gzip", "ct": b(ct)}


def is_envelope(o):
    return isinstance(o, dict) and o.get("enc") == "airlift-v1" and "ct" in o


def decrypt(env, passw=None):
    from cryptography.hazmat.primitives.ciphers.aead import AESGCM
    passw = passw or cle(False)
    d = lambda x: base64.b64decode(x)
    data = AESGCM(_key(passw, d(env["salt"]))).decrypt(d(env["iv"]), d(env["ct"]), None)
    if env.get("z") == "gzip":
        data = gzip.decompress(data)
    return data.decode("utf-8")


# ---------------------------------------------------------------- dépôt privé (via gh, la clé GitHub de ce PC)

def remote_get(path):
    r = subprocess.run(["gh", "api", f"repos/{REPO}/contents/{path}", "-H", "Accept: application/vnd.github.raw+json"],
                       capture_output=True, **NOWIN)
    if r.returncode != 0:
        return None, None
    sha = subprocess.run(["gh", "api", f"repos/{REPO}/contents/{path}", "--jq", ".sha"], capture_output=True, text=True, **NOWIN).stdout.strip()
    return r.stdout.decode("utf-8"), sha


def remote_put(path, text, message):
    """Envoie un fichier (déjà chiffré) dans le dépôt privé."""
    _, sha = remote_get(path)
    body = {"message": message, "content": base64.b64encode(text.encode("utf-8")).decode()}
    if sha:
        body["sha"] = sha
    tmp = os.path.join(DOSSIER, "_envoi.json")
    os.makedirs(DOSSIER, exist_ok=True)
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(body, f)
    r = subprocess.run(["gh", "api", "-X", "PUT", f"repos/{REPO}/contents/{path}", "--input", tmp], capture_output=True, text=True, **NOWIN)
    os.remove(tmp)
    if r.returncode != 0:
        raise SystemExit("Envoi impossible : " + r.stderr[:300])


def qr_page(k):
    """Page locale avec la clé en QR code (à scanner avec l'appareil photo du téléphone), ouverte dans le navigateur.
    Rien ne passe par internet ; la page est effacée dès qu'on appuie sur une touche dans la fenêtre."""
    try:
        import segno
    except ImportError:
        print("  (QR code indisponible : python -m pip install segno)")
        return
    p = os.path.join(DOSSIER, "cle-qr.html")
    svg = segno.make(k, error="m").svg_inline(scale=10, border=2, dark="#000", light="#fff")
    with open(p, "w", encoding="utf-8") as f:
        f.write(f"""<!doctype html><meta charset="utf-8"><title>Clé AirLift</title>
<body style="font-family:system-ui;text-align:center;padding:30px;background:#fff;color:#111">
<h2>Clé de chiffrement AirLift</h2><p>Scanne ce code avec l'appareil photo du téléphone, copie le texte affiché,
puis colle-le dans AirLift › Réglages › Sauvegarde en ligne › Clé de chiffrement.</p>{svg}
<p style="font:600 22px monospace;letter-spacing:2px">{k}</p><p style="color:#888">Ferme cet onglet une fois la clé enregistrée.</p></body>""")
    try:
        os.startfile(p)
        print("  ✓ QR code ouvert dans le navigateur (à scanner avec le téléphone).")
    except Exception:
        print("  QR code : " + p)
    try:
        input("\n  Appuie sur Entrée une fois la clé enregistrée dans l'appli (la page du QR code sera effacée)… ")
    except EOFError:
        pass
    if os.path.exists(p):
        os.remove(p)


def main():
    if len(sys.argv) < 2 or sys.argv[1] not in ("cle", "lire", "chiffrer"):
        print(__doc__)
        return 1
    cmd = sys.argv[1]
    if cmd == "cle":
        k = cle()
        print("\n  Clé de chiffrement AirLift :\n\n      " + k + "\n")
        try:  # copiée dans le presse-papiers de Windows (Ctrl+V dans un gestionnaire de mots de passe)
            subprocess.run(["clip"], input=k.encode("ascii"), check=True)
            print("  ✓ Copiée dans le presse-papiers du PC.")
        except Exception:
            pass
        qr_page(k)
        print("  À saisir une fois dans l'appli : Réglages › Sauvegarde en ligne › Clé de chiffrement.")
        print("  Garde-la aussi ailleurs (gestionnaire de mots de passe) : sans elle, la sauvegarde en ligne est illisible.")
        return 0
    path = sys.argv[2] if len(sys.argv) > 2 else "airlift.json"
    txt, _ = remote_get(path)
    if txt is None:
        raise SystemExit(f"{path} : absent du dépôt.")
    obj = json.loads(txt)
    if cmd == "lire":
        plain = decrypt(obj) if is_envelope(obj) else txt
        out = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "data", "dechiffre", path)
        os.makedirs(os.path.dirname(out), exist_ok=True)
        with open(out, "w", encoding="utf-8") as f:
            f.write(plain)
        print(("Déchiffré" if is_envelope(obj) else "En clair (pas encore chiffré)") + " -> " + out)
    else:
        if is_envelope(obj):
            print(f"{path} : déjà chiffré.")
            return 0
        remote_put(path, json.dumps(encrypt(txt)), "AirLift · chiffrement de la sauvegarde")
        print(f"{path} : chiffré dans le dépôt.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
