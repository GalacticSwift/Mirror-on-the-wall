import { CONFIG } from '../config.js';
import { distance, inCone, lineOfSight } from './geometry.js';
import { hearingRange, isDisguised, partIntact, showsOutline, sightRange } from './killers.js';
import { gridOf, isActive } from './state.js';

/** @typedef {import('./state.js').State} State */
/** @typedef {import('./state.js').Actor} Actor */

// The contract specifies one second, with no separate setting in CONFIG.
const NOISE_LIFETIME = 1;

/** @param {State} state @param {Actor} survivor */
export function warningFor(state, survivor) {
  let nearest = Infinity;
  let killerId = null;
  for (const actor of state.actors) {
    if (actor.side !== 'killer' || actor.zone !== survivor.zone || !isActive(state, actor)) continue;
    if (isDisguised(state, actor) && partIntact(state, actor, 'skin')) continue;
    const d = distance(survivor, actor);
    if (d < nearest) {
      nearest = d;
      killerId = actor.id;
    }
  }

  const { heartbeatRange, bpmFar, bpmNear, distortionRange, distortionFull, footstepRange } = CONFIG.warnings;
  const bpm = nearest > heartbeatRange ? 0
    : bpmFar + (bpmNear - bpmFar) * (1 - nearest / heartbeatRange);
  const distortion = (distortionRange - nearest) / (distortionRange - distortionFull);
  return {
    distance: nearest, killerId, bpm,
    distortion: Math.min(1, Math.max(0, distortion)),
    footsteps: Math.max(0, 1 - nearest / footstepRange),
  };
}

/** @param {State} state @param {Actor} viewer @param {Actor} target */
export function canSee(state, viewer, target) {
  if (viewer.zone !== target.zone || !isActive(state, viewer) || !isActive(state, target)) return false;
  let range = CONFIG.killer.sight;
  if (viewer.side === 'killer') {
    range = sightRange(state, viewer);
  } else if (target.side === 'killer' && !isDisguised(state, target)) {
    if (!showsOutline(state, target)) return false;
    range = CONFIG.warnings.footstepRange;
  }
  return inCone(viewer, viewer.yaw, target, range, CONFIG.killer.sightCone) &&
    lineOfSight(gridOf(state, viewer), viewer.x, viewer.z, target.x, target.z);
}

/** @param {State} state @param {Actor} killer */
export function hears(state, killer) {
  if (killer.side !== 'killer' || killer.zone !== 'mansion' || !isActive(state, killer)) return [];
  const range = hearingRange(state, killer);
  if (range <= 0) return [];
  return state.noises.filter(n => n.until > state.time && distance(n, killer) <= range);
}

function noisy(state, actor) {
  if (actor.sprinting) return true;
  if (!actor.channel) return false;
  const { kind, id } = actor.channel;
  if (kind === 'task' || kind === 'part' || kind === 'book') return true;
  if (!id) return false;
  return id === state.book.lecternId || state.tasks.some(t => t.id === id) ||
    state.parts.some(p => p.id === id);
}

/** @param {State} state @param {number} dt */
export function update(state, dt) {
  const { noises, time } = state;
  for (let i = noises.length - 1; i >= 0; i--) {
    if (noises[i].until <= time) noises.splice(i, 1);
  }
  for (const actor of state.actors) {
    if (actor.side !== 'survivor' || actor.zone !== 'mansion' || !isActive(state, actor)) continue;
    if (!noisy(state, actor)) continue;
    const noise = noises.find(n => n.actorId === actor.id);
    if (noise) {
      noise.x = actor.x;
      noise.z = actor.z;
      noise.until = time + NOISE_LIFETIME;
    } else {
      noises.push({ actorId: actor.id, x: actor.x, z: actor.z, until: time + NOISE_LIFETIME });
    }
  }
}
