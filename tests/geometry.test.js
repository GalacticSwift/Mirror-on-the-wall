import test from 'node:test';
import assert from 'node:assert/strict';
import { CONFIG } from '../js/config.js';
import {
  cellAt, cellValue, cellCentre, isWalkable, isOpen, moveCircle, raycast,
  lineOfSight, distance, angleTo, angleDiff, forward, inCone,
} from '../js/sim/geometry.js';

const { cell } = CONFIG;
const { radius } = CONFIG.killer;

function gridOf(...rows) {
  return {
    id: 'test', cols: rows[0].length, rows: rows.length, cell,
    cells: Uint8Array.from(rows.join(''), glyph => '.#t'.indexOf(glyph)),
  };
}

function close(actual, expected) {
  assert.ok(Math.abs(actual - expected) < 1e-6, `${actual} != ${expected}`);
}

test('grid coordinates floor negatives, cover half-open cells and never wrap rows', () => {
  const grid = gridOf('..#', 't..');
  assert.deepEqual(cellAt(grid, -0.1, cell), { cx: -1, cz: 1 });
  assert.deepEqual(cellCentre(2, 1), { x: 2.5 * cell, z: 1.5 * cell });
  assert.equal(cellValue(grid, 0, 1), 2);
  for (const [cx, cz] of [[-1, 1], [3, 0], [0, -1], [1, 2], [2, 0]]) {
    assert.equal(cellValue(grid, cx, cz), 1);
    assert.equal(isWalkable(grid, cx, cz), false);
  }
  assert.equal(isWalkable(grid, 0, 1), false);
  assert.equal(isWalkable(grid, 1, 1), true);
});

test('open circles exclude touching solids but fit around their corners', () => {
  const grid = gridOf('....', '.#t.', '....');
  assert.ok(isOpen(grid, cell - 0.8 * radius, cell - 0.8 * radius, radius));
  assert.ok(!isOpen(grid, cell - 0.6 * radius, cell - 0.6 * radius, radius));
  assert.ok(!isOpen(grid, cell - radius, cell, radius));
  assert.ok(!isOpen(grid, 3 * cell + radius, cell, radius));
  assert.ok(!isOpen(grid, 2.5 * cell, 1.5 * cell, 0));
  assert.ok(!isOpen(grid, radius, cell, radius));
  assert.ok(!isOpen(grid, cell, -cell, radius));
  assert.ok(isOpen(grid, cell, cell / 2, radius));
});

test('moving a circle preserves free motion and slides against either axis', () => {
  const grid = gridOf('...#', '...#', '...#', '####');
  assert.deepEqual(moveCircle(grid, cell, cell, 0, 0, radius), { x: cell, z: cell });
  const free = moveCircle(grid, cell, cell, 0.25, -0.5, radius);
  close(free.x, cell + 0.25);
  close(free.z, cell - 0.5);
  for (const [dx, dz] of [[5 * cell, cell], [cell, 5 * cell], [5 * cell, 5 * cell]]) {
    const { x, z } = moveCircle(grid, cell, cell, dx, dz, radius);
    close(x, Math.min(cell + dx, 3 * cell - radius));
    close(z, Math.min(cell + dz, 3 * cell - radius));
    assert.ok(isOpen(grid, x, z, radius));
  }
});

test('large steps cannot tunnel through walls, furniture, corners or grid edges', () => {
  const grid = gridOf('.....', '..t..', '.#...', '.....', '.....');
  const step = 10000 * cell;
  const start = 1.5 * cell;
  for (const [dx, dz] of [[step, 0], [0, step], [step, step], [-step, 0], [0, -step]]) {
    const { x, z } = moveCircle(grid, start, start, dx, dz, radius);
    assert.ok(isOpen(grid, x, z, radius));
    close(x, dx < 0 ? radius : dx > 0 ? 2 * cell - radius : start);
    close(z, dz < 0 ? radius : dz > 0 ? 2 * cell - radius : start);
  }
  const corner = gridOf('....', '....', '..#.', '....');
  const hit = moveCircle(corner, start, start, step, step, radius);
  close(hit.x, 2 * cell - radius / Math.SQRT2);
  close(hit.z, hit.x);
  assert.ok(isOpen(corner, hit.x, hit.z, radius));
});

test('a glancing step can leave the span of a face and still hit its rounded corner', () => {
  const grid = gridOf('...', '.#.', '...');
  const start = { x: cell + radius / 2, z: 2 * cell + cell / 2 };
  const end = moveCircle(grid, start.x, start.z, -radius, -cell / 2 + 0.75 * radius, radius);
  assert.ok(isOpen(grid, end.x, end.z, radius));
  assert.ok(end.x < cell && end.z < start.z);
});

test('a step ending exactly against either face of a wall leaves clearance', () => {
  const grid = gridOf('...', '.#.', '...');
  const z = 1.5 * cell;
  for (const sign of [-1, 1]) {
    const x = z + sign * cell;
    const end = moveCircle(grid, x, z, sign * (radius - cell / 2), 0, radius);
    assert.ok(isOpen(grid, end.x, end.z, radius));
    close(Math.abs(end.x - z), cell / 2 + radius);
  }
});

test('rays measure metres for any direction length and hit the first wall, through furniture', () => {
  const grid = gridOf('.....', '.t.#.', '.....');
  const x = cell / 2;
  const z = 1.5 * cell;
  const dist = 2.5 * cell;
  assert.equal(raycast(grid, x, z, 1, 0, dist - 0.01), null);
  assert.deepEqual(raycast(grid, x, z, 4, 0, dist), { dist, x: 3 * cell, z, nx: -1, nz: 0 });
  assert.equal(raycast(grid, x, z, 0, 0, dist), null);
  for (const [dx, dz] of [[-1, 0], [0, -1], [0, 1]]) {
    const hit = raycast(grid, x, z, dx, dz, 10 * cell);
    close(hit.dist, dx ? x : z);
    close(hit.nx, -dx);
    close(hit.nz, -dz);
  }
  const hit = raycast(grid, x, cell / 2, 2, 1, 10 * cell);
  close(hit.dist, dist * Math.sqrt(1.25));
  close(hit.z, cell / 2 + dist / 2);
  assert.equal(hit.nx, -1);
});

test('sight works both ways and cannot leak through touching wall corners', () => {
  const grid = gridOf('.t.#.', '...#.', '.#...', '#....');
  const a = cell / 2;
  const b = 2.5 * cell;
  assert.ok(lineOfSight(grid, a, a, b, a));
  assert.ok(lineOfSight(grid, a, a, a, a));
  assert.ok(!lineOfSight(grid, a, a, 4.5 * cell, a));
  assert.ok(!lineOfSight(grid, 4.5 * cell, a, a, a));
  assert.ok(!lineOfSight(grid, a, a, 3.5 * cell, a));
  assert.ok(!lineOfSight(grid, a, a, -a, a));
  assert.ok(!lineOfSight(grid, a, b, 1.5 * cell, 3.5 * cell));
  const oblique = gridOf('..#.', '....');
  assert.ok(!lineOfSight(oblique, a, a, 7 * a, 3 * a));
  assert.ok(!lineOfSight(oblique, 7 * a, 3 * a, a, a));
});

test('angles use Three.js yaw, wrap across pi, and cones use full degrees', () => {
  const origin = { x: 0, z: 0 };
  for (const [yaw, x, z] of [[0, 0, -1], [Math.PI / 2, -1, 0], [-Math.PI / 2, 1, 0], [Math.PI, 0, 1]]) {
    close(forward(yaw).x, x);
    close(forward(yaw).z, z);
    close(angleDiff(angleTo(origin, { x, z }), yaw), 0);
  }
  close(angleDiff(-Math.PI + 0.2, Math.PI - 0.3), 0.5);
  close(angleDiff(8 * Math.PI, 0.1), -0.1);
  close(distance({ x: 1, z: 2 }, { x: 4, z: 6 }), 5);
  assert.ok(inCone(origin, 0, { x: 1, z: -1 }, Math.SQRT2, 90));
  assert.ok(!inCone(origin, 0, { x: 1, z: -1 }, 2, 89));
  assert.ok(!inCone(origin, 0, { x: 0, z: -3 }, 2, 90));
  assert.ok(inCone(origin, Math.PI, { x: 0.1, z: 1 }, 2, 30));
});
