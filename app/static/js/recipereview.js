// Review Ingredients (v110): one ingredient at a time instead of approving a whole list. The screen asks the server to match the new
// lines once (POST /api/recipes/{id}/review/match, search only, nothing accepted), then shows one line with its suggestion and up to
// five other Pantry and Whole Foods matches. Accept, a tapped match, Skip and Later each post the decision
// (POST /api/recipes/{id}/review/{item_id}) and show whatever line the answer names next. Search Database opens the Pantry's own
// search with the line's name, and a tapped result is used for this line (pantry.js). Seasonings skipped as they were added sit
// folded below, each with Count It. The look is the Pantry's: one rounded card, option cards for the matches.
import { api } from './api.js';
import { h, clear, message, show } from './dom.js';
import { toast } from './toast.js';
import { plural, sentence } from './util.js';
import { rowLine, foodText } from './rowmatch.js';
import { metaLine, macroLine, servingText } from './pantry.js';

// Lines left with Later in this pass, per recipe, so coming back to the screen (after Search Database) goes on past them.
const laters = new Map();
export function laterSet(mealId) {
  const k = String(mealId);
  if (!laters.has(k)) laters.set(k, new Set());
  return laters.get(k);
}
export function clearLaters() { laters.clear(); }

// ---------- pure helpers (tests/ui/recipebuild.test.mjs) ----------

// "Ingredient 2 of 5": where the line sits among the lines still needing a decision.
export function reviewCount(next) {
  if (!next || !next.item) return '';
  return 'Ingredient ' + (next.index || 1) + ' of ' + Math.max(next.pending || 0, next.index || 1);
}

// What is on offer for the line: { kind: 'check' | 'suggestion' | 'none', food, amount, unit, kcal, note, estimate }.
// A line that already has a food (a scan, or a match whose amount is unsure) only needs its amount confirmed.
export function offerOf(item) {
  if (!item) return { kind: 'none' };
  if (item.food && item.check) {
    return { kind: 'check', food: item.food, amount: item.amount, unit: item.unit, kcal: null, note: 'Check the amount, then Accept.', estimate: false };
  }
  const s = item.suggestion;
  if (s && s.food) {
    return { kind: 'suggestion', food: s.food, amount: s.amount, unit: s.unit, kcal: s.preview ? s.preview.kcal : null, grams: s.grams,
      note: s.note || '', estimate: s.kind === 'estimate' || s.food.id == null };
  }
  return { kind: 'none', note: s && s.note ? s.note : '' };
}

// The line as the recipe has it: "2 cups rice, rinsed".
export function lineText(item) {
  const l = rowLine(item);
  return l.head + (l.note ? ', ' + l.note : '');
}

// The seasonings skipped as they were added, still skipped.
export const autoSkipped = (meal) => ((meal && meal.items) || []).filter((i) => i.auto_skipped);

// The end of a pass: nothing left, or lines left (Later, or counted again).
export function doneText(next) {
  const n = (next && next.pending) || 0;
  return n ? plural(n, 'ingredient') + (n === 1 ? ' still needs' : ' still need') + ' a decision.' : 'Every ingredient is decided.';
}

// ---------- the screen ----------

export async function renderRecipeReview(root, params, ctx) {
  const id = params.mealId;
  const later = laterSet(id);
  const status = h('div', { 'aria-live': 'polite' });
  const card = h('div', { class: 'review-one' });
  const seasonBox = h('div');
  const sub = h('p', { class: 'sub' });
  let meal = null;
  let next = null;
  let busy = false;
  let first = null;  // the matching error to show once

  // Lines left with Later this pass are passed over until Go Through Them starts the next pass.
  async function skipLater(n) {
    let cur = n;
    while (cur && cur.item && later.has(cur.item.id)) cur = await api.reviewNext(id, cur.item.id);
    return cur;
  }
  try {
    const r = await api.reviewMatch(id, { method: 'search' });
    meal = r.recipe;
    next = r.next;
  } catch (e) {
    if (e.status === 401) throw e;
    first = e;
    meal = await api.meal(id);
    next = await api.reviewNext(id);
  }
  next = await skipLater(next);
  const st = await api.aiStatus().catch(() => ({ enabled: false }));
  const aiOn = !!(st && st.enabled && !(st.features && st.features.recipe === false)) && !(typeof st.remaining === 'number' && st.remaining <= 0);

  const say = (t, kind) => show(status, t ? message(t, kind) : null);
  const head = () => { const el = card.querySelector('h2'); if (el && el.focus) el.focus(); };

  async function decide(action, extra) {
    if (busy || !next || !next.item) return;
    const item = next.item;
    busy = true;
    paintBusy(true);
    try {
      const r = await api.reviewDecide(id, item.id, { action, ...(extra || {}) });
      meal = r.recipe;
      if (action === 'later') later.add(item.id);
      next = await skipLater(r.next);
      say(null);
      if (action === 'skip') {
        toast('Skipped ' + lineText(item) + '.', { undo: async () => {
          meal = await api.matchItem(id, item.id, { skipped: false });
          if (!next || !next.item) next = await skipLater(await api.reviewNext(id));
          else next = { ...next, pending: meal.pending };
          paint();
          paintSeasonings();
          return 'Put back ' + lineText(item);
        } });
      } else if (action !== 'later') {
        const done = meal.items.find((x) => x.id === item.id);
        if (done && done.food && !done.check) say(sentence('Matched ' + lineText(item) + ' to ' + done.food.name));
      }
    } catch (e) {
      say(e.message, 'error');
    } finally {
      busy = false;
    }
    paint();
    paintSeasonings();
    head();
  }

  function paintBusy(on) { card.querySelectorAll('button').forEach((b) => { b.disabled = on; }); }

  function candidate(f) {
    return h('button', { class: 'optbtn review-cand', type: 'button', 'aria-label': 'Use ' + f.name + ' for this ingredient', onclick: () => decide('pick', { food_id: f.id }) },
      h('span', { class: 'pantry-name' }, h('b', null, f.name), f.source === 'whole' ? h('span', { class: 'tag pantry-tag' }, 'Whole Foods') : null,
        h('span', { class: 'pantry-add', 'aria-hidden': 'true' }, 'Use')),
      metaLine(f) ? h('small', null, metaLine(f)) : null,
      h('small', null, servingText(f) + ': ' + macroLine(f)));
  }

  function paint() {
    sub.textContent = meal.name;
    clear(card);
    if (!next || !next.item) {
      const left = next && next.pending > 0;
      card.appendChild(h('div', { class: 'pantry-card review-done' },
        h('h2', { tabindex: '-1' }, left ? 'Some Are Left' : 'All Done'),
        h('p', null, doneText(next)),
        h('div', { class: 'row wrap' },
          left ? h('button', { class: 'btn primary review-again', type: 'button', onclick: async () => {
            later.clear();
            try { next = await api.reviewNext(id); } catch (e) { say(e.message, 'error'); }
            paint();
            head();
          } }, 'Go Through Them') : null,
          h('button', { class: left ? 'btn review-open' : 'btn primary review-open', type: 'button', onclick: finish }, 'Open Recipe'))));
      return;
    }
    const item = next.item;
    const o = offerOf(item);
    const offer = o.kind === 'none'
      ? h('p', { class: 'sub review-none' }, (o.note && o.note !== 'No match found.' ? sentence(o.note) + ' ' : 'No match found. ') + 'Pick one below, search the database, or skip it.')
      : h('div', { class: 'review-offer' },
        h('small', { class: 'review-offer-cap' }, o.kind === 'check' ? 'Amount to check' : o.estimate ? 'Claude\'s estimate' : 'Suggested'),
        h('b', null, foodText(o.food, o.amount, o.unit, o.grams == null ? null : o.grams, o.kcal)),
        o.note ? h('small', null, sentence(o.note)) : null);
    const cands = next.candidates || [];
    card.appendChild(h('div', { class: 'pantry-card review-card' },
      h('p', { class: 'review-pos' }, reviewCount(next)),
      h('h2', { tabindex: '-1', class: 'review-line' }, lineText(item)),
      offer,
      h('div', { class: 'row wrap review-acts' },
        o.kind !== 'none' ? h('button', { class: 'btn primary review-accept', type: 'button', onclick: () => decide('accept') }, 'Accept') : null,
        h('button', { class: 'btn review-search', type: 'button', onclick: searchDb }, 'Search Database'),
        h('button', { class: 'btn review-skip', type: 'button', onclick: () => decide('skip') }, 'Skip'),
        h('button', { class: 'btn ghost review-later', type: 'button', onclick: () => decide('later') }, 'Later'))));
    if (cands.length) {
      card.appendChild(h('h3', { class: 'review-cands-head' }, o.kind === 'none' ? 'Possible Matches' : 'Other Matches'));
      card.appendChild(h('div', { class: 'pantry-results review-cands' }, cands.map(candidate)));
    }
    if (aiOn) {
      card.appendChild(h('button', { class: 'link-btn review-claude', type: 'button', onclick: askClaude }, 'Ask Claude to Match the Rest'));
    }
  }

  function searchDb() {
    const item = next && next.item;
    if (!item) return;
    ctx.go('pantrysearch', { q: next.query || (item.src && item.src.name) || lineText(item), pick: { mealId: id, itemId: item.id }, nav: 'recipes' });
  }

  async function askClaude() {
    if (busy) return;
    busy = true;
    paintBusy(true);
    say('Claude is matching...');
    try {
      const r = await api.reviewMatch(id, { method: 'claude', redo: true });
      meal = r.recipe;
      next = await skipLater(r.next);
      say(r.claude_error ? sentence(r.claude_error.detail || 'Claude could not match these') : null, r.claude_error ? 'error' : undefined);
    } catch (e) { say(e.message, 'error'); } finally { busy = false; }
    paint();
    paintSeasonings();
  }

  // Count It: the line is unskipped (PATCH .../items/{id} {skipped: false}), matched like the others and joins the review.
  async function countIt(it, btn) {
    btn.disabled = true;
    try {
      meal = await api.matchItem(id, it.id, { skipped: false });
      const now = meal.items.find((x) => x.id === it.id);
      if (now && now.pending) {
        try { meal = (await api.reviewMatch(id, { method: 'search', item_ids: [it.id] })).recipe; } catch (e) { /* it still joins the review, unmatched */ }
        later.delete(it.id);
        if (!next || !next.item) next = await skipLater(await api.reviewNext(id));
        else next = { ...next, pending: meal.pending };
      }
      toast('Counting ' + lineText(it) + ' now.');
      paint();
    } catch (e) {
      btn.disabled = false;
      say(e.message, 'error');
    }
    paintSeasonings();
  }

  function paintSeasonings() {
    const items = autoSkipped(meal);
    if (!items.length) { show(seasonBox, null); return; }
    const box = h('details', { class: 'more review-seasonings' },
      h('summary', null, 'Not Counted as Seasonings (' + items.length + ')'),
      h('p', { class: 'sub' }, 'Spices and dried herbs in small amounts add almost nothing, so they were skipped. Count one if it matters.'),
      h('ul', { class: 'pantry-list season-list' }, items.map((it) => {
        const b = h('button', { class: 'btn small season-count', type: 'button', 'aria-label': 'Count ' + lineText(it) }, 'Count It');
        b.addEventListener('click', () => countIt(it, b));
        return h('li', { class: 'pantry-item season-item' }, h('span', null, lineText(it)), b);
      })));
    if (seasonBox.firstChild && seasonBox.firstChild.open) box.open = true;
    show(seasonBox, box);
  }

  function finish() {
    if (params.back > 0) ctx.leave(params.back, () => {});
    else ctx.go('recipeview', { mealId: id }, true);
  }

  root.appendChild(h('section', { class: 'screen pantry recipe-review' },
    h('div', { class: 'bar' }, h('button', { class: 'btn ghost', type: 'button', onclick: ctx.back }, 'Back')),
    h('h1', null, 'Review Ingredients'), sub,
    status, card, seasonBox));
  if (first) say(first.message, 'error');
  paint();
  paintSeasonings();
}
