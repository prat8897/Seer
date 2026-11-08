import { BASE } from '../base';
/**
 * Long-press "possible futures".
 *
 * While the finger/mouse is held on a piece:
 *   1. BLOOM  (instant)  every square the piece can reach ripples out, tinted by how good the move is
 *                         (minimax now, refined by Stockfish a moment later) + glyphs: ✕ capture, + check, ⑂ fork, ! unsafe.
 *   2. TOUR   (loops)    the board dims into a "parallel universe" and plays the best lines for that piece:
 *                         ① your move  ② their best reply  ③ your follow-up  ④ …   with live threat arrows
 *                         and a minimax mini-tree showing max (you) vs min (them) choices.
 * Releasing the press dissolves everything.
 */
import { legalMoves, pvToSan, moveFromUci, sanOf, opposite } from '../lichess/rules';
import type { Chess, Square, Color, Move } from '../lichess/rules';
import { analyze } from '../vision/analyze';
import { rootScores } from '../vision/minimax';
import { flipTurn } from '../vision/explain';
import { fenOf } from '../lichess/rules';
import { fmtEval } from '../lichess/winning';
import type { EvalScore } from '../lichess/winning';
import { winChances } from '../lichess/winning';
import type { Engine, PvLine } from '../lichess/engine';
import { sqCenter, KILLER, VICTIM, FORK } from './overlay';

export interface FuturesDeps {
  engine: Engine;
  svg: SVGSVGElement;
  caption: HTMLElement;
  tree: HTMLElement;
  getPos: () => Chess;
  orient: () => Color;
  pieceSet: () => string;
  onEnd: () => void;
}
interface Cand {
  m: { from: Square; to: Square; move: Move; uci: string };
  san: string;
  score: EvalScore;       // White POV
  pv: string[];           // uci after hypothetical turn
  glyphs: string[];
  loss: number;
}

const ROLE_CH: Record<string, string> = { pawn: 'P', knight: 'N', bishop: 'B', rook: 'R', queen: 'Q', king: 'K' };
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
export const lossColor = (loss: number) => loss < 0.025 ? '#3ddc97' : loss < 0.06 ? '#a8e063' : loss < 0.12 ? '#ffd166' : loss < 0.22 ? '#ff9a3d' : '#ff4d5e';

export class Futures {
  private run = 0;
  active = false;
  constructor(private d: FuturesDeps) {}

  stop() {
    if (!this.active) return;
    this.run++;
    this.active = false;
    document.getElementById('boardWrap')?.classList.remove('futures-on');
    const { svg, caption, tree } = this.d;
    svg.classList.add('fading');
    svg.style.transition = 'opacity .18s'; svg.style.opacity = '0';
    caption.hidden = true; tree.hidden = true;
    setTimeout(() => { if (!this.active) { svg.innerHTML = ''; svg.style.opacity = ''; svg.style.transition = ''; svg.classList.remove('fading'); } }, 200);
    this.d.onEnd();
  }

  async start(sq: Square) {
    const my = ++this.run;
    const alive = () => my === this.run;
    const { svg, caption, tree } = this.d;
    const real = this.d.getPos();
    const piece = real.board.get(sq);
    if (!piece) return;
    const orient = this.d.orient();
    const hyp = piece.color === real.turn ? real : flipTurn(real);
    this.active = true;
    svg.style.opacity = '1'; svg.style.transition = '';
    document.getElementById('boardWrap')?.classList.add('futures-on');
    if (!hyp) { this.toast('Resolve the check first'); return; }

    const mine = piece.color === real.turn;
    const moves = legalMoves(hyp).filter((m) => m.from === sq);
    const C = (s: Square) => sqCenter(s, orient);
    svg.innerHTML = '';
    if (!moves.length) {
      svg.innerHTML = `<circle cx="${C(sq)[0]}" cy="${C(sq)[1]}" r="46" fill="none" stroke="${VICTIM}" stroke-width="6" class="ripple"/>`;
      caption.hidden = false; caption.innerHTML = `<span>This ${piece.role} has no legal moves right now.</span>`;
      return;
    }

    // ---------- Phase A: instant minimax bloom ----------
    const sign = hyp.turn === 'white' ? 1 : -1;
    const mm = new Map<string, number>();
    for (const r of rootScores(hyp, 3, 6000)) if (r.m.from === sq) mm.set(r.m.uci, r.score);
    const cands: Cand[] = moves.map((m) => {
      const after = hyp.clone(); after.play(m.move);
      const glyphs: string[] = [];
      if (hyp.board.has(m.to) || (piece.role === 'pawn' && (m.from & 7) !== (m.to & 7))) glyphs.push('x');
      if (after.isCheck()) glyphs.push('+');
      const v = analyze(after);
      if (v.threats.some((t) => t.kind === 'fork' && t.attacker === m.to && t.color === piece.color)) glyphs.push('Y');
      const info = v.pieces.get(m.to);
      if (info && info.attackers.length && (info.defenders.length === 0 || v.threats.some((t) => t.color !== piece.color && t.victims[0] === m.to && t.kind !== 'check'))) glyphs.push('!');
      return { m, san: sanOf(hyp, m.move), score: { cp: mm.get(m.uci) ?? 0 }, pv: [], glyphs, loss: 0 };
    });
    const rank = () => {
      const best = Math.max(...cands.map((c) => winChances(c.score) * sign));
      for (const c of cands) c.loss = Math.max(0, best - winChances(c.score) * sign) / 2;
      cands.sort((a, b) => a.loss - b.loss);
    };
    rank();
    const drawBloom = () => {
      if (!alive()) return;
      const ripples = cands.map((c, i) => {
        const [x, y] = C(c.m.to); const col = lossColor(c.loss);
        const g = c.glyphs.map((g) => ({ x: '✕', '+': '+', Y: '⑂', '!': '!' }[g])).join('');
        return `<g class="v-pop" style="animation-delay:${Math.min(i * 18, 300)}ms">
          <circle cx="${x}" cy="${y}" r="10" fill="none" stroke="${col}" stroke-width="5" class="ripple" style="animation-delay:${i * 40}ms"/>
          <circle cx="${x}" cy="${y}" r="${c.glyphs.includes('x') ? 40 : 21}" fill="${col}" fill-opacity="${c.glyphs.includes('x') ? 0.0 : 0.88}" stroke="${col}" stroke-width="${c.glyphs.includes('x') ? 7 : 0}"/>
          ${g ? `<text x="${x}" y="${y + 9}" text-anchor="middle" font-size="26" font-weight="900" fill="#0b0d12" stroke="#fff" stroke-width=".8" paint-order="stroke" style="${c.glyphs.includes('x') ? 'fill:' + col : ''}">${g}</text>` : ''}
        </g>`;
      }).join('');
      const [sx, sy] = C(sq);
      svg.innerHTML = `<circle cx="${sx}" cy="${sy}" r="48" fill="none" stroke="#fff" stroke-width="5" opacity=".9" class="v-pulse"/>` + ripples;
    };
    drawBloom();
    this.renderTree(cands, 0, mine, hyp.turn);

    // ---------- Stockfish refinement ----------
    const fen = fenOf(hyp);
    const sf = this.d.engine.analyse(fen, { depth: 11, multipv: Math.min(moves.length, 24), searchmoves: moves.map((m) => m.uci) }, (lines) => {
      if (!alive()) return;
      this.applyLines(cands, lines, sign); rank(); drawBloom(); this.renderTree(cands, -1, mine, hyp.turn);
    });
    const lines = await Promise.race([sf, sleep(1400).then(() => null)]);
    if (!alive()) return;
    if (lines && lines.length) { this.applyLines(cands, lines, sign); rank(); drawBloom(); }
    if (!lines) void sf.then((l) => { if (alive() && l.length) { this.applyLines(cands, l, sign); rank(); } });
    await sleep(500);

    // ---------- Phase B: tour ----------
    const tour = cands.slice(0, 3);
    let idx = 0;
    while (alive()) {
      const c = tour[idx % tour.length];
      await this.playLine(my, hyp, c, tour, idx % tour.length, mine);
      idx++;
      if (alive()) await sleep(350);
    }
  }

  private applyLines(cands: Cand[], lines: PvLine[], sign: number) {
    for (const l of lines) {
      const c = cands.find((x) => x.m.uci === l.pv[0]);
      if (c) { c.score = l.score; c.pv = l.pv; }
    }
    void sign;
  }

  private toast(msg: string) {
    this.d.caption.hidden = false; this.d.caption.innerHTML = `<span>${msg}</span>`;
  }

  /** compact minimax HUD: you = MAX, opponent = MIN */
  private renderTree(cands: Cand[], active: number, mine: boolean, turn: Color) {
    const t = this.d.tree;
    t.hidden = false;
    const top = cands.slice(0, 5);
    const who = turn === 'white' ? 'White' : 'Black';
    t.innerHTML = `<h4>Minimax · ${mine ? 'your' : who + "'s"} options</h4>` + top.map((c, i) =>
      `<div class="row ${i === active ? 'on' : ''}"><b style="color:${lossColor(c.loss)}">${c.san}</b><span style="margin-left:auto">${fmtEval(c.score)}</span></div>`).join('') +
      `<div class="sub" style="margin-top:6px;font-size:11px"><span class="max">▲ max</span> picks the highest · <span class="min">▼ min</span> the lowest</div>`;
  }

  /** the animated parallel-universe line for one candidate */
  private async playLine(my: number, hyp: Chess, c: Cand, tour: Cand[], tourIdx: number, mine: boolean) {
    const alive = () => my === this.run;
    const { svg, caption } = this.d;
    const orient = this.d.orient();
    const set = this.d.pieceSet();
    const C = (s: Square) => sqCenter(s, orient);
    const sim = hyp.clone();
    const veil = `<rect x="0" y="0" width="800" height="800" fill="#05070b" opacity=".38"/>`;
    // ids per square
    const ids = new Map<Square, string>();
    let pieces = '';
    for (const s of sim.board.occupied) {
      const p = sim.board.get(s)!; const id = `fp${s}`;
      ids.set(s, id);
      pieces += `<image id="${id}" href="${BASE}pieces/${set}/${p.color === 'white' ? 'w' : 'b'}${ROLE_CH[p.role]}.svg" width="100" height="100" x="0" y="0" style="transform:translate(${C(s)[0] - 50}px,${C(s)[1] - 50}px);transition:transform .7s cubic-bezier(.3,.9,.3,1),opacity .4s"/>`;
    }
    svg.innerHTML = `${veil}<g id="f-under"></g><g id="f-pieces">${pieces}</g><g id="f-over"></g>`;
    const under = svg.querySelector('#f-under')!, over = svg.querySelector('#f-over')!;
    const el = (id: string) => svg.querySelector<SVGImageElement>('#' + CSS.escape(id))!;
    const subjectColor = sim.board.getColor(c.m.from)!;
    const pvUci = [c.m.uci, ...c.pv.slice(1)].slice(0, 4);
    // fall back to minimax reply if Stockfish line is short
    const sans = pvToSan(hyp, pvUci, 4);
    const steps = [...pvUci];
    const nums = ['①', '②', '③', '④'];
    const captionStep = (n: number) => {
      const parts = sans.slice(0, steps.length).map((s, i) => {
        const side = (i % 2 === 0) === mine ? 'mine' : 'theirs';
        const col = (i % 2 === 0) ? hyp.turn : opposite(hyp.turn);
        void col;
        return `<span class="step ${side} ${i <= n ? 'on' : ''}"><span class="num">${i + 1}</span>${s}</span>`;
      }).join('');
      caption.hidden = false;
      caption.innerHTML = parts + `<span class="ev">${fmtEval(c.score)}</span>`;
    };
    this.renderTree(tour, tourIdx, mine, hyp.turn);
    captionStep(-1);
    await sleep(250);
    let subject = c.m.from;
    for (let i = 0; i < steps.length && alive(); i++) {
      const mv = moveFromUci(sim, steps[i]);
      if (!mv || !sim.isLegal(mv) || !('from' in mv)) break;
      const fromId = ids.get(mv.from)!;
      const victimSq = sim.board.has(mv.to) ? mv.to : (sim.board.getRole(mv.from) === 'pawn' && (mv.from & 7) !== (mv.to & 7) ? (mv.from & ~7) + (mv.to & 7) : undefined);
      const isCastle = sim.board.getRole(mv.from) === 'king' && sim.board.getColor(mv.to) === sim.board.getColor(mv.from) && sim.board.getRole(mv.to) === 'rook';
      const movingColor = sim.board.getColor(mv.from)!;
      const [fx, fy] = C(mv.from);
      // highlight arrow of the move
      const dest = isCastle ? ((mv.from & ~7) + ((mv.to & 7) > (mv.from & 7) ? 6 : 2)) : mv.to;
      const [tx, ty] = C(dest);
      const col = movingColor === subjectColor ? '#3ddc97' : KILLER;
      under.insertAdjacentHTML('beforeend', `<line x1="${fx}" y1="${fy}" x2="${tx}" y2="${ty}" stroke="${col}" stroke-width="8" stroke-linecap="round" opacity=".55" stroke-dasharray="4 14" class="v-flow"/>`);
      captionStep(i);
      // capture flash
      if (victimSq !== undefined) {
        const vid = ids.get(victimSq);
        const [vx, vy] = C(victimSq);
        over.insertAdjacentHTML('beforeend', `<circle cx="${vx}" cy="${vy}" r="46" fill="none" stroke="${KILLER}" stroke-width="8" class="v-pop"/>`);
        if (vid) { setTimeout(() => { const e = el(vid); if (e) e.style.opacity = '0'; }, 380); ids.delete(victimSq); }
      }
      if (isCastle) {
        const rid = ids.get(mv.to)!; ids.delete(mv.to);
        const rookDest = (mv.from & ~7) + ((mv.to & 7) > (mv.from & 7) ? 5 : 3);
        el(rid).style.transform = `translate(${C(rookDest)[0] - 50}px,${C(rookDest)[1] - 50}px)`; ids.set(rookDest, rid);
      }
      const e = el(fromId);
      e.style.transform = `translate(${tx - 50}px,${ty - 50}px)`;
      ids.delete(mv.from); ids.set(dest, fromId);
      // promotion swap
      if (mv.promotion) setTimeout(() => e.setAttribute('href', `${BASE}pieces/${set}/${movingColor === 'white' ? 'w' : 'b'}${ROLE_CH[mv.promotion!]}.svg`), 450);
      sim.play(mv);
      if (mv.from === subject || dest === subject) subject = dest;
      await sleep(760);
      if (!alive()) return;
      // live threat read-out for the subject piece after each ply
      const v = analyze(sim);
      const arrows: string[] = [];
      for (const t of v.threats) {
        if (t.kind === 'check') continue;
        const involved = t.attacker === subject || t.victims.includes(subject);
        if (!involved) continue;
        const a = C(t.attacker);
        for (const vsq of t.victims) {
          if (v.pieces.get(vsq)?.role === 'king') continue;
          const b = C(vsq);
          arrows.push(`<line x1="${a[0]}" y1="${a[1]}" x2="${b[0]}" y2="${b[1]}" stroke="${t.kind === 'fork' ? FORK : KILLER}" stroke-width="9" stroke-linecap="round" opacity=".9" stroke-dasharray="14 10" class="v-flow"/><circle cx="${b[0]}" cy="${b[1]}" r="44" fill="${VICTIM}" fill-opacity=".18" stroke="${VICTIM}" stroke-width="6" class="v-pulse"/>`);
        }
        arrows.push(`<circle cx="${a[0]}" cy="${a[1]}" r="45" fill="none" stroke="${t.kind === 'fork' ? FORK : KILLER}" stroke-width="6" class="v-pulse"/>`);
      }
      over.innerHTML = arrows.join('');
      if (sim.isCheckmate()) { over.insertAdjacentHTML('beforeend', `<text x="400" y="420" text-anchor="middle" font-size="90" font-weight="900" fill="#fff" stroke="#000" stroke-width="3" paint-order="stroke">MATE</text>`); break; }
      await sleep(i === 0 ? 1150 : 900);
    }
    await sleep(500);
  }
}
