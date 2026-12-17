"""The local database of the library: one JSON file per table and per user."""

import json

import pytest

from backtest_engine.library import Library, LibraryError


def test_replace_then_read(tmp_path):
    lib = Library(tmp_path)
    assert lib.db_rows("u1", "accounts") == []
    assert lib.db_replace("u1", "accounts", [{"id": "a", "display_name": "Compte A"}]) == 1
    assert lib.db_rows("u1", "accounts") == [{"id": "a", "display_name": "Compte A"}]
    assert lib.db_tables("u1") == {"accounts": 1}
    assert lib.db_users() == ["u1"]
    assert (tmp_path / "db" / "u1" / "accounts.json").is_file()


def test_upsert_merges_by_key_and_keeps_order(tmp_path):
    lib = Library(tmp_path)
    lib.db_replace("u1", "accounts", [{"id": "a", "notes": "x", "n": 1}, {"id": "b", "n": 2}])
    stored = lib.db_upsert("u1", "accounts", [{"id": "a", "n": 10}, {"id": "c", "n": 3}])
    assert stored == [{"id": "a", "notes": "x", "n": 10}, {"id": "c", "n": 3}]
    assert [r["id"] for r in lib.db_rows("u1", "accounts")] == ["a", "b", "c"]


def test_upsert_by_another_key(tmp_path):
    lib = Library(tmp_path)
    lib.db_upsert("u1", "user_settings", [{"user_id": "u1", "default_benchmark": "SPY"}], key="user_id")
    lib.db_upsert("u1", "user_settings", [{"user_id": "u1", "backtest_workspace": {"x": 1}}], key="user_id")
    assert lib.db_rows("u1", "user_settings") == [{"user_id": "u1", "default_benchmark": "SPY", "backtest_workspace": {"x": 1}}]


def test_delete(tmp_path):
    lib = Library(tmp_path)
    lib.db_replace("u1", "statements", [{"id": "1"}, {"id": "2"}, {"id": "3"}])
    assert lib.db_delete("u1", "statements", ["1", "3", "9"]) == 2
    assert lib.db_rows("u1", "statements") == [{"id": "2"}]
    assert lib.db_delete("u1", "statements", []) == 0


def test_users_are_separate(tmp_path):
    lib = Library(tmp_path)
    lib.db_replace("u1", "accounts", [{"id": "a"}])
    lib.db_replace("u2", "accounts", [{"id": "b"}])
    assert lib.db_rows("u1", "accounts") == [{"id": "a"}]
    assert lib.db_rows("u2", "accounts") == [{"id": "b"}]


def test_bad_input_is_refused(tmp_path):
    lib = Library(tmp_path)
    for user, table in [("../u", "accounts"), ("u1", "../x"), ("u1", "Accounts"), ("u1", "a.b")]:
        with pytest.raises(LibraryError):
            lib.db_rows(user, table)
    with pytest.raises(LibraryError):
        lib.db_replace("u1", "accounts", {"id": "a"})
    with pytest.raises(LibraryError):
        lib.db_upsert("u1", "accounts", [{"name": "sans id"}])
    with pytest.raises(LibraryError):
        lib.db_upsert("u1", "accounts", [{"id": "a"}], key="bad key")


def test_damaged_table_is_reported_not_overwritten(tmp_path):
    lib = Library(tmp_path)
    p = tmp_path / "db" / "u1" / "accounts.json"
    p.parent.mkdir(parents=True)
    p.write_text("{pas du json", encoding="utf-8")
    with pytest.raises(LibraryError):
        lib.db_rows("u1", "accounts")
    with pytest.raises(LibraryError):
        lib.db_upsert("u1", "accounts", [{"id": "a"}])
    assert p.read_text(encoding="utf-8") == "{pas du json"


def test_unicode_survives(tmp_path):
    lib = Library(tmp_path)
    lib.db_replace("u1", "accounts", [{"id": "a", "display_name": "Épargne — CELI"}])
    raw = json.loads((tmp_path / "db" / "u1" / "accounts.json").read_text(encoding="utf-8"))
    assert raw[0]["display_name"] == "Épargne — CELI"
