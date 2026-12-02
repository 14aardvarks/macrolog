// The Ingredients section of the recipe screen (v77, issue #49; matching reworked in issue #56 and in phase 4). One line per
// ingredient, matched in place. Matching is opt in: while rows are open, one line at the top holds the count, a choice of Search
// Only or With Claude (only when Claude is usable) and Match. Both accept every confident pick on their own; the rest wait on their
// rows with Accept. Issue #59: a matched or skipped row is one plain line, Show Details opens them all. Tapping a row's line opens
// its one panel: the amount editor (rows with a food), an inline search (Change) with Ask Claude, Scan Barcode, More Options, Skip
// or Unskip, and Remove. Every change is written at once and the recipe's totals follow live through opts.onMeal.
import { api } from './api.js';
import { toast } from './toast.js';
import { h, clear, field, message, show, sourceBadge, unitControl, kcalCue, checkBlock, weightTagNode, ownTag } from './dom.js';
import { unitChoices, fmtNum, sentence, amountMemo, linePick, isMeasureUnit, weightReasonLine, checkReasonLine, CLAUDE_CAP_NOTE, ESTIMATE_SOURCES, weightTag, qtyText, unitWord } from './util.js';
import {
  parseIngredientLine, PREVIOUS_CUE, AUTO_MATCH_LOADING, AUTO_MATCH_FAILED, autoMatchResult, claudeKeep, AUTO_CLAUDE_FAILED, rateLimitNote,
} from './recipeimport.js';
import {
  rowState, rowActions, ACTION_LABELS, rowChip, rowLine, foodText, matchModes, matchMode, matchBlockShows, searchIds, claudeIds,
  confidentIds, isConfident, chunks, matchDoneText, MATCH_MAX, lineOf, searchStart, topResults, matchedLine, restoreRowBody,
  isCollapsed, collapsedMarks, collapsibleCount,
} from './rowmatch.js';

const WEIGHTS = ['g', 'kg', 'oz', 'lb'];
// Kept while the page lives: the last way of matching picked, and Show Details.
const view = { mode: 'search', details: false };

// meal: the recipe (GET /api/meals/{id}). ctx: app ctx (flow.proposals, flow.marks, flow.find, flow.searchSource, settings).
// opts: { st: /api/ai/status, edit: can change it, onMeal(meal): the recipe changed }. Returns { el, focus(id) }.
export function ingredientSection(meal, ctx, opts) {
  const o = opts || {};
  const st = o.st || { enabled: false };
  const edit = o.edit !== false;
  // Audit 2, match B7: at the monthly cap With Claude and Ask Claude are hidden (they could only end in the limit message).
  const aiOn = edit && !!(st && st.enabled && !(st.features && st.features.recipe === false)) && !(typeof st.remaining === 'number' && st.remaining <= 0);
  const props = ctx.flow.proposals(meal.id);  // suggestions waiting for Accept, kept for the session (the finder and back keep them)
  const marks = ctx.flow.marks(meal.id);  // rows accepted this session from an earlier recipe's match: { id: true }
  const busy = {};  // item id -> 'search' | 'claude' while that row's request runs
  let running = false;  // Match is running
  let panel = null;  // the item id whose panel is open
  const status = h('div', { class: 'ing-status-box', 'aria-live': 'polite' });
  const limitNote = h('div', { 'aria-live': 'polite' });
  const count = h('p', { class: 'match-count ing-count', id: 'ing-count' });
  const checks = h('div');
  const list = h('ul', { class: 'ing-list' });
  const fail = (e) => show(status, message(e.message, 'error'));
  const say = (t) => show(status, t ? message(t) : null);
  const itemOf = (id) => meal.items.find((x) => x.id === id);

  function setMeal(m) {
    meal = m;
    if (o.onMeal) o.onMeal(m);
  }
  const drop = (ids) => ids.forEach((id) => { delete props[id]; });

  // ---------- writes ----------
  // Issue #60: a match or suggestion is only replaced here, once another food is chosen; opening the search, Scan Barcode or More
  // Options and coming back leaves the row exactly as it was.
  async function apply(item, body, keepOpen) {
    try {
      setMeal(await api.matchItem(meal.id, item.id, body));
      drop([item.id]);
      delete marks[item.id];
      if (!keepOpen) panel = null;
      paint(item.id);
      return true;
    } catch (e) { fail(e); return false; }
  }
  // A Claude estimate becomes a food only on Accept, kept on the proposal so trying again never saves it twice.
  async function foodOf(p) {
    if (!p.food.id) p.food = await api.createFood(p.food);
    return p.food;
  }
  const pickBody = (food, p) => ({ food_id: food.id, amount: p.amount, unit: p.unit, ...(p.check ? { check: true } : {}) });
  async function accept(item, p) {
    try {
      const food = await foodOf(p);
      const prev = !!p.from_previous;
      const ok = await apply(item, pickBody(food, p));
      if (ok && prev) { marks[item.id] = true; paintRow(item.id); }
      return ok;
    } catch (e) { fail(e); return false; }
  }
  // Grams typed in an Estimated Weight tag: a match in g with remember, so they become your weight of one of the line's unit.
  async function typedGrams(item, foodId, foodName, grams) {
    setMeal(await api.matchItem(meal.id, item.id, { food_id: foodId, amount: grams, unit: 'g', remember: true }));
    drop([item.id]);
    paint(item.id);
    say('Saved ' + fmtNum(grams, 1) + ' g for ' + foodName + '. The weight is remembered for this food.');
  }
  // A food picked in the inline search: the amount comes from the recipe line (util.js matchAmount), else one label serving with
  // Check Amount, the same rule as the food finder.
  async function pickFood(item, f) {
    try {
      const food = await api.food(f.id);
      const label = food.units[0];
      const pick = linePick(food.units, lineOf(item)) || { amount: label.default_amount, unit: label.unit, check: true };
      const ok = await apply(item, { food_id: food.id, amount: pick.amount, unit: pick.unit, ...(pick.check ? { check: true } : {}) });
      if (ok) say(sentence('Matched ' + rowLine(item).head + ' to ' + food.name));
      return ok;
    } catch (e) { fail(e); return false; }
  }
  async function removeRow(item) {
    const at = meal.items.findIndex((x) => x.id === item.id);
    const head = rowLine(item).head;
    try {
      setMeal(await api.deleteMealItem(meal.id, item.id));
      drop([item.id]);
      if (panel === item.id) panel = null;
      const next = meal.items[Math.min(at, meal.items.length - 1)];
      paint(next && next.id);
      say('');
      toast('Removed ' + head, { undo: async () => {  // the shared toast (js/toast.js); an error shows in the bar
        const { added, ...m } = await api.addMealItem(meal.id, restoreRowBody(item, at));
        setMeal(m);
        paint(added);
        return 'Put back ' + head;
      } });
    } catch (e) { fail(e); }
  }

  // ---------- one row: the free search and Ask Claude ----------
  const showLimit = (r) => { const t = rateLimitNote(r); show(limitNote, t ? h('p', { class: 'sub match-limit', role: 'status' }, t) : null); };
  const keep = (r) => {
    const { fresh } = autoMatchResult(meal.items, r.proposals);
    fresh.forEach((p) => { props[p.item_id] = p; });
    return fresh;
  };
  // Add Ingredient: the free search for the new row, and a confident pick is accepted at once.
  async function searchRow(item) {
    busy[item.id] = 'search';
    paintRow(item.id);
    let p = null;
    try {
      const r = await api.matchSearch(meal.id, [item.id], ctx.flow.searchSource());
      showLimit(r);
      keep(r);
      p = props[item.id];
    } catch (e) { fail(e); } finally { delete busy[item.id]; }
    if (p && isConfident(p) && itemOf(item.id)) { await accept(itemOf(item.id), p); say(sentence('Matched ' + rowLine(item).head + ' to ' + p.food.name)); return; }
    paint(item.id);
    say(p && p.food ? 'Added ' + rowLine(item).head + '. Check the suggestion and tap Accept.' : 'Added ' + rowLine(item).head + '. Tap the line to find a food.');
  }
  // Ask Claude on one row: a single tap, no dialog (the row is the choice). The monthly cap still applies on the server.
  async function claudeRow(item) {
    busy[item.id] = 'claude';
    panel = null;
    paintRow(item.id);
    try {
      const r = await api.matchIngredients(meal.id, [item.id]);
      claudeKeep(r.proposals, props).forEach((p) => { props[p.item_id] = p; });
      say(props[item.id] && props[item.id].food ? null : 'Claude found no match for ' + rowLine(item).head + '.');
    } catch (e) { fail(e); } finally { delete busy[item.id]; paint(item.id); }
  }
  function leave(item, how) { ctx.flow.find(meal, item, how); }  // the suggestion stays (issue #60)

  // ---------- Match: Search Only or With Claude ----------
  // The free search for every unmatched row without a food suggested (an earlier recipe's food first, on the server), 40 per request.
  async function searchAll() {
    show(limitNote, null);
    for (const ids of chunks(searchIds(meal.items, props), MATCH_MAX.search)) {
      ids.forEach((id) => { busy[id] = 'search'; });
      paintRows();
      try {
        const r = await api.matchSearch(meal.id, ids, ctx.flow.searchSource());
        keep(r);
        showLimit(r);
      } finally { ids.forEach((id) => { delete busy[id]; }); }
    }
  }
  // Asks nothing. Search, then (With Claude) Claude for every row the search was not sure of (with Full Claude Use for every row except
  // a previous recipe's food), 15 per request, then accept every confident pick in one write. The rest wait as suggestions.
  async function runMatch() {
    if (running) return;
    const withClaude = matchMode(view.mode, aiOn) === 'claude';
    running = true;
    status.setAttribute('aria-busy', 'true');
    panel = null;
    say(AUTO_MATCH_LOADING);
    paintHead();
    const notes = [];
    try { await searchAll(); } catch (e) { notes.push(AUTO_MATCH_FAILED); }
    const ask = withClaude ? claudeIds(meal.items, props, ctx.settings.full_claude === true) : [];
    if (ask.length) {
      let left = null;  // the monthly cap: nothing is sent at the cap, with one quiet note
      try { left = (await api.aiStatus()).remaining; } catch (e) { left = null; }
      if (left != null && left <= 0) notes.push(CLAUDE_CAP_NOTE);
      else {
        for (const ids of chunks(ask, MATCH_MAX.claude)) {
          ids.forEach((id) => { busy[id] = 'claude'; });
          paintRows();
          try {
            const r = await api.matchIngredients(meal.id, ids);
            keep({ ...r, proposals: claudeKeep(r.proposals, props) });
          } catch (e) { notes.push(AUTO_CLAUDE_FAILED); break; } finally { ids.forEach((id) => { delete busy[id]; }); }
        }
      }
    }
    const sure = confidentIds(meal.items, props);
    if (sure.length) {
      try {
        const rows = [];
        for (const id of sure) {
          const p = props[id];
          rows.push({ id, ...pickBody(await foodOf(p), p) });
        }
        const prev = sure.filter((id) => props[id].from_previous);
        setMeal(await api.matchItems(meal.id, rows));
        drop(rows.map((x) => x.id));
        prev.forEach((id) => { marks[id] = true; });
      } catch (e) { notes.push(e.message); }
    }
    running = false;
    status.removeAttribute('aria-busy');
    paint();
    say([matchDoneText(meal.items, props), ...notes].join(' '));
    const first = meal.items.find((it) => ['suggested', 'unmatched', 'check'].includes(rowState(it, props[it.id])));
    if (first) focusRow(first.id); else count.focus();
  }

  // The block: the count line, the choice (only with Claude) and Match, on one line.
  const modes = matchModes(aiOn);
  const modeSel = modes.length > 1 ? h('select', { class: 'match-mode', 'aria-label': 'How to match' },
    modes.map(([k, label]) => h('option', { value: k, selected: k === matchMode(view.mode, aiOn) }, label))) : null;
  if (modeSel) modeSel.addEventListener('change', () => { view.mode = modeSel.value; });
  const startBtn = h('button', { class: 'btn primary match-start', type: 'button', onclick: runMatch, 'aria-describedby': 'ing-count' }, 'Match');
  const choice = h('div', { class: 'row match-choice' }, modeSel, startBtn);
  const detailsBtn = h('button', { class: 'link-btn ing-details', type: 'button', 'aria-pressed': 'false',
    onclick: () => { view.details = !view.details; panel = null; paint(); detailsBtn.focus(); } }, 'Show Details');
  const block = h('div', { class: 'match-block', role: 'group', 'aria-labelledby': 'ing-count' },
    h('div', { class: 'row wrap match-count-row' }, count, detailsBtn), choice);
  count.setAttribute('tabindex', '-1');

  // ---------- the row panel ----------
  // A search box filled with the ingredient name that searches at once, up to 5 results (own foods first, tagged Yours), each a single
  // tap. Ask Claude is one more row at the foot when Claude is usable. Escape closes.
  function searchBox(item, acts) {
    const q = h('input', { type: 'search', class: 'ing-q', value: searchStart(item), autocomplete: 'off', enterkeyhint: 'search',
      'aria-label': 'Search foods for ' + rowLine(item).head, maxlength: '200' });
    const results = h('ul', { class: 'ing-results', 'aria-live': 'polite' });
    const claude = acts.includes('claude') ? h('li', null, h('button', { class: 'ing-result ing-ask', type: 'button', onclick: () => claudeRow(item) },
      h('span', { class: 'ing-result-name' }, 'Ask Claude about this ingredient'), ' ', sourceBadge('ai', false))) : null;
    let seq = 0;
    async function run() {
      const text = q.value.trim();
      const tail = () => { if (claude) results.appendChild(claude); };
      if (!text) { show(results, h('li', { class: 'sub' }, 'Type a food to search for.')); tail(); return; }
      const n = ++seq;
      show(results, h('li', { class: 'sub' }, 'Searching...'));
      let found;
      try { found = topResults((await api.search(text, true, ctx.flow.searchSource())).results); } catch (e) { if (n === seq) { show(results, h('li', { class: 'sub' }, e.message)); tail(); } return; }
      if (n !== seq) return;
      clear(results);
      if (!found.length) results.appendChild(h('li', { class: 'sub' }, sentence('Nothing found. Try other words, or More Options for scan and manual entry')));
      found.forEach((f) => results.appendChild(h('li', null, h('button', { class: 'ing-result', type: 'button', onclick: (e) => { e.currentTarget.disabled = true; pickFood(item, f); } },
        h('span', { class: 'ing-result-name' }, f.brand ? f.name + ' (' + f.brand + ')' : f.name), ' ', ownTag(f), sourceBadge(f.source, true),
        h('span', { class: 'sub ing-result-sub' }, fmtNum(f.kcal, 0) + ' kcal per ' + qtyText(f.serving_amount, f.serving_unit) + ' ' + unitWord(f.serving_unit, f.serving_amount))))));
      tail();
    }
    q.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); run(); } });
    const box = h('div', { class: 'ing-search', role: 'search' },
      h('div', { class: 'row ing-search-row' }, q, h('button', { class: 'btn small', type: 'button', onclick: run }, 'Search')),
      results);
    box.run = run;
    box.q = q;
    return box;
  }

  // The amount editor: amount and unit (weights and volumes, grams included). Grams or another weight typed for a line that was not a
  // weight (or a Check Amount row) are remembered as your weight of one of the line's unit. An empty amount keeps the line as plain text.
  const unitCache = {};
  const unitsOf = (id) => unitCache[id] || (unitCache[id] = api.food(id).then((f) => f.units));
  function amountEditor(item) {
    const name = item.food.name;
    const memo = amountMemo();
    const amt = field('Amount', { inputmode: 'decimal', autocomplete: 'off', value: memo.set(item.amount, item.unit), 'aria-label': 'Amount of ' + name });
    const unitBox = h('label', { class: 'field unit-field' }, h('span', null, 'Unit'), h('span', { class: 'sub' }, 'Loading...'));
    const save = h('button', { class: 'btn small primary', type: 'button', disabled: true }, item.check ? 'Confirm Amount' : 'Save Amount');
    let unitSel = null;
    unitsOf(item.food_id).then((us) => {
      const measures = unitChoices(us).filter((u) => isMeasureUnit(u.value));  // weights and volumes only (issue #55)
      unitSel = unitControl(measures.map((u) => ({ value: u.value, label: u.label + (u.estimated ? ' (estimated)' : '') })), item.unit,
        { 'aria-label': 'Unit of ' + name }, { blank: false });
      unitBox.replaceChild(unitSel, unitBox.lastChild);
      save.disabled = false;
    }, fail);
    save.addEventListener('click', () => {
      const a = memo.value(amt.input.value);
      if (!amt.input.value.trim()) { apply(item, { skipped: true }); return; }  // no amount: it stays a plain text line, counting nothing
      if (a == null || a <= 0) { show(status, message('Check the amount of ' + name + '.', 'error')); amt.input.focus(); return; }
      const remember = WEIGHTS.includes(unitSel.value) && (item.check || !WEIGHTS.includes(item.unit));
      apply(item, { food_id: item.food_id, amount: a, unit: unitSel.value, ...(remember ? { remember: true } : {}) });
    });
    amt.input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); save.click(); } });
    return h('div', { class: 'amount-check', role: 'group', 'aria-label': 'Amount of ' + name },
      item.check ? h('p', { class: 'sub' }, sentence('Enter the amount, or leave it empty to keep the line as plain text')) : null,
      h('div', { class: 'amount-edit' }, amt, unitBox, save));
  }

  function panelNode(item) {
    const state = rowState(item, props[item.id]);
    const acts = rowActions(state, { aiOn, canRemove: meal.items.length > 1 }).panel;
    const close = () => { panel = null; paint(item.id, 'line'); };
    const b = (key, cls, onclick) => h('button', { class: 'btn small ' + (cls || ''), type: 'button', 'data-act': key, onclick }, ACTION_LABELS[key]);
    const search = acts.includes('search') ? searchBox(item, acts) : null;
    const tools = h('div', { class: 'row wrap ing-tools' },
      acts.includes('scan') ? b('scan', '', () => leave(item, 'scan')) : null,
      acts.includes('find') ? b('find', '', () => leave(item, 'search')) : null,
      acts.includes('skip') ? b('skip', 'ghost', () => apply(item, { skipped: true })) : null,
      acts.includes('unskip') ? b('unskip', '', () => apply(item, { skipped: false }, true)) : null,
      acts.includes('remove') ? b('remove', 'ghost danger-text', () => removeRow(item)) : null,
      h('button', { class: 'btn small ghost', type: 'button', 'data-act': 'close', onclick: close }, 'Close'));
    const box = h('div', { class: 'ing-panel', id: 'ing-panel-' + item.id, role: 'group', 'aria-label': rowLine(item).head },
      acts.includes('amount') && item.food ? amountEditor(item) : null, search, tools);
    box.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.preventDefault(); close(); } });
    if (search) setTimeout(() => search.run(), 0);
    return box;
  }

  // ---------- painting ----------
  function suggestionNode(item, p) {
    const est = p.kind === 'estimate' && !p.food.id;
    const tag = weightTag(p) ? weightTagNode(p, p.food.name, edit ? (g) => foodOf(p).then((f) => typedGrams(item, f.id, f.name, g)) : null) : null;
    return h('span', { class: 'ing-detail' },
      h('span', { class: 'ing-food' }, foodText(p.food, p.amount, p.unit, p.grams, p.preview ? p.preview.kcal : null), p.check ? ' (check the amount)' : ''),
      ' ', sourceBadge(p.food.source, true),
      p.from_previous ? h('span', { class: 'src-est previous-cue' }, ' ' + PREVIOUS_CUE) : null,
      est ? h('span', { class: 'src-est' }, ' Claude Estimate, saved as a food on Accept') : null,
      tag ? [' ', tag] : p.estimated ? h('span', { class: 'src-est' }, ' Estimated Conversion') : null);
  }
  function statusNode(item, state, p) {
    const chip = h('span', { class: 'match-state ing-chip chip-' + state }, rowChip(state, p));
    if (busy[item.id]) return h('span', { class: 'ing-state' }, chip, ' ', h('span', { class: 'sub ing-busy' }, busy[item.id] === 'claude' ? 'Claude is matching...' : 'Searching...'));
    if (state === 'suggested') return h('span', { class: 'ing-state' }, chip, ' ', suggestionNode(item, p));
    if (state === 'accepted' || state === 'check') {
      const f = item.food;
      const tag = state === 'check' ? null : weightTagNode(item, f.name, edit ? (g) => typedGrams(item, item.food_id, f.name, g) : null);
      return h('span', { class: 'ing-state' }, chip, ' ',
        h('span', { class: 'ing-detail' }, h('span', { class: 'ing-food' }, foodText(f, item.amount, item.unit, item.grams, state === 'check' ? null : item.kcal)),
          ' ', sourceBadge(f.source, true), state === 'check' ? null : kcalCue(item),
          marks[item.id] ? h('span', { class: 'src-est previous-cue' }, ' ' + PREVIOUS_CUE) : null,
          tag ? [' ', tag] : item.estimated && state !== 'check' ? h('span', { class: 'src-est', title: 'From ' + (ESTIMATE_SOURCES[item.estimate_source] || ESTIMATE_SOURCES.guess) }, ' Estimated Conversion') : null),
        state === 'check' ? h('span', { class: 'check-reason' }, checkReasonLine(item.check_reason, (item.src && item.src.unit) || item.unit)) : null);
    }
    if (state === 'skipped' || state === 'reference') return h('span', { class: 'ing-state' }, chip);
    const reason = item.src ? weightReasonLine(item.src.weight_reason, item.src.unit) : '';  // a count no typical weight knows (issue #55)
    return h('span', { class: 'ing-state' }, chip, p && !p.food ? h('span', { class: 'sub' }, ' ' + sentence(p.note || 'No match found')) : null,
      item.src && item.src.estimated && !p ? h('span', { class: 'src-est' }, ' Estimated') : null,
      reason ? h('span', { class: 'check-reason' }, reason) : null);
  }
  function rowNode(item) {
    const p = props[item.id];
    const state = rowState(item, p);
    const line = rowLine(item);
    const lineId = 'ing-line-' + item.id;
    const folded = isCollapsed(state, view.details, item) && panel !== item.id && !busy[item.id];
    const open = panel === item.id;
    const li = h('li', { class: 'ing-row state-' + state + (folded ? ' folded' : ''), id: 'ing-' + item.id, tabindex: '-1' });
    const text = [h('span', { class: 'ing-line', id: lineId }, line.head, line.note ? h('span', { class: 'ing-note' }, ', ' + line.note) : null)];
    if (folded) {
      const m = collapsedMarks(item, state, marks[item.id]);
      if (m.length) text.push(h('span', { class: 'ing-marks' }, ' ' + m.join(' · ')));
      // Audit 2, match P3: every folded counted line shows its calories, so a wrong match stands out without Show Details
      if (state === 'accepted' && item.kcal != null) text.push(h('span', { class: 'ing-kcal' }, fmtNum(item.kcal, 0) + ' kcal'));
    }
    const lineBtn = edit
      ? h('button', { class: 'ing-open', type: 'button', 'aria-expanded': open ? 'true' : 'false', 'aria-controls': 'ing-panel-' + item.id,
        disabled: running || !!busy[item.id], onclick: () => togglePanel(item) }, text)
      : h('span', { class: 'ing-open' }, text);
    const btns = h('div', { class: 'ing-btns' });
    if (edit && !open) {
      for (const k of rowActions(state, { aiOn }).row) {
        const on = k === 'accept' ? () => accept(item, p) : () => togglePanel(item);
        btns.appendChild(h('button', { class: 'btn small' + (k === 'accept' ? ' primary' : ''), type: 'button', 'data-act': k, 'aria-describedby': lineId,
          disabled: running || !!busy[item.id], onclick: on }, ACTION_LABELS[k]));
      }
    }
    li.appendChild(h('div', { class: 'ing-main' }, h('div', { class: 'ing-text' }, lineBtn, folded ? null : statusNode(item, state, p)), btns.childNodes.length ? btns : null));
    if (open) li.appendChild(panelNode(item));
    return li;
  }
  function togglePanel(item) {
    panel = panel === item.id ? null : item.id;
    paint(item.id, panel ? 'panel' : 'line');
  }

  // Focus after a repaint: the same row's next useful control, so keyboard users never lose their place.
  function focusRow(id, key) {
    const li = document.getElementById('ing-' + id);
    if (!li) return;
    const pick = (sel) => li.querySelector(sel);
    let el = null;
    if (key === 'panel') {
      const pn = pick('.ing-panel');
      el = pn && (pn.querySelector('.amount-edit input') || pn.querySelector('.ing-q'));
    }
    el = el || (key === 'line' && pick('.ing-open')) || pick('[data-act=accept]') || pick('[data-act=open]') || pick('[data-act=amount]') || pick('.ing-open') || li;
    if (el && !el.disabled) el.focus({ preventScroll: false }); else li.focus();
  }
  function paintRow(id, focusKey) {
    const old = document.getElementById('ing-' + id);
    const item = itemOf(id);
    if (!old || !item) { paint(id, focusKey); return; }
    const had = old.contains(document.activeElement);
    old.replaceWith(rowNode(item));
    if (had || focusKey) focusRow(id, focusKey);
  }
  function paintHead() {
    count.textContent = matchedLine(meal, props);
    show(checks, checkBlock(meal));
    choice.hidden = !matchBlockShows(meal, props, edit);
    if (modeSel) modeSel.disabled = running;
    startBtn.disabled = running;
    detailsBtn.hidden = !view.details && !collapsibleCount(meal.items, props);
    detailsBtn.textContent = view.details ? 'Hide Details' : 'Show Details';
    detailsBtn.setAttribute('aria-pressed', view.details ? 'true' : 'false');
  }
  function paintRows() {
    const had = list.contains(document.activeElement) ? document.activeElement.closest('.ing-row') : null;
    clear(list);
    meal.items.forEach((it) => list.appendChild(rowNode(it)));
    paintHead();
    if (had && !list.contains(document.activeElement)) focusRow(Number(had.id.slice(4)));
  }
  function paint(focusId, focusKey) {
    paintRows();
    if (focusId != null) focusRow(focusId, focusKey);
  }

  // ---------- Add Ingredient ----------
  // One field: Enter or Add saves the line. Once the recipe has a matched row, the new row is searched at once and a confident pick
  // is accepted (audit P8); a recipe nobody matched yet just gets the line.
  const addBox = h('div', { class: 'match-add' });
  async function addRow(text) {
    const row = parseIngredientLine(text);
    if (!row) { show(status, message('Type the ingredient first.', 'error')); return; }
    try {
      const { added, ...m } = await api.addMealItem(meal.id, { src: { text: row.text.slice(0, 300), amount: row.amount, unit: row.unit, name: row.name.slice(0, 200), note: row.note } });
      setMeal(m);
      show(addBox, null);
      addRow0.hidden = false;
      paint(added);
      const item = itemOf(added);
      if (item && rowState(item) === 'unmatched' && meal.items.some((it) => it.food)) searchRow(item);
      else say('Added ' + row.text + '. Tap the line to find a food.');
    } catch (e) { fail(e); }
  }
  function addForm() {
    const line = field('Ingredient line', { autocomplete: 'off', maxlength: '300', placeholder: 'e.g. 1 tbsp olive oil', enterkeyhint: 'done' });
    const cancel = () => { show(addBox, null); addRow0.hidden = false; addBtn.focus(); };
    line.input.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.preventDefault(); cancel(); } });
    addRow0.hidden = true;
    show(addBox, h('form', { class: 'sheet', onsubmit: (e) => { e.preventDefault(); addRow(line.input.value); } },
      line,
      h('div', { class: 'row wrap' }, h('button', { class: 'btn primary', type: 'submit' }, 'Add'),
        h('button', { class: 'btn ghost', type: 'button', onclick: cancel }, 'Cancel'))));
    line.input.focus();
  }
  const addBtn = h('button', { class: 'btn', type: 'button', onclick: addForm }, 'Add Ingredient');
  const addRow0 = h('div', { class: 'row wrap' }, addBtn);

  paintRows();
  const el = h('div', { class: 'ing-section' },
    h('h2', { id: 'ing-head', tabindex: '-1' }, 'Ingredients'), block, checks,
    status, limitNote, list,
    edit ? addRow0 : null, addBox);
  return { el, focus: (id) => focusRow(id) };
}
