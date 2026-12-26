// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Enthropic Data LLC
// Fetches the face-fingerprint model (38 MB) into models/, once. Runs after `npm ci` and in the
// container build. The file is pinned: anything but these exact bytes is refused.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const URL_ = 'https://github.com/opencv/opencv_zoo/raw/ba91a3b91d00d76e86540d4013f944bd6b514e39/models/face_recognition_sface/face_recognition_sface_2021dec.onnx';
const SHA256 = '0ba9fbfa01b5270c96627c4ef784da859931e02f04419c829e83484087c34e79';
const dir = fileURLToPath(new URL('../models/', import.meta.url));
const file = `${dir}sface.onnx`;
const right = (data) => createHash('sha256').update(data).digest('hex') === SHA256;

if (existsSync(file) && right(readFileSync(file))) process.exit(0);
mkdirSync(dir, { recursive: true });
for (let attempt = 1; ; attempt++) {
  try {
    console.log('Fetching the face-fingerprint model (38 MB)…');
    const r = await fetch(URL_, { signal: AbortSignal.timeout(300000) });
    if (!r.ok) throw new Error(`the server answered ${r.status}`);
    const data = Buffer.from(await r.arrayBuffer());
    if (!right(data)) throw new Error('the file is not the expected one');
    writeFileSync(`${file}.part`, data);
    renameSync(`${file}.part`, file);
    break;
  } catch (e) {
    if (attempt === 3) { console.error(`Could not fetch the face-fingerprint model: ${e.message}. Try again with: node tools/get-models.mjs`); process.exit(1); }
    await new Promise((r) => setTimeout(r, 3000 * attempt));
  }
}
