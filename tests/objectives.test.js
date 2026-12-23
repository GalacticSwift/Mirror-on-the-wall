import test from 'node:test';
import assert from 'node:assert/strict';
import { CONFIG } from '../js/config.js';
import { roomAt } from '../js/sim/map.js';
import { isDisguised, speedFactor } from '../js/sim/killers.js';
import { createState, isWeakened, killers, livingSurvivors } from '../js/sim/state.js';
import { complete, hold, init, interactions, update } from '../js/sim/objectives.js';

const DT = CONFIG.step;
const { soloCount, soloTime, soloPay, duoCount, duoTime, duoPay, respawn } = CONFIG.tasks;
const SCAVENGER = CONFIG.survivors.scavenger.taskSpeed;
const TOLERANCE = 1e-6;

function setup(seed = 7) {
  const state = createState({ seed, killers: ['butcher', 'doppelganger'] });
  init(state);
  state.phase = 'match';
  state.time = state.placementEndsAt;
  const byClass = Object.fromEntries(livingSurvivors(state).map(s => [s.cls, s]));
  return { state, ...byClass, solo: tasksOf(state, 'solo')[0], duo: tasksOf(state, 'duo')[0] };
}

const tasksOf = (state, kind) => state.tasks.filter(t => t.kind === kind);
const targetFor = (state, actor, id) => interactions(state, actor).find(i => i.id === id);
const eventsOf = (state, type) => state.events.filter(e => e.type === type);
const snapshot = state => structuredClone({ ...state, rng: null });
const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < TOLERANCE, `${actual} is not ${expected}`);

// Drives the hooks in the order the contract gives for a step. holders maps actor id to target id.
function tick(state, holders = {}, { dt = DT, between } = {}) {
  state.events.length = 0;
  state.time += dt;
  for (const actor of state.actors) {
    const target = holders[actor.id] && targetFor(state, actor, holders[actor.id]);
    if (!target) {
      actor.channel = null;
      continue;
    }
    const { kind, id, label, duration } = target;
    if (actor.channel?.id !== id) actor.channel = { kind, id, label, progress: 0, duration };
    if (target.shared) {
      hold(state, actor, target, dt);
      continue;
    }
    actor.channel.progress += dt;
    if (actor.channel.progress + TOLERANCE < duration) continue;
    actor.channel = null;
    complete(state, actor, target);
  }
  between?.();
  update(state, dt);
}

function run(state, seconds, holders) {
  const steps = Math.round(seconds / DT);
  const events = [];
  for (let i = 0; i < steps; i++) {
    tick(state, holders);
    events.push(...state.events);
  }
  return events;
}

function finishDuo(state, task, actors) {
  const holders = Object.fromEntries(actors.map(a => [a.id, task.id]));
  for (let i = 0; i < duoTime / DT + 2; i++) {
    tick(state, holders);
    if (eventsOf(state, 'taskDone').length) return i + 1;
  }
  return assert.fail('The two-person task never finished');
}

function assertSpots(state) {
  const active = state.tasks.filter(t => t.active);
  assert.equal(new Set(active.map(t => t.spotId)).size, active.length);
  assert.equal(new Set(active.map(t => roomAt(state.map, t.x, t.z).id)).size, active.length);
  assert.equal(new Set(active.map(t => t.name)).size, active.length);
  for (const task of active) {
    const spot = state.map.taskSpots.find(s => s.id === task.spotId);
    assert.deepEqual([task.kind, task.x, task.z], [spot.kind, spot.x, spot.z]);
  }
}

test('init puts up the configured tasks, each in a room of its own', () => {
  for (let seed = 0; seed < 100; seed++) {
    const { state } = setup(seed);
    assert.equal(tasksOf(state, 'solo').length, soloCount);
    assert.equal(tasksOf(state, 'duo').length, duoCount);
    assert.equal(new Set(state.tasks.map(t => t.id)).size, state.tasks.length);
    assertSpots(state);
    for (const task of state.tasks) {
      const { active, progress, helpers, respawnAt } = task;
      assert.deepEqual({ active, progress, helpers, respawnAt }, { active: true, progress: 0, helpers: [], respawnAt: 0 });
      assert.ok(task.name);
    }
    const { rng, ...plain } = state;
    assert.deepEqual(JSON.parse(JSON.stringify(plain.tasks)), plain.tasks);
  }
});

test('names never cross between solo and two-person tasks', () => {
  const names = { solo: new Set(), duo: new Set() };
  for (let seed = 0; seed < 100; seed++) {
    for (const task of setup(seed).state.tasks) names[task.kind].add(task.name);
  }
  assert.ok(names.solo.size > soloCount);
  assert.ok(names.duo.size > duoCount);
  assert.ok([...names.solo].every(n => !names.duo.has(n)));
});

test('the layout depends only on the seed', () => {
  assert.deepEqual(setup(3).state.tasks, setup(3).state.tasks);
  const layouts = new Set(Array.from({ length: 20 }, (_, seed) =>
    setup(seed).state.tasks.map(t => t.spotId).join()));
  assert.ok(layouts.size > 15);
});

test('only survivors who are alive in the mansion during the match get anything to do', () => {
  const { state, seer } = setup();
  assert.equal(interactions(state, seer).length, soloCount + duoCount + 1);
  for (const killer of killers(state)) assert.deepEqual(interactions(state, killer), []);
  for (const block of [
    () => { state.phase = 'placement'; },
    () => { state.phase = 'over'; },
    () => { seer.status = 'purgatory'; },
    () => { seer.status = 'dead'; },
    () => { seer.zone = 'maze:door'; },
  ]) {
    const { phase } = state;
    const { status, zone } = seer;
    const target = targetFor(state, seer, state.tasks[0].id);
    const book = interactions(state, seer).find(i => i.kind === 'book');
    block();
    const before = snapshot(state);
    assert.deepEqual(interactions(state, seer), []);
    complete(state, seer, target);
    complete(state, seer, book);
    hold(state, seer, { ...target, id: tasksOf(state, 'duo')[0].id, shared: true }, DT);
    assert.deepEqual(snapshot(state), before);
    state.phase = phase;
    Object.assign(seer, { status, zone });
  }
});

test('solo tasks are timed holds that the Scavenger finishes faster', () => {
  const { state, scavenger, solo } = setup();
  for (const actor of livingSurvivors(state)) {
    const target = targetFor(state, actor, solo.id);
    assert.equal(target.kind, 'task');
    assert.deepEqual([target.x, target.z, target.label], [solo.x, solo.z, solo.name]);
    assert.equal(target.duration, actor === scavenger ? soloTime / SCAVENGER : soloTime);
    assert.ok(!target.shared);
    assert.ok(!target.blocked);
  }
});

test('finishing a solo task pays that survivor once and takes the task down', () => {
  const { state, seer, warden, solo } = setup();
  const { x, z } = solo;
  const target = targetFor(state, seer, solo.id);
  const events = run(state, soloTime, { [seer.id]: solo.id });
  const doneAt = state.time;
  assert.deepEqual(events, [{
    type: 'taskDone', actorId: seer.id, taskId: solo.id, helpers: [seer.id], pay: soloPay, x, z, zone: 'mansion',
  }]);
  assert.equal(seer.money, soloPay);
  assert.deepEqual([seer.stats.tasks, seer.stats.earned], [1, soloPay]);
  assert.equal(solo.active, false);
  assert.deepEqual([solo.helpers, solo.progress], [[], 0]);
  near(solo.respawnAt, doneAt + respawn);
  assert.equal(targetFor(state, warden, solo.id), undefined);

  const before = snapshot(state);
  complete(state, warden, target);
  assert.deepEqual(snapshot(state), before);
});

test('solo tasks list who is working on them and how far they are', () => {
  const { state, seer, scavenger, solo } = setup();
  run(state, 1, { [seer.id]: solo.id });
  assert.deepEqual(solo.helpers, [seer.id]);
  near(solo.progress, 1);
  run(state, 1, { [scavenger.id]: solo.id });
  assert.deepEqual(solo.helpers, [scavenger.id]);
  near(solo.progress, SCAVENGER);
  tick(state);
  assert.deepEqual([solo.helpers, solo.progress], [[], 0]);
});

test('two survivors on one solo task race, and only the first to finish is paid', () => {
  const { state, seer, scavenger, solo } = setup();
  const holders = { [seer.id]: solo.id, [scavenger.id]: solo.id };
  tick(state, holders);
  assert.deepEqual(solo.helpers, [seer.id, scavenger.id]);
  const events = run(state, soloTime, holders);
  assert.equal(events.filter(e => e.type === 'taskDone').length, 1);
  assert.deepEqual([seer.money, scavenger.money], [0, soloPay]);
});

test('a two-person task waits for a partner and says so', () => {
  const { state, seer, warden, duo } = setup();
  const target = targetFor(state, seer, duo.id);
  assert.equal(target.shared, true);
  assert.equal(target.duration, duoTime);
  assert.ok(!target.blocked);
  assert.ok(target.label.startsWith(duo.name));
  assert.match(target.label, /second person/);

  run(state, 2, { [seer.id]: duo.id });
  assert.deepEqual([duo.helpers, duo.progress], [[seer.id], 0]);
  const { kind, id, label, progress, duration } = seer.channel;
  assert.deepEqual({ kind, id, progress, duration }, { kind: 'task', id: duo.id, progress: 0, duration: duoTime });
  assert.match(label, /second person/);
  assert.match(targetFor(state, seer, duo.id).label, /second person/);
  assert.equal(targetFor(state, warden, duo.id).label, duo.name);
});

test('two survivors move the bar together and are each paid in full', () => {
  const { state, seer, warden, duo } = setup();
  const { x, z } = duo;
  const holders = { [seer.id]: duo.id, [warden.id]: duo.id };
  run(state, duoTime / 2, holders);
  assert.deepEqual(duo.helpers, [seer.id, warden.id]);
  near(duo.progress, duoTime / 2);
  for (const actor of [seer, warden]) {
    assert.equal(actor.channel.progress, duo.progress);
    assert.equal(actor.channel.duration, duoTime);
    assert.equal(actor.channel.label, duo.name);
    assert.equal(actor.money, 0);
  }
  const events = run(state, duoTime / 2, holders);
  assert.deepEqual(events, [{
    type: 'taskDone', actorId: seer.id, taskId: duo.id, helpers: [seer.id, warden.id], pay: duoPay, x, z, zone: 'mansion',
  }]);
  for (const actor of [seer, warden]) {
    assert.equal(actor.money, duoPay);
    assert.deepEqual([actor.stats.tasks, actor.stats.earned], [1, duoPay]);
    assert.equal(actor.channel, null);
  }
  assert.deepEqual([duo.active, duo.helpers, duo.progress], [false, [], 0]);
  near(duo.respawnAt, state.time + respawn);
});

test('a two-person task runs at the speed of the faster helper, and pays every helper there at the end', () => {
  const { state, seer, scavenger, warden, vigilante, duo } = setup();
  const steps = finishDuo(state, duo, [seer, scavenger, warden]);
  assert.equal(steps, Math.ceil(duoTime / SCAVENGER / DT));
  assert.deepEqual(eventsOf(state, 'taskDone')[0].helpers, [seer.id, scavenger.id, warden.id]);
  for (const actor of [seer, scavenger, warden]) assert.equal(actor.money, duoPay);
  assert.equal(vigilante.money, 0);
});

test('progress stands still with one helper, drains at a quarter speed with none and stops at zero', () => {
  const { state, seer, warden, vigilante, duo } = setup();
  run(state, 2, { [seer.id]: duo.id, [warden.id]: duo.id });
  run(state, 3, { [warden.id]: duo.id });
  near(duo.progress, 2);
  near(warden.channel.progress, 2);
  assert.match(warden.channel.label, /second person/);
  run(state, 4);
  assert.deepEqual(duo.helpers, []);
  near(duo.progress, 1);
  tick(state, { [vigilante.id]: duo.id });
  near(vigilante.channel.progress, 1);
  run(state, 5);
  assert.equal(duo.progress, 0);
  assert.equal(duo.active, true);
});

test('a helper who left before the end is not paid', () => {
  const { state, seer, warden, vigilante, duo } = setup();
  run(state, duoTime / 2, { [seer.id]: duo.id, [warden.id]: duo.id });
  finishDuo(state, duo, [warden, vigilante]);
  assert.deepEqual([seer.money, warden.money, vigilante.money], [0, duoPay, duoPay]);
});

test('helpers drop anyone hit or taken after their hold, and never count one survivor twice', () => {
  const { state, seer, warden, duo } = setup();
  const holders = { [seer.id]: duo.id, [warden.id]: duo.id };
  const interruptions = [
    () => { seer.channel = null; },
    () => { Object.assign(seer, { status: 'purgatory', zone: 'purgatory:' + seer.id }); },
  ];
  for (const between of interruptions) {
    tick(state, holders);
    const { progress } = duo;
    tick(state, holders, { between });
    assert.deepEqual([duo.helpers, duo.progress], [[warden.id], progress]);
  }
  const { progress } = duo;
  const target = targetFor(state, warden, duo.id);
  hold(state, warden, target, DT);
  hold(state, warden, target, DT);
  update(state, DT);
  assert.deepEqual([duo.helpers, duo.progress], [[warden.id], progress]);
  update(state, DT);
  assert.deepEqual(duo.helpers, []);
});

test('hold and complete ignore the wrong kind of task and targets that are gone', () => {
  const { state, seer, warden, solo, duo } = setup();
  const soloTarget = targetFor(state, seer, solo.id);
  const duoTarget = targetFor(state, seer, duo.id);
  finishDuo(state, duo, [seer, warden]);
  const other = tasksOf(state, 'duo')[1];
  const before = snapshot(state);
  hold(state, seer, soloTarget, DT);
  hold(state, seer, duoTarget, DT);
  hold(state, seer, { kind: 'part', id: other.id }, DT);
  complete(state, seer, duoTarget);
  complete(state, seer, targetFor(state, seer, other.id));
  complete(state, seer, { kind: 'part', id: solo.id });
  assert.deepEqual(snapshot(state), before);
});

test('a finished task comes back after the delay in another room under another name', () => {
  for (const kind of ['solo', 'duo']) {
    for (let seed = 0; seed < 30; seed++) {
      const { state, seer, warden } = setup(seed);
      const task = tasksOf(state, kind)[0];
      const old = { ...task, room: roomAt(state.map, task.x, task.z).id };
      if (kind === 'solo') run(state, soloTime, { [seer.id]: task.id });
      else finishDuo(state, task, [seer, warden]);
      run(state, respawn - DT);
      assert.equal(task.active, false);
      run(state, 2 * DT);
      assert.equal(task.active, true);
      assert.deepEqual([task.id, task.kind, task.progress, task.helpers], [old.id, kind, 0, []]);
      assert.notEqual(roomAt(state.map, task.x, task.z).id, old.room);
      assert.notEqual(task.name, old.name);
      assertSpots(state);
      assert.ok(targetFor(state, seer, task.id));
    }
  }
});

test('tasks that come back together still get rooms and names of their own', () => {
  for (let seed = 0; seed < 50; seed++) {
    const { state } = setup(seed);
    for (const task of state.tasks) Object.assign(task, { active: false, respawnAt: state.time });
    tick(state);
    assert.equal(state.tasks.filter(t => t.active).length, soloCount + duoCount);
    assertSpots(state);
  }
});

test('a task still finds a free spot when every room is taken', () => {
  const { state, solo } = setup();
  const { map } = state;
  const spots = map.rooms.map(room => map.taskSpots.find(s => roomAt(map, s.x, s.z).id === room.id)).filter(Boolean);
  spots.forEach((s, i) => state.tasks.push({ ...solo, id: 'extra' + i, spotId: s.id, x: s.x, z: s.z, kind: s.kind }));
  Object.assign(solo, { active: false, respawnAt: state.time });
  tick(state);
  assert.equal(solo.active, true);
  assert.equal(state.tasks.filter(t => t.spotId === solo.spotId).length, 1);
});

function readBook(state, actor) {
  const target = interactions(state, actor).find(i => i.kind === 'book');
  return run(state, target.duration, { [actor.id]: target.id });
}

test('the book starts on the first lectern as a plain timed read, no faster for the Scavenger', () => {
  const { state } = setup();
  const { book, map } = state;
  const [{ id, x, z }] = map.lecterns;
  assert.deepEqual([book.lecternId, book.x, book.z, book.available], [id, x, z, true]);
  assert.equal(isWeakened(state), false);
  for (const actor of livingSurvivors(state)) {
    const target = interactions(state, actor).find(i => i.kind === 'book');
    assert.deepEqual([target.id, target.x, target.z, target.duration], [id, x, z, CONFIG.book.read]);
    assert.ok(target.label);
    assert.ok(!target.shared);
  }
});

test('reading the book weakens the killers and ends a running frenzy and disguise at once', () => {
  const { state, seer } = setup();
  const [butcher, doppelganger] = killers(state);
  butcher.abilityUntil = state.time + 100;
  butcher.abilityReadyAt = state.time + 200;
  Object.assign(doppelganger, { disguiseAs: seer.id, disguiseUntil: state.time + 100 });
  assert.ok(speedFactor(state, butcher) > 1);
  assert.ok(isDisguised(state, doppelganger));
  const { x, z, lecternId } = state.book;
  const { abilityReadyAt } = butcher;

  const events = readBook(state, seer);
  assert.deepEqual(events, [{ type: 'bookRead', actorId: seer.id, lecternId, x, z, zone: 'mansion' }]);
  assert.equal(state.book.weakenedUntil, state.time + CONFIG.book.weaken);
  assert.equal(state.book.respawnAt, state.time + CONFIG.book.respawn);
  assert.equal(state.book.available, false);
  assert.ok(isWeakened(state));
  assert.ok(butcher.abilityUntil <= state.time);
  assert.ok(doppelganger.disguiseUntil <= state.time);
  assert.equal(doppelganger.disguiseAs, null);
  assert.equal(isDisguised(state, doppelganger), false);
  assert.equal(butcher.abilityReadyAt, abilityReadyAt);
});

test('a book that is gone or has moved cannot be finished by a second reader', () => {
  const { state, seer, warden } = setup();
  const target = interactions(state, warden).find(i => i.kind === 'book');
  readBook(state, seer);
  assert.equal(interactions(state, warden).some(i => i.kind === 'book'), false);
  let before = snapshot(state);
  complete(state, warden, target);
  assert.deepEqual(snapshot(state), before);
  run(state, CONFIG.book.respawn + DT);
  before = snapshot(state);
  complete(state, warden, target);
  assert.deepEqual(snapshot(state), before);
});

test('the book returns to a different random lectern after the delay', () => {
  const seen = new Set();
  for (let seed = 0; seed < 40; seed++) {
    const { state, seer } = setup(seed);
    const { book, map } = state;
    const old = book.lecternId;
    complete(state, seer, interactions(state, seer).find(i => i.kind === 'book'));
    const { respawnAt } = book;
    tick(state, {}, { dt: CONFIG.book.respawn - DT });
    assert.equal(book.available, false);
    assert.deepEqual(eventsOf(state, 'bookReturned'), []);
    tick(state, {}, { dt: 2 * DT });
    assert.ok(state.time >= respawnAt);
    assert.equal(book.available, true);
    assert.notEqual(book.lecternId, old);
    const { id, x, z } = map.lecterns.find(l => l.id === book.lecternId);
    assert.deepEqual([book.x, book.z], [x, z]);
    assert.deepEqual(eventsOf(state, 'bookReturned'), [{ type: 'bookReturned', lecternId: id, x, z, zone: 'mansion' }]);
    assert.ok(interactions(state, seer).some(i => i.kind === 'book' && i.id === id));
    tick(state);
    assert.deepEqual(state.events, []);
    seen.add(id);
  }
  assert.equal(seen.size, setup().state.map.lecterns.length - 1);
});

test('the same seed and the same work give the same state', () => {
  const play = () => {
    const { state, seer, warden, solo, duo } = setup(21);
    run(state, soloTime, { [seer.id]: solo.id });
    finishDuo(state, duo, [seer, warden]);
    complete(state, seer, interactions(state, seer).find(i => i.kind === 'book'));
    run(state, CONFIG.book.respawn + 1);
    return { ...snapshot(state), next: state.rng.next() };
  };
  assert.deepEqual(play(), play());
});
