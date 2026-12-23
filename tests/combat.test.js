import test from 'node:test';
import assert from 'node:assert/strict';
import { CONFIG } from '../js/config.js';
import { createState, killers } from '../js/sim/state.js';
import { attackCooldownFor, damageFor } from '../js/sim/killers.js';
import { attack, damage } from '../js/sim/combat.js';

function encounter() {
  const state = createState({ killers: ['doppelganger', 'butcher'] });
  state.phase = 'match';
  state.time = 10;
  const killer = killers(state)[0];
  Object.assign(killer, state.map.relicHome, { yaw: 0 });
  const [a, b] = state.actors;
  Object.assign(a, { x: killer.x, z: killer.z - CONFIG.killer.attackRange });
  Object.assign(b, { x: killer.x, z: killer.z - CONFIG.killer.attackRange / 2 });
  return { state, killer, a, b };
}

test('a swing hits only the nearest eligible target, slows the killer and interrupts work', () => {
  const { state, killer, a, b } = encounter();
  b.channel = { kind: 'book' };
  const amount = damageFor(state, killer);
  const cooldown = attackCooldownFor(state, killer);
  attack(state, killer);
  assert.equal(a.hp, a.maxHp);
  assert.equal(b.hp, b.maxHp - amount);
  assert.equal(b.channel, null);
  assert.equal(killer.stats.hits, 1);
  assert.equal(killer.attackReadyAt, state.time + cooldown);
  assert.equal(killer.slowUntil, state.time + CONFIG.killer.attackSlowTime);
  assert.equal(b.speedBoostUntil, state.time + CONFIG.survivor.hitBoostTime);
  const event = state.events.find(e => e.type === 'hit');
  assert.equal(event.actorId, killer.id);
  assert.equal(event.targetId, b.id);
  assert.equal(event.zone, b.zone);
  state.events.length = 0;
  attack(state, killer);
  assert.equal(state.events.length, 0);
  assert.equal(b.hp, b.maxHp - amount);
});

test('misses break disguise and cost cooldown, but do not slow the attacker', () => {
  const { state, killer, a, b } = encounter();
  killer.disguiseUntil = killer.abilityUntil = state.time + CONFIG.killers[killer.cls].ability.duration;
  killer.disguiseAs = a.id;
  a.z -= 0.01;
  b.x += CONFIG.killer.attackRange / 2;
  attack(state, killer);
  assert.equal(killer.disguiseAs, null);
  assert.ok(killer.disguiseUntil <= state.time && killer.abilityUntil <= state.time);
  assert.equal(killer.slowUntil, 0);
  assert.equal(killer.attackReadyAt, state.time + attackCooldownFor(state, killer));
  assert.deepEqual(state.events.map(e => e.type), ['swing']);
});

test('a swing never reaches through walls, across zones or into purgatory', () => {
  const { state, killer, a, b } = encounter();
  a.zone = 'maze:other';
  b.status = 'purgatory';
  attack(state, killer);
  assert.equal(a.hp, a.maxHp);
  assert.equal(b.hp, b.maxHp);
  state.time = killer.attackReadyAt;
  b.status = 'alive';
  // The line to the target cuts the corner of the wall next to a base door.
  Object.assign(killer, { x: 34.5, z: 41, yaw: Math.PI * 3 / 4 });
  Object.assign(b, { x: 33, z: 42.5 });
  attack(state, killer);
  assert.equal(b.hp, b.maxHp);
});

test('placement, a stun or carrying the relic prevents a swing', () => {
  const { state, killer } = encounter();
  state.phase = 'placement';
  attack(state, killer);
  state.phase = 'match';
  killer.stunUntil = state.time + CONFIG.items.salt.stun;
  attack(state, killer);
  state.time = killer.stunUntil;
  killer.carryingRelic = true;
  state.relic.carrierId = killer.id;
  state.relic.where = 'carried';
  attack(state, killer);
  assert.equal(killer.attackReadyAt, 0);
  assert.equal(state.events.length, 0);
});

test('lethal damage credits one down at the original position, keeping money and items', () => {
  const { state, killer, a } = encounter();
  const { x, z, zone } = a;
  a.channel = { kind: 'return' };
  a.money = CONFIG.tasks.soloPay;
  a.items.salt = 1;
  for (const value of [NaN, Infinity, -1, 0]) damage(state, a, value, killer.id);
  damage(state, killer, a.maxHp, killer.id);
  assert.equal(a.hp, a.maxHp);
  assert.equal(killer.hp, killer.maxHp);
  assert.equal(state.events.length, 0);
  damage(state, a, a.maxHp + 1, killer.id);
  damage(state, a, a.maxHp, killer.id);
  assert.equal(a.hp, 0);
  assert.equal(a.status, 'purgatory');
  assert.equal(a.channel, null);
  assert.equal(a.items.salt, 1);
  assert.equal(a.money, CONFIG.tasks.soloPay);
  assert.equal(a.stats.downs, 1);
  assert.equal(killer.stats.downs, 1);
  const downs = state.events.filter(e => e.type === 'down');
  assert.equal(downs.length, 1);
  const event = downs[0];
  assert.equal(event.actorId, killer.id);
  assert.equal(event.targetId, a.id);
  assert.deepEqual({ x: event.x, z: event.z, zone: event.zone }, { x, z, zone });
});
