#pragma once
// Page breaking over a window of UTF-8 text. Pure C with no Pebble APIs, so it can
// be compiled and tested on a computer (test/test_paginate.c). The caller supplies
// a measuring function that says whether bytes [s, e) fit on one page.
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

typedef bool (*PgFits)(int32_t s, int32_t e, void *ctx);

typedef struct {
  const char *data;   // bytes of the window
  int32_t start;      // absolute offset of data[0] in the book
  int32_t len;        // bytes in the window
  int32_t total;      // length of the book
  int32_t max_page;   // upper bound on bytes per page
  PgFits fits;
  void *ctx;
} Pager;

static inline bool pg_is_cont(uint8_t c) { return (c & 0xC0) == 0x80; }
static inline bool pg_is_space(uint8_t c) { return c == ' ' || c == '\n'; }

// Skip spaces and newlines from `pos` (absolute).
int32_t pg_skip_ws(const Pager *p, int32_t pos);
// End (exclusive) of the page starting at `start`, or -1 if more text is needed.
int32_t pg_page_end(const Pager *p, int32_t start);
// Start of the page that ends at `pos`, or -1 if more text is needed.
int32_t pg_prev_start(const Pager *p, int32_t pos);

// Paragraph indent, applied when drawing and measuring (the book's bytes and
// positions are unchanged). Copies src[0..n) to out, inserting PG_INDENT after
// every newline and at the start when `para_start`. Always NUL-terminates; stops
// indenting (but keeps copying) if out would overflow. Returns bytes written.
#define PG_INDENT "\xC2\xA0\xC2\xA0\xC2\xA0"   // three no-break spaces
#define PG_INDENT_LEN 6
size_t pg_indent_copy(const char *src, size_t n, bool para_start, char *out, size_t cap);
