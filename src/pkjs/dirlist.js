// Browse plain web-server directory listings (nginx autoindex, Apache, Caddy,
// python -m http.server, most NAS file servers) as if they were catalogs.
var T = require('./text');
var net = require('./net');

var KIND_FOLDER = 0, KIND_BOOK = 1, KIND_INFO = 3;
var READABLE = /\.(epub|txt|fb2|html?|xhtml)$/i;
var NEEDS_SERVER = /\.(pdf|mobi|azw3?|djvu|cbz|cbr)$/i;

function dirOf(url) {
  var u = url.split(/[?#]/)[0];
  return u.slice(0, u.lastIndexOf('/') + 1);
}

function prettyName(name) {
  return name.replace(/\.[a-z0-9]{2,5}$/i, '').replace(/_ /g, ': ').replace(/[_+]/g, ' ').replace(/\s+/g, ' ').trim();
}

// Returns {title, entries:[{title, sub, kind, href}], next:null, isListing:true}
function parseListing(html, url) {
  var base = dirOf(url);
  var folders = [], files = [], seen = {};
  var re = /<a\b[^>]*?href\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))[^>]*>/gi;
  var m;
  while ((m = re.exec(html))) {
    var href = T.decodeEntities(m[1] !== undefined ? m[1] : (m[2] !== undefined ? m[2] : m[3]));
    if (!href || /^(\?|#|mailto:|javascript:)/i.test(href)) continue;
    var abs = net.resolveUrl(url, href).split('#')[0];
    if (abs.indexOf(base) !== 0 || abs.length <= base.length || abs.indexOf('?') >= 0) continue;
    var rel = abs.slice(base.length);
    var isDir = rel.charAt(rel.length - 1) === '/';
    var bare = isDir ? rel.slice(0, -1) : rel;
    if (!bare || bare.indexOf('/') >= 0 || seen[abs]) continue;
    seen[abs] = true;
    var name;
    try { name = decodeURIComponent(bare); } catch (e) { name = bare; }
    if (/^[.#@]/.test(name)) continue;
    if (isDir) folders.push({ title: prettyName(name), sub: 'Folder', kind: KIND_FOLDER, href: abs });
    else if (READABLE.test(name)) files.push({ title: prettyName(name), sub: name.split('.').pop().toUpperCase(), kind: KIND_BOOK, href: abs, name: name });
    else if (NEEDS_SERVER.test(name)) files.push({ title: prettyName(name), sub: name.split('.').pop().toUpperCase() + ' needs a converting server', kind: KIND_INFO, href: null, name: name });
  }
  // A folder with an EPUB: hide side notes like "free audiobook version.txt".
  var hasEpub = files.some(function (f) { return /\.epub$/i.test(f.name); });
  if (hasEpub) files = files.filter(function (f) { return !/\.txt$/i.test(f.name); });
  var byTitle = function (a, b) { return a.title.toLowerCase() < b.title.toLowerCase() ? -1 : 1; };
  folders.sort(byTitle);
  files.sort(byTitle);
  var segs = base.replace(/\/$/, '').split('/');
  var title = segs[segs.length - 1];
  try { title = decodeURIComponent(title); } catch (e) { /* keep */ }
  return { title: prettyName(title) || 'Files', entries: folders.concat(files), next: null, isListing: true };
}

function looksLikeListing(html) {
  return /<a\b[^>]*href/i.test(html) && !/<feed\b/i.test(html.slice(0, 2000));
}

module.exports = { parseListing: parseListing, looksLikeListing: looksLikeListing };
