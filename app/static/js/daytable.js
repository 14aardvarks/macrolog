import { h, sourceBadge, kcalCue } from './dom.js';
import { buildTable, columnHeader, VIEWS, viewSwitchText } from './tablemodel.js';
import { isRecipeLog, entryAmountText } from './recipeimport.js';
import { entryKey } from './util.js';

// One quiet link under the day's entries (v94, was two chips above them): "Show as Table" or "Show as List". onPick(view) runs
// after a tap; the link then names the other view.
export function viewSwitch(current, onPick) {
  const other = (v) => VIEWS.find((x) => x !== v);
  return h('button', { class: 'link-btn view-switch', type: 'button', onclick: () => onPick(other(current)) }, viewSwitchText(current));
}

// The day's entries as a table. opts: { display, onOpen(entry), onDelete(entry) }. The Food column stays pinned when it scrolls.
export function dayTable(entries, opts) {
  const t = buildTable(entries, opts.display);
  const head = h('tr', null, h('th', { scope: 'col', class: 'food-col' }, 'Food'), h('th', { scope: 'col', class: 'amt-col' }, 'Amount'),
    t.cols.map((c) => h('th', { scope: 'col', class: 'num', 'aria-label': columnHeader(c) }, c.label, c.unit ? h('span', { class: 'th-unit' }, ' (' + c.unit.replace(/^\(|\)$/g, '') + ')') : null)), h('th', { scope: 'col', class: 'del-col' }, h('span', { class: 'sr-only' }, 'Remove')));
  const rows = [];
  for (const g of t.groups) {
    rows.push(h('tr', { class: 'meal-row' }, h('th', { scope: 'row', class: 'food-col' }, g.label), h('td', { class: 'amt-col' }, 'Subtotal'),
      g.subtotal.map((s) => h('td', { class: 'num' }, s)), h('td', { class: 'del-col' })));
    g.rows.forEach((r) => {
      const e = r.entry;
      const name = e.brand ? e.name + ' (' + e.brand + ')' : e.name;
      const recipe = isRecipeLog(e);  // a logged recipe is one row with the combined values of its ingredients
      const food = e.food_id == null && !recipe ? h('span', null, name)
        : h('button', { class: 'food-link', type: 'button', onclick: () => opts.onOpen(e) }, name);
      const src = recipe ? h('span', { class: 'src-wrap' }, h('span', { class: 'src src-recipe' }, 'Recipe')) : sourceBadge(e.source, true);
      rows.push(h('tr', null, h('th', { scope: 'row', class: 'food-col' }, food, src || kcalCue(e) ? h('div', { class: 'src-sub' }, src, kcalCue(e)) : null), h('td', { class: 'amt-col' }, entryAmountText(e)),
        r.cells.map((s) => h('td', { class: 'num' }, s)),
        h('td', { class: 'del-col' }, h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Remove ' + e.name, 'data-row': entryKey(e), onclick: () => opts.onDelete(e) }, '×'))));
    });
  }
  rows.push(h('tr', { class: 'total-row' }, h('th', { scope: 'row', class: 'food-col' }, 'Total'), h('td', { class: 'amt-col' }),
    t.totals.map((s) => h('td', { class: 'num' }, s)), h('td', { class: 'del-col' })));
  return h('div', { class: 'table-wrap', tabindex: '0', role: 'region', 'aria-label': 'Entries table' },
    h('table', { class: 'day-table' }, h('thead', null, head), h('tbody', null, rows)));
}
