import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { CONFIG } from '../js/config.js';
import { createState, getActor } from '../js/sim/state.js';
import { cellAt, forward } from '../js/sim/geometry.js';

// Exercise both outcomes of the killer queries without depending on their implementation.
const sensesUrl = import.meta.resolve('../js/sim/senses.js?test');
const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL !== sensesUrl || specifier !== './killers.js') return nextResolve(specifier, context);
    const source = `
      export const isDisguised = (state, k) => k.disguiseUntil > state.time;
      export const partIntact = (state, k, type) => type !== k.destroyed;
      export const showsOutline = (state, k) => k.destroyed === 'shroud';
      export const sightRange = (state, k) => k.sight;
      export const hearingRange = (state, k) => k.hearing;
    `;
    return { url: 'data:text/javascript,' + encodeURIComponent(source), shortCircuit: true };
  },
});
const { warningFor, canSee, hears, update } = await import(sensesUrl);
hooks.deregister();

const { warnings, killer } = CONFIG;

function scene() {
  const state = createState({ seed: 24, killers: ['phantom', 'doppelganger'] });
  state.map.grid.cells.fill(0);
  const survivor = getActor(state, 's0');
  const phantom = getActor(state, 'k0');
  const double = getActor(state, 'k1');
  Object.assign(survivor, { x: 25, z: 25, yaw: 0 });
  Object.assign(phantom, { x: 25, z: 21, yaw: Math.PI, sight: killer.sight, hearing: killer.hearing });
  Object.assign(double, { x: 25, z: 23, zone: 'maze:test', hearing: killer.hearing });
  return { state, survivor, phantom, double };
}

function close(actual, expected) {
  assert.ok(Math.abs(actual - expected) < 1e-8, `${actual} != ${expected}`);
}

test('warnings ramp at the heartbeat, distortion, full distortion and footstep boundaries', () => {
  const { state, survivor, phantom } = scene();
  const { heartbeatRange, bpmNear, bpmFar, distortionRange, distortionFull, footstepRange } = warnings;
  for (const boundary of [heartbeatRange, distortionRange, footstepRange, distortionFull, 0]) {
    for (const delta of [-0.01, 0, 0.01]) {
      const d = Math.max(0, boundary + delta);
      phantom.x = survivor.x + d;
      phantom.z = survivor.z;
      const w = warningFor(state, survivor);
      assert.equal(w.killerId, phantom.id);
      close(w.distance, d);
      close(w.bpm, d > heartbeatRange ? 0 : bpmNear - (bpmNear - bpmFar) * d / heartbeatRange);
      const fade = (distortionRange - d) / (distortionRange - distortionFull);
      close(w.distortion, Math.min(1, Math.max(0, fade)));
      close(w.footsteps, Math.max(0, 1 - d / footstepRange));
    }
  }
});

test('only a disguise with intact Skin suppresses the nearest same-zone threat', () => {
  const { state, survivor, phantom, double } = scene();
  const nearest = () => warningFor(state, survivor).killerId;
  assert.equal(nearest(), phantom.id);
  double.zone = 'mansion';
  assert.equal(nearest(), double.id);
  double.disguiseUntil = CONFIG.killers.doppelganger.ability.duration;
  assert.equal(nearest(), phantom.id);
  phantom.zone = 'maze:test';
  assert.deepEqual(warningFor(state, survivor), {
    killerId: null, distance: Infinity, bpm: 0, distortion: 0, footsteps: 0,
  });
  double.destroyed = 'skin';
  assert.equal(nearest(), double.id);
  double.destroyed = null;
  state.time = double.disguiseUntil;
  double.stunUntil = state.time + 1;
  assert.equal(nearest(), double.id);
  double.stunUntil = 0;
  double.carryingRelic = true;
  assert.equal(nearest(), double.id);
});

test('normal killer bodies are invisible even with a reveal, except disguises and nearby outlines', () => {
  const { state, survivor, phantom, double } = scene();
  state.reveals.push({ actorId: phantom.id, until: 5, reason: 'trap' });
  assert.equal(canSee(state, survivor, phantom), false);
  phantom.destroyed = 'shroud';
  phantom.z = survivor.z - warnings.footstepRange;
  assert.ok(canSee(state, survivor, phantom));
  phantom.z -= 0.01;
  assert.ok(!canSee(state, survivor, phantom));
  double.disguiseUntil = 1;
  double.z = phantom.z;
  assert.ok(!canSee(state, survivor, double));
  double.zone = 'mansion';
  assert.ok(canSee(state, survivor, double));
  survivor.yaw = Math.PI;
  assert.ok(!canSee(state, survivor, double));
  state.time = 1;
  survivor.yaw = 0;
  assert.ok(!canSee(state, survivor, double));
});

test('sight checks the viewer’s cone, adjusted range, wall occlusion and zone', () => {
  const { state, survivor, phantom } = scene();
  const sees = () => canSee(state, phantom, survivor);
  assert.ok(sees());
  const grid = state.map.grid;
  const { cx, cz } = cellAt(grid, 25, 23);
  grid.cells[cz * grid.cols + cx] = 1;
  assert.ok(!sees());
  grid.cells[cz * grid.cols + cx] = 2;
  assert.ok(sees());
  phantom.sight = killer.sight * CONFIG.killers.phantom.parts.eyes.sight;
  survivor.z = phantom.z + phantom.sight;
  assert.ok(sees());
  survivor.z += 0.01;
  assert.ok(!sees());
  for (const delta of [-0.01, 0.01]) {
    const direction = forward(phantom.yaw + killer.sightCone * Math.PI / 360 + delta);
    survivor.x = phantom.x + direction.x * 4;
    survivor.z = phantom.z + direction.z * 4;
    assert.equal(sees(), delta < 0);
  }
  survivor.x = phantom.x;
  survivor.zone = 'purgatory:s0';
  assert.ok(!sees());
});

test('sprinting and working refresh one noise per survivor, which lasts one second after stopping', () => {
  const { state, survivor, phantom } = scene();
  const [, worker, reader, attacker] = state.actors;
  survivor.sprinting = true;
  worker.channel = { kind: 'task' };
  reader.channel = { kind: 'book' };
  attacker.channel = { kind: 'part' };
  phantom.sprinting = true;
  state.time = 7;
  update(state, CONFIG.step);
  assert.deepEqual(state.noises.map(n => n.actorId).sort(), ['s0', 's1', 's2', 's3']);
  survivor.x++;
  state.time += CONFIG.step;
  update(state, CONFIG.step);
  const until = state.time + 1;
  const expected = { actorId: survivor.id, x: survivor.x, z: survivor.z, until };
  assert.equal(state.noises.length, 4);
  assert.deepEqual(hears(state, phantom), [expected]);
  survivor.sprinting = false;
  survivor.x++;
  worker.channel = { kind: 'cleanse' };
  reader.channel = attacker.channel = null;
  state.time = until - CONFIG.step;
  update(state, CONFIG.step);
  assert.deepEqual(hears(state, phantom), [expected]);
  state.time = until;
  assert.deepEqual(hears(state, phantom), []);
  update(state, CONFIG.step);
  assert.deepEqual(state.noises, []);
});

test('noise travels through walls within hearing range, never into a maze or to a deaf killer', () => {
  const { state, survivor, phantom, double } = scene();
  survivor.sprinting = true;
  survivor.z = phantom.z + killer.hearing;
  const grid = state.map.grid;
  const { cx, cz } = cellAt(grid, 25, 23);
  grid.cells[cz * grid.cols + cx] = 1;
  update(state, CONFIG.step);
  assert.equal(hears(state, phantom).length, 1);
  assert.deepEqual(hears(state, double), []);
  phantom.hearing -= 0.01;
  assert.deepEqual(hears(state, phantom), []);
  phantom.hearing = CONFIG.killers.banshee.parts.ears.hearing;
  phantom.z = survivor.z;
  assert.deepEqual(hears(state, phantom), []);
});

test('walking, unrelated holds and inactive or out-of-zone survivors are quiet', () => {
  const { state, survivor } = scene();
  const [, dead, lost, busy] = state.actors;
  survivor.moving = true;
  dead.sprinting = true;
  dead.status = 'dead';
  lost.zone = 'purgatory:s2';
  lost.sprinting = true;
  busy.channel = { kind: 'return' };
  update(state, CONFIG.step);
  assert.deepEqual(state.noises, []);
});

test('work noises also identify a held task, part or book by its target id', () => {
  const { state } = scene();
  const [worker, attacker, reader, other] = state.actors;
  state.tasks.push({ id: 'task0' });
  state.parts.push({ id: 'part0' });
  state.book.lecternId = 'lectern-1';
  worker.channel = { kind: 'work', id: 'task0' };
  attacker.channel = { kind: 'destroyPart', id: 'part0' };
  reader.channel = { kind: 'readBook', id: state.book.lecternId };
  other.channel = { kind: 'cleanse', id: 'mirror0' };
  update(state, CONFIG.step);
  assert.deepEqual(state.noises.map(n => n.actorId).sort(), [worker.id, attacker.id, reader.id]);
});
