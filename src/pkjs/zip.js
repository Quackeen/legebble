// Tiny read-only ZIP reader (stored + deflate entries). Enough for EPUB.
var inflate = require('./inflate');
var text = require('./text');

function u16(b, o) { return b[o] | (b[o + 1] << 8); }
function u32(b, o) { return (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0; }

function Zip(bytes) {
  this.bytes = bytes;
  this.entries = {};
  this.lower = {};
  var eocd = -1;
  for (var i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i--) {
    if (u32(bytes, i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('Not a zip file');
  var count = u16(bytes, eocd + 10);
  var p = u32(bytes, eocd + 16);
  for (var n = 0; n < count; n++) {
    if (u32(bytes, p) !== 0x02014b50) throw new Error('Corrupt zip directory');
    var nameLen = u16(bytes, p + 28);
    var e = {
      method: u16(bytes, p + 10),
      compSize: u32(bytes, p + 20),
      size: u32(bytes, p + 24),
      local: u32(bytes, p + 42),
      name: text.utf8Decode(bytes, p + 46, p + 46 + nameLen)
    };
    this.entries[e.name] = e;
    this.lower[e.name.toLowerCase()] = e;
    p += 46 + nameLen + u16(bytes, p + 30) + u16(bytes, p + 32);
  }
}

Zip.prototype.find = function (name) {
  return this.entries[name] || this.lower[name.toLowerCase()] || null;
};

Zip.prototype.read = function (name) {
  var e = this.find(name);
  if (!e) return null;
  var b = this.bytes;
  var start = e.local + 30 + u16(b, e.local + 26) + u16(b, e.local + 28);
  var data = b.subarray(start, start + e.compSize);
  if (e.method === 0) return data;
  if (e.method === 8) return inflate(data, e.size);
  throw new Error('Unsupported zip compression: ' + e.method);
};

Zip.prototype.readText = function (name) {
  var d = this.read(name);
  return d ? text.utf8Decode(d, 0, d.length) : null;
};

module.exports = Zip;
