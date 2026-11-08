import { BASE } from './base';
import './styles/app.css';
import './generated/pieces.css';
import { createGround } from './lichess/ground';
import type { GroundApi } from './lichess/ground';
import {
  newGame, fenOf, legalMoves, moveFromUci, uciForUi, sanOf, pvToSan, opposite, chessgroundDests, parseSquare, makeSquare,
} from './lichess/rules';
import type { Chess, Move, Color, Square } from './lichess/rules';
import { Engine } from './lichess/engine';
import type { PvLine } from './lichess/engine';
import { whitePct, fmtEval } from './lichess/winning';
import { analyze, material } from './vision/analyze';
import type { Vision } from './vision/analyze';
import { explainMove, moveFacts, moveFromBest } from './vision/explain';
import type { Explanation } from './vision/explain';
import { renderVision, visionFeed, sqCenter } from './ui/overlay';
import type { VisionSettings, Level } from './ui/overlay';
import { Futures } from './ui/futures';
import { LEVELS, loadPrefs, savePrefs } from './state';
import type { Prefs } from './state';

export interface Ply { move: Move; uci: string; san: string; fenBefore: string; expl?: Explanation; source: 'user' | 'engine' | 'book' }
export interface Mode {
  id: string;
  mount(app: App): void;
  unmount(): void;
  /** return false to veto a user move (e.g. opening trainer) */
  beforeUserMove?(pos: Chess, move: Move): boolean | Promise<boolean>;
  afterMove?(ply: Ply): void;
  /** modes with their own flow disable the built-in engine opponent */
  engineOpponent: boolean;
  /** user may move either colour (browse / sandbox-like) */
  freePlay?: boolean;
  /** board is read-only */
  viewOnly?: boolean;
  restart?(): void;
}

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

export class App {
  prefs: Prefs = loadPrefs();
  engine = new Engine();
  start: Chess = newGame();
  plies: Ply[] = [];
  positions: Chess[] = [newGame()];
  view = 0;
  orient: Color = 'white';
  mode: Mode | null = null;
  ground!: GroundApi;
  futures!: Futures;
  cache = new Map<string, { lines: PvLine[]; threat?: PvLine[] }>();
  lastVision?: Vision;
  private tok = 0;
  private lockInput = false;

  // dom
  wrap = $('boardWrap'); visionSvg = $('vision') as unknown as SVGSVGElement; futSvg = $('futures') as unknown as SVGSVGElement;
  side = $('side');
  quizSvg = $('quiz') as unknown as SVGSVGElement;
  visionOverride: Level | null = null;
  onTab?: (tab: string) => void;

  boot() {
    this.orient = this.prefs.side;
    document.documentElement.classList.toggle('theme-slate', this.prefs.boardTheme === 'slate');
    this.setPieceSet(this.prefs.pieceSet);
    this.ground = createGround($('board'), {
      fen: fenOf(this.start), orientation: this.orient, coordinates: true,
      animation: { enabled: true, duration: 240 },
      highlight: { lastMove: true, check: true },
      draggable: { enabled: true, showGhost: true, distance: 3 },
      selectable: { enabled: true },
      premovable: { enabled: false },
      movable: { free: false, showDests: true, events: { after: (o, d) => void this.onGroundMove(o, d) } },
    });
    this.futures = new Futures({
      engine: this.engine, svg: this.futSvg, caption: $('caption'), tree: $('mmtree'),
      getPos: () => this.viewPos(), orient: () => this.orient, pieceSet: () => this.prefs.pieceSet,
      onEnd: () => { this.refresh(); },
    });
    this.bindLongPress();
    this.bindChrome();
    this.newGame();
  }

  /* ───────────── state helpers ───────────── */
  viewPos(): Chess { return this.positions[this.view]; }
  atLatest() { return this.view === this.plies.length; }
  userColor(pos = this.viewPos()): Color { return this.mode?.freePlay || this.preset().id === 'sandbox' ? pos.turn : this.prefs.side; }
  preset() { return LEVELS.find((l) => l.id === this.prefs.opponent) ?? LEVELS[2]; }
  save() { savePrefs(this.prefs); }
  vsSettings(): VisionSettings { const p = this.prefs; return { level: this.visionOverride ?? p.level, mine: p.mine, theirs: p.theirs, links: p.links, territory: p.territory, tactics: p.tactics }; }
  setPieceSet(set: string) {
    this.prefs.pieceSet = set; this.save();
    const host = $('boardHost'); host.className = `cg-host pieces-${set}`;
  }

  /* ───────────── game flow ───────────── */
  newGame(fen?: string, orient?: Color) {
    this.tok++; this.futures?.stop();
    this.start = newGame(fen); this.plies = []; this.positions = [this.start.clone()]; this.view = 0;
    this.orient = orient ?? this.prefs.side;
    this.ground.set({ orientation: this.orient, lastMove: undefined });
    this.syncBoard(); this.renderAll(); this.refresh();
  }

  /** Replace the whole game with a set of SAN moves from the start (used by opening trainer). */
  loadLine(sans: string[]) { this.newGame(); void sans; }

  syncBoard(animate = true) {
    const pos = this.viewPos();
    const last = this.view > 0 ? this.plies[this.view - 1] : undefined;
    const lm = last && 'from' in last.move ? [makeSquare(last.move.from), makeSquare(last.move.to)] as [string, string] : undefined;
    const canMove = this.atLatest() && !pos.isEnd() && !this.lockInput && !this.mode?.viewOnly && this.isUserTurn(pos);
    this.ground.set({
      fen: fenOf(pos), turnColor: pos.turn, orientation: this.orient,
      check: pos.isCheck(), lastMove: lm as never,
      animation: { enabled: animate, duration: 240 },
      movable: { free: false, color: canMove ? pos.turn : undefined, dests: canMove ? (chessgroundDests(pos) as never) : new Map(), showDests: true, events: { after: (o: string, d: string) => void this.onGroundMove(o, d) } },
    });
  }
  isUserTurn(pos: Chess): boolean { return !!this.mode?.freePlay || this.preset().id === 'sandbox' || pos.turn === this.prefs.side; }

  async onGroundMove(orig: string, dest: string) {
    const pos = this.viewPos();
    let move = moveFromUci(pos, orig + dest);
    if (!move) return this.syncBoard(false);
    const piece = pos.board.get(parseSquare(orig)!);
    if (piece?.role === 'pawn' && (parseSquare(dest)! < 8 || parseSquare(dest)! >= 56)) {
      const role = await this.askPromotion(pos.turn);
      move = { ...move, promotion: role } as Move;
    }
    if (!pos.isLegal(move)) return this.syncBoard(false);
    if (this.mode?.beforeUserMove) {
      this.lockInput = true;
      const ok = await this.mode.beforeUserMove(pos, move);
      this.lockInput = false;
      if (!ok) return this.syncBoard(true);
    }
    this.playMove(move, 'user');
  }

  askPromotion(color: Color): Promise<'queen' | 'rook' | 'bishop' | 'knight'> {
    return new Promise((res) => {
      const box = document.createElement('div');
      box.style.cssText = 'position:absolute;inset:0;z-index:30;display:grid;place-items:center;background:rgba(5,7,11,.7);border-radius:10px';
      const roles = ['queen', 'knight', 'rook', 'bishop'] as const;
      const ch = { queen: 'Q', knight: 'N', rook: 'R', bishop: 'B' };
      box.innerHTML = `<div style="display:flex;gap:10px;background:#12151d;padding:14px;border-radius:16px;border:1px solid rgba(255,255,255,.14)">${roles.map((r) => `<button data-r="${r}" style="width:88px;height:88px;border-radius:12px;background:rgba(255,255,255,.07)"><img src="${BASE}pieces/${this.prefs.pieceSet}/${color === 'white' ? 'w' : 'b'}${ch[r]}.svg" width="76" height="76"/></button>`).join('')}</div>`;
      box.onclick = (e) => { const b = (e.target as HTMLElement).closest('button'); if (b) { box.remove(); res(b.dataset.r as never); } };
      this.wrap.appendChild(box);
    });
  }

  playMove(move: Move, source: Ply['source']) {
    if (!this.atLatest()) { this.plies.length = this.view; this.positions.length = this.view + 1; }
    const pos = this.viewPos();
    const ply: Ply = { move, uci: uciForUi(pos, move), san: sanOf(pos, move), fenBefore: fenOf(pos), source };
    const next = pos.clone(); next.play(move);
    this.plies.push(ply); this.positions.push(next); this.view = this.plies.length;
    this.futures.stop();
    this.syncBoard();
    // instant rule-based explanation; engine judgement is added later
    ply.expl = explainMove({ pos, move });
    this.renderAll();
    this.mode?.afterMove?.(ply);
    if (source === 'user') window.dispatchEvent(new Event('seer:usermove'));
    this.refresh();
  }

  goto(i: number) {
    this.view = Math.max(0, Math.min(this.plies.length, i));
    this.tok++; this.futures.stop();
    this.syncBoard(); this.renderAll(); this.refresh();
  }

  /* ───────────── engine orchestration ───────────── */
  async refresh() {
    const my = ++this.tok;
    const pos = this.viewPos();
    const fen = fenOf(pos);
    this.renderVisionLayer();
    this.renderEval(undefined);
    if (pos.isEnd()) { this.renderEnd(pos); this.renderCands([], pos); return; }

    // engine opponent: move first (fast), analyse afterwards
    const engineTurn = this.mode?.engineOpponent !== false && this.preset().id !== 'sandbox' && pos.turn !== this.prefs.side && this.atLatest();
    if (this.mode?.viewOnly) { this.renderCands([], pos); return; }
    if (engineTurn) {
      const p = this.preset();
      const t0 = performance.now();
      const uci = await this.engine.bestMove(fen, { movetime: p.movetime, elo: p.elo ?? null, skill: p.skill ?? null });
      if (my !== this.tok) return;
      await new Promise((r) => setTimeout(r, Math.max(0, 450 - (performance.now() - t0))));
      if (my !== this.tok || !uci) return;
      const mv = moveFromUci(pos, uci);
      if (mv && pos.isLegal(mv)) this.playMove(mv, 'engine');
      return;
    }

    const cached = this.cache.get(fen);
    if (cached) { this.renderCands(cached.lines, pos); this.renderEval(cached.lines[0]); }
    const lines = await this.engine.analyse(fen, { depth: 13, multipv: 5 }, (l) => {
      if (my !== this.tok) return;
      this.cache.set(fen, { lines: l, threat: this.cache.get(fen)?.threat });
      this.renderCands(l, pos); this.renderEval(l[0]);
    });
    if (my !== this.tok || !lines.length) return;
    this.cache.set(fen, { lines, threat: this.cache.get(fen)?.threat });
    this.renderCands(lines, pos); this.renderEval(lines[0]);
    if (!pos.isCheck()) {
      const th = await this.engine.threat(fen, 10);
      if (my !== this.tok) return;
      if (th.length) this.cache.set(fen, { lines, threat: th });
    }
    await this.ensureExplanation(this.view - 1, my);
  }

  async ensureExplanation(i: number, tok: number) {
    const ply = this.plies[i];
    if (!ply) return;
    const pos = this.positions[i];
    let c = this.cache.get(ply.fenBefore);
    if (!c || c.lines.length < 3) {
      const lines = await this.engine.analyse(ply.fenBefore, { depth: 12, multipv: 4 });
      if (tok !== this.tok || !lines.length) return;
      c = { lines, threat: c?.threat }; this.cache.set(ply.fenBefore, c);
    }
    let played = c.lines.find((l) => l.pv[0] === ply.uci);
    if (!played) {
      const r = await this.engine.analyse(ply.fenBefore, { depth: 11, multipv: 1, searchmoves: [ply.uci] });
      if (tok !== this.tok) return;
      played = r[0];
    }
    if (!c.threat && !pos.isCheck()) {
      const th = await this.engine.threat(ply.fenBefore, 9);
      if (tok !== this.tok) return;
      c.threat = th;
    }
    ply.expl = explainMove({ pos, move: ply.move, lines: c.lines, played, threat: c.threat });
    this.renderExplain();
    this.renderHistory();
    if (ply.expl.judgement && ply.source === 'user') this.flash(ply.expl.judgement);
  }

  /* ───────────── rendering ───────────── */
  renderAll() {
    this.renderVisionLayer(); this.renderSideStatic(); this.renderExplain(); this.renderHistory(); this.renderMaterial();
  }

  renderVisionLayer() {
    const pos = this.viewPos();
    const v = analyze(pos);
    this.lastVision = renderVision(this.visionSvg, pos, { orient: this.orient, user: this.userColor(pos), settings: this.vsSettings() }, v);
    this.renderRadar();
    this.renderMaterial();
  }

  renderMaterial() {
    const pos = this.viewPos();
    const d = Math.round((material(pos.board, 'white') - material(pos.board, 'black')) * 10) / 10;
    const me = this.orient, opp = opposite(me);
    const sd = (c: Color) => (c === 'white' ? d : -d);
    $('oppLabel').textContent = this.mode?.id === 'openings' ? 'Opening book' : this.mode?.id === 'drill' ? 'Spot the danger' : this.preset().id === 'sandbox' ? (opp === 'white' ? 'White' : 'Black') : `Stockfish · ${this.preset().label.split(' · ')[0]}`;
    $('meLabel').textContent = this.mode?.id === 'drill' ? (this.viewPos().turn === 'white' ? 'White to move' : 'Black to move') : this.preset().id === 'sandbox' || this.mode?.freePlay ? (me === 'white' ? 'White' : 'Black') : 'You';
    $('oppMat').textContent = sd(opp) > 0 ? `+${sd(opp)}` : '';
    $('meMat').textContent = sd(me) > 0 ? `+${sd(me)}` : '';
  }

  renderEval(top?: PvLine) {
    const bar = $('evalbar'), fill = $('evalfill'), txt = $('evaltxt');
    const e = top?.score ?? { cp: 0 };
    const pct = top ? whitePct(e) : 50;
    const flipped = this.orient === 'black';
    fill.style.height = `${pct}%`;
    fill.style.top = flipped ? '0' : 'auto'; fill.style.bottom = flipped ? 'auto' : '0';
    txt.textContent = top ? fmtEval(e).replace('+', '') : '';
    txt.style.top = pct > 50 === !flipped ? '8px' : 'auto'; txt.style.bottom = pct > 50 === !flipped ? 'auto' : '8px'; txt.style.transform = 'none';
    bar.classList.toggle('black-adv', pct < 50);
    const big = document.getElementById('bigEval'); if (big) big.textContent = top ? fmtEval(e) : '…';
  }

  renderCands(lines: PvLine[], pos: Chess) {
    const el = document.getElementById('cands'); if (!el) return;
    if (!lines.length) { el.innerHTML = pos.isEnd() ? '' : '<div class="sub"><span class="spinner"></span> Stockfish is thinking…</div>'; return; }
    el.innerHTML = lines.map((l, i) => {
      const san = pvToSan(pos, l.pv, 6);
      return `<button class="cand ${i === 0 ? 'first' : ''}" data-uci="${l.pv[0]}"><span class="san">${san[0] ?? l.pv[0]}</span><span class="ev">${fmtEval(l.score)}</span><span class="line">${san.slice(1).join(' ')}</span></button>`;
    }).join('');
    const d = document.getElementById('depthLbl'); if (d) d.textContent = `depth ${lines[0].depth}`;
  }

  renderRadar() {
    const el = document.getElementById('radar'); if (!el || !this.lastVision) return;
    const pos = this.viewPos();
    const items = visionFeed(pos, this.lastVision, this.userColor(pos));
    el.innerHTML = items.length
      ? items.map((it, i) => `<div class="feed-item" data-sq="${it.squares.join(',')}" data-i="${i}"><span class="chip ${it.cls}">${it.tag}</span><span>${it.text}</span></div>`).join('')
      : '<div class="sub">Quiet position — no tactical threats on the board. Look for plans: development, centre, king safety.</div>';
  }

  renderExplain() {
    const el = document.getElementById('explain'); if (!el) return;
    const ply = this.plies[this.view - 1];
    if (!ply?.expl) { el.innerHTML = '<div class="sub">Make a move — every move gets explained: what it does, what it leaves open, and what happens if you hadn\'t played it.</div>'; return; }
    const e = ply.expl;
    const li = (arr: string[]) => arr.map((x) => `<li>${x}</li>`).join('');
    const who = ply.source === 'user' ? 'Your move' : ply.source === 'engine' ? 'Opponent\'s move' : 'Book move';
    el.innerHTML = `<div class="sub" style="margin-bottom:2px">${who} · ${Math.ceil(this.view / 2)}${this.view % 2 ? '.' : '…'}</div>
      <div class="head ${e.judgement ? 'j-' + e.judgement : ''}">${e.headline}${!e.judgement ? ' <span class="spinner"></span>' : ''}</div>
      ${e.does.length ? `<div class="sect does"><b>What it does</b><ul>${li(e.does)}</ul></div>` : ''}
      ${e.leaves.length ? `<div class="sect leaves"><b>What it leaves open</b><ul>${li(e.leaves)}</ul></div>` : ''}
      <div class="sect ifnot"><b>If you hadn't played it</b><ul>${li(e.ifNot)}</ul></div>
      ${e.reply ? `<div class="sect reply"><b>Their best answer</b><ul><li>${e.reply.text}</li></ul></div>` : ''}
      ${e.better ? `<div class="sect better"><b>Better was</b><ul><li><button class="btn" style="padding:2px 9px" data-preview="${e.better.san}">${e.better.san}</button> ${e.better.why}</li></ul></div>` : ''}`;
  }

  renderHistory() {
    const el = document.getElementById('hist'); if (!el) return;
    let html = '';
    for (let i = 0; i < this.plies.length; i += 2) {
      const w = this.plies[i], b = this.plies[i + 1];
      const mk = (p: Ply | undefined, idx: number) => p ? `<button data-goto="${idx + 1}" class="${this.view === idx + 1 ? 'cur' : ''} ${p.expl?.judgement ? 'j-' + p.expl.judgement : ''}">${p.san}${p.expl?.judgement === 'blunder' ? '??' : p.expl?.judgement === 'mistake' ? '?' : p.expl?.judgement === 'inaccuracy' ? '?!' : ''}</button>` : '<span></span>';
      html += `<span class="n">${i / 2 + 1}.</span>${mk(w, i)}${mk(b, i + 1)}`;
    }
    el.innerHTML = html || '<div class="sub" style="grid-column:1/-1">No moves yet.</div>';
    el.scrollTop = el.scrollHeight;
  }

  renderEnd(pos: Chess) {
    const o = pos.outcome();
    const msg = pos.isCheckmate() ? `Checkmate — ${pos.turn === 'white' ? 'Black' : 'White'} wins` : pos.isStalemate() ? 'Stalemate — draw' : o?.winner ? `${o.winner} wins` : 'Draw';
    this.toast(msg, 4000);
  }

  toast(msg: string, ms = 2200) {
    const t = $('toast'); t.textContent = msg; t.hidden = false;
    clearTimeout((t as unknown as { _t?: number })._t);
    (t as unknown as { _t?: number })._t = window.setTimeout(() => { t.hidden = true; }, ms);
  }
  flash(j: string) {
    const label: Record<string, string> = { best: '★ Best move', great: '✓ Excellent', good: '✓ Good', inaccuracy: '?! Inaccuracy', mistake: '? Mistake', blunder: '?? Blunder' };
    this.toast(label[j] ?? j, 1500);
  }

  /* static side panel (guide tab skeleton). Modes add their own slot. */
  renderSideStatic() {
    if (document.getElementById('cands')) return; // already built
    this.side.innerHTML = `
      <div id="slot-mode"></div>
      <div class="card" id="card-cands"><div class="row-between"><h3><span class="dot"></span>Stockfish says</h3><span class="sub" id="depthLbl"></span></div>
        <div class="row-between" style="margin-bottom:8px"><span class="big-eval" id="bigEval">…</span><span class="sub">hover a line to preview · click to play</span></div>
        <div class="cands" id="cands"></div></div>
      <div class="card explain" id="card-explain"><h3><span class="dot"></span>Move explained</h3><div id="explain"></div></div>
      <div class="card" id="card-radar"><h3><span class="dot" style="background:var(--victim)"></span>Threat radar</h3><div class="feed" id="radar"></div></div>
      <div class="card"><h3><span class="dot" style="background:var(--coop)"></span>Vision</h3>
        <div class="toggles" id="toggles"></div>
        <div class="legend">
          <span><i style="background:var(--killer)"></i>Killer — can win material</span>
          <span><i style="background:var(--victim)"></i>Victim — can be won</span>
          <span><i style="background:var(--fork)"></i>Forker — hits several at once</span>
          <span><i style="background:var(--coop)"></i>Same colour = working together</span>
          <span style="grid-column:1/-1"><i style="background:linear-gradient(90deg,var(--killer),var(--victim))"></i>Solid arrow = your chance · dashed = their threat</span>
        </div></div>
      <div class="card" id="card-game"><h3><span class="dot"></span>Game</h3><div class="hist" id="hist"></div>
        <div class="row-between" style="margin-top:10px;gap:8px;flex-wrap:wrap" id="setup"></div></div>`;
    this.renderToggles(); this.renderSetup();
  }

  renderToggles() {
    const defs: [keyof Prefs, string, string][] = [
      ['mine', 'My attacks', 'var(--good)'], ['theirs', 'Their threats', 'var(--killer)'], ['links', 'Teamwork', 'var(--coop)'],
      ['tactics', 'Tactic labels', 'var(--fork)'], ['territory', 'Territory', 'var(--gold)'],
    ];
    const el = document.getElementById('toggles')!;
    el.innerHTML = defs.map(([k, label, c]) => `<button class="toggle ${this.prefs[k] ? 'on' : ''}" data-toggle="${k}" style="--c:${c}"><i></i>${label}</button>`).join('');
  }

  renderSetup() {
    const el = document.getElementById('setup')!;
    el.innerHTML = `
      <label class="sub" style="flex:1;min-width:130px">Opponent<select id="selOpp">${LEVELS.map((l) => `<option value="${l.id}" ${l.id === this.prefs.opponent ? 'selected' : ''}>${l.label}</option>`).join('')}</select></label>
      <label class="sub" style="flex:1;min-width:100px">Play as<select id="selSide"><option value="white" ${this.prefs.side === 'white' ? 'selected' : ''}>White</option><option value="black" ${this.prefs.side === 'black' ? 'selected' : ''}>Black</option></select></label>
      <label class="sub" style="flex:1;min-width:100px">Pieces<select id="selPieces">${['cburnett', 'staunty', 'maestro', 'merida', 'california', 'alpha'].map((s) => `<option ${s === this.prefs.pieceSet ? 'selected' : ''}>${s}</option>`).join('')}</select></label>
      <label class="sub" style="flex:1;min-width:100px">Board<select id="selTheme"><option value="walnut" ${this.prefs.boardTheme === 'walnut' ? 'selected' : ''}>Walnut</option><option value="slate" ${this.prefs.boardTheme === 'slate' ? 'selected' : ''}>Slate</option></select></label>
      <button class="btn gold" id="btnStart" style="align-self:flex-end">New game</button>`;
  }

  /* hover preview of a candidate move on the futures layer */
  preview(uci?: string) {
    if (this.futures.active) return;
    if (!uci) { this.futSvg.innerHTML = ''; return; }
    const pos = this.viewPos();
    const m = moveFromUci(pos, uci);
    if (!m || !('from' in m)) return;
    const a = sqCenter(m.from, this.orient);
    const dest = pos.board.getRole(m.from) === 'king' && pos.board.getRole(m.to) === 'rook' ? m.to : m.to;
    const b = sqCenter(dest, this.orient);
    const dx = b[0] - a[0], dy = b[1] - a[1], d = Math.hypot(dx, dy) || 1;
    const ex = b[0] - (dx / d) * 22, ey = b[1] - (dy / d) * 22;
    this.futSvg.style.opacity = '1';
    this.futSvg.innerHTML = `<line x1="${a[0]}" y1="${a[1]}" x2="${ex}" y2="${ey}" stroke="#f6d98a" stroke-width="14" stroke-linecap="round" opacity=".85"/><circle cx="${b[0]}" cy="${b[1]}" r="40" fill="none" stroke="#f6d98a" stroke-width="7" class="v-pulse"/>`;
  }
  highlightSquares(sqs: number[]) {
    if (this.futures.active) return;
    this.futSvg.style.opacity = '1';
    this.futSvg.innerHTML = sqs.map((s) => { const c = sqCenter(s, this.orient); return `<circle cx="${c[0]}" cy="${c[1]}" r="48" fill="#fff" fill-opacity=".12" stroke="#fff" stroke-width="6" class="v-pulse"/>`; }).join('');
  }

  /* ───────────── input wiring ───────────── */
  bindLongPress() {
    const wrap = this.wrap;
    let timer = 0, startX = 0, startY = 0, pid = -1;
    const squareAt = (e: PointerEvent): Square | undefined => {
      const r = wrap.getBoundingClientRect();
      const x = (e.clientX - r.left) / r.width, y = (e.clientY - r.top) / r.height;
      if (x < 0 || x >= 1 || y < 0 || y >= 1) return undefined;
      const f = Math.floor(x * 8), rk = Math.floor(y * 8);
      return this.orient === 'white' ? (7 - rk) * 8 + f : rk * 8 + (7 - f);
    };
    const cancel = () => { clearTimeout(timer); timer = 0; pid = -1; };
    wrap.addEventListener('pointerdown', (e) => {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      if ((e.target as HTMLElement).closest('button')) return;
      const sq = squareAt(e);
      if (sq === undefined || !this.viewPos().board.has(sq)) return;
      startX = e.clientX; startY = e.clientY; pid = e.pointerId;
      clearTimeout(timer);
      timer = window.setTimeout(() => { void this.futures.start(sq); }, 340);
    }, { capture: true });
    wrap.addEventListener('pointermove', (e) => {
      if (e.pointerId !== pid) return;
      const dist = Math.hypot(e.clientX - startX, e.clientY - startY);
      if (dist > (this.futures.active ? 60 : 12)) { cancel(); this.futures.stop(); }
    }, { capture: true });
    const end = () => { cancel(); this.futures.stop(); };
    window.addEventListener('pointerup', end); window.addEventListener('pointercancel', end);
    wrap.addEventListener('contextmenu', (e) => e.preventDefault());
    window.addEventListener('blur', end);
  }

  bindChrome() {
    $('btnUndo').onclick = () => { if (this.plies.length) { this.view = this.atLatest() ? this.plies.length - (this.mode?.engineOpponent !== false && this.preset().id !== 'sandbox' && this.plies.length >= 2 && this.plies[this.plies.length - 1].source === 'engine' ? 2 : 1) : this.view - 1; this.view = Math.max(0, this.view); this.plies.length = this.view; this.positions.length = this.view + 1; this.tok++; this.syncBoard(); this.renderAll(); this.refresh(); } };
    $('btnFlip').onclick = () => this.flip();
    $('btnNew').onclick = () => this.mode?.id === 'train' ? this.newGame() : this.mode?.restart?.();
    document.addEventListener('keydown', (e) => {
      if ((e.target as HTMLElement).matches('input,select,textarea')) return;
      if (e.key === 'ArrowLeft') this.goto(this.view - 1);
      else if (e.key === 'ArrowRight') this.goto(this.view + 1);
      else if (e.key === 'f' || e.key === 'F') this.flip();
    });
    document.querySelectorAll<HTMLButtonElement>('#tabs button').forEach((b) => b.onclick = () => { document.querySelectorAll('#tabs button').forEach((x) => x.classList.toggle('on', x === b)); this.onTab?.(b.dataset.tab!); });
    document.querySelectorAll<HTMLButtonElement>('#level button').forEach((b) => b.onclick = () => this.setLevel(b.dataset.level as Level));
    this.side.addEventListener('click', (e) => {
      const t = e.target as HTMLElement;
      const cand = t.closest<HTMLElement>('[data-uci]');
      if (cand && this.atLatest() && this.isUserTurn(this.viewPos())) { const m = moveFromUci(this.viewPos(), cand.dataset.uci!); if (m) this.playMove(m, 'user'); this.preview(); return; }
      const tg = t.closest<HTMLElement>('[data-toggle]');
      if (tg) { const k = tg.dataset.toggle as keyof Prefs; (this.prefs[k] as boolean) = !this.prefs[k]; this.save(); this.renderToggles(); this.renderVisionLayer(); return; }
      const gt = t.closest<HTMLElement>('[data-goto]');
      if (gt) { this.goto(parseInt(gt.dataset.goto!, 10)); return; }
      const pv = t.closest<HTMLElement>('[data-preview]');
      if (pv) { const c = this.cache.get(this.plies[this.view - 1]?.fenBefore ?? ''); const u = c?.lines[0]?.pv[0]; if (u) { this.goto(this.view - 1); this.preview(u); } return; }
      if (t.id === 'btnStart') this.newGame();
    });
    this.side.addEventListener('change', (e) => {
      const t = e.target as HTMLSelectElement;
      if (t.id === 'selOpp') { this.prefs.opponent = t.value; this.save(); this.newGame(); }
      else if (t.id === 'selSide') { this.prefs.side = t.value as Color; this.save(); this.newGame(); }
      else if (t.id === 'selPieces') { this.setPieceSet(t.value); this.futures.stop(); }
      else if (t.id === 'selTheme') { this.prefs.boardTheme = t.value as 'walnut' | 'slate'; this.save(); document.documentElement.classList.toggle('theme-slate', t.value === 'slate'); }
    });
    this.side.addEventListener('pointerover', (e) => {
      const c = (e.target as HTMLElement).closest<HTMLElement>('[data-uci]');
      if (c) { this.preview(c.dataset.uci); return; }
      const f = (e.target as HTMLElement).closest<HTMLElement>('[data-sq]');
      if (f) this.highlightSquares(f.dataset.sq!.split(',').map(Number));
    });
    this.side.addEventListener('pointerout', (e) => {
      if ((e.target as HTMLElement).closest('[data-uci],[data-sq]')) this.preview();
    });
  }

  flip() { this.orient = opposite(this.orient); this.ground.set({ orientation: this.orient }); this.renderVisionLayer(); this.renderEval(this.cache.get(fenOf(this.viewPos()))?.lines[0]); this.renderMaterial(); this.futures.stop(); }
  setLevel(l: Level) {
    this.prefs.level = l; this.save();
    document.querySelectorAll<HTMLButtonElement>('#tabs button').forEach((b) => b.onclick = () => { document.querySelectorAll('#tabs button').forEach((x) => x.classList.toggle('on', x === b)); this.onTab?.(b.dataset.tab!); });
    document.querySelectorAll<HTMLButtonElement>('#level button').forEach((b) => b.classList.toggle('on', b.dataset.level === l));
    this.renderVisionLayer();
  }
  hint(msg: string) { $('hintLine').textContent = msg; }

  setMode(m: Mode) {
    this.mode?.unmount();
    this.mode = m;
    this.setAnalysisHidden(false);
    document.getElementById('app')!.dataset.mode = m.id;
    m.mount(this);
  }
  /** hide engine answers (eval, candidates, radar) – used by the Spot Drill until the reveal */
  setAnalysisHidden(b: boolean) { document.getElementById('app')!.classList.toggle('blind', b); }
}
export { moveFacts, moveFromBest, legalMoves };
