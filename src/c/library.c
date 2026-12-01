#include "legebble.h"

// Library: persisted list of books (id, title, author, length, reading position),
// most recently opened first. The phone is the source of truth for which books
// exist; reading positions are merged by time (newest wins).

static Book s_books[MAX_BOOKS];
static int s_count;

// Incoming sync staging
static Book s_sync[MAX_BOOKS];
static bool s_sync_watch_newer[MAX_BOOKS];  // our position is newer than the phone's
static int s_sync_count;

static Window *s_window;
static MenuLayer *s_menu;
static char s_status[STATUS_LEN];
static AppTimer *s_status_timer;

// Delete confirmation
static Window *s_confirm_window;
static TextLayer *s_confirm_text;
static ActionBarLayer *s_confirm_bar;
static GBitmap *s_icon_check, *s_icon_cross;
static char s_confirm_buf[TITLE_LEN + 32];
static int32_t s_confirm_id;

// ---------------------------------------------------------------- persistence

static void prv_save_all(void) {
  for (int i = 0; i < s_count; i++) persist_write_data(PKEY_BOOK_BASE + i, &s_books[i], sizeof(Book));
  for (int i = s_count; i < MAX_BOOKS; i++) {
    if (persist_exists(PKEY_BOOK_BASE + i)) persist_delete(PKEY_BOOK_BASE + i);
  }
  persist_write_int(PKEY_COUNT, s_count);
}

static void prv_load_all(void) {
  s_count = persist_exists(PKEY_COUNT) ? persist_read_int(PKEY_COUNT) : 0;
  if (s_count < 0 || s_count > MAX_BOOKS) s_count = 0;
  for (int i = 0; i < s_count; i++) {
    memset(&s_books[i], 0, sizeof(Book));
    int n = persist_read_data(PKEY_BOOK_BASE + i, &s_books[i], sizeof(Book));
    // Older records are shorter: v1 has no pos_time, v2 no author (both left zero).
    if (n != (int)sizeof(Book) && n != BOOK_V2_SIZE && n != BOOK_V1_SIZE) {
      s_count = i;
      break;
    }
    s_books[i].title[TITLE_LEN - 1] = '\0';
    s_books[i].author[AUTHOR_LEN - 1] = '\0';
  }
}

static void prv_reload(void) {
  if (s_menu) menu_layer_reload_data(s_menu);
}

Book *library_find(int32_t id) {
  for (int i = 0; i < s_count; i++) if (s_books[i].id == id) return &s_books[i];
  return NULL;
}

void library_save_pos(int32_t id, int32_t pos) {
  for (int i = 0; i < s_count; i++) {
    if (s_books[i].id == id) {
      if (s_books[i].pos != pos) {
        s_books[i].pos = pos;
        s_books[i].pos_time = (uint32_t)time(NULL);
        persist_write_data(PKEY_BOOK_BASE + i, &s_books[i], sizeof(Book));
      }
      break;
    }
  }
  prv_reload();
}

// Opening a book moves it to the top of the list (the phone does the same).
void library_touch(int32_t id) {
  for (int i = 1; i < s_count; i++) {
    if (s_books[i].id != id) continue;
    Book b = s_books[i];
    memmove(&s_books[1], &s_books[0], sizeof(Book) * i);
    s_books[0] = b;
    prv_save_all();
    prv_reload();
    if (s_menu) menu_layer_set_selected_index(s_menu, MenuIndex(0, 0), MenuRowAlignTop, false);
    return;
  }
}

// The phone asks to open a book (picked in a catalog): it arrives right after the
// library update that contains it.
void library_open(int32_t id) {
  Book *b = library_find(id);
  if (!b) return;
  toast_hide();
  reader_open(b);
}

// ---------------------------------------------------------------- status

static void prv_clear_status(void *ctx) {
  s_status_timer = NULL;
  s_status[0] = '\0';
  if (s_menu) layer_mark_dirty(menu_layer_get_layer(s_menu));
  browse_refresh();
}

void ui_set_status(const char *text) {
  strncpy(s_status, text ? text : "", STATUS_LEN - 1);
  s_status[STATUS_LEN - 1] = '\0';
  if (s_status_timer) app_timer_cancel(s_status_timer);
  s_status_timer = s_status[0] ? app_timer_register(8000, prv_clear_status, NULL) : NULL;
  if (s_menu) layer_mark_dirty(menu_layer_get_layer(s_menu));
  browse_refresh();
}

const char *ui_status(void) { return s_status; }

// ---------------------------------------------------------------- sync from phone

void library_on_message(int32_t cmd, DictionaryIterator *iter) {
  if (cmd == CMD_LIB_BEGIN) {
    s_sync_count = 0;
  } else if (cmd == CMD_LIB_ITEM) {
    if (s_sync_count >= MAX_BOOKS) return;
    int n = s_sync_count++;
    Book *b = &s_sync[n];
    memset(b, 0, sizeof(Book));
    b->id = dict_int(iter, MESSAGE_KEY_Id, 0);
    b->total = dict_int(iter, MESSAGE_KEY_Total, 0);
    b->pos = dict_int(iter, MESSAGE_KEY_Offset, 0);
    b->pos_time = (uint32_t)dict_int(iter, MESSAGE_KEY_Time, 0);
    dict_str(iter, MESSAGE_KEY_Title, b->title, TITLE_LEN);
    dict_str(iter, MESSAGE_KEY_Sub, b->author, AUTHOR_LEN);
    // Newest position wins; on a tie keep what the watch has. A watch position with
    // no time (from before times were kept) defers to the phone.
    Book *old = library_find(b->id);
    s_sync_watch_newer[n] = false;
    if (old && old->pos_time > 0 && old->pos_time >= b->pos_time) {
      s_sync_watch_newer[n] = old->pos_time > b->pos_time || old->pos != b->pos;
      b->pos = old->pos;
      b->pos_time = old->pos_time;
    }
    if (b->pos > b->total) b->pos = 0;
  } else if (cmd == CMD_LIB_END) {
    memcpy(s_books, s_sync, sizeof(Book) * s_sync_count);
    s_count = s_sync_count;
    prv_save_all();
    // Tell the phone about reading done while it wasn't connected.
    for (int i = 0; i < s_count; i++) {
      if (s_sync_watch_newer[i]) comm_send_ex(CMD_SAVE_POS, s_books[i].id, s_books[i].pos, 0, s_books[i].pos_time, NULL);
    }
    prv_reload();
  }
}

// ---------------------------------------------------------------- delete confirm

static void prv_confirm_yes(ClickRecognizerRef rec, void *ctx) {
  comm_send(CMD_DELETE, s_confirm_id, 0, 0);
  ui_set_status("Removing...");
  window_stack_remove(s_confirm_window, true);
}

static void prv_confirm_no(ClickRecognizerRef rec, void *ctx) {
  window_stack_remove(s_confirm_window, true);
}

static void prv_confirm_click_config(void *ctx) {
  window_single_click_subscribe(BUTTON_ID_SELECT, prv_confirm_yes);
  window_single_click_subscribe(BUTTON_ID_DOWN, prv_confirm_no);
}

static void prv_confirm_load(Window *w) {
  Layer *root = window_get_root_layer(w);
  GRect b = layer_get_bounds(root);
  s_icon_check = gbitmap_create_with_resource(RESOURCE_ID_IMAGE_ACTION_CHECK);
  s_icon_cross = gbitmap_create_with_resource(RESOURCE_ID_IMAGE_ACTION_CROSS);
  s_confirm_bar = action_bar_layer_create();
  action_bar_layer_set_background_color(s_confirm_bar, GColorBlack);  // icons are white
  action_bar_layer_set_click_config_provider(s_confirm_bar, prv_confirm_click_config);
  action_bar_layer_set_icon(s_confirm_bar, BUTTON_ID_SELECT, s_icon_check);
  action_bar_layer_set_icon(s_confirm_bar, BUTTON_ID_DOWN, s_icon_cross);
  action_bar_layer_add_to_window(s_confirm_bar, w);

  int16_t text_w = b.size.w - ACTION_BAR_WIDTH - 12;
  s_confirm_text = text_layer_create(GRect(6, b.size.h / 2 - 60, text_w, 120));
  text_layer_set_font(s_confirm_text, fonts_get_system_font(FONT_KEY_GOTHIC_24_BOLD));
  text_layer_set_overflow_mode(s_confirm_text, GTextOverflowModeTrailingEllipsis);
  text_layer_set_text(s_confirm_text, s_confirm_buf);
  layer_add_child(root, text_layer_get_layer(s_confirm_text));
}

static void prv_confirm_unload(Window *w) {
  text_layer_destroy(s_confirm_text);
  action_bar_layer_destroy(s_confirm_bar);
  gbitmap_destroy(s_icon_check);
  gbitmap_destroy(s_icon_cross);
  window_destroy(s_confirm_window);
  s_confirm_window = NULL;
}

static void prv_confirm_delete(const Book *b) {
  if (s_confirm_window) return;
  s_confirm_id = b->id;
  snprintf(s_confirm_buf, sizeof(s_confirm_buf), "Remove from library?\n%s", b->title);
  s_confirm_window = window_create();
  window_set_window_handlers(s_confirm_window, (WindowHandlers){
    .load = prv_confirm_load, .unload = prv_confirm_unload });
  window_stack_push(s_confirm_window, true);
}

// ---------------------------------------------------------------- menu

static uint16_t prv_num_sections(MenuLayer *m, void *ctx) { return 2; }

static uint16_t prv_num_rows(MenuLayer *m, uint16_t section, void *ctx) {
  if (section == 0) return s_count > 0 ? s_count : 1;
  return 2;
}

static int16_t prv_header_height(MenuLayer *m, uint16_t section, void *ctx) {
  return MENU_CELL_BASIC_HEADER_HEIGHT;
}

static void prv_draw_header(GContext *ctx, const Layer *cell, uint16_t section, void *data) {
  if (section == 0) {
    menu_cell_basic_header_draw(ctx, cell, s_status[0] ? s_status : "Library");
  } else {
    menu_cell_basic_header_draw(ctx, cell, "Add books");
  }
}

static bool prv_finished(const Book *b) {
  return b->total > 0 && b->total - b->pos <= MAX(1500, b->total / 100);
}

static void prv_draw_row(GContext *ctx, const Layer *cell, MenuIndex *idx, void *data) {
  if (idx->section == 0) {
    if (s_count == 0) {
      menu_cell_basic_draw(ctx, cell, "No books yet", "Use Get books below", NULL);
      return;
    }
    Book *b = &s_books[idx->row];
    char sub[AUTHOR_LEN + 16];
    if (prv_finished(b)) {
      snprintf(sub, sizeof(sub), "%s%sFinished", b->author, b->author[0] ? " - " : "");
      ui_draw_badge_row(ctx, cell, b->title, sub);
      return;
    }
    int pct = b->total > 0 ? (int)((int64_t)b->pos * 100 / b->total) : 0;
    snprintf(sub, sizeof(sub), "%s%s%d%%", b->author, b->author[0] ? " - " : "", pct);
    menu_cell_basic_draw(ctx, cell, b->title, sub, NULL);
  } else if (idx->row == 0) {
    menu_cell_basic_draw(ctx, cell, "Get books", "Gutenberg, Calibre, OPDS", NULL);
  } else {
    menu_cell_basic_draw(ctx, cell, "Sync with phone", "Refresh library", NULL);
  }
}

static void prv_select(MenuLayer *m, MenuIndex *idx, void *ctx) {
  if (idx->section == 0) {
    if (s_count > 0) reader_open(&s_books[idx->row]);
  } else if (idx->row == 0) {
    browse_open();
  } else {
    ui_set_status("Syncing...");
    comm_send(CMD_SYNC, 0, 0, 0);
  }
}

static void prv_long_select(MenuLayer *m, MenuIndex *idx, void *ctx) {
  if (idx->section == 0 && s_count > 0) prv_confirm_delete(&s_books[idx->row]);
}

static void prv_window_load(Window *w) {
  Layer *root = window_get_root_layer(w);
  s_menu = menu_layer_create(layer_get_bounds(root));
  menu_layer_set_callbacks(s_menu, NULL, (MenuLayerCallbacks){
    .get_num_sections = prv_num_sections,
    .get_num_rows = prv_num_rows,
    .get_header_height = prv_header_height,
    .draw_header = prv_draw_header,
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

static void prv_window_unload(Window *w) {
  menu_layer_destroy(s_menu);
  s_menu = NULL;
}

void library_init(void) {
  prv_load_all();
  s_window = window_create();
  window_set_window_handlers(s_window, (WindowHandlers){
    .load = prv_window_load, .unload = prv_window_unload });
  window_stack_push(s_window, true);
}

void library_deinit(void) {
  window_destroy(s_window);
}
