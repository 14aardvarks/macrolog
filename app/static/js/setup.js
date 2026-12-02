import { api } from './api.js';
import { h, field, message, show, passwordField } from './dom.js';
import { setupError } from './adminutil.js';

// First-run screen. onDone(user) runs after the first administrator is created and signed in. Two fields (v89): the display name
// is the username (an admin can change it later under Admin, Users), and Show Password is an eye button inside the field.
export function renderSetup(root, onDone) {
  const user = field('Username', { autocomplete: 'username', autocapitalize: 'none', required: '' });
  const pass = passwordField('Password', { autocomplete: 'new-password', required: '', minlength: '8' });
  const status = h('div', { 'aria-live': 'polite' });
  const form = h('form', { onsubmit: async (e) => {
    e.preventDefault();
    const bad = setupError(user.input.value, pass.input.value);
    if (bad) { show(status, message(bad, 'error')); return; }
    show(status, null);
    try {
      const me = await api.setup({ username: user.input.value.trim(), password: pass.input.value });
      await onDone(me);
    } catch (err) { show(status, message(err.message, 'error')); }
  } }, user, pass,
  status, h('button', { class: 'btn primary', type: 'submit' }, 'Create Account'));
  root.appendChild(h('section', { class: 'screen login' }, h('h1', null, 'Macrolog'),
    h('p', { class: 'sub' }, 'Welcome to Macrolog. Create the first admin account.'), form));
}
