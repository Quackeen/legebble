// The phone-side library: importing books, sending the list to the watch, serving
// text windows, positions, chapters and bookmarks.
var T = require('./text');
var net = require('./net');
var books = require('./books');
var storage = require('./storage');
var sync = require('./sync');
var shelf = require('./shelf');
var anchor = require('./anchor');
var M = require('./messaging');

var CMD = M.CMD, TOAST = M.TOAST, L = M.LIMITS;
var send = M.send, toast = M.toast, status = M.status;
var TOC_PAGE = 40;
var MAX_BOOKMARKS = 30;

var mem = { id: null, bytes: null }; // decoded text of the most recently used book

function browse() { return require('./browse'); } // (circular: browse uses the library)

function findBook(lib, id) {
  for (var i = 0; i < lib.length; i++) if (lib[i].id === id) return lib[i];
  return null;
}

function byRecent(a, b) {
  return ((b.opened || b.added || 0) - (a.opened || a.added || 0)) || (b.id - a.id);
}

// The books the watch shows: the most recently opened, as many as it holds.
function watchBooks(lib) {
  return lib.slice().sort(byRecent).slice(0, L.MAX_BOOKS);
}

function sendLibrary() {
  var list = watchBooks(storage.loadLib());
  M.purgeRange(CMD.LIB_BEGIN, CMD.LIB_END);
  send({ Cmd: CMD.LIB_BEGIN, Count: list.length });
  for (var i = 0; i < list.length; i++) {
    var b = list[i];
    send({
      Cmd: CMD.LIB_ITEM, Index: i, Id: b.id, Total: b.total, Offset: b.pos || 0,
      Time: Math.floor((b.posTime || 0) / 1000),
      Title: T.truncateUtf8(b.title, L.TITLE_BYTES), Sub: T.truncateUtf8(b.author || '', L.AUTHOR_BYTES)
    });
  }
  send({ Cmd: CMD.LIB_END, Count: list.length });
}

// Mark a book as the most recently opened (if it isn't already). Returns true if changed.
function touch(lib, book) {
  var newest = 0;
  for (var i = 0; i < lib.length; i++) if (lib[i] !== book) newest = Math.max(newest, lib[i].opened || 0);
  if ((book.opened || 0) > newest) return false;
  book.opened = Math.max(Date.now(), newest + 1);
  return true;
}

// Credentials are only sent to the server of the source they belong to, and never
// over plain http when the source itself uses https.
function headersFor(url) {
  var sources = storage.loadCfg().sources;
  for (var i = 0; i < sources.length; i++) {
    var src = sources[i];
    if (!src.user || net.hostOf(url) !== net.hostOf(src.url)) continue;
    if (/^https:/i.test(src.url) && !/^https:/i.test(url)) continue;
    return net.basicAuth(src.user, src.pass);
  }
  return {};
}

// The text changed under a book (re-downloaded, converted differently): move its
// position and bookmarks onto the new text and, if it's open, the watch with it.
// Call before updating book.total.
function adoptText(book, bytes) {
  var moved = anchor.reanchorBook(book, bytes);
  if (moved) send({ Cmd: CMD.JUMP, Id: book.id, Offset: book.pos || 0 });
  return moved;
}

// Download + convert. cb(err, {title, author, bytes, chapters})
function download(url, cb, label) {
  net.fetchBinary(url, headersFor(url), function (err, data, ct) {
    if (err) return cb(err);
    if (label) toast(TOAST.BUSY, 'Converting...', label);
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
  toast(TOAST.BUSY, 'Downloading...', label);
  download(url, function (err, res) {
    if (err) {
      toast(TOAST.FAIL, 'Import failed', err.message);
      return cb && cb(err);
    }
    var lib = storage.loadLib();
    var book = null;
    for (var i = 0; i < lib.length; i++) if (lib[i].src === url) book = lib[i];
    if (!book) { book = { id: storage.nextId(lib), src: url, pos: 0, added: Date.now() }; lib.push(book); }
    else if (book.total) adoptText(book, res.bytes);
    book.title = res.title;
    book.author = res.author;
    book.total = res.bytes.length;
    book.chapters = res.chapters;
    book.opened = Date.now();
    storage.putText(lib, book, res.bytes); // a cache; re-downloaded later if it doesn't fit
    if (!storage.saveLib(lib)) {
      toast(TOAST.FAIL, 'Import failed', 'Phone storage is full');
      return cb && cb(new Error('storage full'));
    }
    mem = { id: book.id, bytes: res.bytes };
    sendLibrary();
    browse().markOwned(url, book.id);
    if (openAfter) send({ Cmd: CMD.OPEN, Id: book.id });
    else toast(TOAST.OK, 'Added to library', res.title, book.id);
    if (book.syncDirty) sync.schedulePush();
    if (cb) cb(null, book);
  }, label);
}

function importAll(urls, done) {
  if (!urls.length) return done && done();
  importUrl(urls[0], function () { importAll(urls.slice(1), done); });
}

// Open a library book on the watch (it may not be among the books the watch holds).
function openBook(id) {
  var lib = storage.loadLib();
  var book = findBook(lib, id);
  if (!book) return toast(TOAST.FAIL, 'Not in library', '');
  touch(lib, book);
  storage.saveLib(lib);
  sendLibrary();
  send({ Cmd: CMD.OPEN, Id: id });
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
      if (totalChanged) adoptText(b, res.bytes);
      b.total = res.bytes.length;
      b.chapters = res.chapters;
      storage.putText(lib, b, res.bytes);
      storage.saveLib(lib);
      if (totalChanged) { sendLibrary(); sync.schedulePush(); }
    }
    mem = { id: id, bytes: res.bytes };
    cb(null, res.bytes);
  });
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

// Chapter starts around a text window: the chapter before the one containing
// `s`, every chapter starting inside [s, e), and the first one after.
// Packed as 6 bytes each: offset (u32 LE), chapter index (u16 LE).
function chapterMap(book, s, e) {
  var ch = book.chapters || [];
  if (!ch.length) return null;
  var cur = -1;
  for (var i = 0; i < ch.length && ch[i][0] <= s; i++) cur = i;
  var first = Math.max(0, cur - 1), list = [];
  for (var j = first; j < ch.length && list.length < L.CHAPMAP_MAX; j++) {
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
  M.purgeRange(CMD.TEXT_BEGIN, CMD.CHAPMAP);
  send({ Cmd: CMD.TEXT_BEGIN, Id: id, Offset: s, Length: e - s, Total: total });
  var map = chapterMap(book, s, e);
  send(map ? { Cmd: CMD.CHAPMAP, Id: id, Count: book.chapters.length, Data: map } : { Cmd: CMD.CHAPMAP, Id: id, Count: 0 });
  for (var p = s; p < e; p += L.TEXT_CHUNK) {
    send({ Cmd: CMD.TEXT, Id: id, Offset: p,
      Data: Array.prototype.slice.call(bytes.subarray(p - base, Math.min(e, p + L.TEXT_CHUNK) - base)) });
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
  if (touch(lib, book)) storage.saveLib(lib);  // only when it isn't already the newest
  if (book.server) return serveServerText(id, book, offset, length);
  withBookBytes(book, function (err, bytes) {
    if (err) return textError(id, err.message);
    var fresh = findBook(storage.loadLib(), id) || book;
    fresh.total = bytes.length;
    emitWindow(id, fresh, bytes, 0, offset, length);
  });
}

// A server book whose text changed on the server (new conversion, edited file):
// fetch the new text, move the position onto it, then serve.
function adoptServerText(book, headers, cb) {
  shelf.fetchAll(book, headers, function (err, all) {
    if (err) return cb(err);
    var lib = storage.loadLib();
    var b = findBook(lib, book.id);
    if (b) {
      b.total = b.posTotal || b.total;  // what the position referred to
      adoptText(b, all);
      b.total = all.length;
      storage.saveLib(lib);
      sendLibrary();
      sync.schedulePush();
    }
    mem = { id: book.id, bytes: all };
    cb(null, b || book, all);
  });
}

// Server books: memory, then the current-book cache, then a byte range from the
// server (while the whole book downloads in the background for next time).
var infoChecked = {};  // server books whose info was refreshed this session
function serveServerText(id, book, offset, length) {
  var headers = headersFor(book.src);
  var force = !infoChecked[id];
  shelf.ensureInfo(book, headers, function (err, b, changed) {
    if (err) return textError(id, err.message);
    infoChecked[id] = true;
    var moved = (b.posTotal && b.posTotal !== b.total && b.pos > 0) ||
      (b.bmTotal && b.bmTotal !== b.total && b.bookmarks && b.bookmarks.length);
    if (moved) {
      return adoptServerText(b, headers, function (err2, nb, all) {
        if (err2) return textError(id, err2.message);
        emitWindow(id, nb, all, 0, offset, length);
      });
    }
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
  }, force);
}

// Pick a book from a Legebble server's catalog: put it on the shelf and open it.
function openServerBook(href, label) {
  toast(TOAST.BUSY, 'Opening...', label || '');
  shelf.open(href, headersFor(href), function (err, book) {
    if (err) return toast(TOAST.FAIL, 'Could not open', err.message);
    sync.schedulePush();
    sendLibrary();
    browse().markOwned(href, book.id);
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

// time: seconds (watch clock). Newest position wins. snip: the first words there.
function savePos(id, pos, time, snip) {
  var lib = storage.loadLib();
  var b = findBook(lib, id);
  if (!b) return;
  var t = time ? time * 1000 : Date.now();
  if (t < (b.posTime || 0)) return;
  if (b.pos !== pos) b.posSnip = '';
  b.pos = pos;
  b.posTime = t;
  b.posTotal = b.total;
  if (snip) b.posSnip = snip;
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
    M.purgeRange(CMD.TOC_BEGIN, CMD.TOC_END);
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
  M.purgeRange(CMD.BM_BEGIN, CMD.BM_END);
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
  b.bmTotal = b.total;
  b.syncDirty = true;
  storage.saveLib(lib);
  sync.schedulePush();
}

module.exports = {
  findBook: findBook, watchBooks: watchBooks, byRecent: byRecent, sendLibrary: sendLibrary, headersFor: headersFor,
  importUrl: importUrl, importAll: importAll, openBook: openBook, openServerBook: openServerBook,
  serveText: serveText, deleteBook: deleteBook, savePos: savePos,
  sendToc: sendToc, sendBookmarks: sendBookmarks, editBookmark: editBookmark, chapterMap: chapterMap
};
