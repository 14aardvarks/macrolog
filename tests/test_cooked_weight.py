"""Cooked Weight (issue #77): every recipe has a cooked weight in grams so it logs by weight. The automatic estimate (Claude's at
import, else the ingredient grams with typical cooking changes), the user's own number (meals.yield_amount and yield_unit) kept
apart from it, reset to the estimate, the estimate following ingredient changes, where logging starts, and the saved empty pot."""
import pytest

from app import core, db, recipe_ai, units
from tests.test_core import BREAD, PB, a, b, env, food  # noqa: F401

SEITAN = {"name": "Vital wheat gluten", "serving_amount": 100, "serving_unit": "g", "kcal": 370, "carbs": 14, "protein": 75, "fat": 2}
RICE = {"name": "Rice, white, long-grain, raw", "serving_amount": 100, "serving_unit": "g", "kcal": 360, "carbs": 80, "protein": 7, "fat": 1}
WATER = {"name": "Water", "serving_amount": 100, "serving_unit": "g", "kcal": 0, "carbs": 0, "protein": 0, "fat": 0}
LINES = [{"text": "300 g vital wheat gluten", "amount": 300, "unit": "g", "name": "vital wheat gluten"},
         {"text": "400 g water", "amount": 400, "unit": "g", "name": "water"}]


def imported(client, cooked_g=600, rows=LINES):
    r = client.post("/api/meals/import", json={"name": "Seitan", "servings": 4, "ingredients": rows, "cooked_g": cooked_g})
    assert r.status_code == 200, r.text
    return r.json()


def matched(client, m, f, amount=300):
    item = m["items"][0]["id"]
    r = client.patch(f"/api/meals/{m['id']}/items/{item}", json={"food_id": f["id"], "amount": amount, "unit": "g"})
    assert r.status_code == 200, r.text
    return r.json()


def whole(m, unit="g"):
    return {p["unit"]: p["whole"] for p in m["portions"]}.get(unit)


def test_log_68_g_of_a_600_g_recipe(a):
    m = matched(a, imported(a), food(a, SEITAN))  # 300 g of gluten: 1110 kcal; Claude says the pot weighs 600 g
    assert m["cooked"] == {"grams": 600.0, "set": False, "source": "claude", "estimate": 600.0, "estimate_source": "claude"}
    assert whole(m) == 600 and m["portions"][2]["unit"] == "g"
    r = a.post(f"/api/meals/{m['id']}/log", json={"amount": 68, "unit": "g"})
    assert r.status_code == 200, r.text
    assert r.json()["entries"][0]["amount"] == pytest.approx(300 * 68 / 600, abs=1e-3)
    g = r.json()["group"]
    assert (g["amount"], g["unit"]) == (68, "g") and g["fraction"] == pytest.approx(68 / 600) and g["kcal"] == pytest.approx(1110 * 68 / 600, abs=0.01)
    # the same with a typed cooked weight
    a.patch(f"/api/meals/{m['id']}", json={"yield": {"amount": 600, "unit": "g"}})
    r = a.post(f"/api/meals/{m['id']}/log", json={"amount": 68, "unit": "g"}).json()["group"]
    assert r["kcal"] == pytest.approx(1110 * 68 / 600, abs=0.01)


def test_brand_new_recipe_logs_by_grams_with_no_setup(a):
    bread, pb = food(a, BREAD), food(a, PB)
    m = a.post("/api/meals", json={"name": "Toast", "items": [{"food_id": bread["id"], "amount": 2, "unit": "slice"},
                                                            {"food_id": pb["id"], "amount": 2, "unit": "tbsp"}]}).json()
    assert m["yield"] is None and m["cooked"]["grams"] == 100 and m["cooked"]["source"] == "table"
    assert m["log_start"] == {"amount": 1, "unit": "serving"}  # no log yet: one serving (audit 2, list P2)
    assert "g" in [p["unit"] for p in m["portions"]]  # grams still work with no setup
    g = a.post(f"/api/meals/{m['id']}/log", json={"amount": 25, "unit": "g"}).json()["group"]
    assert g["kcal"] == pytest.approx(370 / 4, abs=0.01)


def test_override_is_kept_apart_and_reset_returns_to_the_estimate(a):
    m = matched(a, imported(a), food(a, SEITAN))
    url = f"/api/meals/{m['id']}"
    r = a.patch(url, json={"yield": {"amount": 550, "unit": "g"}}).json()
    assert r["cooked"] == {"grams": 550.0, "set": True, "source": "user", "estimate": 600.0, "estimate_source": "claude"}
    assert whole(r) == 550 and r["yield"] == {"amount": 550, "unit": "g"}
    with db.conn() as c:
        assert c.execute("SELECT yield_amount, est_yield_g FROM meals WHERE id=?", (m["id"],)).fetchone()[:] == (550, 600)
    r = a.patch(url, json={"yield": None}).json()  # Reset, or a blank box
    assert r["yield"] is None and r["cooked"]["set"] is False and r["cooked"]["grams"] == 600 and whole(r) == 600


def test_table_estimate_follows_ingredient_changes(a):
    rice, water = food(a, RICE), food(a, WATER)
    m = a.post("/api/meals", json={"name": "Rice", "items": [{"food_id": rice["id"], "amount": 200, "unit": "g"},
                                                           {"food_id": water["id"], "amount": 400, "unit": "g"}]}).json()
    assert m["cooked"]["grams"] == pytest.approx(200 * 2.8) and m["cooked"]["source"] == "table"  # water adds nothing
    item = m["items"][0]["id"]
    m = a.patch(f"/api/meals/{m['id']}/items/{item}", json={"food_id": rice["id"], "amount": 100, "unit": "g"}).json()
    assert m["cooked"]["grams"] == pytest.approx(280) and whole(m) == pytest.approx(280)
    m = a.patch(f"/api/meals/{m['id']}/items/{item}", json={"skipped": True}).json()
    assert m["cooked"]["grams"] is None and whole(m) is None  # nothing counted: no grams to log by
    m = a.patch(f"/api/meals/{m['id']}/items/{item}", json={"skipped": False}).json()
    assert m["cooked"]["grams"] == pytest.approx(280)
    m = a.patch(f"/api/meals/{m['id']}", json={"yield": {"amount": 300, "unit": "g"}}).json()
    m = a.patch(f"/api/meals/{m['id']}/items/{item}", json={"food_id": rice["id"], "amount": 150, "unit": "g"}).json()
    assert m["cooked"]["grams"] == 300 and m["cooked"]["estimate"] == pytest.approx(420)  # the override holds, the estimate moves
    m = a.patch(f"/api/meals/{m['id']}", json={"yield": None}).json()
    assert m["cooked"]["grams"] == pytest.approx(420)


def test_claude_estimate_stays_through_matching_and_scales_with_a_real_change(a):
    m = imported(a)
    assert m["cooked"]["grams"] == 600 and whole(m) == 600 and m["matched"] == 0  # unmatched rows add no nutrition, the pot still weighs 600 g
    m = matched(a, m, food(a, SEITAN))
    assert m["cooked"]["source"] == "claude"
    m = a.patch(f"/api/meals/{m['id']}/items/{m['items'][0]['id']}", json={"food_id": None}).json()
    assert m["cooked"]["source"] == "claude"  # unmatching changes nothing in the pot
    m = matched(a, m, food(a, SEITAN), amount=300)
    m = matched(a, m, food(a, SEITAN), amount=450)  # a new amount on a counted row: Claude's weight scales (audit 2, screen B4)
    assert m["cooked"]["source"] == "claude" and m["cooked"]["grams"] == pytest.approx(900, abs=0.2)
    m = matched(a, m, food(a, SEITAN), amount=300)  # and changing it back lands on the same weight again
    assert m["cooked"]["source"] == "claude" and m["cooked"]["grams"] == pytest.approx(600, abs=0.2)
    for change in ("add", "delete", "skip", "uncounted"):  # rows that count nothing move nothing
        m = imported(a)
        mid = m["id"]
        if change == "add":
            r = a.post(f"/api/meals/{mid}/items", json={"src": {"text": "salt", "name": "salt"}})
        elif change == "delete":
            r = a.delete(f"/api/meals/{mid}/items/{m['items'][1]['id']}")
        elif change == "skip":
            r = a.patch(f"/api/meals/{mid}/items/{m['items'][1]['id']}", json={"skipped": True})
        else:
            matched(a, m, food(a, SEITAN))
            r = a.delete(f"/api/meals/{mid}/uncounted")
        assert r.status_code == 200, (change, r.text)
        assert r.json()["cooked"]["source"] == "claude" and r.json()["cooked"]["grams"] == 600, change


def test_old_recipes_with_a_yield_keep_working(a):
    bread, pb = food(a, BREAD), food(a, PB)
    m = a.post("/api/meals", json={"name": "Toast", "items": [{"food_id": bread["id"], "amount": 2, "unit": "slice"},
                                                            {"food_id": pb["id"], "amount": 2, "unit": "tbsp"}]}).json()
    url = f"/api/meals/{m['id']}"
    with db.conn() as c:  # stored before issue #77: a yield in ounces
        c.execute("UPDATE meals SET yield_amount=10, yield_unit='oz' WHERE id=?", (m["id"],))
    m = a.get(url).json()
    assert m["cooked"]["set"] is True and m["cooked"]["grams"] == pytest.approx(283.5, abs=0.1)
    assert [p["unit"] for p in m["portions"]][:3] == ["serving", "pct", "oz"] and whole(m) == pytest.approx(283.495)
    g = a.post(f"{url}/log", json={"amount": 5, "unit": "oz"}).json()["group"]
    assert g["fraction"] == pytest.approx(0.5)
    with db.conn() as c:  # a volume yield: its units stay, grams come from the estimate
        c.execute("UPDATE meals SET yield_amount=2, yield_unit='cup' WHERE id=?", (m["id"],))
    m = a.get(url).json()
    assert whole(m, "cup") == 2 and whole(m) == 100 and m["cooked"]["set"] is False
    assert a.post(f"{url}/log", json={"amount": 1, "unit": "cup"}).json()["group"]["fraction"] == pytest.approx(0.5)
    assert a.get(url).json()["log_start"] == {"amount": 1, "unit": "cup"}  # the last log of it, in its own unit


def test_log_start_is_each_recipes_own_last_log_never_another_recipes(a, b):
    # Audit 2, list B2: one 68 g log once made almost every other recipe start at 68 g
    bread = food(a, BREAD)
    mk = lambda c, n: c.post("/api/meals", json={"name": n, "items": [{"food_id": bread["id"], "amount": 4, "unit": "slice"}]}).json()
    one, two = mk(a, "One"), mk(a, "Two")
    assert one["log_start"] == {"amount": 1, "unit": "serving"}
    a.post(f"/api/meals/{one['id']}/log", json={"amount": 68, "unit": "g"})
    assert a.get(f"/api/meals/{two['id']}").json()["log_start"] == {"amount": 1, "unit": "serving"}  # never my grams from another recipe
    a.post(f"/api/meals/{two['id']}/log", json={"amount": 1, "unit": "serving"})
    assert a.get(f"/api/meals/{two['id']}").json()["log_start"] == {"amount": 1, "unit": "serving"}  # remembered per recipe
    assert a.get(f"/api/meals/{one['id']}").json()["log_start"] == {"amount": 68, "unit": "g"}
    a.patch(f"/api/meals/{one['id']}", json={"shared": True})
    assert b.get(f"/api/meals/{one['id']}").json()["log_start"] == {"amount": 1, "unit": "serving"}  # my own logs only


def test_cooked_factor_table():
    for name, f in [("Rice, white, long-grain, raw", 2.8), ("Rice, white, cooked", 1), ("Brown rice flour", 1), ("Penne pasta", 2.2),
                    ("Pasta sauce", 0.85), ("Red lentils", 2.5), ("Lentils, canned", 1), ("Rolled oats", 2.0), ("Oat milk", 1),
                    ("Black beans", 1), ("Dried black beans", 2.5), ("Beans, black, mature seeds, raw", 2.5), ("Green beans, raw", 1),
                    ("Chicken stock", 0.85), ("Red wine", 0.6), ("Licorice", 1), ("Vital wheat gluten", 1), ("", 1), (None, 1)]:
        assert units.cooked_factor(name) == f, name


def test_import_cooked_g_validation(a):
    assert imported(a, cooked_g=None)["cooked"]["grams"] is None
    assert imported(a, cooked_g=0)["cooked"]["grams"] is None
    for bad in (-1, "x", 2_000_000, True):
        r = a.post("/api/meals/import", json={"name": "S", "ingredients": LINES, "cooked_g": bad})
        assert r.status_code == 400, bad


def test_duplicate_keeps_the_estimate(a):
    m = imported(a)
    d = a.post(f"/api/meals/{m['id']}/duplicate").json()
    assert d["cooked"]["grams"] == 600 and d["cooked"]["source"] == "claude"


def test_import_tool_asks_for_a_plain_cooked_weight():
    prop = recipe_ai.IMPORT_TOOL["input_schema"]["properties"]["cooked_g"]
    assert prop["type"] == "number" and "cooked_g" in recipe_ai.IMPORT_TOOL["input_schema"]["required"]
    assert "cooked_g" in recipe_ai.URL_IMPORT_TOOL["input_schema"]["required"]
    for raw, want in [(640.04, 640.0), (0, None), (-5, None), ("x", None), (5_000_000, None)]:
        assert recipe_ai.clean_recipe({"name": "S", "ingredients": [], "cooked_g": raw})[0]["cooked_g"] == want


def test_saved_empty_pot_weight(a, b):
    assert a.get("/api/settings").json()["container_g"] is None
    assert a.put("/api/settings", json={"container_g": 1250}).json()["container_g"] == 1250
    assert a.get("/api/settings").json()["container_g"] == 1250 and b.get("/api/settings").json()["container_g"] is None
    a.put("/api/settings", json={"start_screen": "scan"})
    assert a.get("/api/settings").json()["container_g"] == 1250
    for bad in (-1, "x", 200_000, True, [1]):
        assert a.put("/api/settings", json={"container_g": bad}).status_code == 400, bad
    assert a.put("/api/settings", json={"container_g": None}).json()["container_g"] is None


def test_older_database_gains_the_columns(tmp_path, monkeypatch):
    monkeypatch.setenv("DB_PATH", str(tmp_path / "old.db"))
    with db.conn() as c:
        db.init_shared(c)
        c.execute("CREATE TABLE meals(id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL, name TEXT NOT NULL, created_at TEXT DEFAULT CURRENT_TIMESTAMP)")
        c.execute("CREATE TABLE settings(user_id INTEGER PRIMARY KEY, start_screen TEXT NOT NULL DEFAULT 'today', default_meal TEXT)")
        core.init(c)
        assert "est_yield_g" in {r[1] for r in c.execute("PRAGMA table_info(meals)")}
        assert "container_g" in {r[1] for r in c.execute("PRAGMA table_info(settings)")}
