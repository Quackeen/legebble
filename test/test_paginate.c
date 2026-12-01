// Host tests for src/c/paginate.c with a fake text measurer (fixed-width columns).
//   cc -std=c99 -Wall -Wextra -Werror -Isrc/c test/test_paginate.c src/c/paginate.c -o build/test_paginate && build/test_paginate
#include <assert.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include "paginate.h"

static const char *s_text;
static int32_t s_base;          // absolute offset of s_text[0]
static int s_cols = 20, s_rows = 6;
static int s_calls;

static int utf8_chars(const char *p, int n) {
  int c = 0;
  for (int i = 0; i < n; i++) if (!pg_is_cont((uint8_t)p[i])) c++;
  return c;
}

// Greedy word wrap: lines needed for bytes [s, e).
static bool fits(int32_t s, int32_t e, void *ctx) {
  (void)ctx;
  s_calls++;
  const char *p = s_text + (s - s_base);
  int n = (int)(e - s), lines = 1, col = 0, i = 0;
  while (i < n) {
    if (p[i] == '\n') { lines++; col = 0; i++; continue; }
    if (p[i] == ' ') { if (col > 0 && col < s_cols) col++; i++; continue; }
    int j = i;
    while (j < n && p[j] != ' ' && p[j] != '\n') j++;
    int w = utf8_chars(p + i, j - i);
    if (col > 0 && col + w > s_cols) { lines++; col = 0; }
    while (w > s_cols) { lines++; w -= s_cols; }  // a word longer than a line
    col += w;
    i = j;
  }
  return lines <= s_rows;
}

static Pager pager(const char *text, int32_t base, int32_t len, int32_t total) {
  s_text = text;
  s_base = base;
  return (Pager){ .data = text, .start = base, .len = len, .total = total, .max_page = 400, .fits = fits, .ctx = NULL };
}

static char *make_book(int words) {
  static const char *W[] = { "the", "night", "was", "quiet", "and", "caf\xC3\xA9", "lamps", "flickered", "over",
                             "na\xC3\xAFve", "travellers", "who", "walked", "home", "\xE2\x82\xAC" "5", "slowly" };
  size_t cap = (size_t)words * 16 + 64, n = 0;
  char *b = malloc(cap);
  unsigned s = 12345;
  for (int i = 0; i < words; i++) {
    s = s * 1103515245u + 12345u;
    const char *w = W[(s >> 8) % (sizeof(W) / sizeof(W[0]))];
    size_t l = strlen(w);
    memcpy(b + n, w, l);
    n += l;
    b[n++] = ((s >> 4) % 13 == 0) ? '\n' : ' ';
  }
  memcpy(b + n, "supercalifragilisticexpialidocious-and-then-some end.", 54);  // longer than a line
  return b;
}

static void test_forward_and_back(void) {
  char *book = make_book(3000);
  int32_t total = (int32_t)strlen(book);
  Pager p = pager(book, 0, total, total);
  int32_t starts[4000];
  int pages = 0;
  int32_t pos = 0;
  while (pos < total) {
    int32_t end = pg_page_end(&p, pos);
    assert(end > pos && end <= total);
    assert(fits(pos, end, NULL));
    assert(end == total || !pg_is_cont((uint8_t)book[end]));             // never splits a character
    if (end < total && !pg_is_space((uint8_t)book[end]) && !pg_is_space((uint8_t)book[end - 1])) {
      int32_t k = end;                                                   // a word was split: only allowed
      while (k > pos && !pg_is_space((uint8_t)book[k - 1])) k--;          // when it fills the whole page
      assert(k == pos);
    }
    starts[pages++] = pos;
    pos = pg_skip_ws(&p, end);
  }
  assert(pages > 50);
  // Backward from each page start lands on an earlier start whose page reaches it.
  for (int i = 1; i < pages; i++) {
    int32_t prev = pg_prev_start(&p, starts[i]);
    assert(prev >= 0 && prev < starts[i]);
    assert(fits(prev, starts[i], NULL));
    assert(!pg_is_cont((uint8_t)book[prev]));
  }
  assert(pg_prev_start(&p, 0) == 0);
  printf("paginate: %d pages forward/back ok\n", pages);
  free(book);
}

static void test_window_edges(void) {
  char *book = make_book(800);
  int32_t total = (int32_t)strlen(book);
  // A window in the middle of the book.
  int32_t ws = 1000, wl = 1500;
  Pager p = pager(book + ws, ws, wl, total);
  assert(pg_page_end(&p, ws - 10) == -1);                  // before the window
  assert(pg_page_end(&p, ws + wl + 1) == -1);              // after it
  assert(pg_page_end(&p, ws + wl - 5) == -1);              // page may continue past the window
  assert(pg_page_end(&p, ws + 100) > ws + 100);
  assert(pg_prev_start(&p, ws + 10) == -1);                // needs text before the window
  // End of book: the last page ends at the end.
  Pager q = pager(book, 0, total, total);
  int32_t pos = 0, end;
  while ((end = pg_page_end(&q, pos)) < total) pos = pg_skip_ws(&q, end);
  assert(end == total);
  assert(pg_page_end(&q, total) == total);
  printf("paginate: window edges ok\n");
  free(book);
}

static void test_indent(void) {
  char out[64];
  size_t n = pg_indent_copy("ab\ncd\n", 6, true, out, sizeof(out));
  assert(n == strlen(out));
  assert(strcmp(out, PG_INDENT "ab\n" PG_INDENT "cd\n") == 0);   // no indent after a final newline
  n = pg_indent_copy("ab\ncd", 5, false, out, sizeof(out));
  assert(strcmp(out, "ab\n" PG_INDENT "cd") == 0);
  // Not enough room for indents: the text is kept whole, without them.
  char small[8];
  pg_indent_copy("ab\ncd", 5, true, small, sizeof(small));
  assert(strcmp(small, "ab\ncd") == 0);
  pg_indent_copy("abcdefghijkl", 12, false, small, sizeof(small));
  assert(strlen(small) == 7);
  printf("paginate: indent ok\n");
}

int main(void) {
  test_forward_and_back();
  test_window_edges();
  test_indent();
  printf("paginate tests passed (%d measurements)\n", s_calls);
  return 0;
}
