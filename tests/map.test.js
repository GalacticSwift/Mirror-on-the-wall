import test from 'node:test';
import assert from 'node:assert/strict';
import { CONFIG } from '../js/config.js';
import {
  cellAt, cellCentre, cellValue, distance, forward, isOpen, isWalkable, lineOfSight,
} from '../js/sim/geometry.js';
import { createMansion, roomAt, inBase, inLair } from '../js/sim/map.js';

const map = createMansion();
const { grid, rooms, doors } = map;
const { cols, rows, cell } = grid;
const index = (cx, cz) => cz * cols + cx;
const floor = new Set(grid.cells.keys());
for (const i of floor) if (grid.cells[i] !== 0) floor.delete(i);

function roomFor(cx, cz) {
  const { x, z } = cellCentre(cx, cz);
  return roomAt(map, x, z);
}

function flood(start, cells, blocked) {
  const seen = new Set([start]);
  for (const i of seen) {
    for (const j of [i - 1, i + 1, i - cols, i + cols]) {
      if (j !== blocked && cells.has(j)) seen.add(j);
    }
  }
  return seen;
}

function uniqueIds(list) {
  assert.ok(list.every(item => typeof item.id === 'string' && item.id));
  assert.equal(new Set(list.map(item => item.id)).size, list.length);
}

test('the fixed, self-contained mansion is independent per match', () => {
  const other = createMansion();
  assert.deepEqual(other, map);
  assert.notEqual(other.grid.cells, grid.cells);
  assert.equal(grid.id, 'mansion');
  assert.equal(cell, CONFIG.cell);
  assert.equal(cols, 41);
  assert.equal(rows, 31);
  assert.ok(grid.cells instanceof Uint8Array);
  assert.equal(grid.cells.length, cols * rows);
  for (const [i, value] of grid.cells.entries()) {
    assert.ok([0, 1, 2].includes(value));
    if (i < cols || i >= cols * (rows - 1) || i % cols === 0 || i % cols === cols - 1) {
      assert.equal(value, 1);
    }
  }
  uniqueIds(rooms);
  assert.ok(rooms.length >= 12 && rooms.length <= 14);
  assert.equal(map.baseRoomId, 'base');
  assert.equal(map.lairRoomId, 'lair');
  for (const id of ['library', 'chapel', 'kitchen', 'hall', 'gallery', 'nursery']) {
    assert.ok(rooms.some(r => r.id === id));
  }
  for (const r of rooms) {
    assert.ok(r.name && r.x0 < r.x1 && r.z0 < r.z1);
    assert.equal(roomAt(map, (r.x0 + r.x1) / 2, (r.z0 + r.z1) / 2), r);
  }
  const base = rooms.find(r => r.id === 'base');
  assert.ok(base.z0 >= rows * cell / 2);
  assert.ok(base.x1 - base.x0 >= 8 * cell && base.z1 - base.z0 >= 6 * cell);
  assert.ok(distance(map.altar, map.relicHome) > rows * cell / 2);
  assert.equal(roomAt(map, 0, 0), null);
});

test('every room has multiple clear one-cell doorways with the correct axis', () => {
  uniqueIds(doors);
  const counts = new Map(rooms.map(r => [r.id, 0]));
  const openings = new Set();
  for (const { cx, cz, x, z, axis } of doors) {
    assert.deepEqual({ x, z }, cellCentre(cx, cz));
    assert.ok(isWalkable(grid, cx, cz));
    assert.equal(roomAt(map, x, z), null);
    assert.ok(['x', 'z'].includes(axis));
    openings.add(index(cx, cz));
    const dx = axis === 'x' ? 1 : 0;
    const dz = 1 - dx;
    const adjacent = new Set();
    for (const sign of [-1, 1]) {
      assert.equal(cellValue(grid, cx + sign * dz, cz + sign * dx), 1);
      assert.ok(isWalkable(grid, cx + sign * dx, cz + sign * dz));
      const room = roomFor(cx + sign * dx, cz + sign * dz);
      if (room) adjacent.add(room.id);
    }
    assert.ok(adjacent.size > 0);
    for (const id of adjacent) counts.set(id, counts.get(id) + 1);
  }
  assert.equal(openings.size, doors.length);
  for (const [id, count] of counts) assert.ok(count >= 2, id);
});

test('all floor remains connected after closing any single door', () => {
  const { cx, cz } = cellAt(grid, map.relicHome.x, map.relicHome.z);
  const start = index(cx, cz);
  assert.equal(flood(start, floor).size, floor.size);
  for (const door of doors) {
    const closed = index(door.cx, door.cz);
    assert.equal(flood(start, floor, closed).size, floor.size - 1, door.id);
  }
});

test('furniture leaves no single-exit floor cells and the base has uninterrupted floor', () => {
  for (const i of floor) {
    const exits = [i - 1, i + 1, i - cols, i + cols].filter(j => floor.has(j));
    assert.ok(exits.length >= 2, `dead end at ${i % cols},${Math.floor(i / cols)}`);
  }
  const base = rooms.find(r => r.id === map.baseRoomId);
  for (let z = base.z0; z < base.z1; z += cell) {
    for (let x = base.x0; x < base.x1; x += cell) {
      assert.ok(isWalkable(grid, x / cell, z / cell));
    }
  }
});

function walk(from, to, blocked = new Set()) {
  const start = cellAt(grid, from.x, from.z), end = cellAt(grid, to.x, to.z);
  const seen = new Map([[index(start.cx, start.cz), 0]]);
  for (const [i, steps] of seen) {
    if (i === index(end.cx, end.cz)) return steps;
    for (const j of [i - 1, i + 1, i - cols, i + cols]) {
      if (floor.has(j) && !blocked.has(j) && !seen.has(j)) seen.set(j, steps + 1);
    }
  }
  return Infinity;
}

const cellsWhere = (keep) => new Set([...floor].filter(i => keep(i % cols, Math.floor(i / cols))));

test('three separate routes join the crypt and the relic, and none is hopelessly long', () => {
  const hall = rooms.find(r => r.id === 'hall');
  const [x0, x1] = [hall.x0 / cell, hall.x1 / cell];
  const middle = (cx, cz) => cx >= x0 && cx < x1 && cz >= hall.z0 / cell && cz < hall.z1 / cell;
  const direct = walk(map.altar, map.relicHome);
  const west = walk(map.altar, map.relicHome, cellsWhere((cx, cz) => middle(cx, cz) || cx >= x1));
  const east = walk(map.altar, map.relicHome, cellsWhere((cx, cz) => middle(cx, cz) || cx < x0 - 1));
  assert.ok(direct < west && direct < east);
  assert.ok(west < direct * 1.8 && east < direct * 1.8);
});

test('rooms open into each other instead of only onto corridors', () => {
  const joined = doors.filter(({ cx, cz, axis }) => {
    const [dx, dz] = axis === 'x' ? [1, 0] : [0, 1];
    return roomFor(cx - dx, cz - dz) && roomFor(cx + dx, cz + dz);
  });
  assert.ok(joined.length >= doors.length / 2, `${joined.length} of ${doors.length}`);
});

test('the long gallery is long enough for a mirror passage, and the servants’ passage is tight', () => {
  const gallery = rooms.find(r => r.id === 'gallery');
  const z = (gallery.z0 + gallery.z1) / 2, x = gallery.x0 + cell / 2;
  assert.ok(lineOfSight(grid, x, z, x + CONFIG.passage.maxDistance, z));
  const corridors = [...floor].filter(i => !roomFor(i % cols, Math.floor(i / cols)));
  const tight = corridors.filter(i => [1, cols].every(d => !floor.has(i - d) || !floor.has(i + d)));
  assert.ok(tight.length > 0);
});

test('all starts, objectives and lecterns occupy distinct reachable floor cells', () => {
  const { survivorSpawns, killerSpawns, taskSpots, lecterns, relicHome, altar } = map;
  assert.equal(survivorSpawns.length, 4);
  assert.equal(killerSpawns.length, 2);
  for (const { x, z } of [...survivorSpawns, relicHome]) assert.ok(inBase(map, x, z));
  for (const { x, z } of [...killerSpawns, altar]) assert.ok(inLair(map, x, z));
  for (const pose of [...survivorSpawns, ...killerSpawns, ...lecterns]) {
    assert.ok(Number.isFinite(pose.yaw));
  }
  const used = new Set();
  for (const { x, z } of [...survivorSpawns, ...killerSpawns, ...taskSpots, ...lecterns,
    relicHome, altar, ...doors]) {
    assert.ok(isOpen(grid, x, z, CONFIG.killer.radius));
    const { cx, cz } = cellAt(grid, x, z);
    const i = index(cx, cz);
    assert.ok(floor.has(i) && !used.has(i), `occupied cell ${cx},${cz}`);
    used.add(i);
  }
  uniqueIds([...lecterns, ...taskSpots]);
  const sites = lecterns.map(p => roomAt(map, p.x, p.z).id);
  assert.ok(sites.length >= 4);
  assert.equal(sites[0], 'library');
  assert.equal(new Set(sites).size, sites.length);
  for (const [kind, minimum] of [['solo', 14], ['duo', 6]]) {
    const spots = taskSpots.filter(s => s.kind === kind);
    assert.ok(spots.length >= minimum);
    const locations = new Set(spots.map(s => roomAt(map, s.x, s.z).id));
    assert.ok(locations.size >= 6);
    assert.ok(!locations.has('base') && !locations.has('lair'));
  }
});

test('Great Mirror backs onto a wall with four clear cells of depth across the glass', () => {
  const { greatMirror: m, relicHome } = map;
  const f = forward(m.yaw);
  const behind = cellAt(grid, m.x - f.x * cell / 2, m.z - f.z * cell / 2);
  assert.equal(cellValue(grid, behind.cx, behind.cz), 1);
  const width = CONFIG.mirror.great.width / 2;
  for (let d = cell / 2; d <= 4 * cell; d += cell / 2) {
    for (const offset of [-width, 0, width]) {
      const x = m.x + d * f.x - offset * f.z;
      const z = m.z + d * f.z + offset * f.x;
      assert.ok(inBase(map, x, z) && isOpen(grid, x, z, CONFIG.killer.radius));
    }
  }
  const dist = distance(m, relicHome);
  assert.ok(dist > cell && dist <= 4 * cell);
  assert.ok(Math.abs(m.x + f.x * dist - relicHome.x) < 1e-6);
  assert.ok(Math.abs(m.z + f.z * dist - relicHome.z) < 1e-6);
  assert.ok(lineOfSight(grid, m.x, m.z, relicHome.x, relicHome.z));
});

test('furniture has a one-to-one prop and stays out of the corridors', () => {
  const furniture = new Set();
  for (const [i, value] of grid.cells.entries()) if (value === 2) furniture.add(i);
  assert.ok(furniture.size > rooms.length);
  for (const { kind, cx, cz, yaw } of map.props) {
    assert.ok(['table', 'bed', 'crate', 'bath', 'stove', 'pew', 'desk', 'plant', 'piano', 'statue'].includes(kind));
    assert.ok(Number.isFinite(yaw));
    assert.ok(roomFor(cx, cz));
    assert.ok(furniture.delete(index(cx, cz)));
  }
  assert.equal(furniture.size, 0);
});
