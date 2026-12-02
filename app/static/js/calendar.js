// The calendar (v106): the week strip under the Today heading and the month calendar (#/calendar/YYYY-MM). Both read
// GET /api/days (api.days, cached until the next write) and color a day by the bar rule (util.js dayLevel: green to 75 percent,
// orange above, red above 100), with the number in text too (the calendar cell, every cell's accessible name).
import { api } from './api.js';
import { h, svg, clear, message } from './dom.js';
import {
  localDate, addDays, stripDays, shiftDays, dayLevel, dayCellLabel, weekStart, monthGrid, monthOf, addMonths, monthTitle, monthName,
  weekdayLetter, dayNumber, monthSummary, averageText, loggedDaysText, fmtNum,
} from './util.js';

const lang = () => (typeof navigator !== 'undefined' && navigator.language) || 'en-US';

// A horizontal swipe on el: onSwipe(+1) for a swipe left (later), -1 for a swipe right (earlier). Returns a check that is true
// right after a swipe, so the click that ends it does not also open a day.
function swipe(el, onSwipe) {
  let x0 = null;
  let y0 = 0;
  let swiped = false;
  el.addEventListener('pointerdown', (e) => { x0 = e.clientX; y0 = e.clientY; swiped = false; });
  el.addEventListener('pointerup', (e) => {
    if (x0 == null) return;
    const dx = e.clientX - x0;
    const dy = e.clientY - y0;
    x0 = null;
    if (Math.abs(dx) > 40 && Math.abs(dx) > Math.abs(dy) * 1.5) { swiped = true; onSwipe(dx < 0 ? 1 : -1); }
  });
  el.addEventListener('pointercancel', () => { x0 = null; });
  return () => { const s = swiped; swiped = false; return s; };
}

// The week strip: 7 day buttons (weekday letter, date, a dot by level), the shown day pressed, the real today underlined.
// Tapping a day opens it (onPick). A swipe moves 7 days; Left and Right move one day (past the edges too), Enter opens.
export function weekStrip(viewed, onPick) {
  const today = localDate();
  let days = stripDays(viewed, today);
  let focusDay = viewed;
  const row = h('div', { class: 'week-strip', role: 'group', 'aria-label': 'Days' });
  const wasSwipe = swipe(row, (n) => { days = shiftDays(days, 7 * n); focusDay = null; paint(); });
  let seq = 0;
  function paint(focus) {
    const mine = ++seq;
    const tabDay = days.includes(focusDay) ? focusDay : days.includes(viewed) ? viewed : days[days.length - 1];
    const cells = days.map((d) => {
      const b = h('button', { type: 'button', class: 'day-cell' + (d === viewed ? ' on' : '') + (d === today ? ' is-today' : ''),
        'data-day': d, 'aria-pressed': d === viewed ? 'true' : 'false', 'aria-label': dayCellLabel(d, today, null, 0),
        tabindex: d === tabDay ? '0' : '-1', onclick: () => { if (!wasSwipe() && d !== viewed) onPick(d); } },
      h('span', { class: 'day-w', 'aria-hidden': 'true' }, weekdayLetter(d)), h('span', { class: 'day-n', 'aria-hidden': 'true' }, dayNumber(d)),
      h('span', { class: 'dot', 'aria-hidden': 'true' }));
      if (d === today) b.setAttribute('aria-current', 'date');
      return b;
    });
    clear(row).append(...cells);
    if (focus) { const f = row.querySelector('[data-day="' + focus + '"]'); if (f) f.focus(); }
    api.days(days[0], days[6]).then((r) => {
      if (mine !== seq) return;
      for (const b of row.querySelectorAll('.day-cell')) {
        const d = b.dataset.day;
        const info = r.days[d];
        const lvl = dayLevel(info, r.targets.kcal);
        b.querySelector('.dot').className = 'dot' + (lvl ? ' ' + lvl : '');
        b.setAttribute('aria-label', dayCellLabel(d, today, info, r.targets.kcal));
        b.title = info && info.entries ? fmtNum(info.kcal, 0) + ' kcal' : '';
      }
    }, () => {});
  }
  row.addEventListener('keydown', (e) => {
    const cur = e.target.closest('.day-cell');
    if (!cur || (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight')) return;
    e.preventDefault();
    const next = addDays(cur.dataset.day, e.key === 'ArrowLeft' ? -1 : 1);
    if (!days.includes(next)) days = shiftDays(days, e.key === 'ArrowLeft' ? -1 : 1);
    focusDay = next;
    paint(next);
  });
  paint();
  return row;
}

// The calendar heading icon (after the day name on Today).
export function calendarIcon() {
  return svg('svg', { viewBox: '0 0 24 24', width: '20', height: '20', fill: 'none', stroke: 'currentColor', 'stroke-width': '2',
    'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true', focusable: 'false', class: 'icon' },
  svg('rect', { x: '3', y: '5', width: '18', height: '16', rx: '2' }), svg('path', { d: 'M3 10h18M8 3v4M16 3v4' }));
}

const RING_R = 15;
const RING_C = 2 * Math.PI * RING_R;
function ring() {
  const arc = svg('circle', { class: 'ring-arc', cx: '18', cy: '18', r: String(RING_R), 'stroke-dasharray': '0 ' + RING_C, transform: 'rotate(-90 18 18)' });
  return { el: svg('svg', { class: 'ring', viewBox: '0 0 36 36', width: '36', height: '36', 'aria-hidden': 'true', focusable: 'false' },
    svg('circle', { class: 'ring-track', cx: '18', cy: '18', r: String(RING_R) }), arc), arc };
}

// The month calendar. params.month (YYYY-MM, default this month), params.day (the day Today showed). ctx.pickDay(d) opens Today
// on a day; ctx.go changes month in place (history replace).
export function renderCalendar(root, params, ctx) {
  const today = localDate();
  const month = params.month || monthOf(params.day || today);
  const shown = params.day || null;
  const start = weekStart(lang());
  const dates = monthGrid(month, start);
  const toMonth = (m) => ctx.go('calendar', { ...params, month: m }, true);
  const status = h('div', { class: 'cal-foot', 'aria-live': 'polite' });
  const cells = dates.map((d) => {
    const r = ring();
    const kcal = h('span', { class: 'cal-kcal' });
    const other = monthOf(d) !== month;
    const b = h('button', { type: 'button', class: 'cal-cell' + (other ? ' other' : '') + (d === today ? ' is-today' : '') + (d === shown ? ' on' : ''),
      'data-day': d, 'aria-label': dayCellLabel(d, today, null, 0), onclick: () => { if (!wasSwipe()) ctx.pickDay(d); } },
    h('span', { class: 'cal-ring' }, r.el, h('span', { class: 'cal-n', 'aria-hidden': 'true' }, dayNumber(d))), kcal);
    if (d === today) b.setAttribute('aria-current', 'date');
    return { d, b, r, kcal };
  });
  const heads = dates.slice(0, 7).map((d) => h('span', { class: 'cal-wd', 'aria-hidden': 'true' }, weekdayLetter(d)));
  const grid = h('div', { class: 'cal-grid', role: 'group', 'aria-label': monthTitle(month) }, heads, cells.map((c) => c.b));
  const wasSwipe = swipe(grid, (n) => toMonth(addMonths(month, n)));
  const head = h('div', { class: 'cal-head' },
    h('button', { class: 'icon-btn cal-nav', type: 'button', 'aria-label': 'Previous Month', onclick: () => toMonth(addMonths(month, -1)) }, '‹'),
    h('h1', null, monthTitle(month)),
    monthOf(today) !== month ? h('button', { class: 'link-btn', type: 'button', onclick: () => toMonth(monthOf(today)) }, 'Today') : null,
    h('button', { class: 'icon-btn cal-nav', type: 'button', 'aria-label': 'Next Month', onclick: () => toMonth(addMonths(month, 1)) }, '›'));
  root.appendChild(h('section', { class: 'screen calendar' }, head, grid, status));

  // Rings and calories fill in when the totals arrive (the grid is usable at once). Then the month before is fetched in idle time.
  function load() {
    clear(status);
    api.days(dates[0], dates[dates.length - 1]).then((r) => {
      for (const c of cells) {
        const info = r.days[c.d];
        const lvl = dayLevel(info, r.targets.kcal);
        const pct = info ? Math.min(100, Math.max(0, info.percent.kcal)) : 0;
        c.r.arc.setAttribute('stroke-dasharray', (lvl ? RING_C * pct / 100 : 0) + ' ' + RING_C);
        c.r.arc.setAttribute('class', 'ring-arc' + (lvl ? ' ' + lvl : ''));
        c.kcal.textContent = info && info.entries ? fmtNum(info.kcal, 0) : '';
        c.b.setAttribute('aria-label', dayCellLabel(c.d, today, info, r.targets.kcal));
      }
      const inMonth = Object.keys(r.days).some((d) => monthOf(d) === month);
      const s = monthSummary(r.days, month, today, r.targets);
      clear(status).append(...(s ? [h('p', null, averageText(s)), h('p', null, loggedDaysText(s))]
        : inMonth ? [] : [h('p', { class: 'sub' }, 'Nothing logged in ' + monthName(month) + '.')]));
      const prev = monthGrid(addMonths(month, -1), start);
      const idle = typeof requestIdleCallback === 'function' ? requestIdleCallback : (f) => setTimeout(f, 300);
      idle(() => { api.days(prev[0], prev[prev.length - 1]).catch(() => {}); });
    }, () => {
      clear(status).append(message('Could not load totals.', 'error'), h('button', { class: 'btn', type: 'button', onclick: load }, 'Try Again'));
    });
  }
  load();
}
