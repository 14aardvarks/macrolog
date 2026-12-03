import json
import re
from pathlib import Path

STATIC = Path(__file__).resolve().parent.parent / "app" / "static"


def png_size(p):
    d = p.read_bytes()
    assert d[:8] == b"\x89PNG\r\n\x1a\n"
    return int.from_bytes(d[16:20], "big"), int.from_bytes(d[20:24], "big")


def test_manifest_icons_exist_with_declared_sizes():
    m = json.loads((STATIC / "manifest.webmanifest").read_text())
    assert m["background_color"] and m["theme_color"]
    pngs = [i for i in m["icons"] if i["type"] == "image/png"]
    assert {i["purpose"] for i in pngs} == {"any", "maskable"}
    for i in pngs:
        w, h = (int(x) for x in i["sizes"].split("x"))
        assert png_size(STATIC / i["src"].lstrip("/")) == (w, h)


def test_index_head_and_splash():
    html = (STATIC / "index.html").read_text()
    assert 'rel="apple-touch-icon"' in html and "apple-mobile-web-app-capable" in html
    assert "apple-mobile-web-app-status-bar-style" in html
    assert html.count('name="theme-color"') == 2 and "prefers-color-scheme: dark" in html
    assert 'id="splash"' in html
    assert png_size(STATIC / "apple-touch-icon.png") == (180, 180)


def test_service_worker_shell_lists_new_files_and_exists():
    sw = (STATIC / "sw.js").read_text()
    shell = re.search(r"SHELL = \[(.*?)\];", sw, re.S).group(1)
    listed = re.findall(r"'/([^']*)'", shell)
    for name in ("icon-192.png", "icon-512.png", "icon-maskable-512.png", "apple-touch-icon.png"):
        assert name in listed
    for name in listed:
        assert name == "" or (STATIC / name).is_file(), name


def test_service_worker_waits_for_the_update_banner():
    sw = (STATIC / "sw.js").read_text()
    install = re.search(r"addEventListener\('install'.*?\n\}\);", sw, re.S).group(0)
    assert "skipWaiting" not in install
    assert "SKIP_WAITING" in sw and "self.skipWaiting()" in sw
    assert "macrolog-shell-v108" in sw and "'/js/update.js'" in sw
    assert (STATIC / "js" / "update.js").is_file()


def test_cooking_view_is_in_the_shell_and_wired():
    sw = (STATIC / "sw.js").read_text()
    assert "'/js/cooking.js'" in sw and (STATIC / "js" / "cooking.js").is_file()
    app = (STATIC / "js" / "app.js").read_text()
    assert "cooking: (root, p) => renderCooking" in app
    routes = (STATIC / "js" / "routes.js").read_text()  # the tab map moved to the route table (#22)
    assert "{ name: 'cooking', path: ['recipes', ':id', 'cooking'], key: 'mealId', tab: 'recipes' }" in routes
    assert "'Cooking'" in (STATIC / "js" / "recipes.js").read_text()


def test_today_scan_button_is_the_primary_one():
    app = (STATIC / "js" / "app.js").read_text()
    head = re.search(r"h\('div', \{ class: 'today-head' \}.*?\n.*?\n", app, re.S).group(0)
    assert "btn primary scan-btn', type: 'button', onclick: () => go('scan'" in head
    assert "go('add'" not in head and "'Add food'" not in app  # no Add button on Today since v94: the tab bar has Add


def test_routes_module_is_in_the_shell_and_wired():
    sw = (STATIC / "sw.js").read_text()
    assert "'/js/routes.js'" in sw and (STATIC / "js" / "routes.js").is_file()
    app = (STATIC / "js" / "app.js").read_text()
    assert "from './routes.js'" in app and "NAV_OF" not in app


def test_recently_deleted_modules_are_in_the_shell():
    sw = (STATIC / "sw.js").read_text()
    for name in ("trash.js", "undo.js", "toast.js"):
        assert f"'/js/{name}'" in sw and (STATIC / "js" / name).is_file()
    assert "recentlyDeleted(" in (STATIC / "js" / "recipes.js").read_text()


def test_photo_modules_are_in_the_shell_and_photos_are_never_cached():
    sw = (STATIC / "sw.js").read_text()
    for name in ("photo.js", "photomath.js"):
        assert f"'/js/{name}'" in sw and (STATIC / "js" / name).is_file()
    shell = re.search(r"SHELL = \[(.*?)\];", sw, re.S).group(1)
    assert "/api/" not in shell
    fetch = re.search(r"addEventListener\('fetch'.*", sw, re.S).group(0)
    skip = fetch.index("url.pathname.indexOf('/api/') === 0")
    assert skip < fetch.index("caches.open(CACHE)")  # /api/photos/... returns before anything is put in the cache


def test_recipe_cards_module_is_in_the_shell():
    sw = (STATIC / "sw.js").read_text()
    assert "'/js/recipecards.js'" in sw and (STATIC / "js" / "recipecards.js").is_file()
    assert "macrolog-shell-v108" in sw


def test_recipe_first_modules_are_in_the_shell_and_the_old_match_screen_is_gone():
    sw = (STATIC / "sw.js").read_text()
    for name in ("rowmatch.js", "ingrows.js", "menu.js", "photoprompt.js"):
        assert f"'/js/{name}'" in sw and (STATIC / "js" / name).is_file()
    flow = (STATIC / "js" / "recipeflow.js").read_text()
    assert "renderMatch" not in flow and "Save Without Them" not in flow and "'Save Recipe'" in flow
    app = (STATIC / "js" / "app.js").read_text()
    assert "go('recipeview', { mealId: meal.id, saved: true })" in app  # Save Recipe lands on the recipe screen
    assert "match: (root, p) =>" in app  # an old history entry still opens the recipe


def test_phase4_recipe_rows_have_one_panel_and_keep_their_match():
    rows = (STATIC / "js" / "ingrows.js").read_text()
    assert "menuButton" not in rows and "walk" not in rows.lower() and "Continue Without Matching" not in rows
    assert "delete props[item.id]" not in rows  # issue #60: Scan Barcode and More Options keep the suggestion
    assert "'Show Details'" in rows and "'Match'" in rows
    flow = (STATIC / "js" / "recipeflow.js").read_text()
    assert "role: 'tab'" not in flow and "'Start From Foods'" in flow and "sendPhotos();  // reading starts" in flow
    view = (STATIC / "js" / "recipes.js").read_text()
    assert "'Save Serving Size'" not in view + (STATIC / "js" / "servingsize.js").read_text()
    assert "api.deleteGroup(g.group_id)" in view  # a one tap log is undone from the toast


def test_audit2_recipes_phase4b():
    """Audit 2 (phase 4b): one read at a time tied to the import screen, Logged toasts always with Undo, steps edited in place,
    no empty photo band, Cooked Weight on its own line, recipes found on Add as you type, and the light recipe list."""
    flow = (STATIC / "js" / "recipeflow.js").read_text()
    assert "readGate()" in flow and "gate.leave()" in flow and "role: 'alert'" not in flow
    assert flow.index("claudeOk ? noteBox : null") < flow.index("import-acts")  # the note sits above Read and Photos
    view = (STATIC / "js" / "recipes.js").read_text()
    assert "showPhotoPrompt(rec)) return;" not in view and "label: 'Add Photo'" in view
    assert "'Edit Steps'" not in view and "'Save Steps'" not in view and "'Add Step'" in view
    assert "{ key: 'size', label: 'Cooked Weight' }" not in view and "cooked-own-line" in view
    assert "parseAmount(" in view and "servingsBox.focus()" not in view
    app = (STATIC / "js" / "app.js").read_text()
    assert "matchesQuery(m.name, text)" in app and "!r.length && !recs.length && remote" in app and "api.mealList()" in app
    photo = (STATIC / "js" / "photo.js").read_text()
    assert "box.hidden = !p;" in photo and "Remove Photo to use the link" not in photo
    css = (STATIC / "style.css").read_text()
    assert ".ing-kcal" in css and ".steps-live" in css


def test_describe_is_in_the_shell_and_wired():
    sw = (STATIC / "sw.js").read_text()
    assert "'/js/describe.js'" in sw and (STATIC / "js" / "describe.js").is_file()
    app = (STATIC / "js" / "app.js").read_text()
    assert "describe: (root, p) => renderDescribe(root, p, ctx)" in app and "describeresult: (root, p) => renderDescribeResult" in app
    assert "go('describe', {})" in app  # the Describe tile on Add
    routes = (STATIC / "js" / "routes.js").read_text()
    assert "{ name: 'describe', path: ['add', 'describe'], tab: 'add' }" in routes
