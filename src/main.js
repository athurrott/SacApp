import './styles.css';
import { Chess } from 'chess.js';
import { Chessground } from 'chessground';
import { ChessEngineController } from './engine.js';
import {
  computePackStats,
  formatPct,
  loadPackProgress,
  applySavedPackProgress,
  savePackProgress,
  clearPackProgress,
  loadLastPackId,
  saveLastPackId
} from './stats.js';
import {
  listInstalledPacks,
  fetchAvailableCatalog,
  installPack,
  uninstallPack,
  loadInstalledPackData,
  hasPackUpdate
} from './packs.js';
import {
  initNativeBridge,
  copyTextToClipboard
} from './native.js';

// =========================================================================
// 1. APPLICATION STATE & DOM REFERENCES
// =========================================================================
const state = {
  packs: [],
  catalogPacks: [],
  catalogRemoteAvailable: false,
  catalogChecked: false,
  catalogLoading: false,
  catalogError: null,
  installingPackIds: new Set(),
  currentPackId: null,
  currentPackPlayer: '',
  puzzles: [],
  currentIndex: 0,
  moveIndex: 0, // 0 = starting position, N = after N moves
  progressIndex: 0, // furthest puzzle ply reached while solving
  timeline: [], // [{ fen, san, lastMove }]
  status: 'solving', // 'solving' | 'solved' | 'revealed' | 'exploring'
  preExploreStatus: null,
  exploreTimeline: [], // [{ fen, san, lastMove }]
  exploreIndex: 0,
  streak: 0,
  longestStreak: 0,
  failedCurrent: false,
  usedHintCurrent: false,
  orientation: 'white',
  setupAnimTimer: null,
  replyTimer: null,
  wrongMoveTimer: null,
  pendingPromotion: null,
  activeHint: null,
  invalidCurrentPuzzle: false,
  packLoadSeq: 0,
  analysisUnlockedAt: 0,
  filter: 'all'
};

const dom = {
  headerBrandWrap: document.getElementById('header-brand-wrap'),
  headerRightWrap: document.getElementById('header-right-wrap'),
  collectionTitleDisplay: document.getElementById('collection-title-display'),
  collectionSubtitleDisplay: document.getElementById('collection-subtitle-display'),
  packSelectorWrap: document.getElementById('pack-selector-wrap'),
  packSelectorBtn: document.getElementById('pack-selector-btn'),
  packSelectorLabel: document.getElementById('pack-selector-label'),
  packSelectorChevron: document.getElementById('pack-selector-chevron'),
  packSelectorMenu: document.getElementById('pack-selector-menu'),
  boardStage: document.getElementById('board-stage'),
  solvingActions: document.getElementById('solving-actions'),
  analysisActions: document.getElementById('analysis-actions'),
  analysisPanels: document.getElementById('analysis-panels'),
  engineToggleBtn: document.getElementById('engine-toggle-btn'),
  engineIndicator: document.getElementById('engine-indicator'),
  engineStatusLabel: document.getElementById('engine-status-label'),
  enginePanel: document.getElementById('engine-panel'),
  engineEvalBadge: document.getElementById('engine-eval-badge'),
  engineNameTag: document.getElementById('engine-name-tag'),
  engineDepthTag: document.getElementById('engine-depth-tag'),
  enginePvText: document.getElementById('engine-pv-text'),
  evalBarContainer: document.getElementById('eval-bar-container'),
  evalBarWhite: document.getElementById('eval-bar-white'),
  explorationBanner: document.getElementById('exploration-banner'),
  exitExploreBtn: document.getElementById('exit-explore-btn'),
  boardEl: document.getElementById('chessground-board'),
  promotionOverlay: document.getElementById('promotion-overlay'),
  promotionMenu: document.getElementById('promotion-menu'),
  btnFlip: document.getElementById('btn-flip'),
  btnFirst: document.getElementById('btn-first'),
  btnPrev: document.getElementById('btn-prev'),
  btnNext: document.getElementById('btn-next'),
  btnLast: document.getElementById('btn-last'),
  btnCopyFen: document.getElementById('btn-copy-fen'),
  copyFenLabel: document.getElementById('copy-fen-label'),
  metaEvent: document.getElementById('meta-event'),
  metaDate: document.getElementById('meta-date'),
  metaRoundSep: document.getElementById('meta-round-sep'),
  metaRound: document.getElementById('meta-round'),
  metaComboBadge: document.getElementById('meta-combo-badge'),
  metaPlayers: document.getElementById('meta-players'),
  turnSwatch: document.getElementById('turn-swatch'),
  turnText: document.getElementById('turn-text'),
  puzzleFeedback: document.getElementById('puzzle-feedback'),
  feedbackIcon: document.getElementById('feedback-icon'),
  feedbackTitle: document.getElementById('feedback-title'),
  feedbackSubtitle: document.getElementById('feedback-subtitle'),
  puzzleProgressPill: document.getElementById('puzzle-progress-pill'),
  btnHint: document.getElementById('btn-hint'),
  btnSolution: document.getElementById('btn-solution'),
  btnExplore: document.getElementById('btn-explore'),
  exploreBtnLabel: document.getElementById('explore-btn-label'),
  btnPrevPuzzle: document.getElementById('btn-prev-puzzle'),
  btnNextPuzzle: document.getElementById('btn-next-puzzle'),
  solutionCard: document.getElementById('solution-card'),
  solutionMovesList: document.getElementById('solution-moves-list'),
  statCompletedPct: document.getElementById('stat-completed-pct'),
  statStreak: document.getElementById('stat-streak'),
  browserCount: document.getElementById('browser-count'),
  puzzleBrowserList: document.getElementById('puzzle-browser-list'),
  puzzleBrowserCard: document.getElementById('puzzle-browser-card'),
  puzzleDrawerBackdrop: document.getElementById('puzzle-drawer-backdrop'),
  openDrawerBtn: document.getElementById('open-drawer-btn'),
  closeDrawerBtn: document.getElementById('close-drawer-btn'),
  controlsScrollArea: document.querySelector('.controls-scroll-area'),
  // Stats Modal
  openStatsBtn: document.getElementById('open-stats-btn'),
  statsModal: document.getElementById('stats-modal'),
  closeStatsBtn: document.getElementById('close-stats-btn'),
  closeStatsFooterBtn: document.getElementById('close-stats-footer-btn'),
  resetStatsBtn: document.getElementById('reset-stats-btn'),
  statsPackName: document.getElementById('stats-pack-name'),
  modalCurrentStreak: document.getElementById('modal-current-streak'),
  modalLongestStreak: document.getElementById('modal-longest-streak'),
  modalCompletedPct: document.getElementById('modal-completed-pct'),
  modalCompletedCount: document.getElementById('modal-completed-count'),
  modalBarGreen: document.getElementById('modal-bar-green'),
  modalBarYellow: document.getElementById('modal-bar-yellow'),
  modalBarRed: document.getElementById('modal-bar-red'),
  modalGreenPct: document.getElementById('modal-green-pct'),
  modalGreenCount: document.getElementById('modal-green-count'),
  modalYellowPct: document.getElementById('modal-yellow-pct'),
  modalYellowCount: document.getElementById('modal-yellow-count'),
  modalRedPct: document.getElementById('modal-red-pct'),
  modalRedCount: document.getElementById('modal-red-count'),
  // Pack Manager Modal
  openPacksBtn: document.getElementById('open-packs-btn'),
  drawerPacksBtn: document.getElementById('drawer-packs-btn'),
  packsModal: document.getElementById('packs-modal'),
  closePacksBtn: document.getElementById('close-packs-btn'),
  closePacksFooterBtn: document.getElementById('close-packs-footer-btn'),
  packsModalStatus: document.getElementById('packs-modal-status'),
  packsSummaryPill: document.getElementById('packs-summary-pill'),
  refreshPacksBtn: document.getElementById('refresh-packs-btn'),
  refreshPacksIcon: document.getElementById('refresh-packs-icon'),
  refreshPacksLabel: document.getElementById('refresh-packs-label'),
  packsCatalogList: document.getElementById('packs-catalog-list'),
};

// =========================================================================
// 2. CHESSGROUND BOARD & ENGINE SETUP
// =========================================================================
function computeDests(chessOrFen) {
  const chess = typeof chessOrFen === 'string' ? new Chess(chessOrFen) : chessOrFen;
  const dests = new Map();
  for (const m of chess.moves({ verbose: true })) {
    let list = dests.get(m.from);
    if (!list) {
      list = [];
      dests.set(m.from, list);
    }
    if (!list.includes(m.to)) {
      list.push(m.to);
    }
  }
  return dests;
}

const cg = Chessground(dom.boardEl, {
  orientation: 'white',
  coordinates: true,
  animation: { enabled: true, duration: 180 },
  movable: {
    free: false,
    color: 'white',
    showDests: true,
    events: {
      after: handleUserMove
    }
  },
  drawable: {
    enabled: true,
    visible: true
  }
});

const engine = new ChessEngineController((info) => {
  if (!isAnalysisAvailable() || (info.fen && info.fen !== getActiveFen())) return;
  dom.engineNameTag.textContent = info.engineName;
  dom.engineDepthTag.textContent = `Depth ${info.depth}`;
  dom.engineEvalBadge.textContent = info.evalText;
  dom.engineEvalBadge.className = info.evalScore >= 0
    ? 'px-2 py-0.5 rounded bg-gray-100 text-gray-900 font-mono text-xs font-bold shrink-0'
    : 'px-2 py-0.5 rounded bg-gray-800 text-gray-100 border border-gray-600 font-mono text-xs font-bold shrink-0';

  if (info.pvUci && info.pvUci.length > 0 && info.fen) {
    const c = new Chess(info.fen);
    const sans = [];
    for (const uci of info.pvUci.slice(0, 7)) {
      try {
        const m = c.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] || undefined });
        if (m) sans.push(m.san);
        else break;
      } catch { break; }
    }
    dom.enginePvText.textContent = sans.join(' ') || info.pvUci.join(' ');
    const best = info.pvUci[0];
    if (best && best.length >= 4) {
      cg.setAutoShapes([{ orig: best.slice(0, 2), dest: best.slice(2, 4), brush: 'green' }]);
    }
  } else {
    dom.enginePvText.textContent = info.isMate ? 'Checkmate' : 'Game Over';
    cg.setAutoShapes([]);
  }

  let pct = 50;
  if (info.isMate) pct = info.evalScore > 0 ? 97 : 3;
  else {
    const clamped = Math.max(-1000, Math.min(1000, info.evalScore));
    pct = 50 + 46 * (2 / (1 + Math.exp(-0.004 * clamped)) - 1);
  }
  dom.evalBarWhite.style.height = `${pct.toFixed(1)}%`;
});

// =========================================================================
// 3. PUZZLE PACK LOADING & SOLVING LOGIC
// =========================================================================
function normalizePuzzles(puzzles) {
  return puzzles.map((p, idx) => ({
    ...p,
    turn: p.turn || (p.fen.split(' ')[1] === 'b' ? 'b' : 'w'),
    legacyId: p.legacyId || null,
    moves: [...(p.moves || [])],
    movesUci: Array.isArray(p.movesUci)
      ? [...p.movesUci]
      : (Array.isArray(p.moves_uci) ? [...p.moves_uci] : []),
    altMoves: p.altMoves || {},
    comments: [...(p.comments || [])],
    moveComments: p.moveComments || {},
    sourcePuzzlesCount: p.sourcePuzzlesCount ?? 1,
    title: p.title || `${idx + 1}. ${p.white} — ${p.black}`,
    resultStatus: 'unsolved', // 'unsolved' | 'clean' (green) | 'yellow' | 'red'
    failed: false
  }));
}

function getCurrentPuzzle() {
  return state.puzzles[state.currentIndex];
}

function getSolverColor(puzzle) {
  return puzzle && puzzle.turn === 'b' ? 'black' : 'white';
}

const NAME_SUFFIX_RE = /^(?:jr\.?|sr\.?|ii|iii|iv)$/i;

function extractLastName(rawName) {
  const cleaned = String(rawName || '').trim();
  if (!cleaned || /^[?.\-]+$/i.test(cleaned) || /^nn$/i.test(cleaned)) return '';
  if (cleaned.includes(',')) {
    return cleaned.split(',')[0].trim();
  }
  const parts = cleaned.split(/\s+/).filter(Boolean);
  while (parts.length > 1 && NAME_SUFFIX_RE.test(parts[parts.length - 1])) {
    parts.pop();
  }
  return parts.length > 0 ? parts[parts.length - 1] : '';
}

function getSolverLastName(puzzle) {
  const rawPlayer = puzzle ? (puzzle.turn === 'b' ? puzzle.black : puzzle.white) : '';
  return extractLastName(rawPlayer) || state.currentPackPlayer || '';
}

function updateEvalBarOrientation() {
  const isBlack = state.orientation === 'black';
  dom.evalBarContainer.classList.toggle('justify-start', isBlack);
  dom.evalBarContainer.classList.toggle('justify-end', !isBlack);
}

function setBoardOrientation(orientation) {
  state.orientation = orientation === 'black' ? 'black' : 'white';
  updateEvalBarOrientation();
}

function toggleBoardOrientation() {
  if (state.pendingPromotion) {
    cancelPendingPromotion(true);
  }
  cg.toggleOrientation();
  state.orientation = state.orientation === 'white' ? 'black' : 'white';
  updateEvalBarOrientation();
}

function clearPendingTimers() {
  if (state.setupAnimTimer) {
    clearTimeout(state.setupAnimTimer);
    state.setupAnimTimer = null;
  }
  if (state.replyTimer) {
    clearTimeout(state.replyTimer);
    state.replyTimer = null;
  }
  if (state.wrongMoveTimer) {
    clearTimeout(state.wrongMoveTimer);
    state.wrongMoveTimer = null;
  }
}

function cancelPendingPromotion(resync = false) {
  if (!state.pendingPromotion && dom.promotionOverlay.classList.contains('hidden')) return;
  state.pendingPromotion = null;
  dom.promotionOverlay.classList.add('hidden');
  dom.promotionMenu.innerHTML = '';
  if (resync) syncBoard();
}

function openPromotionPicker({ orig, dest, color }) {
  state.pendingPromotion = { orig, dest, color };
  const fileIdx = dest.charCodeAt(0) - 97;
  const col = state.orientation === 'white' ? fileIdx : 7 - fileIdx;
  const fromTop =
    (color === 'w' && state.orientation === 'white') ||
    (color === 'b' && state.orientation === 'black');

  dom.promotionMenu.style.left = `${col * 12.5}%`;
  if (fromTop) {
    dom.promotionMenu.style.top = '0';
    dom.promotionMenu.style.bottom = '';
    dom.promotionMenu.classList.remove('from-bottom');
  } else {
    dom.promotionMenu.style.top = '';
    dom.promotionMenu.style.bottom = '0';
    dom.promotionMenu.classList.add('from-bottom');
  }

  const colorName = color === 'w' ? 'white' : 'black';
  const choices = [
    { code: 'q', role: 'queen', label: 'Queen' },
    { code: 'n', role: 'knight', label: 'Knight' },
    { code: 'r', role: 'rook', label: 'Rook' },
    { code: 'b', role: 'bishop', label: 'Bishop' }
  ];

  dom.promotionMenu.innerHTML = '';
  for (const choice of choices) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'promo-choice';
    btn.title = `Promote to ${choice.label}`;
    btn.setAttribute('aria-label', `Promote to ${choice.label}`);

    const pieceEl = document.createElement('span');
    pieceEl.className = `promo-piece ${choice.role} ${colorName}`;
    btn.appendChild(pieceEl);

    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const pending = state.pendingPromotion;
      cancelPendingPromotion(false);
      if (pending) {
        executeUserMove(pending.orig, pending.dest, choice.code);
      }
    });
    dom.promotionMenu.appendChild(btn);
  }

  dom.promotionOverlay.classList.remove('hidden');
  const firstBtn = dom.promotionMenu.querySelector('button');
  if (firstBtn) firstBtn.focus();
}

function getFilteredPuzzleIndices() {
  const indices = [];
  state.puzzles.forEach((p, idx) => {
    if (state.filter === 'unsolved' && p.resultStatus !== 'unsolved') return;
    if (state.filter === 'redo' && p.resultStatus !== 'yellow' && p.resultStatus !== 'red') return;
    indices.push(idx);
  });
  return indices;
}

function getAdjacentFilteredIndex(direction) {
  const indices = getFilteredPuzzleIndices();
  if (indices.length === 0) return -1;
  if (direction > 0) {
    const next = indices.find(i => i > state.currentIndex);
    return next !== undefined ? next : -1;
  }
  for (let k = indices.length - 1; k >= 0; k--) {
    if (indices[k] < state.currentIndex) return indices[k];
  }
  return -1;
}

function updatePuzzleNavButtons() {
  dom.btnPrevPuzzle.disabled = getAdjacentFilteredIndex(-1) === -1;
  dom.btnNextPuzzle.disabled = getAdjacentFilteredIndex(1) === -1;
}

function updatePuzzleActionButtons() {
  const canSolve =
    state.status === 'solving' &&
    !state.invalidCurrentPuzzle &&
    !state.replyTimer &&
    !state.setupAnimTimer &&
    !state.wrongMoveTimer;
  dom.btnHint.disabled = !canSolve;
  dom.btnSolution.disabled = !canSolve;
}

function buildTimelineForPuzzle(puzzle) {
  let chess;
  try {
    chess = new Chess(puzzle.fen);
  } catch {
    return [];
  }
  const setupLastMove = Array.isArray(puzzle.setupMove) && puzzle.setupMove.length === 2
    ? [...puzzle.setupMove]
    : null;
  const timeline = [{ fen: puzzle.fen, san: null, lastMove: setupLastMove }];
  const uciList = Array.isArray(puzzle.movesUci) ? puzzle.movesUci : [];
  for (let i = 0; i < puzzle.moves.length; i++) {
    const rawSan = String(puzzle.moves[i] || '').trim();
    const cleanSan = rawSan.replace(/[!?]+$/g, '');
    let m = null;
    if (cleanSan) {
      try {
        m = chess.move(cleanSan);
      } catch {
        m = null;
      }
    }
    if (!m && typeof uciList[i] === 'string' && uciList[i].length >= 4) {
      const uci = uciList[i].trim();
      try {
        m = chess.move({
          from: uci.slice(0, 2),
          to: uci.slice(2, 4),
          promotion: uci[4] || undefined
        });
      } catch {
        m = null;
      }
    }
    if (!m) break;
    timeline.push({
      fen: chess.fen(),
      san: m.san,
      lastMove: [m.from, m.to]
    });
  }
  return timeline;
}

function persistProgress() {
  const current = getCurrentPuzzle();
  savePackProgress(state.currentPackId, {
    streak: state.streak,
    longestStreak: state.longestStreak,
    lastPuzzleId: current ? current.id : null,
    puzzles: state.puzzles
  });
}

async function loadPack(packId) {
  const packMeta = state.packs.find(p => p.id === packId) || state.packs[0];
  if (!packMeta) return;
  const loadSeq = ++state.packLoadSeq;

  let data;
  try {
    data = await loadInstalledPackData(packMeta);
  } catch (err) {
    if (loadSeq !== state.packLoadSeq) return;
    console.error(`Failed to load puzzle pack "${packMeta.file}":`, err);
    setFeedback(
      'error',
      '⚠️',
      `Could not load ${packMeta.file}`,
      err?.message
        ? `${err.message} — try refreshing the page or checking your connection.`
        : 'Serve SacApp via a local web server (e.g. "python -m http.server") instead of opening index.html directly.'
    );
    return;
  }
  if (loadSeq !== state.packLoadSeq) return;

  state.currentPackId = packMeta.id;
  saveLastPackId(packMeta.id);
  state.filter = 'all';
  state.puzzles = normalizePuzzles(data.puzzles || []);

  // Restore persisted pack progress & statistics (with legacy g*_p* ID migration)
  const saved = loadPackProgress(packMeta.id);
  const restored = applySavedPackProgress(saved, state.puzzles);
  state.streak = restored.streak;
  state.longestStreak = restored.longestStreak;

  const title = data.title || packMeta.title || 'Sacrifice Puzzle Trainer';
  const description = data.description || packMeta.description || '';
  state.currentPackPlayer = extractLastName(
    data.player || packMeta.player || title.split(/[—–-]/)[0]
  );
  dom.collectionTitleDisplay.textContent = title;
  dom.collectionSubtitleDisplay.textContent = description;
  dom.statsPackName.textContent = title;
  document.title = title;
  populatePackSelector();

  resetFilterButtons();
  updateStatsDisplay();

  if (state.puzzles.length > 0) {
    loadPuzzle(restored.startIndex);
    if (restored.migrated) {
      persistProgress();
    }
  } else {
    setFeedback('info', '📭', 'This pack has no puzzles yet', 'Run export_sacrifices.py to populate it.');
  }
}

function loadPuzzle(index) {
  if (index < 0 || index >= state.puzzles.length) return;
  clearPendingTimers();
  cancelPendingPromotion(false);

  state.currentIndex = index;
  const puzzle = getCurrentPuzzle();
  const solverColor = getSolverColor(puzzle);
  const solverLabel = solverColor === 'white' ? 'White' : 'Black';

  state.timeline = buildTimelineForPuzzle(puzzle);
  state.moveIndex = 0;
  state.progressIndex = 0;
  state.status = 'solving';
  state.preExploreStatus = null;
  state.exploreTimeline = [];
  state.exploreIndex = 0;
  state.failedCurrent = false;
  state.usedHintCurrent = false;
  state.activeHint = null;
  state.invalidCurrentPuzzle = state.timeline.length < 2;

  setBoardOrientation(solverColor);
  updateAnalysisAvailability();

  dom.metaEvent.textContent = puzzle.event || 'Sacrifice Puzzle';
  dom.metaDate.textContent = puzzle.year || 'Archive';
  const cleanRound = (puzzle.round || '').trim();
  const hasValidRound = Boolean(cleanRound) && !/^(Round\s+)?[?.\-\s]+$/i.test(cleanRound);
  if (hasValidRound) {
    dom.metaRound.textContent = cleanRound;
    dom.metaRound.classList.remove('hidden');
    dom.metaRoundSep.classList.remove('hidden');
  } else {
    dom.metaRound.textContent = '';
    dom.metaRound.classList.add('hidden');
    dom.metaRoundSep.classList.add('hidden');
  }
  dom.metaPlayers.textContent = `${puzzle.white} vs. ${puzzle.black}`;
  dom.puzzleProgressPill.textContent = `${index + 1} / ${state.puzzles.length}`;

  if (puzzle.sourcePuzzlesCount > 1) {
    dom.metaComboBadge.textContent = `${puzzle.sourcePuzzlesCount}-PART COMBO`;
    dom.metaComboBadge.classList.remove('hidden');
  } else {
    dom.metaComboBadge.classList.add('hidden');
  }

  updatePuzzleNavButtons();

  const setupPrefix = puzzle.setupMoveSan
    ? (solverColor === 'white' ? `After ...${puzzle.setupMoveSan} — ` : `After ${puzzle.setupMoveSan} — `)
    : '';
  const solverLastName = getSolverLastName(puzzle);
  const promptTitle = solverLastName ? `What would ${solverLastName} play?` : 'What would you play?';
  setFeedback('default', '⚡', promptTitle, puzzle.sourcePuzzlesCount > 1
    ? `${setupPrefix}Multi-move combination (${Math.ceil(puzzle.moves.length / 2)} ${solverLabel} moves).`
    : `${setupPrefix}Play the winning move directly on the board.`);

  dom.solutionCard.classList.add('hidden');
  dom.explorationBanner.classList.add('hidden');
  syncAnalysisPanelsVisibility();
  dom.exploreBtnLabel.textContent = 'Explore';

  if (state.invalidCurrentPuzzle) {
    setFeedback(
      'error',
      '⚠️',
      'Invalid puzzle data',
      'This puzzle has no playable moves. Click Next Puzzle to continue.'
    );
    cg.set({
      orientation: solverColor,
      animation: { enabled: false },
      movable: { color: undefined, dests: new Map() }
    });
    if (state.timeline[0]) {
      syncBoard();
    } else {
      cg.setAutoShapes([]);
      updateNavButtons();
      updatePuzzleActionButtons();
    }
    renderBrowserList();
    if (dom.controlsScrollArea) dom.controlsScrollArea.scrollTop = 0;
    persistProgress();
    return;
  }

  let prevChess = null;
  if (puzzle.prevFen && Array.isArray(puzzle.setupMove) && puzzle.setupMove.length === 2) {
    try {
      prevChess = new Chess(puzzle.prevFen);
    } catch {
      prevChess = null;
    }
  }

  if (prevChess) {
    const prevTurnColor = prevChess.turn() === 'w' ? 'white' : 'black';
    cg.set({
      orientation: solverColor,
      animation: { enabled: false },
      fen: puzzle.prevFen,
      turnColor: prevTurnColor,
      lastMove: undefined,
      check: prevChess.inCheck() ? prevTurnColor : undefined,
      movable: { color: undefined, dests: new Map() }
    });
    cg.setAutoShapes([]);
    updateNavButtons();

    state.setupAnimTimer = setTimeout(() => {
      state.setupAnimTimer = null;
      cg.set({ animation: { enabled: true, duration: 240 } });
      syncBoard();
    }, 220);
    updatePuzzleActionButtons();
  } else {
    cg.set({ orientation: solverColor, animation: { enabled: true, duration: 180 } });
    syncBoard();
  }

  renderBrowserList();
  if (dom.controlsScrollArea) dom.controlsScrollArea.scrollTop = 0;
  persistProgress();
}

function setFeedback(type, icon, title, subtitle) {
  const base = 'rounded-xl px-3 py-2 sm:px-3.5 sm:py-2.5 flex items-center justify-between gap-2 sm:gap-2.5 border';
  const styles = {
    default: `${base} bg-[#1d1b17] border-borderSubtle`,
    success: `${base} bg-emerald-950/70 border-emerald-500/50`,
    error: `${base} bg-red-950/70 border-red-500/50`,
    info: `${base} bg-sky-950/70 border-sky-500/50`,
    alt: `${base} bg-amber-950/70 border-amber-500/50`,
  };
  dom.puzzleFeedback.className = styles[type] || styles.default;
  dom.feedbackIcon.textContent = icon;
  dom.feedbackTitle.textContent = title;
  dom.feedbackSubtitle.textContent = subtitle;
}

function getActiveStep() {
  if (state.status === 'exploring' && state.exploreTimeline.length > 0) {
    return state.exploreTimeline[state.exploreIndex] || state.exploreTimeline[0];
  }
  return state.timeline[state.moveIndex] || state.timeline[0] || null;
}

function getActiveFen() {
  return getActiveStep()?.fen || null;
}

function resetEngineDisplay() {
  dom.engineEvalBadge.textContent = '0.00';
  dom.engineEvalBadge.className = 'px-2 py-0.5 rounded bg-gray-100 text-gray-900 font-mono text-xs font-bold shrink-0';
  dom.engineDepthTag.textContent = 'Depth 0';
  dom.enginePvText.textContent = 'Calculating...';
  dom.evalBarWhite.style.height = '50%';
}

function updateNavButtons() {
  let idx;
  let maxIdx;
  if (state.status === 'exploring') {
    idx = state.exploreIndex;
    maxIdx = Math.max(0, state.exploreTimeline.length - 1);
  } else if (state.status === 'solving') {
    idx = state.moveIndex;
    maxIdx = state.progressIndex;
  } else {
    idx = state.moveIndex;
    maxIdx = Math.max(0, state.timeline.length - 1);
  }

  const atStart = idx <= 0;
  const atEnd = idx >= maxIdx;
  dom.btnFirst.disabled = atStart;
  dom.btnPrev.disabled = atStart;
  dom.btnNext.disabled = atEnd;
  dom.btnLast.disabled = atEnd;

  [dom.btnFirst, dom.btnPrev, dom.btnNext, dom.btnLast].forEach(btn => {
    btn.classList.toggle('opacity-40', btn.disabled);
    btn.classList.toggle('cursor-not-allowed', btn.disabled);
  });
}

function syncBoard() {
  const step = getActiveStep();
  if (!step) return;
  const activeFen = step.fen;
  const activeLastMove = step.lastMove;

  const chess = new Chess(activeFen);
  const turnColor = chess.turn() === 'w' ? 'white' : 'black';
  dom.turnText.textContent = turnColor === 'white' ? 'White to move' : 'Black to move';
  dom.turnSwatch.className = turnColor === 'white'
    ? 'w-3 h-3 rounded-full bg-white border border-gray-400 shrink-0'
    : 'w-3 h-3 rounded-full bg-gray-900 border border-gray-400 shrink-0';

  const solverColor = getSolverColor(getCurrentPuzzle());
  let movableColor;
  if (state.status === 'exploring') {
    movableColor = 'both';
  } else if (
    state.status !== 'solving' ||
    state.invalidCurrentPuzzle ||
    state.replyTimer ||
    state.setupAnimTimer ||
    state.wrongMoveTimer ||
    state.moveIndex < state.progressIndex
  ) {
    movableColor = undefined;
  } else {
    movableColor = solverColor;
  }

  cg.set({
    fen: activeFen,
    turnColor,
    lastMove: activeLastMove || undefined,
    check: chess.inCheck() ? turnColor : undefined,
    movable: {
      color: movableColor,
      dests: movableColor ? computeDests(chess) : new Map()
    }
  });

  if (state.status === 'solving' && state.activeHint && state.activeHint.ply === state.moveIndex) {
    cg.setAutoShapes([{ orig: state.activeHint.orig, brush: 'yellow' }]);
  } else {
    cg.setAutoShapes([]);
  }

  engine.setPosition(activeFen);
  if (engine.enabled && isAnalysisAvailable()) {
    resetEngineDisplay();
    engine.analyze(activeFen);
  }

  updateNavButtons();
  updatePuzzleActionButtons();
  updateSolutionCardChips();
}

function handleUserMove(orig, dest) {
  if (state.replyTimer || state.pendingPromotion) {
    syncBoard();
    return;
  }

  const activeStep = state.status === 'exploring'
    ? state.exploreTimeline[state.exploreIndex]
    : state.timeline[state.moveIndex];
  if (!activeStep) {
    syncBoard();
    return;
  }

  const checkChess = new Chess(activeStep.fen);
  const piece = checkChess.get(orig);
  const legalFromOrig = checkChess.moves({ square: orig, verbose: true });
  const isPromo = Boolean(piece && legalFromOrig.some(m => m.to === dest && m.promotion));

  if (isPromo) {
    openPromotionPicker({ orig, dest, color: piece.color });
    return;
  }

  executeUserMove(orig, dest, undefined);
}

function findMatchingAltMove(currentFen, alts, attemptedMove) {
  if (!Array.isArray(alts) || alts.length === 0 || !attemptedMove) return null;
  const attemptedUci = attemptedMove.from + attemptedMove.to + (attemptedMove.promotion || '');
  for (const alt of alts) {
    if (alt && typeof alt === 'object' && typeof alt.uci === 'string' && alt.uci === attemptedUci) {
      return alt;
    }
    const rawSan = typeof alt === 'string' ? alt : alt?.san;
    if (!rawSan) continue;
    if (rawSan === attemptedMove.san) return alt;
    const cleanSan = String(rawSan).trim().replace(/[!?]+$/g, '');
    if (!cleanSan) continue;
    try {
      const c = new Chess(currentFen);
      const parsed = c.move(cleanSan);
      if (parsed && (parsed.from + parsed.to + (parsed.promotion || '')) === attemptedUci) {
        return alt;
      }
    } catch {
      // Ignore unparseable alt SAN
    }
  }
  return null;
}

function executeUserMove(orig, dest, promotion) {
  if (state.status === 'exploring') {
    const current = state.exploreTimeline[state.exploreIndex];
    if (!current) return;
    const exploreChess = new Chess(current.fen);
    try {
      const mv = exploreChess.move({ from: orig, to: dest, promotion });
      if (mv) {
        state.exploreTimeline = state.exploreTimeline.slice(0, state.exploreIndex + 1);
        state.exploreTimeline.push({
          fen: exploreChess.fen(),
          san: mv.san,
          lastMove: [mv.from, mv.to]
        });
        state.exploreIndex = state.exploreTimeline.length - 1;
      }
    } catch {}
    syncBoard();
    return;
  }

  if (state.status !== 'solving') {
    syncBoard();
    return;
  }

  const currentStep = state.timeline[state.moveIndex];
  const expectedStep = state.timeline[state.moveIndex + 1];

  if (!expectedStep) {
    syncBoard();
    return;
  }

  const tempChess = new Chess(currentStep.fen);

  let attemptedMove;
  try {
    attemptedMove = tempChess.move({ from: orig, to: dest, promotion });
  } catch {
    syncBoard();
    return;
  }

  if (!attemptedMove) {
    syncBoard();
    return;
  }

  if (attemptedMove.san === expectedStep.san) {
    if (state.wrongMoveTimer) {
      clearTimeout(state.wrongMoveTimer);
      state.wrongMoveTimer = null;
    }
    state.activeHint = null;
    state.moveIndex++;
    state.progressIndex = Math.max(state.progressIndex, state.moveIndex);

    const opponentReply = state.timeline[state.moveIndex + 1];
    if (opponentReply) {
      setFeedback('info', '✨', `Great move! ${attemptedMove.san}`, 'Opponent responds...');
      state.replyTimer = setTimeout(() => {
        state.replyTimer = null;
        if (state.status !== 'solving') return;
        state.moveIndex++;
        state.progressIndex = Math.max(state.progressIndex, state.moveIndex);
        syncBoard();
        if (state.moveIndex >= state.timeline.length - 1) {
          completePuzzleSolved();
        } else {
          setFeedback('info', '🔥', 'Keep the attack going!', 'Find the next sacrificial follow-up.');
        }
      }, 320);
      syncBoard();
    } else {
      syncBoard();
      completePuzzleSolved();
    }
  } else {
    const puzzle = getCurrentPuzzle();
    const alts = (puzzle && puzzle.altMoves && puzzle.altMoves[String(state.moveIndex)]) || [];
    const matchedAlt = findMatchingAltMove(currentStep.fen, alts, attemptedMove);

    if (state.wrongMoveTimer) {
      clearTimeout(state.wrongMoveTimer);
      state.wrongMoveTimer = null;
    }

    if (matchedAlt) {
      const evalSuffix = typeof matchedAlt === 'object' && matchedAlt.eval ? ` (${matchedAlt.eval})` : '';
      setFeedback('alt', '👍', `${attemptedMove.san} is also strong${evalSuffix}!`, 'Good move — try finding the move played in the game.');
      cg.set({ movable: { color: undefined, dests: new Map() } });
      state.wrongMoveTimer = setTimeout(() => {
        state.wrongMoveTimer = null;
        syncBoard();
      }, 450);
      updatePuzzleActionButtons();
    } else {
      state.failedCurrent = true;
      if (!puzzle || puzzle.resultStatus !== 'clean') {
        if (puzzle) puzzle.failed = true;
        state.streak = 0;
        persistProgress();
        updateStatsDisplay();
      }
      setFeedback('error', '❌', `${attemptedMove.san} is not the game move`, 'Try again or click Hint for a nudge.');
      cg.set({ movable: { color: undefined, dests: new Map() } });
      state.wrongMoveTimer = setTimeout(() => {
        state.wrongMoveTimer = null;
        syncBoard();
      }, 350);
      updatePuzzleActionButtons();
    }
  }
}

function isAnalysisAvailable() {
  return state.status !== 'solving';
}

function isAnalysisClickGuarded() {
  return performance.now() - state.analysisUnlockedAt < 300;
}

function syncAnalysisPanelsVisibility() {
  const anyPanelVisible =
    !dom.explorationBanner.classList.contains('hidden') ||
    !dom.enginePanel.classList.contains('hidden');
  dom.analysisPanels?.classList.toggle('hidden', !anyPanelVisible);
}

function turnOffEngine() {
  engine.disable();
  dom.engineIndicator.classList.remove('bg-accentGreen');
  dom.engineIndicator.classList.add('bg-gray-500');
  dom.engineStatusLabel.textContent = 'OFF';
  dom.engineStatusLabel.classList.remove('text-accentGreen');
  dom.engineStatusLabel.classList.add('text-gray-400');
  dom.enginePanel.classList.add('hidden');
  dom.evalBarContainer.classList.add('hidden');
  dom.boardStage?.classList.remove('has-eval-bar');
  syncAnalysisPanelsVisibility();
  resetEngineDisplay();
  cg.setAutoShapes([]);
}

function updateAnalysisAvailability() {
  const available = isAnalysisAvailable();
  const wasHidden = dom.analysisActions?.classList.contains('hidden');
  if (available && wasHidden) {
    state.analysisUnlockedAt = performance.now();
  } else if (!available) {
    state.analysisUnlockedAt = 0;
  }
  dom.solvingActions?.classList.toggle('hidden', available);
  dom.analysisActions?.classList.toggle('hidden', !available);
  dom.engineToggleBtn.disabled = !available;
  dom.btnExplore.disabled = !available;
  if (!available) {
    dom.explorationBanner.classList.add('hidden');
    turnOffEngine();
  }
}

function completePuzzleSolved() {
  const puzzle = getCurrentPuzzle();
  state.status = 'solved';
  state.activeHint = null;
  if (!state.failedCurrent && !state.usedHintCurrent) {
    if (puzzle.resultStatus !== 'clean' && !puzzle.failed) {
      state.streak++;
      if (state.streak > state.longestStreak) {
        state.longestStreak = state.streak;
      }
    }
    puzzle.resultStatus = 'clean';
    puzzle.failed = false;
  } else if (puzzle.resultStatus !== 'clean') {
    puzzle.resultStatus = state.usedHintCurrent ? 'red' : 'yellow';
  }
  persistProgress();
  updateAnalysisAvailability();
  updatePuzzleActionButtons();
  updateStatsDisplay();
  renderBrowserList();
  syncBoard();
  setFeedback('success', '🏆', 'Puzzle Solved!', 'Explore the position with Stockfish or click Next Puzzle.');
  revealSolutionCard();
}

function showHint() {
  if (
    state.status !== 'solving' ||
    state.invalidCurrentPuzzle ||
    state.replyTimer ||
    state.setupAnimTimer ||
    state.wrongMoveTimer
  ) {
    return;
  }
  cancelPendingPromotion(false);
  if (state.moveIndex < state.progressIndex) {
    state.moveIndex = state.progressIndex;
    syncBoard();
  }
  const nextStep = state.timeline[state.moveIndex + 1];
  if (!nextStep || !nextStep.lastMove) return;
  const puzzle = getCurrentPuzzle();
  state.usedHintCurrent = true;
  if (!puzzle || puzzle.resultStatus !== 'clean') {
    if (puzzle) puzzle.failed = true;
    state.streak = 0;
    persistProgress();
    updateStatsDisplay();
  }
  const [fromSq] = nextStep.lastMove;
  state.activeHint = { ply: state.moveIndex, orig: fromSq };
  cg.setAutoShapes([{ orig: fromSq, brush: 'yellow' }]);
  setFeedback('info', '💡', `Hint: Move the piece on ${fromSq.toUpperCase()}`, 'Look for forcing checks, captures, or sacrifices.');
}

function revealSolution() {
  if (state.status !== 'solving') return;
  const focusWasInSolving = dom.solvingActions.contains(document.activeElement);
  clearPendingTimers();
  cancelPendingPromotion(false);
  state.activeHint = null;
  const puzzle = getCurrentPuzzle();
  if (!puzzle || puzzle.resultStatus !== 'clean') {
    if (puzzle) {
      puzzle.failed = true;
      puzzle.resultStatus = 'red';
    }
    state.streak = 0;
  }
  state.failedCurrent = true;
  state.status = 'revealed';
  persistProgress();
  updateAnalysisAvailability();
  updatePuzzleActionButtons();
  updateStatsDisplay();
  renderBrowserList();
  state.moveIndex = Math.min(1, state.timeline.length - 1);
  syncBoard();
  setFeedback('info', '👁️', 'Solution Revealed', 'Click any move chip below or explore the position with Stockfish.');
  revealSolutionCard();
  if (focusWasInSolving) {
    const focusTarget = !dom.btnNextPuzzle.disabled ? dom.btnNextPuzzle : dom.btnExplore;
    focusTarget.focus();
  }
}

function revealSolutionCard() {
  const puzzle = getCurrentPuzzle();
  dom.solutionCard.classList.remove('hidden');
  updateSolutionCardChips();
}

function updateSolutionCardChips() {
  if (dom.solutionCard.classList.contains('hidden')) return;
  const puzzle = getCurrentPuzzle();
  const fenParts = puzzle.fen.split(' ');
  const startMoveNum = parseInt(fenParts[5] || '1', 10);
  const startsBlack = fenParts[1] === 'b';
  dom.solutionMovesList.innerHTML = '';

  for (let i = 1; i < state.timeline.length; i++) {
    const step = state.timeline[i];
    const plyOffset = i - 1;
    const adjustedPly = startsBlack ? plyOffset + 1 : plyOffset;
    const moveNum = startMoveNum + Math.floor(adjustedPly / 2);
    const isWhiteMove = adjustedPly % 2 === 0;
    const label = isWhiteMove ? `${moveNum}. ${step.san}` : `${moveNum}... ${step.san}`;

    const chip = document.createElement('span');
    chip.className = `move-chip ${i === state.moveIndex ? 'active' : 'bg-[#161512] text-gray-200 border border-borderSubtle'}`;
    chip.textContent = label;
    chip.addEventListener('click', () => {
      if (state.status === 'exploring') toggleExploreMode();
      state.moveIndex = i;
      syncBoard();
    });
    dom.solutionMovesList.appendChild(chip);
  }
}

function toggleExploreMode() {
  if (!isAnalysisAvailable()) return;
  cancelPendingPromotion(false);
  if (state.status === 'exploring') {
    state.status = state.preExploreStatus || 'solved';
    state.preExploreStatus = null;
    state.exploreTimeline = [];
    state.exploreIndex = 0;
    dom.explorationBanner.classList.add('hidden');
    syncAnalysisPanelsVisibility();
    dom.exploreBtnLabel.textContent = 'Explore';
    syncBoard();
  } else {
    if (state.timeline.length === 0) return;
    state.preExploreStatus = state.status;
    state.status = 'exploring';
    state.exploreTimeline = state.timeline.map(step => ({
      fen: step.fen,
      san: step.san,
      lastMove: step.lastMove ? [...step.lastMove] : null
    }));
    state.exploreIndex = state.moveIndex;
    dom.explorationBanner.classList.remove('hidden');
    syncAnalysisPanelsVisibility();
    dom.exploreBtnLabel.textContent = 'Exit Explore';
    syncBoard();
  }
}

// =========================================================================
// 4. PUZZLE BROWSER & STATS RENDERING
// =========================================================================
function updateStatsDisplay() {
  const stats = computePackStats(state.puzzles, state.streak, state.longestStreak);

  // Header quick indicators
  dom.statCompletedPct.textContent = formatPct(stats.completedPct);
  dom.statStreak.textContent = String(stats.currentStreak);

  // Statistics Modal
  dom.modalCurrentStreak.textContent = String(stats.currentStreak);
  dom.modalLongestStreak.textContent = String(stats.longestStreak);
  dom.modalCompletedPct.textContent = formatPct(stats.completedPct);
  dom.modalCompletedCount.textContent = `(${stats.completed} / ${stats.total})`;

  const greenWidth = stats.total > 0 ? (stats.green / stats.total) * 100 : 0;
  const yellowWidth = stats.total > 0 ? (stats.yellow / stats.total) * 100 : 0;
  const redWidth = stats.total > 0 ? (stats.red / stats.total) * 100 : 0;
  dom.modalBarGreen.style.width = `${greenWidth.toFixed(2)}%`;
  dom.modalBarYellow.style.width = `${yellowWidth.toFixed(2)}%`;
  dom.modalBarRed.style.width = `${redWidth.toFixed(2)}%`;

  dom.modalGreenPct.textContent = formatPct(stats.correctPct);
  dom.modalGreenCount.textContent = `(${stats.green})`;
  dom.modalYellowPct.textContent = formatPct(stats.mistakesPct);
  dom.modalYellowCount.textContent = `(${stats.yellow})`;
  dom.modalRedPct.textContent = formatPct(stats.failedPct);
  dom.modalRedCount.textContent = `(${stats.red})`;
}

function isPackMenuOpen() {
  return Boolean(dom.packSelectorMenu && !dom.packSelectorMenu.classList.contains('hidden'));
}

function openPackMenu() {
  if (!dom.packSelectorMenu) return;
  closePuzzleDrawer();
  populatePackSelector();
  dom.packSelectorMenu.classList.remove('hidden');
  dom.packSelectorBtn?.setAttribute('aria-expanded', 'true');
  dom.packSelectorChevron?.classList.add('rotate-180');
}

function closePackMenu() {
  if (!dom.packSelectorMenu) return;
  dom.packSelectorMenu.classList.add('hidden');
  dom.packSelectorBtn?.setAttribute('aria-expanded', 'false');
  dom.packSelectorChevron?.classList.remove('rotate-180');
}

function populatePackSelector() {
  const activePack = state.packs.find(p => p.id === state.currentPackId) || state.packs[0] || null;
  if (dom.packSelectorLabel) {
    dom.packSelectorLabel.textContent = activePack ? activePack.title : 'Select Pack';
  }

  if (dom.packSelectorMenu) {
    dom.packSelectorMenu.innerHTML = '';

    const listWrap = document.createElement('div');
    listWrap.className = 'max-h-[55dvh] overflow-y-auto overscroll-contain';

    state.packs.forEach(pack => {
      const isSelected = pack.id === state.currentPackId;
      const item = document.createElement('button');
      item.type = 'button';
      item.setAttribute('role', 'option');
      item.setAttribute('aria-selected', String(isSelected));
      item.className = `w-full min-h-[42px] px-3.5 py-2 text-left text-xs sm:text-sm flex items-center justify-between gap-2 transition cursor-pointer ${
        isSelected
          ? 'bg-[#2b3540] text-white font-semibold'
          : 'text-gray-200 hover:bg-panelHover font-medium'
      }`;

      const textSpan = document.createElement('span');
      textSpan.className = 'truncate';
      textSpan.textContent = pack.title;
      item.appendChild(textSpan);

      if (isSelected) {
        const check = document.createElement('span');
        check.className = 'text-accentBlue font-bold shrink-0';
        check.textContent = '✓';
        item.appendChild(check);
      }

      item.addEventListener('click', () => {
        closePackMenu();
        if (pack.id !== state.currentPackId) {
          loadPack(pack.id);
        }
      });
      listWrap.appendChild(item);
    });

    dom.packSelectorMenu.appendChild(listWrap);

    const divider = document.createElement('div');
    divider.className = 'border-t border-borderSubtle my-1';
    dom.packSelectorMenu.appendChild(divider);

    const manageBtn = document.createElement('button');
    manageBtn.type = 'button';
    manageBtn.className = 'w-full min-h-[42px] px-3.5 py-2 text-left text-xs sm:text-sm font-semibold text-sky-300 hover:bg-panelHover flex items-center gap-2 transition cursor-pointer';
    manageBtn.innerHTML = '<span>📦</span><span>Manage / Install Packs…</span>';
    manageBtn.addEventListener('click', () => {
      closePackMenu();
      openPacksModal();
    });
    dom.packSelectorMenu.appendChild(manageBtn);
  }

  const showSelector = true;
  dom.packSelectorWrap.classList.toggle('hidden', !showSelector);
  // Avoid duplicate pack title on narrow screens so the pack selector gets full room
  dom.collectionTitleDisplay.classList.toggle('hidden', showSelector);
  dom.collectionTitleDisplay.classList.toggle('sm:block', showSelector);
  dom.headerBrandWrap.classList.toggle('flex-1', !showSelector);
  dom.headerBrandWrap.classList.toggle('shrink-0', showSelector);
  dom.headerBrandWrap.classList.toggle('sm:flex-1', showSelector);
  dom.headerRightWrap.classList.toggle('flex-1', showSelector);
  dom.headerRightWrap.classList.toggle('sm:flex-initial', showSelector);
  dom.headerRightWrap.classList.toggle('shrink-0', !showSelector);
  dom.headerRightWrap.classList.toggle('sm:shrink-0', showSelector);
}

const splitLayoutQuery = window.matchMedia('(min-width: 1024px), (orientation: landscape) and (min-width: 720px)');

function isSplitLayout() {
  return splitLayoutQuery.matches;
}

function scrollListRowIntoView(container, row) {
  if (!container || !row) return;
  const containerRect = container.getBoundingClientRect();
  const rowRect = row.getBoundingClientRect();
  if (containerRect.height === 0) return;
  if (rowRect.top < containerRect.top) {
    container.scrollTop -= (containerRect.top - rowRect.top) + 6;
  } else if (rowRect.bottom > containerRect.bottom) {
    container.scrollTop += (rowRect.bottom - containerRect.bottom) + 6;
  }
}

function isPuzzleDrawerOpen() {
  return Boolean(dom.puzzleBrowserCard && dom.puzzleBrowserCard.classList.contains('is-open'));
}

function openPuzzleDrawer() {
  if (isSplitLayout() || !dom.puzzleBrowserCard) return;
  dom.puzzleDrawerBackdrop.classList.add('is-open');
  dom.puzzleDrawerBackdrop.setAttribute('aria-hidden', 'false');
  dom.puzzleBrowserCard.classList.add('is-open');
  requestAnimationFrame(() => {
    const activeRow = dom.puzzleBrowserList.querySelector('.puzzle-item.active');
    scrollListRowIntoView(dom.puzzleBrowserList, activeRow);
  });
}

function closePuzzleDrawer() {
  if (!dom.puzzleBrowserCard) return;
  dom.puzzleDrawerBackdrop.classList.remove('is-open');
  dom.puzzleDrawerBackdrop.setAttribute('aria-hidden', 'true');
  dom.puzzleBrowserCard.classList.remove('is-open');
}

function closeTopOverlay() {
  if (state.pendingPromotion) {
    cancelPendingPromotion(true);
    return true;
  }
  if (isPackMenuOpen()) {
    closePackMenu();
    return true;
  }
  if (dom.packsModal && !dom.packsModal.classList.contains('hidden')) {
    closePacksModal();
    return true;
  }
  if (!dom.statsModal.classList.contains('hidden')) {
    closeStatsModal();
    return true;
  }
  if (isPuzzleDrawerOpen()) {
    closePuzzleDrawer();
    return true;
  }
  return false;
}

// Hook for Capacitor Android hardware back button integration
window.sacAppCloseOverlay = closeTopOverlay;

const FILTER_BTN_ACTIVE = 'filter-btn px-2.5 py-1.5 sm:px-2 sm:py-1 rounded-md text-[11px] font-semibold bg-accentBlue text-white cursor-pointer';
const FILTER_BTN_IDLE = 'filter-btn px-2.5 py-1.5 sm:px-2 sm:py-1 rounded-md text-[11px] font-semibold bg-[#161512] text-gray-300 hover:bg-panelHover cursor-pointer';

function resetFilterButtons() {
  document.querySelectorAll('.filter-btn').forEach(b => {
    b.className = b.dataset.filter === 'all' ? FILTER_BTN_ACTIVE : FILTER_BTN_IDLE;
  });
}

const BROWSER_DOT_COLORS = {
  clean: 'bg-accentGreen',
  yellow: 'bg-amber-400',
  red: 'bg-red-500',
  unsolved: 'bg-gray-600'
};

const browserListCache = {
  packId: null,
  puzzlesRef: null,
  filter: null,
  indicesKey: '',
  activeIndex: -1,
  rowsByIndex: new Map()
};

function renderBrowserList() {
  const filteredIndices = getFilteredPuzzleIndices();
  if (dom.browserCount) {
    dom.browserCount.textContent = state.filter === 'all'
      ? `(${filteredIndices.length})`
      : `(${filteredIndices.length}/${state.puzzles.length})`;
  }

  if (filteredIndices.length === 0) {
    browserListCache.packId = state.currentPackId;
    browserListCache.puzzlesRef = state.puzzles;
    browserListCache.filter = state.filter;
    browserListCache.indicesKey = '';
    browserListCache.activeIndex = -1;
    browserListCache.rowsByIndex.clear();

    const emptyWrap = document.createElement('div');
    emptyWrap.className = 'flex flex-col items-center justify-center text-center py-8 px-4 rounded-lg border border-dashed border-borderSubtle bg-[#1a1815]/60';

    const title = document.createElement('p');
    title.className = 'text-xs font-semibold text-gray-300';
    const sub = document.createElement('p');
    sub.className = 'text-[11px] text-gray-500 mt-1';

    if (state.filter === 'unsolved') {
      title.textContent = 'All puzzles completed!';
      sub.textContent = 'Switch to All or Redo to review previous puzzles.';
    } else if (state.filter === 'redo') {
      title.textContent = 'No puzzles in the redo queue';
      sub.textContent = 'Puzzles solved with mistakes, hints, or revealed solutions appear here.';
    } else {
      title.textContent = 'No puzzles in this pack';
      sub.textContent = 'Select another pack or add puzzles to continue.';
    }

    emptyWrap.appendChild(title);
    emptyWrap.appendChild(sub);
    dom.puzzleBrowserList.replaceChildren(emptyWrap);
    updatePuzzleNavButtons();
    return;
  }

  const indicesKey = filteredIndices.join(',');
  const canUpdateInPlace = (
    browserListCache.packId === state.currentPackId &&
    browserListCache.puzzlesRef === state.puzzles &&
    browserListCache.indicesKey === indicesKey &&
    browserListCache.rowsByIndex.size === filteredIndices.length
  );

  if (canUpdateInPlace) {
    if (browserListCache.activeIndex !== state.currentIndex) {
      const prevEntry = browserListCache.rowsByIndex.get(browserListCache.activeIndex);
      if (prevEntry) prevEntry.row.classList.remove('active');
      const nextEntry = browserListCache.rowsByIndex.get(state.currentIndex);
      if (nextEntry) nextEntry.row.classList.add('active');
      browserListCache.activeIndex = state.currentIndex;
    }

    for (const [idx, entry] of browserListCache.rowsByIndex) {
      const nextStatus = state.puzzles[idx]?.resultStatus || 'unsolved';
      if (nextStatus !== entry.status) {
        entry.statusDot.className = `w-2.5 h-2.5 rounded-full shrink-0 ${BROWSER_DOT_COLORS[nextStatus] || BROWSER_DOT_COLORS.unsolved}`;
        entry.status = nextStatus;
      }
    }

    const activeRow = browserListCache.rowsByIndex.get(state.currentIndex)?.row || null;
    if (activeRow && (isSplitLayout() || isPuzzleDrawerOpen())) {
      scrollListRowIntoView(dom.puzzleBrowserList, activeRow);
    }
    updatePuzzleNavButtons();
    return;
  }

  const fragment = document.createDocumentFragment();
  const nextRowsByIndex = new Map();
  let activeRow = null;

  filteredIndices.forEach((idx) => {
    const p = state.puzzles[idx];
    const row = document.createElement('div');
    const isActive = idx === state.currentIndex;
    row.dataset.puzzleIndex = String(idx);
    row.className = `puzzle-item flex items-center justify-between gap-2 px-3 py-2.5 sm:py-2 rounded-lg border border-borderSubtle bg-[#1a1815] hover:bg-panelHover cursor-pointer ${isActive ? 'active' : ''}`;
    if (isActive) activeRow = row;

    const left = document.createElement('div');
    left.className = 'min-w-0 flex items-center gap-2';

    const status = p.resultStatus || 'unsolved';
    const statusDot = document.createElement('span');
    statusDot.className = `w-2.5 h-2.5 rounded-full shrink-0 ${BROWSER_DOT_COLORS[status] || BROWSER_DOT_COLORS.unsolved}`;

    const titleSpan = document.createElement('span');
    titleSpan.className = 'text-xs font-medium text-gray-200 truncate';
    titleSpan.textContent = p.title;

    left.appendChild(statusDot);
    left.appendChild(titleSpan);

    if (p.sourcePuzzlesCount > 1) {
      const right = document.createElement('div');
      right.className = 'flex items-center gap-1.5 shrink-0';

      const comboBadge = document.createElement('span');
      comboBadge.className = 'px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-300 font-mono text-[10px] font-bold';
      comboBadge.textContent = `${p.sourcePuzzlesCount}x`;
      right.appendChild(comboBadge);

      row.appendChild(left);
      row.appendChild(right);
    } else {
      row.appendChild(left);
    }

    nextRowsByIndex.set(idx, { row, statusDot, status });
    fragment.appendChild(row);
  });

  dom.puzzleBrowserList.replaceChildren(fragment);
  browserListCache.packId = state.currentPackId;
  browserListCache.puzzlesRef = state.puzzles;
  browserListCache.filter = state.filter;
  browserListCache.indicesKey = indicesKey;
  browserListCache.activeIndex = state.currentIndex;
  browserListCache.rowsByIndex = nextRowsByIndex;

  if (activeRow && (isSplitLayout() || isPuzzleDrawerOpen())) {
    scrollListRowIntoView(dom.puzzleBrowserList, activeRow);
  }
  updatePuzzleNavButtons();
}

// =========================================================================
// 5. EVENT LISTENERS & INITIALIZATION
// =========================================================================
dom.packSelectorBtn?.addEventListener('click', (e) => {
  e.stopPropagation();
  if (isPackMenuOpen()) closePackMenu();
  else openPackMenu();
});

document.addEventListener('click', (e) => {
  if (isPackMenuOpen() && dom.packSelectorWrap && !dom.packSelectorWrap.contains(e.target)) {
    closePackMenu();
  }
});

dom.promotionOverlay.addEventListener('click', (e) => {
  if (e.target === dom.promotionOverlay) {
    cancelPendingPromotion(true);
  }
});

dom.btnFlip.addEventListener('click', toggleBoardOrientation);
dom.btnFirst.addEventListener('click', () => {
  cancelPendingPromotion(false);
  if (state.status === 'exploring') {
    state.exploreIndex = 0;
  } else {
    state.moveIndex = 0;
  }
  syncBoard();
});
dom.btnPrev.addEventListener('click', () => {
  cancelPendingPromotion(false);
  if (state.status === 'exploring') {
    if (state.exploreIndex > 0) {
      state.exploreIndex--;
      syncBoard();
    }
    return;
  }
  if (state.moveIndex > 0) {
    state.moveIndex--;
    syncBoard();
  }
});
dom.btnNext.addEventListener('click', () => {
  cancelPendingPromotion(false);
  if (state.status === 'exploring') {
    if (state.exploreIndex < state.exploreTimeline.length - 1) {
      state.exploreIndex++;
      syncBoard();
    }
    return;
  }
  const maxIdx = state.status === 'solving' ? state.progressIndex : state.timeline.length - 1;
  if (state.moveIndex < maxIdx) {
    state.moveIndex++;
    syncBoard();
  }
});
dom.btnLast.addEventListener('click', () => {
  cancelPendingPromotion(false);
  if (state.status === 'exploring') {
    state.exploreIndex = Math.max(0, state.exploreTimeline.length - 1);
  } else {
    state.moveIndex = state.status === 'solving' ? state.progressIndex : Math.max(0, state.timeline.length - 1);
  }
  syncBoard();
});

let copyFenTimer = null;
dom.btnCopyFen.addEventListener('click', async () => {
  const fen = getActiveFen();
  if (!fen) return;

  const copied = await copyTextToClipboard(fen);
  if (copied) {
    if (copyFenTimer) clearTimeout(copyFenTimer);
    dom.copyFenLabel.textContent = 'Copied!';
    copyFenTimer = setTimeout(() => {
      dom.copyFenLabel.textContent = 'FEN';
      copyFenTimer = null;
    }, 1500);
  }
});

dom.btnHint.addEventListener('click', showHint);
dom.btnSolution.addEventListener('click', revealSolution);
dom.btnExplore.addEventListener('click', () => {
  if (isAnalysisClickGuarded()) return;
  toggleExploreMode();
});
dom.exitExploreBtn.addEventListener('click', toggleExploreMode);
dom.btnPrevPuzzle.addEventListener('click', () => {
  const prevIdx = getAdjacentFilteredIndex(-1);
  if (prevIdx !== -1) loadPuzzle(prevIdx);
});
dom.btnNextPuzzle.addEventListener('click', () => {
  const nextIdx = getAdjacentFilteredIndex(1);
  if (nextIdx !== -1) loadPuzzle(nextIdx);
});

dom.puzzleBrowserList.addEventListener('click', (e) => {
  const row = e.target.closest('.puzzle-item');
  if (!row || !dom.puzzleBrowserList.contains(row)) return;
  const idx = Number(row.dataset.puzzleIndex);
  if (!Number.isInteger(idx) || idx < 0 || idx >= state.puzzles.length) return;
  loadPuzzle(idx);
  closePuzzleDrawer();
});

document.querySelectorAll('.filter-btn').forEach(btn => {
  btn.addEventListener('click', () => {
    state.filter = btn.dataset.filter;
    document.querySelectorAll('.filter-btn').forEach(b => {
      b.className = b === btn ? FILTER_BTN_ACTIVE : FILTER_BTN_IDLE;
    });
    renderBrowserList();
  });
});

dom.openDrawerBtn?.addEventListener('click', openPuzzleDrawer);
dom.puzzleProgressPill?.addEventListener('click', openPuzzleDrawer);
dom.closeDrawerBtn?.addEventListener('click', closePuzzleDrawer);
dom.puzzleDrawerBackdrop?.addEventListener('click', closePuzzleDrawer);

const handleSplitLayoutChange = (e) => {
  if (e.matches) closePuzzleDrawer();
  requestAnimationFrame(() => cg.redrawAll());
};
if (splitLayoutQuery.addEventListener) {
  splitLayoutQuery.addEventListener('change', handleSplitLayoutChange);
} else if (splitLayoutQuery.addListener) {
  splitLayoutQuery.addListener(handleSplitLayoutChange);
}

window.addEventListener('resize', () => {
  cg.redrawAll();
});

let engineToggling = false;
dom.engineToggleBtn.addEventListener('click', async () => {
  if (!isAnalysisAvailable() || isAnalysisClickGuarded() || engineToggling) return;
  engineToggling = true;
  dom.engineToggleBtn.disabled = true;
  const activeFen = getActiveFen();
  dom.engineStatusLabel.textContent = '...';
  if (!engine.enabled) {
    resetEngineDisplay();
  }
  try {
    const on = await engine.toggle(activeFen);
    if (!isAnalysisAvailable()) {
      turnOffEngine();
      return;
    }
    if (on) {
      dom.engineIndicator.classList.remove('bg-gray-500');
      dom.engineIndicator.classList.add('bg-accentGreen');
      dom.engineStatusLabel.textContent = 'ON';
      dom.engineStatusLabel.classList.remove('text-gray-400');
      dom.engineStatusLabel.classList.add('text-accentGreen');
      dom.enginePanel.classList.remove('hidden');
      syncAnalysisPanelsVisibility();
      dom.evalBarContainer.classList.remove('hidden');
      dom.boardStage.classList.add('has-eval-bar');
      updateEvalBarOrientation();
    } else {
      turnOffEngine();
    }
  } finally {
    engineToggling = false;
    dom.engineToggleBtn.disabled = !isAnalysisAvailable();
  }
});

function openStatsModal() {
  updateStatsDisplay();
  dom.statsModal.classList.remove('hidden');
}

function closeStatsModal() {
  dom.statsModal.classList.add('hidden');
}

dom.openStatsBtn.addEventListener('click', openStatsModal);
dom.closeStatsBtn.addEventListener('click', closeStatsModal);
dom.closeStatsFooterBtn.addEventListener('click', closeStatsModal);
dom.statsModal.addEventListener('click', (e) => {
  if (e.target === dom.statsModal) closeStatsModal();
});
dom.resetStatsBtn.addEventListener('click', () => {
  if (!window.confirm('Reset all progress and statistics for this puzzle pack?')) return;
  clearPackProgress(state.currentPackId);
  state.streak = 0;
  state.longestStreak = 0;
  for (const p of state.puzzles) {
    p.resultStatus = 'unsolved';
    p.failed = false;
  }
  updateStatsDisplay();
  renderBrowserList();
  loadPuzzle(0);
  closeStatsModal();
});

// =========================================================================
// 6. PUZZLE PACK MANAGER MODAL (CATALOG, INSTALL, UPDATE, REMOVE)
// =========================================================================
function openPacksModal() {
  if (!dom.packsModal) return;
  closePuzzleDrawer();
  dom.packsModal.classList.remove('hidden');
  renderPacksCatalog();
  refreshPackCatalog();
}

function closePacksModal() {
  if (!dom.packsModal) return;
  dom.packsModal.classList.add('hidden');
}

async function refreshPackCatalog() {
  if (state.catalogLoading) return;
  state.catalogLoading = true;
  if (dom.refreshPacksBtn) dom.refreshPacksBtn.disabled = true;
  if (dom.refreshPacksIcon) dom.refreshPacksIcon.classList.add('animate-spin');
  if (dom.refreshPacksLabel) dom.refreshPacksLabel.textContent = 'Checking…';
  if (dom.packsModalStatus) dom.packsModalStatus.textContent = 'Checking GitHub for available puzzle packs…';

  try {
    const result = await fetchAvailableCatalog();
    state.catalogPacks = result.packs;
    state.catalogRemoteAvailable = result.remoteAvailable;
    state.catalogError = result.error;
    state.catalogChecked = true;

    const installedIds = new Set(state.packs.map(p => p.id));
    const newCount = state.catalogPacks.filter(p => !installedIds.has(p.id)).length;
    const totalCount = state.catalogPacks.length;

    if (result.remoteAvailable) {
      dom.packsModalStatus.textContent = newCount > 0
        ? `Checked GitHub • ${totalCount} pack${totalCount === 1 ? '' : 's'} (${newCount} new available)`
        : `Checked GitHub • All ${totalCount} available pack${totalCount === 1 ? '' : 's'} shown`;
    } else if (result.localAvailable) {
      dom.packsModalStatus.textContent = `Offline (${result.error || 'GitHub unreachable'}) • Showing local packs`;
    } else {
      dom.packsModalStatus.textContent = result.error || 'Could not reach puzzle pack catalog';
    }
  } catch (err) {
    state.catalogError = err?.message || 'Failed to check catalog';
    if (dom.packsModalStatus) {
      dom.packsModalStatus.textContent = `Error checking catalog: ${state.catalogError}`;
    }
  } finally {
    state.catalogLoading = false;
    if (dom.refreshPacksBtn) dom.refreshPacksBtn.disabled = false;
    if (dom.refreshPacksIcon) dom.refreshPacksIcon.classList.remove('animate-spin');
    if (dom.refreshPacksLabel) dom.refreshPacksLabel.textContent = 'Check for Packs';
    renderPacksCatalog();
  }
}

async function handleInstallPack(entry, isUpdate = false) {
  if (state.installingPackIds.has(entry.id)) return;
  state.installingPackIds.add(entry.id);
  renderPacksCatalog();

  try {
    const savedRecord = await installPack(entry);
    state.packs = await listInstalledPacks();
    populatePackSelector();
    if (dom.packsModalStatus) {
      dom.packsModalStatus.textContent = isUpdate
        ? `Updated "${savedRecord.title}" (${savedRecord.count} puzzles)`
        : `Installed "${savedRecord.title}" (${savedRecord.count} puzzles)`;
    }
    if (isUpdate && state.currentPackId === savedRecord.id) {
      await loadPack(savedRecord.id);
    } else if (!state.currentPackId) {
      await loadPack(savedRecord.id);
    }
  } catch (err) {
    console.error(`Failed to install pack "${entry.id}":`, err);
    if (dom.packsModalStatus) {
      dom.packsModalStatus.textContent = `Failed to install ${entry.title}: ${err?.message || 'Network error'}`;
    }
  } finally {
    state.installingPackIds.delete(entry.id);
    renderPacksCatalog();
  }
}

async function handleUninstallPack(entry) {
  if (state.packs.length <= 1) return;
  if (!window.confirm(`Remove "${entry.title}" from this device? Your solve statistics will be kept if you reinstall it later.`)) {
    return;
  }
  await uninstallPack(entry.id);
  state.packs = await listInstalledPacks();
  populatePackSelector();

  if (state.currentPackId === entry.id && state.packs.length > 0) {
    await loadPack(state.packs[0].id);
  }
  if (dom.packsModalStatus) {
    dom.packsModalStatus.textContent = `Removed "${entry.title}"`;
  }
  renderPacksCatalog();
}

function renderPacksCatalog() {
  if (!dom.packsCatalogList) return;
  dom.packsCatalogList.innerHTML = '';

  const installedMap = new Map(state.packs.map(p => [p.id, p]));
  const combinedMap = new Map();

  // Include all catalog entries (GitHub + local)
  for (const entry of state.catalogPacks) {
    combinedMap.set(entry.id, entry);
  }
  // Ensure installed packs always appear even when offline
  for (const inst of state.packs) {
    if (!combinedMap.has(inst.id)) {
      combinedMap.set(inst.id, {
        ...inst,
        hasLocal: inst.source === 'local',
        hasRemote: inst.source === 'remote',
      });
    }
  }

  const items = Array.from(combinedMap.values());
  const availableCount = items.filter(item => !installedMap.has(item.id)).length;
  if (dom.packsSummaryPill) {
    dom.packsSummaryPill.textContent = availableCount > 0
      ? `${state.packs.length} installed • ${availableCount} available`
      : `${state.packs.length} installed`;
  }

  if (items.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'text-center py-8 px-4 rounded-xl border border-dashed border-borderSubtle bg-[#1a1815] text-xs text-gray-400';
    empty.textContent = state.catalogLoading
      ? 'Checking GitHub for available puzzle packs…'
      : 'No puzzle packs found. Click "Check for Packs" to retry.';
    dom.packsCatalogList.appendChild(empty);
    return;
  }

  // Sort: Active first, then installed, then available to install
  items.sort((a, b) => {
    const aActive = a.id === state.currentPackId ? 0 : (installedMap.has(a.id) ? 1 : 2);
    const bActive = b.id === state.currentPackId ? 0 : (installedMap.has(b.id) ? 1 : 2);
    if (aActive !== bActive) return aActive - bActive;
    return a.title.localeCompare(b.title);
  });

  for (const entry of items) {
    const installedMeta = installedMap.get(entry.id) || null;
    const isInstalled = Boolean(installedMeta);
    const isActive = entry.id === state.currentPackId;
    const isInstalling = state.installingPackIds.has(entry.id);
    const updateReady = isInstalled && hasPackUpdate(installedMeta, entry);
    const puzzleCount = typeof entry.count === 'number'
      ? entry.count
      : (typeof installedMeta?.count === 'number' ? installedMeta.count : null);

    const card = document.createElement('div');
    card.className = `rounded-xl border p-3 bg-[#1a1815] flex flex-col gap-2.5 ${
      isActive ? 'border-accentBlue/70' : 'border-borderSubtle'
    }`;

    const topRow = document.createElement('div');
    topRow.className = 'flex items-start justify-between gap-2';

    const info = document.createElement('div');
    info.className = 'min-w-0 flex-1';

    const titleLine = document.createElement('div');
    titleLine.className = 'flex flex-wrap items-center gap-1.5';

    const titleEl = document.createElement('h4');
    titleEl.className = 'text-xs sm:text-sm font-bold text-gray-100 leading-snug';
    titleEl.textContent = entry.title;
    titleLine.appendChild(titleEl);

    const badge = document.createElement('span');
    if (updateReady) {
      badge.className = 'px-1.5 py-0.5 rounded text-[10px] font-bold uppercase tracking-wide bg-amber-500/20 text-amber-300 border border-amber-500/40';
      badge.textContent = 'Update';
    } else if (isActive) {
      badge.className = 'px-1.5 py-0.5 rounded text-[10px] font-bold uppercase tracking-wide bg-accentBlue/20 text-sky-300 border border-accentBlue/40';
      badge.textContent = 'Active';
    } else if (isInstalled) {
      badge.className = 'px-1.5 py-0.5 rounded text-[10px] font-bold uppercase tracking-wide bg-emerald-500/15 text-emerald-300 border border-emerald-500/35';
      badge.textContent = 'Installed';
    } else {
      badge.className = 'px-1.5 py-0.5 rounded text-[10px] font-bold uppercase tracking-wide bg-[#262421] text-gray-400 border border-borderSubtle';
      badge.textContent = 'Available';
    }
    titleLine.appendChild(badge);
    info.appendChild(titleLine);

    const metaParts = [];
    if (puzzleCount !== null) metaParts.push(`${puzzleCount} puzzles`);
    if (entry.description) metaParts.push(entry.description);
    if (metaParts.length > 0) {
      const descEl = document.createElement('p');
      descEl.className = 'text-[11px] text-gray-400 mt-1 leading-snug';
      descEl.textContent = metaParts.join(' • ');
      info.appendChild(descEl);
    }

    topRow.appendChild(info);
    card.appendChild(topRow);

    const actions = document.createElement('div');
    actions.className = 'flex items-center justify-end gap-1.5';

    if (!isInstalled) {
      const installBtn = document.createElement('button');
      installBtn.type = 'button';
      installBtn.disabled = isInstalling;
      installBtn.className = 'px-3 py-1.5 rounded-lg bg-accentGreen hover:bg-green-500 text-gray-950 text-xs font-bold transition cursor-pointer disabled:opacity-50 disabled:cursor-wait';
      installBtn.textContent = isInstalling ? 'Installing…' : 'Install';
      installBtn.addEventListener('click', () => handleInstallPack(entry, false));
      actions.appendChild(installBtn);
    } else {
      if (updateReady) {
        const updateBtn = document.createElement('button');
        updateBtn.type = 'button';
        updateBtn.disabled = isInstalling;
        updateBtn.className = 'px-2.5 py-1.5 rounded-lg bg-amber-500 hover:bg-amber-400 text-gray-950 text-xs font-bold transition cursor-pointer disabled:opacity-50 disabled:cursor-wait';
        updateBtn.textContent = isInstalling ? 'Updating…' : 'Update';
        updateBtn.addEventListener('click', () => handleInstallPack(entry, true));
        actions.appendChild(updateBtn);
      }

      if (!isActive) {
        const openBtn = document.createElement('button');
        openBtn.type = 'button';
        openBtn.className = 'px-3 py-1.5 rounded-lg bg-accentBlue hover:bg-sky-500 text-white text-xs font-semibold transition cursor-pointer';
        openBtn.textContent = 'Open';
        openBtn.addEventListener('click', async () => {
          await loadPack(entry.id);
          closePacksModal();
        });
        actions.appendChild(openBtn);
      }

      const removeBtn = document.createElement('button');
      removeBtn.type = 'button';
      removeBtn.disabled = state.packs.length <= 1 || isInstalling;
      removeBtn.className = 'px-2.5 py-1.5 rounded-lg bg-[#262421] hover:bg-red-950/60 text-gray-300 hover:text-red-300 border border-borderSubtle hover:border-red-500/40 text-xs font-semibold transition cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed';
      removeBtn.textContent = 'Remove';
      if (state.packs.length <= 1) {
        removeBtn.title = 'At least one puzzle pack must remain installed';
      }
      removeBtn.addEventListener('click', () => handleUninstallPack(entry));
      actions.appendChild(removeBtn);
    }

    card.appendChild(actions);
    dom.packsCatalogList.appendChild(card);
  }
}

dom.openPacksBtn?.addEventListener('click', openPacksModal);
dom.drawerPacksBtn?.addEventListener('click', openPacksModal);
dom.closePacksBtn?.addEventListener('click', closePacksModal);
dom.closePacksFooterBtn?.addEventListener('click', closePacksModal);
dom.refreshPacksBtn?.addEventListener('click', refreshPackCatalog);
dom.packsModal?.addEventListener('click', (e) => {
  if (e.target === dom.packsModal) closePacksModal();
});

window.addEventListener('keydown', (e) => {
  if (['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement.tagName)) return;
  if (e.key === 'Escape') {
    if (closeTopOverlay()) {
      e.preventDefault();
    }
    return;
  }
  if (
    state.pendingPromotion ||
    isPackMenuOpen() ||
    (dom.packsModal && !dom.packsModal.classList.contains('hidden')) ||
    !dom.statsModal.classList.contains('hidden') ||
    isPuzzleDrawerOpen()
  ) {
    return;
  }
  if (e.key === 'ArrowRight') { e.preventDefault(); dom.btnNext.click(); }
  else if (e.key === 'ArrowLeft') { e.preventDefault(); dom.btnPrev.click(); }
  else if (e.key === 'Home') { e.preventDefault(); dom.btnFirst.click(); }
  else if (e.key === 'End') { e.preventDefault(); dom.btnLast.click(); }
  else if (e.key === 'f' || e.key === 'F') { e.preventDefault(); toggleBoardOrientation(); }
});

// Bootstrap App
async function init() {
  initNativeBridge({ onBackButton: closeTopOverlay });

  try {
    state.packs = await listInstalledPacks();

    if (state.packs.length === 0) {
      const catalog = await fetchAvailableCatalog();
      state.catalogPacks = catalog.packs;
      state.catalogRemoteAvailable = catalog.remoteAvailable;
      state.catalogChecked = true;
      if (catalog.packs.length > 0) {
        await installPack(catalog.packs[0]);
        state.packs = await listInstalledPacks();
      }
    }
  } catch (err) {
    console.error('Failed to initialize puzzle packs:', err);
    setFeedback(
      'error',
      '⚠️',
      'Could not load puzzle packs',
      'Serve SacApp via a local web server (e.g. "python -m http.server") or open Puzzle Packs to install a pack.'
    );
    return;
  }

  populatePackSelector();

  if (state.packs.length > 0) {
    const savedPackId = loadLastPackId();
    const hasSavedPack = savedPackId && state.packs.some(p => p.id === savedPackId);
    await loadPack(hasSavedPack ? savedPackId : state.packs[0].id);
  } else {
    setFeedback('info', '📭', 'No puzzle packs installed', 'Open Packs to check GitHub and install a puzzle pack.');
  }
}

if (document.readyState === 'loading') {
  window.addEventListener('DOMContentLoaded', init);
} else {
  init();
}
