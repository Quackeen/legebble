// Catalog browsing for the watch's "Get books": sources, OPDS feeds, web folders,
// voice search, and the phone library itself when it holds more books than the watch.
var T = require('./text');
var net = require('./net');
var opds = require('./opds');
var books = require('./books');
var dirlist = require('./dirlist');
var storage = require('./storage');
var shelf = require('./shelf');
var library = require('./library');
var M = require('./messaging');

var CMD = M.CMD, KIND = M.KIND, L = M.LIMITS;
var send = M.send, status = M.status;
var GUTENBERG_OPDS = 'https://www.gutenberg.org/ebooks.opds/';
var GUTENBERG_SEARCH = 'https://www.gutenberg.org/ebooks/search.opds/?query={searchTerms}';
var LIBRARY_FEED = 'legebble:library';
var SOURCE_LABELS = { calibre: 'Calibre', 'calibre-web': 'Calibre-Web', kavita: 'Kavita', komga: 'Komga',
  legebble: 'Legebble server', folder: 'Web folder', opds: 'OPDS catalog' };

var stack = [];

function isLegebble(src) {
  return src.type === 'legebble' || /\/pebble\/?$/i.test(src.url || '');
}

function rootFeed() {
  var sources = storage.loadCfg().sources;
  var lib = storage.loadLib();
  var entries = [];
  if (lib.length > L.MAX_BOOKS) {
    entries.push({ title: 'All your books', sub: lib.length + ' books, ' + L.MAX_BOOKS + ' on the watch', kind: KIND.FOLDER, href: LIBRARY_FEED });
  }
  for (var r = 0; r < sources.length; r++) {
    if (isLegebble(sources[r])) {
      entries.push({ title: 'Recently added', sub: sources[r].name || net.hostOf(sources[r].url),
        kind: KIND.FOLDER, href: sources[r].url.replace(/\/+$/, '') + '/recent' });
    }
  }
  for (var i = 0; i < sources.length; i++) {
    entries.push({ title: sources[i].name || net.hostOf(sources[i].url),
      sub: SOURCE_LABELS[sources[i].type] || net.hostOf(sources[i].url),
      kind: KIND.FOLDER, href: sources[i].url });
  }
  entries.push({ title: 'Project Gutenberg', sub: 'Free public-domain books', kind: KIND.FOLDER, href: GUTENBERG_OPDS });
  if (!sources.length) {
    entries.push({ title: 'Add your library', sub: 'Set up sources in app settings', kind: KIND.INFO });
  }
  return { title: 'Get books', entries: entries, next: null };
}

// Every book in the phone library, most recently opened first.
function libraryFeed() {
  var lib = storage.loadLib().sort(library.byRecent);
  return {
    title: 'All your books',
    next: null,
    entries: lib.map(function (b) {
      var pct = b.total ? Math.floor((b.pos || 0) * 100 / b.total) + '%' : '';
      return { title: b.title, sub: (b.author ? b.author + ' - ' : '') + pct, kind: KIND.OWNED, id: b.id };
    })
  };
}

function ownedMap() {
  var lib = storage.loadLib(), m = {};
  for (var i = 0; i < lib.length; i++) if (lib[i].src) m[lib[i].src] = lib[i].id;
  return m;
}

function itemMsg(i, it) {
  return { Cmd: CMD.BROWSE_ITEM, Index: i, Kind: it.kind, Id: it.id || 0,
    Title: T.truncateUtf8(it.title, L.TITLE_BYTES), Sub: T.truncateUtf8(it.sub || '', L.SUB_BYTES) };
}

// After an import, flip that catalog row to "in library" without reloading the list.
function markOwned(url, id) {
  var top = stack[stack.length - 1];
  if (!top || !top.shown) return;
  for (var i = 0; i < top.shown.length; i++) {
    var it = top.shown[i];
    if (it.href === url && (it.kind === KIND.BOOK || it.kind === KIND.OWNED)) {
      it.kind = KIND.OWNED;
      it.id = id;
      it.sub = 'In library';
      send(itemMsg(i, it));
    }
  }
}

function sendListing() {
  var top = stack[stack.length - 1];
  var items = [];
  if (stack.length > 1) items.push({ title: '< Back', sub: stack[stack.length - 2].title, kind: KIND.UP });
  // Search at the top level of each source (deeper listings carry the same link).
  if (top.search && stack.length === 2) items.push({ title: 'Search', sub: 'Say a title or author', kind: KIND.SEARCH, search: top.search });
  items = items.concat(top.entries.slice(0, L.MAX_BROWSE - items.length - (top.next ? 1 : 0)));
  if (top.next) items.push({ title: 'More...', sub: 'Next page', kind: KIND.MORE, href: top.next });
  var owned = ownedMap();
  items = items.map(function (it) {
    if (it.kind !== KIND.BOOK || !owned[it.href]) return it;
    return { title: it.title, sub: 'In library', kind: KIND.OWNED, href: it.href, id: owned[it.href] };
  });
  top.shown = items;
  M.purgeRange(CMD.BROWSE_BEGIN, CMD.BROWSE_END);
  send({ Cmd: CMD.BROWSE_BEGIN, Title: T.truncateUtf8(top.title, L.TITLE_BYTES), Count: items.length, Index: stack.length - 1 });
  for (var i = 0; i < items.length; i++) send(itemMsg(i, items[i]));
  send({ Cmd: CMD.BROWSE_END, Count: items.length });
}

function pushFeed(feed, replaceTop) {
  if (replaceTop) stack[stack.length - 1] = feed; else stack.push(feed);
  status('');
  sendListing();
}

function loadFeed(url, replaceTop) {
  if (url === LIBRARY_FEED) return pushFeed(libraryFeed(), replaceTop);
  status('Loading catalog...');
  net.fetchText(url, library.headersFor(url), function (err, xml) {
    if (err) return status('Failed: ' + err.message);
    var feed;
    try { feed = opds.parseFeed(xml, url); } catch (e) {
      if (!dirlist.looksLikeListing(xml)) return status('Failed: ' + e.message);
      feed = dirlist.parseListing(xml, url);
    }
    if (!feed.search && url.indexOf('https://www.gutenberg.org/ebooks') === 0) feed.search = { template: GUTENBERG_SEARCH };
    if (!feed.entries.length && !feed.next) return status(feed.isListing ? 'No books in this folder' : (feed.isSearch ? 'Nothing found' : 'Catalog is empty'));
    // A web folder holding exactly one book (e.g. "1984 by George Orwell/"): just import it.
    var readable = feed.entries.filter(function (e) { return e.kind === KIND.BOOK; });
    if (feed.isListing && readable.length === 1 && feed.entries.length === 1) {
      return library.importUrl(readable[0].href, null, readable[0].title, true);
    }
    pushFeed(feed, replaceTop);
  });
}

// Fill in an OpenSearch URL template: {searchTerms}, with other parameters left empty.
function fillTemplate(template, words) {
  return template.replace(/\{searchTerms\}/g, encodeURIComponent(words)).replace(/\{[^}]*\}/g, '');
}

// Find the search URL template of a feed's search link. cb(err, template)
function searchTemplate(search, cb) {
  if (search.template) return cb(null, search.template);
  net.fetchText(search.osd, library.headersFor(search.osd), function (err, xml) {
    if (err) return cb(err);
    var urls = xml.match(/<Url\b[^>]*>/gi) || [], pick = null;
    for (var i = 0; i < urls.length && !pick; i++) {
      if (/atom\+xml/i.test(books.attr(urls[i], 'type') || '')) pick = urls[i];
    }
    var t = pick && books.attr(pick, 'template');
    if (!t) return cb(new Error('No search in this catalog'));
    search.template = net.resolveUrl(search.osd, t);
    cb(null, search.template);
  });
}

function search(index, words) {
  var top = stack[stack.length - 1];
  var item = top && top.shown && top.shown[index];
  if (!item || item.kind !== KIND.SEARCH || !words) return;
  status('Searching...');
  searchTemplate(item.search, function (err, template) {
    if (err) return status('Failed: ' + err.message);
    var url = fillTemplate(template, words);
    net.fetchText(url, library.headersFor(url), function (err2, xml) {
      if (err2) return status('Failed: ' + err2.message);
      var feed;
      try { feed = opds.parseFeed(xml, url); } catch (e) { return status('Failed: ' + e.message); }
      feed.title = 'Search: ' + words;
      feed.search = null;
      if (!feed.entries.length) return status('Nothing found for "' + words + '"');
      pushFeed(feed, false);
    });
  });
}

function browse(index) {
  if (index < 0 || !stack.length) { stack = [rootFeed()]; return sendListing(); }
  var top = stack[stack.length - 1];
  var item = top.shown && top.shown[index];
  if (!item) return;
  if (item.kind === KIND.UP) { stack.pop(); sendListing(); }
  else if (item.kind === KIND.FOLDER) loadFeed(item.href, false);
  else if (item.kind === KIND.MORE) loadFeed(item.href, true);
  else if (item.kind === KIND.BOOK) {
    if (shelf.isServerBook(item.href)) library.openServerBook(item.href, item.title);
    else library.importUrl(item.href, null, item.title, true);
  }
  else if (item.kind === KIND.OWNED) library.openBook(item.id);  // in the library but not on the watch
  else if (item.kind === KIND.SEARCH) status('Use the microphone to search');
  else status(item.sub || item.title);
}

module.exports = { browse: browse, search: search, markOwned: markOwned, fillTemplate: fillTemplate, rootFeed: rootFeed };
