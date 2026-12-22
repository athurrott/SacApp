---
name: export-puzzle-pack
description: >-
  Use this skill when the user asks to create, add, export, or re-export chess
  sacrifice puzzle packs from PGN files using scripts/export_sacrifices.py and
  update packs/index.json.
---

# Export Puzzle Pack

Use this workflow for **both** adding brand-new puzzle packs and re-exporting existing packs in `SacApp`.

## Prerequisites
- Input PGN file(s) at any accessible path (commonly placed in `scripts/` or the parent directory — `--input` accepts any path, relative or absolute).
- Stockfish executable at `..\stockfish-windows-x86-64-universal.exe` (fallback check: `.\stockfish-windows-x86-64-universal.exe`).

## Steps

### 1. Inspect existing manifest & input PGN(s)
- Read `packs/index.json` to follow existing naming conventions (`<lastname>_sacrifices_white` / `<lastname>_sacrifices_black`) and check whether `--pack-id` already exists (re-export) or is new (append).
- Check the game count and sample `Event`, `White`, and `Black` headers in each input PGN so `--player` matches every intended game (case-insensitive substring match).
- Determine the metadata flags:
  - `--pack-id`: e.g., `kasparov_sacrifices_white` (lowercase, underscores)
  - `--pack-title`: e.g., `"Garry Kasparov — White Sacrifices"`
  - `--pack-description`: e.g., `"Find Kasparov's Sacrificial Blows & Multi-Move Combos"`
  - `--side`: `w` for White, `b` for Black (omit only for a combined pack)

### 2. Run `scripts/export_sacrifices.py` sequentially
Run one pack at a time so parallel jobs do not contend for CPU or race on `packs/index.json`.

```powershell
python scripts/export_sacrifices.py `
  --input <PGN_PATH> `
  --output-json packs/<PACK_ID>.json `
  --no-pgn `
  --stockfish ..\stockfish-windows-x86-64-universal.exe `
  --player <LAST_NAME> `
  --side <w|b> `
  --pack-id <PACK_ID> `
  --pack-title "<FULL_NAME> — <White|Black> Sacrifices" `
  --pack-description "Find <LAST_NAME>'s Sacrificial Blows & Multi-Move Combos"
```

- **Re-exporting an existing pack:** Add `--no-resume` so no stale checkpoint is reused.
- **Creating a new pack:** Omit `--no-resume` so an interrupted large run can resume from its `.checkpoint.jsonl` file.
- **Sandbox note on Windows:** If Stockfish lives outside the workspace (e.g., `..\stockfish-windows-x86-64-universal.exe`), running it inside the sandbox fails with `PermissionError: [WinError 5]`. Run the export command with `BypassSandbox: true` if needed, keeping validation and `npm run build` sandboxed.

`export_sacrifices.py` automatically writes the pack JSON and updates (or appends to) `packs/index.json` atomically with a UTC ISO `updatedAt` timestamp (`YYYY-MM-DDTHH:MM:SSZ`).

### 3. Validate exported pack(s) and `packs/index.json`
Confirm:
- No leftover `*.checkpoint.jsonl` files remain in `packs/`.
- `packs/index.json` is valid JSON, all previously existing packs remain intact and untouched, and each new/updated pack has the expected `id`, `title`, `description`, `count`, and UTC ISO `updatedAt`.
- Every puzzle in each exported JSON has:
  - A unique deterministic `sac_<10-hex>` `id` and a `legacyId`.
  - Non-empty `moves` and `movesUci` of equal length.
  - Clean `round` formatting (no `"Round Round"` or `"?"`).

### 4. Rebuild production bundle
Run:
```powershell
npm run build
```
Verify Vite succeeds cleanly and copies the updated JSON files into `dist/packs/`.

### 5. Report summary
- **For new packs:** Report game count, puzzle count, combo/passive/alt-move stats, and `updatedAt`.
- **For re-exports:** Also include the previous vs. new puzzle counts.
- Remind the user that committing and pushing both `packs/<PACK_ID>.json` and `packs/index.json` publishes the pack to the web app and Android Pack Manager.
