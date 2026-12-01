'use strict';
// Scans a books folder into a list of books. Handles:
//  - one folder per book ("Title by Author/", optional metadata.opf + cover.jpg)
//  - several formats of the same book in one folder (epub + pdf + mobi ...)
//  - folders of several books (grouped by file name), nested collections
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { books: B, Zip } = require('./shared');

const TYPES = {
  epub: 'application/epub+zip',
  azw3: 'application/vnd.amazon.ebook',
  azw: 'application/vnd.amazon.ebook',
  mobi: 'application/x-mobipocket-ebook',
  fb2: 'application/x-fictionbook+xml',
  txt: 'text/plain; charset=utf-8',
  pdf: 'application/pdf',
};
// Best source for text conversion first.
const RANK = ['epub', 'azw3', 'mobi', 'azw', 'fb2', 'txt', 'pdf'];
const MIN_TXT_BYTES = 20000; // skip notes like "free audiobook version.txt"
const IMAGE = /\.(jpe?g|png)$/i;
const PERSON = /^[A-Z][a-z'.-]+( [A-Z]\.?)?( [A-Z][a-z'.-]+){1,2}$/; // "Stephen King", "Philip K. Dick" 

function cleanName(s) {
  return s
    .replace(/\.[a-z0-9]{2,5}$/i, '')
    .replace(/_ /g, ': ')
    .replace(/_/g, ' ')
    .replace(/\s+(EPUB|PDF|MOBI|AZW3?|TXT|FB2)(\s+\d+)?$/i, '')
    .replace(/\s+/g, ' ')
    .trim();
}

// "Title by Author (1981)" -> {title, author}
function parseName(s) {
  const name = cleanName(s);
  const i = name.toLowerCase().lastIndexOf(' by ');
  if (i > 0) {
    return { title: name.slice(0, i).trim(), author: name.slice(i + 4).replace(/\s*\(\d{4}\)\s*$/, '').trim() };
  }
  return { title: name, author: '' };
}

function readOpf(file) {
  try {
    const xml = fs.readFileSync(file, 'utf8');
    return { title: B.tagText(xml, 'dc:title'), author: B.tagText(xml, 'dc:creator') };
  } catch (e) {
    return {};
  }
}

function epubMeta(file) {
  try {
    const zip = new Zip(new Uint8Array(fs.readFileSync(file)));
    const container = zip.readText('META-INF/container.xml');
    const m = container && /full-path\s*=\s*"([^"]+)"/i.exec(container);
    const opf = m && zip.readText(m[1]);
    return opf ? { title: B.tagText(opf, 'dc:title'), author: B.tagText(opf, 'dc:creator') } : {};
  } catch (e) {
    return {};
  }
}

// "Castle, The [trans. Bell]" -> "The Castle [trans. Bell]"
function tidyTitle(t) {
  const m = /^(.+?), (The|A|An)\b(.*)$/.exec(t || '');
  return m ? m[2] + ' ' + m[1] + m[3] : (t || '');
}

// "Kafka, Franz" -> "Franz Kafka"; drop "; Translated by ..." tails
function tidyAuthor(a) {
  a = (a || '').split(';')[0].trim();
  const parts = a.split(',').map((x) => x.trim());
  if (parts.length === 2 && parts[0] && parts[1] && !/\s.*\s/.test(parts[0])) return parts[1] + ' ' + parts[0];
  return a;
}

function sortKey(title) {
  return title.toLowerCase().replace(/^(the|a|an)\s+/, '').replace(/[^a-z0-9 ]/g, '');
}

function makeId(rel) {
  return crypto.createHash('sha1').update(rel).digest('hex').slice(0, 12);
}

async function walk(root, rel, out) {
  let entries;
  try {
    entries = await fs.promises.readdir(path.join(root, rel), { withFileTypes: true });
  } catch (e) {
    return;
  }
  const files = [];
  for (const e of entries) {
    if (/^[.#@]/.test(e.name)) continue; // .git, #recycle, @eaDir ...
    const r = rel ? rel + '/' + e.name : e.name;
    if (e.isDirectory()) await walk(root, r, out);
    else if (e.isFile()) {
      let st;
      try { st = await fs.promises.stat(path.join(root, r)); } catch (err) { continue; }
      files.push({ name: e.name, rel: r, size: st.size, mtime: st.mtimeMs, ext: (e.name.split('.').pop() || '').toLowerCase() });
    }
  }
  if (files.length) out.push({ rel, files });
}

// Metadata read from inside files (EPUB, metadata.opf), cached by path + size + mtime
// so a rescan only opens new or changed files. Kept in memory and in cacheDir.
class MetaCache {
  constructor(dir) {
    this.file = dir ? path.join(dir, 'scan-meta.json') : null;
    this.map = new Map();
    this.used = new Set();
    if (this.file) {
      try { this.map = new Map(Object.entries(JSON.parse(fs.readFileSync(this.file, 'utf8')))); } catch (e) { /* start empty */ }
    }
  }
  get(root, f, read) {
    const key = f.rel + '|' + f.size + '|' + Math.round(f.mtime);
    this.used.add(key);
    if (!this.map.has(key)) this.map.set(key, read(path.join(root, f.rel)));
    return this.map.get(key);
  }
  save() {
    for (const k of this.map.keys()) if (!this.used.has(k)) this.map.delete(k);  // files gone or changed
    this.used = new Set();
    if (!this.file) return;
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      fs.writeFileSync(this.file, JSON.stringify(Object.fromEntries(this.map)));
    } catch (e) { /* only a cache */ }
  }
}

const metaCaches = new Map();
function metaCacheFor(dir) {
  const k = dir || '';
  if (!metaCaches.has(k)) metaCaches.set(k, new MetaCache(dir));
  return metaCaches.get(k);
}

// Scan a books folder. cacheDir (optional) keeps file metadata between scans.
async function scan(root, cacheDir) {
  const meta0 = metaCacheFor(cacheDir);
  const dirs = [];
  await walk(root, '', dirs);
  const books = [];
  for (const dir of dirs) {
    const readable = dir.files.filter((f) => TYPES[f.ext] && (f.ext !== 'txt' || f.size >= MIN_TXT_BYTES));
    if (!readable.length) continue;
    const opfFile = dir.files.find((f) => f.name.toLowerCase() === 'metadata.opf');
    // With metadata.opf the folder is one book (Calibre layout). Otherwise files are
    // grouped by name, merging names where one contains the other
    // ("Amerika.epub" + "Amerika (Hofmann).pdf").
    const norm = (f) => f.name.replace(/\.[^.]+$/, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
    let groups = [];
    if (opfFile || readable.length === 1) {
      groups = [{ key: dir.rel, files: readable }];
    } else {
      for (const f of readable) {
        const n = norm(f);
        const g = groups.find((x) => x.norm.includes(n) || n.includes(x.norm));
        if (g) { g.files.push(f); if (n.length < g.norm.length) g.norm = n; }
        else groups.push({ norm: n, key: dir.rel + '|' + f.name.replace(/\.[^.]+$/, ''), files: [f] });
      }
    }
    const oneBook = groups.length === 1;

    const dirName = dir.rel ? dir.rel.split('/').pop() : '';
    const ancestors = dir.rel ? dir.rel.split('/').slice(0, -1) : [];
    for (const g of groups) {
      g.files.sort((a, b) => RANK.indexOf(a.ext) - RANK.indexOf(b.ext));
      let meta = { title: '', author: '' };
      if (oneBook && opfFile) meta = Object.assign({}, meta0.get(root, opfFile, readOpf));
      // Title from the folder when it's a "Title by Author" book folder (or has
      // metadata.opf); otherwise from the file name.
      const folderIsBook = oneBook && dirName && (opfFile || / by /i.test(dirName) || !PERSON.test(cleanName(dirName)));
      const fromName = parseName(folderIsBook ? dirName : g.files[0].name);
      if (!meta.title) meta.title = fromName.title;
      if (!meta.author) meta.author = fromName.author;
      if (!meta.author && g.files[0].ext === 'epub') {
        const em = meta0.get(root, g.files[0], epubMeta);
        meta.author = em.author || '';
        if (!meta.title) meta.title = em.title;
      }
      if (!meta.author) {
        // Nearest enclosing folder: "Finnegans Wake by James Joyce/" or an author folder like "Franz Kafka/"
        const chain = (folderIsBook ? ancestors : ancestors.concat(dirName ? [dirName] : [])).slice().reverse();
        for (const name of chain) {
          const p = parseName(name);
          if (p.author) { meta.author = p.author; break; }
          if (PERSON.test(p.title)) { meta.author = p.title; break; }
        }
      }
      const images = oneBook ? dir.files.filter((f) => IMAGE.test(f.name)) : [];
      const cover = images.find((f) => /cover/i.test(f.name)) || images[0] || null;
      let title = tidyTitle(meta.title) || 'Untitled';
      const auth = tidyAuthor(meta.author);
      // "11-22-63 A Novel - Stephen King" / "Stephen King - 1922" -> drop the repeated author
      if (auth) {
        const low = title.toLowerCase(), al = auth.toLowerCase();
        if (low.endsWith(' - ' + al)) title = title.slice(0, -(al.length + 3)).trim();
        else if (low.startsWith(al + ' - ')) title = title.slice(al.length + 3).trim();
      }
      books.push({
        id: makeId(g.key),
        title,
        author: auth,
        sort: sortKey(title),
        files: g.files.map((f) => ({ name: f.name, rel: f.rel, ext: f.ext, size: f.size, type: TYPES[f.ext] })),
        cover: cover ? cover.rel : null,
        mtime: Math.max(...g.files.map((f) => f.mtime)),
      });
    }
  }
  books.sort((a, b) => (a.sort < b.sort ? -1 : a.sort > b.sort ? 1 : 0));
  meta0.save();
  return books;
}

module.exports = { scan, parseName, cleanName, tidyTitle, tidyAuthor, TYPES };
