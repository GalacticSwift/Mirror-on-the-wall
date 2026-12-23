// All sound is generated here with the Web Audio API. There are no audio files.

const VOWELS = [[620, 1080, 2400], [320, 860, 2250], [420, 1900, 2500], [280, 2200, 2900], [500, 920, 2300]];

export class Sound {
  constructor() {
    this.ctx = null;
    this.volume = 0.8;
    this.muted = false;
    this.nextBeat = 0;
    this.nextCreak = 0;
    this.onBeat = () => {}; // lets the picture pulse in time with the heartbeat
  }

  /** Must be called from a click: browsers refuse sound before one. */
  start() {
    if (this.ctx) return void this.ctx.resume();
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return;
    const ctx = this.ctx = new Ctx();
    this.master = ctx.createGain();
    this.master.gain.value = this.muted ? 0 : this.volume;
    const limit = ctx.createDynamicsCompressor();
    limit.threshold.value = -14;
    limit.ratio.value = 8;
    this.master.connect(limit).connect(ctx.destination);

    this.noise = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
    const d = this.noise.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;

    // A big empty house.
    const tail = ctx.createBuffer(2, ctx.sampleRate * 2.6, ctx.sampleRate);
    for (let c = 0; c < 2; c++) {
      const t = tail.getChannelData(c);
      for (let i = 0; i < t.length; i++) t[i] = (Math.random() * 2 - 1) * (1 - i / t.length) ** 3.2;
    }
    this.room = ctx.createConvolver();
    this.room.buffer = tail;
    const wet = ctx.createGain();
    wet.gain.value = 0.32;
    this.room.connect(wet).connect(this.master);
    this.drone();
  }

  setVolume(v) {
    this.volume = v;
    if (this.ctx) this.master.gain.setTargetAtTime(this.muted ? 0 : v, this.ctx.currentTime, 0.05);
  }

  /** Quietens everything while paused or in menus. */
  duck(on) {
    if (this.ctx) this.master.gain.setTargetAtTime(this.muted ? 0 : this.volume * (on ? 0.25 : 1), this.ctx.currentTime, 0.2);
  }

  drone() {
    const { ctx } = this;
    this.bed = ctx.createGain();
    this.bed.gain.value = 0.05;
    const low = ctx.createBiquadFilter();
    low.type = 'lowpass';
    low.frequency.value = 190;
    this.bedFilter = low;
    for (const f of [41.2, 41.9, 61.7, 82.6]) {
      const o = ctx.createOscillator();
      o.type = 'sawtooth';
      o.frequency.value = f;
      o.connect(low);
      o.start();
    }
    const air = ctx.createBufferSource();
    air.buffer = this.noise;
    air.loop = true;
    const airGain = ctx.createGain();
    airGain.gain.value = 0.35;
    air.connect(airGain).connect(low);
    air.start();
    low.connect(this.bed).connect(this.master);
  }

  // --- building blocks -------------------------------------------------

  out(gain, pan = 0, wet = 0.5) {
    const g = this.ctx.createGain();
    g.gain.value = gain;
    const p = this.ctx.createStereoPanner();
    p.pan.value = Math.max(-1, Math.min(1, pan));
    g.connect(p).connect(this.master);
    if (wet > 0) {
      const w = this.ctx.createGain();
      w.gain.value = wet;
      p.connect(w).connect(this.room);
    }
    return g;
  }

  tone({ type = 'sine', from, to = from, at = 0, time = 0.3, gain = 0.3, attack = 0.005, pan = 0, wet = 0.5 }) {
    const { ctx } = this, t = ctx.currentTime + at;
    const o = ctx.createOscillator();
    o.type = type;
    o.frequency.setValueAtTime(Math.max(1, from), t);
    o.frequency.exponentialRampToValueAtTime(Math.max(1, to), t + time);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(1, t + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, t + time);
    o.connect(g).connect(this.out(gain, pan, wet));
    o.start(t);
    o.stop(t + time + 0.05);
  }

  hiss({ filter = 'bandpass', from = 1000, to = from, q = 1, at = 0, time = 0.2, gain = 0.3, attack = 0.003, pan = 0, wet = 0.4 }) {
    const { ctx } = this, t = ctx.currentTime + at;
    const s = ctx.createBufferSource();
    s.buffer = this.noise;
    const f = ctx.createBiquadFilter();
    f.type = filter;
    f.Q.value = q;
    f.frequency.setValueAtTime(from, t);
    f.frequency.exponentialRampToValueAtTime(Math.max(20, to), t + time);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(1, t + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, t + time);
    s.connect(f).connect(g).connect(this.out(gain, pan, wet));
    s.start(t, Math.random());
    s.stop(t + time + 0.05);
  }

  // --- the warnings ----------------------------------------------------

  /** Called every frame. bpm 0 means no killer is near enough to feel. */
  heartbeat(bpm, near) {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    if (!bpm) return void (this.nextBeat = 0);
    if (!this.nextBeat) this.nextBeat = now + 0.05;
    // Never wait out a slow beat that was scheduled before the killer closed in.
    this.nextBeat = Math.min(this.nextBeat, now + 60 / bpm);
    if (now < this.nextBeat) return;
    const gain = 0.35 + 0.65 * near;
    this.tone({ from: 68, to: 38, time: 0.16, gain, wet: 0.06 });
    this.tone({ from: 54, to: 33, time: 0.2, gain: gain * 0.75, at: Math.min(0.17, 22 / bpm), wet: 0.06 });
    this.onBeat(near);
    this.nextBeat = now + 60 / bpm;
  }

  footstep(level, pan, heavy) {
    if (!this.ctx || level <= 0) return;
    this.tone({ from: heavy ? 82 : 105, to: 42, time: 0.13, gain: 0.5 * level, pan, wet: 0.35 });
    this.hiss({ filter: 'lowpass', from: heavy ? 480 : 760, to: 200, time: 0.09, gain: 0.32 * level, pan });
    if (Math.random() < 0.25) this.creak(0.25 * level, pan);
  }

  ownStep(sprinting) {
    if (!this.ctx) return;
    this.hiss({ filter: 'lowpass', from: 520, to: 160, time: 0.07, gain: sprinting ? 0.09 : 0.04, wet: 0.2 });
  }

  creak(gain = 0.12, pan = Math.random() * 2 - 1) {
    if (!this.ctx) return;
    const base = 210 + Math.random() * 260;
    for (let i = 0; i < 6; i++) this.tone({ type: 'sawtooth', from: base + Math.random() * 90, to: base * 0.8, at: i * 0.045 + Math.random() * 0.02, time: 0.05, gain: gain * 0.5, pan, wet: 0.9 });
  }

  // --- voices ------------------------------------------------------------

  /** A killer speaking: syllables pushed through ring modulation, clipping and a reversed swell. */
  voice(level, pan, cls) {
    if (!this.ctx || level <= 0) return;
    const { ctx } = this, t0 = ctx.currentTime;
    const base = { phantom: 74, butcher: 46, banshee: 112, doppelganger: 86 }[cls] || 60;
    const out = this.out(0.85 * level, pan, 0.9);
    const clip = ctx.createWaveShaper();
    clip.curve = Float32Array.from({ length: 257 }, (_, i) => Math.tanh((i / 128 - 1) * 5));
    const ring = ctx.createGain();
    ring.gain.value = 0;
    const mod = ctx.createOscillator();
    mod.type = 'square';
    mod.frequency.value = 31 + Math.random() * 14;
    mod.connect(ring.gain);
    clip.connect(ring).connect(out);
    const dry = ctx.createGain();
    dry.gain.value = 0.4;
    clip.connect(dry).connect(out);
    const end = t0 + 2.3;
    const throat = ctx.createGain();
    throat.gain.value = 0;
    for (const mult of [1, 1.013, 0.5, 1.49]) {
      const o = ctx.createOscillator();
      o.type = 'sawtooth';
      o.frequency.setValueAtTime(base * mult * 1.15, t0);
      o.frequency.linearRampToValueAtTime(base * mult * 0.8, end);
      o.connect(throat);
      o.start(t0);
      o.stop(end);
    }
    const breath = ctx.createBufferSource();
    breath.buffer = this.noise;
    const bg = ctx.createGain();
    bg.gain.value = 0.35;
    breath.connect(bg).connect(throat);
    breath.start(t0);
    breath.stop(end);
    mod.start(t0);
    mod.stop(end);
    const bands = [0, 1, 2].map((i) => {
      const f = ctx.createBiquadFilter();
      f.type = 'bandpass';
      f.Q.value = 7;
      const g = ctx.createGain();
      g.gain.value = [1.5, 0.9, 0.4][i];
      throat.connect(f).connect(g).connect(clip);
      return f;
    });
    let t = t0 + 0.05;
    while (t < end - 0.3) {
      const len = 0.09 + Math.random() * 0.2;
      const v = VOWELS[Math.floor(Math.random() * VOWELS.length)];
      bands.forEach((f, i) => f.frequency.setTargetAtTime(v[i] * 0.72, t, 0.03));
      throat.gain.setTargetAtTime(0.5, t, 0.015);
      throat.gain.setTargetAtTime(0.02, t + len, 0.025);
      t += len + 0.04 + Math.random() * 0.09;
    }
    throat.gain.setTargetAtTime(0, end - 0.2, 0.05);
    this.hiss({ filter: 'highpass', from: 300, to: 3800, time: 0.5, attack: 0.45, gain: 0.18 * level, pan, at: 1.9 });
  }

  // --- moments ----------------------------------------------------------

  play(name, level = 1, pan = 0) {
    if (!this.ctx || level <= 0.01) return;
    const g = level;
    const glass = (n, spread, len) => {
      for (let i = 0; i < n; i++) this.tone({ type: 'triangle', from: 1700 + Math.random() * spread, time: len * (0.4 + Math.random()), gain: 0.1 * g, at: Math.random() * 0.12, pan, wet: 0.8 });
    };
    const chord = (notes, time, gain, type = 'sine', gap = 0.09) => notes.forEach((f, i) => this.tone({ type, from: f, time, gain: gain * g, at: i * gap, attack: 0.02, pan, wet: 1 }));
    const bank = {
      swing: () => this.hiss({ from: 500, to: 1900, q: 1.4, time: 0.2, attack: 0.06, gain: 0.35 * g, pan }),
      hit: () => { this.tone({ from: 150, to: 45, time: 0.22, gain: 0.8 * g, pan }); this.hiss({ filter: 'lowpass', from: 1600, to: 200, time: 0.16, gain: 0.55 * g, pan }); },
      down: () => { this.tone({ type: 'sawtooth', from: 220, to: 36, time: 1.5, gain: 0.28 * g, pan }); this.hiss({ filter: 'lowpass', from: 900, to: 60, time: 1.3, gain: 0.4 * g, pan }); },
      death: () => chord([55, 58.3, 82.4], 3.2, 0.3, 'sawtooth', 0),
      revive: () => { chord([261, 329, 392, 523], 1.4, 0.13); this.hiss({ filter: 'highpass', from: 800, to: 5000, time: 1, attack: 0.7, gain: 0.12 * g, pan }); },
      stun: () => { this.tone({ type: 'square', from: 900, to: 90, time: 0.45, gain: 0.16 * g, pan }); this.hiss({ filter: 'highpass', from: 2600, time: 0.5, gain: 0.3 * g, pan }); },
      mirror: () => glass(5, 2600, 0.6),
      curse: () => { glass(4, 500, 1.2); this.tone({ type: 'sawtooth', from: 98, to: 49, time: 1.1, gain: 0.2 * g, pan }); },
      cleanse: () => chord([880, 1175, 1480], 0.9, 0.09),
      crack: () => { glass(12, 4200, 0.35); this.hiss({ filter: 'highpass', from: 3500, time: 0.2, gain: 0.35 * g, pan }); },
      passage: () => { this.hiss({ from: 260, to: 3200, q: 5, time: 0.6, attack: 0.3, gain: 0.5 * g, pan }); glass(4, 900, 0.8); },
      partHurt: () => { this.tone({ type: 'sawtooth', from: 320, to: 150, time: 0.6, gain: 0.3 * g, pan }); this.tone({ from: 62, to: 40, time: 0.5, gain: 0.7 * g, pan }); },
      partGone: () => { this.hiss({ filter: 'lowpass', from: 2400, to: 120, time: 0.7, gain: 0.7 * g, pan }); this.tone({ type: 'sawtooth', from: 410, to: 60, time: 1.1, gain: 0.3 * g, pan }); },
      book: () => { chord([73, 110, 146, 155], 3, 0.16, 'sawtooth', 0.12); this.hiss({ from: 200, to: 900, time: 2.4, attack: 1.4, gain: 0.25 * g, pan }); },
      task: () => chord([523, 659, 784], 0.6, 0.12, 'triangle'),
      coin: () => chord([1318, 1760], 0.28, 0.09, 'triangle', 0.06),
      deny: () => this.tone({ type: 'square', from: 140, to: 110, time: 0.18, gain: 0.12 * g, wet: 0.05 }),
      place: () => { this.tone({ from: 170, to: 80, time: 0.12, gain: 0.4 * g, pan }); this.hiss({ filter: 'lowpass', from: 900, time: 0.08, gain: 0.3 * g, pan }); },
      snap: () => { this.hiss({ filter: 'highpass', from: 1800, time: 0.07, gain: 0.8 * g, pan }); this.tone({ type: 'square', from: 700, to: 120, time: 0.12, gain: 0.3 * g, pan }); },
      relic: () => chord([196, 207, 294, 311], 2.2, 0.18, 'triangle', 0.05),
      relicSafe: () => chord([392, 494, 587, 784], 1.1, 0.12, 'triangle'),
      dash: () => this.hiss({ from: 2400, to: 200, q: 2, time: 0.5, gain: 0.5 * g, pan }),
      frenzy: () => { this.tone({ type: 'sawtooth', from: 70, to: 130, time: 0.9, attack: 0.1, gain: 0.45 * g, pan }); this.hiss({ from: 300, to: 800, q: 2, time: 0.9, attack: 0.1, gain: 0.45 * g, pan }); },
      scream: () => { for (const f of [930, 1240, 1377, 1850]) this.tone({ type: 'sawtooth', from: f * 0.7, to: f * 1.25, time: 1.7, attack: 0.08, gain: 0.13 * g, pan, wet: 1 }); this.hiss({ from: 2600, to: 3600, q: 0.8, time: 1.6, attack: 0.08, gain: 0.35 * g, pan }); },
      disguise: () => { glass(3, 300, 0.9); this.tone({ from: 300, to: 620, time: 0.5, gain: 0.12 * g, pan }); },
      ward: () => chord([147, 220, 294, 440], 1.6, 0.16, 'triangle', 0.04),
      eye: () => chord([660, 990, 1320], 1.4, 0.08),
      puzzle: () => chord([440, 554, 659, 880], 0.8, 0.11, 'triangle'),
      wrong: () => { this.tone({ type: 'sawtooth', from: 130, to: 62, time: 0.6, gain: 0.26 * g }); this.tone({ type: 'sawtooth', from: 138, to: 64, time: 0.6, gain: 0.2 * g }); },
      maze: () => { this.hiss({ from: 3000, to: 120, q: 3, time: 1.1, gain: 0.5 * g, pan }); chord([92, 98, 139], 2, 0.2, 'sawtooth', 0); },
      start: () => chord([65, 98, 130, 155], 3.4, 0.2, 'sawtooth', 0.06),
      win: () => chord([262, 330, 392, 523, 659], 2.4, 0.13, 'triangle', 0.14),
      lose: () => chord([196, 185, 147, 98], 2.8, 0.2, 'sawtooth', 0.32),
      click: () => this.tone({ type: 'triangle', from: 620, to: 420, time: 0.06, gain: 0.12 * g, wet: 0.05 }),
    };
    if (bank[name]) bank[name]();
  }

  /** Slow background life: creaks now and then, and a darker drone under pressure. */
  ambience(tension, ghostly) {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    this.bedFilter.frequency.setTargetAtTime(ghostly ? 420 : 150 + tension * 260, now, 0.6);
    this.bed.gain.setTargetAtTime(ghostly ? 0.075 : 0.045 + tension * 0.05, now, 0.6);
    if (now > this.nextCreak) {
      if (this.nextCreak) this.creak(0.05 + Math.random() * 0.07);
      this.nextCreak = now + 7 + Math.random() * 16;
    }
  }
}
