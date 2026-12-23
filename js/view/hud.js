// Everything drawn over the 3D view during a match. Reads the state, never changes it.
import { CONFIG } from '../config.js';
import { canBuy, priceFor } from '../sim/items.js';
import { inBase } from '../sim/map.js';
import { getActor, isStunned, isRooted, isWeakened } from '../sim/state.js';

const $ = (id) => document.getElementById(id);
/** The back end names the winning team in the plural. */
export const didWin = (state, me) => state.result?.winner === `${me.side}s`;
export const clock = (s) => {
  const t = Math.max(0, Math.ceil(s));
  return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`;
};
// Only touch the page when something really changed.
const last = new Map();
function set(el, key, value) {
  const id = `${el.id || el.dataset.k}:${key}`;
  if (last.get(id) === value) return;
  last.set(id, value);
  if (key === 'html') el.innerHTML = value;
  else if (key === 'text') el.textContent = value;
  else if (key === 'class') el.className = value;
  else if (key === 'width') el.style.width = value;
  else el[key] = value;
}

const BLURB = {
  shard: 'Costs 4% of the Great Mirror. Shows killers within 8 m.',
  standing: 'Costs 10% of the Great Mirror. Shows killers within 12 m.',
  salt: 'Throw it. Stuns a killer for 3 seconds. Two per match.',
  dagger: 'Three uses. Stuns for 6 seconds up close.',
  trap: 'Holds a killer for 5 seconds and shows where they are.',
  fakeDoor: 'Goes on a wall. Drops a killer into a maze, once.',
  medkit: 'Restores 50 health.',
  glue: 'Repairs the Great Mirror by 15%. Use it in the base.',
};

const GLITCH = ['̸', '̷', '̴', '̶', '͠', '͝', '̈́', '̽'];
const TAUNTS = {
  phantom: ['you looked away', 'i am in the wall', 'hold your breath'],
  butcher: ['meat', 'come and be weighed', 'the knife remembers you'],
  banshee: ['i can hear your ribs', 'sing with me', 'your name is on my tongue'],
  doppelganger: ['i wore you yesterday', 'which one of you is me', 'smile for me'],
};

const SHORT = { shard: 'Shard', standing: 'Mirror', salt: 'Salt', dagger: 'Dagger', trap: 'Trap', fakeDoor: 'Fake door', medkit: 'Medkit', glue: 'Glue' };

export class Hud {
  constructor() {
    this.markers = new Map();
    this.slotState = '';
  }

  reset() {
    last.clear();
    $('messages').innerHTML = '';
    $('banner').innerHTML = '';
    for (const m of this.markers.values()) m.remove();
    this.markers.clear();
  }

  message(text, tone = '') {
    const box = $('messages');
    if (box.firstChild?.textContent === text) return;
    const p = document.createElement('p');
    p.textContent = text;
    p.className = tone;
    box.prepend(p);
    while (box.children.length > 6) box.lastChild.remove();
    setTimeout(() => p.classList.add('fading'), 6500);
    setTimeout(() => p.remove(), 7200);
  }

  speak(cls) {
    const lines = TAUNTS[cls] || TAUNTS.phantom;
    this.line = lines[Math.floor(Math.random() * lines.length)];
    this.glitchAt = 0;
  }

  speech(level, now) {
    const el = $('speech');
    el.style.opacity = level > 0.03 ? Math.min(1, level * 1.4) : 0;
    if (level <= 0.03 || !this.line || now < (this.glitchAt || 0)) return;
    this.glitchAt = now + 0.09;
    el.textContent = [...this.line].map((ch) => (ch === ' ' ? ch : (Math.random() < 0.12 ? '▒' : ch) + (Math.random() < 0.6 ? GLITCH[Math.floor(Math.random() * GLITCH.length)] : ''))).join('');
    el.style.marginLeft = `${(Math.random() - 0.5) * 12 * level}px`;
  }

  update(state, me, view, extra) {
    const survivor = me.side === 'survivor';
    const placing = state.phase === 'placement';
    set($('clock'), 'text', placing ? clock(state.placementEndsAt - state.time) : clock(state.clock));
    set($('phase'), 'text', placing ? (survivor ? 'The killers are hiding their parts' : 'Hide your body parts') : survivor ? 'Survive until zero' : 'Before it runs out');
    const g = Math.round(state.greatMirror.integrity);
    set($('great').querySelector('b'), 'width', `${g}%`);
    set($('great').querySelector('em'), 'text', `${g}%`);
    const r = state.relic;
    const carrier = r.carrierId && getActor(state, r.carrierId);
    const lifting = state.actors.find((a) => a.side === 'killer' && a.channel && /relic|lift/i.test(a.channel.kind));
    set($('relic'), 'text', r.where === 'carried' ? (carrier === me ? 'You have the relic. Take it to the altar.' : 'The relic is being carried off!')
      : r.where === 'dropped' ? 'The relic is on the floor!' : lifting ? 'Something is lifting the relic!' : 'The relic is in place');
    set($('relic'), 'class', r.where !== 'home' || lifting ? 'danger' : '');

    this.roster(state, me);
    this.self(state, me);
    this.slots(state, me);
    this.prompt(extra.prompt);
    set($('banner'), 'html', extra.banner || '');
    $('crosshair').hidden = view !== me;
  }

  roster(state, me) {
    const rows = state.actors.filter((a) => a.side === me.side && a !== me).map((a) => {
      const cfg = a.side === 'survivor' ? CONFIG.survivors[a.cls] : CONFIG.killers[a.cls];
      if (a.status === 'dead') return `<div class="gone">${cfg.name}</div>`;
      if (a.status === 'purgatory') return `<div class="out">${cfg.name} in purgatory ${clock(a.purgatory.deadline - state.time)}</div>`;
      if (a.side === 'killer') return `<div>${cfg.name}${a.zone !== 'mansion' ? ', lost in a maze' : isStunned(state, a) ? ', stunned' : ''}</div>`;
      return `<div class="${a.hp <= 40 ? 'hurt' : ''}">${cfg.name}<span class="bar"><b style="width:${Math.ceil((a.hp / a.maxHp) * 20) * 5}%"></b></span></div>`;
    });
    if (me.side === 'killer') {
      const up = state.actors.filter((a) => a.side === 'survivor' && a.status === 'alive').length;
      rows.push(`<div>Survivors standing: ${up} of 4</div>`);
    }
    set($('roster'), 'html', rows.join(''));
  }

  self(state, me) {
    const survivor = me.side === 'survivor';
    const cfg = survivor ? CONFIG.survivors[me.cls] : CONFIG.killers[me.cls];
    $('health').hidden = $('stamina').hidden = !survivor;
    if (survivor) {
      set($('health').querySelector('b'), 'width', `${(me.hp / me.maxHp) * 100}%`);
      set($('health').querySelector('em'), 'text', String(Math.ceil(me.hp)));
      set($('stamina').querySelector('b'), 'width', `${Math.round((me.stamina / CONFIG.survivor.staminaMax) * 100)}%`);
    }
    const wait = me.abilityReadyAt - state.time;
    const locked = !survivor && isWeakened(state);
    const active = !survivor && Math.max(me.abilityUntil || 0, me.disguiseUntil || 0) > state.time;
    let line = `<kbd>Q</kbd>${cfg.ability.name}`;
    if (locked) line += `, silenced by the book ${Math.ceil(state.book.weakenedUntil - state.time)}`;
    else if (active) line += ', active';
    else if (wait > 0) line += `, ${Math.ceil(wait)}`;
    if (isStunned(state, me)) line = 'Stunned';
    else if (isRooted(state, me)) line = 'Caught in a snare';
    set($('ability'), 'html', line);
    set($('ability'), 'class', locked || wait > 0 ? 'wait' : '');
    set($('wallet'), 'text', survivor ? `$${me.money}` : '');
  }

  slots(state, me) {
    let html;
    if (me.side === 'survivor') {
      html = CONFIG.itemOrder.map((k, i) => {
        const n = me.items[k] || 0, name = SHORT[k];
        return `<div class="slot ${n ? '' : 'empty'} ${me.selected === k && n ? 'on' : ''}" data-name="${CONFIG.items[k].name}"><kbd>${i + 1}</kbd>${n ? `<strong>${n}</strong>` : ''}<span>${name}</span></div>`;
      }).join('');
    } else {
      const parts = CONFIG.killers[me.cls].parts;
      html = Object.keys(parts).map((type, i) => {
        const p = state.parts.find((q) => q.ownerId === me.id && q.type === type);
        const status = !p ? 'not placed' : p.destroyed ? 'destroyed' : 'intact';
        return `<div class="slot ${!p ? 'whole' : p.destroyed ? 'gone' : 'whole on'}">${!p ? `<kbd>${i + 1}</kbd>` : ''}<span>${parts[type].name}</span>${status}</div>`;
      }).join('');
    }
    set($('slots'), 'html', html);
  }

  prompt(p) {
    set($('prompt'), 'hidden', !p);
    if (!p) return;
    set($('prompt-text'), 'html', p.html);
    const bar = p.progress > 0;
    $('prompt-bar').style.visibility = bar ? 'visible' : 'hidden';
    if (bar) $('prompt-bar').firstElementChild.style.width = `${Math.min(100, p.progress * 100)}%`;
  }

  /** Labels pinned to places in the world. `list` = [{id, text, x, y, colour, ring}] in screen pixels. */
  pins(list) {
    const seen = new Set();
    for (const m of list) {
      seen.add(m.id);
      let el = this.markers.get(m.id);
      if (!el) {
        el = document.createElement('div');
        el.className = `marker${m.ring ? ' ring' : ''}`;
        $('markers').append(el);
        this.markers.set(m.id, el);
      }
      if (el.textContent !== m.text) el.textContent = m.text;
      el.style.color = m.colour;
      el.style.transform = `translate(${m.x}px, ${m.y}px) translate(-50%, -8px)`;
    }
    for (const [id, el] of this.markers) if (!seen.has(id)) { el.remove(); this.markers.delete(id); }
  }

  // --- shop ---------------------------------------------------------------

  shop(state, me, note) {
    $('shop-money').textContent = `$${me.money}`;
    const html = CONFIG.itemOrder.map((k, i) => {
      const it = CONFIG.items[k];
      const check = canBuy(state, me, k);
      const cost = CONFIG.mirror[k] ? `${CONFIG.mirror[k].cost}% mirror` : `$${priceFor(me, k)}`;
      return `<button class="ware" data-buy="${k}" ${check.ok ? '' : 'disabled'}><b>${i + 1}. ${it.name}</b><em>${cost}</em><span>${BLURB[k]}</span>${check.ok ? '' : `<span>${check.reason}</span>`}</button>`;
    }).join('');
    set($('shop-items'), 'html', html);
    if (note !== undefined) $('shop-note').textContent = note;
  }

  static canShop(state, me) {
    return me.side === 'survivor' && me.status === 'alive' && me.zone === 'mansion' && inBase(state.map, me.x, me.z);
  }

  // --- results --------------------------------------------------------------

  results(state, me) {
    const { reason } = state.result;
    const won = didWin(state, me);
    $('result-title').textContent = won ? 'You won' : 'You lost';
    $('result-reason').textContent = {
      time: 'The clock ran out and the relic never left the house.',
      wipe: 'All four survivors were out at once.',
      relic: 'The relic was laid on the altar.',
    }[reason];
    const num = (v) => `<td class="n">${v || 0}</td>`;
    const name = (a) => (a.side === 'survivor' ? CONFIG.survivors : CONFIG.killers)[a.cls].name + (a === me ? ' (you)' : '');
    const row = (a, cells) => `<tr class="${a === me ? 'me' : ''}"><td>${name(a)}</td>${cells}</tr>`;
    const s = state.actors.filter((a) => a.side === 'survivor'), k = state.actors.filter((a) => a.side === 'killer');
    $('result-table').innerHTML = `<table><tr><th>Survivors</th><th>Fate</th><th class="n">Tasks</th><th class="n">Mirrors</th><th class="n">Parts destroyed</th><th class="n">Stuns</th><th class="n">Times down</th></tr>
      ${s.map((a) => row(a, `<td>${{ alive: 'Alive', purgatory: 'In purgatory', dead: 'Dead' }[a.status]}</td>${num(a.stats.tasks)}${num(a.stats.mirrors)}${num(a.stats.parts)}${num(a.stats.stuns)}${num(a.stats.downs)}`)).join('')}</table>
      <table style="margin-top:14px"><tr><th>Killers</th><th class="n">Hits</th><th class="n">Downs</th><th class="n">Mirrors sabotaged</th><th class="n">Times stunned</th><th class="n">Parts left</th></tr>
      ${k.map((a) => row(a, `${num(a.stats.hits)}${num(a.stats.downs)}${num(a.stats.sabotages)}${num(a.stats.stunned)}<td class="n">${state.parts.filter((p) => p.ownerId === a.id && !p.destroyed).length} of 3</td>`)).join('')}</table>`;
  }
}
