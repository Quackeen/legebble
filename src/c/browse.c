#include "legebble.h"

// Catalog browser. The phone holds the navigation state (OPDS feeds);
// the watch just shows the current listing and sends back the selected index.

typedef struct {
  char title[TITLE_LEN];
  char sub[SUB_LEN];
  uint8_t kind;
  int32_t id;     // library id for KIND_OWNED
} Entry;

static Window *s_window;
static MenuLayer *s_menu;
static Entry *s_entries;      // MAX_BROWSE, allocated while window is open
static int s_count;
static int s_pending_count;
static char s_title[TITLE_LEN];
static bool s_waiting;
static bool s_receiving;      // between BROWSE_BEGIN and BROWSE_END

void browse_refresh(void) {
  if (s_menu) layer_mark_dirty(menu_layer_get_layer(s_menu));
}

void browse_on_message(int32_t cmd, DictionaryIterator *iter) {
  if (!s_window || !s_entries) return;
  if (cmd == CMD_BROWSE_BEGIN) {
    dict_str(iter, MESSAGE_KEY_Title, s_title, TITLE_LEN);
    s_pending_count = 0;
    s_receiving = true;
  } else if (cmd == CMD_BROWSE_ITEM) {
    int32_t i = dict_int(iter, MESSAGE_KEY_Index, -1);
    if (i < 0 || i >= MAX_BROWSE) return;
    Entry *e = &s_entries[i];
    dict_str(iter, MESSAGE_KEY_Title, e->title, TITLE_LEN);
    dict_str(iter, MESSAGE_KEY_Sub, e->sub, SUB_LEN);
    e->kind = dict_int(iter, MESSAGE_KEY_Kind, KIND_INFO);
    e->id = dict_int(iter, MESSAGE_KEY_Id, 0);
    if (s_receiving) {
      if (i + 1 > s_pending_count) s_pending_count = i + 1;
    } else if (i < s_count) {
      menu_layer_reload_data(s_menu);  // single-row update, e.g. "now in library"
    }
  } else if (cmd == CMD_BROWSE_END) {
    s_count = s_pending_count;
    s_waiting = false;
    s_receiving = false;
    menu_layer_reload_data(s_menu);
    menu_layer_set_selected_index(s_menu, MenuIndex(0, 0), MenuRowAlignTop, false);
  }
}

static uint16_t prv_rows(MenuLayer *m, uint16_t s, void *ctx) { return s_count > 0 ? s_count : 1; }

static int16_t prv_header_h(MenuLayer *m, uint16_t s, void *ctx) { return MENU_CELL_BASIC_HEADER_HEIGHT; }

static void prv_header(GContext *ctx, const Layer *cell, uint16_t s, void *data) {
  const char *st = ui_status();
  menu_cell_basic_header_draw(ctx, cell, st[0] ? st : (s_title[0] ? s_title : "Get books"));
}

static void prv_draw_row(GContext *ctx, const Layer *cell, MenuIndex *idx, void *data) {
  if (s_count == 0) {
    menu_cell_basic_draw(ctx, cell, s_waiting ? "Loading..." : "Nothing here", NULL, NULL);
    return;
  }
  Entry *e = &s_entries[idx->row];
  if (e->kind != KIND_OWNED) {
    const char *sub = e->sub[0] ? e->sub : NULL;
    if (e->kind == KIND_BOOK && !sub) sub = "Download";
    menu_cell_basic_draw(ctx, cell, e->title, sub, NULL);
    return;
  }
  // Already in the library: title + "In library" with a checkmark badge on the right.
  GRect b = layer_get_bounds(cell);
  bool hi = menu_cell_layer_is_highlighted(cell);
  GColor fg = hi ? GColorWhite : GColorBlack;
  graphics_context_set_text_color(ctx, fg);
  int16_t text_w = b.size.w - 34;
  graphics_draw_text(ctx, e->title, fonts_get_system_font(FONT_KEY_GOTHIC_24_BOLD),
                     GRect(5, -4, text_w, 28), GTextOverflowModeTrailingEllipsis, GTextAlignmentLeft, NULL);
  graphics_draw_text(ctx, "In library", fonts_get_system_font(FONT_KEY_GOTHIC_18),
                     GRect(5, 20, text_w, 22), GTextOverflowModeTrailingEllipsis, GTextAlignmentLeft, NULL);
  GPoint c = GPoint(b.size.w - 16, b.size.h / 2);
  graphics_context_set_fill_color(ctx, fg);
  graphics_fill_circle(ctx, c, 10);
  graphics_context_set_stroke_color(ctx, hi ? GColorBlack : GColorWhite);
  graphics_context_set_stroke_width(ctx, 3);
  graphics_draw_line(ctx, GPoint(c.x - 5, c.y), GPoint(c.x - 1, c.y + 4));
  graphics_draw_line(ctx, GPoint(c.x - 1, c.y + 4), GPoint(c.x + 5, c.y - 3));
}

static void prv_select(MenuLayer *m, MenuIndex *idx, void *ctx) {
  if (s_count == 0) {
    s_waiting = true;
    comm_send(CMD_BROWSE, 0, 0, -1);
    menu_layer_reload_data(s_menu);
    return;
  }
  Entry *e = &s_entries[idx->row];
  if (e->kind == KIND_OWNED) {
    Book *b = library_find(e->id);
    if (b) { reader_open(b); return; }  // already downloaded: just open it
  }
  if (e->kind != KIND_INFO && e->kind != KIND_BOOK && e->kind != KIND_OWNED) ui_set_status("Loading...");
  comm_send(CMD_BROWSE, 0, 0, idx->row);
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
  free(s_entries);
  s_entries = NULL;
  window_destroy(s_window);
  s_window = NULL;
}

void browse_open(void) {
  if (s_window) return;
  s_entries = calloc(MAX_BROWSE, sizeof(Entry));
  if (!s_entries) { ui_set_status("Out of memory"); return; }
  s_count = 0;
  s_title[0] = '\0';
  s_waiting = true;
  s_window = window_create();
  window_set_window_handlers(s_window, (WindowHandlers){ .load = prv_load, .unload = prv_unload });
  window_stack_push(s_window, true);
  comm_send(CMD_BROWSE, 0, 0, -1);  // root listing
}
