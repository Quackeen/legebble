// Progress sync between two simulated phones through a running legebble-server.
// Start a server first, then: node test/test_sync.js [http://localhost:8098]
var assert = require('assert');
var path = require('path');
var base = process.argv[2] || 'http://localhost:8098';

// Minimal XMLHttpRequest on top of fetch (PebbleKit JS provides the real one).
global.XMLHttpRequest = function () { this.headers = {}; };
XMLHttpRequest.prototype.open = function (m, u) { this.method = m; this.url = u; };
XMLHttpRequest.prototype.setRequestHeader = function (k, v) { this.headers[k] = v; };
XMLHttpRequest.prototype.getResponseHeader = function () { return ''; };
XMLHttpRequest.prototype.send = function (body) {
  var x = this;
  fetch(x.url, { method: x.method, headers: x.headers, body: body }).then(function (r) {
    x.status = r.status;
    return r.text();
  }).then(function (t) { x.responseText = t; x.onload(); }, function () { x.onerror(); });
};

function phone() {
  var data = {};
  return { getItem: function (k) { return k in data ? data[k] : null; }, setItem: function (k, v) { data[k] = String(v); },
    removeItem: function (k) { delete data[k]; } };
}
function load(ls) {
  global.localStorage = ls;
  ['sync', 'storage', 'net'].forEach(function (m) { delete require.cache[require.resolve(path.join(__dirname, '..', 'src', 'pkjs', m))]; });
  return { sync: require('../src/pkjs/sync'), storage: require('../src/pkjs/storage') };
}
var p = function (fn) { return new Promise(function (res) { fn(res); }); };

(async function () {
  var feed = await (await fetch(base + '/pebble/all')).text();
  var id = /\/book\/([0-9a-f]{12})\/text/.exec(feed)[1];
  var src = base + '/book/' + id + '/text';
  var cfg = JSON.stringify({ sources: [{ name: 'NAS', url: base + '/pebble', user: '', pass: '' }] });
  var A = phone(), B = phone();
  [A, B].forEach(function (ls) {
    ls.setItem('lp_cfg', cfg);
    ls.setItem('lp_lib', JSON.stringify([{ id: 1, src: src, title: 'Book', total: 100000, pos: 0 }]));
  });
  var stamp = Date.now();

  // Phone A reads to 5000 and bookmarks it.
  var a = load(A);
  var lib = a.storage.loadLib();
  lib[0].pos = 5000; lib[0].posTime = stamp; lib[0].syncDirty = true;
  lib[0].bookmarks = [{ pos: 4000, label: 'good bit', time: stamp }]; lib[0].bmTime = stamp;
  a.storage.saveLib(lib);
  await p(function (done) { a.sync.push(done); });
  assert.strictEqual(a.storage.loadLib()[0].syncDirty, false, 'A pushed');

  // Phone B pulls it.
  var b = load(B);
  var changed = await p(function (done) { b.sync.pull(done); });
  assert.ok(changed);
  var bl = b.storage.loadLib()[0];
  assert.strictEqual(bl.pos, 5000);
  assert.strictEqual(bl.bookmarks[0].label, 'good bit');

  // B reads further; A (older) pulls and adopts; an older write from A is ignored.
  bl.pos = 9000; bl.posTime = stamp + 60000; bl.syncDirty = true;
  var blib = b.storage.loadLib(); blib[0] = bl; b.storage.saveLib(blib);
  await p(function (done) { b.sync.push(done); });
  a = load(A);
  var alib = a.storage.loadLib(); alib[0].pos = 100; alib[0].posTime = stamp + 1; alib[0].syncDirty = true; a.storage.saveLib(alib);
  await p(function (done) { a.sync.pull(function () { setTimeout(done, 500); }); });
  assert.strictEqual(a.storage.loadLib()[0].pos, 9000, 'newer position from B wins over A\'s older one');
  var server = await (await fetch(base + '/progress')).json();
  assert.strictEqual(server['legible:' + id].pos, 9000, 'server keeps the newest');
  console.log('sync ok: legible:' + id + ' at ' + server['legible:' + id].pos);
})().catch(function (e) { console.error(e); process.exit(1); });
