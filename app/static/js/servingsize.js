// Serving Size on the recipe screen: how many servings a recipe makes and its Cooked Weight (issue #77). Cooked Weight is
// always filled: the automatic estimate (tagged Estimated) until the user types a number or weighs the pot (tagged You Set It).
// A blank box or Reset clears the user's number (meals.yield_amount) and the estimate is back; it follows ingredient changes.
import { api } from './api.js';
import { toast } from './toast.js';
import { h, field, message, show } from './dom.js';
import { fmtAmount, qtyText, amountMemo } from './util.js';
import { yieldText, cookedOf, cookedTag, cookedYield, weighResult } from './recipeimport.js';

let seq = 0;

// The grams the box shows: the user's own number as typed, an estimate in whole grams.
const boxText = (c) => (c.grams == null ? '' : c.set ? qtyText(c.grams, 'g') : String(Math.round(c.grams)));

// meal: the recipe. opts: { onSaved(meal), status (an aria-live box) }.
// Returns { el, update(meal) }; update follows a recipe changed elsewhere (ingredients matched, edited or removed) without
// touching a box the user is typing in.
export function servingSizeEditor(meal, opts) {
  const o = opts || {};
  const id = 'cooked-' + (++seq);
  const status = o.status || h('div', { 'aria-live': 'polite' });
  const servingsMemo = amountMemo();
  const servings = field('Servings it makes', { value: servingsMemo.keep(meal.servings, fmtAmount(meal.servings)), inputmode: 'decimal', autocomplete: 'off' });
  let shown = boxText(cookedOf(meal));
  const box = h('input', { type: 'text', id, inputmode: 'decimal', autocomplete: 'off', value: shown, placeholder: 'Match an ingredient first',
    'aria-describedby': id + '-tag ' + id + '-help' });
  const tag = h('span', { class: 'cooked-tag', id: id + '-tag' });
  const reset = h('button', { class: 'link-btn', type: 'button', 'aria-label': 'Reset cooked weight to the estimate' }, 'Reset');
  const volume = h('p', { class: 'sub' });
  const save = h('button', { class: 'btn primary', type: 'button' }, 'Save Serving Size');
  const weighBtn = h('button', { class: 'link-btn', type: 'button', 'aria-expanded': 'false', 'aria-controls': id + '-weigh' }, 'Weigh It');
  const full = field('Full pot (g)', { inputmode: 'decimal', autocomplete: 'off' });
  const empty = field('Empty pot (g)', { inputmode: 'decimal', autocomplete: 'off' });
  const useWeight = h('button', { class: 'btn', type: 'button' }, 'Use This Weight');
  const weighStatus = h('div', { 'aria-live': 'polite' });
  const weigh = h('div', { class: 'weigh-box', id: id + '-weigh', hidden: '' },
    h('p', { class: 'sub' }, 'Weigh the pot with the food in it, then empty. The empty pot weight is remembered for next time.'),
    h('div', { class: 'grid2' }, full, empty), weighStatus, h('div', { class: 'row wrap' }, useWeight));
  let current = meal;

  function update(m) {
    current = m;
    const c = cookedOf(m);
    const fresh = boxText(c);
    if (box.value.trim() === shown.trim() || !box.value.trim()) box.value = fresh;  // never over what the user is typing
    shown = fresh;
    tag.textContent = cookedTag(m);
    tag.classList.toggle('cooked-set', !!c.set);
    tag.hidden = !tag.textContent;
    reset.hidden = !c.set;
    const vol = m.yield && !c.set ? yieldText(m.yield) : '';
    volume.textContent = vol ? 'Also logs by volume, ' + vol + ' in all.' : '';
    volume.hidden = !vol;
  }
  async function send(body, done) {
    save.disabled = true;
    try {
      current = await api.patchMeal(current.id, body);
      box.value = '';  // the saved number (or the estimate after a reset) fills the box again
      update(current);
      show(status, null);
      toast(done);
      if (o.onSaved) o.onSaved(current);
      return true;
    } catch (e) { show(status, message(e.message, 'error')); return false; } finally { save.disabled = false; }
  }
  save.addEventListener('click', () => {
    const s = servingsMemo.read(servings.input.value);
    const n = typeof s === 'number' ? s : Number(String(s).trim());
    if (!(n > 0) || n > 1000) { show(status, message('Servings must be a number above zero.', 'error')); return; }
    const y = cookedYield(box.value, shown);
    if (y.error) { show(status, message(y.error, 'error')); return; }
    const body = { servings: n };
    if (!y.same && (y.yield || cookedOf(current).set)) body.yield = y.yield;  // a blank box only clears the user's own number
    send(body, 'Serving size saved.');
  });
  reset.addEventListener('click', () => send({ yield: null }, 'Cooked weight is the estimate again.'));
  weighBtn.addEventListener('click', async () => {
    const open = weigh.hidden;
    weigh.hidden = !open;
    weighBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
    if (!open) return;
    full.input.focus();
    if (!empty.input.value) {
      try {
        const st = await api.settings();
        if (st.container_g != null && !empty.input.value) empty.input.value = fmtAmount(st.container_g);
      } catch (e) { /* the box stays empty */ }
    }
  });
  useWeight.addEventListener('click', async () => {
    const r = weighResult(full.input.value, empty.input.value);
    if (r.error) { show(weighStatus, message(r.error, 'error')); return; }
    show(weighStatus, null);
    useWeight.disabled = true;
    const ok = await send({ yield: { amount: r.grams, unit: 'g' } }, 'Cooked weight set to ' + qtyText(r.grams, 'g') + ' g.');
    useWeight.disabled = false;
    if (!ok) return;
    api.saveSettings({ container_g: r.empty }).catch(() => {});  // the empty pot for next time; never blocks the weight
    full.input.value = '';
    weigh.hidden = true;
    weighBtn.setAttribute('aria-expanded', 'false');
  });
  update(meal);
  const el = h('div', { class: 'serving-size' },
    servings,
    h('div', { class: 'field' }, h('label', { for: id }, 'Cooked Weight'),
      h('div', { class: 'row cooked-row' }, box, h('span', { class: 'unit' }, 'g'), tag, reset)),
    h('p', { class: 'sub', id: id + '-help' }, 'What the whole recipe weighs once cooked, so you can log it in grams. Type your own or weigh it, both optional.'),
    volume,
    h('div', { class: 'row wrap' }, weighBtn),
    weigh,
    o.status ? null : status,
    save);
  return { el, update };
}
