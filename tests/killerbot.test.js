import test from 'node:test';
import assert from 'node:assert/strict';
import { CONFIG } from '../js/config.js';
import { createKillerBot } from '../js/sim/bots/killer.js';
import { angleDiff, angleTo, cellCentre, distance, forward, isOpen, lineOfSight, moveCircle } from '../js/sim/geometry.js';
import { currentInteraction } from '../js/sim/interact.js';
import { itemPose } from '../js/sim/items.js';
import { inBase, inLair, roomAt } from '../js/sim/map.js';
import { findPassages } from '../js/sim/mirrors.js';
import { findPath } from '../js/sim/path.js';
import { canSee, hears } from '../js/sim/senses.js';
import { getActor, killers } from '../js/sim/state.js';
import { createMatch, step } from '../js/sim/world.js';

const dt = CONFIG.step;
const { radius } = CONFIG.killer;
const PAIRS = [['phantom', 'butcher'], ['banshee', 'doppelganger'], ['butcher', 'banshee'], ['doppelganger', 'phantom']];

// ---- helpers. Nothing here depends on where the rooms are. ----

function brains(state, ids = killers(state).filter(k => k.isBot).map(k => k.id)) {
  const shared = {};
  const list = ids.map(id => [id, createKillerBot(state, getActor(state, id), shared)]);
  return { shared, commands: () => Object.fromEntries(list.map(([id, bot]) => [id, bot.command(state, getActor(state, id), dt)])) };
}

/** A match past the placement phase, with the survivors out of the house unless asked for. */
function match({ ids, crowd = false, ...options } = {}) {
  const state = createMatch({ seed: 1, ...options });
  state.placementEndsAt = 0;
  step(state, {}, dt);
  if (!crowd) for (const s of state.actors.slice(0, 4)) banish(state, s);
  const bots = brains(state, ids);
  return { state, bots, shared: bots.shared, k0: getActor(state, 'k0'), k1: getActor(state, 'k1'), s: state.actors.slice(0, 4) };
}

function banish(state, actor) {
  state.zones.limbo ??= { id: 'limbo', kind: 'purgatory', grid: { id: 'limbo', cols: 3, rows: 3, cell: 2, cells: Uint8Array.of(1, 1, 1, 1, 0, 1, 1, 1, 1) } };
  Object.assign(actor, { zone: 'limbo', x: 3, z: 3 });
}

function put(actor, { x, z }, yaw = actor.yaw) {
  Object.assign(actor, { zone: 'mansion', x, z, yaw });
}

/** Steps the match, calling `each` after every step until it returns true. Returns the seconds taken. */
function run({ state, bots }, seconds, each = () => false, others = () => ({})) {
  const steps = Math.round(seconds / dt);
  for (let i = 0; i < steps; i++) {
    const before = state.actors.map(a => a.yaw);
    const commands = { ...others(), ...bots.commands() };
    step(state, commands, dt);
    if (each(commands, before)) return (i + 1) * dt;
  }
  return Infinity;
}

function happened(state, type, wanted = {}) {
  return state.events.some(e => e.type === type && Object.entries(wanted).every(([k, v]) => e[k] === v));
}

function floor(state) {
  const { grid, doors } = state.map;
  const cells = [];
  for (let cz = 0; cz < grid.rows; cz++) {
    for (let cx = 0; cx < grid.cols; cx++) {
      const p = cellCentre(cx, cz);
      if (grid.cells[cz * grid.cols + cx] || inBase(state.map, p.x, p.z) || inLair(state.map, p.x, p.z)) continue;
      if (!doors.some(d => distance(d, p) < 3)) cells.push(p);
    }
  }
  return cells;
}

function sees(state, a, b) {
  return lineOfSight(state.map.grid, a.x, a.z, b.x, b.z);
}

function clear(state, a, b) {
  return distance(moveCircle(state.map.grid, a.x, a.z, b.x - a.x, b.z - a.z, radius), b) < 0.01;
}

function walkLength(state, a, b) {
  const path = findPath(state.map.grid, a, b, { radius }) ?? [];
  return [a, ...path].reduce((sum, p, i, all) => sum + (i ? distance(all[i - 1], p) : 0), 0);
}

/** The first pair of floor cells that passes, starting from different places for different seeds. */
function findPair(state, test, skip = 0) {
  const cells = floor(state);
  for (let i = 0; i < cells.length; i++) {
    const a = cells[(i * 7 + skip * 31) % cells.length];
    const b = cells.find(c => test(a, c));
    if (b) return [a, b];
  }
  throw new Error('no such pair of cells');
}

function hallway(state, min, max, skip) {
  return findPair(state, (a, b) => distance(a, b) >= min && distance(a, b) <= max && clear(state, a, b), skip);
}

// ---- the placement phase ----

test('each bot spreads its three parts over different places within the time given', () => {
  const nearLair = [];
  const gaps = [];
  const spots = new Set();
  let shared = 0; // now and then the clock forces a second part into a room
  for (let seed = 1; seed <= 20; seed++) {
    const state = createMatch({ seed, killers: PAIRS[seed % PAIRS.length] });
    const m = { state, bots: brains(state) };
    let ready = null;
    run(m, 60, commands => {
      if (state.phase === 'placement') ready = commands;
      else return true;
      for (const k of killers(state)) assert.ok(!inBase(state.map, k.x, k.z));
      return false;
    });
    assert.equal(state.parts.length, 6);
    for (const k of killers(state)) {
      const mine = state.parts.filter(p => p.ownerId === k.id);
      assert.equal(ready[k.id].ready, true, `seed ${seed}: ${k.cls} finished in time`);
      gaps.push(Math.min(distance(mine[0], mine[1]), distance(mine[1], mine[2]), distance(mine[0], mine[2])));
      const rooms = mine.map(p => roomAt(state.map, p.x, p.z)?.id).filter(Boolean);
      shared += new Set(rooms).size < rooms.length;
      nearLair.push(mine.some(p => inLair(state.map, p.x, p.z)));
      for (const p of mine) spots.add(`${p.x.toFixed(0)},${p.z.toFixed(0)}`);
    }
  }
  assert.ok(shared <= 2, `${shared} killers put two parts in one room`);
  gaps.sort((a, b) => a - b);
  assert.ok(gaps[Math.floor(gaps.length / 10)] > 7, `nine in ten are well apart: ${gaps.map(g => g.toFixed(0))}`);
  assert.ok(nearLair.filter(Boolean).length < nearLair.length / 2, 'the lair is not the usual hiding place');
  assert.ok(spots.size > 40, 'the places vary from match to match');
});

test('with a person on the team the bot is done well before the longer placement ends', () => {
  const player = { side: 'killer', cls: 'butcher' };
  const state = createMatch({ seed: 5, player });
  const m = { state, bots: brains(state) };
  const bot = killers(state).find(k => k.isBot);
  const took = run(m, 60, commands => commands[bot.id].ready === true);
  assert.ok(took < 40, `took ${took} s`);
  assert.equal(state.parts.filter(p => p.ownerId === bot.id).length, 3);
});

// ---- who does what ----

test('one bot hunts and the other steals, and a bot beside a person hunts', () => {
  for (const pair of PAIRS) {
    const { shared } = match({ killers: pair });
    assert.deepEqual(Object.values(shared.leanings).sort(), ['hunter', 'thief']);
  }
  const { shared } = match({ player: { side: 'killer', cls: 'banshee' } });
  assert.deepEqual(Object.values(shared.leanings), ['hunter']);
});

// ---- fair play ----

test('hidden survivors and snares make no difference to what a killer does', () => {
  let compared = 0;
  for (let seed = 1; seed <= 16; seed++) {
    const make = pick => {
      const m = match({ seed, killers: PAIRS[seed % PAIRS.length] });
      const hidden = floor(m.state).filter(p => killers(m.state).every(k => distance(k, p) > 14 && !sees(m.state, k, p)));
      put(m.s[0], hidden[(seed * 13 + pick * 41) % hidden.length]);
      if (pick) {
        const near = floor(m.state).filter(p => killers(m.state).some(k => distance(k, p) < 25));
        m.state.traps.push(...near.filter((p, i) => i % 9 === 0).map((p, i) => ({ id: 't' + i, ...p, ownerId: 's0', armed: true })));
      }
      return m;
    };
    const a = make(0), b = make(1);
    const sensed = ({ state, s }) => killers(state).some(k =>
      canSee(state, k, s[0]) || hears(state, k).length || k.rootUntil > state.time);
    for (let i = 0; i < 12 / dt && !sensed(a) && !sensed(b); i++) {
      const one = a.bots.commands(), two = b.bots.commands();
      assert.deepEqual(one, two, `seed ${seed}, step ${i}`);
      step(a.state, one, dt);
      step(b.state, two, dt);
      compared++;
    }
  }
  assert.ok(compared * dt > 30, `only ${(compared * dt).toFixed(0)} s could be compared`);
});

test('a mirror the killers have never come near is not known to them', () => {
  const make = extra => {
    const m = match({ seed: 3 });
    const far = floor(m.state).filter(p => killers(m.state).every(k => distance(k, p) > 45));
    if (extra) m.state.mirrors.push({ id: 'm1', kind: 'shard', ...far[0], yaw: 0, cursed: false, ownerId: 's0' });
    return m;
  };
  const a = make(false), b = make(true);
  for (let i = 0; i < 4 / dt; i++) {
    const one = a.bots.commands(), two = b.bots.commands();
    assert.deepEqual(one, two);
    step(a.state, one, dt);
    step(b.state, two, dt);
  }
});

test('nobody turns faster than a person could', () => {
  const m = match({ crowd: true, seed: 4 });
  const [spot] = hallway(m.state, 8, 12);
  put(m.s[1], spot);
  run(m, 60, (commands, before) => {
    m.state.actors.forEach((a, i) => {
      const { yaw } = commands[a.id] ?? {};
      if (yaw !== undefined) assert.ok(Math.abs(angleDiff(yaw, before[i])) <= 7 * dt + 1e-9);
    });
  });
});

test('the same seed plays out the same way', () => {
  const play = () => {
    const m = match({ seed: 9, crowd: true });
    run(m, 40);
    return JSON.stringify(m.state.actors);
  };
  assert.equal(play(), play());
});

// ---- hunting ----

test('someone stepping into view is noticed after a short delay, then attacked', () => {
  for (let seed = 1; seed <= 8; seed++) {
    const m = match({ seed, ids: ['k0'], killers: ['butcher', 'phantom'] });
    const [here, there] = hallway(m.state, 8, 16, seed);
    put(m.k0, here, angleTo(here, there));
    run(m, 1);
    put(m.k0, here, angleTo(here, there));
    // Always right in front, whichever way the killer turns.
    const face = () => {
      const dir = forward(m.k0.yaw);
      put(m.s[0], { x: m.k0.x + dir.x * 0.9, z: m.k0.z + dir.z * 0.9 });
    };
    face();
    const took = run(m, 3, commands => {
      face();
      return commands.k0.action;
    });
    assert.ok(took >= 0.25 && took < 1.2, `seed ${seed}: reacted after ${took.toFixed(2)} s`);
  }
});

test('a survivor in view is run down and hit, and swings come only up close and facing them', () => {
  for (let seed = 1; seed <= 6; seed++) {
    const m = match({ seed, ids: ['k0'], killers: PAIRS[seed % PAIRS.length] });
    const [here, there] = hallway(m.state, 5, 8, seed);
    put(m.k0, here, angleTo(here, there));
    put(m.s[0], there);
    const took = run(m, 8, commands => {
      if (commands.k0.action) {
        assert.ok(distance(m.k0, m.s[0]) < CONFIG.killer.attackRange * 1.3);
        assert.ok(Math.abs(angleDiff(angleTo(m.k0, m.s[0]), m.k0.yaw)) < Math.PI / 5);
      }
      return happened(m.state, 'hit', { actorId: 'k0', targetId: 's0' });
    });
    assert.ok(took < 8, `seed ${seed}: ${m.k0.cls} never hit`);
  }
});

test('a lost survivor is followed to where they were last seen, searched for and given up', () => {
  const m = match({ ids: ['k0'], killers: ['butcher', 'phantom'], seed: 2 });
  const [here, there] = hallway(m.state, 12, 15);
  put(m.k0, here, angleTo(here, there));
  put(m.s[0], there);
  run(m, 1);
  banish(m.state, m.s[0]);
  assert.ok(run(m, 5, () => distance(m.k0, there) < 3) < 5, 'goes to look');
  assert.ok(run(m, 30, () => distance(m.k0, there) > 15) < 30, 'moves on');
  assert.deepEqual(m.shared.known, {});
});

test('noise through a wall is enough to come looking', () => {
  const m = match({ ids: ['k0'], killers: ['butcher', 'phantom'], seed: 2 });
  const [here, there] = findPair(m.state, (a, b) => distance(a, b) < 9 && distance(a, b) > 5 && !sees(m.state, a, b) && walkLength(m.state, a, b) < 25);
  put(m.k0, here);
  const noise = () => { m.state.noises = [{ ...there, actorId: 's0', until: m.state.time + 1 }]; };
  assert.ok(run(m, 10, () => { noise(); return distance(m.k0, there) < 2; }) < 10);
});

test('with two survivors known the killers go for one each, unless one is in reach', () => {
  let split = 0;
  for (let seed = 1; seed <= 12; seed++) {
    const m = match({ seed, killers: PAIRS[seed % PAIRS.length] });
    const [here, there] = hallway(m.state, 6, 9, seed);
    const beside = floor(m.state).find(p => distance(p, there) < 5 && distance(p, there) > 1 && clear(m.state, here, p));
    if (!beside || distance(beside, here) < 5) continue;
    for (const k of killers(m.state)) put(k, here, angleTo(here, there));
    put(m.s[0], there);
    put(m.s[1], beside);
    run(m, 0.8); // time for both to take in both
    run(m, 1.5, () => {
      const [a, b] = ['k0', 'k1'].map(id => ({ me: getActor(m.state, id), prey: getActor(m.state, m.shared.targets[id]) }));
      if (a.prey?.zone !== 'mansion' || b.prey?.zone !== 'mansion' || distance(a.me, a.prey) < 4 || distance(b.me, b.prey) < 4) return;
      assert.notEqual(a.prey.id, b.prey.id, `seed ${seed} at ${m.state.time.toFixed(2)}`);
      split++;
    });
  }
  assert.ok(split * dt > 2, `${split} steps seen`);
});

// ---- the Great Mirror and the relic ----

/** Seconds for this many killers to wear the Great Mirror right down, then lift the relic and carry it out. */
function heistTime(thieves) {
  const { greatSabotageLoss, greatSabotageCooldown } = CONFIG.mirror;
  return Math.ceil(100 / greatSabotageLoss) * greatSabotageCooldown / thieves + CONFIG.relic.liftAtZero + 30;
}

test('the thief wears the Great Mirror down, then leaves with an unguarded relic', () => {
  for (const pair of PAIRS) {
    const m = match({ killers: pair, seed: 6 });
    const thief = Object.keys(m.shared.leanings).find(id => m.shared.leanings[id] === 'thief');
    let sabotaged = Infinity;
    const took = run(m, heistTime(2), commands => {
      if (happened(m.state, 'greatSabotaged', { actorId: thief })) sabotaged = Math.min(sabotaged, m.state.time);
      const carrier = killers(m.state).find(k => k.carryingRelic);
      if (carrier && commands[carrier.id]) assert.ok(!commands[carrier.id].action && !commands[carrier.id].ability);
      return m.state.phase === 'over';
    });
    assert.ok(took < heistTime(2), `${pair}: relic never delivered`);
    assert.equal(m.state.result.reason, 'relic');
    assert.ok(sabotaged < m.state.time);
  }
});

test('they do not come into the base by the same door every time', () => {
  const used = new Set();
  for (let seed = 1; seed <= 10; seed++) {
    const m = match({ seed, killers: PAIRS[seed % PAIRS.length] });
    run(m, 60, () => {
      const inside = killers(m.state).find(k => inBase(m.state.map, k.x, k.z));
      if (!inside) return false;
      used.add(m.state.map.doors.reduce((a, d) => (distance(d, inside) < distance(a, inside) ? d : a)).id);
      return true;
    });
  }
  assert.ok(used.size >= 2, [...used].join());
});

test('a strong Great Mirror and a guarded base keep the relic safe for now', () => {
  const m = match({ crowd: true, seed: 7 });
  run(m, 60, () => {
    for (const s of m.s) s.hp = 100;
    assert.ok(!happened(m.state, 'relicLifted'));
  });
  assert.equal(m.state.phase, 'match');
});

test('a dropped relic is snatched up', () => {
  const m = match({ ids: ['k1'], seed: 3 });
  const [here, there] = hallway(m.state, 10, 16);
  put(m.k1, here);
  Object.assign(m.state.relic, there, { where: 'dropped' });
  assert.ok(run(m, 9, () => m.k1.carryingRelic) < 9);
});

test('beside a person who is out hunting, the bot steals from an empty base', () => {
  const m = match({ player: { side: 'killer', cls: 'phantom' }, seed: 2 });
  assert.ok(run(m, heistTime(1), () => m.state.phase === 'over') < heistTime(1));
  assert.equal(m.state.result.reason, 'relic');
});

test('the thief curses a mirror in its way', () => {
  const m = match({ killers: ['doppelganger', 'butcher'], ids: ['k0', 'k1'], seed: 3 });
  const [here, there] = hallway(m.state, 4, 7);
  put(m.k0, here);
  m.state.mirrors.push({ id: 'm1', kind: 'shard', ...there, yaw: 0, cursed: false, ownerId: 's0' });
  assert.ok(run(m, 12, () => m.state.mirrors[0].cursed) < 12);
});

test('an attacked part brings its owner back when close, but not from the far side of the house', () => {
  const m = match({ killers: ['doppelganger', 'butcher'], seed: 3 });
  const part = m.state.parts.find(p => p.ownerId === 'k0');
  const start = floor(m.state);
  const alarm = { type: 'partAttacked', actorId: 's0', partId: part.id, ownerId: 'k0', x: part.x, z: part.z, zone: 'mansion' };
  put(m.k0, start.find(p => distance(p, part) > 8 && distance(p, part) < 14 && walkLength(m.state, p, part) < 18));
  run(m, 0.5);
  m.state.events.push(alarm);
  assert.ok(run(m, 7, () => distance(m.k0, part) < 3) < 7, 'near');

  const n = match({ killers: ['doppelganger', 'butcher'], seed: 3 });
  put(n.k0, start.reduce((a, p) => (distance(p, part) > distance(a, part) ? p : a)));
  run(n, 0.5);
  n.state.events.push(alarm);
  run(n, 2);
  assert.equal(n.shared.targets.k0, null, 'far');
});

// ---- getting about ----

test('a passage is taken when it cuts the walk short', () => {
  const m = match({ ids: ['k0'], killers: ['butcher', 'phantom'], seed: 3 });
  const { state } = m;
  const [here, there] = findPair(state, (a, b) => distance(a, b) > 17 && distance(a, b) < 29 && sees(state, a, b));
  const yaw = angleTo(here, there);
  state.mirrors.push(
    { id: 'm1', kind: 'standing', ...here, yaw, cursed: true, ownerId: 's0' },
    { id: 'm2', kind: 'standing', ...there, yaw: yaw + Math.PI, cursed: true, ownerId: 's0' });
  state.passages = findPassages(state);
  assert.equal(state.passages.length, 1);
  const beside = [[1.5, 0], [-1.5, 0], [0, 1.5], [0, -1.5]].map(([x, z]) => ({ x: here.x + x, z: here.z + z }));
  put(m.k0, beside.find(p => isOpen(state.map.grid, p.x, p.z, radius)), yaw);
  put(m.s[0], there);
  state.reveals.push({ actorId: 's0', until: Infinity, reason: 'scream' });
  const took = run(m, 6, () => happened(state, 'passageUsed', { actorId: 'k0' }));
  assert.ok(took < 6);
});

test('a passage they cannot step into is given up at once, without holding interact on it', () => {
  const m = match({ ids: ['k0'], killers: ['butcher', 'phantom'], seed: 3 });
  const { state } = m;
  const { map } = state;
  // One mirror in the base and one outside it, facing each other through a doorway.
  const inside = [], outside = floor(state);
  for (let cz = 0; cz < map.grid.rows; cz++) {
    for (let cx = 0; cx < map.grid.cols; cx++) {
      const p = cellCentre(cx, cz);
      if (isOpen(map.grid, p.x, p.z, radius) && inBase(map, p.x, p.z)) inside.push(p);
    }
  }
  const here = outside.find(p => inside.some(q => distance(p, q) < 29 && sees(state, p, q)));
  const there = inside.find(q => distance(here, q) < 29 && sees(state, here, q));
  const yaw = angleTo(here, there);
  state.mirrors.push(
    { id: 'm1', kind: 'standing', ...here, yaw, cursed: true, ownerId: 's0' },
    { id: 'm2', kind: 'standing', ...there, yaw: yaw + Math.PI, cursed: true, ownerId: 's0' });
  state.passages = findPassages(state);
  assert.equal(state.passages.length, 1);
  state.baseSealedUntil = Infinity;
  put(m.k0, here, yaw);
  put(m.s[0], there);
  state.reveals.push({ actorId: 's0', until: Infinity, reason: 'scream' });
  let held = 0;
  run(m, 20, commands => {
    if (commands.k0.interact && currentInteraction(state, m.k0)?.blocked) held++;
  });
  assert.ok(held * dt < 0.3, `held interact for ${(held * dt).toFixed(1)} s`);
  assert.ok(distance(m.k0, here) > 2, 'went elsewhere');
});

/** A killer patrolling beside a fake door with nothing better to do. */
function besideDoor(seed) {
  const m = match({ seed, ids: ['k0'], killers: ['butcher', 'phantom'] });
  const { state, s } = m;
  const cells = floor(state);
  for (let i = 0; i < cells.length; i++) {
    const p = cells[(i * 7 + seed * 31) % cells.length];
    put(s[0], p, (seed % 4) * Math.PI / 2);
    const pose = itemPose(state, s[0], 'fakeDoor');
    if (!pose.valid) continue;
    banish(state, s[0]);
    state.fakeDoors.push({ id: 'fake1', x: pose.x, z: pose.z, yaw: pose.yaw, ownerId: 's0', used: false });
    put(m.k0, p);
    return m;
  }
  throw new Error('no wall for a fake door');
}

test('about half of the fake doors they pass get walked into, and mazes hold them a believable while', () => {
  let caught = 0;
  const seeds = 30;
  for (let seed = 1; seed <= seeds; seed++) {
    const m = besideDoor(seed);
    if (run(m, 8, () => m.k0.zone !== 'mansion') === Infinity) continue;
    caught++;
    const took = run(m, 60, () => m.k0.zone === 'mansion');
    assert.ok(took > 8 && took < 50, `seed ${seed}: out after ${took.toFixed(1)} s`);
  }
  assert.ok(caught >= seeds * 0.25 && caught <= seeds * 0.75, `${caught} of ${seeds}`);
});

/** Longest spell in one place, leaving out time spent stunned, held or in a watch of a few seconds. */
function longestStand(m, seconds, meddle = () => {}) {
  const marks = {};
  let longest = 0;
  run(m, seconds, () => {
    meddle();
    for (const k of killers(m.state)) {
      if (!marks[k.id] || distance(marks[k.id], k) > 1.5) marks[k.id] = { x: k.x, z: k.z, at: m.state.time };
      longest = Math.max(longest, m.state.time - marks[k.id].at);
    }
  });
  return longest;
}

test('a bot whose work keeps being undone does not stand there for ever', () => {
  for (const seed of [1, 2]) {
    const m = match({ seed });
    const longest = longestStand(m, 90, () => {
      for (const k of killers(m.state)) if (k.channel) k.channel.progress = 0;
    });
    assert.ok(longest < 26, `stood ${longest.toFixed(1)} s`);
    assert.equal(m.state.phase, 'match');
  }
});

test('a sealed base and the satanic book leave the killers with something to do', () => {
  for (const seed of [1, 2, 3]) {
    const m = match({ seed });
    m.state.baseSealedUntil = m.state.book.weakenedUntil = Infinity;
    const longest = longestStand(m, 90, () => assert.ok(!killers(m.state).some(k => k.channel)));
    assert.ok(longest < 12, `stood ${longest.toFixed(1)} s`);
  }
});

// ---- abilities and voice ----

function chaseWith(cls, min, max, seed = 2) {
  const m = match({ ids: ['k0'], killers: [cls, cls === 'butcher' ? 'phantom' : 'butcher'], seed });
  const [here, there] = hallway(m.state, min, max);
  put(m.k0, here, angleTo(here, there));
  put(m.s[0], there);
  return m;
}

test('the Butcher goes into a frenzy as he closes in', () => {
  const m = chaseWith('butcher', 10, 14);
  assert.ok(run(m, 5, () => happened(m.state, 'ability')) < 5);
  assert.ok(distance(m.k0, m.s[0]) < 8);
});

test('the Doppelganger puts a face on before coming close', () => {
  const m = chaseWith('doppelganger', 12, 16);
  assert.ok(run(m, 5, () => happened(m.state, 'ability')) < 5);
  assert.ok(distance(m.k0, m.s[0]) > 5);
});

test('the Phantom cuts through a wall when the way round is long', () => {
  const m = match({ ids: ['k0'], killers: ['phantom', 'butcher'], seed: 2 });
  const { state } = m;
  const [here, there] = findPair(state, (a, b) => distance(a, b) > 6 && distance(a, b) <= 8 &&
    !sees(state, a, b) && walkLength(state, a, b) > 25);
  put(m.k0, here);
  put(m.s[0], there);
  state.reveals.push({ actorId: 's0', until: Infinity, reason: 'scream' });
  assert.ok(run(m, 3, () => happened(state, 'ability', { actorId: 'k0' })) < 3);
  assert.ok(walkLength(state, m.k0, there) < 12, 'comes out near them');
});

test('the Banshee screams once she has lost everyone, not during a chase', () => {
  const m = match({ ids: ['k0'], killers: ['banshee', 'butcher'], seed: 2 });
  assert.ok(run(m, 60, () => happened(m.state, 'ability')) < 60);
  const n = chaseWith('banshee', 10, 14);
  assert.equal(run(n, 6, () => { n.s[0].hp = 100; return happened(n.state, 'ability'); }), Infinity);
});

test('a Banshee who gives up a long, cold chase carries on', () => {
  const m = match({ ids: ['k0'], killers: ['banshee', 'phantom'], seed: 2 }); // beside a Phantom she hunts
  const ends = hallway(m.state, 10, 14);
  put(m.k0, ends[0], angleTo(...ends));
  put(m.s[0], ends[1]);
  run(m, 1.5);
  banish(m.state, m.s[0]);
  const lead = m.shared.known.s0;
  m.state.rng.chance = () => false; // or she might scream before giving up
  let goals = '';
  // Word of someone who is always at the far end of the hallway, but never fresh.
  assert.doesNotThrow(() => run(m, 28, () => {
    m.shared.known.s0 = lead;
    if (distance(m.k0, ends[1]) < 5) ends.reverse();
    Object.assign(lead, ends[1], { at: m.state.time - 6 });
    goals += m.shared.targets.k0 ? 'h' : '-';
  }));
  assert.match(goals, /h{600}-/);
});

test('they speak now and then, but only when someone is about to hear it', () => {
  const m = match({ seed: 2 });
  assert.equal(run(m, 40, () => happened(m.state, 'speak')), Infinity);
  const n = chaseWith('butcher', 10, 14);
  let words = 0;
  run(n, 60, () => { n.s[0].hp = 100; words += happened(n.state, 'speak'); });
  assert.ok(words >= 2 && words <= 7, `${words} times in a minute`);
});
