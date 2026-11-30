'use strict';
// MOBI / AZW3 text extraction (PalmDOC-compressed or uncompressed, DRM-free).
// Returns the book's HTML markup as a string; convert with htmlToText.

function u16(b, o) { return (b[o] << 8) | b[o + 1]; }
function u32(b, o) { return ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0; }

function palmdocDecompress(src) {
  const out = Buffer.alloc(src.length * 8 + 16);
  let o = 0;
  let i = 0;
  while (i < src.length) {
    const c = src[i++];
    if (c === 0 || (c >= 0x09 && c <= 0x7f)) {
      out[o++] = c;
    } else if (c >= 0x01 && c <= 0x08) {
      for (let k = 0; k < c && i < src.length; k++) out[o++] = src[i++];
    } else if (c >= 0xc0) {
      out[o++] = 0x20;
      out[o++] = c ^ 0x80;
    } else {
      const v = (c << 8) | src[i++];
      const dist = (v >> 3) & 0x7ff;
      const len = (v & 7) + 3;
      for (let k = 0; k < len; k++) out[o] = out[o - dist], o++;
    }
  }
  return out.subarray(0, o);
}

function trailingSize(rec, flags) {
  let size = rec.length;
  let num = 0;
  for (let f = flags >> 1; f; f >>= 1) {
    if (f & 1) {
      // Backward-encoded variable-width integer at the end of the record.
      let result = 0, shift = 0, p = size - num;
      while (p > 0) {
        const v = rec[p - 1];
        result |= (v & 0x7f) << shift;
        shift += 7;
        p--;
        if ((v & 0x80) || shift >= 28) break;
      }
      num += result;
    }
  }
  if (flags & 1) num += (rec[size - num - 1] & 0x3) + 1;
  return num;
}

// HUFF/CDIC (Kindle) decompression. Codes are read 32 bits at a time from a
// 64-bit window kept as two unsigned 32-bit halves (hi:lo).
function HuffReader(huff, cdics) {
  if (huff.toString('latin1', 0, 4) !== 'HUFF') throw new Error('Bad HUFF record');
  const off1 = u32(huff, 8), off2 = u32(huff, 12);
  this.dict1 = [];
  for (let i = 0; i < 256; i++) {
    const v = u32(huff, off1 + i * 4);
    const codelen = v & 0x1f, term = v & 0x80, max = v >>> 8;
    this.dict1.push([codelen, term, (max + 1) * 2 ** (32 - codelen) - 1]);
  }
  this.mincode = [0];
  this.maxcode = [0];
  for (let i = 0; i < 32; i++) {
    const codelen = i + 1;
    this.mincode.push(u32(huff, off2 + i * 8) * 2 ** (32 - codelen));
    this.maxcode.push((u32(huff, off2 + i * 8 + 4) + 1) * 2 ** (32 - codelen) - 1);
  }
  this.dict = [];
  for (const cdic of cdics) {
    if (cdic.toString('latin1', 0, 4) !== 'CDIC') throw new Error('Bad CDIC record');
    const phrases = u32(cdic, 8), bits = u32(cdic, 12);
    const n = Math.min(1 << bits, phrases - this.dict.length);
    for (let i = 0; i < n; i++) {
      const off = u16(cdic, 16 + i * 2);
      const blen = u16(cdic, 16 + off);
      this.dict.push([cdic.subarray(18 + off, 18 + off + (blen & 0x7fff)), (blen & 0x8000) !== 0]);
    }
  }
}

HuffReader.prototype.unpack = function (data, depth) {
  if ((depth || 0) > 32) throw new Error('HUFF recursion too deep');
  const d = Buffer.concat([data, Buffer.alloc(8)]);
  let bitsleft = data.length * 8;
  let pos = 0;
  let hi = u32(d, 0), lo = u32(d, 4);
  let n = 32;
  const out = [];
  for (;;) {
    if (n <= 0) {
      pos += 4;
      hi = u32(d, pos);
      lo = u32(d, pos + 4);
      n += 32;
    }
    const code = n === 32 ? hi : ((hi << (32 - n)) | (lo >>> n)) >>> 0;
    let [codelen, term, maxcode] = this.dict1[code >>> 24];
    if (!term) {
      while (code < this.mincode[codelen]) codelen++;
      maxcode = this.maxcode[codelen];
    }
    n -= codelen;
    bitsleft -= codelen;
    if (bitsleft < 0) break;
    const r = Math.floor((maxcode - code) / 2 ** (32 - codelen));
    const entry = this.dict[r];
    if (!entry) throw new Error('Bad HUFF code');
    if (!entry[1]) {
      this.dict[r] = [Buffer.alloc(0), true]; // guard against self-reference
      entry[0] = this.unpack(entry[0], (depth || 0) + 1);
      entry[1] = true;
      this.dict[r] = entry;
    }
    out.push(entry[0]);
  }
  return Buffer.concat(out);
};

function extractMobiHtml(buf) {
  if (buf.length < 86) throw new Error('Not a MOBI file');
  const type = buf.toString('latin1', 60, 68);
  if (type !== 'BOOKMOBI' && type !== 'TEXtREAd') throw new Error('Not a MOBI file');
  const nrec = u16(buf, 76);
  const offs = [];
  for (let r = 0; r < nrec; r++) offs.push(u32(buf, 78 + r * 8));
  offs.push(buf.length);
  const rec0 = buf.subarray(offs[0], offs[1]);

  const compression = u16(rec0, 0);
  const textLength = u32(rec0, 4);
  const textRecords = u16(rec0, 8);
  const encryption = u16(rec0, 12);
  if (encryption !== 0) throw new Error('Book is DRM-protected');
  if (compression !== 1 && compression !== 2 && compression !== 17480) throw new Error('Unknown MOBI compression');
  let huff = null;
  if (compression === 17480) {
    const huffoff = u32(rec0, 0x70), huffnum = u32(rec0, 0x74);
    const recs = [];
    for (let r = huffoff; r < huffoff + huffnum; r++) recs.push(buf.subarray(offs[r], offs[r + 1]));
    huff = new HuffReader(recs[0], recs.slice(1));
  }

  let encoding = 1252;
  let extraFlags = 0;
  let title = '';
  if (rec0.length > 20 && rec0.toString('latin1', 16, 20) === 'MOBI') {
    const hlen = u32(rec0, 20);
    encoding = u32(rec0, 28);
    if (hlen >= 0xe4 && rec0.length >= 16 + 0xe4) extraFlags = u16(rec0, 0xf2);
    const tOff = u32(rec0, 84), tLen = u32(rec0, 88);
    if (tOff + tLen <= rec0.length) title = rec0.toString(encoding === 65001 ? 'utf8' : 'latin1', tOff, tOff + tLen);
  }

  const parts = [];
  let total = 0;
  for (let r = 1; r <= textRecords && r < nrec; r++) {
    let rec = buf.subarray(offs[r], offs[r + 1]);
    if (extraFlags) rec = rec.subarray(0, Math.max(0, rec.length - trailingSize(rec, extraFlags)));
    const data = huff ? huff.unpack(rec) : compression === 2 ? palmdocDecompress(rec) : rec;
    parts.push(data);
    total += data.length;
    if (total >= textLength) break;
  }
  const raw = Buffer.concat(parts).subarray(0, textLength);
  const html = encoding === 65001 ? raw.toString('utf8') : cp1252(raw);
  return { title, html };
}

// Windows-1252: Latin-1 plus typographic characters in 0x80-0x9F.
const CP1252 = '€\u0081‚ƒ„…†‡ˆ‰Š‹Œ\u008DŽ\u008F' +
  '\u0090‘’“”•–—˜™š›œ\u009DžŸ';
function cp1252(b) {
  const s = b.toString('latin1');
  return s.replace(/[\x80-\x9f]/g, (c) => CP1252[c.charCodeAt(0) - 0x80]);
}

module.exports = { extractMobiHtml, palmdocDecompress };
