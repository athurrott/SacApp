import argparse
import atexit
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, timezone
import hashlib
import json
import math
import os
import queue
import re
import signal
import subprocess
import threading
import time
from pathlib import Path
import chess
import chess.engine
import chess.pgn

SCRIPT_DIR = Path(__file__).resolve().parent
BASE_DIR = SCRIPT_DIR.parent
DEFAULT_INPUT_PGN = BASE_DIR.parent / "games.pgn"
DEFAULT_OUTPUT_JSON = BASE_DIR / "packs" / "tal_sacrifices_white.json"
DEFAULT_OUTPUT_PGN = BASE_DIR / "sacrifices_puzzles.pgn"
DEFAULT_STOCKFISH_PATH = (
    BASE_DIR / "stockfish-windows-x86-64-universal.exe"
    if (BASE_DIR / "stockfish-windows-x86-64-universal.exe").exists()
    else BASE_DIR.parent / "stockfish-windows-x86-64-universal.exe"
)

# Section 1 & 2 Quality Defaults
DEFAULT_MIN_MOVE_NUMBER = 10        # Skip early opening theory/recaptures (move < 10)
DEFAULT_MIN_EVAL_AFTER = 100        # Sacrifice must achieve at least +1.00 pawn advantage
DEFAULT_MAX_EVAL_BEFORE = 500       # Skip already-crushing mop-ups (>= +5.00 before move)
DEFAULT_MAX_EVAL_DROP = 80          # Sacrifice may drop at most 0.80 pawns vs engine #1
DEFAULT_MAX_EXTRA_SOLVER_MOVES = 2  # Up to 2 extra solver moves (4 plies) after last sacrifice
DEFAULT_FOLLOWUP_GAP_CP = 100       # Follow-up must be sharp (#1 beats #2 by >= 1.00 pawn or >= 10% win%)
DEFAULT_FOLLOWUP_WIN_GAP = 10.0
DEFAULT_COMBO_WINDOW_PLIES = 4      # Merge consecutive sacrifices within 4 half-moves (2 full moves)

DEFAULT_ENGINE_DEPTH = 12
DEFAULT_ENGINE_TIMEOUT = 15.0
DEFAULT_MULTIPV = 4
DEFAULT_WORKERS = min(6, max(1, (os.cpu_count() or 2) // 2))
DEFAULT_HASH_MB = 64
DEFAULT_ALT_CP_TOLERANCE = 75       # Record alternative within 0.75 pawns of played move
DEFAULT_ALT_WIN_PCT_TOLERANCE = 8.0 # Or within 8% win probability when both are winning (>= +2.00)
DEFAULT_TARGET_PLAYER = "Tal"
DEFAULT_PACK_ID = "tal_sacrifices_white"
DEFAULT_PACK_TITLE = "Mikhail Tal — White Sacrifices"
DEFAULT_PACK_DESCRIPTION = "Find Tal's Sacrificial Blows & Multi-Move Combos"

PIECE_VALUES = {
    chess.PAWN: 1,
    chess.KNIGHT: 3,
    chess.BISHOP: 3,
    chess.ROOK: 5,
    chess.QUEEN: 9,
}


def format_score(score_cp: int) -> str:
    """Format centipawn or mate score into a clean string."""
    if abs(score_cp) >= 9000:
        mate_in = 10000 - abs(score_cp)
        sign = "+" if score_cp > 0 else "-"
        return f"#{sign}{mate_in}"
    return f"{score_cp / 100:+.2f}"


def cp_to_win_pct(cp: int) -> float:
    """Lichess-style win percentage (0..100) from side-to-move centipawns."""
    if cp >= 9000:
        return 100.0
    if cp <= -9000:
        return 0.0
    return 50.0 + 50.0 * (2.0 / (1.0 + math.exp(-0.00368208 * cp)) - 1.0)


def parse_score_cp(info_line: str) -> int | None:
    """Parse Stockfish UCI info line score (side-to-move POV) into centipawns."""
    m_mate = re.search(r"\bscore mate (-?\d+)", info_line)
    if m_mate:
        m = int(m_mate.group(1))
        return (10000 - abs(m)) if m > 0 else -(10000 - abs(m))
    m_cp = re.search(r"\bscore cp (-?\d+)", info_line)
    if m_cp:
        return int(m_cp.group(1))
    return None


_ACTIVE_ENGINES_LOCK = threading.Lock()
_ACTIVE_ENGINES: set[chess.engine.SimpleEngine] = set()
_STOP_EVENT = threading.Event()


def _cleanup_active_engines() -> None:
    """Close all tracked Stockfish subprocesses so none remain orphaned on exit/SIGINT."""
    with _ACTIVE_ENGINES_LOCK:
        engines = list(_ACTIVE_ENGINES)
        _ACTIVE_ENGINES.clear()
    for eng in engines:
        try:
            eng.close()
        except Exception:
            pass


atexit.register(_cleanup_active_engines)


def atomic_write_text(target: Path, content: str, encoding: str = "utf-8") -> None:
    """Write text atomically via a sibling temp file and Path.replace()."""
    target.parent.mkdir(parents=True, exist_ok=True)
    tmp = target.with_name(f".{target.name}.{os.getpid()}.{threading.get_ident()}.tmp")
    try:
        with open(tmp, "w", encoding=encoding) as fh:
            fh.write(content)
            fh.flush()
            os.fsync(fh.fileno())
        tmp.replace(target)
    except Exception:
        try:
            if tmp.exists():
                tmp.unlink()
        except OSError:
            pass
        raise


class UciEngine:
    """Timeout-safe UCI wrapper around Stockfish via chess.engine.SimpleEngine."""

    def __init__(
        self,
        path: Path,
        threads: int = 1,
        hash_mb: int = DEFAULT_HASH_MB,
        timeout: float = DEFAULT_ENGINE_TIMEOUT,
    ):
        self.path = path
        self.threads = threads
        self.hash_mb = hash_mb
        self.timeout = timeout
        self.engine: chess.engine.SimpleEngine | None = None

    def _start(self) -> None:
        eng = chess.engine.SimpleEngine.popen_uci(str(self.path))
        try:
            eng.configure({"Threads": self.threads, "Hash": self.hash_mb})
        except Exception:
            try:
                eng.close()
            except Exception:
                pass
            raise
        with _ACTIVE_ENGINES_LOCK:
            _ACTIVE_ENGINES.add(eng)
        self.engine = eng

    def _stop(self, graceful: bool = True) -> None:
        eng = self.engine
        self.engine = None
        if eng is None:
            return
        with _ACTIVE_ENGINES_LOCK:
            _ACTIVE_ENGINES.discard(eng)
        try:
            if graceful:
                eng.quit()
            else:
                eng.close()
        except Exception:
            try:
                eng.close()
            except Exception:
                pass

    def __enter__(self) -> "UciEngine":
        self._start()
        return self

    def __exit__(self, *args) -> None:
        self._stop(graceful=not _STOP_EVENT.is_set())

    def analyse_multipv(self, fen: str, depth: int, multipv: int = 1) -> list[tuple[str, int]]:
        """Return [(uci_move, score_cp_for_side_to_move), ...] ordered by rank 1..multipv."""
        if _STOP_EVENT.is_set() or self.engine is None:
            return []
        try:
            board = chess.Board(fen)
        except ValueError:
            return []

        try:
            infos = self.engine.analyse(
                board,
                chess.engine.Limit(depth=depth, time=self.timeout),
                multipv=multipv,
            )
        except (chess.engine.EngineTerminatedError, chess.engine.EngineError, TimeoutError, OSError) as exc:
            if not _STOP_EVENT.is_set():
                print(f"Warning: Stockfish error on FEN '{fen}': {exc}", flush=True)
            self._stop(graceful=False)
            if not _STOP_EVENT.is_set():
                try:
                    self._start()
                except Exception as restart_exc:
                    print(f"Warning: failed to restart Stockfish: {restart_exc}", flush=True)
            return []

        if isinstance(infos, dict):
            infos = [infos]

        results: list[tuple[str, int]] = []
        for info in infos:
            pv = info.get("pv")
            score_obj = info.get("score")
            if not pv or score_obj is None:
                continue
            rel = score_obj.relative
            if rel.is_mate():
                m = rel.mate()
                sc = (10000 - abs(m)) if (m is not None and m >= 0) else -(10000 - abs(m or 0))
            else:
                cp = rel.score()
                if cp is None:
                    continue
                sc = int(cp)
            results.append((pv[0].uci(), sc))
        return results


def compute_puzzle_id(fen: str, first_uci: str) -> str:
    """Generate a deterministic content-based puzzle ID stable across PGN reordering."""
    norm_fen = " ".join(fen.split()[:4])
    digest = hashlib.sha1(f"{norm_fen}|{first_uci}".encode("utf-8")).hexdigest()[:10]
    return f"sac_{digest}"


def extract_year(date_tag: str) -> str:
    if not date_tag:
        return ""
    year = date_tag.split(".")[0]
    return "" if not year or year == "????" else year


def format_round_display(raw_round: str) -> tuple[str, str]:
    """Normalize a PGN Round tag into (round_display, clean_raw_round)."""
    cleaned = re.sub(
        r"^(?:round\s+)+",
        "",
        (raw_round or "").strip(),
        flags=re.IGNORECASE,
    ).strip()
    parts = [
        part.strip()
        for part in cleaned.split(".")
        if part.strip() and not all(ch in "?- " for ch in part)
    ]
    if not parts:
        return ("", "?")
    normalized = ".".join(parts)
    return (f"Round {normalized}", normalized)


def resolve_multipv(multipv: int, min_gap: int) -> int:
    """Ensure multipv >= 2 whenever min_gap > 0."""
    resolved = max(1, int(multipv))
    if min_gap > 0 and resolved < 2:
        print(
            f"Warning: --min-gap ({min_gap}) requires --multipv >= 2; "
            f"bumping multipv from {resolved} to 2.",
            flush=True,
        )
        return 2
    return resolved


def matches_target_player(
    headers: dict[str, str], mover: chess.Color, target_player: str | None
) -> bool:
    """Check whether the moving side matches target_player (if configured)."""
    if not target_player:
        return True
    player_name = headers.get("White" if mover == chess.WHITE else "Black", "")
    return target_player.lower() in player_name.lower()


def material_balance(board: chess.Board, side: chess.Color) -> int:
    """Compute simple material balance (in pawns) from `side`'s perspective."""
    return sum(
        val * (len(board.pieces(pt, side)) - len(board.pieces(pt, not side)))
        for pt, val in PIECE_VALUES.items()
    )


SEE_PIECE_VALUES = {**PIECE_VALUES, chess.KING: 100}


def see_capture(board: chess.Board, capture_move: chess.Move) -> int:
    """
    Static Exchange Evaluation (in pawn units) from board.turn's perspective,
    starting with the forced initial `capture_move` on `capture_move.to_square`.
    Uses legal moves only so pins and checks are respected, and restores `board`.
    """
    target_sq = capture_move.to_square

    def _immediate_gain(mv: chess.Move) -> int:
        if board.is_en_passant(mv):
            gain = PIECE_VALUES[chess.PAWN]
        else:
            target = board.piece_at(mv.to_square)
            gain = PIECE_VALUES.get(target.piece_type, 0) if target else 0
        if mv.promotion:
            gain += PIECE_VALUES.get(mv.promotion, 0) - PIECE_VALUES[chess.PAWN]
        return gain

    def _attacker_key(mv: chess.Move) -> tuple[int, int]:
        attacker = board.piece_at(mv.from_square)
        attacker_val = SEE_PIECE_VALUES.get(attacker.piece_type, 100) if attacker else 100
        promo_bonus = -(PIECE_VALUES.get(mv.promotion, 0) if mv.promotion else 0)
        return (attacker_val, promo_bonus)

    pushed = 0
    step_gains: list[int] = []
    try:
        step_gains.append(_immediate_gain(capture_move))
        board.push(capture_move)
        pushed += 1

        while True:
            recaptures = [
                mv for mv in board.legal_moves
                if mv.to_square == target_sq and board.is_capture(mv)
            ]
            if not recaptures:
                break
            best_mv = min(recaptures, key=_attacker_key)
            step_gains.append(_immediate_gain(best_mv))
            board.push(best_mv)
            pushed += 1
    finally:
        for _ in range(pushed):
            board.pop()

    best_from = 0
    for k in range(len(step_gains) - 1, 0, -1):
        best_from = max(0, step_gains[k] - best_from)
    return step_gains[0] - best_from


def classify_sacrifice_candidate(board: chess.Board, move: chess.Move) -> str | None:
    """
    Fast no-engine check returning 'active', 'passive', or None.
    - Skips positions starting in check or with only 1 legal move.
    - Uses Static Exchange Evaluation (SEE) with legal captures/recaptures on the
      target square so promotions, pins, checks, and doomed recaptures are handled accurately.
    - Active sacrifice: moved (or promoted) piece (N/B/R/Q) can be legally taken for net loss >= 1 pt.
    - Passive sacrifice: a different piece (N/B/R/Q) can be legally taken for net loss >= 2 pts.
    """
    mover = board.turn
    moved_piece = board.piece_at(move.from_square)
    if not moved_piece:
        return None

    # Skip positions starting in check or where the move is forced (only 1 legal move)
    if board.is_check():
        return None
    legal_before = list(board.legal_moves)
    if len(legal_before) < 2:
        return None

    movable_before = {m.from_square for m in legal_before}
    mat_before = material_balance(board, mover)
    effective_piece_type = move.promotion or moved_piece.piece_type
    is_active_piece = effective_piece_type not in (chess.PAWN, chess.KING)

    # Pre-check which movable pieces were pinned to the king before `move`
    pinned_before = {sq for sq in movable_before if board.is_pinned(mover, sq)}

    board.push(move)
    try:
        mat_after_move = material_balance(board, mover)
        saw_passive = False
        for opp_mv in list(board.legal_moves):
            if not board.is_capture(opp_mv) or board.is_en_passant(opp_mv):
                continue
            victim = board.piece_at(opp_mv.to_square)
            if not victim or victim.color != mover or victim.piece_type in (chess.PAWN, chess.KING):
                continue

            opp_see = see_capture(board, opp_mv)
            net_loss = mat_before - (mat_after_move - opp_see)

            if opp_mv.to_square == move.to_square:
                if is_active_piece and net_loss >= 1:
                    return "active"
            elif (
                net_loss >= 2
                and opp_mv.to_square in movable_before
                and opp_mv.to_square not in pinned_before
            ):
                saw_passive = True

        return "passive" if saw_passive else None
    finally:
        board.pop()


def extract_alt_moves(
    board: chess.Board,
    played_move: chess.Move,
    played_score: int,
    pvs: list[tuple[str, int]],
    alt_cp_tolerance: int = DEFAULT_ALT_CP_TOLERANCE,
    alt_win_pct_tolerance: float = DEFAULT_ALT_WIN_PCT_TOLERANCE,
) -> list[dict]:
    """Identify strong alternative moves that shouldn't be penalized as mistakes."""
    played_uci = played_move.uci()
    played_win_pct = cp_to_win_pct(played_score)
    alts: list[dict] = []

    for uci, sc in pvs:
        if uci == played_uci:
            continue
        is_close_cp = sc >= played_score - alt_cp_tolerance
        is_equally_winning = (
            sc >= 200
            and played_score >= 200
            and cp_to_win_pct(sc) >= played_win_pct - alt_win_pct_tolerance
        )
        if is_close_cp or is_equally_winning:
            try:
                san = board.san(chess.Move.from_uci(uci))
                alts.append({"san": san, "uci": uci, "eval": format_score(sc)})
            except ValueError:
                continue

    return alts


def merge_game_hits(hits: list[dict], combo_window_plies: int) -> list[dict]:
    """Merge consecutive sacrifice hits by the same player within combo_window_plies."""
    if not hits:
        return []

    merged_groups: list[dict] = []
    for hit in hits:
        if (
            merged_groups
            and merged_groups[-1]["mover"] == hit["mover"]
            and (hit["ply"] - merged_groups[-1]["last_hit_ply"]) <= combo_window_plies
        ):
            group = merged_groups[-1]
            group["last_hit_ply"] = hit["ply"]
            group["hits"].append(hit)
        else:
            merged_groups.append(
                {
                    "mover": hit["mover"],
                    "start_ply": hit["ply"],
                    "last_hit_ply": hit["ply"],
                    "hits": [hit],
                }
            )

    return merged_groups


def is_sharp_followup(
    board: chess.Board,
    mv: chess.Move,
    played_score: int,
    pvs: list[tuple[str, int]],
    max_eval_drop: int,
    min_eval_after: int,
    followup_gap_cp: int,
    followup_win_gap: float,
) -> bool:
    """Check whether a follow-up solver move is both engine-sound and tactically sharp."""
    if not pvs:
        return False
    best_uci, best_score = pvs[0]

    # Must be sound (not a game inaccuracy/blunder) and maintain advantage
    if played_score < best_score - max_eval_drop or played_score < min_eval_after:
        return False

    # Always include checkmate
    board.push(mv)
    gives_mate = board.is_checkmate()
    board.pop()
    if gives_mate:
        return True

    # If only 1 legal move, don't force a trivial recapture as an extra puzzle ply
    if len(pvs) < 2:
        return False

    second_score = pvs[1][1]
    is_near_best = mv.uci() == best_uci or played_score >= best_score - 30
    cp_gap = best_score - second_score
    win_gap = cp_to_win_pct(best_score) - cp_to_win_pct(second_score)
    mate_vs_nonmate = best_score >= 9000 and second_score < 9000

    return is_near_best and (
        mate_vs_nonmate or cp_gap >= followup_gap_cp or win_gap >= followup_win_gap
    )


def evaluate_move_from_pvs(
    board: chess.Board,
    mv: chess.Move,
    pvs: list[tuple[str, int]],
    engine: UciEngine,
    depth: int,
) -> int:
    """Get side-to-move score of `mv` from cached MultiPV, falling back to 1-ply check."""
    pv_map = dict(pvs)
    if mv.uci() in pv_map:
        return pv_map[mv.uci()]

    board.push(mv)
    try:
        if board.is_checkmate():
            return 9999
        if board.is_game_over():
            return 0
        after_pv = engine.analyse_multipv(board.fen(), depth=depth, multipv=1)
        return -after_pv[0][1] if after_pv else 0
    finally:
        board.pop()


def process_single_game(
    game_item: tuple[int, dict[str, str], str, list[chess.Move]],
    engine: UciEngine,
    target_player: str | None,
    side_filter: str | None,
    depth: int,
    multipv: int,
    min_move_number: int,
    min_eval_after: int,
    max_eval_before: int,
    max_eval_drop: int,
    max_extra_solver_moves: int,
    followup_gap_cp: int,
    followup_win_gap: float,
    combo_window_plies: int,
    alt_cp_tolerance: int,
    alt_win_pct_tolerance: float,
    require_top_move: bool,
    min_gap: int,
) -> tuple[int, int, list[dict]]:
    """Analyze a single game: Pass 1 (fast MultiPV=1 screening) + Pass 2 (dynamic slicing & altMoves)."""
    game_idx, headers, start_fen, all_moves = game_item
    board = chess.Board(start_fen) if start_fen else chess.Board()
    game_hits: list[dict] = []
    prev_fen_for_ply: str | None = None
    prev_move_uci: list[str] | None = None
    prev_move_san: str | None = None

    # Pass 1: Fast MultiPV=1 soundness screening
    for ply, move in enumerate(all_moves):
        if _STOP_EVENT.is_set():
            break
        mover = board.turn
        side_char = "w" if mover == chess.WHITE else "b"
        cur_fen = board.fen()
        cur_san = board.san(move)

        if (
            board.fullmove_number >= min_move_number
            and (side_filter is None or side_char == side_filter)
            and matches_target_player(headers, mover, target_player)
        ):
            sac_type = classify_sacrifice_candidate(board, move)
            if sac_type is not None:
                fen_before = cur_fen
                pv1_before = engine.analyse_multipv(fen_before, depth=depth, multipv=1)
                if not pv1_before:
                    board.push(move)
                    prev_fen_for_ply = cur_fen
                    prev_move_uci = [chess.square_name(move.from_square), chess.square_name(move.to_square)]
                    prev_move_san = cur_san
                    continue

                best_uci, score_before = pv1_before[0]
                best_move_san = board.san(chess.Move.from_uci(best_uci))
                is_top = move.uci() == best_uci

                board.push(move)

                if is_top:
                    score_after = score_before
                elif board.is_checkmate():
                    score_after = 9999
                elif board.is_game_over():
                    score_after = 0
                else:
                    pv1_after = engine.analyse_multipv(board.fen(), depth=depth, multipv=1)
                    score_after = -pv1_after[0][1] if pv1_after else None

                if score_after is not None:
                    # Allow combo continuations even if eval rose past max_eval_before
                    is_continuing_combo = bool(
                        game_hits
                        and game_hits[-1]["mover"] == mover
                        and (ply - game_hits[-1]["ply"]) <= combo_window_plies
                    )
                    eval_window_ok = (
                        score_after >= min_eval_after
                        and (is_continuing_combo or score_before <= max_eval_before)
                    )
                    # Passive sacrifices must be closer to engine #1 (within 40cp) to avoid noise
                    drop_limit = 40 if sac_type == "passive" else max_eval_drop
                    is_sound = score_after >= score_before - drop_limit
                    top_ok = (not require_top_move) or is_top

                    if eval_window_ok and is_sound and top_ok:
                        game_hits.append(
                            {
                                "ply": ply,
                                "mover": mover,
                                "sac_type": sac_type,
                                "fen_before": fen_before,
                                "prev_fen": prev_fen_for_ply,
                                "setup_move": prev_move_uci,
                                "setup_move_san": prev_move_san,
                                "score_before": score_before,
                                "score_after": score_after,
                                "best_move_san": best_move_san,
                            }
                        )
                prev_fen_for_ply = cur_fen
                prev_move_uci = [chess.square_name(move.from_square), chess.square_name(move.to_square)]
                prev_move_san = cur_san
                continue

        board.push(move)
        prev_fen_for_ply = cur_fen
        prev_move_uci = [chess.square_name(move.from_square), chess.square_name(move.to_square)]
        prev_move_san = cur_san

    if not game_hits or _STOP_EVENT.is_set():
        return (game_idx, 0 if _STOP_EVENT.is_set() else len(game_hits), [])

    merged_groups = merge_game_hits(game_hits, combo_window_plies)
    game_records: list[dict] = []

    # Pass 2: Dynamic odd-length puzzle construction + MultiPV altMoves
    for group in merged_groups:
        if _STOP_EVENT.is_set():
            break
        first_hit = group["hits"][0]
        start_ply = group["start_ply"]
        min_end_ply = group["last_hit_ply"] + 1  # Ends on the last sacrifice move (odd length)
        max_end_ply = min(len(all_moves), min_end_ply + 2 * max_extra_solver_moves)
        fen_before = first_hit["fen_before"]
        hits_by_offset = {hit["ply"] - start_ply: hit for hit in group["hits"]}

        p_board = chess.Board(fen_before)
        san_moves: list[str] = []
        uci_moves: list[str] = []
        alt_moves_by_offset: dict[str, list[dict]] = {}
        skip_group = False

        # Step 2a: Play through the mandatory core (start_ply .. min_end_ply - 1)
        core_slice = all_moves[start_ply:min_end_ply]
        for offset, mv in enumerate(core_slice):
            san_moves.append(p_board.san(mv))
            uci_moves.append(mv.uci())

            if offset % 2 == 0 and multipv > 1:
                pvs = engine.analyse_multipv(p_board.fen(), depth=depth, multipv=multipv)
                if offset == 0 and min_gap > 0 and pvs:
                    is_top0 = mv.uci() == pvs[0][0]
                    second_sc = pvs[1][1] if len(pvs) > 1 else -10000
                    if not is_top0 or (pvs[0][1] - second_sc) < min_gap:
                        skip_group = True
                        break

                played_score = evaluate_move_from_pvs(p_board, mv, pvs, engine, depth)
                hit = hits_by_offset.get(offset)
                if hit is not None and pvs:
                    hit["best_move_san"] = p_board.san(chess.Move.from_uci(pvs[0][0]))
                    hit["score_before"] = pvs[0][1]
                    hit["score_after"] = played_score
                    # Re-verify sacrifice soundness after MultiPV for all hit offsets
                    drop_limit = 40 if hit["sac_type"] == "passive" else max_eval_drop
                    eval_before_ok = (offset > 0) or (pvs[0][1] <= max_eval_before)
                    if (
                        played_score < min_eval_after
                        or not eval_before_ok
                        or played_score < pvs[0][1] - drop_limit
                    ):
                        skip_group = True
                        break

                alts = extract_alt_moves(
                    board=p_board,
                    played_move=mv,
                    played_score=played_score,
                    pvs=pvs,
                    alt_cp_tolerance=alt_cp_tolerance,
                    alt_win_pct_tolerance=alt_win_pct_tolerance,
                )
                if alts:
                    alt_moves_by_offset[str(offset)] = alts

            p_board.push(mv)

        if skip_group:
            continue

        # Step 2b: Dynamically extend in (opponent_reply, solver_followup) pairs
        # ONLY while follow-ups remain sound and tactically sharp (always ending on solver's move!)
        cur_ply = min_end_ply
        while cur_ply + 1 < max_end_ply and not p_board.is_game_over():
            if _STOP_EVENT.is_set():
                break
            opp_mv = all_moves[cur_ply]
            sol_mv = all_moves[cur_ply + 1]

            opp_san = p_board.san(opp_mv)
            p_board.push(opp_mv)

            if p_board.is_game_over():
                p_board.pop()
                break

            pvs = engine.analyse_multipv(p_board.fen(), depth=depth, multipv=multipv)
            played_score = evaluate_move_from_pvs(p_board, sol_mv, pvs, engine, depth)

            if not is_sharp_followup(
                board=p_board,
                mv=sol_mv,
                played_score=played_score,
                pvs=pvs,
                max_eval_drop=max_eval_drop,
                min_eval_after=min_eval_after,
                followup_gap_cp=followup_gap_cp,
                followup_win_gap=followup_win_gap,
            ):
                p_board.pop()
                break

            sol_offset = len(san_moves) + 1
            sol_san = p_board.san(sol_mv)
            alts = extract_alt_moves(
                board=p_board,
                played_move=sol_mv,
                played_score=played_score,
                pvs=pvs,
                alt_cp_tolerance=alt_cp_tolerance,
                alt_win_pct_tolerance=alt_win_pct_tolerance,
            )
            if alts:
                alt_moves_by_offset[str(sol_offset)] = alts

            san_moves.extend([opp_san, sol_san])
            uci_moves.extend([opp_mv.uci(), sol_mv.uci()])
            p_board.push(sol_mv)
            cur_ply += 2

        comments: list[str] = []
        move_comments: dict[str, str] = {}
        sacrifice_offsets: list[int] = []
        sacrifice_types: list[str] = []
        for hit in group["hits"]:
            offset = hit["ply"] - start_ply
            comment_str = (
                f"Eval: {format_score(hit['score_before'])} -> {format_score(hit['score_after'])} | "
                f"Engine top choice: {hit['best_move_san']}"
            )
            sacrifice_offsets.append(offset)
            if hit["sac_type"] not in sacrifice_types:
                sacrifice_types.append(hit["sac_type"])
            move_comments[str(offset)] = comment_str
            if comment_str not in comments:
                comments.append(comment_str)

        white = headers.get("White", "?")
        black = headers.get("Black", "?")
        event = headers.get("Event", f"Game #{game_idx}")
        site = headers.get("Site", "")
        date = headers.get("Date", "????.??.??")
        year = extract_year(date)
        round_display, clean_raw_round = format_round_display(headers.get("Round", ""))
        eco = headers.get("ECO", "")
        result = headers.get("Result", "*")
        turn = "w" if group["mover"] == chess.WHITE else "b"
        combo_count = len(group["hits"])

        first_uci = uci_moves[0] if uci_moves else ""
        game_records.append(
            {
                "id": compute_puzzle_id(fen_before, first_uci),
                "legacyId": f"g{game_idx}_p{start_ply}",
                "event": event,
                "site": "" if site == "?" else site,
                "date": date,
                "year": year,
                "raw_round": clean_raw_round,
                "round": round_display,
                "eco": eco,
                "result": result,
                "white": white,
                "black": black,
                "fen": fen_before,
                "prevFen": first_hit.get("prev_fen"),
                "setupMove": first_hit.get("setup_move"),
                "setupMoveSan": first_hit.get("setup_move_san"),
                "turn": turn,
                "moves": san_moves,
                "moves_uci": uci_moves,
                "sacrificeType": sacrifice_types[0] if len(sacrifice_types) == 1 else "mixed",
                "sacrificeOffsets": sacrifice_offsets,
                "altMoves": alt_moves_by_offset,
                "comment": " • ".join(comments),
                "comments": comments,
                "moveComments": move_comments,
                "sourcePuzzlesCount": combo_count,
            }
        )

    return (game_idx, len(game_hits), game_records)


def process_game_chunk(
    chunk: list[tuple[int, dict[str, str], str, list[chess.Move]]],
    stockfish_path: Path,
    hash_mb: int = DEFAULT_HASH_MB,
    engine_timeout: float = DEFAULT_ENGINE_TIMEOUT,
    **kwargs,
) -> list[tuple[int, int, list[dict]]]:
    """Worker wrapper analyzing a chunk of games on a single UciEngine."""
    worker_results: list[tuple[int, int, list[dict]]] = []
    with UciEngine(stockfish_path, threads=1, hash_mb=hash_mb, timeout=engine_timeout) as engine:
        for game_item in chunk:
            if _STOP_EVENT.is_set():
                break
            g_idx, hits, recs = process_single_game(game_item, engine, **kwargs)
            if hits > 0 or recs:
                worker_results.append((g_idx, hits, recs))
    return worker_results


def export_sacrifices(
    input_pgn: Path = DEFAULT_INPUT_PGN,
    output_json: Path = DEFAULT_OUTPUT_JSON,
    output_pgn: Path | None = DEFAULT_OUTPUT_PGN,
    stockfish_path: Path = DEFAULT_STOCKFISH_PATH,
    target_player: str | None = DEFAULT_TARGET_PLAYER,
    side_filter: str | None = None,
    depth: int = DEFAULT_ENGINE_DEPTH,
    multipv: int = DEFAULT_MULTIPV,
    workers: int = DEFAULT_WORKERS,
    hash_mb: int = DEFAULT_HASH_MB,
    engine_timeout: float = DEFAULT_ENGINE_TIMEOUT,
    resume: bool = True,
    min_move_number: int = DEFAULT_MIN_MOVE_NUMBER,
    min_eval_after: int = DEFAULT_MIN_EVAL_AFTER,
    max_eval_before: int = DEFAULT_MAX_EVAL_BEFORE,
    max_eval_drop: int = DEFAULT_MAX_EVAL_DROP,
    max_extra_solver_moves: int = DEFAULT_MAX_EXTRA_SOLVER_MOVES,
    followup_gap_cp: int = DEFAULT_FOLLOWUP_GAP_CP,
    followup_win_gap: float = DEFAULT_FOLLOWUP_WIN_GAP,
    combo_window_plies: int = DEFAULT_COMBO_WINDOW_PLIES,
    alt_cp_tolerance: int = DEFAULT_ALT_CP_TOLERANCE,
    alt_win_pct_tolerance: float = DEFAULT_ALT_WIN_PCT_TOLERANCE,
    require_top_move: bool = False,
    min_gap: int = 0,
    pack_id: str = DEFAULT_PACK_ID,
    pack_title: str = DEFAULT_PACK_TITLE,
    pack_description: str = DEFAULT_PACK_DESCRIPTION,
    limit_games: int | None = None,
) -> list[dict]:
    t0 = time.time()

    # Pre-flight validation before spending time reading the PGN
    stockfish_path = Path(stockfish_path)
    input_pgn = Path(input_pgn)
    output_json = Path(output_json)
    if not stockfish_path.is_file():
        raise FileNotFoundError(
            f"Stockfish executable not found at '{stockfish_path}'. "
            "Pass a valid path with --stockfish."
        )
    if not input_pgn.is_file():
        raise FileNotFoundError(f"Input PGN file not found at '{input_pgn}'.")

    multipv = resolve_multipv(multipv, min_gap)

    _STOP_EVENT.clear()
    prev_sigint = signal.getsignal(signal.SIGINT)

    def _handle_sigint(signum, frame):
        if not _STOP_EVENT.is_set():
            _STOP_EVENT.set()
            print("\nInterrupt received — stopping Stockfish workers and saving checkpoint...", flush=True)
            _cleanup_active_engines()
        else:
            _cleanup_active_engines()
            raise KeyboardInterrupt

    try:
        signal.signal(signal.SIGINT, _handle_sigint)
    except ValueError:
        # Not on main thread
        prev_sigint = None

    checkpoint_path = output_json.with_name(f"{output_json.name}.checkpoint.jsonl")
    completed_by_idx: dict[int, tuple[int, int, list[dict]]] = {}
    if resume and checkpoint_path.is_file():
        with open(checkpoint_path, encoding="utf-8", errors="replace") as ck_in:
            for line in ck_in:
                s = line.strip()
                if not s:
                    continue
                try:
                    entry = json.loads(s)
                    g_idx = int(entry["game_idx"])
                    completed_by_idx[g_idx] = (
                        g_idx,
                        int(entry.get("hit_count", 0)),
                        list(entry.get("records", [])),
                    )
                except Exception:
                    # Ignore truncated/corrupt trailing checkpoint line
                    continue
        if completed_by_idx:
            print(
                f"Resuming from checkpoint ({len(completed_by_idx)} game(s) loaded from {checkpoint_path.name}).",
                flush=True,
            )
    elif not resume and checkpoint_path.exists():
        checkpoint_path.unlink()

    pending_games: list[tuple[int, dict[str, str], str, list[chess.Move]]] = []
    total_scanned_headers = 0
    skipped_headers = 0
    skipped_resumed = 0

    try:
        # Use newline="" so tell()/seek() offsets are exact on Windows
        with open(input_pgn, encoding="utf-8", errors="replace", newline="") as infile:
            game_idx = 0
            while True:
                pos = infile.tell()
                headers = chess.pgn.read_headers(infile)
                if headers is None:
                    break
                game_idx += 1
                if limit_games is not None and game_idx > limit_games:
                    break
                total_scanned_headers += 1

                if game_idx in completed_by_idx:
                    skipped_resumed += 1
                    continue

                header_dict = dict(headers)
                if target_player or side_filter:
                    white_match = (side_filter in (None, "w")) and matches_target_player(
                        header_dict, chess.WHITE, target_player
                    )
                    black_match = (side_filter in (None, "b")) and matches_target_player(
                        header_dict, chess.BLACK, target_player
                    )
                    if not (white_match or black_match):
                        skipped_headers += 1
                        continue

                infile.seek(pos)
                game = chess.pgn.read_game(infile)
                if game is None:
                    continue
                g_headers = dict(game.headers)
                start_fen = g_headers.get("FEN", "")
                if start_fen:
                    try:
                        chess.Board(start_fen)
                    except ValueError as exc:
                        print(f"Warning: skipping game #{game_idx} with invalid FEN '{start_fen}': {exc}", flush=True)
                        continue
                all_moves = list(game.mainline_moves())
                pending_games.append((game_idx, g_headers, start_fen, all_moves))

        num_workers = max(1, min(workers, len(pending_games))) if pending_games else 0
        print(
            f"Matched {len(pending_games) + skipped_resumed}/{total_scanned_headers} games "
            f"(skipped {skipped_headers} by header, {skipped_resumed} resumed, {len(pending_games)} to analyze) "
            f"across {num_workers} Stockfish worker(s) "
            f"(depth={depth}, multipv={multipv}, timeout={engine_timeout}s, move>={min_move_number}, "
            f"eval={min_eval_after/100:+.2f}..{max_eval_before/100:+.2f})...",
            flush=True,
        )

        game_kwargs = dict(
            target_player=target_player,
            side_filter=side_filter,
            depth=depth,
            multipv=multipv,
            min_move_number=min_move_number,
            min_eval_after=min_eval_after,
            max_eval_before=max_eval_before,
            max_eval_drop=max_eval_drop,
            max_extra_solver_moves=max_extra_solver_moves,
            followup_gap_cp=followup_gap_cp,
            followup_win_gap=followup_win_gap,
            combo_window_plies=combo_window_plies,
            alt_cp_tolerance=alt_cp_tolerance,
            alt_win_pct_tolerance=alt_win_pct_tolerance,
            require_top_move=require_top_move,
            min_gap=min_gap,
        )

        if pending_games:
            checkpoint_path.parent.mkdir(parents=True, exist_ok=True)
            engine_pool: queue.Queue[UciEngine] = queue.Queue()
            opened_engines: list[UciEngine] = []
            try:
                for _ in range(num_workers):
                    eng = UciEngine(stockfish_path, threads=1, hash_mb=hash_mb, timeout=engine_timeout)
                    eng.__enter__()
                    opened_engines.append(eng)
                    engine_pool.put(eng)

                def _run_game_task(item):
                    eng = engine_pool.get()
                    try:
                        return process_single_game(item, eng, **game_kwargs)
                    finally:
                        engine_pool.put(eng)

                done_count = 0
                total_pending = len(pending_games)
                hits_running = sum(v[1] for v in completed_by_idx.values())
                last_report_t = time.time()

                with open(checkpoint_path, "a", encoding="utf-8") as ck_out:
                    if num_workers == 1:
                        for item in pending_games:
                            if _STOP_EVENT.is_set():
                                break
                            g_idx, hit_count, recs = _run_game_task(item)
                            if _STOP_EVENT.is_set():
                                break
                            completed_by_idx[g_idx] = (g_idx, hit_count, recs)
                            hits_running += hit_count
                            done_count += 1
                            ck_out.write(
                                json.dumps(
                                    {"game_idx": g_idx, "hit_count": hit_count, "records": recs},
                                    ensure_ascii=False,
                                )
                                + "\n"
                            )
                            ck_out.flush()
                            now = time.time()
                            if (
                                total_pending <= 20
                                or done_count == total_pending
                                or done_count % 10 == 0
                                or (now - last_report_t) >= 2.0
                            ):
                                print(
                                    f"  Progress: {done_count}/{total_pending} games "
                                    f"({hits_running} sacrifices, {now - t0:.1f}s)",
                                    flush=True,
                                )
                                last_report_t = now
                    else:
                        with ThreadPoolExecutor(max_workers=num_workers) as executor:
                            futures = [executor.submit(_run_game_task, item) for item in pending_games]
                            for fut in as_completed(futures):
                                if _STOP_EVENT.is_set():
                                    for pending_fut in futures:
                                        pending_fut.cancel()
                                    break
                                g_idx, hit_count, recs = fut.result()
                                if _STOP_EVENT.is_set():
                                    continue
                                completed_by_idx[g_idx] = (g_idx, hit_count, recs)
                                hits_running += hit_count
                                done_count += 1
                                ck_out.write(
                                    json.dumps(
                                        {"game_idx": g_idx, "hit_count": hit_count, "records": recs},
                                        ensure_ascii=False,
                                    )
                                    + "\n"
                                )
                                ck_out.flush()
                                now = time.time()
                                if (
                                    total_pending <= 20
                                    or done_count == total_pending
                                    or done_count % 10 == 0
                                    or (now - last_report_t) >= 2.0
                                ):
                                    print(
                                        f"  Progress: {done_count}/{total_pending} games "
                                        f"({hits_running} sacrifices, {now - t0:.1f}s)",
                                        flush=True,
                                    )
                                    last_report_t = now
            finally:
                for eng in opened_engines:
                    try:
                        eng.__exit__(None, None, None)
                    except Exception:
                        pass

        if _STOP_EVENT.is_set():
            print(
                f"Interrupted. Checkpoint saved to: {checkpoint_path} "
                f"({len(completed_by_idx)} game(s) recorded). Re-run to resume.",
                flush=True,
            )
            raise KeyboardInterrupt
    finally:
        if prev_sigint is not None:
            try:
                signal.signal(signal.SIGINT, prev_sigint)
            except ValueError:
                pass

    all_worker_results = sorted(completed_by_idx.values(), key=lambda item: item[0])

    puzzles: list[dict] = []
    seen_fens: set[str] = set()
    deduped_count = 0
    raw_hit_count = 0
    combo_count = 0
    passive_count = 0
    puzzles_with_alts = 0

    output_json.parent.mkdir(parents=True, exist_ok=True)
    tmp_pgn = (
        output_pgn.with_name(f".{output_pgn.name}.{os.getpid()}.tmp")
        if output_pgn
        else None
    )
    pgn_outfile = open(tmp_pgn, "w", encoding="utf-8") if tmp_pgn else None

    try:
        for _, hit_count, records in all_worker_results:
            raw_hit_count += hit_count
            for rec in records:
                norm_fen = " ".join(rec["fen"].split()[:4])
                if norm_fen in seen_fens:
                    deduped_count += 1
                    continue
                seen_fens.add(norm_fen)

                puzzle_num = len(puzzles) + 1
                combo_tag = (
                    f" [{rec['sourcePuzzlesCount']}-Part Combo]"
                    if rec["sourcePuzzlesCount"] > 1
                    else ""
                )
                title = (
                    f"{puzzle_num}. {rec['white']} — {rec['black']} "
                    f"({rec['year'] or rec['event']}){combo_tag}"
                )

                if pgn_outfile is not None:
                    pgn_game = chess.pgn.Game()
                    pgn_game.setup(rec["fen"])
                    pgn_game.headers["Event"] = f"Sacrifice Puzzle - {rec['event']}"
                    pgn_game.headers["Site"] = rec["site"] or "?"
                    pgn_game.headers["Date"] = rec["date"]
                    pgn_game.headers["Round"] = rec["raw_round"]
                    pgn_game.headers["White"] = rec["white"]
                    pgn_game.headers["Black"] = rec["black"]
                    pgn_game.headers["Result"] = "*"
                    node = pgn_game
                    for idx, uci in enumerate(rec["moves_uci"]):
                        node = node.add_variation(chess.Move.from_uci(uci))
                        if str(idx) in rec["moveComments"]:
                            node.comment = rec["moveComments"][str(idx)]
                    print(pgn_game, file=pgn_outfile, end="\n\n")

                json_record = {
                    "id": rec["id"],
                    "legacyId": rec.get("legacyId"),
                    "event": rec["event"],
                    "site": rec["site"],
                    "year": rec["year"],
                    "round": rec["round"],
                    "eco": rec["eco"],
                    "result": rec["result"],
                    "white": rec["white"],
                    "black": rec["black"],
                    "fen": rec["fen"],
                    "prevFen": rec.get("prevFen"),
                    "setupMove": rec.get("setupMove"),
                    "setupMoveSan": rec.get("setupMoveSan"),
                    "turn": rec["turn"],
                    "moves": rec["moves"],
                    "movesUci": rec["moves_uci"],
                    "sacrificeType": rec["sacrificeType"],
                    "sacrificeOffsets": rec["sacrificeOffsets"],
                    "altMoves": rec["altMoves"],
                    "comment": rec["comment"],
                    "comments": rec["comments"],
                    "moveComments": rec["moveComments"],
                    "sourcePuzzlesCount": rec["sourcePuzzlesCount"],
                    "title": title,
                }
                puzzles.append(json_record)
                if json_record["sourcePuzzlesCount"] > 1:
                    combo_count += 1
                if json_record["sacrificeType"] in ("passive", "mixed"):
                    passive_count += 1
                if json_record["altMoves"]:
                    puzzles_with_alts += 1
    except Exception:
        if pgn_outfile is not None:
            pgn_outfile.close()
        if tmp_pgn is not None and tmp_pgn.exists():
            tmp_pgn.unlink()
        raise
    else:
        if pgn_outfile is not None:
            pgn_outfile.flush()
            os.fsync(pgn_outfile.fileno())
            pgn_outfile.close()
        if tmp_pgn is not None and output_pgn is not None:
            tmp_pgn.replace(output_pgn)

    pack_payload = {
        "id": pack_id,
        "title": pack_title,
        "description": pack_description,
        "puzzles": puzzles,
    }
    atomic_write_text(
        output_json,
        json.dumps(pack_payload, indent=2, ensure_ascii=False) + "\n",
    )

    # Auto-register/update pack entry in sibling index.json if exporting into a packs/ folder
    manifest_path = output_json.parent / "index.json"
    if manifest_path.exists():
        try:
            manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
            packs_list = manifest.get("packs", [])
            entry = {
                "id": pack_id,
                "title": pack_title,
                "description": pack_description,
                "file": f"./{output_json.parent.name}/{output_json.name}",
                "count": len(puzzles),
                "updatedAt": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
            }
            existing_idx = next((i for i, p in enumerate(packs_list) if p.get("id") == pack_id), None)
            if existing_idx is not None:
                packs_list[existing_idx] = entry
            else:
                packs_list.append(entry)
            manifest["packs"] = packs_list
            atomic_write_text(
                manifest_path,
                json.dumps(manifest, indent=2, ensure_ascii=False) + "\n",
            )
            print(f"Updated pack manifest: {manifest_path}", flush=True)
        except Exception as exc:
            print(f"Warning: could not update {manifest_path}: {exc}", flush=True)

    if checkpoint_path.exists():
        try:
            checkpoint_path.unlink()
        except OSError:
            pass

    elapsed = time.time() - t0
    print(
        f"Done in {elapsed:.1f}s. Scanned {total_scanned_headers} games "
        f"({len(pending_games) + skipped_resumed} matched) -> {raw_hit_count} sacrifices merged into "
        f"{len(puzzles)} puzzles ({combo_count} combos, {passive_count} passive/mixed, "
        f"{puzzles_with_alts} with alt moves, {deduped_count} duplicate FENs skipped).",
        flush=True,
    )
    print(f"JSON pack written to: {output_json}", flush=True)
    if output_pgn:
        print(f"Merged PGN written to: {output_pgn}", flush=True)

    return puzzles


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Scan a PGN file for sound active/passive sacrifices, merge combos, dynamically trim to sharp odd-length puzzles, record alt moves, and export JSON."
    )
    parser.add_argument("--input", type=Path, default=DEFAULT_INPUT_PGN, help="Input PGN file")
    parser.add_argument("--output-json", type=Path, default=DEFAULT_OUTPUT_JSON, help="Output JSON pack path")
    parser.add_argument("--output-pgn", type=Path, default=DEFAULT_OUTPUT_PGN, help="Optional merged PGN output path")
    parser.add_argument("--no-pgn", action="store_true", help="Skip writing a merged .pgn file")
    parser.add_argument("--stockfish", type=Path, default=DEFAULT_STOCKFISH_PATH, help="Path to Stockfish executable")
    parser.add_argument("--player", type=str, default=DEFAULT_TARGET_PLAYER, help="Only include sacrifices by this player (use '' for both players)")
    parser.add_argument("--side", choices=["w", "b"], default=None, help="Optional side filter (w or b)")
    parser.add_argument("--depth", type=int, default=DEFAULT_ENGINE_DEPTH, help="Stockfish search depth")
    parser.add_argument("--multipv", type=int, default=DEFAULT_MULTIPV, help="Number of MultiPV lines to analyze")
    parser.add_argument("--workers", type=int, default=DEFAULT_WORKERS, help="Number of parallel Stockfish workers")
    parser.add_argument("--hash-mb", type=int, default=DEFAULT_HASH_MB, help="Stockfish hash size in MB per worker")
    parser.add_argument("--engine-timeout", type=float, default=DEFAULT_ENGINE_TIMEOUT, help="Per-position Stockfish timeout in seconds")
    parser.add_argument("--no-resume", action="store_true", help="Ignore and clear any existing checkpoint file for --output-json")
    parser.add_argument("--min-move", type=int, default=DEFAULT_MIN_MOVE_NUMBER, help="Skip moves before this fullmove number")
    parser.add_argument("--min-eval", type=int, default=DEFAULT_MIN_EVAL_AFTER, help="Minimum post-sacrifice eval in centipawns")
    parser.add_argument("--max-eval-before", type=int, default=DEFAULT_MAX_EVAL_BEFORE, help="Maximum pre-sacrifice eval in centipawns (skips mop-ups)")
    parser.add_argument("--max-drop", type=int, default=DEFAULT_MAX_EVAL_DROP, help="Maximum eval drop vs engine #1 in centipawns")
    parser.add_argument("--max-extra-moves", type=int, default=DEFAULT_MAX_EXTRA_SOLVER_MOVES, help="Max extra solver moves after the last sacrifice")
    parser.add_argument("--followup-gap-cp", type=int, default=DEFAULT_FOLLOWUP_GAP_CP, help="Minimum centipawn gap over #2 to keep a follow-up move")
    parser.add_argument("--followup-win-gap", type=float, default=DEFAULT_FOLLOWUP_WIN_GAP, help="Minimum win-prob %% gap over #2 to keep a follow-up move")
    parser.add_argument("--combo-window", type=int, default=DEFAULT_COMBO_WINDOW_PLIES, help="Max plies between sacrifices to merge into a combo")
    parser.add_argument("--alt-cp", type=int, default=DEFAULT_ALT_CP_TOLERANCE, help="Record alternative moves within this many centipawns")
    parser.add_argument("--alt-win-pct", type=float, default=DEFAULT_ALT_WIN_PCT_TOLERANCE, help="Record winning alternatives within this win-probability %%")
    parser.add_argument("--require-top-move", action="store_true", help="Only keep sacrifices that are Stockfish's #1 move")
    parser.add_argument("--min-gap", type=int, default=0, help="Require #1 move to beat #2 by at least this many centipawns")
    parser.add_argument("--pack-id", type=str, default=DEFAULT_PACK_ID, help="Puzzle pack ID")
    parser.add_argument("--pack-title", type=str, default=DEFAULT_PACK_TITLE, help="Puzzle pack display title")
    parser.add_argument("--pack-description", type=str, default=DEFAULT_PACK_DESCRIPTION, help="Puzzle pack subtitle")
    parser.add_argument("--limit-games", type=int, default=None, help="Only scan the first N games")
    return parser.parse_args()


if __name__ == "__main__":
    args = parse_args()
    export_sacrifices(
        input_pgn=args.input,
        output_json=args.output_json,
        output_pgn=None if args.no_pgn else args.output_pgn,
        stockfish_path=args.stockfish,
        target_player=args.player or None,
        side_filter=args.side,
        depth=args.depth,
        multipv=args.multipv,
        workers=args.workers,
        hash_mb=args.hash_mb,
        engine_timeout=args.engine_timeout,
        resume=not args.no_resume,
        min_move_number=args.min_move,
        min_eval_after=args.min_eval,
        max_eval_before=args.max_eval_before,
        max_eval_drop=args.max_drop,
        max_extra_solver_moves=args.max_extra_moves,
        followup_gap_cp=args.followup_gap_cp,
        followup_win_gap=args.followup_win_gap,
        combo_window_plies=args.combo_window,
        alt_cp_tolerance=args.alt_cp,
        alt_win_pct_tolerance=args.alt_win_pct,
        require_top_move=args.require_top_move,
        min_gap=args.min_gap,
        pack_id=args.pack_id,
        pack_title=args.pack_title,
        pack_description=args.pack_description,
        limit_games=args.limit_games,
    )
