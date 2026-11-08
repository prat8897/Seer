import { describe, it, expect } from 'vitest';
import { newGame } from '../src/lichess/rules';
import { rootScores, minimaxTree, principalVariation } from '../src/vision/minimax';

describe('minimax', () => {
  it('takes a hanging queen', () => {
    const pos = newGame('4k3/8/8/3q4/8/8/8/3RK3 w - - 0 1');
    const r = rootScores(pos, 3);
    expect(r[0].m.uci).toBe('d1d5');
  });
  it('finds mate in one', () => {
    const pos = newGame('6k1/5ppp/8/8/8/8/8/R3K3 w - - 0 1');
    expect(rootScores(pos, 2)[0].m.uci).toBe('a1a8');
  });
  it('builds a tree with a PV', () => {
    const t = minimaxTree(newGame(), 3, [3, 2, 2]);
    expect(t).toHaveLength(3);
    expect(principalVariation(t).length).toBe(3);
  });
});
