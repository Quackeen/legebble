// legebble-server tests against a generated library: node test/test_server.js
'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'legebble-books-'));
const cache = fs.mkdtempSync(path.join(os.tmpdir(), 'legebble-cache-'));
process.env.BOOKS_DIR = root;
process.env.CACHE_DIR = cache;
process.env.DATA_DIR = cache;
const { server, rescan } = require('../server');
const { reflowPdfText } = require('../lib/convert');
const { palmdocDecompress } = require('../lib/mobi');
const opds = require('../../src/pkjs/opds');
const books = require('../../src/pkjs/books');

function makeZip(files) {
  const locals = [], central = [];
  let off = 0;
  for (const [name, content] of Object.entries(files)) {
    const data = Buffer.from(content), comp = zlib.deflateRawSync(data), nb = Buffer.from(name);
    const lh = Buffer.alloc(30); lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(8, 8);
    lh.writeUInt32LE(comp.length, 18); lh.writeUInt32LE(data.length, 22); lh.writeUInt16LE(nb.length, 26);
    const ch = Buffer.alloc(46); ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(8, 10);
    ch.writeUInt32LE(comp.length, 20); ch.writeUInt32LE(data.length, 24); ch.writeUInt16LE(nb.length, 28); ch.writeUInt32LE(off, 42);
    locals.push(lh, nb, comp); central.push(ch, nb); off += 30 + nb.length + comp.length;
  }
  const cd = Buffer.concat(central), e = Buffer.alloc(22);
  e.writeUInt32LE(0x06054b50, 0); e.writeUInt16LE(central.length / 2, 8); e.writeUInt16LE(central.length / 2, 10);
  e.writeUInt32LE(cd.length, 12); e.writeUInt32LE(off, 16);
  return Buffer.concat(locals.concat([cd, e]));
}
const letters = (i) => 'abcdefghijklmnopqrstuvwxyz'[i % 26] + 'abcdefghijklmnopqrstuvwxyz'[Math.floor(i / 26) % 26];
const words = Array.from({ length: 400 }, (_, i) => 'word' + letters(i)).join(' ');
function epub(title, author) {
  return makeZip({
    'META-INF/container.xml': '<container><rootfiles><rootfile full-path="c.opf"/></rootfiles></container>',
    'c.opf': `<package><metadata><dc:title>${title}</dc:title><dc:creator>${author}</dc:creator></metadata>` +
      '<manifest><item id="a" href="a.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="a"/></spine></package>',
    'a.xhtml': `<html><body><p>${title} begins.</p><p>${words}</p></body></html>`,
  });
}
function put(rel, data) { fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); fs.writeFileSync(path.join(root, rel), data); }

put('1984 by George Orwell/Nineteen Eighty-Four.epub', epub('Inner Title', 'Someone'));
put('1984 by George Orwell/metadata.opf', '<package><metadata><dc:title>Nineteen Eighty-Four</dc:title><dc:creator>George Orwell</dc:creator></metadata></package>');
put('1984 by George Orwell/free audiobook version.txt', 'listen here');
put('1984 by George Orwell/cover.jpg', 'jpg');
put('Cathedral by Raymond Carver (1981) PDF/Cathedral.pdf', '%PDF-1.4 fake');
put('Stephen King/11-22-63 - Stephen King.epub', epub('11-22-63', ''));
put('Stephen King/1922 - Stephen King.txt', (words + '\n\n').repeat(10));
put('Kafka/Castle, The [trans. Muir]/Castle.epub', epub('Castle, The [trans. Muir]', 'Kafka, Franz'));
put('.git/HEAD', 'ignored');
put('#recycle/old.epub', epub('Deleted', 'x'));

const get = (p) => fetch('http://127.0.0.1:' + server.address().port + p);

(async () => {
  await rescan();
  await new Promise((r) => server.listen(0, '127.0.0.1', r));

  // reflow + palmdoc units
  const pdf = 'This is a long line of text that fills the whole column of the page ok\nand it keeps on going until the paragraph is done.\n\n12\n\nNext para-\ngraph starts here and runs along the full width of the column too ok\nshort end.';
  assert.strictEqual(reflowPdfText(pdf), 'This is a long line of text that fills the whole column of the page ok and it keeps on going until the paragraph is done.\nNext paragraph starts here and runs along the full width of the column too ok short end.');
  assert.strictEqual(palmdocDecompress(Buffer.from([0x61, 0x62, 0x63, 0x80, 0x18, 0xc1])).toString('latin1'), 'abcabc A');

  // scanning
  const all = opds.parseFeed(await (await get('/pebble/all')).text(), 'http://h/pebble/all');
  const titles = all.entries.map((e) => e.title + ' | ' + e.sub).sort();
  assert.deepStrictEqual(titles, [
    '11-22-63 | Stephen King', '1922 | Stephen King', 'Cathedral | Raymond Carver',
    'Nineteen Eighty-Four | George Orwell', 'The Castle [trans. Muir] | Franz Kafka',
  ], titles.join('\n'));
  assert.ok(all.entries.every((e) => e.kind === opds.KIND_BOOK && /\/book\/[0-9a-f]{12}\/text$/.test(e.href)));

  // nav feeds
  const rootFeed = opds.parseFeed(await (await get('/pebble')).text(), 'http://h/pebble');
  assert.deepStrictEqual(rootFeed.entries.map((e) => e.title), ['Recently added', 'Authors', 'Titles A-Z', 'Folders', 'All books']);
  const authors = opds.parseFeed(await (await get('/pebble/authors')).text(), 'http://h/pebble/authors');
  assert.ok(authors.entries.some((e) => e.title === 'Stephen King' && e.sub === '2 books'));
  const king = await (await get('/pebble/author?name=Stephen%20King')).text();
  assert.strictEqual(opds.parseFeed(king, 'http://h/').entries.length, 2);
  const folders = opds.parseFeed(await (await get('/pebble/folders')).text(), 'http://h/');
  assert.ok(folders.entries.some((e) => e.title === 'Stephen King'));
  const search = opds.parseFeed(await (await get('/opds/search?q=orwell')).text(), 'http://h/');
  assert.strictEqual(search.entries.length, 1);

  // full catalog has originals + cover, not legible text
  const full = await (await get('/opds/all')).text();
  assert.ok(full.includes('application/epub+zip') && full.includes('opds-spec.org/image') && !full.includes('text/x-legible'));

  // text endpoint -> app import
  const e1984 = all.entries.find((e) => e.title === 'Nineteen Eighty-Four');
  const r = await get(new URL(e1984.href).pathname);
  const b = books.importBytes(new Uint8Array(await r.arrayBuffer()), e1984.href, r.headers.get('content-type'));
  assert.strictEqual(b.title, 'Nineteen Eighty-Four');
  assert.strictEqual(b.author, 'George Orwell');
  assert.ok(b.text.startsWith('Inner Title begins.\nwordaa'), b.text.slice(0, 50));
  assert.ok(fs.readdirSync(cache).filter((f) => f.endsWith('.txt')).length === 1, 'text cached');

  // fake PDF fails cleanly
  const cat = all.entries.find((e) => e.title === 'Cathedral');
  const rc = await get(new URL(cat.href).pathname);
  assert.strictEqual(rc.status, 422);

  // file download with range, unknown ids, no path traversal
  const fullFeed = opds.parseFeed(full, 'http://h/opds/all');
  const fileHref = /href="(\/book\/[0-9a-f]+\/file\/0\/[^"]+)"/.exec(full)[1];
  const rr = await fetch('http://127.0.0.1:' + server.address().port + fileHref, { headers: { Range: 'bytes=0-1' } });
  assert.strictEqual(rr.status, 206);
  assert.strictEqual(Buffer.from(await rr.arrayBuffer()).toString(), 'PK');
  assert.strictEqual((await get('/book/000000000000/text')).status, 404);
  assert.strictEqual((await get('/book/../../etc/passwd')).status, 404);
  assert.ok(fullFeed.entries.length === 5);

  // progress sync: newest wins per field
  const post = (items) => fetch('http://127.0.0.1:' + server.address().port + '/progress',
    { method: 'POST', body: JSON.stringify({ items }) }).then((r) => r.json());
  let pr = await post([{ key: 'legible:abc', title: 'T', total: 1000, pos: 100, posTime: 10, bookmarks: [{ pos: 50, label: 'x', time: 9 }], bmTime: 9 }]);
  assert.strictEqual(pr['legible:abc'].pos, 100);
  pr = await post([{ key: 'legible:abc', pos: 50, posTime: 5 }]);           // older: ignored
  assert.strictEqual(pr['legible:abc'].pos, 100);
  pr = await post([{ key: 'legible:abc', pos: 700, posTime: 20, bookmarks: [], bmTime: 20 }]);
  assert.strictEqual(pr['legible:abc'].pos, 700);
  assert.deepStrictEqual(pr['legible:abc'].bookmarks, []);
  const allProgress = await (await get('/progress')).json();
  assert.strictEqual(allProgress['legible:abc'].pos, 700);
  assert.ok(fs.existsSync(path.join(cache, 'progress.json')));
  assert.strictEqual((await fetch('http://127.0.0.1:' + server.address().port + '/progress', { method: 'POST', body: 'nope' })).status, 400);
  // /clean is byte-for-byte what the phone produced from /text (so old positions stay valid)
  const textResp = await get(new URL(e1984.href).pathname);
  const phone = books.importBytes(new Uint8Array(await textResp.arrayBuffer()), e1984.href, textResp.headers.get('content-type'));
  const phoneBytes = Buffer.from(phone.text, 'utf8');
  const bookPath = new URL(e1984.href).pathname.replace(/\/text$/, '');
  const info = await (await get(bookPath + '/info')).json();
  assert.strictEqual(info.total, phoneBytes.length);
  assert.strictEqual(info.title, 'Nineteen Eighty-Four');
  assert.deepStrictEqual(info.chapters, phone.chapters);
  const clean = Buffer.from(await (await get(bookPath + '/clean')).arrayBuffer());
  assert.strictEqual(clean.compare(phoneBytes), 0, 'clean text matches phone conversion');
  const part = await fetch('http://127.0.0.1:' + server.address().port + bookPath + '/clean', { headers: { Range: 'bytes=5-14' } });
  assert.strictEqual(part.status, 206);
  assert.strictEqual(part.headers.get('content-range'), `bytes 5-14/${phoneBytes.length}`);
  assert.strictEqual(Buffer.from(await part.arrayBuffer()).compare(phoneBytes.subarray(5, 15)), 0);
  const tooFar = await fetch('http://127.0.0.1:' + server.address().port + bookPath + '/clean', { headers: { Range: `bytes=${phoneBytes.length + 5}-` } });
  assert.strictEqual(tooFar.status, 416);
  assert.strictEqual((await get('/book/' + 'd1113acc842d'.replace(/./g, '0') + '/info')).status, 404);

  // shelf: add/remove with newest-wins
  pr = await post([{ key: 'legible:abc', shelf: true, shelfTime: 100, author: 'A' }]);
  assert.strictEqual(pr['legible:abc'].shelf, true);
  pr = await post([{ key: 'legible:abc', shelf: false, shelfTime: 50 }]);
  assert.strictEqual(pr['legible:abc'].shelf, true, 'older removal ignored');
  pr = await post([{ key: 'legible:abc', shelf: false, shelfTime: 200 }]);
  assert.strictEqual(pr['legible:abc'].shelf, false);
  assert.strictEqual(pr['legible:abc'].pos, 700, 'position kept when shelf changes');
  console.log('server tests passed');
  server.close();
  fs.rmSync(root, { recursive: true, force: true });
  fs.rmSync(cache, { recursive: true, force: true });
})().catch((e) => { console.error(e); process.exit(1); });
