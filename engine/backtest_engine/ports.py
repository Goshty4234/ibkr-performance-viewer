"""Local HTTP listen port selection.

8765 is preferred but never exclusive: WSL, another project, or a leftover process may hold it.
The site scans the same range (see PORT_FIRST / PORT_COUNT in src/lib/engine/client.ts).
"""

from __future__ import annotations

import json
import socket
import urllib.request

DEFAULT_PORT = 8765
PORT_SPAN = 21  # 8765 .. 8785


def health(port: int, timeout: float = 1.0) -> dict | None:
    """Our engine's /health on that port, or None."""
    try:
        with urllib.request.urlopen(f"http://127.0.0.1:{port}/health", timeout=timeout) as r:
            body = json.loads(r.read().decode("utf-8"))
        return body if body.get("engine") == "momentum-backtest" else None
    except Exception:  # noqa: BLE001
        return None


def try_listen(host: str, port: int) -> socket.socket | None:
    """Bind+listen exclusively. None if the port is taken (or not bindable)."""
    s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    try:
        # Windows: prevent another process from sharing this port while we hold it.
        if hasattr(socket, "SO_EXCLUSIVEADDRUSE"):
            s.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
        else:
            s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        s.bind((host, port))
        s.listen(2048)
        return s
    except OSError:
        s.close()
        return None


def pick_listen(
    host: str = "127.0.0.1",
    requested: int | None = None,
    *,
    prefer: int = DEFAULT_PORT,
    span: int = PORT_SPAN,
) -> tuple[int, socket.socket | None, bool]:
    """Choose a port and (when starting fresh) return an already-bound socket.

    Returns (port, sock|None, already_running):
    - already_running True → our engine answers on ``port``; sock is None (do not bind again).
    - already_running False → sock is bound; pass it to uvicorn.Server.run(sockets=[sock]).
    - If ``requested`` is set, only that port is tried (explicit --port).
    """
    if requested is not None:
        if health(requested):
            return requested, None, True
        sock = try_listen(host, requested)
        if sock is None:
            raise OSError(f"le port {requested} est deja pris")
        return requested, sock, False

    ports = list(range(prefer, prefer + span))
    for p in ports:
        if health(p):
            return p, None, True
    for p in ports:
        sock = try_listen(host, p)
        if sock is not None:
            return p, sock, False
    raise OSError(
        f"aucun port libre entre {prefer} et {prefer + span - 1} "
        "(ferme l'autre programme ou elargis la plage)"
    )
