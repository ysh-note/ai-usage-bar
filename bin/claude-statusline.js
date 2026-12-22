#!/usr/bin/env node
'use strict';
// @ai-usage-bar-hook-version 3
// Claude Code 상태줄 스크립트.
// Claude Code 가 stdin 으로 넘겨 주는 JSON 에서 rate_limits 를 꺼내
// ~/.cache/ai-usage-bar/claude.json 에 저장하고(VS Code 확장이 읽는다), 한 줄 요약을 출력한다.
// 여러 Claude 세션이 동시에 불러도 값을 잃지 않도록 claude.lock 으로 읽기-합치기-쓰기를 묶는다.
// 출력 언어는 AI_USAGE_LANG / LANG 등의 로캘을 따른다(한국어가 아니면 영어).

const path = require('path');
const { updateClaudeCache, loadAll } = require(path.join(__dirname, '..', 'lib', 'providers'));
const { render } = require(path.join(__dirname, '..', 'lib', 'format'));
const { detectProcessLang, getStrings } = require(path.join(__dirname, '..', 'lib', 'i18n'));

const WARN_AT = 70;
const DANGER_AT = 90;

let input = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => (input += chunk));
process.stdin.on('end', () => {
  const now = Date.now();
  const S = getStrings(detectProcessLang());
  try {
    const data = JSON.parse(input || '{}');
    // 세션의 첫 응답 전에는 rate_limits 가 없다. 그때는 기존 파일을 건드리지 않는다.
    // AI_USAGE_BAR_NO_HOOK: 우리가 직접 띄운 claude 조회(fetchClaude) 안에서 불렸다. 되풀이되지 않게 쓰지 않는다.
    if (data && typeof data === 'object' && data.rate_limits && !process.env.AI_USAGE_BAR_NO_HOOK) updateClaudeCache(data.rate_limits, now);
  } catch (e) {
    // 입력이 이상하거나 저장에 실패해도 상태줄은 마지막으로 아는 값으로 그린다.
    if (process.env.AI_USAGE_DEBUG) process.stderr.write(`ai-usage-bar: ${(e && e.message) || e}\n`);
  }

  const { providers } = loadAll(now);
  if (!providers.claude) {
    process.stdout.write(`${S.statuslineWaiting}\n`);
    return;
  }
  const { text, maxUsed } = render(S.statuslineTemplate, providers, now);
  const color = maxUsed === null ? '\x1b[2m' : maxUsed >= DANGER_AT ? '\x1b[31m' : maxUsed >= WARN_AT ? '\x1b[33m' : '\x1b[2m';
  process.stdout.write(`${color}${text}\x1b[0m\n`);
});
