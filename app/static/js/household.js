// Household (v111): who shares a Pantry. Shows the user's household (name, join code, members) with Create, Join and Leave,
// and for administrators every household with add and remove of any user (the same API as app/households.py).
// One household per user: creating or joining one while in another moves the user, so the screen says so before it happens.
import { api } from './api.js';
import { h, field, message, show, select } from './dom.js';
import { toast } from './toast.js';
import { plural } from './util.js';

export const CODE_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';  // households.CODE_CHARS: no 0/O, 1/I/L
export const CODE_LEN = 8;
export const MAX_NAME = 100;
export const NONE_TEXT = 'You are not in a household yet. Create one, or join one with the code a member gives you.';
export const CODE_HINT = 'Share this code with someone so they can join your household and its Pantry.';

// ---------- pure helpers (tests/ui/household.test.mjs) ----------

// A typed join code: capitals, no spaces or dashes ("abcd-2345" -> "ABCD2345").
export function normalizeCode(s) {
  return String(s || '').toUpperCase().replace(/[\s-]+/g, '');
}

// { code } or { error } for a typed join code.
export function checkCode(s) {
  const code = normalizeCode(s);
  if (!code) return { error: 'Type the join code.' };
  if (code.length !== CODE_LEN || [...code].some((ch) => !CODE_CHARS.includes(ch))) {
    return { error: 'A join code is ' + CODE_LEN + ' letters and numbers, like ABCD2345.' };
  }
  return { code };
}

// { name } or { error } for a new household's name.
export function checkName(s) {
  const name = String(s || '').trim();
  if (!name) return { error: 'Type a name for the household.' };
  if (name.length > MAX_NAME) return { error: 'A household name is at most ' + MAX_NAME + ' characters.' };
  return { name };
}

export const memberName = (m) => (m && (m.display_name || m.username)) || 'Unknown';

// "Arthur Household, 2 members".
export function householdSub(hh) {
  return hh ? hh.name + ', ' + plural((hh.members || []).length, 'member') : '';
}

// The note under Create and Join while already in a household: doing either moves the user out of it.
export function moveNote(hh) {
  return hh ? 'You will leave ' + hh.name + ' and move to the new household.' : '';
}

// Users an administrator may add to a household: everyone not already in it, by name.
export function addable(users, hh) {
  const inIt = new Set(((hh && hh.members) || []).map((m) => m.id));
  return (users || []).filter((u) => !inIt.has(u.id)).sort((a, b) => memberName(a).localeCompare(memberName(b)));
}

// ---------- shared bits ----------

function backBar(ctx) {
  return h('div', { class: 'bar' }, h('button', { class: 'btn ghost', type: 'button', onclick: ctx.back }, 'Back'));
}

function memberList(hh, meId, onRemove) {
  return h('ul', { class: 'hh-members' }, (hh.members || []).map((m) => h('li', null,
    h('span', null, memberName(m) + (m.id === meId ? ' (You)' : '')),
    onRemove ? h('button', { class: 'link-btn', type: 'button', 'aria-label': 'Remove ' + memberName(m) + ' from ' + hh.name,
      onclick: () => onRemove(m) }, 'Remove') : null)));
}

// Leave asks once more in place (no browser dialog): Leave Household, then Leave or Cancel.
function leaveBlock(hh, onLeave) {
  const box = h('div', { class: 'hh-leave' });
  const ask = () => show(box, h('div', { class: 'row' },
    h('span', { class: 'sub' }, 'Leave ' + hh.name + '? You will lose its Pantry until you join again.'),
    h('button', { class: 'btn danger-text', type: 'button', onclick: onLeave }, 'Leave'),
    h('button', { class: 'btn ghost', type: 'button', onclick: idle }, 'Cancel')));
  const idle = () => show(box, h('button', { class: 'btn', type: 'button', onclick: ask }, 'Leave Household'));
  idle();
  return box;
}

// ---------- screen ----------

export async function renderHousehold(root, ctx) {
  const me = ctx.user || {};
  const body = h('div', null);
  const status = h('div', { 'aria-live': 'polite' });
  root.appendChild(h('section', { class: 'screen household' }, backBar(ctx), h('h1', null, 'Household'), status, body));

  const run = async (fn, done) => {
    show(status, null);
    try { await fn(); if (done) toast(done); await paint(); } catch (err) { show(status, message(err.message, 'error')); }
  };

  async function paint() {
    const [hh, all, users] = await Promise.all([api.myHousehold(),
      me.is_admin ? api.adminHouseholds() : null, me.is_admin ? api.adminUsers().then((r) => r.users || []) : null]);
    show(body, h('div', null, mineCard(hh), createForm(hh), joinForm(hh), me.is_admin ? adminSection(all || [], users || []) : null));
  }

  function mineCard(hh) {
    if (!hh) return h('div', { class: 'pantry-card hh-mine', role: 'note' }, h('h2', null, 'No Household Yet'), h('p', null, NONE_TEXT));
    return h('div', { class: 'pantry-card hh-mine' },
      h('h2', null, hh.name), h('p', { class: 'sub' }, householdSub(hh)),
      memberList(hh, me.id),
      h('div', { class: 'hh-code' }, h('span', null, 'Join Code'), h('code', { class: 'join-code' }, hh.join_code || '')),
      h('p', { class: 'sub' }, CODE_HINT),
      leaveBlock(hh, () => run(() => api.leaveHousehold(hh.id), 'You left ' + hh.name + '.')));
  }

  function createForm(hh) {
    const name = field('Household Name', { autocomplete: 'off', maxlength: String(MAX_NAME) });
    const err = h('div', { 'aria-live': 'polite' });
    const submit = (e) => {
      e.preventDefault();
      const r = checkName(name.input.value);
      if (r.error) { show(err, message(r.error, 'error')); return; }
      run(() => api.createHousehold(r.name), 'Created ' + r.name + '.');
    };
    return h('form', { class: 'pantry-card hh-create', novalidate: '', onsubmit: submit }, h('h2', null, 'Create a Household'),
      name, hh ? h('p', { class: 'sub' }, moveNote(hh)) : null, err,
      h('button', { class: 'btn primary', type: 'submit' }, 'Create Household'));
  }

  function joinForm(hh) {
    const code = field('Join Code', { autocomplete: 'off', autocapitalize: 'characters', spellcheck: 'false', placeholder: 'ABCD2345' });
    const err = h('div', { 'aria-live': 'polite' });
    const submit = (e) => {
      e.preventDefault();
      const r = checkCode(code.input.value);
      if (r.error) { show(err, message(r.error, 'error')); return; }
      run(async () => { const j = await api.joinHousehold(r.code); toast('You joined ' + j.name + '.'); });
    };
    return h('form', { class: 'pantry-card hh-join', novalidate: '', onsubmit: submit }, h('h2', null, 'Join a Household'),
      code, hh ? h('p', { class: 'sub' }, moveNote(hh)) : null, err,
      h('button', { class: 'btn', type: 'submit' }, 'Join Household'));
  }

  // Administrators: every household, its members with Remove, and Add for any user (moving them out of their old one).
  function adminSection(all, users) {
    return h('div', { class: 'admin-sec hh-admin' }, h('h2', null, 'All Households'),
      h('p', { class: 'sub' }, 'As an administrator you can move anyone into or out of any household.'),
      all.length ? all.map((hh) => adminCard(hh, users)) : h('p', { class: 'sub' }, 'No households yet.'));
  }

  function adminCard(hh, users) {
    const choices = addable(users, hh);
    const pick = choices.length ? select([{ value: '', label: 'Choose a user' }, ...choices.map((u) => ({ value: String(u.id), label: memberName(u) }))], '',
      { 'aria-label': 'User to add to ' + hh.name }) : null;
    const add = () => {
      const uid = Number(pick.value);
      if (!uid) { show(status, message('Choose a user to add.', 'error')); return; }
      const u = choices.find((x) => x.id === uid);
      run(() => api.adminAddMember(hh.id, uid), 'Added ' + memberName(u) + ' to ' + hh.name + '.');
    };
    return h('div', { class: 'pantry-card hh-admin-card' }, h('h3', null, hh.name),
      h('p', { class: 'sub' }, householdSub(hh) + ' · Code ' + (hh.join_code || '')),
      (hh.members || []).length ? memberList(hh, me.id, (m) => run(() => api.adminRemoveMember(hh.id, m.id), 'Removed ' + memberName(m) + ' from ' + hh.name + '.')) : null,
      pick ? h('div', { class: 'row hh-add' }, pick, h('button', { class: 'btn', type: 'button', onclick: add }, 'Add')) : null);
  }

  await paint();
}
