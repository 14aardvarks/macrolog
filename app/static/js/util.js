// Pure helpers. No DOM access, safe to import from node.

export const MEALS = ['breakfast', 'lunch', 'dinner', 'snack', 'dessert'];
export const MEAL_LABELS = { breakfast: 'Breakfast', lunch: 'Lunch', dinner: 'Dinner', snack: 'Snack', dessert: 'Dessert', none: 'No meal' };

// Parse "1,5" or "1.5" or " 2 " into a number. Returns null for anything that is not a plain decimal.
export function parseDecimal(text) {
  if (typeof text === 'number') return Number.isFinite(text) ? text : null;
  const s = String(text == null ? '' : text).trim().replace(/\s+/g, '').replace(',', '.');
  if (!/^-?(\d+\.?\d*|\.\d+)$/.test(s)) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

const UNICODE_FRACTIONS = {
  '\u00bd': [1, 2], '\u00bc': [1, 4], '\u00be': [3, 4], '\u2153': [1, 3], '\u2154': [2, 3],
  '\u2155': [1, 5], '\u2156': [2, 5], '\u2157': [3, 5], '\u2158': [4, 5], '\u2159': [1, 6], '\u215a': [5, 6],
  '\u215b': [1, 8], '\u215c': [3, 8], '\u215d': [5, 8], '\u215e': [7, 8],
};

// Amount typed by a person: "1.5", "1,5", "1/2", "1 1/2", "1\u00bd", "\u00be". Returns a number, or null when it is not an amount.
// Zero is allowed here (callers decide); negatives, empty text, "1/0" and words give null.
export function parseAmount(text) {
  if (typeof text === 'number') return Number.isFinite(text) && text >= 0 ? text : null;
  let s = String(text == null ? '' : text).trim().replace(/\s+/g, ' ');
  if (!s) return null;
  const plain = /\d \d/.test(s) ? null : parseDecimal(s);  // "1 2" is not twelve
  if (plain != null) return plain >= 0 ? plain : null;
  const frac = (num, den) => (den > 0 ? num / den : null);
  let m = /^(?:(\d+)\s*)?([\u00bc-\u00be\u2150-\u215e])$/.exec(s);  // "3", "1\u00bd", "1 \u00bd", "\u00bd"
  if (m && UNICODE_FRACTIONS[m[2]]) {
    const [n, d] = UNICODE_FRACTIONS[m[2]];
    return (m[1] ? Number(m[1]) : 0) + n / d;
  }
  m = /^(\d+)\s*\/\s*(\d+)$/.exec(s);  // "1/2"
  if (m) return frac(Number(m[1]), Number(m[2]));
  m = /^(\d+) (\d+)\s*\/\s*(\d+)$/.exec(s);  // "1 1/2"
  if (m) {
    const f = frac(Number(m[2]), Number(m[3]));
    return f == null ? null : Number(m[1]) + f;
  }
  return null;
}

// "2x", "2 x", "1/2x", "2 servings", "1 serving", "2 srv" (v97, logging audit P13): that many label servings, whatever unit the
// picker shows. Returns the number, or null when the text is not such a shortcut (plain amounts go through parseAmount).
export function servingShortcut(text) {
  const m = /^(.*?)\s*(x|\u00d7|servings?|srv|servs?)$/i.exec(String(text == null ? '' : text).trim());
  if (!m || !m[1]) return null;
  const n = parseAmount(m[1]);
  return n != null && n > 0 ? n : null;
}

export function roundTo(n, decimals) {
  const f = Math.pow(10, decimals);
  return Math.round((n + Number.EPSILON * Math.sign(n)) * f) / f;
}

// "12.5", "12", "0.125". Trims trailing zeros. null and NaN give an empty string.
export function fmtNum(n, maxDecimals = 1) {
  if (n == null || !Number.isFinite(n)) return '';
  const s = roundTo(n, maxDecimals).toFixed(maxDecimals);
  return s.indexOf('.') < 0 ? s : s.replace(/0+$/, '').replace(/\.$/, '');
}

// Amount for display and typing. Up to 3 decimals so 0.125 cup stays exact.
export function fmtAmount(n) { return fmtNum(n, 3); }

// ---------- serving and percent display ----------

export const SERVING = 'serving';
export const PCT = 'pct';
const SERVING_UNIT = SERVING;
const PCT_UNIT = PCT;

// Friendly cooking fractions, as numerators over denominators. Thirds, quarters and eighths only: no fifths or sixths.
const BASE_FRACTIONS = [[0, 1], [1, 8], [1, 4], [1, 3], [1, 2], [2, 3], [3, 4], [1, 1]];
const MEASURE_FRACTIONS = [[0, 1], [1, 8], [1, 4], [3, 8], [1, 3], [1, 2], [5, 8], [2, 3], [3, 4], [7, 8], [1, 1]];

// Nearest cooking fraction for any amount: 0.3125 -> "1/3", 1.34 -> "1 1/3", 2.5 -> "2 1/2", 0.05 -> "1/8" (never 0 for a positive
// amount). measure adds 3/8, 5/8 and 7/8 for cup, tbsp, tsp and fl oz. null only for negatives and non-numbers.
export function fractionText(n, measure = false) {
  if (!Number.isFinite(n) || n < 0) return null;
  if (n === 0) return '0';
  const set = measure ? MEASURE_FRACTIONS : BASE_FRACTIONS;
  let whole = Math.floor(n + 1e-9);
  const rest = Math.max(0, n - whole);
  let best = set[0];
  for (const f of set) if (Math.abs(rest - f[0] / f[1]) < Math.abs(rest - best[0] / best[1]) - 1e-12) best = f;
  if (best[0] === best[1]) { whole += 1; best = set[0]; }
  if (best[0] === 0) return whole ? String(whole) : '1/8';
  return (whole ? whole + ' ' : '') + best[0] + '/' + best[1];
}

// Useful decimal for a cooking amount: at most 2 places, 1 when that is close enough (0.313 -> "0.3", 0.25 -> "0.25", 0.33 -> "0.33",
// 1.5 -> "1.5"), 1 place from 10 up, never "0" for a positive amount (0.001 -> "0.01").
export function decimalText(n) {
  if (!Number.isFinite(n)) return '';
  if (n === 0) return '0';
  if (n < 0) return fmtNum(n, 2);
  if (n >= 10) return fmtNum(n, 1);
  const one = roundTo(n, 1);
  if (one > 0 && Math.abs(n - one) <= 0.015) return fmtNum(one, 1);
  return fmtNum(Math.max(roundTo(n, 2), 0.01), 2);
}

// How amounts are shown: 'fraction' (1/4, 1 1/2) or 'decimal' (0.25, 1.5). Set from the user's setting.
// Fractions apply to servings, cooking measures and counts (fractionUnit); metric, weights and percent always show decimals.
// Typing accepts both whatever this is.
let amountFormat = 'fraction';
export function setAmountFormat(f) { amountFormat = f === 'decimal' ? 'decimal' : 'fraction'; }
export function getAmountFormat() { return amountFormat; }

// Package units (can, stick) and fuzzy units (clove, pinch): structured units the server knows (units.PACKAGE_UNITS, FUZZY_UNITS).
// They stay on a recipe line ("2 cloves garlic", never "garlic cloves") and convert only through a printed size or the label's own word.
export const PACKAGE_UNITS = ['can', 'jar', 'bottle', 'bag', 'box', 'packet', 'package', 'carton', 'stick'];
export const FUZZY_UNITS = ['clove', 'slice', 'bunch', 'head', 'sprig', 'pinch', 'dash', 'handful', 'piece', 'fillet', 'rib', 'stalk'];
export const COUNTISH = [...PACKAGE_UNITS, ...FUZZY_UNITS];
export const isCountish = (unit) => COUNTISH.indexOf(unit) >= 0;
// The only units a recipe unit picker offers (issue #55): weights and volumes. Count, package and fuzzy units are never a choice; a row
// that already holds one keeps it as an extra option (dom.js unitControl), so nothing is lost.
export const RECIPE_UNITS = ['g', 'kg', 'oz', 'lb', 'ml', 'l', 'floz', 'cup', 'tbsp', 'tsp'];
export const isMeasureUnit = (unit) => RECIPE_UNITS.indexOf(unit) >= 0;
const COUNTISH_ALIASES = { pkg: 'package', pkgs: 'package', pk: 'package', pack: 'package', pkt: 'packet', pc: 'piece', pcs: 'piece', filet: 'fillet', tin: 'can' };
COUNTISH.forEach((u) => { COUNTISH_ALIASES[u] = u; });

// "2 cloves", "3 pinches", "2 boxes" after an amount above 1: a simple plural for package and fuzzy units only. fl oz is spelled out,
// every other unit stays as it is ("2 cup", a typed "Shell").
export function unitWord(unit, n) {
  const u = unit == null ? '' : String(unit);
  if (u === 'floz') return 'fl oz';
  if (isCountish(u) && Number(n) > 1) return u + (/(s|sh|ch|x|z)$/.test(u) ? 'es' : 's');
  return u;
}

// Free text unit to the server's canonical name: "Cups" -> cup, "tablespoons" -> tbsp, "fl oz" -> floz, "grams" -> g,
// "%" -> pct. Count words come back lowercase and singular ("cloves" -> clove). Empty gives ''.
const UNIT_ALIASES = {
  g: 'g', gm: 'g', gr: 'g', gram: 'g', gramme: 'g', kg: 'kg', kilo: 'kg', kilogram: 'kg', mg: 'mg', milligram: 'mg', mcg: 'mcg',
  oz: 'oz', ounce: 'oz', lb: 'lb', lbs: 'lb', pound: 'lb', ml: 'ml', milliliter: 'ml', millilitre: 'ml', l: 'l', liter: 'l', litre: 'l',
  floz: 'floz', 'fl oz': 'floz', 'fluid ounce': 'floz', 'fluid oz': 'floz', cup: 'cup', c: 'cup',
  tbsp: 'tbsp', tbs: 'tbsp', tbl: 'tbsp', tablespoon: 'tbsp', tsp: 'tsp', teaspoon: 'tsp',
  serving: SERVING_UNIT, svg: SERVING_UNIT, '%': PCT_UNIT, pct: PCT_UNIT, percent: PCT_UNIT, '% of serving': PCT_UNIT,
  ...COUNTISH_ALIASES,
};
export function canonUnit(unit) {
  const raw = String(unit == null ? '' : unit).trim();
  if (raw === 'T') return 'tbsp';
  if (raw === 't') return 'tsp';
  const t = raw.toLowerCase().replace(/[.,()]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!t) return raw.indexOf('%') === 0 ? PCT_UNIT : '';
  if (UNIT_ALIASES[t]) return UNIT_ALIASES[t];
  const one = t.split(' ').map((w) => (/(ss|sh|ch|x|z)es$/.test(w) ? w.slice(0, -2) : /[^s]s$/.test(w) && w.length > 2 ? w.slice(0, -1) : w)).join(' ');
  return UNIT_ALIASES[one] || UNIT_ALIASES[t.replace(/ /g, '')] || one;
}

// ---------- custom units ----------
// A unit control offers the known units and Custom, which reveals a text box for the user's own word (shell, scoop, to taste).
// Empty stays blank. Typed units are kept as typed.
export const CUSTOM_UNIT = '__custom__';
export const CUSTOM_UNIT_LABEL = 'Custom';
export const CUSTOM_UNIT_MAX = 30;
export const CUSTOM_UNIT_HINT = 'shell, scoop, splash';
// The picker's note for a typed unit on a food whose label is a measure: no count weight is known (issue #45).
export const CUSTOM_NO_WEIGHT = sentence('No standard weight found. Each counts as one label serving');
// A typed unit as it is saved: control characters dropped, spaces tidied, at most CUSTOM_UNIT_MAX characters.
export function cleanUnitText(text) {
  return String(text == null ? '' : text).replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, CUSTOM_UNIT_MAX).trim();
}
// "Cups" -> cup, "Count" -> count and a typed word as typed ("Pinch" stays Pinch). Blank, "-" and "none" give ''.
export function unitToSave(text) {
  const t = cleanUnitText(text);
  if (!t || t === '-' || t.toLowerCase() === 'none') return '';
  const c = canonUnit(t);
  return KNOWN_UNITS.indexOf(c) >= 0 ? c : t;
}
const KNOWN_UNITS = ['g', 'kg', 'oz', 'lb', 'ml', 'l', 'floz', 'cup', 'tbsp', 'tsp', SERVING_UNIT, PCT_UNIT, 'count', ...COUNTISH];
// The choices of a unit select from food.units: the blank unit is left out (Custom replaces it) and count shows lowercase.
export function unitChoices(units) {
  return (units || []).filter((u) => u.unit !== '').map((u) => ({ value: u.unit, label: u.unit === 'count' ? 'count' : u.label, estimated: !!u.estimated }));
}
// The picker's unit wheel (v98, logging audit P12) starts short: the label unit, the unit in use, serving, g, oz and every unit of
// the food's own (count, slice, clove...), then a More Units row, then Custom last. The rest (% of serving, lb, kg, cups, spoons,
// ml, fl oz, l) waits behind More Units until it is picked. units: the picker's list with Custom (unit '') last. Returns rows that
// are unit objects, or MORE_UNITS. expanded (or nothing to hide) gives every unit in its own order.
export const MORE_UNITS = { more: true, unit: null, label: 'More Units' };
const LATER_UNITS = [PCT_UNIT, 'lb', 'kg', 'l', 'ml', 'floz', 'cup', 'tbsp', 'tsp'];
export function unitRows(units, current, expanded) {
  const list = units || [];
  const label = list.length ? list[0].unit : null;
  const later = (u) => u.unit !== '' && u.unit !== label && u.unit !== current && LATER_UNITS.includes(u.unit);
  if (expanded || !list.some(later)) return list.slice();
  const main = list.filter((u) => !later(u) && u.unit !== '');
  const custom = list.filter((u) => u.unit === '');
  return [...main, MORE_UNITS, ...custom];
}

// True for a typed unit (not blank, not one of the choices).
export function isCustomUnit(unit, choices) {
  return !!unit && !(choices || []).some((c) => c.value === unit);
}

// Units that always show decimals: metric, weights (oz is a weight) and percent. Everything else, servings, cups, spoons,
// fl oz and counts (slice, clove, no unit at all) reads as a tidy fraction in fraction mode.
export const DECIMAL_UNITS = ['g', 'kg', 'mg', 'mcg', 'ml', 'l', 'oz', 'lb', PCT_UNIT];
const MEASURE_UNITS = ['cup', 'tbsp', 'tsp', 'floz'];
export function fractionUnit(unit) { return DECIMAL_UNITS.indexOf(canonUnit(unit)) < 0; }

// The one place an amount becomes text: "1 1/2" or "1.5" for a cup, "30" for grams. In fraction mode a cooking amount always
// rounds to the nearest friendly fraction (0.313 cup shows 1/3); in decimal mode to a short decimal (0.3); weights and metric keep
// their existing rounding.
// Calories and nutrients never come here; they use fmtNum.
export function qtyText(n, unit, format = amountFormat) {
  const x = Number(n);
  if (n == null || !Number.isFinite(x)) return '';
  if (!fractionUnit(unit)) return fmtAmount(x);
  if (format === 'decimal') return decimalText(x);
  return fractionText(x, MEASURE_UNITS.indexOf(canonUnit(unit)) >= 0) || fmtAmount(x);
}

// A serving count as text in the chosen format (or the one passed in).
export function servingText(n, format = amountFormat) { return qtyText(n, SERVING_UNIT, format); }

// Short unit name for lists: "pct" shows as "% of serving".
export function unitLabel(unit) { return unit === PCT ? '% of serving' : unit === 'count' ? 'count' : unit == null ? '' : unit; }

// An ingredient with its amount for lists where the name comes next or alone: count shows no unit word ("3 carrots", never
// "3 count carrots"), every other unit as amountText does ("1 cup flour"). A blank unit counts the same.
export function ingredientText(amount, unit, name) {
  const n = String(name == null ? '' : name).trim();
  const bare = !unit || unit === 'count';
  return bare ? [qtyText(amount, 'count'), n].filter(Boolean).join(' ') : [amountText(amount, unit), n].filter(Boolean).join(' ');
}

// "1/2 serving", "1 serving", "1 1/2 servings", "25% of a serving", "30 g", "1 1/2 cup", "2 slice".
export function amountText(amount, unit, format) {
  const n = Number(amount);
  if (unit === PCT) return fmtAmount(n) + '% of a serving';
  if (unit === SERVING) {
    return servingText(n, format) + (n > 1 ? ' servings' : ' serving');
  }
  return (qtyText(n, unit, format) + ' ' + unitWord(unit, n)).trim();  // a blank unit shows the bare amount; 2 cloves, 1 clove
}

// ---------- picker math ----------

export function stepDecimals(step) {
  let d = 0;
  while (d < 6 && Math.abs(roundTo(step, d) - step) > 1e-9) d++;
  return d;
}

export function clamp(v, lo, hi) { return Math.min(hi, Math.max(lo, v)); }

// Nearest multiple of step, never below one step, free of float noise.
export function snapToStep(v, step) {
  if (!(step > 0)) return v;
  const n = Math.max(1, Math.round(v / step));
  return roundTo(n * step, stepDecimals(step));
}

export const MAX_WHEEL_ITEMS = 600;

// Upper bound for the wheel: room for the current value to double, at least 200 steps, capped.
export function wheelMax(step, value) {
  const wanted = Math.max(200, Math.ceil((value * 2) / step));
  return Math.min(MAX_WHEEL_ITEMS, wanted) * step;
}

// Values step, 2*step ... up to max (inclusive), as clean numbers.
export function valueList(step, max) {
  const d = stepDecimals(step);
  const count = Math.max(1, Math.min(MAX_WHEEL_ITEMS, Math.floor(max / step + 1e-9)));
  const out = [];
  for (let i = 1; i <= count; i++) out.push(roundTo(i * step, d));
  return out;
}

// Index in a valueList of the entry closest to v (clamped).
export function nearestIndex(list, v) {
  let best = 0;
  for (let i = 1; i < list.length; i++) if (Math.abs(list[i] - v) < Math.abs(list[best] - v)) best = i;
  return best;
}

export const SERVING_MAX = 10;
export const PCT_MAX = 500;

// Row text on the amount wheel: the same rule as everywhere else (qtyText).
export function amountLabel(unit, v, format) { return qtyText(v, unit, format); }

// Values for the amount wheel of one unit: its step up to a sensible top (10 servings, 500 percent, else wheelMax).
export function amountValues(unit, step, value) {
  if (unit === SERVING) return valueList(step, SERVING_MAX);
  if (unit === PCT) return valueList(step, PCT_MAX);
  return valueList(step, wheelMax(step, Number(value) > 0 ? Number(value) : 0));
}

// Make sure v is a row: returns { values, index }. A value that is not on the list is inserted in order, so it stays selected.
export function withValue(values, v) {
  const i = values.findIndex((x) => Math.abs(x - v) < 1e-9);
  if (i >= 0) return { values: values.slice(), index: i };
  const at = values.findIndex((x) => x > v);
  const index = at < 0 ? values.length : at;
  const out = values.slice();
  out.splice(index, 0, v);
  return { values: out, index };
}

// Which row a scroll offset lands on.
export function indexFromScroll(scrollTop, rowHeight, length) {
  return clamp(Math.round(scrollTop / rowHeight), 0, Math.max(0, length - 1));
}

// ---------- day view ----------

// Group entries by meal in a fixed order. Empty groups are dropped. Entries without a meal go last.
export function groupByMeal(entries, otherLabel = 'No meal') {
  const groups = MEALS.map((m) => ({ meal: m, label: MEAL_LABELS[m], entries: [], kcal: 0 }));
  const other = { meal: null, label: otherLabel, entries: [], kcal: 0 };
  for (const e of entries || []) {
    const g = groups.find((x) => x.meal === e.meal) || other;
    g.entries.push(e);
    g.kcal += Number(e.kcal) || 0;
  }
  return [...groups, other].filter((g) => g.entries.length).map((g) => ({ ...g, kcal: roundTo(g.kcal, 1) }));
}

// Rows of a checklist: {checked, amount (typed text), food_id, unit, name}. Only checked rows count.
// Returns {items} or {error}.
export function checkedItems(rows) {
  const items = [];
  for (const r of rows) {
    if (!r.checked) continue;
    const a = parseAmount(r.amount);
    if (a == null || a <= 0) return { error: 'Check the amount for ' + r.name + '.' };
    items.push({ food_id: r.food_id, amount: a, unit: r.unit });
  }
  return items.length ? { items } : { error: 'Tick at least one item.' };
}

// Text for an amount box: follows the fraction/decimal setting for the unit (qtyText). Typing accepts both.
export const rowAmountText = (amount, unit) => qtyText(amount, unit);

// An amount box shows rounded text (0.4 cup reads 3/8), so the stored number must survive reopening and saving. amountBoxValue gives
// the exact number the box was filled from while its text is still what was shown, and otherwise parses what was typed (fractions
// like 1 1/2, 1/3 and decimals). A blank or unreadable box gives null.
export function amountBoxValue(text, shownText, exact) {
  const n = Number(exact);
  if (exact != null && exact !== '' && Number.isFinite(n) && String(text == null ? '' : text).trim() === String(shownText == null ? '' : shownText).trim()) return n;
  return parseAmount(text);
}

// The same rule for one live box: set() records the exact number and the text shown for it (returns the text to put in the box),
// value(boxText) reads it back. read(boxText) gives the exact number while the text is unchanged, else the raw text for parseAmount.
export function amountMemo(n, unit, format) {
  let exact = null;
  let shown = '';
  const memo = {
    keep(num, text) { exact = num == null || !Number.isFinite(Number(num)) ? null : Number(num); shown = String(text == null ? '' : text); return shown; },
    set(num, u, f) { return memo.keep(num, qtyText(num, u, f)); },
    shown: () => shown,
    exact: () => exact,
    value: (text) => amountBoxValue(text, shown, exact),
    read: (text) => { const v = amountBoxValue(text, shown, exact); return v !== null && v === exact ? exact : text; },
  };
  if (n !== undefined) memo.set(n, unit, format);
  return memo;
}

// Rows of the recipe screen are kept as drafts {checked, amount (text), unit} while the picker is open.
// Returns a copy with row i set to the picked amount and unit and ticked. Other rows are untouched.
export function applyRowPick(draft, i, amount, unit) {
  return draft.map((r, k) => (k === i ? { ...r, checked: true, amount: rowAmountText(amount, unit), exact: amount, shown: rowAmountText(amount, unit), unit } : { ...r }));
}

// A draft is only restored when it was saved for this recipe, from this point in the history, and has one row per item.
export const draftFits = (draft, mealId, depth, count) =>
  !!draft && draft.mealId === mealId && draft.depth === depth && Array.isArray(draft.rows) && draft.rows.length === count;

// Save as recipe is allowed with at least one ticked row and a non-empty name.
export const canSaveRecipe = (ticked, name) => ticked > 0 && String(name || '').trim() !== '';

// ---------- meal filter on the Add screen ----------

export const MEAL_FILTERS = ['all', ...MEALS];
export const MEAL_FILTER_LABELS = { all: 'All', ...MEAL_LABELS };

// Add's lists are never filtered by meal (v88): a breakfast favorite still shows at 3 pm, just lower down. Favorites and recipes
// carry meals (their tags) and counts ({meal: times logged}); an item may instead carry meal (a string). For the meal of the moment
// (the Default Meal setting or the time of day) items logged most often as that meal come first, then items tagged with it, then
// untagged ones, then the rest; ties keep their order. Anything but a known meal keeps the order. Never changes the input.
export function sortByMeal(items, meal) {
  const list = (items || []).slice();
  if (!MEALS.includes(meal)) return list;
  const count = (it) => (it.counts && it.counts[meal]) || 0;
  const rank = (it) => {
    const tags = Array.isArray(it.meals) ? it.meals : it.meal ? [it.meal] : [];
    return tags.includes(meal) ? 0 : tags.length ? 2 : 1;
  };
  return list.map((it, i) => ({ it, i })).sort((x, y) => count(y.it) - count(x.it) || rank(x.it) - rank(y.it) || x.i - y.i).map((x) => x.it);
}

// One tap logging (v90). The toast after a + on an Add row: 'Logged "Oatmeal" (1 cup) to Breakfast.', without the meal part
// when there is none, and the + button's accessible name.
export function loggedText(name, amount, meal) {
  const a = String(amount || '').trim();
  return 'Logged "' + String(name || 'it') + '"' + (a ? ' (' + a + ')' : '') + (MEALS.includes(meal) ? ' to ' + MEAL_LABELS[meal] : '') + '.';
}
export const plusLabel = (name, what) => (what ? 'Log ' + what + ' of ' + String(name || 'this') : 'Log ' + String(name || 'this') + ' now');

// The recipes Add lists with an empty box (audit 2, list B6): mine, and other people's shared ones only once I have logged them.
// Typing finds every recipe I can see.
export const addRecipes = (meals) => (meals || []).filter((m) => m.mine !== false || Object.values(m.counts || {}).some((n) => Number(n) > 0));

// Add's one list (v91): favorites, recently logged foods and recipes in one list, sorted by use. Each item is
// { kind: 'food', key, it (a /api/quick item), fav } or { kind: 'recipe', key, rec }. A food in both favorites and recent shows
// once, as a favorite. Order: times logged as the meal of the moment, then times logged at all, then tagged with this meal,
// then favorites, then the most recent (recent foods and recipes interleave by their own recency, favorites never logged last).
export function addListItems(favorites, recent, recipes, meal) {
  const out = [];
  const byFood = new Map();
  (recent || []).forEach((it, i) => {
    const x = { kind: 'food', key: 'f' + it.food.id, it, fav: false, counts: it.counts || {}, tags: [], order: i };
    byFood.set(it.food.id, x);
    out.push(x);
  });
  (favorites || []).forEach((it, i) => {
    const had = byFood.get(it.food.id);
    if (had) { had.fav = true; had.tags = it.meals || []; had.it = { ...had.it, meals: it.meals }; return; }
    out.push({ kind: 'food', key: 'f' + it.food.id, it, fav: true, counts: it.counts || {}, tags: it.meals || [], order: 100000 + i });
  });
  (recipes || []).forEach((rec, i) => out.push({ kind: 'recipe', key: 'r' + rec.id, rec, fav: false, counts: rec.counts || {}, tags: rec.meals || [], order: i }));
  const total = (x) => Object.values(x.counts).reduce((a, n) => a + (Number(n) || 0), 0);
  const here = (x) => (MEALS.includes(meal) && Number(x.counts[meal])) || 0;
  const tagged = (x) => (MEALS.includes(meal) && x.tags.includes(meal) ? 1 : 0);
  return out.map((x, i) => ({ x, i })).sort((a, b) => here(b.x) - here(a.x) || total(b.x) - total(a.x) || tagged(b.x) - tagged(a.x)
    || Number(b.x.fav) - Number(a.x.fav) || a.x.order - b.x.order || a.i - b.i).map(({ x }) => ({ kind: x.kind, key: x.key, it: x.it, rec: x.rec, fav: x.fav }));
}

// Yesterday's items (/api/quick/yesterday) as one group per meal, the meal of the moment first, then breakfast..dessert, no meal last.
export function yesterdayMeals(items, meal) {
  const groups = groupByMeal(items, 'No meal');
  return groups.map((g, i) => ({ g, i })).sort((a, b) => Number(b.g.meal === meal) - Number(a.g.meal === meal) || a.i - b.i).map((x) => x.g);
}
// other: Add serves a day that is not today (v106), so the meals are of the day before that day.
export const yesterdayTitle = (meal, other) => (other ? 'Day Before, ' + (MEALS.includes(meal) ? MEAL_LABELS[meal] : 'No Meal')
  : MEALS.includes(meal) ? 'Yesterday\'s ' + MEAL_LABELS[meal] : 'Yesterday, No Meal');
// Log All (v91) and the one tap suggestion on Today.
export const logItemsLabel = (n) => 'Log ' + n + (n === 1 ? ' Item' : ' Items');
export function loggedAllText(n, meal) {
  return 'Logged ' + plural(n, 'item') + (MEALS.includes(meal) ? ' to ' + MEAL_LABELS[meal] : '') + '.';
}
export const sameMealText = (meal) => 'Same ' + (MEALS.includes(meal) ? MEAL_LABELS[meal].toLowerCase() : 'meal') + ' as yesterday?';

// Paging for long lists: the first `shown` items and how many are left.
export const PAGE_SIZE = 20;
export function pageOf(items, shown) {
  const list = items || [];
  return { items: list.slice(0, shown), more: Math.max(0, list.length - shown) };
}

// Refresh Nutrients. A food can be looked up again with a source id (Open Food Facts or USDA) or a barcode.
export const REFRESH_CAP = 10;
export function missingMicros(food) {
  return MICROS.filter((m) => !food || food[m.key] == null).map((m) => m.key);
}
export function canLookUp(food) {
  if (!food) return false;
  const sid = String(food.source_id == null ? '' : food.source_id).trim();
  if ((food.source === 'off' && sid) || (food.source === 'fdc' && /^\d+$/.test(sid))) return true;
  return String(food.barcode == null ? '' : food.barcode).replace(/\D/g, '').length >= 8;
}
// Calories the server worked out from the macros because the source had none (food, entry or recipe row with kcal_estimated).
export const KCAL_ESTIMATE_CUE = 'Estimated From Macros';
export function kcalEstimated(x) { return !!x && x.kcal_estimated === true; }
// Shows the button only when the food can be looked up and has a blank nutrient or estimated calories.
export function canRefresh(food) { return canLookUp(food) && (missingMicros(food).length > 0 || kcalEstimated(food)); }
// The first `cap` foods worth refreshing, and how many more were left for another click.
export function refreshTargets(foods, cap = REFRESH_CAP) {
  const all = (foods || []).filter(canRefresh);
  return { todo: all.slice(0, cap), left: Math.max(0, all.length - cap) };
}
// Logged foods from GET /api/foods/missing-nutrients. ids already checked in this visit (done) are skipped, so tapping again
// continues instead of asking the same foods twice. total is every food still to check, todo the next batch, left the rest.
export function pendingPlan(ids, done, cap = REFRESH_CAP) {
  const all = (ids || []).filter((id) => !done || !done.has(id));
  return { todo: all.slice(0, cap), left: Math.max(0, all.length - cap), total: all.length };
}
// The line shown above the button: how many foods the next tap checks.
export function planText(plan, cap = REFRESH_CAP) {
  const word = (n) => n + (n === 1 ? ' food' : ' foods');
  if (!plan.total) return 'No logged foods need a refresh';
  return plan.total > cap ? cap + ' of ' + word(plan.total) + ' will be checked now' : word(plan.total) + ' will be checked';
}
// Summary after a Refresh All Missing run. checked foods asked, filled values added, failed errors, stopped says a rate limit ended the run early.
export function bulkSummary({ checked, filled, failed, left, stopped, byClaude, note }) {
  const word = (n, one, many) => n + ' ' + (n === 1 ? one : many);
  const parts = ['Checked ' + word(checked, 'food', 'foods') + ' and filled ' + word(filled, 'value', 'values')
    + (byClaude ? ' (' + byClaude + ' estimated by Claude)' : '')];
  if (note) parts.push(note);
  if (failed) parts.push(word(failed, 'food', 'foods') + ' could not be refreshed');
  if (stopped) parts.push('Stopped at the rate limit, try again later');
  else if (left) parts.push(word(left, 'food', 'foods') + ' left, tap again to continue');
  return parts.join('. ');
}

// The tag set after tapping a meal chip, in breakfast to dessert order.
export function toggleMeal(meals, meal) {
  const set = new Set(meals || []);
  if (set.has(meal)) set.delete(meal); else set.add(meal);
  return MEALS.filter((m) => set.has(m));
}

// "lunch" for a meal, '' for All.
export function mealWord(meal) { return MEALS.includes(meal) ? MEAL_LABELS[meal].toLowerCase() : ''; }

// Ends a sentence with a period when it has no closing mark yet. Short fragments (under 4 words) are left alone.
// Used for text the server sends.
export function sentence(text) {
  const t = String(text == null ? '' : text).trim();
  return t && t.split(/\s+/).length >= 4 && !/[.?!\u2026]$/.test(t) ? t + '.' : t;
}

// "1 item", "2 items". Counts of things shown in lists use this, so a single one never reads "1 items".
export function plural(n, one, many = one + 's') { return n + ' ' + (n === 1 ? one : many); }

// Where a food came from. The stored values are off, fdc, custom and ai (a barcode is only how a food was found, not a source).
const SOURCE_LABELS = { off: 'Open Food Facts', fdc: 'USDA', custom: 'Custom', ai: 'Claude' };
export function sourceLabel(source) { return Object.prototype.hasOwnProperty.call(SOURCE_LABELS, source) ? SOURCE_LABELS[source] : ''; }
// Claude values are estimates read from a photo, so only they carry a note. Regular search results never do.
export function isEstimate(source) { return source === 'ai'; }

// Text for an empty list. kind is favorites, yesterday or recipes. hasAny says the unfiltered list had items.
// The empty list text on Add. Lists are never filtered by meal (v88), so it only says the list is empty and how to fill it.
export function emptyText(kind) {
  if (kind === 'yesterday') return 'Nothing from yesterday.';
  if (kind === 'recent') return 'No past foods yet. Foods you log show up here.';
  if (kind === 'recipes') return 'No saved recipes. Make one on the Recipes tab, or use "Save As Recipe" in a meal\'s menu on Today.';
  if (kind === 'all') return 'Foods you log, star or save as recipes show up here. Search or scan to start.';
  return 'No favorites yet. Tap the star on a food to add one.';
}

// Dessert is never guessed: it is only ever chosen by hand.
export function guessMeal(hour) {
  if (hour < 10) return 'breakfast';
  if (hour < 14) return 'lunch';
  if (hour < 17) return 'snack';
  return 'dinner';
}

// ---------- dates ----------

function pad(n) { return String(n).padStart(2, '0'); }

// The client's own calendar date, YYYY-MM-DD.
export function localDate(d = new Date()) {
  return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
}

export function addDays(ymd, n) {
  const [y, m, d] = ymd.split('-').map(Number);
  return localDate(new Date(y, m - 1, d + n, 12));
}

export function dayLabel(ymd, today) {
  if (ymd === today) return 'Today';
  if (ymd === addDays(today, -1)) return 'Yesterday';
  const [y, m, d] = ymd.split('-').map(Number);
  return new Date(y, m - 1, d, 12).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
}

// ---------- the calendar (v106) ----------

const ymdParts = (ymd) => String(ymd).split('-').map(Number);
const noon = (ymd) => { const [y, m, d] = ymdParts(ymd); return new Date(y, m - 1, d, 12); };

// A real YYYY-MM-DD date (2026-02-30 is not).
export function isDate(s) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(s))) return false;
  const [y, m, d] = ymdParts(s);
  const t = new Date(y, m - 1, d, 12);
  return t.getFullYear() === y && t.getMonth() === m - 1 && t.getDate() === d;
}
export const isMonth = (s) => /^\d{4}-(0[1-9]|1[0-2])$/.test(String(s));

// The first day of the week from the browser language, no setting: Sunday (0) where calendars start on Sunday, else Monday (1).
const SUNDAY_REGIONS = ['US', 'CA', 'MX', 'BR', 'JP', 'KR', 'TW', 'HK', 'IL', 'PH', 'IN', 'ZA', 'AU', 'SA', 'TH', 'PE', 'CO', 'VE', 'GT', 'PR'];
const SUNDAY_LANGS = ['en', 'ja', 'ko', 'he', 'hi', 'th'];  // a bare language tag with no region
export function weekStart(lang) {
  const parts = String(lang || 'en-US').replace(/_/g, '-').split('-');
  const region = parts.slice(1).find((p) => /^[A-Za-z]{2}$/.test(p));
  if (region) return SUNDAY_REGIONS.includes(region.toUpperCase()) ? 0 : 1;
  return SUNDAY_LANGS.includes(parts[0].toLowerCase()) ? 0 : 1;
}

// The days of a month view: whole weeks from the week start, 5 or 6 rows (35 or 42 dates), neighbour days included.
export function monthGrid(month, start) {
  const first = month + '-01';
  const back = (noon(first).getDay() - start + 7) % 7;
  const begin = addDays(first, -back);
  const [y, m] = ymdParts(first);
  const len = new Date(y, m, 0).getDate();
  const n = Math.ceil((back + len) / 7) * 7;
  return Array.from({ length: n }, (_, i) => addDays(begin, i));
}
export const monthOf = (ymd) => String(ymd).slice(0, 7);
export function addMonths(month, n) {
  const [y, m] = ymdParts(month + '-01');
  const t = new Date(y, m - 1 + n, 1, 12);
  return t.getFullYear() + '-' + pad(t.getMonth() + 1);
}
export const monthTitle = (month) => noon(month + '-01').toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
export const monthName = (month) => noon(month + '-01').toLocaleDateString(undefined, { month: 'long' });
export const weekdayLetter = (ymd) => noon(ymd).toLocaleDateString(undefined, { weekday: 'narrow' });
export const dayNumber = (ymd) => String(ymdParts(ymd)[2]);

// The week strip's 7 days: the last 7 days ending today while the shown day is one of them, else the 7 days around it.
export function stripDays(viewed, today) {
  const v = viewed || today;
  const back = Math.round((noon(today) - noon(v)) / 864e5);
  const first = back >= 0 && back <= 6 ? addDays(today, -6) : addDays(v, -3);
  return Array.from({ length: 7 }, (_, i) => addDays(first, i));
}
export const shiftDays = (days, n) => days.map((d) => addDays(d, n));

// The level of a day for the ring or dot (the bar rule: ok to 75 percent, near above, over above 100), or null with nothing logged.
export function dayLevel(info, target) {
  if (!info || !info.entries) return null;
  return barState(info.kcal, target).level;
}

// A day cell's accessible name, so color is never the only cue: "Mon, Nov 30, 1458 of 2000 calories, 73 percent, Near Limit".
export function dayCellLabel(ymd, today, info, target) {
  const name = dayLabel(ymd, today) + (ymd === today || ymd === addDays(today, -1) ? ', ' + noon(ymd).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) : '');
  if (!info || !info.entries) return name + ', nothing logged';
  const { cue } = barState(info.kcal, target);
  return name + ', ' + fmtNum(info.kcal, 0) + ' of ' + fmtNum(target, 0) + ' calories, ' + (info.percent ? info.percent.kcal : 0) + ' percent' + (cue ? ', ' + cue : '');
}

// The month summary under the calendar: averages over logged days up to today (a blank day is a missed log, not a fast) and how
// many of the month's days so far were logged and not over the calorie goal. null when no day so far is logged.
export function monthSummary(days, month, today, targets) {
  const [y, m] = ymdParts(month + '-01');
  const len = new Date(y, m, 0).getDate();
  const last = monthOf(today) === month ? Number(today.slice(8)) : today < month ? 0 : len;
  const logged = [];
  for (let i = 1; i <= last; i++) {
    const d = month + '-' + pad(i);
    if (days && days[d] && days[d].entries) logged.push(days[d]);
  }
  if (!logged.length) return null;
  const avg = (k) => logged.reduce((a, x) => a + (x[k] || 0), 0) / logged.length;
  const within = logged.filter((x) => barState(x.kcal, targets && targets.kcal).level !== 'over').length;
  return { logged: logged.length, of: last, within, avg: { kcal: avg('kcal'), protein: avg('protein'), carbs: avg('carbs'), fat: avg('fat') } };
}
export const averageText = (s) => 'Average ' + fmtNum(s.avg.kcal, 0) + ' kcal, ' + fmtNum(s.avg.protein, 0) + ' g protein, '
  + fmtNum(s.avg.carbs, 0) + ' g carbs, ' + fmtNum(s.avg.fat, 0) + ' g fat';
export const loggedDaysText = (s) => 'Logged ' + s.logged + ' of ' + plural(s.of, 'day') + '. ' + s.within + ' within goal.';

// Copy (v106): a meal or the day shown goes to Today, or to Tomorrow while Today is shown. { day, label }.
export function copyTarget(viewed, today) {
  return viewed === today ? { day: addDays(today, 1), label: 'Tomorrow' } : { day: today, label: 'Today' };
}
export const copiedText = (n, label) => 'Copied ' + plural(n, 'item') + ' to ' + label + '.';
export const addingToText = (ymd, today) => 'Adding to ' + dayLabel(ymd, today) + '.';

// Quick Add Calories (v106): the search box holds just a number of calories (1 to 5 digits, kcal or cal after it is fine).
// Barcodes are 8 digits or more, so they never read as calories. The number, or null.
export function quickKcal(text) {
  const m = /^\s*(\d{1,5})\s*(k?cals?)?\s*$/i.exec(String(text == null ? '' : text));
  const n = m ? Number(m[1]) : 0;
  return n > 0 ? n : null;
}
export const quickKcalText = (n) => 'Log ' + n + ' kcal';

// ---------- targets ----------

// "1200 / 3000 (40%)"
export function progressText(value, target, percent, unit = '') {
  return fmtNum(value, 0) + ' / ' + fmtNum(target, 0) + unit + ' (' + (percent == null ? 0 : percent) + '%)';
}

// "1800 left" or "200 over"
export function remainingText(remaining, unit = '') {
  if (remaining == null) return '';
  return remaining >= 0 ? fmtNum(remaining, 0) + unit + ' left' : fmtNum(-remaining, 0) + unit + ' over';
}

// Bar fill width, 0..100
export function barWidth(percent) { return clamp(Number(percent) || 0, 0, 100); }

// Bar color level by percent of goal: ok up to and including 75, near above 75, over above 100.
export const NEAR_PERCENT = 75;
export const OVER_PERCENT = 100;
export function barLevel(pct) {
  const p = Number(pct);
  if (!Number.isFinite(p)) return 'ok';
  return p > OVER_PERCENT ? 'over' : p > NEAR_PERCENT ? 'near' : 'ok';
}

// { level, cue } for a bar. No goal (no target, or an unknown total) gives ok and no cue. The percent comes from the exact
// total and target, so rounding for display never moves a bar across a line.
export function barState(total, target) {
  const t = Number(target);
  if (total == null || !(t > 0)) return { level: 'ok', cue: '' };
  const level = barLevel(Number(total) / t * 100);
  return { level, cue: level === 'over' ? 'Over' : level === 'near' ? 'Near Limit' : '' };
}

// ---------- Settings autosave (v101) ----------

// How long a typed box in Settings waits after the last key before it saves. Leaving the box (change or blur) saves at once.
export const AUTOSAVE_MS = 1200;

// Fat % is what carbs and protein leave of 100 (never typed since v101), so the split always totals 100.
export function fatPct(carb, protein) { return roundTo(100 - (Number(carb) || 0) - (Number(protein) || 0), 2); }

// Body for PUT /api/goals from the three typed boxes, or { error } (nothing is saved then). Fat is computed.
export function goalsBody(kcalText, carbText, proteinText) {
  const kcal = parseDecimal(String(kcalText == null ? '' : kcalText));
  const carb = parseDecimal(String(carbText == null ? '' : carbText));
  const protein = parseDecimal(String(proteinText == null ? '' : proteinText));
  if (!(kcal > 0) || kcal > 100000) return { error: 'Enter calories above zero.', field: 'kcal' };
  if (carb == null || carb < 0 || carb > 100) return { error: 'Enter a carbs percent from 0 to 100.', field: 'carb' };
  if (protein == null || protein < 0 || protein > 100) return { error: 'Enter a protein percent from 0 to 100.', field: 'protein' };
  if (carb + protein > 100) return { error: 'Carbs and protein can total at most 100%.', field: 'protein' };
  return { body: { kcal, carb_pct: carb, protein_pct: protein, fat_pct: fatPct(carb, protein) } };
}

// ---------- misc ----------

export function debounce(fn, ms) {
  let t = null;
  const wrapped = (...args) => {
    clearTimeout(t);
    t = setTimeout(() => { t = null; fn(...args); }, ms);
  };
  wrapped.cancel = () => { clearTimeout(t); t = null; };
  return wrapped;
}

// Keep only digits (for typed or scanned barcodes).
export function digitsOnly(s) { return String(s || '').replace(/\D/g, ''); }

// Scale a size so its longest side is at most max. Never enlarges.
export function fitSize(w, h, max) {
  const k = Math.min(1, max / Math.max(w, h));
  return { w: Math.max(1, Math.round(w * k)), h: Math.max(1, Math.round(h * k)) };
}

// ---------- units on the picker ----------

// units: food.units, [{unit, step, default_amount, ...}]. default_amount is one label serving in that unit.
function unitOf(units, name) { return (units || []).find((u) => u.unit === name) || null; }

// Starting unit and amount. A usable preset (quick item, edit, last used) wins, else the package's own serving: def is
// food.default from GET /api/foods/{id} ({amount, unit}, for example 30 g, 1 cup or 2 slice), else the label unit and amount.
// It is never "1 serving" unless the package gives nothing else. serving stays in the unit list.
// A typed unit (pinch, can) that no choice has comes back as unit '' (the Custom choice) with the word.
export function initialPick(units, preset, def) {
  const own = units[0];
  const u = (preset && unitOf(units, preset.unit)) || own;
  const ok = preset && preset.unit === u.unit && Number(preset.amount) > 0;
  if (ok) return { unit: u.unit, amount: Number(preset.amount) };
  const word = preset && preset.unit ? cleanUnitText(preset.unit) : '';
  const custom = word && Number(preset.amount) > 0 && unitOf(units, '');
  if (custom) return { unit: '', amount: Number(preset.amount), word };
  const d = def && unitOf(units, def.unit);
  if (d && Number(def.amount) > 0) return { unit: d.unit, amount: Number(def.amount) };
  return { unit: u.unit, amount: u.default_amount };
}

// Which amount and unit a picker starts from. An edit always keeps its own. A new log starts from the amount a quick item
// carries, else the food's last entry, else (null) the package serving. Always: the Start From My Last Entry switch is gone (v99).
export function startPreset(edit, params, food) {
  if (edit) return params;
  return params && params.unit ? params : (food && food.last) || null;
}

function niceRound(n) { return roundTo(n, Math.abs(n) >= 10 ? 1 : 3); }

// Same quantity in another unit. Falls back to the new unit's default amount when it cannot be worked out.
export function convertAmount(units, amount, from, to) {
  const a = unitOf(units, from);
  const b = unitOf(units, to);
  if (!b) return null;
  if (!a || !(a.default_amount > 0) || !(Number(amount) > 0)) return b.default_amount;
  return niceRound((Number(amount) / a.default_amount) * b.default_amount) || b.default_amount;
}

// The amount in grams, or null when the food has no gram unit.
export function gramsFor(units, amount, unit) {
  const g = unitOf(units, 'g');
  if (!g || unit === 'g') return null;
  const n = convertAmount(units, amount, unit, 'g');
  return n > 0 ? n : null;
}

// ---------- matching a recipe row: amount from the recipe line ----------

const MASS_UNITS = ['g', 'kg', 'oz', 'lb'];
const VOLUME_UNITS = ['ml', 'l', 'floz', 'cup', 'tbsp', 'tsp'];
// Line units that only say "this many of the thing", like a count without a unit ("2 eggs").
export const PLAIN_COUNTS = ['count', 'piece', 'each', 'whole', 'unit', 'item', 'large', 'medium', 'small'];

// The size printed on one package at the start of a line, read like units.printed_size on the server: "1 (15 oz) can black beans",
// "2 (8-ounce) packages cream cheese", "1 stick (113 g) butter", "1 can (14.5 oz) tomatoes", "1 15-oz can". Returns
// { amount, unit, size, sizeUnit, rest } or null (a range, a missing number or a size unit that is not a weight or volume).
const P_NUM = '\\d+(?:[.,]\\d+)?(?:\\s+\\d+/\\d+)?|\\d+/\\d+';
const P_SIZE_UNIT = 'fl\\.?\\s*oz\\.?|fluid\\s+ounces?|ounces?|oz\\.?|pounds?|lbs?\\.?|grams?|g|kilograms?|kg|milliliters?|millilitres?|ml|liters?|litres?|l';
const P_PKG = [...new Set([...COUNTISH.flatMap((u) => [u, u + 's', u + 'es']), 'pkg', 'pkgs', 'pkt', 'tin', 'tins'])].sort((x, y) => y.length - x.length).join('|');
const P_SIZE = '(' + P_NUM + ')\\s*-?\\s*(' + P_SIZE_UNIT + ')';
const PRINTED = [  // [pattern, index of count, size, size unit, package]
  [new RegExp('^\\s*(' + P_NUM + ')\\s*\\(\\s*(?:about\\s+)?' + P_SIZE + '\\s*\\)\\s*(' + P_PKG + ')\\b', 'i'), 1, 2, 3, 4],
  [new RegExp('^\\s*(' + P_NUM + ')\\s+(' + P_PKG + ')\\s*\\(\\s*(?:about\\s+)?' + P_SIZE + '\\s*\\)', 'i'), 1, 3, 4, 2],
  [new RegExp('^\\s*(' + P_NUM + ')\\s+' + P_SIZE + '\\s+(' + P_PKG + ')\\b', 'i'), 1, 2, 3, 4],
];
const SIZE_UNITS = ['g', 'kg', 'oz', 'lb', 'ml', 'l', 'floz'];
function sizeNumber(t) {
  let total = 0;
  for (const part of String(t).replace(',', '.').trim().split(/\s+/)) {
    const f = /^(\d+)\/(\d+)$/.exec(part);
    const v = f ? Number(f[1]) / Number(f[2]) : Number(part);
    if (!Number.isFinite(v)) return null;
    total += v;
  }
  return total > 0 ? total : null;
}
export function printedSize(text) {
  const t = String(text == null ? '' : text);
  for (const [re, n, sz, su, pk] of PRINTED) {
    const m = re.exec(t);
    if (!m) continue;
    const amount = sizeNumber(m[n]);
    const size = sizeNumber(m[sz]);
    const sizeUnit = canonUnit(m[su]);
    const unit = canonUnit(m[pk]);
    if (amount == null || size == null || SIZE_UNITS.indexOf(sizeUnit) < 0 || !isCountish(unit)) return null;
    return { amount, unit, size, sizeUnit, rest: t.slice(m[0].length).replace(/^[\s,]+|[\s,]+$/g, '') };
  }
  return null;
}
// "15 oz", "113 g", "12 fl oz".
export const sizeText = (size, unit) => fmtAmount(size) + ' ' + unitWord(unit, 1);

// A unit that only counts things: blank, count, a plain count word (piece, large), a package or fuzzy unit, or a typed word.
const isCountlike = (u) => !u || PLAIN_COUNTS.indexOf(u) >= 0 || isCountish(u) || KNOWN_UNITS.indexOf(u) < 0;
const isMeasure = (u) => MASS_UNITS.indexOf(u) >= 0 || VOLUME_UNITS.indexOf(u) >= 0 || u === SERVING || u === PCT;

// Amount and unit for a recipe line matched to a food without the picker. Mirrors units.match_amount on the server.
// units: food.units from GET /api/foods/{id} (first entry is the label unit, estimated marks a density estimate).
// pkg: { amount, unit } printed on one package (src.pkg_amount, src.pkg_unit) or null.
// Returns { amount, unit, check } (plus estimated: true for a density estimate, reason when check is true) or null when the line
// has no amount (salt to taste).
// - A printed size makes the line amount x size in that unit and nothing else, so it is exact and never counted twice.
// - The line's own unit when the food reaches it at all, as the picker offers it: same unit, weight to weight, volume to volume,
//   and between the two through the food's own density or an estimate (flagged estimated).
// - A count-like unit converts only where one thing has a known weight: a plain count (no unit, piece, each) uses the label's count
//   word ("2 eggs" -> 2 egg), a package or fuzzy unit only the label's own word, a typed word counts like the label's word.
//   Anything else is one label serving with check true and reason no_weight (no_size for a package unit), never label servings.
// - A count-like unit with a weight on the food (an entry with grams: clove (3 g), can (425 g), large (50 g), from food_units on the
//   server) keeps the line's unit, estimated when that weight is, with its source. Mirrors units.count_row: a size word uses its own
//   entry, else count; a plain count the size the line's name gives (hint, "large eggs"), else count, medium, large, small.
// - A known measure the food cannot reach: one label serving with check true and reason no_convert.
const SIZE_WORDS = ['small', 'medium', 'large'];
export function sizeHint(text) {
  const m = /\b(extra[- ]large|jumbo|large|medium|small)\b/i.exec(String(text || ''));
  if (!m) return null;
  const w = m[1].toLowerCase();
  return SIZE_WORDS.indexOf(w) >= 0 ? w : 'large';
}
export function weightEntry(units, u, hint) {
  if (!units || !units.length) return null;
  const label = units[0].unit;
  if (u && u === label) return null;
  const w = {};
  units.slice(1).forEach((x) => { if (x.grams != null && !(x.unit in w)) w[x.unit] = x; });
  const p = ['each', 'whole', 'item', 'unit'].indexOf(u) >= 0 ? 'count' : (u || '');
  const plain = !p || p === 'count' || PLAIN_COUNTS.indexOf(p) >= 0;
  if (plain && !isCountish(p) && !isMeasure(label)) return null;  // a count word label: the label's own word is exact
  if (SIZE_WORDS.indexOf(p) >= 0) return w[p] || w.count || null;
  if (isCountish(p) && p !== 'piece') return w[p] || null;
  if (p === 'piece' && w.piece) return w.piece;
  if (plain) {
    const s = sizeHint(hint);
    if (s && w[s]) return w[s];
    return w.count || w.medium || w.large || w.small || null;
  }
  return w[p] || null;
}
export function matchAmount(units, amount, unit, pkg, hint) {
  const a = typeof amount === 'number' ? amount : parseAmount(amount);
  if (a == null || !(a > 0) || !units || !units.length) return null;
  const label = units[0];
  const typed = cleanUnitText(unit);
  const u = canonUnit(typed);
  const size = pkg && Number(pkg.amount) > 0 && SIZE_UNITS.indexOf(canonUnit(pkg.unit)) >= 0 ? pkg : null;
  const row = isCountlike(u) ? weightEntry(units, u, hint) : null;
  if (size && isCountlike(u) && !(row && row.source === 'user')) return matchAmount(units, Math.round(a * Number(size.amount) * 1e6) / 1e6, canonUnit(size.unit));
  const check = (reason) => ({ amount: label.default_amount, unit: label.unit, check: true, reason });
  if (isCountlike(u)) {
    if (u && u === label.unit) return { amount: a, unit: label.unit, check: false };
    if (row) return { amount: a, unit: row.unit, check: false, ...(row.estimated ? { estimated: true } : {}), source: row.source };
    if (isMeasure(label.unit)) return check(PACKAGE_UNITS.indexOf(u) >= 0 ? 'no_size' : 'no_weight');
    if (isCountish(u) && PLAIN_COUNTS.indexOf(u) < 0) return check(PACKAGE_UNITS.indexOf(u) >= 0 ? 'no_size' : 'no_weight');
    if (u && KNOWN_UNITS.indexOf(u) < 0 && PLAIN_COUNTS.indexOf(u) < 0) return { amount: a, unit: typed, check: false };
    return { amount: a, unit: label.unit, check: false };
  }
  const hit = units.find((x) => x.unit === u);
  return hit ? { amount: a, unit: u, check: false, ...(hit.estimated ? { estimated: true } : {}) } : check('no_convert');
}

// The amount for a recipe line once a food is picked (issue #55). A line whose weight or volume is an import estimate (line.was:
// the original wording, 3 clove) goes back to that wording when the food knows the unit from a real source: your own weight, USDA,
// Open Food Facts, or the label's own word. Otherwise the line as it is (the estimate). Mirrors recipe_ai.line_pref.
export const TRUSTED_SOURCES = ['user', 'fdc', 'off'];
export function linePick(units, line) {
  const l = line || {};
  const was = l.was && Number(l.was.amount) > 0 ? matchAmount(units, Number(l.was.amount), l.was.unit, null, l.name) : null;
  if (was && !was.check && !was.estimated && (was.source == null || TRUSTED_SOURCES.indexOf(was.source) >= 0)) return was;
  return matchAmount(units, l.amount, l.unit, l.pkg, l.name);
}

// ---------- why an amount needs a check (issue #45) ----------
// reason: no_weight (a count or fuzzy unit with no known weight on the food), no_size (a package unit with no printed size),
// no_convert (a measure the food cannot reach), no_amount (the line gives none), estimated (counted, but from an estimate;
// source density, guess or claude, or the unit weight's source: user, fdc, off, table, ai). Each reads as a short clause after the
// ingredient's name.
export const ESTIMATE_SOURCES = { density: 'a typical density for this food', guess: '1 g per ml, no density known', claude: 'Claude',
  user: 'your own weight for this unit', fdc: 'USDA household measures', off: 'the Open Food Facts package weight',
  table: 'a typical weight table', ai: 'a Claude estimate' };
export function checkReasonText(reason, unit, source) {
  const u = unitWord(unit, 1) || 'this unit';
  if (reason === 'no_weight') return 'no standard weight for ' + u + ', enter grams';
  if (reason === 'no_size') return u + ' size not printed, pick a size or enter grams';
  if (reason === 'no_convert') return 'no ' + u + ' weight for this food';
  if (reason === 'no_amount') return 'amount missing, enter one';
  if (reason === 'estimated') return 'estimated from a typical weight, source ' + (ESTIMATE_SOURCES[source] || ESTIMATE_SOURCES.guess);
  return 'amount could not be worked out, enter one';
}
const capFirst = (t) => (t ? t.charAt(0).toUpperCase() + t.slice(1) : t);
// The disclaimer under an unmatched row whose count, package or fuzzy unit has no known weight (issue #55): it only becomes a weight
// when the matched food has one per item, else it asks for a check. '' when a typical weight is known (reason null).
export function weightReasonLine(reason, unit) {
  if (reason !== 'no_weight' && reason !== 'no_size') return '';
  const u = unitWord(unit, 1) || 'count';
  if (reason === 'no_size') return capFirst(u + ' size not printed, so it shows Check Amount after matching unless the food has a package weight');
  return capFirst('no standard weight for ' + u + ', so it shows Check Amount after matching unless the food has a weight per item');
}
// The reason on its own line: "No standard weight for clove, enter grams".
export const checkReasonLine = (reason, unit, source) => capFirst(checkReasonText(reason, unit, source));
// The reason with the ingredient: "Garlic: no standard weight for clove, enter grams".
export const checkNameLine = (name, reason, unit, source) => capFirst(String(name || 'Ingredient').trim()) + ': ' + checkReasonText(reason, unit, source);

// The rows of a saved recipe that need a check, then the ones counted from an estimate, each { id, check, text }. The unit named is
// the recipe line's own (clove, can, cup).
export function checkList(meal) {
  const out = [];
  const name = (it) => (it.src && it.src.name) || (it.food && it.food.name) || 'Ingredient';
  const lineUnit = (it) => (it.src && it.src.unit) || it.unit;
  const items = ((meal && meal.items) || []).filter((it) => !it.skipped);
  items.filter((it) => it.check).forEach((it) => out.push({ id: it.id, check: true, text: checkNameLine(name(it), it.check_reason || null, lineUnit(it)) }));
  items.filter((it) => !it.check && it.food && it.estimated).forEach((it) => out.push({ id: it.id, check: false,
    text: checkNameLine(name(it), 'estimated', lineUnit(it), it.estimate_source) }));
  return out;
}
// "2 ingredients need a check", "1 ingredient needs a check", or "1 amount is estimated" when only estimates are left; '' for none.
export function checkSummary(list) {
  const n = (list || []).filter((x) => x.check).length;
  const e = (list || []).length - n;
  if (n) return n === 1 ? '1 ingredient needs a check' : n + ' ingredients need a check';
  if (e) return e === 1 ? '1 amount is estimated' : e + ' amounts are estimated';
  return '';
}

// ---------- Estimated Weight tag (issue #45 step 8) ----------
// The source of a line's weight in words. weight_source (the unit row: user, fdc, off, table, ai) comes first, else estimate_source
// (claude, density, guess). "printed" is a size printed on the line (the review screen).
export const WEIGHT_SOURCE_WORDS = { user: 'Your Weight', fdc: 'USDA', off: 'Open Food Facts', table: 'Typical Weight', ai: 'Claude Estimate',
  claude: 'Claude Estimate', density: 'Typical Density', guess: '1 g per ml Guess', printed: 'Printed Size' };
// The tag of a matched row, proposal or recipe log part, or null: shown when the line converts through a unit weight (2 cloves at
// 3 g) or an estimate, and the server gave its grams (weight_grams). { estimated, grams, source, word, label, text }.
export function weightTag(it) {
  if (!it || it.check || it.kind === 'none') return null;
  const g = Number(it.weight_grams);
  if (!(it.weight_grams != null && g > 0) || (it.unit === 'g' && !it.line_estimate)) return null;  // an import estimate in g still shows
  const src = it.estimated ? (it.weight_source === 'ai' || it.estimate_source === 'claude' ? 'claude' : it.weight_source || it.estimate_source || 'guess')
    : it.weight_source;
  if (!src) return null;
  const word = WEIGHT_SOURCE_WORDS[src] || WEIGHT_SOURCE_WORDS.guess;
  const label = it.estimated ? 'Estimated Weight' : 'Weight';
  const grams = fmtNum(g, g >= 10 ? 0 : 1) + ' g';
  return { estimated: !!it.estimated, grams: g, source: src, word, label, text: label + ' ' + grams + ', ' + word };
}
// The estimated rows of a recipe (or a recipe log's parts) for the header: { id, text } with "Garlic: 6 g, Typical Weight".
export function estimateList(meal) {
  const rows = ((meal && (meal.items || meal.parts)) || []).filter((it) => !it.skipped && !it.check);
  const name = (it) => capFirst(String((it.src && it.src.name) || (it.food && it.food.name) || it.name || 'Ingredient').trim());
  const out = [];
  rows.forEach((it) => {
    const t = weightTag(it);
    if (t && t.estimated) out.push({ id: it.id, text: name(it) + ': ' + fmtNum(t.grams, t.grams >= 10 ? 0 : 1) + ' g, ' + t.word });
    else if (it.estimated && (it.food || it.food_id)) out.push({ id: it.id, text: name(it) + ': ' + (WEIGHT_SOURCE_WORDS[it.estimate_source] || WEIGHT_SOURCE_WORDS.guess) });
  });
  return out;
}
export const estimateSummary = (n) => (n ? (n === 1 ? '1 amount is estimated' : n + ' amounts are estimated') : '');
// The import review before matching, from POST /api/units/preview: "Typical weight 3 g per clove (estimate)", "Standard can size
// 425 g (estimate)", or the Check Amount reason. '' for a printed size (pkgNote says it) and every other line.
export function unitPreviewText(p) {
  if (!p || p.source === 'printed') return '';
  if (p.reason) return checkReasonLine(p.reason, p.unit);
  if (!(Number(p.grams) > 0)) return '';
  const g = fmtNum(p.grams, p.grams >= 10 ? 0 : 1) + ' g';
  return p.note ? p.note.replace(/ assumed$/, '') + ' ' + g + ' (estimate)' : 'Typical weight ' + g + ' per ' + unitWord(p.unit, 1) + ' (estimate)';
}
// The grams typed in the tag: a number above 0 and at most 100000, else null.
export function tagGrams(text) {
  const v = parseAmount(String(text == null ? '' : text).trim());
  return v != null && v > 0 && v <= 100000 ? v : null;
}
// "1 cup, 125 g": the matched amount, plus grams when the server knows them and the unit is not grams already.
export function matchedAmountText(amount, unit, grams) {
  const g = Number(grams);
  return amountText(amount, unit) + (grams != null && g > 0 && unit !== 'g' ? ', ' + fmtNum(g, g >= 10 ? 0 : 1) + ' g' : '');
}

// ---------- calorie split chart ----------

export const KCAL_PER_G = { carbs: 4, protein: 4, fat: 9 };
export const MACRO_KEYS = ['carbs', 'protein', 'fat'];

// Share of calories from each macro, as fractions that add to 1. null when there is nothing.
export function macroShares(g) {
  const kc = MACRO_KEYS.map((k) => Math.max(0, Number(g && g[k]) || 0) * KCAL_PER_G[k]);
  const sum = kc[0] + kc[1] + kc[2];
  if (!(sum > 0)) return null;
  return { carbs: kc[0] / sum, protein: kc[1] / sum, fat: kc[2] / sum };
}

// Whole percents that add to exactly 100 (largest remainder).
export function percentParts(shares) {
  if (!shares) return { carbs: 0, protein: 0, fat: 0 };
  const raw = MACRO_KEYS.map((k) => shares[k] * 100);
  const out = raw.map(Math.floor);
  let left = 100 - out.reduce((a, b) => a + b, 0);
  const order = raw.map((v, i) => [v - out[i], i]).sort((a, b) => b[0] - a[0] || a[1] - b[1]);
  for (let i = 0; left > 0 && i < order.length; i++, left--) out[order[i][1]]++;
  return { carbs: out[0], protein: out[1], fat: out[2] };
}

// Whole percents of calories from carbs, protein and fat (sum 100), or null when all three are zero.
export function macroBarParts(g) {
  const shares = macroShares(g);
  return shares ? percentParts(shares) : null;
}

export function macroBarLabel(parts) {
  return 'Carbs ' + parts.carbs + '%, Protein ' + parts.protein + '%, Fat ' + parts.fat + '%';
}

export function polar(cx, cy, r, angle) {
  return { x: roundTo(cx + r * Math.cos(angle), 3), y: roundTo(cy + r * Math.sin(angle), 3) };
}

// SVG path for a ring segment between two angles (radians, clockwise from the +x axis).
export function arcPath(cx, cy, rOuter, rInner, a0, a1) {
  const sweep = clamp(a1 - a0, 0, 2 * Math.PI - 1e-4);
  const end = a0 + sweep;
  const large = sweep > Math.PI ? 1 : 0;
  const o0 = polar(cx, cy, rOuter, a0);
  const o1 = polar(cx, cy, rOuter, end);
  const i1 = polar(cx, cy, rInner, end);
  const i0 = polar(cx, cy, rInner, a0);
  return 'M' + o0.x + ' ' + o0.y + 'A' + rOuter + ' ' + rOuter + ' 0 ' + large + ' 1 ' + o1.x + ' ' + o1.y +
    'L' + i1.x + ' ' + i1.y + 'A' + rInner + ' ' + rInner + ' 0 ' + large + ' 0 ' + i0.x + ' ' + i0.y + 'Z';
}

// Segments starting at the top, going clockwise. Zero shares are dropped.
export function donutSegments(shares) {
  if (!shares) return [];
  let a = -Math.PI / 2;
  const out = [];
  for (const key of MACRO_KEYS) {
    const span = shares[key] * 2 * Math.PI;
    if (span > 0) out.push({ key, start: a, end: a + span });
    a += span;
  }
  return out;
}

// ---------- screens ----------

// Counter for async screens. Only the most recent ticket may touch the page.
export function latestGuard() {
  let n = 0;
  return { next: () => ++n, isLatest: (t) => t === n };
}

// ---------- Claude cost notice ----------

// "0.45 cents", "1 cent", "12 cents", "$1.20". For one request.
export function centsText(usd) {
  if (!Number.isFinite(usd) || usd < 0) return '';
  const cents = usd * 100;
  if (cents >= 100) return '$' + roundTo(usd, 2).toFixed(2);
  const n = cents >= 10 ? roundTo(cents, 0) : roundTo(cents, cents >= 1 ? 1 : 2);
  return fmtNum(n, 2) + (n === 1 ? ' cent' : ' cents');
}

// "$0.12", or "under $0.01" for a tiny positive total. For a month.
export function dollarText(usd) {
  if (!Number.isFinite(usd) || usd < 0) return '';
  if (usd > 0 && usd < 0.005) return 'under $0.01';
  return '$' + roundTo(usd, 2).toFixed(2);
}

// ---------- search source on Add ----------

// The Source choice above the Add search. all = Open Food Facts and USDA (never Claude), ai = one Claude estimate on Search.
export const SEARCH_SOURCES = [
  { value: 'all', label: 'All Sources' }, { value: 'off', label: 'Open Food Facts' },
  { value: 'fdc', label: 'USDA' }, { value: 'ai', label: 'Claude' },
];
export function searchSource(v) { return SEARCH_SOURCES.some((s) => s.value === v) ? v : 'all'; }

export const MAX_AI_TEXT = 200;  // same as ai.MAX_TEXT on the server

// What one search does. remote is true for Enter or a pause after LIVE_MIN characters, false for short text while typing.
// Add passes all, off or fdc since v93 (Claude is the Ask Claude row), so wait, off, long and claude are no longer reached there.
// Returns { kind } where kind is tabs (empty box), barcode (typed digits), search (database search, with source),
// wait (Claude waits for Search), off (Claude is not set up), long (too long for Claude) or claude.
export function searchAction(source, text, remote, aiEnabled) {
  const t = String(text == null ? '' : text).trim();
  if (!t) return { kind: 'tabs' };
  if (/^\d{8,14}$/.test(digitsOnly(t)) && /^[\d\s-]+$/.test(t)) return { kind: 'barcode', code: digitsOnly(t) };
  const src = searchSource(source);
  if (src !== 'ai') return { kind: 'search', source: src, remote: !!remote };
  if (aiEnabled === false) return { kind: 'off' };
  if (!remote) return { kind: 'wait' };
  if (t.length > MAX_AI_TEXT) return { kind: 'long' };
  return { kind: 'claude', text: t };
}

// Message for a search source with nothing (yet) to show.
export function searchHint(source, kind) {
  const src = searchSource(source);
  if (kind === 'wait') return 'Press Search to ask Claude for an estimate.';
  if (kind === 'off') return 'Claude is not set up for you. Add your own Claude key in Settings, or ask the administrator.';
  if (kind === 'long') return 'Keep the description to ' + MAX_AI_TEXT + ' characters or fewer.';
  if (kind === 'none') return 'No results.';
  const where = src === 'all' ? 'Open Food Facts and USDA' : sourceLabel(src);
  return 'Keep typing to search ' + where + '.';  // short: only your own foods were searched so far
}

// Search as you type on Add (v93): the databases are searched from LIVE_MIN characters after a LIVE_MS pause (Enter at once).
export const LIVE_MIN = 3;
export const LIVE_MS = 700;
export const liveRemote = (text) => String(text == null ? '' : text).trim().length >= LIVE_MIN;
// The one tap row that asks Claude for one estimate of the typed text.
export const askClaudeText = (text) => 'Ask Claude about "' + String(text == null ? '' : text).trim() + '"';

// Whether a Claude feature can be used: a key is in use and the administrator allows it. st: /api/ai/status, name: label, lookup or recipe.
export function aiFeature(st, name) {
  return !!(st && st.enabled && !(st.features && st.features[name] === false));
}
// Whether the administrator turned a Claude feature off (as opposed to Claude not being set up).
export function aiFeatureOff(st, name) { return !!(st && st.features && st.features[name] === false); }

// The Default Search Source choices (Settings, Display). Claude is left out when the administrator turned typed search off.
export function searchSources(st) { return aiFeatureOff(st, 'lookup') ? SEARCH_SOURCES.filter((s) => s.value !== 'ai') : SEARCH_SOURCES; }


// ---------- micronutrients and display settings ----------

// Same order and units as the server. kind: 'goal' (aim to reach) or 'limit' (stay under).
export const MICROS = [
  { key: 'fiber', label: 'Fiber', unit: 'g', kind: 'goal' },
  { key: 'sugars', label: 'Sugars', unit: 'g', kind: 'limit' },
  { key: 'saturated_fat', label: 'Saturated Fat', unit: 'g', kind: 'limit' },
  { key: 'sodium', label: 'Sodium', unit: 'mg', kind: 'limit' },
  { key: 'cholesterol', label: 'Cholesterol', unit: 'mg', kind: 'limit' },
  { key: 'potassium', label: 'Potassium', unit: 'mg', kind: 'goal' },
  { key: 'calcium', label: 'Calcium', unit: 'mg', kind: 'goal' },
  { key: 'iron', label: 'Iron', unit: 'mg', kind: 'goal' },
  { key: 'vitamin_d', label: 'Vitamin D', unit: 'mcg', kind: 'goal' },
];

// What the screens show before /api/settings/display answers. Matches the server defaults.
export const DEFAULT_DISPLAY = { show_macros: true, show_micros: true, show_split: true,
  micros_open: false, micros_shown: MICROS.map((m) => m.key), today_view: 'list', recipe_owner: 'mine' };

// The nutrients to list, in order. Empty when the section is switched off.
export function shownMicros(display) {
  const d = display || DEFAULT_DISPLAY;
  if (d.show_micros === false) return [];
  const keep = Array.isArray(d.micros_shown) ? d.micros_shown : DEFAULT_DISPLAY.micros_shown;
  return MICROS.filter((m) => keep.includes(m.key));
}

// A nutrient amount: mg as whole numbers, g and mcg with one decimal. Unknown (null) is a dash, never 0.
export function microValue(v, unit) {
  if (v == null || !Number.isFinite(Number(v))) return '-';
  return fmtNum(Number(v), unit === 'mg' ? 0 : 1);
}

// "12.5 / 28 g" on Today. A day with entries but no data for this nutrient reads "- / 28 g".
export function microText(m, unit) {
  const total = m.total == null && !m.count ? 0 : m.total;
  return microValue(total, unit) + ' / ' + fmtNum(Number(m.target), unit === 'mg' ? 0 : 1) + ' ' + unit;
}

// "2 of 3 foods" when some logged foods have no data for the nutrient, else ''.
export function microNote(m) {
  return m.count > 0 && m.known < m.count ? m.known + ' of ' + m.count + (m.count === 1 ? ' food' : ' foods') : '';
}

// A limit that is passed gets the warning color. Reaching a goal never does.
export function microOver(m) { return m.kind === 'limit' && m.total != null && Number(m.total) > Number(m.target); }

// One nutrient box in Settings (v103): blank hides it ({ hide: true }), a number above 0 and at most 100000 is its target ({ target }),
// anything else is { error: true } and saves nothing.
export function microBox(text) {
  const t = String(text == null ? '' : text).trim();
  if (!t) return { hide: true };
  const v = parseDecimal(t);
  return v > 0 && v <= 100000 ? { target: v } : { error: true };
}

// Toggle one nutrient in the shown list, keeping the fixed order.
export function toggleMicro(shown, key) {
  const set = new Set(shown || []);
  if (set.has(key)) set.delete(key); else set.add(key);
  return MICROS.map((m) => m.key).filter((k) => set.has(k));
}

// ---------- My Foods (was Saved) search and meal filter ----------

export const SAVED_FILTERS = [...MEAL_FILTERS, 'untagged'];
export const SAVED_FILTER_LABELS = { ...MEAL_FILTER_LABELS, untagged: 'Untagged' };

// True when every word of the query appears in the text, ignoring case. An empty query matches everything.
// Search text folded the same way on both sides (audit 2, list B9): lower case, accents dropped, curly quotes as straight ones
// (iOS types Ann’s), and a plural s dropped from words of four letters or more, so "Chili beans" finds Bean Chili.
const foldWord = (w) => (w.length > 3 && /s$/.test(w) && !/(ss|us|is)$/.test(w) ? w.slice(0, -1) : w);
export function searchFold(text) {
  return String(text == null ? '' : text).normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[\u2018\u2019\u02bc`]/g, "'")
    .replace(/[\u201c\u201d]/g, '"').toLowerCase();
}
export function matchesQuery(text, query) {
  const hay = searchFold(text);
  const words = hay.split(/[^a-z0-9']+/).filter(Boolean).map(foldWord);
  return searchFold(query).split(/\s+/).filter(Boolean).every((w) => hay.includes(w) || words.some((x) => x.startsWith(foldWord(w.replace(/[^a-z0-9']/g, '')))));
}

// Saved items (favorites or recipes carry meals, the tag list) by name and meal tag. text(item) gives the searchable text.
// meal: all keeps everything, a meal keeps items tagged with it, untagged keeps items with no tag. Strict: unlike Add,
// an untagged item does not match a meal here, because this screen is where tags are managed.
export function filterSavedItems(items, query, meal, text) {
  return (items || []).filter((it) => {
    if (!matchesQuery(text(it), query)) return false;
    const tags = it.meals || [];
    if (meal === 'untagged') return tags.length === 0;
    return !MEALS.includes(meal) || tags.includes(meal);
  });
}

// ---------- Recipes tab owner filter (shared recipes) ----------

// Mine (the default) is my own recipes, Shared With Me is recipes other users share, All is both. Saved as the Display
// setting recipe_owner. A recipe from the server carries mine (bool), shared (bool) and owner {id, name}.
export const RECIPE_OWNERS = ['mine', 'shared', 'all'];
export const RECIPE_OWNER_LABELS = { mine: 'Mine', shared: 'Shared With Me', all: 'All' };
export const recipeOwner = (v) => (RECIPE_OWNERS.includes(v) ? v : 'mine');
const isMine = (rec) => !rec || rec.mine !== false;

export function filterRecipeOwner(items, owner) {
  const o = recipeOwner(owner);
  return (items || []).filter((rec) => o === 'all' || (o === 'mine') === isMine(rec));
}

// The owner line of a recipe: "Shared by Ann" for someone else's, "Shared" for my own shared one, '' for my private one.
export function ownerText(rec) {
  if (!isMine(rec)) return 'Shared by ' + ((rec.owner && String(rec.owner.name || '').trim()) || 'another user');
  return rec && rec.shared ? 'Shared' : '';
}

// The empty list text for an owner filter with no recipes at all (before search and meal filters).
export function ownerEmptyText(owner) {
  return recipeOwner(owner) === 'shared' ? sentence('No one has shared a recipe with you yet')
    : sentence('No recipes yet. Tap Add Recipe, or use Save As Recipe in a meal\'s menu on Today');
}

// The Recipes tab shows only the filters that apply (v89, shell audit P15). The owner chips (Mine, Shared With Me, All) show once
// any recipe is shared: one of mine that is shared, or one someone shares with me. Without them the list is every recipe I can see.
export function sharingInUse(items) {
  return (items || []).some((rec) => rec && (rec.shared || rec.mine === false));
}

// The meal chips for the tags in use: All, then each meal some recipe is tagged with (meal order), then Untagged when some recipe
// has no tag. Empty (no chip row at all) when no recipe has a tag, since All alone filters nothing.
export function recipeTagFilters(items) {
  const list = items || [];
  const used = MEALS.filter((m) => list.some((rec) => (rec.meals || []).includes(m)));
  if (!used.length) return [];
  return ['all', ...used, ...(list.some((rec) => !(rec.meals || []).length) ? ['untagged'] : [])];
}

// Today's line while the goals are still the defaults (v89): "Daily goal 3000 kcal." before a Change link.
export function goalHintText(kcal) { return 'Daily goal ' + fmtNum(kcal, 0) + ' kcal.'; }

// ---------- Recipes tab sort ----------

export const RECIPE_SORTS = ['recent', 'name', 'used'];
export const RECIPE_SORT_LABELS = { recent: 'Recent', name: 'Name (A to Z)', used: 'Most Used' };

// How many times a recipe was logged, from its per meal counts.
export const recipeUses = (rec) => Object.values((rec && rec.counts) || {}).reduce((a, n) => a + (Number(n) || 0), 0);

// When a recipe was last changed: updated_at, else created_at (both UTC text that sorts as written), else '' (older data).
export const recipeStamp = (rec) => String((rec && (rec.updated_at || rec.created_at)) || '');

// A sorted copy. recent is the last edited first, falling back to created (ties: the highest id, ids only grow), name is A to Z
// ignoring case, used is the most logged first. Ties fall back to name, then id, so the order is stable.
export function sortRecipes(items, sort) {
  const byName = (a, b) => String(a.name).localeCompare(String(b.name), undefined, { sensitivity: 'base' }) || a.id - b.id;
  const by = { recent: (a, b) => (recipeStamp(b) < recipeStamp(a) ? -1 : recipeStamp(b) > recipeStamp(a) ? 1 : 0) || b.id - a.id, used: (a, b) => recipeUses(b) - recipeUses(a) || byName(a, b) };
  return (items || []).slice().sort(by[sort] || byName);
}

// ---------- Create Recipe draft ----------

export const newRecipeDraft = (depth) => ({ name: '', meals: [], rows: [], steps: [], depth, adding: false, picking: null });

// Draft rows are {food_id, name, brand, amount (number), unit}. These return new arrays.
export const recipeAddRow = (rows, food, amount, unit) => [...rows, { food_id: food.id, name: food.name, brand: food.brand || null, amount, unit }];
export const recipeSetRow = (rows, i, amount, unit) => rows.map((r, k) => (k === i ? { ...r, amount, unit } : r));
export const recipeRemoveRow = (rows, i) => rows.filter((_, k) => k !== i);

// The POST /api/meals body for a draft, or {error}.
export function recipeBody(draft) {
  const name = String(draft.name || '').trim();
  if (!name) return { error: 'Enter a recipe name.' };
  if (!draft.rows.length) return { error: 'Add at least one ingredient.' };
  const st = stepsCheck(draft.steps);
  if (st.error) return st;
  return { body: { name, meals: MEALS.filter((m) => (draft.meals || []).includes(m)),
    items: draft.rows.map((r) => ({ food_id: r.food_id, amount: r.amount, unit: r.unit })), steps: st.steps } };
}

// ---------- recipe steps (the method) ----------

export const MAX_STEPS = 60;  // same as core.MAX_STEPS
export const MAX_STEP_LEN = 1000;  // same as core.MAX_STEP_LEN

// A copy of list with item i moved by dir (-1 up, +1 down). Out of range moves change nothing.
export function moveItem(list, i, dir) {
  const out = (list || []).slice();
  const j = i + dir;
  if (i < 0 || i >= out.length || j < 0 || j >= out.length) return out;
  const t = out[i];
  out[i] = out[j];
  out[j] = t;
  return out;
}

// Steps as the server stores them: whitespace folded, blank steps dropped. Returns { steps } or { error }.
export function stepsCheck(list) {
  const steps = (list || []).map((x) => String(x == null ? '' : x).replace(/\s+/g, ' ').trim()).filter(Boolean);
  if (steps.length > MAX_STEPS) return { error: 'A recipe can have at most ' + MAX_STEPS + ' steps.' };
  const long = steps.findIndex((x) => x.length > MAX_STEP_LEN);
  if (long >= 0) return { error: 'Step ' + (long + 1) + ' is too long. Keep each step to ' + MAX_STEP_LEN + ' characters.' };
  return { steps };
}

// History steps from the current screen back to the recipe screen, at least one.
export const stepsBack = (depth, base) => Math.max(1, depth - base);

// ---------- Today keeps its place ----------
// Removing an entry, changing a portion or coming back from a row's screen repaints Today. The repaint keeps the scroll position and
// puts focus on something sensible instead of the top of the page.

// A stable key for one Today row: a logged recipe is one row (its group), any other entry is itself.
export const entryKey = (e) => (e && e.kind === 'recipe' ? 'g' + e.group_id : 'e' + (e && e.id));

// What to remember before leaving or repainting Today. y: window scroll, key: the row acted on, index: where that row sits among
// the rows (in screen order), day: the date shown, so a hold never carries over to another day.
export const todayHold = (y, key, index, day) => ({ y: Math.max(0, Math.round(Number(y) || 0)), key: key == null ? null : String(key),
  index: Math.max(0, Math.floor(Number(index) || 0)), day: day || null });

// A hold applies once, to the same day only.
export const holdFresh = (hold, day) => !!hold && hold.day === day;

// Where focus goes after the repaint. keys: the row keys now on screen in order. The same row when it is still there (a portion
// change, a return from the row's screen), else the row that took its place (the next one, or the last when the removed row was
// the last), else the heading when no rows are left. page: no row was involved, focus stays on the page.
export function holdTarget(hold, keys) {
  const list = Array.isArray(keys) ? keys : [];
  if (hold && hold.key == null) return { kind: 'page', index: -1 };  // a repaint that acted on no row (Refresh Nutrients)
  if (!hold || !list.length) return { kind: 'heading', index: -1 };
  const same = list.indexOf(hold.key);
  return { kind: 'row', index: same >= 0 ? same : Math.min(hold.index, list.length - 1) };
}

// ---------- Cooking View (pure helpers) ----------

// Servings the recipe makes; a recipe without servings makes one.
export const cookBase = (meal) => (meal && meal.servings > 0 ? meal.servings : 1);

// The serving count moves in halves for small recipes and whole servings for larger ones, never below one step or above 1000.
export const cookStep = (base) => (base >= 4 ? 1 : 0.5);
export function cookServingsNext(shown, base, dir) {
  const step = cookStep(base);
  const next = Math.round((Number(shown) + dir * step) / step) * step;
  return Math.min(1000, Math.max(step, next));
}

// The amount a matched row really counts, when the person changed it from the recipe line (audit 2, screen B1): { amount, unit },
// else null (the line's own words still say it). The same unit with another number (1 cup milk made 2 cup), a weight or volume line
// moved to another unit (1 cup to 488 g), or a line with no amount that got one. A count, can or clove line matched in grams keeps
// its words (3 cloves garlic reads better than 9 g).
const WEIGHT_G = { g: 1, kg: 1000, oz: 28.3495, lb: 453.592 };
export function shownAmount(it) {
  const src = it && it.src;
  if (!src || !it.food || it.check || it.amount == null || !(Number(it.amount) > 0)) return null;
  const mine = { amount: Number(it.amount), unit: it.unit === SERVING ? '' : it.unit || '' };
  if (src.amount == null || !(Number(src.amount) > 0)) return mine;
  const su = canonUnit(src.unit || '');
  const iu = canonUnit(it.unit || '');
  const near = (a, b) => Math.abs(a - b) <= 0.02 * Math.max(Math.abs(a), Math.abs(b), 1e-9);
  // Matching itself moved the line to the food's own unit: an import estimate matched at its original wording (2 eggs as 2 egg), or
  // the same weight in another unit. Neither is a change the person made.
  if (src.estimated && Number(src.was_amount) > 0 && near(Number(it.amount), Number(src.was_amount)) && !isMeasureUnit(iu)) return null;
  const g = WEIGHT_G[su];
  if (g && Number(it.grams) > 0 && near(Number(it.grams), Number(src.amount) * g)) return null;
  if (su === iu) return Math.abs(Number(src.amount) - Number(it.amount)) > 1e-6 * Math.max(1, Number(it.amount)) ? mine : null;
  return isMeasureUnit(su) ? mine : null;
}

// One ingredient as the recipe says it, scaled by factor: "3 cup flour, sifted". The imported wording wins over the matched
// food. A line with no amount keeps its text (it cannot scale). Rows made in the app use the food name and matched amount.
// Every row shows, matched or not, because it is still part of the dish. Returns { text, scaled }.
export function cookIngredient(it, factor = 1) {
  const src = it && it.src;
  const join = (amount, unit, name, note) => [qtyText(amount, unit), unit === 'count' ? '' : unitWord(unit, amount), name].filter((x) => x !== '' && x != null).join(' ') + (note ? ', ' + note : '');
  const fixed = shownAmount(it);
  if (fixed && src && src.name) return { text: join(fixed.amount * factor, fixed.unit, src.name, src.note), scaled: true };
  if (src && src.amount != null && Number(src.amount) > 0 && src.name) {
    return { text: join(Number(src.amount) * factor, src.unit || '', src.name, src.note), scaled: true };
  }
  if (src && (src.text || src.name)) return { text: src.text || src.name, scaled: false };
  const food = it && it.food;
  if (food && it.amount != null) return { text: join(Number(it.amount) * factor, it.unit === SERVING ? '' : it.unit, food.name, ''), scaled: true };
  return { text: (food && food.name) || 'Ingredient', scaled: false };
}

export function cookIngredients(meal, shown) {
  const factor = cookBase(meal) > 0 ? Number(shown) / cookBase(meal) : 1;
  return ((meal && meal.items) || []).map((it, i) => ({ key: 'i' + i, ...cookIngredient(it, factor) }));
}

// The steps to show, in order.
export const cookSteps = (meal) => ((meal && meal.steps) || []).map((text, i) => ({ key: 's' + i, text }));

// A new set with key ticked or unticked. The set passed in is never changed.
export function cookToggle(checked, key) {
  const next = new Set(checked);
  if (next.has(key)) next.delete(key); else next.add(key);
  return next;
}

// ---------- Full Claude Use (issue #26) ----------
// A per user setting (settings.full_claude, off by default). When on, Claude runs on its own where it helps, each step only
// when the administrator's switch and a usable key allow it, inside the monthly cap and its cost reservation.

export const CLAUDE_CAP_NOTE = sentence('Monthly Claude limit reached, so Claude was not used');

// ---------- Refresh Nutrients mode ----------
// Every refresh run is Search Only (source lookups, free, never calls Claude) or Search Then Claude (source first, then Claude fills
// what is still blank). Since v103 Full Claude Use alone decides: on is Search Then Claude, off is Search Only. The old Refresh
// Nutrients choice (display.refresh_mode, refresh_mode_set) is still stored by the server and no longer read.
export const REFRESH_NO_KEY = sentence('No Claude key is set up');
export const REFRESH_SWITCH = sentence('The administrator turned Claude lookups off');
export const REFRESH_CAPPED = sentence('Monthly Claude limit reached');

// Why Search Then Claude cannot be used right now, or '' when it can. st: /api/ai/status (null when unknown, which reads as no key).
export function refreshClaudeReason(st) {
  if (!st || !st.enabled) return REFRESH_NO_KEY;
  if (aiFeatureOff(st, 'lookup')) return REFRESH_SWITCH;
  if (!(st.remaining > 0)) return REFRESH_CAPPED;
  return '';
}

// The mode a run uses. full: Full Claude Use, st: /api/ai/status. wanted: what Full Claude Use asks for. value: what the run does
// (Search Only whenever Claude is not available). reason: why Search Then Claude cannot be used.
export function resolveRefreshMode(full, st) {
  const reason = refreshClaudeReason(st);
  const wanted = full === true ? 'search_claude' : 'search';
  return { wanted, value: wanted === 'search_claude' && !reason ? 'search_claude' : 'search', reason };
}

// The quiet note when Search Then Claude was chosen but a run fell back to Search Only. Names the reason.
export const refreshFallbackNote = (reason) => sentence('Search Then Claude is not available, so Search Only ran') + ' ' + reason;

// Search Then Claude with a status in hand: 'off' (no key or switch, silent), 'cap' (one quiet note) or 'run'.
export function refreshClaudePlan(settings, st) {
  if (!aiFeature(st, 'lookup')) return 'off';
  if (!(st.remaining > 0)) return 'cap';
  return 'run';
}

// Whether an automatic Claude step runs. st: /api/ai/status, feature: label, lookup or recipe.
// off: Full Claude Use is off, the switch is off or there is no key (silent). cap: no requests left (one quiet note).
// run: go ahead.
export function autoClaudePlan(settings, st, feature) {
  if (!settings || settings.full_claude !== true || !aiFeature(st, feature)) return 'off';
  if (!(st.remaining > 0)) return 'cap';
  return 'run';
}

// "Claude estimated sodium and iron." for a food whose blank micronutrients Claude filled, else ''.
export function aiMicrosText(food) {
  const keys = (food && Array.isArray(food.ai_micros) ? food.ai_micros : []);
  const names = MICROS.filter((m) => keys.includes(m.key)).map((m) => m.label.toLowerCase());
  if (!names.length) return '';
  const list = names.length === 1 ? names[0] : names.slice(0, -1).join(', ') + ' and ' + names[names.length - 1];
  return 'Claude estimated ' + list + '. These are estimates.';
}

// Full Claude Use on Add: a database search found nothing, so Claude estimated the typed text.
export const FALLBACK_TEXT = sentence('Nothing was found in the databases, so this is a Claude Estimate. Tap it to check the values and save it');
export const FALLBACK_FAILED = sentence('Claude could not estimate it just now');

// ---------- Describe (v108) ----------
// Type or say what you ate; Claude breaks it into foods (POST /api/describe) and Log All logs them (POST /api/entries/batch).

export const DESCRIBE_MAX = 500;
export const describeCount = (text) => String(text == null ? '' : text).length + ' / ' + DESCRIBE_MAX;
// The text sent: trimmed, and only when something is left that fits.
export function describeReady(text) {
  const t = String(text == null ? '' : text).trim();
  return t.length > 0 && t.length <= DESCRIBE_MAX;
}
// The browser's speech recognition constructor, or null (Firefox and some others have none, so the mic button is not shown).
export function speechCtor(win) {
  if (!win) return null;
  return win.SpeechRecognition || win.webkitSpeechRecognition || null;
}
// What the box holds while speaking: the text typed before the mic started, a space, then what was heard so far (interim words
// included), never more than DESCRIBE_MAX characters.
export function joinSpeech(base, heard) {
  const b = String(base == null ? '' : base).replace(/\s+$/, '');
  const h = String(heard == null ? '' : heard).replace(/\s+/g, ' ').trim();
  return ((b && h ? b + ' ' : b) + h).slice(0, DESCRIBE_MAX);
}
// The Estimated tag: only on a food whose numbers are Claude's estimate rather than a database or your own food.
export const describeTag = (item) => (item && item.source === 'estimate' ? 'Estimated' : '');
// The line under a food's name: its brand, else where it comes from (Generic for a database food with no brand).
export function describeSource(item) {
  if (!item) return '';
  const brand = item.food && item.food.brand ? String(item.food.brand) : '';
  if (brand) return brand;
  return { database: 'Generic', yours: 'Your food', recipe: 'Your recipe' }[item.source] || '';
}
// A unit's name for an amount: 1 scoop, 2 scoops, 0.5 cup, 2 cups, 1 serving, 3 slices; g, oz, ml, fl oz, tbsp and tsp never change.
const FIXED_UNITS = ['g', 'kg', 'oz', 'lb', 'ml', 'l', 'tbsp', 'tsp', 'mg', 'mcg', 'pct', 'count'];
export function unitName(unit, n) {
  const u = unit == null ? '' : String(unit);
  if (u === 'floz') return 'fl oz';
  if (u === 'pct') return '% of serving';
  if (!u || FIXED_UNITS.indexOf(u) >= 0 || !(Number(n) > 1)) return u;
  if (/[^aeiou]y$/.test(u)) return u.slice(0, -1) + 'ies';
  return u + (/(s|sh|ch|x|z)$/.test(u) ? 'es' : 's');
}
// An item at a new amount and unit, its numbers worked out from its own per serving values and the unit's servings (the server
// sends both, so this is the same math as the log). Without them the numbers scale with the amount in the same unit.
export function describeCompute(item, amount, unit) {
  const a = Number(amount);
  if (!item || !(a > 0)) return item;
  const u = unit || item.unit;
  const row = (item.units || []).find((x) => x.unit === u);
  if (!row || !item.per_serving) return u === item.unit ? describeScale(item, a) : item;
  const nutrition = {};
  Object.keys(item.per_serving).forEach((k) => { nutrition[k] = Math.round(item.per_serving[k] * a * row.servings * 100) / 100; });
  return { ...item, amount: Math.round(a * 10000) / 10000, unit: u, nutrition };
}
// The amount in another unit for the same quantity: 46 g is 1 scoop. Weights and volumes in tenths, every other unit in quarters.
export function describeConvert(item, unit) {
  const rows = (item && item.units) || [];
  const from = rows.find((x) => x.unit === item.unit);
  const to = rows.find((x) => x.unit === unit);
  if (!from || !to || !(to.servings > 0)) return item ? item.amount : null;
  const raw = Number(item.amount) * from.servings / to.servings;
  const step = /^(g|kg|oz|lb|ml|l|floz|cup|tbsp|tsp)$/.test(unit) ? (unit === 'g' || unit === 'ml' ? 1 : 0.1) : 0.25;
  return Math.max(step, Math.round(raw / step) * step);
}
// The totals row on the result list: calories, protein, carbs and fat of every food left, whole numbers.
export function describeTotals(items) {
  const out = { kcal: 0, protein: 0, carbs: 0, fat: 0 };
  (items || []).forEach((it) => Object.keys(out).forEach((k) => { out[k] += Number(it.nutrition && it.nutrition[k]) || 0; }));
  Object.keys(out).forEach((k) => { out[k] = Math.round(out[k]); });
  return out;
}
export const logItemsCount = (n) => 'Log Items (' + n + ')';
// An item with a new amount in the same unit: every nutrient scales with it (all unit conversions are linear).
export function describeScale(item, amount) {
  const a = Number(amount);
  if (!item || !(a > 0) || !(Number(item.amount) > 0)) return item;
  const k = a / Number(item.amount);
  const nutrition = {};
  Object.keys(item.nutrition || {}).forEach((key) => { const v = item.nutrition[key]; nutrition[key] = v == null ? v : Math.round(v * k * 100) / 100; });
  return { ...item, amount: Math.round(a * 10000) / 10000, nutrition };
}
// The card's line under the name: "100 g (2 eggs) · 143 kcal · 13 g protein".
export function describeAmount(item) {
  const main = qtyText(item.amount, item.unit) + ' ' + unitName(item.unit, item.amount);
  const said = item.said && item.said.trim() ? item.said.trim() : '';
  return main + (said && said.toLowerCase() !== main.toLowerCase() ? ' (' + said + ')' : '');
}
export function describeFacts(item) {
  const n = item.nutrition || {};
  return fmtNum(n.kcal, 0) + ' kcal · ' + fmtNum(n.protein, 0) + ' g protein';
}
export const describeLine = (item) => describeAmount(item) + ' · ' + describeFacts(item);
// The meal the result screen starts on: the one the text named, else the meal of the moment.
export const describeMeal = (result, fallback) => (result && MEALS.includes(result.meal) ? result.meal : fallback);
// POST /api/entries/batch body for the items left on the screen: a recipe by its portion, a saved food by id, Claude's estimate as
// a new food. key lets the server remember the food chosen for this description.
export function describeBody(items, meal, day) {
  const out = (items || []).map((it) => {
    if (it.kind === 'recipe') return { meal_id: it.meal_id, amount: it.amount, unit: it.unit };
    const base = { amount: it.amount, unit: it.unit };
    if (it.key) base.key = it.key;
    return it.food && it.food.id != null ? { food_id: it.food.id, ...base } : { food: it.food, ...base };
  });
  return { day, meal: MEALS.includes(meal) ? meal : null, items: out };
}
