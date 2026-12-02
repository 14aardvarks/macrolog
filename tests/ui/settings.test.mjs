// Settings trim and autosave (v102): four controls in view, one Advanced fold, no Save buttons.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { autoSave } from '../../app/static/js/dom.js';

const js = (f) => readFileSync(new URL('../../app/static/js/' + f, import.meta.url), 'utf8');

function fakeInput(value) {
  const t = new EventTarget();
  t.value = value;
  t.type = (v) => { t.value = v; t.dispatchEvent(new Event('input')); };
  return t;
}
const tick = () => new Promise((r) => setTimeout(r, 0));

test('autoSave sends after a pause, at once on change or blur, never the same text twice', async () => {
  const sent = [];
  const box = fakeInput('3000');
  autoSave(box, (v) => { sent.push(v); return true; }, 20);
  box.type('2'); box.type('25');
  await new Promise((r) => setTimeout(r, 40));
  assert.deepEqual(sent, ['25']);
  box.dispatchEvent(new Event('blur'));
  await tick();
  assert.deepEqual(sent, ['25']);  // unchanged text is not sent again
  box.type('2500');
  box.dispatchEvent(new Event('change'));
  await tick();
  assert.deepEqual(sent, ['25', '2500']);
});

test('autoSave retries a text whose save was refused', async () => {
  const sent = [];
  const box = fakeInput('');
  autoSave(box, (v) => { sent.push(v); return sent.length > 1; }, 1000);
  box.value = 'x';
  box.dispatchEvent(new Event('change')); await tick(); await tick();
  box.dispatchEvent(new Event('blur')); await tick(); await tick();
  assert.deepEqual(sent, ['x', 'x']);
});

test('Settings has no Save buttons and keeps the rest behind one Advanced fold', () => {
  const src = js('settings.js');
  assert.ok(!/'Save'\)/.test(src) && !/type: 'submit'/.test(src));
  assert.ok(/h\('summary', null, 'Advanced'\)/.test(src));
  assert.equal((src.match(/class: 'advanced'/g) || []).length, 1);
  assert.ok(!/'Save'\)/.test(js('claudekey.js')));
  assert.ok(!/settingsScreen/.test(js('app.js')));
  assert.ok(/'\/js\/settings\.js'/.test(readFileSync(new URL('../../app/static/sw.js', import.meta.url), 'utf8')));
});

// ---------- v103: merged nutrient boxes, three Today switches, automatic prices, Admin trim, lazy Advanced ----------
import { microBox } from '../../app/static/js/util.js';
import { showPrices, shownSpec, ADMIN_BASIC, SIGNIN_SPECS, CLAUDE_SPECS, FOOD_SPECS, PHOTO_SPECS } from '../../app/static/js/adminutil.js';
import { TODAY_SWITCHES } from '../../app/static/js/micros.js';

test('a nutrient box: blank hides it, a number above zero is its target, anything else is refused', () => {
  assert.deepEqual(microBox(''), { hide: true });
  assert.deepEqual(microBox('  '), { hide: true });
  assert.deepEqual(microBox('28'), { target: 28 });
  assert.deepEqual(microBox('2,5'), { target: 2.5 });
  for (const t of ['0', '-1', 'abc', '200000']) assert.deepEqual(microBox(t), { error: true }, t);
});

test('Today has three switches; the macro balance bar and table switches are gone', () => {
  assert.deepEqual(TODAY_SWITCHES.map((x) => x[0]), ['show_macros', 'show_micros', 'show_split']);
  for (const f of ['app.js', 'picker.js', 'recipelog.js']) assert.ok(!/show_macro_bar|show_table/.test(js(f)), f);
});

test('price boxes show only for a model without a built in price or while a price is saved', () => {
  assert.equal(showPrices(true, null, null), false);
  assert.equal(showPrices(false, null, null), true);
  assert.equal(showPrices(true, 1, null), true);
  assert.equal(showPrices(true, '', ''), false);
});

test('Admin shows 18 of the 22 settings by default, four in view, and has one Save', () => {
  const settings = {};
  for (const s of [...SIGNIN_SPECS, ...CLAUDE_SPECS, ...FOOD_SPECS, ...PHOTO_SPECS]) settings[s.key] = { source: 'default', value: '' };
  const cfg = { settings, model_priced: true };
  const all = [...SIGNIN_SPECS, ...CLAUDE_SPECS, ...FOOD_SPECS, ...PHOTO_SPECS];
  assert.equal(all.length, 22);
  assert.equal(all.filter((s) => shownSpec(s, cfg)).length, 18);
  assert.equal(all.filter((s) => shownSpec(s, { ...cfg, model_priced: false })).length, 20);
  settings.oidc_groups_claim = { source: 'database', value: 'roles' };
  assert.ok(shownSpec(SIGNIN_SPECS.find((s) => s.key === 'oidc_groups_claim'), cfg));  // a value that was set stays editable
  assert.deepEqual(ADMIN_BASIC, ['ai_global_key', 'ai_monthly_cap', 'fdc_api_key', 'allow_photos']);
  const src = js('admin.js');
  assert.equal((src.match(/'Save Changes'/g) || []).length, 1);
  assert.ok(!/configSection\(/.test(src));
});

test('Settings loads only the goals up front; Advanced fetches the rest when it opens', () => {
  const src = js('settings.js');
  const top = src.slice(src.indexOf('export async function renderSettings'));
  assert.ok(/await api\.goals\(\)/.test(top) && !/api\.aiStatus|api\.microGoals|api\.authConfig|api\.display\(\)/.test(top));
  assert.ok(!/microChips|Micro Nutrients to Show/.test(src + js('micros.js')));
});
