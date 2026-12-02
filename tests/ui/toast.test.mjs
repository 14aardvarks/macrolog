import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { TOAST_MS, UNDO_MS, AFTER_MS, UNDONE_TEXT, toastMs, undoneText } from '../../app/static/js/toast.js';
import { UNDO_MS as TRASH_UNDO_MS } from '../../app/static/js/trash.js';

const JS = new URL('../../app/static/js/', import.meta.url);

test('a plain notice is short, one with Undo or a button stays about 10 seconds', () => {
  assert.equal(TOAST_MS, 4000);
  assert.equal(UNDO_MS, 10000);
  assert.equal(TRASH_UNDO_MS, UNDO_MS);
  assert.equal(AFTER_MS, 4000);
  assert.equal(toastMs(), TOAST_MS);
  assert.equal(toastMs({}), TOAST_MS);
  assert.equal(toastMs({ undo: () => {} }), UNDO_MS);
  assert.equal(toastMs({ action: { label: 'Take Photo' } }), UNDO_MS);
  assert.equal(toastMs({ ms: 15000, action: {} }), 15000);
});

test('after Undo the bar says what came back, else Undone.', () => {
  assert.equal(UNDONE_TEXT, 'Undone.');
  assert.equal(undoneText(undefined), 'Undone.');
  assert.equal(undoneText(''), 'Undone.');
  assert.equal(undoneText({}), 'Undone.');
  assert.equal(undoneText('"Toast" is back in your recipes'), '"Toast" is back in your recipes.');
  assert.equal(undoneText('Photo saved.'), 'Photo saved.');
});

test('every screen shares the one toast: no second fixed bar, done notices go through toast()', () => {
  const files = readdirSync(JS).filter((f) => f.endsWith('.js'));
  for (const f of files) {
    const src = readFileSync(new URL(f, JS), 'utf8');
    if (f !== 'toast.js') assert.ok(!src.includes("'undo-bar"), f + ' builds its own bar');
    for (const done of ["message('Saved.')", "message('Photo saved.')", "message('Steps saved.')", "message('Serving size saved.')"]) {
      assert.ok(!src.includes(done), f + ' shows ' + done + ' inline');
    }
  }
  const app = readFileSync(new URL('app.js', JS), 'utf8');
  assert.match(app, /settleToast\(\);/);
});
