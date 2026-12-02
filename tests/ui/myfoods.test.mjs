import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { tabOf, formatRoute, parseRoute } from '../../app/static/js/routes.js';

const js = (f) => readFileSync(new URL('../../app/static/js/' + f, import.meta.url), 'utf8');

test('My Foods lives in Add, not Settings', () => {
  assert.equal(tabOf('saved'), 'add');
  assert.equal(formatRoute('saved', {}), '#/add/my-foods');
  assert.deepEqual(parseRoute('#/saved'), { name: 'saved', params: {} });
  const app = js('app.js');
  assert.ok(!app.includes('Open Saved'));
  assert.ok(app.includes("onclick: () => go('saved') }, 'My Foods')"));
});

test('My Foods has no Recipes section and no meal filter, rows use a menu', () => {
  const s = js('saved.js');
  assert.ok(!s.includes("section('recipes'") && !s.includes('SAVED_FILTERS') && !s.includes('mealSel'));
  assert.ok(s.includes("h('h1', null, 'My Foods')"));
  assert.ok(s.includes("label: 'Remove From My Lists'") && s.includes("label: 'Delete Food'"));
  assert.ok(!s.includes("'Rename'"));
});
