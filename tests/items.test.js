import test from 'node:test';
import assert from 'node:assert/strict';
import { CONFIG } from '../js/config.js';
import {
  angleTo, cellAt, cellCentre, cellValue, distance, forward, isOpen, lineOfSight, moveCircle,
} from '../js/sim/geometry.js';
import { inBase, inLair } from '../js/sim/map.js';
import { findPath } from '../js/sim/path.js';
import { createRng } from '../js/sim/rng.js';
import { createState, killers, livingSurvivors } from '../js/sim/state.js';
import { useAbility } from '../js/sim/killers.js';
import {
  buy, canBuy, itemPose, priceFor, update, useSelected,
} from '../js/sim/items.js';

const dt = CONFIG.step;
const { items } = CONFIG;
const MONEY_ITEMS = Object.keys(items).filter(key => !CONFIG.mirror[key]);
const SOUTH = Math.PI;
const EAST = -Math.PI / 2;
const WEST = Math.PI / 2;

// A straight, empty stretch of the long gallery, with a wall to the south at z = 20.
const CORRIDOR = cellCentre(15, 9);
const WALL_Z = 20;

function setup(cls = 'seer', phase = 'match') {
  const state = createState({ seed: 7, killers: ['phantom', 'butcher'] });
  state.phase = phase;
  if (phase === 'match') state.time = state.placementEndsAt;
  const actor = livingSurvivors(state).find(s => s.cls === cls);
  const [first, second] = killers(state);
  return { state, actor, first, second };
}

function snapshot(state) {
  return structuredClone({ ...state, rng: null, events: null });
}

function give(actor, key, count = 1) {
  actor.items[key] = count;
  actor.selected = key;
}

function eventsOf(state, type) {
  return state.events.filter(e => e.type === type);
}

// A refusal reports one short reason and changes nothing else.
function refused(state, actor, type, item, act) {
  const before = snapshot(state);
  state.events = [];
  assert.equal(act(), false);
  assert.deepEqual(snapshot(state), before);
  assert.equal(state.events.length, 1);
  const [event] = state.events;
  assert.equal(event.type, type);
  assert.equal(event.item, item);
  assert.equal(event.actorId, actor.id);
  assert.ok(event.reason.length > 3 && event.reason.length <= 50, event.reason);
  return event.reason;
}

function refuseBuy(state, actor, key) {
  const check = canBuy(state, actor, key);
  assert.equal(check.ok, false);
  const reason = refused(state, actor, 'buyFailed', key, () => buy(state, actor, key));
  assert.equal(reason, check.reason);
  return reason;
}

function refuseUse(state, actor) {
  return refused(state, actor, 'itemFailed', actor.selected, () => useSelected(state, actor));
}

function use(state, actor) {
  const key = actor.selected;
  const held = actor.items[key];
  state.events = [];
  assert.equal(useSelected(state, actor), true);
  assert.equal(actor.items[key], held - 1);
  const used = eventsOf(state, 'itemUsed');
  assert.equal(used.length, 1);
  assert.equal(used[0].item, key);
  assert.equal(used[0].actorId, actor.id);
  assert.equal(used[0].x, actor.x);
  assert.equal(used[0].z, actor.z);
  assert.equal(used[0].zone, actor.zone);
  assert.deepEqual(eventsOf(state, 'itemFailed'), []);
}

// --- shop --------------------------------------------------------------------

test('prices come from the config, with the Warden paying half for traps and fake doors in whole dollars', () => {
  const { state } = setup();
  for (const actor of livingSurvivors(state)) {
    const { discount = {} } = CONFIG.survivors[actor.cls];
    for (const key of Object.keys(items)) {
      const price = priceFor(actor, key);
      assert.ok(Number.isInteger(price));
      assert.equal(price, Math.round(items[key].price * (discount[key] ?? 1)));
    }
  }
  const warden = setup('warden').actor;
  assert.equal(priceFor(warden, 'fakeDoor'), items.fakeDoor.price / 2);
  assert.ok(priceFor(warden, 'trap') < items.trap.price);
  assert.equal(priceFor(warden, 'salt'), items.salt.price);
});

for (const phase of ['placement', 'match']) {
  test('every shop item can be bought in the base with the exact money during ' + phase, () => {
    for (const cls of ['seer', 'warden']) {
      for (const key of MONEY_ITEMS) {
        const { state, actor } = setup(cls, phase);
        actor.money = priceFor(actor, key);
        assert.deepEqual(canBuy(state, actor, key), { ok: true, reason: '' });
        assert.equal(buy(state, actor, key), true);
        assert.equal(actor.money, 0);
        assert.equal(actor.items[key], items[key].uses ?? 1);
        assert.equal(actor.bought[key], 1);
        assert.equal(actor.selected, key);
        assert.equal(state.greatMirror.integrity, 100);
        assert.equal(state.events.length, 1);
        const [event] = state.events;
        assert.equal(event.type, 'bought');
        assert.equal(event.item, key);
        assert.equal(event.actorId, actor.id);
        assert.equal(event.zone, 'mansion');
        assert.equal(event.x, actor.x);
        assert.equal(event.z, actor.z);
      }
    }
  });
}

test('mirrors are paid for with the strength of the Great Mirror, not money', () => {
  for (const key of ['shard', 'standing']) {
    const { state, actor } = setup();
    const { cost } = CONFIG.mirror[key];
    const { carry } = items[key];
    for (let n = 1; n <= carry; n++) {
      assert.equal(buy(state, actor, key), true);
      assert.equal(actor.items[key], n);
      assert.equal(actor.bought[key], n);
      assert.equal(state.greatMirror.integrity, 100 - n * cost);
    }
    assert.equal(actor.money, 0);
    assert.equal(actor.selected, key);
    assert.deepEqual(state.events.map(e => [e.type, e.item]), Array(carry).fill(['bought', key]));
    refuseBuy(state, actor, key);

    actor.items[key] = 0;
    state.greatMirror.integrity = cost - 1;
    assert.match(refuseBuy(state, actor, key), /mirror/i);
    state.greatMirror.integrity = cost;
    assert.equal(buy(state, actor, key), true);
    assert.equal(state.greatMirror.integrity, 0);
  }
});

test('buying selects the item only when nothing usable is in hand', () => {
  const { state, actor } = setup();
  actor.money = 1000;
  buy(state, actor, 'medkit');
  assert.equal(actor.selected, 'medkit');
  buy(state, actor, 'salt');
  assert.equal(actor.selected, 'medkit');
  actor.selected = null;
  buy(state, actor, 'trap');
  assert.equal(actor.selected, 'trap');
  actor.items.trap = 0;
  buy(state, actor, 'shard');
  assert.equal(actor.selected, 'shard');
});

test('the shop is closed outside the base, to killers, to the fallen and once the match is over', () => {
  const blocks = [
    (s, a) => Object.assign(a, CORRIDOR),
    (s, a) => Object.assign(a, s.map.altar),
    (s, a) => { a.zone = 'purgatory:' + a.id; },
    (s, a) => { a.status = 'purgatory'; },
    (s, a) => { a.status = 'dead'; },
    s => { s.phase = 'over'; },
  ];
  for (const block of blocks) {
    for (const key of ['salt', 'shard']) {
      const { state, actor } = setup();
      actor.money = 1000;
      block(state, actor);
      refuseBuy(state, actor, key);
    }
  }
  const { state, first } = setup();
  Object.assign(first, state.map.relicHome);
  for (const key of ['salt', 'shard']) refuseBuy(state, first, key);
});

test('unknown items, thin purses and full pockets are refused', () => {
  const { state, actor } = setup();
  actor.money = 10000;
  for (const key of ['banana', 'constructor', '__proto__', undefined, null, 3]) refuseBuy(state, actor, key);
  for (const key of ['medkit', 'trap', 'fakeDoor', 'glue']) {
    for (let n = 0; n < items[key].carry; n++) assert.equal(buy(state, actor, key), true);
    assert.match(refuseBuy(state, actor, key), /carry/i);
  }
  const poor = setup();
  for (const key of MONEY_ITEMS) {
    poor.actor.money = priceFor(poor.actor, key) - 1;
    assert.match(refuseBuy(poor.state, poor.actor, key), /money/i);
  }
});

test('salt runs out for the match even after it has been thrown', () => {
  const { state, actor } = setup();
  actor.money = 1000;
  for (let n = 0; n < items.salt.perMatch; n++) {
    assert.equal(buy(state, actor, 'salt'), true);
    refuseBuy(state, actor, 'salt');
    use(state, actor);
  }
  assert.equal(actor.items.salt, 0);
  assert.match(refuseBuy(state, actor, 'salt'), /match/i);
});

test('a dagger gives its uses and cannot be topped up while any are left', () => {
  const { state, actor } = setup();
  actor.money = 1000;
  buy(state, actor, 'dagger');
  for (let left = items.dagger.uses; left > 0; left--) {
    assert.equal(actor.items.dagger, left);
    refuseBuy(state, actor, 'dagger');
    use(state, actor);
  }
  assert.equal(buy(state, actor, 'dagger'), true);
  assert.equal(actor.items.dagger, items.dagger.uses);
});

// --- using items ---------------------------------------------------------------

test('a survivor out of play and a killer cannot use items, silently', () => {
  const blocks = [
    (s, a) => { a.status = 'purgatory'; a.zone = 'purgatory:' + a.id; },
    (s, a) => { a.status = 'dead'; },
    s => { s.phase = 'over'; },
  ];
  for (const block of blocks) {
    const { state, actor } = setup();
    give(actor, 'salt');
    block(state, actor);
    const before = snapshot(state);
    assert.equal(useSelected(state, actor), false);
    assert.deepEqual(snapshot(state), before);
    assert.deepEqual(state.events, []);
  }
  const { state, first } = setup();
  assert.equal(useSelected(state, first), false);
});

test('empty hands are refused with a reason', () => {
  const { state, actor } = setup();
  refuseUse(state, actor);
  actor.selected = 'medkit';
  actor.hp = 1;
  refuseUse(state, actor);
});

test('using the last of an item moves on to another one the survivor owns, or to nothing', () => {
  const { state, actor } = setup();
  actor.items.medkit = 1;
  give(actor, 'salt', 2);
  use(state, actor);
  assert.equal(actor.selected, 'salt');
  use(state, actor);
  assert.equal(actor.selected, 'medkit');
  actor.hp = 1;
  use(state, actor);
  assert.equal(actor.selected, null);
});

function duel(key, metres, turn = 0) {
  const match = setup();
  const { state, actor, first, second } = match;
  state.map.grid.cells.fill(0);
  Object.assign(actor, { x: 30, z: 30, yaw: 0.6 });
  const dir = forward(actor.yaw + turn * Math.PI / 180);
  Object.assign(first, { x: actor.x + dir.x * metres, z: actor.z + dir.z * metres });
  Object.assign(second, { x: 5, z: 5 });
  give(actor, key);
  return match;
}

// Survivor and killer on either side of one solid cell, just within the dagger's reach.
function across(key, value) {
  const match = duel(key, 1);
  const { state, actor, first } = match;
  Object.assign(actor, { x: 31.9, z: 31, yaw: EAST });
  Object.assign(first, { x: 34.1, z: 31 });
  state.map.grid.cells[15 * state.map.grid.cols + 16] = value;
  return match;
}

for (const key of ['salt', 'dagger']) {
  const { range, cone, stun } = items[key];

  test(key + ' stuns the killer in front, disguised or not, and is credited once', () => {
    const { state, actor, first, second } = duel(key, range - 0.01, cone / 2 - 0.5);
    Object.assign(first, {
      cls: 'doppelganger', disguiseAs: 's1', disguiseUntil: state.time + 5,
      channel: { kind: 'curse', id: 'm', progress: 1, duration: 2 }, carryingRelic: true,
    });
    Object.assign(state.relic, { where: 'carried', carrierId: first.id });
    use(state, actor);
    assert.equal(first.stunUntil, state.time + stun);
    assert.equal(first.channel, null);
    assert.equal(state.relic.where, 'dropped');
    assert.equal(second.stunUntil, 0);
    assert.equal(actor.stats.stuns, 1);
    assert.equal(first.stats.stunned, 1);
    const [event, ...more] = eventsOf(state, 'stun');
    assert.deepEqual(more, []);
    assert.equal(event.actorId, actor.id);
    assert.equal(event.targetId, first.id);
  });

  test(key + ' is spent on a miss: too far, too wide, behind a wall, elsewhere or immune', () => {
    const misses = [
      () => duel(key, range + 0.01),
      () => duel(key, range / 2, cone / 2 + 0.5),
      () => duel(key, range / 2, 180),
      () => across(key, 1),
      () => {
        const match = duel(key, 1);
        match.first.zone = 'maze:other';
        return match;
      },
      () => {
        const match = duel(key, 1);
        match.first.stunImmuneUntil = match.state.time + 1;
        return match;
      },
    ];
    for (const miss of misses) {
      const { state, actor, first } = miss();
      use(state, actor);
      assert.equal(first.stunUntil, 0);
      assert.deepEqual(eventsOf(state, 'stun'), []);
      assert.ok(!actor.stats.stuns);
      assert.ok(!first.stats.stunned);
    }
  });

  test(key + ' goes to the nearest killer only', () => {
    const { state, actor, first, second } = duel(key, range - 0.1);
    const dir = forward(actor.yaw);
    Object.assign(second, { x: actor.x + dir.x, z: actor.z + dir.z });
    use(state, actor);
    assert.equal(first.stunUntil, 0);
    assert.equal(second.stunUntil, state.time + stun);
  });

  test(key + ' passes over furniture', () => {
    const { state, actor, first } = across(key, 2);
    use(state, actor);
    assert.equal(first.stunUntil, state.time + stun);
  });

  test(key + ' is kept safe until the match starts', () => {
    const { state, actor, first } = duel(key, 1);
    state.phase = 'placement';
    refuseUse(state, actor);
    assert.equal(first.stunUntil, 0);
  });
}

test('a medkit heals up to full health and is refused there', () => {
  const { state, actor } = setup();
  give(actor, 'medkit', 2);
  refuseUse(state, actor);
  actor.hp = actor.maxHp - items.medkit.heal - 5;
  use(state, actor);
  assert.equal(actor.hp, actor.maxHp - 5);
  use(state, actor);
  assert.equal(actor.hp, actor.maxHp);
});

test('glue mends the Great Mirror from inside the base, up to full strength', () => {
  const { state, actor } = setup();
  give(actor, 'glue', 2);
  refuseUse(state, actor);
  state.greatMirror.integrity = 50;
  const home = { x: actor.x, z: actor.z };
  Object.assign(actor, CORRIDOR);
  refuseUse(state, actor);
  Object.assign(actor, home);
  use(state, actor);
  assert.equal(state.greatMirror.integrity, 50 + items.glue.repair);
  assert.equal(eventsOf(state, 'greatRepaired').length, 1);
  state.greatMirror.integrity = 99;
  use(state, actor);
  assert.equal(state.greatMirror.integrity, 100);
});

test('mirrors in hand are set up in front and used up one at a time', () => {
  for (const key of ['shard', 'standing']) {
    const { state, actor } = setup();
    Object.assign(actor, CORRIDOR, { yaw: EAST });
    give(actor, key, 2);
    use(state, actor);
    assert.equal(state.mirrors.length, 1);
    assert.equal(state.mirrors[0].kind, key);
    assert.equal(eventsOf(state, 'mirrorPlaced').length, 1);
    refuseUse(state, actor);
    actor.yaw = SOUTH;
    refuseUse(state, actor);
    assert.equal(state.mirrors.length, 1);
    assert.equal(actor.items[key], 1);
  }
});

// --- traps -----------------------------------------------------------------------

function trapAt(state, actor, x, z) {
  Object.assign(actor, { x: x + items.trap.placeDistance, z, yaw: WEST });
  const pose = itemPose(state, actor, 'trap');
  assert.ok(distance(pose, { x, z }) < 1e-9);
  return pose;
}

test('a trap goes down in front of the survivor, armed, in either phase', () => {
  for (const phase of ['placement', 'match']) {
    const { state, actor } = setup('seer', phase);
    Object.assign(actor, CORRIDOR, { yaw: EAST + 0.2 });
    give(actor, 'trap', 2);
    const before = snapshot(state);
    const pose = itemPose(state, actor, 'trap');
    assert.deepEqual(snapshot(state), before);
    const dir = forward(actor.yaw);
    assert.deepEqual(pose, {
      x: actor.x + dir.x * items.trap.placeDistance, z: actor.z + dir.z * items.trap.placeDistance,
      yaw: actor.yaw, valid: true, reason: '',
    });
    use(state, actor);
    assert.equal(state.traps.length, 1);
    const [trap] = state.traps;
    assert.ok(trap.id);
    assert.deepEqual(trap, { id: trap.id, x: pose.x, z: pose.z, ownerId: actor.id, armed: true });
    const [event] = eventsOf(state, 'trapPlaced');
    assert.equal(event.actorId, actor.id);
    assert.equal(event.x, trap.x);
    assert.equal(event.z, trap.z);
    assert.equal(event.zone, 'mansion');
    refuseUse(state, actor);
    assert.equal(state.traps.length, 1);
  }
});

test('traps keep their distance from each other until one is spent', () => {
  const { state, actor } = setup();
  const { x, z } = CORRIDOR;
  state.traps = [{ id: 'trapA', x, z, ownerId: actor.id, armed: true }];
  assert.equal(trapAt(state, actor, x + 0.99, z).valid, false);
  assert.equal(trapAt(state, actor, x + 1.01, z).valid, true);
  state.traps[0].armed = false;
  assert.equal(trapAt(state, actor, x + 0.5, z).valid, true);
});

test('traps stay off walls, furniture, the plinth and the doorways of the lair', () => {
  const { state, actor } = setup();
  const { map } = state;
  const { relicHome, doors, grid, props } = map;
  assert.equal(trapAt(state, actor, relicHome.x + 2.9, relicHome.z).valid, false);
  assert.equal(trapAt(state, actor, relicHome.x + 3.1, relicHome.z).valid, true);
  let lairDoors = 0;
  for (const d of doors) {
    const side = d.axis === 'x' ? { x: CONFIG.cell, z: 0 } : { x: 0, z: CONFIG.cell };
    const lair = [-1, 1].some(s => inLair(map, d.x + s * side.x, d.z + s * side.z));
    if (lair) lairDoors++;
    Object.assign(actor, d.axis === 'x'
      ? { x: d.x - items.trap.placeDistance, z: d.z, yaw: EAST }
      : { x: d.x, z: d.z - items.trap.placeDistance, yaw: SOUTH });
    assert.equal(itemPose(state, actor, 'trap').valid, !lair, d.id);
  }
  assert.equal(lairDoors, 4);
  const prop = cellCentre(props[0].cx, props[0].cz);
  for (const spot of [prop, cellCentre(0, 0), { x: CORRIDOR.x, z: WALL_Z }, { x: -5, z: 3 }]) {
    const pose = trapAt(state, actor, spot.x, spot.z);
    assert.equal(pose.valid, false);
    assert.ok(pose.reason);
  }

  // Around the corner of a wall, with open floor at both ends.
  grid.cells.fill(0);
  grid.cells[10 * grid.cols + 10] = 1;
  Object.assign(actor, { x: 19.64, z: 20.39, yaw: 0 });
  assert.ok(isOpen(grid, actor.x, actor.z, CONFIG.survivor.radius));
  assert.ok(itemPose(state, actor, 'trap').valid);
  actor.yaw = angleTo(actor, { x: 20.5, z: 19.54 });
  const pose = itemPose(state, actor, 'trap');
  assert.ok(isOpen(grid, pose.x, pose.z));
  assert.ok(!lineOfSight(grid, actor.x, actor.z, pose.x, pose.z));
  assert.equal(pose.valid, false);
});

test('nothing can be placed from outside the mansion or by the fallen', () => {
  for (const key of ['trap', 'fakeDoor']) {
    for (const change of [{ zone: 'purgatory:s0' }, { status: 'dead' }]) {
      const { state, actor } = setup();
      Object.assign(actor, CORRIDOR, { yaw: SOUTH }, change);
      const pose = itemPose(state, actor, key);
      assert.equal(pose.valid, false);
      assert.ok(pose.reason);
    }
  }
});

function armed(kind = 'butcher') {
  const match = setup();
  const { state, actor, first, second } = match;
  const killer = first.cls === kind ? first : second;
  const other = killer === first ? second : first;
  const trap = { id: 'trapA', x: CORRIDOR.x, z: CORRIDOR.z, ownerId: actor.id, armed: true };
  state.traps.push(trap);
  return { ...match, killer, other, trap };
}

test('a trap holds and reveals the first killer to step on it, then is spent', () => {
  const { state, actor, killer, other, trap } = armed();
  const { radius, root, reveal } = items.trap;
  Object.assign(killer, {
    x: trap.x - radius - 0.01, z: trap.z,
    channel: { kind: 'curse', id: 'm', progress: 1, duration: 2 }, carryingRelic: true,
  });
  Object.assign(state.relic, { where: 'carried', carrierId: killer.id });
  update(state, dt);
  assert.equal(trap.armed, true);
  assert.equal(killer.rootUntil, 0);
  killer.x = trap.x - radius + 0.01;
  update(state, dt);
  assert.equal(trap.armed, false);
  assert.equal(killer.rootUntil, state.time + root);
  assert.equal(killer.stunUntil, 0);
  assert.equal(killer.channel, null);
  assert.equal(killer.carryingRelic, true);
  assert.equal(state.relic.carrierId, killer.id);
  assert.deepEqual(state.reveals, [{ actorId: killer.id, until: state.time + reveal, reason: 'trap' }]);
  const [event, ...more] = eventsOf(state, 'trapSprung');
  assert.deepEqual(more, []);
  assert.equal(event.actorId, actor.id);
  assert.equal(event.targetId, killer.id);
  assert.equal(event.x, trap.x);
  assert.equal(event.z, trap.z);
  assert.equal(event.zone, 'mansion');

  Object.assign(other, { x: trap.x, z: trap.z });
  state.time = killer.rootUntil;
  update(state, dt);
  assert.equal(other.rootUntil, 0);
  assert.equal(killer.rootUntil, state.time);
  assert.equal(state.reveals.length, 1);
});

test('traps ignore survivors, other zones and everyone before the match', () => {
  const { state, actor, killer, trap } = armed();
  Object.assign(actor, { x: trap.x, z: trap.z });
  update(state, dt);
  Object.assign(killer, { x: trap.x, z: trap.z, zone: 'maze:other' });
  state.zones['maze:other'] = { id: 'maze:other', kind: 'maze', grid: state.map.grid, exit: { x: 1, z: 1 } };
  update(state, dt);
  killer.zone = 'mansion';
  state.phase = 'placement';
  update(state, dt);
  assert.equal(trap.armed, true);
  assert.equal(actor.rootUntil, 0);
  assert.equal(killer.rootUntil, 0);
});

test('a trap waits for a killer who is already stunned or held, so it is never wasted', () => {
  for (const key of ['stunUntil', 'rootUntil']) {
    const { state, killer, trap } = armed();
    Object.assign(killer, { x: trap.x, z: trap.z, [key]: state.time + 1 });
    update(state, dt);
    assert.equal(trap.armed, true);
    state.time += 1;
    update(state, dt);
    assert.equal(trap.armed, false);
    assert.equal(killer.rootUntil, state.time + items.trap.root);
  }
});

test('the Phantom dashes over a trap but not onto one', () => {
  const { distance: far } = CONFIG.killers.phantom.ability;
  for (const [gap, caught] of [[far / 2, false], [far, true]]) {
    const { state, killer, trap } = armed('phantom');
    Object.assign(killer, { x: trap.x - gap, z: trap.z, yaw: EAST });
    assert.equal(useAbility(state, killer), true);
    assert.ok(Math.abs(killer.x - trap.x - (far - gap)) < 1e-6);
    update(state, dt);
    assert.equal(!trap.armed, caught);
    assert.equal(killer.rootUntil > state.time, caught);
  }
});

// --- fake doors --------------------------------------------------------------------

const SIDES = [
  { yaw: 0, dx: 0, dz: -1 }, { yaw: SOUTH, dx: 0, dz: 1 },
  { yaw: EAST, dx: 1, dz: 0 }, { yaw: WEST, dx: -1, dz: 0 },
];

test('a fake door fits exactly the wall faces the rules allow, everywhere in the mansion', () => {
  const { state, actor } = setup();
  const { map } = state;
  const { grid } = map;
  const doorway = (cx, cz) => map.doors.some(d => d.cx === cx && d.cz === cz);
  let valid = 0;
  for (let cz = 0; cz < grid.rows; cz++) {
    for (let cx = 0; cx < grid.cols; cx++) {
      if (cellValue(grid, cx, cz) !== 0) continue;
      const centre = cellCentre(cx, cz);
      for (const { yaw, dx, dz } of SIDES) {
        if (cellValue(grid, cx + dx, cz + dz) !== 1) continue;
        Object.assign(actor, centre, { yaw });
        const pose = itemPose(state, actor, 'fakeDoor');
        assert.ok(distance(pose, { x: centre.x + dx, z: centre.z + dz }) < 1e-9);
        assert.ok(distance(forward(pose.yaw), { x: -dx, z: -dz }) < 1e-9);
        const allowed = !inBase(map, centre.x, centre.z) && !inLair(map, centre.x, centre.z) &&
          !doorway(cx, cz) && !doorway(cx + dx + dz, cz + dz + dx) && !doorway(cx + dx - dz, cz + dz - dx);
        assert.equal(pose.valid, allowed, `${cx},${cz} facing ${dx},${dz}: ${pose.reason}`);
        assert.equal(pose.reason === '', allowed);
        if (allowed) valid++;
      }
    }
  }
  assert.ok(valid > 100);
});

test('from anywhere and at any angle, a valid fake door is a clear, whole wall face within reach', () => {
  const { state, actor } = setup();
  const { grid } = state.map;
  const rng = createRng(11);
  let valid = 0;
  for (let i = 0; i < 20000; i++) {
    const x = rng.range(0, grid.cols * grid.cell);
    const z = rng.range(0, grid.rows * grid.cell);
    if (!isOpen(grid, x, z, CONFIG.survivor.radius)) continue;
    Object.assign(actor, { x, z, yaw: rng.range(-4, 4) });
    const pose = itemPose(state, actor, 'fakeDoor');
    assert.equal(pose.valid, pose.reason === '');
    assert.ok(Number.isFinite(pose.x) && Number.isFinite(pose.z) && Number.isFinite(pose.yaw));
    if (!pose.valid) continue;
    valid++;
    const normal = forward(pose.yaw);
    assert.equal(Math.round(Math.abs(normal.x)) + Math.round(Math.abs(normal.z)), 1);
    const front = cellAt(grid, pose.x + normal.x, pose.z + normal.z);
    const behind = cellAt(grid, pose.x - normal.x, pose.z - normal.z);
    assert.equal(cellValue(grid, front.cx, front.cz), 0);
    assert.equal(cellValue(grid, behind.cx, behind.cz), 1);
    assert.ok((actor.x - pose.x) * normal.x + (actor.z - pose.z) * normal.z > 0);
    assert.ok(distance(actor, pose) <= items.fakeDoor.placeDistance + grid.cell / 2);
  }
  assert.ok(valid > 1000);
});

test('aiming at the very corner of a wall never hangs a fake door in thin air', () => {
  const { state, actor } = setup();
  const { grid } = state.map;
  grid.cells.fill(0);
  grid.cells[10 * grid.cols + 10] = 1;
  let valid = 0;
  for (const corner of [{ x: 20, z: 20 }, { x: 22, z: 20 }, { x: 20, z: 22 }, { x: 22, z: 22 }]) {
    for (let i = 0; i < 360; i++) {
      const away = forward(i * Math.PI / 180);
      const spot = { x: corner.x + away.x * 2, z: corner.z + away.z * 2 };
      if (!isOpen(grid, spot.x, spot.z, CONFIG.survivor.radius)) continue;
      Object.assign(actor, spot, { yaw: angleTo(spot, corner) });
      const pose = itemPose(state, actor, 'fakeDoor');
      if (!pose.valid) continue;
      valid++;
      assert.ok(Math.abs(distance(pose, { x: 21, z: 21 }) - 1) < 1e-9);
    }
  }
  assert.ok(valid > 0);
});

test('a fake door needs a wall within reach, free of furniture, other fake doors and the Great Mirror', () => {
  const { state, actor } = setup();
  const { grid, greatMirror } = state.map;
  const stand = (x, z, yaw) => {
    Object.assign(actor, { x, z, yaw });
    return itemPose(state, actor, 'fakeDoor');
  };
  const { placeDistance } = items.fakeDoor;
  const { x } = CORRIDOR;
  assert.equal(stand(x, WALL_Z - placeDistance - 0.01, SOUTH).valid, false);
  assert.equal(stand(x, WALL_Z - placeDistance + 0.01, SOUTH).valid, true);

  const spot = { x, z: WALL_Z, yaw: 0 };
  state.fakeDoors = [{ id: 'fakeA', ...spot, ownerId: actor.id, used: false }];
  assert.equal(stand(x + 0.6, WALL_Z - 1, SOUTH).valid, false);
  assert.equal(stand(x + 2, WALL_Z - 1, SOUTH).valid, true);
  state.fakeDoors[0].used = true;
  assert.equal(stand(x + 0.6, WALL_Z - 1, SOUTH).valid, true);

  const { cx, cz } = cellAt(grid, x, WALL_Z - 1);
  grid.cells[cz * grid.cols + cx] = 2;
  assert.equal(stand(x, WALL_Z - 2.5, SOUTH).valid, false);

  const pose = stand(greatMirror.x, greatMirror.z - 2, SOUTH);
  assert.equal(pose.valid, false);
  assert.match(pose.reason, /mirror/i);
});

test('placing a fake door records it, facing into the room', () => {
  const { state, actor } = setup('warden');
  Object.assign(actor, CORRIDOR, { x: CORRIDOR.x + 0.7, yaw: SOUTH - 0.3 });
  give(actor, 'fakeDoor');
  use(state, actor);
  assert.equal(state.fakeDoors.length, 1);
  const [door] = state.fakeDoors;
  assert.deepEqual({ ...door, yaw: 0 }, {
    id: door.id, x: CORRIDOR.x, z: WALL_Z, yaw: 0, ownerId: actor.id, used: false,
  });
  assert.ok(Math.abs(door.yaw) < 1e-9);
  assert.ok(!state.map.doors.some(d => d.id === door.id));
  const [event] = eventsOf(state, 'fakeDoorPlaced');
  assert.equal(event.actorId, actor.id);
  assert.equal(event.x, door.x);
  assert.equal(event.z, door.z);
  assert.equal(event.zone, 'mansion');
  give(actor, 'fakeDoor');
  refuseUse(state, actor);
});

function doorway() {
  const match = setup();
  const { state, actor, second: killer, first: other } = match;
  const door = { id: 'fakeA', x: CORRIDOR.x, z: WALL_Z, yaw: 0, ownerId: actor.id, used: false };
  state.fakeDoors.push(door);
  return { ...match, killer, other, door };
}

function walk(state, killer, yaw, metres, speed = CONFIG.killers[killer.cls].speed) {
  const dir = forward(yaw);
  const step = speed * dt;
  const { zone } = killer;
  for (let gone = 0; gone < metres && killer.zone === zone; gone += step) {
    const { grid } = state.zones[zone];
    const to = moveCircle(grid, killer.x, killer.z, dir.x * step, dir.z * step, CONFIG.killer.radius);
    Object.assign(killer, {
      vx: (to.x - killer.x) / dt, vz: (to.z - killer.z) / dt, x: to.x, z: to.z, yaw,
    });
    state.time += dt;
    update(state, dt);
  }
}

test('a killer who walks into a fake door lands in a maze and loses what they were doing', () => {
  const { state, actor, killer, other, door } = doorway();
  Object.assign(killer, {
    x: door.x + 0.3, z: door.z - 0.9, vx: 0.4, vz: 3, carryingRelic: true,
    channel: { kind: 'curse', id: 'm', progress: 1, duration: 2 },
  });
  Object.assign(state.relic, { where: 'carried', carrierId: killer.id });
  const stood = { x: killer.x, z: killer.z };
  update(state, dt);

  const zone = state.zones['maze:' + door.id];
  assert.equal(zone.kind, 'maze');
  assert.equal(killer.zone, zone.id);
  assert.deepEqual({ x: killer.x, z: killer.z, yaw: killer.yaw }, zone.entry);
  assert.equal(killer.vx, 0);
  assert.equal(killer.vz, 0);
  assert.deepEqual(killer.mazeReturn, { ...stood, yaw: door.yaw });
  assert.equal(killer.channel, null);
  assert.equal(killer.carryingRelic, false);
  assert.deepEqual(state.relic, { ...stood, where: 'dropped', carrierId: null });
  assert.equal(door.used, true);
  assert.deepEqual(state.events.map(e => e.type), ['relicDropped', 'mazeEntered']);
  const event = state.events[1];
  assert.equal(event.actorId, actor.id);
  assert.equal(event.targetId, killer.id);
  assert.equal(event.x, door.x);
  assert.equal(event.z, door.z);
  assert.equal(event.zone, 'mansion');
  assert.doesNotThrow(() => JSON.stringify({ ...state, rng: null }));

  Object.assign(other, { ...stood, vz: 3 });
  update(state, dt);
  assert.equal(other.zone, 'mansion');
});

test('the way out of the maze leads back to where the killer stood, once', () => {
  const { state, killer, door } = doorway();
  Object.assign(killer, { x: door.x, z: door.z - 2.5 });
  walk(state, killer, SOUTH, 3);
  const { id, grid, exit } = state.zones[killer.zone];
  const back = { ...killer.mazeReturn };
  for (const point of findPath(grid, killer, exit, { radius: CONFIG.killer.radius })) {
    if (killer.zone !== id) break;
    walk(state, killer, angleTo(killer, point), distance(killer, point));
  }
  assert.equal(killer.zone, 'mansion');
  assert.deepEqual({ x: killer.x, z: killer.z, yaw: killer.yaw }, back);
  assert.ok(distance(forward(killer.yaw), forward(door.yaw)) < 1e-9);
  assert.equal(killer.mazeReturn, null);
  assert.deepEqual(Object.keys(state.zones), ['mansion']);
  const [event, ...more] = eventsOf(state, 'mazeEscaped');
  assert.deepEqual(more, []);
  assert.equal(event.actorId, killer.id);
  assert.equal(event.x, back.x);
  assert.equal(event.z, back.z);
  assert.equal(event.zone, 'mansion');

  walk(state, killer, SOUTH, 2);
  assert.equal(killer.zone, 'mansion');
  assert.equal(eventsOf(state, 'mazeEntered').length, 1);
});

test('the exit only opens within a metre', () => {
  const { state, killer, door } = doorway();
  Object.assign(killer, { x: door.x, z: door.z - 0.8, vz: 3 });
  update(state, dt);
  const { id, exit } = state.zones[killer.zone];
  Object.assign(killer, { x: exit.x + 1.01, z: exit.z });
  update(state, dt);
  assert.equal(killer.zone, id);
  killer.x = exit.x + 0.99;
  update(state, dt);
  assert.equal(killer.zone, 'mansion');
});

test('walking past, weaving, sliding along the wall or standing still never opens a fake door', () => {
  const degrees = Math.PI / 180;
  for (const speed of [1.2, 3, 4.9, 6.1]) {
    for (let offset = CONFIG.killer.radius; offset < 2.5; offset += 0.1) {
      for (const drift of [-25, -10, 0, 10, 25]) {
        for (const heading of [EAST, WEST]) {
          const { state, killer, door } = doorway();
          const side = heading === EAST ? -1 : 1;
          Object.assign(killer, { x: door.x + side * 3, z: door.z - offset - 1e-6 });
          walk(state, killer, heading + drift * degrees, 6, speed);
          assert.equal(door.used, false, `offset ${offset} drift ${drift}`);
        }
      }
    }
  }
  const { state, killer, door } = doorway();
  Object.assign(killer, { x: door.x, z: door.z - 0.5, vx: 0, vz: 0 });
  update(state, dt);
  killer.vz = -4;
  update(state, dt);
  assert.equal(door.used, false);
});

test('walking at a fake door opens it, straight on or at an angle, at any speed', () => {
  for (const speed of [1.1, 3, 4.9, 6.1]) {
    for (const angle of [-55, -30, 0, 30, 55]) {
      const { state, killer, door } = doorway();
      const dir = forward(SOUTH + angle * Math.PI / 180);
      Object.assign(killer, { x: door.x - dir.x * 2.5, z: door.z - dir.z * 2.5 });
      walk(state, killer, SOUTH + angle * Math.PI / 180, 3, speed);
      assert.equal(door.used, true, `${angle} degrees at ${speed}`);
      assert.equal(killer.zone, 'maze:' + door.id);
    }
  }
});

test('a fake door ignores the far side of its wall, the stunned, the held, survivors and placement', () => {
  const at = (k, door) => Object.assign(k, { x: door.x, z: door.z - 0.8, vx: 0, vz: 3 });
  const blocks = [
    (s, k, d) => { k.z = d.z + 0.1; },
    (s, k, d) => { k.z = d.z - items.fakeDoor.trigger - 0.01; },
    (s, k) => { k.stunUntil = s.time + 1; },
    (s, k) => { k.rootUntil = s.time + 1; },
    s => { s.phase = 'placement'; },
    (s, k, d) => { d.used = true; },
  ];
  for (const block of blocks) {
    const { state, killer, door } = doorway();
    at(killer, door);
    block(state, killer, door);
    update(state, dt);
    assert.equal(killer.zone, 'mansion');
    assert.deepEqual(state.events, []);
  }
  const { state, actor, door } = doorway();
  at(actor, door);
  update(state, dt);
  assert.equal(actor.zone, 'mansion');
  assert.equal(door.used, false);
});

test('a trap in front of a fake door catches the killer before the door does', () => {
  const { state, actor, killer, door } = doorway();
  state.traps.push({ id: 'trapA', x: door.x, z: door.z - 0.8, ownerId: actor.id, armed: true });
  Object.assign(killer, { x: door.x, z: door.z - 0.8, vz: 3 });
  update(state, dt);
  assert.equal(killer.zone, 'mansion');
  assert.equal(killer.rootUntil, state.time + items.trap.root);
  assert.equal(door.used, false);
});

test('two killers can be lost in two mazes, and the same seed builds the same maze', () => {
  function run() {
    const { state, actor, killer, other, door } = doorway();
    const next = { ...door, id: 'fakeB', x: door.x + 4, ownerId: actor.id };
    state.fakeDoors.push(next);
    Object.assign(killer, { x: door.x, z: door.z - 0.8, vz: 3 });
    Object.assign(other, { x: next.x, z: next.z - 0.8, vz: 3 });
    update(state, dt);
    return { state, killer, other };
  }
  const { state, killer, other } = run();
  assert.notEqual(killer.zone, other.zone);
  assert.deepEqual(Object.keys(state.zones).sort(), ['mansion', 'maze:fakeA', 'maze:fakeB']);
  assert.deepEqual(run().state.zones, state.zones);
  const stays = killer.zone;
  const { exit } = state.zones[other.zone];
  Object.assign(other, exit);
  update(state, dt);
  assert.equal(other.zone, 'mansion');
  assert.equal(killer.zone, stays);
  assert.deepEqual(Object.keys(state.zones).sort(), ['mansion', stays]);
});
