// Phone-side library storage (localStorage).
//
// The library list (small JSON) is the source of truth. Book text is only a
// cache: UTF-8 bytes packed into "binary strings" (one char per byte), split
// into chunks. Phone apps' localStorage can be small and may fail silently
// when full, so every write is read back, IDs come from the library itself,
// and cached text is checked against the book's length before use. Anything
// missing or wrong is simply re-downloaded from the book's source URL.

var LIB_KEY = 'lp_lib';
var CFG_KEY = 'lp_cfg';
var ID_KEY = 'lp_next_id';
var CHUNK = 65536;

function trySet(key, value) {
  try { localStorage.setItem(key, value); } catch (e) { return false; }
  var back;
  try { back = localStorage.getItem(key); } catch (e2) { return false; }
  return back !== null && back !== undefined && back.length === value.length;
}

function getJSON(key, dflt) {
  try { var v = JSON.parse(localStorage.getItem(key)); return v === null ? dflt : v; }
  catch (e) { return dflt; }
}

function textKey(id, n) { return 'lp_t_' + id + '_' + n; }

function dropText(book) {
  for (var n = 0; n < (book.chunks || 0); n++) {
    try { localStorage.removeItem(textKey(book.id, n)); } catch (e) { /* ignore */ }
  }
  book.cached = false;
  book.chunks = 0;
}

function maxId(lib) {
  var m = parseInt(localStorage.getItem(ID_KEY), 10) || 0;
  for (var i = 0; i < lib.length; i++) if (lib[i].id > m) m = lib[i].id;
  return m;
}

// Drop the cached text of the least recently opened book (not keepId).
function evictOne(lib, keepId) {
  var victim = null;
  for (var i = 0; i < lib.length; i++) {
    var b = lib[i];
    if (b.id !== keepId && b.cached && (!victim || (b.opened || 0) < (victim.opened || 0))) victim = b;
  }
  if (!victim) return false;
  dropText(victim);
  return true;
}

// The library JSON known to be in storage (skips rewriting an unchanged library).
var savedJson = null;

function saveLib(lib) {
  var json = JSON.stringify(lib);
  if (json === savedJson) return true;
  while (!trySet(LIB_KEY, json)) {
    if (!evictOne(lib, -1)) return false;
    json = JSON.stringify(lib);
  }
  savedJson = json;
  return true;
}

// Load the library, repairing duplicate IDs left by older versions: the first
// entry keeps its ID, later ones get fresh IDs, and their cached text is
// dropped because it can't be trusted.
function loadLib() {
  var raw = null;
  try { raw = localStorage.getItem(LIB_KEY); } catch (e) { /* treat as empty */ }
  var lib;
  try { lib = JSON.parse(raw) || []; } catch (e2) { lib = []; }
  savedJson = raw;
  var seen = {}, dupIds = {}, repaired = false;
  for (var i = 0; i < lib.length; i++) {
    if (seen[lib[i].id]) dupIds[lib[i].id] = true;
    seen[lib[i].id] = true;
  }
  var next = maxId(lib);
  var first = {};
  for (var j = 0; j < lib.length; j++) {
    var b = lib[j];
    if (!dupIds[b.id]) continue;
    repaired = true;
    if (!first[b.id]) { first[b.id] = true; dropText(b); continue; }
    b.cached = false;
    b.chunks = 0;
    b.id = ++next;
  }
  if (repaired) {
    trySet(ID_KEY, String(next));
    saveLib(lib);
  }
  return lib;
}

function nextId(lib) {
  var id = maxId(lib) + 1;
  trySet(ID_KEY, String(id));
  return id;
}

function loadCfg() {
  var cfg = getJSON(CFG_KEY, {});
  if (!cfg.sources) {
    cfg.sources = cfg.opdsUrl ? [{ name: 'My library', url: cfg.opdsUrl, user: cfg.user || '', pass: cfg.pass || '' }] : [];
  }
  return cfg;
}
function saveCfg(cfg) { return trySet(CFG_KEY, JSON.stringify(cfg)); }

function bytesToStr(b, s, e) {
  var parts = [];
  for (var i = s; i < e; i += 8192) {
    parts.push(String.fromCharCode.apply(null, b.subarray(i, Math.min(e, i + 8192))));
  }
  return parts.join('');
}

// Cache bytes for a book in the list (mutates book). Returns true if cached.
function putText(lib, book, bytes) {
  dropText(book);
  var chunks = Math.ceil(bytes.length / CHUNK);
  for (var n = 0; n < chunks; n++) {
    var s = bytesToStr(bytes, n * CHUNK, Math.min(bytes.length, (n + 1) * CHUNK));
    book.chunks = n + 1; // so a partial write is cleaned up by dropText
    while (!trySet(textKey(book.id, n), s)) {
      if (!evictOne(lib, book.id)) { dropText(book); return false; }
    }
  }
  book.cached = true;
  return true;
}

// Returns the cached bytes, or null if missing or inconsistent.
function getText(book) {
  if (!book.cached || !book.chunks) return null;
  var strs = [], total = 0;
  for (var n = 0; n < book.chunks; n++) {
    var s = localStorage.getItem(textKey(book.id, n));
    if (s === null || s === undefined) return null;
    strs.push(s);
    total += s.length;
  }
  if (total !== book.total) return null;
  var out = new Uint8Array(total), p = 0;
  for (var k = 0; k < strs.length; k++) {
    for (var i = 0; i < strs[k].length; i++) out[p++] = strs[k].charCodeAt(i);
  }
  return out;
}

// ---------------------------------------------------------------- current-book cache
// Books streamed from a Legebble server aren't stored in the library. Only the one
// being read is kept (one slot), so reading survives a patchy connection.
var CUR_KEY = 'lp_cur_key', CUR_N = 'lp_cur_n';

function clearCurrent() {
  var n = parseInt(localStorage.getItem(CUR_N), 10) || 0;
  for (var i = 0; i < n; i++) { try { localStorage.removeItem('lp_cur_' + i); } catch (e) { /* ignore */ } }
  try { localStorage.removeItem(CUR_KEY); localStorage.removeItem(CUR_N); } catch (e) { /* ignore */ }
}

function putCurrent(key, bytes) {
  clearCurrent();
  var chunks = Math.ceil(bytes.length / CHUNK);
  var lib = null;
  for (var n = 0; n < chunks; n++) {
    var s = bytesToStr(bytes, n * CHUNK, Math.min(bytes.length, (n + 1) * CHUNK));
    trySet(CUR_N, String(n + 1));
    while (!trySet('lp_cur_' + n, s)) {
      lib = lib || getJSON(LIB_KEY, []);
      if (!evictOne(lib, -1)) { clearCurrent(); return false; }  // make room by dropping older downloads
      saveLib(lib);
    }
  }
  return trySet(CUR_KEY, key + '|' + bytes.length);
}

function getCurrent(key, total) {
  if (localStorage.getItem(CUR_KEY) !== key + '|' + total) return null;
  var n = parseInt(localStorage.getItem(CUR_N), 10) || 0;
  var out = new Uint8Array(total), p = 0;
  for (var i = 0; i < n; i++) {
    var s = localStorage.getItem('lp_cur_' + i);
    if (s === null || s === undefined) return null;
    for (var k = 0; k < s.length && p < total; k++) out[p++] = s.charCodeAt(k);
  }
  return p === total ? out : null;
}

module.exports = {
  putCurrent: putCurrent, getCurrent: getCurrent, clearCurrent: clearCurrent,
  loadLib: loadLib, saveLib: saveLib, loadCfg: loadCfg, saveCfg: saveCfg,
  nextId: nextId, putText: putText, getText: getText, dropText: dropText
};
