// The four purgatory puzzles as clickable panels. The rules live in js/sim/puzzles.js.
import { traceBeam } from '../sim/puzzles.js';

const $ = (id) => document.getElementById(id);
const cap = (s) => s[0].toUpperCase() + s.slice(1);

const RUNES = {
  crow: '<path d="M6 34c8-2 12-12 20-16 4-7 12-9 17-4l7 3-8 3c0 14-12 22-24 20l-8 6 3-8z"/><circle cx="38" cy="16" r="1.8" fill="#141317"/>',
  skull: '<path d="M27 6C15 6 8 14 8 25c0 6 3 10 7 12v9h24v-9c4-2 7-6 7-12C46 14 39 6 27 6z"/><g fill="#141317"><circle cx="19" cy="25" r="5"/><circle cx="35" cy="25" r="5"/><path d="M27 31l3 6h-6z"/></g>',
  moon: '<path d="M36 6a21 21 0 1 0 0 42 25 25 0 0 1 0-42z"/>',
  key: '<path d="M18 5a11 11 0 0 0-3 21.600V49h7v-5h6v-6h-6V26.500A11 11 0 0 0 18 5zm0 6a5 5 0 1 1 0 10 5 5 0 0 1 0-10z" fill-rule="evenodd" transform="translate(8 0)"/>',
  serpent: '<path d="M40 8c-12-4-26 0-26 10s24 8 24 17-14 9-24 5" fill="none" stroke="currentColor" stroke-width="6" stroke-linecap="round"/><circle cx="42" cy="9" r="5"/>',
  candle: '<path d="M27 4c6 7 7 10 7 13a7 7 0 0 1-14 0c0-3 1-6 7-13z"/><path d="M20 27h14v18H20zM13 45h28v5H13z"/>',
  eye: '<path d="M3 27c8-13 16-17 24-17s16 4 24 17c-8 13-16 17-24 17S11 40 3 27z"/><circle cx="27" cy="27" r="10" fill="#141317"/><circle cx="27" cy="27" r="4.500"/>',
  thorn: '<path d="M27 50V6M27 40l-14-9 14 1M27 30l14-9-14 1M27 20l-12-8 12 1" stroke="currentColor" stroke-width="4" fill="currentColor" stroke-linejoin="round"/>',
};
const rune = (name) => `<svg viewBox="0 0 54 54" fill="currentColor" aria-hidden="true">${RUNES[name] || ''}</svg>`;
const statue = '<svg viewBox="0 0 44 54" fill="#6d6a74" aria-hidden="true"><path d="M22 3c-6 0-9 5-9 11 0 5 2 9 5 11-8 2-13 8-14 17h36c-1-9-6-15-14-17 3-2 5-6 5-11 0-6-3-11-9-11z"/><path d="M2 44h40v7H2z" fill="#4c4a53"/></svg>';
const candle = (lit) => `<svg viewBox="0 0 24 40" aria-hidden="true">${lit ? '<path d="M12 1c5 6 6 8 6 11a6 6 0 0 1-12 0c0-3 1-5 6-11z" fill="#ffd98a"/>' : ''}<path d="M11 16h2v5h-2z" fill="#0c0b0d"/><path d="M6 21h12v18H6z" fill="${lit ? '#efe2bd' : '#57525a'}"/></svg>`;

const TITLES = { candles: 'Candles', beam: 'The light', statues: 'Liars', runes: 'The order of things' };
const HELP = {
  candles: 'Light every candle. Touching one also changes its neighbours above, below and beside it.',
  beam: 'Turn the small mirrors until the beam reaches the eye.',
  statues: 'Exactly one statue tells the truth. Every other statement is a lie. Choose the honest one.',
  runes: 'Put the symbols in the one order that fits every clue. Click two to swap them.',
};

export class PuzzleUi {
  constructor(send) {
    this.send = send; // (index, action) => void
    this.index = -1;
    this.key = '';
    this.held = -1;
    $('puzzle-body').addEventListener('click', (e) => this.click(e));
    $('puzzle-body').addEventListener('keydown', (e) => {
      if ((e.key === 'Enter' || e.key === ' ') && e.target.closest('[data-cell]') && e.target.tagName !== 'BUTTON') {
        e.preventDefault();
        this.click(e);
      }
    });
  }

  get open() { return this.index >= 0; }

  show(index) {
    this.index = index;
    this.key = '';
    this.held = -1;
    $('puzzle-note').textContent = '';
    $('puzzle').hidden = false;
  }

  hide() {
    this.index = -1;
    $('puzzle').hidden = true;
  }

  note(text, wrong) {
    $('puzzle-note').textContent = text;
    if (!wrong) return;
    this.held = -1;
    this.key = '';
    $('puzzle').classList.remove('wrong');
    void $('puzzle').offsetWidth; // restart the shake
    $('puzzle').classList.add('wrong');
  }

  /** Called every frame while open; only redraws when the puzzle changed. */
  update(puzzle, timeText) {
    if (!this.open || !puzzle) return;
    $('puzzle-time').textContent = timeText;
    const key = JSON.stringify(puzzle) + this.held;
    if (key === this.key) return;
    this.key = key;
    $('puzzle-title').textContent = TITLES[puzzle.type];
    $('puzzle-help').textContent = HELP[puzzle.type];
    const focused = document.activeElement?.closest?.('#puzzle-body [data-cell]')?.dataset.cell;
    $('puzzle-body').innerHTML = this[puzzle.type](puzzle.data);
    if (focused !== undefined) $('puzzle-body').querySelector(`[data-cell="${focused}"]`)?.focus();
  }

  click(e) {
    const el = e.target.closest('[data-cell],[data-choose],[data-rune],[data-submit]');
    if (!el) return;
    const d = el.dataset;
    $('puzzle-note').textContent = '';
    if (d.cell !== undefined) this.send(this.index, { cell: Number(d.cell) });
    else if (d.choose !== undefined) this.send(this.index, { choose: Number(d.choose) });
    else if (d.submit !== undefined) this.send(this.index, { submit: true });
    else {
      const i = Number(d.rune);
      if (this.held < 0) this.held = i;
      else {
        if (this.held !== i) this.send(this.index, { swap: [this.held, i] });
        this.held = -1;
      }
    }
  }

  candles({ size, lit }) {
    return `<div class="candles" style="grid-template-columns:repeat(${size},1fr)">${lit.map((on, i) => `<button data-cell="${i}" class="${on ? 'lit' : ''}" aria-label="Candle ${i + 1}, ${on ? 'lit' : 'out'}">${candle(on)}</button>`).join('')}</div>`;
  }

  beam(data) {
    const s = 60, { cols, rows, source, target, cells } = data;
    const { path, hit } = traceBeam(data);
    const mid = (c) => [(c.col + 0.5) * s, (c.row + 0.5) * s];
    const back = { n: [0, 1], s: [0, -1], e: [-1, 0], w: [1, 0] }[source.dir];
    const [sx, sy] = mid(source);
    const from = [sx + back[0] * s * 0.72, sy + back[1] * s * 0.72];
    const points = [from, ...path.map(mid)].map((p) => p.join(',')).join(' ');
    const grid = cells.map((c, i) => {
      const x = (i % cols) * s, y = Math.floor(i / cols) * s;
      const base = `<rect x="${x + 1.5}" y="${y + 1.5}" width="${s - 3}" height="${s - 3}" fill="${c?.kind === 'block' ? '#050506' : '#1e1c21'}"/>`;
      if (c?.kind !== 'mirror') return base;
      const a = c.turn ? [12, 12, s - 12, s - 12] : [12, s - 12, s - 12, 12];
      return `<g data-cell="${i}" role="button" tabindex="0" aria-label="Mirror, row ${Math.floor(i / cols) + 1}, column ${(i % cols) + 1}">${base}<line x1="${x + a[0]}" y1="${y + a[1]}" x2="${x + a[2]}" y2="${y + a[3]}" stroke="#a9c8d8" stroke-width="6" stroke-linecap="round"/></g>`;
    }).join('');
    const [tx, ty] = mid(target);
    return `<svg class="beam" viewBox="${-s * 0.6} ${-s * 0.6} ${(cols + 1.2) * s} ${(rows + 1.2) * s}">${grid}
      <polyline points="${points}" fill="none" stroke="#ffe9b0" stroke-width="5" stroke-linejoin="round" opacity=".92" pointer-events="none"/>
      <circle cx="${from[0]}" cy="${from[1]}" r="10" fill="#ffe9b0"/>
      <g transform="translate(${tx - 22} ${ty - 22}) scale(.82)" color="${hit ? '#ffe9b0' : '#c2323a'}" fill="currentColor" pointer-events="none">${RUNES.eye}</g></svg>`;
  }

  statues({ statues }) {
    return `<div class="statues">${statues.map((s, i) => `<button data-choose="${i}">${statue}<span><b>${s.name}</b>${s.text}</span></button>`).join('')}</div>`;
  }

  runes({ order, clues }) {
    return `<div class="runes">${order.map((r, i) => `<button data-rune="${i}" class="${this.held === i ? 'held' : ''}" aria-pressed="${this.held === i}">${rune(r)}${cap(r)}</button>`).join('')}</div>
      <ul class="clues">${clues.map((c) => `<li>${c.text}</li>`).join('')}</ul><button data-submit>This is the order</button>`;
  }
}
