// Phone library behaviour with a fake watch connection: node test/test_library.js
var assert = require('assert');
var path = require('path');
var T = require('../src/pkjs/text');
var anchor = require('../src/pkjs/anchor');

function fakeStorage() {
  var data = {};
  return { getItem: function (k) { return k in data ? data[k] : null; }, setItem: function (k, v) { data[k] = String(v); },
    removeItem: function (k) { delete data[k]; } };
}
var sent = [];
global.Pebble = { sendAppMessage: function (m, ok) { sent.push(m); setTimeout(ok, 0); } };
global.localStorage = fakeStorage();
var pk = path.join(__dirname, '..', 'src', 'pkjs');
var storage = require(path.join(pk, 'storage'));
var library = require(path.join(pk, 'library'));
var M = require(path.join(pk, 'messaging'));
var tick = function () { return new Promise(function (r) { setTimeout(r, 5); }); };

(async function () {
  // B1: the watch gets the 24 most recently opened books, newest first.
  var lib = [];
  for (var i = 1; i <= 30; i++) lib.push({ id: i, title: 'Book ' + i, total: 1000, pos: 0, added: i, opened: i === 3 ? 9999 : i });
  storage.saveLib(lib);
  library.sendLibrary();
  while (sent.length < 26) await tick();
  var items = sent.filter(function (m) { return m.Cmd === M.CMD.LIB_ITEM; });
  assert.strictEqual(items.length, 24);
  assert.deepStrictEqual(items.slice(0, 3).map(function (m) { return m.Id; }), [3, 30, 29]);
  assert.ok(items.every(function (m) { return m.Id === 3 || m.Id > 6; }), 'oldest books left off the watch');

  // B2: credentials stay on their own server, and off plain http when the source is https.
  storage.saveCfg({ sources: [{ url: 'https://books.example:8443/opds', user: 'u', pass: 'p' },
    { url: 'http://lan.local:8080/opds', user: 'v', pass: 'q' }] });
  assert.ok(library.headersFor('https://books.example:8443/get/1.epub').Authorization);
  assert.deepStrictEqual(library.headersFor('http://books.example:8443/get/1.epub'), {}, 'no downgrade');
  assert.deepStrictEqual(library.headersFor('https://elsewhere.example/x'), {});
  assert.ok(library.headersFor('http://lan.local:8080/get/2').Authorization);

  // R1: positions survive a change in the converted text.
  var oldText = 'Preface words here.\nChapter One\nIt was a bright cold day in April, and the clocks were striking thirteen.\nMore text follows here.';
  var newText = 'A new foreword that is longer than before, added by a newer converter.\nPreface words here.\n\nChapter One\nIt was a bright cold day in April, and the clocks were striking thirteen.\nMore text follows here.';
  var oldB = T.utf8Encode(oldText), newB = T.utf8Encode(newText);
  var at = oldText.indexOf('It was a bright');
  var snip = oldText.slice(at, at + 24);
  assert.strictEqual(anchor.reanchor(newB, oldB.length, at, snip), newText.indexOf('It was a bright'));
  // Snippet that spans a line break that became a space still matches.
  var at2 = oldText.indexOf('thirteen.');
  assert.strictEqual(anchor.reanchor(newB, oldB.length, at2, 'thirteen.\nMore text'), newText.indexOf('thirteen.'));
  // No snippet: same fraction, moved to a word start.
  var guess = anchor.reanchor(newB, oldB.length, at, '');
  assert.ok(guess > 0 && guess <= newB.length && (guess === 0 || newText[guess - 1] === ' ' || newText[guess - 1] === '\n'));
  var book = { id: 1, total: oldB.length, pos: at, posSnip: snip, bookmarks: [{ pos: at2, label: 'thirteen. More text', time: 1 }] };
  assert.ok(anchor.reanchorBook(book, newB));
  assert.strictEqual(book.pos, newText.indexOf('It was a bright'));
  assert.strictEqual(book.bookmarks[0].pos, newText.indexOf('thirteen.'));
  assert.strictEqual(book.posTotal, newB.length);
  assert.ok(book.syncDirty && book.posTime > 0);
  assert.ok(!anchor.reanchorBook(book, newB), 'nothing moves the second time');

  // The watch's snippet is stored with the position.
  storage.saveLib([{ id: 7, title: 'x', total: 500, pos: 0 }]);
  library.savePos(7, 120, 1000, 'first words here');
  var b7 = storage.loadLib()[0];
  assert.strictEqual(b7.pos, 120);
  assert.strictEqual(b7.posSnip, 'first words here');
  assert.strictEqual(b7.posTotal, 500);

  console.log('library ok');
  process.exit(0);
})().catch(function (e) { console.error(e); process.exit(1); });
