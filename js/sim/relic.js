import { CONFIG } from '../config.js';
import { distance } from './geometry.js';
import { handlingFactor } from './killers.js';
import { liftDuration } from './mirrors.js';
import { emit, getActor, isActive, isStunned } from './state.js';

export { dropRelic } from './state.js';

/** @typedef {import('./state.js').State} State */
/** @typedef {import('./state.js').Actor} Actor */
/** @typedef {import('./interact.js').Interaction} Interaction */

/** @param {State} state @param {Actor} actor @returns {Interaction[]} */
export function interactions(state, actor) {
  if (state.phase !== 'match' || actor.zone !== 'mansion' || !isActive(state, actor) || isStunned(state, actor)) {
    return [];
  }
  const { where, carrierId, x, z } = state.relic;
  if (where === 'carried') {
    if (actor.id !== carrierId) return [];
    return [{
      kind: 'deliver', id: 'altar', ...state.map.altar, reach: CONFIG.relic.deliverRange,
      label: 'Deliver the relic', duration: 0,
    }];
  }
  if (actor.side === 'survivor') {
    if (where !== 'dropped') return [];
    return [{ kind: 'return', id: 'relic', x, z, label: 'Return the relic', duration: CONFIG.relic.returnTime }];
  }
  const seconds = where === 'home' ? liftDuration(state) : CONFIG.relic.liftDropped;
  return [{
    kind: 'lift', id: where, x, z, label: 'Lift the relic', duration: seconds / handlingFactor(state, actor),
  }];
}

/** @param {State} state @param {Actor} actor @param {Interaction} interaction */
export function complete(state, actor, interaction) {
  // A competing hold may have completed earlier in this step.
  const [target] = interactions(state, actor);
  if (!target || target.kind !== interaction.kind || target.id !== interaction.id) return;
  if (distance(actor, target) > (target.reach ?? CONFIG[actor.side].interactReach)) return;
  let type;
  if (target.kind === 'lift') {
    actor.carryingRelic = true;
    Object.assign(state.relic, { x: actor.x, z: actor.z, where: 'carried', carrierId: actor.id });
    type = 'relicLifted';
  } else if (target.kind === 'return') {
    Object.assign(state.relic, state.map.relicHome, { where: 'home', carrierId: null });
    type = 'relicReturned';
  } else {
    type = 'relicDelivered';
  }
  emit(state, { type, actorId: actor.id, x: target.x, z: target.z, zone: actor.zone });
}

/** @param {State} state */
export function update(state) {
  if (state.relic.where !== 'carried') return;
  const carrier = getActor(state, state.relic.carrierId);
  if (carrier.zone !== 'mansion') return;
  state.relic.x = carrier.x;
  state.relic.z = carrier.z;
}
