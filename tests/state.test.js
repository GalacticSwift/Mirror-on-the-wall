import test from 'node:test';
import assert from 'node:assert/strict';
import { CONFIG } from '../js/config.js';
import {
  createState, getActor, makeId, emit, gridOf, livingSurvivors, killers, isStunned,
  isRooted, isWeakened, isActive, stun, dropRelic,
} from '../js/sim/state.js';

test('new matches start at placement with a full clock and no initialized rules', () => {
  const state = createState({ seed: 31, player: null });
  assert.equal(state.seed, 31);
  assert.equal(state.time, 0);
  assert.equal(state.phase, 'placement');
  assert.equal(state.placementEndsAt, CONFIG.match.placementPlayerSurvivor);
  assert.equal(state.matchLength, CONFIG.match.defaultMinutes * 60);
  assert.equal(state.clock, state.matchLength);
  assert.equal(state.playerId, null);
  assert.equal(state.result, null);
  assert.equal(state.baseSealedUntil, 0);
  assert.ok(Number.isInteger(state.nextId));
  assert.deepEqual(Object.keys(state.zones), ['mansion']);
  assert.equal(state.zones.mansion.id, 'mansion');
  assert.equal(state.zones.mansion.kind, 'mansion');
  assert.equal(state.zones.mansion.grid, state.map.grid);
  for (const key of ['events', 'mirrors', 'passages', 'sightings', 'reveals', 'parts',
    'tasks', 'traps', 'fakeDoors', 'noises']) {
    assert.deepEqual(state[key], [], key);
  }
  assert.deepEqual(state.relic, { ...state.map.relicHome, where: 'home', carrierId: null });
  assert.deepEqual(state.greatMirror, {
    ...state.map.greatMirror, integrity: 100, sabotageReadyAt: { k0: 0, k1: 0 },
  });
  assert.equal(state.book.available, false);
  assert.equal(state.book.lecternId, null);
  for (const key of ['x', 'z', 'weakenedUntil', 'respawnAt']) {
    assert.ok(Number.isFinite(state.book[key]));
  }
  assert.deepEqual(JSON.parse(JSON.stringify(state)), JSON.parse(JSON.stringify(createState({ seed: 31 }))));
});

test('the six actors have complete independent starting state at their own spawns', () => {
  const state = createState({ seed: 4 });
  const survivors = livingSurvivors(state);
  const hunters = killers(state);
  assert.deepEqual(state.actors.map(a => a.id), ['s0', 's1', 's2', 's3', 'k0', 'k1']);
  assert.deepEqual(survivors.map(a => a.cls).sort(), Object.keys(CONFIG.survivors).sort());
  assert.equal(hunters.length, 2);
  assert.notEqual(hunters[0].cls, hunters[1].cls);
  for (const [i, a] of state.actors.entries()) {
    const survivor = i < survivors.length;
    const spawn = survivor ? state.map.survivorSpawns[i] : state.map.killerSpawns[i - survivors.length];
    assert.equal(a.side, survivor ? 'survivor' : 'killer');
    assert.equal(a.name, (survivor ? CONFIG.survivors : CONFIG.killers)[a.cls].name);
    assert.equal(a.isBot, true);
    assert.equal(a.zone, 'mansion');
    assert.deepEqual({ x: a.x, z: a.z, yaw: a.yaw }, spawn);
    assert.equal(getActor(state, a.id), a);
    assert.equal(gridOf(state, a), state.map.grid);
    assert.equal(a.hp, survivor ? CONFIG.survivor.hp : 1);
    assert.equal(a.maxHp, a.hp);
    assert.equal(a.status, 'alive');
    assert.equal(a.channel, null);
    assert.equal(a.moving, false);
    assert.equal(a.sprinting, false);
    assert.ok(a.stats && Object.values(a.stats).every(v => v === 0));
    for (const key of ['vx', 'vz', 'stunUntil', 'stunImmuneUntil', 'rootUntil',
      'speedBoostUntil', 'slowUntil', 'attackReadyAt', 'abilityReadyAt', 'abilityUntil',
      'speakUntil', 'speakReadyAt']) assert.equal(a[key], 0, key);
  }
  for (const a of survivors) {
    assert.equal(a.stamina, CONFIG.survivor.staminaMax);
    assert.equal(a.money, 0);
    assert.equal(a.selected, null);
    assert.equal(a.blurUntil, 0);
    assert.equal(a.partHint, null);
    assert.equal(a.purgatory, null);
    assert.equal(a.purgatoryVisits, 0);
    for (const key of Object.keys(CONFIG.items)) {
      assert.equal(a.items[key], 0);
      assert.equal(a.bought[key], 0);
    }
  }
  assert.notEqual(survivors[0].items, survivors[1].items);
  assert.notEqual(survivors[0].bought, survivors[0].items);
  assert.notEqual(survivors[0].stats, hunters[0].stats);
  for (const a of hunters) {
    assert.equal(a.disguiseUntil, 0);
    assert.equal(a.disguiseAs, null);
    assert.equal(a.passageReadyAt, 0);
    assert.equal(a.carryingRelic, false);
    assert.equal(a.mazeReturn, null);
  }
});

test('a player takes their class, preserving requested killer order and briefing duration', () => {
  const pair = ['banshee', 'phantom'];
  const lengthMinutes = CONFIG.match.lengthsMinutes[0];
  for (const player of [{ side: 'survivor', cls: 'warden' }, { side: 'killer', cls: 'phantom' }]) {
    const state = createState({ seed: 10, lengthMinutes, player, killers: pair });
    assert.equal(state.clock, lengthMinutes * 60);
    assert.equal(state.matchLength, state.clock);
    const duration = player.side === 'killer'
      ? CONFIG.match.placementPlayerKiller : CONFIG.match.placementPlayerSurvivor;
    assert.equal(state.placementEndsAt, duration);
    assert.deepEqual(killers(state).map(a => a.cls), pair);
    const human = getActor(state, state.playerId);
    assert.equal(human.cls, player.cls);
    assert.equal(human.side, player.side);
    assert.deepEqual(state.actors.filter(a => !a.isBot), [human]);
  }
});

test('killer selection is seeded, distinct and always includes the human killer', () => {
  for (const cls of Object.keys(CONFIG.killers)) {
    for (const pair of [undefined, ['phantom', 'phantom'], ['butcher', 'banshee']]) {
      const options = { seed: 99, player: { side: 'killer', cls }, killers: pair };
      const state = createState(options);
      const replay = createState(options);
      assert.deepEqual(state.actors, replay.actors);
      assert.equal(state.rng.next(), replay.rng.next());
      assert.equal(new Set(killers(state).map(a => a.cls)).size, 2);
      assert.equal(getActor(state, state.playerId).cls, cls);
    }
  }
});

test('state helpers follow the current zone, life status, clock and event queue', () => {
  const state = createState({ seed: 0 });
  const [a, b] = state.actors;
  const first = makeId(state, 'task');
  const second = makeId(state, 'task');
  assert.ok(first.startsWith('task') && second.startsWith('task') && first !== second);
  const event = { type: 'phase', phase: 'match' };
  emit(state, event);
  assert.deepEqual(state.events, [event]);
  assert.ok(isActive(state, a));
  b.status = 'dead';
  a.status = 'purgatory';
  a.zone = 'purgatory:s0';
  state.zones[a.zone] = { id: a.zone, kind: 'purgatory', grid: { id: a.zone } };
  assert.equal(gridOf(state, a), state.zones[a.zone].grid);
  assert.ok(!isActive(state, a) && !isActive(state, b));
  assert.deepEqual(livingSurvivors(state).map(s => s.id), ['s2', 's3']);
  const k = killers(state)[0];
  k.rootUntil = state.book.weakenedUntil = 20;
  assert.ok(isWeakened(state) && isRooted(state, k) && isActive(state, k));
  state.time = 20;
  assert.ok(!isWeakened(state) && !isRooted(state, k));
});

function carry(state, killer) {
  killer.carryingRelic = true;
  state.relic.where = 'carried';
  state.relic.carrierId = killer.id;
}

test('only the carrier can drop, at their current position, exactly once', () => {
  const state = createState({ seed: 0 });
  const [a, b] = killers(state);
  carry(state, a);
  dropRelic(state, b);
  assert.equal(state.relic.carrierId, a.id);
  dropRelic(state, a);
  dropRelic(state, a);
  assert.deepEqual(state.relic, { x: a.x, z: a.z, where: 'dropped', carrierId: null });
  assert.equal(a.carryingRelic, false);
  assert.deepEqual(state.events.map(e => e.type), ['relicDropped']);
  assert.equal(state.events[0].actorId, a.id);
});

test('stun interrupts, drops the relic and protects through the post-stun window', () => {
  const state = createState({ seed: 2 });
  const k = killers(state)[0];
  const duration = CONFIG.items.salt.stun;
  state.time = 12;
  k.channel = { kind: 'deliver' };
  carry(state, k);
  assert.equal(stun(state, k, duration, 's2'), true);
  assert.equal(k.stunUntil, state.time + duration);
  assert.equal(k.stunImmuneUntil, k.stunUntil + CONFIG.killer.stunImmunity);
  assert.ok(isStunned(state, k) && isActive(state, k));
  assert.equal(k.channel, null);
  assert.equal(k.carryingRelic, false);
  assert.equal(state.relic.where, 'dropped');
  assert.deepEqual(state.events.map(e => e.type).sort(), ['relicDropped', 'stun']);
  const event = state.events.find(e => e.type === 'stun');
  assert.equal(event.actorId, 's2');
  assert.equal(event.targetId, k.id);
  assert.equal(stun(state, k, duration, 's0'), false);
  state.time = k.stunUntil;
  assert.ok(!isStunned(state, k));
  k.channel = { kind: 'lift' };
  assert.equal(stun(state, k, duration, 's0'), false);
  assert.equal(k.channel.kind, 'lift');
  assert.equal(state.events.length, 2);
  state.time = k.stunImmuneUntil;
  assert.equal(stun(state, k, duration, 's0'), true);
  assert.equal(state.events.length, 3);
});
