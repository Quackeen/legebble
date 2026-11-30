// OPDS parsing against a Calibre-style feed fixture: node test/test_opds.js
var path = require('path'), assert = require('assert');
var opds = require(path.join(__dirname, '..', 'src', 'pkjs', 'opds'));
var nav = '<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom"><title>calibre Library</title>' +
  '<link rel="self" href="/opds" type="application/atom+xml;profile=opds-catalog;kind=navigation"/>' +
  '<link rel="search" href="/opds/search/{searchTerms}" type="application/atom+xml"/>' +
  '<entry><title>By Author</title><content type="text">Books sorted by author</content>' +
  '<link type="application/atom+xml;profile=opds-catalog;kind=navigation" href="/opds/navcatalog/4f617574686f7273"/></entry>' +
  '<entry><title>Newest</title><link rel="subsection" type="application/atom+xml;profile=opds-catalog;kind=acquisition" href="navcatalog/new?x=1&amp;y=2"/></entry>' +
  '</feed>';
var f = opds.parseFeed(nav, 'http://192.168.1.20:8080/opds');
assert.strictEqual(f.title, 'calibre Library');
assert.strictEqual(f.entries.length, 2);
assert.strictEqual(f.entries[0].href, 'http://192.168.1.20:8080/opds/navcatalog/4f617574686f7273');
assert.strictEqual(f.entries[1].href, 'http://192.168.1.20:8080/navcatalog/new?x=1&y=2');
var acq = '<feed><title>Newest</title><link rel="next" href="/opds/new?offset=25" type="application/atom+xml"/>' +
  '<entry><title>Dune</title><author><name>Frank Herbert</name></author>' +
  '<link rel="http://opds-spec.org/acquisition" type="application/pdf" href="/get/pdf/5"/>' +
  '<link rel="http://opds-spec.org/acquisition" type="application/epub+zip" href="/get/epub/5"/>' +
  '<link rel="http://opds-spec.org/image" type="image/jpeg" href="/get/cover/5"/></entry>' +
  '<entry><title>Scanned Manual</title><link rel="http://opds-spec.org/acquisition" type="application/pdf" href="/get/pdf/6"/></entry>' +
  '</feed>';
var g = opds.parseFeed(acq, 'http://nas:8083/opds/new');
assert.strictEqual(g.next, 'http://nas:8083/opds/new?offset=25');
assert.deepStrictEqual([g.entries[0].kind, g.entries[0].sub, g.entries[0].href], [1, 'Frank Herbert', 'http://nas:8083/get/epub/5']);
assert.strictEqual(g.entries[1].kind, 3);
assert.throws(function () { opds.parseFeed('<!DOCTYPE html><html><title>Down</title></html>', 'http://x/'); }, /Down/);
console.log('opds ok');

// Plain web-server directory listings
var dirlist = require(path.join(__dirname, '..', 'src', 'pkjs', 'dirlist'));
var nginx = '<html><head><title>Index of /books/</title></head><body><h1>Index of /books/</h1><hr><pre>' +
  '<a href="../">../</a>\n<a href="1984%20by%20George%20Orwell/">1984 by George Orwell/</a>  01-Jan-2026\n' +
  '<a href="Beowulf/">Beowulf/</a>\n<a href="Moby_Dick.epub">Moby_Dick.epub</a>\n<a href="notes.txt">notes.txt</a>\n' +
  '<a href="scan.pdf">scan.pdf</a>\n<a href="?C=N;O=D">Name</a><a href="https://elsewhere.com/x.epub">x</a></pre></body></html>';
var l = dirlist.parseListing(nginx, 'http://nas:8080/books/');
assert.deepStrictEqual(l.entries.map(function (e) { return e.kind + ':' + e.title; }),
  ['0:1984 by George Orwell', '0:Beowulf', '1:Moby Dick', '3:scan']);
assert.strictEqual(l.entries[0].href, 'http://nas:8080/books/1984%20by%20George%20Orwell/');
assert.strictEqual(l.title, 'books');
// python -m http.server style, single book + small note -> one readable entry
var py = '<ul><li><a href="free%20audiobook%20version.txt">free audiobook version.txt</a></li>' +
  '<li><a href="Nineteen%20Eighty-Four.epub">Nineteen Eighty-Four.epub</a></li><li><a href="metadata.opf">metadata.opf</a></li></ul>';
var p = dirlist.parseListing(py, 'http://nas:8000/1984%20by%20George%20Orwell/');
assert.deepStrictEqual(p.entries.map(function (e) { return e.title; }), ['Nineteen Eighty-Four']);
assert.ok(dirlist.looksLikeListing(py) && !dirlist.looksLikeListing('<?xml version="1.0"?><feed><entry></entry></feed>'));
console.log('dirlist ok');
