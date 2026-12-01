#include "reader_internal.h"

// Reader: shows one page of text at a time from a RAM window of the book.
// Two buffers: one displayed, one receiving the next window from the phone.
// Once a window is loaded you can keep reading it with the phone disconnected.
//
// Page mode buttons:  DOWN/UP page, hold DOWN/UP = next/previous chapter,
//                     SELECT = menu (reader_menu.c), hold SELECT = bookmark, BACK = library.
// Speed reading (rsvp.c): SELECT pause/play, UP/DOWN faster/slower, BACK = pages.

#define HISTORY 48
#define LONG_MS 500
#define SCRATCH_CAP (2 * MAX_PAGE_BYTES + 16)
#define REQ_TIMEOUT_MS 20000

Reader g_rd;

const char *const FONT_NAMES[NUM_FONTS] = { "Tiny", "Small", "Medium", "Large" };
static const char *const FONT_KEYS[NUM_FONTS] = { FONT_KEY_GOTHIC_14, FONT_KEY_GOTHIC_18, FONT_KEY_GOTHIC_24, FONT_KEY_GOTHIC_28 };
const char *const THEME_NAMES[3] = { "Day", "Night", "Paper" };
const char *const LIGHT_NAMES[LIGHT_MODES] = { "Off (watch default)", "On each page turn", "5 min after last press", "10 min after last press" };
static const uint32_t LIGHT_IDLE_MS[LIGHT_MODES] = { 0, 0, 5 * 60 * 1000, 10 * 60 * 1000 };

static int s_dir = 1;
static bool s_snap;        // snap pos to next word start once data arrives
static bool s_want_back;   // a "previous page" is waiting for data
static int s_pages_since_save;

static int32_t s_req_len;
static uint32_t s_req_chunks;   // bitmask of pieces received for the current window
static int s_req_retries;       // automatic re-requests of an incomplete window
static AppTimer *s_req_timer;

static int32_t s_hist[HISTORY];
static int s_hist_len;

static uint32_t s_page_ms;      // when the current page appeared (reading speed)

static bool s_light_on;         // we're holding the backlight on
static AppTimer *s_light_timer;
static uint32_t s_light_last_ms;

// ---------------------------------------------------------------- buffer helpers

TextBuf *rd_act(void) { return &g_rd.buf[g_rd.active]; }
int32_t rd_bend(void) { return rd_act()->start + rd_act()->len; }
uint8_t rd_byte(int32_t abs) { return (uint8_t)rd_act()->data[abs - rd_act()->start]; }
bool rd_in_buf(int32_t abs) { return abs >= rd_act()->start && abs < rd_bend(); }

static uint32_t prv_now_ms(void) {
  time_t s;
  uint16_t ms;
  time_ms(&s, &ms);
  return (uint32_t)s * 1000u + ms;
}

// Page text [s, e) as drawn: copied to the scratch buffer, with paragraph indents.
static const char *prv_page_text(int32_t s, int32_t e) {
  TextBuf *b = rd_act();
  const char *p = b->data + (s - b->start);
  size_t n = (size_t)(e - s);
  if (g_rd.indent) {
    bool para = s == 0 || (s > b->start && b->data[s - 1 - b->start] == '\n');
    pg_indent_copy(p, n, para, g_rd.scratch, SCRATCH_CAP);
  } else {
    if (n > SCRATCH_CAP - 1) n = SCRATCH_CAP - 1;
    memcpy(g_rd.scratch, p, n);
    g_rd.scratch[n] = '\0';
  }
  return g_rd.scratch;
}

static bool prv_fits(int32_t s, int32_t e, void *ctx) {
  GSize sz = graphics_text_layout_get_content_size(
    prv_page_text(s, e), g_rd.font, GRect(0, 0, g_rd.text_rect.size.w, 4000), GTextOverflowModeWordWrap, GTextAlignmentLeft);
  return sz.h <= g_rd.text_rect.size.h;
}

static Pager prv_pager(void) {
  TextBuf *b = rd_act();
  return (Pager){ .data = b->data, .start = b->start, .len = b->len, .total = g_rd.total,
                  .max_page = MAX_PAGE_BYTES, .fits = prv_fits, .ctx = NULL };
}

int32_t rd_skip_ws(int32_t pos) {
  Pager p = prv_pager();
  return pg_skip_ws(&p, pos);
}

// ---------------------------------------------------------------- backlight

static void prv_light_idle(void *ctx) {
  s_light_timer = NULL;
  if (s_light_on) { light_enable(false); s_light_on = false; }  // back to the watch's own behavior
}

static void prv_light_release(void) {
  if (s_light_timer) { app_timer_cancel(s_light_timer); s_light_timer = NULL; }
  if (s_light_on) { light_enable(false); s_light_on = false; }
}

// Any reading activity: light up (briefly, or held until a few idle minutes pass).
void rd_light_activity(void) {
  uint32_t now = prv_now_ms();
  switch (g_rd.light_mode) {
    case LIGHT_OFF:
      prv_light_release();
      return;
    case LIGHT_TURN:
      prv_light_release();
      if (now - s_light_last_ms < 1500) return;  // cheap during speed reading
      s_light_last_ms = now;
      light_enable_interaction();
      return;
    default:
      if (s_light_on && s_light_timer && now - s_light_last_ms < 15000) return;
      s_light_last_ms = now;
      if (!s_light_on) { light_enable(true); s_light_on = true; }
      if (s_light_timer) app_timer_reschedule(s_light_timer, LIGHT_IDLE_MS[g_rd.light_mode]);
      else s_light_timer = app_timer_register(LIGHT_IDLE_MS[g_rd.light_mode], prv_light_idle, NULL);
  }
}

// The mode changed: start over with the new behavior.
void rd_light_apply(void) {
  prv_light_release();
  s_light_last_ms = 0;
  rd_light_activity();
}

// ---------------------------------------------------------------- themes

GColor rd_fg(void) {
  switch (g_rd.theme) {
    case THEME_NIGHT: return GColorWhite;
#ifdef PBL_COLOR
    case THEME_PAPER: return GColorBulgarianRose;
#endif
    default: return GColorBlack;
  }
}

GColor rd_bg(void) {
  switch (g_rd.theme) {
    case THEME_NIGHT: return GColorBlack;
#ifdef PBL_COLOR
    case THEME_PAPER: return GColorPastelYellow;
#endif
    default: return GColorWhite;
  }
}

GColor rd_accent(void) {
#ifdef PBL_COLOR
  switch (g_rd.theme) {
    case THEME_NIGHT: return GColorRajah;
    case THEME_PAPER: return GColorWindsorTan;
    default: return GColorOrange;
  }
#else
  return rd_fg();
#endif
}

void rd_redraw(void) {
  if (g_rd.layer) layer_mark_dirty(g_rd.layer);
}

// ---------------------------------------------------------------- chapters

typedef struct {
  int idx;            // chapter index, -1 = before the first chapter
  int32_t start;      // start of this chapter (-1 unknown)
  int32_t next;       // start of the next chapter (-1 unknown / none)
  int32_t prev;       // start of the previous chapter (-1 unknown / none)
} ChapInfo;

static bool prv_chapter_at(int32_t pos, ChapInfo *ci) {
  int n = g_rd.map_n[g_rd.active];
  ChapEnt *m = g_rd.map[g_rd.active];
  if (!g_rd.chap_count || !n) return false;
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
  g_rd.loading = false;
  g_rd.failed = true;
  rd_redraw();
}

void rd_request(int32_t start) {
  if (start < 0) start = 0;
  if (g_rd.total > 0 && start > g_rd.total) start = g_rd.total;
  TextBuf *st = &g_rd.buf[!g_rd.active];
  st->start = start;
  st->len = 0;
  g_rd.map_n[!g_rd.active] = 0;
  s_req_len = g_rd.window_size;
  s_req_chunks = 0;
  g_rd.loading = true;
  g_rd.failed = false;
  comm_send(CMD_GET_TEXT, g_rd.id, start, g_rd.window_size);
  if (s_req_timer) app_timer_cancel(s_req_timer);
  s_req_timer = app_timer_register(REQ_TIMEOUT_MS, prv_req_timeout, NULL);
}

static void prv_window_loaded(void) {
  if (rsvp_active()) { rsvp_on_window_loaded(); return; }
  if (s_want_back) {
    s_want_back = false;
    Pager p = prv_pager();
    int32_t start = pg_prev_start(&p, g_rd.pos);
    if (start >= 0) g_rd.pos = start;
  }
  rd_update_page();
}

void reader_on_message(int32_t cmd, DictionaryIterator *iter) {
  if (!g_rd.window || dict_int(iter, MESSAGE_KEY_Id, -1) != g_rd.id) return;
  TextBuf *st = &g_rd.buf[!g_rd.active];
  if (cmd == CMD_TEXT_BEGIN) {
    st->start = dict_int(iter, MESSAGE_KEY_Offset, 0);
    st->len = 0;
    g_rd.map_n[!g_rd.active] = 0;
    s_req_len = dict_int(iter, MESSAGE_KEY_Length, 0);
    if (s_req_len > g_rd.window_size) s_req_len = g_rd.window_size;
    s_req_chunks = 0;
    g_rd.total = dict_int(iter, MESSAGE_KEY_Total, g_rd.total);
    g_rd.loading = true;
    if (s_req_timer) app_timer_reschedule(s_req_timer, REQ_TIMEOUT_MS);
  } else if (cmd == CMD_CHAPMAP) {
    g_rd.chap_count = dict_int(iter, MESSAGE_KEY_Count, 0);
    Tuple *t = dict_find(iter, MESSAGE_KEY_Data);
    int n = 0;
    if (t && t->type == TUPLE_BYTE_ARRAY) {
      const uint8_t *d = t->value->data;
      for (int i = 0; i + 6 <= t->length && n < CHAPMAP_MAX; i += 6, n++) {
        g_rd.map[!g_rd.active][n].off = (int32_t)(d[i] | (d[i + 1] << 8) | (d[i + 2] << 16) | ((uint32_t)d[i + 3] << 24));
        g_rd.map[!g_rd.active][n].idx = d[i + 4] | (d[i + 5] << 8);
      }
    }
    g_rd.map_n[!g_rd.active] = n;
  } else if (cmd == CMD_TEXT) {
    Tuple *t = dict_find(iter, MESSAGE_KEY_Data);
    if (!t || t->type != TUPLE_BYTE_ARRAY) return;
    int32_t rel = dict_int(iter, MESSAGE_KEY_Offset, 0) - st->start;
    if (rel < 0 || rel % TEXT_CHUNK != 0 || rel + t->length > g_rd.window_size) return;
    memcpy(st->data + rel, t->value->data, t->length);
    s_req_chunks |= 1u << (rel / TEXT_CHUNK);  // duplicates can't fake completeness
    if (s_req_timer) app_timer_reschedule(s_req_timer, REQ_TIMEOUT_MS);
  } else if (cmd == CMD_TEXT_END) {
    if (s_req_timer) { app_timer_cancel(s_req_timer); s_req_timer = NULL; }
    g_rd.loading = false;
    int pieces = (s_req_len + TEXT_CHUNK - 1) / TEXT_CHUNK;
    uint32_t want = pieces >= 32 ? 0xFFFFFFFFu : ((1u << pieces) - 1);
    if ((s_req_chunks & want) != want) {
      if (s_req_retries++ < 2) { rd_request(st->start); return; }  // a piece got lost: ask again
      g_rd.failed = true;
      rd_redraw();
      return;
    }
    s_req_retries = 0;
    st->len = s_req_len;
    st->data[st->len] = '\0';
    g_rd.active = !g_rd.active;
    g_rd.failed = false;
    prv_window_loaded();
  } else if (cmd == CMD_TEXT_ERROR) {
    if (s_req_timer) { app_timer_cancel(s_req_timer); s_req_timer = NULL; }
    g_rd.loading = false;
    g_rd.failed = true;
    rd_redraw();
  }
}

void rd_update_page(void) {
  if (g_rd.total > 0 && g_rd.pos > g_rd.total) g_rd.pos = g_rd.total;
  if (g_rd.pos < 0) g_rd.pos = 0;
  TextBuf *b = rd_act();
  if (s_snap && b->len && g_rd.pos > b->start && g_rd.pos < rd_bend()) {
    while (g_rd.pos < rd_bend() && !pg_is_space(rd_byte(g_rd.pos - 1))) g_rd.pos++;
    g_rd.pos = rd_skip_ws(g_rd.pos);
    s_snap = false;
  }
  Pager p = prv_pager();
  g_rd.page_end = pg_page_end(&p, g_rd.pos);
  int32_t w = g_rd.window_size;
  if (!g_rd.loading) {
    if (g_rd.page_end < 0) {
      if (!g_rd.failed) rd_request(g_rd.pos - w / 4);
    } else if (s_dir >= 0 && rd_bend() < g_rd.total && rd_bend() - g_rd.page_end < w / 3) {
      rd_request(g_rd.pos - w / 4);
    } else if (s_dir < 0 && b->start > 0 && g_rd.pos - b->start < MAX_PAGE_BYTES * 2) {
      rd_request(g_rd.pos - (w * 3) / 4);
    }
  }
  rd_redraw();
}

// ---------------------------------------------------------------- saving

// The first words at `pos`, so the phone can find this spot again if the book's
// text is ever converted differently (see src/pkjs/anchor.js).
static void prv_snippet(int32_t pos, char *out) {
  int n = 0;
  if (rd_act()->len) {
    while (n < SNIP_LEN && rd_in_buf(pos + n)) {
      out[n] = (char)rd_byte(pos + n);
      n++;
    }
  }
  out[n] = '\0';
  if (n == SNIP_LEN) utf8_cut(out, n);
}

void rd_save(bool tell_phone) {
  library_save_pos(g_rd.id, g_rd.pos);
  if (tell_phone) {
    Book *b = library_find(g_rd.id);
    char snip[SNIP_LEN + 1];
    prv_snippet(g_rd.pos, snip);
    comm_send_ex(CMD_SAVE_POS, g_rd.id, g_rd.pos, 0, b ? b->pos_time : (uint32_t)time(NULL), snip);
  }
  s_pages_since_save = 0;
}

// ---------------------------------------------------------------- drawing

void rd_status_bar(GContext *ctx, GRect bounds, int32_t shown) {
  int16_t y = bounds.size.h - STATUS_H;
  int16_t x0 = 4, x1 = bounds.size.w - 5;
  graphics_context_set_stroke_color(ctx, rd_fg());
  graphics_draw_line(ctx, GPoint(x0, y), GPoint(x1, y));
  // Progress through the book along the divider.
  if (g_rd.total > 0) {
    int16_t w = (int16_t)((int64_t)(x1 - x0 + 1) * MIN(shown, g_rd.total) / g_rd.total);
    graphics_context_set_fill_color(ctx, rd_accent());
    graphics_fill_rect(ctx, GRect(x0, y - 1, w, 3), 0, GCornerNone);
  }
  GFont small = fonts_get_system_font(FONT_KEY_GOTHIC_14);
  char clock[8];
  clock_copy_time_string(clock, sizeof(clock));
  char pct[12];
  snprintf(pct, sizeof(pct), "%d%%%s", g_rd.total ? (int)((int64_t)shown * 100 / g_rd.total) : 0, g_rd.loading ? "*" : "");
  GRect r = GRect(4, y, bounds.size.w - 8, STATUS_H);
  graphics_draw_text(ctx, clock, small, r, GTextOverflowModeFill, GTextAlignmentLeft, NULL);
  graphics_draw_text(ctx, pct, small, r, GTextOverflowModeFill, GTextAlignmentRight, NULL);

  // Middle: chapter + minutes left in it (or wpm in speed reading); compact on narrow screens.
  char mid[32];
  const char *center = g_rd.title;
  bool narrow = bounds.size.w < 160;
  ChapInfo ci;
  if (rsvp_active()) {
    rsvp_status_text(mid, sizeof(mid), narrow);
    center = mid;
  } else if (prv_chapter_at(g_rd.pos, &ci)) {
    int32_t end = ci.next >= 0 ? ci.next : (ci.idx == g_rd.chap_count - 1 ? g_rd.total : -1);
    int32_t from = g_rd.page_end >= 0 ? g_rd.page_end : g_rd.pos;
    const char *ch = narrow ? "" : "Ch ";
    const char *sep = narrow ? " " : " - ";
    if (ci.idx < 0) {
      snprintf(mid, sizeof(mid), narrow ? "Intro" : "Before Ch 1");
    } else if (end > 0 && g_rd.bpm > 0) {
      int mins = (int)((end - from) / g_rd.bpm);
      if (mins < 1) snprintf(mid, sizeof(mid), "%s%d/%d%s<1m", ch, ci.idx + 1, g_rd.chap_count, sep);
      else if (mins < 100) snprintf(mid, sizeof(mid), "%s%d/%d%s%dm", ch, ci.idx + 1, g_rd.chap_count, sep, mins);
      else snprintf(mid, sizeof(mid), "%s%d/%d%s%dh", ch, ci.idx + 1, g_rd.chap_count, sep, mins / 60);
    } else {
      snprintf(mid, sizeof(mid), "%s%d/%d", ch, ci.idx + 1, g_rd.chap_count);
    }
    center = mid;
  }
  int16_t side = narrow ? 33 : 40;
  graphics_draw_text(ctx, center, small, GRect(side, y, bounds.size.w - 2 * side, STATUS_H),
                     GTextOverflowModeTrailingEllipsis, GTextAlignmentCenter, NULL);
}

static void prv_draw(Layer *layer, GContext *ctx) {
  GRect bounds = layer_get_bounds(layer);
  graphics_context_set_fill_color(ctx, rd_bg());
  graphics_fill_rect(ctx, bounds, 0, GCornerNone);
  graphics_context_set_text_color(ctx, rd_fg());

  if (rsvp_active()) {
    rsvp_draw(ctx, bounds);
    return;
  }
  if (g_rd.page_end >= 0) {
    graphics_draw_text(ctx, prv_page_text(g_rd.pos, g_rd.page_end), g_rd.font, g_rd.text_rect,
                       GTextOverflowModeWordWrap, GTextAlignmentLeft, NULL);
  } else {
    const char *msg = g_rd.failed ? "Can't load text.\nIs the phone nearby?\n\nSELECT to retry" : "Loading...";
    graphics_draw_text(ctx, msg, fonts_get_system_font(FONT_KEY_GOTHIC_24_BOLD),
                       GRect(8, bounds.size.h / 2 - 50, bounds.size.w - 16, 100),
                       GTextOverflowModeWordWrap, GTextAlignmentCenter, NULL);
  }
  rd_status_bar(ctx, bounds, g_rd.page_end >= 0 ? g_rd.page_end : g_rd.pos);
}

// ---------------------------------------------------------------- navigation

static void prv_learn_speed(void) {
  uint32_t now = prv_now_ms();
  if (s_page_ms && g_rd.page_end > g_rd.pos) {
    uint32_t dt = now - s_page_ms;
    int32_t bytes = g_rd.page_end - g_rd.pos;
    if (dt > 2500 && dt < 180000 && bytes > 100) {
      int32_t rate = (int32_t)((int64_t)bytes * 60000 / dt);
      g_rd.bpm = (g_rd.bpm * 9 + rate) / 10;
      if (g_rd.bpm < 300) g_rd.bpm = 300;
      if (g_rd.bpm > 8000) g_rd.bpm = 8000;
    }
  }
  s_page_ms = now;
}

static void prv_next(void) {
  s_dir = 1;
  if (g_rd.page_end < 0) return;
  if (g_rd.page_end >= g_rd.total) { vibes_short_pulse(); return; }
  prv_learn_speed();
  if (s_hist_len == HISTORY) {
    memmove(&s_hist[0], &s_hist[1], sizeof(int32_t) * (HISTORY - 1));
    s_hist_len--;
  }
  s_hist[s_hist_len++] = g_rd.pos;
  g_rd.pos = rd_skip_ws(g_rd.page_end);
  rd_update_page();
  if (++s_pages_since_save >= 5) rd_save(true);
}

static void prv_prev(void) {
  s_dir = -1;
  s_page_ms = 0;  // going back isn't reading time
  if (s_hist_len > 0) {
    g_rd.pos = s_hist[--s_hist_len];
    rd_update_page();
    return;
  }
  if (g_rd.pos <= 0) { vibes_short_pulse(); return; }
  Pager p = prv_pager();
  int32_t start = pg_prev_start(&p, g_rd.pos);
  if (start < 0) {
    s_want_back = true;
    if (!g_rd.loading) rd_request(g_rd.pos - (g_rd.window_size * 3) / 4);
    rd_redraw();
    return;
  }
  g_rd.pos = start;
  rd_update_page();
}

void rd_jump_to(int32_t pos, bool snap) {
  s_hist_len = 0;
  s_dir = 1;
  g_rd.pos = pos;
  s_snap = snap && pos > 0;
  s_page_ms = 0;
  rd_update_page();
  rd_save(true);
}

void reader_jump(int32_t pos) {
  if (!g_rd.window) return;
  if (rsvp_active()) { rsvp_jump(pos); return; }
  rd_jump_to(pos, false);
}

void reader_jump_if_open(int32_t id, int32_t pos) {
  if (g_rd.window && g_rd.id == id) reader_jump(pos);
}

static void prv_next_chapter(void) {
  ChapInfo ci;
  if (!prv_chapter_at(g_rd.pos, &ci)) { toast_show(TOAST_FAIL, "No chapters", "None found in this book"); return; }
  vibes_short_pulse();
  if (ci.next < 0) return;
  rd_jump_to(ci.next, false);
}

static void prv_prev_chapter(void) {
  ChapInfo ci;
  if (!prv_chapter_at(g_rd.pos, &ci)) { toast_show(TOAST_FAIL, "No chapters", "None found in this book"); return; }
  int32_t target;
  if (g_rd.pos > ci.start + 200 || ci.prev < 0) target = ci.start;  // first back to this chapter's start
  else target = ci.prev;
  vibes_short_pulse();
  rd_jump_to(target < 0 ? 0 : target, false);
}

static void prv_add_bookmark(void) {
  if (g_rd.page_end < 0) return;
  // Label: the first words on the page.
  char label[30];
  int n = 0;
  int32_t p = rd_skip_ws(g_rd.pos);
  while (p < g_rd.page_end && n < (int)sizeof(label) - 1) {
    uint8_t c = rd_byte(p++);
    label[n++] = c == '\n' ? ' ' : (char)c;
  }
  label[n] = '\0';
  if (n == (int)sizeof(label) - 1) {
    utf8_cut(label, n);  // don't cut a character in half
    n = strlen(label);
    int k = n;
    while (k > 10 && label[k - 1] != ' ') k--;
    if (k > 10) label[k - 1] = '\0';
  }
  comm_send_ex(CMD_ADD_BM, g_rd.id, g_rd.pos, 0, (uint32_t)time(NULL), label);
  toast_show(TOAST_OK, "Bookmarked", label);
}

void rd_set_font(int idx) {
  g_rd.font_idx = ((idx % NUM_FONTS) + NUM_FONTS) % NUM_FONTS;
  g_rd.font = fonts_get_system_font(FONT_KEYS[g_rd.font_idx]);
  persist_write_int(PKEY_FONT2, g_rd.font_idx);
  s_hist_len = 0;  // page boundaries changed
}

void rd_set_theme(int theme) {
  g_rd.theme = ((theme % NUM_THEMES) + NUM_THEMES) % NUM_THEMES;
  persist_write_int(PKEY_THEME, g_rd.theme);
  rd_redraw();
}

void rd_set_indent(bool on) {
  g_rd.indent = on;
  persist_write_bool(PKEY_INDENT, on);
  s_hist_len = 0;  // page boundaries changed
  rd_update_page();
}

// ---------------------------------------------------------------- buttons

static void prv_down(ClickRecognizerRef r, void *ctx) {
  rd_light_activity();
  if (rsvp_active()) { rsvp_down(); return; }
  prv_next();
}

static void prv_up(ClickRecognizerRef r, void *ctx) {
  rd_light_activity();
  if (rsvp_active()) { rsvp_up(); return; }
  prv_prev();
}

static void prv_select(ClickRecognizerRef r, void *ctx) {
  rd_light_activity();
  if (rsvp_active()) { rsvp_select(); return; }
  if (g_rd.page_end < 0 && g_rd.failed) {
    g_rd.failed = false;
    s_req_retries = 0;
    rd_update_page();
    return;
  }
  reader_menu_open();
}

static void prv_back(ClickRecognizerRef r, void *ctx) {
  if (rsvp_active()) { rsvp_stop(); return; }
  window_stack_remove(g_rd.window, true);
}

static void prv_long_down(ClickRecognizerRef r, void *ctx) { rd_light_activity(); if (!rsvp_active()) prv_next_chapter(); }
static void prv_long_up(ClickRecognizerRef r, void *ctx) { rd_light_activity(); if (!rsvp_active()) prv_prev_chapter(); }
static void prv_long_select(ClickRecognizerRef r, void *ctx) { rd_light_activity(); if (!rsvp_active()) prv_add_bookmark(); }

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

static void prv_tick(struct tm *t, TimeUnits u) { rd_redraw(); }

static void prv_load(Window *w) {
  Layer *root = window_get_root_layer(w);
  GRect b = layer_get_bounds(root);
  int16_t margin = b.size.w > 160 ? 7 : 4;
  g_rd.text_rect = GRect(margin, 0, b.size.w - 2 * margin, b.size.h - STATUS_H - 2);
  g_rd.layer = layer_create(b);
  layer_set_update_proc(g_rd.layer, prv_draw);
  layer_add_child(root, g_rd.layer);
  tick_timer_service_subscribe(MINUTE_UNIT, prv_tick);
  rd_update_page();
}

// Coming back from the menu, chapter list etc. counts as activity.
static void prv_appear(Window *w) { rd_light_activity(); }

static void prv_free_buffers(void) {
  for (int i = 0; i < 2; i++) { free(g_rd.buf[i].data); g_rd.buf[i].data = NULL; }
  free(g_rd.scratch);
  g_rd.scratch = NULL;
}

static void prv_unload(Window *w) {
  prv_light_release();
  rsvp_abort();
  rd_save(true);
  persist_write_int(PKEY_SPEED, g_rd.bpm);
  tick_timer_service_unsubscribe();
  if (s_req_timer) { app_timer_cancel(s_req_timer); s_req_timer = NULL; }
  layer_destroy(g_rd.layer);
  g_rd.layer = NULL;
  prv_free_buffers();
  window_destroy(g_rd.window);
  g_rd.window = NULL;
}

// Largest window (a whole number of chunks, at most 32) that leaves room for the
// menus and lists opened while reading.
static int32_t prv_pick_window(void) {
  int32_t spare = (int32_t)heap_bytes_free() - 24 * 1024 - SCRATCH_CAP;
  int32_t w = spare / 2 - 1;
  if (w > TEXT_WINDOW_MAX) w = TEXT_WINDOW_MAX;
  w -= w % TEXT_CHUNK;
  return w < TEXT_WINDOW_MIN ? TEXT_WINDOW_MIN : w;
}

static void prv_load_settings(void) {
  if (persist_exists(PKEY_FONT2)) g_rd.font_idx = persist_read_int(PKEY_FONT2);
  else if (persist_exists(PKEY_FONT)) g_rd.font_idx = persist_read_int(PKEY_FONT) + 1;  // v1 had no Tiny
  else g_rd.font_idx = 1;
  g_rd.font_idx = ((g_rd.font_idx % NUM_FONTS) + NUM_FONTS) % NUM_FONTS;
  g_rd.font = fonts_get_system_font(FONT_KEYS[g_rd.font_idx]);

  if (persist_exists(PKEY_THEME)) g_rd.theme = persist_read_int(PKEY_THEME);
  else g_rd.theme = persist_exists(PKEY_NIGHT) && persist_read_bool(PKEY_NIGHT) ? THEME_NIGHT : THEME_DAY;
  if (g_rd.theme < 0 || g_rd.theme >= NUM_THEMES) g_rd.theme = THEME_DAY;

  if (persist_exists(PKEY_LIGHT2)) {
    g_rd.light_mode = persist_read_int(PKEY_LIGHT2);
  } else if (persist_exists(PKEY_LIGHT)) {
    // v1: 0 off, 1 = 5 min (the old default, now "each page turn"), 2 = 10 min
    int old = persist_read_int(PKEY_LIGHT);
    g_rd.light_mode = old == 0 ? LIGHT_OFF : old == 2 ? LIGHT_10MIN : LIGHT_TURN;
  } else {
    g_rd.light_mode = LIGHT_TURN;
  }
  if (g_rd.light_mode < 0 || g_rd.light_mode >= LIGHT_MODES) g_rd.light_mode = LIGHT_TURN;

  g_rd.indent = !persist_exists(PKEY_INDENT) || persist_read_bool(PKEY_INDENT);

  g_rd.bpm = persist_exists(PKEY_SPEED) ? persist_read_int(PKEY_SPEED) : 1300;
  if (g_rd.bpm < 300 || g_rd.bpm > 8000) g_rd.bpm = 1300;
  rsvp_load_settings();
}

void reader_open(const Book *book) {
  if (g_rd.window) return;
  g_rd.window_size = prv_pick_window();
  g_rd.scratch = malloc(SCRATCH_CAP);
  for (int i = 0; i < 2; i++) {
    g_rd.buf[i].data = malloc(g_rd.window_size + 1);
    if (g_rd.buf[i].data) memset(g_rd.buf[i].data, 0, g_rd.window_size + 1);  // never show a previous book's text
    g_rd.buf[i].start = 0;
    g_rd.buf[i].len = 0;
    g_rd.map_n[i] = 0;
  }
  if (!g_rd.buf[0].data || !g_rd.buf[1].data || !g_rd.scratch) {
    prv_free_buffers();
    ui_set_status("Out of memory");
    return;
  }
  library_touch(book->id);
  book = library_find(book->id);  // touching may have moved it
  if (!book) { prv_free_buffers(); return; }
  g_rd.active = 0;
  g_rd.id = book->id;
  g_rd.total = book->total;
  g_rd.pos = book->pos;
  strncpy(g_rd.title, book->title, TITLE_LEN - 1);
  g_rd.title[TITLE_LEN - 1] = '\0';
  s_hist_len = 0;
  s_dir = 1;
  s_snap = false;
  s_want_back = false;
  g_rd.loading = false;
  g_rd.failed = false;
  s_req_retries = 0;
  g_rd.page_end = -1;
  s_pages_since_save = 0;
  g_rd.chap_count = 0;
  s_page_ms = 0;
  s_light_on = false;
  s_light_last_ms = 0;
  prv_load_settings();

  g_rd.window = window_create();
  window_set_click_config_provider(g_rd.window, prv_click_config);
  window_set_window_handlers(g_rd.window, (WindowHandlers){ .load = prv_load, .appear = prv_appear, .unload = prv_unload });
  window_stack_push(g_rd.window, true);
}
