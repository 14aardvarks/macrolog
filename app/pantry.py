"""Pantry and Whole Foods (v109): foods rows with source 'pantry' (a household's own items, household_id set) or 'whole'
(the shared reference set, household_id null). Adds foods.household_id and the one-time reclassify, and the Pantry API:
the household's list, Search Database (the only place the app calls Open Food Facts and USDA live) and adding a food.
The Whole Foods seed comes later.

Run after core.init (the foods table must exist). Calls households.init itself so the order between the two never matters.
"""
from __future__ import annotations

import asyncio
import sqlite3
from typing import Annotated

from fastapi import APIRouter, Body, Depends, HTTPException

from . import core, db, deps, households, lookup

router = APIRouter(prefix="/api/pantry", dependencies=[Depends(deps.current_user)])
CurrentUser = Annotated[dict, Depends(deps.current_user)]

FIRST_HOUSEHOLD = "Household"
NO_HOUSEHOLD = "You are not in a household yet. Create or join one to have a Pantry."
NOT_FOUND = "Nothing found in Open Food Facts or USDA FoodData Central."
USDA_LIMITED = "USDA FoodData Central is busy right now (rate limit), so only Open Food Facts results are shown."
DATABASES = ("all", "off", "fdc")
SEARCH_LIMIT = 8


def init(c: sqlite3.Connection) -> None:
    households.init(c)
    if "household_id" not in {r[1] for r in c.execute("PRAGMA table_info(foods)")}:  # databases made before v109
        c.execute("ALTER TABLE foods ADD COLUMN household_id INTEGER REFERENCES households(id)")
    c.execute("CREATE INDEX IF NOT EXISTS foods_household ON foods(household_id)")
    reclassify_once(c)


def reclassify_once(c: sqlite3.Connection) -> None:
    """First boot after the v109 upgrade only: put every user in one household and turn the foods they created into that
    household's Pantry, so nothing already logged goes dark. Foods created by nobody are left as they are. Gated on there
    being no households and no members yet; households are never deleted, so this cannot fire again even if everyone
    later leaves theirs. With no users yet it waits for a boot that has some."""
    if c.execute("SELECT 1 FROM household_members UNION ALL SELECT 1 FROM households LIMIT 1").fetchone():
        return
    users = [r[0] for r in c.execute("SELECT id FROM users ORDER BY is_admin DESC, id")]
    if not users:
        return
    hid = households.create(c, FIRST_HOUSEHOLD, users[0])
    for uid in users[1:]:
        households.move(c, uid, hid)
    c.execute("UPDATE foods SET source='pantry', household_id=? WHERE source NOT IN ('pantry','whole') "
              "AND created_by IN (SELECT user_id FROM household_members WHERE household_id=?)", (hid, hid))


# ---------------------------------------------------------------- Pantry API

def need_household(c: sqlite3.Connection, uid: int) -> int:
    hid = households.household_id(c, uid)
    if hid is None:
        raise HTTPException(400, NO_HOUSEHOLD)
    return hid


def origin_key(hid: int, source, source_id) -> str | None:
    """source_id of a Pantry food added from Search Database: the household plus where it came from, so adding the same
    Open Food Facts or USDA item twice gives back the household's row, and two households never share one."""
    return f"{hid}:{source}:{source_id}" if source in ("off", "fdc") and source_id else None


def pantry_item(c: sqlite3.Connection, row) -> dict:
    """core.food_dict (the food shape used everywhere) plus who added it, when, and whether it is in use."""
    by = row["created_by"]
    return {**core.food_dict(row), "in_use": bool(row["in_use"]), "added_at": row["created_at"],
            "added_by": {"id": by, "name": core.owner_name(c, by)} if by is not None else None}


def pantry_rows(c: sqlite3.Connection, uid: int, hid: int, food_id: int | None = None) -> list:
    one = " AND f.id=?" if food_id is not None else ""
    return c.execute(f"SELECT f.*, {core.IN_USE} AS in_use FROM foods f WHERE f.source='pantry' AND f.household_id=? "
                     f"AND {core.VISIBLE}{one} ORDER BY f.name COLLATE NOCASE, f.id",
                     [hid, uid, *([food_id] if food_id is not None else [])]).fetchall()


@router.get("")
def list_pantry(user: CurrentUser):
    """The caller's household Pantry, by name. No household: an empty list with a note, never an error."""
    uid = user["id"]
    with db.conn() as c:
        hid = households.household_id(c, uid)
        if hid is None:
            return {"household": None, "foods": [], "note": NO_HOUSEHOLD}
        name = c.execute("SELECT name FROM households WHERE id=?", (hid,)).fetchone()["name"]
        return {"household": {"id": hid, "name": name}, "foods": [pantry_item(c, r) for r in pantry_rows(c, uid, hid)]}


def mark_in_pantry(c: sqlite3.Connection, hid: int, foods: list) -> list:
    """Candidates with pantry_id set to the household's row already added from the same item (or with the same barcode)."""
    for f in foods:
        key = origin_key(hid, f.get("source"), f.get("source_id"))
        row = c.execute("SELECT id FROM foods WHERE source='pantry' AND household_id=? AND deleted=0 AND "
                        "(source_id=? OR (barcode IS NOT NULL AND barcode=?)) ORDER BY id LIMIT 1",
                        (hid, key, f.get("barcode"))).fetchone()
        f["pantry_id"] = row["id"] if row else None
    return foods


@router.get("/search_database")
async def search_database(user: CurrentUser, q: str = "", source: str = "all"):
    """Search Database: Open Food Facts and USDA FoodData Central text search, live. Candidates are lookup's Food objects
    (source off or fdc, no id), nothing is saved; POST one back to /api/pantry to add it."""
    if source not in DATABASES:
        raise HTTPException(400, "source must be all, off or fdc")
    with db.conn() as c:
        hid = need_household(c, user["id"])
    q = q.strip()
    if not q:
        return {"results": []}
    state: dict = {}
    off = lookup.search_off(q, SEARCH_LIMIT) if source in ("all", "off") else asyncio.sleep(0, [])
    fdc = lookup.search(q, SEARCH_LIMIT, state=state) if source in ("all", "fdc") else asyncio.sleep(0, [])
    off_foods, fdc_foods = await asyncio.gather(off, fdc)
    results = [f for f in [*off_foods, *fdc_foods] if f]
    with db.conn() as c:
        results = mark_in_pantry(c, hid, results)
    out: dict = {"results": results}
    if state.get("limited"):
        out["note"] = USDA_LIMITED
    elif not results:
        out["note"] = NOT_FOUND
    return out


@router.get("/search_database/barcode/{code}")
async def search_database_barcode(code: str, user: CurrentUser):
    """Search Database by a scanned barcode: Open Food Facts, then USDA branded foods, live. Nothing is saved."""
    with db.conn() as c:
        hid = need_household(c, user["id"])
    found = await lookup.barcode(code)
    results = [found["food"]] if found.get("food") else []
    with db.conn() as c:
        results = mark_in_pantry(c, hid, results)
    return {"results": results, "note": found.get("note") or "", "valid": bool(found.get("valid"))}


@router.post("")
async def add_to_pantry(user: CurrentUser, body: dict = Body(...)):
    """Add a Search Database candidate (source off or fdc, as search_database returned it) or a manual entry (any other or
    no source) to the household's Pantry. Validated by core.normalize_food and stored by core.save_food as source pantry.
    The same candidate added again gives back the household's existing row (brought back if it was deleted).
    A candidate's household measures (clove, cup, can) are read from its source once, like core.ensure_portions."""
    uid = user["id"]
    with db.conn() as c:
        hid = need_household(c, uid)
    origin = body.get("source") if body.get("source") in ("off", "fdc") else "custom"
    food = core.normalize_food({**body, "source": origin}, (origin,))  # off and fdc keep a lookup kcal_estimated flag
    origin_id = food["source_id"]
    food["source"], food["source_id"] = "pantry", origin_key(hid, origin, origin_id)
    with db.conn() as c:
        before = c.execute("SELECT id FROM foods WHERE source='pantry' AND source_id=?", (food["source_id"],)).fetchone() \
            if food["source_id"] else None
        saved = core.save_food(c, food)
        c.execute("UPDATE foods SET household_id=?, created_by=? WHERE id=? AND household_id IS NULL", (hid, uid, saved["id"]))
        core.undelete(c, uid, saved["id"])
    fresh = before is None
    if fresh and origin in ("off", "fdc"):
        found = await lookup.portions({"source": origin, "source_id": origin_id})
        if found is not None:
            with db.conn() as c:
                core.save_portions(c, saved["id"], origin, found)
    with db.conn() as c:
        row, = pantry_rows(c, uid, hid, saved["id"])
        return {**pantry_item(c, row), "added": fresh}
