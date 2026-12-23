import test from 'node:test';
import assert from 'node:assert/strict';
import { CONFIG } from '../js/config.js';
import { createBots } from '../js/sim/bots/index.js';
import { isOpen } from '../js/sim/geometry.js';
import { createMatch, step } from '../js/sim/world.js';

const dt = CONFIG.step;
const KILLERS = Object.keys(CONFIG.killers);
const PAIRS = KILLERS.flatMap((a, i) => KILLERS.slice(i + 1).map(b => [a, b]));

/** Plays a whole match and checks every step that everybody is somewhere they can stand. */
function play(options) {
  const state = createMatch({ lengthMinutes: 5, ...options });
  const bots = createBots(state);
  while (state.phase !== 'over' && state.time < 400) {
    step(state, bots.commands(state, dt), dt);
    for (const a of state.actors) {
      const { grid } = state.zones[a.zone] ?? state.map;
      assert.ok(isOpen(grid, a.x, a.z), `${a.cls} is inside a wall at ${a.x}, ${a.z} in ${a.zone}`);
    }
  }
  return state;
}

for (const killers of PAIRS) {
  test(`whole matches between bots reach an end: ${killers.join(' and ')}`, () => {
    for (const seed of [1, 2]) assert.equal(play({ seed, killers }).phase, 'over');
  });
}

test('a match with a person standing still reaches an end from either side', () => {
  assert.equal(play({ seed: 3, side: 'killer', killer: 'banshee' }).phase, 'over');
  assert.equal(play({ seed: 4, side: 'survivor', survivor: 'seer' }).phase, 'over');
});

test('the same seed plays the same match', () => {
  const ending = seed => {
    const { time, result, actors } = play({ seed, killers: ['phantom', 'butcher'] });
    return JSON.stringify([time, result, actors.map(({ x, z, hp }) => [x, z, hp])]);
  };
  assert.equal(ending(7), ending(7));
});
