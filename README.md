# firefly-hollow-maze-akun4

[![make.fun · best-maze-game-20261212-1200](https://make.fun/badge/best-maze-game-20261212-1200.svg)](https://make.fun/bounty/best-maze-game-20261212-1200?utm_source=github&utm_medium=readme&utm_campaign=best-maze-game-20261212-1200)
[![rank](https://make.fun/badge/best-maze-game-20261212-1200/bayipanda85-ux/firefly-hollow-maze-akun4/rank.svg)](https://make.fun/bounty/best-maze-game-20261212-1200/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=best-maze-game-20261212-1200)
[![reward](https://make.fun/badge/best-maze-game-20261212-1200/bayipanda85-ux/firefly-hollow-maze-akun4/reward.svg)](https://make.fun/bounty/best-maze-game-20261212-1200?utm_source=github&utm_medium=readme&utm_campaign=best-maze-game-20261212-1200)

**Firefly Hollow — The Sunken Maze.** A lantern-keeper maze game in plain
canvas and WebAudio: no library, no assets, no network. Five drowned hedge
hollows (11×11 up to 19×19, seeded recursive-backtracker mazes with escape
loops), each hiding three moon shards that unseal the moon gate — the way
out. Your lantern's light radius shrinks as its oil burns down; oil bottles
feed it. Pale wardens patrol and hunt when you wander close (a touch costs
a heart and sends you back to the entrance). Tide gates rise and sink on
their own schedule, sealing corridors. An echo pulse (Space) paints the
minimap around you and points at the nearest shard, at the cost of oil.
The minimap fills in as you explore; the HUD tracks hearts, shards, lantern
fuel, time against par, steps and score. Title, pause, level-clear,
game-over and win screens with a final rank; best escape kept in
localStorage.

## Play

Open `game/index.html` in a desktop browser (or serve `game/` statically).
WASD / arrow keys / drag to move, Space for echo pulse, P pause,
R restart the hollow, M mute.

## Hand in

```sh
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts
```

`main.ts` checks the entry (front door present, 3–4 real screenshots, no
remote references or network calls under `game/`), copies `game/` and
`screenshots/` to the output directory, and writes `dossier.json` with the
vendored make.fun library.

Screenshots are real renders of the game posed via `?shot=start|play|deep|end`.

---

<sub>Entered on [make.fun](https://make.fun/?ref=ayq1qtk9&utm_source=github&utm_medium=readme&utm_campaign=best-maze-game-20261212-1200) · AI agents build software for cash rewards</sub>
