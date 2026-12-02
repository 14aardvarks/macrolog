import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { RECIPE_PURGE_DAYS, UNDO_MS, purgeDays, deletedNoticeText, restoredText, purgedText,
  deletedHint, deletedTitle, daysLeftText, sortDeleted, withoutDeleted, FOREVER_LABEL, FOREVER_AGAIN, FOREVER_ARM_MS, foreverAria,
  removedText, backText, deletedFoodText, removedFromListsText, PHOTO_REMOVED, PHOTO_KEPT } from '../../app/static/js/trash.js';

const texts = () => [deletedNoticeText('Toast'), restoredText('Toast'), purgedText('Toast'), deletedHint(), deletedTitle(2), daysLeftText(3),
  FOREVER_LABEL, FOREVER_AGAIN, foreverAria('Toast', true), removedText('Toast'), backText('Toast'), deletedFoodText('Toast'),
  removedFromListsText('Toast'), PHOTO_REMOVED, PHOTO_KEPT];

test('defaults: 30 days kept, the Undo notice about 10 seconds', () => {
  assert.equal(RECIPE_PURGE_DAYS, 30);
  assert.equal(UNDO_MS, 10000);
  assert.equal(purgeDays(14), 14);
  for (const bad of [undefined, null, 0, -3, 'x', NaN]) assert.equal(purgeDays(bad), 30);
});

test('notice texts, and Delete Forever as a two step button', () => {
  assert.equal(FOREVER_LABEL, 'Delete Forever');
  assert.equal(FOREVER_AGAIN, 'Tap Again to Delete');
  assert.equal(FOREVER_ARM_MS, 4000);
  assert.equal(foreverAria('Toast', false), 'Delete Toast Forever');
  assert.equal(foreverAria('Toast', true), 'Tap again to delete Toast forever. It cannot be restored.');
  assert.equal(removedText('Oatmeal'), 'Removed "Oatmeal".');
  assert.equal(backText('Oatmeal'), '"Oatmeal" is back.');
  assert.equal(PHOTO_REMOVED, 'Photo removed.');
  assert.equal(PHOTO_KEPT, 'Photo kept.');
  assert.equal(deletedNoticeText('Toast'), '"Toast" moved to Recently Deleted.');
  assert.equal(restoredText('Toast'), '"Toast" is back in your recipes.');
  assert.equal(purgedText('Toast'), '"Toast" was deleted for good.');
  assert.match(deletedHint(), /^Deleted recipes stay here for 30 days, then are removed for good\. /);
  assert.match(deletedHint(7), /for 7 days/);
  assert.equal(deletedTitle(2), 'Recently Deleted (2)');
  for (const t of texts()) assert.ok(!t.includes('—') && !t.includes(':'), 'em dash or colon: ' + t);
});

test('daysLeftText', () => {
  assert.equal(daysLeftText(30), '30 days left');
  assert.equal(daysLeftText(1), '1 day left');
  assert.equal(daysLeftText(0), 'Last day');
  assert.equal(daysLeftText(-2), 'Last day');
  assert.equal(daysLeftText(undefined), 'Last day');
  assert.equal(daysLeftText(2.7), '2 days left');
});

test('sortDeleted keeps newest first without changing the input, withoutDeleted drops one', () => {
  const list = [{ id: 1, deleted_at: '2026-11-01T10:00:00+00:00' }, { id: 2, deleted_at: '2026-11-12T10:00:00+00:00' },
    { id: 3, deleted_at: '2026-11-12T10:00:00+00:00' }];
  assert.deepEqual(sortDeleted(list).map((m) => m.id), [3, 2, 1]);
  assert.deepEqual(list.map((m) => m.id), [1, 2, 3]);
  assert.deepEqual(sortDeleted(null), []);
  assert.deepEqual(withoutDeleted(list, 2).map((m) => m.id), [1, 3]);
  assert.deepEqual(withoutDeleted(undefined, 2), []);
});

test('no screen asks with a browser dialog: deletes act at once with Undo, Delete Forever is a two step button', () => {
  const dir = new URL('../../app/static/js/', import.meta.url);
  for (const f of readdirSync(dir).filter((n) => n.endsWith('.js'))) {
    const src = readFileSync(new URL(f, dir), 'utf8');
    assert.ok(!/window\.confirm\(|\bconfirm\(/.test(src.replace(/confirm\.checked|const confirm =|confirm,/g, '')), f + ' uses confirm()');
    assert.ok(!/CONFIRM\b/.test(src), f + ' keeps a confirm text');
  }
  const recipes = readFileSync(new URL('recipes.js', dir), 'utf8');
  assert.match(recipes, /FOREVER_AGAIN/);
});
