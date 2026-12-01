// The watch (src/c/legebble.h) and phone (src/pkjs/messaging.js) must agree on
// command numbers, kinds and sizes: node test/test_protocol.js
var assert = require('assert');
var fs = require('fs');
var path = require('path');
var M = require('../src/pkjs/messaging');
var pkg = require('../package.json');

var h = fs.readFileSync(path.join(__dirname, '..', 'src', 'c', 'legebble.h'), 'utf8');

function cEnum(prefix) {
  var out = {}, re = new RegExp('\\b' + prefix + '_([A-Z_]+)\\s*=\\s*(\\d+)', 'g'), m;
  while ((m = re.exec(h))) out[m[1]] = +m[2];
  return out;
}
function cDefine(name) {
  var m = new RegExp('#define\\s+' + name + '\\s+(\\d+)').exec(h);
  assert.ok(m, name + ' defined in legebble.h');
  return +m[1];
}

assert.deepStrictEqual(cEnum('CMD'), M.CMD, 'CMD_* match');
assert.deepStrictEqual(cEnum('KIND'), M.KIND, 'KIND_* match');
assert.deepStrictEqual(cEnum('TOAST'), M.TOAST, 'TOAST_* match');
assert.strictEqual(M.LIMITS.MAX_BOOKS, cDefine('MAX_BOOKS'));
assert.strictEqual(M.LIMITS.TEXT_CHUNK, cDefine('TEXT_CHUNK'));
assert.strictEqual(M.LIMITS.CHAPMAP_MAX, cDefine('CHAPMAP_MAX'));
assert.strictEqual(M.LIMITS.MAX_BROWSE, cDefine('MAX_BROWSE'));
assert.strictEqual(M.LIMITS.TITLE_BYTES, cDefine('TITLE_LEN') - 1);
assert.strictEqual(M.LIMITS.AUTHOR_BYTES, cDefine('AUTHOR_LEN') - 1);
assert.strictEqual(M.LIMITS.SUB_BYTES, cDefine('SUB_LEN') - 1);

// A text piece plus its message header fits the watch's 2048-byte inbox
// (dictionary header 1 byte, each tuple 7 bytes + value: Cmd, Id, Offset, Data).
assert.ok(1 + 3 * (7 + 4) + 7 + M.LIMITS.TEXT_CHUNK <= 2048, 'TEXT_CHUNK fits the inbox');
// Chunks received are tracked in a 32-bit mask.
assert.ok(/#define TEXT_WINDOW_MAX \(32 \* TEXT_CHUNK\)/.test(h));

// Every message key the phone uses is declared in package.json.
var keys = pkg.pebble.messageKeys;
var js = fs.readdirSync(path.join(__dirname, '..', 'src', 'pkjs')).map(function (f) {
  return fs.readFileSync(path.join(__dirname, '..', 'src', 'pkjs', f), 'utf8');
}).join('\n');
var used = {}, re = /\{\s*Cmd:[^}]*\}/g, m;
while ((m = re.exec(js))) {
  var kr = /\b([A-Z][a-zA-Z]*):/g, k;
  while ((k = kr.exec(m[0]))) used[k[1]] = true;
}
Object.keys(used).forEach(function (k) { assert.ok(keys.indexOf(k) >= 0, 'message key ' + k + ' declared'); });
console.log('protocol ok (' + Object.keys(M.CMD).length + ' commands, keys ' + Object.keys(used).sort().join(',') + ')');
