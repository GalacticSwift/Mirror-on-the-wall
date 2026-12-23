import test from 'node:test';
import assert from 'node:assert/strict';
import { CONFIG } from '../js/config.js';
import { createState } from '../js/sim/state.js';
import { distance, forward } from '../js/sim/geometry.js';
import { inBase } from '../js/sim/map.js';
import { PUZZLE_TYPES, solve } from '../js/sim/puzzles.js';
import { sendToPurgatory, applyPuzzle, update } from '../js/sim/purgatory.js';

const rules = CONFIG.purgatory;
const player = { side: 'survivor', cls: 'seer' };

function visit(bot = false) {
  const state = createState({ seed: 43, player: bot ? null : player });
  state.phase = 'match';
  state.time = 20;
  const survivor = state.actors[0];
  sendToPurgatory(state, survivor);
  return { state, survivor, room: state.zones[survivor.zone] };
}

test('each visit draws without replacement and caps count and difficulty independently', () => {
  const { state, survivor } = visit();
  for (let visits = 1; visits <= rules.maxPuzzles; visits++) {
    if (visits > 1) sendToPurgatory(state, survivor);
    const { zone, purgatory } = survivor;
    const { puzzles } = purgatory;
    const room = state.zones[zone];
    assert.equal(zone, 'purgatory:' + survivor.id);
    assert.equal(survivor.hp, 0);
    assert.equal(survivor.status, 'purgatory');
    assert.equal(survivor.purgatoryVisits, visits);
    assert.equal(purgatory.visits, visits);
    assert.equal(purgatory.deadline, state.time + rules.time);
    assert.equal(distance(room.entry, survivor), 0);
    assert.equal(survivor.yaw, room.entry.yaw);
    assert.equal(puzzles.length, Math.min(rules.firstPuzzles + visits - 1, rules.maxPuzzles));
    assert.equal(room.pedestals.length, puzzles.length);
    const first = puzzles.slice(0, PUZZLE_TYPES.length);
    assert.equal(new Set(first.map(p => p.type)).size, first.length);
    for (const puzzle of puzzles) {
      assert.ok(PUZZLE_TYPES.includes(puzzle.type));
      assert.equal(puzzle.level, Math.min(2, visits - 1));
      assert.equal(puzzle.solved, false);
      puzzle.solved = true;
    }
    update(state, CONFIG.step);
    assert.equal(survivor.status, 'alive');
    assert.ok(!state.zones[zone]);
  }
});

test('puzzles require a valid index, action, and proximity to the correct pedestal', () => {
  const { state, survivor, room } = visit();
  const action = solve(survivor.purgatory.puzzles[0])[0];
  const before = structuredClone(survivor.purgatory);
  for (const index of [-1, 0.5, NaN, room.pedestals.length, '0', '__proto__']) {
    applyPuzzle(state, survivor, { index, action });
  }
  assert.ok(distance(survivor, room.pedestals[0]) > rules.pedestalReach);
  applyPuzzle(state, survivor, { index: 0, action });
  Object.assign(survivor, room.pedestals[0]);
  for (const command of [null, {}, { index: 0 }, { index: 0, action: { cell: NaN } }]) {
    applyPuzzle(state, survivor, command);
  }
  assert.deepEqual(survivor.purgatory, before);
  assert.equal(state.events.length, 0);
});

test('a wrong answer charges the deadline once and regenerates only that puzzle', () => {
  const { state, survivor, room } = visit();
  const { puzzles, deadline } = survivor.purgatory;
  const index = puzzles.findIndex(p => p.type === 'runes' || p.type === 'statues');
  const old = puzzles.slice();
  const puzzle = old[index];
  const action = puzzle.type === 'runes' ? { submit: true }
    : { choose: (solve(puzzle)[0].choose + 1) % puzzle.data.statues.length };
  Object.assign(survivor, room.pedestals[index]);
  applyPuzzle(state, survivor, { index, action });
  assert.equal(survivor.purgatory.deadline, deadline - rules.wrongPenalty);
  assert.notEqual(puzzles[index], puzzle);
  assert.equal(puzzles[index].type, puzzle.type);
  assert.equal(puzzles[index].level, puzzle.level);
  assert.equal(puzzles[index].solved, false);
  for (const [i, p] of old.entries()) if (i !== index) assert.equal(puzzles[i], p);
  assert.equal(state.events[0].type, 'puzzleWrong');
  assert.equal(state.events[0].index, index);
  assert.equal(state.events[0].actorId, survivor.id);
  assert.equal(state.events[0].zone, room.id);
});

test('solving the last puzzle revives at a base spawn facing into the hall', () => {
  const { state, survivor, room } = visit();
  const { puzzles } = survivor.purgatory;
  for (const [index, puzzle] of puzzles.entries()) {
    Object.assign(survivor, room.pedestals[index]);
    const actions = solve(puzzle);
    for (const action of actions) applyPuzzle(state, survivor, { index, action });
    applyPuzzle(state, survivor, { index, action: actions[0] });
    assert.equal(puzzle.solved, true);
    update(state, CONFIG.step);
    if (index < puzzles.length - 1) assert.equal(survivor.status, 'purgatory');
  }
  assert.equal(survivor.status, 'alive');
  assert.equal(survivor.zone, 'mansion');
  assert.equal(survivor.hp, rules.reviveHp);
  assert.equal(survivor.purgatory, null);
  assert.equal(state.zones[room.id], undefined);
  assert.ok(state.map.survivorSpawns.some(p => !distance(p, survivor)));
  const dir = forward(survivor.yaw);
  const ahead = { x: survivor.x + dir.x, z: survivor.z + dir.z };
  assert.ok(inBase(state.map, ahead.x, ahead.z));
  assert.ok(distance(ahead, state.map.relicHome) < distance(survivor, state.map.relicHome));
  assert.deepEqual(state.events.filter(e => e.type === 'puzzleSolved').map(e => e.index), puzzles.map((_, i) => i));
  assert.equal(state.events.at(-1).type, 'revive');
  assert.equal(state.events.at(-1).actorId, survivor.id);
  assert.equal(state.events.at(-1).zone, survivor.zone);
});

test('the deadline is final even when the player attempts the last action at expiry', () => {
  const { state, survivor, room } = visit();
  const { puzzles, deadline } = survivor.purgatory;
  puzzles.slice(1).forEach(p => { p.solved = true; });
  Object.assign(survivor, room.pedestals[0]);
  state.time = deadline;
  for (const action of solve(puzzles[0])) applyPuzzle(state, survivor, { index: 0, action });
  update(state, CONFIG.step);
  update(state, CONFIG.step);
  assert.equal(survivor.status, 'dead');
  assert.equal(survivor.hp, 0);
  assert.deepEqual(state.events.map(e => e.type), ['death']);
  assert.equal(state.events[0].actorId, survivor.id);
  assert.equal(state.events[0].zone, room.id);
});

test('a bot still unsolved on expiry cannot catch up after the deadline', () => {
  const { state, survivor } = visit(true);
  const { botSolveAt, deadline } = survivor.purgatory;
  botSolveAt.fill(deadline - CONFIG.step);
  state.time = deadline;
  update(state, CONFIG.step);
  assert.equal(survivor.status, 'dead');
  assert.deepEqual(state.events.map(e => e.type), ['death']);
});

test('bot solve times accumulate per puzzle including slips and only due puzzles resolve', () => {
  const { state, survivor } = visit(true);
  const { botSolveAt, puzzles } = survivor.purgatory;
  const { solveMin, solveMax, slipTime } = rules.bot;
  assert.equal(botSolveAt.length, puzzles.length);
  let last = state.time;
  for (const at of botSolveAt) {
    const elapsed = at - last;
    assert.ok([0, slipTime].some(extra => elapsed >= solveMin + extra && elapsed <= solveMax + extra));
    last = at;
  }
  state.time = botSolveAt[0] - CONFIG.step;
  update(state, CONFIG.step);
  assert.ok(puzzles.every(p => !p.solved));
  state.time = botSolveAt[0];
  update(state, CONFIG.step);
  assert.ok(puzzles[0].solved && puzzles.slice(1).every(p => !p.solved));
  botSolveAt.fill(state.time);
  update(state, CONFIG.step);
  assert.equal(survivor.status, 'alive');
  assert.equal(survivor.hp, rules.reviveHp);
});
