// Turn downloaded bytes (EPUB / HTML / TXT / FB2) into {title, author, text}.
var Zip = require('./zip');
var T = require('./text');

function attr(tag, name) {
  var m = new RegExp('\\s' + name + '\\s*=\\s*(?:"([^"]*)"|\'([^\']*)\')', 'i').exec(tag);
  return m ? T.decodeEntities(m[1] !== undefined ? m[1] : m[2]) : null;
}

function tagText(xml, tag) {
  var m = new RegExp('<' + tag + '\\b[^>]*>([\\s\\S]*?)</' + tag + '>', 'i').exec(xml);
  return m ? T.normalize(T.decodeEntities(m[1].replace(/<[^>]*>/g, ''))) : '';
}

function resolvePath(base, href) {
  href = href.split('#')[0];
  try { href = decodeURIComponent(href); } catch (e) { /* keep raw */ }
  var parts = (href.charAt(0) === '/' ? href.slice(1) : (base ? base + '/' + href : href)).split('/');
  var out = [];
  for (var i = 0; i < parts.length; i++) {
    if (parts[i] === '..') out.pop();
    else if (parts[i] !== '.' && parts[i] !== '') out.push(parts[i]);
  }
  return out.join('/');
}

// Table of contents: file path -> first title pointing into it.
// EPUB 3 nav document first, then EPUB 2 toc.ncx.
function readToc(zip, opf, base, manifest) {
  var byFile = {}, count = 0;
  function add(href, title, relBase) {
    var file = resolvePath(relBase, href);
    var anchor = href.indexOf('#') >= 0 ? href.slice(href.indexOf('#') + 1) : '';
    title = T.normalize(T.decodeEntities(String(title).replace(/<[^>]*>/g, ' ')));
    if (!title) return;
    if (!byFile[file]) byFile[file] = [];
    byFile[file].push({ anchor: anchor, title: title });
    count++;
  }
  function dirOf(path) { return path.indexOf('/') >= 0 ? path.slice(0, path.lastIndexOf('/')) : ''; }
  var navItem = null, ncxItem = null;
  for (var id in manifest) {
    var it = manifest[id];
    if (/nav/.test(it.props || '')) navItem = it;
    if (/dtbncx/i.test(it.type)) ncxItem = it;
  }
  try {
    if (navItem) {
      var navPath = resolvePath(base, navItem.href);
      var nav = zip.readText(navPath) || '';
      var tocNav = /<nav\b[^>]*toc[^>]*>([\s\S]*?)<\/nav>/i.exec(nav);
      var links = (tocNav ? tocNav[1] : nav).match(/<a\b[^>]*href\s*=\s*["'][^"']+["'][^>]*>[\s\S]*?<\/a>/gi) || [];
      for (var i = 0; i < links.length; i++) {
        add(attr(links[i].match(/<a\b[^>]*>/i)[0], 'href'), links[i].replace(/^<a\b[^>]*>|<\/a>$/gi, ''), dirOf(navPath));
      }
    }
    if (count < 2 && ncxItem) {
      byFile = {}; count = 0;
      var ncxPath = resolvePath(base, ncxItem.href);
      var ncx = zip.readText(ncxPath) || '';
      var points = ncx.match(/<navPoint\b[\s\S]*?<content\b[^>]*>/gi) || [];
      for (var j = 0; j < points.length; j++) {
        var label = /<text\b[^>]*>([\s\S]*?)<\/text>/i.exec(points[j]);
        var content = /<content\b[^>]*>/i.exec(points[j]);
        if (label && content) add(attr(content[0], 'src') || '', label[1], dirOf(ncxPath));
      }
    }
  } catch (e) { /* a broken TOC just means no chapter titles */ }
  return { byFile: byFile, count: count };
}

function parseEpub(bytes) {
  var zip = new Zip(bytes);
  var container = zip.readText('META-INF/container.xml');
  if (!container) throw new Error('Not an EPUB (no container.xml)');
  var rootfile = /<rootfile\b[^>]*>/i.exec(container);
  var opfPath = rootfile && attr(rootfile[0], 'full-path');
  var opf = opfPath && zip.readText(opfPath);
  if (!opf) throw new Error('EPUB package file missing');
  var base = opfPath.indexOf('/') >= 0 ? opfPath.slice(0, opfPath.lastIndexOf('/')) : '';

  var manifest = {};
  var items = opf.match(/<(?:opf:)?item\b[^>]*>/gi) || [];
  for (var i = 0; i < items.length; i++) {
    var id = attr(items[i], 'id');
    if (id) manifest[id] = { href: attr(items[i], 'href'), type: attr(items[i], 'media-type') || '', props: attr(items[i], 'properties') || '' };
  }

  var toc = readToc(zip, opf, base, manifest);
  var parts = [];
  var refs = opf.match(/<(?:opf:)?itemref\b[^>]*>/gi) || [];
  for (var j = 0; j < refs.length; j++) {
    if (attr(refs[j], 'linear') === 'no') continue;
    var idref = attr(refs[j], 'idref');
    if (/^(pg-header|pg-footer|coverpage-wrapper)$/i.test(idref)) continue; // Gutenberg boilerplate
    var item = manifest[idref];
    if (!item || !item.href) continue;
    if (item.type && !/html|xml/i.test(item.type)) continue;
    var file = resolvePath(base, item.href);
    var html = zip.readText(file);
    if (!html) continue;
    var t = T.htmlToText(html);
    if (!t) continue;
    if (toc.count >= 2) {
      var entries = toc.byFile[file] || [];
      // Entries pointing at an anchor mark that element; the rest mark the file start.
      var atStart = null;
      for (var e = 0; e < entries.length; e++) {
        var en = entries[e];
        var idRe = en.anchor && new RegExp('(<[a-z][^>]*\\sid\\s*=\\s*["\']' + en.anchor.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '["\'])', 'i');
        if (idRe && idRe.test(html) && (e > 0 || html.search(idRe) > 400)) html = html.replace(idRe, T.chapterMark(en.title) + '$1');
        else if (!atStart) atStart = en.title;
      }
      t = T.htmlToText(html);
      if (!t) continue;
      if (atStart) t = T.chapterMark(atStart) + t;
    } else if (t.length > 200) {
      t = T.chapterMark(t.split('\n')[0].slice(0, 50)) + t; // no usable TOC: one chapter per file
    }
    parts.push(t);
  }
  if (!parts.length) throw new Error('EPUB has no readable text');
  var all = parts.join('\n\n');
  var start = /\*\*\* ?START OF (THE|THIS) PROJECT GUTENBERG[^\n]*\n/i.exec(all);
  if (start && start.index < 20000) all = all.slice(start.index + start[0].length);
  var end = /\*\*\* ?END OF (THE|THIS) PROJECT GUTENBERG/i.exec(all);
  if (end) all = all.slice(0, end.index).replace(/\s+$/, '');
  return {
    title: tagText(opf, 'dc:title') || 'Untitled',
    author: tagText(opf, 'dc:creator'),
    text: all
  };
}

function fileNameFromUrl(url) {
  var p = (url || '').split(/[?#]/)[0].replace(/\/+$/, '');
  var name = p.slice(p.lastIndexOf('/') + 1);
  try { name = decodeURIComponent(name); } catch (e) { /* keep */ }
  return name.replace(/\.(epub|txt|html?|fb2)$/i, '').replace(/[_+]/g, ' ') || 'Untitled';
}

// Returns {title, author, text, chapters}. Throws with a user-readable message on failure.
function importBytes(bytes, url, contentType) {
  var r = importRaw(bytes, url, contentType);
  var x = T.extractChapters(T.markHeadings(r.text));
  r.text = x.text;
  r.chapters = x.chapters;
  return r;
}

function importRaw(bytes, url, contentType) {
  contentType = contentType || '';
  if (bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4B) return parseEpub(bytes);
  if (bytes.length >= 4 && bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46) {
    throw new Error('PDF not supported yet');
  }
  var s = T.utf8Decode(bytes, 0, bytes.length);
  if (s.slice(0, 15) === 'LEGIBLE-TEXT 1\n') {
    // Pre-converted by legebble-server: header lines, blank line, then clean text.
    var split = s.indexOf('\n\n');
    var hdr = s.slice(0, split);
    var lt = /^Title: (.*)$/m.exec(hdr), la = /^Author: (.*)$/m.exec(hdr);
    return { title: (lt && lt[1]) || fileNameFromUrl(url), author: (la && la[1]) || '', text: T.normalize(s.slice(split + 2)) };
  }
  var head = s.slice(0, 2000);
  if (/<FictionBook\b/i.test(head)) {
    var body = /<body\b[^>]*>[\s\S]*?<\/body>/i.exec(s);
    return {
      title: tagText(s, 'book-title') || fileNameFromUrl(url),
      author: [tagText(s, 'first-name'), tagText(s, 'last-name')].join(' ').trim(),
      text: T.htmlToText(body ? body[0] : s)
    };
  }
  if (/html/i.test(contentType) || /^\s*(<!doctype html|<html|<\?xml)/i.test(head)) {
    var text = T.htmlToText(s);
    if (!text) throw new Error('Page has no readable text');
    return { title: T.htmlTitle(s) || fileNameFromUrl(url), author: '', text: text };
  }
  var title = /^\s*Title:\s*(.+)$/m.exec(head);
  var author = /^\s*Author:\s*(.+)$/m.exec(head);
  return {
    title: title ? title[1].trim() : fileNameFromUrl(url),
    author: author ? author[1].trim() : '',
    text: T.plainToText(s)
  };
}

module.exports = { importBytes: importBytes, parseEpub: parseEpub, attr: attr, tagText: tagText };
