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
