import { CONFIG } from '../config.js';
import { distance, inCone, lineOfSight } from './geometry.js';
import { attackCooldownFor, damageFor } from './killers.js';
import { sendToPurgatory } from './purgatory.js';
import { emit, getActor, gridOf, isActive, isStunned, livingSurvivors } from './state.js';

/** @typedef {import('./state.js').State} State */
/** @typedef {import('./state.js').Actor} Actor */

function targetInReach(state, killer) {
  const { attackRange, attackCone } = CONFIG.killer;
  let target = null;
  for (const survivor of livingSurvivors(state)) {
    if (survivor.zone !== killer.zone) continue;
    if (!inCone(killer, killer.yaw, survivor, attackRange, attackCone)) continue;
    if (!lineOfSight(gridOf(state, killer), killer.x, killer.z, survivor.x, survivor.z)) continue;
    if (!target || distance(killer, survivor) < distance(killer, target)) target = survivor;
  }
  return target;
}

/** @param {State} state @param {Actor} killer */
export function attack(state, killer) {
  if (state.phase !== 'match' || killer.side !== 'killer' || !isActive(state, killer)) return false;
  if (killer.carryingRelic || isStunned(state, killer) || state.time < killer.attackReadyAt) return false;
  killer.attackReadyAt = state.time + attackCooldownFor(state, killer);
  if (killer.cls === 'doppelganger') {
    killer.disguiseAs = null;
    killer.disguiseUntil = killer.abilityUntil = 0;
  }
  const { id, x, z, zone } = killer;
  emit(state, { type: 'swing', actorId: id, x, z, zone });
  const target = targetInReach(state, killer);
  if (!target) return false;
  return damage(state, target, damageFor(state, killer), id);
}

/** @param {State} state @param {Actor} survivor @param {number} amount @param {string} killerId */
export function damage(state, survivor, amount, killerId) {
  if (survivor.side !== 'survivor' || !isActive(state, survivor)) return false;
  if (!Number.isFinite(amount) || amount <= 0) return false;
  const killer = getActor(state, killerId);
  if (killer?.side !== 'killer' || killer.zone !== survivor.zone) return false;
  survivor.channel = null;
  survivor.hp = Math.max(0, survivor.hp - amount);
  survivor.speedBoostUntil = state.time + CONFIG.survivor.hitBoostTime;
  killer.slowUntil = state.time + CONFIG.killer.attackSlowTime;
  killer.stats.hits = (killer.stats.hits ?? 0) + 1;
  const { id, x, z, zone } = survivor;
  const hit = { actorId: killerId, targetId: id, x, z, zone };
  emit(state, { type: 'hit', ...hit });
  if (survivor.hp === 0) {
    killer.stats.downs = (killer.stats.downs ?? 0) + 1;
    survivor.stats.downs = (survivor.stats.downs ?? 0) + 1;
    emit(state, { type: 'down', ...hit });
    sendToPurgatory(state, survivor);
  }
  return true;
}
