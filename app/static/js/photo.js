// Photos on foods and recipes: the Photo section (show, Add Photo, Replace Photo, Remove Photo), small list thumbnails,
// the top photo of the Cooking view and the crop dialog. The math lives in js/photomath.js. Whether photos are on comes
// from GET /api/photo-config (the admin switch Allow Photos, off by default); when off nothing here shows.
import { api } from './api.js';
import { toast } from './toast.js';
import { PHOTO_REMOVED, PHOTO_KEPT } from './trash.js';
import { h, svg, clear, show, message, loadImage } from './dom.js';
import { sentence } from './util.js';
import { placeholderTone, recipePhotoSrc, photoMenuItems, photoButtonLabel, photoLinkCheck, linkPhotoSrc } from './recipecards.js';
import { menuButton } from './menu.js';
import { photoUrl, photoAlt, scaledSize, frameSize, startView, panView, zoomView, reframe, cropRect, viewScale, pointerDistance,
  FRAMES, FRAME_LABELS, ZOOM_MAX, PHOTO_MAX_SIDE } from './photomath.js';


let cfg = { enabled: false, max_mb: 5 };
let loaded = 0;

// Fresh switch state at most every 30 seconds (and always when force is true, after an admin save).
export async function loadPhotoConfig(force) {
  if (!force && Date.now() - loaded < 30000) return cfg;
  try { cfg = await api.photoConfig(); loaded = Date.now(); } catch (e) { /* keep the last known state */ }
  return cfg;
}

export function photosOn() { return !!cfg.enabled; }

// A small square thumbnail for list rows, or null. Decorative (the row names the item), lazy, with a fixed size so rows never shift.
export function photoThumb(item, onclick) {
  const url = photosOn() && item ? photoUrl(item.photo) : null;
  if (!url) return null;
  return h('img', { class: 'photo-thumb', src: url, alt: '', 'aria-hidden': 'true', width: '48', height: '48', loading: 'lazy', decoding: 'async',
    onclick: onclick || null, onerror: (e) => { e.currentTarget.hidden = true; } });
}

// A fork and knife glyph, decorative.
function forkKnife() {
  return svg('svg', { viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.6', 'stroke-linecap': 'round',
    'stroke-linejoin': 'round', 'aria-hidden': 'true', focusable: 'false', class: 'ph-glyph' },
  svg('path', { d: 'M5 3v5a2.5 2.5 0 0 0 5 0V3M7.5 3v18' }),
  svg('path', { d: 'M18 21V3c-2.2 1.2-3.5 4-3.5 7.5V14H18' }));
}

// The recipe placeholder: a neutral surface with the glyph in the tone of the first meal tag (or the accent). Decorative.
export function photoPlaceholder(meal, extraClass) {
  return h('span', { class: 'photo-ph tone-' + placeholderTone(meal) + (extraClass ? ' ' + extraClass : ''), 'aria-hidden': 'true' }, forkKnife());
}

// The recipe image of a card or list row: the photo while photos are on and it has one, else a pasted link (which needs no
// switch), else the placeholder. Decorative (the title is next to it), lazy, async decoding, in a box the CSS sizes before
// anything loads. A link is loaded with no referrer. A photo that fails swaps to the placeholder.
export function recipeImage(meal, extraClass) {
  const p = recipePhotoSrc(meal, photosOn());
  const box = photoPlaceholder(meal, extraClass);
  if (p) box.appendChild(h('img', { referrerpolicy: p.link ? 'no-referrer' : null, src: p.src, alt: '', loading: 'lazy', decoding: 'async', onerror: (e) => { e.currentTarget.remove(); } }));
  return box;
}

// The 48 px recipe thumbnail of Add's Recipes list: photo or placeholder while photos are on, null when they are off.
export function recipeThumb(meal) {
  return photosOn() ? recipeImage(meal, 'photo-thumb ph-thumb') : null;
}

// The photo in a fixed 4:3 box (the box is there before the image loads), or null without a photo. A recipe may show a pasted link too.
export function photoFigure(item, extraClass) {
  const p = item ? (item.photo_url !== undefined ? recipePhotoSrc(item, photosOn()) : (photosOn() && photoUrl(item.photo) ? { src: photoUrl(item.photo), link: false } : null)) : null;
  if (!p) return null;
  const frame = h('div', { class: 'photo-frame' + (extraClass ? ' ' + extraClass : '') }, h('div', { class: 'photo-box' },
    h('img', { referrerpolicy: p.link ? 'no-referrer' : null, src: p.src, alt: photoAlt(item.name), loading: 'lazy', decoding: 'async',
      onerror: p.link ? () => { frame.remove(); } : null })));
  return frame;
}

// Draw the rect of an image into a JPEG of at most PHOTO_MAX_SIDE on its longest side.
export function toPhotoBlob(img, rect) {
  const r = rect || { sx: 0, sy: 0, sw: img.naturalWidth || img.width, sh: img.naturalHeight || img.height };
  const size = scaledSize(r.sw, r.sh, PHOTO_MAX_SIDE);
  const canvas = document.createElement('canvas');
  canvas.width = size.w;
  canvas.height = size.h;
  const g = canvas.getContext('2d');
  g.fillStyle = '#fff';
  g.fillRect(0, 0, size.w, size.h);
  g.drawImage(img, r.sx, r.sy, r.sw, r.sh, 0, 0, size.w, size.h);
  return new Promise((resolve, reject) => {
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Could not prepare that photo'))), 'image/jpeg', 0.9);
  });
}

// The crop dialog. Drag (mouse, touch or pen) or the arrow keys move the photo, the slider, the wheel, a pinch or + and -
// zoom, and Square or Original picks the frame. Resolves a JPEG Blob (Use Photo, or Skip Crop for the whole photo
// downscaled), or null on Cancel or Escape. title names the dialog.
export async function cropPhoto(file, title) {
  const img = await loadImage(file);
  const iw = img.naturalWidth || img.width;
  const ih = img.naturalHeight || img.height;
  return new Promise((resolve) => {
    const previous = document.activeElement;
    const maxW = () => Math.max(160, Math.min(440, window.innerWidth - 56));
    let frame = 'square';
    let f = frameSize(frame, iw, ih, maxW());
    let v = startView(iw, ih, f.w, f.h);
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const canvas = h('canvas', { class: 'crop-canvas', tabindex: '0', role: 'img',
      'aria-label': 'Crop area. Drag or use the arrow keys to move the photo, plus and minus to zoom.' });
    const zoom = h('input', { type: 'range', min: '1', max: String(ZOOM_MAX), step: '0.01', value: '1', id: 'crop-zoom' });
    function size() {
      canvas.width = Math.round(v.w * dpr);
      canvas.height = Math.round(v.h * dpr);
      canvas.style.width = v.w + 'px';
      canvas.style.height = v.h + 'px';
    }
    function draw() {
      const g = canvas.getContext('2d');
      const s = viewScale(v);
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      g.clearRect(0, 0, v.w, v.h);
      g.drawImage(img, v.ox, v.oy, iw * s, ih * s);
      zoom.value = String(v.zoom);
    }
    const set = (next) => { v = next; draw(); };
    const frameBox = h('div', { class: 'chips', role: 'group', 'aria-label': 'Frame' });
    const paintFrames = () => frameBox.querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', b.dataset.frame === frame ? 'true' : 'false'));
    FRAMES.forEach((k) => frameBox.appendChild(h('button', { class: 'chip', type: 'button', 'data-frame': k, onclick: () => {
      frame = k;
      f = frameSize(frame, iw, ih, maxW());
      v = reframe(v, f.w, f.h);
      size(); draw(); paintFrames();
    } }, FRAME_LABELS[k])));
    paintFrames();
    zoom.addEventListener('input', () => set(zoomView(v, parseFloat(zoom.value))));

    // Pointers: one drags, two pinch around their middle.
    const pts = new Map();
    let pinch = null;
    const local = (e) => { const r = canvas.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
    canvas.addEventListener('pointerdown', (e) => {
      canvas.setPointerCapture && canvas.setPointerCapture(e.pointerId);
      pts.set(e.pointerId, local(e));
      pinch = null;
      e.preventDefault();
    });
    canvas.addEventListener('pointermove', (e) => {
      if (!pts.has(e.pointerId)) return;
      const p = local(e);
      const before = pts.get(e.pointerId);
      pts.set(e.pointerId, p);
      if (pts.size === 1) { set(panView(v, p.x - before.x, p.y - before.y)); return; }
      const [a, b] = Array.from(pts.values());
      const d = pointerDistance(a, b);
      if (pinch && pinch > 0) set(zoomView(v, v.zoom * d / pinch, (a.x + b.x) / 2, (a.y + b.y) / 2));
      pinch = d;
    });
    const up = (e) => { pts.delete(e.pointerId); pinch = null; };
    canvas.addEventListener('pointerup', up);
    canvas.addEventListener('pointercancel', up);
    canvas.addEventListener('wheel', (e) => {
      e.preventDefault();
      const p = local(e);
      set(zoomView(v, v.zoom * (e.deltaY < 0 ? 1.1 : 1 / 1.1), p.x, p.y));
    }, { passive: false });
    canvas.addEventListener('keydown', (e) => {
      const step = e.shiftKey ? 40 : 10;
      const moves = { ArrowLeft: [step, 0], ArrowRight: [-step, 0], ArrowUp: [0, step], ArrowDown: [0, -step] };
      if (moves[e.key]) { e.preventDefault(); set(panView(v, moves[e.key][0], moves[e.key][1])); } else if (e.key === '+' || e.key === '=') { e.preventDefault(); set(zoomView(v, v.zoom * 1.1)); } else if (e.key === '-' || e.key === '_') { e.preventDefault(); set(zoomView(v, v.zoom / 1.1)); }
    });

    const status = h('div', { 'aria-live': 'polite' });
    const finish = async (rect) => {
      buttons.forEach((b) => { b.disabled = true; });
      try { done(await toPhotoBlob(img, rect)); } catch (err) {
        buttons.forEach((b) => { b.disabled = false; });
        show(status, message(err.message, 'error'));
      }
    };
    const use = h('button', { class: 'btn primary', type: 'button', onclick: () => finish(cropRect(v)) }, 'Use Photo');
    const skip = h('button', { class: 'btn', type: 'button', onclick: () => finish(null) }, 'Skip Crop');
    const cancel = h('button', { class: 'btn ghost', type: 'button', onclick: () => done(null) }, 'Cancel');
    const buttons = [use, skip, cancel];
    const box = h('div', { class: 'notice crop', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'crop-title' },
      h('h2', { id: 'crop-title' }, title || 'Crop Photo'),
      h('p', { class: 'sub' }, 'Drag to move the photo and zoom to fit. Skip Crop keeps the whole photo.'),
      frameBox,
      h('div', { class: 'crop-stage' }, canvas),
      h('label', { class: 'field crop-zoom', for: 'crop-zoom' }, h('span', null, 'Zoom'), zoom),
      status,
      h('div', { class: 'row wrap' }, use, skip, cancel));
    const overlay = h('div', { class: 'overlay crop-overlay' }, box);
    function onKey(e) {
      if (e.key === 'Escape') { e.preventDefault(); done(null); return; }
      if (e.key !== 'Tab') return;
      const items = Array.prototype.slice.call(box.querySelectorAll('button, input, canvas[tabindex]')).filter((x) => !x.disabled);
      const i = items.indexOf(document.activeElement);
      e.preventDefault();
      items[(i + (e.shiftKey ? items.length - 1 : 1) + items.length) % items.length].focus();
    }
    function done(blob) {
      document.removeEventListener('keydown', onKey, true);
      overlay.remove();
      if (previous && previous.focus && document.body.contains(previous)) previous.focus();
      resolve(blob);
    }
    document.addEventListener('keydown', onKey, true);
    size();
    draw();
    document.body.appendChild(overlay);
    canvas.focus();
  });
}

// Choose a file (camera allowed on phones through the normal chooser), crop it, and resolve the Blob or null.
// capture true (Take Photo) asks a phone for its camera; a computer ignores it and shows the normal file chooser.
export function pickPhoto(title, capture) {
  return new Promise((resolve, reject) => {
    const input = h('input', { type: 'file', accept: 'image/*', capture: capture ? 'environment' : null, class: 'visually-hidden', 'aria-hidden': 'true', tabindex: '-1' });
    input.addEventListener('change', async () => {
      const file = input.files && input.files[0];
      input.remove();
      if (!file) { resolve(null); return; }
      try { resolve(await cropPhoto(file, title)); } catch (e) { reject(new Error('That photo could not be opened. Try a JPEG or PNG')); }
    });
    document.body.appendChild(input);
    input.click();
  });
}

// Pick, crop and upload a photo for a food or recipe. Resolves the new photo name, or null when the user cancelled.
// Throws an Error with a message for the user. say(text) reports progress.
// capture true opens the camera on a phone (Take Photo).
export async function choosePhoto(item, kind, say, capture) {
  const blob = await pickPhoto(item.photo ? 'Change Photo' : 'Add Photo', capture);
  if (!blob) return null;
  if (blob.size > cfg.max_mb * 1024 * 1024) throw new Error('That photo is larger than ' + cfg.max_mb + ' MB.');
  if (say) say('Saving photo...');
  const r = await (kind === 'food' ? api.foodPhoto(item.id, blob) : api.mealPhoto(item.id, blob));
  item.photo = r.photo;
  return r.photo;
}

// Remove Photo (v86): no confirm. The photo leaves the screen at once and the toast offers Undo; the server deletes it only when
// the toast closes without Undo, the screen changes or the page is hidden (toast opts.commit), and only if no new photo was
// chosen meanwhile. send() makes the server call; undone() repaints after Undo.
function removeLater(item, keep, send, undone) {
  const before = {};
  keep.forEach((k) => { before[k] = item[k]; item[k] = null; });
  toast(PHOTO_REMOVED, {
    undo: async () => { Object.assign(item, before); undone(); return PHOTO_KEPT; },
    commit: () => { if (keep.every((k) => item[k] == null)) send().catch((e) => toast(e.message || 'Could not remove the photo.')); },
  });
}

// The Paste Image Link dialog. save(url) stores the link (null clears it) and may throw an Error whose message is shown in the
// dialog, which then stays open. Resolves true once saved, false on Cancel or Escape. current prefills the field.
export function askPhotoLink(current, save) {
  return new Promise((resolve) => {
    const previous = document.activeElement;
    const input = h('input', { type: 'text', id: 'photo-link-input', inputmode: 'url', autocomplete: 'off', autocapitalize: 'none', spellcheck: 'false',
      value: current || '' });
    const status = h('div', { 'aria-live': 'polite' });
    const go = h('button', { class: 'btn primary', type: 'button', onclick: submit }, 'Save Link');
    const cancel = h('button', { class: 'btn ghost', type: 'button', onclick: () => done(false) }, 'Cancel');
    async function submit() {
      const r = photoLinkCheck(input.value);
      if (r.error) { show(status, message(r.error, 'error')); input.focus(); return; }
      go.disabled = true;
      try { await save(r.url); done(true); } catch (e) {
        go.disabled = false;
        show(status, message(e.message, 'error'));
      }
    }
    const box = h('div', { class: 'notice', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'photo-link-title' },
      h('h2', { id: 'photo-link-title' }, 'Paste Image Link'),
      h('p', { class: 'sub' }, sentence('The photo loads from that address each time it shows, and nothing is stored on this server') + ' ' + sentence('Only http and https links work')),
      h('label', { class: 'field', for: 'photo-link-input' }, h('span', null, 'Image link'), input),
      status,
      h('div', { class: 'row wrap' }, go, cancel));
    const overlay = h('div', { class: 'overlay' }, box);
    function onKey(e) {
      if (e.key === 'Escape') { e.preventDefault(); done(false); return; }
      if (e.key === 'Enter' && document.activeElement === input) { e.preventDefault(); submit(); return; }
      if (e.key !== 'Tab') return;
      const items = [input, go, cancel].filter((x) => !x.disabled);
      const i = items.indexOf(document.activeElement);
      e.preventDefault();
      items[(i + (e.shiftKey ? items.length - 1 : 1) + items.length) % items.length].focus();
    }
    function done(ok) {
      document.removeEventListener('keydown', onKey, true);
      overlay.remove();
      if (previous && previous.focus && document.body.contains(previous)) previous.focus();
      resolve(ok);
    }
    document.addEventListener('keydown', onKey, true);
    document.body.appendChild(overlay);
    input.focus();
  });
}

// Run one photo menu action (recipecards.js photoMenuItems) on a recipe the user can edit. Resolves the text to show when something
// changed (the recipe object is updated in place), or '' when the user cancelled or the action shows its own toast (Remove Photo,
// with Undo; then undone() repaints after Undo and the caller repaints at once). Throws an Error with a message for the user.
export async function recipePhotoAction(key, meal, say, undone) {
  if (key === 'photo-upload' || key === 'photo-take') return (await choosePhoto(meal, 'meal', say, key === 'photo-take')) ? 'Photo saved.' : '';
  if (key === 'photo-link') {
    const saved = await askPhotoLink(meal.photo_url, async (url) => { meal.photo_url = (await api.patchMeal(meal.id, { photo_url: url })).photo_url; });
    if (!saved) return '';
    return meal.photo_url && photosOn() && photoUrl(meal.photo) ? 'Link saved. The uploaded photo still shows first.' : 'Photo link saved.';
  }
  if (key === 'photo-remove') {  // an upload is deleted (which clears the link too), else the link is cleared
    const upload = photosOn() && meal.photo;
    removeLater(meal, ['photo', 'photo_url'], () => (upload ? api.deleteMealPhoto(meal.id) : api.patchMeal(meal.id, { photo_url: null })), undone || (() => {}));
    return PHOTO_REMOVED;
  }
  return '';
}

// Photo in a recipe card's menu (phase 4, audit P12): one small dialog with the same choices as the hero's menu (Upload Photo, Take
// Photo, Paste Image Link, Remove Photo). Resolves what recipePhotoAction resolves, or '' on Cancel or Escape.
export function photoChooser(meal, say, undone) {
  return new Promise((resolve) => {
    const previous = document.activeElement;
    const btns = photoMenuItems(meal, photosOn()).map((it) => h('button', { class: 'btn' + (it.danger ? ' danger-text' : ''), type: 'button',
      onclick: () => { done(); resolve(recipePhotoAction(it.key, meal, say, undone)); } }, it.label));
    const cancel = h('button', { class: 'btn ghost', type: 'button', onclick: () => { done(); resolve(''); } }, 'Cancel');
    const all = [...btns, cancel];
    const box = h('div', { class: 'notice photo-chooser', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'photo-chooser-title' },
      h('h2', { id: 'photo-chooser-title' }, photoButtonLabel(meal, photosOn())),
      h('div', { class: 'stack' }, all));
    const overlay = h('div', { class: 'overlay' }, box);
    function onKey(e) {
      if (e.key === 'Escape') { e.preventDefault(); done(); resolve(''); return; }
      if (e.key !== 'Tab') return;
      const i = all.indexOf(document.activeElement);
      e.preventDefault();
      all[(i + (e.shiftKey ? all.length - 1 : 1) + all.length) % all.length].focus();
    }
    function done() {
      document.removeEventListener('keydown', onKey, true);
      overlay.remove();
      if (previous && previous.focus && document.body.contains(previous)) previous.focus();
    }
    document.addEventListener('keydown', onKey, true);
    document.body.appendChild(overlay);
    all[0].focus();
  });
}

// The hero at the top of the recipe screen: the photo full width (cover, at most about 40vh tall; an upload, else a pasted link)
// or the placeholder, with an Add Photo (or Change Photo) menu over its corner for editors: Upload Photo, Take Photo, Paste Image
// Link and Remove Photo. Shown while photos are on, or when the recipe has a link, or for an editor (so a link can be pasted
// with photos off). A link that fails to load shows the placeholder.
// Audit 2 (screen P8): with no photo there is no band at all; Add Photo lives in the recipe's More menu, and the hero comes back once a
// photo is added (the returned node's repaint()).
export function photoHero(meal, canEdit) {
  const box = h('div', { class: 'hero' });
  const status = h('div', { 'aria-live': 'polite' });
  const wrap = h('div', { class: 'hero-wrap' }, box, status);
  let failed = false;
  function paint(focus) {
    clear(box);
    const p = failed ? null : recipePhotoSrc(meal, photosOn());
    box.className = 'hero';
    box.hidden = !p;
    if (!p) return;
    box.appendChild(h('div', { class: 'hero-box' }, h('img', { referrerpolicy: p.link ? 'no-referrer' : null, src: p.src, alt: photoAlt(meal.name), decoding: 'async',
      onerror: () => { failed = true; paint(false); } })));
    if (!canEdit) return;
    const label = photoButtonLabel(meal, photosOn());
    const menu = menuButton(box, photoMenuItems(meal, photosOn()), label, act, { btnClass: 'btn hero-btn', wrapClass: 'hero-menu', title: label, face: label });
    box.appendChild(h('div', { class: 'hero-actions' }, menu));
    if (focus) menu.querySelector('button').focus();
  }
  async function act(key) {
    show(status, null);
    try {
      const text = await recipePhotoAction(key, meal, (t) => show(status, message(t)), () => { failed = false; paint(true); });
      if (!text) return;
      failed = false;
      show(status, null);
      if (text !== PHOTO_REMOVED) toast(text);  // Remove Photo shows its own toast with Undo
      paint(true);
    } catch (e) { show(status, message(e.message, 'error')); }
  }
  paint(false);
  wrap.repaint = (focus) => { failed = false; paint(focus); };
  return wrap;
}

// The Photo section of the recipe screen and the food form. kind: 'food' or 'meal'. item: { id, name, photo }.
// canEdit adds Add Photo (or Replace Photo) and Remove Photo; the server checks the owner or admin rule again.
// Returns null when photos are off.
export function photoSection(item, kind, canEdit, onChange) {
  if (!photosOn()) return null;
  const box = h('div', { class: 'photo-section' });
  const status = h('div', { 'aria-live': 'polite' });
  function paint(focus) {
    clear(box);
    const fig = photoFigure(item);
    if (fig) box.appendChild(fig);
    box.hidden = !fig && !canEdit;
    if (!canEdit) return;
    const add = h('button', { class: 'btn', type: 'button', onclick: choose }, item.photo ? 'Replace Photo' : 'Add Photo');
    const del = item.photo ? h('button', { class: 'btn danger-text', type: 'button', onclick: drop }, 'Remove Photo') : null;
    box.appendChild(h('div', { class: 'row wrap' }, add, del));
    if (focus) add.focus();
  }
  async function choose() {
    try {
      if (!(await choosePhoto(item, kind, (t) => show(status, message(t))))) return;
      show(status, null);
      toast('Photo saved.');
      paint(true);
      if (onChange) onChange(item.photo);
    } catch (e) { show(status, message(e.message, 'error')); }
  }
  function drop() {
    show(status, null);
    removeLater(item, ['photo'], () => (kind === 'food' ? api.deleteFoodPhoto(item.id) : api.deleteMealPhoto(item.id)),
      () => { paint(true); if (onChange) onChange(item.photo); });
    paint(true);
    if (onChange) onChange(null);
  }
  paint(false);
  return h('div', null, h('h2', null, 'Photo'), box, status);
}

// Import Recipe review: offer the imported screenshots as the recipe photo. draft.photoFiles are the chosen Files;
// draft.photoBlob holds the cropped choice until Save Recipe uploads it.
export function importPhotoChoice(draft) {
  if (!photosOn() || !draft.photoFiles || !draft.photoFiles.length) return null;
  const box = h('div');
  const status = h('div', { 'aria-live': 'polite' });
  let preview = null;
  function paint(focus) {
    clear(box);
    if (preview) { URL.revokeObjectURL(preview); preview = null; }
    if (draft.photoBlob) {
      preview = URL.createObjectURL(draft.photoBlob);
      const change = h('button', { class: 'btn', type: 'button', onclick: () => { draft.photoBlob = null; paint(true); } }, 'Do Not Use a Photo');
      box.appendChild(h('div', { class: 'photo-frame' }, h('div', { class: 'photo-box' }, h('img', { src: preview, alt: 'Chosen recipe photo' }))));
      box.appendChild(h('div', { class: 'row wrap' }, change));
      if (focus) change.focus();
      return;
    }
    const many = draft.photoFiles.length > 1;
    const btns = draft.photoFiles.map((file, i) => h('button', { class: 'btn', type: 'button',
      'aria-label': many ? 'Use Photo ' + (i + 1) + ' As Recipe Photo' : null, onclick: async () => {
        try {
          const blob = await cropPhoto(file, 'Use As Recipe Photo');
          if (blob) { draft.photoBlob = blob; paint(true); }
        } catch (e) { show(status, message('That photo could not be opened.', 'error')); }
      } }, many ? 'Use Photo ' + (i + 1) : 'Use As Recipe Photo'));
    box.appendChild(h('div', { class: 'row wrap' }, btns));
    if (focus) btns[0].focus();
  }
  paint(false);
  return h('div', null, h('h2', null, 'Recipe Photo'),
    h('p', { class: 'sub' }, 'Optional. Use a screenshot as the recipe photo and crop it to the dish.'), box, status);
}
