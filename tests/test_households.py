"""Households (app/households.py): create, join moves, leave, mine, and the admin add/remove routes.
ann (id 1) and bob (id 2) are users, root (id 3) is an admin."""
import sqlite3

import pytest
from fastapi import FastAPI, Request
from fastapi.testclient import TestClient

from app import config, db, deps, households


@pytest.fixture
def env():
    with db.conn() as c:
        db.init_shared(c)
        config.init(c)
        households.init(c)
        c.execute("INSERT INTO users(id, username, display_name, is_admin) VALUES (1, 'ann', 'Ann', 0), (2, 'bob', 'Bob', 0), (3, 'root', 'Root', 1)")
    api = FastAPI()
    api.include_router(households.router)

    def fake_user(request: Request):
        uid = int(request.headers["x-user"])
        return {"id": uid, "username": "u", "display_name": "U", "is_admin": uid == 3}

    api.dependency_overrides[deps.current_user] = fake_user
    return {k: TestClient(api, headers={"x-user": str(i)}) for k, i in (("ann", 1), ("bob", 2), ("root", 3))}


def members(hid):
    with db.conn() as c:
        return sorted(r[0] for r in c.execute("SELECT user_id FROM household_members WHERE household_id=?", (hid,)))


def make(client, name="Home"):
    r = client.post("/api/households", json={"name": name})
    assert r.status_code == 200, r.text
    return r.json()


def test_create_adds_only_the_creator_with_a_join_code(env):
    h = make(env["ann"], "  Arthurs  ")
    assert h["name"] == "Arthurs"
    assert [m["id"] for m in h["members"]] == [1]
    assert len(h["join_code"]) == 8 and set(h["join_code"]) <= set(households.CODE_CHARS)
    assert env["ann"].get("/api/households/mine").json()["id"] == h["id"]
    assert env["bob"].get("/api/households/mine").json() is None


def test_create_rejects_a_blank_or_missing_name(env):
    assert env["ann"].post("/api/households", json={"name": "  "}).status_code == 400
    assert env["ann"].post("/api/households", json={}).status_code == 400


def test_creating_again_moves_the_user(env):
    first = make(env["ann"], "One")
    second = make(env["ann"], "Two")
    assert members(first["id"]) == [] and members(second["id"]) == [1]


def test_join_by_code_moves_only_the_caller(env):
    a = make(env["ann"])
    b = make(env["bob"])
    r = env["bob"].post("/api/households/join", json={"join_code": a["join_code"].lower()})
    assert r.status_code == 200, r.text
    assert members(a["id"]) == [1, 2] and members(b["id"]) == []
    assert env["bob"].get("/api/households/mine").json()["id"] == a["id"]


def test_join_with_an_unknown_code_is_404(env):
    assert env["ann"].post("/api/households/join", json={"join_code": "ZZZZZZZZ"}).status_code == 404


def test_one_household_per_user_is_enforced_by_the_schema(env):
    a, b = make(env["ann"]), make(env["bob"])
    with pytest.raises(sqlite3.IntegrityError), db.conn() as c:
        c.execute("INSERT INTO household_members(household_id, user_id) VALUES (?, 1)", (b["id"],))
    assert members(a["id"]) == [1]


def test_leave(env):
    a = make(env["ann"])
    env["bob"].post("/api/households/join", json={"join_code": a["join_code"]})
    assert env["bob"].delete(f"/api/households/{a['id']}/leave").json() == {"ok": True}
    assert members(a["id"]) == [1]
    assert env["bob"].get("/api/households/mine").json() is None
    assert env["bob"].delete(f"/api/households/{a['id']}/leave").status_code == 404


def test_admin_adds_and_removes_any_user(env):
    a, b = make(env["ann"]), make(env["bob"])
    r = env["root"].post(f"/api/admin/households/{a['id']}/members", json={"user_id": 2})
    assert r.status_code == 200, r.text
    assert members(a["id"]) == [1, 2] and members(b["id"]) == []
    r = env["root"].delete(f"/api/admin/households/{a['id']}/members/1")
    assert r.status_code == 200 and [m["id"] for m in r.json()["members"]] == [2]
    assert env["root"].delete(f"/api/admin/households/{a['id']}/members/1").status_code == 404
    with db.conn() as c:
        assert [r[0] for r in c.execute("SELECT action FROM admin_log ORDER BY id")] == ["household_add", "household_remove"]
    listed = env["root"].get("/api/admin/households").json()
    assert {h["id"] for h in listed} == {a["id"], b["id"]}


def test_admin_routes_check_their_targets(env):
    a = make(env["ann"])
    assert env["root"].post("/api/admin/households/999/members", json={"user_id": 2}).status_code == 404
    assert env["root"].post(f"/api/admin/households/{a['id']}/members", json={"user_id": 999}).status_code == 404
    assert env["root"].post(f"/api/admin/households/{a['id']}/members", json={"user_id": "2"}).status_code == 400


def test_admin_routes_refuse_non_admins(env):
    a = make(env["ann"])
    assert env["ann"].post(f"/api/admin/households/{a['id']}/members", json={"user_id": 2}).status_code == 403
    assert env["ann"].delete(f"/api/admin/households/{a['id']}/members/1").status_code == 403
    assert env["ann"].get("/api/admin/households").status_code == 403
    assert members(a["id"]) == [1]


def test_init_is_idempotent(env):
    with db.conn() as c:
        households.init(c)
        households.init(c)
