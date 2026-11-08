/** Adapter: Lichess chessground (the board UI used on lichess.org). */
import { Chessground } from '@lichess-org/chessground';
import type { Api } from '@lichess-org/chessground/api';
import type { Config } from '@lichess-org/chessground/config';
import '@lichess-org/chessground/assets/chessground.base.css';
export type { Api as GroundApi, Config as GroundConfig };
export const createGround = (el: HTMLElement, cfg: Config): Api => Chessground(el, cfg);
