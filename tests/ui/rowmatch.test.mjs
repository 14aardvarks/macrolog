import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ROW_STATES, rowState, rowActions, ACTION_LABELS, rowChip, rowLine, foodText, MATCH_MODES, matchModes, matchMode, matchBlockShows, openCount,
  searchIds, claudeIds, confidentIds, isConfident, chunks, matchDoneText, isCollapsed, collapsedMarks, collapsibleCount, PREVIOUS_MARK,
  lineOf, searchStart, topResults, SEARCH_RESULTS, matchedLine, restoreRowBody,
} from '../../app/static/js/rowmatch.js';
import * as ROWMATCH from '../../app/static/js/rowmatch.js';
import { setAmountFormat, sentence } from '../../app/static/js/util.js';

setAmountFormat('fraction');
const F = { id: 9, name: 'Butter, salted', source: 'fdc' };
const src = (name, amount, unit, note) => ({ text: [amount, unit, name].filter(Boolean).join(' '), amount, unit, name, note: note || null });
const un = (id, over) => ({ id, food: null, food_id: null, amount: null, unit: null, skipped: false, check: false, src: src('row ' + id, 1, 'cup'), ...over });
const ok = (id, over) => ({ id, food: F, food_id: 9, amount: 1, unit: 'tbsp', skipped: false, check: false, src: src('butter', 1, 'tbsp'), ...over });
const sug = (id, over) => ({ item_id: id, food: F, method: 'search', amount: 1, unit: 'tbsp', ...over });

test('row state machine: unmatched, suggested, accepted, check and skipped come from the row and its suggestion', () => {
  assert.deepEqual(ROW_STATES, ['unmatched', 'suggested', 'accepted', 'check', 'skipped', 'reference']);
  // audit 2: a line with no amount (salt to taste) is a reference line Match leaves alone, folded, with no warning
  const salt = un(7, { src: src('salt', null, null, 'to taste') });
  assert.equal(rowState(salt), 'reference');
  assert.equal(isCollapsed('reference', false, salt), true);
  assert.deepEqual(rowActions('reference', { aiOn: false }).row, []);
  assert.deepEqual(searchIds([salt, un(8)], {}), [8]);
  assert.equal(matchBlockShows({ items: [salt, ok(9)] }, {}, true), false);
  // audit 2, match P3: a row counted from the 1 g per ml guess stays open
  assert.equal(isCollapsed('accepted', false, ok(9, { estimated: true, estimate_source: 'guess' })), false);
  assert.equal(isCollapsed('accepted', false, ok(9, { estimated: true, estimate_source: 'table' })), true);
  assert.equal(rowState(un(1)), 'unmatched');
  assert.equal(rowState(un(1), sug(1)), 'suggested');                 // + found a food
  assert.equal(rowState(un(1), { item_id: 1, food: null }), 'unmatched');  // + found nothing: still unmatched
  assert.equal(rowState(ok(1)), 'accepted');                          // Accept saved it
  assert.equal(rowState(ok(1), sug(1)), 'accepted');                  // a stale suggestion never hides a match
  assert.equal(rowState(ok(1, { check: true })), 'check');
  assert.equal(rowState(un(1, { skipped: true }), sug(1)), 'skipped');
  assert.equal(rowState(ok(1, { skipped: true })), 'skipped');
  assert.equal(rowState(null), 'unmatched');
});

test('each state shows at most one button on the row and keeps the rest in its one panel, no menus (phase 4)', () => {
  assert.deepEqual(rowActions('unmatched', { aiOn: false }), { row: ['open'], panel: ['search', 'scan', 'find', 'skip', 'remove'] });
  assert.deepEqual(rowActions('unmatched', { aiOn: true }).panel, ['search', 'claude', 'scan', 'find', 'skip', 'remove']);  // Ask Claude in the results
  assert.deepEqual(rowActions('suggested', { aiOn: true }), { row: ['accept'], panel: ['search', 'claude', 'scan', 'find', 'skip', 'remove'] });
  assert.deepEqual(rowActions('accepted', {}), { row: [], panel: ['amount', 'search', 'scan', 'find', 'skip', 'remove'] });  // Enter Grams merged into Amount
  assert.deepEqual(rowActions('check', {}).row, ['amount']);
  assert.deepEqual(rowActions('skipped', {}), { row: [], panel: ['unskip', 'remove'] });
  assert.ok(!rowActions('accepted', { canRemove: false }).panel.includes('remove'));  // the last row stays
  for (const s of ROW_STATES) for (const k of [...rowActions(s, { aiOn: true }).row, ...rowActions(s, { aiOn: true }).panel]) assert.ok(ACTION_LABELS[k], k);
  assert.deepEqual([ACTION_LABELS.open, ACTION_LABELS.claude, ACTION_LABELS.search, ACTION_LABELS.scan, ACTION_LABELS.find, ACTION_LABELS.accept],
    ['Find', 'Ask Claude', 'Change', 'Scan Barcode', 'More Options', 'Accept']);
  for (const k of ['grams', 'match', 'change', 'menu']) assert.ok(!(k in ACTION_LABELS), k);
});

test('issue #59: matched and skipped rows fold to one line with their marks; Show Details opens them', () => {
  assert.equal(isCollapsed('accepted', false), true);
  assert.equal(isCollapsed('skipped', false), true);
  for (const s of ['unmatched', 'suggested', 'check']) assert.equal(isCollapsed(s, false), false, s);  // rows that need a look stay open
  assert.equal(isCollapsed('accepted', true), false);
  assert.deepEqual(collapsedMarks(ok(1), 'accepted', false), []);
  assert.deepEqual(collapsedMarks(ok(1, { estimated: true }), 'accepted', true), [PREVIOUS_MARK, 'Estimated']);
  assert.deepEqual(collapsedMarks(un(1), 'skipped', true), ['Skipped']);
  assert.equal(PREVIOUS_MARK, 'From Previous Recipe');
  assert.equal(collapsibleCount([ok(1), un(2), un(3, { skipped: true }), ok(4, { check: true })], {}), 2);
});

test('rowLine shows amount, unit and name, with the note apart', () => {
  assert.deepEqual(rowLine(un(1, { src: src('flour', 1.5, 'cup', 'sifted') })), { head: '1 1/2 cup flour', note: 'sifted' });
  assert.deepEqual(rowLine(un(1, { src: src('eggs', 2, 'count') })), { head: '2 eggs', note: '' });
  assert.deepEqual(rowLine(un(1, { src: { text: 'Salt, to taste', amount: null, unit: null, name: 'Salt', note: 'to taste' } })), { head: 'Salt', note: 'to taste' });
  assert.deepEqual(rowLine({ id: 1, food: F, amount: 2, unit: 'tbsp', src: null }), { head: '2 tbsp Butter, salted', note: '' });
  assert.equal(foodText({ name: 'Oats', brand: 'Acme' }, 1, 'cup', 80, 300), 'Oats (Acme), 1 cup, 80 g, 300 kcal');
  assert.equal(foodText(null), '');
});

test('one Match line: Search Only or With Claude, then Match; no Start, no Continue Without Matching (phase 4)', () => {
  assert.deepEqual(MATCH_MODES, [['search', 'Search Only'], ['claude', 'With Claude']]);
  assert.deepEqual(matchModes(false).map((m) => m[0]), ['search']);  // With Claude only when Claude is usable
  assert.deepEqual(matchModes(true).map((m) => m[0]), ['search', 'claude']);
  assert.equal(matchMode(undefined, true), 'search');  // the free search is the default
  assert.equal(matchMode('claude', true), 'claude');
  assert.equal(matchMode('claude', false), 'search');
  for (const k of ['matchBlock', 'reviewOrder', 'reviewNext', 'reviewPos', 'walkDoneText', 'claudeDoneText', 'MATCH_ALL_MODES']) assert.ok(!(k in ROWMATCH), k);
  const rows = [un(1), ok(2), un(3, { skipped: true }), un(4)];
  assert.equal(openCount(rows, {}), 2);
  assert.equal(openCount(rows, { 1: sug(1) }), 2);  // a waiting suggestion is still open
  assert.equal(matchBlockShows({ items: rows, match_prompt_dismissed: true }, {}, true), true);
  assert.equal(matchBlockShows({ items: rows }, {}, false), false);
  assert.equal(matchBlockShows({ items: [ok(1), un(2, { skipped: true })] }, {}, true), false);
});

test('Match: the rows to search, to ask Claude about and to accept on their own, and the one note after it', () => {
  const items = [un(1), un(2), ok(3), un(4, { skipped: true }), un(5), un(6)];
  const props = { 2: sug(2), 5: sug(5, { confident: true }), 6: { item_id: 6, food: null } };
  assert.deepEqual(searchIds(items, props), [1, 6]);  // a row with a food suggested already has one; no result before: search again
  assert.deepEqual(searchIds(Array.from({ length: 45 }, (_, i) => un(i + 1)), {}).length, 45);
  assert.equal(isConfident(sug(1, { confident: true })), true);
  assert.equal(isConfident(sug(1)), false);
  assert.equal(isConfident({ item_id: 1, food: null, confident: true }), false);
  assert.deepEqual(claudeIds(items, props, false), [1, 2, 6]);
  assert.deepEqual(claudeIds(items, props, true), [1, 2, 5, 6]);
  assert.deepEqual(claudeIds(items, { 5: sug(5, { confident: true, from_previous: true }) }, true), [1, 2, 6]);
  assert.deepEqual(confidentIds(items, props), [5]);
  assert.deepEqual(confidentIds([ok(5)], props), []);  // matched meanwhile
  assert.deepEqual(chunks([1, 2, 3, 4, 5], 2), [[1, 2], [3, 4], [5]]);
  assert.deepEqual(chunks([], 15), []);
  const after = [ok(1), ok(2), ok(3), ok(4), ok(5, { check: true }), un(6), un(7), un(8, { skipped: true })];
  assert.equal(matchDoneText(after, { 6: sug(6) }), 'Matched 5 of 7. 2 need a look. 1 has no match.');
  assert.equal(matchDoneText([ok(1), un(2, { skipped: true })], {}), 'Matched 1 of 1.');
  assert.equal(matchDoneText([un(1), un(2)], { 1: sug(1) }), 'Matched 0 of 2. 1 needs a look. 1 has no match.');
  for (const t of [matchDoneText(after, {})]) assert.ok(!t.includes(':') && !t.includes('\u2014'));
});

test('inline search: the line for the amount, the start text and at most 5 results', () => {
  const pk = un(1, { src: { text: '1 (15 oz) can beans', amount: 1, unit: 'can', name: 'beans', note: '15 oz', pkg_amount: 15, pkg_unit: 'oz' } });
  assert.deepEqual(lineOf(pk), { amount: 1, unit: 'can', pkg: { amount: 15, unit: 'oz' }, name: 'beans', was: null });
  const est = un(3, { src: { text: '3 cloves garlic', amount: 9, unit: 'g', name: 'garlic', note: '3 cloves', estimated: true, was_amount: 3, was_unit: 'clove' } });
  assert.deepEqual(lineOf(est).was, { amount: 3, unit: 'clove' });  // issue #55: the original wording for a real portion
  assert.deepEqual(lineOf({ id: 2, amount: 3, unit: 'g', src: null }), { amount: 3, unit: 'g', pkg: null, name: '' });
  assert.equal(searchStart(pk), 'beans');
  assert.equal(searchStart({ food: F, src: null }), 'Butter, salted');
  assert.equal(SEARCH_RESULTS, 5);
  assert.deepEqual(topResults([{ id: 1 }, { id: null }, { id: 2 }, { id: 3 }, { id: 4 }, { id: 5 }, { id: 6 }]).map((f) => f.id), [1, 2, 3, 4, 5]);
  assert.deepEqual(topResults(undefined), []);
});

test('the count line and the Undo body of a removed row', () => {
  const meal = { matched: 3, needed: 8, checks: 1, skipped: 0, items: [un(1), un(2), ok(3)] };
  assert.equal(matchedLine(meal, { 1: sug(1) }), '3 of 8 matched, 1 to check, 1 suggested');
  assert.equal(matchedLine({ matched: 1, needed: 2, skipped: 1, items: [] }, {}), '1 of 2 matched, 1 skipped');
  assert.deepEqual(restoreRowBody(ok(3, { check: true }), 2), { position: 2, src: src('butter', 1, 'tbsp'), food_id: 9, amount: 1, unit: 'tbsp', check: true });
  assert.deepEqual(restoreRowBody(un(4, { skipped: true }), 0), { position: 0, src: src('row 4', 1, 'cup'), skipped: true });
  // Audit 2, match B1: a row as GET gives it carries the derived weight_reason; Undo sends only what the items route takes.
  const got = un(5, { src: { ...src('garlic', 9, 'g'), pkg_amount: null, pkg_unit: null, estimated: true, est_source: 'ai', was_amount: 3, was_unit: 'clove', weight_reason: null } });
  const body = restoreRowBody(got, 1);
  assert.equal('weight_reason' in body.src, false);
  assert.deepEqual(body.src, { ...src('garlic', 9, 'g'), pkg_amount: null, pkg_unit: null, estimated: true, est_source: 'ai', was_amount: 3, was_unit: 'clove' });
});
