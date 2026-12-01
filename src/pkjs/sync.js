// Progress + bookmark sync with legebble-server's /progress endpoint.
// The first source whose URL ends in /pebble is the sync server. Books are keyed
// by "legible:<id>" for that server's books (prefix kept from before the rename so
// existing progress still matches), otherwise by their source URL, so
// the same book matches across phones. Newest change wins (times are ms).
var net = require('./net');
var storage = require('./storage');

var pushTimer = null;

function server() {
  var sources = storage.loadCfg().sources;
  for (var i = 0; i < sources.length; i++) {
    var m = /^(https?:\/\/.+?)\/pebble\/?$/i.exec(sources[i].url || '');
    if (m) return { base: m[1], headers: net.basicAuth(sources[i].user, sources[i].pass) };
  }
  return null;
}

function keyFor(book) {
  var m = /\/book\/([0-9a-f]{12})\/text$/.exec(book.src || '');
  return m ? 'legible:' + m[1] : (book.src || null);
}

function itemFor(book) {
  var it = {
    key: keyFor(book), title: book.title, author: book.author || '', total: book.total,
    pos: book.pos || 0, posTime: book.posTime || 0,
    posTotal: book.posTotal || book.total, posSnip: book.posSnip || '',
    bookmarks: book.bookmarks || [], bmTime: book.bmTime || 0, bmTotal: book.bmTotal || book.total
  };
  if (book.server) { it.shelf = book.shelf !== false; it.shelfTime = book.shelfTime || 0; }
  return it;
}

// Send items directly (e.g. a book removed from the shelf, no longer in the library).
function pushItems(items, cb) {
  var srv = server();
  if (!srv || !items.length) return cb && cb(null);
  net.postJSON(srv.base + '/progress', srv.headers, { items: items }, function (err) { if (cb) cb(err || null); });
}

// Send every book changed since the last successful push.
function push(cb) {
  var srv = server();
  if (!srv) return cb && cb(null);
  var lib = storage.loadLib();
  var items = [];
  for (var i = 0; i < lib.length; i++) if (lib[i].syncDirty && keyFor(lib[i])) items.push(itemFor(lib[i]));
  if (!items.length) return cb && cb(null);
  net.postJSON(srv.base + '/progress', srv.headers, { items: items }, function (err) {
    if (err) { console.log('sync push failed: ' + err.message); return cb && cb(err); }
    var fresh = storage.loadLib();
    for (var j = 0; j < fresh.length; j++) {
      for (var k = 0; k < items.length; k++) {
        var b = fresh[j];
        if (keyFor(b) === items[k].key && (b.posTime || 0) <= items[k].posTime && (b.bmTime || 0) <= items[k].bmTime &&
            (!b.server || (b.shelfTime || 0) <= (items[k].shelfTime || 0))) {
          b.syncDirty = false;
        }
      }
    }
    storage.saveLib(fresh);
    if (cb) cb(null);
  });
}

function schedulePush() {
  if (pushTimer) clearTimeout(pushTimer);
  pushTimer = setTimeout(function () { pushTimer = null; push(); }, 3000);
}

// Adopt newer positions/bookmarks from the server; mark local-newer books for push.
// cb(changed)
function pull(cb) {
  var srv = server();
  if (!srv) return cb && cb(false);
  net.fetchText(srv.base + '/progress', srv.headers, function (err, txt) {
    if (err) { console.log('sync pull failed: ' + err.message); return cb && cb(false); }
    var remote;
    try { remote = JSON.parse(txt) || {}; } catch (e) { return cb && cb(false); }
    var lib = storage.loadLib();
    var changed = false;
    // The shelf: books started on any phone are in everyone's library.
    var have = {};
    for (var h = 0; h < lib.length; h++) if (keyFor(lib[h])) have[keyFor(lib[h])] = true;
    for (var key in remote) {
      var e = remote[key], m = /^legible:([0-9a-f]{12})$/.exec(key);
      if (!m || !e.shelf || have[key]) continue;
      lib.push({ id: storage.nextId(lib), server: true, key: key, src: srv.base + '/book/' + m[1] + '/text',
        title: e.title || 'Book', author: e.author || '', total: e.total || 0, pos: e.pos || 0, posTime: e.posTime || 0,
        posTotal: e.posTotal || e.total || 0, posSnip: e.posSnip || '', bmTotal: e.bmTotal || e.total || 0,
        bookmarks: e.bookmarks || [], bmTime: e.bmTime || 0, shelf: true, shelfTime: e.shelfTime || 0, added: Date.now() });
      changed = true;
    }
    // Removed on another phone (newer removal than our shelf time).
    var kept = [];
    for (var k = 0; k < lib.length; k++) {
      var rb = remote[keyFor(lib[k])];
      if (lib[k].server && rb && rb.shelf === false && (rb.shelfTime || 0) > (lib[k].shelfTime || 0)) { changed = true; continue; }
      kept.push(lib[k]);
    }
    lib = kept;
    for (var i = 0; i < lib.length; i++) {
      var b = lib[i], r = remote[keyFor(b)];
      if (r && (r.posTime || 0) > (b.posTime || 0) && r.pos <= (b.total || Infinity)) {
        b.pos = r.pos; b.posTime = r.posTime; changed = true;
        b.posTotal = r.posTotal || r.total || b.total;  // the text this position refers to
        b.posSnip = r.posSnip || '';
      }
      if (r && (r.bmTime || 0) > (b.bmTime || 0)) {
        b.bookmarks = r.bookmarks || []; b.bmTime = r.bmTime; changed = true;
        b.bmTotal = r.bmTotal || r.total || b.total;
      }
      if ((b.posTime || 0) > ((r && r.posTime) || 0) || (b.bmTime || 0) > ((r && r.bmTime) || 0)) b.syncDirty = true;
      if (b.server && (b.shelfTime || 0) > ((r && r.shelfTime) || 0)) b.syncDirty = true;
    }
    storage.saveLib(lib);
    if (cb) cb(changed);
    push();
  });
}

module.exports = { pull: pull, push: push, pushItems: pushItems, schedulePush: schedulePush, keyFor: keyFor, server: server };
