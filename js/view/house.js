// Turns a zone's grid into walls, floors, ceilings, doorways, furniture and candles.
import * as THREE from 'three';
import * as tex from './textures.js';

export const WALL_HEIGHT = 3.6;
export const DOOR_HEIGHT = 2.35;
const CELL = 2;

// Room looks. Rooms are matched on their id or name; anything unknown gets a stable pick.
const PAPERS = {
  oxblood: { paper: '#4a1f22', figure: '#6e3032', wood: '#2e1c14', seed: 11 },
  bottle: { paper: '#1f3a32', figure: '#34594c', wood: '#2b1d13', seed: 12 },
  prussian: { paper: '#1e2e42', figure: '#344b67', wood: '#241a15', seed: 13 },
  ochre: { paper: '#54411f', figure: '#776035', wood: '#2c1a10', seed: 14 },
  plum: { paper: '#392540', figure: '#583d61', wood: '#251812', seed: 15 },
  ash: { paper: '#4b4742', figure: '#67625b', wood: '#2a211b', seed: 16 },
};
const FLOORS = {
  planks: () => tex.plankTexture({ base: '#4a3223', seed: 21 }),
  dark: () => tex.plankTexture({ base: '#2f2119', seed: 22 }),
  tiles: () => tex.tileTexture({ a: '#8c867a', b: '#26282b', seed: 23 }),
  flags: () => tex.tileTexture({ a: '#4b4a4c', b: '#3f3e41', seed: 24 }),
  red: () => tex.carpetTexture({ base: '#481a1c', trim: '#a07a42', seed: 25 }),
  blue: () => tex.carpetTexture({ base: '#1d2a3c', trim: '#7c8aa0', seed: 26 }),
};
const STYLES = [
  [/^hall /, { wall: 'oxblood', floor: 'tiles', height: 6.4 }],
  [/gallery/, { wall: 'plum', floor: 'red' }],
  [/base|sanct|hall of mirrors/, { wall: 'prussian', floor: 'blue' }],
  [/lair|crypt|cellar/, { wall: 'stone', floor: 'flags' }],
  [/library|study/, { wall: 'bottle', floor: 'planks' }],
  [/chapel/, { wall: 'stone', floor: 'flags' }],
  [/kitchen|scullery|pantry|laundry/, { wall: 'ash', floor: 'tiles' }],
  [/bath|wash/, { wall: 'ash', floor: 'tiles' }],
  [/ball|music|theatre/, { wall: 'ochre', floor: 'planks' }],
  [/dining|parlou?r|trophy/, { wall: 'oxblood', floor: 'planks' }],
  [/nursery|bed/, { wall: 'plum', floor: 'dark' }],
  [/conserv|observ/, { wall: 'bottle', floor: 'flags' }],
];
const FALLBACK = ['oxblood', 'bottle', 'prussian', 'ochre', 'plum'];
const CORRIDOR = { wall: 'oxblood', floor: 'red' };
const PASSAGE = { wall: 'ash', floor: 'planks' }; // back ways too narrow for two abreast

function styleFor(room) {
  if (!room) return CORRIDOR;
  const key = `${room.id} ${room.name}`.toLowerCase();
  for (const [re, style] of STYLES) if (re.test(key)) return style;
  let h = 0;
  for (const ch of key) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return { wall: FALLBACK[h % FALLBACK.length], floor: 'planks' };
}

const cache = new Map();
function material(kind, name) {
  const key = `${kind}:${name}`;
  if (!cache.has(key)) {
    let map;
    if (kind === 'wall') map = name === 'books' ? tex.bookcaseTexture() : name === 'stone' ? tex.stoneWallTexture({ base: '#57535a', seed: 31 })
      : name === 'bone' ? tex.stoneWallTexture({ base: '#6a6f78', seed: 32 }) : tex.wallTexture(PAPERS[name]);
    else if (kind === 'floor') map = FLOORS[name]();
    else map = tex.ceilingTexture({ base: name === 'plaster' ? '#3a332d' : '#232226', seed: 41 });
    cache.set(key, new THREE.MeshLambertMaterial({ map }));
  }
  return cache.get(key);
}

const wood = new THREE.MeshLambertMaterial({ color: 0x3b2416 });
const woodDark = new THREE.MeshLambertMaterial({ color: 0x22150e });
const brass = new THREE.MeshLambertMaterial({ color: 0x8d6f3c });
const linen = new THREE.MeshLambertMaterial({ color: 0x9a9184 });
const iron = new THREE.MeshLambertMaterial({ color: 0x2a2b2f });
const porcelain = new THREE.MeshLambertMaterial({ color: 0xa9a8a2 });
const marble = new THREE.MeshLambertMaterial({ color: 0x9b999c, emissive: 0x17140f, side: THREE.DoubleSide });
const clay = new THREE.MeshLambertMaterial({ color: 0x4a2f22 });
const ebony = new THREE.MeshLambertMaterial({ color: 0x14100f });
const frond = new THREE.MeshLambertMaterial({ color: 0x3f4a2c });
const voidBlack = new THREE.MeshBasicMaterial({ color: 0x000000 });

export function box(w, h, d, mat, x = 0, y = 0, z = 0) {
  const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
  m.position.set(x, y, z);
  return m;
}

// Collects flat quads per material, then turns each pile into one mesh.
class Quads {
  constructor() {
    this.piles = new Map();
  }

  add(mat, corners, normal, uvs) {
    if (!this.piles.has(mat)) this.piles.set(mat, { pos: [], nor: [], uv: [], idx: [] });
    const p = this.piles.get(mat);
    const base = p.pos.length / 3;
    corners.forEach((c, i) => {
      p.pos.push(...c);
      p.nor.push(...normal);
      p.uv.push(...uvs[i]);
    });
    p.idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }

  build(group) {
    for (const [mat, p] of this.piles) {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(p.pos, 3));
      g.setAttribute('normal', new THREE.Float32BufferAttribute(p.nor, 3));
      g.setAttribute('uv', new THREE.Float32BufferAttribute(p.uv, 2));
      g.setIndex(p.idx);
      group.add(new THREE.Mesh(g, mat));
    }
  }
}

const SIDES = [
  { dx: 0, dz: -1 }, { dx: 0, dz: 1 }, { dx: -1, dz: 0 }, { dx: 1, dz: 0 },
];

function wallQuad(quads, mat, cx, cz, side, y0, y1) {
  const x0 = cx * CELL, z0 = cz * CELL, x1 = x0 + CELL, z1 = z0 + CELL;
  const n = [-side.dx, 0, -side.dz];
  let a, b;
  if (side.dz === -1) [a, b] = [[x0, z0], [x1, z0]];
  else if (side.dz === 1) [a, b] = [[x1, z1], [x0, z1]];
  else if (side.dx === -1) [a, b] = [[x0, z1], [x0, z0]];
  else [a, b] = [[x1, z0], [x1, z1]];
  const v0 = y0 / WALL_HEIGHT, v1 = y1 / WALL_HEIGHT;
  quads.add(mat,
    [[a[0], y0, a[1]], [b[0], y0, b[1]], [b[0], y1, b[1]], [a[0], y1, a[1]]],
    n, [[0, v0], [1, v0], [1, v1], [0, v1]]);
}

function flatQuad(quads, mat, cx, cz, y, up) {
  const x0 = cx * CELL, z0 = cz * CELL, x1 = x0 + CELL, z1 = z0 + CELL;
  const uv = [[0, 0], [1, 0], [1, 1], [0, 1]];
  if (up) quads.add(mat, [[x0, y, z1], [x1, y, z1], [x1, y, z0], [x0, y, z0]], [0, 1, 0], uv);
  else quads.add(mat, [[x0, y, z0], [x1, y, z0], [x1, y, z1], [x0, y, z1]], [0, -1, 0], uv);
}

/** Frame plus a leaf. Real doors stand open; a fake one is ajar over a painted void. */
export function doorModel({ fake = false } = {}) {
  const g = new THREE.Group();
  const w = CELL, h = DOOR_HEIGHT, t = 0.16;
  const depth = fake ? 0.22 : 0.5;
  g.add(box(t, h, depth, wood, -w / 2 + t / 2, h / 2, 0));
  g.add(box(t, h, depth, wood, w / 2 - t / 2, h / 2, 0));
  g.add(box(w, 0.2, depth + 0.06, wood, 0, h + 0.1, 0));
  if (fake) {
    const dark = new THREE.Mesh(new THREE.PlaneGeometry(w - t * 2, h), voidBlack);
    dark.position.set(0, h / 2, 0.02);
    g.add(dark);
  }
  const hinge = new THREE.Group();
  hinge.position.set(-w / 2 + t, 0, fake ? 0.1 : 0.2);
  const lw = w - t * 2;
  const leaf = box(lw, h - 0.05, 0.07, wood, lw / 2, h / 2, 0);
  hinge.add(leaf);
  for (const [px, py] of [[0.28, 0.7], [0.72, 0.7], [0.28, 0.28], [0.72, 0.28]]) {
    hinge.add(box(lw * 0.32, h * 0.32, 0.09, woodDark, lw * px, h * py, 0));
  }
  const knob = new THREE.Mesh(new THREE.SphereGeometry(0.05, 10, 8), brass);
  knob.position.set(lw - 0.12, 1.05, 0.08);
  hinge.add(knob);
  const rest = fake ? -1.25 : -1.92;
  hinge.rotation.y = rest;
  g.add(hinge);
  g.userData = { hinge, rest, swing: 0, speed: 0 };
  return g;
}

const PROPS = {
  table: (g) => {
    g.add(box(1.7, 0.1, 1.3, wood, 0, 0.8, 0));
    for (const x of [-0.72, 0.72]) for (const z of [-0.52, 0.52]) g.add(box(0.1, 0.78, 0.1, woodDark, x, 0.39, z));
    g.add(box(0.5, 0.02, 0.9, linen, 0.1, 0.86, 0));
  },
  desk: (g) => {
    g.add(box(1.7, 0.08, 0.95, wood, 0, 0.8, 0));
    g.add(box(0.5, 0.76, 0.85, woodDark, -0.55, 0.38, 0));
    g.add(box(0.5, 0.76, 0.85, woodDark, 0.55, 0.38, 0));
    g.add(box(0.36, 0.05, 0.28, linen, 0.1, 0.87, 0.05));
  },
  bed: (g) => {
    g.add(box(1.5, 0.35, 1.95, woodDark, 0, 0.25, 0));
    g.add(box(1.4, 0.22, 1.8, linen, 0, 0.52, 0));
    g.add(box(1.6, 1.05, 0.1, wood, 0, 0.55, -0.93));
    g.add(box(0.9, 0.14, 0.4, porcelain, 0, 0.68, -0.62));
  },
  crate: (g) => {
    g.add(box(1.1, 0.9, 1.1, wood, -0.2, 0.45, -0.1));
    g.add(box(1.16, 0.08, 1.16, woodDark, -0.2, 0.86, -0.1));
    g.add(box(0.6, 0.5, 0.6, woodDark, 0.6, 0.25, 0.55));
  },
  bath: (g) => {
    g.add(box(1.6, 0.6, 0.12, porcelain, 0, 0.42, -0.42));
    g.add(box(1.6, 0.6, 0.12, porcelain, 0, 0.42, 0.42));
    g.add(box(0.12, 0.6, 0.9, porcelain, -0.8, 0.42, 0));
    g.add(box(0.12, 0.6, 0.9, porcelain, 0.8, 0.42, 0));
    g.add(box(1.5, 0.08, 0.8, voidBlack, 0, 0.5, 0));
  },
  stove: (g) => {
    g.add(box(1.5, 0.95, 1.0, iron, 0, 0.48, 0));
    g.add(box(0.5, 0.4, 0.05, voidBlack, -0.3, 0.45, 0.51));
    for (const x of [-0.35, 0.35]) {
      const ring = new THREE.Mesh(new THREE.CylinderGeometry(0.2, 0.2, 0.03, 16), woodDark);
      ring.position.set(x, 0.97, 0);
      g.add(ring);
    }
  },
  pew: (g) => {
    g.add(box(1.8, 0.1, 0.5, wood, 0, 0.5, 0.1));
    g.add(box(1.8, 0.7, 0.08, wood, 0, 0.75, -0.18));
    for (const x of [-0.86, 0.86]) g.add(box(0.08, 1.0, 0.6, woodDark, x, 0.5, 0.05));
  },
  plant: (g) => {
    const pot = new THREE.Mesh(new THREE.CylinderGeometry(0.5, 0.36, 0.55, 14), clay);
    pot.position.y = 0.28;
    g.add(pot, box(0.09, 0.9, 0.09, woodDark, 0, 0.95, 0));
    // Drooping fronds: each is a rising blade and a falling one, fanned round the stem.
    for (let i = 0; i < 11; i++) {
      const arm = new THREE.Group();
      const reach = 0.42 + (i % 3) * 0.1;
      const rise = box(0.17, 0.02, reach, frond, 0, reach * 0.22, reach / 2);
      rise.rotation.x = -0.45;
      const fall = box(0.12, 0.02, reach, frond, 0, reach * 0.18, reach * 1.35);
      fall.rotation.x = 0.7;
      arm.add(rise, fall);
      arm.position.y = 1.15 + (i % 4) * 0.12;
      arm.rotation.y = i * 2.4;
      g.add(arm);
    }
  },
  piano: (g) => {
    g.add(box(1.8, 1.15, 0.6, ebony, 0, 0.6, -0.35));
    g.add(box(1.8, 0.12, 0.4, ebony, 0, 0.78, 0.15));
    g.add(box(1.6, 0.03, 0.26, porcelain, 0, 0.855, 0.16));
    for (const x of [-0.8, 0.8]) g.add(box(0.12, 0.72, 0.12, ebony, x, 0.36, 0.26));
    g.add(box(0.9, 0.08, 0.36, wood, 0, 0.5, 0.75));
    for (const x of [-0.38, 0.38]) g.add(box(0.07, 0.46, 0.3, woodDark, x, 0.23, 0.75));
  },
  statue: (g) => {
    g.add(box(1.3, 0.9, 1.3, marble, 0, 0.45, 0));
    g.add(box(1.45, 0.1, 1.45, marble, 0, 0.93, 0));
    const robe = new THREE.Mesh(new THREE.CylinderGeometry(0.24, 0.52, 1.7, 14), marble);
    robe.position.y = 1.8;
    const head = new THREE.Mesh(new THREE.SphereGeometry(0.2, 16, 12), marble);
    head.position.set(0, 2.86, 0.06);
    const veil = new THREE.Mesh(new THREE.ConeGeometry(0.34, 0.75, 14, 1, true), marble);
    veil.position.set(0, 2.84, -0.04);
    g.add(robe, head, veil);
    for (const x of [-0.26, 0.26]) {
      const arm = box(0.13, 0.75, 0.13, marble, x, 2.2, 0.24);
      arm.rotation.x = -0.9;
      g.add(arm);
    }
    // Votive candles, so the figure can be made out from across the hall.
    for (const x of [-0.55, 0.55]) for (const z of [-0.55, 0.55]) {
      g.add(box(0.09, 0.2, 0.09, linen, x, 1.08, z));
      const f = flame(0.26);
      f.position.set(x, 1.27, z);
      g.add(f);
    }
  },
};

export function propModel(kind) {
  const g = new THREE.Group();
  (PROPS[kind] || PROPS.table)(g);
  return g;
}

const glow = () => (cache.get('glow') || cache.set('glow', tex.glowTexture()).get('glow'));

export function flame(size = 0.34, color = 0xffb060) {
  const s = new THREE.Sprite(new THREE.SpriteMaterial({
    map: glow(), color, blending: THREE.AdditiveBlending, depthWrite: false, fog: false,
  }));
  s.scale.set(size, size * 1.5, 1);
  // A glow that fills the view up close hides whatever it is meant to point out.
  s.userData.glow = 1;
  s.onBeforeRender = (_, __, camera) => {
    const e = s.matrixWorld.elements, c = camera.matrixWorld.elements;
    const d = Math.hypot(e[12] - c[12], e[13] - c[13], e[14] - c[14]);
    s.material.opacity = s.userData.glow * Math.min(1, 0.3 + d * 0.16);
  };
  return s;
}

function sconce() {
  const g = new THREE.Group();
  g.add(box(0.12, 0.26, 0.05, brass, 0, 0, 0.03));
  g.add(box(0.05, 0.05, 0.2, brass, 0, -0.06, 0.13));
  g.add(box(0.06, 0.16, 0.06, linen, 0, 0.05, 0.22));
  const f = flame();
  f.position.set(0, 0.2, 0.22);
  g.add(f);
  g.userData.flame = f;
  return g;
}

// Candlelight as a cheap decal: it brightens whatever is already painted beneath it, so every
// candle in the house can light its wall and floor while only a few are true lights.
let washMat = null;
function washes(sconces, tint) {
  washMat ??= new THREE.MeshBasicMaterial({
    map: tex.falloffTexture(), fog: false, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2,
    blending: THREE.CustomBlending, blendSrc: THREE.DstColorFactor, blendDst: THREE.OneFactor,
  });
  const mat = washMat.clone();
  mat.color.copy(tint);
  const pos = [], uv = [], index = [];
  const quad = (points, uvs) => {
    const n = pos.length / 3;
    for (const q of points) pos.push(...q);
    for (const q of uvs) uv.push(...q);
    index.push(n, n + 1, n + 2, n, n + 2, n + 3);
  };
  for (const k of sconces) {
    // Along the wall (a), out from it (o). The wash stops where the wall does.
    const a = { x: Math.cos(k.rotation), z: -Math.sin(k.rotation) }, o = { x: Math.sin(k.rotation), z: Math.cos(k.rotation) };
    const l = -k.left, r = k.right, reach = 2.6;
    const wall = (d, y) => [k.wx + a.x * d + o.x * 0.012, y, k.wz + a.z * d + o.z * 0.012];
    const u = (d) => 0.5 + d / (reach * 2);
    const v0 = 0.5 - 2.25 / 5, v1 = 0.5 + (WALL_HEIGHT - 2.25) / 5;
    quad([wall(l, 0), wall(r, 0), wall(r, WALL_HEIGHT), wall(l, WALL_HEIGHT)], [[u(l), v0], [u(r), v0], [u(r), v1], [u(l), v1]]);
    const floor = (d, f) => [k.wx + a.x * d + o.x * f, 0.012, k.wz + a.z * d + o.z * f];
    quad([floor(l, 2.6), floor(r, 2.6), floor(r, 0), floor(l, 0)], [[u(l), 1], [u(r), 1], [u(r), 0.55], [u(l), 0.55]]);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(index);
  const m = new THREE.Mesh(g, mat);
  m.renderOrder = 1;
  return m;
}

const cellHash = (cx, cz, k) => {
  let h = Math.imul(cx + 1, 374761393) ^ Math.imul(cz + 1, 668265263) ^ Math.imul(k + 7, 2147483647);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
};

const heightAt = (map, roomAt, cx, cz) => styleFor(roomAt(map, (cx + 0.5) * CELL, (cz + 0.5) * CELL)).height || WALL_HEIGHT;

// No two-by-two patch of floor includes this cell.
const isNarrow = (at, cx, cz) => [-1, 1].every((dx) => [-1, 1].every((dz) =>
  at(cx + dx, cz) === 1 || at(cx, cz + dz) === 1 || at(cx + dx, cz + dz) === 1));

function standsFree(map, cx, cz, roomId) {
  const r = map.rooms.find((q) => q.id === roomId), x = cx * CELL, z = cz * CELL;
  return !!r && x > r.x0 && x + CELL < r.x1 && z > r.z0 && z + CELL < r.z1;
}

/**
 * @returns {{group: THREE.Group, sconces: {x, y, z, flame}[], doors: THREE.Group[]}}
 */
export function buildZone(zone, map, roomAt) {
  const { grid } = zone;
  const group = new THREE.Group();
  const quads = new Quads();
  const sconces = [];
  const doors = [];
  const at = (cx, cz) => (cx < 0 || cz < 0 || cx >= grid.cols || cz >= grid.rows ? 1 : grid.cells[cz * grid.cols + cx]);
  const mansion = zone.kind === 'mansion';
  const doorCells = new Map();
  if (mansion) for (const d of map.doors) doorCells.set(`${d.cx},${d.cz}`, d);
  const pocket = zone.kind === 'maze' ? { wall: 'plum', floor: 'dark' } : { wall: 'bone', floor: 'flags' };
  const candidates = [];

  for (let cz = 0; cz < grid.rows; cz++) {
    for (let cx = 0; cx < grid.cols; cx++) {
      if (at(cx, cz) === 1) continue;
      const door = doorCells.get(`${cx},${cz}`);
      let style = mansion ? styleFor(roomAt(map, (cx + 0.5) * CELL, (cz + 0.5) * CELL)) : pocket;
      if (style === CORRIDOR && isNarrow(at, cx, cz)) style = PASSAGE;
      const wallMat = material('wall', style.wall);
      const top = style.height || WALL_HEIGHT;
      flatQuad(quads, material('floor', style.floor), cx, cz, 0, true);
      flatQuad(quads, material('ceiling', mansion ? 'plaster' : 'stone'), cx, cz, door ? DOOR_HEIGHT + 0.2 : top, false);
      for (const s of SIDES) {
        const nx = cx + s.dx, nz = cz + s.dz;
        if (at(nx, nz) === 1) {
          // A wall standing free inside the library is a bookcase.
          const books = mansion && standsFree(map, nx, nz, 'library');
          wallQuad(quads, books ? material('wall', 'books') : wallMat, cx, cz, s, 0, WALL_HEIGHT);
          if (top > WALL_HEIGHT) wallQuad(quads, wallMat, cx, cz, s, WALL_HEIGHT, top);
          if (!door && !books) candidates.push({ cx, cz, s, style });
        } else if (!door && doorCells.has(`${nx},${nz}`)) {
          wallQuad(quads, wallMat, cx, cz, s, DOOR_HEIGHT + 0.2, WALL_HEIGHT);
          if (top > WALL_HEIGHT) wallQuad(quads, wallMat, cx, cz, s, WALL_HEIGHT, top);
        } else if (mansion && !door && heightAt(map, roomAt, nx, nz) < top) {
          wallQuad(quads, wallMat, cx, cz, s, WALL_HEIGHT, top);
        }
      }
    }
  }
  quads.build(group);

  // Candles and portraits, spaced out along the walls.
  const lit = [];
  const hung = [];
  candidates.sort((p, q) => cellHash(p.cx, p.cz, p.s.dx * 2 + p.s.dz) - cellHash(q.cx, q.cz, q.s.dx * 2 + q.s.dz));
  const gap = mansion ? 7 : 8;
  for (const c of candidates) {
    const x = (c.cx + 0.5 + c.s.dx * 0.5) * CELL, z = (c.cz + 0.5 + c.s.dz * 0.5) * CELL;
    const rotation = Math.atan2(-c.s.dx, -c.s.dz);
    const nearGreat = mansion && Math.hypot(x - map.greatMirror.x, z - map.greatMirror.z) < 3;
    if (nearGreat) continue;
    if (lit.every((l) => Math.hypot(l.x - x, l.z - z) > gap)) {
      const m = sconce();
      if (!mansion) m.userData.flame.material.color.set(zone.kind === 'maze' ? 0xc070ff : 0x9fc4ff);
      m.position.set(x, 2.05, z);
      m.rotation.y = rotation;
      group.add(m);
      lit.push({ x, z });
      // How far this stretch of wall runs to either side of the candle.
      const ax = Math.round(Math.cos(rotation)), az = Math.round(-Math.sin(rotation));
      const runs = (d) => at(c.cx + ax * d, c.cz + az * d) !== 1 && at(c.cx + ax * d + c.s.dx, c.cz + az * d + c.s.dz) === 1;
      sconces.push({
        x: x - c.s.dx * 0.3, y: 2.3, z: z - c.s.dz * 0.3, flame: m.userData.flame,
        wx: x, wz: z, rotation, left: runs(-1) ? 2.6 : 1, right: runs(1) ? 2.6 : 1,
      });
    } else if (mansion && c.style.wall !== 'stone' && hung.every((l) => Math.hypot(l.x - x, l.z - z) > 6)
      && lit.every((l) => Math.hypot(l.x - x, l.z - z) > 1.5)) {
      const key = `portrait${hung.length % 6}`;
      if (!cache.has(key)) cache.set(key, new THREE.MeshLambertMaterial({ map: tex.portraitTexture(hung.length + 5) }));
      const frame = new THREE.Group();
      frame.add(box(0.86, 1.06, 0.06, brass, 0, 0, 0.03));
      const art = new THREE.Mesh(new THREE.PlaneGeometry(0.72, 0.92), cache.get(key));
      art.position.z = 0.065;
      frame.add(art);
      frame.position.set(x, 1.95, z);
      frame.rotation.y = rotation;
      group.add(frame);
      hung.push({ x, z });
    }
  }

  const tint = mansion ? [9, 5, 2] : zone.kind === 'maze' ? [6, 3, 9] : [3, 5, 9];
  group.add(washes(sconces, new THREE.Color().setRGB(...tint, THREE.LinearSRGBColorSpace)));

  if (mansion) {
    for (const d of map.doors) {
      const m = doorModel();
      m.position.set(d.x, 0, d.z);
      m.rotation.y = d.axis === 'x' ? Math.PI / 2 : 0;
      group.add(m);
      doors.push(m);
    }
    for (const p of map.props) {
      const m = propModel(p.kind);
      m.position.set((p.cx + 0.5) * CELL, 0, (p.cz + 0.5) * CELL);
      m.rotation.y = p.yaw || 0;
      group.add(m);
    }
  }
  return { group, sconces, doors };
}

/** Door leaves stir when anyone passes, seen or unseen. */
export function stirDoors(doors, actors, dt) {
  for (const d of doors) {
    const u = d.userData;
    for (const a of actors) {
      const dx = a.x - d.position.x, dz = a.z - d.position.z;
      if (dx * dx + dz * dz < 1.7 && a.moving) u.speed += (Math.random() > 0.5 ? 1 : 0.4) * dt * 6;
    }
    u.speed += (-u.swing * 14 - u.speed * 2.2) * dt;
    u.swing = Math.max(-0.1, Math.min(0.5, u.swing + u.speed * dt));
    u.hinge.rotation.y = u.rest + u.swing;
  }
}
