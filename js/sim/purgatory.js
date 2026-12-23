import { CONFIG } from '../config.js';
import { distance } from './geometry.js';
import { createPurgatoryRoom } from './pocketRoom.js';
import { PUZZLE_TYPES, applyAction, createPuzzle, solve } from './puzzles.js';
import { emit, isActive } from './state.js';

/** @typedef {import('./state.js').State} State */
/** @typedef {import('./state.js').Actor} Actor */

function drawPuzzles(rng, count, level) {
  const puzzles = [];
  while (puzzles.length < count) {
    for (const type of rng.shuffle(PUZZLE_TYPES)) {
      puzzles.push(createPuzzle(type, rng, level));
      if (puzzles.length === count) break;
    }
  }
  return puzzles;
}

function botSchedule(state, count) {
  const { rng } = state;
  const { solveMin, solveMax, slipChance, slipTime } = CONFIG.purgatory.bot;
  let at = state.time;
  return Array.from({ length: count }, () => {
    at += rng.range(solveMin, solveMax);
    if (rng.chance(slipChance)) at += slipTime;
    return at;
  });
}

function relocate(actor, zone, pose) {
  Object.assign(actor, pose, { zone, channel: null, vx: 0, vz: 0, moving: false, sprinting: false });
}

/** @param {State} state @param {Actor} survivor */
export function sendToPurgatory(state, survivor) {
  if (survivor.side !== 'survivor' || !isActive(state, survivor)) return;
  const { firstPuzzles, maxPuzzles, time } = CONFIG.purgatory;
  const visits = ++survivor.purgatoryVisits;
  const count = Math.min(firstPuzzles + visits - 1, maxPuzzles);
  const room = createPurgatoryRoom(state.rng, 'purgatory:' + survivor.id, count);
  state.zones[room.id] = room;
  relocate(survivor, room.id, room.entry);
  survivor.status = 'purgatory';
  survivor.hp = 0;
  survivor.speedBoostUntil = 0;
  survivor.purgatory = {
    deadline: state.time + time, visits,
    puzzles: drawPuzzles(state.rng, count, Math.min(visits - 1, 2)),
    botSolveAt: survivor.isBot ? botSchedule(state, count) : [],
  };
}

function puzzleEvent(state, survivor, index, type) {
  const { id, zone } = survivor;
  const { x, z } = state.zones[zone].pedestals[index];
  emit(state, { type, actorId: id, index, x, z, zone });
}

/** @param {State} state @param {Actor} survivor @param {{index: number, action: object}} command */
export function applyPuzzle(state, survivor, command) {
  const visit = survivor.purgatory;
  if (survivor.status !== 'purgatory' || !visit || state.time >= visit.deadline) return;
  const { index, action } = command ?? {};
  if (!Number.isInteger(index) || index < 0 || index >= visit.puzzles.length) return;
  const pedestal = state.zones[survivor.zone]?.pedestals?.[index];
  if (!pedestal || distance(survivor, pedestal) > CONFIG.purgatory.pedestalReach) return;
  const puzzle = visit.puzzles[index];
  const result = applyAction(puzzle, action);
  if (result === 'solved') {
    puzzleEvent(state, survivor, index, 'puzzleSolved');
  } else if (result === 'wrong') {
    visit.deadline -= CONFIG.purgatory.wrongPenalty;
    visit.puzzles[index] = createPuzzle(puzzle.type, state.rng, puzzle.level);
    puzzleEvent(state, survivor, index, 'puzzleWrong');
  }
}

function solveDue(state, survivor) {
  const { puzzles, botSolveAt } = survivor.purgatory;
  for (const [index, puzzle] of puzzles.entries()) {
    if (puzzle.solved || state.time < botSolveAt[index]) continue;
    for (const action of solve(puzzle)) applyAction(puzzle, action);
    puzzleEvent(state, survivor, index, 'puzzleSolved');
  }
}

function finishVisit(state, survivor, revived) {
  survivor.purgatory = null;
  survivor.status = revived ? 'alive' : 'dead';
  if (revived) {
    delete state.zones[survivor.zone];
    relocate(survivor, 'mansion', state.rng.pick(state.map.survivorSpawns));
    survivor.hp = CONFIG.purgatory.reviveHp;
  } else {
    survivor.vx = survivor.vz = 0;
    survivor.moving = survivor.sprinting = false;
  }
  const { id, x, z, zone } = survivor;
  emit(state, { type: revived ? 'revive' : 'death', actorId: id, x, z, zone });
}

/** @param {State} state */
export function update(state) {
  for (const survivor of state.actors) {
    if (survivor.status !== 'purgatory' || !survivor.purgatory) continue;
    const { puzzles, deadline } = survivor.purgatory;
    if (state.time >= deadline) {
      finishVisit(state, survivor, false);
      continue;
    }
    if (survivor.isBot) solveDue(state, survivor);
    if (puzzles.every(p => p.solved)) finishVisit(state, survivor, true);
  }
}
