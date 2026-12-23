import test from 'node:test';
import assert from 'node:assert/strict';
import { CONFIG } from '../js/config.js';
import { cellAt, cellCentre, distance, isOpen, isWalkable, moveCircle } from '../js/sim/geometry.js';
import { createMansion } from '../js/sim/map.js';
import { findPath } from '../js/sim/path.js';

function gridOf(...rows) {
  return {
    id: 'test', cols: rows[0].length, rows: rows.length, cell: CONFIG.cell,
    cells: Uint8Array.from(rows.join(''), glyph => '.#t'.indexOf(glyph)),
  };
}

function checkRoute(grid, from, to, radius) {
  const path = findPath(grid, from, to, { radius });
  assert.ok(path);
  assert.deepEqual(path.at(-1), to);
  let prev = from;
  let length = 0;
  for (const point of path) {
    const a = cellAt(grid, prev.x, prev.z);
    const b = cellAt(grid, point.x, point.z);
    assert.ok(isWalkable(grid, a.cx, b.cz) && isWalkable(grid, b.cx, a.cz));
    assert.ok(Math.abs(a.cx - b.cx) <= 1 && Math.abs(a.cz - b.cz) <= 1);
    assert.ok(isOpen(grid, point.x, point.z, radius));
    assert.ok(distance(prev, point) > 0);
    const end = moveCircle(grid, prev.x, prev.z, point.x - prev.x, point.z - prev.z, radius);
    assert.ok(distance(end, point) < 1e-6);
    length += distance(prev, point);
    prev = point;
  }
  return length;
}

test('routes start at the next step, use optimal diagonals and preserve precise goals', () => {
  const grid = gridOf('.....', '.....', '.....');
  const from = cellCentre(0, 0);
  const to = cellCentre(4, 2);
  const length = checkRoute(grid, from, to, CONFIG.survivor.radius);
  assert.ok(Math.abs(length - (2 + 2 * Math.SQRT2) * grid.cell) < 1e-8);
  to.x -= 0.1;
  checkRoute(grid, from, to, CONFIG.survivor.radius);
  const nearby = { x: from.x + 0.1, z: from.z };
  assert.deepEqual(findPath(grid, from, nearby), [nearby]);
});

test('even one solid side blocks a diagonal, and sealed areas have no path', () => {
  const from = cellCentre(0, 0);
  const to = cellCentre(1, 1);
  assert.deepEqual(findPath(gridOf('.#', '..'), from, to), [cellCentre(0, 1), to]);
  assert.equal(findPath(gridOf('.#', 't.'), from, to), null);
  assert.equal(findPath(gridOf('.#.', '.#.'), from, cellCentre(2, 0)), null);
  assert.equal(findPath(gridOf('##', '##'), from, to), null);
});

test('solid or outside goals resolve to the nearest floor centre', () => {
  const grid = gridOf('...#', '...t', '...#');
  for (const target of [cellCentre(3, 0), cellCentre(3, 1), cellCentre(10, 1)]) {
    const route = findPath(grid, cellCentre(0, 1), target);
    assert.deepEqual(route.at(-1), { x: cellCentre(2, 0).x, z: target.z });
  }
});

test('radius controls whether a narrow opening is passable', () => {
  const grid = gridOf('...#...', '...#...', '.......', '...#...', '...#...');
  const from = cellCentre(1, 2);
  const to = cellCentre(5, 2);
  checkRoute(grid, from, to, CONFIG.killer.radius);
  assert.equal(findPath(grid, from, to, { radius: grid.cell / 2 }), null);
});

test('an off-centre start or destination next to a corner has clear approach segments', () => {
  const grid = gridOf('..', '.#');
  const { radius } = CONFIG.killer;
  const near = { x: grid.cell - radius, z: grid.cell - radius / 10 };
  const far = cellCentre(1, 0);
  checkRoute(grid, near, far, radius);
  checkRoute(grid, far, near, radius);
  checkRoute(grid, near, { x: near.z, z: near.x }, radius);
});

test('a wall between two regions resolves to the nearest floor on the reachable side', () => {
  const grid = gridOf('.#.', '.#.', '.#.');
  const path = findPath(grid, cellCentre(2, 0), cellCentre(1, 2));
  assert.deepEqual(path.at(-1), cellCentre(2, 2));
});

test('routes cross the mansion between spawns without clipping walls', () => {
  const map = createMansion();
  for (const { x, z } of map.survivorSpawns) {
    for (const killer of map.killerSpawns) {
      checkRoute(map.grid, killer, { x, z }, CONFIG.killer.radius);
    }
  }
});

test('repeated full mansion searches stay within the bot planning budget', t => {
  const { grid, killerSpawns, survivorSpawns } = createMansion();
  const search = i => findPath(grid, killerSpawns[i % 2], survivorSpawns[i % 4],
    { radius: CONFIG.killer.radius });
  for (let i = 0; i < 50; i++) assert.ok(search(i));
  const count = 500;
  const start = performance.now();
  for (let i = 0; i < count; i++) assert.ok(search(i));
  const average = (performance.now() - start) / count;
  t.diagnostic(`${average.toFixed(3)} ms per path`);
  assert.ok(average < 2, `averaged ${average} ms`);
});
