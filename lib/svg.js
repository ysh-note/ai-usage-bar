'use strict';
// 툴팁에 넣을 막대 그림(SVG)을 만든다. 툴팁은 마크다운이라 이미지로만 그림을 넣을 수 있다.
//   groups: [{ id, label, rows: [{ name, used, reset, resetLabel, color }] }]
//     used:       0~100, 값이 없거나 리셋이 지나 새 값을 기다리면 null(– 로 표시)
//     reset:      리셋까지 남은 시간(맨 형태, 예: "2h 13m")
//     resetLabel: 막대 그림 오른쪽 좁은 칸(RESET_W)에 쓸 짧은 문구(예: "in 2h 13m" / "2h 13m 뒤"). 없으면 reset
//   theme:  { text, muted, track }

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

const hasUsed = (row) => typeof row.used === 'number' && Number.isFinite(row.used);
const pctText = (row) => (hasUsed(row) ? `${Math.round(Math.max(0, Math.min(100, row.used)))}%` : '–');

const WIDTH = 376;
const TITLE_H = 22;
const ROW_H = 20;
const GAP = 8;
const BAR_X = 56;
const BAR_W = 170;
const BAR_H = 8;
const PCT_X = 268;
const RESET_X = 278;
const RESET_W = WIDTH - RESET_X;

// SVG 글자는 넘치면 그냥 잘리므로, 대략의 글자 폭(한글 등은 1em, 그 밖은 0.6em)으로 재서 … 로 줄인다.
function fitText(text, fontSize, maxWidth) {
  const chars = [...String(text)];
  const widthOf = (c) => (c.codePointAt(0) > 0x2e7f ? 1 : 0.6) * fontSize;
  if (chars.reduce((sum, c) => sum + widthOf(c), 0) <= maxWidth) return String(text);
  let out = '';
  let w = widthOf('…');
  for (const c of chars) {
    w += widthOf(c);
    if (w > maxWidth) break;
    out += c;
  }
  return `${out.trimEnd()}…`;
}

const AGENT_SVG_ICON = {
  claude: { color: '#d98e1f', d: 'M11 2h2l.7 6.3 5-3.9 1.4 1.4-3.9 5L22 11v2l-6.3.7 3.9 5-1.4 1.4-5-3.9L13 22h-2l-.7-6.3-5 3.9-1.4-1.4 3.9-5L2 13v-2l6.3-.7-3.9-5 1.4-1.4 5 3.9z' },
  codex: { color: '#10b981', rule: 'evenodd', d: 'M12 2.2c2.1 0 3.7 1.1 4.4 2.7 1.7.2 3.2 1.3 3.7 3 .6 1.7.1 3.5-1 4.8.8 1.5.7 3.4-.3 4.8-1 1.5-2.8 2.2-4.6 1.9-1 1.4-2.8 2.4-4.6 2.1-1.8-.3-3.2-1.5-3.8-3.1-1.7-.2-3.2-1.3-3.7-3-.6-1.7-.1-3.5 1-4.8-.8-1.5-.7-3.4.3-4.8 1-1.5 2.8-2.2 4.6-1.9C9 2.9 10.4 2.2 12 2.2zm0 5.6L8.4 9.9v4.2L12 16.2l3.6-2.1V9.9L12 7.8z' },
  gemini: { color: '#a78bfa', d: 'M12 2C12.7 7.6 16.4 11.3 22 12c-5.6.7-9.3 4.4-10 10-.7-5.6-4.4-9.3-10-10 5.6-.7 9.3-4.4 10-10z' },
  agy3p: { color: '#38bdf8', d: 'M12 3L3 7.8 12 12.6 21 7.8 12 3zM3 11.4l9 4.8 9-4.8v2.3l-9 4.8-9-4.8v-2.3zm0 4.3l9 4.8 9-4.8V18l-9 4.8L3 18v-2.3z' },
};

function usageSvg(groups, theme) {
  const parts = [];
  let y = 0;
  groups.forEach((group, gi) => {
    if (gi > 0) y += GAP;
    const icon = group.id && AGENT_SVG_ICON[group.id];
    let titleX = 0;
    if (icon) {
      const rule = icon.rule ? ` fill-rule="${icon.rule}"` : '';
      parts.push(`<g transform="translate(0,${y + 4}) scale(0.55)"><path d="${icon.d}" fill="${icon.color}"${rule}/></g>`);
      titleX = 18;
    }
    parts.push(`<text x="${titleX}" y="${y + 15}" font-size="12" font-weight="600" fill="${esc(theme.text)}">${esc(group.label)}</text>`);
    y += TITLE_H;
    group.rows.forEach((row, ri) => {
      const used = hasUsed(row) ? Math.max(0, Math.min(100, row.used)) : 0;
      const mid = y + ROW_H / 2;
      const fillW = (BAR_W * used) / 100;
      parts.push(`<text x="0" y="${mid + 4}" font-size="11" fill="${esc(theme.muted)}">${esc(row.name)}</text>`);
      parts.push(`<rect x="${BAR_X}" y="${mid - BAR_H / 2}" width="${BAR_W}" height="${BAR_H}" rx="${BAR_H / 2}" fill="${esc(theme.track)}"/>`);
      if (fillW > 0) {
        // 아주 짧은 채움도 트랙의 둥근 끝 밖으로 나가지 않게 트랙 모양으로 잘라 낸다.
        const clip = `c${gi}-${ri}`;
        parts.push(`<clipPath id="${clip}"><rect x="${BAR_X}" y="${mid - BAR_H / 2}" width="${BAR_W}" height="${BAR_H}" rx="${BAR_H / 2}"/></clipPath>`);
        const w = Math.max(fillW, BAR_H);
        const x = BAR_X + fillW - w;
        parts.push(`<rect clip-path="url(#${clip})" x="${x.toFixed(1)}" y="${mid - BAR_H / 2}" width="${w.toFixed(1)}" height="${BAR_H}" rx="${BAR_H / 2}" fill="${esc(row.color)}"/>`);
      }
      parts.push(`<text x="${PCT_X}" y="${mid + 4}" font-size="12" font-weight="600" text-anchor="end" fill="${esc(hasUsed(row) ? theme.text : theme.muted)}">${pctText(row)}</text>`);
      const resetText = row.resetLabel || row.reset;
      if (resetText) parts.push(`<text x="${RESET_X}" y="${mid + 4}" font-size="11" fill="${esc(theme.muted)}">${esc(fitText(resetText, 11, RESET_W))}</text>`);
      y += ROW_H;
    });
  });
  const height = Math.max(y, 1);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="${height}" viewBox="0 0 ${WIDTH} ${height}" font-family="-apple-system, 'Segoe UI', system-ui, sans-serif">${parts.join('')}</svg>`;
}

const SHORT_LABEL = { claude: 'Claude', codex: 'GPT', gemini: 'Gemini', agy3p: 'AGY 3P' };

// 툴팁 rings 모드: 도구별 이중 동심원 링 SVG (바깥: 5h 또는 주 창, 안쪽: weekly)
function usageRingsSvg(groups, theme) {
  if (!groups.length) return `<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"></svg>`;
  const colW = 114;
  const width = groups.length * colW;
  const maxRows = Math.max(1, ...groups.map((g) => Math.min(2, g.rows.length)));
  const height = 98 + maxRows * 15;
  const parts = [];

  groups.forEach((group, gi) => {
    const ox = gi * colW;
    const cx = ox + colW / 2;
    const cy = 54;
    const icon = group.id && AGENT_SVG_ICON[group.id];
    const shortName = SHORT_LABEL[group.id] || group.label;

    // 상단 제목 (아이콘 + 짧은 이름)
    const labelW = shortName.length * 6.5;
    const headX = cx - (icon ? 16 + labelW : labelW) / 2;
    if (icon) {
      const rule = icon.rule ? ` fill-rule="${icon.rule}"` : '';
      parts.push(`<g transform="translate(${headX.toFixed(1)},4) scale(0.5)"><path d="${icon.d}" fill="${icon.color}"${rule}/></g>`);
      parts.push(`<text x="${(headX + 16).toFixed(1)}" y="14" font-size="11.5" font-weight="600" fill="${esc(theme.text)}">${esc(shortName)}</text>`);
    } else {
      parts.push(`<text x="${cx}" y="14" font-size="11.5" font-weight="600" text-anchor="middle" fill="${esc(theme.text)}">${esc(shortName)}</text>`);
    }

    const rows = group.rows.slice(0, 2);
    const ringSpecs = rows.length === 1
      ? [{ r: 24, sw: 6.8 }]
      : [{ r: 26, sw: 6 }, { r: 17.5, sw: 5.5 }];

    rows.forEach((row, ri) => {
      const { r, sw } = ringSpecs[ri];
      const pct = hasUsed(row) ? Math.max(0, Math.min(100, row.used)) : 0;
      const circ = 2 * Math.PI * r;
      const dash = (circ * pct) / 100;
      parts.push(`<circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="${esc(theme.track)}" stroke-width="${sw}"/>`);
      if (pct > 0) {
        const cap = pct >= 99.5 ? 'butt' : 'round';
        parts.push(
          `<circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="${esc(row.color)}" stroke-width="${sw}" ` +
          `stroke-dasharray="${dash.toFixed(2)} ${circ.toFixed(2)}" stroke-linecap="${cap}" transform="rotate(-90 ${cx} ${cy})"/>`
        );
      }
    });

    // 중앙 퍼센트 (첫 번째 주요 창 기준)
    if (rows[0]) {
      parts.push(`<text x="${cx}" y="${cy + 4}" font-size="12" font-weight="700" text-anchor="middle" fill="${esc(theme.text)}">${pctText(rows[0])}</text>`);
    }

    // 하단 구간별 범례
    rows.forEach((row, ri) => {
      const ly = 98 + ri * 15;
      const shortWin = row.name === 'weekly' ? 'W' : row.name;
      const resetTxt = row.reset ? ` · ${row.reset}` : '';
      parts.push(`<circle cx="${ox + 10}" cy="${ly - 3.5}" r="3" fill="${esc(row.color)}"/>`);
      parts.push(
        `<text x="${ox + 17}" y="${ly}" font-size="10" fill="${esc(theme.muted)}">${esc(shortWin)} ` +
        `<tspan font-weight="600" fill="${esc(theme.text)}">${pctText(row)}</tspan>${esc(resetTxt)}</text>`
      );
    });
  });

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" font-family="-apple-system, 'Segoe UI', system-ui, sans-serif">${parts.join('')}</svg>`;
}

module.exports = { usageSvg, usageRingsSvg };
