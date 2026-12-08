#!/usr/bin/env node
'use strict';
// assets/icon.png 로부터 Tauri v2 용 아이콘(PNG, ICO, ICNS)을 생성한다.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const SRC = path.join(ROOT, 'assets', 'icon.png');
const OUT = path.join(ROOT, 'desktop-tauri', 'src-tauri', 'icons');

function resizePng(size, dst) {
  execFileSync('sips', ['-z', String(size), String(size), SRC, '--out', dst], { stdio: 'ignore' });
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
    resizePng(32, path.join(OUT, '32x32.png'));
    resizePng(128, path.join(OUT, '128x128.png'));
    fs.copyFileSync(SRC, path.join(OUT, '128x128@2x.png'));
    fs.copyFileSync(SRC, path.join(OUT, 'icon.png'));

    // Windows ICO
    const icoSizes = [16, 32, 48, 256];
    const icoPngs = icoSizes.map((sz) => {
      if (sz === 256) return fs.readFileSync(SRC);
      const f = path.join(tmp, `ico_${sz}.png`);
      resizePng(sz, f);
      return fs.readFileSync(f);
    });
    fs.writeFileSync(path.join(OUT, 'icon.ico'), buildIco(icoPngs, icoSizes));

    // macOS ICNS
    const iconset = path.join(tmp, 'AppIcon.iconset');
    fs.mkdirSync(iconset);
    for (const sz of [16, 32, 64, 128, 256]) {
      resizePng(sz, path.join(iconset, `icon_${sz}x${sz}.png`));
    }
    fs.copyFileSync(path.join(iconset, 'icon_32x32.png'), path.join(iconset, 'icon_16x16@2x.png'));
    fs.copyFileSync(path.join(iconset, 'icon_64x64.png'), path.join(iconset, 'icon_32x32@2x.png'));
    fs.copyFileSync(path.join(iconset, 'icon_256x256.png'), path.join(iconset, 'icon_128x128@2x.png'));
    fs.copyFileSync(SRC, path.join(iconset, 'icon_256x256@2x.png'));
    execFileSync('iconutil', ['-c', 'icns', iconset, '-o', path.join(OUT, 'icon.icns')]);

    console.log('생성 완료:', fs.readdirSync(OUT).join(', '));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

main();
