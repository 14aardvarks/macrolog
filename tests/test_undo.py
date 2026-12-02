"""Undo instead of confirm dialogs (v86): deletes answer an undo token, POST /api/undo puts everything back exactly."""
from app import core, db
from tests.test_core import BREAD, PB, SALT, a, b, env, food, log, TODAY  # noqa: F401  (fixtures)

DAY = "2025-06-02"


def day(client, d=DAY):
    return client.get("/api/day", params={"day": d}).json()


def undo(client, token):
    return client.post("/api/undo", json={"token": token})


def toast_log(client, meal="lunch"):
    bread, pb = food(client, BREAD), food(client, PB)
    m = client.post("/api/meals", json={"name": "Toast", "items": [{"food_id": bread["id"], "amount": 2, "unit": "slice"},
                                                                    {"food_id": pb["id"], "amount": 32, "unit": "g"}]}).json()
    r = client.post(f"/api/meals/{m['id']}/log", json={"day": DAY, "meal": meal})
    assert r.status_code == 200, r.text
    return m, r.json()["group"]["group_id"]


def test_removed_entry_comes_back_with_its_id_and_values(a):
    f = food(a)
    e = log(a, f, 2, day=DAY, meal="breakfast")
    before = day(a)
    r = a.delete(f"/api/entries/{e['id']}")
    assert r.status_code == 200 and r.json()["deleted"] == e["id"] and r.json()["undo"]
    assert day(a)["entries"] == []
    u = undo(a, r.json()["undo"])
    assert u.status_code == 200 and u.json() == {"undone": "entries", "restored": 1}
    after = day(a)
    assert after["entries"] == before["entries"] and after["totals"] == before["totals"]
    assert undo(a, r.json()["undo"]).status_code == 404  # once only


def test_removed_recipe_log_comes_back_as_one_group(a):
    _, gid = toast_log(a)
    before = day(a)
    r = a.delete(f"/api/entry-groups/{gid}")
    assert r.status_code == 200 and day(a)["entries"] == []
    assert undo(a, r.json()["undo"]).json() == {"undone": "entries", "restored": 2}
    after = day(a)
    assert after == before
    assert after["entries"][0]["kind"] == "recipe" and after["entries"][0]["group_id"] == gid
    assert a.get(f"/api/entry-groups/{gid}").status_code == 200


def test_last_row_of_a_recipe_log_brings_its_group_back(a):
    _, gid = toast_log(a)
    parts = day(a)["entries"][0]["parts"]
    t1 = a.delete(f"/api/entries/{parts[0]['id']}").json()["undo"]
    t2 = a.delete(f"/api/entries/{parts[1]['id']}").json()["undo"]
    assert day(a)["entries"] == [] and a.get(f"/api/entry-groups/{gid}").status_code == 404
    undo(a, t2)
    undo(a, t1)
    g = day(a)["entries"]
    assert len(g) == 1 and g[0]["kind"] == "recipe" and len(g[0]["parts"]) == 2


def test_a_taken_id_gets_a_new_one_and_a_lost_group_becomes_a_plain_entry(a):
    f = food(a)
    e = log(a, f, day=DAY)
    t = a.delete(f"/api/entries/{e['id']}").json()["undo"]
    other = log(a, f, 3, day=DAY)  # sqlite may hand the free id to this new row
    assert undo(a, t).status_code == 200
    rows = day(a)["entries"]
    assert len(rows) == 2 and len({r["id"] for r in rows}) == 2 and other["id"] in {r["id"] for r in rows}
    # a row whose recipe log is gone by the time of Undo comes back on its own
    _, gid = toast_log(a)
    parts = day(a)["entries"][-1]["parts"]
    t1 = a.delete(f"/api/entries/{parts[0]['id']}").json()["undo"]
    a.delete(f"/api/entry-groups/{gid}")
    undo(a, t1)
    back = [x for x in day(a)["entries"] if x["name"] == parts[0]["name"]]
    assert back and back[0]["kind"] == "food" and back[0]["group_id"] is None


def test_undo_is_per_user_and_needs_a_token(a, b):
    f = food(a)
    t = a.delete(f"/api/entries/{log(a, f, day=DAY)['id']}").json()["undo"]
    assert undo(b, t).status_code == 404
    assert a.post("/api/undo", json={}).status_code == 400
    assert a.post("/api/undo", json={"token": "nope"}).status_code == 404
    assert undo(a, t).status_code == 200


def test_old_tokens_expire(a):
    f = food(a)
    t = a.delete(f"/api/entries/{log(a, f, day=DAY)['id']}").json()["undo"]
    with db.conn() as c:
        c.execute("UPDATE undo_stash SET created_at='2000-01-01T00:00:00.000000+00:00'")
    a.delete(f"/api/entries/{log(a, f, day=DAY)['id']}")  # a new delete drops tokens older than UNDO_KEEP_HOURS
    assert undo(a, t).status_code == 404
    assert core.UNDO_KEEP_HOURS == 24


def test_deleted_food_comes_back_with_favorite_and_tags(a):
    f = food(a, SALT)
    a.post(f"/api/favorites/{f['id']}")
    a.put(f"/api/favorites/{f['id']}/tags", json={"meals": ["breakfast", "snack"]})
    r = a.delete(f"/api/foods/{f['id']}").json()
    assert r["everyone"] is True and a.get("/api/quick/favorites").json()["items"] == []
    assert undo(a, r["undo"]).json() == {"undone": "food", "food_id": f["id"]}
    fav = a.get("/api/quick/favorites").json()["items"]
    assert [i["food"]["id"] for i in fav] == [f["id"]]
    saved = a.get("/api/saved").json()
    assert saved["favorites"][0]["meals"] == ["breakfast", "snack"] and f["id"] in [x["id"] for x in saved["foods"]]
    with db.conn() as c:
        assert c.execute("SELECT deleted FROM foods WHERE id=?", (f["id"],)).fetchone()[0] == 0


def test_food_deleted_for_me_only_stays_hidden_for_nobody_else(a, b):
    f = food(a, PB)
    log(b, f)
    r = a.delete(f"/api/foods/{f['id']}").json()
    assert r["everyone"] is False
    undo(a, r["undo"])
    with db.conn() as c:
        assert not c.execute("SELECT 1 FROM deleted_foods WHERE food_id=?", (f["id"],)).fetchone()


def test_remove_from_my_lists_is_undone(a):
    f = food(a)
    log(a, f)
    a.post(f"/api/favorites/{f['id']}")
    a.put(f"/api/favorites/{f['id']}/tags", json={"meals": ["lunch"]})
    r = a.post(f"/api/saved/favorites/{f['id']}/remove").json()
    assert r["removed"] is True and a.get("/api/quick/recent").json()["items"] == []
    undo(a, r["undo"])
    assert [i["food"]["id"] for i in a.get("/api/quick/recent").json()["items"]] == [f["id"]]
    assert a.get("/api/saved").json()["favorites"][0]["meals"] == ["lunch"]
