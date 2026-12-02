"""Shell quick wins (v89): first run without a display name, and the default goal flag on /api/day."""
from tests.test_core import a, env, TODAY  # noqa: F401  (fixtures)


def test_day_says_whether_goals_were_saved(a):
    assert a.get("/api/day", params={"day": TODAY}).json()["goals_set"] is False
    assert a.put("/api/goals", json={"kcal": 2200, "carb_pct": 50, "protein_pct": 30, "fat_pct": 20}).status_code == 200
    d = a.get("/api/day", params={"day": TODAY}).json()
    assert d["goals_set"] is True and d["targets"]["kcal"] == 2200
