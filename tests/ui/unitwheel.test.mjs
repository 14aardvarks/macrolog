import test from 'node:test';
import assert from 'node:assert/strict';
import { unitRows, MORE_UNITS } from '../../app/static/js/util.js';

const U = (...names) => names.map((unit) => ({ unit, label: unit === '' ? 'Custom' : unit }));
const names = (rows) => rows.map((r) => (r.more ? 'MORE' : r.unit));

test('a cup food starts with the label unit, serving, g, oz, then More Units, then Custom', () => {
  const units = U('cup', 'serving', 'pct', 'g', 'oz', 'lb', 'kg', 'ml', 'floz', 'tbsp', 'tsp', 'l', '');
  assert.deepEqual(names(unitRows(units, 'cup', false)), ['cup', 'serving', 'g', 'oz', 'MORE', '']);
  assert.equal(unitRows(units, 'cup', false)[4], MORE_UNITS);
  assert.equal(MORE_UNITS.label, 'More Units');
  assert.deepEqual(names(unitRows(units, 'cup', true)), names(units));  // expanded: every unit in its own order
});

test('the unit in use and the food own units stay in the short list', () => {
  const units = U('g', 'serving', 'pct', 'oz', 'lb', 'kg', 'cup', 'tbsp', 'slice', 'count', '');
  assert.deepEqual(names(unitRows(units, 'tbsp', false)), ['g', 'serving', 'oz', 'tbsp', 'slice', 'count', 'MORE', '']);
  // nothing to hide: no More Units row
  assert.deepEqual(names(unitRows(U('egg', 'serving', 'g', 'oz', ''), 'egg', false)), ['egg', 'serving', 'g', 'oz', '']);
  assert.deepEqual(unitRows(null, 'g', false), []);
});
