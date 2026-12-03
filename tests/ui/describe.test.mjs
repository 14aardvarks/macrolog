import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  DESCRIBE_MAX, describeCount, describeReady, speechCtor, joinSpeech, describeTag, describeScale, describeLine, describeAmount, describeFacts,
  describeMeal, describeBody, describeSource, unitName, describeCompute, describeConvert, describeTotals, logItemsCount,
} from '../../app/static/js/util.js';
import { parseRoute, formatRoute, tabOf } from '../../app/static/js/routes.js';
import { GUIDE } from '../../app/static/js/guide.js';

const js = (f) => readFileSync(new URL('../../app/static/js/' + f, import.meta.url), 'utf8');
const egg = { id: 1, kind: 'food', name: 'Egg, whole, raw', described: 'eggs', amount: 100, unit: 'g', said: '2 eggs', source: 'database', key: 'egg',
  food: { id: 7, source: 'fdc' }, nutrition: { kcal: 143, protein: 12.6, carbs: 0.7, fat: 9.5, fiber: 0 }, claude: { grams: 100 } };
const banana = { id: 2, kind: 'food', name: 'Banana', amount: 118, unit: 'g', said: '1 medium', source: 'estimate', key: 'banana',
  food: { source: 'ai', name: 'Banana', serving_amount: 118, serving_unit: 'g' }, nutrition: { kcal: 105, protein: 1.3, carbs: 27, fat: 0.4, fiber: 3.1 } };
const seitan = { id: 3, kind: 'recipe', name: 'Homemade Seitan', amount: 68, unit: 'g', said: '', source: 'recipe', meal_id: 4, food: null,
  nutrition: { kcal: 251.6, protein: 51, carbs: 9.5, fat: 1.3, fiber: 0 } };

test('the box counts to 500 and only sends text that is there and fits', () => {
  assert.equal(DESCRIBE_MAX, 500);
  assert.equal(describeCount(''), '0 / 500');
  assert.equal(describeCount('two eggs'), '8 / 500');
  assert.equal(describeReady('   '), false);
  assert.equal(describeReady(' eggs '), true);
  assert.equal(describeReady('x'.repeat(500)), true);
  assert.equal(describeReady('x'.repeat(501)), false);
  assert.equal(describeReady('  ' + 'x'.repeat(500) + '  '), true);  // the server trims too
});

test('the mic shows only where speech recognition exists', () => {
  function Std() {}
  function Webkit() {}
  assert.equal(speechCtor({}), null);
  assert.equal(speechCtor(null), null);
  assert.equal(speechCtor({ webkitSpeechRecognition: Webkit }), Webkit);
  assert.equal(speechCtor({ SpeechRecognition: Std, webkitSpeechRecognition: Webkit }), Std);
});

test('speech is added after the typed text, interim words included, within the limit', () => {
  assert.equal(joinSpeech('two eggs ', 'and a  banana '), 'two eggs and a banana');
  assert.equal(joinSpeech('', 'a latte'), 'a latte');
  assert.equal(joinSpeech('toast', ''), 'toast');
  assert.equal(joinSpeech('x'.repeat(498), 'hello').length, 500);
});

test('each block says where its numbers come from', () => {
  assert.equal(describeTag(banana), 'Estimated');
  assert.equal(describeTag(egg), '');
  assert.equal(describeTag(seitan), '');
  assert.equal(describeSource(egg), 'Generic');
  assert.equal(describeSource({ ...egg, food: { source: 'off', brand: 'Orgain' } }), 'Orgain');
  assert.equal(describeSource(seitan), 'Your recipe');
  assert.equal(describeSource({ ...egg, source: 'yours' }), 'Your food');
  assert.equal(describeSource(banana), '');  // the Estimated tag says it
});

test('unit words follow the amount: 1 scoop, 2 scoops, never 1 scoops', () => {
  assert.equal(unitName('scoop', 1), 'scoop');
  assert.equal(unitName('scoop', 2), 'scoops');
  assert.equal(unitName('scoop', 0.5), 'scoop');
  assert.equal(unitName('slice', 3), 'slices');
  assert.equal(unitName('patty', 2), 'patties');
  assert.equal(unitName('cup', 2), 'cups');
  assert.equal(unitName('serving', 2), 'servings');
  assert.equal(unitName('g', 150), 'g');
  assert.equal(unitName('floz', 16), 'fl oz');
  assert.equal(describeAmount({ amount: 1, unit: 'scoop', said: '1 scoop' }), '1 scoop');
  assert.equal(describeAmount({ amount: 2, unit: 'scoop', said: '' }), '2 scoops');
});

const powder = { kind: 'food', name: 'Protein Powder', amount: 1, unit: 'scoop', nutrition: { kcal: 150, protein: 21, carbs: 15, fat: 4, fiber: 5 },
  per_serving: { kcal: 150, protein: 21, carbs: 15, fat: 4, fiber: 5 }, units: [{ unit: 'scoop', servings: 1 }, { unit: 'g', servings: 1 / 46 }] };

test('a portion works out from per serving values and the unit, and a new unit keeps the quantity', () => {
  const two = describeCompute(powder, 2, 'scoop');
  assert.deepEqual(two.nutrition, { kcal: 300, protein: 42, carbs: 30, fat: 8, fiber: 10 });
  assert.equal(describeCompute(powder, 23, 'g').nutrition.kcal, 75);
  assert.equal(describeConvert(powder, 'g'), 46);
  assert.equal(describeConvert({ ...powder, amount: 50, unit: 'g' }, 'scoop'), 1);
  assert.equal(describeCompute(powder, 0, 'g'), powder);
  assert.equal(describeCompute(egg, 50, 'g').nutrition.kcal, 71.5);  // no units: scales in the same unit
});

test('the totals row adds every food, and the button counts them', () => {
  assert.deepEqual(describeTotals([egg, banana, seitan]), { kcal: 500, protein: 65, carbs: 37, fat: 11 });
  assert.deepEqual(describeTotals([]), { kcal: 0, protein: 0, carbs: 0, fat: 0 });
  assert.equal(logItemsCount(3), 'Log Items (3)');
});

test('an edited amount scales every number', () => {
  const half = describeScale(egg, 50);
  assert.equal(half.amount, 50);
  assert.deepEqual(half.nutrition, { kcal: 71.5, protein: 6.3, carbs: 0.35, fat: 4.75, fiber: 0 });
  assert.equal(egg.amount, 100);
  assert.equal(describeScale(egg, -1), egg);
  assert.equal(describeLine(egg), '100 g (2 eggs) \u00b7 143 kcal \u00b7 13 g protein');
  assert.equal(describeFacts(egg), '143 kcal \u00b7 13 g protein');
});

test('the meal starts on the one the text named, else the meal of the moment', () => {
  assert.equal(describeMeal({ meal: 'breakfast' }, 'dinner'), 'breakfast');
  assert.equal(describeMeal({ meal: null }, 'dinner'), 'dinner');
  assert.equal(describeMeal(null, 'lunch'), 'lunch');
});

test('Log All sends one batch for the day shown: recipes by portion, saved foods by id, estimates as new foods', () => {
  const body = describeBody([egg, banana, seitan], 'breakfast', '2026-11-30');
  assert.equal(body.day, '2026-11-30');
  assert.equal(body.meal, 'breakfast');
  assert.deepEqual(body.items[0], { food_id: 7, amount: 100, unit: 'g', key: 'egg' });
  assert.deepEqual(body.items[1], { food: banana.food, amount: 118, unit: 'g', key: 'banana' });
  assert.deepEqual(body.items[2], { meal_id: 4, amount: 68, unit: 'g' });
  assert.equal(describeBody([egg], 'none', '2026-11-30').meal, null);
  assert.equal(describeBody([describeScale(egg, 150)], 'lunch', 'd').items[0].amount, 150);  // edits go out as typed
});

test('Describe has its own address under Add', () => {
  assert.deepEqual(parseRoute('#/add/describe'), { name: 'describe', params: {} });
  assert.equal(formatRoute('describe', {}), '#/add/describe');
  assert.equal(formatRoute('describeresult', {}), null);  // the list keeps the box's address
  assert.equal(tabOf('describe'), 'add');
  assert.equal(tabOf('describeresult'), 'add');
});

test('the screens are wired: tile, mic feature check, one request, Log All with Undo, Swap through the finder', () => {
  const d = js('describe.js');
  assert.ok(d.includes('speechCtor(') && d.includes('interimResults = true'));
  assert.ok(d.includes("api.describe(box.value.trim()") && d.includes('api.logBatch(describeBody(res.items, m, viewDay()))'));
  assert.ok(d.includes('api.undo(r.undo)') && d.includes("ctx.go('today', {}, true)"));
  assert.ok(d.includes('ctx.swapDescribed(i, it)') && d.includes('ctx.swapDescribed(res.items.length, null)') && d.includes('parseAmount(amount.value)'));
  assert.ok(d.includes("'See My Results'") && d.includes("'Item Log'") && d.includes('api.describeItem(body)'));
  assert.ok(d.includes("maxlength: String(DESCRIBE_MAX)"));
  assert.ok(!/window\.confirm/.test(d));
  const app = js('app.js');
  assert.ok(app.includes("go('describe', {})") && app.includes("describeBtn.hidden = !aiOn"));
  assert.ok(app.includes("state.recipe.match.describe ? swapBack(root, p) : autoMatch(root, p)"));
});

test('user facing Describe copy has no em dashes and no colons', () => {
  const d = js('describe.js');
  const strings = [...d.matchAll(/'([^'\n]*[A-Za-z][^'\n]*)'/g)].map((m) => m[1]).filter((s) => /^[A-Z]/.test(s) && /\s/.test(s));
  assert.ok(strings.length > 10);
  for (const s of strings) {
    assert.ok(!s.includes('\u2014'), s);
    assert.ok(!/:\s/.test(s), s);
  }
  const g = GUIDE.find((x) => x.heading === 'Describe a Meal');
  assert.ok(g && g.bullets.length >= 4);
  for (const b of g.bullets) assert.ok(!b.includes('\u2014') && !b.includes(':'), b);
});
