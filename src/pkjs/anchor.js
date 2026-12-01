// Re-finding reading positions after a book's text changes.
//
// Positions are byte offsets into the converted text. If the text is converted
// again differently (a newer app or server version, or the source file changed),
// the same offset lands somewhere else. Each position keeps the length of the text
// it refers to (posTotal) and the first words at that spot (posSnip, sent by the
// watch); bookmarks keep their label (the first words of the page). We look for
// those words near the same fraction of the new text, and fall back to the
// fraction itself.
var T = require('./text');

function isSpace(c) { return c === 0x20 || c === 0x0A; }

// Does `needle` occur in `hay` at `at`? Spaces and newlines count as equal.
function matchAt(hay, needle, at) {
  for (var k = 0; k < needle.length; k++) {
    var a = hay[at + k], b = needle[k];
    if (a !== b && !(isSpace(a) && isSpace(b))) return false;
  }
  return true;
}

// Offset of the occurrence of `needle` closest to `guess` within +-radius, or -1.
function nearest(hay, needle, guess, radius) {
  var lo = Math.max(0, guess - radius), hi = Math.min(hay.length - needle.length, guess + radius);
  var best = -1;
  for (var i = lo; i <= hi; i++) {
    if (hay[i] === needle[0] || (isSpace(hay[i]) && isSpace(needle[0]))) {
      if (matchAt(hay, needle, i) && (best < 0 || Math.abs(i - guess) < Math.abs(best - guess))) best = i;
    }
  }
  return best;
}

// Next word start at or after `p`.
function wordStart(bytes, p) {
  var n = bytes.length;
  if (p <= 0) return 0;
  if (p >= n) return n;
  while (p < n && (bytes[p] & 0xC0) === 0x80) p++;
  if (p < n && !isSpace(bytes[p - 1])) {
    while (p < n && !isSpace(bytes[p])) p++;
  }
  while (p < n && isSpace(bytes[p])) p++;
  return p < n ? p : n;
}

// New offset for `pos` (into a text of oldTotal bytes) in `bytes`.
function reanchor(bytes, oldTotal, pos, snip) {
  var total = bytes.length;
  if (!pos || pos <= 0 || !total) return 0;
  var guess = oldTotal > 0 ? Math.round(pos / oldTotal * total) : pos;
  guess = Math.max(0, Math.min(total, guess));
  var words = String(snip || '').replace(/\s+/g, ' ').trim();
  if (words.length >= 8) {
    var needle = T.utf8Encode(words);
    var radius = Math.max(20000, Math.round(total * 0.05));
    var hit = nearest(bytes, needle, guess, radius);
    if (hit < 0 && needle.length > 16) hit = nearest(bytes, needle.subarray(0, 16), guess, radius >> 2);
    if (hit >= 0) return hit;
  }
  return wordStart(bytes, guess);
}

// Move a library book's position and bookmarks onto its new text. Returns true if
// anything moved (the caller saves the library and tells the watch).
function reanchorBook(book, bytes) {
  var total = bytes.length, now = Date.now(), moved = false;
  var posTotal = book.posTotal || book.total;
  if (book.pos > 0 && posTotal && posTotal !== total) {
    var np = reanchor(bytes, posTotal, book.pos, book.posSnip);
    if (np !== book.pos) moved = true;
    book.pos = np;
    book.posTime = now;
    book.syncDirty = true;
  }
  book.posTotal = total;
  var bmTotal = book.bmTotal || book.total;
  if (book.bookmarks && book.bookmarks.length && bmTotal && bmTotal !== total) {
    book.bookmarks = book.bookmarks.map(function (b) {
      return { pos: reanchor(bytes, bmTotal, b.pos, b.label), label: b.label, time: b.time };
    });
    book.bmTime = now;
    book.syncDirty = true;
    moved = true;
  }
  if (book.bookmarks) book.bmTotal = total;
  return moved;
}

module.exports = { reanchor: reanchor, reanchorBook: reanchorBook, wordStart: wordStart };
