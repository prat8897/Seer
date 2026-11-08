/**
 * Adapter: Stockfish (WASM, UCI) running in a Web Worker.
 * Public surface: Engine.analyse(), Engine.bestMove(), Engine.threat().
 * Swap the worker URL / protocol here if upstream changes.
 */
import type { EvalScore } from './winning';

export interface PvLine { multipv: number; depth: number; score: EvalScore; pv: string[]; }
export interface AnalyseOpts { depth?: number; movetime?: number; multipv?: number; searchmoves?: string[]; /** limit strength: Elo 1320-3190, or skill 0-20 via {skill} */ elo?: number | null; skill?: number | null; }

interface Job { fen: string; opts: AnalyseOpts; resolve: (l: PvLine[]) => void; onUpdate?: (l: PvLine[]) => void; cancelled: boolean; }

export class Engine {
  private worker: Worker;
  private ready: Promise<void>;
  private queue: Job[] = [];
  private current: Job | null = null;
  private lines = new Map<number, PvLine>();
  private flipSign = 1;
  private multipvSet = 1;

  constructor(url = `${import.meta.env.BASE_URL}engine/stockfish.js`) {
    this.worker = new Worker(url);
    this.ready = new Promise((res) => {
      const onMsg = (e: MessageEvent) => {
        const line = String(e.data);
        if (line.startsWith('uciok')) { this.send('isready'); }
        if (line.startsWith('readyok')) { this.worker.removeEventListener('message', onMsg); this.worker.addEventListener('message', (m) => this.onLine(String(m.data))); res(); }
      };
      this.worker.addEventListener('message', onMsg);
      this.send('uci');
    });
  }
  private send(cmd: string) { this.worker.postMessage(cmd); }

  /** Analyse a FEN. Newer calls cancel older queued ones; resolves with PV lines sorted by multipv. */
  analyse(fen: string, opts: AnalyseOpts = {}, onUpdate?: (l: PvLine[]) => void): Promise<PvLine[]> {
    return new Promise((resolve) => {
      for (const j of this.queue) { j.cancelled = true; j.resolve([]); }
      this.queue = [];
      if (this.current) { this.current.cancelled = true; this.send('stop'); }
      this.queue.push({ fen, opts, resolve, onUpdate, cancelled: false });
      void this.pump();
    });
  }

  private async pump() {
    await this.ready;
    if (this.current || !this.queue.length) return;
    const job = this.queue.shift()!;
    this.current = job;
    this.lines.clear();
    this.flipSign = job.fen.split(' ')[1] === 'b' ? -1 : 1; // report scores from White's POV
    const mpv = job.opts.multipv ?? 1;
    if (mpv !== this.multipvSet) { this.send(`setoption name MultiPV value ${mpv}`); this.multipvSet = mpv; }
    const elo = job.opts.elo ?? null, skill = job.opts.skill ?? null;
    if (elo) { this.send('setoption name UCI_LimitStrength value true'); this.send(`setoption name UCI_Elo value ${elo}`); this.send('setoption name Skill Level value 20'); }
    else { this.send('setoption name UCI_LimitStrength value false'); this.send(`setoption name Skill Level value ${skill ?? 20}`); }
    this.send(`position fen ${job.fen}`);
    const sm = job.opts.searchmoves?.length ? ` searchmoves ${job.opts.searchmoves.join(' ')}` : '';
    const lim = job.opts.movetime ? `movetime ${job.opts.movetime}` : `depth ${job.opts.depth ?? 12}`;
    this.send(`go ${lim}${sm}`);
  }

  private onLine(line: string) {
    const job = this.current;
    if (!job) return;
    if (line.startsWith('info') && line.includes(' pv ')) {
      const num = (k: string) => { const m = line.match(new RegExp(`\\b${k} (-?\\d+)`)); return m ? parseInt(m[1], 10) : undefined; };
      const depth = num('depth') ?? 0, multipv = num('multipv') ?? 1;
      const cp = num('cp'), mate = num('mate');
      const score: EvalScore = mate !== undefined ? { mate: mate * this.flipSign } : { cp: (cp ?? 0) * this.flipSign };
      const pv = line.split(' pv ')[1].trim().split(/\s+/);
      this.lines.set(multipv, { multipv, depth, score, pv });
      if (!job.cancelled) job.onUpdate?.(this.sorted());
    } else if (line.startsWith('bestmove')) {
      this.current = null;
      if (!job.cancelled) {
        if (!this.lines.size) { const bm = line.split(' ')[1]; if (bm && bm !== '(none)') this.lines.set(1, { multipv: 1, depth: 0, score: { cp: 0 }, pv: [bm] }); }
        job.resolve(this.sorted());
      }
      void this.pump();
    }
  }
  private sorted(): PvLine[] { return [...this.lines.values()].sort((a, b) => a.multipv - b.multipv); }

  /** Best move for playing at a chosen strength. */
  async bestMove(fen: string, level: { movetime?: number; elo?: number | null; skill?: number | null } = {}): Promise<string | undefined> {
    const l = await this.analyse(fen, { movetime: level.movetime ?? 400, multipv: 1, elo: level.elo, skill: level.skill });
    return l[0]?.pv[0];
  }

  /**
   * "Null-move" threat probe: what would the opponent do if the side to move simply passed?
   * (Flip the turn in the FEN; not valid while in check.) This is how Seer asks Stockfish
   * "what is it threatening?".
   */
  threat(fen: string, depth = 11): Promise<PvLine[]> {
    const p = fen.split(' ');
    p[1] = p[1] === 'w' ? 'b' : 'w';
    p[3] = '-';
    return this.analyse(p.join(' '), { depth, multipv: 1 });
  }
}
