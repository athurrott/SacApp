# SacApp — Chess Sacrifice Puzzle Trainer

An interactive chess tactics trainer built around curated sacrificial puzzle packs (starting with Mikhail Tal's White and Black games from 1952–1992), bundled with **Vite** and wrapped with **Capacitor** for both **Web (GitHub Pages)** and **Android (phones & tablets)**.

## Features

* **Curated Puzzle Packs & GitHub Pack Manager:** Includes **Mikhail Tal — White Sacrifices** (233 puzzles) and **Mikhail Tal — Black Sacrifices** (125 puzzles), plus an in-app **Puzzle Packs** manager that checks GitHub for new/updated packs and caches installed packs locally in IndexedDB for offline play.
* **Smart Move Feedback & Promotion Chooser:** Records strong alternative moves (`altMoves`) via Stockfish MultiPV so good alternatives don't break your streak, with an inline pawn promotion picker.
* **Color-Coded Progress & Redo Queue:** Green (clean), Yellow (solved with mistakes), Red (hint/solution), with filter-aware Prev/Next navigation (**All**, **Unsolved**, **Redo**).
* **Post-Solve Analysis (100% Offline):** Unlocks **Explore** mode and bundled offline **Stockfish 10** analysis after finishing a puzzle.
* **Responsive Phone & Tablet App Shell:** Viewport-locked phone layout with thumb-zone controls and a slide-up Puzzle Browser drawer, switching automatically to a 2-column split layout on tablets and desktop.

## Project Structure

```text
SacApp/
├── index.html                  # Vite entry & modals (Stats, Pack Manager)
├── vite.config.js              # Bundles src/, copies root packs/ + offline Stockfish into dist/
├── capacitor.config.json       # Capacitor Android app config (com.athurrott.sacapp)
├── src/
│   ├── main.js                 # Trainer state, board controller, Pack Manager & UI
│   ├── styles.css              # Tailwind CSS + Chessground styles + app-shell & drawer
│   ├── engine.js               # Offline Stockfish Web Worker + JS fallback
│   ├── packs.js                # GitHub catalog check + IndexedDB offline pack store
│   ├── stats.js                # Per-pack statistics & last-pack persistence
│   └── native.js               # Capacitor Android bridge (Back button, StatusBar, Clipboard)
├── packs/
│   ├── index.json              # Puzzle pack manifest (read by app & GitHub catalog)
│   ├── tal_sacrifices_white.json
│   └── tal_sacrifices_black.json
├── android/                    # Native Capacitor Android Studio / Gradle project
├── .github/workflows/
│   ├── build-android.yml       # Builds downloadable SacApp-debug.apk on push to main
│   └── deploy-pages.yml        # Builds dist/ and deploys web app to GitHub Pages
└── scripts/
    └── export_sacrifices.py    # Offline Stockfish PGN → curated JSON pack generator
```

## Running Locally

```powershell
npm install
npm run dev
```

To test the production bundle locally:

```powershell
npm run build
npm run preview
```

## Building the Android `.apk`

### Option 1: Automatic Cloud Build via GitHub Actions (No Android Studio needed)
1. Push your changes to `main` on GitHub.
2. Open the **Actions** tab → **Build Android APK** → click the latest run → download the **`SacApp-debug-apk`** artifact and install `app-debug.apk` on your Android phone or tablet.

### Option 2: Local Build via Android Studio
Requires **Android Studio** (which bundles JDK 17 and the Android SDK):

```powershell
npm run android:sync
npm run android:open
```

Then in Android Studio, choose **Build → Build Bundle(s) / APK(s) → Build APK(s)** (or run `.\gradlew assembleDebug` inside `android/`).

## GitHub Pages Web Deployment

In your GitHub repository settings:
1. Go to **Settings → Pages**.
2. Under **Build and deployment → Source**, choose **GitHub Actions**.
3. Every push to `main` will automatically build `dist/` and publish the web version.

## Adding New Puzzle Packs

Requires Python 3.10+, `python-chess` (`pip install chess`), and a local Stockfish executable (ignored by git):

```powershell
python scripts/export_sacrifices.py `
  --input path/to/keres_white.pgn `
  --stockfish path/to/stockfish.exe `
  --player Keres --side w `
  --pack-id keres_sacrifices_white `
  --pack-title "Paul Keres — White Sacrifices" `
  --output-json packs/keres_sacrifices_white.json `
  --no-pgn
```

Push the generated `packs/*.json` and updated `packs/index.json` to GitHub—users on both Web and the Android `.apk` can install it immediately from **Puzzle Packs → Check for Packs**.
