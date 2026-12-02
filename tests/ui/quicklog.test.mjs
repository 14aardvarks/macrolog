import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { loggedText, plusLabel } from '../../app/static/js/util.js';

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
  assert.ok(!app.includes("'Delete recipe ' + m.name"));  // no delete on a logging screen
  const q = js('quicklog.js');
  assert.ok(q.includes('api.deleteEntry(e.id)') && q.includes('api.deleteGroup('));
});
