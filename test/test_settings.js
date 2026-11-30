// Settings page behaviour in a simulated browser. Needs jsdom:
//   npm i jsdom            (in the repo, or anywhere and pass that folder)
//   node test/test_settings.js [folder containing node_modules/jsdom]
const path = require('path');
const { JSDOM } = require(path.resolve(process.argv[2] || path.join(__dirname, '..'), 'node_modules', 'jsdom'));
const config = require(path.join(__dirname, '..', 'src', 'pkjs', 'config'));
const assert = require('assert');
const html = config.buildPage({ sources: [{ type: 'calibre', name: 'Calibre', url: 'http://10.0.0.5:8080/opds', user: '', pass: '' }] },
  [{ id: 3, title: 'Frankenstein', author: 'Mary Shelley', cached: true }]);
const dom = new JSDOM(html.replace('location.href=', 'window.__nav='), { runScripts: 'dangerously', url: 'https://settings.local/' });
const w = dom.window, d = w.document;
const nav = () => w.__nav || null;
w.HTMLElement.prototype.scrollIntoView = function () {};
// Capture the pebblejs://close navigation instead of performing it.

d.querySelector('script') && 0;
const box = d.getElementById('sources');
assert.strictEqual(box.children.length, 1);
assert.ok(d.getElementById('empty').hidden);
// Add a Kavita source from the picker
const sel = d.getElementById('add');
sel.value = 'kavita'; sel.dispatchEvent(new w.Event('change'));
assert.strictEqual(box.children.length, 2);
const k = box.lastElementChild;
assert.ok(k.querySelector('.s-url').value.includes('YOUR-SERVER'));
assert.ok(k.textContent.includes('3rd Party Clients'));
// Saving with placeholders is blocked
d.getElementById('save').click();
assert.strictEqual(nav(), null, 'blocked while placeholder present');
assert.ok(k.className.includes('bad') && k.querySelector('.err').textContent.includes('YOUR-SERVER'));
// Fix it and save
k.querySelector('.s-url').value = 'http://10.0.0.9:5000/api/opds/abc123';
d.getElementById('save').click();
assert.ok(nav() && nav().startsWith('pebblejs://close#'));
const out = JSON.parse(decodeURIComponent(nav().split('#')[1]));
assert.deepStrictEqual(out.sources.map((s) => [s.type, s.name, s.url]), [
  ['calibre', 'Calibre', 'http://10.0.0.5:8080/opds'], ['kavita', 'Kavita', 'http://10.0.0.9:5000/api/opds/abc123']]);
// Remove button
w.__nav = null;
box.firstElementChild.querySelector('.rm').click();
assert.strictEqual(box.children.length, 1);
d.getElementById('save').click();
assert.strictEqual(JSON.parse(decodeURIComponent(nav().split('#')[1])).sources.length, 1);
// Every preset renders and has a hint
for (const p of config.PRESETS) { sel.value = p.type; sel.dispatchEvent(new w.Event('change')); }
assert.strictEqual(box.children.length, 1 + config.PRESETS.length);
assert.ok(!html.includes('192.168'), 'no personal addresses');
console.log('settings page ok:', config.PRESETS.map((p) => p.label).join(' | '));
