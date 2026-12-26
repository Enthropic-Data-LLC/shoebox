// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Enthropic Data LLC
// SHA-256 of a file's contents. Browsers only offer their own on https or localhost, so there's a
// plain version for a Shoebox opened from another computer (SHOEBOX_HOSTS).

const primes = [];
for (let n = 2; primes.length < 64; n++) if (primes.every((p) => n % p)) primes.push(n);
const frac = (x) => Math.floor((x - Math.floor(x)) * 2 ** 32) | 0;
const K = Int32Array.from(primes, (p) => frac(Math.cbrt(p)));
const START = primes.slice(0, 8).map((p) => frac(Math.sqrt(p)));

export function plainSha256(bytes) {
  const size = ((bytes.length + 8) >> 6) + 1 << 6;
  const data = new Uint8Array(size);
  data.set(bytes); data[bytes.length] = 0x80;
  const v = new DataView(data.buffer);
  v.setUint32(size - 8, Math.floor(bytes.length / 2 ** 29)); v.setUint32(size - 4, (bytes.length << 3) >>> 0);
  const h = Int32Array.from(START), w = new Int32Array(64);
  const rot = (x, n) => (x >>> n) | (x << (32 - n));
  for (let o = 0; o < size; o += 64) {
    for (let i = 0; i < 16; i++) w[i] = v.getInt32(o + i * 4);
    for (let i = 16; i < 64; i++) {
      const a = w[i - 15], b = w[i - 2];
      w[i] = w[i - 16] + w[i - 7] + (rot(a, 7) ^ rot(a, 18) ^ (a >>> 3)) + (rot(b, 17) ^ rot(b, 19) ^ (b >>> 10));
    }
    let [a, b, c, d, e, f, g, z] = h;
    for (let i = 0; i < 64; i++) {
      const t = (z + (rot(e, 6) ^ rot(e, 11) ^ rot(e, 25)) + ((e & f) ^ (~e & g)) + K[i] + w[i]) | 0;
      const u = ((rot(a, 2) ^ rot(a, 13) ^ rot(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) | 0;
      z = g; g = f; f = e; e = (d + t) | 0; d = c; c = b; b = a; a = (t + u) | 0;
    }
    [a, b, c, d, e, f, g, z].forEach((x, i) => { h[i] += x; });
  }
  return [...h].map((x) => (x >>> 0).toString(16).padStart(8, '0')).join('');
}

export async function hashOf(blob) {
  const bytes = await blob.arrayBuffer();
  if (!globalThis.crypto?.subtle) return plainSha256(new Uint8Array(bytes));
  return [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map((b) => b.toString(16).padStart(2, '0')).join('');
}
