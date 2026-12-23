import test from 'node:test';
import assert from 'node:assert/strict';
import { CONFIG } from '../js/config.js';
import { cellAt, cellCentre, distance, forward, isOpen, lineOfSight } from '../js/sim/geometry.js';
import { inBase } from '../js/sim/map.js';
import { createState, killers, livingSurvivors, stun } from '../js/sim/state.js';
import * as powers from '../js/sim/killers.js';
import { warningFor } from '../js/sim/senses.js';

function setup(cls, phase = 'match', seed = 42) {
  const partner = cls === 'butcher' ? 'doppelganger' : 'butcher';
  const state = createState({ seed, killers: [cls, partner] });
  state.phase = phase;
  if (phase === 'match') state.time = state.placementEndsAt;
  const [killer, other] = killers(state);
  const survivors = livingSurvivors(state);
  return { state, killer, other, survivors };
}

function refuse(state, killer) {
  const before = structuredClone({ ...state, rng: null });
  assert.equal(powers.useAbility(state, killer), false);
  assert.deepEqual({ ...state, rng: null }, before);
}

function use(state, killer) {
  const before = state.events.length;
  assert.equal(powers.useAbility(state, killer), true);
  assert.equal(killer.abilityReadyAt, state.time + CONFIG.killers[killer.cls].ability.cooldown);
  const events = state.events.slice(before).filter(e => e.type === 'ability');
  assert.equal(events.length, 1);
  const [event] = events;
  assert.equal(event.ability, killer.cls);
  assert.equal(event.actorId, killer.id);
  assert.equal(event.zone, killer.zone);
  assert.equal(event.x, killer.x);
  assert.equal(event.z, killer.z);
}

function addPart(state, killer, type) {
  const part = {
    id: killer.id + type, ownerId: killer.id, type, destroyed: false, ...state.map.altar,
  };
  state.parts.push(part);
  return part;
}

function destroy(state, killer, type) {
  const part = addPart(state, killer, type);
  assert.ok(powers.partIntact(state, killer, type));
  const [survivor] = livingSurvivors(state);
  const interaction = powers.interactions(state, survivor).find(i => i.id === part.id);
  powers.complete(state, survivor, interaction);
  assert.equal(powers.partIntact(state, killer, type), false);
}

for (const cls of Object.keys(CONFIG.killers)) {
  test(cls + ' refuses every blocked cast without changing state or consuming randomness', () => {
    const blocks = [
      s => { s.phase = 'placement'; },
      s => { s.phase = 'over'; },
      s => { s.book.weakenedUntil = s.time + CONFIG.book.weaken; },
      (s, k) => { k.stunUntil = s.time + CONFIG.step; },
      (s, k) => { k.rootUntil = s.time + CONFIG.step; },
      (s, k) => { k.abilityReadyAt = s.time + CONFIG.step; },
      (s, k) => { k.carryingRelic = true; },
      (s, k) => { k.zone = 'maze:door'; },
      (s, k) => { k.status = 'dead'; },
    ];
    for (const block of blocks) {
      const { state, killer } = setup(cls);
      block(state, killer);
      refuse(state, killer);
      assert.equal(state.rng.next(), setup(cls).state.rng.next());
    }
  });

  test(cls + ' starts with intact parts, casts at timer equality and pays the configured cooldown', () => {
    const { state, killer } = setup(cls);
    for (const type of Object.keys(CONFIG.killers[cls].parts)) {
      assert.ok(powers.partIntact(state, killer, type));
    }
    assert.equal(powers.speedFactor(state, killer), 1);
    assert.equal(powers.attackCooldownFor(state, killer), CONFIG.killer.attackCooldown);
    assert.equal(powers.damageFor(state, killer), CONFIG.killers[cls].damage);
    assert.equal(powers.hearingRange(state, killer), CONFIG.killer.hearing);
    assert.equal(powers.sightRange(state, killer), CONFIG.killer.sight);
    assert.equal(powers.handlingFactor(state, killer), 1);
    assert.equal(powers.showsOutline(state, killer), false);
    assert.equal(powers.isDisguised(state, killer), false);
    state.book.weakenedUntil = killer.abilityReadyAt = killer.stunUntil = killer.rootUntil = state.time;
    use(state, killer);
    refuse(state, killer);
  });
}

test('placement previews the floor ahead and only accepts new parts of that killer during placement', () => {
  const { state, killer, other, survivors } = setup('butcher', 'placement');
  const pose = powers.partPose(state, killer);
  const dir = forward(killer.yaw);
  assert.ok(pose.valid);
  assert.equal(pose.x, killer.x + dir.x * CONFIG.cell / 2);
  assert.equal(pose.z, killer.z + dir.z * CONFIG.cell / 2);
  assert.equal(pose.yaw, killer.yaw);
  assert.deepEqual(state.parts, []);
  for (const type of ['eyes', 'missing', 'constructor']) {
    assert.equal(powers.placePart(state, killer, type), false);
  }
  assert.equal(powers.placePart(state, survivors[0], 'arm'), false);
  assert.equal(powers.placePart(state, killer, 'heart'), true);
  const [heart] = state.parts;
  assert.deepEqual(heart, {
    id: heart.id, ownerId: killer.id, type: 'heart', x: pose.x, z: pose.z, destroyed: false,
  });
  assert.ok(heart.id);
  const [event] = state.events;
  assert.equal(event.type, 'partPlaced');
  assert.equal(event.actorId, killer.id);
  assert.equal(event.partId, heart.id);
  assert.equal(event.zone, killer.zone);
  assert.equal(event.x, heart.x);
  assert.equal(event.z, heart.z);
  Object.assign(other, { x: killer.x, z: killer.z, yaw: killer.yaw });
  assert.equal(powers.placePart(state, other, 'legs'), true);
  killer.x += CONFIG.killer.minPartSpacing - 0.1;
  assertInvalidPose(state, killer);
  killer.x = heart.x + CONFIG.killer.minPartSpacing;
  assert.ok(powers.partPose(state, killer).valid);
  assert.equal(powers.placePart(state, killer, 'heart'), false);
  assert.equal(powers.placePart(state, killer, 'legs'), true);
  assert.equal(new Set(state.parts.map(p => p.id)).size, 3);
  killer.x = state.map.altar.x;
  killer.z = state.map.altar.z;
  killer.yaw = 0;
  assert.ok(powers.partPose(state, killer).valid);
  for (const phase of ['match', 'over']) {
    state.phase = phase;
    assert.equal(powers.placePart(state, killer, 'arm'), false);
  }
  assert.equal(state.parts.length, 3);
  assert.equal(state.events.length, 3);
});

function assertInvalidPose(state, killer) {
  const pose = powers.partPose(state, killer);
  assert.equal(pose.valid, false);
  assert.ok(pose.reason.trim());
  const count = state.parts.length;
  assert.equal(powers.placePart(state, killer, 'arm'), false);
  assert.equal(state.parts.length, count);
}

test('placement rejects the base, door cells, solids, out of bounds, other zones and a hidden floor', () => {
  const { state, killer } = setup('butcher', 'placement');
  const { doors, grid, relicHome, props } = state.map;
  const doorway = doors.find(d => d.axis === 'x');
  const prop = cellCentre(props[0].cx, props[0].cz);
  for (const target of [relicHome, doorway, prop, cellCentre(0, 0), { x: -1, z: 0 }]) {
    Object.assign(killer, { x: target.x - CONFIG.cell / 2, z: target.z, yaw: -Math.PI / 2 });
    assertInvalidPose(state, killer);
  }
  Object.assign(killer, state.map.killerSpawns[0], { zone: 'maze:door' });
  assertInvalidPose(state, killer);
  grid.cells[5 * grid.cols + 14] = 1;
  Object.assign(killer, { zone: 'mansion', x: 27.58, z: 10.5, yaw: -Math.atan2(4, 3) });
  const { x, z } = powers.partPose(state, killer);
  assert.ok(isOpen(grid, x, z));
  assert.ok(!lineOfSight(grid, killer.x, killer.z, x, z));
  assertInvalidPose(state, killer);
});

test('only active mansion survivors can destroy parts, once, by completing a named hold', () => {
  const { state, killer, other, survivors: [actor, away, dead] } = setup('butcher');
  const heart = addPart(state, killer, 'heart');
  const face = addPart(state, other, 'face');
  const options = powers.interactions(state, actor);
  assert.deepEqual(options.map(i => i.id).sort(), [heart.id, face.id].sort());
  const hold = options.find(i => i.id === heart.id);
  assert.equal(hold.kind, 'part');
  assert.equal(hold.label, 'Destroy the Butcher\'s Heart');
  assert.equal(hold.duration, CONFIG.part.destroy);
  assert.equal(hold.x, heart.x);
  assert.equal(hold.z, heart.z);
  away.zone = 'purgatory:' + away.id;
  dead.status = 'dead';
  for (const invalid of [away, dead, killer]) {
    assert.deepEqual(powers.interactions(state, invalid), []);
    powers.complete(state, invalid, hold);
  }
  state.phase = 'placement';
  assert.deepEqual(powers.interactions(state, actor), []);
  powers.complete(state, actor, hold);
  state.phase = 'match';
  powers.complete(state, actor, { ...hold, kind: 'task' });
  assert.equal(heart.destroyed, false);
  powers.complete(state, actor, hold);
  powers.complete(state, actor, hold);
  assert.equal(heart.destroyed, true);
  assert.equal(actor.stats.parts, 1);
  assert.deepEqual(powers.interactions(state, actor).map(i => i.id), [face.id]);
  assert.equal(state.events.length, 1);
  const [event] = state.events;
  assert.equal(event.type, 'partDestroyed');
  assert.equal(event.actorId, actor.id);
  assert.equal(event.ownerId, killer.id);
  assert.equal(event.partId, heart.id);
  assert.equal(event.part, heart.type);
  assert.equal(event.zone, actor.zone);
  assert.equal(event.x, heart.x);
  assert.equal(event.z, heart.z);
});

function step(state) {
  state.time += CONFIG.step;
  state.events.length = 0;
  powers.update(state, CONFIG.step);
}

test('each survivor alerts the owner once per channel, including switching and restarting', () => {
  const { state, killer, survivors: [a, b] } = setup('butcher');
  const arm = addPart(state, killer, 'arm');
  const heart = addPart(state, killer, 'heart');
  const [first, second] = powers.interactions(state, a);
  a.channel = { ...first, progress: CONFIG.step };
  b.channel = { ...first, kind: 'task' };
  step(state);
  assert.equal(state.events.length, 1);
  const [event] = state.events;
  assert.equal(event.type, 'partAttacked');
  assert.equal(event.actorId, a.id);
  assert.equal(event.partId, arm.id);
  assert.equal(event.ownerId, killer.id);
  assert.equal(event.zone, a.zone);
  assert.equal(event.x, arm.x);
  assert.equal(event.z, arm.z);
  a.channel = { ...a.channel, progress: 2 * CONFIG.step };
  step(state);
  assert.deepEqual(state.events, []);
  a.channel = null;
  b.channel = { ...first, progress: 0 };
  step(state);
  assert.deepEqual(state.events.map(e => e.actorId), [b.id]);
  a.channel = { ...first, progress: 0 };
  b.channel = { ...second, progress: 0 };
  step(state);
  assert.deepEqual(state.events.map(e => e.partId).sort(), [arm.id, heart.id].sort());
  step(state);
  assert.deepEqual(state.events, []);
});

function traits(state, killer) {
  const { speedFactor, damageFor, attackCooldownFor, sightRange, hearingRange, handlingFactor, showsOutline } = powers;
  const factors = { speedFactor, damageFor, attackCooldownFor, sightRange, hearingRange, handlingFactor, showsOutline };
  return Object.fromEntries(Object.entries(factors).map(([name, read]) => [name, read(state, killer)]));
}

// Parts with no change here act on an ability or on the warnings, tested with those.
const PART_CHANGES = {
  phantom: {
    shroud: () => ({ showsOutline: true }),
    feet: part => ({ speedFactor: part.speed }),
    eyes: part => ({ sightRange: CONFIG.killer.sight * part.sight }),
  },
  butcher: {
    arm: part => ({ damageFor: CONFIG.killers.butcher.damage * part.damage }),
    heart: () => ({}),
    legs: part => ({ speedFactor: part.speed }),
  },
  banshee: {
    tongue: () => ({}),
    ears: () => ({ hearingRange: 0 }),
    hands: part => ({ handlingFactor: part.handling }),
  },
  doppelganger: {
    face: () => ({}),
    skin: () => ({}),
    legs: part => ({ speedFactor: part.speed }),
  },
};

test('each part alone changes only the trait the design names, and only for its owner', () => {
  for (const [cls, parts] of Object.entries(PART_CHANGES)) {
    const configured = CONFIG.killers[cls].parts;
    assert.deepEqual(Object.keys(parts), Object.keys(configured));
    for (const [type, change] of Object.entries(parts)) {
      const { state, killer, other } = setup(cls);
      const before = traits(state, killer);
      const partner = traits(state, other);
      destroy(state, killer, type);
      assert.deepEqual(traits(state, killer), { ...before, ...change(configured[type]) }, cls + ' ' + type);
      assert.deepEqual(traits(state, other), partner, cls + ' ' + type);
      assert.ok(powers.partIntact(state, other, type));
    }
  }
});

test('Shroud shows the Phantom, Feet slow it, Eyes reduce sight', () => {
  const { state, killer, other } = setup('phantom');
  const { feet, eyes } = CONFIG.killers.phantom.parts;
  destroy(state, killer, 'shroud');
  assert.ok(powers.showsOutline(state, killer));
  assert.equal(powers.showsOutline(state, other), false);
  destroy(state, killer, 'feet');
  assert.equal(powers.speedFactor(state, killer), feet.speed);
  destroy(state, killer, 'eyes');
  assert.equal(powers.sightRange(state, killer), CONFIG.killer.sight * eyes.sight);
  assert.equal(powers.sightRange(state, other), CONFIG.killer.sight);
});

test('Butcher Arm and Legs scale damage and speed, Heart only shortens the next frenzy', () => {
  const { state, killer, other } = setup('butcher');
  const { ability, parts, damage } = CONFIG.killers.butcher;
  use(state, killer);
  const end = state.time + ability.duration;
  assert.equal(killer.abilityUntil, end);
  assert.equal(powers.speedFactor(state, killer), ability.speed);
  assert.equal(powers.attackCooldownFor(state, killer), CONFIG.killer.attackCooldown * ability.attackCooldown);
  destroy(state, killer, 'arm');
  assert.equal(powers.damageFor(state, killer), damage * parts.arm.damage);
  destroy(state, killer, 'legs');
  assert.equal(powers.speedFactor(state, killer), ability.speed * parts.legs.speed);
  assert.equal(powers.speedFactor(state, other), 1);
  destroy(state, killer, 'heart');
  assert.equal(killer.abilityUntil, end);
  state.time = end;
  assert.equal(powers.speedFactor(state, killer), parts.legs.speed);
  assert.equal(powers.attackCooldownFor(state, killer), CONFIG.killer.attackCooldown);
  state.time = killer.abilityReadyAt;
  use(state, killer);
  assert.equal(killer.abilityUntil, state.time + ability.duration * parts.heart.abilityDuration);
});

function dashSetup() {
  const { state, killer } = setup('phantom');
  const { grid } = state.map;
  grid.cells.fill(0);
  Object.assign(killer, cellCentre(1, 3), { yaw: -Math.PI / 2 });
  const start = { x: killer.x, z: killer.z };
  const max = CONFIG.killers.phantom.ability.distance;
  return { state, killer, grid, start, max };
}

test('phase dash passes through furniture and walls to the farthest connected floor', () => {
  const { state, killer, grid, start, max } = dashSetup();
  grid.cells[3 * grid.cols + 2] = 1;
  grid.cells[3 * grid.cols + 4] = 2;
  use(state, killer);
  assert.equal(killer.x, start.x + max);
  assert.equal(killer.z, start.z);
  assert.ok(isOpen(grid, killer.x, killer.z, CONFIG.killer.radius));
});

test('dash backs off a diagonal obstacle and map edges just enough to fit the full radius', () => {
  const { state, killer, grid } = dashSetup();
  Object.assign(killer, { x: 5, z: 5, yaw: -3 * Math.PI / 4 });
  grid.cells[5 * grid.cols + 5] = 2;
  use(state, killer);
  assert.ok(isOpen(grid, killer.x, killer.z, CONFIG.killer.radius));
  assert.ok(Math.abs(killer.x - killer.z) < 1e-8);
  assert.ok(distance(killer, { x: 10, z: 10 }) - CONFIG.killer.radius < 1e-5);
  state.time = killer.abilityReadyAt;
  Object.assign(killer, { x: 5, z: 5, yaw: 0 });
  use(state, killer);
  assert.ok(isOpen(grid, killer.x, killer.z, CONFIG.killer.radius));
  assert.ok(killer.z - CONFIG.killer.radius < 1e-5);
});

test('dash never enters an isolated pocket and refuses when no landing exceeds one cell', () => {
  const { state, killer, grid, max } = dashSetup();
  const { cx, cz } = cellAt(grid, killer.x + max, killer.z);
  const i = cz * grid.cols + cx;
  for (const offset of [1, -1, grid.cols, -grid.cols]) grid.cells[i + offset] = 1;
  use(state, killer);
  assert.ok(isOpen(grid, killer.x, killer.z, CONFIG.killer.radius));
  const limit = (cx - 1) * grid.cell - CONFIG.killer.radius;
  assert.ok(killer.x < limit && killer.x > limit - 1e-5);
  state.time = killer.abilityReadyAt;
  killer.x = limit - CONFIG.cell;
  refuse(state, killer);
  killer.x -= 0.001;
  use(state, killer);
  assert.ok(killer.x < limit && killer.x > limit - 0.001);
});

test('a sealed base rejects dash landings until the seal expires', () => {
  const { state, killer } = setup('phantom');
  const { rooms, baseRoomId, relicHome } = state.map;
  const from = { x: relicHome.x, z: rooms.find(r => r.id === baseRoomId).z0 - 3.5 * CONFIG.cell, yaw: Math.PI };
  Object.assign(killer, from);
  state.baseSealedUntil = state.time + CONFIG.survivors.warden.ability.duration;
  use(state, killer);
  assert.ok(!inBase(state.map, killer.x, killer.z));
  assert.ok(isOpen(state.map.grid, killer.x, killer.z, CONFIG.killer.radius));
  Object.assign(killer, from);
  state.time = killer.abilityReadyAt = state.baseSealedUntil;
  use(state, killer);
  assert.ok(inBase(state.map, killer.x, killer.z));
});

test('a dash at a sealed base stops on the threshold, the farthest floor still outside', () => {
  const { state, killer } = setup('phantom');
  const { doors, rooms, baseRoomId } = state.map;
  const base = rooms.find(r => r.id === baseRoomId);
  const door = doors.find(d => d.z === base.z0 - CONFIG.cell / 2 && d.x > base.x0 && d.x < base.x1);
  Object.assign(killer, { x: door.x, z: base.z0 - 2 * CONFIG.cell, yaw: Math.PI });
  state.baseSealedUntil = state.time + CONFIG.step;
  use(state, killer);
  assert.ok(killer.z < base.z0 && killer.z > base.z0 - 1e-5);
});

test('Banshee screams through walls only at active survivors in range and in the same zone', () => {
  const { state, killer, survivors: [near, edge, outside, absent] } = setup('banshee');
  const { ability, parts } = CONFIG.killers.banshee;
  Object.assign(killer, { x: 39, z: 9 });
  Object.assign(near, { x: killer.x, z: killer.z + ability.range * parts.tongue.abilityRange });
  Object.assign(edge, { x: killer.x - ability.range, z: killer.z });
  Object.assign(outside, { x: killer.x + ability.range + 0.1, z: killer.z });
  Object.assign(absent, { x: killer.x, z: killer.z, zone: 'purgatory:s3' });
  assert.ok(!lineOfSight(state.map.grid, killer.x, killer.z, near.x, near.z));
  use(state, killer);
  assert.deepEqual(state.reveals, [near, edge].map(s => ({
    actorId: s.id, until: state.time + ability.reveal, reason: 'scream',
  })));
  assert.equal(near.blurUntil, state.time + ability.blur);
  assert.equal(edge.blurUntil, near.blurUntil);
  assert.equal(outside.blurUntil, 0);
  assert.equal(absent.blurUntil, 0);

  destroy(state, killer, 'tongue');
  destroy(state, killer, 'ears');
  assert.equal(powers.hearingRange(state, killer), parts.ears.hearing * CONFIG.killer.hearing);
  destroy(state, killer, 'hands');
  assert.equal(powers.handlingFactor(state, killer), parts.hands.handling);
  state.time = killer.abilityReadyAt;
  powers.update(state, CONFIG.step);
  absent.zone = 'mansion';
  absent.status = 'dead';
  outside.x = killer.x;
  outside.status = 'purgatory';
  edge.x = killer.x + ability.range * parts.tongue.abilityRange + 0.01;
  const previousBlur = edge.blurUntil;
  use(state, killer);
  assert.deepEqual(state.reveals.map(r => r.actorId), [near.id]);
  assert.equal(edge.blurUntil, previousBlur);
  assert.equal(absent.blurUntil, 0);
  assert.equal(outside.blurUntil, 0);
});

test('update expires reveals of any source at their deadline', () => {
  const { state } = setup('banshee');
  state.reveals = [
    { actorId: 'k0', reason: 'eye', until: state.time - CONFIG.step },
    { actorId: 's0', reason: 'scream', until: state.time },
    { actorId: 'k1', reason: 'trap', until: state.time + CONFIG.step },
  ];
  powers.update(state, CONFIG.step);
  assert.deepEqual(state.reveals.map(r => r.reason), ['trap']);
  step(state);
  assert.deepEqual(state.reveals, []);
});

test('disguise prefers a survivor more than 15 m from all other living survivors', () => {
  const { state, killer, survivors: [a, b, isolated, dead] } = setup('doppelganger');
  Object.assign(a, { x: 5, z: 9 });
  Object.assign(b, { x: a.x + 15, z: a.z });
  Object.assign(isolated, { x: b.x + 15.01, z: b.z });
  Object.assign(dead, { x: isolated.x, z: isolated.z, status: 'dead' });
  use(state, killer);
  assert.equal(killer.disguiseAs, isolated.id);
});

test('disguise picks among the living with the match RNG and refuses with no candidates', () => {
  const choices = new Set();
  for (let seed = 0; seed < 12; seed++) {
    const { state, killer, survivors: [a, b, c, d] } = setup('doppelganger', 'match', seed);
    c.status = 'purgatory';
    d.status = 'dead';
    use(state, killer);
    assert.ok([a.id, b.id].includes(killer.disguiseAs));
    choices.add(killer.disguiseAs);
    const replay = setup('doppelganger', 'match', seed);
    replay.survivors[2].status = c.status;
    replay.survivors[3].status = d.status;
    use(replay.state, replay.killer);
    assert.equal(killer.disguiseAs, replay.killer.disguiseAs);
    a.status = b.status = 'dead';
    state.time = killer.abilityReadyAt;
    refuse(state, killer);
  }
  assert.equal(choices.size, 2);
});

test('Skin stops suppressing warnings without ending disguise, Legs slow, Face affects the next cast', () => {
  const { state, killer } = setup('doppelganger');
  const { ability, parts } = CONFIG.killers.doppelganger;
  use(state, killer);
  const until = state.time + ability.duration;
  assert.equal(killer.disguiseUntil, until);
  assert.ok(powers.isDisguised(state, killer));
  destroy(state, killer, 'skin');
  assert.equal(powers.partIntact(state, killer, 'skin'), false);
  assert.ok(powers.isDisguised(state, killer));
  destroy(state, killer, 'legs');
  assert.equal(powers.speedFactor(state, killer), parts.legs.speed);
  destroy(state, killer, 'face');
  assert.equal(killer.disguiseUntil, until);
  state.time = until - CONFIG.step;
  powers.update(state, CONFIG.step);
  assert.ok(powers.isDisguised(state, killer));
  state.time = until;
  assert.equal(powers.isDisguised(state, killer), false);
  powers.update(state, CONFIG.step);
  assert.equal(killer.disguiseAs, null);
  state.time = killer.abilityReadyAt;
  use(state, killer);
  assert.equal(killer.disguiseUntil, state.time + ability.duration * parts.face.abilityDuration);
});

test('disguise silences the real warnings until Skin is destroyed or the disguise ends', () => {
  for (const end of ['skin', 'stun', 'hook']) {
    const { state, killer, other, survivors: [listener] } = setup('doppelganger');
    other.zone = 'maze:door';
    Object.assign(listener, { x: killer.x + CONFIG.cell, z: killer.z });
    assert.equal(warningFor(state, listener).killerId, killer.id);
    use(state, killer);
    assert.equal(warningFor(state, listener).killerId, null);
    if (end === 'skin') destroy(state, killer, 'skin');
    else if (end === 'stun') stun(state, killer, CONFIG.survivors.vigilante.ability.stun, listener.id);
    else powers.endDisguise(state, killer);
    assert.equal(warningFor(state, listener).killerId, killer.id);
    step(state);
    assert.equal(warningFor(state, listener).killerId, killer.id);
  }
});

test('a new attack breaks disguise via the combat hook or the next update, an old cooldown does not', () => {
  const { state, killer } = setup('doppelganger');
  killer.attackReadyAt = state.time + CONFIG.killer.attackCooldown;
  use(state, killer);
  step(state);
  assert.ok(powers.isDisguised(state, killer));
  state.time = killer.attackReadyAt;
  killer.attackReadyAt += CONFIG.killer.attackCooldown;
  step(state);
  assert.equal(powers.isDisguised(state, killer), false);
  assert.equal(killer.disguiseAs, null);
  state.time = killer.abilityReadyAt;
  use(state, killer);
  powers.endDisguise(state, killer);
  assert.equal(powers.isDisguised(state, killer), false);
  assert.equal(killer.disguiseAs, null);
  assert.ok(killer.disguiseUntil <= state.time);
});

test('a stun ends disguise at once and for good, a stun that fails does not', () => {
  const { state, killer, survivors: [source] } = setup('doppelganger');
  const seconds = CONFIG.survivors.vigilante.ability.stun;
  use(state, killer);
  killer.stunImmuneUntil = state.time + CONFIG.step;
  assert.equal(stun(state, killer, seconds, source.id), false);
  powers.update(state, CONFIG.step);
  assert.ok(powers.isDisguised(state, killer));
  step(state);
  assert.equal(stun(state, killer, seconds, source.id), true);
  assert.equal(powers.isDisguised(state, killer), false);
  powers.update(state, CONFIG.step);
  state.time = killer.stunUntil;
  powers.update(state, CONFIG.step);
  assert.equal(powers.isDisguised(state, killer), false);
  assert.equal(killer.disguiseAs, null);
});

test('the book immediately cancels frenzy and disguise without refunding cooldowns', () => {
  const { state, killer, other } = setup('butcher');
  use(state, killer);
  use(state, other);
  state.book.weakenedUntil = state.time + CONFIG.step;
  assert.equal(powers.isDisguised(state, other), false);
  assert.equal(powers.speedFactor(state, killer), 1);
  assert.equal(powers.attackCooldownFor(state, killer), CONFIG.killer.attackCooldown);
  powers.update(state, CONFIG.step);
  assert.ok(killer.abilityUntil <= state.time);
  assert.equal(other.disguiseAs, null);
  step(state);
  assert.equal(powers.isDisguised(state, other), false);
  assert.equal(powers.speedFactor(state, killer), 1);
  refuse(state, killer);
  refuse(state, other);
});

test('factors compose by owner and config key, including zero and invalid sensory multipliers', t => {
  CONFIG.killers.fixture = {
    name: 'Fixture', damage: 10,
    parts: {
      one: { name: 'One', speed: 0.5, damage: 0.3, hearing: -1, sight: NaN },
      two: { name: 'Two', speed: 0.8, handling: 0, attackCooldown: 2 },
    },
  };
  t.after(() => { delete CONFIG.killers.fixture; });
  const { state, killer } = setup('fixture');
  destroy(state, killer, 'one');
  destroy(state, killer, 'two');
  assert.equal(powers.speedFactor(state, killer), 0.4);
  assert.equal(powers.damageFor(state, killer), 3);
  assert.equal(powers.handlingFactor(state, killer), 0);
  assert.equal(powers.attackCooldownFor(state, killer), CONFIG.killer.attackCooldown * 2);
  for (const range of [powers.sightRange, powers.hearingRange]) {
    const value = range(state, killer);
    assert.ok(Number.isFinite(value) && value >= 0);
  }
});
