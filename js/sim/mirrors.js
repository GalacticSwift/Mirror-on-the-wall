import { CONFIG } from '../config.js';
import {
  angleDiff, cellAt, distance, forward, inCone, isOpen, lineOfSight, moveCircle, raycast,
} from './geometry.js';
import { handlingFactor } from './killers.js';
import { inBase } from './map.js';
import { emit, isActive, isStunned, isWeakened, makeId } from './state.js';

/** @typedef {import('./state.js').State} State */
/** @typedef {import('./state.js').Actor} Actor */
/** @typedef {{x: number, z: number, yaw: number}} Pose */
/** @typedef {Pose & {id: string, kind: 'standing'|'shard', cursed: boolean, ownerId: string}} Mirror */
/** @typedef {Mirror | State['greatMirror']} Glass */

const EPSILON = 1e-9;
const { mirror, passage, relic } = CONFIG;

function inMansion(state, actor) {
  return actor.zone === 'mansion' && isActive(state, actor);
}

// Reject distant points before computing the normal or tracing a ray.
function projection(glass, x, z) {
  if (glass.cursed) return null;
  const dx = x - glass.x;
  const dz = z - glass.z;
  const squared = dx * dx + dz * dz;
  const { range } = mirror[glass.kind ?? 'great'];
  if (squared > range * range + EPSILON) return null;
  const normal = forward(glass.yaw);
  const depth = dx * normal.x + dz * normal.z;
  const minDepth = Math.sqrt(squared) * Math.cos(mirror.cone * Math.PI / 360);
  if (depth <= EPSILON || depth + EPSILON < minDepth) return null;
  return { normal, depth };
}

// End just short of the pane so the Great Mirror's backing wall isn't a blocker.
function clearToGlass(grid, x, z, hitX, hitZ) {
  const dx = hitX - x;
  const dz = hitZ - z;
  return !raycast(grid, x, z, dx, dz, Math.hypot(dx, dz) - EPSILON);
}

/** @param {State} state @param {Glass|'great'} glass @param {number} x @param {number} z */
export function mirrorShows(state, glass, x, z) {
  if (glass === 'great') glass = state.greatMirror;
  return !!projection(glass, x, z) && clearToGlass(state.map.grid, x, z, glass.x, glass.z);
}

function reflects(grid, glass, eye, killer) {
  const point = projection(glass, killer.x, killer.z);
  if (!point) return false;
  const { normal, depth } = point;
  const eyeDepth = (eye.x - glass.x) * normal.x + (eye.z - glass.z) * normal.z;
  if (eyeDepth <= EPSILON) return false;

  // The virtual image is as far behind the pane as the killer is in front.
  const imageX = killer.x - 2 * depth * normal.x;
  const imageZ = killer.z - 2 * depth * normal.z;
  const t = eyeDepth / (eyeDepth + depth);
  const x = eye.x + (imageX - eye.x) * t;
  const z = eye.z + (imageZ - eye.z) * t;
  const halfWidth = mirror[glass.kind ?? 'great'].width / 2;
  return Math.hypot(x - glass.x, z - glass.z) <= halfWidth + EPSILON &&
    clearToGlass(grid, eye.x, eye.z, x, z) && clearToGlass(grid, killer.x, killer.z, x, z);
}

/** @param {State} state @param {Actor} survivor */
export function mirrorView(state, survivor) {
  if (!inMansion(state, survivor) || survivor.side !== 'survivor') return [];
  const view = [];
  const glasses = [state.greatMirror, ...state.mirrors];
  for (const killer of state.actors) {
    if (killer.side !== 'killer' || !inMansion(state, killer)) continue;
    for (const glass of glasses) {
      if (reflects(state.map.grid, glass, survivor, killer)) {
        view.push({ killerId: killer.id, mirrorId: glass.id ?? 'great' });
      }
    }
  }
  return view;
}

function observe(state, glass, killer) {
  const { x, z, id: killerId } = killer;
  if (!mirrorShows(state, glass, x, z)) return;
  const mirrorId = glass.id ?? 'great';
  const until = state.time + mirror.sightingLinger;
  const seen = state.sightings.find(s => s.killerId === killerId && s.mirrorId === mirrorId);
  if (seen) {
    seen.x = x;
    seen.z = z;
    seen.until = until;
  } else {
    state.sightings.push({ killerId, mirrorId, x, z, until });
  }
}

/** @param {State} state @param {number} dt */
export function update(state, dt) {
  const { sightings } = state;
  for (let i = sightings.length - 1; i >= 0; i--) {
    if (sightings[i].until <= state.time) sightings.splice(i, 1);
  }
  for (const actor of state.actors) {
    if (actor.side !== 'killer' || !inMansion(state, actor)) continue;
    observe(state, state.greatMirror, actor);
    for (const glass of state.mirrors) observe(state, glass, actor);
  }
}

/** @param {State} state */
export function visibleKillers(state) {
  const visible = [];
  for (const actor of state.actors) {
    if (actor.side !== 'killer' || !inMansion(state, actor)) continue;
    const killerId = actor.id;
    const reveal = state.reveals.find(r => r.actorId === killerId && r.until > state.time);
    if (reveal) {
      visible.push({ killerId, x: actor.x, z: actor.z, reason: reveal.reason });
      continue;
    }
    let latest = null;
    for (const s of state.sightings) {
      if (s.killerId === killerId && s.until > (latest?.until ?? state.time)) latest = s;
    }
    if (latest) visible.push({ killerId, x: latest.x, z: latest.z, reason: 'mirror' });
  }
  return visible;
}

function connects(grid, a, b) {
  if (a.kind !== 'standing' || b.kind !== 'standing') return false;
  const angle = 2 * passage.facingTolerance + EPSILON;
  const range = passage.maxDistance + EPSILON;
  return (a.x !== b.x || a.z !== b.z) &&
    inCone(a, a.yaw, b, range, angle) && inCone(b, b.yaw, a, range, angle) &&
    lineOfSight(grid, a.x, a.z, b.x, b.z);
}

/** @param {State} state */
export function findPassages(state) {
  const links = [];
  const { mirrors } = state;
  for (let i = 0; i < mirrors.length; i++) {
    const a = mirrors[i];
    if (a.kind !== 'standing') continue;
    for (let j = i + 1; j < mirrors.length; j++) {
      const b = mirrors[j];
      if (connects(state.map.grid, a, b)) links.push({ a: a.id, b: b.id });
    }
  }
  return links;
}

function canHandle(state, actor, kind) {
  return (kind === 'shard' || kind === 'standing') &&
    actor.side === 'survivor' && inMansion(state, actor);
}

function placementProblem(state, actor, pose) {
  if (!canHandle(state, actor, pose.kind)) return 'Cannot place a mirror here';
  const { grid, doors } = state.map;
  const { x, z } = pose;
  const radius = mirror[pose.kind].width / 2;
  if (!isOpen(grid, x, z, radius)) return 'Too close to a wall or furniture';
  if (!lineOfSight(grid, actor.x, actor.z, x, z)) return 'A wall is in the way';
  const { cx, cz } = cellAt(grid, x, z);
  if (doors.some(d => d.cx === cx && d.cz === cz)) return 'Keep the doorway clear';
  if (distance(pose, state.relic) <= radius) return 'Too close to the relic';
  const tooClose = m => distance(pose, m) + EPSILON < mirror.minSpacing;
  if (tooClose(state.greatMirror) || state.mirrors.some(tooClose)) return 'Too close to another mirror';
  return '';
}

/** @param {State} state @param {Actor} actor @param {'standing'|'shard'} kind */
export function mirrorPose(state, actor, kind) {
  const dir = forward(actor.yaw);
  const x = actor.x + dir.x * mirror.placeDistance;
  const z = actor.z + dir.z * mirror.placeDistance;
  const yaw = angleDiff(actor.yaw, Math.PI);
  const pose = { x, z, yaw, kind };
  const reason = placementProblem(state, actor, pose);
  const link = !reason && kind === 'standing' &&
    state.mirrors.find(m => connects(state.map.grid, m, pose));
  return { x, z, yaw, valid: !reason, reason, links: link?.id ?? null };
}

// Item use owns inventory consumption after successful placement.
/** @param {State} state @param {Actor} actor @param {'standing'|'shard'} kind */
export function placeMirror(state, actor, kind) {
  const { valid, x, z, yaw } = mirrorPose(state, actor, kind);
  if (!valid) return false;
  const id = makeId(state, 'mirror');
  state.mirrors.push({ id, kind, x, z, yaw, cursed: false, ownerId: actor.id });
  state.passages = findPassages(state);
  actor.stats.mirrors = (actor.stats.mirrors ?? 0) + 1;
  emit(state, { type: 'mirrorPlaced', actorId: actor.id, mirrorId: id, x, z, zone: actor.zone });
  return true;
}

/** @param {State} state @param {Actor} actor @param {'standing'|'shard'} kind */
export function takeFromGreat(state, actor, kind) {
  if (!canHandle(state, actor, kind) || !inBase(state.map, actor.x, actor.z)) return false;
  const { cost } = mirror[kind];
  if (state.greatMirror.integrity < cost || actor.items[kind] >= CONFIG.items[kind].carry) return false;
  state.greatMirror.integrity -= cost;
  actor.items[kind]++;
  return true;
}

/** @param {State} state */
export function liftDuration(state) {
  return relic.liftAtZero + (relic.liftAtFull - relic.liftAtZero) * state.greatMirror.integrity / 100;
}

/** @param {State} state */
export function baseSpeedFactor(state) {
  return 1 + (relic.baseSpeedAtFull - 1) * state.greatMirror.integrity / 100;
}

/** @param {State} state @param {number} amount */
export function repairGreat(state, amount) {
  const great = state.greatMirror;
  great.integrity = Math.min(100, Math.max(0, great.integrity + amount));
  emit(state, { type: 'greatRepaired', x: great.x, z: great.z, zone: 'mansion' });
}

function killerBlock(state, actor) {
  if (isStunned(state, actor)) return 'You are stunned';
  if (actor.carryingRelic) return 'You are carrying the relic';
  if (isWeakened(state)) return 'The book has silenced you';
  return '';
}

function addPassages(state, actor, choices, blocked) {
  if (!state.passages.length) return;
  if (!blocked && state.time < actor.passageReadyAt) blocked = 'Passage is cooling down';
  const byId = new Map(state.mirrors.map(m => [m.id, m]));
  function add(id, toId) {
    const { x, z } = byId.get(id);
    choices.push({
      kind: 'passage', id, toId, x, z, label: 'Step through the mirror',
      duration: passage.enterTime, priority: blocked ? -1 : 1, blocked,
    });
  }
  for (const { a, b } of state.passages) {
    add(a, b);
    add(b, a);
  }
}

/** @param {State} state @param {Actor} actor */
export function interactions(state, actor) {
  const choices = [];
  if (!inMansion(state, actor)) return choices;
  if (actor.side === 'survivor') {
    for (const { id, x, z, cursed } of state.mirrors) {
      if (cursed) choices.push({
        kind: 'cleanse', id, x, z, label: 'Cleanse the cursed mirror', duration: mirror.cleanse,
      });
    }
    return choices;
  }

  const blocked = killerBlock(state, actor);
  const handling = handlingFactor(state, actor);
  const great = state.greatMirror;
  const cooling = state.time < great.sabotageReadyAt[actor.id];
  choices.push({
    kind: 'sabotage', id: 'great', x: great.x, z: great.z, label: 'Sabotage the Great Mirror',
    duration: mirror.greatSabotage / handling, blocked: blocked || (cooling ? 'Sabotage is cooling down' : ''),
  });
  for (const { id, x, z, cursed } of state.mirrors) {
    if (!cursed) choices.push({
      kind: 'curse', id, x, z, label: 'Curse the mirror',
      duration: mirror.sabotage / handling, priority: 0, blocked,
    });
  }
  addPassages(state, actor, choices, blocked);
  return choices;
}

function usePassage(state, actor, fromId, toId) {
  const exit = state.mirrors.find(m => m.id === toId);
  const dir = forward(exit.yaw);
  const { radius } = CONFIG.killer;
  // A passage can cross furniture. Stop short if it occupies the landing.
  const { x, z } = moveCircle(state.map.grid, exit.x, exit.z, dir.x * 2 * radius, dir.z * 2 * radius, radius);
  actor.x = x;
  actor.z = z;
  actor.yaw = exit.yaw;
  actor.passageReadyAt = state.time + passage.cooldown;
  emit(state, { type: 'passageUsed', actorId: actor.id, fromId, toId, x, z, zone: actor.zone });
}

function sabotageGreat(state, actor) {
  const great = state.greatMirror;
  great.integrity = Math.max(0, great.integrity - mirror.greatSabotageLoss);
  great.sabotageReadyAt[actor.id] = state.time + mirror.greatSabotageCooldown;
  emit(state, { type: 'greatSabotaged', actorId: actor.id, x: great.x, z: great.z, zone: actor.zone });
}

/** @param {State} state @param {Actor} actor @param {{kind: string, id: string, toId?: string}} interaction */
export function complete(state, actor, interaction) {
  const { kind, id, toId } = interaction;
  // A curse, cooldown or book reading can change while the actor holds E.
  const current = interactions(state, actor).find(i =>
    i.kind === kind && i.id === id && (!toId || i.toId === toId));
  if (!current || current.blocked) return;
  if (kind === 'passage') {
    usePassage(state, actor, id, current.toId);
    return;
  }
  if (kind === 'sabotage') {
    sabotageGreat(state, actor);
  } else {
    const glass = state.mirrors.find(m => m.id === id);
    glass.cursed = kind === 'curse';
    const type = glass.cursed ? 'mirrorCursed' : 'mirrorCleansed';
    emit(state, { type, actorId: actor.id, mirrorId: id, x: glass.x, z: glass.z, zone: actor.zone });
  }
  const stat = kind === 'cleanse' ? 'cleansed' : 'sabotages';
  actor.stats[stat] = (actor.stats[stat] ?? 0) + 1;
}
