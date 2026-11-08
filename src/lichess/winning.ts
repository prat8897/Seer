/**
 * Win-chance maths, ported 1:1 from lichess-org/lila ui/lib/src/ceval/winningChances.ts
 * (kept as a tiny standalone copy so the app doesn't depend on lila's unpublished UI packages).
 * Re-checked against upstream by scripts/sync-lichess.mjs → lichess.lock.json (commit pinned).
 */
export interface EvalScore { cp?: number; mate?: number }
const MULT = -0.00368208;
const raw = (cp: number) => 2 / (1 + Math.exp(MULT * cp)) - 1;
export const cpWinningChances = (cp: number) => raw(Math.min(Math.max(-1000, cp), 1000));
const mateWinningChances = (mate: number) => raw((21 - Math.min(10, Math.abs(mate))) * 100 * (mate > 0 ? 1 : -1));
/** −1…1 from White's point of view */
export const winChances = (e: EvalScore) => (e.mate !== undefined ? mateWinningChances(e.mate) : cpWinningChances(e.cp ?? 0));
/** 0…100 white win percentage */
export const whitePct = (e: EvalScore) => 50 + 50 * winChances(e);

/** Lichess move-quality thresholds (winning-chance loss, same as lila's advice/judgments). */
export type Judgement = 'best' | 'great' | 'good' | 'inaccuracy' | 'mistake' | 'blunder';
export function judge(loss: number, isBest: boolean): Judgement {
  if (isBest || loss < 0.02) return 'best';
  if (loss < 0.05) return 'great';
  if (loss < 0.1) return 'good';
  if (loss < 0.2) return 'inaccuracy';
  if (loss < 0.3) return 'mistake';
  return 'blunder';
}
export function fmtEval(e: EvalScore): string {
  if (e.mate !== undefined) return (e.mate > 0 ? '#' : '-#') + Math.abs(e.mate);
  const v = (e.cp ?? 0) / 100;
  return (v > 0 ? '+' : '') + v.toFixed(1);
}
