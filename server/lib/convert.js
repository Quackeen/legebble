'use strict';
// Converts a book's best available file to clean plain text for the watch,
// caching the result on disk.
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const { books: B, text: T } = require('./shared');
const { extractMobiHtml } = require('./mobi');

const MIN_TEXT_CHARS = 500;
const MIN_DISTINCT_WORDS = 150; // a repeated watermark is not a book

function distinctWords(text) {
  const seen = new Set();
  for (const w of text.toLowerCase().split(/[^a-z\u00c0-\u024f]+/)) {
    if (w.length > 2) seen.add(w);
    if (seen.size >= MIN_DISTINCT_WORDS) break;
  }
  return seen.size;
}

// pdftotext gives one line per printed line with no paragraph breaks.
// Rebuild paragraphs: a line clearly shorter than the column that ends a
// sentence closes a paragraph; page-number lines and blank lines are dropped.
function reflowPdfText(s) {
  const lines = s.replace(/\r/g, '').replace(/\f/g, '\n').split('\n').map((l) => l.trim());
  const lens = lines.filter((l) => l.length > 20).map((l) => l.length).sort((a, b) => a - b);
  const width = lens.length ? lens[Math.floor(lens.length * 0.6)] : 60;
  const paras = [];
  let cur = '';
  for (const line of lines) {
    if (!line || /^\d{1,4}$/.test(line) || /^(page )?\d{1,4} of \d{1,4}$/i.test(line)) continue;
    if (!cur) cur = line;
    else if (/[a-z]-$/.test(cur) && /^[a-z]/.test(line)) cur = cur.slice(0, -1) + line;
    else cur += ' ' + line;
    if (line.length < width * 0.75 && /[.!?:"'”’)\]]$/.test(line)) {
      paras.push(cur);
      cur = '';
    }
  }
  if (cur) paras.push(cur);
  return T.normalize(paras.join('\n'));
}

function pdfToText(file) {
  return new Promise((resolve, reject) => {
    execFile('pdftotext', ['-enc', 'UTF-8', '-nopgbrk', file, '-'],
      { maxBuffer: 256 * 1024 * 1024, timeout: 120000 }, (err, stdout) => {
        if (err) return reject(new Error(err.code === 'ENOENT' ? 'pdftotext not installed' : 'PDF conversion failed'));
        resolve(reflowPdfText(stdout));
      });
  });
}

// Text keeps in-band chapter markers (\x1E title \x1F); the phone extracts them.
async function fileToText(file, ext) {
  if (ext === 'pdf') return T.markHeadings(await pdfToText(file));
  const buf = fs.readFileSync(file);
  if (ext === 'epub') return B.parseEpub(new Uint8Array(buf)).text; // chapters from its TOC
  if (ext === 'mobi' || ext === 'azw3' || ext === 'azw') return T.markHeadings(T.htmlToText(T.markHtmlChapters(extractMobiHtml(buf).html)));
  const r = B.importBytes(new Uint8Array(buf), file, ext === 'txt' ? 'text/plain' : '');
  // importBytes already extracted chapters; put the markers back for transport.
  let out = '', last = 0;
  const bytes = Buffer.from(r.text, 'utf8');
  for (const [off, title] of r.chapters) {
    out += bytes.subarray(last, off).toString('utf8') + T.chapterMark(title);
    last = off;
  }
  return out + bytes.subarray(last).toString('utf8');
}

// Converted text is cached per book file version and converter version. Changing the
// conversion (src/pkjs/text.js CONVERTER_VERSION) makes new text; phones re-find
// reading positions in it (src/pkjs/anchor.js).
function cacheKey(book) {
  return book.id + '-' + Math.round(book.mtime) + '-v' + T.CONVERTER_VERSION;
}

// Delete cached conversions no current book uses (old versions, removed books).
function pruneCache(cacheDir, books) {
  if (!cacheDir) return;
  const keep = new Set(books.map(cacheKey));
  let names;
  try { names = fs.readdirSync(cacheDir); } catch (e) { return; }
  for (const name of names) {
    const m = /^([0-9a-f]{12}-\d+-v\d+)\.(txt|clean|info\.json)$/.exec(name);
    if (m && !keep.has(m[1])) {
      try { fs.unlinkSync(path.join(cacheDir, name)); } catch (e) { /* ignore */ }
    }
  }
  for (const k of cleanMem.keys()) if (!keep.has(k)) cleanMem.delete(k);
}

const inflight = new Map();

// Returns plain text for a book, trying formats best-first.
function bookText(book, root, cacheDir) {
  const key = cacheKey(book);
  const cacheFile = cacheDir ? path.join(cacheDir, key + '.txt') : null;
  if (cacheFile && fs.existsSync(cacheFile)) return Promise.resolve(fs.readFileSync(cacheFile, 'utf8'));
  if (inflight.has(key)) return inflight.get(key);

  const job = (async () => {
    let lastErr = null;
    for (const f of book.files) {
      try {
        const text = await fileToText(path.join(root, f.rel), f.ext);
        if (text.replace(/[\s\u001E\u001F]/g, '').length < MIN_TEXT_CHARS || distinctWords(text) < MIN_DISTINCT_WORDS) {
          lastErr = new Error(f.ext === 'pdf' ? 'No text in PDF (scanned or image-only)' : 'No readable text');
          continue;
        }
        if (cacheFile) {
          fs.mkdirSync(cacheDir, { recursive: true });
          fs.writeFileSync(cacheFile, text);
        }
        return text;
      } catch (e) {
        lastErr = e;
      }
    }
    throw lastErr || new Error('No readable format');
  })();
  inflight.set(key, job);
  job.then(() => inflight.delete(key), () => inflight.delete(key));
  return job;
}

// The exact text the watch reads: what the phone app produces from bookText()
// (normalized, chapter markers removed) as UTF-8, plus title/author/chapters.
// Byte offsets into this are the reading positions everywhere, so it must match
// what older phone-side imports produced.
const cleanMem = new Map(); // small in-memory cache: key -> {bytes, info}

function legibleText(book, text) {
  return `LEGIBLE-TEXT 1\nTitle: ${book.title}\nAuthor: ${book.author}\n\n` + text;
}

async function bookClean(book, root, cacheDir) {
  const key = cacheKey(book);
  if (cleanMem.has(key)) return cleanMem.get(key);
  const binFile = cacheDir ? path.join(cacheDir, key + '.clean') : null;
  const infoFile = cacheDir ? path.join(cacheDir, key + '.info.json') : null;
  let out = null;
  if (binFile && fs.existsSync(binFile) && fs.existsSync(infoFile)) {
    out = { bytes: fs.readFileSync(binFile), info: JSON.parse(fs.readFileSync(infoFile, 'utf8')) };
  } else {
    const text = await bookText(book, root, cacheDir);
    const r = B.importBytes(new Uint8Array(Buffer.from(legibleText(book, text), 'utf8')), '', 'text/x-legible');
    const bytes = Buffer.from(T.utf8Encode(r.text));
    out = { bytes, info: { id: book.id, title: r.title, author: r.author, total: bytes.length, chapters: r.chapters } };
    if (binFile) {
      fs.mkdirSync(cacheDir, { recursive: true });
      fs.writeFileSync(binFile, bytes);
      fs.writeFileSync(infoFile, JSON.stringify(out.info));
    }
  }
  cleanMem.set(key, out);
  while (cleanMem.size > 4) cleanMem.delete(cleanMem.keys().next().value);
  return out;
}

module.exports = { bookText, bookClean, legibleText, reflowPdfText, pruneCache, cacheKey };
