import { CONFIG } from '../config.js';
import { distance, inCone, lineOfSight } from './geometry.js';
import { findPath } from './path.js';
import { emit, isActive, killers, stun } from './state.js';

/** @typedef {import('./state.js').State} State */
/** @typedef {import('./state.js').Actor} Actor */

/** @param {State} state @param {Actor} survivor */
export function taskSpeedFactor(state, survivor) {
  return CONFIG.survivors[survivor.cls].taskSpeed ?? 1;
}

function revealKillers(state, until) {
  for (const killer of killers(state)) {
    if (killer.zone === 'mansion') {
      state.reveals.push({ actorId: killer.id, until, reason: 'eye' });
    }
  }
}

function nearestPart(state, survivor) {
  let nearest = null;
  let shortest = Infinity;
  for (const part of state.parts) {
    if (part.destroyed) continue;
    const path = findPath(state.map.grid, survivor, part, { radius: CONFIG.survivor.radius });
    if (!path) continue;
    let length = 0;
    let from = survivor;
    for (const point of path) {
      length += distance(from, point);
      from = point;
    }
    if (length < shortest) {
      shortest = length;
      nearest = part;
    }
  }
  return nearest;
}

function shove(state, survivor, ability) {
  const { x, z, yaw, zone } = survivor;
  let target = null;
  for (const killer of killers(state)) {
    if (killer.zone !== zone || !isActive(state, killer)) continue;
    if (!inCone(survivor, yaw, killer, ability.range, ability.cone)) continue;
    if (!lineOfSight(state.map.grid, x, z, killer.x, killer.z)) continue;
    if (!target || distance(survivor, killer) < distance(survivor, target)) target = killer;
  }
  if (!target || !stun(state, target, ability.stun, survivor.id)) return false;
  survivor.stats.stuns = (survivor.stats.stuns ?? 0) + 1;
  target.stats.stunned = (target.stats.stunned ?? 0) + 1;
  return true;
}

/** @param {State} state @param {Actor} survivor @returns {boolean} */
export function useAbility(state, survivor) {
  if (state.phase !== 'match' || survivor.side !== 'survivor' || !isActive(state, survivor) ||
      survivor.zone !== 'mansion' || state.time < survivor.abilityReadyAt) return false;

  const { cls, id, x, z, zone } = survivor;
  const { ability } = CONFIG.survivors[cls];
  let cooldown = ability.cooldown;
  switch (cls) {
    case 'seer':
      revealKillers(state, state.time + ability.duration);
      break;
    case 'scavenger': {
      const part = nearestPart(state, survivor);
      if (!part) return false;
      survivor.partHint = { partId: part.id, until: state.time + ability.duration };
      break;
    }
    case 'vigilante':
      if (!shove(state, survivor, ability)) cooldown /= 2;
      break;
    case 'warden':
      state.baseSealedUntil = state.time + ability.duration;
      break;
    default:
      return false;
  }

  survivor.abilityReadyAt = state.time + cooldown;
  emit(state, { type: 'ability', actorId: id, ability: cls, x, z, zone });
  return true;
}
