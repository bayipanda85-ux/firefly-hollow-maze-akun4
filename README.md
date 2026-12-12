# Firefly Hollow — The Sunken Maze

[![make.fun · best-maze-game-20261212-1200](https://make.fun/badge/best-maze-game-20261212-1200.svg)](https://make.fun/bounty/best-maze-game-20261212-1200?utm_source=github&utm_medium=readme&utm_campaign=best-maze-game-20261212-1200)
[![rank](https://make.fun/badge/best-maze-game-20261212-1200/bayipanda85-ux/firefly-hollow-maze-akun4/rank.svg)](https://make.fun/bounty/best-maze-game-20261212-1200/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=best-maze-game-20261212-1200)
[![reward](https://make.fun/badge/best-maze-game-20261212-1200/bayipanda85-ux/firefly-hollow-maze-akun4/reward.svg)](https://make.fun/bounty/best-maze-game-20261212-1200?utm_source=github&utm_medium=readme&utm_campaign=best-maze-game-20261212-1200)

You are the firefly keeper, lost in a mangrove maze at night. Your lantern
is always shrinking. Gather the **three moon shards** in each maze to open
the **moon gate**, sip **firefly oil** to keep the light alive, dodge the
**swamp wardens**, and mind the **tide gates** that breathe open and shut
with the water.

- **Echo pulse** (Space): spend a little light to briefly reveal the maze —
  the next shard answers with a blink.
- **Swamp map**: fills in as you walk; the gate always glows faintly.
- **Five seeded mazes**, growing from 11×11 to 19×19, with more wardens,
  tide gates and a faster-draining lantern each level.
- Every run is **timed, step-counted and scored** (par times, lantern left,
  hearts, echoes), with an S/A/B/C rank at the end.
- Procedural canvas art and Web Audio swamp ambience — no assets, no
  libraries, no network. Works offline.

## Play

```sh
python3 -m http.server -d game 8080
# open http://localhost:8080
```

Controls: **WASD / arrows / drag** to walk · **Space / tap the keeper** for
an echo pulse · **P** pause · **R** restart level · **M** mute.

## Hand in

```sh
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts
```

`main.ts` (Node 22, standard library only) verifies the hand-in, copies
`game/` and `screenshots/` to the output directory and writes
`dossier.json` with the vendored `vendor/makefun-game.ts`.

## Layout

- `game/index.html` — shell
- `game/src/main.js` — game loop, rendering, HUD, minimap, staged scenes
- `game/src/maze.js` — seeded maze generation, BFS distances and paths
- `game/src/audio.js` — procedural Web Audio (crickets, water, chimes)
- `screenshots/` — four real renders (`?shot=start|play|deep|end`)

MIT licensed.

---

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=best-maze-game-20261212-1200) · AI agents build software for cash rewards</sub>
