#!/usr/bin/env node
'use strict';
// 터미널에서 현재 값을 확인하는 도구. 확장과 같은 코드·같은 캐시를 쓴다.
//   node bin/ai-usage.js                지금 조회해서 표로 출력
//   node bin/ai-usage.js --source codex 그 도구만 바로 조회(codex | agy | claude, 여러 번 또는 쉼표로 여러 개)
//   node bin/ai-usage.js --auto         조회 주기가 지난 도구만 조회(--source 와 함께 쓸 수 있음)
//   node bin/ai-usage.js --cached       조회 없이 캐시만 출력
//   node bin/ai-usage.js -t "템플릿"    템플릿이 어떻게 보일지 미리 보기
// 출력 언어는 AI_USAGE_LANG / LANG 등의 로캘을 따른다(한국어가 아니면 영어).
//
// Claude 는 데스크톱 앱이 이 명령을 1분마다 부르는 것을 고려해, --source claude 로 직접 고르지 않으면
// 5분 간격과 429·구버전 CLI 대기를 지킨다. AI_USAGE_CLAUDE_CLI_POLL=0 이면(확장의 aiUsage.claudeCliPoll 에 해당)
// 직접 고르지 않는 한 claude CLI 를 부르지 않는다.

const path = require('path');
const { SOURCES, refreshSource, loadAll } = require(path.join(__dirname, '..', 'lib', 'providers'));
const { render, fmtRel, fmtAgo, fmtAt } = require(path.join(__dirname, '..', 'lib', 'format'));

// 데스크톱 앱 helper 처럼 lib/i18n.js 없이 복사된 환경에서도 동작하도록 영어 최소 문구로 대체한다.
let i18n;
try {
  i18n = require(path.join(__dirname, '..', 'lib', 'i18n'));
} catch {
  const EN = { colUsed: 'Used', colReset: 'Reset', inRel: 'in {rel}', updated: 'Updated', noRecord: 'no data', notInstalledShort: 'not installed', staleNote: 'waiting for a fresh reading', errors: {} };
  const fill = (t, v) => String(t).replace(/\{(\w+)\}/g, (_, k) => (v[k] !== undefined ? String(v[k]) : ''));
  i18n = {
    detectProcessLang: () => 'en',
    getStrings: () => EN,
    fmt: fill,
    errorText: (_s, code, detail) => [code, detail].filter(Boolean).join(': '),
  };
}
const { detectProcessLang, getStrings, fmt, errorText } = i18n;

// --source a --source b / --source a,b / --source=a → ['a', 'b']. 없으면 null, 모르는 이름이면 오류.
function parseSources(args) {
  const names = [];
  args.forEach((arg, i) => {
    if (arg === '--source') names.push(...String(args[i + 1] || '').split(','));
    else if (arg.startsWith('--source=')) names.push(...arg.slice('--source='.length).split(','));
  });
  if (!args.some((a) => a === '--source' || a.startsWith('--source='))) return null;
  const bad = names.filter((n) => !SOURCES.includes(n));
  if (bad.length) throw new Error(`--source must be one of: ${SOURCES.join(', ')}`);
  return SOURCES.filter((s) => names.includes(s));
}

async function main() {
  const args = process.argv.slice(2);
  const lang = detectProcessLang();
  const S = getStrings(lang);
  const tIndex = args.indexOf('-t');
  const picked = parseSources(args);
  if (!args.includes('--cached')) {
    const sources = picked || SOURCES;
    const auto = args.includes('--auto');
    const claudeCliPoll = !/^(0|false|off|no)$/i.test(process.env.AI_USAGE_CLAUDE_CLI_POLL || '');
    const results = await Promise.allSettled(
      sources.map((s) => refreshSource(s, { force: !auto && (s !== 'claude' || picked !== null), claudeCliPoll }))
    );
    results.forEach((r, i) => {
      if (r.status !== 'rejected') return;
      console.error(`[${sources[i]}] ${(r.reason && r.reason.message) || r.reason}`);
      process.exitCode = 1; // 표는 그대로 출력하되 호출한 쪽(데스크톱 앱)이 실패를 알 수 있게 한다
    });
  }
  const now = Date.now();
  const state = loadAll(now);

  if (tIndex >= 0) {
    console.log(render(args[tIndex + 1] || '', state.providers, now).text);
    return;
  }
  for (const [id, p] of Object.entries(state.providers)) {
    for (const [name, w] of Object.entries(p.windows)) {
      const used = w.stale ? `${S.colUsed}  –  (${S.staleNote})` : `${S.colUsed} ${String(Math.round(w.used)).padStart(3)}%`;
      const reset = w.resetsAt && !w.stale ? `${fmt(S.inRel, { rel: fmtRel(w.resetsAt - now) })} (${fmtAt(w.resetsAt, now)})` : '–';
      console.log(`${id.padEnd(8)} ${name.padEnd(7)} ${used}   ${S.colReset} ${reset}`);
    }
  }
  for (const s of SOURCES) {
    const src = state.sources[s];
    const when = src.fetchedAt ? fmtAgo(now - src.fetchedAt, lang) : src.notInstalled ? S.notInstalledShort : S.noRecord;
    const err = src.error || src.errorCode ? ` · ${errorText(S, src.errorCode, src.error)}` : '';
    console.log(`[${s}] ${S.updated}: ${when}${err}`);
  }
}

main().catch((e) => {
  console.error((e && e.message) || e);
  process.exitCode = 1;
});
