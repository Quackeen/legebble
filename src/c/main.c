#include "legebble.h"

// Legebble - a lightweight e-reader for Pebble.
// Watch side: library, catalog browser, paginated reader.
// Phone side (src/pkjs): downloads, EPUB/TXT/HTML conversion, storage.

int main(void) {
  comm_init();
  library_init();
  app_event_loop();
  library_deinit();
  return 0;
}
