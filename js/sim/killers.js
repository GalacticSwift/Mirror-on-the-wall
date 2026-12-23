import { CONFIG } from '../config.js';
import { cellAt, distance, forward, isOpen, lineOfSight } from './geometry.js';
import { inBase } from './map.js';
import { findPath } from './path.js';
import {
  emit, getActor, isActive, isRooted, isStunned, isWeakened, killers, livingSurvivors, makeId,
} from './state.js';

/** @typedef {import('./state.js').State} State */
/** @typedef {import('./state.js').Actor} Actor */

const DISGUISE_ISOLATION = 15;

/** @param {State} state @param {Actor} killer @param {string} type */
export function partIntact(state, killer, type) {
  return !state.parts.some(p => p.ownerId === killer.id && p.type === type && p.destroyed);
}

function partFactor(state, killer, key) {
  const { parts } = CONFIG.killers[killer.cls];
  let factor = 1;
  for (const part of state.parts) {
    if (part.ownerId === killer.id && part.destroyed) factor *= parts[part.type]?.[key] ?? 1;
  }
  return factor;
}

function inFrenzy(state, killer) {
  return killer.cls === 'butcher' && state.time < killer.abilityUntil && !isWeakened(state);
}

export function speedFactor(state, killer) {
  const frenzy = inFrenzy(state, killer) ? CONFIG.killers.butcher.ability.speed : 1;
  return partFactor(state, killer, 'speed') * frenzy;
}

export function damageFor(state, killer) {
  return CONFIG.killers[killer.cls].damage * partFactor(state, killer, 'damage');
}

export function attackCooldownFor(state, killer) {
  const frenzy = inFrenzy(state, killer) ? CONFIG.killers.butcher.ability.attackCooldown : 1;
  return CONFIG.killer.attackCooldown * partFactor(state, killer, 'attackCooldown') * frenzy;
}

export function handlingFactor(state, killer) {
  return partFactor(state, killer, 'handling');
}

function rangeFor(state, killer, key) {
  const range = CONFIG.killer[key] * partFactor(state, killer, key);
  return Number.isFinite(range) ? Math.max(0, range) : 0;
}

export function sightRange(state, killer) {
  return rangeFor(state, killer, 'sight');
}

export function hearingRange(state, killer) {
  return rangeFor(state, killer, 'hearing');
}

export function showsOutline(state, killer) {
  return killer.cls === 'phantom' && !partIntact(state, killer, 'shroud');
}

function placementProblem(state, killer, x, z) {
  const { map, parts } = state;
  if (killer.zone !== 'mansion') return 'Outside the mansion';
  if (!isOpen(map.grid, x, z)) return 'Needs open floor';
  if (inBase(map, x, z)) return 'Inside the base';
  const { cx, cz } = cellAt(map.grid, x, z);
  if (map.doors.some(d => d.cx === cx && d.cz === cz)) return 'In a doorway';
  if (!lineOfSight(map.grid, killer.x, killer.z, x, z)) return 'Behind a wall';
  if (parts.some(p => p.ownerId === killer.id && distance(p, { x, z }) < CONFIG.killer.minPartSpacing)) {
    return 'Too close to another part';
  }
  return '';
}

/** @param {State} state @param {Actor} killer */
export function partPose(state, killer) {
  const { yaw } = killer;
  const dir = forward(yaw);
  const x = killer.x + dir.x * CONFIG.cell / 2;
  const z = killer.z + dir.z * CONFIG.cell / 2;
  const reason = placementProblem(state, killer, x, z);
  return { x, z, yaw, valid: !reason, reason };
}

function partEvent(state, type, actor, part) {
  const { id, ownerId, x, z } = part;
  emit(state, { type, actorId: actor.id, partId: id, ownerId, part: part.type, x, z, zone: actor.zone });
}

/** @param {State} state @param {Actor} killer @param {string} type @returns {boolean} */
export function placePart(state, killer, type) {
  if (state.phase !== 'placement' || killer.side !== 'killer' || !isActive(state, killer)) return false;
  if (!Object.hasOwn(CONFIG.killers[killer.cls].parts, type)) return false;
  if (state.parts.some(p => p.ownerId === killer.id && p.type === type)) return false;
  const { x, z, valid } = partPose(state, killer);
  if (!valid) return false;
  const part = { id: makeId(state, 'part'), ownerId: killer.id, type, x, z, destroyed: false };
  state.parts.push(part);
  partEvent(state, 'partPlaced', killer, part);
  return true;
}

function canDestroy(state, actor) {
  return state.phase === 'match' && actor.side === 'survivor' &&
    actor.zone === 'mansion' && isActive(state, actor);
}

/** @param {State} state @param {Actor} actor */
export function interactions(state, actor) {
  if (!canDestroy(state, actor)) return [];
  return state.parts.filter(p => !p.destroyed).map(part => {
    const owner = CONFIG.killers[getActor(state, part.ownerId).cls];
    const label = `Destroy the ${owner.name}'s ${owner.parts[part.type].name}`;
    return { kind: 'part', id: part.id, x: part.x, z: part.z, label, duration: CONFIG.part.destroy };
  });
}

function heldPart(state, actor, interaction) {
  if (interaction?.kind !== 'part' || !canDestroy(state, actor)) return null;
  return state.parts.find(p => p.id === interaction.id && !p.destroyed);
}

export function complete(state, actor, interaction) {
  const part = heldPart(state, actor, interaction);
  if (!part) return;
  part.destroyed = true;
  actor.stats.parts = (actor.stats.parts ?? 0) + 1;
  partEvent(state, 'partDestroyed', actor, part);
}

function checkPartChannel(state, actor) {
  const part = heldPart(state, actor, actor.channel);
  if (actor.attackingPartId === part?.id) return;
  if (part) {
    actor.attackingPartId = part.id;
    partEvent(state, 'partAttacked', actor, part);
  } else {
    delete actor.attackingPartId;
  }
}

// The last usable point is at full range or just before a cell boundary,
// an offset solid face, or a rounded corner. Sampling can miss a narrow gap.
function dashDistances(grid, killer, dir, max) {
  const { radius } = CONFIG.killer;
  const stops = [max];
  const gap = 1e-8; // isOpen treats exact contact as blocked.
  function add(dist) {
    if (dist <= max && dist - gap > CONFIG.cell) stops.push(dist - gap);
  }

  function faces(start, direction) {
    const end = start + direction * max;
    const first = Math.ceil((Math.min(start, end) - radius) / grid.cell);
    const last = Math.floor((Math.max(start, end) + radius) / grid.cell);
    const offsets = [];
    for (let i = first; i <= last; i++) {
      const offset = i * grid.cell - start;
      offsets.push(offset);
      if (!direction) continue;
      add(offset / direction);
      add((offset - Math.sign(direction) * radius) / direction);
    }
    return offsets;
  }

  const xs = faces(killer.x, dir.x);
  const zs = faces(killer.z, dir.z);
  for (const dx of xs) {
    for (const dz of zs) {
      const across = dx * dir.z - dz * dir.x;
      if (Math.abs(across) > radius) continue;
      const along = dx * dir.x + dz * dir.z;
      add(along - Math.sqrt(radius * radius - across * across));
    }
  }
  return stops.sort((a, b) => b - a);
}

function dash(state, killer, max) {
  const { grid } = state.map;
  const { radius } = CONFIG.killer;
  const dir = forward(killer.yaw);
  // Keep cardinal dashes on the same side of an exact grid boundary.
  if (Math.abs(dir.x) < Number.EPSILON) dir.x = 0;
  if (Math.abs(dir.z) < Number.EPSILON) dir.z = 0;
  for (const dist of dashDistances(grid, killer, dir, max)) {
    if (dist <= CONFIG.cell) break;
    const x = killer.x + dir.x * dist;
    const z = killer.z + dir.z * dist;
    if (!isOpen(grid, x, z, radius)) continue;
    if (state.time < state.baseSealedUntil && inBase(state.map, x, z)) continue;
    if (!findPath(grid, killer, { x, z }, { radius })) continue;
    killer.x = x;
    killer.z = z;
    return true;
  }
  return false;
}

function scream(state, killer, ability) {
  const range = ability.range * partFactor(state, killer, 'abilityRange');
  for (const survivor of livingSurvivors(state)) {
    if (survivor.zone !== killer.zone || distance(killer, survivor) > range) continue;
    state.reveals.push({ actorId: survivor.id, until: state.time + ability.reveal, reason: 'scream' });
    survivor.blurUntil = state.time + ability.blur;
  }
}

function disguise(state, killer, ability) {
  const candidates = livingSurvivors(state).filter(s => s.zone === killer.zone);
  if (!candidates.length) return false;
  const isolated = candidates.filter(s => candidates.every(other =>
    other === s || distance(s, other) > DISGUISE_ISOLATION));
  killer.disguiseAs = state.rng.pick(isolated.length ? isolated : candidates).id;
  killer.disguiseUntil = state.time + ability.duration * partFactor(state, killer, 'abilityDuration');
  // An attack already cooling down when disguise starts must not break it.
  killer.disguiseAttackReadyAt = killer.attackReadyAt;
  return true;
}

export function isDisguised(state, killer) {
  return killer.cls === 'doppelganger' && killer.disguiseAs != null &&
    state.time < killer.disguiseUntil && !isStunned(state, killer) && !isWeakened(state);
}

export function endDisguise(state, killer) {
  killer.disguiseAs = null;
  killer.disguiseUntil = 0;
  delete killer.disguiseAttackReadyAt;
}

/** @param {State} state @param {Actor} killer @returns {boolean} */
export function useAbility(state, killer) {
  if (state.phase !== 'match' || killer.side !== 'killer' || !isActive(state, killer) ||
      killer.zone !== 'mansion' || killer.carryingRelic || state.relic.carrierId === killer.id ||
      isStunned(state, killer) || isRooted(state, killer) || isWeakened(state) ||
      state.time < killer.abilityReadyAt) return false;

  const { ability } = CONFIG.killers[killer.cls];
  switch (killer.cls) {
    case 'phantom':
      if (!dash(state, killer, ability.distance)) return false;
      break;
    case 'butcher':
      killer.abilityUntil = state.time + ability.duration * partFactor(state, killer, 'abilityDuration');
      break;
    case 'banshee':
      scream(state, killer, ability);
      break;
    case 'doppelganger':
      if (!disguise(state, killer, ability)) return false;
      break;
    default:
      return false;
  }

  killer.abilityReadyAt = state.time + ability.cooldown;
  const { id, cls, x, z, zone } = killer;
  emit(state, { type: 'ability', actorId: id, ability: cls, x, z, zone });
  return true;
}

/** @param {State} state @param {number} dt */
export function update(state, dt) {
  state.reveals = state.reveals.filter(r => r.until > state.time);
  for (const actor of state.actors) {
    if (actor.side === 'survivor') checkPartChannel(state, actor);
  }
  for (const killer of killers(state)) {
    if (isWeakened(state) && killer.cls === 'butcher') killer.abilityUntil = 0;
    if (killer.disguiseAs == null) continue;
    if (state.time >= killer.disguiseUntil || isStunned(state, killer) || isWeakened(state) ||
        killer.attackReadyAt > killer.disguiseAttackReadyAt) {
      endDisguise(state, killer);
    }
  }
}
