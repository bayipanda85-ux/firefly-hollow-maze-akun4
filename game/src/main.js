// Firefly Hollow — The Sunken Maze.
//
// You are the lantern keeper of a drowned hedge maze. Each of the five
// hollows hides three moon shards; gather them to unseal the moon gate and
// slip out before your lantern gutters. Oil bottles feed the flame, tide
// gates rise and sink on their own schedule, and the wardens — tall, pale
// things that hate the light — hunt anything that wanders close.
//
// Controls: WASD / arrow keys or drag to move, Shift to dash (stamina),
// Space for an echo pulse (reveals the map around you and plots a dotted
// route to the nearest shard, at the cost of lantern oil), C to craft a
// charm from 5 ember motes, P pause, R restart the hollow, M mute.
// A wisp companion drifts at your shoulder, lighting the minimap as it goes.

import {
  WALL, makeRng, seedFromText, shuffle, generateMaze, hasWall,
  cellDistances, cellPath, passageKey, buildTiles, listPassages,
} from './maze.js';
import { HollowAudio } from './audio.js';

const VIEW_W = 1280;
const VIEW_H = 720;
const TILE = 46;                       // pixels per tile in the world view
const FIELD = { x: 24, y: 88, w: 892, h: 608 };   // maze viewport
const PANEL_X = 940;                   // right-hand panel (minimap + notes)
const BEST_KEY = 'firefly-hollow.best';

// Five biomes, each with its own palette: moss, reedwater teal, sinking
// slate, violet warden-garden, and the ember-lit sunken heart.
const LEVELS = [
  { name: 'First Hollow', biome: 'Mosslight', size: 11, par: 75, wardens: 1, tideGates: 1, oil: 4,
    floor: ['#1b3d3a', '#1f4740'], wall: ['#1e5238', '#256544'], rim: 'rgba(150,230,160,0.42)', accent: '#b8f0a0' },
  { name: 'Reedwater', biome: 'Reedwater Fen', size: 13, par: 95, wardens: 1, tideGates: 2, oil: 5,
    floor: ['#173f4a', '#1a4a52'], wall: ['#1c5a4a', '#22705a'], rim: 'rgba(140,235,210,0.42)', accent: '#8ff0d8' },
  { name: 'The Sinking Rows', biome: 'Slate Rows', size: 15, par: 120, wardens: 2, tideGates: 3, oil: 6,
    floor: ['#22384c', '#274156'], wall: ['#2a4a5e', '#335a70'], rim: 'rgba(160,210,245,0.42)', accent: '#a8dcff' },
  { name: 'Warden’s Garden', biome: 'Violet Garden', size: 17, par: 150, wardens: 2, tideGates: 4, oil: 7,
    floor: ['#32284c', '#3a2f56'], wall: ['#46356b', '#53407e'], rim: 'rgba(215,180,255,0.45)', accent: '#e0b8ff' },
  { name: 'The Sunken Heart', biome: 'Ember Heart', size: 19, par: 185, wardens: 3, tideGates: 5, oil: 8,
    floor: ['#402a30', '#4a3034'], wall: ['#5e3830', '#70443a'], rim: 'rgba(255,190,140,0.48)', accent: '#ffc890' },
];

const canvas = document.getElementById('game');
const ctx = canvas.getContext('2d');
const statusEl = document.getElementById('status');
const audio = new HollowAudio();

const params = new URLSearchParams(location.search);
const shotMode = params.get('shot');           // start | play | deep | end
const baseSeed = params.has('seed')
  ? seedFromText(params.get('seed'))
  : (Date.now() % 1000000007);

const game = {
  screen: 'title',        // title | playing | paused | clear | over | win
  levelIndex: 0,
  score: 0,
  scoreAtLevelStart: 0,
  hearts: 3,
  totalTime: 0,
  totalSteps: 0,
  muted: false,
  best: loadBest(),
  message: '',
  messageUntil: 0,
  level: null,            // built by buildLevel()
  lastClear: null,        // stats for the level-clear screen
  shake: 0,
  hurtFlash: 0,
  motes: 0,          // ember motes carried, spent on charms
  charmsCrafted: 0,
  motesGathered: 0,
};

function loadBest() {
  try {
    const raw = localStorage.getItem(BEST_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function saveBest() {
  try {
    localStorage.setItem(BEST_KEY, JSON.stringify(game.best));
  } catch {
    /* private mode: the hollow keeps no records */
  }
}

// ---------------------------------------------------------------- level build

function buildLevel(index) {
  const spec = LEVELS[index];
  const rng = makeRng(baseSeed + index * 7919);
  const maze = generateMaze(spec.size, rng);
  const tiles = buildTiles(maze);
  const start = { x: 0, y: spec.size - 1 };
  const dist = cellDistances(maze, start);
  const at = (c) => dist[c.y * spec.size + c.x];

  // The moon gate sits in the cell farthest (by walking) from the entrance.
  let gate = start;
  for (let y = 0; y < spec.size; y++) {
    for (let x = 0; x < spec.size; x++) {
      if (at({ x, y }) > at(gate)) gate = { x, y };
    }
  }

  const cells = [];
  for (let y = 0; y < spec.size; y++) {
    for (let x = 0; x < spec.size; x++) cells.push({ x, y, d: at({ x, y }) });
  }
  const far = shuffle(cells.filter((c) => c.d >= spec.size * 0.7
    && !(c.x === gate.x && c.y === gate.y)), rng);
  const mid = shuffle(cells.filter((c) => c.d >= 4 && c.d < spec.size * 0.7), rng);

  // Three shards, spread apart so no single corridor holds them all.
  const shards = [];
  for (const c of far) {
    if (shards.length >= 3) break;
    if (shards.every((s) => Math.abs(s.x - c.x) + Math.abs(s.y - c.y) >= 5)) {
      shards.push({ x: c.x, y: c.y, taken: false, phase: rng() * 6.28 });
    }
  }
  for (const c of [...far, ...mid]) {
    if (shards.length >= 3) break;
    if (!shards.some((s) => s.x === c.x && s.y === c.y)) {
      shards.push({ x: c.x, y: c.y, taken: false, phase: rng() * 6.28 });
    }
  }

  const taken = new Set([`${start.x},${start.y}`, `${gate.x},${gate.y}`,
    ...shards.map((s) => `${s.x},${s.y}`)]);
  const oilSpots = shuffle(cells.filter((c) => c.d >= 3
    && !taken.has(`${c.x},${c.y}`)), rng).slice(0, spec.oil);
  const oils = oilSpots.map((c) => ({ x: c.x, y: c.y, taken: false, phase: rng() * 6.28 }));

  // Ember motes: small sparks scattered through the hollow. Five craft a charm.
  const moteSpots = shuffle(cells.filter((c) => c.d >= 2
    && !taken.has(`${c.x},${c.y}`)), rng).slice(0, 12 + index * 3);
  const motes = moteSpots.map((c) => ({
    x: c.x, y: c.y, taken: false, phase: rng() * 6.28,
    ox: (rng() - 0.5) * 0.7, oy: (rng() - 0.5) * 0.7,
  }));

  // Tide gates squat in carved passages away from the entrance.
  const passages = shuffle(listPassages(maze).filter((p) => {
    const d = Math.min(at({ x: p.ax, y: p.ay }), at({ x: p.bx, y: p.by }));
    return d >= 4;
  }), rng).slice(0, spec.tideGates);
  const tideGates = passages.map((p, i) => ({
    ...p,
    key: passageKey(p.ax, p.ay, p.bx, p.by),
    period: 11 + rng() * 4,
    offset: i * 3.7 + rng() * 4,
    openAmount: 1,
  }));

  const wardenSpawns = shuffle(cells.filter((c) => c.d >= spec.size * 0.8
    && !taken.has(`${c.x},${c.y}`)), rng).slice(0, spec.wardens);
  const wardens = wardenSpawns.map((c) => ({
    x: c.x * 2 + 1.5, y: c.y * 2 + 1.5,
    cell: { x: c.x, y: c.y },
    path: [], repathIn: rng() * 0.4, chasing: false, phase: rng() * 6.28,
    heartbeatIn: 0,
  }));

  return {
    spec, maze, tiles, start, gate, shards, oils, motes, tideGates, wardens,
    player: {
      x: start.x * 2 + 1.5, y: start.y * 2 + 1.5,
      vx: 0, vy: 0, face: 1, walkPhase: 0, invulnerable: 0,
      cell: { ...start },
    },
    fuel: 100,
    shardsHeld: 0,
    time: 0,
    steps: 0,
    explored: new Set(),
    echo: { cooldown: 0, ringAt: -10, ringX: 0, ringY: 0, markerUntil: 0, marker: null, route: [], routeUntil: 0 },
    stamina: 100,
    wisp: { x: start.x * 2 + 2.1, y: start.y * 2 + 1.1, phase: 0, trail: [] },
    lanternCharmUntil: 0,
    wardenSlowUntil: 0,
    charmIndex: 0,
    particles: [],
    fireflies: Array.from({ length: 42 }, () => ({
      x: rng(), y: rng(), phase: rng() * 6.28, drift: 0.3 + rng() * 0.7,
    })),
    decoSeed: Math.floor(rng() * 1e9),
    gateAnnounced: false,
    stepSoundIn: 0,
  };
}

function startRun() {
  game.levelIndex = 0;
  game.score = 0;
  game.hearts = 3;
  game.totalTime = 0;
  game.totalSteps = 0;
  game.motes = 0;
  game.charmsCrafted = 0;
  game.motesGathered = 0;
  game.level = buildLevel(0);
  game.scoreAtLevelStart = 0;
  game.screen = 'playing';
  say('Gather 3 moon shards, then reach the moon gate.');
  announce(`Level 1, ${LEVELS[0].name}. Gather three moon shards.`);
}

function restartLevel() {
  game.score = game.scoreAtLevelStart;
  game.level = buildLevel(game.levelIndex);
  game.screen = 'playing';
  say('The hollow rearranges itself. Again.');
}

function nextLevel() {
  game.levelIndex += 1;
  game.level = buildLevel(game.levelIndex);
  game.scoreAtLevelStart = game.score;
  game.screen = 'playing';
  say(`${LEVELS[game.levelIndex].name} — ${LEVELS[game.levelIndex].size} by ${LEVELS[game.levelIndex].size}.`);
  announce(`Level ${game.levelIndex + 1}, ${LEVELS[game.levelIndex].name}.`);
}

function say(text) {
  game.message = text;
  game.messageUntil = performance.now() / 1000 + 4.5;
}

function announce(text) {
  if (statusEl) statusEl.textContent = text;
}

// ------------------------------------------------------------------- movement

function tileSolid(level, tx, ty) {
  const { dim, solid } = level.tiles;
  if (tx < 0 || ty < 0 || tx >= dim || ty >= dim) return true;
  if (solid[ty * dim + tx]) return true;
  for (const gate of level.tideGates) {
    if (gate.tx === tx && gate.ty === ty && gate.openAmount < 0.55) return true;
  }
  return false;
}

/** Circle-vs-tiles collision, resolved one axis at a time so walls slide. */
function moveCircle(level, body, dx, dy, radius) {
  const tryAxis = (nx, ny) => {
    const minTx = Math.floor(nx - radius);
    const maxTx = Math.floor(nx + radius);
    const minTy = Math.floor(ny - radius);
    const maxTy = Math.floor(ny + radius);
    for (let ty = minTy; ty <= maxTy; ty++) {
      for (let tx = minTx; tx <= maxTx; tx++) {
        if (!tileSolid(level, tx, ty)) continue;
        const nearX = Math.max(tx, Math.min(nx, tx + 1));
        const nearY = Math.max(ty, Math.min(ny, ty + 1));
        const ddx = nx - nearX;
        const ddy = ny - nearY;
        if (ddx * ddx + ddy * ddy < radius * radius) return false;
      }
    }
    return true;
  };
  if (dx !== 0 && tryAxis(body.x + dx, body.y)) body.x += dx;
  if (dy !== 0 && tryAxis(body.x, body.y + dy)) body.y += dy;
}

function cellOf(body) {
  return {
    x: Math.max(0, Math.floor((body.x - 0.5) / 2)),
    y: Math.max(0, Math.floor((body.y - 0.5) / 2)),
  };
}

function closedPassages(level) {
  const blocked = new Set();
  for (const gate of level.tideGates) {
    if (gate.openAmount < 0.55) blocked.add(gate.key);
  }
  return blocked;
}

// ---------------------------------------------------------------------- input

const keys = new Set();
const pointer = { down: false, x: 0, y: 0 };

addEventListener('keydown', (event) => {
  const key = event.key.toLowerCase();
  if (['arrowup', 'arrowdown', 'arrowleft', 'arrowright', ' '].includes(key)) {
    event.preventDefault();
  }
  audio.wake();
  if (event.repeat) return;
  keys.add(key);

  if (key === 'm') {
    game.muted = !game.muted;
    audio.setMuted(game.muted);
    say(game.muted ? 'Sound off.' : 'Sound on.');
    return;
  }
  if (game.screen === 'title' && (key === 'enter' || key === ' ')) startRun();
  else if (game.screen === 'playing' && (key === 'p' || key === 'escape')) game.screen = 'paused';
  else if (game.screen === 'paused' && (key === 'p' || key === 'escape' || key === 'enter')) game.screen = 'playing';
  else if (game.screen === 'clear' && (key === 'enter' || key === ' ')) nextLevel();
  else if ((game.screen === 'over' || game.screen === 'win') && (key === 'enter' || key === 'r')) startRun();
  else if (game.screen === 'playing' && key === 'r') restartLevel();
  else if (game.screen === 'playing' && key === ' ') fireEcho();
  else if (game.screen === 'playing' && key === 'c') craftCharm();
});

addEventListener('keyup', (event) => keys.delete(event.key.toLowerCase()));

function pointerPos(event) {
  const rect = canvas.getBoundingClientRect();
  return {
    x: (event.clientX - rect.left) * (VIEW_W / rect.width),
    y: (event.clientY - rect.top) * (VIEW_H / rect.height),
  };
}

canvas.addEventListener('pointerdown', (event) => {
  audio.wake();
  const pos = pointerPos(event);
  pointer.down = true;
  pointer.x = pos.x;
  pointer.y = pos.y;
  if (game.screen === 'title') startRun();
  else if (game.screen === 'clear') nextLevel();
  else if (game.screen === 'over' || game.screen === 'win') startRun();
  else if (game.screen === 'paused') game.screen = 'playing';
});
canvas.addEventListener('pointermove', (event) => {
  if (!pointer.down) return;
  const pos = pointerPos(event);
  pointer.x = pos.x;
  pointer.y = pos.y;
});
addEventListener('pointerup', () => { pointer.down = false; });
canvas.addEventListener('dblclick', () => {
  if (game.screen === 'playing') fireEcho();
});

function inputVector() {
  let x = 0;
  let y = 0;
  if (keys.has('a') || keys.has('arrowleft')) x -= 1;
  if (keys.has('d') || keys.has('arrowright')) x += 1;
  if (keys.has('w') || keys.has('arrowup')) y -= 1;
  if (keys.has('s') || keys.has('arrowdown')) y += 1;
  if (x === 0 && y === 0 && pointer.down && game.level) {
    const cam = camera();
    const px = FIELD.x + (game.level.player.x * TILE - cam.x);
    const py = FIELD.y + (game.level.player.y * TILE - cam.y);
    const dx = pointer.x - px;
    const dy = pointer.y - py;
    const len = Math.hypot(dx, dy);
    if (len > 14) {
      x = dx / len;
      y = dy / len;
    }
  }
  const len = Math.hypot(x, y);
  return len > 0 ? { x: x / len, y: y / len } : { x: 0, y: 0 };
}

// --------------------------------------------------------------------- update

function fireEcho() {
  const level = game.level;
  if (!level || level.echo.cooldown > 0) return;
  if (level.fuel < 6) {
    say('Not enough oil for an echo. Find a bottle.');
    return;
  }
  level.fuel = Math.max(0, level.fuel - 8);
  level.echo.cooldown = 4;
  level.echo.ringAt = level.time;
  level.echo.ringX = level.player.x;
  level.echo.ringY = level.player.y;
  // The pulse paints the minimap around the keeper…
  const cell = cellOf(level.player);
  for (let y = 0; y < level.spec.size; y++) {
    for (let x = 0; x < level.spec.size; x++) {
      if (Math.hypot(x - cell.x, y - cell.y) <= 6) level.explored.add(y * level.spec.size + x);
    }
  }
  // …and points at the nearest remaining shard, or the gate once unsealed.
  const targets = level.shards.filter((s) => !s.taken);
  const goal = targets.length > 0
    ? targets.reduce((best, s) => (Math.hypot(s.x - cell.x, s.y - cell.y)
      < Math.hypot(best.x - cell.x, best.y - cell.y) ? s : best))
    : level.gate;
  level.echo.marker = { x: goal.x, y: goal.y, gate: targets.length === 0 };
  level.echo.markerUntil = level.time + 3.5;
  // Route planner: plot the true walking route as a dotted trail.
  level.echo.route = cellPath(level.maze, cell, goal, closedPassages(level))
    || cellPath(level.maze, cell, goal) || [];
  level.echo.routeUntil = level.time + 7;
  say(targets.length > 0
    ? `Echo route plotted: ${level.echo.route.length} cells to the nearest shard.`
    : `Echo route plotted: ${level.echo.route.length} cells to the moon gate.`);
  audio.echo();
}

// Charm crafting: 5 ember motes become a rotating charm — lantern, warden
// or echo — so gathering sparks is a real choice, not just score.
function craftCharm() {
  const level = game.level;
  if (!level) return;
  if (game.motes < 5) {
    say(`Crafting needs 5 ember motes — you carry ${game.motes}.`);
    return;
  }
  game.motes -= 5;
  game.charmsCrafted += 1;
  game.score += 60;
  const kind = level.charmIndex % 3;
  level.charmIndex += 1;
  if (kind === 0) {
    level.fuel = Math.min(100, level.fuel + 45);
    level.lanternCharmUntil = level.time + 45;
    say('Lantern Charm crafted: +45 oil, slower burn for 45s.');
  } else if (kind === 1) {
    level.wardenSlowUntil = level.time + 30;
    say('Warden Charm crafted: wardens slowed 30% for 30s.');
  } else {
    level.echo.cooldown = 0;
    const cell = cellOf(level.player);
    for (let y = 0; y < level.spec.size; y++) {
      for (let x = 0; x < level.spec.size; x++) {
        if (Math.hypot(x - cell.x, y - cell.y) <= 8) level.explored.add(y * level.spec.size + x);
      }
    }
    say('Echo Charm crafted: pulse ready, map revealed wide.');
  }
  burst(level, level.player.x, level.player.y, '#ffc890', 30, 3.2);
  audio.shard();
}

function burst(level, x, y, color, count = 16, speed = 2.4) {
  for (let i = 0; i < count; i++) {
    const angle = Math.random() * Math.PI * 2;
    const v = speed * (0.3 + Math.random() * 0.7);
    level.particles.push({
      x, y, vx: Math.cos(angle) * v, vy: Math.sin(angle) * v - 0.6,
      life: 0.7 + Math.random() * 0.5, age: 0, color,
      size: 2 + Math.random() * 3,
    });
  }
}

function update(dt) {
  const level = game.level;
  if (!level) return;
  // Particles and fireflies keep drifting behind menus.
  for (const p of level.particles) {
    p.age += dt;
    p.x += p.vx * dt;
    p.y += p.vy * dt;
    p.vy += 1.6 * dt;
  }
  level.particles = level.particles.filter((p) => p.age < p.life);
  if (game.screen !== 'playing') return;

  level.time += dt;
  game.totalTime += dt;
  const player = level.player;

  // Lantern: fuel drains, the light radius follows it down.
  const drain = (100 / (95 - game.levelIndex * 7))
    * (level.time < level.lanternCharmUntil ? 0.55 : 1);
  level.fuel = Math.max(0, level.fuel - drain * dt);
  level.echo.cooldown = Math.max(0, level.echo.cooldown - dt);
  player.invulnerable = Math.max(0, player.invulnerable - dt);

  // Movement, slower in the dark when the lantern has guttered out.
  const input = inputVector();
  const wantDash = (keys.has('shift')) && level.stamina > 1
    && (input.x !== 0 || input.y !== 0);
  if (wantDash) level.stamina = Math.max(0, level.stamina - 42 * dt);
  else level.stamina = Math.min(100, level.stamina + 26 * dt);
  const speed = (level.fuel > 0 ? 4.7 : 3.6) * (wantDash ? 1.62 : 1);
  const moving = input.x !== 0 || input.y !== 0;
  if (moving) {
    moveCircle(level, player, input.x * speed * dt, input.y * speed * dt, 0.3);
    if (input.x !== 0) player.face = Math.sign(input.x);
    player.walkPhase += dt * 9;
    level.stepSoundIn -= dt;
    if (level.stepSoundIn <= 0) {
      audio.step();
      level.stepSoundIn = 0.34;
    }
  }
  const cell = cellOf(player);
  if (cell.x !== player.cell.x || cell.y !== player.cell.y) {
    player.cell = cell;
    level.steps += 1;
    game.totalSteps += 1;
  }
  // The minimap fills in around the keeper as they walk.
  for (let y = Math.max(0, cell.y - 2); y <= Math.min(level.spec.size - 1, cell.y + 2); y++) {
    for (let x = Math.max(0, cell.x - 2); x <= Math.min(level.spec.size - 1, cell.x + 2); x++) {
      if (Math.hypot(x - cell.x, y - cell.y) <= 2.3) {
        level.explored.add(y * level.spec.size + x);
      }
    }
  }

  // Wisp companion: orbits the keeper's shoulder, trails sparkles, and
  // paints the minimap cells it drifts over.
  const wisp = level.wisp;
  wisp.phase += dt * 2.6;
  const wx = player.x + Math.cos(wisp.phase) * 0.85;
  const wy = player.y + Math.sin(wisp.phase * 1.3) * 0.65 - 0.25;
  wisp.x += (wx - wisp.x) * Math.min(1, dt * 5);
  wisp.y += (wy - wisp.y) * Math.min(1, dt * 5);
  wisp.trail.push({ x: wisp.x, y: wisp.y, age: 0 });
  if (wisp.trail.length > 22) wisp.trail.shift();
  for (const t of wisp.trail) t.age += dt;
  const wispCell = cellOf(wisp);
  if (wispCell.x >= 0 && wispCell.y >= 0
    && wispCell.x < level.spec.size && wispCell.y < level.spec.size) {
    level.explored.add(wispCell.y * level.spec.size + wispCell.x);
  }

  updateTideGates(level, dt);
  updateWardens(level, dt);
  checkPickups(level);
}

function updateTideGates(level, dt) {
  for (const gate of level.tideGates) {
    const cycle = ((level.time + gate.offset) % gate.period) / gate.period;
    // Open for the first 55% of the cycle, sink, rest shut, rise again.
    let target;
    if (cycle < 0.45) target = 1;
    else if (cycle < 0.55) target = 1 - (cycle - 0.45) / 0.1;
    else if (cycle < 0.9) target = 0;
    else target = (cycle - 0.9) / 0.1;
    const before = gate.openAmount;
    gate.openAmount += Math.max(-dt * 1.4, Math.min(dt * 1.4, target - gate.openAmount));
    // Never slam shut on the keeper: hold half-open while they stand in it.
    const p = level.player;
    if (Math.floor(p.x) === gate.tx && Math.floor(p.y) === gate.ty
      && gate.openAmount < 0.6) {
      gate.openAmount = 0.6;
    }
    if ((before >= 0.55 && gate.openAmount < 0.55)
      || (before < 0.55 && gate.openAmount >= 0.55)) {
      const near = Math.hypot(p.x - (gate.tx + 0.5), p.y - (gate.ty + 0.5)) < 7;
      if (near) audio.tideGate();
    }
  }
}

function updateWardens(level, dt) {
  const player = level.player;
  const playerCell = cellOf(player);
  const blocked = closedPassages(level);
  for (const warden of level.wardens) {
    const distTiles = Math.hypot(warden.x - player.x, warden.y - player.y);
    const wasChasing = warden.chasing;
    warden.chasing = distTiles < 9;   // about 4.5 cells: it smells the lantern
    if (warden.chasing && !wasChasing) say('A warden has your scent — run!');
    if (warden.chasing) {
      warden.heartbeatIn -= dt;
      if (warden.heartbeatIn <= 0) {
        audio.wardenNear();
        warden.heartbeatIn = Math.max(0.45, distTiles / 9);
      }
    }

    warden.repathIn -= dt;
    if (warden.repathIn <= 0 || warden.path.length === 0) {
      warden.repathIn = warden.chasing ? 0.45 : 1.2;
      const from = cellOf(warden);
      let goal;
      if (warden.chasing) {
        goal = playerCell;
      } else {
        // Patrol: drift toward a random far cell.
        goal = {
          x: Math.floor(Math.random() * level.spec.size),
          y: Math.floor(Math.random() * level.spec.size),
        };
      }
      const path = cellPath(level.maze, from, goal, blocked)
        || cellPath(level.maze, from, goal);
      warden.path = path ? path.slice(1) : [];
    }

    const speed = (warden.chasing
      ? 3.55 + game.levelIndex * 0.16
      : 2.1 + game.levelIndex * 0.1)
      * (level.time < level.wardenSlowUntil ? 0.7 : 1);
    let budget = speed * dt;
    while (budget > 0 && warden.path.length > 0) {
      const next = warden.path[0];
      const tx = next.x * 2 + 1.5;
      const ty = next.y * 2 + 1.5;
      const dx = tx - warden.x;
      const dy = ty - warden.y;
      const d = Math.hypot(dx, dy);
      if (d < 0.05) {
        warden.path.shift();
        continue;
      }
      const step = Math.min(d, budget);
      warden.x += (dx / d) * step;
      warden.y += (dy / d) * step;
      budget -= step;
    }
    warden.phase += dt * (warden.chasing ? 7 : 4);

    if (distTiles < 0.62 && player.invulnerable <= 0) hurtPlayer(level);
  }
}

function hurtPlayer(level) {
  game.hearts -= 1;
  game.shake = 0.45;
  game.hurtFlash = 0.6;
  audio.hurt();
  burst(level, level.player.x, level.player.y, '#e5534b', 22, 3);
  if (game.hearts <= 0) {
    game.screen = 'over';
    audio.gameOver();
    announce('Game over. The wardens keep the hollow.');
    return;
  }
  say(`The warden takes a heart. ${game.hearts} left — back to the entrance.`);
  announce(`Caught by a warden. ${game.hearts} hearts left.`);
  level.player.x = level.start.x * 2 + 1.5;
  level.player.y = level.start.y * 2 + 1.5;
  level.player.cell = { ...level.start };
  level.player.invulnerable = 2.5;
  level.fuel = Math.max(level.fuel, 45);
}

function checkPickups(level) {
  const player = level.player;
  const near = (spot) => Math.hypot(player.x - (spot.x * 2 + 1.5),
    player.y - (spot.y * 2 + 1.5)) < 0.75;

  for (const shard of level.shards) {
    if (!shard.taken && near(shard)) {
      shard.taken = true;
      level.shardsHeld += 1;
      game.score += 250;
      audio.shard();
      burst(level, shard.x * 2 + 1.5, shard.y * 2 + 1.5, '#9be7ff', 26, 3);
      if (level.shardsHeld >= 3 && !level.gateAnnounced) {
        level.gateAnnounced = true;
        audio.gateOpen();
        say('The moon gate is unsealed! Follow the pale light out.');
        announce('All three moon shards gathered. The moon gate is open.');
      } else {
        say(`Moon shard ${level.shardsHeld} of 3.`);
      }
    }
  }
  for (const mote of level.motes) {
    if (!mote.taken
      && Math.hypot(player.x - (mote.x * 2 + 1.5 + mote.ox),
        player.y - (mote.y * 2 + 1.5 + mote.oy)) < 0.8) {
      mote.taken = true;
      game.motes += 1;
      game.motesGathered += 1;
      game.score += 15;
      burst(level, mote.x * 2 + 1.5 + mote.ox, mote.y * 2 + 1.5 + mote.oy, '#ffc890', 10, 2);
      say(game.motes >= 5
        ? `Ember motes ${game.motes} — press C to craft a charm.`
        : `Ember mote gathered (${game.motes}/5 for a charm).`);
    }
  }
  for (const oil of level.oils) {
    if (!oil.taken && near(oil)) {
      oil.taken = true;
      level.fuel = Math.min(100, level.fuel + 38);
      game.score += 40;
      audio.oil();
      burst(level, oil.x * 2 + 1.5, oil.y * 2 + 1.5, '#ffb84d', 14, 2);
      say('Lantern oil +38.');
    }
  }

  if (level.shardsHeld >= 3 && near(level.gate)) {
    const timeBonus = Math.max(0, Math.round(level.spec.par - level.time)) * 10;
    const clearScore = 500 + timeBonus;
    game.score += clearScore;
    game.lastClear = {
      level: game.levelIndex + 1,
      name: level.spec.name,
      time: level.time,
      par: level.spec.par,
      steps: level.steps,
      timeBonus,
      clearScore,
    };
    burst(level, level.gate.x * 2 + 1.5, level.gate.y * 2 + 1.5, '#cfe8ff', 60, 4.5);
    if (game.levelIndex >= LEVELS.length - 1) {
      game.score += game.hearts * 300;
      game.screen = 'win';
      audio.win();
      const rank = rankFor(game.score, game.totalTime);
      if (!game.best || game.score > game.best.score) {
        game.best = { score: game.score, time: Math.round(game.totalTime), rank };
        saveBest();
      }
      announce(`You escaped the Sunken Maze. Score ${game.score}, rank ${rank}.`);
    } else {
      game.hearts = Math.min(3, game.hearts + 1);
      game.screen = 'clear';
      audio.levelClear();
      announce(`${level.spec.name} cleared in ${formatTime(level.time)}.`);
    }
  }
}

function rankFor(score, time) {
  if (score >= 5200 && time <= 560) return 'S — Keeper of the Hollow';
  if (score >= 4400) return 'A — Lantern Bearer';
  if (score >= 3600) return 'B — Swamp Walker';
  return 'C — Lucky Wanderer';
}

function formatTime(seconds) {
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60);
  return `${m}:${String(s).padStart(2, '0')}`;
}

function lanternRadius(level, now) {
  const base = 118 + (level.fuel / 100) * 252;
  const flicker = Math.sin(now * 11) * 4 + Math.sin(now * 23.7) * 3;
  return base + flicker;
}

function camera() {
  const level = game.level;
  const worldW = level.tiles.dim * TILE;
  const worldH = level.tiles.dim * TILE;
  let x = level.player.x * TILE - FIELD.w / 2;
  let y = level.player.y * TILE - FIELD.h / 2;
  if (game.screen === 'title') {
    x = (worldW - FIELD.w) / 2;
    y = (worldH - FIELD.h) / 2;
  }
  x = worldW <= FIELD.w ? (worldW - FIELD.w) / 2
    : Math.max(0, Math.min(worldW - FIELD.w, x));
  y = worldH <= FIELD.h ? (worldH - FIELD.h) / 2
    : Math.max(0, Math.min(worldH - FIELD.h, y));
  if (game.shake > 0) {
    x += (Math.random() - 0.5) * 14 * game.shake;
    y += (Math.random() - 0.5) * 14 * game.shake;
  }
  return { x, y };
}

// ------------------------------------------------------------------ rendering

const FONT = '"Segoe UI", system-ui, -apple-system, sans-serif';

function tileHash(level, tx, ty) {
  let h = level.decoSeed ^ (tx * 374761393) ^ (ty * 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function roundRect(x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function drawWorld(now) {
  const level = game.level;
  const cam = camera();
  ctx.save();
  ctx.beginPath();
  ctx.rect(FIELD.x, FIELD.y, FIELD.w, FIELD.h);
  ctx.clip();
  ctx.fillStyle = '#0a1620';
  ctx.fillRect(FIELD.x, FIELD.y, FIELD.w, FIELD.h);

  const minTx = Math.max(0, Math.floor(cam.x / TILE));
  const maxTx = Math.min(level.tiles.dim - 1, Math.floor((cam.x + FIELD.w) / TILE));
  const minTy = Math.max(0, Math.floor(cam.y / TILE));
  const maxTy = Math.min(level.tiles.dim - 1, Math.floor((cam.y + FIELD.h) / TILE));
  const sx = (tx) => FIELD.x + tx * TILE - cam.x;
  const sy = (ty) => FIELD.y + ty * TILE - cam.y;

  // Floor: wet stone and mud, with puddles that catch the moon.
  for (let ty = minTy; ty <= maxTy; ty++) {
    for (let tx = minTx; tx <= maxTx; tx++) {
      if (level.tiles.solid[ty * level.tiles.dim + tx]) continue;
      const h = tileHash(level, tx, ty);
      ctx.fillStyle = h < 0.5 ? level.spec.floor[0] : level.spec.floor[1];
      ctx.fillRect(sx(tx), sy(ty), TILE + 1, TILE + 1);
      if (h > 0.82) {
        ctx.fillStyle = 'rgba(140,200,230,0.20)';
        ctx.beginPath();
        ctx.ellipse(sx(tx) + TILE * (0.3 + h * 0.4), sy(ty) + TILE * 0.62,
          TILE * 0.3, TILE * 0.13, 0, 0, Math.PI * 2);
        ctx.fill();
      } else if (h < 0.14) {
        ctx.fillStyle = 'rgba(90,140,90,0.35)';
        for (let i = 0; i < 3; i++) {
          const gx = sx(tx) + 8 + ((h * 997 + i * 13) % 30);
          ctx.fillRect(gx, sy(ty) + TILE - 12 - i * 3, 2, 10 + i * 3);
        }
      }
    }
  }

  drawGate(level, sx, sy, now);
  for (const mote of level.motes) if (!mote.taken) drawMote(mote, sx, sy, now);
  for (const oil of level.oils) if (!oil.taken) drawOil(oil, sx, sy, now);
  for (const shard of level.shards) if (!shard.taken) drawShard(shard, sx, sy, now);
  for (const gate of level.tideGates) drawTideGate(gate, sx, sy, now);

  // Hedge walls: dark masses with a mossy lit rim.
  for (let ty = minTy; ty <= maxTy; ty++) {
    for (let tx = minTx; tx <= maxTx; tx++) {
      if (!level.tiles.solid[ty * level.tiles.dim + tx]) continue;
      const h = tileHash(level, tx, ty);
      const x = sx(tx);
      const y = sy(ty);
      ctx.fillStyle = '#0d241c';
      ctx.fillRect(x, y, TILE + 1, TILE + 1);
      ctx.fillStyle = h < 0.5 ? level.spec.wall[0] : level.spec.wall[1];
      roundRect(x + 2, y + 2, TILE - 4, TILE - 6, 9);
      ctx.fill();
      ctx.fillStyle = level.spec.rim;
      roundRect(x + 5, y + 4, TILE - 10, 7, 4);
      ctx.fill();
      if (h > 0.78) {   // pale blossoms in the hedge
        ctx.fillStyle = 'rgba(220,240,200,0.8)';
        ctx.beginPath();
        ctx.arc(x + 10 + h * 24, y + 14 + (h * 57) % 18, 2.2, 0, Math.PI * 2);
        ctx.arc(x + 26 - h * 8, y + 30 - (h * 31) % 12, 1.7, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }

  for (const warden of level.wardens) drawWarden(warden, sx, sy, now);
  drawKeeper(level, sx, sy, now);
  drawWisp(level, cam, now);

  // Particles.
  for (const p of level.particles) {
    ctx.globalAlpha = Math.max(0, 1 - p.age / p.life);
    ctx.fillStyle = p.color;
    ctx.beginPath();
    ctx.arc(FIELD.x + p.x * TILE - cam.x, FIELD.y + p.y * TILE - cam.y,
      p.size, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.globalAlpha = 1;

  drawFog(level, cam, now);
  drawFireflies(level, cam, now);
  drawEchoFx(level, cam, now);
  ctx.restore();

  // Frame around the field.
  ctx.strokeStyle = '#2c4a3e';
  ctx.lineWidth = 2;
  roundRect(FIELD.x - 1, FIELD.y - 1, FIELD.w + 2, FIELD.h + 2, 10);
  ctx.stroke();
}

function drawFog(level, cam, now) {
  const onTitle = game.screen === 'title';
  const px = onTitle ? FIELD.x + FIELD.w / 2
    : FIELD.x + level.player.x * TILE - cam.x;
  const py = onTitle ? FIELD.y + FIELD.h / 2
    : FIELD.y + level.player.y * TILE - cam.y;
  const radius = onTitle ? 560 : lanternRadius(level, now);
  const grad = ctx.createRadialGradient(px, py, radius * 0.32, px, py, radius);
  grad.addColorStop(0, 'rgba(3,8,16,0)');
  grad.addColorStop(0.62, 'rgba(3,8,16,0.18)');
  grad.addColorStop(1, 'rgba(2,6,14,0.92)');
  ctx.fillStyle = grad;
  ctx.fillRect(FIELD.x, FIELD.y, FIELD.w, FIELD.h);
  // Warm lantern glow at the keeper's feet.
  const glow = ctx.createRadialGradient(px, py, 4, px, py, radius * 0.72);
  glow.addColorStop(0, 'rgba(255,190,90,0.30)');
  glow.addColorStop(1, 'rgba(255,190,90,0)');
  ctx.fillStyle = glow;
  ctx.fillRect(FIELD.x, FIELD.y, FIELD.w, FIELD.h);
  if (game.hurtFlash > 0) {
    ctx.fillStyle = `rgba(200,40,40,${game.hurtFlash * 0.35})`;
    ctx.fillRect(FIELD.x, FIELD.y, FIELD.w, FIELD.h);
  }
}

function drawFireflies(level, cam, now) {
  for (const fly of level.fireflies) {
    const wx = fly.x * level.tiles.dim * TILE
      + Math.sin(now * fly.drift + fly.phase) * 26;
    const wy = fly.y * level.tiles.dim * TILE
      + Math.cos(now * fly.drift * 0.8 + fly.phase * 1.7) * 20;
    const x = FIELD.x + wx - cam.x;
    const y = FIELD.y + wy - cam.y;
    if (x < FIELD.x || x > FIELD.x + FIELD.w || y < FIELD.y || y > FIELD.y + FIELD.h) continue;
    const twinkle = 0.35 + 0.65 * Math.abs(Math.sin(now * 1.6 + fly.phase * 3));
    ctx.fillStyle = `rgba(255,240,150,${twinkle * 0.85})`;
    ctx.beginPath();
    ctx.arc(x, y, 2.1, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = `rgba(255,240,150,${twinkle * 0.16})`;
    ctx.beginPath();
    ctx.arc(x, y, 7, 0, Math.PI * 2);
    ctx.fill();
  }
}

function drawEchoFx(level, cam, now) {
  const echo = level.echo;
  const age = level.time - echo.ringAt;
  if (age >= 0 && age < 1.1) {
    const x = FIELD.x + echo.ringX * TILE - cam.x;
    const y = FIELD.y + echo.ringY * TILE - cam.y;
    ctx.strokeStyle = `rgba(155,231,255,${0.75 * (1 - age / 1.1)})`;
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.arc(x, y, 30 + age * 330, 0, Math.PI * 2);
    ctx.stroke();
    ctx.strokeStyle = `rgba(155,231,255,${0.4 * (1 - age / 1.1)})`;
    ctx.beginPath();
    ctx.arc(x, y, 12 + age * 220, 0, Math.PI * 2);
    ctx.stroke();
  }
  // Route planner trail: dotted path through the corridors.
  if (echo.route.length > 1 && level.time < echo.routeUntil) {
    const fade = Math.min(1, (echo.routeUntil - level.time) / 1.5);
    echo.route.forEach((c, i) => {
      if (i === 0) return;
      const x = FIELD.x + (c.x * 2 + 1.5) * TILE - cam.x;
      const y = FIELD.y + (c.y * 2 + 1.5) * TILE - cam.y;
      const pulse = 0.55 + 0.45 * Math.sin(now * 6 - i * 0.7);
      ctx.fillStyle = `rgba(155,231,255,${0.85 * fade * pulse})`;
      ctx.beginPath();
      ctx.arc(x, y, 5, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = `rgba(255,255,255,${0.8 * fade})`;
      ctx.beginPath();
      ctx.arc(x, y, 2, 0, Math.PI * 2);
      ctx.fill();
    });
  }
  // Direction arrow toward the echoed target.
  if (echo.marker && level.time < echo.markerUntil && game.screen === 'playing') {
    const px = FIELD.x + level.player.x * TILE - cam.x;
    const py = FIELD.y + level.player.y * TILE - cam.y;
    const angle = Math.atan2(
      (echo.marker.y * 2 + 1.5) - level.player.y,
      (echo.marker.x * 2 + 1.5) - level.player.x);
    const ax = px + Math.cos(angle) * 64;
    const ay = py + Math.sin(angle) * 64;
    ctx.save();
    ctx.translate(ax, ay);
    ctx.rotate(angle);
    ctx.fillStyle = echo.marker.gate ? '#cfe8ff' : '#9be7ff';
    ctx.beginPath();
    ctx.moveTo(13, 0);
    ctx.lineTo(-8, -8);
    ctx.lineTo(-3, 0);
    ctx.lineTo(-8, 8);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }
}

function drawMote(mote, sx, sy, now) {
  const x = sx(mote.x * 2 + 1) + TILE / 2 + mote.ox * TILE;
  const y = sy(mote.y * 2 + 1) + TILE / 2 + mote.oy * TILE
    + Math.sin(now * 3 + mote.phase) * 3;
  const glow = ctx.createRadialGradient(x, y, 1, x, y, 15);
  glow.addColorStop(0, 'rgba(255,200,130,0.75)');
  glow.addColorStop(1, 'rgba(255,160,80,0)');
  ctx.fillStyle = glow;
  ctx.fillRect(x - 15, y - 15, 30, 30);
  ctx.fillStyle = '#ffe2b0';
  ctx.beginPath();
  ctx.arc(x, y, 3.4, 0, Math.PI * 2);
  ctx.fill();
}

function drawWisp(level, cam, now) {
  const wisp = level.wisp;
  for (const t of wisp.trail) {
    const a = Math.max(0, 0.35 - t.age * 0.5);
    if (a <= 0) continue;
    ctx.fillStyle = `rgba(255,240,170,${a})`;
    ctx.beginPath();
    ctx.arc(FIELD.x + t.x * TILE - cam.x, FIELD.y + t.y * TILE - cam.y, 3, 0, Math.PI * 2);
    ctx.fill();
  }
  const x = FIELD.x + wisp.x * TILE - cam.x;
  const y = FIELD.y + wisp.y * TILE - cam.y + Math.sin(now * 5) * 2.5;
  const glow = ctx.createRadialGradient(x, y, 1, x, y, 26);
  glow.addColorStop(0, 'rgba(255,246,190,0.95)');
  glow.addColorStop(0.4, 'rgba(255,220,130,0.45)');
  glow.addColorStop(1, 'rgba(255,220,130,0)');
  ctx.fillStyle = glow;
  ctx.fillRect(x - 26, y - 26, 52, 52);
  // Little wings, flapping.
  const flap = Math.sin(now * 22) * 5;
  ctx.fillStyle = 'rgba(220,245,255,0.75)';
  ctx.beginPath();
  ctx.ellipse(x - 8, y - 3 - flap * 0.4, 8, 3.4, -0.6, 0, Math.PI * 2);
  ctx.ellipse(x + 8, y - 3 - flap * 0.4, 8, 3.4, 0.6, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#fff8dc';
  ctx.beginPath();
  ctx.arc(x, y, 5.2, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#5a4a20';
  ctx.beginPath();
  ctx.arc(x - 1.8, y - 0.8, 0.9, 0, Math.PI * 2);
  ctx.arc(x + 1.8, y - 0.8, 0.9, 0, Math.PI * 2);
  ctx.fill();
}

function drawGate(level, sx, sy, now) {
  const gx = sx(level.gate.x * 2 + 1);
  const gy = sy(level.gate.y * 2 + 1);
  const open = level.shardsHeld >= 3;
  const pulse = 0.5 + 0.5 * Math.sin(now * 2.4);
  // Portal light spilling onto the stones.
  const spill = ctx.createRadialGradient(gx + TILE / 2, gy + TILE / 2, 4,
    gx + TILE / 2, gy + TILE / 2, TILE * 1.7);
  spill.addColorStop(0, open
    ? `rgba(170,220,255,${0.4 + pulse * 0.2})` : 'rgba(120,140,180,0.16)');
  spill.addColorStop(1, 'rgba(120,140,180,0)');
  ctx.fillStyle = spill;
  ctx.fillRect(gx - TILE, gy - TILE, TILE * 3, TILE * 3);
  // Stone arch.
  ctx.fillStyle = '#3d4a55';
  roundRect(gx - 4, gy - 14, 11, TILE + 16, 4);
  ctx.fill();
  roundRect(gx + TILE - 7, gy - 14, 11, TILE + 16, 4);
  ctx.fill();
  ctx.fillStyle = '#4a5a66';
  roundRect(gx - 8, gy - 22, TILE + 16, 13, 6);
  ctx.fill();
  // The doorway itself.
  if (open) {
    const door = ctx.createLinearGradient(gx, gy - 10, gx, gy + TILE);
    door.addColorStop(0, '#eaf6ff');
    door.addColorStop(0.6, '#9fd0ff');
    door.addColorStop(1, '#5f9fe8');
    ctx.fillStyle = door;
  } else {
    ctx.fillStyle = '#131c28';
  }
  roundRect(gx + 6, gy - 10, TILE - 12, TILE + 10, 14);
  ctx.fill();
  if (open) {
    ctx.fillStyle = 'rgba(255,255,255,0.85)';
    for (let i = 0; i < 5; i++) {
      const mx = gx + 12 + ((i * 17 + Math.floor(now * 22)) % (TILE - 22));
      const my = gy + TILE - ((now * 26 + i * 19) % (TILE + 6));
      ctx.beginPath();
      ctx.arc(mx, my, 1.8, 0, Math.PI * 2);
      ctx.fill();
    }
  } else {
    // Seal runes: one lit per shard gathered.
    for (let i = 0; i < 3; i++) {
      ctx.fillStyle = i < level.shardsHeld ? '#9be7ff' : 'rgba(140,160,190,0.35)';
      ctx.save();
      ctx.translate(gx + TILE / 2 + (i - 1) * 14, gy + TILE / 2 - 4);
      ctx.rotate(Math.PI / 4);
      ctx.fillRect(-4.5, -4.5, 9, 9);
      ctx.restore();
    }
  }
  // Crescent moon carved over the arch.
  ctx.fillStyle = open ? '#ffeeb8' : '#8fa3b8';
  ctx.beginPath();
  ctx.arc(gx + TILE / 2, gy - 30, 7, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#0a1620';
  ctx.beginPath();
  ctx.arc(gx + TILE / 2 + 3.5, gy - 32, 6, 0, Math.PI * 2);
  ctx.fill();
}

function drawShard(shard, sx, sy, now) {
  const x = sx(shard.x * 2 + 1) + TILE / 2;
  const y = sy(shard.y * 2 + 1) + TILE / 2 + Math.sin(now * 2.2 + shard.phase) * 4;
  const glow = ctx.createRadialGradient(x, y, 2, x, y, 34);
  glow.addColorStop(0, 'rgba(155,231,255,0.5)');
  glow.addColorStop(1, 'rgba(155,231,255,0)');
  ctx.fillStyle = glow;
  ctx.fillRect(x - 34, y - 34, 68, 68);
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(Math.sin(now * 1.6 + shard.phase) * 0.35);
  ctx.fillStyle = '#bdefff';
  ctx.beginPath();
  ctx.moveTo(0, -15);
  ctx.lineTo(8, 0);
  ctx.lineTo(0, 15);
  ctx.lineTo(-8, 0);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = '#5fc4ee';
  ctx.beginPath();
  ctx.moveTo(0, -15);
  ctx.lineTo(8, 0);
  ctx.lineTo(0, 3);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

function drawOil(oil, sx, sy, now) {
  const x = sx(oil.x * 2 + 1) + TILE / 2;
  const y = sy(oil.y * 2 + 1) + TILE / 2 + Math.sin(now * 2 + oil.phase) * 2;
  const glow = ctx.createRadialGradient(x, y, 2, x, y, 26);
  glow.addColorStop(0, 'rgba(255,184,77,0.45)');
  glow.addColorStop(1, 'rgba(255,184,77,0)');
  ctx.fillStyle = glow;
  ctx.fillRect(x - 26, y - 26, 52, 52);
  ctx.fillStyle = '#8a5a1e';
  roundRect(x - 7, y - 6, 14, 17, 5);
  ctx.fill();
  ctx.fillStyle = '#ffb84d';
  roundRect(x - 5, y - 2, 10, 11, 4);
  ctx.fill();
  ctx.fillStyle = '#5d3c12';
  ctx.fillRect(x - 3, y - 12, 6, 7);
  ctx.fillStyle = 'rgba(255,255,255,0.65)';
  ctx.fillRect(x - 3.5, y - 1, 2.5, 8);
}

function drawTideGate(gate, sx, sy, now) {
  const x = sx(gate.tx);
  const y = sy(gate.ty);
  const open = gate.openAmount;
  // Sunk bars leave only ripples; risen bars are a wall of dark water.
  ctx.fillStyle = 'rgba(70,150,200,0.30)';
  ctx.fillRect(x + 2, y + TILE - 8, TILE - 4, 6);
  if (open > 0.92) return;
  const height = (1 - open) * (TILE + 8);
  const warning = open > 0.55 && open <= 0.92;
  const grad = ctx.createLinearGradient(x, y + TILE - height, x, y + TILE);
  grad.addColorStop(0, warning ? 'rgba(120,200,240,0.95)' : 'rgba(46,110,160,0.96)');
  grad.addColorStop(1, 'rgba(16,52,86,0.98)');
  ctx.fillStyle = grad;
  ctx.fillRect(x + 2, y + TILE - height, TILE - 4, height);
  ctx.fillStyle = 'rgba(220,245,255,0.9)';
  for (let i = 0; i < 4; i++) {
    const foamX = x + 6 + i * 11 + Math.sin(now * 6 + i * 2.1 + gate.tx) * 2;
    ctx.beginPath();
    ctx.arc(foamX, y + TILE - height + 2, 3, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.strokeStyle = 'rgba(180,230,255,0.5)';
  ctx.lineWidth = 2;
  for (let i = 1; i <= 3; i++) {
    const barX = x + (TILE / 4) * i;
    ctx.beginPath();
    ctx.moveTo(barX, y + TILE - height + 4);
    ctx.lineTo(barX, y + TILE - 2);
    ctx.stroke();
  }
}

function drawKeeper(level, sx, sy, now) {
  const p = level.player;
  const x = FIELD.x + p.x * TILE - camera().x;
  const y = FIELD.y + p.y * TILE - camera().y;
  const bob = Math.sin(p.walkPhase) * 2;
  if (p.invulnerable > 0 && Math.floor(now * 10) % 2 === 0) ctx.globalAlpha = 0.45;
  // Shadow.
  ctx.fillStyle = 'rgba(0,0,0,0.35)';
  ctx.beginPath();
  ctx.ellipse(x, y + 17, 13, 5, 0, 0, Math.PI * 2);
  ctx.fill();
  // Cloak.
  ctx.fillStyle = '#2e5d4b';
  ctx.beginPath();
  ctx.moveTo(x, y - 20 + bob);
  ctx.quadraticCurveTo(x + 15, y - 6 + bob, x + 13, y + 16);
  ctx.quadraticCurveTo(x, y + 20, x - 13, y + 16);
  ctx.quadraticCurveTo(x - 15, y - 6 + bob, x, y - 20 + bob);
  ctx.fill();
  ctx.fillStyle = '#3a7260';
  ctx.beginPath();
  ctx.moveTo(x, y - 20 + bob);
  ctx.quadraticCurveTo(x + 10, y - 8 + bob, x + 8, y + 14);
  ctx.quadraticCurveTo(x, y + 17, x - 2, y + 14);
  ctx.quadraticCurveTo(x - 4, y - 8 + bob, x, y - 20 + bob);
  ctx.fill();
  // Hood and face.
  ctx.fillStyle = '#24493b';
  ctx.beginPath();
  ctx.arc(x, y - 14 + bob, 10.5, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#f2d5ae';
  ctx.beginPath();
  ctx.arc(x + p.face * 1.5, y - 12 + bob, 6.4, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#26303a';
  ctx.beginPath();
  ctx.arc(x + p.face * 3.6 - 2.4, y - 13 + bob, 1.15, 0, Math.PI * 2);
  ctx.arc(x + p.face * 3.6 + 2.4, y - 13 + bob, 1.15, 0, Math.PI * 2);
  ctx.fill();
  // Scarf.
  ctx.fillStyle = '#d9a441';
  roundRect(x - 8, y - 6 + bob, 16, 5, 2.5);
  ctx.fill();
  // Lantern on its swing.
  const swing = Math.sin(p.walkPhase * 0.9) * 4;
  const lx = x + p.face * 17 + swing;
  const ly = y + 4 + Math.abs(Math.cos(p.walkPhase * 0.9)) * 2;
  ctx.strokeStyle = '#c9a86a';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(x + p.face * 9, y - 2 + bob);
  ctx.lineTo(lx, ly - 9);
  ctx.stroke();
  const flame = 0.75 + 0.25 * Math.sin(now * 13);
  const lampGlow = ctx.createRadialGradient(lx, ly, 2, lx, ly, 30);
  lampGlow.addColorStop(0, `rgba(255,205,110,${0.75 * flame})`);
  lampGlow.addColorStop(1, 'rgba(255,205,110,0)');
  ctx.fillStyle = lampGlow;
  ctx.fillRect(lx - 30, ly - 30, 60, 60);
  ctx.fillStyle = '#4a3a20';
  roundRect(lx - 6, ly - 9, 12, 17, 3);
  ctx.fill();
  ctx.fillStyle = level.fuel > 0 ? '#ffd98a' : '#6b5a3a';
  roundRect(lx - 4, ly - 6, 8, 11, 2);
  ctx.fill();
  ctx.globalAlpha = 1;
}

function drawWarden(warden, sx, sy, now) {
  const x = FIELD.x + warden.x * TILE - camera().x;
  const y = FIELD.y + warden.y * TILE - camera().y;
  const sway = Math.sin(warden.phase) * 3;
  ctx.fillStyle = 'rgba(0,0,0,0.4)';
  ctx.beginPath();
  ctx.ellipse(x, y + 20, 15, 5.5, 0, 0, Math.PI * 2);
  ctx.fill();
  // Tattered cloak, taller than the keeper and wrong in the shoulders.
  ctx.fillStyle = warden.chasing ? '#241428' : '#1b1f2e';
  ctx.beginPath();
  ctx.moveTo(x + sway * 0.4, y - 34);
  ctx.quadraticCurveTo(x + 17, y - 22, x + 14, y + 12);
  for (let i = 0; i < 5; i++) {
    const tx = x + 14 - i * 7;
    ctx.lineTo(tx - 3.5, y + 20 - (i % 2) * 6);
    ctx.lineTo(tx - 7, y + 12);
  }
  ctx.quadraticCurveTo(x - 17, y - 22, x + sway * 0.4, y - 34);
  ctx.fill();
  // Long arms.
  ctx.strokeStyle = warden.chasing ? '#241428' : '#1b1f2e';
  ctx.lineWidth = 6;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(x - 11, y - 14);
  ctx.quadraticCurveTo(x - 20, y + 2, x - 17 + sway, y + 14);
  ctx.moveTo(x + 11, y - 14);
  ctx.quadraticCurveTo(x + 20, y + 2, x + 17 - sway, y + 14);
  ctx.stroke();
  // Pale mask.
  ctx.fillStyle = '#e8e4d8';
  ctx.beginPath();
  ctx.ellipse(x + sway * 0.4, y - 27, 8.5, 11, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = warden.chasing ? '#e5534b' : '#14181f';
  const eyeGlow = warden.chasing ? 2.6 + Math.sin(now * 9) * 0.5 : 2.1;
  ctx.beginPath();
  ctx.arc(x + sway * 0.4 - 3.4, y - 29, eyeGlow, 0, Math.PI * 2);
  ctx.arc(x + sway * 0.4 + 3.4, y - 29, eyeGlow, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = '#14181f';
  ctx.lineWidth = 1.6;
  ctx.beginPath();
  ctx.moveTo(x + sway * 0.4 - 3, y - 19);
  ctx.quadraticCurveTo(x + sway * 0.4, y - 16.5, x + sway * 0.4 + 3, y - 19);
  ctx.stroke();
}

// ------------------------------------------------------------------ HUD/panel

function drawHeart(x, y, filled) {
  ctx.fillStyle = filled ? '#e5534b' : 'rgba(160,170,185,0.30)';
  ctx.beginPath();
  ctx.moveTo(x, y + 7);
  ctx.bezierCurveTo(x - 11, y - 3, x - 5, y - 12, x, y - 5);
  ctx.bezierCurveTo(x + 5, y - 12, x + 11, y - 3, x, y + 7);
  ctx.fill();
}

function drawHud(now) {
  const level = game.level;
  ctx.fillStyle = '#0d1b26';
  ctx.fillRect(0, 0, VIEW_W, 72);
  ctx.fillStyle = '#2c4a3e';
  ctx.fillRect(0, 72, VIEW_W, 2);

  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#e8f2e4';
  ctx.font = `700 21px ${FONT}`;
  ctx.textAlign = 'left';
  ctx.fillText('Firefly Hollow', 24, 26);
  ctx.font = `500 13px ${FONT}`;
  ctx.fillStyle = '#9db8a8';
  ctx.fillText(level
    ? `Hollow ${game.levelIndex + 1}/5 · ${level.spec.biome} · ${level.spec.size}×${level.spec.size}`
    : 'The Sunken Maze', 24, 50);

  for (let i = 0; i < 3; i++) drawHeart(322 + i * 30, 30, i < game.hearts);
  ctx.font = `600 12px ${FONT}`;
  ctx.fillStyle = '#9db8a8';
  ctx.fillText('HEARTS', 308, 54);

  // Shards.
  for (let i = 0; i < 3; i++) {
    const x = 452 + i * 30;
    const held = level && i < level.shardsHeld;
    ctx.fillStyle = held ? '#9be7ff' : 'rgba(140,170,200,0.30)';
    ctx.save();
    ctx.translate(x, 29);
    ctx.rotate(Math.PI / 4);
    ctx.fillRect(-7, -7, 14, 14);
    ctx.restore();
  }
  ctx.fillStyle = '#9db8a8';
  ctx.fillText('MOON SHARDS', 438, 54);

  // Lantern meter.
  const fuel = level ? level.fuel : 100;
  ctx.fillStyle = '#9db8a8';
  ctx.fillText('LANTERN', 576, 54);
  ctx.fillStyle = 'rgba(255,255,255,0.12)';
  roundRect(576, 18, 168, 15, 7);
  ctx.fill();
  const low = fuel < 25;
  ctx.fillStyle = low
    ? (Math.floor(now * 4) % 2 ? '#e5534b' : '#ff8a5c')
    : '#ffb84d';
  if (fuel > 0.5) {
    roundRect(578, 20, Math.max(8, 164 * fuel / 100), 11, 5);
    ctx.fill();
  }
  ctx.fillStyle = '#e8f2e4';
  ctx.font = `700 13px ${FONT}`;
  ctx.fillText(`${Math.ceil(fuel)}%`, 752, 26);

  const stat = (x, label, value) => {
    ctx.font = `600 12px ${FONT}`;
    ctx.fillStyle = '#9db8a8';
    ctx.fillText(label, x, 54);
    ctx.font = `700 20px ${FONT}`;
    ctx.fillStyle = '#e8f2e4';
    ctx.fillText(value, x, 27);
  };
  stat(806, level ? `TIME · PAR ${formatTime(level.spec.par)}` : 'TIME',
    level ? formatTime(level.time) : '0:00');
  stat(956, 'STEPS', String(level ? level.steps : 0));
  stat(1046, 'SCORE', String(game.score));
  ctx.font = `700 20px ${FONT}`;
  ctx.fillStyle = '#e8f2e4';
  ctx.fillText(game.muted ? 'OFF' : 'ON', 1136, 27);
  ctx.fillText(game.best ? String(game.best.score) : '—', 1200, 27);
  ctx.font = `600 12px ${FONT}`;
  ctx.fillStyle = '#9db8a8';
  ctx.fillText('SOUND', 1136, 54);
  ctx.fillText('BEST', 1200, 54);
}

function drawPanel(now) {
  const level = game.level;
  ctx.fillStyle = '#0d1b26';
  roundRect(PANEL_X, FIELD.y, VIEW_W - PANEL_X - 24, FIELD.h, 10);
  ctx.fill();
  ctx.strokeStyle = '#2c4a3e';
  ctx.lineWidth = 2;
  roundRect(PANEL_X, FIELD.y, VIEW_W - PANEL_X - 24, FIELD.h, 10);
  ctx.stroke();

  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#e8f2e4';
  ctx.font = `700 16px ${FONT}`;
  ctx.fillText('Hollow map', PANEL_X + 18, FIELD.y + 26);
  ctx.font = `500 12px ${FONT}`;
  ctx.fillStyle = '#9db8a8';
  ctx.fillText('fills as you explore', PANEL_X + 124, FIELD.y + 26);

  if (level) drawMinimap(level, now);

  const baseY = FIELD.y + 330;
  ctx.font = `700 14px ${FONT}`;
  ctx.fillStyle = '#e8f2e4';
  ctx.fillText('Objective', PANEL_X + 18, baseY);
  ctx.font = `500 13.5px ${FONT}`;
  ctx.fillStyle = '#c4d6c8';
  const objective = !level ? ''
    : level.shardsHeld >= 3
      ? 'The moon gate is open.\nReach the pale arch and\nstep through.'
      : `Find ${3 - level.shardsHeld} more moon\nshard${3 - level.shardsHeld === 1 ? '' : 's'} to unseal the\ngate. Keep the lantern fed.`;
  objective.split('\n').forEach((line, i) => {
    ctx.fillText(line, PANEL_X + 18, baseY + 24 + i * 19);
  });

  // Echo readiness.
  const echoY = baseY + 80;
  ctx.font = `700 14px ${FONT}`;
  ctx.fillStyle = '#e8f2e4';
  ctx.fillText('Echo pulse', PANEL_X + 18, echoY);
  const ready = level && level.echo.cooldown <= 0;
  ctx.fillStyle = 'rgba(255,255,255,0.12)';
  roundRect(PANEL_X + 18, echoY + 14, 180, 10, 5);
  ctx.fill();
  if (level) {
    const frac = 1 - level.echo.cooldown / 4;
    ctx.fillStyle = ready ? '#9be7ff' : '#4d7d99';
    roundRect(PANEL_X + 19, echoY + 15, Math.max(6, 178 * frac), 8, 4);
    ctx.fill();
  }
  ctx.font = `500 12.5px ${FONT}`;
  ctx.fillStyle = '#9db8a8';
  ctx.fillText(ready ? 'SPACE — ready (costs oil)' : 'SPACE — recharging…',
    PANEL_X + 18, echoY + 40);

  ctx.font = `500 12.5px ${FONT}`;
  // Keeper's ledger: motes, charms, stamina, biome.
  ctx.font = `700 14px ${FONT}`;
  ctx.fillStyle = '#e8f2e4';
  ctx.fillText('Keeper’s ledger', PANEL_X + 18, echoY + 56);
  ctx.font = `500 12.5px ${FONT}`;
  ctx.fillStyle = '#ffd9a0';
  const ledger = level ? [
    `Biome: ${level.spec.biome} · wisp companion`,
    `Ember motes ${game.motes} · charms crafted ${game.charmsCrafted}`,
    `Dash stamina ${Math.round(level.stamina)}% · motes found ${game.motesGathered}`,
  ] : [];
  ledger.forEach((line, i) => {
    ctx.fillText(line, PANEL_X + 18, echoY + 74 + i * 16);
  });
  ctx.fillStyle = '#9db8a8';
  const controls = [
    'WASD / drag — move · SHIFT — dash',
    'SPACE — echo route · C — craft charm (5 motes)',
    'P — pause · R — restart · M — mute',
  ];
  controls.forEach((line, i) => {
    ctx.fillText(line, PANEL_X + 18, echoY + 124 + i * 16);
  });

  // Legend.
  const legendY = FIELD.y + FIELD.h - 24;
  ctx.fillStyle = '#9be7ff';
  ctx.save();
  ctx.translate(PANEL_X + 26, legendY);
  ctx.rotate(Math.PI / 4);
  ctx.fillRect(-5, -5, 10, 10);
  ctx.restore();
  ctx.fillStyle = '#ffb84d';
  ctx.beginPath();
  ctx.arc(PANEL_X + 92, legendY, 6, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#e8e4d8';
  ctx.beginPath();
  ctx.arc(PANEL_X + 158, legendY, 6, 0, Math.PI * 2);
  ctx.fill();
  ctx.font = `500 12px ${FONT}`;
  ctx.fillStyle = '#9db8a8';
  ctx.fillText('shard', PANEL_X + 38, legendY);
  ctx.fillText('oil', PANEL_X + 104, legendY);
  ctx.fillText('warden', PANEL_X + 170, legendY);
}

function drawMinimap(level, now) {
  const size = level.spec.size;
  const box = 272;
  const cellPx = box / size;
  const ox = PANEL_X + 22;
  const oy = FIELD.y + 48;
  ctx.fillStyle = '#08131c';
  roundRect(ox - 6, oy - 6, box + 12, box + 12, 8);
  ctx.fill();

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if (!level.explored.has(y * size + x)) continue;
      ctx.fillStyle = '#1d4250';
      ctx.fillRect(ox + x * cellPx + 1, oy + y * cellPx + 1, cellPx - 2, cellPx - 2);
      // Walls of explored cells, so corridors read as corridors.
      ctx.strokeStyle = '#3f7d63';
      ctx.lineWidth = Math.max(1.4, cellPx * 0.16);
      const cx = ox + x * cellPx;
      const cy = oy + y * cellPx;
      ctx.beginPath();
      if (hasWall(level.maze, x, y, WALL.N)) { ctx.moveTo(cx, cy); ctx.lineTo(cx + cellPx, cy); }
      if (hasWall(level.maze, x, y, WALL.S)) { ctx.moveTo(cx, cy + cellPx); ctx.lineTo(cx + cellPx, cy + cellPx); }
      if (hasWall(level.maze, x, y, WALL.W)) { ctx.moveTo(cx, cy); ctx.lineTo(cx, cy + cellPx); }
      if (hasWall(level.maze, x, y, WALL.E)) { ctx.moveTo(cx + cellPx, cy); ctx.lineTo(cx + cellPx, cy + cellPx); }
      ctx.stroke();
    }
  }

  const dot = (cellX, cellY, color, r) => {
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(ox + (cellX + 0.5) * cellPx, oy + (cellY + 0.5) * cellPx, r, 0, Math.PI * 2);
    ctx.fill();
  };
  for (const shard of level.shards) {
    if (!shard.taken && level.explored.has(shard.y * size + shard.x)) {
      dot(shard.x, shard.y, '#9be7ff', 3.4);
    }
  }
  for (const oil of level.oils) {
    if (!oil.taken && level.explored.has(oil.y * size + oil.x)) {
      dot(oil.x, oil.y, '#ffb84d', 2.8);
    }
  }
  // The gate shows once explored, or while an echo marker points at it.
  const gateKnown = level.explored.has(level.gate.y * size + level.gate.x)
    || (level.echo.marker && level.echo.marker.gate && level.time < level.echo.markerUntil);
  if (gateKnown) {
    const pulse = 4.5 + Math.sin(now * 4) * 1.2;
    dot(level.gate.x, level.gate.y, level.shardsHeld >= 3 ? '#eaf6ff' : '#7d94ad', pulse);
  }
  if (level.echo.marker && level.time < level.echo.markerUntil) {
    dot(level.echo.marker.x, level.echo.marker.y, '#ffffff', 3);
  }
  if (level.echo.route.length > 1 && level.time < level.echo.routeUntil) {
    ctx.strokeStyle = 'rgba(155,231,255,0.9)';
    ctx.lineWidth = 2;
    ctx.setLineDash([4, 3]);
    ctx.beginPath();
    level.echo.route.forEach((c, i) => {
      const x = ox + (c.x + 0.5) * cellPx;
      const y = oy + (c.y + 0.5) * cellPx;
      if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    });
    ctx.stroke();
    ctx.setLineDash([]);
  }
  for (const warden of level.wardens) {
    const wc = cellOf(warden);
    if (level.explored.has(wc.y * size + wc.x)) dot(wc.x, wc.y, '#e8e4d8', 3.2);
  }
  // Keeper: warm dot with a ring.
  const px = ox + ((level.player.x - 0.5) / 2 + 0.5) * cellPx;
  const py = oy + ((level.player.y - 0.5) / 2 + 0.5) * cellPx;
  ctx.strokeStyle = '#ffd98a';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.arc(px, py, 6 + Math.sin(now * 5) * 1.2, 0, Math.PI * 2);
  ctx.stroke();
  ctx.fillStyle = '#ffd98a';
  ctx.beginPath();
  ctx.arc(px, py, 3.6, 0, Math.PI * 2);
  ctx.fill();
}

// -------------------------------------------------------------------- screens

function panelOverlay(title, lines, footer, accent = '#ffeeb8') {
  ctx.fillStyle = 'rgba(4,10,18,0.68)';
  ctx.fillRect(FIELD.x, FIELD.y, FIELD.w, FIELD.h);
  const w = 560;
  const h = 146 + lines.length * 30;
  const x = FIELD.x + (FIELD.w - w) / 2;
  const y = FIELD.y + (FIELD.h - h) / 2;
  ctx.fillStyle = 'rgba(10,24,34,0.94)';
  roundRect(x, y, w, h, 16);
  ctx.fill();
  ctx.strokeStyle = '#3f7d63';
  ctx.lineWidth = 2;
  roundRect(x, y, w, h, 16);
  ctx.stroke();
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = accent;
  let titleSize = 40;
  ctx.font = `800 ${titleSize}px ${FONT}`;
  while (ctx.measureText(title).width > w - 48 && titleSize > 22) {
    titleSize -= 2;
    ctx.font = `800 ${titleSize}px ${FONT}`;
  }
  ctx.fillText(title, FIELD.x + FIELD.w / 2, y + 52);
  ctx.font = `500 19px ${FONT}`;
  ctx.fillStyle = '#d7e6da';
  lines.forEach((line, i) => {
    ctx.fillText(line, FIELD.x + FIELD.w / 2, y + 102 + i * 30);
  });
  ctx.font = `700 17px ${FONT}`;
  ctx.fillStyle = '#9be7ff';
  ctx.fillText(footer, FIELD.x + FIELD.w / 2, y + h - 30);
}

function drawTitle(now) {
  ctx.fillStyle = 'rgba(4,10,18,0.45)';
  ctx.fillRect(FIELD.x, FIELD.y, FIELD.w, FIELD.h);
  const cx = FIELD.x + FIELD.w / 2;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  // Crescent over the title.
  ctx.fillStyle = '#ffeeb8';
  ctx.beginPath();
  ctx.arc(cx, FIELD.y + 92, 26, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = 'rgba(6,14,24,0.92)';
  ctx.beginPath();
  ctx.arc(cx + 12, FIELD.y + 84, 22, 0, Math.PI * 2);
  ctx.fill();

  ctx.fillStyle = '#f4f8e8';
  ctx.font = `800 64px ${FONT}`;
  ctx.fillText('FIREFLY HOLLOW', cx, FIELD.y + 162);
  ctx.font = `600 24px ${FONT}`;
  ctx.fillStyle = '#9be7ff';
  ctx.fillText('— The Sunken Maze —', cx, FIELD.y + 206);

  ctx.font = `500 19px ${FONT}`;
  ctx.fillStyle = '#d7e6da';
  const lines = [
    'Five drowned hollows. Three moon shards in each.',
    'Gather them to unseal the moon gate — the way out —',
    'before your lantern gutters and the wardens find you.',
    '',
    'WASD / drag to move · SHIFT dash · SPACE echo route',
    'Gather ember motes, craft charms (C) · wisp at your shoulder',
    'Five biomes · tide gates · wardens · P pause · M mute',
  ];
  lines.forEach((line, i) => ctx.fillText(line, cx, FIELD.y + 262 + i * 30));

  const blink = Math.floor(now * 1.6) % 2 === 0;
  ctx.font = `800 24px ${FONT}`;
  ctx.fillStyle = blink ? '#ffd98a' : '#c9a86a';
  ctx.fillText('Press ENTER or click to enter the hollow', cx, FIELD.y + 512);
  if (game.best) {
    ctx.font = `600 16px ${FONT}`;
    ctx.fillStyle = '#9db8a8';
    ctx.fillText(`Best escape: ${game.best.score} points in ${formatTime(game.best.time)} · ${game.best.rank}`,
      cx, FIELD.y + 552);
  }
}

function drawScreens(now) {
  if (game.screen === 'title') drawTitle(now);
  else if (game.screen === 'paused') {
    panelOverlay('Paused', [
      'The fireflies hold their breath.',
      `Hollow ${game.levelIndex + 1} · ${formatTime(game.level.time)} · score ${game.score}`,
    ], 'P or ENTER to keep walking');
  } else if (game.screen === 'clear' && game.lastClear) {
    const c = game.lastClear;
    panelOverlay(`${c.name} cleared!`, [
      `Time ${formatTime(c.time)}  (par ${formatTime(c.par)})`,
      `Steps ${c.steps} · time bonus +${c.timeBonus}`,
      `Clear bonus +${c.clearScore} · score ${game.score}`,
      'A heart mends as you descend.',
    ], `ENTER — Hollow ${game.levelIndex + 2}: ${LEVELS[game.levelIndex + 1].name}`);
  } else if (game.screen === 'over') {
    panelOverlay('The wardens keep you', [
      `You reached Hollow ${game.levelIndex + 1} of 5.`,
      `Score ${game.score} · time ${formatTime(game.totalTime)} · steps ${game.totalSteps}`,
      game.best ? `Best escape: ${game.best.score} points` : 'No escape yet. The lantern remembers.',
    ], 'ENTER — try the hollow again', '#ff9d8a');
  } else if (game.screen === 'win') {
    panelOverlay('You escaped the Sunken Maze!', [
      `Final score ${game.score} · time ${formatTime(game.totalTime)}`,
      `Steps ${game.totalSteps} · hearts left ${game.hearts}`,
      `Rank: ${rankFor(game.score, game.totalTime)}`,
      game.best ? `Best: ${game.best.score} points · ${game.best.rank}` : '',
    ], 'ENTER — walk the hollow again');
  }
}

function drawMessage(now) {
  if (!game.message || now > game.messageUntil) return;
  if (game.screen !== 'playing' && game.screen !== 'paused') return;
  ctx.font = `600 17px ${FONT}`;
  const w = ctx.measureText(game.message).width + 36;
  const x = FIELD.x + (FIELD.w - w) / 2;
  const y = FIELD.y + FIELD.h - 46;
  ctx.fillStyle = 'rgba(8,20,30,0.85)';
  roundRect(x, y, w, 34, 17);
  ctx.fill();
  ctx.strokeStyle = 'rgba(155,231,255,0.4)';
  ctx.lineWidth = 1.5;
  roundRect(x, y, w, 34, 17);
  ctx.stroke();
  ctx.fillStyle = '#e8f2e4';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(game.message, FIELD.x + FIELD.w / 2, y + 18);
}

// ------------------------------------------------------------- staged scenes
// ?shot=start|play|deep|end poses the game for its own screenshots:
// real renders of the real code, arranged at interesting moments.

function stageShot(kind) {
  if (kind === 'start') {
    game.level = buildLevel(0);
    game.screen = 'title';
    // Let the title backdrop show a walked-in corner of the maze.
    exploreAround(game.level, 3);
    return;
  }
  if (kind === 'play') {
    game.levelIndex = 1;
    game.score = 1240;
    game.hearts = 3;
    game.level = buildLevel(1);
    game.scoreAtLevelStart = 990;
    const level = game.level;
    placeKeeper(level, 0.45);
    level.shardsHeld = 1;
    level.shards[0].taken = true;
    level.fuel = 72;
    level.time = 41;
    level.steps = 87;
    exploreAround(level, 5);
    level.echo.ringAt = 40.55;
    level.echo.ringX = level.player.x;
    level.echo.ringY = level.player.y;
    const target = level.shards.find((s) => !s.taken);
    level.echo.marker = { x: target.x, y: target.y, gate: false };
    level.echo.markerUntil = 99;
    level.echo.route = cellPath(level.maze, cellOf(level.player), target) || [];
    level.echo.routeUntil = 99;
    game.motes = 7;
    game.charmsCrafted = 1;
    game.motesGathered = 12;
    level.stamina = 82;
    level.wisp.x = level.player.x + 0.9;
    level.wisp.y = level.player.y - 0.5;
    game.screen = 'playing';
    say('Echo route plotted — ember motes 7, press C to craft.');
    return;
  }
  if (kind === 'deep') {
    game.levelIndex = 3;
    game.score = 3380;
    game.hearts = 2;
    game.level = buildLevel(3);
    game.scoreAtLevelStart = 2900;
    const level = game.level;
    placeKeeper(level, 0.68);
    level.shardsHeld = 2;
    level.shards[0].taken = true;
    level.shards[1].taken = true;
    level.fuel = 34;
    game.motes = 4;
    game.charmsCrafted = 2;
    game.motesGathered = 19;
    level.wisp.x = level.player.x + 0.9;
    level.wisp.y = level.player.y - 0.5;
    level.time = 104;
    level.steps = 213;
    exploreAround(level, 6);
    game.screen = 'playing';
    say('The lantern gutters. Oil, quickly.');
    return;
  }
  if (kind === 'end') {
    game.levelIndex = 4;
    game.score = 5470;
    game.hearts = 2;
    game.totalTime = 512;
    game.totalSteps = 1048;
    game.level = buildLevel(4);
    const level = game.level;
    level.shardsHeld = 3;
    level.shards.forEach((s) => { s.taken = true; });
    level.player.x = level.gate.x * 2 + 1.5;
    level.player.y = level.gate.y * 2 + 1.5;
    level.player.cell = { ...level.gate };
    level.fuel = 46;
    level.time = 158;
    level.steps = 301;
    exploreAround(level, 7);
    game.best = { score: 5470, time: 512, rank: rankFor(5470, 512) };
    game.screen = 'win';
  }
}

/** Walk the keeper along the true path to a fraction of the way to the gate. */
function placeKeeper(level, fraction) {
  const path = cellPath(level.maze, level.start, level.gate) || [level.start];
  const at = path[Math.min(path.length - 1, Math.floor(path.length * fraction))];
  level.player.x = at.x * 2 + 1.5;
  level.player.y = at.y * 2 + 1.5;
  level.player.cell = { ...at };
  // Bring a warden into view, a few cells off, for the drama.
  if (level.wardens[0]) {
    const near = path[Math.min(path.length - 1,
      Math.floor(path.length * fraction) + 4)];
    level.wardens[0].x = near.x * 2 + 1.5;
    level.wardens[0].y = near.y * 2 + 1.5;
    level.wardens[0].chasing = true;
  }
}

function exploreAround(level, radius) {
  const cell = cellOf(level.player);
  const size = level.spec.size;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if (Math.hypot(x - cell.x, y - cell.y) <= radius) {
        level.explored.add(y * size + x);
      }
    }
  }
  // Also reveal the walked path from the entrance.
  const path = cellPath(level.maze, level.start, cell) || [];
  for (const c of path) {
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        const x = c.x + dx;
        const y = c.y + dy;
        if (x >= 0 && y >= 0 && x < size && y < size) level.explored.add(y * size + x);
      }
    }
  }
}

// ----------------------------------------------------------------------- loop

function fitCanvas() {
  const scale = Math.min(innerWidth / VIEW_W, innerHeight / VIEW_H);
  canvas.width = VIEW_W;
  canvas.height = VIEW_H;
  canvas.style.width = `${Math.floor(VIEW_W * scale)}px`;
  canvas.style.height = `${Math.floor(VIEW_H * scale)}px`;
}
addEventListener('resize', fitCanvas);
fitCanvas();

if (shotMode) stageShot(shotMode);
else {
  game.level = buildLevel(0);
  exploreAround(game.level, 3);
  game.screen = 'title';
}

let lastStamp = performance.now();
function frame(stamp) {
  const dt = Math.min(0.05, (stamp - lastStamp) / 1000);
  lastStamp = stamp;
  const now = stamp / 1000;
  game.shake = Math.max(0, game.shake - dt);
  game.hurtFlash = Math.max(0, game.hurtFlash - dt);
  update(dt);

  ctx.fillStyle = '#08131c';
  ctx.fillRect(0, 0, VIEW_W, VIEW_H);
  drawHud(now);
  drawWorld(now);
  drawPanel(now);
  drawScreens(now);
  drawMessage(now);
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);

// A small handle for automated playtests (and curious keepers in devtools).
window.__hollow = {
  game,
  startRun,
  fireEcho,
  state: () => ({
    screen: game.screen,
    level: game.levelIndex + 1,
    hearts: game.hearts,
    score: game.score,
    shards: game.level ? game.level.shardsHeld : 0,
    fuel: game.level ? Math.round(game.level.fuel) : 0,
    steps: game.level ? game.level.steps : 0,
    player: game.level
      ? { x: +game.level.player.x.toFixed(2), y: +game.level.player.y.toFixed(2) }
      : null,
    explored: game.level ? game.level.explored.size : 0,
  }),
};
