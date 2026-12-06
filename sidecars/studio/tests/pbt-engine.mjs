import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';

/**
 * Fast deterministic Mulberry32 PRNG.
 */
export function createRng(seed = 0x5f3759df) {
  let state = (Number(seed) >>> 0) || 1;
  return {
    seed: state,
    next() {
      state = (state + 0x6d2b79f5) | 0;
      let t = Math.imul(state ^ (state >>> 15), 1 | state);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    },
    int(min, max) {
      return min + Math.floor(this.next() * (max - min + 1));
    },
    bool(p = 0.5) {
      return this.next() < p;
    },
    pick(arr) {
      return arr[Math.floor(this.next() * arr.length)];
    },
  };
}

function makeArb(generate, shrink = () => []) {
  return {
    generate,
    shrink,
    map(fn) {
      return makeArb((rng) => fn(generate(rng)));
    },
    filter(pred, maxTries = 64) {
      return makeArb((rng) => {
        for (let i = 0; i < maxTries; i++) {
          const v = generate(rng);
          if (pred(v)) return v;
        }
        throw new Error('Arb.filter exceeded maxTries');
      });
    },
  };
}

function shrinkInt(n, min = 0) {
  const out = [];
  if (n === min) return out;
  out.push(min);
  let cur = n;
  while (Math.abs(cur - min) > 1) {
    cur = min + Math.trunc((cur - min) / 2);
    if (cur !== n && !out.includes(cur)) out.push(cur);
  }
  return out;
}

function shrinkArray(arr, elemShrink) {
  const out = [];
  if (arr.length === 0) return out;
  out.push([]);
  if (arr.length > 1) {
    out.push(arr.slice(0, Math.floor(arr.length / 2)));
    out.push(arr.slice(Math.floor(arr.length / 2)));
  }
  for (let i = 0; i < Math.min(arr.length, 6); i++) {
    out.push(arr.slice(0, i).concat(arr.slice(i + 1)));
  }
  if (elemShrink) {
    for (let i = 0; i < Math.min(arr.length, 4); i++) {
      for (const s of elemShrink(arr[i]).slice(0, 3)) {
        const copy = arr.slice();
        copy[i] = s;
        out.push(copy);
      }
    }
  }
  return out;
}

function shrinkString(str) {
  const out = [];
  if (!str) return out;
  out.push('');
  if (str.length > 1) {
    out.push(str.slice(0, Math.floor(str.length / 2)));
    out.push(str.slice(Math.floor(str.length / 2)));
    out.push(str.slice(0, -1));
    out.push(str.slice(1));
  }
  return out;
}

const ASCII_CHARS = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-./ \\:$';
const SAFE_NAME_CHARS = 'abcdefghijklmnopqrstuvwxyz0123456789_-';
const UNICODE_POOL = [
  'a', 'Z', '0', '_', '-', '.', ' ', '中', '文', '测', '试', 'α', 'β', 'é', '😀', '🚀', '$', '#', '%',
];

export const Arb = {
  constant: (v) => makeArb(() => v),
  bool: (p = 0.5) => makeArb((rng) => rng.bool(p), (v) => (v ? [false] : [])),
  int: (min, max) => makeArb(
    (rng) => rng.int(min, max),
    (v) => shrinkInt(v, min <= 0 && max >= 0 ? 0 : min)
  ),
  nat: (max = 1000) => makeArb((rng) => rng.int(0, max), (v) => shrinkInt(v, 0)),
  oneOf: (...arbs) => makeArb(
    (rng) => rng.pick(arbs).generate(rng),
    (v) => (arbs[0]?.shrink ? arbs[0].shrink(v) : [])
  ),
  elements: (items) => makeArb(
    (rng) => rng.pick(items),
    (v) => (items.length && v !== items[0] ? [items[0]] : [])
  ),
  frequency: (...pairs) => {
    const total = pairs.reduce((s, [w]) => s + w, 0);
    return makeArb((rng) => {
      let r = rng.next() * total;
      for (const [w, arb] of pairs) {
        r -= w;
        if (r <= 0) return arb.generate(rng);
      }
      return pairs[pairs.length - 1][1].generate(rng);
    });
  },
  string: ({ minLen = 0, maxLen = 24, chars = ASCII_CHARS } = {}) => makeArb(
    (rng) => {
      const len = rng.int(minLen, maxLen);
      let s = '';
      for (let i = 0; i < len; i++) s += chars[rng.int(0, chars.length - 1)];
      return s;
    },
    (v) => shrinkString(v).filter((s) => s.length >= minLen)
  ),
  safeName: (minLen = 1, maxLen = 12) => Arb.string({ minLen, maxLen, chars: SAFE_NAME_CHARS }),
  unicodeString: (minLen = 0, maxLen = 20) => makeArb(
    (rng) => {
      const len = rng.int(minLen, maxLen);
      let s = '';
      for (let i = 0; i < len; i++) s += rng.pick(UNICODE_POOL);
      return s;
    },
    (v) => shrinkString(v).filter((s) => s.length >= minLen)
  ),
  bytes: (minLen = 1, maxLen = 256) => makeArb(
    (rng) => {
      const len = rng.int(minLen, maxLen);
      const buf = Buffer.allocUnsafe(len);
      for (let i = 0; i < len; i++) buf[i] = rng.int(0, 255);
      return buf;
    },
    (buf) => (buf.length > minLen ? [buf.subarray(0, Math.max(minLen, Math.floor(buf.length / 2)))] : [])
  ),
  array: (elemArb, { minLen = 0, maxLen = 16 } = {}) => makeArb(
    (rng) => {
      const len = rng.int(minLen, maxLen);
      const arr = new Array(len);
      for (let i = 0; i < len; i++) arr[i] = elemArb.generate(rng);
      return arr;
    },
    (arr) => shrinkArray(arr, elemArb.shrink).filter((a) => a.length >= minLen)
  ),
  tuple: (...arbs) => makeArb(
    (rng) => arbs.map((a) => a.generate(rng)),
    (tup) => {
      const out = [];
      for (let i = 0; i < arbs.length; i++) {
        for (const s of (arbs[i].shrink?.(tup[i]) || []).slice(0, 3)) {
          const copy = tup.slice();
          copy[i] = s;
          out.push(copy);
        }
      }
      return out;
    }
  ),
  record: (shape) => {
    const entries = Object.entries(shape);
    return makeArb(
      (rng) => {
        const obj = {};
        for (const [k, a] of entries) obj[k] = a.generate(rng);
        return obj;
      },
      (obj) => {
        const out = [];
        for (const [k, a] of entries) {
          for (const s of (a.shrink?.(obj[k]) || []).slice(0, 2)) {
            out.push({ ...obj, [k]: s });
          }
        }
        return out;
      }
    );
  },
};

function isFailure(predicate, val) {
  try {
    const res = predicate(val);
    return res === false ? new Error('Property returned false') : null;
  } catch (err) {
    return err instanceof Error ? err : new Error(String(err));
  }
}

async function isFailureAsync(predicate, val) {
  try {
    const res = await predicate(val);
    return res === false ? new Error('Property returned false') : null;
  } catch (err) {
    return err instanceof Error ? err : new Error(String(err));
  }
}

function shrinkCounterexample(arb, initial, predicate, shrinkLimit) {
  let best = initial;
  let bestErr = isFailure(predicate, best);
  let steps = 0;
  let improved = true;
  while (improved && steps < shrinkLimit) {
    improved = false;
    for (const cand of arb.shrink(best)) {
      if (steps >= shrinkLimit) break;
      steps++;
      const err = isFailure(predicate, cand);
      if (err) {
        best = cand;
        bestErr = err;
        improved = true;
        break;
      }
    }
  }
  return { best, bestErr };
}

export function getCliSeed(defaultSeed = 20261205) {
  const arg = process.argv.find((a) => a.startsWith('--seed='));
  if (!arg) return defaultSeed;
  const n = Number(arg.slice(7));
  return Number.isFinite(n) ? (n >>> 0) || 1 : defaultSeed;
}

export function createSuiteRunner(suiteName, baseSeed = getCliSeed()) {
  const results = [];
  let propIdx = 0;

  return {
    forAll(name, arb, predicate, { runs = 200, shrinkLimit = 120 } = {}) {
      const seed = (baseSeed + propIdx * 7919) >>> 0;
      propIdx++;
      const rng = createRng(seed);
      const t0 = performance.now();
      for (let i = 0; i < runs; i++) {
        const val = arb.generate(rng);
        const err = isFailure(predicate, val);
        if (err) {
          const { best, bestErr } = shrinkCounterexample(arb, val, predicate, shrinkLimit);
          assert.fail(
            `[${suiteName}] Property "${name}" failed at iteration ${i + 1}/${runs} (seed=${seed}):\n` +
            `  Shrunk counterexample: ${JSON.stringify(best)}\n` +
            `  Error: ${bestErr.message}`
          );
        }
      }
      const ms = performance.now() - t0;
      results.push({ name, runs, ms });
    },
    async forAllAsync(name, arb, predicate, { runs = 50 } = {}) {
      const seed = (baseSeed + propIdx * 7919) >>> 0;
      propIdx++;
      const rng = createRng(seed);
      const t0 = performance.now();
      for (let i = 0; i < runs; i++) {
        const val = arb.generate(rng);
        const err = await isFailureAsync(predicate, val);
        if (err) {
          assert.fail(
            `[${suiteName}] Async property "${name}" failed at iteration ${i + 1}/${runs} (seed=${seed}):\n` +
            `  Counterexample: ${JSON.stringify(val)}\n` +
            `  Error: ${err.message}`
          );
        }
      }
      const ms = performance.now() - t0;
      results.push({ name, runs, ms });
    },
    summary() {
      const totalRuns = results.reduce((s, r) => s + r.runs, 0);
      const totalMs = results.reduce((s, r) => s + r.ms, 0);
      return { suiteName, properties: results.length, totalRuns, totalMs, results };
    },
  };
}
