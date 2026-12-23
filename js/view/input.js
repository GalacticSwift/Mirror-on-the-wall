// Keyboard and mouse, turned into the command the back end expects.
import { CONFIG } from '../config.js';

const MOVE = {
  KeyW: [0, 1], ArrowUp: [0, 1], KeyS: [0, -1], ArrowDown: [0, -1],
  KeyA: [-1, 0], ArrowLeft: [-1, 0], KeyD: [1, 0], ArrowRight: [1, 0],
};

export class Input {
  constructor(element) {
    this.element = element;
    this.keys = new Set();
    this.yaw = 0;
    this.pitch = 0;
    this.sensitivity = 0.0022;
    this.enabled = false; // true while the player controls their character
    this.locked = false;
    this.lockRefused = false; // some embedded pages refuse mouse capture; dragging works instead
    this.pressed = {}; // things to send exactly once
    this.onKey = () => {};
    this.onUnlock = () => {};

    addEventListener('keydown', (e) => {
      if (e.repeat) return void (this.enabled && e.code === 'Tab' && e.preventDefault());
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement) return;
      if (this.enabled && ['Tab', 'Space', 'ArrowUp', 'ArrowDown'].includes(e.code)) e.preventDefault();
      this.keys.add(e.code);
      if (this.onKey(e.code) === true) return;
      if (!this.enabled) return;
      if (e.code === 'KeyQ') this.pressed.ability = true;
      if (e.code === 'KeyV') this.pressed.speak = true;
      if (e.code.startsWith('Digit')) {
        const key = CONFIG.itemOrder[Number(e.code.slice(5)) - 1];
        if (key) this.pressed.select = key;
      }
    });
    addEventListener('keyup', (e) => this.keys.delete(e.code));
    addEventListener('blur', () => this.keys.clear());

    element.addEventListener('mousedown', (e) => {
      if (!this.enabled) return;
      if (!this.locked && !this.lockRefused) return void this.capture();
      if (e.button === 0) this.pressed.action = true;
      this.dragging = true;
    });
    addEventListener('mouseup', () => { this.dragging = false; });
    addEventListener('mousemove', (e) => {
      if (!this.enabled || !(this.locked || (this.lockRefused && this.dragging))) return;
      // Browsers occasionally report one huge jump; ignore it.
      if (Math.abs(e.movementX) > 400 || Math.abs(e.movementY) > 400) return;
      this.yaw -= e.movementX * this.sensitivity;
      this.pitch = Math.max(-1.35, Math.min(1.35, this.pitch - e.movementY * this.sensitivity));
    });
    element.addEventListener('wheel', (e) => {
      if (this.enabled) this.pressed.cycle = Math.sign(e.deltaY);
    }, { passive: true });
    document.addEventListener('pointerlockchange', () => {
      const was = this.locked;
      this.locked = document.pointerLockElement === element;
      if (this.locked) this.everLocked = true;
      if (was && !this.locked) this.onUnlock();
    });
    // Browsers also refuse for a second after Esc, which is not a permanent no.
    document.addEventListener('pointerlockerror', () => { if (!this.everLocked) this.lockRefused = true; });
  }

  capture() {
    if (this.locked) return;
    try {
      const p = this.element.requestPointerLock();
      if (p && p.catch) p.catch(() => {}); // the pointerlockerror event handles it
    } catch { if (!this.everLocked) this.lockRefused = true; }
  }

  release() {
    if (document.pointerLockElement) document.exitPointerLock();
    this.pressed = {};
  }

  /** Builds this step's command and forgets the one-off presses. */
  command(actor) {
    const c = { yaw: this.yaw, moveX: 0, moveZ: 0 };
    const p = this.pressed;
    this.pressed = {};
    if (!this.enabled) return c;
    for (const [key, [x, z]] of Object.entries(MOVE)) {
      if (this.keys.has(key)) { c.moveX += x; c.moveZ += z; }
    }
    c.moveX = Math.max(-1, Math.min(1, c.moveX));
    c.moveZ = Math.max(-1, Math.min(1, c.moveZ));
    c.sprint = this.keys.has('ShiftLeft') || this.keys.has('ShiftRight');
    c.interact = this.keys.has('KeyE');
    if (p.action) c.action = true;
    if (p.ability) c.ability = true;
    if (p.speak) c.speak = true;
    if (p.select) c.select = p.select;
    if (p.cycle && actor.side === 'survivor') {
      const owned = CONFIG.itemOrder.filter((k) => actor.items[k] > 0);
      if (owned.length) c.select = owned[(owned.indexOf(actor.selected) + p.cycle + owned.length) % owned.length];
    }
    return c;
  }
}
