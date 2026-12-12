// Firefly Hollow — The Sunken Maze.
// You are the firefly keeper, lost in a mangrove maze at night. Your lantern
// is always shrinking: gather the three moon shards to open the moon gate,
// sip firefly oil to keep the light alive, dodge the swamp wardens, and mind
// the tide gates that open and close with the water. Space spends a little
// light on an echo pulse that briefly reveals the maze around you.
// A minimap fills in as you explore; every run is timed, step-counted and
// scored across five seeded levels.

import { generateMaze, bfsDistances, bfsPath, farthestCells, mulberry32,
         WALL_N, WALL_E, WALL_S, WALL_W } from './maze.js';
import { ensureAudio, setMuted, isMuted, sfx } from './audio.js';

const canvas = document.getElementById('game');
const ctx = canvas.getContext('2d');
const statusEl = document.getElementById('status');
const params = new URLSearchParams(location.search);
const SHOT = params.get('shot');
const BASE_SEED = Number(params.get('seed') || 20261212) >>> 0;

const LEVELS = [
  { name: 'Swamp Edge',    cols: 11, rows: 11, wardens: 0, tides: 0, oil: 5, drain: 0.016, par: 75 },
  { name: 'Mangrove Roots', cols: 13, rows: 13, wardens: 1, tides: 0, oil: 5, drain: 0.019, par: 100 },
  { name: 'Rising Tide',   cols: 15, rows: 15, wardens: 1, tides: 2, oil: 6, drain: 0.022, par: 130 },
  { name: 'Black Fog',     cols: 17, rows: 17, wardens: 2, tides: 3, oil: 6, drain: 0.026, par: 165 },
  { name: 'Moon Mouth',    cols: 19, rows: 19, wardens: 3, tides: 4, oil: 7, drain: 0.030, par: 210 },
];
const LANTERN_MAX = 3.6;
const LANTERN_START = 3.2;
const LANTERN_MIN = 0.7;

let W = 0, H = 0, DPR = 1;
function resize() {
  DPR = Math.min(2, window.devicePixelRatio || 1);
  W = window.innerWidth;
  H = window.innerHeight;
  canvas.width = Math.floor(W * DPR);
  canvas.height = Math.floor(H * DPR);
}
window.addEventListener('resize', resize);
resize();

// ---------------------------------------------------------------- state
const game = {
  screen: 'title', // title | play | paused | levelclear | gameover | win
  levelIndex: 0,
  score: 0,
  totalTime: 0,
  totalSteps: 0,
  best: Number(localStorage.getItem('firefly-hollow-best') || 0),
  message: '',
  messageUntil: 0,
  shake: 0,
  time: 0,
};

let level = null;

function buildLevel(index) {
  const spec = LEVELS[index];
  const seed = (BASE_SEED + index * 7919) >>> 0;
  const maze = generateMaze(spec.cols, spec.rows, seed);
  const rand = mulberry32(seed ^ 0x9e3779b9);
  const start = { x: 0, y: spec.rows - 1 };
  const dist = bfsDistances(maze, start.x, start.y);
  // The moon gate sits at the far end of the longest walk from the start.
  let gate = { x: spec.cols - 1, y: 0 };
  let gateDist = -1;
  for (let y = 0; y < spec.rows; y++) {
    for (let x = 0; x < spec.cols; x++) {
      const d = dist[y * spec.cols + x];
      if (d > gateDist) { gateDist = d; gate = { x, y }; }
    }
  }
  const shards = farthestCells(maze, start.x, start.y, 3, Math.floor(gateDist * 0.45))
    .filter((c) => !(c.x === gate.x && c.y === gate.y))
    .map((c) => ({ x: c.x, y: c.y, taken: false, phase: rand() * 6.28 }));
  while (shards.length < 3) {
    const x = Math.floor(rand() * spec.cols);
    const y = Math.floor(rand() * spec.rows);
    if (dist[y * spec.cols + x] > 6 && !shards.some((s) => s.x === x && s.y === y)) {
      shards.push({ x, y, taken: false, phase: rand() * 6.28 });
    }
  }
  const taken = new Set([`${start.x},${start.y}`, `${gate.x},${gate.y}`,
    ...shards.map((s) => `${s.x},${s.y}`)]);
  const scatter = (count, minDist) => {
    const out = [];
    let guard = 0;
    while (out.length < count && guard++ < 4000) {
      const x = Math.floor(rand() * spec.cols);
      const y = Math.floor(rand() * spec.rows);
      const key = `${x},${y}`;
      if (taken.has(key) || dist[y * spec.cols + x] < minDist) continue;
      taken.add(key);
      out.push({ x, y });
    }
    return out;
  };
  const oils = scatter(spec.oil, 4).map((c) => ({ ...c, taken: false, phase: rand() * 6.28 }));
  const wardens = scatter(spec.wardens, Math.floor(gateDist * 0.5)).map((c) => ({
    x: c.x + 0.5, y: c.y + 0.5, homeX: c.x, homeY: c.y,
    path: [], stepAt: 0, phase: rand() * 6.28,
  }));
  // Tide gates block a passage between two cells; they breathe with the water.
  const tides = [];
  let guard = 0;
  while (tides.length < spec.tides && guard++ < 4000) {
    const x = 1 + Math.floor(rand() * (spec.cols - 2));
    const y = 1 + Math.floor(rand() * (spec.rows - 2));
    const horizontal = rand() < 0.5;
    const walls = maze.cells[y * spec.cols + x];
    if (horizontal && (walls & WALL_E)) continue;
    if (!horizontal && (walls & WALL_S)) continue;
    tides.push({ x, y, horizontal, offset: rand() * 8 });
  }
  return {
    spec, maze, start, gate, shards, oils, wardens, tides,
    player: { x: start.x + 0.5, y: start.y + 0.5, vx: 0, vy: 0, face: 1, stepCycle: 0 },
    hearts: 3,
    lantern: LANTERN_START,
    shardsFound: 0,
    gateOpen: false,
    time: 0,
    steps: 0,
    echoes: 0,
    heartsLost: 0,
    echoUntil: 0,
    echoReadyAt: 0,
    invincibleUntil: 0,
    explored: new Uint8Array(spec.cols * spec.rows),
    particles: [],
    fireflies: Array.from({ length: 42 }, () => ({
      x: rand() * spec.cols, y: rand() * spec.rows,
      phase: rand() * 6.28, speed: 0.2 + rand() * 0.5,
    })),
    decor: Array.from({ length: spec.cols * spec.rows }, () => rand()),
    lastCell: `${start.x},${start.y}`,
    safeCell: { ...start },
    stepSoundAt: 0,
  };
}

function startRun() {
  game.levelIndex = 0;
  game.score = 0;
  game.totalTime = 0;
  game.totalSteps = 0;
  level = buildLevel(0);
  game.screen = 'play';
  announce(`Level 1 — ${LEVELS[0].name}. Find 3 moon shards.`);
}

function announce(text) {
  game.message = text;
  game.messageUntil = game.time + 3.4;
  statusEl.textContent = text;
}

// ---------------------------------------------------------------- input
const keys = new Set();
const touchDir = { x: 0, y: 0 };
let pointer = null;

window.addEventListener('keydown', (e) => {
  const k = e.key.toLowerCase();
  if (['arrowup', 'arrowdown', 'arrowleft', 'arrowright', ' '].includes(k)) e.preventDefault();
  ensureAudio();
  if (k === 'm') { setMuted(!isMuted()); announce(isMuted() ? 'Sound off' : 'Sound on'); return; }
  if (game.screen === 'title' && (k === 'enter' || k === ' ')) { startRun(); return; }
  if ((game.screen === 'win' || game.screen === 'gameover') && (k === 'enter' || k === 'r')) { startRun(); return; }
  if (game.screen === 'levelclear' && (k === 'enter' || k === ' ')) { nextLevel(); return; }
  if (k === 'p' || k === 'escape') {
    if (game.screen === 'play') game.screen = 'paused';
    else if (game.screen === 'paused') game.screen = 'play';
    return;
  }
  if (k === 'r' && (game.screen === 'play' || game.screen === 'paused')) {
    level = buildLevel(game.levelIndex);
    game.screen = 'play';
    announce('Level restarted.');
    return;
  }
  if (k === ' ' && game.screen === 'play') echoPulse();
  keys.add(k);
});
window.addEventListener('keyup', (e) => keys.delete(e.key.toLowerCase()));

canvas.addEventListener('pointerdown', (e) => {
  ensureAudio();
  pointer = { x: e.clientX, y: e.clientY };
  if (game.screen === 'title') { startRun(); return; }
  if (game.screen === 'levelclear') { nextLevel(); return; }
  if (game.screen === 'win' || game.screen === 'gameover') { startRun(); return; }
  if (game.screen === 'paused') { game.screen = 'play'; return; }
  // Tap near the keeper = echo pulse; drag = steer.
  const view = viewTransform();
  const px = view.ox + level.player.x * view.cell;
  const py = view.oy + level.player.y * view.cell;
  if (Math.hypot(e.clientX - px, e.clientY - py) < view.cell * 0.9) echoPulse();
});
canvas.addEventListener('pointermove', (e) => {
  if (!pointer || game.screen !== 'play') return;
  const dx = e.clientX - pointer.x;
  const dy = e.clientY - pointer.y;
  const len = Math.hypot(dx, dy);
  if (len > 14) { touchDir.x = dx / len; touchDir.y = dy / len; }
});
const endPointer = () => { pointer = null; touchDir.x = 0; touchDir.y = 0; };
canvas.addEventListener('pointerup', endPointer);
canvas.addEventListener('pointercancel', endPointer);

function inputVector() {
  let x = touchDir.x;
  let y = touchDir.y;
  if (keys.has('a') || keys.has('arrowleft')) x -= 1;
  if (keys.has('d') || keys.has('arrowright')) x += 1;
  if (keys.has('w') || keys.has('arrowup')) y -= 1;
  if (keys.has('s') || keys.has('arrowdown')) y += 1;
  const len = Math.hypot(x, y);
  return len > 0 ? { x: x / len, y: y / len } : { x: 0, y: 0 };
}

function echoPulse() {
  if (!level || game.time < level.echoReadyAt) return;
  level.echoUntil = game.time + 1.4;
  level.echoReadyAt = game.time + 3;
  level.lantern = Math.max(LANTERN_MIN + 0.05, level.lantern - 0.22);
  level.echoes++;
  sfx.echo();
  burst(level.player.x, level.player.y, '#9fe8ff', 26, 2.6);
}

// ---------------------------------------------------------------- physics
// Solid wall segments in cell coordinates, rebuilt when tide gates flip.
function wallSegments() {
  const { maze, tides } = level;
  const segs = [];
  for (let y = 0; y < maze.rows; y++) {
    for (let x = 0; x < maze.cols; x++) {
      const walls = maze.cells[y * maze.cols + x];
      if (walls & WALL_N) segs.push([x, y, x + 1, y]);
      if (walls & WALL_W) segs.push([x, y, x, y + 1]);
      if (x === maze.cols - 1 && (walls & WALL_E)) segs.push([x + 1, y, x + 1, y + 1]);
      if (y === maze.rows - 1 && (walls & WALL_S)) segs.push([x, y + 1, x + 1, y + 1]);
    }
  }
  for (const tide of tides) {
    if (!tideClosed(tide)) continue;
    if (tide.horizontal) segs.push([tide.x + 1, tide.y, tide.x + 1, tide.y + 1]);
    else segs.push([tide.x, tide.y + 1, tide.x + 1, tide.y + 1]);
  }
  return segs;
}

function tidePhase(tide) {
  return ((game.time + tide.offset) % 8) / 8; // 0..1 over an 8s breath
}
function tideClosed(tide) {
  // Closed for the middle of the breath, but never crush the keeper:
  // a gate whose doorway cell holds the player stays open.
  const phase = tidePhase(tide);
  if (phase < 0.42 || phase > 0.92) return false;
  const px = Math.floor(level.player.x);
  const py = Math.floor(level.player.y);
  const otherX = tide.horizontal ? tide.x + 1 : tide.x;
  const otherY = tide.horizontal ? tide.y : tide.y + 1;
  if ((px === tide.x && py === tide.y) || (px === otherX && py === otherY)) return false;
  return true;
}

function collide(px, py, radius, segs) {
  for (const [x1, y1, x2, y2] of segs) {
    const dx = x2 - x1;
    const dy = y2 - y1;
    const len2 = dx * dx + dy * dy;
    let t = len2 === 0 ? 0 : ((px - x1) * dx + (py - y1) * dy) / len2;
    t = Math.max(0, Math.min(1, t));
    const cx = x1 + t * dx;
    const cy = y1 + t * dy;
    const ox = px - cx;
    const oy = py - cy;
    const d2 = ox * ox + oy * oy;
    if (d2 < radius * radius && d2 > 1e-9) {
      const d = Math.sqrt(d2);
      px = cx + (ox / d) * radius;
      py = cy + (oy / d) * radius;
    }
  }
  return [px, py];
}

function burst(x, y, color, count, speed) {
  for (let i = 0; i < count; i++) {
    const angle = Math.random() * Math.PI * 2;
    const v = (0.3 + Math.random() * 0.7) * speed;
    level.particles.push({
      x, y, vx: Math.cos(angle) * v, vy: Math.sin(angle) * v,
      life: 0.7 + Math.random() * 0.7, age: 0, color,
      size: 0.03 + Math.random() * 0.05,
    });
  }
}

// ---------------------------------------------------------------- update
function update(dt) {
  game.time += dt;
  if (game.screen !== 'play' || !level) return;
  level.time += dt;
  const p = level.player;
  const input = inputVector();
  const speed = 3.1; // cells per second
  p.vx += (input.x * speed - p.vx) * Math.min(1, dt * 10);
  p.vy += (input.y * speed - p.vy) * Math.min(1, dt * 10);
  const segs = wallSegments();
  let nx = p.x + p.vx * dt;
  let ny = p.y + p.vy * dt;
  [nx, ny] = collide(nx, ny, 0.3, segs);
  [nx, ny] = collide(nx, ny, 0.3, segs);
  const moved = Math.hypot(nx - p.x, ny - p.y);
  p.x = Math.max(0.3, Math.min(level.maze.cols - 0.3, nx));
  p.y = Math.max(0.3, Math.min(level.maze.rows - 0.3, ny));
  if (Math.abs(p.vx) > 0.2) p.face = Math.sign(p.vx);
  if (moved > 0.001) {
    p.stepCycle += moved * 2.4;
    if (game.time > level.stepSoundAt) {
      sfx.step();
      level.stepSoundAt = game.time + 0.34;
    }
  }
  const cellX = Math.floor(p.x);
  const cellY = Math.floor(p.y);
  const cellKey = `${cellX},${cellY}`;
  if (cellKey !== level.lastCell) {
    level.lastCell = cellKey;
    level.steps++;
    if (!level.wardens.some((w) => Math.hypot(w.x - p.x, w.y - p.y) < 1.6)) {
      level.safeCell = { x: cellX, y: cellY };
    }
  }
  // The map fills in around the keeper, wider while an echo rings.
  const reveal = game.time < level.echoUntil ? 6 : Math.max(1.6, level.lantern);
  for (let y = 0; y < level.maze.rows; y++) {
    for (let x = 0; x < level.maze.cols; x++) {
      if (Math.hypot(x + 0.5 - p.x, y + 0.5 - p.y) <= reveal) {
        level.explored[y * level.maze.cols + x] = 1;
      }
    }
  }
  // Lantern drain: the heart of the game.
  level.lantern -= level.spec.drain * dt;
  if (level.lantern <= LANTERN_MIN) {
    level.lantern = LANTERN_MIN;
    loseHeart('Your lantern went out in the dark.');
    if (game.screen !== 'play') return;
    level.lantern = 1.6;
  }
  // Pickups.
  for (const shard of level.shards) {
    if (!shard.taken && Math.hypot(shard.x + 0.5 - p.x, shard.y + 0.5 - p.y) < 0.55) {
      shard.taken = true;
      level.shardsFound++;
      sfx.shard();
      burst(shard.x + 0.5, shard.y + 0.5, '#ffe9a8', 30, 2.2);
      if (level.shardsFound >= 3) {
        level.gateOpen = true;
        sfx.gate();
        announce('The moon gate is open! Follow the gold glow on your map.');
      } else {
        announce(`Moon shard ${level.shardsFound} of 3.`);
      }
    }
  }
  for (const oil of level.oils) {
    if (!oil.taken && Math.hypot(oil.x + 0.5 - p.x, oil.y + 0.5 - p.y) < 0.5) {
      oil.taken = true;
      level.lantern = Math.min(LANTERN_MAX, level.lantern + 0.85);
      sfx.oil();
      burst(oil.x + 0.5, oil.y + 0.5, '#ffd166', 18, 1.6);
      announce('Firefly oil — lantern refilled.');
    }
  }
  // Wardens patrol toward the keeper when close, wander when far.
  for (const warden of level.wardens) {
    if (game.time >= warden.stepAt) {
      const wx = Math.floor(warden.x);
      const wy = Math.floor(warden.y);
      const near = Math.hypot(warden.x - p.x, warden.y - p.y) < 5.5;
      let path = [];
      if (near) path = bfsPath(level.maze, wx, wy, cellX, cellY);
      if (path.length < 2) {
        const tx = Math.floor(Math.random() * level.maze.cols);
        const ty = Math.floor(Math.random() * level.maze.rows);
        path = bfsPath(level.maze, wx, wy, tx, ty);
      }
      warden.path = path.slice(1, 4);
      warden.stepAt = game.time + 0.55;
    }
    if (warden.path.length > 0) {
      const [tx, ty] = warden.path[0];
      const gx = tx + 0.5;
      const gy = ty + 0.5;
      const dx = gx - warden.x;
      const dy = gy - warden.y;
      const d = Math.hypot(dx, dy);
      const wSpeed = 1.55;
      if (d < 0.05) warden.path.shift();
      else {
        warden.x += (dx / d) * Math.min(d, wSpeed * dt);
        warden.y += (dy / d) * Math.min(d, wSpeed * dt);
      }
    }
    if (game.time > level.invincibleUntil &&
        Math.hypot(warden.x - p.x, warden.y - p.y) < 0.55) {
      loseHeart('A swamp warden caught you!');
      if (game.screen !== 'play') return;
      p.x = level.safeCell.x + 0.5;
      p.y = level.safeCell.y + 0.5;
      level.lantern = Math.max(1.2, level.lantern - 0.4);
    }
  }
  // Tide gate warning hiss.
  for (const tide of level.tides) {
    const phase = tidePhase(tide);
    if (phase > 0.36 && phase < 0.42 && !tide.warned) {
      tide.warned = true;
      if (Math.hypot(tide.x - p.x, tide.y - p.y) < 4) sfx.tide();
    }
    if (phase < 0.1) tide.warned = false;
  }
  // Particles and fireflies drift on.
  for (const particle of level.particles) {
    particle.age += dt;
    particle.x += particle.vx * dt;
    particle.y += particle.vy * dt;
    particle.vx *= 0.92;
    particle.vy *= 0.92;
  }
  level.particles = level.particles.filter((pt) => pt.age < pt.life);
  // Reaching the gate.
  if (level.gateOpen &&
      Math.hypot(level.gate.x + 0.5 - p.x, level.gate.y + 0.5 - p.y) < 0.55) {
    clearLevel();
  }
  game.shake = Math.max(0, game.shake - dt * 2.2);
}

function loseHeart(reason) {
  level.hearts--;
  level.heartsLost++;
  level.invincibleUntil = game.time + 1.6;
  game.shake = 1;
  sfx.hurt();
  burst(level.player.x, level.player.y, '#ff7b7b', 24, 2.4);
  if (level.hearts <= 0) {
    game.screen = 'gameover';
    sfx.lose();
    announce(reason);
  } else {
    announce(`${reason} ${level.hearts} ${level.hearts === 1 ? 'heart' : 'hearts'} left.`);
  }
}

function levelScore() {
  const timeBonus = Math.max(0, Math.round((level.spec.par - level.time) * 10));
  return 1000 + level.shardsFound * 150 +
    Math.round(level.lantern * 100) + timeBonus -
    level.heartsLost * 100 - level.echoes * 15;
}

function clearLevel() {
  const gained = levelScore();
  game.score += gained;
  game.totalTime += level.time;
  game.totalSteps += level.steps;
  sfx.win();
  burst(level.gate.x + 0.5, level.gate.y + 0.5, '#ffe9a8', 60, 3.4);
  if (game.levelIndex >= LEVELS.length - 1) {
    game.screen = 'win';
    if (game.score > game.best) {
      game.best = game.score;
      localStorage.setItem('firefly-hollow-best', String(game.best));
    }
    announce('You escaped the Sunken Maze!');
  } else {
    game.screen = 'levelclear';
    announce(`${level.spec.name} cleared! +${gained} points.`);
  }
}

function nextLevel() {
  game.levelIndex++;
  level = buildLevel(game.levelIndex);
  game.screen = 'play';
  announce(`Level ${game.levelIndex + 1} — ${LEVELS[game.levelIndex].name}.`);
}

// ---------------------------------------------------------------- render
function viewTransform() {
  const hudH = 64;
  const sideW = Math.min(300, Math.max(190, W * 0.24));
  const availW = W - sideW - 24;
  const availH = H - hudH - 20;
  const cols = level ? level.maze.cols : 11;
  const rows = level ? level.maze.rows : 11;
  const cell = Math.max(14, Math.min(availW / cols, availH / rows));
  return {
    cell,
    ox: 14 + (availW - cell * cols) / 2,
    oy: hudH + 8 + (availH - cell * rows) / 2,
    sideX: W - sideW - 10,
    sideW,
    hudH,
  };
}

function fmtTime(seconds) {
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60);
  return `${m}:${String(s).padStart(2, '0')}`;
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

function draw() {
  ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
  const bg = ctx.createLinearGradient(0, 0, 0, H);
  bg.addColorStop(0, '#0a1f18');
  bg.addColorStop(1, '#04100b');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, W, H);
  if (!level) level = buildLevel(0);
  const view = viewTransform();
  const shakeX = game.shake > 0 ? (Math.random() - 0.5) * 10 * game.shake : 0;
  const shakeY = game.shake > 0 ? (Math.random() - 0.5) * 10 * game.shake : 0;
  ctx.save();
  ctx.translate(shakeX, shakeY);
  drawMaze(view);
  drawEntities(view);
  drawDarkness(view);
  ctx.restore();
  drawHud(view);
  drawSidePanel(view);
  if (game.screen === 'title') drawTitle();
  else if (game.screen === 'paused') drawOverlay('Paused', 'P or tap to keep walking · R restart · M sound');
  else if (game.screen === 'levelclear') drawLevelClear();
  else if (game.screen === 'gameover') drawEnd(false);
  else if (game.screen === 'win') drawEnd(true);
  if (game.message && game.time < game.messageUntil && game.screen === 'play') {
    ctx.font = '600 19px Georgia, serif';
    ctx.textAlign = 'center';
    const w = ctx.measureText(game.message).width + 36;
    ctx.fillStyle = 'rgba(4, 18, 13, 0.82)';
    roundRect(W / 2 - w / 2, H - 58, w, 38, 19);
    ctx.fill();
    ctx.strokeStyle = 'rgba(255, 217, 130, 0.5)';
    ctx.stroke();
    ctx.fillStyle = '#ffe9b8';
    ctx.fillText(game.message, W / 2, H - 33);
  }
}

function cellXY(view, x, y) {
  return [view.ox + x * view.cell, view.oy + y * view.cell];
}

function drawMaze(view) {
  const { maze } = level;
  const { cell } = view;
  // Swamp floor: mossy tiles with per-cell variation and puddle glints.
  for (let y = 0; y < maze.rows; y++) {
    for (let x = 0; x < maze.cols; x++) {
      const [px, py] = cellXY(view, x, y);
      const v = level.decor[y * maze.cols + x];
      const base = 18 + Math.floor(v * 14);
      ctx.fillStyle = `rgb(${base - 4}, ${base + 22}, ${base + 8})`;
      ctx.fillRect(px, py, cell + 1, cell + 1);
      if (v > 0.72) {
        ctx.fillStyle = 'rgba(120, 200, 220, 0.13)';
        ctx.beginPath();
        ctx.ellipse(px + cell * (0.3 + v * 0.4), py + cell * 0.65,
          cell * 0.26, cell * 0.11, 0, 0, Math.PI * 2);
        ctx.fill();
      }
      if (v < 0.16) { // reeds
        ctx.strokeStyle = 'rgba(90, 170, 110, 0.55)';
        ctx.lineWidth = 1.6;
        for (let i = 0; i < 3; i++) {
          const rx = px + cell * (0.25 + i * 0.22);
          ctx.beginPath();
          ctx.moveTo(rx, py + cell * 0.92);
          ctx.quadraticCurveTo(rx + 3, py + cell * 0.55, rx + (i - 1) * 5, py + cell * 0.3);
          ctx.stroke();
        }
      }
    }
  }
  // Start and gate pads.
  const [sx, sy] = cellXY(view, level.start.x, level.start.y);
  ctx.fillStyle = 'rgba(160, 230, 190, 0.25)';
  roundRect(sx + 4, sy + 4, cell - 8, cell - 8, 8);
  ctx.fill();
  drawGate(view);
  // Mangrove walls: thick dark trunks with a lit rim.
  ctx.lineCap = 'round';
  const segs = wallSegments();
  for (const pass of [0, 1]) {
    ctx.strokeStyle = pass === 0 ? '#12291d' : '#2e5c3e';
    ctx.lineWidth = pass === 0 ? Math.max(7, cell * 0.24) : Math.max(3, cell * 0.1);
    ctx.beginPath();
    for (const [x1, y1, x2, y2] of segs) {
      ctx.moveTo(view.ox + x1 * cell, view.oy + y1 * cell);
      ctx.lineTo(view.ox + x2 * cell, view.oy + y2 * cell);
    }
    ctx.stroke();
  }
  // Tide gates drawn as water doors over their passage.
  for (const tide of level.tides) {
    const phase = tidePhase(tide);
    const closed = tideClosed(tide);
    const warning = phase > 0.34 && phase <= 0.42;
    const gx = tide.horizontal ? tide.x + 1 : tide.x + 0.5;
    const gy = tide.horizontal ? tide.y + 0.5 : tide.y + 1;
    const [px, py] = cellXY(view, gx, gy);
    ctx.save();
    ctx.translate(px, py);
    if (!tide.horizontal) ctx.rotate(Math.PI / 2);
    const w = cell * 0.16;
    const h = cell * (closed ? 0.98 : warning ? 0.55 : 0.18);
    const grad = ctx.createLinearGradient(0, -h / 2, 0, h / 2);
    grad.addColorStop(0, warning ? '#ffd166' : '#3fa7c4');
    grad.addColorStop(1, '#14586e');
    ctx.fillStyle = grad;
    roundRect(-w / 2, -h / 2, w, h, w / 2);
    ctx.fill();
    ctx.strokeStyle = 'rgba(220, 250, 255, 0.75)';
    ctx.lineWidth = 1.4;
    for (let i = -1; i <= 1; i++) {
      ctx.beginPath();
      ctx.arc(0, i * h * 0.28, w * 0.32, 0.2, Math.PI - 0.2);
      ctx.stroke();
    }
    ctx.restore();
  }
}

function drawGate(view) {
  const { cell } = view;
  const [px, py] = cellXY(view, level.gate.x, level.gate.y);
  const cx = px + cell / 2;
  const cy = py + cell / 2;
  const pulse = 0.5 + 0.5 * Math.sin(game.time * 2.4);
  if (level.gateOpen) {
    const glow = ctx.createRadialGradient(cx, cy, 2, cx, cy, cell * 1.5);
    glow.addColorStop(0, `rgba(255, 225, 150, ${0.55 + pulse * 0.25})`);
    glow.addColorStop(1, 'rgba(255, 225, 150, 0)');
    ctx.fillStyle = glow;
    ctx.fillRect(cx - cell * 1.5, cy - cell * 1.5, cell * 3, cell * 3);
  }
  // Stone arch.
  ctx.strokeStyle = level.gateOpen ? '#ffe1a0' : '#7d8b7a';
  ctx.lineWidth = Math.max(4, cell * 0.13);
  ctx.beginPath();
  ctx.arc(cx, cy + cell * 0.32, cell * 0.34, Math.PI, 0);
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(cx - cell * 0.34, cy + cell * 0.32);
  ctx.lineTo(cx - cell * 0.34, cy + cell * 0.44);
  ctx.moveTo(cx + cell * 0.34, cy + cell * 0.32);
  ctx.lineTo(cx + cell * 0.34, cy + cell * 0.44);
  ctx.stroke();
  // Crescent moon in the arch; chains while locked.
  ctx.fillStyle = level.gateOpen ? '#fff3c4' : '#aebfae';
  ctx.beginPath();
  ctx.arc(cx, cy - cell * 0.05, cell * 0.16, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#0d2419';
  ctx.beginPath();
  ctx.arc(cx + cell * 0.07, cy - cell * 0.1, cell * 0.13, 0, Math.PI * 2);
  ctx.fill();
  if (!level.gateOpen) {
    ctx.strokeStyle = 'rgba(190, 200, 190, 0.8)';
    ctx.lineWidth = 2;
    for (const off of [-0.14, 0, 0.14]) {
      ctx.beginPath();
      ctx.moveTo(cx + cell * off - cell * 0.1, cy + cell * 0.02);
      ctx.lineTo(cx + cell * off + cell * 0.1, cy + cell * 0.34);
      ctx.stroke();
    }
  }
}

function drawEntities(view) {
  const { cell } = view;
  // Moon shards: floating crescents.
  for (const shard of level.shards) {
    if (shard.taken) continue;
    const [px, py] = cellXY(view, shard.x + 0.5, shard.y + 0.5);
    const bob = Math.sin(game.time * 2.6 + shard.phase) * cell * 0.06;
    const glow = ctx.createRadialGradient(px, py + bob, 1, px, py + bob, cell * 0.75);
    glow.addColorStop(0, 'rgba(255, 240, 190, 0.8)');
    glow.addColorStop(1, 'rgba(255, 240, 190, 0)');
    ctx.fillStyle = glow;
    ctx.fillRect(px - cell * 0.75, py + bob - cell * 0.75, cell * 1.5, cell * 1.5);
    ctx.fillStyle = '#fff6d8';
    ctx.beginPath();
    ctx.arc(px, py + bob, cell * 0.2, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#14301f';
    ctx.beginPath();
    ctx.arc(px + cell * 0.09, py + bob - cell * 0.05, cell * 0.16, 0, Math.PI * 2);
    ctx.fill();
  }
  // Firefly oil flasks.
  for (const oil of level.oils) {
    if (oil.taken) continue;
    const [px, py] = cellXY(view, oil.x + 0.5, oil.y + 0.5);
    const bob = Math.sin(game.time * 3 + oil.phase) * cell * 0.04;
    ctx.fillStyle = 'rgba(255, 190, 80, 0.28)';
    ctx.beginPath();
    ctx.arc(px, py + bob, cell * 0.34, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#8a5a2b';
    roundRect(px - cell * 0.07, py + bob - cell * 0.26, cell * 0.14, cell * 0.12, 3);
    ctx.fill();
    const grad = ctx.createLinearGradient(px, py + bob - cell * 0.16, px, py + bob + cell * 0.24);
    grad.addColorStop(0, '#ffe29a');
    grad.addColorStop(1, '#e08a1e');
    ctx.fillStyle = grad;
    roundRect(px - cell * 0.15, py + bob - cell * 0.16, cell * 0.3, cell * 0.42, cell * 0.12);
    ctx.fill();
    ctx.fillStyle = 'rgba(255,255,255,0.75)';
    ctx.beginPath();
    ctx.arc(px - cell * 0.05, py + bob, cell * 0.045, 0, Math.PI * 2);
    ctx.fill();
  }
  // Wardens: tall reed spirits with ember eyes.
  for (const warden of level.wardens) {
    const [px, py] = cellXY(view, warden.x, warden.y);
    const sway = Math.sin(game.time * 2 + warden.phase) * cell * 0.05;
    const grad = ctx.createLinearGradient(px, py - cell * 0.55, px, py + cell * 0.45);
    grad.addColorStop(0, 'rgba(38, 70, 52, 0.95)');
    grad.addColorStop(1, 'rgba(10, 26, 18, 0.25)');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.moveTo(px + sway, py - cell * 0.58);
    ctx.quadraticCurveTo(px + cell * 0.34, py - cell * 0.2, px + cell * 0.26, py + cell * 0.42);
    ctx.quadraticCurveTo(px + cell * 0.1, py + cell * 0.28, px, py + cell * 0.46);
    ctx.quadraticCurveTo(px - cell * 0.1, py + cell * 0.28, px - cell * 0.26, py + cell * 0.42);
    ctx.quadraticCurveTo(px - cell * 0.34, py - cell * 0.2, px + sway, py - cell * 0.58);
    ctx.fill();
    const eyeGlow = 0.65 + 0.35 * Math.sin(game.time * 4 + warden.phase);
    ctx.fillStyle = `rgba(255, 120, 60, ${eyeGlow})`;
    for (const off of [-0.11, 0.11]) {
      ctx.beginPath();
      ctx.arc(px + sway + cell * off, py - cell * 0.3, cell * 0.055, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  drawKeeper(view);
  // Particles.
  for (const pt of level.particles) {
    const [px, py] = cellXY(view, pt.x, pt.y);
    ctx.globalAlpha = Math.max(0, 1 - pt.age / pt.life);
    ctx.fillStyle = pt.color;
    ctx.beginPath();
    ctx.arc(px, py, pt.size * cell, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.globalAlpha = 1;
  // Ambient fireflies.
  for (const fly of level.fireflies) {
    const fx = fly.x + Math.sin(game.time * fly.speed + fly.phase) * 0.6;
    const fy = fly.y + Math.cos(game.time * fly.speed * 0.8 + fly.phase * 1.7) * 0.6;
    const [px, py] = cellXY(view, fx, fy);
    const twinkle = Math.max(0, Math.sin(game.time * 1.8 + fly.phase * 3));
    ctx.fillStyle = `rgba(255, 236, 150, ${0.12 + twinkle * 0.5})`;
    ctx.beginPath();
    ctx.arc(px, py, 2.2, 0, Math.PI * 2);
    ctx.fill();
  }
}

function drawKeeper(view) {
  const { cell } = view;
  const p = level.player;
  const [px, py] = cellXY(view, p.x, p.y);
  const bob = Math.abs(Math.sin(p.stepCycle * Math.PI)) * cell * 0.05;
  const invincible = game.time < level.invincibleUntil &&
    Math.floor(game.time * 10) % 2 === 0;
  ctx.save();
  ctx.globalAlpha = invincible ? 0.45 : 1;
  // Cloak.
  const grad = ctx.createLinearGradient(px, py - cell * 0.5, px, py + cell * 0.42);
  grad.addColorStop(0, '#2f7d5c');
  grad.addColorStop(1, '#17452f');
  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.moveTo(px, py - cell * 0.52 - bob);
  ctx.quadraticCurveTo(px + cell * 0.3, py - cell * 0.1, px + cell * 0.24, py + cell * 0.4);
  ctx.quadraticCurveTo(px, py + cell * 0.3, px - cell * 0.24, py + cell * 0.4);
  ctx.quadraticCurveTo(px - cell * 0.3, py - cell * 0.1, px, py - cell * 0.52 - bob);
  ctx.fill();
  // Hood and face.
  ctx.fillStyle = '#1d5c3f';
  ctx.beginPath();
  ctx.arc(px, py - cell * 0.34 - bob, cell * 0.21, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#f2c99a';
  ctx.beginPath();
  ctx.arc(px + p.face * cell * 0.03, py - cell * 0.3 - bob, cell * 0.13, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#20301f';
  for (const off of [-0.05, 0.05]) {
    ctx.beginPath();
    ctx.arc(px + p.face * cell * 0.03 + cell * off, py - cell * 0.31 - bob, cell * 0.02, 0, Math.PI * 2);
    ctx.fill();
  }
  // The lantern, held out front.
  const lx = px + p.face * cell * 0.34;
  const ly = py + cell * 0.02 - bob;
  const flicker = 0.85 + 0.15 * Math.sin(game.time * 11) * Math.sin(game.time * 5.3);
  const glow = ctx.createRadialGradient(lx, ly, 1, lx, ly, cell * 0.85);
  glow.addColorStop(0, `rgba(255, 214, 120, ${0.75 * flicker})`);
  glow.addColorStop(1, 'rgba(255, 214, 120, 0)');
  ctx.fillStyle = glow;
  ctx.fillRect(lx - cell * 0.85, ly - cell * 0.85, cell * 1.7, cell * 1.7);
  ctx.strokeStyle = '#3a2c18';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(px + p.face * cell * 0.16, py - cell * 0.08 - bob);
  ctx.lineTo(lx, ly - cell * 0.16);
  ctx.stroke();
  ctx.fillStyle = '#ffdf94';
  roundRect(lx - cell * 0.1, ly - cell * 0.14, cell * 0.2, cell * 0.28, 4);
  ctx.fill();
  ctx.strokeStyle = '#5a421f';
  ctx.strokeRect(lx - cell * 0.1, ly - cell * 0.14, cell * 0.2, cell * 0.28);
  ctx.restore();
}

// Darkness with a lantern hole; an echo pulse widens the revealed ring.
function drawDarkness(view) {
  if (game.screen !== 'play' && game.screen !== 'paused') return;
  const { cell } = view;
  const [px, py] = cellXY(view, level.player.x, level.player.y);
  const echoing = game.time < level.echoUntil;
  const radius = (echoing ? 6.2 : level.lantern) * cell;
  const dark = ctx.createRadialGradient(px, py, radius * 0.35, px, py, radius);
  dark.addColorStop(0, 'rgba(2, 8, 6, 0)');
  dark.addColorStop(0.72, echoing ? 'rgba(2, 10, 14, 0.34)' : 'rgba(2, 8, 6, 0.42)');
  dark.addColorStop(1, 'rgba(1, 5, 4, 0.94)');
  ctx.fillStyle = dark;
  const mazeW = level.maze.cols * cell;
  const mazeH = level.maze.rows * cell;
  ctx.fillRect(view.ox - 6, view.oy - 6, mazeW + 12, mazeH + 12);
  if (echoing) {
    const progress = 1 - (level.echoUntil - game.time) / 1.4;
    ctx.strokeStyle = `rgba(159, 232, 255, ${0.65 * (1 - progress)})`;
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.arc(px, py, radius * progress, 0, Math.PI * 2);
    ctx.stroke();
    // The nearest shard answers the echo with a blink.
    const next = level.shards.find((s) => !s.taken);
    const target = next || level.gate;
    const [tx, ty] = cellXY(view, target.x + 0.5, target.y + 0.5);
    ctx.fillStyle = 'rgba(255, 240, 190, 0.95)';
    ctx.beginPath();
    ctx.arc(tx, ty, 6 + 3 * Math.sin(game.time * 10), 0, Math.PI * 2);
    ctx.fill();
  }
}

function drawHud(view) {
  ctx.fillStyle = 'rgba(5, 20, 14, 0.92)';
  ctx.fillRect(0, 0, W, view.hudH);
  ctx.strokeStyle = 'rgba(255, 217, 130, 0.28)';
  ctx.beginPath();
  ctx.moveTo(0, view.hudH);
  ctx.lineTo(W, view.hudH);
  ctx.stroke();
  ctx.textAlign = 'left';
  ctx.fillStyle = '#ffe9b8';
  ctx.font = '700 21px Georgia, serif';
  ctx.fillText('Firefly Hollow', 16, 28);
  ctx.font = '13px Georgia, serif';
  ctx.fillStyle = '#a8c8ae';
  ctx.fillText(level ? `Level ${game.levelIndex + 1} · ${level.spec.name}` : '', 16, 50);
  // Hearts, shards, lantern meter, clock, steps, score.
  let x = 250;
  ctx.font = '20px Georgia, serif';
  for (let i = 0; i < 3; i++) {
    ctx.fillStyle = level && i < level.hearts ? '#ff8f8f' : 'rgba(255,143,143,0.22)';
    ctx.fillText('♥', x + i * 24, 30);
  }
  x += 92;
  for (let i = 0; i < 3; i++) {
    ctx.fillStyle = level && i < level.shardsFound ? '#fff3c4' : 'rgba(255,243,196,0.25)';
    ctx.beginPath();
    ctx.arc(x + i * 26 + 8, 22, 8, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#0a2016';
    ctx.beginPath();
    ctx.arc(x + i * 26 + 12, 19, 6.5, 0, Math.PI * 2);
    ctx.fill();
  }
  x += 104;
  ctx.fillStyle = '#a8c8ae';
  ctx.font = '12px Georgia, serif';
  ctx.fillText('LANTERN', x, 16);
  const meterW = 150;
  ctx.fillStyle = 'rgba(255,255,255,0.12)';
  roundRect(x, 22, meterW, 13, 6);
  ctx.fill();
  const frac = level ? Math.max(0, (level.lantern - LANTERN_MIN) / (LANTERN_MAX - LANTERN_MIN)) : 1;
  const meterGrad = ctx.createLinearGradient(x, 0, x + meterW, 0);
  meterGrad.addColorStop(0, frac < 0.25 ? '#ff7b5c' : '#ffb84d');
  meterGrad.addColorStop(1, '#ffe9a8');
  ctx.fillStyle = meterGrad;
  if (frac > 0.01) {
    roundRect(x, 22, meterW * frac, 13, 6);
    ctx.fill();
  }
  x += meterW + 26;
  ctx.fillStyle = '#ffe9b8';
  ctx.font = '700 20px Georgia, serif';
  ctx.fillText(level ? fmtTime(level.time) : '0:00', x, 30);
  ctx.font = '12px Georgia, serif';
  ctx.fillStyle = '#a8c8ae';
  ctx.fillText(level ? `par ${fmtTime(level.spec.par)} · ${level.steps} steps` : '', x, 50);
  x += 150;
  ctx.fillStyle = '#ffe9b8';
  ctx.font = '700 20px Georgia, serif';
  ctx.fillText(`Score ${game.score}`, x, 30);
  ctx.font = '12px Georgia, serif';
  ctx.fillStyle = '#a8c8ae';
  ctx.fillText(game.best > 0 ? `best ${game.best}` : 'echo: Space', x, 50);
  ctx.textAlign = 'right';
  ctx.font = '13px Georgia, serif';
  ctx.fillStyle = '#a8c8ae';
  ctx.fillText(isMuted() ? 'M sound off' : 'M sound on', W - 16, 26);
  ctx.fillText('P pause · R restart', W - 16, 46);
}

function drawSidePanel(view) {
  const x = view.sideX;
  const w = view.sideW;
  const top = view.hudH + 12;
  ctx.fillStyle = 'rgba(6, 24, 17, 0.88)';
  roundRect(x, top, w, H - top - 14, 14);
  ctx.fill();
  ctx.strokeStyle = 'rgba(255, 217, 130, 0.3)';
  ctx.stroke();
  ctx.textAlign = 'left';
  ctx.fillStyle = '#ffe9b8';
  ctx.font = '700 16px Georgia, serif';
  ctx.fillText('Swamp map', x + 16, top + 28);
  ctx.font = '12px Georgia, serif';
  ctx.fillStyle = '#a8c8ae';
  ctx.fillText('fills in as you walk', x + 16, top + 46);
  const mapSize = Math.min(w - 28, 238);
  drawMinimap(x + (w - mapSize) / 2, top + 58, mapSize);
  const legendY = top + 58 + mapSize + 26;
  ctx.font = '13.5px Georgia, serif';
  const rows = [
    ['#fff3c4', 'moon shard — collect 3'],
    ['#ffb84d', 'firefly oil — refills lantern'],
    ['#ff9a5c', 'swamp warden — do not touch'],
    ['#3fa7c4', 'tide gate — opens & closes'],
    ['#ffe1a0', 'moon gate — the way out'],
  ];
  rows.forEach(([color, label], i) => {
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(x + 24, legendY + i * 24 - 4, 6, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#d7e8d2';
    ctx.fillText(label, x + 40, legendY + i * 24);
  });
  const helpY = legendY + rows.length * 24 + 22;
  ctx.fillStyle = '#ffe9b8';
  ctx.font = '700 14px Georgia, serif';
  ctx.fillText('How to play', x + 16, helpY);
  ctx.font = '13px Georgia, serif';
  ctx.fillStyle = '#c4dcc6';
  const help = [
    'WASD / arrows / drag — walk',
    'Space / tap keeper — echo pulse',
    'Echo reveals the maze and blinks',
    'the next shard, but costs light.',
    'Your lantern always shrinks.',
    'Reach the gate before it dies.',
  ];
  help.forEach((line, i) => ctx.fillText(line, x + 16, helpY + 22 + i * 19));
}

function drawMinimap(x, y, size) {
  const { maze } = level;
  const cell = size / Math.max(maze.cols, maze.rows);
  const ox = x + (size - cell * maze.cols) / 2;
  const oy = y + (size - cell * maze.rows) / 2;
  ctx.fillStyle = '#07170f';
  roundRect(x, y, size, size, 10);
  ctx.fill();
  for (let cy = 0; cy < maze.rows; cy++) {
    for (let cx = 0; cx < maze.cols; cx++) {
      if (!level.explored[cy * maze.cols + cx]) continue;
      ctx.fillStyle = '#1d4630';
      ctx.fillRect(ox + cx * cell, oy + cy * cell, cell + 0.5, cell + 0.5);
    }
  }
  ctx.strokeStyle = 'rgba(120, 200, 150, 0.75)';
  ctx.lineWidth = 1.4;
  ctx.beginPath();
  for (let cy = 0; cy < maze.rows; cy++) {
    for (let cx = 0; cx < maze.cols; cx++) {
      if (!level.explored[cy * maze.cols + cx]) continue;
      const walls = maze.cells[cy * maze.cols + cx];
      const px = ox + cx * cell;
      const py = oy + cy * cell;
      if (walls & WALL_N) { ctx.moveTo(px, py); ctx.lineTo(px + cell, py); }
      if (walls & WALL_W) { ctx.moveTo(px, py); ctx.lineTo(px, py + cell); }
      if (walls & WALL_E) { ctx.moveTo(px + cell, py); ctx.lineTo(px + cell, py + cell); }
      if (walls & WALL_S) { ctx.moveTo(px, py + cell); ctx.lineTo(px + cell, py + cell); }
    }
  }
  ctx.stroke();
  const dot = (cx, cy, color, r) => {
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(ox + (cx + 0.5) * cell, oy + (cy + 0.5) * cell, r, 0, Math.PI * 2);
    ctx.fill();
  };
  // The gate always glows faintly on the map: the way out is worth finding.
  const pulse = 3 + Math.sin(game.time * 3) * 1.2;
  dot(level.gate.x, level.gate.y, level.gateOpen ? '#ffe9a8' : 'rgba(255,225,160,0.55)', pulse + 2);
  for (const shard of level.shards) {
    if (!shard.taken && level.explored[shard.y * maze.cols + shard.x]) {
      dot(shard.x, shard.y, '#fff3c4', 3.2);
    }
  }
  for (const oil of level.oils) {
    if (!oil.taken && level.explored[oil.y * maze.cols + oil.x]) {
      dot(oil.x, oil.y, '#ffb84d', 2.6);
    }
  }
  for (const warden of level.wardens) {
    if (level.explored[Math.floor(warden.y) * maze.cols + Math.floor(warden.x)]) {
      dot(Math.floor(warden.x), Math.floor(warden.y), '#ff9a5c', 3.4);
    }
  }
  dot(Math.floor(level.player.x), Math.floor(level.player.y), '#ffffff', 3.8);
  ctx.strokeStyle = 'rgba(255,255,255,0.8)';
  ctx.beginPath();
  ctx.arc(ox + level.player.x * cell, oy + level.player.y * cell, 6.5, 0, Math.PI * 2);
  ctx.stroke();
}

function drawOverlay(title, sub) {
  ctx.fillStyle = 'rgba(3, 12, 8, 0.72)';
  ctx.fillRect(0, 0, W, H);
  ctx.textAlign = 'center';
  ctx.fillStyle = '#ffe9b8';
  ctx.font = '700 54px Georgia, serif';
  ctx.fillText(title, W / 2, H / 2 - 10);
  ctx.font = '18px Georgia, serif';
  ctx.fillStyle = '#c4dcc6';
  ctx.fillText(sub, W / 2, H / 2 + 34);
}

function drawTitle() {
  ctx.fillStyle = 'rgba(3, 12, 8, 0.55)';
  ctx.fillRect(0, 0, W, H);
  ctx.textAlign = 'center';
  // Big crescent over the title.
  const cx = W / 2;
  const cy = H * 0.24;
  const glow = ctx.createRadialGradient(cx, cy, 4, cx, cy, 150);
  glow.addColorStop(0, 'rgba(255, 240, 190, 0.5)');
  glow.addColorStop(1, 'rgba(255, 240, 190, 0)');
  ctx.fillStyle = glow;
  ctx.fillRect(cx - 150, cy - 150, 300, 300);
  ctx.fillStyle = '#fff6d8';
  ctx.beginPath();
  ctx.arc(cx, cy, 46, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#0a1f16';
  ctx.beginPath();
  ctx.arc(cx + 20, cy - 12, 38, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#ffe9b8';
  ctx.font = '700 64px Georgia, serif';
  ctx.fillText('Firefly Hollow', cx, H * 0.44);
  ctx.font = 'italic 24px Georgia, serif';
  ctx.fillStyle = '#a8d8b8';
  ctx.fillText('— the sunken maze —', cx, H * 0.44 + 40);
  ctx.font = '18px Georgia, serif';
  ctx.fillStyle = '#e6f2df';
  const lines = [
    'Your lantern is shrinking. Gather 3 moon shards in each maze,',
    'sip firefly oil, dodge the wardens, and slip through the moon gate.',
    '',
    'WASD / arrows / drag to walk · Space for an echo pulse',
    'Five mazes · every run timed, counted and scored',
  ];
  lines.forEach((line, i) => ctx.fillText(line, cx, H * 0.56 + i * 27));
  const blink = 0.65 + 0.35 * Math.sin(game.time * 3.2);
  ctx.fillStyle = `rgba(255, 233, 184, ${blink})`;
  ctx.font = '700 22px Georgia, serif';
  ctx.fillText('Press Enter or tap to light the lantern', cx, H * 0.56 + lines.length * 27 + 44);
  if (game.best > 0) {
    ctx.font = '15px Georgia, serif';
    ctx.fillStyle = '#a8c8ae';
    ctx.fillText(`Best score so far: ${game.best}`, cx, H - 36);
  }
}

function rankFor(score) {
  if (score >= 6500) return 'S — Keeper of the Hollow';
  if (score >= 5500) return 'A — Lantern Master';
  if (score >= 4500) return 'B — Swamp Walker';
  return 'C — Firefly Friend';
}

function drawLevelClear() {
  ctx.fillStyle = 'rgba(3, 12, 8, 0.68)';
  ctx.fillRect(0, 0, W, H);
  ctx.textAlign = 'center';
  ctx.fillStyle = '#ffe9b8';
  ctx.font = '700 48px Georgia, serif';
  ctx.fillText(`${level.spec.name} cleared!`, W / 2, H * 0.34);
  ctx.font = '20px Georgia, serif';
  ctx.fillStyle = '#e6f2df';
  const rows = [
    `Time ${fmtTime(level.time)} (par ${fmtTime(level.spec.par)}) · ${level.steps} steps · ${level.echoes} echoes`,
    `Lantern left ${level.lantern.toFixed(1)} · hearts ${level.hearts} of 3`,
    `Level score ${levelScore()} · total ${game.score}`,
  ];
  rows.forEach((row, i) => ctx.fillText(row, W / 2, H * 0.34 + 52 + i * 32));
  ctx.font = '700 21px Georgia, serif';
  ctx.fillStyle = '#ffe9b8';
  ctx.fillText(`Enter for level ${game.levelIndex + 2} — ${LEVELS[game.levelIndex + 1].name}`, W / 2, H * 0.34 + 52 + rows.length * 32 + 30);
}

function drawEnd(won) {
  ctx.fillStyle = won ? 'rgba(10, 26, 16, 0.72)' : 'rgba(16, 6, 6, 0.74)';
  ctx.fillRect(0, 0, W, H);
  ctx.textAlign = 'center';
  ctx.fillStyle = won ? '#ffe9b8' : '#ffb3a0';
  ctx.font = '700 54px Georgia, serif';
  ctx.fillText(won ? 'You escaped the Hollow!' : 'The swamp keeps you…', W / 2, H * 0.32);
  ctx.font = '20px Georgia, serif';
  ctx.fillStyle = '#e6f2df';
  const rows = won
    ? [
        `Total score ${game.score} · rank ${rankFor(game.score)}`,
        `Time ${fmtTime(game.totalTime)} · ${game.totalSteps} steps across 5 mazes`,
        game.score >= game.best && game.best > 0 ? 'A new best score!' : `Best score ${game.best}`,
      ]
    : [
        `You reached level ${game.levelIndex + 1} — ${level.spec.name}`,
        `Score ${game.score} · shards ${level.shardsFound} of 3 · ${level.steps} steps`,
        'Tip: echo early, drink oil late, never hug a warden.',
      ];
  rows.forEach((row, i) => ctx.fillText(row, W / 2, H * 0.32 + 56 + i * 34));
  ctx.font = '700 21px Georgia, serif';
  ctx.fillStyle = '#ffe9b8';
  ctx.fillText('Press Enter to walk the maze again', W / 2, H * 0.32 + 56 + rows.length * 34 + 36);
}

// ------------------------------------------------- staged screenshot scenes
// ?shot=start|play|deep|end renders a deterministic scene of the real game
// for the entry screenshots; normal play never takes this path.
function stageShot(name) {
  if (name === 'start') {
    level = buildLevel(0);
    game.screen = 'title';
    game.time = 2;
    return;
  }
  if (name === 'play') {
    game.levelIndex = 1;
    level = buildLevel(1);
    game.screen = 'play';
    game.score = 1180;
    game.time = 30;
    level.time = 47;
    level.steps = 86;
    level.shardsFound = 1;
    level.shards[0].taken = true;
    level.lantern = 2.5;
    // Stand the keeper mid-maze with a partly filled map.
    const mid = farthestCells(level.maze, level.start.x, level.start.y, 1, 10)[0];
    level.player.x = mid.x + 0.5;
    level.player.y = mid.y + 0.5;
    level.echoUntil = game.time + 1.2;
    revealAround(4.2);
    return;
  }
  if (name === 'deep') {
    game.levelIndex = 3;
    level = buildLevel(3);
    game.screen = 'play';
    game.score = 3420;
    game.time = 90;
    level.time = 112;
    level.steps = 214;
    level.shardsFound = 2;
    level.shards[0].taken = true;
    level.shards[1].taken = true;
    level.hearts = 2;
    level.lantern = 2.7;
    level.echoUntil = game.time + 1.1;
    const mid = farthestCells(level.maze, level.start.x, level.start.y, 1, 16)[0];
    level.player.x = mid.x + 0.5;
    level.player.y = mid.y + 0.5;
    revealAround(5.5);
    return;
  }
  if (name === 'end') {
    game.levelIndex = 4;
    level = buildLevel(4);
    game.screen = 'win';
    game.score = 6120;
    game.best = 6120;
    game.totalTime = 438;
    game.totalSteps = 812;
    game.time = 12;
    level.shardsFound = 3;
    level.gateOpen = true;
    level.player.x = level.gate.x + 0.5;
    level.player.y = level.gate.y + 0.5;
    revealAround(9);
  }
}

function revealAround(radius) {
  for (let y = 0; y < level.maze.rows; y++) {
    for (let x = 0; x < level.maze.cols; x++) {
      if (Math.hypot(x + 0.5 - level.player.x, y + 0.5 - level.player.y) <= radius) {
        level.explored[y * level.maze.cols + x] = 1;
      }
    }
  }
}

if (SHOT) stageShot(SHOT);
else level = buildLevel(0);

// Exposed for automated play-testing; harmless in normal play.
window.__firefly = { game, get level() { return level; }, startRun, echoPulse, buildLevel };

let last = performance.now();
function frame(now) {
  const dt = Math.min(0.05, (now - last) / 1000);
  last = now;
  if (!SHOT) update(dt);
  else game.time += dt * 0.25; // gentle idle motion in staged scenes
  draw();
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
