'use strict';
// Legebble server: serves a folder of books as OPDS catalogs.
//   /opds    full catalog (original files + covers) for PocketBook, KOReader, etc.
//   /pebble  watch catalog: every book as pre-converted plain text
//   /        small web page listing the library
// No dependencies beyond Node itself (and pdftotext for PDFs).
const http = require('http');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { scan } = require('./lib/library');
const { bookText, bookClean, legibleText, pruneCache } = require('./lib/convert');
const { ProgressStore } = require('./lib/progress');

const PORT = parseInt(process.env.PORT || '8098', 10);
const ROOT = process.env.BOOKS_DIR || '/books';
const CACHE = process.env.CACHE_DIR || '/cache';
const AUTH = process.env.LEGEBBLE_AUTH || process.env.LEGIBLE_AUTH || ''; // optional "user:pass" (LEGIBLE_AUTH = old name)
const RESCAN_MIN = parseInt(process.env.RESCAN_MINUTES || '30', 10);
const NAME = process.env.LIBRARY_NAME || 'Legebble Library';
const DATA = process.env.DATA_DIR || '/data';
const progress = new ProgressStore(DATA);

let lib = { books: [], byId: new Map(), scannedAt: null, scanning: false };

async function rescan() {
  if (lib.scanning) return;
  lib.scanning = true;
  const t0 = Date.now();
  try {
    const books = await scan(ROOT, CACHE);
    lib = { books, byId: new Map(books.map((b) => [b.id, b])), scannedAt: new Date(), scanning: false };
    console.log(`scanned ${books.length} books in ${Date.now() - t0} ms`);
    pruneCache(CACHE, books);
  } catch (e) {
    lib.scanning = false;
    console.error('scan failed:', e.message);
  }
}

// ------------------------------------------------------------------ helpers

const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[c]));
const enc = encodeURIComponent;
const NAV = 'application/atom+xml;profile=opds-catalog;kind=navigation';
const ACQ = 'application/atom+xml;profile=opds-catalog;kind=acquisition';
// Wire-format names (LEGIBLE-TEXT, text/x-legible, urn:legible, legible: keys) predate the
// rename to Legebble and stay as they are so phones, saved progress and reader apps keep working.
const LEGIBLE_TYPE = 'text/x-legible';

function send(res, status, type, body, extra) {
  res.writeHead(status, Object.assign({ 'Content-Type': type, 'Cache-Control': 'no-cache' }, extra || {}));
  res.end(body);
}

function firstLetter(b) {
  const c = (b.sort || '').charAt(0).toUpperCase();
  return /[A-Z]/.test(c) ? c : '#';
}

function authorKey(a) { return (a || 'Unknown').trim() || 'Unknown'; }

function topFolder(b) {
  const rel = b.files[0].rel;
  return rel.includes('/') ? rel.split('/')[0] : '';
}

// ------------------------------------------------------------------ OPDS

function feed(mode, opts) {
  const base = '/' + mode;
  const now = (lib.scannedAt || new Date()).toISOString();
  const links = [
    `<link rel="self" href="${esc(opts.self)}" type="${opts.kind === 'nav' ? NAV : ACQ}"/>`,
    `<link rel="start" href="${base}" type="${NAV}"/>`,
  ];
  links.push(`<link rel="search" href="${base}/opensearch.xml" type="application/opensearchdescription+xml"/>`);
  if (opts.next) links.push(`<link rel="next" href="${esc(opts.next)}" type="${ACQ}"/>`);
  return '<?xml version="1.0" encoding="UTF-8"?>\n' +
    '<feed xmlns="http://www.w3.org/2005/Atom" xmlns:dc="http://purl.org/dc/terms/" ' +
    'xmlns:opds="http://opds-spec.org/2010/catalog">\n' +
    `<id>urn:legible:${esc(opts.self)}</id>\n<title>${esc(opts.title)}</title>\n<updated>${now}</updated>\n` +
    links.join('\n') + '\n' + opts.entries.join('\n') + '\n</feed>\n';
}

function navEntry(title, href, content, acquisition) {
  return `<entry><title>${esc(title)}</title><id>urn:legible:${esc(href)}</id>` +
    `<updated>${(lib.scannedAt || new Date()).toISOString()}</updated>` +
    (content ? `<content type="text">${esc(content)}</content>` : '') +
    `<link rel="subsection" href="${esc(href)}" type="${acquisition ? ACQ : NAV}"/></entry>`;
}

function bookEntry(b, mode) {
  const parts = [
    `<entry><title>${esc(b.title)}</title><id>urn:legible:book:${b.id}</id>`,
    `<updated>${new Date(b.mtime).toISOString()}</updated>`,
  ];
  if (b.author) parts.push(`<author><name>${esc(b.author)}</name></author>`);
  const formats = b.files.map((f) => f.ext.toUpperCase()).join(', ');
  parts.push(`<content type="text">${esc(formats)}</content>`);
  if (mode === 'pebble') {
    parts.push(`<link rel="http://opds-spec.org/acquisition" href="/book/${b.id}/text" type="${LEGIBLE_TYPE}"/>`);
  } else {
    b.files.forEach((f, i) => {
      parts.push(`<link rel="http://opds-spec.org/acquisition" href="/book/${b.id}/file/${i}/${enc(f.name)}" ` +
        `type="${esc(f.type.split(';')[0])}" title="${f.ext.toUpperCase()}" length="${f.size}"/>`);
    });
    if (b.cover) {
      parts.push(`<link rel="http://opds-spec.org/image" href="/book/${b.id}/cover" type="image/jpeg"/>`);
      parts.push(`<link rel="http://opds-spec.org/image/thumbnail" href="/book/${b.id}/cover" type="image/jpeg"/>`);
    }
  }
  parts.push('</entry>');
  return parts.join('');
}

function bookList(mode, title, self, list, page) {
  const size = mode === 'pebble' ? 30 : 50;
  const start = page * size;
  const slice = list.slice(start, start + size);
  const sep = self.includes('?') ? '&' : '?';
  const next = start + size < list.length ? `${self}${sep}page=${page + 1}` : null;
  const pageInfo = list.length > size ? ` (${page + 1}/${Math.ceil(list.length / size)})` : '';
  return feed(mode, { title: title + pageInfo, self, kind: 'acq', next, entries: slice.map((b) => bookEntry(b, mode)) });
}

function groupBy(list, fn) {
  const m = new Map();
  for (const b of list) {
    const k = fn(b);
    if (!m.has(k)) m.set(k, []);
    m.get(k).push(b);
  }
  return m;
}

function navList(mode, title, self, items, page) {
  // items: [{title, href, content, acq}]
  const size = mode === 'pebble' ? 30 : 100;
  const start = page * size;
  const sep = self.includes('?') ? '&' : '?';
  const next = start + size < items.length ? `${self}${sep}page=${page + 1}` : null;
  return feed(mode, {
    title, self, kind: 'nav', next,
    entries: items.slice(start, start + size).map((i) => navEntry(i.title, i.href, i.content, i.acq)),
  });
}

function opds(mode, sub, query, res) {
  const base = '/' + mode;
  const page = Math.max(0, parseInt(query.get('page') || '0', 10) || 0);
  const books = lib.books;
  const xml = (body) => send(res, 200, 'application/atom+xml; charset=utf-8', body);

  if (sub === '' || sub === '/') {
    const authors = groupBy(books, (b) => authorKey(b.author)).size;
    return xml(feed(mode, {
      title: NAME, self: base, kind: 'nav', entries: [
        navEntry('Recently added', `${base}/recent`, 'Newest 30 books', true),
        navEntry('Authors', `${base}/authors`, `${authors} authors`),
        navEntry('Titles A-Z', `${base}/letters`, 'Browse by first letter'),
        navEntry('Folders', `${base}/folders`, 'Browse the library folders'),
        navEntry('All books', `${base}/all`, `${books.length} books`, true),
      ],
    }));
  }
  if (sub === '/recent') {
    const list = books.slice().sort((a, b) => b.mtime - a.mtime).slice(0, 30);
    return xml(bookList(mode, 'Recently added', `${base}/recent`, list, 0));
  }
  if (sub === '/all') return xml(bookList(mode, 'All books', `${base}/all`, books, page));

  if (sub === '/authors') {
    const groups = [...groupBy(books, (b) => authorKey(b.author))]
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([name, list]) => ({ title: name, href: `${base}/author?name=${enc(name)}`, content: `${list.length} book${list.length > 1 ? 's' : ''}`, acq: true }));
    return xml(navList(mode, 'Authors', `${base}/authors`, groups, page));
  }
  if (sub === '/author') {
    const name = query.get('name') || '';
    const list = books.filter((b) => authorKey(b.author) === name);
    return xml(bookList(mode, name, `${base}/author?name=${enc(name)}`, list, page));
  }
  if (sub === '/letters') {
    const groups = [...groupBy(books, firstLetter)].sort((a, b) => a[0].localeCompare(b[0]))
      .map(([l, list]) => ({ title: l, href: `${base}/letter?l=${enc(l)}`, content: `${list.length} books`, acq: true }));
    return xml(navList(mode, 'Titles A-Z', `${base}/letters`, groups, page));
  }
  if (sub === '/letter') {
    const l = query.get('l') || '';
    return xml(bookList(mode, 'Titles: ' + l, `${base}/letter?l=${enc(l)}`, books.filter((b) => firstLetter(b) === l), page));
  }
  if (sub === '/folders') {
    // Top-level folders holding several books become sub-catalogs; the rest are listed as books.
    const groups = groupBy(books, topFolder);
    const items = [];
    for (const [folder, list] of groups) {
      if (folder && list.length > 1) {
        items.push({ title: folder, href: `${base}/folder?f=${enc(folder)}`, content: `${list.length} books`, acq: true });
      }
    }
    items.sort((a, b) => a.title.localeCompare(b.title));
    const singles = books.filter((b) => { const f = topFolder(b); return !f || groups.get(f).length === 1; });
    items.push({ title: 'Single books', href: `${base}/all`, content: `${singles.length} folders with one book`, acq: true });
    return xml(navList(mode, 'Folders', `${base}/folders`, items, page));
  }
  if (sub === '/folder') {
    const f = query.get('f') || '';
    return xml(bookList(mode, f, `${base}/folder?f=${enc(f)}`, books.filter((b) => topFolder(b) === f), page));
  }
  if (sub === '/search') {
    const q = (query.get('q') || '').toLowerCase().trim();
    const words = q.split(/\s+/).filter(Boolean);
    const list = books.filter((b) => {
      const hay = (b.title + ' ' + b.author).toLowerCase();
      return words.every((w) => hay.includes(w));
    });
    return xml(bookList(mode, `Search: ${q}`, `${base}/search?q=${enc(q)}`, list, page));
  }
  if (sub === '/opensearch.xml') {
    return send(res, 200, 'application/opensearchdescription+xml; charset=utf-8',
      '<?xml version="1.0" encoding="UTF-8"?>\n<OpenSearchDescription xmlns="http://a9.com/-/spec/opensearch/1.1/">' +
      `<ShortName>${esc(NAME)}</ShortName><Description>Search ${esc(NAME)}</Description>` +
      `<Url type="${ACQ}" template="${base}/search?q={searchTerms}"/></OpenSearchDescription>`);
  }
  send(res, 404, 'text/plain', 'Not found');
}

// ------------------------------------------------------------------ files

function serveFile(req, res, file, type, downloadName) {
  let st;
  try { st = fs.statSync(file); } catch (e) { return send(res, 404, 'text/plain', 'File missing'); }
  const headers = { 'Content-Type': type, 'Accept-Ranges': 'bytes' };
  if (downloadName) headers['Content-Disposition'] = `attachment; filename*=UTF-8''${enc(downloadName)}`;
  const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
  if (m && (m[1] || m[2])) {
    let start = m[1] ? parseInt(m[1], 10) : st.size - parseInt(m[2], 10);
    let end = m[1] && m[2] ? parseInt(m[2], 10) : st.size - 1;
    if (start < 0 || start >= st.size || end < start) {
      res.writeHead(416, { 'Content-Range': `bytes */${st.size}` });
      return res.end();
    }
    end = Math.min(end, st.size - 1);
    res.writeHead(206, Object.assign(headers, { 'Content-Range': `bytes ${start}-${end}/${st.size}`, 'Content-Length': end - start + 1 }));
    return fs.createReadStream(file, { start, end }).pipe(res);
  }
  res.writeHead(200, Object.assign(headers, { 'Content-Length': st.size }));
  fs.createReadStream(file).pipe(res);
}

async function serveText(res, book) {
  try {
    const text = await bookText(book, ROOT, CACHE);
    send(res, 200, LEGIBLE_TYPE + '; charset=utf-8', legibleText(book, text));
  } catch (e) {
    console.error(`text ${book.id} (${book.title}):`, e.message);
    send(res, 422, 'text/plain; charset=utf-8', e.message);
  }
}

// ------------------------------------------------------------------ progress API

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) { reject(new Error('Body too large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

async function progressApi(req, res) {
  if (req.method === 'GET') return send(res, 200, 'application/json', JSON.stringify(progress.all()));
  try {
    const body = JSON.parse(await readBody(req, 512 * 1024));
    return send(res, 200, 'application/json', JSON.stringify(progress.merge(body.items)));
  } catch (e) {
    return send(res, 400, 'application/json', JSON.stringify({ error: e.message }));
  }
}

// What the watch app streams: /book/<id>/info (title, length, chapters) and
// /book/<id>/clean (the reading text as UTF-8, with byte-range support).
async function serveClean(req, res, book, what) {
  let c;
  try {
    c = await bookClean(book, ROOT, CACHE);
  } catch (e) {
    console.error(`clean ${book.id} (${book.title}):`, e.message);
    return send(res, 422, 'text/plain; charset=utf-8', e.message);
  }
  if (what === 'info') return send(res, 200, 'application/json; charset=utf-8', JSON.stringify(c.info));
  const size = c.bytes.length;
  const headers = { 'Content-Type': 'text/plain; charset=utf-8', 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-cache' };
  const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
  if (m && (m[1] || m[2])) {
    let start = m[1] ? parseInt(m[1], 10) : size - parseInt(m[2], 10);
    let end = m[1] && m[2] ? parseInt(m[2], 10) : size - 1;
    if (start < 0) start = 0;
    if (start >= size || end < start) {
      res.writeHead(416, { 'Content-Range': `bytes */${size}` });
      return res.end();
    }
    end = Math.min(end, size - 1);
    res.writeHead(206, Object.assign(headers, { 'Content-Range': `bytes ${start}-${end}/${size}`, 'Content-Length': end - start + 1 }));
    return res.end(c.bytes.subarray(start, end + 1));
  }
  res.writeHead(200, Object.assign(headers, { 'Content-Length': size }));
  res.end(c.bytes);
}

// ------------------------------------------------------------------ web page

function readingRows() {
  const rows = [];
  for (const [key, p] of Object.entries(progress.all())) {
    if (!p.total || !Number.isFinite(p.pos)) continue;
    const m = /^legible:([0-9a-f]{12})$/.exec(key);
    const book = m && lib.byId.get(m[1]);
    rows.push({ title: (book && book.title) || p.title || key, author: book ? book.author : '',
      pct: Math.min(100, Math.round((p.pos / p.total) * 100)), time: p.posTime || 0, marks: (p.bookmarks || []).length });
  }
  rows.sort((a, b) => b.time - a.time);
  return rows.slice(0, 20).map((r) =>
    `<li><b>${esc(r.title)}</b> <span>${esc(r.author)}</span><div class="bar"><i style="width:${r.pct}%"></i></div>` +
    `<span>${r.pct}% &middot; ${r.time ? new Date(r.time).toLocaleDateString() : ''}${r.marks ? ' &middot; ' + r.marks + ' bookmark' + (r.marks > 1 ? 's' : '') : ''}</span></li>`).join('\n');
}

function indexPage() {
  const reading = readingRows();
  const rows = lib.books.map((b) =>
    `<li><b>${esc(b.title)}</b> <span>${esc(b.author)}</span> ` +
    b.files.map((f, i) => `<a href="/book/${b.id}/file/${i}/${enc(f.name)}">${f.ext}</a>`).join(' ') +
    ` <a href="/book/${b.id}/text">text</a></li>`).join('\n');
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(NAME)}</title><style>
:root{--bg:#f6f4ef;--fg:#1d1b18;--muted:#6b665e;--line:#dcd7cc;--accent:#b4441c}
@media (prefers-color-scheme:dark){:root{--bg:#171614;--fg:#ece8e1;--muted:#9c968c;--line:#3a3732;--accent:#f08a5d}}
body{margin:0;padding:16px;max-width:860px;margin:auto;background:var(--bg);color:var(--fg);font:15px/1.5 system-ui,sans-serif}
h1{font:600 24px Georgia,serif}code{background:var(--line);padding:2px 6px;border-radius:4px}
ul{padding:0;list-style:none}li{padding:6px 0;border-bottom:1px solid var(--line)}span{color:var(--muted)}
a{color:var(--accent);margin-left:6px;font-size:13px}h2{font-size:13px;text-transform:uppercase;letter-spacing:.06em;color:var(--muted);margin-top:28px}
.bar{height:6px;background:var(--line);border-radius:3px;margin:6px 0 2px;overflow:hidden}.bar i{display:block;height:100%;background:var(--accent)}</style></head><body>
<h1>${esc(NAME)}</h1>
<p>${lib.books.length} books &middot; scanned ${lib.scannedAt ? lib.scannedAt.toLocaleString() : 'never'}</p>
<p>Reader apps (PocketBook, KOReader): <code>/opds</code> &middot; Legebble watch app: <code>/pebble</code></p>
${reading ? `<h2>Reading</h2><ul>${reading}</ul>` : ''}
<h2>Library</h2><ul>${rows}</ul></body></html>`;
}

// ------------------------------------------------------------------ router

function authorized(req) {
  if (!AUTH) return true;
  const h = req.headers.authorization || '';
  if (!h.startsWith('Basic ')) return false;
  const given = crypto.createHash('sha256').update(Buffer.from(h.slice(6), 'base64')).digest();
  const want = crypto.createHash('sha256').update(AUTH).digest();
  return crypto.timingSafeEqual(given, want);
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  const p = url.pathname;
  if (p === '/health') return send(res, 200, 'application/json', JSON.stringify({ ok: true, books: lib.books.length, scannedAt: lib.scannedAt }));
  if (!authorized(req)) return send(res, 401, 'text/plain', 'Login required', { 'WWW-Authenticate': `Basic realm="${NAME}"` });
  if (p === '/progress' && (req.method === 'GET' || req.method === 'POST')) return progressApi(req, res);
  if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'text/plain', 'Method not allowed');

  if (p === '/') return send(res, 200, 'text/html; charset=utf-8', indexPage());
  if (p === '/rescan') { rescan(); return send(res, 202, 'application/json', JSON.stringify({ books: lib.books.length, scanning: true })); }
  for (const mode of ['opds', 'pebble']) {
    if (p === '/' + mode || p.startsWith('/' + mode + '/')) return opds(mode, p.slice(mode.length + 1), url.searchParams, res);
  }
  const m = /^\/book\/([0-9a-f]{12})\/(text|info|clean|cover|file\/(\d+)(?:\/.*)?)$/.exec(p);
  if (m) {
    const book = lib.byId.get(m[1]);
    if (!book) return send(res, 404, 'text/plain', 'Unknown book');
    if (m[2] === 'text') return serveText(res, book);
    if (m[2] === 'info' || m[2] === 'clean') return serveClean(req, res, book, m[2]);
    if (m[2] === 'cover') {
      if (!book.cover) return send(res, 404, 'text/plain', 'No cover');
      return serveFile(req, res, path.join(ROOT, book.cover), /\.png$/i.test(book.cover) ? 'image/png' : 'image/jpeg');
    }
    const f = book.files[parseInt(m[3], 10)];
    if (!f) return send(res, 404, 'text/plain', 'Unknown file');
    return serveFile(req, res, path.join(ROOT, f.rel), f.type, f.name);
  }
  send(res, 404, 'text/plain', 'Not found');
});

if (require.main === module) {
  server.listen(PORT, () => {
    console.log(`Legebble server on :${PORT}, books in ${ROOT}`);
    setImmediate(rescan);
  });
  if (RESCAN_MIN > 0) setInterval(rescan, RESCAN_MIN * 60000).unref();
}

module.exports = { server, rescan, progress, reflow: require('./lib/convert').reflowPdfText };
