import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { servingShortcut } from '../../app/static/js/util.js';

test('2x, 2 servings and 2 srv mean that many label servings', () => {
  assert.equal(servingShortcut('2x'), 2);
  assert.equal(servingShortcut(' 2 X '), 2);
  assert.equal(servingShortcut('1/2x'), 0.5);
  assert.equal(servingShortcut('1 1/2 servings'), 1.5);
  assert.equal(servingShortcut('1 serving'), 1);
  assert.equal(servingShortcut('3 srv'), 3);
  assert.equal(servingShortcut('1,5x'), 1.5);
  assert.equal(servingShortcut('2×'), 2);
  for (const t of ['2', 'x', '0x', 'boxx', '', null, '-1x', 'two servings']) assert.equal(servingShortcut(t), null, String(t));
});

test('editing a logged entry opens ready to type and Enter saves', () => {
  const p = readFileSync(new URL('../../app/static/js/picker.js', import.meta.url), 'utf8');
  assert.ok(p.includes("if (edit) root.addEventListener('mounted', () => setTimeout(startTyping, 0));"));
  assert.ok(p.includes("if (e.key === 'Enter' && edit) { e.preventDefault(); save(); return; }"));
  assert.ok(p.includes('shortcut(amountIn.value)'));
});

test('no Start From My Last Entry switch, rows always show the last amount', () => {
  const app = readFileSync(new URL('../../app/static/js/app.js', import.meta.url), 'utf8');
  assert.ok(!app.includes('use-last') && !app.includes('use_last') && !app.includes('useLast'));
  assert.ok(!app.includes('Start from my last entry'));
});
