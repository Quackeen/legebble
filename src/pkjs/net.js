// HTTP helpers for PebbleKit JS (XMLHttpRequest only).

var B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
function base64(str) {
  var bytes = require('./text').utf8Encode(str), out = '';
  for (var i = 0; i < bytes.length; i += 3) {
    var n = (bytes[i] << 16) | ((bytes[i + 1] || 0) << 8) | (bytes[i + 2] || 0);
    out += B64[(n >> 18) & 63] + B64[(n >> 12) & 63] +
      (i + 1 < bytes.length ? B64[(n >> 6) & 63] : '=') + (i + 2 < bytes.length ? B64[n & 63] : '=');
  }
  return out;
}

function basicAuth(user, pass) {
  return user ? { Authorization: 'Basic ' + base64(user + ':' + (pass || '')) } : {};
}

function resolveUrl(base, href) {
  if (!href) return base;
  if (/^[a-z][a-z0-9+.-]*:/i.test(href)) return href;
  var m = /^([a-z][a-z0-9+.-]*:)\/\/([^\/?#]*)([^?#]*)/i.exec(base);
  if (!m) return href;
  if (href.slice(0, 2) === '//') return m[1] + href;
  if (href.charAt(0) === '/') return m[1] + '//' + m[2] + href;
  if (href.charAt(0) === '?') return m[1] + '//' + m[2] + m[3] + href;
  var dir = m[3].slice(0, m[3].lastIndexOf('/') + 1) || '/';
  var parts = (dir + href).split('/'), out = [];
  for (var i = 0; i < parts.length; i++) {
    if (parts[i] === '..') { if (out.length > 1) out.pop(); }
    else if (parts[i] !== '.') out.push(parts[i]);
  }
  return m[1] + '//' + m[2] + out.join('/');
}

function hostOf(url) {
  var m = /^[a-z][a-z0-9+.-]*:\/\/([^\/?#]*)/i.exec(url || '');
  return m ? m[1].toLowerCase() : '';
}

function open(url, headers, timeoutMs) {
  var xhr = new XMLHttpRequest();
  xhr.open('GET', url, true);
  for (var h in headers) xhr.setRequestHeader(h, headers[h]);
  xhr.timeout = timeoutMs || 60000;
  return xhr;
}

function statusError(xhr) {
  if (xhr.status === 401 || xhr.status === 403) return new Error('Login failed (' + xhr.status + ')');
  if (xhr.status === 404) return new Error('Not found (404)');
  if (xhr.status >= 500) return new Error('Site is down, try later (' + xhr.status + ')');
  if (xhr.status === 0) return new Error('Network error');
  return new Error('HTTP error ' + xhr.status);
}

// cb(err, Uint8Array, contentType). Tries arraybuffer, falls back to x-user-defined.
function fetchBinary(url, headers, cb) {
  var xhr = open(url, headers, 120000);
  var useText = false;
  try { xhr.responseType = 'arraybuffer'; } catch (e) { useText = true; }
  if (useText && xhr.overrideMimeType) xhr.overrideMimeType('text/plain; charset=x-user-defined');
  xhr.onload = function () {
    if (xhr.status < 200 || xhr.status >= 300) return cb(statusError(xhr));
    var ct = xhr.getResponseHeader('Content-Type') || '';
    if (!useText && xhr.response && xhr.response.byteLength !== undefined) {
      return cb(null, new Uint8Array(xhr.response), ct);
    }
    var s = xhr.responseText;
    if (typeof s !== 'string') return fetchBinaryText(url, headers, cb);
    var b = new Uint8Array(s.length);
    for (var i = 0; i < s.length; i++) b[i] = s.charCodeAt(i) & 0xFF;
    cb(null, b, ct);
  };
  xhr.onerror = function () { cb(new Error('Network error')); };
  xhr.ontimeout = function () { cb(new Error('Download timed out')); };
  xhr.send();
}

function fetchBinaryText(url, headers, cb) {
  var xhr = open(url, headers, 120000);
  if (xhr.overrideMimeType) xhr.overrideMimeType('text/plain; charset=x-user-defined');
  xhr.onload = function () {
    if (xhr.status < 200 || xhr.status >= 300) return cb(statusError(xhr));
    var s = xhr.responseText || '';
    var b = new Uint8Array(s.length);
    for (var i = 0; i < s.length; i++) b[i] = s.charCodeAt(i) & 0xFF;
    cb(null, b, xhr.getResponseHeader('Content-Type') || '');
  };
  xhr.onerror = function () { cb(new Error('Network error')); };
  xhr.ontimeout = function () { cb(new Error('Download timed out')); };
  xhr.send();
}

function fetchText(url, headers, cb) {
  var xhr = open(url, headers, 30000);
  xhr.onload = function () {
    if (xhr.status < 200 || xhr.status >= 300) return cb(statusError(xhr));
    cb(null, xhr.responseText || '');
  };
  xhr.onerror = function () { cb(new Error('Network error')); };
  xhr.ontimeout = function () { cb(new Error('Server timed out')); };
  xhr.send();
}

function postJSON(url, headers, body, cb) {
  var xhr = new XMLHttpRequest();
  xhr.open('POST', url, true);
  for (var h in headers) xhr.setRequestHeader(h, headers[h]);
  xhr.setRequestHeader('Content-Type', 'application/json');
  xhr.timeout = 20000;
  xhr.onload = function () {
    if (xhr.status < 200 || xhr.status >= 300) return cb(statusError(xhr));
    try { cb(null, JSON.parse(xhr.responseText || '{}')); } catch (e) { cb(e); }
  };
  xhr.onerror = function () { cb(new Error('Network error')); };
  xhr.ontimeout = function () { cb(new Error('Server timed out')); };
  xhr.send(JSON.stringify(body));
}

module.exports = {
  postJSON: postJSON,
  fetchBinary: fetchBinary, fetchText: fetchText, basicAuth: basicAuth,
  resolveUrl: resolveUrl, hostOf: hostOf
};
