#include "legebble.h"

// Reader: shows one page of text at a time from a RAM window of the book.
// Two buffers: one displayed, one receiving the next window from the phone.
// Once a window is loaded you can keep reading it with the phone disconnected.
//
// Page mode buttons:  DOWN/UP page, hold DOWN/UP = next/previous chapter,
//                     SELECT = menu, hold SELECT = bookmark, BACK = library.
// Speed reading:      SELECT pause/play, UP/DOWN faster/slower, BACK = pages.

#define MAX_PAGE_BYTES 1400
#define HISTORY 48
#define STATUS_H 18
#define NUM_FONTS 4
#define LONG_MS 500

typedef struct {
  char *data;      // TEXT_WINDOW + 1 bytes (+1 for a temporary NUL)
  int32_t start;   // absolute byte offset in book
  int32_t len;
} TextBuf;

typedef struct { int32_t off; uint16_t idx; } ChapEnt;

static const char *FONT_KEYS[NUM_FONTS] = { FONT_KEY_GOTHIC_14, FONT_KEY_GOTHIC_18, FONT_KEY_GOTHIC_24, FONT_KEY_GOTHIC_28 };
static const char *FONT_NAMES[NUM_FONTS] = { "Tiny", "Small", "Medium", "Large" };

static Window *s_window;
static Layer *s_layer;
static GRect s_text_rect;
static GFont s_font;
static int s_font_idx = 1;
static bool s_night;

static TextBuf s_buf[2];
static ChapEnt s_map[2][CHAPMAP_MAX];   // chapter starts known for each buffer
static uint8_t s_map_n[2];
static int s_chap_count;                // chapters in the book (0 = none known)
static int32_t TEXT_WINDOW = TEXT_WINDOW_SMALL;
static int s_active;

static int32_t s_id, s_total, s_pos, s_page_end = -1;
static char s_title[TITLE_LEN];
static int s_dir = 1;
static bool s_snap;        // snap s_pos to next word start once data arrives
static bool s_want_back;   // a "previous page" is waiting for data
static int s_pages_since_save;

static bool s_loading, s_failed;
static int32_t s_req_len;
static uint32_t s_req_chunks;   // bitmask of pieces received for the current window
static int s_req_retries;       // automatic re-requests of an incomplete window
static AppTimer *s_req_timer;

static int32_t s_hist[HISTORY];
static int s_hist_len;

// Reading speed, learned from how long pages stay on screen (bytes per minute).
static int32_t s_bpm = 1300;
static uint32_t s_page_ms;

// Speed reading (one word at a time)
static bool s_rsvp, s_rsvp_paused, s_rsvp_waiting;
static int32_t s_rsvp_pos, s_rsvp_end;
static int s_wpm = 300;
static char s_word[48];
static AppTimer *s_rsvp_timer;

// Backlight: kept on while reading, released after a few idle minutes.
static const char *LIGHT_NAMES[3] = { "Off (watch default)", "5 min after last press", "10 min after last press" };
static const uint32_t LIGHT_IDLE_MS[3] = { 0, 5 * 60 * 1000, 10 * 60 * 1000 };
static int s_light_mode = 1;
static bool s_light_on;
static AppTimer *s_light_timer;
static uint32_t s_light_last_ms;

static void prv_update_page(void);
static void prv_rsvp_after_load(void);

// ---------------------------------------------------------------- buffer helpers

static inline TextBuf *prv_act(void) { return &s_buf[s_active]; }
static inline int32_t prv_bend(void) { return prv_act()->start + prv_act()->len; }
static inline uint8_t prv_byte(int32_t abs) { return (uint8_t)prv_act()->data[abs - prv_act()->start]; }
static inline bool prv_is_cont(uint8_t c) { return (c & 0xC0) == 0x80; }
static inline bool prv_is_space(uint8_t c) { return c == ' ' || c == '\n'; }
static inline bool prv_in_buf(int32_t abs) { return abs >= prv_act()->start && abs < prv_bend(); }

static uint32_t prv_now_ms(void) {
  time_t s;
  uint16_t ms;
  time_ms(&s, &ms);
  return (uint32_t)s * 1000u + ms;
}

static void prv_light_idle(void *ctx) {
  s_light_timer = NULL;
  if (s_light_on) { light_enable(false); s_light_on = false; }  // back to the watch's own behavior
}

static void prv_light_release(void) {
  if (s_light_timer) { app_timer_cancel(s_light_timer); s_light_timer = NULL; }
  if (s_light_on) { light_enable(false); s_light_on = false; }
}

// Any reading activity: keep the light on and restart the idle countdown.
static void prv_light_activity(void) {
  if (!s_light_mode) { prv_light_release(); return; }
  uint32_t now = prv_now_ms();
  if (s_light_on && s_light_timer && now - s_light_last_ms < 15000) return;  // cheap during speed reading
  s_light_last_ms = now;
  if (!s_light_on) { light_enable(true); s_light_on = true; }
  if (s_light_timer) app_timer_reschedule(s_light_timer, LIGHT_IDLE_MS[s_light_mode]);
  else s_light_timer = app_timer_register(LIGHT_IDLE_MS[s_light_mode], prv_light_idle, NULL);
}

static GColor prv_fg(void) { return s_night ? GColorWhite : GColorBlack; }
static GColor prv_bg(void) { return s_night ? GColorBlack : GColorWhite; }

static bool prv_fits(int32_t s, int32_t e) {
  char *p = prv_act()->data + (s - prv_act()->start);
  int32_t n = e - s;
  char saved = p[n];
  p[n] = '\0';
  GSize sz = graphics_text_layout_get_content_size(
    p, s_font, GRect(0, 0, s_text_rect.size.w, 4000), GTextOverflowModeWordWrap, GTextAlignmentLeft);
  p[n] = saved;
  return sz.h <= s_text_rect.size.h;
}

static int32_t prv_skip_ws(int32_t pos) {
  int32_t bend = prv_bend();
  if (pos < prv_act()->start) return pos;
  while (pos < bend && prv_is_space(prv_byte(pos))) pos++;
  return pos;
}

// End offset (exclusive) of the page starting at `start`, or -1 if more data is needed.
static int32_t prv_page_fit(int32_t start) {
  TextBuf *b = prv_act();
  int32_t bend = prv_bend();
  if (start < b->start || start > bend) return -1;
  bool eof = bend >= s_total;
  int32_t hi = start + MAX_PAGE_BYTES;
  if (hi > bend) hi = bend;
  if (hi == start) return eof ? start : -1;

  if (prv_fits(start, hi)) {
    if (hi == bend && !eof) return -1;
    return hi;
  }
  int32_t lo = start, bad = hi;
  while (bad - lo > 1) {
    int32_t mid = lo + (bad - lo) / 2;
    while (mid > lo && prv_is_cont(prv_byte(mid))) mid--;
    if (mid == lo) {
      mid = lo + 1;
      while (mid < bad && prv_is_cont(prv_byte(mid))) mid++;
      if (mid >= bad) break;
    }
    if (prv_fits(start, mid)) lo = mid; else bad = mid;
  }
  int32_t end = lo;
  if (end < bend && !prv_is_space(prv_byte(end))) {
    int32_t k = end;
    while (k > start && !prv_is_space(prv_byte(k - 1))) k--;
    if (k > start) end = k;  // don't split words
  }
  if (end <= start) {  // single huge word: force progress
    end = start + 1;
    while (end < bend && prv_is_cont(prv_byte(end))) end++;
  }
  return end;
}

// Start of the page that ends at `pos`, or -1 if more data is needed.
static int32_t prv_prev_start(int32_t pos) {
  TextBuf *b = prv_act();
  if (b->len == 0 || pos > prv_bend() || pos <= b->start) return (pos == 0) ? 0 : -1;
  int32_t lo = pos - MAX_PAGE_BYTES;
  if (lo < b->start) {
    if (b->start > 0) return -1;
    lo = b->start;
  }
  int32_t good;
  if (prv_fits(lo, pos)) {
    good = lo;
  } else {
    int32_t bad = lo;
    good = pos;
    while (good - bad > 1) {
      int32_t mid = bad + (good - bad) / 2;
      while (mid < good && prv_is_cont(prv_byte(mid))) mid++;
      if (mid >= good) break;
      if (prv_fits(mid, pos)) good = mid; else bad = mid;
    }
  }
  int32_t s = good;
  if (s > b->start && !prv_is_space(prv_byte(s - 1))) {
    int32_t k = s;
    while (k < pos && !prv_is_space(prv_byte(k))) k++;
    if (k < pos) s = k;
  }
  s = prv_skip_ws(s);
  return s < pos ? s : good;
}

// ---------------------------------------------------------------- chapters

typedef struct {
  int idx;            // chapter index, -1 = before the first chapter
  int32_t start;      // start of this chapter (-1 unknown)
  int32_t next;       // start of the next chapter (-1 unknown / none)
  int32_t prev;       // start of the previous chapter (-1 unknown / none)
} ChapInfo;

static bool prv_chapter_at(int32_t pos, ChapInfo *ci) {
  int n = s_map_n[s_active];
  ChapEnt *m = s_map[s_active];
  if (!s_chap_count || !n) return false;
  int i = -1;
  for (int k = 0; k < n && m[k].off <= pos; k++) i = k;
  if (i < 0) {
    if (m[0].idx != 0) return false;  // map doesn't reach back far enough
    *ci = (ChapInfo){ .idx = -1, .start = 0, .next = m[0].off, .prev = -1 };
    return true;
  }
  ci->idx = m[i].idx;
  ci->start = m[i].off;
  ci->next = (i + 1 < n && m[i + 1].idx == m[i].idx + 1) ? m[i + 1].off : -1;
  ci->prev = (i > 0 && m[i - 1].idx + 1 == m[i].idx) ? m[i - 1].off : -1;
  return true;
}

// ---------------------------------------------------------------- loading

static void prv_req_timeout(void *ctx) {
  s_req_timer = NULL;
  s_loading = false;
  s_failed = true;
  if (s_layer) layer_mark_dirty(s_layer);
}

static void prv_request(int32_t start) {
  if (start < 0) start = 0;
  if (s_total > 0 && start > s_total) start = s_total;
  TextBuf *st = &s_buf[!s_active];
  st->start = start;
  st->len = 0;
  s_map_n[!s_active] = 0;
  s_req_len = TEXT_WINDOW;
  s_req_chunks = 0;
  s_loading = true;
  s_failed = false;
  comm_send(CMD_GET_TEXT, s_id, start, TEXT_WINDOW);
  if (s_req_timer) app_timer_cancel(s_req_timer);
  s_req_timer = app_timer_register(20000, prv_req_timeout, NULL);
}

void reader_on_message(int32_t cmd, DictionaryIterator *iter) {
  if (!s_window || dict_int(iter, MESSAGE_KEY_Id, -1) != s_id) return;
  TextBuf *st = &s_buf[!s_active];
  if (cmd == CMD_TEXT_BEGIN) {
    st->start = dict_int(iter, MESSAGE_KEY_Offset, 0);
    st->len = 0;
    s_map_n[!s_active] = 0;
    s_req_len = dict_int(iter, MESSAGE_KEY_Length, 0);
    if (s_req_len > TEXT_WINDOW) s_req_len = TEXT_WINDOW;
    s_req_chunks = 0;
    s_total = dict_int(iter, MESSAGE_KEY_Total, s_total);
    s_loading = true;
    if (s_req_timer) app_timer_reschedule(s_req_timer, 20000);
  } else if (cmd == CMD_CHAPMAP) {
    s_chap_count = dict_int(iter, MESSAGE_KEY_Count, 0);
    Tuple *t = dict_find(iter, MESSAGE_KEY_Data);
    int n = 0;
    if (t && t->type == TUPLE_BYTE_ARRAY) {
      const uint8_t *d = t->value->data;
      for (int i = 0; i + 6 <= t->length && n < CHAPMAP_MAX; i += 6, n++) {
        s_map[!s_active][n].off = (int32_t)(d[i] | (d[i + 1] << 8) | (d[i + 2] << 16) | ((uint32_t)d[i + 3] << 24));
        s_map[!s_active][n].idx = d[i + 4] | (d[i + 5] << 8);
      }
    }
    s_map_n[!s_active] = n;
  } else if (cmd == CMD_TEXT) {
    Tuple *t = dict_find(iter, MESSAGE_KEY_Data);
    if (!t || t->type != TUPLE_BYTE_ARRAY) return;
    int32_t rel = dict_int(iter, MESSAGE_KEY_Offset, 0) - st->start;
    if (rel < 0 || rel % TEXT_CHUNK != 0 || rel + t->length > TEXT_WINDOW) return;
    memcpy(st->data + rel, t->value->data, t->length);
    s_req_chunks |= 1u << (rel / TEXT_CHUNK);  // duplicates can't fake completeness
    if (s_req_timer) app_timer_reschedule(s_req_timer, 20000);
  } else if (cmd == CMD_TEXT_END) {
    if (s_req_timer) { app_timer_cancel(s_req_timer); s_req_timer = NULL; }
    s_loading = false;
    int pieces = (s_req_len + TEXT_CHUNK - 1) / TEXT_CHUNK;
    uint32_t want = pieces >= 32 ? 0xFFFFFFFFu : ((1u << pieces) - 1);
    if ((s_req_chunks & want) != want) {
      if (s_req_retries++ < 2) { prv_request(st->start); return; }  // a piece got lost: ask again
      s_failed = true;
      layer_mark_dirty(s_layer);
      return;
    }
    s_req_retries = 0;
    st->len = s_req_len;
    st->data[st->len] = '\0';
    s_active = !s_active;
    s_failed = false;
    if (s_rsvp) { prv_rsvp_after_load(); return; }
    if (s_want_back) {
      s_want_back = false;
      int32_t p = prv_prev_start(s_pos);
      if (p >= 0) s_pos = p;
    }
    prv_update_page();
  } else if (cmd == CMD_TEXT_ERROR) {
    if (s_req_timer) { app_timer_cancel(s_req_timer); s_req_timer = NULL; }
    s_loading = false;
    s_failed = true;
    layer_mark_dirty(s_layer);
  }
}

static void prv_update_page(void) {
  if (s_total > 0 && s_pos > s_total) s_pos = s_total;
  if (s_pos < 0) s_pos = 0;
  TextBuf *b = prv_act();
  if (s_snap && b->len && s_pos > b->start && s_pos < prv_bend()) {
    while (s_pos < prv_bend() && !prv_is_space(prv_byte(s_pos - 1))) s_pos++;
    s_pos = prv_skip_ws(s_pos);
    s_snap = false;
  }
  s_page_end = prv_page_fit(s_pos);
  if (!s_loading) {
    if (s_page_end < 0) {
      if (!s_failed) prv_request(s_pos - TEXT_WINDOW / 4);
    } else if (s_dir >= 0 && prv_bend() < s_total && prv_bend() - s_page_end < TEXT_WINDOW / 3) {
      prv_request(s_pos - TEXT_WINDOW / 4);
    } else if (s_dir < 0 && b->start > 0 && s_pos - b->start < MAX_PAGE_BYTES * 2) {
      prv_request(s_pos - (TEXT_WINDOW * 3) / 4);
    }
  }
  layer_mark_dirty(s_layer);
}

// ---------------------------------------------------------------- saving

static void prv_save(bool tell_phone) {
  library_save_pos(s_id, s_pos);
  Book *b = library_find(s_id);
  if (tell_phone) comm_send_ex(CMD_SAVE_POS, s_id, s_pos, 0, b ? b->pos_time : (uint32_t)time(NULL), NULL);
  s_pages_since_save = 0;
}

// ---------------------------------------------------------------- speed reading

static void prv_rsvp_tick(void *ctx);

static void prv_rsvp_schedule(uint32_t ms) {
  if (s_rsvp_timer) app_timer_cancel(s_rsvp_timer);
  s_rsvp_timer = app_timer_register(ms, prv_rsvp_tick, NULL);
}

// Load the word starting at s_rsvp_pos into s_word. Returns false if data is needed.
static bool prv_rsvp_load_word(void) {
  if (!prv_in_buf(s_rsvp_pos)) return false;
  int32_t bend = prv_bend();
  int32_t j = s_rsvp_pos;
  int n = 0;
  const int max = (int)sizeof(s_word) - 1;
  while (j < bend && !prv_is_space(prv_byte(j)) && n < max) s_word[n++] = prv_byte(j++);
  if (n == max) {
    // Overlong "word" (a URL, say): cut at a character boundary and skip the rest.
    while (n > 0 && prv_is_cont((uint8_t)s_word[n - 1])) n--;
    if (n > 0 && (uint8_t)s_word[n - 1] >= 0xC0) n--;
    while (j < bend && !prv_is_space(prv_byte(j))) j++;
  }
  if (j == bend && bend < s_total) return false;  // word may continue in the next window
  s_word[n] = '\0';
  s_rsvp_end = j;
  return true;
}

static uint32_t prv_rsvp_delay(void) {
  uint32_t d = 60000u / (uint32_t)s_wpm;
  size_t n = strlen(s_word);
  char last = n ? s_word[n - 1] : 0;
  if (last == '"' || last == '\'' || last == ')') last = n > 1 ? s_word[n - 2] : 0;
  if (last == '.' || last == '!' || last == '?') d = d * 22 / 10;
  else if (last == ',' || last == ';' || last == ':') d = d * 15 / 10;
  if (n > 9) d = d * 13 / 10;
  if (s_rsvp_end < prv_bend() && prv_byte(s_rsvp_end) == '\n') d = d * 18 / 10;  // end of paragraph
  return d;
}

static void prv_rsvp_need_data(void) {
  s_rsvp_waiting = true;
  if (!s_loading) prv_request(s_rsvp_pos - TEXT_WINDOW / 4);
}

static void prv_rsvp_show_current(void) {
  if (!prv_rsvp_load_word()) { prv_rsvp_need_data(); layer_mark_dirty(s_layer); return; }
  s_rsvp_waiting = false;
  s_pos = s_rsvp_pos;
  layer_mark_dirty(s_layer);
  if (!s_rsvp_paused) prv_rsvp_schedule(prv_rsvp_delay());
  // Prefetch ahead
  if (!s_loading && prv_bend() < s_total && prv_bend() - s_rsvp_pos < TEXT_WINDOW / 3) prv_request(s_rsvp_pos - TEXT_WINDOW / 4);
}

static void prv_rsvp_tick(void *ctx) {
  s_rsvp_timer = NULL;
  if (!s_rsvp || s_rsvp_paused) return;
  prv_light_activity();  // playing counts as reading
  int32_t next = prv_skip_ws(s_rsvp_end);
  if (next >= s_total) { s_rsvp_paused = true; vibes_short_pulse(); layer_mark_dirty(s_layer); return; }
  s_rsvp_pos = next;
  if (!prv_in_buf(s_rsvp_pos)) { prv_rsvp_need_data(); layer_mark_dirty(s_layer); return; }
  if (++s_pages_since_save >= 200) prv_save(true);
  prv_rsvp_show_current();
}

static void prv_rsvp_after_load(void) {
  if (s_rsvp_waiting) prv_rsvp_show_current();
}

static void prv_rsvp_start(void) {
  if (s_page_end < 0) return;
  s_rsvp = true;
  s_rsvp_paused = false;
  s_rsvp_pos = prv_skip_ws(s_pos);
  s_pages_since_save = 0;
  if (prv_rsvp_load_word()) {
    layer_mark_dirty(s_layer);
    prv_rsvp_schedule(800);  // a moment to focus before it starts
  } else {
    prv_rsvp_need_data();
  }
}

static void prv_rsvp_stop(void) {
  if (s_rsvp_timer) { app_timer_cancel(s_rsvp_timer); s_rsvp_timer = NULL; }
  s_rsvp = false;
  s_pos = s_rsvp_pos;
  s_hist_len = 0;
  s_dir = 1;
  persist_write_int(PKEY_WPM, s_wpm);
  prv_save(true);
  prv_update_page();
}

// ---------------------------------------------------------------- drawing

static void prv_status_bar(GContext *ctx, GRect bounds, int32_t shown) {
  int16_t y = bounds.size.h - STATUS_H;
  graphics_context_set_stroke_color(ctx, prv_fg());
  graphics_draw_line(ctx, GPoint(4, y), GPoint(bounds.size.w - 5, y));
  GFont small = fonts_get_system_font(FONT_KEY_GOTHIC_14);
  char clock[8];
  clock_copy_time_string(clock, sizeof(clock));
  char pct[12];
  snprintf(pct, sizeof(pct), "%d%%%s", s_total ? (int)((int64_t)shown * 100 / s_total) : 0, s_loading ? "*" : "");
  GRect r = GRect(4, y, bounds.size.w - 8, STATUS_H);
  graphics_draw_text(ctx, clock, small, r, GTextOverflowModeFill, GTextAlignmentLeft, NULL);
  graphics_draw_text(ctx, pct, small, r, GTextOverflowModeFill, GTextAlignmentRight, NULL);

  // Middle: chapter + minutes left in it (or wpm in speed reading); compact on narrow screens.
  char mid[32];
  const char *center = s_title;
  bool narrow = bounds.size.w < 160;
  ChapInfo ci;
  if (s_rsvp) {
    if (s_rsvp_paused) snprintf(mid, sizeof(mid), narrow ? "paused" : "paused - %d wpm", s_wpm);
    else snprintf(mid, sizeof(mid), "%d wpm", s_wpm);
    center = mid;
  } else if (prv_chapter_at(s_pos, &ci)) {
    int32_t end = ci.next >= 0 ? ci.next : (ci.idx == s_chap_count - 1 ? s_total : -1);
    int32_t from = s_page_end >= 0 ? s_page_end : s_pos;
    const char *ch = narrow ? "" : "Ch ";
    const char *sep = narrow ? " " : " - ";
    if (ci.idx < 0) {
      snprintf(mid, sizeof(mid), narrow ? "Intro" : "Before Ch 1");
    } else if (end > 0 && s_bpm > 0) {
      int mins = (int)((end - from) / s_bpm);
      if (mins < 1) snprintf(mid, sizeof(mid), "%s%d/%d%s<1m", ch, ci.idx + 1, s_chap_count, sep);
      else if (mins < 100) snprintf(mid, sizeof(mid), "%s%d/%d%s%dm", ch, ci.idx + 1, s_chap_count, sep, mins);
      else snprintf(mid, sizeof(mid), "%s%d/%d%s%dh", ch, ci.idx + 1, s_chap_count, sep, mins / 60);
    } else {
      snprintf(mid, sizeof(mid), "%s%d/%d", ch, ci.idx + 1, s_chap_count);
    }
    center = mid;
  }
  int16_t side = narrow ? 33 : 40;
  graphics_draw_text(ctx, center, small, GRect(side, y, bounds.size.w - 2 * side, STATUS_H),
                     GTextOverflowModeTrailingEllipsis, GTextAlignmentCenter, NULL);
}

static void prv_draw(Layer *layer, GContext *ctx) {
  GRect bounds = layer_get_bounds(layer);
  graphics_context_set_fill_color(ctx, prv_bg());
  graphics_fill_rect(ctx, bounds, 0, GCornerNone);
  graphics_context_set_text_color(ctx, prv_fg());

  if (s_rsvp) {
    int16_t cy = (bounds.size.h - STATUS_H) / 2;
    graphics_context_set_stroke_color(ctx, prv_fg());
    graphics_draw_line(ctx, GPoint(bounds.size.w / 2, cy - 28), GPoint(bounds.size.w / 2, cy - 22));
    graphics_draw_line(ctx, GPoint(bounds.size.w / 2, cy + 22), GPoint(bounds.size.w / 2, cy + 28));
    const char *w = s_rsvp_waiting ? "..." : s_word;
    graphics_draw_text(ctx, w, fonts_get_system_font(FONT_KEY_GOTHIC_28_BOLD),
                       GRect(2, cy - 20, bounds.size.w - 4, 40), GTextOverflowModeFill, GTextAlignmentCenter, NULL);
    prv_status_bar(ctx, bounds, s_rsvp_pos);
    return;
  }

  if (s_page_end >= 0) {
    char *p = prv_act()->data + (s_pos - prv_act()->start);
    int32_t n = s_page_end - s_pos;
    char saved = p[n];
    p[n] = '\0';
    graphics_draw_text(ctx, p, s_font, s_text_rect, GTextOverflowModeWordWrap, GTextAlignmentLeft, NULL);
    p[n] = saved;
  } else {
    const char *msg = s_failed ? "Can't load text.\nIs the phone nearby?\n\nSELECT to retry"
                               : "Loading...";
    graphics_draw_text(ctx, msg, fonts_get_system_font(FONT_KEY_GOTHIC_24_BOLD),
                       GRect(8, bounds.size.h / 2 - 50, bounds.size.w - 16, 100),
                       GTextOverflowModeWordWrap, GTextAlignmentCenter, NULL);
  }
  prv_status_bar(ctx, bounds, s_page_end >= 0 ? s_page_end : s_pos);
}

// ---------------------------------------------------------------- navigation

static void prv_learn_speed(void) {
  uint32_t now = prv_now_ms();
  if (s_page_ms && s_page_end > s_pos) {
    uint32_t dt = now - s_page_ms;
    int32_t bytes = s_page_end - s_pos;
    if (dt > 2500 && dt < 180000 && bytes > 100) {
      int32_t rate = (int32_t)((int64_t)bytes * 60000 / dt);
      s_bpm = (s_bpm * 9 + rate) / 10;
      if (s_bpm < 300) s_bpm = 300;
      if (s_bpm > 8000) s_bpm = 8000;
    }
  }
  s_page_ms = now;
}

static void prv_next(void) {
  s_dir = 1;
  if (s_page_end < 0) return;
  if (s_page_end >= s_total) { vibes_short_pulse(); return; }
  prv_learn_speed();
  if (s_hist_len == HISTORY) {
    memmove(&s_hist[0], &s_hist[1], sizeof(int32_t) * (HISTORY - 1));
    s_hist_len--;
  }
  s_hist[s_hist_len++] = s_pos;
  s_pos = prv_skip_ws(s_page_end);
  prv_update_page();
  if (++s_pages_since_save >= 5) prv_save(s_pages_since_save >= 5);
}

static void prv_prev(void) {
  s_dir = -1;
  s_page_ms = 0;  // going back isn't reading time
  if (s_hist_len > 0) {
    s_pos = s_hist[--s_hist_len];
    prv_update_page();
    return;
  }
  if (s_pos <= 0) { vibes_short_pulse(); return; }
  int32_t p = prv_prev_start(s_pos);
  if (p < 0) {
    s_want_back = true;
    if (!s_loading) prv_request(s_pos - (TEXT_WINDOW * 3) / 4);
    layer_mark_dirty(s_layer);
    return;
  }
  s_pos = p;
  prv_update_page();
}

static void prv_jump_to(int32_t pos, bool snap) {
  s_hist_len = 0;
  s_dir = 1;
  s_pos = pos;
  s_snap = snap && pos > 0;
  s_page_ms = 0;
  prv_update_page();
  prv_save(true);
}

void reader_jump(int32_t pos) {
  if (!s_window) return;
  if (s_rsvp) { s_rsvp_pos = pos; prv_rsvp_show_current(); return; }
  prv_jump_to(pos, false);
}

static void prv_next_chapter(void) {
  ChapInfo ci;
  if (!prv_chapter_at(s_pos, &ci)) { toast_show(TOAST_FAIL, "No chapters", "None found in this book"); return; }
  if (ci.next < 0) { vibes_short_pulse(); return; }
  vibes_short_pulse();
  prv_jump_to(ci.next, false);
}

static void prv_prev_chapter(void) {
  ChapInfo ci;
  if (!prv_chapter_at(s_pos, &ci)) { toast_show(TOAST_FAIL, "No chapters", "None found in this book"); return; }
  int32_t target;
  if (s_pos > ci.start + 200 || ci.prev < 0) target = ci.start;  // first back to this chapter's start
  else target = ci.prev;
  vibes_short_pulse();
  prv_jump_to(target < 0 ? 0 : target, false);
}

static void prv_add_bookmark(void) {
  if (s_page_end < 0) return;
  // Label: the first words on the page.
  char label[30];
  int n = 0;
  int32_t p = prv_skip_ws(s_pos);
  while (p < s_page_end && n < (int)sizeof(label) - 1) {
    uint8_t c = prv_byte(p++);
    label[n++] = c == '\n' ? ' ' : (char)c;
  }
  while (n > 0 && prv_is_cont((uint8_t)label[n - 1])) n--;  // don't cut a character in half
  if (n > 0 && (uint8_t)label[n - 1] >= 0xC0) n--;
  if (n == (int)sizeof(label) - 1) {
    int k = n;
    while (k > 10 && label[k - 1] != ' ') k--;
    if (k > 10) n = k - 1;
  }
  label[n] = '\0';
  comm_send_ex(CMD_ADD_BM, s_id, s_pos, 0, (uint32_t)time(NULL), label);
  toast_show(TOAST_OK, "Bookmarked", label);
}

static void prv_set_font(int idx) {
  s_font_idx = ((idx % NUM_FONTS) + NUM_FONTS) % NUM_FONTS;
  s_font = fonts_get_system_font(FONT_KEYS[s_font_idx]);
  persist_write_int(PKEY_FONT2, s_font_idx);
  s_hist_len = 0;  // page boundaries changed
}

// ---------------------------------------------------------------- reader menu

static Window *s_menu_window;
static MenuLayer *s_menu_layer;

enum { RM_CHAPTERS, RM_BOOKMARKS, RM_FONT, RM_NIGHT, RM_LIGHT, RM_RSVP, RM_FWD, RM_BACK, RM_START, RM_COUNT };

static uint16_t prv_rm_rows(MenuLayer *m, uint16_t s, void *ctx) { return RM_COUNT; }

static void prv_rm_draw(GContext *ctx, const Layer *cell, MenuIndex *idx, void *data) {
  char sub[32];
  switch (idx->row) {
    case RM_CHAPTERS:
      if (s_chap_count) snprintf(sub, sizeof(sub), "%d in this book", s_chap_count);
      else snprintf(sub, sizeof(sub), "Hold UP/DOWN to skip");
      menu_cell_basic_draw(ctx, cell, "Chapters", sub, NULL);
      break;
    case RM_BOOKMARKS: menu_cell_basic_draw(ctx, cell, "Bookmarks", "Hold SELECT to add", NULL); break;
    case RM_FONT: menu_cell_basic_draw(ctx, cell, "Text size", FONT_NAMES[s_font_idx], NULL); break;
    case RM_NIGHT: menu_cell_basic_draw(ctx, cell, "Night mode", s_night ? "On" : "Off", NULL); break;
    case RM_LIGHT: menu_cell_basic_draw(ctx, cell, "Keep light on", LIGHT_NAMES[s_light_mode], NULL); break;
    case RM_RSVP:
      snprintf(sub, sizeof(sub), "One word at a time, %d wpm", s_wpm);
      menu_cell_basic_draw(ctx, cell, "Speed reading", sub, NULL);
      break;
    case RM_FWD: menu_cell_basic_draw(ctx, cell, "Skip ahead", "+5% of book", NULL); break;
    case RM_BACK: menu_cell_basic_draw(ctx, cell, "Skip back", "-5% of book", NULL); break;
    case RM_START: menu_cell_basic_draw(ctx, cell, "Go to start", NULL, NULL); break;
  }
}

static void prv_rm_select(MenuLayer *m, MenuIndex *idx, void *ctx) {
  int32_t step = s_total / 20;
  switch (idx->row) {
    case RM_CHAPTERS:
      window_stack_remove(s_menu_window, false);
      nav_open_toc(s_id, s_pos, s_total);
      return;
    case RM_BOOKMARKS:
      window_stack_remove(s_menu_window, false);
      nav_open_bookmarks(s_id, s_total);
      return;
    case RM_FONT:
      prv_set_font(s_font_idx + 1);
      menu_layer_reload_data(m);
      prv_update_page();
      return;  // stay in menu so you can keep cycling
    case RM_NIGHT:
      s_night = !s_night;
      persist_write_bool(PKEY_NIGHT, s_night);
      menu_layer_reload_data(m);
      layer_mark_dirty(s_layer);
      return;
    case RM_LIGHT:
      s_light_mode = (s_light_mode + 1) % 3;  // 5 min -> 10 min -> off
      persist_write_int(PKEY_LIGHT, s_light_mode);
      prv_light_release();
      prv_light_activity();
      menu_layer_reload_data(m);
      return;
    case RM_RSVP:
      window_stack_remove(s_menu_window, true);
      prv_rsvp_start();
      return;
    case RM_FWD: prv_jump_to(MIN(s_total > 0 ? s_total - 1 : 0, s_pos + step), true); break;
    case RM_BACK: prv_jump_to(MAX(0, s_pos - step), true); break;
    case RM_START: prv_jump_to(0, false); break;
  }
  window_stack_remove(s_menu_window, true);
}

static void prv_rm_load(Window *w) {
  Layer *root = window_get_root_layer(w);
  s_menu_layer = menu_layer_create(layer_get_bounds(root));
  menu_layer_set_callbacks(s_menu_layer, NULL, (MenuLayerCallbacks){
    .get_num_rows = prv_rm_rows, .draw_row = prv_rm_draw, .select_click = prv_rm_select });
#ifdef PBL_COLOR
  menu_layer_set_highlight_colors(s_menu_layer, GColorBlack, GColorWhite);
#endif
  menu_layer_set_click_config_onto_window(s_menu_layer, w);
  layer_add_child(root, menu_layer_get_layer(s_menu_layer));
}

static void prv_rm_unload(Window *w) {
  menu_layer_destroy(s_menu_layer);
  window_destroy(s_menu_window);
  s_menu_window = NULL;
}

static void prv_open_menu(void) {
  s_menu_window = window_create();
  window_set_window_handlers(s_menu_window, (WindowHandlers){ .load = prv_rm_load, .unload = prv_rm_unload });
  window_stack_push(s_menu_window, true);
}

// ---------------------------------------------------------------- buttons

static void prv_down(ClickRecognizerRef r, void *ctx) {
  prv_light_activity();
  if (s_rsvp) { s_wpm = s_wpm > 100 ? s_wpm - 25 : 100; layer_mark_dirty(s_layer); return; }
  prv_next();
}

static void prv_up(ClickRecognizerRef r, void *ctx) {
  prv_light_activity();
  if (s_rsvp) { s_wpm = s_wpm < 900 ? s_wpm + 25 : 900; layer_mark_dirty(s_layer); return; }
  prv_prev();
}

static void prv_select(ClickRecognizerRef r, void *ctx) {
  prv_light_activity();
  if (s_rsvp) {
    s_rsvp_paused = !s_rsvp_paused;
    if (!s_rsvp_paused) prv_rsvp_schedule(400);
    else if (s_rsvp_timer) { app_timer_cancel(s_rsvp_timer); s_rsvp_timer = NULL; }
    layer_mark_dirty(s_layer);
    return;
  }
  if (s_page_end < 0 && s_failed) {
    s_failed = false;
    s_req_retries = 0;
    prv_update_page();
    return;
  }
  prv_open_menu();
}

static void prv_back(ClickRecognizerRef r, void *ctx) {
  if (s_rsvp) { prv_rsvp_stop(); return; }
  window_stack_remove(s_window, true);
}

static void prv_long_down(ClickRecognizerRef r, void *ctx) { prv_light_activity(); if (!s_rsvp) prv_next_chapter(); }
static void prv_long_up(ClickRecognizerRef r, void *ctx) { prv_light_activity(); if (!s_rsvp) prv_prev_chapter(); }
static void prv_long_select(ClickRecognizerRef r, void *ctx) { prv_light_activity(); if (!s_rsvp) prv_add_bookmark(); }

static void prv_click_config(void *ctx) {
  window_single_click_subscribe(BUTTON_ID_DOWN, prv_down);
  window_single_click_subscribe(BUTTON_ID_UP, prv_up);
  window_single_click_subscribe(BUTTON_ID_SELECT, prv_select);
  window_single_click_subscribe(BUTTON_ID_BACK, prv_back);
  window_long_click_subscribe(BUTTON_ID_DOWN, LONG_MS, prv_long_down, NULL);
  window_long_click_subscribe(BUTTON_ID_UP, LONG_MS, prv_long_up, NULL);
  window_long_click_subscribe(BUTTON_ID_SELECT, LONG_MS, prv_long_select, NULL);
}

// ---------------------------------------------------------------- window

static void prv_tick(struct tm *t, TimeUnits u) {
  if (s_layer) layer_mark_dirty(s_layer);
}

static void prv_load(Window *w) {
  Layer *root = window_get_root_layer(w);
  GRect b = layer_get_bounds(root);
  int16_t margin = b.size.w > 160 ? 7 : 4;
  s_text_rect = GRect(margin, 0, b.size.w - 2 * margin, b.size.h - STATUS_H - 2);
  s_layer = layer_create(b);
  layer_set_update_proc(s_layer, prv_draw);
  layer_add_child(root, s_layer);
  tick_timer_service_subscribe(MINUTE_UNIT, prv_tick);
  prv_update_page();
}

// Coming back from the menu, chapter list etc. counts as activity.
static void prv_appear(Window *w) { prv_light_activity(); }

static void prv_unload(Window *w) {
  prv_light_release();
  if (s_rsvp_timer) { app_timer_cancel(s_rsvp_timer); s_rsvp_timer = NULL; }
  if (s_rsvp) { s_rsvp = false; s_pos = s_rsvp_pos; persist_write_int(PKEY_WPM, s_wpm); }
  prv_save(true);
  persist_write_int(PKEY_SPEED, s_bpm);
  tick_timer_service_unsubscribe();
  if (s_req_timer) { app_timer_cancel(s_req_timer); s_req_timer = NULL; }
  layer_destroy(s_layer);
  s_layer = NULL;
  for (int i = 0; i < 2; i++) { free(s_buf[i].data); s_buf[i].data = NULL; }
  window_destroy(s_window);
  s_window = NULL;
}

void reader_open(const Book *book) {
  if (s_window) return;
  TEXT_WINDOW = heap_bytes_free() > 4 * TEXT_WINDOW_LARGE + 16384 ? TEXT_WINDOW_LARGE : TEXT_WINDOW_SMALL;
  for (int i = 0; i < 2; i++) {
    s_buf[i].data = malloc(TEXT_WINDOW + 1);
    if (s_buf[i].data) memset(s_buf[i].data, 0, TEXT_WINDOW + 1);  // never show a previous book's text
    s_buf[i].start = 0;
    s_buf[i].len = 0;
    s_map_n[i] = 0;
  }
  if (!s_buf[0].data || !s_buf[1].data) {
    free(s_buf[0].data); free(s_buf[1].data);
    s_buf[0].data = s_buf[1].data = NULL;
    ui_set_status("Out of memory");
    return;
  }
  s_active = 0;
  s_id = book->id;
  s_total = book->total;
  s_pos = book->pos;
  strncpy(s_title, book->title, TITLE_LEN - 1);
  s_title[TITLE_LEN - 1] = '\0';
  s_hist_len = 0;
  s_dir = 1;
  s_snap = false;
  s_want_back = false;
  s_loading = false;
  s_failed = false;
  s_req_retries = 0;
  s_page_end = -1;
  s_pages_since_save = 0;
  s_chap_count = 0;
  s_page_ms = 0;
  s_rsvp = false;

  if (persist_exists(PKEY_FONT2)) s_font_idx = persist_read_int(PKEY_FONT2);
  else if (persist_exists(PKEY_FONT)) s_font_idx = persist_read_int(PKEY_FONT) + 1;  // v1 had no Tiny
  else s_font_idx = 1;
  s_font_idx = ((s_font_idx % NUM_FONTS) + NUM_FONTS) % NUM_FONTS;
  s_font = fonts_get_system_font(FONT_KEYS[s_font_idx]);
  s_night = persist_exists(PKEY_NIGHT) && persist_read_bool(PKEY_NIGHT);
  if (persist_exists(PKEY_SPEED)) s_bpm = persist_read_int(PKEY_SPEED);
  if (s_bpm < 300 || s_bpm > 8000) s_bpm = 1300;
  if (persist_exists(PKEY_WPM)) s_wpm = persist_read_int(PKEY_WPM);
  if (s_wpm < 100 || s_wpm > 900) s_wpm = 300;
  s_light_mode = persist_exists(PKEY_LIGHT) ? persist_read_int(PKEY_LIGHT) : 1;
  if (s_light_mode < 0 || s_light_mode > 2) s_light_mode = 1;
  s_light_on = false;

  s_window = window_create();
  window_set_click_config_provider(s_window, prv_click_config);
  window_set_window_handlers(s_window, (WindowHandlers){ .load = prv_load, .appear = prv_appear, .unload = prv_unload });
  window_stack_push(s_window, true);
}
