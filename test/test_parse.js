// Node tests for the phone-side parsing pipeline: node test/test_parse.js
var zlib = require('zlib');
var path = require('path');
var src = path.join(__dirname, '..', 'src', 'pkjs');
var inflate = require(path.join(src, 'inflate'));
var books = require(path.join(src, 'books'));
var T = require(path.join(src, 'text'));
var assert = require('assert');

// 1. inflate round-trips against zlib at several sizes/levels
for (var n of [0, 1, 100, 5000, 200000]) {
  for (var lvl of [0, 1, 9]) {
    var raw = Buffer.alloc(n);
    for (var i = 0; i < n; i++) raw[i] = (i % 7 === 0) ? (Math.random() * 256) | 0 : 'abcdefgh '.charCodeAt(i % 9);
    var comp = zlib.deflateRawSync(raw, { level: lvl });
    var out = inflate(new Uint8Array(comp), n);
    assert.strictEqual(Buffer.from(out).compare(raw), 0, 'inflate n=' + n + ' lvl=' + lvl);
  }
}
console.log('inflate ok');

// 2. minimal zip writer -> EPUB parse
function crc32(buf) { var c, crc = ~0; for (var i = 0; i < buf.length; i++) { c = (crc ^ buf[i]) & 0xff; for (var k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1; crc = (crc >>> 8) ^ c; } return ~crc >>> 0; }
function makeZip(files) {
  var locals = [], central = [], off = 0;
  for (var name in files) {
    var data = Buffer.from(files[name]); var comp = name === 'mimetype' ? data : zlib.deflateRawSync(data);
    var method = name === 'mimetype' ? 0 : 8; var nb = Buffer.from(name);
    var lh = Buffer.alloc(30); lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(method, 8); lh.writeUInt32LE(crc32(data), 14);
    lh.writeUInt32LE(comp.length, 18); lh.writeUInt32LE(data.length, 22); lh.writeUInt16LE(nb.length, 26);
    var ch = Buffer.alloc(46); ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(method, 10); ch.writeUInt32LE(crc32(data), 16);
    ch.writeUInt32LE(comp.length, 20); ch.writeUInt32LE(data.length, 24); ch.writeUInt16LE(nb.length, 28); ch.writeUInt32LE(off, 42);
    locals.push(lh, nb, comp); central.push(ch, nb); off += 30 + nb.length + comp.length;
  }
  var cd = Buffer.concat(central); var e = Buffer.alloc(22); e.writeUInt32LE(0x06054b50, 0);
  e.writeUInt16LE(Object.keys(files).length, 8); e.writeUInt16LE(Object.keys(files).length, 10);
  e.writeUInt32LE(cd.length, 12); e.writeUInt32LE(off, 16);
  return new Uint8Array(Buffer.concat(locals.concat([cd, e])));
}
var epub = makeZip({
  'mimetype': 'application/epub+zip',
  'META-INF/container.xml': '<?xml version="1.0"?><container><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>',
  'OEBPS/content.opf': '<package><metadata><dc:title>The Test &amp; Book</dc:title><dc:creator>A. Writer</dc:creator></metadata><manifest>' +
    '<item id="c1" href="text/ch%201.xhtml" media-type="application/xhtml+xml"/><item id="c2" href="text/ch2.xhtml" media-type="application/xhtml+xml"/><item id="css" href="s.css" media-type="text/css"/></manifest>' +
    '<spine><itemref idref="c1"/><itemref idref="c2"/></spine></package>',
  'OEBPS/text/ch 1.xhtml': '<html><head><title>x</title><style>p{}</style></head><body><h1>Chapter\n One</h1><p>“Hello,” she said—quietly.</p><p>Caf&eacute; &#8230; done<br/>line two</p></body></html>',
  'OEBPS/text/ch2.xhtml': '<html><body><p>Second chapter.</p></body></html>'
});
var b = books.importBytes(epub, 'http://x/y.epub', 'application/epub+zip');
assert.strictEqual(b.title, 'The Test & Book');
assert.strictEqual(b.author, 'A. Writer');
assert.strictEqual(b.text, 'Chapter One\n"Hello," she said - quietly.\nCafé ... done\nline two\n\nSecond chapter.');
console.log('epub ok:', JSON.stringify(b.text));

// 3. txt unwrapping + gutenberg stripping
var txt = 'Title: Foo Bar\nAuthor: Baz\n*** START OF THE PROJECT GUTENBERG EBOOK FOO ***\n\nIt was a dark\nand stormy night.\n\nThe end.\n*** END OF THE PROJECT GUTENBERG EBOOK FOO ***\nlicense';
var t = books.importBytes(new Uint8Array(Buffer.from(txt)), 'http://x/foo.txt', 'text/plain');
assert.strictEqual(t.title, 'Foo Bar'); assert.strictEqual(t.text, 'It was a dark and stormy night.\nThe end.');
console.log('txt ok');

// 4. utf8 round-trip & truncation
var s = 'héllo 😀 世界';
assert.strictEqual(T.utf8Decode(T.utf8Encode(s)), s);
assert.strictEqual(Buffer.from(T.utf8Encode(s)).toString(), s);
var tr = T.truncateUtf8('世界世界世', 10);
assert.ok(T.utf8Encode(tr).length <= 10, tr);
console.log('utf8 ok');

// 5. PDF rejected
assert.throws(function () { books.importBytes(new Uint8Array(Buffer.from('%PDF-1.4')), 'a.pdf'); }, /PDF/);
// 6. chapters: markers -> byte offsets (multibyte text), short sections merge, heading detection
var body = 'x'.repeat(400);
var marked = T.chapterMark('Uno') + 'Caf\u00e9 \u4e16 ' + body + '\n' + T.chapterMark('Tiny') + 'short\n' + T.chapterMark('Dos') + body;
var ex = T.extractChapters(marked);
assert.strictEqual(ex.text.indexOf('\u001E'), -1);
assert.deepStrictEqual(ex.chapters.map(function (c) { return c[1]; }), ['Uno', 'Dos']);
var enc = Buffer.from(ex.text);
assert.strictEqual(enc.subarray(ex.chapters[1][0], ex.chapters[1][0] + 5).toString(), 'short', 'Tiny merged into Dos');
assert.strictEqual(ex.chapters[0][0], 0);
var heads = T.markHeadings('CONTENTS\nChapter 1\nChapter 2\nChapter 1\nThe Storm\n' + body + '\nChapter 2\n' + body + '\nXII\n' + body);
var hx = T.extractChapters(heads);
assert.deepStrictEqual(hx.chapters.map(function (c) { return c[1]; }), ['Chapter 1: The Storm', 'Chapter 2', 'XII']);
assert.ok(hx.text.indexOf('CONTENTS') === 0, 'contents list not treated as chapters');
var untitled = T.extractChapters('\u001E\u001F\nApril Fools\n' + body + '\u001E\u001F' + body + '. long first sentence, not a title.');
assert.deepStrictEqual(untitled.chapters.map(function (c) { return c[1]; }), ['April Fools', 'Chapter 2']);
var imp = books.importBytes(new Uint8Array(Buffer.from('Chapter One\n\n' + body + '\n\nChapter Two\n\n' + body)), 'x.txt', 'text/plain');
assert.strictEqual(imp.chapters.length, 2);
console.log('chapters ok');
console.log('all tests passed');
