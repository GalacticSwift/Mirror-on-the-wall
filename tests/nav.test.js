import test from 'node:test';
import assert from 'node:assert/strict';
import { CONFIG } from '../js/config.js';
import { createState } from '../js/sim/state.js';
import { distance, forward, moveCircle } from '../js/sim/geometry.js';
import { createNav, moveFor, turnTowards } from '../js/sim/bots/nav.js';

test('moveFor undoes the facing: any world direction from any yaw', () => {
  for (const yaw of [0, 1, -2.5, 3]) {
    for (const a of [0, 0.7, 2, -1.9]) {
      const want = forward(a);
      const { moveX, moveZ } = moveFor(yaw, want.x, want.z);
      const f = forward(yaw), right = { x: Math.cos(yaw), z: -Math.sin(yaw) };
      assert.ok(Math.abs(f.x * moveZ + right.x * moveX - want.x) < 1e-9);
      assert.ok(Math.abs(f.z * moveZ + right.z * moveX - want.z) < 1e-9);
    }
  }
});

test('turning takes the short way round and never overshoots', () => {
  assert.ok(turnTowards({ yaw: 3 }, -3, 0.01) > 3);
  assert.ok(Math.abs(turnTowards({ yaw: 0 }, 0.01, 1) - 0.01) < 1e-12);
});

test('a bot walks from the base to every room and stops there', () => {
  const state = createState({ seed: 1 });
  const actor = state.actors[0], dt = CONFIG.step;
  for (const spot of state.map.taskSpots) {
    const nav = createNav();
    let steps = 0;
    for (; steps < 60 / dt; steps++) {
      const c = nav.walk(state, actor, spot, dt);
      if (c.arrived) break;
      actor.yaw = c.yaw;
      const f = forward(c.yaw), speed = CONFIG.survivor.walk * dt;
      Object.assign(actor, moveCircle(state.map.grid, actor.x, actor.z,
        (f.x * c.moveZ + Math.cos(c.yaw) * c.moveX) * speed,
        (f.z * c.moveZ - Math.sin(c.yaw) * c.moveX) * speed, CONFIG.survivor.radius));
      state.time += dt;
    }
    assert.ok(distance(actor, spot) <= 0.6, `${spot.id} after ${(steps * dt).toFixed(1)} s`);
  }
});
