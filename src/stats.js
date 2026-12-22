// =========================================================================
// STATISTICS CALCULATION & PERSISTENCE (localStorage)
// =========================================================================
const STORAGE_PREFIX = 'sacapp_progress_v1:';
const LAST_PACK_KEY = 'sacapp_last_pack_v1';

export function computePackStats(puzzles, currentStreak = 0, longestStreak = 0) {
  const total = puzzles.length;
  let green = 0;
  let yellow = 0;
  let red = 0;

  for (const p of puzzles) {
    if (p.resultStatus === 'clean') green++;
    else if (p.resultStatus === 'yellow') yellow++;
    else if (p.resultStatus === 'red') red++;
  }

  const completed = green + yellow + red;
  const unsolved = total - completed;
  const completedPct = total > 0 ? (completed / total) * 100 : 0;
  const correctPct = completed > 0 ? (green / completed) * 100 : 0;
  const mistakesPct = completed > 0 ? (yellow / completed) * 100 : 0;
  const failedPct = completed > 0 ? (red / completed) * 100 : 0;

  return {
    total,
    completed,
    unsolved,
    green,
    yellow,
    red,
    completedPct,
    correctPct,
    mistakesPct,
    failedPct,
    currentStreak,
    longestStreak: Math.max(longestStreak, currentStreak),
  };
}

export function formatPct(value) {
  if (!Number.isFinite(value) || value <= 0) return '0%';
  if (value >= 100) return '100%';
  const rounded = Math.round(value * 10) / 10;
  return Number.isInteger(rounded) ? `${rounded}%` : `${rounded.toFixed(1)}%`;
}

export function loadPackProgress(packId) {
  if (!packId) return null;
  try {
    const raw = window.localStorage.getItem(`${STORAGE_PREFIX}${packId}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

export function savePackProgress(packId, { streak, longestStreak, lastPuzzleId, puzzles }) {
  if (!packId) return;
  try {
    const puzzleMap = {};
    for (const p of puzzles) {
      if (p.resultStatus !== 'unsolved' || p.failed) {
        puzzleMap[p.id] = {
          resultStatus: p.resultStatus,
          failed: Boolean(p.failed),
        };
      }
    }
    const payload = {
      streak: Number(streak) || 0,
      longestStreak: Math.max(Number(longestStreak) || 0, Number(streak) || 0),
      lastPuzzleId: lastPuzzleId || null,
      puzzles: puzzleMap,
    };
    window.localStorage.setItem(`${STORAGE_PREFIX}${packId}`, JSON.stringify(payload));
  } catch {
    // Ignore storage quota / private mode errors
  }
}

export function clearPackProgress(packId) {
  if (!packId) return;
  try {
    window.localStorage.removeItem(`${STORAGE_PREFIX}${packId}`);
  } catch {
    // Ignore storage errors
  }
}

export function applySavedPackProgress(saved, puzzles) {
  const streak = saved?.streak || 0;
  const longestStreak = Math.max(saved?.longestStreak || 0, streak);
  let migrated = false;

  if (saved?.puzzles && typeof saved.puzzles === 'object') {
    for (const p of puzzles) {
      let entry = saved.puzzles[p.id];
      if (!entry && p.legacyId && saved.puzzles[p.legacyId]) {
        entry = saved.puzzles[p.legacyId];
        migrated = true;
      }
      if (entry) {
        if (['unsolved', 'clean', 'yellow', 'red'].includes(entry.resultStatus)) {
          p.resultStatus = entry.resultStatus;
        }
        p.failed = Boolean(entry.failed);
      }
    }
  }

  let startIndex = 0;
  if (saved?.lastPuzzleId && puzzles.length > 0) {
    let found = puzzles.findIndex(p => p.id === saved.lastPuzzleId);
    if (found === -1) {
      found = puzzles.findIndex(p => p.legacyId && p.legacyId === saved.lastPuzzleId);
      if (found !== -1) migrated = true;
    }
    if (found !== -1) startIndex = found;
  }

  return { streak, longestStreak, startIndex, migrated };
}

export function loadLastPackId() {
  try {
    const id = window.localStorage.getItem(LAST_PACK_KEY);
    return id || null;
  } catch {
    return null;
  }
}

export function saveLastPackId(packId) {
  if (!packId) return;
  try {
    window.localStorage.setItem(LAST_PACK_KEY, packId);
  } catch {
    // Ignore storage quota / private mode errors
  }
}
