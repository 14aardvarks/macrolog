"""Match With Claude (issue #56) accepts a proposal on its own only when it is confident: Search for an earlier recipe's food or
the same name, Claude for a chosen candidate at medium or high match_confidence (units.AI_CONFIDENT). Everything else waits."""
import pytest

from app import recipe_ai, units
from tests.test_recipe_ai import env, reply  # noqa: F401
from tests.test_previous_match import food, recipe, search, claude_match


def row(n, choice, conf="high", **kw):
    return {"row": n, "choice": choice, "amount": 1, "unit": "cup", "estimate": None, "note": None, "match_confidence": conf,
            "unit_grams": None, "density_g_per_cup": None, **kw}


def test_match_tool_asks_for_match_confidence():
    item = recipe_ai.MATCH_TOOL["input_schema"]["properties"]["matches"]["items"]
    assert "match_confidence" in item["required"]
    assert item["properties"]["match_confidence"]["enum"] == ["low", "medium", "high"]
    assert "match_confidence" in recipe_ai.MATCH_INSTRUCTION
    assert units.AI_CONFIDENT == ("medium", "high")


def test_search_same_name_and_previous_are_confident_closest_name_is_not(env):
    food(env, "Butter")
    food(env, "Tahini Paste Smooth")
    mine = food(env, "My Special Flour")
    recipe(env, ["flour"], matches={"flour": mine})
    m = recipe(env, ["butter", "tahini paste", "flour", "zzqx"])
    p = {x["item_id"]: x for x in search(env, m)}
    ids = [i["id"] for i in m["items"]]
    assert p[ids[0]]["confident"] is True and p[ids[0]]["note"].startswith("Same name")
    assert p[ids[1]]["food"] and p[ids[1]]["confident"] is False and p[ids[1]]["note"].startswith("Closest name")
    assert p[ids[2]]["from_previous"] is True and p[ids[2]]["confident"] is True
    assert p[ids[3]]["food"] is None and p[ids[3]]["confident"] is False


@pytest.mark.parametrize("conf,expect", [("high", True), ("medium", True), ("low", False), (None, False), ("sure", False)])
def test_claude_choice_is_confident_at_medium_or_high(env, conf, expect):
    food(env, "Butter")
    m = recipe(env, ["butter"])
    data = row(1, 1, conf)
    if conf is None:
        del data["match_confidence"]  # an older or odd answer without it is never accepted on its own
    p = claude_match(env, m, reply_data=[data])[0]
    assert p["kind"] == "candidate" and p["confident"] is expect


def test_claude_estimate_none_and_previous_fallback_are_not_confident(env):
    est = {"name": "Mystery Spice", "serving_amount": 1, "serving_unit": "tsp", "serving_g": 2, "kcal": 5, "carbs": 1, "protein": 0, "fat": 0}
    m = recipe(env, ["mystery spice", "water"])
    p = claude_match(env, m, reply_data=[row(1, None, "high", estimate=est), row(2, None, "high")])
    assert p[0]["kind"] == "estimate" and p[0]["confident"] is False
    assert p[1]["kind"] == "none" and p[1]["confident"] is False
    mine = food(env, "Saffron Gold")
    recipe(env, ["saffron"], matches={"saffron": mine})
    p = claude_match(env, recipe(env, ["saffron"]), reply_data=[row(1, None, "high")])[0]
    assert p["from_previous"] is True and p["confident"] is False  # Claude passed on it, so it waits for a look


# ---------- audit 2, match P2: confident means confident ----------

def test_before_the_comma_is_the_same_name_only_when_the_rest_is_plain():
    # B2: "Sugars, brown", cooked rice and boiled lentils are not the same food as the line
    assert recipe_ai.name_score("sugar", "Sugars, brown")[0] == 1
    assert recipe_ai.name_score("sugar", "Sugars, granulated")[0] == 2
    assert recipe_ai.name_score("rice", "Rice, white, long-grain, regular, cooked")[0] == 1
    assert recipe_ai.name_score("lentils", "Lentils, mature seeds, cooked, boiled")[0] == 1
    assert recipe_ai.name_score("butter", "Butter, salted")[0] == 2
    assert recipe_ai.name_score("tomatoes", "Tomatoes, raw")[0] == 2


def test_ties_go_to_the_plainer_state_not_to_source_order():
    cooked = {"name": "Rice cooked", "kcal": 130, "serving_g": 100}
    raw = {"name": "Rice", "kcal": 365, "serving_g": 100}
    assert recipe_ai.pick_best("rice", [(cooked, False), (raw, False)])[0] is raw


def test_same_name_foods_that_disagree_are_not_confident(env):
    # B3: two products both named Coconut Milk, a 0.19 kcal per g drink and the 1.9 kcal per g canned one
    drink = {"name": "Coconut Milk", "kcal": 45, "serving_g": 240}
    canned = {"name": "Coconut Milk", "kcal": 445, "serving_g": 240}
    pick = recipe_ai.pick_best("coconut milk", [(drink, False), (canned, False)])
    assert pick[2] == 2 and pick[3] is False
    assert recipe_ai.pick_best("coconut milk", [(canned, False), ({**canned, "kcal": 400}, False)])[3] is True
    env["c"].post("/api/foods", json={"name": "Coconut Milk", "serving_amount": 1, "serving_unit": "cup", "serving_g": 240, "kcal": 45,
                                      "carbs": 1, "protein": 0, "fat": 4})
    env["c"].post("/api/foods", json={"name": "Coconut Milk", "serving_amount": 1, "serving_unit": "cup", "serving_g": 240, "kcal": 445,
                                      "carbs": 6, "protein": 5, "fat": 48})
    m = recipe(env, ["coconut milk"])
    p = search(env, m)[0]
    assert p["food"] and p["confident"] is False and "differ" in p["note"]


def test_a_cup_of_a_powder_at_one_g_per_ml_is_not_confident(env):
    # B4: no density known and not a liquid: the 1 g per ml guess waits for a look (With Claude asks Claude for the density)
    env["c"].post("/api/foods", json={"name": "Zorbo powder", "serving_amount": 30, "serving_unit": "g", "serving_g": 30, "kcal": 100,
                                      "carbs": 10, "protein": 10, "fat": 1})
    m = recipe(env, ["zorbo powder"])
    p = search(env, m)[0]
    assert p["estimate_source"] == "guess" and p["confident"] is False and "guess" in p["note"]
    assert units.density({"name": "Vital wheat gluten"}) * 236.588 == pytest.approx(120, abs=1)
    assert units.density({"name": "Nutritional yeast"}) * 236.588 == pytest.approx(60, abs=1)


def test_previous_recipe_needs_the_same_form(env):
    # B5: diced tomatoes do not take last week's crushed tomatoes on their own; the same wording still does
    crushed = food(env, "Crushed Tomatoes Brand")
    recipe(env, ["crushed tomatoes"], matches={"crushed tomatoes": crushed})
    m = recipe(env, ["diced tomatoes", "crushed tomatoes"])
    p = search(env, m)
    assert p[0]["from_previous"] is True and p[0]["confident"] is False
    assert p[1]["from_previous"] is True and p[1]["confident"] is True
