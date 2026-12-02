// The in app prompt after logging a recipe that has no photo, on the shared toast (js/toast.js) with Take Photo and Dismiss.
// The server decides when to ask (POST /api/meals/{id}/log answers photo_prompt true once per recipe, only with Allow Photos on)
// and has already recorded it, so closing the bar in any way never brings it back. It stays about PROMPT_MS.
import { choosePhoto, photosOn } from './photo.js';
import { photoPromptText } from './recipecards.js';
import { toast, closeToast } from './toast.js';

export const PROMPT_MS = 15000;

export function closePhotoPrompt() {
  closeToast();
}

// rec: { id, name }. Does nothing while photos are off.
export function showPhotoPrompt(rec) {
  if (!photosOn() || !rec) return null;
  return toast(photoPromptText(rec.name), { ms: PROMPT_MS, kind: 'photo-prompt', action: { label: 'Take Photo', run: async (say) => {
    const saved = await choosePhoto({ id: rec.id, name: rec.name, photo: null }, 'meal', say, true);
    return saved ? 'Photo saved.' : '';
  } } });
}
