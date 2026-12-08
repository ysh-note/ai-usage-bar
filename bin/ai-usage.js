#!/usr/bin/env node
'use strict';
// 터미널에서 현재 값을 확인하는 도구. 확장과 같은 코드·같은 캐시를 쓴다.
//   node bin/ai-usage.js                지금 조회해서 표로 출력
//   node bin/ai-usage.js --cached       조회 없이 캐시만 출력
//   node bin/ai-usage.js -t "템플릿"    템플릿이 어떻게 보일지 미리 보기

const path = require('path');
const { SOURCES, refreshSource, loadAll } = require(path.join(__dirname, '..', 'lib', 'providers'));
const { render, fmtRel, fmtAgo, fmtAt } = require(path.join(__dirname, '..', 'lib', 'format'));

async function main() {
  const args = process.argv.slice(2);
  const tIndex = args.indexOf('-t');
  if (!args.includes('--cached')) {
    await Promise.all(SOURCES.map((s) => refreshSource(s, { force: true })));
  }
  const now = Date.now();
  const state = loadAll(now);

  if (tIndex >= 0) {
    console.log(render(args[tIndex + 1] || '', state.providers, now).text);
    return;
  }
  for (const [id, p] of Object.entries(state.providers)) {
    for (const [name, w] of Object.entries(p.windows)) {
      const reset = w.resetsAt ? `${fmtRel(w.resetsAt - now)} 뒤 (${fmtAt(w.resetsAt, now)})` : '–';
      console.log(`${id.padEnd(8)} ${name.padEnd(7)} 사용 ${String(Math.round(w.used)).padStart(3)}%   리셋 ${reset}`);
    }
  }
  for (const s of SOURCES) {
    const { fetchedAt, error } = state.sources[s];
    console.log(`[${s}] ${fetchedAt ? `${fmtAgo(now - fetchedAt)} 갱신` : '기록 없음'}${error ? ` · 오류: ${error}` : ''}`);
  }
}

main();
