"""Listen-port selection: never insist on the preferred port when it is taken."""

from __future__ import annotations

from backtest_engine.ports import pick_listen, try_listen

# High ephemeral-ish range so WSL/dev engines holding 8765 do not break the suite.
_BASE = 48765


def test_pick_skips_occupied_preferred_port():
    blocker = try_listen("127.0.0.1", _BASE)
    assert blocker is not None, "could not occupy preferred port for the test"
    try:
        port, sock, running = pick_listen("127.0.0.1", None, prefer=_BASE, span=5)
        assert not running
        assert sock is not None
        assert port != _BASE
        assert _BASE < port < _BASE + 5
        sock.close()
    finally:
        blocker.close()


def test_explicit_port_busy_raises():
    blocker = try_listen("127.0.0.1", _BASE + 10)
    assert blocker is not None
    try:
        try:
            pick_listen("127.0.0.1", _BASE + 10)
            raised = False
        except OSError:
            raised = True
        assert raised
    finally:
        blocker.close()


def test_try_listen_exclusive():
    a = try_listen("127.0.0.1", _BASE + 11)
    assert a is not None
    try:
        b = try_listen("127.0.0.1", _BASE + 11)
        assert b is None
    finally:
        a.close()
