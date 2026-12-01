#pragma once
// Shared state of the reader window, used by reader.c (pages, loading, drawing),
// reader_menu.c (settings menu) and rsvp.c (speed reading).
#include "legebble.h"
#include "paginate.h"

#define MAX_PAGE_BYTES 1400
#define STATUS_H 18
#define NUM_FONTS 4

enum { THEME_DAY, THEME_NIGHT, THEME_PAPER };
#define NUM_THEMES PBL_IF_COLOR_ELSE(3, 2)

// Backlight while reading.
enum { LIGHT_OFF, LIGHT_TURN, LIGHT_5MIN, LIGHT_10MIN, LIGHT_MODES };

typedef struct {
  char *data;      // window_size + 1 bytes (+1 for a temporary NUL)
  int32_t start;   // absolute byte offset in book
  int32_t len;
} TextBuf;

typedef struct { int32_t off; uint16_t idx; } ChapEnt;

typedef struct {
  Window *window;
  Layer *layer;
  GRect text_rect;
  GFont font;
  int font_idx;
  int theme;
  int light_mode;
  bool indent;
  char *scratch;           // page text with indents, for measuring and drawing

  int32_t window_size;     // bytes per text buffer
  TextBuf buf[2];
  ChapEnt map[2][CHAPMAP_MAX];
  uint8_t map_n[2];
  int chap_count;          // chapters in the book (0 = none known)
  int active;              // buffer being shown

  int32_t id, total, pos, page_end;
  char title[TITLE_LEN];
  bool loading, failed;
  int32_t bpm;             // learned reading speed, bytes per minute
} Reader;

extern Reader g_rd;

// reader.c
TextBuf *rd_act(void);
int32_t rd_bend(void);
uint8_t rd_byte(int32_t abs);
bool rd_in_buf(int32_t abs);
int32_t rd_skip_ws(int32_t pos);
void rd_request(int32_t start);
void rd_save(bool tell_phone);
void rd_light_activity(void);
void rd_light_apply(void);
void rd_update_page(void);
void rd_jump_to(int32_t pos, bool snap);
void rd_set_font(int idx);
void rd_set_theme(int theme);
void rd_set_indent(bool on);
void rd_redraw(void);
GColor rd_fg(void);
GColor rd_bg(void);
GColor rd_accent(void);
void rd_status_bar(GContext *ctx, GRect bounds, int32_t shown);
extern const char *const FONT_NAMES[NUM_FONTS];
extern const char *const THEME_NAMES[3];
extern const char *const LIGHT_NAMES[LIGHT_MODES];

// reader_menu.c
void reader_menu_open(void);

// rsvp.c
bool rsvp_active(void);
void rsvp_start(void);
void rsvp_stop(void);           // back to pages, saving the position
void rsvp_abort(void);          // window closing: stop timers, keep the position
void rsvp_on_window_loaded(void);
void rsvp_jump(int32_t pos);
void rsvp_draw(GContext *ctx, GRect bounds);
void rsvp_status_text(char *out, size_t size, bool narrow);
void rsvp_select(void);
void rsvp_up(void);
void rsvp_down(void);
void rsvp_load_settings(void);
int rsvp_wpm(void);
