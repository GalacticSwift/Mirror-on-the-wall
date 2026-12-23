// Characters and objects, all built from simple shapes. Figures face local -z, like yaw = 0.
import * as THREE from 'three';
import { box, flame, doorModel } from './house.js';
import { glassTexture } from './textures.js';

const lam = (color, extra) => new THREE.MeshLambertMaterial({ color, ...extra });
const glowing = (color) => new THREE.MeshBasicMaterial({ color, fog: false });

const M = {
  skin: lam(0xb08a6c), dark: lam(0x17120f), leather: lam(0x3a2618), steel: lam(0x9aa0a6),
  bone: lam(0xc9bfa8), blood: lam(0x5a0f10), flesh: lam(0x7c3a34), sack: lam(0x8a7452),
  shroud: lam(0xb9c2cc, { side: THREE.DoubleSide }), hair: lam(0x0b0a0c, { side: THREE.DoubleSide }),
  pale: lam(0xc7c4bd), brass: lam(0x9b7a40), stone: lam(0x5b5860), wood: lam(0x3b2416),
  silver: lam(0xcdd6de), page: lam(0xd9caa3), cover: lam(0x3b0c10), rope: lam(0x6d5a3a),
};

function put(mesh, x, y, z, parent) {
  mesh.position.set(x, y, z);
  parent.add(mesh);
  return mesh;
}
const sphere = (r, mat, sx = 1, sy = 1, sz = 1) => {
  const m = new THREE.Mesh(new THREE.SphereGeometry(r, 14, 10), mat);
  m.scale.set(sx, sy, sz);
  return m;
};
const cyl = (r0, r1, h, mat, seg = 12, open = false) => new THREE.Mesh(new THREE.CylinderGeometry(r0, r1, h, seg, 1, open), mat);

// A limb hangs from its pivot, so rotating the group swings it.
function limb(r, len, mat, x, y, z, parent) {
  const g = new THREE.Group();
  g.position.set(x, y, z);
  put(cyl(r, r * 0.82, len, mat, 8), 0, -len / 2, 0, g);
  parent.add(g);
  return g;
}

export const CLASS_COLOURS = { seer: 0x4a7fa5, scavenger: 0xb07a2e, vigilante: 0x8c3a35, warden: 0x5d7a4c };

export function survivorModel(cls) {
  const g = new THREE.Group();
  const coat = lam(CLASS_COLOURS[cls] || 0x777777);
  const parts = { g };
  put(cyl(0.2, 0.3, 0.75, coat), 0, 1.1, 0, g);
  put(sphere(0.15, M.skin, 1, 1.15, 1), 0, 1.65, 0, g);
  put(sphere(0.16, M.dark, 1.04, 0.8, 1.04), 0, 1.72, 0.03, g);
  parts.armL = limb(0.07, 0.62, coat, -0.28, 1.42, 0, g);
  parts.armR = limb(0.07, 0.62, coat, 0.28, 1.42, 0, g);
  parts.legL = limb(0.09, 0.78, M.dark, -0.12, 0.78, 0, g);
  parts.legR = limb(0.09, 0.78, M.dark, 0.12, 0.78, 0, g);
  if (cls === 'seer') put(sphere(0.05, glowing(0x9fd8ff)), 0, 1.75, -0.14, g);
  if (cls === 'scavenger') put(box(0.36, 0.42, 0.2, M.leather), 0, 1.2, 0.27, g);
  if (cls === 'vigilante') put(cyl(0.2, 0.2, 0.05, M.dark, 16), 0, 1.79, 0, g), put(cyl(0.12, 0.13, 0.16, M.dark, 16), 0, 1.88, 0, g);
  if (cls === 'warden') put(cyl(0.04, 0.24, 0.2, M.steel, 6), 0, 1.86, 0, g);
  g.userData = { parts, gait: 'walk' };
  return g;
}

const KILLERS = {
  phantom(g, parts) {
    // A hanging sheet with nothing in it.
    put(cyl(0.2, 0.62, 1.9, M.shroud, 9, true), 0, 1.15, 0, g);
    put(sphere(0.26, M.shroud, 1, 1.25, 1), 0, 2.08, 0, g);
    put(sphere(0.19, M.dark, 1, 1.35, 0.6), 0, 2.05, -0.17, g);
    for (const x of [-0.07, 0.07]) put(sphere(0.028, glowing(0xdff3ff)), x, 2.1, -0.29, g);
    parts.armL = limb(0.09, 0.95, M.shroud, -0.36, 1.75, 0, g);
    parts.armR = limb(0.09, 0.95, M.shroud, 0.36, 1.75, 0, g);
    parts.reach = 0.9;
    parts.gait = 'float';
  },
  butcher(g, parts) {
    // Wide, hooded in sackcloth, one arm far too big.
    put(cyl(0.42, 0.5, 1.0, M.flesh), 0, 1.35, 0, g);
    put(box(0.72, 1.05, 0.08, M.bone), 0, 1.1, -0.46, g);
    put(box(0.4, 0.5, 0.09, M.blood), 0.06, 1.05, -0.47, g);
    put(sphere(0.27, M.sack, 1, 1.1, 1), 0, 2.05, -0.05, g);
    put(cyl(0.2, 0.28, 0.18, M.sack), 0, 1.86, -0.03, g);
    for (const x of [-0.1, 0.1]) put(sphere(0.045, M.dark), x, 2.08, -0.3, g);
    parts.armL = limb(0.13, 0.8, M.flesh, -0.52, 1.72, 0, g);
    parts.armR = limb(0.2, 1.0, M.flesh, 0.58, 1.78, 0, g);
    put(box(0.07, 0.62, 0.4, M.steel), 0, -1.2, -0.16, parts.armR);
    put(box(0.09, 0.25, 0.08, M.wood), 0, -0.98, 0.02, parts.armR);
    parts.legL = limb(0.17, 0.85, M.dark, -0.22, 0.85, 0, g);
    parts.legR = limb(0.17, 0.85, M.dark, 0.22, 0.85, 0, g);
    parts.gait = 'lurch';
  },
  banshee(g, parts) {
    // Thin, all hair and jaw.
    put(cyl(0.13, 0.36, 1.5, M.pale, 9), 0, 0.95, 0, g);
    put(sphere(0.17, M.pale, 0.9, 1.35, 1), 0, 1.98, -0.04, g);
    put(sphere(0.1, M.dark, 0.8, 1.7, 0.6), 0, 1.86, -0.17, g);
    for (const x of [-0.07, 0.07]) put(sphere(0.035, glowing(0xffe2b0)), x, 2.06, -0.17, g);
    put(cyl(0.16, 0.34, 1.35, M.hair, 10, true), 0, 1.55, 0.13, g);
    put(sphere(0.21, M.hair, 1, 0.9, 1), 0, 2.13, 0.05, g);
    parts.armL = limb(0.045, 1.15, M.pale, -0.22, 1.62, 0, g);
    parts.armR = limb(0.045, 1.15, M.pale, 0.22, 1.62, 0, g);
    for (const a of [parts.armL, parts.armR]) for (const x of [-0.05, 0, 0.05]) put(cyl(0.012, 0.004, 0.26, M.dark, 5), x, -1.26, 0, a);
    parts.reach = 0.35;
    parts.gait = 'float';
  },
  doppelganger(g, parts) {
    // A person, slightly wrong: too long in the neck, with polished glass where the face should be.
    put(cyl(0.18, 0.27, 0.85, M.dark), 0, 1.25, 0, g);
    put(cyl(0.055, 0.07, 0.36, M.pale), 0, 1.83, 0, g);
    put(sphere(0.17, M.pale, 0.95, 1.25, 1), 0, 2.12, 0, g);
    const face = new THREE.Mesh(new THREE.CircleGeometry(0.135, 20), glowing(0xbfd4de));
    face.scale.y = 1.3;
    face.rotation.y = Math.PI;
    put(face, 0, 2.12, -0.178, g);
    put(box(0.008, 0.33, 0.01, M.dark), 0.02, 2.12, -0.185, g).rotation.z = 0.35;
    parts.armL = limb(0.06, 0.95, M.dark, -0.27, 1.62, 0, g);
    parts.armR = limb(0.06, 0.95, M.dark, 0.27, 1.62, 0, g);
    parts.legL = limb(0.08, 0.88, M.dark, -0.11, 0.88, 0, g);
    parts.legR = limb(0.08, 0.88, M.dark, 0.11, 0.88, 0, g);
    parts.gait = 'walk';
  },
};

export function killerModel(cls) {
  const g = new THREE.Group();
  const parts = { g };
  KILLERS[cls](g, parts);
  g.userData = { parts, gait: parts.gait };
  return g;
}

/** The Phantom without its Shroud: a barely visible disturbance in the air. */
export function outlineModel() {
  const mat = new THREE.MeshBasicMaterial({
    color: 0xa9c4d8, transparent: true, opacity: 0.07, depthWrite: false, blending: THREE.AdditiveBlending,
  });
  const g = killerModel('phantom');
  g.traverse((o) => { if (o.isMesh) o.material = mat; });
  g.userData.shimmer = mat;
  return g;
}

/** Moves limbs. `speed` is metres per second, `t` is seconds. */
export function animateFigure(model, speed, t, { attack = 0, stunned = false, working = false } = {}) {
  const { parts, gait } = model.userData;
  if (!parts) return;
  const pace = Math.min(1, speed / 4);
  const s = Math.sin(t * (gait === 'lurch' ? 7 : 9)) * pace;
  if (parts.legL) {
    parts.legL.rotation.x = s * 0.75;
    parts.legR.rotation.x = -s * 0.75;
  }
  const reach = parts.reach || 0;
  parts.armL.rotation.x = reach - s * 0.6;
  parts.armR.rotation.x = reach + s * 0.6;
  if (working) parts.armL.rotation.x = parts.armR.rotation.x = 1.0 + Math.sin(t * 7) * 0.25;
  if (attack > 0) parts.armR.rotation.x = 2.6 * attack;
  if (stunned) parts.armL.rotation.x = parts.armR.rotation.x = 2.5;
  const bob = gait === 'float' ? Math.sin(t * 1.8) * 0.06 + 0.08 : Math.abs(s) * 0.05;
  model.userData.bob = bob;
  model.rotation.z = stunned ? Math.sin(t * 22) * 0.06 : gait === 'lurch' ? s * 0.07 : 0;
}

/** Each part looks like what it is, on a small patch of blood. */
export function bodyPartModel(type) {
  const g = new THREE.Group();
  const stain = new THREE.Mesh(new THREE.CircleGeometry(0.55, 18), lam(0x35090a));
  stain.rotation.x = -Math.PI / 2;
  put(stain, 0, 0.012, 0, g);
  const body = new THREE.Group();
  body.position.y = 0.32;
  g.add(body);
  const make = {
    feet: () => { for (const x of [-0.16, 0.16]) { put(box(0.15, 0.1, 0.36, M.pale), x, 0, -0.05, body); put(cyl(0.06, 0.07, 0.2, M.pale), x, 0.12, 0.08, body); } },
    legs: () => { for (const x of [-0.13, 0.13]) { put(cyl(0.08, 0.1, 0.75, M.flesh), x, 0.2, 0, body); put(box(0.15, 0.1, 0.3, M.flesh), x, -0.18, -0.08, body); } },
    eyes: () => { for (const x of [-0.15, 0.15]) { put(sphere(0.12, M.bone), x, 0.05, 0, body); put(sphere(0.055, glowing(0x8fb8d8)), x, 0.05, -0.09, body); } },
    shroud: () => { put(cyl(0.05, 0.42, 0.55, M.shroud, 9, true), 0, 0, 0, body); },
    arm: () => { const a = put(cyl(0.11, 0.15, 0.85, M.flesh), 0, 0.05, 0, body); a.rotation.z = 1.35; put(sphere(0.15, M.flesh), -0.48, -0.05, 0, body); },
    heart: () => { put(sphere(0.2, M.blood, 1, 1.15, 0.9), 0, 0.05, 0, body); put(cyl(0.05, 0.05, 0.2, M.flesh), 0.08, 0.28, 0, body); },
    tongue: () => { const a = put(box(0.17, 0.07, 0.7, M.blood), 0, 0.05, 0, body); a.rotation.x = 0.35; },
    ears: () => { for (const x of [-0.17, 0.17]) put(sphere(0.16, M.pale, 0.35, 1.2, 0.8), x, 0.08, 0, body); },
    hands: () => { for (const x of [-0.18, 0.18]) { put(box(0.17, 0.05, 0.2, M.pale), x, 0, 0, body); for (let i = 0; i < 4; i++) put(cyl(0.018, 0.012, 0.22, M.pale, 5), x - 0.07 + i * 0.045, 0, -0.18, body).rotation.x = Math.PI / 2; } },
    face: () => { put(sphere(0.2, M.pale, 0.9, 1.2, 0.35), 0, 0.12, 0, body); for (const x of [-0.07, 0.07]) put(sphere(0.035, M.dark), x, 0.17, -0.06, body); put(box(0.1, 0.02, 0.03, M.dark), 0, 0, -0.06, body); },
    skin: () => { const s = put(new THREE.Mesh(new THREE.PlaneGeometry(0.6, 0.8, 3, 3), lam(0xb08a6c, { side: THREE.DoubleSide })), 0, 0, 0, body); s.rotation.x = -1.2; },
  };
  (make[type] || make.heart)();
  body.children.forEach((c) => { c.castShadow = false; });
  const halo = flame(0.9, 0x8a1014);
  halo.position.y = 0.4;
  halo.material.opacity = 0.5;
  g.add(halo);
  g.userData = { body, halo };
  return g;
}

export function taskModel(kind) {
  const g = new THREE.Group();
  const duo = kind === 'duo';
  put(cyl(duo ? 0.62 : 0.34, duo ? 0.7 : 0.4, 0.75, M.stone, duo ? 8 : 6), 0, 0.38, 0, g);
  put(cyl(duo ? 0.7 : 0.4, duo ? 0.62 : 0.34, 0.1, M.brass, duo ? 8 : 6), 0, 0.8, 0, g);
  const flames = [];
  for (const x of duo ? [-0.32, 0.32] : [0]) {
    put(cyl(0.045, 0.05, 0.24, M.page), x, 0.96, 0, g);
    const f = flame(0.4, duo ? 0x7fd0ff : 0xffd27a);
    f.position.set(x, 1.2, 0);
    g.add(f);
    flames.push(f);
  }
  g.userData = { flames };
  return g;
}

export function relicModel() {
  const g = new THREE.Group();
  const gem = new THREE.Mesh(new THREE.OctahedronGeometry(0.2), new THREE.MeshLambertMaterial({ color: 0xffe3a0, emissive: 0xb8791f }));
  gem.scale.y = 1.4;
  put(gem, 0, 1.3, 0, g);
  const f = flame(1, 0xffb84a);
  f.scale.set(1.1, 1.1, 1);
  f.position.y = 1.3;
  f.userData.glow = 0.35;
  g.add(f);
  g.userData = { gem };
  return g;
}

export function plinthModel() {
  const g = new THREE.Group();
  put(box(0.7, 0.14, 0.7, M.stone), 0, 0.07, 0, g);
  put(cyl(0.2, 0.26, 0.8, M.stone, 8), 0, 0.54, 0, g);
  put(box(0.5, 0.1, 0.5, M.brass), 0, 0.98, 0, g);
  return g;
}

export function altarModel() {
  const g = new THREE.Group();
  put(box(1.9, 0.85, 1.0, M.stone), 0, 0.43, 0, g);
  put(box(2.1, 0.12, 1.2, M.blood), 0, 0.9, 0, g);
  for (const x of [-0.85, 0.85]) {
    put(cyl(0.05, 0.06, 0.35, M.dark), x, 1.13, 0, g);
    const f = flame(0.34, 0xff3020);
    f.position.set(x, 1.45, 0);
    g.add(f);
  }
  return g;
}

export function lecternModel() {
  const g = new THREE.Group();
  put(cyl(0.07, 0.1, 1.0, M.wood), 0, 0.5, 0, g);
  put(cyl(0.28, 0.32, 0.08, M.wood), 0, 0.04, 0, g);
  const top = put(box(0.62, 0.05, 0.46, M.wood), 0, 1.05, 0, g);
  top.rotation.x = 0.4;
  return g;
}

export function bookModel() {
  const g = new THREE.Group();
  const b = new THREE.Group();
  b.position.set(0, 1.12, 0);
  b.rotation.x = 0.4;
  put(box(0.54, 0.05, 0.4, M.cover), 0, 0, 0, b);
  put(box(0.24, 0.05, 0.34, M.page), -0.13, 0.04, 0, b);
  put(box(0.24, 0.05, 0.34, M.page), 0.13, 0.04, 0, b);
  g.add(b);
  const f = flame(0.62, 0xff2a18);
  f.position.y = 1.3;
  f.userData.glow = 0.4;
  g.add(f);
  g.userData = { halo: f };
  return g;
}

export function trapModel() {
  const g = new THREE.Group();
  const ring = put(new THREE.Mesh(new THREE.TorusGeometry(0.42, 0.035, 6, 20), M.steel), 0, 0.05, 0, g);
  ring.rotation.x = Math.PI / 2;
  for (let i = 0; i < 10; i++) {
    const a = (i / 10) * Math.PI * 2;
    put(new THREE.Mesh(new THREE.ConeGeometry(0.035, 0.16, 5), M.steel), Math.cos(a) * 0.42, 0.12, Math.sin(a) * 0.42, g);
  }
  put(cyl(0.12, 0.12, 0.03, M.brass), 0, 0.03, 0, g);
  return g;
}

export function shopModel() {
  const g = new THREE.Group();
  put(box(1.8, 0.95, 0.6, M.wood), 0, 0.48, 0, g);
  put(box(1.95, 0.08, 0.75, M.leather), 0, 0.98, 0, g);
  const bits = [[-0.7, 0x9fc4c8], [-0.4, 0xc9bfa8], [0, 0x9aa0a6], [0.35, 0x7c3a34], [0.65, 0x8fae7a]];
  for (const [x, c] of bits) put(cyl(0.06, 0.08, 0.24, lam(c), 8), x, 1.14, 0, g);
  const f = flame(0.5);
  f.position.set(0.85, 1.3, 0);
  g.add(f);
  return g;
}

export function pedestalModel(solved) {
  const g = new THREE.Group();
  put(cyl(0.3, 0.42, 1.0, M.stone, 6), 0, 0.5, 0, g);
  put(cyl(0.42, 0.34, 0.1, M.silver, 6), 0, 1.05, 0, g);
  const f = flame(0.8, solved ? 0x8dffb0 : 0x9fc4ff);
  f.position.y = 1.4;
  g.add(f);
  g.userData = { flame: f };
  return g;
}

export function exitModel() {
  const g = new THREE.Group();
  const f = flame(2.4, 0xc58bff);
  f.position.y = 1.4;
  g.add(f);
  put(new THREE.Mesh(new THREE.TorusGeometry(0.75, 0.06, 8, 24), glowing(0xc58bff)), 0, 1.4, 0, g);
  return g;
}

export const fakeDoorModel = () => doorModel({ fake: true });

let glass = null;
const heldGlass = () => (glass ??= new THREE.MeshBasicMaterial({ map: glassTexture(), fog: false, side: THREE.DoubleSide }));

const HELD = {
  shard: () => {
    // One broken pane, with a bright edge where it snapped.
    const outline = [[-0.07, -0.13], [0.03, -0.17], [0.085, -0.03], [0.05, 0.12], [-0.01, 0.2], [-0.05, 0.07], [-0.095, 0.01]];
    const shape = new THREE.Shape(outline.map(([x, y]) => new THREE.Vector2(x, y)));
    const pane = new THREE.ShapeGeometry(shape);
    const uv = pane.attributes.uv;
    for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * 5 + 0.5, uv.getY(i) * 2.6 + 0.45);
    const m = new THREE.Mesh(pane, heldGlass());
    m.add(new THREE.LineLoop(new THREE.BufferGeometry().setFromPoints(shape.getPoints()), new THREE.LineBasicMaterial({ color: 0x7d97a4, fog: false })));
    m.rotation.set(-0.15, 0.25, -0.2);
    return m;
  },
  standing: () => {
    const g = new THREE.Group();
    g.add(box(0.24, 0.36, 0.02, M.brass));
    put(new THREE.Mesh(new THREE.PlaneGeometry(0.2, 0.32), heldGlass()), 0, 0, 0.012, g);
    return g;
  },
  salt: () => cyl(0.05, 0.07, 0.13, M.page, 8),
  medkit: () => { const g = new THREE.Group(); g.add(box(0.2, 0.14, 0.09, M.page), box(0.09, 0.03, 0.1, M.blood), box(0.03, 0.09, 0.1, M.blood)); return g; },
  trap: () => { const t = trapModel(); t.scale.setScalar(0.3); return t; },
  fakeDoor: () => { const d = box(0.16, 0.26, 0.03, M.wood); return d; },
  glue: () => cyl(0.03, 0.06, 0.18, lam(0xbfd8e6), 8),
  dagger: () => { const g = new THREE.Group(); put(box(0.03, 0.3, 0.012, M.silver), 0, 0.14, 0, g); put(box(0.11, 0.02, 0.03, M.brass), 0, -0.01, 0, g); put(cyl(0.015, 0.018, 0.11, M.leather, 6), 0, -0.07, 0, g); return g; },
};
export const heldModel = (key) => (HELD[key] ? HELD[key]() : new THREE.Group());

/** What a killer sees of itself: a hand and what it carries. */
export function clawModel(cls) {
  const g = new THREE.Group();
  const mat = cls === 'butcher' ? M.flesh : cls === 'phantom' ? M.shroud : cls === 'doppelganger' ? M.dark : M.pale;
  const arm = put(cyl(0.035, 0.05, 0.4, mat, 8), 0, -0.12, 0.14, g);
  arm.rotation.x = -0.9;
  if (cls === 'butcher') {
    put(box(0.075, 0.09, 0.08, mat), 0, 0.04, -0.03, g);
    put(box(0.02, 0.32, 0.2, M.steel), 0, 0.16, -0.08, g);
  } else {
    // A long, bent hand: palm, then fingers of two joints ending in points.
    put(sphere(0.052, mat, 0.95, 0.75, 1.1), 0, 0.035, -0.02, g);
    for (let i = 0; i < 5; i++) {
      const thumb = i === 4, finger = new THREE.Group();
      finger.position.set(thumb ? -0.05 : -0.036 + i * 0.024, thumb ? 0.03 : 0.06, thumb ? -0.02 : -0.045);
      finger.rotation.set(thumb ? -0.7 : -0.55 - (i % 2) * 0.12, 0, thumb ? 0.75 : (1.5 - i) * 0.13);
      const length = thumb ? 0.09 : 0.115 + (i === 1 || i === 2 ? 0.02 : 0);
      put(cyl(0.008, 0.011, length, mat, 6), 0, length / 2, 0, finger);
      const tip = new THREE.Group();
      tip.position.y = length;
      tip.rotation.x = -0.85;
      put(cyl(0.001, 0.008, length * 1.1, M.dark, 6), 0, length * 0.55, 0, tip);
      finger.add(tip);
      g.add(finger);
    }
  }
  return g;
}

export function setLayer(root, layer) {
  root.traverse((o) => o.layers.set(layer));
  return root;
}

export function disposeModel(root) {
  root.traverse((o) => { if (o.geometry) o.geometry.dispose(); });
}
