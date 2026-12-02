import { api } from './api.js';
import { h, field, message, show, loadImage, sourceBadge, cameraIcon } from './dom.js';
import { fitSize, aiFeature, aiFeatureOff } from './util.js';
import { renderFoodForm } from './foodform.js';

// Re-encode any photo (HEIC, huge phone photos) as a JPEG of at most 1280 px on the long side.
export async function toJpeg(file) {
  const img = await loadImage(file);
  const w = img.naturalWidth || img.width;
  const hgt = img.naturalHeight || img.height;
  const s = fitSize(w, hgt, 1280);
  const canvas = document.createElement('canvas');
  canvas.width = s.w;
  canvas.height = s.h;
  const g = canvas.getContext('2d');
  g.fillStyle = '#fff';
  g.fillRect(0, 0, s.w, s.h);
  g.drawImage(img, 0, 0, s.w, s.h);
  return new Promise((resolve, reject) => {
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Could not prepare that photo.'))), 'image/jpeg', 0.8);
  });
}

// The editable draft from a Claude reply ({ draft, warnings, cost }). described: it came from a text description, not a label photo.
export function showDraft(root, r, ctx, described) {
  renderFoodForm(root, { draft: r.draft, warnings: r.warnings, barcode: r.barcode, described }, ctx);
}

// A file input dressed as a button (v95): one tap opens the camera or the photo library, and choosing up to LABEL_MAX photos hands
// them to onFiles at once, with no separate Read Label tap.
export const LABEL_MAX = 3;
export function labelPhotoButton(text, onFiles, cls) {
  const input = h('input', { type: 'file', accept: 'image/*', multiple: '', class: 'visually-hidden', onchange: () => {
    const chosen = Array.prototype.slice.call(input.files || [], 0, LABEL_MAX);
    input.value = '';
    if (chosen.length) onFiles(chosen);
  } });
  return h('label', { class: cls || 'btn primary' }, cameraIcon(), text, input);
}

// params: { barcode? } for a label read, or { draft, warnings, cost } to check a text estimate from the Add search.  ctx: { go, back }
// Photos chosen before this screen (Scan Label on Add, Photograph the Label on Not Found) come through ctx.takeLabelFiles() and are
// sent at once (v95), so a label is read in three taps: the button, the photo, Save and Log.
export async function renderAi(root, params, ctx) {
  if (params.draft) { showDraft(root, params, ctx, true); return; }
  let st = null;
  try { st = await api.aiStatus(); } catch (e) { st = { enabled: false }; }
  const waiting = ctx.takeLabelFiles ? ctx.takeLabelFiles() : null;
  const manualBtn = h('button', { class: 'btn', type: 'button', onclick: () => ctx.go('manual', { barcode: params.barcode }) }, 'Enter Manually');
  if (!aiFeature(st, 'label')) {
    root.appendChild(h('section', { class: 'screen' }, h('h1', null, 'Read a Label ', sourceBadge('ai')),
      message((aiFeatureOff(st, 'label') ? 'Claude photo label reading is turned off on this server.' : 'Claude is not set up on this server.')
        + ' You can still enter the food by hand.'), manualBtn));
    return;
  }
  const hint = field('Note for Claude (optional)', { autocomplete: 'off', placeholder: 'e.g. per 1 cup prepared' });
  const code = field('Barcode (optional)', { inputmode: 'numeric', value: params.barcode || '' });
  const status = h('div', { 'aria-live': 'polite' });
  const photo = labelPhotoButton('Photograph the Label', send);

  root.appendChild(h('section', { class: 'screen' },
    h('div', { class: 'bar' }, h('button', { class: 'btn ghost', type: 'button', onclick: ctx.back }, 'Back')),
    h('h1', null, 'Read a Label ', sourceBadge('ai')),
    h('p', { class: 'sub' }, 'Photograph the nutrition label. If you can, get the barcode in the same photo. Up to 3 photos.'),
    h('details', { class: 'more label-note' }, h('summary', null, 'Add a Note'), hint, code),
    h('div', { class: 'row wrap' }, photo, manualBtn), status));

  async function send(chosen) {
    photo.classList.add('busy');
    photo.setAttribute('aria-disabled', 'true');
    show(status, message('Preparing ' + (chosen.length === 1 ? 'the photo' : chosen.length + ' photos') + '...'));
    try {
      const form = new FormData();
      for (let i = 0; i < chosen.length; i++) form.append('images', await toJpeg(chosen[i]), 'label' + (i + 1) + '.jpg');
      const bc = code.input.value.replace(/\D/g, '');
      if (bc) form.append('barcode', bc);
      if (hint.input.value.trim()) form.append('hint', hint.input.value.trim());
      show(status, message('Claude is reading the label...'));
      const r = await api.aiLabel(form);
      root.textContent = '';
      showDraft(root, { ...r, barcode: bc }, ctx, false);
    } catch (e) {
      photo.classList.remove('busy');
      photo.removeAttribute('aria-disabled');
      show(status, message(e.message, 'error'));
    }
  }
  if (waiting && waiting.length) send(waiting);
}
