import { cellAt, distance, isOpen, isWalkable, moveCircle } from './geometry.js';

/** @typedef {import('./geometry.js').Grid} Grid */
/** @typedef {import('./geometry.js').Point} Point */

// Binary min-heap. A cheaper path can enqueue the same cell again. Only its
// first removal expands it, since the octile heuristic is consistent.
function push(heap, index, score) {
  let i = heap.length;
  while (i > 0) {
    const parent = (i - 1) >> 1;
    if (heap[parent].score <= score) break;
    heap[i] = heap[parent];
    i = parent;
  }
  heap[i] = { index, score };
}

function pop(heap) {
  const { index } = heap[0];
  const last = heap.pop();
  if (!heap.length) return index;
  let i = 0;
  while (2 * i + 1 < heap.length) {
    let child = 2 * i + 1;
    if (child + 1 < heap.length && heap[child + 1].score < heap[child].score) child++;
    if (last.score <= heap[child].score) break;
    heap[i] = heap[child];
    i = child;
  }
  heap[i] = last;
  return index;
}

function centre(grid, index) {
  return {
    x: (index % grid.cols + 0.5) * grid.cell,
    z: (Math.floor(index / grid.cols) + 0.5) * grid.cell,
  };
}

function clearanceGrid(grid, radius) {
  // Normal actors fit at every floor centre.
  if (radius < grid.cell / 2) return grid;
  const cells = grid.cells.slice();
  for (let i = 0; i < cells.length; i++) {
    if (cells[i]) continue;
    const { x, z } = centre(grid, i);
    if (!isOpen(grid, x, z, radius)) cells[i] = 1;
  }
  return { ...grid, cells };
}

function estimate(dx, dz) {
  return Math.max(dx, dz) + (Math.SQRT2 - 1) * Math.min(dx, dz);
}

function search(grid, start, target, to) {
  const { cols, cells } = grid;
  const { cx: tx, cz: tz } = cellAt(grid, to.x, to.z);
  const cost = new Float64Array(cells.length).fill(Infinity);
  const parent = new Int32Array(cells.length);
  const closed = new Uint8Array(cells.length);
  const heap = [];
  cost[start] = 0;
  push(heap, start, 0);
  let nearest = start;
  let best = Infinity;

  while (heap.length) {
    const i = pop(heap);
    if (i === target) return { parent, end: i };
    if (closed[i]) continue;
    closed[i] = 1;
    const x = i % cols;
    const z = Math.floor(i / cols);
    if (target === null) {
      // A blocked target can have equally close floors on opposite sides of a wall.
      const dist = distance(centre(grid, i), to);
      if (dist < best) {
        nearest = i;
        best = dist;
      }
    }
    for (let dz = -1; dz <= 1; dz++) {
      for (let dx = -1; dx <= 1; dx++) {
        const j = i + dz * cols + dx;
        if (closed[j] || !isWalkable(grid, x + dx, z + dz)) continue;
        const diagonal = dx && dz;
        if (diagonal && (cells[i + dx] || cells[i + dz * cols])) continue;
        const next = cost[i] + (diagonal ? Math.SQRT2 : 1);
        if (next >= cost[j]) continue;
        cost[j] = next;
        parent[j] = i;
        const remaining = estimate(Math.abs(x + dx - tx), Math.abs(z + dz - tz));
        push(heap, j, next + remaining);
      }
    }
  }
  return target === null ? { parent, end: nearest } : null;
}

function clearSegment(grid, a, b, radius) {
  const end = moveCircle(grid, a.x, a.z, b.x - a.x, b.z - a.z, radius);
  return distance(end, b) < 1e-7;
}

/** @param {Grid} grid @param {Point} from @param {Point} to @returns {Point[]|null} */
export function findPath(grid, from, to, { radius = 0 } = {}) {
  const walk = clearanceGrid(grid, radius);
  const a = cellAt(grid, from.x, from.z);
  const b = cellAt(grid, to.x, to.z);
  if (!isWalkable(walk, a.cx, a.cz)) return null;
  const start = a.cz * grid.cols + a.cx;
  const target = isWalkable(walk, b.cx, b.cz) ? b.cz * grid.cols + b.cx : null;
  const result = search(walk, start, target, to);
  if (!result) return null;

  const { parent, end } = result;
  const path = [];
  for (let i = end; i !== start; i = parent[i]) path.push(centre(grid, i));
  path.reverse();
  const goal = end === target && isOpen(grid, to.x, to.z, radius)
    ? { x: to.x, z: to.z } : centre(grid, end);

  // An off-centre endpoint may need the centre of its own cell to clear a corner.
  if (!clearSegment(grid, from, path[0] ?? goal, radius)) path.unshift(centre(grid, start));
  if (path.length && clearSegment(grid, path.at(-2) ?? from, goal, radius)) path.pop();
  path.push(goal);
  return path;
}
