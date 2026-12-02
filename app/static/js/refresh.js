// Refresh Nutrients: fills blank micronutrients from the food's original source. Never changes existing values.
import { api } from './api.js';
import { h, message, show, clear } from './dom.js';
import { missingMicros, kcalEstimated, refreshTargets, bulkSummary, pendingPlan, sentence, CLAUDE_CAP_NOTE, REFRESH_CAPPED, resolveRefreshMode, refreshFallbackNote } from './util.js';
import { refreshClaude } from './notice.js';

// app.js hands over the signed-in user's settings: Full Claude Use on makes every Refresh Nutrients button Search Then Claude (v103).
let settingsOf = () => null;
export function useSettings(get) { settingsOf = get; }
const fullOn = () => { const s = settingsOf(); return !!(s && s.full_claude === true); };

const STATUS_MS = 20000;
let seen = { st: null, at: 0 };
async function claudeStatus(fresh) {
  if (!fresh && seen.at && Date.now() - seen.at < STATUS_MS) return seen.st;
  let st = null;
  try { st = await api.aiStatus(null, null, { micros: 1 }); } catch (e) { st = null; }
  seen = { st, at: Date.now() };
  return st;
}
const modeNow = (st) => resolveRefreshMode(fullOn(), st);

// Whether the next run asks Claude (Search Then Claude chosen and available), from the last status read.
const wantsClaude = () => modeNow(seen.st).value === 'search_claude';

// Whether Claude may fill blanks for the next n foods: nothing while Full Claude Use is off. With it on and Claude not usable the run is
// Search Only, silent except one quiet note at the monthly cap. Else it goes ahead.
export async function claudeGo(n) {
  if (!n) return { go: false, note: '' };
  const st = await claudeStatus(true);
  const m = modeNow(st);
  if (m.value !== 'search_claude') {
    if (m.wanted === 'search_claude' && m.reason === REFRESH_CAPPED) return { go: false, note: refreshFallbackNote(m.reason) };
    return { go: false, note: '' };
  }
  return refreshClaude(settingsOf(), st);
}

// food is updated in place. onDone(result) runs after a successful call. Returns { el } with a button and a status line.
export function refreshControl(food, onDone) {
  const status = h('div', { 'aria-live': 'polite' });
  const btn = h('button', { class: 'btn', type: 'button', onclick: run }, 'Refresh Nutrients');
  async function run() {
    btn.disabled = true;
    try {
      const ai = await claudeGo(1);
      const res = await api.refreshNutrients(food.id, ai.go);
      Object.assign(food, res.food);
      show(status, message(ai.note ? sentence(res.message) + ' ' + ai.note : res.message, res.filled.length ? 'ok' : ''));
      if (!missingMicros(food).length && !kcalEstimated(food)) { btn.hidden = true; }
      if (onDone) onDone(res);
    } catch (e) {
      show(status, message(e.message, 'error'));
    }
    btn.disabled = false;
  }
  return { el: h('div', { class: 'refresh' }, btn, status) };
}

// Refreshes the foods one after another and stops at a rate limit (429). left is how many more wait after this batch.
// Returns { checked, filled, failed, left, stopped, checkedIds }. The food that hit the limit is not counted as checked.
// claude: Full Claude Use was cleared for this batch; it stops for the rest of the batch at the monthly cap, with one note.
export async function refreshBatch(todo, left, claude) {
  const sum = { checked: 0, filled: 0, failed: 0, left, stopped: false, checkedIds: [], byClaude: 0, note: claude && claude.note };
  let ask = !!(claude && claude.go);
  for (const food of todo) {
    const id = typeof food === 'object' ? food.id : food;
    try {
      const res = await api.refreshNutrients(id, ask);
      sum.filled += res.filled.length;
      sum.byClaude += (res.claude_filled || []).length;
      if (res.claude_capped) { ask = false; sum.note = CLAUDE_CAP_NOTE; }
    } catch (e) {
      sum.failed++;
      if (e.status === 429) { sum.stopped = true; sum.left += todo.length - sum.checked; break; }
    }
    sum.checked++;
    sum.checkedIds.push(id);
  }
  return sum;
}

// Refresh All Missing on My Foods (v103: it also covers every food you ever logged, which was Settings' Refresh All Logged Foods).
// The ids are My Foods' own foods that can be refreshed plus GET /api/foods/missing-nutrients with no day, once each. At most
// REFRESH_CAP foods per tap, one after another, stopping at a rate limit. getFoods() returns My Foods' foods, reload() repaints.
export function refreshAllControl(getFoods, reload) {
  const load = async (claude) => {
    const mine = refreshTargets(getFoods(), Infinity).todo.map((f) => f.id);
    const logged = (await api.missingNutrients(null, claude)).ids;
    return { ids: mine.concat(logged.filter((id) => !mine.includes(id))) };
  };
  const ctl = refreshLoggedControl({ scope: 'all', label: 'Refresh All Missing', load, onFinish: async () => { try { await reload(); } catch (e) { /* the summary still shows */ } ctl.update(); } });
  return { el: ctl.el, update() { /* My Foods repaints on every search key; the control checks the server on its own */ } };
}

// Per scope (a day or "all") the ids already checked in this visit and the last summary, kept across repaints.
const NOTE_MS = 8000;
const scopes = new Map();
function scopeState(key) {
  if (!scopes.has(key)) scopes.set(key, { done: new Set(), note: null });
  return scopes.get(key);
}

// Refresh the foods the user has logged. scope names the set ("day:YYYY-MM-DD" or "all"), load(claude) returns { ids } from
// the server (claude true: with Full Claude Use, foods only Claude can fill count too), label is the button text. quiet hides the whole control when nothing needs a refresh (Today).
// onFinish() runs after a batch (Today repaints the day); without it the control updates itself.
export function refreshLoggedControl({ scope, load, label, quiet, onFinish }) {
  const st = scopeState(scope);
  const status = h('div', { 'aria-live': 'polite' });
  const btn = h('button', { class: 'btn', type: 'button', onclick: run }, label);
  const el = h('div', { class: 'refresh' }, btn, status);
  el.hidden = !!quiet;  // starts hidden when quiet, so a repaint of Today does not shift the page when the control turns out unneeded
  async function paint() {
    try {
      await claudeStatus(false);
      const plan = pendingPlan((await load(wantsClaude())).ids, st.done);
      btn.hidden = !plan.todo.length;
      el.hidden = !!quiet && !plan.total && !st.note;
      if (st.note && Date.now() >= st.note.until) st.note = null;
      show(status, st.note ? message(st.note.text, st.note.kind) : '');
      if (st.note) setTimeout(paint, st.note.until - Date.now() + 50);  // the summary shows only for a few seconds
    } catch (e) {
      el.hidden = !!quiet;
      show(status, message(e.message, 'error'));
    }
  }
  async function run() {
    btn.disabled = true;
    try {
      await claudeStatus(true);
      const asked = wantsClaude();
      let plan = pendingPlan((await load(asked)).ids, st.done);
      const ai = await claudeGo(plan.todo.length);
      if (asked && !ai.go) plan = pendingPlan((await load(false)).ids, st.done);  // without Claude only foods with a source
      const sum = await refreshBatch(plan.todo, plan.left, ai);
      sum.checkedIds.forEach((id) => st.done.add(id));
      st.note = { text: bulkSummary(sum), kind: sum.failed ? 'error' : '', until: Date.now() + NOTE_MS };
    } catch (e) {
      st.note = { text: e.message, kind: 'error', until: Date.now() + NOTE_MS };
    }
    btn.disabled = false;
    if (onFinish) onFinish(); else await paint();
  }
  paint();
  return { el, update: paint };
}
