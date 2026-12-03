// Describe (v108): the fastest way to log a meal. Type or say what you ate, tap See My Results, check the foods, tap Log Items.
// Screen describe: a bottom sheet over Add with one Meal Description box (500 characters, a live count, a clear x inside it), a
// mic where the browser has speech recognition, a helper line and one big button. A sentence or one food per line both work.
// Screen describeresult (Item Log): a totals row (Calories, Protein, Carbs, Fat) that follows every change, then one block per
// food (a photo or initial, the name, its brand or source, calories and protein with the amount under them) with a Portion row
// (an amount box and a unit chip from the food's own units, scoop or slice included), Swap and x; Add Foods appends a food from
// the finder; a sticky footer holds the Meal select and Log Items (N). The text and the list live for the session (the text also
// in sessionStorage), so Back, Swap and Add Foods keep them.
import { api, viewDay } from './api.js';
import { h, svg, message, show, select, stickyActions } from './dom.js';
import { toast } from './toast.js';
import { photoThumb } from './photo.js';
import {
  MEALS, MEAL_LABELS, DESCRIBE_MAX, describeCount, describeReady, speechCtor, joinSpeech, describeTag, describeSource, describeCompute,
  describeConvert, describeTotals, logItemsCount, describeAmount, describeMeal, describeBody, unitName, parseAmount, qtyText, loggedAllText,
  plural, localDate, addingToText, fmtNum,
} from './util.js';

const TEXT_KEY = 'macrolog-describe';
const store = () => { try { return window.sessionStorage; } catch (e) { return null; } };
const session = { text: null, result: null };

function savedText() {
  if (session.text != null) return session.text;
  const ss = store();
  return (ss && ss.getItem(TEXT_KEY)) || '';
}
function keepText(t) {
  session.text = t;
  const ss = store();
  if (ss) { try { if (t) ss.setItem(TEXT_KEY, t); else ss.removeItem(TEXT_KEY); } catch (e) { /* storage full or off: memory only */ } }
}
export function clearDescribe() { keepText(''); session.result = null; }

const icon = (...kids) => svg('svg', { viewBox: '0 0 24 24', width: '22', height: '22', fill: 'none', stroke: 'currentColor', 'stroke-width': '2',
  'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true', focusable: 'false', class: 'icon' }, ...kids);
// A speech bubble with lines, for the Describe tile on Add.
export function describeIcon() {
  return icon(svg('path', { d: 'M4 5h16a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1h-9l-5 4v-4H4a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1z' }), svg('path', { d: 'M8 10h8M8 13h5' }));
}
const micIcon = () => icon(svg('rect', { x: '9', y: '3', width: '6', height: '11', rx: '3' }), svg('path', { d: 'M5 11a7 7 0 0 0 14 0M12 18v3' }));

// ---------- the sheet ----------

export function renderDescribe(root, params, ctx) {
  const box = h('textarea', { id: 'describe-box', class: 'describe-box', rows: '5', maxlength: String(DESCRIBE_MAX), autocomplete: 'off',
    placeholder: 'e.g. 2 eggs, 3 slices of toast and a small oat milk latte\nor one food per line', 'aria-describedby': 'describe-help describe-count' });
  box.value = savedText();
  const count = h('span', { id: 'describe-count', class: 'describe-count' });
  const status = h('div', { class: 'describe-status', 'aria-live': 'polite' });
  const go = h('button', { class: 'btn primary describe-go', type: 'button' }, 'See My Results');
  const cancel = h('button', { class: 'btn ghost describe-cancel', type: 'button', hidden: '' }, 'Cancel');
  const clearBtn = h('button', { class: 'icon-btn describe-clear', type: 'button', 'aria-label': 'Clear the description' }, '×');
  let controller = null;
  let gone = false;
  let rec = null;

  const sync = () => {
    count.textContent = describeCount(box.value);
    count.classList.toggle('full', box.value.length >= DESCRIBE_MAX);
    go.disabled = !!controller || !describeReady(box.value);
    clearBtn.hidden = !box.value || !!controller;
    keepText(box.value);
  };
  box.addEventListener('input', sync);
  box.addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); send(); } });
  clearBtn.addEventListener('click', () => { if (rec) stopMic(); box.value = ''; sync(); show(status, null); box.focus(); });

  // The mic (only where the browser has speech recognition): what is heard is added after the typed text, interim words included,
  // until a second tap stops it or the browser ends it.
  const Rec = speechCtor(typeof window !== 'undefined' ? window : null);
  const mic = Rec ? h('button', { class: 'btn mic-btn', type: 'button', 'aria-pressed': 'false', 'aria-label': 'Speak', onclick: () => (rec ? stopMic() : startMic()) },
    micIcon(), h('span', { class: 'mic-label' }, 'Speak')) : null;
  function micUi(on) {
    if (!mic) return;
    mic.setAttribute('aria-pressed', on ? 'true' : 'false');
    mic.setAttribute('aria-label', on ? 'Stop listening' : 'Speak');
    mic.querySelector('.mic-label').textContent = on ? 'Stop' : 'Speak';
    mic.classList.toggle('listening', on);
  }
  function startMic() {
    let r;
    try { r = new Rec(); } catch (e) { show(status, message('Speech input is not available here. Type instead.', 'error')); return; }
    const base = box.value;
    r.lang = (navigator.language || 'en-US');
    r.interimResults = true;
    r.continuous = true;
    r.onresult = (e) => {
      let heard = '';
      for (let i = 0; i < e.results.length; i++) heard += e.results[i][0].transcript + ' ';
      box.value = joinSpeech(base, heard);
      sync();
    };
    r.onerror = (e) => {
      const blocked = e && (e.error === 'not-allowed' || e.error === 'service-not-allowed');
      if (e && e.error !== 'aborted' && e.error !== 'no-speech') show(status, message(blocked ? 'Microphone access is blocked. Type instead, or allow the microphone.' : 'Could not hear that. Try again or type it.', 'error'));
    };
    r.onend = () => { if (rec === r) { rec = null; micUi(false); } };
    rec = r;
    try { r.start(); micUi(true); show(status, message('Listening. Tap Stop when you are done.')); } catch (e) { rec = null; micUi(false); }
  }
  function stopMic() {
    const r = rec;
    rec = null;
    micUi(false);
    show(status, null);
    if (r) { try { r.stop(); } catch (e) { /* already stopped */ } }
  }

  function busy(on) {
    box.readOnly = on;
    go.textContent = on ? 'Working...' : 'See My Results';
    go.classList.toggle('busy', on);
    cancel.hidden = !on;
    if (mic) mic.disabled = on;
    sync();
  }

  async function send() {
    if (controller || !describeReady(box.value)) return;
    if (rec) stopMic();
    controller = typeof AbortController === 'function' ? new AbortController() : { signal: null, abort() {} };
    busy(true);
    show(status, h('div', { class: 'describe-progress', role: 'status' }, h('span', { class: 'describe-dots', 'aria-hidden': 'true' }, h('i'), h('i'), h('i')),
      h('span', null, 'Breaking your meal into foods. This takes a few seconds.')));
    const mine = controller;
    try {
      const r = await api.describe(box.value.trim(), ctx.defaultMeal(), mine.signal);
      if (gone || controller !== mine) return;
      session.result = { ...r, items: r.items.map((it) => ({ ...it })), next: r.items.length + 1 };
      controller = null;
      busy(false);
      show(status, null);
      ctx.go('describeresult', {});
    } catch (e) {
      if (gone || controller !== mine) return;
      controller = null;
      busy(false);
      show(status, e.status === -1 ? null : message(e.message, 'error'));
    }
  }
  go.addEventListener('click', send);
  cancel.addEventListener('click', () => { const c = controller; controller = null; if (c) c.abort(); busy(false); show(status, null); box.focus(); });

  const notToday = viewDay() !== localDate();
  root.appendChild(h('div', { class: 'describe-backdrop', onclick: () => ctx.back(), 'aria-hidden': 'true' }));
  root.appendChild(h('section', { class: 'screen describe describe-sheet', role: 'dialog', 'aria-labelledby': 'describe-title' },
    h('div', { class: 'sheet-head' }, h('span', { class: 'sheet-grip', 'aria-hidden': 'true' }),
      h('h1', { id: 'describe-title' }, 'Describe'),
      h('button', { class: 'icon-btn sheet-close', type: 'button', 'aria-label': 'Close', onclick: ctx.back }, '×')),
    h('p', { class: 'sub describe-lead' }, 'Type or say what you ate.'),
    notToday ? h('p', { class: 'sub adding-to' }, addingToText(viewDay(), localDate())) : null,
    h('label', { class: 'field describe-field', for: 'describe-box' }, h('span', null, 'Meal Description')),
    h('div', { class: 'describe-wrap' }, box, clearBtn, h('div', { class: 'describe-under' }, mic || h('span'), count)),
    h('p', { id: 'describe-help', class: 'sub' }, 'A sentence or one food per line. Amounts help. You check every food before anything is logged.'),
    h('div', { class: 'describe-actions' }, go, cancel), status));
  sync();
  root.addEventListener('mounted', () => setTimeout(() => { if (!box.value) box.focus(); }, 0));
  return () => { gone = true; if (controller) controller.abort(); controller = null; if (rec) stopMic(); };
}

// ---------- the result list (Item Log) ----------

// Swap or Add Foods: the food picked in the finder replaces item index, or is added at the end (index past the list). The server
// works out its amount (the user's own count on the food's own unit, else the amount eaten, else the grams, else where the food
// starts) and its units, so the list keeps the same math as the log.
export async function describeSwap(index, foodId) {
  const res = session.result;
  if (!res) return;
  const old = res.items[index] || null;
  const body = old ? { food_id: foodId, amount: old.amount, unit: old.unit, said: old.said || '', ...(old.claude && old.claude.grams ? { grams: old.claude.grams } : {}) }
    : { food_id: foodId };
  const item = await api.describeItem(body);
  if (old) res.items[index] = { ...item, id: old.id, key: old.key, described: old.described, swapped: true };
  else {
    res.items.push({ ...item, id: res.next || res.items.length + 1, added: true });
    res.next = (res.next || res.items.length) + 1;
    index = res.items.length - 1;
  }
  res.focus = index;
}

function avatar(it) {
  const thumb = it.food && it.food.photo ? photoThumb(it.food) : null;
  if (thumb) return h('span', { class: 'dcard-pic' }, thumb);
  const letter = String(it.name || '?').trim().charAt(0).toUpperCase() || '?';
  return h('span', { class: 'dcard-pic dcard-letter' + (it.kind === 'recipe' ? ' recipe' : ''), 'aria-hidden': 'true' }, letter);
}

export function renderDescribeResult(root, params, ctx) {
  const res = session.result;
  if (!res) { ctx.go('describe', {}, true); return; }
  const status = h('div', { 'aria-live': 'polite' });
  const meal = select([{ value: 'none', label: MEAL_LABELS.none }, ...MEALS.map((m) => ({ value: m, label: MEAL_LABELS[m] }))],
    res.mealChoice || describeMeal(res, ctx.defaultMeal()) || 'none', { 'aria-label': 'Meal' });
  meal.addEventListener('change', () => { res.mealChoice = meal.value; });
  const logBtn = h('button', { class: 'btn primary describe-log', type: 'button', onclick: logAll });
  const list = h('ul', { class: 'describe-list', 'aria-label': 'Foods' });
  const totalsEl = h('div', { class: 'describe-totals', role: 'group', 'aria-label': 'Totals' });

  function paintTotals() {
    const t = describeTotals(res.items);
    while (totalsEl.firstChild) totalsEl.removeChild(totalsEl.firstChild);
    [['kcal', 'Calories', ''], ['protein', 'Protein', ' g'], ['carbs', 'Carbs', ' g'], ['fat', 'Fat', ' g']].forEach(([k, label, unit]) => {
      totalsEl.appendChild(h('div', { class: 'total' }, h('span', { class: 'total-num' }, fmtNum(t[k], 0) + unit), h('span', { class: 'total-label' }, label)));
    });
    logBtn.textContent = logItemsCount(res.items.length);
    logBtn.disabled = !res.items.length;
  }

  function card(it, i) {
    const right = h('div', { class: 'dcard-right' });
    const paintRight = (x) => {
      while (right.firstChild) right.removeChild(right.firstChild);
      right.append(h('span', { class: 'dcard-kcal' }, fmtNum(x.nutrition.kcal, 0) + ' kcal'), h('span', { class: 'dcard-prot' }, fmtNum(x.nutrition.protein, 0) + ' g protein'),
        h('span', { class: 'dcard-amt' }, describeAmount(x)));
    };
    paintRight(it);
    const tag = describeTag(it);
    const src = describeSource(it);
    const units = it.units && it.units.length ? it.units : [{ unit: it.unit, label: it.unit }];
    const amount = h('input', { type: 'text', inputmode: 'decimal', class: 'portion-amount', autocomplete: 'off', value: qtyText(it.amount, it.unit),
      'aria-label': 'Portion of ' + it.name });
    const unitSel = select(units.map((u) => ({ value: u.unit, label: unitName(u.unit, u.unit === it.unit ? it.amount : 1) })), it.unit, { class: 'unit-chip', 'aria-label': 'Unit for ' + it.name });
    // the chosen unit reads for the amount (2 scoops), the others in the singular
    const relabel = (n) => Array.prototype.forEach.call(unitSel.options, (o) => { o.textContent = unitName(o.value, o.value === unitSel.value ? n : 1); });
    // Typing updates this block and the totals at once; leaving the box tidies its text. A bad amount keeps the last good one.
    amount.addEventListener('input', () => {
      const n = parseAmount(amount.value);
      if (!(n > 0)) { amount.setAttribute('aria-invalid', 'true'); return; }
      amount.removeAttribute('aria-invalid');
      res.items[i] = { ...describeCompute(res.items[i], n, res.items[i].unit), check: false, said: '' };  // the old wording no longer fits
      relabel(n);
      paintRight(res.items[i]);
      paintTotals();
    });
    amount.addEventListener('change', () => {
      const n = parseAmount(amount.value);
      amount.removeAttribute('aria-invalid');
      if (!(n > 0)) show(status, message('Type an amount like 150 or 1 1/2.', 'error'));
      else show(status, null);
      amount.value = qtyText(res.items[i].amount, res.items[i].unit);
    });
    // A new unit keeps the same quantity (46 g becomes 1 scoop), so the calories stay put until the amount changes.
    unitSel.addEventListener('change', () => {
      const cur = res.items[i];
      res.items[i] = { ...describeCompute(cur, describeConvert(cur, unitSel.value), unitSel.value), check: false, said: '' };
      amount.value = qtyText(res.items[i].amount, res.items[i].unit);
      relabel(res.items[i].amount);
      paintRight(res.items[i]);
      paintTotals();
    });
    const swap = h('button', { class: 'link-btn describe-swap', type: 'button', 'aria-label': 'Swap ' + it.name, onclick: () => ctx.swapDescribed(i, it) }, 'Swap');
    const remove = h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Remove ' + it.name, onclick: () => drop(i) }, '×');
    return h('li', { class: 'dcard', 'data-index': String(i) },
      h('div', { class: 'dcard-top' }, avatar(it),
        h('div', { class: 'dcard-name' }, h('span', { class: 'item-title' }, it.name),
          h('span', { class: 'dcard-src' }, src, tag ? h('span', { class: 'describe-tag est' }, tag) : null),
          it.check ? h('span', { class: 'describe-check' }, 'Check the amount for this food.') : null),
        right),
      h('div', { class: 'dcard-portion' }, h('span', { class: 'portion-label' }, 'Portion'), amount, unitSel, h('span', { class: 'spacer' }), swap, remove));
  }

  // x removes a food at once; Undo on the toast puts it back in its place.
  function drop(i) {
    const gone = res.items[i];
    res.items.splice(i, 1);
    res.focus = Math.min(i, res.items.length - 1);
    paint();
    toast('Removed "' + gone.name + '".', { undo: () => {
      res.items.splice(Math.min(i, res.items.length), 0, gone);
      res.focus = i;
      if (list.isConnected) paint();
      return '"' + gone.name + '" is back.';
    } });
  }

  function paint() {
    while (list.firstChild) list.removeChild(list.firstChild);
    res.items.forEach((it, i) => list.appendChild(card(it, i)));
    if (!res.items.length) list.appendChild(h('li', { class: 'dcard empty' }, h('span', { class: 'sub' }, 'Nothing left to log. Add Foods, or go back to describe it again.')));
    paintTotals();
    if (res.focus != null) {
      const el = list.querySelector('[data-index="' + res.focus + '"] .portion-amount') || list.querySelector('.portion-amount');
      res.focus = null;
      if (el) el.focus({ preventScroll: false });
    }
  }

  async function logAll() {
    if (!res.items.length || logBtn.disabled) return;
    logBtn.disabled = true;
    const m = meal.value === 'none' ? null : meal.value;
    try {
      const r = await api.logBatch(describeBody(res.items, m, viewDay()));
      clearDescribe();
      ctx.leave(1, () => {
        ctx.go('today', {}, true);
        toast(loggedAllText(r.count, m), { undo: async () => { await api.undo(r.undo); await ctx.repaint(); return 'Removed ' + plural(r.count, 'item') + '.'; } });
      });
    } catch (e) {
      paintTotals();
      show(status, message(e.message, 'error'));
    }
  }

  const estimated = res.items.some((it) => it.source === 'estimate');
  const notToday = viewDay() !== localDate();
  root.appendChild(h('section', { class: 'screen describe-result' },
    h('div', { class: 'bar' }, h('button', { class: 'btn ghost', type: 'button', onclick: ctx.back }, 'Back')),
    h('h1', null, 'Item Log'),
    totalsEl,
    h('p', { class: 'sub describe-said' }, '“' + res.text + '”'),
    notToday ? h('p', { class: 'sub adding-to' }, addingToText(viewDay(), localDate())) : null,
    (res.warnings || []).length ? h('ul', { class: 'warnings' }, res.warnings.map((w) => h('li', null, w))) : null,
    list,
    h('button', { class: 'link-btn describe-add', type: 'button', onclick: () => ctx.swapDescribed(res.items.length, null) }, '+ Add Foods'),
    estimated ? h('p', { class: 'sub describe-note' }, 'Estimated means Claude worked out the numbers, not a database.') : null,
    stickyActions(status, meal, logBtn)));
  paint();
}
