"""Building a recipe in steps (v110): an empty recipe first, ingredients added later in batches (typed lines and scanned
barcodes), seasonings skipped as they are added, one batch match, then a review that decides one line at a time."""
import pytest
from fastapi import FastAPI, HTTPException, Request
from fastapi.testclient import TestClient

from app import config, core, db, deps, households, lookup, pantry, recipe_ai

def upc(base11):
    return base11 + str(lookup.check_digit(base11))


BEANS, OAT, MISS = upc("73100000001"), upc("73100000002"), upc("73100000003")
SCANNED = {"source": "off", "source_id": BEANS, "barcode": BEANS, "name": "Black Beans", "brand": "Bush's",
           "serving_amount": 130, "serving_unit": "g", "serving_g": 130, "label_text": "1/2 cup (130 g)",
           "kcal": 110, "carbs": 20, "protein": 7, "fat": 0.5, "fiber": 6}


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
        whole = {}
        for name, kcal in (("Flour", 364), ("Sugar", 387), ("Brown Sugar", 380), ("Milk", 42), ("Butter", 717)):
            whole[name] = c.execute("INSERT INTO foods(source, source_id, name, serving_amount, serving_unit, serving_g, kcal, carbs, protein, fat) "
                                    "VALUES ('whole', ?, ?, 100, 'g', 100, ?, 10, 5, 2)", (name.lower(), name, kcal)).lastrowid
    calls = []

    async def fake_barcode(code):
        calls.append(("barcode", code))
        if code == SCANNED["barcode"]:
            return {"food": dict(SCANNED), "note": "", "valid": True}
        return {"food": None, "note": "Not found in Open Food Facts or USDA.", "valid": True}

    async def fake_portions(food, state=None):
        calls.append(("portions", food["source"], food["source_id"]))
        return []

    async def no_search(*a, **k):
        return []
    monkeypatch.setattr(lookup, "barcode", fake_barcode)
    monkeypatch.setattr(lookup, "portions", fake_portions)
    monkeypatch.setattr(lookup, "search", no_search)
    monkeypatch.setattr(lookup, "search_off", no_search)
    app = FastAPI()
    app.include_router(core.router)
    app.include_router(recipe_ai.router)
    app.include_router(pantry.router)

    def fake_user(request: Request):
        return {"id": int(request.headers["x-user"]), "username": "u", "display_name": "U", "is_admin": False}

    app.dependency_overrides[deps.current_user] = fake_user
    clients = {n: TestClient(app, headers={"x-user": str(i)}) for n, i in (("ann", 1), ("bob", 2), ("cat", 3), ("dan", 4))}
    return {**clients, "calls": calls, "home": home, "whole": whole}


def new_recipe(client, **kw):
    r = client.post("/api/meals/new", json={"name": "Cake", **kw})
    assert r.status_code == 200, r.text
    return r.json()


def add(client, mid, **body):
    r = client.post(f"/api/recipes/{mid}/lines", json=body)
    assert r.status_code == 200, r.text
    return r.json()


def line(name, amount=None, unit=None):
    return {"name": name, **({"amount": amount} if amount is not None else {}), **({"unit": unit} if unit else {})}


def by_id(meal, iid):
    return next(i for i in meal["items"] if i["id"] == iid)


# ---------------------------------------------------------------- creating empty, filling later

def test_an_empty_recipe_is_created_then_filled_in_separate_passes(api):
    m = new_recipe(api["ann"], servings=8, meals=["dessert"], steps=["Mix", "Bake"], **{"yield": {"amount": 900, "unit": "g"}})
    assert m["items"] == [] and (m["needed"], m["matched"], m["pending"], m["complete"]) == (0, 0, 0, False)
    assert (m["servings"], m["meals"], m["steps"], m["yield"]) == (8, ["dessert"], ["Mix", "Bake"], {"amount": 900, "unit": "g"})
    assert api["ann"].get(f"/api/meals/{m['id']}").json()["items"] == []
    assert any(x["id"] == m["id"] for x in api["ann"].get("/api/meals").json()["meals"])
    r = api["ann"].post(f"/api/meals/{m['id']}/log", json={})
    assert r.status_code == 400  # nothing matched yet, the usual refusal
    first = add(api["ann"], m["id"], ingredients=[line("flour", 2, "cup"), line("sugar", 1, "cup")])
    assert [i["src"]["name"] for i in first["recipe"]["items"]] == ["flour", "sugar"]
    assert first["added"] == [i["id"] for i in first["recipe"]["items"]] and first["auto_skipped"] == [] and first["scans"] == []
    later = add(api["ann"], m["id"], ingredients=[line("milk", 1, "cup")])
    assert [i["src"]["name"] for i in later["recipe"]["items"]] == ["flour", "sugar", "milk"]
    assert later["added"] == [later["recipe"]["items"][2]["id"]]
    assert later["recipe"]["pending"] == 3 and all(i["pending"] and i["suggestion"] is None for i in later["recipe"]["items"])


@pytest.mark.parametrize("body", [{"name": ""}, {"name": "x" * 201}, {"name": "R", "servings": 0}, {"name": "R", "meals": ["brunch"]},
                                  {"name": "R", "items": []}, {"name": "R", "yield": {"amount": 1, "unit": "slice"}}])
def test_new_recipe_validation(api, body):
    assert api["ann"].post("/api/meals/new", json=body).status_code == 400


def test_adding_lines_checks_the_body_and_the_owner(api):
    m = new_recipe(api["ann"])
    url = f"/api/recipes/{m['id']}/lines"
    for body in ({}, {"ingredients": []}, {"ingredients": "x"}, {"ingredients": [{"amount": 1}]}, {"evil": 1},
                 {"scans": [{}]}, {"scans": [{"barcode": "1", "food_id": 1}]}, {"scans": [{"barcode": ""}]},
                 {"scans": [{"barcode": "1", "amount": 1}]}):
        assert api["ann"].post(url, json=body).status_code == 400, body
    assert api["cat"].post(url, json={"ingredients": [line("salt")]}).status_code == 404
    assert api["ann"].post(url, json={"ingredients": [line("x", 1, "g")] * 101}).status_code == 409
    assert api["ann"].post(url, json={"scans": [{"food_id": 9999}]}).status_code == 404
    assert api["ann"].get(f"/api/meals/{m['id']}").json()["items"] == []


# ---------------------------------------------------------------- scanning

def test_a_scan_batch_makes_lines_and_adds_new_products_to_pantry(api):
    ann, calls = api["ann"], api["calls"]
    known = ann.post("/api/pantry", json={"name": "Oat Milk", "barcode": OAT, "serving_amount": 240, "serving_unit": "ml",
                                          "serving_ml": 240, "kcal": 120, "carbs": 16, "protein": 3, "fat": 5}).json()
    m = new_recipe(ann)
    out = add(ann, m["id"], scans=[{"barcode": OAT}, {"barcode": BEANS}, {"barcode": MISS}, {"barcode": BEANS}])
    assert [(s["barcode"], s["status"], s["pantry_added"]) for s in out["scans"]] == [
        (OAT, "matched", False), (BEANS, "matched", True), (MISS, "missed", False), (BEANS, "matched", False)]
    assert out["scans"][0]["food_id"] == known["id"]  # already in Pantry: no lookup for it
    assert [c for c in calls if c[0] == "barcode"] == [("barcode", BEANS), ("barcode", MISS)]  # one lookup per distinct code
    miss = out["scans"][2]
    assert miss["item_id"] is None and miss["food_id"] is None and "Not found" in miss["note"]
    items = out["recipe"]["items"]
    assert len(items) == 3 and out["added"] == [i["id"] for i in items]
    beans = out["scans"][1]["food_id"]
    assert [i["food_id"] for i in items] == [known["id"], beans, beans]
    # no amount was scanned: one label serving to confirm, so every scan waits in the review
    assert all(i["check"] and i["pending"] and not i["matched"] for i in items)
    assert (items[1]["amount"], items[1]["unit"], items[1]["src"]["name"]) == (130, "g", "Black Beans")
    pantry_names = [f["name"] for f in api["bob"].get("/api/pantry").json()["foods"]]
    assert pantry_names == ["Black Beans", "Oat Milk"]  # the housemate sees the scanned product
    with db.conn() as c:
        assert c.execute("SELECT source, household_id FROM foods WHERE id=?", (beans,)).fetchone()[:] == ("pantry", api["home"])
    # the miss goes through Pantry's own Enter It Yourself, then comes back as a food_id scan, with an amount this time
    made = ann.post("/api/pantry", json={"name": "Cocoa Nibs", "barcode": MISS, "serving_amount": 28, "serving_unit": "g",
                                         "kcal": 130, "carbs": 10, "protein": 4, "fat": 12}).json()
    more = add(ann, m["id"], scans=[{"food_id": made["id"], "amount": 56, "unit": "g"}])
    row = by_id(more["recipe"], more["added"][0])
    assert row["matched"] and not row["pending"] and (row["amount"], row["unit"]) == (56, "g") and row["kcal"] == 260
    assert (row["src"]["amount"], row["src"]["unit"], row["src"]["name"]) == (56, "g", "Cocoa Nibs")
    again = add(ann, m["id"], scans=[{"barcode": MISS}])  # now in Pantry: found locally
    assert again["scans"][0]["food_id"] == made["id"] and [c for c in calls if c == ("barcode", MISS)] == [("barcode", MISS)]


def test_scanning_needs_a_household(api):
    m = new_recipe(api["dan"])
    r = api["dan"].post(f"/api/recipes/{m['id']}/lines", json={"scans": [{"barcode": BEANS}]})
    assert r.status_code == 400 and "household" in r.json()["detail"]
    assert api["calls"] == []
    assert api["dan"].get(f"/api/meals/{m['id']}").json()["items"] == []


# ---------------------------------------------------------------- seasonings

@pytest.mark.parametrize("name,amount,unit,want", [
    ("salt", None, None, True), ("kosher salt", 1, "tsp", True), ("ground black pepper", 0.5, "tsp", True),
    ("ground cumin", 1, "tbsp", True), ("garlic powder", 1, "tsp", True), ("red pepper flakes", 0.5, "tsp", True),
    ("crushed red pepper", 1, "pinch", True), ("bay leaves", 2, "count", True), ("cinnamon stick", 1, "stick", True),
    ("Italian seasoning", 2, "tsp", True), ("cumin seeds", 1, "tsp", True), ("fresh rosemary", 2, "sprig", True),
    ("salt and pepper", None, None, True), ("smoked paprika", 5, "g", True),
    ("garlic", 3, "clove", False), ("red bell pepper", 1, "count", False), ("red pepper", 2, "tbsp", False),
    ("dill pickles", 2, "cup", False), ("sage sausage", 1, "lb", False), ("fennel bulb", 1, "count", False),
    ("salted butter", 1, "tbsp", False), ("flour", 1, "tsp", False), ("cinnamon", 0.5, "cup", False), ("jalapeno pepper", 1, "count", False),
])
def test_seasoning_detector(name, amount, unit, want):
    assert recipe_ai.is_seasoning(name, amount, unit) is want


def test_seasonings_are_skipped_as_added_and_can_be_unskipped(api):
    ann = api["ann"]
    m = new_recipe(ann)
    out = add(ann, m["id"], ingredients=[line("flour", 2, "cup"), line("salt"), line("ground cinnamon", 1, "tsp"),
                                         line("red bell pepper", 1), line("garlic", 3, "clove")])
    items = out["recipe"]["items"]
    assert [i["auto_skipped"] for i in items] == [False, True, True, False, False]
    assert out["auto_skipped"] == [items[1]["id"], items[2]["id"]]
    assert all(i["skipped"] and not i["pending"] for i in items[1:3])
    assert (out["recipe"]["auto_skipped"], out["recipe"]["skipped"], out["recipe"]["pending"]) == (2, 2, 3)
    # the guess was wrong: un-skip it, and it joins the review like any line
    r = ann.patch(f"/api/meals/{m['id']}/items/{items[2]['id']}", json={"skipped": False}).json()
    row = by_id(r, items[2]["id"])
    assert not row["skipped"] and not row["auto_skipped"] and row["pending"]
    assert (r["auto_skipped"], r["pending"]) == (1, 4)
    nxt = ann.get(f"/api/recipes/{m['id']}/review/next", params={"after": items[1]["id"]}).json()
    assert nxt["item"]["id"] == items[2]["id"]
    # a skip the user makes themselves is theirs, not a guess
    r = ann.patch(f"/api/meals/{m['id']}/items/{items[2]['id']}", json={"skipped": True}).json()
    assert by_id(r, items[2]["id"])["skipped"] and not by_id(r, items[2]["id"])["auto_skipped"]
    # the single row route and the import route keep their behavior: nothing skipped automatically there
    one = ann.post(f"/api/meals/{m['id']}/items", json={"src": {"name": "salt"}}).json()
    assert not by_id(one, one["added"])["skipped"]


# ---------------------------------------------------------------- one line at a time review

def build(api):
    """Flour, sugar, a mystery line, a pinch of salt and a scanned can, with the batch matched by search."""
    ann = api["ann"]
    m = new_recipe(ann, servings=4)
    out = add(ann, m["id"], ingredients=[line("flour", 200, "g"), line("sugar", 100, "g"), line("zzz mystery", 1, "cup"), line("salt", 1, "pinch")],
              scans=[{"barcode": BEANS}])
    ids = out["added"]
    r = ann.post(f"/api/recipes/{m['id']}/review/match", json={})
    assert r.status_code == 200, r.text
    return m["id"], ids, r.json()


def test_review_walks_every_line_in_order(api):
    ann, w = api["ann"], api["whole"]
    mid, (flour, sugar, mystery, salt, can), res = build(api)
    assert res["matched"] == [flour, sugar] and res["unmatched"] == [mystery]  # the scan has a food, the salt was skipped
    assert res["claude"] is None and res["claude_error"] is None
    rec = res["recipe"]
    assert by_id(rec, flour)["suggestion"]["food"]["id"] == w["Flour"] and by_id(rec, sugar)["suggestion"]["food"]["id"] == w["Sugar"]
    assert by_id(rec, mystery)["suggestion"]["kind"] == "none"
    assert all(not i["matched"] for i in rec["items"])  # nothing accepted on its own, even a confident pick
    nxt = res["next"]
    assert (nxt["item"]["id"], nxt["index"], nxt["pending"], nxt["done"], nxt["query"]) == (flour, 1, 4, False, "flour")
    assert w["Flour"] not in [f["id"] for f in nxt["candidates"]]  # the suggestion is not repeated among the others
    url = f"/api/recipes/{mid}/review"
    # 1. accept the suggestion
    r = ann.post(f"{url}/{flour}", json={"action": "accept"}).json()
    row = by_id(r["recipe"], flour)
    assert row["matched"] and not row["pending"] and row["suggestion"] is None and (row["amount"], row["unit"]) == (200, "g")
    assert (r["next"]["item"]["id"], r["next"]["index"], r["next"]["pending"]) == (sugar, 1, 3)
    assert r["recipe"]["kcal"] == 728
    assert ann.post(f"{url}/{flour}", json={"action": "accept"}).status_code == 409  # decided: no longer in the review
    # 2. pick another candidate; the amount comes from the line
    assert w["Brown Sugar"] in [f["id"] for f in r["next"]["candidates"]]
    r = ann.post(f"{url}/{sugar}", json={"action": "pick", "food_id": w["Brown Sugar"]}).json()
    row = by_id(r["recipe"], sugar)
    assert row["food_id"] == w["Brown Sugar"] and row["matched"] and (row["amount"], row["unit"]) == (100, "g")
    assert r["next"]["item"]["id"] == mystery and r["next"]["candidates"] == []
    # 3. nothing to accept on a line with no match; leave it for later
    assert ann.post(f"{url}/{mystery}", json={"action": "accept"}).status_code == 409
    r = ann.post(f"{url}/{mystery}", json={"action": "later"}).json()
    assert r["next"]["item"]["id"] == can and by_id(r["recipe"], mystery)["pending"]
    # 4. the scanned can: confirm its amount
    r = ann.post(f"{url}/{can}", json={"action": "accept", "amount": 260, "unit": "g"}).json()
    row = by_id(r["recipe"], can)
    assert row["matched"] and not row["check"] and (row["amount"], row["unit"]) == (260, "g")
    assert r["next"]["item"] is None and r["next"]["pending"] == 1 and not r["next"]["done"]  # the line left for later
    # back to the top: the mystery line again, then skip it
    nxt = ann.get(f"{url}/next").json()
    assert nxt["item"]["id"] == mystery and nxt["index"] == 1
    r = ann.post(f"{url}/{mystery}", json={"action": "skip"}).json()
    assert r["next"] == {"item": None, "index": None, "pending": 0, "done": True, "query": None, "candidates": []}
    rec = r["recipe"]
    assert (rec["matched"], rec["pending"], rec["skipped"], rec["complete"]) == (3, 0, 2, True)
    assert ann.post(f"/api/meals/{mid}/log", json={}).status_code == 200


def test_pick_without_a_known_amount_stays_next_as_check_amount(api):
    ann = api["ann"]
    mid, (flour, *_), _ = build(api)
    cocoa = ann.post("/api/pantry", json={"name": "Cocoa", "serving_amount": 1, "serving_unit": "bar", "kcal": 200,
                                          "carbs": 20, "protein": 3, "fat": 12}).json()
    r = ann.post(f"/api/recipes/{mid}/review/{flour}", json={"action": "pick", "food_id": cocoa["id"]}).json()
    row = by_id(r["recipe"], flour)
    assert row["check"] and row["pending"] and row["food_id"] == cocoa["id"]
    assert r["next"]["item"]["id"] == flour  # still this line: its amount needs a look
    r = ann.post(f"/api/recipes/{mid}/review/{flour}", json={"action": "accept"}).json()
    assert by_id(r["recipe"], flour)["matched"] and r["next"]["item"]["id"] != flour


def test_review_checks_bodies_and_rights(api):
    ann = api["ann"]
    mid, (flour, *_), _ = build(api)
    url = f"/api/recipes/{mid}/review"
    for body in ({}, {"action": "eat"}, {"action": "pick"}, {"action": "accept", "food_id": 1}, {"action": "skip", "amount": 1, "unit": "g"},
                 {"action": "accept", "amount": 1}):
        assert ann.post(f"{url}/{flour}", json=body).status_code == 400, body
    assert ann.post(f"{url}/999999", json={"action": "skip"}).status_code == 404
    assert api["cat"].post(f"{url}/{flour}", json={"action": "skip"}).status_code == 404
    assert api["cat"].get(f"{url}/next").status_code == 404
    assert ann.post(f"{url}/match", json={"method": "magic"}).status_code == 400
    assert ann.post(f"{url}/match", json={"item_ids": [999999]}).status_code == 404


def test_matching_again_only_touches_new_lines(api, monkeypatch):
    ann, w = api["ann"], api["whole"]
    mid, (flour, sugar, mystery, salt, can), _ = build(api)
    url = f"/api/recipes/{mid}/review"
    ann.post(f"{url}/{flour}", json={"action": "accept"})
    ann.post(f"{url}/{sugar}", json={"action": "accept"})
    searched = []
    real = recipe_ai.match_search

    async def spy(meal_id, user, body):
        searched.append(list(body["item_ids"]))
        return await real(meal_id, user, body)
    monkeypatch.setattr(recipe_ai, "match_search", spy)
    out = add(ann, mid, ingredients=[line("milk", 1, "cup"), line("butter", 2, "tbsp")])
    milk, butter = out["added"]
    r = ann.post(f"{url}/match", json={}).json()
    assert searched == [[milk, butter]]  # not the confirmed lines, not the scan, not the miss already searched
    assert r["matched"] == [milk, butter]
    rec = r["recipe"]
    assert by_id(rec, flour)["food_id"] == w["Flour"] and by_id(rec, sugar)["food_id"] == w["Sugar"]
    assert by_id(rec, milk)["suggestion"]["food"]["id"] == w["Milk"]
    assert by_id(rec, mystery)["suggestion"]["kind"] == "none"
    assert r["next"]["item"]["id"] == mystery and r["next"]["pending"] == 4  # mystery, the can, milk, butter in list order
    r = ann.post(f"{url}/{mystery}", json={"action": "later"}).json()
    r = ann.post(f"{url}/{can}", json={"action": "accept"}).json()
    assert by_id(r["recipe"], can)["matched"] and r["next"]["item"]["id"] == milk
    r = ann.post(f"{url}/{milk}", json={"action": "accept"}).json()
    assert r["next"]["item"]["id"] == butter
    # redo re-searches every open line without a food, and item_ids picks just some
    searched.clear()
    ann.post(f"{url}/match", json={"redo": True})
    assert searched == [[mystery, butter]]
    searched.clear()
    ann.post(f"{url}/match", json={"item_ids": [butter, flour]})
    assert searched == [[butter]]


def test_with_claude_asks_for_unsure_lines_and_keeps_search_picks(api, monkeypatch):
    ann = api["ann"]
    m = new_recipe(ann)
    out = add(ann, m["id"], ingredients=[line("flour", 200, "g"), line("zzz mystery", 1, "cup"), line("qqq unknown", 50, "g")])
    flour, mystery, unknown = out["added"]
    asked = []

    async def fake_match(meal_id, user, body):
        asked.append(list(body["item_ids"]))
        est = {"source": "ai", "name": "Mystery Mix", "serving_amount": 100, "serving_unit": "g", "serving_g": 100,
               "kcal": 250, "carbs": 30, "protein": 5, "fat": 10}
        return {"proposals": [{"item_id": mystery, "kind": "estimate", "food": est, "amount": 120, "unit": "g", "check": False, "confident": False},
                              {"item_id": unknown, "kind": "none", "food": None, "confident": False}],
                "used_this_month": 1, "cap": 100}
    monkeypatch.setattr(recipe_ai, "match", fake_match)
    r = ann.post(f"/api/recipes/{m['id']}/review/match", json={"method": "claude"}).json()
    assert asked == [[mystery, unknown]]  # flour had a confident search pick
    assert r["claude"] == {"used_this_month": 1, "cap": 100} and r["claude_error"] is None
    rec = r["recipe"]
    assert by_id(rec, mystery)["suggestion"]["kind"] == "estimate" and by_id(rec, mystery)["suggestion"]["method"] == "claude"
    assert by_id(rec, unknown)["suggestion"]["kind"] == "none"
    # accepting Claude's estimate saves it as the user's food first
    r = ann.post(f"/api/recipes/{m['id']}/review/{mystery}", json={"action": "accept"}).json()
    row = by_id(r["recipe"], mystery)
    assert row["matched"] and row["food"]["name"] == "Mystery Mix" and row["food"]["source"] == "ai" and row["kcal"] == 300

    async def refused(meal_id, user, body):
        raise HTTPException(503, "Claude is not set up.")
    monkeypatch.setattr(recipe_ai, "match", refused)
    more = add(ann, m["id"], ingredients=[line("sugar", 100, "g"), line("www weird", 1, "cup")])
    r = ann.post(f"/api/recipes/{m['id']}/review/match", json={"method": "claude"}).json()
    assert r["claude_error"] == {"status": 503, "detail": "Claude is not set up."}
    assert by_id(r["recipe"], more["added"][0])["suggestion"]["food"]["name"] == "Sugar"  # the search pick stays
