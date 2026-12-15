"""Core API: foods, entries, days, quick lists, favorites, meals, goals and settings.

Foods are shared by both users. Everything else is per user and every read, patch
and delete is limited to the caller's own rows. Entries snapshot the food name and
macros at log time, so later food changes never rewrite history.
"""
from __future__ import annotations

import json
import math
import re
import secrets
import sqlite3
from datetime import date, datetime, timedelta, timezone
from urllib.parse import urlsplit
from typing import Annotated, Any

from fastapi import APIRouter, Body, Depends, HTTPException

from . import db, deps, households, ingredients, lookup, units

router = APIRouter(prefix="/api", dependencies=[Depends(deps.current_user)])
CurrentUser = Annotated[dict, Depends(deps.current_user)]

MEALS = ("breakfast", "lunch", "dinner", "snack", "dessert")
SCREENS = ("today", "scan", "search", "ai")
SOURCES = ("off", "fdc", "custom", "ai", "pantry", "whole")
MACROS = ("kcal", "carbs", "protein", "fat")
# Micronutrients per label serving: (label, unit, default daily target, kind). A goal is a minimum to reach, a limit a
# maximum to stay under. Null means unknown, never zero. fiber was there from the start, the rest were added later.
MICRO_INFO = {
    "fiber": ("Fiber", "g", 28, "goal"), "sugars": ("Sugars", "g", 50, "limit"),
    "saturated_fat": ("Saturated Fat", "g", 20, "limit"), "sodium": ("Sodium", "mg", 2300, "limit"),
    "cholesterol": ("Cholesterol", "mg", 300, "limit"), "potassium": ("Potassium", "mg", 4700, "goal"),
    "calcium": ("Calcium", "mg", 1300, "goal"), "iron": ("Iron", "mg", 18, "goal"), "vitamin_d": ("Vitamin D", "mcg", 20, "goal")}
MICROS = tuple(MICRO_INFO)
NEW_MICROS = MICROS[1:]
FOOD_COLS = ("id", "source", "source_id", "barcode", "name", "brand", "serving_amount", "serving_unit",
             "serving_g", "serving_ml", "label_text", "kcal", "carbs", "protein", "fat", *MICROS, "kcal_estimated")
ENTRY_COLS = ("id", "day", "meal", "food_id", "name", "brand", "amount", "unit", "servings",
              "kcal", "carbs", "protein", "fat", *MICROS, "kcal_estimated", "group_id")
# Foods from these sources come from parsers that can miss energy, so a stored 0 beside real macros reads as missing (see units.resolve_kcal).
PARSED_SOURCES = ("off", "fdc")
DEFAULT_GOALS = {"kcal": 3000, "carb_pct": 50, "protein_pct": 30, "fat_pct": 20}
GOAL_KEYS = {"carbs": ("carb_pct", 4), "protein": ("protein_pct", 4), "fat": ("fat_pct", 9)}  # pct key, kcal per g

# Recipe ingredients. food_id, amount and unit are null while an imported ingredient is not matched to a food yet;
# src_* keep what the recipe said ("1 1/2 cups flour, sifted"). skipped rows (salt to taste, water) count for nothing.
MEAL_ITEMS_BODY = """
  id INTEGER PRIMARY KEY, meal_id INTEGER NOT NULL REFERENCES meals(id) ON DELETE CASCADE,
  food_id INTEGER REFERENCES foods(id), amount REAL, unit TEXT, position INTEGER NOT NULL DEFAULT 0,
  src_text TEXT, src_amount REAL, src_unit TEXT, src_name TEXT, src_note TEXT, skipped INTEGER NOT NULL DEFAULT 0,
  needs_check INTEGER NOT NULL DEFAULT 0, item_pkg_amount REAL, item_pkg_unit TEXT, item_was_amount REAL, item_was_unit TEXT, item_est TEXT,
  auto_skip INTEGER, proposal TEXT"""
# needs_check: a food is attached but its amount could not be worked out from the recipe line (for example "1 cup" of a
# food known only by weight). It counts for nothing, like an unmatched row, until the user confirms an amount.
# item_pkg_amount and item_pkg_unit: the size printed on one package of the line ("1 (15 oz) can" is 15 oz), null when none.
# item_was_amount and item_was_unit: the line before Use Grams on the review screen ("2 clove"), so the grams typed for it can be
# saved as the user's own weight of one clove once the row is matched (issue #45). Null when Use Grams was not used.
# item_est: the line's weight or volume is an import estimate (issue #55): "ai" when Claude turned a count, package or fuzzy unit
# into it, "table" when the server did through the typical weight tables. item_was_* then hold the original wording (3 clove), so a
# real portion (the user's own weight, USDA or Open Food Facts) replaces the estimate when the row is matched. Null = exact.
# auto_skip (v110): 1 when the line was skipped automatically as a seasoning (recipe_ai.is_seasoning) as it was added; any skip
# or unskip the user sends clears it. proposal (v110): the batch match's suggestion for an unmatched line, as JSON (the shape
# match and match-search answer), kept until the line is matched, so it can be reviewed one line at a time. Null = none.

SCHEMA = """
CREATE TABLE IF NOT EXISTS foods(
  id INTEGER PRIMARY KEY, source TEXT NOT NULL, source_id TEXT, barcode TEXT,
  name TEXT NOT NULL, brand TEXT, serving_amount REAL NOT NULL, serving_unit TEXT NOT NULL,
  serving_g REAL, serving_ml REAL, label_text TEXT NOT NULL DEFAULT '',
  kcal REAL NOT NULL, carbs REAL NOT NULL, protein REAL NOT NULL, fat REAL NOT NULL, fiber REAL, kcal_estimated INTEGER NOT NULL DEFAULT 0,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP, created_by INTEGER, deleted INTEGER NOT NULL DEFAULT 0, UNIQUE(source, source_id));
CREATE INDEX IF NOT EXISTS foods_barcode ON foods(barcode);
CREATE TABLE IF NOT EXISTS entries(
  id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), day TEXT NOT NULL, meal TEXT,
  food_id INTEGER REFERENCES foods(id) ON DELETE SET NULL, name TEXT NOT NULL, brand TEXT,
  amount REAL NOT NULL, unit TEXT NOT NULL, servings REAL NOT NULL,
  kcal REAL NOT NULL, carbs REAL NOT NULL, protein REAL NOT NULL, fat REAL NOT NULL, fiber REAL, kcal_estimated INTEGER NOT NULL DEFAULT 0,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE INDEX IF NOT EXISTS entries_user_day ON entries(user_id, day);
CREATE TABLE IF NOT EXISTS favorites(
  user_id INTEGER NOT NULL REFERENCES users(id), food_id INTEGER NOT NULL REFERENCES foods(id),
  PRIMARY KEY(user_id, food_id));
CREATE TABLE IF NOT EXISTS last_used(
  user_id INTEGER NOT NULL REFERENCES users(id), food_id INTEGER NOT NULL REFERENCES foods(id),
  amount REAL NOT NULL, unit TEXT NOT NULL, used_at TEXT NOT NULL, PRIMARY KEY(user_id, food_id));
CREATE TABLE IF NOT EXISTS meals(
  id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), name TEXT NOT NULL,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP, meal TEXT);
CREATE TABLE IF NOT EXISTS meal_items({MEAL_ITEMS_BODY});
CREATE TABLE IF NOT EXISTS favorite_tags(
  user_id INTEGER NOT NULL, food_id INTEGER NOT NULL, meal TEXT NOT NULL, PRIMARY KEY(user_id, food_id, meal));
CREATE TABLE IF NOT EXISTS recipe_tags(
  meal_id INTEGER NOT NULL REFERENCES meals(id) ON DELETE CASCADE, meal TEXT NOT NULL, PRIMARY KEY(meal_id, meal));
CREATE TABLE IF NOT EXISTS recipe_logs(
  id INTEGER PRIMARY KEY, meal_id INTEGER NOT NULL REFERENCES meals(id) ON DELETE CASCADE, meal TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS entry_groups(
  id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), day TEXT NOT NULL, meal TEXT, meal_id INTEGER,
  name TEXT NOT NULL, amount REAL NOT NULL, unit TEXT NOT NULL, fraction REAL NOT NULL, portions TEXT NOT NULL,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS hidden_foods(
  user_id INTEGER NOT NULL, food_id INTEGER NOT NULL, PRIMARY KEY(user_id, food_id));
CREATE TABLE IF NOT EXISTS deleted_foods(
  user_id INTEGER NOT NULL, food_id INTEGER NOT NULL, PRIMARY KEY(user_id, food_id));
CREATE TABLE IF NOT EXISTS goals(
  user_id INTEGER PRIMARY KEY REFERENCES users(id), kcal REAL NOT NULL,
  carb_pct REAL NOT NULL, protein_pct REAL NOT NULL, fat_pct REAL NOT NULL);
CREATE TABLE IF NOT EXISTS settings(
  user_id INTEGER PRIMARY KEY REFERENCES users(id), start_screen TEXT NOT NULL DEFAULT 'today',
  default_meal TEXT, use_last INTEGER NOT NULL DEFAULT 1,
  confirm_ai INTEGER NOT NULL DEFAULT 1, amount_format TEXT NOT NULL DEFAULT 'fraction');
CREATE TABLE IF NOT EXISTS food_units(
  id INTEGER PRIMARY KEY, food_id INTEGER NOT NULL REFERENCES foods(id) ON DELETE CASCADE,
  user_id INTEGER REFERENCES users(id) ON DELETE CASCADE, unit TEXT NOT NULL, grams REAL NOT NULL,
  source TEXT NOT NULL, estimated INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL);
CREATE UNIQUE INDEX IF NOT EXISTS food_units_key ON food_units(food_id, IFNULL(user_id, 0), unit, source);
-- food_units.source is user, fdc, off, table or ai (units.WEIGHT_SOURCES), checked in save_unit_weight, never by a CHECK.
CREATE TABLE IF NOT EXISTS undo_stash(
  token TEXT PRIMARY KEY, user_id INTEGER NOT NULL, kind TEXT NOT NULL, payload TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS micro_targets(
  user_id INTEGER NOT NULL REFERENCES users(id), nutrient TEXT NOT NULL, target REAL NOT NULL, PRIMARY KEY(user_id, nutrient));
"""
# Display switches in the settings table. Every default keeps the screens as they were before the switches existed;
# the new Micro Nutrients section starts collapsed. micros_hidden is a comma list of hidden nutrients.
DISPLAY_FLAGS = {"show_macros": 1, "show_micros": 1, "show_split": 1, "show_macro_bar": 1, "show_table": 1, "micros_open": 0}
LEGACY_DISPLAY = ("group_recipes", "auto_match")  # removed Display settings (auto_match was Auto-Match After Import, removed in #56): old databases keep the column (never read), old clients may still send it, and it is ignored
TODAY_VIEWS = ("list", "table")  # the Today tab's default view, stored as settings.today_view
START_SOURCES = ("all", "off", "fdc", "ai")  # the Add search Source to start with, stored as settings.search_source
REFRESH_MODES = ("search", "search_claude")  # Refresh Nutrients: Search Only (source lookups, free) or Search Then Claude; stored as settings.refresh_mode (plain TEXT, validated here)
RECIPE_OWNERS = ("mine", "shared", "all")  # the Recipes tab owner filter: my recipes, recipes others share with me, or both; stored as settings.recipe_owner
SCHEMA = SCHEMA.replace("{MEAL_ITEMS_BODY}", MEAL_ITEMS_BODY)


def migrate_meal_items(c: sqlite3.Connection) -> None:
    """Databases made before imported recipes have meal_items.food_id NOT NULL. SQLite cannot drop a NOT NULL, so the
    table is rebuilt once in one transaction (ids and positions kept). Safe to run again: it only acts on the old shape."""
    info = {r[1]: r for r in c.execute("PRAGMA table_info(meal_items)")}
    if "src_text" in info and not info["food_id"][3]:
        return
    c.commit()
    c.execute("BEGIN IMMEDIATE")
    try:
        c.execute("DROP TABLE IF EXISTS meal_items_new")
        c.execute(f"CREATE TABLE meal_items_new({MEAL_ITEMS_BODY})")
        c.execute("INSERT INTO meal_items_new(id, meal_id, food_id, amount, unit, position) "
                  "SELECT id, meal_id, food_id, amount, unit, position FROM meal_items")
        c.execute("DROP TABLE meal_items")
        c.execute("ALTER TABLE meal_items_new RENAME TO meal_items")
        c.execute("COMMIT")
    except BaseException:
        c.execute("ROLLBACK")
        raise


def init(c: sqlite3.Connection) -> None:
    c.executescript(SCHEMA)
    if "created_by" not in {r[1] for r in c.execute("PRAGMA table_info(foods)")}:  # databases made before My foods
        c.execute("ALTER TABLE foods ADD COLUMN created_by INTEGER")
    if "deleted" not in {r[1] for r in c.execute("PRAGMA table_info(foods)")}:  # databases made before soft delete
        c.execute("ALTER TABLE foods ADD COLUMN deleted INTEGER NOT NULL DEFAULT 0")
    if "meal" not in {r[1] for r in c.execute("PRAGMA table_info(meals)")}:  # databases made before recipes had a meal
        c.execute("ALTER TABLE meals ADD COLUMN meal TEXT")
    if "servings" not in {r[1] for r in c.execute("PRAGMA table_info(meals)")}:  # databases made before imported recipes
        c.execute("ALTER TABLE meals ADD COLUMN servings REAL")
    if "steps" not in {r[1] for r in c.execute("PRAGMA table_info(meals)")}:  # databases made before recipe steps (JSON list, null = none)
        c.execute("ALTER TABLE meals ADD COLUMN steps TEXT")
    meal_cols = {r[1] for r in c.execute("PRAGMA table_info(meals)")}
    for col, kind in (("yield_amount", "REAL"), ("yield_unit", "TEXT"),  # databases made before the total yield (null = not set)
                      ("est_yield_g", "REAL")):  # and before Claude's cooked weight estimate (issue #77, null = none)
        if col not in meal_cols:
            c.execute(f"ALTER TABLE meals ADD COLUMN {col} {kind}")
    migrate_meal_items(c)
    if "needs_check" not in {r[1] for r in c.execute("PRAGMA table_info(meal_items)")}:  # databases made before Check Amount
        c.execute("ALTER TABLE meal_items ADD COLUMN needs_check INTEGER NOT NULL DEFAULT 0")
    item_cols = {r[1] for r in c.execute("PRAGMA table_info(meal_items)")}
    for col, kind in (("item_pkg_amount", "REAL"), ("item_pkg_unit", "TEXT"),  # databases made before printed package sizes (null = none)
                      ("item_was_amount", "REAL"), ("item_was_unit", "TEXT"),  # and before Use Grams kept the line (null = none)
                      ("item_est", "TEXT"),  # and before import estimates (issue #55, null = exact)
                      ("auto_skip", "INTEGER"), ("proposal", "TEXT")):  # and before seasonings and one line at a time review (v110, null = none)
        if col not in item_cols:
            c.execute(f"ALTER TABLE meal_items ADD COLUMN {col} {kind}")
    c.execute("CREATE INDEX IF NOT EXISTS meal_items_meal ON meal_items(meal_id, position)")
    c.execute("CREATE INDEX IF NOT EXISTS entry_groups_meal ON entry_groups(user_id, meal_id)")  # the last log of a recipe (issue #77)
    if "shared" not in {r[1] for r in c.execute("PRAGMA table_info(meals)")}:  # databases made before shared recipes: all stay private
        c.execute("ALTER TABLE meals ADD COLUMN shared INTEGER NOT NULL DEFAULT 0")
    if "deleted_at" not in {r[1] for r in c.execute("PRAGMA table_info(meals)")}:  # databases made before Recently Deleted: none deleted
        c.execute("ALTER TABLE meals ADD COLUMN deleted_at TEXT")
    if "source_url" not in {r[1] for r in c.execute("PRAGMA table_info(meals)")}:  # databases made before URL import (null = none)
        c.execute("ALTER TABLE meals ADD COLUMN source_url TEXT")
    if "match_prompt_dismissed" not in {r[1] for r in c.execute("PRAGMA table_info(meals)")}:  # databases made before the match prompt (null = not dismissed)
        c.execute("ALTER TABLE meals ADD COLUMN match_prompt_dismissed INTEGER")
    if "updated_at" not in {r[1] for r in c.execute("PRAGMA table_info(meals)")}:  # databases made before the Recipes list sorted by last edit (null = never edited, created_at counts)
        c.execute("ALTER TABLE meals ADD COLUMN updated_at TEXT")
    for col, kind in (("photo_url", "TEXT"), ("photo_prompt_dismissed", "INTEGER")):  # databases made before pasted photo links and the post log photo prompt (null = none, not asked)
        if col not in {r[1] for r in c.execute("PRAGMA table_info(meals)")}:
            c.execute(f"ALTER TABLE meals ADD COLUMN {col} {kind}")
    purge_deleted(c)  # at startup: recipes deleted more than RECIPE_PURGE_DAYS ago go for good
    if "user_id" not in {r[1] for r in c.execute("PRAGMA table_info(recipe_logs)")}:  # who logged it; null (older logs) means the owner
        c.execute("ALTER TABLE recipe_logs ADD COLUMN user_id INTEGER")
    if "use_last" not in {r[1] for r in c.execute("PRAGMA table_info(settings)")}:  # databases made before use_last
        c.execute("ALTER TABLE settings ADD COLUMN use_last INTEGER NOT NULL DEFAULT 1")
    cols = {r[1] for r in c.execute("PRAGMA table_info(settings)")}
    if "confirm_ai" not in cols:  # databases made before the Claude cost notice
        c.execute("ALTER TABLE settings ADD COLUMN confirm_ai INTEGER NOT NULL DEFAULT 1")
    if "container_g" not in cols:  # databases made before Weigh It remembered the empty pot (issue #77, null = none)
        c.execute("ALTER TABLE settings ADD COLUMN container_g REAL")
    if "amount_format" not in cols:  # databases made before fractions or decimals
        c.execute("ALTER TABLE settings ADD COLUMN amount_format TEXT NOT NULL DEFAULT 'fraction'")
    if "full_claude" not in cols:  # databases made before Full Claude Use (off by default)
        c.execute("ALTER TABLE settings ADD COLUMN full_claude INTEGER NOT NULL DEFAULT 0")
    for key, default in DISPLAY_FLAGS.items():  # databases made before the Display settings
        if key not in cols:
            c.execute(f"ALTER TABLE settings ADD COLUMN {key} INTEGER NOT NULL DEFAULT {default}")
    if "micros_hidden" not in cols:
        c.execute("ALTER TABLE settings ADD COLUMN micros_hidden TEXT NOT NULL DEFAULT ''")
    if "today_view" not in cols:  # databases made before the Today View setting
        c.execute("ALTER TABLE settings ADD COLUMN today_view TEXT NOT NULL DEFAULT 'list'")
    if "search_source" not in cols:  # databases made before the Default Search Source setting
        c.execute("ALTER TABLE settings ADD COLUMN search_source TEXT NOT NULL DEFAULT 'all'")
    if "refresh_mode" not in cols:  # databases made before the Refresh Nutrients choice
        c.execute("ALTER TABLE settings ADD COLUMN refresh_mode TEXT NOT NULL DEFAULT 'search'")
    if "refresh_mode_set" not in cols:  # databases made before an explicit Search Only could be told from the default (0 = follow Full Claude Use)
        c.execute("ALTER TABLE settings ADD COLUMN refresh_mode_set INTEGER NOT NULL DEFAULT 0")
    if "recipe_owner" not in cols:  # databases made before the Recipes owner filter
        c.execute("ALTER TABLE settings ADD COLUMN recipe_owner TEXT NOT NULL DEFAULT 'mine'")
    for table in ("foods", "entries"):  # databases made before estimated calories: all stay as stored (0, a real value)
        if "kcal_estimated" not in {r[1] for r in c.execute(f"PRAGMA table_info({table})")}:
            c.execute(f"ALTER TABLE {table} ADD COLUMN kcal_estimated INTEGER NOT NULL DEFAULT 0")
    for table in ("foods", "entries"):  # databases made before micronutrients: old rows stay null (unknown)
        have = {r[1] for r in c.execute(f"PRAGMA table_info({table})")}
        for key in NEW_MICROS:
            if key not in have:
                c.execute(f"ALTER TABLE {table} ADD COLUMN {key} REAL")
    if "ai_micros" not in {r[1] for r in c.execute("PRAGMA table_info(foods)")}:  # micronutrients Claude estimated (comma list)
        c.execute("ALTER TABLE foods ADD COLUMN ai_micros TEXT NOT NULL DEFAULT ''")
    if "group_id" not in {r[1] for r in c.execute("PRAGMA table_info(entries)")}:  # databases made before recipe logs were grouped
        c.execute("ALTER TABLE entries ADD COLUMN group_id INTEGER")  # null: a plain entry, or one logged from a recipe before this
    c.execute("CREATE INDEX IF NOT EXISTS entries_group ON entries(group_id)")
    if "portions_at" not in {r[1] for r in c.execute("PRAGMA table_info(foods)")}:  # when USDA or OFF portions were last read (null = never)
        c.execute("ALTER TABLE foods ADD COLUMN portions_at TEXT")
    for table in ("foods", "meals"):  # databases made before photos: no photo (null), nothing rewritten
        if "photo" not in {r[1] for r in c.execute(f"PRAGMA table_info({table})")}:
            c.execute(f"ALTER TABLE {table} ADD COLUMN photo TEXT")


# ---------- validation helpers ----------

def bad(msg: str) -> HTTPException:
    return HTTPException(400, msg)


def number(v, name: str, positive: bool = False, optional: bool = False):
    """Parse a finite number. Negative values are never allowed, zero only when not positive."""
    if v is None or v == "":
        if optional:
            return None
        raise bad(f"{name} is required")
    try:
        x = float(v)
    except (TypeError, ValueError, OverflowError):
        raise bad(f"{name} must be a number")
    if isinstance(v, bool) or not math.isfinite(x):
        raise bad(f"{name} must be a finite number")
    if x < 0 or (positive and x == 0):
        raise bad(f"{name} must be greater than zero" if positive else f"{name} must not be negative")
    return x


def whole_id(v, name: str) -> int:
    if isinstance(v, bool) or not (isinstance(v, int) or (isinstance(v, str) and re.fullmatch(r"[0-9]+", v))):
        raise bad(f"{name} must be a whole number id")
    return int(v)


def pick(v, allowed: tuple, name: str, nullable: bool = False):
    if v is None and nullable:
        return None
    if v not in allowed:
        raise bad(f"{name} must be one of {', '.join(allowed)}" + (" or null" if nullable else ""))
    return v


def day_str(v) -> str:
    """Validate YYYY-MM-DD. Missing falls back to the server's local date."""
    if v in (None, ""):
        return date.today().isoformat()
    try:
        if not re.fullmatch(r"\d{4}-\d{2}-\d{2}", str(v)):
            raise ValueError
        date.fromisoformat(v)
    except ValueError:
        raise bad("day must be a date like 2025-01-31")
    return v


def r1(x: float) -> float:
    return round(x, 1)


def r2(x: float) -> float:
    return round(x, 2)


def now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="microseconds")


# ---------- foods ----------

def food_dict(row) -> dict:
    out = {k: row[k] for k in FOOD_COLS}
    out["kcal_estimated"] = bool(out["kcal_estimated"])
    if not out["kcal_estimated"] and out["source"] in PARSED_SOURCES:  # saved before estimates: a 0 next to macros is missing energy
        out["kcal"], out["kcal_estimated"] = units.resolve_kcal(out["kcal"], out["carbs"], out["protein"], out["fat"], out["fiber"])
    if "photo" in row.keys():  # the photo file name (app/photos.py), null = none
        out["photo"] = row["photo"]
    if "ai_micros" in row.keys():  # micronutrients Claude estimated on Refresh Nutrients (Full Claude Use)
        out["ai_micros"] = [k for k in (row["ai_micros"] or "").split(",") if k in MICROS]
    return out


def need_food(c, food_id, uid: int | None = None) -> dict:
    """The food, with the unit weights uid may see attached (food_units) when uid is given."""
    row = c.execute("SELECT * FROM foods WHERE id=?", (food_id,)).fetchone()
    if not row:
        raise HTTPException(404, "Food not found")
    food = food_dict(row)
    return with_units(c, uid, food) if uid is not None else food


# ---------- unit weights (issue #45 step 4) ----------
# food_units: one row says one unit (clove, can, large, cup) of a food weighs this many grams. Global rows (user_id null) come
# from the food's source (fdc, off), exact; user rows are the viewer's own weights (Enter Grams, Use Grams, PUT below) and ai
# rows Claude's estimates, both per user and never global. table rows are worked out from the name (units.table_weights) and are
# not stored. units.unit_weights picks the most trusted row per unit: user, then fdc and off, then table, then ai.
GLOBAL_UNIT_SOURCES = ("fdc", "off", "table")


def unit_rows(c, food_id: int, uid: int | None) -> list[dict]:
    """The stored rows uid may see for a food: the global ones and uid's own (user, ai)."""
    rows = c.execute("SELECT unit, grams, source, estimated, user_id FROM food_units WHERE food_id=? AND "
                     "((user_id IS NULL AND source IN ('fdc','off','table')) OR user_id=?) ORDER BY id", (food_id, uid if uid is not None else -1))
    return [{"unit": r["unit"], "grams": r["grams"], "source": r["source"], "estimated": bool(r["estimated"]), "mine": r["user_id"] is not None}
            for r in rows]


def with_units(c, uid: int | None, food: dict) -> dict:
    """The food with food_units set to the rows uid may see (nothing for a food that is not saved)."""
    if food.get("id") is not None:
        food["food_units"] = unit_rows(c, food["id"], uid)
    return food


def save_unit_weight(c, food_id: int, uid: int | None, unit: str, grams: float, source: str, estimated: bool = False) -> bool:
    """Insert or update one row. user and ai rows need uid and are kept per user; fdc, off and table rows are global. A global
    row never touches a user row (they differ in user_id). Returns False for a unit or weight a row cannot hold."""
    u = units.weight_unit(unit)
    g = units._pos(grams)
    if u is None or g is None or g > units.MAX_UNIT_GRAMS or source not in units.WEIGHT_SOURCES:
        return False
    owner = uid if source in ("user", "ai") else None
    if owner is None and source in ("user", "ai"):
        return False
    key = (food_id, owner if owner is not None else 0, u, source)
    if not c.execute("UPDATE food_units SET grams=?, estimated=? WHERE food_id=? AND IFNULL(user_id, 0)=? AND unit=? AND source=?",
                     (round(g, 2), int(bool(estimated)), *key)).rowcount:
        c.execute("INSERT INTO food_units(food_id, user_id, unit, grams, source, estimated, created_at) VALUES(?,?,?,?,?,?,?)",
                  (food_id, owner, u, round(g, 2), source, int(bool(estimated)), now()))
    return True


def save_portions(c, food_id: int, source: str, rows) -> int:
    """Store portion rows from lookup (fdc or off, exact, global) and mark the food as read. Returns how many were kept."""
    kept = 0
    for r in rows or []:
        if isinstance(r, dict) and save_unit_weight(c, food_id, None, r.get("unit"), r.get("grams"), source):
            kept += 1
    c.execute("UPDATE foods SET portions_at=? WHERE id=?", (now(), food_id))
    return kept


async def ensure_portions(food: dict, state: dict | None = None) -> bool:
    """Read the portions of a saved USDA or Open Food Facts food from its source once (foods.portions_at). Fails soft: on network
    trouble or the USDA rate limit nothing is stored and the next pick tries again. True when rows were read."""
    if food.get("id") is None or food.get("source") not in ("fdc", "off") or (state or {}).get("limited"):
        return False
    with db.conn() as c:
        row = c.execute("SELECT portions_at FROM foods WHERE id=?", (food["id"],)).fetchone()
    if not row or row["portions_at"]:
        return False
    found = await lookup.portions(food, state)
    if found is None:
        return False
    with db.conn() as c:
        save_portions(c, food["id"], food["source"], found)
    return True


def units_payload(c, food: dict, uid: int) -> dict:
    """GET /api/foods/{id}/units: every row the viewer may see (table rows included) and the one used for each unit."""
    food = with_units(c, uid, food)
    rows = [*food["food_units"], *({**r, "mine": False} for r in units.table_weights(food))]
    best = units.unit_weights(food)
    return {"food_id": food["id"], "rows": rows, "units": [{**r, "label": units.unit_label(u, r["grams"])} for u, r in best.items()]}


# A deleted food is hidden, never removed: entries and recipe rows keep pointing at it, so history and totals never change.
# foods.deleted hides it from everyone (only set for a custom or Claude food its creator deleted when nobody else uses it);
# deleted_foods(user_id, food_id) hides it from one user (the rule for shared Open Food Facts and USDA foods).
# SQL fragment for a query over foods f, with one ? for the user id.
VISIBLE = "f.deleted=0 AND f.id NOT IN (SELECT food_id FROM deleted_foods WHERE user_id=?)"
OWNED_SOURCES = ("custom", "ai", "pantry", "whole")  # sources with an owner rule (owner_of); the rest are shared and anyone's


def owner_of(c, uid: int):
    """A check row -> bool: may uid change, delete or photograph this foods row as its owner. A Pantry food (v109) belongs to
    every member of the household that owns it, a Whole Foods item to nobody (the shared curated set), a custom or Claude food
    to the user who created it. Open Food Facts and USDA foods have no owner. The household is looked up once, and only when
    a Pantry row is checked (databases without the v109 tables never get there)."""
    hid: list = []

    def owns(row) -> bool:
        source = row["source"]
        if source == "pantry":
            if not hid:
                hid.append(households.household_id(c, uid))
            return row["household_id"] is not None and row["household_id"] == hid[0]
        return source in ("custom", "ai") and row["created_by"] == uid
    return owns


def owns_food(c, uid: int, row) -> bool:
    return owner_of(c, uid)(row)


def search_scope(c, uid: int | None, source: str = "all") -> tuple[str, list, int | None]:
    """(SQL fragment over foods f, its params, the user's household id) for candidate search (v109 search cutover).
    source all: Pantry items of the user's household and Whole Foods, plus the custom and Claude foods the user made (so a food
    made today is not lost before the Pantry screen exists). off or fdc: foods of that source already saved here, never the
    network. Live Open Food Facts and USDA search is only for an explicit Search Database action, not this."""
    hid = households.household_id(c, uid) if uid is not None else None
    if source != "all":
        return "f.source=?", [source], hid
    return ("((f.source IN ('pantry','whole') AND (f.household_id IS NULL OR f.household_id=?)) "
            "OR (f.source IN ('custom','ai') AND f.created_by=?))"), [hid, uid], hid


# SQL CASE for "yours" (rank 0), with params (household id, user id): a Pantry food of my household (whoever in it added it),
# else a custom or Claude food I made. A Whole Foods item is nobody's, so it ranks as ordinary.
YOURS = "((f.source='pantry' AND f.household_id IS NOT NULL AND f.household_id=?) OR (f.source NOT IN ('pantry','whole') AND f.created_by=?))"


def undelete(c, uid: int, food_id: int) -> None:
    """Bring a deleted food back as a normal food, for this user and (when it was deleted for everyone) for all."""
    c.execute("DELETE FROM deleted_foods WHERE user_id=? AND food_id=?", (uid, food_id))
    c.execute("UPDATE foods SET deleted=0 WHERE id=? AND deleted=1", (food_id,))


def normalize_food(raw: dict, sources: tuple = SOURCES) -> dict:
    """Validate a Food from a client or from lookup and return the clean dict to store. Raises 400."""
    name = str(raw.get("name") or "").strip()
    if not name:
        raise bad("name is required")
    source = raw.get("source") or "custom"
    pick(source, sources, "source")
    blank = lambda k: raw.get(k) in (None, "")  # noqa: E731
    if blank("serving_unit") and blank("serving_amount"):  # Quick Add (v96): no serving given is one serving
        raw = {**raw, "serving_unit": units.SERVING, "serving_amount": 1}
    try:
        unit = units.parse_unit(raw.get("serving_unit"))
    except ValueError as e:
        raise bad(f"serving_unit: {e}")
    amount = number(raw.get("serving_amount"), "serving_amount", positive=True)
    food = {"source": source, "source_id": str(raw["source_id"]) if raw.get("source_id") else None,
            "name": name, "brand": str(raw.get("brand") or "").strip() or None,
            "serving_amount": amount, "serving_unit": unit,
            "serving_g": number(raw.get("serving_g"), "serving_g", optional=True) or None,
            "serving_ml": number(raw.get("serving_ml"), "serving_ml", optional=True) or None,
            "label_text": " ".join(str(raw.get("label_text") or "").split()) or f"{amount:g} {unit}"}
    for key in MICROS:
        food[key] = number(raw.get(key), key, optional=True)
    kcal_given = not blank("kcal")
    for key in MACROS[1:]:  # with calories given, a blank macro counts as 0 (Quick Add, v96); without, all three are needed
        v = number(raw.get(key), key, optional=kcal_given)
        food[key] = 0.0 if v is None else v
    food["kcal"] = number(raw.get("kcal"), "kcal", optional=True)
    food["kcal_estimated"] = bool(raw.get("kcal_estimated")) and food["kcal"] is not None and source in PARSED_SOURCES  # only lookup sets it
    if food["kcal"] is None:  # blank calories: estimate from the macros (units.resolve_kcal), marked as an estimate
        food["kcal"], food["kcal_estimated"] = units.resolve_kcal(None, food["carbs"], food["protein"], food["fat"], food.get("fiber"))
    code = re.sub(r"\D", "", str(raw.get("barcode") or ""))
    cands = lookup.normalize_barcode(code)["candidates"]
    food["barcode"] = cands[0] if cands else (code or None)
    try:
        units.available_units(food)
    except ValueError as e:
        raise bad(str(e))
    return food


def save_food(c, f: dict, portions: list | None = None) -> dict:
    """Insert a normalized food, or return the existing row with the same (source, source_id). portions (rows lookup read with
    the food, Open Food Facts package sizes) are stored for a new USDA or OFF food (save_portions)."""
    cols = [k for k in FOOD_COLS if k != "id"]
    cur = c.execute(f"INSERT INTO foods({','.join(cols)}) VALUES({','.join('?' * len(cols))}) "
                    "ON CONFLICT(source, source_id) DO NOTHING", [int(f[k]) if k == "kcal_estimated" else f[k] for k in cols])
    if cur.rowcount:
        if portions and f["source"] in ("fdc", "off"):
            save_portions(c, cur.lastrowid, f["source"], portions)
        return need_food(c, cur.lastrowid)
    row = c.execute("SELECT * FROM foods WHERE source=? AND source_id=?", (f["source"], f["source_id"])).fetchone()
    return food_dict(row)


def check_amount_unit(food: dict, amount, unit) -> tuple[float, str]:
    """Amount must be positive and finite, unit must be one the food can convert to."""
    amount = number(amount, "amount", positive=True)
    try:
        unit = units.unit_or_blank(unit)
    except ValueError as e:
        raise bad(f"unit: {e}")
    allowed = [u["unit"] for u in units.available_units(food)]
    if unit not in allowed and not units.is_countlike(unit):  # count, package and fuzzy units and typed words count like Count
        raise bad(f"Unit '{unit}' is not available for this food. Choose one of: {', '.join(allowed)}, or type your own")
    return amount, unit


def macros(food: dict, amount: float, unit: str) -> dict:
    """units.scale with stored rounding: servings 4 places, nutrients 2 places."""
    s = units.scale(food, amount, unit)
    out = {"servings": round(s["servings"], 4), "estimated": bool(s.get("estimated")), "kcal_estimated": bool(food.get("kcal_estimated"))}
    for key in MACROS:
        out[key] = r2(s[key])
    for key in MICROS:  # scaled like the macros; unknown stays None
        v = food.get(key)
        out[key] = None if v is None else r2(float(v) * s["servings"])
    return out


def can_ask_ai(user_id: int | None = None) -> bool:
    try:
        from . import ai
        return bool(ai.enabled(user_id)) and ai.feature_on("label")
    except Exception:
        return False


def like_filter(q: str) -> tuple[str, list]:
    """AND of case-insensitive LIKE matches, one per word, over name and brand (wildcards escaped)."""
    words = q.lower().split()[:6]
    sql = " AND ".join("lower(f.name || ' ' || coalesce(f.brand, '')) LIKE ? ESCAPE '\\'" for _ in words)
    params = ["%" + w.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_") + "%" for w in words]
    return sql, params


@router.get("/foods/barcode/{code}")
async def barcode(code: str, user: CurrentUser):
    info = lookup.normalize_barcode(code)
    ask = can_ask_ai(user["id"])
    if info["candidates"]:
        marks = ",".join("?" * len(info["candidates"]))
        uid = user["id"]
        with db.conn() as c:
            scope, args, hid = search_scope(c, uid)
            row = c.execute(f"SELECT f.* FROM foods f WHERE f.barcode IN ({marks}) AND {scope} ORDER BY {YOURS} DESC, f.id DESC LIMIT 1",
                            [*info["candidates"], *args, hid, uid]).fetchone()
        if row:
            with db.conn() as c:
                undelete(c, uid, row["id"])  # scanning a deleted food again brings it back
            return {"food": food_dict(row), "note": "", "valid": info["valid"], "can_ask_ai": ask}
    # v109: no live Open Food Facts or USDA lookup on a miss (that is the Pantry screen's Search Database, lookup.barcode)
    if not info["candidates"]:
        return {"food": None, "note": info["note"], "valid": False, "can_ask_ai": ask}
    note = "; ".join(n for n in (info["note"], NOT_FOUND_BARCODE) if n)
    return {"food": None, "note": note, "valid": info["valid"], "can_ask_ai": ask}


NOT_FOUND_BARCODE = "Not in your Pantry or Whole Foods."
NOT_FOUND_SEARCH = "No match in your Pantry or Whole Foods."


SEARCH_SOURCES = ("all", "off", "fdc")


def word_rank(q: str, name: str) -> tuple:
    """How well a food name matches a search by whole words (audit 2, match P7): (class, share of the query's words found).
    Class 2 is the same words (or the part before the first comma), 1 has every query word, 0 some, -1 only a substring
    ("salt" inside Unsalted). Higher sorts first."""
    qw = ingredients.words(q)
    nw = ingredients.words(name)
    if not qw:
        return (0, 0.0)
    hit = len(qw & nw) / len(qw)
    if qw == nw or ("," in name and qw == ingredients.words(name.split(",")[0])):
        return (2, hit)
    if hit > 0:
        return (1 if hit == 1 else 0, hit)
    starts = re.findall(r"[a-z0-9]+", name.lower())
    return (-1, 0.0) if any(w.startswith(x) for x in qw for w in starts) else (-2, 0.0)  # "chick" while typing chickpeas, "salt" in Unsalted


def rank_rows(q: str, rows: list, group=None) -> list:
    """rows sorted by their own group first (when given), then by whole word match, then shorter name. A one word search drops
    rows that hold the word only inside another word (a word that starts with it stays, for typing)."""
    one = len(ingredients.words(q)) == 1
    keep = [r for r in rows if not (one and word_rank(q, r["name"])[0] < -1)]
    return sorted(keep, key=lambda r: ((group(r) if group else 0), tuple(-x for x in word_rank(q, r["name"])), len(r["name"]), r["name"]))


@router.get("/foods/search")
async def search_foods(user: CurrentUser, q: str = "", remote: int = 1, source: str = "all"):
    """My favorites and the foods in search scope (search_scope: my household's Pantry, Whole Foods and the custom and Claude
    foods I made; source off or fdc: saved foods of that source). v109: never Open Food Facts or USDA live, whatever remote
    says (kept so older clients still work); that is the Pantry screen's Search Database. A miss is an empty list with a note."""
    if source not in SEARCH_SOURCES:
        raise HTTPException(400, "source must be all, off or fdc")
    q = q.strip()
    if not q:
        return {"results": []}
    where, params = like_filter(q)
    uid = user["id"]
    with db.conn() as c:
        scope, args, hid = search_scope(c, uid, source)
        # A favorite stays findable whatever its source (I pinned it), but never another household's Pantry item
        fav_where = f"{where} AND f.source=?" if source != "all" else where
        fav_args = [*params, source] if source != "all" else params
        favs = c.execute(f"SELECT f.* FROM favorites v JOIN foods f ON f.id=v.food_id WHERE v.user_id=? AND {fav_where} "
                         f"AND (f.source<>'pantry' OR f.household_id=?) AND {VISIBLE} ORDER BY f.name",
                         [uid, *fav_args, hid, uid]).fetchall()
        # Issue #58: my own past foods first. My household's Pantry and the foods I made (YOURS), then foods I logged (most
        # recent first) or put in one of my recipes, then everything else by name length. "own" tags them in the lists (Yours).
        local = c.execute(f"SELECT f.*, CASE WHEN {YOURS} THEN 0 WHEN lu.used_at IS NOT NULL THEN 1 "
                          f"WHEN EXISTS(SELECT 1 FROM meal_items mi JOIN meals m ON m.id=mi.meal_id WHERE mi.food_id=f.id AND m.user_id=?) THEN 2 "
                          f"ELSE 3 END AS own_rank FROM foods f LEFT JOIN last_used lu ON lu.food_id=f.id AND lu.user_id=? "
                          f"WHERE {where} AND {scope} AND {VISIBLE} ORDER BY own_rank, lu.used_at DESC, length(f.name), f.name LIMIT 80",
                          [hid, uid, uid, uid, *params, *args, uid]).fetchall()
        favs = rank_rows(q, favs)
        local = rank_rows(q, local, lambda r: r["own_rank"])[:20]
        mine = {r["id"] for r in favs} | {r["id"] for r in local if r["own_rank"] < 3}  # favorites are mine too
    results = [food_dict(r) for r in favs]
    seen = {f["id"] for f in results}
    results += [f for f in map(food_dict, local) if f["id"] not in seen]
    for f in results:
        f["own"] = f["id"] in mine
    return {"results": results} if results else {"results": [], "note": NOT_FOUND_SEARCH}


@router.post("/foods")
def create_food(user: CurrentUser, body: dict = Body(...)):
    food = normalize_food(body, ("custom", "ai"))
    food["source_id"] = None
    with db.conn() as c:
        saved = save_food(c, food)
        c.execute("UPDATE foods SET created_by=? WHERE id=? AND created_by IS NULL", (user["id"], saved["id"]))
        return saved


@router.get("/foods/missing-nutrients")
def missing_nutrients(user: CurrentUser, date: str | None = None, claude: bool = False):
    """Ids of the foods I have logged (on `date` when given, else ever) that have a blank micronutrient, can be looked up
    again and that I may refresh (custom and AI foods only when I created them). Oldest food first.
    claude: also foods with no source to look up, when Claude may fill them (Search Then Claude, see refresh_nutrients)."""
    uid = user["id"]
    by_claude = claude and claude_fill_ready(uid)[0] is not None
    where, args = "e.user_id=?", [uid]
    if date not in (None, ""):
        where, args = where + " AND e.day=?", [*args, day_str(date)]
    blank = " OR ".join(f"f.{k} IS NULL" for k in MICROS)
    no_kcal = "f.kcal_estimated=1 OR (f.kcal=0 AND f.source IN ('off','fdc'))"  # missing energy counts as missing too (checked again below)
    with db.conn() as c:
        rows = c.execute(f"SELECT DISTINCT f.* FROM entries e JOIN foods f ON f.id=e.food_id WHERE {where} AND ({blank} OR {no_kcal}) ORDER BY f.id",
                         args).fetchall()
        owns = owner_of(c, uid)
        rows = [r for r in rows if r["source"] not in OWNED_SOURCES or owns(r)]
    rows = [r for r in rows if food_dict(r)["kcal_estimated"] or any(r[k] is None for k in MICROS)]
    ids = [r["id"] for r in rows if by_claude or lookup.refresh_kind(lookup_origin(food_dict(r)))]
    return {"ids": ids, "total": len(ids)}


@router.get("/foods/{food_id}")
async def get_food(food_id: int, user: CurrentUser):
    with db.conn() as c:
        food = need_food(c, food_id)
    await ensure_portions(food)  # a USDA or OFF food picked for the first time: its household measures (clove, cup, can)
    with db.conn() as c:
        food = need_food(c, food_id, user["id"])
        last = c.execute("SELECT amount, unit FROM last_used WHERE user_id=? AND food_id=?",
                         (user["id"], food_id)).fetchone()
        fav = c.execute("SELECT 1 FROM favorites WHERE user_id=? AND food_id=?", (user["id"], food_id)).fetchone()
    start = units.default_pick(food)
    return {**food, "units": units.available_units(food), "default": {"amount": start[0], "unit": start[1]}, "favorite": bool(fav),
            "last": {"amount": last["amount"], "unit": last["unit"]} if last else None}


@router.get("/foods/{food_id}/units")
def get_food_units(food_id: int, user: CurrentUser):
    """The unit weights the viewer may see for a food: {"food_id", "rows": [{"unit", "grams", "source", "estimated", "mine", "note"?}],
    "units": the row used for each unit, with its picker label}. Global rows (fdc, off), the viewer's own (user, ai) and the table."""
    with db.conn() as c:
        return units_payload(c, need_food(c, food_id), user["id"])


@router.put("/foods/{food_id}/units")
def put_food_unit(food_id: int, user: CurrentUser, body: dict = Body(...)):
    """{"unit", "grams"}: the viewer's own weight of one unit of the food (source user, exact for them). It beats every other source
    for this viewer only. unit is a count, package or fuzzy unit, a size (small, medium, large) or a volume (cup, tbsp, tsp, fl oz)."""
    if not isinstance(body, dict) or set(body) != {"unit", "grams"}:
        raise bad("Send unit and grams")
    unit = units.weight_unit(body["unit"]) if isinstance(body["unit"], str) else None
    if unit is None:
        raise bad("unit must be a count, package or fuzzy unit, a size or a volume")
    grams = number(body["grams"], "grams", positive=True)
    if grams > units.MAX_UNIT_GRAMS:
        raise bad(f"grams must be {units.MAX_UNIT_GRAMS:g} or less")
    with db.conn() as c:
        food = need_food(c, food_id)
        save_unit_weight(c, food_id, user["id"], unit, grams, "user")
        return units_payload(c, food, user["id"])


@router.delete("/foods/{food_id}/units/{unit}")
def delete_food_unit(food_id: int, unit: str, user: CurrentUser):
    """Remove the viewer's own weight (source user) for a unit; the next most trusted source takes over. Fine when there is none."""
    u = units.weight_unit(unit)
    if u is None:
        raise bad("unit must be a count, package or fuzzy unit, a size or a volume")
    with db.conn() as c:
        food = need_food(c, food_id)
        c.execute("DELETE FROM food_units WHERE food_id=? AND user_id=? AND unit=? AND source='user'", (food_id, user["id"], u))
        return units_payload(c, food, user["id"])


UNIT_PREVIEW_MAX = 100


def unit_preview(line: dict) -> dict:
    """What an imported line weighs before it has a food (issue #45 step 8): a printed size is exact, else the typical weight or
    standard package size the line's name gives (units.table_weights, estimated), else the reason Check Amount would give.
    {"unit", "grams" (one unit), "total", "source" printed|table, "estimated", "note"?} or {"reason": no_weight|no_size}; {} for a
    line that is not a count, package or fuzzy unit with an amount (a cup, 100 g, salt to taste)."""
    a = units._pos(line.get("amount"))
    try:
        u = units.unit_or_blank(line.get("unit") or "") if isinstance(line.get("unit"), (str, type(None))) else None
    except ValueError:
        u = None
    if a is None or u is None or not units.is_countlike(u):
        return {}
    wu = units.weight_unit(u) or units.COUNT
    pkg = units.pkg_size(line.get("pkg_amount"), line.get("pkg_unit"))
    if pkg:  # a printed size is exact (the review shows it as "15 oz per can, exact"); a printed volume has no grams here
        g = pkg[0] * units.MASS[pkg[1]] if pkg[1] in units.MASS else None
        return {"unit": wu, "grams": None if g is None else round(g, 1), "total": None if g is None else round(a * g, 1),
                "source": "printed", "estimated": False}
    name = str(line.get("name") or "")[:200]
    rows = {r["unit"]: r for r in units.table_weights({"name": name})}
    size = units.size_hint(name) if wu in (units.COUNT, "piece") else None
    pick = rows.get(wu) or (rows.get(size) if size else None)
    if pick is None and wu in (units.COUNT, "piece", *units.SIZE_WORDS):
        pick = next((rows[k] for k in (wu, units.COUNT, "medium", "large", "small") if k in rows), None)
    if pick is None:
        return {"reason": units.NO_SIZE if wu in units.PACKAGE_UNITS else units.NO_WEIGHT, "unit": wu}
    return {"unit": wu, "grams": pick["grams"], "total": round(a * pick["grams"], 1), "source": "table", "estimated": True,
            **({"note": pick["note"]} if pick.get("note") else {})}


@router.post("/units/preview")
def units_preview(user: CurrentUser, body: Any = Body(None)):
    """{"lines": [{"amount", "unit", "name", "pkg_amount"?, "pkg_unit"?}, ...]} (at most 100) -> {"lines": [unit_preview, ...]} in
    the same order. Nothing is saved and no food is needed: the import review uses it before matching."""
    if not isinstance(body, dict) or set(body) != {"lines"} or not isinstance(body["lines"], list):
        raise bad("Send {\"lines\": [...]}")
    if len(body["lines"]) > UNIT_PREVIEW_MAX:
        raise bad(f"Send at most {UNIT_PREVIEW_MAX} lines")
    return {"lines": [unit_preview(x) if isinstance(x, dict) else {} for x in body["lines"]]}


@router.get("/preview")
def preview(user: CurrentUser, food_id: int, amount: str = "", unit: str = ""):
    with db.conn() as c:
        food = need_food(c, food_id, user["id"])
    amount, unit = check_amount_unit(food, amount, unit)
    return macros(food, amount, unit)


# ---------- entries ----------

def entry_dict(row) -> dict:
    out = {k: row[k] for k in ENTRY_COLS}
    out["kcal_estimated"] = bool(out["kcal_estimated"])
    if not out["kcal_estimated"] and "source" in row.keys() and row["source"] in PARSED_SOURCES:  # logged before estimates existed
        out["kcal"], out["kcal_estimated"] = units.resolve_kcal(out["kcal"], out["carbs"], out["protein"], out["fat"], out["fiber"])
    return out


def own_entry(c, uid: int, entry_id: int):
    row = c.execute("SELECT e.*, f.source AS source FROM entries e LEFT JOIN foods f ON f.id=e.food_id WHERE e.id=? AND e.user_id=?",
                    (entry_id, uid)).fetchone()
    if not row:
        raise HTTPException(404, "Entry not found")
    return row


def log_entry(c, uid: int, food: dict, amount: float, unit: str, day: str, meal, group_id: int | None = None, revive: bool = True) -> dict:
    """Insert a snapshot entry and update last_used. Inputs must already be validated. group_id: the recipe log it belongs to.
    revive false (an ingredient of someone else's shared recipe) brings the food back for me only, never for everyone."""
    m = macros(food, amount, unit)
    nutrients = (*MACROS, *MICROS, "kcal_estimated")
    cur = c.execute(
        f"INSERT INTO entries(user_id,day,meal,food_id,name,brand,amount,unit,servings,group_id,{','.join(nutrients)}) "
        f"VALUES({','.join('?' * (10 + len(nutrients)))})",
        (uid, day, meal, food["id"], food["name"], food["brand"], amount, unit, m["servings"], group_id, *[int(m[k]) if k == "kcal_estimated" else m[k] for k in nutrients]))
    c.execute("INSERT INTO last_used(user_id,food_id,amount,unit,used_at) VALUES(?,?,?,?,?) "
              "ON CONFLICT(user_id,food_id) DO UPDATE SET amount=excluded.amount, unit=excluded.unit, "
              "used_at=excluded.used_at", (uid, food["id"], amount, unit, now()))
    c.execute("DELETE FROM hidden_foods WHERE user_id=? AND food_id=?", (uid, food["id"]))
    if revive:
        undelete(c, uid, food["id"])  # logging a deleted food again brings it back
    else:
        c.execute("DELETE FROM deleted_foods WHERE user_id=? AND food_id=?", (uid, food["id"]))
    return entry_dict(c.execute("SELECT e.*, f.source AS source FROM entries e LEFT JOIN foods f ON f.id=e.food_id WHERE e.id=?", (cur.lastrowid,)).fetchone())


def last_pick(c, uid: int, food: dict) -> tuple[float, str]:
    """The amount and unit a food was last logged with (last_used), else units.default_pick, the same start as the picker. A last
    unit the food can no longer reach falls back to the default too."""
    r = c.execute("SELECT amount, unit FROM last_used WHERE user_id=? AND food_id=?", (uid, food["id"])).fetchone()
    if r and r["amount"] is not None:
        try:
            return check_amount_unit(food, r["amount"], r["unit"] or "")
        except HTTPException:
            pass
    return units.default_pick(food)


QUICK_NAME = "Quick Calories"  # Quick Add Calories (v106): an entry with no food, kcal only
QUICK_MAX = 99999


def quick_entry(c, uid: int, day: str, meal, kcal: float) -> dict:
    """Insert a Quick Calories entry: food_id null, amount kcal in unit kcal, zero macros, unknown micros."""
    cur = c.execute("INSERT INTO entries(user_id,day,meal,food_id,name,brand,amount,unit,servings,kcal,carbs,protein,fat,fiber,kcal_estimated) "
                    "VALUES(?,?,?,NULL,?,NULL,?,'kcal',1,?,0,0,0,NULL,0)", (uid, day, meal, QUICK_NAME, kcal, kcal))
    return entry_dict(c.execute("SELECT e.*, NULL AS source FROM entries e WHERE e.id=?", (cur.lastrowid,)).fetchone())


@router.post("/entries")
def add_entry(user: CurrentUser, body: dict = Body(...)):
    day, meal = day_str(body.get("day")), pick(body.get("meal"), MEALS, "meal", nullable=True)
    if "kcal" in body and body.get("food_id") is None:  # Quick Add Calories (v106): {kcal, meal?, day?}
        kcal = r1(number(body.get("kcal"), "kcal", positive=True))
        if kcal > QUICK_MAX:
            raise bad(f"kcal must be {QUICK_MAX} or less")
        with db.conn() as c:
            return quick_entry(c, user["id"], day, meal, kcal)
    food_id = whole_id(body.get("food_id"), "food_id")
    with db.conn() as c:
        food = need_food(c, food_id, user["id"])
        if "amount" not in body and "unit" not in body:  # one tap log (v90): the last amount and unit, else the package's own serving
            amount, unit = last_pick(c, user["id"], food)
        else:
            amount, unit = check_amount_unit(food, body.get("amount"), body.get("unit"))
        if meal:  # a favorite logged with a meal gets that meal tag (tags are never removed automatically)
            c.execute("INSERT INTO favorite_tags(user_id, food_id, meal) SELECT user_id, food_id, ? FROM favorites "
                      "WHERE user_id=? AND food_id=? ON CONFLICT DO NOTHING", (meal, user["id"], food["id"]))
        return log_entry(c, user["id"], food, amount, unit, day, meal)


@router.patch("/entries/{entry_id}")
def patch_entry(entry_id: int, user: CurrentUser, body: dict = Body(...)):
    if not {"amount", "unit", "meal"} & body.keys():
        raise bad("Nothing to update: send amount, unit or meal")
    sets: dict = {}
    if "meal" in body:
        sets["meal"] = pick(body["meal"], MEALS, "meal", nullable=True)
    with db.conn() as c:
        row = own_entry(c, user["id"], entry_id)
        if row["group_id"] is not None and "meal" in sets and sets["meal"] != row["meal"]:
            sets["group_id"] = None  # one ingredient moved to another meal leaves its recipe log (the app moves whole groups)
        if {"amount", "unit"} & body.keys():
            if row["food_id"] is None:
                raise bad("This entry's food no longer exists, so its amount cannot change")
            food = need_food(c, row["food_id"], user["id"])
            amount, unit = check_amount_unit(food, body.get("amount", row["amount"]), body.get("unit", row["unit"]))
            sets.update(amount=amount, unit=unit, **macros(food, amount, unit))
            sets.pop("estimated")
        if sets:  # column names come from the fixed keys above, values are bound
            c.execute(f"UPDATE entries SET {', '.join(k + '=?' for k in sets)} WHERE id=? AND user_id=?",
                      [*sets.values(), entry_id, user["id"]])
        return entry_dict(own_entry(c, user["id"], entry_id))


@router.delete("/entries/{entry_id}")
def delete_entry(entry_id: int, user: CurrentUser):
    """Remove one entry. The answer's undo token puts it back (POST /api/undo), with its recipe log when it was the last row of one."""
    uid = user["id"]
    with db.conn() as c:
        own_entry(c, uid, entry_id)
        row = c.execute("SELECT * FROM entries WHERE id=? AND user_id=?", (entry_id, uid)).fetchone()
        gid = row["group_id"]
        group = c.execute("SELECT * FROM entry_groups WHERE id=? AND user_id=?", (gid, uid)).fetchone() if gid is not None else None
        c.execute("DELETE FROM entries WHERE id=? AND user_id=?", (entry_id, uid))
        drop_empty_group(c, gid)
        gone = group is not None and not c.execute("SELECT 1 FROM entry_groups WHERE id=?", (gid,)).fetchone()
        token = stash(c, uid, "entries", {"entries": [dict(row)], "groups": [dict(group)] if gone else []})
    return {"deleted": entry_id, "undo": token}


# ---------- Undo (v86) ----------
# A delete that can be undone keeps what it removed in undo_stash under a random token, per user, for UNDO_KEEP_HOURS. POST
# /api/undo {"token"} puts it back once: entries and recipe logs with their own ids (a new id only when another row took the
# old one), or a food's lists (favorite, meal tags, hidden, deleted). Old tokens are dropped whenever a new one is made.

UNDO_KEEP_HOURS = 24
UNDO_KINDS = ("entries", "food", "logged")  # logged: a batch log (v108), undone by removing it


def stash(c, uid: int, kind: str, payload: dict) -> str:
    cutoff = (datetime.now(timezone.utc) - timedelta(hours=UNDO_KEEP_HOURS)).isoformat(timespec="microseconds")
    c.execute("DELETE FROM undo_stash WHERE created_at < ?", (cutoff,))
    token = secrets.token_urlsafe(18)
    c.execute("INSERT INTO undo_stash(token, user_id, kind, payload, created_at) VALUES(?,?,?,?,?)",
              (token, uid, kind, json.dumps(payload), now()))
    return token


def put_row(c, table: str, row: dict) -> int:
    """Insert a stashed row as it was, keeping its id when that id is still free. Only the table's own columns are written."""
    cols = [r[1] for r in c.execute(f"PRAGMA table_info({table})")]
    data = {k: row[k] for k in cols if k in row}
    if "id" in data and c.execute(f"SELECT 1 FROM {table} WHERE id=?", (data["id"],)).fetchone():
        data.pop("id")
    keys = list(data)
    cur = c.execute(f"INSERT INTO {table}({','.join(keys)}) VALUES({','.join('?' * len(keys))})", [data[k] for k in keys])
    return cur.lastrowid


def put_entries(c, uid: int, p: dict) -> int:
    gmap = {}
    for g in p.get("groups") or []:
        gmap[g["id"]] = put_row(c, "entry_groups", {**g, "user_id": uid})
    n = 0
    for e in p.get("entries") or []:
        gid = e.get("group_id")
        if gid in gmap:
            gid = gmap[gid]
        elif gid is not None and not c.execute("SELECT 1 FROM entry_groups WHERE id=? AND user_id=?", (gid, uid)).fetchone():
            gid = None  # its recipe log is gone, so the row comes back as a plain entry
        put_row(c, "entries", {**e, "user_id": uid, "group_id": gid})
        n += 1
    return n


def food_lists(c, uid: int, food_id: int) -> dict:
    """Where a food stands in my lists, so a delete or Remove From My Lists can be undone exactly."""
    one = lambda sql: bool(c.execute(sql, (uid, food_id)).fetchone())  # noqa: E731
    row = c.execute("SELECT deleted FROM foods WHERE id=?", (food_id,)).fetchone()
    return {"food_id": food_id, "favorite": one("SELECT 1 FROM favorites WHERE user_id=? AND food_id=?"),
            "tags": [r["meal"] for r in c.execute("SELECT meal FROM favorite_tags WHERE user_id=? AND food_id=?", (uid, food_id))],
            "hidden": one("SELECT 1 FROM hidden_foods WHERE user_id=? AND food_id=?"),
            "deleted_for_me": one("SELECT 1 FROM deleted_foods WHERE user_id=? AND food_id=?"),
            "deleted": bool(row and row["deleted"])}


def put_food_lists(c, uid: int, p: dict) -> None:
    fid = p["food_id"]
    for table, on in (("favorites", p.get("favorite")), ("hidden_foods", p.get("hidden")), ("deleted_foods", p.get("deleted_for_me"))):
        c.execute(f"DELETE FROM {table} WHERE user_id=? AND food_id=?", (uid, fid))
        if on:
            c.execute(f"INSERT INTO {table}(user_id, food_id) VALUES(?,?)", (uid, fid))
    c.execute("DELETE FROM favorite_tags WHERE user_id=? AND food_id=?", (uid, fid))
    c.executemany("INSERT INTO favorite_tags(user_id, food_id, meal) VALUES(?,?,?)", [(uid, fid, m) for m in p.get("tags") or [] if m in MEALS])
    if not p.get("deleted"):
        c.execute("UPDATE foods SET deleted=0 WHERE id=?", (fid,))


@router.post("/undo")
def undo(user: CurrentUser, body: dict = Body(...)):
    """Undo one delete by its token (from DELETE /api/entries/{id}, /api/entry-groups/{id}, /api/foods/{id} or POST
    /api/saved/favorites/{id}/remove). A token works once, for its own user, within UNDO_KEEP_HOURS."""
    token = body.get("token")
    if not isinstance(token, str) or not token:
        raise bad("token is required")
    uid = user["id"]
    with db.conn() as c:
        row = c.execute("SELECT * FROM undo_stash WHERE token=? AND user_id=?", (token, uid)).fetchone()
        if not row or row["kind"] not in UNDO_KINDS:
            raise HTTPException(404, "This can no longer be undone.")
        c.execute("DELETE FROM undo_stash WHERE token=?", (token,))
        p = json.loads(row["payload"])
        if row["kind"] == "entries":
            return {"undone": "entries", "restored": put_entries(c, uid, p)}
        if row["kind"] == "logged":
            return {"undone": "logged", "removed": unlog(c, uid, p)}
        put_food_lists(c, uid, p)
        return {"undone": "food", "food_id": p["food_id"]}


# ---------- recipe logs on Today ----------
# Logging a recipe writes one entry per ingredient, so totals, micronutrients and history stay exact, plus one entry_groups
# row that links them (entries.group_id): the recipe's name, the portion logged (amount and a unit of the recipe's portions,
# kept as a snapshot so the group can be rescaled after the recipe changes or is deleted) and its share of the whole recipe.
# /api/day shows each group as one item. Entries logged from a recipe before groups existed have no link and stay separate.

def drop_empty_group(c, gid) -> None:
    if gid is not None and not c.execute("SELECT 1 FROM entries WHERE group_id=? LIMIT 1", (gid,)).fetchone():
        c.execute("DELETE FROM entry_groups WHERE id=?", (gid,))


def new_group(c, uid: int, day: str, meal, meal_id, name: str, amount: float, unit: str, frac: float, plist: list) -> int:
    return c.execute("INSERT INTO entry_groups(user_id, day, meal, meal_id, name, amount, unit, fraction, portions) VALUES(?,?,?,?,?,?,?,?,?)",
                     (uid, day, meal, meal_id, name, amount, unit, frac, json.dumps(plist))).lastrowid


def group_portions(row) -> list:
    try:
        v = json.loads(row["portions"] or "[]")
    except ValueError:
        v = []
    return v if isinstance(v, list) and v else portions(1, None)


def day_entry(r) -> dict:
    return {**entry_dict(r), "kind": "food", "source": r["source"]}


def group_item(g, parts: list) -> dict:
    """One recipe log as an entry-like item with the summed nutrients of its ingredient rows (parts). A micronutrient is
    null when no part knows it. id is null so it is never mistaken for an entry id; group_id names it."""
    out = {"kind": "recipe", "id": None, "group_id": g["id"], "meal_id": g["meal_id"], "day": g["day"], "meal": g["meal"],
           "name": g["name"], "brand": None, "food_id": None, "source": None, "amount": g["amount"], "unit": g["unit"],
           "fraction": g["fraction"], "servings": None, "portions": group_portions(g), "parts": parts}
    for k in MACROS:
        out[k] = r2(sum(p[k] or 0 for p in parts))
    out["kcal_estimated"] = any(p["kcal_estimated"] for p in parts)
    for k in MICROS:
        known = [p[k] for p in parts if p[k] is not None]
        out[k] = r2(sum(known)) if known else None
    return out


def day_items(c, uid: int, rows) -> list:
    """A day's entries as Today lists them: plain entries, and one item per recipe log in the place of its first ingredient."""
    gids = sorted({r["group_id"] for r in rows if r["group_id"] is not None})
    groups = {}
    if gids:
        marks = ",".join("?" * len(gids))
        groups = {g["id"]: g for g in c.execute(f"SELECT * FROM entry_groups WHERE user_id=? AND id IN ({marks})", (uid, *gids))}
    order, parts = [], {}
    for r in rows:
        g = groups.get(r["group_id"])
        if g is None:
            order.append(day_entry(r))
            continue
        if g["id"] not in parts:
            parts[g["id"]] = []
            order.append(g)
        parts[g["id"]].append(day_entry(r))
    return [x if isinstance(x, dict) else group_item(x, parts[x["id"]]) for x in order]


def own_group(c, uid: int, gid: int):
    row = c.execute("SELECT * FROM entry_groups WHERE id=? AND user_id=?", (gid, uid)).fetchone()
    if not row:
        raise HTTPException(404, "Recipe log not found")
    return row


def group_out(c, uid: int, gid: int) -> dict:
    g = own_group(c, uid, gid)
    rows = c.execute("SELECT e.*, f.source AS source FROM entries e LEFT JOIN foods f ON f.id=e.food_id "
                     "WHERE e.user_id=? AND e.group_id=? ORDER BY e.id", (uid, gid)).fetchall()
    if not rows:
        raise HTTPException(404, "Recipe log not found")
    return group_item(g, [part_weight(c, uid, day_entry(r)) for r in rows])


def part_weight(c, uid: int, part: dict) -> dict:
    """One ingredient of a recipe log with the Estimated Weight fields of a recipe row (issue #45 step 8): estimated,
    estimate_source, weight_source, weight_note and weight_grams, worked out from its food now. Unchanged when the food is gone."""
    part.update(estimated=False, estimate_source=None, weight_source=None, weight_note=None, weight_grams=None)
    row = c.execute("SELECT * FROM foods WHERE id=?", (part["food_id"],)).fetchone() if part["food_id"] is not None else None
    if row is None:
        return part
    food = with_units(c, uid, food_dict(row))
    try:
        est = units.servings_for(food, part["amount"], part["unit"])["estimated"]
    except ValueError:
        return part
    wsrc, wnote = units.weight_info(food, part["unit"])
    part.update(estimated=est, estimate_source=estimate_word(units.estimate_source(food, part["unit"])) if est else None,
                weight_source=wsrc, weight_note=wnote,
                weight_grams=units.line_grams(food, part["amount"], part["unit"]) if est or wsrc else None)
    return part


def portion_body(g, body: dict) -> tuple[float, str, float]:
    """amount and unit (one of the group's portions) of a PATCH or copy body: (amount, unit, share of the whole recipe)."""
    plist = group_portions(g)
    unit = body.get("unit", g["unit"])
    frac = recipe_fraction({"portions": plist}, body.get("amount", g["amount"]), unit)
    return float(body.get("amount", g["amount"])), unit, frac


def scaled_nutrients(c, row, k: float) -> dict:
    """An ingredient row at k times its amount: worked out again from its food like PATCH /api/entries, or the snapshot scaled
    when the food row is gone or its unit can no longer be reached."""
    amount = round(row["amount"] * k, 4)
    food = c.execute("SELECT * FROM foods WHERE id=?", (row["food_id"],)).fetchone() if row["food_id"] is not None else None
    if food is not None:
        try:
            m = macros(food_dict(food), amount, row["unit"])
            m.pop("estimated")
            return {"amount": amount, **m}
        except ValueError:
            pass
    return {"amount": amount, "servings": round(row["servings"] * k, 4),
            "kcal_estimated": row["kcal_estimated"],
            **{key: None if row[key] is None else r2(row[key] * k) for key in (*MACROS, *MICROS)}}


@router.get("/entry-groups/{group_id}")
def get_group(group_id: int, user: CurrentUser):
    with db.conn() as c:
        return group_out(c, user["id"], group_id)


@router.patch("/entry-groups/{group_id}")
def patch_group(group_id: int, user: CurrentUser, body: dict = Body(...)):
    """Change how much of the recipe was logged (amount and unit of its portions; every ingredient row is rescaled by the same
    factor) and or the meal (the whole group moves)."""
    if not {"amount", "unit", "meal"} & body.keys():
        raise bad("Nothing to update: send amount, unit or meal")
    meal = pick(body["meal"], MEALS, "meal", nullable=True) if "meal" in body else None
    uid = user["id"]
    with db.conn() as c:
        g = own_group(c, uid, group_id)
        if {"amount", "unit"} & body.keys():
            amount, unit, frac = portion_body(g, body)
            k = frac / g["fraction"] if g["fraction"] else 1.0
            for row in c.execute("SELECT * FROM entries WHERE user_id=? AND group_id=?", (uid, group_id)).fetchall():
                sets = scaled_nutrients(c, row, k)
                c.execute(f"UPDATE entries SET {', '.join(key + '=?' for key in sets)} WHERE id=?", [*sets.values(), row["id"]])
            c.execute("UPDATE entry_groups SET amount=?, unit=?, fraction=? WHERE id=?", (amount, unit, frac, group_id))
        if "meal" in body:
            c.execute("UPDATE entry_groups SET meal=? WHERE id=?", (meal, group_id))
            c.execute("UPDATE entries SET meal=? WHERE user_id=? AND group_id=?", (meal, uid, group_id))
        return group_out(c, uid, group_id)


@router.delete("/entry-groups/{group_id}")
def delete_group(group_id: int, user: CurrentUser):
    """Remove a recipe log: every ingredient row of it. The answer's undo token puts it all back (POST /api/undo)."""
    uid = user["id"]
    with db.conn() as c:
        g = own_group(c, uid, group_id)
        rows = c.execute("SELECT * FROM entries WHERE user_id=? AND group_id=? ORDER BY id", (uid, group_id)).fetchall()
        c.execute("DELETE FROM entries WHERE user_id=? AND group_id=?", (uid, group_id))
        c.execute("DELETE FROM entry_groups WHERE id=?", (group_id,))
        token = stash(c, uid, "entries", {"entries": [dict(r) for r in rows], "groups": [dict(g)]})
    return {"deleted": group_id, "undo": token}


@router.post("/entry-groups/{group_id}/copy")
def copy_group(group_id: int, user: CurrentUser, body: dict | None = Body(None)):
    """Log a recipe log again (Yesterday on Add) as one new group: the same ingredient rows, on day and meal, optionally at
    another amount and unit of its portions. Counts as a log of the recipe when it still exists, like POST /api/meals/{id}/log."""
    body = body or {}
    day = day_str(body.get("day"))
    uid = user["id"]
    with db.conn() as c:
        g = own_group(c, uid, group_id)
        meal = pick(body["meal"], MEALS, "meal", nullable=True) if "meal" in body else g["meal"]
        gid = copy_group_rows(c, uid, g, day, meal, body)
        if gid is None:
            raise bad("Nothing in this recipe log can be logged again.")
        return group_out(c, uid, gid)


def copy_group_rows(c, uid: int, g, day: str, meal, body: dict | None = None) -> int | None:
    """Log recipe log g again on day and meal as one new group (at body's amount and unit of its portions, else its own).
    Returns the new group id, or None when no ingredient could be logged (nothing is left behind then)."""
    amount, unit, frac = portion_body(g, body or {})
    k = frac / g["fraction"] if g["fraction"] else 1.0
    rows = c.execute("SELECT * FROM entries WHERE user_id=? AND group_id=? AND food_id IS NOT NULL ORDER BY id", (uid, g["id"])).fetchall()
    # an ingredient of someone else's shared recipe comes back for me only (see log_entry)
    revive = not c.execute("SELECT 1 FROM meals WHERE id=? AND user_id<>?", (g["meal_id"], uid)).fetchone()
    gid = new_group(c, uid, day, meal, g["meal_id"], g["name"], amount, unit, frac, group_portions(g))
    for row in rows:
        try:
            log_entry(c, uid, need_food(c, row["food_id"], uid), round(row["amount"] * k, 4), row["unit"], day, meal, gid, revive)
        except (ValueError, HTTPException):
            continue  # a food whose unit can no longer be reached is left out
    if not c.execute("SELECT 1 FROM entries WHERE group_id=?", (gid,)).fetchone():
        c.execute("DELETE FROM entry_groups WHERE id=?", (gid,))
        return None
    if meal and g["meal_id"] is not None:
        count_log(c, uid, g["meal_id"], meal)
    return gid


@router.post("/entries/copy-meal")
def copy_meal(user: CurrentUser, body: dict = Body(...)):
    """Log All (v91) and Copy (v106): every entry of one meal of from_day (default the day before day) logged again on day, to the
    same meal unless to_meal is given. meal null means the entries with no meal. all true copies the whole of from_day instead,
    each entry to its own meal (meal and to_meal are ignored). Single foods are logged at their own amount and unit (like POST
    /api/entries), recipe logs again as one group each (like POST /api/entry-groups/{id}/copy), an entry with no food (Quick
    Calories, or a food that was purged) as a copy of itself. Foods that are deleted or hidden are left out. Answers what was made,
    so the client can offer Undo by deleting it (POST /api/entries/delete)."""
    day = day_str(body.get("day"))
    src = day_str(body.get("from_day")) if body.get("from_day") else (date.fromisoformat(day) - timedelta(days=1)).isoformat()
    whole = body.get("all") is True
    meal = None if whole else pick(body.get("meal"), MEALS, "meal", nullable=True)
    to = None if whole else pick(body["to_meal"], MEALS, "to_meal", nullable=True) if "to_meal" in body else meal
    uid = user["id"]
    entries, groups = [], []
    with db.conn() as c:
        if whole:
            rows = c.execute("SELECT * FROM entries WHERE user_id=? AND day=? ORDER BY id", (uid, src)).fetchall()
        else:
            rows = c.execute("SELECT * FROM entries WHERE user_id=? AND day=? AND meal IS ? ORDER BY id", (uid, src, meal)).fetchall()
        seen = set()
        for r in rows:
            dest = r["meal"] if whole else to
            gid = r["group_id"]
            if gid is not None:
                if gid in seen:
                    continue
                seen.add(gid)
                g = c.execute("SELECT * FROM entry_groups WHERE id=? AND user_id=?", (gid, uid)).fetchone()
                if g is None:
                    continue
                new = copy_group_rows(c, uid, g, day, dest)
                if new is not None:
                    groups.append(new)
                continue
            if r["food_id"] is None:  # Quick Calories or a purged food: the row as it was
                keep = {k: r[k] for k in r.keys() if k not in ("id", "created_at", "group_id")}
                entries.append(put_row(c, "entries", {**keep, "day": day, "meal": dest}))
                continue
            if not c.execute(f"SELECT 1 FROM foods f WHERE f.id=? AND {VISIBLE} AND f.id NOT IN "
                             "(SELECT food_id FROM hidden_foods WHERE user_id=?)", (r["food_id"], uid, uid)).fetchone():
                continue  # a deleted or hidden food stays out, as on Yesterday
            try:
                f = need_food(c, r["food_id"], uid)
                amount, unit = check_amount_unit(f, r["amount"], r["unit"] or "")
            except (ValueError, HTTPException):
                continue
            entries.append(log_entry(c, uid, f, amount, unit, day, dest)["id"])
        if not entries and not groups:
            raise bad("Nothing from that day can be logged again." if whole else "Nothing from that meal can be logged again.")
        kcal = c.execute(f"SELECT COALESCE(SUM(kcal),0) AS k FROM entries WHERE user_id=? AND (id IN ({','.join('?' * len(entries)) or 'NULL'}) "
                         f"OR group_id IN ({','.join('?' * len(groups)) or 'NULL'}))", (uid, *entries, *groups)).fetchone()["k"]
    return {"day": day, "meal": to, "entries": entries, "groups": groups, "count": len(entries) + len(groups), "kcal": r1(kcal)}


@router.post("/entries/delete")
def delete_entries(user: CurrentUser, body: dict = Body(...)):
    """Undo of Log All and Copy (v106): remove my entries (ids) and recipe logs (group_ids) in one transaction. Ids that are not
    mine or are gone are skipped. Answers how many rows went."""
    ids, gids = body.get("ids") or [], body.get("group_ids") or []
    if not isinstance(ids, list) or not isinstance(gids, list):
        raise bad("ids and group_ids must be lists")
    ids = sorted({whole_id(i, "ids") for i in ids})
    gids = sorted({whole_id(i, "group_ids") for i in gids})
    with db.conn() as c:
        return {"deleted": delete_rows(c, user["id"], ids, gids)}


def delete_rows(c, uid: int, ids, gids) -> int:
    """Remove my entries (ids) and recipe logs (group_ids); others' rows and rows already gone are skipped. Returns rows removed."""
    n = 0
    if ids:
        marks = ",".join("?" * len(ids))
        touched = {r["group_id"] for r in c.execute(f"SELECT group_id FROM entries WHERE user_id=? AND id IN ({marks})", (uid, *ids))}
        n += c.execute(f"DELETE FROM entries WHERE user_id=? AND id IN ({marks})", (uid, *ids)).rowcount
        for g in touched:
            drop_empty_group(c, g)
    if gids:
        marks = ",".join("?" * len(gids))
        n += c.execute(f"DELETE FROM entries WHERE user_id=? AND group_id IN ({marks})", (uid, *gids)).rowcount
        c.execute(f"DELETE FROM entry_groups WHERE user_id=? AND id IN ({marks})", (uid, *gids))
    return n


# ---------- Log All from Describe (v108) ----------
# POST /api/entries/batch logs several foods and recipes in one transaction (all or nothing) and answers one undo token. Undo of
# a log (kind "logged") removes what the batch made, and hides a food the batch created when nothing else uses it.

BATCH_MAX = 50
BATCH_KEYS = {"food_id", "food", "meal_id", "amount", "unit", "meal", "key"}
KEY_MAX = 200


def batch_item(c, user: dict, it, day: str, meal, made: dict) -> None:
    """Log one batch item into made (entries, groups, foods, remember). Raises 400 on a bad item."""
    uid = user["id"]
    if not isinstance(it, dict) or set(it) - BATCH_KEYS:
        raise bad("must be an object with food_id, food or meal_id, amount and unit")
    kinds = [k for k in ("food_id", "food", "meal_id") if it.get(k) is not None]
    if len(kinds) != 1:
        raise bad("give exactly one of food_id, food or meal_id")
    m = pick(it["meal"], MEALS, "meal", nullable=True) if "meal" in it else meal
    if kinds[0] == "meal_id":
        row = visible_meal(c, uid, whole_id(it["meal_id"], "meal_id"))
        portion = {k: it[k] for k in ("amount", "unit") if k in it}
        made["groups"].append(log_recipe(c, user, row, day, m, portion)[0])
        return
    if kinds[0] == "food":
        if not isinstance(it["food"], dict):
            raise bad("food must be an object")
        food = save_food(c, {**normalize_food(it["food"], ("ai", "custom")), "source_id": None})
        c.execute("UPDATE foods SET created_by=? WHERE id=? AND created_by IS NULL", (uid, food["id"]))
        made["foods"].append(food["id"])
    else:
        food = need_food(c, whole_id(it["food_id"], "food_id"), uid)
    if "amount" not in it and "unit" not in it:
        amount, unit = last_pick(c, uid, food)
    else:
        amount, unit = check_amount_unit(food, it.get("amount"), it.get("unit"))
    made["entries"].append(log_entry(c, uid, food, amount, unit, day, m)["id"])
    key = it.get("key")
    if key is not None:
        if not isinstance(key, str) or len(key) > KEY_MAX:
            raise bad(f"key must be text of at most {KEY_MAX} characters")
        made["remember"].append((key, food["id"]))


@router.post("/entries/batch")
def batch_entries(user: CurrentUser, body: dict = Body(...)):
    """{day?, meal?, items: [{food_id | food (a new Claude or custom food) | meal_id, amount, unit, meal?, key?}] (1..50)} logs every
    item on day in one transaction: a food at its amount and unit (none: the last amount, like POST /api/entries), a recipe as one
    recipe log of that portion (like POST /api/meals/{id}/log). key (Describe) remembers the food for that description. Answers
    {day, entries, groups, foods, count, kcal, undo}; POST /api/undo with the token removes all of it."""
    day = day_str(body.get("day"))
    meal = pick(body.get("meal"), MEALS, "meal", nullable=True)
    items = body.get("items")
    if not isinstance(items, list) or not items:
        raise bad("items must be a non-empty list")
    if len(items) > BATCH_MAX:
        raise bad(f"Log at most {BATCH_MAX} items at a time")
    uid = user["id"]
    made: dict = {"entries": [], "groups": [], "foods": [], "remember": []}
    with db.conn() as c:
        for i, it in enumerate(items, 1):
            try:
                batch_item(c, user, it, day, meal, made)
            except HTTPException as e:  # nothing is kept: the connection closes without a commit
                raise HTTPException(e.status_code, f"item {i}: {e.detail}")
        if made["remember"]:
            from . import describe  # the Describe memory lives with Describe
            for key, fid in made["remember"]:
                describe.remember(c, uid, key, fid)
        ids, gids = made["entries"], made["groups"]
        kcal = c.execute(f"SELECT COALESCE(SUM(kcal),0) AS k FROM entries WHERE user_id=? AND (id IN ({','.join('?' * len(ids)) or 'NULL'}) "
                         f"OR group_id IN ({','.join('?' * len(gids)) or 'NULL'}))", (uid, *ids, *gids)).fetchone()["k"]
        token = stash(c, uid, "logged", {"ids": ids, "group_ids": gids, "foods": made["foods"]})
    return {"day": day, "entries": ids, "groups": gids, "foods": made["foods"], "count": len(ids) + len(gids), "kcal": r1(kcal), "undo": token}


def unlog(c, uid: int, p: dict) -> int:
    """Undo of a batch log: its entries and recipe logs go, and a food it created is hidden when nothing else uses it."""
    n = delete_rows(c, uid, [i for i in p.get("ids") or [] if isinstance(i, int)], [i for i in p.get("group_ids") or [] if isinstance(i, int)])
    for fid in p.get("foods") or []:
        c.execute(f"UPDATE foods SET deleted=1 WHERE id=? AND created_by=? AND NOT {IN_USE.replace('f.id', 'foods.id')} "
                  "AND id NOT IN (SELECT food_id FROM favorites)", (fid, uid))
    return n


# ---------- goals, settings and the day view ----------

def read_goals(c, uid: int) -> dict:
    row = c.execute("SELECT kcal, carb_pct, protein_pct, fat_pct FROM goals WHERE user_id=?", (uid,)).fetchone()
    return tidy(dict(row)) if row else dict(DEFAULT_GOALS)


def tidy(d: dict) -> dict:
    """Show whole-valued floats as ints (3000.0 becomes 3000)."""
    return {k: int(v) if isinstance(v, float) and v.is_integer() else v for k, v in d.items()}


@router.get("/goals")
def get_goals(user: CurrentUser):
    with db.conn() as c:
        return read_goals(c, user["id"])


@router.put("/goals")
def put_goals(user: CurrentUser, body: dict = Body(...)):
    g = {"kcal": number(body.get("kcal"), "kcal", positive=True)}
    for key in ("carb_pct", "protein_pct", "fat_pct"):
        g[key] = number(body.get(key), key)
    total = g["carb_pct"] + g["protein_pct"] + g["fat_pct"]
    if abs(total - 100) > 0.01:
        raise bad(f"carb_pct, protein_pct and fat_pct must total 100 (they total {total:g})")
    with db.conn() as c:
        c.execute("INSERT INTO goals(user_id,kcal,carb_pct,protein_pct,fat_pct) VALUES(?,?,?,?,?) "
                  "ON CONFLICT(user_id) DO UPDATE SET kcal=excluded.kcal, carb_pct=excluded.carb_pct, "
                  "protein_pct=excluded.protein_pct, fat_pct=excluded.fat_pct",
                  (user["id"], g["kcal"], g["carb_pct"], g["protein_pct"], g["fat_pct"]))
        return read_goals(c, user["id"])


AMOUNT_FORMATS = ("fraction", "decimal")


def read_settings(c, uid: int) -> dict:
    row = c.execute("SELECT start_screen, default_meal, use_last, amount_format, full_claude, container_g FROM settings WHERE user_id=?",
                    (uid,)).fetchone()
    if not row:
        return {"start_screen": "today", "default_meal": None, "use_last": True, "amount_format": "fraction",
                "full_claude": False, "container_g": None}
    return {"start_screen": row["start_screen"], "default_meal": row["default_meal"], "use_last": bool(row["use_last"]),
            "amount_format": row["amount_format"], "full_claude": bool(row["full_claude"]), "container_g": row["container_g"]}


CONTAINER_MAX = 100_000  # grams; the empty pot Weigh It remembers (issue #77), not a setting on any screen


def full_claude_on(uid: int) -> bool:
    """Full Claude Use (settings.full_claude, per user, off by default): Claude runs automatically where it helps."""
    with db.conn() as c:
        return read_settings(c, uid)["full_claude"]


@router.get("/settings")
def get_settings(user: CurrentUser):
    with db.conn() as c:
        return read_settings(c, user["id"])


@router.put("/settings")
def put_settings(user: CurrentUser, body: dict = Body(...)):
    with db.conn() as c:
        s = read_settings(c, user["id"])
        if "start_screen" in body:
            s["start_screen"] = pick(body["start_screen"], SCREENS, "start_screen")
        if "default_meal" in body:
            s["default_meal"] = pick(body["default_meal"], MEALS, "default_meal", nullable=True)
        for key in ("use_last", "full_claude"):
            if key in body:
                if not isinstance(body[key], bool):
                    raise bad(f"{key} must be true or false")
                s[key] = body[key]
        if "amount_format" in body:
            s["amount_format"] = pick(body["amount_format"], AMOUNT_FORMATS, "amount_format")
        if "container_g" in body:  # null forgets it; 0 is a valid empty weight (a tared scale)
            g = body["container_g"]
            if g is not None:
                g = number(g, "container_g")
                if g > CONTAINER_MAX:
                    raise bad(f"container_g must be {CONTAINER_MAX} or less")
            s["container_g"] = g
        c.execute("INSERT INTO settings(user_id,start_screen,default_meal,use_last,amount_format,full_claude) VALUES(?,?,?,?,?,?) "
                  "ON CONFLICT(user_id) DO UPDATE SET start_screen=excluded.start_screen, "
                  "default_meal=excluded.default_meal, use_last=excluded.use_last, "
                  "amount_format=excluded.amount_format, full_claude=excluded.full_claude",
                  (user["id"], s["start_screen"], s["default_meal"], int(s["use_last"]), s["amount_format"],
                   int(s["full_claude"])))
        if "container_g" in body:
            c.execute("UPDATE settings SET container_g=? WHERE user_id=?", (s["container_g"], user["id"]))
        return s


# ---------- display settings and micronutrient targets ----------

def read_display(c, uid: int) -> dict:
    row = c.execute(f"SELECT {', '.join(DISPLAY_FLAGS)}, micros_hidden, today_view, search_source, recipe_owner, refresh_mode, refresh_mode_set FROM settings WHERE user_id=?",
                    (uid,)).fetchone()
    out = {k: bool(row[k]) if row else bool(v) for k, v in DISPLAY_FLAGS.items()}
    hidden = set((row["micros_hidden"] if row else "").split(","))
    out["micros_shown"] = [k for k in MICROS if k not in hidden]
    out["today_view"] = row["today_view"] if row and row["today_view"] in TODAY_VIEWS else "list"
    out["search_source"] = row["search_source"] if row and row["search_source"] in START_SOURCES else "all"
    out["recipe_owner"] = row["recipe_owner"] if row and row["recipe_owner"] in RECIPE_OWNERS else "mine"
    out["refresh_mode"] = row["refresh_mode"] if row and row["refresh_mode"] in REFRESH_MODES else "search"
    # refresh_mode_set: the user picked it (so an explicit Search Only holds under Full Claude Use); a stored search_claude always counts as picked
    out["refresh_mode_set"] = bool(row and (row["refresh_mode_set"] or out["refresh_mode"] == "search_claude"))
    return out


@router.get("/settings/display")
def get_display(user: CurrentUser):
    with db.conn() as c:
        return read_display(c, user["id"])


@router.put("/settings/display")
def put_display(user: CurrentUser, body: dict = Body(...)):
    """Per user show/hide switches. Send any subset; micros_shown is the list of nutrients to show."""
    if not (set(DISPLAY_FLAGS) | set(LEGACY_DISPLAY) | {"micros_shown", "today_view", "search_source", "recipe_owner", "refresh_mode"}) & body.keys():
        raise bad("Nothing to update: send " + ", ".join(DISPLAY_FLAGS) + ", micros_shown, today_view, search_source, recipe_owner or refresh_mode")
    with db.conn() as c:
        d = read_display(c, user["id"])
        for key in DISPLAY_FLAGS:
            if key in body:
                if not isinstance(body[key], bool):
                    raise bad(f"{key} must be true or false")
                d[key] = body[key]
        if "micros_shown" in body:
            shown = body["micros_shown"]
            if not isinstance(shown, list) or any(k not in MICROS for k in shown):
                raise bad("micros_shown must be a list of " + ", ".join(MICROS))
            d["micros_shown"] = [k for k in MICROS if k in shown]
        if "today_view" in body:
            if body["today_view"] not in TODAY_VIEWS:  # also rejects non-strings and unhashable values
                raise bad("today_view must be " + " or ".join(TODAY_VIEWS))
            d["today_view"] = body["today_view"]
        if "search_source" in body:
            if body["search_source"] not in START_SOURCES:
                raise bad("search_source must be " + ", ".join(START_SOURCES))
            d["search_source"] = body["search_source"]
        if "recipe_owner" in body:
            if body["recipe_owner"] not in RECIPE_OWNERS:
                raise bad("recipe_owner must be one of " + ", ".join(RECIPE_OWNERS[:-1]) + " or " + RECIPE_OWNERS[-1])
            d["recipe_owner"] = body["recipe_owner"]
        if "refresh_mode" in body:
            if body["refresh_mode"] not in REFRESH_MODES:
                raise bad("refresh_mode must be " + " or ".join(REFRESH_MODES))
            d["refresh_mode"] = body["refresh_mode"]
            d["refresh_mode_set"] = True
        cols = [*DISPLAY_FLAGS, "micros_hidden", "today_view", "search_source", "recipe_owner", "refresh_mode", "refresh_mode_set"]
        vals = [int(d[k]) for k in DISPLAY_FLAGS] + [",".join(k for k in MICROS if k not in d["micros_shown"]), d["today_view"],
                                                     d["search_source"], d["recipe_owner"], d["refresh_mode"], int(d["refresh_mode_set"])]
        c.execute("INSERT OR IGNORE INTO settings(user_id) VALUES(?)", (user["id"],))
        c.execute(f"UPDATE settings SET {', '.join(k + '=?' for k in cols)} WHERE user_id=?", [*vals, user["id"]])
        return read_display(c, user["id"])


def micro_targets(c, uid: int) -> dict:
    saved = {r["nutrient"]: r["target"] for r in c.execute("SELECT nutrient, target FROM micro_targets WHERE user_id=?", (uid,))}
    return {k: saved.get(k, MICRO_INFO[k][2]) for k in MICROS}


def micro_list(c, uid: int) -> dict:
    t = micro_targets(c, uid)
    return {"micros": [tidy({"key": k, "label": lbl, "unit": unit, "kind": kind, "default": d, "target": t[k]})
                       for k, (lbl, unit, d, kind) in MICRO_INFO.items()]}


@router.get("/goals/micros")
def get_micro_goals(user: CurrentUser):
    with db.conn() as c:
        return micro_list(c, user["id"])


@router.put("/goals/micros")
def put_micro_goals(user: CurrentUser, body: dict = Body(...)):
    """{"targets": {nutrient: daily amount}} for any subset of the nutrients. Kinds are fixed."""
    targets = body.get("targets")
    if not isinstance(targets, dict) or not targets:
        raise bad("targets must be an object of nutrient: daily amount")
    clean = {}
    for k, v in targets.items():
        if k not in MICRO_INFO:
            raise bad(f"Unknown nutrient {k}. Use one of {', '.join(MICROS)}")
        clean[k] = number(v, k, positive=True)
        if clean[k] > 100000:
            raise bad(f"{k} must be at most 100000")
    with db.conn() as c:
        c.executemany("INSERT INTO micro_targets(user_id, nutrient, target) VALUES(?,?,?) "
                      "ON CONFLICT(user_id, nutrient) DO UPDATE SET target=excluded.target",
                      [(user["id"], k, v) for k, v in clean.items()])
        return micro_list(c, user["id"])


def day_micros(rows, targets: dict) -> dict:
    """Per nutrient: total of the entries that have data, how many entries had data out of all, target and kind."""
    out = {}
    for k in MICROS:
        known = [r[k] for r in rows if r[k] is not None]
        total, target = sum(known), targets[k]
        out[k] = {"total": r1(total) if known else None, "known": len(known), "count": len(rows),
                  "target": int(target) if float(target).is_integer() else target, "kind": MICRO_INFO[k][3], "unit": MICRO_INFO[k][1],
                  "percent": math.floor(100 * total / target + 0.5) if known and target else 0}
    return out


@router.get("/day")
def get_day(user: CurrentUser, day: str | None = None):
    day = day_str(day)
    with db.conn() as c:
        rows = c.execute("SELECT e.*, f.source AS source FROM entries e LEFT JOIN foods f ON f.id=e.food_id "
                         "WHERE e.user_id=? AND e.day=? ORDER BY e.id", (user["id"], day)).fetchall()
        goals = read_goals(c, user["id"])
        goals_set = c.execute("SELECT 1 FROM goals WHERE user_id=?", (user["id"],)).fetchone() is not None
        mtargets = micro_targets(c, user["id"])
        items = day_items(c, user["id"], rows)  # totals and micros below still count every ingredient row once, as before
    flat = [entry_dict(r) for r in rows]  # kcal as Today shows it (estimated where the source had none)
    sums = {k: sum(r[k] or 0 for r in flat) for k in (*MACROS, "fiber")}
    targets = {"kcal": float(goals["kcal"])}
    for key, (pct, kcal_g) in GOAL_KEYS.items():
        targets[key] = goals["kcal"] * goals[pct] / 100 / kcal_g
    return {"day": day, "entries": items,
            "totals": {k: r1(v) for k, v in sums.items()},
            "targets": {k: r1(v) for k, v in targets.items()},
            "percent": {k: math.floor(100 * sums[k] / targets[k] + 0.5) if targets[k] else 0 for k in MACROS},
            "remaining": {k: r1(targets[k] - sums[k]) for k in MACROS},
            "micros": day_micros(rows, mtargets),
            "goals_set": goals_set}  # false until the user saves goals once: Today then shows the default goal with a Change link


DAYS_MAX = 62  # GET /api/days answers at most this many days


@router.get("/days")
def get_days(user: CurrentUser, start: str = "", end: str = ""):
    """The calendar and the week strip (v106): per day totals of start..end (inclusive, at most DAYS_MAX days) with one SELECT,
    summed through entry_dict like /api/day so every number equals Today's. Days with nothing logged are left out. Targets are
    today's goals (goals have no history), percent rounds like /api/day. entries counts items as Today lists them."""
    if not start or not end:
        raise bad("start and end are required")
    start, end = day_str(start), day_str(end)
    span = (date.fromisoformat(end) - date.fromisoformat(start)).days + 1
    if span < 1:
        raise bad("end must not be before start")
    if span > DAYS_MAX:
        raise bad(f"At most {DAYS_MAX} days at a time")
    with db.conn() as c:
        rows = c.execute("SELECT e.*, f.source AS source FROM entries e LEFT JOIN foods f ON f.id=e.food_id "
                         "WHERE e.user_id=? AND e.day BETWEEN ? AND ? ORDER BY e.id", (user["id"], start, end)).fetchall()
        goals = read_goals(c, user["id"])
    targets = {"kcal": float(goals["kcal"])}
    for key, (pct, kcal_g) in GOAL_KEYS.items():
        targets[key] = goals["kcal"] * goals[pct] / 100 / kcal_g
    sums: dict = {}
    for r in rows:
        e = entry_dict(r)
        d = sums.setdefault(e["day"], {**{k: 0.0 for k in MACROS}, "_items": set()})
        for k in MACROS:
            d[k] += e[k] or 0
        d["_items"].add(("g", r["group_id"]) if r["group_id"] is not None else ("e", r["id"]))
    days = {}
    for day in sorted(sums):
        d = sums[day]
        days[day] = {**{k: r1(d[k]) for k in MACROS}, "entries": len(d["_items"]),
                     "percent": {k: math.floor(100 * d[k] / targets[k] + 0.5) if targets[k] else 0 for k in MACROS}}
    return {"start": start, "end": end, "targets": {k: r1(v) for k, v in targets.items()}, "days": days}


# ---------- quick lists and favorites ----------

def quick_item(food: dict, amount: float, unit: str, meal: str | None = None) -> dict:
    try:
        m = macros(food, amount, unit)
    except ValueError:  # stored unit no longer reachable: fall back to the label serving
        amount, unit = units.default_pick(food)
        m = macros(food, amount, unit)
    return {"food": food, "amount": amount, "unit": unit, "servings": m["servings"],
            "kcal": m["kcal"], "protein": m["protein"], "meal": meal}


LAST_MEAL = "(SELECT e.meal FROM entries e WHERE e.user_id=lu.user_id AND e.food_id=f.id ORDER BY e.id DESC LIMIT 1) AS last_meal"


def items_from_rows(rows) -> dict:
    """Rows are foods joined with lu_amount, lu_unit and last_meal (null amount means never logged: use the label default).
    meal is the meal of the user's most recent entry of that food."""
    items = []
    for r in rows:
        food = food_dict(r)
        base_amount, base_unit = units.default_pick(food)  # the package's own serving until the food is logged
        amount = r["lu_amount"] if r["lu_amount"] is not None else base_amount
        unit = r["lu_unit"] if r["lu_amount"] is not None and r["lu_unit"] is not None else base_unit  # a blank unit is a real last unit
        items.append(quick_item(food, amount, unit, r["last_meal"]))
    return {"items": items}


@router.get("/quick/favorites")
def quick_favorites(user: CurrentUser):
    with db.conn() as c:
        rows = c.execute(
            "SELECT f.*, lu.amount AS lu_amount, lu.unit AS lu_unit, " + LAST_MEAL.replace("lu.user_id", "v.user_id") +
            " FROM favorites v JOIN foods f ON f.id=v.food_id "
            f"LEFT JOIN last_used lu ON lu.food_id=f.id AND lu.user_id=v.user_id WHERE v.user_id=? AND {VISIBLE} "
            "ORDER BY (lu.used_at IS NULL), lu.used_at DESC, f.name", (user["id"], user["id"])).fetchall()
        out = items_from_rows(rows)
        tags, counts = favorite_tags(c, user["id"]), meal_counts(c, user["id"])
    for it in out["items"]:
        it["meals"], it["counts"] = tags.get(it["food"]["id"], []), counts.get(it["food"]["id"], {})
    return out


def logged_meals(c, uid: int) -> dict:
    """{food_id: [meals the user logged it as]} in breakfast..dessert order, from entries (null meals left out)."""
    out: dict = {}
    for r in c.execute("SELECT DISTINCT food_id, meal FROM entries WHERE user_id=? AND food_id IS NOT NULL AND meal IS NOT NULL", (uid,)):
        out.setdefault(r["food_id"], set()).add(r["meal"])
    return {k: [m for m in MEALS if m in v] for k, v in out.items()}


@router.get("/quick/recent")
def quick_recent(user: CurrentUser, meal: str | None = None, limit: int = 20):
    """Recently logged foods, newest first. With meal (breakfast..dessert) only foods the user logged as that meal, plus foods
    never logged with a meal (they show under every meal, like untagged favorites). No meal or all keeps every food.
    Items carry meals (the meals the food was logged as) and counts ({meal: times logged}), the same shape as favorites.
    limit: how many (1 to 100, default 20); Add's one list asks for more (v91)."""
    limit = max(1, min(100, limit))
    meal_sql, meal_args = "", []
    if meal not in (None, "", "all"):
        pick(meal, MEALS, "meal")
        own = "FROM entries x WHERE x.user_id=lu.user_id AND x.food_id=f.id"
        meal_sql = f"AND (EXISTS(SELECT 1 {own} AND x.meal=?) OR NOT EXISTS(SELECT 1 {own} AND x.meal IS NOT NULL)) "
        meal_args = [meal]
    with db.conn() as c:
        rows = c.execute(
            "SELECT f.*, lu.amount AS lu_amount, lu.unit AS lu_unit, " + LAST_MEAL +
            " FROM last_used lu JOIN foods f ON f.id=lu.food_id "
            f"WHERE lu.user_id=? AND f.id NOT IN (SELECT food_id FROM hidden_foods WHERE user_id=lu.user_id) AND {VISIBLE} "
            f"{meal_sql}ORDER BY lu.used_at DESC, f.id DESC LIMIT ?", (user["id"], user["id"], *meal_args, limit)).fetchall()
        out = items_from_rows(rows)
        tags, counts = logged_meals(c, user["id"]), meal_counts(c, user["id"])
    for it in out["items"]:
        it["meals"], it["counts"] = tags.get(it["food"]["id"], []), counts.get(it["food"]["id"], {})
    return out


@router.get("/quick/yesterday")
def quick_yesterday(user: CurrentUser, day: str | None = None):
    prev = (date.fromisoformat(day_str(day)) - timedelta(days=1)).isoformat()
    with db.conn() as c:
        entries = c.execute("SELECT e.id, e.food_id, e.amount, e.unit, e.meal FROM entries e JOIN foods f ON f.id=e.food_id "
                            f"WHERE e.user_id=? AND e.day=? AND e.group_id IS NULL AND {VISIBLE} "
                            "AND e.food_id NOT IN (SELECT food_id FROM hidden_foods WHERE user_id=?) "
                            "ORDER BY e.id", (user["id"], prev, user["id"], user["id"])).fetchall()
        last: dict = {}  # last entry per distinct (food, meal) pair, in order of that last entry
        for e in entries:
            key = (e["food_id"], e["meal"])
            last.pop(key, None)
            last[key] = e
        items = [(e["id"], quick_item(need_food(c, fid), e["amount"], e["unit"], e["meal"])) for (fid, _), e in last.items()]
        # Recipe logs stay one item each (kind recipe, at their first ingredient), logged again as one group by POST /api/entry-groups/{id}/copy
        firsts = c.execute("SELECT group_id, MIN(id) AS first FROM entries WHERE user_id=? AND day=? AND group_id IS NOT NULL GROUP BY group_id",
                           (user["id"], prev)).fetchall()
        for r in firsts:
            try:
                g = group_out(c, user["id"], r["group_id"])
            except HTTPException:
                continue
            items.append((r["first"], {k: g[k] for k in ("kind", "group_id", "meal_id", "name", "amount", "unit", "fraction", "portions",
                                                          "meal", "kcal", "carbs", "protein", "fat")} | {"parts": len(g["parts"])}))
    return {"items": [it for _, it in sorted(items, key=lambda x: x[0])]}


def clean_tags(v) -> list[str]:
    """A list of meal names, de-duplicated and in breakfast..dessert order."""
    if not isinstance(v, list):
        raise bad("meals must be a list of " + ", ".join(MEALS))
    for m in v:
        pick(m, MEALS, "meals")
    return [m for m in MEALS if m in v]


def favorite_tags(c, uid: int) -> dict:
    out: dict = {}
    for r in c.execute("SELECT t.food_id, t.meal FROM favorite_tags t JOIN favorites v ON v.user_id=t.user_id AND v.food_id=t.food_id "
                       "WHERE t.user_id=?", (uid,)):
        out.setdefault(r["food_id"], []).append(r["meal"])
    return {k: [m for m in MEALS if m in v] for k, v in out.items()}


def meal_counts(c, uid: int) -> dict:
    """{food_id: {meal: times the user logged it as that meal}}"""
    out: dict = {}
    for r in c.execute("SELECT food_id, meal, COUNT(*) n FROM entries WHERE user_id=? AND food_id IS NOT NULL AND meal IS NOT NULL "
                       "GROUP BY food_id, meal", (uid,)):
        out.setdefault(r["food_id"], {})[r["meal"]] = r["n"]
    return out


def own_favorite(c, uid: int, food_id: int) -> None:
    if not c.execute("SELECT 1 FROM favorites WHERE user_id=? AND food_id=?", (uid, food_id)).fetchone():
        raise HTTPException(404, "Favorite not found")


@router.put("/favorites/{food_id}/tags")
def put_favorite_tags(food_id: int, user: CurrentUser, body: dict = Body(...)):
    tags = clean_tags(body.get("meals"))
    with db.conn() as c:
        own_favorite(c, user["id"], food_id)
        c.execute("DELETE FROM favorite_tags WHERE user_id=? AND food_id=?", (user["id"], food_id))
        c.executemany("INSERT INTO favorite_tags(user_id, food_id, meal) VALUES(?,?,?)", [(user["id"], food_id, m) for m in tags])
    return {"food_id": food_id, "meals": tags}


@router.post("/saved/favorites/{food_id}/remove")
def remove_from_lists(food_id: int, user: CurrentUser):
    """Unfavorite, drop the tags and hide the food from Recent and Yesterday. Past entries are untouched."""
    with db.conn() as c:
        own_favorite(c, user["id"], food_id)
        before = food_lists(c, user["id"], food_id)
        for table in ("favorites", "favorite_tags"):
            c.execute(f"DELETE FROM {table} WHERE user_id=? AND food_id=?", (user["id"], food_id))
        c.execute("INSERT OR IGNORE INTO hidden_foods(user_id, food_id) VALUES(?,?)", (user["id"], food_id))
        token = stash(c, user["id"], "food", before)
    return {"food_id": food_id, "removed": True, "undo": token}


@router.post("/favorites/{food_id}")
def add_favorite(food_id: int, user: CurrentUser):
    with db.conn() as c:
        need_food(c, food_id)
        c.execute("INSERT OR IGNORE INTO favorites(user_id, food_id) VALUES(?,?)", (user["id"], food_id))
        c.execute("DELETE FROM hidden_foods WHERE user_id=? AND food_id=?", (user["id"], food_id))
        undelete(c, user["id"], food_id)
    return {"food_id": food_id, "favorite": True}


@router.delete("/favorites/{food_id}")
def remove_favorite(food_id: int, user: CurrentUser):
    with db.conn() as c:
        c.execute("DELETE FROM favorites WHERE user_id=? AND food_id=?", (user["id"], food_id))
    return {"food_id": food_id, "favorite": False}


# ---------- meals ----------

def parse_items(c, raw, uid: int | None = None) -> list[tuple[dict, float, str]]:
    """Validate [{food_id, amount, unit}] and return (food, amount, unit) tuples."""
    if not isinstance(raw, list) or not raw:
        raise bad("items must be a non-empty list")
    out = []
    for i, it in enumerate(raw, 1):
        try:
            if not isinstance(it, dict):
                raise bad("must be an object with food_id, amount and unit")
            food = need_food(c, whole_id(it.get("food_id"), "food_id"), uid)
            out.append((food, *check_amount_unit(food, it.get("amount"), it.get("unit"))))
        except HTTPException as e:
            raise HTTPException(e.status_code, f"item {i}: {e.detail}")
    return out


SRC_KEYS = ("text", "amount", "unit", "name", "note")
PKG_KEYS = ("pkg_amount", "pkg_unit")  # a printed package size on an imported line, stored as item_pkg_amount and item_pkg_unit
WAS_KEYS = ("was_amount", "was_unit")  # the line before Use Grams (2 clove), stored as item_was_amount and item_was_unit
EST_KEYS = ("estimated", "est_source")  # an import estimate (issue #55): estimated true with est_source ai or table, stored as item_est
EST_SOURCES = ("ai", "table")


def item_dict(c, it, uid: int | None = None) -> dict:
    """One recipe ingredient. Unmatched rows have food null and null nutrients; skipped rows count for nothing."""
    src = None
    if it["src_text"] is not None or it["src_name"] is not None:
        src = {**{k: it["src_" + k] for k in SRC_KEYS}, "pkg_amount": it["item_pkg_amount"], "pkg_unit": it["item_pkg_unit"],
               "estimated": bool(it["item_est"]), "est_source": it["item_est"], "was_amount": it["item_was_amount"], "was_unit": it["item_was_unit"],
               "weight_reason": None}
    check = it["food_id"] is not None and bool(it["needs_check"])
    base = {"id": it["id"], "food_id": it["food_id"], "amount": it["amount"], "unit": it["unit"], "src": src,
            "skipped": bool(it["skipped"]), "matched": it["food_id"] is not None and not check, "check": check, "check_reason": None,
            "auto_skipped": bool(it["auto_skip"]) and bool(it["skipped"]), "pending": row_pending(it),
            "suggestion": row_proposal(it) if it["food_id"] is None else None}
    if it["food_id"] is None:
        if src and not it["skipped"]:  # a count, package or fuzzy unit no typical weight knows: it will need a check once matched
            src["weight_reason"] = unit_preview(src).get("reason")
        return {**base, "food": None, "servings": None, "estimated": False, "kcal_estimated": False, "grams": None, **{k: None for k in (*MACROS, *MICROS)}}
    food = need_food(c, it["food_id"], uid)
    if check:  # why the amount needs a check (units.NO_WEIGHT, NO_SIZE, NO_CONVERT, NO_AMOUNT), None when the line does not say
        base["check_reason"] = check_reason(food, src)
    grams = None if check else units.grams(food, it["amount"], it["unit"])  # a Check Amount row has no weight yet, never an exact one
    m = macros(food, it["amount"], it["unit"])
    # An Estimated Conversion says where it comes from: the unit's weight row (table, ai), a typical density of the food, or the
    # 1 g per ml guess. weight_source names the row a clove, can or large converted through, exact or not (user, fdc, off, table, ai);
    # weight_note says why (Standard can size assumed).
    wsrc, wnote = (None, None) if check else units.weight_info(food, it["unit"])
    out = {**base, "food": food, "grams": grams, **m, "weight_source": wsrc, "weight_note": wnote,
           "estimate_source": estimate_word(units.estimate_source(food, it["unit"])) if m["estimated"] and not check else None,
           "weight_grams": None if check else units.line_grams(food, it["amount"], it["unit"])}
    est = None if check else line_estimate(it, food, it["amount"], it["unit"])
    return {**out, **est} if est else out


def row_pending(it) -> bool:
    """A stored row that still needs a decision in the one line at a time review (v110): not skipped, and either no food yet or a
    food whose amount is still to confirm (Check Amount). A line with no amount and no food (salt to taste) is a reference line
    and is never pending, like Match leaves it out (audit 2)."""
    if it["skipped"]:
        return False
    if it["food_id"] is not None:
        return bool(it["needs_check"])
    has_src = it["src_text"] is not None or it["src_name"] is not None
    return not (has_src and it["src_amount"] is None)


def row_proposal(it) -> dict | None:
    """The stored batch match suggestion of a row (meal_items.proposal), or None when there is none or it cannot be read."""
    try:
        v = json.loads(it["proposal"]) if it["proposal"] else None
    except ValueError:
        return None
    return v if isinstance(v, dict) else None


def insert_item(c, meal_id: int, src: tuple, food_id: int | None = None, amount=None, unit=None, skipped: bool = False,
                check: bool = False, auto_skip: bool = False) -> int:
    """Append one row at the end of a recipe. src is import_row's tuple (or ten Nones for a row with no line)."""
    pos = c.execute("SELECT COALESCE(MAX(position) + 1, 0) FROM meal_items WHERE meal_id=?", (meal_id,)).fetchone()[0]
    cur = c.execute("INSERT INTO meal_items(meal_id, food_id, amount, unit, position, src_text, src_amount, src_unit, src_name, src_note,"
                    " item_pkg_amount, item_pkg_unit, item_was_amount, item_was_unit, item_est, skipped, needs_check, auto_skip)"
                    " VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                    (meal_id, food_id, amount, unit, pos, *src, int(skipped), int(check), 1 if auto_skip else None))
    return cur.lastrowid


def line_estimate(it, food: dict, amount, unit) -> dict | None:
    """The Estimated Weight fields of a row whose amount is still the import's estimate (issue #55): item_est is set and the row
    keeps the line's own amount and unit (9 g of a 3 clove line). None once a real portion or the user's grams replaced it."""
    est = it["item_est"]
    a, sa = units._pos(amount), units._pos(it["src_amount"])
    if not est or a is None or sa is None or unit != it["src_unit"] or abs(a - sa) > 1e-6 * max(1.0, sa):
        return None
    g = round(a * units.MASS[unit], 1) if unit in units.MASS else units.line_grams(food, a, unit)
    ai_row = est == "ai"
    return {"estimated": True, "estimate_source": "claude" if ai_row else "table", "weight_source": "ai" if ai_row else "table",
            "weight_note": units.AI_NOTE if ai_row else None, "weight_grams": g, "line_estimate": True}


def estimate_word(source: str | None) -> str | None:
    """estimate_source as the app names it: a Claude row (food_units source ai) is claude, like Claude's own weight on a proposal."""
    return "claude" if source == "ai" else source


def check_reason(food: dict, src: dict | None) -> str | None:
    """Why a Check Amount row's line cannot become an amount: no_amount (the line gives none), else match_amount's reason."""
    if not src:
        return None
    if src.get("amount") is None:
        return units.NO_AMOUNT
    try:
        m = units.match_amount(food, src["amount"], src.get("unit"), pkg=(src.get("pkg_amount"), src.get("pkg_unit")), hint=src.get("name"))
    except ValueError:
        return None
    return m.get("reason") if m and m["check"] else None


def recipe_totals(items: list) -> dict:
    """Sums over matched (amount confirmed), not skipped rows. A micronutrient is null when no counted row knows it."""
    counted = [i for i in items if i["matched"] and not i["skipped"]]
    out = {k: r2(sum(i[k] for i in counted)) for k in MACROS}
    for k in MICROS:
        known = [i[k] for i in counted if i[k] is not None]
        out[k] = r2(sum(known)) if known else None
    return out


# ---------- recipe yield and portions ----------

YIELD_UNITS = (*units.MASS, *units.VOLUME)  # a total yield is a weight or a volume
YIELD_MAX = 1_000_000
RECIPE_PCT = units.PCT  # "pct": percent of the whole recipe when logging a recipe
MAX_WHOLE_RECIPES = 100  # one log takes at most this many whole recipes


def row_yield(row) -> dict | None:
    keys = row.keys()
    if "yield_amount" not in keys or row["yield_amount"] is None or row["yield_unit"] not in YIELD_UNITS:
        return None
    return {"amount": row["yield_amount"], "unit": row["yield_unit"]}


def recipe_yield(v) -> dict | None:
    """The optional total yield of a recipe: null, or {"amount": > 0, "unit": a weight or volume unit}."""
    if v is None:
        return None
    if not isinstance(v, dict) or set(v) - {"amount", "unit"}:
        raise bad("yield must be null or an object with amount and unit")
    amount = number(v.get("amount"), "yield amount", positive=True)
    if amount > YIELD_MAX:
        raise bad(f"yield amount must be {YIELD_MAX} or less")
    try:
        unit = units.parse_unit(v.get("unit"))
    except ValueError:
        unit = None
    if unit not in YIELD_UNITS:
        raise bad("yield unit must be a weight or volume unit: " + ", ".join(YIELD_UNITS))
    return {"amount": amount, "unit": unit}


def portions(servings: float, yld: dict | None, est_g: float | None = None) -> list[dict]:
    """Units a recipe can be logged in, each with whole = how many of it make the whole recipe: servings, percent of the
    recipe (always), and with a yield its unit first, then the other units of the same family (weight or volume). Without a
    weight yield, the estimated cooked weight (issue #77) adds the weight units, g first, so grams always work."""
    out = [{"unit": units.SERVING, "label": "servings", "whole": servings},
           {"unit": RECIPE_PCT, "label": "% of recipe", "whole": 100.0}]

    def family(unit: str, amount: float) -> None:
        fam = units.MASS if unit in units.MASS else units.VOLUME
        base = amount * fam[unit]
        for u in [unit, *[u for u in units.ORDER if u in fam and u != unit]]:
            out.append({"unit": u, "label": units.LABELS.get(u, u), "whole": round(base / fam[u], 6)})
    if yld:
        family(yld["unit"], yld["amount"])
    if est_g and not (yld and yld["unit"] in units.MASS):
        family("g", est_g)
    return out


def cooked_estimate(items: list) -> float | None:
    """The automatic cooked weight in grams (issue #77): every counted row with nutrition and a known weight (exact, or the
    line's estimated grams) times units.cooked_factor of its food and line name. Unmatched, skipped, Check Amount and zero
    nutrition rows (water) add nothing. None when nothing adds up."""
    total = 0.0
    for i in items:
        if not i["matched"] or i["skipped"] or not any((i.get(k) or 0) > 0 for k in MACROS):
            continue
        g = exact_grams(i)
        g = i.get("weight_grams") if g is None else g
        if g:
            total += g * units.cooked_factor(i["food"]["name"] + " " + ((i["src"] or {}).get("name") or ""))
    return r1(total) if total > 0 else None


def cooked_weight(row, items: list, yld: dict | None) -> dict:
    """Cooked Weight (issue #77): {"grams" (what logging by weight divides by, or null), "set" (the user typed or weighed it:
    a weight yield), "source" (user, claude or table, or null), "estimate", "estimate_source"}. The estimate is Claude's
    import estimate (meals.est_yield_g) while it stands, else the table estimate, worked out again on every read."""
    claude = row["est_yield_g"] if "est_yield_g" in row.keys() else None
    claude = r1(claude) if claude else None
    table = None if claude else cooked_estimate(items)
    est, src = (claude, "claude") if claude else (table, "table" if table else None)
    if yld and yld["unit"] in units.MASS:
        return {"grams": r1(yld["amount"] * units.MASS[yld["unit"]]), "set": True, "source": "user", "estimate": est, "estimate_source": src}
    return {"grams": est, "set": False, "source": src, "estimate": est, "estimate_source": src}


def log_start(c, uid: int, meal_id: int, ports: list) -> dict:
    """Where logging this recipe starts: my last log of this recipe when its unit still works, else one serving. Audit 2 (list B2):
    a recipe never borrows another recipe's grams, and never starts at one serving's worth of grams, so a one tap log is always a
    portion of this recipe the person chose before. The Add +, the card menu, the recipe screen and the checklist all start here."""
    whole = {p["unit"]: p["whole"] for p in ports}
    fits = lambda a, u: u in whole and a and a > 0 and a / whole[u] <= MAX_WHOLE_RECIPES
    last = c.execute("SELECT amount, unit FROM entry_groups WHERE user_id=? AND meal_id=? ORDER BY id DESC LIMIT 1", (uid, meal_id)).fetchone()
    if last and fits(last["amount"], last["unit"]):
        return {"amount": last["amount"], "unit": last["unit"]}
    return {"amount": 1.0, "unit": units.SERVING}


def table_cooked(c, meal_id: int) -> float | None:
    """The table cooked weight of a recipe right now, worked out only while Claude's import estimate stands (else None)."""
    row = c.execute("SELECT user_id, est_yield_g FROM meals WHERE id=?", (meal_id,)).fetchone()
    if not row or not row["est_yield_g"]:
        return None
    items = [item_dict(c, it, row["user_id"]) for it in c.execute("SELECT * FROM meal_items WHERE meal_id=? ORDER BY position, id", (meal_id,))]
    return cooked_estimate(items)


def drop_claude_estimate(c, meal_id: int, before: float | None = None) -> None:
    """The ingredients changed (a row added, removed, skipped or its amount edited). Audit 2 (screen B4): Claude's import estimate
    is scaled by how much the table estimate moved (before is the table estimate before the change, table_cooked), so an amount
    changed and changed back lands on the same weight again. With nothing to scale by it stays as it was."""
    if not before:
        return
    est = c.execute("SELECT est_yield_g FROM meals WHERE id=?", (meal_id,)).fetchone()
    if not est or not est[0]:
        return
    after = table_cooked(c, meal_id)
    if not after:
        return
    new = est[0] * after / before
    c.execute("UPDATE meals SET est_yield_g=? WHERE id=?", (round(new, 4) if 0 < new <= YIELD_MAX else None, meal_id))


def recipe_fraction(meal: dict, amount, unit) -> float:
    """The share of the whole recipe that amount of unit is (servings, pct or a yield unit). Raises 400."""
    a = number(amount, "amount", positive=True)
    for p in meal["portions"]:
        if p["unit"] == unit:
            frac = a / p["whole"]
            if frac > MAX_WHOLE_RECIPES:
                raise bad(f"That is more than {MAX_WHOLE_RECIPES} times the whole recipe")
            return frac
    raise bad("unit must be one of " + ", ".join(p["unit"] for p in meal["portions"]))


def exact_grams(item: dict) -> float | None:
    """Grams of one matched row when its weight is known exactly (a weight unit, or the food's own serving_g)."""
    if item["unit"] in units.MASS:
        return round(item["amount"] * units.MASS[item["unit"]], 1)
    return item["grams"]


def ingredient_grams(items: list, complete: bool) -> float | None:
    """Total weight of a complete recipe when every counted row has an exact gram weight, else None."""
    counted = [i for i in items if i["matched"] and not i["skipped"]]
    if not complete or not counted:
        return None
    g = [exact_grams(i) for i in counted]
    return None if any(x is None for x in g) else r1(sum(g))


def is_reference(item: dict) -> bool:
    """An unmatched, unskipped line with no amount (salt to taste, cilantro for garnish)."""
    src = item.get("src") or {}
    return item["food_id"] is None and not item["skipped"] and bool(src) and src.get("amount") is None


def owner_name(c, uid: int) -> str:
    r = c.execute("SELECT COALESCE(NULLIF(TRIM(display_name), ''), username) AS n FROM users WHERE id=?", (uid,)).fetchone()
    return r["n"] if r and r["n"] else "Another user"


def meal_dict(c, row, user: dict | None = None) -> dict:
    """One recipe as user sees it (None: as its owner). counts are the viewer's own logs only; an older log with no user_id is
    the owner's. mine and can_edit tell the client which tools to show; the server checks them again on every write."""
    viewer = user["id"] if user else row["user_id"]
    mine = viewer == row["user_id"]
    items = [item_dict(c, it, viewer) for it in c.execute("SELECT * FROM meal_items WHERE meal_id=? ORDER BY position, id", (row["id"],))]
    tags = clean_tags([r["meal"] for r in c.execute("SELECT meal FROM recipe_tags WHERE meal_id=?", (row["id"],))])
    counts = {r["meal"]: r["n"] for r in c.execute("SELECT meal, COUNT(*) n FROM recipe_logs WHERE meal_id=? AND COALESCE(user_id, ?)=? "
                                                   "GROUP BY meal", (row["id"], row["user_id"], viewer))}
    totals = recipe_totals(items)
    servings = row["servings"] or 1
    # Audit 2 (screen P9, match P4): a line with no amount and no food (salt to taste) is a reference line. It counts nothing either
    # way, so it is not needed for a complete recipe and never leaves a permanent "not counted" warning.
    refs = [i for i in items if is_reference(i)]
    needed = [i for i in items if not i["skipped"] and not is_reference(i)]
    matched = sum(1 for i in needed if i["matched"])
    complete = bool(needed) and matched == len(needed)
    yld = row_yield(row)
    cooked = cooked_weight(row, items, yld)
    ports = portions(servings, yld, None if cooked["set"] else cooked["estimate"])
    counted_est = any(i["kcal_estimated"] for i in items if i["matched"] and not i["skipped"])
    return {"id": row["id"], "name": row["name"], "meal": tags[0] if tags else None, "kcal_estimated": counted_est, "meals": tags, "counts": counts,
            "items": items, "kcal": r1(totals["kcal"]), "servings": servings, "totals": totals,
            "per_serving": {k: None if v is None else r2(v / servings) for k, v in totals.items()},
            "matched": matched, "needed": len(needed), "skipped": sum(1 for i in items if i["skipped"]), "references": len(refs),
            "checks": sum(1 for i in needed if i["check"]), "pending": sum(1 for i in items if i["pending"]),
            "auto_skipped": sum(1 for i in items if i["auto_skipped"]), "steps": read_steps(row["steps"]),
            "complete": complete, "yield": yld, "portions": ports, "cooked": cooked,
            "log_start": log_start(c, viewer, row["id"], ports),
            "ingredient_grams": ingredient_grams(items, complete),
            "shared": bool(row["shared"]), "match_prompt_dismissed": bool(row["match_prompt_dismissed"]) if "match_prompt_dismissed" in row.keys() else False,
            "source_url": row["source_url"] if "source_url" in row.keys() else None,
            "photo": row["photo"] if "photo" in row.keys() else None, "mine": mine,
            "photo_url": row["photo_url"] if "photo_url" in row.keys() else None,
            "photo_prompt_dismissed": bool(row["photo_prompt_dismissed"]) if "photo_prompt_dismissed" in row.keys() else False,
            "created_at": row["created_at"], "updated_at": row["updated_at"] if "updated_at" in row.keys() else None, "can_edit": mine or bool(user and user.get("is_admin")),
            "owner": {"id": row["user_id"], "name": owner_name(c, row["user_id"])}}


MAX_STEPS = 60
MAX_STEP_LEN = 1000


def read_steps(raw) -> list[str]:
    """meals.steps as a list. Null, empty or unreadable means no steps."""
    try:
        v = json.loads(raw) if raw else []
    except ValueError:
        return []
    return [x for x in v if isinstance(x, str)] if isinstance(v, list) else []


def clean_steps(v) -> list[str]:
    """Recipe method steps: a list of text, in order. Blank steps are dropped, whitespace inside a step is folded.
    Steps are notes only and never change nutrition or logging."""
    if v is None:
        return []
    if not isinstance(v, list):
        raise bad("steps must be a list of text")
    out = []
    for i, s in enumerate(v, 1):
        if not isinstance(s, str):
            raise bad(f"step {i} must be text")
        s = " ".join(s.split())
        if len(s) > MAX_STEP_LEN:
            raise bad(f"step {i} must be {MAX_STEP_LEN} characters or fewer")
        if s:
            out.append(s)
    if len(out) > MAX_STEPS:
        raise bad(f"A recipe can have at most {MAX_STEPS} steps")
    return out


def steps_json(steps: list[str]):
    return json.dumps(steps) if steps else None


def save_meal(c, uid: int, name, items: list, meal: str | list | None = None, steps: list | None = None) -> dict:
    """meal is one meal name, a list of meal names (the recipe tags), or None. meals.meal keeps the first tag."""
    tags = [meal] if isinstance(meal, str) else clean_tags(meal or [])
    cur = c.execute("INSERT INTO meals(user_id, name, meal, steps) VALUES(?,?,?,?)", (uid, name, tags[0] if tags else None, steps_json(steps or [])))
    c.executemany("INSERT INTO recipe_tags(meal_id, meal) VALUES(?,?)", [(cur.lastrowid, m) for m in tags])
    c.executemany("INSERT INTO meal_items(meal_id,food_id,amount,unit,position) VALUES(?,?,?,?,?)",
                  [(cur.lastrowid, f["id"], a, u, i) for i, (f, a, u) in enumerate(items)])
    return meal_dict(c, c.execute("SELECT * FROM meals WHERE id=?", (cur.lastrowid,)).fetchone())


def meal_name(body: dict) -> str:
    name = str(body.get("name") or "").strip()
    if not name:
        raise bad("name is required")
    return name


def own_meal(c, uid: int, meal_id: int):
    row = c.execute("SELECT * FROM meals WHERE id=? AND user_id=? AND deleted_at IS NULL", (meal_id, uid)).fetchone()
    if not row:
        raise HTTPException(404, "Recipe not found")
    return row


# Shared recipes. A recipe is private (meals.shared 0, the default and every older recipe) or shared with every user on this
# server. Reading and logging: my own recipes and shared ones; anyone else's private recipe is 404, so its existence never
# shows. Writing (rename, tags, items, servings, steps, sharing, delete): the owner, or an admin for a shared recipe; anyone
# else gets 403 on a shared recipe. Duplicate copies a recipe I can read into a new private recipe of mine.

def visible_meal(c, uid: int, meal_id: int):
    row = c.execute("SELECT * FROM meals WHERE id=? AND (user_id=? OR shared=1) AND deleted_at IS NULL", (meal_id, uid)).fetchone()
    if not row:
        raise HTTPException(404, "Recipe not found")
    return row


def writable_meal(c, user: dict, meal_id: int):
    row = visible_meal(c, user["id"], meal_id)
    if row["user_id"] != user["id"] and not user.get("is_admin"):
        raise HTTPException(403, "Only the owner or an admin can change this recipe. Duplicate it to make your own copy.")
    return row


def touch_meal(c, meal_id: int) -> None:
    """Mark a recipe as edited now. Same text format as created_at (UTC, sortable as text) with fractions of a second."""
    c.execute("UPDATE meals SET updated_at=strftime('%Y-%m-%d %H:%M:%f','now') WHERE id=?", (meal_id,))


def count_log(c, uid: int, meal_id: int, meal: str) -> None:
    """A log of a recipe with a meal: it counts toward my Most Used, and tags the recipe with that meal when the recipe is mine
    (someone else's shared recipe is never changed by my logging)."""
    row = c.execute("SELECT user_id FROM meals WHERE id=? AND deleted_at IS NULL", (meal_id,)).fetchone()
    if not row:  # gone or in Recently Deleted: the log still stands, the recipe is not counted or tagged
        return
    if row["user_id"] == uid:
        c.execute("INSERT OR IGNORE INTO recipe_tags(meal_id, meal) VALUES(?,?)", (meal_id, meal))
    c.execute("INSERT INTO recipe_logs(meal_id, meal, user_id) VALUES(?,?,?)", (meal_id, meal, uid))


def list_view(m: dict) -> dict:
    """A recipe for the Recipes tab and Add (audit 2, list B7): every card field, without the ingredient rows (about 94% of the
    payload) and the steps, plus item_count."""
    out = {k: v for k, v in m.items() if k not in ("items", "steps")}
    out["item_count"] = len(m["items"])
    return out


@router.get("/meals")
def list_meals(user: CurrentUser, owner: str = "mine", view: str = "full"):
    """owner mine (default, as before): my recipes; shared: recipes other users share; all: both. view list leaves out the
    ingredient rows (list_view); full (the default) keeps them."""
    owner = pick(owner, RECIPE_OWNERS, "owner")
    slim = pick(view, ("full", "list"), "view") == "list"
    uid = user["id"]
    where = {"mine": "user_id=?", "shared": "user_id<>? AND shared=1", "all": "(user_id=? OR shared=1)"}[owner]
    with db.conn() as c:
        purge_deleted(c)
        rows = c.execute(f"SELECT * FROM meals WHERE {where} AND deleted_at IS NULL ORDER BY name COLLATE NOCASE, id", (uid,)).fetchall()
        return {"meals": [list_view(meal_dict(c, r, user)) if slim else meal_dict(c, r, user) for r in rows]}


@router.get("/meals/deleted")
def list_deleted_meals(user: CurrentUser, view: str = "full"):
    """Recently Deleted: my own deleted recipes, newest first, each with deleted_at and days_left before it is purged."""
    with db.conn() as c:
        purge_deleted(c)
        rows = c.execute("SELECT * FROM meals WHERE user_id=? AND deleted_at IS NOT NULL ORDER BY deleted_at DESC, id DESC",
                         (user["id"],)).fetchall()
        slim = pick(view, ("full", "list"), "view") == "list"
        return {"meals": [{**(list_view(meal_dict(c, r, user)) if slim else meal_dict(c, r, user)), "deleted_at": r["deleted_at"],
                           "days_left": days_left(r["deleted_at"])} for r in rows],
                "purge_days": RECIPE_PURGE_DAYS}


@router.post("/meals")
def create_meal(user: CurrentUser, body: dict = Body(...)):
    """Create a recipe from items. Tags come from meals (a list) or the older single meal."""
    name = meal_name(body)
    tags = clean_tags(body["meals"]) if "meals" in body else clean_tags([m for m in [pick(body.get("meal"), MEALS, "meal", nullable=True)] if m])
    steps = clean_steps(body.get("steps"))
    with db.conn() as c:
        return save_meal(c, user["id"], name, parse_items(c, body.get("items"), user["id"]), tags, steps)


NEW_MEAL_KEYS = {"name", "servings", "meals", "steps", "cooked_g", "yield", "source_url"}


@router.post("/meals/new")
def new_meal(user: CurrentUser, body: dict = Body(...)):
    """v110: create a recipe with no ingredients yet, just its name and optional servings, tags, steps, Claude's cooked weight
    estimate (cooked_g), the user's own cooked weight (yield) and source URL. Ingredients are added afterwards, in one or more
    passes (POST /api/recipes/{id}/lines, POST /api/meals/{id}/items), so a recipe can be started now and filled in later."""
    if not isinstance(body, dict) or set(body) - NEW_MEAL_KEYS:
        raise bad("Send name, and optionally servings, meals, steps, cooked_g, yield and source_url")
    name = meal_name(body)
    if len(name) > 200:
        raise bad("name must be 200 characters or fewer")
    tags = clean_tags(body.get("meals") or [])
    servings = recipe_servings(body.get("servings"))
    steps = clean_steps(body.get("steps"))
    yld = recipe_yield(body.get("yield"))
    source_url = None if body.get("source_url") in (None, "") else clean_source_url(body["source_url"])
    cooked_g = cooked_import(body.get("cooked_g"))
    with db.conn() as c:
        cur = c.execute("INSERT INTO meals(user_id, name, meal, servings, steps, source_url, est_yield_g, yield_amount, yield_unit) "
                        "VALUES(?,?,?,?,?,?,?,?,?)", (user["id"], name, tags[0] if tags else None, servings, steps_json(steps), source_url,
                                                      cooked_g, yld and yld["amount"], yld and yld["unit"]))
        c.executemany("INSERT INTO recipe_tags(meal_id, meal) VALUES(?,?)", [(cur.lastrowid, m) for m in tags])
        return meal_dict(c, own_meal(c, user["id"], cur.lastrowid), user)


def recipe_from_entries(uid: int, body: dict, only_meal: bool = False) -> dict:
    """Copy my entries of one day into a recipe. only_meal: the entries must be of body["meal"] and tag the recipe."""
    name, day = meal_name(body), day_str(body.get("day"))
    wanted = body.get("entry_ids")
    if wanted is not None and not isinstance(wanted, list):
        raise bad("entry_ids must be a list")
    meal = pick(body.get("meal"), MEALS, "meal", nullable=True) if only_meal else None
    with db.conn() as c:
        sql = "SELECT * FROM entries WHERE user_id=? AND day=? AND food_id IS NOT NULL" + (" AND meal IS ?" if only_meal else "")
        rows = c.execute(sql + " ORDER BY id", (uid, day, meal) if only_meal else (uid, day)).fetchall()
        if wanted is not None:
            ids = {whole_id(i, "entry_ids") for i in wanted}
            if ids - {r["id"] for r in rows}:
                raise bad("Some entry_ids are not entries of yours on that day" + (" and meal" if only_meal else ""))
            rows = [r for r in rows if r["id"] in ids]
        if not rows or (only_meal and wanted is None):
            raise bad("Pick at least one entry to save")
        items = [(need_food(c, r["food_id"]), r["amount"], r["unit"]) for r in rows]
        shared = {r["meal"] for r in rows}  # from-day: one meal for the whole recipe only when every entry agrees
        return save_meal(c, uid, name, items, meal if only_meal else (shared.pop() if len(shared) == 1 else None))


@router.post("/meals/from-day")
def meal_from_day(user: CurrentUser, body: dict = Body(...)):
    return recipe_from_entries(user["id"], body)


@router.post("/meals/from-meal")
def meal_from_meal(user: CurrentUser, body: dict = Body(...)):
    """Save chosen entries of one meal group (meal null = unassigned) as a recipe tagged with that meal."""
    return recipe_from_entries(user["id"], body, only_meal=True)


@router.patch("/meals/{meal_id}")
def patch_meal(meal_id: int, user: CurrentUser, body: dict = Body(...)):
    """Rename, retag (meals), set servings, yield, steps, shared, match_prompt_dismissed, photo_prompt_dismissed or photo_url (an
    image link, null or "" clears it), or replace the items list (amounts, units, removed items)."""
    if not {"name", "meals", "items", "servings", "steps", "yield", "shared", "match_prompt_dismissed", "photo_prompt_dismissed", "photo_url"} & body.keys():
        raise bad("Nothing to update: send name, meals, items, servings, yield, steps, shared, match_prompt_dismissed, photo_prompt_dismissed or photo_url")
    for flag in ("shared", "match_prompt_dismissed", "photo_prompt_dismissed"):
        if flag in body and not isinstance(body[flag], bool):
            raise bad(f"{flag} must be true or false")
    yld = recipe_yield(body["yield"]) if "yield" in body else None
    steps = clean_steps(body["steps"]) if "steps" in body else None
    name = meal_name(body) if "name" in body else None
    tags = clean_tags(body["meals"]) if "meals" in body else None
    servings = recipe_servings(body["servings"]) if "servings" in body else None
    photo_url = clean_photo_url(body["photo_url"]) if "photo_url" in body else None
    with db.conn() as c:
        writable_meal(c, user, meal_id)
        items = parse_items(c, body["items"], user["id"]) if "items" in body else None
        if "shared" in body:
            c.execute("UPDATE meals SET shared=? WHERE id=?", (int(body["shared"]), meal_id))
        if "match_prompt_dismissed" in body:  # per recipe, not per viewer; true collapses the Match block on the recipe screen (issue #56), false brings it back
            c.execute("UPDATE meals SET match_prompt_dismissed=? WHERE id=?", (1 if body["match_prompt_dismissed"] else None, meal_id))
        if "photo_prompt_dismissed" in body:  # per recipe: true is "do not ask again", false allows the prompt once more
            c.execute("UPDATE meals SET photo_prompt_dismissed=? WHERE id=?", (1 if body["photo_prompt_dismissed"] else None, meal_id))
        if "photo_url" in body:  # a hotlink, never fetched here; needs no Allow Photos since nothing is stored
            c.execute("UPDATE meals SET photo_url=? WHERE id=?", (photo_url, meal_id))
        if name:
            c.execute("UPDATE meals SET name=? WHERE id=?", (name, meal_id))
        if "servings" in body:
            c.execute("UPDATE meals SET servings=? WHERE id=?", (servings, meal_id))
        if "yield" in body:
            c.execute("UPDATE meals SET yield_amount=?, yield_unit=? WHERE id=?",
                      (yld and yld["amount"], yld and yld["unit"], meal_id))
        if steps is not None:  # allowed at any time, also while ingredients are still being matched
            c.execute("UPDATE meals SET steps=? WHERE id=?", (steps_json(steps), meal_id))
        if tags is not None:
            c.execute("DELETE FROM recipe_tags WHERE meal_id=?", (meal_id,))
            c.executemany("INSERT INTO recipe_tags(meal_id, meal) VALUES(?,?)", [(meal_id, m) for m in tags])
        if items is not None:
            t0 = table_cooked(c, meal_id)
            # Only the counted rows are replaced. Unmatched, skipped and Check Amount rows stay as reference lines after them.
            c.execute("DELETE FROM meal_items WHERE meal_id=? AND food_id IS NOT NULL AND skipped=0 AND needs_check=0", (meal_id,))
            c.execute("UPDATE meal_items SET position=position+? WHERE meal_id=?", (len(items), meal_id))
            c.executemany("INSERT INTO meal_items(meal_id,food_id,amount,unit,position) VALUES(?,?,?,?,?)",
                          [(meal_id, f["id"], a, u, i) for i, (f, a, u) in enumerate(items)])
            drop_claude_estimate(c, meal_id, t0)
        if {"name", "meals", "items", "servings", "steps", "yield", "photo_url"} & body.keys():  # a real edit; sharing and the prompt flags are not
            touch_meal(c, meal_id)
        # read back by id: an admin who just made someone else's recipe private still gets the answer to this request
        return meal_dict(c, c.execute("SELECT * FROM meals WHERE id=?", (meal_id,)).fetchone(), user)


# Recently Deleted (issue #41). DELETE /api/meals/{id} is a soft delete: meals.deleted_at is set and every child row (items,
# tags, steps, logs counts) stays, so a restore brings the recipe back exactly. A deleted recipe is left out of every list,
# picker, match and lookup, and GET or PATCH answer 404, as if it were gone. Log entries and entry_groups snapshot the name
# and nutrients, so Today and history never change. Restore and purge take the same rights as delete (the owner, or an
# admin for a shared recipe). Deleted recipes older than RECIPE_PURGE_DAYS are purged at startup and when recipes are listed.
RECIPE_PURGE_DAYS = 30


def purge_cutoff() -> str:
    return (datetime.now(timezone.utc) - timedelta(days=RECIPE_PURGE_DAYS)).isoformat(timespec="microseconds")


def days_left(deleted_at: str) -> int:
    """Whole days (rounded up, at least 0) before a recipe deleted at deleted_at is purged."""
    try:
        when = datetime.fromisoformat(deleted_at)
    except (TypeError, ValueError):
        return 0
    if when.tzinfo is None:
        when = when.replace(tzinfo=timezone.utc)
    left = when + timedelta(days=RECIPE_PURGE_DAYS) - datetime.now(timezone.utc)
    return max(0, math.ceil(left.total_seconds() / 86400))


def hard_delete_meal(c, meal_id: int) -> None:
    """Delete a recipe for good, with its rows and its photo file."""
    from . import photos
    cols = {r[1] for r in c.execute("PRAGMA table_info(meals)")}
    row = c.execute("SELECT photo FROM meals WHERE id=?", (meal_id,)).fetchone() if "photo" in cols else None
    for table in ("meal_items", "recipe_tags", "recipe_logs"):
        c.execute(f"DELETE FROM {table} WHERE meal_id=?", (meal_id,))
    c.execute("DELETE FROM meals WHERE id=?", (meal_id,))
    if row is not None:
        photos.remove_file(row["photo"])


def purge_deleted(c) -> int:
    """Delete for good every recipe deleted more than RECIPE_PURGE_DAYS ago. Returns how many."""
    ids = [r["id"] for r in c.execute("SELECT id FROM meals WHERE deleted_at IS NOT NULL AND deleted_at < ?", (purge_cutoff(),))]
    for meal_id in ids:
        hard_delete_meal(c, meal_id)
    return len(ids)


def deleted_meal(c, user: dict, meal_id: int):
    """A recipe in Recently Deleted that user may restore or purge: same rule as delete (owner, or an admin for a shared one)."""
    row = c.execute("SELECT * FROM meals WHERE id=? AND (user_id=? OR shared=1) AND deleted_at IS NOT NULL", (meal_id, user["id"])).fetchone()
    if not row:
        if c.execute("SELECT 1 FROM meals WHERE id=? AND (user_id=? OR shared=1)", (meal_id, user["id"])).fetchone():
            raise HTTPException(409, "This recipe is not deleted.")
        raise HTTPException(404, "Deleted recipe not found")
    if row["user_id"] != user["id"] and not user.get("is_admin"):
        raise HTTPException(403, "Only the owner or an admin can restore or delete this recipe.")
    return row


@router.delete("/meals/{meal_id}")
def delete_meal(meal_id: int, user: CurrentUser):
    """Soft delete: the recipe goes to Recently Deleted for RECIPE_PURGE_DAYS days and can be restored."""
    stamp = now()
    with db.conn() as c:
        writable_meal(c, user, meal_id)
        c.execute("UPDATE meals SET deleted_at=? WHERE id=?", (stamp, meal_id))
    return {"deleted": meal_id, "deleted_at": stamp, "days_left": RECIPE_PURGE_DAYS, "purge_days": RECIPE_PURGE_DAYS}


@router.post("/meals/{meal_id}/restore")
def restore_meal(meal_id: int, user: CurrentUser):
    """Undo a delete: the recipe comes back exactly as it was."""
    with db.conn() as c:
        deleted_meal(c, user, meal_id)
        c.execute("UPDATE meals SET deleted_at=NULL WHERE id=?", (meal_id,))
        return meal_dict(c, c.execute("SELECT * FROM meals WHERE id=?", (meal_id,)).fetchone(), user)


@router.delete("/meals/{meal_id}/purge")
def purge_meal(meal_id: int, user: CurrentUser):
    """Delete Forever: only a recipe already in Recently Deleted. Log entries and recipe logs on Today stay (snapshots)."""
    with db.conn() as c:
        deleted_meal(c, user, meal_id)
        hard_delete_meal(c, meal_id)
    return {"purged": meal_id}


@router.post("/meals/{meal_id}/duplicate")
def duplicate_meal(meal_id: int, user: CurrentUser, body: dict | None = Body(None)):
    """Copy a recipe I can read (mine or shared) into a new private recipe of mine: every row (matched, unmatched, skipped,
    Check Amount and its imported line), tags, servings, yield, steps and source URL. Logs and counts are not copied. name defaults to
    the recipe's name plus " (Copy)"."""
    body = body or {}
    with db.conn() as c:
        row = visible_meal(c, user["id"], meal_id)
        name = meal_name(body) if "name" in body else (row["name"] + " (Copy)")[:200]
        cur = c.execute("INSERT INTO meals(user_id, name, meal, servings, steps, yield_amount, yield_unit, est_yield_g, shared, source_url, photo_url) "
                        "VALUES(?,?,?,?,?,?,?,?,0,?,?)", (user["id"], name, row["meal"], row["servings"], row["steps"], row["yield_amount"],
                                                           row["yield_unit"], row["est_yield_g"], row["source_url"], row["photo_url"]))  # the photo prompt flag is not copied: a copy may ask once
        new = cur.lastrowid
        if row["photo"]:  # the copy gets its own file, so removing either photo never touches the other
            from . import photos
            c.execute("UPDATE meals SET photo=? WHERE id=?", (photos.copy_file(row["photo"]), new))
        c.execute("INSERT INTO recipe_tags(meal_id, meal) SELECT ?, meal FROM recipe_tags WHERE meal_id=?", (new, meal_id))
        c.execute("INSERT INTO meal_items(meal_id, food_id, amount, unit, position, src_text, src_amount, src_unit, src_name, src_note, "
                  "skipped, needs_check, item_pkg_amount, item_pkg_unit, item_was_amount, item_was_unit, item_est) SELECT ?, food_id, amount, unit, "
                  "position, src_text, src_amount, src_unit, src_name, src_note, skipped, needs_check, item_pkg_amount, item_pkg_unit, item_was_amount, "
                  "item_was_unit, item_est FROM meal_items WHERE meal_id=? ORDER BY position, id", (new, meal_id))
        return meal_dict(c, own_meal(c, user["id"], new), user)


def need_matched(c, row) -> None:
    """Matching is optional: a recipe logs with any mix of matched, skipped and unmatched rows. The one refusal is a recipe
    with nothing matched, which would log nothing."""
    if not c.execute("SELECT 1 FROM meal_items WHERE meal_id=? AND food_id IS NOT NULL AND skipped=0 AND needs_check=0", (row["id"],)).fetchone():
        raise bad("Match at least one ingredient to log this recipe.")


def recipe_servings(v):
    """Servings the whole recipe makes: null (one), or a number above 0 and at most 1000."""
    if v is None:
        return None
    x = number(v, "servings", positive=True)
    if x > 1000:
        raise bad("servings must be 1000 or fewer")
    return x


def short_text(v, name: str, limit: int, required: bool = False):
    if v is None or (isinstance(v, str) and not v.strip() and not required):
        if required:
            raise bad(f"{name} is required")
        return None
    if not isinstance(v, str):
        raise bad(f"{name} must be text")
    v = " ".join(v.split())
    if required and not v:
        raise bad(f"{name} is required")
    if len(v) > limit:
        raise bad(f"{name} must be {limit} characters or fewer")
    return v


MAX_IMPORT_ROWS = 100
SOURCE_URL_MAX = 2000


def clean_source_url(v) -> str:
    """A web address a recipe came from, checked for input hygiene only: text, http or https with a host, no user name or
    password, no spaces, control characters or angle brackets, at most SOURCE_URL_MAX characters. This server never fetches it."""
    if not isinstance(v, str):
        raise bad("Enter the web address as text")
    v = v.strip()
    if not v:
        raise bad("Enter the web address of the recipe")
    if len(v) > SOURCE_URL_MAX:
        raise bad(f"Keep the web address to {SOURCE_URL_MAX} characters or fewer")
    if any(ch.isspace() or ord(ch) < 0x20 or 0x7F <= ord(ch) <= 0x9F or ch in "<>" for ch in v):
        raise bad("The web address must not contain spaces, control characters or angle brackets")
    try:
        parts = urlsplit(v)
        host = parts.hostname
    except ValueError:
        raise bad("Enter a web address that starts with http:// or https://") from None
    if parts.scheme.lower() not in ("http", "https") or not host:
        raise bad("Enter a web address that starts with http:// or https://")
    if parts.username is not None or parts.password is not None or "@" in parts.netloc:
        raise bad("Remove the user name or password from the web address")
    return v


PHOTO_URL_MAX = 2000


def clean_photo_url(v) -> str | None:
    """A recipe photo by link (meals.photo_url): null or blank clears it. Otherwise text, http or https with a host, no user name or
    password, no spaces, control characters or angle brackets, at most PHOTO_URL_MAX characters. Checked for input hygiene only:
    this server never fetches the link, the browser does, so there is nothing to forge a request with."""
    if v is None:
        return None
    if not isinstance(v, str):
        raise bad("Enter the image link as text")
    v = v.strip()
    if not v:
        return None
    if len(v) > PHOTO_URL_MAX:
        raise bad(f"Keep the image link to {PHOTO_URL_MAX} characters or fewer")
    if any(ch.isspace() or ord(ch) < 0x20 or 0x7F <= ord(ch) <= 0x9F or ch in "<>\"'" for ch in v):
        raise bad("The image link must not contain spaces, control characters, quotes or angle brackets")
    try:
        parts = urlsplit(v)
        host = parts.hostname
        parts.port  # noqa: B018  (raises ValueError for a bad port)
    except ValueError:
        raise bad("Enter an image link that starts with http or https.") from None
    if parts.scheme.lower() not in ("http", "https") or not host:
        raise bad("Enter an image link that starts with http or https.")
    if parts.username is not None or parts.password is not None or "@" in parts.netloc:
        raise bad("Remove the user name or password from the image link")
    return v


def import_row(raw) -> tuple:
    """(text, amount, unit, name, note, pkg_amount, pkg_unit, was_amount, was_unit, est) of one imported ingredient line, validated. A known unit is stored
    canonical (Cloves is clove), a typed word as typed. pkg_amount and pkg_unit are the size printed on one package ("1 (15 oz) can"):
    kept only on a count, package or fuzzy unit with an amount, read from text when not sent. was_amount and was_unit are the line
    before Use Grams (2 clove), kept only on a line in a weight. est (issue #55): estimated true (est_source ai, the default, or table)
    marks a weight or volume an import worked out from a count, package or fuzzy unit; was_amount and was_unit are then the original
    wording (3 clove) and may go with a volume too. Kept only on a weight or volume with an amount."""
    if isinstance(raw, dict) and "weight_reason" in raw:  # derived by item_dict, so a row sent back as GET gave it is accepted (audit 2)
        raw = {k: v for k, v in raw.items() if k != "weight_reason"}
    if not isinstance(raw, dict) or set(raw) - set(SRC_KEYS) - set(PKG_KEYS) - set(WAS_KEYS) - set(EST_KEYS):
        raise bad("must be an object with text, amount, unit, name and note")
    name = short_text(raw.get("name"), "name", 200, required=True)
    amount = number(raw.get("amount"), "amount", optional=True)
    unit = short_text(raw.get("unit"), "unit", 40)
    note = short_text(raw.get("note"), "note", 300)
    if unit and units.known_unit(unit):
        unit = units.known_unit(unit)
    sent = any(raw.get(k) is not None for k in PKG_KEYS)
    pkg = None
    if sent:
        pkg_amount = number(raw.get("pkg_amount"), "pkg_amount", positive=True)
        if pkg_amount > 100000:
            raise bad("pkg_amount must be 100000 or less")
        pkg = units.pkg_size(pkg_amount, raw.get("pkg_unit") if isinstance(raw.get("pkg_unit"), str) else None)
        if pkg is None:
            raise bad("pkg_unit must be a weight or a volume (g, kg, oz, lb, ml, l, fl oz)")
    text = short_text(raw.get("text"), "text", 300) or " ".join(str(x) for x in (
        None if amount is None else f"{amount:g}", units.unit_word(unit, amount) if unit != units.COUNT else None, name) if x) + (f", {note}" if note else "")
    if amount is not None and amount > 0 and not (unit or "").strip():
        unit = units.COUNT  # an amount with no unit is a count (3 carrots); a line with no amount stays plain text
    if not sent and "pkg_amount" not in raw:
        found = units.printed_size(text)
        pkg = (found["size"], found["size_unit"]) if found and found["unit"] == unit else None
    if pkg and (amount is None or amount <= 0 or not units.is_countlike(unit or "")):
        pkg = None
    was = None
    if any(raw.get(k) is not None for k in WAS_KEYS):  # Use Grams: kept only on a line in a weight
        was_amount = number(raw.get("was_amount"), "was_amount", positive=True)
        if was_amount > 100000:
            raise bad("was_amount must be 100000 or less")
        wu = raw.get("was_unit") if isinstance(raw.get("was_unit"), str) else ""
        try:
            ok = bool(wu.strip()) and units.is_countlike(units.unit_or_blank(wu))
        except ValueError:
            ok = False
        if not ok:
            raise bad("was_unit must be a count, package or fuzzy unit")
        was = (was_amount, units.known_unit(wu) or units.COUNT)
    if raw.get("estimated") is not None and not isinstance(raw.get("estimated"), bool):
        raise bad("estimated must be true or false")
    src = raw.get("est_source")
    if src is not None and src not in EST_SOURCES:
        raise bad("est_source must be ai or table")
    est = (src or "ai") if raw.get("estimated") is True and amount is not None and amount > 0 and unit in units.MEASURES else None
    if was and not (unit in units.MASS or (est and unit in units.VOLUME)):
        was = None  # Use Grams keeps the line only on a weight, an import estimate on a weight or volume
    return text, amount, unit, name, note, *(pkg or (None, None)), *(was or (None, None)), est


def cooked_import(v) -> float | None:
    """Claude's estimate of the whole cooked recipe in grams, sent by the import review (issue #77): null, 0 (Claude could not
    tell) or a number up to YIELD_MAX. Stored as meals.est_yield_g, never as the user's own cooked weight."""
    if v is None:
        return None
    g = number(v, "cooked_g")
    if g > YIELD_MAX:
        raise bad(f"cooked_g must be {YIELD_MAX} or less")
    return r1(g) if g > 0 else None


@router.post("/meals/import")
def import_meal(user: CurrentUser, body: dict = Body(...)):
    """Save an imported recipe at once with every ingredient unmatched. Matching happens afterwards, row by row."""
    name = meal_name(body)
    if len(name) > 200:
        raise bad("name must be 200 characters or fewer")
    tags = clean_tags(body.get("meals") or [])
    servings = recipe_servings(body.get("servings"))
    raw = body.get("ingredients")
    if not isinstance(raw, list) or not raw:
        raise bad("ingredients must be a non-empty list")
    if len(raw) > MAX_IMPORT_ROWS:
        raise bad(f"A recipe can have at most {MAX_IMPORT_ROWS} ingredients")
    steps = clean_steps(body.get("steps"))
    source_url = None if body.get("source_url") in (None, "") else clean_source_url(body["source_url"])
    cooked_g = cooked_import(body.get("cooked_g"))
    rows = []
    for i, it in enumerate(raw, 1):
        try:
            rows.append(import_row(it))
        except HTTPException as e:
            raise HTTPException(400, f"ingredient {i}: {e.detail}")
    with db.conn() as c:
        cur = c.execute("INSERT INTO meals(user_id, name, meal, servings, steps, source_url, est_yield_g) VALUES(?,?,?,?,?,?,?)",
                        (user["id"], name, tags[0] if tags else None, servings, steps_json(steps), source_url, cooked_g))
        c.executemany("INSERT INTO recipe_tags(meal_id, meal) VALUES(?,?)", [(cur.lastrowid, m) for m in tags])
        c.executemany("INSERT INTO meal_items(meal_id, position, src_text, src_amount, src_unit, src_name, src_note, item_pkg_amount, item_pkg_unit, "
                      "item_was_amount, item_was_unit, item_est) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",
                      [(cur.lastrowid, i, *r) for i, r in enumerate(rows)])
        return meal_dict(c, own_meal(c, user["id"], cur.lastrowid))


@router.get("/meals/{meal_id}")
def get_meal(meal_id: int, user: CurrentUser):
    with db.conn() as c:
        return meal_dict(c, visible_meal(c, user["id"], meal_id), user)


def own_item(c, meal_id: int, item_id: int):
    row = c.execute("SELECT * FROM meal_items WHERE id=? AND meal_id=?", (item_id, meal_id)).fetchone()
    if not row:
        raise HTTPException(404, "Ingredient not found")
    return row


ITEM_KEYS = {"food_id", "amount", "unit", "skipped", "check", "remember"}


def check_item_body(body) -> None:
    if not isinstance(body, dict) or not body or set(body) - ITEM_KEYS:
        raise bad("Send food_id with amount and unit, food_id null, or skipped")
    if "skipped" in body and not isinstance(body["skipped"], bool):
        raise bad("skipped must be true or false")
    if "check" in body and (not isinstance(body["check"], bool) or body.get("food_id") is None):
        raise bad("check must be true or false and needs food_id")
    if "food_id" not in body and {"amount", "unit"} & body.keys():
        raise bad("Send food_id together with amount and unit")
    if "remember" in body and (not isinstance(body["remember"], bool) or body.get("food_id") is None):
        raise bad("remember must be true or false and needs food_id")


def _weighable(unit) -> bool:
    """A unit typed grams can become a weight of: count-like (clove, can, count) or a volume row unit (cup, tbsp, tsp, fl oz)."""
    try:
        return units.is_countlike(unit or "") or units.weight_unit(unit or "") in units.VOLUME_ROW_UNITS
    except ValueError:
        return False


def remember_weight(c, uid: int, item_id: int, food: dict, amount: float, unit: str, typed: bool, was: tuple | None = None) -> None:
    """Grams the user typed for a recipe line become their own weight of one unit of the food (a user food_units row), so the next
    line with that unit and food converts at once. Use Grams on the review screen kept the line (item_was_*): any match in a weight
    saves it. Enter Grams on Match Ingredients and the Estimated Weight tag send remember (typed): the row's amount before the
    change (was, 2 clove or 1 cup, when it was matched in such a unit), else the line's own, without a printed size."""
    if unit not in units.MASS:
        return
    it = c.execute("SELECT src_amount, src_unit, src_name, item_pkg_amount, item_was_amount, item_was_unit, item_est FROM meal_items WHERE id=?",
                   (item_id,)).fetchone()
    grams = amount * units.MASS[unit]
    if it["item_est"] and not typed:
        return  # an import estimate is not the user's weight; grams they type for it are (below)
    if it["item_was_amount"] and it["item_was_unit"]:
        n, line_unit = it["item_was_amount"], it["item_was_unit"]
    elif typed and was and was[0] and was[1] not in units.MASS and _weighable(was[1]):
        n, line_unit = was[0], was[1]
    elif typed and it["src_amount"] and it["item_pkg_amount"] is None and _weighable(it["src_unit"]):
        n, line_unit = it["src_amount"], it["src_unit"] or units.COUNT
    else:
        return
    wu = units.weight_unit(line_unit)
    if wu is None and units.parse_unit(line_unit) in units.PLAIN_COUNTS:
        wu = units.COUNT
    if wu == units.COUNT and units.size_hint(it["src_name"]):
        wu = units.size_hint(it["src_name"])  # "2 large eggs": the weight of one large
    if wu is not None and n > 0:
        save_unit_weight(c, food["id"], uid, wu, grams / n, "user")


def apply_item(c, item_id: int, body: dict, uid: int | None = None) -> None:
    """Match ({food_id, amount, unit, check?}), unmatch ({food_id: null}) and or skip ({skipped}) one checked row.
    A match clears skipped unless skipped is sent too; skipped is applied last. A change to what is in the pot (skip, unskip, or
    a new amount on a row that already counted) drops Claude's cooked weight estimate; matching or unmatching does not."""
    before = c.execute("SELECT meal_id, food_id, amount, unit, skipped, needs_check FROM meal_items WHERE id=?", (item_id,)).fetchone()
    t0 = table_cooked(c, before["meal_id"]) if before else None
    if "food_id" in body:  # v110: a match or unmatch is the decision, so the batch suggestion is used up
        c.execute("UPDATE meal_items SET proposal=NULL WHERE id=?", (item_id,))
    if "skipped" in body:  # the user's own skip or unskip replaces the seasoning guess
        c.execute("UPDATE meal_items SET auto_skip=NULL WHERE id=?", (item_id,))
    if "food_id" in body and body["food_id"] is None:
        row = c.execute("SELECT mi.src_text, mi.src_name, mi.amount, mi.unit, f.name FROM meal_items mi LEFT JOIN foods f ON f.id=mi.food_id "
                        "WHERE mi.id=?", (item_id,)).fetchone()
        if row and row["src_text"] is None and row["src_name"] is None and row["name"]:
            # A row of a recipe built by hand has no imported line. Unmatching must not leave a row with no name, so the food's
            # name and amount become its line, and the row can be searched again on Match Ingredients.
            c.execute("UPDATE meal_items SET src_text=?, src_name=?, src_amount=?, src_unit=? WHERE id=?",
                      (row["name"][:300], row["name"][:200], row["amount"], row["unit"], item_id))
        c.execute("UPDATE meal_items SET food_id=NULL, amount=NULL, unit=NULL, needs_check=0 WHERE id=?", (item_id,))
    elif "food_id" in body:
        food = need_food(c, whole_id(body["food_id"], "food_id"), uid)
        amount, unit = check_amount_unit(food, body.get("amount"), body.get("unit"))
        prior = c.execute("SELECT food_id, amount, unit, needs_check FROM meal_items WHERE id=?", (item_id,)).fetchone()
        was = (prior["amount"], prior["unit"]) if prior and prior["food_id"] == food["id"] and not prior["needs_check"] else None
        c.execute("UPDATE meal_items SET food_id=?, amount=?, unit=?, skipped=0, needs_check=? WHERE id=?",
                  (food["id"], amount, unit, int(body.get("check") is True), item_id))
        if uid is not None:
            undelete(c, uid, food["id"])  # picking a deleted food again for a recipe brings it back
            if body.get("check") is not True:
                remember_weight(c, uid, item_id, food, amount, unit, body.get("remember") is True, was)
        if body.get("remember") is True and body.get("check") is not True:
            c.execute("UPDATE meal_items SET item_est=NULL WHERE id=?", (item_id,))  # typed grams replace the import estimate
    if "skipped" in body:
        c.execute("UPDATE meal_items SET skipped=? WHERE id=?", (int(body["skipped"]), item_id))
    after = c.execute("SELECT food_id, amount, unit, skipped, needs_check FROM meal_items WHERE id=?", (item_id,)).fetchone()
    counted = lambda r: r["food_id"] is not None and not r["needs_check"]
    if before and after and (bool(before["skipped"]) != bool(after["skipped"]) or (
            counted(before) and counted(after) and (before["amount"], before["unit"]) != (after["amount"], after["unit"]))):
        drop_claude_estimate(c, before["meal_id"], t0)


@router.patch("/meals/{meal_id}/items/{item_id}")
def patch_meal_item(meal_id: int, item_id: int, user: CurrentUser, body: dict = Body(...)):
    """Match one ingredient ({food_id, amount, unit, check?}), unmatch it ({food_id: null}), or skip it ({skipped: bool}).
    check true attaches the food with an amount still to confirm (Check Amount); a match without check confirms it."""
    check_item_body(body)
    with db.conn() as c:
        writable_meal(c, user, meal_id)
        own_item(c, meal_id, item_id)
        apply_item(c, item_id, body, user["id"])
        touch_meal(c, meal_id)
        return meal_dict(c, writable_meal(c, user, meal_id), user)


@router.patch("/meals/{meal_id}/items")
def patch_meal_items(meal_id: int, user: CurrentUser, body: dict = Body(...)):
    """Several rows at once, all or nothing: {"items": [{"id", ...same body as one row}]} (1..100 rows, each id once).
    Used by Accept All, Skip All and Back on Match Ingredients (which writes the last saved state back)."""
    raw = body.get("items") if isinstance(body, dict) else None
    if not isinstance(raw, list) or not raw or len(raw) > MAX_IMPORT_ROWS:
        raise bad(f"items must be a list of 1 to {MAX_IMPORT_ROWS} rows")
    changes = []
    for i, it in enumerate(raw, 1):
        try:
            if not isinstance(it, dict):
                raise bad("must be an object with id")
            rest = {k: v for k, v in it.items() if k != "id"}
            check_item_body(rest)
            changes.append((whole_id(it.get("id"), "id"), rest))
        except HTTPException as e:
            raise HTTPException(e.status_code, f"row {i}: {e.detail}")
    if len({x[0] for x in changes}) != len(changes):
        raise bad("Each row may appear only once")
    with db.conn() as c:
        writable_meal(c, user, meal_id)
        for item_id, _ in changes:
            own_item(c, meal_id, item_id)
        for i, (item_id, rest) in enumerate(changes, 1):  # db.conn commits only when every row went through
            try:
                apply_item(c, item_id, rest, user["id"])
            except HTTPException as e:
                raise HTTPException(e.status_code, f"row {i}: {e.detail}")
        touch_meal(c, meal_id)
        return meal_dict(c, writable_meal(c, user, meal_id), user)


ADD_KEYS = {"src", "food_id", "amount", "unit", "check", "skipped", "position"}


@router.post("/meals/{meal_id}/items")
def add_meal_item(meal_id: int, user: CurrentUser, body: dict = Body(...)):
    """Add one ingredient row to my recipe (Match Ingredients). {"src": {text?, amount?, unit?, name, note?}} adds an unmatched line;
    "food_id" with "amount" and "unit" (and "check"?) attaches a food; both may be sent (Back on Match Ingredients puts a removed
    row back this way, with "skipped" and "position", the 0 based place in the list). The row goes last without a position.
    Answers the recipe plus "added", the new row's id."""
    if not body or set(body) - ADD_KEYS or ("src" not in body and "food_id" not in body):
        raise bad("Send src (the ingredient line) and or food_id with amount and unit")
    if "skipped" in body and not isinstance(body["skipped"], bool):
        raise bad("skipped must be true or false")
    if "check" in body and (not isinstance(body["check"], bool) or body.get("food_id") is None):
        raise bad("check must be true or false and needs food_id")
    if "food_id" not in body and {"amount", "unit"} & body.keys():
        raise bad("Send food_id together with amount and unit")
    src = import_row(body["src"]) if "src" in body else (None,) * 10
    pos = body.get("position")
    if pos is not None and (isinstance(pos, bool) or not isinstance(pos, int) or pos < 0):
        raise bad("position must be a whole number of 0 or more")
    with db.conn() as c:
        row = writable_meal(c, user, meal_id)
        t0 = table_cooked(c, meal_id)
        ids = [r["id"] for r in c.execute("SELECT id FROM meal_items WHERE meal_id=? ORDER BY position, id", (meal_id,))]
        if len(ids) >= MAX_IMPORT_ROWS:
            raise HTTPException(409, f"A recipe can have at most {MAX_IMPORT_ROWS} ingredients")
        food_id = amount = unit = None
        if body.get("food_id") is not None:
            food = need_food(c, whole_id(body["food_id"], "food_id"))
            amount, unit = check_amount_unit(food, body.get("amount"), body.get("unit"))
            food_id = food["id"]
            undelete(c, user["id"], food_id)
        cur = c.execute("INSERT INTO meal_items(meal_id, food_id, amount, unit, position, src_text, src_amount, src_unit, src_name, src_note,"
                        " item_pkg_amount, item_pkg_unit, item_was_amount, item_was_unit, item_est, skipped, needs_check) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                        (meal_id, food_id, amount, unit, len(ids), *src, int(body.get("skipped") is True), int(body.get("check") is True)))
        ids.insert(len(ids) if pos is None else min(pos, len(ids)), cur.lastrowid)
        c.executemany("UPDATE meal_items SET position=? WHERE id=?", [(i, x) for i, x in enumerate(ids)])
        drop_claude_estimate(c, meal_id, t0)
        touch_meal(c, meal_id)
        return {**meal_dict(c, writable_meal(c, user, meal_id), user), "added": cur.lastrowid}


@router.delete("/meals/{meal_id}/items/{item_id}")
def delete_meal_item(meal_id: int, item_id: int, user: CurrentUser):
    """Remove one ingredient row from my recipe. The last row cannot be removed (delete the recipe instead)."""
    with db.conn() as c:
        row = writable_meal(c, user, meal_id)
        t0 = table_cooked(c, meal_id)
        own_item(c, meal_id, item_id)
        if c.execute("SELECT COUNT(*) FROM meal_items WHERE meal_id=?", (meal_id,)).fetchone()[0] <= 1:
            raise HTTPException(409, "A recipe needs at least one ingredient. Delete the recipe instead.")
        c.execute("DELETE FROM meal_items WHERE id=?", (item_id,))
        drop_claude_estimate(c, meal_id, t0)
        touch_meal(c, meal_id)
        return meal_dict(c, writable_meal(c, user, meal_id), user)


@router.delete("/meals/{meal_id}/uncounted")
def delete_uncounted_items(meal_id: int, user: CurrentUser):
    """Save Without Them on Match Ingredients: remove every row that counts for nothing (unmatched, skipped, Check Amount).
    Nothing is kept for them, no text line either. At least one matched row must be left."""
    with db.conn() as c:
        row = writable_meal(c, user, meal_id)
        t0 = table_cooked(c, meal_id)
        if not c.execute("SELECT 1 FROM meal_items WHERE meal_id=? AND food_id IS NOT NULL AND skipped=0 AND needs_check=0", (meal_id,)).fetchone():
            raise bad("A recipe needs at least one ingredient. Match one, or keep the others to finish later.")
        c.execute("DELETE FROM meal_items WHERE meal_id=? AND NOT (food_id IS NOT NULL AND skipped=0 AND needs_check=0)", (meal_id,))
        drop_claude_estimate(c, meal_id, t0)
        touch_meal(c, meal_id)
        return meal_dict(c, writable_meal(c, user, meal_id), user)


def photo_prompt_due(c, row, mine: bool) -> bool:
    """True once per recipe, to its owner, right after a log: Allow Photos is on, the recipe has no photo (no upload and no link) and the
    prompt was not asked or dismissed before. Asking sets meals.photo_prompt_dismissed, so a second log, another device or a reload never asks again."""
    from . import photos
    if not mine or not photos.enabled() or row["photo"] or row["photo_url"] or row["photo_prompt_dismissed"]:
        return False
    c.execute("UPDATE meals SET photo_prompt_dismissed=1 WHERE id=?", (row["id"],))
    return True


@router.post("/meals/{meal_id}/log")
def log_meal(meal_id: int, user: CurrentUser, body: dict | None = Body(None)):
    body = body or {}
    day, meal = day_str(body.get("day")), pick(body.get("meal"), MEALS, "meal", nullable=True)
    with db.conn() as c:
        row = visible_meal(c, user["id"], meal_id)  # my recipe, or one shared with me: the entries are mine, the recipe is not changed
        gid, entries = log_recipe(c, user, row, day, meal, body)
        return {"entries": entries, "group": group_out(c, user["id"], gid), "photo_prompt": photo_prompt_due(c, row, row["user_id"] == user["id"])}


def log_recipe(c, user: dict, row, day: str, meal, body: dict) -> tuple[int, list]:
    """Log a recipe I can see as one recipe log (entry_groups row plus one entry per counted ingredient). body: amount and unit
    (one of the recipe's portions units, a share of the whole) and optional items (the checklist). Returns (group id, entries).
    Used by POST /api/meals/{id}/log and POST /api/entries/batch (Describe, v108)."""
    mine = row["user_id"] == user["id"]
    need_matched(c, row)
    md = meal_dict(c, row, user)
    # amount and unit: how much of the recipe (servings, pct of the recipe, or a yield unit), as a share of the whole.
    # With items (the checklist) they only name the portion of the recipe log; without either it is the whole recipe.
    given = "amount" in body or "unit" in body
    frac = recipe_fraction(md, body.get("amount"), body.get("unit")) if given else None
    if body.get("items") is not None:  # the client's checklist replaces the saved items
        items = parse_items(c, body["items"], user["id"])
    else:
        items = [(need_food(c, i["food_id"], user["id"]), i["amount"] if frac is None else round(i["amount"] * frac, 4), i["unit"]) for i in
                 c.execute("SELECT * FROM meal_items WHERE meal_id=? AND food_id IS NOT NULL AND skipped=0 AND needs_check=0 "
                           "ORDER BY position, id", (row["id"],))]
    if meal:  # logging a recipe with a meal counts toward that meal, and tags it when it is mine
        count_log(c, user["id"], row["id"], meal)
    amount, unit = (float(body["amount"]), body["unit"]) if given else (md["servings"], units.SERVING)
    gid = new_group(c, user["id"], day, meal, row["id"], row["name"], amount, unit, 1.0 if frac is None else frac, md["portions"])
    entries = [log_entry(c, user["id"], f, a, u, day, meal, gid, revive=mine) for f, a, u in items]
    return gid, entries


# ---------- saved screen: favorites, recipes and my foods ----------

NUTRITION = ("serving_amount", "serving_unit", "serving_g", "serving_ml", "kcal", "carbs", "protein", "fat", *MICROS, "kcal_estimated")
FOOD_EDITABLE = ("name", "brand", "barcode", "label_text", *NUTRITION)
BODY_EDITABLE = tuple(k for k in FOOD_EDITABLE if k != "kcal_estimated")  # the flag is worked out here, never sent
IN_USE = "(EXISTS(SELECT 1 FROM entries WHERE food_id=f.id) OR EXISTS(SELECT 1 FROM meal_items WHERE food_id=f.id))"


@router.get("/saved")
def get_saved(user: CurrentUser):
    uid = user["id"]
    with db.conn() as c:
        tags = favorite_tags(c, uid)
        favs = c.execute(f"SELECT f.* FROM favorites v JOIN foods f ON f.id=v.food_id WHERE v.user_id=? AND {VISIBLE} "
                         "ORDER BY f.name COLLATE NOCASE, f.id", (uid, uid)).fetchall()
        recipes = c.execute("SELECT * FROM meals WHERE user_id=? AND deleted_at IS NULL ORDER BY name COLLATE NOCASE, id", (uid,)).fetchall()
        mine = c.execute(f"SELECT f.*, {IN_USE} AS in_use FROM foods f WHERE ((f.created_by=? AND f.source IN ('custom','ai')) "
                         f"OR f.source='pantry') AND {VISIBLE} ORDER BY f.name COLLATE NOCASE, f.id", (uid, uid)).fetchall()
        mine = list(filter(owner_of(c, uid), mine))  # my custom and Claude foods, and my household's Pantry
        return {"favorites": [{"food": food_dict(r), "meals": tags.get(r["id"], [])} for r in favs],
                "recipes": [meal_dict(c, r) for r in recipes],
                "foods": [{**food_dict(r), "in_use": bool(r["in_use"])} for r in mine]}


def own_food(c, uid: int, food_id: int):
    row = c.execute(f"SELECT f.*, {IN_USE} AS in_use FROM foods f WHERE f.id=?", (food_id,)).fetchone()
    if not row:
        raise HTTPException(404, "Food not found")
    if not owns_food(c, uid, row):
        raise HTTPException(403, "Only the person who created a custom food, or the household that owns a Pantry food, "
                                 "can change or delete it")
    return row


@router.patch("/foods/{food_id}")
def patch_food(food_id: int, user: CurrentUser, body: dict = Body(...)):
    """Edit my own custom food. Entries and recipes use the food live, so once it is used only the name,
    brand, barcode and label text can change; nutrition and serving stay as they were logged."""
    if not set(BODY_EDITABLE) & body.keys():
        raise bad("Nothing to update")
    with db.conn() as c:
        row = own_food(c, user["id"], food_id)
        old = food_dict(row)
        merged = {**old, **{k: body[k] for k in BODY_EDITABLE if k in body}, "kcal_estimated": False}
        if old["kcal_estimated"] and "kcal" in body and merged["kcal"] not in (None, "") and number(merged["kcal"], "kcal") == old["kcal"]:
            merged["kcal"] = None  # the shown estimate was left alone: keep it an estimate, worked out again from the macros
        new = normalize_food(merged, (row["source"],))  # a typed calorie value (even 0) clears the estimate flag
        if row["in_use"] and any(new[k] != old[k] for k in NUTRITION):
            raise HTTPException(409, "This food is already in your log or a recipe, so its serving and nutrition can no longer change. "
                                     "You can still rename it.")
        cols = [k for k in FOOD_EDITABLE]
        c.execute(f"UPDATE foods SET {', '.join(k + '=?' for k in cols)} WHERE id=?", [int(new[k]) if k == "kcal_estimated" else new[k] for k in cols] + [food_id])
        estimated = [k for k in (row["ai_micros"] or "").split(",") if k in MICROS and new[k] == old[k]]  # an edited value is mine now
        c.execute("UPDATE foods SET ai_micros=? WHERE id=?", (",".join(estimated), food_id))
        return need_food(c, food_id)


def serving_ratio(old: dict, new: dict) -> float | None:
    """Factor that turns the source's per serving values into values for the stored serving, or None when the
    two servings cannot be compared (then nothing is copied)."""
    if old["serving_unit"] == new["serving_unit"] and abs(old["serving_amount"] - new["serving_amount"]) <= 0.01 * old["serving_amount"]:
        return 1.0
    for key in ("serving_g", "serving_ml"):
        if old.get(key) and new.get(key):
            return old[key] / new[key]
    return None


CLAUDE_CAP_NOTE = "Monthly Claude limit reached, so Claude did not fill the rest"
CLAUDE_FAIL_NOTE = "Claude could not fill the rest just now"


def claude_fill_ready(uid: int) -> tuple:
    """(source, key) when Claude may fill missing micronutrients for this user: the administrator allows Claude typed lookups
    (ai_allow_lookup) and a key is usable. (None, "") otherwise (silent fallback). Callers only ask when the user chose
    Search Then Claude for this run (claude=1); Full Claude Use only changes which choice is the default on the client."""
    from . import ai  # lazy: ai is optional
    return ai.auto_ready(uid, "lookup")


def lookup_origin(food: dict) -> dict:
    """The food as lookup.refresh_kind and lookup.refresh should see it. A Pantry food added from Search Database keeps its
    origin folded into source_id ("{household_id}:{off|fdc}:{original id}", see pantry.origin_key), which stays as stored
    for dedup and restore; here it is split back into source off or fdc and the original id. Any other food is unchanged."""
    if food.get("source") != "pantry":
        return food
    parts = str(food.get("source_id") or "").split(":", 2)
    if len(parts) == 3 and parts[0].isdigit() and parts[1] in ("off", "fdc") and parts[2].strip():
        return {**food, "source": parts[1], "source_id": parts[2].strip()}
    return food


def _names(keys) -> str:
    return ", ".join("calories" if k == "kcal" else MICRO_INFO[k][0].lower() for k in keys)


@router.post("/foods/{food_id}/refresh-nutrients")
async def refresh_nutrients(food_id: int, user: CurrentUser, claude: bool = False):
    """Look a saved food up again in its source and fill ONLY micronutrients that are null. Existing values,
    calories, macros and the name never change, so this is safe for foods already in logs or recipes.
    Foods from Open Food Facts or USDA are shared and any user may refresh them; custom and AI foods only by their creator.
    A Pantry food added from Search Database is looked up in its origin (lookup_origin), by its household's members.
    claude=1 (Search Then Claude, chosen per run; the default when Full Claude Use is on): when the lookup switch is on and a key is usable,
    Claude estimates what the source left blank (one request, inside the monthly cap), marked in foods.ai_micros. Otherwise it is ignored.
    Without claude=1 Claude is never called (Search Only), even with Full Claude Use on."""
    with db.conn() as c:
        row = c.execute("SELECT id, source FROM foods WHERE id=?", (food_id,)).fetchone()
        if not row:
            raise HTTPException(404, "Food not found")
        if row["source"] in OWNED_SOURCES:  # custom and Claude by their creator, Pantry by its household, Whole Foods by nobody
            own_food(c, user["id"], food_id)
        food = need_food(c, food_id)
    source, key = claude_fill_ready(user["id"]) if claude else (None, "")
    origin = lookup_origin(food)
    kind = lookup.refresh_kind(origin)
    if kind is None and source is None:
        raise bad("This food has no source ID or barcode, so there is nothing to look up")
    if all(food[k] is not None for k in MICROS) and not food["kcal_estimated"]:
        await ensure_portions(food)  # still read household measures a food saved before them never got
        return {"food": food, "filled": [], "message": "This food already has every nutrient"}
    filled, note = [], ""
    if kind is not None:
        res = await lookup.refresh(origin)
        if res.get("error") == "rate_limited":
            raise HTTPException(429, res["note"])
        if res.get("error"):
            raise HTTPException(502, res["note"])
        found = res.get("food")
        ratio = serving_ratio(food, found) if found else None
        if found and ratio is None and source is None:
            raise HTTPException(409, "The source lists a different serving size, so its values were not copied")
        if not found:
            note = res.get("note") or ""
        with db.conn() as c:
            if found and found.get("portions") is not None and origin["source"] in ("fdc", "off") and found.get("source") == origin["source"]:
                save_portions(c, food_id, origin["source"], found["portions"])  # backfill household measures (clove, cup, can)
            if found and ratio is not None and food["kcal_estimated"] and not found["kcal_estimated"]:  # a real energy value replaces an estimate
                if c.execute("UPDATE foods SET kcal=?, kcal_estimated=0 WHERE id=? AND (kcal_estimated=1 OR kcal=0)",
                             (r2(found["kcal"] * ratio), food_id)).rowcount:
                    filled.append("kcal")
            for k in MICROS if found and ratio is not None else ():
                v = found.get(k)
                if food[k] is None and isinstance(v, (int, float)) and v >= 0:
                    if c.execute(f"UPDATE foods SET {k}=? WHERE id=? AND {k} IS NULL", (r2(v * ratio), food_id)).rowcount:
                        filled.append(k)
            food = need_food(c, food_id)
    out = {"filled": filled}
    missing = [k for k in MICROS if food[k] is None]
    if source is not None and missing:
        out.update(await claude_fill(user["id"], source, key, food, missing))
    with db.conn() as c:
        updated = need_food(c, food_id)
    by_claude = out.get("claude_filled", [])
    parts = []
    if filled:
        parts.append("Filled " + _names(filled))
    if by_claude:
        parts.append("Claude estimated " + _names(by_claude))
    if parts:
        msg = ". ".join(parts)
    elif kind is None:
        msg = "Claude had no estimate for this food"
    else:
        msg = note or "The source has no more data for this food"
    if out.get("claude_note"):
        msg += ". " + out["claude_note"]
    return {"food": updated, **out, "filled": filled + by_claude, "message": msg}


async def claude_fill(uid: int, source: str, key: str, food: dict, missing: list[str]) -> dict:
    """Claude's estimate for the still blank micronutrients, written only where the value is still null and marked in
    foods.ai_micros. Never raises: the cap gives claude_note CLAUDE_CAP_NOTE, any other failure CLAUDE_FAIL_NOTE."""
    from . import ai
    try:
        r = await ai.fill_micros(uid, source, key, food, missing)
    except HTTPException as exc:
        return {"claude_filled": [], "claude_note": CLAUDE_CAP_NOTE if exc.status_code == 429 else CLAUDE_FAIL_NOTE,
                "claude_capped": exc.status_code == 429}
    done = []
    with db.conn() as c:
        for k, v in r["values"].items():
            if c.execute(f"UPDATE foods SET {k}=? WHERE id=? AND {k} IS NULL", (r2(v), food["id"])).rowcount:
                done.append(k)
        if done:
            row = c.execute("SELECT ai_micros FROM foods WHERE id=?", (food["id"],)).fetchone()
            have = [k for k in (row["ai_micros"] or "").split(",") if k in MICROS]
            c.execute("UPDATE foods SET ai_micros=? WHERE id=?", (",".join(k for k in MICROS if k in have or k in done), food["id"]))
    return {"claude_filled": done, "claude_note": None, "claude_capped": False, "cost": r.get("cost"),
            "used_this_month": r.get("used_this_month"), "cap": r.get("cap")}


@router.delete("/foods/{food_id}")
def delete_food(food_id: int, user: CurrentUser):
    """Soft delete. The food leaves my lists, search, favorites, picker and Saved, but nothing is removed: log entries and recipe
    rows keep it, so history and totals never change. A shared Open Food Facts or USDA food, or anyone else's food, is only hidden
    for me. A custom or Claude food I created is hidden for everyone, but only when no other user has it in favorites, entries or
    recipes; otherwise it is hidden for me alone. Logging, favoriting or scanning it again brings it back, and so does the answer's undo
    token (POST /api/undo), which also puts back its favorite, meal tags and hidden state."""
    uid = user["id"]
    with db.conn() as c:
        row = c.execute("SELECT * FROM foods WHERE id=?", (food_id,)).fetchone()
        if not row:
            raise HTTPException(404, "Food not found")
        before = food_lists(c, uid, food_id)
        for table in ("favorites", "favorite_tags", "hidden_foods"):
            c.execute(f"DELETE FROM {table} WHERE user_id=? AND food_id=?", (uid, food_id))
        c.execute("INSERT OR IGNORE INTO deleted_foods(user_id, food_id) VALUES(?,?)", (uid, food_id))
        everyone = False
        if owns_food(c, uid, row):  # my custom or Claude food, or my household's Pantry food
            others = c.execute("SELECT 1 FROM favorites WHERE food_id=? AND user_id<>? UNION ALL "
                               "SELECT 1 FROM entries WHERE food_id=? AND user_id<>? UNION ALL "
                               "SELECT 1 FROM meal_items mi JOIN meals m ON m.id=mi.meal_id WHERE mi.food_id=? AND m.user_id<>? LIMIT 1",
                               (food_id, uid, food_id, uid, food_id, uid)).fetchone()
            if not others:
                c.execute("UPDATE foods SET deleted=1 WHERE id=?", (food_id,))
                everyone = True
        token = stash(c, uid, "food", before)
    return {"deleted": food_id, "everyone": everyone, "undo": token}
