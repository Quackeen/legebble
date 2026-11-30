# Legebble

A lightweight e-reader for Pebble watches. Point it at your own book library (Calibre,
Calibre-Web, Kavita, Komga, any OPDS catalog, a web folder) or Project Gutenberg, pick a book on
your wrist and read it a page at a time.

Works on Pebble 2, Pebble 2 Duo, Pebble Time and Pebble Time 2, with iPhone and Android.

- **Your library, your servers:** sources are configured in the app's settings. Nothing goes
  through a third party.
- **Comfortable reading:** pages sized to your screen, four text sizes, night mode, chapters with
  "minutes left in chapter" (it learns your reading speed), bookmarks, speed reading (one word at a
  time), and a backlight that stays on while you read.
- **Optional self-hosted server:** run the small [Legebble server](server/README.md) next to your
  books to read PDF, MOBI and AZW3 too, open books straight from your library without importing,
  and sync reading progress and bookmarks across phones.

## Using it

Install the app, open its **settings** in the Pebble phone app, and pick **+ Add a source**:

| Source | URL | Where to find it |
|---|---|---|
| Calibre (desktop) | `http://YOUR-SERVER:8080/opds` | Calibre → Connect/share → Start Content server |
| Calibre-Web | `http://YOUR-SERVER:8083/opds` | Admin settings → enable the OPDS feed; use your Calibre-Web login |
| Kavita | `http://YOUR-SERVER:5000/api/opds/YOUR-API-KEY` | Settings → 3rd Party Clients → OPDS URL |
| Komga | `http://YOUR-SERVER:25600/opds/v1.2/catalog` | Your Komga login (EPUBs only) |
| Legebble server | `http://YOUR-SERVER:8098/pebble` | See [server/](server/README.md) |
| Web folder | `http://YOUR-SERVER:8000/books/` | Any web server listing .epub/.txt/.fb2 files (nginx, Apache, NAS file servers) |
| Other OPDS catalog | any | Most ebook servers offer one |

Project Gutenberg is always available, and you can paste links to EPUB, TXT, FB2 or web articles in
the settings to import them. Usernames and passwords stay on your phone and are only sent to their
own server.

On the watch, **Get books** lists your sources. Pick a book and it opens. It's then in your
**Library** with your place saved.

| Where | Button | Action |
|---|---|---|
| Library | Select / hold Select | Open / remove from library |
| Reader | Down / Up | Next / previous page |
| Reader | Hold Down / hold Up | Next chapter / start of this chapter (again: previous) |
| Reader | Hold Select | Bookmark this page |
| Reader | Select | Menu: chapters, bookmarks, text size, night mode, backlight, speed reading, skip ±5% |
| Speed reading | Select / Up / Down / Back | Pause-play / faster / slower / back to pages |

**Formats:** EPUB, TXT, FB2 and HTML everywhere. PDF, MOBI and AZW3 need a Legebble server, which
converts them.

## How it works

```
  Your library                    Phone (Pebble app)                 Watch
  ───────────────────             ──────────────────────────         ─────────────────────────
  OPDS / web folder  ── book ──►  download, convert to text,  ──►    pages, chapters, menus;
  / Gutenberg                     keep a copy                        holds a window of text
                                                                     (readable offline)
  Legebble server    ── text ──►  stream byte ranges, cache   ──►
  (converts, keeps                the book being read
   shelf + progress)  ◄─ progress, bookmarks, shelf ─
```

The watch has about 64 KB of memory, so it only ever holds a window of the book and fetches the
next one before you get there.

- **Without a server:** the phone converts the book and keeps it.
- **With a Legebble server:** the server is the library. Books you start are kept on its shelf,
  shared by every phone you use, and positions and bookmarks are stored there.

## Self-hosting the server

```bash
docker run -d --name legebble-server -p 8098:8098 \
  -v /path/to/books:/books:ro -v legebble-data:/data -v legebble-cache:/cache \
  ghcr.io/quackeen/legebble-server:latest
```

Then add `http://YOUR-SERVER:8098/pebble` as a **Legebble server** source. Details, Docker
Compose and options are in [server/README.md](server/README.md). The same server also gives reader
apps like PocketBook or KOReader an OPDS catalog at `/opds`.

## Building

```bash
pipx install pebble-tool uv              # once
pebble sdk install latest                # once (needs node/npm on PATH)
pebble build                             # -> build/<folder>.pbw
pebble install --emulator emery          # Pebble Time 2; diorite = Pebble 2, flint = Pebble 2 Duo
pebble install --phone <PHONE_IP>        # with Developer Connection enabled in the Pebble app
```

## Tests

```bash
node test/test_parse.js         # inflate, EPUB, TXT, UTF-8, chapters
node test/test_opds.js          # OPDS feeds and web-folder listings
node test/test_storage.js       # phone storage under quota pressure
node server/test/test_server.js # server against a generated library
node test/test_settings.js      # settings page in a simulated browser (npm i jsdom first)

# With a server running (node server/server.js with BOOKS_DIR set):
node test/test_server_live.js http://localhost:8098   # walk the catalog like the watch
node test/test_sync.js http://localhost:8098          # progress sync between two phones
node test/test_shelf.js http://localhost:8098         # server shelf between two phones
```

## Layout

```
src/c/        watch app: main.c, comm.c (message queue), library.c, browse.c, reader.c
              (pages, chapters, speed reading, backlight), nav.c (chapter/bookmark lists),
              toast.c (pop-ups), legebble.h
src/pkjs/     phone side: index.js (protocol), shelf.js (server books), sync.js (progress),
              books.js (formats, EPUB), text.js (HTML -> text, chapters), zip.js, inflate.js,
              opds.js, dirlist.js (web folders), net.js, storage.js, config.js (settings page)
server/       Legebble server (Node, no dependencies): library scan, OPDS, conversion, progress
store/        Pebble app store listing (icons, description, publish script)
```

Some internal names (`LEGIBLE-TEXT`, `text/x-legible`, `legible:` progress keys) predate the
project's name and are kept for compatibility.

## License

[MIT](LICENSE)
