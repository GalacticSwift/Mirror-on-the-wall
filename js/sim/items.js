import { CONFIG } from '../config.js';
import {
  angleTo, cellAt, cellCentre, cellValue, distance, forward, inCone, isOpen, isWalkable,
  lineOfSight, raycast,
} from './geometry.js';
import { inBase, inLair } from './map.js';
import { mirrorPose, placeMirror, repairGreat, takeFromGreat } from './mirrors.js';
import { createMaze } from './pocketRoom.js';
import {
  dropRelic, emit, gridOf, isActive, isRooted, isStunned, killers, makeId, stun,
} from './state.js';

/** @typedef {import('./state.js').State} State */
/** @typedef {import('./state.js').Actor} Actor */
/** @typedef {{x: number, z: number, yaw: number, valid: boolean, reason: string}} ItemPose */

const TRAP_SPACING = 1;
const TRAP_SIZE = 0.45; // keeps the iron ring out of walls and furniture
const PLINTH_CLEARANCE = 3;
const EXIT_REACH = 1;
// A killer enters a fake door when at least this share of their movement is towards the wall
// (within 60 degrees of straight at it), so walking past or weaving never counts.
const APPROACH_SHARE = 0.5;
const APPROACH_SPEED = 0.1; // ignores the tiny nudges of a body resting against a wall

function canAct(state, actor) {
  return state.phase !== 'over' && actor.side === 'survivor' &&
    isActive(state, actor) && actor.zone === 'mansion';
}

function emitAt(state, type, place, details) {
  const { x, z, zone = 'mansion' } = place;
  emit(state, { type, x, z, zone, ...details });
}

function count(actor, stat) {
  actor.stats[stat] = (actor.stats[stat] ?? 0) + 1;
}

// --- shop ---

/** Whole dollars, after the class discount. @param {Actor} actor @param {string} itemKey */
export function priceFor(actor, itemKey) {
  const share = CONFIG.survivors[actor.cls]?.discount?.[itemKey] ?? 1;
  return Math.round(CONFIG.items[itemKey].price * share);
}

function buyProblem(state, actor, key) {
  if (!Object.hasOwn(CONFIG.items, key)) return 'There is no such item';
  if (!canAct(state, actor)) return 'You cannot shop now';
  if (!inBase(state.map, actor.x, actor.z)) return 'You can only shop in the base';
  const { carry, perMatch, uses = 1 } = CONFIG.items[key];
  if (actor.bought[key] >= perMatch) return `You can only buy ${perMatch} per match`;
  if (actor.items[key] + uses > carry) return 'You cannot carry any more';
  if (state.greatMirror.integrity < CONFIG.mirror[key]?.cost) return 'The Great Mirror is too weak';
  if (actor.money < priceFor(actor, key)) return 'Not enough money';
  return '';
}

/** @param {State} state @param {Actor} actor @param {string} itemKey */
export function canBuy(state, actor, itemKey) {
  const reason = buyProblem(state, actor, itemKey);
  return { ok: !reason, reason };
}

// Mirrors are broken off the Great Mirror, everything else is bought with money.
function obtain(state, actor, key) {
  if (CONFIG.mirror[key]) return takeFromGreat(state, actor, key);
  actor.money -= priceFor(actor, key);
  actor.items[key] += CONFIG.items[key].uses ?? 1;
  return true;
}

/** @param {State} state @param {Actor} actor @param {string} itemKey @returns {boolean} */
export function buy(state, actor, itemKey) {
  let { reason } = canBuy(state, actor, itemKey);
  if (!reason && !obtain(state, actor, itemKey)) reason = 'You cannot take that now';
  if (reason) {
    emitAt(state, 'buyFailed', actor, { actorId: actor.id, item: itemKey, reason });
    return false;
  }
  actor.bought[itemKey]++;
  if (!actor.items[actor.selected]) actor.selected = itemKey;
  emitAt(state, 'bought', actor, { actorId: actor.id, item: itemKey });
  return true;
}

// --- placing ---

function isDoorway(map, { x, z }) {
  const { cx, cz } = cellAt(map.grid, x, z);
  return map.doors.some(d => d.cx === cx && d.cz === cz);
}

function isLairDoorway(map, { x, z }) {
  const { cell } = CONFIG;
  return isDoorway(map, { x, z }) && (inLair(map, x - cell, z) || inLair(map, x + cell, z) ||
    inLair(map, x, z - cell) || inLair(map, x, z + cell));
}

function ahead(actor, metres) {
  const dir = forward(actor.yaw);
  return { x: actor.x + dir.x * metres, z: actor.z + dir.z * metres, yaw: actor.yaw };
}

function trapProblem(state, actor, pose) {
  const { map } = state;
  if (!canAct(state, actor)) return 'You cannot place that here';
  if (!isOpen(map.grid, pose.x, pose.z, TRAP_SIZE)) return 'Needs open floor';
  if (!lineOfSight(map.grid, actor.x, actor.z, pose.x, pose.z)) return 'A wall is in the way';
  if (isLairDoorway(map, pose)) return 'Not in the doorway of the lair';
  if (distance(map.relicHome, pose) <= PLINTH_CLEARANCE) return 'Too close to the relic\'s plinth';
  if (state.traps.some(t => t.armed && distance(t, pose) < TRAP_SPACING)) return 'Too close to another trap';
  return '';
}

function trapPose(state, actor) {
  const pose = ahead(actor, CONFIG.items.trap.placeDistance);
  return { pose, reason: trapProblem(state, actor, pose) };
}

// `front` and `wall` are the centres of the floor cell before the face and the wall cell behind it.
function doorProblem(state, actor, pose, front, wall) {
  const { map } = state;
  const { grid, greatMirror } = map;
  const floor = cellAt(grid, front.x, front.z);
  const solid = cellAt(grid, wall.x, wall.z);
  if (!isWalkable(grid, floor.cx, floor.cz) || cellValue(grid, solid.cx, solid.cz) !== 1) {
    return 'Needs a clear stretch of wall';
  }
  const mirrorSpan = (CONFIG.mirror.great.width + grid.cell) / 2;
  if (distance(greatMirror, pose) < mirrorSpan) return 'The Great Mirror hangs there';
  if (inBase(map, front.x, front.z)) return 'Not in the base';
  if (inLair(map, front.x, front.z)) return 'Not in the lair';
  // One cell either way along the wall is the 2 m that must hold no doorway.
  const alongX = front.z - wall.z;
  const alongZ = front.x - wall.x;
  const beside = [-1, 1].map(s => ({ x: wall.x + s * alongX, z: wall.z + s * alongZ }));
  if ([front, ...beside].some(p => isDoorway(map, p))) return 'Too close to a real doorway';
  if (state.fakeDoors.some(d => !d.used && distance(d, pose) < grid.cell / 2)) {
    return 'There is already a door there';
  }
  return '';
}

function doorPose(state, actor) {
  const { grid } = state.map;
  const { placeDistance } = CONFIG.items.fakeDoor;
  const pose = ahead(actor, placeDistance);
  if (!canAct(state, actor)) return { pose, reason: 'You cannot place that here' };
  const dir = forward(actor.yaw);
  const hit = raycast(grid, actor.x, actor.z, dir.x, dir.z, placeDistance);
  if (!hit) return { pose, reason: 'Face a wall within reach' };
  const half = grid.cell / 2;
  const { cx, cz } = cellAt(grid, hit.x + hit.nx * half, hit.z + hit.nz * half);
  const front = cellCentre(cx, cz);
  const wall = { x: front.x - hit.nx * grid.cell, z: front.z - hit.nz * grid.cell };
  pose.x = front.x - hit.nx * half;
  pose.z = front.z - hit.nz * half;
  pose.yaw = angleTo(pose, front);
  return { pose, reason: doorProblem(state, actor, pose, front, wall) };
}

/** Where a trap or fake door would go. @param {State} state @param {Actor} actor @returns {ItemPose} */
export function itemPose(state, actor, itemKey) {
  const { pose, reason } =
    itemKey === 'trap' ? trapPose(state, actor)
    : itemKey === 'fakeDoor' ? doorPose(state, actor)
    : { pose: ahead(actor, 0), reason: 'That cannot be placed' };
  return { ...pose, valid: !reason, reason };
}

// --- using: each returns why it was refused, or '' once it has taken effect ---

function strike(state, actor, key) {
  if (state.phase !== 'match') return 'Save it for the hunt';
  const { range, cone, stun: seconds } = CONFIG.items[key];
  const grid = gridOf(state, actor);
  let target = null;
  for (const killer of killers(state)) {
    if (killer.zone !== actor.zone || !isActive(state, killer)) continue;
    if (!inCone(actor, actor.yaw, killer, range, cone)) continue;
    if (!lineOfSight(grid, actor.x, actor.z, killer.x, killer.z)) continue;
    if (!target || distance(actor, killer) < distance(actor, target)) target = killer;
  }
  if (target && stun(state, target, seconds, actor.id)) {
    count(actor, 'stuns');
    count(target, 'stunned');
  }
  return '';
}

function heal(state, actor, key) {
  if (actor.hp >= actor.maxHp) return 'You are already at full health';
  actor.hp = Math.min(actor.maxHp, actor.hp + CONFIG.items[key].heal);
  return '';
}

function mend(state, actor, key) {
  if (!inBase(state.map, actor.x, actor.z)) return 'You can only use that in the base';
  if (state.greatMirror.integrity >= 100) return 'The Great Mirror is already whole';
  repairGreat(state, CONFIG.items[key].repair);
  return '';
}

function setMirror(state, actor, key) {
  const { valid, reason } = mirrorPose(state, actor, key);
  if (valid && placeMirror(state, actor, key)) return '';
  return reason || 'You cannot place that here';
}

function setTrap(state, actor, key) {
  const { x, z, valid, reason } = itemPose(state, actor, key);
  if (!valid) return reason;
  state.traps.push({ id: makeId(state, 'trap'), x, z, ownerId: actor.id, armed: true });
  emitAt(state, 'trapPlaced', { x, z }, { actorId: actor.id });
  return '';
}

function setFakeDoor(state, actor, key) {
  const { x, z, yaw, valid, reason } = itemPose(state, actor, key);
  if (!valid) return reason;
  // The map's own doors are 'door0', 'door1', ..., so the prefix must differ.
  state.fakeDoors.push({ id: makeId(state, 'fake'), x, z, yaw, ownerId: actor.id, used: false });
  emitAt(state, 'fakeDoorPlaced', { x, z }, { actorId: actor.id });
  return '';
}

const USES = {
  salt: strike, dagger: strike, medkit: heal, glue: mend,
  shard: setMirror, standing: setMirror, trap: setTrap, fakeDoor: setFakeDoor,
};

function spend(actor, key) {
  actor.items[key]--;
  if (actor.items[key] > 0) return;
  actor.selected = CONFIG.itemOrder.find(k => actor.items[k] > 0) ?? null;
}

/** @param {State} state @param {Actor} actor @returns {boolean} */
export function useSelected(state, actor) {
  if (!canAct(state, actor)) return false;
  const { id: actorId, selected: item } = actor;
  const reason = actor.items[item] > 0 ? USES[item](state, actor, item) : 'Your hands are empty';
  if (reason) {
    emitAt(state, 'itemFailed', actor, { actorId, item, reason });
    return false;
  }
  spend(actor, item);
  emitAt(state, 'itemUsed', actor, { actorId, item });
  return true;
}

// --- traps and fake doors at work ---

function isFree(state, killer) {
  return killer.zone === 'mansion' && !isStunned(state, killer) && !isRooted(state, killer);
}

function springTrap(state, killer) {
  if (!isFree(state, killer)) return;
  const { radius, root, reveal } = CONFIG.items.trap;
  const trap = state.traps.find(t => t.armed && distance(t, killer) <= radius);
  if (!trap) return;
  trap.armed = false;
  killer.rootUntil = state.time + root;
  killer.channel = null;
  state.reveals.push({ actorId: killer.id, until: state.time + reveal, reason: 'trap' });
  emitAt(state, 'trapSprung', trap, { actorId: trap.ownerId, targetId: killer.id });
}

function walksInto(killer, door) {
  if (door.used || distance(killer, door) > CONFIG.items.fakeDoor.trigger) return false;
  const normal = forward(door.yaw);
  const depth = (killer.x - door.x) * normal.x + (killer.z - door.z) * normal.z;
  const approach = -(killer.vx * normal.x + killer.vz * normal.z);
  return depth > 0 && approach >= APPROACH_SPEED &&
    approach >= APPROACH_SHARE * Math.hypot(killer.vx, killer.vz);
}

function relocate(killer, zone, { x, z, yaw }) {
  Object.assign(killer, { zone, x, z, yaw, vx: 0, vz: 0, moving: false });
}

function enterFakeDoor(state, killer) {
  if (!isFree(state, killer)) return;
  const door = state.fakeDoors.find(d => walksInto(killer, d));
  if (!door) return;
  const maze = createMaze(state.rng, door.id);
  state.zones[maze.id] = maze;
  door.used = true;
  dropRelic(state, killer);
  killer.channel = null;
  killer.mazeReturn = { x: killer.x, z: killer.z, yaw: door.yaw };
  relocate(killer, maze.id, maze.entry);
  emitAt(state, 'mazeEntered', { x: door.x, z: door.z }, { actorId: door.ownerId, targetId: killer.id });
}

function leaveMaze(state, killer) {
  const zone = state.zones[killer.zone];
  if (zone?.kind !== 'maze' || distance(killer, zone.exit) > EXIT_REACH) return;
  relocate(killer, 'mansion', killer.mazeReturn);
  killer.mazeReturn = null;
  killer.channel = null;
  delete state.zones[zone.id];
  emitAt(state, 'mazeEscaped', killer, { actorId: killer.id });
}

/** @param {State} state @param {number} dt */
export function update(state, dt) {
  if (state.phase !== 'match') return;
  for (const killer of killers(state)) {
    leaveMaze(state, killer);
    springTrap(state, killer);
    enterFakeDoor(state, killer);
  }
}
