import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { sharingInUse, recipeTagFilters, goalHintText } from '../../app/static/js/util.js';

const js = (f) => readFileSync(new URL('../../app/static/js/' + f, import.meta.url), 'utf8');

test('owner chips only once something is shared', () => {
  assert.equal(sharingInUse([]), false);
  assert.equal(sharingInUse(null), false);
  assert.equal(sharingInUse([{ mine: true, shared: false }, { mine: true }]), false);
  assert.equal(sharingInUse([{ mine: true, shared: true }]), true);
  assert.equal(sharingInUse([{ mine: false, shared: true }]), true);
});

test('meal chips only for tags in use, Untagged only beside them, none without tags', () => {
  assert.deepEqual(recipeTagFilters([]), []);
  assert.deepEqual(recipeTagFilters([{ meals: [] }, {}]), []);
  assert.deepEqual(recipeTagFilters([{ meals: ['dinner'] }, { meals: ['breakfast', 'dinner'] }]), ['all', 'breakfast', 'dinner']);
  assert.deepEqual(recipeTagFilters([{ meals: ['dessert'] }, { meals: [] }]), ['all', 'dessert', 'untagged']);
});

test('Recipes tab: one Add Recipe button, then Meal and Sort selects; Owner only once something is shared (phase 4)', () => {
  const r = js('recipes.js');
  assert.match(r, /select\(RECIPE_SORTS\.map/);
  assert.ok(!/menuButton\(sortBox/.test(r) && !r.includes("'New Recipe'") && !r.includes("'Import Recipe'"));
  assert.match(r, /'Add Recipe'/);
  assert.match(r, /ownerSel\.hidden = !sharing\(\)/);
  assert.match(r, /mealSel\.hidden = !tags\.length/);
});

test('first run has two fields and an eye button; Claude drafts have no checkbox', () => {
  const s = js('setup.js');
  assert.ok(!s.includes('Display name') && !s.includes('show-pass') && !s.includes('display_name'));
  assert.match(s, /passwordField\('Password'/);
  assert.match(js('dom.js'), /'aria-label': 'Show password', 'aria-pressed': 'false'/);
  const f = js('foodform.js');
  assert.ok(!f.includes('I checked these values') && !f.includes('Tick the box'));
});

test('Today names a default goal until goals are saved', () => {
  assert.equal(goalHintText(3000), 'Daily goal 3000 kcal.');
  assert.equal(goalHintText(2150.4), 'Daily goal 2150 kcal.');
  assert.match(js('app.js'), /d\.goals_set === false \?/);
});
