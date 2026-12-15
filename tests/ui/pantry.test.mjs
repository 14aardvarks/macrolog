import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// ---------- a tiny DOM, just enough for dom.js h(), the Pantry screens and the toast ----------
class Node {
  constructor(tag) { this.tagName = tag ? tag.toUpperCase() : '#text'; this.attrs = {}; this.children = []; this.parentNode = null; this.listeners = {}; this.className = ''; this._text = ''; this.disabled = false; this.value = ''; }
  get firstChild() { return this.children[0] || null; }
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
globalThis.document = doc;

const { api } = await import('../../app/static/js/api.js');
const P = await import('../../app/static/js/pantry.js');
const { parseRoute, formatRoute, tabOf } = await import('../../app/static/js/routes.js');

const tick = async (n = 4) => { for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0)); };
const text = (n) => n.textContent;
const byText = (root, tag, t) => root.querySelectorAll(tag).find((b) => text(b).includes(t));

// fetch stub: routes maps "METHOD path" (query included) to [status, body]; every call is kept.
function stubFetch(routes) {
  const seen = [];
  globalThis.fetch = async (url, init) => {
    seen.push({ url, method: init.method, body: init.body ? JSON.parse(init.body) : undefined });
    const key = init.method + ' ' + url;
    const hit = routes[key] || routes[init.method + ' ' + url.split('?')[0]];
    if (!hit) return { ok: false, status: 404, json: async () => ({ detail: 'no stub for ' + key }) };
    return { ok: hit[0] < 400, status: hit[0], json: async () => hit[1] };
  };
  return seen;
}
function makeCtx() {
  const calls = { go: [], leave: [] };
  return { calls, user: { id: 1 }, back() {}, go: (name, params, replace) => { calls.go.push({ name, params, replace }); },
    leave: (n, fn) => { calls.leave.push(n); fn(); } };
}
function mount() { const root = new Node('div'); doc.root.appendChild(root); return root; }

const oats = { id: 5, source: 'pantry', name: 'Rolled Oats', brand: 'Bob’s', barcode: '0039978003256', serving_amount: 40, serving_unit: 'g', label_text: '1/2 cup (40 g)',
  kcal: 150, carbs: 27, protein: 5, fat: 2.5, in_use: true, added_by: { id: 2, name: 'Alaina' } };
const milk = { id: 6, source: 'pantry', name: 'Soy Milk', brand: null, barcode: null, serving_amount: 1, serving_unit: 'cup', label_text: '',
  kcal: 80, carbs: 4, protein: 7, fat: 4, in_use: false, added_by: { id: 1, name: 'Michael' } };

// ---------- pure helpers ----------

test('card lines: serving, macros and the muted meta line', () => {
  assert.equal(P.servingText(oats), 'Per 1/2 cup (40 g)');
  assert.equal(P.servingText(milk), 'Per 1 cup');
  assert.equal(P.servingText({}), 'Per 1 serving');
  assert.equal(P.macroLine(oats), '150 kcal · P 5 · C 27 · F 2.5');
  assert.equal(P.macroLine({ kcal: null, protein: 1 }), '? kcal · P 1 · C ? · F ?');
  assert.equal(P.metaLine(oats), 'Bob’s · 0039978003256');
  assert.equal(P.metaLine(milk), '');
  assert.equal(P.metaLine({ brand: 'Silk', source: 'off' }, true), 'Silk · Open Food Facts');
  assert.equal(P.metaLine({ source: 'fdc' }, true), 'USDA');
});

test('the filter matches name, brand and barcode', () => {
  const foods = [oats, milk];
  assert.deepEqual(P.pantryFilter(foods, ''), foods);
  assert.deepEqual(P.pantryFilter(foods, 'soy'), [milk]);
  assert.deepEqual(P.pantryFilter(foods, 'BOB'), [oats]);
  assert.deepEqual(P.pantryFilter(foods, '0039 978'), [oats]);
  assert.deepEqual(P.pantryFilter(foods, 'zzz'), []);
  assert.equal(P.pantrySub({ household: { id: 1, name: 'Arthur' }, foods }), 'Arthur, 2 items');
  assert.equal(P.pantrySub({ household: { id: 1, name: 'Arthur' }, foods: [oats] }), 'Arthur, 1 item');
});

test('add body drops the Pantry only fields; texts and the no household check', () => {
  assert.deepEqual(P.addBody({ name: 'Oat Milk', source: 'off', source_id: '123', pantry_id: null, kcal: 90 }), { name: 'Oat Milk', source: 'off', source_id: '123', kcal: 90 });
  assert.equal(P.addedText({ name: 'Oat Milk', added: true }), 'Added "Oat Milk" to the Pantry.');
  assert.equal(P.addedText({ name: 'Oat Milk', added: false }), '"Oat Milk" is already in the Pantry.');
  assert.equal(P.isNoHousehold({ status: 400, message: 'You are not in a household yet. Create or join one to have a Pantry.' }), true);
  assert.equal(P.isNoHousehold({ status: 400, message: 'name is required' }), false);
  assert.equal(P.isNoHousehold({ status: 500, message: 'household' }), false);
  for (const t of [P.NO_HOUSEHOLD_TEXT, P.NO_HOUSEHOLD_HINT, P.EMPTY_TEXT]) assert.ok(!t.includes('—'));
});

test('manual body: name and calories are enough, macros alone work, bad numbers are named', () => {
  assert.deepEqual(P.manualBody({ name: ' Granola ', kcal: '200', serving_amount: '', serving_unit: '', barcode: '12 34' }),
    { source: 'custom', name: 'Granola', brand: null, serving_amount: 1, serving_unit: 'serving', barcode: '1234', kcal: 200, carbs: null, protein: null, fat: null });
  assert.equal(P.manualBody({ name: 'X', carbs: '1', protein: '2', fat: '3' }).kcal, null);
  assert.equal(P.manualBody({ name: '', kcal: '1' }).error, 'Check Name.');
  assert.equal(P.manualBody({ name: 'X' }).error, 'Check Calories.');
  assert.equal(P.manualBody({ name: 'X', kcal: 'lots', fat: '-1' }).error, 'Check Calories, Fat.');
  assert.equal(P.manualBody({ name: 'X', kcal: '5', serving_amount: '0' }).error, 'Check Serving amount.');
});

test('api: the Pantry routes', async () => {
  const seen = stubFetch({ 'GET /api/pantry': [200, {}], 'GET /api/pantry/search_database': [200, {}], 'POST /api/pantry': [200, {}],
    'GET /api/pantry/search_database/barcode/0123': [200, {}] });
  await api.pantry();
  await api.pantrySearch('oat milk', 'all');
  await api.pantrySearch('oat', 'fdc');
  await api.pantryBarcode('0123');
  await api.addToPantry({ name: 'A' });
  assert.deepEqual(seen.map((s) => s.method + ' ' + s.url), ['GET /api/pantry', 'GET /api/pantry/search_database?q=oat%20milk',
    'GET /api/pantry/search_database?q=oat&source=fdc', 'GET /api/pantry/search_database/barcode/0123', 'POST /api/pantry']);
  assert.deepEqual(seen[4].body, { name: 'A' });
});

// ---------- screens ----------

test('the Pantry lists the household items as cards and filters them', async () => {
  stubFetch({ 'GET /api/pantry': [200, { household: { id: 1, name: 'Arthur' }, foods: [oats, milk] }] });
  const root = mount();
  const ctx = makeCtx();
  await P.renderPantry(root, ctx);
  assert.equal(text(root.querySelector('h1')), 'Pantry');
  assert.equal(text(root.querySelector('p.sub')), 'Arthur, 2 items');
  const rows = root.querySelectorAll('li.pantry-item');
  assert.equal(rows.length, 2);
  assert.match(text(rows[0]), /Rolled Oats.*In Use/);
  assert.match(text(rows[0]), /Per 1\/2 cup \(40 g\): 150 kcal/);
  assert.match(text(rows[0]), /Added by Alaina/);
  assert.doesNotMatch(text(rows[1]), /Added by/);  // my own
  assert.ok(byText(root, 'button', 'Scan') && byText(root, 'button', 'Search Database'));
  const filter = root.querySelector('input');
  filter.value = 'soy';
  filter.fire('input');
  assert.equal(root.querySelectorAll('li.pantry-item').length, 1);
  filter.value = 'nothing';
  filter.fire('input');
  assert.match(text(root), /Nothing in the Pantry matches/);
  root.querySelector('button.pantry-scan').click();
  byText(root, 'button', 'Search Database').click();
  assert.deepEqual(ctx.calls.go.map((g) => g.name), ['pantryscan', 'pantrysearch']);
  assert.equal(ctx.calls.go[0].params.autostart, true);
});

test('a tapped Pantry row opens the picker and keeps the Pantry tab lit', async () => {
  stubFetch({ 'GET /api/pantry': [200, { household: { id: 1, name: 'A' }, foods: [milk] }] });
  const root = mount();
  const ctx = makeCtx();
  await P.renderPantry(root, ctx);
  root.querySelector('button.pantry-open').click();
  assert.deepEqual(ctx.calls.go[0], { name: 'picker', params: { foodId: 6, nav: 'pantry' }, replace: undefined });
});

test('no household: a calm note, no list, one way to the Household screen (v111)', async () => {
  stubFetch({ 'GET /api/pantry': [200, { household: null, foods: [], note: P.NO_HOUSEHOLD_TEXT }] });
  const root = mount();
  const ctx = makeCtx();
  await P.renderPantry(root, ctx);
  assert.match(text(root), /No Household Yet/);
  assert.match(text(root), /not in a household yet/);
  assert.equal(root.querySelectorAll('button').length, 1);
  byText(root, 'button', 'Create or Join a Household').click();
  assert.deepEqual(ctx.calls.go[0], { name: 'household', params: undefined, replace: undefined });
  assert.equal(root.querySelectorAll('.msg').length, 0);  // not an error
});

test('an empty Pantry says how to add the first item', async () => {
  stubFetch({ 'GET /api/pantry': [200, { household: { id: 1, name: 'A' }, foods: [] }] });
  const root = mount();
  const ctx = makeCtx();
  await P.renderPantry(root, ctx);
  assert.match(text(root), new RegExp(P.EMPTY_TEXT.slice(0, 20)));
  assert.equal(root.querySelector('input'), null);  // nothing to filter
  byText(root, 'button', 'Enter It Yourself').click();
  assert.deepEqual(ctx.calls.go[0], { name: 'pantrymanual', params: { back: 1 }, replace: undefined });
});

test('Search Database: results show In Pantry, a tap adds the other one', async () => {
  const silk = { source: 'off', source_id: '111', name: 'Silk Oat Milk', brand: 'Silk', serving_amount: 240, serving_unit: 'ml', kcal: 120, carbs: 16, protein: 3, fat: 5, pantry_id: 9 };
  const oatly = { source: 'fdc', source_id: '222', name: 'Oatly Oat Milk', brand: 'Oatly', serving_amount: 240, serving_unit: 'ml', kcal: 120, carbs: 16, protein: 3, fat: 5, pantry_id: null };
  const seen = stubFetch({ 'GET /api/pantry/search_database': [200, { results: [silk, oatly] }],
    'POST /api/pantry': [200, { ...oatly, id: 12, source: 'pantry', added: true }] });
  doc.body.children = [];
  const root = mount();
  const ctx = makeCtx();
  P.renderPantrySearch(root, { q: 'oat milk' }, ctx);
  await tick();
  assert.equal(seen[0].url, '/api/pantry/search_database?q=oat%20milk');
  const cards = root.querySelectorAll('button.pantry-cand');
  assert.equal(cards.length, 2);
  assert.match(text(cards[0]), /In Pantry/);
  assert.equal(cards[0].getAttribute('aria-disabled'), 'true');
  assert.match(text(cards[1]), /Oatly · USDA/);
  cards[0].click();  // already there: nothing is sent
  await tick();
  assert.equal(seen.length, 1);
  cards[1].click();
  await tick();
  assert.equal(seen[1].method, 'POST');
  assert.deepEqual(seen[1].body, { source: 'fdc', source_id: '222', name: 'Oatly Oat Milk', brand: 'Oatly', serving_amount: 240, serving_unit: 'ml', kcal: 120, carbs: 16, protein: 3, fat: 5 });
  const after = root.querySelectorAll('button.pantry-cand');
  assert.match(text(after[1]), /In Pantry/);
  assert.match(text(doc.body), /Added "Oatly Oat Milk" to the Pantry\./);
  assert.ok(byText(root, 'button', 'Not Here? Enter It Yourself'));
  byText(root, 'button', 'Not Here? Enter It Yourself').click();
  assert.deepEqual(ctx.calls.go.at(-1), { name: 'pantrymanual', params: { name: 'oat milk', back: 2 }, replace: undefined });
});

test('Search Database with no household shows the note instead of an error', async () => {
  stubFetch({ 'GET /api/pantry/search_database': [400, { detail: P.NO_HOUSEHOLD_TEXT }] });
  const root = mount();
  P.renderPantrySearch(root, { q: 'rice' }, makeCtx());
  await tick();
  assert.match(text(root), /No Household Yet/);
  assert.equal(root.querySelectorAll('.msg.error').length, 0);
});

test('Search Database: nothing found offers Enter It Yourself; an empty box asks for text', async () => {
  const seen = stubFetch({ 'GET /api/pantry/search_database': [200, { results: [], note: 'Nothing found in Open Food Facts or USDA FoodData Central.' }] });
  const root = mount();
  P.renderPantrySearch(root, {}, makeCtx());
  root.querySelector('form').fire('submit');
  assert.match(text(root), /Type what to search for/);
  assert.equal(seen.length, 0);
  root.querySelector('input').value = 'zzz';
  root.querySelectorAll('button.chip').find((b) => b.getAttribute('data-source') === 'off').click();
  await tick();
  assert.equal(seen[0].url, '/api/pantry/search_database?q=zzz&source=off');
  assert.match(text(root), /Nothing found in Open Food Facts/);
  assert.ok(byText(root, 'button', 'Enter It Yourself'));
});

test('a scanned code: a match is a card to add; no match offers manual entry with the barcode', async () => {
  stubFetch({ 'GET /api/pantry/search_database/barcode/0123456789012': [200, { results: [{ ...oats, id: undefined, source: 'off', pantry_id: null }], note: '', valid: true }] });
  let root = mount();
  const ctx = makeCtx();
  await P.renderPantryCode(root, { code: '0123456789012' }, ctx);
  assert.equal(text(root.querySelector('h1')), 'Barcode 0123456789012');
  assert.equal(root.querySelectorAll('button.pantry-cand').length, 1);

  stubFetch({ 'GET /api/pantry/search_database/barcode/999': [200, { results: [], note: 'No product found for this barcode', valid: true }] });
  root = mount();
  await P.renderPantryCode(root, { code: '999' }, ctx);
  assert.equal(text(root.querySelector('h1')), 'Not Found');
  byText(root, 'button', 'Enter It Yourself').click();
  assert.deepEqual(ctx.calls.go.at(-1), { name: 'pantrymanual', params: { barcode: '999', back: 2 }, replace: undefined });
  byText(root, 'button', 'Scan Again').click();
  assert.deepEqual(ctx.calls.go.at(-1), { name: 'pantryscan', params: { autostart: true }, replace: true });
});

test('Enter It Yourself posts the form and returns to the Pantry with a toast', async () => {
  const seen = stubFetch({ 'POST /api/pantry': [200, { id: 30, name: 'Granola', source: 'pantry', added: true }] });
  doc.body.children = [];
  const root = mount();
  const ctx = makeCtx();
  P.renderPantryManual(root, { name: 'Granola', back: 2 }, ctx);
  const inputs = root.querySelectorAll('input');
  const byLabel = (l) => inputs.find((i) => text(i.parentNode).startsWith(l));
  assert.equal(byLabel('Name').value, 'Granola');
  root.querySelector('form').fire('submit');
  assert.match(text(root), /Check Calories/);
  byLabel('Calories').value = '210';
  root.querySelector('form').fire('submit');
  await tick();
  assert.equal(seen[0].method, 'POST');
  assert.equal(seen[0].body.name, 'Granola');
  assert.equal(seen[0].body.kcal, 210);
  assert.equal(seen[0].body.serving_unit, 'serving');
  assert.deepEqual(ctx.calls.leave, [2]);
  assert.match(text(doc.body), /Added "Granola" to the Pantry\./);
});

// ---------- wiring ----------

const read = (f) => readFileSync(new URL('../../app/static/' + f, import.meta.url), 'utf8');

test('Pantry is a tab with its own URLs, in the shell, and Scan reuses the Add scanner', () => {
  assert.deepEqual(parseRoute('#/pantry'), { name: 'pantry', params: {} });
  assert.deepEqual(parseRoute('#/pantry/search'), { name: 'pantrysearch', params: {} });
  assert.equal(formatRoute('pantry', {}), '#/pantry');
  for (const n of ['pantry', 'pantrysearch', 'pantryscan', 'pantrycode', 'pantrymanual']) assert.equal(tabOf(n), 'pantry');
  assert.equal(formatRoute('pantryscan', {}), null);
  assert.match(read('index.html'), /data-go="pantry">Pantry</);
  assert.ok(read('sw.js').includes("'/js/pantry.js'"));
  const app = read('js/app.js');
  assert.ok(app.includes("from './pantry.js'"));
  assert.match(app, /pantryscan: \(root, p\) => \{[\s\S]*?renderScan\(root, scanCtx/);
  assert.ok(!read('js/pantry.js').includes('confirm('));
});
