// Legebble - phone side (PebbleKit JS).
// Downloads and converts books, stores them on the phone, and streams text
// windows to the watch on request.
//   messaging.js  protocol + outgoing queue     library.js  books, text, positions
//   browse.js     catalogs and search           sync.js / shelf.js  Legebble server
var storage = require('./storage');
var config = require('./config');
var sync = require('./sync');
var shelf = require('./shelf');
var library = require('./library');
var browse = require('./browse');
var M = require('./messaging');

var CMD = M.CMD;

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

function pullAndRefresh() {
  sync.pull(function (changed) { if (changed) library.sendLibrary(); });
}

Pebble.addEventListener('ready', function () {
  console.log('Legebble JS ready');
  var lib = storage.loadLib();
  if (shelf.migrate(lib)) storage.saveLib(lib);  // books imported from a Legebble server join its shelf
  library.sendLibrary();
  pullAndRefresh();
});

Pebble.addEventListener('appmessage', function (e) {
  var p = e.payload;
  switch (p.Cmd) {
    case CMD.SYNC: library.sendLibrary(); pullAndRefresh(); break;
    case CMD.GET_TEXT: library.serveText(p.Id, p.Offset, p.Length); break;
    case CMD.BROWSE: browse.browse(p.Index); break;
    case CMD.SEARCH: browse.search(p.Index, p.Title || ''); break;
    case CMD.DELETE: library.deleteBook(p.Id); library.sendLibrary(); M.status('Removed'); break;
    case CMD.SAVE_POS: library.savePos(p.Id, p.Offset, p.Time, p.Title || ''); break;
    case CMD.GET_TOC: library.sendToc(p.Id, p.Offset, p.Index); break;
    case CMD.GET_BM: library.sendBookmarks(p.Id); break;
    case CMD.ADD_BM: library.editBookmark(p.Id, p.Offset, p.Time, p.Title, true); break;
    case CMD.DEL_BM: library.editBookmark(p.Id, p.Offset, p.Time, '', false); library.sendBookmarks(p.Id); break;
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
  for (var i = 0; i < rm.length; i++) library.deleteBook(rm[i]);
  library.sendLibrary();
  library.importAll(d.imports || [], function () {
    if ((d.imports || []).length) M.status('Imports finished');
  });
});
