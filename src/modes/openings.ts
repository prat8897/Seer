/**
 * Opening trainer — powered by lichess-org/chess-openings (3 800+ named lines).
 *  • Browse: walk the book tree move by move, every continuation named.
 *  • Drill : you play one side of a chosen line, the book plays the other; a wrong move is explained
 *            (what it does vs the book move, plus Stockfish's verdict, so you learn WHY the book move exists).
 */
import type { App, Mode, Ply } from '../app';
import { OPENINGS, openingTrie, walkTrie, identify, weight } from '../lichess/openings';
import type { Opening, TrieNode } from '../lichess/openings';
import { Chess, parseSan, fenOf, makeSan, moveFromUci } from '../lichess/rules';
import type { Move, Color } from '../lichess/rules';
import { moveFacts } from '../vision/explain';
import { fmtEval } from '../lichess/winning';

const norm = (s: string) => s.replace(/[+#?!]/g, '');
const FEATURED = ['Italian Game', "Ruy Lopez", 'Sicilian Defense: Najdorf', 'Queen\'s Gambit Declined', "King's Indian Defense", 'French Defense: Winawer', 'Caro-Kann Defense: Classical', 'London System', "Queen's Gambit Accepted", 'Scotch Game', 'English Opening', 'Slav Defense', 'Nimzo-Indian Defense', 'Pirc Defense', 'Dutch Defense', 'Catalan Opening'];

export function createOpeningsMode(): Mode & { app?: App } {
  let app: App;
  let sub: 'browse' | 'drill' = 'drill';
  let selected: Opening | undefined;
  let query = '';
  let line: string[] = [];
  let userSide: Color = 'white';
  let idx = 0;           // plies of `line` played so far
  let feedback = '';
  let done = false;
  let mistakes = 0;
  let timer = 0;

  const featured = () => FEATURED.map((n) => OPENINGS.find((o) => o.name === n) ?? OPENINGS.find((o) => o.name.startsWith(n))).filter(Boolean) as Opening[];
  const results = () => {
    const q = query.trim().toLowerCase();
    if (!q) return featured();
    return OPENINGS.filter((o) => o.name.toLowerCase().includes(q) || o.eco.toLowerCase() === q).slice(0, 60);
  };

  const render = () => {
    const slot = document.getElementById('slot-mode'); if (!slot) return;
    document.getElementById('app')!.dataset.sub = sub;
    const list = results();
    const pct = line.length ? Math.round((idx / line.length) * 100) : 0;
    const sans = app.plies.map((p) => p.san);
    const current = identify(sans);
    const node = walkTrie(sans.map(norm));
    slot.innerHTML = `
      <div class="card">
        <div class="row-between"><h3><span class="dot"></span>Opening trainer</h3>
          <div class="seg" id="opSub"><button data-sub="drill" class="${sub === 'drill' ? 'on' : ''}">Drill</button><button data-sub="browse" class="${sub === 'browse' ? 'on' : ''}">Browse</button></div></div>
        ${sub === 'drill' ? drillHtml(pct) : browseHtml(current, node)}
      </div>
      <div class="card"><h3><span class="dot"></span>${query ? 'Results' : 'Popular openings'}</h3>
        <input type="search" id="opQ" placeholder="Search 3 800+ openings (e.g. Sicilian, Dragon, E60)…" value="${query.replace(/"/g, '&quot;')}" style="margin-bottom:8px"/>
        <div class="oplist">${list.map((o) => `<button class="op" data-op="${OPENINGS.indexOf(o)}"><span class="eco">${o.eco}</span><span class="nm">${o.name}<div class="sub">${o.pgn.length > 54 ? o.pgn.slice(0, 54) + '…' : o.pgn}</div></span></button>`).join('') || '<div class="sub">No matches.</div>'}</div></div>`;
    const q = document.getElementById('opQ') as HTMLInputElement | null;
    if (q && document.activeElement?.id === 'opQ') q.setSelectionRange(q.value.length, q.value.length);
  };

  const drillHtml = (pct: number) => {
    if (!selected) return '<div class="sub">Pick an opening below, choose your side, and play the book moves from memory. Wrong move? You\'ll see exactly why the book differs.</div>';
    return `<div style="font-size:17px;font-weight:800;margin-bottom:2px">${selected.name}</div>
      <div class="sub" style="margin-bottom:10px">${selected.eco} · ${selected.pgn}</div>
      <div class="progress" style="margin-bottom:10px"><div style="width:${pct}%"></div></div>
      <div class="row-between" style="gap:8px;flex-wrap:wrap">
        <div class="seg" id="opSide"><button data-side="white" class="${userSide === 'white' ? 'on' : ''}">Play White</button><button data-side="black" class="${userSide === 'black' ? 'on' : ''}">Play Black</button></div>
        <div style="display:flex;gap:6px"><button class="btn" id="opHint">💡 Hint</button><button class="btn" id="opRestart">Restart</button></div>
      </div>
      ${done ? `<div class="sect does" style="margin-top:12px"><b>Line complete</b><ul><li>${mistakes === 0 ? 'Flawless — no mistakes.' : `${mistakes} slip${mistakes > 1 ? 's' : ''}; run it again until it is automatic.`} You can now press &amp; hold pieces to explore the typical plans from here.</li></ul></div>` : ''}
      ${feedback ? `<div style="margin-top:12px">${feedback}</div>` : ''}`;
  };

  const browseHtml = (current: Opening | undefined, node: ReturnType<typeof walkTrie>) => {
    const kids = node ? [...node.children.values()].sort((a, b) => weight(b) - weight(a)).slice(0, 10) : [];
    const nameOf = (n: NonNullable<typeof node>) => {
      if (n.opening) return n.opening.name;
      let c = [...n.children.values()].sort((a, b) => weight(b) - weight(a))[0];
      while (c && !c.opening) c = [...c.children.values()][0];
      return c?.opening?.name ?? '';
    };
    return `<div style="font-size:17px;font-weight:800;margin-bottom:2px">${current ? current.name : app.plies.length ? 'Off the book (or a rare line)' : 'Starting position'}</div>
      <div class="sub" style="margin-bottom:10px">${current ? current.eco + ' · ' : ''}Play any move on the board, or follow the book:</div>
      <div class="cands">${kids.map((k) => `<button class="cand" data-bookmove="${k.san}"><span class="san">${k.san}</span><span class="ev">${weight(k)}</span><span class="line">${nameOf(k)}</span></button>`).join('') || '<div class="sub">No further book moves — you\'re out of theory.</div>'}</div>`;
  };

  const startDrill = () => {
    clearTimeout(timer);
    if (!selected) return render();
    line = selected.sans; idx = 0; done = false; mistakes = 0; feedback = '';
    app.prefs.side = userSide;
    app.newGame();
    app.hint(`Play the ${selected.name} as ${userSide}. Hold a piece to preview ideas; 💡 for a hint.`);
    render();
    scheduleOpponent();
  };

  const scheduleOpponent = () => {
    clearTimeout(timer);
    if (sub !== 'drill' || !selected || done) return;
    const pos = app.viewPos();
    if (idx >= line.length) { done = true; render(); app.toast('Line complete ✔', 2500); gain(25 - mistakes * 5); return; }
    if (pos.turn === userSide) return;
    timer = window.setTimeout(() => {
      const mv = parseSan(app.viewPos(), line[idx]);
      if (!mv) return;
      idx++;
      app.playMove(mv, 'book');
    }, 650);
  };
  const gain = (xp: number) => { app.prefs.xp += Math.max(5, xp); app.save(); };

  const mode: Mode & { app?: App } = {
    id: 'openings', engineOpponent: false,
    get freePlay() { return sub === 'browse'; },
    restart() { startDrill(); },
    mount(a: App) {
      app = a; mode.app = a;
      document.getElementById('btnNew')!.textContent = 'Restart';
      app.hint('Pick an opening, then play the book moves from memory.');
      const slot = document.getElementById('slot-mode')!;
      slot.onclick = (e) => {
        const t = e.target as HTMLElement;
        const op = t.closest<HTMLElement>('[data-op]');
        const s = t.closest<HTMLElement>('[data-sub]');
        const sd = t.closest<HTMLElement>('[data-side]');
        const bm = t.closest<HTMLElement>('[data-bookmove]');
        if (op) { selected = OPENINGS[parseInt(op.dataset.op!, 10)]; if (sub === 'browse') { sub = 'drill'; } startDrill(); }
        else if (s) { sub = s.dataset.sub as 'browse' | 'drill'; if (sub === 'browse') { clearTimeout(timer); app.newGame(undefined, 'white'); app.hint('Browse the book: every continuation is named.'); } else startDrill(); render(); }
        else if (sd) { userSide = sd.dataset.side as Color; startDrill(); }
        else if (bm) { const mv = parseSan(app.viewPos(), bm.dataset.bookmove!); if (mv) app.playMove(mv, 'book'); }
        else if (t.id === 'opRestart') startDrill();
        else if (t.id === 'opHint') {
          const pos = app.viewPos();
          if (!selected || pos.turn !== userSide || idx >= line.length) return;
          const mv = parseSan(pos, line[idx]);
          if (mv && 'from' in mv) { const lm = moveFromUci(pos, ''); void lm; app.preview(`${'abcdefgh'[mv.from & 7]}${(mv.from >> 3) + 1}${'abcdefgh'[mv.to & 7]}${(mv.to >> 3) + 1}`); setTimeout(() => app.preview(), 1800); mistakes += 0.5; }
        }
      };
      slot.oninput = (e) => { const t = e.target as HTMLInputElement; if (t.id === 'opQ') { query = t.value; render(); (document.getElementById('opQ') as HTMLInputElement)?.focus(); } };
      render();
      if (selected) startDrill(); else { app.prefs.side = userSide; app.newGame(); }
    },
    unmount() { clearTimeout(timer); const slot = document.getElementById('slot-mode'); if (slot) { slot.onclick = null; slot.oninput = null; } },
    async beforeUserMove(pos: Chess, move: Move) {
      if (sub === 'browse') return true;
      if (!selected || done) return true;
      const san = makeSan(pos, move);
      const expected = line[idx];
      if (norm(san) === norm(expected)) { idx++; feedback = ''; return true; }
      // another book move?
      const node = walkTrie(app.plies.map((p) => norm(p.san)));
      const alt = node?.children.get(norm(san)) ?? [...(node?.children.entries() ?? [])].find(([k]) => norm(k) === norm(san))?.[1];
      if (alt) {
        let c = alt; while (!c.opening && c.children.size) c = [...c.children.values()].sort((a, b) => weight(b) - weight(a))[0];
        app.toast(`Also book: ${c.opening?.name ?? 'another line'} — switching`, 2600);
        line = [...app.plies.map((p) => p.san), ...pathTo(alt, c)]; 
        selected = c.opening ?? selected; idx++;
        return true;
      }
      // wrong → explain
      mistakes++;
      const bookMove = parseSan(pos, expected);
      const f = moveFacts(pos, move);
      const fb = bookMove ? moveFacts(pos, bookMove) : undefined;
      feedback = `<div class="sect leaves"><b>Not the book move</b><ul>
        <li>You played <b style="display:inline;color:var(--text)">${san}</b>: ${f.does[0] ?? 'a quiet move.'} ${f.leaves[0] ?? ''}</li>
        <li>The book plays <b style="display:inline;color:var(--gold2)">${expected}</b>: ${fb?.does[0] ?? 'it keeps the standard setup.'}</li>
        <li id="opSF"><span class="spinner"></span> asking Stockfish how bad your move really is…</li></ul></div>`;
      render();
      app.toast(`Book move was ${expected}`, 2400);
      void (async () => {
        const fen = fenOf(pos);
        const [mine, book] = await Promise.all([
          app.engine.analyse(fen, { depth: 11, searchmoves: [uciOf(pos, move)] }),
          Promise.resolve(null),
        ]);
        void book;
        const bl = await app.engine.analyse(fen, { depth: 11, searchmoves: bookMove ? [uciOf(pos, bookMove)] : undefined });
        const el = document.getElementById('opSF'); if (!el || !mine[0] || !bl[0]) return;
        const diff = Math.abs((mine[0].score.cp ?? 0) - (bl[0].score.cp ?? 0));
        el.innerHTML = `Stockfish: your ${san} <b style="display:inline;color:var(--text)">${fmtEval(mine[0].score)}</b> vs book ${expected} <b style="display:inline;color:var(--gold2)">${fmtEval(bl[0].score)}</b> — ${diff < 30 ? 'a fine alternative, just not this line.' : diff < 90 ? 'playable but gives up some of the opening\'s point.' : 'the book move matters here — it avoids a real problem.'}`;
      })();
      return false;
    },
    afterMove(_ply: Ply) { render(); scheduleOpponent(); },
  };
  return mode;
}

function uciOf(pos: Chess, m: Move): string {
  if (!('from' in m)) return '';
  const f = (s: number) => `${'abcdefgh'[s & 7]}${(s >> 3) + 1}`;
  let to = m.to;
  if (pos.board.getRole(m.from) === 'king' && pos.board.getRole(m.to) === 'rook' && pos.board.getColor(m.to) === pos.board.getColor(m.from)) to = (m.from & ~7) + ((m.to & 7) > (m.from & 7) ? 6 : 2);
  return f(m.from) + f(to) + (m.promotion ? ({ queen: 'q', rook: 'r', bishop: 'b', knight: 'n' } as Record<string, string>)[m.promotion] : '');
}
function pathTo(from: TrieNode, to: TrieNode): string[] {
  const out: string[] = [from.san];
  let c = from;
  while (c !== to && c.children.size) { c = [...c.children.values()].sort((a, b) => weight(b) - weight(a))[0]; out.push(c.san); }
  return out;
}
export { openingTrie };
