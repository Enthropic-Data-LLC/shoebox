// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Enthropic Data LLC
// Face detection, age/gender estimation and face fingerprints, all in the browser (Human and
// face-api libraries, and SFace for the fingerprints).
// Grainy or small photos: equalize contrast, also scan enlarged overlapping tiles for small faces,
// and give every face a quality score (size, sharpness, detector confidence).

import { Human } from '../node_modules/@vladmandic/human/dist/human.esm.js';

const config = {
  modelBasePath: new URL('../node_modules/@vladmandic/human/models/', import.meta.url).href,
  backend: 'webgl',
  cacheSensitivity: 0, // every call is a different image
  cacheModels: false, // a reload during the first load left a broken copy in the browser, and faces then never loaded
  debug: false,
  filter: { enabled: true, equalization: true, flip: false },
  face: {
    enabled: true,
    detector: { rotation: true, maxDetected: 100, minConfidence: 0.2, iouThreshold: 0.3, minSize: 0, return: false },
    mesh: { enabled: true },
    iris: { enabled: false },
    description: { enabled: true, minConfidence: 0.05 },
    emotion: { enabled: false },
    antispoof: { enabled: false },
    liveness: { enabled: false },
  },
  body: { enabled: false }, hand: { enabled: false }, object: { enabled: false },
  gesture: { enabled: false }, segmentation: { enabled: false },
};

let human = null;
let printer = null; // fingerprint model (SFace); null if its file is missing
let ort = null;
let faceapi = null; // second library, used for its age/gender model (finer ages than Human's)
// Loaded once; everyone who asks waits for the same load to finish. A failed load can be retried.
let loading = null;
export const loadModels = (onStatus = () => {}) => (loading ??= load(onStatus).catch((e) => { loading = null; throw e; }));
async function load(onStatus) {
  onStatus('Loading face models…');
  human = new Human(config);
  await human.load();
  faceapi = await import('../node_modules/@vladmandic/face-api/dist/face-api.esm.js');
  await faceapi.tf.setBackend('webgl');
  await faceapi.tf.ready();
  await faceapi.nets.ageGenderNet.loadFromUri(new URL('../node_modules/@vladmandic/face-api/model', import.meta.url).href);
  try {
    ort = await import('../node_modules/onnxruntime-web/dist/ort.wasm.min.mjs');
    ort.env.wasm.wasmPaths = new URL('../node_modules/onnxruntime-web/dist/', import.meta.url).href;
    ort.env.wasm.numThreads = 1;
    printer = await ort.InferenceSession.create(new URL('../models/sface.onnx', import.meta.url).href, { executionProviders: ['wasm'], logSeverityLevel: 3 });
  } catch (e) { console.warn('Faces can\'t be recognised between photos: the fingerprint model is missing. Run: node tools/get-models.mjs', e); }
  onStatus('Warming up…');
  await human.warmup();
  onStatus('');
  return human;
}

// Can faces be fingerprinted? (Everything else works without it.)
export const canFingerprint = () => !!printer;

// The models are shared: read one photo at a time, in the order asked.
let queue = Promise.resolve();
const exclusive = (fn) => (...args) => (queue = queue.catch(() => {}).then(() => fn(...args)));

// ---------- fingerprints ----------
// SFace expects the eyes, nose and mouth corners at these places in a 112 x 112 picture.
const PRINT_SIZE = 112;
const PLACES = [[38.2946, 51.6963], [73.5318, 51.5014], [56.0252, 71.7366], [41.5493, 92.3655], [70.7299, 92.2041]];

// Turn and scale `src` so the face's landmarks (from Human's face mesh) land on PLACES.
function aligned(src, mesh) {
  const mid = (...ids) => [0, 1].map((k) => ids.reduce((a, i) => a + mesh[i][k], 0) / ids.length);
  const pts = [mid(33, 133, 159, 145), mid(362, 263, 386, 374), mesh[1], mesh[61], mesh[291]];
  const mean = (list, k) => list.reduce((a, q) => a + q[k], 0) / list.length;
  const [mx, my, ux, uy] = [mean(pts, 0), mean(pts, 1), mean(PLACES, 0), mean(PLACES, 1)];
  let a = 0, b = 0, d = 0;
  pts.forEach(([px, py], i) => {
    const x = px - mx, y = py - my, u = PLACES[i][0] - ux, v = PLACES[i][1] - uy;
    a += x * u + y * v; b += x * v - y * u; d += x * x + y * y;
  });
  if (!d) return null;
  a /= d; b /= d;
  const c = document.createElement('canvas');
  c.width = c.height = PRINT_SIZE;
  const g = c.getContext('2d', { willReadFrequently: true });
  g.imageSmoothingQuality = 'high';
  g.setTransform(a, b, -b, a, ux - (a * mx - b * my), uy - (b * mx + a * my));
  g.drawImage(src, 0, 0);
  return c;
}

async function fingerprint(canvas, mesh) {
  if (!printer || !(mesh?.length > 400)) return null;
  const c = aligned(canvas, mesh);
  if (!c) return null;
  const d = c.getContext('2d').getImageData(0, 0, PRINT_SIZE, PRINT_SIZE).data;
  const n = PRINT_SIZE * PRINT_SIZE;
  const rgb = new Float32Array(3 * n);
  for (let i = 0; i < n; i++) for (let k = 0; k < 3; k++) rgb[k * n + i] = d[4 * i + k];
  const out = await printer.run({ [printer.inputNames[0]]: new ort.Tensor('float32', rgb, [1, 3, PRINT_SIZE, PRINT_SIZE]) });
  const e = Float32Array.from(out[printer.outputNames[0]].data);
  const len = Math.hypot(...e);
  return len > 0 && isFinite(len) ? e.map((v) => v / len) : null;
}

// Draw the photo onto a working canvas at a sensible size (EXIF orientation is applied by the browser).
export function workCanvas(img) {
  const W = img.naturalWidth, H = img.naturalHeight;
  const long = Math.max(W, H);
  const scale = long > 1600 ? 1600 / long : long < 900 ? 900 / long : 1; // enlarge small scans
  const c = document.createElement('canvas');
  c.width = Math.round(W * scale); c.height = Math.round(H * scale);
  const g = c.getContext('2d');
  g.imageSmoothingQuality = 'high';
  g.drawImage(img, 0, 0, c.width, c.height);
  return { canvas: c, scale };
}

function crop(src, x, y, w, h, outLong) {
  const s = outLong / Math.max(w, h);
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w * s)); c.height = Math.max(1, Math.round(h * s));
  const g = c.getContext('2d');
  g.imageSmoothingQuality = 'high';
  g.drawImage(src, x, y, w, h, 0, 0, c.width, c.height);
  return { canvas: c, s };
}

const iou = (a, b) => {
  const x1 = Math.max(a[0], b[0]), y1 = Math.max(a[1], b[1]);
  const x2 = Math.min(a[0] + a[2], b[0] + b[2]), y2 = Math.min(a[1] + a[3], b[1] + b[3]);
  const inter = Math.max(0, x2 - x1) * Math.max(0, y2 - y1);
  return inter / (a[2] * a[3] + b[2] * b[3] - inter);
};
// Overlap relative to the smaller box (a tile can return a partial duplicate).
const overlapSmall = (a, b) => {
  const x1 = Math.max(a[0], b[0]), y1 = Math.max(a[1], b[1]);
  const x2 = Math.min(a[0] + a[2], b[0] + b[2]), y2 = Math.min(a[1] + a[3], b[1] + b[3]);
  const inter = Math.max(0, x2 - x1) * Math.max(0, y2 - y1);
  return inter / Math.min(a[2] * a[3], b[2] * b[3]);
};

// Grain: median absolute difference between each pixel and its 3x3 neighbourhood, measured on
// the original photo's pixels (so real detail like glasses edges doesn't dominate, and resizing
// doesn't hide the grain). Clean faces ~1-3, grainy scans 6+.
function noiseLevel(img, boxOrig) {
  const [bx, by, bw, bh] = boxOrig;
  // Central part of the face, at native resolution (capped for speed).
  const x = bx + bw * 0.2, y = by + bh * 0.25, w = bw * 0.6, h = bh * 0.5;
  const k = Math.min(1, 160 / Math.max(w, h));
  const c = document.createElement('canvas');
  c.width = Math.max(3, Math.round(w * k)); c.height = Math.max(3, Math.round(h * k));
  const g = c.getContext('2d');
  g.imageSmoothingEnabled = k < 1;
  g.drawImage(img, x, y, w, h, 0, 0, c.width, c.height);
  const { width: W, height: H } = c;
  const d = g.getImageData(0, 0, W, H).data;
  const grey = new Float32Array(W * H);
  for (let i = 0; i < W * H; i++) grey[i] = 0.299 * d[i * 4] + 0.587 * d[i * 4 + 1] + 0.114 * d[i * 4 + 2];
  const res = [];
  for (let yy = 1; yy < H - 1; yy++) for (let xx = 1; xx < W - 1; xx++) {
    const i = yy * W + xx;
    const mean = (grey[i - W - 1] + grey[i - W] + grey[i - W + 1] + grey[i - 1] + grey[i + 1] + grey[i + W - 1] + grey[i + W] + grey[i + W + 1]) / 8;
    res.push(Math.abs(grey[i] - mean));
  }
  if (!res.length) return 0;
  res.sort((a, b) => a - b);
  return res[res.length >> 1];
}

// Grain of the whole photo: median over a few native-resolution patches.
function photoGrain(img) {
  const W = img.naturalWidth, H = img.naturalHeight, P = Math.min(160, W / 4, H / 4);
  const vals = [];
  for (const [fx, fy] of [[0.25, 0.25], [0.75, 0.25], [0.5, 0.5], [0.25, 0.75], [0.75, 0.75]]) {
    // noiseLevel looks at the middle of the box it is given; hand it a box around the patch.
    vals.push(noiseLevel(img, [W * fx - P / 1.2, H * fy - P, P / 0.6, P / 0.5]));
  }
  vals.sort((a, b) => a - b);
  return vals[vals.length >> 1];
}

function quality(img, boxOrig, score, foundSharp = true) {
  const px = Math.min(boxOrig[2], boxOrig[3]);
  const sizeQ = Math.min(1, Math.max(0.3, (px - 20) / 100));
  const noise = noiseLevel(img, boxOrig);
  const noiseQ = Math.min(1, Math.max(0.35, 1 - (noise - 3) / 8));
  const q = sizeQ * noiseQ * (0.55 + 0.45 * Math.min(1, score)) * (foundSharp ? 1 : 0.75);
  return { q: Math.max(0.15, Math.min(1, q)), px: Math.round(px), noise: Math.round(noise * 10) / 10 };
}

function mirrored(src) {
  const c = document.createElement('canvas');
  c.width = src.width; c.height = src.height;
  const g = c.getContext('2d');
  g.translate(c.width, 0); g.scale(-1, 1);
  g.drawImage(src, 0, 0);
  return c;
}

function blurred(src, px) {
  if (!px) return src;
  const c = document.createElement('canvas');
  c.width = src.width; c.height = src.height;
  const g = c.getContext('2d');
  g.filter = `blur(${px}px)`;
  g.drawImage(src, 0, 0);
  return c;
}

const STRONG = 0.4;         // …keep a face if one pass is confident,
const WEAK = 0.15;          // or two different passes agree above this.
// Smoothing (px of blur) for whole-image passes and tile passes; `sizes` rescales the whole image.
export const passConfig = { blurs: [0, 2, 4], tileBlurs: [0, 2], sizes: [1, 0.6] };
const GRAINY = 3.5; // whole-photo grain level above which smoothed passes run

// Human merges settings passed to detect() into its config, so every call states what it needs.
// Every candidate box costs time, so the scan keeps only those above WEAK; a crop holds one face.
const BOXES_ONLY = { face: { mesh: { enabled: false }, description: { enabled: false }, detector: { rotation: false, minConfidence: 0.15, maxDetected: 100 } } };
const FULL = { face: { mesh: { enabled: true }, description: { enabled: true }, detector: { rotation: true, minConfidence: 0.08, maxDetected: 3 } } };
const detectBoxes = async (input) => (await human.detect(input, BOXES_ONLY)).face;
const FULL_LOOSE = { face: { ...FULL.face, detector: { ...FULL.face.detector, minConfidence: 0.02 } } };
const detectFull = async (input, loose = false) => (await human.detect(input, loose ? FULL_LOOSE : FULL)).face;

/**
 * Find faces in an <img>. Returns faces with boxes in original-photo pixels.
 * Stage 1 scans the photo several ways for face boxes (as-is and smoothed, whole and in enlarged
 * tiles): smoothing rescues faces in grainy scans, tiles rescue small faces in group shots.
 * Stage 2 reads age, gender and the face fingerprint once per face found.
 */
export const detectFaces = exclusive(async (img, onProgress = () => {}, { thorough = false } = {}) => {
  await loadModels(onProgress);
  const { canvas: src, scale } = workCanvas(img);
  const hits = [];
  // Only grainy photos need the smoothed passes.
  const grain = photoGrain(img);
  currentGrain = grain;
  const grainy = grain >= GRAINY;
  const blurs = grainy ? passConfig.blurs : [0];
  const tileBlurs = grainy ? passConfig.tileBlurs : [0];
  const passes = passConfig.sizes.flatMap((size) => blurs.map((blur) => [size, blur]));
  for (const [k, [size, blur]] of passes.entries()) {
    onProgress(`Looking for faces… (pass ${k + 1} of ${passes.length})`);
    const input = size === 1 ? src : crop(src, 0, 0, src.width, src.height, Math.max(src.width, src.height) * size).canvas;
    for (const r of await detectBoxes(blurred(input, blur * size))) hits.push({ r, ox: 0, oy: 0, s: size, blur, pass: `w${size}:${blur}` });
  }
  const n = thorough ? 3 : 0, ov = 0.25;
  const tw = src.width / (n - (n - 1) * ov), th = src.height / (n - (n - 1) * ov);
  let t = 0;
  for (let gy = 0; gy < n; gy++) for (let gx = 0; gx < n; gx++) {
    onProgress(`Scanning for small faces… ${++t}/${n * n}`);
    const x = gx * tw * (1 - ov), y = gy * th * (1 - ov);
    const { canvas, s } = crop(src, x, y, tw, th, 1024);
    for (const blur of tileBlurs) {
      for (const r of await detectBoxes(blurred(canvas, blur * s))) {
        // Skip faces cut by the tile edge; another pass sees them whole.
        const [bx, by, bw, bh] = r.box, edge = 4;
        if (bx < edge || by < edge || bx + bw > canvas.width - edge || by + bh > canvas.height - edge) continue;
        hits.push({ r, ox: x, oy: y, s, blur, pass: `t:${blur}` });
      }
    }
  }

  // Group hits that are the same face; keep strong ones and weak ones several passes agree on.
  const clusters = [];
  for (const h of hits) {
    h.box = [h.ox + h.r.box[0] / h.s, h.oy + h.r.box[1] / h.s, h.r.box[2] / h.s, h.r.box[3] / h.s];
    h.score = h.r.boxScore ?? h.r.score ?? 0;
    const c = clusters.find((c) => iou(c.best.box, h.box) > 0.3 || overlapSmall(c.best.box, h.box) > 0.6);
    if (c) { c.hits.push(h); if (h.score > c.best.score) c.best = h; }
    else clusters.push({ best: h, hits: [h] });
  }
  for (const c of clusters) c.agree = new Set(c.hits.filter((h) => h.score >= WEAK).map((h) => h.pass)).size;
  const kept = clusters.filter((c) => c.best.score >= STRONG || c.agree >= 2);

  const faces = [];
  _debug.last = { grain, grainy, hits: hits.length, clusters: clusters.length, kept: kept.map((c) => ({ box: c.best.box.map(Math.round), score: +c.best.score.toFixed(2), n: c.hits.length })), read: [] };
  for (const [k, c] of kept.entries()) {
    onProgress(`Reading faces… ${k + 1}/${kept.length}`);
    // Keep it if the full face model sees a face, or if several scans agreed on it (on grainy
    // photos the full model is unsure even of real faces); the latter count as rough readings.
    const agreed = c.best.score >= 0.5 && c.agree >= 3;
    let f = await readFace(img, src, scale, c.best.box, 'auto', grainy);
    if (agreed && (!f || f.verify < VERIFY)) f = (await readFace(img, src, scale, c.best.box, 'auto', grainy, true)) || f;
    if (!f && agreed) f = await roughFace(img, src, scale, c.best.box, c.best.score, grainy);
    _debug.last.read.push(f ? { verify: +f.verify.toFixed(2), reads: f.reads, age: f.age && Math.round(f.age) } : null);
    if (!f || (f.verify < VERIFY && !agreed)) continue;
    if (f.verify < VERIFY) { f.quality = Math.max(0.15, f.quality * 0.6); f.qualityInfo.q = f.quality; }
    f.passes = c.hits.length;
    faces.push(f);
  }
  onProgress('');
  // Overlapping duplicates can survive when stage 2 re-centres a box.
  const out = [];
  for (const f of faces.sort((a, b) => b.verify - a.verify)) {
    if (!out.some((o) => iou(o.box, f.box) > 0.3 || overlapSmall(o.box, f.box) > 0.6)) out.push(f);
  }
  return out.sort((a, b) => a.box[0] - b.box[0]);
});

const VERIFY = 0.3; // minimum face-model confidence to keep an automatic detection
const CROP = 384;   // stage-2 crop size (px, square)

/**
 * Stage 2: read one face. `box` is in work-canvas pixels. Crops around it, enlarges, and runs
 * the full models as-is and smoothed; averages the readings weighted by confidence.
 * Returns a face with its box in original-photo pixels, or null if no face is seen there.
 */
// Square crop of `side` work pixels around the box centre, drawn at CROP x CROP (fixed size so
// the GPU reuses its compiled programs). Returns the canvas and how to map back.
function faceCrop(src, box, side) {
  const x = box[0] + box[2] / 2 - side / 2, y = box[1] + box[3] / 2 - side / 2;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = CROP;
  const g = canvas.getContext('2d');
  g.fillStyle = '#808080'; g.fillRect(0, 0, CROP, CROP);
  g.imageSmoothingQuality = 'high';
  const s = CROP / side;
  // Clip the source rectangle to the image ourselves (browsers differ on out-of-bounds sources).
  const sx = Math.max(0, x), sy = Math.max(0, y);
  const sw = Math.min(src.width, x + side) - sx, sh = Math.min(src.height, y + side) - sy;
  if (sw > 0 && sh > 0) g.drawImage(src, sx, sy, sw, sh, (sx - x) * s, (sy - y) * s, sw * s, sh * s);
  return { canvas, x, y, s };
}

// The age model answers in coarse steps (about ten years apart) and can flip between steps
// with small changes in framing, so each face is read several ways (framing, mirror, and for
// grainy photos smoothing) and the readings averaged: that turns the steps into a usable age.
const READ_VARIANTS = {
  clean: [[2, 0]],
  grainy: [[2, 0], [2, 2], [2, 4]],
};
// face-api age reads: tight framings (it was trained on tight crops) x mirror; grainy faces are
// also read smoothed, because grain reads as wrinkles and ages faces.
const AGE_FRAMINGS = [0.95, 1.05, 1.15];
// Grain reads as wrinkles (faces look older) and too much smoothing reads as smooth young skin,
// so grainy faces are smoothed in proportion to the photo's grain (tested: grain ~15 -> 0.04).
const ageBlurFor = (grain) => (grain < GRAINY ? 0 : Math.min(0.045, grain / 380));
let currentGrain = 0; // grain of the photo being read, set by detectFaces / analyzeBox

// Age and gender from face-api, averaged over several framings, each also mirrored.
async function readAgeGender(src, box, grainy) {
  if (!faceapi) return null;
  const ages = [], males = [];
  const blurFrac = ageBlurFor(currentGrain);
  for (const mult of AGE_FRAMINGS) {
    const side = Math.max(box[2], box[3]) * mult;
    const x = box[0] + box[2] / 2 - side / 2, y = box[1] + box[3] / 2 - side / 2;
    const c = document.createElement('canvas');
    c.width = c.height = 112;
    const g = c.getContext('2d');
    g.fillStyle = '#808080'; g.fillRect(0, 0, 112, 112);
    g.imageSmoothingQuality = 'high';
    if (blurFrac) g.filter = `blur(${(blurFrac * 112).toFixed(1)}px)`;
    const k = 112 / side;
    const sx = Math.max(0, x), sy = Math.max(0, y);
    const sw = Math.min(src.width, x + side) - sx, sh = Math.min(src.height, y + side) - sy;
    if (sw <= 0 || sh <= 0) continue;
    g.drawImage(src, sx, sy, sw, sh, (sx - x) * k, (sy - y) * k, sw * k, sh * k);
    for (const input of [c, mirrored(c)]) {
      try {
        const r = await faceapi.nets.ageGenderNet.predictAgeAndGender(input);
        ages.push(r.age);
        males.push(r.gender === 'male' ? r.genderProbability : 1 - r.genderProbability);
      } catch (e) { console.warn('age read failed', e); }
    }
  }
  if (!ages.length) return null;
  const mean = ages.reduce((a, v) => a + v, 0) / ages.length;
  const spread = Math.sqrt(ages.reduce((a, v) => a + (v - mean) ** 2, 0) / ages.length);
  return { age: Math.max(0, mean), spread, pMale: males.reduce((a, v) => a + v, 0) / males.length, n: ages.length };
}

async function readFace(img, src, scale, box, source, grainy = true, loose = false) {
  const cx = box[0] + box[2] / 2, cy = box[1] + box[3] / 2;
  const reads = [];
  for (const [mult, blur] of READ_VARIANTS[grainy ? 'grainy' : 'clean']) {
    const { canvas, x, y, s } = faceCrop(src, box, Math.max(box[2], box[3]) * mult);
    const base = blurred(canvas, blur * s);
    for (const flip of [false]) {
      const found = await detectFull(flip ? mirrored(base) : base, loose);
      // The detection nearest the middle of the crop is the face we came for.
      let best = null, bestD = Infinity;
      for (const r of found) {
        const rx = flip ? CROP - r.box[0] - r.box[2] : r.box[0];
        const b = [x + rx / s, y + r.box[1] / s, r.box[2] / s, r.box[3] / s];
        const d = Math.hypot(b[0] + b[2] / 2 - cx, b[1] + b[3] / 2 - cy);
        if (d < bestD) { bestD = d; best = { r, b, blur, flip, mult, canvas: base, score: r.faceScore ?? r.score ?? 0 }; }
      }
      if (best && bestD < Math.max(box[2], box[3]) * 0.6) reads.push(best);
    }
  }
  if (!reads.length) return null;
  const topRead = reads.slice().sort((a, b) => b.score - a.score)[0];
  const settled = topRead.score >= VERIFY ? topRead.b : box;
  const fa = await readAgeGender(src, settled, grainy);
  let wSum = 0, ageSum = 0, maleSum = 0, gW = 0;
  for (const h of reads) {
    const wt = Math.max(h.score, 0.05);
    if (h.r.age != null) { ageSum += wt * h.r.age; wSum += wt; }
    if (h.r.gender && h.r.gender !== 'unknown' && h.r.genderScore != null) {
      maleSum += wt * (h.r.gender === 'male' ? h.r.genderScore : 1 - h.r.genderScore); gW += wt;
    }
  }
  let pMale = gW ? maleSum / gW : 0.5;
  let age = wSum ? Math.max(0, ageSum / wSum) : null;
  let ageSpread = wSum ? Math.sqrt(reads.filter((h) => h.r.age != null)
    .reduce((a, h) => a + Math.max(h.score, 0.05) * (h.r.age - ageSum / wSum) ** 2, 0) / wSum) : null;
  if (fa) {
    // face-api's age is finer-grained; Human's (coarse ~10-year steps) is only a fallback.
    age = fa.age; ageSpread = fa.spread;
    pMale = gW ? 0.3 * pMale + 0.7 * fa.pMale : fa.pMale;
    gW = gW || 1;
  }
  const top = reads.slice().sort((a, b) => b.score - a.score)[0];
  const sharp = reads.find((h) => h.blur === 0 && !h.flip && h.mult === 2) || reads.find((h) => h.blur === 0);
  const sharpOk = !!sharp && sharp.score >= 0.5;
  const embedFrom = sharpOk ? sharp : top;
  // Trust the re-detected box only when the full model is confident in it.
  const boxOrig = (source === 'manual' || top.score < VERIFY ? box : top.b).map((v) => v / scale);
  const qual = quality(img, boxOrig, top.score, sharpOk);
  return {
    box: boxOrig, score: top.score, verify: top.score, source, reads: reads.length,
    age,
    // How much the separate readings disagree (years); widens the face's age range.
    ageSpread,
    ageModel: fa ? 'face-api' : 'human',
    gender: gW ? (pMale >= 0.5 ? 'male' : 'female') : 'unknown',
    genderScore: gW ? Math.max(pMale, 1 - pMale) : null,
    embedding: await fingerprint(embedFrom.canvas, embedFrom.r.mesh),
    quality: qual.q, qualityInfo: qual,
  };
}

// A face we're sure is there but the main model couldn't read: try the age model alone.
async function roughFace(img, src, scale, workBox, score, grainy) {
  const f = unreadFace(img, workBox.map((v) => v / scale), score);
  const fa = await readAgeGender(src, workBox, grainy);
  if (fa) {
    Object.assign(f, { age: fa.age, ageSpread: fa.spread, ageModel: 'face-api',
      gender: fa.pMale >= 0.5 ? 'male' : 'female', genderScore: Math.max(fa.pMale, 1 - fa.pMale),
      note: 'rough reading — correct age and gender if you know better' });
  }
  return f;
}

// A face we're sure is there but couldn't read: the user can fill in age and gender.
function unreadFace(img, boxOrig, score) {
  const qual = quality(img, boxOrig, score, false);
  return { box: boxOrig.slice(), score, verify: 0, source: 'auto', reads: 0, age: null, gender: 'unknown', genderScore: null,
    embedding: null, quality: Math.min(qual.q, 0.3), qualityInfo: qual, note: 'too rough to read — set age and gender by hand if you know them' };
}

/**
 * Analyze a box the user drew (original-photo pixels). If no face is seen in it, returns the
 * box with no estimates so the user can fill them in.
 */
export const analyzeBox = exclusive(async (img, box) => {
  await loadModels();
  const { canvas: src, scale } = workCanvas(img);
  currentGrain = photoGrain(img);
  const workBox = box.map((v) => v * scale);
  const grainy = currentGrain >= GRAINY;
  const face = (await readFace(img, src, scale, workBox, 'manual', grainy)) || (await readFace(img, src, scale, workBox, 'manual', grainy, true));
  if (face) { face.box = box.slice(); return face; }
  const rough = await roughFace(img, src, scale, workBox, 0.3, grainy);
  rough.source = 'manual';
  if (rough.age == null) rough.note = 'no face found in box — set age and gender by hand';
  return rough;
});

// Small square thumbnail data URL for a face.
export function faceThumb(img, box, size = 160) { // big enough to read again if the model ever changes
  const pad = 0.25;
  const x = Math.max(0, box[0] - box[2] * pad), y = Math.max(0, box[1] - box[3] * pad);
  const w = Math.min(img.naturalWidth - x, box[2] * (1 + 2 * pad)), h = Math.min(img.naturalHeight - y, box[3] * (1 + 2 * pad));
  const side = Math.max(w, h);
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const g = c.getContext('2d');
  g.fillStyle = '#222'; g.fillRect(0, 0, size, size);
  const s = size / side;
  g.imageSmoothingQuality = 'high';
  g.drawImage(img, x, y, w, h, (size - w * s) / 2, (size - h * s) / 2, w * s, h * s);
  return c.toDataURL('image/jpeg', 0.85);
}

export const _debug = { get human() { return human; }, workCanvas, crop, last: null };
