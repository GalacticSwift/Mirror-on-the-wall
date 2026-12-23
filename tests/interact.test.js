import test from 'node:test';
import assert from 'node:assert/strict';
import { CONFIG } from '../js/config.js';
import { createState, killers } from '../js/sim/state.js';
import { currentInteraction, updateInteraction, rules } from '../js/sim/interact.js';
import { damage } from '../js/sim/combat.js';

function setup() {
  const state = createState({ seed: 41 });
  const killer = killers(state)[0];
  Object.assign(killer, state.map.relicHome, { yaw: 0 });
  killer.z += CONFIG.killer.interactReach;
  state.phase = 'match';
  return { state, killer };
}

test('reach, facing, walls, zone, phase and stuns restrict interactions', () => {
  const { state, killer } = setup();
  assert.equal(currentInteraction(state, killer).kind, 'lift');
  killer.yaw = 69 * Math.PI / 180;
  assert.equal(currentInteraction(state, killer).kind, 'lift');
  killer.yaw = 71 * Math.PI / 180;
  assert.equal(currentInteraction(state, killer), null);
  killer.yaw = 0;
  killer.z += 0.01;
  assert.equal(currentInteraction(state, killer), null);
  killer.z = state.relic.z;
  state.phase = 'placement';
  assert.equal(currentInteraction(state, killer), null);
  state.phase = 'match';
  killer.stunUntil = CONFIG.items.dagger.stun;
  assert.equal(currentInteraction(state, killer), null);
  state.time = killer.stunUntil;
  killer.zone = 'maze:door';
  assert.equal(currentInteraction(state, killer), null);
  Object.assign(killer, { zone: 'mansion', x: 34.5, z: 45, yaw: Math.PI * 3 / 4 });
  Object.assign(state.relic, { where: 'dropped', x: 33, z: 46.5 });
  assert.equal(currentInteraction(state, killer), null);
});

test('channels lose progress on release, turning away, leaving reach, stun or taking damage', () => {
  const { state, killer } = setup();
  const hold = () => updateInteraction(state, killer, true, CONFIG.step);
  hold();
  assert.equal(killer.channel.progress, CONFIG.step);
  updateInteraction(state, killer, false, CONFIG.step);
  assert.equal(killer.channel, null);
  hold();
  killer.yaw = Math.PI;
  hold();
  assert.equal(killer.channel, null);
  killer.yaw = 0;
  hold();
  killer.z += CONFIG.cell;
  hold();
  assert.equal(killer.channel, null);
  killer.z = state.relic.z;
  hold();
  killer.stunUntil = CONFIG.items.salt.stun;
  hold();
  assert.equal(killer.channel, null);
  const survivor = state.actors[0];
  state.relic.where = 'dropped';
  Object.assign(survivor, state.map.relicHome);
  updateInteraction(state, survivor, true, CONFIG.step);
  assert.equal(survivor.channel.progress, CONFIG.step);
  damage(state, survivor, 1, killer.id);
  assert.equal(survivor.channel, null);
});

test('holding completes once and the carrier can only interact to deliver', t => {
  const { state, killer } = setup();
  const duration = currentInteraction(state, killer).duration;
  updateInteraction(state, killer, true, duration / 2);
  assert.equal(killer.channel.progress, duration / 2);
  updateInteraction(state, killer, true, duration / 2);
  assert.equal(killer.channel, null);
  assert.ok(killer.carryingRelic);
  rules.push({ interactions: () => [{ kind: 'other', id: 'test', x: killer.x, z: killer.z, priority: 1000 }] });
  t.after(() => rules.pop());
  assert.equal(currentInteraction(state, killer), null);
  Object.assign(killer, state.map.altar);
  assert.equal(currentInteraction(state, killer).kind, 'deliver');
  updateInteraction(state, killer, true, CONFIG.step);
  assert.equal(state.events.at(-1).type, 'relicDelivered');
});

test('priority precedes distance, blocked prompts cannot start and shared holds own progress', t => {
  const state = createState();
  state.phase = 'match';
  const actor = state.actors[0];
  actor.yaw = 0;
  const near = { kind: 'work', id: 'a', x: actor.x, z: actor.z, label: 'Work', duration: CONFIG.tasks.duoTime };
  const far = { ...near, id: 'b', z: actor.z - 1, priority: 1, blocked: 'Busy', shared: true };
  const calls = [];
  rules.push({
    interactions: () => [far, near],
    hold(s, a, target, dt) {
      assert.equal(s, state);
      assert.equal(a, actor);
      assert.equal(target.id, far.id);
      calls.push(dt);
      a.channel.progress += dt * 2;
    },
    complete(s, a, target) { calls.push(target.id); },
  });
  t.after(() => rules.pop());
  const hold = () => updateInteraction(state, actor, true, CONFIG.step);
  assert.equal(currentInteraction(state, actor).blocked, far.blocked);
  hold();
  assert.equal(actor.channel, null);
  delete far.blocked;
  hold();
  hold();
  assert.deepEqual(calls, [CONFIG.step, CONFIG.step]);
  assert.equal(actor.channel.progress, 4 * CONFIG.step);
  far.priority = 0;
  hold();
  assert.equal(actor.channel.id, near.id);
  assert.equal(actor.channel.progress, CONFIG.step);
  updateInteraction(state, actor, true, near.duration - CONFIG.step);
  assert.equal(calls.at(-1), near.id);
  assert.equal(actor.channel, null);
});

test('an owner is alerted once per new attempt to destroy a part', t => {
  const state = createState();
  state.phase = 'match';
  const actor = state.actors[0];
  const owner = killers(state)[0];
  const type = Object.keys(CONFIG.killers[owner.cls].parts)[0];
  const part = { id: 'testPart', type, x: actor.x, z: actor.z, ownerId: owner.id, destroyed: false };
  state.parts.push(part);
  rules.push({ interactions: () => [{ ...part, kind: 'part', duration: CONFIG.part.destroy, label: 'Destroy' }] });
  t.after(() => rules.pop());
  for (const held of [true, true, false, true]) updateInteraction(state, actor, held, CONFIG.step);
  const alerts = state.events.filter(e => e.type === 'partAttacked');
  assert.equal(alerts.length, 2);
  for (const e of alerts) {
    assert.equal(e.actorId, actor.id);
    assert.equal(e.ownerId, owner.id);
    assert.equal(e.partId, part.id);
  }
});

test('a seal starting mid-hold stops a passage into the base, and a root also prevents travel', t => {
  const { state, killer } = setup();
  Object.assign(killer, { x: 35, z: 43, yaw: Math.PI });
  const from = { id: 'a', x: 35, z: 43, yaw: Math.PI, kind: 'standing', cursed: true, ownerId: 's0' };
  const to = { ...from, id: 'b', z: 49, yaw: 0 };
  state.mirrors.push(from, to);
  state.passages.push({ a: from.id, b: to.id });
  const passage = {
    kind: 'passage', id: from.id, toId: to.id, x: from.x, z: from.z,
    duration: CONFIG.passage.enterTime, priority: 100, label: 'Step through',
  };
  let uses = 0;
  rules.push({ interactions: () => [passage], complete() { uses++; } });
  t.after(() => rules.pop());
  updateInteraction(state, killer, true, CONFIG.step);
  assert.equal(killer.channel.kind, passage.kind);
  state.baseSealedUntil = state.time + CONFIG.survivors.warden.ability.duration;
  updateInteraction(state, killer, true, passage.duration);
  assert.equal(killer.channel, null);
  assert.equal(uses, 0);
  state.time = state.baseSealedUntil;
  killer.rootUntil = state.time + CONFIG.items.trap.root;
  updateInteraction(state, killer, true, passage.duration);
  assert.equal(uses, 0);
  state.time = killer.rootUntil;
  updateInteraction(state, killer, true, passage.duration);
  assert.equal(uses, 1);
});
