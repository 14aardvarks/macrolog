import test from 'node:test';
import { sentence } from '../../app/static/js/util.js';
import assert from 'node:assert/strict';
import { urlCheck, urlImportOn, sourceLink, URL_MAX, reviewDraft, reviewBody } from '../../app/static/js/recipeimport.js';

test('urlCheck mirrors the server: http or https with a host, no credentials, no spaces or control characters, length cap', () => {
  assert.deepEqual(urlCheck('  https://example.com/pancakes?x=1#top '), { url: 'https://example.com/pancakes?x=1#top' });
  assert.deepEqual(urlCheck('HTTP://Example.com'), { url: 'HTTP://Example.com' });
  assert.deepEqual(urlCheck('https://example.com:8080/a'), { url: 'https://example.com:8080/a' });
  const bad = ['', '   ', 'ftp://example.com', 'javascript:alert(1)', 'file:///etc/passwd', 'https://', 'https://:80/',
    'https://user:pw@example.com', 'https://user@example.com', 'https://example.com/a b', 'https://example.com/\u0000',
    'https://example.com/\u007f', 'https://example.com/<x>', 'https://example.com/' + 'a'.repeat(URL_MAX)];
  for (const b of bad) assert.ok(urlCheck(b).error, JSON.stringify(b));
  assert.ok(urlCheck(null).error);
  const long = 'https://example.com/' + 'a'.repeat(URL_MAX - 20);
  assert.equal(long.length, URL_MAX);
  assert.deepEqual(urlCheck(long), { url: long });
  assert.match(urlCheck('https://u:p@x.org').error, /user name or password/);
  // Audit 2 import B8 and B9: Claude's fetch tool reads 250 characters at most, refused before anything is sent; bare addresses get https.
  assert.equal(URL_MAX, 250);
  assert.match(urlCheck('https://example.com/' + 'a'.repeat(260)).error, /up to 250 characters\. Paste the recipe text instead\./);
  assert.deepEqual(urlCheck('www.example.com/pancakes'), { url: 'https://www.example.com/pancakes' });
  assert.deepEqual(urlCheck('example.com/r'), { url: 'https://example.com/r' });
  for (const b of bad) assert.equal(sentence(urlCheck(b).error), urlCheck(b).error);
});

test('urlImportOn needs Claude for the user, recipe import and the URL switch', () => {
  assert.equal(urlImportOn({ enabled: true, features: { recipe: true, recipe_url: true } }), true);
  assert.equal(urlImportOn({ enabled: true, features: { recipe: true, recipe_url: false } }), false);
  assert.equal(urlImportOn({ enabled: true, features: { recipe: true } }), false);  // off unless the server says on
  assert.equal(urlImportOn({ enabled: true, features: { recipe: false, recipe_url: true } }), false);
  assert.equal(urlImportOn({ enabled: false, features: { recipe: true, recipe_url: true } }), false);
  assert.equal(urlImportOn(null), false);
});

test('sourceLink renders only http and https addresses, named by their site', () => {
  assert.deepEqual(sourceLink('https://www.example.com/pancakes'), { href: 'https://www.example.com/pancakes', text: 'example.com' });
  assert.deepEqual(sourceLink('http://blog.example.org/a?b=1'), { href: 'http://blog.example.org/a?b=1', text: 'blog.example.org' });
  for (const u of [null, '', 'javascript:alert(1)', 'data:text/html,x', 'ftp://example.com', '//example.com', 'https://']) assert.equal(sourceLink(u), null, String(u));
});

test('the review draft keeps the source address and the save body sends it', () => {
  const recipe = { name: 'Pancakes', servings: 4, ingredients: [{ text: '1 cup flour', amount: 1, unit: 'cup', name: 'flour', note: null }], steps: [], source_url: 'https://example.com/p' };
  const d = reviewDraft(recipe, { warnings: [] });
  assert.equal(d.sourceUrl, 'https://example.com/p');
  assert.equal(reviewBody(d).body.source_url, 'https://example.com/p');
  const plain = reviewDraft({ ...recipe, source_url: undefined });
  assert.equal(plain.sourceUrl, null);
  assert.ok(!('source_url' in reviewBody(plain).body));
});

import { inputKind } from '../../app/static/js/recipeimport.js';

test('Add Recipe has one box: a lone web address reads as a URL, anything else as text (phase 4)', () => {
  assert.equal(inputKind(' https://example.com/pancakes '), 'url');
  assert.equal(inputKind('HTTP://a.com/x?y=1'), 'url');
  assert.equal(inputKind(''), 'empty');
  assert.equal(inputKind('   '), 'empty');
  assert.equal(inputKind(null), 'empty');
  assert.equal(inputKind('https://a.com/x\n2 cups flour'), 'text');  // text that starts with a link stays text
  assert.equal(inputKind('2 cups flour'), 'text');
  assert.equal(inputKind('example.com/pancakes'), 'url');  // audit 2 import B9: bare addresses are addresses
  assert.equal(inputKind('www.example.com/pancakes'), 'url');
  assert.equal(inputKind('www.example.com'), 'url');
  assert.equal(inputKind('1/2 cup flour'), 'text');
  assert.equal(inputKind('salt.'), 'text');
  assert.equal(inputKind('ftp://a.com/x'), 'text');
});
