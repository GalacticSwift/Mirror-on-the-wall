import test from 'node:test';
import assert from 'node:assert/strict';
import { CONFIG } from '../js/config.js';
import { createSurvivorBot, intentOf } from '../js/sim/bots/survivor.js';
import { angleDiff, angleTo, cellCentre, distance, forward, lineOfSight } from '../js/sim/geometry.js';
import { inBase, inLair, roomAt } from '../js/sim/map.js';
import { findPassages, mirrorShows, placeMirror } from '../js/sim/mirrors.js';
import { getActor, killers, stun } from '../js/sim/state.js';
import { createMatch, step } from '../js/sim/world.js';

const dt = CONFIG.step;
const { heartbeatRange } = CONFIG.warnings;

// ---- helpers. Nothing here depends on where the rooms are. ----

function brains(state) {
  const shared = {};
  const bots = state.actors.filter(a => a.side === 'survivor' && a.isBot)
    .map(a => [a, createSurvivorBot(state, a, shared)]);
  return { shared, commands: () => Object.fromEntries(bots.map(([a, bot]) => [a.id, bot.command(state, a, dt)])) };
}

/** A match past the placement phase, with the killers out of the house until a test puts them somewhere. */
function match({ only = null, ...options } = {}) {
  const state = createMatch({ seed: 1, ...options });
  state.placementEndsAt = 0;
  step(state, {}, dt);
  for (const a of state.actors) if (a.side === 'killer' || (only && a.cls !== only)) banish(state, a);
  const bots = brains(state);
  const [k0, k1] = killers(state);
  const byClass = Object.fromEntries(state.actors.slice(0, 4).map(a => [a.cls, a]));
  return { state, bots, shared: bots.shared, k0, k1, ...byClass };
}

function banish(state, actor) {
  const cells = Uint8Array.of(1, 1, 1, 1, 0, 1, 1, 1, 1);
  state.zones.limbo ??= { id: 'limbo', kind: 'purgatory', grid: { id: 'limbo', cols: 3, rows: 3, cell: 2, cells } };
  Object.assign(actor, { zone: 'limbo', x: 3, z: 3 });
}

function put(actor, { x, z }, yaw = actor.yaw) {
  Object.assign(actor, { zone: 'mansion', x, z, yaw });
}

/** Steps the match until `each` returns true. Returns the seconds taken, or Infinity. */
function run({ state, bots }, seconds, each = () => false, others = () => ({})) {
  for (let i = 0; i < Math.round(seconds / dt); i++) {
    const commands = { ...bots.commands(), ...others() };
    step(state, commands, dt);
    if (each(commands)) return (i + 1) * dt;
  }
  return Infinity;
}

function happened(state, type, wanted = {}) {
  return state.events.some(e => e.type === type && Object.entries(wanted).every(([k, v]) => e[k] === v));
}

function floor(state, wanted = () => true) {
  const { grid } = state.map;
  return [...grid.cells.keys()].filter(i => grid.cells[i] === 0)
    .map(i => cellCentre(i % grid.cols, Math.floor(i / grid.cols))).filter(wanted);
}

const outside = state => floor(state, p => !inBase(state.map, p.x, p.z) && !inLair(state.map, p.x, p.z));
const sees = (state, a, b) => lineOfSight(state.map.grid, a.x, a.z, b.x, b.z);
const nearest = (points, p) => points.reduce((a, b) => distance(a, p) <= distance(b, p) ? a : b);
const farthest = (points, p) => points.reduce((a, b) => distance(a, p) >= distance(b, p) ? a : b);

function showsInGlass(state, p) {
  return [state.greatMirror, ...state.mirrors].some(glass => mirrorShows(state, glass, p.x, p.z));
}

/** Nobody could know about a killer standing here. */
function isSecret(state, p) {
  const isFar = state.actors.slice(0, 4).every(s => s.zone !== 'mansion' || distance(s, p) > heartbeatRange + 1);
  return isFar && !showsInGlass(state, p) && [...state.traps, ...state.fakeDoors].every(t => distance(t, p) > 4);
}

const plain = commands => JSON.stringify(commands);

/** Two players of the same match: nothing differs but what `arrange` does to each before every step. */
function compare(options, seconds, arrange, isOver = () => false) {
  const worlds = [match(options), match(options)];
  let steps = 0;
  for (; steps < Math.round(seconds / dt); steps++) {
    worlds.forEach((world, n) => arrange(world, n, steps));
    if (isOver(worlds)) break;
    const [a, b] = worlds.map(w => w.bots.commands());
    assert.equal(plain(a), plain(b), `the commands differ after ${(steps * dt).toFixed(2)} s`);
    step(worlds[0].state, a, dt);
    step(worlds[1].state, b, dt);
  }
  return { worlds, seconds: steps * dt };
}

// ---- the central rule: only what a player could know ----

test('moving a killer nobody can see or hear changes nothing the bots do', () => {
  for (const seed of [1, 2, 3, 4]) {
    let apart = 0;
    const { worlds, seconds } = compare({ seed }, 60, ({ state, k0, k1, seer }, n) => {
      seer.abilityReadyAt = Infinity; // the third eye would show them, and rightly so
      const cells = floor(state);
      if (n) cells.reverse();
      for (const k of [k0, k1]) {
        if (k.zone === 'mansion' && isSecret(state, k)) continue;
        const cell = cells.find(p => isSecret(state, p));
        if (cell) put(k, cell);
        else banish(state, k);
      }
    }, ([a, b]) => {
      if (a.k0.zone === 'mansion' && b.k0.zone === 'mansion') apart += distance(a.k0, b.k0) > 10 ? 1 : 0;
      return false;
    });
    assert.equal(seconds, 60);
    assert.ok(apart * dt > 30, `the killers were really in different places, for ${(apart * dt).toFixed(0)} s`);
    assert.ok(worlds[0].state.actors.slice(0, 4).some(s => s.stats.tasks > 0), 'and the bots were busy');
  }
});

test('the heartbeat tells a bot how near a killer is but not where', () => {
  for (const cls of Object.keys(CONFIG.survivors)) {
    let felt = 0;
    compare({ only: cls }, 4, (world, n, steps) => {
      const { state, k0 } = world, s = world[cls];
      s.abilityReadyAt = Infinity;
      if (!steps) put(s, farthest(outside(state), state.map.relicHome));
      const d = 16 - steps * dt * 2;
      put(k0, { x: s.x + (n ? -d : d), z: s.z });
      state.sightings.length = 0;
      felt = intentOf(s)?.danger ?? 0;
    });
    assert.ok(felt > 0.3, `${cls} felt it coming (${felt.toFixed(2)})`);
  }
});

test('a cursed mirror looks like any other until somebody stands at it', () => {
  const nearMirror = ({ state }) => state.actors.slice(0, 4)
    .some(s => distance(s, state.mirrors[0]) <= CONFIG.survivor.interactReach + 0.5);
  const { seconds } = compare({}, 60, ({ state, seer }, n, steps) => {
    if (steps) return;
    const spot = farthest(outside(state).filter(p => roomAt(state.map, p.x, p.z)), state.map.relicHome);
    state.mirrors.push({ id: 'old', kind: 'shard', ownerId: seer.id, ...spot, yaw: 0, cursed: n === 1 });
  }, ([a]) => nearMirror(a));
  assert.ok(seconds > 5, `${seconds.toFixed(1)} s passed before anyone came near`);
});

test('body parts nobody has come across do not draw anyone', () => {
  const { seconds } = compare({}, 30, ({ state }, n, steps) => {
    if (steps) return;
    const start = getActor(state, 's0');
    const cells = outside(state).filter(p => distance(p, start) > 40);
    for (const [i, part] of state.parts.entries()) Object.assign(part, cells.at(n ? -1 - i : i));
    state.actors[1].abilityReadyAt = Infinity; // sense flesh would tell
  }, ([a, b]) => [a, b].some(({ state }) => state.actors.slice(0, 4).some(s => state.parts.some(p => distance(s, p) < 14))));
  assert.ok(seconds > 3, `${seconds.toFixed(1)} s passed before anyone came near`);
});

test('a disguise in plain sight fools a bot, and a mirror gives it away', () => {
  const danger = isMirrored => {
    const world = match({ only: 'seer', killers: ['doppelganger', 'butcher'] });
    const { state, seer, k0 } = world;
    const { greatMirror } = state;
    const cells = isMirrored ? floor(state, p => mirrorShows(state, greatMirror, p.x, p.z)) : outside(state);
    const from = cells.find(p => cells.some(q => distance(p, q) > 5 && distance(p, q) < 8 && sees(state, p, q)));
    const to = cells.find(q => distance(from, q) > 5 && distance(from, q) < 8 && sees(state, from, q));
    put(seer, from, angleTo(from, to));
    put(k0, to);
    Object.assign(k0, { disguiseAs: 's2', disguiseUntil: state.time + 99 });
    seer.abilityReadyAt = Infinity;
    let most = 0;
    run(world, 1.5, () => {
      put(k0, to);
      most = Math.max(most, intentOf(seer).danger);
    });
    return most;
  };
  assert.equal(danger(false), 0);
  assert.ok(danger(true) > 0.5);
});

// ---- body and temper ----

test('a bot that is out of play sends an empty command', () => {
  const { state, bots, seer, warden } = match();
  banish(state, seer);
  warden.status = 'dead';
  const commands = bots.commands();
  assert.deepEqual(commands[seer.id], {});
  assert.deepEqual(commands[warden.id], {});
  state.phase = 'over';
  for (const command of Object.values(bots.commands())) assert.deepEqual(command, {});
});

test('bots keep to the placement phase and only then set out', () => {
  const state = createMatch({ seed: 5 });
  const world = { state, bots: brains(state) };
  run(world, 600, commands => {
    if (state.phase === 'match') return true;
    for (const c of Object.values(commands)) assert.ok(!c.interact && !c.ability);
    return false;
  });
  assert.equal(state.phase, 'match');
  for (const k of killers(state)) banish(state, k);
  assert.ok(run(world, 40, () => state.actors.slice(0, 4).some(s => !inBase(state.map, s.x, s.z))) < 40);
});

test('a bot turns no faster than a person', () => {
  const world = match({ seed: 6 });
  const { state, k0, warden } = world;
  const limit = 7; // radians per second, as nav.js turns every bot
  let yaws = state.actors.map(a => a.yaw);
  run(world, 60, () => {
    if (state.time > 20 && k0.zone === 'limbo') put(k0, warden);
    state.actors.slice(0, 4).forEach((a, i) => {
      assert.ok(Math.abs(angleDiff(a.yaw, yaws[i])) <= limit * dt + 1e-6, `${a.cls} snapped round`);
    });
    yaws = state.actors.map(a => a.yaw);
  });
});

test('a hit sends a bot away from where it came from', () => {
  for (const cls of Object.keys(CONFIG.survivors)) {
    const world = match({ only: cls, killers: ['butcher', 'phantom'] });
    const { state, k0 } = world, s = world[cls];
    const [here] = outside(state).filter(p => roomAt(state.map, p.x, p.z));
    put(s, here);
    s.abilityReadyAt = Infinity;
    const beside = nearest(floor(state, p => p.x !== here.x || p.z !== here.z), here);
    run(world, 2); // busy with something
    const from = { x: s.x + Math.sign(beside.x - here.x), z: s.z + Math.sign(beside.z - here.z) };
    put(k0, sees(state, s, from) ? from : s);
    const { x, z } = k0;
    state.events.push({ type: 'hit', actorId: k0.id, targetId: s.id, x: s.x, z: s.z });
    s.hp -= 40;
    const before = distance(s, k0);
    run(world, 3, () => void put(k0, { x, z }));
    assert.ok(distance(s, k0) > before + 5, `${cls} got ${(distance(s, k0) - before).toFixed(1)} m farther off`);
    assert.equal(intentOf(s).job, 'flee');
  }
});

test('a hit takes a moment to sink in', () => {
  for (const seed of [1, 2, 3, 4, 5, 6]) {
    const world = match({ seed, only: 'seer', killers: ['doppelganger', 'phantom'] });
    const { state, seer: s, k0 } = world;
    run(world, 2);
    put(k0, s);
    Object.assign(k0, { disguiseAs: 's2', disguiseUntil: Infinity }); // silent, so only the blow gives it away
    state.events.push({ type: 'hit', actorId: k0.id, targetId: s.id, x: s.x, z: s.z });
    const took = run(world, 2, () => intentOf(s).job === 'flee');
    assert.ok(took > 0.2 && took < 1, `it took ${took.toFixed(2)} s`);
  }
});

test('a hurt bot uses its medkit once it is safe', () => {
  const heals = isHunted => {
    const world = match({ only: 'scavenger' });
    const { state, scavenger: s, k0 } = world;
    put(s, farthest(outside(state), state.map.relicHome));
    s.hp = 40;
    s.items.medkit = 1;
    return run(world, 3, () => {
      if (isHunted) put(k0, { x: s.x + 2, z: s.z });
      return s.hp > 40;
    });
  };
  assert.ok(heals(false) < 3);
  assert.equal(heals(true), Infinity);
});

// ---- work ----

// One quiet stretch of play for each seed, watched by several tests.
const quiet = new Map();

function quietMatch(seed) {
  if (quiet.has(seed)) return quiet.get(seed);
  const world = match({ seed });
  const { state } = world;
  const seen = { lowest: 100, passages: 0, stuck: [], shared: 0, stolen: 0, ability: new Set() };
  const since = new Map();
  run(world, 240, commands => {
    seen.lowest = Math.min(seen.lowest, state.greatMirror.integrity);
    seen.passages = Math.max(seen.passages, findPassages(state).length);
    const jobs = state.actors.slice(0, 4).map(s => intentOf(s).job);
    for (const key of jobs) {
      const task = state.tasks.find(t => key === 'task:' + t.id);
      if (task && task.kind === 'solo' && jobs.filter(j => j === key).length > 1) seen.stolen++;
    }
    for (const s of state.actors.slice(0, 4)) {
      if (commands[s.id].ability) seen.ability.add(s.cls);
      const last = since.get(s.id);
      if (!last || distance(last, s) > 1 || s.channel || intentOf(s).waiting) since.set(s.id, { x: s.x, z: s.z, at: state.time });
      else if (state.time - last.at > 20) seen.stuck.push(`${s.cls} at ${state.time.toFixed(0)} s`);
    }
  });
  quiet.set(seed, { ...world, seen });
  return quiet.get(seed);
}

test('left in peace, the team earns money and prepares the house', () => {
  for (const seed of [11, 12, 13]) {
    const { state } = quietMatch(seed);
    const total = key => state.actors.slice(0, 4).reduce((n, s) => n + s.stats[key], 0);
    assert.ok(total('tasks') >= 10, `${total('tasks')} tasks`);
    assert.ok(state.mirrors.length >= 4, `${state.mirrors.length} mirrors`);
    assert.ok(state.traps.length >= 1, `${state.traps.length} traps`);
    assert.ok(state.parts.filter(p => p.destroyed).length >= 1, 'a body part burned');
  }
});

test('the team leaves most of the Great Mirror standing', () => {
  for (const seed of [11, 12, 13]) assert.ok(quietMatch(seed).seen.lowest >= 70);
});

test('the bots never set two mirrors up as a passage', () => {
  for (const seed of [11, 12, 13]) assert.equal(quietMatch(seed).seen.passages, 0);
});

test('a bot will not finish a passage somebody else has begun', () => {
  const setUp = () => {
    const world = match({ only: 'seer' });
    world.seer.items.standing = 1;
    return world;
  };
  const first = setUp();
  assert.ok(run(first, 60, () => first.state.mirrors.length > 0) < 60);
  const [favourite] = first.state.mirrors;

  const world = setUp();
  const { state } = world;
  const way = forward(favourite.yaw);
  const partner = [22, 18, 14, 10, 6].map(d => ({
    ...favourite, id: 'theirs', x: favourite.x + way.x * d, z: favourite.z + way.z * d, yaw: favourite.yaw + Math.PI,
  })).find(m => {
    state.mirrors = [favourite, m];
    return findPassages(state).length > 0;
  });
  assert.ok(partner, 'a mirror across from it would make a passage');
  state.mirrors = [partner];
  assert.ok(run(world, 60, () => state.mirrors.length > 1) < 60, 'it still finds a place for its own');
  assert.equal(findPassages(state).length, 0);
});

test('nobody freezes', () => {
  for (const seed of [11, 12, 13]) assert.deepEqual(quietMatch(seed).seen.stuck, []);
});

test('two bots never work at the same solo task', () => {
  for (const seed of [11, 12, 13]) assert.equal(quietMatch(seed).seen.stolen, 0);
});

test('the seer opens the third eye when nothing has been seen for a while', () => {
  assert.ok(quietMatch(11).seen.ability.has('seer'));
});

test('a bot comes to a person holding a two-person task and stays until it is done', () => {
  for (const cls of Object.keys(CONFIG.survivors)) {
    const world = match({ seed: 3, player: { side: 'survivor', cls } });
    const { state } = world, human = world[cls];
    const task = state.tasks.find(t => t.kind === 'duo');
    const spot = nearest(floor(state), task);
    put(human, spot, angleTo(spot, task));
    let most = 0;
    const took = run(world, 60, () => {
      most = Math.max(most, state.actors.slice(0, 4).filter(s => s !== human && distance(s, task) < 3).length);
      return happened(state, 'taskDone', { taskId: task.id });
    }, () => ({ [human.id]: { interact: true, yaw: angleTo(human, task) } }));
    assert.ok(took < 60, `${cls} was helped`);
    assert.ok(most < 3, `${most} came running`);
  }
});

test('a bot that finds a cursed mirror cleanses it', () => {
  const world = match({ only: 'seer' });
  const { state, seer } = world;
  const { grid } = state.map;
  const placed = outside(state).some(p => [0, 1, 2, 3].some(q => {
    put(seer, p, q * Math.PI / 2);
    return !sees(state, p, { x: p.x - 4 * Math.sin(seer.yaw), z: p.z - 4 * Math.cos(seer.yaw) }) &&
      grid && placeMirror(state, seer, 'shard');
  }));
  assert.ok(placed);
  const [mirror] = state.mirrors;
  mirror.cursed = true;
  assert.ok(run(world, 30, () => !mirror.cursed) < 30);
});

// ---- the relic and fighting back ----

test('a dropped relic is picked up and taken home', () => {
  const world = match({ seed: 4 });
  const { state } = world;
  const { relic, map } = state;
  const cells = outside(state).filter(p => distance(p, map.relicHome) > 15 && distance(p, map.relicHome) < 25);
  Object.assign(relic, cells[0], { where: 'dropped' });
  assert.ok(run(world, 40, () => relic.where === 'home') < 40);
});

function carrying(world) {
  const { state, k0 } = world;
  const spot = outside(state).find(p => distance(p, state.map.relicHome) > 15 && roomAt(state.map, p.x, p.z));
  put(k0, spot);
  k0.carryingRelic = true;
  Object.assign(state.relic, spot, { where: 'carried', carrierId: k0.id });
  const near = floor(state, p => distance(p, spot) > 6 && distance(p, spot) < 14 && sees(state, p, spot));
  return { spot, near: near[0] };
}

test('a bot with salt goes for the relic carrier, then brings the relic back', () => {
  const world = match({ only: 'scavenger' });
  const { state, scavenger: s, k0 } = world;
  const { spot, near } = carrying(world);
  put(s, near, angleTo(near, spot));
  s.items.salt = 1;
  assert.ok(run(world, 8, () => happened(state, 'stun', { targetId: k0.id })) < 8, 'the carrier was stunned');
  assert.equal(state.relic.where, 'dropped');
  // The killer lies right beside it, heart and all, and that must not scare the bot off.
  assert.ok(run(world, CONFIG.items.salt.stun + CONFIG.killer.stunImmunity, () => state.relic.where === 'home') < Infinity);
});

test('a killer that is stunned or has its hands full does not scare a bot', () => {
  const world = match({ only: 'seer' });
  const { state, seer, k0 } = world;
  const { spot, near } = carrying(world);
  const close = nearest(floor(state, p => distance(p, spot) > 1), spot);
  put(seer, close, angleTo(close, near));
  let most = 0;
  const watch = () => {
    most = Math.max(most, intentOf(seer).danger);
    return state.relic.where === 'home';
  };
  run(world, 0.6, watch);
  state.events.push({ type: 'itemUsed', actorId: seer.id, item: 'dagger', x: seer.x, z: seer.z });
  stun(state, k0, CONFIG.items.dagger.stun, seer.id);
  assert.ok(run(world, 5, watch) < 5);
  assert.equal(most, 0);
});

test('the vigilante shoves a killer that a mirror shows within reach', () => {
  const world = match({ only: 'vigilante' });
  const { state, vigilante, k0 } = world;
  const shown = floor(state, p => mirrorShows(state, state.greatMirror, p.x, p.z));
  const [at] = shown;
  const here = nearest(floor(state, p => distance(p, at) > 1), at);
  put(vigilante, here, angleTo(at, here));
  assert.ok(run(world, 4, () => {
    if (!happened(state, 'stun')) put(k0, at);
    return happened(state, 'stun', { actorId: vigilante.id, targetId: k0.id });
  }) < 4);
});

test('a bot that has long lost sight of its pursuer still turns and throws its salt', () => {
  const world = match({ only: 'seer' });
  const { state, seer: s, k0 } = world;
  const { grid } = state.map;
  put(s, farthest(outside(state), state.map.relicHome));
  put(k0, s);
  state.events.push({ type: 'hit', actorId: k0.id, targetId: s.id, x: s.x, z: s.z });
  const trail = [];
  const took = run(world, 16, () => {
    if (state.time > 4) s.items.salt = 1; // too late for the memory of the blow to be any use
    trail.push({ x: s.x, z: s.z });
    const behind = trail.findLast(p => distance(p, s) > 2.5) ?? trail[0];
    if (lineOfSight(grid, behind.x, behind.z, s.x, s.z)) put(k0, behind);
    return happened(state, 'stun', { targetId: k0.id });
  });
  assert.ok(took > 4 && took < 16, `it took ${took.toFixed(1)} s`);
});

test('the warden seals the base with a killer at the door', () => {
  const world = match({ only: 'warden' });
  const { state, warden, k0 } = world;
  const inside = floor(state, p => inBase(state.map, p.x, p.z));
  const beyond = outside(state);
  const door = nearest(state.map.doors.filter(d => inside.some(p => distance(p, d) < 3)), state.map.relicHome);
  put(warden, nearest(inside.filter(p => distance(p, door) > 1), door));
  put(k0, nearest(beyond.filter(p => distance(p, door) > 2), door));
  assert.ok(run(world, 4, () => state.baseSealedUntil > state.time) < 4);
});

// ---- the whole thing ----

test('the same seed gives the same match', () => {
  const play = () => {
    const world = match({ seed: 9 });
    const { state, k0, seer } = world;
    run(world, 45, () => {
      if (state.time > 15 && k0.zone === 'limbo') put(k0, seer);
    }, () => ({ [k0.id]: { moveX: Math.sin(state.time), moveZ: Math.cos(state.time), action: true } }));
    return state.actors.map(({ x, z, yaw, hp, money, items }) => ({ x, z, yaw, hp, money, items }));
  };
  assert.deepEqual(play(), play());
});

test('only survivor bots have an intent to look up', () => {
  const { state, k0, seer, bots } = match({ player: { side: 'survivor', cls: 'warden' } });
  bots.commands();
  assert.equal(intentOf(k0), null);
  assert.equal(intentOf(state.actors.find(a => a.id === state.playerId)), null);
  assert.equal(typeof intentOf(seer).danger, 'number');
});
