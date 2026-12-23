// Plays bot-only matches without graphics and reports how they went.
// node tools/simulate.js [matches=200] [minutes=10] [seedStart=1]
import { availableParallelism } from 'node:os';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { CONFIG } from '../js/config.js';
import { distance } from '../js/sim/geometry.js';
import { isRooted, isStunned } from '../js/sim/state.js';
import { createMatch, step } from '../js/sim/world.js';
import { createBots } from '../js/sim/bots/index.js';
import { intentOf } from '../js/sim/bots/survivor.js';

const STUCK_AFTER = 20; // seconds
const STUCK_WITHIN = 1; // metres
const WARM_UP = 5; // seconds of the first match left out of the timing, while the code compiles

const COUNTED = {
  down: 'downs', revive: 'revivals', death: 'deaths', partDestroyed: 'parts destroyed', taskDone: 'tasks',
  mirrorPlaced: 'mirrors placed', stun: 'stuns', trapSprung: 'traps sprung', mazeEntered: 'mazes entered',
  passageUsed: 'passages used', bookRead: 'book reads', relicLifted: 'relic lifts', relicReturned: 'relic returns',
};
const REASONS = { time: 'time ran out', wipe: 'wiped out', relic: 'relic delivered' };

const classes = Object.keys(CONFIG.killers);
const PAIRS = classes.flatMap((a, i) => classes.slice(i + 1).map(b => [a, b]));

function isBusy(state, actor) {
  return actor.status !== 'alive' || actor.channel || isStunned(state, actor) || isRooted(state, actor) ||
    intentOf(actor)?.waiting;
}

/** Notices bots that stand still for no reason. */
function createStuckWatch() {
  const marks = {};
  return state => {
    const stuck = [];
    for (const actor of state.actors) {
      const mark = marks[actor.id];
      const { id, x, z, zone } = actor;
      if (!mark || mark.zone !== zone || distance(mark, actor) >= STUCK_WITHIN || isBusy(state, actor)) {
        marks[id] = { x, z, zone, at: state.time };
      } else if (state.time - mark.at >= STUCK_AFTER) {
        stuck.push({ seed: state.seed, id, cls: actor.cls, time: Math.round(state.time), x: +x.toFixed(1), z: +z.toFixed(1), zone });
        marks[id].at = state.time;
      }
    }
    return stuck;
  };
}

function playMatch(seed, minutes, warmUp) {
  const pair = PAIRS[seed % PAIRS.length];
  const state = createMatch({ seed, lengthMinutes: minutes, player: null, killers: pair });
  const bots = createBots(state);
  const watch = createStuckWatch();
  const counts = Object.fromEntries(Object.values(COUNTED).map(name => [name, 0]));
  const match = { seed, pair: pair.join(' + '), counts, stuck: [], slowest: 0, steps: 0, busy: 0 };
  const limit = CONFIG.match.placementPlayerKiller + minutes * 60 + 5;
  while (state.phase !== 'over' && state.time < limit) {
    const before = performance.now();
    step(state, bots.commands(state, CONFIG.step), CONFIG.step);
    const took = performance.now() - before;
    match.steps++;
    match.busy += took;
    if (!warmUp || state.time > WARM_UP) match.slowest = Math.max(match.slowest, took);
    for (const { type } of state.events) if (COUNTED[type]) counts[COUNTED[type]]++;
    if (state.phase === 'match') match.stuck.push(...watch(state));
  }
  if (state.phase !== 'over') throw new Error('the match did not finish');
  const { winner, reason } = state.result;
  return Object.assign(match, {
    winner, reason, length: minutes * 60 - state.clock, integrity: state.greatMirror.integrity,
  });
}

function playShare({ seeds, minutes }) {
  for (const [n, seed] of seeds.entries()) {
    try {
      parentPort.postMessage({ match: playMatch(seed, minutes, n === 0) });
    } catch (error) {
      parentPort.postMessage({ failure: { seed, message: error.stack ?? String(error) } });
    }
  }
}

function runWorker(seeds, minutes, onMessage) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL(import.meta.url), { workerData: { seeds, minutes } });
    worker.on('message', onMessage);
    worker.on('error', reject);
    worker.on('exit', resolve);
  });
}

async function playAll(count, minutes, seedStart) {
  const matches = [], failures = [];
  const threads = Math.min(count, availableParallelism());
  const shares = Array.from({ length: threads }, () => []);
  for (let i = 0; i < count; i++) shares[i % threads].push(seedStart + i);
  await Promise.all(shares.map(seeds => runWorker(seeds, minutes, ({ match, failure }) => {
    if (match) matches.push(match);
    else failures.push(failure);
  })));
  matches.sort((a, b) => a.seed - b.seed);
  return { matches, failures, threads };
}

const mean = (list, of) => list.reduce((sum, item) => sum + of(item), 0) / (list.length || 1);
const percent = (part, whole) => (whole ? 100 * part / whole : 0).toFixed(0).padStart(3) + '%';
const clock = seconds => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;

function reportWins(matches) {
  for (const side of ['survivors', 'killers']) {
    const won = matches.filter(m => m.winner === side);
    const why = Object.keys(REASONS).map(r => [REASONS[r], won.filter(m => m.reason === r).length]).filter(([, n]) => n);
    console.log(`${side.padEnd(9)} win ${percent(won.length, matches.length)}   ${why.map(([r, n]) => `${r} ${n}`).join(', ')}`);
  }
  console.log('\nKiller wins by pair');
  for (const pair of PAIRS.map(p => p.join(' + '))) {
    const played = matches.filter(m => m.pair === pair);
    if (!played.length) continue;
    const won = played.filter(m => m.winner === 'killers').length;
    console.log(`  ${pair.padEnd(24)} ${percent(won, played.length)} of ${played.length}`);
  }
}

function reportAverages(matches) {
  console.log(`\nAverage per match (length ${clock(mean(matches, m => m.length))})`);
  const rows = Object.values(COUNTED).map(name => [name, mean(matches, m => m.counts[name])]);
  rows.push(['Great Mirror at the end', mean(matches, m => m.integrity)]);
  for (const [name, value] of rows) console.log(`  ${name.padEnd(24)} ${value.toFixed(1).padStart(6)}`);
}

function reportStuck(matches) {
  const stuck = matches.flatMap(m => m.stuck);
  console.log(`\nStuck for ${STUCK_AFTER} s: ${stuck.length} times in ${matches.filter(m => m.stuck.length).length} matches`);
  for (const { seed, id, cls, time, x, z, zone } of stuck.slice(0, 8)) {
    console.log(`  seed ${seed}: ${id} ${cls} at ${x}, ${z} in ${zone}, ${time} s in`);
  }
}

async function main([count = '200', minutes = '10', seedStart = '1']) {
  const started = performance.now();
  const { matches, failures, threads } = await playAll(+count, +minutes, +seedStart);
  const seconds = (performance.now() - started) / 1000;
  console.log(`${matches.length} matches of ${minutes} min in ${seconds.toFixed(1)} s on ${threads} threads\n`);
  reportWins(matches);
  reportAverages(matches);
  reportStuck(matches);
  const slowest = Math.max(0, ...matches.map(m => m.slowest));
  const average = matches.reduce((n, m) => n + m.busy, 0) / matches.reduce((n, m) => n + m.steps, 0);
  console.log(`\nStep time: slowest ${slowest.toFixed(1)} ms, average ${average.toFixed(3)} ms`);
  for (const { seed, message } of failures) console.error(`\nFAILED seed ${seed}: ${message}`);
  if (failures.length || matches.length < +count) process.exitCode = 1;
}

if (isMainThread) await main(process.argv.slice(2));
else playShare(workerData);
