// Minimal raw DEFLATE (RFC 1951) decoder, used to unzip EPUB files on the phone.
// inflate(src: Uint8Array, outSize: number) -> Uint8Array

function Tree() {
  this.counts = new Uint16Array(16);
  this.symbols = new Uint16Array(288);
}

var LEN_BASE = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59,
  67, 83, 99, 115, 131, 163, 195, 227, 258];
var LEN_EXTRA = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4,
  5, 5, 5, 5, 0];
var DIST_BASE = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513,
  769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577];
var DIST_EXTRA = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10,
  11, 11, 12, 12, 13, 13];
var CLC_ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];

function buildTree(t, lengths, off, num) {
  var i;
  var offs = new Uint16Array(16);
  for (i = 0; i < 16; i++) t.counts[i] = 0;
  for (i = 0; i < num; i++) t.counts[lengths[off + i]]++;
  t.counts[0] = 0;
  var sum = 0;
  for (i = 0; i < 16; i++) { offs[i] = sum; sum += t.counts[i]; }
  for (i = 0; i < num; i++) {
    if (lengths[off + i]) t.symbols[offs[lengths[off + i]]++] = i;
  }
}

var FIXED_LIT = new Tree();
var FIXED_DIST = new Tree();
(function () {
  var l = new Uint8Array(288);
  var i;
  for (i = 0; i < 144; i++) l[i] = 8;
  for (; i < 256; i++) l[i] = 9;
  for (; i < 280; i++) l[i] = 7;
  for (; i < 288; i++) l[i] = 8;
  buildTree(FIXED_LIT, l, 0, 288);
  var d = new Uint8Array(30);
  for (i = 0; i < 30; i++) d[i] = 5;
  buildTree(FIXED_DIST, d, 0, 30);
})();

function getBit(d) {
  if (!d.bitcount--) {
    if (d.pos >= d.src.length) throw new Error('inflate: unexpected end of data');
    d.tag = d.src[d.pos++];
    d.bitcount = 7;
  }
  var b = d.tag & 1;
  d.tag >>>= 1;
  return b;
}

function readBits(d, num, base) {
  var val = 0;
  for (var i = 0; i < num; i++) val |= getBit(d) << i;
  return base + val;
}

function decodeSym(d, t) {
  var sum = 0, cur = 0, len = 0;
  do {
    cur = 2 * cur + getBit(d);
    len++;
    if (len > 15) throw new Error('inflate: bad code');
    sum += t.counts[len];
    cur -= t.counts[len];
  } while (cur >= 0);
  return t.symbols[sum + cur];
}

function ensure(d, extra) {
  if (d.outLen + extra <= d.out.length) return;
  var n = new Uint8Array(Math.max(d.out.length * 2, d.outLen + extra));
  n.set(d.out.subarray(0, d.outLen));
  d.out = n;
}

function inflateBlock(d, lt, dt) {
  for (;;) {
    var sym = decodeSym(d, lt);
    if (sym === 256) return;
    if (sym < 256) {
      ensure(d, 1);
      d.out[d.outLen++] = sym;
    } else {
      sym -= 257;
      var len = readBits(d, LEN_EXTRA[sym], LEN_BASE[sym]);
      var ds = decodeSym(d, dt);
      var dist = readBits(d, DIST_EXTRA[ds], DIST_BASE[ds]);
      if (dist > d.outLen) throw new Error('inflate: bad distance');
      ensure(d, len);
      var from = d.outLen - dist;
      for (var i = 0; i < len; i++) d.out[d.outLen++] = d.out[from + i];
    }
  }
}

function decodeDynamicTrees(d, lt, dt) {
  var hlit = readBits(d, 5, 257);
  var hdist = readBits(d, 5, 1);
  var hclen = readBits(d, 4, 4);
  var lengths = new Uint8Array(288 + 32);
  var i;
  for (i = 0; i < hclen; i++) lengths[CLC_ORDER[i]] = readBits(d, 3, 0);
  var codeTree = new Tree();
  buildTree(codeTree, lengths, 0, 19);
  for (i = 0; i < 19; i++) lengths[i] = 0;
  var num = 0;
  while (num < hlit + hdist) {
    var sym = decodeSym(d, codeTree);
    var prev, rep;
    if (sym < 16) {
      lengths[num++] = sym;
    } else if (sym === 16) {
      if (num === 0) throw new Error('inflate: bad repeat');
      prev = lengths[num - 1];
      for (rep = readBits(d, 2, 3); rep; rep--) lengths[num++] = prev;
    } else if (sym === 17) {
      for (rep = readBits(d, 3, 3); rep; rep--) lengths[num++] = 0;
    } else {
      for (rep = readBits(d, 7, 11); rep; rep--) lengths[num++] = 0;
    }
  }
  buildTree(lt, lengths, 0, hlit);
  buildTree(dt, lengths, hlit, hdist);
}

function inflate(src, outSize) {
  var d = {
    src: src, pos: 0, tag: 0, bitcount: 0,
    out: new Uint8Array(outSize > 0 ? outSize : Math.max(1024, src.length * 4)), outLen: 0
  };
  var lt = new Tree(), dt = new Tree();
  var final;
  do {
    final = getBit(d);
    var type = readBits(d, 2, 0);
    if (type === 0) {
      d.bitcount = 0; // discard remaining bits in current byte
      var len = d.src[d.pos] | (d.src[d.pos + 1] << 8);
      d.pos += 4;
      ensure(d, len);
      d.out.set(d.src.subarray(d.pos, d.pos + len), d.outLen);
      d.outLen += len;
      d.pos += len;
    } else if (type === 1) {
      inflateBlock(d, FIXED_LIT, FIXED_DIST);
    } else if (type === 2) {
      decodeDynamicTrees(d, lt, dt);
      inflateBlock(d, lt, dt);
    } else {
      throw new Error('inflate: bad block type');
    }
  } while (!final);
  return d.outLen === d.out.length ? d.out : d.out.subarray(0, d.outLen);
}

module.exports = inflate;
