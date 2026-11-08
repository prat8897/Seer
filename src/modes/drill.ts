/**
 * Spot Drill — the habit loop. Vision is switched OFF, a tactical position appears, and you click every piece
 * that is really under threat (hanging, forked, pinned, winnable). Then Seer reveals what Stockfish-style
 * vision sees. Repeat fast: the goal is that you start seeing it without the overlay.
 */
import type { App, Mode } from '../app';
import { newGame, legalMoves, makeFen } from '../lichess/rules';
import type { Chess, Square } from '../lichess/rules';
import { OPENINGS } from '../lichess/openings';
import { parseSan } from '../lichess/rules';
import { analyze } from '../vision/analyze';
import { describeThreat } from '../vision/explain';
import { rootScores } from '../vision/minimax';
import { sqCenter, VICTIM } from '../ui/overlay';

function targetsOf(pos: Chess): Set<Square> {
  const t = new Set<Square>();
  const v = analyze(pos);
  for (const th of v.threats) {
    if (th.kind === 'check' || th.gain < 1) continue;
    if (th.kind === 'fork') th.victims.forEach((x) => v.pieces.get(x)?.role !== 'king' && t.add(x));
    else t.add(th.victims[0]);
  }
  return t;
}

function generate(): { pos: Chess; targets: Set<Square> } {
  for (let attempt = 0; attempt < 60; attempt++) {
    const pos = newGame();
    const o = OPENINGS[Math.floor(Math.random() * OPENINGS.length)];
    const take = Math.min(o.sans.length, 4 + Math.floor(Math.random() * 6));
    for (const s of o.sans.slice(0, take)) { const m = parseSan(pos, s); if (!m) break; pos.play(m); }
    const extra = 4 + Math.floor(Math.random() * 14);
    let ok = true;
    for (let i = 0; i < extra && ok; i++) {
      const roots = rootScores(pos, 1);
      if (!roots.length) { ok = false; break; }
      const pool = Math.random() < 0.3 ? legalMoves(pos) : roots.slice(0, 6).map((r) => r.m);
      pos.play(pool[Math.floor(Math.random() * pool.length)].move);
      if (i >= 3 && !pos.isCheck() && !pos.isEnd()) {
        const tg = targetsOf(pos);
        if (tg.size >= 1 && tg.size <= 4 && Math.random() < 0.55) return { pos, targets: tg };
      }
    }
  }
  // fallback: a known fork
  const pos = newGame('r1bqkb1r/pppp1ppp/2n2n2/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 4 4');
  return { pos, targets: targetsOf(pos) };
}

export function createDrillMode(): Mode {
  let app: App;
  let targets = new Set<Square>();
  let picked = new Set<Square>();
  let revealed = false;
  let t0 = 0;
  let solved = 0, tried = 0;
  let clickHandler: ((e: PointerEvent) => void) | null = null;

  const slot = () => document.getElementById('slot-mode')!;

  const drawPicks = () => {
    const parts: string[] = [];
    for (const s of picked) {
      const [x, y] = sqCenter(s, app.orient);
      if (!revealed) parts.push(`<circle cx="${x}" cy="${y}" r="44" fill="${VICTIM}" fill-opacity=".2" stroke="${VICTIM}" stroke-width="7"/>`);
      else if (targets.has(s)) parts.push(`<circle cx="${x}" cy="${y}" r="44" fill="#3ddc97" fill-opacity=".25" stroke="#3ddc97" stroke-width="8" class="v-pop"/>`);
      else parts.push(`<circle cx="${x}" cy="${y}" r="44" fill="#ff4d5e" fill-opacity=".15" stroke="#ff4d5e" stroke-width="6" stroke-dasharray="8 8"/><path d="M${x - 18},${y - 18}L${x + 18},${y + 18}M${x + 18},${y - 18}L${x - 18},${y + 18}" stroke="#ff4d5e" stroke-width="8" stroke-linecap="round"/>`);
    }
    if (revealed) for (const s of targets) if (!picked.has(s)) {
      const [x, y] = sqCenter(s, app.orient);
      parts.push(`<circle cx="${x}" cy="${y}" r="46" fill="${VICTIM}" fill-opacity=".22" stroke="${VICTIM}" stroke-width="8" class="v-pulse"/>`);
    }
    app.quizSvg.innerHTML = parts.join('');
  };

  const render = (result?: string) => {
    const s = app.prefs;
    slot().innerHTML = `<div class="card">
      <div class="row-between"><h3><span class="dot"></span>Spot drill</h3><span class="sub">Level ${1 + Math.floor(s.xp / 100)} · ${s.xp} XP · 🔥 ${s.streak} (best ${s.best})</span></div>
      <div style="font-size:16px;font-weight:800;margin-bottom:4px">${revealed ? 'Here\'s what the vision sees' : 'Which pieces are in real danger?'}</div>
      <div class="sub" style="margin-bottom:12px">${revealed ? '' : `Vision is off. Click every piece that can be won — hanging, forked, pinned or out-traded. ${targets.size} to find. <b style="color:var(--text)">${app.viewPos().turn === 'white' ? 'White' : 'Black'} to move.</b>`}</div>
      ${result ?? ''}
      <div style="display:flex;gap:8px;margin-top:10px">
        ${revealed ? '<button class="btn gold" id="dNext" style="flex:1">Next position →</button>' : `<button class="btn gold" id="dCheck" style="flex:1">Check (${picked.size} selected)</button><button class="btn" id="dSkip">Skip</button>`}
      </div></div>
      <div class="card"><h3><span class="dot" style="background:var(--coop)"></span>Session</h3>
        <div class="stats"><div class="stat"><b>${solved}</b><span>perfect</span></div><div class="stat"><b>${tried}</b><span>attempted</span></div><div class="stat"><b>${tried ? Math.round((solved / tried) * 100) : 0}%</b><span>accuracy</span></div></div></div>`;
  };

  const next = () => {
    revealed = false; picked = new Set(); app.visionOverride = 'off'; app.setAnalysisHidden(true);
    const g = generate();
    targets = g.targets;
    app.newGame(makeFen(g.pos.toSetup()), g.pos.turn);
    app.visionOverride = 'off';
    app.renderVisionLayer();
    app.quizSvg.innerHTML = '';
    t0 = performance.now();
    render();
  };

  const check = () => {
    const hits = [...picked].filter((s) => targets.has(s)).length;
    const wrong = picked.size - hits;
    const missed = targets.size - hits;
    const perfect = wrong === 0 && missed === 0;
    const secs = (performance.now() - t0) / 1000;
    tried++;
    let xp = hits * 10 - wrong * 4 + (perfect && secs < 12 ? 5 : 0);
    xp = Math.max(0, xp);
    if (perfect) { solved++; app.prefs.streak++; app.prefs.best = Math.max(app.prefs.best, app.prefs.streak); } else app.prefs.streak = 0;
    app.prefs.xp += xp; app.save();
    revealed = true;
    app.visionOverride = null; app.setAnalysisHidden(false);
    app.renderVisionLayer();
    drawPicks();
    const v = analyze(app.viewPos());
    const lines = v.threats.filter((t) => t.kind !== 'check' && t.gain >= 1).sort((a, b) => b.gain - a.gain).slice(0, 5).map((t) => `<li>${describeThreat(app.viewPos(), t)}.</li>`).join('');
    render(`<div class="${perfect ? 'j-best' : wrong || missed ? 'j-mistake' : ''}" style="font-weight:800;margin-bottom:6px">${perfect ? `✓ Perfect${secs < 12 ? ' and fast' : ''}! +${xp} XP` : `${hits}/${targets.size} found · ${wrong} false alarm${wrong === 1 ? '' : 's'} · +${xp} XP`}</div>
      <div class="sect does"><b>What was there</b><ul>${lines || '<li>Nothing forced — a quiet position.</li>'}</ul></div>
      <div class="sub" style="margin-top:6px">Tip: hold any piece to see what it could do next.</div>`);
  };

  return {
    id: 'drill', engineOpponent: false, viewOnly: true, freePlay: true,
    restart() { next(); },
    mount(a: App) {
      app = a;
      document.getElementById('btnNew')!.textContent = 'Skip';
      app.hint('Click the pieces that are in danger — then reveal. Vision is hidden on purpose.');
      clickHandler = (e: PointerEvent) => {
        if (revealed || (e.target as HTMLElement).closest('button')) return;
        const r = app.wrap.getBoundingClientRect();
        const x = (e.clientX - r.left) / r.width, y = (e.clientY - r.top) / r.height;
        if (x < 0 || x >= 1 || y < 0 || y >= 1) return;
        const f = Math.floor(x * 8), rk = Math.floor(y * 8);
        const sq = app.orient === 'white' ? (7 - rk) * 8 + f : rk * 8 + (7 - f);
        if (!app.viewPos().board.has(sq)) return;
        if (app.futures.active) return;
        if (picked.has(sq)) picked.delete(sq); else picked.add(sq);
        drawPicks(); render();
      };
      // use click (not pointerdown) so long-press futures can still fire without toggling a pick
      app.wrap.addEventListener('click', clickHandler as never);
      slot().onclick = (e) => {
        const t = e.target as HTMLElement;
        if (t.id === 'dCheck') check();
        else if (t.id === 'dNext' || t.id === 'dSkip') next();
      };
      next();
    },
    unmount() {
      if (clickHandler) app.wrap.removeEventListener('click', clickHandler as never);
      app.visionOverride = null; app.quizSvg.innerHTML = ''; app.setAnalysisHidden(false);
      slot().onclick = null;
    },
  };
}
