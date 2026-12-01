// AppMessage protocol with the watch: commands, limits and an outgoing queue.
var T = require('./text');

// Must match src/c/legebble.h (test/test_protocol.js checks).
var CMD = {
  SYNC: 1, GET_TEXT: 2, BROWSE: 3, DELETE: 4, SAVE_POS: 5,
  GET_TOC: 6, ADD_BM: 7, DEL_BM: 8, GET_BM: 9,
  LIB_BEGIN: 10, LIB_ITEM: 11, LIB_END: 12, SEARCH: 13,
  TEXT_BEGIN: 19, TEXT: 20, TEXT_END: 21, TEXT_ERROR: 22, CHAPMAP: 23,
  TOC_BEGIN: 24, TOC_ITEM: 25, TOC_END: 26, BM_BEGIN: 27, BM_ITEM: 28, BM_END: 29,
  BROWSE_BEGIN: 30, BROWSE_ITEM: 31, BROWSE_END: 32,
  STATUS: 40, TOAST: 41, OPEN: 42, JUMP: 43
};
var KIND = { FOLDER: 0, BOOK: 1, MORE: 2, INFO: 3, UP: 4, OWNED: 5, SEARCH: 6 };
var TOAST = { FAIL: 0, OK: 1, BUSY: 2 };
var LIMITS = {
  MAX_BOOKS: 24,      // books the watch keeps
  TITLE_BYTES: 39,    // TITLE_LEN - 1
  AUTHOR_BYTES: 23,   // AUTHOR_LEN - 1
  SUB_BYTES: 31,      // SUB_LEN - 1
  TEXT_CHUNK: 1800,
  MAX_BROWSE: 40,
  CHAPMAP_MAX: 24
};

var queue = [];
var sending = false;
var retries = 0;

function pump() {
  if (sending || !queue.length) return;
  sending = true;
  Pebble.sendAppMessage(queue[0], function () {
    queue.shift();
    sending = false;
    retries = 0;
    pump();
  }, function () {
    sending = false;
    if (++retries > 4) { queue.shift(); retries = 0; }
    setTimeout(pump, 250 * retries);
  });
}

function send(msg) { queue.push(msg); pump(); }

// Drop queued (not in-flight) messages matching a predicate.
function purge(pred) {
  var keep = sending && queue.length ? [queue[0]] : [];
  for (var i = keep.length; i < queue.length; i++) if (!pred(queue[i])) keep.push(queue[i]);
  queue = keep;
}

// Drop queued messages whose command is in [lo, hi].
function purgeRange(lo, hi) {
  purge(function (m) { return m.Cmd >= lo && m.Cmd <= hi; });
}

// Full-screen pop-up on the watch: busy (stays up), ok (checkmark), fail (cross).
function toast(kind, title, sub, id) {
  purgeRange(CMD.TOAST, CMD.TOAST);
  send({ Cmd: CMD.TOAST, Kind: kind, Id: id || 0, Title: T.truncateUtf8(title, 31), Sub: T.truncateUtf8(sub || '', LIMITS.TITLE_BYTES) });
}

function status(msg) {
  console.log('status: ' + msg);
  purgeRange(CMD.STATUS, CMD.STATUS);
  send({ Cmd: CMD.STATUS, Title: T.truncateUtf8(msg, 47) });
}

module.exports = {
  CMD: CMD, KIND: KIND, TOAST: TOAST, LIMITS: LIMITS,
  send: send, purge: purge, purgeRange: purgeRange, toast: toast, status: status
};
