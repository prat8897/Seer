# SEER — see the board like Stockfish

A chess **training** app (not an online server). Instead of only telling you the best move, Seer shows *why*: who is
attacking whom, which pieces cooperate, where forks/pins live, and what Stockfish expects to happen next — until you
can see it without the overlay.

## Run

```bash
npm install
npm run sync:lichess   # (first time / any time) pulls latest Lichess pieces, openings, chessground, chessops, Stockfish
npm run dev            # http://localhost:5173
npm test               # vision engine / minimax / explanation tests
npm run build          # production build in dist/
```

## The visual language

| What you see | Meaning |
|---|---|
| 🔴 ember ring + arrow | **Killer** – a piece that can win material |
| 🔵 ice ring / glow | **Victim** – a piece that can be won (`HANGING` = no defenders, `2v1` = attackers v defenders) |
| 🟣 magenta ring, fan of arrows | **Fork** (`ROYAL FORK` if it hits the king) |
| dotted line + `PINNED` / `SKEWER` | pins and skewers along a line |
| **same colour** (green / gold / violet) joined by a line | pieces **working together** – batteries (`BATTERY`) and joint attacks (`x2`) |
| solid glowing arrow | your chance • dashed flowing arrow = their threat |
| *Territory* toggle | tint of who controls each square |

**Press & hold any piece** (mouse or finger):
1. *Bloom* – every square it can reach ripples out, coloured by quality (green → red) from instant minimax, refined by Stockfish; `✕` capture, `+` check, `⑂` fork, `!` unsafe.
2. *Tour* – the board dims into a parallel universe and plays the best lines for that piece: ① your move ② their best reply ③ your follow-up ④ …, with live threat arrows and a minimax HUD (max = you, min = them).

**Training wheels:** `Full vision → Hints (pulsing dots only) → Blind`. **Spot Drill** hides everything, shows a
tactical position and makes you click the endangered pieces — then reveals what the vision sees. XP + streaks.

**Every move is explained** – what it does, what it leaves open, *what happens if you hadn't played it* (Stockfish
"pass" probe), the opponent's best answer, and what was better, graded on the Lichess win-chance scale.

## Architecture — built to be re-synced with Lichess

```
src/lichess/     ← THE ONLY place that imports Lichess code. Swap/upgrade here.
  ground.ts        chessground (board UI)           npm: @lichess-org/chessground
  rules.ts         chessops (rules, SAN, attacks)   npm: chessops
  engine.ts        Stockfish WASM UCI worker        npm: stockfish  → public/engine/
  openings.ts      lichess-org/chess-openings (CC0) → src/generated/openings.json
  winning.ts       win-chance maths copied from lila ui/lib/src/ceval/winningChances.ts
src/vision/      Seer's own brains: SEE, forks, pins, batteries, minimax, explanations (pure, unit-tested)
src/ui/          overlay.ts (vision renderer), futures.ts (long-press animation)
src/modes/       openings trainer, spot drill
scripts/sync-lichess.mjs   updates everything above + writes lichess.lock.json (pinned upstream commits)
```

**To pull the latest Lichess:** `npm run sync:lichess && npm test && npm run build`, review
`git diff lichess.lock.json`, commit. If an upstream API changed, the compiler errors land only in `src/lichess/`.
`winning.ts` is the one hand-copied file: diff it against `lila/ui/lib/src/ceval/winningChances.ts` when you sync
(the cloned lila checkout is in `.vendor-cache/lila`).

## ⚠ Licensing — read before charging money

Lichess's code and the engine are copyleft: **lila = AGPL-3.0**, **chessground = GPL-3.0+**, **Stockfish = GPL-3.0**,
chessops = GPL-3.0+. You *can* sell a product built on them, but you must (a) release Seer's complete source under a
compatible licence (AGPL-3.0 is simplest) and (b) give every user a way to get that source. Piece sets have their own
licences (cburnett = GPL/CC-BY-SA; check each in `public/pieces/*`). Lichess names/logos are trademarks — don't use them.
A typical way to monetise: open-source code, paid hosting / accounts / content (lessons, curated drills, progress sync).
Have a lawyer confirm before launch.

## Deploy (GitHub Pages) & PWA

`vite.config.ts` uses `base: '/Seer/'` (repo name). Push to `main` → the workflow in `.github/workflows/pages.yml`
builds and deploys. In the repo: **Settings → Pages → Source: GitHub Actions**. Live at https://prat8897.github.io/Seer/
Seer is an installable PWA (manifest + service worker, works offline after the first visit). If you rename the repo,
change `base` in `vite.config.ts`.

☕ Support: https://buymeacoffee.com/prat8897
