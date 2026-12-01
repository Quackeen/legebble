#pragma once
#include <pebble.h>

// ---- Protocol (must match src/pkjs/messaging.js; test/test_protocol.js checks it) ----
enum {
  CMD_SYNC = 1, CMD_GET_TEXT = 2, CMD_BROWSE = 3, CMD_DELETE = 4, CMD_SAVE_POS = 5,
  CMD_GET_TOC = 6, CMD_ADD_BM = 7, CMD_DEL_BM = 8, CMD_GET_BM = 9,
  CMD_LIB_BEGIN = 10, CMD_LIB_ITEM = 11, CMD_LIB_END = 12, CMD_SEARCH = 13,
  CMD_TEXT_BEGIN = 19, CMD_TEXT = 20, CMD_TEXT_END = 21, CMD_TEXT_ERROR = 22, CMD_CHAPMAP = 23,
  CMD_TOC_BEGIN = 24, CMD_TOC_ITEM = 25, CMD_TOC_END = 26,
  CMD_BM_BEGIN = 27, CMD_BM_ITEM = 28, CMD_BM_END = 29,
  CMD_BROWSE_BEGIN = 30, CMD_BROWSE_ITEM = 31, CMD_BROWSE_END = 32,
  CMD_STATUS = 40, CMD_TOAST = 41, CMD_OPEN = 42, CMD_JUMP = 43
};

enum { KIND_FOLDER = 0, KIND_BOOK = 1, KIND_MORE = 2, KIND_INFO = 3, KIND_UP = 4, KIND_OWNED = 5, KIND_SEARCH = 6 };
enum { TOAST_FAIL = 0, TOAST_OK = 1, TOAST_BUSY = 2 };

#ifndef MIN
#define MIN(a, b) ((a) < (b) ? (a) : (b))
#endif
#ifndef MAX
#define MAX(a, b) ((a) > (b) ? (a) : (b))
#endif

// ---- Limits ----
#define MAX_BOOKS 24       // the phone sends at most this many (most recently opened first)
#define TITLE_LEN 40
#define AUTHOR_LEN 24
#define SUB_LEN 32
#define STATUS_LEN 48
#define MAX_BROWSE 40
#define OUT_TEXT_LEN 64    // text carried by an outgoing message (bookmark label, search words)
#define SNIP_LEN 24        // bytes of page text sent with a saved position (re-anchoring)

// Phone sends text in pieces of this size, aligned to the window start.
#define TEXT_CHUNK 1800
// Text window held in RAM per buffer (two buffers: showing + loading), chosen at
// runtime from free heap. Chunks received are tracked in a 32-bit mask.
#define TEXT_WINDOW_MIN 8000
#define TEXT_WINDOW_MAX (32 * TEXT_CHUNK)

// ---- Persistent storage keys ----
#define PKEY_FONT 1        // v1 font index (3 sizes), migrated to PKEY_FONT2
#define PKEY_COUNT 2
#define PKEY_FONT2 3       // font index into 4 sizes (Tiny..Large)
#define PKEY_NIGHT 4       // v1 night mode bool, migrated to PKEY_THEME
#define PKEY_SPEED 5       // learned reading speed, bytes per minute
#define PKEY_WPM 6         // speed-reading words per minute
#define PKEY_LIGHT 7       // v1 backlight: 0 off, 1 = 5 min, 2 = 10 min; migrated to PKEY_LIGHT2
#define PKEY_THEME 8       // reading theme (Day, Night, Paper)
#define PKEY_LIGHT2 9      // backlight mode (LIGHT_* in reader_internal.h)
#define PKEY_INDENT 10     // indent paragraphs (bool, default on)
#define PKEY_BOOK_BASE 100

#define CHAPMAP_MAX 24     // chapter starts sent with each text window

typedef struct {
  int32_t id;
  int32_t total;
  int32_t pos;
  char title[TITLE_LEN];
  uint32_t pos_time;   // when pos last changed (watch clock, seconds); newest wins in sync
  char author[AUTHOR_LEN];
} Book;
#define BOOK_V1_SIZE 52  // persisted size before pos_time existed
#define BOOK_V2_SIZE 56  // persisted size before author existed

// comm.c
void comm_init(void);
void comm_send(int32_t cmd, int32_t id, int32_t offset, int32_t arg);
void comm_send_ex(int32_t cmd, int32_t id, int32_t offset, int32_t arg, uint32_t time, const char *text);

// ui status (library.c)
void ui_set_status(const char *text);
const char *ui_status(void);

// library.c
void library_init(void);
void library_deinit(void);
Book *library_find(int32_t id);
void library_open(int32_t id);
void library_save_pos(int32_t id, int32_t pos);
void library_touch(int32_t id);
void library_on_message(int32_t cmd, DictionaryIterator *iter);

// reader.c
void reader_open(const Book *book);
void reader_on_message(int32_t cmd, DictionaryIterator *iter);
void reader_jump(int32_t pos);   // exact jump (chapter list, bookmarks)
void reader_jump_if_open(int32_t id, int32_t pos);  // phone re-anchored the position

// nav.c: chapter and bookmark lists
void nav_open_toc(int32_t id, int32_t pos, int32_t total);
void nav_open_bookmarks(int32_t id, int32_t total);
void nav_on_message(int32_t cmd, DictionaryIterator *iter);

// browse.c
void browse_open(void);
void browse_on_message(int32_t cmd, DictionaryIterator *iter);
void browse_refresh(void);

// toast.c
void toast_show(int kind, const char *title, const char *sub);
void toast_hide(void);

// ui.c: shared drawing
void ui_draw_check_badge(GContext *ctx, GPoint center, bool highlighted);
void ui_draw_badge_row(GContext *ctx, const Layer *cell, const char *title, const char *sub);

// helpers
static inline int32_t dict_int(DictionaryIterator *iter, uint32_t key, int32_t dflt) {
  Tuple *t = dict_find(iter, key);
  if (!t) return dflt;
  switch (t->type) {
    case TUPLE_INT:
    case TUPLE_UINT:
      if (t->length == 1) return t->type == TUPLE_INT ? t->value->int8 : t->value->uint8;
      if (t->length == 2) return t->type == TUPLE_INT ? t->value->int16 : t->value->uint16;
      return t->value->int32;
    default:
      return dflt;
  }
}

static inline void dict_str(DictionaryIterator *iter, uint32_t key, char *out, size_t size) {
  Tuple *t = dict_find(iter, key);
  out[0] = '\0';
  if (t && t->type == TUPLE_CSTRING) {
    strncpy(out, t->value->cstring, size - 1);
    out[size - 1] = '\0';
  }
}

// Cut a NUL-terminated UTF-8 string at `n` bytes without splitting a character.
static inline void utf8_cut(char *s, int n) {
  while (n > 0 && (((uint8_t)s[n - 1]) & 0xC0) == 0x80) n--;
  if (n > 0 && (uint8_t)s[n - 1] >= 0xC0) n--;
  s[n] = '\0';
}
