// A recipe in steps (v110): Add Recipe asks only for a name (and servings), which makes an empty recipe; Add Ingredients then fills it,
// as often as needed. Ingredients come from Quick Scan (barcodes one after another, no stop and no question per scan), typed lines,
// or Read a Recipe (the import screens, pasted text, a web address or photos). One Add Ingredients tap sends the whole batch
// (POST /api/recipes/{id}/lines). A barcode nothing knows comes back as missed and goes to the Pantry's own Enter It Yourself with
// the barcode filled in; once saved there it joins the recipe (pantry.js). The review of what was added is one line at a time
// (js/recipereview.js). The look is the Pantry's: rounded cards, thin dividers, option cards for the ways to add.
import { api } from './api.js';
import { h, field, message, show } from './dom.js';
import { toast } from './toast.js';
import { parseAmount, plural, sentence } from './util.js';
import { parseIngredientLine, reviewDraft, reviewBody } from './recipeimport.js';

export const NAME_MAX = 200;  // same as the server's recipe name limit
export const SERVINGS_MAX = 1000;
export const NOT_FOUND_TEXT = 'No product matched these barcodes. Enter one yourself to add it to the Pantry and to this recipe.';

// ---------- the batch waiting to be sent, kept for the visit per recipe ----------
// scans: [{ barcode }] in scan order; text: the typed lines; missed: [{ barcode, note, valid }] the server could not find.
const sessions = new Map();
export function fillSession(mealId) {
  const k = String(mealId);
  if (!sessions.has(k)) sessions.set(k, { scans: [], text: '', missed: [] });
  return sessions.get(k);
}
export function clearFillSessions() { sessions.clear(); }

// A barcode entered by hand from the Not Found list joined the recipe, so it leaves the list.
export function resolveMissed(mealId, barcode) {
  const s = fillSession(mealId);
  s.missed = s.missed.filter((m) => m.barcode !== String(barcode || ''));
}

// ---------- pure helpers (tests/ui/recipebuild.test.mjs) ----------

// The body of POST /api/meals/new, or { error }. Servings blank means the server's default (1).
export function newMealBody(name, servings) {
  const n = String(name || '').trim();
  if (!n) return { error: 'Give the recipe a name.' };
  if (n.length > NAME_MAX) return { error: 'Keep the name to ' + NAME_MAX + ' characters or fewer.' };
  const t = String(servings == null ? '' : servings).trim();
  if (!t) return { body: { name: n } };
  const v = parseAmount(t.replace(',', '.'));
  if (v == null || !(v > 0) || v > SERVINGS_MAX) return { error: 'Servings must be a number above zero.' };
  return { body: { name: n, servings: v } };
}

// Typed lines as the import rows the server stores ("2 cups rice"), one per line, or { error } naming the line to fix.
export function typedIngredients(text) {
  const lines = String(text || '').split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
  const rows = lines.map(parseIngredientLine).filter(Boolean);
  if (!rows.length) return { ingredients: [] };
  const r = reviewBody({ ...reviewDraft({ ingredients: rows }), name: 'Recipe', servings: '' });
  return r.error ? { error: r.error } : { ingredients: r.body.ingredients };
}

// The body of POST /api/recipes/{id}/lines for what is waiting, or { error }. Nothing waiting is an error too.
export function linesBody(session) {
  const typed = typedIngredients(session.text);
  if (typed.error) return typed;
  const scans = session.scans.map((s) => ({ barcode: s.barcode }));
  if (!typed.ingredients.length && !scans.length) return { error: 'Scan a barcode or type an ingredient first.' };
  return { body: { ...(typed.ingredients.length ? { ingredients: typed.ingredients } : {}), ...(scans.length ? { scans } : {}) } };
}

// How many ingredients the Add button sends: every scan and every typed line that reads as one.
export function waitingCount(session) {
  const typed = String(session.text || '').split(/\r?\n/).map((x) => x.trim()).filter(Boolean).map(parseIngredientLine).filter(Boolean);
  return session.scans.length + typed.length;
}

// The scans the server could not find, as the Not Found list keeps them.
export function missedScans(res) {
  return ((res && res.scans) || []).filter((s) => s.status === 'missed' && s.barcode)
    .map((s) => ({ barcode: s.barcode, note: s.note || '', valid: s.valid !== false }));
}

// "Added 4 ingredients. 1 seasoning is not counted. 1 barcode was not found."
export function addedLinesText(res) {
  const added = ((res && res.added) || []).length;
  const auto = ((res && res.auto_skipped) || []).length;
  const missed = missedScans(res).length;
  const parts = [added ? 'Added ' + plural(added, 'ingredient') + '.' : 'Nothing was added.'];
  if (auto) parts.push(plural(auto, 'seasoning') + (auto === 1 ? ' is' : ' are') + ' not counted.');
  if (missed) parts.push(plural(missed, 'barcode') + (missed === 1 ? ' was' : ' were') + ' not found.');
  return parts.join(' ');
}

// Missed scans join the list once per barcode.
export function mergeMissed(list, more) {
  const out = list.slice();
  for (const m of more) if (!out.some((x) => x.barcode === m.barcode)) out.push(m);
  return out;
}

// ---------- shared bits ----------

const backBar = (ctx) => h('div', { class: 'bar' }, h('button', { class: 'btn ghost', type: 'button', onclick: ctx.back }, 'Back'));

// The list of codes a Quick Scan collected, each with Remove. onChange runs after a removal.
function scanList(session, onChange) {
  if (!session.scans.length) return null;
  return h('ul', { class: 'pantry-card pantry-list scan-list' }, session.scans.map((s, i) =>
    h('li', { class: 'pantry-item scan-item' },
      h('span', { class: 'scan-code' }, h('b', null, 'Barcode ' + s.barcode), h('small', null, 'Scan ' + (i + 1))),
      h('button', { class: 'btn small ghost', type: 'button', 'aria-label': 'Remove barcode ' + s.barcode + ', scan ' + (i + 1),
        onclick: () => { session.scans.splice(i, 1); onChange(); } }, 'Remove'))));
}

// ---------- screens ----------

// Add Recipe: the name, servings if known, Create. The recipe exists at once (no ingredients yet), then Add Ingredients opens.
// Read a Whole Recipe keeps the one step import (Claude fills the name and every ingredient), unchanged.
export function renderRecipeNew(root, params, ctx) {
  const name = field('Recipe name', { autocomplete: 'off', maxlength: String(NAME_MAX), value: params.name || '' });
  const servings = field('Servings (optional)', { inputmode: 'decimal', autocomplete: 'off', placeholder: '1' });
  const status = h('div', { 'aria-live': 'polite' });
  const create = h('button', { class: 'btn primary recipe-create', type: 'submit' }, 'Create Recipe');
  async function submit(e) {
    if (e) e.preventDefault();
    const b = newMealBody(name.input.value, servings.input.value);
    if (b.error) { show(status, message(b.error, 'error')); return; }
    create.disabled = true;
    try {
      const m = await api.newMeal(b.body);
      toast('Created "' + m.name + '". Now add its ingredients.');
      // The recipe screen takes this screen's place, so Back from Add Ingredients lands on the new recipe.
      ctx.go('recipeview', { mealId: m.id }, true);
      ctx.go('recipefill', { mealId: m.id });
    } catch (err) {
      create.disabled = false;
      show(status, message(err.message, 'error'));
    }
  }
  root.appendChild(h('form', { class: 'screen pantry recipe-new', novalidate: '', onsubmit: submit }, backBar(ctx),
    h('h1', null, 'Add Recipe'),
    h('p', { class: 'sub' }, 'A name is enough to start. Add the ingredients next, now or later.'),
    h('div', { class: 'pantry-card' }, name, servings),
    status, create,
    ctx.importRecipe ? h('button', { class: 'optbtn recipe-read-whole', type: 'button', onclick: () => ctx.importRecipe(true) },
      h('b', null, 'Read a Whole Recipe'), h('small', null, 'Paste it, give a web address or take photos, and Claude fills in the name and ingredients')) : null));
  root.addEventListener('mounted', () => setTimeout(() => name.input.focus(), 0));
}

// Quick Scan's list under the camera: how many so far, each code with Remove, and Done. add(code) is the scanner's lookup.
export function quickScanList(mealId, ctx) {
  const session = fillSession(mealId);
  const said = h('p', { class: 'sub quick-said', 'aria-live': 'polite' });
  const box = h('div');
  const done = h('button', { class: 'btn primary quick-done', type: 'button', onclick: () => ctx.back() }, 'Done');
  function paint() {
    show(box, scanList(session, paint));
    done.textContent = session.scans.length ? 'Done, ' + plural(session.scans.length, 'scan') : 'Done';
  }
  function add(code) {
    session.scans.push({ barcode: String(code) });
    said.textContent = 'Added ' + code + '. ' + plural(session.scans.length, 'barcode') + ' so far.';
    try { if (typeof navigator !== 'undefined' && navigator.vibrate) navigator.vibrate(60); } catch (e) { /* no vibration */ }
    paint();
  }
  paint();
  const el = h('div', { class: 'quick-scan' },
    h('p', { class: 'sub' }, 'Scan one product after another. Nothing is looked up until you add them.'),
    said, box, done);
  return { el, add, session };
}

// Add Ingredients for one recipe: Quick Scan, Read a Recipe, typed lines, then one Add for the whole batch. Barcodes nothing knows
// stay listed with Enter It Yourself. Review Ingredients goes through what is still open one line at a time.
export async function renderRecipeFill(root, params, ctx) {
  let meal = await api.meal(params.mealId);
  const s = fillSession(meal.id);
  const status = h('div', { 'aria-live': 'polite' });
  const sub = h('p', { class: 'sub' });
  const area = h('textarea', { rows: '5', autocomplete: 'off', id: 'fill-lines', 'aria-describedby': 'fill-lines-help',
    placeholder: '2 cups rice\n1 can black beans\n1 tsp cumin' });
  area.value = s.text;
  const scansBox = h('div');
  const missedBox = h('div');
  const addBtn = h('button', { class: 'btn primary fill-add', type: 'button', onclick: submit }, 'Add Ingredients');
  const reviewBtn = h('button', { class: 'btn fill-review', type: 'button', onclick: () => ctx.go('recipereview', { mealId: meal.id, back: 2 }) }, 'Review Ingredients');
  area.addEventListener('input', () => { s.text = area.value; paintCount(); });

  function paintCount() {
    const n = waitingCount(s);
    addBtn.textContent = n ? 'Add ' + plural(n, 'Ingredient') : 'Add Ingredients';
    reviewBtn.hidden = !(meal.pending > 0);
    const count = (meal.items || []).length;
    sub.textContent = meal.name + ', ' + (count ? plural(count, 'ingredient') + ' so far' : 'no ingredients yet');
  }
  function paintScans() {
    show(scansBox, s.scans.length ? h('div', null, h('h2', null, 'Scanned (' + s.scans.length + ')'), scanList(s, () => { paintScans(); paintCount(); })) : null);
  }
  function paintMissed() {
    if (!s.missed.length) { show(missedBox, null); return; }
    show(missedBox, h('div', { class: 'pantry-card fill-missed' },
      h('h2', null, 'Not Found'),
      h('p', { class: 'sub' }, NOT_FOUND_TEXT),
      h('ul', { class: 'pantry-list missed-list' }, s.missed.map((m) => h('li', { class: 'pantry-item missed-item' },
        h('span', { class: 'scan-code' }, h('b', null, 'Barcode ' + m.barcode), m.note ? h('small', null, sentence(m.note)) : null),
        h('span', { class: 'row wrap missed-acts' },
          m.valid ? h('button', { class: 'btn small', type: 'button', onclick: () => ctx.go('pantrymanual', { barcode: m.barcode, recipe: meal.id, back: 1, nav: 'recipes' }) }, 'Enter It Yourself') : null,
          h('button', { class: 'btn small ghost', type: 'button', 'aria-label': 'Remove barcode ' + m.barcode,
            onclick: () => { resolveMissed(meal.id, m.barcode); paintMissed(); } }, 'Remove')))))));
  }
  async function submit() {
    const b = linesBody(s);
    if (b.error) { show(status, message(b.error, 'error')); return; }
    addBtn.disabled = true;
    show(status, message('Adding...'));
    let r;
    try { r = await api.addRecipeLines(meal.id, b.body); } catch (e) {
      addBtn.disabled = false;
      show(status, message(e.message, 'error'));
      return;
    }
    addBtn.disabled = false;
    meal = r.recipe || meal;
    s.scans = [];
    s.text = '';
    area.value = '';
    const missed = missedScans(r);
    s.missed = mergeMissed(s.missed, missed);
    toast(addedLinesText(r));
    show(status, null);
    if (!s.missed.length) { ctx.go('recipereview', { mealId: meal.id, back: 2 }); return; }
    paintScans();
    paintMissed();
    paintCount();
  }

  root.appendChild(h('section', { class: 'screen pantry recipe-fill' }, backBar(ctx),
    h('h1', null, 'Add Ingredients'), sub,
    h('button', { class: 'optbtn fill-scan', type: 'button', onclick: () => ctx.go('recipescan', { mealId: meal.id, autostart: true }) },
      h('b', null, 'Quick Scan'), h('small', null, 'Scan several barcodes in a row, then add them all at once')),
    ctx.importInto ? h('button', { class: 'optbtn fill-read', type: 'button', onclick: () => ctx.importInto(meal.id) },
      h('b', null, 'Read a Recipe'), h('small', null, 'Paste text, a web address or photos of the ingredient list')) : null,
    missedBox,
    scansBox,
    h('label', { class: 'field', for: 'fill-lines' }, h('span', null, 'Type ingredients, one per line'), area),
    h('p', { class: 'sub', id: 'fill-lines-help' }, 'Spices and dried herbs in small amounts are added but not counted. You can count one in the review.'),
    status,
    h('div', { class: 'row wrap fill-acts' }, addBtn, reviewBtn)));
  paintScans();
  paintMissed();
  paintCount();
}

// The recipe screen's way in (recipes.js): Add Ingredients, and Review One at a Time while lines still need a decision.
export function fillActions(meal, ctx) {
  return h('div', { class: 'row wrap recipe-fill-acts' },
    h('button', { class: 'btn recipe-fill-open', type: 'button', onclick: () => ctx.go('recipefill', { mealId: meal.id }) }, 'Add Ingredients'),
    meal.pending > 0 ? h('button', { class: 'btn recipe-review-open', type: 'button', onclick: () => ctx.go('recipereview', { mealId: meal.id, back: 1 }) },
      'Review ' + plural(meal.pending, 'Ingredient') + ' One at a Time') : null);
}
