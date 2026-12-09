'use strict';
// 템플릿 문자열의 {provider.구간.항목} 을 실제 값으로 바꾼다.
//   예) "Claude {claude.5h.used}% · 주 {claude.weekly.left}% 남음"
// 항목: pill(사용 둥근 막대), leftPill(남은 둥근 막대), ring(사용 도넛 링), leftRing(남은 도넛 링), used(사용 %), left(남은 %), reset(리셋까지 남은 시간), resetAt(리셋 시각), bar(사용 글자 막대), leftBar(남은 글자 막대)

const TOKEN = /\{([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)\.([A-Za-z]+)\}/g;
const MISSING = '–';

function fmtRel(ms) {
  if (ms <= 0) return '0m';
  const mins = Math.floor(ms / 60000);
  const d = Math.floor(mins / 1440);
  const h = Math.floor((mins % 1440) / 60);
  const m = mins % 60;
  if (d >= 1) return `${d}d ${h}h`;
  if (h >= 1) return `${h}h ${m}m`;
  return `${m}m`;
}

function fmtAgo(ms, lang = 'ko') {
  if (ms < 60000) return lang === 'en' ? 'just now' : '방금';
  return lang === 'en' ? `${fmtRel(ms)} ago` : `${fmtRel(ms)} 전`;
}

function fmtAt(ts, now) {
  const d = new Date(ts);
  const n = new Date(now);
  const hm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  const sameDay = d.getFullYear() === n.getFullYear() && d.getMonth() === n.getMonth() && d.getDate() === n.getDate();
  return sameDay ? hm : `${d.getMonth() + 1}/${d.getDate()} ${hm}`;
}

function fmtBar(used, cells = 5) {
  used = Number.isFinite(used) ? used : 0;
  const filled = Math.max(0, Math.min(cells, Math.round((used / 100) * cells)));
  return '▰'.repeat(filled) + '▱'.repeat(cells - filled);
}

function ringStep(pct) {
  const clamped = Math.max(0, Math.min(100, Math.round(pct)));
  if (clamped <= 0) return 0;
  if (clamped >= 100) return 100;
  return Math.max(5, Math.min(95, Math.round(clamped / 5) * 5));
}

function fmtRingChar(pct) {
  const glyphs = ['○', '◔', '◑', '◕', '●'];
  return glyphs[Math.max(0, Math.min(4, Math.round(Math.max(0, Math.min(100, pct)) / 25)))];
}

function clampUsed(v) {
  return Math.max(0, Math.min(100, v));
}

// 값이 있는 창인지. 리셋이 지나 새 값을 기다리는 창(stale)이나 숫자가 아닌 값은 "없음"으로 본다.
function hasValue(win) {
  return Boolean(win && !win.stale && typeof win.used === 'number' && Number.isFinite(win.used));
}

function fieldValue(win, field, now, opts) {
  const has = hasValue(win);
  const usedRaw = has ? clampUsed(win.used) : 0;
  if (field === 'pill' || field === 'leftPill' || field === 'ring' || field === 'leftRing') {
    const isLeft = field === 'leftPill' || field === 'leftRing';
    // 남은 한도 막대에서 빈 막대는 "0% 남음(소진)"으로 읽히므로, 값이 없으면 막대 대신 – 를 낸다.
    if (!has && (isLeft || !opts.icons)) return MISSING;
    const usedPct = Math.round(usedRaw);
    const pct = !has ? 0 : isLeft ? Math.max(0, 100 - usedPct) : usedPct;
    if (field === 'pill' || field === 'leftPill') {
      // 상태바에서는 아이콘 폰트의 둥근 막대, 그 밖(터미널)에서는 글자 막대.
      if (opts.icons) return `$(aiusage-pill-${pct})`;
      return fmtBar(isLeft ? 100 - usedRaw : usedRaw, 10);
    }
    if (opts.icons) return `$(aiusage-ring-${ringStep(pct)})`;
    return fmtRingChar(pct);
  }
  if (!has) return MISSING;
  const used = Math.round(usedRaw);
  switch (field) {
    case 'used':
      return String(used);
    case 'left':
      return String(Math.max(0, 100 - used));
    case 'bar':
      return fmtBar(usedRaw);
    case 'leftBar':
      return fmtBar(100 - usedRaw);
    case 'reset':
      return win.resetsAt ? fmtRel(win.resetsAt - now) : MISSING;
    case 'resetAt':
      return win.resetsAt ? fmtAt(win.resetsAt, now) : MISSING;
    default:
      return MISSING;
  }
}

// 템플릿에 쓰인 토큰 목록.
function tokensIn(template) {
  const out = [];
  for (const m of String(template).matchAll(TOKEN)) out.push({ provider: m[1], window: m[2], field: m[3] });
  return out;
}

// { text, maxUsed } — maxUsed 는 템플릿이 가리키는 창들 중 가장 높은 사용률(색 강조용), 값이 없으면 null.
// opts.icons: true 면 pill 을 VS Code 아이콘($(aiusage-pill-N))으로 낸다.
function render(template, providers, now = Date.now(), opts = {}) {
  let maxUsed = null;
  const text = String(template).replace(TOKEN, (_, provider, window, field) => {
    const p = providers && providers[provider];
    const win = p && p.windows && typeof p.windows === 'object' ? p.windows[window] : null;
    if (hasValue(win)) maxUsed = Math.max(maxUsed === null ? 0 : maxUsed, clampUsed(win.used));
    return fieldValue(win, field, now, opts);
  });
  return { text, maxUsed };
}

module.exports = { render, tokensIn, hasValue, clampUsed, fmtRel, fmtAgo, fmtAt, fmtBar, ringStep, MISSING };
