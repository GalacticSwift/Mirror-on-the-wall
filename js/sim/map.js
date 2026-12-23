import { CONFIG } from '../config.js';
import { angleTo, cellAt, cellCentre, cellValue } from './geometry.js';

// + doorway, 1/2 solo/duo task, L lectern, S/K spawns, A altar, R relic, M mirror.
const LAYOUT = [
  '#########################################',
  '###.L..###cc.......c#dd...L.#dd...1..####',
  '###...1###....A.....#..1....#...2......##',
  '#pp....pp#.t.....t..#....t..#.d..tt..d..#',
  '#........+...K..K...#.2.....+.........1.#',
  '#.pp..pp.#..........#c....1.#.d..tt..d..#',
  '#1....2..####+####+#####+####...1..L....#',
  '#........#...................#..........#',
  '###+######...................##+#####+###',
  '#...........######+########.............#',
  '#...........###1......L.###.............#',
  '#..##+####..##..t.....t..##..#####+###..#',
  '#..#...1.#..#..t.......t..#..##1....##..#',
  '#..#..t..#..+.......2.....#..#..t.t..#..#',
  '#..+..t.2#..#...1.........#..#......1#..#',
  '#..#..t..+..#..........1..+..+...2...#..#',
  '#..#1....#..#..t.......t..#..#..p.p..+..#',
  '#..####+##..##..t...2.t..##..##....1##..#',
  '#...........###...p.....###..###+#####..#',
  '#...........##########+####.............#',
  '#####+####..............................#',
  '###....sc#...................####+#######',
  '##.1.....##+#####+#####+###+####....d..b#',
  '#s...tt1.#c...c#.........#...h##...1...b#',
  '#........#.1...#..S...S..#1....#b....2..#',
  '#.2.tt...+..c..#.S.....S.#..h..#b..t....#',
  '#........#..c..#.........#.....+........#',
  '#c...1...#1....+....R....+...2.#...t..1.#',
  '##.....2.#...2.#.........#.....#.L......#',
  '###cc...s#cc..c#....M....#h.1.h#......bb#',
  '#########################################',
];

const PROPS = {
  t: 'table', b: 'bed', c: 'crate', h: 'bath', s: 'stove', p: 'pew', d: 'desk',
};

// Inclusive cell bounds. The grid cuts out the recessed corners within each room.
const ROOMS = [
  ['chapel', 'Chapel', 1, 1, 8, 7],
  ['lair', 'Lair', 10, 1, 19, 5],
  ['study', 'Study', 21, 1, 27, 5],
  ['library', 'Library', 29, 1, 39, 7],
  ['dining', 'Dining Room', 4, 12, 8, 16],
  ['ballroom', 'Ballroom', 13, 10, 25, 18],
  ['music', 'Music Room', 30, 12, 36, 17],
  ['kitchen', 'Kitchen', 1, 21, 8, 29],
  ['pantry', 'Pantry', 10, 23, 14, 29],
  ['base', 'Great Hall', 16, 23, 24, 29],
  ['baths', 'Baths', 26, 23, 30, 29],
  ['nursery', 'Nursery', 32, 22, 39, 29],
];

/** @typedef {{id: string, name: string, x0: number, z0: number, x1: number, z1: number}} Room */
/** @typedef {ReturnType<typeof createMansion>} Mansion */

function makeRoom([id, name, left, top, right, bottom]) {
  const { cell } = CONFIG;
  return {
    id, name, x0: left * cell, z0: top * cell, x1: (right + 1) * cell, z1: (bottom + 1) * cell,
  };
}

/** @param {Mansion} map @returns {Room|null} */
export function roomAt(map, x, z) {
  const { cx, cz } = cellAt(map.grid, x, z);
  if (cellValue(map.grid, cx, cz) === 1) return null;
  return map.rooms.find(r => x >= r.x0 && x < r.x1 && z >= r.z0 && z < r.z1) ?? null;
}

export function inBase(map, x, z) {
  return roomAt(map, x, z)?.id === map.baseRoomId;
}

export function inLair(map, x, z) {
  return roomAt(map, x, z)?.id === map.lairRoomId;
}

function facingIn(room, position) {
  const centre = { x: (room.x0 + room.x1) / 2, z: (room.z0 + room.z1) / 2 };
  const turn = Math.PI / 2;
  return Math.round(angleTo(position, centre) / turn) * turn;
}

function place(map, symbol, cx, cz) {
  const pos = cellCentre(cx, cz);
  const room = roomAt(map, pos.x, pos.z);
  if (PROPS[symbol]) {
    const yaw = symbol === 'p' ? 0 : facingIn(room, pos);
    map.props.push({ kind: PROPS[symbol], cx, cz, yaw });
  } else if (symbol === '+') {
    const axis = LAYOUT[cz][cx - 1] === '#' ? 'z' : 'x';
    map.doors.push({ id: 'door' + map.doors.length, cx, cz, ...pos, axis });
  } else if (symbol === '1' || symbol === '2') {
    const kind = symbol === '1' ? 'solo' : 'duo';
    map.taskSpots.push({ id: 'spot' + map.taskSpots.length, ...pos, kind });
  } else if (symbol === 'L') {
    const lectern = { id: 'lectern-' + room.id, ...pos, yaw: facingIn(room, pos) };
    if (room.id === 'library') map.lecterns.unshift(lectern);
    else map.lecterns.push(lectern);
  } else if (symbol === 'S') {
    map.survivorSpawns.push({ ...pos, yaw: 0 });
  } else if (symbol === 'K') {
    map.killerSpawns.push({ ...pos, yaw: Math.PI });
  } else if (symbol === 'A') {
    map.altar = pos;
  } else if (symbol === 'R') {
    map.relicHome = pos;
  } else if (symbol === 'M') {
    // The glass sits just inside the south wall so rays start on the floor side.
    map.greatMirror = { x: pos.x, z: room.z1 - 0.05, yaw: 0 };
  }
}

export function createMansion() {
  const cols = LAYOUT[0].length;
  const rows = LAYOUT.length;
  const cells = Uint8Array.from(LAYOUT.join(''), s => s === '#' ? 1 : PROPS[s] ? 2 : 0);
  const map = {
    grid: { id: 'mansion', cols, rows, cell: CONFIG.cell, cells },
    rooms: ROOMS.map(makeRoom), baseRoomId: 'base', lairRoomId: 'lair',
    doors: [], greatMirror: null, relicHome: null, altar: null,
    survivorSpawns: [], killerSpawns: [], lecterns: [], taskSpots: [], props: [],
  };
  for (let cz = 0; cz < rows; cz++) {
    for (let cx = 0; cx < cols; cx++) {
      const symbol = LAYOUT[cz][cx];
      if (symbol !== '.' && symbol !== '#') place(map, symbol, cx, cz);
    }
  }
  for (const spawn of map.survivorSpawns) spawn.yaw = angleTo(spawn, map.greatMirror);
  return map;
}
