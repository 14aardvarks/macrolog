import { h, field, select, switchRow, autoSave, message, show } from './dom.js';
import { SEARCH_SOURCES, searchSource, MICROS, shownMicros, microValue, microText, microNote, barWidth, barState, toggleMicro, parseDecimal, fmtAmount, REFRESH_MODES, refreshModeHint, resolveRefreshMode } from './util.js';

let seq = 0;

// A heading with a small arrow button that shows or hides body. onToggle(open) runs after each tap.
export function collapsible(title, open, body, onToggle, tag = 'h2') {
  const id = 'fold-' + (++seq);
  body.id = id;
  body.hidden = !open;
  const btn = h('button', { class: 'fold-btn', type: 'button', 'aria-expanded': open ? 'true' : 'false', 'aria-controls': id, onclick: () => {
    const now = btn.getAttribute('aria-expanded') !== 'true';
    btn.setAttribute('aria-expanded', now ? 'true' : 'false');
    body.hidden = !now;
    if (onToggle) onToggle(now);
  } }, h('span', { class: 'fold-arrow', 'aria-hidden': 'true' }), title);
  return h('div', { class: 'fold' }, h(tag, { class: 'fold-head' }, btn), body);
}

// Today: one bar row per shown nutrient. d is the /api/day payload. Returns null when nothing is shown. extra: a node shown inside the
// open section under the bars (Today's Refresh Nutrients, v94).
export function microSection(d, display, onToggle, extra) {
  const list = shownMicros(display);
  if (!list.length || !d.micros) return null;
  const rows = list.map((meta) => {
    const m = d.micros[meta.key];
    const text = microText(m, meta.unit);
    const note = microNote(m);
    const kind = meta.kind === 'limit' ? 'Limit' : 'Goal';
    // Only limits warn. Reaching or passing a goal (fiber, vitamins) is fine, so goal bars stay the normal color.
    const { level, cue } = meta.kind === 'limit' ? barState(m.total, m.target) : { level: 'ok', cue: '' };
    return h('div', { class: 'bar-row micro-row' },
      h('div', { class: 'bar-head' }, h('span', null, meta.label), h('span', null, cue ? h('span', { class: 'cue ' + level }, cue) : null, text)),
      h('div', { class: 'track thin', role: 'progressbar', 'aria-label': meta.label + ' (' + kind.toLowerCase() + ')', 'aria-valuemin': '0', 'aria-valuemax': '100',
        'aria-valuenow': String(barWidth(m.percent)), 'aria-valuetext': text + (note ? ', ' + note : '') + (cue ? ', ' + cue : '') },
      h('div', { class: 'fill ' + level, style: 'width:' + barWidth(m.percent) + '%' })),
      h('div', { class: 'bar-left' }, kind + (note ? ' · ' + note : '')));
  });
  return collapsible('Micro Nutrients', !!(display && display.micros_open), h('div', { class: 'bars micro-bars' }, rows, extra || null), onToggle);
}

// Picker: small cells for the shown nutrients (fiber already sits with the macros). update(p) fills them from a preview.
export function microGrid(display, onToggle) {
  const list = shownMicros(display).filter((m) => m.key !== 'fiber');
  if (!list.length) return { el: null, update() {} };
  const cells = {};
  const grid = h('div', { class: 'macros micro-cells' }, list.map((m) => {
    cells[m.key] = h('span', { class: 'macro-v' }, '-');
    return h('div', { class: 'macro' }, cells[m.key], h('span', { class: 'macro-l' }, m.label + ' ' + m.unit));
  }));
  return {
    el: collapsible('Micro Nutrients', !!(display && display.micros_open), grid, onToggle, 'h2'),
    update(p) { list.forEach((m) => { cells[m.key].textContent = microValue(p[m.key], m.unit); }); },
  };
}

// ---------- Settings, Advanced (v101): each control saves on its own, with the shared toast ----------

// The Today switches. save(patch) stores them and resolves the new display settings.
export function displaySwitches(display, save) {
  const flags = [['show_macros', 'Macro Nutrients Bars'], ['show_micros', 'Micro Nutrients Section'],
    ['show_split', 'Calorie Split Chart'], ['show_macro_bar', 'Macro Balance Bar on Foods'], ['show_table', 'Table View on Today']];
  return flags.map(([k, label]) => switchRow('disp-' + k, label, display[k] !== false, (on) => save({ [k]: on })));
}

// Which nutrients show (chips). save(patch) resolves the new display settings.
export function microChips(display, save) {
  let shown = display.micros_shown.slice();
  return h('div', null, h('p', { class: 'field-cap' }, 'Micro Nutrients to Show'),
    h('div', { class: 'chips', role: 'group', 'aria-label': 'Micro Nutrients to Show' }, MICROS.map((m) => {
      const chip = h('button', { class: 'chip', type: 'button', 'aria-pressed': shown.includes(m.key) ? 'true' : 'false', onclick: async () => {
        const next = toggleMicro(shown, m.key);
        chip.setAttribute('aria-pressed', next.includes(m.key) ? 'true' : 'false');
        try { shown = (await save({ micros_shown: next })).micros_shown; } catch (e) { chip.setAttribute('aria-pressed', shown.includes(m.key) ? 'true' : 'false'); }
      } }, m.label);
      return chip;
    })));
}

// The Default Search Source select (Add looks there). sources: the choices this server offers (util.js searchSources).
export function searchSourceField(display, sources, save) {
  const list = sources || SEARCH_SOURCES;
  let source = searchSource(display.search_source);
  if (!list.some((s) => s.value === source)) source = 'all';  // Claude typed search turned off by the administrator
  const srcSel = select(list, source, { id: 'disp-source', 'aria-describedby': 'disp-source-help' });
  srcSel.addEventListener('change', async () => {
    const want = srcSel.value;
    try { source = (await save({ search_source: want })).search_source; } catch (e) { srcSel.value = source; }
  });
  return h('div', null, h('label', { class: 'field', for: 'disp-source' }, h('span', null, 'Default Search Source'), srcSel),
    h('p', { class: 'sub', id: 'disp-source-help' }, 'Where the search on Add looks. All Sources by default. With Claude, Add searches All Sources and puts Ask Claude first.'));
}

// The Refresh Nutrients choice. claude: { full(), status }: Full Claude Use now and /api/ai/status (null when unknown).
// The node has repaint() for after Full Claude Use changes.
export function refreshModeField(display, save, claude) {
  let cur = display;
  const fullNow = () => !!(claude && claude.full && claude.full());
  const refSel = select(REFRESH_MODES, resolveRefreshMode(cur.refresh_mode, cur.refresh_mode_set, fullNow(), claude && claude.status).wanted, { id: 'disp-refresh', 'aria-describedby': 'disp-refresh-help disp-refresh-why' });
  const refWhy = h('p', { class: 'sub', id: 'disp-refresh-why', hidden: '' });
  const refHelp = h('p', { class: 'sub', id: 'disp-refresh-help' }, refreshModeHint(fullNow()));
  const paint = () => {
    const m = resolveRefreshMode(cur.refresh_mode, cur.refresh_mode_set, fullNow(), claude && claude.status);
    refSel.value = m.wanted;
    refHelp.textContent = refreshModeHint(fullNow());
    refWhy.textContent = m.reason ? 'Search Then Claude is not available. ' + m.reason : '';
    refWhy.hidden = !m.reason;
  };
  refSel.addEventListener('change', async () => {
    try { cur = await save({ refresh_mode: refSel.value }); } catch (e) { /* the old choice stays */ }
    paint();
  });
  paint();
  const node = h('div', null, h('label', { class: 'field', for: 'disp-refresh' }, h('span', null, 'Refresh Nutrients'), refSel), refWhy, refHelp);
  node.repaint = paint;
  return node;
}

// One box per nutrient. Each saves its own target as it is typed (dom.js autoSave): save(targets) resolves. A box that is not a
// number above zero shows the error in status and saves nothing.
export function microTargets(list, save, status) {
  const fields = list.map((m) => {
    const f = field(m.label + ' ' + m.unit + (m.kind === 'limit' ? ' (limit)' : ' (goal)'), { inputmode: 'decimal', value: fmtAmount(m.target), autocomplete: 'off' });
    autoSave(f.input, async (text) => {
      const v = parseDecimal(text);
      const ok = v > 0 && v <= 100000;
      f.input.setAttribute('aria-invalid', ok ? 'false' : 'true');
      if (!ok) { show(status, message('Enter a ' + m.label.toLowerCase() + ' target above zero.', 'error')); return false; }
      try { await save({ [m.key]: v }); show(status, null); return true; } catch (err) { show(status, message(err.message, 'error')); return false; }
    });
    return f;
  });
  return h('div', null, h('p', { class: 'sub' }, 'Goals are amounts to reach. Limits are amounts to stay under.'),
    h('div', { class: 'grid3 micro-targets' }, fields));
}
