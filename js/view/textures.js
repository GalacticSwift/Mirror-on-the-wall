// Every surface in the house is painted here on a canvas, so there are no image files.
import * as THREE from 'three';

// Small seeded generator: textures only need to look irregular, not affect the match.
function noise(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function canvas(w, h) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return [c, c.getContext('2d')];
}

function finish(c, repeat = true) {
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  if (repeat) t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = 4;
  return t;
}

function grime(g, w, h, rnd, amount) {
  for (let i = 0; i < amount; i++) {
    const x = rnd() * w, y = rnd() * h, r = 10 + rnd() * w * 0.22;
    const grad = g.createRadialGradient(x, y, 0, x, y, r);
    grad.addColorStop(0, `rgba(8,5,4,${0.05 + rnd() * 0.12})`);
    grad.addColorStop(1, 'rgba(8,5,4,0)');
    // Draw wrapped copies so the texture still tiles.
    for (const ox of [-w, 0, w]) {
      g.save();
      g.translate(ox, 0);
      g.fillStyle = grad;
      g.fillRect(x - r, y - r, r * 2, r * 2);
      g.restore();
    }
  }
}

function damask(g, x, y, s) {
  g.beginPath();
  g.moveTo(x, y - s);
  g.bezierCurveTo(x + s * 0.9, y - s * 0.5, x + s * 0.5, y + s * 0.2, x, y + s);
  g.bezierCurveTo(x - s * 0.5, y + s * 0.2, x - s * 0.9, y - s * 0.5, x, y - s);
  g.moveTo(x, y - s * 0.45);
  g.arc(x, y - s * 0.15, s * 0.24, 0, Math.PI * 2);
  g.fill('evenodd');
  for (const d of [-1, 1]) {
    g.beginPath();
    g.ellipse(x + d * s * 0.72, y + s * 0.42, s * 0.16, s * 0.42, d * 0.6, 0, Math.PI * 2);
    g.fill();
  }
}

/** Wainscot below, wallpaper above. One texture spans one 2 m cell and the full wall height. */
export function wallTexture({ paper, figure, wood, seed }) {
  const w = 256, h = 460;
  const [c, g] = canvas(w, h);
  const rnd = noise(seed);
  g.fillStyle = paper;
  g.fillRect(0, 0, w, h);
  g.fillStyle = figure;
  g.globalAlpha = 0.55;
  for (let row = 0; row < 5; row++) {
    for (let col = -1; col < 3; col++) damask(g, col * 128 + (row % 2 ? 64 : 0) + 32, 34 + row * 62, 25);
  }
  g.globalAlpha = 1;
  grime(g, w, h, rnd, 16);
  const top = Math.round(h * 0.7);
  g.fillStyle = wood;
  g.fillRect(0, top, w, h - top);
  for (let i = 0; i < 90; i++) {
    g.fillStyle = `rgba(0,0,0,${rnd() * 0.12})`;
    g.fillRect(rnd() * w, top, 1 + rnd() * 2, h - top);
  }
  for (let p = 0; p < 2; p++) {
    const x = p * 128 + 14;
    g.strokeStyle = 'rgba(0,0,0,.6)';
    g.lineWidth = 4;
    g.strokeRect(x, top + 26, 100, h - top - 56);
    g.strokeStyle = 'rgba(255,220,180,.09)';
    g.lineWidth = 2;
    g.strokeRect(x + 4, top + 30, 100, h - top - 56);
  }
  g.fillStyle = 'rgba(0,0,0,.45)';
  g.fillRect(0, top + 12, w, 4);
  g.fillRect(0, h - 18, w, 3);
  g.fillStyle = 'rgba(255,220,180,.13)';
  g.fillRect(0, top, w, 4);
  g.fillStyle = wood;
  g.fillRect(0, 0, w, 16);
  g.fillStyle = 'rgba(0,0,0,.4)';
  g.fillRect(0, 16, w, 5);
  return finish(c);
}

export function stoneWallTexture({ base, seed }) {
  const w = 256, h = 460;
  const [c, g] = canvas(w, h);
  const rnd = noise(seed);
  g.fillStyle = '#0b0a0b';
  g.fillRect(0, 0, w, h);
  const rows = 9, bh = h / rows;
  for (let r = 0; r < rows; r++) {
    const off = r % 2 ? 64 : 0;
    for (let k = -1; k < 3; k++) {
      g.fillStyle = base;
      g.fillRect(k * 128 + off + 2, r * bh + 2, 124, bh - 4);
      g.fillStyle = `rgba(0,0,0,${rnd() * 0.35})`;
      g.fillRect(k * 128 + off + 2, r * bh + 2, 124, bh - 4);
    }
  }
  grime(g, w, h, rnd, 26);
  return finish(c);
}

export function plankTexture({ base, seed }) {
  const s = 256;
  const [c, g] = canvas(s, s);
  const rnd = noise(seed);
  for (let i = 0; i < 8; i++) {
    g.fillStyle = base;
    g.fillRect(0, i * 32, s, 32);
    g.fillStyle = `rgba(0,0,0,${rnd() * 0.3})`;
    g.fillRect(0, i * 32, s, 32);
    for (let k = 0; k < 9; k++) {
      g.fillStyle = `rgba(0,0,0,${rnd() * 0.16})`;
      g.fillRect(0, i * 32 + rnd() * 30, s, 1 + rnd());
    }
    g.fillStyle = 'rgba(0,0,0,.65)';
    g.fillRect(0, i * 32, s, 2);
    g.fillRect(Math.floor(rnd() * s), i * 32, 2, 32);
  }
  grime(g, s, s, rnd, 8);
  return finish(c);
}

export function tileTexture({ a, b, seed }) {
  const s = 256;
  const [c, g] = canvas(s, s);
  const rnd = noise(seed);
  for (let y = 0; y < 4; y++) {
    for (let x = 0; x < 4; x++) {
      g.fillStyle = (x + y) % 2 ? a : b;
      g.fillRect(x * 64, y * 64, 64, 64);
      g.fillStyle = `rgba(0,0,0,${rnd() * 0.22})`;
      g.fillRect(x * 64, y * 64, 64, 64);
    }
  }
  g.strokeStyle = 'rgba(0,0,0,.6)';
  g.lineWidth = 2;
  for (let i = 0; i <= 4; i++) {
    g.strokeRect(i * 64, -4, 0.01, s + 8);
    g.strokeRect(-4, i * 64, s + 8, 0.01);
  }
  grime(g, s, s, rnd, 10);
  return finish(c);
}

export function carpetTexture({ base, trim, seed }) {
  const s = 256;
  const [c, g] = canvas(s, s);
  const rnd = noise(seed);
  g.fillStyle = base;
  g.fillRect(0, 0, s, s);
  g.strokeStyle = trim;
  g.globalAlpha = 0.5;
  g.lineWidth = 3;
  for (const [x, y] of [[0, 0], [128, 128], [256, 0], [0, 256], [256, 256]]) {
    for (const r of [22, 40]) {
      g.beginPath();
      g.moveTo(x, y - r);
      g.lineTo(x + r, y);
      g.lineTo(x, y + r);
      g.lineTo(x - r, y);
      g.closePath();
      g.stroke();
    }
  }
  g.globalAlpha = 1;
  for (let i = 0; i < 2600; i++) {
    g.fillStyle = rnd() > 0.5 ? 'rgba(0,0,0,.16)' : 'rgba(255,235,210,.04)';
    g.fillRect(rnd() * s, rnd() * s, 2, 2);
  }
  grime(g, s, s, rnd, 9);
  return finish(c);
}

export function ceilingTexture({ base, seed }) {
  const s = 256;
  const [c, g] = canvas(s, s);
  const rnd = noise(seed);
  g.fillStyle = base;
  g.fillRect(0, 0, s, s);
  grime(g, s, s, rnd, 14);
  g.fillStyle = 'rgba(0,0,0,.55)';
  g.fillRect(0, 0, s, 22);
  g.fillStyle = 'rgba(255,220,180,.06)';
  g.fillRect(0, 22, s, 3);
  return finish(c);
}

/** A dim oil portrait. The eyes are the only bright thing in it. */
export function portraitTexture(seed) {
  const [c, g] = canvas(128, 160);
  const rnd = noise(seed);
  g.fillStyle = ['#191310', '#10151a', '#1a1015'][Math.floor(rnd() * 3)];
  g.fillRect(0, 0, 128, 160);
  const skin = ['#5c4a3b', '#4d4138', '#64503f'][Math.floor(rnd() * 3)];
  g.fillStyle = '#0c0908';
  g.beginPath();
  g.ellipse(64, 150, 46, 52, 0, 0, Math.PI * 2);
  g.fill();
  g.fillStyle = skin;
  g.beginPath();
  g.ellipse(64, 68, 19 + rnd() * 5, 27, 0, 0, Math.PI * 2);
  g.fill();
  g.fillStyle = '#120c09';
  g.beginPath();
  g.ellipse(64, 48, 25, 17 + rnd() * 8, 0, Math.PI, 0);
  g.fill();
  g.fillStyle = 'rgba(0,0,0,.6)';
  g.fillRect(52, 61, 9, 6);
  g.fillRect(67, 61, 9, 6);
  g.fillStyle = '#c9b79a';
  g.fillRect(56, 63, 2, 2);
  g.fillRect(71, 63, 2, 2);
  g.fillStyle = 'rgba(0,0,0,.5)';
  g.fillRect(57, 82, 14, 2);
  return finish(c, false);
}

/** Soft round glow for candle flames and sparks. */
export function glowTexture() {
  const [c, g] = canvas(64, 64);
  const grad = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  grad.addColorStop(0, 'rgba(255,255,255,1)');
  grad.addColorStop(0.25, 'rgba(255,255,255,.55)');
  grad.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, 64, 64);
  return finish(c, false);
}

/** Light falloff stored as brightness, for blend modes that ignore transparency. */
export function falloffTexture() {
  const size = 128, [c, g] = canvas(size, size);
  const image = g.createImageData(size, size);
  for (let i = 0; i < size * size; i++) {
    const x = (i % size + 0.5) / size * 2 - 1, y = (Math.floor(i / size) + 0.5) / size * 2 - 1;
    const v = Math.max(0, 1 - Math.hypot(x, y)) ** 2 * 255;
    image.data.set([v, v, v, 255], i * 4);
  }
  g.putImageData(image, 0, 0);
  return new THREE.CanvasTexture(c);
}

/** Floor-to-ceiling bookcase, one cell wide. */
export function bookcaseTexture() {
  const w = 256, h = 460, [c, g] = canvas(w, h), rnd = noise(77);
  g.fillStyle = '#1c110b';
  g.fillRect(0, 0, w, h);
  const spines = ['#5a2323', '#23413a', '#2a3550', '#5b4622', '#3d2a45', '#4a4038', '#6b5a3c'];
  const shelves = 8, sh = h / shelves;
  for (let s = 0; s < shelves; s++) {
    for (let x = 12; x < w - 14;) {
      const bw = 7 + rnd() * 11, bh = sh * (0.58 + rnd() * 0.24);
      if (rnd() > 0.08) {
        g.fillStyle = spines[Math.floor(rnd() * spines.length)];
        g.fillRect(x, (s + 1) * sh - bh - 6, bw - 1.5, bh);
        g.fillStyle = 'rgba(230,200,140,.35)';
        g.fillRect(x + 1, (s + 1) * sh - bh * 0.75 - 6, bw - 3.5, 2);
      }
      x += bw;
    }
    g.fillStyle = '#3a2416';
    g.fillRect(0, (s + 1) * sh - 6, w, 6);
  }
  g.fillStyle = '#3a2416';
  g.fillRect(0, 0, 9, h);
  g.fillRect(w - 9, 0, 9, h);
  return finish(c);
}

/** Dark glass with a slanting streak of light, for mirrors too small to really reflect. */
export function glassTexture() {
  const [c, g] = canvas(64, 96);
  const base = g.createLinearGradient(0, 0, 64, 96);
  base.addColorStop(0, '#50636e');
  base.addColorStop(0.45, '#1c262c');
  base.addColorStop(1, '#2f3e47');
  g.fillStyle = base;
  g.fillRect(0, 0, 64, 96);
  g.fillStyle = 'rgba(190,220,235,.32)';
  for (const [x, w] of [[14, 9], [28, 3]]) {
    g.beginPath();
    g.moveTo(x + 24, 0);
    g.lineTo(x + 24 + w, 0);
    g.lineTo(x - 20 + w, 96);
    g.lineTo(x - 20, 96);
    g.fill();
  }
  return finish(c, false);
}
