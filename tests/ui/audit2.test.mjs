// Audit 2, phase 4b: pure helpers behind the recipes fixes (Add, the recipe screen, search and the card menu).
import test from 'node:test';
import assert from 'node:assert/strict';
import { matchesQuery, addRecipes, plusLabel, setAmountFormat } from '../../app/static/js/util.js';
import { recipeRowSub, portionInput, portionLine, recipeTotalsText, notCounted, fallbackName, cookedLine } from '../../app/static/js/recipeimport.js';
import { cardMenuItems, ingredientCount } from '../../app/static/js/recipecards.js';

setAmountFormat('fraction');
const units = [{ unit: 'serving', label: 'servings', whole: 4 }, { unit: 'pct', label: '% of recipe', whole: 100 }, { unit: 'g', label: 'g', whole: 600.4 }];
const meal = { id: 1, name: 'Homemade Seitan', servings: 4, kcal: 1182, totals: { kcal: 1182, carbs: 80, protein: 160, fat: 20 }, portions: units,
  cooked: { grams: 600.4, set: false, source: 'claude', estimate: 600.4 }, matched: 3, needed: 4, complete: false, checks: 0, skipped: 0 };
const fmt = (v) => String(Math.round(v));

test('search forgives curly apostrophes, accents and plurals (list B9)', () => {
  assert.equal(matchesQuery("Ann's Seitan Gyros", 'ann’s'), true);
  assert.equal(matchesQuery('Bean Chili', 'Chili beans'), true);
  assert.equal(matchesQuery('Crème Brûlée', 'creme'), true);
  assert.equal(matchesQuery('Pancakes', 'pancake'), true);
  assert.equal(matchesQuery('Bean Chili', 'lentil'), false);
});

test('Add rows say what + logs, and a recipe with nothing matched has no + (list B3, B8)', () => {
  const r = recipeRowSub({ ...meal, log_start: { amount: 68, unit: 'g' } }, fmt);
  assert.equal(r.canLog, true);
  assert.equal(r.text, '68 g · 134 kcal · 3 of 4 matched');
  assert.equal(r.label, 'Log 68 g of Homemade Seitan');
  assert.equal(recipeRowSub({ ...meal, complete: true, matched: 4 }, fmt).text, '1 serving · 296 kcal');
  assert.equal(recipeRowSub({ ...meal, matched: 0 }, fmt).canLog, false);
  assert.equal(plusLabel('Soup', '1 serving'), 'Log 1 serving of Soup');
});

test('Add lists other people\'s shared recipes only once I have logged them (list B6)', () => {
  const list = [{ id: 1, mine: true }, { id: 2, mine: false, counts: {} }, { id: 3, mine: false, counts: { lunch: 2 } }];
  assert.deepEqual(addRecipes(list).map((m) => m.id), [1, 3]);
});

test('the card menu offers Match Ingredients in place of Log when nothing is matched (list B8)', () => {
  assert.deepEqual(cardMenuItems({ ...meal, matched: 0, can_edit: true }, true).map((x) => x.key), ['match', 'cooking', 'photo', 'duplicate', 'delete']);
  assert.equal(cardMenuItems({ ...meal, can_edit: true }, true)[0].key, 'log');
  assert.equal(ingredientCount({ item_count: 7 }), 7);  // the light list has no items
});

test('one Amount box reads 50%, 68 g and 1/2 (screen P5)', () => {
  assert.deepEqual(portionInput('50%', units), { amount: 50, unit: 'pct' });
  assert.deepEqual(portionInput('68 g', units), { amount: 68, unit: 'g' });
  assert.deepEqual(portionInput('68g', units), { amount: 68, unit: 'g' });
  assert.deepEqual(portionInput('1/2', units), { amount: 0.5, unit: null });
  assert.deepEqual(portionInput('1 1/2 servings', units), { amount: 1.5, unit: 'serving' });
  assert.equal(portionInput('2 cups', units), null);  // a unit this recipe cannot log in is never misread
  assert.equal(portionInput('soup', units), null);
});

test('the live portion line and the header total (screen P4, B10)', () => {
  assert.equal(portionLine(meal, 68, 'g', fmt), '68 g of about 600 g · 134 kcal, 9 g carbs, 18 g protein, 2 g fat');
  assert.equal(portionLine(meal, 1, 'serving', fmt), '1 serving · 296 kcal, 20 g carbs, 40 g protein, 5 g fat');
  assert.equal(portionLine(meal, 0, 'g', fmt), '');
  assert.equal(recipeTotalsText(meal, fmt), ' servings · 1182 kcal in all · 296 per serving');
  assert.equal(cookedLine(meal, 185, 'g'), '185 g of about 600 g');
});

test('to taste lines never count as missing, and a recipe with no name gets one (screen P9, import B7)', () => {
  assert.equal(notCounted({ needed: 4, matched: 3, items: [1, 2, 3, 4, 5] }), 1);
  assert.equal(notCounted({ needed: 3, matched: 3, items: [1, 2, 3, 4] }), 0);
  assert.equal(fallbackName('https://www.example.com/x', new Date(2026, 11, 2)), 'Recipe from example.com');
  assert.equal(fallbackName(null, new Date(2026, 11, 2)), 'Recipe of Dec 2');
});
