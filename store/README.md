# Store listing

Everything the Pebble app store needs, ready for `store/publish.sh`.

| File | What |
|---|---|
| `icon-small.png` / `icon-large.png` | Store icons (48×48, 144×144) |
| `screenshots/` | Not made yet: a final polish step. Names must start with the platform (`emery_…`, `diorite_…`); use public-domain books |
| `description.txt` | Store description |
| `release-notes.txt` | Notes for this version |
| `publish.sh` | Builds and uploads as a draft |

The watch's launcher icon is `resources/images/menu_icon.png`.

## Before the first release

- [ ] Make the server image public: GitHub → Packages → `legebble-server` → Package settings →
      Change visibility → Public. The READMEs tell people to pull it. `publish.sh` checks this
      and stops if it's still private.
- [ ] Screenshots in `screenshots/`.

## Publishing

```bash
pebble login          # once; opens a browser sign-in
store/publish.sh      # uploads a draft
```

Then review the draft on the store and publish it there. To choose a category up front, run
`pebble publish` interactively once to see the list, or set `CATEGORY=<key> store/publish.sh`.
The category can also be changed on the store afterwards.

Before each new version, bump `version` in `package.json` and update `release-notes.txt`.
