#include "legebble.h"

// Drawing shared by the library and catalog lists.

// A filled circle with a checkmark ("in library", "finished").
void ui_draw_check_badge(GContext *ctx, GPoint c, bool highlighted) {
  GColor fg = highlighted ? GColorWhite : GColorBlack;
  graphics_context_set_fill_color(ctx, fg);
  graphics_fill_circle(ctx, c, 10);
  graphics_context_set_stroke_color(ctx, highlighted ? GColorBlack : GColorWhite);
  graphics_context_set_stroke_width(ctx, 3);
  graphics_draw_line(ctx, GPoint(c.x - 5, c.y), GPoint(c.x - 1, c.y + 4));
  graphics_draw_line(ctx, GPoint(c.x - 1, c.y + 4), GPoint(c.x + 5, c.y - 3));
  graphics_context_set_stroke_width(ctx, 1);
}

// Menu row like menu_cell_basic_draw, with a check badge on the right.
void ui_draw_badge_row(GContext *ctx, const Layer *cell, const char *title, const char *sub) {
  GRect b = layer_get_bounds(cell);
  bool hi = menu_cell_layer_is_highlighted(cell);
  graphics_context_set_text_color(ctx, hi ? GColorWhite : GColorBlack);
  int16_t text_w = b.size.w - 34;
  graphics_draw_text(ctx, title, fonts_get_system_font(FONT_KEY_GOTHIC_24_BOLD),
                     GRect(5, -4, text_w, 28), GTextOverflowModeTrailingEllipsis, GTextAlignmentLeft, NULL);
  if (sub && sub[0]) {
    graphics_draw_text(ctx, sub, fonts_get_system_font(FONT_KEY_GOTHIC_18),
                       GRect(5, 20, text_w, 22), GTextOverflowModeTrailingEllipsis, GTextAlignmentLeft, NULL);
  }
  ui_draw_check_badge(ctx, GPoint(b.size.w - 16, b.size.h / 2), hi);
}
