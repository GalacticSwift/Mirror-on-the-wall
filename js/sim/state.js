import { CONFIG } from '../config.js';
import { createMansion } from './map.js';
import { createRng } from './rng.js';

/** @typedef {{side: 'survivor'|'killer', cls: string}} Player */
/** @typedef {ReturnType<typeof createState>} State */
/** @typedef {State['actors'][number]} Actor */

function killerClasses(rng, requested, player) {
  const classes = Object.keys(CONFIG.killers);
  const pair = [...new Set(requested)].filter(cls => classes.includes(cls)).slice(0, 2);
  if (player?.side === 'killer' && !pair.includes(player.cls)) {
    pair.unshift(player.cls);
    if (pair.length > 2) pair.pop();
  }
  while (pair.length < 2) pair.push(rng.pick(classes.filter(cls => !pair.includes(cls))));
  return pair;
}

function emptyInventory() {
  return Object.fromEntries(Object.keys(CONFIG.items).map(key => [key, 0]));
}

function survivorFields() {
  return {
    stamina: CONFIG.survivor.staminaMax, money: 0,
    items: emptyInventory(), bought: emptyInventory(), selected: null,
    blurUntil: 0, partHint: null, purgatory: null, purgatoryVisits: 0,
  };
}

function killerFields() {
  return {
    disguiseUntil: 0, disguiseAs: null, passageReadyAt: 0,
    carryingRelic: false, mazeReturn: null,
  };
}

function makeActor(side, cls, index, spawn, player) {
  const survivor = side === 'survivor';
  const hp = survivor ? CONFIG.survivor.hp : 1;
  const classes = survivor ? CONFIG.survivors : CONFIG.killers;
  return {
    id: (survivor ? 's' : 'k') + index, side, cls, name: classes[cls].name,
    isBot: player?.side !== side || player.cls !== cls,
    zone: 'mansion', ...spawn, vx: 0, vz: 0, moving: false, sprinting: false,
    hp, maxHp: hp, status: 'alive',
    stunUntil: 0, stunImmuneUntil: 0, rootUntil: 0,
    speedBoostUntil: 0, slowUntil: 0,
    attackReadyAt: 0, abilityReadyAt: 0, abilityUntil: 0,
    speakUntil: 0, speakReadyAt: 0,
    channel: null, stats: {},
    ...(survivor ? survivorFields() : killerFields()),
  };
}

/**
 * @param {{seed?: number|string, lengthMinutes?: number, player?: Player|null, killers?: string[]}} options
 */
export function createState({
  seed = 0, lengthMinutes = CONFIG.match.defaultMinutes, player = null, killers: requested = [],
} = {}) {
  const rng = createRng(seed);
  const map = createMansion();
  const survivors = Object.keys(CONFIG.survivors).map((cls, i) =>
    makeActor('survivor', cls, i, map.survivorSpawns[i], player));
  const hunters = killerClasses(rng, requested, player).map((cls, i) =>
    makeActor('killer', cls, i, map.killerSpawns[i], player));
  const actors = [...survivors, ...hunters];
  const matchLength = lengthMinutes * 60;
  const placementEndsAt = player?.side === 'killer'
    ? CONFIG.match.placementPlayerKiller : CONFIG.match.placementPlayerSurvivor;
  const sabotageReadyAt = Object.fromEntries(hunters.map(k => [k.id, 0]));

  return {
    seed, rng, time: 0, phase: 'placement', placementEndsAt, matchLength, clock: matchLength,
    playerId: actors.find(a => !a.isBot)?.id ?? null,
    zones: { mansion: { id: 'mansion', kind: 'mansion', grid: map.grid } },
    map, actors,
    greatMirror: { ...map.greatMirror, integrity: 100, sabotageReadyAt },
    mirrors: [], passages: [], sightings: [], reveals: [], parts: [], tasks: [],
    traps: [], fakeDoors: [],
    book: { x: 0, z: 0, lecternId: null, available: false, respawnAt: 0, weakenedUntil: 0 },
    relic: { ...map.relicHome, where: 'home', carrierId: null },
    baseSealedUntil: 0, noises: [], events: [], result: null, nextId: 1,
  };
}

/** @param {State} state @param {string} id */
export function getActor(state, id) {
  return state.actors.find(a => a.id === id);
}

export function makeId(state, prefix) {
  return prefix + state.nextId++;
}

export function emit(state, event) {
  state.events.push(event);
}

/** @param {State} state @param {Actor} actor */
export function gridOf(state, actor) {
  return state.zones[actor.zone].grid;
}

export function livingSurvivors(state) {
  return state.actors.filter(a => a.side === 'survivor' && isActive(state, a));
}

export function killers(state) {
  return state.actors.filter(a => a.side === 'killer');
}

export function isStunned(state, actor) {
  return state.time < actor.stunUntil;
}

export function isRooted(state, actor) {
  return state.time < actor.rootUntil;
}

export function isWeakened(state) {
  return state.time < state.book.weakenedUntil;
}

export function isActive(state, actor) {
  return actor.status === 'alive';
}

/** @param {State} state @param {Actor} killer */
export function dropRelic(state, killer) {
  if (state.relic.carrierId !== killer.id) return false;
  const { x, z, zone } = killer;
  killer.carryingRelic = false;
  Object.assign(state.relic, { x, z, where: 'dropped', carrierId: null });
  emit(state, { type: 'relicDropped', actorId: killer.id, x, z, zone });
  return true;
}

/** @param {State} state @param {Actor} killer @param {number} seconds @param {string} sourceId */
export function stun(state, killer, seconds, sourceId) {
  if (killer.side !== 'killer' || !isActive(state, killer)) return false;
  if (isStunned(state, killer) || state.time < killer.stunImmuneUntil) return false;
  killer.stunUntil = state.time + seconds;
  killer.stunImmuneUntil = killer.stunUntil + CONFIG.killer.stunImmunity;
  killer.channel = null;
  dropRelic(state, killer);
  const { x, z, zone } = killer;
  emit(state, { type: 'stun', actorId: sourceId, targetId: killer.id, x, z, zone });
  return true;
}
