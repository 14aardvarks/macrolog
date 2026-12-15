import { localDate, sentence } from './util.js';

export class ApiError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

let onUnauthorized = () => {};
export function setUnauthorizedHandler(fn) { onUnauthorized = fn; }

function detailText(d) {
  if (typeof d === 'string') return sentence(d);
  if (Array.isArray(d)) return sentence(d.map((x) => (x && x.msg) || String(x)).join('; '));
  return 'Something went wrong';
}

function qs(params) {
  const p = Object.keys(params || {}).filter((k) => params[k] != null && params[k] !== '');
  return p.length ? '?' + p.map((k) => encodeURIComponent(k) + '=' + encodeURIComponent(params[k])).join('&') : '';
}

// GET /api/days answers, kept for the page's life by "start..end" (v106). Any write clears them, so a day never shows old totals.
const daysCache = new Map();

async function request(method, path, opts = {}) {
  if (method !== 'GET') daysCache.clear();
  const init = { method, credentials: 'same-origin', headers: { Accept: 'application/json' } };
  if (opts.signal) init.signal = opts.signal;  // a recipe read the screen cancels when it is left
  if (opts.json !== undefined) {
    init.headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(opts.json);
  } else if (opts.form) {
    init.body = opts.form;
  }
  let res;
  try {
    res = await fetch(path + qs(opts.query), init);
  } catch (e) {
    if (e && e.name === 'AbortError') throw new ApiError(-1, 'Cancelled.');
    throw new ApiError(0, 'Cannot reach the server. Check your connection.');
  }
  let data = null;
  try { data = await res.json(); } catch (e) { data = null; }
  if (res.status === 401 && !opts.keep401) onUnauthorized();
  if (!res.ok) throw new ApiError(res.status, detailText(data && data.detail));
  return data;
}

// The day Today shows (v106): every write that takes a day logs to it. null is the real today (worked out at each call, so a
// page left open past midnight follows the new day). Set by app.js from the Today URL only.
let viewed = null;
export function setViewDay(d) { viewed = d && d !== localDate() ? d : null; }
export const viewDay = () => viewed || localDate();
const day = () => viewDay();
function daysRange(start, end) {
  const key = start + '..' + end;
  if (!daysCache.has(key)) {
    const p = request('GET', '/api/days', { query: { start, end } });
    daysCache.set(key, p);
    p.catch(() => { if (daysCache.get(key) === p) daysCache.delete(key); });
  }
  return daysCache.get(key);
}
function photoForm(blob) { const f = new FormData(); f.append('photo', blob, 'photo.jpg'); return f; }
const get = (p, query) => request('GET', p, { query });
const send = (m, p, json) => request(m, p, { json: json === undefined ? {} : json });

export const api = {
  authConfig: () => get('/api/auth/config'),
  login: (username, password) => request('POST', '/api/auth/login', { json: { username, password }, keep401: true }),
  logout: () => send('POST', '/api/auth/logout'),
  me: () => get('/api/auth/me'),
  setup: (body) => request('POST', '/api/auth/setup', { json: body, keep401: true }),
  unlinkSso: () => send('POST', '/api/auth/sso/unlink'),
  putAiKey: (body) => send('PUT', '/api/ai/key', body),
  deleteAiKey: () => request('DELETE', '/api/ai/key'),
  adminUsers: () => get('/api/admin/users'),
  adminCreateUser: (body) => send('POST', '/api/admin/users', body),
  adminPatchUser: (id, body) => send('PATCH', '/api/admin/users/' + id, body),
  adminConfig: () => get('/api/admin/config'),
  adminSaveConfig: (body) => send('PUT', '/api/admin/config', body),
  adminTestOidc: (body) => send('POST', '/api/admin/oidc/test', body),
  adminLog: () => get('/api/admin/log'),
  settings: () => get('/api/settings'),
  saveSettings: (s) => send('PUT', '/api/settings', s),
  display: () => get('/api/settings/display'),
  saveDisplay: (patch) => send('PUT', '/api/settings/display', patch),
  goals: () => get('/api/goals'),
  microGoals: () => get('/api/goals/micros'),
  saveMicroGoals: (targets) => send('PUT', '/api/goals/micros', { targets }),
  saveGoals: (g) => send('PUT', '/api/goals', g),
  day: (d) => get('/api/day', { day: d || day() }),
  days: (start, end) => daysRange(start, end),  // the calendar and week strip; cached until the next write
  // Copy (v106): one meal (meal, null for no meal) or the whole day (meal undefined) of fromDay logged again on toDay.
  copyEntries: (fromDay, toDay, meal) => send('POST', '/api/entries/copy-meal', meal === undefined ? { from_day: fromDay, day: toDay, all: true }
    : { from_day: fromDay, day: toDay, meal }),
  deleteEntries: (ids, groupIds) => send('POST', '/api/entries/delete', { ids: ids || [], group_ids: groupIds || [] }),  // Undo of Copy and Log All
  quickKcal: (kcal, meal) => send('POST', '/api/entries', { day: day(), kcal, meal: meal || null }),  // Quick Add Calories
  quick: (kind, d, meal) => get('/api/quick/' + kind, kind === 'yesterday' ? { day: d || day() } : kind === 'recent' && meal && meal !== 'all' ? { meal } : undefined),
  recentFoods: (limit) => get('/api/quick/recent', { limit }),
  // Log All (v91): one meal of yesterday logged again today ({ entries, groups, count, kcal }).
  copyMeal: (meal, toMeal) => send('POST', '/api/entries/copy-meal', { day: day(), meal: meal || null, ...(toMeal !== undefined ? { to_meal: toMeal } : {}) }),
  search: (q, remote, source) => get('/api/foods/search', { q, remote: remote ? 1 : 0, source: source && source !== 'all' ? source : null }),
  barcode: (code) => get('/api/foods/barcode/' + encodeURIComponent(code)),
  food: (id) => get('/api/foods/' + id),
  foodUnits: (id) => get('/api/foods/' + id + '/units'),
  setFoodUnit: (id, unit, grams) => send('PUT', '/api/foods/' + id + '/units', { unit, grams }),
  deleteFoodUnit: (id, unit) => send('DELETE', '/api/foods/' + id + '/units/' + encodeURIComponent(unit)),
  createFood: (f) => send('POST', '/api/foods', f),
  preview: (food_id, amount, unit) => get('/api/preview', { food_id, amount, unit }),
  unitsPreview: (lines) => send('POST', '/api/units/preview', { lines }),
  logEntry: (e) => send('POST', '/api/entries', { day: day(), ...e }),
  patchEntry: (id, patch) => send('PATCH', '/api/entries/' + id, patch),
  deleteEntry: (id) => request('DELETE', '/api/entries/' + id),
  logGroup: (id) => get('/api/entry-groups/' + id),
  patchGroup: (id, patch) => send('PATCH', '/api/entry-groups/' + id, patch),
  deleteGroup: (id) => request('DELETE', '/api/entry-groups/' + id),
  copyGroup: (id, body) => send('POST', '/api/entry-groups/' + id + '/copy', { day: day(), ...body }),
  favorite: (id, on) => request(on ? 'POST' : 'DELETE', '/api/favorites/' + id),
  meals: (owner) => get('/api/meals', owner ? { owner } : undefined),
  // The Recipes tab and Add: card fields only, no ingredient rows (item_count instead).
  mealList: () => get('/api/meals', { owner: 'all', view: 'list' }),
  duplicateMeal: (id) => send('POST', '/api/meals/' + id + '/duplicate', {}),
  createMeal: (body) => send('POST', '/api/meals', body),
  deleteMeal: (id) => request('DELETE', '/api/meals/' + id),
  deletedMeals: () => get('/api/meals/deleted', { view: 'list' }),
  restoreMeal: (id) => send('POST', '/api/meals/' + id + '/restore', {}),
  undo: (token) => send('POST', '/api/undo', { token }),  // puts back what a delete removed (its answer's undo token)
  purgeMeal: (id) => request('DELETE', '/api/meals/' + id + '/purge'),
  mealFromMeal: (name, meal, entry_ids, d) => send('POST', '/api/meals/from-meal', { name, meal, entry_ids, day: d || day() }),
  logMeal: (id, body) => send('POST', '/api/meals/' + id + '/log', { day: day(), ...body }),
  saved: () => get('/api/saved'),
  favoriteTags: (id, meals) => send('PUT', '/api/favorites/' + id + '/tags', { meals }),
  removeFromLists: (id) => send('POST', '/api/saved/favorites/' + id + '/remove'),
  patchMeal: (id, body) => send('PATCH', '/api/meals/' + id, body),
  patchFood: (id, body) => send('PATCH', '/api/foods/' + id, body),
  // claude: Full Claude Use may let Claude fill what the source left blank (the server checks the setting, switch, key and cap).
  refreshNutrients: (id, claude) => send('POST', '/api/foods/' + id + '/refresh-nutrients' + (claude ? '?claude=1' : '')),
  missingNutrients: (d, claude) => get('/api/foods/missing-nutrients', d || claude ? { ...(d ? { date: d } : {}), ...(claude ? { claude: 1 } : {}) } : undefined),
  deleteFood: (id) => request('DELETE', '/api/foods/' + id),
  aiStatus: (images, chars, extra) => get('/api/ai/status', images || chars != null || extra ? { images, chars, ...(extra || {}) } : undefined),
  aiLabel: (form) => request('POST', '/api/ai/label', { form }),
  aiLookup: (text, note) => send('POST', '/api/ai/lookup', note ? { text, note } : { text }),
  meal: (id) => get('/api/meals/' + id),
  importMeal: (body) => send('POST', '/api/meals/import', body),
  matchItem: (mealId, itemId, body) => send('PATCH', '/api/meals/' + mealId + '/items/' + itemId, body),
  addMealItem: (mealId, body) => send('POST', '/api/meals/' + mealId + '/items', body),
  deleteMealItem: (mealId, itemId) => request('DELETE', '/api/meals/' + mealId + '/items/' + itemId),
  matchItems: (mealId, items) => send('PATCH', '/api/meals/' + mealId + '/items', { items }),
  recipeFromText: (text, note, signal) => request('POST', '/api/recipes/import/text', { json: note ? { text, note } : { text }, signal }),
  recipeFromUrl: (url, note, signal) => request('POST', '/api/recipes/import/url', { json: note ? { url, note } : { url }, signal }),
  recipeFromPhotos: (form, signal) => request('POST', '/api/recipes/import/photos', { form, signal }),
  matchSearch: (mealId, ids, source) => send('POST', '/api/recipes/' + mealId + '/match-search', source ? { item_ids: ids, source } : { item_ids: ids }),
  // Photos (js/photo.js): multipart field "photo", always a JPEG the client made through a canvas.
  photoConfig: () => get('/api/photo-config'),
  foodPhoto: (id, blob) => request('POST', '/api/foods/' + id + '/photo', { form: photoForm(blob) }),
  mealPhoto: (id, blob) => request('POST', '/api/meals/' + id + '/photo', { form: photoForm(blob) }),
  deleteFoodPhoto: (id) => request('DELETE', '/api/foods/' + id + '/photo'),
  deleteMealPhoto: (id) => request('DELETE', '/api/meals/' + id + '/photo'),
  // Describe (v108): one Claude request that breaks a typed meal into foods (nothing is logged), then Log All in one request
  // with one undo token (POST /api/undo).
  describe: (text, meal, signal) => request('POST', '/api/describe', { json: { text, meal: meal || null, day: day() }, signal }),
  describeItem: (body) => send('POST', '/api/describe/item', body),  // Swap and Add Foods on the result list, no Claude
  logBatch: (body) => send('POST', '/api/entries/batch', { day: day(), ...body }),
  // Pantry (v110): the household's items, Search Database (the only live Open Food Facts and USDA search) and adding one.
  // No household is a 400 with a plain message on the search and add routes; the list answers household null with a note.
  pantry: () => get('/api/pantry'),
  pantrySearch: (q, source) => get('/api/pantry/search_database', { q, source: source && source !== 'all' ? source : null }),
  pantryBarcode: (code) => get('/api/pantry/search_database/barcode/' + encodeURIComponent(code)),
  addToPantry: (food) => send('POST', '/api/pantry', food),
  matchIngredients: (mealId, ids) => send('POST', '/api/recipes/' + mealId + '/match', { item_ids: ids }),
  // A recipe in steps (v110): created empty, filled in one or more batches (typed lines and scans), then reviewed one line at a time.
  newMeal: (body) => send('POST', '/api/meals/new', body),
  addRecipeLines: (mealId, body) => send('POST', '/api/recipes/' + mealId + '/lines', body),
  reviewMatch: (mealId, body) => send('POST', '/api/recipes/' + mealId + '/review/match', body || {}),
  reviewNext: (mealId, after) => get('/api/recipes/' + mealId + '/review/next', after != null ? { after } : undefined),
  reviewDecide: (mealId, itemId, body) => send('POST', '/api/recipes/' + mealId + '/review/' + itemId, body),
  // Households (v111): the Household screen. mine is null when the user is in none; create and join move the user (no error).
  myHousehold: () => get('/api/households/mine'),
  createHousehold: (name) => send('POST', '/api/households', { name }),
  joinHousehold: (joinCode) => send('POST', '/api/households/join', { join_code: joinCode }),
  leaveHousehold: (id) => request('DELETE', '/api/households/' + id + '/leave'),
  adminHouseholds: () => get('/api/admin/households'),
  adminAddMember: (id, userId) => send('POST', '/api/admin/households/' + id + '/members', { user_id: userId }),
  adminRemoveMember: (id, userId) => request('DELETE', '/api/admin/households/' + id + '/members/' + userId),
};
