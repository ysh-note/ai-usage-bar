#!/usr/bin/env node
'use strict';
// Tauri v2 용 아이콘(PNG, ICO, ICNS)을 생성한다.
// 모든 크기는 scripts/build-icon.js 의 도형에서 직접 렌더링한다(256px PNG 를 업스케일하거나
// 512px 자리에 256px 파일을 복사하지 않는다).
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { renderIconPng, writeIconset } = require('./build-icon');

const ROOT = path.join(__dirname, '..');
const OUT = path.join(ROOT, 'desktop-tauri', 'src-tauri', 'icons');

// PNG 헤더(IHDR)에서 실제 픽셀 크기를 읽는다.
function pngSize(buf) {
  if (buf.length < 24 || buf.toString('ascii', 12, 16) !== 'IHDR') throw new Error('not a PNG');
  return [buf.readUInt32BE(16), buf.readUInt32BE(20)];
}

function writePng(file, size) {
  const buf = renderIconPng(size);
  const [w, h] = pngSize(buf);
  if (w !== size || h !== size) throw new Error(`${file}: expected ${size}x${size}, got ${w}x${h}`);
  fs.writeFileSync(file, buf);
  return buf;
}
// PNG 이미지를 그대로 담는 표준 Windows ICO (16, 32, 48, 256)
function buildIco(pngBuffers, sizes) {
  const count = pngBuffers.length;
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // type 1 = ICO
  header.writeUInt16LE(count, 4);

  const dir = Buffer.alloc(count * 16);
  let offset = 6 + count * 16;
  for (let i = 0; i < count; i++) {
    const sz = sizes[i];
    const buf = pngBuffers[i];
    const base = i * 16;
    dir[base] = sz >= 256 ? 0 : sz;
    dir[base + 1] = sz >= 256 ? 0 : sz;
    dir[base + 2] = 0;
    dir[base + 3] = 0;
    dir.writeUInt16LE(1, base + 4); // planes
    dir.writeUInt16LE(32, base + 6); // bpp
    dir.writeUInt32LE(buf.length, base + 8);
    dir.writeUInt32LE(offset, base + 12);
    offset += buf.length;
  }
  return Buffer.concat([header, dir, ...pngBuffers]);
}

function main() {
  fs.mkdirSync(OUT, { recursive: true });
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'qr-icons-'));
  try {
    writePng(path.join(OUT, '32x32.png'), 32);
    writePng(path.join(OUT, '128x128.png'), 128);
    writePng(path.join(OUT, '128x128@2x.png'), 256);
    writePng(path.join(OUT, 'icon.png'), 512);

    // Windows ICO (16, 32, 48, 256)
    const icoSizes = [16, 32, 48, 256];
    const icoPngs = icoSizes.map((sz) => renderIconPng(sz));
    fs.writeFileSync(path.join(OUT, 'icon.ico'), buildIco(icoPngs, icoSizes));

    // macOS ICNS: 16 ~ 512@2x(1024) 전부 실제 크기로
    const iconset = path.join(tmp, 'AppIcon.iconset');
    writeIconset(iconset);
    for (const name of fs.readdirSync(iconset)) {
      const m = /^icon_(\d+)x\d+(@2x)?\.png$/.exec(name);
      const want = Number(m[1]) * (m[2] ? 2 : 1);
      const [w, h] = pngSize(fs.readFileSync(path.join(iconset, name)));
      if (w !== want || h !== want) throw new Error(`${name}: expected ${want}x${want}, got ${w}x${h}`);
    }
    execFileSync('iconutil', ['-c', 'icns', iconset, '-o', path.join(OUT, 'icon.icns')], { stdio: 'inherit' });

    console.log('생성 완료:', fs.readdirSync(OUT).join(', '));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

main();
