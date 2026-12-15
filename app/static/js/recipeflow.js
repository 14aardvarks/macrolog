// Add Recipe (was Import Recipe): the source (a web address, text or photos), then a short review. Save Recipe saves it at once with every
// ingredient as an unmatched line (zero nutrition until matched) and opens the recipe screen, where the ingredients are matched
// in place (js/ingrows.js, v77 issue #49). Matching is optional and never blocks saving.
import { api } from './api.js';
import { h, clear, field, message, show, extLink, unitControl } from './dom.js';
import { toJpeg } from './ai.js';
import { importPhotoChoice, loadPhotoConfig } from './photo.js';
import { stepsEditor } from './steps.js';
import { sentence, aiFeature, aiFeatureOff, CLAUDE_CAP_NOTE, unitPreviewText } from './util.js';
import {
  parseIngredientText, reviewDraft, reviewBody, blankRow, importUnitOptions, photoPick, reviewFlag, pkgNote, estimateNote, tidyAmountBox,
  urlCheck, urlImportOn, inputKind, sourceLink, readGate, fallbackName,
  NOTE_MAX, noteCheck, NOTE_LABEL, NOTE_HINT, NOTE_EXAMPLES, RERUN_LABEL, RERUN_TEXT, canRerun, rerunInput, claudeRead,
} from './recipeimport.js';

const MAX_TEXT = 20000;  // same as ai.RECIPE_TEXT_MAX on the server
const bar = (ctx) => h('div', { class: 'bar' }, h('button', { class: 'btn ghost', type: 'button', onclick: ctx.back }, 'Back'));

// ---------- step 1: source ----------

// Phase 4 (audit P9): one box for a web address or the recipe text, with Read. A web address goes to the URL import (when the
// administrator allows it), anything else to the text import. Photos opens the chooser and reading starts as soon as photos are
// picked. The note for Claude is folded away. Read Without Claude splits pasted lines locally; when Claude is not usable or at the
// monthly cap, Read does that on its own and the review says so. Start From Foods at the foot builds a recipe from foods instead.
// ctx.flow.input keeps { kind, text, url, files, note } for the visit, so Back from the review screen finds them again.
// params.rerun (Rerun With Notes on the review screen): the same screen with everything still filled in. The review in ctx.flow.draft
// is not replaced until the new read succeeds, so Back, Cancel and a failed read leave it exactly as it was.
export async function renderImport(root, ctx, params) {
  const rerun = !!(params && params.rerun && canRerun(ctx.flow.draft));
  const into = ctx.flow.target != null;  // v110: reading ingredients for a recipe that exists (Add Ingredients, Read a Recipe)
  if (rerun) Object.assign(ctx.flow.input, rerunInput(ctx.flow.input, ctx.flow.draft));
  const input = ctx.flow.input;
  let st = null;
  try { st = await api.aiStatus(); } catch (e) { st = { enabled: false }; }
  loadPhotoConfig();  // fresh for the review screen's Use As Recipe Photo
  const aiOn = aiFeature(st, 'recipe');
  const capped = aiOn && !(st.remaining > 0);  // at the monthly cap nothing is sent to Claude
  const claudeOk = aiOn && !capped;
  const urlOn = urlImportOn(st);
  const status = h('div', { 'aria-live': 'polite' });
  const area = h('textarea', { rows: '6', maxlength: String(MAX_TEXT), autocomplete: 'off', id: 'import-box', 'aria-describedby': 'import-help',
    placeholder: urlOn ? 'https://example.com/pancakes, or paste the recipe' : 'Paste the recipe or just its ingredient list' });
  area.value = input.kind === 'url' ? input.url || '' : input.text || '';
  area.addEventListener('input', () => { input.text = area.value; });
  const help = h('p', { class: 'sub', id: 'import-help' }, !aiOn
    ? (aiFeatureOff(st, 'recipe') ? 'Claude recipe import is turned off on this server' : 'Claude is not set up for you') + ', so Read puts each line on its own row.'
    : capped ? 'Monthly Claude limit reached, so Read puts each line on its own row.'
      : urlOn ? 'Claude reads a web address, a whole page of text or photos of the ingredient list.' : 'Claude reads a whole page of text or photos of the ingredient list.');
  const note = field(NOTE_LABEL, { autocomplete: 'off', value: input.note || '', maxlength: String(NOTE_MAX), 'aria-describedby': 'import-note-help' });
  note.input.addEventListener('input', () => { input.note = note.input.value; });
  const noteBox = h('details', { class: 'more import-note', open: rerun || !!input.note }, h('summary', null, 'Add a Note for Claude'),
    note, h('p', { class: 'sub', id: 'import-note-help' }, NOTE_HINT + ' ', NOTE_EXAMPLES));
  let chosen = input.files || [];  // the photos stay chosen when the screen comes back (Back from review, Rerun With Notes)
  const files = h('input', { type: 'file', accept: 'image/*', multiple: '', class: 'visually-hidden', onchange: onFiles });
  const fileList = h('p', { class: 'sub', 'aria-live': 'polite' });
  const paintFiles = () => {
    fileList.textContent = chosen.length ? chosen.length + (chosen.length === 1 ? ' photo, ' : ' photos, ') + chosen.map((f) => f.name).join(', ') : '';
    fileList.hidden = !chosen.length;
  };
  paintFiles();
  const photoNote = h('div', { 'aria-live': 'polite' });
  const readBtn = h('button', { class: 'btn primary import-read', type: 'button', onclick: readAny }, 'Read');
  const photosBtn = claudeOk ? h('label', { class: 'btn import-photos' }, 'Photos', files) : null;
  const splitBtn = claudeOk && !rerun ? h('button', { class: 'link-btn import-split', type: 'button', onclick: splitLocal }, 'Read Without Claude') : null;
  const cancelRerun = rerun ? h('button', { class: 'btn ghost', type: 'button', onclick: ctx.back }, 'Cancel') : null;
  // Audit 2 (import B1 to B4): one read at a time, tied to this screen. While Claude reads, Read, Photos, Read Without Claude and
  // Enter do nothing, a Cancel button stops the read, and leaving the screen cancels it (the cleanup below), so a result never
  // lands on another screen or over the review the person is already editing.
  const gate = readGate();
  let timer = null;
  let gone = false;
  const stopBtn = h('button', { class: 'btn ghost import-stop', type: 'button', hidden: true, onclick: () => { gate.cancel(); endRead(); show(status, message('Stopped. Nothing was read.')); readBtn.focus(); } }, 'Cancel');
  function startRead(what) {
    const signal = gate.start();
    if (!signal) return null;
    const t0 = Date.now();
    const tick = () => show(status, message(what + (Date.now() - t0 >= 3000 ? ', ' + Math.round((Date.now() - t0) / 1000) + ' s' : '') + '...'));
    tick();
    timer = setInterval(tick, 1000);
    paintBusy();
    return signal;
  }
  function endRead(signal) { if (signal) gate.end(signal); clearInterval(timer); timer = null; paintBusy(); }
  function paintBusy() {
    const on = gate.busy;
    readBtn.disabled = on;
    readBtn.textContent = on ? 'Reading' : 'Read';
    files.disabled = on;
    if (photosBtn) photosBtn.classList.toggle('disabled', on);
    if (splitBtn) splitBtn.disabled = on;
    stopBtn.hidden = !on;
  }

  function onFiles() {
    const pick = photoPick(Array.prototype.slice.call(files.files || []));
    files.value = '';
    if (!pick.files.length || gate.busy) return;
    chosen = pick.files;
    input.files = chosen;
    show(photoNote, pick.warning ? message(pick.warning, 'error') : null);
    paintFiles();
    sendPhotos();  // reading starts as soon as photos are picked
  }
  const done = (draft) => {
    if (gone) return;  // the screen was left: the answer is dropped, never shown over another screen
    ctx.flow.draft = draft;
    if (rerun) ctx.back();  // the review this rerun came from shows the new result in its place
    else ctx.go('importreview');
  };
  function splitLocal(auto) {
    if (gate.busy) return;
    const r = parseIngredientText(area.value);
    if (!r.ingredients.length) { show(status, message('Paste at least one ingredient line first.', 'error')); area.focus(); return; }
    input.kind = 'text';
    done(reviewDraft(r, { warnings: auto === true ? [sentence('Read without Claude, one ingredient per line')] : [] }));
  }
  // One Claude read: a failure shows inline here and the review (if any) stays as it was; only a result replaces it.
  async function read(kind, what, send, extra) {
    const signal = startRead(what);
    if (!signal) return;
    let out;
    try { out = await claudeRead(kind, note.input.value, (n) => send(n, signal), extra); } finally { endRead(signal); }
    if (!gate.keep(signal)) return;  // cancelled, or the screen was left

    if (out.error) { show(status, message(out.status === 429 ? CLAUDE_CAP_NOTE : out.error, 'error')); return; }
    done(out.draft);
  }
  // The note is checked first, so a request that would be refused is never sent.
  function noteOk() {
    const n = noteCheck(note.input.value);
    if (n.error) { noteBox.open = true; show(status, message(n.error, 'error')); note.input.focus(); }
    return !n.error;
  }
  async function readAny() {
    if (gate.busy) return;
    const text = area.value;
    const kind = inputKind(text);
    if (kind === 'empty') {
      if (chosen.length && input.kind === 'photos') { sendPhotos(); return; }  // Back from a photo review: Read sends the same photos
      show(status, message(urlOn ? 'Paste a web address or the recipe text first.' : 'Paste the recipe text first.', 'error'));
      area.focus();
      return;
    }
    if (kind === 'url') {
      if (!urlOn) { show(status, message(aiOn ? 'Reading a web address is off on this server. Paste the recipe text instead.' : 'Paste the recipe text instead of a web address.', 'error')); area.focus(); return; }
      if (capped) { show(status, message(CLAUDE_CAP_NOTE, 'error')); return; }
      const c = urlCheck(text);
      if (c.error) { show(status, message(c.error, 'error')); area.focus(); return; }
      if (!noteOk()) return;
      input.kind = 'url';
      input.url = c.url;
      await read('url', 'Claude is reading the page', (n, signal) => api.recipeFromUrl(c.url, n, signal));
      return;
    }
    if (!claudeOk) { splitLocal(true); return; }
    if (!noteOk()) return;
    input.kind = 'text';
    await read('text', 'Claude is reading the recipe', (n, signal) => api.recipeFromText(text, n, signal));
  }
  async function sendPhotos() {
    if (gate.busy || !chosen.length || !noteOk()) return;
    input.kind = 'photos';
    const forms = new FormData();
    try {
      for (let i = 0; i < chosen.length; i++) forms.append('images', await toJpeg(chosen[i]), 'recipe' + (i + 1) + '.jpg');
    } catch (e) { show(status, message(e.message, 'error')); return; }
    await read('photos', 'Claude is reading the photos', (n, signal) => { if (n) forms.append('note', n); return api.recipeFromPhotos(forms, signal); }, { photoFiles: chosen.slice() });  // offered as the recipe photo on review
  }
  area.addEventListener('keydown', (e) => { if (e.key === 'Enter' && inputKind(area.value) === 'url') { e.preventDefault(); readAny(); } });

  // Import B11: the note sits above Read and Photos, because photos are read the moment they are picked.
  root.appendChild(h('section', { class: 'screen import' }, bar(ctx), h('h1', null, rerun ? RERUN_LABEL : into ? 'Read a Recipe' : 'Add Recipe'),
    rerun ? h('p', { class: 'sub' }, RERUN_TEXT) : null,
    h('label', { class: 'field', for: 'import-box' }, h('span', null, urlOn ? 'Web address or recipe text' : 'Recipe text'), area),
    help,
    claudeOk ? noteBox : null,
    fileList, photoNote,
    h('div', { class: 'row wrap import-acts' }, readBtn, photosBtn, stopBtn, cancelRerun),
    splitBtn ? h('p', { class: 'import-alt' }, splitBtn) : null,
    status,
    rerun || into ? null : h('p', { class: 'import-alt import-foods' }, h('button', { class: 'link-btn', type: 'button', onclick: () => { input.text = ''; input.url = ''; input.note = ''; input.files = null; ctx.newRecipe(true); } }, 'Start From Foods'))));
  if (rerun) { noteBox.open = true; note.input.focus(); }
  return () => { gone = true; gate.leave(); clearInterval(timer); };
}

// ---------- step 1: review ----------

// "Source example.com" as a link that opens in a new tab, for http and https addresses only. Exported for the recipe screen.
export function sourceNode(url) {
  const l = sourceLink(url);
  if (!l) return null;
  const a = extLink(l.href, l.text);
  a.setAttribute('aria-label', 'Source, ' + l.text + ', opens in a new tab');
  return h('p', { class: 'sub source-line' }, 'Source ', a);
}

// One typical weight lookup per unit and name: the grams of one clove do not depend on how many.
const previewKey = (r) => String(r.unit || '').trim().toLowerCase() + '|' + String(r.name || '').trim().toLowerCase();

export function renderReview(root, ctx) {
  const draft = ctx.flow.draft;
  if (!draft) { ctx.go('import', {}, true); return; }
  const into = ctx.flow.target != null;  // v110: the lines are added to a recipe that exists, so no name, servings or photo here
  const status = h('div', { 'aria-live': 'polite' });
  if (!String(draft.name || '').trim()) draft.name = fallbackName(draft.sourceUrl, new Date());  // Save is never blocked on a name
  const name = field('Recipe name', { value: draft.name, autocomplete: 'off' });
  name.input.addEventListener('input', () => { draft.name = name.input.value; });
  const servings = field('Servings', { value: draft.servings, inputmode: 'decimal', autocomplete: 'off' });
  servings.input.addEventListener('input', () => { draft.servings = servings.input.value; });
  const list = h('ol', { class: 'review-lines' });
  const warns = (draft.warnings || []).map((w) => h('li', null, sentence(w)));

  // Phase 4 (audit P14): one compact line per ingredient. Amount and unit stay as fields on the line, so Claude's units can be checked
  // and fixed at a glance (weights and volumes, no unit for "to taste"; a row's older unit stays as an extra option). The name and note
  // read as plain text; tapping them opens the name, note and Remove for that one line. The fields write straight into the row, so
  // untouched ones keep exactly what Claude filled (amountBoxValue keeps the exact number until the amount text is edited). A package
  // or fuzzy unit with no printed size shows its typical weight under the line.
  let openRow = null;  // the row whose name and note are open
  function rowNode(r, i) {
    const n = i + 1;
    const input = (cls, label, attrs) => h('input', { type: 'text', class: 'review-in ' + cls, autocomplete: 'off', 'aria-label': label + ' of ingredient ' + n, ...attrs });
    const amount = input('review-amount', 'Amount', { value: r.amount == null ? '' : r.amount, inputmode: 'decimal', maxlength: '20' });
    const unit = unitControl(importUnitOptions(), String(r.unit == null ? '' : r.unit).trim(), { 'aria-label': 'Unit of ingredient ' + n });
    unit.classList.add('review-unit');
    const nameText = () => (String(r.name || '').trim() || 'Ingredient') + (String(r.note || '').trim() ? ', ' + r.note.trim() : '');
    const open = openRow === r;
    const textBtn = h('button', { class: 'review-text', type: 'button', 'aria-expanded': open ? 'true' : 'false', 'aria-label': 'Edit ingredient ' + n + ', ' + nameText(),
      onclick: () => { openRow = open ? null : r; paintRows(); const li = list.children[i]; const f = li && li.querySelector(open ? '.review-text' : '.review-name'); if (f) f.focus(); } },
    h('span', { class: 'review-name-text' }, String(r.name || '').trim() || 'Ingredient'), String(r.note || '').trim() ? h('span', { class: 'ing-note' }, ', ' + r.note.trim()) : null);
    const flag = h('p', { class: 'sub review-flag', id: 'flag-' + i });
    const paintFlag = () => {
      const t = reviewFlag(r);
      const p = t ? previews[previewKey(r)] : null;
      const weight = !t ? '' : p === undefined ? 'Looking up a typical weight' : p && p.grams && !p.reason ? unitPreviewText(p) : t;
      flag.textContent = [estimateNote(r), weight, pkgNote(r)].filter(Boolean).join('. ');
      flag.hidden = !flag.textContent;
    };
    flags[i] = paintFlag;
    const changed = () => { paintFlag(); lookupSoon(); };
    amount.addEventListener('input', () => { r.amount = amount.value; changed(); });
    amount.addEventListener('change', () => {  // words typed after the number: a measure becomes the unit, anything else the note
      if (!tidyAmountBox(r)) return;
      amount.value = r.amount;
      unit.value = r.unit;
      const t = textBtn.querySelector('.ing-note');
      if (t) t.textContent = ', ' + r.note; else if (r.note) textBtn.appendChild(h('span', { class: 'ing-note' }, ', ' + r.note));
      const nb = list.children[i] && list.children[i].querySelector('.review-note');
      if (nb) nb.value = r.note;
      changed();
    });
    unit.addEventListener('change', () => { r.unit = unit.value; changed(); });
    paintFlag();
    let editor = null;
    if (open) {
      const nm = input('review-name', 'Name', { value: r.name || '', placeholder: 'Ingredient', maxlength: '200' });
      const note = input('review-note', 'Note', { value: r.note || '', placeholder: 'Note', maxlength: '200' });
      nm.addEventListener('input', () => { r.name = nm.value; changed(); });
      note.addEventListener('input', () => { r.note = note.value; });
      const close = () => { openRow = null; paintRows(); const b = list.children[i] && list.children[i].querySelector('.review-text'); if (b) b.focus(); };
      [nm, note].forEach((x) => x.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === 'Escape') { e.preventDefault(); close(); } }));
      editor = h('div', { class: 'review-edit' }, nm, note,
        h('div', { class: 'row wrap' },
          h('button', { class: 'btn small', type: 'button', onclick: close }, 'Done'),
          h('button', { class: 'btn small ghost danger-text', type: 'button', 'aria-label': 'Remove ingredient ' + n + (r.name ? ', ' + r.name : ''),
            onclick: () => { draft.rows.splice(i, 1); openRow = null; paintRows(); const b = list.querySelector('li:nth-child(' + Math.min(i + 1, draft.rows.length) + ') .review-amount'); if (b) b.focus(); } }, 'Remove')));
    }
    return h('li', { class: 'review-row' + (open ? ' open' : '') },
      h('div', { class: 'review-fields' }, amount, unit, textBtn),
      editor,
      flag);
  }
  // Typical weights before saving, looked up once per unit and name and kept on the draft for the visit.
  const previews = draft.unitPreviews || (draft.unitPreviews = {});
  let flags = [];
  let timer = null;
  function lookupSoon() { clearTimeout(timer); timer = setTimeout(lookup, 300); }
  async function lookup() {
    const want = draft.rows.filter((r) => reviewFlag(r) && !(previewKey(r) in previews));
    const keys = [...new Set(want.map(previewKey))];
    if (!keys.length) return;
    const lines = keys.map((k) => { const r = want.find((x) => previewKey(x) === k); return { amount: 1, unit: r.unit, name: r.name }; });
    let out = null;
    try { out = (await api.unitsPreview(lines)).lines; } catch (e) { out = null; }
    keys.forEach((k, n) => { previews[k] = (out && out[n]) || {}; });  // a failure shows the plain reason
    flags.forEach((f) => f && f());
  }
  function paintRows(focusLast) {
    flags = [];
    clear(list);
    draft.rows.forEach((r, i) => list.appendChild(rowNode(r, i)));
    if (!draft.rows.length) list.appendChild(h('li', { class: 'sub' }, 'No ingredients yet.'));
    if (focusLast) { const last = list.querySelector('li:last-child .review-name') || list.querySelector('li:last-child .review-amount'); if (last) last.focus(); }
    lookup();
  }
  // v110: Add Ingredients sends the checked lines to the recipe (POST /api/recipes/{id}/lines); the method fills empty Steps.
  const addInto = async () => {
    const r = reviewBody({ ...draft, name: draft.name || 'Recipe', servings: '' });
    if (r.error) { show(status, message(r.error, 'error')); return; }
    save.disabled = true;
    show(status, message('Adding...'));
    let out;
    try { out = await api.addRecipeLines(ctx.flow.target, { ingredients: r.body.ingredients }); } catch (e) { save.disabled = false; show(status, message(e.message, 'error')); return; }
    if (r.body.steps.length && out.recipe && !(out.recipe.steps || []).length) {
      try { await api.patchMeal(ctx.flow.target, { steps: r.body.steps }); } catch (e) { /* the ingredients are in; steps can be added on the recipe screen */ }
    }
    ctx.flow.added(out.recipe || { id: ctx.flow.target });
  };
  const save = h('button', { class: 'btn primary review-save', type: 'button', onclick: async () => {
    if (into) { await addInto(); return; }
    const r = reviewBody(draft);
    if (r.error) { show(status, message(r.error, 'error')); if (!String(draft.name || '').trim()) name.input.focus(); return; }
    save.disabled = true;
    show(status, message('Saving...'));
    let meal;
    try { meal = await api.importMeal(r.body); } catch (e) { save.disabled = false; show(status, message(e.message, 'error')); return; }
    if (draft.photoBlob) {  // the recipe exists now; a failed photo upload never blocks it (Add Photo on the recipe screen)
      try { await api.mealPhoto(meal.id, draft.photoBlob); } catch (e) { /* the recipe is saved; the photo can be added later */ }
    }
    ctx.flow.saved(meal);
  } }, into ? 'Add Ingredients' : 'Save Recipe');
  const nSteps = (draft.steps || []).filter((x) => String(x).trim()).length;
  const steps = h('details', { class: 'more review-steps' }, h('summary', null, nSteps ? 'Steps (' + nSteps + ')' : 'Steps'),
    h('p', { class: 'sub' }, 'The method, in order. Steps are notes only and never change the nutrition.'),
    stepsEditor(draft));

  root.appendChild(h('section', { class: 'screen import review' }, bar(ctx), h('h1', null, into ? 'Check the Ingredients' : 'Check the Recipe'),
    h('p', { class: 'sub' }, sentence('Check the amounts and units, tap a name to change it, then ' + (into ? 'Add Ingredients' : 'Save Recipe'))),
    sourceNode(draft.sourceUrl),
    warns.length ? h('ul', { class: 'warnings' }, warns) : null,
    into ? null : h('div', { class: 'review-head' }, name, servings),
    h('h2', null, 'Ingredients'), list,
    h('button', { class: 'btn', type: 'button', onclick: () => { const r = blankRow(); draft.rows.push(r); openRow = r; paintRows(true); } }, 'Add Ingredient'),
    steps,
    into ? null : importPhotoChoice(draft),
    status,
    h('div', { class: 'row wrap review-foot' }, save,
      canRerun(draft) ? h('button', { class: 'btn', type: 'button', onclick: () => { ctx.go('import', { rerun: true }); } }, RERUN_LABEL) : null,
      h('button', { class: 'btn ghost', type: 'button', onclick: ctx.flow.cancel }, 'Cancel'))));
  paintRows();
}
