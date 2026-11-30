#include "legebble.h"

// Chapter and bookmark lists. The phone holds both; this window shows a page of
// up to 40 entries (chapters page with "Earlier" / "More" rows) and jumps the
// reader on select. Long-press SELECT on a bookmark removes it.

#define NAV_MAX 44
enum { NAV_TOC, NAV_BM };
enum { ROW_ENTRY, ROW_EARLIER, ROW_MORE, ROW_INFO };

typedef struct {
  int32_t off;
  char title[32];
  uint8_t kind;
} NavRow;

static Window *s_window;
static MenuLayer *s_menu;
static NavRow *s_rows;
static int s_n;
static int s_mode;
static int32_t s_id, s_total_bytes, s_pos;
static int s_start, s_count, s_cur_row = -1;
static bool s_loading;
static char s_header[32];

static void prv_add(int kind, int32_t off, const char *title) {
  if (s_n >= NAV_MAX) return;
  NavRow *r = &s_rows[s_n++];
  r->kind = kind;
  r->off = off;
  strncpy(r->title, title ? title : "", sizeof(r->title) - 1);
  r->title[sizeof(r->title) - 1] = '\0';
}

static void prv_request_toc(int start) {
  s_loading = true;
  if (s_menu) menu_layer_reload_data(s_menu);
  comm_send(CMD_GET_TOC, s_id, s_pos, start);
}

void nav_on_message(int32_t cmd, DictionaryIterator *iter) {
  if (!s_window || dict_int(iter, MESSAGE_KEY_Id, -1) != s_id) return;
  bool toc = cmd >= CMD_TOC_BEGIN && cmd <= CMD_TOC_END;
  if (toc != (s_mode == NAV_TOC)) return;

  if (cmd == CMD_TOC_BEGIN || cmd == CMD_BM_BEGIN) {
    s_n = 0;
    s_cur_row = -1;
    s_count = dict_int(iter, MESSAGE_KEY_Count, 0);
    s_start = toc ? dict_int(iter, MESSAGE_KEY_Index, 0) : 0;
    int cur = toc ? dict_int(iter, MESSAGE_KEY_Kind, -1) : -1;
    if (toc && s_start > 0) prv_add(ROW_EARLIER, 0, "< Earlier chapters");
    s_cur_row = cur;  // chapter index for now; converted to a row below
    snprintf(s_header, sizeof(s_header), toc ? "Chapters (%d)" : "Bookmarks (%d)", s_count);
  } else if (cmd == CMD_TOC_ITEM || cmd == CMD_BM_ITEM) {
    char title[32];
    dict_str(iter, MESSAGE_KEY_Title, title, sizeof(title));
    int idx = dict_int(iter, MESSAGE_KEY_Index, 0);
    if (toc && idx == s_cur_row) s_cur_row = -1000 - s_n;  // remember the row of the current chapter
    prv_add(ROW_ENTRY, dict_int(iter, MESSAGE_KEY_Offset, 0), title[0] ? title : "Bookmark");
  } else {
    int shown = 0;
    for (int i = 0; i < s_n; i++) if (s_rows[i].kind == ROW_ENTRY) shown++;
    if (toc && s_start + shown < s_count) prv_add(ROW_MORE, 0, "More chapters >");
    if (s_n == 0) {
      prv_add(ROW_INFO, 0, toc ? "No chapters found" : "No bookmarks yet");
    }
    s_loading = false;
    int row = s_cur_row <= -1000 ? -1000 - s_cur_row : 0;
    menu_layer_reload_data(s_menu);
    menu_layer_set_selected_index(s_menu, MenuIndex(0, row), MenuRowAlignCenter, false);
  }
}

static uint16_t prv_rows(MenuLayer *m, uint16_t s, void *ctx) { return s_loading || s_n == 0 ? 1 : s_n; }
static int16_t prv_header_h(MenuLayer *m, uint16_t s, void *ctx) { return MENU_CELL_BASIC_HEADER_HEIGHT; }

static void prv_header(GContext *ctx, const Layer *cell, uint16_t s, void *data) {
  const char *st = ui_status();
  menu_cell_basic_header_draw(ctx, cell, st[0] ? st : s_header);
}

static void prv_draw_row(GContext *ctx, const Layer *cell, MenuIndex *idx, void *data) {
  if (s_loading || s_n == 0) {
    menu_cell_basic_draw(ctx, cell, "Loading...", "Needs the phone nearby", NULL);
    return;
  }
  NavRow *r = &s_rows[idx->row];
  if (r->kind != ROW_ENTRY) {
    const char *sub = r->kind == ROW_INFO && s_mode == NAV_BM ? "Hold SELECT while reading" : NULL;
    menu_cell_basic_draw(ctx, cell, r->title, sub, NULL);
    return;
  }
  char sub[24];
  int pct = s_total_bytes > 0 ? (int)((int64_t)r->off * 100 / s_total_bytes) : 0;
  bool here = s_mode == NAV_TOC && s_cur_row <= -1000 && idx->row == -1000 - s_cur_row;
  snprintf(sub, sizeof(sub), here ? "%d%%  - you are here" : "%d%%", pct);
  menu_cell_basic_draw(ctx, cell, r->title, sub, NULL);
}

static void prv_select(MenuLayer *m, MenuIndex *idx, void *ctx) {
  if (s_loading || idx->row >= s_n) return;
  NavRow *r = &s_rows[idx->row];
  if (r->kind == ROW_ENTRY) {
    reader_jump(r->off);
    window_stack_remove(s_window, true);
  } else if (r->kind == ROW_EARLIER) {
    prv_request_toc(s_start > 40 ? s_start - 40 : 0);
  } else if (r->kind == ROW_MORE) {
    int shown = 0;
    for (int i = 0; i < s_n; i++) if (s_rows[i].kind == ROW_ENTRY) shown++;
    prv_request_toc(s_start + shown);
  }
}

static void prv_long_select(MenuLayer *m, MenuIndex *idx, void *ctx) {
  if (s_mode != NAV_BM || s_loading || idx->row >= s_n || s_rows[idx->row].kind != ROW_ENTRY) return;
  comm_send_ex(CMD_DEL_BM, s_id, s_rows[idx->row].off, 0, (uint32_t)time(NULL), NULL);
  s_loading = true;
  menu_layer_reload_data(s_menu);
  toast_show(TOAST_OK, "Removed", s_rows[idx->row].title);
}

static void prv_load(Window *w) {
  Layer *root = window_get_root_layer(w);
  s_menu = menu_layer_create(layer_get_bounds(root));
  menu_layer_set_callbacks(s_menu, NULL, (MenuLayerCallbacks){
    .get_num_rows = prv_rows,
    .get_header_height = prv_header_h,
    .draw_header = prv_header,
    .draw_row = prv_draw_row,
    .select_click = prv_select,
    .select_long_click = prv_long_select,
  });
#ifdef PBL_COLOR
  menu_layer_set_highlight_colors(s_menu, GColorBlack, GColorWhite);
#endif
  menu_layer_set_click_config_onto_window(s_menu, w);
  layer_add_child(root, menu_layer_get_layer(s_menu));
}

static void prv_unload(Window *w) {
  menu_layer_destroy(s_menu);
  s_menu = NULL;
  free(s_rows);
  s_rows = NULL;
  window_destroy(s_window);
  s_window = NULL;
}

static void prv_open(int mode, int32_t id, int32_t pos, int32_t total) {
  if (s_window) return;
  s_rows = calloc(NAV_MAX, sizeof(NavRow));
  if (!s_rows) { ui_set_status("Out of memory"); return; }
  s_mode = mode;
  s_id = id;
  s_pos = pos;
  s_total_bytes = total;
  s_n = 0;
  s_loading = true;
  snprintf(s_header, sizeof(s_header), mode == NAV_TOC ? "Chapters" : "Bookmarks");
  s_window = window_create();
  window_set_window_handlers(s_window, (WindowHandlers){ .load = prv_load, .unload = prv_unload });
  window_stack_push(s_window, true);
  if (mode == NAV_TOC) comm_send(CMD_GET_TOC, id, pos, -1);
  else comm_send(CMD_GET_BM, id, 0, 0);
}

void nav_open_toc(int32_t id, int32_t pos, int32_t total) { prv_open(NAV_TOC, id, pos, total); }
void nav_open_bookmarks(int32_t id, int32_t total) { prv_open(NAV_BM, id, 0, total); }
