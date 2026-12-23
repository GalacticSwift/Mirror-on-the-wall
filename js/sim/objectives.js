import { CONFIG } from '../config.js';
import { endDisguise } from './killers.js';
import { roomAt } from './map.js';
import { emit, isActive, killers, makeId } from './state.js';
import { taskSpeedFactor } from './survivors.js';

/** @typedef {import('./state.js').State} State */
/** @typedef {import('./state.js').Actor} Actor */
/** @typedef {State['tasks'][number]} Task */

const NAMES = {
  solo: [
    'Wind the grandfather clock',
    'Trim the funeral candles',
    'Turn the portraits to the wall',
    'Dust the porcelain dolls',
    'Sweep up the cold ashes',
    'Mend the black veil',
    'Set a place for the dead',
    'Burn the unsent letters',
    'Close the piano lid',
    'Nail the window shut',
  ],
  duo: [
    'Hold the seance circle',
    'Lower the coffin lid',
    'Raise the fallen chandelier',
    'Fold the winding sheet',
    'Toll the funeral bell',
    'Bar the cellar hatch',
  ],
};

// An abandoned two-person task slips back at this share of normal speed.
const DRAIN = 0.25;
// Avoid adding a whole step when repeated fractions land just short of the end.
const EPSILON = 1e-9;

function canWork(state, actor) {
  return state.phase === 'match' && actor.side === 'survivor' &&
    actor.zone === 'mansion' && isActive(state, actor);
}

// Tasks keep to different rooms, and one that comes back avoids the room it just left.
function pickSpot(state, task) {
  const { map, rng, tasks } = state;
  const roomOf = ({ x, z }) => roomAt(map, x, z)?.id;
  const rooms = tasks.filter(t => t.active || t === task).map(roomOf);
  const free = map.taskSpots.filter(s =>
    s.kind === task.kind && !tasks.some(t => t.active && t.spotId === s.id));
  const apart = free.filter(s => !rooms.includes(roomOf(s)));
  return rng.pick(apart.length ? apart : free);
}

function pickName(state, kind) {
  const unused = NAMES[kind].filter(name => state.tasks.every(t => t.name !== name));
  return state.rng.pick(unused.length ? unused : NAMES[kind]);
}

function putUp(state, task) {
  const { id: spotId, x, z } = pickSpot(state, task);
  const name = pickName(state, task.kind);
  Object.assign(task, { name, spotId, x, z, active: true, progress: 0, helpers: [], respawnAt: 0 });
}

function addTask(state, kind) {
  const task = { id: makeId(state, 'task'), kind };
  putUp(state, task);
  state.tasks.push(task);
}

function layBook(state, { id: lecternId, x, z }) {
  Object.assign(state.book, { lecternId, x, z, available: true });
}

/** @param {State} state */
export function init(state) {
  for (let i = 0; i < CONFIG.tasks.soloCount; i++) addTask(state, 'solo');
  for (let i = 0; i < CONFIG.tasks.duoCount; i++) addTask(state, 'duo');
  layBook(state, state.map.lecterns[0]);
}

function duoLabel(task, actor) {
  const partnered = task.helpers.some(id => id !== actor.id);
  return partnered ? task.name : task.name + ' (needs a second person)';
}

function taskInteraction(state, actor, task) {
  const { id, x, z } = task;
  const target = { kind: 'task', id, x, z };
  if (task.kind === 'duo') {
    return { ...target, label: duoLabel(task, actor), duration: CONFIG.tasks.duoTime, shared: true };
  }
  const duration = CONFIG.tasks.soloTime / taskSpeedFactor(state, actor);
  return { ...target, label: task.name, duration };
}

/** @param {State} state @param {Actor} actor */
export function interactions(state, actor) {
  if (!canWork(state, actor)) return [];
  const list = state.tasks.filter(t => t.active).map(t => taskInteraction(state, actor, t));
  const { available, lecternId, x, z } = state.book;
  if (available) {
    list.push({ kind: 'book', id: lecternId, x, z, label: 'Read the satanic book', duration: CONFIG.book.read });
  }
  return list;
}

function findTask(state, interaction, kind) {
  if (interaction?.kind !== 'task') return undefined;
  return state.tasks.find(t => t.id === interaction.id && t.kind === kind && t.active);
}

function finishTask(state, task, workers) {
  const pay = task.kind === 'duo' ? CONFIG.tasks.duoPay : CONFIG.tasks.soloPay;
  const helpers = workers.map(a => a.id);
  for (const actor of workers) {
    const { stats } = actor;
    actor.money += pay;
    actor.channel = null;
    stats.tasks = (stats.tasks ?? 0) + 1;
    stats.earned = (stats.earned ?? 0) + pay;
  }
  const respawnAt = state.time + CONFIG.tasks.respawn;
  Object.assign(task, { active: false, progress: 0, helpers: [], respawnAt });
  const { id: taskId, x, z } = task;
  emit(state, { type: 'taskDone', actorId: helpers[0], taskId, helpers, pay, x, z, zone: 'mansion' });
}

function readBook(state, actor) {
  const { book, time } = state;
  book.available = false;
  book.respawnAt = time + CONFIG.book.respawn;
  book.weakenedUntil = time + CONFIG.book.weaken;
  for (const killer of killers(state)) {
    killer.abilityUntil = 0;
    endDisguise(state, killer);
  }
  const { lecternId, x, z } = book;
  emit(state, { type: 'bookRead', actorId: actor.id, lecternId, x, z, zone: 'mansion' });
}

/** @param {State} state @param {Actor} actor */
export function complete(state, actor, interaction) {
  if (!canWork(state, actor)) return;
  const { available, lecternId } = state.book;
  if (interaction?.kind === 'book' && available && interaction.id === lecternId) {
    readBook(state, actor);
    return;
  }
  const task = findTask(state, interaction, 'solo');
  if (task) finishTask(state, task, [actor]);
}

function duoChannel(task, actor) {
  const { id, progress } = task;
  return { kind: 'task', id, label: duoLabel(task, actor), progress, duration: CONFIG.tasks.duoTime };
}

/**
 * Marks the actor as holding a two-person task this step. The mark sits on the channel, so
 * anything that interrupts them before update also stops them counting as a helper.
 * All progress happens in update, once everyone holding is known.
 * @param {State} state @param {Actor} actor
 */
export function hold(state, actor, interaction) {
  const task = canWork(state, actor) && findTask(state, interaction, 'duo');
  if (task) actor.channel = { ...duoChannel(task, actor), held: true };
}

function workersOn(state, task) {
  return state.actors.filter(actor => {
    const { channel } = actor;
    return channel?.kind === 'task' && channel.id === task.id && canWork(state, actor) &&
      (task.kind === 'solo' || channel.held);
  });
}

// Solo progress belongs to each survivor's own hold. The task only mirrors the one furthest along.
function followSolo(task, workers) {
  const done = workers.map(({ channel }) => channel.progress / channel.duration);
  task.progress = Math.max(0, ...done) * CONFIG.tasks.soloTime;
}

function advanceDuo(state, task, workers, dt) {
  if (workers.length > 1) {
    task.progress += dt * Math.max(...workers.map(a => taskSpeedFactor(state, a)));
  } else if (!workers.length) {
    task.progress = Math.max(0, task.progress - dt * DRAIN);
  }
  if (task.progress + EPSILON >= CONFIG.tasks.duoTime) {
    finishTask(state, task, workers);
    return;
  }
  for (const actor of workers) actor.channel = duoChannel(task, actor);
}

/** @param {State} state @param {number} dt */
export function update(state, dt) {
  const { book, map, rng, time } = state;
  for (const task of state.tasks) {
    if (!task.active) {
      if (time + EPSILON >= task.respawnAt) putUp(state, task);
      continue;
    }
    const workers = workersOn(state, task);
    task.helpers = workers.map(a => a.id);
    if (task.kind === 'solo') followSolo(task, workers);
    else advanceDuo(state, task, workers, dt);
  }
  if (!book.available && time + EPSILON >= book.respawnAt) {
    layBook(state, rng.pick(map.lecterns.filter(l => l.id !== book.lecternId)));
    const { lecternId, x, z } = book;
    emit(state, { type: 'bookReturned', lecternId, x, z, zone: 'mansion' });
  }
}
