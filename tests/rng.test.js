import test from 'node:test';
import assert from 'node:assert/strict';
import { createRng } from '../js/sim/rng.js';

test('seeds replay the same independent stream, including zero and text seeds', () => {
  function sample(seed) {
    const rng = createRng(seed);
    return [rng.next(), rng.int(30), rng.range(-3, 4), rng.chance(0.5),
      rng.pick(['a', 'b', 'c']), rng.shuffle([1, 2, 3, 4])];
  }
  for (const seed of [0, 42, -1, 'mansion']) {
    assert.deepEqual(sample(seed), sample(seed));
    assert.notDeepEqual(sample(seed), sample(seed + 1));
  }
  const a = createRng(0);
  const b = createRng(0);
  for (let i = 0; i < 50; i++) assert.equal(a.next(), b.next());
});

test('samples stay within their bounds and can reach each bucket', () => {
  const rng = createRng(0);
  const buckets = new Set();
  for (let i = 0; i < 1000; i++) {
    const value = rng.next();
    assert.ok(value >= 0 && value < 1);
    const ranged = rng.range(-7, -2);
    assert.ok(ranged >= -7 && ranged < -2);
    const index = rng.int(7);
    assert.ok(Number.isInteger(index) && index >= 0 && index < 7);
    buckets.add(index);
    assert.equal(rng.chance(0), false);
    assert.equal(rng.chance(1), true);
  }
  assert.equal(buckets.size, 7);
});

test('pick and shuffle preserve their input and duplicates', () => {
  const rng = createRng(123);
  const array = Object.freeze(['a', 'b', 'b', 'c', 'd']);
  assert.ok(array.includes(rng.pick(array)));
  const shuffled = rng.shuffle(array);
  assert.notEqual(shuffled, array);
  assert.deepEqual([...shuffled].sort(), array);
  assert.deepEqual(rng.shuffle([]), []);
});
