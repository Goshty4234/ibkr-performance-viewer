#!/usr/bin/env python3
"""Lance tout en local : le moteur de backtest (8765-8785) et le site (http://localhost:3000).

    python run_all.py

Ctrl+C arrete les deux.
"""

from __future__ import annotations

import json
import subprocess
import sys
import time
import urllib.request
from pathlib import Path

import run_dev

ROOT = Path(__file__).resolve().parent
PORT_FIRST = 8765
PORT_COUNT = 21


def _health(port: int) -> dict | None:
    try:
        with urllib.request.urlopen(f"http://127.0.0.1:{port}/health", timeout=1.5) as r:
            body = json.loads(r.read().decode("utf-8"))
        return body if body.get("engine") == "momentum-backtest" else None
    except Exception:
        return None


def find_engine() -> int | None:
    for p in range(PORT_FIRST, PORT_FIRST + PORT_COUNT):
        if _health(p):
            return p
    return None


def stop(proc: subprocess.Popen | None) -> None:
    if proc is None or proc.poll() is not None:
        return
    if sys.platform == "win32":
        # The engine spawns worker processes: kill the whole tree.
        subprocess.run(["taskkill", "/PID", str(proc.pid), "/T", "/F"], capture_output=True, check=False)
    else:
        proc.terminate()


def main() -> int:
    engine = None
    port = find_engine()
    if port is not None:
        print(f" Moteur deja lance sur http://127.0.0.1:{port} : reutilise.")
    else:
        print(" Demarrage du moteur (premier lancement : installation de quelques minutes)...")
        engine = subprocess.Popen([sys.executable, "-u", str(ROOT / "run_engine.py")], cwd=ROOT)
        for _ in range(600):
            port = find_engine()
            if port is not None:
                print(f" Moteur pret sur http://127.0.0.1:{port}.")
                break
            if engine.poll() is not None:
                print(" Le moteur n'a pas demarre : voir les messages ci-dessus. Le site demarre quand meme.")
                engine = None
                break
            time.sleep(1)
    try:
        return run_dev.main()
    finally:
        stop(engine)


if __name__ == "__main__":
    raise SystemExit(main())
