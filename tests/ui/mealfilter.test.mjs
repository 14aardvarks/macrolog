import test from 'node:test';
import assert from 'node:assert/strict';
import { sortByMeal, pageOf, toggleMeal, PAGE_SIZE, mealWord, emptyText, MEAL_FILTERS, MEAL_FILTER_LABELS, groupByMeal } from '../../app/static/js/util.js';

const items = [
  { id: 1, meal: 'breakfast' }, { id: 2, meal: 'lunch' }, { id: 3, meal: null }, { id: 4, meal: 'lunch' }, { id: 5 },
];

test('filter options and labels (Saved and Recipes still filter by tag)', () => {
  assert.deepEqual(MEAL_FILTERS, ['all', 'breakfast', 'lunch', 'dinner', 'snack', 'dessert']);
  assert.deepEqual(MEAL_FILTERS.map((m) => MEAL_FILTER_LABELS[m]), ['All', 'Breakfast', 'Lunch', 'Dinner', 'Snack', 'Dessert']);
});

test('sortByMeal never hides anything: logged most as the meal, then tagged, then untagged, then the rest', () => {
  const it = [{ id: 1, meals: ['dinner'] }, { id: 2, meals: [] }, { id: 3, meals: ['lunch'], counts: { lunch: 1 } },
    { id: 4, counts: {} }, { id: 5, meals: ['lunch', 'dinner'], counts: { lunch: 4 } }, { id: 6, meals: ['snack'] }, { id: 7, meals: ['lunch'] }];
  assert.deepEqual(sortByMeal(it, 'lunch').map((i) => i.id), [5, 3, 7, 2, 4, 1, 6]);
  assert.deepEqual(sortByMeal(it, 'dinner').map((i) => i.id), [1, 5, 2, 4, 3, 6, 7]);
  assert.deepEqual(sortByMeal(it, 'all').map((i) => i.id), [1, 2, 3, 4, 5, 6, 7]);
  assert.deepEqual(sortByMeal(null, 'lunch'), []);
  assert.notEqual(sortByMeal(it, 'all'), it);
});

test('sortByMeal reads a plain meal too, and the 3 pm case keeps breakfast favorites', () => {
  assert.deepEqual(sortByMeal(items, 'lunch').map((i) => i.id), [2, 4, 3, 5, 1]);
  const favs = [{ id: 1, meals: ['breakfast'], counts: { breakfast: 5 } }, { id: 2, meals: ['breakfast'] }, { id: 3, meals: ['breakfast'] }];
  assert.deepEqual(sortByMeal(favs, 'snack').map((i) => i.id), [1, 2, 3]);
});

test('mealWord', () => {
  assert.equal(mealWord('lunch'), 'lunch');
  assert.equal(mealWord('all'), '');
  assert.equal(mealWord(null), '');
});

test('emptyText only says the list is empty (nothing is filtered by meal)', () => {
  assert.equal(emptyText('yesterday'), 'Nothing from yesterday.');
  assert.equal(emptyText('favorites'), 'No favorites yet. Tap the star on a food to add one.');
  assert.equal(emptyText('recipes'), 'No saved recipes. Make one on the Recipes tab, or use "Save As Recipe" in a meal\'s menu on Today.');
  assert.equal(emptyText('recent'), 'No past foods yet. Foods you log show up here.');
});

test('yesterday items group under headings', () => {
  const y = [{ meal: 'dinner', kcal: 5 }, { meal: 'breakfast', kcal: 2 }, { meal: 'breakfast', kcal: 3 }];
  assert.deepEqual(groupByMeal(y, 'Other').map((g) => [g.label, g.entries.length]), [['Breakfast', 2], ['Dinner', 1]]);
});

test('Add has no Meal filter any more', async () => {
  const { readFileSync } = await import('node:fs');
  const app = readFileSync(new URL('../../app/static/js/app.js', import.meta.url), 'utf8');
  assert.ok(!app.includes('mealPick') && !app.includes('filterSaved') && !app.includes('quickMeal') && !app.includes('addMeal'));
  assert.match(app, /sortByMeal\(all, meal\)/);
});

test('pageOf shows the first page and what is left', () => {
  const list = Array.from({ length: 45 }, (_, i) => i);
  assert.equal(PAGE_SIZE, 20);
  assert.deepEqual([pageOf(list, 20).items.length, pageOf(list, 20).more], [20, 25]);
  assert.deepEqual([pageOf(list, 40).items.length, pageOf(list, 40).more], [40, 5]);
  assert.deepEqual([pageOf(list, 60).items.length, pageOf(list, 60).more], [45, 0]);
  assert.deepEqual(pageOf(null, 20), { items: [], more: 0 });
});

test('toggleMeal adds and removes in meal order', () => {
  assert.deepEqual(toggleMeal(['snack'], 'breakfast'), ['breakfast', 'snack']);
  assert.deepEqual(toggleMeal(['breakfast', 'snack'], 'snack'), ['breakfast']);
  assert.deepEqual(toggleMeal(undefined, 'lunch'), ['lunch']);
});

import { plural } from '../../app/static/js/util.js';
import { deletedFoodText, removedFromListsText } from '../../app/static/js/trash.js';


test('plural uses the singular for exactly one', () => {
  assert.equal(plural(1, 'item'), '1 item');
  assert.equal(plural(2, 'item'), '2 items');
  assert.equal(plural(0, 'item'), '0 items');
  assert.equal(plural(3, 'box', 'boxes'), '3 boxes');
});

test('delete food asks nothing and says what happened, with Undo', () => {
  assert.equal(deletedFoodText('Oats'), 'Deleted "Oats".');
  assert.equal(removedFromListsText('Oats'), 'Removed "Oats" from your lists.');
});
