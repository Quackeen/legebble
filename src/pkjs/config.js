// Settings page shown in the Pebble phone app (opened as a data: URL).
// Lets the user add library sources (with presets for common servers), paste
// book URLs to import, and remove books from the library.

function esc(s) {
  return String(s || '').replace(/[&<>"']/g, function (c) {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
  });
}

// Common places people keep books. URL templates use YOUR-SERVER / YOUR-API-KEY,
// which must be replaced before saving.
var PRESETS = [
  { type: 'calibre', label: 'Calibre (desktop app)', name: 'Calibre', url: 'http://YOUR-SERVER:8080/opds',
    hint: 'In Calibre: Connect/share → Start Content server. YOUR-SERVER is the computer\'s IP address. Add a username and password if you turned on authentication.' },
  { type: 'calibre-web', label: 'Calibre-Web', name: 'Calibre-Web', url: 'http://YOUR-SERVER:8083/opds',
    hint: 'Enable "OPDS feed" in Calibre-Web\'s admin settings. Use your Calibre-Web username and password.' },
  { type: 'kavita', label: 'Kavita', name: 'Kavita', url: 'http://YOUR-SERVER:5000/api/opds/YOUR-API-KEY',
    hint: 'In Kavita: Settings → 3rd Party Clients → copy the OPDS URL. It already contains your key, so leave username and password empty.' },
  { type: 'komga', label: 'Komga', name: 'Komga', url: 'http://YOUR-SERVER:25600/opds/v1.2/catalog',
    hint: 'Use your Komga email and password. EPUB books work; comics and PDFs don\'t.' },
  { type: 'legebble', label: 'Legebble server (self-hosted)', name: 'My library', url: 'http://YOUR-SERVER:8098/pebble',
    hint: 'A Legebble server converts PDF, MOBI and AZW3 for the watch and syncs reading progress and bookmarks between phones.' },
  { type: 'folder', label: 'Web folder (nginx, Apache, NAS file server)', name: 'Book folder', url: 'http://YOUR-SERVER:8000/books/',
    hint: 'Any web server that lists a folder of .epub/.txt/.fb2 files. A folder holding one book imports when you pick it.' },
  { type: 'opds', label: 'Other OPDS catalog', name: 'Catalog', url: 'https://',
    hint: 'Most ebook servers and some online libraries offer an OPDS feed. Paste its address.' }
];

function presetFor(type) {
  for (var i = 0; i < PRESETS.length; i++) if (PRESETS[i].type === type) return PRESETS[i];
  return null;
}

function sourceRow(src) {
  var p = presetFor(src.type);
  return '<div class="src" data-type="' + esc(src.type || '') + '">' +
    '<div class="head"><b>' + esc(p ? p.label : 'Source') + '</b><button type="button" class="rm">Remove</button></div>' +
    '<input type="text" class="s-name" placeholder="Name shown on the watch" value="' + esc(src.name) + '">' +
    '<input type="url" class="s-url" placeholder="https://..." autocapitalize="off" value="' + esc(src.url) + '">' +
    '<div class="pair"><input type="text" class="s-user" placeholder="Username (optional)" autocapitalize="off" value="' + esc(src.user) + '">' +
    '<input type="password" class="s-pass" placeholder="Password" value="' + esc(src.pass) + '"></div>' +
    (p ? '<small>' + esc(p.hint) + '</small>' : '') +
    '<small class="err"></small></div>';
}

function buildPage(cfg, lib) {
  var rows = '';
  for (var i = 0; i < lib.length; i++) {
    var b = lib[i];
    rows += '<label class="book"><input type="checkbox" name="rm" value="' + b.id + '"> ' +
      '<span><b>' + esc(b.title) + '</b><small>' + esc(b.author || '') +
      ' &middot; #' + b.id + ' &middot; ' + (b.cached ? 'saved on phone' : 'downloads when opened') +
      '</small></span></label>';
  }
  if (!rows) rows = '<p class="muted">No books yet.</p>';

  var sourceRows = '';
  for (var s = 0; s < (cfg.sources || []).length; s++) sourceRows += sourceRow(cfg.sources[s]);
  var options = '<option value="">+ Add a source…</option>';
  for (var k = 0; k < PRESETS.length; k++) options += '<option value="' + PRESETS[k].type + '">' + esc(PRESETS[k].label) + '</option>';
  var templates = {};
  for (var t = 0; t < PRESETS.length; t++) templates[PRESETS[t].type] = sourceRow(PRESETS[t]);

  return '<!doctype html><html><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<title>Legebble</title><style>' +
    ':root{--bg:#f6f4ef;--fg:#1d1b18;--muted:#6b665e;--card:#fff;--line:#dcd7cc;--accent:#b4441c;--err:#b3261e}' +
    '@media (prefers-color-scheme:dark){:root{--bg:#171614;--fg:#ece8e1;--muted:#9c968c;--card:#22201d;--line:#3a3732;--accent:#f08a5d;--err:#f2b8b5}}' +
    '*{box-sizing:border-box}body{margin:0;padding:16px;background:var(--bg);color:var(--fg);' +
    'font:16px/1.4 -apple-system,system-ui,sans-serif}h1{font:600 22px Georgia,serif;margin:4px 0 16px}' +
    'h2{font-size:13px;text-transform:uppercase;letter-spacing:.06em;color:var(--muted);margin:24px 0 8px}' +
    '.card{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:12px}' +
    'label{display:block;font-size:14px;margin:8px 0 4px}input[type=text],input[type=url],input[type=password],textarea,select{' +
    'width:100%;padding:10px;border:1px solid var(--line);border-radius:8px;background:var(--bg);color:var(--fg);font:inherit}' +
    'textarea{min-height:96px}.muted,small{color:var(--muted);font-size:13px}small{display:block;margin-top:6px}' +
    '.book{display:flex;gap:10px;align-items:flex-start;padding:8px 0;border-bottom:1px solid var(--line);margin:0}' +
    '.book:last-child{border:0}.book input{margin-top:4px}' +
    '.src{padding:12px 0;border-bottom:1px solid var(--line)}.src:last-child{border:0}.src input{margin-top:6px}' +
    '.src.bad input.s-url{border-color:var(--err)}.err{color:var(--err)}' +
    '.head{display:flex;justify-content:space-between;align-items:center}' +
    'button.rm{width:auto;margin:0;padding:4px 8px;background:none;color:var(--accent);border:0;font-size:14px}' +
    '.pair{display:flex;gap:6px}#add{margin-top:10px}' +
    'button#save{width:100%;margin-top:24px;padding:14px;border:0;border-radius:10px;background:var(--accent);color:#fff;font-size:16px;font-weight:600}' +
    '</style></head><body>' +
    '<h1>Legebble</h1>' +
    '<h2>Library sources</h2><div class="card"><div id="sources">' + sourceRows + '</div>' +
    '<p class="muted" id="empty"' + (sourceRows ? ' hidden' : '') + '>No sources yet. Project Gutenberg is always available under Get books.</p>' +
    '<select id="add">' + options + '</select></div>' +
    '<p class="muted">Sources show up on the watch under Get books. Passwords are only sent to their own server.</p>' +
    '<h2>Import books</h2><div class="card">' +
    '<label for="urls">Paste links to EPUB, TXT, FB2 or web pages, one per line</label>' +
    '<textarea id="urls" placeholder="https://www.gutenberg.org/ebooks/84.epub.noimages"></textarea>' +
    '<p class="muted">Downloads start when you tap Save. Progress shows on the watch.</p></div>' +
    '<h2>Remove from library</h2><div class="card">' + rows + '</div>' +
    '<button id="save">Save</button>' +
    '<script>var T=' + JSON.stringify(templates).replace(/</g, '\\u003c') + ';' +
    'var box=document.getElementById("sources");' +
    'function bind(r){r.querySelector(".rm").onclick=function(){r.parentNode.removeChild(r);' +
    'document.getElementById("empty").hidden=!!box.children.length;};}' +
    '[].forEach.call(box.children,bind);' +
    'document.getElementById("add").onchange=function(){var v=this.value;this.value="";if(!T[v])return;' +
    'box.insertAdjacentHTML("beforeend",T[v]);var r=box.lastElementChild;bind(r);document.getElementById("empty").hidden=true;' +
    'var u=r.querySelector(".s-url");u.focus();var i=u.value.indexOf("YOUR-SERVER");if(i>=0){try{u.setSelectionRange(i,i+11);}catch(e){}}};' +
    'document.getElementById("save").onclick=function(){' +
    'var bad=null,srcs=[];' +
    '[].forEach.call(box.children,function(r){var url=r.querySelector(".s-url").value.trim();var e=r.querySelector(".err");' +
    'r.className="src";e.textContent="";if(!url||url==="https://")return;' +
    'var msg=/YOUR-(SERVER|API-KEY)/.test(url)?"Replace YOUR-SERVER (and YOUR-API-KEY) with your own details.":' +
    '(!/^https?:\\/\\/[^\\/\\s]+/i.test(url)?"This should start with http:// or https://":"");' +
    'if(msg){r.className="src bad";e.textContent=msg;bad=bad||r;return;}' +
    'srcs.push({type:r.getAttribute("data-type")||"",name:r.querySelector(".s-name").value.trim(),url:url,' +
    'user:r.querySelector(".s-user").value.trim(),pass:r.querySelector(".s-pass").value});});' +
    'if(bad){bad.scrollIntoView({behavior:"smooth",block:"center"});return;}' +
    'var rm=[].map.call(document.querySelectorAll("input[name=rm]:checked"),function(x){return +x.value});' +
    'var urls=document.getElementById("urls").value.split(/\\s+/).filter(function(u){return /^https?:\\/\\//i.test(u)});' +
    'var d={sources:srcs,imports:urls,remove:rm};' +
    'location.href="pebblejs://close#"+encodeURIComponent(JSON.stringify(d));};</script>' +
    '</body></html>';
}

module.exports = { buildPage: buildPage, PRESETS: PRESETS };
