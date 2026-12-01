// OPDS (Atom) catalog parsing. Works with the Calibre content server (/opds),
// Calibre-Web (/opds), Project Gutenberg and other OPDS 1.x feeds.
var books = require('./books');
var net = require('./net');

var KIND_FOLDER = 0, KIND_BOOK = 1, KIND_MORE = 2, KIND_INFO = 3;

// Formats we can read, best first.
var FORMATS = [
  /text\/x-legible/i,           // pre-converted by legebble-server (smallest, any source format)
  /application\/epub\+zip/i,
  /application\/x-fictionbook|fb2/i,
  /text\/plain/i,
  /text\/html|application\/xhtml/i
];

function links(xml) {
  var out = [];
  var tags = xml.match(/<link\b[^>]*>/gi) || [];
  for (var i = 0; i < tags.length; i++) {
    out.push({
      rel: books.attr(tags[i], 'rel') || '',
      href: books.attr(tags[i], 'href') || '',
      type: books.attr(tags[i], 'type') || ''
    });
  }
  return out;
}

function pickAcquisition(ls) {
  for (var f = 0; f < FORMATS.length; f++) {
    for (var i = 0; i < ls.length; i++) {
      if (/opds-spec\.org\/acquisition/i.test(ls[i].rel) && FORMATS[f].test(ls[i].type)) return ls[i];
    }
  }
  return null;
}

function hasAnyAcquisition(ls) {
  for (var i = 0; i < ls.length; i++) if (/opds-spec\.org\/acquisition/i.test(ls[i].rel)) return true;
  return false;
}

function pickNavigation(ls) {
  for (var i = 0; i < ls.length; i++) {
    var l = ls[i];
    if (!/atom\+xml|opds/i.test(l.type)) continue;
    if (/^(self|up|start|search|related|http:\/\/opds-spec\.org\/(shelf|facet|crawlable))$/i.test(l.rel)) continue;
    return l;
  }
  return null;
}

// Returns {title, entries:[{title, sub, kind, href}], next, search}
// search: {template} (contains {searchTerms}) or {osd} (OpenSearch description URL)
function parseFeed(xml, baseUrl) {
  if (!/<feed\b/i.test(xml)) {
    var t = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(xml);
    throw new Error(t ? books.tagText(t[0], 'title') : 'Not an OPDS catalog');
  }
  var feedHead = xml.split(/<entry\b/i)[0];
  var feed = {
    title: books.tagText(feedHead, 'title') || 'Catalog',
    entries: [],
    next: null,
    search: null
  };
  var fl = links(feedHead);
  for (var i = 0; i < fl.length; i++) {
    if (/^next$/i.test(fl[i].rel)) feed.next = net.resolveUrl(baseUrl, fl[i].href);
    // Search: an Atom URL template, or an OpenSearch description that holds one.
    if (/^search$/i.test(fl[i].rel) && fl[i].href) {
      var href = net.resolveUrl(baseUrl, fl[i].href);
      if (/\{searchTerms\}/.test(fl[i].href) && !/opensearchdescription/i.test(fl[i].type)) feed.search = { template: href.replace(/%7BsearchTerms%7D/gi, '{searchTerms}') };
      else if (!feed.search && /opensearchdescription/i.test(fl[i].type)) feed.search = { osd: href };
    }
  }
  var entries = xml.match(/<entry\b[\s\S]*?<\/entry>/gi) || [];
  for (var j = 0; j < entries.length; j++) {
    var e = entries[j];
    var ls = links(e);
    var title = books.tagText(e, 'title') || 'Untitled';
    var author = books.tagText(e, 'name');
    var acq = pickAcquisition(ls);
    if (acq) {
      feed.entries.push({ title: title, sub: author || acq.type.split('/').pop(),
        kind: KIND_BOOK, href: net.resolveUrl(baseUrl, acq.href) });
      continue;
    }
    if (hasAnyAcquisition(ls)) {
      feed.entries.push({ title: title, sub: 'No readable format (PDF?)', kind: KIND_INFO, href: null });
      continue;
    }
    var nav = pickNavigation(ls);
    if (nav) {
      feed.entries.push({ title: title, sub: books.tagText(e, 'content').slice(0, 40),
        kind: KIND_FOLDER, href: net.resolveUrl(baseUrl, nav.href) });
    }
  }
  return feed;
}

module.exports = {
  parseFeed: parseFeed,
  KIND_FOLDER: KIND_FOLDER, KIND_BOOK: KIND_BOOK, KIND_MORE: KIND_MORE, KIND_INFO: KIND_INFO
};
