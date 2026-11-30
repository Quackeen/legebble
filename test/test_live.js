// Live import test: node test/test_live.js [epub-url]
var path = require('path');
var src = path.join(__dirname, '..', 'src', 'pkjs');
var books = require(path.join(src, 'books'));
var T = require(path.join(src, 'text'));
var url = process.argv[2] || 'https://gutenberg.pglaf.org/cache/epub/84/pg84.epub';
(async function () {
  var r = await fetch(url);
  var bytes = new Uint8Array(await r.arrayBuffer());
  var t0 = Date.now();
  var b = books.importBytes(bytes, url, r.headers.get('content-type'));
  var enc = T.utf8Encode(b.text);
  console.log('PARSED in', Date.now() - t0, 'ms:', b.title, '/', b.author, '/', bytes.length, 'bytes ->', enc.length, 'bytes text');
  console.log('START:', JSON.stringify(b.text.slice(0, 600)));
  console.log('MIDDLE:', JSON.stringify(b.text.slice(200000, 200400)));
  var odd = {};
  for (var ch of b.text) if (ch.charCodeAt(0) > 255) odd[ch] = (odd[ch] || 0) + 1;
  console.log('chars outside Latin-1:', JSON.stringify(odd));
})().catch(function (e) { console.error('FAIL', e); process.exit(1); });
