#include "paginate.h"
#include <string.h>

static inline uint8_t prv_byte(const Pager *p, int32_t abs) { return (uint8_t)p->data[abs - p->start]; }
static inline int32_t prv_end(const Pager *p) { return p->start + p->len; }

int32_t pg_skip_ws(const Pager *p, int32_t pos) {
  int32_t bend = prv_end(p);
  if (pos < p->start) return pos;
  while (pos < bend && pg_is_space(prv_byte(p, pos))) pos++;
  return pos;
}

int32_t pg_page_end(const Pager *p, int32_t start) {
  int32_t bend = prv_end(p);
  if (start < p->start || start > bend) return -1;
  bool eof = bend >= p->total;
  int32_t hi = start + p->max_page;
  if (hi > bend) hi = bend;
  if (hi == start) return eof ? start : -1;

  if (p->fits(start, hi, p->ctx)) {
    if (hi == bend && !eof) return -1;  // the page might continue past the window
    return hi;
  }
  int32_t lo = start, bad = hi;
  while (bad - lo > 1) {
    int32_t mid = lo + (bad - lo) / 2;
    while (mid > lo && pg_is_cont(prv_byte(p, mid))) mid--;
    if (mid == lo) {
      mid = lo + 1;
      while (mid < bad && pg_is_cont(prv_byte(p, mid))) mid++;
      if (mid >= bad) break;
    }
    if (p->fits(start, mid, p->ctx)) lo = mid; else bad = mid;
  }
  int32_t end = lo;
  if (end < bend && !pg_is_space(prv_byte(p, end))) {
    int32_t k = end;
    while (k > start && !pg_is_space(prv_byte(p, k - 1))) k--;
    if (k > start) end = k;  // don't split words
  }
  if (end <= start) {  // single huge word: force progress
    end = start + 1;
    while (end < bend && pg_is_cont(prv_byte(p, end))) end++;
  }
  return end;
}

int32_t pg_prev_start(const Pager *p, int32_t pos) {
  if (p->len == 0 || pos > prv_end(p) || pos <= p->start) return (pos == 0) ? 0 : -1;
  int32_t lo = pos - p->max_page;
  if (lo < p->start) {
    if (p->start > 0) return -1;
    lo = p->start;
  }
  int32_t good;
  if (p->fits(lo, pos, p->ctx)) {
    good = lo;
  } else {
    int32_t bad = lo;
    good = pos;
    while (good - bad > 1) {
      int32_t mid = bad + (good - bad) / 2;
      while (mid < good && pg_is_cont(prv_byte(p, mid))) mid++;
      if (mid >= good) break;
      if (p->fits(mid, pos, p->ctx)) good = mid; else bad = mid;
    }
  }
  int32_t s = good;
  if (s > p->start && !pg_is_space(prv_byte(p, s - 1))) {
    int32_t k = s;
    while (k < pos && !pg_is_space(prv_byte(p, k))) k++;
    if (k < pos) s = k;
  }
  s = pg_skip_ws(p, s);
  return s < pos ? s : good;
}

size_t pg_indent_copy(const char *src, size_t n, bool para_start, char *out, size_t cap) {
  if (cap == 0) return 0;
  size_t o = 0;
  bool room = true;
  if (para_start && n > 0) {
    if (PG_INDENT_LEN + n < cap) { memcpy(out + o, PG_INDENT, PG_INDENT_LEN); o += PG_INDENT_LEN; }
    else room = false;
  }
  for (size_t i = 0; i < n && o + 1 < cap; i++) {
    out[o++] = src[i];
    if (src[i] == '\n' && room && i + 1 < n) {
      if (o + PG_INDENT_LEN + (n - i - 1) < cap) { memcpy(out + o, PG_INDENT, PG_INDENT_LEN); o += PG_INDENT_LEN; }
      else room = false;  // keep the rest of the text rather than the indents
    }
  }
  out[o] = '\0';
  return o;
}
