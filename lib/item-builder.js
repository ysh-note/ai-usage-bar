'use strict';
// 하단바 항목 템플릿 ⇄ "간편 편집" 필드(도구·구간·아이콘·글자·막대·%·리셋) 변환.
// 웹뷰 패널은 이 함수들의 소스(fn.toString())를 그대로 스크립트에 넣어 쓰므로,
// 각 함수는 바깥 변수에 의존하지 않고 혼자서 동작해야 한다.

function parseItemBuilder(text) {
  const TOKEN_RE = /\{([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)\.([A-Za-z]+)\}/g;
  const src = String(text || '');
  const tokens = [];
  let m;
  let firstTokenIdx = -1;
  let lastTokenEnd = 0;
  while ((m = TOKEN_RE.exec(src)) !== null) {
    if (firstTokenIdx < 0) firstTokenIdx = m.index;
    lastTokenEnd = m.index + m[0].length;
    tokens.push({ provider: m[1], window: m[2], field: m[3], index: m.index, end: lastTokenEnd });
  }
  if (!tokens.length) return null;
  const prov = tokens[0].provider;
  const win = tokens[0].window;
  if (['claude', 'codex', 'gemini', 'agy3p'].indexOf(prov) < 0) return null;
  if (['5h', 'weekly', 'daily'].indexOf(win) < 0) return null;
  if (tokens.some((tk) => tk.provider !== prov || tk.window !== win)) return null;

  let bar = 'none';
  let pct = 'none';
  let reset = 'none';
  for (const tk of tokens) {
    if (['leftPill', 'pill', 'leftRing', 'ring', 'leftBar', 'bar'].indexOf(tk.field) >= 0) {
      if (bar !== 'none' || pct !== 'none' || reset !== 'none') return null;
      bar = tk.field;
    } else if (tk.field === 'left' || tk.field === 'used') {
      if (pct !== 'none' || reset !== 'none') return null;
      pct = tk.field;
    } else if (tk.field === 'resetAt' || tk.field === 'reset') {
      if (reset !== 'none') return null;
      reset = tk.field;
    } else {
      return null;
    }
  }

  const prefixRaw = src.slice(0, firstTokenIdx);
  const iconTag = '$(aiusage-' + prov + ')';
  // 접두어에는 이 도구의 아이콘과 글자만 올 수 있다(다른 아이콘이 있으면 간편 편집으로 표현할 수 없다).
  const otherIcons = prefixRaw.replace(iconTag, '').match(/\$\([^)]*\)/g);
  if (otherIcons) return null;
  const hasIcon = prefixRaw.indexOf(iconTag) >= 0;
  const label = prefixRaw.replace(iconTag, '').trim();
  const result = { provider: prov, window: win, icon: hasIcon, label, bar, pct, reset };

  // 다시 만들었을 때 원문과 같아야만 간편 편집으로 열 수 있다(공백·괄호 등 손으로 쓴 꾸밈을 잃지 않게).
  if (buildItemTextInner(result) !== src) return null;
  return result;

  function buildItemTextInner(b) {
    const parts = [];
    const prefix = [b.icon ? '$(aiusage-' + b.provider + ')' : '', String(b.label || '').trim()].filter(Boolean).join(' ');
    if (prefix) parts.push(prefix);
    if (b.bar && b.bar !== 'none') parts.push('{' + b.provider + '.' + b.window + '.' + b.bar + '}');
    let tail = '';
    if (b.pct && b.pct !== 'none') tail += '{' + b.provider + '.' + b.window + '.' + b.pct + '}%';
    if (b.reset && b.reset !== 'none') tail += '({' + b.provider + '.' + b.window + '.' + b.reset + '})';
    if (tail) parts.push(tail);
    return parts.join(' ');
  }
}

function buildItemText(b) {
  const parts = [];
  const prefix = [b.icon ? '$(aiusage-' + b.provider + ')' : '', String(b.label || '').trim()].filter(Boolean).join(' ');
  if (prefix) parts.push(prefix);
  if (b.bar && b.bar !== 'none') parts.push('{' + b.provider + '.' + b.window + '.' + b.bar + '}');
  let tail = '';
  if (b.pct && b.pct !== 'none') tail += '{' + b.provider + '.' + b.window + '.' + b.pct + '}%';
  if (b.reset && b.reset !== 'none') tail += '({' + b.provider + '.' + b.window + '.' + b.reset + '})';
  if (tail) parts.push(tail);
  return parts.join(' ');
}

// 웹뷰 스크립트에 넣을 소스.
function builderScriptSource() {
  return parseItemBuilder.toString() + '\n' + buildItemText.toString() + '\n';
}

module.exports = { parseItemBuilder, buildItemText, builderScriptSource };
