// The Settings tab (v101). Four controls in view (Calories, Carbs %, Protein %, Full Claude Use), then one Advanced fold with
// everything else, then Open Admin (administrators) and Sign Out. Every control saves on its own: selects and switches at once,
// typed boxes after a pause or when left (dom.js autoSave). There are no Save buttons; done notices use the shared toast.
import { api } from './api.js';
import { toast } from './toast.js';
import { h, select, field, message, show, autoSave } from './dom.js';
import { MEALS, MEAL_LABELS, setAmountFormat, fmtAmount, fmtNum, aiFeatureOff, searchSources, goalsBody, fatPct, parseDecimal } from './util.js';
import { displaySwitches, microChips, searchSourceField, refreshModeField, microTargets } from './micros.js';
import { renderClaudeSection, renderSignIn, renderFullClaude } from './claudekey.js';
import { refreshLoggedControl } from './refresh.js';
import { renderGuide } from './guide-view.js';

const saved = () => toast('Saved.');

// Calories, Carbs % and Protein % with Fat % worked out from them. Saves PUT /api/goals once all three are valid.
function goalsBlock(g) {
  const status = h('div', { 'aria-live': 'polite' });
  const kcal = field('Calories per Day', { inputmode: 'decimal', value: fmtAmount(g.kcal), autocomplete: 'off' });
  const carb = field('Carbs %', { inputmode: 'decimal', value: fmtAmount(g.carb_pct), autocomplete: 'off' });
  const protein = field('Protein %', { inputmode: 'decimal', value: fmtAmount(g.protein_pct), autocomplete: 'off' });
  const fat = h('output', { class: 'calc', id: 'fat-pct', 'aria-live': 'polite' });
  const paintFat = () => {
    const c = parseDecimal(carb.input.value);
    const p = parseDecimal(protein.input.value);
    fat.textContent = c == null || p == null ? '-' : fmtNum(fatPct(c, p), 2);
  };
  const boxes = { kcal, carb, protein };
  const run = async () => {
    const r = goalsBody(kcal.input.value, carb.input.value, protein.input.value);
    Object.keys(boxes).forEach((k) => boxes[k].input.setAttribute('aria-invalid', r.error && r.field === k ? 'true' : 'false'));
    if (r.error) { show(status, message(r.error, 'error')); return false; }
    try { await api.saveGoals(r.body); show(status, null); saved(); return true; } catch (err) { show(status, message(err.message, 'error')); return false; }
  };
  [kcal, carb, protein].forEach((f) => autoSave(f.input, run));
  [carb, protein].forEach((f) => f.input.addEventListener('input', paintFat));
  paintFat();
  return h('form', { class: 'goals', onsubmit: (e) => { e.preventDefault(); run(); } }, kcal,
    h('div', { class: 'grid3' }, carb, protein,
      h('div', { class: 'field' }, h('span', null, 'Fat %'), h('div', { class: 'calc-box' }, fat))),
    h('p', { class: 'sub' }, 'Fat is what carbs and protein leave of 100%.'), status);
}

// Start Screen, Default Meal, Show Amounts As and Default Search Source.
function loggingBlock(s, ai, disp, ctx) {
  const status = h('div', { 'aria-live': 'polite' });
  const put = async (patch) => {
    try { await ctx.saveSettings(patch); show(status, null); saved(); } catch (err) { show(status, message(err.message, 'error')); throw err; }
  };
  const starts = [['today', 'Today'], ['scan', 'Scan'], ['search', 'Search'], ['ai', 'Ask Claude']]
    .filter((x) => x[0] !== 'ai' || s.start_screen === 'ai' || !aiFeatureOff(ai, 'label'));  // label reading turned off by the administrator
  const startSel = select(starts.map((x) => ({ value: x[0], label: x[1] })), s.start_screen, { 'aria-label': 'Start Screen' });
  const mealSel = select([{ value: 'none', label: 'Guess From the Time' }, ...MEALS.map((m) => ({ value: m, label: MEAL_LABELS[m] }))],
    s.default_meal || 'none', { 'aria-label': 'Default Meal' });
  const fmtSel = select([{ value: 'fraction', label: 'Fractions (1/2)' }, { value: 'decimal', label: 'Decimals (0.5)' }],
    s.amount_format === 'decimal' ? 'decimal' : 'fraction', { 'aria-label': 'Show Amounts As', 'aria-describedby': 'amount-format-help' });
  const keep = (sel, key, map) => {
    let was = sel.value;
    sel.addEventListener('change', async () => {
      try { await put({ [key]: map ? map(sel.value) : sel.value }); was = sel.value; } catch (e) { sel.value = was; }
    });
  };
  keep(startSel, 'start_screen');
  keep(mealSel, 'default_meal', (v) => (v === 'none' ? null : v));
  keep(fmtSel, 'amount_format');
  fmtSel.addEventListener('change', () => setAmountFormat(fmtSel.value));
  return h('div', { class: 'adv-group' }, h('h2', null, 'Logging'),
    h('label', { class: 'field' }, h('span', null, 'Start Screen'), startSel),
    h('label', { class: 'field' }, h('span', null, 'Default Meal'), mealSel),
    h('label', { class: 'field' }, h('span', null, 'Show Amounts As'), fmtSel),
    h('p', { class: 'sub', id: 'amount-format-help' }, 'Fractions apply to servings, cups, spoons and counts. Grams, millilitres, ounces and pounds always show decimals.'),
    searchSourceField(disp, searchSources(ai), ctx.saveDisplayToast), status);
}

export async function renderSettings(root, ctx) {
  const [s, g, ai, me, cfg, mg, disp] = await Promise.all([api.settings(), api.goals(), api.aiStatus().catch(() => null), api.me(),
    api.authConfig().catch(() => null), api.microGoals(), api.display()]);
  ctx.setDisplay(disp);
  const dispStatus = h('div', { 'aria-live': 'polite' });
  const saveDisplay = async (patch) => {
    try { const d = await ctx.saveDisplay(patch); show(dispStatus, null); saved(); return d; } catch (err) { show(dispStatus, message(err.message, 'error')); throw err; }
  };
  const sctx = { ...ctx, saveDisplayToast: saveDisplay };
  const refreshField = refreshModeField(disp, saveDisplay, { full: () => ctx.settings.full_claude === true, status: ai });
  const microStatus = h('div', { 'aria-live': 'polite' });
  const advanced = h('details', { class: 'advanced', open: ctx.advancedOpen() || null, ontoggle: (e) => ctx.advancedOpen(e.currentTarget.open) },
    h('summary', null, 'Advanced'),
    h('div', { class: 'adv-body' },
      loggingBlock(s, ai, disp, sctx),
      h('div', { class: 'adv-group' }, h('h2', null, 'Nutrients'),
        microTargets(mg.micros, async (targets) => { await api.saveMicroGoals(targets); saved(); }, microStatus), microStatus,
        microChips(disp, saveDisplay),
        refreshLoggedControl({ scope: 'all', label: 'Refresh All Logged Foods', load: (claude) => api.missingNutrients(null, claude) }).el),
      h('div', { class: 'adv-group' }, h('h2', null, 'Today'), displaySwitches(disp, saveDisplay), dispStatus),
      h('div', { class: 'adv-group' }, h('h2', null, 'Claude Key'),
        ai ? renderClaudeSection(ai, me.use_global_ai) : h('p', { class: 'sub' }, 'Claude status is not available.'), refreshField),
      h('div', { class: 'adv-group' }, renderSignIn(cfg, me), renderGuide())));
  root.appendChild(h('section', { class: 'screen settings' }, h('h1', null, 'Settings'),
    goalsBlock(g),
    renderFullClaude(s, ai, async (on) => { await ctx.saveSettings({ full_claude: on }); refreshField.repaint(); }),
    advanced,
    h('div', { class: 'settings-end' },
      me.is_admin ? h('button', { class: 'btn', type: 'button', onclick: () => ctx.go('admin') }, 'Open Admin') : null,
      h('button', { class: 'btn', type: 'button', onclick: ctx.signOut }, 'Sign Out'))));
}
