import { Chess } from 'chess.js';

// =========================================================================
// OFFLINE STOCKFISH WEB WORKER + BUILT-IN MINIMAX FALLBACK ENGINE
// =========================================================================
export class ChessEngineController {
  constructor(onUpdate) {
    this.onUpdate = onUpdate;
    this.enabled = false;
    this.worker = null;
    this.usingFallback = false;
    this.currentFen = null;
    this.pendingFen = null;
    this.waitingReady = false;
    this.searchToken = 0;
  }

  setPosition(fen) {
    this.currentFen = fen;
  }

  async toggle(fen) {
    if (fen) this.currentFen = fen;
    this.enabled = !this.enabled;
    if (this.enabled) {
      await this.initEngine();
      if (!this.enabled) return false;
      if (this.currentFen) this.analyze(this.currentFen);
    } else {
      this.stop();
    }
    return this.enabled;
  }

  disable() {
    this.enabled = false;
    this.pendingFen = null;
    this.waitingReady = false;
    this.stop();
  }

  async tryStartWorker(worker) {
    await new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('timeout')), 4000);
      worker.onmessage = (e) => {
        if (typeof e.data === 'string' && e.data.includes('uciok')) {
          clearTimeout(t);
          resolve();
        }
      };
      worker.onerror = (err) => {
        clearTimeout(t);
        reject(err);
      };
      worker.postMessage('uci');
    });
    this.worker = worker;
    this.worker.onmessage = (e) => this.handleMessage(e.data);
  }

  async initEngine() {
    if (this.worker || this.usingFallback) return;

    // 1. Prefer bundled offline Stockfish worker (works offline in Web & Android APK)
    try {
      const localWorker = new Worker('./stockfish/stockfish.js');
      await this.tryStartWorker(localWorker);
      return;
    } catch {
      // Fall through to Blob-based fallback
    }

    const urls = [
      './stockfish/stockfish.js',
      'https://cdnjs.cloudflare.com/ajax/libs/stockfish.js/10.0.2/stockfish.js',
      'https://cdn.jsdelivr.net/npm/stockfish.js@10.0.2/stockfish.js'
    ];
    for (const url of urls) {
      try {
        const resp = await fetch(url);
        if (!resp.ok) continue;
        const code = await resp.text();
        const blob = new Blob([code], { type: 'application/javascript' });
        const w = new Worker(URL.createObjectURL(blob));
        await this.tryStartWorker(w);
        return;
      } catch {
        // Try next Stockfish source before falling back
      }
    }
    this.usingFallback = true;
  }

  handleMessage(line) {
    if (typeof line !== 'string') return;
    if (line.trim() === 'readyok') {
      this.waitingReady = false;
      if (this.enabled && this.worker && this.pendingFen) {
        const targetFen = this.pendingFen;
        this.pendingFen = null;
        this.currentFen = targetFen;
        this.worker.postMessage(`position fen ${targetFen}`);
        this.worker.postMessage('go depth 15');
      }
      return;
    }

    if (!this.enabled || this.waitingReady) return;
    if (line.startsWith('info') && line.includes(' score ') && line.includes(' pv ')) {
      const depthMatch = line.match(/\bdepth (\d+)/);
      const cpMatch = line.match(/\bscore cp (-?\d+)/);
      const mateMatch = line.match(/\bscore mate (-?\d+)/);
      const pvMatch = line.match(/\bpv (.+)$/);
      const depth = depthMatch ? parseInt(depthMatch[1], 10) : 1;
      const pvUci = pvMatch ? pvMatch[1].trim().split(/\s+/) : [];
      const mult = (this.currentFen && this.currentFen.split(' ')[1] === 'b') ? -1 : 1;

      let evalScore = 0;
      let evalText = '0.00';
      let isMate = false;

      if (mateMatch) {
        const m = parseInt(mateMatch[1], 10) * mult;
        isMate = true;
        evalScore = m > 0 ? 10000 : -10000;
        evalText = (m > 0 ? 'M' : '-M') + Math.abs(m);
      } else if (cpMatch) {
        const cp = parseInt(cpMatch[1], 10) * mult;
        evalScore = cp;
        const p = (cp / 100).toFixed(2);
        evalText = cp > 0 ? `+${p}` : `${p}`;
      }

      this.onUpdate({
        engineName: 'Stockfish 10',
        depth,
        evalScore,
        evalText,
        isMate,
        pvUci,
        fen: this.currentFen
      });
    }
  }

  analyze(fen) {
    this.currentFen = fen;
    if (!this.enabled) return;
    const token = ++this.searchToken;

    const chess = new Chess(fen);
    if (chess.isGameOver()) {
      this.pendingFen = null;
      this.waitingReady = false;
      if (this.worker) this.worker.postMessage('stop');
      const isMate = chess.isCheckmate();
      const winW = chess.turn() === 'b';
      this.onUpdate({
        engineName: this.worker && !this.usingFallback ? 'Stockfish 10' : 'Built-in JS Engine',
        depth: 0,
        evalScore: isMate ? (winW ? 10000 : -10000) : 0,
        evalText: isMate ? (winW ? 'M0' : '-M0') : '0.00',
        isMate,
        pvUci: [],
        fen
      });
      return;
    }

    if (this.worker && !this.usingFallback) {
      this.pendingFen = fen;
      this.waitingReady = true;
      this.worker.postMessage('stop');
      this.worker.postMessage('isready');
    } else {
      this.runFallback(fen, token);
    }
  }

  stop() {
    this.searchToken++;
    if (this.worker) this.worker.postMessage('stop');
  }

  runFallback(fen, token) {
    const chess = new Chess(fen);
    if (chess.isGameOver()) {
      const isMate = chess.isCheckmate();
      const winW = chess.turn() === 'b';
      this.onUpdate({
        engineName: 'Built-in JS Engine',
        depth: 1,
        evalScore: isMate ? (winW ? 10000 : -10000) : 0,
        evalText: isMate ? (winW ? 'M0' : '-M0') : '0.00',
        isMate,
        pvUci: [],
        fen
      });
      return;
    }
    setTimeout(() => {
      if (!this.enabled || token !== this.searchToken) return;
      const res = this.searchRoot(chess, 2);
      const pawns = (res.score / 100).toFixed(2);
      this.onUpdate({
        engineName: 'Built-in JS Engine',
        depth: 2,
        evalScore: res.score,
        evalText: res.score > 0 ? `+${pawns}` : `${pawns}`,
        isMate: false,
        pvUci: res.bestMove ? [res.bestMove.from + res.bestMove.to] : [],
        fen
      });
    }, 15);
  }

  searchRoot(chess, depth) {
    const isW = chess.turn() === 'w';
    const moves = chess.moves({ verbose: true });
    let bestMove = moves[0] || null;
    let bestScore = isW ? -Infinity : Infinity;
    for (const m of moves) {
      chess.move(m);
      const sc = this.alphaBeta(chess, depth - 1, -Infinity, Infinity, !isW);
      chess.undo();
      if (isW ? sc > bestScore : sc < bestScore) {
        bestScore = sc;
        bestMove = m;
      }
    }
    return { score: bestScore, bestMove };
  }

  alphaBeta(chess, depth, alpha, beta, maxW) {
    if (depth === 0 || chess.isGameOver()) {
      if (chess.isCheckmate()) return chess.turn() === 'w' ? -9999 : 9999;
      const vals = { p: 100, n: 320, b: 330, r: 500, q: 900, k: 0 };
      let sum = 0;
      for (const row of chess.board()) {
        for (const sq of row) {
          if (sq) sum += (sq.color === 'w' ? 1 : -1) * (vals[sq.type] || 0);
        }
      }
      return sum;
    }
    const moves = chess.moves({ verbose: true });
    if (maxW) {
      let v = -Infinity;
      for (const m of moves) {
        chess.move(m);
        v = Math.max(v, this.alphaBeta(chess, depth - 1, alpha, beta, false));
        chess.undo();
        alpha = Math.max(alpha, v);
        if (beta <= alpha) break;
      }
      return v;
    } else {
      let v = Infinity;
      for (const m of moves) {
        chess.move(m);
        v = Math.min(v, this.alphaBeta(chess, depth - 1, alpha, beta, true));
        chess.undo();
        beta = Math.min(beta, v);
        if (beta <= alpha) break;
      }
      return v;
    }
  }
}
