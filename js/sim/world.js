import { CONFIG } from '../config.js';
import { cellCentre, distance, forward, isWalkable, moveCircle } from './geometry.js';
import { inBase } from './map.js';
import {
  createState, emit, getActor, gridOf, isActive, isRooted, isStunned, isWeakened,
  killers, livingSurvivors, makeId,
} from './state.js';
import { positionAllowed, rules, updateInteraction } from './interact.js';
import { attack } from './combat.js';
import { applyPuzzle } from './purgatory.js';
import { baseSpeedFactor } from './mirrors.js';
import { buy, useSelected } from './items.js';
import { placePart, speedFactor, useAbility as killerAbility } from './killers.js';
import { useAbility as survivorAbility } from './survivors.js';

export { positionAllowed };

/** @typedef {import('./state.js').State} State */
/** @typedef {import('./state.js').Actor} Actor */
/**
 * @typedef {{moveX?: number, moveZ?: number, yaw?: number, sprint?: boolean, interact?: boolean,
 *   action?: boolean, ability?: boolean, speak?: boolean, select?: string, buy?: string,
 *   place?: string, ready?: boolean, puzzle?: {index: number, action: object}}} Command
 */

// Avoid adding a whole tick when repeated fractional steps land just shy of a timer.
const EPSILON = 1e-9;

/** @param {Parameters<typeof createState>[0]} options */
export function createMatch(options = {}) {
  const state = createState(options);
  state.placementReady = false;
  for (const actor of state.actors) {
    if (actor.side === 'survivor') {
      actor.exhausted = false;
      actor.stats = { tasks: 0, earned: 0, mirrors: 0, cleansed: 0, parts: 0, stuns: 0, downs: 0 };
    } else {
      actor.stats = { hits: 0, downs: 0, sabotages: 0, stunned: 0 };
    }
  }
  for (const rule of rules) rule.init?.(state);
  return state;
}

function missingParts(state, owners = killers(state)) {
  const missing = [];
  for (const killer of owners) {
    for (const type of Object.keys(CONFIG.killers[killer.cls].parts)) {
      if (!state.parts.some(p => p.ownerId === killer.id && p.type === type)) missing.push({ killer, type });
    }
  }
  return missing;
}

function placementCells(state) {
  const { grid, doors } = state.map;
  const cells = [];
  for (let cz = 0; cz < grid.rows; cz++) {
    for (let cx = 0; cx < grid.cols; cx++) {
      if (!isWalkable(grid, cx, cz) || doors.some(d => d.cx === cx && d.cz === cz)) continue;
      const cell = cellCentre(cx, cz);
      if (!inBase(state.map, cell.x, cell.z)) cells.push(cell);
    }
  }
  return cells;
}

function autoPlace(state, killer, type, cells) {
  const candidates = cells.filter(cell => state.parts.every(p => distance(p, cell) >= CONFIG.killer.minPartSpacing));
  const shuffled = state.rng.shuffle(candidates);
  // Pass a temporary pose so automatic placement never moves the actual killer.
  for (const cell of shuffled) {
    if (placePart(state, { ...killer, ...cell }, type)) return;
  }
  const { x, z } = shuffled[0];
  const id = makeId(state, 'part');
  const ownerId = killer.id;
  state.parts.push({ id, ownerId, type, x, z, destroyed: false });
  emit(state, {
    type: 'partPlaced', actorId: ownerId, ownerId, partId: id, part: type, x, z, zone: 'mansion',
  });
}

function endPlacement(state) {
  const missing = missingParts(state);
  if (missing.length) {
    const cells = placementCells(state);
    for (const { killer, type } of missing) autoPlace(state, killer, type, cells);
  }
  state.phase = 'match';
  emit(state, { type: 'phase', phase: state.phase });
}

// The player decides when to begin. Whatever their partner has not hidden is placed for them.
function playerIsReady(state) {
  return state.placementReady && !missingParts(state, [getActor(state, state.playerId)]).length;
}

function advance(state, commands, dt) {
  state.time += dt;
  if (state.phase === 'placement') {
    const human = getActor(state, state.playerId);
    if (human?.side === 'killer' && commands[human.id]?.ready === true) state.placementReady = true;
    const excess = state.time - state.placementEndsAt;
    if (excess < -EPSILON && !playerIsReady(state)) return;
    endPlacement(state);
    dt = excess > EPSILON ? excess : 0;
  }
  state.clock = state.clock - dt < EPSILON ? 0 : state.clock - dt;
}

function updateStamina(actor, running, dt) {
  const { staminaMax, staminaRegen } = CONFIG.survivor;
  if (!actor.moving) running = 0;
  actor.sprinting = running === dt;
  actor.stamina -= running;
  if (actor.stamina < EPSILON) {
    actor.stamina = 0;
    actor.exhausted = true;
  }
  actor.stamina = Math.min(staminaMax, actor.stamina + (dt - running) * staminaRegen);
  if (actor.stamina + EPSILON >= 1) actor.exhausted = false;
}

function survivorSpeed(state, actor, running, dt) {
  const { walk, sprint, hitBoost } = CONFIG.survivor;
  const speed = walk + (sprint - walk) * (running / dt);
  return speed * (state.time < actor.speedBoostUntil ? hitBoost : 1);
}

function killerSpeed(state, actor) {
  let speed = CONFIG.killers[actor.cls].speed * speedFactor(state, actor);
  if (actor.zone === 'mansion' && inBase(state.map, actor.x, actor.z)) speed *= baseSpeedFactor(state);
  if (actor.carryingRelic) speed *= CONFIG.relic.carrySpeed;
  if (state.time < actor.slowUntil) speed *= CONFIG.killer.attackSlow;
  return speed;
}

function axis(value) {
  return Number.isFinite(value) ? Math.max(-1, Math.min(1, value)) : 0;
}

function slide(state, actor, dx, dz) {
  const grid = gridOf(state, actor);
  const radius = CONFIG[actor.side].radius;
  // Check the actual slide endpoint in short segments, even for a long step through a doorway.
  const steps = Math.ceil(Math.hypot(dx, dz) / grid.cell);
  for (let i = 0; i < steps; i++) {
    const { x, z } = moveCircle(grid, actor.x, actor.z, dx / steps, dz / steps, radius);
    if (!positionAllowed(state, actor, x, z)) break;
    actor.x = x;
    actor.z = z;
  }
}

function move(state, actor, command, dt) {
  const { x, z, yaw } = actor;
  const right = axis(command.moveX);
  const ahead = axis(command.moveZ);
  const length = Math.hypot(right, ahead);
  const walking = length > 0 && !isStunned(state, actor) && !isRooted(state, actor);
  const survivor = actor.side === 'survivor';
  const sprint = survivor && walking && command.sprint === true && !actor.exhausted;
  const running = sprint ? Math.min(dt, actor.stamina) : 0;
  if (walking) {
    actor.channel = null;
    const dir = forward(yaw);
    const speed = survivor ? survivorSpeed(state, actor, running, dt) : killerSpeed(state, actor);
    const scale = speed * dt / Math.max(1, length);
    slide(state, actor, (dir.x * ahead - dir.z * right) * scale, (dir.z * ahead + dir.x * right) * scale);
  }
  actor.vx = (actor.x - x) / dt;
  actor.vz = (actor.z - z) / dt;
  actor.moving = Math.hypot(actor.vx, actor.vz) > EPSILON;
  if (survivor) updateStamina(actor, running, dt);
  return walking;
}

function knownItem(key) {
  return typeof key === 'string' && Object.hasOwn(CONFIG.items, key);
}

function speak(state, killer) {
  if (state.time < killer.speakReadyAt) return;
  killer.speakUntil = state.time + CONFIG.killer.speakTime;
  killer.speakReadyAt = state.time + CONFIG.killer.speakCooldown;
  const { id, x, z, zone } = killer;
  emit(state, { type: 'speak', actorId: id, x, z, zone });
}

function killerActions(state, actor, cmd) {
  if (state.phase === 'placement') {
    if (typeof cmd.place === 'string' && Object.hasOwn(CONFIG.killers[actor.cls].parts, cmd.place)) {
      placePart(state, actor, cmd.place);
    }
    return;
  }
  if (!actor.carryingRelic) {
    if (cmd.action === true) attack(state, actor);
    const dashBlocked = actor.cls === 'phantom' && (actor.channel || isRooted(state, actor));
    if (cmd.ability === true && !dashBlocked && !isWeakened(state)) killerAbility(state, actor);
  }
  if (cmd.speak === true) speak(state, actor);
}

function survivorActions(state, actor, cmd) {
  const placing = state.phase === 'placement';
  if (cmd.action === true && (!placing || ['shard', 'standing', 'trap', 'fakeDoor'].includes(actor.selected))) {
    useSelected(state, actor);
  }
  if (!placing && cmd.ability === true) survivorAbility(state, actor);
}

function applyCommand(state, actor, cmd, dt) {
  if (actor.status === 'dead') return;
  const active = isActive(state, actor) && !isStunned(state, actor);
  if (active && actor.side === 'survivor') {
    if (knownItem(cmd.select)) actor.selected = cmd.select;
    if (knownItem(cmd.buy)) buy(state, actor, cmd.buy);
  }
  if (Number.isFinite(cmd.yaw)) actor.yaw = cmd.yaw;
  const walking = move(state, actor, cmd, dt);
  if (actor.status === 'purgatory') {
    if (cmd.puzzle) applyPuzzle(state, actor, cmd.puzzle);
    return;
  }
  updateInteraction(state, actor, !walking && cmd.interact === true, dt);
  if (!active) return;
  if (actor.side === 'killer') killerActions(state, actor, cmd);
  else survivorActions(state, actor, cmd);
}

function updateRules(state, dt) {
  for (const rule of rules) rule.update?.(state, dt);
  // The part owner can also report the channel start during its update.
  const { events } = state;
  for (let i = events.length - 1; i > 0; i--) {
    const event = events[i];
    if (event.type !== 'partAttacked') continue;
    const first = events.findIndex(e => e.type === event.type && e.partId === event.partId && e.actorId === event.actorId);
    if (first < i) events.splice(i, 1);
  }
}

function checkWinner(state) {
  if (state.phase !== 'match') return;
  let reason;
  if (state.events.some(e => e.type === 'relicDelivered')) reason = 'relic';
  else if (!livingSurvivors(state).length) reason = 'wipe';
  else if (!state.clock) reason = 'time';
  else return;
  const winner = reason === 'time' ? 'survivors' : 'killers';
  const stats = Object.fromEntries(state.actors.map(a => [a.id, { ...a.stats }]));
  state.result = { winner, reason, stats };
  state.phase = 'over';
  emit(state, { type: 'over', winner, reason });
}

/** @param {State} state @param {Record<string, Command>} commands @param {number} dt */
export function step(state, commands = {}, dt = CONFIG.step) {
  if (state.phase === 'over' || !Number.isFinite(dt) || dt <= 0) return;
  state.events.length = 0;
  advance(state, commands ?? {}, dt);
  for (const actor of state.actors) applyCommand(state, actor, commands?.[actor.id] ?? {}, dt);
  if (state.phase === 'placement' && playerIsReady(state)) endPlacement(state);
  updateRules(state, dt);
  checkWinner(state);
}
