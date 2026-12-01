// Books from a Legebble server ("the NAS is the library").
//
// A server book isn't downloaded into the phone library. Its library entry holds
// only metadata ({server: true, key: "legible:<id>", src: ".../book/<id>/text"});
// the text is streamed from /book/<id>/clean in byte ranges, and the book being
// read is cached whole in one storage slot. The list of started books (the
// "shelf"), positions and bookmarks live on the server (see sync.js).
var net = require('./net');
var storage = require('./storage');

var BOOK_RE = /^(https?:\/\/.+?)\/book\/([0-9a-f]{12})\/text$/;

function parse(src) {
  var m = BOOK_RE.exec(src || '');
  return m ? { base: m[1], hex: m[2] } : null;
}

// Is this catalog link a book on a Legebble server we read from directly?
function isServerBook(href) {
  var p = parse(href);
  if (!p) return false;
  var sources = storage.loadCfg().sources;
  for (var i = 0; i < sources.length; i++) {
    var u = sources[i].url || '';
    if (u.indexOf(p.base + '/') === 0 && /\/pebble\/?$/i.test(u)) return true;
  }
  return false;
}

function keyOf(src) {
  var p = parse(src);
  return p ? 'legible:' + p.hex : null;
}

function fetchInfo(src, headers, cb) {
  var p = parse(src);
  net.fetchText(p.base + '/book/' + p.hex + '/info', headers, function (err, txt) {
    if (err) return cb(err);
    try { cb(null, JSON.parse(txt)); } catch (e) { cb(new Error('Bad book info')); }
  });
}

// Put a server book on the shelf (or refresh it) and return its library entry.
function open(src, headers, cb) {
  fetchInfo(src, headers, function (err, info) {
    if (err) return cb(err);
    var lib = storage.loadLib();
    var key = keyOf(src), book = null;
    for (var i = 0; i < lib.length; i++) if (lib[i].key === key || lib[i].src === src) book = lib[i];
    if (!book) { book = { id: storage.nextId(lib), pos: 0, added: Date.now() }; lib.push(book); }
    if (book.total && book.total !== info.total) {
      book.posTotal = book.posTotal || book.total;  // re-anchored when the text is next served
      book.bmTotal = book.bmTotal || book.total;
    }
    book.server = true;
    book.key = key;
    book.src = src;
    book.title = info.title;
    book.author = info.author;
    book.total = info.total;
    book.chapters = info.chapters || [];
    book.opened = Date.now();
    if (!book.shelf) { book.shelf = true; book.shelfTime = Date.now(); }
    book.syncDirty = true;
    if (!storage.saveLib(lib)) return cb(new Error('Phone storage is full'));
    cb(null, book);
  });
}

// Make sure a server book's entry has its length and chapters (shelf entries
// adopted from another phone start without chapters). With `force`, check with the
// server anyway: its text may have changed (new conversion, edited file).
// cb(err, book, totalChanged)
function ensureInfo(book, headers, cb, force) {
  if (!force && book.chapters && book.total) return cb(null, book, false);
  fetchInfo(book.src, headers, function (err, info) {
    if (err) {
      // Offline but already known: carry on with what we have.
      if (force && book.chapters && book.total) return cb(null, book, false);
      return cb(err);
    }
    var lib = storage.loadLib();
    for (var i = 0; i < lib.length; i++) {
      if (lib[i].id !== book.id) continue;
      var old = lib[i].total;
      var changed = old !== info.total;
      if (changed && old) {
        // Remember what the position and bookmarks referred to (re-anchored later).
        lib[i].posTotal = lib[i].posTotal || old;
        lib[i].bmTotal = lib[i].bmTotal || old;
      }
      lib[i].total = info.total;
      lib[i].chapters = info.chapters || [];
      lib[i].title = info.title || lib[i].title;
      lib[i].author = info.author || lib[i].author;
      storage.saveLib(lib);
      return cb(null, lib[i], changed);
    }
    cb(new Error('Book not in library'));
  });
}

// Fetch bytes [s, e) of the reading text (a little extra on each side so the
// caller can cut on character boundaries). cb(err, bytes, startOffset)
function fetchRange(book, headers, s, e, cb) {
  var p = parse(book.src);
  var from = Math.max(0, s - 4), to = Math.min(book.total, e + 4);
  var h = {};
  for (var k in headers) h[k] = headers[k];
  h.Range = 'bytes=' + from + '-' + (to - 1);
  net.fetchBinary(p.base + '/book/' + p.hex + '/clean', h, function (err, bytes) {
    if (err) return cb(err);
    // A server without range support sends everything; use the part we asked for.
    if (bytes.length === book.total && (from > 0 || to < book.total)) bytes = bytes.subarray(from, to);
    cb(null, bytes, from);
  });
}

// Download the whole reading text (for the current-book cache).
var fullInFlight = {};
function fetchAll(book, headers, cb) {
  if (fullInFlight[book.key]) { fullInFlight[book.key].push(cb); return; }
  fullInFlight[book.key] = [cb];
  var p = parse(book.src);
  net.fetchBinary(p.base + '/book/' + p.hex + '/clean', headers, function (err, bytes) {
    var cbs = fullInFlight[book.key];
    delete fullInFlight[book.key];
    if (!err && bytes.length !== book.total) err = new Error('Book changed on the server');
    if (!err) storage.putCurrent(book.key, bytes);
    for (var i = 0; i < cbs.length; i++) cbs[i](err, bytes);
  });
}

// One-time move of books imported from a Legebble server into the shelf model:
// their phone copies are dropped and they're marked for the server shelf.
function migrate(lib) {
  var changed = false;
  for (var i = 0; i < lib.length; i++) {
    var b = lib[i];
    if (b.server || !isServerBook(b.src)) continue;
    storage.dropText(b);
    b.server = true;
    b.key = keyOf(b.src);
    b.shelf = true;
    b.shelfTime = b.added || Date.now();
    b.syncDirty = true;
    changed = true;
  }
  return changed;
}

module.exports = {
  isServerBook: isServerBook, keyOf: keyOf, open: open, ensureInfo: ensureInfo,
  fetchRange: fetchRange, fetchAll: fetchAll, migrate: migrate, parse: parse
};
