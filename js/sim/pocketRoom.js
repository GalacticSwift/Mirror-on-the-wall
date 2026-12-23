import { CONFIG } from '../config.js';

/** @typedef {{int(n: number): number, pick<T>(values: T[]): T, shuffle<T>(values: T[]): T[]}} Rng */
/** @typedef {{x: number, z: number}} Point */
/** @typedef {Point & {yaw: number}} Pose */

function makeGrid(kind, id, cols, rows) {
  const cells = new Uint8Array(cols * rows).fill(1);
  const zoneId = id.startsWith(kind + ':') ? id : `${kind}:${id}`;
  return { id: zoneId, cols, rows, cell: CONFIG.cell, cells };
}

// Lay out either room in local coordinates, rotating the whole plan together.
function layout({ cols, rows }, rng) {
  const turn = rng.int(4);
  const width = turn % 2 ? rows : cols;
  const height = turn % 2 ? cols : rows;
  function at(x, z) {
    if (turn % 2) [x, z] = [cols - 1 - z, x];
    if (turn >= 2) return (rows - 1 - z) * cols + (cols - 1 - x);
    return z * cols + x;
  }
  return { width, height, at };
}

function centre({ cols, cell }, i) {
  return { x: (i % cols + 0.5) * cell, z: (Math.floor(i / cols) + 0.5) * cell };
}

function facing(from, to) {
  return { ...from, yaw: Math.atan2(from.x - to.x, from.z - to.z) };
}

// Visit odd cells two steps apart. Opening only the intervening walls keeps
// passages one cell wide, even after adding a loop to each half.
function carveHalf(grid, rng, rooms, start) {
  const { cells, cols } = grid;
  const directions = [1, -1, cols, -cols];
  const frontier = [];
  const shortcuts = [];
  function visit(i) {
    cells[i] = 0;
    for (const step of rng.shuffle(directions)) {
      const next = i + 2 * step;
      if (rooms.has(next) && cells[next]) frontier.push([i, next]);
    }
  }
  visit(start);
  frontier.length = 1; // Keep the entrance or exit at the end of a passage.
  while (frontier.length) {
    // Mix long winding runs with branches off earlier passages.
    const n = rng.int(2) ? frontier.length - 1 : rng.int(frontier.length);
    const [from, to] = frontier.splice(n, 1)[0];
    const wall = (from + to) / 2;
    if (cells[to]) {
      cells[wall] = 0;
      visit(to);
    } else {
      shortcuts.push(wall);
    }
  }
  cells[rng.pick(shortcuts)] = 0;
  return start + directions.find(step => !cells[start + step]);
}

// Keep the loops, but spare a first-person player long walks back out of blind alleys.
function trimDeadEnds({ cells, cols }, start, end) {
  const directions = [1, -1, cols, -cols];
  for (let i = 0; i < cells.length; i++) {
    let tip = i;
    while (!cells[tip] && tip !== start && tip !== end) {
      const open = directions.filter(step => !cells[tip + step]);
      if (open.length !== 1) break;
      cells[tip] = 1;
      tip += open[0];
    }
  }
}

/**
 * @param {Rng} rng
 * @param {string} id
 * @returns {{id: string, kind: 'maze', grid: ReturnType<typeof makeGrid>, entry: Pose, exit: Point}}
 */
export function createMaze(rng, id) {
  const { cols, rows } = CONFIG.maze;
  const grid = makeGrid('maze', id, cols, rows);
  const { width, height, at } = layout(grid, rng);
  const across = Math.floor((width - 1) / 2);
  const deep = Math.floor((height - 1) / 2);
  const room = (x, z) => at(2 * x + 1, 2 * z + 1);
  const split = Math.floor(deep / 2);
  const top = new Set();
  const bottom = new Set();
  for (let z = 0; z < deep; z++) {
    const half = z < split ? top : bottom;
    for (let x = 0; x < across; x++) half.add(room(x, z));
  }
  const start = room(rng.int(2), 0);
  const end = room(rng.int(2), deep - 1);
  const first = carveHalf(grid, rng, top, start);
  carveHalf(grid, rng, bottom, end);

  // Two far-side crossings force a fork and a reunion on every route.
  const far = across - 1;
  for (const x of [far, far - 1]) {
    grid.cells[at(2 * x + 1, 2 * split)] = 0;
  }
  trimDeadEnds(grid, start, end);
  const entry = facing(centre(grid, start), centre(grid, first));
  return { id: grid.id, kind: 'maze', grid, entry, exit: centre(grid, end) };
}

const pedestalCells = {
  3: [[2, 3], [4, 2], [6, 3]],
  4: [[1, 3], [3, 2], [5, 2], [7, 3]],
  5: [[1, 3], [3, 3], [4, 1], [5, 3], [7, 3]],
};

/**
 * @param {Rng} rng
 * @param {string} id
 * @param {3|4|5} count
 * @returns {{id: string, kind: 'purgatory', grid: ReturnType<typeof makeGrid>, entry: Pose, pedestals: Pose[]}}
 */
export function createPurgatoryRoom(rng, id, count) {
  const grid = makeGrid('purgatory', id, 9, 9);
  const { at } = layout(grid, rng);
  for (let z = 1; z < grid.rows - 1; z++) {
    for (let x = 1; x < grid.cols - 1; x++) grid.cells[at(x, z)] = 0;
  }
  for (const x of [2, 6]) {
    grid.cells[at(x, 2)] = 1;
    grid.cells[at(x, 6)] = 1;
  }
  const entry = facing(centre(grid, at(4, 7)), centre(grid, at(4, 4)));
  const pedestals = pedestalCells[count].map(([x, z]) => facing(centre(grid, at(x, z)), entry));
  return { id: grid.id, kind: 'purgatory', grid, entry, pedestals };
}
