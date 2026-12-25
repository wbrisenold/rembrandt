import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LOOKS, lookTable, loadBakedLook } from '../src/looks.js';
import { NEGS_LOOKS } from '../src/negs-looks-data.js';

const luma = (d, i) => 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2];
const at = (t, r, g, b) => { const o = ((b * t.size + g) * t.size + r) * 3; return [t.data[o], t.data[o + 1], t.data[o + 2]]; };
const sample = (t, p) => {
  const n = t.size, pos = p.map((v) => Math.min(1, Math.max(0, v)) * (n - 1));
  const i = pos.map((v) => Math.min(Math.floor(v), n - 2));
  const [fr, fg, fb] = pos.map((v, k) => v - i[k]);
  const [r, g, b] = i, c = (r, g, b) => at(t, r, g, b);
  const c000 = c(r, g, b), c111 = c(r + 1, g + 1, b + 1);
  let a, d, w1, w2, w3;
  if (fr >= fg && fg >= fb) [a, d, w1, w2, w3] = [c(r + 1, g, b), c(r + 1, g + 1, b), fr, fg, fb];
  else if (fr >= fb && fb >= fg) [a, d, w1, w2, w3] = [c(r + 1, g, b), c(r + 1, g, b + 1), fr, fb, fg];
  else if (fb >= fr && fr >= fg) [a, d, w1, w2, w3] = [c(r, g, b + 1), c(r + 1, g, b + 1), fb, fr, fg];
  else if (fb >= fg && fg >= fr) [a, d, w1, w2, w3] = [c(r, g, b + 1), c(r, g + 1, b + 1), fb, fg, fr];
  else if (fg >= fr && fr >= fb) [a, d, w1, w2, w3] = [c(r, g + 1, b), c(r + 1, g + 1, b), fg, fr, fb];
  else [a, d, w1, w2, w3] = [c(r, g + 1, b), c(r, g + 1, b + 1), fg, fb, fr];
  return [0, 1, 2].map((k) => c000[k] + (a[k] - c000[k]) * w1 + (d[k] - a[k]) * w2 + (c111[k] - d[k]) * w3);
};

const NEGS_KEYS = ['negs:agx-blender-base', 'negs:agx-referent-hue', 'negs:film-portra400', 'negs:film-velvia50', 'negs:referent-film-portra400', 'negs:referent-film-velvia50'];

test('the Negs looks are listed with their names and load 66³ tables', async () => {
  for (const key of NEGS_KEYS) {
    assert.ok(LOOKS[key], `${key} is listed`);
    assert.equal(LOOKS[key][0], NEGS_LOOKS[key].name);
    assert.equal(NEGS_LOOKS[key].size, 66);
    const t = await loadBakedLook(key);
    assert.equal(t.size, 66);
    assert.equal(t.data.length, 66 ** 3 * 3);
    assert.ok(t.data.every((v) => v >= 0 && v <= 1));
  }
  assert.equal(loadBakedLook('film:portrait'), null);
});

test('Negs look tables are monotone on grey and keep black at black', async () => {
  for (const key of Object.keys(NEGS_LOOKS)) {
    const t = await loadBakedLook(key), n = t.size;
    let prev = -1;
    for (let i = 0; i < n; i++) {
      const y = luma(t.data, ((i * n + i) * n + i) * 3);
      assert.ok(y >= prev - 1e-3, `${key} grey falls at ${i}`);
      prev = y;
    }
    assert.ok(at(t, 0, 0, 0).every((v) => v < 0.15), `${key} black is dark`);
  }
});

test('AgX looks anchor white at white and give mid grey AgX contrast', async () => {
  for (const key of ['negs:agx-blender-base', 'negs:agx-referent-hue']) {
    const t = await loadBakedLook(key), last = t.size - 1;
    assert.ok(at(t, last, last, last).every((v) => Math.abs(v - 1) < 1e-3), `${key} white`);
    const mid = at(t, 33, 33, 33);
    assert.ok(mid[0] > 0.6 && mid[0] < 0.7, `${key} mid grey ${mid[0]}`);
    assert.ok(Math.abs(mid[0] - mid[1]) < 0.01 && Math.abs(mid[1] - mid[2]) < 0.01, `${key} neutral`);
  }
});

test('Referent AgX changes hue where Blender AgX does not', async () => {
  const base = await loadBakedLook('negs:agx-blender-base');
  const ref = await loadBakedLook('negs:agx-referent-hue');
  let biggest = 0;
  for (let b = 0; b < base.size; b += 8) for (let g = 0; g < base.size; g += 8) for (let r = 0; r < base.size; r += 8) {
    const a = at(base, r, g, b), c = at(ref, r, g, b);
    biggest = Math.max(biggest, Math.abs(a[0] - c[0]), Math.abs(a[1] - c[1]), Math.abs(a[2] - c[2]));
  }
  assert.ok(biggest > 0.01, `Referent hue differs from AgX Base (max ${biggest})`);
});

test('Referent + film looks bake the film first, then Referent AgX as the one output transform', async () => {
  for (const film of ['portra400', 'velvia50']) {
    const ref = await loadBakedLook('negs:agx-referent-hue');
    const look = await loadBakedLook(`negs:film-${film}`);
    const both = await loadBakedLook(`negs:referent-film-${film}`);
    let naiveDiff = 0, filmDiff = 0;
    for (const [r, g, b] of [[16, 16, 16], [33, 33, 33], [48, 48, 48], [10, 40, 55], [55, 20, 10], [20, 55, 45], [65, 65, 65]]) {
      const got = at(both, r, g, b);
      const naive = sample(look, at(ref, r, g, b));
      const plain = at(look, r, g, b);
      naive.forEach((v, k) => {
        naiveDiff = Math.max(naiveDiff, Math.abs(got[k] - v));
        filmDiff = Math.max(filmDiff, Math.abs(got[k] - plain[k]));
      });
    }
    // Not the old double-tone stack (Referent look, then film look on top).
    assert.ok(naiveDiff > 0.05, `Referent + ${film} must not stack Referent then film (max ${naiveDiff})`);
    // Referent AgX is the output transform, so it changes the plain film look.
    assert.ok(filmDiff > 0.05, `Referent + ${film} must include Referent AgX (max ${filmDiff})`);
    // Mid grey follows the single-pass engine value, not the old stacked one.
    const mid = at(both, 33, 33, 33);
    assert.ok(mid.every((v) => v > 0.45 && v < 0.56), `Referent + ${film} mid grey ${mid}`);
  }
});
