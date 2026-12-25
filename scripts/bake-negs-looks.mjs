// Bakes Rembrandt's Negs looks into src/negs-looks-data.js:
//   - AgX · Blender Base and AgX · Referent Hue: port of Negs' output look
//     (crates/spektrafilm-core/src/agx_blender.rs and referent.rs), applied on the
//     display-encoded sRGB colour the engine's Look LUT expects.
//   - Negs film looks: the real Negs film engine (spektrafilm export-lut) baked to
//     66³ cubes, colour and tone only (grain and halation are not per-pixel).
//   - Referent + film: same engine pass with io.render_look = referent_agx, so the
//     film look runs first and Referent AgX is the output transform (DarkNegs order).
//
// Usage (from the Rembrandt checkout, with a Negs checkout at ../../ by default):
//   node scripts/bake-negs-looks.mjs --check
//   node scripts/bake-negs-looks.mjs --negs ../.. --spektrafilm ../../target/dev-fast/spektrafilm
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdtempSync, rmSync, mkdirSync, readdirSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');
const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const NEGS = resolve(opt('--negs', resolve(ROOT, '../..')));
const SPEKTRAFILM = resolve(opt('--spektrafilm', resolve(NEGS, 'target/dev-fast/spektrafilm')));
const N = 66;

// --- sRGB transfer (IEC 61966-2-1), as spektrafilm-math precision.rs
const srgbDecode = (x) => (x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4);
const srgbEncode = (x) => (x <= 0.0031308 ? 12.92 * x : 1.055 * x ** (1 / 2.4) - 0.055);

// --- Negs compact 3D LUT (crates/spektrafilm-core/src/lut.rs): 8-byte magic,
// u32 size, RGB f32 little-endian, red fastest; tetrahedral sampling.
function loadNegsLut(bytes) {
  if (Buffer.from(bytes.subarray(0, 8)).toString('latin1') !== 'NEGSLUT3') throw new Error('not a NEGSLUT3 table');
  const size = bytes.readUInt32LE(8);
  return { size, data: new Float32Array(bytes.buffer, bytes.byteOffset + 12, size ** 3 * 3) };
}

function sampleLut(lut, t) {
  const last = lut.size - 1;
  const pos = [
    Math.min(1, Math.max(0, t[0])) * last,
    Math.min(1, Math.max(0, t[1])) * last,
    Math.min(1, Math.max(0, t[2])) * last,
  ];
  const idx = pos.map((p) => Math.min(Math.floor(p), lut.size - 2));
  const fr = pos[0] - idx[0], fg = pos[1] - idx[1], fb = pos[2] - idx[2];
  const [r, g, b] = idx;
  const corner = (r, g, b) => {
    const o = ((b * lut.size + g) * lut.size + r) * 3, d = lut.data;
    return [d[o], d[o + 1], d[o + 2]];
  };
  const c000 = corner(r, g, b), c111 = corner(r + 1, g + 1, b + 1);
  let c1, c2, w1, w2, w3;
  if (fr >= fg && fg >= fb) { c1 = corner(r + 1, g, b); c2 = corner(r + 1, g + 1, b); w1 = fr; w2 = fg; w3 = fb; }
  else if (fr >= fb && fb >= fg) { c1 = corner(r + 1, g, b); c2 = corner(r + 1, g, b + 1); w1 = fr; w2 = fb; w3 = fg; }
  else if (fb >= fr && fr >= fg) { c1 = corner(r, g, b + 1); c2 = corner(r + 1, g, b + 1); w1 = fb; w2 = fr; w3 = fg; }
  else if (fb >= fg && fg >= fr) { c1 = corner(r, g, b + 1); c2 = corner(r, g + 1, b + 1); w1 = fb; w2 = fg; w3 = fr; }
  else if (fg >= fr && fr >= fb) { c1 = corner(r, g + 1, b); c2 = corner(r + 1, g + 1, b); w1 = fg; w2 = fr; w3 = fb; }
  else { c1 = corner(r, g + 1, b); c2 = corner(r, g + 1, b + 1); w1 = fg; w2 = fb; w3 = fr; }
  const out = [0, 1, 2].map((i) => c000[i] + (c1[i] - c000[i]) * w1 + (c2[i] - c1[i]) * w2 + (c111[i] - c2[i]) * w3);
  return out;
}

// --- Blender AgX Base (agx_blender.rs)
const LOG2_MIN = -12.47393, LOG2_MAX = 12.5260688117;
const TO_E_GAMUT = [
  [0.559463064919659, 0.30477582028409733, 0.1358129409288712],
  [0.0762332697583705, 0.787952455290544, 0.13577485341553902],
  [0.06553751347742068, 0.16454273821484988, 0.7697415798719154],
];
const mat3 = (m, v) => m.map((row) => row[0] * v[0] + row[1] * v[1] + row[2] * v[2]);
const allocate = (value) => {
  if (Number.isNaN(value)) return 0;
  return Math.min(1, Math.max(0, (Math.log2(Math.max(value, 1e-10)) - LOG2_MIN) / (LOG2_MAX - LOG2_MIN)));
};

let agxBase;
export function agxTone(linearRec709) {
  agxBase ||= loadNegsLut(readFileSync(join(NEGS, 'crates/spektrafilm-core/data/agx/agx_base_srgb_57.bin')));
  const e = mat3(TO_E_GAMUT, linearRec709);
  const encoded = sampleLut(agxBase, e.map(allocate));
  return encoded.map((v) => Math.max(0, v) ** 2.4);
}

// --- Referent AgX (referent.rs)
const SRGB_TO_AWG3 = [
  [0.6313621, 0.27081236, 0.09791589],
  [0.03675358, 0.79307175, 0.17013522],
  [0.01733919, 0.14879557, 0.8338124],
];
const logc3 = (x) => {
  const CUT = 0.010591;
  return x > CUT ? 0.24719 * Math.log10(5.555556 * x + 0.052272) + 0.385537 : 5.367655 * x + 0.092809;
};
const luminance = (rgb) => 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];
const oklab = (rgb) => {
  const l = Math.cbrt(0.4122214708 * rgb[0] + 0.5363325363 * rgb[1] + 0.0514459929 * rgb[2]);
  const m = Math.cbrt(0.2119034982 * rgb[0] + 0.6806995451 * rgb[1] + 0.1073969566 * rgb[2]);
  const s = Math.cbrt(0.0883024619 * rgb[0] + 0.2817188376 * rgb[1] + 0.6299787005 * rgb[2]);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
};
const fromOklab = (lab) => {
  const l = (lab[0] + 0.3963377774 * lab[1] + 0.2158037573 * lab[2]) ** 3;
  const m = (lab[0] - 0.1055613458 * lab[1] - 0.0638541728 * lab[2]) ** 3;
  const s = (lab[0] - 0.0894841775 * lab[1] - 1.291485548 * lab[2]) ** 3;
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
};

function parseCube(text) {
  let size = 0;
  const vals = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.split('#')[0].trim();
    if (!line || line.startsWith('TITLE')) continue;
    if (line.startsWith('LUT_3D_SIZE')) { size = Number(line.slice(11)); continue; }
    if (/^[A-Z_]/.test(line)) continue;
    const row = line.split(/\s+/).map(Number);
    if (row.length !== 3 || row.some((v) => !Number.isFinite(v))) throw new Error(`bad cube row: ${line}`);
    vals.push(...row);
  }
  if (!size || vals.length !== size ** 3 * 3) throw new Error('bad cube');
  return { size, data: Float32Array.from(vals) };
}

let referentLut;
function referentLinear(linearRec709) {
  referentLut ||= parseCube(readFileSync(join(NEGS, 'data/luts/referent/Referent_LogC3_to_Rec709.cube'), 'utf8'));
  const rendered = sampleLut(referentLut, mat3(SRGB_TO_AWG3, linearRec709).map(logc3));
  return rendered.map((v) => Math.max(0, v) ** 2.4);
}

function fitDisplayGamut(rgb, targetY) {
  const scaled = (colour) => {
    const y = luminance(colour);
    if (!Number.isFinite(y) || y <= 1e-12) return null;
    const out = colour.map((v) => v * (targetY / y));
    const high = Math.max(...out), low = Math.min(...out);
    return high <= 1 + 1e-12 && low >= -1e-12 ? out : null;
  };
  const direct = scaled(rgb);
  if (direct) return direct;
  const [lightness, a, b] = oklab(rgb);
  let inside = 0, outside = 1;
  for (let i = 0; i < 32; i++) {
    const mid = (inside + outside) / 2;
    if (scaled(fromOklab([lightness, a * mid, b * mid]))) inside = mid; else outside = mid;
  }
  if (inside <= 0) return null;
  return scaled(fromOklab([lightness, a * inside, b * inside]));
}

export function transplant(referent, agx) {
  const referentY = luminance(referent), agxY = luminance(agx);
  if (!Number.isFinite(referentY) || referentY <= 1e-6 || !Number.isFinite(agxY)) return agx;
  const scaled = referent.map((v) => Math.max(0, v * (agxY / referentY)));
  const [, ra, rb] = oklab(scaled);
  const chroma = Math.hypot(ra, rb);
  if (!Number.isFinite(chroma) || chroma <= 1e-9) return agx;
  const [agxL] = oklab(agx);
  const out = fromOklab([agxL, chroma * (ra / chroma), chroma * (rb / chroma)]);
  const y = luminance(out);
  if (!Number.isFinite(y) || y <= 1e-9) return agx;
  const lifted = out.map((v) => v * (agxY / y));
  return fitDisplayGamut(lifted, agxY) || agx;
}

// The output look on linear Rec.709, as the Negs pipeline applies it before output encoding.
// Rembrandt's Look LUT runs after its own display transform, so anchor AgX's white
// (linear 1.0 → display 1.0) instead of letting AgX compress display white to 0.77.
const WHITE_ANCHOR = 1 / luminance(agxTone([1, 1, 1]));
export function blendAgx(linear) { return agxTone(linear).map((v) => v * WHITE_ANCHOR); }
export function referentAgx(linear) { return transplant(referentLinear(linear), agxTone(linear)).map((v) => v * WHITE_ANCHOR); }

// --- checks against Negs' OCIO reference fixture
function verify() {
  const ref = JSON.parse(readFileSync(join(NEGS, 'crates/spektrafilm-core/data/agx/ocio_reference_v4_5_0.json'), 'utf8'));
  let worst = 0;
  for (const c of ref.cases) {
    const got = agxTone(c.linear_rec709).map((v) => srgbEncode(Math.max(0, v)));
    c.srgb.forEach((want, i) => { worst = Math.max(worst, Math.abs(got[i] - want)); });
  }
  const lut = parseCube(readFileSync(join(NEGS, 'data/luts/referent/Referent_LogC3_to_Rec709.cube'), 'utf8'));
  const grey = sampleLut(lut, [logc3(0.18), logc3(0.18), logc3(0.18)]);
  if (Math.abs(grey[0] - 0.3827) > 2e-3) throw new Error(`Referent cube check failed: ${grey[0]}`);
  if (Math.abs(logc3(0.18) - 0.3910068) > 1e-4) throw new Error('logc3 check failed');
  console.log(`AgX OCIO reference: max error ${worst.toExponential(2)}`);
  if (worst >= 5e-4) throw new Error('AgX port does not match the OCIO reference');
  // Referent transplant keeps AgX's luminance on neutrals (referent.rs test).
  for (const scene of [0.02, 0.18, 0.5, 1.0, 4.0]) {
    const linear = [scene, scene, scene];
    const out = transplant(referentLinear(linear), agxTone(linear));
    const want = luminance(agxTone(linear));
    if (Math.abs(luminance(out) - want) > 5e-4 * Math.max(1, want)) throw new Error(`transplant neutral ${scene} left AgX's tone`);
  }
  console.log('Referent transplant: neutrals follow AgX luminance');
}

// --- table generation
const clamp01 = (v) => Math.min(1, Math.max(0, v));
function quantize(data) {
  const q = Buffer.alloc(data.length * 2);
  for (let i = 0; i < data.length; i++) q.writeUInt16LE(Math.round(clamp01(data[i]) * 65535), i * 2);
  return q;
}
const LOOKS_DIR = 'src/negs-looks';
const grid = (fn) => {
  const data = new Float32Array(N * N * N * 3);
  let o = 0;
  for (let b = 0; b < N; b++) for (let g = 0; g < N; g++) for (let r = 0; r < N; r++) {
    const out = fn([r / (N - 1), g / (N - 1), b / (N - 1)]);
    data[o++] = clamp01(out[0]); data[o++] = clamp01(out[1]); data[o++] = clamp01(out[2]);
  }
  return data;
};
function bakeLook(transform) {
  return quantize(grid((display) => transform(display.map(srgbDecode)).map((v) => srgbEncode(clamp01(v)))));
}

const FILMS = [
  ['negs:film-portra400', 'Portra 400', 'kodak_portra_400', 'kodak_portra_endura'],
  ['negs:film-pro400h', 'Pro 400H', 'fujifilm_pro_400h', 'fujifilm_crystal_archive_typeii'],
  ['negs:film-ektar100', 'Ektar 100', 'kodak_ektar_100', 'kodak_supra_endura'],
  ['negs:film-cinestill800t', 'CineStill 800T', 'cinestill_800t', 'kodak_endura_premier'],
  ['negs:film-velvia50', 'Velvia 50', 'fujifilm_velvia_50', 'fujifilm_velvia_50', { io: { scan_film: true } }],
  ['negs:film-hp5', 'HP5 Plus', 'ilford_hp5_plus', 'ilford_mgrc_deluxe_grade2'],
  ['negs:film-acros100', 'Acros 100', 'fujifilm_acros_100_ii', 'ilford_mgrc_deluxe_grade2'],
];

function bakeFilm(film, paper, params) {
  const dir = mkdtempSync(join(tmpdir(), 'negs-lut-'));
  try {
    const cube = join(dir, 'look.cube');
    const argv = ['export-lut', '--film', film, '--paper', paper, '--size', String(N), '--data-dir', join(NEGS, 'data'), '-o', cube];
    if (params) {
      const p = join(dir, 'params.json');
      writeFileSync(p, JSON.stringify(params));
      argv.push('--params', p);
    }
    execFileSync(SPEKTRAFILM, argv, { stdio: ['ignore', 'ignore', 'pipe'] });
    const table = parseCube(readFileSync(cube, 'utf8'));
    if (table.size !== N) throw new Error(`expected size ${N}, got ${table.size}`);
    return table;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function bake() {
  verify();
  mkdirSync(join(ROOT, LOOKS_DIR), { recursive: true });
  for (const f of readdirSync(join(ROOT, LOOKS_DIR))) if (f.endsWith('.u16')) unlinkSync(join(ROOT, LOOKS_DIR, f));
  const looks = {};
  const add = (key, name, data) => {
    const file = `${key.replace('negs:', '')}.u16`;
    writeFileSync(join(ROOT, LOOKS_DIR, file), data);
    looks[key] = { name, size: N, file };
  };
  add('negs:agx-blender-base', 'AgX · Blender Base', bakeLook(blendAgx));
  add('negs:agx-referent-hue', 'AgX · Referent Hue', bakeLook(referentAgx));
  for (const [key, name, film, paper, params] of FILMS) {
    const t0 = Date.now();
    const table = bakeFilm(film, paper, params);
    add(key, name, quantize(table.data));
    // Same engine pass with Referent AgX as the output transform, as in DarkNegs:
    // film look first in linear, then Referent AgX renders the display image.
    const referentParams = { ...params, io: { ...params?.io, render_look: 'referent_agx' } };
    add(key.replace('film-', 'referent-film-'), `Referent + ${name}`, quantize(bakeFilm(film, paper, referentParams).data));
    console.log(`${key} and Referent + ${name}: ${Date.now() - t0} ms`);
  }
  const body = `// Generated by scripts/bake-negs-looks.mjs. Do not edit.\n// Tables: ${N}³ RGB, red fastest, Uint16 little-endian in ${LOOKS_DIR}/<file> (0..65535 → 0..1).\n// AgX · Blender Base and AgX · Referent Hue: port of Negs' output look.\n// Film looks: baked by the Negs / spektrafilm engine (color and tone only).\n// Referent + film: film look in linear, then Referent AgX as output transform.\nexport const NEGS_LOOKS = {\n${Object.entries(looks).map(([k, v]) => `  ${JSON.stringify(k)}: { name: ${JSON.stringify(v.name)}, size: ${v.size}, file: ${JSON.stringify(v.file)} },`).join('\n')}\n};\n`;
  writeFileSync(join(ROOT, 'src/negs-looks-data.js'), body);
  console.log(`wrote src/negs-looks-data.js and ${Object.keys(looks).length} ${N}³ tables in ${LOOKS_DIR}/`);
}

if (args.includes('--check')) verify();
else bake();
