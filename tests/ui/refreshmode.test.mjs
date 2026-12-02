// Refresh Nutrients follows Full Claude Use alone since v103 (the Search Only or Search Then Claude choice is gone).
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  resolveRefreshMode, refreshClaudeReason, refreshClaudePlan, REFRESH_NO_KEY, REFRESH_SWITCH, REFRESH_CAPPED, refreshFallbackNote,
} from '../../app/static/js/util.js';
import * as util from '../../app/static/js/util.js';
import { GUIDE } from '../../app/static/js/guide.js';

const st = (over) => ({ enabled: true, remaining: 10, cap: 100, features: { label: true, lookup: true, recipe: true }, ...over });

test('the choice is gone: no REFRESH_MODES, refreshMode or refreshModeHint, and no refresh_mode default', () => {
  assert.equal(util.REFRESH_MODES, undefined);
  assert.equal(util.refreshMode, undefined);
  assert.equal(util.refreshModeHint, undefined);
  assert.equal(util.DEFAULT_DISPLAY.refresh_mode, undefined);
});

test('resolveRefreshMode: Full Claude Use on is Search Then Claude, off is Search Only', () => {
  assert.deepEqual(resolveRefreshMode(false, st()), { wanted: 'search', value: 'search', reason: '' });
  assert.deepEqual(resolveRefreshMode(undefined, st()), { wanted: 'search', value: 'search', reason: '' });
  assert.deepEqual(resolveRefreshMode(true, st()), { wanted: 'search_claude', value: 'search_claude', reason: '' });
});

test('Claude unavailable: the run is Search Only and the reason says why, in order key, switch, cap', () => {
  assert.equal(refreshClaudeReason(st()), '');
  assert.equal(refreshClaudeReason(null), REFRESH_NO_KEY);
  assert.equal(refreshClaudeReason(st({ enabled: false })), REFRESH_NO_KEY);
  assert.equal(refreshClaudeReason(st({ features: { label: true, lookup: false, recipe: true } })), REFRESH_SWITCH);
  assert.equal(refreshClaudeReason(st({ remaining: 0 })), REFRESH_CAPPED);
  assert.equal(refreshClaudeReason(st({ features: { lookup: false }, remaining: 0 })), REFRESH_SWITCH);
  for (const [stat, why] of [[null, REFRESH_NO_KEY], [st({ features: { lookup: false } }), REFRESH_SWITCH], [st({ remaining: 0 }), REFRESH_CAPPED]]) {
    assert.deepEqual(resolveRefreshMode(true, stat), { wanted: 'search_claude', value: 'search', reason: why });
  }
  for (const t of [REFRESH_NO_KEY, REFRESH_SWITCH, REFRESH_CAPPED]) assert.ok(/^[A-Z].*\.$/.test(t) && !/—/.test(t));
});

test('refreshClaudePlan runs without asking', () => {
  assert.equal(refreshClaudePlan({}, st()), 'run');
  assert.equal(refreshClaudePlan({}, st({ remaining: 0 })), 'cap');
  assert.equal(refreshClaudePlan({}, st({ enabled: false })), 'off');
  assert.equal(refreshClaudePlan({}, st({ features: { lookup: false } })), 'off');
});

test('the guide says Full Claude Use decides, in bullets of at most 16 words', () => {
  const bullets = GUIDE.flatMap((g) => g.bullets);
  assert.ok(!bullets.some((b) => /Settings, Display/.test(b)));
  assert.ok(bullets.some((b) => /Full Claude Use/.test(b) && /Refresh Nutrients/.test(b)));
  for (const b of bullets) assert.ok(b.split(/\s+/).length <= 16, b);
});

// ---------- the run itself, with fetch stubbed ----------

async function setup({ full, status = st() }) {
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), method: init.method });
    const body = String(url).startsWith('/api/ai/status') ? status : { food: {}, filled: [], claude_filled: [] };
    return { ok: true, status: 200, json: async () => body };
  };
  const mod = await import('../../app/static/js/refresh.js?' + Math.random());
  mod.useSettings(() => ({ full_claude: full }));
  return { mod, calls };
}

const refreshes = (t) => t.calls.filter((c) => c.url.includes('/refresh-nutrients'));

test('Full Claude Use off makes no Claude request', async () => {
  const t = await setup({ full: false });
  const go = await t.mod.claudeGo(3);
  assert.deepEqual(go, { go: false, note: '' });
  const sum = await t.mod.refreshBatch([1, 2, 3], 0, go);
  assert.equal(sum.checked, 3);
  assert.ok(refreshes(t).every((c) => !/claude=/.test(c.url)), 'no claude parameter was sent');
});

test('Full Claude Use on asks Claude for the run', async () => {
  const t = await setup({ full: true });
  const go = await t.mod.claudeGo(2);
  assert.deepEqual(go, { go: true, note: '' });
  await t.mod.refreshBatch([1, 2], 0, go);
  assert.equal(refreshes(t).filter((c) => /refresh-nutrients\?claude=1/.test(c.url)).length, 2);
});

test('Full Claude Use stays silent when Claude is off, and notes the cap', async () => {
  assert.deepEqual(await (await setup({ full: true, status: st({ enabled: false }) })).mod.claudeGo(2), { go: false, note: '' });
  assert.deepEqual(await (await setup({ full: true, status: st({ features: { lookup: false } }) })).mod.claudeGo(2), { go: false, note: '' });
  const capped = await (await setup({ full: true, status: st({ remaining: 0 }) })).mod.claudeGo(2);
  assert.equal(capped.go, false);
  assert.equal(capped.note, refreshFallbackNote(REFRESH_CAPPED));
});

test('no screen shows a Refresh Nutrients choice, and Settings has no refresh button', async () => {
  const fs = await import('node:fs');
  for (const f of ['refresh', 'saved', 'picker', 'foodform', 'settings', 'micros']) {
    const src = fs.readFileSync(`app/static/js/${f}.js`, 'utf8');
    assert.ok(!/refresh-mode|disp-refresh|refreshModeField|REFRESH_MODES/.test(src), f);
  }
  assert.ok(!/refreshLoggedControl|Refresh All Logged Foods/.test(fs.readFileSync('app/static/js/settings.js', 'utf8')));
});
