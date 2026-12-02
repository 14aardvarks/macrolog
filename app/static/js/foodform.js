import { api } from './api.js';
import { h, field, message, show, select, sourceLine, kcalCue, stickyActions } from './dom.js';
import { refreshControl } from './refresh.js';
import { photoSection } from './photo.js';
import { foodUndo } from './saved.js';
import { logFood } from './quicklog.js';
import { deletedFoodText } from './trash.js';
import { sentence, canLookUp, aiMicrosText, parseDecimal, fmtAmount, MEALS, MEAL_LABELS, guessMeal, MICROS } from './util.js';

const NUM = [
  ['serving_amount', 'Serving amount', true, 'e.g. 2'],
  ['kcal', 'Calories per serving', false, 'Blank estimates from macros'],  // blank: the server estimates it from the macros
  ['carbs', 'Carbs g', true, ''],  // required only while Calories is blank (v96): with Calories, a blank macro counts as 0
  ['protein', 'Protein g', true, ''],
  ['fat', 'Fat g', true, ''],
  ['fiber', 'Fiber g (optional)', false, ''],
  ['serving_g', 'Serving weight in g (optional)', false, ''],
  ['serving_ml', 'Serving volume in ml (optional)', false, ''],
  // Optional micronutrients in the collapsed More Nutrients section. Empty means unknown, never 0.
  ...MICROS.filter((m) => m.key !== 'fiber').map((m) => [m.key, m.label + ' ' + m.unit, false, '']),
];
const MORE = MICROS.filter((m) => m.key !== 'fiber').map((m) => m.key);
const MACRO3 = ['carbs', 'protein', 'fat'];

// Editable food form for manual entry and for Claude drafts.
// opts: { draft?, warnings?, barcode? }  ctx: { go, back }
export function renderFoodForm(root, opts, ctx) {
  const edit = opts.edit || null;  // an existing custom food from Saved
  const draft = edit || opts.draft || {};
  const locked = !!(edit && edit.in_use);  // used in a log or recipe: only the name and brand may change
  const fromAi = !edit && draft.source === 'ai';
  const described = fromAi && !!opts.described;  // a Claude estimate from a text description, not a label photo
  // Enter Manually (v96, logging audit P10) is short: Name, Calories, Carbs, Protein and Fat, with one serving by default and the rest
  // (serving, label text, brand, fiber, weight, volume, barcode, More Nutrients) under one closed More Details. Name and Calories
  // are enough. Edit Food and Claude drafts keep every box in view, since their values are there to be checked.
  const short = !edit && !fromAi;
  const f = {};
  const val = (k) => (draft[k] == null ? (short && k === 'serving_amount' ? '1' : short && k === 'serving_unit' ? 'serving' : '')
    : typeof draft[k] === 'number' ? fmtAmount(draft[k]) : String(draft[k]));
  f.name = field('Name', { value: val('name'), autocomplete: 'off' });
  f.brand = field('Brand (optional)', { value: val('brand'), autocomplete: 'off' });
  f.serving_unit = field('Serving unit (g, ml, tbsp, cup, slice, count...)', { value: val('serving_unit'), autocapitalize: 'none', autocomplete: 'off' });
  f.label_text = field('Label serving text (optional)', { value: val('label_text'), autocomplete: 'off' });
  f.barcode = field('Barcode (optional)', { value: opts.barcode || draft.barcode || '', inputmode: 'numeric' });
  NUM.forEach(([k, label, , ph]) => { f[k] = field(label, { value: val(k), inputmode: 'decimal', placeholder: short && MACRO3.includes(k) ? '0' : ph, autocomplete: 'off', disabled: locked }); });
  if (locked) f.serving_unit.input.disabled = true;
  const kcalNote = h('p', { class: 'sub kcal-note' }, kcalCue(draft));  // cleared as soon as the calories are edited
  f.kcal.input.addEventListener('input', () => kcalNote.replaceChildren());

  const mealOpts = [{ value: 'none', label: MEAL_LABELS.none }, ...MEALS.map((m) => ({ value: m, label: MEAL_LABELS[m] }))];
  const mealSel = select(mealOpts, (ctx.settings && ctx.settings.default_meal) || guessMeal(new Date().getHours()), { 'aria-label': 'Meal' });
  const status = h('div', { 'aria-live': 'polite' });
  // A new food from Claude (v95) saves and logs one label serving in one tap: Save and Log, then Today with Undo. Save and Choose
  // Amount saves and opens the picker as before. While a recipe borrows the finder there is only Save and Continue (to the picker).
  const forRecipe = !!(ctx.recipe && (ctx.recipe.adding || ctx.recipe.picking != null));
  const logNow = !edit && !forRecipe;
  let mode = 'log';
  const saveBtn = h('button', { class: 'btn primary', type: 'submit', onclick: () => { mode = 'log'; } },
    edit ? 'Save Changes' : logNow ? 'Save and Log' : 'Save and Continue');
  const pickBtn = logNow ? h('button', { class: 'btn ghost save-pick', type: 'submit', onclick: () => { mode = 'pick'; } }, 'Save and Choose Amount') : null;
  const warns = (opts.warnings || []).map((w) => h('li', null, sentence(w)));

  const form = h('form', { class: 'screen', novalidate: '', onsubmit: submit },
    h('div', { class: 'bar' }, h('button', { class: 'btn ghost', type: 'button', onclick: ctx.back }, 'Back')),
    h('h1', null, edit ? 'Edit Food' : described ? 'Check What Claude Estimated' : fromAi ? 'Check What Claude Read' : 'Enter Food Manually'),
    edit || fromAi ? sourceLine(draft.source) : null,
    h('p', { class: 'sub' }, locked ? 'This food is in your log or a recipe, so only the name, brand and label text can change.' : described ? 'Fix anything that looks wrong and fill any empty boxes. Values are for one serving as described.'
      : fromAi ? 'Fix anything that looks wrong and fill any empty boxes. Values are per label serving.'
      : 'Name and calories are enough. Values are for one serving.'),
    warns.length ? h('ul', { class: 'warnings', role: 'alert' }, warns) : null,
    edit ? photoSection(edit, 'food', true) : null,
    short ? [f.name, f.kcal, kcalNote, h('div', { class: 'grid3' }, f.carbs, f.protein, f.fat),
      h('details', { class: 'more more-details', open: !!opts.barcode }, h('summary', null, 'More Details'), details())]
      : [f.name, f.brand, h('div', { class: 'grid2' }, f.serving_amount, f.serving_unit), f.label_text, f.kcal, kcalNote,
        h('div', { class: 'grid3' }, f.carbs, f.protein, f.fat), f.fiber, h('div', { class: 'grid2' }, f.serving_g, f.serving_ml), moreNutrients(), f.barcode],
    edit ? (canLookUp(edit) ? refreshControl(edit, fillBlanks).el
      : h('p', { class: 'sub' }, 'Nothing to look up. Add a barcode to fill blank nutrients from Open Food Facts or USDA.')) : null,
    // Save and Log sits in the sticky footer with the Meal, like the picker's Log (v95), so it never needs a scroll.
    logNow ? null : edit ? null : h('label', { class: 'field' }, h('span', null, 'Meal when you log it'), mealSel),
    logNow ? pickBtn : null,
    logNow ? stickyActions(status, mealSel, saveBtn) : [status, saveBtn],
    edit ? h('button', { class: 'btn danger', type: 'button', onclick: remove }, 'Delete Food') : null);
  root.appendChild(form);
  if (!short) markEmpty();  // the short form marks empty boxes only after a try, so a new form never opens red
  if (short) root.addEventListener('mounted', () => setTimeout(() => f.name.input.focus(), 0));

  // The short form's closed section: the serving (1 serving unless changed), label text, brand, fiber, weight, volume, barcode.
  function details() {
    return [h('div', { class: 'grid2' }, f.serving_amount, f.serving_unit), f.label_text, f.brand, f.fiber,
      h('div', { class: 'grid2' }, f.serving_g, f.serving_ml), f.barcode, moreNutrients()];
  }
  function moreNutrients() {
    return h('details', { class: 'more', open: MORE.some((k) => draft[k] != null) },
      h('summary', null, 'More Nutrients'),
      h('p', { class: 'sub' }, 'Optional. Leave a box empty when the label does not show it.'),
      edit && aiMicrosText(edit) ? h('p', { class: 'sub' }, aiMicrosText(edit)) : null,
      h('div', { class: 'grid2' }, MORE.map((k) => f[k])));
  }
  // Required: name, serving unit, and the three macros only while Calories is blank (they estimate it).
  function markEmpty() {
    const needMacros = f.kcal.input.value.trim() === '';
    for (const k of ['name', 'serving_unit', ...NUM.filter((n) => n[2] && (needMacros || !MACRO3.includes(n[0]))).map((n) => n[0])]) {
      f[k].input.setAttribute('aria-invalid', f[k].input.value.trim() === '' ? 'true' : 'false');
    }
    if (!needMacros) MACRO3.forEach((k) => f[k].input.setAttribute('aria-invalid', 'false'));
  }
  // After Refresh Nutrients: put the new values into boxes that are still empty and open More Nutrients.
  function fillBlanks() {
    for (const k of ['fiber', ...MORE]) {
      if (edit[k] != null && f[k].input.value.trim() === '') f[k].input.value = fmtAmount(edit[k]);
    }
    if (MORE.some((k) => edit[k] != null)) form.querySelector('details.more').open = true;
  }
  async function remove() {  // at once, with Undo on the shared toast (v86)
    try {
      const r = await api.deleteFood(edit.id);
      await ctx.back();
      foodUndo(deletedFoodText(edit.name), edit.name, r, () => ctx.repaint());
    } catch (err) { show(status, message(err.message, 'error')); }
  }
  function num(k) { const t = f[k].input.value.trim(); return t === '' ? null : parseDecimal(t); }

  async function submit(e) {
    e.preventDefault();
    markEmpty();
    const out = { source: fromAi ? 'ai' : 'custom', name: f.name.input.value.trim(), brand: f.brand.input.value.trim() || null,
      serving_unit: f.serving_unit.input.value.trim(), label_text: f.label_text.input.value.trim(),
      barcode: f.barcode.input.value.replace(/\D/g, '') || null };
    const bad = [];
    if (!out.name) bad.push('name');
    if (!out.serving_unit) bad.push('serving unit');
    const needMacros = f.kcal.input.value.trim() === '';  // with Calories, a blank macro is sent blank and stored as 0 (v96)
    for (const [k, label, required] of NUM) {
      out[k] = num(k);
      const raw = f[k].input.value.trim();
      const must = required && (needMacros || !MACRO3.includes(k));
      if ((must && out[k] == null) || (raw !== '' && (out[k] == null || out[k] < 0))) bad.push(label.replace(' (optional)', ''));
    }
    // Nothing for the calories at all: ask for Calories, the one box that is enough, rather than the three macros.
    if (needMacros && MACRO3.every((k) => f[k].input.value.trim() === '')) bad.splice(0, bad.length, ...bad.filter((b) => !/^(Carbs|Protein|Fat) g$/.test(b)), 'Calories per serving');
    if (out.serving_amount != null && out.serving_amount <= 0) bad.push('Serving amount');
    if (bad.length) { show(status, message('Check ' + bad.join(', ') + '.', 'error')); return; }
    // A Claude draft saves with one tap (v89): Save and Continue is the check. The Claude badge and Estimate tag mark the food.
    saveBtn.disabled = true;
    if (pickBtn) pickBtn.disabled = true;
    try {
      if (edit) {
        await api.patchFood(edit.id, locked ? { name: out.name, brand: out.brand, barcode: out.barcode, label_text: out.label_text } : out);
        ctx.back();
        return;
      }
      const food = await api.createFood(out);
      const meal = mealSel.value === 'none' ? null : mealSel.value;
      if (logNow && mode === 'log') {  // one label serving (the server's choice for a food never logged), then Today with Undo
        let first = true;
        try {
          await logFood(food, null, null, meal, () => { if (first) { first = false; return ctx.go('today', {}, true); } return ctx.repaint(); });
        } catch (e) { ctx.go('picker', { foodId: food.id, meal }); }  // saved but not logged: the picker logs it
        return;
      }
      ctx.go('picker', { foodId: food.id, meal });
    } catch (err) {
      saveBtn.disabled = false;
      if (pickBtn) pickBtn.disabled = false;
      show(status, message(err.message, 'error'));
    }
  }
}
