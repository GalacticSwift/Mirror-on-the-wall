// Starts the page: menu, pause, shop and results around one Game.
import * as THREE from 'three';
import { CONFIG } from './config.js';
import { createMansion, roomAt } from './sim/map.js';
import { Game } from './view/game.js';
import { Post } from './view/post.js';
import { Input } from './view/input.js';
import { Sound } from './view/audio.js';
import { Hud } from './view/hud.js';
import { PuzzleUi } from './view/puzzleUi.js';
import { buildZone } from './view/house.js';
import { MirrorView, LAYER } from './view/mirrorView.js';
import * as models from './view/models.js';

const $ = (id) => document.getElementById(id);
const canvas = $('view');

// Remembered choices are a convenience; the game works without them.
const saved = (() => { try { return JSON.parse(localStorage.getItem('motw') || '{}'); } catch { return {}; } })();
const save = () => { try { localStorage.setItem('motw', JSON.stringify(saved)); } catch { /* private window */ } };
const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
const pick = {
  side: saved.side === 'killer' ? 'killer' : 'survivor',
  survivor: CONFIG.survivors[saved.survivor] ? saved.survivor : 'seer',
  killer: CONFIG.killers[saved.killer] ? saved.killer : 'phantom',
  minutes: CONFIG.match.lengthsMinutes.includes(saved.minutes) ? saved.minutes : CONFIG.match.defaultMinutes,
};

let renderer;
try {
  renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance' });
} catch {
  $('loading').textContent = 'This game needs WebGL, which this browser has turned off.';
  throw new Error('WebGL unavailable');
}
const post = new Post(renderer);
const input = new Input(canvas);
const sound = new Sound();
const hud = new Hud();
const puzzleUi = new PuzzleUi((index, action) => { game.queue.puzzle = { index, action }; sound.play('click'); });
const game = new Game({ renderer, post, input, sound, hud, puzzleUi, onOver: showResults, onShop: setShop });

let mode = 'menu'; // 'menu' | 'play' | 'pause' | 'results'
let quality = Math.min(devicePixelRatio || 1, 1.5);

function resize() {
  renderer.setPixelRatio(quality);
  renderer.setSize(innerWidth, innerHeight, false);
  post.setSize(innerWidth, innerHeight, quality);
  for (const cam of [game.camera, menu.camera]) {
    cam.aspect = innerWidth / innerHeight;
    cam.fov = innerWidth < innerHeight ? 88 : 74;
    cam.updateProjectionMatrix();
  }
}

// --- menu ---------------------------------------------------------------------
// The picture behind the menu is the game's own idea: an empty room, and someone in the glass.

const menu = {
  camera: new THREE.PerspectiveCamera(74, 1, 0.05, 90),
  build() {
    const map = createMansion();
    this.scene = new THREE.Scene();
    this.scene.fog = new THREE.FogExp2(0x050507, 0.05);
    this.scene.background = new THREE.Color(0x050507);
    const zone = buildZone({ id: 'mansion', kind: 'mansion', grid: map.grid }, map, roomAt);
    this.scene.add(zone.group, new THREE.HemisphereLight(0x6f7f94, 0x1c1613, 0.55));
    const g = map.greatMirror;
    this.front = { x: -Math.sin(g.yaw), z: -Math.cos(g.yaw) };
    this.side = { x: Math.cos(g.yaw), z: -Math.sin(g.yaw) };
    this.g = g;
    const near = zone.sconces.map((k) => ({ k, d: Math.hypot(k.x - g.x, k.z - g.z) })).sort((a, b) => a.d - b.d).slice(0, 4);
    for (const { k } of near) {
      const l = new THREE.PointLight(0xffa04c, 10, 12, 1.7);
      l.position.set(k.x, k.y, k.z);
      this.scene.add(l);
    }
    this.lamp = new THREE.PointLight(0xffc58a, 14, 12, 1.6);
    this.scene.add(this.lamp);
    this.mirrors = new MirrorView(this.scene);
    this.mirrors.add('great', 'great', g.x, g.z, g.yaw);
    this.figure = new THREE.Group();
    this.scene.add(this.figure);
  },
  show() {
    this.figure.clear();
    const cls = pick[pick.side];
    this.model = pick.side === 'killer' ? models.killerModel(cls) : models.survivorModel(cls);
    models.setLayer(this.model, LAYER.KILLER);
    this.figure.add(this.model);
    this.arrive = 0;
  },
  draw(dt, t) {
    const { g, front, side, camera } = this;
    // Stand back from the glass, a little to one side, so the mirror sits right of the menu.
    const wide = innerWidth > innerHeight;
    const sway = reduced ? 0 : Math.sin(t * 0.22) * 0.18;
    const back = wide ? 4.3 : 5.2, off = 0.5 + sway;
    camera.position.set(g.x + front.x * back + side.x * off, 1.62, g.z + front.z * back + side.z * off);
    camera.lookAt(g.x + side.x * (wide ? 2.0 : 0), wide ? 1.6 : 0.4, g.z + side.z * (wide ? 2.0 : 0));
    camera.layers.mask = (1 << LAYER.WORLD) | (1 << LAYER.DIRECT);
    camera.updateMatrixWorld();
    this.arrive = Math.min(1, this.arrive + dt * 1.4);
    // It stands beside the viewer, close to the glass, seen only in the reflection.
    this.figure.position.set(g.x + front.x * 2.5 - side.x * 0.2, 0, g.z + front.z * 2.5 - side.z * 0.2);
    this.figure.rotation.y = g.yaw + Math.PI + Math.sin(t * 0.5) * 0.08;
    models.animateFigure(this.model, 0, t);
    this.model.position.y = this.model.userData.bob || 0;
    this.lamp.position.set(g.x + front.x * 1.5 - side.x * 1.4, 2.1, g.z + front.z * 1.5 - side.z * 1.4);
    this.lamp.intensity = 13 * this.arrive * (1 + Math.sin(t * 9) * 0.04);
    this.mirrors.prepare(camera);
    const u = post.uniforms;
    u.time.value = t;
    for (const k of ['distort', 'pulse', 'voice', 'hurt', 'blur', 'ghost', 'hunter']) u[k].value = 0;
    u.fade.value = 0.35 + 0.65 * this.arrive;
    post.render(this.scene, camera);
  },
};

function radios(root, name, options, current, onPick) {
  root.querySelectorAll('.pick').forEach((n) => n.remove());
  for (const [value, label] of options) {
    const l = document.createElement('label');
    l.className = 'pick';
    const i = document.createElement('input');
    i.type = 'radio';
    i.name = name;
    i.value = value;
    i.checked = String(value) === String(current);
    i.addEventListener('change', () => { sound.play('click'); onPick(value); });
    const s = document.createElement('span');
    s.textContent = label;
    l.append(i, s);
    root.append(l);
  }
}

const SURVIVOR_TEXT = {
  seer: 'Finds killers. Briefly shows both of them on the map.',
  scavenger: 'Works tasks 35% faster and can sense the nearest hidden body part.',
  vigilante: 'Guards the relic. Shoves a killer to stun them for 2 seconds.',
  warden: 'Traps and fake doors cost half. Can seal the base for 8 seconds.',
};
const KILLER_TEXT = {
  phantom: 'The fastest. Dashes straight through walls.',
  butcher: 'Hits hardest. Works up a five-second frenzy.',
  banshee: 'Screams to reveal survivors nearby and blur their sight.',
  doppelganger: 'Wears a survivor\'s face for ten seconds.',
};

function drawMenu() {
  document.body.classList.toggle('killer', pick.side === 'killer');
  const set = pick.side === 'killer' ? CONFIG.killers : CONFIG.survivors;
  $('classes-legend').textContent = pick.side === 'killer' ? 'Killer' : 'Survivor';
  radios($('sides'), 'side', [['survivor', 'Survivor'], ['killer', 'Killer']], pick.side, (v) => { pick.side = v; drawMenu(); $('sides').querySelector(':checked').focus(); });
  radios($('classes'), 'cls', Object.entries(set).map(([k, c]) => [k, c.name]), pick[pick.side], (v) => { pick[pick.side] = v; detail(); });
  radios($('lengths'), 'len', CONFIG.match.lengthsMinutes.map((m) => [m, `${m} minutes`]), pick.minutes, (v) => { pick.minutes = v; remember(); });
  detail();
}

function detail() {
  const cls = pick[pick.side], c = (pick.side === 'killer' ? CONFIG.killers : CONFIG.survivors)[cls];
  $('class-detail').innerHTML = pick.side === 'killer'
    ? `<p>${KILLER_TEXT[cls]}</p><ul>${Object.values(c.parts).map((p) => `<li><b>${p.name}</b> lost: ${p.effect.toLowerCase()}</li>`).join('')}</ul>`
    : `<p>${SURVIVOR_TEXT[cls]}</p><ul><li><b>${c.ability.name}</b> recharges in ${c.ability.cooldown} seconds</li></ul>`;
  menu.show();
  remember();
}

function remember() {
  Object.assign(saved, pick);
  save();
}

// --- modes ----------------------------------------------------------------------

function setMode(next) {
  mode = next;
  $('menu').hidden = next !== 'menu';
  $('pause').hidden = next !== 'pause';
  $('results').hidden = next !== 'results';
  $('hud').hidden = next === 'menu';
  input.enabled = next === 'play' && !game.shopOpen && !puzzleUi.open;
  sound.duck(next === 'pause');
  if (next !== 'play') input.release();
}

function play(seed) {
  sound.start();
  document.activeElement?.blur();
  document.body.classList.toggle('killer', pick.side === 'killer');
  game.calm = $('calm').checked;
  $('shop').hidden = true;
  game.start({ side: pick.side, cls: pick[pick.side], minutes: pick.minutes, seed: seed ?? Math.floor(Math.random() * 1e9) });
  game.toggleMap(false);
  setMode('play');
  input.capture();
}

function pause() {
  if (mode !== 'play') return;
  if (game.shopOpen) setShop(false);
  setMode('pause');
}

function resume() {
  setMode('play');
  if (input.enabled) input.capture();
}

function setShop(on) {
  game.shopOpen = on;
  $('shop').hidden = !on;
  if (on) {
    hud.shop(game.state, game.me, 'Click, or press a number. The match keeps running.');
    input.enabled = false;
    input.release();
  } else if (mode === 'play') {
    input.enabled = true;
    input.capture();
  }
}

function showResults(state, me) {
  if (puzzleUi.open) puzzleUi.hide();
  game.toggleMap(false);
  $('shop').hidden = true;
  game.shopOpen = false;
  hud.results(state, me);
  setMode('results');
  $('again').focus();
}

function toMenu() {
  game.stop();
  game.toggleMap(false);
  $('shop').hidden = true;
  game.shopOpen = false;
  drawMenu();
  setMode('menu');
}

input.onUnlock = () => { if (input.enabled) pause(); };
input.onKey = (code) => {
  if (code === 'Escape') {
    if (mode === 'pause') resume();
    else if (game.shopOpen) setShop(false);
    else if (puzzleUi.open) game.closePuzzle();
    else pause();
    return true;
  }
  return mode === 'play' && game.key(code);
};
addEventListener('blur', () => { if (mode === 'play' && input.locked) pause(); });
addEventListener('resize', resize);

$('play').addEventListener('click', () => play());
$('again').addEventListener('click', () => play());
$('to-menu').addEventListener('click', toMenu);
$('quit').addEventListener('click', toMenu);
$('resume').addEventListener('click', resume);
$('shop').addEventListener('click', (e) => {
  if (e.target.closest('[data-close]')) return setShop(false);
  const b = e.target.closest('[data-buy]');
  if (b) game.queue.buy = b.dataset.buy;
});
$('puzzle').querySelector('[data-close]').addEventListener('click', () => game.closePuzzle());
$('calm').checked = saved.calm ?? reduced;
$('calm').addEventListener('change', () => { saved.calm = $('calm').checked; save(); });
$('sens').value = saved.sens ?? 1;
$('volume').value = saved.volume ?? 0.8;
const settings = () => {
  input.sensitivity = 0.0022 * Number($('sens').value);
  sound.setVolume(Number($('volume').value));
  saved.sens = Number($('sens').value);
  saved.volume = Number($('volume').value);
};
settings();
for (const id of ['sens', 'volume']) $(id).addEventListener('input', () => { settings(); save(); });
$('controls').innerHTML = [
  ['W A S D', 'Move'], ['Mouse', 'Look'], ['Shift', 'Sprint (survivors)'], ['Hold E', 'Work, read, destroy, lift, sabotage'],
  ['Click', 'Attack, or use the selected item'], ['1 to 8', 'Choose an item'], ['Q', 'Ability'], ['Tab', 'Map'],
  ['B', 'Shop, in the base'], ['V', 'Speak (killers)'], ['Esc', 'Pause'],
].map(([k, v]) => `<dt><kbd>${k}</kbd></dt><dd>${v}</dd>`).join('');

// --- loop ---------------------------------------------------------------------------

let before = performance.now();
let slow = 0;
function loop(now) {
  requestAnimationFrame(loop);
  const dt = Math.min(0.1, (now - before) / 1000);
  before = now;
  if (mode === 'menu') menu.draw(dt, now / 1000);
  else {
    game.frame(dt, mode === 'pause' || !game.running);
    // Trade sharpness for smoothness if this machine is struggling.
    slow = dt > 1 / 38 ? slow + 1 : Math.max(0, slow - 0.5);
    if (slow > 90 && quality > 0.6) {
      quality = Math.max(0.6, quality * 0.8);
      slow = 0;
      resize();
    }
  }
}

menu.build();
drawMenu();
resize();
setMode('menu');
requestAnimationFrame(loop);
$('loading').classList.add('done');

// For testing from the browser console.
window.game = game;
window.startMatch = (options = {}) => {
  for (const k of ['side', 'survivor', 'killer', 'minutes']) if (options[k]) pick[k] = options[k];
  play(options.seed);
};
