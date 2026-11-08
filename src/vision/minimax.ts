import { legalMoves, uciForUi, sanOf } from '../lichess/rules';
import type { Chess, Move, Square, Role } from '../lichess/rules';

const CP: Record<Role, number> = { pawn: 100, knight: 320, bishop: 330, rook: 500, queen: 900, king: 0 };
const MATE = 100000;

/** Static evaluation in centipawns from White's point of view: material + centre + advancement. */
export function evaluate(pos: Chess): number {
  let s = 0;
  for (const sq of pos.board.occupied) {
    const p = pos.board.get(sq)!;
    const file = sq & 7, rank = sq >> 3;
    const cdist = Math.abs(file - 3.5) + Math.abs(rank - 3.5);
    let v = CP[p.role];
    if (p.role === 'pawn') v += (p.color === 'white' ? rank - 1 : 6 - rank) * 6 + (4 - cdist) * 3;
    else if (p.role === 'knight' || p.role === 'bishop') v += (4 - cdist) * 8;
    else if (p.role === 'queen') v += (4 - cdist) * 2;
    s += p.color === 'white' ? v : -v;
  }
  return s;
}

const isCapture = (pos: Chess, m: Move) => 'from' in m && (pos.board.has(m.to) || (pos.board.getRole(m.from) === 'pawn' && (m.from & 7) !== (m.to & 7)));
function order(pos: Chess, ms: ReturnType<typeof legalMoves>) {
  return ms.sort((a, b) => score(pos, b.move) - score(pos, a.move));
}
function score(pos: Chess, m: Move): number {
  if (!('from' in m)) return 0;
  const victim = pos.board.getRole(m.to);
  const mover = pos.board.getRole(m.from)!;
  let s = 0;
  if (victim) s += 10 * CP[victim] - CP[mover] / 10 + 10000;
  if (m.promotion) s += 8000;
  return s;
}

export interface Counter { nodes: number; limit: number; }

function qsearch(pos: Chess, alpha: number, beta: number, ply: number, c: Counter): number {
  c.nodes++;
  const sign = pos.turn === 'white' ? 1 : -1;
  const stand = sign * evaluate(pos);
  if (ply > 6 || c.nodes > c.limit) return stand;
  if (stand >= beta) return stand;
  if (stand > alpha) alpha = stand;
  const caps = order(pos, legalMoves(pos).filter((m) => isCapture(pos, m.move)));
  for (const m of caps) {
    const next = pos.clone(); next.play(m.move);
    const v = -qsearch(next, -beta, -alpha, ply + 1, c);
    if (v >= beta) return v;
    if (v > alpha) alpha = v;
  }
  return alpha;
}

/** Negamax alpha-beta. Returns score for the side to move (centipawns). */
export function negamax(pos: Chess, depth: number, alpha: number, beta: number, ply: number, c: Counter): number {
  c.nodes++;
  const ms = legalMoves(pos);
  if (!ms.length) return pos.isCheck() ? -MATE + ply : 0;
  if (pos.isInsufficientMaterial()) return 0;
  if (depth <= 0 || c.nodes > c.limit) return qsearch(pos, alpha, beta, ply, c);
  let best = -Infinity;
  for (const m of order(pos, ms)) {
    const next = pos.clone(); next.play(m.move);
    const v = -negamax(next, depth - 1, -beta, -alpha, ply + 1, c);
    if (v > best) best = v;
    if (v > alpha) alpha = v;
    if (alpha >= beta) break;
  }
  return best;
}

export interface MMNode {
  uci: string; san: string; from: Square; to: Square;
  /** centipawns, White's POV, after this move with best play to `depth` */
  score: number;
  /** who is choosing at THIS node's parent ('max' = White picking, 'min' = Black picking) */
  chooser: 'max' | 'min';
  best?: boolean;     // on the principal variation of its parent
  children: MMNode[]; // top replies (selective)
}

/** Score every legal root move (full-window so every score is exact), best first for the mover. */
export function rootScores(pos: Chess, depth: number, limit = 40000): { m: ReturnType<typeof legalMoves>[number]; score: number }[] {
  const sign = pos.turn === 'white' ? 1 : -1;
  const out = legalMoves(pos).map((m) => {
    const next = pos.clone(); next.play(m.move);
    const c: Counter = { nodes: 0, limit };
    const v = -negamax(next, depth - 1, -Infinity, Infinity, 1, c);
    return { m, score: v * sign };
  });
  return out.sort((a, b) => sign * (b.score - a.score));
}

/**
 * Build a pruned minimax tree for visualisation: at every ply keep the `widths[ply]` best moves.
 * Scores are exact backed-up minimax values (White POV).
 */
export function minimaxTree(pos: Chess, depth: number, widths: number[] = [4, 3, 2]): MMNode[] {
  if (depth <= 0) return [];
  const chooser: 'max' | 'min' = pos.turn === 'white' ? 'max' : 'min';
  const scored = rootScores(pos, Math.max(1, depth), 12000).slice(0, widths[0] ?? 2);
  return scored.map((r, i) => {
    const next = pos.clone();
    const san = sanOf(pos, r.m.move);
    next.play(r.m.move);
    return {
      uci: uciForUi(pos, r.m.move), san, from: r.m.from, to: r.m.to, score: r.score, chooser, best: i === 0,
      children: depth > 1 ? minimaxTree(next, depth - 1, widths.slice(1)) : [],
    };
  });
}

/** Principal variation by repeatedly taking the best-scored child. */
export function principalVariation(nodes: MMNode[]): MMNode[] {
  const out: MMNode[] = [];
  let cur = nodes;
  while (cur.length) { const b = cur.find((n) => n.best) ?? cur[0]; out.push(b); cur = b.children; }
  return out;
}
