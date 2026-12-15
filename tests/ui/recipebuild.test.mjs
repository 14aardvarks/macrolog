import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// A recipe in steps (v110): Add Recipe (a name), Add Ingredients (Quick Scan, typed lines, Read a Recipe), a missed scan through the
// Pantry's Enter It Yourself, and Review Ingredients one line at a time with the seasonings folded below.

// ---------- a tiny DOM, just enough for dom.js h(), these screens and the toast (as in pantry.test.mjs) ----------
class Node {
  constructor(tag) { this.tagName = tag ? tag.toUpperCase() : '#text'; this.attrs = {}; this.children = []; this.parentNode = null; this.listeners = {}; this.className = ''; this._text = ''; this.disabled = false; this.value = ''; }
  get firstChild() { return this.children[0] || null; }
  get options() { return this.children.filter((c) => c.tagName === 'OPTION'); }
  insertBefore(n, ref) { if (n.parentNode) n.parentNode.removeChild(n); const i = ref ? this.children.indexOf(ref) : -1; n.parentNode = this; if (i < 0) this.children.push(n); else this.children.splice(i, 0, n); return n; }
  get classList() {
    const get = () => this.className.split(/\s+/).filter(Boolean);
    const set = (l) => { this.className = l.join(' '); };
    return { add: (c) => { if (!get().includes(c)) set([...get(), c]); }, remove: (c) => set(get().filter((x) => x !== c)),
      contains: (c) => get().includes(c), toggle: (c, on) => { if (on ?? !get().includes(c)) set([...new Set([...get(), c])]); else set(get().filter((x) => x !== c)); } };
  }
  get dataset() { const d = {}; for (const k of Object.keys(this.attrs)) if (k.startsWith('data-')) d[k.slice(5)] = this.attrs[k]; return d; }
  get isConnected() { let n = this; while (n.parentNode) n = n.parentNode; return n === doc.body || n === doc.root; }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; }
  removeAttribute(k) { delete this.attrs[k]; }
  appendChild(c) { if (c.parentNode) c.parentNode.removeChild(c); c.parentNode = this; this.children.push(c); return c; }
  removeChild(c) { this.children = this.children.filter((x) => x !== c); c.parentNode = null; return c; }
  remove() { if (this.parentNode) this.parentNode.removeChild(this); }
  replaceWith(n) { const p = this.parentNode; const i = p.children.indexOf(this); if (n.parentNode) n.parentNode.removeChild(n); p.children[i] = n; n.parentNode = p; this.parentNode = null; }
  contains(n) { while (n) { if (n === this) return true; n = n.parentNode; } return false; }
  addEventListener(t, fn) { (this.listeners[t] = this.listeners[t] || []).push(fn); }
  dispatchEvent(e) { for (const fn of this.listeners[e.type] || []) fn(e); return true; }
  fire(type) { const e = { type, target: this, preventDefault() {} }; return this.dispatchEvent(e); }
  click() { if (!this.disabled) this.fire('click'); }
  focus() {}
  get textContent() { return this.tagName === '#text' ? this._text : this.children.map((c) => c.textContent).join(''); }
  set textContent(t) { this.children = []; if (this.tagName === '#text') this._text = t; else this.appendChild(doc.createTextNode(t)); }
  all() { return this.children.flatMap((c) => [c, ...c.all()]); }
  querySelectorAll(sel) {
    const m = /^([a-z0-9]*)((?:\.[\w-]+)*)$/i.exec(sel);
    const tag = m[1].toUpperCase();
    const cls = m[2].split('.').filter(Boolean);
    return this.all().filter((n) => (!tag || n.tagName === tag) && cls.every((c) => n.classList.contains(c)));
  }
  querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
}
const doc = {
  createElement: (t) => new Node(t),
  createTextNode: (t) => { const n = new Node(); n._text = String(t); return n; },
  body: new Node('body'), root: new Node('div'), activeElement: null,
  getElementById: () => null,
};
// Every test file shares one process under `node --test tests/ui` (index.js), so this file's document is only in place while its
// own modules load and while its own tests run (pantry.test.mjs keeps its own).
const prevDoc = globalThis.document;
globalThis.document = doc;
const dtest = (name, fn) => test(name, async () => {
  const keep = globalThis.document;
  globalThis.document = doc;
  try { await fn(); } finally { if (keep) globalThis.document = keep; }
});

const { api } = await import('../../app/static/js/api.js');
const B = await import('../../app/static/js/recipebuild.js');
const R = await import('../../app/static/js/recipereview.js');
const P = await import('../../app/static/js/pantry.js');
const { renderReview } = await import('../../app/static/js/recipeflow.js');
const { repeatGate } = await import('../../app/static/js/scan.js');
const { cardStatus, cardProgress, cardMacros } = await import('../../app/static/js/recipecards.js');
const { parseRoute, formatRoute, tabOf } = await import('../../app/static/js/routes.js');
if (prevDoc) globalThis.document = prevDoc;

const tick = async (n = 8) => { for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0)); };
const text = (n) => n.textContent;
const byText = (root, tag, t) => root.querySelectorAll(tag).find((b) => text(b).includes(t));

// fetch stub: routes maps "METHOD path" (query included, else without it) to [status, body], or to a function of the sent body
// returning one (for a route asked more than once). Every call is kept.
function stubFetch(routes) {
  const seen = [];
  globalThis.fetch = async (url, init) => {
    const body = init.body ? JSON.parse(init.body) : undefined;
    seen.push({ url, method: init.method, body });
    const key = init.method + ' ' + url;
    let hit = routes[key] || routes[init.method + ' ' + url.split('?')[0]];
    if (typeof hit === 'function') hit = hit(body, url);
    if (!hit) return { ok: false, status: 404, json: async () => ({ detail: 'no stub for ' + key }) };
    return { ok: hit[0] < 400, status: hit[0], json: async () => hit[1] };
  };
  return seen;
}
function makeCtx(extra) {
  const calls = { go: [], leave: [], back: 0 };
  return { calls, user: { id: 1 }, back() { calls.back += 1; }, go: (name, params, replace) => { calls.go.push({ name, params, replace }); },
    leave: (n, fn) => { calls.leave.push(n); fn(); }, ...(extra || {}) };
}
function mount() { const root = new Node('div'); doc.root.appendChild(root); return root; }

// A recipe as GET /api/meals/{id} answers, with only the fields these screens read.
const line = (id, name, amount, unit, extra) => ({ id, food_id: null, food: null, amount: null, unit: null, skipped: false, matched: false, check: false,
  auto_skipped: false, pending: true, suggestion: null, src: { text: (amount ? amount + ' ' + unit + ' ' : '') + name, amount, unit, name, note: null }, ...(extra || {}) });
const meal = (items, extra) => ({ id: 7, name: 'Chili', servings: 4, items, pending: items.filter((i) => i.pending).length, steps: [], ...(extra || {}) });
const beans = { id: 40, name: 'Black Beans', brand: 'Goya', source: 'pantry', serving_amount: 130, serving_unit: 'g', label_text: '1/2 cup (130 g)', kcal: 110, carbs: 20, protein: 7, fat: 0.5 };
const rice = { id: 41, name: 'Rice, white, cooked', source: 'whole', serving_amount: 100, serving_unit: 'g', label_text: '', kcal: 130, carbs: 28, protein: 2.7, fat: 0.3 };
const onion = { id: 42, name: 'Onion', source: 'whole', serving_amount: 1, serving_unit: 'medium', label_text: '', kcal: 44, carbs: 10, protein: 1.2, fat: 0.1 };

// ---------- pure helpers ----------

dtest('new recipe body: a name is enough, servings optional and checked', () => {
  assert.deepEqual(B.newMealBody(' Chili ', ''), { body: { name: 'Chili' } });
  assert.deepEqual(B.newMealBody('Chili', '4'), { body: { name: 'Chili', servings: 4 } });
  assert.deepEqual(B.newMealBody('Chili', '1 1/2'), { body: { name: 'Chili', servings: 1.5 } });
  assert.equal(B.newMealBody('', '4').error, 'Give the recipe a name.');
  assert.equal(B.newMealBody('Chili', '0').error, 'Servings must be a number above zero.');
  assert.equal(B.newMealBody('Chili', 'lots').error, 'Servings must be a number above zero.');
});

dtest('typed lines and scans make one /lines body; nothing waiting is an error', () => {
  const t = B.typedIngredients('2 cups rice\n\n1 can black beans');
  assert.equal(t.ingredients.length, 2);
  assert.equal(t.ingredients[0].name, 'rice');
  assert.equal(t.ingredients[0].amount, 2);
  assert.equal(t.ingredients[0].unit, 'cup');
  const body = B.linesBody({ scans: [{ barcode: '111' }, { barcode: '222' }], text: '1 onion' }).body;
  assert.deepEqual(body.scans, [{ barcode: '111' }, { barcode: '222' }]);
  assert.equal(body.ingredients.length, 1);
  assert.deepEqual(Object.keys(B.linesBody({ scans: [{ barcode: '1' }], text: '' }).body), ['scans']);
  assert.equal(B.linesBody({ scans: [], text: ' ' }).error, 'Scan a barcode or type an ingredient first.');
  assert.equal(B.waitingCount({ scans: [{ barcode: '1' }], text: '2 eggs\n1 onion' }), 3);
});

dtest('the /lines answer: missed scans, the toast text, one entry per missed barcode', () => {
  const res = { added: [1, 2, 3], auto_skipped: [3], scans: [{ barcode: '111', status: 'matched', item_id: 1 }, { barcode: '999', status: 'missed', note: 'No product found', valid: true }] };
  assert.deepEqual(B.missedScans(res), [{ barcode: '999', note: 'No product found', valid: true }]);
  assert.equal(B.addedLinesText(res), 'Added 3 ingredients. 1 seasoning is not counted. 1 barcode was not found.');
  assert.equal(B.addedLinesText({ added: [], scans: [] }), 'Nothing was added.');
  assert.deepEqual(B.mergeMissed([{ barcode: '9' }], [{ barcode: '9' }, { barcode: '8' }]).map((m) => m.barcode), ['9', '8']);
  for (const t of [B.NOT_FOUND_TEXT, B.addedLinesText(res)]) assert.ok(!t.includes('—'));
});

dtest('Quick Scan counts a code once while it stays in view, and again after it was gone a moment', () => {
  const fresh = repeatGate(1500);
  assert.equal(fresh('111', 0), true);
  assert.equal(fresh('111', 250), false);  // still in front of the camera
  assert.equal(fresh('111', 1500), false);
  assert.equal(fresh('222', 1750), true);  // the next product
  assert.equal(fresh('222', 4000), true);  // a second can of it, after a pause
});

dtest('review helpers: position, what is on offer, the end of a pass', () => {
  const a = line(1, 'rice', 2, 'cup', { suggestion: { kind: 'candidate', food: rice, amount: 2, unit: 'cup', preview: { kcal: 520 }, note: 'Same name in Whole Foods' } });
  assert.equal(R.reviewCount({ item: a, index: 2, pending: 5 }), 'Ingredient 2 of 5');
  assert.equal(R.offerOf(a).kind, 'suggestion');
  assert.equal(R.offerOf(a).kcal, 520);
  assert.equal(R.offerOf({ ...a, suggestion: { kind: 'estimate', food: { id: null, name: 'Rice' } } }).estimate, true);
  assert.equal(R.offerOf({ ...a, food: beans, food_id: 40, check: true, suggestion: null }).kind, 'check');
  assert.equal(R.offerOf({ ...a, suggestion: { kind: 'none', food: null, note: 'No match found.' } }).kind, 'none');
  assert.equal(R.lineText(a), '2 cup rice');
  assert.equal(R.doneText({ item: null, pending: 0 }), 'Every ingredient is decided.');
  assert.equal(R.doneText({ item: null, pending: 1 }), '1 ingredient still needs a decision.');
});

dtest('recipe cards after openPantry: status pill, matched bar and the per serving line', () => {
  assert.deepEqual(cardStatus({ item_count: 0, needed: 0, matched: 0 }), { kind: 'empty', label: 'No Ingredients' });
  assert.deepEqual(cardStatus({ item_count: 8, needed: 8, matched: 5 }), { kind: 'todo', label: '3 To Match' });
  assert.deepEqual(cardStatus({ item_count: 8, needed: 7, matched: 7 }), { kind: 'ready', label: 'Ready' });
  assert.deepEqual(cardProgress({ needed: 8, matched: 6 }), { matched: 6, total: 8, pct: 75, text: '6 of 8 ingredients matched' });
  assert.equal(cardProgress({ needed: 0 }).total, 0);
  assert.equal(cardMacros({ item_count: 3, servings: 4, per_serving: { kcal: 520.4, protein: 32 } }), '520 kcal · 32 g protein per serving');
  assert.equal(cardMacros({ item_count: 0, servings: 4, per_serving: {} }), '4 servings');
});

// ---------- Add Recipe: an empty recipe from a name ----------

dtest('Add Recipe creates an empty recipe from a name, then opens Add Ingredients', async () => {
  const seen = stubFetch({ 'POST /api/meals/new': [200, meal([], { id: 7, name: 'Chili' })] });
  doc.body.children = [];
  const root = mount();
  const ctx = makeCtx({ importRecipe() { this.calls.go.push({ name: 'import' }); } });
  B.renderRecipeNew(root, {}, ctx);
  const inputs = root.querySelectorAll('input');
  root.querySelector('form').fire('submit');
  assert.match(text(root), /Give the recipe a name/);
  assert.equal(seen.length, 0);
  inputs[0].value = 'Chili';
  inputs[1].value = '4';
  root.querySelector('form').fire('submit');
  await tick();
  assert.equal(seen[0].method + ' ' + seen[0].url, 'POST /api/meals/new');
  assert.deepEqual(seen[0].body, { name: 'Chili', servings: 4 });
  assert.deepEqual(ctx.calls.go, [{ name: 'recipeview', params: { mealId: 7 }, replace: true }, { name: 'recipefill', params: { mealId: 7 }, replace: undefined }]);
  assert.match(text(doc.body), /Created "Chili"/);
  byText(root, 'button', 'Read a Whole Recipe').click();  // the one step import is still there
  assert.equal(ctx.calls.go.at(-1).name, 'import');
});

// ---------- Add Ingredients: Quick Scan collects, one batch goes to /lines ----------

dtest('Quick Scan collects several codes with no stop; Add sends them with the typed lines in one call', async () => {
  B.clearFillSessions();
  const ctx = makeCtx();
  const q = B.quickScanList(7, ctx);
  q.add('0001112223334');
  q.add('0005556667778');
  q.add('0009990001112');
  assert.equal(q.el.querySelectorAll('li.scan-item').length, 3);
  assert.match(text(q.el), /3 barcodes so far/);
  byText(q.el, 'button', 'Remove').click();  // the first one was a mistake
  assert.deepEqual(B.fillSession(7).scans.map((s) => s.barcode), ['0005556667778', '0009990001112']);
  assert.match(text(q.el), /Done, 2 scans/);
  byText(q.el, 'button', 'Done').click();
  assert.equal(ctx.calls.back, 1);

  const added = meal([line(1, 'Black Beans', null, null, { food: beans, food_id: 40, check: true }), line(2, 'Rice', null, null, { food: rice, food_id: 41, check: true }),
    line(3, 'rice', 2, 'cup')]);
  const seen = stubFetch({ 'GET /api/meals/7': [200, meal([])],
    'POST /api/recipes/7/lines': [200, { recipe: added, added: [1, 2, 3], auto_skipped: [],
      scans: [{ barcode: '0005556667778', status: 'matched', item_id: 1 }, { barcode: '0009990001112', status: 'matched', item_id: 2 }] }] });
  doc.body.children = [];
  const root = mount();
  await B.renderRecipeFill(root, { mealId: 7 }, ctx);
  assert.equal(root.querySelectorAll('li.scan-item').length, 2);
  const area = root.querySelector('textarea');
  area.value = '2 cup rice';
  area.fire('input');
  assert.equal(text(root.querySelector('button.fill-add')), 'Add 3 Ingredients');
  root.querySelector('button.fill-add').click();
  await tick();
  const posts = seen.filter((s) => s.method === 'POST');
  assert.equal(posts.length, 1);  // one call for the whole batch
  assert.equal(posts[0].url, '/api/recipes/7/lines');
  assert.deepEqual(posts[0].body.scans, [{ barcode: '0005556667778' }, { barcode: '0009990001112' }]);
  assert.equal(posts[0].body.ingredients.length, 1);
  assert.equal(posts[0].body.ingredients[0].name, 'rice');
  assert.deepEqual(B.fillSession(7).scans, []);
  assert.match(text(doc.body), /Added 3 ingredients\./);
  assert.deepEqual(ctx.calls.go.at(-1), { name: 'recipereview', params: { mealId: 7, back: 2 }, replace: undefined });
});

dtest('a missed scan falls through to the Pantry Enter It Yourself with the barcode, then joins the recipe as a food_id', async () => {
  B.clearFillSessions();
  B.fillSession(7).scans = [{ barcode: '0005556667778' }, { barcode: '0123456789012' }];
  const seen = stubFetch({ 'GET /api/meals/7': [200, meal([])],
    'POST /api/recipes/7/lines': [200, { recipe: meal([line(1, 'Black Beans', null, null, { food: beans, food_id: 40, check: true })]), added: [1], auto_skipped: [],
      scans: [{ barcode: '0005556667778', status: 'matched', item_id: 1 }, { barcode: '0123456789012', status: 'missed', item_id: null, note: 'No product found for this barcode', valid: true }] }],
    'POST /api/pantry': [200, { id: 30, name: 'Hot Sauce', source: 'pantry', added: true }] });
  doc.body.children = [];
  const root = mount();
  const ctx = makeCtx();
  await B.renderRecipeFill(root, { mealId: 7 }, ctx);
  root.querySelector('button.fill-add').click();
  await tick();
  assert.ok(!ctx.calls.go.some((g) => g.name === 'recipereview'));  // the miss is dealt with first
  assert.match(text(root), /Not Found/);
  assert.match(text(root), /Barcode 0123456789012/);
  assert.match(text(doc.body), /1 barcode was not found/);
  byText(root, 'button', 'Enter It Yourself').click();
  const to = ctx.calls.go.at(-1);
  assert.deepEqual(to, { name: 'pantrymanual', params: { barcode: '0123456789012', recipe: 7, back: 1, nav: 'recipes' }, replace: undefined });

  // The Pantry's own form, with the barcode filled in.
  const form = mount();
  P.renderPantryManual(form, to.params, ctx);
  const inputs = form.querySelectorAll('input');
  const byLabel = (l) => inputs.find((i) => text(i.parentNode).startsWith(l));
  assert.equal(byLabel('Barcode').value, '0123456789012');
  byLabel('Name').value = 'Hot Sauce';
  byLabel('Calories').value = '5';
  stubFetch({ 'POST /api/pantry': [200, { id: 30, name: 'Hot Sauce', source: 'pantry', added: true }],
    'POST /api/recipes/7/lines': [200, { recipe: meal([]), added: [5], auto_skipped: [], scans: [{ food_id: 30, status: 'matched', item_id: 5 }] }] });
  const seen2 = [];
  const f0 = globalThis.fetch;
  globalThis.fetch = async (url, init) => { seen2.push({ url, method: init.method, body: init.body ? JSON.parse(init.body) : undefined }); return f0(url, init); };
  form.querySelector('form').fire('submit');
  await tick();
  assert.deepEqual(seen2.map((s) => s.method + ' ' + s.url), ['POST /api/pantry', 'POST /api/recipes/7/lines']);
  assert.equal(seen2[0].body.barcode, '0123456789012');
  assert.deepEqual(seen2[1].body, { scans: [{ food_id: 30 }] });
  assert.deepEqual(ctx.calls.leave, [1]);
  assert.deepEqual(B.fillSession(7).missed, []);  // back on Add Ingredients the list is clear
  assert.match(text(doc.body), /Added "Hot Sauce" to the Pantry and the recipe\./);
  assert.ok(seen.length >= 2);
});

// ---------- Review Ingredients: one at a time ----------

dtest('review steps through one line at a time: accept, pick, skip and later each post and advance', async () => {
  R.clearLaters();
  const A = line(1, 'rice', 2, 'cup', { suggestion: { kind: 'candidate', food: rice, amount: 2, unit: 'cup', preview: { kcal: 520 }, note: 'Same name in Whole Foods' } });
  const Bn = line(2, 'black beans', 1, 'can');
  const C = line(3, 'jalapeno', 1, 'count');
  const D = line(4, 'onion', 1, 'count', { suggestion: { kind: 'candidate', food: onion, amount: 1, unit: 'medium', preview: { kcal: 44 }, note: 'Closest name in Whole Foods' } });
  const all = meal([A, Bn, C, D]);
  const nx = (item, index, pending, candidates) => ({ item, index, pending, done: !pending, query: item ? item.src.name : null, candidates: candidates || [] });
  const answers = {
    1: { recipe: all, next: nx(Bn, 1, 3, [beans]) },
    2: { recipe: all, next: nx(C, 1, 2) },
    3: { recipe: all, next: nx(D, 1, 1) },
    4: { recipe: all, next: nx(null, null, 1) },
  };
  const seen = stubFetch({
    'POST /api/recipes/7/review/match': [200, { recipe: all, next: nx(A, 1, 4, [onion]), matched: [1, 4], unmatched: [2, 3] }],
    'GET /api/ai/status': [200, { enabled: false }],
    'POST /api/recipes/7/review/1': [200, answers[1]], 'POST /api/recipes/7/review/2': [200, answers[2]],
    'POST /api/recipes/7/review/3': [200, answers[3]], 'POST /api/recipes/7/review/4': [200, answers[4]],
    'GET /api/recipes/7/review/next': [200, nx(D, 1, 1)],
  });
  doc.body.children = [];
  const root = mount();
  const ctx = makeCtx();
  await R.renderRecipeReview(root, { mealId: 7, back: 2 }, ctx);
  assert.deepEqual(seen[0], { url: '/api/recipes/7/review/match', method: 'POST', body: { method: 'search' } });  // matched once, search only
  assert.equal(text(root.querySelector('p.review-pos')), 'Ingredient 1 of 4');
  assert.equal(text(root.querySelector('h2.review-line')), '2 cup rice');
  assert.match(text(root.querySelector('div.review-offer')), /Rice, white, cooked/);
  assert.equal(root.querySelectorAll('button.review-cand').length, 1);

  root.querySelector('button.review-accept').click();
  await tick();
  assert.deepEqual(seen.at(-1), { url: '/api/recipes/7/review/1', method: 'POST', body: { action: 'accept' } });
  assert.equal(text(root.querySelector('h2.review-line')), '1 can black beans');
  assert.equal(root.querySelector('button.review-accept'), null);  // nothing to accept: no suggestion
  assert.match(text(root), /No match found/);

  root.querySelector('button.review-cand').click();  // pick Black Beans (Goya)
  await tick();
  assert.deepEqual(seen.at(-1).body, { action: 'pick', food_id: 40 });
  assert.equal(seen.at(-1).url, '/api/recipes/7/review/2');
  assert.equal(text(root.querySelector('h2.review-line')), '1 jalapeno');

  root.querySelector('button.review-skip').click();
  await tick();
  assert.deepEqual(seen.at(-1), { url: '/api/recipes/7/review/3', method: 'POST', body: { action: 'skip' } });
  assert.match(text(doc.body), /Skipped 1 jalapeno\./);
  assert.ok(byText(doc.body, 'button', 'Undo'));
  assert.equal(text(root.querySelector('h2.review-line')), '1 onion');

  root.querySelector('button.review-later').click();
  await tick();
  assert.deepEqual(seen.at(-1), { url: '/api/recipes/7/review/4', method: 'POST', body: { action: 'later' } });
  assert.match(text(root), /1 ingredient still needs a decision/);
  assert.ok(R.laterSet(7).has(4));

  byText(root, 'button', 'Go Through Them').click();  // the next pass starts from the top again
  await tick();
  assert.equal(seen.at(-1).method + ' ' + seen.at(-1).url, 'GET /api/recipes/7/review/next');
  assert.equal(text(root.querySelector('h2.review-line')), '1 onion');
  assert.equal(R.laterSet(7).size, 0);

  root.querySelector('button.review-search').click();  // Search Database with the line's name, for this line
  assert.deepEqual(ctx.calls.go.at(-1), { name: 'pantrysearch', params: { q: 'onion', pick: { mealId: 7, itemId: 4 }, nav: 'recipes' }, replace: undefined });
});

dtest('coming back to the review passes over lines left for later', async () => {
  R.clearLaters();
  R.laterSet(7).add(1);
  const A = line(1, 'rice', 2, 'cup');
  const C = line(3, 'jalapeno', 1, 'count');
  const seen = stubFetch({
    'POST /api/recipes/7/review/match': [200, { recipe: meal([A, C]), next: { item: A, index: 1, pending: 2, candidates: [] } }],
    'GET /api/recipes/7/review/next?after=1': [200, { item: C, index: 2, pending: 2, candidates: [] }],
    'GET /api/ai/status': [200, { enabled: false }],
  });
  const root = mount();
  await R.renderRecipeReview(root, { mealId: 7 }, makeCtx());
  assert.ok(seen.some((s) => s.url === '/api/recipes/7/review/next?after=1'));
  assert.equal(text(root.querySelector('h2.review-line')), '1 jalapeno');
});

dtest('Search Database for one line: a tapped result joins the Pantry and is used for the line', async () => {
  const oatly = { source: 'fdc', source_id: '222', name: 'Red Onion', brand: null, serving_amount: 110, serving_unit: 'g', kcal: 44, carbs: 10, protein: 1, fat: 0, pantry_id: null };
  const seen = stubFetch({ 'GET /api/pantry/search_database': [200, { results: [oatly] }],
    'POST /api/pantry': [200, { ...oatly, id: 12, source: 'pantry', added: true }],
    'POST /api/recipes/7/review/4': [200, { recipe: meal([]), next: { item: null, pending: 0 } }] });
  doc.body.children = [];
  const root = mount();
  const ctx = makeCtx();
  P.renderPantrySearch(root, { q: 'onion', pick: { mealId: 7, itemId: 4 }, nav: 'recipes' }, ctx);
  await tick();
  assert.match(text(root), /use it for this ingredient/);
  const card = root.querySelector('button.pantry-use');
  assert.match(text(card), /Red Onion/);
  card.click();
  await tick();
  assert.deepEqual(seen.map((s) => s.method + ' ' + s.url), ['GET /api/pantry/search_database?q=onion', 'POST /api/pantry', 'POST /api/recipes/7/review/4']);
  assert.deepEqual(seen[2].body, { action: 'pick', food_id: 12 });
  assert.equal(ctx.calls.back, 1);
  assert.match(text(doc.body), /Using "Red Onion" for this ingredient\./);
});

dtest('auto-skipped seasonings sit folded below; Count It unskips one and it joins the review', async () => {
  R.clearLaters();
  const salt = line(50, 'salt', 1, 'tsp', { skipped: true, auto_skipped: true, pending: false });
  const cumin = line(51, 'ground cumin', 2, 'tsp', { skipped: true, auto_skipped: true, pending: false });
  const counted = { ...cumin, skipped: false, auto_skipped: false, pending: true };
  const before = meal([salt, cumin]);
  const after = meal([salt, counted]);
  const seen = stubFetch({
    'POST /api/recipes/7/review/match': (body) => (body.item_ids ? [200, { recipe: after, next: { item: counted, index: 1, pending: 1, candidates: [] } }]
      : [200, { recipe: before, next: { item: null, index: null, pending: 0, candidates: [] } }]),
    'GET /api/ai/status': [200, { enabled: false }],
    'PATCH /api/meals/7/items/51': [200, after],
    'GET /api/recipes/7/review/next': [200, { item: counted, index: 1, pending: 1, query: 'ground cumin', candidates: [] }],
  });
  doc.body.children = [];
  const root = mount();
  await R.renderRecipeReview(root, { mealId: 7 }, makeCtx());
  assert.match(text(root), /All Done/);
  const box = root.querySelector('details.review-seasonings');
  assert.match(text(box), /Not Counted as Seasonings \(2\)/);
  assert.equal(box.querySelectorAll('li.season-item').length, 2);
  box.querySelectorAll('button.season-count')[1].click();  // Count It on the cumin
  await tick();
  const patch = seen.find((s) => s.method === 'PATCH');
  assert.deepEqual(patch, { url: '/api/meals/7/items/51', method: 'PATCH', body: { skipped: false } });
  assert.deepEqual(seen.filter((s) => s.method === 'POST').at(-1).body, { method: 'search', item_ids: [51] });  // matched like the rest
  assert.equal(text(root.querySelector('h2.review-line')), '2 tsp ground cumin');
  assert.match(text(root.querySelector('details.review-seasonings')), /\(1\)/);
  assert.match(text(doc.body), /Counting 2 tsp ground cumin now\./);
});

// ---------- Read a Recipe into an existing recipe ----------

dtest('the import review adds its lines to an existing recipe instead of making a new one', async () => {
  const seen = stubFetch({ 'POST /api/recipes/7/lines': [200, { recipe: meal([line(1, 'rice', 2, 'cup')]), added: [1], auto_skipped: [], scans: [] }],
    'PATCH /api/meals/7': [200, meal([])] });
  let added = null;
  const ctx = makeCtx({ flow: { target: 7, draft: { name: 'From the page', servings: '6', rows: [{ amount: '2', unit: 'cup', name: 'rice', note: '' }], steps: ['Cook the rice.'], warnings: [], unitPreviews: {} },
    added(m) { added = m; }, cancel() {} } });
  const root = mount();
  renderReview(root, ctx);
  assert.equal(text(root.querySelector('h1')), 'Check the Ingredients');
  assert.equal(root.querySelectorAll('input').filter((i) => i.value === 'From the page').length, 0);  // no name or servings here
  byText(root, 'button', 'Add Ingredients').click();
  await tick();
  assert.equal(seen[0].url, '/api/recipes/7/lines');
  assert.equal(seen[0].body.ingredients[0].name, 'rice');
  assert.deepEqual(Object.keys(seen[0].body), ['ingredients']);
  assert.deepEqual(seen[1], { url: '/api/meals/7', method: 'PATCH', body: { steps: ['Cook the rice.'] } });  // the recipe had none
  assert.equal(added.id, 7);
});

// ---------- wiring ----------

const read = (f) => readFileSync(new URL('../../app/static/' + f, import.meta.url), 'utf8');

dtest('the new screens have URLs on the Recipes tab, are in the shell, and Quick Scan reuses the scanner', () => {
  assert.deepEqual(parseRoute('#/recipes/new'), { name: 'recipenew', params: {} });
  assert.deepEqual(parseRoute('#/recipes/7/add'), { name: 'recipefill', params: { mealId: 7 } });
  assert.deepEqual(parseRoute('#/recipes/7/review'), { name: 'recipereview', params: { mealId: 7 } });
  assert.deepEqual(parseRoute('#/recipes/7'), { name: 'recipeview', params: { mealId: 7 } });
  assert.equal(formatRoute('recipereview', { mealId: 7, back: 2 }), '#/recipes/7/review');
  for (const n of ['recipenew', 'recipefill', 'recipereview', 'recipescan']) assert.equal(tabOf(n), 'recipes');
  const sw = read('sw.js');
  assert.ok(sw.includes("'/js/recipebuild.js'") && sw.includes("'/js/recipereview.js'") && sw.includes('macrolog-shell-v110'));
  const app = read('js/app.js');
  assert.match(app, /recipescan: \(root, p\) => \{[\s\S]*?renderScan\(root, scanCtx, \{ autostart: auto, continuous: true/);
  assert.ok(app.includes('importInto:'));
  const recipes = read('js/recipes.js');
  assert.ok(recipes.includes("ctx.go('recipenew', {})") && recipes.includes('fillActions(meal, ctx)'));
  for (const f of ['js/recipebuild.js', 'js/recipereview.js']) assert.ok(!read(f).includes('confirm(') && !read(f).includes('—'), f);
});
