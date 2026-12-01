#include "reader_internal.h"

// Speed reading: one word at a time from the reader's text window.
// SELECT pause/play, UP/DOWN faster/slower, BACK = back to pages.

static bool s_on, s_paused, s_waiting;
static int32_t s_pos, s_end;
static int s_wpm = 300;
static char s_word[48];
static AppTimer *s_timer;
static int s_words_since_save;

bool rsvp_active(void) { return s_on; }
int rsvp_wpm(void) { return s_wpm; }

void rsvp_load_settings(void) {
  if (persist_exists(PKEY_WPM)) s_wpm = persist_read_int(PKEY_WPM);
  if (s_wpm < 100 || s_wpm > 900) s_wpm = 300;
  s_on = false;
}

static void prv_tick(void *ctx);

static void prv_schedule(uint32_t ms) {
  if (s_timer) app_timer_cancel(s_timer);
  s_timer = app_timer_register(ms, prv_tick, NULL);
}

static void prv_cancel(void) {
  if (s_timer) { app_timer_cancel(s_timer); s_timer = NULL; }
}

// Load the word starting at s_pos into s_word. Returns false if data is needed.
static bool prv_load_word(void) {
  if (!rd_in_buf(s_pos)) return false;
  int32_t bend = rd_bend();
  int32_t j = s_pos;
  int n = 0;
  const int max = (int)sizeof(s_word) - 1;
  while (j < bend && !pg_is_space(rd_byte(j)) && n < max) s_word[n++] = rd_byte(j++);
  s_word[n] = '\0';
  if (n == max) {
    // Overlong "word" (a URL, say): cut at a character boundary and skip the rest.
    utf8_cut(s_word, n);
    while (j < bend && !pg_is_space(rd_byte(j))) j++;
  }
  if (j == bend && bend < g_rd.total) return false;  // word may continue in the next window
  s_end = j;
  return true;
}

static uint32_t prv_delay(void) {
  uint32_t d = 60000u / (uint32_t)s_wpm;
  size_t n = strlen(s_word);
  char last = n ? s_word[n - 1] : 0;
  if (last == '"' || last == '\'' || last == ')') last = n > 1 ? s_word[n - 2] : 0;
  if (last == '.' || last == '!' || last == '?') d = d * 22 / 10;
  else if (last == ',' || last == ';' || last == ':') d = d * 15 / 10;
  if (n > 9) d = d * 13 / 10;
  if (s_end < rd_bend() && rd_byte(s_end) == '\n') d = d * 18 / 10;  // end of paragraph
  return d;
}

static void prv_need_data(void) {
  s_waiting = true;
  if (!g_rd.loading) rd_request(s_pos - g_rd.window_size / 4);
}

static void prv_show_current(void) {
  if (!prv_load_word()) { prv_need_data(); rd_redraw(); return; }
  s_waiting = false;
  g_rd.pos = s_pos;
  rd_redraw();
  if (!s_paused) prv_schedule(prv_delay());
  // Prefetch ahead
  if (!g_rd.loading && rd_bend() < g_rd.total && rd_bend() - s_pos < g_rd.window_size / 3) {
    rd_request(s_pos - g_rd.window_size / 4);
  }
}

static void prv_tick(void *ctx) {
  s_timer = NULL;
  if (!s_on || s_paused) return;
  rd_light_activity();  // playing counts as reading
  int32_t next = rd_skip_ws(s_end);
  if (next >= g_rd.total) { s_paused = true; vibes_short_pulse(); rd_redraw(); return; }
  s_pos = next;
  if (!rd_in_buf(s_pos)) { prv_need_data(); rd_redraw(); return; }
  if (++s_words_since_save >= 200) { g_rd.pos = s_pos; rd_save(true); s_words_since_save = 0; }
  prv_show_current();
}

void rsvp_on_window_loaded(void) {
  if (s_waiting) prv_show_current();
}

void rsvp_start(void) {
  if (g_rd.page_end < 0) return;
  s_on = true;
  s_paused = false;
  s_pos = rd_skip_ws(g_rd.pos);
  s_words_since_save = 0;
  if (prv_load_word()) {
    rd_redraw();
    prv_schedule(800);  // a moment to focus before it starts
  } else {
    prv_need_data();
  }
}

void rsvp_stop(void) {
  rsvp_abort();
  rd_jump_to(g_rd.pos, false);  // back to pages here, and save
}

void rsvp_abort(void) {
  prv_cancel();
  if (!s_on) return;
  s_on = false;
  g_rd.pos = s_pos;
  persist_write_int(PKEY_WPM, s_wpm);
}

void rsvp_jump(int32_t pos) {
  s_pos = pos;
  prv_show_current();
}

void rsvp_select(void) {
  s_paused = !s_paused;
  if (!s_paused) prv_schedule(400);
  else prv_cancel();
  rd_redraw();
}

void rsvp_up(void) {
  s_wpm = s_wpm < 900 ? s_wpm + 25 : 900;
  rd_redraw();
}

void rsvp_down(void) {
  s_wpm = s_wpm > 100 ? s_wpm - 25 : 100;
  rd_redraw();
}

void rsvp_status_text(char *out, size_t size, bool narrow) {
  if (s_paused) snprintf(out, size, narrow ? "paused" : "paused - %d wpm", s_wpm);
  else snprintf(out, size, "%d wpm", s_wpm);
}

void rsvp_draw(GContext *ctx, GRect bounds) {
  int16_t cy = (bounds.size.h - STATUS_H) / 2;
  graphics_context_set_stroke_color(ctx, rd_fg());
  graphics_draw_line(ctx, GPoint(bounds.size.w / 2, cy - 28), GPoint(bounds.size.w / 2, cy - 22));
  graphics_draw_line(ctx, GPoint(bounds.size.w / 2, cy + 22), GPoint(bounds.size.w / 2, cy + 28));
  const char *w = s_waiting ? "..." : s_word;
  graphics_draw_text(ctx, w, fonts_get_system_font(FONT_KEY_GOTHIC_28_BOLD),
                     GRect(2, cy - 20, bounds.size.w - 4, 40), GTextOverflowModeFill, GTextAlignmentCenter, NULL);
  rd_status_bar(ctx, bounds, s_pos);
}
