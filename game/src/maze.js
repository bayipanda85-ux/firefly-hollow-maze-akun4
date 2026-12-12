// Maze generation for Firefly Hollow.
//
// A level is a square of cells. Each cell stores a wall bitmask
// (1 = north, 2 = east, 4 = south, 8 = west). Generation is a recursive
// backtracker driven by a seeded PRNG, then a few extra walls are knocked
// through so the swamp has loops to flee through instead of only dead ends.
// Everything is deterministic for a given seed, which keeps the staged
// screenshots and the daily-feeling runs reproducible.

export const WALL = { N: 1, E: 2, S: 4, W: 8 };
const DIRS = [
  { dx: 0, dy: -1, wall: WALL.N, opposite: WALL.S },
  { dx: 1, dy: 0, wall: WALL.E, opposite: WALL.W },
  { dx: 0, dy: 1, wall: WALL.S, opposite: WALL.N },
  { dx: -1, dy: 0, wall: WALL.W, opposite: WALL.E },
];

/** Small fast PRNG (mulberry32) so a seed always grows the same maze. */
export function makeRng(seed) {
  let state = (seed >>> 0) || 1;
  return function next() {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Turn a word like "hollow-3" into a stable numeric seed. */
export function seedFromText(text) {
  let hash = 2166136261;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

export function shuffle(list, rng) {
  for (let i = list.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [list[i], list[j]] = [list[j], list[i]];
  }
  return list;
}

/**
 * Grow a maze of `size` x `size` cells.
 * Returns { size, walls } where walls is a Uint8Array of bitmasks.
 */
export function generateMaze(size, rng, loopChance = 0.09) {
  const walls = new Uint8Array(size * size).fill(15);
  const visited = new Uint8Array(size * size);
  const stack = [{ x: 0, y: size - 1 }];
  visited[(size - 1) * size] = 1;

  while (stack.length > 0) {
    const cell = stack[stack.length - 1];
    const options = [];
    for (const dir of DIRS) {
      const nx = cell.x + dir.dx;
      const ny = cell.y + dir.dy;
      if (nx < 0 || ny < 0 || nx >= size || ny >= size) continue;
      if (!visited[ny * size + nx]) options.push({ dir, nx, ny });
    }
    if (options.length === 0) {
      stack.pop();
      continue;
    }
    const pick = options[Math.floor(rng() * options.length)];
    walls[cell.y * size + cell.x] &= ~pick.dir.wall;
    walls[pick.ny * size + pick.nx] &= ~pick.dir.opposite;
    visited[pick.ny * size + pick.nx] = 1;
    stack.push({ x: pick.nx, y: pick.ny });
  }

  // Knock a few extra passages through so chases have escape loops.
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      for (const dir of [DIRS[1], DIRS[2]]) {
        const nx = x + dir.dx;
        const ny = y + dir.dy;
        if (nx >= size || ny >= size) continue;
        if (walls[y * size + x] & dir.wall && rng() < loopChance) {
          walls[y * size + x] &= ~dir.wall;
          walls[ny * size + nx] &= ~dir.opposite;
        }
      }
    }
  }
  return { size, walls };
}

export function hasWall(maze, x, y, wall) {
  return (maze.walls[y * maze.size + x] & wall) !== 0;
}

/**
 * Breadth-first distances (in cells) from a start cell.
 * `blocked` is an optional Set of "x,y>x,y" passage keys treated as shut
 * (closed tide gates), so wardens path around them.
 */
export function cellDistances(maze, start, blocked = null) {
  const { size } = maze;
  const dist = new Int32Array(size * size).fill(-1);
  const queue = [start];
  dist[start.y * size + start.x] = 0;
  for (let head = 0; head < queue.length; head++) {
    const cell = queue[head];
    const d = dist[cell.y * size + cell.x];
    for (const dir of DIRS) {
      if (hasWall(maze, cell.x, cell.y, dir.wall)) continue;
      const nx = cell.x + dir.dx;
      const ny = cell.y + dir.dy;
      if (nx < 0 || ny < 0 || nx >= size || ny >= size) continue;
      if (dist[ny * size + nx] !== -1) continue;
      if (blocked && blocked.has(passageKey(cell.x, cell.y, nx, ny))) continue;
      dist[ny * size + nx] = d + 1;
      queue.push({ x: nx, y: ny });
    }
  }
  return dist;
}

/** Shortest cell path from `from` to `to` (inclusive), or null. */
export function cellPath(maze, from, to, blocked = null) {
  const { size } = maze;
  if (from.x === to.x && from.y === to.y) return [{ ...from }];
  const prev = new Int32Array(size * size).fill(-2);
  prev[from.y * size + from.x] = -1;
  const queue = [from];
  for (let head = 0; head < queue.length; head++) {
    const cell = queue[head];
    for (const dir of DIRS) {
      if (hasWall(maze, cell.x, cell.y, dir.wall)) continue;
      const nx = cell.x + dir.dx;
      const ny = cell.y + dir.dy;
      if (nx < 0 || ny < 0 || nx >= size || ny >= size) continue;
      if (prev[ny * size + nx] !== -2) continue;
      if (blocked && blocked.has(passageKey(cell.x, cell.y, nx, ny))) continue;
      prev[ny * size + nx] = cell.y * size + cell.x;
      if (nx === to.x && ny === to.y) {
        const path = [];
        let at = ny * size + nx;
        while (at !== -1) {
          path.push({ x: at % size, y: Math.floor(at / size) });
          at = prev[at];
        }
        return path.reverse();
      }
      queue.push({ x: nx, y: ny });
    }
  }
  return null;
}

/** Canonical key for the passage between two neighbouring cells. */
export function passageKey(ax, ay, bx, by) {
  return ax < bx || (ax === bx && ay < by)
    ? `${ax},${ay}>${bx},${by}`
    : `${bx},${by}>${ax},${ay}`;
}

/**
 * Expand cells into a tile grid for collision and drawing.
 * Tiles are (2*size+1) square: cell centres sit on odd coordinates,
 * carved passages on the tiles between them, everything else is solid.
 */
export function buildTiles(maze) {
  const dim = maze.size * 2 + 1;
  const solid = new Uint8Array(dim * dim).fill(1);
  for (let y = 0; y < maze.size; y++) {
    for (let x = 0; x < maze.size; x++) {
      solid[(2 * y + 1) * dim + (2 * x + 1)] = 0;
      if (!hasWall(maze, x, y, WALL.E) && x + 1 < maze.size) {
        solid[(2 * y + 1) * dim + (2 * x + 2)] = 0;
      }
      if (!hasWall(maze, x, y, WALL.S) && y + 1 < maze.size) {
        solid[(2 * y + 2) * dim + (2 * x + 1)] = 0;
      }
    }
  }
  return { dim, solid };
}

/** All carved passages between cells, as {ax, ay, bx, by, tx, ty} tile spots. */
export function listPassages(maze) {
  const out = [];
  for (let y = 0; y < maze.size; y++) {
    for (let x = 0; x < maze.size; x++) {
      if (x + 1 < maze.size && !hasWall(maze, x, y, WALL.E)) {
        out.push({ ax: x, ay: y, bx: x + 1, by: y, tx: 2 * x + 2, ty: 2 * y + 1 });
      }
      if (y + 1 < maze.size && !hasWall(maze, x, y, WALL.S)) {
        out.push({ ax: x, ay: y, bx: x, by: y + 1, tx: 2 * x + 1, ty: 2 * y + 2 });
      }
    }
  }
  return out;
}
