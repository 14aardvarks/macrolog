import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { loggedText, plusLabel, addListItems, yesterdayMeals, yesterdayTitle, logItemsLabel, loggedAllText, sameMealText, emptyText } from '../../app/static/js/util.js';

const js = (f) => readFileSync(new URL('../../app/static/js/' + f, import.meta.url), 'utf8');

test('the Logged toast names the food, the amount and the meal', () => {
  assert.equal(loggedText('Oatmeal', '1 cup', 'breakfast'), 'Logged "Oatmeal" (1 cup) to Breakfast.');
  assert.equal(loggedText('Oatmeal', '', null), 'Logged "Oatmeal".');
  assert.equal(loggedText('Tea', '2 cup', 'none'), 'Logged "Tea" (2 cup).');
  assert.ok(!/[—:]/.test(loggedText('A', '1 g', 'lunch')));
});

test('the + has a name of its own', () => {
  assert.equal(plusLabel('Oatmeal'), 'Log Oatmeal now');
});

test('Add rows carry the +, the ingredient finder and Claude estimates do not', () => {
  const app = js('app.js');
  assert.ok(app.includes("ing ? null : plusButton(f.name"));
  assert.ok(app.includes('plus ? plusButton(it.food.name'));
  assert.ok(app.includes('plusButton(m.name, () => logRecipe(m, meal))'));
  assert.ok(app.includes('logAll(g.meal)') && app.includes('logAll(meal, () => refreshToday())'));
  assert.ok(!app.includes("'Delete recipe ' + m.name"));  // no delete on a logging screen
  const q = js('quicklog.js');
  assert.ok(q.includes('api.deleteEntry(e.id)') && q.includes('api.deleteGroup('));
});

const fi = (id, counts, meals) => ({ food: { id, name: 'F' + id }, counts: counts || {}, meals: meals || [] });

test('Add has one list: favorites, recent foods and recipes sorted by use', () => {
  const fav = [fi(1, { lunch: 1 }, ['lunch']), fi(2), fi(3, { breakfast: 2 }, ['breakfast'])];
  const recent = [fi(3, { breakfast: 2 }), fi(4, { breakfast: 1, lunch: 5 }), fi(5)];
  const recipes = [{ id: 9, name: 'Chili', counts: { breakfast: 3 }, meals: ['dinner'] }, { id: 8, name: 'Soup', meals: ['breakfast'] }];
  const out = addListItems(fav, recent, recipes, 'breakfast');
  assert.deepEqual(out.map((x) => x.key), ['r9', 'f3', 'f4', 'f1', 'r8', 'f2', 'f5']);
  assert.equal(out.find((x) => x.key === 'f3').fav, true);  // in both lists: shown once, as a favorite
  assert.equal(out.find((x) => x.key === 'f4').fav, false);
  assert.deepEqual(out.find((x) => x.key === 'f3').it.meals, ['breakfast']);
  assert.equal(out.length, 7);
  assert.deepEqual(addListItems(null, undefined, [], 'lunch'), []);
  // no known meal: total use, then favorites, then recency
  assert.deepEqual(addListItems(fav, recent, recipes, 'all').map((x) => x.key), ['f4', 'r9', 'f3', 'f1', 'f2', 'r8', 'f5']);
});

test('yesterday comes as one row per meal, the meal of the moment first', () => {
  const items = [{ meal: 'breakfast', kcal: 100 }, { meal: 'lunch', kcal: 50 }, { meal: null, kcal: 5 }, { meal: 'breakfast', kcal: 20 }];
  const g = yesterdayMeals(items, 'lunch');
  assert.deepEqual(g.map((x) => [x.meal, x.entries.length, x.kcal]), [['lunch', 1, 50], ['breakfast', 2, 120], [null, 1, 5]]);
  assert.deepEqual(yesterdayMeals([], 'lunch'), []);
  assert.equal(yesterdayTitle('breakfast'), "Yesterday's Breakfast");
  assert.equal(yesterdayTitle(null), 'Yesterday, No Meal');
});

test('Log All and the Today suggestion texts', () => {
  assert.equal(logItemsLabel(3), 'Log 3 Items');
  assert.equal(logItemsLabel(1), 'Log 1 Item');
  assert.equal(loggedAllText(3, 'breakfast'), 'Logged 3 items to Breakfast.');
  assert.equal(loggedAllText(1, null), 'Logged 1 item.');
  assert.equal(sameMealText('dinner'), 'Same dinner as yesterday?');
  assert.ok(!/[\u2014:]/.test(emptyText('all') + sameMealText('lunch') + loggedAllText(2, 'lunch')));
});
