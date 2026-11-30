// Walk a running legebble-server the way the watch does: node test/test_server_live.js [base]
const path = require('path');
const src = path.join(__dirname, '..', 'src', 'pkjs');
const opds = require(path.join(src, 'opds'));
const books = require(path.join(src, 'books'));
const T = require(path.join(src, 'text'));
const base = process.argv[2] || 'http://localhost:8098';

async function feed(url) { const r = await fetch(url); return opds.parseFeed(await r.text(), url); }
async function read(title, url) {
  const t0 = Date.now();
  const r = await fetch(url);
  const bytes = new Uint8Array(await r.arrayBuffer());
  if (!r.ok) return console.log(`  ${title}: HTTP ${r.status} ${Buffer.from(bytes).toString()}`);
  const b = books.importBytes(bytes, url, r.headers.get('content-type'));
  console.log(`  ${b.title} / ${b.author}: ${T.utf8Encode(b.text).length} bytes in ${Date.now() - t0}ms`);
  console.log('    ' + JSON.stringify(b.text.slice(3000, 3300)));
}
(async () => {
  const root = await feed(base + '/pebble');
  console.log('ROOT', root.title, root.entries.map((e) => e.title + ' [' + e.sub + ']').join(' | '));
  for (const e of root.entries) {
    const f = await feed(e.href);
    console.log(`${e.title}: "${f.title}" ${f.entries.length} entries, next=${!!f.next}; first: ${f.entries.slice(0, 3).map((x) => x.title + ' (' + x.sub + ')').join('; ')}`);
  }
  const all = [];
  for (let u = base + '/pebble/all'; u;) { const f = await feed(u); all.push(...f.entries); u = f.next; }
  console.log('all books via paging:', all.length, 'kinds:', [...new Set(all.map((e) => e.kind))]);
  const want = ['Cathedral', 'American Psycho', 'Project Hail Mary', 'Nineteen Eighty-Four', 'Ansel Adams: Classic Images'];
  for (const w of want) { const e = all.find((x) => x.title === w); if (e) await read(e.title, e.href); else console.log('  missing', w); }
})().catch((e) => { console.error(e); process.exit(1); });
