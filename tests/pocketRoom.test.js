import assert from 'node:assert/strict';
import test from 'node:test';
import { CONFIG } from '../js/config.js';
import { createMaze, createPurgatoryRoom } from '../js/sim/pocketRoom.js';

const seeds = 2048;

function seededRng(seed) {
  function next() {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 2 ** 32;
  }
  const int = n => Math.floor(next() * n);
  return {
    next,
    range: (a, b) => a + (b - a) * next(),
    int,
    chance: p => next() < p,
    pick: array => array[int(array.length)],
    shuffle(array) {
      const copy = [...array];
      for (let i = copy.length - 1; i > 0; i--) {
        const j = int(i + 1);
        [copy[i], copy[j]] = [copy[j], copy[i]];
      }
      return copy;
    },
  };
}

function index(grid, { x, z }) {
  return Math.floor(z / grid.cell) * grid.cols + Math.floor(x / grid.cell);
}

function checkPosition(grid, point, label) {
  assert.ok(point.x >= 0 && point.x < grid.cols * grid.cell, label);
  assert.ok(point.z >= 0 && point.z < grid.rows * grid.cell, label);
  assert.equal(grid.cells[index(grid, point)], 0, label);
}

function ahead(pose, distance) {
  return {
    x: pose.x - Math.sin(pose.yaw) * distance,
    z: pose.z - Math.cos(pose.yaw) * distance,
  };
}

function visible(grid, a, b) {
  const steps = 8 * Math.max(grid.cols, grid.rows);
  for (let i = 1; i < steps; i++) {
    const x = a.x + (b.x - a.x) * i / steps;
    const z = a.z + (b.z - a.z) * i / steps;
    if (grid.cells[index(grid, { x, z })] === 1) return false;
  }
  return true;
}

function neighbours({ cells, cols }, i) {
  return [i - cols, i + cols, i - 1, i + 1].filter(j => cells[j] === 0);
}

// Count the fewest real forks on any shortest path, including tied routes.
function explore(grid, start) {
  const distance = new Map([[start, 0]]);
  const forks = new Map([[start, 0]]);
  let edges = 0;
  for (const [i, steps] of distance) {
    const exits = neighbours(grid, i);
    edges += exits.length;
    const choices = exits.filter(j => neighbours(grid, j).length > 1);
    const count = forks.get(i) + Number(i !== start && choices.length >= 3);
    for (const j of exits) {
      if (!distance.has(j)) distance.set(j, steps + 1);
      if (distance.get(j) === steps + 1) {
        forks.set(j, Math.min(forks.get(j) ?? Infinity, count));
      }
    }
  }
  return { distance, forks, loops: edges / 2 - distance.size + 1 };
}

function checkZone(zone, kind, id, cols, rows, label) {
  const { grid, entry } = zone;
  const targets = kind === 'maze' ? 'exit' : 'pedestals';
  assert.deepEqual(Object.keys(zone).sort(), ['id', 'kind', 'grid', 'entry', targets].sort(), label);
  assert.equal(zone.id, id, label);
  assert.equal(zone.kind, kind, label);
  assert.deepEqual(grid, { id, cols, rows, cell: CONFIG.cell, cells: grid.cells }, label);
  assert.ok(grid.cells instanceof Uint8Array, label);
  assert.equal(grid.cells.length, cols * rows, label);
  for (let i = 0; i < grid.cells.length; i++) {
    const x = i % cols;
    const z = Math.floor(i / cols);
    if (!x || !z || x === cols - 1 || z === rows - 1) assert.equal(grid.cells[i], 1, label);
  }
  assert.deepEqual(Object.keys(entry).sort(), ['x', 'yaw', 'z'], label);
  checkPosition(grid, entry, label);
  checkPosition(grid, ahead(entry, grid.cell), label);
  const result = explore(grid, index(grid, entry));
  assert.equal(result.distance.size, grid.cells.filter(c => c === 0).length, label);
  return result;
}

test('mazes have narrow looping passages and a hidden exit beyond real choices', () => {
  const { cols, rows } = CONFIG.maze;
  const layouts = new Set();
  let totalSeconds = 0;
  for (let seed = 0; seed < seeds; seed++) {
    const label = `maze seed ${seed}`;
    const zone = createMaze(seededRng(seed), 'maze:d1');
    assert.deepEqual(zone, createMaze(seededRng(seed), 'maze:d1'), label);
    const { grid, entry, exit } = zone;
    const { distance, forks, loops } = checkZone(zone, 'maze', 'maze:d1', cols, rows, label);
    layouts.add(grid.cells.join(''));
    assert.ok(loops >= 2 && loops <= 5, label);
    for (const i of distance.keys()) {
      assert.ok(grid.cells[i + 1] || grid.cells[i + cols] || grid.cells[i + cols + 1], label);
    }
    assert.deepEqual(Object.keys(exit).sort(), ['x', 'z'], label);
    checkPosition(grid, exit, label);
    const end = index(grid, exit);
    assert.equal(neighbours(grid, end).length, 1, label);
    assert.ok(distance.get(end) >= 12, label);
    assert.ok(forks.get(end) >= 2, label);
    assert.equal(visible(grid, entry, exit), false, label);
    const seconds = distance.get(end) * grid.cell / CONFIG.killers.banshee.speed;
    assert.ok(seconds <= 30, `${label} takes ${seconds} seconds on the shortest route`);
    totalSeconds += seconds;
  }
  assert.ok(layouts.size >= seeds * 0.95);
  assert.ok(totalSeconds / seeds >= 15);
});

function checkPedestals({ grid, entry, pedestals }, distance, label) {
  const forwardX = -Math.sin(entry.yaw);
  const forwardZ = -Math.cos(entry.yaw);
  const occupied = new Set(pedestals.map(p => index(grid, p)));
  let offset = 0;
  for (const [i, p] of pedestals.entries()) {
    assert.deepEqual(Object.keys(p).sort(), ['x', 'yaw', 'z'], label);
    checkPosition(grid, p, label);
    assert.ok(distance.get(index(grid, p)) > 0, label);
    assert.ok(visible(grid, entry, p), label);
    const approach = ahead(p, grid.cell);
    checkPosition(grid, approach, label);
    assert.ok(distance.has(index(grid, approach)), label);
    assert.ok(!occupied.has(index(grid, approach)), label);

    const dx = p.x - entry.x;
    const dz = p.z - entry.z;
    assert.ok(dx * forwardX + dz * forwardZ > 0, label);
    offset += dx * forwardZ - dz * forwardX;
    const facing = ahead(p, Math.hypot(dx, dz));
    assert.ok(Math.hypot(facing.x - entry.x, facing.z - entry.z) < 1e-9, label);
    for (const other of pedestals.slice(0, i)) {
      assert.ok(Math.hypot(p.x - other.x, p.z - other.z) >= 3, label);
    }
  }
  assert.ok(Math.abs(offset) < 1e-9, `${label} should face the centre of the group`);
}

test('purgatory has pillars and a visible, approachable pedestal for every puzzle', () => {
  const { firstPuzzles, maxPuzzles } = CONFIG.purgatory;
  const orientations = new Set();
  for (let count = firstPuzzles; count <= maxPuzzles; count++) {
    for (let seed = 0; seed < seeds; seed++) {
      const label = `purgatory seed ${seed}, ${count} puzzles`;
      const zone = createPurgatoryRoom(seededRng(seed), 'purgatory:s0', count);
      assert.deepEqual(zone, createPurgatoryRoom(seededRng(seed), 'purgatory:s0', count), label);
      const { grid, entry, pedestals } = zone;
      const { distance } = checkZone(zone, 'purgatory', 'purgatory:s0', 9, 9, label);
      orientations.add(entry.yaw);
      const pillars = grid.cells.filter((c, i) => c === 1 && neighbours(grid, i).length === 4);
      assert.ok(pillars.length >= 2, label);
      assert.equal(pedestals.length, count, label);
      checkPedestals(zone, distance, label);
    }
  }
  assert.equal(orientations.size, 4);
});

test('bare door and actor ids receive the zone prefix once', () => {
  assert.deepEqual(createMaze(seededRng(1), 'd1'), createMaze(seededRng(1), 'maze:d1'));
  assert.deepEqual(
    createPurgatoryRoom(seededRng(1), 's0', 3),
    createPurgatoryRoom(seededRng(1), 'purgatory:s0', 3),
  );
});
