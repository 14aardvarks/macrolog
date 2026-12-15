// Recipes tab: Add Recipe and the list of my recipes, plus one recipe's screen with Log and the edit tools. Matching is optional:
// a recipe with unmatched ingredients opens and logs like any other.
import { api } from './api.js';
import { toast } from './toast.js';
import { h, clear, field, message, show, select } from './dom.js';
import { MEALS, MEAL_LABELS, fmtNum, fmtAmount, servingText, pageOf, PAGE_SIZE, stepsCheck, amountMemo, parseAmount, SAVED_FILTER_LABELS, filterSavedItems,
  RECIPE_SORTS, RECIPE_SORT_LABELS, sortRecipes, sentence, RECIPE_OWNERS, RECIPE_OWNER_LABELS, recipeOwner, filterRecipeOwner, ownerText,
  ownerEmptyText, sharingInUse, recipeTagFilters } from './util.js';
import { recipeListSub, notCounted, notCountedText, tagsText, portionUnits, portionFraction, portionAmount, yieldText, cookedTag, cookedOf, logStart,
  portionInput, portionLine, recipeTotalsText } from './recipeimport.js';
import { servingSizeEditor } from './servingsize.js';
import { ingredientSection } from './ingrows.js';
import { sourceNode } from './recipeflow.js';
import { chips, deleteRecipe } from './saved.js';
import { stepsList } from './steps.js';
import { deletedHint, deletedTitle, daysLeftText, restoredText, purgedText, sortDeleted, withoutDeleted, PHOTO_REMOVED, FOREVER_LABEL, FOREVER_AGAIN, FOREVER_ARM_MS, foreverAria } from './trash.js';
import { loadPhotoConfig, photosOn, recipeImage, photoHero, photoChooser, choosePhoto } from './photo.js';
import { showPhotoPrompt } from './photoprompt.js';
import { cardChips, cardLabel, cardGridClass, cardMenuItems, menuLabel, loggedText, cardStatus, cardProgress, cardMacros } from './recipecards.js';
import { fillActions } from './recipebuild.js';
import { menuButton } from './menu.js';

// Steps edited in place (audit 2, screen P10): tap a step to edit it, Enter adds the next step below, leaving a step saves it ("Steps
// saved." with Undo). Up, Down and Remove sit under the step being edited. Add Step adds one at the end. An emptied step goes away.
function stepsSection(meal) {
  const list = h('ol', { class: 'steps-list steps-live' });
  const status = h('div', { 'aria-live': 'polite' });
  let busy = false;
  async function save(steps, focusAt) {
    const r = stepsCheck(steps);
    if (r.error) { show(status, message(r.error, 'error')); return false; }
    const before = meal.steps.slice();
    if (JSON.stringify(before) === JSON.stringify(r.steps)) { paint(focusAt); return true; }
    busy = true;
    try {
      meal.steps = (await api.patchMeal(meal.id, { steps: r.steps })).steps;
      show(status, null);
      toast('Steps saved.', { undo: async () => { meal.steps = (await api.patchMeal(meal.id, { steps: before })).steps; paint(); return 'Steps put back'; } });
      paint(focusAt);
      return true;
    } catch (e) { show(status, message(e.message, 'error')); return false; } finally { busy = false; }
  }
  // editAt: the step to open for editing; insert: a new empty step goes in at editAt first.
  function paint(focusAt, editAt, insert) {
    clear(list);
    const steps = editAt != null ? meal.steps.slice() : meal.steps;
    if (editAt != null && (insert || editAt >= steps.length)) steps.splice(editAt, 0, '');
    steps.forEach((text, i) => {
      if (i === editAt) { list.appendChild(editRow(steps, i)); return; }
      list.appendChild(h('li', { class: 'step-live' }, h('button', { class: 'step-btn', type: 'button', 'aria-label': 'Edit step ' + (i + 1) + ', ' + text,
        onclick: () => paint(null, i) }, text)));
    });
    if (!steps.length) list.appendChild(h('li', { class: 'sub step-none' }, 'No steps yet.'));
    const f = editAt != null ? list.querySelector('textarea') : focusAt != null ? list.querySelectorAll('.step-btn')[focusAt] : null;
    if (f) { f.focus(); if (f.setSelectionRange) f.setSelectionRange(f.value.length, f.value.length); }
  }
  function editRow(steps, i) {
    const area = h('textarea', { rows: '2', maxlength: '1000', autocomplete: 'off', class: 'step-text', 'aria-label': 'Step ' + (i + 1) });
    area.value = steps[i];
    let done = false;
    const commit = async (next) => {
      if (done || busy) return;
      done = true;
      const out = steps.slice();
      out[i] = area.value;
      const kept = out.filter((x) => String(x).trim());
      const at = kept.length ? Math.min(i, kept.length - 1) : null;
      const ok = await save(kept, next ? null : at);
      if (ok && next) paint(null, out.slice(0, i + 1).filter((x) => String(x).trim()).length, true);  // a new empty step right below
      else if (!ok) done = false;
    };
    const move = (dir) => async () => {
      const j = i + dir;
      if (j < 0 || j >= steps.length) return;
      const out = steps.slice();
      out[i] = area.value;
      [out[i], out[j]] = [out[j], out[i]];
      done = true;
      if (await save(out.filter((x) => String(x).trim()))) paint(null, j);
    };
    area.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); commit(true); }
      else if (e.key === 'Escape') { e.preventDefault(); done = true; paint(meal.steps.length ? Math.min(i, meal.steps.length - 1) : null); }
    });
    const li = h('li', { class: 'step-live editing' }, area,
      h('div', { class: 'row step-tools' },
        h('button', { class: 'btn small', type: 'button', 'aria-label': 'Move step ' + (i + 1) + ' up', disabled: i === 0, onclick: move(-1) }, 'Up'),
        h('button', { class: 'btn small', type: 'button', 'aria-label': 'Move step ' + (i + 1) + ' down', disabled: i >= steps.length - 1, onclick: move(1) }, 'Down'),
        h('button', { class: 'btn small ghost', type: 'button', 'aria-label': 'Remove step ' + (i + 1), onclick: () => { area.value = ''; commit(false); } }, 'Remove'),
        h('button', { class: 'btn small', type: 'button', onclick: () => commit(false) }, 'Done')));
    li.addEventListener('focusout', (e) => { if (!li.contains(e.relatedTarget)) setTimeout(() => { if (!li.contains(document.activeElement)) commit(false); }, 0); });
    return li;
  }
  const add = h('button', { class: 'btn', type: 'button', onclick: () => paint(null, meal.steps.length) }, 'Add Step');
  paint();
  return h('div', null, list, add, status);
}

// One recipe card, after openPantry's (v110): the photo or placeholder on top, then the title, a status pill with the per serving
// numbers, a thin bar of how much is matched with its line, and the tag chips. The whole card is one button that opens the recipe;
// the menu button sits at the bottom right. act(key, meal, card) runs a menu action.
function recipeCard(m, open, act) {
  const card = h('li', { class: 'rcard' });
  const chipList = cardChips(m).filter((c) => c.kind !== 'partial');  // the bar below says how much is matched
  const st = cardStatus(m);
  const pr = cardProgress(m);
  card.appendChild(h('button', { class: 'rcard-open', type: 'button', 'aria-label': cardLabel(m), onclick: () => open(m) },
    recipeImage(m, 'rcard-img'),
    h('span', { class: 'rcard-body' },
      h('span', { class: 'rcard-title' }, m.name),
      h('span', { class: 'rcard-meta' }, h('span', { class: 'pill pill-' + st.kind }, st.label), h('span', { class: 'rcard-sum' }, cardMacros(m))),
      pr.total ? h('span', { class: 'rcard-bar', 'aria-hidden': 'true' }, h('i', { style: 'width:' + pr.pct + '%' })) : null,
      pr.total ? h('small', { class: 'rcard-matched' }, pr.text) : null,
      // The bottom row: chips on the left, the menu button (outside this button) at the right edge.
      h('span', { class: 'rcard-chips' }, chipList.map((c) => h('span', { class: 'tag tag-' + c.kind }, c.label))))));
  card.appendChild(menuButton(card, cardMenuItems(m, photosOn()), menuLabel(m), (key) => act(key, m, card)));
  return card;
}

// The chosen meal filter and sort stay for the session (this module lives as long as the page); the search text does not.
// Audit 2 (list B6): the owner filter starts at All Recipes every visit, so shared recipes are never hidden behind Mine.
const listView = { meal: 'all', sort: 'recent', deletedOpen: false, owner: 'all' };

// "Logged 1 serving of Pancakes to Lunch" with Undo on the shared toast, after a one tap log (card menu) or Log on the recipe
// screen. Undo removes that recipe log (DELETE /api/entry-groups/{id}); again() repaints after it. A recipe with no photo may ask
// for one instead (once per recipe, decided by the server).
// Audit 2 (screen B2, list B4): every log ends with Undo. The once per recipe photo question rides on the same toast as Add Photo.
export function loggedToast(rec, logged, meal, again) {
  const g = logged && logged.group;
  if (!g) { if (logged && logged.photo_prompt) showPhotoPrompt(rec); return; }
  const photo = logged.photo_prompt && photosOn() ? { label: 'Add Photo', run: async (say) => {
    const saved = await choosePhoto({ id: rec.id, name: rec.name, photo: null }, 'meal', say, true);
    return saved ? 'Photo saved.' : '';
  } } : null;
  toast(loggedText(rec.name, g.amount, g.unit, meal), { undo: async () => {
    await api.deleteGroup(g.group_id);
    if (again) await again();
    return 'Removed the log of ' + rec.name;
  }, ...(photo ? { action: photo } : {}) });
}

// ctx: { go, back, defaultMeal(), display, saveDisplay(patch), repaint() }. Add Recipe opens the short name screen (v110, recipebuild.js).
// Phase 4 (audit P12): one Add Recipe button (the import screen, which also starts a recipe from foods), then search and two selects,
// Meal (only the tags in use) and Sort. The owner select (Mine, Shared With Me, All, the Display setting recipe_owner) only shows once
// someone shares a recipe.
export async function renderRecipes(root, ctx) {
  const [list, trash] = await Promise.all([api.mealList(), api.deletedMeals().catch(() => ({ meals: [] })), loadPhotoConfig()]);
  let all = list.meals;
  let owner = recipeOwner(listView.owner);
  const listBox = h('div');
  let shown = PAGE_SIZE;
  let query = '';
  const open = (m) => ctx.go('recipeview', { mealId: m.id });
  const status = h('div', { class: 'cards-status', 'aria-live': 'polite' });
  const menuBtn = (m) => { const b = listBox.querySelector('[data-id="' + m.id + '"] .card-menu-btn'); if (b) b.focus(); };
  // Menu actions. A failure shows above the list; Delete and a new photo repaint from fresh data.
  async function act(key, m, card) {
    show(status, null);
    try {
      if (key === 'log') {  // at once, with the remembered portion and today's meal; Undo takes it back
        const s = logStart(m);
        const meal = ctx.defaultMeal();
        const logged = await api.logMeal(m.id, { amount: s.amount, unit: s.unit, meal });
        m.log_start = { amount: s.amount, unit: s.unit };
        loggedToast(m, logged, meal, null);
        menuBtn(m);
      } else if (key === 'cooking') await ctx.go('cooking', { mealId: m.id });
      else if (key === 'duplicate') { const d = await api.duplicateMeal(m.id); await ctx.go('recipeview', { mealId: d.id }); }
      else if (key === 'match') await ctx.go('recipeview', { mealId: m.id, focus: 'ingredients' });
      else if (key === 'delete') {  // audit 2 (list B5): only that card goes, the list keeps its place; Undo puts it back where it was
        const at = all.indexOf(m);
        const next = card.nextElementSibling || card.previousElementSibling;
        if (!(await deleteRecipe(m, async () => {
          if (!all.includes(m)) all.splice(Math.min(at, all.length), 0, m);
          paintFilters();
          paint();
          menuBtn(m);
        }))) { card.querySelector('.card-menu-btn').focus(); return; }
        all = all.filter((x) => x !== m);
        card.remove();
        const b = next && next.querySelector('.card-menu-btn');
        if (b) b.focus(); else q.focus();
        if (!all.length) paint();
      }
      else if (key === 'photo') {
        const text = await photoChooser(m, (t) => show(status, message(t)), () => paint());
        if (text) { show(status, null); if (text !== PHOTO_REMOVED) toast(text); paint(); }
        menuBtn(m);
      }
    } catch (e) { show(status, message(e.message, 'error')); }
  }
  const row = (m) => { const c = recipeCard(m, open, act); c.setAttribute('data-id', String(m.id)); return c; };
  const grid = (items) => h('ul', { class: cardGridClass(photosOn()) }, items.map(row));
  const q = h('input', { type: 'search', placeholder: 'Search recipes', 'aria-label': 'Search recipes', autocomplete: 'off', enterkeyhint: 'search' });
  const mealSel = h('select', { class: 'recipe-meal', 'aria-label': 'Meal filter' });
  const sortSel = select(RECIPE_SORTS.map((k) => ({ value: k, label: RECIPE_SORT_LABELS[k] })), listView.sort, { class: 'recipe-sort', 'aria-label': 'Sort recipes' });
  const ownerSel = select(RECIPE_OWNERS.map((k) => ({ value: k, label: k === 'all' ? 'All Recipes' : RECIPE_OWNER_LABELS[k] })), owner, { class: 'recipe-owner', 'aria-label': 'Owner filter' });
  const sharing = () => sharingInUse(all);
  const curOwner = () => (sharing() ? owner : 'all');  // nothing shared: every recipe I can see, which is all mine
  function paintFilters() {
    const tags = recipeTagFilters(filterRecipeOwner(all, curOwner()));
    if (!tags.includes(listView.meal)) listView.meal = 'all';
    clear(mealSel).append(...tags.map((m) => h('option', { value: m, selected: m === listView.meal }, m === 'all' ? 'All Meals' : SAVED_FILTER_LABELS[m])));
    mealSel.value = listView.meal;
    mealSel.hidden = !tags.length;
    ownerSel.hidden = !sharing();
  }
  mealSel.addEventListener('change', () => { listView.meal = mealSel.value; shown = PAGE_SIZE; paint(); });
  sortSel.addEventListener('change', () => { listView.sort = sortSel.value; shown = PAGE_SIZE; paint(); });
  ownerSel.addEventListener('change', () => { owner = ownerSel.value; listView.owner = owner; shown = PAGE_SIZE; paintFilters(); paint(); });
  q.addEventListener('input', () => { query = q.value; shown = PAGE_SIZE; paint(); });
  function paint() {
    clear(listBox);
    const mine = filterRecipeOwner(all, curOwner());
    if (!mine.length) { listBox.appendChild(message(ownerEmptyText(curOwner()))); return; }
    const items = sortRecipes(filterSavedItems(mine, query, listView.meal, (r) => r.name), listView.sort);
    if (!items.length) { listBox.appendChild(h('p', { class: 'sub', role: 'status' }, sentence('No recipes match your search'))); return; }
    const page = pageOf(items, shown);
    listBox.appendChild(grid(page.items));
    const more = page.more;
    if (more) listBox.appendChild(h('button', { class: 'btn show-more', type: 'button', onclick: () => { shown += PAGE_SIZE; paint(); } }, 'Show More'));
  }
  paintFilters();
  paint();
  const deleted = recentlyDeleted(trash, async () => { all = (await api.mealList()).meals; paintFilters(); paint(); });
  root.appendChild(h('section', { class: 'screen recipes wide' }, h('h1', null, 'Recipes'),
    h('div', { class: 'row wrap recipes-actions' },
      h('button', { class: 'btn primary', type: 'button', onclick: () => ctx.go('recipenew', {}) }, 'Add Recipe')),
    h('div', { class: 'saved-filter', role: 'search' }, q, h('div', { class: 'row recipe-selects' }, mealSel, sortSel, ownerSel)),
    status, listBox, deleted));
}

// Recently Deleted at the bottom of the Recipes tab: my deleted recipes, newest first, with days left, Restore and Delete
// Forever (asks first). A collapsible section shown only when something is there. restored() repaints the recipe list.
function recentlyDeleted(trash, restored) {
  let items = sortDeleted(trash.meals);
  const days = trash.purge_days;
  const status = h('div', { 'aria-live': 'polite' });
  const listEl = h('ul', { class: 'list deleted-list' });
  const summary = h('summary', null, '');
  const box = h('details', { class: 'more recently-deleted', id: 'recently-deleted' }, summary,
    h('p', { class: 'sub' }, deletedHint(days)), listEl, status);
  box.open = listView.deletedOpen;
  box.addEventListener('toggle', () => { listView.deletedOpen = box.open; });
  const wrap = h('div', null, box);
  // After a row leaves, focus goes to the same place in the list, else the summary, else main.
  function refocus(index) {
    const btns = listEl.querySelectorAll('.deleted-restore');
    const next = btns[Math.min(index, btns.length - 1)];
    if (next) next.focus(); else if (!box.hidden) summary.focus(); else document.getElementById('main').focus({ preventScroll: true });
  }
  function drop(id) {
    const index = items.findIndex((m) => m.id === id);
    items = withoutDeleted(items, id);
    paintList();
    refocus(index);
  }
  const row = (m) => {
    const restore = h('button', { class: 'btn deleted-restore', type: 'button', 'aria-label': 'Restore ' + m.name, onclick: async () => {
      restore.disabled = true;
      try {
        await api.restoreMeal(m.id);
        show(status, null);
        toast(restoredText(m.name));
        await restored();
        drop(m.id);
      } catch (e) { restore.disabled = false; show(status, message(e.message, 'error')); }
    } }, 'Restore');
    // The one guarded action: a two step inline button (v86). The first tap arms it for FOREVER_ARM_MS, the second deletes.
    let armed = null;
    const disarm = () => { if (armed) clearTimeout(armed); armed = null; forever.textContent = FOREVER_LABEL; forever.classList.remove('armed'); forever.setAttribute('aria-label', foreverAria(m.name, false)); };
    const forever = h('button', { class: 'btn danger-text', type: 'button', 'aria-label': foreverAria(m.name, false), onclick: async () => {
      if (!armed) {
        armed = setTimeout(disarm, FOREVER_ARM_MS);
        forever.textContent = FOREVER_AGAIN;
        forever.classList.add('armed');
        forever.setAttribute('aria-label', foreverAria(m.name, true));
        return;
      }
      disarm();
      forever.disabled = true;
      try {
        await api.purgeMeal(m.id);
        show(status, null);
        toast(purgedText(m.name));
        drop(m.id);
      } catch (e) { forever.disabled = false; show(status, message(e.message, 'error')); }
    } }, FOREVER_LABEL);
    return h('li', { class: 'item deleted-item' },
      h('div', { class: 'item-main' }, h('span', { class: 'item-title' }, m.name),
        h('span', { class: 'item-sub' }, daysLeftText(m.days_left) + ' · ' + recipeListSub(m, fmtNum(m.kcal, 0)))),
      h('div', { class: 'row deleted-actions' }, restore, forever));
  };
  function paintList() {
    summary.textContent = deletedTitle(items.length);
    clear(listEl);
    items.forEach((m) => listEl.appendChild(row(m)));
    box.hidden = !items.length;
  }
  paintList();
  return wrap;
}

// params: { mealId, saved? (just saved by Import: the Ingredients in view), focus? ('log' or 'ingredients') }.
// Phase 4 (audit P10), top to bottom: the photo, the name (tap to rename), "4 servings" (edit in place, saved on change) with the per
// serving line, Log (amount and unit, then Meal, Log and Cooking), the ingredients matched in place (js/ingrows.js) and Steps. One More
// menu in the top bar holds Share With Other Users, Meal Tags, Cooked Weight, Duplicate and Delete Recipe.
// The checklist with Adjust is only for logging a recipe from Add.
export async function renderRecipeView(root, params, ctx) {
  const [meal, st] = await Promise.all([api.meal(params.mealId), api.aiStatus().catch(() => ({ enabled: false })), loadPhotoConfig()]);
  const edit = meal.can_edit !== false;  // the owner, or an admin for a shared recipe; the server checks every write again
  const status = h('div', { 'aria-live': 'polite' });
  const mealSel = select([{ value: 'none', label: MEAL_LABELS.none }, ...MEALS.map((m) => ({ value: m, label: MEAL_LABELS[m] }))],
    ctx.defaultMeal(), { 'aria-label': 'Meal' });
  // Logging starts where the server says: my last log of this recipe, else 1 serving.
  const start = logStart(meal);
  const memo = amountMemo(start.amount, start.unit);
  const amount = field('Amount', { inputmode: 'text', autocomplete: 'off', value: memo.shown(), 'aria-describedby': 'portion-line' });
  let units = portionUnits(meal);
  const unitSel = select(units.map((u) => ({ value: u.unit, label: u.label })), start.unit, { 'aria-label': 'Amount unit' });
  let lastUnit = start.unit;
  // Audit 2 (screen P5): the Amount box reads "50%", "68 g" or "1/2"; a unit typed after the number picks it in Of the recipe.
  const readBox = () => {
    const pi = portionInput(amount.input.value, units);
    if (pi && pi.unit) return { amount: pi.amount, unit: pi.unit };
    const v = memo.read(amount.input.value);
    return { amount: typeof v === 'number' ? v : pi ? pi.amount : v, unit: unitSel.value };
  };
  // Audit 2 (screen P4): what the portion is worth before Log, live: "68 g of about 600 g · 171 kcal, 26 g carbs, 6 g protein, 5 g fat".
  const portionText = h('span', { id: 'portion-line' });
  const portion = h('p', { class: 'cooked-line portion-line', 'aria-live': 'polite' }, portionText);  // Cooked weight has its own line and tag
  function paintGrams() {
    const r = readBox();
    if (r.unit !== unitSel.value) { unitSel.value = r.unit; lastUnit = r.unit; }
    portionText.textContent = portionLine(meal, r.amount, r.unit, (v) => fmtNum(v, 0));
    portion.hidden = !portionText.textContent;
  }
  amount.input.addEventListener('input', paintGrams);

  // The header line: "[4] servings · 1512 kcal in all · 378 per serving", then the yield and tags. The servings box saves on change.
  const servingsMemo = amountMemo();
  const servingsBox = h('input', { type: 'text', class: 'servings-in', inputmode: 'decimal', autocomplete: 'off', size: '3', 'aria-label': 'Servings',
    value: servingsMemo.keep(meal.servings, fmtAmount(meal.servings)) });
  const servingsWord = h('span');
  const headRest = h('span');
  const paintHeadLine = () => {
    servingsWord.textContent = recipeTotalsText(meal, (v) => fmtNum(v, 0));
    const volume = meal.yield && !['g', 'kg', 'oz', 'lb'].includes(meal.yield.unit);  // a weight shows on the Cooked weight line
    headRest.textContent = (volume ? ' · ' + yieldText(meal.yield) + ' in all' : '') + ((meal.meals || []).length ? ' · ' + tagsText(meal.meals) : '');
  };
  const headStatus = h('div', { 'aria-live': 'polite' });
  // Audit 2 (screen B3, B5): "1 1/2" and "2,5" work like every other amount box; a bad value goes back to the saved number without
  // pulling focus back; Log, Cooking and the More actions wait for a save still on its way.
  let pending = Promise.resolve();
  servingsBox.addEventListener('change', () => {
    const v = servingsMemo.read(servingsBox.value);
    const n = typeof v === 'number' ? v : parseAmount(String(v).replace(',', '.'));
    if (n == null || !(n > 0) || n > 1000) {
      servingsBox.value = servingsMemo.keep(meal.servings, fmtAmount(meal.servings));
      show(headStatus, message('Servings must be a number above zero, so it stays at ' + fmtAmount(meal.servings) + '.', 'error'));
      return;
    }
    if (Math.abs(n - meal.servings) < 1e-9) { show(headStatus, null); return; }
    pending = (async () => {
      try {
        sizeSaved(await api.patchMeal(meal.id, { servings: n }));
        servingsBox.value = servingsMemo.keep(meal.servings, fmtAmount(meal.servings));
        show(headStatus, null);
        toast('Servings saved.');
      } catch (e) { show(headStatus, message(e.message, 'error')); }
    })();
  });
  servingsBox.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); servingsBox.blur(); } });
  const settled = async () => { if (document.activeElement === servingsBox) servingsBox.blur(); await pending; };
  const sub = h('p', { class: 'sub recipe-head-line' },
    edit ? servingsBox : h('span', null, servingText(meal.servings)), servingsWord, headRest);
  paintHeadLine();
  const uncounted = h('p', { class: 'sub not-counted' });
  const paintUncounted = () => {
    const n = notCounted(meal);
    uncounted.textContent = n ? notCountedText(n) + ' ' + sentence('Only matched ingredients count') : '';
    uncounted.hidden = !n;
  };
  paintUncounted();
  let size = null;  // the Cooked Weight editor, made below once the ingredients are
  // After a servings, cooked weight or ingredient change: the units, the header and the portion line follow, without a repaint.
  function sizeSaved(m) {
    Object.assign(meal, m);
    units = portionUnits(meal);
    const keep = units.some((u) => u.unit === unitSel.value) ? unitSel.value : 'serving';
    if (keep !== unitSel.value) amount.input.value = memo.set(1, 'serving');
    clear(unitSel);
    units.forEach((u) => unitSel.appendChild(h('option', { value: u.unit, selected: u.unit === keep }, u.label)));
    unitSel.value = keep;
    lastUnit = keep;
    paintHeadLine();
    paintGrams();
    paintCooked();
    if (size && m !== size.meal) size.update(meal);  // the estimate in Cooked Weight follows the ingredients
  }
  unitSel.addEventListener('change', () => {  // keep the same share of the recipe in the new unit when the amount reads
    const r = readBox();
    const from = portionFraction(meal, r.amount, r.unit === unitSel.value ? r.unit : lastUnit);
    if (!from.error) amount.input.value = memo.set(portionAmount(meal, from.fraction, unitSel.value), unitSel.value);
    lastUnit = unitSel.value;
    paintGrams();
  });
  const chosenMeal = () => (mealSel.value === 'none' ? null : mealSel.value);
  const logBtn = h('button', { class: 'btn primary', type: 'button', onclick: async () => {
    await settled();
    const b = readBox();
    const r = portionFraction(meal, b.amount, b.unit);
    if (r.error) { show(status, message(r.error, 'error')); return; }
    logBtn.disabled = true;
    try {
      const m = chosenMeal();
      const logged = await api.logMeal(meal.id, { amount: r.amount, unit: b.unit, meal: m });
      await ctx.go('today', {}, true);
      loggedToast(meal, logged, m, () => ctx.repaint());
    } catch (e) {
      logBtn.disabled = false;
      show(status, message(e.message, 'error'));
    }
  } }, 'Log');
  async function duplicate() {
    try {
      await settled();
      const d = await api.duplicateMeal(meal.id);
      await ctx.go('recipeview', { mealId: d.id }, true);
      toast('Copied. This is your private copy.');
    } catch (e) { show(toolStatus, message(e.message, 'error')); }
  }
  async function removeRecipe() {  // at once with Undo (the recipe also waits 30 days in Recently Deleted); back to the Recipes tab
    try { if (await deleteRecipe(meal, () => ctx.repaint())) await ctx.back(); } catch (e) { show(toolStatus, message(e.message, 'error')); }
  }
  // Each match, skip or removal changes the totals: the header, the not counted note and the portions follow at once.
  const focusRow = ctx.flow.takeFocus();
  const ings = ingredientSection(meal, ctx, { st, edit, onMeal: (m) => { sizeSaved(m); paintUncounted(); } });
  // Audit 2 (screen P6): Cooked Weight on its own line, "Cooked weight about 600 g, Estimated", one tap opens its editor in place.
  const cookedBox = h('div', { class: 'cooked-edit', hidden: true });
  const cookedBtn = h('button', { class: 'link-btn cooked-open', type: 'button', 'aria-expanded': 'false', 'aria-controls': 'cooked-edit',
    onclick: () => { const open = cookedBox.hidden; cookedBox.hidden = !open; cookedBtn.setAttribute('aria-expanded', open ? 'true' : 'false'); if (open) { const i = cookedBox.querySelector('input'); if (i) i.focus(); } } });
  cookedBox.id = 'cooked-edit';
  const cookedLineEl = h('p', { class: 'sub cooked-own-line' }, cookedBtn);
  function paintCooked() {
    const c = cookedOf(meal);
    cookedBtn.textContent = c.grams ? 'Cooked weight ' + (c.set ? '' : 'about ') + fmtNum(c.grams, c.set ? 1 : 0) + ' g, ' + cookedTag(meal) : 'Set the cooked weight';
    cookedLineEl.hidden = !edit && !c.grams;
    if (!edit) cookedBtn.disabled = true;
  }
  size = edit ? servingSizeEditor(meal, { onSaved: (m) => { size.meal = m; sizeSaved(m); } }) : null;
  if (size) cookedBox.appendChild(size.el);
  paintGrams();
  paintCooked();
  const owned = ownerText(meal);

  // ---------- More: Photo, Share, Meal Tags, Duplicate, Delete Recipe ----------
  const toolBox = h('div', { class: 'recipe-tool' });
  const toolStatus = h('div', { 'aria-live': 'polite' });
  let tool = null;
  const moreWrap = h('div', { class: 'recipe-more' });
  const moreFocus = () => { const b = moreWrap.querySelector('button'); if (b) b.focus(); };
  function openTool(key) {
    tool = tool === key ? null : key;
    if (!tool) { show(toolBox, null); return; }
    const done = h('button', { class: 'btn small ghost', type: 'button', onclick: () => { tool = null; show(toolBox, null); moreFocus(); } }, 'Done');
    const tagStatus = h('div', { 'aria-live': 'polite' });
    const body = [h('h2', { id: 'tool-head', tabindex: '-1' }, 'Meal Tags'),
      chips(meal.meals, async (m) => { await api.patchMeal(meal.id, { meals: m }); meal.meals = m; paintHeadLine(); }, tagStatus), tagStatus];
    show(toolBox, h('div', { class: 'sheet' }, body, h('div', { class: 'row wrap' }, done)));
    const head = toolBox.querySelector('#tool-head');
    if (head) head.focus();
  }
  async function toggleShare() {
    try {
      meal.shared = (await api.patchMeal(meal.id, { shared: !meal.shared })).shared;
      toast(meal.shared ? 'Shared with other users. They can see, log and duplicate it.' : meal.mine === false ? 'Private. Only the owner can see it now.' : 'Private. Only you can see it.');
      paintMore();
      moreFocus();  // audit 2 (screen B8): focus stays on More, not the page
    } catch (e) { show(toolStatus, message(e.message, 'error')); }
  }
  let hero = null;
  async function photoTool() {
    try {
      const text = await photoChooser(meal, (t) => show(toolStatus, message(t)), () => { if (hero) hero.repaint(); paintMore(); });
      if (text) { show(toolStatus, null); if (text !== PHOTO_REMOVED) toast(text); if (hero) hero.repaint(); paintMore(); }
    } catch (e) { show(toolStatus, message(e.message, 'error')); }
    moreFocus();
  }
  function paintMore() {
    if (!edit) return;  // someone else's recipe: Make It Yours below has Duplicate
    const hasPhoto = !!(meal.photo || meal.photo_url);
    const items = [
      ...(hasPhoto ? [] : [{ key: 'photo', label: 'Add Photo' }]),  // with a photo, its own menu sits on the photo
      { key: 'share', label: (meal.shared ? '✓ ' : '') + 'Share With Other Users' },
      { key: 'tags', label: 'Meal Tags' },
      { key: 'duplicate', label: 'Duplicate' },
      { key: 'delete', label: 'Delete Recipe', danger: true },
    ];
    show(moreWrap, menuButton(moreWrap, items, 'More for ' + meal.name, (k) => {
      show(toolStatus, null);
      if (k === 'share') toggleShare();
      else if (k === 'photo') photoTool();
      else if (k === 'tags') openTool(k);
      else if (k === 'duplicate') duplicate();
      else if (k === 'delete') removeRecipe();
    }, { btnClass: 'btn more-btn', wrapClass: 'card-menu-wrap recipe-more-menu', face: 'More', title: 'More' }));
  }
  paintMore();

  // ---------- the name: tap to rename in place ----------
  const title = h('h1', { class: 'recipe-title' });
  function paintTitle(focus) {
    if (!edit) { title.textContent = meal.name; return; }
    const b = h('button', { class: 'title-btn', type: 'button', 'aria-label': 'Rename ' + meal.name, onclick: renameMode }, meal.name);
    show(title, b);
    if (focus) b.focus();
  }
  function renameMode() {
    const input = h('input', { type: 'text', class: 'title-in', value: meal.name, autocomplete: 'off', maxlength: '200', 'aria-label': 'Recipe name' });
    let done = false;
    const finish = async (save) => {
      if (done) return;
      done = true;
      const v = input.value.trim();
      if (save && v && v !== meal.name) {
        try { meal.name = (await api.patchMeal(meal.id, { name: v })).name; paintMore(); } catch (e) { show(toolStatus, message(e.message, 'error')); }
      }
      paintTitle(true);
    };
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); finish(true); } else if (e.key === 'Escape') { e.preventDefault(); finish(false); }
    });
    input.addEventListener('blur', () => finish(true));
    show(title, input);
    input.focus();
    input.select();
  }
  paintTitle(false);

  root.appendChild(h('section', { class: 'screen recipe-view' },
    h('div', { class: 'bar' }, h('button', { class: 'btn ghost', type: 'button', onclick: ctx.back }, 'Back'), moreWrap),
    (hero = photoHero(meal, edit)),
    title,
    owned ? h('p', { class: 'owner-line' }, owned) : null,
    sub, headStatus, sourceNode(meal.source_url),
    toolStatus, toolBox,
    h('h2', { id: 'log-head', class: 'visually-hidden' }, 'Log'),
    h('div', { class: 'grid2 recipe-log' }, amount, h('label', { class: 'field' }, h('span', null, 'Of the recipe'), unitSel)),
    portion,
    cookedLineEl, cookedBox,
    uncounted,
    status,
    h('div', { class: 'row recipe-log-row' }, mealSel, logBtn, h('button', { class: 'btn', type: 'button', onclick: async () => { await settled(); ctx.go('cooking', { mealId: meal.id }); } }, 'Cooking')),
    edit ? fillActions(meal, ctx) : null,  // v110: Add Ingredients (Quick Scan, typed lines, Read a Recipe) and the one at a time review
    ings.el,
    edit ? h('div', null, h('h2', null, 'Steps'), stepsSection(meal)) : viewOnly()));
  if (params.saved || params.focus === 'ingredients' || focusRow != null) {  // after an import, from Saved, or back from the food finder
    root.addEventListener('mounted', () => setTimeout(() => {
      if (focusRow != null) { ings.focus(focusRow); return; }
      const head = root.querySelector('#ing-head');
      if (head && head.scrollIntoView) head.scrollIntoView({ block: 'start' });
    }, 0), { once: true });
  }
  if (params.focus === 'log') {  // an older link: the amount ready, once the screen shows
    root.addEventListener('mounted', () => setTimeout(() => {
      const head = root.querySelector('.recipe-log');
      if (head && head.scrollIntoView) head.scrollIntoView({ block: 'center' });
      amount.input.focus({ preventScroll: true });
    }, 0), { once: true });
  }

  // Someone else's shared recipe: steps to read and Duplicate to make my own private copy.
  function viewOnly() {
    const dupBtn = h('button', { class: 'btn', type: 'button', onclick: async () => { dupBtn.disabled = true; await duplicate(); dupBtn.disabled = false; } }, 'Duplicate');
    return h('div', null,
      meal.steps.length ? h('h2', null, 'Steps') : null,
      meal.steps.length ? stepsList(meal.steps) : null,
      h('h2', null, 'Make It Yours'),
      h('p', { class: 'sub' }, sentence('Only the owner can change this recipe. Duplicate makes a private copy you can edit')),
      h('div', { class: 'row wrap' }, dupBtn));
  }
}
