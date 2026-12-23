// Walking for bots: follows a path, looks where it is going, and frees itself when stuck.
import { CONFIG } from '../../config.js';
import { angleDiff, angleTo, distance } from '../geometry.js';
import { findPath } from '../path.js';
import { gridOf } from '../state.js';

const REPATH = 1.2; // seconds between fresh paths to a goal that moves
const STUCK_AFTER = 0.8; // seconds without progress before sidestepping
const TURN_SPEED = 7; // radians per second, so bots turn like people

/** Turns the actor's view towards `wanted` at a human pace. */
export function turnTowards(actor, wanted, dt, speed = TURN_SPEED) {
  const diff = angleDiff(wanted, actor.yaw);
  return actor.yaw + Math.sign(diff) * Math.min(Math.abs(diff), speed * dt);
}

/** World direction to the {moveX, moveZ} that walks that way while facing `yaw`. */
export function moveFor(yaw, dx, dz) {
  const length = Math.hypot(dx, dz) || 1;
  const x = dx / length, z = dz / length;
  return { moveX: x * Math.cos(yaw) - z * Math.sin(yaw), moveZ: -x * Math.sin(yaw) - z * Math.cos(yaw) };
}

/** One per bot. Holds no reference to the state, only to its own path. */
export function createNav() {
  let path = [], goal = null, zone = null, pathAt = -Infinity;
  let mark = null, markAt = 0, dodgeUntil = 0, dodgeSide = 1;

  function plan(state, actor, target) {
    path = findPath(gridOf(state, actor), actor, target, { radius: radiusOf(actor) }) ?? [];
    goal = { x: target.x, z: target.z };
    zone = actor.zone;
    pathAt = state.time;
  }

  return {
    /** False when the last plan found no route. */
    get reachable() { return path.length > 0; },
    clear() { path = []; goal = null; mark = null; },

    /**
     * Call every step while walking. `lookAt` keeps the eyes on something else while moving.
     * @returns {{moveX: number, moveZ: number, yaw: number, arrived: boolean}}
     */
    walk(state, actor, target, dt, { within = 0.6, lookAt = null } = {}) {
      const near = distance(actor, target) <= within;
      if (near) {
        mark = null;
        return { moveX: 0, moveZ: 0, yaw: turnTowards(actor, angleTo(actor, lookAt ?? target), dt), arrived: true };
      }
      const moved = !goal || distance(goal, target) > 1;
      if (zone !== actor.zone || !path.length || (moved && state.time - pathAt > 0.25) || state.time - pathAt > REPATH) {
        plan(state, actor, target);
      }
      while (path.length > 1 && distance(actor, path[0]) < 0.45) path.shift();
      const next = path[0];
      if (!next) return { moveX: 0, moveZ: 0, yaw: turnTowards(actor, angleTo(actor, target), dt), arrived: false };

      if (!mark || distance(mark, actor) > 0.5) {
        mark = { x: actor.x, z: actor.z };
        markAt = state.time;
      } else if (state.time - markAt > STUCK_AFTER) {
        dodgeUntil = state.time + 0.4;
        dodgeSide = -dodgeSide;
        mark = null;
        pathAt = -Infinity;
      }
      let dx = next.x - actor.x, dz = next.z - actor.z;
      if (state.time < dodgeUntil) [dx, dz] = [dx - dz * dodgeSide, dz + dx * dodgeSide];
      const yaw = turnTowards(actor, angleTo(actor, lookAt ?? next), dt);
      return { ...moveFor(yaw, dx, dz), yaw, arrived: false };
    },
  };
}

function radiusOf(actor) {
  return CONFIG[actor.side].radius;
}
