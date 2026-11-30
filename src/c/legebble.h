#pragma once
#include <pebble.h>

// ---- Protocol (must match src/pkjs/index.js) ----
enum {
  CMD_SYNC = 1, CMD_GET_TEXT = 2, CMD_BROWSE = 3, CMD_DELETE = 4, CMD_SAVE_POS = 5,
  CMD_GET_TOC = 6, CMD_ADD_BM = 7, CMD_DEL_BM = 8, CMD_GET_BM = 9,
  CMD_LIB_BEGIN = 10, CMD_LIB_ITEM = 11, CMD_LIB_END = 12,
  CMD_TEXT_BEGIN = 19, CMD_TEXT = 20, CMD_TEXT_END = 21, CMD_TEXT_ERROR = 22, CMD_CHAPMAP = 23,
  CMD_TOC_BEGIN = 24, CMD_TOC_ITEM = 25, CMD_TOC_END = 26,
  CMD_BM_BEGIN = 27, CMD_BM_ITEM = 28, CMD_BM_END = 29,
  CMD_BROWSE_BEGIN = 30, CMD_BROWSE_ITEM = 31, CMD_BROWSE_END = 32,
  CMD_STATUS = 40, CMD_TOAST = 41, CMD_OPEN = 42
};

enum { KIND_FOLDER = 0, KIND_BOOK = 1, KIND_MORE = 2, KIND_INFO = 3, KIND_UP = 4, KIND_OWNED = 5 };
enum { TOAST_FAIL = 0, TOAST_OK = 1, TOAST_BUSY = 2 };

#ifndef MIN
#define MIN(a, b) ((a) < (b) ? (a) : (b))
#endif
#ifndef MAX
#define MAX(a, b) ((a) > (b) ? (a) : (b))
#endif

// ---- Limits ----
#define MAX_BOOKS 24
#define TITLE_LEN 40
#define SUB_LEN 32
#define STATUS_LEN 48
#define MAX_BROWSE 40

// Text window held in RAM per buffer (two buffers: showing + loading).
// Chosen at runtime from free heap: bigger watches buffer more text.
#define TEXT_WINDOW_LARGE 16384
#define TEXT_WINDOW_SMALL 8192
// Phone sends text in pieces of this size, aligned to the window start (index.js TEXT_CHUNK).
#define TEXT_CHUNK 1000

// ---- Persistent storage keys ----
#define PKEY_FONT 1        // v1 font index (3 sizes), migrated to PKEY_FONT2
#define PKEY_COUNT 2
#define PKEY_FONT2 3       // font index into 4 sizes (Tiny..Large)
#define PKEY_NIGHT 4
#define PKEY_SPEED 5       // learned reading speed, bytes per minute
#define PKEY_WPM 6         // speed-reading words per minute
#define PKEY_LIGHT 7       // keep backlight on while reading: 0 off, 1 = 5 min, 2 = 10 min
#define PKEY_BOOK_BASE 100

#define CHAPMAP_MAX 24     // chapter starts sent with each text window (index.js CHAPMAP_MAX)

typedef struct {
  int32_t id;
  int32_t total;
  int32_t pos;
  char title[TITLE_LEN];
  uint32_t pos_time;   // when pos last changed (watch clock, seconds); newest wins in sync
} Book;
#define BOOK_V1_SIZE 52  // persisted size before pos_time existed

// comm.c
void comm_init(void);
void comm_send(int32_t cmd, int32_t id, int32_t offset, int32_t length_or_index);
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
void library_on_message(int32_t cmd, DictionaryIterator *iter);

// reader.c
void reader_open(const Book *book);
void reader_on_message(int32_t cmd, DictionaryIterator *iter);
void reader_jump(int32_t pos);   // exact jump (chapter list, bookmarks)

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
