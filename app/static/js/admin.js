import { api } from './api.js';
import { toast } from './toast.js';
import { sentence } from './util.js';
import { h, clear, field, message, show, extLink, stickyActions } from './dom.js';
import { loadPhotoConfig } from './photo.js';
import {
  sourceLabel, userName, userBadges, initialValue, buildChanges, shownSpec, ADMIN_BASIC, SIGNIN_SPECS, CLAUDE_SPECS, FOOD_SPECS, PHOTO_SPECS, envRows, testLine, logLine, setupError,
  PRICING_URL, PRICING_LINK_TEXT,
} from './adminutil.js';

const bool = (v) => !!v;
let changed = () => {};  // set by renderAdmin: refreshes the Activity list after any change

// ---------- config fields ----------

// One setting. Returns {el, state}. state.value is what the user typed, state.revert and state.clear are the buttons.
function configField(spec, item, extra) {
  const st = { value: initialValue(spec, item), revert: false, clear: false };
  const hint = h('p', { class: 'src' });
  const id = 'cfg-' + spec.key;
  let control;
  const paintHint = () => {
    const bits = [];
    const src = sourceLabel(item.source);
    if (src) bits.push(src);
    if (spec.kind === 'secret' && item.unreadable) bits.push('The stored value could not be read');
    if (st.revert) bits.push('Will use the default when you save');
    if (st.clear) bits.push('Will be cleared when you save');
    hint.textContent = bits.join('. ');
  };
  const useDefault = item.source === 'database' ? h('button', { class: 'link-btn', type: 'button', onclick: () => {
    st.revert = true; st.clear = false;
    if (control.type === 'checkbox') control.disabled = true; else { control.value = ''; control.disabled = true; }
    undo.hidden = false; useDefault.hidden = true; paintHint();
  } }, 'Use Default') : null;
  const undo = h('button', { class: 'link-btn', type: 'button', hidden: true, onclick: () => {
    st.revert = false; control.disabled = false;
    if (control.type === 'checkbox') control.checked = bool(initialValue(spec, item)); else control.value = initialValue(spec, item);
    st.value = initialValue(spec, item);
    undo.hidden = true; if (useDefault) useDefault.hidden = false; paintHint();
  } }, 'Undo');

  let el;
  if (spec.kind === 'bool') {
    control = h('input', { type: 'checkbox', id, checked: bool(st.value), 'aria-describedby': id + '-src' });
    control.addEventListener('change', () => { st.value = control.checked; });
    el = h('div', { class: 'switch-row' }, h('label', { for: id }, control, h('span', null, spec.label)));
  } else if (spec.kind === 'secret') {
    control = h('input', { type: 'password', id, autocomplete: 'off', autocapitalize: 'none', spellcheck: 'false',
      placeholder: item.set ? 'Saved' : 'Not set', 'aria-describedby': id + '-src' });
    control.addEventListener('input', () => { st.value = control.value; if (control.value) { st.clear = false; paintHint(); } });
    const clearBtn = item.set ? h('button', { class: 'btn', type: 'button', onclick: () => {
      st.clear = true; control.value = ''; st.value = ''; paintHint();
    } }, 'Clear') : null;
    el = h('div', { class: 'field' }, h('label', { for: id }, h('span', null, spec.label)),
      h('div', { class: 'row' }, control, clearBtn));
  } else {
    const num = spec.kind === 'int' || spec.kind === 'price';
    control = h('input', { type: 'text', id, value: st.value, autocomplete: 'off', autocapitalize: 'none', spellcheck: 'false',
      inputmode: num ? 'decimal' : null, placeholder: spec.placeholder, 'aria-describedby': id + '-src' });
    control.addEventListener('input', () => { st.value = control.value; });
    el = h('div', { class: 'field' }, h('label', { for: id }, h('span', null, spec.label)), control);
  }
  hint.id = id + '-src';
  paintHint();
  el.appendChild(h('div', { class: 'src-row' }, hint, useDefault, undo));
  if (spec.hint) {  // the defaults and what the setting does, read out with the control
    el.appendChild(h('p', { class: 'sub', id: id + '-hint' }, spec.hint,
      spec.link ? [' See the ', extLink(PRICING_URL, PRICING_LINK_TEXT), '.'] : null));
    control.setAttribute('aria-describedby', id + '-src ' + id + '-hint');
  }
  if (extra) el.appendChild(extra);
  return { el, state: st, control };
}

// Every config field of the page in one form with one Save (v103). field(key) builds (once) and returns that setting's node, or
// null when it is not shown (adminutil.js shownSpec), so sections can place their fields anywhere. onSaved(cfg, text) repaints.
function configForm(cfg, onSaved) {
  const status = h('div', { 'aria-live': 'polite' });
  const specs = [...SIGNIN_SPECS, ...CLAUDE_SPECS, ...FOOD_SPECS, ...PHOTO_SPECS];
  const fields = {};
  const field = (key) => {
    const spec = specs.find((x) => x.key === key);
    if (!spec || !shownSpec(spec, cfg)) return null;
    if (!fields[key]) fields[key] = configField(spec, cfg.settings[key]);
    return fields[key].el;
  };
  const save = async () => {
    const states = {};
    for (const k of Object.keys(fields)) states[k] = fields[k].state;
    const r = buildChanges(specs.filter((x) => fields[x.key]), cfg.settings, states);
    if (r.error) { show(status, message(r.error, 'error')); return; }
    if (!Object.keys(r.changes).length) { show(status, null); toast('Nothing to change.'); return; }
    try {
      const next = await api.adminSaveConfig(r.changes);
      changed();
      if ('allow_photos' in r.changes || 'photo_max_mb' in r.changes) loadPhotoConfig(true);
      onSaved(next, 'Saved.');
    } catch (err) { show(status, message(err.message, 'error')); }
  };
  return { field, fields, save, status };
}

// ---------- sections ----------

function signInSection(cfg, form) {
  const uri = cfg.oidc_redirect_uri;
  const copyStatus = h('span', { class: 'src', 'aria-live': 'polite' });
  const copy = uri ? h('button', { class: 'btn', type: 'button', onclick: async () => {
    try { await navigator.clipboard.writeText(uri); copyStatus.textContent = 'Copied.'; } catch (e) { copyStatus.textContent = 'Press and hold the address to copy it.'; }
  } }, 'Copy') : null;
  const redirect = h('div', { class: 'redirect' },
    h('h3', null, 'Redirect URI'),
    uri ? h('div', { class: 'row wrap' }, h('code', { class: 'uri' }, uri), copy, copyStatus) : null,
    cfg.oidc_redirect_uri_warning ? message(cfg.oidc_redirect_uri_warning, 'error') : null,
    h('p', { class: 'sub' }, 'Paste this into authentik. In authentik do the following.'),
    h('ul', { class: 'checklist' }, cfg.authentik_checklist.map((t) => h('li', null, sentence(t)))));
  const testOut = h('div', { 'aria-live': 'polite' });
  const lastTest = h('p', { class: 'src' }, testLine(cfg.oidc_test));
  const nodes = SIGNIN_SPECS.map((sp) => form.field(sp.key));
  const test = h('button', { class: 'btn', type: 'button', onclick: async (e) => {
    const b = e.currentTarget;
    b.disabled = true;
    show(testOut, message('Testing...'));
    try {
      const body = {};
      const iss = form.fields.oidc_issuer, cid = form.fields.oidc_client_id;
      if (!iss.state.revert && iss.state.value.trim()) body.issuer = iss.state.value.trim();
      if (!cid.state.revert && cid.state.value.trim()) body.client_id = cid.state.value.trim();
      const r = await api.adminTestOidc(body);
      show(testOut, message((r.ok ? 'Works. ' : 'Failed. ') + sentence(r.message), r.ok ? '' : 'error'));
      const fresh = await api.adminConfig();
      lastTest.textContent = testLine(fresh.oidc_test);
    } catch (err) { show(testOut, message(err.message, 'error')); }
    b.disabled = false;
  } }, 'Test Connection');
  return h('section', { class: 'admin-sec' }, h('h2', null, 'Sign-In'),
    h('p', { class: 'sub' }, 'Local password sign-in and single sign-on (OpenID Connect).'),
    nodes, h('h3', null, 'Test'), h('div', { class: 'row wrap' }, test), testOut, lastTest, redirect);
}

function serverSection(cfg) {
  const rows = envRows(cfg.environment);
  return h('section', { class: 'admin-sec' }, h('h2', null, 'Server Info'),
    h('p', { class: 'sub' }, 'These are set in your .env or compose file and need a restart to change.'),
    cfg.warnings.length ? h('ul', { class: 'warnings' }, cfg.warnings.map((w) => h('li', null, sentence(w)))) : null,
    h('dl', { class: 'env' }, rows.map(([k, v]) => [h('dt', null, k), h('dd', null, v)]).flat()));
}

// ---------- users ----------

function userRow(u, me, onChange) {
  let open = false;
  let user = u;
  const li = h('li', { class: 'user' });
  const panelId = 'user-panel-' + u.id;

  async function patch(body, okText, panelStatus) {
    try {
      user = await api.adminPatchUser(user.id, body);
      onChange(user);
      changed();
      paint();
      const st = li.querySelector('.user-status');
      if (st) show(st, null);
      toast(okText || 'Saved.');
    } catch (err) { show(panelStatus, message(err.message, 'error')); }
  }

  function panel() {
    const status = h('div', { class: 'user-status', 'aria-live': 'polite' });
    const name = field('Name', { value: user.display_name || '', autocomplete: 'off' });
    const email = field('Email', { value: user.email || '', type: 'text', inputmode: 'email', autocomplete: 'off', autocapitalize: 'none' });
    const profile = h('form', { onsubmit: (e) => { e.preventDefault(); patch({ display_name: name.input.value, email: email.input.value }, 'Saved.', status); } },
      name, email, h('button', { class: 'btn', type: 'submit' }, 'Save Name and Email'));
    const pw = field('New Password', { type: 'password', autocomplete: 'new-password', minlength: '8' });
    const reset = h('form', { onsubmit: (e) => {
      e.preventDefault();
      const bad = setupError('x', pw.input.value);
      if (bad) { show(status, message(bad, 'error')); return; }
      patch({ password: pw.input.value }, 'Password changed. They are signed out everywhere.', status);
    } }, pw, h('button', { class: 'btn', type: 'submit' }, 'Reset Password'));
    const act = (label, body, okText) => h('button', { class: 'btn', type: 'button', onclick: () => patch(body, okText, status) }, label);
    const isSelf = me && me.id === user.id;
    return h('div', { class: 'user-panel', id: panelId },
      profile, reset,
      h('div', { class: 'row wrap' },
        user.admin_by_group ? null : act(user.is_admin ? 'Remove Admin' : 'Make Admin', { is_admin: !user.is_admin }),
        isSelf && !user.disabled ? null : act(user.disabled ? 'Enable' : 'Disable', { disabled: !user.disabled }),
        act(user.use_global_ai ? 'Turn Shared Claude Key Off' : 'Turn Shared Claude Key On', { use_global_ai: !user.use_global_ai }),
        user.sso_linked ? act('Disconnect SSO', { unlink_sso: true }, 'SSO disconnected.') : null),
      user.admin_by_group ? h('p', { class: 'sub' }, 'Admin role is managed by the authentik group.') : null,
      status);
  }

  function paint() {
    clear(li);
    const badges = userBadges(user);
    li.appendChild(h('button', { class: 'item-main user-head', type: 'button', 'aria-expanded': open ? 'true' : 'false', 'aria-controls': panelId, onclick: () => { open = !open; paint(); } },
      h('span', { class: 'item-title' }, userName(user)),
      h('span', { class: 'item-sub' }, user.email ? user.username + ' - ' + user.email : user.username),
      badges.length ? h('span', { class: 'pills' }, badges.map((b) => h('span', { class: 'pill' }, b))) : null));
    if (open) li.appendChild(panel());
  }
  paint();
  return li;
}

function addUserForm(onCreated) {
  const status = h('div', { 'aria-live': 'polite' });
  const username = field('Username', { autocomplete: 'off', autocapitalize: 'none', required: '' });
  const name = field('Name', { autocomplete: 'off' });
  const email = field('Email', { inputmode: 'email', autocomplete: 'off', autocapitalize: 'none' });
  const pass = field('Password', { type: 'password', autocomplete: 'new-password', required: '', minlength: '8' });
  const admin = h('input', { type: 'checkbox', id: 'new-admin' });
  const form = h('form', { onsubmit: async (e) => {
    e.preventDefault();
    const bad = setupError(username.input.value, pass.input.value);
    if (bad) { show(status, message(bad, 'error')); return; }
    try {
      const u = await api.adminCreateUser({ username: username.input.value.trim(), display_name: name.input.value.trim(),
        email: email.input.value.trim(), password: pass.input.value, is_admin: admin.checked });
      form.reset();
      changed();
      onCreated(u);
      show(status, null);
      toast('Added ' + userName(u) + '.');
    } catch (err) { show(status, message(err.message, 'error')); }
  } }, username, name, email, pass,
  h('div', { class: 'switch-row' }, h('label', { for: 'new-admin' }, admin, h('span', null, 'Administrator'))),
  status, h('button', { class: 'btn primary', type: 'submit' }, 'Add User'));
  return h('details', { class: 'guide add-user' }, h('summary', null, 'Add User'), h('div', { class: 'guide-group' }, form));
}

function usersSection(me) {
  const list = h('ul', { class: 'list' });
  const body = h('div');
  let users = [];
  const paint = () => {
    clear(list);
    users.forEach((u) => list.appendChild(userRow(u, me, (nu) => { users = users.map((x) => (x.id === nu.id ? nu : x)); })));
  };
  api.adminUsers().then((r) => { users = r.users; paint(); }).catch((e) => show(body, message(e.message, 'error')));
  return h('section', { class: 'admin-sec' }, h('h2', null, 'Users'), list, body,
    addUserForm((u) => { users = users.concat([u]); paint(); }));
}

function activitySection() {
  const box = h('div');
  const load = () => api.adminLog().then((r) => {
    if (!r.entries.length) { show(box, message('Nothing yet.')); return; }
    show(box, h('ul', { class: 'list log' }, r.entries.map((e) => {
      const l = logLine(e);
      return h('li', { class: 'log-row' }, h('span', { class: 'log-meta' }, l.when + ' - ' + l.who), h('span', { class: 'log-text' }, l.text));
    })));
  }).catch((e) => show(box, message(e.message, 'error')));
  load();
  changed = load;
  return h('section', { class: 'admin-sec' }, h('h2', null, 'Activity'), box);
}

// ---------- screen ----------

export async function renderAdmin(root, ctx) {
  const me = await api.me();
  if (!me.is_admin) { ctx.go('today', {}, true); return; }  // not mine: Today, as for any route I may not open
  const cfg0 = await api.adminConfig();
  const cfgBox = h('div');
  const advOpen = { v: false };
  // Rebuilds the config parts from fresh data (after Save). In view: the shared Claude key and limit, the USDA key and Allow Photos.
  // One Advanced fold holds Sign-In, the rest of Claude, Max Photo Size and Server Info. One Save Changes, sticky at the bottom.
  function paint(cfg, note) {
    clear(cfgBox);
    const form = configForm(cfg, (next, text) => paint(next, text));
    const pick = (specs, basic) => specs.filter((sp) => ADMIN_BASIC.includes(sp.key) === basic).map((sp) => form.field(sp.key));
    const basic = h('div', null,
      h('section', { class: 'admin-sec' }, h('h2', null, 'Claude'),
        h('p', { class: 'sub' }, 'The shared key and limit are used by everyone who has the shared key turned on.'), pick(CLAUDE_SPECS, true)),
      h('section', { class: 'admin-sec' }, h('h2', null, 'Food Data'),
        h('p', { class: 'sub' }, 'DEMO_KEY is rate limited. Get a free key at api.data.gov.'), pick(FOOD_SPECS, true)),
      h('section', { class: 'admin-sec' }, h('h2', null, 'Photos'),
        h('p', { class: 'sub' }, 'Photos are files in the photos folder next to the database, so back up that folder too.'), pick(PHOTO_SPECS, true)));
    const adv = h('details', { class: 'advanced', open: advOpen.v || null, ontoggle: (e) => { advOpen.v = e.currentTarget.open; } },
      h('summary', null, 'Advanced'),
      h('div', { class: 'adv-body' },
        signInSection(cfg, form),
        h('section', { class: 'admin-sec' }, h('h2', null, 'Claude Model and Features'), pick(CLAUDE_SPECS, false)),
        h('section', { class: 'admin-sec' }, h('h2', null, 'Photo Size'), pick(PHOTO_SPECS, false)),
        serverSection(cfg)));
    const btn = h('button', { class: 'btn primary', type: 'submit' }, 'Save Changes');
    cfgBox.appendChild(h('form', { class: 'admin-form', onsubmit: (e) => { e.preventDefault(); form.save(); } }, basic, adv,
      stickyActions(form.status, null, btn)));
    if (note) toast(note);
  }
  paint(cfg0);
  const users = usersSection(me);
  const activity = activitySection();
  // Order: Users, Activity, then the settings: Claude, Food Data, Photos, Advanced, and the sticky Save Changes.
  root.appendChild(h('section', { class: 'screen admin' },
    h('div', { class: 'bar' }, h('button', { class: 'btn ghost', type: 'button', onclick: ctx.back }, 'Back')),
    h('h1', null, 'Admin'), users, activity, cfgBox));
}
