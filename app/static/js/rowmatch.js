// Pure helpers for matching ingredients on the recipe screen (v77, issue #49). No DOM access, safe to import from node.
// The recipe is saved first with every ingredient unmatched; each row is then matched in place, one compact line per ingredient.
import { qtyText, unitWord, fmtNum, sentence, matchedAmountText } from './util.js';
import { unmatchedIds, MATCH_MAX, PREVIOUS_CUE } from './recipeimport.js';

// ---------- row state machine ----------
// unmatched: no food and no suggestion waiting. suggested: a suggestion with a food waits for Accept or Change. accepted: a food is
// attached and counts. check: a food is attached but its amount still needs a look (Check Amount, counts for nothing yet).
// skipped: left out on purpose. The state is always worked out from the saved row and the waiting suggestion, never stored.
export const ROW_STATES = ['unmatched', 'suggested', 'accepted', 'check', 'skipped'];

export function rowState(item, proposal) {
  if (!item) return 'unmatched';
  if (item.skipped) return 'skipped';
  if (item.food) return item.check ? 'check' : 'accepted';
  return proposal && proposal.food ? 'suggested' : 'unmatched';
}

// What each state offers (phase 4, audit P6): the buttons on the row and the actions of its one panel. Tapping a row's line opens
// the panel: an inline search (Change) with Scan Barcode and More Options beside it, the amount editor for a row with a food, Skip
// or Unskip, and Remove. No three dot menus. aiOn: Claude is usable for this user (Ask Claude is a row at the foot of the search
// results). canRemove: more than one row is left (a recipe keeps at least one).
//   unmatched: Find (opens the panel).  suggested: Accept.  check: Edit Amount.  accepted and skipped: nothing, tap the line.
export function rowActions(state, opts) {
  const o = opts || {};
  const tail = (keys) => keys.filter((k) => k !== 'remove' || o.canRemove !== false);
  const claude = o.aiOn ? ['claude'] : [];
  switch (state) {
    case 'suggested': return { row: ['accept'], panel: tail(['search', ...claude, 'scan', 'find', 'skip', 'remove']) };
    case 'accepted': return { row: [], panel: tail(['amount', 'search', 'scan', 'find', 'skip', 'remove']) };
    case 'check': return { row: ['amount'], panel: tail(['amount', 'search', 'scan', 'find', 'skip', 'remove']) };
    case 'skipped': return { row: [], panel: tail(['unskip', 'remove']) };
    default: return { row: ['open'], panel: tail(['search', ...claude, 'scan', 'find', 'skip', 'remove']) };
  }
}

export const ACTION_LABELS = {
  open: 'Find', claude: 'Ask Claude', accept: 'Accept', search: 'Change', scan: 'Scan Barcode', find: 'More Options',
  amount: 'Edit Amount', skip: 'Skip', unskip: 'Unskip', remove: 'Remove',
};

// The status chip of a row, in words so color is never the only cue. A suggestion says Suggested whoever found it; its source
// badge says where the food is from.
export function rowChip(state) {
  if (state === 'accepted') return 'Matched';
  if (state === 'check') return 'Check Amount';
  if (state === 'skipped') return 'Skipped';
  if (state === 'suggested') return 'Suggested';
  return 'Not Matched';
}

// Issue #59: a matched or skipped row is one plain line ("2 cup flour") unless Show Details is on; rows that need a look
// (not matched, suggested, Check Amount) stay open with their chip and details.
export const isCollapsed = (state, details) => !details && (state === 'accepted' || state === 'skipped');

// The small words after a collapsed line, so nothing important hides: Skipped, Estimated, From Previous Recipe (accepted this visit
// from an earlier recipe's match).
export function collapsedMarks(item, state, previous) {
  const out = [];
  if (state === 'skipped') return ['Skipped'];
  if (previous) out.push(PREVIOUS_MARK);
  if (item && (item.estimated || item.line_estimate)) out.push('Estimated');
  return out;
}
export const PREVIOUS_MARK = PREVIOUS_CUE;

// Show Details appears only when at least one row is collapsed (or the details are on).
export const collapsibleCount = (items, props) => (items || []).filter((it) => isCollapsed(rowState(it, props && props[it.id]), false)).length;

// The line as the recipe says it: { head: "1 1/2 cup flour", note: "sifted" }. A row built in the app has no imported line and
// uses its food name and amount.
export function rowLine(item) {
  const src = (item && item.src) || null;
  const join = (amount, unit, name) => [amount == null ? '' : qtyText(Number(amount), unit || ''), unit === 'count' || !unit ? '' : unitWord(unit, Number(amount)), name]
    .filter((x) => x !== '' && x != null).join(' ');
  if (src && (src.name || src.text)) {
    if (src.name) return { head: join(src.amount, src.unit, src.name), note: src.note || '' };
    return { head: src.text, note: '' };
  }
  const food = item && item.food;
  if (food) return { head: join(item.amount, item.unit === 'serving' ? '' : item.unit, food.name), note: '' };
  return { head: 'Ingredient', note: '' };
}

// The food line under a matched or suggested row: "Butter, salted (Acme), 1 tbsp, 14 g, 102 kcal".
export function foodText(food, amount, unit, grams, kcal) {
  if (!food) return '';
  const name = food.brand ? food.name + ' (' + food.brand + ')' : food.name;
  return name + ', ' + matchedAmountText(amount, unit, grams) + (kcal == null ? '' : ', ' + fmtNum(kcal, 0) + ' kcal');
}

// ---------- the Match block (issue #56, phase 4) ----------
// Matching stays opt in. One line at the top of the Ingredients while rows are open: the count, a choice of Search Only or With Claude
// (only when Claude is usable) and Match. Both ways accept every confident pick on their own (the same name, an earlier recipe's food,
// or Claude at medium or high confidence); the rest wait on their rows with Accept. Tapping Match is the confirmation: no dialog.

export const MATCH_MODES = [['search', 'Search Only'], ['claude', 'With Claude']];
export const matchModes = (aiOn) => MATCH_MODES.filter(([k]) => k === 'search' || aiOn);
export const matchMode = (mode, aiOn) => (mode === 'claude' && aiOn ? 'claude' : 'search');

// Rows still open: unmatched or with a suggestion waiting.
export const openCount = (items, props) => (items || []).filter((it) => {
  const s = rowState(it, props && props[it.id]);
  return s === 'unmatched' || s === 'suggested';
}).length;

// Whether the block shows: an editor, and at least one row without a food.
export const matchBlockShows = (meal, props, edit) => !!edit && openCount(meal && meal.items, props) > 0;

// The rows the free search looks up: unmatched rows with no food suggested yet (a row that found nothing before is searched again).
export const searchIds = (items, props) => unmatchedIds(items).filter((id) => !(props && props[id] && props[id].food));

// A suggestion Match accepts on its own: the server marked it confident (Search: the same name or an earlier recipe's
// food; Claude: a chosen candidate at medium or high confidence).
export const isConfident = (p) => !!(p && p.food && p.confident === true);

// The rows to ask Claude about after the search: every unmatched row without a confident suggestion. full (Full Claude Use): also the
// confident ones, except a food from a previous recipe.
export const claudeIds = (items, props, full) => unmatchedIds(items).filter((id) => {
  const p = props && props[id];
  return !isConfident(p) || (!!full && !p.from_previous);
});

// The suggestions to accept on their own: open rows whose waiting suggestion is confident.
export const confidentIds = (items, props) => unmatchedIds(items).filter((id) => isConfident(props && props[id]));

// Splits ids into requests of at most n (40 for the search, 15 for Claude, as the server allows).
export function chunks(ids, n) {
  const out = [];
  for (let i = 0; i < (ids || []).length; i += n) out.push(ids.slice(i, i + n));
  return out;
}

export const countWord = (n, one, many) => n + ' ' + (n === 1 ? one : many);

// The one note after Match (audit P5): "Matched 6 of 8. 1 needs a look. 1 has no match." Matched counts rows with a food, of the rows
// not skipped; a look is a suggestion waiting or a Check Amount; no match is a row with neither.
export function matchDoneText(items, props) {
  let food = 0;
  let look = 0;
  let none = 0;
  let n = 0;
  for (const it of items || []) {
    const s = rowState(it, props && props[it.id]);
    if (s === 'skipped') continue;
    n += 1;
    if (s === 'accepted') food += 1;
    else if (s === 'check') { food += 1; look += 1; } else if (s === 'suggested') look += 1;
    else none += 1;
  }
  const parts = ['Matched ' + food + ' of ' + n + '.'];
  if (look) parts.push(look + (look === 1 ? ' needs' : ' need') + ' a look.');
  if (none) parts.push(none + (none === 1 ? ' has' : ' have') + ' no match.');
  return parts.join(' ');
}

export { MATCH_MAX };

// ---------- picking a food in the inline search ----------

// What the line says, for working out the amount once a food is picked (util.js matchAmount): amount, unit, printed size and name.
export function lineOf(item) {
  const src = (item && item.src) || null;
  if (!src) return { amount: item ? item.amount : null, unit: item ? item.unit : null, pkg: null, name: '' };
  return { amount: src.amount, unit: src.unit, pkg: src.pkg_amount ? { amount: src.pkg_amount, unit: src.pkg_unit } : null, name: src.name || '',
    was: src.estimated && src.was_amount ? { amount: src.was_amount, unit: src.was_unit } : null };
}

// The text the inline search starts with: the ingredient name, else the line.
export const searchStart = (item) => (item && item.src && (item.src.name || item.src.text)) || (item && item.food && item.food.name) || '';

export const SEARCH_RESULTS = 5;  // results shown in the inline search, each a single tap

// The inline search results: at most 5, foods without an id left out (they cannot be attached).
export const topResults = (results) => (results || []).filter((f) => f && f.id != null).slice(0, SEARCH_RESULTS);

// The ingredient count line: "3 of 8 matched", plus "2 suggested" when suggestions wait.
export function matchedLine(meal, props) {
  const items = (meal && meal.items) || [];
  const waiting = items.filter((it) => rowState(it, props && props[it.id]) === 'suggested').length;
  let t = (meal.matched || 0) + ' of ' + (meal.needed != null ? meal.needed : items.length) + ' matched';
  if (meal.checks) t += ', ' + meal.checks + ' to check';
  if (waiting) t += ', ' + waiting + ' suggested';
  return meal.skipped ? t + ', ' + meal.skipped + ' skipped' : t;
}

// The body that puts a removed row back at its place (POST /api/meals/{id}/items), for Undo after Remove.
export function restoreRowBody(item, position) {
  const out = { position };
  if (item.src) out.src = { ...item.src };
  if (item.food_id != null) { out.food_id = item.food_id; out.amount = item.amount; out.unit = item.unit; if (item.check) out.check = true; }
  if (item.skipped) out.skipped = true;
  return out;
}
