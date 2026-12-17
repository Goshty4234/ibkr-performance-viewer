"""The user's local library: everything the site would otherwise keep online, stored in the data home.

    <home>/backtests/<user>/<run>/   summary.json.gz, portfolio/<i>.json.gz, allocations/<i>.json.gz, meta.json
    <home>/montecarlo_runs/<user>/<run>/   result.json.gz, meta.json (saved Monte Carlo runs)
    <home>/ibkr/<user>/              statements imported in the IBKR viewer (raw CSV files) and, per account, a
                                     copy of what the site extracted from them (_donnees-compte-<id>.json)
    <home>/configs/<user>.json       backup copy of the saved configurations
    <home>/db/<user>/<table>.json    the rows of the site's tables (accounts, statements, runs...), so the
                                     site also works with no online database at all

Plain files, no database: deleting a folder deletes exactly what it holds. The browser is the only
writer; the engine just stores bytes, lists them, measures them and cleans them. Nothing here is
interpreted, so a newer site can add file kinds without a new engine (apart from the name check).
"""

from __future__ import annotations

import json
import os
import re
import shutil
import tempfile
import threading
import time
from pathlib import Path
from typing import Any, Iterator

USER_RE = re.compile(r"^[A-Za-z0-9_-]{1,64}$")
RUN_RE = re.compile(r"^[A-Za-z0-9_-]{1,64}$")
RUN_FILE_RE = re.compile(r"^(summary\.json\.gz|meta\.json|portfolio/\d{1,4}\.json\.gz|allocations/[A-Za-z0-9_-][A-Za-z0-9_.-]{0,79})$")
IBKR_FILE_RE = re.compile(r"^[^\\/:*?\"<>|\x00-\x1f]{1,180}$")
MC_FILE_RE = re.compile(r"^(result\.json\.gz|meta\.json)$")
MC_KEEP = 20  # saved Monte Carlo runs kept per user: the oldest ones are dropped
CONFIG_FILE = "configs.json"
TABLE_RE = re.compile(r"^[a-z][a-z0-9_]{0,39}$")
KEY_RE = re.compile(r"^[a-z][a-z0-9_]{0,39}$")
MAX_TABLE_BYTES = 512 * 1024 * 1024
MAX_FILE_BYTES = 400 * 1024 * 1024

# Cleaning policy of the local folder. The folder is the person's own disk, so nothing is removed by
# age unless they ask for it (auto_clean_days 0 = never); the one automatic rule is a free-space guard:
# when the disk has less than min_free_gb free, the oldest unprotected runs are removed until it has.
# Every run can be recomputed from its configuration, which stays online.
DEFAULT_SETTINGS: dict[str, Any] = {"auto_clean_days": 0, "keep_pinned": True, "min_free_gb": 10}
MAX_MIN_FREE_GB = 100_000
# A run younger than this is never removed to make room (it was just computed).
SPACE_CLEAN_MIN_AGE_S = 86400
# What the site writes next to the raw statements: the long-term copy of an account, never cleaned.
ACCOUNT_DATA_PREFIX = "_donnees-compte-"

# Friendly names of the folders of the data home, for the usage report.
FOLDER_LABELS: dict[str, str] = {
    "backtests": "Mes backtests (résultats complets)",
    "ibkr": "IBKR viewer (relevés CSV)",
    "configs": "Copie de sauvegarde des configurations",
    "db": "Tes données du site (comptes, relevés, backtests enregistrés, réglages) : la base locale",
    "marketdata": "Prix et fiches des tickers (base permanente : se retélécharge si supprimée, mais c'est long)",
    ".streamlit": "Anciens prix des tickers (sera déplacé vers marketdata)",
    "cache": "Résultats de portfolios déjà calculés (temporaire, se refait seul)",
    "jobs": "Backtests récents en cours/terminés (temporaire)",
    "montecarlo": "Monte Carlo (fichiers temporaires)",
    "montecarlo_runs": "Mes runs Monte Carlo enregistrés (les plus récents sont gardés)",
    "Complete_Tickers": "Listes de tickers fournies avec le moteur",
    "config": "Réglages du moteur",
}


class LibraryError(ValueError):
    """Bad name or path: the caller asked for something outside the library."""


def _check(value: str, rx: re.Pattern[str], what: str) -> str:
    if not isinstance(value, str) or not rx.match(value) or value in (".", ".."):
        raise LibraryError(f"{what} invalide")
    return value


def dir_size(path: Path) -> tuple[int, int]:
    """(bytes, files) under path; a missing path or an unreadable file counts for nothing."""
    total = files = 0
    stack = [path]
    while stack:
        cur = stack.pop()
        try:
            with os.scandir(cur) as it:
                for e in it:
                    try:
                        if e.is_dir(follow_symlinks=False):
                            stack.append(Path(e.path))
                        elif e.is_file(follow_symlinks=False):
                            total += e.stat(follow_symlinks=False).st_size
                            files += 1
                    except OSError:
                        continue
        except OSError:
            continue
    return total, files


def _atomic_write(target: Path, data: bytes) -> None:
    target.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=target.parent, prefix=".part-", suffix=".tmp")
    try:
        with os.fdopen(fd, "wb") as fh:
            fh.write(data)
        os.replace(tmp, target)
    except BaseException:
        try:
            os.unlink(tmp)
        except OSError:
            pass
        raise


class Library:
    def __init__(self, home: Path) -> None:
        self.home = Path(home)
        self._lock = threading.Lock()

    # ---- paths --------------------------------------------------------------------------------
    def run_dir(self, user: str, run: str) -> Path:
        return self.home / "backtests" / _check(user, USER_RE, "utilisateur") / _check(run, RUN_RE, "run")

    def run_file(self, user: str, run: str, name: str) -> Path:
        _check(name, RUN_FILE_RE, "fichier")
        return self.run_dir(user, run) / name

    def ibkr_dir(self, user: str) -> Path:
        return self.home / "ibkr" / _check(user, USER_RE, "utilisateur")

    def ibkr_file(self, user: str, name: str) -> Path:
        _check(name, IBKR_FILE_RE, "fichier")
        if name.startswith(".") or name.endswith((" ", ".")):
            raise LibraryError("fichier invalide")
        return self.ibkr_dir(user) / name

    # ---- runs ---------------------------------------------------------------------------------
    def put_run_file(self, user: str, run: str, name: str, data: bytes) -> int:
        if len(data) > MAX_FILE_BYTES:
            raise LibraryError("fichier trop gros")
        _atomic_write(self.run_file(user, run, name), data)
        return len(data)

    def get_run_file(self, user: str, run: str, name: str) -> Path | None:
        p = self.run_file(user, run, name)
        return p if p.is_file() else None

    def delete_run(self, user: str, run: str) -> bool:
        d = self.run_dir(user, run)
        if not d.is_dir():
            return False
        shutil.rmtree(d, ignore_errors=True)
        return True

    def _meta(self, run_dir: Path) -> dict[str, Any] | None:
        try:
            m = json.loads((run_dir / "meta.json").read_text(encoding="utf-8"))
            return m if isinstance(m, dict) else None
        except (OSError, ValueError):
            return None

    def list_runs(self, user: str) -> list[dict[str, Any]]:
        base = self.home / "backtests" / _check(user, USER_RE, "utilisateur")
        out: list[dict[str, Any]] = []
        try:
            entries = sorted(base.iterdir())
        except OSError:
            return out
        for d in entries:
            if not d.is_dir() or not RUN_RE.match(d.name):
                continue
            size, n = dir_size(d)
            portfolios = sorted(int(p.name.split(".")[0]) for p in (d / "portfolio").glob("*.json.gz") if p.name.split(".")[0].isdigit())
            try:
                mtime = d.stat().st_mtime
            except OSError:
                mtime = 0.0
            out.append({
                "id": d.name,
                "bytes": size,
                "files": n,
                "summary": (d / "summary.json.gz").is_file(),
                "portfolios": portfolios,
                "mtime": mtime,
                "meta": self._meta(d),
            })
        return out

    # ---- Monte Carlo runs ---------------------------------------------------------------------
    def mc_dir(self, user: str, run: str) -> Path:
        return self.home / "montecarlo_runs" / _check(user, USER_RE, "utilisateur") / _check(run, RUN_RE, "run")

    def mc_put(self, user: str, run: str, name: str, data: bytes) -> int:
        _check(name, MC_FILE_RE, "fichier")
        if len(data) > MAX_FILE_BYTES:
            raise LibraryError("fichier trop gros")
        _atomic_write(self.mc_dir(user, run) / name, data)
        if name == "meta.json":
            self.mc_prune(user)
        return len(data)

    def mc_get(self, user: str, run: str, name: str) -> Path | None:
        _check(name, MC_FILE_RE, "fichier")
        p = self.mc_dir(user, run) / name
        return p if p.is_file() else None

    def mc_delete(self, user: str, run: str) -> bool:
        d = self.mc_dir(user, run)
        if not d.is_dir():
            return False
        shutil.rmtree(d, ignore_errors=True)
        return True

    def mc_list(self, user: str) -> list[dict[str, Any]]:
        base = self.home / "montecarlo_runs" / _check(user, USER_RE, "utilisateur")
        out: list[dict[str, Any]] = []
        try:
            entries = sorted(base.iterdir())
        except OSError:
            return out
        for d in entries:
            if not d.is_dir() or not RUN_RE.match(d.name) or not (d / "result.json.gz").is_file():
                continue  # a run still being written has no result yet
            size, n = dir_size(d)
            try:
                mtime = d.stat().st_mtime
            except OSError:
                mtime = 0.0
            out.append({"id": d.name, "bytes": size, "files": n, "mtime": mtime, "meta": self._meta(d)})
        out.sort(key=lambda r: -r["mtime"])
        return out

    def mc_prune(self, user: str, keep: int = MC_KEEP) -> int:
        """Drops the oldest saved runs beyond `keep` (and half-written folders older than a day)."""
        base = self.home / "montecarlo_runs" / _check(user, USER_RE, "utilisateur")
        removed = 0
        for r in self.mc_list(user)[keep:]:
            if self.mc_delete(user, r["id"]):
                removed += 1
        try:
            for d in base.iterdir():
                if d.is_dir() and not (d / "result.json.gz").is_file() and time.time() - d.stat().st_mtime > 86400:
                    shutil.rmtree(d, ignore_errors=True)
        except OSError:
            pass
        return removed

    # ---- IBKR ---------------------------------------------------------------------------------
    def put_ibkr(self, user: str, name: str, data: bytes) -> int:
        if len(data) > MAX_FILE_BYTES:
            raise LibraryError("fichier trop gros")
        _atomic_write(self.ibkr_file(user, name), data)
        return len(data)

    def list_ibkr(self, user: str) -> list[dict[str, Any]]:
        out: list[dict[str, Any]] = []
        try:
            for p in sorted(self.ibkr_dir(user).iterdir()):
                if p.is_file() and not p.name.startswith(".part-"):
                    st = p.stat()
                    out.append({"name": p.name, "bytes": st.st_size, "mtime": st.st_mtime})
        except OSError:
            pass
        return out

    def delete_ibkr(self, user: str, name: str) -> bool:
        p = self.ibkr_file(user, name)
        if not p.is_file():
            return False
        p.unlink()
        return True

    # ---- configurations backup ----------------------------------------------------------------
    def put_configs(self, user: str, data: bytes) -> int:
        _check(user, USER_RE, "utilisateur")
        if len(data) > 64 * 1024 * 1024:
            raise LibraryError("fichier trop gros")
        _atomic_write(self.home / "configs" / f"{user}.json", data)
        return len(data)

    def get_configs(self, user: str) -> Path | None:
        p = self.home / "configs" / f"{_check(user, USER_RE, 'utilisateur')}.json"
        return p if p.is_file() else None

    # ---- tables (the local database) ----------------------------------------------------------
    # One JSON file per table and per user: a list of rows (plain objects). The site does the querying;
    # the engine only stores, replaces, upserts by a key column and deletes. Small enough (a few MB)
    # to be read whole, and a plain file stays readable and portable without any database server.
    def db_dir(self, user: str) -> Path:
        return self.home / "db" / _check(user, USER_RE, "utilisateur")

    def db_file(self, user: str, table: str) -> Path:
        return self.db_dir(user) / f"{_check(table, TABLE_RE, 'table')}.json"

    def db_tables(self, user: str) -> dict[str, int]:
        """Row count of every table held for this user."""
        out: dict[str, int] = {}
        try:
            names = sorted(p.stem for p in self.db_dir(user).glob("*.json") if TABLE_RE.match(p.stem))
        except OSError:
            names = []
        for name in names:
            out[name] = len(self.db_rows(user, name))
        return out

    def db_users(self) -> list[str]:
        """Users who have a local database here (the owner of this PC, normally just one)."""
        base = self.home / "db"
        try:
            return sorted(p.name for p in base.iterdir() if p.is_dir() and USER_RE.match(p.name))
        except OSError:
            return []

    def db_rows(self, user: str, table: str) -> list[dict[str, Any]]:
        p = self.db_file(user, table)
        try:
            data = json.loads(p.read_text(encoding="utf-8"))
        except FileNotFoundError:
            return []
        except (OSError, ValueError) as exc:
            # A damaged table must never be overwritten silently: the caller sees the error.
            raise LibraryError(f"table {table} illisible : {exc}") from exc
        if not isinstance(data, list):
            raise LibraryError(f"table {table} illisible : liste attendue")
        return [r for r in data if isinstance(r, dict)]

    def _db_write(self, user: str, table: str, rows: list[dict[str, Any]]) -> int:
        data = json.dumps(rows, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        if len(data) > MAX_TABLE_BYTES:
            raise LibraryError("table trop grosse")
        _atomic_write(self.db_file(user, table), data)
        return len(rows)

    @staticmethod
    def _rows_arg(rows: Any) -> list[dict[str, Any]]:
        if not isinstance(rows, list) or not all(isinstance(r, dict) for r in rows):
            raise LibraryError("lignes invalides : liste d'objets attendue")
        return rows

    def db_replace(self, user: str, table: str, rows: Any) -> int:
        """The whole table at once (a snapshot copied from the online database)."""
        rows = self._rows_arg(rows)
        with self._lock:
            return self._db_write(user, table, rows)

    def db_upsert(self, user: str, table: str, rows: Any, key: str = "id") -> list[dict[str, Any]]:
        """Inserts or merges rows by their key column; returns the stored rows, in the order given."""
        rows = self._rows_arg(rows)
        _check(key, KEY_RE, "clé")
        for r in rows:
            if r.get(key) in (None, ""):
                raise LibraryError(f"ligne sans {key}")
        with self._lock:
            current = self.db_rows(user, table)
            index = {str(r.get(key)): i for i, r in enumerate(current) if r.get(key) not in (None, "")}
            stored: list[dict[str, Any]] = []
            for r in rows:
                k = str(r[key])
                if k in index:
                    merged = {**current[index[k]], **r}
                    current[index[k]] = merged
                else:
                    merged = dict(r)
                    index[k] = len(current)
                    current.append(merged)
                stored.append(merged)
            self._db_write(user, table, current)
            return stored

    def db_delete(self, user: str, table: str, keys: Any, key: str = "id") -> int:
        """Removes the rows whose key column is in keys; returns how many went."""
        if not isinstance(keys, list):
            raise LibraryError("clés invalides : liste attendue")
        _check(key, KEY_RE, "clé")
        wanted = {str(k) for k in keys}
        with self._lock:
            current = self.db_rows(user, table)
            kept = [r for r in current if str(r.get(key)) not in wanted]
            if len(kept) != len(current):
                self._db_write(user, table, kept)
            return len(current) - len(kept)

    # ---- settings -----------------------------------------------------------------------------
    @property
    def settings_path(self) -> Path:
        return self.home / "config" / "storage.json"

    def settings(self) -> dict[str, Any]:
        s = dict(DEFAULT_SETTINGS)
        try:
            raw = json.loads(self.settings_path.read_text(encoding="utf-8"))
            if isinstance(raw, dict):
                if isinstance(raw.get("auto_clean_days"), int) and 0 <= raw["auto_clean_days"] <= 3650:
                    s["auto_clean_days"] = raw["auto_clean_days"]
                if isinstance(raw.get("keep_pinned"), bool):
                    s["keep_pinned"] = raw["keep_pinned"]
                g = raw.get("min_free_gb")
                if isinstance(g, int) and not isinstance(g, bool) and 0 <= g <= MAX_MIN_FREE_GB:
                    s["min_free_gb"] = g
        except (OSError, ValueError):
            pass
        return s

    def set_settings(self, patch: dict[str, Any]) -> dict[str, Any]:
        s = self.settings()
        days = patch.get("auto_clean_days")
        if isinstance(days, int) and not isinstance(days, bool):
            s["auto_clean_days"] = max(0, min(3650, days))
        if isinstance(patch.get("keep_pinned"), bool):
            s["keep_pinned"] = patch["keep_pinned"]
        gb = patch.get("min_free_gb")
        if isinstance(gb, int) and not isinstance(gb, bool):
            s["min_free_gb"] = max(0, min(MAX_MIN_FREE_GB, gb))
        _atomic_write(self.settings_path, json.dumps(s).encode("utf-8"))
        return s

    # ---- usage --------------------------------------------------------------------------------
    def usage(self) -> dict[str, Any]:
        folders: list[dict[str, Any]] = []
        total = 0
        try:
            tops = sorted(self.home.iterdir())
        except OSError:
            tops = []
        for p in tops:
            if not p.is_dir() or p.name in ("__pycache__",):
                continue
            size, n = dir_size(p)
            total += size
            folders.append({"name": p.name, "label": FOLDER_LABELS.get(p.name, p.name), "bytes": size, "files": n})
        folders.sort(key=lambda f: -f["bytes"])
        try:
            du = shutil.disk_usage(self.home)
            disk = {"free": du.free, "total": du.total}
        except OSError:
            disk = {"free": None, "total": None}
        return {"home": str(self.home), "total": total, "folders": folders, "disk": disk, "settings": self.settings()}

    # ---- cleaning -----------------------------------------------------------------------------
    def _iter_run_dirs(self, user: str | None) -> Iterator[tuple[str, Path]]:
        base = self.home / "backtests"
        try:
            users = [base / _check(user, USER_RE, "utilisateur")] if user else sorted(p for p in base.iterdir() if p.is_dir())
        except OSError:
            return
        for u in users:
            try:
                for d in sorted(u.iterdir()):
                    if d.is_dir() and RUN_RE.match(d.name):
                        yield u.name, d
            except OSError:
                continue

    def _run_age_s(self, d: Path, now: float) -> float:
        meta = self._meta(d) or {}
        created = meta.get("created_at")
        if isinstance(created, str):
            try:
                from datetime import datetime

                ts = datetime.fromisoformat(created.replace("Z", "+00:00")).timestamp()
                return now - ts
            except ValueError:
                pass
        try:
            return now - d.stat().st_mtime
        except OSError:
            return 0.0

    def clean_runs(self, older_than_days: int | None, keep_pinned: bool = True, user: str | None = None, now: float | None = None) -> dict[str, int]:
        """Deletes runs older than the limit (None = every run). Pinned runs are kept unless asked."""
        now = time.time() if now is None else now
        removed = freed = 0
        for _u, d in self._iter_run_dirs(user):
            meta = self._meta(d) or {}
            if keep_pinned and meta.get("pinned") is True:
                continue
            if older_than_days is not None and self._run_age_s(d, now) < older_than_days * 86400:
                continue
            size, _ = dir_size(d)
            shutil.rmtree(d, ignore_errors=True)
            removed += 1
            freed += size
        return {"removed": removed, "freed": freed}

    def clean_ibkr(self, user: str | None = None, keep_account_data: bool = True) -> dict[str, int]:
        """Removes the raw statements. The per-account data copies are kept unless asked otherwise: they
        are what lets a person recover an account after the online data was lost."""
        base = self.home / "ibkr"
        removed = freed = 0
        try:
            targets = [self.ibkr_dir(user)] if user else [p for p in base.iterdir() if p.is_dir()]
        except OSError:
            return {"removed": 0, "freed": 0}
        for t in targets:
            try:
                files = [p for p in t.iterdir() if p.is_file()]
            except OSError:
                continue
            for p in files:
                if keep_account_data and p.name.startswith(ACCOUNT_DATA_PREFIX):
                    continue
                try:
                    size = p.stat().st_size
                    p.unlink()
                except OSError:
                    continue
                removed += 1
                freed += size
        return {"removed": removed, "freed": freed}

    def clean_cache(self, now: float | None = None, older_than_days: int | None = None) -> dict[str, int]:
        """Temporary folders only (computed-portfolio cache, finished job files)."""
        now = time.time() if now is None else now
        removed = freed = 0
        for name in ("cache", "jobs"):
            root = self.home / name
            if not root.is_dir():
                continue
            for p in sorted(root.rglob("*"), key=lambda q: len(q.parts), reverse=True):
                try:
                    if p.is_file() and (older_than_days is None or now - p.stat().st_mtime >= older_than_days * 86400):
                        freed += p.stat().st_size
                        p.unlink()
                        removed += 1
                    elif p.is_dir() and not any(p.iterdir()):
                        p.rmdir()
                except OSError:
                    continue
        return {"removed": removed, "freed": freed}

    def free_bytes(self) -> int | None:
        try:
            return shutil.disk_usage(self.home).free
        except OSError:
            return None

    def clean_for_space(
        self,
        min_free_bytes: int,
        keep_pinned: bool = True,
        now: float | None = None,
        free_fn: Any = None,
    ) -> dict[str, int]:
        """Removes the oldest unprotected runs, one at a time, until the disk has `min_free_bytes` free.
        Runs younger than a day are left alone. Does nothing when there is already enough room."""
        now = time.time() if now is None else now
        free_fn = free_fn or self.free_bytes
        removed = freed = 0
        if min_free_bytes <= 0:
            return {"removed": 0, "freed": 0}
        free = free_fn()
        if free is None or free >= min_free_bytes:
            return {"removed": 0, "freed": 0}
        candidates: list[tuple[float, Path]] = []
        for _u, d in self._iter_run_dirs(None):
            meta = self._meta(d) or {}
            if keep_pinned and meta.get("pinned") is True:
                continue
            age = self._run_age_s(d, now)
            if age < SPACE_CLEAN_MIN_AGE_S:
                continue
            candidates.append((age, d))
        for _age, d in sorted(candidates, key=lambda c: -c[0]):
            size, _ = dir_size(d)
            shutil.rmtree(d, ignore_errors=True)
            removed += 1
            freed += size
            free = free_fn()
            if free is None or free >= min_free_bytes:
                break
        return {"removed": removed, "freed": freed}

    def auto_clean(self, now: float | None = None, free_fn: Any = None) -> dict[str, int] | None:
        """The scheduled cleaning: runs older than the configured age (when set), then the free-space guard.
        None when both are switched off."""
        s = self.settings()
        if s["auto_clean_days"] <= 0 and s["min_free_gb"] <= 0:
            return None
        with self._lock:
            total = {"removed": 0, "freed": 0}
            if s["auto_clean_days"] > 0:
                r = self.clean_runs(s["auto_clean_days"], keep_pinned=s["keep_pinned"], now=now)
                total["removed"] += r["removed"]
                total["freed"] += r["freed"]
            if s["min_free_gb"] > 0:
                r = self.clean_for_space(int(s["min_free_gb"] * 1e9), keep_pinned=s["keep_pinned"], now=now, free_fn=free_fn)
                total["removed"] += r["removed"]
                total["freed"] += r["freed"]
            return total


def start_auto_clean(lib: Library, interval_s: float = 6 * 3600, first_delay_s: float = 30.0) -> threading.Event:
    """Background thread: cleans shortly after start, then every few hours. Set the event to stop."""
    stop = threading.Event()

    def loop() -> None:
        if stop.wait(first_delay_s):
            return
        while True:
            try:
                lib.auto_clean()
            except Exception:  # noqa: BLE001 - cleaning must never take the engine down
                pass
            if stop.wait(interval_s):
                return

    threading.Thread(target=loop, name="library-auto-clean", daemon=True).start()
    return stop
