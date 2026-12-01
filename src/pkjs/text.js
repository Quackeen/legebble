// Text helpers: UTF-8 encode/decode, HTML -> plain text, cleanup for Pebble fonts.

// Bump whenever a change here or in books.js alters converted text: the server
// re-converts its books, and phones re-find reading positions (anchor.js).
var CONVERTER_VERSION = 2;

function fromCodePoint(cp) {
  if (cp > 0xFFFF) {
    cp -= 0x10000;
    return String.fromCharCode(0xD800 + (cp >> 10), 0xDC00 + (cp & 0x3FF));
  }
  return String.fromCharCode(cp);
}

// Decode UTF-8 bytes; invalid sequences fall back to Latin-1 for that byte.
function utf8Decode(b, start, end) {
  var out = [], parts = [];
  var i = start || 0;
  end = end === undefined ? b.length : end;
  while (i < end) {
    var c = b[i], cp = -1, n = 0;
    if (c < 0x80) { cp = c; n = 1; }
    else if (c >= 0xC2 && c < 0xE0 && i + 1 < end && (b[i + 1] & 0xC0) === 0x80) {
      cp = ((c & 0x1F) << 6) | (b[i + 1] & 0x3F); n = 2;
    } else if (c >= 0xE0 && c < 0xF0 && i + 2 < end &&
               (b[i + 1] & 0xC0) === 0x80 && (b[i + 2] & 0xC0) === 0x80) {
      cp = ((c & 0x0F) << 12) | ((b[i + 1] & 0x3F) << 6) | (b[i + 2] & 0x3F); n = 3;
    } else if (c >= 0xF0 && c < 0xF5 && i + 3 < end && (b[i + 1] & 0xC0) === 0x80 &&
               (b[i + 2] & 0xC0) === 0x80 && (b[i + 3] & 0xC0) === 0x80) {
      cp = ((c & 0x07) << 18) | ((b[i + 1] & 0x3F) << 12) | ((b[i + 2] & 0x3F) << 6) |
           (b[i + 3] & 0x3F); n = 4;
    }
    if (cp < 0) { cp = c; n = 1; } // Latin-1 fallback
    out.push(fromCodePoint(cp));
    i += n;
    if (out.length >= 8192) { parts.push(out.join('')); out = []; }
  }
  parts.push(out.join(''));
  var s = parts.join('');
  return s.charCodeAt(0) === 0xFEFF ? s.slice(1) : s;
}

function utf8Encode(s) {
  var out = new Uint8Array(s.length * 3);
  var n = 0;
  for (var i = 0; i < s.length; i++) {
    var c = s.charCodeAt(i);
    if (c >= 0xD800 && c < 0xDC00 && i + 1 < s.length) {
      var c2 = s.charCodeAt(i + 1);
      if (c2 >= 0xDC00 && c2 < 0xE000) {
        c = 0x10000 + ((c - 0xD800) << 10) + (c2 - 0xDC00);
        i++;
      }
    }
    if (c < 0x80) out[n++] = c;
    else if (c < 0x800) { out[n++] = 0xC0 | (c >> 6); out[n++] = 0x80 | (c & 0x3F); }
    else if (c < 0x10000) {
      out[n++] = 0xE0 | (c >> 12); out[n++] = 0x80 | ((c >> 6) & 0x3F); out[n++] = 0x80 | (c & 0x3F);
    } else {
      out[n++] = 0xF0 | (c >> 18); out[n++] = 0x80 | ((c >> 12) & 0x3F);
      out[n++] = 0x80 | ((c >> 6) & 0x3F); out[n++] = 0x80 | (c & 0x3F);
    }
  }
  return out.subarray(0, n);
}

// Truncate a string so its UTF-8 encoding fits in maxBytes.
function truncateUtf8(s, maxBytes) {
  s = s || '';
  var b = utf8Encode(s);
  if (b.length <= maxBytes) return s;
  var end = maxBytes - 3;
  while (end > 0 && (b[end] & 0xC0) === 0x80) end--;
  return utf8Decode(b, 0, end) + '...';
}

var ENT = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', shy: '',
  mdash: '—', ndash: '–', hellip: '…', bull: '•', middot: '·',
  lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', sbquo: '‚',
  bdquo: '„', laquo: '«', raquo: '»', copy: '©', reg: '®',
  trade: '™', deg: '°', times: '×', divide: '÷', para: '¶',
  sect: '§', iexcl: '¡', iquest: '¿', euro: '€', pound: '£',
  yen: '¥', cent: '¢', thinsp: ' ', ensp: ' ', emsp: ' ', zwnj: '', zwj: '',
  aacute: 'á', eacute: 'é', iacute: 'í', oacute: 'ó', uacute: 'ú',
  Aacute: 'Á', Eacute: 'É', Iacute: 'Í', Oacute: 'Ó', Uacute: 'Ú',
  agrave: 'à', egrave: 'è', igrave: 'ì', ograve: 'ò', ugrave: 'ù',
  acirc: 'â', ecirc: 'ê', icirc: 'î', ocirc: 'ô', ucirc: 'û',
  auml: 'ä', euml: 'ë', iuml: 'ï', ouml: 'ö', uuml: 'ü',
  Auml: 'Ä', Ouml: 'Ö', Uuml: 'Ü', szlig: 'ß', ntilde: 'ñ',
  Ntilde: 'Ñ', ccedil: 'ç', Ccedil: 'Ç', aring: 'å', aelig: 'æ',
  oslash: 'ø', atilde: 'ã', otilde: 'õ'
};

function decodeEntities(s) {
  return s.replace(/&(#[xX][0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, function (m, e) {
    if (e.charAt(0) === '#') {
      var cp = (e.charAt(1) === 'x' || e.charAt(1) === 'X') ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return (cp > 0 && cp < 0x110000) ? fromCodePoint(cp) : '';
    }
    return ENT.hasOwnProperty(e) ? ENT[e] : m;
  });
}

// Map typography the Pebble system fonts may not have to safe ASCII.
function cleanChars(s) {
  return s
    .replace(/[‘’‚‛′ʼ]/g, "'")
    .replace(/[“”„‟″«»]/g, '"')
    .replace(/[‐‑‒–−]/g, '-')
    .replace(/[—―]/g, ' - ')
    .replace(/…/g, '...')
    .replace(/[•●▪]/g, '*')
    .replace(/[  -   　]/g, ' ')
    .replace(/[­​-‍⁠﻿]/g, '');
}

function normalize(s) {
  return cleanChars(s)
    .replace(/[\u0000-\u0008\u000B\u000E-\u001D]/g, '')
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t\f\v]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{2,}/g, '\n')
    .replace(/^\s+|\s+$/g, '');
}

var BLOCK_TAGS = /<\/?(p|div|h[1-6]|li|tr|blockquote|section|article|header|footer|aside|pre|table|ul|ol|dl|dd|dt|figure|figcaption|title|nav)\b[^>]*>/gi;

function htmlToText(html) {
  var m = /<body\b[^>]*>([\s\S]*)<\/body>/i.exec(html);
  if (m) html = m[1];
  html = html
    .replace(/<(script|style|head|svg|math)\b[\s\S]*?<\/\1>/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/\s+/g, ' ')
    .replace(/<br\b[^>]*>/gi, '\n')
    .replace(/<hr\b[^>]*>/gi, '\n* * *\n')
    .replace(BLOCK_TAGS, '\n')
    .replace(/<[^>]*>/g, '');
  return normalize(decodeEntities(html));
}

function htmlTitle(html) {
  var m = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  return m ? normalize(decodeEntities(m[1].replace(/<[^>]*>/g, ''))) : '';
}

// Plain .txt: unwrap hard-wrapped lines, keep blank-line paragraph breaks,
// strip Project Gutenberg boilerplate if present.
function plainToText(s) {
  s = s.replace(/\r\n?/g, '\n');
  var start = /\*\*\* ?START OF (THE|THIS) PROJECT GUTENBERG[^\n]*\n/i.exec(s);
  if (start) s = s.slice(start.index + start[0].length);
  var end = /\*\*\* ?END OF (THE|THIS) PROJECT GUTENBERG/i.exec(s);
  if (end) s = s.slice(0, end.index);
  var paras = s.split(/\n[ \t]*\n/);
  for (var i = 0; i < paras.length; i++) paras[i] = paras[i].replace(/\n/g, ' ');
  return normalize(paras.join('\n'));
}

// ---------------------------------------------------------------- chapters
// Converters mark chapter starts in-band as \x1E<title>\x1F. extractChapters()
// removes the markers and returns byte offsets into the final UTF-8 text.
var CH_OPEN = '\u001E', CH_CLOSE = '\u001F';
var MAX_CHAPTERS = 400;

function chapterMark(title) {
  return CH_OPEN + String(title || '').replace(/[<>]/g, '').replace(/[\u001E\u001F\n]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60) + CH_CLOSE;
}

function utf8Length(s) {
  var n = 0;
  for (var i = 0; i < s.length; i++) {
    var c = s.charCodeAt(i);
    if (c < 0x80) n += 1;
    else if (c < 0x800) n += 2;
    else if (c >= 0xD800 && c < 0xDC00) { n += 4; i++; }
    else n += 3;
  }
  return n;
}

// Untitled markers take the next short line as title ("April Fools"), else "Chapter N".
// Sections shorter than MIN_CHAPTER_CHARS (title pages, contents, copyright) merge
// into the next chapter.
function tidyMarkers(s) {
  var n = 0;
  s = s.replace(/\u001E\u001F\n?([^\n\u001E]{0,60})/g, function (m, line) {
    n++;
    var t = line.trim();
    var title = t && t.length <= 50 && !/[.,;]$/.test(t) ? t : 'Chapter ' + n;
    return CH_OPEN + title + CH_CLOSE + line;
  });
  var parts = s.split(CH_OPEN);
  var secs = [];
  for (var i = 1; i < parts.length; i++) {
    var close = parts[i].indexOf(CH_CLOSE);
    secs.push({ title: parts[i].slice(0, close), body: parts[i].slice(close + 1) });
  }
  // Fold each too-short section into the following one (keeping that one's title).
  for (var k = 0; k < secs.length - 1; k++) {
    if (secs[k].body.replace(/\s/g, '').length < MIN_CHAPTER_CHARS) {
      secs[k + 1].body = secs[k].body + secs[k + 1].body;
      secs.splice(k, 1);
      k--;
    }
  }
  var out = parts[0];
  for (var j = 0; j < secs.length; j++) out += CH_OPEN + secs[j].title + CH_CLOSE + secs[j].body;
  return out;
}

// Returns {text, chapters: [[byteOffset, title], ...]}
function extractChapters(s) {
  s = tidyMarkers(s);
  var out = [], chapters = [], bytes = 0, last = 0;
  var re = /\u001E([^\u001E\u001F]*)\u001F\n?/g, m;
  while ((m = re.exec(s))) {
    var seg = s.slice(last, m.index);
    out.push(seg);
    bytes += utf8Length(seg);
    last = m.index + m[0].length;
    var title = m[1] || 'Chapter ' + (chapters.length + 1);
    // Collapse markers at the same spot (e.g. part + chapter): keep the later, more specific one.
    if (chapters.length && chapters[chapters.length - 1][0] === bytes) chapters[chapters.length - 1][1] = title;
    else if (chapters.length < MAX_CHAPTERS) chapters.push([bytes, title]);
  }
  out.push(s.slice(last));
  return { text: out.join('').replace(/[\u001E\u001F]/g, ''), chapters: chapters };
}

var MIN_CHAPTER_CHARS = 300;
var HEADING = /^(chapter|book|part|letter|canto|act|scene|section|volume|prologue|epilogue|introduction|preface|foreword|afterword|appendix|interlude)\b[\s\S]{0,60}$|^([IVXLC]{1,7}|\d{1,3})\.?$/i;

// Heuristic chapter detection for text without a table of contents (PDF, MOBI, TXT):
// short lines like "Chapter 7", "PART TWO", "XII" followed by real text.
// A run of headings with no text between them (a contents list) is ignored.
function markHeadings(text) {
  if (text.indexOf(CH_OPEN) >= 0) return text;
  var lines = text.split('\n');
  var cands = [];
  for (var i = 0; i < lines.length; i++) {
    var l = lines[i].trim();
    if (l.length && l.length <= 70 && HEADING.test(l)) cands.push(i);
  }
  if (cands.length < 2) return text;
  var marks = {};
  for (var k = 0; k < cands.length; k++) {
    var start = cands[k], end = k + 1 < cands.length ? cands[k + 1] : lines.length;
    var body = 0;
    for (var j = start + 1; j < end && body < MIN_CHAPTER_CHARS; j++) body += lines[j].length;
    if (body >= MIN_CHAPTER_CHARS) marks[start] = true;
  }
  var n = 0;
  for (var x in marks) n++;
  if (n < 2) return text;
  for (var y = 0; y < lines.length; y++) {
    if (marks[y]) {
      // Use the heading plus a short subtitle line if one follows ("Chapter 3" / "The Storm").
      var t = lines[y].trim(), next = (lines[y + 1] || '').trim();
      if (/^([IVXLC]{1,7}|\d{1,3})\.?$/i.test(t) || (next.length > 0 && next.length <= 40 && !/[.!?,;]$/.test(next) && t.length < 20)) {
        if (next.length > 0 && next.length <= 40) t = t + ': ' + next;
      }
      lines[y] = chapterMark(t) + lines[y];
    }
  }
  return lines.join('\n');
}

// MOBI/AZW3 markup: chapter starts are <h1>/<h2> headings or <mbp:pagebreak/>.
// Inserts untitled or titled markers into the HTML before htmlToText().
function markHtmlChapters(html) {
  var heads = html.match(/<h[12]\b/gi) || [];
  if (heads.length >= 3) {
    return html.replace(/<h([12])\b[^>]*>([\s\S]*?)<\/h\1>/gi, function (m, lvl, inner) {
      var t = decodeEntities(inner.replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();
      return chapterMark(t) + m;
    });
  }
  var breaks = html.match(/<mbp:pagebreak\b/gi) || [];
  if (breaks.length >= 3) return html.replace(/<mbp:pagebreak\b[^>]*>/gi, function (m) { return m + CH_OPEN + CH_CLOSE; });
  return html;
}

module.exports = {
  CONVERTER_VERSION: CONVERTER_VERSION,
  markHtmlChapters: markHtmlChapters,
  chapterMark: chapterMark,
  extractChapters: extractChapters,
  markHeadings: markHeadings,
  utf8Length: utf8Length,
  utf8Decode: utf8Decode,
  utf8Encode: utf8Encode,
  truncateUtf8: truncateUtf8,
  decodeEntities: decodeEntities,
  htmlToText: htmlToText,
  htmlTitle: htmlTitle,
  plainToText: plainToText,
  normalize: normalize
};
