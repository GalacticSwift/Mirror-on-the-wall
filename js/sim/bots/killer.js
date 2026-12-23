// The killer bots. A few times a second each brain looks, listens and picks the most
// pressing goal. Every step it walks that goal out through ordinary commands.
import { CONFIG } from '../../config.js';
import {
  angleDiff, angleTo, cellAt, cellCentre, distance, forward, isWalkable, lineOfSight, isOpen,
  moveCircle, raycast,
} from '../geometry.js';
import { currentInteraction } from '../interact.js';
import { handlingFactor, isDisguised, partPose, speedFactor } from '../killers.js';
import { inBase, inLair, roomAt } from '../map.js';
import { baseSpeedFactor, liftDuration } from '../mirrors.js';
import { findPath } from '../path.js';
import { canSee, hears } from '../senses.js';
import { getActor, isRooted, isStunned, isWeakened, killers } from '../state.js';
import { createNav, moveFor, turnTowards } from './nav.js';

/** @typedef {import('../state.js').State} State */
/** @typedef {import('../state.js').Actor} Actor */
/** @typedef {import('../world.js').Command} Command */
/** @typedef {{x: number, z: number}} Point */
/** @typedef {Point & {key: string, vx: number, vz: number, at: number, seen: boolean, guess: Point|null}} Lead */
/** @typedef {{key: string, kind: string, score: number}} Goal */

const THINK = 0.2; // seconds between decisions
const REACTION = [0.25, 0.5]; // seconds before a new survivor registers
const SWING = [0.03, 0.18]; // seconds between deciding to strike and striking
const EAGER = [0.85, 1.2]; // share of the true reach they judge a swing at, so some fall short
const FRESH = 0.5; // a lead younger than this is as good as in view
const TRAIL = 5; // seconds spent heading for where someone was last known
const FORGET = 14; // seconds after which a lead is dropped
const LONG_CHASE = 25; // seconds without a hit before trying something else
const GIVE_UP = 10; // seconds a failed goal is left alone
const PATIENCE = 1; // seconds of holding interact without progress before giving up
const STAND = 1.5; // how close to stand to something being used
const NEAR_GLASS = 10; // mirrors and the ends of passages are noticed this close
const WEAK_LIFT = 8; // a lift this short is worth trying with survivors about
const DOOR_CURIOSITY = 0.5;

// Leanings are handed out in this order, best thief first.
const THIEVES = ['doppelganger', 'phantom', 'banshee', 'butcher'];

// ---- Setting up ----------------------------------------------------------------------

function leanings(state) {
  const bots = killers(state).filter(k => k.isBot);
  const rank = k => THIEVES.indexOf(k.cls);
  const thief = bots.length > 1 ? bots.reduce((a, b) => (rank(b) < rank(a) ? b : a)) : null;
  return Object.fromEntries(bots.map(k => [k.id, k === thief ? 'thief' : 'hunter']));
}

/** Places worth looking in on. All of them are on the map every player can study. */
function makePosts({ map }) {
  return [...map.taskSpots, ...map.lecterns, ...map.doors]
    .filter(p => !inLair(map, p.x, p.z) && !inBase(map, p.x, p.z))
    .map(({ id, x, z }) => ({ id, x, z, lookedAt: 0, heat: 0, heatAt: 0 }));
}

function prepare(state, shared) {
  if (shared.known) return;
  Object.assign(shared, {
    leanings: leanings(state), posts: makePosts(state),
    known: {}, targets: {}, mirrors: {}, partRooms: [], ways: {}, baseCheckedAt: -Infinity, leadAt: state.time,
  });
}

/**
 * @param {State} state @param {Actor} actor
 * @param {object} shared what the killer bots have told each other
 * @returns {{command(state: State, actor: Actor, dt: number): Command}}
 */
export function createKillerBot(state, actor, shared) {
  prepare(state, shared);
  const b = {
    state, me: actor, dt: CONFIG.step, shared, nav: createNav(),
    mate: killers(state).find(k => k.id !== actor.id),
    thinkAt: state.time + (killers(state).indexOf(actor) * THINK) / 2,
    goal: null, bans: {}, noticed: {}, doors: {},
    via: null, routeAt: 0, hold: null, look: null, search: null, post: null, way: null, dash: null, maze: null,
    chaseAt: state.time, dashAt: 0, sealedUntil: 0, ambushAt: 0, watch: null,
    speakAt: state.time + state.rng.range(4, 12), swingAt: null, eager: 0.95, press: false,
    last: { x: actor.x, z: actor.z, zone: actor.zone }, anchor: null, plan: null,
  };
  return {
    command(now, me, dt) {
      Object.assign(b, { state: now, me, dt, mate: killers(now).find(k => k.id !== me.id) });
      return command(b);
    },
  };
}

// ---- One step ------------------------------------------------------------------------

function command(b) {
  const { state, me } = b;
  b.press = false;
  listen(b);
  noticeJump(b);
  if (state.phase === 'over' || isStunned(state, me)) {
    b.nav.clear();
    b.anchor = b.hold = b.swingAt = null;
    return {};
  }
  if (state.time >= b.thinkAt) think(b);
  const cmd = reflexes(b, act(b) ?? {});
  delete cmd.arrived;
  checkProgress(b, cmd);
  return cmd;
}

function act(b) {
  const { state, me, goal } = b;
  if (state.phase === 'placement') return placeParts(b);
  if (me.zone !== 'mansion') return escapeMaze(b);
  b.maze = null;
  if (me.carryingRelic) return deliver(b);
  if (b.dash) return aimDash(b);
  return goal ? RUN[goal.kind](b, goal) : {};
}

function reflexes(b, cmd) {
  const { state, me } = b;
  if (state.phase !== 'match' || me.carryingRelic) return cmd;
  if (!cmd.interact && swings(b, cmd.yaw ?? me.yaw)) cmd.action = true;
  if (b.press) cmd.ability = true;
  if (wantsToSpeak(b)) {
    cmd.speak = true;
    b.speakAt = state.time + state.rng.range(9, 24);
  }
  return cmd;
}

// Commits to a swing a moment before it lands, so a quick survivor can still slip out of it.
function swings(b, yaw) {
  const { state } = b;
  if (b.swingAt === null) {
    if (canStrike(b, yaw)) b.swingAt = state.time + state.rng.range(...SWING);
    return false;
  }
  if (state.time < b.swingAt) return false;
  b.swingAt = null;
  b.eager = state.rng.range(...EAGER);
  return true;
}

function canStrike(b, yaw) {
  const { state, me, shared } = b;
  if (state.time < me.attackReadyAt) return false;
  const { attackRange, attackCone } = CONFIG.killer;
  return Object.values(shared.known).some(lead => {
    if (!lead.seen || state.time - lead.at > THINK + b.dt || distance(me, lead) > attackRange * b.eager) return false;
    if (Math.abs(angleDiff(angleTo(me, lead), yaw)) > (attackCone * Math.PI) / 360 * 0.85) return false;
    return canSee(state, me, getActor(state, lead.key));
  });
}

function wantsToSpeak(b) {
  const { state, me, shared } = b;
  if (state.time < b.speakAt || state.time < me.speakReadyAt || isDisguised(state, me)) return false;
  return Object.values(shared.known).some(lead =>
    state.time - lead.at < 8 && distance(me, lead) < CONFIG.killer.speakRange * 0.8);
}

// Walking into something for seconds on end means the goal is not working out.
function checkProgress(b, cmd) {
  const { state, me } = b;
  const walking = cmd.moveX || cmd.moveZ;
  if (!walking || isRooted(state, me) || !b.anchor || distance(b.anchor, me) > 0.8) {
    b.anchor = { x: me.x, z: me.z, at: state.time };
  } else if (state.time - b.anchor.at > 3) {
    b.anchor = null;
    fail(b);
  }
}

/** Drops the current goal for a while, so that the next decision is a different one. */
function fail(b) {
  const { state, goal } = b;
  if (goal) b.bans[goal.key] = state.time + (goal.kind === 'patrol' ? 0 : GIVE_UP);
  if (b.post) b.post.lookedAt = state.time;
  b.nav.clear();
  setGoal(b, null);
  b.thinkAt = state.time;
  return {};
}

function banned(b, key) {
  return b.bans[key] > b.state.time;
}

// ---- What the bot knows ----------------------------------------------------------------

function listen(b) {
  const { state, me, shared } = b;
  for (const e of state.events) {
    if (e.type === 'partAttacked' && e.ownerId === me.id) raiseAlarm(b, e);
    else if (e.type === 'down') delete shared.known[e.targetId];
    else if (e.type === 'hit' && e.actorId === me.id) b.chaseAt = state.time;
  }
}

function raiseAlarm(b, { partId, x, z }) {
  const key = 'alarm:' + partId;
  if (b.state.time - (b.shared.known[key]?.at ?? -Infinity) < 3) return;
  remember(b, key, { x, z, vx: 0, vz: 0 }, false);
  b.thinkAt = Math.min(b.thinkAt, b.state.time + b.state.rng.range(...REACTION));
}

// Passages, dashes and mazes leave every plan pointing the wrong way.
function noticeJump(b) {
  const { me, last } = b;
  if (last.zone !== me.zone || distance(last, me) > 1.5) {
    b.nav.clear();
    b.via = b.hold = b.way = b.dash = b.anchor = b.look = null;
    b.thinkAt = b.state.time;
  }
  b.last = { x: me.x, z: me.z, zone: me.zone };
}

function think(b) {
  const { state, me } = b;
  b.thinkAt = state.time + THINK;
  perceive(b);
  if (me.zone !== 'mansion') return;
  lookAround(b);
  if (state.phase !== 'match' || me.carryingRelic) return;
  decide(b);
  if (state.time >= me.abilityReadyAt && !isWeakened(state) && !isRooted(state, me) && !b.dash) {
    b.press = ABILITY[me.cls](b);
  }
}

function sense(b, survivor, noises) {
  const { state, me } = b;
  const revealed = state.reveals.some(r => r.actorId === survivor.id && r.until > state.time);
  if ((revealed && survivor.zone === me.zone) || canSee(state, me, survivor)) return { ...pick(survivor), seen: true };
  const noise = noises.find(n => n.actorId === survivor.id);
  return noise ? { x: noise.x, z: noise.z, vx: 0, vz: 0, seen: false } : null;
}

function pick({ x, z, vx, vz }) {
  return { x, z, vx, vz };
}

function perceive(b) {
  const { state, me } = b;
  const noises = hears(state, me);
  for (const survivor of state.actors) {
    if (survivor.side === 'survivor') register(b, survivor.id, sense(b, survivor, noises));
  }
}

// It takes a moment for a new face to register, by which time the bot may have looked away.
function register(b, id, found) {
  const { state, noticed, shared } = b;
  const { time, rng } = state;
  if (found) {
    noticed[id] ??= { from: time + rng.range(...REACTION), known: false };
    Object.assign(noticed[id], { last: time, glimpse: found });
  }
  const notice = noticed[id];
  if (!notice) return;
  if (time < notice.from) {
    b.thinkAt = Math.min(b.thinkAt, notice.from);
    return;
  }
  const { glimpse } = notice;
  if (found || !notice.known) {
    const better = !glimpse.seen && time - shared.known[id]?.at < FRESH;
    if (!better) remember(b, id, glimpse, glimpse.seen);
    notice.known = true;
  } else if (time - notice.last > 1.5) {
    delete noticed[id];
  }
}

function remember(b, key, { x, z, vx, vz }, seen) {
  const { state, shared } = b;
  shared.known[key] = { key, x, z, vx, vz, at: state.time, seen, guess: null };
  shared.leadAt = state.time;
  if (!seen) return;
  for (const lead of Object.values(shared.known)) {
    if (lead.key.startsWith('alarm:') && distance(lead, { x, z }) < 6) delete shared.known[lead.key];
  }
  const post = nearest(shared.posts, { x, z });
  if (distance(post, { x, z }) < 8) {
    post.heat = heat(state, post) + 0.05;
    post.heatAt = state.time;
  }
}

function heat(state, post) {
  return Math.min(1, post.heat * Math.exp((post.heatAt - state.time) / 90));
}

function nearest(points, to) {
  return points.reduce((a, p) => (distance(p, to) < distance(a, to) ? p : a));
}

// Notes the rooms, mirrors, wall doors and seal that are close enough to take in.
function lookAround(b) {
  const { state, me, shared } = b;
  const { grid } = state.map;
  const inView = (p, range) => distance(me, p) < range && lineOfSight(grid, me.x, me.z, p.x, p.z);
  for (const post of shared.posts) if (inView(post, 7)) post.lookedAt = state.time;
  for (const m of state.mirrors) if (!shared.mirrors[m.id] && inView(m, NEAR_GLASS)) shared.mirrors[m.id] = true;
  for (const door of state.fakeDoors) {
    if (door.id in b.doors || !inView(inFront(door, 0.5), 6)) continue;
    b.doors[door.id] = state.rng.chance(DOOR_CURIOSITY);
  }
  if (state.time < state.baseSealedUntil && !inBase(state.map, me.x, me.z) &&
      state.map.doors.some(d => distance(me, d) < 3 && besideBase(state.map, d))) b.sealedUntil = state.time + 6;
}

function besideBase(map, { x, z }) {
  const { cell } = CONFIG;
  return inBase(map, x + cell, z) || inBase(map, x - cell, z) || inBase(map, x, z + cell) || inBase(map, x, z - cell);
}

function inFront({ x, z, yaw }, metres) {
  const dir = forward(yaw);
  return { x: x + dir.x * metres, z: z + dir.z * metres };
}

// ---- Choosing a goal ---------------------------------------------------------------------

function decide(b) {
  const { state, goal } = b;
  let best = null;
  for (const idea of IDEAS) {
    const next = idea(b);
    if (!next) continue;
    if (next.key === goal?.key) next.score += commitment(b);
    if (!best || next.score > best.score) best = next;
  }
  if (best.key !== goal?.key) setGoal(b, best);
  else Object.assign(goal, best);
  if (b.goal.kind === 'hunt' && state.time - b.chaseAt > LONG_CHASE) fail(b);
}

function setGoal(b, goal) {
  b.chaseAt = b.state.time;
  b.goal = goal;
  b.via = b.hold = b.look = b.search = b.post = b.way = b.watch = b.dash = null;
  b.shared.targets[b.me.id] = goal?.kind === 'hunt' ? goal.lead : null;
}

// Nearly finished work is worth finishing.
function commitment({ me }) {
  if (!me.channel) return 6;
  const { progress, duration } = me.channel;
  return duration - progress < 1 ? 45 : 12 + 20 * (progress / duration);
}

function speedOf({ state, me }) {
  return CONFIG.killers[me.cls].speed * speedFactor(state, me);
}

function isThief(b) {
  return b.shared.leanings[b.me.id] === 'thief';
}

/** True when the base is sealed and this bot has found that out at the door. */
function shutOut(b, point) {
  const { map, time } = b.state;
  return time < b.sealedUntil && inBase(map, point.x, point.z) && !inBase(map, b.me.x, b.me.z);
}

function huntIdea(b) {
  const { state, shared } = b;
  let best = null;
  for (const lead of Object.values(shared.known)) {
    const key = 'hunt:' + lead.key;
    if (state.time - lead.at > FORGET) delete shared.known[lead.key];
    else if (!banned(b, key) && !shutOut(b, lead)) {
      const score = leadScore(b, lead);
      if (score > (best?.score ?? 0)) best = { key, kind: 'hunt', lead: lead.key, score };
    }
  }
  return best;
}

function leadScore(b, lead) {
  const { state, me, mate, shared } = b;
  const { map } = state;
  const away = distance(me, lead);
  const age = state.time - lead.at;
  const alarm = lead.key.startsWith('alarm:');
  const mateNearer = mate.isBot && mate.zone === 'mansion' && distance(mate, lead) < away;
  let score;
  if (alarm) {
    // Destroying a part takes a few seconds, so only the near killer can matter.
    const travel = (away * 1.3) / speedOf(b);
    score = travel < CONFIG.part.destroy + 2 && age < TRAIL ? 82 : 30;
    if (mateNearer) score -= 35;
  } else if (isThief(b)) {
    score = age < 1 ? 78 - away * 1.5 : age < TRAIL ? 48 - away : 26 - away * 0.5;
  } else {
    score = (age < 1 ? 85 : age < TRAIL ? 65 : 42) - away * 0.5;
  }
  if (lead.seen && age < FRESH && away < 3) return score + 25;
  // At full strength the Great Mirror makes a chase through the base hopeless.
  if (inBase(map, lead.x, lead.z)) score -= (1 - baseSpeedFactor(state)) * 80;
  if (shared.targets[mate.id] === lead.key && Object.keys(shared.known).length > 1) score -= 30;
  return score;
}

/** Nobody seen or heard in or near the base lately. */
function baseLooksEmpty({ state, shared }) {
  return !Object.values(shared.known).some(lead => state.time - lead.at < 12 &&
    (inBase(state.map, lead.x, lead.z) || distance(lead, state.map.relicHome) < 14));
}

function mateIsAway({ state, mate }) {
  return !mate.carryingRelic && !inBase(state.map, mate.x, mate.z);
}

function relicIdea(b) {
  const { state, me, mate } = b;
  const { relic, map } = state;
  if (relic.where === 'carried' || shutOut(b, relic) || banned(b, 'lift')) return null;
  const goal = { key: 'lift', kind: 'lift' };
  const away = distance(me, relic);
  const mateNearer = mate.zone === 'mansion' && !isStunned(state, mate) && distance(mate, relic) < away;
  if (relic.where === 'dropped') return { ...goal, score: (mateNearer ? 45 : 90) - away * 0.3 };

  const solo = !mate.isBot;
  if (solo ? !mateIsAway(b) : !isThief(b) && mateNearer) return null;
  const weak = liftDuration(state) / handlingFactor(state, me) <= WEAK_LIFT;
  const empty = baseLooksEmpty(b);
  if (weak && (empty || !solo)) return { ...goal, score: 68 - away * 0.1 };
  const checked = state.time - b.shared.baseCheckedAt < 10;
  if (empty && (isThief(b) || solo) && (checked || inBase(map, me.x, me.z))) return { ...goal, score: 47 };
  return null;
}

function sabotageIdea(b) {
  const { state, me, shared } = b;
  const { greatMirror, map } = state;
  const away = distance(me, greatMirror);
  const wait = greatMirror.sabotageReadyAt[me.id] - state.time;
  if (isWeakened(state) || !greatMirror.integrity || wait > away / speedOf(b)) return null;
  if (banned(b, 'sabotage') || shutOut(b, greatMirror)) return null;
  // A hunter only drifts to the base once the trail has been cold for a while.
  let score = 55;
  if (!isThief(b)) score = inBase(map, me.x, me.z) ? 50 : Math.min(45, (state.time - shared.leadAt) * 0.6);
  return { key: 'sabotage', kind: 'sabotage', score };
}

function curseIdea(b) {
  const { state, me, shared } = b;
  if (isWeakened(state)) return null;
  let best = null;
  for (const m of state.mirrors) {
    if (m.cursed || !shared.mirrors[m.id] || banned(b, 'curse:' + m.id) || shutOut(b, m)) continue;
    // Stepping through takes priority at the glass, so a ready passage cannot be cursed.
    if (state.time >= me.passageReadyAt && state.passages.some(p => p.a === m.id || p.b === m.id)) continue;
    const away = distance(me, m);
    const score = isThief(b) ? (away < 8 ? 60 : 34) - away * 0.4 : 30 - away * 2;
    if (score > (best?.score ?? 0)) best = { key: 'curse:' + m.id, kind: 'curse', id: m.id, score };
  }
  return best;
}

function doorIdea(b) {
  const { state, me } = b;
  for (const door of state.fakeDoors) {
    const key = 'door:' + door.id;
    if (!b.doors[door.id] || door.used || distance(me, door) > 10 || banned(b, key)) continue;
    // Whoever vanished near an odd door surely went through it.
    const bait = Object.values(b.shared.known).some(l => state.time - l.at > 1 && distance(l, door) < 6);
    return { key, kind: 'door', id: door.id, score: bait ? 72 : 62 };
  }
  return null;
}

function escortIdea(b) {
  const { mate, me } = b;
  if (!mate.carryingRelic || mate.zone !== me.zone) return null;
  return { key: 'escort', kind: 'escort', score: 40 };
}

function patrolIdea() {
  return { key: 'patrol', kind: 'patrol', score: 12 };
}

const IDEAS = [huntIdea, relicIdea, sabotageIdea, curseIdea, doorIdea, escortIdea, patrolIdea];

// ---- Carrying a goal out -------------------------------------------------------------------

const RUN = {
  hunt,
  lift,
  sabotage,
  curse,
  door: tryDoor,
  escort: b => travel(b, b.mate, { within: 4 }),
  patrol,
};

function at({ x, z }) {
  return { x, z };
}

function walk(b, target, options) {
  const c = b.nav.walk(b.state, b.me, target, b.dt, options);
  return c.arrived || b.nav.reachable ? c : fail(b);
}

/** Straight at a point, with the eyes on it or on something else. */
function steer({ me, dt }, target, lookAt = target) {
  const yaw = turnTowards(me, angleTo(me, lookAt), dt);
  return { ...moveFor(yaw, target.x - me.x, target.z - me.z), yaw };
}

function clearWalk({ state, me }, to) {
  const end = moveCircle(state.map.grid, me.x, me.z, to.x - me.x, to.z - me.z, CONFIG.killer.radius);
  return distance(end, to) < 0.2;
}

/** Walks to a target, stepping through a passage on the way when that saves time. */
function travel(b, target, options) {
  const { state, me } = b;
  if (!b.via && !me.carryingRelic && state.time >= b.routeAt && distance(me, target) > 10) {
    b.routeAt = state.time + 3;
    b.via = shortcut(b, target);
  }
  if (b.via) {
    const c = use(b, b.via);
    if (c) return c;
    b.via = null;
    b.routeAt = state.time + GIVE_UP;
  }
  return walk(b, target, options);
}

/**
 * The base has several doors, and coming through the same one every time invites a trap. Picks
 * one for this trip, preferring the short way and not the partner's. Null once through it.
 */
function throughBaseDoor(b, target, whim) {
  const { state, me, mate, shared } = b;
  const { map, rng } = state;
  if (!b.way) {
    if (distance(me, target) < 15) return null;
    const cost = d => pathLength(map.grid, me, d) + pathLength(map.grid, d, target) +
      rng.range(0, whim) + (shared.ways[mate.id] === d.id ? whim / 2 : 0);
    const doors = map.doors.filter(d => besideBase(map, d)).map(d => ({ door: d, cost: cost(d) }));
    if (!doors.length) return null;
    b.way = { ...doors.reduce((a, d) => (d.cost < a.cost ? d : a)), done: false };
    shared.ways[me.id] = b.way.door.id;
  }
  if (b.way.done) return null;
  const c = travel(b, b.way.door, { within: 1.2 });
  if (!c.arrived) return c;
  b.way.done = true;
  return null;
}

function pathLength(grid, from, to) {
  const path = findPath(grid, from, to, { radius: CONFIG.killer.radius });
  if (!path) return Infinity;
  let length = 0, last = from;
  for (const p of path) {
    length += distance(last, p);
    last = p;
  }
  return length;
}

function shortcut(b, target) {
  const { state, me, shared } = b;
  if (!state.passages.length || state.time < me.passageReadyAt || isWeakened(state)) return null;
  const { grid } = state.map;
  const mirror = id => state.mirrors.find(m => m.id === id);
  const toll = CONFIG.passage.enterTime * speedOf(b) + 3; // metres it must save to be worth it
  let best = null, limit = pathLength(grid, me, target) - toll;
  for (const { a, b: z } of state.passages) {
    if (!shared.mirrors[a] && !shared.mirrors[z]) continue;
    for (const [from, to] of [[mirror(a), mirror(z)], [mirror(z), mirror(a)]]) {
      if (distance(me, from) + distance(to, target) >= limit) continue;
      const length = pathLength(grid, me, from) + pathLength(grid, to, target);
      if (length < limit) {
        limit = length;
        best = { kind: 'passage', id: from.id, ...at(from) };
      }
    }
  }
  return best;
}

/**
 * Walks up to something, faces it and holds interact while the prompt is the right one.
 * Returns null when it cannot be done.
 */
function use(b, thing) {
  const { state, me, dt } = b;
  const key = thing.kind + thing.id;
  if (b.hold?.key !== key) b.hold = { key, stand: null, checkAt: 0, ok: false, until: null, bar: null };
  const { hold } = b;
  const c = walk(b, hold.stand ?? thing, { within: hold.stand ? 0.4 : STAND });
  if (!c.arrived) {
    hold.until = null;
    return c;
  }
  const wanted = angleTo(me, thing);
  const yaw = turnTowards(me, wanted, dt);
  if (Math.abs(angleDiff(wanted, yaw)) > 0.6) return { yaw };
  if (state.time >= hold.checkAt) checkPrompt(b, thing);
  hold.until ??= state.time + PATIENCE;
  watchBar(b);
  if (state.time > hold.until) {
    b.hold = null;
    return null;
  }
  return hold.ok ? { yaw, interact: true } : { yaw };
}

// A bar that has stopped filling means it is time to try something else.
function watchBar({ state, me, hold }) {
  const { channel } = me;
  if (!channel || (channel.id === hold.bar?.id && channel.progress <= hold.bar.progress)) return;
  hold.bar = { id: channel.id, progress: channel.progress };
  hold.until = state.time + PATIENCE;
}

function checkPrompt(b, thing) {
  const { state, me, hold } = b;
  hold.checkAt = state.time + THINK;
  const prompt = currentInteraction(state, me);
  const right = prompt?.kind === thing.kind && (!thing.id || prompt.id === thing.id);
  // A nearer mirror may ask for a curse first. That is worth doing anyway.
  const ok = !!prompt && !prompt.blocked && (right || (thing.kind === 'sabotage' && prompt.kind === 'curse'));
  hold.ok = ok;
  if (prompt && !right && !ok && !hold.stand) {
    hold.stand = standClear(state.map.grid, thing, prompt);
    hold.until = null;
  }
}

/** A spot from which `thing` can be reached and the prompt that hides it cannot. */
function standClear(grid, thing, other) {
  const spots = [];
  for (let i = 0; i < 12; i++) {
    const spot = inFront({ ...at(thing), yaw: (i * Math.PI) / 6 }, 1.8);
    if (isOpen(grid, spot.x, spot.z, CONFIG.killer.radius)) spots.push(spot);
  }
  return spots.length ? spots.reduce((a, s) => (distance(s, other) > distance(a, other) ? s : a)) : null;
}

/** Looks to both sides. Null once done. */
function glance(b) {
  const { state, me, dt } = b;
  b.look ??= { yaw: me.yaw, from: state.time };
  const t = state.time - b.look.from;
  if (t > 1.1) {
    b.look = null;
    return null;
  }
  return { yaw: turnTowards(me, b.look.yaw + (t < 0.4 ? 1.4 : -1.4), dt) };
}

// ---- Hunting -------------------------------------------------------------------------------

function hunt(b, goal) {
  const { state, me, shared } = b;
  const lead = shared.known[goal.lead];
  if (!lead) {
    b.thinkAt = state.time;
    return {};
  }
  // Close in, a player tracks their target continuously rather than in glimpses.
  if (lead.seen && state.time - lead.at < FRESH && distance(me, lead) < 6) {
    const target = getActor(state, lead.key);
    if (canSee(state, me, target)) Object.assign(lead, pick(target), { at: state.time, guess: null });
  }
  if (state.time - lead.at < FRESH) return pursue(b, lead);
  if (b.search?.at !== lead.at && state.time - lead.at < TRAIL) return follow(b, lead);
  return searchFor(b, lead);
}

function ahead(state, lead, seconds) {
  return moveCircle(state.map.grid, lead.x, lead.z, lead.vx * seconds, lead.vz * seconds, CONFIG.survivor.radius);
}

function pursue(b, lead) {
  const { state, me, dt } = b;
  const away = distance(me, lead);
  if (away < 1.1) return { yaw: turnTowards(me, angleTo(me, lead), dt) };
  const aim = ahead(state, lead, Math.min(0.6, (away / speedOf(b)) * 0.5));
  if (away < 9 && clearWalk(b, aim)) return steer(b, aim, lead);
  return travel(b, aim, { within: 0.8, lookAt: lead.seen && away < 12 ? lead : null });
}

function follow(b, lead) {
  lead.guess ??= ahead(b.state, lead, 1.5);
  const c = travel(b, lead.guess, { within: 0.9 });
  if (c.arrived) startSearch(b, lead);
  return c;
}

/** The doorways someone is likely to have left by, judging by which way they were going. */
function startSearch(b, lead) {
  const { state } = b;
  const from = lead.guess ??= ahead(state, lead, 1.5);
  const going = Math.hypot(lead.vx, lead.vz) > 0.5;
  const points = state.map.doors.filter(d => distance(d, from) < 14 && !shutOut(b, d)).map(d => {
    const away = distance(from, d) || 1;
    const along = going ? ((d.x - from.x) * lead.vx + (d.z - from.z) * lead.vz) / away : 0;
    return { x: d.x, z: d.z, cost: away - along * 1.5 + state.rng.range(0, 4) };
  });
  b.search = { at: lead.at, points: points.sort((p, q) => p.cost - q.cost).slice(0, 2) };
}

function searchFor(b, lead) {
  if (b.search?.at !== lead.at) startSearch(b, lead);
  const { points } = b.search;
  if (points.length) {
    const c = travel(b, points[0], { within: 1 });
    if (!c.arrived) return c;
  }
  const c = glance(b);
  if (c) return c;
  points.shift();
  if (!points.length) delete b.shared.known[lead.key];
  return {};
}

// ---- Mirrors, relic and doors ----------------------------------------------------------------

function deliver(b) {
  const { altar } = b.state.map;
  return throughBaseDoor(b, altar, 15) ?? use(b, { kind: 'deliver', ...altar }) ?? walk(b, altar);
}

function sabotage(b) {
  const great = b.state.greatMirror;
  return throughBaseDoor(b, great, 40) ?? use(b, { kind: 'sabotage', id: 'great', ...at(great) }) ?? fail(b);
}

function lift(b) {
  const { state, me, shared } = b;
  const { relic, map } = state;
  // Look over the room before turning a back on it, but not with the lift under way.
  if (!me.channel && relic.where === 'home' && state.time - shared.baseCheckedAt > 25 && inBase(map, me.x, me.z)) {
    const c = glance(b);
    if (c) return c;
    shared.baseCheckedAt = state.time;
  }
  const c = relic.where === 'home' ? throughBaseDoor(b, relic, 40) : null;
  return c ?? use(b, { kind: 'lift', ...at(relic) }) ?? fail(b);
}

function curse(b, { id }) {
  const m = b.state.mirrors.find(glass => glass.id === id);
  if (!m || m.cursed) {
    b.thinkAt = b.state.time;
    return {};
  }
  return use(b, { kind: 'curse', id, ...at(m) }) ?? fail(b);
}

function tryDoor(b, { id }) {
  const { state, me } = b;
  const door = state.fakeDoors.find(d => d.id === id);
  if (!door || door.used) {
    b.thinkAt = state.time;
    return {};
  }
  const front = inFront(door, 1.8);
  b.hold ??= { key: 'door', pushing: 0 };
  if (!b.hold.pushing) {
    const c = walk(b, front, { within: 0.4 });
    if (c.arrived) b.hold.pushing = state.time;
    return c;
  }
  if (state.time - b.hold.pushing < 1.5) return steer(b, door);
  b.doors[id] = false; // solid after all
  return fail(b);
}

// ---- Patrolling --------------------------------------------------------------------------------

function patrol(b) {
  const { state, me, shared } = b;
  b.post ??= pickPost(b);
  const c = travel(b, b.post, { within: 1.2 });
  if (!c.arrived) return c;
  b.post.lookedAt = state.time;
  b.watch ??= startWatch(b);
  if (state.time < b.watch.until) {
    const sweep = 0.5 * Math.sin(state.time * 1.3);
    return { yaw: turnTowards(me, b.watch.yaw + sweep, b.dt, 3) };
  }
  const look = glance(b);
  if (look) return look;
  if (state.map.doors.some(d => d.id === b.post.id && besideBase(state.map, d))) shared.baseCheckedAt = state.time;
  b.post = b.watch = null;
  return {};
}

function pickPost(b) {
  const { state, me, mate, shared } = b;
  const { rng, time, map } = state;
  const rate = post => {
    let score = Math.min(1, (time - post.lookedAt) / 90) + heat(state, post) * 0.6;
    score += rng.range(0, 0.35) - distance(me, post) / 70;
    if (mate.zone === 'mansion' && distance(mate, post) < 14) score -= 0.4;
    if (isThief(b)) score -= distance(post, map.relicHome) / 90;
    return { post, score };
  };
  const choices = shared.posts.map(rate).sort((p, q) => q.score - p.score).map(c => c.post);
  const shut = time < b.sealedUntil || state.phase === 'placement';
  return (shut && choices.slice(0, 12).find(post => goesRound(b, post))) || choices[0];
}

/** Whether the way to a place stays clear of the base. */
function goesRound({ state, me }, post, from = me) {
  const path = findPath(state.map.grid, from, post, { radius: CONFIG.killer.radius });
  return !!path && !path.some(p => inBase(state.map, p.x, p.z));
}

/** Now and then a hunter waits in the dark where people have been passing. */
function startWatch(b) {
  const { state, me, post } = b;
  const { rng, time, phase } = state;
  if (phase !== 'match' || isThief(b) || time < b.ambushAt || !rng.chance(0.2 + 0.6 * heat(state, post))) return { until: 0 };
  b.ambushAt = time + 25;
  let yaw = me.yaw, far = 0;
  for (let i = 0; i < 8; i++) {
    const turn = (i * Math.PI) / 4, dir = forward(turn);
    const open = raycast(state.map.grid, me.x, me.z, dir.x, dir.z, CONFIG.killer.sight)?.dist ?? CONFIG.killer.sight;
    if (open > far) [yaw, far] = [turn, open];
  }
  return { until: time + rng.range(4, 8), yaw };
}

// ---- Abilities -----------------------------------------------------------------------------------

function quarry({ goal, shared }) {
  return goal?.kind === 'hunt' ? shared.known[goal.lead] : null;
}

function inView({ state }, lead) {
  return !!lead?.seen && state.time - lead.at < FRESH;
}

const ABILITY = {
  // Through a wall that makes the way round much longer, or up behind someone running off.
  phantom(b) {
    const { state, me } = b;
    const lead = quarry(b);
    if (!lead || state.time < b.dashAt || state.time - lead.at > 2) return false;
    const away = distance(me, lead);
    if (away < 5 || away > 12) return false;
    b.dashAt = state.time + 0.6;
    const { distance: reach } = CONFIG.killers.phantom.ability;
    const running = Math.hypot(lead.vx, lead.vz) > CONFIG.survivor.walk;
    const worthIt = clearWalk(b, lead) ? running && away > reach
      : pathLength(state.map.grid, me, lead) > away + 5;
    if (worthIt) b.dash = { ...at(lead), until: state.time + 0.7 };
    return false;
  },
  butcher(b) {
    const lead = quarry(b);
    const away = lead ? distance(b.me, lead) : Infinity;
    return inView(b, lead) && away > 2.5 && away < 8 && b.state.time >= b.me.slowUntil && clearWalk(b, lead);
  },
  banshee(b) {
    const { state, me, goal, shared } = b;
    if (Object.values(shared.known).some(l => state.time - l.at < TRAIL)) return false;
    if (inLair(state.map, me.x, me.z)) return false;
    return (goal?.kind === 'hunt' || state.time - shared.leadAt > 8) && state.rng.chance(0.1);
  },
  doppelganger(b) {
    const lead = quarry(b);
    const away = lead ? distance(b.me, lead) : 0;
    return inView(b, lead) && away > 6 && away < 20 && !isDisguised(b.state, b.me);
  },
};

function aimDash(b) {
  const { state, me, dash, dt } = b;
  const wanted = angleTo(me, dash);
  const yaw = turnTowards(me, wanted, dt);
  b.press = Math.abs(angleDiff(wanted, yaw)) < 0.05;
  if (b.press || state.time > dash.until) b.dash = null;
  return { yaw };
}

// ---- The maze behind a fake door --------------------------------------------------------------------

function escapeMaze(b) {
  const { state, me } = b;
  const { grid, exit } = state.zones[me.zone];
  b.maze ??= { leaveAt: state.time + state.rng.range(10, 20), visits: {}, next: null };
  const { maze } = b;
  const seen = distance(me, exit) < 6 && lineOfSight(grid, me.x, me.z, exit.x, exit.z);
  if (seen || state.time > maze.leaveAt) return walk(b, exit, { within: 0.1 });
  if (!maze.next || distance(me, maze.next) < 0.3) maze.next = wander(b, grid);
  return steer(b, maze.next);
}

/** The least trodden way on from here. */
function wander({ state, me, maze }, grid) {
  const { cx, cz } = cellAt(grid, me.x, me.z);
  maze.visits[cz * grid.cols + cx] = (maze.visits[cz * grid.cols + cx] ?? 0) + 1;
  let best = null, least = Infinity;
  for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
    if (!isWalkable(grid, cx + dx, cz + dz)) continue;
    const worn = (maze.visits[(cz + dz) * grid.cols + cx + dx] ?? 0) + state.rng.range(0, 0.9);
    if (worn < least) [best, least] = [cellCentre(cx + dx, cz + dz), worn];
  }
  return best;
}

// ---- Placing the body parts --------------------------------------------------------------------------

function placeParts(b) {
  const { state, me, shared } = b;
  const mine = state.parts.filter(p => p.ownerId === me.id);
  const left = Object.keys(CONFIG.killers[me.cls].parts).filter(type => !mine.some(p => p.type === type));
  if (!left.length) return { ...patrol(b), ready: true };
  b.plan ??= { spots: planSpots(b), placed: mine.length, spinAt: null };
  const { plan } = b;
  if (mine.length > plan.placed) {
    plan.placed = mine.length;
    plan.spinAt = null;
    plan.spots.shift();
    shared.partRooms.push(roomAt(state.map, me.x, me.z)?.id ?? null);
  }
  const hurry = state.placementEndsAt - state.time < 0.7 * left.length;
  const c = plan.spots.length ? walk(b, plan.spots[0], { within: 0.7 }) : {};
  if (!c.arrived && plan.spots.length && !hurry) return c;
  return layPart(b, left[0], c);
}

// Turns on the spot until the part has somewhere to go, or moves on.
function layPart(b, type, c) {
  const { state, me, dt, plan } = b;
  const yaw = c.arrived || c.yaw === undefined ? me.yaw + 4 * dt : c.yaw;
  plan.spinAt ??= state.time;
  if (partPose(state, { ...me, yaw }).valid) return { yaw, place: type };
  if (c.arrived && state.time - plan.spinAt > 1.6) {
    plan.spinAt = null;
    plan.spots[0] = randomSpot(state, state.rng.pick(state.map.rooms)) ?? plan.spots[0];
  }
  return { ...c, yaw };
}

function randomSpot(state, room) {
  const { map, rng } = state;
  if (room?.id === map.baseRoomId) return null;
  const { cell } = CONFIG;
  const area = room ?? { x0: 0, z0: 0, x1: map.grid.cols * cell, z1: map.grid.rows * cell };
  for (let i = 0; i < 30; i++) {
    const { cx, cz } = cellAt(map.grid, rng.range(area.x0, area.x1), rng.range(area.z0, area.z1));
    const p = cellCentre(cx, cz);
    if (!isWalkable(map.grid, cx, cz) || inBase(map, p.x, p.z)) continue;
    if (map.doors.some(d => distance(d, p) < 2 * cell)) continue;
    const here = roomAt(map, p.x, p.z);
    if (here?.id === room?.id) return { ...p, room: here?.id ?? null };
  }
  return null;
}

/** A random walk over three far-apart spots in different rooms, or null if it came to nothing. */
function drawPlan({ state, me, shared }, spots, metres) {
  const { rng } = state;
  const trio = [];
  let from = me, left = metres;
  for (let n = 3; n; n--) {
    const spot = rng.pick(spots.filter(s => distance(from, s) < (left / n) * 1.3 &&
      trio.every(t => distance(t, s) >= 10 && (!s.room || s.room !== t.room))));
    if (!spot) return null;
    left -= distance(from, spot);
    trio.push(spot);
    from = spot;
  }
  const [p, q, r] = trio;
  const gap = Math.min(distance(p, q), distance(q, r), distance(p, r));
  const taken = trio.filter(s => s.room && shared.partRooms.includes(s.room)).length;
  return { trio, score: Math.min(gap, 25) + rng.range(0, 12) - taken * 8 };
}

/** Three spots that can be reached in one walk before the time is up. */
function planSpots(b) {
  const { state, me } = b;
  const { rng, map } = state;
  // The lair is right there, which makes it the first place survivors would look.
  const rooms = map.rooms.filter(room => room.id !== map.lairRoomId || rng.chance(0.3));
  const spots = [...rooms, ...rooms, ...Array(6).fill(null)].map(room => randomSpot(state, room)).filter(Boolean);
  const budget = Math.min(25, state.placementEndsAt - state.time - 2) * speedOf(b);
  // Killers are kept out of the base until the match starts, so no leg may lead through it.
  const leg = (from, to) => (goesRound(b, to, from) ? pathLength(map.grid, from, to) : Infinity);
  const length = ({ trio: [p, q, r] }) => leg(me, p) + leg(p, q) + leg(q, r);
  const plans = Array.from({ length: 80 }, () => drawPlan(b, spots, budget * 0.75)).filter(Boolean);
  plans.sort((p, q) => q.score - p.score);
  const best = plans.slice(0, 15).find(plan => length(plan) < budget) ?? plans.at(-1);
  return best?.trio ?? spots.slice(0, 3);
}
