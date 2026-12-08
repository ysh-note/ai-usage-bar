#!/usr/bin/env node
'use strict';
// Claude Code 상태줄 스크립트.
// Claude Code 가 stdin 으로 넘겨 주는 JSON 에서 rate_limits 를 꺼내
// ~/.cache/ai-usage-bar/claude.json 에 저장하고(VS Code 확장이 읽는다), 한 줄 요약을 출력한다.
// 출력 형식을 바꾸고 싶으면 아래 TEMPLATE 을 고치면 된다. 토큰은 확장 설정과 같다.

const path = require('path');
const { cacheFile, readJson, writeJsonAtomic, mergeClaude, loadAll } = require(path.join(__dirname, '..', 'lib', 'providers'));
const { render } = require(path.join(__dirname, '..', 'lib', 'format'));

const TEMPLATE = '5h {claude.5h.used}% ({claude.5h.reset}) · 주간 {claude.weekly.used}% ({claude.weekly.reset})';
const WARN_AT = 70;
const DANGER_AT = 90;

let input = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => (input += chunk));
process.stdin.on('end', () => {
  const now = Date.now();
  try {
    const data = JSON.parse(input || '{}');
    // 세션의 첫 응답 전에는 rate_limits 가 없다. 그때는 기존 파일을 건드리지 않는다.
    if (data.rate_limits) {
      const file = cacheFile('claude');
      const next = mergeClaude(readJson(file), data.rate_limits, now);
      if (next) writeJsonAtomic(file, next);
    }
  } catch {
    // 입력이 이상해도 상태줄은 마지막으로 아는 값으로 그린다.
  }

  const { providers } = loadAll(now);
  if (!providers.claude) {
    process.stdout.write('사용량: 첫 응답 뒤에 표시됩니다\n');
    return;
  }
  const { text, maxUsed } = render(TEMPLATE, providers, now);
  const color = maxUsed >= DANGER_AT ? '\x1b[31m' : maxUsed >= WARN_AT ? '\x1b[33m' : '\x1b[2m';
  process.stdout.write(`${color}${text}\x1b[0m\n`);
});
