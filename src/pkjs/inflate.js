// Raw DEFLATE (RFC 1951) decoder, used to unzip EPUB files on the phone.
// inflate(src: Uint8Array, outSize: number) -> Uint8Array
//
// Table-driven: bits are read from a 32-bit buffer, and each Huffman code is
// decoded with one lookup in a table indexed by the next maxLen input bits
// (entry = symbol << 4 | code length).

var LEN_BASE = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59,
  67, 83, 99, 115, 131, 163, 195, 227, 258];
var LEN_EXTRA = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4,
  5, 5, 5, 5, 0];
var DIST_BASE = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513,
  769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577];
var DIST_EXTRA = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10,
  11, 11, 12, 12, 13, 13];
var CLC_ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];

// Lookup table for canonical Huffman code lengths[off .. off+num).
function buildTable(lengths, off, num) {
  var count = new Uint16Array(16), next = new Uint16Array(16);
  var maxLen = 0, i;
  for (i = 0; i < num; i++) {
    var l = lengths[off + i];
    if (l) { count[l]++; if (l > maxLen) maxLen = l; }
  }
  var size = 1 << maxLen;
  var table = new Int32Array(size); // 0 = invalid code
  var code = 0;
  for (i = 1; i <= 15; i++) { code = (code + count[i - 1]) << 1; next[i] = code; }
  for (var sym = 0; sym < num; sym++) {
    var len = lengths[off + sym];
    if (!len) continue;
    var c = next[len]++;
    if (c >= (1 << len)) throw new Error('inflate: bad code lengths');
    var rev = 0;
    for (var b = 0; b < len; b++) { rev = (rev << 1) | (c & 1); c >>= 1; }
    var entry = (sym << 4) | len;
    for (var k = rev; k < size; k += 1 << len) table[k] = entry;
  }
  return { table: table, bits: maxLen, mask: size - 1 };
}

var FIXED_LIT, FIXED_DIST;
(function () {
  var l = new Uint8Array(288), i;
  for (i = 0; i < 144; i++) l[i] = 8;
  for (; i < 256; i++) l[i] = 9;
  for (; i < 280; i++) l[i] = 7;
  for (; i < 288; i++) l[i] = 8;
  FIXED_LIT = buildTable(l, 0, 288);
  var d = new Uint8Array(30);
  for (i = 0; i < 30; i++) d[i] = 5;
  FIXED_DIST = buildTable(d, 0, 30);
})();

function inflate(src, outSize) {
  var out = new Uint8Array(outSize > 0 ? outSize : Math.max(1024, src.length * 4));
  var outLen = 0;
  var pos = 0, buf = 0, cnt = 0;
  var srcLen = src.length;

  // Make sure at least n (<= 24) bits are buffered. Past the end, zero bytes are
  // fed in (a code lookup may peek beyond the last real bit); too many means the
  // data was cut short.
  function need(n) {
    while (cnt < n) {
      if (pos >= srcLen && pos > srcLen + 4) throw new Error('inflate: unexpected end of data');
      buf |= (pos < srcLen ? src[pos] : 0) << cnt;
      pos++;
      cnt += 8;
    }
  }
  function bits(n) {
    if (!n) return 0;
    need(n);
    var v = buf & ((1 << n) - 1);
    buf >>>= n;
    cnt -= n;
    return v;
  }
  function decode(h) {
    need(h.bits);
    var e = h.table[buf & h.mask];
    var len = e & 15;
    if (!len) throw new Error('inflate: bad code');
    buf >>>= len;
    cnt -= len;
    return e >> 4;
  }
  function room(extra) {
    if (outLen + extra <= out.length) return;
    var n = new Uint8Array(Math.max(out.length * 2, outLen + extra));
    n.set(out.subarray(0, outLen));
    out = n;
  }
  function block(lit, dist) {
    for (;;) {
      var sym = decode(lit);
      if (sym < 256) {
        if (outLen >= out.length) room(1);
        out[outLen++] = sym;
      } else if (sym === 256) {
        return;
      } else {
        sym -= 257;
        if (sym >= 29) throw new Error('inflate: bad length');
        var len = LEN_BASE[sym] + bits(LEN_EXTRA[sym]);
        var ds = decode(dist);
        if (ds >= 30) throw new Error('inflate: bad distance');
        var d = DIST_BASE[ds] + bits(DIST_EXTRA[ds]);
        if (d > outLen) throw new Error('inflate: bad distance');
        room(len);
        var from = outLen - d;
        if (d >= len) {
          out.copyWithin(outLen, from, from + len);
          outLen += len;
        } else {
          for (var i = 0; i < len; i++) out[outLen++] = out[from + i];  // overlapping run
        }
      }
    }
  }
  function dynamicTables() {
    var hlit = bits(5) + 257, hdist = bits(5) + 1, hclen = bits(4) + 4;
    var lengths = new Uint8Array(320), i;
    for (i = 0; i < hclen; i++) lengths[CLC_ORDER[i]] = bits(3);
    var clc = buildTable(lengths, 0, 19);
    for (i = 0; i < 19; i++) lengths[i] = 0;
    var num = 0, total = hlit + hdist;
    while (num < total) {
      var sym = decode(clc), rep, val;
      if (sym < 16) { lengths[num++] = sym; continue; }
      if (sym === 16) {
        if (!num) throw new Error('inflate: bad repeat');
        val = lengths[num - 1]; rep = 3 + bits(2);
      } else if (sym === 17) { val = 0; rep = 3 + bits(3); }
      else { val = 0; rep = 11 + bits(7); }
      if (num + rep > total) throw new Error('inflate: bad repeat');
      while (rep--) lengths[num++] = val;
    }
    return [buildTable(lengths, 0, hlit), buildTable(lengths, hlit, hdist)];
  }

  var final;
  do {
    final = bits(1);
    var type = bits(2);
    if (type === 0) {
      // Stored: drop to a byte boundary, give back whole buffered bytes, copy.
      bits(cnt & 7);
      pos -= cnt >> 3;
      buf = 0;
      cnt = 0;
      if (pos + 4 > srcLen) throw new Error('inflate: unexpected end of data');
      var len = src[pos] | (src[pos + 1] << 8);
      pos += 4;
      if (pos + len > srcLen) throw new Error('inflate: unexpected end of data');
      room(len);
      out.set(src.subarray(pos, pos + len), outLen);
      outLen += len;
      pos += len;
    } else if (type === 1) {
      block(FIXED_LIT, FIXED_DIST);
    } else if (type === 2) {
      var t = dynamicTables();
      block(t[0], t[1]);
    } else {
      throw new Error('inflate: bad block type');
    }
  } while (!final);
  return outLen === out.length ? out : out.subarray(0, outLen);
}

module.exports = inflate;
