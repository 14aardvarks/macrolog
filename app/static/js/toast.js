// The one shared status bar (toast) of the app: a polite bar above the bottom nav (above a sticky action footer when one shows)
// that every screen uses for done notices ("Saved.", "Photo saved."), for Undo after a delete and for the photo prompt after a
// log. Errors stay inline next to what failed. Only one toast is up at a time: a new one closes the old one first.
// A plain notice stays TOAST_MS; one with Undo or another button stays UNDO_MS. The timer pauses while the pointer or keyboard
// focus is on the bar, and Escape closes it.
// opts.undo: async () => text. The Undo button runs it, then the bar shows the returned text (or "Undone.") for a moment.
// opts.action: { label, run: async (say) => text }. One more button (the photo prompt's Take Photo); say(t) shows progress.
// opts.commit: () => void. A change that waits for the toast (a photo removal): it runs when the bar closes without Undo, when the
// screen changes (closeOnLeave) or when the page is hidden. Undo drops it, so nothing reaches the server.
import { h } from './dom.js';
import { sentence } from './util.js';

export const TOAST_MS = 4000;
export const UNDO_MS = 10000;
export const AFTER_MS = 4000;  // how long the result of Undo or an action stays
export const UNDONE_TEXT = 'Undone.';

// How long a toast stays: longer when it has a button to reach.
export function toastMs(opts) {
  const o = opts || {};
  if (o.ms > 0) return o.ms;
  return o.undo || o.action ? UNDO_MS : TOAST_MS;
}

// The text after Undo: what the undo call returned, else "Undone.".
export function undoneText(r) {
  return typeof r === 'string' && r.trim() ? sentence(r) : UNDONE_TEXT;
}

let current = null;

// Closes the toast that is up, if any. A waiting change is sent (commit), unless drop is true.
export function closeToast(drop) {
  if (current) current.close(false, drop);
}

// Called when the screen changes: a toast whose change waits (commit) closes and sends it; Undo notices stay up.
export function settleToast() {
  if (current && current.waiting()) current.close(false);
}

if (typeof window !== 'undefined') window.addEventListener('pagehide', () => settleToast());

export function toast(text, opts) {
  const o = opts || {};
  closeToast();
  const textEl = h('span', { class: 'undo-text' }, sentence(text));
  const undoBtn = o.undo ? h('button', { class: 'btn', type: 'button', onclick: undo }, 'Undo') : null;
  const actBtn = o.action ? h('button', { class: 'btn', type: 'button', onclick: act }, o.action.label) : null;
  const closeBtn = h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Dismiss', onclick: () => close() }, '×');
  const bar = h('div', { class: 'undo-bar toast' + (o.kind ? ' ' + o.kind : ''), role: 'status', 'aria-live': 'polite' }, textEl, undoBtn, actBtn, closeBtn);
  let timer = null;
  let left = toastMs(o);
  let started = 0;
  let hovered = false;
  let focused = false;
  let commit = o.commit || null;
  let closed = false;
  const start = () => { if (closed || timer || hovered || focused) return; started = Date.now(); timer = setTimeout(() => close(), left); };
  const pause = () => { if (!timer) return; clearTimeout(timer); timer = null; left = Math.max(2000, left - (Date.now() - started)); };
  bar.addEventListener('mouseenter', () => { hovered = true; pause(); });
  bar.addEventListener('mouseleave', () => { hovered = false; start(); });
  bar.addEventListener('focusin', () => { focused = true; pause(); });
  bar.addEventListener('focusout', (e) => { if (!bar.contains(e.relatedTarget)) { focused = false; start(); } });
  bar.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.preventDefault(); close(true); } });
  const me = { close, say, waiting: () => !!commit && !closed, el: bar };
  function say(t) { textEl.textContent = sentence(t); }
  function close(refocus, drop) {
    if (closed) return;
    closed = true;
    if (timer) clearTimeout(timer);
    timer = null;
    const had = bar.contains(document.activeElement);
    bar.remove();
    if (current === me) { current = null; document.body.classList.remove('has-undo'); }
    const send = commit;
    commit = null;
    if (send && !drop) { try { send(); } catch (e) { /* the change stays undone; nothing to show once the bar is gone */ } }
    if ((refocus || had) && document.getElementById('main')) document.getElementById('main').focus({ preventScroll: true });
  }
  function after(t) {
    say(t);
    left = AFTER_MS;
    if (!bar.contains(document.activeElement)) focused = false;
    closeBtn.focus();
  }
  async function undo() {
    undoBtn.disabled = true;
    pause();
    const waiting = commit;
    commit = null;  // a waiting change is dropped, so nothing reaches the server
    try {
      const r = await o.undo();
      undoBtn.remove();
      if (actBtn) actBtn.remove();
      after(undoneText(r));
    } catch (e) {
      commit = waiting;
      say(e.message || 'Could not undo.');
      undoBtn.disabled = false;
    }
    start();
  }
  async function act() {
    actBtn.disabled = true;
    pause();
    try {
      const r = await o.action.run(say);
      if (r) { actBtn.remove(); after(r); } else { say(text); actBtn.disabled = false; }
    } catch (e) {
      say(e.message || 'Something went wrong.');
      actBtn.disabled = false;
    }
    start();
  }
  current = me;
  document.body.classList.add('has-undo');
  document.body.appendChild(bar);
  start();
  return me;
}
