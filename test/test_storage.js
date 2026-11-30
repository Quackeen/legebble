// Storage tests with a fake localStorage that silently drops writes when full
// (some phone apps do this instead of throwing): node test/test_storage.js
var assert = require('assert');
var path = require('path');

function fakeStorage(quotaChars, mode) {
  var data = {};
  function used() { var n = 0; for (var k in data) n += k.length + data[k].length; return n; }
  return {
    data: data,
    getItem: function (k) { return data.hasOwnProperty(k) ? data[k] : null; },
    setItem: function (k, v) {
      v = String(v);
      var before = data[k];
      delete data[k];
      if (used() + k.length + v.length > quotaChars) {
        if (before !== undefined) data[k] = before;
        if (mode === 'throw') throw new Error('QuotaExceededError');
        return; // silent failure
      }
      data[k] = v;
    },
    removeItem: function (k) { delete data[k]; }
  };
}

function fresh(quota, mode) {
  global.localStorage = fakeStorage(quota, mode);
  delete require.cache[require.resolve(path.join(__dirname, '..', 'src', 'pkjs', 'storage'))];
  return require(path.join(__dirname, '..', 'src', 'pkjs', 'storage'));
}
function bookBytes(fill, n) { var b = new Uint8Array(n); b.fill(fill); return b; }

['silent', 'throw'].forEach(function (mode) {
  var S = fresh(300000, mode);
  var lib = S.loadLib();
  var ids = [];
  for (var i = 0; i < 4; i++) {           // 4 books x 100 KB into a 300 KB store
    var lib2 = S.loadLib();
    var book = { id: S.nextId(lib2), src: 'u' + i, title: 'Book ' + i, total: 100000 };
    lib2.push(book);
    S.putText(lib2, book, bookBytes(65 + i, 100000));
    assert.ok(S.saveLib(lib2), mode + ': library saved');
    ids.push(book.id);
  }
  lib = S.loadLib();
  assert.strictEqual(lib.length, 4);
  assert.deepStrictEqual(lib.map(function (b) { return b.id; }), ids);
  assert.strictEqual(new Set(ids).size, 4, mode + ': ids unique ' + ids);
  // Every book either returns its own text or null (then it's re-downloaded) - never another book's.
  lib.forEach(function (b, i) {
    var t = S.getText(b);
    if (t) assert.ok(t.length === 100000 && t[0] === 65 + i && t[99999] === 65 + i, mode + ': right text for ' + b.title);
  });
  assert.ok(S.getText(lib[3]), mode + ': newest book cached');
  console.log(mode + ' quota ok: ids ' + ids.join(',') + ', cached ' + lib.filter(function (b) { return b.cached; }).length + '/4');
});

// Repair of a library written by the old code (two books sharing id 3)
var S = fresh(1e9);
localStorage.setItem('lp_lib', JSON.stringify([
  { id: 1, src: 'a', title: 'A', total: 3, cached: true, chunks: 1 },
  { id: 3, src: 'c', title: 'C', total: 3, cached: true, chunks: 1 },
  { id: 3, src: 'd', title: 'D', total: 3, cached: true, chunks: 1 }]));
localStorage.setItem('lp_next_id', '3');
localStorage.setItem('lp_t_3_0', 'ccc');
var rep = S.loadLib();
assert.deepStrictEqual(rep.map(function (b) { return b.id; }), [1, 3, 4]);
assert.ok(!rep[1].cached && !rep[2].cached, 'duplicate text dropped so both re-download');
assert.strictEqual(S.nextId(rep), 5);
assert.deepStrictEqual(S.loadLib().map(function (b) { return b.id; }), [1, 3, 4], 'repair persisted');
console.log('duplicate-id repair ok');
