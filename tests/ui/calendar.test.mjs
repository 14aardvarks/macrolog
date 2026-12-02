import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  isDate, isMonth, weekStart, monthGrid, addMonths, stripDays, shiftDays, dayLevel, dayCellLabel, monthSummary, averageText, loggedDaysText,
  copyTarget, copiedText, addingToText, quickKcal, quickKcalText, yesterdayTitle,
} from '../../app/static/js/util.js';
import { parseRoute, formatRoute, tabOf } from '../../app/static/js/routes.js';

const js = (f) => readFileSync(new URL('../../app/static/js/' + f, import.meta.url), 'utf8');

test('dates and months are checked for real', () => {
  assert.ok(isDate('2024-02-29') && !isDate('2026-02-29') && !isDate('2026-02-30') && !isDate('2026-13-01') && !isDate('2026-1-01'));
  assert.ok(isMonth('2026-11') && !isMonth('2026-13') && !isMonth('2026-1'));
  assert.equal(addMonths('2026-01', -1), '2025-12');
  assert.equal(addMonths('2026-12', 1), '2027-01');
});

test('the week starts on Sunday or Monday from the browser language', () => {
  for (const l of ['en-US', 'en-CA', 'ja', 'ko-KR', 'zh-TW', 'pt-BR', 'he', 'en', 'es-MX']) assert.equal(weekStart(l), 0, l);
  for (const l of ['en-GB', 'de-DE', 'fr', 'pt-PT', 'zh-CN', 'zh', 'nl-NL', 'es-ES', 'sv']) assert.equal(weekStart(l), 1, l);
  assert.equal(weekStart(''), 0);
});

test('month grids are whole weeks from the week start, 5 or 6 rows', () => {
  const nov = monthGrid('2026-11', 0);  // 1 Nov 2026 is a Sunday
  assert.equal(nov.length, 35);
  assert.equal(nov[0], '2026-11-01');
  assert.equal(nov[34], '2026-12-05');
  const novMon = monthGrid('2026-11', 1);
  assert.equal(novMon[0], '2026-10-26');
  assert.equal(novMon.length, 42);  // a Monday start needs a sixth row for the 30th
  const feb = monthGrid('2024-02', 1);  // leap year, 1 Feb 2024 is a Thursday
  assert.equal(feb[0], '2024-01-29');
  assert.ok(feb.includes('2024-02-29') && feb.length === 35);
  assert.equal(monthGrid('2026-02', 0).length, 28);  // February 2026 starts on a Sunday: exactly four weeks
  // every month starting on every weekday: consecutive days, the 1st in the first row
  for (let m = 1; m <= 12; m++) {
    for (const ws of [0, 1]) {
      const month = '2027-' + String(m).padStart(2, '0');
      const g = monthGrid(month, ws);
      assert.ok(g.indexOf(month + '-01') < 7);
      assert.equal(g.length % 7, 0);
      assert.equal(new Date(g[0] + 'T12:00').getDay(), ws);
    }
  }
});

test('grids and strips step whole days across a DST change', () => {
  const g = monthGrid('2026-03', 0);
  assert.deepEqual(g.slice(7, 10), ['2026-03-08', '2026-03-09', '2026-03-10']);
  assert.deepEqual(shiftDays(['2026-10-31', '2026-11-01'], 1), ['2026-11-01', '2026-11-02']);
});

test('the week strip ends today for the last 7 days, else centers the day shown', () => {
  const t = '2026-12-02';
  const last = ['2026-11-26', '2026-11-27', '2026-11-28', '2026-11-29', '2026-11-30', '2026-12-01', '2026-12-02'];
  assert.deepEqual(stripDays(t, t), last);
  assert.deepEqual(stripDays('2026-11-26', t), last);
  assert.deepEqual(stripDays(null, t), last);
  assert.deepEqual(stripDays('2026-11-25', t), ['2026-11-22', '2026-11-23', '2026-11-24', '2026-11-25', '2026-11-26', '2026-11-27', '2026-11-28']);
  assert.deepEqual(stripDays('2026-12-04', t)[3], '2026-12-04');
  assert.deepEqual(shiftDays(last, -7)[6], '2026-11-25');
});

test('day level and labels follow the bar rule and read the number', () => {
  const t = '2026-12-02';
  assert.equal(dayLevel(null, 2000), null);
  assert.equal(dayLevel({ kcal: 0, entries: 0 }, 2000), null);
  assert.equal(dayLevel({ kcal: 1500, entries: 2 }, 2000), 'ok');
  assert.equal(dayLevel({ kcal: 1501, entries: 2 }, 2000), 'near');
  assert.equal(dayLevel({ kcal: 2001, entries: 2 }, 2000), 'over');
  const lbl = dayCellLabel('2026-11-30', t, { kcal: 1458, entries: 3, percent: { kcal: 73 } }, 2000);
  assert.match(lbl, /1458 of 2000 calories, 73 percent$/);
  assert.match(dayCellLabel('2026-11-30', t, { kcal: 1800, entries: 3, percent: { kcal: 90 } }, 2000), /90 percent, Near Limit$/);
  assert.match(dayCellLabel('2026-11-30', t, { kcal: 2200, entries: 3, percent: { kcal: 110 } }, 2000), /110 percent, Over$/);
  assert.match(dayCellLabel(t, t, null, 2000), /^Today, .*nothing logged$/);
});

test('the month summary counts logged days so far and days within goal', () => {
  const t = { kcal: 2000 };
  const days = { '2026-11-01': { kcal: 1800, protein: 100, carbs: 200, fat: 60, entries: 4 }, '2026-11-02': { kcal: 2400, protein: 140, carbs: 300, fat: 80, entries: 5 },
    '2026-11-20': { kcal: 900, protein: 50, carbs: 100, fat: 30, entries: 1 }, '2026-10-31': { kcal: 5000, entries: 9 } };
  const s = monthSummary(days, '2026-11', '2026-11-10', t);  // the 20th is a plan, not counted yet
  assert.deepEqual({ logged: s.logged, of: s.of, within: s.within }, { logged: 2, of: 10, within: 1 });
  assert.equal(averageText(s), 'Average 2100 kcal, 120 g protein, 250 g carbs, 70 g fat');
  assert.equal(loggedDaysText(s), 'Logged 2 of 10 days. 1 within goal.');
  assert.equal(monthSummary(days, '2026-11', '2026-12-02', t).of, 30);
  assert.equal(monthSummary(days, '2026-11', '2026-10-15', t), null);  // a month still ahead
  assert.equal(monthSummary({}, '2026-11', '2026-12-02', t), null);
});

test('copy goes to Today, or to Tomorrow while Today is shown', () => {
  assert.deepEqual(copyTarget('2026-12-02', '2026-12-02'), { day: '2026-12-03', label: 'Tomorrow' });
  assert.deepEqual(copyTarget('2026-11-30', '2026-12-02'), { day: '2026-12-02', label: 'Today' });
  assert.deepEqual(copyTarget('2026-12-05', '2026-12-02'), { day: '2026-12-02', label: 'Today' });
  assert.equal(copiedText(4, 'Tomorrow'), 'Copied 4 items to Tomorrow.');
  assert.equal(copiedText(1, 'Today'), 'Copied 1 item to Today.');
  assert.equal(addingToText('2026-12-01', '2026-12-02'), 'Adding to Yesterday.');
  assert.equal(yesterdayTitle('lunch', true), 'Day Before, Lunch');
  assert.equal(yesterdayTitle(null, true), 'Day Before, No Meal');
  assert.equal(yesterdayTitle('lunch'), 'Yesterday\'s Lunch');
});

test('a number alone in the search box is Quick Add Calories, a barcode never is', () => {
  for (const [t, n] of [['350', 350], [' 350 kcal', 350], ['350cal', 350], ['99999', 99999], ['12 Cals', 12]]) assert.equal(quickKcal(t), n, t);
  for (const t of ['', '0', '123456', '01234567', '0123456789012', '350 g', 'kcal', '3.5', 'egg 2']) assert.equal(quickKcal(t), null, t);
  assert.equal(quickKcalText(350), 'Log 350 kcal');
});

test('routes: Today on a day and the calendar', () => {
  assert.deepEqual(parseRoute('#/today/2026-11-30'), { name: 'today', params: { date: '2026-11-30' } });
  assert.equal(parseRoute('#/today/2026-02-30'), null);
  assert.deepEqual(parseRoute('#/calendar'), { name: 'calendar', params: {} });
  assert.deepEqual(parseRoute('#/calendar/2026-11'), { name: 'calendar', params: { month: '2026-11' } });
  assert.equal(parseRoute('#/calendar/2026-13'), null);
  assert.equal(formatRoute('today', {}), '#/today');
  assert.equal(formatRoute('today', { date: '2026-11-30' }), '#/today/2026-11-30');
  assert.equal(formatRoute('today', { date: 'nope' }), null);
  assert.equal(formatRoute('calendar', { month: '2026-11', day: '2026-11-30', from: true }), '#/calendar/2026-11');
  assert.equal(formatRoute('calendar', {}), '#/calendar');
  assert.equal(tabOf('calendar'), 'today');
});

test('the app wires the day shown, the strip, copy and quick add', () => {
  const app = js('app.js');
  const api = js('api.js');
  assert.ok(api.includes('const day = () => viewDay();') && api.includes("if (method !== 'GET') daysCache.clear();"));
  assert.ok(app.includes("go(b.dataset.go, b.dataset.go === 'today' ? { date: null } : {}, false)"));  // the Today tab is always today
  assert.ok(app.includes('weekStrip(d.day,') && app.includes("go('calendar', { month: d.day.slice(0, 7)"));
  assert.ok(app.includes("copyBtn('Copy Day to ' + target.label") && app.includes("copyBtn('Copy to ' + target.label"));
  assert.ok(app.includes('AWAY_MS = 60 * 60 * 1000'));
  assert.ok(js('quicklog.js').includes('api.deleteEntries(r.entries, r.groups)'));
  assert.ok(js('sw.js'.replace('sw.js', '../sw.js')).includes("'/js/calendar.js'"));
});
