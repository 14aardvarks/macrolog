// My Foods (was Saved, v92): favorites with meal tags and the foods I made, with edit and delete. Recipes live on the Recipes tab.
import { api } from './api.js';
import { h, clear, field, message, show, sourceBadge, kcalCue } from './dom.js';
import { refreshAllControl } from './refresh.js';
import { backText, deletedFoodText, removedFromListsText } from './trash.js';
import { showUndo } from './undo.js';
import { toast } from './toast.js';
import { loadPhotoConfig, photoThumb } from './photo.js';
import { MEALS, MEAL_LABELS, toggleMeal, fmtNum, amountText, filterSavedItems, pageOf, PAGE_SIZE } from './util.js';
import { menuButton } from './menu.js';

const ROW_MENU = { btnClass: 'row-menu-btn', wrapClass: 'row-menu' };  // a three dot menu at the end of a row
const title = (f) => (f.brand ? f.name + ' (' + f.brand + ')' : f.name);

// Toggle chips for the meals. save(meals) persists the new set, or throws.
export function chips(meals, save, status) {
  let now = meals.slice();
  const box = h('div', { class: 'chips', role: 'group', 'aria-label': 'Meal tags' });
  const paint = () => box.querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', now.includes(b.dataset.meal) ? 'true' : 'false'));
  for (const m of MEALS) {
    box.appendChild(h('button', { class: 'chip', type: 'button', 'data-meal': m, onclick: async () => {
      const before = now;
      now = toggleMeal(now, m);
      paint();
      try { await save(now); show(status, null); } catch (e) { now = before; paint(); show(status, message(e.message, 'error')); }
    } }, MEAL_LABELS[m]));
  }
  paint();
  return box;
}

// Favorites have no sub line, so the source gets a small line of its own.
const sourceLine = (food) => { const b = sourceBadge(food.source, true); return b ? h('span', { class: 'item-sub' }, b) : null; };

// Remove From My Lists and Delete Food act at once and offer Undo on the shared toast (v86). Undo puts back the favorite, its
// meal tags and the hidden or deleted state exactly (POST /api/undo), then repaints.
export function foodUndo(text, name, r, again) {
  return toast(text, { undo: async () => { await api.undo(r.undo); await again(); return backText(name); } });
}

// A favorite: its meal tag chips, and a three dot menu with Remove From My Lists and Delete Food (v92, was two buttons).
function favoriteRow(fav, again) {
  const status = h('div', { 'aria-live': 'polite' });
  const li = h('li', { class: 'saved-item' });
  const act = async (key) => {
    try {
      const name = fav.food.name;
      if (key === 'remove') { const r = await api.removeFromLists(fav.food.id); await again(); foodUndo(removedFromListsText(name), name, r, again); }
      if (key === 'delete') { const r = await api.deleteFood(fav.food.id); await again(); foodUndo(deletedFoodText(name), name, r, again); }
    } catch (e) { show(status, message(e.message, 'error')); }
  };
  const menu = menuButton(li, [{ key: 'remove', label: 'Remove From My Lists' }, { key: 'delete', label: 'Delete Food', danger: true }],
    'More for ' + fav.food.name, act, ROW_MENU);
  li.append(h('div', { class: 'saved-head' }, photoThumb(fav.food), h('span', { class: 'saved-name' }, h('span', { class: 'item-title' }, title(fav.food)), sourceLine(fav.food)), menu),
    chips(fav.meals, async (m) => { await api.favoriteTags(fav.food.id, m); fav.meals = m; }, status), status);
  return li;
}

// Deletes at once (a soft delete: the recipe moves to Recently Deleted) and shows the Undo notice; no confirm since v86.
// onRestored(meal) runs after Undo. Resolves true once deleted.
export async function deleteRecipe(rec, onRestored) {
  await api.deleteMeal(rec.id);
  showUndo(rec, onRestored);
  return true;
}

// The Rename form of a recipe, shown in `body`. again() runs after a save; fail(error) shows a problem.
export function renameRecipe(rec, body, again, fail) {
  const name = field('Recipe name', { value: rec.name, autocomplete: 'off' });
  show(body, h('form', { class: 'row', onsubmit: async (e) => {
    e.preventDefault();
    if (!name.input.value.trim()) return;
    try { await api.patchMeal(rec.id, { name: name.input.value.trim() }); await again(); } catch (err) { fail(err); }
  } }, name, h('button', { class: 'btn primary', type: 'submit' }, 'Save'), h('button', { class: 'btn ghost', type: 'button', onclick: () => show(body, null) }, 'Cancel')));
  name.input.focus();
}

// A food I made: the row opens Edit Food; the three dot menu has Delete (v92, was Edit and Delete buttons).
function foodRowMine(food, ctx, again) {
  const status = h('div', { 'aria-live': 'polite' });
  const li = h('li', { class: 'item saved-mine' });
  const del = async () => {
    try { const r = await api.deleteFood(food.id); await again(); foodUndo(deletedFoodText(food.name), food.name, r, again); } catch (e) { show(status, message(e.message, 'error')); }
  };
  const open = () => ctx.go('editfood', { food });
  li.append(...[photoThumb(food, open), h('button', { class: 'item-main', type: 'button', onclick: open, 'aria-label': 'Edit ' + title(food) },
    h('span', { class: 'item-title' }, title(food)),
    h('span', { class: 'item-sub' }, amountText(food.serving_amount, food.serving_unit) + ' - ' + fmtNum(food.kcal, 0) + ' kcal', ' ', sourceBadge(food.source, true), kcalCue(food))),
  menuButton(li, [{ key: 'delete', label: 'Delete Food', danger: true }], 'More for ' + food.name, del, ROW_MENU), status].filter(Boolean));  // append() would print null
  return li;
}

// My Foods (v92, shell audit P12): reached from Add (the My Foods link), not Settings. Favorites with their meal tags, and the
// foods I made by hand or with Claude. No Recipes section (the Recipes tab already renames, retags, edits and deletes them) and no
// meal filter; one search box filters both by name.
export async function renderSaved(root, ctx) {
  let [data] = await Promise.all([api.saved(), loadPhotoConfig()]);
  const view = { query: '', shown: { favorites: PAGE_SIZE, foods: PAGE_SIZE } };
  // Remove and delete reload the data and repaint in place, so the search text stays.
  const again = async () => { data = await api.saved(); paint(); };
  const q = h('input', { type: 'search', placeholder: 'Search my foods', 'aria-label': 'Search my foods', autocomplete: 'off', enterkeyhint: 'search' });
  const lists = h('div');
  const bulk = refreshAllControl(() => data.foods, again);  // one node, so its summary survives repaints
  q.addEventListener('input', () => { view.query = q.value; view.shown = { favorites: PAGE_SIZE, foods: PAGE_SIZE }; paint(); });

  // key names the section. all is the unfiltered list, rows builds the nodes for the visible page.
  const section = (key, name, all, text, rows, empty, extra) => {
    const items = filterSavedItems(all, view.query, 'all', text);
    const page = pageOf(items, view.shown[key]);
    return h('div', null, h('h2', null, name), extra,
      items.length ? h('ul', { class: 'list' }, rows(page.items)) : h('p', { class: 'sub' }, all.length && view.query.trim() ? 'Nothing matches.' : empty),
      page.more ? h('button', { class: 'btn', type: 'button', onclick: () => { view.shown[key] += PAGE_SIZE; paint(); } }, 'Show More') : null);
  };
  function paint() {
    clear(lists).append(
      section('favorites', 'Favorites', data.favorites, (f) => title(f.food), (p) => p.map((f) => favoriteRow(f, again)), 'No favorites yet. Tap the star on a food to add one.'),
      section('foods', 'Foods You Made', data.foods, (f) => title(f), (p) => p.map((f) => foodRowMine(f, ctx, again)), 'Foods you create by hand or with Claude appear here.', bulk.el));
    bulk.update();
  }
  paint();
  root.appendChild(h('section', { class: 'screen saved' },
    h('div', { class: 'bar' }, h('button', { class: 'btn ghost', type: 'button', onclick: ctx.back }, 'Back')),
    h('h1', null, 'My Foods'),
    h('p', { class: 'sub' }, 'Meal tags put a favorite first on Add at that meal.'),
    h('div', { class: 'saved-filter', role: 'search' }, q),
    lists));
}
