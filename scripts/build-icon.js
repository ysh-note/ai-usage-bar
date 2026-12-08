#!/usr/bin/env node
'use strict';
// 외부 패키지 없이 마켓플레이스용 256x256 동심원 3중 링 PNG 아이콘(assets/icon.png)을 생성한다.
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const SIZE = 256;
const OUT = path.join(__dirname, '..', 'assets', 'icon.png');

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const mix = (a, b, t) => a + (b - a) * t;
const mix3 = (c1, c2, t) => [mix(c1[0], c2[0], t), mix(c1[1], c2[1], t), mix(c1[2], c2[2], t)];

function sdRoundRect(px, py, cx, cy, hw, hh, r) {
  const dx = Math.abs(px - cx) - (hw - r);
  const dy = Math.abs(py - cy) - (hh - r);
  return Math.hypot(Math.max(dx, 0), Math.max(dy, 0)) + Math.min(Math.max(dx, dy), 0) - r;
}

function sdArc(px, py, cx, cy, r, halfThick, startDeg, sweepDeg) {
  const dx = px - cx;
  const dy = py - cy;
  const dist = Math.hypot(dx, dy);
  let ang = (Math.atan2(dx, -dy) * 180) / Math.PI;
  if (ang < 0) ang += 360;
  const rel = (ang - startDeg + 360) % 360;
  if (rel <= sweepDeg) return Math.abs(dist - r) - halfThick;
  const a0 = (startDeg * Math.PI) / 180;
  const a1 = ((startDeg + sweepDeg) * Math.PI) / 180;
  const p0x = cx + r * Math.sin(a0);
  const p0y = cy - r * Math.cos(a0);
  const p1x = cx + r * Math.sin(a1);
  const p1y = cy - r * Math.cos(a1);
  return Math.min(Math.hypot(px - p0x, py - p0y), Math.hypot(px - p1x, py - p1y)) - halfThick;
}

function sdSparkle(px, py, cx, cy, r, p = 0.55) {
  const ax = Math.abs(px - cx) / r;
  const ay = Math.abs(py - cy) / r;
  const f = Math.pow(ax, p) + Math.pow(ay, p) - 1;
  const gx = (p * Math.pow(Math.max(ax, 1e-4), p - 1)) / r;
  const gy = (p * Math.pow(Math.max(ay, 1e-4), p - 1)) / r;
  return f / Math.hypot(gx, gy);
}

function blend(dst, src, a) {
  const ia = 1 - a;
  return [
    dst[0] * ia + src[0] * a,
    dst[1] * ia + src[1] * a,
    dst[2] * ia + src[2] * a,
    dst[3] + a * (1 - dst[3]),
  ];
}

function sample(x, y) {
  const bgD = sdRoundRect(x, y, 128, 128, 114, 114, 44);
  const bgAlpha = clamp(0.5 - bgD, 0, 1);
  if (bgAlpha <= 0) return [0, 0, 0, 0];

  const t = clamp((x * 0.25 + y * 0.75) / 256, 0, 1);
  const bg = mix3([18, 22, 34], [30, 36, 54], t);
  let c = [bg[0], bg[1], bg[2], bgAlpha];

  const rim = clamp(1 - Math.abs(bgD + 2) / 2, 0, 1) * 0.22;
  if (rim > 0) c = blend(c, [148, 163, 184], rim * bgAlpha);

  const rings = [
    { r: 78, ht: 8.5, sweep: 245, c1: [245, 158, 11], c2: [253, 211, 77] },
    { r: 54, ht: 8.5, sweep: 305, c1: [16, 185, 129], c2: [52, 211, 153] },
    { r: 30, ht: 8.0, sweep: 195, c1: [139, 92, 246], c2: [196, 181, 253] },
  ];

  const ang = ((Math.atan2(x - 128, -(y - 128)) * 180) / Math.PI + 360) % 360;

  for (const rg of rings) {
    const td = Math.abs(Math.hypot(x - 128, y - 128) - rg.r) - rg.ht;
    const ta = clamp(0.5 - td, 0, 1);
    if (ta > 0) c = blend(c, [58, 68, 92], ta * 0.55 * bgAlpha);

    const ad = sdArc(x, y, 128, 128, rg.r, rg.ht, 0, rg.sweep);
    const aa = clamp(0.5 - ad, 0, 1);
    if (aa > 0) {
      const gradT = ang > rg.sweep + (360 - rg.sweep) / 2 ? 0 : clamp(ang / rg.sweep, 0, 1);
      c = blend(c, mix3(rg.c1, rg.c2, gradT), aa * bgAlpha);
    }
  }

  const spD = sdSparkle(x, y, 128, 128, 13, 0.55);
  const spA = clamp(0.5 - spD, 0, 1);
  if (spA > 0) c = blend(c, [241, 245, 249], spA * 0.92 * bgAlpha);

  return c;
}

const CRC_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  CRC_TABLE[i] = c >>> 0;
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const t = Buffer.from(type, 'ascii');
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([t, data])), 0);
  return Buffer.concat([len, t, data, crc]);
}

function encodePng(width, height, rgba) {
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0;
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function main() {
  const rgba = Buffer.alloc(SIZE * SIZE * 4);
  const offsets = [-0.25, 0.25];
  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      let r = 0, g = 0, b = 0, a = 0;
      for (const dy of offsets) {
        for (const dx of offsets) {
          const s = sample(x + 0.5 + dx, y + 0.5 + dy);
          r += s[0] * s[3];
          g += s[1] * s[3];
          b += s[2] * s[3];
          a += s[3];
        }
      }
      const idx = (y * SIZE + x) * 4;
      const alpha = a / 4;
      if (alpha > 0) {
        rgba[idx] = clamp(Math.round(r / a), 0, 255);
        rgba[idx + 1] = clamp(Math.round(g / a), 0, 255);
        rgba[idx + 2] = clamp(Math.round(b / a), 0, 255);
        rgba[idx + 3] = clamp(Math.round(alpha * 255), 0, 255);
      }
    }
  }
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  const png = encodePng(SIZE, SIZE, rgba);
  fs.writeFileSync(OUT, png);
  console.log(`만듦: ${OUT} (${png.length} bytes, ${SIZE}x${SIZE})`);
}

main();
