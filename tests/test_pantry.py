"""Pantry migration (app/pantry.py): foods.household_id added to an existing database, and the one-time reclassify of
foods users created into a first household."""
from app import core, db, households, pantry


def food(c, name, source="custom", created_by=None, source_id=None):
    return c.execute("INSERT INTO foods(source, source_id, name, serving_amount, serving_unit, kcal, carbs, protein, fat, created_by) "
                     "VALUES (?,?,?,100,'g',100,10,5,2,?)", (source, source_id, name, created_by)).lastrowid


def old_database(users=((1, 0), (2, 1))):
    """A pre-v109 database: core's foods table without household_id, with users and foods in it."""
    with db.conn() as c:
        db.init_shared(c)
        core.init(c)
        for uid, admin in users:
            c.execute("INSERT INTO users(id, username, is_admin) VALUES (?,?,?)", (uid, f"u{uid}", admin))
        ids = {"ann": food(c, "Ann's oats", created_by=1), "bob": food(c, "Bob's bar", "ai", created_by=2),
               "draft": food(c, "AI draft", "ai"), "off": food(c, "OFF bread", "off", source_id="123")}
    assert "household_id" not in columns()
    return ids


def columns():
    with db.conn() as c:
        return {r[1] for r in c.execute("PRAGMA table_info(foods)")}


def boot():
    with db.conn() as c:
        db.init_shared(c)
        core.init(c)
        pantry.init(c)


def rows():
    with db.conn() as c:
        return {r["id"]: (r["source"], r["household_id"]) for r in c.execute("SELECT * FROM foods")}


def test_household_id_column_is_added_to_an_existing_database_keeping_its_rows():
    ids = old_database()
    boot()
    assert "household_id" in columns()
    assert set(rows()) == set(ids.values())
    boot()  # second run must not fail on the existing column
    assert "household_id" in columns()


def test_first_boot_puts_everyone_in_one_household_and_reclassifies_their_foods():
    ids = old_database()
    boot()
    with db.conn() as c:
        (hid, created_by), = c.execute("SELECT id, created_by FROM households").fetchall()
        assert sorted(r[0] for r in c.execute("SELECT user_id FROM household_members WHERE household_id=?", (hid,))) == [1, 2]
    assert created_by == 2  # the admin, when there is one
    got = rows()
    assert got[ids["ann"]] == ("pantry", hid) and got[ids["bob"]] == ("pantry", hid)
    assert got[ids["draft"]] == ("ai", None)  # created by nobody: untouched
    assert got[ids["off"]] == ("off", None)


def test_reclassify_fires_exactly_once():
    ids = old_database()
    boot()
    with db.conn() as c:
        later = food(c, "Made after upgrade", created_by=1)
        households.create(c, "Brother", 1)  # ann moves away, then leaves; nobody is in any household
        c.execute("DELETE FROM household_members")
    boot()
    boot()
    with db.conn() as c:
        assert c.execute("SELECT count(*) FROM households").fetchone()[0] == 2
        assert c.execute("SELECT count(*) FROM household_members").fetchone()[0] == 0
    got = rows()
    assert got[later] == ("custom", None)
    assert got[ids["draft"]] == ("ai", None)


def test_existing_pantry_and_whole_rows_are_not_touched():
    with db.conn() as c:
        db.init_shared(c)
        core.init(c)
        c.execute("INSERT INTO users(id, username) VALUES (1, 'ann')")
        whole = food(c, "Apple", "whole", created_by=1, source_id="apple")
    boot()
    assert rows()[whole] == ("whole", None)


def test_no_users_waits_for_a_later_boot():
    with db.conn() as c:
        db.init_shared(c)
        core.init(c)
    boot()
    with db.conn() as c:
        assert c.execute("SELECT count(*) FROM households").fetchone()[0] == 0
        c.execute("INSERT INTO users(id, username) VALUES (1, 'admin')")
    boot()
    with db.conn() as c:
        assert c.execute("SELECT household_id FROM household_members WHERE user_id=1").fetchone() is not None


def test_fresh_database_with_households_already_set_up_is_left_alone():
    with db.conn() as c:
        db.init_shared(c)
        core.init(c)
        pantry.init(c)
        c.execute("INSERT INTO users(id, username) VALUES (1, 'ann'), (2, 'bob')")
        households.create(c, "Ann's", 1)
        mine = food(c, "Bob's custom", created_by=2)
    boot()
    assert rows()[mine] == ("custom", None)


# ---------------------------------------------------------------- Pantry API
# ann (1) and bob (2) share a household, cat (3) has her own, dan (4) has none. lookup is faked: no network.

import pytest
from fastapi import FastAPI, Request
from fastapi.testclient import TestClient

from app import config, deps, lookup

OFF_HIT = {"source": "off", "source_id": "5000159407236", "barcode": "5000159407236", "name": "Rice Pudding", "brand": "Ambrosia",
           "serving_amount": 1, "serving_unit": "pot", "serving_g": 125, "serving_ml": None, "label_text": "1 pot (125 g)",
           "kcal": 125, "kcal_estimated": False, "carbs": 20, "protein": 3.75, "fat": 3.1, "fiber": None, "sugars": 12,
           "saturated_fat": None, "sodium": 50, "cholesterol": None, "potassium": None, "calcium": None, "iron": None,
           "vitamin_d": None}
FDC_HIT = {**OFF_HIT, "source": "fdc", "source_id": "123", "barcode": None, "name": "RICE, WHITE", "brand": None,
           "serving_amount": 100, "serving_unit": "g", "serving_g": 100, "label_text": "100 g", "kcal": 130}


@pytest.fixture
def api(monkeypatch):
    with db.conn() as c:
        db.init_shared(c)
        config.init(c)
        core.init(c)
        pantry.init(c)
        c.execute("INSERT INTO users(id, username, display_name) VALUES (1,'ann','Ann'), (2,'bob','Bob'), (3,'cat','Cat'), (4,'dan','Dan')")
        home = households.create(c, "Home", 1)
        households.move(c, 2, home)
        households.create(c, "Cat's", 3)
    calls = []

    async def fake_search(q, limit=8, state=None):
        calls.append(("fdc", q))
        return [dict(FDC_HIT)]

    async def fake_off(q, limit=8):
        calls.append(("off", q))
        return [dict(OFF_HIT)]

    async def fake_barcode(code):
        calls.append(("barcode", code))
        return {"food": dict(OFF_HIT), "note": "", "valid": True}

    async def fake_portions(food, state=None):
        calls.append(("portions", food["source"], food["source_id"]))
        return [{"unit": "cup", "grams": 240}]

    monkeypatch.setattr(lookup, "search", fake_search)
    monkeypatch.setattr(lookup, "search_off", fake_off)
    monkeypatch.setattr(lookup, "barcode", fake_barcode)
    monkeypatch.setattr(lookup, "portions", fake_portions)
    app = FastAPI()
    app.include_router(pantry.router)

    def fake_user(request: Request):
        return {"id": int(request.headers["x-user"]), "username": "u", "display_name": "U", "is_admin": False}

    app.dependency_overrides[deps.current_user] = fake_user
    clients = {n: TestClient(app, headers={"x-user": str(i)}) for n, i in (("ann", 1), ("bob", 2), ("cat", 3), ("dan", 4))}
    return {**clients, "calls": calls, "home": home}


def food_count():
    with db.conn() as c:
        return c.execute("SELECT count(*) FROM foods").fetchone()[0]


def test_empty_pantry_lists_nothing(api):
    r = api["ann"].get("/api/pantry")
    assert r.status_code == 200
    assert r.json() == {"household": {"id": api["home"], "name": "Home"}, "foods": []}


def test_no_household_is_an_empty_list_with_a_note(api):
    r = api["dan"].get("/api/pantry")
    assert r.status_code == 200
    body = r.json()
    assert body["household"] is None and body["foods"] == [] and "household" in body["note"]


def test_search_database_returns_candidates_without_saving(api):
    before = food_count()
    r = api["ann"].get("/api/pantry/search_database", params={"q": " rice "})
    assert r.status_code == 200, r.text
    res = r.json()["results"]
    assert [(f["source"], f["name"]) for f in res] == [("off", "Rice Pudding"), ("fdc", "RICE, WHITE")]
    assert all(f["pantry_id"] is None and "id" not in f for f in res)
    assert sorted(api["calls"]) == [("fdc", "rice"), ("off", "rice")]
    assert food_count() == before
    only_off = api["ann"].get("/api/pantry/search_database", params={"q": "rice", "source": "off"}).json()["results"]
    assert [f["source"] for f in only_off] == ["off"]
    assert api["ann"].get("/api/pantry/search_database", params={"q": "  "}).json() == {"results": []}
    assert api["ann"].get("/api/pantry/search_database", params={"q": "x", "source": "nope"}).status_code == 400


def test_search_database_by_barcode_saves_nothing(api):
    r = api["ann"].get("/api/pantry/search_database/barcode/5000159407236")
    assert r.status_code == 200
    assert [f["name"] for f in r.json()["results"]] == ["Rice Pudding"] and r.json()["valid"] is True
    assert food_count() == 0


def test_search_database_notes_a_miss_and_the_usda_rate_limit(api, monkeypatch):
    async def none(*a, **k):
        return []

    async def limited(q, limit=8, state=None):
        state["limited"] = True
        return []
    monkeypatch.setattr(lookup, "search_off", none)
    monkeypatch.setattr(lookup, "search", none)
    assert "Nothing found" in api["ann"].get("/api/pantry/search_database", params={"q": "zzz"}).json()["note"]
    monkeypatch.setattr(lookup, "search", limited)
    assert "rate limit" in api["ann"].get("/api/pantry/search_database", params={"q": "zzz"}).json()["note"]


def test_adding_a_candidate_makes_a_pantry_food(api):
    cand = api["ann"].get("/api/pantry/search_database", params={"q": "rice"}).json()["results"][0]
    r = api["ann"].post("/api/pantry", json=cand)
    assert r.status_code == 200, r.text
    f = r.json()
    assert f["added"] is True and f["source"] == "pantry" and f["name"] == "Rice Pudding" and f["brand"] == "Ambrosia"
    assert f["kcal"] == 125 and f["serving_unit"] == "pot" and f["serving_g"] == 125 and f["sugars"] == 12
    assert f["barcode"] == "5000159407236" and f["added_by"] == {"id": 1, "name": "Ann"} and f["in_use"] is False
    with db.conn() as c:
        row = c.execute("SELECT * FROM foods WHERE id=?", (f["id"],)).fetchone()
        assert (row["source"], row["household_id"], row["created_by"]) == ("pantry", api["home"], 1)
        assert [tuple(u) for u in c.execute("SELECT unit, grams, source FROM food_units WHERE food_id=?", (f["id"],))] == [("cup", 240, "off")]
    assert ("portions", "off", "5000159407236") in api["calls"]
    listed = api["ann"].get("/api/pantry").json()["foods"]
    assert [x["id"] for x in listed] == [f["id"]]
    again = api["ann"].get("/api/pantry/search_database", params={"q": "rice"}).json()["results"]
    assert again[0]["pantry_id"] == f["id"] and again[1]["pantry_id"] is None


def test_adding_the_same_candidate_twice_gives_back_the_same_row(api):
    first = api["ann"].post("/api/pantry", json=OFF_HIT).json()
    second = api["bob"].post("/api/pantry", json=OFF_HIT).json()
    assert second["id"] == first["id"] and second["added"] is False
    assert len(api["ann"].get("/api/pantry").json()["foods"]) == 1


def test_manual_entry_and_listing_order(api):
    r = api["ann"].post("/api/pantry", json={"name": "Zucchini Bread", "serving_amount": 1, "serving_unit": "slice",
                                             "serving_g": 60, "kcal": 180, "carbs": 30, "protein": 3, "fat": 6})
    assert r.status_code == 200, r.text
    assert r.json()["source"] == "pantry" and r.json()["source_id"] is None
    api["ann"].post("/api/pantry", json={**FDC_HIT})
    names = [f["name"] for f in api["ann"].get("/api/pantry").json()["foods"]]
    assert names == ["RICE, WHITE", "Zucchini Bread"]
    assert api["ann"].post("/api/pantry", json={"name": "", "kcal": 1}).status_code == 400


def test_a_housemate_sees_items_the_other_added(api):
    added = api["ann"].post("/api/pantry", json=OFF_HIT).json()
    seen = api["bob"].get("/api/pantry").json()["foods"]
    assert [(f["id"], f["added_by"]["name"]) for f in seen] == [(added["id"], "Ann")]


def test_someone_outside_the_household_cannot_see_or_add_to_it(api):
    api["ann"].post("/api/pantry", json=OFF_HIT)
    assert api["cat"].get("/api/pantry").json()["foods"] == []
    mine = api["cat"].post("/api/pantry", json=OFF_HIT).json()  # lands in Cat's own household, a separate row
    assert mine["added"] is True
    with db.conn() as c:
        assert c.execute("SELECT household_id FROM foods WHERE id=?", (mine["id"],)).fetchone()[0] != api["home"]
    assert len(api["ann"].get("/api/pantry").json()["foods"]) == 1
    assert api["cat"].get("/api/pantry/search_database", params={"q": "rice"}).json()["results"][0]["pantry_id"] == mine["id"]


def test_no_household_cannot_search_or_add(api):
    before = food_count()
    r = api["dan"].post("/api/pantry", json=OFF_HIT)
    assert r.status_code == 400 and "household" in r.json()["detail"]
    assert api["dan"].get("/api/pantry/search_database", params={"q": "rice"}).status_code == 400
    assert api["dan"].get("/api/pantry/search_database/barcode/5000159407236").status_code == 400
    assert food_count() == before and api["calls"] == []


def test_a_deleted_pantry_food_comes_back_when_added_again(api):
    f = api["ann"].post("/api/pantry", json=OFF_HIT).json()
    with db.conn() as c:
        c.execute("UPDATE foods SET deleted=1 WHERE id=?", (f["id"],))
    assert api["ann"].get("/api/pantry").json()["foods"] == []
    again = api["ann"].post("/api/pantry", json=OFF_HIT).json()
    assert again["id"] == f["id"]
    assert len(api["ann"].get("/api/pantry").json()["foods"]) == 1
