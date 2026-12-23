// The floor plan. It shows only what the viewer's side is entitled to know.
import { visibleKillers } from '../sim/mirrors.js';
import { CLASS_COLOURS } from './models.js';

const hex = (n) => `#${n.toString(16).padStart(6, '0')}`;
const C = {
  floor: '#24232a', room: '#2f2d36', wall: '#0c0c10', name: '#8d8678', killer: '#ff3b3b', mirror: '#a9c8d8',
  cursed: '#9a55c8', solo: '#e8c169', duo: '#7fd0ff', book: '#ff7a5c', relic: '#ffd98a', part: '#c2323a', trap: '#c9c9c9',
};

export class MapView {
  constructor(root) {
    this.root = root;
    this.canvas = root.querySelector('canvas');
    this.key = root.querySelector('#map-key');
    this.base = null;
  }

  // Walls and room names never change, so they are painted once.
  paintBase(map) {
    const { grid } = map, s = 24;
    const c = document.createElement('canvas');
    c.width = grid.cols * s;
    c.height = grid.rows * s;
    const g = c.getContext('2d');
    g.fillStyle = C.wall;
    g.fillRect(0, 0, c.width, c.height);
    for (let cz = 0; cz < grid.rows; cz++) {
      for (let cx = 0; cx < grid.cols; cx++) {
        const v = grid.cells[cz * grid.cols + cx];
        if (v === 1) continue;
        g.fillStyle = v === 2 ? '#3a363f' : C.floor;
        g.fillRect(cx * s, cz * s, s, s);
      }
    }
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    for (const r of map.rooms) {
      const k = s / 2;
      g.fillStyle = r.id === map.baseRoomId ? 'rgba(120,175,200,.16)' : r.id === map.lairRoomId ? 'rgba(200,50,50,.16)' : 'rgba(255,255,255,.035)';
      g.fillRect(r.x0 * k, r.z0 * k, (r.x1 - r.x0) * k, (r.z1 - r.z0) * k);
      g.fillStyle = C.name;
      let size = 23;
      do g.font = `${size}px "IM Fell English", Georgia, serif`; while (g.measureText(r.name).width > (r.x1 - r.x0) * k - 8 && --size > 11);
      g.fillText(r.name, ((r.x0 + r.x1) / 2) * k, ((r.z0 + r.z1) / 2) * k);
    }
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
