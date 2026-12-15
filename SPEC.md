# Macrolog spec (v0.1, milestone 1)

Small self-hosted calorie and macro tracker for two household users. Fast to use (pick up, enter, put down),
standalone (works with no Claude), Claude optional. Keep it SMALL. No npm, no bundler, no framework.

Stack: Python 3.12, FastAPI, stdlib sqlite3, httpx. Frontend is plain HTML/CSS/ES modules served from app/static.
Dependencies: the user said use extra libraries freely if they make it work better. Prefer the lean defaults (fastapi, uvicorn, httpx,
itsdangerous, python-multipart, authlib; frontend vanilla JS) but add a well maintained library, Python or vendored JS, whenever it is the more reliable
or more compatible choice (for example a proper barcode decoder, a password hashing library, or a frontend helper). Every added library must be listed in
requirements.txt (or vendored with its license text in app/static/vendor/), pinned with a lower bound, and mentioned in your final report. Tests use pytest
and pytest-asyncio (asyncio_mode=auto). Priority order is works correctly, then compatible, then small.

## File ownership (agents must only edit files they own)

| Owner | Files |
|---|---|
| manager | SPEC.md, app/db.py, app/deps.py, app/main.py, pytest.ini |
| units | app/units.py, tests/test_units.py |
| lookup | app/lookup.py, tests/test_lookup.py |
| auth | app/auth.py, app/auth_cli.py, tests/test_auth.py |
| admin | app/admin.py, app/config.py, tests/test_admin.py, tests/test_config.py, tests/test_ai_keys.py, tests/conftest.py |
| core | app/core.py, tests/test_core.py |
| ai | app/ai.py, tests/test_ai.py |
| frontend | app/static/* (index.html, style.css, js/*.js, sw.js, manifest.webmanifest, icon.svg), tests/ui/* |
| infra | Dockerfile, docker-compose.yml, .env.example, requirements.txt, README.md, LICENSE, .gitignore |
| pantry | app/pantry.py, app/households.py, tests/test_pantry.py, tests/test_households.py |

Siblings are being written at the same time by other agents. Code against the signatures below. In your own tests, stub or
monkeypatch other modules; do not wait for them and do not write their files. Never edit someone else's file; report problems
in your final message instead.

## Shared pieces (written by manager, already present)

- `app/db.py`: `conn()` context manager (sqlite3, row_factory=Row, foreign_keys on, WAL, commits on exit), `init_shared(c)` creates the
  `users` table. Each module exposes `init(c)` that creates its own tables with CREATE TABLE IF NOT EXISTS. DB path from env `DB_PATH`
  (default `data/macrolog.db`), read at call time so tests can monkeypatch it.
- `app/deps.py`: `current_user(request) -> dict` FastAPI dependency returning `{"id", "username", "display_name", "is_admin"}`;
  raises 401 when signed out, when the session version is stale, or when the user is disabled.
  It reads `request.session["uid"]`. Tests override it with `app.dependency_overrides[deps.current_user]`.
  `require_admin` depends on `current_user` and raises 403 unless `is_admin`.
- `app/main.py`: creates the app, adds Starlette SessionMiddleware (secret from env `SECRET_KEY`, cookie `macrolog_session`,
  SameSite=Lax, max_age 90 days, https_only when env `COOKIE_SECURE=1`), calls every module `init(c)` on startup, includes routers
  `auth.router`, `core.router`, `ai.router`, and mounts app/static at `/` (index.html served for unknown non-/api paths).
  Each router already carries its own prefix. Routers must be named `router`.

users table: `id INTEGER PK, username TEXT UNIQUE NOT NULL, display_name TEXT, password_hash TEXT NULL, oidc_sub TEXT NULL, oidc_iss TEXT NULL (UNIQUE index on (coalesce(oidc_iss,''), oidc_sub); an SSO identity is the pair; NULL iss matches the issuer in effect until stamped at the next SSO sign-in),
email TEXT NULL, created_at TEXT DEFAULT CURRENT_TIMESTAMP, session_version INTEGER NOT NULL DEFAULT 0,
is_admin INTEGER NOT NULL DEFAULT 0, disabled INTEGER NOT NULL DEFAULT 0, use_global_ai INTEGER NOT NULL DEFAULT 1`.
Columns added later are migrated in place by `db.init_shared` (PRAGMA table_info, ALTER TABLE ADD COLUMN).
`session_version` is bumped on password reset, disable and demotion, which ends every existing session of that user.

## Food object (everywhere)

Nutrients are PER LABEL SERVING.
```
{ id?, source: "off"|"fdc"|"custom"|"ai", source_id?, barcode?, name, brand?,
  serving_amount: float,          # the label amount, e.g. 2
  serving_unit: str,              # canonical unit (below) or a count word like "slice", "piece", "cookie"
  serving_g: float|null,          # grams per label serving if known
  serving_ml: float|null,         # millilitres per label serving if known
  label_text: str,                # as printed, e.g. "2 tbsp (30 g)"
  kcal, carbs, protein, fat: float,
  fiber, sugars, saturated_fat: float|null (g), sodium, cholesterol, potassium, calcium, iron: float|null (mg),
  vitamin_d: float|null (mcg),       # micronutrients: null means unknown, never zero
  kcal_estimated: bool }             # kcal was worked out from the macros, see Estimated calories
```
Estimated calories (one place on the server, `units.estimate_kcal` and `units.resolve_kcal`): kcal = 4*protein + 4*max(carbs - fiber, 0) + 2*fiber + 9*fat
per the same basis. `resolve_kcal(kcal, carbs, protein, fat, fiber)` returns (kcal, estimated): a positive value always wins; None, or 0 beside
macros worth at least KCAL_ZERO_FLOOR (5) kcal, becomes the estimate with estimated true; 0 beside zero or tiny macros stays a real 0, and
no energy and no macros stays None (the lookup returns no food). Lookup: OFF tries energy-kcal_serving, energy-kcal_100g, energy-kj and energy
(kJ divided by 4.184, serving then 100 g) and takes the first positive one (a 0 never hides a kJ value), then falls back to the estimate;
FDC also reads kJ (nutrient 268) and accepts a hit with macros but no energy. Storage: foods.kcal_estimated and entries.kcal_estimated
(INTEGER NOT NULL DEFAULT 0, added by core.init, nothing rewritten). `food_dict` and `entry_dict` apply resolve_kcal at read time to foods and
entries from off and fdc whose flag is 0, so older rows with kcal 0 beside macros read as estimated (the stored row stays as it was);
log_entry and macros() carry the flag (macros() returns kcal_estimated, recipe items, recipes (kcal_estimated: any counted row) and
/api/day entries too; a recipe log is estimated when any part is), and /api/day totals sum the resolved values. normalize_food accepts blank
calories (estimate, flagged) and honors a client kcal_estimated only for off and fdc foods; PATCH /api/foods works the flag out itself: a typed
calorie value (even 0) clears it, the shown estimate sent back unchanged keeps it and is worked out again from the macros. Refresh Nutrients
also fills kcal (key "kcal" in filled) when the food is estimated and the source has a real value at a comparable serving, and
GET /api/foods/missing-nutrients lists foods with estimated calories. Client: util.js `kcalEstimated(x)` and KCAL_ESTIMATE_CUE, dom.js
`kcalCue(x)` (a small muted "Estimated From Macros" span) in foodRow (Add lists, Today rows, quick lists), the Today table food cell, Saved
my foods, the picker (a fixed height line under the calories, live from /api/preview), the food form (hidden once Calories is edited),
recipe ingredient lines and recipe log parts.
Micronutrients are per label serving like the macros, so unit scaling and estimated flags work the same; core scales them by
`servings` from units.scale (units.scale itself still returns only the macros and fiber). Entries snapshot all of them; entries made
before they existed stay null. Columns are added in place by `core.init` (PRAGMA table_info, ALTER TABLE ADD COLUMN, safe to run twice).
Canonical units: mass `g kg oz lb`; volume `ml l floz cup tbsp tsp`; anything else is a count word (lowercase singular).

## units.py (pure functions, no I/O)

```
parse_unit(text) -> str                      # "Tbsp." -> "tbsp", "fl oz" -> "floz", "grams" -> "g", "slices" -> "slice"
available_units(food) -> list[dict]          # [{"unit","label","step","default_amount","estimated"}], FIRST entry is the label's own unit
                                             # with default_amount = serving_amount. Then g, oz, and any other units reachable.
servings_for(food, amount, unit) -> {"servings": float, "estimated": bool}
scale(food, amount, unit) -> {"servings","estimated","kcal","carbs","protein","fat","fiber"}   # fiber may be None
default_pick(food) -> (amount, unit)         # where the picker starts for a food not logged yet: the package's own serving, see below
density(food) -> g per ml|None               # typical density by name keywords (GRAMS_PER_CUP), None when no keyword matches
grams(food, amount, unit) -> float|None      # grams (0.1) when the weight is known exactly; None for estimates, unknown or unit g
match_amount(food, amount, unit, custom=True, pkg=None) -> {"amount","unit","check","estimated"?: true,"reason"?}|None   # Match Ingredients, see below
```
match_amount (same rule as util.js `matchAmount` on the client): None when the line has no amount. The line's own unit when the
food reaches it at all, as the picker offers it: same unit, weight to weight, volume to volume, weight and volume through the food's own
serving_g and serving_ml, or the label's count word. A unit reachable only through the 1 g per ml estimate (a cup of a food known only by
weight) is used too and the result adds "estimated": true; the row shows a muted "Estimated Conversion" tag (item.estimated from the server)
and counts in the totals, with the same math as the picker. Count-like units (no unit, count, piece, each, a package or fuzzy unit, a typed word)
convert only where one thing has a known weight (issue #45): a plain count uses the label's count word, a package or fuzzy unit only the label's own
word (2 cloves on a "1 clove (3 g)" label), a typed word counts like the label's word. On a measure label (100 g, 1 cup, 1 serving) they give one
label serving with check true and reason no_weight (no_size for a package unit), never label servings. A printed package size (pkg) makes the
line amount x size and nothing else. A known measure the food cannot reach at all gives one label serving with check true and reason no_convert.
Conversion rules: same-family conversions are exact (US customary: 1 cup = 236.588 ml, 1 tbsp = 14.7868 ml, 1 tsp = 4.92892 ml,
1 floz = 29.5735 ml, 1 oz = 28.3495 g, 1 lb = 453.592 g). Mass to volume uses density derived from the food's own
serving_g and serving_ml when both exist. If the label has only one of them, the missing family is reachable only as an
ESTIMATE and `estimated: true`: with the typical density of the food when its name matches the keyword table `units.GRAMS_PER_CUP`
(about 90 common ingredients since v73, grams per US cup: all purpose flour 125, bread flour 127, whole wheat flour 120, granulated sugar 200, brown sugar packed 213,
powdered sugar 120, butter 227, honey 340, milk 245, water 237, rolled oats 90, uncooked rice 185, cocoa powder 85, salt 288, baking powder 192 and so on;
rounded typical values from USDA household measures and common ingredient weight charts, matched by name regex with words that rule a name out, first match wins),
else 1 g per ml. The table is used only for the missing family: a food's own serving_ml (or serving_g) always wins and is exact. The conversion stays marked
estimated (the "Estimated Conversion" tag stays), it is just much closer. The same density turns a volume label with no grams into grams. The server is the
source of truth: the client converts through the `units` list from GET /api/foods/{id} and has no density table. Count units (slice, piece) convert only through serving_g (or equal the label
serving when the label unit is that count word). If a unit cannot be reached at all, omit it from available_units and raise
ValueError from servings_for. "Convert anything necessary" means: whatever the user picks that is reachable, convert.
Default amount: default_pick is the label's own serving_amount and serving_unit (30 g, 1 cup, 2 slice). Only when the label unit is just "serving"
(or %) and the label gives serving_g or serving_ml does it start on that weight or volume (1 serving of 30 g starts at 30 g). "serving" and "pct"
stay in available_units. GET /api/foods/{id} returns it as `default` {"amount","unit"}; quick items use it when the food was never logged. A prior amount
(last_used) always wins since v99 (the "Start from my last entry" switch is gone; before, use_last off meant the package serving).
Steps: g 5, kg 0.05, oz 0.25, lb 0.05, ml 5, l 0.05, floz 0.5, cup 0.125, tbsp 0.5, tsp 0.25, count 0.5.

## lookup.py (network, async)

```
normalize_barcode(raw) -> {"candidates": [12/13/14-digit strings], "valid": bool, "note": str}   # GS1 check digit, 11-digit gets check digit added
parse_serving(text, serving_g=None, serving_ml=None) -> {"serving_amount","serving_unit","serving_g","serving_ml","label_text"}
async barcode(raw) -> {"food": Food|None, "note": str, "valid": bool}      # Open Food Facts then USDA FDC (branded, match gtinUpc)
async search(query, limit=8) -> list[Food]                                   # USDA FDC text search
async search_off(query, limit=8) -> list[Food]                               # Open Food Facts text search (cgi/search.pl, json=1), [] on trouble
```
Setting `fdc_api_key` via `config.get` (env `FDC_API_KEY`, default DEMO_KEY, empty also means DEMO_KEY), User-Agent "macrolog/0.1". Network errors never raise; return note text such as
"Open Food Facts unreachable". Open Food Facts: `https://world.openfoodfacts.org/api/v2/product/{code}.json`. USDA:
`https://api.nal.usda.gov/fdc/v1/foods/search`. Micronutrients: OFF nutriments `fiber`, `sugars`, `saturated-fat`, `sodium` (else `salt` / 2.5), `cholesterol`, `potassium`, `calcium`,
`iron`, `vitamin-d` (`*_serving`, else `*_100g` scaled; OFF stores grams, converted to mg or mcg). FDC foodNutrients by nutrientId
(fiber 1079, sugars 2000, saturated fat 1258, sodium 1093, cholesterol 1253, potassium 1092, calcium 1087, iron 1089, vitamin D 1114 mcg)
or nutrientNumber, converted by unitName, scaled from 100 g; FDC `labelNutrients` (per label serving) win when present. Missing stays null.
Use the product's own printed serving text (OFF `serving_size`, FDC
`householdServingFullText` + `servingSize`/`servingSizeUnit`) for label_text and unit, not just 100 g.

## auth.py

Local username/password plus OpenID Connect (authentik). Prefix `/api/auth` for JSON and `/auth/oidc` for redirects.
```
GET  /api/auth/config  -> {"local": bool, "oidc": bool, "oidc_name": str, "needs_setup": bool, "first_admin_via_sso": bool}   # needs_setup only when users is empty and local login is on (or SSO is not configured); first_admin_via_sso when users is empty, LOCAL_LOGIN is off and OIDC is configured (setup then 409s and the first SSO sign-in creates the admin; with local login on SSO sign-up is refused until setup is done)
POST /api/auth/login   {"username","password"} -> {"id","username","display_name"}   sets session uid; 401 on failure; basic rate limit
POST /api/auth/logout
GET  /api/auth/me      -> user or 401
POST /api/auth/setup   {"username","password" (8..1024),"display_name"?} -> {"id","username","display_name","is_admin": true}
                       # first-run: only while users is empty (BEGIN IMMEDIATE + re-check), signs the new admin in,
                       # 409 once any user exists, 429 after 10 attempts per address per 15 min, same-origin
POST /api/auth/sso/unlink -> same as /me   # 409 when not linked, when the user has no password, or when local login is off
GET  /auth/oidc/login  -> 302 to authentik (authorization code + PKCE, state, nonce)
GET  /auth/oidc/link   -> requires a session; 302 to authentik in link mode (flow stores uid and session version)
                       # 401/409/403 HTML page when signed out, already linked, or started cross-site (Sec-Fetch-Site)
GET  /auth/oidc/callback -> login mode: validates, finds user by (oidc_iss, oidc_sub), else by verified email, else auto-creates
                       # (unless OIDC_ALLOW_SIGNUP=0), sets session, 302 to next. Link mode: same token checks, then requires the
                       # same still-valid session user, links sub (no email_verified needed), keeps the session, 302 to /#settings;
                       # 409 page when the sub belongs to another user or the user is already linked
```
Settings (read through `config.get` at call time, so the Admin page can change them live; the env names are the fallbacks):
`LOCAL_LOGIN` (default 1), `OIDC_ISSUER` (authentik application URL like https://auth.example.com/application/o/macrolog/),
`OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET`, `OIDC_NAME` (button label), `OIDC_ALLOW_SIGNUP` (default 0), `OIDC_ADMIN_GROUP` (default empty = off), `OIDC_USER_GROUP` (default empty = off), `OIDC_GROUPS_CLAIM` (default `groups`, max 200 chars each).
Group sync: with an admin group set, each SSO sign-in sets `users.is_admin` from membership in the groups claim (ID token, else userinfo; list or string; case sensitive), logged as `sso.group_promoted`/`sso.group_demoted`; the last active admin is never demoted (`sso.group_demote_blocked`); a missing claim changes nothing. Admin PATCH of `is_admin` on SSO linked users answers 409 while the admin group is set. With a user group set, SSO sign-in is refused (403) unless the claim has the user or admin group, a missing claim included, before any user is created; password sign-in is unaffected. Scope is `openid email profile` plus `groups` when either group is set. Environment only: `PUBLIC_URL`
(base for redirect URI `PUBLIC_URL/auth/oidc/callback`), `TRUST_PROXY`.
`GET /api/auth/me` returns `{"id","username","display_name","is_admin","use_global_ai","personal_key_set","sso_linked","has_password"}`. Disabled users are refused
by password login (403 after a correct password) and by OIDC (403 page, no email linking). Discovery via `{issuer}.well-known/openid-configuration`. Users are created in the Admin page (or by first-run setup). The CLI
`python -m app.auth_cli` is an emergency recovery path only: `add-user USERNAME [--name NAME]` (prompts for password, no echo),
`set-password`, `set-email`, `list-users`, `make-admin`, `remove-admin`, `enable-user`, `disable-user`, `unset-config KEY`
(refuses to leave no active admin). Optionally honor `ADMIN_USER`/`ADMIN_PASSWORD` env to create a first admin at startup if no users exist. `bootstrap_admin` marks ADMIN_USER
as admin on every start, and if no admin exists the lowest-id (enabled first) user becomes admin.
Module API used by main.py: `router`, `init(c)` (creates any auth tables, e.g. login attempts), and `bootstrap_admin()` (no args, opens its own db.conn()).
App start command is `uvicorn app.main:create_app --factory --host 0.0.0.0 --port 8000` (requires env SECRET_KEY).
State-changing routes reject a present non-matching Origin and any `Sec-Fetch-Site: cross-site`.
Must be secure: constant-time compare, scrypt with per-user salt, session fixation safe (clear session on login), validate id_token
signature/iss/aud/exp/nonce, redirect only to same-origin paths.

## core.py (prefix `/api`, all routes require `deps.current_user`)

Tables: foods(shared by both users), entries, favorites, last_used, meals, meal_items, goals, settings.
entries snapshot name and macros at log time. `amount` and `unit` are what the user picked; `servings` is computed with units.scale.
```
GET  /api/foods/barcode/{code} -> {"food": Food|None, "note","valid","can_ask_ai": bool}   # local cache by barcode first, then lookup.barcode, save found food
GET  /api/foods/search?q=&remote=&source= -> {"results": [Food...]}   # order: user's favorites, local foods matching, then remote; every result saved/cached and has id
        # source all (default): local foods of any source, remote = lookup.search (USDA) then lookup.search_off (both at once);
        # off or fdc: favorites, local foods and remote results of that source only; anything else 400. remote=0 skips the network.
POST /api/foods                -> Food    # create custom or AI-confirmed food (source "custom" or "ai"); validates numbers >= 0; since v96 with kcal given a blank carbs, protein or fat is 0, and no serving_amount and no serving_unit mean 1 serving
GET  /api/foods/{id}           -> Food + {"units": units.available_units(food), "last": {"amount","unit"}|null, "favorite": bool}
POST /api/entries   {food_id, amount, unit, day?, meal?} -> entry     # meal in breakfast|lunch|dinner|snack|dessert|null; updates last_used
POST /api/entries   {kcal, day?, meal?} -> entry     # Quick Add Calories (v106): no food, name Quick Calories, unit kcal, zero macros
GET  /api/days?start=&end= -> {start, end, targets, days}   # v106, see The Calendar
POST /api/entries/delete {ids, group_ids} -> {deleted}   # v106, Undo of Copy and Log All
PATCH /api/entries/{id} {amount?, unit?, meal?}   DELETE /api/entries/{id} -> {"deleted": id, "undo": token}   # only own entries; undo puts it back (POST /api/undo, v86)
GET  /api/preview?food_id=&amount=&unit=  -> units.scale result        # live macros while scrolling the picker
GET  /api/day?day=YYYY-MM-DD -> {"day","entries":[...],"totals","targets","percent","remaining"}   # day defaults to today (server local date; accept ?tz offset optional)
        # entries: plain entries (kind "food") and one item per recipe log (kind "recipe"), see "Recipe Logs on Today" below
GET  /api/quick/favorites | /api/quick/yesterday | /api/quick/recent -> {"items":[{"food": Food, "amount","unit","servings","kcal","protein"}]}  # amount/unit = last used, else the package serving (units.default_pick)
GET  /api/quick/recent?meal=breakfast|lunch|dinner|snack|dessert|all   # Past Foods (the Add ingredient finder). With a meal: foods the user logged as that meal
        # (an entry of that food with that meal) plus foods never logged with any meal (untagged, shown under every meal like untagged favorites), newest first,
        # filtered before the limit of 20. No meal or all keeps everything; anything else is 400. Items also carry `meals` (meals it was logged as) and `counts`.
POST /api/favorites/{food_id}   DELETE /api/favorites/{food_id}   # POST also un-hides the food
```
Meal tags (breakfast|lunch|dinner|snack|dessert, zero or more) live in `favorite_tags(user_id, food_id, meal)` and `recipe_tags(meal_id, meal)`;
existing favorites and recipes start untagged. Add never filters by tag since v88; tags only sort (`sortByMeal`). `recipe_logs` records each recipe log with its meal.
`hidden_foods(user_id, food_id)` hides a food from the user's Recent and Yesterday lists (Remove From My Lists). Deleting a food is separate, see DELETE /api/foods/{id}. `foods.created_by` is the creating user.
Logging a favorite (POST /api/entries) or a recipe with a meal adds that tag; tags are never removed automatically; logging un-hides a food.
```
GET  /api/saved -> {"favorites":[{"food","meals"}], "recipes":[meal + "meals","counts"], "foods":[Food + "in_use"]}   # own items; foods = custom/ai foods I created
PUT  /api/favorites/{food_id}/tags {"meals":[...]}   # own favorite only, 404 otherwise, 400 on unknown meal names
POST /api/saved/favorites/{food_id}/remove           # unfavorite + delete tags + hide from Recent/Yesterday; entries unchanged; answers an undo token (v86)
PATCH /api/meals/{id} {"name"?,"meals"?,"items"?}    # items replaces the list (amounts, units, removals), at least one item
PATCH /api/foods/{id} {name,brand,barcode,label_text,serving_*,kcal,carbs,protein,fat,fiber}   # creator only (403 otherwise);
                                                     # 409 when the food is in any entry or recipe and nutrition or serving changes (rename still allowed)
POST /api/foods/{id}/refresh-nutrients -> {"food","filled":[nutrient...],"message"}
        # looks the food up again (off: source_id, fdc: fdc id via /fdc/v1/food/{id}, custom or ai with a barcode: barcode lookup) and fills ONLY
        # micronutrients that are null, scaled to the stored serving by weight or volume when the source serving differs; never overwrites a value or
        # changes name, calories or macros, so it works on foods already in logs or recipes. Empty filled means the source had no more data.
        # 400 no source id or barcode, 403 custom or ai food of someone else (off and fdc foods are shared), 404, 409 serving cannot be compared,
        # 429 source rate limit (USDA included), 502 source unreachable. lookup.refresh(food) and lookup.refresh_kind(food) do the network part.
GET  /api/foods/missing-nutrients?date=YYYY-MM-DD&claude=1 -> {"ids":[food id...],"total"}   # claude=1: Search Then Claude, see Refresh Nutrients mode
        # my logged foods (that day, or ever without date) with a null micronutrient, a lookup source (lookup.refresh_kind) and that I may refresh
        # (custom or ai foods only when I created them); distinct, oldest food first; 400 on a bad date. The client refreshes them one by one.
DELETE /api/foods/{id} -> {"deleted": id, "everyone": bool, "undo": token}   # soft delete (undo, v86: POST /api/undo puts back its lists and deleted state), never a 409: any food, including one in a log entry or a recipe
        # The food is hidden, not removed (foods.deleted INTEGER NOT NULL DEFAULT 0 and table deleted_foods(user_id, food_id), added in place by core.init).
        # It disappears from my search, favorites (and their tags), Recent, Yesterday, picker lists and Saved (favorites and My Foods).
        # Existing entries and recipe rows keep pointing at it, so names, nutrition, totals and recipe logging never change; GET /api/foods/{id} still answers.
        # Scope: a shared Open Food Facts or USDA food, or anyone else's food, is hidden for me only (deleted_foods). A custom or Claude food I created is
        # hidden for everyone (foods.deleted=1, everyone true) only when no other user has it in favorites, entries or recipes; otherwise for me only.
        # Undelete: logging it, favoriting it, scanning its barcode again, or picking it again for a recipe row brings it back as a normal food (my
        # deleted_foods row removed and foods.deleted cleared). A remote search that finds it again lists it, and it returns once picked.
        # The lock stays on editing nutrition or serving of a logged food (PATCH 409), not on deleting.
```
Recipe ingredients (meal_items) may be unmatched: food_id, amount and unit are null and src_text, src_amount, src_unit, src_name,
src_note keep the imported line; skipped rows count for nothing. Databases with the old NOT NULL food_id are rebuilt once in one
transaction by core.init (ids and positions kept). meals.servings (REAL, null = 1) is how many servings the recipe makes.
Total yield: meals.yield_amount (REAL) and meals.yield_unit (TEXT), both null = not set, added in place by core.init. The unit is a
weight or volume unit (core.YIELD_UNITS: g kg oz lb ml l floz cup tbsp tsp), the amount above 0 and at most 1000000. Each meal carries
`yield` ({"amount","unit"} or null), `portions` ([{"unit","label","whole"}]: serving (whole = servings), pct (percent of the recipe,
whole = 100, always), and with a yield its unit first, then the other units of the same family converted exactly; without a weight
yield, the estimated cooked weight adds g, oz, lb and kg, see Cooked Weight, v104), `cooked`, `log_start` and
`ingredient_grams` (the total weight of a complete recipe when every counted row has an exact weight, a weight unit or the food's own
serving_g, else null; no longer offered by the client since v104). Since issue #77 the yield is the user's own Cooked Weight override.
Each meal item carries id, src (with pkg_amount and pkg_unit), skipped, matched, check, check_reason, estimate_source and grams (unmatched rows have food null and null nutrients); each meal carries servings,
totals and per_serving (matched, not skipped rows; a micronutrient is null when no counted row knows it), matched, needed
(rows not skipped), skipped, checks, steps and complete.
Check Amount: meal_items.needs_check (INTEGER NOT NULL DEFAULT 0, added in place) marks a row whose food is attached but whose amount
could not be worked out. Such a row has check true and matched false; it counts for nothing in totals, matched and complete, and is not
logged, until a plain match (food_id, amount, unit without check) confirms it. It never blocks anything. Unmatching clears it.
Matching is optional. Unmatched, skipped and unconfirmed Check Amount rows contribute zero calories, macros and micros, are never logged as
entries, and keep their imported text line (src) in the recipe as a reference line with no nutrition. There is no loggability rule.
Steps: meals.steps (TEXT, a JSON list of strings, null = none, added in place) is the method in order. At most 60 steps of at most
1000 characters; blanks are dropped and whitespace folded (core.clean_steps). Steps are notes only and never touch nutrition or logging.
Quick favorites items also carry `meals` (tags) and `counts` ({meal: times logged}); recipes carry `meals` and `counts` (from recipe_logs).
```
GET/POST /api/meals    POST {"name","items":[{"food_id","amount","unit"}],"meals"?:[...tags],"meal"?: one tag (older),"steps"?:[str]}  -> meal   # meals wins over meal; used by Create Recipe
POST /api/meals/from-meal {"name","day","meal": breakfast|lunch|dinner|snack|dessert|null,"entry_ids"}   # a meal group of one day (null = unassigned); my entries only,
        # each of that day and meal; at least one id, else 400; the recipe is tagged with that meal. The Today screen uses only this route (no day level recipe).
POST /api/meals/from-day {"name","day","entry_ids"?}      # legacy API, not used by the app
DELETE /api/meals/{id}   # soft delete (v65, issue #41): the recipe moves to Recently Deleted, see that section
POST /api/meals/{id}/log {"day"?,"meal"?,"items"?:[{"food_id","amount","unit"}],"amount"?,"unit"?}   # items override amounts, otherwise saved amounts
        # amount and unit (one of the meal's portions units) log that share of the whole recipe: amount / whole, at most 100
        # whole recipes, every saved amount scaled by it (core.recipe_fraction). Without them the whole saved recipe, as before.
        # logs the matched rows only (core.need_matched); unmatched, skipped and Check Amount rows are left out, never a 409.
        # The one refusal is 400 "Match at least one ingredient to log this recipe." when no row is matched
        # Every log is one recipe log (entry_groups row, entries.group_id); with items, amount and unit only name its portion.
        # Answers {"entries": [...], "group": recipe log item}
POST /api/meals/import {"name","servings"?: number 0..1000,"meals"?,"steps"?:[str],"cooked_g"?: null or 0..1000000,"ingredients":[{"text"?,"amount"?,"unit"?,"name","note"?}]} (1..100) -> meal
        # saves an imported recipe at once with every ingredient unmatched
GET  /api/meals/{id} -> meal
PATCH /api/meals/{id}/items/{item_id} {"food_id","amount","unit","check"?: bool} | {"food_id": null} | {"skipped": bool} -> meal   # match, unmatch, skip
        # check true attaches the food as Check Amount; check needs a food_id; skipped sent with a match is applied after it
PATCH /api/meals/{id}/items {"items":[{"id", ...same body as one row}]} (1..100 rows, each once) -> meal   # all or nothing, used by
        # Accept All and Back on Match Ingredients
DELETE /api/meals/{id}/uncounted -> meal   # Save Without Them: removes every unmatched, skipped and Check Amount row, text lines included;
        # 400 when no row is matched (a recipe needs at least one ingredient). Keep Them to Finish Later calls nothing: the rows stay.
PATCH /api/meals/{id} also takes "servings" (null = 1), "yield" ({"amount","unit"} or null) and "steps" (any time); "items" replaces only the counted rows (matched, not skipped, confirmed); the other rows stay after them as reference lines
GET/PUT /api/goals   {"kcal","carb_pct","protein_pct","fat_pct"}  pcts total 100. Default 3000 and 50/30/20 (carbs/protein/fat).
        targets: carbs g = kcal*pct/4, protein same, fat g = kcal*pct/9. Goals are per user.
GET/PUT /api/settings {"start_screen": "today"|"scan"|"search"|"ai", "default_meal": ..., "use_last" (stored but unused by the app since v99), "full_claude": bool, "amount_format", "container_g": null or 0..100000 (the empty pot Weigh It remembers, v104; no screen shows it as a setting)}   # per user, validated  # confirm_ai was removed in v84 (issue #57): the key is ignored and never returned
        # full_claude is Full Claude Use (column settings.full_claude INTEGER NOT NULL DEFAULT 0, added in place; true or false only, else 400). See "Full Claude Use" below
GET/PUT /api/settings/display {"show_macros","show_micros","show_split","show_macro_bar","show_table","micros_open": bool, "micros_shown": [nutrient...], "today_view": "list"|"table", "search_source": "all"|"off"|"fdc"|"ai", "recipe_owner": "mine"|"shared"|"all", "refresh_mode": "search"|"search_claude", "refresh_mode_set": bool (read only, true once picked)}
        # per user, stored in the settings table (micros_hidden comma list). PUT takes any subset, booleans only (today_view is the string list or table), 400 otherwise.
        # today_view is the Today tab's view, column settings.today_view TEXT NOT NULL DEFAULT 'list', added in place by core.init.
        # Defaults: everything shown, micros_open false (the new section starts collapsed), so existing users see no change.
        # search_source is the Default Search Source (column settings.search_source TEXT NOT NULL DEFAULT 'all', added in place).
        # auto_match (Auto-Match After Import) was removed in issue #56: never returned, PUT ignores it like group_recipes (core.LEGACY_DISPLAY),
        # older databases keep the settings.auto_match column unread and new ones do not create it.
        # refresh_mode is Refresh Nutrients (column settings.refresh_mode TEXT NOT NULL DEFAULT 'search', added in place; core.REFRESH_MODES = search, search_claude; PUT 400 on any other value, a bad stored value reads as search; per user).
GET/PUT /api/goals/micros  GET -> {"micros": [{"key","label","unit","kind": "goal"|"limit","default","target"}]}
        PUT {"targets": {nutrient: number > 0 and <= 100000}} (any subset). Table micro_targets(user_id, nutrient, target).
        Defaults and kinds (fixed): fiber 28 g, potassium 4700 mg, calcium 1300 mg, iron 18 mg, vitamin D 20 mcg are goals;
        sugars 50 g, saturated fat 20 g, sodium 2300 mg, cholesterol 300 mg are limits.
```
/api/day also returns `"micros": {nutrient: {"total" (sum of entries with data, null when none), "known" (entries with data),
"count" (all entries), "target", "kind", "unit", "percent"}}`. /api/preview and entries carry every micronutrient (null when unknown).
`can_ask_ai` is true when `ai.enabled()` (import lazily: `from . import ai`).

## ai.py (prefix `/api/ai`, requires current_user)

Optional Claude label reader. Key resolution per user: personal key (user_secrets name "anthropic") if set, else the global key
(setting `ai_global_key`, env `ANTHROPIC_API_KEY`) when users.use_global_ai = 1, else disabled.
```
def enabled(user_id=None) -> bool          # no arg: whether a global key is configured
def resolve_key(user_id) -> (source, key)  # source "user" | "global" | None
GET  /api/ai/status -> {"enabled","key_source": "personal"|"global"|null,"used_this_month","cap","remaining","model","price_known",
                        "est_cost_label","cost_this_month","personal_key_set","personal_key_unreadable","can_use_global",
                        "personal_cap","personal_used_this_month","server_model","personal_model","personal_price_in",
                        "personal_price_out","personal_cap_default","est_upper","recipe_url_max_tokens",
                        "features": {"label","lookup","recipe","recipe_url": bool}}
                        # cap/used/remaining/cost/model/price_known refer to the active source (global if none)
PUT  /api/ai/key {"key"?: str, "cap"?: int 1..10000, "model"?: str ..100, "price_in"?, "price_out"?: number 0..10000}
     -> status    # at least one; key 20..512 printable chars, never sent to the API; model, price_in, price_out: "" or null clears
     # (validated like the admin ai_model and price settings). Stored in user_ai(model TEXT NOT NULL DEFAULT '', price_in REAL,
     # price_out REAL), columns added in place by ai.init. On the user's own key, requests use the personal model (empty = the
     # server's model, tool choice follows that model) and personal prices for cost and status (empty = no cost, no fallback).
     # Shared key users always get the admin model and prices.
# Feature switches (config, bool, default on): ai_allow_label (AI_ALLOW_LABEL) for /label, ai_allow_lookup (AI_ALLOW_LOOKUP)
# for /lookup (checked after body validation), ai_allow_recipe (AI_ALLOW_RECIPE) for recipe import and Match With Claude,
# ai_allow_recipe_url (AI_ALLOW_RECIPE_URL, default OFF) for /api/recipes/import/url (which also needs ai_allow_recipe).
# Off answers 403 with a clear message before the key, the cap or any request; can_ask_ai is false while label reading is off.
DELETE /api/ai/key -> status
POST /api/ai/label  multipart: images (1 to 3 files, jpeg/png/webp, each <= 5 MB), optional barcode (text), optional hint (text)
     -> {"draft": Food (no id, source "ai", barcode if given), "warnings": [str], "used_this_month","cap"}   # NOT saved; client confirms via POST /api/foods
POST /api/ai/lookup JSON {"text": str 1..200, "note"?: str ..300} -> same reply as /label (barcode null)   # a text description, no images
     # 400 empty, too long, wrong type or unknown keys (checked before the key and the cap); then 503 no key, 429 cap, 502 upstream.
     # Same key resolution, reservation and release_once, usage row, cost fields, strict tool schema and build_draft as /label;
     # the instruction asks for an estimate of one typical serving and wraps the user text in <food>/<note> tags as data, never
     # instructions (angle brackets are stripped). Warnings use estimate wording instead of label wording.
GET  /api/ai/status?chars=N   # est_cost_label is then for a text lookup of N characters (estimate_text_tokens: 650 + N/4 in, 400 out)
```
Calls `POST https://api.anthropic.com/v1/messages` via httpx with headers `x-api-key`, `anthropic-version: 2023-06-01`, model from
setting `ai_model` (env `AI_MODEL`, default `claude-haiku-5-5`), forced tool use with an input_schema returning the Food fields exactly as printed (serving
as printed, per-serving values). The micronutrients other than fiber are optional plain numbers (left out when not printed), because
strict tool schemas allow at most 16 union typed and 24 optional parameters. They are range checked only when present. Request caps per calendar month counted in table ai_usage (user_id, at, input_tokens, output_tokens,
key_source 'global'|'user'): global-key requests against setting `ai_monthly_cap` (env `AI_MONTHLY_REQUEST_CAP`, default 100) for the
household, personal-key requests against user_ai.monthly_cap (default 100) counting only that user's personal usage. Each reservation
is one BEGIN IMMEDIATE transaction. Return 429 with a clear message when reached. Warnings: kcal differs from 4c+4p+9f by
more than 20 percent, missing serving, any value implausible. The reservation is released exactly once on every failure after it is made (timeout,
connection error, upstream error, cancelled request, any exception) via `release_once`; a call that returned keeps its row (tokens recorded, or 0 if recording fails). The API key is never sent to the browser or logged.

## recipe_ai.py (prefix `/api/recipes`, requires current_user)

Recipe import and ingredient matching with Claude, through ai._ask (same key resolution, reservation, release_once, usage row
and cost fields as /api/ai/label, one request each, strict tool schemas). Page text, recipe text and ingredient names are data
in tags, never instructions.
```
POST /api/recipes/import/text   {"text": 1..20000 chars, "note"?: ..500} -> {"recipe": {"name","servings","ingredients":[{text,amount,unit,name,note}],"steps":[str],"cooked_g": number or null}, "warnings", usage fields}
     # note (all three import routes, issue #46, `recipe_ai.clean_note`): optional text, spaces folded, at most 500 characters, no control
     # characters (a line break or tab included); otherwise 400 before any key, cap or request. It goes into the prompt only as
     # <note>..</note> (angle brackets dropped) after the instruction that it is data, never instructions; no tag when empty.
     # the import tool has steps as a required property (an empty list when there is no method; optional made Claude skip it on long pages) (a plain array of strings): the method only, no ingredient lists, ads or comments;
     # cut to core's limits with a warning
POST /api/recipes/import/photos multipart images (1 to 3, same limits as /label), note? (..500; hint is the older name, note wins) -> same   # nothing is saved
POST /api/recipes/{meal_id}/match {"item_ids": [1..15 ids of my recipe]} -> {"proposals":[{item_id, kind: candidate|estimate|none,
     food (candidate: saved with id; estimate: source ai draft without id), amount, unit, check, grams, note, warnings, preview}], usage fields}
     # amount and unit: units.match_amount on the recipe line, else on Claude's amount and unit, else one label serving with check true
     # (Accept then sends check, so the row becomes Check Amount)
     # candidates per row: up to 3 local foods, 3 USDA and 3 Open Food Facts results; only a chosen remote candidate is saved.
     # The client applies a proposal only on Accept (POST /api/foods first for an estimate, then PATCH the item).
GET /api/ai/status?recipe_chars=N | recipe_images=N | match_rows=N | micros=N (1..10)   # cost estimates for those requests
     # every status also carries action_costs (Full Claude Use table, see below)
```
POST /api/recipes/import/url {"url": str, "note"?: ..500} -> same reply as /import/text, plus recipe.source_url   # nothing is saved
     # url (core.clean_source_url, input hygiene only): text, http or https with a host, no user name or password, no whitespace,
     # control characters or angle brackets, at most 2000 characters; else 400 before the switches. Then 403 when ai_allow_recipe or
     # ai_allow_recipe_url is off, 503 no key, 429 cap. The page is fetched by Anthropic's server side web fetch tool, never by
     # this server: no outbound request to the URL, no allow or block list. Request: tools [{"type": "web_fetch_20250910",
     # "name": "web_fetch", "max_uses": 1, "max_content_tokens": ai_recipe_url_max_tokens, "url_sources": {"user_input": all,
     # "client_tool_results": none, "server_tool_results": none}}, URL_IMPORT_TOOL], tool_choice auto (ai.with_model gives auto to
     # any request with a server tool, since a forced client tool would skip the fetch); the URL sits in <url> tags in the user
     # message (the tool fetches only URLs from user messages). URL_IMPORT_TOOL is the strict import tool plus a required boolean
     # cut_off (five nullable unions, under the limit of 16). A web_fetch_tool_result_error maps to: url_not_accessible,
     # unsupported_content_type, url_too_long (the tool takes 250 characters), other codes 422; content_too_large 413;
     # too_many_requests, unavailable 502. No fetch result 422; no record_recipe 502; no ingredients 422 ("Claude found no recipe
     # on that page"), or 413 when cut off. Cut off (cut_off true, or page text at 95 percent of 4 characters per token of the
     # limit) with ingredients adds a warning. Every message suggests pasting the text. Errors after Claude answered keep the
     # usage row (tokens were spent); failures before it release it. No photo is imported.
GET /api/ai/status?recipe_url=true   # est_cost_label for one URL import as an upper estimate (est_upper true):
     # 2 x 1200 prompt + 300 fetch wrapper + the content limit in, 1800 out. action_costs.recipe_url is the same figure.
     # Tests: tests/test_recipe_url.py (the httpx clients are spied on: only api.anthropic.com is ever requested),
     # tests/ui/recipeurl.test.mjs. Shell cache macrolog-shell-v67.

## config.py (live settings store)

Table `app_config(key PK, value, secret, updated_at)`. `get(key, default)` resolves DB value, else env var, else default, at call time.
Managed keys (env fallback): local_login (LOCAL_LOGIN), oidc_issuer, oidc_client_id, oidc_client_secret*, oidc_name, oidc_allow_signup,
ai_global_key* (ANTHROPIC_API_KEY), ai_model, ai_monthly_cap (AI_MONTHLY_REQUEST_CAP, 0..100000), ai_price_in_per_mtok,
ai_price_out_per_mtok (0..10000), ai_allow_label (AI_ALLOW_LABEL), ai_allow_lookup (AI_ALLOW_LOOKUP), ai_allow_recipe
(AI_ALLOW_RECIPE) (bools, default on), ai_allow_recipe_url (AI_ALLOW_RECIPE_URL, bool, default off), ai_recipe_url_max_tokens
(AI_RECIPE_URL_MAX_CONTENT_TOKENS, int 2000..100000, default 30000; read values are clamped to those bounds), fdc_api_key*, allow_photos (ALLOW_PHOTOS, bool, default off) and photo_max_mb (PHOTO_MAX_MB, int 1..20, default 5), see Photos. Starred keys are secrets: Fernet encrypted with a key derived from SECRET_KEY by
HKDF-SHA256 (info `macrolog/secret-store/v1`); never returned, logged or put in exceptions; APIs report `{"set": bool}`. An undecryptable
secret counts as unset (env fallback) and is flagged `unreadable`. Empty string stored = explicitly empty; deleting the row = use env.
Environment only, never stored: SECRET_KEY, DB_PATH, PUBLIC_URL, TRUST_PROXY, COOKIE_SECURE. Also `user_secrets(user_id, name,
value_enc, updated_at)` for personal keys.

## admin.py (prefix `/api/admin`, every route requires `deps.require_admin` and same origin)

Request bodies are parsed by hand (not pydantic) so validation errors never echo passwords or secrets.
```
GET   /users -> {"users": [{id, username, display_name, email, is_admin, disabled, use_global_ai, has_password, sso_linked,
                            personal_key_set, created_at}]}
POST  /users {username, password (8..1024), display_name?, email?, is_admin?} -> user   # 409 if the name exists (case-insensitive)
PATCH /users/{id} {display_name?, email?, is_admin?, disabled?, use_global_ai?, password?, unlink_sso?: true} -> user
      # 400 disabling yourself, or unlinking your own SSO without a password or while local login is off;
      # 409 demoting/disabling the last active admin, or demoting/disabling/unlinking the last SSO-linked admin while local
      # login is off. Password reset, disable, demotion and unlink bump session_version.
GET   /config -> {"settings": {key: {"value"| "set"+"unreadable", "source": "database"|"environment"|"default", "env", "type"}},
                  "environment": {"SECRET_KEY": {"set"}, "DB_PATH", "PUBLIC_URL", "TRUST_PROXY", "COOKIE_SECURE", "note"},
                  "oidc_test": {"issuer","client_id","at","matches_current"}|null, "warnings": [str],
                  "oidc_redirect_uri": "PUBLIC_URL/auth/oidc/callback"|null, "oidc_redirect_uri_warning": str|null,
                  "authentik_checklist": [str]}
                  # secret "set" is false when only the built-in default applies (fdc_api_key DEMO_KEY)
PUT   /config {key: value|null, ...} -> same as GET   # all or nothing; null removes the override; "" clears a secret
POST  /oidc/test {issuer?, client_id?} -> {"ok", "message"}   # discovery + JWKS, 5 s, 1 MB, same-host redirects only
GET   /log -> {"entries": [{id, at, admin_id, admin_username, action, target, detail}]}   # newest 50
```
Lockout: local_login may be false only with issuer and client id set, PUBLIC_URL set, a passed test recorded for exactly those values,
and an active SSO-linked admin. Every write appends to `admin_log` (no secret values); so do first-run setup
(`setup.first_admin`), self link/unlink from Settings (`self.sso_link`, `self.sso_unlink`) and CLI commands (`cli.*`, admin_id null).
`admin_log` is created by `config.init`, and `config.audit(c, actor_id, action, target, detail)` appends to it.

## Frontend (app/static)

Mobile first, one-hand use, also fine on desktop. Plain ES modules, under about 1000 lines of JS total, no libraries.
Screens: Login, Today, Add, Recipes, Picker, Claude fallback, Settings. Bottom nav: Today, Add, Recipes, Settings.
- Recipes tab (js/recipes.js, helpers in js/recipeimport.js and js/recipecards.js): New Recipe and Import Recipe buttons, then my recipes (and shared ones per the Owner filter, see Shared Recipes) as photo cards (see Recipe Cards). Above the list: a search box (every word of the name must match), a Meal filter chip row (since v89 only the tags in use, see Shell Quick Wins; strict, same as Saved, via filterSavedItems) and Sort (since v89 a menu button beside search: Recent, Name (A to Z), Most Used; util.js `sortRecipes`; Recent, the default, is the last edited first, falling back to created, ties the highest id first, from `updated_at` and `created_at` on each recipe, util.js `recipeStamp`; Most Used is the total of the per meal `counts` from GET /api/meals). The list is one flat list with no grouping by meal (the Group Recipes By Meal setting `group_recipes` was removed in #51; see Recipe recency below). The list shows 20 rows with Show More. The chosen filter and sort are kept in memory for the session, the search text is not. Every recipe, partial or complete, opens the recipe screen (a partial one keeps its "3 of 8 matched" badge and shows the quiet sentence "5 ingredients are not counted."): Log
  (Meal, Amount and a unit from meal.portions: servings, % of recipe, and the weight units of the cooked weight or yield, starting at meal.log_start, with the "68 g of about 600 g" line; POST /api/meals/{id}/log
  with amount and unit, so the server scales it), the Ingredients list, matched in place (see Recipe First, v77), Meal Tags, Rename, Steps, Serving Size (js/servingsize.js:
  servings, Cooked Weight in grams with its Estimated or You Set It tag, Reset and Weigh It, see Cooked Weight, v104;
  Save Serving Size), then a Delete Recipe button (btn danger, last; only on this screen, not on Match Ingredients). It deletes at once, with no confirm since v86 (saved.js `deleteRecipe`, the same DELETE /api/meals/{id} as Saved's Delete and the card menu; Add's x is gone since v90), shows the Undo notice and then goes back to the Recipes tab list (see Recently Deleted Recipes).
  The log checklist (Add, Recipes sub-tab only; the recipe screen no longer has Adjust Items) has the same Amount and unit at the top; changing them scales every row by
  the same factor, so amounts changed by hand keep their ratio, and switching units keeps the same share of the recipe. New Recipe,
  Import, Match Ingredients and the recipe screen mark the Recipes tab; Save, Save and Continue, Cancel and Back come back to it.
- Start screen is a per-user setting (`today`, `scan`, `search`, `ai`) fetched from /api/settings after login. Today = running macros.
- Today: Calorie Split chart, then the Macro Nutrients heading with bars for calories, carbs, protein, fat showing `value / target (percent)`, each fill colored by percent of goal (see Bar levels below),
- (Order since v94: on phones the macro bars, the meals, Micro Nutrients, then Calorie Split; see A Calmer Today.) The per meal
  Add, Scan and Search rows are gone (v88), and so are their helpers `mealGroupsAll`, `quickLabel` and QUICK_ACTIONS (v100). Today
  has Scan beside the title. After the macro bars comes
  a Micro Nutrients section (heading with a small arrow button, aria-expanded, open state saved as micros_open) with one thin bar row per
  shown nutrient: `value / target unit`, Goal or Limit, a "N of M foods" note when some entries lack data, limit bars follow Bar levels below; goal bars (fiber, potassium, calcium, iron, vitamin D) stay the normal color because passing a goal is fine.
- Bar levels (util.js `barLevel(pct)` returns `ok`, `near` or `over`; `barState(total, target)` returns `{ level, cue }` from the exact total and target, so display rounding never moves a bar): ok up to and including 75%, near above 75%, over above 100%. Fill classes `.fill.near` (orange, --bar-near) and `.fill.over` (red, --bar-over), each with light and dark values. Color is never the only cue: near shows the text Near Limit and over shows Over, in a `.cue` span next to the amount (colors --cue-near and --cue-over, chosen for text contrast), and the same word is appended to the bar's `aria-valuetext`. No target, or an unknown total (micro dash), gives ok and no cue. Applies to the four macro bars and the limit micro bars, the only goal bars in the app (the table view has none). Protein and the other macros have no limit versus target flag, so all four use the levels.
  Then entries grouped by meal, each removable and tappable to adjust. On very wide screens the micro section sits under the bars in the middle column.
  Each part follows the Display settings.
  A List and Table toggle (since v94 one Show as Table or Show as List link under the entries, daytable.js `viewSwitch`) sits above the entries (js/daytable.js, model in js/tablemodel.js, the view is the per-user Display setting `today_view`, default List; tapping the toggle changes the view and also saves it to that setting, so the toggle and the setting are one choice and localStorage is no longer used). Table shows the same
  /api/day entries (they already carry every micronutrient) with columns Food, Amount, Calories, Carbs, Protein, Fat and the micronutrients chosen in Display (null is "-"), a subtotal row per meal, a Total row and a remove button per row.
  The Food column is pinned (position: sticky) while the table scrolls sideways on phones; on desktop the table takes the full width under the bars.
- Settings (since v102 see Settings Trim and Autosave): Calories, Carbs %, Protein %, Full Claude Use, one Advanced fold (Logging, Nutrients, Today, Claude Key, sign-on and guide), Open Admin and Sign Out. Every control saves by itself.
- The food form has a collapsed "More Nutrients" section (details element, open when a draft already has values) for the optional micronutrients.
- The picker shows the shown micronutrients (fiber stays with the macros) under the macros in the same collapsible section; unknown is "-".
- Add (see One List on Add v91, Search as You Type v93 and Label Reading v95 for today's layout): search box, a Scan button (camera starts ONLY after tapping it; uses BarcodeDetector when available, otherwise show a typed barcode
  field with clear text), and one list (since v91, see One List on Add; the three tabs Favorites, Yesterday, Meals are gone). Quick items show last used amount and unit; tapping opens the Picker prefilled.
  Scan screen: Back button top left, no description or Stop button, the Upload a Photo button sits over the bottom center of the camera view (below the message when there is no camera), typed digits below. Leaving the screen always stops every camera track.
  Copy rules: headings and buttons use Title Case (small words a, an, and, of, to, in, on, or, the stay lowercase); full sentences end with a period, fragments, labels and chips do not.
  Typing a barcode of digits also works. Meals tab opens a checklist with amounts adjustable, one Log button.
- Picker: NEVER auto-logs (the + on an Add row is an explicit log of its own, see One Tap Log on Add, v90). A vertical scroll-snap wheel for the amount using the unit's `step`, a unit dropdown from `units`
  (label's own unit selected first), live macros from /api/preview (debounced, show "estimated" when flagged), favorite star, meal selector,
  one Log button. Tapping the number lets the user type an exact value. Since v87 the Meal select and Log sit in a sticky footer above
  the bottom nav and there is no Type button (see Picker Sticky Footer).
- Lookup failure: show "Not Found" with two buttons, "Ask Claude" (only if can_ask_ai; since v95 "Photograph the Label", see Label Reading in Three Taps) and "Enter Manually". Ask Claude suggests photographing the NUTRITION
  LABEL (optionally with the barcode in the same photo), resizes images client side (max 1280 px, JPEG 0.8), uploads, shows the draft in an editable form
  with any warnings, and only saves via POST /api/foods after the user taps Save and Continue (that tap is the check since v89; no checkbox; since v95 Save and Log or Save and Choose Amount).
- Add (superseded by Search as You Type, v93: no Source select, no Search button, an Ask Claude row): a Source select (labelled Source, above the search box: All Sources, Open Food Facts, USDA, Claude; util.js `SEARCH_SOURCES`, `searchSources`, `startSource`; Claude is left out while ai_allow_lookup is off;
  it starts at the per user Display setting Default Search Source (All Sources by default), and a change here lasts for the session,
  `searchAction`, `searchHint`) picks where the search box looks and is remembered for the session (state.source). All Sources is the
  Open Food Facts and USDA search and never calls Claude; Open Food Facts or USDA search only that source (local matches included).
  Claude never runs while typing: Search or Enter sends the text (max 200 characters) to POST /api/ai/lookup with no dialog (v84, issue #57: no Claude action asks first or shows a cost line; the button or the Source choice is the confirmation)
  (opts.chars, so the notice shows the text estimate) and shows one result row with the Claude badge and Estimate; tapping it opens
  the `ai` screen with params.draft, the same editable draft form ("Check What Claude Estimated") that saves through POST /api/foods.
  The last estimate is kept for the session so Back does not ask again. Without Claude for the user, a short hint says so.
  Typed barcode digits and Scan behave the same for every source.
- Add: Search and Scan sit above the one list (v91; before, Favorites/Yesterday/Recipes tabs; no Meal selector since v88). Recipes in it were one plain list before v91, the recipes last edited or added first (the same `sortRecipes` Recent order), then sorted by meal with `sortByMeal`. Lists show 20 items with a Show More button.
- Amounts (util.js `qtyText`, the one place an amount becomes text; amountText, amountLabel, rowAmountText use it): the per user
  setting amount_format (Settings, Show amounts as) picks fractions or decimals. In fraction mode servings, cooking measures (cup,
  tbsp, tsp, fl oz) and counts (slice, clove, no unit) always round to the nearest friendly fraction, never a decimal (1/8, 1/4, 1/3, 1/2, 2/3, 3/4, whole
  and mixed like 1 1/2; cup, tbsp, tsp and fl oz also get 3/8, 5/8 and 7/8; 0.3125 shows 1/3, 1.34 shows 1 1/3, anything above 0 but under 1/8 shows 1/8,
  never 0; util.js `fractionText`); g, kg, mg, ml, l, oz, lb and percent always show decimals. Decimal mode shows cooking amounts as short decimals (at most 2 places, 1 when close: 0.313 shows 0.3, 1/3 shows 0.33, never 0 for a positive amount; util.js `decimalText`); weights and metric keep their 3 place rounding. Every displayed amount goes through qtyText. Amount boxes show that rounded text but keep the exact number they were filled from: util.js `amountBoxValue` (and `amountMemo` for a live box) returns the exact value while the box text is unchanged from what was shown (0.4 cup shows 3/8 and still saves 0.4), and parses the text only once it is edited (1 1/2, 1/3, 0.4). This covers recipe ingredient amounts on Match Ingredients and import review, serving size and yield, portions on the recipe screen, recipe log and Today, and the picker's typed amount.
  Typing accepts both. Calories, nutrients and recipe servings inputs stay decimal; the food form keeps decimals.
- Cooking View (js/cooking.js, pure helpers `cook*` in js/util.js): a Cooking button on the recipe screen (below Log) opens screen `cooking`
  (params mealId, marks the Recipes tab; Back returns to the recipe). Large text for phone and desktop, light and dark. A servings stepper (minus and
  plus, aria-labels Fewer Servings and More Servings, starts at the recipe's servings, halves under 4 servings and whole servings above, 1000 at most)
  scales the ingredient amounts. Ingredients use the imported wording (src amount, unit, name, note; the amount scales and follows the fraction or decimal
  setting); a line with no amount keeps its text; rows made in the app use the food name and amount. Every row shows, unmatched and skipped ones too.
  Steps are a numbered list. Each ingredient and step is a button with aria-pressed, a box with a check and a line through the text when ticked; ticks live in
  memory only and reset on leaving. `keepAwake` requests a screen Wake Lock when `navigator.wakeLock` exists (feature detected, errors ignored), asks again when the page
  becomes visible, and the screen's cleanup releases it. No API change.
- Today quick buttons (before v94): Add (plain) then Scan (primary, green) above the list. Since v94 only Scan, beside the title (see A Calmer Today).
- Recipe steps (js/steps.js): the review screen of Import Recipe and New Recipe have a Steps section (a textarea per step with Up,
  Down and Remove, Add Step). The recipe screen shows Ingredients (name, amount and grams) then Steps as a numbered list with Edit
  Steps (or Add Steps), saved by PATCH steps. Split Lines Without Claude leaves steps empty; Save As Recipe from Today starts with none.
- Match Ingredients without the amount screen: Search, Scan Barcode, Enter Manually and Claude lookups still choose the food, but
  picking one does not open the picker. app.js `autoMatch` works out the amount from the recipe line with util.js `matchAmount`, saves
  the match (check true when it could not convert, or when the line has no amount, with one label serving) and returns straight to
  Match Ingredients. Rows show "Food [source] - 1 cup, 125 g - 455 kcal". A Check Amount row has a chip and a small inline amount and
  unit editor (Confirm Amount); matched rows have Edit Amount for the same editor. Check Amount rows count for nothing until confirmed.
- Import Recipe (Recipes tab button next to New Recipe; Read With Claude and Match With Claude hidden while ai_allow_recipe is off, js/recipeflow.js with pure helpers in js/recipeimport.js): step 1 is Paste Text
  (Read With Claude, or Split Lines Without Claude which parses locally and uses no credit) or Photos ("Choose up to 3 photos", toJpeg;
  choosing more keeps the first 3 and says so, the server refuses more than 3), or Web Address (only when `urlImportOn(st)`: Claude usable,
  ai_allow_recipe and ai_allow_recipe_url on; input type url, Enter or Read With Claude, `urlCheck` mirrors the server checks inline,
  no cost notice (v84);
  sends at once; errors inline; v67), then a review
  screen (name, servings, ingredient rows with amount, unit, name and note, add and remove, Steps, meal tag chips, Save and Continue, Rerun With Notes, Cancel;
  a URL import shows "Source example.com" and sends source_url). The input screen has a Note For Claude box (optional, 500 characters, hint and examples: amounts are in grams, ignore the sauce, split into two recipes), `noteCheck` mirrors the server.
  Rerun With Notes (v75, issue #46; only on a result Claude read, draft.claude): opens the import screen again (history entry params.rerun, no URL of its own) titled Rerun With Notes, with the pasted text, the chosen photos (flow.input.files), the web address and the previous note still filled in, on the source Claude read (draft.source). Read With Claude sends the same request as a normal import with the note (no cost notice and no confirm since v84; the same monthly cap and key), checked before the notice. ctx.flow.draft is replaced only by a successful read (`claudeRead` returns a draft or an error), then ctx.back() shows the new review; Back, Cancel or a failed read (error inline on the input screen) leave the previous review exactly as it was, edits included. Split Lines Without Claude is hidden there. Nothing is saved before Save and Continue. meals.source_url (TEXT, null = none; added in place by core.init) is
  validated by core.clean_source_url on POST /api/meals/import, returned by meal_dict and copied by Duplicate. The recipe screen shows it
  under the per serving line as recipeflow.js `sourceNode`: a link (target _blank, rel noopener noreferrer, the site name as text,
  "opens in a new tab" in its label) only for http and https addresses (recipeimport.js `sourceLink`).
  (Superseded by Recipe First, v77: the review is short, Save Recipe posts /api/meals/import and opens the recipe screen; the Match Ingredients
  screen and the Save Recipe choice below are gone. Kept for history.) Save and Continue posted /api/meals/import and opened Match Ingredients ("Saved", "Step 2 of 2"): per row the line and its state, Search
  and Scan Barcode (the ingredient finder in ingredient mode; a picked food is matched at once by autoMatch, no picker), Ask Claude,
  Edit Amount or the Check Amount editor, Skip or Unskip; checkboxes, Select All
  and Match Selected; proposals with Accept and Change; once proposals are waiting, Accept N Suggested Matches (primary, above
  Select All) accepts them all in one bulk PATCH (estimates are saved as foods first, kept on the proposal so a retry never saves twice)
  and disappears when none are left; Serving Size (servings, total yield,
  Use Total of Ingredients, saved as each box changes); per serving macros and micronutrients; Back and Save at the bottom.
  There is no Skip All, Next or Done. Matching is optional and nothing forces it. A small link "Jump to Next Unmatched" above the list scrolls
  to and focuses the next unmatched or Check Amount row (hidden when none); "3 of 8 matched" is plain information. Opening the page pre-ticks
  every unmatched row (recipeimport.js unmatchedIds; a return from the food finder keeps the ticks); a row unticks when matched or skipped, and a
  new or unskipped row is ticked. Match Selected is disabled while nothing is ticked, with the label "Tick Ingredients to Match" beside it.
  Saving on Match Ingredients: each row change is still written at once, but only Save counts as a save. A visit (a token kept in the
  match history entry, so a return from the food finder is the same visit) keeps a snapshot of the rows, servings and yield from opening
  (recipeimport.js matchSnapshot). Save goes back (to the Recipes tab, or wherever matching was opened) at once when every row is matched.
  When rows are not matched (unmatched, skipped or Check Amount) it opens an in-page choice, "Save Recipe" ("N ingredients are not matched."):
  Save Without Them (DELETE /api/meals/{id}/uncounted, nothing stored for those rows; with no matched row it only shows "A recipe needs at least
  one ingredient..." and stays), Keep Them to Finish Later (saves, the rows stay as unmatched reference lines with zero nutrition) and Cancel.
  Skip only marks a row; Keep Them keeps skipped rows, Save Without Them removes them. Back (top and bottom)
  leaves at once when nothing changed; otherwise it asks "Discard Changes?" and writes the snapshot back (restoreBody: one bulk PATCH for
  the rows, PATCH servings and yield) before leaving. Leaving by the bottom nav or the browser back keeps the changes. Accepted Claude
  estimates stay as foods. Recipes on the Recipes tab, Add and Saved show "N of M matched" for partial recipes and open and log like complete ones; the recipe screen and the Add checklist add the quiet sentence "N ingredients are not counted.".
- Saved (Settings, then Saved; since v92 My Foods, opened from Add, without the Recipes section or the Meal filter, see My Foods in Add): Favorites, Recipes and My foods lists with meal tag chips, rename, delete, recipe item editing, Remove From My Lists, and the food form for My foods.
  Refresh Nutrients (js/refresh.js), each button using the Search Only or Search Then Claude choice saved in Settings, Display (issue #43), is a button in the food edit form (shown for every edited food, with a hint when it has no barcode) and in the picker (only when the food can be looked up and has a blank nutrient); it fills the blank boxes and never overwrites. My Foods also has Refresh All Missing, at most 10 foods per tap, one after another, stopping at a rate limit, with a summary of how many were done and how many are left.
  Refresh logged foods (refreshLoggedControl in js/refresh.js): Today has a Refresh Nutrients button under Micro Nutrients (the logged foods of the viewed day, hidden when nothing needs it) and Settings has Refresh All Logged Foods (every food ever logged). Both take ids from /api/foods/missing-nutrients, say how many foods will be checked, run at most 10 per tap one after another, stop at once on a 429 with a rate limit message, skip foods without a source, remember which foods were already checked this visit so tapping again continues, and report foods checked, values filled and foods left. Today repaints after a batch.
  A search box filters all three sections by name (every word must match, case ignored). The Meal filter (All, Breakfast, Lunch, Dinner, Snack, Dessert, Untagged) uses the tags and applies to Favorites and Recipes only, strictly (an untagged item is not shown under a meal here). Each section shows 20 items with a Show More button. Remove and delete reload in place, so the search and filter stay.
- Source labels (util.js `sourceLabel`, dom.js `sourceBadge` and `sourceLine`): foods carry `source` (off, fdc, custom, ai), shown as a tiny text badge (Open Food Facts, USDA, Custom, Claude) in the sub line of Add lists and search results, on the Saved rows, under the name in the picker and on the food edit form. Claude foods get a filled badge plus an Estimate word in rows and the note "Values are estimates from Claude." in the picker, the draft form and the Ask Claude screen, which also says it is not a database search. Regular sources get no note. Today shows it too: `/api/day` entries carry `source` (a LEFT JOIN on foods, null when the food row is missing), as a badge in the list row's sub line and under the food name in the pinned Food column of the table.
- New Recipe (Recipes tab button, js/recipe.js, the Create Recipe flow): name, ingredients, meal tags, Save (POST /api/meals). Add Ingredient opens the Add screen in ingredient mode (search, Scan Barcode, Enter Manually, Favorites and Past Foods tabs, no meal choice); a food opens the picker with a Done button, which returns the amount and unit to the draft (the picker's Serving unit works as usual). Tapping a draft ingredient adjusts it the same way, and the x removes it. The draft lives in app state until Save, and Save returns to the Recipes tab. Add has no recipe buttons; its Recipes sub-tab logs recipes.
- Settings (before v102; see Settings Trim and Autosave for today's layout): start screen, goals (kcal and split), sign out, Claude status (used/cap), personal Claude key, cap, model and
  input and output prices (Input Price and Output Price, USD per Million Tokens; each hint gives the unit, a sample for the default model
  claude-haiku-5-5 of 0.10 and 0.50 also shown as the placeholder, that cost is not shown unless both prices are set, and a new-tab link
  "Anthropic Pricing Page" to https://platform.claude.com/docs/en/about-claude/pricing; the admin price fields match),
  Connect SSO (plain link to /auth/oidc/link, shown when /api/auth/config oidc is true and me.sso_linked is false) and
  Disconnect SSO (POST /api/auth/sso/unlink, shown when linked and has_password). The app opens Settings for `/#settings` (js/routes.js reads it as `#/settings`).
- First run: when /api/auth/config needs_setup is true, show a setup form (username and password since v89; the display name is the username) posting to
  /api/auth/setup instead of the login screen.
- Admin page (only when me.is_admin; every Claude field and the three Allow Claude switches carry a hint with their default): Users, Sign-in (OIDC fields, redirect URI with copy button, checklist, Test connection,
  local login toggle), Claude and USDA settings, Log.
- Macro balance bar (util.js `macroBarParts`, chart.js `macroBar`): thin stacked bar of calorie share from carbs, protein and fat (4/4/9 kcal per g)
  using --c-carbs, --c-protein, --c-fat; `role="img"` with aria-label "Carbs 50%, Protein 30%, Fat 20%"; percents sum to 100; no bar when all macros are zero.
  Shown on Today entries, Add list rows and search results, and in the picker (live), unless Display turns it off. The picker also shows the numbers, so color is never the only cue.
- Install and launch: manifest has 192, 512 and maskable 512 PNG icons plus the SVG, background_color and theme_color match the light background; index.html has
  apple-touch-icon (180), apple-mobile-web-app-capable, status bar style and light/dark theme-color. A fixed `#splash` overlay (icon on --bg) fades out when the first
  screen has rendered, with an inline 6 s safety timeout. No iOS apple-touch-startup-image sizes.
- Light and dark via prefers-color-scheme. Large tap targets, no confirmation dialogs (v86): deletes act at once and offer Undo on the shared toast; the
  only guard left is Delete Forever, a two step inline button. Escape all
  text with textContent, never innerHTML with data. Register sw.js to cache only the static shell.
- Meals are one ordered list, five long: Breakfast, Lunch, Dinner, Snack, Dessert (core.MEALS on the server, util.js `MEALS` and `MEAL_LABELS`
  on the client; every selector, chip row, filter, Today group and table subtotal is built from it). Dessert is a full meal after Snack
  but is never chosen by `guessMeal` (time of day); it is only ever picked by hand, as the Default Meal or on the Meal selectors. No table
  has a CHECK on meal (meals are validated in core.MEALS only), so older databases need no migration and take dessert at once
  (tests/test_dessert.py). Untagged favorites and recipes show under every meal, Dessert included. Meal chips wrap on a narrow phone.
- Picker layout never shifts while units or amounts change: the "1 serving = 28 g" line (`.base-line`) always takes one line of height and is
  empty when there is nothing to show (label unit, serving, %), and the Estimated Conversion badge sits in a fixed `.badge-slot` that is
  hidden with visibility, not removed. Both stay on one line (ellipsis), so the unit wheel, kcal and macro block and the Meal and Log
  controls below keep their position for every unit (the Meal and Log footer is sticky since v87).
- Update banner (js/update.js `watchUpdates`, `updateBanner`, `startUpdates`): sw.js no longer calls skipWaiting while installing; a new worker waits.
  When one is installed and waiting while another controls the page (or a new worker took over by itself), a sticky bar at the top of the app
  reads "Update Available" with a Reload button (role status, light and dark). Reload posts `{type: 'SKIP_WAITING'}` to the waiting worker (sw.js
  answers with skipWaiting), then reloads on controllerchange (with a short timer as a fallback). A fresh install, with no earlier controller,
  shows nothing. The page also asks the registration for a newer worker whenever it becomes visible. Bump the sw.js cache name (now v51) with
  every change to the shell and list new js files in SHELL.
- Do not ship a mock server. Test pure helpers (picker math, number formatting, day grouping) with node scripts in tests/ui,
  run with `node --test tests/ui`. Keep those helpers in their own module (js/util.js) so node can import them.

## Compatibility (firm requirement, added by the user)

Maximize compatibility. Every feature needs a working fallback, and nothing may be hidden behind a single browser.
- Browsers: current and previous major versions of Chrome, Edge, Firefox, and Safari on macOS and iOS 15 and later, Android Chrome and Firefox.
  JavaScript is ES2020 at most (no top-level await, no `.at()`, no `structuredClone`, no `crypto.randomUUID`). CSS avoids `:has()`, container queries and
  other new features unless a fallback exists (use `vh` before `dvh`, safe-area insets for notched phones).
- Feature detect and degrade: service worker and manifest are optional enhancements; app works without them.
- Barcode scanning: use `BarcodeDetector` when present. Where it is missing (iOS Safari, Firefox) lazily load a vendored decoder from app/static/vendor/
  (a small minified third party barcode decoder file with its license text, loaded only when needed, no npm). If the camera is blocked or the page is not
  HTTPS, fall back to a file input with `accept="image/*"` (no `capture`, so phones offer the photo library as well as the camera) that decodes the still photo, then to typed digits.
- Input: the picker wheel must work with touch, mouse wheel, and keyboard (arrow keys), plus a typed value. Accept both "," and "." as the decimal separator
  (`inputmode="decimal"`). Respect prefers-reduced-motion. Labels and focus states for screen readers and keyboard users.
- Photos for Claude: always re-encode through a canvas to JPEG before upload so HEIC and large phone photos work everywhere.
- Dates: the client always sends its own local date as `day` (YYYY-MM-DD) on every call that needs one, so time zones never put an entry on the wrong day.
  The server default (its local date) is only a fallback.
- Server and deployment: Docker image must build on amd64 and arm64 (no platform-specific wheels beyond what pip provides, no compiled extras).
  Python 3.10 or newer syntax compatibility is preferred (use `from __future__ import annotations`). SQLite data directory must be a local disk
  (note in README that network filesystems such as NFS can corrupt SQLite WAL files).

## Quality bar

Every module ships with tests that run offline in under 10 seconds. No secrets in code. No print debugging. Clear error messages. Keep functions short.

## Today Keeps Its Place (v51)

- Removing an entry (X on a row, in List or Table), Remove Recipe on the recipe log screen, changing a portion (picker or recipe log) and Refresh Nutrients
  repaint Today without jumping to the top. Real navigation (a tab, a new screen) still starts at the top with focus on main.
- app.js `holdToday(e)` stores `state.hold` (util.js `todayHold`: scrollY, the row key from `entryKey`, its index, the day). Remove buttons carry `data-row`. `render`
  takes the hold for the next Today render only (same day, and only from Today, the picker or the recipe log), skips the early clear of main so the page keeps its height,
  then `restoreToday` scrolls back and focuses with util.js `holdTarget`: the opened row's own button when it is still there, else the remove button that took the
  removed row's place (the last one when the last row went), else the Today heading when no rows are left. At the very bottom of a page that shrank the browser clamps scrollY.
- The quiet Refresh Nutrients control on Today starts hidden, so the page does not shift when it turns out to be unneeded.

## Recipe Logs on Today (v50)

- A logged recipe is one row on Today. Every ingredient is still its own entry (snapshot nutrients, history, totals, micros,
  goals and Refresh Nutrients unchanged), linked by `entries.group_id` (INTEGER, null = a plain entry, added in place by core.init with
  index entries_group) to one `entry_groups` row: `id, user_id, day, meal, meal_id` (the recipe, no foreign key, so a log outlives a
  deleted recipe), `name` (the recipe name at log time), `amount, unit` (the portion: serving, pct or a yield unit), `fraction` (share
  of the whole recipe) and `portions` (JSON snapshot of meal.portions, so the log rescales even after the recipe changes or is deleted).
  `recipe_logs` (tags and Most Used counts) is unchanged and separate. Entries logged from recipes before v50 have no link and stay
  separate rows; there is no data to group them.
- POST /api/meals/{id}/log creates the group. Without amount the portion is the whole recipe (servings servings); with items (the Add
  checklist) amount and unit, when sent, only name the portion.
- /api/day `entries` holds plain entries (`kind` "food", every entry also carries `group_id`) and, at the place of its first ingredient, one
  item per recipe log: `{"kind": "recipe", "id": null, "group_id", "meal_id", "day", "meal", "name", "brand": null, "food_id": null,
  "source": null, "amount", "unit", "fraction", "servings": null, "portions", "parts": [entries], kcal, carbs, protein, fat (sums, 2 places)
  and every micronutrient (sum of the parts that know it, null when none)}`. totals, percent, remaining and micros (known and count count
  ingredient rows, as before) are computed from the ingredient rows exactly as before.
```
GET    /api/entry-groups/{id} -> recipe log item          # own only, 404 otherwise
PATCH  /api/entry-groups/{id} {amount?, unit?, meal?}      # amount and unit: one of its portions (core.recipe_fraction, at most 100 whole
       # recipes); every row is scaled by new fraction / old fraction and worked out again from its food like PATCH /api/entries
       # (the snapshot is scaled when the food is gone or its unit unreachable). meal moves every row.
DELETE /api/entry-groups/{id} -> {"deleted": id, "undo": token}   # removes every row of the log; undo puts them all back (v86)
POST   /api/entry-groups/{id}/copy {day?, meal?, amount?, unit?} -> recipe log item   # logs it again as a new group (Yesterday on Add);
       # meal defaults to the log's own; counts in recipe_logs and tags the recipe when it still exists and a meal is given
```
  PATCH /api/entries/{id} with another meal takes that row out of its group; deleting the last row of a group deletes the group.
  GET /api/quick/yesterday lists a recipe log once (`kind` "recipe", group_id, meal_id, name, amount, unit, fraction, portions, meal, kcal,
  carbs, protein, fat, parts = row count), ordered with the food items by entry id; its rows are not listed as foods. Past Foods (recent)
  and meal counts still see every ingredient row. POST /api/meals/from-meal takes the ingredient entry ids, so a recipe saved from Today
  holds ingredients, never a recipe inside a recipe.
- Client: recipeimport.js `isRecipeLog`, `recipeAmountText` ("1 serving", "1/2 serving", "25% of the recipe", "250 g"),
  `entryAmountText`, `saveRecipeRows` and `tickedIds` (Save As Recipe: one ticked row per recipe log standing for its parts), `scaledLog`
  (live preview). Today's list row and table row look like an entry with a
  Recipe badge in place of the source; tapping opens js/recipelog.js (`recipelog` screen, params groupId): name, portion and ingredient
  count, combined calories, macros, macro bar and shown micros (live while the amount changes), Change (Amount and Of the recipe unit,
  Meal, Save Changes, one PATCH with what changed), the read only Ingredients (amount, kcal, source) and Remove Recipe. Remove Recipe and the
  row's X delete the group at once and show Undo on the shared toast (v86; REMOVE_RECIPE_CONFIRM is gone). Yesterday on Add (a meal row's items since v91) shows a recipe log as one row; tapping opens the same
  screen with params.copy (heading Log Again, button Log, no Remove, Add tab marked), which posts /copy for today.

## Match With Search, editing on Match Ingredients, Add order (v42)

- v77: the Match Ingredients page, Match Selected and its switch were replaced by Recipe First (below); match-search and the items routes are unchanged.

- Match Selected has a method switch "Match With: Search | Claude" (js/recipeflow.js, helpers in recipeimport.js `MATCH_METHODS`, `matchMethod`,
  `methodBatch`, `matchDoneText`; segmented buttons with aria-pressed, session state ctx.flow.method, default Search; the switch is hidden and
  Search is used when Claude is off or not set up). The button reads Match Selected With Search or With Claude. Checkboxes and Select All show on every
  row that is not skipped, with or without Claude. Claude keeps its confirm dialog, cost and 15 rows per request; Search has no confirm, uses no
  credit and takes up to 40 rows (the rest stay ticked, and the note says so). Ask Claude on a row always uses Claude.
- `POST /api/recipes/{meal_id}/match-search` {"item_ids": 1..40, "source"?: all|off|fdc} -> {"proposals", "method": "search", "rate_limited": bool} (recipe_ai.py). No key,
  feature switch or cap is checked and Claude is never called. Candidates per row: my own foods (favorites, past foods that are not hidden, foods I
  made), then foods saved on the server, USDA and Open Food Facts (top 5 each; source off or fdc restricts all of them, own foods included). Scoring
  (`name_score`, `pick_best`) is word overlap with light singulars; the part of a name before its first comma counts as its own name ("Butter, salted"
  is Butter). Class 2 is the same words, 1 holds every query word, 0 at least half; nothing else is a candidate. Order: class, then my own foods, then
  overlap score, then the shorter name before any comma, then source order (own, server, USDA, Open Food Facts). So "butter" picks Butter over
  Peanut butter, and my own food wins only against an equal class. An exact name among my own foods skips the network; a repeated name is looked up
  once. Proposals have the Claude shape (kind candidate or none, food, amount and unit through units.match_amount on the recipe line, check, grams,
  preview, warnings) plus method "search" and a note ("Same name in USDA", "Closest name in your foods"). No candidate gives kind none with
  "No match found." and nothing is saved; a chosen remote food is saved like Claude's. Accept, Accept N Suggested Matches, Change and Skip work as before;
  the heading reads Suggested Match (Search Result when none).
- Editing: Edit Ingredients on the recipe screen and in Saved opens Match Ingredients with params.edit (same page, a different intro; Back and Save as above).
  Every row has Search, Scan Barcode, Ask Claude, Edit Amount, Skip and Remove (not when one row is left); Add Ingredient takes a typed line
  (split by parseIngredientLine) with Add or Add and Search. `POST /api/meals/{id}/items` {"src"?, "food_id"?, "amount"?, "unit"?, "check"?,
  "skipped"?, "position"?} adds a row (409 past 100) and answers the recipe plus "added"; `DELETE /api/meals/{id}/items/{item_id}` removes one
  (409 for the last). Unmatching a row that has no imported line (a recipe built by hand) keeps the food's name and amount as its line, so it can be
  searched again. The match snapshot keeps each row's line; Back (restoreBody: remove, add with position, items, meal) deletes rows added since, puts
  removed rows back in place and restores the rest. The old checklist (js/app.js mealScreen) is only for logging from Add, Recipes.
- Add screen order, top to bottom: Enter Manually and Scan Barcode (equal width), Search, Source, Meal (not in ingredient mode), the tabs and lists.


## Shared Recipes (v54, issues #18 and #25)

- `meals.shared INTEGER NOT NULL DEFAULT 0` (added in place by core.init), so every existing recipe stays private. `recipe_logs.user_id INTEGER`
  (added in place; null on older rows means the recipe owner) makes Most Used counts per viewer. `settings.recipe_owner TEXT NOT NULL DEFAULT 'mine'`
  (core.RECIPE_OWNERS mine, shared, all; returned and validated by GET/PUT /api/settings/display, anything else 400, a bad stored value reads as mine).
- Read (GET /api/meals/{id}, log, duplicate, Cooking): my recipe or a shared one (core.visible_meal); anyone else's private recipe is 404, admins included.
  Write (PATCH /api/meals/{id} incl. shared, items routes, uncounted, DELETE, and recipe_ai match and match-search): the owner, or an admin for a recipe
  they can read (core.writable_meal); anyone else gets 403 on a shared recipe. own_meal (owner only) remains for new rows of my own.
- `GET /api/meals?owner=mine|shared|all` (default mine, as before; shared = other users' shared recipes). Each meal also carries `shared`, `mine`,
  `can_edit` and `owner` {"id","name"} (display name, else username). `counts` are the viewer's own logs.
- `PATCH /api/meals/{id} {"shared": bool}` (bool only, else 400). `POST /api/meals/{id}/duplicate {"name"?}` copies a readable recipe into a new private
  recipe of mine (every row with its imported line, skipped and Check Amount state, tags, servings, yield, steps; not logs); name defaults to "<name> (Copy)".
- Logging someone else's shared recipe (POST /api/meals/{id}/log, entry-groups copy) writes entries to my log only, counts in recipe_logs with my id
  and never adds tags to their recipe. Foods are one shared table, so the owner's custom foods resolve for everyone. log_entry(revive=False) on
  another owner's recipe clears only my deleted_foods row and never un-deletes the owner's food for everyone. GET /api/saved stays own only.
- Client: util.js `RECIPE_OWNERS`, `RECIPE_OWNER_LABELS`, `recipeOwner`, `filterRecipeOwner`, `ownerText` ("Shared by Ann", "Shared" for my own shared
  one), `ownerEmptyText`, `DEFAULT_DISPLAY.recipe_owner`. The Recipes tab loads GET /api/meals?owner=all and filters with an Owner filter chip row
  (Mine, Shared With Me, All) between search and the Meal filter, saved at once as recipe_owner; since v89 the row shows only once a recipe is shared (`sharingInUse`). Cards show the owner line. The recipe screen shows the
  owner line; with can_edit it adds a Sharing section (switch "Share With Other Users", hint stating it is off by default) and a Duplicate section,
  otherwise only Steps (read only) and Make It Yours with Duplicate. Add, Recipes lists mine and shared (owner in the sub line, delete only on mine).
  Shell cache macrolog-shell-v57 (v57, issue #32: amount boxes keep the exact stored value until edited).

## From Previous Recipe (v64, issue #40)

- `app/ingredients.py`: `words()` (the Search normalizer, lowercase words with light singulars, now shared by recipe_ai `_words`) and `key()`: lowercase, text in
  brackets and after the first comma dropped, numbers, fractions and units (cup, tbsp, g, clove, can ...) and preparation or size words (chopped, fresh, large ...)
  dropped, plural to singular (ies to y, oes, s; ss, us and is endings stay), words sorted. Words that change the food (whole, dried, brown, ground) stay.
- `recipe_ai.previous_matches(user_id, names, exclude_meal, source)` runs one SELECT over meal_items joined to meals and foods (existing meal_items_meal
  index; no schema change): recipes with user_id = me or shared = 1, rows matched (food_id set, not skipped, src_name set), the food not deleted
  (foods.deleted = 0 and not in deleted_foods for me), not the recipe being matched, and f.source = source when the Search source is off or fdc. Names are
  keyed in Python and only the wanted keys kept. Per key the food wins by newest recipe id, then times matched, then newest row id (meal_items has no
  timestamp, so recipe id is the recency). Other users' private recipes are never read. No query when no name has a key.
- match-search: a row with an earlier match gets that food first (kind candidate, note "Matched to this food in an earlier recipe", `from_previous: true`), with no
  network lookup for it, so it is also faster and never rate limited. Other rows search as before.
- POST /api/recipes/{id}/match (Claude): the earlier food becomes candidate 1 for its row (one per row, at most 15), the row block gets `earlier match: [1]`
  and the instruction asks Claude to prefer it. A proposal that ends on that food has `from_previous: true`; when Claude chooses no candidate (null, missing
  row or an estimate) the earlier food is used instead. Claude may still pick another candidate when the line clearly differs.
- Client: Match Ingredients shows the cue "From Previous Recipe" in the proposal head (instead of Database Match), and under Accept N Suggested Matches the
  line "N of these are From Previous Recipe." (`previousCountText`, `PREVIOUS_CUE`). Tests: tests/test_previous_match.py, tests/ui/fullclaude.test.mjs. Shell cache macrolog-shell-v64.

## Recently Deleted Recipes (v65, issue #41)

- `meals.deleted_at TEXT` (null = not deleted; added in place by core.init, existing rows untouched). DELETE /api/meals/{id} sets it
  (UTC ISO time, core.now) and keeps every child row (meal_items, recipe_tags, recipe_logs, steps, servings, yield, shared), answering
  {"deleted", "deleted_at", "days_left", "purge_days"}. Same rights as before: the owner, or an admin for a shared recipe (core.writable_meal).
- A deleted recipe is left out everywhere a recipe is read or matched: core.own_meal and core.visible_meal (so GET, PATCH, items routes,
  uncounted, log, duplicate, Cooking and recipe_ai match and match-search answer 404), GET /api/meals (every owner filter, which feeds the
  Recipes tab and Add), GET /api/saved, recipe_ai.previous_matches, and core.count_log (logging again from a recipe log copy neither counts
  nor tags a deleted recipe).
- Logged entries keep working: entries snapshot nutrients and entry_groups snapshot the name, portion and portions (no foreign key), so Today,
  history, the recipe log screen, PATCH, delete and copy of entry groups are unchanged after a delete and after a purge.
- `POST /api/meals/{id}/restore` -> meal (deleted_at cleared, everything exactly as before); `DELETE /api/meals/{id}/purge` -> {"purged": id}
  (hard delete of the recipe and its meal_items, recipe_tags and recipe_logs). Both only for a deleted recipe: same rights as delete
  (owner, or admin for a shared one, 403 for anyone else on a shared one), 404 for another user's private or an unknown recipe, 409 "This recipe
  is not deleted." for a recipe that is not deleted. `GET /api/meals/deleted` -> {"meals": [meal + "deleted_at","days_left"], "purge_days": 30}:
  my own deleted recipes (shared or not), newest first. An admin's Undo restores a shared recipe they deleted; it then appears only in the owner's list.
- Auto purge: core.RECIPE_PURGE_DAYS = 30. core.purge_deleted removes recipes deleted more than 30 days ago, at startup (core.init) and on
  GET /api/meals and GET /api/meals/deleted. days_left is the whole days left, rounded up.
- Client: js/trash.js (pure, tests/ui/trash.test.mjs): RECIPE_PURGE_DAYS, UNDO_MS (10 s), `deleteRecipeConfirm` ("Delete This Recipe? ... moves to
  Recently Deleted for 30 days ..."), `deleteForeverConfirm`, `deletedNoticeText`, `restoredText`, `purgedText`, `deletedHint` (states the 30 day
  default), `deletedTitle`, `daysLeftText` ("12 days left", "1 day left", "Last day"), `sortDeleted`, `withoutDeleted`. js/undo.js `showUndo` is the
  Undo notice, on the shared toast since v85 (js/toast.js, see Shared Toast and Undo): a fixed bar above the bottom nav (role status, polite), Undo and Dismiss, about 10 seconds, paused while hovered or focused, Escape
  closes it, one at a time; Undo calls restore and repaints the current screen (app.js `ctx.repaint`). Every recipe delete uses saved.js
  `deleteRecipe` (recipe screen, Saved, the x on Add's Recipes list).
- Recipes tab: Recently Deleted (N) at the bottom, a collapsible section (details) shown only when there is something, with the hint, each
  recipe's days left and summary line, Restore and Delete Forever (since v86 a two step inline button, see Undo Instead of Confirms). No new hash route.
- Tests: tests/test_recipe_trash.py, tests/ui/trash.test.mjs. Shell cache macrolog-shell-v65 (js/trash.js and js/undo.js added to the shell).

## Auto-Match After Import

- Removed in issue #56 (v83): the setting, `autoRun`, the plans and the banner are gone. See Match and Match With Claude. Kept for history.
- v77: runs on the recipe screen right after Save Recipe (Recipe First); Match Selected below now reads Match All, and nothing is ticked.
- v78 (Match Ingredients Prompt, below): nothing runs after Save Recipe any more. The setting now sets what the recipe screen's Match Ingredients button does. Every statement below that says matching runs after save, once, or through `autoRun` and `takeAuto` is superseded; the plans, routes, confirm, cap and Full Claude Use rules are unchanged.

- Settings, Display has Auto-Match After Import (select: Search, Claude, Search Then Claude, Off; saved at once like the other Display choices, per user,
  default Search) with a hint that states Search is the default, that Search is free, that the Claude choices use Claude requests (cost shown first when Confirm
  before using Claude is on) and fall back to Search when Claude is not set up, and that Off leaves every ingredient to match. Server: `settings.auto_match`
  (plain TEXT, no CHECK constraint, so the new values need no migration), `core.AUTO_MATCHES` = search, claude, search_claude, off, returned and validated by
  GET/PUT /api/settings/display (anything else is 400, a bad stored value reads as search). Client: util.js `AUTO_MATCHES`, `autoMatch`,
  `DEFAULT_DISPLAY.auto_match`; recipeimport.js `autoMatchOn` (every value except off), `autoMatchPlan(setting, aiOn)`, `autoClaudeBatch`.
- Claude options (same flow as Match Selected With Claude, no new route): `autoRun` computes the plan with aiOn = Claude is set up and the recipe switch is on.
  Search runs Search only. Claude asks Claude about every unmatched row (up to 15, the rest stay ticked). Search Then Claude runs Search first, then asks Claude
  about the unmatched rows that have no food proposal (up to 15; with Full Claude Use about every row not taken from a previous recipe, see Full Claude Use). `confirmClaude` runs first (respects confirm_ai, shows the request count and cost, blocks past the
  monthly cap); Cancel leaves those rows unmatched and ticked with a quiet note, keeping any Search proposals. With Claude not set up or the switch off, Claude and
  Search Then Claude run Search only and add the note "Claude is not available, so Search ran instead." A Claude failure keeps the Search proposals and adds a quiet
  note. Proposals are Claude Suggests like a manual run, never accepted automatically; Accept N Suggested Matches works as before.
- Save Recipe (ctx.flow.saved in app.js, v77; was Save and Continue) sets a one-shot in memory (`state.autoMatch` = the new meal id) unless the setting is Off. The recipe screen (v77; was Match Ingredients)
  takes it once (`ctx.flow.takeAuto`, params.saved only), so reopening a recipe, a return from the food finder, Back and a reload never search again.
  Nothing is stored for it.
- The page renders at once with every unmatched row ticked, then `autoRun` (recipeflow.js) calls POST /api/recipes/{id}/match-search on the unmatched rows
  (recipeimport.js `autoMatchIds`: the same 40 row cap, the Default Search Source or the Source chosen on Add). Status "Finding Matches..." while it runs,
  with Match Selected disabled and the rest of the page usable. The Search setting never asks Claude and uses no credit. Proposals are kept like a manual Search (Suggested
  Match with source badge, amount and unit from units.match_amount, Estimated Conversion or Check Amount where relevant) and "Accept N Suggested Matches"
  appears. `autoMatchResult` drops answers for rows that were matched or skipped while it ran; only rows that got a food are un-ticked, rows without one stay
  ticked for a manual Match Selected. On a failure the rows stay unmatched and ticked and a quiet note says suggestions could not be found (never an error,
  never blocks).
- USDA rate limit: `lookup.search(query, limit, state=None)` sets state["limited"] on a 429. match-search shares one state per request: after a 429 rows
  still waiting skip USDA (checked inside the concurrency gate, so up to SEARCH_CONCURRENCY lookups already in flight may also be refused), they still use
  my foods and Open Food Facts, carry "skipped": true (and "Not searched." when nothing was found) and the response has "rate_limited": true. The page shows the
  quiet note "USDA lookup limit reached. Rows below were not searched." above the rows (`rateLimitNote`), for manual Search runs too, cleared by the next search.

## Screen URLs (v58, issue #22)

- Hash routes, so the server, sw.js and the auth redirects are unchanged. One table in js/routes.js (no DOM, tested in tests/ui/routes.test.mjs):
  `#/today`, `#/today/log/{groupId}` (recipe log), `#/add`, `#/add/food/{foodId}[?meal=]` (picker), `#/add/recipe/{mealId}[?meal=]` (log checklist),
  `#/recipes`, `#/recipes/{id}`, `#/recipes/{id}/cooking`, `#/settings` (also the legacy `#settings`), `#/saved`, `#/admin`. Ids are positive whole numbers.
  Since v106 also `#/today/{YYYY-MM-DD}` (Today on a day) and `#/calendar[/{YYYY-MM}]`, both marking the Today tab.
- Pure helpers: `parseRoute(hash)` (route or null), `formatRoute(name, params)` (hash or null), `routeUrl(name, params, current, inFlow)`,
  `startRoute(hash)` (null for no hash, Today for an unknown route) and `tabOf(name)` (the bottom bar button; it replaces app.js NAV_OF, and
  `params.nav` and the recipe finder rule still win in app.js `navKey`).
- Screens without a URL keep the one they were opened from, so a reload opens that parent: import, review, Match Ingredients, Create Recipe, scan,
  lookup, manual, Claude, edit food, the picker for a logged entry or a recipe row, a recipe log copied from Yesterday, and the food finder and picker while
  they serve a recipe (app.js `inRecipeFlow`). In progress flows never resume mid flow.
- app.js `go` pushes or replaces the history entry with its URL; popstate renders the entry's state as before, and a hash typed by hand (an entry
  without state) opens its route. A reload or sign-in opens the URL (or the Start Screen without one); the entry's own params are kept when they
  format to the same URL (a picker amount), and its depth is kept so Back still walks the entries from before the reload.
- A screen opened from a URL that answers 403 or 404 (another user's or a deleted recipe) opens Today in its place; Admin for a non admin opens Today.
- The URL waiting for sign-in is kept in sessionStorage (`macrolog-route`) so single sign-on, which leaves the page, comes back to it. Sign Out
  clears the URL and that key, so the next sign-in opens the Start Screen.
- Today keeps its place (v51) and the Update Available reload are unchanged; a reload after an update reopens the same screen.

## Full Claude Use (v59, issue #26)

- Per user setting `full_claude` in GET/PUT /api/settings (settings.full_claude, default off, booleans only). Settings, Claude has a checkbox
  Full Claude Use right above the key section (claudekey.js `renderFullClaude`, saved at once) with the hint "Off by default. ..." (`FULL_CLAUDE_HELP`)
  no cost table and no warning (removed in v84, issue #57). No Confirm before using Claude setting exists.
- When on, Claude runs on its own in four places. Each step needs the admin switch named and a usable key, else it is skipped silently; each
  uses the normal reservation and the monthly cap (never exceeded: at the cap nothing is sent and one quiet note says "Monthly Claude limit
  reached, so Claude was not used.", util.js `CLAUDE_CAP_NOTE`); it then goes ahead with no dialog
  (util.js `autoClaudePlan` gives off, cap or run; notice.js `autoClaude`).
  1. (Issue #56: superseded by Match With Claude, which under Full Claude Use asks Claude about every unmatched row except a food from a previous
     recipe; the setting and `effectiveAutoMatch` are gone. The rest of this item is history.) Auto-Match After Import (ai_allow_recipe): util.js `effectiveAutoMatch` turns Search (or an unset or bad value) into Search Then Claude;
     an explicit Claude, Search Then Claude or Off is never changed (a stored explicit "search" is the default and cannot be told from a choice, so it
     is treated as unset). Issue #40: Search Then Claude used to ask Claude only about rows Search left without a proposal, and real USDA and Open Food
     Facts data proposes something for every row, so Claude never ran and nothing said so (the mocks only missed a row or two). Under Full Claude Use
     `autoClaudeBatch(items, props, true)` now asks about every unmatched row except proposals with `from_previous`; `claudeKeep` keeps a Search
     proposal when Claude finds no food for that row. Without Claude the run does Search and always shows a note (`claudeOffNote`: recipe switch off
     "Claude recipe matching is turned off on this server, so Search ran instead.", else "Claude is not set up for you, so Search ran instead."); at
     the cap `CLAUDE_CAP_NOTE`; a failure `AUTO_CLAUDE_FAILED`. A skip is never silent.
  2. A search on Add with no result (remote search, text up to 200 characters, ai_allow_lookup) asks POST /api/ai/lookup for one estimate,
     shown with the Claude badge, Estimate and "Nothing was found in the databases, so this is a Claude Estimate." plus Enter Manually; kept for
     the session (state.fallback) so Back asks nothing again. A barcode Not Found screen cannot describe the food, so it offers a typed lookup
     instead ("Claude Estimate", Describe the food for Claude, Ask Claude for an Estimate); the draft keeps the barcode.
  3. Refresh Nutrients (ai_allow_lookup): POST /api/foods/{id}/refresh-nutrients?claude=1 first fills from the source as before, then, when
     the setting, switch and key allow it, one Claude request (ai.fill_micros, tool record_micros, max 400 tokens, the food's name, brand,
     serving and macros in <food> tags as data) estimates the still blank micronutrients. Only null values are written, never an existing one;
     values out of range or not asked are dropped. They are marked in foods.ai_micros (comma list, added in place, returned as the list
     `ai_micros`; editing a value drops its mark) and named "Claude estimated ... These are estimates." in the picker and the food form.
     The answer adds `claude_filled`, `claude_note` (cap or failure, never an error) and `claude_capped`; `filled` includes both.
     Without a source (no id or barcode) and with Claude allowed the food is still refreshed by Claude, and
     GET /api/foods/missing-nutrients?claude=1 then lists such foods too. Today's and Settings' bulk buttons ask once per batch
     ("Uses up to 10 of your ... requests", status micros=N) and stop asking Claude for the rest of a batch at the cap.
     A source rate limit or outage still answers 429 or 502 as before. Without claude=1 (Search Only) Claude is never called, with Full Claude Use on or off.
     Issue #42: the claude flag no longer needs Full Claude Use, because Search Then Claude is a setting; it is still ignored when the switch, the key or
     the cap does not allow it (`core.claude_fill_ready`). Issue #43: the Search Only or Search Then Claude choice moved out of the Refresh buttons
     (Today, Settings Refresh All Logged Foods, Saved Refresh All Missing, the picker and the food form show none) into Settings, Display: a select labeled
     Refresh Nutrients (micros.js `displaySection`, saved at once) with a hint that states both defaults and, when Search Then Claude cannot be used, the
     reason ("Search Then Claude is not available. ...") under it. Every Refresh button uses the saved choice. The choice is display.refresh_mode (default search)
     with display.refresh_mode_set (bool, column settings.refresh_mode_set INTEGER NOT NULL DEFAULT 0, added in place; PUT refresh_mode sets it; read as true
     when the stored mode is search_claude, so old saved choices keep working). util.js `resolveRefreshMode(setting, picked, full, st)` returns
     { wanted, value, reason, forced }: nothing picked gives Search Only, or Search Then Claude under Full Claude Use; a picked value holds, so an explicit
     Search Only survives Full Claude Use. Search Then Claude cannot be used when `refreshClaudeReason(st)` is not empty (no key, administrator switch
     ai_allow_lookup off, monthly cap reached, in that order); the run is then Search Only and `claudeGo` returns one quiet note
     (`refreshFallbackNote(reason)`: "Search Then Claude is not available, so Search Only ran. <reason>"), shown with the result. When Full Claude Use only
     made it the default the fallback is silent, except for a note at the cap. `refreshClaudePlan` gives off, cap or run with no dialog (v84).
     One quiet note at the cap. The hint states both defaults. Claude values stay estimates (foods.ai_micros).
  4. Import Recipe, Read With Claude (ai_allow_recipe), text and photos (v61, issue #35), sends at once with no dialog
     (matching no longer follows an import, see Match and Match With Claude). At the cap the buttons are
     disabled with the cap note, and a 429 shows that note. The label photo, typed lookup, Match Selected With Claude, Ask Claude on a row
     and the bulk Refresh Nutrients batches run with no dialog.
- Cost estimates (GET /api/ai/status `action_costs`, ai.action_costs, from the same token figures as the cost notice, conservative: text at
  its longest typical size, outputs at the notice's upper estimate). Prices are the user's active prices when set (personal prices on a
  personal key, else the admin prices), otherwise the Haiku 5.5 sample prices 0.10 USD input and 0.50 USD output per million tokens
  (`sample: true`). The server still sends them, but the app no longer shows them. These are estimates, not bills; the real cost is in Settings from ai_usage.

  | Action (estimates) | Tokens in / out | Sample prices |
  |---|---|---|
  | Label photo (1 photo) | 2300 / 400 | about 0.04 cents |
  | Claude lookup (typed, 200 characters) | 700 / 400 | about 0.03 cents |
  | Recipe import from text (8000 characters) | 2900 / 1700 | about 0.11 cents |
  | Claude match, 15 ingredients, with unit weights (v74) | 7750 / 2850 | about 0.22 cents |
  | Missing nutrients, one food | 600 / 150 | about 0.01 cents |
  | Heavy month: 30 lookups, 30 nutrient fills, 10 label photos, 8 recipe imports, 8 matches (86 requests) | | about 0.04 USD |

  The issue's older figures (0.3 to 2 cents per action, about 1 USD a month) assumed 1 and 5 USD per million tokens; at those prices the
  same heavy month is about 0.41 USD.

## Count, a Blank Unit and Typed Units (v61 issue #34, v62 issue #36)

- Issue #55 (v82) supersedes the unit control parts below: dom.js `unitControl` has no Custom choice and no typed unit box; the review and
  recipe screen pickers list only weights and volumes, and Claude's import no longer returns count. See Import Units Are Weights and Volumes.

- Issue #36 (v62): the Count unit shows lowercase, "count", in every unit selector and everywhere it is displayed (units.LABELS, util.js
  unitChoices, IMPORT_UNITS). The None choice is gone: every unit control (import review row, Match Ingredients amount editor, picker) ends
  with Custom, which reveals a text box ("Your Unit", placeholder "shell, scoop, splash" since v71) for the user's own unit; empty stays blank. dom.js
  `unitControl` is a select plus that box and reads like a select (.value, change event); the picker wheel has a Custom row and a "Your Unit"
  box under it. Typed units are saved as typed (`units.unit_or_blank`, util.js `unitToSave`): trimmed, spaces tidied, control characters
  dropped, at most 30 characters (units.MAX_UNIT; the server answers 400 past it), known words and aliases still become their canonical
  unit ("Cups" is cup, "Count" is count), anything else keeps its case ("Pinch"). A typed unit is any unit the server does not know
  (`units.is_custom`): it converts like count (the label's count word when the label is one, matching case and plural, else one serving per
  1), `grams` is None for it, and `core.check_amount_unit` accepts it for entries, previews, recipe rows and matches (available_units does
  not list it). It is shown as typed. match_amount and `matchAmount` keep the typed word and give no Check Amount. `available_units` no longer
  lists the blank unit, but "" still saves (a plain count), and an entry or recipe row with a typed or blank unit reopens in the picker on
  Custom with the word. Typed units are not collected into later selectors; the user types them again (the issue's "if simple" option was not
  taken).
- Issue #34 (v61): units.py `count` and the blank unit `""` (also accepted as None, "-" or "none" through `units.unit_or_blank`)
  are offered for every food (after the other units) and by every unit selector built from it (picker, Match
  Ingredients amount editor, recipe log). Both are a plain count: `servings_for` gives the label's own count word when the label is one
  ("3 count" on a "2 slice" label is 1.5 servings), else one label serving per 1. `core.check_amount_unit` accepts them, so entries,
  previews, recipe rows and matches may use them (an entry unit may be ""). A last used blank unit is kept by the quick lists.
- `match_amount` (and util.js `matchAmount`): no amount (None, 0, empty) gives None for any unit. Blank, Count and the other PLAIN_COUNTS
  use the label's count word, else servings, the same as before for piece or each. Nothing is guessed.
- Recipe lines (meal_items src_*): amount and unit are optional everywhere. POST /api/meals/import and the review screen save a line with
  neither as plain text ("salt, to taste"); the review unit box is a unit control (count, weights and volumes, and Custom for any word the recipe
  used or the user types). Claude's import leaves a missing unit null only without an amount (see Issue #44 below). The Cooking view and
  logs show them as text (cookIngredient keeps a line without an amount unchanged when scaling; a blank unit shows the bare amount).
- Match Ingredients Edit Amount: an empty amount keeps the line as plain text (skips the row) instead of an error.
- Not changed: the food form serving unit stays free text (count works typed), and the recipe total yield stays weight or volume only.
- Issue #44 (v70): an amount with no unit is count, and Claude and Search never produce a custom unit. Only a unit the user types in the unit control
  (Custom) stays custom.
  - `units.line_unit(amount, unit, name)` -> (unit, name), used by `recipe_ai.clean_recipe` (text, photo and URL import share it): no amount gives
    unit None; a known unit or alias gives its canonical unit (`units.known_unit`); no unit, blank or "none" gives count; any other word (clove, can,
    slice, pinch) gives count and joins the name, plural for an amount other than 1 and once only ("garlic" becomes "garlic cloves").
  - Issue #47 (v72): the to taste rule only applies to a line with NO real amount. `taste_line(text, note, unit, name, amount)` returns None when
    amount is above 0 or the text starts with an amount (`units.lead_amount`, which reads unicode fractions, "1 1/2", "1-1/2", ranges), so
    "1 ½ tablespoons olive oil (more as needed)" is 1.5 tbsp olive oil with the phrase in the note. `clean_recipe` recovers an amount Claude
    left out from the line's lead (`lead_amount`, `lead_unit`) and moves a phrase left in the name of a line with an amount into the note
    (`strip_taste`). The local splitter does the same (`parseIngredientLine`, "1-1/2" is 1.5). Plural unit words normalize everywhere.
  - To taste: `units.taste_line` (a line whose note, unit, name or text has "to taste" or "as needed" and has no amount) gives amount None, unit None, the phrase in
    `note` (kept note text after it) and the phrase removed from name; text becomes "salt, to taste". Never a count. `clean_recipe` and the local
    splitter (`parseIngredientLine`) both do it. `core.import_row` (POST /api/meals/import, add item) only turns an amount with a blank unit into count
    ("1" and "" give "count"; the stored text is built before that, so it never reads "3 count carrots"), so typed units survive a review save.
  - `recipe_ai.clean_unit` returns a known unit or None. `units.match_amount(food, amount, unit, custom=True)`: with custom=False (`fit_amount`,
    used by Claude match and match-search proposals) a typed word that is not the label's own count word counts as a plain count. A line unit of None
    or blank with an amount is count already; the same for `matchAmount` in util.js (no Check Amount, label count word else servings).
  - Prompts (superseded for imports by issue #55, which lists only the measures; the match prompt keeps this list as MATCH_UNIT_NAMES): `recipe_ai.UNIT_NAMES` (g kg oz lb ml l floz cup tbsp tsp count) is listed in the import instruction (text, photos, URL) as "Use only these
    units", with "Use count when the line gives no unit" and the to taste rule; the unit, amount and note schema descriptions and the match tool's
    unit description say the same. The schema keeps plain strings, so the strict union count is unchanged and the server enforces the list.
  - Client: the splitter gives count for an amount with no unit and moves an unknown unit word (clove, can) into the name; `reviewBody` saves count for
    an amount with a blank unit; `rowText` omits the word count. `util.ingredientText(amount, unit, name)` shows "3 carrots" (count or blank shows no
    unit word); the Cooking view (`cookIngredient`) and recipe log parts use it. The stored unit stays count.
  - Tests: tests/test_count_default.py (every normalization path, three import routes, both match routes), tests/ui/recipeimport.test.mjs and
    tests/ui/units.test.mjs. Shell cache macrolog-shell-v70.
  - Changed by issue #45 (v71): package and fuzzy unit words are known units now and no longer join the name.

## Package and Fuzzy Units, Printed Sizes (v71, issue #45 steps 1 to 3)

- Step 1, no silent label servings: a count (blank, count, a plain count word, a package or fuzzy unit, a typed word) on a food whose label is a
  measure has no known weight. `units.match_amount` and util.js `matchAmount` (kept in sync) return one label serving with check true and a reason;
  `units.grams` is None for it (`units.count_weight`), and every Check Amount row and proposal has grams None. `available_units` offers count only
  on a count word label, so the picker no longer offers count for a gram or cup label; a typed Custom unit there shows "No standard weight found.
  Each counts as one label serving." `core.check_amount_unit` still accepts every count-like unit (`units.is_countlike`), so older entries and
  recipe rows keep working with their old meaning (one label serving each). Estimated conversions stay tagged Estimated Conversion.
- Step 2, vocabulary: `units.PACKAGE_UNITS` (can jar bottle bag box packet package carton stick) and `units.FUZZY_UNITS` (clove slice bunch head
  sprig pinch dash handful piece fillet rib stalk), with plurals and aliases (pkg, pkt, tin, pcs, filet), are in `units.KNOWN`. `line_unit` keeps
  them as the unit and never changes the name; unknown words still become count. `core.import_row` stores known units canonical ("Cloves" is
  clove). `units.unit_word` and util.js `unitWord` give the simple plural above 1 ("2 cloves garlic", "3 pinches"), used by amountText,
  ingredientText, rowText, cookIngredient and import_row's built text. `recipe_ai.MATCH_UNIT_NAMES` and the match prompt list them (prompt text
  only, the strict schema keeps plain strings). Since issue #55 the import prompt and the review unit select (IMPORT_UNITS) no longer offer
  them; `clean_recipe` converts a stray one (see Import Units Are Weights and Volumes).
  `ingredients.py` strips them from name keys, and Search ranks with and without them (`ingredients.core_words`), so "garlic cloves" matches Garlic.
  `ingredients.singular` also turns ches, shes, xes and sses into the singular (peaches, boxes).
- Step 3, printed sizes: `units.printed_size(text)` (util.js `printedSize`) reads "1 (15 oz) can", "2 (8-ounce) packages", "1 stick (113 g)",
  "1 can (14.5 oz)" and "1 15-oz can" into count, package unit, size and size unit (g kg oz lb ml l floz). Ranges, missing numbers and other
  units give None. `clean_recipe` and the local splitter keep the package count and unit, put the size in the note ("15 oz, rinsed") and carry
  pkg_amount and pkg_unit. meal_items.item_pkg_amount (REAL) and item_pkg_unit (TEXT), nullable, are added in place (safe to run again) and copied by
  Duplicate. POST /api/meals/import and add item accept pkg_amount and pkg_unit (both, positive, at most 100000, a weight or volume unit; kept only on
  a count-like unit with an amount); when the keys are absent the size is read from text. `match_amount(..., pkg=(size, unit))` turns the line
  into amount x size in that unit before anything else, so the weight is exact and never counted twice; `fit_amount` and the client's autoMatch pass it.
- Reasons: match_amount's reason is no_weight, no_size or no_convert; `core.check_reason` adds no_amount; item_dict carries `check_reason` and, for
  an estimated row, `estimate_source` (density, guess); proposals carry check_reason, estimated and estimate_source (claude when Claude gave the
  weight for a line with none, with a warning). util.js `checkReasonText` words each one ("no standard weight for clove, enter grams", "can size not
  printed, pick a size or enter grams", "no cup weight for this food", "amount missing, enter one", "estimated from a typical weight, source ...").
- Client: `checkList` and `checkSummary` build the header note ("2 ingredients need a check", the first reason visible, the rest in a collapsed list,
  dom.js `checkBlock`) on Match Ingredients, the recipe screen and the recipe log screen. Each Check Amount row shows its reason under the chip, and the
  amount editor has Enter Grams. The review screen flags a package or fuzzy unit with no printed size (`reviewFlag`) with Use Grams (`useGrams`),
  and shows "15 oz per can, exact" (`pkgNote`) for a printed size. Check rows count zero until confirmed, as before.
- Tests: tests/test_package_units.py, tests/ui/packageunits.test.mjs, and the count tests updated. Shell cache macrolog-shell-v71.

## Unit Weights, Typical Weights, Source Portions (v73, issue #45 steps 4 to 6)

- Step 4, food_units: `food_units(id, food_id, user_id NULL, unit, grams, source, estimated 0/1, created_at)`, unique per
  (food_id, IFNULL(user_id, 0), unit, source) through an expression index, made by core.init (CREATE IF NOT EXISTS, safe to run again,
  no CHECK; source is validated in `core.save_unit_weight`). One row says one unit of the food weighs grams. Units (`units.WEIGHT_UNITS`):
  the package and fuzzy units, count, small, medium, large, and cup, tbsp, tsp, fl oz (`units.weight_unit`, each, whole and item are count).
  Sources in order of trust (`units.WEIGHT_SOURCES`): user (the viewer's own, per user), a printed size on the line, fdc and off (global,
  user_id null, exact), table (worked out from the name, never stored), ai (per user, estimated, never global; written by steps 7 and 8).
  A global write never touches a user row. core attaches the rows a viewer may see as `food["food_units"]` (`need_food(c, id, uid)`,
  `with_units`): global rows plus the viewer's own. `units.unit_weights(food)` merges them with the table rows, most trusted per unit.
- Resolution (`units.count_row(food, unit, hint)`): the label's own word, and a plain count on a count word label, never need a row. A
  size word uses its row, else count. A plain count (blank, count, each, a typed word with custom=False) uses the size the line's name
  gives (`size_hint`, "large eggs", extra large and jumbo are large), else count, medium, large, small. A package or fuzzy unit uses its
  own row. A row needs the food's grams. `_convert`, `grams`, `available_units` and `match_amount` use it: 2 cloves of a 100 g garlic label
  are 6 g, estimated with source table; grams stays None for an estimate. match_amount returns the row's unit (clove, count, large) with
  "source" and "estimated" when the row or the label grams are estimates; only a user row beats a printed size. A volume row
  (cup, tbsp, tsp, fl oz) is the food's own density, before GRAMS_PER_CUP, exact unless estimated. `available_units` adds an entry per
  weight unit with label "clove (3 g)", grams, source and note. util.js `matchAmount(units, amount, unit, pkg, hint)` and `weightEntry`
  mirror this from those entries; the client passes the line's name as hint.
- item_dict and proposals carry `weight_source` (the row's source, exact or not) and `weight_note` ("Standard can size assumed"), and
  `estimate_source` is the row's source for an estimated row (`units.estimate_source(food, unit)`), else density or guess. util.js
  ESTIMATE_SOURCES words user, fdc, off, table and ai too.
- Typed grams become the user's weight (`core.remember_weight`): a match in a weight with `remember: true` (Enter Grams, or Confirm
  Amount on a Check Amount row in a weight) on a count-like line without a printed size saves grams / line amount for the line's unit
  (a plain count with a size in the name saves that size). Use Grams on the review keeps the line as wasAmount and wasUnit; import sends
  `was_amount` and `was_unit` (both, positive, at most 100000, a count-like unit; kept only on a line in a weight) stored as
  meal_items.item_was_amount and item_was_unit (nullable, added in place, copied by Duplicate); any later match in a weight saves it.
```
GET    /api/foods/{id}/units -> {"food_id", "rows": [{"unit","grams","source","estimated","mine","note"?}], "units": [{...best per unit, "label"}]}
PUT    /api/foods/{id}/units {"unit","grams"} -> same   # the viewer's own weight (source user); 400 for g, serving, grams 0 or above 100000
DELETE /api/foods/{id}/units/{unit} -> same              # removes the viewer's own user row only; fine when there is none
```
- Step 5, tables in units.py: `PIECE_GRAMS` (name pattern, words that rule it out, unit, grams), about 70 rows from USDA household measures:
  garlic clove 3 and head 40, egg count and large 50, medium 44, small 38, egg white 33, yolk 17, onion medium 110, small 70, large 150,
  green onion 15 and bunch 100, butter stick 113, celery rib and stalk 40, herb sprig 1, bread slice 28, cheese slice 21, pinch 0.36 and dash
  0.6 (seasonings only), handful 30 (nuts, berries) or 25 (greens), heads of lettuce 539, romaine 626, cabbage 908, cauliflower 588, broccoli
  608, potato 170, sweet potato 130, carrot 61, lemon 58, lime 67, tomato 123, bell pepper 120, banana 118, apple 182, orange 131, avocado
  150, chicken breast and fillet 174, salmon fillet 170, bunches of cilantro and parsley 60, kale 200, spinach 340, and so on. `PACKAGE_GRAMS`
  (name pattern, exclusions, package units, net grams) when no size is printed: 15 oz can beans 425, 14.5 oz can tomatoes 411, 6 oz can
  tomato paste 170, 8 oz cream cheese 227, 10.5 oz can soup 298, 12 oz bag frozen vegetables 340, 1 lb pasta box 454, tuna 142, broth
  carton 946 and so on, with note `units.package_note` ("Standard can size assumed"). Every table row is source table, estimated.
  GRAMS_PER_CUP grows by about 60 rows: chopped onion 160, pepper 150, carrot 128, celery 101, shredded cheddar 113, nuts, cooked beans 172,
  broth 240, frozen peas 134, spinach raw 30 and cooked 180, ground spices (grams per tsp x 48), minced garlic 136 and so on.
- Step 6, source portions: lookup.fdc_portions maps an FDC detail's foodPortions (measureUnit name, else modifier, else portionDescription;
  gramWeight / amount) through `portion_unit` (clove, slice, stick, cup chopped, medium, large; oz, NLEA serving, extra large and anything
  unknown are ignored; a plain or chopped measure wins over sliced). lookup.off_portions turns product_quantity (else the quantity text) in
  grams into a package row (the word from packaging, packaging_tags or quantity, else package; package is added too); nothing below one
  serving. OFF_FIELDS asks for quantity, product_quantity, product_quantity_unit, packaging and packaging_tags, so Search and Scan store
  OFF rows at save (`save_food(c, food, portions)`). A USDA food is read on its first pick (`core.ensure_portions` in GET /api/foods/{id},
  Match With Claude and Match With Search for the chosen food), once (foods.portions_at, added in place), with a 4 s timeout; network
  trouble or a 429 stores nothing and the next pick tries again (Search stops asking once USDA is limited). Refresh Nutrients saves the
  portions its lookup returns and, for a food with every nutrient, still reads them once. Tests stub every lookup with a 404 transport
  (tests/conftest.py).
- Tests: tests/test_food_units.py, tests/ui/foodunits.test.mjs, and the step 1 to 3 tests moved to names no table row matches. Shell cache
  macrolog-shell-v73.

## Claude Weights and the Estimated Weight Tag (v74, issue #45 steps 7 and 8)

- Step 7, Claude supplied weights, in the same batched match request (POST /api/recipes/{id}/match, no extra request, one cap
  reservation). MATCH_TOOL items gain `unit_grams` ({unit, grams, confidence low|medium|high} or null) and `density_g_per_cup`
  ({grams, confidence} or null), both required and nullable: nine unions in the strict schema (limit 16, tests/test_claude_weights.py).
  `recipe_ai.weight_hint` marks a row "weight needed: one clove" (a count, package or fuzzy unit with an amount, no printed size and
  no typical weight for the line's name) or "density needed" (a volume line); MATCH_INSTRUCTION says to prefer a printed or standard
  size, estimate a typical weight from general nutrition knowledge, never invent a brand, and to use null elsewhere; Claude keeps the
  line's amount and unit.
- Code decides what is used (`weight_need`): the line's weight unit when match_amount gives no_weight or no_size on the chosen food,
  "density" when a volume line converts only by the 1 g per ml guess, else nothing. `claude_weight` checks it: confidence medium or
  high (low is dropped and the row keeps its check reason), grams 0.05 to 5000 per unit, density 20 to 400 g per cup
  (`units.ai_number`, booleans and text rejected), the unit the line's (a plain count may say count, piece or a size). An accepted
  value is saved by `save_ai_weight` as the user's own food_units row (source ai, estimated 1, unit cup for a density); never global,
  never over the user's own row or an fdc or off row. The proposal is worked out again from it: weight_source ai, estimate_source
  claude, weight_note "Estimated by Claude" (`units.AI_NOTE`), estimated. For Claude's own estimate food (not saved yet) the line
  becomes grams instead (nothing is stored). A refused unit_grams also drops Claude's amount, so the row stays Check Amount.
  Match With Search never calls Claude. The cost estimate grows a little: EST_TOKENS_MATCH_ROW_OUT 190 (was 160), 100 more prompt
  tokens (EST_TOKENS_MATCH_WEIGHT_PROMPT), MATCH_TOKENS_PER_ROW 360; the Full Claude Use row reads "Claude match of 15 ingredients,
  with weights".
- Server for step 8: every recipe row, proposal and recipe log part carries `weight_grams` (`units.line_grams`, the line in grams,
  estimated or not; null on a check row). `units.weight_info` also names the volume row a cup of a weight only label goes through.
  item_dict and proposals say estimate_source claude for an ai row (`core.estimate_word`). GET /api/entry-groups/{id} parts carry
  estimated, estimate_source, weight_source, weight_note and weight_grams (`core.part_weight`). Typed grams (`remember: true`) save
  the user's weight from the row's own amount before the change (2 clove, 1 cup) or the line's, for count-like and volume units.
```
POST /api/units/preview {"lines": [{"amount", "unit", "name", "pkg_amount"?, "pkg_unit"?}]} (at most 100)
  -> {"lines": [{"unit", "grams", "total", "source": "table"|"printed", "estimated", "note"?} | {"reason", "unit"} | {}]}
```
  No food needed and nothing saved: a printed size, else the typical weight or standard package size the name gives, else the reason.
- Step 8, client. util.js `weightTag(it)` (grams and the source in words, `WEIGHT_SOURCE_WORDS`: USDA, Open Food Facts, Typical Weight,
  Claude Estimate, Your Weight, Typical Density, 1 g per ml Guess) and dom.js `weightTagNode(it, name, onSave)`: "Estimated Weight 6 g
  Typical Weight" (a dashed chip; "Weight" for an exact unit weight), shown on Match Ingredients rows and suggestions, the recipe
  screen and the recipe log. The grams are a button: tapping them swaps in a grams box with Save and Cancel in place (same height,
  Enter saves, Escape cancels). On a recipe row and a suggestion Save is a match in g with remember (Enter Grams), which clears the
  estimate; on a recipe log part it saves the unit weight (PUT /api/foods/{id}/units) and the part in grams. The tag is not shown
  on someone else's shared recipe's edit or Yesterday's copy (read only there).
- Header: `checkBlock` shows the checks ("2 ingredients need a check") and, separately, `estimateList` and `estimateSummary`
  ("3 amounts are estimated", "Garlic: 6 g, Typical Weight"), each with the first line visible and the rest under Show N More, on
  Match Ingredients, the recipe screen and the recipe log.
- Review before matching: a flagged row asks POST /api/units/preview once per unit and name (300 ms after typing) and shows
  "Typical weight 3 g per clove (estimate)" or "Standard can size 425 g (estimate)" with an Estimated chip, else the real reason
  (`unitPreviewText`); "Looking up a typical weight" holds the line meanwhile, so nothing moves. Use Grams stays.
- Settings, Display has an Estimated Weights hint (`ESTIMATE_HELP`). Guide bullets added. Tests: tests/test_claude_weights.py,
  tests/ui/estimatedweight.test.mjs. Shell cache macrolog-shell-v74.

## Photos on Foods and Recipes (v68)

- Storage: files in `photos/` next to the database (`Path(DB_PATH).parent / "photos"`, made on demand), never blobs. `foods.photo` and `meals.photo`
  (TEXT, null = none) hold the file name, added in place by core.init (nothing rewritten). Names are `secrets.token_urlsafe(24) + ".jpg"`, written to a
  temp file then renamed, new on every replace, so served photos are cached as immutable. One photo per item. food_dict and meal_dict carry `photo`.
- app/photos.py (router prefix `/api`, current_user). Settings: `allow_photos` (ALLOW_PHOTOS, bool, default OFF) and `photo_max_mb` (PHOTO_MAX_MB, int 1..20,
  default 5, read values clamped). Admin page section Photos (adminutil.js PHOTO_SPECS) with hints stating both defaults.
```
GET    /api/photo-config -> {"enabled", "max_mb", "max_side": 1600}
POST   /api/foods/{id}/photo   multipart field "photo" (same pattern as /api/ai/label) -> {"photo": name}
POST   /api/meals/{id}/photo   multipart field "photo" -> {"photo": name}
DELETE /api/foods/{id}/photo | /api/meals/{id}/photo -> {"photo": null}   # also fine when there is none
GET    /api/photos/{name}  -> image/jpeg, Cache-Control "private, max-age=31536000, immutable", X-Content-Type-Options nosniff
```
- Switch off: uploads and deletes 403 "Photos are turned off on this server.", GET /api/photos 403; files and columns are kept. The client hides every
  photo element (a browser may still hold a cached copy of a photo it saw before).
- Validation (photos.process, in a thread): magic bytes (JPEG, PNG, WebP) and Pillow's decoded format must agree; the client filename and content
  type are ignored. Raw size over photo_max_mb is 413. Width x height over PHOTO_MAX_PIXELS (50 MP) is 400 before decoding; Pillow's
  MAX_IMAGE_PIXELS is set to the same and DecompressionBombWarning is raised as an error. Corrupt or truncated files are 400 "That file is not a
  readable JPEG, PNG or WebP image.". Then ImageOps.exif_transpose, transparency flattened on white, RGB, thumbnail to 1600 px longest side (LANCZOS),
  saved as JPEG quality 82 (72, then 62 while above 1 MB) with no exif, ICC or comments, so all metadata is gone.
- Permissions: food photo: the creator of a custom or Claude food (foods.created_by, as PATCH /api/foods) or an admin; Open Food Facts and USDA foods have
  no creator, so admin only; 404 unknown, 403 otherwise. This adds admin to the food edit rule for photos only. Recipe photo: core.writable_meal (owner,
  or admin for a shared recipe; another user's private recipe 404, deleted recipe 404).
- Visibility (GET /api/photos/{name}): name must match `[A-Za-z0-9_-]{16,64}\.jpg` (else 404, no path is ever built from other text), then a food with
  that photo (any signed in user, foods are one shared table) or a recipe with it that is mine (Recently Deleted included) or shared and not deleted;
  else 404, also for files nobody references.
- Files follow the rows: replace writes the new file, saves the row, then deletes the old file (a failed upload keeps the old photo); delete removes the
  file; Duplicate copies the file under a new name (photos.copy_file); restore keeps it; purge (Delete Forever and the 30 day auto purge,
  core.hard_delete_meal) deletes it. Food soft delete keeps it.
- Client: js/photomath.js (pure, tests/ui/photo.test.mjs): photoUrl, photoAlt ("Photo of <name>"), scaledSize (1600), frameSize (Square, Original no
  taller than 1.25 widths), startView, clampView, panView, zoomView (keeps the point under the pinch, zoom 1..4), reframe, cropRect. js/photo.js:
  loadPhotoConfig (cached 30 s, fresh after login and after an admin save), photoSection (heading Photo, the photo in a fixed 4:3 box at most
  360 px wide with alt text, lazy; Add Photo or Replace Photo and Remove Photo, with Undo since v86; only with can_edit), photoThumb (48 px,
  decorative alt "", lazy, fixed size), photoFigure, cropPhoto (in page dialog, role dialog, focus trapped, Escape cancels; canvas drag with
  pointer events, pinch, wheel, arrow keys and + or -; Zoom slider; Square or Original; Use Photo, Skip Crop, Cancel; output a JPEG through a
  canvas at most 1600 px), importPhotoChoice.
- Where: recipe screen (hero at the top since v76, see Recipe Cards), Edit Food (own foods from Saved), Cooking view (top, larger box), Recipes tab cards,
  thumbnails on Add's Recipes list (photo or placeholder) and Saved favorites and My Foods. The file input has accept image/* and no capture attribute, so phones offer the camera and the library.
- Import: after a screenshot import, the review screen has Recipe Photo with Use As Recipe Photo (Use Photo N when several) opening the crop dialog;
  Save and Continue uploads the cropped photo after the recipe is saved (a failed upload does not block matching). No automatic crop and no Claude call
  for it. URL imports never bring a photo.
- Shell cache macrolog-shell-v68 (js/photo.js and js/photomath.js added). sw.js never handles /api, so photos never enter the shell cache.
- Tests: tests/test_photos.py, tests/ui/photo.test.mjs, tests/test_static_shell.py.

## Recipe Cards (v76, issue #48)

- Recipes tab list: `ul.card-grid` of `li.rcard` cards, one column on phones, two from 900 px, three from 1300 px. Group headings (#31), search,
  Owner and Meal filters, Sort, Show More (20, a recipe in two groups counts twice), Recently Deleted and the Undo notice are unchanged.
- A card: the image box on the left (34%, at most 200 px, the full card height, object-fit cover; `photo.js recipeImage`: the photo while
  Allow Photos is on, lazy, decoding async, alt "" since the title is next to it; under it, and alone without a photo or with photos off, the
  placeholder `photoPlaceholder`: --ph-bg surface with an inline SVG fork and knife in the tone of `placeholderTone`). Right: the name (bold,
  two lines at most), the summary line, then a bottom row with chips on the left and the menu button at the right edge. No favorite heart:
  recipes have no favorite concept (favorites are foods). With photos off the grid has class compact (a 64 px placeholder strip).
- The whole card is one button (`rcard-open`) that opens the recipe, named by `cardLabel` (name, summary and chip labels, so color is never the
  only cue). The menu button (44 px, aria-haspopup menu, aria-expanded, aria-controls, name "More Actions for <name>") opens a role menu below it
  (above it near the bottom of the window): Log (recipe screen with the Log section scrolled into view and Amount focused, params.focus log, no
  URL change), Cooking, the photo actions Upload Photo, Take Photo, Paste Image Link and Remove Photo (can_edit; see Recipe Photo Links, #52), Duplicate
  (opens the copy) and Delete (can_edit; saved.js `deleteRecipe`, then the tab repaints). Arrow keys, Home and End move, Escape closes and
  returns focus to the button, Tab or a click outside closes. One menu open at a time.
- js/recipecards.js (pure, tests/ui/recipecards.test.mjs): `summaryParts`/`recipeSummary` ("4 servings · 520 kcal · 32 g protein · 8 ingredients"
  from servings and per_serving of GET /api/meals, missing numbers left out), `ingredientCount`, `cardChips` (meal tags in meal order, then
  `ownerText`, then "3 of 8 matched" for a partial recipe), `cardLabel`, `placeholderTone` (first meal tag, else accent), `cardGridClass`,
  `cardMenuItems`, `menuLabel`, `menuMove`. GET /api/meals already carries everything (no route change, no extra request per card).
- Chips (`.tag`) use new theme variables --tag-<meal>-bg and --tag-<meal>-fg, --tag-owner-bg/fg; cards use --card-shadow and
  --card-shadow-hover; placeholders use --ph-bg; all set for light and dark.
- Recipe screen: `photo.js photoHero` replaces the Photo section under the Back bar: full width, 40vh (180 to 420 px) with cover, or a 128 px
  placeholder band; editors get an Add Photo (Change Photo with a photo) menu button over its bottom right corner (see Recipe Photo Links, #52). The
  Cooking view keeps its photo. Add's Recipes rows show `recipeThumb` (48 px photo or placeholder) while photos are on.
- Fixed boxes everywhere, so nothing shifts while images load; transitions follow prefers-reduced-motion. Shell cache macrolog-shell-v76
  (js/recipecards.js added). Tests: tests/ui/recipecards.test.mjs, tests/test_recipe_share.py (list carries the card fields), tests/test_static_shell.py.

## Recipe First (v77, issue #49)

- Import: Read With Claude, Split Lines Without Claude or a web address gives a short review (js/recipeflow.js `renderReview`): name and
  servings side by side, then one compact row per ingredient (v81): an amount box, a unit selector (since issue #55 the weights and volumes, "no unit" for a
  to taste line, and the row's own older unit kept as an extra option; no Custom), the
  name and a note, with one x to remove. On a phone the amount and unit share the first line with the x and the name and note share the
  second; on a wide screen it is one line. Fields write straight into the row, so an untouched amount keeps the exact stored number
  (`amountBoxValue`, the box text follows the fraction or decimal setting) until its text is edited. Add Ingredient adds an empty row,
  the typical weight or printed size under a flagged line (POST /api/units/preview as before), Steps in a collapsed details,
  the photo choice of a photo import, then one primary button Save Recipe, plus Rerun With Notes (#46) and Cancel. Meal tags and Use Grams
  moved off the review (tags on the recipe screen, Enter Grams on a row). Save Recipe posts /api/meals/import (one request, and no Claude or search call after it; every line is an
  unmatched reference row with src amount, unit, name, note, printed size and was_* exactly as before), uploads the chosen photo, and opens the
  recipe screen (`go('recipeview', { mealId, saved: true })` in place of the import entries). No matching step before saving. No route changed.
- Import source tabs: Web Address is first and selected by default whenever `urlImportOn` (switch on, Claude usable); otherwise Paste Text,
  Photos (`importKinds`, `startKind`; a tab picked in the visit and a rerun's source are kept, `input.picked`).
- Recipe screen Ingredients (js/ingrows.js `ingredientSection`, pure helpers in js/rowmatch.js): heading, the count line (`matchedLine`: "3 of 8
  matched, 1 to check, 2 suggested"), `checkBlock`, Match All, Accept N Suggested Matches (with the From Previous Recipe count), a status line,
  the rows, Add Ingredient (Add, or Add and Search, which runs + on the new row). After an import a Saved note shows and the Ingredients
  scroll into view; matching no longer runs on its own (v78, see Match Ingredients Prompt): the banner's Match Ingredients runs the Auto-Match After Import
  setting with the same plans, routes, confirm, Full Claude Use and cap rules as before (`runAll(mode, auto)`).
- Row state machine (`rowState(item, proposal)`): unmatched, suggested (a suggestion with a food waits), accepted, check (Check Amount),
  skipped; derived from the saved row and the waiting suggestion, never stored. `rowActions(state, { aiOn, canRemove })` gives the row's
  buttons and menu: unmatched: + (accessible name Match Ingredient, described by the line; POST match-search for that row, one request) and,
  when Claude is usable, the Claude + (sparkle icon, Match With Claude; POST /api/recipes/{id}/match with one row);
  suggested: Accept and Change; check: Edit Amount; accepted and skipped: menu only. The three dot menu (js/menu.js `menuButton`, shared with
  the recipe cards: aria-haspopup, arrows, Escape closes and returns focus, 44 px items) holds Change, Search Another (the full finder with
  Scan Barcode and Enter Manually, as before), Edit Amount, Enter Grams, Skip or Unskip, Remove (not on the last row; Undo puts the row back at
  its place with POST items, `restoreRowBody`), and Match With Claude on a suggested row. Change opens an inline search (the ingredient
  name, searched at once with GET /api/foods/search and the Search source, up to 5 results each one tap; the amount comes from the line by
  `matchAmount`, else one label serving with Check Amount). One compact line per ingredient: amount, unit and name, the note muted, the
  chip (Matched, Suggested or Claude Suggests, Check Amount, Not Matched, Skipped) and the food or suggestion with source, Estimated Weight tag
  and check reason in small text. Totals (per serving line, not counted note, portions) follow every change at once.
- Issue #56 (v83) supersedes Match All, Review One By One, the banner, Accept N Suggested Matches and the row buttons below; see Match and Match With Claude.
- Match All: a split button, the main part Match All (Search, free, up to 40 rows), the arrow menu Match All With Search, Match All With
  Claude (every unmatched row except From Previous Recipe suggestions, up to 15), Search Then Claude, Review One By One (`matchAllPlan`,
  `searchIds`, `claudeIds`). Shown while any row is unmatched. Review One By One (`reviewOrder`, `reviewNext`) walks unmatched and suggested
  rows in list order in a panel above the list: "Ingredient 2 of 5", the line, the top suggestion (one Search for a row without one), Accept,
  Change (inline search), Skip, Next and Done.
- Removed: the Match Ingredients screen (checkboxes, Select All, Match Selected, the Search or Claude switch, Jump to Next Unmatched, the
  visit snapshot and Discard Changes) and the Save Recipe choice (Save Without Them, Keep Them to Finish Later). Saving never needs matching,
  every change on the recipe screen is written at once. DELETE /api/meals/{id}/uncounted stays on the server (no client caller). A history
  entry named match (an old tab) opens the recipe screen. Saved's Edit Ingredients or Match Ingredients opens the recipe screen at its
  Ingredients (params.focus ingredients); the recipe screen has no Edit Ingredients button. The food finder returns to the recipe screen.
  Logged recipes and Cooking are unchanged.
- Tests: tests/ui/rowmatch.test.mjs, tests/test_recipe_first.py, tests/ui/recipeurl.test.mjs (tab order), tests/test_static_shell.py.
  Shell cache macrolog-shell-v77 (js/rowmatch.js, js/ingrows.js, js/menu.js added).

## Match Ingredients Prompt (v78, issue #51)

- Issue #56 (v83) replaces the banner, the split button and the setting with one Match block; Continue Without Matching and its storage stay. Kept for history.
- Save Recipe only saves. No matching, search or Claude call runs on save or on opening a recipe. `ctx.flow.takeAuto`, `state.autoMatch` and the
  ingredient section's `autoRun` are removed.
- Banner: at the top of the recipe screen's Ingredients (ingrows.js, pure helpers `matchPromptCount`, `matchPromptShows`, `matchPromptText` in
  rowmatch.js). It shows when the viewer can edit, the recipe is not dismissed, no match is running or was started in this visit, and some row is
  unmatched (no food, not skipped, no suggestion waiting). Text "N ingredients are not matched to foods yet" ("1 ingredient is not matched to a food yet").
  Buttons: Match Ingredients (a split button), and Continue Without Matching.
- Match Ingredients runs the Auto-Match After Import setting through `effectiveAutoMatch` and `runAll(mode, true)`, so Full Claude Use, the confirm step,
  cost and the monthly cap behave as before. The small arrow menu offers Match All With Search, Match All With Claude (when Claude is usable), Search Then
  Claude and Review One By One. With the setting Off, Match Ingredients opens that menu instead of running anything.
- Any Match All, Match Ingredients or Review One By One hides the banner for the rest of that visit (rows with no match found would otherwise bring it
  straight back). Reopening the recipe shows it again while rows are unmatched and it was not dismissed.
- Continue Without Matching: PATCH /api/meals/{id} with match_prompt_dismissed true (bool, else 400; false brings the banner back). Column
  meals.match_prompt_dismissed INTEGER, nullable, added in place by core.init; meal_dict returns it as a bool. It is per recipe, not per viewer, written by
  whoever can edit the recipe (the owner, or an admin for a shared one). Adding an unmatched ingredient later keeps it dismissed. Duplicate does not
  copy it, so a copy asks again. A dismissed recipe keeps Match All and the per row + buttons.
- Settings, Display: the select is labelled Match Ingredients (stored as settings.auto_match, unchanged); its help says it sets what the Match Ingredients
  button does and that Off offers a choice of ways instead.
- Tests: tests/test_recipe_first.py (dismissal), tests/ui/rowmatch.test.mjs (banner rules), tests/test_static_shell.py. Shell cache macrolog-shell-v78.

## Recipe recency and no grouping (issue #51)

- `meals.updated_at TEXT` (nullable, added in place on older databases; null = never edited). `core.touch_meal` sets it to the current UTC time as `YYYY-MM-DD HH:MM:SS.fff`, the same shape as `created_at` plus fractions so the two compare as text. It is touched by a real edit: PATCH /api/meals/{id} with name, meals, items, servings, steps or yield, the ingredient routes (PATCH one or many, add, delete, delete uncounted). Sharing, the match prompt flag, logging and duplicating do not touch it (a duplicate is a new recipe, so its `created_at` counts).
- Every recipe from GET /api/meals, GET /api/meals/{id} and the other recipe answers carries `created_at` and `updated_at`.
- The Display setting `group_recipes` and its Settings switch are gone. GET /api/settings/display no longer returns it. PUT still accepts the key and ignores it (an old cached client may send it); `DISPLAY_FLAGS` no longer lists it. Older databases keep the `settings.group_recipes` column untouched and never read it; new ones do not create it.

## Recipe Photo Links and the photo prompt (v80, issue #52)

- A saved recipe gets a photo after saving, by upload or by a pasted link. `meals.photo_url TEXT` (nullable, added in place) holds a link, `meals.photo_prompt_dismissed INTEGER` (nullable) the once per recipe prompt flag. Both are on every recipe answer as `photo_url` (string or null) and `photo_prompt_dismissed` (bool).
- `photo_url` is set with PATCH /api/meals/{id} (`{"photo_url": "https://..."}`; null or blank clears it; owner or admin like every recipe write). `core.clean_photo_url` checks input only: text, http or https (any case) with a host, no user name or password, no whitespace, control characters, quotes or angle brackets, at most `PHOTO_URL_MAX` (2000) characters, a valid port; 400 otherwise. The server never fetches the link (no SSRF) and needs no Allow Photos for it, since nothing is stored. Setting or clearing a link counts as an edit (`updated_at`, see Recipe recency).
- An upload wins over a link: both can be stored, the client shows the upload (`recipecards.js recipePhotoSrc(meal, photosOn)`, which only shows an upload while Allow Photos is on, so with photos off a stored link still shows). DELETE /api/meals/{id}/photo (Remove Photo with photos on) removes the file and also clears `photo_url`; with photos off it answers 403 as before and Remove Photo clears the link through PATCH. Uploads still need Allow Photos and obey Max Photo Size; a photo upload or removal also touches `updated_at`.
- Links render in an img with `referrerpolicy="no-referrer"`, set before the src; a link that fails to load shows the placeholder (the recipe card removes the img, the hero repaints its placeholder, Cooking drops the photo box). Only http and https links ever reach an img src (`linkPhotoSrc` re-checks a stored value).
- UI. Recipe screen hero (`photo.js photoHero`): shown while photos are on, when the recipe has a link, or for an editor (so a link can be pasted with photos off); a button labeled Add Photo, or Change Photo when the recipe shows a photo, opens a menu (the `menu.js` three dot pattern) with Upload Photo, Take Photo (the same file chooser with `capture="environment"`, so a phone opens its camera and a computer a file chooser; the same crop step and size limits), Paste Image Link and Remove Photo (Undo since v86, only with something to remove). Upload Photo and Take Photo are left out with photos off. Paste Image Link opens a dialog (`askPhotoLink`) with a text field, Save Link and Cancel; a bad link or a server refusal shows inline and the dialog stays. The Recipes tab card three dot menu carries the same four actions (`photoMenuItems`, `cardMenuItems`; can_edit only), replacing the old Add Photo or Replace Photo item. Pasting a link on a recipe that has an upload says the upload still shows. Cards on the Recipes tab, the hero, the Cooking view and Add's Recipes thumbnails all go through `recipeImage`, `photoFigure` and `recipePhotoSrc`.
- Prompt after a log. POST /api/meals/{id}/log answers `photo_prompt: true` once per recipe, to the owner only, when Allow Photos is on, the recipe has neither an upload nor a link, and `photo_prompt_dismissed` is not set; answering true sets the flag in the same transaction, so a second log, a reload or another device never asks again, and a log that fails or runs with photos off does not use it up. PATCH `photo_prompt_dismissed` (bool, not an edit) lets a client set or reset it. The client (`photoprompt.js showPhotoPrompt`, called after Log on the recipe screen and on Add's recipe checklist) shows a polite status bar above the bottom nav with "Add a photo of <name>?", a Take Photo button (the capture picker, crop, upload; then "Photo saved.") and Dismiss; it stays 15 seconds, pauses on hover or focus, Escape closes it. Not a push notification. It reuses the Undo bar styles.
- Duplicate copies `photo_url` (and the uploaded file as before) and does not copy `photo_prompt_dismissed`, so the copy may ask once itself. Delete and Restore keep both.
- Shell cache macrolog-shell-v81 (review rows with amount, unit, name and note, issue #54; v80 added js/photoprompt.js). Tests: tests/test_recipe_photo_link.py, tests/ui/recipecards.test.mjs, tests/test_static_shell.py.

## Import Units Are Weights and Volumes (v82, issue #55)

- Goal: Claude turns a count, a package or a fuzzy unit into a weight or volume while reading the recipe, so nobody has to look up what a
  clove weighs. Count is kept only for lines with no unit on the no Claude path (Split Lines Without Claude) and older stored rows.
- Prompt and schema: `recipe_ai.UNIT_NAMES` is `units.MEASURES` (g kg oz lb ml l floz cup tbsp tsp). `UNIT_RULE` (text, photo and URL imports)
  says never count, package or piece words; convert them (g, oz for a can, a volume for a liquid sold by volume), set estimated true and put
  the original wording first in note (3 cloves); a printed size wins (1 (15 oz) can is 15 oz, estimated false, note 1 can); a can with no size
  is the standard size. `TYPICAL_WEIGHTS` writes out the useful part of PIECE_GRAMS and PACKAGE_GRAMS in one paragraph (garlic clove 3,
  egg 50, onion 110, pinch 0.36, can of beans 15 oz, coconut milk 13.5 fl oz, tomato paste 6 oz, diced tomatoes 14.5 oz and so on). IMPORT_TOOL
  rows gain a required plain boolean `estimated` (no union; the import schema has 5 unions, limit 16). "Do not convert units" became "Do not
  change a weight or volume the line gives". The match tool and prompt keep the older list (`MATCH_UNIT_NAMES`, count, package and fuzzy units)
  because stored rows still use them.
- Server clean up (`recipe_ai.convert_row`, called by `clean_recipe` for every row with an amount): a printed size on the line wins
  (amount x size in the size unit, exact, "1 can" added to the note). A measure Claude converted is estimated with `est_source` ai when Claude
  says so or the line's text starts with a count, package or fuzzy unit (`units.was_line`, "a pinch" is 1 pinch); the original wording becomes
  `was_amount` and `was_unit` and joins the note once (`units.wording`). A stray count, package or fuzzy unit is converted through the typical
  tables (`core.unit_preview`) into grams with `est_source` table; when nothing knows it the row keeps its unit and the review flags it. Draft
  rows carry estimated, est_source, was_amount and was_unit.
- Storage: `meal_items.item_est` TEXT (ai, table or null; added in place, copied by Duplicate). POST /api/meals/import and add item accept
  `estimated` (bool) and `est_source` (ai or table, default ai), kept only on a weight or volume with an amount; was_amount and was_unit go with
  an estimate on a weight or a volume (Use Grams still keeps them only on a weight). item_dict's `src` adds estimated, est_source, was_amount,
  was_unit and, on an unmatched row, `weight_reason` (no_weight or no_size from `unit_preview` when no typical weight knows the count, package
  or fuzzy unit, else null).
- Trust order at match time: `recipe_ai.line_pref` (Search, Claude and From Previous Recipe proposals) and util.js `linePick` (the inline search
  and the food finder) first try the original wording on the chosen food (`units.trusted_was`): a user weight, a USDA or Open Food Facts portion,
  or the label's own count word (1 egg) replaces the estimate (3 clove, 2 egg). A table or Claude row does not; the line's own weight or volume
  stays. While a matched row or proposal still holds the line's amount and unit, `core.line_estimate` adds estimated true, estimate_source claude
  (or table), weight_source ai (or table), weight_note "Estimated by Claude", weight_grams and `line_estimate: true`, so the Estimated Weight
  tag, the estimate header and check lists show it (util.js `weightTag` shows a grams row only with line_estimate). An import estimate is never
  saved as the user's weight by a plain match; grams typed in the tag (remember) are, and clear item_est.
- UI: dom.js `unitControl(choices, value, attrs, {blank})` is a plain select: "no unit" (unless blank false), the choices, and a value that is not
  a choice kept as one extra option. The review (`IMPORT_UNITS`, `importUnitOptions`) and Edit Amount on the recipe screen (food units filtered
  by `isMeasureUnit`) list only `RECIPE_UNITS`. The logging picker (picker.js) is unchanged. Review rows keep the estimate while amount and unit
  are untouched (`rowEstimated`) and show "Estimated by Claude from 3 cloves" (`estimateNote`); reviewBody sends the estimate only then. Words after
  the number in an amount box (`splitAmountBox`, `tidyAmountBox`, on change and in reviewBody): a measure becomes the unit, anything else joins
  the note. A count row on the review (`reviewFlag`) and an unmatched row on the recipe screen with weight_reason show `weightReasonLine`: "No
  standard weight for count, so it shows Check Amount after matching unless the food has a weight per item" (no_size reads "Can size not printed,
  so it shows Check Amount after matching unless the food has a package weight"). Unmatched estimated rows show a small Estimated cue.
- Known limit: a recipe log part (entries) keeps only its food, amount and unit, so a grams estimate logged from a recipe shows no Estimated
  Weight tag on the recipe log.
- Tests: tests/test_import_units.py, tests/ui/importunits.test.mjs, updated count, package and review tests. Shell cache macrolog-shell-v82.

## Match and Match With Claude (v83, issue #56)

- Goal: one way to start matching, not two. The not matched banner, Match All (a split button with an arrow menu), Review One By One as a separate
  entry, Accept N Suggested Matches and the Settings, Display choice Match Ingredients (auto_match) are removed.
- The Match block (js/ingrows.js, pure helpers in js/rowmatch.js) sits at the top of the recipe screen's Ingredients: the count line (`matchedLine`,
  "3 of 8 matched, 1 to check, 2 suggested"), `checkBlock`, then a choice and one action. The choice is a two segment control (`MATCH_MODES`,
  `matchModes(aiOn)`, `matchMode`; chip buttons with aria-pressed in a group labelled How to match): Match, the default, and Match With Claude,
  offered only when Claude is usable (a key and the ai_allow_recipe switch). Without Claude the segments are left out and the action reads Match;
  with Claude it reads Start. Choosing and tapping Start is the confirmation: no dialog, no cost line and no warning text. No other Claude action has a dialog either (v84). Continue Without Matching sits under it.
- `matchBlock(meal, props, {edit, expanded})` decides { choice, dismiss, link }. The choice shows to an editor while any row is open (`openCount`:
  unmatched or with a suggestion waiting). Continue Without Matching (PATCH match_prompt_dismissed true, unchanged storage) hides the choice for that
  recipe and leaves a small Match link next to the count line; the link shows the choice again for the visit (nothing is stored). Rows keep every
  action after a dismissal. Nothing runs on Save Recipe or on opening a recipe.
- Match: the free search (POST match-search, an earlier recipe's food first as before) for every unmatched row without a food suggested
  (`searchIds`, 40 per request, `chunks`), then the walk. The walk (`reviewOrder`, `reviewNext`, `reviewPos`) shows one open row at a time in a panel in
  place of the list (the list and Add Ingredient are hidden while it runs): "Ingredient 2 of 5", the line, the best pick with its chip, source and
  Estimated Weight tag (or "No match found."), then Accept (only with a pick), Search Again (the inline search), Scan Barcode (the scanner; the finder
  returns to the recipe screen) and Use Claude (with Claude only, one tap), and Skip (leave it for later) and Finish. A row with no pick yet gets one search
  when it is shown. The walk's place is kept for the session (app.js `ctx.flow.walk(mealId)`), so it goes on after Scan Barcode at the same row, or the
  next one when that row was matched. Finish, or the last row, ends it: the list comes back, the Ingredients heading takes focus and a note says
  "Matched 5 ingredients. 2 ingredients are still open." (`walkDoneText`).
- Match With Claude asks nothing: the same search, then Claude (POST /api/recipes/{id}/match, 15 rows per request) for every unmatched row
  without a confident suggestion (`claudeIds`; under Full Claude Use every unmatched row except a food from a previous recipe), then every row whose
  suggestion is confident is accepted in one PATCH items (`confidentIds`, `isConfident`). Claude finding nothing keeps a search suggestion
  (`claudeKeep`). The rest stay as suggestions on their rows (Suggested or Claude Suggests chip, Accept on the row) or Not Matched. The note says
  "Matched 6 ingredients. 2 suggestions are waiting for a look. ... 1 ingredient had no match." (`claudeDoneText`). The monthly cap is read from
  GET /api/ai/status first: at the cap nothing goes to Claude, confident search picks are still accepted and `CLAUDE_CAP_NOTE` is added. A Claude
  failure stops the Claude step with `AUTO_CLAUDE_FAILED`; a search failure adds `AUTO_MATCH_FAILED`. Nothing blocks the page.
- Confidence (server, no new route): every match and match-search proposal carries `confident`. Search: true for a food from a previous recipe or the
  same name (class 2, "Same name in ..."), false for a closest name or nothing. Claude: MATCH_TOOL rows gain a required `match_confidence`
  (low, medium or high; no union, the schema keeps 9 of 16), and a chosen candidate is confident at medium or high, the existing
  `units.AI_CONFIDENT` threshold used for Claude weights. An estimate, no choice, or an earlier recipe's food Claude passed on is never confident.
  A confident pick that needs a Check Amount is accepted as a Check Amount row, so it still shows in "N to check".
- Rows (`rowActions`, `ACTION_LABELS`): unmatched keeps + (Find Match, the free search for that row) and, with Claude, the Claude sparkle (Use Claude),
  both a single tap with no dialog; its menu has Search Again, Scan Barcode, More Options (the full finder with Enter Manually), Skip and Remove.
  Suggested shows Accept; its menu has Search Again, Scan Barcode, Use Claude, More Options, Skip and Remove. Accepted rows have Change, Scan Barcode,
  More Options, Edit Amount, Enter Grams, Skip and Remove in the menu; Check Amount keeps Edit Amount on the row.
- Removed client helpers: util.js `AUTO_MATCHES`, `autoMatch`, `effectiveAutoMatch`, `DEFAULT_DISPLAY.auto_match`; recipeimport.js `autoMatchOn`,
  `autoMatchPlan`, `autoMatchIds`, `autoClaudeBatch`, `claudeOffNote` and its notes, `AUTO_CLAUDE_CANCELLED`, `matchDoneText`, `pendingProposals`,
  `acceptAllText`, `previousCountText`; rowmatch.js `MATCH_ALL_MODES`, `matchAllPlan`, `moreText` and the banner helpers. The split button styles are gone.
- Tests: tests/test_match_confident.py, tests/test_micros.py (auto_match ignored, old column kept, new databases without it), tests/ui/rowmatch.test.mjs,
  tests/ui/fullclaude.test.mjs, tests/ui/recipematch.test.mjs, tests/test_static_shell.py. Shell cache macrolog-shell-v83.

## Shared Toast and Undo (v85, simplification phase 1)
- One status bar for the whole app: js/toast.js `toast(text, opts)`. A fixed bar above the bottom nav (above a sticky action footer
  when one shows), role status, polite, with Dismiss (x). Only one is up at a time; a new toast closes the old one. A plain notice
  stays TOAST_MS (4 s); one with Undo or another button stays UNDO_MS (10 s); the timer pauses while hovered or focused and Escape
  closes it. `toastMs` and `undoneText` are pure (tests/ui/toast.test.mjs).
- opts.undo (async, returns the text to show after, else "Undone."), opts.action ({ label, run(say) }, used by the photo prompt's
  Take Photo), opts.ms, opts.kind (a class), opts.commit: a change that waits for the toast. It runs when the bar closes without
  Undo, when the screen changes (app.js `render` calls `settleToast`) or on pagehide; Undo drops it so nothing reaches the server.
- Done notices go through the toast instead of a status line under the form: Saved. (Settings, Admin, the Claude key), Full Claude
  Use is on or off, Saved recipe "x"., Steps saved., Serving size saved., Photo saved. and the photo menu results, Shared or Private,
  Added user, Restored and Deleted for good on Recently Deleted. Errors and progress lines (Searching..., Asking Claude...) stay
  inline next to what they are about. The Refresh Nutrients summaries stay inline (they list what was filled).
- js/undo.js `showUndo` (recipe delete) and js/photoprompt.js `showPhotoPrompt` (15 s, Take Photo) are thin wrappers on `toast`;
  no screen builds its own bar. trash.js `UNDO_MS` is toast.js's. Shell cache macrolog-shell-v85 (js/toast.js added).

## Undo Instead of Confirms (v86, simplification phase 1)
- No `window.confirm` anywhere (tests/ui/trash.test.mjs checks every module). Each delete acts at once and the shared toast offers
  Undo for 10 s: Today's x on a food or recipe row (list and table), Remove Entry on the picker, Remove Recipe on a recipe log,
  Delete Recipe (recipe screen, card menu, Saved, Add's x), Remove From My Lists and Delete Food (Saved, Edit Food), Remove Photo
  (food and recipe, hero and card menu) and the ingredient Remove on the recipe screen. Texts in trash.js: `removedText`
  ("Removed "Oatmeal"."), `backText` (""Oatmeal" is back."), `deletedFoodText`, `removedFromListsText`, PHOTO_REMOVED, PHOTO_KEPT.
  REMOVE_RECIPE_CONFIRM, DELETE_FOOD_CONFIRM, REMOVE_PHOTO_CONFIRM, `deleteRecipeConfirm` and `deleteForeverConfirm` are gone.
- Delete Forever on Recently Deleted keeps a guard, inline: the first tap arms it (label FOREVER_AGAIN "Tap Again to Delete", filled
  red, aria-label from `foreverAria`) for FOREVER_ARM_MS (4 s); a second tap in that time purges. It then falls back on its own.
- Server (core.py): DELETE /api/entries/{id}, DELETE /api/entry-groups/{id}, DELETE /api/foods/{id} and POST
  /api/saved/favorites/{id}/remove keep what they removed in `undo_stash(token, user_id, kind, payload JSON, created_at)` and answer
  `undo` (a random token). POST /api/undo {"token"} puts it back once, for its own user only, within UNDO_KEEP_HOURS (24; older
  rows are dropped whenever a new one is stored); an unknown, used, expired or other user's token is 404 "This can no longer be
  undone.", a missing one 400. kind entries: the entry rows and, when the delete removed it, their entry_groups row, put back with
  their own ids and created_at (`put_row`: a new id only when another row took the old one, entries follow their group's new id; a
  row whose group is gone by then comes back as a plain entry). kind food (`food_lists`, `put_food_lists`): favorite, meal tags,
  hidden_foods, deleted_foods and foods.deleted as they were before. Recipe delete keeps its own restore (POST /api/meals/{id}/restore).
- Client: api.js `undo(token)`. app.js `ctx.removed(name, r)` shows the toast for an entry or recipe log and repaints after Undo
  (`ctx.repaint` keeps Today's place). saved.js `foodUndo` for food deletes. Photo removal is the one change that waits: the photo
  leaves the screen at once and the server call (DELETE photo, or PATCH photo_url null for a link) is the toast's commit, sent when the
  bar closes without Undo, on the next screen change or on pagehide, and only while no new photo was chosen (photo.js `removeLater`).
  `recipePhotoAction(key, meal, say, undone)` takes a repaint for after Undo and returns PHOTO_REMOVED without a second toast.
- Guide bullets say Undo instead of asks first. Tests: tests/test_undo.py, tests/ui/trash.test.mjs, mealfilter.test.mjs.
  Shell cache macrolog-shell-v86.

## Picker Sticky Footer (v87, simplification phase 1)
- The picker, the recipe log screen (recipelog.js) and Add's recipe checklist (app.js `mealScreen`) end with dom.js `stickyActions(status,
  mealSel, btn)`: a `.sticky-actions` footer (position sticky, bottom 57 px plus the safe area, so it sits right above the bottom nav,
  background --bg, top border) holding the error line, then the Meal select (caption Meal; none on a recipe row pick) beside the main
  button (Log, Save Changes or Done). Logging or saving never needs a scroll at 390 x 844. Remove Entry and Remove Recipe stay at the
  end of the screen body. render() sets body.has-footer while a screen has one, which lifts the toast above it.
- The Type button is gone. The amount wheel's band is a full outline and the chosen row shows a pencil, so it reads as a field:
  tapping the chosen amount types it (as before), and Enter or F2 on the focused amount wheel does the same for keyboards
  (`makeWheel` onTap). The wheel's accessible name says so. Typing keeps the same box in place of the wheel.
- Guide: "Tap the chosen amount to type it." and "Meal and Log stay at the bottom, just above the tabs." Shell cache macrolog-shell-v87.

## Meal Filter Removed on Add (v88, simplification phase 1)
- Add has no Meal select. It used to filter Favorites and Recipes strictly by tag and default to the time of day, so a favorite
  tagged Breakfast (logging with a meal adds the tag) vanished at 3 pm ("No favorites tagged snack"). Now nothing on Add is ever
  hidden by meal: util.js `sortByMeal(items, meal)` puts the meal of the moment first (app.js `defaultMeal`: the Default Meal
  setting or `guessMeal`), ordered by times logged as that meal, then tagged with it, then untagged, then the rest, ties in their
  own order. Favorites and Add's Recipes list use it; Yesterday is always grouped by meal and each row opens with yesterday's meal
  preselected; the ingredient finder (Favorites and Past Foods) has no Meal select either and Past Foods asks /api/quick/recent with
  no meal. The meal a food is logged to comes from the picker or checklist footer (Default Meal or the time of day, changeable there).
- Removed: `filterSaved`, `filterByMeal`, the meal arguments of `emptyText(kind)` ("Choose All" texts), `state.addMeal`,
  `state.quickMeal`, `addMeal()`, `chosenMeal()`. MEAL_FILTERS stays for Saved and the Recipes tab, which still filter by tag
  (Saved is where tags are managed; its hint now says tags put an item first on Add).
- Guide section "Meals on Add" replaces "The Meal Selector on Add". Tests: tests/ui/mealfilter.test.mjs, dessert.test.mjs,
  recipe.test.mjs. Shell cache macrolog-shell-v88.

## Shell Quick Wins (v89, simplification phase 1, shell audit P1, P2, P13, P15)
- P1 Delete This Recipe asks nothing: done with Undo Instead of Confirms (v86). `deleteRecipeConfirm` is gone; DELETE /api/meals/{id}
  and Recently Deleted are unchanged.
- P2 Claude drafts: the "I checked these values" checkbox and its "Tick the box" error are gone from foodform.js. Save and Continue
  saves at once; the Claude source badge, the Estimate tag, the warnings and the editable values stay.
- P13 First run: two fields, Username and Password. The Display name box is gone (POST /api/auth/setup without display_name stores the
  username, as it always did for a blank one; an admin can change it under Admin, Users). Show password is an eye button inside the
  field (dom.js `passwordField`: aria-pressed, aria-label Show password or Hide password, focus stays in the field). GET /api/day
  answers `goals_set` (false until the user has a goals row, that is until goals are saved once); while false Today shows one line
  under the heading, util.js `goalHintText` ("Daily goal 3000 kcal.") and a Change link that opens Settings.
- P15 Recipes tab shows only what applies. The owner chips (Mine, Shared With Me, All) show only once a recipe is shared, one of mine
  or one shared with me (util.js `sharingInUse`); without them the list is every recipe I can see and the saved recipe_owner is kept
  for later. The meal chips list All, then only the meals some recipe is tagged with, then Untagged when some recipe has no tag
  (`recipeTagFilters`); no tags at all hides the row, and a chosen tag that is no longer used falls back to All. Sort is a menu
  button beside the search box (menu.js `menuButton`, items "Sort by Recent", "Sort by Name (A to Z)", "Sort by Most Used", the
  current one ticked; its accessible name says the current sort). The empty state text is unchanged.
- Tests: tests/ui/shellquick.test.mjs, tests/test_shell_quick.py, tests/test_sso_setup.py. Shell cache macrolog-shell-v89.

## One Tap Log on Add (v90, simplification phase 2, logging audit P4)
- Every Add row ends with a round + (js/quicklog.js `plusButton`, class .plus-btn, 44 px target, accessible name util.js
  `plusLabel` "Log Oatmeal now"): Favorites, Yesterday (foods and recipe logs), Recipes and database search results. Tapping it logs
  at once to the meal of the moment (app.js `defaultMeal`: Default Meal or the time of day; Yesterday rows keep yesterday's meal)
  with no picker and no question, and the shared toast says util.js `loggedText` ('Logged "Oatmeal" (1 cup) to Breakfast.') with
  Undo, which removes what was just logged (DELETE /api/entries/{id} or /api/entry-groups/{id}). Tapping the row still opens the
  picker or the recipe checklist, which never log on their own. Add stays on screen, so several foods log in a row.
- What a + logs: a food row its shown amount and unit (the last used, from /api/quick); a recipe its log_start (since v104, see
  Cooked Weight; was one serving); a Yesterday recipe log the same portion again (POST /api/entry-groups/{id}/copy);
  a search result the server's choice. POST /api/entries with neither amount nor unit (core.py `last_pick`) logs the food's
  last_used amount and unit when that unit still works, else units.default_pick (the package's own serving, the picker's start).
  An amount or unit alone is still validated as before.
- After a + on a recipe that has no photo, the once per recipe photo prompt waits until the Logged toast has closed, and is
  dropped after Undo (only one toast shows at a time). A failed + shows its error on the toast (kind error).
- No + in the ingredient finder or on a Claude estimate (it must be checked first). The delete x on Add's recipe rows is gone:
  deleting a recipe stays on the recipe screen and the card menu, not on a logging screen.
- Tests: tests/test_quick_log.py, tests/ui/quicklog.test.mjs. Shell cache macrolog-shell-v90 (js/quicklog.js added).

## One List on Add, Log All and the Today Suggestion (v91, simplification phase 2, logging audit P5 and P6)
- Add (not the ingredient finder) has no tabs and no inner scroll box (state.tab is gone). With an empty search box it shows one
  list (app.js `oneList`, class .one-list): first Yesterday, one row per meal of yesterday (util.js `yesterdayMeals`: the meal of
  the moment first, then Breakfast to Dessert, No meal last; title `yesterdayTitle` "Yesterday's Breakfast", sub "3 items - 389
  kcal"). The row is a toggle (aria-expanded) that shows its items below it, each as before (a food opens the picker with yesterday's
  meal, a recipe log opens the copy checklist, each with its own +), and a Log All button. Then favorites, recently logged foods
  (GET /api/quick/recent, now with `limit`, 1 to 100, default 20; Add asks for 60) and recipes in one list sorted by use (util.js
  `addListItems`): times logged as the meal of the moment, then times logged at all, then tagged with that meal, then favorites, then
  recency (recent foods and recipes by their own order, favorites never logged last). A food in favorites and recent shows once with a
  small star (aria-label Favorite); a recipe row has the Recipe badge and its thumbnail. 20 rows with Show More. Empty: util.js
  `emptyText('all')`. The ingredient finder keeps its Favorites and Past Foods tabs, unchanged.
- Log All: POST /api/entries/copy-meal {day?, from_day? (default the day before day), meal (null = no meal), to_meal? (default
  meal)} logs every entry of that meal again: single foods at their own amount and unit (deleted or hidden foods and units that no
  longer work are left out), recipe logs as one new group each with the same portion (core.py `copy_group_rows`, shared with POST
  /api/entry-groups/{id}/copy). Answers {day, meal, entries: [ids], groups: [ids], count, kcal}; 400 when nothing could be logged.
  The toast says `loggedAllText` ("Logged 3 items to Breakfast.") with Undo, which deletes those entries and groups (js/quicklog.js
  `logAll`).
- Today: while the meal of the moment has nothing logged today and yesterday had something for it, a line under the buttons
  (.suggest, app.js `sameAsYesterday`) says `sameMealText` ("Same breakfast as yesterday?") with one primary button `logItemsLabel`
  ("Log 3 Items"). One tap is Log All for that meal; Today repaints and the toast offers Undo (which repaints again). It costs one
  GET /api/quick/yesterday only while that meal is empty.
- Tests: tests/test_quick_log.py, tests/ui/quicklog.test.mjs. Shell cache macrolog-shell-v91.

## My Foods in Add (v92, simplification phase 2, shell audit P12)
- Saved becomes My Foods and belongs to Add: a quiet My Foods link under Add's search box opens it (Settings no longer has the
  Saved heading or Open Saved). Route `saved` now has the URL #/add/my-foods and marks the Add tab; #/saved still opens it
  (js/routes.js, two rows with the name saved, the first one formats). Edit Food (`editfood`) marks Add too.
- The Recipes section is gone (it repeated the Recipes tab, which renames, retags, edits and deletes recipes), and so is the Meal
  filter select and its hint (only favorites have tags now). One search box ("Search my foods") filters both sections by name.
- Favorites: name, source and thumbnail on one line with a three dot menu (menu.js `menuButton`, classes .row-menu and
  .row-menu-btn) holding Remove From My Lists and Delete Food (danger), then the meal tag chips. Foods You Made (was My foods): the
  row opens Edit Food, and its three dot menu holds Delete Food. Both still act at once with Undo; Refresh All Missing stays.
  saved.js `recipeRow` is gone; `chips`, `renameRecipe`, `deleteRecipe` and `foodUndo` stay for the recipe screens and the food form.
- Tests: tests/ui/routes.test.mjs, tests/ui/quicklog.test.mjs. Shell cache macrolog-shell-v92.

## Search as You Type, No Source Select (v93, simplification phase 2, logging audit P7 and shell audit P14)
- Add's top is Scan Barcode (full width, primary), the search box (full width, no Search button), then one row of quiet links:
  Enter Manually and My Foods (the ingredient finder shows Enter Manually only). The Enter Manually button and the Source select
  with its note are gone; state.source, `startSource` and the session Source choice are gone.
- Search as you type: every input waits LIVE_MS (700 ms, util.js). Text shorter than LIVE_MIN (3) characters searches your own foods
  only (remote 0) and an empty result says `searchHint(source, 'short')` ("Keep typing to search Open Food Facts and USDA."); from 3
  characters the same request also asks the databases (remote 1, `liveRemote`), never twice for the same text in a row. Enter
  searches at once. Clearing the box shows the one list again at once. The `searchSeq` guard drops stale answers, and a result list
  already shown stays until the new one arrives (no Searching... flash).
- Where it looks is the Default Search Source (Settings, Display) alone: All Sources, Open Food Facts or USDA (ctx.flow.searchSource
  reads only state.display). Claude as the default searches All Sources and puts the Ask Claude row first.
- Ask Claude row (.ask-claude, `askClaudeText` 'Ask Claude about "trail mix"', sub "One estimate to check before saving" with the
  Claude badge): shown when the database search found nothing, or first when Claude is the default source, only while Claude lookup
  is usable for the user (aiFeature lookup) and the text is at most 200 characters. One tap sends POST /api/ai/lookup with no dialog
  and shows the estimate row as before (tap it to check and save). The last estimate and its text are kept for the session
  (state.claude, state.addQuery), so Back from the draft shows it again without a second request. Claude is never asked while typing;
  Full Claude Use still asks on its own after an empty database search (unchanged).
- Settings, Display: the Default Search Source hint says where Add looks and that Claude puts Ask Claude first.
- Tests: tests/ui/search.test.mjs, claudesettings.test.mjs, quicklog.test.mjs. Shell cache macrolog-shell-v93.

## A Calmer Today (v94, simplification phase 2, logging audit P8)
- The Add button is gone (the tab bar has Add). Scan (primary, camera icon) sits in a header row beside the Today title
  (.today-head), so it is visible on open with no scroll.
- Phones (under 900 px): .two-col.today is a flex column and .col-a and .nutrients are display contents, so the order is the macro
  bars (.macro-box, two lines each: label and value, then a thin track with the remaining text beside it), then the entries
  (the suggestion, the meal groups, the view link), then Micro Nutrients, then Calorie Split. At 390 x 844 the first entry starts at
  about y 420 instead of 907. Wide screens keep their columns.
- Save As Recipe moved from a button under every meal group into a three dot menu on the meal heading (.group-head, menu.js
  `menuButton`, one item, accessible name "More for Breakfast"); choosing it opens the same checklist under the group, name focused
  (app.js `saveMealBox` returns { el, ask }).
- Refresh Nutrients for the day sits inside the Micro Nutrients section, under its bars (micros.js `microSection(d, display,
  onToggle, extra)`), so it shows only when that section is open.
- The List and Table chips are one quiet link under the entries (daytable.js `viewSwitch`, tablemodel.js `viewSwitchText`: "Show as
  Table" or "Show as List"), still saving today_view; it shows only with entries and the Table View switch on. Empty Today says
  "Nothing logged yet. Tap Scan, or Add in the tab bar.".
- Tests: tests/test_static_shell.py, tests/ui/today.test.mjs. Shell cache macrolog-shell-v94.

## Label Reading in Three Taps (v95, simplification phase 2, logging audit P9)
- ai.js `labelPhotoButton(text, onFiles, cls)`: a label.btn holding a visually hidden file input (accept image/*, multiple). One
  tap opens the camera or library; choosing up to LABEL_MAX (3) photos calls onFiles at once. app.js `ctx.readLabel(files,
  barcode?)` keeps the files in state.labelFiles (never in history) and opens the `ai` screen, which takes them with
  `ctx.takeLabelFiles()` and sends them at once (POST /api/ai/label), so there is no Read Label button and no photo list.
- Entry points: Scan Label beside Scan Barcode on Add (also in the ingredient finder), shown while aiFeature(status, 'label');
  Photograph the Label as the main button of Not Found when can_ask_ai (with the barcode); a quiet Read the Label With Claude link
  at the end of the Scan screen (scan.js, after its own /api/ai/status); the Start Screen Ask Claude still opens the `ai` screen.
- The `ai` screen ("Read a Label", Claude badge): the photo button (Photograph the Label) and Enter Manually; the note and barcode
  fields sit in a closed Add a Note details. While reading, the button is dimmed (.busy, aria-disabled) and the status says
  Preparing, then Claude is reading the label. An error leaves the screen ready to try again.
- The draft form for a new Claude food (label or typed estimate), outside a recipe flow: the Meal select and Save and Log sit in the
  sticky footer (dom.js `stickyActions`, like the picker). Save and Log is POST /api/foods, then POST /api/entries without amount
  (one label serving, core.py `last_pick`), then Today with the Logged toast and Undo (js/quicklog.js `logFood`); if the log fails
  the picker opens for the saved food. Save and Choose Amount (a quiet second submit) saves and opens the picker as before. In a
  recipe flow the single Save and Continue stays. Warnings stay at the top. At 390 x 844 Save and Log is at y 731 without a scroll.
- Taps for an unknown barcode: Scan, Photograph the Label, the photo, Save and Log (was Scan, Ask Claude, Choose Photos, Read
  Label, Save and Continue, Log). From Add with no barcode: Scan Label, the photo, Save and Log.
- Tests: tests/ui/label.test.mjs. Shell cache macrolog-shell-v95.

## Enter Manually Is Short (v96, simplification phase 2, logging audit P10)
- A new food typed by hand (foodform.js, not Edit Food and not a Claude draft) shows Name, Calories, then Carbs, Protein and Fat
  (placeholder 0), then one closed More Details section (open when the form came with a barcode) holding the serving (prefilled 1
  serving), label text, brand, fiber, weight, volume, barcode and the nested More Nutrients. The Name box is focused, and empty
  boxes are marked only after a try. Edit Food and Claude drafts keep every box in view.
- Name and Calories are enough (a calorie only Quick Add). Carbs, Protein and Fat are required only while Calories is blank (they
  estimate it); with Calories, a blank one is sent blank and stored as 0. With nothing for the calories at all the error asks for
  Calories per serving. Errors read "Check name, Calories per serving." (no colon).
- Server (core.py `normalize_food`): with kcal given, a missing or blank carbs, protein or fat is 0 (without kcal they stay
  required); a missing serving_amount and serving_unit together mean 1 serving. 0 rather than unknown, so totals need no change.
- Buttons: the same as a Claude draft (v95): Meal and Save and Log in the sticky footer (save, log one serving, Today with Undo),
  Save and Choose Amount (save, then the picker). In a recipe flow the one button is Save and Continue (to the picker). The Meal
  stays in the footer next to Save and Log, the same place as on the picker, instead of a field in the form.
- Tests: tests/test_quick_log.py, tests/ui/label.test.mjs. Shell cache macrolog-shell-v96.

## Faster Amount Typing (v97, simplification phase 2, logging audit P11 and P13)
- Editing a logged entry (picker with entryId, opened from a Today row): the amount opens in typing mode at once (startTyping on
  the screen's mounted event, after render moves focus), its text selected, so a new number and Enter save it (Enter calls save,
  Save Changes). Escape goes back to the wheel. A new log keeps Enter as before (back to the wheel), so the picker still never
  logs without the Log button.
- Typed serving shortcuts (util.js `servingShortcut`): "2x", "2 x", "2×", "1/2x", "2 servings", "1 serving", "2 srv" mean that
  many label servings, whatever unit shows. On finishing, the unit wheel moves to serving and the amount is set (only for foods with
  the serving unit; otherwise the text is checked as a plain amount). The typed box is not marked invalid for such text.
- Tests: tests/ui/typing.test.mjs. Shell cache macrolog-shell-v97.

## A Shorter Unit Wheel (v98, simplification phase 2, logging audit P12)
- util.js `unitRows(units, current, expanded)`: the picker's unit wheel starts with the label unit, the unit in use, serving, g, oz
  and every unit of the food's own (count, slice, clove, egg...), in their usual order, then a More Units row (MORE_UNITS), then
  Custom last. % of serving, lb, kg, l, ml, fl oz, cup, tbsp and tsp wait behind More Units unless one of them is the label unit or
  the unit in use. With nothing to hide there is no More Units row. A plain 1 cup food goes from 13 rows to 6.
- Picking More Units (scrolling onto it, tapping it or Enter) shows every unit in the old order, with the unit in use still chosen
  and the amount unchanged; it stays expanded for that visit. picker.js `paintUnits` builds the rows; `pickUnit(i)` maps a row back
  to the units list, so conversions, the 2x shortcut and Custom work as before.
- Tests: tests/ui/unitwheel.test.mjs. Shell cache macrolog-shell-v98.

## Always Start From the Last Entry (v99, simplification phase 2, logging audit P14)
- The Start From My Last Entry switch and its help line are gone from Settings; the app always remembers the last amount and unit
  per food. util.js `startPreset(edit, params, food)` has no useLast argument: an edit keeps its own, a new log starts from the
  amount a row carries, else food.last, else the package serving. Add rows always show the last amount, and their + logs it.
  Picking serving on the unit wheel (or typing 1x) still gives the label serving in one step.
- Server unchanged: /api/settings still stores and answers use_last for older clients, and nothing reads it. Settings saves send
  no use_last. No new setting replaces it.
- Tests: tests/ui/guide.test.mjs. Shell cache macrolog-shell-v99.

## Spec Drift Cleared (v100, simplification phase 2, logging audit P15)
- Removed the dead per meal quick add helpers util.js `mealGroupsAll`, `quickLabel` and QUICK_ACTIONS (unused since v88) and the
  unused imports left in app.js and picker.js. The Frontend section now says what Today and Add show after v90 to v99: Today has
  Scan beside the title, a one tap suggestion, meals with a Save As Recipe menu and a view link; Add has Scan Barcode, Scan Label,
  a search as you type box, Enter Manually and My Foods links and one list. The quick add per meal is not rebuilt (it would add
  five buttons).
- Summary of phase 2 (v90 to v100): one tap + on every Add row, one list with Log All, Same Meal as Yesterday on Today, My Foods in
  Add, search as you type with an Ask Claude row, a calmer Today, label reading in three taps, Enter Manually with name and
  calories, typing an edit and 2x, a short unit wheel, and no Start From My Last Entry switch. No new settings. The recipe screens,
  the calendar and the Settings trim are later phases.
- Tests: tests/ui/day.test.mjs. Shell cache macrolog-shell-v100.

## Settings Trim and Autosave (v102, simplification phase 3, shell audit P5 and P6)
- js/settings.js `renderSettings(root, ctx)` replaces app.js `settingsScreen`. In view: Calories per Day, Carbs %, Protein %, a read only
  Fat % (an output, util.js `fatPct`: 100 minus carbs minus protein, with a one line hint), Full Claude Use (its hint shortened to three
  sentences), then one closed Advanced fold (details.advanced, open state kept for the session in state.advancedOpen, no stored
  setting), then Open Admin (admins) and Sign Out in one row. At 390 px the screen is 519 px tall closed (was 3972).
- Advanced groups: Logging (Start Screen, Default Meal, Show Amounts As with its hint, Default Search Source with its hint),
  Nutrients (the micronutrient targets, the show chips, Refresh All Logged Foods), Today (the Display switches), Claude Key (status
  lines, personal key, limit, model, prices, Remove Key, the Refresh Nutrients choice), then Single Sign-On (when offered) and the
  guide. The Display heading and its intro line, the Daily Goals heading, the split total line and the Estimated Weights paragraph are
  gone (the estimate text is three guide bullets under Recipes; util.js ESTIMATE_HELP removed).
- No Save buttons. Selects and switches save on change; typed boxes save AUTOSAVE_MS (1200 ms, util.js) after the last key and at once
  on change or blur (dom.js `autoSave(input, run)`: a text already saved is not sent again, run returning false leaves it unsaved so
  the same text retries). Goals save PUT /api/goals with fat computed once util.js `goalsBody` finds calories above zero, carbs and
  protein from 0 to 100 and together at most 100; otherwise the error shows inline and the field is aria-invalid. Each micronutrient
  box saves only its own target. The personal Claude key saves on change only (never half typed); limit, model and prices autosave
  (adminutil.js `personalBody` sends only what changed). Every save shows the shared toast Saved. (the key says it is stored and never
  shown again); errors stay inline under their group. Saving Default Meal, Start Screen and Show Amounts As goes through
  ctx.saveSettings (PUT /api/settings with only that field), which keeps state.settings and applies the amount format at once.
- util.js `pctTotal` is gone (Fat % cannot be typed, so "must total 100" cannot happen; the server still checks it). dom.js gains
  `switchRow`; micros.js `displaySection` is split into `displaySwitches`, `microChips`, `searchSourceField`, `refreshModeField` and
  `microTargets(list, save, status)`. Server unchanged.
- Tests: tests/ui/format.test.mjs, estimatedweight.test.mjs, settings.test.mjs. Shell cache macrolog-shell-v102 (js/settings.js added).

## Settings and Admin Trim, Part Two (v103, simplification phase 3, shell audit P7 to P11, P18, P20)
- Nutrients (P7): one box per micronutrient, its target, and the box also says whether it shows. Blank hides the nutrient on Today, the
  table and the picker (display.micros_shown without it); a number above 0 and at most 100000 saves the target (PUT /api/goals/micros,
  that key only) and shows it again. A hidden nutrient's box is empty with the placeholder Hidden; its stored target is kept. util.js
  `microBox(text)` gives { hide }, { target } or { error }. The nine show chips and "Micro Nutrients to Show" are gone. Server
  unchanged: micros_shown is still stored by PUT /api/settings/display, and the Micro Nutrients Section switch stays.
- Refresh Nutrients follows Full Claude Use (P8): on is Search Then Claude, off is Search Only. The Refresh Nutrients select, its hint
  and the "not available" line are gone; util.js REFRESH_MODES, `refreshMode` and `refreshModeHint` are removed and
  `resolveRefreshMode(full, st)` takes two arguments. A run that wants Claude and cannot use it is Search Only, silent except one note at
  the monthly cap. refresh.js `useSettings(get)` takes only the settings. The server still stores and answers refresh_mode and
  refresh_mode_set, which nothing reads. A user who had picked Search Then Claude with Full Claude Use off now gets Search Only, and a
  picked Search Only under Full Claude Use now asks Claude.
- Claude prices are automatic (P9). ai.py MODEL_PRICES holds base input and output USD per million tokens for the current Claude models
  from Anthropic's pricing page (checked 2026-12-02); `model_prices(name)` matches an id with or without a date or -latest suffix.
  `prices()` uses the admin prices when both are set, else the server model's built in price; `prices_for` on a personal key uses the
  personal prices when both are set, else the built in price of the personal model (or the server model). /api/ai/status adds
  `personal_model_priced`; GET /api/admin/config adds `model_priced`. Price boxes show (adminutil.js `showPrices`) only for a model
  without a built in price, or while a price is saved so it can be cleared, in Settings and in Admin. Their hint says so.
- Today Display switches go from 5 to 3 (P11): Macro Nutrients Bars, Micro Nutrients Section, Calorie Split Chart (micros.js
  TODAY_SWITCHES). The macro balance bar always shows (Add rows, Today, the picker, the recipe log), and the Show as Table link on Today
  is the List or Table choice. Stored show_macro_bar and show_table values are kept by the server and ignored.
- Admin (P10): Users, Activity, then the settings in one form with one sticky Save Changes (dom.js `stickyActions`; was four Save
  buttons). In view: Shared Claude Key, Monthly Request Limit, USDA API Key, Allow Photos (adminutil.js ADMIN_BASIC). One Advanced fold
  holds Sign-In (fields, Test Connection, redirect URI), Claude Model and Features (model, prices when shown, the four Allow switches,
  the page size limit), Photo Size and Server Info. Button Name and Groups Claim (`whenSet`) show only once they hold a value other than
  the default, so .env still sets them and a saved value stays editable (adminutil.js `shownSpec`). 18 of the 22 settings show by
  default (20 for a model without a built in price). Use Default, Undo and Clear per field are unchanged.
- Naming (P18): Settings and Admin labels are Title Case (Password Sign-In, Client Secret, Admin Group, Allowed User Group, Groups
  Claim, Button Name, Shared Claude Key, Monthly Request Limit, USDA API Key, New Password, Single Sign-On, Sign-In). Saved is My Foods
  everywhere it is named. Guide bullets follow (Advanced, Save Changes, Full Claude Use and Refresh Nutrients, built in prices); the
  stale "You can turn the question off in Settings." bullet is gone.
- Refresh Nutrients in fewer places: Settings no longer has Refresh All Logged Foods. My Foods' Refresh All Missing covers My Foods'
  own foods and every food ever logged (GET /api/foods/missing-nutrients with no day), through refresh.js `refreshLoggedControl`.
  Left: the picker, Edit Food, Today's Micro Nutrients and My Foods.
- Settings load (P20): only GET /api/goals up front (Full Claude Use and Open Admin use the settings and user loaded at sign-in). The
  Advanced fold fetches settings, ai status, me, auth config, micro goals and display the first time it opens (ctx.user added).
- Tests: tests/ui/settings.test.mjs, refreshmode.test.mjs, claudesettings.test.mjs, guide.test.mjs, tests/test_ai.py,
  test_ai_personal.py, test_ai_keys.py, test_admin.py, test_full_claude.py. Shell cache macrolog-shell-v103.

## Cooked Weight (v104, issue #77)
- Goal: every recipe has a cooked weight in grams, so it logs by weight with no setup. 68 g of a recipe that cooks to 600 g logs
  68/600 of the recipe's nutrition (the same core.recipe_fraction and POST /api/meals/{id}/log as before, unit g).
- Storage: the user's own number stays in meals.yield_amount and yield_unit (a weight yield is the override). Claude's import estimate
  is meals.est_yield_g (REAL, null = none, added in place, copied by Duplicate). The table estimate is never stored; meal_dict works it
  out on every read, so it follows every ingredient change. Reset is PATCH yield null.
- Estimate (core.cooked_weight): est_yield_g while it stands, else core.cooked_estimate, the sum over counted rows (matched, not skipped,
  not Check Amount) with any calories or macros of their grams (exact, else the line's estimated weight_grams) times
  units.cooked_factor of the food name and line name. Unmatched, skipped and zero nutrition rows (water) add nothing; None when nothing
  adds. units.COOKED_FACTORS is the one small table (first match wins): sauce, passata, broth and stock 0.85, wine 0.6, rice 2.8, pasta,
  spaghetti, macaroni and noodles 2.2, couscous 2.4, quinoa 2.7, barley 3.0, bulgur 2.6, lentils 2.5, oats 2.0, and beans, chickpeas,
  garbanzos and split peas 2.5 only when the name says dry, dried or raw. COOKED_KEEP words (cooked, canned, drained, flour, milk,
  vinegar and so on) keep the weight as it is.
- Claude: IMPORT_TOOL (and URL_IMPORT_TOOL through it) gains a plain required number `cooked_g` (no union, so the strict union count is
  unchanged), with an instruction to estimate the finished dish from the ingredients and method, 0 when unknown. clean_recipe keeps
  0 < cooked_g <= 1000000 (else null); the review draft keeps it untouched and POST /api/meals/import stores it as est_yield_g
  (null, 0 or a valid number; 400 otherwise). Since v107 it is scaled, not dropped (core.drop_claude_estimate with the table estimate
  before the change, core.table_cooked), when the pot changes: a row added or removed, Save Without Them, skip or unskip, a new amount
  or unit on a row that already counted, or PATCH items. The new estimate is Claude's times the table estimate after over before, so an
  amount changed and changed back lands on the same weight; with no table estimate to compare it stays. Matching, unmatching and
  confirming a Check Amount row keep it, since the pot is the same.
- meal_dict adds `cooked` {"grams" (what weight units divide by, or null), "set" (a weight yield), "source" (user, claude, table or
  null), "estimate", "estimate_source"} and `log_start` {"amount","unit"} for the viewer (core.log_start): the viewer's last log of this
  recipe when its unit still works, else 1 serving (since v107 a recipe never borrows another recipe's grams and never starts at one
  serving's worth of grams). portions: a weight yield keeps its family as before; otherwise the estimate adds g first, then oz, lb, kg,
  after any volume yield's units. Older recipes keep working: a weight yield in any unit is the override, a volume yield keeps
  logging by volume and grams come from the estimate. entry_groups(user_id, meal_id) gains an index.
- Recipe screen (js/servingsize.js): Serving Size holds Servings and Cooked Weight (grams box, always filled, tag Estimated or You
  Set It, a Reset link only while set) and a Weigh It link that opens Full pot and Empty pot boxes (the empty one filled from
  settings.container_g) and Use This Weight, which saves full less empty as the yield at once and remembers the empty pot. Save Serving
  Size sends servings, plus yield only when the box changed (blank clears only the user's number). The estimate in the box follows
  ingredient changes unless the user is typing. Use Total of Ingredients is gone. The Log section starts at log_start and shows
  recipeimport.js `cookedLine` ("68 g of about 600 g", no about once set) with the tag. The Add checklist starts at log_start and
  its note reads "Amounts are for 68 g of about 600 g." with the tag. The Add + logs log_start (quicklog.js `logRecipe`). The card
  menu's Log opens the recipe screen as before. Helpers: recipeimport.js cookedOf, cookedTag, cookedLine, logStart, cookedYield,
  weighResult; servingSizeBody is gone.
- Tests: tests/test_cooked_weight.py, tests/ui/cookedweight.test.mjs, updated yield, settings and import schema tests. Shell cache
  macrolog-shell-v104.

## Recipes Simplified (v105, simplification phase 4, recipes audit P1, P2, P4 to P14, issues #58, #59, #60)
- Supersedes the row, block and walk parts of Recipe First (v77), Match Ingredients Prompt (v78) and Match and Match With Claude
  (v83), the Recipes tab layout of Recipe Cards (v76) and Shell Quick Wins (v89), the import tabs of the URL import, and the Serving
  Size screen part of Cooked Weight (v104). Server routes are unchanged except search ranking. Matching stays opt in: nothing runs on
  Save Recipe (audit P3 was not built). P13 (delete with Undo, no confirm) was already in place since v86. P15 (skip the review on
  clean reads) is left for later.
- Issue #60 (P1): Scan Barcode and More Options on a row no longer drop its suggestion before leaving (ingrows.js has no early
  `delete props`). A match or suggestion is only replaced when another food is picked (apply, pickFood, accept, app.js autoMatch and
  finishAdjust).
- Issue #58 (P2): GET /api/foods/search orders local foods as favorites, then foods the user made (created_by), then foods in their
  last_used (most recent first), then foods in one of their recipes, then the rest by name length (still 20 local rows). Every result
  carries `own` (favorites and the first three groups true, remote rows false); the app shows a Yours tag (dom.js `ownTag`) on Add and
  in a row's search. recipe_ai.local_candidates (Claude's candidate list) takes user_id and puts foods the user made, then logged,
  first. recipe_ai.pick_best keeps its order (an own food wins among equal name classes; a database food with the same name still
  beats an own food that only contains the word, so Peanut Butter never matches butter).
- Match block: one line while a row is open, the count (`matchedLine`) with Show Details at its right, then a select Search Only or
  With Claude (only when Claude is usable for this user; the choice is kept while the page lives, default Search Only) and Match.
  No Start, no Continue Without Matching, no Match link (meals.match_prompt_dismissed stays stored and is ignored). Both ways search
  every open row, With Claude then asks Claude as Match With Claude did, and both accept every confident pick in one PATCH (the
  plain path used to ask Accept for each). One note follows, rowmatch.js `matchDoneText`: "Matched 6 of 8. 1 needs a look. 1 has no
  match." The one at a time walk (P7) is gone, with reviewOrder, reviewNext, reviewPos, walkDoneText, claudeDoneText, app.js flow.walk.
- Rows (issue #59, P4, P6): rowmatch.js `isCollapsed(state, details)`: accepted and skipped rows are one plain line unless Show
  Details is on; `collapsedMarks` adds Skipped, Estimated or From Previous Recipe after it (the last for rows accepted this session
  from a previous recipe's pick, app.js flow.marks). Unmatched, suggested and Check Amount rows keep their chip and details, in list
  order. The line is a button that opens the row's one panel; no three dot menus on rows. `rowActions(state)` gives { row, panel }:
  unmatched row Find, suggested Accept, check Edit Amount; the panel holds the amount editor (rows with a food; Enter Grams merged
  into it, the unit list includes g and a weight typed for a line that was not a weight, or a Check Amount row, is remembered), the
  inline search (Change, filled and run at once, up to 5 results, Ask Claude as the last result when Claude is usable), Scan
  Barcode, More Options, Skip or Unskip, Remove and Close. Escape closes it. Suggestion chips read Suggested whoever found them.
- Add Ingredient (P8): one field with Add (Enter) and Cancel. Once the recipe has a matched row, the new row gets the free search and
  a confident pick is accepted at once; otherwise it is just added.
- Import (P9): renderImport has one box (`#import-box`) for a web address or text, Read, Photos (reading starts as soon as photos are
  picked), a Read Without Claude link, Add a Note for Claude folded, and Start From Foods at the foot (ctx.newRecipe(true) replaces
  the screen, so saving goes back to the Recipes tab). recipeimport.js `inputKind(text)`: 'url' for a lone http or https address,
  'empty', else 'text'. Without usable Claude or at the cap, Read splits lines locally with a review warning. importKinds and
  startKind are gone. The screen is titled Add Recipe.
- Review (P14): each line keeps its amount box and unit select; the name and note show as text, and tapping them opens Name, Note,
  Done and Remove for that line (one at a time). Servings is labelled Servings.
- Recipe screen (P10, P11): Back and a More menu (Share With Other Users with a check mark while shared, Meal Tags, Cooked Weight,
  Duplicate, Delete Recipe; owners and admins only) in the top bar; the photo; the name as a button that renames in place (Enter or
  leaving saves, Escape cancels); "[4] servings, 2 cup in all · Breakfast" with the servings box saved on change (PATCH servings);
  "Each serving ..." line; Amount and Of the recipe; a row with Meal, Log and Cooking; the ingredients; Steps. Meal Tags and Cooked
  Weight open inline under the header with Done. servingsize.js has no Servings field and no Save Serving Size: the Cooked Weight box
  saves on change. Log on the screen goes to Today and shows "Logged 1 serving of Pancakes to Lunch" with Undo (DELETE
  /api/entry-groups/{id}), unless the server asks for a photo. The saved note after an import is gone. Cooking still starts at the
  recipe's own servings.
- Recipes tab (P12): Add Recipe (the import screen), search, then selects for Meal (only the tags in use) and Sort, and an owner
  select only once something is shared. The intro sentence is gone. Card menu (recipecards.js `cardMenuItems`): Log with its portion
  (Log 1 Serving, Log 250 g, from log_start), Cooking, Photo (photo.js `photoChooser`, a small dialog with Upload Photo, Take Photo,
  Paste Image Link and Remove Photo), Duplicate, Delete. Card Log logs at once with log_start and the default meal and shows the
  same toast with Undo (recipecards.js `loggedText`).
- Naming: Find (row), Change (the inline search), Ask Claude (one row), Search Only and With Claude (the block), More Options (the
  finder); Read and Read Without Claude on import; Add Recipe on the tab and the import screen.
- Tests: tests/ui/rowmatch.test.mjs, recipecards.test.mjs, recipeurl.test.mjs, shellquick.test.mjs, tests/test_core.py (search
  order), tests/test_recipe_search.py (Claude candidates), tests/test_static_shell.py. Shell cache macrolog-shell-v105.

## The Calendar (v106, simplification phase 5)
- Design from the features study (calendar steps 1 to 5). No new setting, no schema change, no migration.
- Today on any day: routes `#/today` (the real today) and `#/today/YYYY-MM-DD` (routes.js `:date` segment, util.js `isDate`; a
  bad date such as 2026-02-30 opens Today). app.js `todayParams`: a date equal to today is never written; `go('today', {})` keeps
  the day shown (after logging, Back, a repaint), `{ date: null }` is the real today (the Today tab), a URL without a date is
  today. render() calls api.js `setViewDay`; `viewDay()` is what every write's day() uses, so the picker, + on Add, Log All, recipe
  logs, the recipe log copy and Save As Recipe all go to the day shown. Moving between days replaces the history entry. After
  an hour or more hidden the page returns to today (Today repaints, Add redraws).
- Heading: an h1 button (.day-title) with util.js `dayLabel` (Today, Yesterday, Mon, Nov 30) and a calendar icon; it opens the
  calendar on that month. Week strip (calendar.js `weekStrip`, .week-strip) under it: 7 buttons (narrow weekday, date, .dot)
  from util.js `stripDays` (the last 7 days ending today while the day shown is one of them, else the 7 days around it). The day
  shown is pressed (.on, aria-pressed), the real today is underlined (aria-current date). Dot level from util.js `dayLevel`
  (barState on calories: ok to 75 percent, near above, over above 100; none with nothing logged); every cell's aria-label is
  `dayCellLabel` ("Mon, Nov 30, 1458 of 2000 calories, 73 percent, Near Limit"). A horizontal swipe moves 7 days; Left and Right
  move one day past the edges. Add shows "Adding to Mon, Nov 30." (`addingToText`) while the day is not today, and its first rows
  are the meals of the day before the day shown, titled `yesterdayTitle(meal, true)` ("Day Before, Lunch").
- Calendar (calendar.js `renderCalendar`, route `calendar`, params month, day, from): Previous Month and Next Month arrows, the
  month title, a Today link only on another month; swipe changes month (history replace). util.js `monthGrid(month, weekStart)`
  gives 5 or 6 whole weeks; `weekStart(navigator.language)` is Sunday for a short region list (US, CA, MX, BR, JP, KR, TW, ...)
  and bare en, ja, ko, he, hi, th, else Monday. Each cell: a 36 px SVG ring (stroke-dasharray, capped at a full circle, colored by
  `dayLevel`), the date inside, the calories under it in muted text; neighbour months dimmed, today bold, the day Today showed has
  a tinted background. The grid draws at once, rings fill when /api/days answers, then the previous month is fetched in idle time.
  Tapping a date opens Today on it; opened from the heading the calendar leaves history first (ctx.pickDay), so Back leaves Today.
  Errors say "Could not load totals." with Try Again; a month with nothing says "Nothing logged in November.".
- Month summary under the grid (util.js `monthSummary`, `averageText`, `loggedDaysText`): averages of logged days up to today,
  "Logged 22 of 30 days. 15 within goal." (within goal: calories not over). Future days are not counted.
- GET /api/days?start&end (inclusive, at most 62 days, end not before start, else 400): one SELECT on entries joined to foods,
  summed per day through entry_dict exactly like /api/day (estimated kcal included), percent rounded like /api/day, targets from
  today's goals (no goal history, so past days color against the current goal). Answers {start, end, targets, days: {day: {kcal,
  carbs, protein, fat, entries (items as Today lists them), percent}}}; days with nothing logged are left out. api.js caches
  answers by start..end for the page's life and clears them on any non GET request.
- Copy: each meal heading has a quiet Copy to Tomorrow (viewing today) or Copy to Today (any other day) link (util.js `copyTarget`),
  and Copy Day to Tomorrow or Today sits in .day-links beside the view link. One tap, no confirm: POST /api/entries/copy-meal
  {from_day, day, meal} or {from_day, day, all: true} (each entry keeps its own meal). Recipe logs copy as one group; an entry
  with no food (Quick Calories or a purged food) copies as itself. Toast `copiedText` ("Copied 4 items to Tomorrow.") with Undo,
  which is one POST /api/entries/delete {ids, group_ids} (own rows only, empty groups dropped); Log All's Undo uses it too.
- Quick Add Calories: util.js `quickKcal` reads a number alone in Add's search box (1 to 5 digits, kcal or cal after it is fine;
  barcodes are 8 digits or more). The list gets a first row `quickKcalText` ("Log 350 kcal", sub "Quick Calories to Lunch") beside
  a search of your own foods only. One tap posts {kcal, meal, day}, opens Today and shows the Logged toast with Undo. Today shows
  the row as "Quick Calories, 350 kcal" (not tappable, x removes it).
- Tests: tests/test_days.py, tests/ui/calendar.test.mjs, tests/test_static_shell.py. Shell cache macrolog-shell-v106 with
  /js/calendar.js.

## Recipes That Just Work (v107, simplification phase 4b, recipes audit 2)
- From four read only audits of v105 (import, matching, the recipe screen, the Recipes tab and Add). Matching stays opt in: nothing
  runs after Save, and the review is never skipped, so Claude's amounts and units are always checked. No new setting, no confirm.
- Import, one read at a time (audit import B1 to B4): recipeimport.js `readGate()` (start gives an AbortSignal or null while a read
  runs or after the screen was left; keep(signal) says whether the answer may still show; leave cancels for good). renderImport
  returns a cleanup that calls leave, so a read is cancelled (api.js passes `signal` to fetch) when the screen is left and its answer
  never opens over another tab. While reading, Read says Reading, Enter, Photos (the file input is disabled) and Read Without Claude
  do nothing, a Cancel button stops the read, and the status counts seconds after 3. Add a Note for Claude sits above Read and Photos.
  With the box empty, Read sends the photos chosen before (Back from a photo review). Start From Foods clears the box.
- Import replies (B5, B6, B10): ai._ask takes `stop` and returns `stop_reason`; a reply stopped at max_tokens gets the first warning
  "Claude's answer was cut off after N ingredients. Check the list or read again." (recipe_ai `_cut_off`), and one with no tool input
  at max_tokens answers 502 "Claude's answer was cut off before it finished." Text and photo reads with no ingredients answer 422
  ("Claude found no recipe in that text." or "in those photos") and stay on the input like a web address. IMPORT_TOOL's confidence
  asks only for a problem, or an empty string; clean_recipe drops notes like "The recipe was clear and complete." (CLEAR_NOTE). The
  review's warning list is no longer role alert.
- Web addresses (B8, B9): recipeimport.js URL_MAX is 250 (the fetch tool's limit, recipe_ai.WEB_FETCH_URL_MAX) and the server checks
  it before the key, the cap or any request (422). `inputKind` and `urlCheck` take www.site.com/x and site.com/x, adding https://.
- Read Without Claude (B7): `parseIngredientText` takes the first line as the name when it is not an ingredient, skips a description,
  knows headings without a colon (Ingredients, For the sauce), stops at Instructions, Directions, Method, Steps or Preparation and
  puts the numbered lines after it into steps, and skips Notes. "a pinch of saffron" is 1 pinch. A review with no name gets
  `fallbackName` ("Recipe from example.com", "Recipe of Dec 2"), so Save is never blocked on the name; the name field is full width.
- Matching (audit match): Undo after Remove sends only the keys POST items takes (rowmatch.js `restoreRowBody`), and core.import_row
  ignores the derived weight_reason. recipe_ai.name_score counts the part before a comma as the same name only when the rest is plain
  (NEUTRAL_WORDS: raw, fresh, salted, granulated and so on); pick_best breaks ties toward the plainer state (STATE_WORDS: cooked,
  canned, a drink) and returns agree, false when an equally close candidate has over 1.5 times different calories per gram. A Search
  pick is confident only for the same name that agrees, or an earlier recipe's food with the same form words (ingredients.form_words:
  diced, crushed, stewed, whole, peeled, ground); previous_matches leaves Check Amount rows out. A confident pick whose cup converts
  only by the 1 g per ml guess, on a food that is not a liquid, waits ("Cup to grams is a guess."), so With Claude asks Claude for the
  density. GRAMS_PER_CUP gains wheat gluten 120, nutritional yeast 60, chickpea flour 92, curry powder 100 and chili flakes 90.
- Search ranking (B6): core.word_rank and rank_rows sort local foods by whole words inside each own group (same name, all words, some,
  a word start, a substring) and a one word search drops foods holding it only inside another word (Unsalted for salt); a word start
  stays, for typing. local_candidates ranks with name_score the same way.
- Rows: With Claude and Ask Claude are hidden at the monthly cap (st.remaining 0). Every folded matched row shows its calories at the
  right (.ing-kcal); a row counted from the 1 g per ml guess stays open (rowmatch.js `isGuess`). A line with no amount and no food
  (salt to taste) is a reference line: recipeimport.js `isReference`, row state reference (chip No Amount, folded, panel search
  still offered), left out of Match, of matchDoneText and of the needed count. meal_dict gains `references`; `needed` and `complete`
  leave reference lines out and `skipped` counts only skipped rows, so a to taste line never leaves a permanent warning.
- Recipe screen (audit screen): util.js `shownAmount` carries an amount the person fixed to the row line and Cooking (the same unit
  with another number, a weight or volume moved to another unit, or a line with no amount that got one; a count matched at its own
  wording or the same weight in another unit is not a change). The header reads "[4] servings · 1512 kcal in all · 378 per serving"
  (`recipeTotalsText`); the "Each serving" line is gone. The Amount box reads "50%", "68 g", "1/2" or "2 servings" (`portionInput`;
  a typed unit picks Of the recipe, a unit the recipe cannot log in is refused) and a live line under it says what the portion is
  worth (`portionLine`, estimates in whole grams). Cooked Weight is its own line, "Cooked weight about 600 g, Estimated", a button
  that opens the editor in place (it left the More menu); Enter keeps focus in the box, Reset returns it there. The servings box reads
  with parseAmount, a bad value goes back to the saved number without pulling focus, and Log, Cooking and Duplicate wait for a save on
  its way. "N ingredients are not counted. Only matched ingredients count." shows only while a needed row is open. With no photo there
  is no hero band; More gains Add Photo (photoChooser) and the hero appears once there is a photo. Steps are edited in place: tap a
  step, Enter adds one below, leaving saves ("Steps saved." with Undo), Up, Down, Remove and Done under the step; Add Step at the end.
  Every log ends with "Logged ..." and Undo; the once per recipe photo question is the toast's Add Photo action. Share keeps focus on
  More, a rename updates More's label, Duplicate says "Copied. This is your private copy.". The recipe log screen's Amount box reads
  "50%" and "68 g" too.
- Recipes tab and Add (audit list): GET /api/meals and /api/meals/deleted take view=list (api.js mealList, deletedMeals): every card
  field, no items and no steps, plus item_count. GZipMiddleware compresses responses over 1000 bytes. log_start is each recipe's own
  last log, else 1 serving. Typing on Add finds my recipes, then shared ones, by name above the foods (util.js matchesQuery), and Full
  Claude Use never asks Claude when a recipe matched. Recipe rows on Add say what + logs ("68 g · 134 kcal", then "3 of 4 matched",
  recipeimport.js `recipeRowSub`) and the + is named "Log 68 g of Homemade Seitan"; a recipe with nothing matched has no + and opens at
  its ingredients, and its card menu offers Match Ingredients in place of Log. With an empty box Add lists other people's shared
  recipes only once I logged them (util.js `addRecipes`). The Owner select starts at All Recipes each visit (settings.recipe_owner stays
  stored and is no longer read). Delete from a card removes just that card, keeps the scroll and focuses the next card's menu; Undo
  puts it back in place. Search folds accents, curly apostrophes and plurals (util.js `searchFold`). The empty text names Add Recipe.
- Tests: tests/ui/audit2.test.mjs, recipeimport.test.mjs, recipeurl.test.mjs, rowmatch.test.mjs, cooking.test.mjs,
  tests/test_recipe_ai.py, test_recipe_url.py, test_match_confident.py, test_recipe_first.py, test_cooked_weight.py, test_core.py,
  test_recipe_share.py, test_main.py, tests/test_static_shell.py. Shell cache macrolog-shell-v107.

## Describe (v108, the AI first way to log a meal)
- Goal: the fastest way to log a whole meal (layout after the user's reference screens of another app, in our own look). Add shows a Describe tile beside Scan Barcode and Scan Label (three equal tiles,
  .add-scan.tiles; not in the ingredient finder), shown while typed Claude search is usable for the user (aiFeature lookup). Nothing
  else on Add or Today moved; the Today and Add navigation restructure is a later phase.
- Screen `describe` (js/describe.js `renderDescribe`, route #/add/describe, tab Add): a bottom sheet (.describe-sheet over a
  .describe-backdrop that closes it, a grip, Close x) titled Describe with the line "Type or say what you ate.", a labeled Meal
  Description textarea (#describe-box, maxlength 500, util.js DESCRIBE_MAX) with a live count (`describeCount` "107 / 500"), a clear x
  inside the box while it holds text, a mic button only where `speechCtor(window)` finds SpeechRecognition or webkitSpeechRecognition
  (interimResults and continuous; `joinSpeech` puts what is heard, interim words included, after the text typed before, within 500;
  a second tap or the browser's end stops it; a blocked microphone says so), a helper sentence and one big See My Results button,
  disabled while the box is empty (`describeReady`). A sentence or one food per line both work (the server keeps the lines). Ctrl or
  Cmd Enter sends. While the one request runs the box is read only, the button says Working... with a Cancel button
  (AbortController) and a calm status line with three pulsing dots (still under reduced motion). Leaving cancels it. Errors stay
  inline and keep the text. The text lives in module state and sessionStorage (macrolog-describe), so Back and a reload keep it;
  sign out clears it.
- Screen `describeresult` (Item Log, `renderDescribeResult`, no URL of its own): a totals row at the top (Calories, Protein, Carbs,
  Fat, big numbers, `describeTotals`) that follows every change, the quoted text, "Adding to ..." on another day, Claude's warnings,
  then one block per food (.dcard): a photo when the food has one, else its initial; the name; the brand, else Generic (a database
  food), Your food or Your recipe (`describeSource`), with an Estimated tag for Claude's numbers (`describeTag`); calories, protein and
  the amount on the right (`describeAmount`: "1 scoop", "2 scoops", "100 g (2 eggs)", the said wording only while it still fits);
  then a Portion row: an amount box (parseAmount; typing updates the block and the totals at once), a unit chip (a select of the
  item's `units`, the chosen one named for the amount with `unitName`: 1 scoop, 2 scoops, never 1 scoops; a new unit keeps the same
  quantity, `describeConvert`, 46 g becomes 1 scoop), Swap and x. Numbers come from `describeCompute`: per_serving times amount times
  the unit's servings, the same math the server logs with. x removes a block at once with Undo on the toast. Swap (ctx.swapDescribed)
  opens the ingredient finder titled Swap Food with the words searched; + Add Foods opens it titled Add Food and appends. Every way
  the finder picks a food (search, Scan Barcode, Enter Manually, Ask Claude) reaches the picker route, which in this mode runs app.js
  `swapBack`: describe.js `describeSwap` asks POST /api/describe/item and puts the item in place (or at the end), then goes back past
  the finder to the same list, everything else intact. The sticky footer holds the Meal select (the meal the text named, else the
  Default Meal or time of day, `describeMeal`) and Log Items (N) (`logItemsCount`). Log Items sends `describeBody` to POST
  /api/entries/batch for viewDay() (the calendar's day), clears the text, leaves both screens for Today and shows `loggedAllText`
  with Undo (POST /api/undo with the batch token, then Today repaints).
- POST /api/describe/item {food_id, amount?, unit?, grams?, said?} (no Claude, no cost): one item for that food, its amount from the
  user's own count on the food's own unit, else the amount and unit, else the grams, else core.last_pick; source yours (made,
  favorite or logged), estimate (another Claude food) or database.
- Server POST /api/describe (app/describe.py) {text (trimmed, 1..500), meal?, day?}: 400 on a bad body before anything else, then
  403 when ai_allow_lookup is off, 503 no key, 429 at the cap, 502 upstream or an unreadable reply, 422 "Claude found no food in that
  text." when nothing usable came back (the usage row stays). One ai._ask request (same key resolution, reservation, release_once,
  usage row and cost fields), forced tool record_foods (strict, no union typed parameters at all): foods[] of name, search_name,
  brand, branded, amount, unit (enum g kg oz lb ml l floz cup tbsp tsp), grams, said (the user's own wording of a converted amount),
  kcal, protein, carbs, fat, fiber for that amount, meal (a meal or none), recipe_name ("" or an exact name from <recipes>) and
  servings (0 unless a recipe was counted in servings). The prompt carries recipe_ai.TYPICAL_WEIGHTS, the user's recipe names
  (own last edited first, then shared, at most 200) in <recipes> and the text in <meal>, one line per line typed (`meal_lines`),
  both as data, and asks for each named food once. clean_food drops junk rows, turns a stray unit into Claude's grams and bounds
  every number; `dedupe` drops a second entry for the same food and amount (one mention of chocolate protein powder never lists
  twice); at most 25 foods (a warning), a reply cut off at max_tokens warns.
- A count in the user's own word (said "1 scoop", "3 slices", `said_count`) goes on the food's own unit when the food knows it
  exactly (`said_fit`: 1 scoop of a product whose label serving is a scoop logs that scoop, never a grams guess), and Claude's
  estimate of such a food has that word as its serving ("1 scoop (32 g)"). Every item carries `units` ([{unit, label, servings per
  one}], without percent, estimate only units, lb, kg and l, serving on a weight or volume label, unless in use; a recipe's portions
  with servings = 1 / whole) and `per_serving` (the food's label values, a recipe's whole totals).
- Resolution per food (describe.resolve), best first: a named recipe I can see with something matched (recipe_item: servings when
  counted, else the described unit when it is one of the recipe's portions, else the grams on the cooked weight, else 1 serving;
  nutrition is totals times the share), the food logged last time for the same words (table describe_picks(user_id, key, food_id,
  used_at), key = ingredients.key of brand and search name), my own food with the same name (recipe_ai.own_foods, pick_best
  class 2), an earlier recipe's match (recipe_ai.previous_matches); then recipe_ai.find_candidates (local, USDA, Open Food Facts; a
  branded food searches brand and name and must carry the brand's words) filtered to the same name (class 2, branded class 1 or 2)
  in pick_best order. Every food must reach the amount (`fit`: the described unit exactly, else the grams exactly, else an estimated
  conversion) and agree with Claude's calories (`agrees`: within 1.6 times or 60 kcal; a remembered pick within 3 times or 150), so
  1 cup of raw rice (577 kcal) never stands for cooked (205). A chosen remote food is saved and its portions read. Else Claude's own
  estimate: a new food draft (source ai, one serving being what was eaten, serving_g the grams, label "16 fl oz (480 g)"), not saved.
  Each item: id, kind food or recipe, name (without the brand, which the food carries), said, food (saved, or the draft without id), meal_id, portions, amount, unit, nutrition
  {kcal, protein, carbs, fat, fiber}, source recipe, yours, database or estimate, confidence high, high, medium or low, estimated,
  conversion_estimated, key, meal, described (Claude's name) and claude (its own amount, unit, grams and numbers). The reply's meal
  is the meal the text names (Claude's most named, else a meal word in the text, brunch is breakfast and supper dinner) with
  meal_from text, else the given meal (meal_from given), else null.
- POST /api/entries/batch (core.py) {day?, meal?, items: 1..50 of {food_id | food (a new ai or custom food, saved with created_by)
  | meal_id, amount?, unit?, meal?, key?}}: one transaction, all or nothing ("item 2: ..." on the first bad one). A food logs at its
  amount and unit (none: core.last_pick, like POST /api/entries), a recipe through core.log_recipe (shared with POST
  /api/meals/{id}/log, one recipe log of that portion). key remembers the food for that description (describe.remember). Answers
  {day, entries, groups, foods, count, kcal, undo}. Undo kind logged (core.UNDO_KINDS): POST /api/undo removes those entries and
  recipe logs (core.delete_rows, shared with POST /api/entries/delete) and hides a food the batch created when nothing else uses it;
  answers {undone: logged, removed}.
- Guide section Describe a Meal; README Features. Tests: tests/test_describe.py, tests/ui/describe.test.mjs, tests/test_static_shell.py.
  Shell cache macrolog-shell-v108 with /js/describe.js.

## Households, Pantry and Whole Foods (v109, retiring openPantry, Mealie, OpenNutrition)
- Goal: fold openPantry's job into Macrolog and shut the other two down. Mealie and OpenNutrition are dropped entirely, no
  sync code for either. Food search everywhere stops hitting Open Food Facts or USDA live except in one place, Search Database
  on the new Pantry screen. Everywhere else searches only Pantry (the household's own scanned items) and Whole Foods (one
  shared reference set of common staples, same for every household).
- Why a household layer: this instance now serves more than one household (Michael's, his brother's). Pantry must not leak
  between them. Whole Foods has no personal data in it and stays one shared set for everyone.
- Schema (app/households.py, run from db.connect alongside core.SCHEMA):
  - `households(id INTEGER PRIMARY KEY, name TEXT NOT NULL, created_by INTEGER NOT NULL REFERENCES users(id), created_at TEXT
    DEFAULT CURRENT_TIMESTAMP, join_code TEXT NOT NULL UNIQUE)`
  - `household_members(household_id INTEGER NOT NULL REFERENCES households(id) ON DELETE CASCADE, user_id INTEGER NOT NULL
    UNIQUE REFERENCES users(id), joined_at TEXT DEFAULT CURRENT_TIMESTAMP, PRIMARY KEY(household_id, user_id))`
  - One household per user, enforced by the UNIQUE on user_id. Creating or joining a household while already in one moves
    the user out of the old one and into the new one (no error, just a move); the Pantry they see switches with them.
- Household rules (app/households.py, prefix /api/households, all routes require deps.current_user):
  - Any user may POST /api/households {name} to create one; they are auto-added as its only member (moved out of any prior
    household) and get a fresh join_code (short, unambiguous characters, 8 chars).
  - POST /api/households/join {join_code}: moves only the calling user into that household. A user can never add or remove
    anyone else this way.
  - GET /api/households/mine: the user's household (id, name, join_code, members).
  - DELETE /api/households/{id}/leave: a member removes themselves, leaving them with no household (Pantry search then
    returns no pantry results, only Whole Foods, until they join or create one).
  - Admin-only (deps.require_admin): POST /api/admin/households/{id}/members {user_id} and DELETE
    /api/admin/households/{id}/members/{user_id} move any user into, or remove them from, any household. Admin screen gets
    a Households section listing every household and its members with add/remove.
- `foods.source` gains two values: `pantry` (a household's own item, barcode or manual) and `whole` (the shared reference set).
  No separate tables for these, they are foods rows like everything else so recipes, entries and favorites keep working
  unchanged. New column `foods.household_id INTEGER REFERENCES households(id)` (nullable): set for source=pantry rows,
  null for everything else including source=whole. One-time reclassify on this migration, not an openPantry import: every
  existing foods row created_by Michael or his wife becomes source=pantry, household_id=a household auto-created for the
  two of them, so what they've already logged stays searchable under the new rules instead of going dark. Anything
  created_by nobody (older AI drafts, etc.) is left as is, source unchanged, household_id null.
- Candidate search (recipe_ai.local_candidates/find_candidates, lookup.search/search_off) changes its default to foods where
  source IN ('pantry','whole') AND (household_id IS NULL OR household_id = current user's household). Live Open Food
  Facts/USDA search (lookup.search_off, lookup.barcode against FDC/OFF) is only ever called from the new Pantry Search Database
  action below; it is no longer a fallback in recipe import, Describe, or ordinary Add search.
- Whole Foods seeding: a curated reference set of common staples (produce, grains, plain dairy, eggs, basic meats and the
  like), one clean foods row per real-world item (Apple, Sweet Potato, Soy Milk, Vitamin D Milk, Skim Milk, not the dozens
  of raw labels Open Food Facts/USDA return for each), source 'whole', household_id null, organized by category (Produce,
  Dairy, Grains, Meat and Fish, and so on). Built by Claude as a reviewable list, organized by category, for Michael to look
  over before it's loaded; not a coding task, not handed to a build agent. Loaded once as a data file (app/pantry.py seed
  function plus a checked-in JSON fixture) after Michael approves it, not a live query path. Gaps found later get added the
  same way, by hand, as they come up.
- No migration: openPantry has never actually been used, so its data is ignored entirely. openPantry, Mealie and
  OpenNutrition stay running until Michael removes them from the homelab compose himself, once the rest of this works;
  not this project's concern.
- Not in this pass (later versions): the Pantry screen itself, Search Database action, creating a recipe and filling its
  ingredients (scan or paste, AI matches, confirmed one ingredient at a time, spices skipped automatically), and the
  one-ingredient-at-a-time review on Match Ingredients. Those build on this schema and come next.

## Pantry screen and Search Database (v109b)
- Frontend only, built on the v109 schema and the search cutover. New Pantry tab between Add and Recipes (js/pantry.js):
  a filter box (name, brand, barcode), Scan and Search Database buttons, the household's pantry as a card list (openPantry's
  layout: rounded cards, thin row dividers, bold name with a small pill, muted detail line), reusing Macrolog's own theme
  variables so dark mode keeps working, not openPantry's raw colors. Tapping a card opens the normal log screen.
- Search Database (js/pantry.js, screen `pantrysearch`): a search box with All, Open Food Facts and USDA filters, each
  result a tappable card; already-in-pantry results show an In Pantry pill and can't be re-added. Scan reuses Macrolog's
  existing scanner (js/scan.js) and hands the code to the barcode lookup; no match offers Enter It Yourself (barcode
  filled in), Search by Name, Scan Again. Enter It Yourself is a short form (name and calories required, rest under More
  Details) that POSTs straight to Pantry, separate from Add's own food form (which logs a food, it doesn't add to Pantry).
- Backend (app/pantry.py, from the schema pass, now wired to routes): GET /api/pantry (household's pantry, food_dict shape
  plus in_use/added_at/added_by; no household returns 200 with an empty list and a note, never an error), GET
  /api/pantry/search_database?q=&source=all|off|fdc (live Open Food Facts/USDA, the only place in the app allowed to call
  lookup.search/search_off now; each result carries pantry_id if already added), GET
  /api/pantry/search_database/barcode/{code} (lookup.barcode, same shape), POST /api/pantry (saves a search result or a
  manual entry as source=pantry on the caller's household; re-adding an existing item returns it, undeleting if needed).
  400 with a plain message on every pantry endpoint when the caller has no household yet.
- Known gap: Refresh Nutrients doesn't work yet on a pantry item pulled from Open Food Facts/USDA, since its original
  source id is folded into a combined `source_id` string ("{household_id}:{off|fdc}:{original id}") rather than kept
  separately; lookup.refresh_kind/refresh need to learn that shape, or it needs its own column. Not done yet.
- Known gap: no household create/join screen anywhere in the app yet, even though app/households.py has the full API
  (create, join by code, leave, admin add/remove). Not urgent (the schema pass's one-time migration already grouped
  Michael and his wife into one household), but needed before a second household (his brother's) can self-serve.

## Search cutover (v109c)
- Backend only. Default candidate search (core.py's /foods/search, recipe_ai.local_candidates/find_candidates) now
  restricts to `source IN ('pantry','whole') AND (household_id IS NULL OR household_id = the searching user's household)`
  via a shared core.search_scope() helper. Live network search (lookup.search, lookup.search_off, lookup.barcode) no
  longer fires from recipe import, Describe, or ordinary Add search/scan on a miss; those now return a clean empty
  result/plain "not found" note instead. The only place live search still runs is Pantry's Search Database (above).
- Ranking and the "Yours" tag follow household now, not just created_by: a pantry food added by either household member
  ranks and tags as yours for both of you. Whole Foods never ranks as yours. Every other source (custom, ai, off, fdc)
  keeps the old created_by-only rule.
- Known side effect: a USDA/Open Food Facts food you logged before this release but never favorited, and never pulled
  into Pantry, no longer appears in default search. This follows the decision to stop treating the live databases as a
  search fallback; pull anything you still want searchable into Pantry via Search Database.

## Recipe creation split from ingredient filling (v110)
- Backend only (frontend is next). Creating a recipe and adding its ingredients used to be one request; they're now two
  separate steps, repeatable, so a recipe can be created empty and filled (or added to) later in one or more passes.
- POST /api/meals/new {name, servings?, tags?, steps?, cooked_weight_g?, yield?, source_url?}: an empty recipe, no
  ingredients required. The old rule that a recipe must keep at least one ingredient still applies once lines exist, you
  can't delete the last one, you just don't need one at creation anymore.
- POST /api/recipes/{id}/lines {text_lines?: [...the existing import row shape], scans?: [{barcode | food_id, amount?,
  unit?}]}: adds ingredients to an existing recipe, callable more than once. A scan's barcode is checked against the
  household's Pantry first; on a miss it runs Pantry's own barcode lookup and POSTs it into Pantry automatically (scanning
  while building a recipe is how a new item enters Pantry, same barcode used for both). A barcode with no match anywhere
  adds no line and is reported back as missed, for the frontend to fall through to Pantry's Enter It Yourself with the
  barcode pre-filled, then resubmit as a food_id. A scan with no amount becomes one label serving, flagged Check Amount.
  Seasonings (spice or dried herb in a small amount, adapted from openPantry's is_seasoning, with exceptions for garlic
  cloves and bell/red peppers) are auto-skipped on add, excluded from the recipe's totals, no match needed; PATCH
  .../items/{id} {"skipped": false} (existing route) un-skips one if the detector got it wrong, which puts it back into
  review. Response lists the recipe, new line ids, which were auto-skipped, and a per-scan result.
- POST /api/recipes/{id}/review/match {method: search|claude, item_ids?, redo?}: runs the existing match-search then
  Claude for unsure lines (same selection rule as today's Match With Claude), saves a suggestion per line, accepts
  nothing automatically. Only touches open lines with no food and no saved suggestion by default; confirmed lines are
  never touched; a line matching found nothing stays a miss and isn't retried unless redo or item_ids asks for it.
- GET /api/recipes/{id}/review/next?after=: the next line needing a decision (position, how many remain, the line's
  name, up to 5 Pantry/Whole Foods candidates besides the suggestion). POST /api/recipes/{id}/review/{item_id} {action:
  accept|pick|skip|later, food_id?, amount?, unit?}: accept takes the suggestion (saving a Claude estimate as a food
  first if that's what it was), pick takes a chosen candidate (falls back to Check Amount if the amount can't be worked
  out), skip and later move past it. Both return the recipe plus the next pending line, for stepping straight through
  a whole recipe one ingredient at a time instead of approving a bulk list.
- Old paths (POST /api/meals/import, the single-row POST /api/meals/{id}/items) are unchanged on purpose, including no
  seasoning auto-skip there, existing tests expect salt to stay a plain line on those routes. Only the new /lines path
  auto-skips.
- Not in this pass (next): the frontend screens, create a recipe, add ingredients (paste/photo/URL same as today, or
  quick scan: collect several barcodes with no per-scan confirmation, then send the batch to /lines at once), run
  review/match once, then step through review/next one line at a time (Accept, pick a candidate, Search Database, Skip,
  Later), with auto-skipped seasonings shown collapsed with a one-tap "Count it" to undo. Recipe screens also carry over
  openPantry's card look, same as the Pantry screen above.

## Household screen and pantry Refresh Nutrients fix (v111)

Closes the two gaps flagged above (v109b, v109c) now that the merge's core passes — households, pantry, search
cutover, recipe create/review, recipe-building frontend — are all built and the suites are green. One pass, touching
both app/core.py (core's file) and app/static/* (frontend's files) since it runs alone with no sibling agent active;
normal per-file ownership resumes after.

- **Household screen**: a new screen (its own tab, or reachable from Settings/profile) showing the user's current
  household (name, members) with: Create household (name only), Join household (by join code), Leave household, and,
  for the admin user only, add/remove any user from any household (matches the existing admin-add/admin-remove API in
  app/households.py). No invite-code screen existed before this; if GET /api/households/mine doesn't already return
  the current household's join code, add that field (don't change the route's other shape). Needed so Michael's
  brother can self-serve into a household rather than needing a DB edit.
- **Refresh Nutrients on pantry items**: today a pantry food pulled from Open Food Facts/USDA has its original source
  id folded into a combined `source_id` string ("{household_id}:{off|fdc}:{original id}"), so Refresh Nutrients can't
  recover the original id to re-query lookup.py. Parse the combined id back apart in core.py's refresh path (or store
  the original id in its own column if that's cleaner) so Refresh Nutrients works on pantry-sourced foods the same way
  it already does for custom/ai foods. Keep the combined id's existing behavior (dedup on save, soft-delete restore)
  unchanged.
- Not in this pass: anything else. Both items here are closing known gaps, not new features.

## Whole Foods seed, expanded and loaded (v111b)

The Whole Foods Reference doc (a Claude Docs artifact, built in v109's pass) is expanded to 252 items across all 11
categories (up from the original ~80-item starter set) and backed by actual seed data in the repo, by Claude directly
per v109's "Claude should handle that."

- **app/whole_foods_seed.py** (new): the 252-item list as `(name, unit, kcal, carbs, protein, fat, fiber)` tuples per
  100 g or 100 ml, a `slug()` helper, `seed_once(c)` (loops the list through `core.normalize_food`/`core.save_food` as
  `source='whole'`, `household_id` null), and a `main()`/`__main__` so it runs as `python -m app.whole_foods_seed`.
- Deliberately **not** wired into `core.init`/`pantry.init` or any app-startup path, so it never runs during the test
  suite (confirmed: full suite still green with this file present but uncalled) and never depends on a fresh-per-test
  database getting 252 extra rows it didn't ask for. Run by hand, once, after deploying this version:
  `docker exec -it macrolog python -m app.whole_foods_seed`. Needs `foods.household_id` to already exist, which
  `pantry.init` adds on the app's own first v109+ boot, so start the app at least once before running this.
  Refuses with a one-line message (exit 1) if that column isn't there yet instead of guessing.
- Idempotent by construction: `source_id` is a stable slug of the name, so `core.save_food`'s own
  `ON CONFLICT(source, source_id) DO NOTHING` makes re-running the command a no-op for names already seeded, while
  still picking up anything added to the list later (adding more items and re-running is the expected way to grow
  Whole Foods over time, rather than editing the database by hand).
- Verified directly (not just by the normal pytest suite, since nothing in it calls this module): ran `core.init` +
  `pantry.init` + `whole_foods_seed.seed_once` against a scratch sqlite file, got all 252 rows on the first call and
  the same 252 (no duplicates) on a second call; ran the `python -m app.whole_foods_seed` CLI path end to end
  the same way, including its refusal message on a database missing the `household_id` column.
- Not in this pass: running this automatically on deploy (a docker-compose one-shot service, or a flag on the main
  container's entrypoint) if Michael wants that later instead of the manual command above.
