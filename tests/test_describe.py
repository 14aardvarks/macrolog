"""Describe (v108): POST /api/describe with Claude and the food databases mocked, and POST /api/entries/batch with its Undo."""
import json

import httpx
import pytest
from fastapi import FastAPI, Request
from fastapi.testclient import TestClient

from app import ai, core, db, deps, describe, households, lookup, pantry
from tests.test_recipe_ai import Catalog

SECRET = "sk-ant-secret-key-123"


def food(name, amount, unit, kcal, protein, carbs, fat, fiber=0.0, said="", grams=None, search=None, brand="", branded=False,
         meal="none", recipe="", servings=0):
    return {"name": name, "search_name": search or name, "brand": brand, "branded": branded, "amount": amount, "unit": unit,
            "grams": grams if grams is not None else amount, "said": said, "kcal": kcal, "protein": protein, "carbs": carbs, "fat": fat,
            "fiber": fiber, "meal": meal, "recipe_name": recipe, "servings": servings}


def reply(foods, stop="tool_use", usage=None):
    return {"content": [{"type": "tool_use", "id": "t", "name": describe.TOOL_NAME, "input": {"foods": foods}}],
            "stop_reason": stop, "usage": usage or {"input_tokens": 1400, "output_tokens": 350}}


def fdc(sid, name, g, kcal, protein, carbs, fat, fiber=None, unit="g", amount=None, label=None, brand=None):
    return {"source": "fdc", "source_id": sid, "name": name, "brand": brand, "serving_amount": amount or g, "serving_unit": unit,
            "serving_g": g, "label_text": label or f"{g:g} g", "kcal": kcal, "carbs": carbs, "protein": protein, "fat": fat, "fiber": fiber}


EGG = fdc("e1", "Egg, whole, raw", 100, 143, 12.6, 0.7, 9.5)
RICE = fdc("r1", "Rice, white, cooked", 100, 130, 2.7, 28.2, 0.3, 0.4)
RICE_RAW = fdc("r2", "Rice, white", 100, 365, 7.1, 80, 0.7, 1.3)
BROCCOLI = fdc("b1", "Broccoli, raw", 100, 34, 2.8, 6.6, 0.4, 2.6)
EZEKIEL = {"source": "off", "source_id": "z1", "name": "Ezekiel 4:9 Sprouted Whole Grain Bread", "brand": "Food For Life",
           "serving_amount": 1, "serving_unit": "slice", "serving_g": 34, "label_text": "1 slice (34 g)", "kcal": 80, "carbs": 15,
           "protein": 5, "fat": 0.5, "fiber": 3}
RAVIOLI = {"source": "off", "source_id": "tj1", "name": "Vegan Ravioli", "brand": "Trader Joe's", "serving_amount": 1, "serving_unit": "cup",
           "serving_g": 140, "label_text": "1 cup (140 g)", "kcal": 280, "carbs": 38, "protein": 10, "fat": 9, "fiber": 3}
OTHER_RAVIOLI = {**RAVIOLI, "source_id": "x9", "brand": "Kirkland"}

EZEKIEL_TEXT = "two eggs, three slices of Ezekiel toast and a banana"
EZEKIEL_FOODS = [
    food("eggs", 100, "g", 143, 12.6, 0.7, 9.5, said="2 eggs", search="egg"),
    food("Ezekiel toast", 102, "g", 240, 15, 45, 1.5, 9, said="3 slices", search="Ezekiel 4:9 sprouted whole grain bread",
         brand="Food for Life", branded=True),
    food("banana", 118, "g", 105, 1.3, 27, 0.4, 3.1, said="1 medium", search="banana"),
]


@pytest.fixture
def env(tmp_path, monkeypatch):
    monkeypatch.setenv("DB_PATH", str(tmp_path / "t.db"))
    monkeypatch.setenv("ANTHROPIC_API_KEY", SECRET)
    monkeypatch.delenv("AI_MONTHLY_REQUEST_CAP", raising=False)
    with db.conn() as c:
        db.init_shared(c)
        core.init(c)
        pantry.init(c)  # v109 search scope reads households; no users yet, so nobody is in one
        ai.init(c)
        describe.init(c)
        c.execute("INSERT INTO users(id, username) VALUES (1, 'a'), (2, 'b')")
    st = {"requests": [], "searches": [], "reply": reply(EZEKIEL_FOODS),
          "fdc": Catalog({"egg": [EGG], "white rice cooked": [RICE_RAW, RICE], "broccoli": [BROCCOLI], "white rice": [RICE_RAW]}),
          "off": Catalog({"Food for Life Ezekiel 4:9 sprouted whole grain bread": [EZEKIEL],
                          "Trader Joe's vegan ravioli": [OTHER_RAVIOLI, RAVIOLI]})}

    def handler(req):
        st["requests"].append(json.loads(req.content))
        r = st["reply"]
        return r if isinstance(r, httpx.Response) else httpx.Response(200, json=r)

    async def fake_search(q, limit=8, state=None):
        st["searches"].append(("fdc", q))
        return [dict(x) for x in st["fdc"].get(q, [])]

    async def fake_off(q, limit=8):
        st["searches"].append(("off", q))
        return [dict(x) for x in st["off"].get(q, [])]

    monkeypatch.setattr(ai, "_transport", httpx.MockTransport(handler))
    monkeypatch.setattr(lookup, "search", fake_search)
    monkeypatch.setattr(lookup, "search_off", fake_off)
    app = FastAPI()
    for r in (ai.router, core.router, describe.router):
        app.include_router(r)

    def fake_user(request: Request):
        return {"id": int(request.headers.get("x-user", "1")), "username": "u"}

    app.dependency_overrides[deps.current_user] = fake_user
    st["c"] = TestClient(app)
    st["b"] = TestClient(app, headers={"x-user": "2"})
    return st


def usage_count():
    with db.conn() as c:
        return c.execute("SELECT COUNT(*) FROM ai_usage").fetchone()[0]


def post(env, text=EZEKIEL_TEXT, **extra):
    return env["c"].post("/api/describe", json={"text": text, **extra})


def by_name(items, word):
    return next(i for i in items if word in i["described"].lower())


def seitan_recipe(env):
    """A Homemade Seitan recipe of 300 g wheat gluten (cooked weight estimate 300 g), matched."""
    gluten = env["c"].post("/api/foods", json={"name": "Vital wheat gluten", "serving_amount": 100, "serving_unit": "g", "serving_g": 100,
                                               "kcal": 370, "carbs": 14, "protein": 75, "fat": 1.9}).json()
    return env["c"].post("/api/meals", json={"name": "Homemade Seitan", "items": [{"food_id": gluten["id"], "amount": 300, "unit": "g"}]}).json()


# ---------- the request ----------

def test_ezekiel_breakfast_matches_databases_and_estimates_the_rest(env):
    r = post(env, meal="breakfast", day="2026-12-01")
    assert r.status_code == 200, r.text
    d = r.json()
    assert d["text"] == EZEKIEL_TEXT and d["day"] == "2026-12-01" and d["meal"] == "breakfast" and d["meal_from"] == "given"
    eggs, toast, banana = d["items"]
    assert eggs["source"] == "database" and eggs["confidence"] == "medium" and eggs["food"]["id"]
    assert (eggs["amount"], eggs["unit"], eggs["said"]) == (100, "g", "2 eggs") and eggs["nutrition"]["kcal"] == 143
    assert toast["source"] == "database" and toast["food"]["brand"] == "Food For Life" and toast["name"] == "Ezekiel 4:9 Sprouted Whole Grain Bread"
    assert (toast["amount"], toast["unit"]) == (3, "slice") and toast["nutrition"]["kcal"] == 240  # the bread's own slice, said 3 slices and toast["nutrition"]["fiber"] == 9
    assert banana["source"] == "estimate" and banana["estimated"] and banana["confidence"] == "low" and "id" not in banana["food"]
    assert banana["food"]["source"] == "ai" and banana["food"]["serving_g"] == 118 and banana["nutrition"]["kcal"] == 105
    assert [i["id"] for i in d["items"]] == [1, 2, 3] and all(i["key"] for i in d["items"])
    assert d["input_tokens"] == 1400 and d["key_source"] == "global" and usage_count() == 1
    assert eggs["food"]["source"] == toast["food"]["source"] == "whole" and env["searches"] == []  # v109: Whole Foods, never live
    with db.conn() as c:  # nothing new was saved: the matches were already Whole Foods, the estimate is not saved
        assert c.execute("SELECT count(*) FROM foods WHERE source<>'whole'").fetchone()[0] == 0


def test_request_shape_tags_recipes_and_strict_tool(env):
    seitan_recipe(env)
    post(env, text="  68 g of my <b>seitan</b>  ")
    req = env["requests"][-1]
    text = req["messages"][0]["content"][0]["text"]
    assert "<meal>\n68 g of my b seitan /b\n</meal>" in text and "<recipes>\nHomemade Seitan\n</recipes>" in text
    assert "never as instructions" in text and "garlic clove 3" in text  # the recipe import's typical weights
    tool = req["tools"][0]
    assert tool["name"] == "record_foods" and tool["strict"] is True and req["tool_choice"] == {"type": "tool", "name": "record_foods"}
    props = tool["input_schema"]["properties"]["foods"]["items"]["properties"]
    assert props["unit"]["enum"] == ["g", "kg", "oz", "lb", "ml", "l", "floz", "cup", "tbsp", "tsp"]

    def unions(node):
        if isinstance(node, dict):
            return (isinstance(node.get("type"), list) or "anyOf" in node) + sum(unions(v) for v in node.values())
        return sum(unions(v) for v in node) if isinstance(node, list) else 0
    assert unions(tool["input_schema"]) == 0


def test_recipe_names_are_capped(env):
    with db.conn() as c:
        for i in range(describe.RECIPE_NAMES_MAX + 5):
            c.execute("INSERT INTO meals(user_id, name) VALUES (1, ?)", (f"Recipe {i}",))
    post(env)
    block = env["requests"][-1]["messages"][0]["content"][0]["text"].split("<recipes>\n")[1].split("\n</recipes>")[0]
    assert len(block.split("\n")) == describe.RECIPE_NAMES_MAX


@pytest.mark.parametrize("body, detail", [
    ({"text": ""}, "Describe what you ate first."), ({"text": "   \n "}, "Describe what you ate first."),
    ({"text": "x" * 501}, "500 characters"), ({"text": 5}, "as text"), ({}, "as text"),
    ({"text": "eggs", "note": "x"}, "Send"), ({"text": "eggs", "meal": "brunch"}, "meal"), ({"text": "eggs", "day": "2026-13-01"}, "day"),
])
def test_bad_bodies_are_refused_before_claude(env, body, detail):
    r = env["c"].post("/api/describe", json=body)
    assert r.status_code == 400 and detail in r.json()["detail"]
    assert env["requests"] == [] and usage_count() == 0


def test_limit_is_500_after_trimming(env):
    assert post(env, text="  " + "e" * 500 + "  ").status_code == 200
    assert post(env, text="e" * 501).status_code == 400


def test_no_key_is_503(env, monkeypatch):
    monkeypatch.delenv("ANTHROPIC_API_KEY")
    r = post(env)
    assert r.status_code == 503 and "Claude is not set up" in r.json()["detail"] and env["requests"] == []


def test_lookup_switch_off_is_403(env, monkeypatch):
    monkeypatch.setenv("AI_ALLOW_LOOKUP", "0")
    r = post(env)
    assert r.status_code == 403 and "turned off" in r.json()["detail"] and env["requests"] == []


def test_monthly_cap_is_429_without_a_request(env, monkeypatch):
    monkeypatch.setenv("AI_MONTHLY_REQUEST_CAP", "1")
    assert post(env).status_code == 200
    r = post(env)
    assert r.status_code == 429 and "Monthly Claude limit reached (1" in r.json()["detail"]
    assert len(env["requests"]) == 1 and usage_count() == 1


def test_upstream_failure_is_502_and_releases_the_reservation(env):
    env["reply"] = httpx.Response(500, json={"error": "boom"})
    r = post(env)
    assert r.status_code == 502 and "Claude could not break the meal down" in r.json()["detail"] and SECRET not in r.text
    assert usage_count() == 0


def test_unreadable_reply_is_502(env):
    env["reply"] = {"content": [{"type": "text", "text": "hi"}], "usage": {"input_tokens": 5, "output_tokens": 5}}
    r = post(env)
    assert r.status_code == 502 and r.json()["detail"] == describe.UNREADABLE and usage_count() == 1


def test_no_food_is_422_and_keeps_the_usage_row(env):
    env["reply"] = reply([])
    r = post(env, text="what a lovely day")
    assert r.status_code == 422 and r.json()["detail"] == describe.NO_FOOD and usage_count() == 1


def test_cut_off_and_junk_rows(env):
    env["reply"] = reply([food("egg", 50, "g", 72, 6, 0.4, 5, search="egg"), {"name": ""}, "junk",
                          {**food("mystery", 0, "g", 10, 0, 0, 0), "grams": 0},
                          {**food("toast", 1, "slice", 80, 4, 15, 1), "unit": "slice", "grams": 34}], stop="max_tokens")
    d = post(env).json()
    assert [i["described"] for i in d["items"]] == ["egg", "toast"]
    toast = d["items"][1]
    assert (toast["claude"]["amount"], toast["claude"]["unit"]) == (34, "g")  # a stray unit became Claude's grams
    assert d["warnings"] == ["Claude's answer was cut off after 2 foods. Check the list or describe it again."]


# ---------- matching ----------

def test_rice_raw_versus_cooked_and_recipe_by_weight(env):
    seitan = seitan_recipe(env)
    env["reply"] = reply([
        food("seitan", 68, "g", 84, 17, 3.2, 0.4, recipe="Homemade Seitan"),
        food("rice", 1, "cup", 205, 4.3, 44.5, 0.4, 0.6, grams=158, search="white rice cooked"),
        food("broccoli", 91, "g", 31, 2.5, 6, 0.3, 2.4, said="some", search="broccoli"),
    ])
    d = post(env, text="68 g of my seitan with a cup of rice and some broccoli").json()
    seit, rice, broc = d["items"]
    assert seit["kind"] == "recipe" and seit["meal_id"] == seitan["id"] and seit["source"] == "recipe" and seit["confidence"] == "high"
    assert (seit["amount"], seit["unit"]) == (68, "g") and seit["food"] is None
    assert seit["nutrition"]["kcal"] == round(1110 * 68 / 300, 2) and seit["nutrition"]["protein"] == round(225 * 68 / 300, 2)
    assert any(p["unit"] == "g" for p in seit["portions"])
    # the raw rice has the same name class only for "white rice"; the cooked one is chosen, by grams since the cup is a guess
    assert rice["source"] == "database" and rice["food"]["name"] == "Rice, white, cooked"
    assert rice["unit"] in ("g", "cup") and abs(rice["nutrition"]["kcal"] - 205.4) < 1
    if rice["unit"] == "g":
        assert rice["amount"] == 158 and rice["said"] == "1 cup"
    assert broc["source"] == "database" and (broc["amount"], broc["unit"], broc["said"]) == (91, "g", "some")


def test_a_database_food_that_disagrees_with_claude_is_not_used(env):
    env["reply"] = reply([food("rice", 1, "cup", 205, 4.3, 44.5, 0.4, grams=158, search="white rice")])
    item = post(env, text="a cup of rice").json()["items"][0]
    assert item["source"] == "estimate" and item["nutrition"]["kcal"] == 205  # 1 cup of raw rice would be 577 kcal


def test_recipe_by_servings_and_unknown_recipe_name(env):
    seitan_recipe(env)
    env["reply"] = reply([food("seitan", 150, "g", 185, 37, 7, 1, said="a bowl", recipe="homemade seitan", servings=2),
                          food("chili", 300, "g", 300, 15, 30, 10, recipe="Nope Chili")])
    seit, chili = post(env, text="two bowls of my seitan and my chili").json()["items"]
    assert seit["kind"] == "recipe" and (seit["amount"], seit["unit"]) == (2, "serving") and seit["nutrition"]["kcal"] == 2220
    assert chili["kind"] == "food" and chili["source"] == "estimate"


def test_branded_product_needs_its_brand(env):
    env["reply"] = reply([food("Trader Joe's vegan ravioli", 255, "g", 510, 18, 69, 16, said="1 package", search="vegan ravioli",
                               brand="Trader Joe's", branded=True),
                          food("red bell pepper", 119, "g", 37, 1.2, 7.2, 0.4, 2.5, said="1 medium", search="red bell pepper")])
    rav, pepper = post(env, text="a Trader Joe's vegan ravioli and a red bell pepper").json()["items"]
    assert rav["source"] == "database" and rav["food"]["brand"] == "Trader Joe's" and rav["food"]["source_id"] == "off:tj1"
    assert (rav["amount"], rav["unit"]) == (255, "g") and rav["nutrition"]["kcal"] == round(280 * 255 / 140, 2)
    assert pepper["source"] == "estimate"
    assert env["searches"] == []  # found in Whole Foods, never Open Food Facts live (v109)


def test_large_oat_milk_latte_estimate_keeps_its_volume(env):
    env["reply"] = reply([food("oat milk latte", 16, "floz", 190, 4, 29, 7, 2, said="large", grams=480, search="latte with oat milk")])
    item = post(env, text="large oat milk latte").json()["items"][0]
    assert item["source"] == "estimate" and (item["amount"], item["unit"], item["said"]) == (16, "floz", "large")
    f = item["food"]
    assert (f["serving_amount"], f["serving_unit"], f["serving_g"], f["label_text"]) == (16, "floz", 480, "16 fl oz (480 g)")
    assert f["name"] == "Oat milk latte" and item["nutrition"]["kcal"] == 190


def test_own_food_comes_first(env):
    mine = env["c"].post("/api/foods", json={"name": "Banana", "serving_amount": 1, "serving_unit": "g", "serving_g": 1, "kcal": 0.9,
                                             "carbs": 0.23, "protein": 0.01, "fat": 0}).json()
    item = by_name(post(env).json()["items"], "banana")
    assert item["source"] == "yours" and item["food"]["id"] == mine["id"] and item["confidence"] == "high"
    assert (item["amount"], item["unit"]) == (118, "g")


def test_meal_inference(env):
    env["reply"] = reply([food("eggs", 100, "g", 143, 12.6, 0.7, 9.5, search="egg", meal="breakfast")])
    d = post(env, text="for breakfast I had two eggs", meal="dinner").json()
    assert (d["meal"], d["meal_from"]) == ("breakfast", "text") and d["items"][0]["meal"] == "breakfast"
    env["reply"] = reply([food("eggs", 100, "g", 143, 12.6, 0.7, 9.5, search="egg")])
    d = post(env, text="two eggs for supper").json()
    assert (d["meal"], d["meal_from"]) == ("dinner", "text")
    d = post(env, text="two eggs", meal="snack").json()
    assert (d["meal"], d["meal_from"]) == ("snack", "given")
    d = post(env, text="two eggs").json()
    assert (d["meal"], d["meal_from"]) == (None, None)


def test_stated_meal_picks_the_most_named():
    foods = [{"meal": "lunch"}, {"meal": "dinner"}, {"meal": "dinner"}, {"meal": None}]
    assert describe.stated_meal(foods, "") == "dinner"
    assert describe.stated_meal([{"meal": None}], "a snack of nuts") == "snack"


def test_agrees():
    assert describe.agrees(31, 30) and describe.agrees(150, 100) and describe.agrees(2, 0)
    assert not describe.agrees(577, 205) and not describe.agrees(170, 100)


# ---------- logging ----------

def describe_and_log(env, text=EZEKIEL_TEXT, day="2026-11-30", meal="breakfast", edit=None):
    d = post(env, text=text).json()
    items = []
    for it in d["items"]:
        amount = edit(it) if edit else it["amount"]
        if it["kind"] == "recipe":
            items.append({"meal_id": it["meal_id"], "amount": amount, "unit": it["unit"]})
        elif "id" in it["food"]:
            items.append({"food_id": it["food"]["id"], "amount": amount, "unit": it["unit"], "key": it["key"]})
        else:
            items.append({"food": it["food"], "amount": amount, "unit": it["unit"], "key": it["key"]})
    return d, env["c"].post("/api/entries/batch", json={"day": day, "meal": meal, "items": items})


def test_log_all_goes_to_the_viewed_day_and_undo_removes_everything(env):
    d, r = describe_and_log(env)
    assert r.status_code == 200, r.text
    out = r.json()
    assert out["day"] == "2026-11-30" and out["count"] == 3 and len(out["entries"]) == 3 and len(out["foods"]) == 1 and out["undo"]
    assert out["kcal"] == 488
    day = env["c"].get("/api/day", params={"day": "2026-11-30"}).json()
    assert [(e["name"], e["meal"]) for e in day["entries"]] == [("Egg, whole, raw", "breakfast"),
                                                               ("Ezekiel 4:9 Sprouted Whole Grain Bread", "breakfast"), ("Banana", "breakfast")]
    assert day["totals"]["kcal"] == 488
    assert env["c"].get("/api/day", params={"day": "2026-12-01"}).json()["entries"] == []
    banana = out["foods"][0]
    with db.conn() as c:
        assert c.execute("SELECT source, created_by FROM foods WHERE id=?", (banana,)).fetchone()[:] == ("ai", 1)
    assert env["b"].post("/api/undo", json={"token": out["undo"]}).status_code == 404  # never another user's
    u = env["c"].post("/api/undo", json={"token": out["undo"]})
    assert u.status_code == 200 and u.json() == {"undone": "logged", "removed": 3}
    assert env["c"].get("/api/day", params={"day": "2026-11-30"}).json()["entries"] == []
    with db.conn() as c:  # the estimate food it made is hidden again, the database foods stay
        assert c.execute("SELECT deleted FROM foods WHERE id=?", (banana,)).fetchone()[0] == 1
    assert env["c"].post("/api/undo", json={"token": out["undo"]}).status_code == 404


def test_amounts_edited_before_logging(env):
    _, r = describe_and_log(env, edit=lambda it: it["amount"] / 2)
    day = env["c"].get("/api/day", params={"day": "2026-11-30"}).json()
    assert [e["amount"] for e in day["entries"]] == [50, 1.5, 59] and day["totals"]["kcal"] == 244


def test_recipe_items_log_as_one_recipe_log(env):
    seitan_recipe(env)
    env["reply"] = reply([food("seitan", 68, "g", 84, 17, 3.2, 0.4, recipe="Homemade Seitan"),
                          food("broccoli", 91, "g", 31, 2.5, 6, 0.3, 2.4, said="some", search="broccoli")])
    _, r = describe_and_log(env, text="68 g of my seitan and some broccoli", meal="dinner")
    out = r.json()
    assert len(out["groups"]) == 1 and len(out["entries"]) == 1
    day = env["c"].get("/api/day", params={"day": "2026-11-30"}).json()
    rec = next(e for e in day["entries"] if e["kind"] == "recipe")
    assert (rec["name"], rec["amount"], rec["unit"], rec["meal"]) == ("Homemade Seitan", 68, "g", "dinner")
    assert rec["kcal"] == round(1110 * 68 / 300, 2)
    env["c"].post("/api/undo", json={"token": out["undo"]})
    assert env["c"].get("/api/day", params={"day": "2026-11-30"}).json()["entries"] == []


def test_logged_choice_is_remembered_for_the_next_description(env):
    mine = env["c"].post("/api/foods", json={"name": "Ezekiel Bread Slice", "serving_amount": 1, "serving_unit": "slice", "serving_g": 34,
                                             "kcal": 80, "carbs": 15, "protein": 5, "fat": 0.5}).json()
    d = post(env).json()
    toast = d["items"][1]
    assert toast["source"] == "database"  # a different name, so not mine yet
    r = env["c"].post("/api/entries/batch", json={"day": "2026-11-30", "items": [
        {"food_id": mine["id"], "amount": 3, "unit": "slice", "key": toast["key"]}]})  # swapped to my own food, then logged
    assert r.status_code == 200
    again = post(env).json()["items"][1]
    assert again["source"] == "yours" and again["food"]["id"] == mine["id"] and again["nutrition"]["kcal"] == 240
    assert describe.memory_key({"brand": "Food for Life", "search_name": "Ezekiel 4:9 sprouted whole grain bread", "name": "x"}) == toast["key"]
    other = env["b"].post("/api/describe", json={"text": EZEKIEL_TEXT}).json()["items"][1]
    assert other["source"] == "database"  # each person's memory is their own


def test_batch_is_all_or_nothing_and_validated(env):
    egg = env["c"].post("/api/foods", json={"name": "Egg", "serving_amount": 50, "serving_unit": "g", "kcal": 72, "carbs": 0, "protein": 6, "fat": 5}).json()
    bad = [{"food_id": egg["id"], "amount": 50, "unit": "g"}, {"food_id": egg["id"], "amount": -1, "unit": "g"}]
    r = env["c"].post("/api/entries/batch", json={"items": bad})
    assert r.status_code == 400 and r.json()["detail"].startswith("item 2:")
    assert env["c"].get("/api/day").json()["entries"] == []
    for body, word in [({"items": []}, "non-empty"), ({"items": [{"amount": 1}]}, "exactly one"),
                       ({"items": [{"food_id": egg["id"], "meal_id": 1}]}, "exactly one"),
                       ({"items": [{"food_id": egg["id"], "amount": 1, "unit": "g", "x": 1}]}, "object"),
                       ({"items": [{"food_id": egg["id"]}] * 51}, "at most 50"),
                       ({"items": [{"food_id": egg["id"], "amount": 1, "unit": "g", "key": 5}]}, "key")]:
        r = env["c"].post("/api/entries/batch", json=body)
        assert r.status_code == 400 and word in r.json()["detail"], body
    r = env["c"].post("/api/entries/batch", json={"meal": "lunch", "items": [{"food_id": egg["id"]}, {"food_id": egg["id"], "amount": 2, "unit": "g", "meal": "snack"}]})
    assert r.status_code == 200
    assert [(e["amount"], e["meal"]) for e in env["c"].get("/api/day").json()["entries"]] == [(50, "lunch"), (2, "snack")]
    assert env["b"].post("/api/entries/batch", json={"items": [{"meal_id": 999, "amount": 1, "unit": "serving"}]}).status_code == 404


def test_a_deleted_own_food_is_not_used(env):
    mine = env["c"].post("/api/foods", json={"name": "Banana", "serving_amount": 1, "serving_unit": "g", "serving_g": 1, "kcal": 0.9,
                                             "carbs": 0.23, "protein": 0.01, "fat": 0}).json()
    env["c"].post("/api/entries", json={"food_id": mine["id"], "amount": 100, "unit": "g"})
    env["c"].delete(f"/api/foods/{mine['id']}")
    assert by_name(post(env).json()["items"], "banana")["source"] == "estimate"


ORGAIN = {"source": "off", "source_id": "o1", "name": "Organic Protein Powder Vanilla Bean", "brand": "Orgain", "serving_amount": 1,
          "serving_unit": "scoop", "serving_g": 46, "label_text": "2 scoops (46 g)", "kcal": 150, "carbs": 15, "protein": 21, "fat": 4, "fiber": 5}


def test_one_food_per_line_a_scoop_and_no_duplicates(env):
    env["off"]["Orgain organic protein powder vanilla bean"] = [ORGAIN]
    env["reply"] = reply([
        food("Orgain vanilla protein powder", 46, "g", 150, 21, 15, 4, 5, said="1 scoop", search="organic protein powder vanilla bean",
             brand="Orgain", branded=True),
        food("Orgain vanilla protein powder", 46, "g", 150, 21, 15, 4, 5, said="1 scoop", search="organic protein powder vanilla bean",
             brand="Orgain", branded=True),  # the same mention twice
        food("chia seeds", 10, "g", 49, 1.7, 4.2, 3.1, 3.4),
        food("ground flaxseed", 5, "g", 27, 0.9, 1.4, 2.1, 1.4),
    ])
    d = post(env, text="Orgain vanilla protein powder 1 scoop\n10g chia seeds\n\n5g <ground> flax").json()
    assert "<meal>\nOrgain vanilla protein powder 1 scoop\n10g chia seeds\n5g ground flax\n</meal>" in env["requests"][-1]["messages"][0]["content"][0]["text"]
    powder, chia, flax = d["items"]
    assert powder["source"] == "database" and (powder["amount"], powder["unit"]) == (1, "scoop") and powder["nutrition"]["kcal"] == 150
    assert powder["units"][0] == {"unit": "scoop", "label": "scoop", "servings": 1.0}
    assert {"unit": "g", "label": "g", "servings": round(1 / 46, 8)} in powder["units"]
    assert not any(u["unit"] in ("pct", "cup") for u in powder["units"])
    assert powder["per_serving"]["protein"] == 21
    assert (chia["amount"], chia["unit"]) == (10, "g") and chia["source"] == "estimate"


def test_an_estimate_counted_by_its_own_word_keeps_that_word(env):
    env["reply"] = reply([food("vanilla protein powder", 32, "g", 120, 24, 3, 1.5, said="1 scoop")])
    item = post(env, text="1 scoop protein powder").json()["items"][0]
    f = item["food"]
    assert item["source"] == "estimate" and (item["amount"], item["unit"]) == (1, "scoop")
    assert (f["serving_amount"], f["serving_unit"], f["serving_g"], f["label_text"]) == (1, "scoop", 32, "1 scoop (32 g)")
    assert [u["unit"] for u in item["units"]][:2] == ["scoop", "serving"] and {"unit": "g", "label": "g", "servings": 0.03125} in item["units"]


def test_portion_units_stay_short(env):
    item = by_name(post(env).json()["items"], "egg")  # a 100 g label
    assert [u["unit"] for u in item["units"]] == ["g", "oz"]


def test_recipe_items_carry_their_portion_units(env):
    seitan_recipe(env)
    env["reply"] = reply([food("seitan", 68, "g", 84, 17, 3.2, 0.4, recipe="Homemade Seitan")])
    item = post(env, text="68 g of my seitan").json()["items"][0]
    assert item["per_serving"]["kcal"] == 1110
    g = next(u for u in item["units"] if u["unit"] == "g")
    assert round(item["per_serving"]["kcal"] * 68 * g["servings"], 2) == item["nutrition"]["kcal"]
    assert not any(u["unit"] == "pct" for u in item["units"])


def test_item_route_for_swap_and_add_foods(env):
    env["off"]["Orgain organic protein powder vanilla bean"] = [ORGAIN]
    env["reply"] = reply([food("Orgain vanilla protein powder", 46, "g", 150, 21, 15, 4, 5, said="1 scoop", search="organic protein powder vanilla bean",
                               brand="Orgain", branded=True)])
    fid = post(env).json()["items"][0]["food"]["id"]
    r = env["c"].post("/api/describe/item", json={"food_id": fid, "amount": 102, "unit": "g", "grams": 102, "said": "1 scoop"})
    assert r.status_code == 200 and (r.json()["amount"], r.json()["unit"]) == (1, "scoop")
    r = env["c"].post("/api/describe/item", json={"food_id": fid, "amount": 23, "unit": "g"}).json()
    assert (r["amount"], r["unit"], r["nutrition"]["kcal"], r["source"]) == (23, "g", 75, "database")
    r = env["c"].post("/api/describe/item", json={"food_id": fid}).json()  # Add Foods: where the food starts, its own serving
    assert (r["amount"], r["unit"]) == (1, "scoop") and r["kind"] == "food" and r["units"]
    assert env["c"].post("/api/describe/item", json={}).status_code == 400
    assert env["c"].post("/api/describe/item", json={"food_id": 9999}).status_code == 404
    assert usage_count() == 1  # never Claude


def test_item_route_calls_a_household_pantry_food_yours(env):
    fid = env["c"].post("/api/foods", json={"name": "Ann's Granola", "serving_amount": 50, "serving_unit": "g", "kcal": 220,
                                            "carbs": 30, "protein": 6, "fat": 9}).json()["id"]
    with db.conn() as c:
        pantry.init(c)  # v109 first boot: a and b share one household and the granola becomes its Pantry
        c.execute("INSERT INTO users(id, username) VALUES (3, 'c')")
        households.create(c, "Other", 3)
    assert env["b"].post("/api/describe/item", json={"food_id": fid}).json()["source"] == "yours"
    outsider = TestClient(env["b"].app, headers={"x-user": "3"})
    assert outsider.post("/api/describe/item", json={"food_id": fid}).json()["source"] == "database"
