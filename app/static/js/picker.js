import { api } from './api.js';
import { h, clear, select, message, show, sourceLine, kcalCue, stickyActions } from './dom.js';
import { fillMacroBar } from './chart.js';
import { microGrid } from './micros.js';
import { refreshControl } from './refresh.js';
import {
  MEALS, MEAL_LABELS, canRefresh, parseAmount, fmtNum, fmtAmount, indexFromScroll, debounce, guessMeal,
  CUSTOM_UNIT_LABEL, CUSTOM_UNIT_MAX, servingShortcut, unitRows, CUSTOM_UNIT_HINT, CUSTOM_NO_WEIGHT, cleanUnitText, unitToSave, unitChoices, initialPick, startPreset, convertAmount, gramsFor, SERVING, PCT, amountText, amountLabel, amountValues, withValue, rowAmountText, qtyText, amountMemo, roundTo, aiMicrosText,
} from './util.js';

const ROW = 44;
const PAD = 2;  // blank rows above and below, so the chosen row sits in the middle of five

// A vertical scroll-snap wheel. items: [{ text, est }]. onPick(i) runs when the row under the band changes;
// onTap(i, wasSelected) runs when a row is tapped, and for Enter on the chosen row (keyboard typing on the amount wheel).
// Programmatic placement is locked so it never reports a pick.
function makeWheel(prefix, label, onPick, onTap) {
  let count = 0;
  let idx = 0;
  let lock = false;
  const el = h('div', { class: 'wheel', tabindex: '0', role: 'listbox', 'aria-label': label,
    style: 'height:' + ROW * (2 * PAD + 1) + 'px', onscroll: () => { if (!lock) pick(indexFromScroll(el.scrollTop, ROW, count)); }, onkeydown: onKey });
  const wrap = h('div', { class: 'wheel-wrap' }, el, h('div', { class: 'wheel-band', 'aria-hidden': 'true' }));
  function blank() { return h('div', { style: 'height:' + ROW + 'px', 'aria-hidden': 'true' }); }
  function mark() {
    el.querySelectorAll('.wheel-item').forEach((row, i) => {
      row.setAttribute('aria-selected', i === idx ? 'true' : 'false');
      row.classList.toggle('on', i === idx);
    });
    el.setAttribute('aria-activedescendant', prefix + idx);
  }
  function pick(i) {
    if (i === idx) return;
    idx = i;
    mark();
    onPick(i);
  }
  function place() {
    lock = true;
    el.scrollTop = idx * ROW;
    setTimeout(() => { el.scrollTop = idx * ROW; }, 0);
    setTimeout(() => { lock = false; }, 150);
  }
  function move(i) {
    const n = Math.max(0, Math.min(count - 1, i));
    el.scrollTop = n * ROW;
    pick(n);
  }
  function onKey(e) {
    const k = { ArrowUp: -1, ArrowDown: 1, PageUp: -5, PageDown: 5 }[e.key];
    if (k !== undefined) move(idx + k);
    else if (e.key === 'Home') move(0);
    else if (e.key === 'End') move(count - 1);
    else if (e.key === 'Enter' || e.key === 'F2') onTap(idx, true);
    else return;
    e.preventDefault();
  }
  // Replace all rows and select row i. Never reports a pick.
  function set(items, i) {
    clear(el);
    count = items.length;
    idx = i;
    for (let k = 0; k < PAD; k++) el.appendChild(blank());
    items.forEach((it, k) => el.appendChild(h('div', { class: 'wheel-item', role: 'option', id: prefix + k,
      'aria-selected': 'false', style: 'height:' + ROW + 'px', onclick: () => { const was = k === idx; move(k); onTap(k, was); } },
    it.text, it.est ? h('span', { class: 'est' }, 'est') : null)));
    for (let k = 0; k < PAD; k++) el.appendChild(blank());
    mark();
    place();
  }
  return { el, wrap, set, place, get index() { return idx; } };
}

function macroCell(label, id) {
  return h('div', { class: 'macro' }, h('span', { class: 'macro-v', id }, '-'), h('span', { class: 'macro-l' }, label));
}

// params: { foodId, amount?, unit?, meal? (string or null), entryId? }  ctx: { go, back, settings }
export async function renderPicker(root, params, ctx) {
  const food = await api.food(params.foodId);
  const edit = params.entryId != null;
  const adjust = params.adjust && params.adjust.index != null ? params.adjust.index : null;  // picking for a recipe row
  // The food's units, with Custom (unit '') in place of the blank unit: its row takes a typed word (pinch, can), saved as typed.
  const units = [...food.units.filter((u) => u.unit !== ''), { unit: '', label: CUSTOM_UNIT_LABEL, step: 0.5, default_amount: 1, estimated: false }];
  const st = { amount: 1, unit: '', word: '', idx: 0, seq: 0, ref: null, fav: !!food.favorite };
  Object.assign(st, initialPick(units, startPreset(edit || adjust != null, params, food, ctx.settings && ctx.settings.use_last), food.default));
  st.ref = { amount: st.amount, unit: st.unit };  // last amount the user chose; unit changes convert from here so rounding never piles up
  st.idx = Math.max(0, units.findIndex((u) => u.unit === st.unit));

  const meals = [{ value: 'none', label: MEAL_LABELS.none }, ...MEALS.map((m) => ({ value: m, label: MEAL_LABELS[m] }))];
  const meal = params.meal !== undefined ? params.meal : (ctx.settings && ctx.settings.default_meal) || guessMeal(new Date().getHours());
  const mealSel = select(meals, meal || 'none', { 'aria-label': 'Meal' });

  let unitList = [];  // the unit wheel's rows, see paintUnits
  let moreShown = false;
  const unitWheel = makeWheel('unit-', 'Unit', (i) => pickUnit(i), (i) => { if (unitList[i] && unitList[i].more) pickUnit(i); });
  // The chosen amount looks like a field (outline and a pencil): tapping it, or Enter, types the amount. No Type button (v87).
  const amtWheel = makeWheel('amt-', 'Amount. Tap the chosen amount or press Enter to type it', (i) => setAmount(amtValues[i]), (i, was) => { if (was) startTyping(); });
  amtWheel.wrap.classList.add('amt-wrap');
  const amountIn = h('input', { type: 'text', inputmode: 'decimal', class: 'amount-input', 'aria-label': 'Amount', autocomplete: 'off',
    enterkeyhint: 'done', oninput: onType, onblur: () => finishTyping(false), onkeydown: onAmountKey });
  const typeBox = h('div', { class: 'type-box', hidden: '', style: 'height:' + (ROW * (2 * PAD + 1) + 2) + 'px' }, amountIn);
  const wordIn = h('input', { type: 'text', class: 'unit-custom', maxlength: CUSTOM_UNIT_MAX, placeholder: CUSTOM_UNIT_HINT, autocomplete: 'off', autocapitalize: 'none',
    enterkeyhint: 'done', 'aria-label': 'Your own unit', value: st.word, oninput: onWord });
  const wordBox = h('label', { class: 'field pick-custom', hidden: '' }, h('span', null, 'Your Unit'), wordIn);
  let amtValues = [];
  let typing = false;
  const sub = h('p', { class: 'sub' });
  const baseLine = h('p', { class: 'sub base-line' });  // always in the layout (fixed height), empty when there is nothing to show
  const gramLine = h('p', { class: 'gram-line', 'aria-live': 'polite' });
  const star = h('button', { class: 'star', type: 'button', onclick: toggleFav });
  const estBadge = h('p', { class: 'badge', style: 'visibility:hidden' }, 'Estimated conversion');  // hidden but still taking its space
  const status = h('div', { 'aria-live': 'polite' });
  const logBtn = h('button', { class: 'btn primary', type: 'button', onclick: save }, adjust != null ? 'Done' : edit ? 'Save Changes' : 'Log');

  const kcal = h('span', { id: 'pv-kcal' }, '-');
  const kcalNote = h('p', { class: 'sub kcal-note' }, kcalCue(food));  // always in the layout, empty unless the calories are an estimate
  const display = ctx.display || {};
  const showBar = display.show_macro_bar !== false;
  const mbar = h('div', { class: 'pick-bar' }, h('span', { class: 'macro-bar', role: 'img', hidden: '' }));
  const micros = microGrid(display, (open) => { if (ctx.saveDisplay) ctx.saveDisplay({ micros_open: open }).catch(() => {}); });
  root.appendChild(h('section', { class: 'screen picker' },
    h('div', { class: 'bar' },
      h('button', { class: 'btn ghost', type: 'button', onclick: ctx.back }, 'Back'), h('span', { class: 'spacer' }), adjust != null ? null : star),
    h('h1', null, food.name),
    sub, sourceLine(food.source), baseLine,
    h('div', { class: 'pick-row' },
      h('div', { class: 'pick-col' }, h('span', { class: 'pick-cap' }, 'Amount'), amtWheel.wrap, typeBox),
      h('div', { class: 'pick-col' }, h('span', { class: 'pick-cap' }, 'Unit'), unitWheel.wrap)),
    wordBox,
    gramLine,
    h('div', { class: 'kcal-big' }, kcal, ' kcal'),
    kcalNote,
    h('div', { class: 'macros' }, macroCell('Carbs g', 'pv-carbs'), macroCell('Protein g', 'pv-protein'),
      macroCell('Fat g', 'pv-fat'), macroCell('Fiber g', 'pv-fiber')),
    showBar ? mbar : null, micros.el, aiMicrosText(food) ? h('p', { class: 'sub' }, aiMicrosText(food)) : null, canRefresh(food) ? refreshControl(food, () => runPreview()).el : null, h('div', { class: 'badge-slot' }, estBadge),
    edit ? h('button', { class: 'btn danger', type: 'button', onclick: remove }, 'Remove Entry') : null,
    // Meal and Log stay in reach above the bottom nav (v87, js/style.css .sticky-actions), so no scroll is needed to log or save.
    stickyActions(status, adjust != null ? null : mealSel, logBtn)));

  // Editing a logged entry (v97, logging audit P11): the amount opens ready to type, selected, so a new number and Enter save it.
  if (edit) root.addEventListener('mounted', () => setTimeout(startTyping, 0));
  const preview = debounce(runPreview, 180);
  paintStar();
  paintWord();
  paintUnits();
  buildAmounts();
  paintGrams();
  runPreview();

  // The unit to send: the chosen one, or the typed word on the Custom row (empty stays blank).
  function sendUnit() { return st.unit === '' ? unitToSave(st.word) : st.unit; }
  function onWord() { st.word = cleanUnitText(wordIn.value); preview(); }
  function paintWord() { wordBox.hidden = st.unit !== ''; }
  function curUnit() { return units.find((u) => u.unit === st.unit) || units[0]; }

  // Rows for the current unit. The chosen amount is always one of them, even when it is off the step grid.
  function buildAmounts() {
    const r = withValue(amountValues(st.unit, curUnit().step, st.amount), st.amount);
    amtValues = r.values;
    amtWheel.set(amtValues.map((v) => ({ text: amountLabel(st.unit, v) })), r.index);
  }
  // The unit wheel's rows (util.js unitRows): short until More Units is picked, then every unit (v98). Placing never reports a pick.
  function paintUnits() {
    unitList = unitRows(units, st.unit, moreShown);
    unitWheel.set(unitList.map((u) => ({ text: u.label, est: u.estimated })), Math.max(0, unitList.findIndex((u) => u.unit === st.unit)));
  }
  // Keep the same quantity in the new unit, then refresh macros. i is a wheel row; More Units shows every unit and keeps the unit.
  function pickUnit(i) {
    const row = unitList[i];
    if (!row) return;
    if (row.more) { moreShown = true; paintUnits(); return; }
    const idx = units.indexOf(row);
    if (idx === st.idx && units[idx].unit === st.unit) return;
    const next = units[idx];
    st.amount = convertAmount(units, st.ref.amount, st.ref.unit, next.unit);
    st.unit = next.unit;
    st.idx = idx;
    paintWord();
    buildAmounts();
    paintGrams();
    preview();
  }
  function setAmount(v) {
    st.amount = v;
    st.ref = { amount: v, unit: st.unit };
    paintGrams();
    preview();
  }

  const typedMemo = amountMemo();
  function startTyping() {
    if (typing) return;
    typing = true;
    amountIn.value = typedMemo.set(st.amount, st.unit);
    amountIn.setAttribute('aria-invalid', 'false');
    amtWheel.wrap.hidden = true;
    typeBox.hidden = false;
    amountIn.focus();
    amountIn.select();
  }
  function onType() {
    const v = typedMemo.value(amountIn.value);
    amountIn.setAttribute('aria-invalid', (v != null && v > 0) || shortcut(amountIn.value) != null ? 'false' : 'true');
  }
  // "2x" or "2 servings" (v97): that many label servings, when the food has the serving unit.
  function shortcut(text) {
    const n = servingShortcut(text);
    return n != null && units.some((u) => u.unit === SERVING) ? n : null;
  }
  // Apply the typed amount (when valid) and go back to the wheel. cancel keeps the old amount.
  function finishTyping(cancel, refocus) {
    if (!typing) return;
    typing = false;
    const n = cancel ? null : shortcut(amountIn.value);
    const v = cancel ? null : n != null ? n : typedMemo.value(amountIn.value);
    typeBox.hidden = true;
    amtWheel.wrap.hidden = false;
    if (n != null && st.unit !== SERVING) {  // the unit wheel moves to serving
      st.unit = SERVING;
      st.idx = units.findIndex((u) => u.unit === SERVING);
      paintUnits();
      paintWord();
    }
    if (v != null && v > 0) { st.amount = v; st.ref = { amount: v, unit: st.unit }; }
    buildAmounts();
    paintGrams();
    if (v != null && v > 0) preview();
    if (refocus) amtWheel.el.focus();
  }
  function onAmountKey(e) {
    if (e.key === 'Enter' && edit) { e.preventDefault(); save(); return; }  // editing a logged entry: Enter saves (v97)
    if (e.key === 'Enter') { e.preventDefault(); finishTyping(false, true); }
    else if (e.key === 'Escape') { e.preventDefault(); finishTyping(true, true); }
  }
  function paintSub() {
    const pseudo = st.unit === SERVING || st.unit === PCT;
    const label = food.label_text || '';
    const tail = pseudo ? amountText(st.amount, st.unit) + (label ? ' of ' + label : '') : label;
    sub.textContent = [food.brand, tail].filter(Boolean).join(' - ');
    paintBase();
  }
  // One label serving expressed in the selected unit, shown under the label text (hidden for the label unit, serving and %).
  function paintBase() {
    const u = units.find((x) => x.unit === st.unit);
    const show = u && st.unit !== '' && st.unit !== units[0].unit && st.unit !== SERVING && st.unit !== PCT && u.default_amount > 0;
    baseLine.textContent = show ? '1 serving = ' + qtyText(roundTo(u.default_amount, u.default_amount >= 10 ? 0 : 2), u.unit) + ' ' + u.label + (u.estimated ? ' (estimated)' : '') : '';
  }
  function paintGrams() {
    paintSub();
    const g = st.unit === '' ? null : gramsFor(units, st.amount, st.unit);  // a typed unit has no known weight
    // A typed unit on a measure label (100 g, 1 cup) has no weight of its own: say plainly that each counts as one label serving.
    const noWeight = st.unit === '' && !units.some((x) => x.unit === 'count');
    gramLine.textContent = noWeight ? CUSTOM_NO_WEIGHT : g == null ? '' : '= ' + fmtNum(g, g >= 10 ? 0 : 1) + ' g';
  }

  async function runPreview() {
    const seq = ++st.seq;
    try {
      const p = await api.preview(food.id, st.amount, sendUnit());
      if (seq !== st.seq) return;
      root.querySelector('#pv-kcal').textContent = fmtNum(p.kcal, 0);
      root.querySelector('#pv-carbs').textContent = fmtNum(p.carbs, 1);
      root.querySelector('#pv-protein').textContent = fmtNum(p.protein, 1);
      root.querySelector('#pv-fat').textContent = fmtNum(p.fat, 1);
      root.querySelector('#pv-fiber').textContent = p.fiber == null ? '-' : fmtNum(p.fiber, 1);
      fillMacroBar(mbar.firstChild, p);
      micros.update(p);
      kcalNote.replaceChildren(...[kcalCue(p)].filter(Boolean));
      estBadge.style.visibility = p.estimated ? 'visible' : 'hidden';
      if (status.firstChild) clear(status);
    } catch (e) {
      if (seq === st.seq) show(status, message(e.message, 'error'));
    }
  }

  function paintStar() {
    star.textContent = st.fav ? '★' : '☆';
    star.setAttribute('aria-pressed', st.fav ? 'true' : 'false');
    star.setAttribute('aria-label', st.fav ? 'Remove from favorites' : 'Add to favorites');
  }
  async function toggleFav() {
    st.fav = !st.fav;
    paintStar();
    try { await api.favorite(food.id, st.fav); } catch (e) {
      st.fav = !st.fav;
      paintStar();
      show(status, message(e.message, 'error'));
    }
  }

  async function save() {
    const m = mealSel.value === 'none' ? null : mealSel.value;
    finishTyping(false);
    if (adjust != null) {  // hands the pick back, logs nothing (a recipe match saves the match and may fail)
      logBtn.disabled = true;
      try { await ctx.finishAdjust(adjust, st.amount, sendUnit(), food); } catch (e) { logBtn.disabled = false; show(status, message(e.message, 'error')); }
      return;
    }
    logBtn.disabled = true;
    try {
      if (edit) await api.patchEntry(params.entryId, { amount: st.amount, unit: sendUnit(), meal: m });
      else await api.logEntry({ food_id: food.id, amount: st.amount, unit: sendUnit(), meal: m });
      ctx.go('today', {}, true);
    } catch (e) {
      logBtn.disabled = false;
      show(status, message(e.message, 'error'));
    }
  }
  async function remove() {  // at once, with Undo on the shared toast (v86)
    try { const r = await api.deleteEntry(params.entryId); await ctx.go('today', {}, true); if (ctx.removed) ctx.removed(food.name, r); } catch (e) {
      show(status, message(e.message, 'error'));
    }
  }
}
