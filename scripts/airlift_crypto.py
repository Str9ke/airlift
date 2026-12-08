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
                       capture_output=True)
    if r.returncode != 0:
        return None, None
    sha = subprocess.run(["gh", "api", f"repos/{REPO}/contents/{path}", "--jq", ".sha"], capture_output=True, text=True).stdout.strip()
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
    r = subprocess.run(["gh", "api", "-X", "PUT", f"repos/{REPO}/contents/{path}", "--input", tmp], capture_output=True, text=True)
    os.remove(tmp)
    if r.returncode != 0:
        raise SystemExit("Envoi impossible : " + r.stderr[:300])


def main():
    if len(sys.argv) < 2 or sys.argv[1] not in ("cle", "lire", "chiffrer"):
        print(__doc__)
        return 1
    cmd = sys.argv[1]
    if cmd == "cle":
        print("\n  Clé de chiffrement AirLift :\n\n      " + cle() + "\n")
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
