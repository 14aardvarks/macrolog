import { api } from './api.js';
import { toast } from './toast.js';
import { h, clear, field, message, show, extLink, autoSave } from './dom.js';
import { claudeStatusLines, personalBody, personalHints, ssoView, showPrices, PRICING_URL, PRICING_LINK_TEXT, PRICE_SAMPLE } from './adminutil.js';
import { dollarText, sentence } from './util.js';

let seq = 0;
// A labelled box with its hint read out by screen readers.
function hinted(label, attrs, hint, link) {
  const id = 'ck-' + (++seq);
  const f = field(label, { ...attrs, 'aria-describedby': id });
  const box = h('div', { class: 'hinted' }, f, h('p', { class: 'sub field-hint', id }, hint, link ? [' See the ', extLink(PRICING_URL, PRICING_LINK_TEXT), '.'] : null));
  box.input = f.input;
  return box;
}

// The Claude key block in Settings, Advanced: which key is in use, plus the personal key, limit, model and prices. The key is
// write-only. Every box saves on its own (v101, dom.js autoSave): the key when it is pasted and the box is left, the others after
// a pause in typing. Remove Key acts at once.
export function renderClaudeSection(ai0, useGlobal) {
  const status = h('div', { 'aria-live': 'polite' });
  const lines = h('div');
  let ai = ai0;
  const paintLines = () => {
    const t = claudeStatusLines(ai, useGlobal);
    if (ai.key_source === 'global' && ai.price_known && ai.cost_this_month != null) t[0] += ' About ' + dollarText(ai.cost_this_month) + ' so far.';
    show(lines, h('div', null, t.map((x) => h('p', { class: 'sub' }, x))));
  };
  const key = field('Personal Claude Key', { type: 'password', autocomplete: 'off', autocapitalize: 'none', spellcheck: 'false',
    placeholder: ai.personal_key_set ? 'Saved' : 'Paste your key' });
  const hint = personalHints(ai);
  const cap = hinted('Your Monthly Request Limit', { inputmode: 'numeric', value: String(ai.personal_cap) }, hint.cap);
  const model = hinted('Model', { autocomplete: 'off', autocapitalize: 'none', spellcheck: 'false', value: ai.personal_model || '', maxlength: '100' }, hint.model);
  const price = (label, v, text, sample) => hinted(label, { inputmode: 'decimal', autocomplete: 'off', value: v == null ? '' : String(v), placeholder: sample }, text, true);
  const priceIn = price('Input Price (USD per Million Tokens)', ai.personal_price_in, hint.priceIn, PRICE_SAMPLE.in);
  const priceOut = price('Output Price (USD per Million Tokens)', ai.personal_price_out, hint.priceOut, PRICE_SAMPLE.out);
  const remove = h('button', { class: 'btn', type: 'button', hidden: !ai.personal_key_set, onclick: () => run(() => api.deleteAiKey(), 'Your key was removed.') }, 'Remove Key');

  // Sends whatever differs from the last saved state. Returns false when a box is not valid (nothing is sent then).
  async function saveNow() {
    const r = personalBody({ key: key.input.value, cap: cap.input.value, model: model.input.value,
      priceIn: priceIn.input.value, priceOut: priceOut.input.value }, ai);
    if (r.error) { show(status, message(r.error, 'error')); return false; }
    if (!r.body) { show(status, null); return true; }
    return run(() => api.putAiKey(r.body), r.body.key ? 'Saved. Your key is stored and never shown again.' : 'Saved.');
  }
  async function run(call, okText) {
    try {
      ai = await call();
      key.input.value = '';
      key.input.placeholder = ai.personal_key_set ? 'Saved' : 'Paste your key';
      remove.hidden = !ai.personal_key_set;
      paintLines();
      paintPrices();
      show(status, null);
      toast(okText);
      return true;
    } catch (err) { show(status, message(err.message, 'error')); return false; }
  }
  // Price boxes only for a model without a built in price, or while a price is saved (v103).
  const paintPrices = () => { priceBox.hidden = !showPrices(ai.personal_model_priced, ai.personal_price_in, ai.personal_price_out); };
  key.input.addEventListener('change', saveNow);  // the key saves once it is pasted and the box is left, never half typed
  [cap, model, priceIn, priceOut].forEach((f) => autoSave(f.input, saveNow));
  const priceBox = h('div', null, priceIn, priceOut);
  paintLines();
  paintPrices();
  return h('div', null, lines,
    h('form', { onsubmit: (e) => { e.preventDefault(); saveNow(); } }, key,
      h('p', { class: 'sub' }, 'A personal key bills your own Anthropic account and is used instead of the shared key.'),
      cap, h('p', { class: 'sub' }, 'The model applies only while your own key is in use. Known models price themselves.'), model, priceBox,
      h('div', { class: 'row wrap' }, remove)),
    status);
}

// The Sign-in block in Settings. Connect is a plain link; Disconnect posts to the server.
export function renderSignIn(cfg, me0) {
  const box = h('div');
  const status = h('div', { 'aria-live': 'polite' });
  let me = me0;
  function paint() {
    clear(box);
    const v = ssoView(cfg, me);
    if (v.state === 'off') return;
    box.appendChild(h('h3', null, 'Single Sign-On'));
    if (v.state === 'connect') {
      box.appendChild(h('p', { class: 'sub' }, 'Link your account to ' + (cfg.oidc_name || 'single sign-on') + ' to sign in without a password.'));
      box.appendChild(h('a', { class: 'btn', href: '/auth/oidc/link' }, 'Connect SSO'));
    } else {
      const off = h('button', { class: 'btn', type: 'button', disabled: !v.canDisconnect, 'aria-describedby': v.hint ? 'sso-hint' : null, onclick: async () => {
        try { me = await api.unlinkSso(); paint(); show(status, message('SSO disconnected.')); } catch (err) { show(status, message(err.message, 'error')); }
      } }, 'Disconnect');
      box.appendChild(h('p', { class: 'sub' }, 'Connected to SSO.'));
      box.appendChild(off);
      if (v.hint) box.appendChild(h('p', { class: 'sub', id: 'sso-hint' }, v.hint));
    }
    box.appendChild(status);
  }
  paint();
  return box;
}

// The hint under Full Claude Use. It states the default first.
export const FULL_CLAUDE_HELP = [
  'Off by default.',
  sentence('When on, Claude helps on its own when a search or a barcode finds nothing, fills blank nutrients on Refresh Nutrients '
    + 'and checks every line when a recipe is matched With Claude'),
  sentence('It needs a Claude key and stays inside the monthly request limit'),
].join(' ');

// Settings, Full Claude Use (settings.full_claude, per user, off by default). Saved at once. ai: /api/ai/status for the
// cost table; save(on) stores it and resolves the new settings.
export function renderFullClaude(settings, ai, save) {
  const box = h('input', { type: 'checkbox', id: 'full-claude', checked: settings.full_claude === true,
    'aria-describedby': 'full-claude-help' });
  const status = h('div', { 'aria-live': 'polite' });
  box.addEventListener('change', async () => {
    const want = box.checked;
    box.disabled = true;
    try { await save(want); show(status, null); toast(want ? 'Full Claude Use is on.' : 'Full Claude Use is off.'); }
    catch (err) { box.checked = !want; show(status, message(err.message, 'error')); }
    box.disabled = false;
  });
  return h('div', { class: 'switch-row full-claude' },
    h('label', { for: 'full-claude' }, box, h('span', null, 'Full Claude Use')),
    h('p', { class: 'sub', id: 'full-claude-help' }, FULL_CLAUDE_HELP),
    status);
}
