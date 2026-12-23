// The floor plan. It shows only what the viewer's side is entitled to know.
import { visibleKillers } from '../sim/mirrors.js';
import { CLASS_COLOURS } from './models.js';

const hex = (n) => `#${n.toString(16).padStart(6, '0')}`;
const C = {
  floor: '#24232a', room: '#302b33', wall: '#0c0c10', name: '#d8ccb4', ink: '#a3967c', sill: '#8a5f35', killer: '#ff3b3b', mirror: '#a9c8d8',
  cursed: '#9a55c8', solo: '#e8c169', duo: '#7fd0ff', book: '#ff7a5c', relic: '#ffd98a', part: '#c2323a', trap: '#c9c9c9',
};

// Rooms are tinted by wing so the house can be read at a glance.
const WINGS = {
  base: '#1f3a48', lair: '#4a1d22', hall: '#443a2c', gallery: '#443a2c', chapel: '#34303c', conservatory: '#2b3a2d',
  kitchen: '#3a3429', dining: '#3a3429', pantry: '#3a3429',
};

function furniture(g, { kind, cx, cz, yaw }, s) {
  g.save();
  g.translate((cx + 0.5) * s, (cz + 0.5) * s);
  g.rotate(-yaw);
  const rect = (x, z, w, d) => { g.fillRect(x * s, z * s, w * s, d * s); g.strokeRect(x * s, z * s, w * s, d * s); };
  const disc = (r) => { g.beginPath(); g.arc(0, 0, r * s, 0, Math.PI * 2); g.fill(); g.stroke(); };
  if (kind === 'plant') disc(0.32);
  else if (kind === 'statue') { rect(-0.36, -0.36, 0.72, 0.72); disc(0.2); }
  else if (kind === 'pew') rect(-0.45, -0.14, 0.9, 0.28);
  else if (kind === 'bath') rect(-0.42, -0.24, 0.84, 0.48);
  else if (kind === 'bed') { rect(-0.36, -0.46, 0.72, 0.92); rect(-0.24, -0.4, 0.48, 0.18); }
  else if (kind === 'piano') { rect(-0.45, -0.34, 0.9, 0.36); rect(-0.4, 0.02, 0.8, 0.14); }
  else rect(-0.42, -0.34, 0.84, 0.68);
  g.restore();
}

// The height in the room, near the middle, where the name covers the least.
function labelRow(map, r) {
  const { cell } = map.grid, middle = (r.z0 + r.z1) / 2, x = (r.x0 + r.x1) / 2;
  const things = [...map.props.map((p) => ({ x: (p.cx + 0.5) * cell, z: (p.cz + 0.5) * cell })), map.relicHome, map.altar];
  const clutter = (z) => things.filter((t) => Math.abs(t.x - x) < (r.x1 - r.x0) * 0.4 && Math.abs(t.z - z) < cell * 0.95).length;
  const rows = [0, -0.5, 0.5, -1, 1, -1.5, 1.5, -2, 2, -2.5, 2.5].map((d) => middle + d * cell)
    .filter((z) => z > r.z0 + cell * 0.7 && z < r.z1 - cell * 0.7);
  return rows.reduce((best, z) => (clutter(z) < clutter(best) ? z : best), middle);
}

/** Ink the house on a canvas, `s` pixels to a cell. */
export function paintPlan(g, map, s) {
  const { grid, rooms } = map, size = grid.cell;
  const solid = (cx, cz) => grid.cells[cz * grid.cols + cx] === 1;
  const roomOf = (cx, cz) => rooms.find((r) => cx * size >= r.x0 && cx * size < r.x1 && cz * size >= r.z0 && cz * size < r.z1);
  g.fillStyle = C.wall;
  g.fillRect(0, 0, grid.cols * s, grid.rows * s);
  g.lineCap = 'square';
  for (let cz = 0; cz < grid.rows; cz++) {
    for (let cx = 0; cx < grid.cols; cx++) {
      if (solid(cx, cz)) continue;
      const room = roomOf(cx, cz);
      g.fillStyle = room ? WINGS[room.id] || C.room : C.floor;
      g.fillRect(cx * s, cz * s, s + 0.5, s + 0.5);
    }
  }
  g.strokeStyle = C.ink;
  g.lineWidth = s / 11;
  g.beginPath();
  for (let cz = 0; cz < grid.rows; cz++) {
    for (let cx = 0; cx < grid.cols; cx++) {
      if (solid(cx, cz)) continue;
      const x = cx * s, z = cz * s;
      if (solid(cx, cz - 1)) { g.moveTo(x, z); g.lineTo(x + s, z); }
      if (solid(cx, cz + 1)) { g.moveTo(x, z + s); g.lineTo(x + s, z + s); }
      if (solid(cx - 1, cz)) { g.moveTo(x, z); g.lineTo(x, z + s); }
      if (solid(cx + 1, cz)) { g.moveTo(x + s, z); g.lineTo(x + s, z + s); }
    }
  }
  g.stroke();
  g.fillStyle = C.sill;
  for (const { cx, cz, axis } of map.doors) {
    if (axis === 'x') g.fillRect((cx + 0.36) * s, cz * s, s * 0.28, s);
    else g.fillRect(cx * s, (cz + 0.36) * s, s, s * 0.28);
  }
  g.fillStyle = 'rgba(0,0,0,.28)';
  g.strokeStyle = 'rgba(200,190,170,.38)';
  g.lineWidth = s / 20;
  for (const prop of map.props) furniture(g, prop, s);

  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.lineJoin = 'round';
  for (const r of rooms) {
    const k = s / size, x = ((r.x0 + r.x1) / 2) * k, z = labelRow(map, r) * k;
    let px = Math.round(s * 1.05);
    do g.font = `${px}px "IM Fell English", Georgia, serif`; while (g.measureText(r.name).width > (r.x1 - r.x0) * k * 0.9 && --px > s * 0.45);
    g.strokeStyle = 'rgba(8,8,11,.75)';
    g.lineWidth = s / 5;
    g.strokeText(r.name, x, z);
    g.fillStyle = C.name;
    g.fillText(r.name, x, z);
  }
}

export class MapView {
  constructor(root) {
    this.root = root;
    this.canvas = root.querySelector('canvas');
    this.key = root.querySelector('#map-key');
    this.base = null;
  }

  // Walls and room names never change, so they are painted once.
  paintBase(map, s = 24) {
    const c = document.createElement('canvas');
    c.width = map.grid.cols * s;
    c.height = map.grid.rows * s;
    paintPlan(c.getContext('2d'), map, s);
    this.base = c;
    this.map = map;
    this.canvas.width = c.width;
    this.canvas.height = c.height;
  }

  draw(state, viewer) {
    if (this.map !== state.map) this.paintBase(state.map);
    const g = this.canvas.getContext('2d'), k = 12, t = state.time;
    g.drawImage(this.base, 0, 0);
    const survivor = viewer.side === 'survivor';
    const dot = (x, z, r, fill, stroke) => {
      g.beginPath();
      g.arc(x * k, z * k, r, 0, Math.PI * 2);
      if (fill) { g.fillStyle = fill; g.fill(); }
      if (stroke) { g.strokeStyle = stroke; g.lineWidth = 3; g.stroke(); }
    };
    const arrow = (a, fill, size = 11) => {
      g.save();
      g.translate(a.x * k, a.z * k);
      g.rotate(-a.yaw);
      g.beginPath();
      g.moveTo(0, -size * 1.25);
      g.lineTo(size * 0.8, size);
      g.lineTo(0, size * 0.5);
      g.lineTo(-size * 0.8, size);
      g.closePath();
      g.fillStyle = fill;
      g.fill();
      g.lineWidth = 2;
      g.strokeStyle = '#000';
      g.stroke();
      g.restore();
    };
    const legend = [['You', '#fff']];

    if (survivor) {
      for (const task of state.tasks) {
        if (task.active) dot(task.x, task.z, task.kind === 'duo' ? 9 : 6, task.kind === 'duo' ? C.duo : C.solo);
      }
      legend.push(['Task, $40', C.solo], ['Two-person task, $90', C.duo]);
      if (state.book.available) {
        g.fillStyle = C.book;
        g.fillRect(state.book.x * k - 7, state.book.z * k - 5, 14, 10);
      }
      legend.push(['Satanic book', C.book]);
      for (const f of state.fakeDoors) if (!f.used) dot(f.x, f.z, 5, null, '#c79a63');
      for (const tr of state.traps) if (tr.armed) dot(tr.x, tr.z, 5, null, C.trap);
    } else {
      for (const p of state.parts) {
        if (p.ownerId !== viewer.id && p.destroyed) continue;
        dot(p.x, p.z, 7, p.destroyed ? null : C.part, p.ownerId === viewer.id ? '#fff' : C.part);
      }
      legend.push(['Body part (yours ringed white)', C.part]);
      const { altar } = state.map;
      g.fillStyle = C.killer;
      g.fillRect(altar.x * k - 9, altar.z * k - 5, 18, 10);
      legend.push(['Altar', C.killer]);
    }

    for (const m of state.mirrors) {
      const px = Math.cos(m.yaw) * 9, pz = -Math.sin(m.yaw) * 9;
      g.beginPath();
      g.moveTo(m.x * k - px, m.z * k - pz);
      g.lineTo(m.x * k + px, m.z * k + pz);
      g.lineWidth = m.kind === 'standing' ? 6 : 4;
      // Survivors are never told a mirror is cursed. They have to notice.
      g.strokeStyle = !survivor && m.cursed ? C.cursed : C.mirror;
      g.stroke();
    }
    legend.push(['Mirror', C.mirror]);
    if (!survivor) legend.push(['Cursed mirror', C.cursed]);
    g.setLineDash([8, 7]);
    g.strokeStyle = 'rgba(200,120,255,.75)';
    g.lineWidth = 2.5;
    for (const p of state.passages) {
      const a = state.mirrors.find((m) => m.id === p.a), b = state.mirrors.find((m) => m.id === p.b);
      if (!a || !b) continue;
      g.beginPath();
      g.moveTo(a.x * k, a.z * k);
      g.lineTo(b.x * k, b.z * k);
      g.stroke();
    }
    g.setLineDash([]);

    const r = state.relic;
    if (r.where !== 'carried' || survivor) {
      const at = r.where === 'carried' ? null : r;
      if (at) { g.save(); g.translate(at.x * k, at.z * k); g.rotate(Math.PI / 4); g.fillStyle = C.relic; g.fillRect(-7, -7, 14, 14); g.restore(); }
    }
    legend.push(['Relic', C.relic]);

    for (const a of state.actors) {
      if (a.id === viewer.id || a.zone !== 'mansion' || a.status !== 'alive') continue;
      if (a.side === viewer.side) arrow(a, survivor ? hex(CLASS_COLOURS[a.cls]) : '#ff8a7a', 9);
      else if (!survivor && state.reveals.some((v) => v.actorId === a.id && v.until > t)) dot(a.x, a.z, 9, '#fff', C.killer);
    }
    if (survivor) {
      const pulse = 9 + Math.sin(t * 9) * 2.5;
      for (const v of visibleKillers(state)) dot(v.x, v.z, pulse, C.killer, 'rgba(255,90,90,.45)');
      legend.push(['Killer, seen now', C.killer]);
    }
    if (viewer.zone === 'mansion') arrow(viewer, '#fff', 12);

    const text = legend.map(([l, c]) => `<span><i style="background:${c}"></i>${l}</span>`).join('');
    if (this.keyText !== text) this.key.innerHTML = this.keyText = text;
  }
}
