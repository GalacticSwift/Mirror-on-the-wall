import { CONFIG } from '../config.js';

/** @typedef {{x: number, z: number}} Point */
/** @typedef {{id: string, cols: number, rows: number, cell: number, cells: Uint8Array}} Grid */
/** @typedef {{dist: number, nx: number, nz: number}} Contact */

// Numerical tolerances for an exact endpoint hit and the gap left after sliding.
const EPSILON = 1e-10;
const GAP = 1e-8;

/** @param {Grid} grid */
export function cellAt(grid, x, z) {
  return { cx: Math.floor(x / grid.cell), cz: Math.floor(z / grid.cell) };
}

/** @param {Grid} grid */
export function cellValue(grid, cx, cz) {
  if (cx < 0 || cz < 0 || cx >= grid.cols || cz >= grid.rows) return 1;
  return grid.cells[cz * grid.cols + cx];
}

/** @returns {Point} */
export function cellCentre(cx, cz) {
  return { x: (cx + 0.5) * CONFIG.cell, z: (cz + 0.5) * CONFIG.cell };
}

export function isWalkable(grid, cx, cz) {
  return cellValue(grid, cx, cz) === 0;
}

function clamp(n, min, max) {
  return Math.max(min, Math.min(n, max));
}

/** @param {Grid} grid */
export function isOpen(grid, x, z, radius = 0) {
  const { cell, cols, rows } = grid;
  // Count exact tangency as contact even after rounding world coordinates.
  const r = radius + Number.EPSILON * Math.max(1, Math.abs(x), Math.abs(z));
  if (x <= r || z <= r || x + r >= cols * cell || z + r >= rows * cell) return false;
  for (let cz = Math.floor((z - r) / cell); cz <= Math.floor((z + r) / cell); cz++) {
    for (let cx = Math.floor((x - r) / cell); cx <= Math.floor((x + r) / cell); cx++) {
      if (isWalkable(grid, cx, cz)) continue;
      const dx = x - clamp(x, cx * cell, (cx + 1) * cell);
      const dz = z - clamp(z, cz * cell, (cz + 1) * cell);
      if (dx * dx + dz * dz <= r * r) return false;
    }
  }
  return true;
}

function sweepCorner(qx, qz, ux, uz, r, hit) {
  const across = qx * uz - qz * ux;
  if (Math.abs(across) >= r) return;
  const dist = qx * ux + qz * uz - Math.sqrt(r * r - across * across);
  if (dist < -EPSILON || dist > hit.dist) return;
  hit.dist = Math.max(0, dist);
  hit.nx = (ux * dist - qx) / r;
  hit.nz = (uz * dist - qz) / r;
}

// Sweep the centre against the offset faces and the rounded corners of a cell.
function sweepCell(x, z, ux, uz, r, left, top, size, hit) {
  const right = left + size;
  const bottom = top + size;
  if (ux !== 0) {
    const dist = ((ux > 0 ? left - r : right + r) - x) / ux;
    const atZ = z + dist * uz;
    if (dist >= -EPSILON && dist <= hit.dist && atZ >= top && atZ <= bottom) {
      hit.dist = Math.max(0, dist);
      hit.nx = -Math.sign(ux);
      hit.nz = 0;
      return;
    }
  }
  if (uz !== 0) {
    const dist = ((uz > 0 ? top - r : bottom + r) - z) / uz;
    const atX = x + dist * ux;
    if (dist >= -EPSILON && dist <= hit.dist && atX >= left && atX <= right) {
      hit.dist = Math.max(0, dist);
      hit.nx = 0;
      hit.nz = -Math.sign(uz);
      return;
    }
  }

  sweepCorner(left - x, top - z, ux, uz, r, hit);
  sweepCorner(right - x, top - z, ux, uz, r, hit);
  sweepCorner(left - x, bottom - z, ux, uz, r, hit);
  sweepCorner(right - x, bottom - z, ux, uz, r, hit);
}

/** @returns {Contact|null} */
function firstContact(grid, x, z, dx, dz, radius, length) {
  const { cell, cols, rows } = grid;
  const margin = radius + EPSILON;
  const x0 = Math.max(-1, Math.floor((x + Math.min(0, dx) - margin) / cell));
  const z0 = Math.max(-1, Math.floor((z + Math.min(0, dz) - margin) / cell));
  const x1 = Math.min(cols, Math.floor((x + Math.max(0, dx) + margin) / cell));
  const z1 = Math.min(rows, Math.floor((z + Math.max(0, dz) + margin) / cell));
  const hit = { dist: length + EPSILON, nx: 0, nz: 0 };
  for (let cz = z0; cz <= z1; cz++) {
    for (let cx = x0; cx <= x1; cx++) {
      if (isWalkable(grid, cx, cz)) continue;
      sweepCell(x, z, dx / length, dz / length, radius, cx * cell, cz * cell, cell, hit);
    }
  }
  return hit.nx || hit.nz ? hit : null;
}

/** @param {Grid} grid @returns {Point} */
export function moveCircle(grid, x, z, dx, dz, radius) {
  for (let i = 0; i < grid.cols + grid.rows; i++) {
    const length = Math.hypot(dx, dz);
    if (!length) break;
    const hit = firstContact(grid, x, z, dx, dz, radius, length);
    if (!hit) return { x: x + dx, z: z + dz };
    const { nx, nz, dist } = hit;
    const t = Math.min(1, dist / length);
    x += dx * t + nx * GAP;
    z += dz * t + nz * GAP;
    const tangent = (dz * nx - dx * nz) * (1 - t);
    dx = -nz * tangent;
    dz = nx * tangent;
  }
  return { x, z };
}

/** @param {Grid} grid @returns {(Point & Contact)|null} */
export function raycast(grid, x, z, dirX, dirZ, max) {
  const length = Math.hypot(dirX, dirZ);
  if (!length || max < 0) return null;
  const ux = dirX / length;
  const uz = dirZ / length;
  const sx = Math.sign(ux);
  const sz = Math.sign(uz);
  let { cx, cz } = cellAt(grid, x, z);
  if (cellValue(grid, cx, cz) === 1) return { dist: 0, x, z, nx: 0, nz: 0 };

  const stepX = grid.cell / Math.abs(ux);
  const stepZ = grid.cell / Math.abs(uz);
  let tx = ux ? ((cx + (sx > 0 ? 1 : 0)) * grid.cell - x) / ux : Infinity;
  let tz = uz ? ((cz + (sz > 0 ? 1 : 0)) * grid.cell - z) / uz : Infinity;
  while (Math.min(tx, tz) <= max) {
    const dist = Math.min(tx, tz);
    // At a grid vertex inspect both sharing faces before entering the diagonal cell.
    if (Math.abs(tx - tz) <= EPSILON) {
      if (cellValue(grid, cx, cz + sz) === 1) {
        return { dist, x: x + ux * dist, z: z + uz * dist, nx: 0, nz: -sz };
      }
      if (cellValue(grid, cx + sx, cz) === 1) {
        return { dist, x: x + ux * dist, z: z + uz * dist, nx: -sx, nz: 0 };
      }
    }
    const crossX = tx <= tz;
    if (crossX) {
      cx += sx;
      tx += stepX;
    } else {
      cz += sz;
      tz += stepZ;
    }
    if (cellValue(grid, cx, cz) === 1) {
      return { dist, x: x + ux * dist, z: z + uz * dist, nx: crossX ? -sx : 0, nz: crossX ? 0 : -sz };
    }
  }
  return null;
}

export function lineOfSight(grid, ax, az, bx, bz) {
  const dx = bx - ax;
  const dz = bz - az;
  const { cx, cz } = cellAt(grid, bx, bz);
  return cellValue(grid, cx, cz) !== 1 && !raycast(grid, ax, az, dx, dz, Math.hypot(dx, dz));
}

/** @param {Point} a @param {Point} b */
export function distance(a, b) {
  return Math.hypot(b.x - a.x, b.z - a.z);
}

/** @param {Point} from @param {Point} to */
export function angleTo(from, to) {
  return Math.atan2(from.x - to.x, from.z - to.z);
}

export function angleDiff(a, b) {
  return Math.atan2(Math.sin(a - b), Math.cos(a - b));
}

/** @returns {Point} */
export function forward(yaw) {
  return { x: -Math.sin(yaw), z: -Math.cos(yaw) };
}

/** @param {Point} from @param {Point} to */
export function inCone(from, yaw, to, range, fullAngleDegrees) {
  const dist = distance(from, to);
  return dist <= range && (dist === 0 ||
    Math.abs(angleDiff(angleTo(from, to), yaw)) <= fullAngleDegrees * Math.PI / 360);
}
