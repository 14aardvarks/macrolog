// Pantry (v110): the household's own items, Search Database (the one place the app searches Open Food Facts and USDA live),
// adding a result and entering an item by hand. The look follows openPantry: one rounded card holding the list, rows split by
// a thin line, a bold name with a small pill, muted detail lines; results and the ways to add are large tappable option cards.
// Scan borrows Add's scanner (app.js pantryscan); a found code opens renderPantryCode.
import { api } from './api.js';
import { h, field, message, show } from './dom.js';
import { toast } from './toast.js';
import { fmtNum, fmtAmount, sentence, sourceLabel, digitsOnly, parseDecimal, plural, latestGuard } from './util.js';
import { resolveMissed } from './recipebuild.js';

export const NO_HOUSEHOLD_TEXT = 'You are not in a household yet. Create or join one to have a Pantry.';
export const NO_HOUSEHOLD_HINT = 'Your Pantry is shared with the people in your household. Create one, or join one with the code a member gives you.';
export const EMPTY_TEXT = 'Nothing in the Pantry yet. Scan a barcode or search the database to add your first item.';
export const DATABASES = [{ value: 'all', label: 'All' }, { value: 'off', label: 'Open Food Facts' }, { value: 'fdc', label: 'USDA' }];

// ---------- pure helpers (tests/ui/pantry.test.mjs) ----------

// A search or add answered 400 because the user has no household (the server's plain message names the household).
export function isNoHousehold(err) {
  return !!err && err.status === 400 && /household/i.test(err.message || '');
}

// "Per 1 cup (240 ml)" from the label text, else "Per 2 tbsp".
export function servingText(f) {
  const label = String((f && f.label_text) || '').trim();
  if (label) return 'Per ' + label;
  const amt = f && f.serving_amount != null ? fmtAmount(f.serving_amount) : '1';
  return 'Per ' + amt + ' ' + ((f && f.serving_unit) || 'serving');
}

// "120 kcal · P 3 · C 20 · F 2"; a missing value reads ?.
export function macroLine(f) {
  const v = (k, d) => (f && f[k] != null && Number.isFinite(Number(f[k])) ? fmtNum(Number(f[k]), d) : '?');
  return v('kcal', 0) + ' kcal · P ' + v('protein', 1) + ' · C ' + v('carbs', 1) + ' · F ' + v('fat', 1);
}

// The muted line under a name: brand, then where a search result comes from, then the barcode.
export function metaLine(f, withOrigin) {
  if (!f) return '';
  return [f.brand, withOrigin ? sourceLabel(f.source) : '', f.barcode].filter((x) => x && String(x).trim()).join(' · ');
}

// The filter box on the Pantry: name, brand or barcode, any case; a typed barcode matches with or without spaces.
export function pantryFilter(foods, q) {
  const t = String(q || '').trim().toLowerCase();
  if (!t) return foods || [];
  const digits = digitsOnly(t);
  return (foods || []).filter((f) => [f.name, f.brand].some((x) => String(x || '').toLowerCase().includes(t))
    || (digits.length >= 3 && digitsOnly(f.barcode).includes(digits)));
}

// The heading line: "Arthur Household, 12 items".
export function pantrySub(data) {
  const n = ((data && data.foods) || []).length;
  return (data && data.household ? data.household.name + ', ' : '') + plural(n, 'item');
}

// What POST /api/pantry gets for a search result: the food as Search Database returned it, without the Pantry only fields.
const NOT_SENT = ['id', 'pantry_id', 'in_use', 'added_at', 'added_by', 'photo', 'ai_micros', 'own'];
export function addBody(c) {
  const out = {};
  for (const k of Object.keys(c || {})) if (!NOT_SENT.includes(k)) out[k] = c[k];
  return out;
}

export function addedText(r) {
  const name = (r && r.name) || 'It';
  return r && r.added === false ? '"' + name + '" is already in the Pantry.' : 'Added "' + name + '" to the Pantry.';
}

// The manual form's values as the body of POST /api/pantry, or { error } naming what to fix. Name and calories are enough;
// without calories the three macros are needed (the server estimates calories from them).
export function manualBody(v) {
  const name = String(v.name || '').trim();
  const num = (k) => { const t = String(v[k] == null ? '' : v[k]).trim(); return t === '' ? null : parseDecimal(t); };
  const out = { source: 'custom', name, brand: String(v.brand || '').trim() || null, serving_amount: num('serving_amount'),
    serving_unit: String(v.serving_unit || '').trim() || 'serving', barcode: digitsOnly(v.barcode) || null,
    kcal: num('kcal'), carbs: num('carbs'), protein: num('protein'), fat: num('fat') };
  const bad = [];
  if (!name) bad.push('Name');
  for (const [k, label] of [['kcal', 'Calories'], ['carbs', 'Carbs'], ['protein', 'Protein'], ['fat', 'Fat']]) {
    const raw = String(v[k] == null ? '' : v[k]).trim();
    if (raw !== '' && (out[k] == null || out[k] < 0)) bad.push(label);
  }
  if (String(v.serving_amount == null ? '' : v.serving_amount).trim() !== '' && !(out.serving_amount > 0)) bad.push('Serving amount');
  if (out.kcal == null && !bad.includes('Calories') && ['carbs', 'protein', 'fat'].some((k) => out[k] == null)) bad.push('Calories');
  if (bad.length) return { error: 'Check ' + bad.join(', ') + '.' };
  if (out.serving_amount == null) out.serving_amount = 1;
  return out;
}

// ---------- shared bits ----------

function noHouseholdBox(note, ctx) {
  return h('div', { class: 'pantry-card pantry-empty', role: 'note' },
    h('h2', null, 'No Household Yet'),
    h('p', null, sentence(note) || NO_HOUSEHOLD_TEXT),
    h('p', { class: 'sub' }, NO_HOUSEHOLD_HINT),
    ctx ? h('button', { class: 'btn primary pantry-household', type: 'button', onclick: () => ctx.go('household') }, 'Create or Join a Household') : null);
}

function backBar(ctx) {
  return h('div', { class: 'bar' }, h('button', { class: 'btn ghost', type: 'button', onclick: ctx.back }, 'Back'));
}

// One Pantry row: tapping it opens the picker to log it.
function pantryRow(f, ctx) {
  const mine = ctx.user && f.added_by && f.added_by.id === ctx.user.id;
  return h('li', { class: 'pantry-item' },
    h('button', { class: 'pantry-open', type: 'button', onclick: () => ctx.go('picker', { foodId: f.id, nav: 'pantry' }) },
      h('span', { class: 'pantry-name' }, h('b', null, f.name), f.in_use ? h('span', { class: 'tag pantry-tag' }, 'In Use') : null),
      metaLine(f) ? h('small', null, metaLine(f)) : null,
      h('small', null, servingText(f) + ': ' + macroLine(f)),
      f.added_by && !mine ? h('small', null, 'Added by ' + f.added_by.name) : null));
}

// A Search Database result as an option card. Tapping adds it; one already in the Pantry says so and adds nothing.
// use: Search Database opened for one recipe ingredient (v110), where every result, in the Pantry or not, can be used for it.
export function candidateCard(c, onAdd, use) {
  if (use) {
    const b = h('button', { class: 'optbtn pantry-cand pantry-use', type: 'button', 'aria-label': 'Use ' + c.name + ' for this ingredient',
      onclick: () => { if (!b.disabled) onAdd(c, b); } },
    h('span', { class: 'pantry-name' }, h('b', null, c.name), c.pantry_id != null ? h('span', { class: 'tag pantry-tag in' }, 'In Pantry') : null,
      h('span', { class: 'pantry-add', 'aria-hidden': 'true' }, 'Use')),
    metaLine(c, true) ? h('small', null, metaLine(c, true)) : null,
    h('small', null, servingText(c) + ': ' + macroLine(c)));
    return b;
  }
  const inPantry = c.pantry_id != null;
  const btn = h('button', { class: 'optbtn pantry-cand' + (inPantry ? ' in-pantry' : ''), type: 'button', 'aria-disabled': inPantry ? 'true' : null,
    onclick: () => { if (c.pantry_id == null && !btn.disabled) onAdd(c, btn); } },
  h('span', { class: 'pantry-name' }, h('b', null, c.name), inPantry ? h('span', { class: 'tag pantry-tag in' }, 'In Pantry')
    : h('span', { class: 'pantry-add', 'aria-hidden': 'true' }, 'Add')),
  metaLine(c, true) ? h('small', null, metaLine(c, true)) : null,
  h('small', null, servingText(c) + ': ' + macroLine(c)));
  if (!inPantry) btn.setAttribute('aria-label', 'Add ' + c.name + ' to the Pantry');
  return btn;
}

// The texts after a Pantry item was used for a recipe ingredient.
export const usedText = (name) => 'Using "' + (name || 'it') + '" for this ingredient.';
export const addedToRecipeText = (name) => 'Added "' + (name || 'It') + '" to the Pantry and the recipe.';

// Search Database or Enter It Yourself for one recipe ingredient (pick: { mealId, itemId }): the food becomes the line's match.
async function pickFor(pick, foodId) {
  return api.reviewDecide(pick.mealId, pick.itemId, { action: 'pick', food_id: foodId });
}

// The results list with add wired: POST, then the card turns into In Pantry and the toast says what happened.
// pick: Search Database for one recipe ingredient; a tapped result joins the Pantry if needed, is used for the line, and the
// screen goes back to the review.
function resultsList(results, status, ctx, pick) {
  async function use(c, btn) {
    btn.disabled = true;
    show(status, null);
    try {
      let id = c.pantry_id;
      if (id == null) { const r = await api.addToPantry(addBody(c)); id = r.id; c.pantry_id = id; }
      await pickFor(pick, id);
      toast(usedText(c.name));
      ctx.back();
    } catch (e) {
      btn.disabled = false;
      show(status, message(isNoHousehold(e) ? NO_HOUSEHOLD_TEXT : e.message, 'error'));
    }
  }
  if (pick) return h('div', { class: 'pantry-results' }, results.map((c) => candidateCard(c, use, true)));
  async function add(c, btn) {
    btn.disabled = true;
    show(status, null);
    try {
      const r = await api.addToPantry(addBody(c));
      c.pantry_id = r.id;
      btn.replaceWith(candidateCard(c, add));
      toast(addedText({ ...r, name: r.name || c.name }));
    } catch (e) {
      btn.disabled = false;
      show(status, message(isNoHousehold(e) ? NO_HOUSEHOLD_TEXT : e.message, 'error'));
    }
  }
  return h('div', { class: 'pantry-results' }, results.map((c) => candidateCard(c, add)));
}

function manualLink(ctx, params, text) {
  return h('button', { class: 'optbtn pantry-manual', type: 'button', onclick: () => ctx.go('pantrymanual', params) },
    h('b', null, text || 'Enter It Yourself'), h('small', null, 'Type the name and label values'));
}

// ---------- screens ----------

// The Pantry tab.
export async function renderPantry(root, ctx) {
  const data = await api.pantry();
  const screen = h('section', { class: 'screen pantry' }, h('h1', null, 'Pantry'));
  root.appendChild(screen);
  if (!data || !data.household) { screen.appendChild(noHouseholdBox(data && data.note, ctx)); return; }
  const foods = data.foods || [];
  const filter = h('input', { type: 'search', placeholder: 'Search Name, Brand or Barcode', 'aria-label': 'Filter the Pantry', autocomplete: 'off' });
  const listBox = h('div', null);
  const paint = () => {
    const shown = pantryFilter(foods, filter.value);
    show(listBox, !foods.length
      ? h('div', { class: 'pantry-card pantry-empty' }, h('p', null, EMPTY_TEXT), manualLink(ctx, { back: 1 }))
      : !shown.length ? h('div', { class: 'pantry-card pantry-empty' }, h('p', { class: 'sub' }, 'Nothing in the Pantry matches.'))
        : h('ul', { class: 'pantry-card pantry-list' }, shown.map((f) => pantryRow(f, ctx))));
  };
  filter.addEventListener('input', paint);
  screen.appendChild(h('p', { class: 'sub' }, pantrySub(data)));
  screen.appendChild(h('div', { class: 'ptop' }, foods.length ? filter : null,
    h('button', { class: 'btn primary pantry-scan', type: 'button', onclick: () => ctx.go('pantryscan', { autostart: true }) }, 'Scan'),
    h('button', { class: 'btn pantry-search', type: 'button', onclick: () => ctx.go('pantrysearch', { q: filter.value.trim() }) }, 'Search Database')));
  screen.appendChild(listBox);
  if (foods.length) screen.appendChild(h('button', { class: 'link-btn pantry-manual-link', type: 'button', onclick: () => ctx.go('pantrymanual', { back: 1 }) }, 'Enter an Item Yourself'));
  paint();
}

// Search Database: a typed search of Open Food Facts and USDA, run on Search only (each one is a live request).
// params.pick { mealId, itemId }: opened from Review Ingredients for one line, so a tapped result is used for it (v110).
export function renderPantrySearch(root, params, ctx) {
  const pick = params.pick && params.pick.mealId != null && params.pick.itemId != null ? params.pick : null;
  let source = 'all';
  const guard = latestGuard();
  const input = h('input', { type: 'search', placeholder: 'e.g. oat milk', 'aria-label': 'Search Open Food Facts and USDA', autocomplete: 'off', value: params.q || '' });
  const status = h('div', { 'aria-live': 'polite' });
  const out = h('div', null);
  const chips = h('div', { class: 'chips pantry-sources', role: 'group', 'aria-label': 'Database' }, DATABASES.map((d) =>
    h('button', { class: 'chip', type: 'button', 'aria-pressed': d.value === source ? 'true' : 'false', 'data-source': d.value,
      onclick: () => { source = d.value; chips.querySelectorAll('.chip').forEach((b) => b.setAttribute('aria-pressed', b.dataset.source === source ? 'true' : 'false')); if (input.value.trim()) run(); } }, d.label)));
  async function run(e) {
    if (e) e.preventDefault();
    const q = input.value.trim();
    if (!q) { show(status, message('Type what to search for.', 'error')); return; }
    const t = guard.next();
    show(out, null);
    show(status, message('Searching...'));
    try {
      const r = await api.pantrySearch(q, source);
      if (!guard.isLatest(t)) return;
      const results = r.results || [];
      show(status, r.note ? h('p', { class: 'sub' }, sentence(r.note)) : results.length ? null : h('p', { class: 'sub' }, 'No results.'));
      show(out, h('div', null, results.length ? resultsList(results, status, ctx, pick) : null,
        manualLink(ctx, { name: q, back: 2, ...(pick ? { pick, nav: 'recipes' } : {}) }, results.length ? 'Not Here? Enter It Yourself' : null)));
    } catch (err) {
      if (!guard.isLatest(t)) return;
      show(status, isNoHousehold(err) ? noHouseholdBox(err.message, ctx) : message(err.message, 'error'));
    }
  }
  root.appendChild(h('section', { class: 'screen pantry' }, backBar(ctx), h('h1', null, 'Search Database'),
    h('p', { class: 'sub' }, pick ? 'Search Open Food Facts and USDA. Tap a result to use it for this ingredient; it joins the Pantry too.'
      : 'Search Open Food Facts and USDA. Tap a result to add it to the Pantry.'),
    h('form', { class: 'ptop', role: 'search', onsubmit: run }, input, h('button', { class: 'btn primary', type: 'submit' }, 'Search')),
    chips, status, out));
  if (params.q) run(); else root.addEventListener('mounted', () => setTimeout(() => input.focus(), 0));
}

// A scanned or typed barcode, looked up in Open Food Facts and USDA.
export async function renderPantryCode(root, params, ctx) {
  const code = String(params.code || '');
  let r;
  try { r = await api.pantryBarcode(code); } catch (err) {
    if (!isNoHousehold(err)) throw err;
    root.appendChild(h('section', { class: 'screen pantry' }, backBar(ctx), h('h1', null, 'Pantry'), noHouseholdBox(err.message, ctx)));
    return;
  }
  const results = (r && r.results) || [];
  const status = h('div', { 'aria-live': 'polite' });
  const again = h('button', { class: 'btn', type: 'button', onclick: () => ctx.go('pantryscan', { autostart: true }, true) }, 'Scan Again');
  if (results.length) {
    root.appendChild(h('section', { class: 'screen pantry' }, backBar(ctx), h('h1', null, 'Barcode ' + code),
      h('p', { class: 'sub' }, 'Tap the match to add it to the Pantry.'),
      resultsList(results, status, ctx), status,
      h('div', { class: 'row wrap' }, again)));
    return;
  }
  root.appendChild(h('section', { class: 'screen pantry' }, backBar(ctx), h('h1', null, 'Not Found'),
    h('p', { class: 'sub' }, sentence(r && r.note) || 'No product matched ' + code + '.'),
    r && r.valid === false ? null : manualLink(ctx, { barcode: code, back: 2 }),  // the scanner was replaced by this screen
    h('button', { class: 'optbtn', type: 'button', onclick: () => ctx.go('pantrysearch', {}, true) },
      h('b', null, 'Search by Name'), h('small', null, 'Look it up in Open Food Facts and USDA')),
    h('div', { class: 'row wrap' }, again)));
}

// Enter It Yourself: name and calories are enough, the serving is one serving unless changed. params: name, barcode, and back,
// how many steps back the Pantry is (the screen returns there after saving). v110: recipe (a recipe id, for a Quick Scan barcode
// nothing knew): once saved the item is added to that recipe too (POST /api/recipes/{id}/lines as a food_id). pick ({ mealId,
// itemId }, from Review Ingredients): once saved the item is used for that line.
export function renderPantryManual(root, params, ctx) {
  const f = {
    name: field('Name', { value: params.name || '', autocomplete: 'off' }),
    kcal: field('Calories per serving', { inputmode: 'decimal', autocomplete: 'off', placeholder: 'Blank estimates from macros' }),
    carbs: field('Carbs g', { inputmode: 'decimal', autocomplete: 'off', placeholder: '0' }),
    protein: field('Protein g', { inputmode: 'decimal', autocomplete: 'off', placeholder: '0' }),
    fat: field('Fat g', { inputmode: 'decimal', autocomplete: 'off', placeholder: '0' }),
    brand: field('Brand (optional)', { autocomplete: 'off' }),
    serving_amount: field('Serving amount', { inputmode: 'decimal', autocomplete: 'off', value: '1' }),
    serving_unit: field('Serving unit (g, ml, cup, slice, serving...)', { autocomplete: 'off', autocapitalize: 'none', value: 'serving' }),
    barcode: field('Barcode (optional)', { inputmode: 'numeric', autocomplete: 'off', value: params.barcode || '' }),
  };
  const status = h('div', { 'aria-live': 'polite' });
  const save = h('button', { class: 'btn primary', type: 'submit' }, 'Add to Pantry');
  async function submit(e) {
    e.preventDefault();
    const vals = {};
    for (const k of Object.keys(f)) vals[k] = f[k].input.value;
    const body = manualBody(vals);
    if (body.error) { show(status, message(body.error, 'error')); return; }
    save.disabled = true;
    try {
      const r = await api.addToPantry(body);
      let text = addedText({ ...r, name: r.name || body.name });
      if (params.recipe != null) {
        await api.addRecipeLines(params.recipe, { scans: [{ food_id: r.id }] });
        resolveMissed(params.recipe, params.barcode);
        text = addedToRecipeText(r.name || body.name);
      } else if (params.pick && params.pick.mealId != null) {
        await pickFor(params.pick, r.id);
        text = 'Added "' + (r.name || body.name) + '" to the Pantry. ' + usedText(r.name || body.name);
      }
      if (params.back > 0) ctx.leave(params.back, () => toast(text));
      else { toast(text); ctx.go('pantry', {}, true); }
    } catch (err) {
      save.disabled = false;
      show(status, isNoHousehold(err) ? noHouseholdBox(err.message, ctx) : message(err.message, 'error'));
    }
  }
  root.appendChild(h('form', { class: 'screen pantry', novalidate: '', onsubmit: submit }, backBar(ctx),
    h('h1', null, 'Enter It Yourself'),
    h('p', { class: 'sub' }, 'Name and calories are enough. Values are for one serving.'),
    h('div', { class: 'pantry-card' }, f.name, f.kcal, h('div', { class: 'grid3' }, f.carbs, f.protein, f.fat),
      h('details', { class: 'more more-details', open: !!params.barcode }, h('summary', null, 'More Details'),
        f.brand, h('div', { class: 'grid2' }, f.serving_amount, f.serving_unit), f.barcode)),
    status, save));
  root.addEventListener('mounted', () => setTimeout(() => (params.name ? f.kcal : f.name).input.focus(), 0));
}

