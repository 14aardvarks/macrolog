// The Undo notice after deleting a recipe, on the shared toast (js/toast.js). The recipe is also kept in Recently Deleted on
// the Recipes tab, so Undo is not the only way back.
import { api } from './api.js';
import { toast, closeToast } from './toast.js';
import { deletedNoticeText, restoredText } from './trash.js';

export function closeUndo() {
  closeToast();
}

// rec: { id, name }. onRestored(meal) runs after a successful restore (repaint the screen).
export function showUndo(rec, onRestored) {
  return toast(deletedNoticeText(rec.name), { undo: async () => {
    const meal = await api.restoreMeal(rec.id);
    if (onRestored) await onRestored(meal);
    return restoredText(rec.name);
  } });
}
