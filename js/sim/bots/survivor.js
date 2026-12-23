// Survivor bots. Each one notices things, judges the danger, picks a job and carries it out.
// Killers are invisible, so `look` and `listen` are the only places that may read where one is,
// and only when a player could tell. Everything else works from the notes those two leave in `shared`.
import { CONFIG } from '../../config.js';
import {
  angleDiff, angleTo, cellAt, cellCentre, cellValue, distance, forward, inCone, lineOfSight,
} from '../geometry.js';
import { inBase, inLair, roomAt } from '../map.js';
import { baseSpeedFactor, mirrorPose, mirrorView, visibleKillers } from '../mirrors.js';
import { canSee, warningFor } from '../senses.js';
import { canBuy, itemPose, priceFor } from '../items.js';
import { isDisguised, showsOutline } from '../killers.js';
import { currentInteraction } from '../interact.js';
import { getActor, isActive, killers, livingSurvivors } from '../state.js';
import { createNav, turnTowards } from './nav.js';

/** @typedef {import('../state.js').State} State */
/** @typedef {import('../state.js').Actor} Actor */

const THINK = 0.24; // seconds between decisions
const MEMORY = 8; // how long a sighting is worth acting on
const WORK_REACH = 1.7; // a comfortable distance to work from, inside interactReach
const VIEW_RANGE = 13; // body parts farther off go unnoticed
const VIEW_CONE = 110;
const TEAM_FLOOR = 70; // the Great Mirror strength the team leaves alone
const NEED_FLOOR = 50; // or this, when the house has almost no mirrors
const MAX_PLACED = { mirror: 12, trap: 6, fakeDoor: 3 };
const IN_BASE = 5; // what the base is worth to a bot being hunted
const RUN_OUT = 6.5; // how near a killer is before a bot runs, outside and inside the base
const RUN_BASE = 4;
const FAR = 9999;
const KILLER_PACE = 4.7;

const { salt, dagger, trap } = CONFIG.items;
const shove = CONFIG.survivors.vigilante.ability;

const WANTS = {
  seer: [['salt', 1], ['medkit', 1], ['glue', 1], ['trap', 1], ['dagger', 1]],
  scavenger: [['salt', 1], ['medkit', 1], ['trap', 1], ['dagger', 1]],
  vigilante: [['salt', 1], ['dagger', 1], ['medkit', 1], ['glue', 1], ['trap', 1]],
  warden: [['trap', 1], ['salt', 1], ['trap', 2], ['fakeDoor', 1], ['medkit', 1], ['glue', 1], ['dagger', 1]],
};
const MIRROR_WANTS = {
  seer: [['standing', 1], ['shard', 1]],
  scavenger: [['shard', 2]],
  vigilante: [['shard', 1]],
  warden: [['shard', 1]],
};

const clamp = (n, low, high) => Math.max(low, Math.min(high, n));
const isInfo = actor => CONFIG.survivors[actor.cls].role === 'info';

// ---------------------------------------------------------------- the house

// What anyone who knows the house knows: walking distances, busy places, good spots.
const atlases = new Map();

function atlasFor(map) {
  const key = map.grid.cells.join('');
  if (!atlases.has(key)) atlases.set(key, createAtlas(map));
  return atlases.get(key);
}

function linksFrom(grid, i) {
  const { cells, cols } = grid;
  const links = [];
  if (cells[i]) return links;
  for (let dz = -1; dz <= 1; dz++) {
    for (let dx = -1; dx <= 1; dx++) {
      const j = i + dz * cols + dx;
      if (j === i || cells[j] !== 0) continue;
      if (dx && dz && (cells[i + dx] || cells[i + dz * cols])) continue;
      links.push(j, dx && dz ? 3 : 2);
    }
  }
  return links;
}

/** Walking cost in metres from a cell to all others, through cells `allowed(i, cost)` lets by. */
function flood(atlas, start, allowed = null) {
  const cost = new Int16Array(atlas.links.length).fill(FAR);
  const parent = new Int16Array(atlas.links.length).fill(-1);
  const buckets = [[start], [], [], []]; // steps cost 2 or 3, so four rotating buckets do
  let waiting = 1;
  cost[start] = 0;
  for (let c = 0; waiting; c++) {
    const bucket = buckets[c & 3];
    for (const i of bucket) {
      waiting--;
      if (cost[i] !== c) continue;
      const links = atlas.links[i];
      for (let n = 0; n < links.length; n += 2) {
        const j = links[n], next = c + links[n + 1];
        if (next >= cost[j] || (allowed && !allowed(j, next))) continue;
        cost[j] = next;
        parent[j] = i;
        buckets[next & 3].push(j);
        waiting++;
      }
    }
    bucket.length = 0;
  }
  return { cost, parent };
}

function fieldFrom(atlas, i) {
  return atlas.fields[i] ??= flood(atlas, i).cost;
}

/** The cell to stand in for a point, or the nearest floor beside it. */
function cellFor(atlas, p) {
  const { grid } = atlas.map;
  const { cx, cz } = cellAt(grid, p.x, p.z);
  if (cellValue(grid, cx, cz) === 0) return cz * grid.cols + cx;
  let best = atlas.home, shortest = Infinity;
  for (let dz = -1; dz <= 1; dz++) {
    for (let dx = -1; dx <= 1; dx++) {
      if (cellValue(grid, cx + dx, cz + dz) !== 0) continue;
      const d = distance(p, cellCentre(cx + dx, cz + dz));
      if (d < shortest) [best, shortest] = [(cz + dz) * grid.cols + cx + dx, d];
    }
  }
  return best;
}

function walkFrom(atlas, a, b) {
  return fieldFrom(atlas, cellFor(atlas, a))[cellFor(atlas, b)];
}

/** Cells along a shortest walk from one cell to another, both ends included. */
function route(atlas, from, to) {
  const field = fieldFrom(atlas, to);
  const cells = [from];
  if (field[from] === FAR) return cells;
  for (let i = from; i !== to;) {
    const links = atlas.links[i];
    let next = i;
    for (let n = 0; n < links.length; n += 2) {
      if (field[links[n]] + links[n + 1] === field[i]) next = links[n];
    }
    if (next === i) break;
    cells.push(i = next);
  }
  return cells;
}

function measureTraffic(atlas) {
  const { map } = atlas;
  const traffic = new Float32Array(atlas.links.length);
  const stops = [...map.taskSpots, ...map.lecterns].map(p => cellFor(atlas, p));
  const ends = [atlas.home, cellFor(atlas, map.altar)];
  for (const [n, a] of stops.entries()) {
    for (const b of stops.slice(n + 1)) for (const i of route(atlas, a, b)) traffic[i]++;
    for (const b of ends) for (const i of route(atlas, a, b)) traffic[i] += 5;
  }
  // Killers can come by any way out of the lair and any way into the base.
  const near = room => map.doors.filter(d => doorSides(d, 2).some(p => room(map, p.x, p.z))).map(d => cellFor(atlas, d));
  const outs = near(inLair), ins = near(inBase);
  for (const a of outs) {
    for (const b of ins) for (const i of route(atlas, a, b)) traffic[i] += 120 / (outs.length * ins.length);
  }
  return traffic.map(Math.sqrt);
}

const SIDES = [[1, 0], [-1, 0], [0, 1], [0, -1]];

// A mirror stands with its back to a wall and its glass to the view.
function mirrorOptions(atlas, range) {
  const { map, floors, points } = atlas;
  const { grid } = map;
  const reach = CONFIG.mirror.placeDistance;
  const options = [];
  for (const i of floors) {
    const { x, z } = points[i];
    if (atlas.doorCells.has(i) || inBase(map, x, z) || inLair(map, x, z)) continue;
    for (const [dx, dz] of SIDES) {
      const side = dx + dz * grid.cols;
      if (grid.cells[i - side] !== 1 || grid.cells[i + side] !== 0) continue;
      const yaw = Math.atan2(-dx, -dz);
      const seen = floors.filter(j => j !== i && inCone(points[i], yaw, points[j], range, CONFIG.mirror.cone) &&
        lineOfSight(grid, x, z, points[j].x, points[j].z));
      options.push({ x, z, seen, stand: { x: x + dx * reach, z: z + dz * reach, yaw: yaw + Math.PI } });
    }
  }
  return options;
}

// Greedy: each pick is the one that shows the most traffic the earlier ones miss.
function mirrorSpots(atlas, kind, count = 18) {
  const options = mirrorOptions(atlas, CONFIG.mirror[kind].range);
  const covered = new Set();
  const spots = [];
  const worth = o => o.seen.reduce((sum, j) => sum + atlas.traffic[j] * (covered.has(j) ? 0.15 : 1), 0);
  while (spots.length < count && options.length) {
    let best = 0, most = -1;
    for (const [n, option] of options.entries()) {
      const value = worth(option);
      if (value > most) [best, most] = [n, value];
    }
    const [{ x, z, stand, seen }] = options.splice(best, 1);
    for (const j of seen) covered.add(j);
    spots.push({ key: `${kind}:${spots.length}`, x, z, stands: [stand], rank: spots.length });
  }
  return spots;
}

function doorSides(door, reach) {
  const dx = door.axis === 'x' ? reach : 0, dz = reach - dx;
  return [{ x: door.x + dx, z: door.z + dz }, { x: door.x - dx, z: door.z - dz }];
}

// A snare in a doorway is hard to walk round. Stand on either side and lay it in the middle.
function trapSpots(atlas) {
  const { map, traffic } = atlas;
  const value = d => traffic[cellFor(atlas, d)] + (atlas.baseDoors.includes(d) ? 100 : 0);
  const doors = map.doors.filter(d => !doorSides(d, 2).some(p => inLair(map, p.x, p.z)));
  return doors.sort((a, b) => value(b) - value(a)).slice(0, 10).map((door, rank) => ({
    key: 'trap:' + door.id, x: door.x, z: door.z, rank,
    stands: doorSides(door, trap.placeDistance).map(p => ({ ...p, yaw: angleTo(p, door) })),
  }));
}

// A blank stretch of corridor wall not far from the base.
function fakeDoorSpots(atlas) {
  const { map, floors, traffic, points } = atlas;
  const { cells, cols } = map.grid;
  const near = fieldFrom(atlas, atlas.home);
  const spots = [];
  for (const i of floors) {
    const { x, z } = points[i];
    if (roomAt(map, x, z) || atlas.doorCells.has(i) || near[i] > 40) continue;
    for (const [dx, dz] of SIDES) {
      const wall = i + dx + dz * cols, along = dx ? cols : 1;
      if ([wall, wall + along, wall - along].some(j => cells[j] !== 1)) continue;
      const stands = [{ x, z, yaw: Math.atan2(-dx, -dz) }];
      spots.push({ key: `fakeDoor:${wall}:${i}`, x: x + dx, z: z + dz, value: traffic[i] - near[i] / 8, stands });
    }
  }
  spots.sort((a, b) => b.value - a.value);
  const kept = [];
  for (const spot of spots) {
    if (kept.length < 8 && kept.every(k => distance(k, spot) > 6)) kept.push({ ...spot, rank: kept.length });
  }
  return kept;
}

function guardPosts(atlas) {
  return atlas.baseDoors.flatMap((door, n) => doorSides(door, 3).map((p, side) => ({
    key: `post:${n}:${side}`, ...atlas.points[cellFor(atlas, p)], inside: inBase(atlas.map, p.x, p.z), door,
  })));
}

function roomGoals(atlas) {
  const { map, floors, points } = atlas;
  return map.rooms.filter(r => r.id !== map.baseRoomId).map(room => {
    const middle = { x: (room.x0 + room.x1) / 2, z: (room.z0 + room.z1) / 2 };
    const inside = floors.map(i => points[i]).filter(p => roomAt(map, p.x, p.z) === room);
    inside.sort((a, b) => distance(a, middle) - distance(b, middle));
    return { key: 'room:' + room.id, dread: room.id === map.lairRoomId ? 9 : 0, ...inside[0] };
  });
}

function deadEnds(atlas) {
  const { map, points } = atlas;
  const exits = {};
  for (const door of map.doors) {
    for (const p of doorSides(door, 2)) {
      const room = roomAt(map, p.x, p.z);
      if (room) exits[room.id] = (exits[room.id] ?? 0) + 1;
    }
  }
  return points.map(p => exits[roomAt(map, p.x, p.z)?.id] === 1);
}

// How far inside the base each cell is, from the nearest way in. 0 outside.
function depths(atlas) {
  const doors = atlas.baseDoors.map(d => fieldFrom(atlas, cellFor(atlas, d)));
  return atlas.inBase.map((inside, i) => inside ? Math.min(...doors.map(field => field[i])) : 0);
}

function createAtlas(map) {
  const { grid } = map;
  const size = grid.cells.length;
  const atlas = {
    map, fields: [], home: 0,
    links: Array.from({ length: size }, (_, i) => linksFrom(grid, i)),
    points: Array.from({ length: size }, (_, i) => cellCentre(i % grid.cols, Math.floor(i / grid.cols))),
    floors: [...grid.cells.keys()].filter(i => grid.cells[i] === 0),
    doorCells: new Set(map.doors.map(d => d.cz * grid.cols + d.cx)),
  };
  atlas.home = cellFor(atlas, map.relicHome);
  atlas.baseDoors = map.doors.filter(d => doorSides(d, 2).some(p => inBase(map, p.x, p.z)));
  atlas.traffic = measureTraffic(atlas);
  atlas.spots = {
    shard: mirrorSpots(atlas, 'shard'), standing: mirrorSpots(atlas, 'standing'),
    trap: trapSpots(atlas), fakeDoor: fakeDoorSpots(atlas),
  };
  atlas.posts = guardPosts(atlas);
  atlas.rooms = roomGoals(atlas);
  atlas.inBase = atlas.points.map(p => inBase(map, p.x, p.z));
  atlas.deadEnd = deadEnds(atlas);
  atlas.depth = depths(atlas);
  return atlas;
}

// ---------------------------------------------------------------- what the team knows

function prepareShared(shared) {
  shared.seen ??= {}; // killerId -> {x, z, at, knownAt, stunnedUntil, from}
  shared.lastSeenAt ??= 0;
  shared.parts ??= {}; // body parts someone has come across
  shared.cursed ??= {}; // mirrors someone has found cursed
  shared.checked ??= {}; // mirrorId -> when someone last tried it
  shared.visited ??= {}; // room and guard post -> when someone was last there
  shared.claims ??= {}; // job key -> {actorId: until}
  shared.calls ??= {}; // taskId -> until when a person is taken to want help there
  shared.team ??= {}; // actorId -> {free, armed}
  return shared;
}

function note(state, shared, killerId, { x, z }, from, delay) {
  const old = shared.seen[killerId];
  const known = old && state.time - old.at < 2;
  shared.seen[killerId] = {
    x, z, from, at: state.time, knownAt: known ? old.knownAt : state.time + delay,
    stunnedUntil: old?.stunnedUntil ?? 0,
  };
  shared.lastSeenAt = state.time;
}

function noteStun(state, shared, event) {
  const seen = shared.seen[event.targetId];
  const thrown = state.events.find(e => e.type === 'itemUsed' && e.actorId === event.actorId);
  if (seen) seen.stunnedUntil = state.time + (CONFIG.items[thrown?.item]?.stun ?? shove.stun);
}

function feelHit(state, actor, me, event) {
  note(state, me.shared, event.actorId, getActor(state, event.actorId), 'hit', me.reaction);
  me.hitAt = state.time;
  me.panicUntil = state.rng.chance(0.2) ? state.time + 2 : 0;
}

function hurry(state, me) {
  me.thinkAt = Math.min(me.thinkAt, state.time + me.reaction);
}

/** Sounds, alarms and pain. Runs every step, because events last one step. */
function listen(state, actor, me) {
  const { shared } = me;
  for (const e of state.events) {
    switch (e.type) {
      case 'hit':
        if (e.targetId !== actor.id) break;
        feelHit(state, actor, me, e);
        hurry(state, me);
        break;
      case 'stun':
        noteStun(state, shared, e);
        hurry(state, me);
        break;
      case 'relicLifted':
      case 'relicDropped':
        hurry(state, me);
        break;
      case 'mazeEntered':
        delete shared.seen[e.targetId];
        break;
      case 'mirrorCleansed':
        delete shared.cursed[e.mirrorId];
        break;
    }
  }
}

function lookForKillers(state, actor, me) {
  const { shared, reaction } = me;
  // The map takes a glance, the glass in front of you doesn't.
  for (const v of visibleKillers(state)) note(state, shared, v.killerId, v, 'map', reaction * 2);
  for (const { killerId, mirrorId } of mirrorView(state, actor)) {
    const glass = state.mirrors.find(m => m.id === mirrorId) ?? state.greatMirror;
    if (!inCone(actor, actor.yaw, glass, 40, VIEW_CONE)) continue;
    note(state, shared, killerId, getActor(state, killerId), 'mirror', reaction);
  }
  for (const killer of killers(state)) {
    if (!showsOutline(state, killer) || !canSee(state, actor, killer)) continue;
    note(state, shared, killer.id, killer, 'outline', reaction);
  }
  const { relic } = state;
  if (relic.where === 'carried') note(state, shared, relic.carrierId, relic, 'relic', reaction);
}

function lookForParts(state, actor, me) {
  const { shared } = me;
  const hint = actor.partHint?.until > state.time ? actor.partHint.partId : null;
  for (const part of state.parts) {
    if (part.destroyed) delete shared.parts[part.id];
    else if (!shared.parts[part.id] && (part.id === hint || inView(state, actor, part))) {
      shared.parts[part.id] = { x: part.x, z: part.z };
    }
  }
}

function inView(state, actor, p) {
  return inCone(actor, actor.yaw, p, VIEW_RANGE, VIEW_CONE) &&
    lineOfSight(state.map.grid, actor.x, actor.z, p.x, p.z);
}

// A curse can't be seen. Only standing at the glass offers to lift it.
function tryMirrors(state, actor, me) {
  const { shared } = me;
  const reach = CONFIG.survivor.interactReach;
  const near = state.mirrors.filter(m => inCone(actor, actor.yaw, m, reach, VIEW_CONE));
  if (!near.length) return;
  const offer = currentInteraction(state, actor);
  if (offer?.kind === 'cleanse') shared.cursed[offer.id] = true;
  if (!offer || offer.kind === 'cleanse') for (const m of near) shared.checked[m.id] = state.time;
}

function look(state, actor, me) {
  lookForKillers(state, actor, me);
  lookForParts(state, actor, me);
  tryMirrors(state, actor, me);
  const room = roomAt(state.map, actor.x, actor.z);
  if (room) me.shared.visited['room:' + room.id] = state.time;
}

/** Teammates as this bot sees them. A disguise in plain sight passes for the friend it copies. */
function companions(state, actor, me) {
  const friends = livingSurvivors(state).filter(s => s !== actor && s.zone === 'mansion')
    .map(({ id, x, z }) => ({ id, x, z }));
  for (const killer of killers(state)) {
    if (!isDisguised(state, killer) || !canSee(state, actor, killer)) continue;
    const seen = me.shared.seen[killer.id];
    if (seen && seen.knownAt <= state.time && state.time - seen.at < MEMORY) continue;
    const friend = friends.find(f => f.id === killer.disguiseAs);
    if (friend) Object.assign(friend, { x: killer.x, z: killer.z });
  }
  return friends;
}

// ---------------------------------------------------------------- danger

/** The heartbeat as felt. The module knows the distance even when the heart is silent; a player doesn't. */
function feelHeart(state, actor, me) {
  const { bpm, distance: d } = warningFor(state, actor);
  return bpm > 0 && !isHarmless(state, actor, me, d) ? d : Infinity;
}

// The relic is in plain sight and a stunned killer is still where it was. A beat that fits either is no scare.
function isHarmless(state, actor, me, heart) {
  return Object.entries(me.shared.seen).some(([id, seen]) => {
    const isHeld = state.relic.carrierId === id || seen.stunnedUntil > state.time + 0.8;
    return isHeld && Math.abs(distance(actor, seen) - heart) < 2;
  });
}

// Walking and feeling the beat quicken means it is probably ahead.
function guessFromHeart(state, actor, me) {
  const { trail, heart, hunch } = me;
  if (hunch && state.time > hunch.until) me.hunch = null;
  if (trail && state.time - trail.at < 0.9) return;
  me.trail = { x: actor.x, z: actor.z, at: state.time, heart };
  const walked = trail ? distance(trail, actor) : 0;
  if (walked < 1.5 || heart === Infinity || trail.heart === Infinity) return;
  const closing = trail.heart - heart;
  if (closing < 0) me.hunch = null;
  if (closing < walked * 0.5) return;
  const way = forward(angleTo(trail, actor));
  me.hunch = { x: actor.x + way.x * heart, z: actor.z + way.z * heart, until: state.time + 3 };
}

function threatFrom(state, actor, me, id, seen) {
  const age = state.time - seen.at;
  if (seen.knownAt > state.time || age > MEMORY) return null;
  if (state.relic.carrierId === id || seen.stunnedUntil > state.time + 0.8) return null;
  const straight = distance(actor, seen);
  // The heart says nobody is that close, so the killer has moved on.
  if (age > 1.5 && me.heart > straight + 3) return null;
  const cell = cellFor(me.atlas, seen);
  const walk = Math.max(me.field[cell] - age * 2.5, Math.min(me.heart, straight));
  return { id, x: seen.x, z: seen.z, cell, age, walk, from: seen.from };
}

// The heart is nearer than any killer in view: one that is out of sight must be following me.
function expectPursuit(state, actor, me) {
  if (me.heart === Infinity || me.threats.some(t => distance(actor, t) < me.heart + 2)) return;
  const unseen = killers(state).map(k => k.id).filter(id => !(state.time - me.shared.seen[id]?.at < 0.5));
  const known = me.threats.find(t => unseen.includes(t.id));
  const id = known?.id ?? (state.time < me.waryUntil && unseen.find(k => k !== state.relic.carrierId));
  if (!id || me.shared.seen[id]?.stunnedUntil > state.time) return;
  const { points } = me.atlas;
  const cell = me.crumbs.find(i => distance(actor, points[i]) >= me.heart - 1);
  if (cell === undefined) return;
  const walk = Math.max(me.heart, me.field[cell]);
  const guess = { id, ...points[cell], cell, walk, age: known?.age ?? MEMORY, guessed: true };
  me.threats = [guess, ...me.threats.filter(t => t.id !== id)];
}

function judge(state, actor, me) {
  me.heart = feelHeart(state, actor, me);
  me.field = fieldFrom(me.atlas, me.here);
  guessFromHeart(state, actor, me);
  me.threats = [];
  for (const id of Object.keys(me.shared.seen)) {
    const threat = threatFrom(state, actor, me, id, me.shared.seen[id]);
    if (threat) me.threats.push(threat);
  }
  me.threats.sort((a, b) => a.walk - b.walk);
  expectPursuit(state, actor, me);
  me.danger = dangerNow(state, actor, me);
  if (me.danger > 0.35) me.waryUntil = state.time + me.nerves;
}

function dangerNow(state, actor, me) {
  const nearest = me.threats[0];
  const seen = nearest ? clamp((17 - nearest.walk) / 10, 0, 1) : 0;
  let felt = clamp((15.5 - me.heart) / 10, 0, 1);
  // A beat that matches a killer already placed on the far side of a wall is less frightening.
  if (nearest?.age < 2 && Math.abs(distance(actor, nearest) - me.heart) < 3) felt = Math.min(felt, seen + 0.15);
  if (me.atlas.inBase[me.here]) felt *= 0.8;
  const hurt = state.time - me.hitAt < 4 && me.heart < 12;
  return hurt ? 1 : Math.max(seen, felt) * me.fearfulness;
}

/** Where a killer probably is now: the last known direction, at the distance the heart gives. */
function estimate(actor, me, threat) {
  if (threat.age < 0.5 || me.heart === Infinity) return threat;
  const share = me.heart / (distance(actor, threat) || 1);
  return { x: actor.x + (threat.x - actor.x) * share, z: actor.z + (threat.z - actor.z) * share };
}

// ---------------------------------------------------------------- claims and failures

function claimants(state, me, key) {
  const claims = me.shared.claims[key];
  return claims ? Object.keys(claims).filter(id => id !== me.id && claims[id] > state.time) : [];
}

const isTaken = (state, me, key) => claimants(state, me, key).length > 0;

function claim(state, me) {
  (me.shared.claims[me.job.key] ??= {})[me.id] = state.time + THINK * 5;
}

function drop(me) {
  if (me.job) delete me.shared.claims[me.job.key]?.[me.id];
  me.job = null;
}

/** Leaves something alone for a while, so a bot never argues with a door. */
function giveUp(state, me, seconds) {
  if (me.job) me.avoid[me.job.key] = state.time + seconds;
  drop(me);
  me.thinkAt = Math.min(me.thinkAt, state.time + 0.1);
}

const isAvoided = (state, me, key) => me.avoid[key] > state.time;

// ---------------------------------------------------------------- everyday jobs

const walkTo = (me, p) => me.field[cellFor(me.atlas, p)];
const fromHome = (me, p) => me.homeField[cellFor(me.atlas, p)];

function riskAt(me, p) {
  if (!me.threats.length) return 0;
  const cell = cellFor(me.atlas, p);
  return Math.max(0, ...me.threats.map(t => 34 - 2 * fieldFrom(me.atlas, t.cell)[cell]));
}

function partJobs(state, actor, me) {
  const [worth, far] = isInfo(actor) ? [54, 0.35] : [42, 0.6];
  return Object.entries(me.shared.parts).map(([id, { x, z }]) => {
    const key = 'part:' + id;
    if (isTaken(state, me, key)) return null;
    const score = worth - far * walkTo(me, { x, z }) - riskAt(me, { x, z });
    return { act: 'use', kind: 'part', key, x, z, score };
  });
}

function soloJob(state, actor, me, task) {
  const key = 'task:' + task.id;
  const busy = task.helpers.some(id => id !== me.id);
  if (busy || isTaken(state, me, key)) return null;
  const astray = isInfo(actor) ? 0 : 0.3 * Math.max(0, fromHome(me, task) - 24);
  const keen = (actor.cls === 'scavenger' ? 45 : 39) - (actor.money > 300 ? 10 : 0);
  const score = keen - astray - 0.45 * walkTo(me, task) - riskAt(me, task);
  return { act: 'use', kind: 'task', key, x: task.x, z: task.z, score };
}

function isNearestFree(state, actor, me, p) {
  const field = fieldFrom(me.atlas, cellFor(me.atlas, p));
  const mine = field[me.here];
  return livingSurvivors(state).every(s => {
    if (s === actor || !s.isBot || s.zone !== 'mansion' || !me.shared.team[s.id]?.free) return true;
    const theirs = field[cellFor(me.atlas, s)];
    return theirs > mine || (theirs === mine && s.id > actor.id);
  });
}

// Remembers a person's call for a moment, so one slip of the finger doesn't send the helper away.
function isCalling(state, me, task, holding) {
  const { calls } = me.shared;
  if (holding.some(id => !getActor(state, id).isBot)) calls[task.id] = state.time + 5;
  return calls[task.id] > state.time;
}

// Two-person jobs: answer a teammate who is already holding, a person first of all.
function duoJob(state, actor, me, task) {
  const key = 'task:' + task.id;
  const holding = task.helpers.filter(id => id !== me.id);
  const coming = claimants(state, me, key);
  if (new Set([...holding, ...coming]).size > 1) return null;
  const d = walkTo(me, task), risk = riskAt(me, task);
  const job = { act: 'use', kind: 'task', key, duo: task.id, x: task.x, z: task.z };
  const called = isCalling(state, me, task, holding);
  if (coming.length) return { ...job, score: 54 - 0.3 * d - risk };
  if (called || holding.length) {
    if (me.job?.key !== key && !isNearestFree(state, actor, me, task)) return null;
    return { ...job, urgent: called, score: (called ? 84 : 56) - 0.25 * d - 0.5 * risk };
  }
  const partner = livingSurvivors(state).some(s => s !== actor && me.shared.team[s.id]?.free &&
    walkFrom(me.atlas, task, s) < 34);
  const broke = actor.money < salt.price ? 6 : 0;
  return partner ? { ...job, score: 42 + broke - 0.45 * d - risk } : null;
}

function taskJobs(state, actor, me) {
  return state.tasks.filter(t => t.active)
    .map(t => (t.kind === 'duo' ? duoJob : soloJob)(state, actor, me, t));
}

function bookJob(state, actor, me) {
  const { book } = state;
  if (!book.available || me.danger > 0 || isTaken(state, me, 'book')) return null;
  const urgent = state.relic.where !== 'home' || livingSurvivors(state).length < 4 ? 14 : 0;
  const score = (isInfo(actor) ? 44 : 34) + urgent - 0.35 * walkTo(me, book) - riskAt(me, book);
  return { act: 'use', kind: 'book', key: 'book', x: book.x, z: book.z, score };
}

function mirrorCareJobs(state, actor, me) {
  const { cursed, checked } = me.shared;
  return state.mirrors.map(({ id, x, z }) => {
    const age = state.time - (checked[id] ?? me.startedAt);
    const key = (cursed[id] ? 'cleanse:' : 'check:') + id;
    if ((!cursed[id] && age < 70) || isTaken(state, me, key)) return null;
    const cost = 0.4 * walkTo(me, { x, z }) + riskAt(me, { x, z });
    if (cursed[id]) return { act: 'use', kind: 'cleanse', key, x, z, score: 48 - cost };
    return { act: 'inspect', key, x, z, score: 24 + Math.min(12, age / 20) - cost };
  });
}

function isCrowded(state, kind, spot) {
  if (kind === 'trap') return state.traps.some(t => t.armed && distance(t, spot) < 1.5);
  if (kind === 'fakeDoor') return state.fakeDoors.some(d => !d.used && distance(d, spot) < 4);
  return state.mirrors.some(m => distance(m, spot) < 5.5);
}

function openSpots(state, me, kind) {
  return me.atlas.spots[kind].filter(s =>
    !isAvoided(state, me, s.key) && !isTaken(state, me, s.key) && !isCrowded(state, kind, s));
}

// Tries it in the mind's eye first. Two standing mirrors must never make a passage.
function fits(state, actor, kind, { x, z, yaw }) {
  const pose = (kind in CONFIG.mirror ? mirrorPose : itemPose)(state, { ...actor, x, z, yaw }, kind);
  return pose.valid && !pose.links;
}

function placeJob(state, actor, me, kind) {
  if (!actor.items[kind]) return null;
  const jobs = openSpots(state, me, kind).map(({ key, rank, stands }) => {
    const { x, z, yaw } = stands.reduce((a, b) => walkTo(me, a) <= walkTo(me, b) ? a : b);
    const astray = isInfo(actor) ? 0 : 0.25 * Math.max(0, fromHome(me, { x, z }) - 20);
    const score = 52 - 0.8 * rank - 0.3 * walkTo(me, { x, z }) - astray - riskAt(me, { x, z });
    return { act: 'place', kind, key, x, z, yaw, score };
  });
  jobs.sort((a, b) => b.score - a.score);
  return jobs.slice(0, 4).find(j => fits(state, actor, kind, j));
}

function placeJobs(state, actor, me) {
  return ['standing', 'shard', 'trap', 'fakeDoor'].map(kind => placeJob(state, actor, me, kind));
}

function guardJobs(state, actor, me) {
  const pull = (isInfo(actor) ? 6 : 20) + clamp(0.4 * (me.homeField[me.here] - 20), 0, 12);
  return me.atlas.posts.map(post => {
    if (isTaken(state, me, post.key)) return null;
    const age = Math.min(60, state.time - (me.shared.visited[post.key] ?? me.startedAt - 60));
    const score = pull + age / 8 - 0.3 * walkTo(me, post) - riskAt(me, post);
    return { act: 'go', key: post.key, x: post.x, z: post.z, pause: 2.5, look: post.inside ? post.door : null, score };
  });
}

function scoutJobs(state, actor, me) {
  const lost = state.parts.some(p => !p.destroyed && !me.shared.parts[p.id]);
  if (!lost) return [];
  return me.atlas.rooms.map(({ key, x, z, dread }) => {
    if (isTaken(state, me, key)) return null;
    const age = Math.min(240, state.time - (me.shared.visited[key] ?? me.startedAt - 240));
    const score = (isInfo(actor) ? 20 : 8) + age / 16 - dread - 0.25 * walkTo(me, { x, z }) - riskAt(me, { x, z });
    return { act: 'go', key, x, z, pause: 1.2, score };
  });
}

// ---------------------------------------------------------------- the shop

function nextMirror(state, actor, me) {
  const carried = livingSurvivors(state).reduce((n, s) => n + s.items.shard + s.items.standing, 0);
  if (state.mirrors.length + carried >= MAX_PLACED.mirror) return null;
  const isNeedy = state.mirrors.length < 3 && state.time - me.matchAt > 90;
  const floor = isNeedy ? NEED_FLOOR : TEAM_FLOOR;
  const pick = MIRROR_WANTS[actor.cls].find(([kind, count]) => actor.items[kind] < count &&
    state.greatMirror.integrity - CONFIG.mirror[kind].cost >= floor && openSpots(state, me, kind).length > carried);
  return pick?.[0] ?? null;
}

function isWanted(state, actor, me, key, count) {
  const { perMatch } = CONFIG.items[key];
  if (actor.items[key] >= count || actor.bought[key] >= perMatch) return false;
  if (key === 'glue') return state.greatMirror.integrity <= 100 - CONFIG.items.glue.repair;
  if (key === 'trap' && state.traps.filter(t => t.armed).length >= MAX_PLACED.trap) return false;
  if (key === 'fakeDoor' && state.fakeDoors.filter(d => !d.used).length >= MAX_PLACED.fakeDoor) return false;
  return !me.atlas.spots[key] || openSpots(state, me, key).length > 0;
}

// The relic is on its way out, or somebody is seen working at it.
function isAlarm(state, me) {
  return state.relic.where !== 'home' || me.threats.some(t => t.age < 3 && isAtRelic(state, t));
}

/** The next thing to buy with the money in hand. Saves up rather than frittering it away. */
function nextBuy(state, actor, me) {
  if (isAlarm(state, me) && isWanted(state, actor, me, 'salt', 1) && priceFor(actor, 'salt') <= actor.money) return 'salt';
  const mirror = nextMirror(state, actor, me);
  if (mirror) return mirror;
  for (const [key, count] of WANTS[actor.cls]) {
    if (!isWanted(state, actor, me, key, count)) continue;
    const price = priceFor(actor, key);
    if (price <= actor.money) return key;
    if (actor.money > price * 0.6) return null;
  }
  return null;
}

const SHOP_VALUE = { salt: 20, medkit: 12, dagger: 16, trap: 12, fakeDoor: 10, glue: 18, shard: 8, standing: 10 };

function nearestDoorIn(me) {
  return me.atlas.posts.filter(p => p.inside).reduce((a, b) => walkTo(me, a) <= walkTo(me, b) ? a : b);
}

function shopJob(state, actor, me) {
  const key = nextBuy(state, actor, me);
  if (!key) return null;
  const { x, z } = nearestDoorIn(me);
  const hurt = key === 'medkit' && actor.hp <= 60 ? 20 : 0;
  const score = 28 + SHOP_VALUE[key] + hurt - 0.35 * walkTo(me, { x, z }) - riskAt(me, { x, z });
  return { act: 'go', key: 'shop', x, z, pause: 3, score };
}

// ---------------------------------------------------------------- stuns and the relic

function stunTools(state, actor) {
  const tools = [];
  if (actor.cls === 'vigilante' && state.time >= actor.abilityReadyAt) tools.push({ key: 'shove', ...shove });
  if (actor.items.dagger > 0) tools.push({ key: 'dagger', ...dagger });
  if (actor.items.salt > 0) tools.push({ key: 'salt', ...salt });
  return tools;
}

const isArmed = (state, actor) => stunTools(state, actor).length > 0;

function canStun(state, me, id) {
  const until = me.shared.seen[id]?.stunnedUntil;
  return !until || state.time > until + CONFIG.killer.stunImmunity;
}

/** The point on the way to the altar that this bot can reach before the carrier does. */
function cutOff(state, actor, me) {
  const { relic, map } = state;
  if (distance(actor, relic) < 8 && lineOfSight(map.grid, actor.x, actor.z, relic.x, relic.z)) return relic;
  const altar = cellFor(me.atlas, map.altar), start = cellFor(me.atlas, relic);
  const toAltar = fieldFrom(me.atlas, altar);
  for (const i of route(me.atlas, start, altar)) {
    const theirs = (toAltar[start] - toAltar[i]) / (KILLER_PACE * CONFIG.relic.carrySpeed);
    if (me.field[i] / 4.6 < theirs - 0.6) return me.atlas.points[i];
  }
  return relic;
}

// The relic floats in plain sight, so everyone knows where its carrier is.
function carriedJobs(state, actor, me) {
  const { relic } = state;
  if (me.shared.seen[relic.carrierId]?.knownAt > state.time) return [];
  const { x, z } = cutOff(state, actor, me);
  const d = walkTo(me, { x, z });
  if (isArmed(state, actor)) {
    return [{ act: 'strike', key: 'carrier', target: relic.carrierId, x, z, sprint: true, score: 97 - 0.35 * d }];
  }
  const jobs = [];
  const helped = livingSurvivors(state).some(s => s !== actor && me.shared.team[s.id]?.armed);
  if (helped) jobs.push({ act: 'go', key: 'escort', x, z, sprint: true, pause: 1, score: 72 - 0.6 * d });
  return [...jobs, armJob(state, actor, me)];
}

// Unarmed with money in hand: run in, buy salt, and be of use.
function armJob(state, actor, me) {
  if (isArmed(state, actor) || nextBuy(state, actor, me) !== 'salt') return null;
  const { x, z } = nearestDoorIn(me);
  return { act: 'go', key: 'arm', x, z, sprint: true, pause: 2, score: 86 - 0.6 * walkTo(me, { x, z }) };
}

function droppedJob(state, actor, me) {
  const { x, z } = state.relic;
  if (claimants(state, me, 'relic').length > 1) return null;
  const guarded = me.threats.some(t => distance(t, state.relic) < 5) && !isArmed(state, actor);
  const score = 99 - 0.4 * walkTo(me, { x, z }) - (guarded ? 25 : 0);
  return { act: 'use', kind: 'return', key: 'relic', x, z, sprint: true, urgent: true, score };
}

function relicJobs(state, actor, me) {
  const { where } = state.relic;
  if (where === 'carried') return carriedJobs(state, actor, me);
  if (where === 'dropped') return [droppedJob(state, actor, me)];
  return isAlarm(state, me) ? [armJob(state, actor, me)] : [];
}

function isAtRelic(state, p) {
  return state.relic.where === 'home' && distance(p, state.map.relicHome) < 4;
}

function strikeJob(state, actor, me, threat) {
  const { id, x, z, age, walk, guessed } = threat;
  if ((age > 3 && !guessed) || !canStun(state, me, id)) return null;
  const job = { act: 'strike', key: 'strike:' + id, target: id, x, z };
  const isSure = age < 1 || me.heart < 5.5;
  if (isSure && walk < 9 && distance(actor, estimate(actor, me, threat)) < 5.5) return { ...job, score: 100 };
  if (isAtRelic(state, threat)) {
    return { ...job, sprint: true, score: (isInfo(actor) ? 88 : 96) - 0.5 * walk };
  }
  return actor.cls === 'vigilante' && walk < 10 ? { ...job, score: 93 - walk } : null;
}

function strikeJobs(state, actor, me) {
  if (!isArmed(state, actor) || me.panicUntil > state.time) return [];
  return me.threats.map(t => strikeJob(state, actor, me, t));
}

// ---------------------------------------------------------------- running away

// The base slows killers down, so ground inside it counts for more than its length.
function killerField(state, me, cell) {
  const { atlas } = me;
  const field = fieldFrom(atlas, cell);
  const drag = 1 / baseSpeedFactor(state) - 1;
  const own = atlas.depth[cell];
  return i => field[i] + drag * (own && atlas.depth[i] ? field[i] : Math.min(field[i], own + atlas.depth[i]));
}

function dangersFor(state, me) {
  const dangers = me.threats.map(t => ({ p: t, lead: t.guessed ? 1 : 1 + Math.min(6, t.age * 2), reach: killerField(state, me, t.cell) }));
  if (dangers.length || !me.hunch) return dangers;
  return [{ p: me.hunch, lead: 1, reach: killerField(state, me, cellFor(me.atlas, me.hunch)) }];
}

/** Cells this bot can get to before any killer it knows of, or suspects. */
function escapeCells(me, dangers, pace) {
  // With one right on top of you, straight away from it must still count as a way out.
  const leads = dangers.map(d => Math.min(d.lead, d.reach(me.here) - 1));
  const allowed = (i, cost) => cost < 60 && dangers.every((d, n) => cost * pace + leads[n] < d.reach(i));
  return flood(me.atlas, me.here, allowed);
}

function shelterValue(state, me, i, cost, dangers, friends) {
  const { atlas } = me;
  let value = -0.4 * cost - (atlas.deadEnd[i] ? 6 : 0) + (i === me.refuge ? 3 : 0);
  for (const d of dangers) value += Math.min(d.reach(i), 28);
  if (atlas.inBase[i]) value += (dangers.length ? IN_BASE : 20) * (0.4 + state.greatMirror.integrity / 100);
  // Company is a comfort until you are the one being followed. Then it is leading it to them.
  if (friends.some(f => distance(atlas.points[i], f) < 7)) value += me.danger > 0.65 && dangers.length ? -4 : 4;
  return value;
}

/** The best places, judged again by whether a killer could look straight at them. */
function bestShelter(state, me, cost, dangers, friends) {
  const { atlas } = me;
  const places = atlas.floors.filter(i => cost[i] !== FAR)
    .map(i => ({ i, value: shelterValue(state, me, i, cost[i], dangers, friends) }));
  places.sort((a, b) => b.value - a.value);
  let best = places[0] ?? { i: me.here, value: 0 };
  for (const place of dangers.length ? places.slice(0, 24) : []) {
    const { x, z } = atlas.points[place.i];
    if (dangers.every(d => !lineOfSight(atlas.map.grid, d.p.x, d.p.z, x, z))) place.value += 6;
    if (place.value > best.value) best = place;
  }
  return best.i;
}

/** With the heart pounding and no idea where from, anywhere is better than here. */
function bolts(me, dangers) {
  return !dangers.length && me.heart < 10 && !(me.atlas.inBase[me.here] && me.heart > 5);
}

function awayFromHere(me, cost) {
  return cost.map((c, i) => c < 12 && i !== me.refuge ? FAR : c);
}

/** Picks somewhere to run that the killer can't reach first, and the next stretch of the way. */
function planEscape(state, actor, me) {
  const dangers = dangersFor(state, me);
  let { cost, parent } = escapeCells(me, dangers, actor.stamina > 1 ? 1 : 1.5);
  if (cost.every(c => c === FAR || c === 0)) ({ cost, parent } = escapeCells(me, dangers, 0.7));
  const choice = bolts(me, dangers) ? awayFromHere(me, cost) : cost;
  const best = bestShelter(state, me, choice, dangers, companions(state, actor, me));
  const { waypoint } = me;
  const stillGood = best === me.refuge && waypoint !== null && cost[waypoint] > 3 && cost[waypoint] !== FAR;
  me.refuge = best;
  if (!stillGood) {
    me.waypoint = best;
    while (cost[me.waypoint] > 10) me.waypoint = parent[me.waypoint];
  }
  return me.atlas.points[me.waypoint];
}

// Breath is short and running is loud, so it is saved for when one is close. The base slows them.
function mustRun(state, me) {
  const gap = Math.min(me.threats[0]?.walk ?? Infinity, me.heart);
  return state.time - me.hitAt < 2 || gap < (me.atlas.inBase[me.here] ? RUN_BASE : RUN_OUT);
}

function fleeJob(state, actor, me) {
  if (me.danger <= 0.35 && state.time > me.waryUntil) return null;
  const score = me.danger > 0.65 ? 90 : 44 + me.danger * 30;
  return { act: 'flee', key: 'flee', ...planEscape(state, actor, me), sprint: mustRun(state, me), score };
}

// ---------------------------------------------------------------- choosing

// Waits by a door, but not one with a killer breathing behind it.
function waitJob(state, me) {
  const posts = me.atlas.posts.filter(p => p.inside);
  if (me.heart < 9 && state.time > me.shiftAt) {
    me.shift++;
    me.shiftAt = state.time + 4;
  }
  const { x, z, door } = posts[(me.index + me.shift) % posts.length];
  return { act: 'go', key: 'ready', x, z, pause: Infinity, look: door, score: 1 };
}

function strollJob(state, me) {
  me.stroll ??= me.atlas.points[state.rng.pick(me.atlas.floors)];
  return { act: 'go', key: 'stroll', ...me.stroll, pause: 0.5, score: me.strollUntil > state.time ? 89 : 2 };
}

function options(state, actor, me) {
  if (state.phase === 'placement') return [waitJob(state, me)];
  return [
    fleeJob(state, actor, me), ...strikeJobs(state, actor, me), ...relicJobs(state, actor, me),
    ...taskJobs(state, actor, me), ...partJobs(state, actor, me), bookJob(state, actor, me),
    ...mirrorCareJobs(state, actor, me), ...placeJobs(state, actor, me), shopJob(state, actor, me),
    ...guardJobs(state, actor, me), ...scoutJobs(state, actor, me), strollJob(state, me),
  ].filter(o => o && !isAvoided(state, me, o.key));
}

// "Just one more second." Getting the relic home is worth a blow, nothing else is.
function isAlmostDone(actor, me, job) {
  if (!actor.channel || me.job?.key !== job.key) return false;
  const left = actor.channel.duration - actor.channel.progress;
  return left < me.greed && (me.danger < 0.75 || job.kind === 'return');
}

// Taste differs from bot to bot and job to job, so they don't all have the same idea.
function appeal(state, actor, me, job) {
  const isCurrent = me.job?.key === job.key;
  const finish = isAlmostDone(actor, me, job) ? 90 : 0;
  if (job.score > 65 || job.act === 'flee') return job.score + (isCurrent ? 4 : 0) + finish;
  const score = job.score + (me.taste[job.key] ??= state.rng.range(-4, 4)) - 40 * me.danger;
  return isCurrent ? score + (actor.channel ? 15 : 7) + finish : score;
}

function choose(state, actor, me) {
  let best = null, most = -Infinity;
  for (const job of options(state, actor, me)) {
    const score = appeal(state, actor, me, job);
    if (score > most) [best, most] = [job, score];
  }
  if (best.key === me.job?.key) {
    Object.assign(me.job, best);
  } else {
    drop(me);
    if (best.key !== 'stroll') me.stroll = null;
    me.job = { ...best, startedAt: state.time, patience: 14 + walkTo(me, best) / 2 };
    if (best.act === 'strike') aimAnew(state, me);
  }
  claim(state, me);
}

function aimAnew(state, me) {
  me.aimError = state.rng.range(-0.22, 0.22);
  me.strikeAt = state.time + me.reaction;
}

const using = item => ({ select: item, action: true });

/** Things done without walking anywhere: one keypress, at the speed of a hand. */
function press(state, actor, me) {
  if (state.time < me.handsAt || me.job.act === 'strike') return null;
  const isMatch = state.phase === 'match';
  if (isMatch && actor.items.medkit > 0 && actor.hp <= actor.maxHp - 40 && me.heart > 6) return using('medkit');
  if (isMatch && wantsAbility(state, actor, me)) return { ability: true };
  if (!me.atlas.inBase[me.here]) return null;
  if (isMatch && actor.items.glue > 0 && isWanted(state, actor, me, 'glue', Infinity)) return using('glue');
  const key = nextBuy(state, actor, me);
  return key && canBuy(state, actor, key).ok ? { buy: key } : null;
}

function threatensBase(state, me, threat) {
  const { baseDoors, map } = me.atlas;
  if (inBase(map, threat.x, threat.z)) return isAtRelic(state, threat);
  return state.relic.where !== 'carried' && baseDoors.some(d => distance(d, threat) < 7);
}

// A loud heart in the base, with nobody in the Great Mirror, means one is just outside.
function isAtTheDoor(state, me) {
  return me.atlas.inBase[me.here] && me.heart < 9 && !me.threats.some(t => inBase(state.map, t.x, t.z));
}

function wantsAbility(state, actor, me) {
  if (state.time < actor.abilityReadyAt) return false;
  const { shared } = me;
  switch (actor.cls) {
    case 'seer':
      return state.time - Math.max(shared.lastSeenAt, me.matchAt) > 14;
    case 'scavenger':
      return me.danger < 0.3 && me.job.act !== 'use' && !Object.keys(shared.parts).length &&
        state.parts.some(p => !p.destroyed);
    case 'warden':
      return state.time >= state.baseSealedUntil &&
        (me.threats.some(t => t.age < 1.5 && threatensBase(state, me, t)) || isAtTheDoor(state, me));
    default:
      return false; // a shove needs aiming, so it belongs to striking
  }
}

function reportIn(state, actor, me) {
  const free = me.danger < 0.35 && !me.job.urgent && me.job.score < 70;
  me.shared.team[me.id] = { free, armed: isArmed(state, actor) };
}

// The last resort against freezing: whatever it was, drop it and walk somewhere else.
function watchStill(state, actor, me) {
  const { still, job } = me;
  if (!still || distance(still, actor) > 1 || me.settled || actor.channel) {
    me.still = { x: actor.x, z: actor.z, at: state.time };
  } else if (state.time - still.at > 6) {
    me.still = null;
    me.nav.clear();
    me.strollUntil = state.time + 3;
    giveUp(state, me, 25);
  }
  if (!job || job.act === 'flee' || job.pause === Infinity || actor.channel) return;
  if (state.time - job.startedAt > job.patience) giveUp(state, me, 20);
}

function think(state, actor, me) {
  me.thinkAt = state.time + THINK + 0.02 * me.index;
  if (state.phase === 'match') me.matchAt ??= state.time;
  me.here = cellFor(me.atlas, actor);
  if (me.crumbs[0] !== me.here) me.crumbs = [me.here, ...me.crumbs.slice(0, 11)];
  look(state, actor, me);
  judge(state, actor, me);
  watchStill(state, actor, me);
  choose(state, actor, me);
  reportIn(state, actor, me);
  me.press = press(state, actor, me);
  if (me.press) me.handsAt = state.time + state.rng.range(0.4, 0.9);
}

// ---------------------------------------------------------------- doing

/** Keeps some breath back unless it is life or death. */
function sprints(actor, me) {
  const reserve = me.danger > 0.85 ? 0 : 1.2;
  me.running = !!me.job?.sprint && actor.stamina > (me.running ? reserve : reserve + 1);
  return me.running;
}

function walk(state, actor, me, target, dt, options) {
  const { moveX, moveZ, yaw } = me.nav.walk(state, actor, target, dt, options);
  return { moveX, moveZ, yaw, sprint: sprints(actor, me) };
}

const isFacing = (actor, yaw, p, error = 0.4) => Math.abs(angleDiff(angleTo(actor, p), yaw)) < error;

function isWithin(state, actor, p, reach) {
  return distance(actor, p) <= reach && lineOfSight(state.map.grid, actor.x, actor.z, p.x, p.z);
}

function doUse(state, actor, me, dt) {
  const { job } = me;
  if (!isWithin(state, actor, job, job.settled ? CONFIG.survivor.interactReach - 0.2 : WORK_REACH)) {
    job.settled = false;
    return walk(state, actor, me, job, dt, { within: 0.4 });
  }
  if (!job.settled) Object.assign(job, { settled: true, workedAt: state.time });
  const yaw = turnTowards(actor, angleTo(actor, job), dt);
  if (!isFacing(actor, yaw, job)) return { yaw };
  if (actor.channel?.kind === job.kind) keepAtIt(state, me);
  else if (state.time - job.workedAt > 1.2) giveUp(state, me, 12);
  return { yaw, interact: true };
}

// Waiting for a second pair of hands has its limits.
function keepAtIt(state, me) {
  const { job } = me;
  me.settled = true;
  job.workedAt = state.time;
  if (!job.duo) return;
  const alone = !(state.tasks.find(t => t.id === job.duo)?.helpers.length > 1);
  if (!alone) job.aloneAt = null;
  else job.aloneAt ??= state.time;
  const limit = isTaken(state, me, job.key) ? 17 : 7;
  if (alone && state.time - job.aloneAt > limit) giveUp(state, me, 25);
}

function doPlace(state, actor, me, dt) {
  const { job } = me;
  if (distance(actor, job) > 0.25) return walk(state, actor, me, job, dt, { within: 0.2 });
  const yaw = turnTowards(actor, job.yaw, dt);
  if (Math.abs(angleDiff(yaw, job.yaw)) > 0.02) return { yaw };
  if (job.pressed || !fits(state, actor, job.kind, { x: actor.x, z: actor.z, yaw })) {
    giveUp(state, me, 40);
    return { yaw };
  }
  job.pressed = true;
  return { yaw, ...using(job.kind) };
}

function doInspect(state, actor, me, dt) {
  const { job } = me;
  if (!isWithin(state, actor, job, WORK_REACH)) return walk(state, actor, me, job, dt, { within: 0.4 });
  if (isFacing(actor, actor.yaw, job)) {
    tryMirrors(state, actor, me);
    giveUp(state, me, 30);
  }
  return { yaw: turnTowards(actor, angleTo(actor, job), dt) };
}

function doGo(state, actor, me, dt) {
  const { job } = me;
  if (distance(actor, job) > (job.arrivedAt ? 1.5 : 0.7)) return walk(state, actor, me, job, dt);
  me.settled = true;
  job.arrivedAt ??= state.time;
  if (state.time - job.arrivedAt > job.pause) {
    me.shared.visited[job.key] = state.time;
    giveUp(state, me, job.key === 'shop' ? 4 : 15);
  }
  // Stand and look about: at the door, or round the room.
  const sweep = Math.sin(state.time * 0.9 + me.index);
  const wanted = job.look ? angleTo(actor, job.look) + sweep * 0.7 : actor.yaw + sweep;
  return { yaw: turnTowards(actor, wanted, dt, 1.5) };
}

function targetOf(state, actor, me) {
  const { target } = me.job;
  if (state.relic.carrierId === target) return state.relic;
  const threat = me.threats.find(t => t.id === target);
  return threat ? estimate(actor, me, threat) : null;
}

function strikeWith(state, me, tool) {
  aimAnew(state, me);
  me.strikeAt = state.time + 0.9;
  me.job.startedAt = state.time;
  hurry(state, me);
  return tool.key === 'shove' ? { ability: true } : using(tool.key);
}

function aimAndStrike(state, actor, me, aim, tool, dt) {
  me.settled = true;
  const wanted = angleTo(actor, aim) + me.aimError;
  const yaw = turnTowards(actor, wanted, dt);
  const isReady = state.time >= me.strikeAt && canStun(state, me, me.job.target) &&
    Math.abs(angleDiff(wanted, yaw)) < tool.cone * Math.PI / 720;
  return isReady ? { yaw, ...strikeWith(state, me, tool) } : { yaw };
}

function doStrike(state, actor, me, dt) {
  const { job } = me;
  const aim = targetOf(state, actor, me);
  if (!aim) return walk(state, actor, me, job, dt);
  const d = distance(actor, aim);
  if (!isWithin(state, actor, aim, 8)) return walk(state, actor, me, job, dt);
  const tool = stunTools(state, actor).find(t => d < t.range * 0.93);
  if (tool) return aimAndStrike(state, actor, me, aim, tool, dt);
  // Go to one that is busy with the relic. Let any other come, and be facing it when it does.
  if (aim === state.relic || isAtRelic(state, aim) || d > 5.5) {
    return walk(state, actor, me, aim, dt, { within: 1.2, lookAt: aim });
  }
  me.settled = true;
  return { yaw: turnTowards(actor, angleTo(actor, aim), dt) };
}

function doFlee(state, actor, me, dt) {
  const { job } = me;
  if (distance(actor, job) > 0.7) return walk(state, actor, me, job, dt);
  me.settled = true;
  // In shelter, watch the way they'd come.
  const from = me.threats[0] ?? me.hunch;
  const wanted = from ? angleTo(actor, from) : actor.yaw + Math.sin(state.time * 0.9 + me.index);
  return { yaw: turnTowards(actor, wanted, dt, from ? 4 : 1.5) };
}

const DOING = { use: doUse, place: doPlace, inspect: doInspect, go: doGo, strike: doStrike, flee: doFlee };

// ---------------------------------------------------------------- the brain

const minds = new WeakMap();

/** What a bot is up to, for tools and tests, or null if it isn't a survivor bot.
 * `waiting` is true while it stands still on purpose.
 * @param {Actor} actor */
export function intentOf(actor) {
  const me = minds.get(actor);
  return me ? { job: me.job?.key ?? null, waiting: me.settled, danger: me.danger } : null;
}

function createMind(state, actor, shared) {
  const { rng } = state;
  const atlas = atlasFor(state.map);
  return {
    id: actor.id, index: state.actors.indexOf(actor), atlas, shared: prepareShared(shared), nav: createNav(),
    homeField: fieldFrom(atlas, atlas.home), startedAt: state.time, thinkAt: state.time + rng.range(0, 0.4),
    // Character: how quick, how fearful, how long shaken and how greedy.
    reaction: rng.range(0.25, 0.5), fearfulness: rng.range(0.85, 1.12), nerves: rng.range(2, 4.5), greed: rng.range(1, 2.6),
    job: null, press: null, avoid: {}, taste: {}, here: 0, crumbs: [], field: null,
    threats: [], heart: Infinity, trail: null, hunch: null, danger: 0,
    hitAt: -Infinity, panicUntil: 0, waryUntil: 0, strollUntil: 0, handsAt: 0, strikeAt: 0, aimError: 0,
    shift: 0, shiftAt: 0, refuge: null, waypoint: null, stroll: null, still: null, settled: false, running: false,
  };
}

// Out of the world for now, so nothing from before should steer the first thoughts on return.
function forget(state, me) {
  drop(me);
  me.nav.clear();
  me.press = me.still = me.trail = me.hunch = me.refuge = me.waypoint = null;
  me.hitAt = -Infinity;
  me.crumbs = [];
  me.threats = [];
  me.danger = me.waryUntil = 0;
  me.settled = false;
  me.shared.team[me.id] = { free: false, armed: false };
  me.thinkAt = state.time;
}

/**
 * @param {State} state @param {Actor} actor
 * @param {object} shared one plain object for every survivor bot in the match to talk through
 */
export function createSurvivorBot(state, actor, shared) {
  const me = createMind(state, actor, shared);
  minds.set(actor, me);
  return {
    /** @param {State} state @param {Actor} actor @param {number} dt */
    command(state, actor, dt) {
      listen(state, actor, me);
      if (!isActive(state, actor) || actor.zone !== 'mansion' || state.phase === 'over') {
        forget(state, me);
        return {};
      }
      if (state.time >= me.thinkAt) think(state, actor, me);
      me.settled = false;
      const command = me.job ? DOING[me.job.act](state, actor, me, dt) : {};
      if (me.press) Object.assign(command, me.press);
      me.press = null;
      return command;
    },
  };
}
