import type { Level } from './ui/overlay';

export interface LevelPreset { id: string; label: string; elo?: number; skill?: number; movetime: number; }
export const LEVELS: LevelPreset[] = [
  { id: 'rookie', label: 'Rookie · ~800', skill: 0, movetime: 60 },
  { id: 'casual', label: 'Casual · ~1200', skill: 4, movetime: 80 },
  { id: 'club', label: 'Club · 1500', elo: 1500, movetime: 150 },
  { id: 'expert', label: 'Expert · 1900', elo: 1900, movetime: 200 },
  { id: 'master', label: 'Master · 2400', elo: 2400, movetime: 300 },
  { id: 'stockfish', label: 'Stockfish · full', movetime: 450 },
  { id: 'sandbox', label: 'Sandbox · move both sides', movetime: 0 },
];

export interface Prefs {
  level: Level; mine: boolean; theirs: boolean; links: boolean; territory: boolean; tactics: boolean;
  engineArrows: boolean;
  opponent: string; side: 'white' | 'black'; pieceSet: string; boardTheme: 'walnut' | 'slate';
  xp: number; streak: number; best: number;
}
const DEFAULTS: Prefs = {
  level: 'full', mine: true, theirs: true, links: true, territory: false, tactics: true, engineArrows: true,
  opponent: 'club', side: 'white', pieceSet: 'cburnett', boardTheme: 'walnut', xp: 0, streak: 0, best: 0,
};
export function loadPrefs(): Prefs {
  try { return { ...DEFAULTS, ...JSON.parse(localStorage.getItem('seer.prefs') ?? '{}') }; } catch { return { ...DEFAULTS }; }
}
export function savePrefs(p: Prefs) { try { localStorage.setItem('seer.prefs', JSON.stringify(p)); } catch { /* private mode */ } }
