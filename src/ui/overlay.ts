/**
 * Vision overlay — draws what Stockfish "sees" on top of the Lichess chessground board.
 *
 * Colour language (the whole point of the app):
 *   🔴 EMBER  = killer  (piece that can win material)
 *   🔵 ICE    = victim  (piece that can be won)
 *   🟣 MAGENTA= forker  (one killer, several victims)
 *   🟢 / 🟡 / 🟣 shared hue = pieces that WORK TOGETHER (battery, joint attack) – same colour = same team-up
 *   solid glowing arrows = what you can do now, dashed flowing arrows = what your opponent is threatening
 */
import { makeSquare } from '../lichess/rules';
import type { Chess, Square, Color } from '../lichess/rules';
import { analyze } from '../vision/analyze';
import type { Vision, Threat } from '../vision/analyze';
import { describeThreat } from '../vision/explain';

export type Level = 'full' | 'hint' | 'off';
export interface VisionSettings {
  level: Level;
  mine: boolean;        // killers belonging to the user
  theirs: boolean;      // opponent threats
  links: boolean;       // cooperation
  territory: boolean;   // square control tint
  tactics: boolean;     // forks / pins / skewers badges
}
export const KILLER = '#ff5a3c', FORK = '#ff2d95', VICTIM = '#35d0ff';
export const COOP = ['#2ee6a6', '#ffd166', '#a78bfa', '#ff9ecd'];

export const sqCenter = (sq: Square, orient: Color): [number, number] => {
  const f = sq & 7, r = sq >> 3;
  return orient === 'white' ? [f * 100 + 50, (7 - r) * 100 + 50] : [(7 - f) * 100 + 50, r * 100 + 50];
};
export const sqRect = (sq: Square, orient: Color): [number, number] => { const [x, y] = sqCenter(sq, orient); return [x - 50, y - 50]; };

function shorten(a: [number, number], b: [number, number], s0: number, s1: number): [[number, number], [number, number]] {
  const dx = b[0] - a[0], dy = b[1] - a[1], d = Math.hypot(dx, dy) || 1;
  return [[a[0] + (dx / d) * s0, a[1] + (dy / d) * s0], [b[0] - (dx / d) * s1, b[1] - (dy / d) * s1]];
}

let uid = 0;
function arrow(a: [number, number], b: [number, number], c0: string, c1: string, o: { width?: number; dashed?: boolean; glow?: boolean; opacity?: number; curve?: number } = {}): string {
  const w = o.width ?? 9;
  const [p, q] = shorten(a, b, 30, 26);
  const id = `g${uid++}`;
  const dx = q[0] - p[0], dy = q[1] - p[1], d = Math.hypot(dx, dy) || 1;
  const ux = dx / d, uy = dy / d, nx = -uy, ny = ux;
  const head = w * 2.1;
  const bx = q[0] - ux * head, by = q[1] - uy * head;
  const curve = o.curve ?? 0;
  const mx = (p[0] + bx) / 2 + nx * curve, my = (p[1] + by) / 2 + ny * curve;
  const body = curve ? `M${p[0]},${p[1]} Q${mx},${my} ${bx},${by}` : `M${p[0]},${p[1]} L${bx},${by}`;
  const hx = q[0], hy = q[1];
  const tipDir = curve ? (() => { const tx = bx - mx, ty = by - my, td = Math.hypot(tx, ty) || 1; return [tx / td, ty / td]; })() : [ux, uy];
  const tx0 = hx - tipDir[0] * head, ty0 = hy - tipDir[1] * head;
  const tnx = -tipDir[1], tny = tipDir[0];
  return `<g opacity="${o.opacity ?? 1}">
    <defs><linearGradient id="${id}" gradientUnits="userSpaceOnUse" x1="${p[0]}" y1="${p[1]}" x2="${q[0]}" y2="${q[1]}"><stop offset="0" stop-color="${c0}"/><stop offset="1" stop-color="${c1}"/></linearGradient></defs>
    ${o.glow ? `<path d="${body}" fill="none" stroke="${c0}" stroke-width="${w + 10}" stroke-linecap="round" opacity=".22"/>` : ''}
    <path d="${body}" fill="none" stroke="url(#${id})" stroke-width="${w}" stroke-linecap="round" class="${o.dashed ? 'v-flow' : ''}"/>
    <polygon points="${hx},${hy} ${tx0 + tnx * head * .62},${ty0 + tny * head * .62} ${tx0 - tnx * head * .62},${ty0 - tny * head * .62}" fill="${c1}"/>
  </g>`;
}

function ring(c: [number, number], color: string, o: { r?: number; w?: number; cls?: string; fill?: boolean; dash?: string } = {}): string {
  const r = o.r ?? 44;
  return `<circle cx="${c[0]}" cy="${c[1]}" r="${r}" fill="${o.fill ? color : 'none'}" fill-opacity="${o.fill ? 0.16 : 0}" stroke="${color}" stroke-width="${o.w ?? 6}" ${o.dash ? `stroke-dasharray="${o.dash}"` : ''} class="${o.cls ?? ''}"/>`;
}
function squareGlow(sq: Square, orient: Color, color: string, opacity = 0.28, cls = ''): string {
  const [x, y] = sqRect(sq, orient);
  return `<rect x="${x}" y="${y}" width="100" height="100" fill="${color}" opacity="${opacity}" class="${cls}"/>`;
}
function pill(c: [number, number], label: string, color: string, dx = 30, dy = -34): string {
  const w = label.length * 11.5 + 18;
  const x = Math.min(Math.max(c[0] + dx, w / 2 + 2), 798 - w / 2), y = Math.min(Math.max(c[1] + dy, 14), 790);
  return `<g class="pill v-pop"><rect x="${x - w / 2}" y="${y - 14}" width="${w}" height="26" rx="13" fill="#0a0c12" stroke="${color}" stroke-width="3"/><text x="${x}" y="${y + 6}" text-anchor="middle" fill="${color}">${label}</text></g>`;
}

export interface OverlayCtx { orient: Color; user: Color; settings: VisionSettings; }

/** Render the vision for `pos` into `svg`. Returns the Vision for reuse (feeds, quizzes). */
export function renderVision(svg: SVGSVGElement, pos: Chess, ctx: OverlayCtx, vision = analyze(pos)): Vision {
  const { orient, user, settings: s } = ctx;
  if (s.level === 'off') { svg.innerHTML = ''; return vision; }
  const C = (sq: Square) => sqCenter(sq, orient);
  const out: string[] = [];

  // territory tint
  if (s.territory && s.level === 'full') {
    for (let sq = 0; sq < 64; sq++) {
      const v = vision.control[sq];
      if (Math.abs(v) < 0.05) continue;
      const a = Math.min(0.42, Math.abs(v) * 0.2);
      out.push(squareGlow(sq, orient, v > 0 ? '#fff4c9' : '#4b2cff', a));
    }
  }

  const visible = (t: Threat) => (t.color === user ? s.mine : s.theirs);
  const rankT = (a: Threat, b: Threat) => b.gain - a.gain;
  const pick = (col: Color) => vision.threats.filter((t) => t.color === col && visible(t)).sort(rankT).slice(0, 7);
  const threats = [...pick('white'), ...pick('black')];

  // HINT level: faint pulsing dots only – "something is wrong here, find it"
  if (s.level === 'hint') {
    const seen = new Set<number>();
    for (const t of threats) {
      if (t.kind === 'check') continue;
      for (const v of t.victims.slice(0, t.kind === 'pin' || t.kind === 'skewer' ? 1 : 9)) {
        if (seen.has(v)) continue; seen.add(v);
        const c = C(v);
        out.push(`<circle cx="${c[0] + 34}" cy="${c[1] - 34}" r="9" fill="${VICTIM}" class="v-pulse"/>`);
      }
    }
    svg.innerHTML = out.join('');
    return vision;
  }

  const victimSet = new Map<number, Threat[]>();
  const killerSet = new Map<number, Threat[]>();
  for (const t of threats) {
    if (t.kind === 'check') continue;
    const vs = t.kind === 'pin' ? [t.victims[0]] : t.kind === 'skewer' ? [t.victims[0]] : t.victims;
    for (const v of vs) { if (!victimSet.has(v)) victimSet.set(v, []); victimSet.get(v)!.push(t); }
    if (!killerSet.has(t.attacker)) killerSet.set(t.attacker, []); killerSet.get(t.attacker)!.push(t);
  }

  // cooperation links first (underneath)
  if (s.links) {
    const groupColor = new Map<number, string>();
    let gi = 0;
    for (const l of vision.links) {
      if (l.kind === 'guard') continue;
      if (!groupColor.has(l.group)) groupColor.set(l.group, COOP[gi++ % COOP.length]);
      const col = groupColor.get(l.group)!;
      const a = C(l.a), b = C(l.b);
      const mine = vision.pieces.get(l.a)?.color === user;
      if (!(mine ? s.mine : s.theirs)) continue;
      out.push(`<line x1="${a[0]}" y1="${a[1]}" x2="${b[0]}" y2="${b[1]}" stroke="${col}" stroke-width="8" stroke-linecap="round" opacity=".9" stroke-dasharray="2 13" class="v-flow-dot"/>`);
      out.push(ring(a, col, { r: 46, w: 6, cls: 'v-beat' }), ring(b, col, { r: 46, w: 6, cls: 'v-beat' }));
      if (l.target !== undefined) {
        const t = C(l.target);
        out.push(`<line x1="${(a[0] + b[0]) / 2}" y1="${(a[1] + b[1]) / 2}" x2="${t[0]}" y2="${t[1]}" stroke="${col}" stroke-width="5" opacity=".55" stroke-linecap="round"/>`);
        out.push(pill([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], l.kind === 'battery' ? 'BATTERY' : 'x2', col, 0, 0));
      }
    }
  }

  // victims: cool glow
  for (const [v, ts] of victimSet) {
    const c = C(v);
    const worst = Math.max(...ts.map((t) => t.gain));
    const info = vision.pieces.get(v)!;
    const hang = info.defenders.length === 0;
    out.push(squareGlow(v, orient, VICTIM, hang ? 0.26 : 0.14, hang ? 'v-pulse' : ''));
    out.push(ring(c, VICTIM, { r: 45, w: hang ? 8 : 5, cls: hang ? 'v-pulse' : 'v-beat', fill: true }));
    if (s.tactics) {
      if (hang) out.push(pill(c, 'HANGING', VICTIM, 0, -52));
      else if (worst >= 1 && info.attackers.length) out.push(pill(c, `${info.attackers.length}v${info.defenders.length}`, VICTIM, 0, -52));
    }
  }

  // arrows + killer rings
  for (const t of threats) {
    if (t.kind === 'check') {
      const a = C(t.attacker), k = C(t.victims[0]);
      out.push(arrow(a, k, KILLER, '#ffffff', { width: 9, dashed: t.color !== user, glow: true, opacity: 0.9 }));
      continue;
    }
    const a = C(t.attacker);
    const isFork = t.kind === 'fork';
    const col = isFork ? FORK : KILLER;
    const mineSide = t.color === user;
    if (t.kind === 'pin' || t.kind === 'skewer') {
      if (!s.tactics) continue;
      const v1 = C(t.victims[0]), v2 = C(t.victims[1]);
      out.push(`<line x1="${a[0]}" y1="${a[1]}" x2="${v2[0]}" y2="${v2[1]}" stroke="${col}" stroke-width="5" stroke-linecap="round" stroke-dasharray="2 12" class="v-flow-dot" opacity=".95"/>`);
      out.push(ring(v2, VICTIM, { r: 40, w: 4, dash: '8 8' }));
      out.push(pill(v1, t.kind === 'pin' ? (t.note === 'absolute pin' ? 'PINNED' : 'PIN') : 'SKEWER', col, 0, 50));
      out.push(ring(a, col, { r: 46, w: 5, cls: 'v-beat' }));
      continue;
    }
    for (const vSq of t.victims) {
      if (board_isKing(vision, vSq)) continue;
      const b = C(vSq);
      const dx = b[0] - a[0], dy = b[1] - a[1];
      const curve = isFork ? ((t.victims.indexOf(vSq) % 2 ? 1 : -1) * Math.min(30, Math.hypot(dx, dy) * 0.08)) : 0;
      out.push(arrow(a, b, col, VICTIM, { width: isFork ? 10 : 7 + Math.min(3, t.gain), dashed: !mineSide, glow: mineSide, curve, opacity: mineSide ? 1 : 0.92 }));
    }
    out.push(ring(a, col, { r: 46, w: isFork ? 8 : 6, cls: 'v-pulse', fill: true }));
    if (isFork && s.tactics) out.push(pill(a, t.note === 'royal fork' ? 'ROYAL FORK' : 'FORK', FORK, 0, -52));
  }

  svg.innerHTML = out.join('');
  return vision;
}
const board_isKing = (v: Vision, sq: Square) => v.pieces.get(sq)?.role === 'king';

/** Text feed items for the side panel (with square highlight data). */
export interface FeedItem { tag: 'DANGER' | 'ATTACK' | 'FORK' | 'TEAM' | 'PIN'; cls: string; text: string; squares: Square[]; }
export function visionFeed(pos: Chess, v: Vision, user: Color): FeedItem[] {
  const items: FeedItem[] = [];
  const sorted = [...v.threats].filter((t) => t.kind !== 'check').sort((a, b) => b.gain - a.gain);
  for (const t of sorted.slice(0, 7)) {
    const against = t.color !== user;
    const tag = t.kind === 'fork' ? 'FORK' : t.kind === 'pin' || t.kind === 'skewer' ? 'PIN' : against ? 'DANGER' : 'ATTACK';
    items.push({ tag, cls: t.kind === 'fork' ? 'fork' : against ? 'danger' : 'opp', text: (against ? 'Threat: ' : 'Chance: ') + describeThreat(pos, t) + '.', squares: [t.attacker, ...t.victims] });
  }
  for (const l of v.links.filter((l) => l.kind === 'battery').slice(0, 2)) {
    items.push({ tag: 'TEAM', cls: 'coop', text: `Battery: ${makeSquare(l.b)} and ${makeSquare(l.a)} aim down the same line${l.target !== undefined ? ` at ${makeSquare(l.target)}` : ''}.`, squares: [l.a, l.b] });
  }
  return items;
}
