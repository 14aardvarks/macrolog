// Recipes tab: Add Recipe and the list of my recipes, plus one recipe's screen with Log and the edit tools. Matching is optional:
// a recipe with unmatched ingredients opens and logs like any other.
import { api } from './api.js';
import { toast } from './toast.js';
import { h, clear, field, message, show, select } from './dom.js';
import { MEALS, MEAL_LABELS, fmtNum, fmtAmount, servingText, pageOf, PAGE_SIZE, stepsCheck, amountMemo, SAVED_FILTER_LABELS, filterSavedItems,
  RECIPE_SORTS, RECIPE_SORT_LABELS, sortRecipes, sentence, RECIPE_OWNERS, RECIPE_OWNER_LABELS, recipeOwner, filterRecipeOwner, ownerText,
  ownerEmptyText, sharingInUse, recipeTagFilters } from './util.js';
import { recipeListSub, notCounted, notCountedText, perServingText, tagsText, portionUnits, portionFraction, portionAmount, yieldText, cookedLine, cookedTag, logStart } from './recipeimport.js';
import { servingSizeEditor } from './servingsize.js';
import { ingredientSection } from './ingrows.js';
import { sourceNode } from './recipeflow.js';
import { chips, deleteRecipe } from './saved.js';
import { stepsList, stepsEditor } from './steps.js';
import { deletedHint, deletedTitle, daysLeftText, restoredText, purgedText, sortDeleted, withoutDeleted, PHOTO_REMOVED, FOREVER_LABEL, FOREVER_AGAIN, FOREVER_ARM_MS, foreverAria } from './trash.js';
import { loadPhotoConfig, photosOn, recipeImage, photoHero, photoChooser } from './photo.js';
import { showPhotoPrompt } from './photoprompt.js';
import { summaryParts, cardChips, cardLabel, cardGridClass, cardMenuItems, menuLabel, loggedText } from './recipecards.js';
import { menuButton } from './menu.js';

// Steps with Edit Steps: the editor works on a copy, Save Steps sends it (PATCH steps), Cancel drops it.
function stepsSection(meal) {
  const box = h('div');
  const status = h('div', { 'aria-live': 'polite' });
  function view(focusEdit) {
    const edit = h('button', { class: 'btn', type: 'button', onclick: editMode }, meal.steps.length ? 'Edit Steps' : 'Add Steps');
    show(box, h('div', null, stepsList(meal.steps), edit));
    if (focusEdit) edit.focus();
  }
  function editMode() {
    const draft = { steps: meal.steps.slice() };
    if (!draft.steps.length) draft.steps.push('');
    const save = h('button', { class: 'btn primary', type: 'button', onclick: async () => {
      const r = stepsCheck(draft.steps);
      if (r.error) { show(status, message(r.error, 'error')); return; }
      save.disabled = true;
      try { meal.steps = (await api.patchMeal(meal.id, { steps: r.steps })).steps; show(status, null); toast('Steps saved.'); view(true); } catch (e) {
        save.disabled = false;
        show(status, message(e.message, 'error'));
      }
    } }, 'Save Steps');
    show(box, h('div', null, stepsEditor(draft), h('div', { class: 'row wrap' }, save,
      h('button', { class: 'btn ghost', type: 'button', onclick: () => { show(status, null); view(true); } }, 'Cancel'))));
    const first = box.querySelector('textarea');
    if (first) first.focus();
  }
  view(false);
  return h('div', null, box, status);
}

// One recipe card: the photo or placeholder on the left, the title, the summary and the chips on the right, the whole card
// one button that opens the recipe, and the menu button at the bottom right. act(key, meal, card) runs a menu action.
function recipeCard(m, open, act) {
  const card = h('li', { class: 'rcard' });
  const chipList = cardChips(m);
  card.appendChild(h('button', { class: 'rcard-open', type: 'button', 'aria-label': cardLabel(m), onclick: () => open(m) },
    recipeImage(m, 'rcard-img'),
    h('span', { class: 'rcard-body' },
      h('span', { class: 'rcard-title' }, m.name),
      h('span', { class: 'rcard-sum' }, summaryParts(m).flatMap((t, i) => [i ? ' · ' : null, h('span', { class: 'nowrap' }, t)])),
      // The bottom row: chips on the left, the menu button (outside this button) at the right edge.
      h('span', { class: 'rcard-chips' }, chipList.map((c) => h('span', { class: 'tag tag-' + c.kind }, c.label))))));
  card.appendChild(menuButton(card, cardMenuItems(m, photosOn()), menuLabel(m), (key) => act(key, m, card)));
  return card;
}

// The chosen meal filter and sort stay for the session (this module lives as long as the page); the search text does not.
const listView = { meal: 'all', sort: 'recent', deletedOpen: false };

// "Logged 1 serving of Pancakes to Lunch" with Undo on the shared toast, after a one tap log (card menu) or Log on the recipe
// screen. Undo removes that recipe log (DELETE /api/entry-groups/{id}); again() repaints after it. A recipe with no photo may ask
// for one instead (once per recipe, decided by the server).
export function loggedToast(rec, logged, meal, again) {
  if (logged && logged.photo_prompt && showPhotoPrompt(rec)) return;
  const g = logged && logged.group;
  if (!g) return;
  toast(loggedText(rec.name, g.amount, g.unit, meal), { undo: async () => {
    await api.deleteGroup(g.group_id);
    if (again) await again();
    return 'Removed the log of ' + rec.name;
  } });
}

// ctx: { go, back, importRecipe(), defaultMeal(), display, saveDisplay(patch), repaint() }
// Phase 4 (audit P12): one Add Recipe button (the import screen, which also starts a recipe from foods), then search and two selects,
// Meal (only the tags in use) and Sort. The owner select (Mine, Shared With Me, All, the Display setting recipe_owner) only shows once
// someone shares a recipe.
export async function renderRecipes(root, ctx) {
  const [list, trash] = await Promise.all([api.meals('all'), api.deletedMeals().catch(() => ({ meals: [] })), loadPhotoConfig()]);
  let all = list.meals;
  let owner = recipeOwner(ctx.display && ctx.display.recipe_owner);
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
      else if (key === 'delete') { if (await deleteRecipe(m, () => ctx.repaint())) await ctx.repaint(); else card.querySelector('.card-menu-btn').focus(); }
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
  ownerSel.addEventListener('change', () => {
    owner = ownerSel.value; shown = PAGE_SIZE; paintFilters(); paint();
    if (ctx.saveDisplay) ctx.saveDisplay({ recipe_owner: owner }).catch(() => {});
  });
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
  const deleted = recentlyDeleted(trash, async () => { all = (await api.meals('all')).meals; paintFilters(); paint(); });
  root.appendChild(h('section', { class: 'screen recipes wide' }, h('h1', null, 'Recipes'),
    h('div', { class: 'row wrap recipes-actions' },
      h('button', { class: 'btn primary', type: 'button', onclick: ctx.importRecipe }, 'Add Recipe')),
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
  // Logging starts where the server says (issue #77): the last log of this recipe, else grams, else 1 serving.
  const start = logStart(meal);
  const memo = amountMemo(start.amount, start.unit);
  const amount = field('Amount', { inputmode: 'decimal', autocomplete: 'off', value: memo.shown() });
  let units = portionUnits(meal);
  const unitSel = select(units.map((u) => ({ value: u.unit, label: u.label })), start.unit, { 'aria-label': 'Amount unit' });
  let lastUnit = start.unit;
  // "68 g of about 600 g" with the Estimated or You Set It tag: what logging by weight divides by.
  const gramsText = h('span', { class: 'sub' });
  const gramsTag = h('span', { class: 'cooked-tag' });
  const gramsLine = h('p', { class: 'cooked-line', 'aria-live': 'polite' }, gramsText, gramsTag);
  function paintGrams() {
    const v = memo.value(amount.input.value);
    const text = cookedLine(meal, v, unitSel.value);
    gramsText.textContent = text;
    gramsTag.textContent = cookedTag(meal);
    gramsTag.classList.toggle('cooked-set', !!(meal.cooked && meal.cooked.set));
    gramsLine.hidden = !text;
  }
  amount.input.addEventListener('input', paintGrams);

  // The header line: "[4] servings, 2 cup in all · Breakfast" (tags only when there are some). The servings box saves on change (no Save button).
  const servingsMemo = amountMemo();
  const servingsBox = h('input', { type: 'text', class: 'servings-in', inputmode: 'decimal', autocomplete: 'off', size: '3', 'aria-label': 'Servings',
    value: servingsMemo.keep(meal.servings, fmtAmount(meal.servings)) });
  const servingsWord = h('span');
  const headRest = h('span');
  const paintHeadLine = () => {
    servingsWord.textContent = meal.servings === 1 ? ' serving' : ' servings';
    headRest.textContent = (meal.yield ? ', ' + yieldText(meal.yield) + ' in all' : '') + ((meal.meals || []).length ? ' · ' + tagsText(meal.meals) : '');
  };
  const headStatus = h('div', { 'aria-live': 'polite' });
  servingsBox.addEventListener('change', async () => {
    const v = servingsMemo.read(servingsBox.value);
    const n = typeof v === 'number' ? v : Number(String(v).trim());
    if (!(n > 0) || n > 1000) { show(headStatus, message('Servings must be a number above zero.', 'error')); servingsBox.focus(); return; }
    if (Math.abs(n - meal.servings) < 1e-9) { show(headStatus, null); return; }
    try {
      sizeSaved(await api.patchMeal(meal.id, { servings: n }));
      servingsBox.value = servingsMemo.keep(meal.servings, fmtAmount(meal.servings));
      show(headStatus, null);
      toast('Servings saved.');
    } catch (e) { show(headStatus, message(e.message, 'error')); }
  });
  servingsBox.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); servingsBox.blur(); } });
  const sub = h('p', { class: 'sub recipe-head-line' },
    edit ? servingsBox : h('span', null, servingText(meal.servings)), servingsWord, headRest);
  paintHeadLine();
  const perText = () => 'Each serving ' + perServingText(meal, (v) => fmtNum(v, 0)) + '.' + (meal.complete ? '' : ' ' + sentence('Only matched ingredients count'));
  const per = h('p', { class: 'sub per-line', 'aria-live': 'polite' }, perText());
  const uncounted = h('p', { class: 'sub not-counted' });
  const paintUncounted = () => { uncounted.textContent = notCounted(meal) ? notCountedText(notCounted(meal)) : ''; uncounted.hidden = !notCounted(meal); };
  paintUncounted();
  let size = null;  // the Cooked Weight editor, made below once the ingredients are
  // After a servings, cooked weight or ingredient change: the units, the header and the per serving line follow, without a repaint.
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
    per.textContent = perText();
    paintGrams();
    if (size && m !== size.meal) size.update(meal);  // the estimate in Cooked Weight follows the ingredients
  }
  unitSel.addEventListener('change', () => {  // keep the same share of the recipe in the new unit when the amount reads
    const from = portionFraction(meal, memo.read(amount.input.value), lastUnit);
    if (!from.error) amount.input.value = memo.set(portionAmount(meal, from.fraction, unitSel.value), unitSel.value);
    lastUnit = unitSel.value;
    paintGrams();
  });
  const chosenMeal = () => (mealSel.value === 'none' ? null : mealSel.value);
  const logBtn = h('button', { class: 'btn primary', type: 'button', onclick: async () => {
    const r = portionFraction(meal, memo.read(amount.input.value), unitSel.value);
    if (r.error) { show(status, message(r.error, 'error')); return; }
    logBtn.disabled = true;
    try {
      const m = chosenMeal();
      const logged = await api.logMeal(meal.id, { amount: r.amount, unit: unitSel.value, meal: m });
      await ctx.go('today', {}, true);
      loggedToast(meal, logged, m, () => ctx.repaint());
    } catch (e) {
      logBtn.disabled = false;
      show(status, message(e.message, 'error'));
    }
  } }, 'Log');
  async function duplicate() {
    try { const d = await api.duplicateMeal(meal.id); await ctx.go('recipeview', { mealId: d.id }, true); } catch (e) { show(toolStatus, message(e.message, 'error')); }
  }
  async function removeRecipe() {  // at once with Undo (the recipe also waits 30 days in Recently Deleted); back to the Recipes tab
    try { if (await deleteRecipe(meal, () => ctx.repaint())) await ctx.back(); } catch (e) { show(toolStatus, message(e.message, 'error')); }
  }
  // Each match, skip or removal changes the totals: the per serving line, the not counted note and the portions follow at once.
  const focusRow = ctx.flow.takeFocus();
  const ings = ingredientSection(meal, ctx, { st, edit, onMeal: (m) => { sizeSaved(m); paintUncounted(); } });
  size = edit ? servingSizeEditor(meal, { onSaved: (m) => { size.meal = m; sizeSaved(m); } }) : null;
  paintGrams();
  const owned = ownerText(meal);

  // ---------- More: Share, Meal Tags, Cooked Weight, Duplicate, Delete Recipe ----------
  const toolBox = h('div', { class: 'recipe-tool' });
  const toolStatus = h('div', { 'aria-live': 'polite' });
  let tool = null;
  const moreWrap = h('div', { class: 'recipe-more' });
  function openTool(key) {
    tool = tool === key ? null : key;
    if (!tool) { show(toolBox, null); return; }
    const done = h('button', { class: 'btn small ghost', type: 'button', onclick: () => { tool = null; show(toolBox, null); const b = moreWrap.querySelector('button'); if (b) b.focus(); } }, 'Done');
    const tagStatus = h('div', { 'aria-live': 'polite' });
    const body = key === 'tags'
      ? [h('h2', { id: 'tool-head', tabindex: '-1' }, 'Meal Tags'),
        chips(meal.meals, async (m) => { await api.patchMeal(meal.id, { meals: m }); meal.meals = m; paintHeadLine(); }, tagStatus), tagStatus]
      : [size.el];  // its own Cooked Weight label heads it
    show(toolBox, h('div', { class: 'sheet' }, body, h('div', { class: 'row wrap' }, done)));
    const head = toolBox.querySelector('#tool-head') || toolBox.querySelector('.serving-size input');
    if (head) head.focus();
  }
  async function toggleShare() {
    try {
      meal.shared = (await api.patchMeal(meal.id, { shared: !meal.shared })).shared;
      toast(meal.shared ? 'Shared with other users. They can see, log and duplicate it.' : meal.mine === false ? 'Private. Only the owner can see it now.' : 'Private. Only you can see it.');
      paintMore();
    } catch (e) { show(toolStatus, message(e.message, 'error')); }
  }
  function paintMore() {
    if (!edit) return;  // someone else's recipe: Make It Yours below has Duplicate
    const items = [
      { key: 'share', label: (meal.shared ? '✓ ' : '') + 'Share With Other Users' },
      { key: 'tags', label: 'Meal Tags' },
      { key: 'size', label: 'Cooked Weight' },
      { key: 'duplicate', label: 'Duplicate' },
      { key: 'delete', label: 'Delete Recipe', danger: true },
    ];
    show(moreWrap, menuButton(moreWrap, items, 'More for ' + meal.name, (k) => {
      show(toolStatus, null);
      if (k === 'share') toggleShare();
      else if (k === 'tags' || k === 'size') openTool(k);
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
        try { meal.name = (await api.patchMeal(meal.id, { name: v })).name; } catch (e) { show(toolStatus, message(e.message, 'error')); }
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
    photoHero(meal, edit),
    title,
    owned ? h('p', { class: 'owner-line' }, owned) : null,
    sub, headStatus, per, sourceNode(meal.source_url),
    toolStatus, toolBox,
    h('h2', { id: 'log-head', class: 'visually-hidden' }, 'Log'),
    h('div', { class: 'grid2 recipe-log' }, amount, h('label', { class: 'field' }, h('span', null, 'Of the recipe'), unitSel)),
    gramsLine,
    uncounted,
    status,
    h('div', { class: 'row recipe-log-row' }, mealSel, logBtn, h('button', { class: 'btn', type: 'button', onclick: () => ctx.go('cooking', { mealId: meal.id }) }, 'Cooking')),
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
