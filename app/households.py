"""Households (v109): who shares a Pantry.

One household per user, enforced by the UNIQUE on household_members.user_id. Creating or joining a household while in
another moves the user (no error). A user can only move themselves; administrators can move anyone. A household is kept
when its last member leaves, so its Pantry rows still point at it and anyone with the join code can come back to them.
"""
from __future__ import annotations

import secrets
import sqlite3
from typing import Annotated, Optional

from fastapi import APIRouter, Body, Depends, HTTPException

from . import config, db, deps

router = APIRouter(prefix="/api", dependencies=[Depends(deps.current_user)])
CurrentUser = Annotated[dict, Depends(deps.current_user)]
Admin = Annotated[dict, Depends(deps.require_admin)]

CODE_CHARS = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"  # no 0/O, 1/I/L
CODE_LEN = 8
MAX_NAME = 100

SCHEMA = """
CREATE TABLE IF NOT EXISTS households(
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, created_by INTEGER NOT NULL REFERENCES users(id),
  created_at TEXT DEFAULT CURRENT_TIMESTAMP, join_code TEXT NOT NULL UNIQUE);
CREATE TABLE IF NOT EXISTS household_members(
  household_id INTEGER NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL UNIQUE REFERENCES users(id),
  joined_at TEXT DEFAULT CURRENT_TIMESTAMP, PRIMARY KEY(household_id, user_id));
"""

# Columns added after v109, migrated in place on older databases (fixed strings only). None yet.
HOUSEHOLD_COLUMNS: tuple[tuple[str, str], ...] = ()


def init(c: sqlite3.Connection) -> None:
    c.executescript(SCHEMA)
    cols = {r[1] for r in c.execute("PRAGMA table_info(households)")}
    for name, ddl in HOUSEHOLD_COLUMNS:
        if name not in cols:
            c.execute(f"ALTER TABLE households ADD COLUMN {name} {ddl}")


# ---------------------------------------------------------------- helpers (also used by pantry)

def household_id(c: sqlite3.Connection, user_id: int) -> Optional[int]:
    """The user's household id, or None when they are in none."""
    row = c.execute("SELECT household_id FROM household_members WHERE user_id=?", (user_id,)).fetchone()
    return row[0] if row else None


def move(c: sqlite3.Connection, user_id: int, hid: int) -> None:
    """Put the user in household hid, out of any other."""
    c.execute("DELETE FROM household_members WHERE user_id=?", (user_id,))
    c.execute("INSERT INTO household_members(household_id, user_id) VALUES (?,?)", (hid, user_id))


def create(c: sqlite3.Connection, name: str, user_id: int) -> int:
    """A new household with a fresh join code and the user moved into it as its only member."""
    while True:
        code = "".join(secrets.choice(CODE_CHARS) for _ in range(CODE_LEN))
        if not c.execute("SELECT 1 FROM households WHERE join_code=?", (code,)).fetchone():
            break
    hid = c.execute("INSERT INTO households(name, created_by, join_code) VALUES (?,?,?)",
                    (name, user_id, code)).lastrowid
    move(c, user_id, hid)
    return hid


def describe(c: sqlite3.Connection, hid: int) -> dict:
    row = c.execute("SELECT id, name, join_code FROM households WHERE id=?", (hid,)).fetchone()
    members = c.execute("SELECT u.id, u.username, u.display_name FROM household_members m JOIN users u ON u.id=m.user_id "
                        "WHERE m.household_id=? ORDER BY m.joined_at, u.id", (hid,)).fetchall()
    return {"id": row["id"], "name": row["name"], "join_code": row["join_code"], "members": [dict(m) for m in members]}


def _field(body, key: str):
    if not isinstance(body, dict) or body.get(key) is None:
        raise HTTPException(400, f"Missing field: {key}")
    return body[key]


def _name(body) -> str:
    name = _field(body, "name")
    if not isinstance(name, str) or not name.strip():
        raise HTTPException(400, "name must be a non-empty string")
    if len(name.strip()) > MAX_NAME:
        raise HTTPException(400, f"name must be at most {MAX_NAME} characters")
    return name.strip()


def _need(c: sqlite3.Connection, hid: int) -> None:
    if not c.execute("SELECT 1 FROM households WHERE id=?", (hid,)).fetchone():
        raise HTTPException(404, "Household not found")


# ---------------------------------------------------------------- user routes

@router.post("/households")
def create_household(user: CurrentUser, body: dict = Body(...)):
    name = _name(body)
    with db.conn() as c:
        return describe(c, create(c, name, user["id"]))


@router.post("/households/join")
def join_household(user: CurrentUser, body: dict = Body(...)):
    code = _field(body, "join_code")
    if not isinstance(code, str):
        raise HTTPException(400, "join_code must be a string")
    with db.conn() as c:
        row = c.execute("SELECT id FROM households WHERE join_code=?", (code.strip().upper(),)).fetchone()
        if not row:
            raise HTTPException(404, "No household has that join code")
        move(c, user["id"], row["id"])
        return describe(c, row["id"])


@router.get("/households/mine")
def my_household(user: CurrentUser):
    """The user's household, or null when they are in none."""
    with db.conn() as c:
        hid = household_id(c, user["id"])
        return describe(c, hid) if hid else None


@router.delete("/households/{hid}/leave")
def leave_household(hid: int, user: CurrentUser):
    with db.conn() as c:
        if not c.execute("DELETE FROM household_members WHERE household_id=? AND user_id=?", (hid, user["id"])).rowcount:
            raise HTTPException(404, "You are not in that household")
    return {"ok": True}


# ---------------------------------------------------------------- admin routes

@router.get("/admin/households")
def admin_list(admin: Admin):
    """Every household and its members, for the admin Households section."""
    with db.conn() as c:
        return [describe(c, r["id"]) for r in c.execute("SELECT id FROM households ORDER BY name, id").fetchall()]


@router.post("/admin/households/{hid}/members")
def admin_add(hid: int, admin: Admin, body: dict = Body(...)):
    uid = _field(body, "user_id")
    if not isinstance(uid, int) or isinstance(uid, bool):
        raise HTTPException(400, "user_id must be a whole number")
    with db.conn() as c:
        _need(c, hid)
        if not c.execute("SELECT 1 FROM users WHERE id=?", (uid,)).fetchone():
            raise HTTPException(404, "User not found")
        move(c, uid, hid)
        config.audit(c, admin["id"], "household_add", f"user {uid}", f"household {hid}")
        return describe(c, hid)


@router.delete("/admin/households/{hid}/members/{uid}")
def admin_remove(hid: int, uid: int, admin: Admin):
    with db.conn() as c:
        _need(c, hid)
        if not c.execute("DELETE FROM household_members WHERE household_id=? AND user_id=?", (hid, uid)).rowcount:
            raise HTTPException(404, "That user is not in this household")
        config.audit(c, admin["id"], "household_remove", f"user {uid}", f"household {hid}")
        return describe(c, hid)
