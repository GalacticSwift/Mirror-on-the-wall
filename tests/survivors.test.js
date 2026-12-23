import test from 'node:test';
import assert from 'node:assert/strict';
import { CONFIG } from '../js/config.js';
import { cellCentre, distance } from '../js/sim/geometry.js';
import { createState, killers, livingSurvivors } from '../js/sim/state.js';
import { taskSpeedFactor, useAbility } from '../js/sim/survivors.js';

function setup(cls) {
  const state = createState({ seed: 59, killers: ['phantom', 'doppelganger'] });
  state.phase = 'match';
  state.time = state.placementEndsAt;
  const actor = livingSurvivors(state).find(s => s.cls === cls);
  const [first, second] = killers(state);
  return { state, actor, first, second, ability: CONFIG.survivors[cls].ability };
}

function refuse(state, actor) {
  const before = structuredClone({ ...state, rng: null });
  assert.equal(useAbility(state, actor), false);
  assert.deepEqual({ ...state, rng: null }, before);
}

function cast(state, actor, cooldown = CONFIG.survivors[actor.cls].ability.cooldown) {
  const before = state.events.length;
  assert.equal(useAbility(state, actor), true);
  assert.equal(actor.abilityReadyAt, state.time + cooldown);
  const events = state.events.slice(before).filter(e => e.type === 'ability');
  assert.equal(events.length, 1);
  const [event] = events;
  assert.equal(event.ability, actor.cls);
  assert.equal(event.actorId, actor.id);
  assert.equal(event.zone, actor.zone);
  assert.equal(event.x, actor.x);
  assert.equal(event.z, actor.z);
  refuse(state, actor);
}

function part(id, cx, cz, destroyed = false) {
  return { id, ownerId: 'k0', type: id, ...cellCentre(cx, cz), destroyed };
}

for (const cls of Object.keys(CONFIG.survivors)) {
  test(cls + ' cannot cast outside the match, while inactive, outside the mansion or during cooldown', () => {
    const blocks = [
      s => { s.phase = 'placement'; },
      s => { s.phase = 'over'; },
      (s, a) => { a.status = 'dead'; },
      (s, a) => { a.status = 'purgatory'; },
      (s, a) => { a.zone = 'purgatory:' + a.id; },
      (s, a) => { a.abilityReadyAt = s.time + CONFIG.step; },
    ];
    for (const block of blocks) {
      const { state, actor } = setup(cls);
      state.parts.push(part('eyes', 13, 4));
      block(state, actor);
      refuse(state, actor);
    }
  });
}

test('only the Scavenger gets the task speed bonus', () => {
  const { state } = setup('scavenger');
  for (const actor of livingSurvivors(state)) {
    const expected = actor.cls === 'scavenger' ? CONFIG.survivors.scavenger.taskSpeed : 1;
    assert.equal(taskSpeedFactor(state, actor), expected);
  }
});

test('Third eye reveals both mansion killers, even in disguise, and leaves existing reveals alone', () => {
  const { state, actor, first, second, ability } = setup('seer');
  second.disguiseAs = actor.id;
  second.disguiseUntil = state.time + CONFIG.killers.doppelganger.ability.duration;
  const prior = { actorId: first.id, reason: 'trap', until: state.time + CONFIG.items.trap.reveal };
  state.reveals.push(prior);
  cast(state, actor);
  const until = state.time + ability.duration;
  assert.deepEqual(state.reveals, [prior, ...[first, second].map(k => ({ actorId: k.id, reason: 'eye', until }))]);
  state.time = actor.abilityReadyAt;
  state.reveals.length = 0;
  first.zone = 'maze:door';
  cast(state, actor);
  assert.deepEqual(state.reveals, [{ actorId: second.id, reason: 'eye', until: state.time + ability.duration }]);
});

test('Sense flesh uses walking distance, excluding destroyed and unreachable parts', () => {
  const { state, actor, ability } = setup('scavenger');
  const { grid } = state.map;
  grid.cells.fill(0);
  Object.assign(actor, cellCentre(2, 4));
  for (let z = 1; z < 8; z++) grid.cells[z * grid.cols + 3] = 1;
  const behindWall = part('feet', 4, 4);
  const nearest = part('eyes', 2, 7);
  assert.ok(distance(actor, behindWall) < distance(actor, nearest));
  state.parts.push(behindWall, part('shroud', 2, 5, true), nearest);
  cast(state, actor);
  assert.deepEqual(actor.partHint, { partId: nearest.id, until: state.time + ability.duration });
  state.time = actor.abilityReadyAt;
  nearest.destroyed = true;
  cast(state, actor);
  assert.equal(actor.partHint.partId, behindWall.id);
  state.time = actor.abilityReadyAt;
  for (let z = 0; z < grid.rows; z++) grid.cells[z * grid.cols + 3] = 1;
  refuse(state, actor);
  behindWall.destroyed = true;
  refuse(state, actor);
  state.parts.length = 0;
  refuse(state, actor);
});

function shoveSetup() {
  const setupData = setup('vigilante');
  const { actor, first, second, ability } = setupData;
  Object.assign(actor, { x: 41, z: 55, yaw: 0 });
  Object.assign(first, { x: actor.x, z: actor.z - ability.range });
  Object.assign(second, { x: actor.x, z: actor.z - ability.range / 2 });
  return setupData;
}

test('shove stuns the nearest unseen killer and uses the normal channel and relic rules', () => {
  const { state, actor, first, second, ability } = shoveSetup();
  second.channel = { kind: 'deliver' };
  second.carryingRelic = true;
  Object.assign(state.relic, { where: 'carried', carrierId: second.id });
  cast(state, actor);
  assert.equal(first.stunUntil, 0);
  assert.equal(second.stunUntil, state.time + ability.stun);
  assert.equal(second.stunImmuneUntil, second.stunUntil + CONFIG.killer.stunImmunity);
  assert.equal(second.channel, null);
  assert.equal(state.relic.where, 'dropped');
  assert.equal(second.carryingRelic, false);
  const stun = state.events.find(e => e.type === 'stun');
  assert.equal(stun.actorId, actor.id);
  assert.equal(stun.targetId, second.id);
  assert.equal(actor.stats.stuns, 1);
  assert.equal(second.stats.stunned, 1);
});

test('shove picks the nearest killer whichever order they are listed in', () => {
  const { state, actor, first, second, ability } = shoveSetup();
  [first.z, second.z] = [second.z, first.z];
  cast(state, actor);
  assert.equal(first.stunUntil, state.time + ability.stun);
  assert.equal(second.stunUntil, 0);
});

test('shove ignores closer killers outside the cone or zone, and can hit at maximum range', () => {
  for (const cause of ['angle', 'zone']) {
    const { state, actor, first, second, ability } = shoveSetup();
    if (cause === 'angle') {
      const yaw = (ability.cone / 2 + 1) * Math.PI / 180;
      second.x = actor.x + Math.sin(yaw) * ability.range / 2;
      second.z = actor.z - Math.cos(yaw) * ability.range / 2;
    } else {
      second.zone = 'maze:door';
    }
    cast(state, actor);
    assert.equal(first.stunUntil, state.time + ability.stun);
    assert.equal(second.stunUntil, 0);
  }
});

test('shove needs a clear line and respects immunity, missing spends half the cooldown', () => {
  for (const cause of ['wall', 'range', 'immunity']) {
    const { state, actor, first, second, ability } = shoveSetup();
    second.z = actor.z + 1;
    if (cause === 'wall') {
      actor.z = 54 + CONFIG.survivor.radius + 0.01;
      first.z = actor.z - ability.range;
      state.map.grid.cells[26 * state.map.grid.cols + 20] = 1;
    } else if (cause === 'range') {
      first.z -= 0.01;
    } else {
      first.stunImmuneUntil = state.time + CONFIG.step;
    }
    cast(state, actor, ability.cooldown / 2);
    assert.equal(first.stunUntil, 0);
    assert.equal(second.stunUntil, 0);
    assert.equal(state.events.some(e => e.type === 'stun'), false);
    assert.equal(actor.stats.stuns ?? 0, 0);
  }
});

test('Warden seals the base from anywhere in the mansion, even during book silence', () => {
  const { state, actor, ability } = setup('warden');
  Object.assign(actor, state.map.altar);
  state.book.weakenedUntil = state.time + CONFIG.book.weaken;
  cast(state, actor);
  assert.equal(state.baseSealedUntil, state.time + ability.duration);
  state.time = actor.abilityReadyAt;
  cast(state, actor);
  assert.equal(state.baseSealedUntil, state.time + ability.duration);
});
