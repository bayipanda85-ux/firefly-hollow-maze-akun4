// Firefly Hollow — maze generation and pathfinding.
// A seeded recursive-backtracker carves a perfect maze, then a few extra
// walls are knocked down so the swamp has loops to escape through.
// Everything is deterministic per level seed, so a run is fair and the
// screenshot scenes render the same maze every time.

export function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Cell wall bits.
export const WALL_N = 1;
export const WALL_E = 2;
export const WALL_S = 4;
export const WALL_W = 8;

const DIRS = [
  { dx: 0, dy: -1, wall: WALL_N, opposite: WALL_S },
  { dx: 1, dy: 0, wall: WALL_E, opposite: WALL_W },
  { dx: 0, dy: 1, wall: WALL_S, opposite: WALL_N },
  { dx: -1, dy: 0, wall: WALL_W, opposite: WALL_E },
];

export function generateMaze(cols, rows, seed, loopChance = 0.09) {
  const rand = mulberry32(seed);
  const cells = new Uint8Array(cols * rows).fill(WALL_N | WALL_E | WALL_S | WALL_W);
  const visited = new Uint8Array(cols * rows);
  const stack = [[0, 0]];
  visited[0] = 1;
  while (stack.length > 0) {
    const [cx, cy] = stack[stack.length - 1];
    const options = [];
    for (const dir of DIRS) {
      const nx = cx + dir.dx;
      const ny = cy + dir.dy;
      if (nx < 0 || ny < 0 || nx >= cols || ny >= rows) continue;
      if (!visited[ny * cols + nx]) options.push({ dir, nx, ny });
    }
    if (options.length === 0) {
      stack.pop();
      continue;
    }
    const pick = options[Math.floor(rand() * options.length)];
    cells[cy * cols + cx] &= ~pick.dir.wall;
    cells[pick.ny * cols + pick.nx] &= ~pick.dir.opposite;
    visited[pick.ny * cols + pick.nx] = 1;
    stack.push([pick.nx, pick.ny]);
  }
  // Knock down a few interior walls: loops make warden dodges possible.
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < cols; x++) {
      if (x + 1 < cols && rand() < loopChance) {
        cells[y * cols + x] &= ~WALL_E;
        cells[y * cols + x + 1] &= ~WALL_W;
      }
      if (y + 1 < rows && rand() < loopChance) {
        cells[y * cols + x] &= ~WALL_S;
        cells[(y + 1) * cols + x] &= ~WALL_N;
      }
    }
  }
  return { cols, rows, cells, rand };
}

export function neighbours(maze, x, y) {
  const out = [];
  const walls = maze.cells[y * maze.cols + x];
  for (const dir of DIRS) {
    if (walls & dir.wall) continue;
    const nx = x + dir.dx;
    const ny = y + dir.dy;
    if (nx < 0 || ny < 0 || nx >= maze.cols || ny >= maze.rows) continue;
    out.push([nx, ny]);
  }
  return out;
}

// Breadth-first distances from (sx, sy); -1 where unreachable.
export function bfsDistances(maze, sx, sy) {
  const dist = new Int32Array(maze.cols * maze.rows).fill(-1);
  const queue = [[sx, sy]];
  dist[sy * maze.cols + sx] = 0;
  for (let head = 0; head < queue.length; head++) {
    const [x, y] = queue[head];
    for (const [nx, ny] of neighbours(maze, x, y)) {
      if (dist[ny * maze.cols + nx] === -1) {
        dist[ny * maze.cols + nx] = dist[y * maze.cols + x] + 1;
        queue.push([nx, ny]);
      }
    }
  }
  return dist;
}

// Shortest cell path from (sx, sy) to (tx, ty), inclusive; [] if none.
export function bfsPath(maze, sx, sy, tx, ty) {
  const prev = new Int32Array(maze.cols * maze.rows).fill(-2);
  const queue = [[sx, sy]];
  prev[sy * maze.cols + sx] = -1;
  for (let head = 0; head < queue.length; head++) {
    const [x, y] = queue[head];
    if (x === tx && y === ty) break;
    for (const [nx, ny] of neighbours(maze, x, y)) {
      if (prev[ny * maze.cols + nx] === -2) {
        prev[ny * maze.cols + nx] = y * maze.cols + x;
        queue.push([nx, ny]);
      }
    }
  }
  if (prev[ty * maze.cols + tx] === -2) return [];
  const path = [];
  let at = ty * maze.cols + tx;
  while (at !== -1) {
    path.push([at % maze.cols, Math.floor(at / maze.cols)]);
    at = prev[at];
  }
  return path.reverse();
}

// The `count` cells farthest (by maze distance) from the start, spread out
// so moon shards do not cluster in one corner.
export function farthestCells(maze, sx, sy, count, minDistance) {
  const dist = bfsDistances(maze, sx, sy);
  const ranked = [];
  for (let y = 0; y < maze.rows; y++) {
    for (let x = 0; x < maze.cols; x++) {
      const d = dist[y * maze.cols + x];
      if (d >= minDistance) ranked.push({ x, y, d });
    }
  }
  ranked.sort((a, b) => b.d - a.d);
  const chosen = [];
  for (const cell of ranked) {
    if (chosen.length >= count) break;
    if (chosen.every((c) => Math.abs(c.x - cell.x) + Math.abs(c.y - cell.y) >= 4)) {
      chosen.push(cell);
    }
  }
  // Top up without the spread rule if the maze is small.
  for (const cell of ranked) {
    if (chosen.length >= count) break;
    if (!chosen.includes(cell)) chosen.push(cell);
  }
  return chosen;
}
