#!/usr/bin/env node
'use strict';
// 상태바용 막대 아이콘 폰트(assets/usage-bars.ttf)를 만들고,
// package.json 의 contributes.icons 에 aiusage-pill-0 ~ aiusage-pill-100 을 등록한다.
//
// 상태바는 글자와 아이콘 폰트만 그릴 수 있어서, 막대를 0~100% 각각 글리프 하나로 만들어 둔다.
// 글리프는 두 겹(COLR)이다: 회색 트랙 + 글자색을 따라가는 채움. 그래서 항목의 color 가 곧 막대 색이 된다.
// 색 글리프를 못 그리는 환경에서는 기본 글리프(테두리 + 채움, 단색)가 대신 보인다.
//
// 모양을 바꾸려면 아래 상수를 고치고 `npm run build-font && npm run package && npm run install-ext`.

const fs = require('fs');
const path = require('path');

const UPM = 1000;
const ASCENT = 800;
const DESCENT = -200;
const BAR_W = 3000; // 막대 길이 (1000 = 글자 높이 1em)
const BAR_H = 400; // 막대 두께
const PAD = 80; // 좌우 여백
const STROKE = 60; // 단색 대체 글리프의 테두리 두께
const TRACK_RGBA = [128, 128, 128, 0x66]; // 트랙 색 (회색, 40% 불투명)

const ROOT = path.join(__dirname, '..');
const FONT_REL = './assets/usage-bars.ttf';
const FIRST_CODE = 0xe000;

const CY = (ASCENT + DESCENT) / 2; // em 상자의 세로 중앙
const R = BAR_H / 2;
const X0 = PAD;
const X1 = PAD + BAR_W;
const Y0 = CY - R;
const Y1 = CY + R;
const ADVANCE = BAR_W + PAD * 2;

// ---------- 윤곽선 ----------

const rad = (deg) => (deg * Math.PI) / 180;

// 각도가 줄어드는 방향(시계 방향)의 원호를 2차 베지어 조각으로 근사한다. 조각 하나는 45도 이하.
function arc(cx, cy, r, from, to) {
  const sweep = from - to;
  const n = Math.max(1, Math.ceil(sweep / 45 - 1e-9));
  const step = sweep / n;
  const at = (deg, radius) => [cx + radius * Math.cos(rad(deg)), cy + radius * Math.sin(rad(deg))];
  const pts = [{ p: at(from, r), on: true }];
  for (let i = 0; i < n; i++) {
    const a = from - i * step;
    pts.push({ p: at(a - step / 2, r / Math.cos(rad(step / 2))), on: false });
    pts.push({ p: at(a - step, r), on: true });
  }
  return pts;
}

function tidy(points) {
  const rounded = points.map(({ p, on }) => ({ x: Math.round(p[0]), y: Math.round(p[1]), on }));
  const out = [];
  for (const pt of rounded) {
    const last = out[out.length - 1];
    if (last && last.x === pt.x && last.y === pt.y) continue;
    out.push(pt);
  }
  while (out.length > 1 && out[0].x === out[out.length - 1].x && out[0].y === out[out.length - 1].y) out.pop();
  return out;
}

// 시계 방향 둥근 사각형.
function roundRect(x0, y0, x1, y1, r) {
  return tidy([
    ...arc(x0 + r, y1 - r, r, 180, 90),
    ...arc(x1 - r, y1 - r, r, 90, 0),
    ...arc(x1 - r, y0 + r, r, 0, -90),
    ...arc(x0 + r, y0 + r, r, -90, -180),
  ]);
}

// 막대 왼쪽 끝 원을 x <= x0 + w 에서 자른 조각. 채움이 막대 두께보다 짧을 때 쓴다.
function capSlice(w) {
  const alpha = (Math.acos((R - w) / R) * 180) / Math.PI;
  return tidy(arc(X0 + R, CY, R, 180 + alpha, 180 - alpha));
}

function reversed(contour) {
  const out = contour.slice().reverse();
  while (!out[0].on) out.push(out.shift());
  return out;
}

function fillContours(pct) {
  const w = (BAR_W * pct) / 100;
  if (w < 1) return [];
  if (w < BAR_H) return [capSlice(w)];
  return [roundRect(X0, Y0, X0 + w, Y1, R)];
}

const trackContours = () => [roundRect(X0, Y0, X1, Y1, R)];

function monoContours(pct) {
  return [
    roundRect(X0, Y0, X1, Y1, R),
    reversed(roundRect(X0 + STROKE, Y0 + STROKE, X1 - STROKE, Y1 - STROKE, R - STROKE)),
    ...fillContours(pct),
  ];
}

// ---------- 에이전트 아이콘 글리프 (1000x1000 정사각 em, 중심 500, CY) ----------
const ICX = 500;
const ICY = CY;
const ICON_ADV = 1000;

const polar = (deg, r) => [ICX + r * Math.cos(rad(deg)), ICY + r * Math.sin(rad(deg))];

// Claude: 8갈래 스파클(선버스트)
function claudeIconContours() {
  const pts = [];
  for (let i = 0; i < 8; i++) {
    const a = 90 - i * 45;
    pts.push({ p: polar(a + 6, 420), on: true });
    pts.push({ p: polar(a - 6, 420), on: true });
    pts.push({ p: polar(a - 22.5, 145), on: true });
  }
  return [tidy(pts)];
}

// Codex / GPT: 6엽 로제트 + 육각 중심 구멍
function codexIconContours() {
  const outer = [];
  for (let i = 0; i < 6; i++) {
    const a = 90 - i * 60;
    outer.push({ p: polar(a + 30, 305), on: true });
    outer.push({ p: polar(a, 470), on: false });
  }
  const hole = [];
  for (let i = 0; i < 6; i++) {
    hole.push({ p: polar(90 - i * 60, 165), on: true });
  }
  return [tidy(outer), reversed(tidy(hole))];
}

// Gemini: 4점 곡선 다이아몬드 스파클
function geminiIconContours() {
  const pts = [];
  for (let i = 0; i < 4; i++) {
    const a = 90 - i * 90;
    pts.push({ p: polar(a, 430), on: true });
    pts.push({ p: polar(a - 45, 105), on: false });
  }
  return [tidy(pts)];
}

// Antigravity 3P: 3단 멀티모델 레이어
function agy3pIconContours() {
  const poly = (coords) => tidy(coords.map((p) => ({ p, on: true })));
  return [
    poly([
      [500, 650],
      [880, 460],
      [500, 270],
      [120, 460],
    ]),
    poly([
      [120, 390],
      [500, 200],
      [880, 390],
      [880, 300],
      [500, 110],
      [120, 300],
    ]),
    poly([
      [120, 230],
      [500, 40],
      [880, 230],
      [880, 140],
      [500, -50],
      [120, 140],
    ]),
  ];
}

const AGENT_ICONS = [
  { id: 'aiusage-claude', description: 'Claude 아이콘', contours: claudeIconContours },
  { id: 'aiusage-codex', description: 'GPT (Codex) 아이콘', contours: codexIconContours },
  { id: 'aiusage-gemini', description: 'Gemini 아이콘', contours: geminiIconContours },
  { id: 'aiusage-agy3p', description: 'Antigravity 3P 아이콘', contours: agy3pIconContours },
];

// ---------- 도넛 링 글리프 (0, 5, ..., 100%, 21단계) ----------
const RING_STEPS = Array.from({ length: 21 }, (_, i) => i * 5);
const RING_RO = 420;
const RING_RI = 240;
const RING_RM = (RING_RO + RING_RI) / 2;
const RING_RC = (RING_RO - RING_RI) / 2;

function ringTrackContours() {
  return [
    tidy(arc(ICX, ICY, RING_RO, 90, -270)),
    reversed(tidy(arc(ICX, ICY, RING_RI, 90, -270))),
  ];
}

function ringFillContours(pct) {
  if (pct <= 0) return [];
  if (pct >= 100) return ringTrackContours();
  const a0 = 90;
  const a1 = 90 - pct * 3.6;
  const outer = arc(ICX, ICY, RING_RO, a0, a1);
  const inner = arc(ICX, ICY, RING_RI, a0, a1).slice().reverse();
  if (pct >= 95) {
    // 95% 에서는 양끝 둥근 캡이 서로 겹치지 않도록 깔끔한 방사형 절단면을 쓴다.
    return [tidy([...outer, ...inner])];
  }
  const [ex, ey] = polar(a1, RING_RM);
  const endCap = arc(ex, ey, RING_RC, a1, a1 - 180);
  const [sx, sy] = polar(a0, RING_RM);
  const startCap = arc(sx, sy, RING_RC, a0 + 180, a0);
  return [tidy([...outer, ...endCap, ...inner, ...startCap])];
}

function ringMonoContours(pct) {
  if (pct <= 0) {
    return [
      tidy(arc(ICX, ICY, RING_RO, 90, -270)),
      reversed(tidy(arc(ICX, ICY, RING_RO - 60, 90, -270))),
    ];
  }
  return ringFillContours(pct);
}

// ---------- 글리프 목록 ----------
// 0: .notdef
// 1: 막대 트랙, 2~102: 막대 채움 0~100%
// 103: 링 트랙, 104~124: 링 채움 0~100%(5% 단위)
// 125~225: 기본 막대 0~100% (U+E000~U+E064)
// 226~229: 에이전트 아이콘 4종 (U+E065~U+E068)
// 230~250: 기본 링 0~100% (U+E069~U+E07D)

const glyphs = [{ contours: [], advance: 500 }, { contours: trackContours(), advance: ADVANCE }];
for (let p = 0; p <= 100; p++) glyphs.push({ contours: fillContours(p), advance: ADVANCE });
const RING_TRACK_GID = glyphs.length;
glyphs.push({ contours: ringTrackContours(), advance: ICON_ADV });
const RING_FILL_GID = glyphs.length;
for (const pct of RING_STEPS) glyphs.push({ contours: ringFillContours(pct), advance: ICON_ADV });

const BASE_GID = glyphs.length;
for (let p = 0; p <= 100; p++) glyphs.push({ contours: monoContours(p), advance: ADVANCE });
for (const icon of AGENT_ICONS) glyphs.push({ contours: icon.contours(), advance: ICON_ADV });
const RING_BASE_GID = glyphs.length;
for (const pct of RING_STEPS) glyphs.push({ contours: ringMonoContours(pct), advance: ICON_ADV });
const TRACK_GID = 1;
const FILL_GID = 2;

// ---------- 바이너리 도우미 ----------

class Writer {
  constructor() {
    this.parts = [];
  }
  u8(v) {
    this.parts.push(Buffer.from([v & 0xff]));
    return this;
  }
  u16(v) {
    const b = Buffer.alloc(2);
    b.writeUInt16BE(v & 0xffff);
    this.parts.push(b);
    return this;
  }
  i16(v) {
    const b = Buffer.alloc(2);
    b.writeInt16BE(v);
    this.parts.push(b);
    return this;
  }
  u32(v) {
    const b = Buffer.alloc(4);
    b.writeUInt32BE(v >>> 0);
    this.parts.push(b);
    return this;
  }
  bytes(buf) {
    this.parts.push(Buffer.from(buf));
    return this;
  }
  done() {
    return Buffer.concat(this.parts);
  }
}

const pad4 = (buf) => (buf.length % 4 ? Buffer.concat([buf, Buffer.alloc(4 - (buf.length % 4))]) : buf);

function checksum(buf) {
  const b = pad4(buf);
  let sum = 0;
  for (let i = 0; i < b.length; i += 4) sum = (sum + b.readUInt32BE(i)) >>> 0;
  return sum;
}

// ---------- 표 ----------

function bbox(contours) {
  const pts = contours.flat();
  if (!pts.length) return null;
  return {
    xMin: Math.min(...pts.map((p) => p.x)),
    yMin: Math.min(...pts.map((p) => p.y)),
    xMax: Math.max(...pts.map((p) => p.x)),
    yMax: Math.max(...pts.map((p) => p.y)),
  };
}

function encodeGlyph(contours) {
  const box = bbox(contours);
  if (!box) return Buffer.alloc(0);
  const w = new Writer();
  w.i16(contours.length).i16(box.xMin).i16(box.yMin).i16(box.xMax).i16(box.yMax);
  let end = -1;
  for (const c of contours) {
    end += c.length;
    w.u16(end);
  }
  w.u16(0); // 힌팅 명령 없음
  const pts = contours.flat();
  for (const p of pts) w.u8(p.on ? 1 : 0);
  let prev = 0;
  for (const p of pts) {
    w.i16(p.x - prev);
    prev = p.x;
  }
  prev = 0;
  for (const p of pts) {
    w.i16(p.y - prev);
    prev = p.y;
  }
  return pad4(w.done());
}

function buildTables() {
  const boxes = glyphs.map((g) => bbox(g.contours));
  const real = boxes.filter(Boolean);
  const all = {
    xMin: Math.min(...real.map((b) => b.xMin)),
    yMin: Math.min(...real.map((b) => b.yMin)),
    xMax: Math.max(...real.map((b) => b.xMax)),
    yMax: Math.max(...real.map((b) => b.yMax)),
  };

  // glyf + loca
  const glyf = new Writer();
  const loca = new Writer();
  let offset = 0;
  for (const g of glyphs) {
    loca.u32(offset);
    const data = encodeGlyph(g.contours);
    glyf.bytes(data);
    offset += data.length;
  }
  loca.u32(offset);

  // head
  const stamp = 3879532800; // 2026-12-08, 1904년 기준 초
  const head = new Writer()
    .u32(0x00010000)
    .u32(0x00010000)
    .u32(0) // checkSumAdjustment, 나중에 채움
    .u32(0x5f0f3cf5)
    .u16(0x0003)
    .u16(UPM)
    .u32(0)
    .u32(stamp)
    .u32(0)
    .u32(stamp)
    .i16(all.xMin)
    .i16(all.yMin)
    .i16(all.xMax)
    .i16(all.yMax)
    .u16(0)
    .u16(8)
    .i16(2)
    .i16(1) // loca 는 32비트
    .i16(0)
    .done();

  // hhea + hmtx
  const withBox = glyphs.map((g, i) => ({ g, b: boxes[i] })).filter((e) => e.b);
  const hhea = new Writer()
    .u32(0x00010000)
    .i16(ASCENT)
    .i16(DESCENT)
    .i16(0)
    .u16(Math.max(...glyphs.map((g) => g.advance)))
    .i16(Math.min(...withBox.map((e) => e.b.xMin)))
    .i16(Math.min(...withBox.map((e) => e.g.advance - e.b.xMax)))
    .i16(Math.max(...withBox.map((e) => e.b.xMax)))
    .i16(1)
    .i16(0)
    .i16(0)
    .i16(0)
    .i16(0)
    .i16(0)
    .i16(0)
    .i16(0)
    .u16(glyphs.length)
    .done();
  const hmtx = new Writer();
  glyphs.forEach((g, i) => hmtx.u16(g.advance).i16(boxes[i] ? boxes[i].xMin : 0));

  // maxp
  const maxp = new Writer()
    .u32(0x00010000)
    .u16(glyphs.length)
    .u16(Math.max(...glyphs.map((g) => g.contours.flat().length)))
    .u16(Math.max(...glyphs.map((g) => g.contours.length)))
    .u16(0)
    .u16(0)
    .u16(2)
    .u16(0)
    .u16(0)
    .u16(0)
    .u16(0)
    .u16(0)
    .u16(0)
    .u16(0)
    .u16(0)
    .done();

  // cmap: U+E000~U+E064 (막대), U+E065~U+E068 (에이전트 아이콘), U+E069~U+E07D (도넛 링) -> 기본 글리프
  const lastCode = FIRST_CODE + 100 + AGENT_ICONS.length + RING_STEPS.length;
  const sub = new Writer()
    .u16(4)
    .u16(32)
    .u16(0)
    .u16(4)
    .u16(4)
    .u16(1)
    .u16(0)
    .u16(lastCode)
    .u16(0xffff)
    .u16(0)
    .u16(FIRST_CODE)
    .u16(0xffff)
    .u16((BASE_GID - FIRST_CODE) & 0xffff)
    .u16(1)
    .u16(0)
    .u16(0)
    .done();
  const cmap = new Writer().u16(0).u16(1).u16(3).u16(1).u32(12).bytes(sub).done();

  // name
  const names = [
    [1, 'AI Usage Bars'],
    [2, 'Regular'],
    [3, 'AI Usage Bars 1.0'],
    [4, 'AI Usage Bars'],
    [5, 'Version 1.0'],
    [6, 'AIUsageBars'],
  ];
  const strings = names.map(([, s]) => Buffer.from(s, 'utf16le').swap16());
  const name = new Writer().u16(0).u16(names.length).u16(6 + names.length * 12);
  let strOffset = 0;
  names.forEach(([id], i) => {
    name.u16(3).u16(1).u16(0x0409).u16(id).u16(strings[i].length).u16(strOffset);
    strOffset += strings[i].length;
  });
  for (const s of strings) name.bytes(s);

  // OS/2 (version 4)
  const os2 = new Writer()
    .u16(4)
    .i16(ADVANCE)
    .u16(400)
    .u16(5)
    .u16(0)
    .i16(650)
    .i16(700)
    .i16(0)
    .i16(140)
    .i16(650)
    .i16(700)
    .i16(0)
    .i16(480)
    .i16(50)
    .i16(260)
    .i16(0)
    .bytes(Buffer.alloc(10))
    .u32(0)
    .u32(0x10000000) // 사용자 정의 영역(PUA)
    .u32(0)
    .u32(0)
    .bytes(Buffer.from('YSUB'))
    .u16(0x0040)
    .u16(FIRST_CODE)
    .u16(lastCode)
    .i16(ASCENT)
    .i16(DESCENT)
    .i16(0)
    .u16(ASCENT)
    .u16(-DESCENT)
    .u32(0)
    .u32(0)
    .i16(500)
    .i16(700)
    .u16(0)
    .u16(0)
    .u16(0)
    .done();

  // post (version 3: 글리프 이름 없음)
  const post = new Writer().u32(0x00030000).u32(0).i16(-100).i16(50).u32(0).u32(0).u32(0).u32(0).u32(0).done();

  // COLR v0: 기본 막대(101) + 기본 링(21) 마다 [트랙(팔레트 0), 채움(0xFFFF = 글자색)]
  const baseRecords = new Writer();
  const layerRecords = new Writer();
  let layerIndex = 0;
  for (let p = 0; p <= 100; p++) {
    const hasFill = glyphs[FILL_GID + p].contours.length > 0;
    baseRecords.u16(BASE_GID + p).u16(layerIndex).u16(hasFill ? 2 : 1);
    layerRecords.u16(TRACK_GID).u16(0);
    layerIndex += 1;
    if (hasFill) {
      layerRecords.u16(FILL_GID + p).u16(0xffff);
      layerIndex += 1;
    }
  }
  RING_STEPS.forEach((_, i) => {
    const hasFill = glyphs[RING_FILL_GID + i].contours.length > 0;
    baseRecords.u16(RING_BASE_GID + i).u16(layerIndex).u16(hasFill ? 2 : 1);
    layerRecords.u16(RING_TRACK_GID).u16(0);
    layerIndex += 1;
    if (hasFill) {
      layerRecords.u16(RING_FILL_GID + i).u16(0xffff);
      layerIndex += 1;
    }
  });
  const colrCount = 101 + RING_STEPS.length;
  const colr = new Writer()
    .u16(0)
    .u16(colrCount)
    .u32(14)
    .u32(14 + colrCount * 6)
    .u16(layerIndex)
    .bytes(baseRecords.done())
    .bytes(layerRecords.done())
    .done();

  // CPAL v0: 색 하나(트랙). 저장 순서는 B, G, R, A.
  const [r, g, b, a] = TRACK_RGBA;
  const cpal = new Writer().u16(0).u16(1).u16(1).u16(1).u32(14).u16(0).u8(b).u8(g).u8(r).u8(a).done();

  return {
    COLR: colr,
    CPAL: cpal,
    'OS/2': os2,
    cmap,
    glyf: glyf.done(),
    head,
    hhea,
    hmtx: hmtx.done(),
    loca: loca.done(),
    maxp,
    name: name.done(),
    post,
  };
}

function buildFont() {
  const tables = buildTables();
  const tags = Object.keys(tables).sort();
  const n = tags.length;
  const pow = 2 ** Math.floor(Math.log2(n));
  const header = new Writer().u32(0x00010000).u16(n).u16(pow * 16).u16(Math.log2(pow)).u16(n * 16 - pow * 16);
  let offset = 12 + n * 16;
  const bodies = [];
  let headOffset = 0;
  for (const tag of tags) {
    const data = tables[tag];
    if (tag === 'head') headOffset = offset;
    header.bytes(Buffer.from(tag)).u32(checksum(data)).u32(offset).u32(data.length);
    const padded = pad4(data);
    bodies.push(padded);
    offset += padded.length;
  }
  const font = Buffer.concat([header.done(), ...bodies]);
  font.writeUInt32BE((0xb1b0afba - checksum(font)) >>> 0, headOffset + 8);
  return font;
}

function main() {
  const fontFile = path.join(ROOT, FONT_REL);
  fs.mkdirSync(path.dirname(fontFile), { recursive: true });
  fs.writeFileSync(fontFile, buildFont());

  const pkgFile = path.join(ROOT, 'package.json');
  const pkg = JSON.parse(fs.readFileSync(pkgFile, 'utf8'));
  const icons = {};
  for (let p = 0; p <= 100; p++) {
    icons[`aiusage-pill-${p}`] = {
      description: `사용량 막대 ${p}%`,
      default: { fontPath: FONT_REL, fontCharacter: `\\${(FIRST_CODE + p).toString(16)}` },
    };
  }
  AGENT_ICONS.forEach((icon, i) => {
    icons[icon.id] = {
      description: icon.description,
      default: { fontPath: FONT_REL, fontCharacter: `\\${(FIRST_CODE + 101 + i).toString(16)}` },
    };
  });
  RING_STEPS.forEach((pct, i) => {
    icons[`aiusage-ring-${pct}`] = {
      description: `사용량 링 ${pct}%`,
      default: { fontPath: FONT_REL, fontCharacter: `\\${(FIRST_CODE + 101 + AGENT_ICONS.length + i).toString(16)}` },
    };
  });
  pkg.contributes.icons = icons;
  fs.writeFileSync(pkgFile, JSON.stringify(pkg, null, 2) + '\n');
  console.log(`만듦: ${fontFile} (${fs.statSync(fontFile).size} bytes), 아이콘 ${Object.keys(icons).length}개 등록`);
}

main();
