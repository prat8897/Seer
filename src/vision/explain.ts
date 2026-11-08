/**
 * Natural-language explanations — "what this move does / leaves / what happens if you don't play it".
 * Facts come from the Vision diff (before vs after) and Stockfish lines; wording is rule-based so it is
 * instant, deterministic and testable.
 */
import { makeSquare, opposite, pvToSan, sanOf, uciForUi, fenOf } from '../lichess/rules';
import type { Chess, Move, Square, Color } from '../lichess/rules';
import { analyze, shortName, material } from './analyze';
import type { Threat, Vision } from './analyze';
import { fmtEval, judge, winChances } from '../lichess/winning';
import type { Judgement } from '../lichess/winning';
import type { PvLine } from '../lichess/engine';

export interface Explanation {
  san: string;
  uci: string;
  judgement?: Judgement;
  evalAfter?: string;
  headline: string;
  does: string[];      // ✓ what the move accomplishes
  leaves: string[];    // ⚠ what it leaves hanging / allows
  ifNot: string[];     // ⏸ what happens if you DON'T play it (pass-threat)
  reply?: { san: string[]; text: string };      // opponent's best answer
  better?: { san: string; why: string };
}

const cap = (s: string) => s[0].toUpperCase() + s.slice(1);
const colorName = (c: Color) => (c === 'white' ? 'White' : 'Black');

export function describeThreat(pos: Chess, t: Threat): string {
  const b = pos.board;
  const who = shortName(b, t.attacker);
  const vs = t.victims.map((v) => shortName(b, v));
  switch (t.kind) {
    case 'hanging': return `${cap(who)} attacks the undefended ${vs[0]}`;
    case 'capture': return `${cap(who)} wins the ${vs[0]} (${t.gain >= 3 ? 'wins material' : 'wins a pawn'}, even though it is defended)`;
    case 'fork': return `${t.note === 'royal fork' ? 'Royal fork' : 'Fork'}: ${who} hits ${vs.join(' and ')}`;
    case 'pin': return `${cap(who)} pins the ${vs[0]} to the ${vs[1]}${t.note === 'absolute pin' ? ' (it cannot legally move)' : ''}`;
    case 'skewer': return `Skewer: ${who} attacks the ${vs[0]}, and behind it the ${vs[1]}`;
    case 'check': return `${cap(who)} gives check`;
  }
}

/** key used to recognise "the same threat" before/after a move (attackers may have moved). */
const key = (t: Threat) => `${t.kind}:${t.color}:${[...t.victims].sort().join(',')}`;

export interface MoveFacts { does: string[]; leaves: string[]; v0: Vision; v1: Vision; after: Chess; san: string; uci: string; }

export function moveFacts(pos: Chess, move: Move): MoveFacts {
  const mover = pos.turn, opp = opposite(mover);
  const san = sanOf(pos, move), uci = uciForUi(pos, move);
  const v0 = analyze(pos);
  const after = pos.clone(); after.play(move);
  const v1 = analyze(after);
  const does: string[] = [], leaves: string[] = [];
  if (!('from' in move)) return { does, leaves, v0, v1, after, san, uci };

  const piece = pos.board.get(move.from)!;
  const victim = pos.board.get(move.to);
  const dst = makeSquare(move.to);
  const isCastle = piece.role === 'king' && victim?.role === 'rook' && victim.color === piece.color;

  if (isCastle) does.push('Castles: tucks the king away and connects the rooks — king safety first.');
  else if (victim) {
    const gained = victim.role === 'pawn' ? 'a pawn' : `the ${victim.role}`;
    does.push(`Captures ${gained} on ${dst}.`);
  } else if (piece.role === 'pawn' && (move.from & 7) !== (move.to & 7)) does.push('Captures en passant.');
  if (move.promotion) does.push(`Promotes to a ${move.promotion}.`);
  if (after.isCheckmate()) does.unshift('Checkmate!');
  else if (after.isCheck()) does.push('Gives check — forces a reply.');

  // development / centre
  const homeRank = mover === 'white' ? 0 : 7;
  if (!victim && (piece.role === 'knight' || piece.role === 'bishop') && (move.from >> 3) === homeRank && (move.to >> 3) !== homeRank && pos.fullmoves <= 15)
    does.push(`Develops the ${piece.role} to an active square.`);
  const central = [27, 28, 35, 36];
  if (piece.role === 'pawn' && central.includes(move.to)) does.push('Stakes a claim in the centre.');
  else if (!isCastle && piece.role !== 'pawn' && pos.fullmoves <= 15) {
    const ctrl = (v: Vision, sq: number) => v.control[sq] * (mover === 'white' ? 1 : -1);
    const gain = central.filter((c) => ctrl(v1, c) > ctrl(v0, c) + 0.3).length;
    if (gain >= 2) does.push('Increases pressure on the centre.');
  }

  // threats created
  const old = new Set(v0.threats.filter((t) => t.color === mover).map(key));
  const fresh = v1.threats.filter((t) => t.color === mover && !old.has(key(t)) && t.kind !== 'check').sort((a, b) => b.gain - a.gain);
  for (const t of fresh.slice(0, 3)) does.push(describeThreat(after, t) + '.');

  // danger resolved
  const oldAgainst = v0.threats.filter((t) => t.color === opp && t.kind !== 'check' && t.kind !== 'pin' && t.kind !== 'skewer');
  const newAgainstKeys = new Set(v1.threats.filter((t) => t.color === opp).map(key));
  for (const t of oldAgainst) {
    if (newAgainstKeys.has(key(t))) continue;
    const vSq = t.victims[0];
    const vName = shortName(pos.board, vSq);
    if (t.kind === 'fork') { does.push(`Breaks up the enemy ${t.note ?? 'fork'} threat from ${makeSquare(t.attacker)}.`); continue; }
    if (move.from === vSq) does.push(`Moves the ${vName} out of the attack from the ${shortName(pos.board, t.attacker)}.`);
    else if (move.to === t.attacker) does.push(`Removes the attacker: takes the ${shortName(pos.board, t.attacker)} that threatened your ${vName}.`);
    else if (v1.pieces.get(vSq)?.defenders.length! > (v0.pieces.get(vSq)?.defenders.length ?? 0)) does.push(`Protects the ${vName}, which was under attack.`);
    else does.push(`Neutralises the threat to your ${vName}.`);
  }

  // dangers left or created
  const oldAgainstKeys = new Set(v0.threats.filter((t) => t.color === opp).map(key));
  const newDanger = v1.threats.filter((t) => t.color === opp && t.kind !== 'check' && !oldAgainstKeys.has(key(t)));
  for (const t of newDanger.sort((a, b) => b.gain - a.gain).slice(0, 2)) leaves.push(describeThreat(after, t) + '.');
  const stillDanger = v1.threats.filter((t) => t.color === opp && oldAgainstKeys.has(key(t)) && t.gain >= 1 && t.kind !== 'pin');
  for (const t of stillDanger.slice(0, 2)) leaves.push(`Doesn't address: ${describeThreat(after, t).toLowerCase()}.`);

  return { does, leaves, v0, v1, after, san, uci };
}

export interface ExplainInput {
  pos: Chess; move: Move;
  /** Stockfish lines for `pos` (MultiPV, White POV scores); should include the played move if possible */
  lines?: PvLine[];
  /** score line for the played move specifically (searchmoves) */
  played?: PvLine;
  /** pass-threat probe: opponent's best line if mover passes */
  threat?: PvLine[];
}

export function explainMove(inp: ExplainInput): Explanation {
  const { pos, move } = inp;
  const f = moveFacts(pos, move);
  const mover = pos.turn;
  const sign = mover === 'white' ? 1 : -1;
  const ex: Explanation = { san: f.san, uci: f.uci, headline: f.san, does: f.does, leaves: f.leaves, ifNot: [] };

  const best = inp.lines?.[0];
  const played = inp.played ?? inp.lines?.find((l) => l.pv[0] === f.uci);
  if (best && played) {
    const loss = Math.max(0, (winChances(best.score) - winChances(played.score)) * sign) / 2;
    const isBest = best.pv[0] === f.uci;
    ex.judgement = judge(loss, isBest);
    ex.evalAfter = fmtEval(played.score);
    const label = { best: 'Best move', great: 'Excellent', good: 'Good', inaccuracy: 'Inaccuracy', mistake: 'Mistake', blunder: 'Blunder' }[ex.judgement];
    ex.headline = `${f.san} — ${label} (${ex.evalAfter})`;
    // opponent's best reply
    const reply = played.pv.slice(1, 5);
    if (reply.length) {
      const san = pvToSan(f.after, reply, 4);
      if (san.length) ex.reply = { san, text: `Stockfish expects ${san[0]} next${san.length > 1 ? `, then ${san.slice(1).join(', ')}` : ''}.` };
    }
    if (!isBest) {
      const bestSan = pvToSan(pos, best.pv, 1)[0];
      const bm = bestSan ? moveFromBest(pos, best.pv[0]) : undefined;
      let why = `${fmtEval(best.score)} instead of ${fmtEval(played.score)}.`;
      if (bm) { const bf = moveFacts(pos, bm); if (bf.does[0]) why = `${bf.does[0]} ${why}`; }
      ex.better = { san: bestSan ?? best.pv[0], why };
    }
  }

  // "if you don't play it" — what the opponent does if you pass
  const v0 = f.v0;
  const against = v0.threats.filter((t) => t.color !== mover && t.kind !== 'check').sort((a, b) => b.gain - a.gain);
  for (const t of against.slice(0, 2)) ex.ifNot.push(`${describeThreat(pos, t)}.`);
  const tl = inp.threat?.[0];
  if (tl && !pos.isCheck()) {
    const flipped = flipTurn(pos);
    if (flipped) {
      const san = pvToSan(flipped, tl.pv, 3);
      if (san.length) ex.ifNot.push(`If you pass, ${colorName(opposite(mover))}'s best is ${san[0]}${san.length > 1 ? ` (then ${san.slice(1).join(', ')})` : ''}.`);
    }
  }
  const missed = v0.threats.filter((t) => t.color === mover && t.immediate && t.kind !== 'check' && t.gain >= 1);
  if (missed.length && !f.does.some((d) => d.startsWith('Captures'))) ex.ifNot.push(`You also keep the option: ${describeThreat(pos, missed[0]).toLowerCase()}.`);
  if (!ex.ifNot.length) ex.ifNot.push('Nothing is hanging — no immediate tactical punishment. The cost is positional (tempo and space).');
  return ex;
}

function moveFromBest(pos: Chess, uci: string): Move | undefined {
  const [a, b] = [uci.slice(0, 2), uci.slice(2, 4)];
  const from = 'abcdefgh'.indexOf(a[0]) + 8 * (parseInt(a[1], 10) - 1);
  const to = 'abcdefgh'.indexOf(b[0]) + 8 * (parseInt(b[1], 10) - 1);
  const p = pos.board.get(from);
  if (p?.role === 'king' && Math.abs((to & 7) - (from & 7)) === 2) return { from, to: (from & ~7) + ((to & 7) > (from & 7) ? 7 : 0) };
  return { from, to, promotion: uci[4] ? ({ q: 'queen', r: 'rook', b: 'bishop', n: 'knight' } as const)[uci[4] as 'q'] : undefined };
}
export { moveFromBest };

/** Same position with the other side to move (for pass-threat PV rendering). */
export function flipTurn(pos: Chess): Chess | undefined {
  const setup = pos.toSetup();
  setup.turn = opposite(setup.turn); setup.epSquare = undefined;
  try { return (pos.constructor as typeof Chess).fromSetup(setup).unwrap(); } catch { return undefined; }
}

/** One-line material summary used in HUD */
export const materialDiff = (pos: Chess) => Math.round((material(pos.board, 'white') - material(pos.board, 'black')) * 10) / 10;
