import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { viewSwitchText } from '../../app/static/js/tablemodel.js';

const js = (f) => readFileSync(new URL('../../app/static/js/' + f, import.meta.url), 'utf8');

test('the view link names the other view', () => {
  assert.equal(viewSwitchText('list'), 'Show as Table');
  assert.equal(viewSwitchText('table'), 'Show as List');
});

test('Today has Scan in the header, no Add button, Save As Recipe in a menu, Refresh inside Micro Nutrients', () => {
  const app = js('app.js');
  const today = app.slice(app.indexOf('async function todayScreen'), app.indexOf('// One tap suggestion on Today'));
  assert.ok(today.includes("class: 'today-head'") && today.includes("go('scan', { autostart: true })"));
  assert.ok(!today.includes("go('add'") && !today.includes('quick-row'));
  assert.ok(today.includes("[{ key: 'save', label: 'Save As Recipe' }]"));
  assert.ok(today.includes('microSection(d, disp,') && today.includes(', refresh);'));
  assert.ok(today.includes('viewSwitch(view,') && !app.includes('viewToggle'));
  assert.ok(js('micros.js').includes('rows, extra || null'));
});
