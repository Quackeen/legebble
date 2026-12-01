#include "legebble.h"

// Small outgoing queue so requests aren't lost while the outbox is busy.
typedef struct { int32_t cmd, id, offset, arg; uint32_t time; char text[OUT_TEXT_LEN]; } OutMsg;

#define OUTQ 8
static OutMsg s_q[OUTQ];
static int s_q_len;
static bool s_busy;
static AppTimer *s_retry_timer;

static void prv_pump(void);

static void prv_retry(void *ctx) {
  s_retry_timer = NULL;
  prv_pump();
}

static void prv_schedule_retry(void) {
  if (!s_retry_timer) s_retry_timer = app_timer_register(500, prv_retry, NULL);
}

static void prv_pump(void) {
  if (s_busy || s_q_len == 0) return;
  DictionaryIterator *iter;
  if (app_message_outbox_begin(&iter) != APP_MSG_OK) {
    prv_schedule_retry();
    return;
  }
  OutMsg *m = &s_q[0];
  dict_write_int32(iter, MESSAGE_KEY_Cmd, m->cmd);
  dict_write_int32(iter, MESSAGE_KEY_Id, m->id);
  dict_write_int32(iter, MESSAGE_KEY_Offset, m->offset);
  // The argument is a length (text requests) or an index (everything else).
  dict_write_int32(iter, m->cmd == CMD_GET_TEXT ? MESSAGE_KEY_Length : MESSAGE_KEY_Index, m->arg);
  if (m->time) dict_write_int32(iter, MESSAGE_KEY_Time, (int32_t)m->time);
  if (m->text[0]) dict_write_cstring(iter, MESSAGE_KEY_Title, m->text);
  if (app_message_outbox_send() == APP_MSG_OK) {
    s_busy = true;
  } else {
    prv_schedule_retry();
  }
}

static void prv_pop(void) {
  if (s_q_len == 0) return;
  memmove(&s_q[0], &s_q[1], sizeof(OutMsg) * (s_q_len - 1));
  s_q_len--;
}

void comm_send_ex(int32_t cmd, int32_t id, int32_t offset, int32_t arg, uint32_t time, const char *text) {
  OutMsg msg = { .cmd = cmd, .id = id, .offset = offset, .arg = arg, .time = time };
  if (text) { strncpy(msg.text, text, sizeof(msg.text) - 1); msg.text[sizeof(msg.text) - 1] = '\0'; }
  // Newer requests of the same kind (text window, chapter list, position) replace queued ones.
  if (cmd == CMD_GET_TEXT || cmd == CMD_GET_TOC || cmd == CMD_SAVE_POS) {
    for (int i = s_busy ? 1 : 0; i < s_q_len; i++) {
      if (s_q[i].cmd == cmd && (cmd != CMD_SAVE_POS || s_q[i].id == id)) {
        s_q[i] = msg;
        prv_pump();
        return;
      }
    }
  }
  if (s_q_len == OUTQ) {
    memmove(&s_q[s_busy ? 1 : 0], &s_q[s_busy ? 2 : 1], sizeof(OutMsg) * (OUTQ - (s_busy ? 2 : 1)));
    s_q_len--;
  }
  s_q[s_q_len++] = msg;
  prv_pump();
}

void comm_send(int32_t cmd, int32_t id, int32_t offset, int32_t arg) {
  comm_send_ex(cmd, id, offset, arg, 0, NULL);
}

static void prv_sent(DictionaryIterator *iter, void *ctx) {
  s_busy = false;
  prv_pop();
  prv_pump();
}

static int s_fail_count;

static void prv_failed(DictionaryIterator *iter, AppMessageResult reason, void *ctx) {
  s_busy = false;
  if (++s_fail_count >= 3) {
    s_fail_count = 0;
    prv_pop();
    ui_set_status("Phone not connected");
  }
  prv_schedule_retry();
}

static void prv_received(DictionaryIterator *iter, void *ctx) {
  s_fail_count = 0;
  int32_t cmd = dict_int(iter, MESSAGE_KEY_Cmd, 0);
  if (cmd >= CMD_LIB_BEGIN && cmd <= CMD_LIB_END) {
    library_on_message(cmd, iter);
  } else if (cmd >= CMD_TEXT_BEGIN && cmd <= CMD_CHAPMAP) {
    reader_on_message(cmd, iter);
  } else if (cmd >= CMD_TOC_BEGIN && cmd <= CMD_BM_END) {
    nav_on_message(cmd, iter);
  } else if (cmd >= CMD_BROWSE_BEGIN && cmd <= CMD_BROWSE_END) {
    browse_on_message(cmd, iter);
  } else if (cmd == CMD_TOAST) {
    char title[32], sub[TITLE_LEN];
    dict_str(iter, MESSAGE_KEY_Title, title, sizeof(title));
    dict_str(iter, MESSAGE_KEY_Sub, sub, sizeof(sub));
    toast_show(dict_int(iter, MESSAGE_KEY_Kind, TOAST_OK), title, sub);
  } else if (cmd == CMD_OPEN) {
    library_open(dict_int(iter, MESSAGE_KEY_Id, 0));
  } else if (cmd == CMD_JUMP) {
    reader_jump_if_open(dict_int(iter, MESSAGE_KEY_Id, 0), dict_int(iter, MESSAGE_KEY_Offset, 0));
  } else if (cmd == CMD_STATUS) {
    char buf[STATUS_LEN];
    dict_str(iter, MESSAGE_KEY_Title, buf, sizeof(buf));
    ui_set_status(buf);
  }
}

void comm_init(void) {
  app_message_register_inbox_received(prv_received);
  app_message_register_outbox_sent(prv_sent);
  app_message_register_outbox_failed(prv_failed);
  uint32_t inbox = app_message_inbox_size_maximum();
  if (inbox > 2048) inbox = 2048;
  app_message_open(inbox, 256);
}
