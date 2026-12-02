import argparse
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
import json
import math
import os
import re
import subprocess
import time
from pathlib import Path
import chess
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


class UciEngine:
    """Lightweight synchronous UCI wrapper around Stockfish via subprocess.Popen."""

    def __init__(self, path: Path, threads: int = 1, hash_mb: int = DEFAULT_HASH_MB):
        self.path = path
        self.threads = threads
        self.hash_mb = hash_mb
        self.proc: subprocess.Popen[str] | None = None
        self.current_multipv = 1

    def __enter__(self) -> "UciEngine":
        self.proc = subprocess.Popen(
            [str(self.path)],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            text=True,
            bufsize=1,
        )
        self._send("uci")
        self._wait_for("uciok")
        self._send(f"setoption name Threads value {self.threads}")
        self._send(f"setoption name Hash value {self.hash_mb}")
        self._send("setoption name MultiPV value 1")
        self.current_multipv = 1
        self._sync()
        return self

    def __exit__(self, *args) -> None:
        if self.proc is not None:
            try:
                self._send("quit")
                self.proc.wait(timeout=5)
            except Exception:
                self.proc.kill()
            finally:
                self.proc = None

    def _send(self, cmd: str) -> None:
        assert self.proc and self.proc.stdin
        self.proc.stdin.write(cmd + "\n")
        self.proc.stdin.flush()

    def _wait_for(self, token: str) -> None:
        assert self.proc and self.proc.stdout
        while True:
            line = self.proc.stdout.readline()
            if not line or line.strip() == token:
                return

    def _sync(self) -> None:
        self._send("isready")
        self._wait_for("readyok")

    def analyse_multipv(self, fen: str, depth: int, multipv: int = 1) -> list[tuple[str, int]]:
        """Return [(uci_move, score_cp_for_side_to_move), ...] ordered by rank 1..multipv."""
        assert self.proc and self.proc.stdout
        if multipv != self.current_multipv:
            self._send(f"setoption name MultiPV value {multipv}")
            self.current_multipv = multipv
            self._sync()

        self._send(f"position fen {fen}")
        self._send(f"go depth {depth}")

        pvs: dict[int, tuple[str, int]] = {}
        while True:
            line = self.proc.stdout.readline()
            if not line:
                break
            s = line.strip()
            if s.startswith("info ") and " pv " in s and " score " in s:
                if "upperbound" in s or "lowerbound" in s:
                    continue
                m_mpv = re.search(r"\bmultipv (\d+)", s)
                m_pv = re.search(r"\bpv (\S+)", s)
                sc = parse_score_cp(s)
                if m_pv and sc is not None:
                    rank = int(m_mpv.group(1)) if m_mpv else 1
                    pvs[rank] = (m_pv.group(1), sc)
            elif s.startswith("bestmove"):
                break

        return [pvs[k] for k in sorted(pvs.keys())]


def extract_year(date_tag: str) -> str:
    if not date_tag:
        return ""
    year = date_tag.split(".")[0]
    return "" if not year or year == "????" else year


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


def classify_sacrifice_candidate(board: chess.Board, move: chess.Move) -> str | None:
    """
    Fast no-engine check returning 'active', 'passive', or None.
    - Skips positions starting in check or with only 1 legal move.
    - Simulates opponent's LEGAL captures + mover's immediate LEGAL recaptures
      (handles pins, checks, and x-ray defenders accurately).
    - Active sacrifice: moved piece (N/B/R/Q) can be legally taken for net loss >= 1 pt.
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
    is_active_piece = moved_piece.piece_type not in (chess.PAWN, chess.KING)

    # Pre-check which movable pieces were pinned to the king before `move`
    pinned_before = {sq for sq in movable_before if board.is_pinned(mover, sq)}

    board.push(move)
    try:
        saw_passive = False
        for opp_mv in list(board.legal_moves):
            if not board.is_capture(opp_mv) or board.is_en_passant(opp_mv):
                continue
            victim = board.piece_at(opp_mv.to_square)
            if not victim or victim.color != mover or victim.piece_type in (chess.PAWN, chess.KING):
                continue

            board.push(opp_mv)
            recaps = [wm for wm in board.legal_moves if wm.to_square == opp_mv.to_square]
            if recaps:
                best_after = -999
                for wm in recaps:
                    board.push(wm)
                    bal = material_balance(board, mover)
                    board.pop()
                    if bal > best_after:
                        best_after = bal
                net_loss = mat_before - best_after
            else:
                net_loss = mat_before - material_balance(board, mover)
            board.pop()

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
                alts.append({"san": san, "eval": format_score(sc)})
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


def process_game_chunk(
    chunk: list[tuple[int, dict[str, str], str, list[chess.Move]]],
    stockfish_path: Path,
    target_player: str | None,
    side_filter: str | None,
    depth: int,
    multipv: int,
    hash_mb: int,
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
) -> list[tuple[int, int, list[dict]]]:
    """Worker: Pass 1 (fast MultiPV=1 screening) + Pass 2 (dynamic odd-length slicing & altMoves)."""
    worker_results: list[tuple[int, int, list[dict]]] = []

    with UciEngine(stockfish_path, threads=1, hash_mb=hash_mb) as engine:
        for game_idx, headers, start_fen, all_moves in chunk:
            board = chess.Board(start_fen) if start_fen else chess.Board()
            game_hits: list[dict] = []
            prev_fen_for_ply: str | None = None
            prev_move_uci: list[str] | None = None
            prev_move_san: str | None = None

            # Pass 1: Fast MultiPV=1 soundness screening
            for ply, move in enumerate(all_moves):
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

            if not game_hits:
                continue

            merged_groups = merge_game_hits(game_hits, combo_window_plies)
            game_records: list[dict] = []

            # Pass 2: Dynamic odd-length puzzle construction + MultiPV altMoves
            for group in merged_groups:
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
                            # Re-verify opening move still satisfies eval window after MultiPV
                            if offset == 0 and (
                                played_score < min_eval_after
                                or pvs[0][1] > max_eval_before
                                or played_score < pvs[0][1] - (40 if hit["sac_type"] == "passive" else max_eval_drop)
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
                raw_round = headers.get("Round", "").strip()
                is_valid_round = bool(raw_round) and not all(ch in "?-. " for ch in raw_round)
                round_display = f"Round {raw_round}" if is_valid_round else ""
                eco = headers.get("ECO", "")
                result = headers.get("Result", "*")
                turn = "w" if group["mover"] == chess.WHITE else "b"
                combo_count = len(group["hits"])

                game_records.append(
                    {
                        "id": f"g{game_idx}_p{start_ply}",
                        "event": event,
                        "site": "" if site == "?" else site,
                        "date": date,
                        "year": year,
                        "raw_round": raw_round if is_valid_round else "?",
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

            worker_results.append((game_idx, len(game_hits), game_records))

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

    games_data: list[tuple[int, dict[str, str], str, list[chess.Move]]] = []
    with open(input_pgn, encoding="utf-8", errors="replace") as infile:
        game_idx = 0
        while (game := chess.pgn.read_game(infile)) is not None:
            game_idx += 1
            if limit_games is not None and game_idx > limit_games:
                break
            headers = dict(game.headers)
            start_fen = headers.get("FEN", "")
            all_moves = list(game.mainline_moves())
            games_data.append((game_idx, headers, start_fen, all_moves))

    num_workers = max(1, min(workers, len(games_data)))
    chunks: list[list[tuple[int, dict[str, str], str, list[chess.Move]]]] = [
        [] for _ in range(num_workers)
    ]
    for i, item in enumerate(games_data):
        chunks[i % num_workers].append(item)

    print(
        f"Scanning {len(games_data)} games across {num_workers} Stockfish worker(s) "
        f"(depth={depth}, multipv={multipv}, move>={min_move_number}, "
        f"eval={min_eval_after/100:+.2f}..{max_eval_before/100:+.2f})...",
        flush=True,
    )

    worker_kwargs = dict(
        stockfish_path=stockfish_path,
        target_player=target_player,
        side_filter=side_filter,
        depth=depth,
        multipv=multipv,
        hash_mb=hash_mb,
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

    all_worker_results: list[tuple[int, int, list[dict]]] = []
    if num_workers == 1:
        all_worker_results.extend(process_game_chunk(chunks[0], **worker_kwargs))
    else:
        with ThreadPoolExecutor(max_workers=num_workers) as executor:
            futures = [
                executor.submit(process_game_chunk, chunk, **worker_kwargs)
                for chunk in chunks
            ]
            for fut in futures:
                all_worker_results.extend(fut.result())

    all_worker_results.sort(key=lambda item: item[0])

    puzzles: list[dict] = []
    seen_fens: set[str] = set()
    deduped_count = 0
    raw_hit_count = 0
    combo_count = 0
    passive_count = 0
    puzzles_with_alts = 0

    output_json.parent.mkdir(parents=True, exist_ok=True)
    pgn_outfile = open(output_pgn, "w", encoding="utf-8") if output_pgn else None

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
    finally:
        if pgn_outfile is not None:
            pgn_outfile.close()

    pack_payload = {
        "id": pack_id,
        "title": pack_title,
        "description": pack_description,
        "puzzles": puzzles,
    }
    output_json.write_text(
        json.dumps(pack_payload, indent=2, ensure_ascii=False) + "\n",
        encoding="utf-8",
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
                "updatedAt": datetime.now(timezone.utc).strftime("%Y-%m-%d"),
            }
            existing_idx = next((i for i, p in enumerate(packs_list) if p.get("id") == pack_id), None)
            if existing_idx is not None:
                packs_list[existing_idx] = entry
            else:
                packs_list.append(entry)
            manifest["packs"] = packs_list
            manifest_path.write_text(
                json.dumps(manifest, indent=2, ensure_ascii=False) + "\n",
                encoding="utf-8",
            )
            print(f"Updated pack manifest: {manifest_path}")
        except Exception as exc:
            print(f"Warning: could not update {manifest_path}: {exc}")

    elapsed = time.time() - t0
    print(
        f"Done in {elapsed:.1f}s. Scanned {len(games_data)} games -> {raw_hit_count} sacrifices merged into "
        f"{len(puzzles)} puzzles ({combo_count} combos, {passive_count} passive/mixed, "
        f"{puzzles_with_alts} with alt moves, {deduped_count} duplicate FENs skipped)."
    )
    print(f"JSON pack written to: {output_json}")
    if output_pgn:
        print(f"Merged PGN written to: {output_pgn}")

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
