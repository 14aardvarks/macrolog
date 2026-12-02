import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const js = (f) => readFileSync(new URL('../../app/static/js/' + f, import.meta.url), 'utf8');

test('label photos go to Claude at once, with no Read Label button', () => {
  const ai = js('ai.js');
  assert.ok(ai.includes('export function labelPhotoButton') && ai.includes("accept: 'image/*'"));
  assert.ok(!ai.includes("'Read Label'") && !ai.includes('Choose or Take Photos'));
  assert.ok(ai.includes('ctx.takeLabelFiles()') && ai.includes('if (waiting && waiting.length) send(waiting);'));
  assert.ok(ai.includes("h('summary', null, 'Add a Note')"));
});

test('Scan Label on Add, Photograph the Label on Not Found, a link on Scan', () => {
  const app = js('app.js');
  assert.ok(app.includes("labelPhotoButton('Scan Label'") && app.includes("labelPhotoButton('Photograph the Label', (files) => ctx.readLabel(files, params.code))"));
  assert.ok(!app.includes("}, 'Ask Claude')"));
  assert.ok(js('scan.js').includes("labelPhotoButton('Read the Label With Claude'"));
});

test('a new Claude food saves and logs in one tap from a sticky footer', () => {
  const f = js('foodform.js');
  assert.ok(f.includes("'Save and Log'") && f.includes("'Save and Choose Amount'"));
  assert.ok(f.includes('stickyActions(status, mealSel, saveBtn)'));
  assert.ok(f.includes('await logFood(food, null, null, meal,'));
  assert.ok(!/[—]/.test(f));
});

test('Enter Manually is short: name and calories first, the rest in More Details', () => {
  const f = js('foodform.js');
  assert.ok(f.includes('const short = !edit && !fromAi;'));
  assert.ok(f.includes("h('summary', null, 'More Details')"));
  assert.ok(f.includes("'Name and calories are enough. Values are for one serving.'"));
  assert.ok(f.includes("const logNow = !edit && !forRecipe;"));
  assert.ok(!f.includes("'Check: '"));
});
