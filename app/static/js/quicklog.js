// One tap logging (v90, logging audit P4): the round + at the end of an Add row logs it at once, with no picker and no
// question, and the shared toast (js/toast.js) offers Undo, which removes what was just logged. Tapping the row itself still
// opens the picker or the checklist, which never log on their own.
import { api } from './api.js';
import { h } from './dom.js';
import { toast } from './toast.js';
import { photosOn } from './photo.js';
import { showPhotoPrompt } from './photoprompt.js';
import { loggedText, loggedAllText, plusLabel, amountText, copiedText } from './util.js';
import { removedText } from './trash.js';
import { recipeAmountText, logStart } from './recipeimport.js';

// The + button of a row. run() logs and resolves to the toast; an error shows on the toast too, since the row has no room.
export function plusButton(name, run) {
  const b = h('button', { class: 'icon-btn plus-btn', type: 'button', 'aria-label': plusLabel(name), title: plusLabel(name), onclick: async () => {
    if (b.disabled) return;
    b.disabled = true;
    try { await run(); } catch (e) { toast(e.message || 'Could not log that.', { kind: 'error' }); } finally { b.disabled = false; }
  } }, '+');
  return b;
}

// after: runs once the log or its Undo changed the day (Today repaints itself; Add has nothing to repaint).
function loggedToast(text, name, undo, after) {
  const t = toast(text, { undo: async () => { await undo(); t.undone = true; if (after) await after(); return removedText(name); } });
  return t;
}

// A food: amount and unit as the row shows them, or null for the server's choice (the last amount, else the package serving).
export async function logFood(food, amount, unit, meal, after) {
  const body = { food_id: food.id, meal: meal || null };
  if (amount != null) Object.assign(body, { amount, unit: unit == null ? '' : unit });
  const e = await api.logEntry(body);
  if (after) await after();
  return loggedToast(loggedText(food.name, amountText(e.amount, e.unit), e.meal), food.name, () => api.deleteEntry(e.id), after);
}

// A recipe: where logging it starts, like the checklist (issue #77: the last log of it, else my last grams or one serving's
// worth in grams, else 1 serving), as one recipe log. Only one toast shows at a time, so the once per recipe photo prompt waits
// until the Logged toast has closed, and is dropped after Undo.
export async function logRecipe(rec, meal, after) {
  const start = logStart(rec);
  const r = await api.logMeal(rec.id, { amount: start.amount, unit: start.unit, meal: meal || null });
  if (after) await after();
  const t = loggedToast(loggedText(rec.name, recipeAmountText(start.amount, start.unit), meal), rec.name, () => api.deleteGroup(r.group.group_id), after);
  if (r.photo_prompt && photosOn()) promptLater(t, rec);
  return t;
}

// A recipe log from an earlier day, logged again as one row at its own amount (POST /api/entry-groups/{id}/copy).
export async function logGroupAgain(it, meal, after) {
  const g = await api.copyGroup(it.group_id, { meal: meal || null });
  if (after) await after();
  return loggedToast(loggedText(it.name, recipeAmountText(g.amount, g.unit), g.meal), it.name, () => api.deleteGroup(g.group_id), after);
}

// The photo prompt waits for the Logged toast to close on its own (not for Undo), then shows once.
function promptLater(t, rec) {
  const timer = setInterval(() => {
    if (t.el.isConnected) return;
    clearInterval(timer);
    if (!t.undone) showPhotoPrompt(rec);
  }, 500);
}

// Log All (v91): every item of one of yesterday's meals logged again today, to the same meal, in one request. Undo removes all of it.
export async function logAll(meal, after) {
  const r = await api.copyMeal(meal);
  if (after) await after();
  const t = toast(loggedAllText(r.count, r.meal), { undo: async () => {
    await api.deleteEntries(r.entries, r.groups);
    t.undone = true;
    if (after) await after();
  } });
  return t;
}

// Copy (v106): one meal (meal, null for no meal) or the whole day (meal undefined) of fromDay logged again on target.day, at once
// with no confirm. The toast says "Copied 4 items to Tomorrow." and Undo removes all of it in one request.
export async function copyTo(fromDay, target, meal, after) {
  const r = await api.copyEntries(fromDay, target.day, meal);
  if (after) await after();
  const t = toast(copiedText(r.count, target.label), { undo: async () => {
    await api.deleteEntries(r.entries, r.groups);
    t.undone = true;
    if (after) await after();
  } });
  return t;
}

// Quick Add Calories (v106): kcal alone to meal on the day shown, then after (Today), with Undo.
export async function logQuickKcal(kcal, meal, after) {
  const e = await api.quickKcal(kcal, meal);
  if (after) await after();
  return loggedToast(loggedText(e.name, kcal + ' kcal', e.meal), e.name, () => api.deleteEntry(e.id), after);
}
