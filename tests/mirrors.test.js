import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { CONFIG } from '../js/config.js';
import { angleDiff, cellAt, distance, forward, isOpen } from '../js/sim/geometry.js';
import { createState, getActor } from '../js/sim/state.js';

// Control the handling penalty independently of the killer rules under development.
const mirrorsUrl = import.meta.resolve('../js/sim/mirrors.js?test');
const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL !== mirrorsUrl || specifier !== './killers.js') return nextResolve(specifier, context);
    const source = 'export const handlingFactor = (state, killer) => killer.handling ?? 1;';
    return { url: 'data:text/javascript,' + encodeURIComponent(source), shortCircuit: true };
  },
});
const {
  mirrorShows, mirrorView, update, visibleKillers, findPassages, mirrorPose, placeMirror,
  takeFromGreat, liftDuration, baseSpeedFactor, repairGreat, interactions, complete,
} = await import(mirrorsUrl);
hooks.deregister();

const { mirror, passage, relic } = CONFIG;

function scene() {
  const state = createState({ seed: 81, killers: ['banshee', 'doppelganger'] });
  state.map.grid.cells.fill(0);
  state.map.doors = [];
  const survivor = getActor(state, 's0');
  const killer = getActor(state, 'k0');
  const other = getActor(state, 'k1');
  other.zone = 'maze:test';
  Object.assign(survivor, { x: 25, z: 22, yaw: Math.PI });
  Object.assign(killer, { x: 25, z: 19 });
  return { state, survivor, killer, other };
}

function addMirror(state, x = 25, z = 25, yaw = 0, kind = 'standing') {
  const m = { id: 'm' + state.mirrors.length, x, z, yaw, kind, cursed: false, ownerId: 's0' };
  state.mirrors.push(m);
  return m;
}

function tile(state, x, z, value) {
  const grid = state.map.grid;
  const { cx, cz } = cellAt(grid, x, z);
  grid.cells[cz * grid.cols + cx] = value;
}

function close(actual, expected) {
  assert.ok(Math.abs(actual - expected) < 1e-8, `${actual} != ${expected}`);
}

test('reflection crosses the glass at the depth-weighted point, including both edges', () => {
  const { state, survivor, killer } = scene();
  const m = addMirror(state);
  const view = [{ killerId: killer.id, mirrorId: m.id }];
  // (23,22) to the image (29,31) crosses z=25 one third of the way along, at x=25.
  survivor.x = 23;
  killer.x = 29;
  assert.deepEqual(mirrorView(state, survivor), view);
  for (const sign of [-1, 1]) {
    killer.x = 29 + sign * 3 * mirror.standing.width / 2;
    assert.deepEqual(mirrorView(state, survivor), view);
    m.kind = 'shard';
    assert.deepEqual(mirrorView(state, survivor), []);
    m.kind = 'standing';
    killer.x += sign * 0.001;
    assert.ok(mirrorShows(state, m, killer.x, killer.z));
    assert.deepEqual(mirrorView(state, survivor), []);
  }
});

test('both actors must be on the front side and in the mansion', () => {
  const { state, survivor, killer } = scene();
  const m = addMirror(state);
  for (const actor of [survivor, killer]) {
    const z = actor.z;
    for (actor.z of [m.z, m.z + 1]) assert.deepEqual(mirrorView(state, survivor), []);
    actor.z = z;
    actor.zone = 'maze:test';
    assert.deepEqual(mirrorView(state, survivor), []);
    actor.zone = 'mansion';
  }
  survivor.z = m.z - mirror.standing.range - 1;
  assert.equal(mirrorView(state, survivor).length, 1);
  killer.z = survivor.z;
  assert.deepEqual(mirrorView(state, survivor), []);
  Object.assign(survivor, { x: 21, z: 24 });
  Object.assign(killer, { x: 29, z: 24 });
  assert.deepEqual(mirrorView(state, survivor), [], 'centred reflection outside the cone');
});

test('a wall blocks either reflected leg, low furniture and a wall between the actors do not', () => {
  const { state, survivor, killer } = scene();
  const m = addMirror(state);
  Object.assign(survivor, { x: 19, z: 19 });
  killer.x = 31;
  tile(state, 25, 19, 1);
  for (const x of [21, 29]) {
    tile(state, x, 21, 1);
    assert.deepEqual(mirrorView(state, survivor), []);
    assert.equal(mirrorShows(state, m, killer.x, killer.z), x !== 29);
    tile(state, x, 21, 2);
    assert.equal(mirrorView(state, survivor).length, 1);
  }
});

test('reflection checks the actual bounce point even when the centre is occluded', () => {
  const { state, survivor, killer } = scene();
  const m = addMirror(state, 23.8, 25);
  survivor.x = killer.x = 24.3;
  tile(state, 23, 23, 1);
  assert.equal(mirrorShows(state, m, killer.x, killer.z), false);
  assert.deepEqual(mirrorView(state, survivor), [{ killerId: killer.id, mirrorId: m.id }]);
});

// Sample the broken path across the pane and just beyond both edges. Its minimum
// is the point of equal angles. Refine the best interval without using an image.
function shortestPathOnGlass(m, eye, target) {
  const half = mirror[m.kind].width / 2;
  const dx = Math.cos(m.yaw);
  const dz = -Math.sin(m.yaw);
  let best = 0;
  let length = Infinity;
  let step = half / 64;
  for (const count of [65, 32, 32]) {
    const centre = best;
    for (let i = -count; i <= count; i++) {
      const t = centre + i * step;
      const x = m.x + dx * t;
      const z = m.z + dz * t;
      const path = Math.hypot(x - eye.x, z - eye.z) + Math.hypot(x - target.x, z - target.z);
      if (path < length) {
        length = path;
        best = t;
      }
    }
    step /= 32;
  }
  return Math.abs(best) <= half;
}

test('random rotated reflections agree with a brute-force search across the pane', () => {
  const { state, survivor, killer } = scene();
  const m = addMirror(state);
  const { range, pick } = state.rng;
  let hits = 0;
  for (let i = 0; i < 1500; i++) {
    Object.assign(m, {
      kind: pick(['standing', 'shard']), yaw: range(-Math.PI, Math.PI),
      x: range(20, 46), z: range(20, 34),
    });
    const maxAngle = mirror.cone * Math.PI / 360;
    const offset = range(-maxAngle, maxAngle);
    const d = range(1, mirror[m.kind].range * 1.25);
    const dir = forward(m.yaw + offset);
    killer.x = m.x + dir.x * d;
    killer.z = m.z + dir.z * d;
    const eyeDir = forward(m.yaw - offset + range(-0.6, 0.6));
    const eyeDistance = range(1, 14);
    survivor.x = m.x + eyeDir.x * eyeDistance;
    survivor.z = m.z + eyeDir.z * eyeDistance;
    const n = forward(m.yaw);
    const front = (survivor.x - m.x) * n.x + (survivor.z - m.z) * n.z > 0;
    const expected = front && d <= mirror[m.kind].range && shortestPathOnGlass(m, survivor, killer);
    const seen = mirrorView(state, survivor).some(v => v.mirrorId === m.id);
    assert.equal(seen, expected, 'placement ' + i);
    if (seen) hits++;
  }
  assert.ok(hits > 100 && hits < 1400);
});

test('map coverage uses the range and full cone of each glass, excluding the plane itself', () => {
  const { state } = scene();
  for (const kind of ['standing', 'shard', 'great']) {
    const m = kind === 'great' ? 'great' : addMirror(state, 25, 25, 0, kind);
    const { x, z } = m === 'great' ? state.greatMirror : m;
    const { range } = mirror[kind];
    assert.ok(mirrorShows(state, m, x, z - range));
    assert.ok(!mirrorShows(state, m, x, z - range - 0.01));
    assert.ok(!mirrorShows(state, m, x, z));
    assert.ok(!mirrorShows(state, m, x, z + 1));
    for (const delta of [-0.01, 0, 0.01]) {
      const dir = forward(mirror.cone * Math.PI / 360 + delta);
      assert.equal(mirrorShows(state, m, x + dir.x * 3, z + dir.z * 3), delta <= 0);
    }
  }
});

test('the Great Mirror reflects and records sightings even exactly against the base wall', () => {
  const state = createState();
  const survivor = getActor(state, 's0');
  const killer = getActor(state, 'k0');
  const m = state.greatMirror;
  survivor.x = killer.x = m.x;
  killer.z = m.z - 3;
  for (const z of [m.z, state.map.rooms.find(r => r.id === 'base').z1]) {
    m.z = z;
    assert.ok(mirrorShows(state, 'great', killer.x, killer.z));
    assert.deepEqual(mirrorView(state, survivor), [{ killerId: killer.id, mirrorId: 'great' }]);
    update(state, CONFIG.step);
    assert.deepEqual(state.sightings.map(s => s.mirrorId), ['great']);
  }
});

test('sightings refresh once per killer and mirror, then linger at the last observed position', () => {
  const { state, killer, other } = scene();
  const first = addMirror(state);
  const second = addMirror(state, 27, 25);
  Object.assign(other, { x: killer.x, z: killer.z, disguiseAs: 's2', disguiseUntil: 10 });
  update(state, CONFIG.step);
  assert.equal(state.sightings.length, 2);
  state.time += CONFIG.step;
  killer.x++;
  other.zone = 'mansion';
  update(state, CONFIG.step);
  assert.equal(state.sightings.length, 4);
  const until = state.time + mirror.sightingLinger;
  for (const m of [first, second]) {
    for (const { id, x, z } of [killer, other]) {
      assert.ok(state.sightings.some(s => s.killerId === id && s.mirrorId === m.id &&
        s.x === x && s.z === z && s.until === until));
    }
  }
  const { x, z } = killer;
  killer.z = 30;
  other.zone = 'maze:test';
  state.time = until - CONFIG.step;
  update(state, CONFIG.step);
  assert.deepEqual(visibleKillers(state), [{ killerId: killer.id, x, z, reason: 'mirror' }]);
  state.time = until;
  assert.deepEqual(visibleKillers(state), []);
  update(state, CONFIG.step);
  assert.deepEqual(state.sightings, []);
});

test('the map prefers live killer reveals over the freshest lingering sighting', () => {
  const { state, killer, other, survivor } = scene();
  const id = killer.id;
  state.sightings.push(
    { killerId: id, mirrorId: 'm1', x: 3, z: 4, until: 4 },
    { killerId: id, mirrorId: 'm2', x: 5, z: 6, until: 3 },
  );
  for (const actor of [survivor, killer, other]) {
    state.reveals.push({ actorId: actor.id, until: 2, reason: 'trap' });
  }
  assert.deepEqual(visibleKillers(state), [{ killerId: id, x: killer.x, z: killer.z, reason: 'trap' }]);
  state.time = 2;
  assert.deepEqual(visibleKillers(state), [{ killerId: id, x: 3, z: 4, reason: 'mirror' }]);
});

function pair() {
  const sceneData = scene();
  const a = addMirror(sceneData.state);
  const b = addMirror(sceneData.state, a.x, a.z - 10, Math.PI);
  return { ...sceneData, a, b };
}

test('only mutually facing standing mirrors can link, including cursed glass', () => {
  const { state, a, b } = pair();
  const link = [{ a: a.id, b: b.id }];
  assert.deepEqual(findPassages(state), link);
  b.cursed = true;
  assert.deepEqual(findPassages(state), link);
  tile(state, 25, 21, 1);
  assert.deepEqual(findPassages(state), []);
  tile(state, 25, 21, 2);
  assert.deepEqual(findPassages(state), link);
  for (const m of [a, b]) {
    m.kind = 'shard';
    assert.deepEqual(findPassages(state), []);
    m.kind = 'standing';
    const yaw = m.yaw;
    m.yaw += passage.facingTolerance * Math.PI / 180;
    assert.deepEqual(findPassages(state), link);
    m.yaw += 0.001;
    assert.deepEqual(findPassages(state), []);
    m.yaw = yaw;
  }
  b.yaw = a.yaw;
  assert.deepEqual(findPassages(state), []);
  b.yaw = Math.PI;
  a.z = b.z + passage.maxDistance;
  assert.deepEqual(findPassages(state), link);
  a.z += 0.001;
  assert.deepEqual(findPassages(state), []);
});

test('preview faces the survivor and predicts the same passage that placement creates', () => {
  const { state, survivor } = scene();
  const facing = addMirror(state, 25, 15, Math.PI);
  const pose = mirrorPose(state, survivor, 'standing');
  assert.ok(pose.valid);
  close(pose.x, survivor.x);
  close(pose.z, survivor.z + mirror.placeDistance);
  close(angleDiff(pose.yaw, 0), 0);
  assert.equal(pose.links, facing.id);
  assert.equal(mirrorPose(state, survivor, 'shard').links, null);
  assert.equal(state.mirrors.length, 1);
  survivor.items.standing = 1;
  assert.equal(placeMirror(state, survivor, 'standing'), true);
  const placed = state.mirrors.at(-1);
  assert.deepEqual(placed, {
    id: placed.id, ownerId: survivor.id, kind: 'standing', cursed: false,
    x: pose.x, z: pose.z, yaw: pose.yaw,
  });
  assert.notEqual(placed.id, facing.id);
  assert.deepEqual(state.passages, [{ a: facing.id, b: placed.id }]);
  assert.equal(survivor.stats.mirrors, 1);
  assert.equal(state.events[0].mirrorId, placed.id);
  checkEvent(state, 'mirrorPlaced', survivor, placed);
  assert.equal(placeMirror(state, survivor, 'shard'), false);
  assert.equal(state.mirrors.length, 2);
  assert.equal(survivor.stats.mirrors, 1);
});

test('placement rejects solids, doorways, relic, other zones and mirrors including the Great Mirror', () => {
  const { state, survivor } = scene();
  const pose = mirrorPose(state, survivor, 'standing');
  function invalid() {
    const p = mirrorPose(state, survivor, 'standing');
    assert.equal(p.valid, false);
    assert.ok(p.reason.length > 0);
    assert.equal(p.links, null);
  }
  for (const value of [1, 2]) {
    tile(state, pose.x, pose.z, value);
    invalid();
    tile(state, pose.x, pose.z, 0);
    tile(state, pose.x, pose.z + mirror.standing.width / 2, value);
    invalid();
    tile(state, pose.x, pose.z + mirror.standing.width / 2, 0);
  }
  state.map.doors.push(cellAt(state.map.grid, pose.x, pose.z));
  invalid();
  state.map.doors.pop();
  Object.assign(state.relic, { x: pose.x, z: pose.z, where: 'dropped' });
  invalid();
  Object.assign(state.relic, state.map.relicHome);
  survivor.zone = 'purgatory:s0';
  invalid();
  survivor.zone = 'mansion';
  const m = addMirror(state, pose.x + mirror.minSpacing, pose.z);
  assert.ok(mirrorPose(state, survivor, 'standing').valid);
  m.x -= 0.01;
  invalid();
  state.mirrors.pop();
  Object.assign(state.greatMirror, { x: pose.x, z: pose.z });
  invalid();
});

test('a shard cannot be placed diagonally through a wall corner onto clear floor', () => {
  const { state, survivor } = scene();
  Object.assign(survivor, { x: 23.4, z: 23.5, yaw: -3 * Math.PI / 4 });
  const pose = mirrorPose(state, survivor, 'shard');
  assert.ok(pose.valid);
  tile(state, 23, 25, 1);
  assert.ok(isOpen(state.map.grid, pose.x, pose.z, mirror.shard.width / 2));
  assert.equal(mirrorPose(state, survivor, 'shard').valid, false);
});

test('taking glass in the base spends exact strength, respecting capacity and inventory', () => {
  for (const kind of ['standing', 'shard']) {
    const state = createState();
    const actor = getActor(state, 's0');
    const { cost } = mirror[kind];
    const { carry } = CONFIG.items[kind];
    const great = state.greatMirror;
    const spawn = { x: actor.x, z: actor.z };
    Object.assign(actor, state.map.altar);
    assert.equal(takeFromGreat(state, actor, kind), false);
    Object.assign(actor, spawn);
    actor.zone = 'purgatory:s0';
    assert.equal(takeFromGreat(state, actor, kind), false);
    actor.zone = 'mansion';
    assert.equal(great.integrity, 100);
    great.integrity = cost - 1;
    assert.equal(takeFromGreat(state, actor, kind), false);
    assert.equal(great.integrity, cost - 1);
    assert.equal(actor.items[kind], 0);
    great.integrity = cost;
    actor.items[kind] = carry - 1;
    assert.equal(takeFromGreat(state, actor, kind), true);
    assert.equal(great.integrity, 0);
    assert.equal(actor.items[kind], carry);
    great.integrity = 100;
    assert.equal(takeFromGreat(state, actor, kind), false);
    assert.equal(great.integrity, 100);
  }
});

test('base protection scales linearly, and repair caps at full strength', () => {
  const state = createState();
  const great = state.greatMirror;
  for (const fraction of [0, 0.25, 0.5, 1]) {
    great.integrity = 100 * fraction;
    close(liftDuration(state), relic.liftAtZero + fraction * (relic.liftAtFull - relic.liftAtZero));
    close(baseSpeedFactor(state), 1 + fraction * (relic.baseSpeedAtFull - 1));
  }
  great.integrity = 0;
  repairGreat(state, CONFIG.items.glue.repair);
  assert.equal(great.integrity, CONFIG.items.glue.repair);
  repairGreat(state, 100);
  assert.equal(great.integrity, 100);
  assert.deepEqual(state.events.map(e => e.type), ['greatRepaired', 'greatRepaired']);
  checkEvent(state, 'greatRepaired', null, great);
});

function checkEvent(state, type, actor, at) {
  const event = state.events.at(-1);
  assert.equal(event.type, type);
  if (actor) assert.equal(event.actorId, actor.id);
  assert.equal(event.zone, 'mansion');
  close(event.x, at.x);
  close(event.z, at.z);
}

function action(state, actor, kind, id) {
  const choice = interactions(state, actor).find(i => i.kind === kind && i.id === id);
  assert.ok(choice, kind + ' at ' + id);
  assert.ok(choice.label);
  return choice;
}

test('cursing silences reflections and new sightings until a survivor cleanses the glass', () => {
  const { state, killer, survivor } = scene();
  const m = addMirror(state, 25, 25, 0, 'shard');
  assert.deepEqual(interactions(state, survivor), []);
  killer.handling = CONFIG.killers.banshee.parts.hands.handling;
  const curse = action(state, killer, 'curse', m.id);
  close(curse.duration, mirror.sabotage / killer.handling);
  complete(state, killer, curse);
  assert.ok(m.cursed);
  assert.equal(killer.stats.sabotages, 1);
  checkEvent(state, 'mirrorCursed', killer, m);
  assert.ok(!interactions(state, killer).some(i => i.id === m.id));
  assert.ok(!mirrorShows(state, m, killer.x, killer.z));
  assert.deepEqual(mirrorView(state, survivor), []);
  update(state, CONFIG.step);
  assert.deepEqual(state.sightings, []);
  const cleanse = action(state, survivor, 'cleanse', m.id);
  assert.equal(cleanse.duration, mirror.cleanse);
  complete(state, survivor, cleanse);
  assert.equal(m.cursed, false);
  checkEvent(state, 'mirrorCleansed', survivor, m);
  assert.equal(survivor.stats.cleansed, 1);
  assert.ok(mirrorShows(state, m, killer.x, killer.z));
  assert.equal(mirrorView(state, survivor).length, 1);
  update(state, CONFIG.step);
  assert.equal(state.sightings.length, 1);
});

test('Great Mirror sabotage is clamped and has an independent cooldown for each killer', () => {
  const { state, killer, other } = scene();
  other.zone = 'mansion';
  const great = state.greatMirror;
  const sabotage = actor => action(state, actor, 'sabotage', 'great');
  killer.handling = CONFIG.killers.banshee.parts.hands.handling;
  state.time = 7;
  const choice = sabotage(killer);
  assert.equal(choice.duration, mirror.greatSabotage / killer.handling);
  complete(state, killer, choice);
  assert.equal(great.integrity, 100 - mirror.greatSabotageLoss);
  assert.equal(killer.stats.sabotages, 1);
  checkEvent(state, 'greatSabotaged', killer, great);
  assert.equal(great.sabotageReadyAt[killer.id], state.time + mirror.greatSabotageCooldown);
  assert.ok(sabotage(killer).blocked);
  assert.ok(!sabotage(other).blocked);
  complete(state, killer, choice);
  assert.equal(state.events.length, 1);
  state.time += mirror.greatSabotageCooldown;
  great.integrity = mirror.greatSabotageLoss / 2;
  assert.ok(!sabotage(killer).blocked);
  complete(state, killer, sabotage(killer));
  assert.equal(great.integrity, 0);
  assert.equal(killer.stats.sabotages, 2);
});

test('book and relic block all killer mirror actions and prevent stale completions', () => {
  const { state, killer, a } = pair();
  state.passages = findPassages(state);
  const choices = interactions(state, killer);
  assert.equal(choices.length, 5);
  for (const cause of ['book', 'relic']) {
    killer.carryingRelic = cause === 'relic';
    state.book.weakenedUntil = cause === 'book' ? CONFIG.book.weaken : 0;
    for (const i of choices) {
      assert.ok(action(state, killer, i.kind, i.id).blocked);
      complete(state, killer, i);
    }
    assert.equal(state.events.length, 0);
    assert.equal(a.cursed, false);
  }
  killer.zone = 'maze:test';
  assert.deepEqual(interactions(state, killer), []);
});

test('a stun during a hold prevents the killer from finishing the action', () => {
  const { state, killer, a } = pair();
  state.passages = findPassages(state);
  const choices = interactions(state, killer);
  killer.stunUntil = state.time + CONFIG.items.salt.stun;
  for (const choice of choices) complete(state, killer, choice);
  assert.deepEqual(state.events, []);
  assert.equal(a.cursed, false);
  state.time = killer.stunUntil;
  assert.ok(!action(state, killer, 'curse', a.id).blocked);
});

test('both passage entrances work, including a cursed exit, with per-killer priority and cooldown', () => {
  const { state, killer, other, a, b } = pair();
  other.zone = 'mansion';
  b.cursed = true;
  state.passages = findPassages(state);
  const enter = (actor, m) => action(state, actor, 'passage', m.id);
  const curse = () => action(state, killer, 'curse', a.id);
  assert.ok(enter(killer, a).priority > curse().priority);
  for (const [from, to] of [[a, b], [b, a]]) {
    const choice = enter(killer, from);
    assert.equal(choice.duration, passage.enterTime);
    assert.ok(!choice.blocked);
    assert.equal(choice.x, from.x);
    assert.equal(choice.z, from.z);
    complete(state, killer, choice);
    const n = forward(to.yaw);
    assert.ok((killer.x - to.x) * n.x + (killer.z - to.z) * n.z > 0);
    assert.ok(distance(killer, to) < CONFIG.killer.interactReach);
    assert.ok(isOpen(state.map.grid, killer.x, killer.z, CONFIG.killer.radius));
    close(angleDiff(killer.yaw, to.yaw), 0);
    assert.equal(killer.passageReadyAt, state.time + passage.cooldown);
    checkEvent(state, 'passageUsed', killer, killer);
    assert.equal(state.events.at(-1).fromId, from.id);
    assert.equal(state.events.at(-1).toId, to.id);
    assert.ok(enter(killer, a).blocked && enter(killer, b).blocked);
    assert.ok(enter(killer, a).priority < curse().priority);
    assert.ok(!enter(other, a).blocked);
    state.time += passage.cooldown;
  }
});

test('exiting a passage leaves clearance when low furniture is just in front of the glass', () => {
  const { state, killer, a, b } = pair();
  tile(state, b.x, b.z + 1, 2);
  state.passages = findPassages(state);
  complete(state, killer, action(state, killer, 'passage', a.id));
  assert.ok(killer.z > b.z && killer.z < b.z + 1);
  assert.ok(isOpen(state.map.grid, killer.x, killer.z, CONFIG.killer.radius));
});
