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
