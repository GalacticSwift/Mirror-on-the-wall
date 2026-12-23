import { CONFIG } from '../config.js';
import { distance, inCone, isOpen, lineOfSight } from './geometry.js';
import { inBase } from './map.js';
import { emit, gridOf, isActive, isRooted, isStunned } from './state.js';
import * as mirrors from './mirrors.js';
import * as senses from './senses.js';
import * as items from './items.js';
import * as objectives from './objectives.js';
import * as killers from './killers.js';
import * as survivors from './survivors.js';
import * as relic from './relic.js';
import * as purgatory from './purgatory.js';
import * as combat from './combat.js';

/** @typedef {import('./state.js').State} State */
/** @typedef {import('./state.js').Actor} Actor */
/**
 * @typedef {{kind: string, id: string, x: number, z: number, reach?: number,
 *   label: string, duration: number, priority?: number, blocked?: string, shared?: boolean}} Interaction
 */

// Keep hook lookup lazy so a rule can import positionAllowed during module loading.
export const rules = [mirrors, senses, items, objectives, killers, survivors, relic, purgatory, combat];

/** Can the actor occupy this point in their current zone, including base restrictions?
 * @param {State} state @param {Actor} actor @param {number} x @param {number} z
 */
export function positionAllowed(state, actor, x, z) {
  if (!Number.isFinite(x) || !Number.isFinite(z)) return false;
  if (!isOpen(gridOf(state, actor), x, z, CONFIG[actor.side].radius)) return false;
  if (actor.zone !== 'mansion') return true;
  const placing = state.phase === 'placement';
  if (actor.side === 'survivor') return !placing || inBase(state.map, x, z);
  if (!placing && state.time >= state.baseSealedUntil) return true;
  return !inBase(state.map, x, z) || inBase(state.map, actor.x, actor.z);
}

function passageBlock(state, actor, target) {
  if (isRooted(state, actor)) return 'You are trapped';
  const exit = state.mirrors.find(m => m.id === target.toId);
  if (exit && !positionAllowed(state, actor, exit.x, exit.z)) return 'The exit is blocked';
  return '';
}

function bestTarget(state, actor) {
  if (!isActive(state, actor) || isStunned(state, actor) || state.phase === 'over') return null;
  if (state.phase === 'placement' && actor.side === 'killer') return null;
  if (actor.zone !== 'mansion') return null;
  let best = null;
  for (const rule of rules) {
    if (actor.carryingRelic && rule !== relic) continue;
    if (state.phase === 'placement' && rule !== mirrors && rule !== items) continue;
    for (const target of rule.interactions?.(state, actor) ?? []) {
      const reach = target.reach ?? CONFIG[actor.side].interactReach;
      if (!inCone(actor, actor.yaw, target, reach, 140)) continue;
      if (!lineOfSight(gridOf(state, actor), actor.x, actor.z, target.x, target.z)) continue;
      const priority = target.priority ?? 0;
      const dist = distance(actor, target);
      if (!best || priority > best.priority || (priority === best.priority && dist < best.dist)) {
        best = { rule, target, priority, dist };
      }
    }
  }
  if (best?.target.kind === 'passage' && !best.target.blocked) {
    const blocked = passageBlock(state, actor, best.target);
    if (blocked) best.target = { ...best.target, blocked };
  }
  return best;
}

/** @param {State} state @param {Actor} actor @returns {Interaction|null} */
export function currentInteraction(state, actor) {
  return bestTarget(state, actor)?.target ?? null;
}

function startChannel(state, actor, target) {
  const { kind, id, label, duration, x, z } = target;
  actor.channel = { kind, id, label, progress: 0, duration };
  const part = state.parts.find(p => p.id === id);
  if (part && actor.side === 'survivor') {
    emit(state, {
      type: 'partAttacked', actorId: actor.id, partId: id, ownerId: part.ownerId, part: part.type,
      x, z, zone: actor.zone,
    });
  }
}

/** @param {State} state @param {Actor} actor @param {boolean} held @param {number} dt */
export function updateInteraction(state, actor, held, dt) {
  const best = held && !actor.moving && bestTarget(state, actor);
  if (!best || best.target.blocked) {
    actor.channel = null;
    return;
  }
  const { rule, target } = best;
  if (actor.channel?.kind !== target.kind || actor.channel.id !== target.id) {
    startChannel(state, actor, target);
  }
  if (target.shared) {
    rule.hold(state, actor, target, dt);
    return;
  }
  actor.channel.duration = target.duration;
  actor.channel.progress += dt;
  if (actor.channel.progress + 1e-10 < target.duration) return;
  actor.channel = null;
  rule.complete(state, actor, target);
}
