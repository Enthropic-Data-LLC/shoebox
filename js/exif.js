// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Enthropic Data LLC
// Minimal JPEG EXIF reader: date taken and GPS position, if the photo has them.

export async function readExif(file) {
  const buf = await file.slice(0, 256 * 1024).arrayBuffer();
  const v = new DataView(buf);
  if (v.byteLength < 4 || v.getUint16(0) !== 0xffd8) return {};
  let off = 2;
  while (off + 8 <= v.byteLength) {
    const marker = v.getUint16(off);
    const len = v.getUint16(off + 2);
    if (marker === 0xffe1 && v.getUint32(off + 4) === 0x45786966) {
      try { return parseTiff(v, off + 10); } catch { return {}; } // cut short or damaged
    }
    if ((marker & 0xff00) !== 0xff00) break;
    off += 2 + len;
  }
  return {};
}

function parseTiff(v, start) {
  const little = v.getUint16(start) === 0x4949;
  const u16 = (o) => v.getUint16(start + o, little);
  const u32 = (o) => v.getUint32(start + o, little);
  const ascii = (o, n) => {
    let s = '';
    for (let i = 0; i < n - 1 && start + o + i < v.byteLength; i++) s += String.fromCharCode(v.getUint8(start + o + i));
    return s.trim();
  };
  const ifd = (o) => {
    const out = {};
    if (start + o + 2 > v.byteLength) return out;
    const n = u16(o);
    for (let i = 0; i < n; i++) {
      const e = o + 2 + i * 12;
      if (start + e + 12 > v.byteLength) break;
      const tag = u16(e), type = u16(e + 2), count = u32(e + 4);
      const dataOff = (type === 2 && count > 4) || (type === 5) ? u32(e + 8) : e + 8;
      if (type === 2) out[tag] = ascii(dataOff, count);
      else if (type === 5) out[tag] = Array.from({ length: count }, (_, k) => u32(dataOff + k * 8) / (u32(dataOff + k * 8 + 4) || 1));
      else if (type === 3) out[tag] = u16(e + 8);
      else if (type === 4) out[tag] = u32(e + 8);
    }
    return out;
  };
  try {
    const ifd0 = ifd(u32(4));
    const exif = ifd0[0x8769] ? ifd(ifd0[0x8769]) : {};
    const gps = ifd0[0x8825] ? ifd(ifd0[0x8825]) : {};
    const out = {};
    const dt = exif[0x9003] || exif[0x9004] || ifd0[0x0132];
    const m = dt && dt.match(/^(\d{4}):(\d{2}):(\d{2})/);
    if (m && m[1] !== '0000' && +m[2] >= 1 && +m[2] <= 12 && +m[3] >= 1 && +m[3] <= 31) out.date = `${+m[3]} ${['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'][+m[2] - 1]} ${m[1]}`;
    if (ifd0[0x0112] >= 1 && ifd0[0x0112] <= 8) out.orient = ifd0[0x0112];
    if (ifd0[0x0110]) out.camera = [ifd0[0x010f], ifd0[0x0110]].filter(Boolean).join(' ').replace(/^(\w+) \1/i, '$1');
    if (gps[2] && gps[4]) {
      const deg = (a) => a[0] + a[1] / 60 + a[2] / 3600;
      const lat = deg(gps[2]) * (gps[1] === 'S' ? -1 : 1), lon = deg(gps[4]) * (gps[3] === 'W' ? -1 : 1);
      if (Math.abs(lat) <= 90 && Math.abs(lon) <= 180) { out.lat = lat; out.lon = lon; } // false for NaN too
    }
    return out;
  } catch { return {}; }
}
