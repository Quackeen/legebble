#include "legebble.h"

// Full-screen pop-up for imports: a busy state that stays up while the phone
// works, then a checkmark (success) or cross (failure) that closes itself.
// Any button closes it early.

static Window *s_window;
static Layer *s_layer;
static AppTimer *s_timer;
static int s_kind;
static char s_title[32];
static char s_sub[TITLE_LEN];
static int s_dots;           // busy animation frame
static AppTimer *s_anim;

static void prv_close(void *ctx) {
  s_timer = NULL;
  if (s_window) window_stack_remove(s_window, true);
}

static void prv_animate(void *ctx) {
  s_anim = NULL;
  if (!s_window || s_kind != TOAST_BUSY) return;
  s_dots = (s_dots + 1) % 3;
  layer_mark_dirty(s_layer);
  s_anim = app_timer_register(400, prv_animate, NULL);
}

static void prv_draw(Layer *layer, GContext *ctx) {
  GRect b = layer_get_bounds(layer);
  graphics_context_set_fill_color(ctx, GColorWhite);
  graphics_fill_rect(ctx, b, 0, GCornerNone);

  GPoint c = GPoint(b.size.w / 2, b.size.h / 2 - 32);
  const int16_t r = 22;
  GColor ink = GColorBlack;
#ifdef PBL_COLOR
  if (s_kind == TOAST_OK) ink = GColorIslamicGreen;
  else if (s_kind == TOAST_FAIL) ink = GColorDarkCandyAppleRed;
#endif
  graphics_context_set_stroke_color(ctx, ink);
  graphics_context_set_fill_color(ctx, ink);
  graphics_context_set_stroke_width(ctx, 3);

  if (s_kind == TOAST_BUSY) {
    for (int i = 0; i < 3; i++) {
      GPoint p = GPoint(c.x - 16 + i * 16, c.y);
      if (i == s_dots) graphics_fill_circle(ctx, p, 6);
      else graphics_draw_circle(ctx, p, 5);
    }
  } else {
    graphics_fill_circle(ctx, c, r);
    graphics_context_set_stroke_color(ctx, GColorWhite);
    graphics_context_set_stroke_width(ctx, 4);
    if (s_kind == TOAST_OK) {
      graphics_draw_line(ctx, GPoint(c.x - 10, c.y + 1), GPoint(c.x - 3, c.y + 8));
      graphics_draw_line(ctx, GPoint(c.x - 3, c.y + 8), GPoint(c.x + 11, c.y - 7));
    } else {
      graphics_draw_line(ctx, GPoint(c.x - 8, c.y - 8), GPoint(c.x + 8, c.y + 8));
      graphics_draw_line(ctx, GPoint(c.x + 8, c.y - 8), GPoint(c.x - 8, c.y + 8));
    }
  }

  graphics_context_set_text_color(ctx, GColorBlack);
  int16_t y = c.y + r + 6;
  graphics_draw_text(ctx, s_title, fonts_get_system_font(FONT_KEY_GOTHIC_24_BOLD),
                     GRect(6, y, b.size.w - 12, 30), GTextOverflowModeTrailingEllipsis,
                     GTextAlignmentCenter, NULL);
  graphics_draw_text(ctx, s_sub, fonts_get_system_font(FONT_KEY_GOTHIC_18),
                     GRect(8, y + 28, b.size.w - 16, b.size.h - y - 30), GTextOverflowModeTrailingEllipsis,
                     GTextAlignmentCenter, NULL);
}

static void prv_any_click(ClickRecognizerRef r, void *ctx) { prv_close(NULL); }

static void prv_click_config(void *ctx) {
  window_single_click_subscribe(BUTTON_ID_SELECT, prv_any_click);
  window_single_click_subscribe(BUTTON_ID_UP, prv_any_click);
  window_single_click_subscribe(BUTTON_ID_DOWN, prv_any_click);
}

static void prv_load(Window *w) {
  Layer *root = window_get_root_layer(w);
  s_layer = layer_create(layer_get_bounds(root));
  layer_set_update_proc(s_layer, prv_draw);
  layer_add_child(root, s_layer);
}

static void prv_unload(Window *w) {
  if (s_timer) { app_timer_cancel(s_timer); s_timer = NULL; }
  if (s_anim) { app_timer_cancel(s_anim); s_anim = NULL; }
  layer_destroy(s_layer);
  s_layer = NULL;
  window_destroy(s_window);
  s_window = NULL;
}

void toast_hide(void) {
  if (s_window) window_stack_remove(s_window, false);
}

void toast_show(int kind, const char *title, const char *sub) {
  s_kind = kind;
  strncpy(s_title, title ? title : "", sizeof(s_title) - 1);
  s_title[sizeof(s_title) - 1] = '\0';
  strncpy(s_sub, sub ? sub : "", sizeof(s_sub) - 1);
  s_sub[sizeof(s_sub) - 1] = '\0';

  if (!s_window) {
    s_window = window_create();
    window_set_click_config_provider(s_window, prv_click_config);
    window_set_window_handlers(s_window, (WindowHandlers){ .load = prv_load, .unload = prv_unload });
    window_stack_push(s_window, true);
  } else {
    layer_mark_dirty(s_layer);
  }

  if (s_timer) app_timer_cancel(s_timer);
  // Busy stays up (with a safety timeout); results close themselves.
  s_timer = app_timer_register(kind == TOAST_BUSY ? 90000 : (kind == TOAST_OK ? 2000 : 3500), prv_close, NULL);
  if (kind == TOAST_BUSY) {
    if (!s_anim) s_anim = app_timer_register(400, prv_animate, NULL);
  } else if (kind == TOAST_OK) {
    vibes_short_pulse();
  } else {
    vibes_double_pulse();
  }
}
