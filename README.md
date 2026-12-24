# FitTrack

A personal daily tracker for nutrition, workouts, sleep, and hydration. One codebase runs as a **desktop app**
(Windows, via Electron), a **mobile app** (installed to your phone's home screen
as a PWA), and a **web app** — all signed into one account, all kept in sync.

Everything here runs on free tiers: GitHub Pages for hosting, Firebase for the
account and database.


## FitTrack 3.0

A clean, light look with a green accent, a manual dark mode, and four tabs:
**Today**, **Food**, **Activity**, and **Trends**. One **Add** button (the
centre of the phone tab bar, the top of the desktop sidebar) logs food, quick
calories, water, sleep, or a workout from anywhere. Settings keeps goals,
weight, appearance, saved foods, and a JSON backup export out of the everyday
flow.

- **Today:** one number first, calories left, with macros underneath, three
  tiles for water, sleep, and movement, and the last foods eaten.
- **Food:** a meal diary with a + on every meal. **Quick calories** takes only
  a number and an optional name, and marks macros as untracked.
- **Activity:** water (8/16/24 oz shortcuts, a custom amount, an editable
  total), sleep (overnight and naps, saved to the wake-up day), and workouts.
  Sleep quality and notes, and workout calories, exercises, and notes, sit
  behind **More details** so the default form is two or three fields.
- **Trends:** calories, workouts, sleep, or water over seven or thirty days,
  with every recorded date in the history list below.
- **Settings:** goals, **Appearance** (Light or Dark), calorie-only view,
  workout calories, profile and weight, backup export, and **Saved foods**
  (new, edit, log, archive, restore, with the existing amount conversions and
  linked historical corrections).
- **Phone:** a bottom tab bar, dialogs that slide up as bottom sheets, touch
  targets of at least 44px, 16px inputs so iOS does not zoom, and pinch zoom
  left enabled. Every dialog takes focus, closes on Escape, and has labelled
  fields. Animations respect reduced-motion preferences.

The theme is a single optional `theme` field on the profile (`light` when
absent), so it follows the account across devices.

### Data compatibility

The five existing storage keys and environment namespaces are unchanged.
Existing profiles, foods, meal IDs, workout IDs, weight logs, and sleep logs
remain in their original stores. New preferences are optional profile fields;
missing sleep/workout goals use display defaults until a goal is saved.
Calorie-only entries add `nutritionMode: 'calories'`; workout details are
optional fields on existing workout records. Sleep deletion keeps the record
with a revisioned `deleted` flag, so a stale device cannot resurrect it. Undo
creates a newer revision. Existing day-level deletion tombstones still handle
food/workout removals. No account, session, or diary reset is performed.

### Update the installed Windows app

`npm run update:installed` tests and packages both live and dev assets, then
updates the designated installation at
`C:\Users\henry\AppData\Local\Programs\FitTrack\FitTrack.exe`.
The installer verifies configuration and checksums, backs up the existing code
archive, atomically replaces only that archive, and reopens the executable.
It retains the original app origin and Electron profile. This local release
does not publish to GitHub Pages.

### Verification

`npm test` runs nutrition, health-log validation, sync reconciliation,
revision/deletion, and installed-origin tests. With Playwright on NODE_PATH
(or locally installed), run:

`node tests/browser-smoke.cjs` — saved foods, conversions, historical
corrections, archive/restore, undo, and layout.

`node tests/revamp-smoke.cjs` — walks every button and control: the four tabs,
the Add sheet, Today, Food, Activity, Trends, Settings, saved foods, the theme
switch, date controls, preserved legacy records, persistence, five widths,
44px touch targets, keyboard dismissal, reduced motion, and first-run setup. Tests fulfill assets locally
and replace account configuration with an empty fixture; they never sign into
or write to the user's account. Set PLAYWRIGHT_CHANNEL to chrome or msedge.

`tests/firebase-smoke.cjs` — two browsers against the local Firebase emulators
and the real security rules: sign-up, live updates both ways, simultaneous and
offline edits, large diaries, and the Apple Health inbox. Run it with
`npx firebase-tools emulators:exec --project demo-fittrack "node tests/firebase-smoke.cjs"`
after `node build.js`. It needs Java and never touches the real project.

`node tests/desktop-smoke.cjs` — the packaged Electron shell, original origin,
live/dev assets, and isolated storage across restarts. Run after packaging.


---

## How it fits together

```
index.html ──┬─> Electron  ──> FitTrack.exe        (desktop)
             ├─> build.js  ──> GitHub Pages        (web + installable mobile PWA)
             └─> sync.js   ──> cloud.js ──> Firebase (account + cross-device sync)
```

The app UI lives in `index.html`, with shared nutrition logic in `food-model.js`,
health-log validation in `health-model.js`, and the visual theme in `theme.css`. `build.js` precompiles the JSX
with esbuild so the browser never has to load a 3MB Babel compiler — which is
the difference between an instant load and a two-second white screen on a phone.

### Live and dev

Both environments deploy to the same Pages site:

| | URL | Branch | Data |
|---|---|---|---|
| **Live** | `/` | `main` | your real data |
| **Dev** | `/dev/` | `dev` | a separate sandbox |

They share one Firebase project but write to different documents (an `env` level),
so **nothing you do in dev can touch your live data**. The dev build is
unmistakable: a purple banner across the top and a violet accent colour.

Switching:

- **In the app** — the sync pill in the top bar → *Switch to Dev / Live*
- **On desktop** — <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>D</kbd> / <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>L</kbd>
- **Directly** — just open the `/dev/` URL

To test against realistic data, sign in on the dev build and use
**Copy live data into dev**. The copy only ever runs in that direction.

---

## First-time setup

### 1. Create the Firebase project

1. In the [Firebase console](https://console.firebase.google.com/), add a
   project on the free Spark plan (no card needed).
2. **Security → Authentication → Sign-in method**: enable **Email/Password**.
3. **Databases & Storage → Firestore → Create database**, in production mode.
   Then open its **Rules** tab, replace everything with
   [`firebase/firestore.rules`](firebase/firestore.rules), and **Publish**.
4. **Project settings → Your apps**: add a web app and copy its config values
   into [`config.js`](config.js), then commit.

> **Is it safe to commit that config to a public repo?** Yes. It only names the
> project. The security rules are what restrict every document to the signed-in
> user who owns it. Never commit a service account key, which bypasses them.

Once your own account exists, you can stop anyone else from creating one:
**Authentication → Settings → User actions**, and untick **Enable create**.

### 2. Turn on GitHub Pages

**Settings → Pages → Build and deployment → Source: GitHub Actions.**

Push to `main` and the workflow in
[`.github/workflows/deploy.yml`](.github/workflows/deploy.yml) publishes both
environments. Your app lands at `https://<username>.github.io/FitTrack/`.

Create a `dev` branch when you want dev to diverge from live. Until then, `/dev/`
is built from `main` so it is never a 404.

### 3. Install it

**Phone (iOS)** — open the URL in Safari (it must be Safari), then Share →
*Add to Home Screen*.

**Phone (Android)** — open in Chrome, then menu → *Install app*.

**Desktop** — either install the PWA from Chrome/Edge, or build the native app:

```bash
npm install
npm run build:desktop     # -> dist/
```

To make the desktop app update itself whenever you push, set `APP_URL` in
`config.js` to your Pages URL. It then loads the deployed build instead of its
bundled copy, and you never reinstall.

---

## Everyday workflow

```bash
npm start              # desktop app, live environment
npm run start:dev      # desktop app, dev environment

npm run build:pages    # build both environments into dist-pages/
npm run serve          # serve that build, incl. on your LAN for phone testing
```

Ship a change:

```bash
git checkout dev
# ...edit index.html...
git commit -am "try something"
git push                       # -> deploys to /dev/ only

git checkout main && git merge dev && git push   # -> goes live
```

### Other commands

| Command | What it does |
|---|---|
| `npm run vendor` | refresh `lib/` from `node_modules` |
| `npm run icons` | regenerate the PWA icons |
| `npm run build:web` | build the live environment only |
| `npm run build:web:dev` | build the dev environment only |

---

## How sync works

The app is **local-first**. Every write hits `localStorage` immediately and the
UI never waits on the network; cloud pushes are debounced ~1s in the background.
Changes from another device arrive over a Firestore listener, usually within a
second or two.

Storage is five JSON blobs — `ft_profile`, `ft_days`, `ft_library`,
`ft_weight_logs`, `ft_sleep_logs` — each kept as one Firestore document (split
into parts when it outgrows the 1 MiB limit). A separate small document records
when each blob last changed. Devices listen to that one and download a blob only
when its stamp moves, which keeps usage far inside the free plan. A write is
refused if another device saved first; the app then merges and tries again.

**Conflicts.** Merges are structural during both initial pulls and realtime
updates:

- `ft_days` merges per date, then meals and workouts by ID. Per-entry revisions
  decide conflicts between edited logs; deleted logs carry tombstones.
- Food records merge by stable ID and per-food `updatedAt`. Archive/restore is
  an edit, so an older copy does not resurrect archived foods.
- Weight and sleep arrays merge by ID; single-valued day fields use day recency.
- `ft_profile` is a small blob, so newest wins

Writes are held back until the first pull has reconciled with the server, so a
device that has been closed for a while cannot overwrite newer work on startup.
If that pull fails the app stays local-only and retries with a backoff, rather
than pushing a stale view of the world.

Failed pushes remain queued for reconciliation and retry. Unchanged saves do
not rewrite local storage or update timestamps.

**With no Firebase project configured**, all of this is inert: FitTrack behaves exactly
as it did before, saving to that one device.

---

## Layout

```
index.html                    app views, forms and React state
food-model.js                 unit conversion, food identity and nutrition resolution
health-model.js               sleep, calorie-only and workout validation
theme.css                     the whole look: light and dark tokens, layout, components
config.js                     Firebase web config + deployed URL
sync.js                       merging, retries, usage limits, environment handling
cloud.js                      the provider: Firebase auth and storage behind a small client
main.js                       Electron shell
build.js                      JSX precompile + PWA bundling
public/                       manifest, service worker, icons
firebase/firestore.rules      security rules, published in the Firebase console
firebase/sdk-entry.js         which parts of the Firebase SDK go into lib/
tools/                        icon generator, page assembler, dev server
.github/workflows/deploy.yml  builds both environments, publishes to Pages
```

## Food database and logging

- Use **Food database → New food** to enter nutrition for a label amount,
  such as **30 g**. Add equivalents for that same amount, such as **2 slices**
  or **1 scoop**. Weight units and US volume units convert within their own
  families automatically. Converting between weight, volume, and pieces
  requires an explicit food-specific equivalent.
- **Log food** offers recent foods and remembers the last amount used. Switching
  units preserves the amount eaten; editing the quantity changes the portion.
  A serving means the complete label amount (except when the label itself is
  expressed as multiple servings).
- Each saved-food log stores a `foodId`, `quantity`, and `unit`, plus a nutrition
  snapshot. Displayed nutrition is derived from the current food definition,
  using a single indexed pass through the diary. Changing a food's macros,
  label amount, or name updates all linked historical totals immediately.
  Diary dates and recorded quantities stay unchanged; no bulk history rewrite
  is needed for each database correction.
- The food editor previews the number of linked logs and days affected. It
  prevents removing conversions still used by those logs. For example, when
  changing a gram-based label to pieces, keep a gram equivalent for old logs.
- **Archive** removes a food from normal search while preserving its record and
  history. Enable **Archived** to restore it. Log deletion has an **Undo** action.
- Duplicate food names and invalid amounts/macros are rejected. Use distinct
  names for different brands or preparations. One-time entries can be saved
  without adding to the database and retain their own nutrition.

Existing logs are linked automatically only when their normalized food name
matches exactly one database record and their recorded amount can be converted.
Ambiguous or unparseable entries keep their saved nutrition and show as
unlinked. Edit one and choose **Link to a saved food**, then review the amount.
An unavailable record or conversion displays a review message and the stored
snapshot instead of guessing. Archived records continue to resolve normally.

All devices need the updated app to display derived historical nutrition.
Local storage keys are unchanged. Sync merges are client-side and are not a transactional
multi-user database protocol.

### Mobile updates

The installed phone app uses the GitHub Pages release. Open it while online to
get the latest version. If an update notice appears, finish the current entry
and choose **Reload app**. Closing and reopening the app also loads the latest
published screen. Keep the existing home-screen installation so its local data
and sign-in remain available.

App scripts and styles have versioned URLs, and live/dev offline caches are
isolated. A new offline bundle activates only after its required files download
successfully. `node tests/pwa-smoke.cjs` checks updates, offline reload/logging,
and separate live/dev caches after `npm run build:pages`.

### Verification commands

`npm test` runs unit and sync regression tests. `npm run build:pages` builds the
live and dev bundles. With Playwright and a Chromium browser installed,
`node tests/browser-smoke.cjs` runs isolated browser checks against `dist-web`;
set `PLAYWRIGHT_CHANNEL` to change its default browser (`msedge`). It uses
synthetic local data with cloud configuration disabled, and checks logging,
unit conversion, historical corrections, reload, archive/restore, undo, food
creation, and responsive layouts.
