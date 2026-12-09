'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

// 실제 ~/.cache, ~/.claude, ~/.local/share 를 절대 건드리지 않도록 모듈을 불러오기 전에 격리한다.
const SANDBOX = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-usage-core-'));
process.env.AI_USAGE_HOME = path.join(SANDBOX, 'home');
process.env.AI_USAGE_CACHE_DIR = path.join(SANDBOX, 'cache');
process.env.AI_USAGE_DATA_DIR = path.join(SANDBOX, 'data');
process.on('exit', () => fs.rmSync(SANDBOX, { recursive: true, force: true }));
const { render, tokensIn, fmtRel, fmtAgo, ringStep } = require('../lib/format');
const { parseCodex, parseAgy, mergeClaude, windowName } = require('../lib/providers');
const {
  BUILTIN_PROFILES,
  normalizeItems,
  serializeItems,
  slugifyProfileId,
  listProfiles,
  resolveActiveProfile,
} = require('../lib/profiles');
const { getClaudeHookStatus, installClaudeHook } = require('../lib/claude-setup');
const { detectLang, getStrings } = require('../lib/i18n');
const { buildPanelHtml } = require('../lib/panel');

const NOW = Date.UTC(2026, 11, 8, 0, 0, 0);
const H = 3600000;

test('템플릿 토큰이 값으로 바뀐다', () => {
  const providers = { claude: { windows: { '5h': { used: 12.4, resetsAt: NOW + 2 * H + 13 * 60000 }, weekly: { used: 71, resetsAt: NOW + 76 * H } } } };
  const r = render('C {claude.5h.used}% {claude.5h.left}% {claude.5h.reset} | {claude.weekly.used}% {claude.weekly.reset} {claude.weekly.bar}', providers, NOW);
  assert.strictEqual(r.text, 'C 12% 88% 2h 13m | 71% 3d 4h ▰▰▰▰▱');
  assert.strictEqual(r.maxUsed, 71);
});

test('없는 provider·구간은 – 로 나오고 maxUsed 는 null', () => {
  const r = render('{codex.5h.used}% {gemini.weekly.reset}', {}, NOW);
  assert.strictEqual(r.text, '–% –');
  assert.strictEqual(r.maxUsed, null);
});

test('tokensIn 은 쓰인 provider 를 뽑는다', () => {
  assert.deepStrictEqual(tokensIn('a {codex.5h.used} b {agy3p.weekly.left}').map((t) => t.provider), ['codex', 'agy3p']);
});

test('fmtRel', () => {
  assert.strictEqual(fmtRel(45 * 60000), '45m');
  assert.strictEqual(fmtRel(-5), '0m');
});

test('windowName', () => {
  assert.strictEqual(windowName(300), '5h');
  assert.strictEqual(windowName(10080), 'weekly');
  assert.strictEqual(windowName(180), '3h');
});

test('Codex 응답 파싱', () => {
  const out = parseCodex({
    rateLimits: {
      primary: { usedPercent: 4, windowDurationMins: 300, resetsAt: 1796680274 },
      secondary: { usedPercent: 12, windowDurationMins: 10080, resetsAt: 1796969390 },
      planType: 'team',
    },
  });
  assert.deepStrictEqual(out.codex.windows, {
    '5h': { used: 4, resetsAt: 1796680274000 },
    weekly: { used: 12, resetsAt: 1796969390000 },
  });
});

test('agy 응답 파싱: 묶음 분리, 1970년 리셋은 null', () => {
  const out = parseAgy({
    status: 'SUCCESS',
    command: {
      data: {
        groups: [
          { name: 'Gemini Models', buckets: [{ id: 'gemini-weekly', window: 'weekly', remaining_fraction: 0.75, reset_time: '2026-12-13T00:00:56Z' }] },
          { name: 'Claude and GPT models', buckets: [{ id: '3p-5h', window: '5h', remaining_fraction: 1, reset_time: '1970-01-01T00:00:00Z' }] },
        ],
      },
    },
  });
  assert.strictEqual(out.gemini.windows.weekly.used, 25);
  assert.strictEqual(out.gemini.windows.weekly.resetsAt, Date.parse('2026-12-13T00:00:56Z'));
  assert.deepStrictEqual(out.agy3p.windows['5h'], { used: 0, resetsAt: null });
  assert.throws(() => parseAgy({ status: 'ERROR', response: 'not logged in' }), /not logged in/);
});

test('Claude 병합: 같은 창이면 큰 값, 새 창이면 새 값, 변화 없으면 null', () => {
  const reset = (NOW + 2 * H) / 1000;
  const first = mergeClaude(null, { five_hour: { used_percentage: 30, resets_at: reset } }, NOW);
  assert.strictEqual(first.providers.claude.windows['5h'].used, 30);

  // 오래 쉬던 세션이 옛 값(20%)을 다시 써도 30% 가 유지된다.
  assert.strictEqual(mergeClaude(first, { five_hour: { used_percentage: 20, resets_at: reset } }, NOW), null);

  // 리셋 시각이 더 늦은 새 창이면 값이 작아도 교체한다.
  const rolled = mergeClaude(first, { five_hour: { used_percentage: 2, resets_at: reset + 5 * 3600 } }, NOW);
  assert.strictEqual(rolled.providers.claude.windows['5h'].used, 2);

  // 한쪽 창만 와도 다른 창은 남는다.
  const both = mergeClaude(first, { seven_day: { used_percentage: 50, resets_at: reset + 86400 } }, NOW);
  assert.deepStrictEqual(Object.keys(both.providers.claude.windows).sort(), ['5h', 'weekly']);
});

test('pill / leftPill / leftBar: 사용량 막대와 남은 한도 막대가 반대로 동작한다', () => {
  const providers = { codex: { windows: { '5h': { used: 46.6, resetsAt: null } } } };
  assert.strictEqual(render('{codex.5h.pill} {codex.weekly.pill}', providers, NOW, { icons: true }).text, '$(aiusage-pill-47) $(aiusage-pill-0)');
  // 값이 없는 "남은" 막대는 빈 막대(=소진) 대신 – 로 표시한다.
  assert.strictEqual(render('{codex.5h.leftPill} {codex.weekly.leftPill}', providers, NOW, { icons: true }).text, '$(aiusage-pill-53) –');
  assert.strictEqual(render('{codex.5h.pill}', providers, NOW).text, '▰▰▰▰▰▱▱▱▱▱');
  assert.strictEqual(render('{codex.5h.leftPill}', providers, NOW).text, '▰▰▰▰▰▱▱▱▱▱');
  assert.strictEqual(render('{codex.5h.bar} / {codex.5h.leftBar}', { codex: { windows: { '5h': { used: 4, resetsAt: null } } } }, NOW).text, '▱▱▱▱▱ / ▰▰▰▰▰');
});

test('ring / leftRing: 5% 스텝 도넛 링 아이콘과 터미널 원형 기호로 렌더된다', () => {
  assert.strictEqual(ringStep(0), 0);
  assert.strictEqual(ringStep(2), 5);
  assert.strictEqual(ringStep(52), 50);
  assert.strictEqual(ringStep(98), 95);
  assert.strictEqual(ringStep(100), 100);
  const providers = { claude: { windows: { weekly: { used: 48, resetsAt: null } } } };
  assert.strictEqual(
    render('{claude.weekly.ring} / {claude.weekly.leftRing}', providers, NOW, { icons: true }).text,
    '$(aiusage-ring-50) / $(aiusage-ring-50)'
  );
  assert.strictEqual(
    render('{claude.weekly.ring} / {claude.weekly.leftRing}', { claude: { windows: { weekly: { used: 4, resetsAt: null } } } }, NOW, { icons: true }).text,
    '$(aiusage-ring-5) / $(aiusage-ring-95)'
  );
  assert.strictEqual(render('{claude.weekly.leftRing}', providers, NOW).text, '◑');
});

test('툴팁 SVG (bars / rings): 값이 들어가고 에이전트 아이콘과 특수문자 이스케이프가 동작한다', () => {
  const { usageSvg, usageRingsSvg } = require('../lib/svg');
  const svg = usageSvg(
    [{ id: 'claude', label: 'A<b>', rows: [{ name: '5h', used: 47, reset: '2h 뒤', color: '#4f9cf9' }, { name: 'weekly', used: 0, reset: '', color: '"x' }] }],
    { text: '#ccc', muted: '#888', track: '#444' }
  );
  assert.match(svg, /^<svg /);
  assert.match(svg, />47%</);
  assert.match(svg, /A&lt;b&gt;/);
  assert.ok(!svg.includes('"x'));
  assert.match(svg, /id="c0-0"/);
  assert.match(svg, /<path d="M11 2/);

  const ringsSvg = usageRingsSvg(
    [{ id: 'codex', label: 'GPT', rows: [{ name: '5h', used: 92, reset: 'in 4h', color: '#4f9cf9' }, { name: 'weekly', used: 72, reset: 'in 4d', color: '#d98e1f' }] }],
    { text: '#ccc', muted: '#888', track: '#444' }
  );
  assert.match(ringsSvg, /^<svg /);
  assert.match(ringsSvg, /stroke-dasharray=/);
  assert.match(ringsSvg, />92%</);
  assert.match(ringsSvg, />72%</);
});

test('fmtAgo: 1분 미만은 방금, 이상은 N분 전', () => {
  assert.strictEqual(fmtAgo(0), '방금');
  assert.strictEqual(fmtAgo(59000), '방금');
  assert.strictEqual(fmtAgo(120000), '2m 전');
});

test('profiles: 내장 + 사용자 프로필 목록, 정규화, 활성 프로필 매칭', () => {
  const custom = {
    'my-work': { name: '업무용', items: [{ text: 'C {claude.5h.used}%', color: '#4f9cf9' }, 'G {codex.5h.used}%'] },
    default: { name: '덮어쓰기 불가', items: ['X'] },
    empty: { name: '빈 프로필', items: [] },
  };
  const list = listProfiles(custom);
  assert.strictEqual(list.length, BUILTIN_PROFILES.length + 1);
  assert.strictEqual(list[list.length - 1].id, 'my-work');
  assert.deepStrictEqual(serializeItems(normalizeItems(custom['my-work'].items)), custom['my-work'].items);

  const matched = resolveActiveProfile('my-work', custom['my-work'].items, custom);
  assert.strictEqual(matched.profile.id, 'my-work');
  assert.strictEqual(matched.matched, true);

  const modified = resolveActiveProfile('my-work', ['changed'], custom);
  assert.strictEqual(modified.profile.id, 'my-work');
  assert.strictEqual(modified.matched, false);

  const autoMatched = resolveActiveProfile('', BUILTIN_PROFILES[1].items, custom);
  assert.strictEqual(autoMatched.profile.id, BUILTIN_PROFILES[1].id);
  assert.strictEqual(autoMatched.matched, true);

  assert.strictEqual(slugifyProfileId('default'), 'custom-default');
  assert.strictEqual(slugifyProfileId('My Work!', new Set(['my-work'])), 'my-work-2');
});

test('panel HTML: 인라인 스타일 허용 CSP, 엄격한 스크립트 nonce, 유효한 스크립트 문법', () => {
  const html = buildPanelHtml({ cspSource: 'vscode-webview://test' }, 'abc123');
  assert.match(html, /style-src vscode-webview:\/\/test 'unsafe-inline'/);
  assert.match(html, /script-src 'nonce-abc123'/);
  const scriptMatch = html.match(/<script nonce="abc123">([\s\S]*?)<\/script>/);
  assert.ok(scriptMatch, '웹뷰 스크립트가 있어야 한다');
  // 문법 오류 검사
  assert.doesNotThrow(() => new Function(scriptMatch[1]));
});

test('내장 프로필에 쓰인 모든 $(아이콘) 이 package.json 에 등록되어 있다', () => {
  const pkg = require('../package.json');
  for (const profile of BUILTIN_PROFILES) {
    for (const item of profile.items) {
      for (const m of item.text.matchAll(/\$\(([a-z0-9-]+)\)/g)) {
        assert.ok(pkg.contributes.icons[m[1]], `미등록 아이콘: ${m[1]} (프로필 ${profile.id})`);
      }
    }
  }
});

test('claude-setup: 신규 설치, 기존 statusLine 보호·백업 후 교체, 잘못된 JSON 방어', () => {
  const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-usage-home-'));
  const hookDir = path.join(tmpHome, 'hook');
  const hookScript = path.join(hookDir, 'bin', 'claude-statusline.js');
  const settingsFile = path.join(tmpHome, '.claude', 'settings.json');
  const backupFile = path.join(tmpHome, '.claude', 'settings.json.ai-usage-bar.bak');
  const opts = { home: tmpHome, hookDir, hookScript, settingsFile, backupFile, nodeBin: process.execPath };
  const extRoot = path.join(__dirname, '..');

  try {
    // 1. 미설정 상태
    assert.strictEqual(getClaudeHookStatus(opts).status, 'not_configured');

    // 2. 자동 설치 성공
    const r1 = installClaudeHook(extRoot, opts);
    assert.strictEqual(r1.ok, true);
    assert.ok(fs.existsSync(hookScript));
    assert.ok(fs.existsSync(path.join(hookDir, 'lib', 'providers.js')));
    assert.strictEqual(getClaudeHookStatus(opts).status, 'connected');

    // 3. 다른 커스텀 statusLine 이 있을 때 기본은 덮어쓰지 않음
    fs.writeFileSync(settingsFile, JSON.stringify({ theme: 'dark', statusLine: { type: 'command', command: 'echo custom' } }));
    assert.strictEqual(getClaudeHookStatus(opts).status, 'other');
    const r2 = installClaudeHook(extRoot, opts);
    assert.strictEqual(r2.ok, false);
    assert.strictEqual(r2.reason, 'has_other');

    // 4. overwrite: true 면 백업 후 교체하고 기존 키(theme)는 유지
    const r3 = installClaudeHook(extRoot, { ...opts, overwrite: true });
    assert.strictEqual(r3.ok, true);
    assert.strictEqual(r3.backedUp, backupFile);
    assert.ok(fs.existsSync(backupFile));
    const saved = JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
    assert.strictEqual(saved.theme, 'dark');
    assert.strictEqual(getClaudeHookStatus(opts).status, 'connected');

    // 5. 깨진 JSON 방어
    fs.writeFileSync(settingsFile, '{ broken json');
    assert.strictEqual(getClaudeHookStatus(opts).status, 'invalid_json');
    const r4 = installClaudeHook(extRoot, opts);
    assert.strictEqual(r4.ok, false);
    assert.strictEqual(r4.reason, 'invalid_json');
  } finally {
    fs.rmSync(tmpHome, { recursive: true, force: true });
  }
});

test('i18n & NLS: 영어/한국어 키가 완벽히 일치하고 package.json %키% 가 모두 정의됨', () => {
  assert.strictEqual(detectLang('en-US'), 'en');
  assert.strictEqual(detectLang('ko'), 'ko');
  assert.strictEqual(detectLang('ko-KR'), 'ko');

  const en = getStrings('en');
  const ko = getStrings('ko');
  assert.deepStrictEqual(Object.keys(en).sort(), Object.keys(ko).sort());
  assert.deepStrictEqual(Object.keys(en.panel).sort(), Object.keys(ko.panel).sort());
  assert.strictEqual(fmtAgo(1000, 'en'), 'just now');
  assert.strictEqual(fmtAgo(120000, 'en'), '2m ago');

  const nlsEn = require('../package.nls.json');
  const nlsKo = require('../package.nls.ko.json');
  assert.deepStrictEqual(Object.keys(nlsEn).sort(), Object.keys(nlsKo).sort());

  const pkgText = fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8');
  for (const m of pkgText.matchAll(/"%([a-zA-Z0-9._-]+)%"/g)) {
    assert.ok(nlsEn[m[1]], `package.nls.json 에 누락된 키: ${m[1]}`);
    assert.ok(nlsKo[m[1]], `package.nls.ko.json 에 누락된 키: ${m[1]}`);
  }
});

test('fmtAt: 같은 날은 HH:MM, 다른 날은 M/D HH:MM (로컬 시간, 두 자리 채움)', () => {
  const { fmtAt } = require('../lib/format');
  const now = new Date(2026, 11, 9, 8, 30).getTime();
  assert.strictEqual(fmtAt(new Date(2026, 11, 9, 7, 5).getTime(), now), '07:05');
  assert.strictEqual(fmtAt(new Date(2026, 11, 9, 23, 59).getTime(), now), '23:59');
  assert.strictEqual(fmtAt(new Date(2026, 11, 10, 0, 0).getTime(), now), '12/10 00:00');
  assert.strictEqual(fmtAt(new Date(2027, 0, 2, 9, 7).getTime(), now), '1/2 09:07');
  // 같은 월·일이라도 해가 다르면 날짜를 붙인다.
  assert.strictEqual(fmtAt(new Date(2027, 11, 9, 8, 0).getTime(), now), '12/9 08:00');
});
