import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { cookedOf, cookedTag, cookedLine, logStart, cookedYield, weighResult, portionFraction, portionNote, reviewDraft, reviewBody }
  from '../../app/static/js/recipeimport.js';
import { setAmountFormat } from '../../app/static/js/util.js';

const js = (f) => readFileSync(new URL('../../app/static/js/' + f, import.meta.url), 'utf8');
const grams = (g) => [{ unit: 'serving', label: 'servings', whole: 4 }, { unit: 'pct', label: '% of recipe', whole: 100 },
  { unit: 'g', label: 'g', whole: g }, { unit: 'oz', label: 'oz', whole: g / 28.3495 }];
const est = (g, over) => ({ servings: 4, yield: null, portions: grams(g), cooked: { grams: g, set: false, source: 'claude', estimate: g }, ...over });
const typed = (g) => ({ servings: 4, yield: { amount: g, unit: 'g' }, portions: grams(g), cooked: { grams: g, set: true, source: 'user', estimate: 640 } });

test('68 g of a recipe that cooks to about 600 g is 68/600 of it', () => {
  setAmountFormat('fraction');
  assert.equal(portionFraction(est(600), '68', 'g').fraction, 68 / 600);
  assert.equal(cookedLine(est(600), 68, 'g'), '68 g of about 600 g');
  assert.equal(cookedTag(est(600)), 'Estimated');
  assert.equal(portionNote(est(600), 68, 'g'), 'Amounts are for 68 g of about 600 g.');
  assert.ok(!/[—:]/.test(cookedLine(est(600), 68, 'g')));
});

test('a typed or weighed cooked weight drops the about and says You Set It', () => {
  assert.equal(cookedLine(typed(550), 68, 'g'), '68 g of 550 g');
  assert.equal(cookedTag(typed(550)), 'You Set It');
  assert.equal(cookedLine(typed(550), 1, 'serving'), '');  // only weights get the line
  assert.equal(cookedTag({ cooked: { grams: null, set: false } }), '');
});

test('older replies: a weight yield counts as set, a volume yield or none knows no grams', () => {
  assert.deepEqual(cookedOf({ yield: { amount: 10, unit: 'oz' } }), { grams: 283.5, set: true, source: 'user', estimate: null });
  assert.equal(cookedOf({ yield: { amount: 2, unit: 'cup' } }).grams, null);
  assert.equal(cookedOf({}).set, false);
});

test('logging starts from log_start while its unit works, else one serving', () => {
  assert.deepEqual(logStart({ ...est(600), log_start: { amount: 68, unit: 'g' } }), { amount: 68, unit: 'g' });
  assert.deepEqual(logStart({ ...est(600), log_start: { amount: 1, unit: 'cup' } }), { amount: 1, unit: 'serving' });
  assert.deepEqual(logStart({ servings: 2 }), { amount: 1, unit: 'serving' });
});

test('the Cooked Weight box: unchanged keeps it, blank resets to the estimate, a number sets it', () => {
  assert.deepEqual(cookedYield('600', '600'), { same: true });
  assert.deepEqual(cookedYield('  ', '600'), { yield: null });
  assert.deepEqual(cookedYield('612,5', '600'), { yield: { amount: 612.5, unit: 'g' } });
  assert.match(cookedYield('lots', '600').error, /grams/);
  assert.match(cookedYield('0', '600').error, /above zero/);
});

test('Weigh It subtracts the empty pot, which may be zero', () => {
  assert.deepEqual(weighResult('1850', '1250'), { grams: 600, empty: 1250 });
  assert.deepEqual(weighResult('600', ''), { grams: 600, empty: 0 });
  assert.match(weighResult('', '1250').error, /full pot/);
  assert.match(weighResult('1000', '1250').error, /more than the empty/);
  assert.match(weighResult('1000', '-3').error, /empty pot/);
});

test('the import review sends Claude\'s cooked weight back untouched, and nothing when there is none', () => {
  const rec = { name: 'Seitan', servings: 4, ingredients: [{ text: '300 g gluten', amount: 300, unit: 'g', name: 'gluten' }], steps: [] };
  assert.equal(reviewBody(reviewDraft({ ...rec, cooked_g: 600 })).body.cooked_g, 600);
  assert.equal('cooked_g' in reviewBody(reviewDraft(rec)).body, false);
  assert.equal('cooked_g' in reviewBody(reviewDraft({ ...rec, cooked_g: null })).body, false);
});

test('Cooked Weight sits with the servings, with Reset only while set and an optional Weigh It', () => {
  const s = js('servingsize.js');
  assert.ok(s.includes("'Cooked Weight'") && s.includes("'Weigh It'") && s.includes("'Reset'") && s.includes('reset.hidden = !c.set'));
  assert.ok(s.includes('container_g') && !s.includes('Use Total of Ingredients'));
  const r = js('recipes.js');
  assert.ok(r.includes('logStart(meal)') && r.includes('portionLine(meal') && r.includes('size.update(meal)'));
  assert.ok(js('quicklog.js').includes('logStart(rec)') && js('app.js').includes('logStart(found)'));
});
