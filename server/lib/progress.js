'use strict';
// Reading progress + bookmarks, synced from the Legebble phone app.
// One JSON file; each book is keyed by "legible:<id>" for this server's books,
// or by its source URL for books from elsewhere. Merging is last-writer-wins
// per field, using the times the watch recorded (ms since epoch).
const fs = require('fs');
const path = require('path');

class ProgressStore {
  constructor(dir) {
    this.file = dir ? path.join(dir, 'progress.json') : null;
    this.data = {};
    if (this.file) {
      try { this.data = JSON.parse(fs.readFileSync(this.file, 'utf8')) || {}; } catch (e) { this.data = {}; }
    }
  }

  save() {
    if (!this.file) return;
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = this.file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(this.data));
    fs.renameSync(tmp, this.file);
  }

  // items: [{key, title, author, total, pos, posTime, posTotal, posSnip, bookmarks, bmTime, bmTotal, shelf, shelfTime}]
  // shelf: whether the book is in the reader's library (its "shelf"); newest shelfTime wins.
  merge(items) {
    const out = {};
    for (const it of items || []) {
      if (!it || typeof it.key !== 'string' || it.key.length > 600) continue;
      const cur = this.data[it.key] || {};
      const next = Object.assign({}, cur);
      if (it.title) next.title = String(it.title).slice(0, 200);
      if (typeof it.author === 'string') next.author = it.author.slice(0, 200);
      if (typeof it.shelf === 'boolean' && Number.isFinite(it.shelfTime) && it.shelfTime > (cur.shelfTime || 0)) {
        next.shelf = it.shelf;
        next.shelfTime = it.shelfTime;
      }
      if (Number.isFinite(it.total)) next.total = it.total;
      if (Number.isFinite(it.pos) && Number.isFinite(it.posTime) && it.posTime > (cur.posTime || 0)) {
        next.pos = it.pos;
        next.posTime = it.posTime;
        // What the position refers to, so phones can re-find it if the text changes.
        if (Number.isFinite(it.posTotal)) next.posTotal = it.posTotal; else delete next.posTotal;
        next.posSnip = typeof it.posSnip === 'string' ? it.posSnip.slice(0, 64) : '';
      }
      if (Array.isArray(it.bookmarks) && Number.isFinite(it.bmTime) && it.bmTime > (cur.bmTime || 0)) {
        next.bookmarks = it.bookmarks.slice(0, 50).map((b) => ({
          pos: Number(b.pos) || 0, label: String(b.label || '').slice(0, 60), time: Number(b.time) || 0,
        }));
        next.bmTime = it.bmTime;
        if (Number.isFinite(it.bmTotal)) next.bmTotal = it.bmTotal; else delete next.bmTotal;
      }
      this.data[it.key] = next;
      out[it.key] = next;
    }
    this.save();
    return out;
  }

  all() { return this.data; }
}

module.exports = { ProgressStore };
