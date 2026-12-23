import test from 'node:test';
import assert from 'node:assert/strict';
import { CONFIG } from '../js/config.js';
import { distance, isOpen } from '../js/sim/geometry.js';
import { inBase } from '../js/sim/map.js';
import { createMaze } from '../js/sim/pocketRoom.js';
import { createRng } from '../js/sim/rng.js';
import { gridOf, killers, livingSurvivors } from '../js/sim/state.js';
import { speedFactor } from '../js/sim/killers.js';
import { baseSpeedFactor } from '../js/sim/mirrors.js';
import { rules } from '../js/sim/interact.js';
import { sendToPurgatory } from '../js/sim/purgatory.js';
import { solve } from '../js/sim/puzzles.js';
import { createMatch, positionAllowed, step } from '../js/sim/world.js';

const player = { side: 'killer', cls: 'phantom' };

function playing() {
  const state = createMatch({ seed: 7, killers: ['phantom', 'butcher'] });
  state.phase = 'match';
  return state;
}

function close(actual, expected) {
  assert.ok(Math.abs(actual - expected) < 1e-8, actual + ' != ' + expected);
}

function putParts(state) {
  for (const owner of killers(state)) {
    for (const type of Object.keys(CONFIG.killers[owner.cls].parts)) {
      const { x, z } = state.map.taskSpots[state.parts.length];
      state.parts.push({ id: owner.id + type, ownerId: owner.id, type, x, z, destroyed: false });
    }
  }
}

test('a match initializes stats and calls each rule hook at the right time', t => {
  const calls = [];
  rules.push({
    init(s) { calls.push([s.phase, s.actors.length]); },
    update(s, dt) { calls.push([s.time, dt, s.actors.at(-1).moving]); },
  });
  t.after(() => rules.pop());
  const state = createMatch({ seed: 7 });
  assert.deepEqual(state.actors[0].stats, {
    tasks: 0, earned: 0, mirrors: 0, cleansed: 0, parts: 0, stuns: 0, downs: 0,
  });
  assert.deepEqual(state.actors.at(-1).stats, { hits: 0, downs: 0, sabotages: 0, stunned: 0 });
  state.events.push({ type: 'stale' });
  step(state, { k1: { moveX: 1 } });
  assert.deepEqual(calls, [['placement', 6], [CONFIG.step, CONFIG.step, true]]);
  assert.ok(!state.events.some(e => e.type === 'stale'));
  assert.equal(state.clock, state.matchLength);
});

test('placement times out with seeded, spaced, complete sets of parts outside the base', () => {
  for (const human of [player, null, { side: 'survivor', cls: 'warden' }]) {
    const duration = human === player ? CONFIG.match.placementPlayerKiller : CONFIG.match.placementPlayerSurvivor;
    const options = { seed: 51, player: human };
    const state = createMatch(options);
    const start = killers(state).map(k => [k.x, k.z, k.yaw]);
    step(state, {}, duration - CONFIG.step);
    assert.equal(state.phase, 'placement');
    assert.equal(state.clock, state.matchLength);
    step(state, {});
    assert.equal(state.phase, 'match');
    assert.equal(state.clock, state.matchLength);
    assert.ok(state.events.some(e => e.type === 'phase' && e.phase === 'match'));
    assert.deepEqual(killers(state).map(k => [k.x, k.z, k.yaw]), start);
    for (const k of killers(state)) {
      const parts = state.parts.filter(p => p.ownerId === k.id);
      assert.deepEqual(parts.map(p => p.type).sort(), Object.keys(CONFIG.killers[k.cls].parts).sort());
      for (const p of parts) {
        assert.ok(!p.destroyed && !inBase(state.map, p.x, p.z));
        assert.ok(isOpen(state.map.grid, p.x, p.z));
        assert.ok(parts.every(q => p === q || distance(p, q) >= CONFIG.killer.minPartSpacing));
      }
    }
    assert.equal(new Set(state.parts.map(p => p.id)).size, state.parts.length);
    const replay = createMatch(options);
    step(replay, {}, duration - CONFIG.step);
    step(replay, {});
    assert.deepEqual(replay.parts, state.parts);
    step(state);
    close(state.clock, state.matchLength - CONFIG.step);
  }
});

test('only a human killer can signal ready, and the signal waits for the last part', () => {
  const state = createMatch({ player, killers: ['butcher', player.cls] });
  putParts(state);
  step(state, { k0: { ready: true } });
  assert.equal(state.phase, 'placement');
  const last = state.parts.pop();
  step(state, { [state.playerId]: { ready: true } });
  assert.equal(state.phase, 'placement');
  state.parts.push(last);
  step(state, {});
  assert.equal(state.phase, 'match');
  assert.equal(state.parts.at(-1), last);
  const bots = createMatch({});
  putParts(bots);
  step(bots, { k0: { ready: true }, k1: { ready: true } });
  assert.equal(bots.phase, 'placement');
});

test('a ready player starts the hunt without waiting for their partner to finish hiding', () => {
  const state = createMatch({ player, killers: ['butcher', player.cls] });
  putParts(state);
  state.parts = state.parts.filter(p => p.ownerId === state.playerId);
  assert.equal(state.parts.length, 3);
  step(state, { [state.playerId]: { ready: true } });
  assert.equal(state.phase, 'match');
  assert.equal(state.parts.length, 6);
  assert.ok(state.parts.every(p => !inBase(state.map, p.x, p.z)));
});

test('walking, sprinting and hit boosts use the actor frame without a diagonal bonus or actor collisions', () => {
  const state = playing();
  const [s, other] = state.actors;
  Object.assign(other, { x: s.x, z: s.z });
  step(state, { s0: { moveZ: 1, moveX: 1, yaw: 0 } });
  close(s.vx, CONFIG.survivor.walk / Math.SQRT2);
  close(s.vz, -s.vx);
  close(distance(s, other), CONFIG.survivor.walk * CONFIG.step);
  s.speedBoostUntil = state.time + CONFIG.survivor.hitBoostTime;
  step(state, { s0: { moveZ: 1, yaw: Math.PI / 2, sprint: true } });
  close(s.vx, -CONFIG.survivor.sprint * CONFIG.survivor.hitBoost);
  close(s.vz, 0);
  close(s.stamina, CONFIG.survivor.staminaMax - CONFIG.step);
  step(state, {});
  assert.ok(!s.moving && !s.sprinting && !s.vx && !s.vz);
  close(s.stamina, CONFIG.survivor.staminaMax - CONFIG.step * (1 - CONFIG.survivor.staminaRegen));
});

test('exhaustion requires a full second of stamina before sprinting resumes', () => {
  const state = playing();
  const s = state.actors[0];
  const run = { s0: { moveX: 1, yaw: 0, sprint: true } };
  s.stamina = CONFIG.step;
  step(state, run);
  assert.equal(s.stamina, 0);
  const recovery = 1 / CONFIG.survivor.staminaRegen;
  step(state, run, recovery - CONFIG.step);
  assert.ok(!s.sprinting && s.stamina < 1);
  close(s.vx, CONFIG.survivor.walk);
  step(state, run);
  assert.equal(s.sprinting, false);
  close(s.stamina, 1);
  step(state, run);
  assert.equal(s.sprinting, true);
  close(s.vx, CONFIG.survivor.sprint);
});

test('a long step only runs for the remaining stamina, then walks', () => {
  const state = playing();
  const s = state.actors[0];
  const start = s.x;
  const running = CONFIG.step;
  const walking = CONFIG.step * 2;
  s.stamina = running;
  step(state, { s0: { moveX: 1, yaw: 0, sprint: true } }, running + walking);
  close(s.x - start, running * CONFIG.survivor.sprint + walking * CONFIG.survivor.walk);
  close(s.stamina, walking * CONFIG.survivor.staminaRegen);
  assert.equal(s.sprinting, false);
});

test('trying to sprint through a solid wall does not spend stamina', () => {
  const state = playing();
  const [s] = state.actors;
  const { greatMirror } = state.map;
  Object.assign(s, { x: greatMirror.x, z: greatMirror.z - CONFIG.cell, yaw: Math.PI });
  const towardWall = { s0: { moveZ: 1, sprint: true } };
  step(state, towardWall, 1);
  const remaining = s.stamina;
  step(state, towardWall);
  assert.equal(s.moving, false);
  assert.equal(s.sprinting, false);
  close(s.stamina, remaining + CONFIG.step * CONFIG.survivor.staminaRegen);
});

test('an ability cannot move a channelling Phantom away from the relic', () => {
  const state = playing();
  const k = killers(state)[0];
  Object.assign(k, state.map.relicHome, { yaw: 0 });
  step(state, { k0: { interact: true, ability: true } });
  assert.equal(k.channel.kind, 'lift');
  assert.equal(distance(k, state.map.relicHome), 0);
  assert.equal(k.abilityReadyAt, 0);
});

test('killers combine class, base, attack slow and carry factors, and movement breaks a hold', () => {
  const state = playing();
  const k = killers(state)[0];
  Object.assign(k, state.map.relicHome, { yaw: 0 });
  step(state, { k0: { interact: true } });
  assert.equal(k.channel.kind, 'lift');
  const baseSpeed = CONFIG.killers[k.cls].speed * speedFactor(state, k) * baseSpeedFactor(state);
  const move = { k0: { moveX: 1, interact: true } };
  step(state, move);
  assert.equal(k.channel, null);
  close(k.vx, baseSpeed);
  k.slowUntil = state.time + CONFIG.killer.attackSlowTime;
  k.carryingRelic = true;
  Object.assign(state.relic, { where: 'carried', carrierId: k.id });
  step(state, { k0: { moveX: 1, action: true, ability: true } });
  close(k.vx, baseSpeed * CONFIG.killer.attackSlow * CONFIG.relic.carrySpeed);
  assert.equal(k.attackReadyAt, 0);
  assert.equal(k.abilityReadyAt, 0);
  for (const field of ['rootUntil', 'stunUntil']) {
    k[field] = state.time + CONFIG.items.salt.stun;
    step(state, move);
    assert.ok(!k.moving && !k.vx && !k.vz);
    k[field] = 0;
  }
});

test('wall slides respect placement and seals, and a trapped killer may walk out but not back in', () => {
  const state = createMatch({ player });
  const [s] = state.actors;
  const [k] = killers(state);
  const inside = a => inBase(state.map, a.x, a.z);
  // Enter the north doorway diagonally against its west jamb from both sides.
  Object.assign(k, { x: 34.5, z: 41.5, yaw: Math.PI });
  Object.assign(s, { x: 34.5, z: 42.5, yaw: 0 });
  const commands = { k0: { moveX: 1, moveZ: 1 }, s0: { moveX: -0.5, moveZ: 1 } };
  assert.equal(positionAllowed(state, k, s.x, s.z), false);
  assert.equal(positionAllowed(state, s, k.x, k.z), false);
  for (let i = 0; i < 30; i++) {
    step(state, commands);
    assert.ok(!inside(k) && inside(s));
  }
  assert.ok(k.z > 41.5 && s.z < 42.5);
  state.phase = 'match';
  state.baseSealedUntil = state.time + CONFIG.survivors.warden.ability.duration;
  assert.equal(positionAllowed(state, k, s.x, s.z), false);
  step(state, commands, 1);
  assert.ok(!inside(k) && !inside(s));
  Object.assign(k, { x: 35, z: 42.5, yaw: 0 });
  assert.equal(positionAllowed(state, k, k.x, k.z + 1), true);
  step(state, { k0: { moveZ: 1 } }, 1);
  assert.ok(!inside(k));
  step(state, { k0: { moveZ: -1 } }, 1);
  assert.ok(!inside(k));
  state.baseSealedUntil = state.time;
  step(state, { k0: { moveZ: -1 } }, 1);
  assert.ok(inside(k));
});

test('invalid commands leave pose, inventory and placement intact', () => {
  const state = createMatch({ player });
  const [s] = state.actors;
  const before = { x: s.x, z: s.z, yaw: s.yaw };
  s.items.salt = 1;
  step(state, { s0: { select: 'salt' } });
  for (const key of ['unknown', 'constructor', '__proto__', 'toString', {}, ['salt']]) {
    step(state, {
      s0: { yaw: NaN, moveX: Infinity, moveZ: NaN, select: key, buy: key },
      k0: { yaw: -Infinity, place: key, interact: true, action: true, ability: true, speak: true },
    });
    assert.equal(s.selected, 'salt');
    assert.deepEqual({ x: s.x, z: s.z, yaw: s.yaw }, before);
    assert.equal(s.items.salt, 1);
    assert.equal(state.parts.length, 0);
    assert.ok(!state.events.some(e => ['swing', 'speak', 'ability'].includes(e.type)));
  }
});

test('a killer moves and speaks on cooldown in a maze without interacting with the mansion', () => {
  const state = playing();
  const k = killers(state)[0];
  const maze = createMaze(state.rng, 'trap');
  state.zones[maze.id] = maze;
  Object.assign(k, { zone: maze.id, mazeReturn: state.map.killerSpawns[0] }, maze.entry);
  const command = { k0: { moveZ: 1, speak: true } };
  step(state, command);
  close(distance(k, maze.entry), CONFIG.step * CONFIG.killers[k.cls].speed * speedFactor(state, k));
  const voice = state.events.find(e => e.type === 'speak');
  assert.equal(voice.actorId, k.id);
  assert.equal(voice.zone, maze.id);
  assert.equal(k.speakUntil, state.time + CONFIG.killer.speakTime);
  assert.equal(k.speakReadyAt, state.time + CONFIG.killer.speakCooldown);
  step(state, command);
  assert.ok(!state.events.some(e => e.type === 'speak'));
});

test('a hook reporting a part channel start does not duplicate its alert', t => {
  const state = playing();
  const [s] = state.actors;
  const [owner] = killers(state);
  const part = { id: 'p', type: 'feet', ownerId: owner.id, x: s.x, z: s.z, destroyed: false };
  state.parts.push(part);
  rules.push({
    interactions: () => [{ ...part, kind: 'part', label: 'Destroy', duration: CONFIG.part.destroy }],
    update(s) {
      const actor = s.actors[0];
      if (actor.channel?.id === part.id && actor.channel.progress === CONFIG.step) {
        s.events.push({ type: 'partAttacked', actorId: actor.id, partId: part.id, ownerId: owner.id });
      }
    },
  });
  t.after(() => rules.pop());
  for (const held of [true, true, false, true]) {
    const started = held && !s.channel;
    step(state, { s0: { interact: held } });
    assert.equal(state.events.filter(e => e.type === 'partAttacked').length, started ? 1 : 0);
  }
});

test('purgatory takes movement and puzzle commands, and revival precedes the wipe check', () => {
  const state = playing();
  const s = state.actors[0];
  s.isBot = false;
  sendToPurgatory(state, s);
  const room = state.zones[s.zone];
  step(state, { s0: { moveZ: 1, ability: true, select: 'salt' } });
  assert.ok(distance(s, room.entry) > 0);
  assert.equal(s.selected, null);
  assert.equal(s.abilityReadyAt, 0);
  const [puzzle, ...rest] = s.purgatory.puzzles;
  rest.forEach(p => { p.solved = true; });
  Object.assign(s, room.pedestals[0]);
  const actions = solve(puzzle);
  for (const action of actions.slice(0, -1)) step(state, { s0: { puzzle: { index: 0, action } } });
  for (const a of livingSurvivors(state)) a.status = 'dead';
  step(state, { s0: { puzzle: { index: 0, action: actions.at(-1) } } });
  assert.equal(s.status, 'alive');
  assert.equal(state.phase, 'match');
});

test('a wipe or delivery beats simultaneous expiry, then the entire state freezes', () => {
  for (const reason of ['wipe', 'relic', 'time']) {
    const state = playing();
    state.clock = CONFIG.step;
    const killer = killers(state)[0];
    if (reason === 'wipe') {
      const [last, ...rest] = livingSurvivors(state);
      rest.forEach(a => { a.status = 'dead'; });
      Object.assign(last, { x: killer.x, z: killer.z + 1, hp: 1 });
    }
    if (reason === 'relic') {
      Object.assign(killer, state.map.altar, { carryingRelic: true });
      Object.assign(state.relic, { where: 'carried', carrierId: killer.id });
    }
    step(state, { k0: { action: reason === 'wipe', interact: reason === 'relic' } });
    assert.equal(state.phase, 'over');
    assert.equal(state.clock, 0);
    assert.equal(state.result.reason, reason);
    assert.equal(state.result.winner, reason === 'time' ? 'survivors' : 'killers');
    assert.deepEqual(state.result.stats.k0, killer.stats);
    assert.equal(state.events.filter(e => e.type === 'over').length, 1);
    const frozen = JSON.stringify(state);
    step(state, { s0: { yaw: 0, moveX: 1 } }, 1);
    assert.equal(JSON.stringify(state), frozen);
  }
});

function randomCommand(rng, state, a) {
  const c = {
    moveX: rng.int(3) - 1, moveZ: rng.int(3) - 1, yaw: rng.range(-Math.PI, Math.PI),
    interact: rng.chance(0.15), action: rng.chance(0.04), ability: rng.chance(0.01),
  };
  if (a.side === 'survivor') {
    c.sprint = rng.chance(0.5);
    if (rng.chance(0.03)) c.select = rng.pick(CONFIG.itemOrder);
    if (rng.chance(0.01) && inBase(state.map, a.x, a.z)) c.buy = rng.pick(CONFIG.itemOrder);
  } else if (state.phase === 'placement') {
    const left = Object.keys(CONFIG.killers[a.cls].parts)
      .filter(type => !state.parts.some(p => p.ownerId === a.id && p.type === type));
    if (left.length && rng.chance(0.03)) c.place = rng.pick(left);
  } else {
    c.speak = rng.chance(0.01);
  }
  return c;
}

test('a full short match preserves floor, health, stamina and relic invariants every step', () => {
  const rng = createRng('controls');
  const state = createMatch({ seed: 29, lengthMinutes: CONFIG.match.lengthsMinutes[0] });
  const limit = Math.ceil((state.placementEndsAt + state.matchLength) / CONFIG.step);
  let steps = 0;
  while (state.phase !== 'over' && steps < limit) {
    const commands = Object.fromEntries(state.actors.map(a => [a.id, randomCommand(rng, state, a)]));
    step(state, commands);
    steps++;
    for (const a of state.actors) {
      assert.ok([a.x, a.z, a.yaw, a.vx, a.vz].every(Number.isFinite));
      assert.ok(isOpen(gridOf(state, a), a.x, a.z, CONFIG[a.side].radius), a.id + ' at step ' + steps);
      assert.ok(a.hp >= 0 && a.hp <= a.maxHp);
      if (a.side === 'survivor') assert.ok(a.stamina >= 0 && a.stamina <= CONFIG.survivor.staminaMax);
    }
    const carriers = state.actors.filter(a => a.carryingRelic);
    assert.ok(carriers.length <= 1);
    assert.equal(state.relic.carrierId, carriers[0]?.id ?? null);
    assert.equal(state.relic.where === 'carried', carriers.length === 1);
  }
  assert.ok(steps >= 3000);
  assert.equal(state.phase, 'over');
  assert.equal(state.result.reason, 'time');
});
