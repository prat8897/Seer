/**
 * Adapter: chessops (Lichess's rules library).
 * The rest of Seer imports chess logic ONLY from here, so an upstream API change is a one-file fix.
 */
export { Chess } from 'chessops/chess';
export { parseFen, makeFen, INITIAL_FEN } from 'chessops/fen';
export { parseSquare, makeSquare, makeUci, parseUci, squareFile, squareRank, opposite } from 'chessops/util';
export { makeSan, parseSan } from 'chessops/san';
export {
  attacks, between, ray, kingAttacks, knightAttacks, pawnAttacks, bishopAttacks, rookAttacks, queenAttacks,
} from 'chessops/attacks';
export { SquareSet } from 'chessops/squareSet';
export { isNormal } from 'chessops/types';
export type { Square, Role, Color, Move, NormalMove, Piece } from 'chessops/types';
export type { Board } from 'chessops/board';

import { Chess } from 'chessops/chess';
import { parseFen, makeFen, INITIAL_FEN } from 'chessops/fen';
import { makeSquare, makeUci, parseUci } from 'chessops/util';
import { makeSan } from 'chessops/san';
import type { Move, Square } from 'chessops/types';

export const newGame = (fen = INITIAL_FEN): Chess => Chess.fromSetup(parseFen(fen).unwrap()).unwrap();
export const fenOf = (pos: Chess): string => makeFen(pos.toSetup());
export const sqName = (s: Square) => makeSquare(s);

/** Every legal move as [from, to, move], promotions collapse to queen unless `all`. */
export function legalMoves(pos: Chess): { from: Square; to: Square; move: Move; uci: string }[] {
  const out: { from: Square; to: Square; move: Move; uci: string }[] = [];
  const ctx = pos.ctx();
  for (const [from, dests] of pos.allDests(ctx)) {
    for (const to of dests) {
      const isPromo = pos.board.getRole(from) === 'pawn' && (to < 8 || to >= 56);
      const move: Move = isPromo ? { from, to, promotion: 'queen' } : { from, to };
      out.push({ from, to, move, uci: makeUci(move) });
    }
  }
  return out;
}

/** Castling in chessops is king-takes-rook; chessground/UCI GUIs use king-two-squares. Normalise. */
export function moveFromUci(pos: Chess, uci: string): Move | undefined {
  const m = parseUci(uci);
  if (!m || !('from' in m)) return m;
  const piece = pos.board.get(m.from);
  if (piece?.role === 'king' && Math.abs((m.to & 7) - (m.from & 7)) === 2) {
    const rank = m.from & ~7;
    const rookFile = (m.to & 7) > (m.from & 7) ? 7 : 0;
    return { from: m.from, to: rank + rookFile };
  }
  return m;
}
export function uciForUi(pos: Chess, move: Move): string {
  // castling moves are king->rook internally; convert to king-two-squares for UCI/chessground
  if ('from' in move) {
    const p = pos.board.get(move.from);
    if (p?.role === 'king' && pos.board.get(move.to)?.role === 'rook' && pos.board.getColor(move.to) === p.color) {
      const rank = move.from & ~7;
      return makeUci({ from: move.from, to: rank + ((move.to & 7) > (move.from & 7) ? 6 : 2) });
    }
  }
  return makeUci(move);
}
export const sanOf = (pos: Chess, move: Move) => makeSan(pos, move);

/** SAN line from a UCI pv starting at `pos` (stops on illegal). */
export function pvToSan(pos: Chess, uciMoves: string[], max = 8): string[] {
  const p = pos.clone();
  const out: string[] = [];
  for (const u of uciMoves.slice(0, max)) {
    const m = moveFromUci(p, u);
    if (!m || !p.isLegal(m)) break;
    out.push(makeSan(p, m));
    p.play(m);
  }
  return out;
}

export { chessgroundDests, chessgroundMove } from 'chessops/compat';
