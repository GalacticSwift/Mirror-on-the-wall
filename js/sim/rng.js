function initialValue(seed) {
  if (typeof seed === 'number') return seed >>> 0;
  let value = 2166136261;
  for (let i = 0; i < seed.length; i++) {
    value = Math.imul(value ^ seed.charCodeAt(i), 16777619);
  }
  return value >>> 0;
}

/** @param {number|string} seed */
export function createRng(seed = 0) {
  let value = initialValue(seed);

  // Mulberry32 advances even from a zero seed.
  function next() {
    value = (value + 0x6d2b79f5) >>> 0;
    let bits = Math.imul(value ^ (value >>> 15), value | 1);
    bits ^= bits + Math.imul(bits ^ (bits >>> 7), bits | 61);
    return ((bits ^ (bits >>> 14)) >>> 0) / 0x100000000;
  }

  const range = (a, b) => a + next() * (b - a);
  const int = n => Math.floor(next() * n);
  const chance = p => next() < p;
  const pick = array => array[int(array.length)];

  function shuffle(array) {
    const copy = array.slice();
    for (let i = copy.length - 1; i > 0; i--) {
      const j = int(i + 1);
      [copy[i], copy[j]] = [copy[j], copy[i]];
    }
    return copy;
  }

  return { next, range, int, chance, pick, shuffle };
}
