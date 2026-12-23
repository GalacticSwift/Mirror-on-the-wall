import { CONFIG } from '../../config.js';
import { getActor } from '../state.js';
import { createKillerBot } from './killer.js';
import { createSurvivorBot } from './survivor.js';

/** @typedef {import('../state.js').State} State */
/** @typedef {import('../world.js').Command} Command */

const CREATE = { killer: createKillerBot, survivor: createSurvivorBot };

/**
 * One brain for every actor nobody is playing.
 * @param {State} state
 * @returns {{commands(state: State, dt?: number): Record<string, Command>}}
 */
export function createBots(state) {
  const shared = { killer: {}, survivor: {} };
  const brains = state.actors.filter(a => a.isBot)
    .map(a => ({ id: a.id, brain: CREATE[a.side](state, a, shared[a.side]) }));
  return {
    commands(now, dt = CONFIG.step) {
      return Object.fromEntries(brains.map(({ id, brain }) => [id, brain.command(now, getActor(now, id), dt)]));
    },
  };
}
