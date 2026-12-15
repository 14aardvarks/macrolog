import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// ---------- a tiny DOM, just enough for dom.js h(), the Household screen and the toast ----------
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

const H = await import('../../app/static/js/household.js');
const { parseRoute, formatRoute, tabOf } = await import('../../app/static/js/routes.js');

const tick = async (n = 6) => { for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0)); };
const text = (n) => n.textContent;
const byText = (root, tag, t) => root.querySelectorAll(tag).find((b) => text(b).includes(t));

// fetch stub: routes maps "METHOD path" to [status, body] or a function returning one; every call is kept.
function stubFetch(routes) {
  const seen = [];
  globalThis.fetch = async (url, init) => {
    seen.push({ url, method: init.method, body: init.body ? JSON.parse(init.body) : undefined });
    const key = init.method + ' ' + url.split('?')[0];
    let hit = routes[key];
    if (typeof hit === 'function') hit = hit();
    if (!hit) return { ok: false, status: 404, json: async () => ({ detail: 'no stub for ' + key }) };
    return { ok: hit[0] < 400, status: hit[0], json: async () => hit[1] };
  };
  return seen;
}
function makeCtx(user) {
  const calls = { go: [] };
  return { calls, user: user || { id: 1, is_admin: false }, back() {}, go: (name, params) => { calls.go.push({ name, params }); } };
}
function mount() { const root = new Node('div'); doc.root.appendChild(root); return root; }
const submit = (form) => form.dispatchEvent({ type: 'submit', target: form, preventDefault() {} });

const home = { id: 3, name: 'Arthur', join_code: 'ABCD2345', members: [{ id: 1, username: 'michael', display_name: 'Michael' }, { id: 2, username: 'alaina', display_name: null }] };

// ---------- pure helpers ----------

test('join codes: normalized, checked against the server alphabet', () => {
  assert.equal(H.normalizeCode(' abcd-2345 '), 'ABCD2345');
  assert.deepEqual(H.checkCode('abcd 2345'), { code: 'ABCD2345' });
  assert.ok(H.checkCode('').error);
  assert.ok(H.checkCode('ABC').error);
  assert.ok(H.checkCode('ABCD1234').error);  // 1 is never in a code
  assert.ok(H.checkCode('ABCDO234').error);  // nor O
});

test('names, lines and who an administrator may add', () => {
  assert.deepEqual(H.checkName('  Home '), { name: 'Home' });
  assert.ok(H.checkName(' ').error);
  assert.ok(H.checkName('x'.repeat(101)).error);
  assert.equal(H.householdSub(home), 'Arthur, 2 members');
  assert.equal(H.householdSub({ name: 'Solo', members: [{ id: 9 }] }), 'Solo, 1 member');
  assert.equal(H.memberName(home.members[1]), 'alaina');
  assert.equal(H.moveNote(null), '');
  assert.match(H.moveNote(home), /leave Arthur/);
  const users = [{ id: 1, username: 'michael' }, { id: 4, username: 'zed' }, { id: 5, username: 'bro', display_name: 'Brother' }];
  assert.deepEqual(H.addable(users, home).map((u) => u.id), [5, 4]);
  for (const t of [H.NONE_TEXT, H.CODE_HINT, H.moveNote(home)]) assert.ok(!t.includes('—'));
});

test('route: #/settings/household belongs to Settings', () => {
  assert.deepEqual(parseRoute('#/settings/household'), { name: 'household', params: {} });
  assert.equal(formatRoute('household', {}), '#/settings/household');
  assert.equal(tabOf('household'), 'settings');
});

// ---------- the screen ----------

test('my household: name, members, join code; no admin section for a plain user', async () => {
  const seen = stubFetch({ 'GET /api/households/mine': [200, home] });
  const root = mount();
  await H.renderHousehold(root, makeCtx());
  assert.match(text(root), /Arthur, 2 members/);
  assert.match(text(root), /Michael \(You\)/);
  assert.equal(text(root.querySelector('code.join-code')), 'ABCD2345');
  assert.equal(root.querySelector('div.hh-admin'), null);
  assert.ok(!seen.some((s) => s.url.includes('/api/admin/')));
});

test('no household: a calm note, then Create posts the name and repaints', async () => {
  let mine = null;
  const seen = stubFetch({ 'GET /api/households/mine': () => [200, mine], 'POST /api/households': () => { mine = { ...home, name: 'New' }; return [200, mine]; } });
  const root = mount();
  await H.renderHousehold(root, makeCtx());
  assert.match(text(root), /No Household Yet/);
  assert.equal(root.querySelector('button.danger-text'), null);
  const form = root.querySelector('form.hh-create');
  submit(form);  // empty name: a local error, no request
  assert.equal(seen.filter((s) => s.method === 'POST').length, 0);
  assert.match(text(form), /Type a name/);
  form.querySelector('input').value = ' New ';
  submit(form);
  await tick();
  assert.deepEqual(seen.find((s) => s.method === 'POST').body, { name: 'New' });
  assert.match(text(root), /New, 2 members/);
});

test('Join sends the normalized code; a wrong code shows the server message', async () => {
  const seen = stubFetch({ 'GET /api/households/mine': [200, null], 'POST /api/households/join': [404, { detail: 'No household has that join code' }] });
  const root = mount();
  await H.renderHousehold(root, makeCtx());
  const form = root.querySelector('form.hh-join');
  form.querySelector('input').value = 'abcd-2345';
  submit(form);
  await tick();
  assert.deepEqual(seen.find((s) => s.method === 'POST').body, { join_code: 'ABCD2345' });
  assert.match(text(root), /No household has that join code/);
});

test('Leave asks once more in place, then deletes my membership', async () => {
  let mine = home;
  const seen = stubFetch({ 'GET /api/households/mine': () => [200, mine], 'DELETE /api/households/3/leave': () => { mine = null; return [200, { ok: true }]; } });
  const root = mount();
  await H.renderHousehold(root, makeCtx());
  byText(root, 'button', 'Leave Household').click();
  assert.equal(seen.filter((s) => s.method === 'DELETE').length, 0);
  byText(root, 'button', 'Cancel').click();
  byText(root, 'button', 'Leave Household').click();
  root.querySelector('button.danger-text').click();
  await tick();
  assert.equal(seen.filter((s) => s.method === 'DELETE').length, 1);
  assert.match(text(root), /No Household Yet/);
});

test('admin: every household, Remove and Add any user', async () => {
  const other = { id: 7, name: 'Brother', join_code: 'WXYZ2345', members: [{ id: 5, username: 'bro', display_name: 'Bro' }] };
  const users = [{ id: 1, username: 'michael', display_name: 'Michael' }, { id: 2, username: 'alaina' }, { id: 5, username: 'bro', display_name: 'Bro' }];
  const seen = stubFetch({ 'GET /api/households/mine': [200, home], 'GET /api/admin/households': [200, [home, other]], 'GET /api/admin/users': [200, { users }],
    'POST /api/admin/households/7/members': [200, other], 'DELETE /api/admin/households/3/members/1': [200, home] });
  const root = mount();
  await H.renderHousehold(root, makeCtx({ id: 1, is_admin: true }));
  let cards = root.querySelectorAll('div.hh-admin-card');
  assert.equal(cards.length, 2);
  assert.match(text(cards[1]), /Code WXYZ2345/);
  byText(cards[0], 'button', 'Remove').click();  // the first member listed of Arthur is Michael
  await tick();
  cards = root.querySelectorAll('div.hh-admin-card');  // repainted after the change
  assert.ok(seen.some((s) => s.method === 'DELETE' && s.url === '/api/admin/households/3/members/1'));
  const pick = cards[1].querySelector('select');
  assert.deepEqual(pick.children.map((o) => o.value), ['', '2', '1']);  // not Bro, already in it; by name
  pick.value = '2';
  byText(cards[1], 'button', 'Add').click();
  await tick();
  assert.deepEqual(seen.find((s) => s.method === 'POST').body, { user_id: 2 });
});
