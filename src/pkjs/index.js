// Legebble - phone side (PebbleKit JS).
// Downloads and converts books, stores them on the phone, and streams text
// windows to the watch on request.

var T = require('./text');
var net = require('./net');
var books = require('./books');
var opds = require('./opds');
var dirlist = require('./dirlist');
var storage = require('./storage');
var config = require('./config');
var sync = require('./sync');
var shelf = require('./shelf');

// Must match src/c/legebble.h
var CMD = {
  SYNC: 1, GET_TEXT: 2, BROWSE: 3, DELETE: 4, SAVE_POS: 5,
  GET_TOC: 6, ADD_BM: 7, DEL_BM: 8, GET_BM: 9,
  LIB_BEGIN: 10, LIB_ITEM: 11, LIB_END: 12,
  TEXT_BEGIN: 19, TEXT: 20, TEXT_END: 21, TEXT_ERROR: 22, CHAPMAP: 23,
  TOC_BEGIN: 24, TOC_ITEM: 25, TOC_END: 26, BM_BEGIN: 27, BM_ITEM: 28, BM_END: 29,
  BROWSE_BEGIN: 30, BROWSE_ITEM: 31, BROWSE_END: 32,
  STATUS: 40, TOAST: 41, OPEN: 42
};
var KIND_UP = 4;
var KIND_OWNED = 5; // a catalog book that's already in the library
var TOAST_FAIL = 0, TOAST_OK = 1, TOAST_BUSY = 2;
var TITLE_BYTES = 39;
var SUB_BYTES = 31;
var TEXT_CHUNK = 1000;
var MAX_LISTING = 40;
var TOC_PAGE = 40;
var MAX_BOOKMARKS = 30;
var CHAPMAP_MAX = 24;
var GUTENBERG_OPDS = 'https://www.gutenberg.org/ebooks.opds/';
var SOURCE_LABELS = { calibre: 'Calibre', 'calibre-web': 'Calibre-Web', kavita: 'Kavita', komga: 'Komga',
  legebble: 'Legebble server', folder: 'Web folder', opds: 'OPDS catalog' };

// ---------------------------------------------------------------- messaging
var queue = [];
var sending = false;
var retries = 0;

function pump() {
  if (sending || !queue.length) return;
  sending = true;
  Pebble.sendAppMessage(queue[0], function () {
    queue.shift();
    sending = false;
    retries = 0;
    pump();
  }, function () {
    sending = false;
    if (++retries > 4) { queue.shift(); retries = 0; }
    setTimeout(pump, 250 * retries);
  });
}

function send(msg) { queue.push(msg); pump(); }

// Drop queued (not in-flight) messages matching a predicate.
function purge(pred) {
  var keep = sending && queue.length ? [queue[0]] : [];
  for (var i = keep.length; i < queue.length; i++) if (!pred(queue[i])) keep.push(queue[i]);
  queue = keep;
}

// Full-screen pop-up on the watch: busy (stays up), ok (checkmark), fail (cross).
function toast(kind, title, sub, id) {
  purge(function (m) { return m.Cmd === CMD.TOAST; });
  send({ Cmd: CMD.TOAST, Kind: kind, Id: id || 0, Title: T.truncateUtf8(title, 31), Sub: T.truncateUtf8(sub || '', TITLE_BYTES) });
}

function status(msg) {
  console.log('status: ' + msg);
  purge(function (m) { return m.Cmd === CMD.STATUS; });
  send({ Cmd: CMD.STATUS, Title: T.truncateUtf8(msg, 47) });
}

// ---------------------------------------------------------------- library
var mem = { id: null, bytes: null }; // decoded text of the most recently used book

function findBook(lib, id) {
  for (var i = 0; i < lib.length; i++) if (lib[i].id === id) return lib[i];
  return null;
}

function sendLibrary() {
  var lib = storage.loadLib();
  purge(function (m) { return m.Cmd >= CMD.LIB_BEGIN && m.Cmd <= CMD.LIB_END; });
  send({ Cmd: CMD.LIB_BEGIN, Count: lib.length });
  for (var i = 0; i < lib.length; i++) {
    var b = lib[i];
    send({
      Cmd: CMD.LIB_ITEM, Index: i, Id: b.id, Total: b.total, Offset: b.pos || 0,
      Time: Math.floor((b.posTime || 0) / 1000),
      Title: T.truncateUtf8(b.title, TITLE_BYTES), Sub: T.truncateUtf8(b.author || '', SUB_BYTES)
    });
  }
  send({ Cmd: CMD.LIB_END, Count: lib.length });
}

// Credentials are only ever sent to the host of the source they belong to.
function headersFor(url) {
  var sources = storage.loadCfg().sources;
  for (var i = 0; i < sources.length; i++) {
    var src = sources[i];
    if (src.user && net.hostOf(url) === net.hostOf(src.url)) return net.basicAuth(src.user, src.pass);
  }
  return {};
}

// Download + convert. cb(err, {title, author, bytes})
function download(url, cb, label) {
  net.fetchBinary(url, headersFor(url), function (err, data, ct) {
    if (err) return cb(err);
    if (label) toast(TOAST_BUSY, 'Converting...', label);
    setTimeout(function () {
      try {
        var parsed = books.importBytes(data, url, ct);
        cb(null, { title: parsed.title, author: parsed.author, bytes: T.utf8Encode(parsed.text), chapters: parsed.chapters || [] });
      } catch (e) {
        cb(e);
      }
    }, 50);
  });
}

function bookName(url) {
  var n = (url || '').split(/[?#]/)[0].replace(/\/+$/, '');
  n = n.slice(n.lastIndexOf('/') + 1);
  try { n = decodeURIComponent(n); } catch (e) { /* keep */ }
  return n || 'book';
}

// label: what to call the book while it downloads (catalog title or file name).
// openAfter: open it on the watch once it's in (picking a book in a catalog).
function importUrl(url, cb, label, openAfter) {
  label = label || bookName(url);
  toast(TOAST_BUSY, 'Downloading...', label);
  download(url, function (err, res) {
    if (err) {
      toast(TOAST_FAIL, 'Import failed', err.message);
      return cb && cb(err);
    }
    var lib = storage.loadLib();
    var book = null;
    for (var i = 0; i < lib.length; i++) if (lib[i].src === url) book = lib[i];
    if (!book) { book = { id: storage.nextId(lib), src: url, pos: 0, added: Date.now() }; lib.push(book); }
    book.title = res.title;
    book.author = res.author;
    book.total = res.bytes.length;
    book.chapters = res.chapters;
    book.opened = Date.now();
    storage.putText(lib, book, res.bytes); // a cache; re-downloaded later if it doesn't fit
    if (!storage.saveLib(lib)) {
      toast(TOAST_FAIL, 'Import failed', 'Phone storage is full');
      return cb && cb(new Error('storage full'));
    }
    mem = { id: book.id, bytes: res.bytes };
    sendLibrary();
    markOwned(url, book.id);
    if (openAfter) send({ Cmd: CMD.OPEN, Id: book.id });
    else toast(TOAST_OK, 'Added to library', res.title, book.id);
    if (cb) cb(null, book);
  }, label);
}

function importAll(urls, done) {
  if (!urls.length) return done && done();
  importUrl(urls[0], function () { importAll(urls.slice(1), done); });
}

function withBookBytes(book, cb) {
  if (mem.id === book.id && mem.bytes) return cb(null, mem.bytes);
  var bytes = storage.getText(book);
  if (bytes) {
    mem = { id: book.id, bytes: bytes };
    if (!book.chapters && book.src && !book.server) refreshBook(book.id, function () {}); // older import: fetch chapters
    return cb(null, bytes);
  }
  if (!book.src) return cb(new Error('Book text missing'));
  status('Re-downloading...');
  refreshBook(book.id, function (err, fresh) {
    if (err) return cb(err);
    status('Ready');
    cb(null, fresh);
  });
}

// Download a library book again (cache lost, or imported before chapters existed).
function refreshBook(id, cb) {
  var lib0 = storage.loadLib();
  var book = findBook(lib0, id);
  if (!book || !book.src) return cb(new Error('Book text missing'));
  download(book.src, function (err, res) {
    if (err) return cb(err);
    var lib = storage.loadLib();
    var b = findBook(lib, id);
    if (b) {
      var totalChanged = b.total !== res.bytes.length;
      b.total = res.bytes.length;
      b.chapters = res.chapters;
      storage.putText(lib, b, res.bytes);
      storage.saveLib(lib);
      if (totalChanged) sendLibrary();
    }
    mem = { id: id, bytes: res.bytes };
    cb(null, res.bytes);
  });
}

// Chapter starts around a text window: the chapter before the one containing
// `s`, every chapter starting inside [s, e), and the first one after.
// Packed as 6 bytes each: offset (u32 LE), chapter index (u16 LE).
function chapterMap(book, s, e) {
  var ch = book.chapters || [];
  if (!ch.length) return null;
  var cur = -1;
  for (var i = 0; i < ch.length && ch[i][0] <= s; i++) cur = i;
  var first = Math.max(0, cur - 1), list = [];
  for (var j = first; j < ch.length && list.length < CHAPMAP_MAX; j++) {
    list.push(j);
    if (ch[j][0] >= e) break;
  }
  var data = [];
  for (var k = 0; k < list.length; k++) {
    var off = ch[list[k]][0], idx = list[k];
    data.push(off & 255, (off >>> 8) & 255, (off >>> 16) & 255, (off >>> 24) & 255, idx & 255, (idx >>> 8) & 255);
  }
  return data;
}

// Send the watch the window [offset, offset+length) of a book's reading text.
// bytes covers [base, base + bytes.length) of it; cuts land on character boundaries.
function emitWindow(id, book, bytes, base, offset, length) {
  var total = book.total, hi = base + bytes.length;
  var s = Math.max(base, Math.min(offset, total, hi));
  while (s > base && (bytes[s - base] & 0xC0) === 0x80) s--;
  var e = Math.min(total, hi, s + Math.max(0, length));
  while (e < hi && e > s && (bytes[e - base] & 0xC0) === 0x80) e--;
  purge(function (m) { return m.Cmd >= CMD.TEXT_BEGIN && m.Cmd <= CMD.CHAPMAP; });
  send({ Cmd: CMD.TEXT_BEGIN, Id: id, Offset: s, Length: e - s, Total: total });
  var map = chapterMap(book, s, e);
  send(map ? { Cmd: CMD.CHAPMAP, Id: id, Count: book.chapters.length, Data: map } : { Cmd: CMD.CHAPMAP, Id: id, Count: 0 });
  for (var p = s; p < e; p += TEXT_CHUNK) {
    send({ Cmd: CMD.TEXT, Id: id, Offset: p,
      Data: Array.prototype.slice.call(bytes.subarray(p - base, Math.min(e, p + TEXT_CHUNK) - base)) });
  }
  send({ Cmd: CMD.TEXT_END, Id: id, Offset: s, Length: e - s });
}

function textError(id, msg) {
  send({ Cmd: CMD.TEXT_ERROR, Id: id });
  status('Failed: ' + msg);
}

function serveText(id, offset, length) {
  var lib = storage.loadLib();
  var book = findBook(lib, id);
  if (!book) {
    send({ Cmd: CMD.TEXT_ERROR, Id: id });
    return status('Book not found on phone');
  }
  book.opened = Date.now();
  storage.saveLib(lib);
  if (book.server) return serveServerText(id, book, offset, length);
  withBookBytes(book, function (err, bytes) {
    if (err) return textError(id, err.message);
    var fresh = findBook(storage.loadLib(), id) || book;
    fresh.total = bytes.length;
    emitWindow(id, fresh, bytes, 0, offset, length);
  });
}

// Server books: memory, then the current-book cache, then a byte range from the
// server (while the whole book downloads in the background for next time).
function serveServerText(id, book, offset, length) {
  var headers = headersFor(book.src);
  shelf.ensureInfo(book, headers, function (err, b, changed) {
    if (err) return textError(id, err.message);
    if (changed) sendLibrary();
    if (mem.id === id && mem.bytes && mem.bytes.length === b.total) return emitWindow(id, b, mem.bytes, 0, offset, length);
    var cached = storage.getCurrent(b.key, b.total);
    if (cached) {
      mem = { id: id, bytes: cached };
      return emitWindow(id, b, cached, 0, offset, length);
    }
    var start = Math.max(0, Math.min(offset, b.total));
    shelf.fetchRange(b, headers, start, Math.min(b.total, start + length), function (err2, bytes, from) {
      if (err2) return textError(id, err2.message);
      emitWindow(id, b, bytes, from, offset, length);
    });
    shelf.fetchAll(b, headers, function (err3, all) { if (!err3) mem = { id: id, bytes: all }; });
  });
}

// Pick a book from a Legebble server's catalog: put it on the shelf and open it.
function openServerBook(href, label) {
  toast(TOAST_BUSY, 'Opening...', label || '');
  shelf.open(href, headersFor(href), function (err, book) {
    if (err) return toast(TOAST_FAIL, 'Could not open', err.message);
    sync.schedulePush();
    sendLibrary();
    markOwned(href, book.id);
    send({ Cmd: CMD.OPEN, Id: book.id });
  });
}

function deleteBook(id) {
  var lib = storage.loadLib();
  var out = [];
  for (var i = 0; i < lib.length; i++) {
    if (lib[i].id !== id) { out.push(lib[i]); continue; }
    if (lib[i].server) {
      // Leave the server shelf (on every phone); the book itself stays on the server.
      sync.pushItems([{ key: lib[i].key, shelf: false, shelfTime: Date.now() }]);
      storage.clearCurrent();
    } else {
      storage.dropText(lib[i]);
    }
  }
  storage.saveLib(out);
  if (mem.id === id) mem = { id: null, bytes: null };
}

// time: seconds (watch clock). Newest position wins.
function savePos(id, pos, time) {
  var lib = storage.loadLib();
  var b = findBook(lib, id);
  if (!b) return;
  var t = time ? time * 1000 : Date.now();
  if (t < (b.posTime || 0)) return;
  b.pos = pos;
  b.posTime = t;
  b.syncDirty = true;
  storage.saveLib(lib);
  sync.schedulePush();
}

// ---------------------------------------------------------------- chapters + bookmarks

function sendToc(id, pos, start) {
  var book = findBook(storage.loadLib(), id);
  if (!book) return;
  var go = function (b) {
    var ch = b.chapters || [];
    var cur = -1; // -1: before the first chapter
    for (var i = 0; i < ch.length && ch[i][0] <= pos; i++) cur = i;
    if (start < 0) start = Math.max(0, Math.min(cur - 8, ch.length - TOC_PAGE));
    var end = Math.min(ch.length, start + TOC_PAGE);
    purge(function (m) { return m.Cmd >= CMD.TOC_BEGIN && m.Cmd <= CMD.TOC_END; });
    send({ Cmd: CMD.TOC_BEGIN, Id: id, Count: ch.length, Index: start, Kind: cur });
    for (var k = start; k < end; k++) {
      send({ Cmd: CMD.TOC_ITEM, Id: id, Index: k, Offset: ch[k][0], Title: T.truncateUtf8(ch[k][1], 31) });
    }
    send({ Cmd: CMD.TOC_END, Id: id, Count: ch.length });
  };
  if (book.server) {
    return shelf.ensureInfo(book, headersFor(book.src), function (err, b) { go(b || book); });
  }
  if (book.chapters || !book.src) return go(book);
  status('Finding chapters...');
  refreshBook(id, function () { status(''); go(findBook(storage.loadLib(), id) || book); });
}

function sendBookmarks(id) {
  var book = findBook(storage.loadLib(), id);
  var bms = (book && book.bookmarks) || [];
  purge(function (m) { return m.Cmd >= CMD.BM_BEGIN && m.Cmd <= CMD.BM_END; });
  send({ Cmd: CMD.BM_BEGIN, Id: id, Count: bms.length });
  for (var i = 0; i < bms.length; i++) {
    send({ Cmd: CMD.BM_ITEM, Id: id, Index: i, Offset: bms[i].pos, Title: T.truncateUtf8(bms[i].label || '', 31) });
  }
  send({ Cmd: CMD.BM_END, Id: id, Count: bms.length });
}

function editBookmark(id, pos, time, label, add) {
  var lib = storage.loadLib();
  var b = findBook(lib, id);
  if (!b) return;
  var bms = (b.bookmarks || []).filter(function (x) { return x.pos !== pos; });
  if (add) bms.push({ pos: pos, label: label || '', time: time ? time * 1000 : Date.now() });
  bms.sort(function (x, y) { return x.pos - y.pos; });
  if (bms.length > MAX_BOOKMARKS) bms = bms.slice(bms.length - MAX_BOOKMARKS);
  b.bookmarks = bms;
  b.bmTime = Date.now();
  b.syncDirty = true;
  storage.saveLib(lib);
  sync.schedulePush();
}

// ---------------------------------------------------------------- browsing
var stack = [];

function rootFeed() {
  var sources = storage.loadCfg().sources;
  var entries = [];
  for (var i = 0; i < sources.length; i++) {
    entries.push({ title: sources[i].name || net.hostOf(sources[i].url),
      sub: SOURCE_LABELS[sources[i].type] || net.hostOf(sources[i].url),
      kind: opds.KIND_FOLDER, href: sources[i].url });
  }
  entries.push({ title: 'Project Gutenberg', sub: 'Free public-domain books', kind: opds.KIND_FOLDER, href: GUTENBERG_OPDS });
  if (!sources.length) {
    entries.push({ title: 'Add your library', sub: 'Set up sources in app settings', kind: opds.KIND_INFO });
  }
  return { title: 'Get books', entries: entries, next: null };
}

function ownedMap() {
  var lib = storage.loadLib(), m = {};
  for (var i = 0; i < lib.length; i++) if (lib[i].src) m[lib[i].src] = lib[i].id;
  return m;
}

function itemMsg(i, it) {
  return { Cmd: CMD.BROWSE_ITEM, Index: i, Kind: it.kind, Id: it.id || 0,
    Title: T.truncateUtf8(it.title, TITLE_BYTES), Sub: T.truncateUtf8(it.sub || '', SUB_BYTES) };
}

// After an import, flip that catalog row to "in library" without reloading the list.
function markOwned(url, id) {
  var top = stack[stack.length - 1];
  if (!top || !top.shown) return;
  for (var i = 0; i < top.shown.length; i++) {
    var it = top.shown[i];
    if (it.href === url && (it.kind === opds.KIND_BOOK || it.kind === KIND_OWNED)) {
      it.kind = KIND_OWNED;
      it.id = id;
      it.sub = 'In library';
      send(itemMsg(i, it));
    }
  }
}

function sendListing() {
  var top = stack[stack.length - 1];
  var items = [];
  if (stack.length > 1) items.push({ title: '< Back', sub: stack[stack.length - 2].title, kind: KIND_UP });
  items = items.concat(top.entries.slice(0, MAX_LISTING - items.length - (top.next ? 1 : 0)));
  if (top.next) items.push({ title: 'More...', sub: 'Next page', kind: opds.KIND_MORE, href: top.next });
  var owned = ownedMap();
  items = items.map(function (it) {
    if (it.kind !== opds.KIND_BOOK || !owned[it.href]) return it;
    return { title: it.title, sub: 'In library', kind: KIND_OWNED, href: it.href, id: owned[it.href] };
  });
  top.shown = items;
  purge(function (m) { return m.Cmd >= CMD.BROWSE_BEGIN && m.Cmd <= CMD.BROWSE_END; });
  send({ Cmd: CMD.BROWSE_BEGIN, Title: T.truncateUtf8(top.title, TITLE_BYTES), Count: items.length, Index: stack.length - 1 });
  for (var i = 0; i < items.length; i++) {
    send(itemMsg(i, items[i]));
  }
  send({ Cmd: CMD.BROWSE_END, Count: items.length });
}

function loadFeed(url, replaceTop) {
  status('Loading catalog...');
  net.fetchText(url, headersFor(url), function (err, xml) {
    if (err) return status('Failed: ' + err.message);
    var feed;
    try { feed = opds.parseFeed(xml, url); } catch (e) {
      if (!dirlist.looksLikeListing(xml)) return status('Failed: ' + e.message);
      feed = dirlist.parseListing(xml, url);
    }
    if (!feed.entries.length && !feed.next) return status(feed.isListing ? 'No books in this folder' : 'Catalog is empty');
    // A web folder holding exactly one book (e.g. "1984 by George Orwell/"): just import it.
    var readable = feed.entries.filter(function (e) { return e.kind === opds.KIND_BOOK; });
    if (feed.isListing && readable.length === 1 && feed.entries.length === 1) {
      return importUrl(readable[0].href, null, readable[0].title, true);
    }
    if (replaceTop) stack[stack.length - 1] = feed; else stack.push(feed);
    status('');
    sendListing();
  });
}

function browse(index) {
  if (index < 0 || !stack.length) { stack = [rootFeed()]; return sendListing(); }
  var top = stack[stack.length - 1];
  var item = top.shown && top.shown[index];
  if (!item) return;
  if (item.kind === KIND_UP) { stack.pop(); sendListing(); }
  else if (item.kind === opds.KIND_FOLDER) loadFeed(item.href, false);
  else if (item.kind === opds.KIND_MORE) loadFeed(item.href, true);
  else if (item.kind === opds.KIND_BOOK) {
    if (shelf.isServerBook(item.href)) openServerBook(item.href, item.title);
    else importUrl(item.href, null, item.title, true);
  }
  else if (item.kind === KIND_OWNED) toast(TOAST_OK, 'Already in library', item.title, item.id);
  else status(item.sub || item.title);
}

// Web folders need a trailing slash so relative links resolve inside the folder
// ("http://host:8000/books" -> "http://host:8000/books/"). Catalog URLs are left alone
// (a Kavita URL ends in an API key, for example).
function normalizeSourceUrl(url, type) {
  url = url.trim();
  var path = url.replace(/^[a-z]+:\/\/[^\/]*/i, '').split(/[?#]/)[0];
  if (!path) return url + '/';
  var last = path.slice(path.lastIndexOf('/') + 1);
  if (type === 'folder' && last && last.indexOf('.') < 0) return url + '/';
  return url;
}

// ---------------------------------------------------------------- events
Pebble.addEventListener('ready', function () {
  console.log('Legebble JS ready');
  var lib = storage.loadLib();
  if (shelf.migrate(lib)) storage.saveLib(lib);  // books imported from a Legebble server join its shelf
  sendLibrary();
  sync.pull(function (changed) { if (changed) sendLibrary(); });
});

Pebble.addEventListener('appmessage', function (e) {
  var p = e.payload;
  switch (p.Cmd) {
    case CMD.SYNC:
      sendLibrary();
      sync.pull(function (changed) { if (changed) sendLibrary(); });
      break;
    case CMD.GET_TEXT: serveText(p.Id, p.Offset, p.Length); break;
    case CMD.BROWSE: browse(p.Index); break;
    case CMD.DELETE: deleteBook(p.Id); sendLibrary(); status('Removed'); break;
    case CMD.SAVE_POS: savePos(p.Id, p.Offset, p.Time); break;
    case CMD.GET_TOC: sendToc(p.Id, p.Offset, p.Index); break;
    case CMD.GET_BM: sendBookmarks(p.Id); break;
    case CMD.ADD_BM: editBookmark(p.Id, p.Offset, p.Time, p.Title, true); break;
    case CMD.DEL_BM: editBookmark(p.Id, p.Offset, p.Time, '', false); sendBookmarks(p.Id); break;
  }
});

Pebble.addEventListener('showConfiguration', function () {
  var html = config.buildPage(storage.loadCfg(), storage.loadLib());
  Pebble.openURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));
});

Pebble.addEventListener('webviewclosed', function (e) {
  if (!e || !e.response) return;
  var d;
  try { d = JSON.parse(e.response); }
  catch (x) {
    try { d = JSON.parse(decodeURIComponent(e.response)); } catch (y) { return; }
  }
  var sources = [];
  for (var s = 0; s < (d.sources || []).length; s++) {
    var src = d.sources[s];
    if (src && /^https?:\/\//i.test(src.url || '')) {
      sources.push({ type: src.type || '', name: src.name || '', url: normalizeSourceUrl(src.url, src.type),
        user: src.user || '', pass: src.pass || '' });
    }
  }
  storage.saveCfg({ sources: sources });
  var rm = d.remove || [];
  for (var i = 0; i < rm.length; i++) deleteBook(rm[i]);
  sendLibrary();
  importAll(d.imports || [], function () {
    if ((d.imports || []).length) status('Imports finished');
  });
});
