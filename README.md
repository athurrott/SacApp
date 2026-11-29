# SacApp — Chess Sacrifice Puzzle Trainer

An interactive chess tactics trainer built around curated sacrificial puzzle packs (starting with Mikhail Tal's White and Black games from 1952–1992), designed as a clean modular web app on the path to an Android app.

## Features

* **Curated Puzzle Packs:** Includes **Mikhail Tal — White Sacrifices** (233 puzzles) and **Mikhail Tal — Black Sacrifices** (125 puzzles), with automatic board orientation and animated opponent setup moves.
* **Smart Move Feedback:** Records strong alternative moves (`altMoves`) via Stockfish MultiPV so good alternative moves don't break your streak.
* **Color-Coded Progress & Redo Queue:**
  * **Green:** Solved with no mistakes or hints.
  * **Yellow:** Solved after one or more wrong moves.
  * **Red:** Solved with a hint or revealed via Show Solution.
  * Filter by **All**, **Unsolved**, or **Redo** (yellow + red).
* **Post-Solve Analysis:** Unlocks **Explore** mode (with full variation navigation) and in-browser **Stockfish** analysis only after a puzzle is finished.
* **Per-Pack Statistics:** Persisted in `localStorage` (Current Streak, Longest Streak, % Completed, % Correct, % Correct with Mistakes).

## Project Structure

```text
SacApp/
├── index.html                  # App layout & Statistics modal
├── styles.css                  # Dark theme, Chessground styles & Cburnett SVG pieces
├── app.js                      # Trainer state, board controller & UI rendering
├── engine.js                   # Stockfish Web Worker controller + JS fallback
├── stats.js                    # Per-pack statistics & localStorage persistence
├── packs/
│   ├── index.json              # Curated puzzle pack manifest
│   ├── tal_sacrifices_white.json
│   └── tal_sacrifices_black.json
└── scripts/
    └── export_sacrifices.py    # Offline Stockfish PGN → curated JSON pack generator
```

## Running Locally

Because the app uses ES modules and fetches local JSON packs, serve `SacApp/` over a local HTTP server instead of opening `index.html` via `file://`:

```powershell
cd SacApp
python -m http.server 8000
```

Then open `http://localhost:8000` in your browser (or publish directly with **GitHub Pages**).

## Generating New Puzzle Packs

Requires Python 3.10+, `python-chess` (`pip install chess`), and a local Stockfish executable (not committed to git).

```powershell
# Example: generate a White pack
python scripts/export_sacrifices.py `
  --input path/to/games.pgn `
  --stockfish path/to/stockfish.exe `
  --player Tal --side w `
  --pack-id tal_sacrifices_white `
  --pack-title "Mikhail Tal — White Sacrifices" `
  --output-json packs/tal_sacrifices_white.json `
  --no-pgn

# Example: generate a Black pack
python scripts/export_sacrifices.py `
  --input path/to/tal_black.pgn `
  --stockfish path/to/stockfish.exe `
  --player Tal --side b `
  --pack-id tal_sacrifices_black `
  --pack-title "Mikhail Tal — Black Sacrifices" `
  --output-json packs/tal_sacrifices_black.json `
  --no-pgn
```

When exporting into `packs/`, the script automatically registers or updates the pack entry in `packs/index.json`.

## Roadmap

* Migrate to **Vite + TypeScript** for offline bundling (local Stockfish WASM, bundled Tailwind/fonts, `chess.js`, `chessground`).
* Wrap with **Capacitor** for Android (`.apk` / `.aab`), swapping `stats.js` persistence to native storage and optimizing touch ergonomics.
