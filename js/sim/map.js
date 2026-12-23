import { CONFIG } from '../config.js';
import { angleTo, cellAt, cellCentre, cellValue } from './geometry.js';

// + doorway, 1/2 solo/duo task, L lectern, S/K spawns, A altar, R relic, M mirror.
const LAYOUT = [
  '#########################################',
  '#...........##...........##............##',
  '#1........1.#......A......#.1.p.p.p.....#',
  '#..###..t...+...#.....#...+..........L..#',
  '#...........#.....K.K.....#...p.p.p...1.#',
  '#..###..t...##...........##............##',
  '#...........####+######+#####+######+####',
  '#..###.L....#...........1.......##.....##',
  '#.....2..d..+..1............2...+.1.g...#',
  '#.......1...#...................#.....2.#',
  '####+######+#######...########+##..gLg..#',
  '##........#..#.............###.##.......#',
  '#.L....t..#..#.1...........###.##...g.1.#',
  '#...d.....+..#...#.....#...+...###.....##',
  '#.1...1.2.#..#.............#.#######+####',
  '#........##..+......u......#.####ss.....#',
  '#####+#####..#....2........#.####.....1.#',
  '#.........#..#...#.....#...#....+.......#',
  '#.1...2.L.#..#...........1.###.##..tt...#',
  '#...i.....#..#.............###.##.......#',
  '#.........+..####+#####+######.##.1..2..#',
  '#......t..#..##...........####.##......c#',
  '#.....1..##..##...........####+##+####+##',
  '###+########+##...S...S...#.......##....#',
  '#1.......#....#...........#.1....2.#1...#',
  '#..b..b.2#....#..S..R..S..+........#.cc.#',
  '#........#.h..+...........#..tttt..#....#',
  '#....1...+....#...........#........+....#',
  '#..b..t..#..h.#.....M.....#......1.#.c.1#',
  '##......c#1...##############.......#2...#',
  '#########################################',
];

const PROPS = {
  t: 'table', b: 'bed', c: 'crate', h: 'bath', s: 'stove', p: 'pew', d: 'desk',
  g: 'plant', i: 'piano', u: 'statue',
};

// Inclusive cell bounds. Walls and pillars inside them shape each room.
// West is the family wing, east the servants'. The crypt lies north, the relic south, and
// the entrance hall ties them together. A narrow servants' passage runs behind the east wall.
const ROOMS = [
  ['library', 'Library', 1, 1, 11, 9],
  ['lair', 'Crypt', 13, 1, 25, 5],
  ['chapel', 'Chapel', 27, 1, 39, 5],
  ['gallery', 'Long Gallery', 13, 7, 31, 9],
  ['conservatory', 'Conservatory', 33, 7, 39, 13],
  ['hall', 'Entrance Hall', 14, 10, 26, 19],
  ['study', 'Study', 1, 11, 9, 15],
  ['music', 'Music Room', 1, 17, 9, 22],
  ['nursery', 'Nursery', 1, 24, 8, 29],
  ['baths', 'Baths', 10, 24, 13, 29],
  ['base', 'Hall of Mirrors', 15, 21, 25, 28],
  ['dining', 'Dining Room', 27, 23, 34, 29],
  ['pantry', 'Pantry', 36, 23, 39, 29],
  ['kitchen', 'Kitchen', 33, 15, 39, 21],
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
    const yaw = symbol === 'p' ? -Math.PI / 2 : facingIn(room, pos); // pews face east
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
