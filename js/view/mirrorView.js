// Real reflections. Killers are drawn on a layer the player's own eyes skip and mirrors don't.
import * as THREE from 'three';
import { Reflector } from '../../vendor/three/Reflector.js';
import { CONFIG } from '../config.js';
import { box } from './house.js';

export const LAYER = {
  WORLD: 0,
  KILLER: 1, // true killer bodies: seen in mirrors, and directly only by killers
  DIRECT: 2, // disguises and the Phantom's outline: seen directly, never in mirrors
  SELF: 3, // the player's own body: only ever seen in mirrors
  HAND: 4, // what the player holds: only ever seen directly
};

const LIVE_MIRRORS = 3; // how many nearby mirrors re-render each frame
const LIVE_RANGE = 24;

const MirrorShader = {
  name: 'MirrorShader',
  uniforms: {
    color: { value: null }, tDiffuse: { value: null }, textureMatrix: { value: null },
    live: { value: 1 }, fogColor2: { value: new THREE.Color(0x050507) },
  },
  vertexShader: /* glsl */`
    uniform mat4 textureMatrix;
    varying vec4 vUvP;
    varying vec3 vPos;
    varying float vDepth;
    void main() {
      vUvP = textureMatrix * vec4(position, 1.0);
      vPos = position;
      vec4 mv = modelViewMatrix * vec4(position, 1.0);
      vDepth = -mv.z;
      gl_Position = projectionMatrix * mv;
    }`,
  fragmentShader: /* glsl */`
    uniform vec3 color;
    uniform vec3 fogColor2;
    uniform sampler2D tDiffuse;
    uniform float live;
    varying vec4 vUvP;
    varying vec3 vPos;
    varying float vDepth;
    void main() {
      vec3 silver = vec3(0.045, 0.055, 0.068) + 0.03 * smoothstep(0.35, 0.0, abs(fract((vPos.x + vPos.y) * 0.35) - 0.5));
      vec3 seen = texture2DProj(tDiffuse, vUvP).rgb;
      // Old glass: a touch cold and a touch bright, so reflections read in the dark.
      seen = seen * vec3(1.12, 1.2, 1.3) * color + vec3(0.006, 0.009, 0.013);
      vec3 c = mix(silver, seen, live);
      c = mix(c, fogColor2, smoothstep(12.0, 34.0, vDepth) * 0.85);
      gl_FragColor = vec4(c, 1.0);
    }`,
};

const frameMat = new THREE.MeshLambertMaterial({ color: 0x8d7440 });
const backMat = new THREE.MeshLambertMaterial({ color: 0x1a1412 });
const standMat = new THREE.MeshLambertMaterial({ color: 0x2c2d31 });

function shardShape(w, h) {
  const s = new THREE.Shape();
  const p = [[-0.1, 0.5], [0.22, 0.34], [0.5, 0.06], [0.3, -0.36], [-0.04, -0.5], [-0.42, -0.2], [-0.5, 0.2]];
  p.forEach(([x, y], i) => (i ? s.lineTo(x * w, y * h) : s.moveTo(x * w, y * h)));
  return new THREE.ShapeGeometry(s);
}

function archShape(w, h) {
  const s = new THREE.Shape();
  const spring = h / 2 - w * 0.28;
  s.moveTo(-w / 2, -h / 2);
  s.lineTo(w / 2, -h / 2);
  s.lineTo(w / 2, spring);
  s.absellipse(0, spring, w / 2, w * 0.28, 0, Math.PI, false);
  s.lineTo(-w / 2, -h / 2);
  return new THREE.ShapeGeometry(s, 20);
}

function frameFor(kind, w, h) {
  const g = new THREE.Group();
  if (kind === 'shard') {
    const back = new THREE.Mesh(shardShape(w * 1.12, h * 1.1), backMat);
    back.position.z = -0.012;
    g.add(back);
    const flip = back.clone();
    flip.rotation.y = Math.PI;
    flip.position.z = -0.014;
    g.add(flip);
    const post = new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.03, 0.95, 6), standMat);
    post.position.set(0, -0.88, -0.03);
    g.add(post);
    const foot = new THREE.Mesh(new THREE.CylinderGeometry(0.2, 0.24, 0.04, 8), standMat);
    foot.position.set(0, -1.33, -0.03);
    g.add(foot);
    return g;
  }
  const t = kind === 'great' ? 0.24 : 0.09;
  g.add(box(w + t * 2, h + t, 0.05, backMat, 0, 0, -0.05));
  g.add(box(t, h + t, 0.12, frameMat, -w / 2 - t / 2, 0, 0));
  g.add(box(t, h + t, 0.12, frameMat, w / 2 + t / 2, 0, 0));
  g.add(box(w + t * 2, t, 0.12, frameMat, 0, -h / 2 - t / 2, 0));
  g.add(box(w + t * 2, t, 0.12, frameMat, 0, h / 2 + t / 2, 0));
  if (kind === 'standing') for (const x of [-w / 2, w / 2]) g.add(box(0.08, 0.08, 0.7, standMat, x, -h / 2 - 0.1, 0));
  if (kind === 'great') {
    // Fill the corners above the arch.
    const s = new THREE.Shape();
    const spring = h / 2 - w * 0.28;
    s.moveTo(-w / 2, spring);
    s.absellipse(0, spring, w / 2, w * 0.28, Math.PI, 0, true);
    s.lineTo(w / 2, h / 2 + 0.02);
    s.lineTo(-w / 2, h / 2 + 0.02);
    const top = new THREE.Mesh(new THREE.ShapeGeometry(s, 24), frameMat);
    top.position.z = 0.02;
    g.add(top);
  }
  return g;
}

const HEIGHT = { shard: 1.38, standing: 1.2, great: 1.72 };

export class MirrorView {
  constructor(scene) {
    this.scene = scene;
    this.items = new Map();
    this.depth = 0;
    this.quality = 1;
  }

  add(id, kind, x, z, yaw) {
    const { width, height } = CONFIG.mirror[kind];
    const geometry = kind === 'shard' ? shardShape(width, height)
      : kind === 'great' ? archShape(width, height) : new THREE.PlaneGeometry(width, height);
    const res = Math.round((kind === 'shard' ? 320 : kind === 'great' ? 900 : 640) * this.quality);
    const glass = new Reflector(geometry, {
      textureWidth: res, textureHeight: res, color: 0xffffff, clipBias: 0.002, multisample: 2, shader: MirrorShader,
    });
    const item = { id, kind, glass, group: new THREE.Group(), live: false, cursed: false };
    const draw = glass.onBeforeRender;
    glass.onBeforeRender = (renderer, scene, camera) => {
      const u = glass.material.uniforms;
      // A mirror inside a reflection stays flat silver. Without this, two mirrors facing
      // each other (the passage setup) would keep re-rendering one another.
      const show = this.depth === 0 && item.live;
      u.live.value = show ? 1 : 0;
      glass.material.uniformsNeedUpdate = true;
      if (!show) return;
      this.depth++;
      const eye = glass.getReflectionCamera(camera);
      eye.layers.mask = this.maskFor(item);
      draw.call(glass, renderer, scene, camera);
      this.depth--;
    };
    item.group.add(glass, frameFor(kind, width, height));
    item.group.position.set(x, HEIGHT[kind], z);
    item.group.rotation.y = yaw + Math.PI; // glass looks along local +z, yaw 0 faces -z
    this.scene.add(item.group);
    this.items.set(id, item);
    return item;
  }

  // A cursed mirror looks perfectly normal. It simply leaves the killers out.
  maskFor(item) {
    let mask = (1 << LAYER.WORLD) | (1 << LAYER.SELF);
    if (!item.cursed) mask |= 1 << LAYER.KILLER;
    return mask;
  }

  remove(id) {
    const item = this.items.get(id);
    if (!item) return;
    this.scene.remove(item.group);
    item.glass.geometry.dispose();
    item.glass.dispose();
    this.items.delete(id);
  }

  sync(state) {
    const g = state.greatMirror;
    if (!this.items.has('great')) this.add('great', 'great', g.x, g.z, g.yaw);
    const seen = new Set(['great']);
    for (const m of state.mirrors) {
      seen.add(m.id);
      const item = this.items.get(m.id) || this.add(m.id, m.kind, m.x, m.z, m.yaw);
      item.cursed = m.cursed;
    }
    for (const id of [...this.items.keys()]) if (!seen.has(id)) this.remove(id);
  }

  /** Chooses which mirrors are worth re-rendering this frame. */
  prepare(camera) {
    const eye = camera.position;
    const look = new THREE.Vector3();
    camera.getWorldDirection(look);
    const ranked = [];
    for (const item of this.items.values()) {
      item.live = false;
      const p = item.group.position;
      const dx = p.x - eye.x, dz = p.z - eye.z;
      const dist = Math.hypot(dx, dz);
      const r = item.group.rotation.y;
      const facing = -(dx * Math.sin(r) + dz * Math.cos(r)); // positive when we are in front of the glass
      const ahead = dx * look.x + dz * look.z;
      if (dist > LIVE_RANGE || facing <= 0.02 || ahead < -2.5) continue;
      ranked.push({ item, score: dist / (item.kind === 'great' ? 2 : item.kind === 'standing' ? 1.4 : 1) });
    }
    ranked.sort((a, b) => a.score - b.score);
    for (const r of ranked.slice(0, LIVE_MIRRORS)) r.item.live = true;
  }

  clear() {
    for (const id of [...this.items.keys()]) this.remove(id);
  }
}
