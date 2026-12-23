import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PUZZLE_TYPES, createPuzzle, applyAction, isSolved, solve, traceBeam,
} from '../js/sim/puzzles.js';

function seededRng(seed) {
  function next() {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 2 ** 32;
  }
  const int = n => Math.floor(next() * n);
  return {
    next, int,
    range: (a, b) => a + (b - a) * next(),
    chance: p => next() < p,
    pick: array => array[int(array.length)],
    shuffle(array) {
      const copy = [...array];
      for (let i = copy.length - 1; i > 0; i--) {
        const j = int(i + 1);
        [copy[i], copy[j]] = [copy[j], copy[i]];
      }
      return copy;
    },
  };
}

test('puzzle types, default level and deterministic generation', () => {
  assert.deepEqual(PUZZLE_TYPES, ['candles', 'beam', 'statues', 'runes']);
  for (const type of PUZZLE_TYPES) {
    const first = createPuzzle(type, seededRng(37));
    assert.deepEqual(first, createPuzzle(type, seededRng(37), 0));
    assert.notDeepEqual(first, createPuzzle(type, seededRng(93)));
  }
});

function unchanged(puzzle, actions, expected = 'invalid') {
  const before = JSON.stringify(puzzle);
  for (const action of actions) {
    assert.equal(applyAction(puzzle, action), expected);
    assert.equal(JSON.stringify(puzzle), before);
  }
}

function playSolution(puzzle, actions) {
  assert.ok(actions.length > 0);
  for (const [i, action] of actions.entries()) {
    const last = i === actions.length - 1;
    assert.equal(applyAction(puzzle, action), last ? 'solved' : 'ok');
    assert.equal(isSolved(puzzle), last);
    assert.equal(puzzle.solved, last);
  }
  assert.deepEqual(solve(puzzle), []);
  unchanged(puzzle, actions);
}

// Enumerate every subset independently. Presses commute and a second press cancels.
function minimumPresses(size) {
  const best = new Map();
  const count = size * size;
  const masks = Array.from({ length: count }, (_, i) => {
    let mask = 0;
    for (let j = 0; j < count; j++) {
      const dx = Math.abs(i % size - j % size);
      const dy = Math.abs(Math.floor(i / size) - Math.floor(j / size));
      if (dx + dy <= 1) mask |= 1 << j;
    }
    return mask;
  });
  for (let presses = 0; presses < 1 << count; presses++) {
    let dark = 0;
    let moves = 0;
    for (let i = 0; i < count; i++) {
      if (presses & (1 << i)) {
        dark ^= masks[i];
        moves++;
      }
    }
    best.set(dark, Math.min(best.get(dark) ?? Infinity, moves));
  }
  return best;
}

const distances = { 3: minimumPresses(3), 4: minimumPresses(4) };

test('the candle solver is minimal on every reachable board, including intermediate states', () => {
  for (const size of [3, 4]) {
    for (const [dark, moves] of distances[size]) {
      const lit = Array.from({ length: size * size }, (_, i) => !(dark & (1 << i)));
      const puzzle = { type: 'candles', solved: dark === 0, data: { size, lit } };
      const actions = solve(puzzle);
      assert.equal(actions.length, moves);
      for (const action of actions) applyAction(puzzle, action);
      assert.ok(isSolved(puzzle) && lit.every(Boolean));
    }
  }
});

function checkCandles(puzzle, actions) {
  const { size, lit } = puzzle.data;
  assert.equal(size, puzzle.level === 0 ? 3 : 4);
  assert.equal(lit.length, size * size);
  assert.ok(lit.every(value => typeof value === 'boolean'));
  const dark = lit.reduce((mask, on, i) => on ? mask : mask | (1 << i), 0);
  assert.equal(actions.length, distances[size].get(dark));
  assert.ok(actions.length >= [3, 5, 6][puzzle.level]);
  unchanged(puzzle, [{ cell: lit.length }, { cell: '1' }, { cell: 0.5 }, { choose: 0 }]);
  playSolution(puzzle, actions);
  assert.ok(lit.every(Boolean));
}

const heading = { n: [0, -1], e: [1, 0], s: [0, 1], w: [-1, 0] };

// Explore both reflections even on a return visit. This lower bound allows
// more paths than a fixed mirror arrangement, so it catches accidental shortcuts.
function checkRoutes({ cols, rows, cells, source, target }, level) {
  const visited = new Set();
  let hits = 0;
  function walk(x, y, dx, dy, turns, flips) {
    while (x >= 0 && x < cols && y >= 0 && y < rows) {
      if (x === target.col && y === target.row) {
        assert.ok(turns >= 3 + 2 * level);
        assert.ok(flips >= 2 + level);
        hits++;
        return;
      }
      const i = y * cols + x;
      const cell = cells[i];
      if (cell?.kind === 'block') return;
      if (cell) {
        const key = [i, dx, dy].join(',');
        if (visited.has(key)) return;
        visited.add(key);
        walk(x - dy, y - dx, -dy, -dx, turns + 1, flips + cell.turn);
        walk(x + dy, y + dx, dy, dx, turns + 1, flips + 1 - cell.turn);
        visited.delete(key);
        return;
      }
      x += dx;
      y += dy;
    }
  }
  walk(source.col, source.row, ...heading[source.dir], 0, 0);
  assert.ok(hits > 0);
}

function checkBeam(puzzle, actions) {
  const { cols, rows, cells, source, target } = puzzle.data;
  assert.equal(cols, 6 + puzzle.level);
  assert.equal(rows, 5 + puzzle.level);
  assert.equal(cells.length, rows * cols);
  const [dx, dy] = heading[source.dir];
  assert.ok(source.col - dx < 0 || source.col - dx >= cols ||
    source.row - dy < 0 || source.row - dy >= rows);
  assert.equal(cells[source.row * cols + source.col], null);
  assert.equal(cells[target.row * cols + target.col], null);
  const mirrors = cells.filter(c => c?.kind === 'mirror');
  assert.ok(mirrors.every(c => c.turn === 0 || c.turn === 1));
  assert.ok(cells.filter(c => c?.kind === 'block').length >= 2);
  assert.equal(traceBeam(puzzle.data).hit, false);
  checkRoutes(puzzle.data, puzzle.level);
  unchanged(puzzle, [
    { cell: cells.indexOf(null) }, { cell: cells.findIndex(c => c?.kind === 'block') },
    { cell: cells.length }, { cell: String(actions[0].cell) }, { swap: [0, 1] },
  ]);
  playSolution(puzzle, actions);
  const { hit, path } = traceBeam(puzzle.data);
  assert.equal(hit, true);
  assert.deepEqual(path[0], { col: source.col, row: source.row });
  assert.deepEqual(path.at(-1), target);
  const used = new Set(path.map(p => cells[p.row * cols + p.col]).filter(Boolean));
  assert.ok(used.size >= 3 + 2 * puzzle.level);
  assert.ok(mirrors.length - used.size >= 2);
  const reachesDecoy = [...used].some(mirror => {
    mirror.turn ^= 1;
    const detour = traceBeam(puzzle.data);
    mirror.turn ^= 1;
    return detour.path.some(({ col, row }) => {
      const cell = cells[row * cols + col];
      return cell?.kind === 'mirror' && !used.has(cell);
    });
  });
  assert.ok(reachesDecoy, 'a wrong turn should reach a decoy');
}

function statementTrue(text, honest) {
  const singleLie = /^(\w+)(?: is lying| speaks falsely|'s words are false)\.$/.exec(text) ??
    /^What (\w+) says is false\.$/.exec(text) ?? /^A lie crossed (\w+)'s lips\.$/.exec(text);
  if (singleLie) return singleLie[1] !== honest;
  const singleTruth = /^(\w+)(?: is telling the truth| speaks the truth|'s words are true)\.$/.exec(text) ??
    /^What (\w+) says is true\.$/.exec(text);
  if (singleTruth) return singleTruth[1] === honest;
  const bothLie = /^Both (\w+) and (\w+) are lying\.$/.exec(text) ??
    /^Neither (\w+) nor (\w+) speaks the truth\.$/.exec(text);
  if (bothLie) return bothLie[1] !== honest && bothLie[2] !== honest;
  const split = /^Either (\w+) or (\w+) is telling the truth\.$/.exec(text) ??
    /^Exactly one of (\w+) and (\w+) is lying\.$/.exec(text);
  assert.ok(split, text);
  return (split[1] === honest) !== (split[2] === honest);
}

function checkStatues(puzzle, actions) {
  const { statues } = puzzle.data;
  const names = statues.map(s => s.name);
  assert.equal(names.length, 3 + puzzle.level);
  assert.equal(new Set(names).size, names.length);
  let pairs = 0;
  for (const statue of statues) {
    const { name, text } = statue;
    assert.deepEqual(Object.keys(statue).sort(), ['name', 'text']);
    const subjects = names.filter(other => text.includes(other));
    assert.ok(subjects.length === 1 || subjects.length === 2);
    if (subjects.length === 2) pairs++;
    assert.ok(!text.includes(name));
    const possible = names.filter(n => statementTrue(text, n) === (n === name));
    assert.ok(possible.length >= 2 && possible.length < names.length);
  }
  assert.ok(pairs >= puzzle.level);
  assert.ok(statues.filter(s => statementTrue(s.text, s.name)).length >= 2);
  assert.equal(new Set(statues.map(s => s.text)).size, names.length);
  const consistent = names.filter(n =>
    statues.every(s => statementTrue(s.text, n) === (s.name === n)));
  assert.equal(consistent.length, 1);
  const choice = names.indexOf(consistent[0]);
  assert.deepEqual(actions, [{ choose: choice }]);
  const reversed = { ...puzzle, data: { statues: [...statues].reverse() } };
  assert.deepEqual(solve(reversed), [{ choose: names.length - 1 - choice }]);
  unchanged(puzzle, [{ choose: 0.1 }, { choose: names.length }, { choose: '0' }, { cell: 0 }]);
  for (let i = 0; i < names.length; i++) {
    if (i !== choice) unchanged(puzzle, [{ choose: i }], 'wrong');
  }
  playSolution(puzzle, actions);
}

const symbols = ['crow', 'skull', 'moon', 'key', 'serpent', 'candle', 'eye', 'thorn'];

function runeRule({ kind, a, b, text }, order) {
  assert.ok(order.includes(a));
  if (kind !== 'inside') assert.ok(a !== b && order.includes(b));
  const rules = {
    left: ['The ' + a + ' is somewhere left of the ' + b + '.', (i, j) => i < j],
    inside: ['The ' + a + ' is not at either end.', i => i > 0 && i < order.length - 1],
    beside: ['The ' + a + ' is right beside the ' + b + '.', (i, j) => Math.abs(i - j) === 1],
    apart: ['The ' + a + ' is not beside the ' + b + '.', (i, j) => Math.abs(i - j) > 1],
    gap: ['Exactly one rune separates the ' + a + ' and the ' + b + '.', (i, j) => Math.abs(i - j) === 2],
  };
  const [expected, rule] = rules[kind];
  assert.equal(text, expected);
  return positions => rule(positions[a], positions[b]);
}

function checkRunes(puzzle, actions) {
  const { order, clues } = puzzle.data;
  assert.equal(order.length, 4 + puzzle.level);
  assert.equal(new Set(order).size, order.length);
  assert.ok(order.every(s => symbols.includes(s)));
  const rules = clues.map(clue => runeRule(clue, order));
  assert.ok(new Set(clues.map(c => c.kind)).size >= 2);
  const essential = new Set();
  const winners = [];
  const positions = {};
  function tryOrders(i) {
    if (i < order.length) {
      for (const symbol of order) {
        if (positions[symbol] !== undefined) continue;
        positions[symbol] = i;
        tryOrders(i + 1);
        positions[symbol] = undefined;
      }
      return;
    }
    let missed = -1;
    for (let j = 0; j < rules.length; j++) {
      if (rules[j](positions)) continue;
      if (missed !== -1) return;
      missed = j;
    }
    if (missed === -1) winners.push([...order].sort((a, b) => positions[a] - positions[b]));
    else essential.add(missed);
  }
  tryOrders(0);
  assert.equal(winners.length, 1);
  assert.equal(essential.size, clues.length);
  assert.notDeepEqual(order, winners[0]);
  assert.ok(order.filter((s, i) => s !== winners[0][i]).length >= 3);
  assert.deepEqual(actions.at(-1), { submit: true });
  unchanged(puzzle, [
    { swap: [0, 0] }, { swap: [1] }, { swap: [1, 0, 2] }, { swap: [0, order.length] },
    { swap: [1, 0.5] }, { swap: '01' }, { swap: [0, 1], submit: true }, { submit: false },
  ]);
  unchanged(puzzle, [{ submit: true }], 'wrong');
  playSolution(puzzle, actions);
  assert.deepEqual(order, winners[0]);
}

const checks = { candles: checkCandles, beam: checkBeam, statues: checkStatues, runes: checkRunes };

for (const [type, check] of Object.entries(checks)) {
  for (const level of [0, 1, 2]) {
    test(type + ' level ' + level + ' across 1,000 seeds', () => {
      for (let seed = 0; seed < 1000; seed++) {
        try {
          const original = createPuzzle(type, seededRng(seed), level);
          const saved = JSON.stringify(original);
          const puzzle = JSON.parse(saved);
          assert.deepEqual(puzzle, original);
          assert.equal(puzzle.type, type);
          assert.equal(puzzle.level, level);
          assert.equal(puzzle.solved, false);
          assert.equal(isSolved(puzzle), false);
          assert.doesNotMatch(saved, /"(answer|solution|correct|truthful|winner)":/i);
          const actions = solve(puzzle);
          assert.deepEqual(puzzle, original);
          unchanged(puzzle, [null, {}, { cell: -1 }, { choose: -1 }, { swap: [-1, 0] }]);
          check(puzzle, actions);
        } catch (error) {
          error.message = 'seed ' + seed + ' — ' + error.message;
          throw error;
        }
      }
    });
  }
}

test('a press on the right edge toggles only its orthogonal neighbours and itself', () => {
  const puzzle = { type: 'candles', solved: false, data: { size: 3, lit: Array(9).fill(false) } };
  assert.equal(applyAction(puzzle, { cell: 5 }), 'ok');
  assert.deepEqual(puzzle.data.lit, [false, false, true, false, true, true, false, false, true]);
});

test('trace includes the source, reflections and block, and stops on exits and cycles', () => {
  const data = {
    cols: 3, rows: 3, source: { col: 0, row: 1, dir: 'e' }, target: { col: 2, row: 2 },
    cells: Array(9).fill(null),
  };
  data.cells[4] = { kind: 'mirror', turn: 0 };
  data.cells[1] = { kind: 'block' };
  assert.deepEqual(traceBeam(data), {
    hit: false, path: [{ col: 0, row: 1 }, { col: 1, row: 1 }, { col: 1, row: 0 }],
  });
  data.cells[4].turn = 1;
  assert.deepEqual(traceBeam(data).path.at(-1), { col: 1, row: 2 });
  data.cells[7] = { kind: 'mirror', turn: 1 };
  assert.equal(traceBeam(data).hit, true);
  data.source = { col: 1, row: 0, dir: 'e' };
  data.cells[0] = data.cells[5] = { kind: 'mirror', turn: 0 };
  data.cells[2] = data.cells[3] = { kind: 'mirror', turn: 1 };
  data.cells[1] = data.cells[4] = null;
  const loop = traceBeam(data);
  assert.equal(loop.hit, false);
  assert.equal(loop.path.length, 6);
});

test('solve recomputes after edits and JSON reloads, including a correct unsubmitted order', () => {
  for (const type of ['candles', 'beam', 'runes']) {
    let puzzle = createPuzzle(type, seededRng(17), 2);
    const cell = type === 'beam' ? puzzle.data.cells.findIndex(c => c?.kind === 'mirror') : 0;
    const edit = type === 'runes' ? { swap: [0, 1] } : { cell };
    assert.equal(applyAction(puzzle, edit), 'ok');
    puzzle = JSON.parse(JSON.stringify(puzzle));
    if (type === 'runes') {
      for (const swap of solve(puzzle).slice(0, -1)) assert.equal(applyAction(puzzle, swap), 'ok');
      assert.equal(isSolved(puzzle), false);
      assert.deepEqual(solve(puzzle), [{ submit: true }]);
    }
    playSolution(puzzle, solve(puzzle));
  }
});
