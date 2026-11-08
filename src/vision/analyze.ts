/**
 * Seer Vision — turns a position into "what Stockfish would be thinking about":
 *   who attacks whom, who is really en prise (static exchange evaluation), forks, pins, skewers,
 *   batteries / joint pressure ("pieces that cooperate"), and square control (territory).
 * Pure functions over chessops positions → trivially unit-testable and instant (no engine needed).
 */
import {
  attacks, between, ray, bishopAttacks, rookAttacks, knightAttacks, kingAttacks, pawnAttacks,
  opposite, SquareSet, makeSquare,
} from '../lichess/rules';
import type { Chess, Square, Role, Color, Board } from '../lichess/rules';

export const VALUE: Record<Role, number> = { pawn: 1, knight: 3, bishop: 3.2, rook: 5, queen: 9, king: 100 };
export const ROLE_NAME: Record<Role, string> = { pawn: 'pawn', knight: 'knight', bishop: 'bishop', rook: 'rook', queen: 'queen', king: 'king' };

export type ThreatKind = 'capture' | 'hanging' | 'fork' | 'pin' | 'skewer' | 'check';
export interface Threat {
  kind: ThreatKind;
  attacker: Square;          // the "killer"
  victims: Square[];         // the "victims" (for pins: [pinned piece, piece behind it])
  gain: number;              // material (pawns) the killer wins if unanswered
  color: Color;              // colour of the killer
  immediate: boolean;        // killer's side is to move (can execute right now)
  note?: string;
}
export interface Link { a: Square; b: Square; kind: 'battery' | 'pressure' | 'guard'; group: number; target?: Square; }
export interface PieceInfo {
  sq: Square; color: Color; role: Role;
  attackers: Square[];   // enemy pieces attacking this one
  defenders: Square[];   // friendly pieces protecting this one
  hanging: boolean;      // attacked and loses material by SEE
  pinnedLine?: SquareSet;
}
export interface Vision {
  turn: Color;
  pieces: Map<Square, PieceInfo>;
  threats: Threat[];
  links: Link[];
  control: number[];         // +white / -black influence per square
  hangingSquares: Square[];
}

/* ───────────── attack primitives ───────────── */
export function attackersTo(board: Board, sq: Square, color: Color, occ: SquareSet): SquareSet {
  const set = rookAttacks(sq, occ).intersect(board.rooksAndQueens())
    .union(bishopAttacks(sq, occ).intersect(board.bishopsAndQueens()))
    .union(knightAttacks(sq).intersect(board.knight))
    .union(kingAttacks(sq).intersect(board.king))
    .union(pawnAttacks(opposite(color), sq).intersect(board.pawn));
  return set.intersect(board[color]).intersect(occ);
}

function leastValuable(board: Board, set: SquareSet): Square | undefined {
  let best: Square | undefined, bv = Infinity;
  for (const s of set) { const r = board.getRole(s)!; if (VALUE[r] < bv) { bv = VALUE[r]; best = s; } }
  return best;
}

/** Static exchange evaluation: net material (pawns) won by capturing on `to` with the piece on `from`. */
export function see(board: Board, from0: Square, to: Square): number {
  const target = board.get(to);
  const mover = board.get(from0);
  if (!target || !mover) return 0;
  const gain: number[] = [VALUE[target.role]];
  let occ = board.occupied;
  let side = mover.color;
  let from: Square | undefined = from0;
  let aRole: Role = mover.role;
  let d = 0;
  do {
    d++;
    gain[d] = VALUE[aRole] - gain[d - 1];
    if (Math.max(-gain[d - 1], gain[d]) < 0) break;
    occ = occ.without(from!);
    side = opposite(side);
    from = leastValuable(board, attackersTo(board, to, side, occ));
    if (from !== undefined) aRole = board.getRole(from)!;
  } while (from !== undefined);
  while (--d > 0) gain[d - 1] = -Math.max(-gain[d - 1], gain[d]);
  return gain[0];
}

/** Absolute pins against `color`'s king: pinned square → allowed ray. */
export function absolutePins(board: Board, color: Color): Map<Square, SquareSet> {
  const out = new Map<Square, SquareSet>();
  const k = board.kingOf(color);
  if (k === undefined) return out;
  const enemy = board[opposite(color)];
  const snipers = rookAttacks(k, SquareSet.empty()).intersect(board.rooksAndQueens())
    .union(bishopAttacks(k, SquareSet.empty()).intersect(board.bishopsAndQueens())).intersect(enemy);
  for (const s of snipers) {
    const b = between(k, s).intersect(board.occupied);
    if (b.size() === 1) { const p = b.first()!; if (board[color].has(p)) out.set(p, ray(k, s)); }
  }
  return out;
}

/* ───────────── main analysis ───────────── */
export function analyze(pos: Chess): Vision {
  const board = pos.board;
  const occ = board.occupied;
  const pieces = new Map<Square, PieceInfo>();
  const pinsBy: Record<Color, Map<Square, SquareSet>> = { white: absolutePins(board, 'white'), black: absolutePins(board, 'black') };

  /** squares a piece attacks, honouring absolute pins */
  const reach = (sq: Square): SquareSet => {
    const p = board.get(sq)!;
    let a = attacks(p, sq, occ);
    const pin = pinsBy[p.color].get(sq);
    if (pin) a = a.intersect(pin);
    return a;
  };

  const control = new Array<number>(64).fill(0);
  const reachMap = new Map<Square, SquareSet>();
  for (const sq of occ) {
    const p = board.get(sq)!;
    const r = reach(sq);
    reachMap.set(sq, r);
    const w = 1 / (1 + VALUE[p.role] * 0.35);
    for (const t of r) control[t] += (p.color === 'white' ? 1 : -1) * w;
  }

  for (const sq of occ) {
    const p = board.get(sq)!;
    const attackers: Square[] = [], defenders: Square[] = [];
    for (const s of attackersTo(board, sq, opposite(p.color), occ)) if (reachMap.get(s)!.has(sq)) attackers.push(s);
    for (const s of attackersTo(board, sq, p.color, occ)) if (s !== sq) defenders.push(s);
    pieces.set(sq, { sq, color: p.color, role: p.role, attackers, defenders, hanging: false, pinnedLine: pinsBy[p.color].get(sq) });
  }

  const threats: Threat[] = [];
  const hangingSquares: Square[] = [];

  // captures / hanging / checks
  for (const sq of occ) {
    const p = board.get(sq)!;
    const targets: { t: Square; gain: number }[] = [];
    for (const t of reachMap.get(sq)!) {
      const v = board.get(t);
      if (!v || v.color === p.color) continue;
      if (v.role === 'king') { threats.push({ kind: 'check', attacker: sq, victims: [t], gain: 0, color: p.color, immediate: false }); continue; }
      const g = see(board, sq, t);
      if (g > 0.01) targets.push({ t, gain: g });
    }
    for (const { t, gain } of targets) {
      const info = pieces.get(t)!;
      const hanging = info.defenders.length === 0;
      info.hanging = true;
      if (!hangingSquares.includes(t)) hangingSquares.push(t);
      threats.push({ kind: hanging ? 'hanging' : 'capture', attacker: sq, victims: [t], gain, color: p.color, immediate: p.color === pos.turn });
    }
    // fork: ≥2 profitable targets (or a check + a target)
    const checks = [...reachMap.get(sq)!].filter((t) => board.get(t)?.role === 'king' && board.getColor(t) !== p.color);
    if (targets.length + checks.length >= 2 && (targets.length >= 1)) {
      const vs = [...checks, ...targets.sort((a, b) => b.gain - a.gain).map((x) => x.t)];
      threats.push({
        kind: 'fork', attacker: sq, victims: vs, gain: targets.reduce((m, x) => Math.max(m, x.gain), 0), color: p.color, immediate: p.color === pos.turn,
        note: checks.length ? 'royal fork' : 'double attack',
      });
    }
  }

  // pins & skewers along slider rays
  for (const sq of occ) {
    const p = board.get(sq)!;
    if (p.role !== 'bishop' && p.role !== 'rook' && p.role !== 'queen') continue;
    for (const t1 of attacks(p, sq, occ)) {
      const v1 = board.get(t1);
      if (!v1 || v1.color === p.color) continue;
      const beyond = attacks(p, sq, occ.without(t1)).intersect(ray(sq, t1)).intersect(occ);
      for (const t2 of beyond) {
        if (t2 === t1 || !between(sq, t2).has(t1)) continue;
        const v2 = board.get(t2);
        if (!v2 || v2.color === p.color) continue;
        const a = VALUE[v1.role], b = VALUE[v2.role];
        const meaningful = v2.role === 'king' || (b >= 5 && (v1.role !== 'pawn' || b >= 9) && b - a >= 2);
        if (a < b && !meaningful) break;
        if (a < b) threats.push({ kind: 'pin', attacker: sq, victims: [t1, t2], gain: b - a, color: p.color, immediate: p.color === pos.turn, note: v2.role === 'king' ? 'absolute pin' : 'relative pin' });
        else if (a > b && v1.role !== 'king' && a >= 5 && b >= 3) threats.push({ kind: 'skewer', attacker: sq, victims: [t1, t2], gain: b, color: p.color, immediate: p.color === pos.turn });
        else if (v1.role === 'king' && b >= 3) threats.push({ kind: 'skewer', attacker: sq, victims: [t1, t2], gain: b, color: p.color, immediate: p.color === pos.turn, note: 'skewer through the king' });
        break;
      }
    }
  }

  // cooperation: batteries, joint pressure, and guards of contested pieces
  const links: Link[] = [];
  let group = 0;
  // joint pressure: ≥2 friendly attackers on the same enemy piece
  for (const info of pieces.values()) {
    for (const col of ['white', 'black'] as Color[]) {
      if (info.color === col) continue;
      const atk = (info.attackers.filter((s) => board.getColor(s) === col));
      if (atk.length >= 2) {
        const g = group++;
        atk.forEach((a, i) => { if (i > 0) links.push({ a: atk[0], b: a, kind: 'pressure', group: g, target: info.sq }); });
      }
    }
  }
  // batteries: slider backed up by a slider of the same colour on a compatible line
  for (const sq of occ) {
    const p = board.get(sq)!;
    if (p.role !== 'bishop' && p.role !== 'rook' && p.role !== 'queen') continue;
    for (const t of attacks(p, sq, occ)) {
      const q = board.get(t);
      if (!q || q.color !== p.color) continue;
      const diag = (sq & 7) !== (t & 7) && (sq >> 3) !== (t >> 3);
      const ok = diag ? (q.role === 'bishop' || q.role === 'queen') : (q.role === 'rook' || q.role === 'queen');
      if (ok) {
        // only meaningful if the line continues to something (enemy piece) – otherwise skip to reduce noise
        const beyond = attacks(q, t, occ.without(sq)).intersect(ray(sq, t)).diff(between(sq, t)).intersect(board[opposite(p.color)]);
        const tgt = [...beyond].find((b) => between(t, b).intersect(occ).isEmpty() );
        if (tgt !== undefined) links.push({ a: t, b: sq, kind: 'battery', group: group++, target: tgt });
      }
    }
  }
  // guards: defender → defended, only where the defended piece is under attack (so the wall of guards is the story)
  for (const info of pieces.values()) {
    if (info.attackers.length && info.defenders.length) {
      const g = group++;
      for (const d of info.defenders.slice(0, 2)) links.push({ a: d, b: info.sq, kind: 'guard', group: g });
    }
  }

  return { turn: pos.turn, pieces, threats, links, control, hangingSquares };
}

/* ───────────── readable helpers ───────────── */
export const pieceName = (board: Board, sq: Square) => { const p = board.get(sq); return p ? `${p.color === 'white' ? 'White' : 'Black'} ${p.role} on ${makeSquare(sq)}` : makeSquare(sq); };
export const shortName = (board: Board, sq: Square) => { const p = board.get(sq); return p ? `${p.role} on ${makeSquare(sq)}` : makeSquare(sq); };

/** Threats where `color`'s pieces are the victims (dangers) vs the killers (opportunities). */
export function threatsAgainst(v: Vision, color: Color): Threat[] {
  return v.threats.filter((t) => t.color !== color && t.kind !== 'check' || (t.kind === 'check' && t.color !== color));
}
export function threatsBy(v: Vision, color: Color): Threat[] { return v.threats.filter((t) => t.color === color); }

/** Material count in pawns for one side (no king). */
export function material(board: Board, color: Color): number {
  let m = 0;
  for (const sq of board[color]) { const r = board.getRole(sq)!; if (r !== 'king') m += VALUE[r]; }
  return m;
}
