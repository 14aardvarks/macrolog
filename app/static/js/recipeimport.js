// Pure helpers for Import Recipe and matching ingredients on the recipe screen. No DOM access, safe to import from node.
import { cleanUnitText, canonUnit, unitWord, RECIPE_UNITS, isMeasureUnit, weightReasonLine, ingredientText, printedSize, sizeText, isCountish, checkReasonLine, PACKAGE_UNITS, FUZZY_UNITS, PLAIN_COUNTS, plural, parseAmount, amountBoxValue, fmtAmount, qtyText, servingText, amountText, roundTo, matchedAmountText, sentence, stepsCheck, MEALS, MEAL_LABELS, MICROS } from './util.js';

// Unit words found at the start of an ingredient line, mapped to the server's canonical units. Package and fuzzy units
// (clove, can, pinch, util.js COUNTISH) are found through canonUnit too, so every plural works ("bunches", "boxes").
const UNIT_WORDS = {
  cup: 'cup', cups: 'cup', c: 'cup',
  tablespoon: 'tbsp', tablespoons: 'tbsp', tbsp: 'tbsp', tbs: 'tbsp', tbl: 'tbsp', T: 'tbsp',
  teaspoon: 'tsp', teaspoons: 'tsp', tsp: 'tsp', t: 'tsp',
  g: 'g', gram: 'g', grams: 'g', gr: 'g', kg: 'kg', kilogram: 'kg', kilograms: 'kg',
  oz: 'oz', ounce: 'oz', ounces: 'oz', lb: 'lb', lbs: 'lb', pound: 'lb', pounds: 'lb',
  ml: 'ml', milliliter: 'ml', milliliters: 'ml', millilitre: 'ml', millilitres: 'ml',
  l: 'l', liter: 'l', liters: 'l', litre: 'l', litres: 'l',
  count: 'count', counts: 'count', clove: 'clove', cloves: 'clove', can: 'can', cans: 'can', slice: 'slice', slices: 'slice',
  pinch: 'pinch', pinches: 'pinch', dash: 'dash', dashes: 'dash', stick: 'stick', sticks: 'stick',
  piece: 'piece', pieces: 'piece', package: 'package', packages: 'package', pkg: 'package', bunch: 'bunch',
  sprig: 'sprig', sprigs: 'sprig', handful: 'handful', jar: 'jar', jars: 'jar', bottle: 'bottle',
};
const KNOWN_LINE_UNITS = ['cup', 'tbsp', 'tsp', 'g', 'kg', 'oz', 'lb', 'ml', 'l', 'count', ...PACKAGE_UNITS, ...FUZZY_UNITS];
const lineUnitOf = (word) => UNIT_WORDS[UNIT_WORDS[word] ? word : word.toLowerCase()] || (isCountish(canonUnit(word)) ? canonUnit(word) : null);
const TASTE = /\b(?:to taste|as needed)\b/i;
const TASTE_G = /\b(?:to taste|as needed)\b/gi;
const FLOZ = /^(?:fl\.?\s*oz\.?|fluid\s+ounces?)\b/i;
const AMOUNT = '(?:\\d+\\s*-\\s*\\d+\\s*\\/\\s*\\d+|\\d+\\s+\\d+\\s*\\/\\s*\\d+|\\d+\\s*\\/\\s*\\d+|\\d*\\s*[\\u00bc-\\u00be\\u2150-\\u215e]|\\d+(?:[.,]\\d+)?)';
const LEAD = new RegExp('^(' + AMOUNT + ')(?:\\s*(?:-|\\u2013|to)\\s*(' + AMOUNT + '))?\\s*');

// A line that is a heading ("For the sauce:", "Ingredients"), not an ingredient.
const HEAD_WORDS = /^(?:ingredients?|for the [a-z ]{1,40}|equipment|you will need)\s*:?$/i;
export function isHeading(line) { return /:\s*$/.test(line) || /^#+\s/.test(line) || HEAD_WORDS.test(String(line).trim()); }
// A heading that starts the method: lines after it are steps, not ingredients (audit 2, import B7).
const METHOD_HEAD = /^#*\s*(?:instructions|directions|method|steps|preparation|how to make it)\s*:?$/i;
const NOTES_HEAD = /^#*\s*(?:notes?|tips|nutrition(?: facts)?)\s*:?$/i;
const amountLead = (line) => LEAD.test(String(line).replace(/^\s*(?:[-*\u2022\u25aa])\s*/, '')) || /^(?:a|an|one)\s+[A-Za-z]+/i.test(line) && !!lineUnitOf(/^(?:a|an|one)\s+([A-Za-z]+)/i.exec(line)[1]);

// Servings from a line like "Serves 4", "Servings: 6", "Makes 12" or "Yield: 8 servings", else null.
export function servingsFrom(line) {
  const m = /^(?:serves|servings?|makes|yield)\s*:?\s*(\d+(?:[.,]\d+)?)/i.exec(String(line || '').trim());
  if (!m) return null;
  const n = parseAmount(m[1]);
  return n > 0 && n <= 1000 ? n : null;
}

// One ingredient line split the way the server stores it: { text, amount, unit, name, note }, plus pkg_amount and pkg_unit when the
// line prints a package size, or null for a blank line. "1 1/2 cups flour, sifted" -> 1.5 cup flour (sifted). "2-3 cloves garlic"
// uses the average and keeps clove as the unit. "1 (15 oz) can black beans" -> 1 can black beans (15 oz), 15 oz per can.
// "Salt to taste" has no amount.
export function parseIngredientLine(line) {
  const text = String(line == null ? '' : line).replace(/^\s*(?:[-*•▪]|\d+[.)](?=\s))\s*/, '').replace(/\s+/g, ' ').trim();
  if (!text) return null;
  const printed = printedSize(text);
  if (printed) return printedRow(text, printed);
  let rest = text;
  let amount = null;
  const m = LEAD.exec(rest);
  if (m) {
    const mixed = /^(\d+)\s*-\s*(\d+\s*\/\s*\d+)$/.exec(m[1].trim());  // "1-1/2" is one and a half, not a range
    const a = parseAmount(mixed ? mixed[1] + ' ' + mixed[2] : m[1].replace(/\s+/g, ' ').trim());
    const b = m[2] ? parseAmount(m[2].replace(/\s+/g, ' ').trim()) : null;
    if (a != null) {
      amount = b != null && b > a ? (a + b) / 2 : a;
      rest = rest.slice(m[0].length);
    }
  }
  if (amount == null) {  // "a pinch of saffron", "a handful of spinach": one of that unit
    const one = /^(?:a|an|one)\s+(?=([A-Za-z]+))/i.exec(rest);
    if (one && lineUnitOf(one[1])) { amount = 1; rest = rest.slice(one[0].length); }
  }
  let unit = null;
  if (amount != null) {
    const fl = FLOZ.exec(rest);
    const w = /^([A-Za-z]+)\.?(?=\s|$)/.exec(rest);
    if (fl) { unit = 'floz'; rest = rest.slice(fl[0].length).trim(); }
    else if (w && lineUnitOf(w[1])) {  // "T" is a tablespoon, "t" a teaspoon
      unit = lineUnitOf(w[1]);
      if (KNOWN_LINE_UNITS.indexOf(unit) < 0) unit = null;  // a plain count word (each): a count
      rest = rest.slice(w[0].length).trim();
      if (/^of\s/i.test(rest)) rest = rest.slice(3);
    }
  }
  const notes = [];
  rest = rest.replace(/\(([^)]*)\)/g, (_, inner) => { if (inner.trim()) notes.push(inner.trim()); return ' '; });
  const comma = rest.indexOf(',');
  if (comma >= 0) { notes.push(rest.slice(comma + 1).trim()); rest = rest.slice(0, comma); }
  const taste = /\s+(to taste|as needed|for serving|optional)$/i.exec(rest.trim());
  if (taste) { notes.unshift(taste[1].toLowerCase()); rest = rest.trim().slice(0, -taste[0].length); }
  let name = rest.replace(/\s+/g, ' ').trim() || text;
  const hasTaste = notes.some((n) => TASTE.test(n));
  if (amount == null && (hasTaste || TASTE.test(name))) {  // salt to taste: only a line with no amount is blanked; "to taste" stays in the note
    const clean = name.replace(TASTE_G, '').replace(/\s+/g, ' ').replace(/^[\s,;-]+|[\s,;-]+$/g, '') || name;
    const kept = notes.filter(Boolean);
    const note = kept.some((n) => TASTE.test(n)) ? kept.join(', ') : 'to taste, ' + kept.join(', ');
    const nt = note.replace(/,\s*$/, '');
    return { text: clean + ', ' + nt, amount: null, unit: null, name: clean, note: nt };
  }
  if (amount != null && !unit) unit = 'count';  // an amount with no known unit is a count (3 carrots)
  if (amount != null && TASTE.test(name)) {  // "2 cups water as needed" keeps its amount, the phrase moves to the note
    const phrase = TASTE.exec(name)[0].toLowerCase();
    name = name.replace(TASTE_G, '').replace(/\s+/g, ' ').replace(/^[\s,;-]+|[\s,;-]+$/g, '') || name;
    if (!notes.some((n) => TASTE.test(n))) notes.unshift(phrase);
  }
  const note = notes.filter(Boolean).join(', ') || null;
  return { text, amount, unit, name, note };
}

// A line with a printed package size: the package count and unit stay, the size is exact per package and shows in the note.
function printedRow(text, p) {
  const notes = [sizeText(p.size, p.sizeUnit)];
  let rest = p.rest.replace(/^of\s+/i, '').replace(/\(([^)]*)\)/g, (_, inner) => { if (inner.trim()) notes.push(inner.trim()); return ' '; });
  const comma = rest.indexOf(',');
  if (comma >= 0) { notes.push(rest.slice(comma + 1).trim()); rest = rest.slice(0, comma); }
  const name = rest.replace(/\s+/g, ' ').trim() || text;
  return { text, amount: p.amount, unit: p.unit, name, note: notes.filter(Boolean).join(', '), pkg_amount: p.size, pkg_unit: p.sizeUnit };
}

// Pasted text split locally (no Claude): headings and blank lines are dropped, "Serves 4" sets servings. The first line, when it is
// not an ingredient, is the name; everything after Instructions, Directions, Method or Steps is the method (audit 2, import B7).
export function parseIngredientText(text) {
  let servings = null;
  let name = '';
  const ingredients = [];
  const steps = [];
  let part = 'top';  // top (before any ingredient), ing, steps, notes
  const lines = String(text || '').split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
  lines.forEach((line, n) => {
    if (METHOD_HEAD.test(line)) { part = 'steps'; return; }
    if (NOTES_HEAD.test(line)) { part = 'notes'; return; }
    if (part === 'notes') return;
    if (part === 'steps') {
      const st = line.replace(/^(?:step\s*)?\d+\s*[.):]?\s+/i, '').replace(/^[-*\u2022]\s*/, '').trim();
      if (st) steps.push(st);
      return;
    }
    const s = servingsFrom(line);
    if (s != null) { if (servings == null) servings = s; return; }
    if (isHeading(line)) return;
    if (part === 'top' && !amountLead(line)) {
      if (n === 0 && lines.length > 1 && line.length <= 100 && !TASTE.test(line) && !/,/.test(line)) { name = line.replace(/^#+\s*/, ''); return; }
      if (line.length > 80 || /[.!?]$/.test(line)) return;  // a description under the title
    }
    const row = parseIngredientLine(line);
    if (row) { ingredients.push(row); part = 'ing'; }
  });
  return { name, servings, ingredients, steps };
}

// ---------- review draft ----------

// ---------- Note For Claude and Rerun With Notes (issue #46) ----------
// After Claude reads a recipe, Rerun With Notes goes back to the import input with everything still filled in and runs the same
// read again with a note. The review that was showing is never replaced until the new read succeeds, so Back, Cancel and a failed
// run all leave it as it was, edits included. Nothing is saved before Save Recipe.

export const NOTE_MAX = 500;  // same as recipe_ai.NOTE_MAX on the server
export const NOTE_LABEL = 'Note For Claude';
export const NOTE_HINT = sentence('Optional. Tell Claude how to read the recipe');
export const NOTE_EXAMPLES = 'Examples: amounts are in grams, ignore the sauce, split into two recipes';
export const RERUN_LABEL = 'Rerun With Notes';
export const RERUN_TEXT = sentence('Claude reads the same input again with your note. The previous result stays until the new one replaces it, so Back or Cancel keeps it');

// The typed note checked like recipe_ai.clean_note: { note } (spaces folded, '' when blank) or { error }.
export function noteCheck(text) {
  const v = String(text == null ? '' : text);
  if (/[\u0000-\u001f\u007f-\u009f]/.test(v)) return { error: 'The note must not contain control characters.' };
  const note = v.split(/\s+/).filter(Boolean).join(' ');
  if (note.length > NOTE_MAX) return { error: 'Keep the note to ' + NOTE_MAX + ' characters or fewer.' };
  return { note };
}

// Only a result Claude read can be rerun (Split Lines Without Claude has nothing to send again).
export const canRerun = (draft) => !!(draft && draft.claude === true);

// The input the rerun screen opens with: everything kept (text, photos, web address, the previous note), on the source Claude read.
export function rerunInput(input, draft) {
  const kind = draft && draft.source ? draft.source : input && input.kind;
  return { ...(input || {}), kind: kind || 'text', picked: true };
}

// One Claude read of any source: send(note) is the API call. { draft } on success (the note is not part of the draft, it stays on the
// input), { error, status } on failure. The caller replaces its current draft only when a draft comes back, so a failed rerun keeps
// the previous result.
export async function claudeRead(kind, rawNote, send, extra) {
  const n = noteCheck(rawNote);
  if (n.error) return { error: n.error };
  let r;
  try { r = await send(n.note); } catch (e) { return { error: e && e.message ? e.message : 'Claude could not read the recipe.', status: e && e.status }; }
  return { draft: reviewDraft(r.recipe, { warnings: r.warnings, cost: r.cost, claude: true, source: kind, ...(extra || {}) }) };
}

// One recipe read at a time, tied to the screen (audit 2, import B1 to B4). start() gives an AbortSignal, or null while a read runs
// or after the screen was left; keep(signal) says whether its answer may still be shown. leave() cancels for good.
export function readGate() {
  let cur = null;
  let left = false;
  return {
    get busy() { return !!cur; },
    start() { if (cur || left) return null; cur = new AbortController(); return cur.signal; },
    end(signal) { if (cur && cur.signal === signal) cur = null; },
    cancel() { if (cur) { cur.abort(); cur = null; } },
    leave() { left = true; this.cancel(); },
    keep: (signal) => !left && !!signal && !signal.aborted,
  };
}

// ---------- Import Recipe from a web address ----------
// Anthropic's web fetch tool reads the page for Claude. This server never opens the address, so these checks are input hygiene only.

export const URL_MAX = 250;  // what Claude's web fetch tool reads (recipe_ai.WEB_FETCH_URL_MAX); longer ones are refused before sending
// A bare "www.site.com/x" or "site.com/x" (audit 2, import B9).
const BARE_URL = /^(?:www\.\S+|[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}(?::\d+)?\/\S*)$/i;
// The typed address checked like core.clean_source_url: { url } or { error }. A bare address gets https:// in front.
export function urlCheck(text) {
  let v = String(text == null ? '' : text).trim();
  if (!v) return { error: 'Enter the web address of the recipe.' };
  if (!/^[a-z][a-z0-9+.-]*:/i.test(v) && BARE_URL.test(v)) v = 'https://' + v;
  if (v.length > URL_MAX) return { error: 'Claude can read web addresses of up to ' + URL_MAX + ' characters. Paste the recipe text instead.' };
  if (/[\s\u0000-\u001f\u007f-\u009f<>]/.test(v)) return { error: 'The web address must not contain spaces, control characters or angle brackets.' };
  const m = /^(https?):\/\/([^/?#]*)/i.exec(v);
  if (!m) return { error: 'Enter a web address that starts with http:// or https://.' };
  if (m[2].indexOf('@') >= 0) return { error: 'Remove the user name or password from the web address.' };
  if (!m[2].replace(/:\d*$/, '')) return { error: 'Enter a web address that starts with http:// or https://.' };
  return { url: v };
}

// URL import shows only when Claude is usable for this user, recipe import is allowed and the URL switch is on.
export const urlImportOn = (st) => !!(st && st.enabled && st.features && st.features.recipe !== false && st.features.recipe_url === true);

// What the one box of Add Recipe holds (phase 4): 'url' for a single web address (http or https, nothing else in the box), 'empty', or
// 'text' for anything else, so pasted text that merely starts with a link is read as text.
export function inputKind(text) {
  const v = String(text == null ? '' : text).trim();
  if (!v) return 'empty';
  return /^https?:\/\/\S+$/i.test(v) || BARE_URL.test(v) ? 'url' : 'text';
}

// The source of a saved recipe as a link: { href, text } for http and https only (text is the site name), else null.
export function sourceLink(url) {
  const v = String(url == null ? '' : url).trim();
  if (!/^https?:\/\//i.test(v)) return null;
  let host = '';
  try { host = new URL(v).hostname; } catch (e) { return null; }
  if (!host) return null;
  return { href: v, text: host.replace(/^www\./i, '') };
}

// The name a recipe gets when the source gave none: "Recipe from example.com", or "Recipe of Dec 2" (audit 2, import B7).
export function fallbackName(url, date) {
  const l = sourceLink(url);
  if (l) return 'Recipe from ' + l.text;
  const d = date || new Date();
  return 'Recipe of ' + ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][d.getMonth()] + ' ' + d.getDate();
}

// A server or local recipe as the editable review draft. Amounts become text so the boxes keep what the person typed.
export function reviewDraft(recipe, extra) {
  const r = recipe || {};
  return {
    name: r.name || '', servings: r.servings == null ? '' : fmtAmount(r.servings), servingsExact: r.servings == null ? null : r.servings, servingsShown: r.servings == null ? '' : fmtAmount(r.servings), meals: [], warnings: [], cost: null,
    rows: (r.ingredients || []).map((i) => {
      const amount = i.amount == null ? '' : qtyText(i.amount, i.unit);
      return { amount, shown: amount, exact: i.amount == null ? null : i.amount, unit: i.unit || '', name: i.name || '', note: i.note || '', text: i.text || '',
        pkgAmount: i.pkg_amount == null ? null : i.pkg_amount, pkgUnit: i.pkg_unit || null,
        // an import estimate (issue #55): kept while the amount and unit stay as Claude or the tables gave them
        ...(i.estimated ? { estimated: true, estSource: i.est_source || 'ai', estUnit: i.unit, wasAmount: i.was_amount == null ? null : i.was_amount, wasUnit: i.was_unit || null } : {}) };
    }),
    steps: (r.steps || []).filter((x) => typeof x === 'string'),
    sourceUrl: r.source_url || null,
    cookedG: r.cooked_g > 0 ? r.cooked_g : null,  // Claude's cooked weight estimate (issue #77), sent back untouched
    ...(extra || {}),
  };
}

// The unit choices of a review row (issue #55): weights and volumes only, no count, package or fuzzy unit and no Custom. A row that
// already holds another unit (Split Lines Without Claude gives count, can or clove) keeps it as an extra option (dom.js unitControl).
export const IMPORT_UNITS = RECIPE_UNITS.map((u) => [u, u === 'floz' ? 'fl oz' : u]);
export function importUnitOptions() {
  return IMPORT_UNITS.map(([value, label]) => ({ value, label }));
}

export const blankRow = () => ({ amount: '', unit: '', name: '', note: '', text: '', pkgAmount: null, pkgUnit: null });

// The printed size a review row still carries: only on a package or fuzzy unit (or count) with an amount, else null.
export function rowPkg(row) {
  const u = canonUnit(row.unit);
  if (!(Number(row.pkgAmount) > 0) || !row.pkgUnit || !(u === 'count' || isCountish(u))) return null;
  return { amount: Number(row.pkgAmount), unit: row.pkgUnit };
}
// "15 oz per can, exact" under a review row with a printed size, else ''.
export function pkgNote(row) {
  const p = rowPkg(row);
  return p ? sizeText(p.amount, p.unit) + ' per ' + unitWord(canonUnit(row.unit), 1) + ', exact' : '';
}
// The warning under a review row whose package or fuzzy unit has no printed size: "Can size not printed, pick a size or enter grams",
// "No standard weight for clove, enter grams". '' for every other row. A matched food can still know the weight (1 clove (3 g)).
// A count (Split Lines Without Claude, issue #55) says it only becomes a weight when the food has one per item.
export function reviewFlag(row) {
  const u = canonUnit(row.unit);
  if (!String(row.amount || '').trim() || rowPkg(row)) return '';
  if (u === 'count') return weightReasonLine('no_weight', 'count');
  if (!isCountish(u) || PLAIN_COUNTS.indexOf(u) >= 0) return '';
  return checkReasonLine(PACKAGE_UNITS.indexOf(u) >= 0 ? 'no_size' : 'no_weight', u);
}
// True while a review row still holds the import's estimate: estimated, and its amount and unit untouched.
export function rowEstimated(row) {
  if (!row || !row.estimated) return false;
  const a = rowAmount(row);
  return a != null && row.exact != null && Math.abs(a - row.exact) < 1e-9 && canonUnit(row.unit) === canonUnit(row.estUnit);
}
// "Estimated by Claude from 3 cloves garlic" under an estimated review row, else ''.
export function estimateNote(row) {
  if (!rowEstimated(row)) return '';
  const lead = row.estSource === 'table' ? 'Estimated from a typical weight' : 'Estimated by Claude';
  // a count names no unit (the note already says "2 eggs"), so only a package or fuzzy unit is repeated here
  const was = Number(row.wasAmount) > 0 && row.wasUnit && row.wasUnit !== 'count' ? ingredientText(Number(row.wasAmount), row.wasUnit, '') : '';
  return lead + (was ? ' from ' + was.trim() : '');
}
// Unit words typed in the amount box (issue #55). "30 g" moves g into the unit; any other word ("2 pinches", "3 large") goes into
// the note, so the amount box keeps only the number. Returns { amount, unit, extra } or null when the box holds no number with words.
const BOX_LEAD = new RegExp('^\\s*(' + AMOUNT + ')(?:\\s*(?:-|\\u2013|to)\\s*(' + AMOUNT + '))?\\s*(.*)$');
export function splitAmountBox(text) {
  const m = BOX_LEAD.exec(String(text == null ? '' : text));
  if (!m || !m[3].trim()) return null;
  const amount = m[0].slice(0, m[0].length - m[3].length).trim();
  let rest = m[3].trim();
  let unit = null;
  const fl = FLOZ.exec(rest);
  const w = /^([A-Za-z]+)\.?(?=\s|$|,)/.exec(rest);
  if (fl) { unit = 'floz'; rest = rest.slice(fl[0].length); }
  else if (w && isMeasureUnit(UNIT_WORDS[w[1]] || UNIT_WORDS[w[1].toLowerCase()] || canonUnit(w[1]))) {
    unit = UNIT_WORDS[w[1]] || UNIT_WORDS[w[1].toLowerCase()] || canonUnit(w[1]);
    rest = rest.slice(w[0].length);
  }
  return { amount, unit, extra: rest.replace(/^[\s,;]+|[\s,;]+$/g, '') };
}
// The review row after its amount box is left: the number stays, a measure word becomes the unit, other words join the note.
// True when anything moved.
export function tidyAmountBox(row) {
  const s = splitAmountBox(row.amount);
  if (!s) return false;
  row.amount = s.amount;
  if (s.unit) row.unit = s.unit;
  if (s.extra && String(row.note || '').toLowerCase().indexOf(s.extra.toLowerCase()) < 0) row.note = [s.extra, String(row.note || '').trim()].filter(Boolean).join(', ');
  return true;
}
// Use Grams on a flagged review row: the amount is cleared for the grams, the unit becomes g and the printed size goes. The line
// before it (2 clove) is kept as wasAmount and wasUnit, so the grams typed become your weight of one clove once the row is matched.
export function useGrams(row) {
  const a = rowAmount(row);
  const u = canonUnit(row.unit);
  const was = a != null && a > 0 && isCountish(u) ? { wasAmount: a, wasUnit: u } : { wasAmount: null, wasUnit: null };
  return Object.assign(row, { amount: '', shown: '', exact: null, unit: 'g', pkgAmount: null, pkgUnit: null }, was);
}

// A row's amount: the exact number it was filled from while the box text is untouched (shown is the text the box was built with),
// else what was typed.
function rowAmount(row) { return amountBoxValue(row.amount, row.shown, row.exact); }

// The line as shown and stored. An edited row is rebuilt from its parts, so the stored text never disagrees with them.
export function rowText(row) {
  const a = rowAmount(row);
  const unit = cleanUnitText(row.unit);
  const head = [a == null ? '' : qtyText(a, row.unit), unit === 'count' ? '' : unitWord(unit, a), String(row.name || '').trim()].filter(Boolean).join(' ');
  return head + (String(row.note || '').trim() ? ', ' + row.note.trim() : '');
}

// Validate the review draft and build the POST /api/meals/import body. Returns { error } or { body }.
export function reviewBody(draft) {
  const name = String(draft.name || '').trim();
  if (!name) return { error: 'Give the recipe a name.' };
  let servings = null;
  if (String(draft.servings || '').trim()) {
    servings = amountBoxValue(draft.servings, draft.servingsShown, draft.servingsExact);
    if (servings == null || servings <= 0 || servings > 1000) return { error: 'Servings must be a number above zero.' };
  }
  const rows = draft.rows.filter((r) => String(r.name || '').trim() || String(r.amount || '').trim() || String(r.unit || '').trim());
  if (!rows.length) return { error: 'Add at least one ingredient.' };
  const ingredients = [];
  for (let i = 0; i < rows.length; i++) {
    const r = { ...rows[i] };
    tidyAmountBox(r);  // "2 pinches" in the amount box: the words go to the note
    const nm = String(r.name || '').trim();
    if (!nm) return { error: 'Ingredient ' + (i + 1) + ' needs a name.' };
    const raw = String(r.amount || '').trim();
    const amount = raw ? rowAmount(r) : null;
    if (raw && amount == null) return { error: 'Check the amount of ' + nm + '.' };
    const unit = cleanUnitText(r.unit) || (amount != null ? 'count' : null);  // an amount with no unit is a count
    const note = String(r.note || '').trim() || null;
    const pkg = amount != null ? rowPkg({ ...r, unit }) : null;  // null tells the server not to read a size from the text again
    // An untouched import estimate keeps its source and original wording (3 clove) so a real portion can replace it once matched.
    // Use Grams keeps the line it replaced. An estimate the person edited is their own amount and sends neither.
    const est = rowEstimated(r);
    const was = est ? { estimated: true, est_source: r.estSource || 'ai', ...(r.wasAmount ? { was_amount: r.wasAmount, was_unit: r.wasUnit } : {}) }
      : !r.estimated && amount != null && r.wasAmount && ['g', 'kg', 'oz', 'lb'].indexOf(canonUnit(unit)) >= 0 ? { was_amount: r.wasAmount, was_unit: r.wasUnit } : {};
    ingredients.push({ text: rowText(r).slice(0, 300), amount, unit, name: nm, note, pkg_amount: pkg ? pkg.amount : null, pkg_unit: pkg ? pkg.unit : null, ...was });
  }
  const st = stepsCheck(draft.steps);
  if (st.error) return st;
  const body = { name, servings, meals: draft.meals || [], ingredients, steps: st.steps };
  if (draft.sourceUrl) body.source_url = draft.sourceUrl;
  if (draft.cookedG > 0) body.cooked_g = draft.cookedG;
  return { body };
}

// ---------- match state ----------

// check: a food is attached but its amount still needs confirming (Check Amount), so it counts for nothing yet.
// reference (audit 2, screen P9 and match P4): a line with no amount and no food (salt to taste). It counts nothing either way, Match
// leaves it alone and it never shows as missing; tapping it still offers a food.
export const isReference = (item) => !!item && !item.food && !item.skipped && !!item.src && item.src.amount === null;
export function matchState(item) { return item.skipped ? 'skipped' : item.check ? 'check' : item.food ? 'matched' : isReference(item) ? 'reference' : 'unmatched'; }

// "3 of 8 matched", plus skipped ones and amounts still to check when any.
export function matchCountText(meal) {
  let base = meal.matched + ' of ' + meal.needed + ' matched';
  if (meal.checks) base += ', ' + meal.checks + ' to check';
  return meal.skipped ? base + ', ' + meal.skipped + ' skipped' : base;
}

// What a recipe row on Add, Saved or the Recipes tab says under its name. A partial recipe keeps its "3 of 8 matched" badge.
export function recipeSubText(meal, kcalText) {
  if (!meal.complete) return matchCountText(meal);
  const n = meal.needed != null ? meal.needed : meal.item_count != null ? meal.item_count : (meal.items || []).length;
  return plural(n, 'item') + ' - ' + kcalText + ' kcal';
}

// What a recipe row on Add says, like a food row (audit 2, list B3): what + logs and what that is worth, "68 g · 134 kcal", then
// "3 of 4 matched" for a partial recipe. canLog is false while nothing is matched (no +, list B8). label names the + for screen readers.
export function recipeRowSub(meal, fmt) {
  const m = meal || {};
  if (!(m.matched > 0)) return { text: matchCountText({ matched: 0, needed: m.needed || 0, checks: m.checks, skipped: m.skipped }), canLog: false, label: '' };
  const s = logStart(m);
  const f = portionFraction(m, s.amount, s.unit);
  const what = recipeAmountText(s.amount, s.unit);
  const kcal = f.error ? null : Number(m.kcal || 0) * f.fraction;
  const parts = [what + (kcal == null ? '' : ' · ' + fmt(kcal) + ' kcal')];
  if (!m.complete) parts.push(matchCountText(m));
  return { text: parts.join(' · '), canLog: true, label: 'Log ' + what + ' of ' + String(m.name || 'this recipe') };
}

// One Claude request takes at most `max` rows. The rest wait for the next run.
export function matchBatch(ids, max = 15) { return { send: ids.slice(0, max), rest: ids.slice(max) }; }

// Matching works by Search (the default: no Claude, no credit) or by Claude. Rows per request, as the server allows.
export const MATCH_MAX = { search: 40, claude: 15 };  // same as recipe_ai.SEARCH_MAX_ROWS and ai.RECIPE_MATCH_MAX

// The rows to send now and the ones left for the next run.
export const methodBatch = (method, ids) => matchBatch(ids, MATCH_MAX[method === 'claude' ? 'claude' : 'search']);

// The heading of a waiting proposal: Search suggestions say so, so nobody mistakes them for a Claude answer.
export const proposalHead = (p) => (p && p.method === 'search' ? (p.food ? 'Suggested Match' : 'Search Result') : 'Claude Suggests');

// ---------- Match and Match With Claude on the recipe screen (issue #56) ----------

export const AUTO_MATCH_LOADING = 'Finding Matches...';
export const AUTO_MATCH_FAILED = sentence('Suggestions could not be found just now. Tap Match again to try once more');
export const RATE_LIMIT_NOTE = sentence('USDA lookup limit reached. Rows below were not searched');
export const AUTO_CLAUDE_FAILED = sentence('Claude could not match the rest just now. Tap Match to try again');

// Claude's answers to keep: a row Claude found no food for keeps the Search proposal it already has.
export const claudeKeep = (answers, proposals) =>
  (answers || []).filter((p) => p.food || !(proposals && proposals[p.item_id] && proposals[p.item_id].food));

export const PREVIOUS_CUE = 'From Previous Recipe';

// What to do with the answer. Rows that were matched or skipped while it ran are left alone. found: rows that got a food.
// fresh: the proposals to keep waiting.
export function autoMatchResult(items, proposals) {
  const open = new Set(unmatchedIds(items));
  const fresh = (proposals || []).filter((p) => open.has(p.item_id));
  return { fresh, found: fresh.filter((p) => p.food).map((p) => p.item_id) };
}

// The quiet note when the shared USDA rate limit skipped rows, else ''.
export const rateLimitNote = (r) => (r && (r.rate_limited || (r.proposals || []).some((p) => p.skipped)) ? RATE_LIMIT_NOTE : '');

// Proposal lines: "Wheat flour, 1 1/2 cup, 188 g" with the kind as a word, so color is never the only cue. A proposal whose
// amount could not be worked out says so; Accept then attaches it as Check Amount.
export function proposalText(p) {
  if (!p || p.kind === 'none' || !p.food) return sentence(p && p.note ? p.note : 'Claude found no match. Search for it, or skip it');
  const name = p.food.brand ? p.food.name + ' (' + p.food.brand + ')' : p.food.name;
  return name + ', ' + matchedAmountText(p.amount, p.unit, p.grams) + (p.check ? ' (check the amount)' : '');
}

// ---------- Recipes tab ----------

// Meal tags as a short label: "Breakfast, Dinner", or "Untagged".
export function tagsText(meals) {
  const list = MEALS.filter((m) => (meals || []).indexOf(m) >= 0).map((m) => MEAL_LABELS[m]);
  return list.length ? list.join(', ') : 'Untagged';
}

// "Makes 4 servings" or "Makes 1 serving". A recipe without servings makes one.
export function servingsText(meal) {
  const n = meal && meal.servings > 0 ? meal.servings : 1;
  return 'Makes ' + servingText(n) + (n === 1 ? ' serving' : ' servings');
}

// The second line of a recipe on the Recipes tab: "3 of 8 matched" or "4 items - 520 kcal", then servings and tags.
export function recipeListSub(meal, kcalText) {
  return [recipeSubText(meal, kcalText), servingsText(meal), tagsText(meal.meals)].join(' · ');
}

// One line of per serving numbers: "520 kcal, 60 g carbs, 20 g protein, 18 g fat".
export function perServingText(meal, fmt) {
  const p = meal.per_serving || {};
  const v = (k) => fmt(p[k] == null ? 0 : p[k]);
  return v('kcal') + ' kcal, ' + v('carbs') + ' g carbs, ' + v('protein') + ' g protein, ' + v('fat') + ' g fat';
}

// The note on the log checklist: amounts for `want` servings of a recipe that makes `per`. '' for one serving of a one serving recipe.
export function logAmountText(want, per) {
  if (per > 1) return 'Amounts are for ' + servingText(want) + ' of ' + servingText(per) + ' servings.';
  return want !== 1 ? 'Amounts are for ' + servingText(want) + ' servings.' : '';
}

// Rows that do not count but should: unmatched and Check Amount rows of the needed ones (skipped and reference lines are left out on purpose).
export const notCounted = (meal) => Math.max(0, (meal.needed != null ? meal.needed : (meal.items || []).length) - (meal.matched || 0));

// "5 ingredients are not counted." as the quiet note when logging.
const ingredientsText = (n, what) => n + (n === 1 ? ' ingredient is not ' : ' ingredients are not ') + what;
export const notCountedText = (n) => sentence(ingredientsText(n, 'counted.'));

// Every unmatched row (no food, not skipped).
export const unmatchedIds = (items) => items.filter((i) => matchState(i) === 'unmatched').map((i) => i.id);

// ---------- serving size and logging part of a recipe ----------

// Units a total yield can use, in the server's spelling (core.YIELD_UNITS).
export const YIELD_UNITS = [['g', 'g'], ['kg', 'kg'], ['oz', 'oz'], ['lb', 'lb'], ['ml', 'ml'], ['l', 'l'], ['floz', 'fl oz'], ['cup', 'cup'], ['tbsp', 'tbsp'], ['tsp', 'tsp']];
const YIELD_LABEL = {};
YIELD_UNITS.forEach(([u, l]) => { YIELD_LABEL[u] = l; });

// "1200 g", "6 cup", "1 1/2 l" for a yield, or '' when none.
export function yieldText(y) { return y ? qtyText(y.amount, y.unit) + ' ' + (YIELD_LABEL[y.unit] || y.unit) : ''; }

// The units a recipe is logged in (meal.portions from the server, or servings and percent for an older reply).
export function portionUnits(meal) {
  if (meal.portions && meal.portions.length) return meal.portions;
  return [{ unit: 'serving', label: 'servings', whole: meal.servings > 0 ? meal.servings : 1 }, { unit: 'pct', label: '% of recipe', whole: 100 }];
}

// Share of the whole recipe for amount (text or number) of unit: { fraction, amount } or { error }. Same rule as core.recipe_fraction.
export function portionFraction(meal, amount, unit) {
  const a = typeof amount === 'number' ? amount : parseAmount(amount);
  const p = portionUnits(meal).find((x) => x.unit === unit);
  if (a == null || !(a > 0) || !p) return { error: 'Enter an amount above zero.' };
  const fraction = a / p.whole;
  if (fraction > 100) return { error: 'That is more than 100 times the whole recipe.' };
  return { fraction, amount: a };
}

// Matched, not skipped rows scaled to a share of the whole recipe, for the log checklist.
export function portionItems(meal, fraction) {
  return (meal.items || []).filter((it) => it.food && !it.skipped && !it.check && it.food_id != null)
    .map((it) => ({ ...it, amount: Math.round(it.amount * fraction * 10000) / 10000 }));
}

// The note on the log checklist: "Amounts are for 1 of 4 servings.", "Amounts are for 25% of the recipe.",
// "Amounts are for 250 g of 1200 g." '' for the whole of a one serving recipe.
export function portionNote(meal, amount, unit) {
  const p = portionUnits(meal).find((x) => x.unit === unit);
  if (!p) return '';
  if (unit === 'serving') return logAmountText(amount, p.whole);
  if (unit === 'pct') return amount === 100 ? 'Amounts are for the whole recipe.' : 'Amounts are for ' + fmtAmount(amount) + '% of the recipe.';
  if (MASS_UNITS.indexOf(unit) >= 0) return 'Amounts are for ' + cookedLine(meal, amount, unit) + '.';
  const label = YIELD_LABEL[unit] || unit;
  return 'Amounts are for ' + qtyText(amount, unit) + ' ' + label + ' of ' + qtyText(p.whole, unit) + ' ' + label + '.';
}

// ---------- one Amount box (audit 2, screen P5) ----------
// The Amount box on the recipe screen reads "50%", "68 g", "1/2" or "2 servings": a unit typed after the number picks it in Of the
// recipe, when the recipe can be logged in it. { amount, unit } (unit null when none was typed) or null when there is no number.
const PORTION_WORDS = { '%': 'pct', pct: 'pct', percent: 'pct', g: 'g', gr: 'g', gram: 'g', grams: 'g', kg: 'kg', oz: 'oz', ounce: 'oz', ounces: 'oz',
  lb: 'lb', lbs: 'lb', pound: 'lb', pounds: 'lb', ml: 'ml', l: 'l', 'fl oz': 'floz', floz: 'floz', cup: 'cup', cups: 'cup', tbsp: 'tbsp', tsp: 'tsp',
  serving: 'serving', servings: 'serving', srv: 'serving', x: 'serving' };
export function portionInput(text, units) {
  const m = /^\s*(.*?\d[\d\s./,\u00bc-\u00be\u2150-\u215e]*?)\s*(%|[a-z][a-z .]*)?\s*$/i.exec(String(text == null ? '' : text));
  if (!m) return null;
  const amount = parseAmount(m[1].replace(',', '.'));
  if (amount == null) return null;
  const word = m[2] ? m[2].toLowerCase().replace(/\.$/, '').trim() : '';
  const unit = word ? PORTION_WORDS[word] || null : null;
  if (word && !unit) return null;
  const ok = !unit || (units || []).some((u) => u.unit === unit);
  return ok ? { amount, unit } : null;
}

// The live line under Amount (audit 2, screen P4): what that portion is worth before Log, "68 g of about 600 g · 171 kcal, 26 g carbs,
// 6 g protein, 5 g fat", or "1 serving · 378 kcal, ...". '' when the amount does not read.
export function portionLine(meal, amount, unit, fmt) {
  const f = portionFraction(meal, amount, unit);
  if (f.error) return '';
  const t = meal.totals || {};
  const v = (k) => fmt(Number(t[k] == null ? (k === 'kcal' ? meal.kcal || 0 : 0) : t[k]) * f.fraction);
  const head = MASS_UNITS.indexOf(unit) >= 0 ? cookedLine(meal, f.amount, unit) : recipeAmountText(f.amount, unit);
  return head + ' · ' + v('kcal') + ' kcal, ' + v('carbs') + ' g carbs, ' + v('protein') + ' g protein, ' + v('fat') + ' g fat';
}

// The header after the servings box: " servings · 1512 kcal in all · 378 per serving" (audit 2, screen P4).
export function recipeTotalsText(meal, fmt) {
  const n = meal.servings > 0 ? meal.servings : 1;
  const kcal = Number(meal.kcal || 0);
  return (n === 1 ? ' serving' : ' servings') + ' · ' + fmt(kcal) + ' kcal in all' + (n === 1 ? '' : ' · ' + fmt(kcal / n) + ' per serving');
}

// ---------- cooked weight (issue #77) ----------

const MASS_UNITS = ['g', 'kg', 'oz', 'lb'];

// meal.cooked from the server: { grams, set (the user typed or weighed it), source (user, claude, table), estimate }.
// Older replies have none: a weight yield counts as set, else nothing is known.
export function cookedOf(meal) {
  if (meal && meal.cooked) return meal.cooked;
  const y = meal && meal.yield;
  const k = { g: 1, kg: 1000, oz: 28.3495, lb: 453.592 }[y && y.unit];
  return k ? { grams: Math.round(y.amount * k * 10) / 10, set: true, source: 'user', estimate: null } : { grams: null, set: false, source: null, estimate: null };
}

// The tag beside Cooked Weight and under a weight amount: Estimated (Claude's or the ingredient total) or You Set It.
export const cookedTag = (meal) => { const c = cookedOf(meal); return c.set ? 'You Set It' : c.grams ? 'Estimated' : ''; };

// What the weight math used: "68 g of about 600 g" for an estimate, "68 g of 600 g" once the user set it. '' for other units.
export function cookedLine(meal, amount, unit) {
  const p = portionUnits(meal).find((x) => x.unit === unit);
  if (!p || MASS_UNITS.indexOf(unit) < 0 || !(Number(amount) > 0)) return '';
  const label = YIELD_LABEL[unit] || unit;
  const whole = cookedOf(meal).set ? p.whole : Math.round(p.whole * (unit === 'g' ? 1 : 10)) / (unit === 'g' ? 1 : 10);  // an estimate in whole grams (screen B10)
  return qtyText(Number(amount), unit) + ' ' + label + ' of ' + (cookedOf(meal).set ? '' : 'about ') + qtyText(whole, unit) + ' ' + label;
}

// Where logging a recipe starts: the server's log_start (my last log of this recipe) while its unit still works, else 1 serving.
export function logStart(meal) {
  const s = meal && meal.log_start;
  return s && s.amount > 0 && portionUnits(meal).some((p) => p.unit === s.unit) ? { amount: s.amount, unit: s.unit } : { amount: 1, unit: 'serving' };
}

// The Cooked Weight box as a yield for PATCH /api/meals/{id}: { yield } (null clears the user's number, so the estimate is back),
// { same: true } when the box still shows what it was filled with, or { error }.
export function cookedYield(text, shown) {
  const t = String(text == null ? '' : text).trim();
  if (!t) return { yield: null };
  if (t === String(shown == null ? '' : shown).trim()) return { same: true };
  const g = parseAmount(t);
  if (g == null || !(g > 0) || g > 1000000) return { error: 'The cooked weight must be a number of grams above zero, or blank.' };
  return { yield: { amount: g, unit: 'g' } };
}

// Weigh It: the full pot less the empty pot. { grams, empty } or { error }. The empty pot may be 0 (a scale set to zero).
export function weighResult(fullText, emptyText) {
  const full = parseAmount(fullText);
  const empty = String(emptyText == null ? '' : emptyText).trim() ? parseAmount(emptyText) : 0;
  if (full == null || !(full > 0)) return { error: 'Enter what the full pot weighs in grams.' };
  if (empty == null || empty < 0) return { error: 'Enter what the empty pot weighs in grams, or 0.' };
  if (!(full - empty > 0)) return { error: 'The full pot must weigh more than the empty pot.' };
  if (full - empty > 1000000) return { error: 'That is more than 1000000 g.' };
  return { grams: Math.round((full - empty) * 10) / 10, empty };
}

// ---------- a logged recipe on Today (one recipe log) ----------

// A recipe log is one item of /api/day with kind recipe: the recipe's name, the portion logged, the summed nutrients and its
// ingredient rows as parts. Plain entries have kind food (older replies have no kind).
export const isRecipeLog = (e) => !!e && e.kind === 'recipe';

// How much of a recipe was logged: "1 serving", "1/2 serving", "2 servings", "25% of the recipe", "250 g", "1 cup".
export function recipeAmountText(amount, unit) {
  const n = Number(amount);
  if (unit === 'serving') return servingText(n) + (n > 1 ? ' servings' : ' serving');
  if (unit === 'pct') return fmtAmount(n) + '% of the recipe';
  return qtyText(n, unit) + ' ' + (YIELD_LABEL[unit] || unit);
}

// The amount column of a Today row, for a plain entry or a recipe log.
export const entryAmountText = (e) => (isRecipeLog(e) ? recipeAmountText(e.amount, e.unit) : amountText(e.amount, e.unit));

// Save As Recipe from Today: one checklist row per Today row, { ids, name, text }. A recipe log stands for its ingredient
// rows, so the new recipe holds ingredients and never a recipe inside a recipe. Rows whose food is gone are left out.
export function saveRecipeRows(entries) {
  const out = [];
  for (const e of entries || []) {
    if (isRecipeLog(e)) {
      const ids = (e.parts || []).filter((p) => p.food_id != null).map((p) => p.id);
      if (ids.length) out.push({ ids, name: e.name, text: recipeAmountText(e.amount, e.unit), recipe: true });
    } else if (e.food_id != null) out.push({ ids: [e.id], name: e.name, text: amountText(e.amount, e.unit), recipe: false });
  }
  return out;
}

// Entry ids of the ticked rows of saveRecipeRows, in order.
export const tickedIds = (rows, ticked) => rows.reduce((ids, r, i) => (ticked[i] ? ids.concat(r.ids) : ids), []);

// A recipe log at another share of the recipe, for the live numbers before Save: every nutrient scaled like its rows.
// The server works each row out again on Save, so this is a preview only.
export function scaledLog(log, fraction) {
  const k = log.fraction > 0 ? fraction / log.fraction : 1;
  const out = { ...log };
  ['kcal', 'carbs', 'protein', 'fat', ...MICROS.map((m) => m.key)].forEach((key) => {
    if (log[key] != null) out[key] = roundTo(Number(log[key]) * k, 2);
  });
  return out;
}

export const partsText = (n) => plural(n, 'ingredient');

// ---------- Import Recipe photos ----------

export const MAX_PHOTOS = 3;  // same as ai.MAX_IMAGES on the server
export const PHOTOS_TEXT = 'Choose up to 3 photos or screenshots of the ingredient list.';

// The photos to send: at most MAX_PHOTOS, with a clear warning when more were chosen. { files, warning }
export function photoPick(files, max = MAX_PHOTOS) {
  const all = files || [];
  if (all.length <= max) return { files: all.slice(), warning: '' };
  return { files: all.slice(0, max), warning: 'You chose ' + all.length + ' photos. Choose up to ' + max + '. Only the first ' + max + ' will be sent.' };
}

// The amount in `unit` for a share of the recipe, rounded for the box: 1 decimal for percent, grams and millilitres, else 3.
export function portionAmount(meal, fraction, unit) {
  const p = portionUnits(meal).find((x) => x.unit === unit);
  if (!p) return null;
  const f = ['pct', 'g', 'ml'].indexOf(unit) >= 0 ? 10 : 1000;
  return Math.round(fraction * p.whole * f) / f;
}
