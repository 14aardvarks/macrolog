"""The calendar (v106): GET /api/days, Copy a meal or a day (POST /api/entries/copy-meal with all), its Undo (POST
/api/entries/delete) and Quick Add Calories (POST /api/entries with kcal and no food)."""
from datetime import date, timedelta

from app import db
from tests.test_core import BREAD, PB, a, b, env, food, log, TODAY  # noqa: F401  (fixtures)

YDAY = (date.today() - timedelta(days=1)).isoformat()
TOMORROW = (date.today() + timedelta(days=1)).isoformat()


def days(client, start, end):
    r = client.get("/api/days", params={"start": start, "end": end})
    assert r.status_code == 200, r.text
    return r.json()


def test_days_equal_what_day_shows_and_leave_out_empty_days(a, b):
    bread, pb = food(a, BREAD), food(a, PB)
    log(a, bread, 2, day=YDAY, meal="breakfast")
    log(a, pb, 32, "g", day=TODAY, meal="lunch")
    m = a.post("/api/meals", json={"name": "Toast", "items": [{"food_id": bread["id"], "amount": 1, "unit": "slice"},
                                                               {"food_id": pb["id"], "amount": 16, "unit": "g"}]}).json()
    assert a.post(f"/api/meals/{m['id']}/log", json={"day": TODAY, "meal": "dinner", "amount": 1, "unit": "serving"}).status_code == 200
    a.post("/api/entries", json={"kcal": 350, "day": TODAY})
    log(b, food(b, BREAD), 5, day=TODAY)  # another user's day never shows
    out = days(a, (date.today() - timedelta(days=6)).isoformat(), TODAY)
    assert set(out["days"]) == {YDAY, TODAY}
    for d in (YDAY, TODAY):
        full = a.get("/api/day", params={"day": d}).json()
        got = out["days"][d]
        assert {k: got[k] for k in ("kcal", "carbs", "protein", "fat")} == {k: full["totals"][k] for k in ("kcal", "carbs", "protein", "fat")}
        assert got["percent"] == full["percent"] and got["entries"] == len(full["entries"])
    assert out["targets"] == a.get("/api/day").json()["targets"]
    assert out["days"][TODAY]["entries"] == 3  # peanut butter, the recipe log as one, quick calories


def test_days_count_estimated_calories_like_day(a):
    f = food(a, {**BREAD, "source": "custom"})
    log(a, f, 1, day=TODAY)
    with db.conn() as c:  # an Open Food Facts row stored with 0 kcal before estimates existed
        c.execute("UPDATE foods SET source='off' WHERE id=?", (f["id"],))
        c.execute("UPDATE entries SET kcal=0, kcal_estimated=0 WHERE food_id=?", (f["id"],))
    full = a.get("/api/day").json()
    assert full["totals"]["kcal"] > 0
    assert days(a, TODAY, TODAY)["days"][TODAY]["kcal"] == full["totals"]["kcal"]


def test_days_checks_its_range(a):
    bad = [{}, {"start": TODAY}, {"start": "2026-02-30", "end": "2026-03-01"}, {"start": TODAY, "end": YDAY},
           {"start": "2026-01-01", "end": "2026-03-04"}]
    for p in bad:
        assert a.get("/api/days", params=p).status_code == 400, p
    assert a.get("/api/days", params={"start": "2026-01-01", "end": "2026-03-03"}).status_code == 200  # 62 days


def test_days_is_one_select_on_entries(a, monkeypatch):
    log(a, food(a, BREAD), 1, day=TODAY)
    seen = []
    real = db.conn

    def traced():
        cm = real()
        conn = cm.__enter__()
        conn.set_trace_callback(seen.append)

        class Wrap:
            def __enter__(self):
                return conn

            def __exit__(self, *e):
                return cm.__exit__(*e)
        return Wrap()
    monkeypatch.setattr(db, "conn", traced)
    days(a, "2026-01-01", "2026-02-11")
    assert len([s for s in seen if "FROM entries" in s]) == 1


def test_copy_a_whole_day_keeps_meals_and_undo_removes_it_in_one_request(a, b):
    bread, pb = food(a, BREAD), food(a, PB)
    log(a, bread, 2, day=YDAY, meal="breakfast")
    log(a, pb, 32, "g", day=YDAY, meal=None)
    m = a.post("/api/meals", json={"name": "Toast", "items": [{"food_id": bread["id"], "amount": 1, "unit": "slice"}]}).json()
    a.post(f"/api/meals/{m['id']}/log", json={"day": YDAY, "meal": "dinner", "amount": 2, "unit": "serving"})
    a.post("/api/entries", json={"kcal": 200, "day": YDAY, "meal": "snack"})
    out = a.post("/api/entries/copy-meal", json={"day": TOMORROW, "from_day": YDAY, "all": True}).json()
    assert out["count"] == 4 and len(out["groups"]) == 1
    got = a.get("/api/day", params={"day": TOMORROW}).json()
    assert sorted((e["name"], e["meal"]) for e in got["entries"]) == sorted(
        [("Bread", "breakfast"), ("Peanut Butter", None), ("Toast", "dinner"), ("Quick Calories", "snack")])
    assert got["totals"] == a.get("/api/day", params={"day": YDAY}).json()["totals"]
    assert b.post("/api/entries/delete", json={"ids": out["entries"], "group_ids": out["groups"]}).json()["deleted"] == 0  # not hers
    assert a.post("/api/entries/delete", json={"ids": out["entries"], "group_ids": out["groups"]}).json()["deleted"] == 4
    assert a.get("/api/day", params={"day": TOMORROW}).json()["entries"] == []
    assert len(a.get("/api/day", params={"day": YDAY}).json()["entries"]) == 4  # the source day is untouched
    assert a.post("/api/entries/copy-meal", json={"day": TODAY, "from_day": TOMORROW, "all": True}).status_code == 400
    assert a.post("/api/entries/delete", json={"ids": "x"}).status_code == 400


def test_copy_one_meal_to_tomorrow(a):
    log(a, food(a, BREAD), 1, day=TODAY, meal="lunch")
    out = a.post("/api/entries/copy-meal", json={"day": TOMORROW, "from_day": TODAY, "meal": "lunch"}).json()
    assert out["count"] == 1 and out["meal"] == "lunch"
    assert [e["meal"] for e in a.get("/api/day", params={"day": TOMORROW}).json()["entries"]] == ["lunch"]


def test_quick_calories(a):
    r = a.post("/api/entries", json={"kcal": 350, "meal": "lunch", "day": YDAY})
    assert r.status_code == 200, r.text
    e = r.json()
    assert (e["name"], e["food_id"], e["amount"], e["unit"], e["kcal"], e["carbs"], e["protein"], e["fat"], e["meal"], e["day"]) == (
        "Quick Calories", None, 350, "kcal", 350, 0, 0, 0, "lunch", YDAY)
    assert e["sodium"] is None and e["fiber"] is None
    for v in (0, -5, 100000, "x", None):
        assert a.post("/api/entries", json={"kcal": v}).status_code == 400, v
    assert a.delete(f"/api/entries/{e['id']}").status_code == 200
