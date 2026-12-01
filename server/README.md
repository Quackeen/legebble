# Legebble server

A small, dependency-free Node server that turns a folder of books into a library for the
[Legebble](../README.md) Pebble app, and an OPDS catalog for any reader app. Run it on a home
server, NAS or Raspberry Pi with Docker.

## Quick start

```bash
docker run -d --name legebble-server -p 8098:8098 \
  -v /path/to/books:/books:ro -v legebble-data:/data -v legebble-cache:/cache \
  ghcr.io/quackeen/legebble-server:latest
```

Or with Docker Compose: copy [`compose.example.yml`](compose.example.yml) and
[`.env.example`](.env.example) (as `.env`, with `BOOKS_DIR` set), then `docker compose -f compose.example.yml up -d`.

In the watch app's settings, add a **Legebble server** source: `http://YOUR-SERVER:8098/pebble`.

The server has no accounts of its own. Keep it on your home network or a VPN such as Tailscale, or
set `LEGEBBLE_AUTH=user:password` for HTTP basic auth (and enter the same login in the app).

## What you get

| URL | For |
|---|---|
| `/` | Web page: what you're reading, plus the whole library with download links |
| `/pebble` | **Legebble watch app**: Recently added · Authors · Titles A–Z · Folders · All books · search |
| `/opds` | **Reader apps** (PocketBook, KOReader, …): original files, covers, search |
| `/book/<id>/info`, `/book/<id>/clean` | Reading text for the watch (length, chapters; byte ranges) |
| `/progress` | Reading positions, bookmarks and the shelf, synced by the watch app (newest wins) |
| `/health`, `/rescan` | Status; start a rescan in the background (it also rescans every 30 minutes) |

- **Cache:** converted text and file metadata live in `/cache`; a rescan only opens new or changed
  files and deletes conversions no book uses any more.
- **Formats:** EPUB, MOBI, AZW3 (including Kindle's HUFF/CDIC compression), FB2 and TXT are
  converted in-process; PDF with `pdftotext` (included in the image), with paragraphs rebuilt.
  Image-only PDFs report "No text in PDF". Converted text is cached in `/cache`.
- **Chapters** come from the EPUB table of contents, MOBI/AZW3 headings or page breaks, and
  "Chapter 7"-style headings in PDF/TXT.
- **Library layout:** works with a flat folder or one folder per book (`Title by Author/`), reads
  Calibre-style `metadata.opf` when present, groups several formats of the same book, handles
  collection folders, and ignores small side files such as notes. Hidden folders, `#recycle` and
  `@eaDir` are skipped.
- **Progress** (positions, bookmarks, the shelf of started books) is stored in
  `/data/progress.json`.

## Settings

| Variable | Default | |
|---|---|---|
| `BOOKS_DIR` (compose) / `/books` mount | — | Your books folder (mounted read-only) |
| `LIBRARY_NAME` | `Legebble Library` | Shown in catalogs and on the web page |
| `LEGEBBLE_AUTH` | none | `user:password` for HTTP basic auth |
| `RESCAN_MINUTES` | `30` | How often to look for new books (0 = only at start) |
| `PORT` | `8098` | Port inside the container |

## Build it yourself

`compose.yml` builds from this folder instead of pulling the image. The Dockerfile expects the
app's shared parsing modules in `./shared`: `deploy.sh` copies them there (see
`deploy.env.example`), or copy `src/pkjs/{books,text,zip,inflate}.js` yourself.

## Develop

```bash
BOOKS_DIR=/path/to/books CACHE_DIR=/tmp/lcache DATA_DIR=/tmp/ldata node server.js   # pdftotext on PATH for PDFs
node test/test_server.js
```

The EPUB/HTML/text parsing is shared with the phone app (`../src/pkjs`). `lib/shared.js` loads it
from there in the repo, and from `./shared` in a deployed copy or the Docker image.
