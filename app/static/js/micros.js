import { h, field, select, switchRow, autoSave, message, show } from './dom.js';
import { SEARCH_SOURCES, searchSource, MICROS, shownMicros, microValue, microText, microNote, barWidth, barState, toggleMicro, fmtAmount, microBox } from './util.js';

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

// ---------- Settings, Advanced (v102, v103): each control saves on its own, with the shared toast ----------

// The three Today switches (v103: Macro Balance Bar on Foods and Table View on Today are gone; the bar always shows and the Show as
// Table link on Today is the view choice). save(patch) stores them and resolves the new display settings.
export const TODAY_SWITCHES = [['show_macros', 'Macro Nutrients Bars'], ['show_micros', 'Micro Nutrients Section'], ['show_split', 'Calorie Split Chart']];
export function displaySwitches(display, save) {
  return TODAY_SWITCHES.map(([k, label]) => switchRow('disp-' + k, label, display[k] !== false, (on) => save({ [k]: on })));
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

// Nutrients (v103): one box per nutrient, the target, which also says whether it shows. A blank box hides that nutrient on Today, the
// table and the picker (display.micros_shown); a number above zero saves the target and shows it. list: /api/goals/micros micros.
// saveTarget(targets) and saveShown(keys) resolve; display: the display settings (micros_shown). Errors go in status.
export function microTargets(list, display, saveTarget, saveShown, status) {
  let shown = (display.micros_shown || []).slice();
  const fields = list.map((m) => {
    const on = shown.includes(m.key);
    const f = field(m.label + ' ' + m.unit + (m.kind === 'limit' ? ' (limit)' : ' (goal)'),
      { inputmode: 'decimal', value: on ? fmtAmount(m.target) : '', placeholder: 'Hidden', autocomplete: 'off' });
    autoSave(f.input, async (text) => {
      const r = microBox(text);
      f.input.setAttribute('aria-invalid', r.error ? 'true' : 'false');
      if (r.error) { show(status, message('Enter a ' + m.label.toLowerCase() + ' target above zero, or clear the box to hide it.', 'error')); return false; }
      try {
        if (r.hide) {
          if (shown.includes(m.key)) shown = (await saveShown(toggleMicro(shown, m.key))).micros_shown;
        } else {
          await saveTarget({ [m.key]: r.target });
          if (!shown.includes(m.key)) shown = (await saveShown(toggleMicro(shown, m.key))).micros_shown;
        }
        show(status, null);
        return true;
      } catch (err) { show(status, message(err.message, 'error')); return false; }
    });
    return f;
  });
  return h('div', null, h('p', { class: 'sub' }, 'Goals are amounts to reach. Limits are amounts to stay under. Clear a box to hide that nutrient.'),
    h('div', { class: 'grid3 micro-targets' }, fields));
}
