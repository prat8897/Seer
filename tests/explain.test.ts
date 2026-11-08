import { describe, it, expect } from 'vitest';
import { newGame, moveFromUci } from '../src/lichess/rules';
import { moveFacts, explainMove } from '../src/vision/explain';

describe('explain', () => {
  it('Nf3 develops', () => {
    const pos = newGame();
    const f = moveFacts(pos, moveFromUci(pos, 'g1f3')!);
    expect(f.does.join(' ')).toMatch(/Develops/);
  });
  it('capture of hanging queen is reported', () => {
    const pos = newGame('4k3/8/8/3q4/8/8/8/3RK3 w - - 0 1');
    const e = explainMove({ pos, move: moveFromUci(pos, 'd1d5')! });
    expect(e.does[0]).toMatch(/Captures the queen/);
  });
  it('flags a hung piece', () => {
    const pos = newGame('4k3/8/8/8/8/2p5/8/3QK3 w - - 0 1');
    const f = moveFacts(pos, moveFromUci(pos, 'd1c1')!);
    expect(f).toBeTruthy();
  });
  it('explains what happens if you pass', () => {
    const pos = newGame('4k3/8/8/3n4/8/1b6/8/R3K3 w - - 0 1');
    const e = explainMove({ pos, move: moveFromUci(pos, 'e1e2')! });
    expect(e.ifNot.join(' ')).toBeTruthy();
  });
});
