// Server-book ("NAS is the library") flow between two simulated phones, against a
// running legebble-server: node test/test_shelf.js [http://localhost:8098]
var assert = require('assert');
var path = require('path');
var base = process.argv[2] || 'http://localhost:8098';

// Minimal XMLHttpRequest on top of fetch (PebbleKit JS provides the real one).
global.XMLHttpRequest = function () { this.headers = {}; this.responseType = ''; };
XMLHttpRequest.prototype.open = function (m, u) { this.method = m; this.url = u; };
XMLHttpRequest.prototype.setRequestHeader = function (k, v) { this.headers[k] = v; };
XMLHttpRequest.prototype.getResponseHeader = function (h) { return this.resp ? this.resp.headers.get(h) : ''; };
XMLHttpRequest.prototype.send = function (body) {
  var x = this;
  fetch(x.url, { method: x.method, headers: x.headers, body: body }).then(function (r) {
    x.status = r.status; x.resp = r;
    return x.responseType === 'arraybuffer' ? r.arrayBuffer() : r.text();
  }).then(function (d) {
    if (x.responseType === 'arraybuffer') x.response = d; else x.responseText = d;
    x.onload();
  }, function () { x.onerror(); });
};

function phone() {
  var data = {};
  return { data: data, getItem: function (k) { return k in data ? data[k] : null; }, setItem: function (k, v) { data[k] = String(v); },
    removeItem: function (k) { delete data[k]; } };
}
function load(ls) {
  global.localStorage = ls;
  ['sync', 'storage', 'net', 'shelf'].forEach(function (m) { delete require.cache[require.resolve(path.join(__dirname, '..', 'src', 'pkjs', m))]; });
  return { sync: require('../src/pkjs/sync'), storage: require('../src/pkjs/storage'), shelf: require('../src/pkjs/shelf') };
}
var p = function (fn) { return new Promise(function (res, rej) { fn(function (e, v, w) { e ? rej(e) : res([v, w]); }); }); };
var p1 = function (fn) { return new Promise(function (res) { fn(res); }); };

(async function () {
  var feed = await (await fetch(base + '/pebble/all')).text();
  var hexes = feed.match(/\/book\/([0-9a-f]{12})\/text/g).map(function (s) { return s.slice(6, 18); });
  var href = base + '/book/' + hexes[0] + '/text', href2 = base + '/book/' + hexes[1] + '/text';
  var cfg = JSON.stringify({ sources: [{ type: 'legebble', name: 'Home', url: base + '/pebble', user: '', pass: '' }] });
  var A = phone(), B = phone();
  A.setItem('lp_cfg', cfg); B.setItem('lp_cfg', cfg);
  var clean = new Uint8Array(await (await fetch(base + '/book/' + hexes[0] + '/clean')).arrayBuffer());

  // Phone A opens a server book from the catalog: metadata only, no stored text.
  var a = load(A);
  assert.ok(a.shelf.isServerBook(href));
  assert.ok(!a.shelf.isServerBook('https://www.gutenberg.org/ebooks/84.epub'));
  var book = (await p(function (cb) { a.shelf.open(href, {}, cb); }))[0];
  assert.ok(book.server && book.shelf && book.total === clean.length && book.chapters.length > 0, 'opened with info');
  assert.ok(!Object.keys(A.data).some(function (k) { return /^lp_t_/.test(k); }), 'no book text in the library store');
  // Streamed window matches the server text.
  var r = await p(function (cb) { a.shelf.fetchRange(book, {}, 5000, 9000, cb); });
  assert.deepStrictEqual(Array.from(r[0].subarray(5000 - r[1], 9000 - r[1])), Array.from(clean.subarray(5000, 9000)));
  // The whole book lands in the current-book slot.
  await p(function (cb) { a.shelf.fetchAll(book, {}, cb); });
  assert.strictEqual(a.storage.getCurrent(book.key, book.total).length, clean.length);
  // Reading progress, then push.
  var lib = a.storage.loadLib(); lib[0].pos = 12345; lib[0].posTime = Date.now(); lib[0].syncDirty = true; a.storage.saveLib(lib);
  await p1(function (done) { a.sync.push(done); });

  // Phone B: the book appears on its shelf with A's position.
  var b = load(B);
  assert.ok(await p1(function (done) { b.sync.pull(done); }));
  var bl = b.storage.loadLib();
  var mine = bl.filter(function (x) { return x.key === book.key; })[0];
  assert.ok(mine && mine.server && mine.pos === 12345, 'shelf + position reached phone B');
  // B is missing chapters until it asks; ensureInfo fills them in.
  var filled = (await p(function (cb) { b.shelf.ensureInfo(mine, {}, cb); }))[0];
  assert.strictEqual(filled.chapters.length, book.chapters.length);

  // A removes it: it leaves B's shelf on the next pull.
  a = load(A);
  await p1(function (done) { a.sync.pushItems([{ key: book.key, shelf: false, shelfTime: Date.now() + 1000 }], done); });
  b = load(B);
  await p1(function (done) { b.sync.pull(done); });
  assert.ok(!b.storage.loadLib().some(function (x) { return x.key === book.key; }), 'removed on B too');

  // Migration: a book imported the old way (full text stored) joins the shelf and frees its text.
  var C = phone(); C.setItem('lp_cfg', cfg);
  C.setItem('lp_lib', JSON.stringify([{ id: 7, src: href2, title: 'Old', total: 3, pos: 2, cached: true, chunks: 1 }]));
  C.setItem('lp_t_7_0', 'abc');
  var c = load(C);
  var cl = c.storage.loadLib();
  assert.ok(c.shelf.migrate(cl)); c.storage.saveLib(cl);
  cl = c.storage.loadLib();
  assert.ok(cl[0].server && cl[0].shelf && cl[0].key === 'legible:' + hexes[1] && cl[0].pos === 2 && cl[0].id === 7);
  assert.strictEqual(C.getItem('lp_t_7_0'), null, 'old text freed');
  console.log('shelf ok');
})().catch(function (e) { console.error(e); process.exit(1); });
