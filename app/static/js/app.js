import { api, setUnauthorizedHandler, setViewDay, viewDay } from './api.js';
import { toast, settleToast } from './toast.js';
import { h, clear, select, field, message, show, cameraIcon, sourceBadge, kcalCue, checkBlock, stickyActions, ownTag } from './dom.js';
import {
  MEALS, MEAL_LABELS, parseDecimal, amountText, amountMemo, setAmountFormat, unitLabel, fmtNum, fmtAmount, groupByMeal, checkedItems, canSaveRecipe, applyRowPick, draftFits, localDate, progressText, remainingText,
  sentence, matchAmount, linePick, newRecipeDraft, recipeAddRow, recipeSetRow, stepsBack, barWidth, barState, debounce, guessMeal, latestGuard, sortByMeal, pageOf, PAGE_SIZE, emptyText,
  entryKey, todayHold, holdFresh, holdTarget, DEFAULT_DISPLAY, searchAction, searchHint, aiFeature, aiFeatureOff, searchSources, LIVE_MS, liveRemote, askClaudeText,
  ownerText, sortRecipes, goalHintText, addListItems, addRecipes, matchesQuery, yesterdayMeals, yesterdayTitle, plural, sameMealText, logItemsLabel, MAX_AI_TEXT, CLAUDE_CAP_NOTE, FALLBACK_TEXT, FALLBACK_FAILED,
  dayLabel, copyTarget, addingToText, quickKcal, quickKcalText,
} from './util.js';
import { weekStrip, calendarIcon, renderCalendar } from './calendar.js';
import { microSection } from './micros.js';
import { renderSettings } from './settings.js';
import { viewSwitch, dayTable } from './daytable.js';
import { menuButton } from './menu.js';
import { todayView } from './tablemodel.js';
import { renderPicker } from './picker.js';
import { renderScan } from './scan.js';
import { renderAi, labelPhotoButton } from './ai.js';
import { autoClaude } from './notice.js';
import { renderFoodForm } from './foodform.js';
import { splitChart, macroBar } from './chart.js';
import { renderSetup } from './setup.js';
import { renderAdmin } from './admin.js';
import { renderSaved } from './saved.js';
import { renderRecipe } from './recipe.js';
import { renderRecipes, renderRecipeView } from './recipes.js';
import { renderCooking } from './cooking.js';
import { renderImport, renderReview } from './recipeflow.js';
import { recipeSubText, recipeRowSub, notCounted, notCountedText, portionUnits, portionFraction, portionItems, portionNote, portionAmount, logStart, cookedTag,
  isRecipeLog, recipeAmountText, saveRecipeRows, tickedIds } from './recipeimport.js';
import { removedText, backText } from './trash.js';
import { renderRecipeLog } from './recipelog.js';
import { refreshLoggedControl, useSettings } from './refresh.js';
import { startUpdates } from './update.js';
import { loadPhotoConfig, photoThumb, recipeThumb } from './photo.js';
import { showPhotoPrompt } from './photoprompt.js';
import { plusButton, logFood, logRecipe, logGroupAgain, logAll, copyTo, logQuickKcal } from './quicklog.js';
import { tabOf, routeUrl, formatRoute, startRoute } from './routes.js';
import { renderDescribe, renderDescribeResult, describeSwap, describeIcon, clearDescribe } from './describe.js';
import { renderPantry, renderPantrySearch, renderPantryCode, renderPantryManual } from './pantry.js';
import { renderHousehold } from './household.js';
import { renderRecipeNew, renderRecipeFill, quickScanList } from './recipebuild.js';
import { renderRecipeReview } from './recipereview.js';

const main = document.getElementById('main');
const nav = document.getElementById('nav');
const state = { user: null, settings: { start_screen: 'today', default_meal: null, amount_format: 'fraction', full_claude: false }, display: DEFAULT_DISPLAY, cleanup: null, depth: 0, draft: null, recipe: null, addQuery: '', labelFiles: null, aiSt: null, claude: null, fallback: null,
  importInput: null, importDraft: null, importBase: 0, importTarget: null, proposals: {}, marks: {}, matchFocus: null, hold: null };  // Import Recipe and matching on the recipe screen  // addQuery (the last Add search), aiSt (last /api/ai/status) and claude (last Claude estimate) live for the session only
const FINDER = ['add', 'picker', 'scan', 'lookup', 'manual', 'ai'];  // screens New Recipe and the recipe screen's Search Another borrow from Add

// The bottom bar button to mark: params.nav when a screen is opened from another tab, the Recipes tab while a recipe
// borrows the food finder, else the screen's own tab (js/routes.js tabOf).
function navKey(entry) {
  const p = entry.params || {};
  if (p.nav) return p.nav;
  const r = state.recipe;
  if (r && FINDER.includes(entry.name) && (r.adding || r.picking != null)) return r.match && r.match.describe ? 'add' : 'recipes';  // a Describe swap stays on Add
  return tabOf(entry.name);
}

const ctx = {
  go,
  back: () => (state.depth > 0 ? history.back() : go('today', {}, true)),
  get settings() { return state.settings; },
  get user() { return state.user; },
  get display() { return state.display; },
  // Saves display switches (micros_open included) and keeps the new values for every screen.
  async saveDisplay(patch) {
    const before = state.display;
    state.display = { ...before, ...patch };
    try { state.display = await api.saveDisplay(patch); } catch (e) { state.display = before; throw e; }
    return state.display;
  },
  setDisplay(d) { state.display = d; },
  // Settings (v101): saves a part of /api/settings and keeps the answer for every screen. The amount format applies at once.
  async saveSettings(patch) {
    state.settings = { ...state.settings, ...(await api.saveSettings(patch)) };
    setAmountFormat(state.settings.amount_format);
    return state.settings;
  },
  // Whether Settings, Advanced is open: kept for the session (no stored setting). advancedOpen(v) sets it.
  advancedOpen(v) { if (v !== undefined) state.advancedOpen = !!v; return !!state.advancedOpen; },
  signOut: async () => { try { await api.logout(); } catch (e) { /* ignore */ } showLogin(true); },
  lookup: (code) => go('lookup', { code }),
  // Label photos chosen on Add or Not Found wait here for the Claude screen, which sends them at once (v95). Files never go in history.
  readLabel(files, barcode) { state.labelFiles = files; return go('ai', barcode ? { barcode } : {}); },
  takeLabelFiles() { const f = state.labelFiles; state.labelFiles = null; return f; },
  // Recipes tab buttons. Import remembers where it started so Save Recipe and Cancel come back to the Recipes tab.
  newRecipe: (replace) => { state.recipe = newRecipeDraft(); return go('recipe', {}, replace === true); },  // Start From Foods replaces Add Recipe
  // replace: Add Recipe's Read a Whole Recipe takes that screen's place, so Save Recipe and Cancel return to the Recipes tab.
  importRecipe: (replace) => {
    const r = replace === true;
    state.importBase = r ? Math.max(0, state.depth - 1) : state.depth;
    state.importTarget = null;
    return go('import', {}, r);
  },
  // v110: the same import screens, reading ingredients for a recipe that exists (Add Ingredients, Read a Recipe).
  importInto: (mealId) => { state.importBase = state.depth; state.importTarget = mealId; state.importDraft = null; state.importInput = null; return go('import', {}); },
  defaultMeal: () => defaultMeal(),
  // Go back n history steps, then run fn (Describe's Log All leaves its two screens for Today).
  leave: (n, fn) => backThen(n, fn),
  // Describe (v108): Swap opens the food finder for one result row, Add Foods (item null) for a new one at the end; the picked food
  // comes straight back to the same list (describe.js describeSwap).
  swapDescribed(index, item) {
    const label = item ? item.described || item.name : '';
    state.recipe = { match: { describe: true, add: !item, index, label, amount: item ? item.amount : null, unit: item ? item.unit : null,
      line: item ? { amount: item.amount, unit: item.unit } : {} }, name: '', meals: [], rows: [], depth: state.depth, adding: true, picking: null };
    return go('add', item ? { ingredient: true, q: label } : { ingredient: true });
  },
  // The calendar (v106): a tapped day opens Today on it. Opened from the Today heading, the calendar leaves history first, so
  // Back from the day leaves Today instead of returning to the calendar.
  pickDay(d) {
    const st = history.state || {};
    if (st.name === 'calendar' && st.params && st.params.from && state.depth > 0) backThen(1, () => go('today', { date: d }, true));
    else go('today', { date: d }, true);
  },
  // Draws the screen that is showing again from fresh data (after Undo restores a deleted recipe). Today keeps its place.
  repaint: () => {
    if (!history.state || !history.state.name) return go('today', {}, true);
    if (history.state.name === 'today') holdToday(null);
    return render(history.state);
  },
  // The Undo notice after an entry or a recipe log left Today (r: the DELETE answer with its undo token).
  removed: (name, r) => toast(removedText(name), { undo: async () => { await api.undo(r.undo); await ctx.repaint(); return backText(name); } }),
  // Create Recipe screen hooks. The draft is state.recipe.
  get recipe() { return state.recipe; },
  refresh: () => go('recipe', {}, true),
  addIngredient: () => { state.recipe.adding = true; return go('add', { ingredient: true }); },
  adjustIngredient(i) {
    const r = state.recipe.rows[i];
    state.recipe.adding = false;
    state.recipe.picking = i;
    return go('picker', { foodId: r.food_id, adjust: { index: i }, amount: r.amount, unit: r.unit });
  },
  saved() { state.recipe = null; return ctx.back(); },  // back to the Recipes tab, which lists the new recipe
  // Import Recipe (js/recipeflow.js), then matching on the recipe screen (js/ingrows.js).
  flow: {
    get input() { return state.importInput || (state.importInput = { kind: 'text', text: '', note: '' }); },
    get draft() { return state.importDraft; },
    set draft(d) { state.importDraft = d; },
    // Save Recipe: the recipe exists now, so the import screens leave history and the recipe screen opens in their place.
    saved(meal) {
      state.importDraft = null;
      state.importInput = null;
      backThen(state.depth - state.importBase, () => go('recipeview', { mealId: meal.id, saved: true }));
    },
    cancel() { state.importDraft = null; state.importInput = null; backThen(state.depth - state.importBase, () => {}); },
    // v110: the recipe the import adds to (null: the import makes a new recipe), and Add Ingredients done: back to Add Ingredients,
    // then the one line at a time review of what came in.
    get target() { return state.importTarget; },
    added(meal) {
      state.importDraft = null;
      state.importInput = null;
      state.importTarget = null;
      backThen(state.depth - state.importBase, () => go('recipereview', { mealId: meal.id, back: 2 }));
    },
    proposals(id) { return state.proposals[id] || (state.proposals[id] = {}); },
    // Rows accepted this session from an earlier recipe's match, so their collapsed line still says From Previous Recipe.
    marks(id) { return state.marks[id] || (state.marks[id] = {}); },
    // searchSource is what Search looks in: the Default Search Source (no Source select on Add since v93), as all, off or fdc;
    // Claude estimates are not a database source, so ai means all.
    searchSource() { const s = state.display.search_source; return s === 'off' || s === 'fdc' ? s : 'all'; },
    takeFocus() { const f = state.matchFocus; state.matchFocus = null; return f; },
    // Search Another for one ingredient. The finder runs in ingredient mode (search, Scan Barcode, Enter Manually); picking a food
    // skips the amount screen (autoMatch works the amount out from the recipe line, saves the match and returns to the recipe).
    find(meal, item, how) {
      const src = item.src || {};
      // line: what the recipe says ("1 cup"), from which the amount is worked out once a food is picked (autoMatch).
      const line = item.src ? { amount: src.amount, unit: src.unit, pkg: src.pkg_amount ? { amount: src.pkg_amount, unit: src.pkg_unit } : null, name: src.name || '',
        was: src.estimated && src.was_amount ? { amount: src.was_amount, unit: src.was_unit } : null }
        : { amount: item.amount, unit: item.unit };
      state.recipe = { match: { mealId: meal.id, itemId: item.id, amount: item.food ? item.amount : src.amount, unit: item.food ? item.unit : src.unit,
        line, label: src.text || (item.food && item.food.name) || '' }, name: '', meals: [], rows: [], depth: state.depth, adding: true, picking: null };
      state.matchFocus = item.id;
      return how === 'scan' ? go('scan', { autostart: true }) : go('add', { ingredient: true, q: src.name || (item.food && item.food.name) || '' });
    },
  },
  // Recipe row adjust: the picker hands back the chosen amount and unit, then the recipe screen is shown again with its draft.
  async finishAdjust(index, amount, unit, food) {
    const r = state.recipe;
    if (r && r.match) {  // a recipe row: save the match, then go back past the finder to the recipe screen
      await api.matchItem(r.match.mealId, r.match.itemId, { food_id: food.id, amount, unit });
      delete ctx.flow.proposals(r.match.mealId)[r.match.itemId];
      const n = stepsBack(state.depth, r.depth);
      state.recipe = null;
      return history.go(-n);
    }
    if (r && r.picking != null) {  // Create Recipe: a new ingredient comes from the finder, so go back past it to the recipe screen
      r.rows = r.picking >= r.rows.length ? recipeAddRow(r.rows, food, amount, unit) : recipeSetRow(r.rows, r.picking, amount, unit);
      const n = r.adding ? stepsBack(state.depth, r.depth) : 1;
      r.adding = false;
      r.picking = null;
      return history.go(-n);
    }
    if (state.draft) state.draft.rows = applyRowPick(state.draft.rows, index, amount, unit);
    return ctx.back();
  },
};

// ---------- routing ----------

// Every screen gets a hash URL (js/routes.js), or keeps its parent's while it has none, so a reload reopens the screen or its parent.
// fromUrl: the screen was opened from a typed, shared or reloaded URL, so a missing or forbidden item falls back to Today.
function go(name, params, replace, fromUrl) {
  const d = replace ? state.depth : state.depth + 1;
  const entry = { name, params: name === 'today' ? todayParams(params, fromUrl) : params || {}, d };
  if (fromUrl) entry.u = true;
  const url = routeUrl(name, entry.params, location.hash, inRecipeFlow(name, entry.params)) || undefined;  // undefined keeps the URL
  if (replace) history.replaceState(entry, '', url); else history.pushState(entry, '', url);
  state.depth = d;
  return render(entry);
}

// Today's day (v106): params.date null is the real today, undefined keeps the day Today shows (after logging, Back, a repaint),
// unless the screen comes from a URL, where no date means today. The real today's date is never written (#/today).
function todayParams(params, fromUrl) {
  const p = { ...(params || {}) };
  const date = p.date === undefined && !fromUrl ? viewDay() : p.date;
  if (!date || date === localDate()) delete p.date; else p.date = date;
  return p;
}

// The food finder and picker while they serve Create Recipe or a recipe row: no URL of their own, a reload goes to the recipe.
function inRecipeFlow(name, params) {
  const r = state.recipe;
  if (!r) return false;
  if (name === 'picker') return !!(r.adding || r.picking != null);
  return name === 'add' ? !!params.ingredient : false;
}

// Go back n history steps, then run fn once the screen there has started to render.
function backThen(n, fn) {
  if (n <= 0) { fn(); return; }
  const once = () => { window.removeEventListener('popstate', once); setTimeout(fn, 0); };
  window.addEventListener('popstate', once);
  history.go(-n);
}

window.addEventListener('popstate', (e) => {
  if (e.state && e.state.name) {
    state.depth = e.state.d || 0;
    render(e.state);
    return;
  }
  // A hash typed or changed by hand: a new history entry without state. Before sign-in the login screen stays and keeps the URL.
  if (!state.user) return;
  const r = startRoute(location.hash) || { name: 'today', params: {} };
  state.depth += 1;
  go(r.name, r.params, true, true);
});

const guard = latestGuard();

// While a recipe is being built, the ingredient finder (Add with ingredient), lookup, scan, manual and Claude screens lead to the
// picker in "ingredient" mode. Any other screen ends that mode, so a normal Add never hands its pick to a recipe.
function trackRecipeFlow(entry) {
  const r = state.recipe;
  if (!r) return;
  const p = entry.params || (entry.params = {});
  if (entry.name === 'add') r.adding = !!p.ingredient;
  else if (entry.name === 'picker') {
    if (r.adding && !p.adjust && p.entryId == null) {
      p.adjust = { index: r.rows.length };
      r.picking = r.rows.length;
      if (r.match && p.amount == null && r.match.unit) { p.amount = r.match.amount; p.unit = r.match.unit; }  // start from the recipe's own amount
    }
  } else {
    if (!['lookup', 'scan', 'manual', 'ai'].includes(entry.name)) r.adding = false;
    r.picking = null;
  }
}

// Each screen is built in a detached box and swapped in only if no newer render started meanwhile.
async function render(entry) {
  const ticket = guard.next();
  if (state.cleanup) { state.cleanup(); state.cleanup = null; }
  settleToast();  // a change waiting on the toast (a photo removal) is sent when the screen changes
  trackRecipeFlow(entry);
  const screen = SCREENS[entry.name] || SCREENS.today;
  const key = navKey(entry);
  if (entry.name === 'today') setViewDay((entry.params || {}).date || null);
  const hold = entry.name === 'today' && holdFresh(state.hold, viewDay()) ? state.hold : null;  // Today repaints in place, see holdToday
  if (!['picker', 'recipelog'].includes(entry.name)) state.hold = null;  // only a row's own screens hand it back to Today
  nav.hidden = entry.name === 'login';
  nav.querySelectorAll('button').forEach((b) => {
    if (b.dataset.go === key) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
  });
  if (!hold) clear(main);  // a repaint in place keeps the old screen (and its height) until the new one is ready
  const box = h('div', { class: 'view' });
  let cleanup = null;
  try {
    const out = await screen(box, entry.params || {}, ctx);
    if (typeof out === 'function') cleanup = out;
  } catch (e) {
    if (!guard.isLatest(ticket) || e.status === 401) return;
    if (entry.u && (e.status === 403 || e.status === 404)) { go('today', {}, true); return; }  // a URL to something gone or not mine
    box.appendChild(h('section', { class: 'screen' }, message(e.message || 'Something went wrong', 'error'),
      h('button', { class: 'btn', type: 'button', onclick: () => render(entry) }, 'Try Again')));
  }
  if (!guard.isLatest(ticket)) { if (cleanup) cleanup(); return; }
  state.cleanup = cleanup;
  clear(main).appendChild(box);
  document.body.classList.toggle('has-footer', !!box.querySelector('.sticky-actions'));  // the toast sits above a sticky footer
  box.dispatchEvent(new Event('mounted'));
  if (hold) restoreToday(hold);
  else {
    window.scrollTo(0, 0);
    main.focus({ preventScroll: true });
  }
  hideSplash();
}

// Today repaints without jumping: the scroll position is kept and focus lands on the row that took the removed row's place (or on
// the row just edited, or the heading when no rows are left). Real navigation still starts at the top with focus on main.
const rowKeys = () => [...main.querySelectorAll('[data-row]')].map((b) => b.dataset.row);
// Remembers where Today is (scroll and the row e, if any) so the next Today render restores it.
function holdToday(e) {
  const key = e ? entryKey(e) : null;
  state.hold = todayHold(window.scrollY, key, key == null ? 0 : rowKeys().indexOf(key), viewDay());
}
const refreshToday = (e) => { holdToday(e); return go('today', {}, true); };
function restoreToday(hold) {
  window.scrollTo(0, hold.y);
  const btns = [...main.querySelectorAll('[data-row]')];
  const t = holdTarget(hold, btns.map((b) => b.dataset.row));
  let el = null;
  if (t.kind === 'heading') el = main.querySelector('h1');
  else if (t.kind === 'row') {
    el = btns[t.index];
    if (el.dataset.row === hold.key) el = el.closest('li, tr').querySelector('.item-main, .food-link') || el;  // the row just edited: its own button
  }
  if (!el) { main.focus({ preventScroll: true }); return; }
  if (!el.matches('button')) el.setAttribute('tabindex', '-1');
  el.focus({ preventScroll: true });
  const r = el.getBoundingClientRect();
  if (r.top < 0 || r.bottom > window.innerHeight) el.scrollIntoView({ block: 'nearest' });
}

nav.addEventListener('click', (e) => {
  const b = e.target.closest('button[data-go]');
  if (b) { state.hold = null; go(b.dataset.go, b.dataset.go === 'today' ? { date: null } : {}, false); }  // the Today tab is always today
});

// Back after a while (v106): when the page shows again after an hour or more hidden, a past or future day returns to today, and
// Today repaints (a new day may have begun).
const AWAY_MS = 60 * 60 * 1000;
let hiddenAt = 0;
document.addEventListener('visibilitychange', () => {
  if (document.hidden) { hiddenAt = Date.now(); return; }
  const away = hiddenAt && Date.now() - hiddenAt >= AWAY_MS;
  hiddenAt = 0;
  if (!away || !state.user) return;
  const name = history.state && history.state.name;
  setViewDay(null);
  if (name === 'today') go('today', { date: null }, true);
  else if (name === 'add') render(history.state);
});

// The screen URL waiting for sign-in, kept for the tab so single sign-on (which leaves the page) comes back to it too.
const ROUTE_KEY = 'macrolog-route';
const store = () => { try { return window.sessionStorage; } catch (e) { return null; } };

// signOut: Sign Out drops the screen URL, so the next sign-in opens the Start Screen.
function showLogin(signOut) {
  state.user = null;
  clearDescribe();  // a description never carries over to the next person
  state.depth = 0;
  const ss = store();
  if (signOut === true) {
    if (ss) ss.removeItem(ROUTE_KEY);
    history.replaceState({ name: 'login', params: {}, d: 0 }, '', location.pathname + location.search);
  } else {
    if (ss && startRoute(location.hash)) ss.setItem(ROUTE_KEY, location.hash);
    history.replaceState({ name: 'login', params: {}, d: 0 }, '');
  }
  render({ name: 'login', params: {}, d: 0 });
}
setUnauthorizedHandler(showLogin);

function startScreen() {
  const s = state.settings.start_screen;
  if (s === 'scan') return go('scan', { autostart: true }, true);
  if (s === 'search') return go('add', { focus: true }, true);
  if (s === 'ai') return go('ai', {}, true);
  return go('today', {}, true);
}

async function afterLogin() {
  try { state.settings = await api.settings(); } catch (e) { /* keep defaults */ }
  try { state.display = await api.display(); } catch (e) { /* keep defaults */ }
  await loadPhotoConfig(true);
  setAmountFormat(state.settings.amount_format);
  return openUrl();
}

// After sign-in or a reload: the screen in the URL (or the one saved before sign-in), else the Start Screen. An unknown route opens
// Today. A reload keeps the history entry's own params (an amount on the picker) when they still describe the same URL.
function openUrl() {
  const ss = store();
  const saved = ss ? ss.getItem(ROUTE_KEY) : null;
  if (ss) ss.removeItem(ROUTE_KEY);
  const hash = startRoute(location.hash) ? location.hash : saved || location.hash;
  const r = startRoute(hash);
  if (!r) return startScreen();
  if (hash !== location.hash) history.replaceState(history.state, '', hash);
  const hs = history.state;
  const same = hs && hs.name === r.name && hs.params && formatRoute(hs.name, hs.params) === formatRoute(r.name, r.params);
  state.depth = hs && hs.name !== 'login' && hs.d > 0 ? hs.d : 0;  // Back still steps through the entries before the reload
  return go(r.name, same ? { ...hs.params } : r.params, true, true);
}

// ---------- shared bits ----------

function mealSelect(value) {
  const opts = [{ value: 'none', label: MEAL_LABELS.none }, ...MEALS.map((m) => ({ value: m, label: MEAL_LABELS[m] }))];
  return select(opts, value || 'none', { 'aria-label': 'Meal' });
}
const defaultMeal = () => state.settings.default_meal || guessMeal(new Date().getHours());
const unitText = amountText;

// tag: a plain text badge instead of a source (Recipe for a logged recipe). photo: an item with a photo for a small thumbnail,
// or a ready thumbnail node (a recipe's photo or placeholder).
function foodRow(title, sub, onclick, extra, macros, source, tag, photo) {
  const badge = tag ? h('span', { class: 'src-wrap' }, h('span', { class: 'src src-recipe' }, tag)) : sourceBadge(source, true);
  const thumb = photo && photo.nodeType ? photo : photo ? photoThumb(photo, onclick) : null;
  if (thumb && photo.nodeType && onclick) thumb.addEventListener('click', onclick);
  return h('li', { class: thumb ? 'item has-thumb' : 'item' }, thumb,
    h('button', { class: 'item-main', type: 'button', onclick }, h('span', { class: 'item-title' }, title), h('span', { class: 'item-sub' }, sub, badge ? ' ' : null, badge, kcalCue(macros)), macros ? macroBar(macros) : null),
    extra || null);
}

// ---------- login ----------

async function loginScreen(root) {
  nav.hidden = true;
  const cfg = await api.authConfig().catch(() => ({ local: true, oidc: false, oidc_name: '' }));
  if (cfg.needs_setup) {
    renderSetup(root, async (me) => { state.user = me; await afterLogin(); });
    return;
  }
  const user = field('Username', { autocomplete: 'username', autocapitalize: 'none', required: '' });
  const pass = field('Password', { type: 'password', autocomplete: 'current-password', required: '' });
  const status = h('div', { 'aria-live': 'polite' });
  const form = h('form', { onsubmit: async (e) => {
    e.preventDefault();
    show(status, null);
    try {
      state.user = await api.login(user.input.value.trim(), pass.input.value);
      await afterLogin();
    } catch (err) { show(status, message(err.status === 401 ? 'Wrong username or password.' : err.message, 'error')); }
  } }, user, pass, status, h('button', { class: 'btn primary', type: 'submit' }, 'Sign In'));
  root.appendChild(h('section', { class: 'screen login' }, h('h1', null, 'Macrolog'),
    cfg.local ? form : null,
    cfg.oidc ? h('a', { class: 'btn', href: '/auth/oidc/login' }, 'Sign In With ' + (cfg.oidc_name || 'single sign-on')) : null,
    !cfg.local && !cfg.oidc ? message('Sign-in is not configured on this server.', 'error') : null));
}

// ---------- today ----------

// Today (v94, logging audit P8): Scan sits in the header beside the title (the Add button is gone, the tab bar has Add). On a phone
// the order is Calorie Split, the macro bars, Micro Nutrients (Refresh Nutrients inside it), then the meals;
// wide screens keep their columns. Save As Recipe is in a three dot menu on each meal heading, and the List or Table choice is
// one quiet link under the entries (it still saves today_view).
async function todayScreen(root, params) {
  const today = localDate();
  const shown = params.date || today;
  const d = await api.day(shown);
  const suggest = await sameAsYesterday(d);
  const bars = [['kcal', 'Calories', ''], ['carbs', 'Carbs', ' g'], ['protein', 'Protein', ' g'], ['fat', 'Fat', ' g']].map(([k, label, unit]) => {
    const text = progressText(d.totals[k], d.targets[k], d.percent[k], unit);
    const { level, cue } = barState(d.totals[k], d.targets[k]);
    return h('div', { class: 'bar-row' },
      h('div', { class: 'bar-head' }, h('span', null, label), h('span', null, cue ? h('span', { class: 'cue ' + level }, cue) : null, text)),
      h('div', { class: 'track', role: 'progressbar', 'aria-label': label, 'aria-valuemin': '0', 'aria-valuemax': '100',
        'aria-valuenow': String(barWidth(d.percent[k])), 'aria-valuetext': text + (cue ? ', ' + cue : '') },
      h('div', { class: 'fill ' + level, style: 'width:' + barWidth(d.percent[k]) + '%' })),
      h('div', { class: 'bar-left' }, remainingText(d.remaining[k], unit)));
  });
  const status = h('div', { 'aria-live': 'polite' });
  // Copy (v106): one tap copies a meal or the day to Today, or to Tomorrow while Today is shown, with Undo on the toast.
  const target = copyTarget(d.day, today);
  const copyBtn = (text, aria, meal) => {
    const b = h('button', { class: 'link-btn copy-btn', type: 'button', 'aria-label': aria, onclick: async () => {
      b.disabled = true;
      try { await copyTo(d.day, target, meal, () => refreshToday()); } catch (err) { b.disabled = false; show(status, message(err.message, 'error')); }
    } }, text);
    return b;
  };
  const groups = () => groupByMeal(d.entries).map((g) => {
    const wrap = h('div', { class: 'meal-group' });
    const save = saveMealBox(g, status, d.day);
    wrap.append(h('div', { class: 'group-head' }, h('h2', { class: 'group' }, g.label, h('span', null, fmtNum(g.kcal, 0) + ' kcal')),
      copyBtn('Copy to ' + target.label, 'Copy ' + g.label + ' to ' + target.label, g.meal),
      menuButton(wrap, [{ key: 'save', label: 'Save As Recipe' }], 'More for ' + g.label, () => save.ask(), { btnClass: 'row-menu-btn', wrapClass: 'row-menu' })),
    h('ul', { class: 'list' }, g.entries.map((e) => entryRow(e, root))), save.el);
    return wrap;
  });
  const removeEntry = async (e) => {
    try { if (await removeRow(e)) await refreshToday(e); } catch (err) { show(status, message(err.message, 'error')); }
  };
  const openEntry = (e) => openRow(e);
  const disp = state.display;
  const refresh = refreshLoggedControl({ scope: 'day:' + d.day, label: 'Refresh Nutrients', quiet: true,
    load: (claude) => api.missingNutrients(d.day, claude), onFinish: () => refreshToday() }).el;
  const micros = microSection(d, disp, (open) => { ctx.saveDisplay({ micros_open: open }).catch(() => {}); }, refresh);
  const nutrients = disp.show_macros !== false || micros ? h('div', { class: 'nutrients' },
    disp.show_macros !== false ? h('div', { class: 'macro-box' }, h('h2', null, 'Macro Nutrients'), h('div', { class: 'bars' }, bars)) : null, micros) : null;
  const body = h('div', { class: 'entries-body' });
  const grid = h('div', { class: 'two-col today' });
  const canTable = d.entries.length > 0;  // no Table View switch since v103; an old stored false is ignored
  const paint = (view) => {
    grid.classList.toggle('table-mode', view === 'table' && d.entries.length > 0);
    clear(body);
    if (!d.entries.length) body.appendChild(message('Nothing logged yet. Tap Scan, or Add in the tab bar.'));
    if (d.entries.length && view === 'table') body.appendChild(dayTable(d.entries, { display: disp, onOpen: openEntry, onDelete: removeEntry }));
    else groups().forEach((g) => body.appendChild(g));
    if (canTable) body.appendChild(h('div', { class: 'day-links' }, copyBtn('Copy Day to ' + target.label, null, undefined),
      viewSwitch(view, (v) => { paint(v); ctx.saveDisplay({ today_view: v }).catch(() => {}); })));
  };
  const view = todayView(disp);
  paint(view);
  grid.append(h('div', { class: 'col-a' }, disp.show_split !== false ? h('div', { class: 'split-box' }, h('h2', null, 'Calorie Split'), splitChart(d)) : null, nutrients),
    h('div', { class: 'col-b' }, suggest, body, status));
  // Until goals are saved once, the default goal is named with a Change link, so a 3000 kcal default is never silently assumed (v89).
  const goalHint = d.goals_set === false ? h('p', { class: 'sub goal-hint' }, goalHintText(d.targets.kcal),
    h('button', { class: 'link-btn', type: 'button', onclick: () => go('settings') }, 'Change')) : null;
  // The heading names the day shown and opens the month calendar (v106); the week strip under it opens a day in one tap.
  const title = dayLabel(d.day, today);
  const heading = h('h1', null, h('button', { class: 'day-title', type: 'button', 'aria-label': title + ', open calendar',
    onclick: () => go('calendar', { month: d.day.slice(0, 7), day: d.day, from: true }) }, title, calendarIcon()));
  const strip = weekStrip(d.day, (day) => go('today', { date: day }, true));
  root.appendChild(h('section', { class: 'screen wide' }, h('div', { class: 'today-head' }, heading,
    h('button', { class: 'btn primary scan-btn', type: 'button', onclick: () => go('scan', { autostart: true }) }, cameraIcon(), 'Scan')), strip, goalHint, grid));
}

// One tap suggestion on Today (v91, logging audit P6): while the meal of the moment has nothing logged today and yesterday had
// something for it, one line offers "Same breakfast as yesterday?" with Log 3 Items (Log All, then Undo on the toast).
async function sameAsYesterday(d) {
  const meal = defaultMeal();
  if (d.day !== localDate() || d.entries.some((e) => e.meal === meal)) return null;
  let items = [];
  try { items = (await api.quick('yesterday', d.day)).items.filter((it) => it.meal === meal); } catch (e) { return null; }
  if (!items.length) return null;
  const btn = h('button', { class: 'btn primary', type: 'button', onclick: async () => {
    btn.disabled = true;
    try { await logAll(meal, () => refreshToday()); } catch (e) { btn.disabled = false; toast(e.message, { kind: 'error' }); }
  } }, logItemsLabel(items.length));
  return h('div', { class: 'suggest', role: 'group', 'aria-label': sameMealText(meal) }, h('span', null, sameMealText(meal)), btn);
}

// A Today row opens the picker for a food, or the recipe log screen for a logged recipe (one group of ingredient rows).
const openRow = (e) => { holdToday(e); return openRowScreen(e); };
const openRowScreen = (e) => (isRecipeLog(e) ? go('recipelog', { groupId: e.group_id })
  : go('picker', { foodId: e.food_id, entryId: e.id, amount: e.amount, unit: e.unit, meal: e.meal }));
// Removes a food entry or a whole recipe log at once, then offers Undo on the shared toast (no confirm, v86).
async function removeRow(e) {
  const r = isRecipeLog(e) ? await api.deleteGroup(e.group_id) : await api.deleteEntry(e.id);
  ctx.removed(e.name, r);
  return true;
}

function entryRow(e, root) {
  const recipe = isRecipeLog(e);
  const quick = e.food_id == null && e.unit === 'kcal';  // Quick Calories (v106): the amount is the calories, said once
  const sub = quick ? fmtNum(e.kcal, 0) + ' kcal' : (recipe ? recipeAmountText(e.amount, e.unit) : unitText(e.amount, e.unit)) + ' - ' + fmtNum(e.kcal, 0) + ' kcal';
  const title = e.brand ? e.name + ' (' + e.brand + ')' : e.name;
  const open = () => openRow(e);
  const del = h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Remove ' + e.name, 'data-row': entryKey(e), onclick: async () => {
    try { if (await removeRow(e)) await refreshToday(e); } catch (err) { show(root.querySelector('[aria-live]'), message(err.message, 'error')); }
  } }, '×');
  if (recipe) return foodRow(title, sub, open, del, e, null, 'Recipe');
  if (e.food_id == null) return h('li', { class: 'item' }, h('div', { class: 'item-main' }, h('span', { class: 'item-title' }, title), h('span', { class: 'item-sub' }, sub), macroBar(e)), del);
  return foodRow(title, sub, open, del, e, e.source);
}

// Save As Recipe for one meal group, opened from the heading's three dot menu (v94): a checklist of that group's entries, all ticked.
// Returns { el, ask }: el holds the form while it is open and is empty otherwise.
function saveMealBox(g, status, day) {
  const box = h('div', { class: 'save-meal' });
  const reset = () => show(box, null);
  function ask() {
    // A logged recipe is one row here but stands for its ingredient rows, so the new recipe holds ingredients.
    const rows = saveRecipeRows(g.entries).map((r) => ({ r,
      box: h('input', { type: 'checkbox', checked: true, 'aria-label': 'Include ' + r.name }) }));
    const name = field('Recipe name', { autocomplete: 'off', value: g.label });
    const save = h('button', { class: 'btn primary', type: 'submit' }, 'Save');
    const sync = () => { save.disabled = !canSaveRecipe(rows.filter((r) => r.box.checked).length, name.input.value); };
    rows.forEach((r) => r.box.addEventListener('change', sync));
    name.input.addEventListener('input', sync);
    show(box, h('form', { class: 'sheet', onsubmit: async (ev) => {
      ev.preventDefault();
      const ids = tickedIds(rows.map((x) => x.r), rows.map((x) => x.box.checked));
      if (save.disabled) return;
      try {
        const m = await api.mealFromMeal(name.input.value.trim(), g.meal, ids, day);
        toast('Saved recipe "' + m.name + '".');
        reset();
      } catch (err) { show(status, message(err.message, 'error')); }
    } },
    h('ul', { class: 'list' }, rows.map((x) => h('li', { class: 'item meal-item' }, x.box,
      h('span', { class: 'item-title' }, x.r.name), h('span', { class: 'unit' }, x.r.text)))),
    name, h('div', { class: 'row' }, save, h('button', { class: 'btn ghost', type: 'button', onclick: reset }, 'Cancel'))));
    sync();
    name.input.focus();
  }
  reset();
  return { el: box, ask };
}

// ---------- add ----------

const pickerOf = (it, meal) => () => go('picker', { foodId: it.food_id, amount: it.amount, unit: it.unit, meal });
const foodTitle = (f) => (f.brand ? f.name + ' (' + f.brand + ')' : f.name);

// params.ingredient: the finder used by Create Recipe. It shows Favorites and Past Foods only. No list is filtered by meal (v88):
// they are sorted with the meal of the moment first (defaultMeal), and the picker footer sets the meal a food is logged to.
function addScreen(root, params) {
  const ing = !!(params.ingredient && state.recipe);
  const matching = ing && state.recipe.match ? state.recipe.match : null;  // finding a food for one imported ingredient
  let tab = 'favorites';  // the ingredient finder's two tabs; Add itself has one list (v91)
  const listBox = h('div', { 'aria-live': 'polite' });
  const q = h('input', { type: 'search', placeholder: 'Search foods', 'aria-label': 'Search foods', enterkeyhint: 'search', autocomplete: 'off' });
  const tabBar = ing ? h('div', { class: 'tabs', role: 'tablist' }, [['favorites', 'Favorites'], ['recent', 'Past Foods']].map(([k, label]) => h('button', {
    type: 'button', role: 'tab', 'data-tab': k, onclick: () => { tab = k; q.value = ''; liveSearch.cancel(); paintTabs(); } }, label))) : null;
  const unselect = () => { if (tabBar) tabBar.querySelectorAll('button').forEach((b) => b.setAttribute('aria-selected', 'false')); };
  let searchSeq = 0;
  // Where the search box looks (v93): the Default Search Source setting, with no Source select and no Search button on Add. The box
  // searches as you type: your own foods at once, the databases too from LIVE_MIN characters after a LIVE_MS pause, or at once on
  // Enter. Claude is never asked while typing: the Ask Claude row (one tap) shows when the databases find nothing, and first in
  // the list when Claude is the default source. Full Claude Use still asks on its own after an empty database search.
  const claudeFirst = state.display.search_source === 'ai';
  const dbSource = ctx.flow.searchSource();  // all, off or fdc
  let aiOn = null;  // null until /api/ai/status answers
  // Scan Label (v95): one tap opens the camera, the photo goes straight to Claude. Shown while label reading is usable for me.
  const labelBtn = labelPhotoButton('Scan Label', (files) => ctx.readLabel(files), 'btn scan-btn label-btn');
  labelBtn.hidden = !aiFeature(state.aiSt, 'label');
  // Describe (v108): type or say a whole meal and Claude breaks it into foods. Add only (not the ingredient finder), while typed
  // Claude search is usable for me.
  const describeBtn = ing ? null : h('button', { class: 'btn scan-btn describe-btn', type: 'button', onclick: () => go('describe', {}) }, describeIcon(), 'Describe');
  if (describeBtn) describeBtn.hidden = !aiFeature(state.aiSt, 'lookup');
  const loadAi = () => api.aiStatus().then((st) => {
    state.aiSt = st; aiOn = aiFeature(st, 'lookup'); labelBtn.hidden = !aiFeature(st, 'label');
    if (describeBtn) describeBtn.hidden = !aiOn;
  },
    () => { aiOn = false; });
  let lastRemote = null;  // the text last sent to the databases, so the pause after Enter does not send it again

  // remote false: own foods only (short text while typing); true: the databases too.
  async function search(remote) {
    const text = q.value.trim();
    const qk = ing ? null : quickKcal(text);
    if (qk) remote = false;  // a number is calories: only my own foods are searched beside the Log row
    const mine = ++searchSeq;
    state.addQuery = text;
    const act = searchAction(dbSource, text, remote, aiOn);
    if (act.kind === 'tabs') { paintTabs(); return; }
    unselect();
    if (act.kind === 'barcode') { ctx.lookup(act.code); return; }
    if (state.claude && state.claude.text === text) { showClaude(state.claude); return; }  // back from the draft: no second request
    const fb = state.fallback;
    if (remote && fb && fb.text === text && fb.source === act.source) { showClaude(fb, true); return; }
    if (remote) {
      lastRemote = text;
      if (!listBox.querySelector('.list')) show(listBox, message('Searching...'));
    }
    if (aiOn == null) await loadAi();
    try {
      if (!ing && !recipeCache) { try { recipeCache = (await api.mealList()).meals; } catch (e) { recipeCache = []; } }
      const r = (await api.search(text, remote, act.source)).results;
      if (mine !== searchSeq) return;
      // Audit 2, list B1: my recipes (then shared ones) whose name matches come first, each with its own +. A recipe found means
      // Full Claude Use never starts a paid estimate for it.
      const recs = ing || qk ? [] : sortRecipes((recipeCache || []).filter((m) => matchesQuery(m.name, text)), 'recent')
        .sort((a, b) => Number(b.mine !== false) - Number(a.mine !== false)).slice(0, 10);
      const ask = aiOn && text.length <= MAX_AI_TEXT ? askRow(text) : null;
      const empty = message(searchHint(act.source, remote ? 'none' : 'short'));  // Enter Manually is the link under the box
      if (!r.length && !recs.length && remote && state.settings.full_claude === true && text.length <= MAX_AI_TEXT) {
        if (await claudeFallback(text, act.source, mine, empty)) return;
      }
      // + logs a result at once with the last amount, or the package's own serving for a new food (server side, v90)
      const rows = r.map((f) => foodRow(foodTitle(f), [ownTag(f), (f.label_text || unitText(f.serving_amount, f.serving_unit)) + ' - ' + fmtNum(f.kcal, 0) + ' kcal'],
        () => go('picker', { foodId: f.id }), ing ? null : plusButton(f.name, () => logFood(f, null, null, defaultMeal())), f, f.source));
      const askNow = ask && (claudeFirst || (remote && !r.length && !recs.length)) && !qk;
      const recRows = recs.map((m) => recipeRow(m, defaultMeal()));
      const any = r.length || recs.length;
      show(listBox, h('div', null, any || qk ? null : empty,
        any || askNow || qk ? h('ul', { class: 'list' }, qk ? kcalRow(qk) : null, askNow && claudeFirst ? ask : null, recRows, rows, askNow && !claudeFirst ? ask : null) : null));
    } catch (e) { if (mine === searchSeq) show(listBox, message(e.message, 'error')); }
  }

  // The one tap Ask Claude row: one estimate of the typed text, no dialog (the tap is the choice). Nothing is saved until checked.
  function askRow(text) {
    return h('li', { class: 'item ask-claude' }, h('button', { class: 'item-main', type: 'button', onclick: () => askClaude(text, ++searchSeq) },
      h('span', { class: 'item-title' }, askClaudeText(text)), h('span', { class: 'item-sub' }, 'One estimate to check before saving ', sourceBadge('ai', true))));
  }

  // Quick Add Calories (v106): a number alone in the box is one row "Log 350 kcal" that logs it at once to the meal of the moment
  // and the day shown, then opens Today with Undo on the toast.
  function kcalRow(n) {
    let first = true;
    const meal = defaultMeal();
    const run = async (b) => {
      b.disabled = true;
      try {
        await logQuickKcal(n, meal, () => { if (first) { first = false; return go('today', {}, true); } return ctx.repaint(); });
      } catch (e) { b.disabled = false; show(listBox, message(e.message, 'error')); }
    };
    const b = h('button', { class: 'item-main', type: 'button', onclick: () => run(b) },
      h('span', { class: 'item-title' }, quickKcalText(n)), h('span', { class: 'item-sub' }, 'Quick Calories to ' + MEAL_LABELS[meal]));
    return h('li', { class: 'item quick-kcal' }, b);
  }

  // One Claude estimate for the typed description, with no dialog (pressing Search with the Claude source is the choice). Nothing is saved until the draft is checked.
  async function askClaude(text, mine) {
    show(listBox, message('Asking Claude...'));
    try {
      const r = await api.aiLookup(text);
      state.claude = { text, r };
      if (mine === searchSeq) showClaude(state.claude);
    } catch (e) { if (mine === searchSeq) show(listBox, message(e.message, 'error')); }
  }

  // Full Claude Use: a database search with no result asks Claude for an estimate of the typed text, when the lookup switch and a
  // key allow it (else nothing changes). At the monthly cap one quiet note and nothing is sent. Returns true when it painted the list.
  async function claudeFallback(text, source, mine, none) {
    let st = null;
    try { st = await api.aiStatus(null, text.length); } catch (e) { return false; }
    if (mine !== searchSeq) return true;
    const plan = await autoClaude(state.settings, st, 'lookup');
    if (mine !== searchSeq) return true;
    if (!plan.go) {
      if (!plan.note) return false;
      show(listBox, h('div', null, none, h('p', { class: 'sub', role: 'status' }, plan.note)));
      return true;
    }
    show(listBox, message('Nothing found in the databases. Asking Claude...'));
    try {
      const r = await api.aiLookup(text);
      state.fallback = { text, source, r };
      if (mine === searchSeq) showClaude(state.fallback, true);
    } catch (e) {
      if (mine === searchSeq) show(listBox, h('div', null, none, h('p', { class: 'sub', role: 'status' }, e.status === 429 ? CLAUDE_CAP_NOTE : FALLBACK_FAILED)));
    }
    return true;
  }

  // fallback: the estimate came from Full Claude Use after a search found nothing, so it says so. Enter Manually is the link above.
  function showClaude({ r }, fallback) {
    const d = r.draft;
    const kcal = d.kcal == null ? '' : ' - ' + fmtNum(d.kcal, 0) + ' kcal';
    const open = () => go('ai', { draft: d, warnings: r.warnings, cost: r.cost });
    unselect();
    show(listBox, h('div', null, h('ul', { class: 'list' }, foodRow(foodTitle({ name: d.name || 'Unnamed food', brand: d.brand }),
      (d.label_text || unitText(d.serving_amount, d.serving_unit)) + kcal, open, null, d, 'ai')),
    h('p', { class: 'sub' }, fallback ? FALLBACK_TEXT : 'Tap the result to check and save it.')));
  }
  // As you type: own foods only while the text is short, the databases too from LIVE_MIN characters (never the same text twice).
  const liveSearch = debounce(() => {
    const text = q.value.trim();
    const remote = liveRemote(text);
    if (remote && text === lastRemote && listBox.querySelector('.list')) return;
    search(remote);
  }, LIVE_MS);
  q.addEventListener('input', () => { if (!q.value.trim()) { liveSearch.cancel(); search(false); return; } liveSearch(); });

  // With an empty search box: Add's one list, or the ingredient finder's chosen tab.
  async function paintTabs() {
    if (tabBar) tabBar.querySelectorAll('button').forEach((b) => b.setAttribute('aria-selected', b.dataset.tab === tab ? 'true' : 'false'));
    show(listBox, message('Loading...'));
    const want = tab;
    try {
      const meal = defaultMeal();  // sorts only: this meal's items come first
      const node = ing ? await quickList(want, meal, false) : await oneList(meal);
      if (want === tab && !q.value.trim()) show(listBox, node);
    } catch (e) { show(listBox, message(e.message, 'error')); }
  }

  // Scan Barcode, then the search box, then the quiet links (Enter Manually, My Foods), so a long list never pushes them off screen.
  root.appendChild(h('section', { class: 'screen wide add' },
    ing ? h('div', { class: 'bar' }, h('button', { class: 'btn ghost', type: 'button', onclick: ctx.back }, 'Back')) : null,
    ing ? h('h1', null, matching && matching.describe ? (matching.add ? 'Add Food' : 'Swap Food') : matching ? 'Find Ingredient' : 'Add Ingredient') : null,
    !ing && viewDay() !== localDate() ? h('p', { class: 'sub adding-to' }, addingToText(viewDay(), localDate())) : null,
    matching && matching.label ? h('p', { class: 'sub' }, 'For: ' + matching.label) : null,
    h('div', { class: ing ? 'row add-scan' : 'row add-scan tiles' },
      h('button', { class: 'btn primary scan-btn', type: 'button', onclick: () => go('scan', { autostart: true }) }, cameraIcon(), 'Scan Barcode'), labelBtn, describeBtn),
    h('form', { class: 'add-search', role: 'search', onsubmit: (e) => { e.preventDefault(); liveSearch.cancel(); search(true); } }, q),
    h('div', { class: 'add-links' }, h('button', { class: 'link-btn', type: 'button', onclick: () => go('manual', {}) }, 'Enter Manually'),
      ing ? null : h('button', { class: 'link-btn', type: 'button', onclick: () => go('saved') }, 'My Foods')),
    tabBar, h('div', { class: tabBar ? 'tab-list' : 'one-list' }, listBox)));
  if (matching && params.q) { q.value = params.q; search(true); }  // the ingredient's name, searched at once
  else if (state.claude && state.addQuery === state.claude.text) { q.value = state.claude.text; search(false); }  // back from the draft: the estimate stays
  else { paintTabs(); loadAi(); }
  if (params.focus) root.addEventListener('mounted', () => setTimeout(() => q.focus(), 0));  // after render() moves focus to main
}

// A list of at most PAGE_SIZE items with a Show more button. build(visibleItems) returns the node for them.
function paged(items, build) {
  const box = h('div');
  let shown = PAGE_SIZE;
  const paint = () => {
    const page = pageOf(items, shown);
    clear(box).appendChild(build(page.items));
    if (page.more) box.appendChild(h('button', { class: 'btn', type: 'button', onclick: () => { shown += PAGE_SIZE; paint(); } }, 'Show More'));
  };
  paint();
  return box;
}

// One food row of Add or the ingredient finder: the amount it shows (the last used, from /api/quick), its calories and protein.
// plus: the + that logs that amount at once to meal (v90); the ingredient finder has none. fav: a small star after the name.
function quickRow(it, meal, plus, fav) {
  const name = foodTitle(it.food);
  return foodRow(fav ? h('span', null, name, ' ', h('span', { class: 'fav-mark', role: 'img', 'aria-label': 'Favorite' }, '\u2605')) : name,
    unitText(it.amount, it.unit) + ' - ' + fmtNum(it.kcal, 0) + ' kcal, ' + fmtNum(it.protein, 0) + ' g protein',
    pickerOf({ food_id: it.food.id, amount: it.amount, unit: it.unit }),
    plus ? plusButton(it.food.name, () => logFood(it.food, it.amount, it.unit, meal)) : null,
    it.food, it.food.source);
}

// A recipe row: the row opens the checklist, the + logs at once (v90) where logging starts (issue #77: the last log, else grams). Delete lives on the recipe screen and the
// card menu, not on a logging screen.
// Audit 2 (list B3, B8): the line says what + logs and what it is worth, like a food row; a recipe with nothing matched has no +
// and opens the recipe at its ingredients instead.
function recipeRow(m, meal) {
  const sub = recipeRowSub(m, (v) => fmtNum(v, 0));
  const plus = sub.canLog ? plusButton(m.name, () => logRecipe(m, meal)) : null;
  if (plus) { plus.setAttribute('aria-label', sub.label); plus.title = sub.label; }
  return foodRow(m.name, [sub.text, ownerText(m)].filter(Boolean).join(' · '),
    () => (sub.canLog ? go('meal', { mealId: m.id }) : go('recipeview', { mealId: m.id, focus: 'ingredients' })), plus, null, null, 'Recipe', recipeThumb(m));
}

// The ingredient finder's Favorites (this meal's first, sortByMeal) and Past Foods (every food, newest first).
async function quickList(kind, meal, plus) {
  const all = (await api.quick(kind, localDate())).items;
  const items = kind === 'recent' ? all : sortByMeal(all, meal);
  if (!items.length) return message(emptyText(kind === 'recent' ? 'recent' : 'favorites'));
  return paged(items, (page) => h('ul', { class: 'list' }, page.map((it) => quickRow(it, meal, plus))));
}

// Add's one list (v91, logging audit P5): no tabs. Yesterday's meals come first, one row each (the meal of the moment first) with
// Log All and a toggle that shows its items; then favorites, recently logged foods and recipes together, sorted by use
// (util.js addListItems), 20 at a time with Show More.
let recipeCache = null;  // the last recipe list Add loaded (card fields only), for finding recipes as you type
async function oneList(meal) {
  const d = viewDay();  // the day Today shows (v106): its day before fills the first rows
  const [fav, rec, yest, list] = await Promise.all([api.quick('favorites', d), api.recentFoods(60), api.quick('yesterday', d), api.mealList(), loadPhotoConfig()]);
  recipeCache = list.meals;  // typing on Add finds every recipe from this list (audit 2, list B1)
  const items = addListItems(fav.items, rec.items, sortRecipes(addRecipes(list.meals), 'recent'), meal);
  const days = yesterdayMeals(yest.items, meal).map((g) => ({ ...g, other: d !== localDate() }));
  if (!items.length && !days.length) return message(emptyText('all'));
  const row = (x) => (x.kind === 'recipe' ? recipeRow(x.rec, meal) : quickRow(x.it, meal, true, x.fav));
  return h('div', null, days.length ? h('ul', { class: 'list yesterday-list', 'aria-label': 'Yesterday' }, days.map(yesterdayRow)) : null,
    items.length ? paged(items, (page) => h('ul', { class: 'list' }, page.map(row))) : null);
}

// One meal of yesterday: a toggle that shows its items (each opens with yesterday's meal, each with its own +) and Log All,
// which logs every item of it again today in one tap (POST /api/entries/copy-meal), with Undo.
function yesterdayRow(g) {
  const inner = h('ul', { class: 'list nested', hidden: '' }, g.entries.map((it) => (isRecipeLog(it)  // a recipe log is one row, logged again as one group
    ? foodRow(it.name, recipeAmountText(it.amount, it.unit) + ' - ' + fmtNum(it.kcal, 0) + ' kcal',
      () => go('recipelog', { groupId: it.group_id, copy: true, meal: it.meal, nav: 'add' }), plusButton(it.name, () => logGroupAgain(it, it.meal)), it, null, 'Recipe')
    : foodRow(foodTitle(it.food), unitText(it.amount, it.unit) + ' - ' + fmtNum(it.kcal, 0) + ' kcal',
      pickerOf({ food_id: it.food.id, amount: it.amount, unit: it.unit }, it.meal), plusButton(it.food.name, () => logFood(it.food, it.amount, it.unit, it.meal)), it.food, it.food.source))));
  const title = yesterdayTitle(g.meal, g.other);
  const toggle = h('button', { class: 'item-main', type: 'button', 'aria-expanded': 'false', onclick: () => {
    inner.hidden = !inner.hidden;
    toggle.setAttribute('aria-expanded', inner.hidden ? 'false' : 'true');
  } }, h('span', { class: 'item-title' }, title, h('span', { class: 'chev', 'aria-hidden': 'true' }, ' \u203A')),
  h('span', { class: 'item-sub' }, plural(g.entries.length, 'item') + ' - ' + fmtNum(g.kcal, 0) + ' kcal'));
  const all = h('button', { class: 'btn log-all', type: 'button', 'aria-label': 'Log all of ' + title.toLowerCase(), onclick: async () => {
    all.disabled = true;
    try { await logAll(g.meal); } catch (e) { toast(e.message, { kind: 'error' }); } finally { all.disabled = false; }
  } }, 'Log All');
  return h('li', { class: 'yesterday-meal' }, h('div', { class: 'item' }, toggle, all), inner);
}

// ---------- lookup result, recipe checklist ----------

async function lookupScreen(root, params) {
  root.appendChild(h('section', { class: 'screen' }, message('Looking up ' + params.code + '...')));
  const r = await api.barcode(params.code);
  if (r.food) { await go('picker', { foodId: r.food.id }, true); return; }
  clear(root);
  root.appendChild(h('section', { class: 'screen' }, h('h1', null, 'Not Found'),
    h('p', { class: 'sub' }, sentence(r.note) || 'No product matched ' + params.code + '.'),
    h('div', { class: 'row wrap' },
      // Photograph the Label is the file input itself: the camera opens at once and the photo goes to Claude with the barcode (v95)
      r.can_ask_ai ? labelPhotoButton('Photograph the Label', (files) => ctx.readLabel(files, params.code)) : null,
      h('button', { class: 'btn', type: 'button', onclick: () => go('manual', { barcode: params.code }) }, 'Enter Manually'),
      h('button', { class: 'btn ghost', type: 'button', onclick: ctx.back }, 'Back')),
    state.settings.full_claude === true ? await describeOffer(params.code) : null));
}

// Full Claude Use on Not Found: a barcode alone tells Claude nothing, so it offers a typed Claude lookup instead. Shown only when
// the lookup switch and a key allow it; at the monthly cap one quiet note instead. The estimate keeps the barcode for saving.
async function describeOffer(code) {
  let st = null;
  try { st = await api.aiStatus(null, 0); } catch (e) { return null; }
  if (!aiFeature(st, 'lookup')) return null;
  if (!(st.remaining > 0)) return h('p', { class: 'sub', role: 'status' }, CLAUDE_CAP_NOTE);
  const what = field('Describe the food for Claude', { autocomplete: 'off', maxlength: String(MAX_AI_TEXT), placeholder: 'e.g. chocolate chip granola bar' });
  const status = h('div', { 'aria-live': 'polite' });
  const btn = h('button', { class: 'btn', type: 'submit' }, 'Ask Claude for an Estimate');
  async function send(e) {
    e.preventDefault();
    const text = what.input.value.trim();
    if (!text) { show(status, message('Describe the food first.', 'error')); return; }
    btn.disabled = true;
    try {
      show(status, message('Asking Claude...'));
      const r = await api.aiLookup(text);
      await go('ai', { draft: { ...r.draft, barcode: code }, warnings: r.warnings, cost: r.cost, barcode: code });
    } catch (err) { show(status, message(err.status === 429 ? CLAUDE_CAP_NOTE : err.message, 'error')); } finally { btn.disabled = false; }
  }
  return h('form', { class: 'describe', onsubmit: send }, h('h2', null, 'Claude Estimate'),
    h('p', { class: 'sub' }, 'Describe the product and Claude estimates one serving.'),
    what, h('div', { class: 'row wrap' }, btn), status);
}

// The log checklist of a recipe. How much of the recipe (params.amount and params.unit: servings, % of the recipe or a
// yield unit; older callers send params.servings) sets the starting amounts. Changing it scales every row, keeping edits.
async function mealScreen(root, params) {
  const found = await api.meal(params.mealId);
  if (!found) throw Object.assign(new Error('Recipe not found'), { status: 404 });
  const units = portionUnits(found);
  const draft = draftFits(state.draft, found.id, state.depth, portionItems(found, 1).length) ? state.draft : null;
  state.draft = null;
  const start = draft && draft.portion ? draft.portion
    : params.amount != null || params.servings != null || params.unit ? { amount: params.amount != null ? params.amount : params.servings != null ? params.servings : 1, unit: params.unit || 'serving' }
      : logStart(found);  // issue #77: the last log of this recipe, else grams, else 1 serving
  let unit = units.some((u) => u.unit === start.unit) ? start.unit : 'serving';
  let pf = portionFraction(found, start.amount, unit);
  if (pf.error) { unit = 'serving'; pf = portionFraction(found, 1, unit); }
  let frac = pf.fraction;
  let shareAmount = pf.amount;
  const meal = { ...found, items: portionItems(found, frac) };  // skipped ingredients are left out
  const status = h('div', { 'aria-live': 'polite' });
  const mealSel = mealSelect(params.meal || defaultMeal());
  if (draft && draft.meal !== undefined) mealSel.value = draft.meal;
  const shareMemo = amountMemo();
  const amountBox = field('Amount', { inputmode: 'decimal', autocomplete: 'off', value: shareMemo.set(shareAmount, unit) });
  const unitSel = select(units.map((u) => ({ value: u.unit, label: u.label })), unit, { 'aria-label': 'Amount unit' });
  const note = h('span', null, portionNote(found, shareAmount, unit));
  const noteTag = h('span', { class: 'cooked-tag' });  // Estimated or You Set It beside "Amounts are for 68 g of about 600 g." (issue #77)
  const paintTag = () => { noteTag.textContent = ['g', 'kg', 'oz', 'lb'].indexOf(unit) >= 0 ? cookedTag(found) : ''; noteTag.hidden = !noteTag.textContent; };
  paintTag();
  const rows = meal.items.map((it, i) => {
    const d = draft ? draft.rows[i] : null;
    const row = { it, unit: d ? d.unit : it.unit };
    row.memo = amountMemo();
    const shownText = d ? d.amount : row.memo.set(it.amount, it.unit);
    if (d) row.memo.keep(d.exact == null ? null : d.exact, d.shown == null ? d.amount : d.shown);
    row.num = d ? row.memo.value(d.amount) : it.amount;
    row.box = h('input', { type: 'checkbox', checked: d ? d.checked : true, 'aria-label': 'Include ' + it.food.name });
    row.amt = h('input', { type: 'text', inputmode: 'decimal', value: shownText, 'aria-label': 'Amount of ' + it.food.name });
    row.amt.addEventListener('input', () => { row.num = row.memo.value(row.amt.value); });
    row.unitEl = h('span', { class: 'unit' }, unitLabel(row.unit));
    const name = h('button', { class: 'item-name', type: 'button', 'aria-label': 'Adjust ' + it.food.name, onclick: () => adjust(i) },
      h('span', { class: 'item-name-text' }, it.food.name), h('span', { class: 'item-name-hint', 'aria-hidden': 'true' }, 'Adjust \u203A'));
    row.el = h('li', { class: 'item meal-item' }, row.box, name, row.amt, row.unitEl);
    return row;
  });
  // A new amount or unit for the recipe scales every row by the same factor, so amounts changed by hand keep their ratio.
  function rescale() {
    const r = portionFraction(found, shareMemo.read(amountBox.input.value), unitSel.value);
    if (r.error) { show(status, message(r.error, 'error')); return; }
    show(status, null);
    shareMemo.keep(r.amount, amountBox.input.value);
    const k = r.fraction / frac;
    frac = r.fraction;
    shareAmount = r.amount;
    unit = unitSel.value;
    rows.forEach((x) => { if (x.num != null) { x.num = Math.round(x.num * k * 10000) / 10000; x.amt.value = x.memo.set(x.num, x.unit); } });
    note.textContent = portionNote(found, shareAmount, unit);
    paintTag();
  }
  amountBox.input.addEventListener('change', rescale);
  unitSel.addEventListener('change', () => {
    // Switching units keeps the same share of the recipe: 1 of 4 servings becomes 25% or 300 g of 1200 g.
    amountBox.input.value = shareMemo.set(portionAmount(found, frac, unitSel.value), unitSel.value);
    rescale();
  });
  // Open the picker for one ingredient. The screen is rebuilt on return, so every row is saved first.
  function adjust(i) {
    const r = rows[i];
    state.draft = { mealId: meal.id, depth: state.depth, meal: mealSel.value, portion: { amount: shareAmount, unit },
      rows: rows.map((x) => ({ checked: x.box.checked, amount: x.amt.value, exact: x.memo.exact(), shown: x.memo.shown(), unit: x.unit })) };
    const a = r.memo.value(r.amt.value);
    go('picker', { foodId: r.it.food_id, adjust: { index: i }, ...(a != null && a > 0 ? { amount: a, unit: r.unit } : { unit: r.unit }) });
  }
  async function log() {
    const { items, error } = checkedItems(rows.map((r) => ({ checked: r.box.checked, amount: r.memo.read(r.amt.value), food_id: r.it.food_id, unit: r.unit, name: r.it.food.name })));
    if (error) { show(status, message(error, 'error')); return; }
    // amount and unit name the portion of the recipe log on Today; the rows themselves come from items
    try {
      const logged = await api.logMeal(meal.id, { items, amount: shareAmount, unit, meal: mealSel.value === 'none' ? null : mealSel.value });
      await go('today', {}, true);
      if (logged && logged.photo_prompt) showPhotoPrompt(meal);  // once per recipe, decided and recorded by the server
    } catch (e) {
      show(status, message(e.message, 'error'));
    }
  }
  root.appendChild(h('section', { class: 'screen' },
    h('div', { class: 'bar' }, h('button', { class: 'btn ghost', type: 'button', onclick: ctx.back }, 'Back')),
    h('h1', null, meal.name),
    h('div', { class: 'grid2 recipe-log' }, amountBox, h('label', { class: 'field' }, h('span', null, 'Of the recipe'), unitSel)),
    h('p', { class: 'sub cooked-line', 'aria-live': 'polite' }, note, noteTag),
    h('ul', { class: 'list' }, rows.map((r) => r.el)),
    notCounted(found) ? h('p', { class: 'sub not-counted' }, notCountedText(notCounted(found))) : null,
    checkBlock(found),
    stickyActions(status, mealSel, h('button', { class: 'btn primary', type: 'button', onclick: log }, 'Log'))));  // above the bottom nav (v87)
}

// ---------- a recipe row: a picked food goes straight back ----------

// Instead of the amount screen: the amount and unit come from the recipe line (util.js matchAmount). When they cannot be
// worked out, or the line has no amount, the food is attached with one label serving and flagged Check Amount, and the
// row on the recipe screen asks for the amount. Then back past the finder to the recipe screen.
async function autoMatch(root, params) {
  const r = state.recipe;
  const m = r.match;
  root.appendChild(h('section', { class: 'screen' }, message('Matching...')));
  const food = await api.food(params.foodId);
  const label = food.units[0];
  const pick = linePick(food.units, m.line) || { amount: label.default_amount, unit: label.unit, check: true };
  await api.matchItem(m.mealId, m.itemId, { food_id: food.id, amount: pick.amount, unit: pick.unit, ...(pick.check ? { check: true } : {}) });
  delete ctx.flow.proposals(m.mealId)[m.itemId];
  const n = stepsBack(state.depth, r.depth);
  state.recipe = null;
  history.go(-n);
}

// A Describe swap (v108): the picked food replaces that result row (its amount worked out from what was eaten), then back past
// the finder to the result list.
async function swapBack(root, params) {
  const r = state.recipe;
  root.appendChild(h('section', { class: 'screen' }, message('Swapping...')));
  await describeSwap(r.match.index, params.foodId);
  const n = stepsBack(state.depth, r.depth);
  state.recipe = null;
  history.go(-n);
}

// ---------- settings ----------

const SCREENS = {
  login: loginScreen, admin: (root) => renderAdmin(root, ctx), today: todayScreen, calendar: (root, p) => renderCalendar(root, p, ctx), add: addScreen, lookup: lookupScreen, meal: mealScreen, settings: (root) => renderSettings(root, ctx),
  saved: (root) => renderSaved(root, ctx),
  recipes: (root) => renderRecipes(root, ctx),
  recipeview: (root, p) => { if (state.recipe && state.recipe.match) state.recipe = null; return renderRecipeView(root, p, ctx); },
  cooking: (root, p) => renderCooking(root, p, ctx),
  recipelog: (root, p) => renderRecipeLog(root, p, ctx),
  recipe: (root) => { if (!state.recipe) state.recipe = newRecipeDraft(); state.recipe.depth = state.depth; return renderRecipe(root, ctx); }, editfood: (root, p) => renderFoodForm(root, { edit: p.food }, ctx),
  picker: (root, p) => (state.recipe && state.recipe.match && p.adjust && p.entryId == null
    ? (state.recipe.match.describe ? swapBack(root, p) : autoMatch(root, p)) : renderPicker(root, p, ctx)),
  describe: (root, p) => renderDescribe(root, p, ctx),
  describeresult: (root, p) => renderDescribeResult(root, p, ctx),
  scan: (root, p) => { const auto = !!p.autostart; p.autostart = false; return renderScan(root, ctx, { autostart: auto }); },
  // Pantry (v110). Its Scan borrows Add's scanner; a found code opens the Search Database results in the scanner's place.
  pantry: (root) => renderPantry(root, ctx),
  pantrysearch: (root, p) => renderPantrySearch(root, p, ctx),
  pantrycode: (root, p) => renderPantryCode(root, p, ctx),
  pantrymanual: (root, p) => renderPantryManual(root, p, ctx),
  household: (root) => renderHousehold(root, ctx),  // Household (v111), opened from Settings and from the Pantry with no household
  // A recipe in steps (v110): Add Recipe (a name), Add Ingredients (Quick Scan, typed lines, Read a Recipe), then the review.
  recipenew: (root, p) => renderRecipeNew(root, p, ctx),
  recipefill: (root, p) => renderRecipeFill(root, p, ctx),
  recipereview: (root, p) => renderRecipeReview(root, p, ctx),
  // Quick Scan borrows Add's scanner in continuous mode: each new code joins the list under the camera, no stop and no question.
  recipescan: (root, p) => {
    const auto = !!p.autostart;
    p.autostart = false;
    const list = quickScanList(p.mealId, ctx);
    const scanCtx = Object.assign(Object.create(ctx), { lookup: list.add, readLabel: null });
    return renderScan(root, scanCtx, { autostart: auto, continuous: true, title: 'Quick Scan', extra: list.el });
  },
  pantryscan: (root, p) => {
    const auto = !!p.autostart;
    p.autostart = false;
    const scanCtx = Object.assign(Object.create(ctx), { lookup: (code) => go('pantrycode', { code }, true), readLabel: null });
    return renderScan(root, scanCtx, { autostart: auto });
  },
  ai: (root, p) => renderAi(root, p, ctx),
  import: (root, p) => renderImport(root, ctx, p),
  importreview: (root) => renderReview(root, ctx),
  // The old Match Ingredients screen (before v77) lives on only in history entries: they open the recipe screen in its place.
  match: (root, p) => { if (state.recipe && state.recipe.match) state.recipe = null; return go('recipeview', { mealId: p.mealId }, true); },
  manual: (root, p) => renderFoodForm(root, { barcode: p.barcode }, ctx),
};

// ---------- boot ----------

// Fade out the launch splash once the first screen is ready (or has failed), then remove it.
function hideSplash() {
  const el = document.getElementById('splash');
  if (!el) return;
  el.classList.add('done');
  setTimeout(() => { if (el.parentNode) el.parentNode.removeChild(el); }, 300);
}

(async function boot() {
  try {
    state.user = await api.me();
  } catch (e) {
    if (e.status !== 401) showLogin();  // 401 already showed the login screen
    hideSplash();
    return;
  }
  await afterLogin();
  hideSplash();
})();

useSettings(() => state.settings);  // Refresh Nutrients is Search Then Claude while Full Claude Use is on (v103)
startUpdates();
