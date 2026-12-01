#include "reader_internal.h"

// The reader's SELECT menu: chapters, bookmarks, text and display settings,
// speed reading, skipping around.

static Window *s_window;
static MenuLayer *s_menu;

enum { RM_CHAPTERS, RM_BOOKMARKS, RM_FONT, RM_THEME, RM_INDENT, RM_LIGHT, RM_RSVP, RM_FWD, RM_BACK, RM_START, RM_COUNT };

static uint16_t prv_rows(MenuLayer *m, uint16_t s, void *ctx) { return RM_COUNT; }

static void prv_draw(GContext *ctx, const Layer *cell, MenuIndex *idx, void *data) {
  char sub[32];
  switch (idx->row) {
    case RM_CHAPTERS:
      if (g_rd.chap_count) snprintf(sub, sizeof(sub), "%d in this book", g_rd.chap_count);
      else snprintf(sub, sizeof(sub), "Hold UP/DOWN to skip");
      menu_cell_basic_draw(ctx, cell, "Chapters", sub, NULL);
      break;
    case RM_BOOKMARKS: menu_cell_basic_draw(ctx, cell, "Bookmarks", "Hold SELECT to add", NULL); break;
    case RM_FONT: menu_cell_basic_draw(ctx, cell, "Text size", FONT_NAMES[g_rd.font_idx], NULL); break;
    case RM_THEME: menu_cell_basic_draw(ctx, cell, "Theme", THEME_NAMES[g_rd.theme], NULL); break;
    case RM_INDENT: menu_cell_basic_draw(ctx, cell, "Paragraphs", g_rd.indent ? "Indented" : "Plain line breaks", NULL); break;
    case RM_LIGHT: menu_cell_basic_draw(ctx, cell, "Backlight", LIGHT_NAMES[g_rd.light_mode], NULL); break;
    case RM_RSVP:
      snprintf(sub, sizeof(sub), "One word at a time, %d wpm", rsvp_wpm());
      menu_cell_basic_draw(ctx, cell, "Speed reading", sub, NULL);
      break;
    case RM_FWD: menu_cell_basic_draw(ctx, cell, "Skip ahead", "+5% of book", NULL); break;
    case RM_BACK: menu_cell_basic_draw(ctx, cell, "Skip back", "-5% of book", NULL); break;
    case RM_START: menu_cell_basic_draw(ctx, cell, "Go to start", NULL, NULL); break;
  }
}

static void prv_select(MenuLayer *m, MenuIndex *idx, void *ctx) {
  int32_t step = g_rd.total / 20;
  switch (idx->row) {
    case RM_CHAPTERS:
      window_stack_remove(s_window, false);
      nav_open_toc(g_rd.id, g_rd.pos, g_rd.total);
      return;
    case RM_BOOKMARKS:
      window_stack_remove(s_window, false);
      nav_open_bookmarks(g_rd.id, g_rd.total);
      return;
    // Settings stay in the menu so you can keep cycling.
    case RM_FONT:
      rd_set_font(g_rd.font_idx + 1);
      rd_update_page();
      menu_layer_reload_data(m);
      return;
    case RM_THEME:
      rd_set_theme(g_rd.theme + 1);
      menu_layer_reload_data(m);
      return;
    case RM_INDENT:
      rd_set_indent(!g_rd.indent);
      menu_layer_reload_data(m);
      return;
    case RM_LIGHT:
      g_rd.light_mode = (g_rd.light_mode + 1) % LIGHT_MODES;
      persist_write_int(PKEY_LIGHT2, g_rd.light_mode);
      rd_light_apply();
      menu_layer_reload_data(m);
      return;
    case RM_RSVP:
      window_stack_remove(s_window, true);
      rsvp_start();
      return;
    case RM_FWD: rd_jump_to(MIN(g_rd.total > 0 ? g_rd.total - 1 : 0, g_rd.pos + step), true); break;
    case RM_BACK: rd_jump_to(MAX(0, g_rd.pos - step), true); break;
    case RM_START: rd_jump_to(0, false); break;
  }
  window_stack_remove(s_window, true);
}

static void prv_load(Window *w) {
  Layer *root = window_get_root_layer(w);
  s_menu = menu_layer_create(layer_get_bounds(root));
  menu_layer_set_callbacks(s_menu, NULL, (MenuLayerCallbacks){
    .get_num_rows = prv_rows, .draw_row = prv_draw, .select_click = prv_select });
#ifdef PBL_COLOR
  menu_layer_set_highlight_colors(s_menu, GColorBlack, GColorWhite);
#endif
  menu_layer_set_click_config_onto_window(s_menu, w);
  layer_add_child(root, menu_layer_get_layer(s_menu));
}

static void prv_unload(Window *w) {
  menu_layer_destroy(s_menu);
  s_menu = NULL;
  window_destroy(s_window);
  s_window = NULL;
}

void reader_menu_open(void) {
  if (s_window) return;
  s_window = window_create();
  window_set_window_handlers(s_window, (WindowHandlers){ .load = prv_load, .unload = prv_unload });
  window_stack_push(s_window, true);
}
