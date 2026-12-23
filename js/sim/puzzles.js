export const PUZZLE_TYPES = ['candles', 'beam', 'statues', 'runes'];

const LEVELS = [
  { size: 3, presses: [3, 4], cols: 6, rows: 5, turns: 3, flips: 2, decoys: 3, blocks: 2 },
  { size: 4, presses: [5], cols: 7, rows: 6, turns: 5, flips: 3, decoys: 4, blocks: 3 },
  { size: 4, presses: [6, 7], cols: 8, rows: 7, turns: 7, flips: 4, decoys: 5, blocks: 4 },
];

/** @typedef {{type: string, level: number, solved: boolean, data: object}} Puzzle */
/** @typedef {{cell: number}|{choose: number}|{swap: [number, number]}|{submit: true}} Action */
/** @typedef {{int: Function, pick: Function, shuffle: Function}} Rng */

/** @param {string} type @param {Rng} rng @returns {Puzzle} */
export function createPuzzle(type, rng, level = 0) {
  const difficulty = Math.min(level, LEVELS.length - 1);
  const generators = { candles: makeCandles, beam: makeBeam, statues: makeStatues, runes: makeRunes };
  const data = generators[type](rng, difficulty);
  return { type, level, solved: false, data };
}

/** @param {Puzzle} puzzle */
export function isSolved(puzzle) {
  return puzzle.solved;
}

/** @param {Puzzle} puzzle @returns {Action[]} */
export function solve(puzzle) {
  if (puzzle.solved) return [];
  const solvers = { candles: solveCandles, beam: solveBeam, statues: solveStatues, runes: solveRunes };
  return solvers[puzzle.type](puzzle.data);
}

function validIndex(i, list) {
  return Number.isInteger(i) && i >= 0 && i < list.length;
}

function swap(order, i, j) {
  [order[i], order[j]] = [order[j], order[i]];
}

/** @param {Puzzle} puzzle @param {Action} action @returns {'invalid'|'ok'|'wrong'|'solved'} */
export function applyAction(puzzle, action) {
  if (puzzle.solved || !action || typeof action !== 'object' || Array.isArray(action)) return 'invalid';
  if (Object.keys(action).length !== 1) return 'invalid';
  const { data } = puzzle;
  const { cell, choose } = action;
  switch (puzzle.type) {
    case 'candles':
      if (!validIndex(cell, data.lit)) return 'invalid';
      for (const i of neighbours(data.size, cell)) data.lit[i] = !data.lit[i];
      if (!data.lit.every(Boolean)) return 'ok';
      break;
    case 'beam':
      if (!validIndex(cell, data.cells) || data.cells[cell]?.kind !== 'mirror') return 'invalid';
      data.cells[cell].turn ^= 1;
      if (!traceBeam(data).hit) return 'ok';
      break;
    case 'statues':
      if (!validIndex(choose, data.statues)) return 'invalid';
      if (solveStatues(data)[0].choose !== choose) return 'wrong';
      break;
    case 'runes':
      if (action.submit === true) {
        if (!matchesClues(data.order, data.clues)) return 'wrong';
        break;
      }
      if (!Array.isArray(action.swap) || action.swap.length !== 2) return 'invalid';
      const [i, j] = action.swap;
      if (!validIndex(i, data.order) || !validIndex(j, data.order) || i === j) return 'invalid';
      swap(data.order, i, j);
      return 'ok';
    default:
      return 'invalid';
  }
  puzzle.solved = true;
  return 'solved';
}

function neighbours(size, cell) {
  const cells = [cell];
  if (cell % size > 0) cells.push(cell - 1);
  if (cell % size < size - 1) cells.push(cell + 1);
  if (cell >= size) cells.push(cell - size);
  if (cell + size < size * size) cells.push(cell + size);
  return cells;
}

const candleTables = new Map();

// Scramble outwards from all lit (zero dark bits). Breadth-first layers
// give exact distances for all 512 reachable 3x3 and 4096 reachable 4x4 boards.
function candleTable(size) {
  if (candleTables.has(size)) return candleTables.get(size);
  const masks = Array.from({ length: size * size }, (_, cell) =>
    neighbours(size, cell).reduce((mask, i) => mask | (1 << i), 0));
  const layers = [[0]];
  const distance = new Map([[0, 0]]);
  for (let depth = 0; depth < layers.length; depth++) {
    for (const board of layers[depth]) {
      for (const mask of masks) {
        const next = board ^ mask;
        if (distance.has(next)) continue;
        distance.set(next, depth + 1);
        (layers[depth + 1] ??= []).push(next);
      }
    }
  }
  const table = { masks, layers, distance };
  candleTables.set(size, table);
  return table;
}

function makeCandles(rng, level) {
  const { size, presses } = LEVELS[level];
  const { layers } = candleTable(size);
  const dark = rng.pick(layers[rng.pick(presses)]);
  const lit = Array.from({ length: size * size }, (_, i) => !(dark & (1 << i)));
  return { size, lit };
}

function solveCandles({ size, lit }) {
  const { masks, distance } = candleTable(size);
  let board = lit.reduce((bits, on, i) => on ? bits : bits | (1 << i), 0);
  const actions = [];
  while (distance.get(board) > 0) {
    const cell = masks.findIndex(mask => distance.get(board ^ mask) === distance.get(board) - 1);
    actions.push({ cell });
    board ^= masks[cell];
  }
  return actions;
}

const directions = ['n', 'e', 's', 'w'];
const dc = [0, 1, 0, -1];
const dr = [-1, 0, 1, 0];

/** @typedef {{col: number, row: number}} Point */
/** @typedef {{cols: number, rows: number, source: Point & {dir: string}, target: Point,
 * cells: (null|{kind: 'block'}|{kind: 'mirror', turn: number})[]}} Beam */

/** @param {Beam} data @returns {{path: Point[], hit: boolean}} */
export function traceBeam({ cols, rows, source, target, cells }) {
  const path = [];
  const seen = new Set();
  let { col, row } = source;
  let dir = directions.indexOf(source.dir);
  while (col >= 0 && col < cols && row >= 0 && row < rows) {
    const index = row * cols + col;
    const step = index * directions.length + dir;
    if (seen.has(step)) break;
    seen.add(step);
    path.push({ col, row });
    if (col === target.col && row === target.row) return { path, hit: true };
    const cell = cells[index];
    if (cell?.kind === 'block') break;
    // In N,E,S,W order, / exchanges N/E and S/W, while backslash exchanges N/W and E/S.
    if (cell) dir ^= cell.turn ? 3 : 1;
    col += dc[dir];
    row += dr[dir];
  }
  return { path, hit: false };
}

function interior(length, rng) {
  return rng.shuffle(Array.from({ length: length - 2 }, (_, i) => i + 1));
}

// Give each straight leg a different row or column. Legs can cross in
// empty cells, but a mirror will never intercept a different leg.
function beamRoute(rng, cols, rows, turns) {
  const columns = interior(cols, rng);
  const lines = interior(rows, rng);
  const dir = rng.pick(directions);
  let horizontal = dir === 'e' || dir === 'w';
  let col = horizontal ? (dir === 'e' ? 0 : cols - 1) : columns.pop();
  let row = horizontal ? lines.pop() : (dir === 's' ? 0 : rows - 1);
  const route = [{ col, row, dir }];
  for (let i = 0; i < turns; i++) {
    if (horizontal) col = columns.pop();
    else row = lines.pop();
    route.push({ col, row });
    horizontal = !horizontal;
  }
  if (horizontal) col = rng.pick([0, cols - 1]);
  else row = rng.pick([0, rows - 1]);
  route.push({ col, row });
  return route;
}

function addDecoys(data, route, rng, { decoys, blocks }) {
  const { cells, cols } = data;
  const index = p => p.row * cols + p.col;
  const reserved = new Set(traceBeam(data).path.map(index));
  const usedCols = new Set(route.slice(1).map(p => p.col));
  const usedRows = new Set(route.slice(1).map(p => p.row));
  // A decoy connects an existing line to a new one. No branch can rejoin
  // the route, even if the player flips every mirror on it.
  function place(i) {
    const col = i % cols;
    const row = Math.floor(i / cols);
    if (reserved.has(i) || usedCols.has(col) === usedRows.has(row)) return false;
    cells[i] = { kind: 'mirror', turn: rng.int(2) };
    usedCols.add(col);
    usedRows.add(row);
    decoys--;
    return true;
  }
  // Prefer real detours, keeping their entrances clear of blocks.
  for (const point of rng.shuffle(route.slice(1, -1))) {
    const mirror = cells[index(point)];
    mirror.turn ^= 1;
    const branch = traceBeam(data).path.map(index);
    mirror.turn ^= 1;
    const end = branch.findIndex(place);
    for (let i = 0; i <= end; i++) reserved.add(branch[i]);
    if (!decoys) break;
  }
  const free = rng.shuffle([...cells.keys()].filter(i => !reserved.has(i)));
  for (const i of free) {
    if (!decoys) break;
    place(i);
  }
  for (const i of free) {
    if (cells[i]) continue;
    cells[i] = { kind: 'block' };
    if (--blocks === 0) break;
  }
}

function makeBeam(rng, level) {
  const settings = LEVELS[level];
  const { cols, rows, turns, flips } = settings;
  const cells = Array(cols * rows).fill(null);
  const route = beamRoute(rng, cols, rows, turns + rng.int(2));
  const data = { cols, rows, source: route[0], target: route.at(-1), cells };
  const mirrors = [];
  for (let i = 1; i < route.length - 1; i++) {
    const prev = route[i - 1];
    const next = route[i + 1];
    const turn = (next.col - prev.col) * (next.row - prev.row) > 0 ? 1 : 0;
    const index = route[i].row * cols + route[i].col;
    cells[index] = { kind: 'mirror', turn };
    mirrors.push(index);
  }
  addDecoys(data, route, rng, settings);
  for (const i of rng.shuffle(mirrors).slice(0, flips + rng.int(2))) cells[i].turn ^= 1;
  return data;
}

function solveBeam(data) {
  const cells = data.cells.map(c => c && { ...c });
  const board = { ...data, cells };
  const fixed = new Set();
  // Only branch at a mirror the beam actually reaches. If it comes back
  // through the same mirror, the earlier decision still applies.
  function search() {
    const { path, hit } = traceBeam(board);
    if (hit) return [];
    for (const { col, row } of path) {
      const cell = row * board.cols + col;
      if (cells[cell]?.kind !== 'mirror' || fixed.has(cell)) continue;
      fixed.add(cell);
      const keep = search();
      cells[cell].turn ^= 1;
      const flip = search();
      cells[cell].turn ^= 1;
      fixed.delete(cell);
      if (flip && (!keep || flip.length + 1 < keep.length)) return [{ cell }, ...flip];
      return keep;
    }
    return null;
  }
  return search() ?? [];
}

const statueNames = [
  'Agnes', 'Basil', 'Clara', 'Dorian', 'Edith', 'Felix',
  'Gideon', 'Iris', 'Lucian', 'Mara', 'Silas', 'Vera',
];

// The contract stores only name and text. Use the same vocabulary to
// generate statements and to recover their meaning after a JSON reload.
function statueClaims(speakers) {
  const names = [...speakers].sort();
  const claims = [];
  function add(subjects, positive, ...lines) {
    // A speaker praising someone else rules out both parties. An accusation
    // leaves only the speaker and the accused as possible truth tellers.
    const count = positive ? names.length - subjects.length - 1 : subjects.length + 1;
    if (count >= 2 && count < names.length) claims.push({ subjects, positive, lines });
  }
  for (const [i, a] of names.entries()) {
    add([a], false, `${a} is lying.`, `${a} speaks falsely.`, `${a}'s words are false.`,
      `What ${a} says is false.`, `A lie crossed ${a}'s lips.`);
    add([a], true, `${a} is telling the truth.`, `${a} speaks the truth.`,
      `${a}'s words are true.`, `What ${a} says is true.`);
    for (const b of names.slice(i + 1)) {
      add([a, b], false, `Both ${a} and ${b} are lying.`, `Neither ${a} nor ${b} speaks the truth.`);
      add([a, b], true, `Either ${a} or ${b} is telling the truth.`, `Exactly one of ${a} and ${b} is lying.`);
    }
  }
  return claims;
}

function consistent(claim, speaker, honest) {
  const trueStatement = claim.subjects.includes(honest) === claim.positive;
  return trueStatement === (speaker === honest);
}

function possibleStatues(names, claims) {
  return names.filter(honest => claims.every((claim, i) => consistent(claim, names[i], honest)));
}

function makeStatues(rng, level) {
  const names = rng.shuffle(statueNames).slice(0, 3 + level);
  const honest = rng.pick(names);
  const claims = statueClaims(names);
  const choices = names.map(name => rng.shuffle(claims.filter(claim =>
    !claim.subjects.includes(name) && consistent(claim, name, honest))));
  const selected = [];
  function fill(i) {
    if (i === names.length) {
      // With just one accuser, every other speaker has ruled themselves out.
      if (selected.filter(c => !c.positive).length < 2) return false;
      if (selected.filter(c => c.subjects.length === 2).length < level) return false;
      return possibleStatues(names, selected).length === 1;
    }
    for (const claim of choices[i]) {
      if (level > 0 && selected.includes(claim)) continue;
      selected.push(claim);
      if (fill(i + 1)) return true;
      selected.pop();
    }
    return false;
  }
  fill(0);
  // With three statues only single accusations pass the no-giveaway rule.
  const variants = level === 0 ? rng.shuffle([...selected[0].lines.keys()]) : [];
  const statues = names.map((name, i) => {
    const { lines } = selected[i];
    return { name, text: lines[variants[i]] ?? rng.pick(lines) };
  });
  return { statues };
}

function solveStatues({ statues }) {
  const names = statues.map(s => s.name);
  const claims = statueClaims(names);
  const spoken = statues.map(s => claims.find(claim => claim.lines.includes(s.text)));
  const [honest] = possibleStatues(names, spoken);
  return [{ choose: names.indexOf(honest) }];
}

const runes = ['crow', 'skull', 'moon', 'key', 'serpent', 'candle', 'eye', 'thorn'];

function permutations(symbols) {
  const orders = [];
  const order = [...symbols];
  function fill(i) {
    if (i === order.length) {
      orders.push([...order]);
      return;
    }
    for (let j = i; j < order.length; j++) {
      swap(order, i, j);
      fill(i + 1);
      swap(order, i, j);
    }
  }
  fill(0);
  return orders;
}

/** @typedef {{kind: string, a: string, b?: string, text: string}} Clue */
/** @param {string[]} order @param {Clue} clue */
function matches(order, { kind, a, b }) {
  const i = order.indexOf(a);
  if (kind === 'inside') return i > 0 && i < order.length - 1;
  const j = order.indexOf(b);
  switch (kind) {
    case 'left': return i < j;
    case 'beside': return Math.abs(i - j) === 1;
    case 'apart': return Math.abs(i - j) > 1;
    case 'gap': return Math.abs(i - j) === 2;
    default: return false;
  }
}

function matchesClues(order, clues) {
  return clues.every(clue => matches(order, clue));
}

function runeFacts(order, rng, level) {
  const facts = [];
  // Leave one adjacent pair unordered so left-of clues alone cannot solve it.
  const omitted = rng.int(order.length - 1);
  for (const [i, first] of order.entries()) {
    if (i > 0 && i < order.length - 1) {
      facts.push({ kind: 'inside', a: first, text: `The ${first} is not at either end.` });
    }
    for (let j = i + 1; j < order.length; j++) {
      const second = order[j];
      if (i !== omitted || j !== i + 1) {
        facts.push({ kind: 'left', a: first, b: second,
          text: `The ${first} is somewhere left of the ${second}.` });
      }
      // Symmetric clues should not leak which rune comes first.
      const [a, b] = rng.shuffle([first, second]);
      if (j === i + 1) {
        facts.push({ kind: 'beside', a, b, text: `The ${a} is right beside the ${b}.` });
      } else if (level > 0) {
        facts.push({ kind: 'apart', a, b, text: `The ${a} is not beside the ${b}.` });
        if (j === i + 2) {
          facts.push({ kind: 'gap', a, b, text: `Exactly one rune separates the ${a} and the ${b}.` });
        }
      }
    }
  }
  return rng.shuffle(facts);
}

function makeRunes(rng, level) {
  const goal = rng.shuffle(runes).slice(0, 4 + level);
  const orders = permutations(goal);
  const clues = [];
  let candidates = orders;
  for (const fact of runeFacts(goal, rng, level)) {
    const remaining = candidates.filter(order => matches(order, fact));
    if (remaining.length === candidates.length) continue;
    clues.push(fact);
    candidates = remaining;
    if (candidates.length === 1) break;
  }
  // Later clues can imply earlier ones. Keep each clue only if a different
  // order satisfies all the others and violates this one.
  for (const clue of [...clues]) {
    const rest = clues.filter(c => c !== clue);
    if (!orders.some(order => !matches(order, clue) && matchesClues(order, rest))) {
      clues.splice(clues.indexOf(clue), 1);
    }
  }
  const starts = orders.filter(order => order.filter((s, i) => s !== goal[i]).length >= 3);
  return { order: rng.pick(starts), clues };
}

function solveRunes({ order, clues }) {
  const goal = permutations(order).find(candidate => matchesClues(candidate, clues));
  const current = [...order];
  const actions = [];
  for (const [i, symbol] of goal.entries()) {
    if (current[i] === symbol) continue;
    const j = current.indexOf(symbol);
    actions.push({ swap: [i, j] });
    swap(current, i, j);
  }
  actions.push({ submit: true });
  return actions;
}
