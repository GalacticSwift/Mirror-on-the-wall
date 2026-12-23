// Runs one match: feeds input to the back end, then draws and sounds out whatever comes back.
import * as THREE from 'three';
import { CONFIG } from '../config.js';
import { createMatch, step } from '../sim/world.js';
import { createBots } from '../sim/bots/index.js';
import { getActor, isStunned, isWeakened } from '../sim/state.js';
import { currentInteraction } from '../sim/interact.js';
import { mirrorPose, mirrorView } from '../sim/mirrors.js';
import { itemPose } from '../sim/items.js';
import { partPose, isDisguised, showsOutline, sightRange } from '../sim/killers.js';
import { warningFor, hears } from '../sim/senses.js';
import { roomAt } from '../sim/map.js';
import { buildZone, stirDoors, WALL_HEIGHT } from './house.js';
import { MirrorView, LAYER } from './mirrorView.js';
import { MapView } from './mapView.js';
import { Hud, clock, didWin } from './hud.js';
import * as models from './models.js';

const EYE = { survivor: 1.62, killer: 1.95 };
const STRIDE = { survivor: 1.55, killer: 1.75 };
const BIT = (...layers) => layers.reduce((m, l) => m | (1 << l), 0);
const lerp = (a, b, t) => a + (b - a) * t;
const lerpAngle = (a, b, t) => a + Math.atan2(Math.sin(b - a), Math.cos(b - a)) * t;
const esc = (s) => String(s).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
const PLACEABLE = ['shard', 'standing', 'trap', 'fakeDoor'];

export class Game {
  constructor({ renderer, post, input, sound, hud, puzzleUi, onOver, onShop }) {
    Object.assign(this, { renderer, post, input, sound, hud, puzzleUi, onOver, onShop });
    this.camera = new THREE.PerspectiveCamera(74, 1, 0.05, 90);
    this.map = new MapView(document.getElementById('map'));
    this.state = null;
    this.running = false;
    this.calm = false;
    sound.onBeat = (near) => { this.beat = 0.4 + 0.6 * near; };
  }

  start({ side, cls, minutes, seed }) {
    this.stop();
    this.state = createMatch({ seed, lengthMinutes: minutes, player: { side, cls } });
    this.bots = createBots(this.state);
    this.me = getActor(this.state, this.state.playerId);
    this.subject = this.me;
    this.scene = new THREE.Scene();
    this.scene.fog = new THREE.FogExp2(0x050507, 0.06);
    this.scene.background = new THREE.Color(0x050507);
    this.zones = new Map();
    this.actors = new Map();
    this.things = new Map();
    this.previous = new Map();
    this.queue = {};
    this.acc = 0;
    this.clock = 0;
    this.beat = 0;
    this.kick = 0;
    this.hurt = 0;
    this.voice = 0;
    this.shopOpen = false;
    this.mapOpen = false;
    this.overAt = 0;
    this.sawKiller = false;
    this.fade = 0;
    this.steps = new Map();
    this.buildLights();
    this.hud.reset();
    this.input.yaw = this.me.yaw;
    this.input.pitch = 0;
    this.remember();
    this.running = true;
    this.sound.play('start');
  }

  stop() {
    if (!this.scene) return;
    this.running = false;
    this.mirrors?.clear();
    this.scene.traverse((o) => { if (o.geometry) o.geometry.dispose(); });
    this.scene = null;
    this.state = null;
    this.puzzleUi.hide();
  }

  buildLights() {
    const killer = this.me.side === 'killer';
    this.ambient = new THREE.HemisphereLight(killer ? 0xa87a78 : 0x8c98ac, killer ? 0x4a2c2a : 0x40352e, killer ? 2.4 : 1.5);
    this.lantern = new THREE.PointLight(killer ? 0xff8a70 : 0xffc58a, killer ? 7 : 13, killer ? 12 : 11, 1.7);
    this.scene.add(this.ambient, this.lantern);
    this.candles = Array.from({ length: 6 }, () => {
      const l = new THREE.PointLight(0xffa04c, 0, 11, 1.6);
      this.scene.add(l);
      return l;
    });
    this.hand = new THREE.Group();
    this.scene.add(this.hand);
    this.ghost = new THREE.Group();
    this.scene.add(this.ghost);
    this.mirrors = new MirrorView(this.scene);
  }

  // --- one frame -----------------------------------------------------------

  frame(dt, paused) {
    if (!this.state) return;
    const s = this.state;
    if (!paused) {
      this.acc = Math.min(this.acc + dt, 0.2);
      while (this.acc >= CONFIG.step) {
        this.acc -= CONFIG.step;
        this.remember();
        const commands = s.phase === 'over' ? {} : this.bots.commands(s, CONFIG.step);
        commands[this.me.id] = { ...this.input.command(this.me), ...this.queue };
        this.beforeStep(commands[this.me.id]);
        this.queue = {};
        step(s, commands, CONFIG.step);
        for (const e of s.events) this.onEvent(e);
        if (s.phase === 'over' && !this.overAt) this.overAt = this.clock + 2.2;
      }
      this.clock += dt;
    }
    this.draw(paused ? 0 : dt, Math.min(1, this.acc / CONFIG.step));
    if (this.overAt && this.clock > this.overAt) {
      this.overAt = 0;
      this.running = false;
      this.onOver(s, this.me);
    }
  }

  remember() {
    for (const a of this.state.actors) this.previous.set(a.id, { x: a.x, z: a.z, yaw: a.yaw, zone: a.zone });
  }

  // Turns presses that mean different things at different times into the right command.
  beforeStep(c) {
    const { state: s, me } = this;
    if (s.phase === 'placement' && me.side === 'killer') {
      const left = this.unplaced();
      if (c.action && left.length) c.place = left[0];
      c.action = false;
    }
    if (me.status === 'dead' && c.action) this.spectateNext();
  }

  unplaced() {
    return Object.keys(CONFIG.killers[this.me.cls].parts).filter((t) => !this.state.parts.some((p) => p.ownerId === this.me.id && p.type === t));
  }

  /** Keys the game itself handles. Returns true when used up. */
  key(code) {
    const { state: s, me } = this;
    if (!s) return false;
    if (code === 'Tab' || code === 'KeyM') { this.toggleMap(); return true; }
    if (me.status === 'purgatory') {
      if (code === 'KeyE') { this.togglePuzzle(); return true; }
      return false;
    }
    if (s.phase === 'placement' && me.side === 'killer') {
      if (code.startsWith('Digit')) {
        const type = Object.keys(CONFIG.killers[me.cls].parts)[Number(code.slice(5)) - 1];
        if (type && this.unplaced().includes(type)) this.queue.place = type;
        return true;
      }
      if (code === 'Enter') { this.queue.ready = true; return true; }
    }
    if (code === 'KeyB' && me.side === 'survivor') {
      if (this.shopOpen) this.onShop(false);
      else if (Hud.canShop(s, me)) this.onShop(true);
      else { this.hud.message('You can only shop in the base.'); this.sound.play('deny'); }
      return true;
    }
    if (this.shopOpen && code.startsWith('Digit')) {
      const k = CONFIG.itemOrder[Number(code.slice(5)) - 1];
      if (k) this.queue.buy = k;
      return true;
    }
    return false;
  }

  toggleMap(on = !this.mapOpen) {
    this.mapOpen = on;
    document.getElementById('map').hidden = !on;
  }

  togglePuzzle() {
    if (this.puzzleUi.open) return this.closePuzzle();
    const i = this.nearPedestal();
    if (i < 0 || this.me.purgatory.puzzles[i].solved) return;
    this.puzzleUi.show(i);
    this.input.enabled = false;
    this.input.release();
  }

  closePuzzle() {
    this.puzzleUi.hide();
    this.input.enabled = true;
    this.input.capture();
  }

  nearPedestal() {
    const { me, state: s } = this;
    const zone = s.zones[me.zone];
    if (!me.purgatory || !zone?.pedestals) return -1;
    let best = -1, bestD = CONFIG.purgatory.pedestalReach * 0.8;
    zone.pedestals.forEach((p, i) => {
      const d = Math.hypot(p.x - me.x, p.z - me.z);
      const facing = Math.cos(Math.atan2(-(p.x - me.x), -(p.z - me.z)) - this.input.yaw);
      if (d < bestD && facing > 0.4) { best = i; bestD = d; }
    });
    return best;
  }

  spectateNext() {
    const alive = this.state.actors.filter((a) => a.side === 'survivor' && a.status === 'alive');
    if (alive.length) this.subject = alive[(alive.indexOf(this.subject) + 1) % alive.length];
  }

  // --- events ----------------------------------------------------------------

  onEvent(e) {
    const { state: s, me, sound, hud } = this;
    const mine = e.actorId === me.id, onMe = e.targetId === me.id;
    const survivor = me.side === 'survivor';
    const at = this.hearing(e);
    const place = () => { const r = e.x !== undefined && roomAt(s.map, e.x, e.z); return r ? `the ${r.name.replace(/^the /i, '')}` : 'a corridor'; };
    const who = (id) => { const a = getActor(s, id); return a ? (a.side === 'survivor' ? CONFIG.survivors : CONFIG.killers)[a.cls].name : 'Someone'; };
    const say = (text, tone) => hud.message(text, tone);
    const cue = (name, floor = 0) => sound.play(name, Math.max(floor, at.level), at.pan);
    switch (e.type) {
      case 'swing': cue('swing', mine ? 0.8 : 0); if (mine) this.kick = 1; break;
      case 'hit':
        cue('hit', mine || onMe ? 1 : 0);
        if (onMe) this.hurt = 1;
        if (mine) say(`You hit the ${who(e.targetId)}`, 'good');
        break;
      case 'down':
        cue('down', 0.35);
        if (onMe) this.input.yaw = me.yaw; // purgatory has its own way in
        if (onMe || (mine && survivor)) say('You are in purgatory. Solve every puzzle to return.', 'bad');
        else say(`The ${who(survivor ? e.targetId || e.actorId : e.targetId || e.actorId)} fell in ${place()}`, survivor ? 'bad' : 'good');
        break;
      case 'revive':
        sound.play('revive', 0.8);
        say(mine || onMe ? 'You are back in the base' : `The ${who(e.actorId)} escaped purgatory`, survivor ? 'good' : 'bad');
        if (mine || onMe) { this.input.yaw = me.yaw; if (this.puzzleUi.open) this.closePuzzle(); }
        break;
      case 'death':
        sound.play('death', 0.8);
        say(mine || onMe ? 'You are dead. Click to follow another survivor.' : `The ${who(e.actorId)} is dead`, survivor ? 'bad' : 'good');
        if (mine || onMe) { if (this.puzzleUi.open) this.closePuzzle(); this.spectateNext(); }
        break;
      case 'stun': {
        cue('stun', mine || onMe ? 0.9 : 0);
        const target = e.targetId || e.actorId;
        if (target === me.id) { this.hurt = 0.7; say('You are stunned', 'bad'); } else if (mine) say(`You stunned the ${who(target)}`, 'good');
        break;
      }
      case 'itemUsed': if (mine) { this.kick = 1; if (e.item === 'medkit') sound.play('task', 0.7); } break;
      case 'itemFailed': case 'buyFailed':
        if (mine) { sound.play('deny'); if (e.reason) { say(e.reason); hud.shop(s, me, e.reason); } }
        break;
      case 'bought': if (mine) { sound.play(CONFIG.mirror[e.item] ? 'crack' : 'coin', 0.8); hud.shop(s, me, `${CONFIG.items[e.item].name} added`); } break;
      case 'mirrorPlaced': cue('mirror', mine ? 0.8 : 0); if (!mine && survivor) say(`The ${who(e.actorId)} set a mirror in ${place()}`, 'mirror'); break;
      case 'mirrorCursed': cue('curse', mine ? 0.8 : 0); if (mine) say('That mirror no longer shows you', 'good'); break;
      case 'mirrorCleansed': cue('cleanse', mine ? 0.8 : 0); if (mine) say('The glass is honest again', 'mirror'); break;
      case 'greatSabotaged': sound.play('crack', 1); say('The Great Mirror cracks', survivor ? 'bad' : 'good'); break;
      case 'greatRepaired': sound.play('cleanse', 0.8); say('The Great Mirror is mended a little', 'mirror'); break;
      case 'passageUsed': cue('passage', mine ? 1 : 0); if (mine) this.input.yaw = me.yaw; break;
      case 'partPlaced': if (mine) sound.play('place'); break;
      case 'partAttacked':
        if (e.ownerId === me.id) { sound.play('partHurt'); say(`Someone is destroying your ${this.partName(e.partId)}!`, 'bad'); }
        break;
      case 'partDestroyed': {
        cue('partGone', e.ownerId === me.id ? 1 : 0.25);
        const owner = getActor(s, e.ownerId), part = CONFIG.killers[owner.cls].parts[e.part];
        say(e.ownerId === me.id ? `Your ${part.name} is gone. ${part.effect}.` : `The ${CONFIG.killers[owner.cls].name}'s ${part.name} is destroyed. ${part.effect}.`, survivor ? 'good' : 'bad');
        break;
      }
      case 'bookRead': sound.play('book', 0.9); say(survivor ? `The killers are weakened for ${CONFIG.book.weaken} seconds` : 'The book has been read. Your powers fail.', survivor ? 'good' : 'bad'); break;
      case 'bookReturned': say(`The satanic book lies in ${place()}`); break;
      case 'taskDone': if (mine || e.helpers?.includes(me.id)) { sound.play('task'); say(`+$${e.pay}`, 'good'); } break;
      case 'trapPlaced': cue('place', mine ? 0.7 : 0); break;
      case 'trapSprung':
        cue('snap', onMe || mine ? 1 : 0.2);
        if (survivor) say(`A snare caught the ${who(e.targetId || e.actorId)} in ${place()}`, 'good');
        break;
      case 'fakeDoorPlaced': cue('place', mine ? 0.7 : 0); break;
      case 'mazeEntered':
        if (mine || onMe) { sound.play('maze'); this.input.yaw = me.yaw; say('There is no room behind this door. Find the way out.', 'bad'); } else if (survivor) say(`The ${who(e.targetId || e.actorId)} walked through a fake door`, 'good');
        break;
      case 'mazeEscaped': if (mine || onMe) { sound.play('passage'); this.input.yaw = me.yaw; } else if (survivor) say('A killer found the way out of the maze', 'bad'); break;
      case 'relicLifted': sound.play('relic'); say(mine ? 'You have the relic. Take it to the altar.' : survivor ? 'The relic has been taken. Stun the carrier!' : 'Your partner has the relic', survivor ? 'bad' : 'good'); break;
      case 'relicDropped': sound.play('relic', 0.6); say(`The relic fell in ${place()}`, survivor ? 'good' : 'bad'); break;
      case 'relicReturned': sound.play('relicSafe'); say('The relic is back in the base', survivor ? 'good' : 'bad'); break;
      case 'ability': this.abilityCue(e, mine, cue); break;
      case 'speak': {
        const a = getActor(s, e.actorId);
        if (a && at.same) sound.voice(mine ? 0.8 : at.reach(CONFIG.killer.speakRange), at.pan, a.cls);
        if (survivor && at.same && at.dist < CONFIG.killer.speakRange) {
          this.voice = Math.max(this.voice, 0.35 + 0.65 * (1 - at.dist / CONFIG.killer.speakRange));
          this.voiceUntil = this.clock + CONFIG.killer.speakTime;
          hud.speak(a.cls);
        }
        break;
      }
      case 'puzzleSolved':
        if (mine) {
          sound.play('puzzle');
          if (this.puzzleUi.open) this.closePuzzle();
          const left = me.purgatory?.puzzles.filter((p) => !p.solved).length;
          if (left) say(`Solved. ${left} left.`, 'good');
        }
        break;
      case 'puzzleWrong': if (mine) { sound.play('wrong'); this.puzzleUi.note(`Wrong. That cost ${CONFIG.purgatory.wrongPenalty} seconds, and the puzzle has changed.`, true); } break;
      case 'phase': if (e.phase === 'match') { sound.play('start'); say(survivor ? 'The doors open. They are inside.' : 'The hunt begins', survivor ? 'bad' : 'good'); } break;
      case 'over': sound.play(didWin(s, me) ? 'win' : 'lose'); break;
      default:
    }
  }

  abilityCue(e, mine, cue) {
    const { me } = this;
    const survivor = me.side === 'survivor';
    const name = { phantom: 'dash', butcher: 'frenzy', banshee: 'scream', doppelganger: 'disguise', seer: 'eye', scavenger: 'eye', vigilante: 'swing', warden: 'ward' }[e.ability];
    // Nobody else hears a disguise go on.
    if (e.ability === 'doppelganger' && !mine) return;
    cue(name, mine ? 0.9 : e.ability === 'warden' ? 0.5 : 0);
    if (mine && e.ability === 'phantom') this.kick = 1;
    if (e.ability === 'warden') this.hud.message('The base is sealed', survivor ? 'good' : 'bad');
    if (e.ability === 'seer' && survivor) this.hud.message('The Seer sees them. Check the map (Tab).', 'mirror');
    if (e.ability === 'doppelganger') this.hud.message('You wear a survivor\'s face. Mirrors still show the truth.', 'good');
  }

  partName(id) {
    const p = this.state.parts.find((q) => q.id === id);
    return p ? CONFIG.killers[getActor(this.state, p.ownerId).cls].parts[p.type].name : 'body part';
  }

  // How an event sounds from where the viewer stands.
  hearing(e) {
    const { subject } = this;
    const actor = e.actorId && getActor(this.state, e.actorId);
    const x = e.x ?? actor?.x, z = e.z ?? actor?.z, zone = e.zone ?? actor?.zone ?? 'mansion';
    if (x === undefined) return { level: 0.7, pan: 0, dist: 0, same: true, reach: () => 1 };
    const dist = Math.hypot(x - subject.x, z - subject.z), same = zone === subject.zone;
    const right = { x: Math.cos(this.input.yaw), z: -Math.sin(this.input.yaw) };
    const pan = dist > 0.5 ? ((x - subject.x) * right.x + (z - subject.z) * right.z) / dist * 0.8 : 0;
    const reach = (range) => (same ? Math.max(0, 1 - dist / range) : 0);
    return { level: reach(24) ** 1.4, pan, dist, same, reach };
  }

  // --- drawing -----------------------------------------------------------------

  draw(dt, blend) {
    const { state: s, me, camera, input } = this;
    if (me.status !== 'dead') this.subject = me;
    else if (this.subject === me || this.subject.status !== 'alive') this.spectateNext();
    const who = this.subject, killerView = who.side === 'killer';
    const p = this.poseOf(who, blend);
    const own = who === me;
    const yaw = own ? input.yaw : p.yaw;
    const moving = Math.hypot(who.vx || 0, who.vz || 0);
    this.stride = (this.stride || 0) + moving * dt;
    const bob = Math.sin((this.stride / STRIDE[who.side]) * Math.PI) * Math.min(1, moving / 3);
    camera.position.set(p.x, EYE[who.side] + Math.abs(bob) * 0.045, p.z);
    camera.rotation.set(own ? input.pitch : 0, yaw, bob * 0.004, 'YXZ');
    camera.layers.mask = killerView ? BIT(LAYER.WORLD, LAYER.KILLER, LAYER.HAND) : BIT(LAYER.WORLD, LAYER.DIRECT, LAYER.HAND);
    camera.updateMatrixWorld();

    this.syncZone(who.zone, dt);
    this.syncActors(who, blend, dt);
    this.syncThings(who);
    this.syncHand(who, dt);
    this.light(who, dt);
    this.senses(who, dt, killerView);
    if (who.zone === 'mansion') this.mirrors.prepare(camera);
    this.post.render(this.scene, camera);
    this.overlay(who, killerView);
  }

  poseOf(a, blend) {
    const q = this.previous.get(a.id);
    // Never glide across a teleport.
    if (!q || q.zone !== a.zone || Math.hypot(a.x - q.x, a.z - q.z) > 1) return { x: a.x, z: a.z, yaw: a.yaw };
    return { x: lerp(q.x, a.x, blend), z: lerp(q.z, a.z, blend), yaw: lerpAngle(q.yaw, a.yaw, blend) };
  }

  syncZone(id, dt) {
    const { state: s } = this;
    if (!this.zones.has(id)) {
      const z = buildZone(s.zones[id], s.map, roomAt);
      this.furnish(id, s.zones[id], z.group);
      this.scene.add(z.group);
      this.zones.set(id, z);
    }
    if (this.zoneId !== id) {
      this.zoneId = id;
      this.fade = 0;
      for (const [k, z] of this.zones) z.group.visible = k === id;
      for (const [k, z] of this.zones) {
        if (k === 'mansion' || k === id || s.zones[k]) continue;
        this.scene.remove(z.group);
        z.group.traverse((o) => { if (o.geometry) o.geometry.dispose(); });
        this.zones.delete(k);
      }
    }
    if (id === 'mansion') {
      this.mirrors.sync(s);
      stirDoors(this.zones.get(id).doors, s.actors.filter((a) => a.zone === 'mansion' && a.status === 'alive'), dt);
    }
    for (const item of this.mirrors.items.values()) item.group.visible = id === 'mansion';
  }

  furnish(id, zone, group) {
    const { map } = this.state;
    const put = (m, x, z, yaw = 0) => { m.position.set(x, 0, z); m.rotation.y = yaw; group.add(m); return m; };
    if (zone.kind === 'mansion') {
      put(models.plinthModel(), map.relicHome.x, map.relicHome.z);
      put(models.altarModel(), map.altar.x, map.altar.z);
      for (const l of map.lecterns) put(models.lecternModel(), l.x, l.z, l.yaw + Math.PI);
    }
    if (zone.kind === 'maze') this.exit = put(models.exitModel(), zone.exit.x, zone.exit.z);
    if (zone.kind === 'purgatory') zone.pedestals.forEach((p) => put(models.pedestalModel(false), p.x, p.z, p.yaw));
  }

  syncActors(who, blend, dt) {
    const { state: s, clock: t } = this;
    const killerView = who.side === 'killer';
    for (const a of s.actors) {
      let v = this.actors.get(a.id);
      if (!v) {
        const body = a.side === 'survivor' ? models.survivorModel(a.cls) : models.killerModel(a.cls);
        v = { body, extra: null, extraKind: '', layer: -1 };
        if (a.side === 'killer') {
          // A cold halo so a killer still reads in a dark reflection.
          const halo = new THREE.Sprite(new THREE.SpriteMaterial({ map: haloMap(), color: 0xb02026, transparent: true, opacity: 0.5, blending: THREE.AdditiveBlending, depthWrite: false }));
          halo.scale.set(2.2, 3.2, 1);
          halo.position.set(0, 1.25, 0.25);
          body.add(halo);
        }
        this.scene.add(body);
        this.actors.set(a.id, v);
      }
      const here = a.zone === who.zone && a.status !== 'dead';
      v.body.visible = here;
      if (v.extra) v.extra.visible = false;
      if (!here) continue;
      const layer = a === who ? LAYER.SELF : a.side === 'killer' ? LAYER.KILLER : LAYER.WORLD;
      if (v.layer !== layer) { models.setLayer(v.body, layer); v.layer = layer; }
      const p = this.poseOf(a, blend), speed = Math.hypot(a.vx || 0, a.vz || 0);
      const yaw = a === this.me ? this.input.yaw : p.yaw;
      const attack = a.side === 'killer' ? Math.max(0, (a.attackReadyAt - s.time) / CONFIG.killer.attackCooldown - 0.6) * 2.5 : 0;
      const pose = { attack, stunned: isStunned(s, a), working: !!a.channel };
      const place = (m) => {
        models.animateFigure(m, speed, t + a.id.charCodeAt(1), pose);
        m.position.set(p.x, m.userData.bob || 0, p.z);
        m.rotation.y = yaw;
      };
      place(v.body);
      if (a.side !== 'killer') continue;
      const kind = isDisguised(s, a) ? `as:${getActor(s, a.disguiseAs)?.cls || 'seer'}` : showsOutline(s, a) ? 'outline' : '';
      if (kind !== v.extraKind) {
        if (v.extra) { this.scene.remove(v.extra); models.disposeModel(v.extra); v.extra = null; }
        if (kind) {
          v.extra = models.setLayer(kind === 'outline' ? models.outlineModel() : models.survivorModel(kind.slice(3)), LAYER.DIRECT);
          this.scene.add(v.extra);
        }
        v.extraKind = kind;
      }
      if (v.extra && !killerView) {
        v.extra.visible = true;
        place(v.extra);
        if (v.extra.userData.shimmer) v.extra.userData.shimmer.opacity = 0.05 + 0.04 * Math.sin(t * 5);
      }
    }
    this.footsteps(who, dt);
  }

  footsteps(who, dt) {
    const { state: s } = this;
    for (const a of s.actors) {
      const speed = Math.hypot(a.vx || 0, a.vz || 0);
      const d = (this.steps.get(a.id) || 0) + speed * dt;
      this.steps.set(a.id, d);
      if (d < STRIDE[a.side]) continue;
      this.steps.set(a.id, 0);
      if (a === who) { this.sound.ownStep(a.sprinting); continue; }
      if (a.zone !== who.zone || a.status !== 'alive') continue;
      const range = CONFIG.warnings.footstepRange;
      const at = this.hearing({ x: a.x, z: a.z, zone: a.zone });
      if (a.side === 'killer' && who.side === 'survivor') {
        if (isDisguised(s, a) && s.parts.some((p) => p.ownerId === a.id && p.type === 'skin' && !p.destroyed)) continue;
        this.sound.footstep(at.reach(range) ** 0.7, at.pan, a.cls === 'butcher');
      } else this.sound.footstep(at.reach(range + 3) * 0.4, at.pan, false);
    }
  }

  // Keeps one model per thing in a list, adding and removing as the state changes.
  each(kind, list, build, update) {
    const seen = new Set();
    for (const item of list) {
      const key = `${kind}:${item.id}`;
      seen.add(key);
      let m = this.things.get(key);
      if (!m) {
        m = build(item);
        m.position.set(item.x, 0, item.z);
        m.rotation.y = (item.yaw || 0) + (item.yaw === undefined ? 0 : Math.PI);
        this.scene.add(m);
        this.things.set(key, m);
      }
      m.visible = this.zoneId === 'mansion';
      if (update) update(m, item);
    }
    for (const [key, m] of this.things) {
      if (!key.startsWith(`${kind}:`) || seen.has(key)) continue;
      this.scene.remove(m);
      models.disposeModel(m);
      this.things.delete(key);
    }
  }

  syncThings(who) {
    const { state: s, clock: t } = this;
    this.each('part', s.parts.filter((p) => !p.destroyed), (p) => models.bodyPartModel(p.type), (m, p) => {
      const hit = s.actors.some((a) => a.channel && a.channel.id === p.id);
      m.userData.body.scale.setScalar(1 + Math.sin(t * (hit ? 24 : 3)) * (hit ? 0.12 : 0.05));
    });
    this.each('task', s.tasks.filter((k) => k.active), (k) => models.taskModel(k.kind), (m, k) => {
      // Candle-sized beside you, but still a beacon from the far end of a corridor.
      const far = 0.55 + 0.75 * Math.min(1, Math.hypot(k.x - who.x, k.z - who.z) / 12);
      m.userData.flames.forEach((f, i) => f.scale.set((0.38 + Math.sin(t * 9 + i * 2) * 0.04) * far, (0.6 + Math.sin(t * 11 + i) * 0.07) * far, 1));
    });
    this.each('trap', s.traps.filter((k) => k.armed && (who.side === 'survivor')), () => models.trapModel());
    this.each('door', s.fakeDoors.filter((d) => !d.used), () => models.fakeDoorModel());
    this.each('book', s.book.available ? [{ id: s.book.lecternId, x: s.book.x, z: s.book.z, yaw: s.map.lecterns.find((l) => l.id === s.book.lecternId)?.yaw || 0 }] : [], () => models.bookModel());
    if (!this.relic) { this.relic = models.relicModel(); }
    if (this.relic.parent !== this.scene) this.scene.add(this.relic);
    const r = s.relic, carrier = r.carrierId && getActor(s, r.carrierId);
    const at = carrier || r;
    // A carried relic floats in plain sight: the one time a killer can be tracked by eye.
    this.relic.visible = this.zoneId === 'mansion' && !(carrier && carrier === who);
    this.relic.position.set(at.x, r.where === 'dropped' ? -0.95 : r.where === 'carried' ? 0.1 : 0, at.z);
    this.relic.userData.gem.rotation.y = t * 1.2;
    if (this.zoneId.startsWith('purgatory')) this.syncPedestals(who);
  }

  syncPedestals(who) {
    const z = this.zones.get(this.zoneId);
    const posts = z.group.children.filter((c) => c.userData.flame && c.position.y === 0);
    who.purgatory?.puzzles.forEach((p, i) => posts[i]?.userData.flame.material.color.set(p.solved ? 0x6dff9a : 0x9fc4ff));
  }

  syncHand(who, dt) {
    const key = who.side === 'killer' ? `claw:${who.cls}` : who.status === 'alive' && who.selected && who.items[who.selected] > 0 ? who.selected : '';
    if (key !== this.handKey) {
      this.handKey = key;
      this.hand.clear();
      if (key) {
        const held = models.setLayer(key.startsWith('claw') ? models.clawModel(who.cls) : models.heldModel(key), LAYER.HAND);
        // Held this close, the lantern would bleach it.
        held.traverse((o) => {
          if (!o.material?.isMeshLambertMaterial) return;
          o.material = o.material.clone();
          o.material.color.multiplyScalar(0.07);
        });
        held.scale.setScalar(key === 'trap' ? 0.3 : 0.72);
        this.hand.add(held);
      }
    }
    this.kick = Math.max(0, this.kick - dt * 3.2);
    const c = this.camera, k = Math.sin(this.kick * Math.PI);
    this.hand.position.copy(c.position);
    this.hand.quaternion.copy(c.quaternion);
    this.hand.translateX(0.27 - k * 0.2);
    this.hand.translateY(-0.24 + Math.sin(this.stride * 2) * 0.008 + k * 0.08);
    this.hand.translateZ(-0.52 - k * 0.22);
    this.hand.rotateX(-k * 0.9);
    this.hand.visible = !(this.state.relic.carrierId === who.id);
  }

  light(who, dt) {
    const { camera: c, clock: t } = this;
    const purgatory = who.zone.startsWith('purgatory'), killer = who.side === 'killer';
    this.lantern.position.set(c.position.x, c.position.y - 0.25, c.position.z);
    this.lantern.translateX(0);
    this.lantern.color.set(purgatory ? 0x9fbcff : killer ? 0xff8a70 : 0xffc58a);
    this.lantern.intensity = (killer ? 9 : 15) * (1 + Math.sin(t * 13) * 0.025 + Math.sin(t * 7.3) * 0.03);
    this.scene.fog.density = killer ? 1.05 / sightRange(this.state, who) : purgatory ? 0.04 : 0.05;
    this.scene.fog.color.set(purgatory ? 0x0b1018 : killer ? 0x0c0405 : 0x050507);
    this.scene.background.copy(this.scene.fog.color);
    const near = this.zones.get(who.zone).sconces
      .map((k) => ({ k, d: Math.hypot(k.x - c.position.x, k.z - c.position.z) })).sort((a, b) => a.d - b.d);
    const tint = who.zone === 'mansion' ? 0xffa04c : purgatory ? 0x7fa8ff : 0xb060ff;
    this.candles.forEach((l, i) => {
      const n = near[i];
      if (!n) { l.intensity = 0; return; }
      // Fade out before a candle leaves the pool, so lights never pop.
      const cut = Math.min(20, near[this.candles.length]?.d ?? 20);
      const fade = Math.max(0, Math.min(1, (cut - n.d) / 4));
      l.position.set(n.k.x, n.k.y, n.k.z);
      l.color.set(tint);
      l.intensity = 9 * fade * (0.9 + 0.1 * Math.sin(t * 11 + n.k.x * 3) + 0.05 * Math.sin(t * 23 + n.k.z));
    });
    this.fade = Math.min(1, this.fade + (dt || 0.016) * 1.8);
  }

  // Heartbeat, screen distortion, speech and hurt, in the order the player should feel them.
  senses(who, dt, killerView) {
    const { state: s, post: { uniforms: u }, sound } = this;
    const alive = who.side === 'survivor' && who.status === 'alive' && s.phase === 'match';
    const w = alive ? warningFor(s, who) : { bpm: 0, distortion: 0, distance: Infinity };
    const near = Math.max(0, Math.min(1, 1 - w.distance / CONFIG.warnings.heartbeatRange));
    if (dt) sound.heartbeat(w.bpm, near);
    this.distort = lerp(this.distort || 0, w.distortion, Math.min(1, dt * 4));
    this.beat = Math.max(0, this.beat - dt * 3.5);
    this.hurt = Math.max(0, this.hurt - dt * 0.9);
    if (this.clock > (this.voiceUntil || 0)) this.voice = Math.max(0, this.voice - dt * 2.5);
    const flicker = this.voice * (0.75 + 0.25 * Math.sin(this.clock * 31));
    u.time.value = this.clock % 1000;
    u.distort.value = this.distort;
    u.pulse.value = this.beat;
    u.voice.value = flicker;
    u.hurt.value = Math.max(this.hurt, who.side === 'survivor' && who.status === 'alive' ? 0.45 * (1 - who.hp / 45) : 0);
    u.blur.value = Math.max(0, Math.min(1, (who.blurUntil || 0) - s.time));
    u.hunter.value = killerView ? 1 : 0;
    u.ghost.value = who.zone.startsWith('purgatory') || this.me.status === 'dead' ? 1 : 0;
    u.fade.value = this.fade;
    u.calm.value = this.calm ? 1 : 0;
    this.hud.speech(this.voice, this.clock);
    sound.ambience(near, who.zone !== 'mansion');
    if (alive && who === this.me) this.glimpse();
  }

  // The first moment a killer appears in glass you are looking at.
  glimpse() {
    if ((this.glimpseAt = (this.glimpseAt || 0) + 1) % 8) return;
    const seen = mirrorView(this.state, this.me).some((v) => {
      const m = v.mirrorId === 'great' ? this.state.greatMirror : this.state.mirrors.find((k) => k.id === v.mirrorId);
      if (!m) return false;
      const a = Math.atan2(-(m.x - this.me.x), -(m.z - this.me.z)) - this.input.yaw;
      return Math.cos(a) > 0.72;
    });
    if (seen && !this.sawKiller) this.sound.play('curse', 0.55);
    this.sawKiller = seen;
  }

  // --- overlay: prompts, banners, pins, previews ---------------------------------

  overlay(who, killerView) {
    const { state: s, me, hud } = this;
    const preview = this.preview();
    document.getElementById('hud').classList.toggle('away', me.status !== 'alive');
    hud.update(s, me, who, { prompt: this.promptFor(preview), banner: this.banner(who) });
    hud.pins(this.pins(who, killerView));
    if (this.mapOpen) this.map.draw(s, who);
    if (this.shopOpen) {
      hud.shop(s, me);
      if (!Hud.canShop(s, me)) this.onShop(false);
    }
    if (this.puzzleUi.open) {
      if (me.status !== 'purgatory') this.closePuzzle();
      else this.puzzleUi.update(me.purgatory.puzzles[this.puzzleUi.index], clock(me.purgatory.deadline - s.time));
    }
  }

  // A ghost of what a click would put down, and where.
  preview() {
    const { state: s, me } = this;
    let pose = null, kind = '';
    if (me.status === 'alive' && me.zone === 'mansion' && s.phase !== 'over' && !currentInteraction(s, me)) {
      const facing = { ...me, yaw: this.input.yaw };
      if (me.side === 'killer' && s.phase === 'placement' && this.unplaced().length) { kind = 'part'; pose = partPose(s, facing); }
      else if (me.side === 'survivor' && PLACEABLE.includes(me.selected) && me.items[me.selected] > 0) {
        kind = me.selected;
        pose = CONFIG.mirror[kind] ? mirrorPose(s, facing, kind) : itemPose(s, facing, kind);
      }
    }
    if (this.ghostKind !== kind) {
      this.ghostKind = kind;
      this.ghost.clear();
      if (kind) {
        const m = CONFIG.mirror[kind];
        const flat = !m && kind !== 'fakeDoor';
        const shape = m ? new THREE.PlaneGeometry(m.width, m.height) : flat ? new THREE.CircleGeometry(0.5, 32) : new THREE.PlaneGeometry(1.9, 2.4);
        const mat = (opacity) => new (opacity < 0.5 ? THREE.MeshBasicMaterial : THREE.LineBasicMaterial)({ transparent: true, opacity, depthWrite: false, side: THREE.DoubleSide, fog: false });
        const mesh = new THREE.Mesh(shape, mat(0.015));
        const edge = new THREE.LineSegments(new THREE.EdgesGeometry(shape), mat(0.9));
        this.ghostMats = [mesh.material, edge.material];
        mesh.add(edge);
        if (flat) { mesh.rotation.x = -Math.PI / 2; mesh.position.y = 0.03; }
        else mesh.position.y = kind === 'shard' ? 1.38 : 1.2;
        this.ghost.add(models.setLayer(mesh, LAYER.HAND));
      }
    }
    this.ghost.visible = !!(pose && pose.x !== undefined);
    if (this.ghost.visible) {
      this.ghost.position.set(pose.x, 0, pose.z);
      this.ghost.rotation.y = (pose.yaw || 0) + Math.PI;
      for (const m of this.ghostMats) m.color.set(!pose.valid ? 0xff4030 : pose.links ? 0xc070ff : 0xa9e0ff);
    }
    return pose && { kind, ...pose };
  }

  promptFor(preview) {
    const { state: s, me } = this;
    if (s.phase === 'over' || this.puzzleUi.open || this.shopOpen) return null;
    const line = (key, text, progress = 0) => ({ html: `<kbd>${key}</kbd> ${esc(text)}`, progress });
    if (me.status === 'purgatory') {
      const i = this.nearPedestal();
      if (i < 0) return null;
      return me.purgatory.puzzles[i].solved ? { html: 'Already solved', progress: 0 } : line('E', 'Face this puzzle');
    }
    if (me.status !== 'alive') return null;
    const it = currentInteraction(s, me);
    if (it) {
      if (it.blocked) return { html: `<span class="no">${esc(it.label)}. ${esc(it.blocked)}</span>`, progress: 0 };
      const ch = me.channel;
      return line(ch ? 'E' : 'Hold E', it.label, ch ? ch.progress / ch.duration : 0);
    }
    if (preview) {
      if (!preview.valid) return { html: `<span class="no">${esc(preview.reason || 'Not here')}</span>`, progress: 0 };
      if (preview.links) return { html: '<span class="no">This faces another mirror. Killers could walk through.</span>', progress: 0 };
      const name = preview.kind === 'part' ? `Leave your ${CONFIG.killers[me.cls].parts[this.unplaced()[0]].name} here` : `Place the ${CONFIG.items[preview.kind].name.toLowerCase()}`;
      const prompt = line('Click', name);
      if (Hud.canShop(s, me)) prompt.html += ' &nbsp; <kbd>B</kbd> Shop';
      return prompt;
    }
    if (Hud.canShop(s, me)) return line('B', 'Shop and take mirrors');
    return null;
  }

  banner(who) {
    const { state: s, me } = this;
    if (this.puzzleUi.open) return '';
    if (s.phase === 'over') return didWin(s, me) ? 'It is over. You won.' : 'It is over.';
    if (me.status === 'dead') return `Following the ${CONFIG.survivors[who.cls]?.name || ''}<small>You died for good. Click to switch.</small>`;
    if (me.status === 'purgatory') {
      const left = me.purgatory.puzzles.filter((p) => !p.solved).length;
      return `Purgatory, ${clock(me.purgatory.deadline - s.time)}<small>${left} ${left === 1 ? 'puzzle' : 'puzzles'} between you and the house</small>`;
    }
    if (s.phase === 'placement') {
      if (me.side === 'survivor') return 'They are in the house already<small>Break off mirrors and shop while you wait. <kbd>B</kbd> opens the sideboard.</small>';
      const left = this.unplaced(), parts = CONFIG.killers[me.cls].parts;
      if (!left.length) return 'All hidden<small>Press <kbd>Enter</kbd> to begin the hunt</small>';
      return `Hide your ${left.map((k) => parts[k].name).join(', ')}<small>Click to leave the next one, or <kbd>1</kbd> to <kbd>3</kbd> to choose. If it is destroyed: ${esc(parts[left[0]].effect.toLowerCase())}.</small>`;
    }
    if (me.zone.startsWith('maze')) return 'A false room<small>Find the violet light</small>';
    if (me.side === 'killer' && isWeakened(s)) return 'Your powers are silenced';
    return '';
  }

  pins(who, killerView) {
    const { state: s, me } = this;
    const list = [];
    if (who !== me || s.phase === 'over' || me.zone !== 'mansion' || me.status !== 'alive') return list;
    const pin = (id, x, z, y, text, colour, ring) => {
      const v = new THREE.Vector3(x, y, z).project(this.camera);
      const behind = v.z > 1;
      let nx = behind ? -v.x : v.x, ny = behind ? -0.85 : -v.y;
      nx = Math.max(-0.92, Math.min(0.92, behind ? Math.sign(nx || 1) * 0.92 : nx));
      ny = Math.max(Math.abs(nx) > 0.42 ? -0.36 : -0.62, Math.min(0.56, ny));
      list.push({ id, text, colour, ring, x: (nx * 0.5 + 0.5) * innerWidth, y: (ny * 0.5 + 0.5) * innerHeight });
    };
    const metres = (x, z) => `${Math.round(Math.hypot(x - me.x, z - me.z))} m`;
    if (killerView) {
      const r = s.relic;
      if (r.carrierId === me.id) pin('altar', s.map.altar.x, s.map.altar.z, 1.2, `Altar, ${metres(s.map.altar.x, s.map.altar.z)}`, '#ffd98a');
      for (const p of s.parts) if (p.ownerId === me.id && !p.destroyed && s.actors.some((a) => a.channel?.id === p.id)) pin(`p${p.id}`, p.x, p.z, 0.8, `${this.partName(p.id)} under attack, ${metres(p.x, p.z)}`, '#ff6b5e');
      for (const v of s.reveals) {
        const a = v.until > s.time && getActor(s, v.actorId);
        if (a && a.side === 'survivor' && a.status === 'alive') pin(`r${a.id}`, a.x, a.z, 1.2, metres(a.x, a.z), '#ffffff', true);
      }
      hears(s, me).slice(0, 4).forEach((n) => pin(`n${n.actorId}`, n.x, n.z, 1, '', 'rgba(255,190,150,.75)', true));
    } else {
      if (me.partHint && me.partHint.until > s.time) {
        const p = s.parts.find((q) => q.id === me.partHint.partId);
        if (p && !p.destroyed) pin('hint', p.x, p.z, 0.8, `Flesh, ${metres(p.x, p.z)}`, '#ff8c84');
      }
      if (s.relic.where === 'dropped') pin('relic', s.relic.x, s.relic.z, 0.8, `Relic, ${metres(s.relic.x, s.relic.z)}`, '#ffd98a');
      const duo = s.tasks.find((k) => k.active && k.kind === 'duo' && k.helpers.length && !k.helpers.includes(me.id));
      if (duo) pin('duo', duo.x, duo.z, 1.2, `Needs a second pair of hands, ${metres(duo.x, duo.z)}`, '#7fd0ff');
    }
    return list;
  }
}

let halo = null;
function haloMap() {
  if (halo) return halo;
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const g = c.getContext('2d');
  const grad = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  grad.addColorStop(0, 'rgba(255,255,255,.8)');
  grad.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, 64, 64);
  halo = new THREE.CanvasTexture(c);
  return halo;
}

export { WALL_HEIGHT };
