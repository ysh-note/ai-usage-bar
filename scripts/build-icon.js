#!/usr/bin/env node
'use strict';
// 외부 패키지 없이 마켓플레이스용 256x256 동심원 3중 링 PNG 아이콘(assets/icon.png)을 생성한다.
// 도형은 256 단위 좌표계의 거리 함수로 정의되어 있어 어떤 해상도로도 그대로 렌더링할 수 있다
// (renderIconPng(size)). macOS/Tauri 아이콘 빌더가 512·1024px Retina 아이콘을 업스케일 없이 만드는 데 쓴다.
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const BASE = 256; // 도형 좌표계 크기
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

// x, y: 256 단위 좌표. k: 단위당 픽셀 수(가장자리 안티에일리어싱 폭을 픽셀 1개로 유지).
function sample(x, y, k = 1) {
  const bgD = sdRoundRect(x, y, 128, 128, 114, 114, 44);
  const bgAlpha = clamp(0.5 - bgD * k, 0, 1);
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
    const ta = clamp(0.5 - td * k, 0, 1);
    if (ta > 0) c = blend(c, [58, 68, 92], ta * 0.55 * bgAlpha);

    const ad = sdArc(x, y, 128, 128, rg.r, rg.ht, 0, rg.sweep);
    const aa = clamp(0.5 - ad * k, 0, 1);
    if (aa > 0) {
      const gradT = ang > rg.sweep + (360 - rg.sweep) / 2 ? 0 : clamp(ang / rg.sweep, 0, 1);
      c = blend(c, mix3(rg.c1, rg.c2, gradT), aa * bgAlpha);
    }
  }

  const spD = sdSparkle(x, y, 128, 128, 13, 0.55);
  const spA = clamp(0.5 - spD * k, 0, 1);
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

// size x size RGBA PNG 버퍼를 만든다(2x2 슈퍼샘플링).
function renderIconPng(size) {
  const SIZE = Math.round(size);
  if (!(SIZE >= 1 && SIZE <= 4096)) throw new Error(`invalid icon size: ${size}`);
  const k = SIZE / BASE;
  const rgba = Buffer.alloc(SIZE * SIZE * 4);
  const offsets = [-0.25, 0.25];
  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      let r = 0, g = 0, b = 0, a = 0;
      for (const dy of offsets) {
        for (const dx of offsets) {
          const s = sample((x + 0.5 + dx) / k, (y + 0.5 + dy) / k, k);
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
  return encodePng(SIZE, SIZE, rgba);
}

// macOS .iconset 폴더에 들어가는 파일 이름과 실제 픽셀 크기.
const ICONSET_ENTRIES = [
  ['icon_16x16.png', 16],
  ['icon_16x16@2x.png', 32],
  ['icon_32x32.png', 32],
  ['icon_32x32@2x.png', 64],
  ['icon_128x128.png', 128],
  ['icon_128x128@2x.png', 256],
  ['icon_256x256.png', 256],
  ['icon_256x256@2x.png', 512],
  ['icon_512x512.png', 512],
  ['icon_512x512@2x.png', 1024],
];

// 모든 크기를 원본 도형에서 직접 렌더링해 .iconset 폴더를 채운다(같은 크기는 한 번만 렌더링).
function writeIconset(dir) {
  fs.mkdirSync(dir, { recursive: true });
  const cache = new Map();
  for (const [name, px] of ICONSET_ENTRIES) {
    if (!cache.has(px)) cache.set(px, renderIconPng(px));
    fs.writeFileSync(path.join(dir, name), cache.get(px));
  }
  return ICONSET_ENTRIES.map(([name]) => name);
}

function main(argv = process.argv.slice(2)) {
  // node scripts/build-icon.js                     -> assets/icon.png (256)
  // node scripts/build-icon.js --size 512 --out x  -> 임의 크기 PNG
  // node scripts/build-icon.js --iconset <dir>     -> macOS .iconset 폴더
  const opt = (name) => {
    const i = argv.indexOf(name);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const iconset = opt('--iconset');
  if (iconset) {
    writeIconset(iconset);
    console.log(`만듦: ${iconset} (${ICONSET_ENTRIES.length} files)`);
    return;
  }
  const size = opt('--size') ? Number(opt('--size')) : BASE;
  const out = opt('--out') || OUT;
  fs.mkdirSync(path.dirname(out), { recursive: true });
  const png = renderIconPng(size);
  fs.writeFileSync(out, png);
  console.log(`만듦: ${out} (${png.length} bytes, ${size}x${size})`);
}

module.exports = { renderIconPng, writeIconset, ICONSET_ENTRIES };

if (require.main === module) main();
