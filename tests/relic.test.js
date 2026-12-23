import test from 'node:test';
import assert from 'node:assert/strict';
import { CONFIG } from '../js/config.js';
import { createState, killers, stun } from '../js/sim/state.js';
import { handlingFactor } from '../js/sim/killers.js';
import { liftDuration } from '../js/sim/mirrors.js';
import { interactions, complete, dropRelic, update } from '../js/sim/relic.js';

function setup() {
  const state = createState({ killers: ['banshee', 'butcher'] });
  state.phase = 'match';
  const [killer, other] = killers(state);
  const survivor = state.actors[0];
  for (const a of [killer, other, survivor]) Object.assign(a, state.map.relicHome);
  return { state, killer, other, survivor };
}

test('home lifting uses both factors and a stale competing hold cannot take ownership', () => {
  const { state, killer, other, survivor } = setup();
  assert.deepEqual(interactions(state, survivor), []);
  const [lift] = interactions(state, killer);
  const [competing] = interactions(state, other);
  assert.equal(lift.duration, liftDuration(state) / handlingFactor(state, killer));
  complete(state, killer, lift);
  complete(state, other, competing);
  assert.equal(state.relic.where, 'carried');
  assert.equal(state.relic.carrierId, killer.id);
  assert.ok(killer.carryingRelic && !other.carryingRelic);
  assert.deepEqual(interactions(state, other), []);
  assert.deepEqual(interactions(state, survivor), []);
  assert.deepEqual(state.events.map(e => e.type), ['relicLifted']);
  assert.equal(state.events[0].actorId, killer.id);
  killer.x += CONFIG.cell;
  update(state, CONFIG.step);
  assert.equal(state.relic.x, killer.x);
  assert.equal(state.relic.z, killer.z);
});

test('a stun drops at the carrier, allowing a new lift or a survivor return', () => {
  const { state, killer, other, survivor } = setup();
  complete(state, killer, interactions(state, killer)[0]);
  killer.x += CONFIG.cell;
  dropRelic(state, other);
  assert.equal(state.relic.carrierId, killer.id);
  stun(state, killer, CONFIG.items.salt.stun, survivor.id);
  assert.deepEqual(state.relic, { x: killer.x, z: killer.z, where: 'dropped', carrierId: null });
  const [recover] = interactions(state, survivor);
  const [lift] = interactions(state, other);
  assert.equal(recover.duration, CONFIG.relic.returnTime);
  assert.equal(lift.duration, CONFIG.relic.liftDropped / handlingFactor(state, other));
  complete(state, other, lift);
  complete(state, survivor, recover);
  assert.equal(state.relic.carrierId, other.id);
  dropRelic(state, other);
  complete(state, survivor, interactions(state, survivor)[0]);
  assert.deepEqual(state.relic, { ...state.map.relicHome, where: 'home', carrierId: null });
  assert.deepEqual(state.events.filter(e => e.type.startsWith('relic')).map(e => e.type),
    ['relicLifted', 'relicDropped', 'relicLifted', 'relicDropped', 'relicReturned']);
  assert.equal(state.events.at(-1).actorId, survivor.id);
});

test('only the carrier can deliver at the mansion altar and the world decides the winner', () => {
  const { state, killer, other } = setup();
  complete(state, killer, interactions(state, killer)[0]);
  const [deliver] = interactions(state, killer);
  assert.equal(deliver.reach, CONFIG.relic.deliverRange);
  assert.equal(deliver.x, state.map.altar.x);
  assert.equal(deliver.z, state.map.altar.z);
  complete(state, killer, deliver);
  Object.assign(killer, state.map.altar);
  Object.assign(other, state.map.altar);
  complete(state, other, deliver);
  killer.zone = 'maze:door';
  assert.deepEqual(interactions(state, killer), []);
  complete(state, killer, deliver);
  assert.equal(state.events.length, 1);
  killer.zone = 'mansion';
  complete(state, killer, deliver);
  assert.equal(state.events.at(-1).type, 'relicDelivered');
  assert.equal(state.events.at(-1).actorId, killer.id);
  assert.equal(state.events.at(-1).zone, killer.zone);
  assert.equal(state.result, null);
});
