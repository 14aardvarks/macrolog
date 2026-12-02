"""One tap logging from Add (v90): POST /api/entries without amount and unit logs the last amount and unit, else the package's own serving."""
from tests.test_core import BREAD, PB, a, b, env, food, log, TODAY  # noqa: F401  (fixtures)


def test_without_amount_uses_the_last_amount_and_unit(a):
    f = food(a, PB)
    log(a, f, 48, "g", meal="breakfast")
    r = a.post("/api/entries", json={"food_id": f["id"], "meal": "lunch"})
    assert r.status_code == 200, r.text
    e = r.json()
    assert (e["amount"], e["unit"], e["meal"]) == (48, "g", "lunch")
    assert e["kcal"] == 285


def test_without_amount_and_never_logged_uses_the_package_serving(a):
    f = food(a, BREAD)
    e = a.post("/api/entries", json={"food_id": f["id"]}).json()
    assert (e["amount"], e["unit"]) == (1, "slice") and e["kcal"] == 90 and e["meal"] is None


def test_an_amount_alone_is_still_checked(a):
    f = food(a, BREAD)
    assert a.post("/api/entries", json={"food_id": f["id"], "amount": 0, "unit": "slice"}).status_code == 400


# ---------- Log All (v91): POST /api/entries/copy-meal ----------
from datetime import date, timedelta  # noqa: E402

YDAY = (date.today() - timedelta(days=1)).isoformat()


def test_log_all_copies_one_meal_of_yesterday_with_recipe_logs_as_groups(a):
    bread, pb = food(a, BREAD), food(a, PB)
    log(a, bread, 2, day=YDAY, meal="breakfast")
    log(a, pb, 32, "g", day=YDAY, meal="lunch")
    m = a.post("/api/meals", json={"name": "Toast", "items": [{"food_id": bread["id"], "amount": 1, "unit": "slice"},
                                                               {"food_id": pb["id"], "amount": 16, "unit": "g"}]}).json()
    assert a.post(f"/api/meals/{m['id']}/log", json={"day": YDAY, "meal": "breakfast", "amount": 2, "unit": "serving"}).status_code == 200
    r = a.post("/api/entries/copy-meal", json={"day": TODAY, "meal": "breakfast"})
    assert r.status_code == 200, r.text
    out = r.json()
    assert out["count"] == 2 and len(out["entries"]) == 1 and len(out["groups"]) == 1 and out["meal"] == "breakfast"
    day = a.get("/api/day", params={"day": TODAY}).json()
    assert [(e["kind"], e["name"], e["meal"]) for e in day["entries"]] == [("food", "Bread", "breakfast"), ("recipe", "Toast", "breakfast")]
    assert day["entries"][1]["amount"] == 2 and out["kcal"] == day["totals"]["kcal"]
    for i in out["entries"]:
        assert a.delete(f"/api/entries/{i}").status_code == 200
    for g in out["groups"]:
        assert a.delete(f"/api/entry-groups/{g}").status_code == 200
    assert a.get("/api/day", params={"day": TODAY}).json()["entries"] == []


def test_log_all_to_another_meal_and_nothing_to_copy(a, b):
    bread = food(a, BREAD)
    log(a, bread, 1, day=YDAY, meal=None)
    out = a.post("/api/entries/copy-meal", json={"day": TODAY, "meal": None, "to_meal": "snack"}).json()
    assert out["count"] == 1 and out["meal"] == "snack"
    assert a.post("/api/entries/copy-meal", json={"day": TODAY, "meal": "dinner"}).status_code == 400
    assert b.post("/api/entries/copy-meal", json={"day": TODAY, "meal": None}).status_code == 400  # someone else's day is not mine
    assert a.post("/api/entries/copy-meal", json={"day": TODAY, "meal": "brunch"}).status_code == 400


def test_log_all_leaves_out_deleted_foods(a):
    bread, pb = food(a, BREAD), food(a, PB)
    log(a, bread, 1, day=YDAY, meal="lunch")
    log(a, pb, 32, "g", day=YDAY, meal="lunch")
    a.delete(f"/api/foods/{pb['id']}")
    out = a.post("/api/entries/copy-meal", json={"day": TODAY, "meal": "lunch"}).json()
    assert out["count"] == 1


def test_recent_takes_a_limit(a):
    for i in range(3):
        log(a, food(a, {**BREAD, "name": f"Bread {i}"}), 1)
    assert len(a.get("/api/quick/recent", params={"limit": 2}).json()["items"]) == 2
    assert len(a.get("/api/quick/recent", params={"limit": 500}).json()["items"]) == 3


# ---------- Quick Add (v96): Calories alone is enough for a custom food ----------

def test_calories_alone_make_a_food_of_one_serving_with_zero_macros(a):
    r = a.post("/api/foods", json={"source": "custom", "name": "Office cookie", "kcal": 220})
    assert r.status_code == 200, r.text
    f = r.json()
    assert (f["serving_amount"], f["serving_unit"], f["kcal"]) == (1, "serving", 220)
    assert (f["carbs"], f["protein"], f["fat"]) == (0, 0, 0) and f["kcal_estimated"] is False
    e = a.post("/api/entries", json={"food_id": f["id"], "meal": "snack"}).json()
    assert (e["amount"], e["unit"], e["kcal"]) == (1, "serving", 220)


def test_a_blank_macro_is_zero_only_when_calories_are_given(a):
    f = a.post("/api/foods", json={"source": "custom", "name": "Shake", "serving_amount": 1, "serving_unit": "cup", "kcal": 180, "protein": 30}).json()
    assert (f["carbs"], f["protein"], f["fat"]) == (0, 30, 0)
    r = a.post("/api/foods", json={"source": "custom", "name": "Nothing", "serving_amount": 1, "serving_unit": "cup", "protein": 30})
    assert r.status_code == 400 and "carbs" in r.text  # no calories: the macros are needed to estimate them
    r = a.post("/api/foods", json={"source": "custom", "name": "Half", "serving_unit": "cup", "kcal": 10})
    assert r.status_code == 400  # a unit without an amount is still an error; only both blank mean one serving
