'use strict';
// 보안·동시성·플랫폼 관련 동작 테스트. 모든 파일 작업은 임시 폴더 안에서만 한다.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const SANDBOX = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-usage-hard-'));
process.env.AI_USAGE_HOME = path.join(SANDBOX, 'home');
process.env.AI_USAGE_CACHE_DIR = path.join(SANDBOX, 'cache');
process.env.AI_USAGE_DATA_DIR = path.join(SANDBOX, 'data');
fs.mkdirSync(process.env.AI_USAGE_HOME, { recursive: true });
process.on('exit', () => fs.rmSync(SANDBOX, { recursive: true, force: true }));

const providers = require('../lib/providers');
const {
  cacheFile,
  lockFile,
  readJson,
  writeJsonAtomic,
  renameWithRetry,
  tryAcquireLock,
  mergeClaude,
  loadAll,
  refreshSource,
  validateExecutablePath,
  escapeCmdArgument,
  spawnSpec,
  ERROR_CODES,
} = providers;
const { render } = require('../lib/format');
const setup = require('../lib/claude-setup');
const { parseItemBuilder, buildItemText } = require('../lib/item-builder');
const { getStrings, errorText, detectProcessLang } = require('../lib/i18n');
const profiles = require('../lib/profiles');
const pkg = require('../package.json');
const { makeFakeCli } = require('./helpers/fake-cli');

const NOW = Date.UTC(2026, 11, 8, 0, 0, 0);
const H = 3600000;
const IS_WIN = process.platform === 'win32';
const ROOT = path.join(__dirname, '..');

function freshDir(name) {
  const dir = path.join(SANDBOX, name);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function resetCache() {
  fs.rmSync(process.env.AI_USAGE_CACHE_DIR, { recursive: true, force: true });
  fs.mkdirSync(process.env.AI_USAGE_CACHE_DIR, { recursive: true });
}

// ---------- package.json ----------

test('package.json: 실행 파일 경로는 machine 범위이고 신뢰하지 않는 워크스페이스에서 제한된다', () => {
  const props = pkg.contributes.configuration.properties;
  assert.strictEqual(props['aiUsage.codexPath'].scope, 'machine');
  assert.strictEqual(props['aiUsage.agyPath'].scope, 'machine');
  assert.strictEqual(props['aiUsage.claudePath'].scope, 'machine');
  assert.strictEqual(props['aiUsage.claudeCliPoll'].default, true);
  assert.strictEqual(props['aiUsage.claudeRefreshSeconds'].default, 300);
  assert.strictEqual(props['aiUsage.claudeRefreshSeconds'].minimum, 120);
  const untrusted = pkg.capabilities.untrustedWorkspaces;
  assert.strictEqual(untrusted.supported, 'limited');
  assert.deepStrictEqual([...untrusted.restrictedConfigurations].sort(), ['aiUsage.agyPath', 'aiUsage.claudeCliPoll', 'aiUsage.claudePath', 'aiUsage.claudeRefreshSeconds', 'aiUsage.codexPath']);
});

// ---------- 캐시 경로·원자적 쓰기·잠금 ----------

test('환경 변수로 캐시 폴더가 격리된다', () => {
  assert.strictEqual(path.dirname(cacheFile('codex')), process.env.AI_USAGE_CACHE_DIR);
  assert.ok(lockFile('claude').endsWith('claude.lock'));
});

test('writeJsonAtomic: 임시 파일을 남기지 않고, 권한을 지정할 수 있고, 실패 시 정리 후 오류를 던진다', () => {
  const dir = freshDir('atomic');
  const file = path.join(dir, 'x.json');
  writeJsonAtomic(file, { a: 1 });
  writeJsonAtomic(file, { a: 2 }, { mode: 0o600 });
  assert.deepStrictEqual(readJson(file), { a: 2 });
  assert.deepStrictEqual(fs.readdirSync(dir), ['x.json']);
  if (!IS_WIN) assert.strictEqual(fs.statSync(file).mode & 0o777, 0o600);

  // 대상이 폴더라 rename 이 실패 → 오류를 던지고 임시 파일은 지운다.
  const asDir = path.join(dir, 'sub');
  fs.mkdirSync(path.join(asDir, 'inner'), { recursive: true });
  assert.throws(() => writeJsonAtomic(asDir, { b: 1 }));
  assert.deepStrictEqual(fs.readdirSync(dir).sort(), ['sub', 'x.json']);
});

test('writeJsonAtomic: 문자열은 그대로 쓰고, indent·없는 상위 폴더를 처리하며, 연속 쓰기는 항상 완전한 JSON 이다', () => {
  const dir = freshDir('atomic2');
  const nested = path.join(dir, 'a', 'b', 'c.json');
  writeJsonAtomic(nested, '{"raw":true}');
  assert.strictEqual(fs.readFileSync(nested, 'utf8'), '{"raw":true}');
  writeJsonAtomic(nested, { x: [1] }, { indent: 0 });
  assert.strictEqual(fs.readFileSync(nested, 'utf8'), '{"x":[1]}');
  writeJsonAtomic(nested, { x: 1 });
  assert.strictEqual(fs.readFileSync(nested, 'utf8'), '{\n "x": 1\n}');
  for (let i = 0; i < 50; i++) {
    writeJsonAtomic(nested, { i, pad: 'x'.repeat(i * 100) });
    assert.strictEqual(readJson(nested).i, i);
  }
  assert.deepStrictEqual(fs.readdirSync(path.dirname(nested)), ['c.json'], '임시 파일이 남으면 안 된다');
});

test('renameWithRetry: Windows 의 일시적 EBUSY/EPERM 은 몇 번 다시 시도한다', () => {
  const dir = freshDir('rename');
  const a = path.join(dir, 'a');
  const b = path.join(dir, 'b');
  fs.writeFileSync(a, '1');
  const real = fs.renameSync;
  let calls = 0;
  fs.renameSync = (...args) => {
    calls++;
    if (calls <= 2) throw Object.assign(new Error('busy'), { code: calls === 1 ? 'EBUSY' : 'EPERM' });
    return real(...args);
  };
  try {
    renameWithRetry(a, b, 'win32');
  } finally {
    fs.renameSync = real;
  }
  assert.strictEqual(calls, 3);
  assert.strictEqual(fs.readFileSync(b, 'utf8'), '1');

  // POSIX 에서는 다시 시도하지 않는다.
  fs.writeFileSync(a, '2');
  calls = 0;
  fs.renameSync = () => {
    calls++;
    throw Object.assign(new Error('busy'), { code: 'EBUSY' });
  };
  try {
    assert.throws(() => renameWithRetry(a, b, 'linux'), /busy/);
  } finally {
    fs.renameSync = real;
  }
  assert.strictEqual(calls, 1);
});

test('잠금: 하나만 잡을 수 있고, 풀면 다시 잡히고, 오래된 잠금은 회수된다', () => {
  const dir = freshDir('lock');
  const file = path.join(dir, 'x.lock');
  const r1 = tryAcquireLock(file);
  assert.ok(r1);
  assert.strictEqual(tryAcquireLock(file), null);
  r1();
  assert.ok(!fs.existsSync(file));
  const r2 = tryAcquireLock(file);
  assert.ok(r2);
  // 주인이 죽어 남은 잠금(오래된 mtime)은 TTL 뒤 회수한다.
  const old = new Date(Date.now() - 60000);
  fs.utimesSync(file, old, old);
  const r3 = tryAcquireLock(file, { ttlMs: 45000 });
  assert.ok(r3, '오래된 잠금은 회수되어야 한다');
  // 회수당한 이전 주인의 release 는 새 주인의 잠금을 지우지 않는다.
  r2();
  assert.ok(fs.existsSync(file));
  r3();
  assert.deepStrictEqual(fs.readdirSync(dir), []);
});

// ---------- loadAll: 모양 검증과 만료 ----------

test('loadAll: 리셋이 지난 창은 0% 가 아니라 stale, resetsAt 0 은 null, 이상한 모양은 무시', () => {
  resetCache();
  writeJsonAtomic(cacheFile('claude'), {
    fetchedAt: NOW - H,
    providers: {
      claude: {
        windows: {
          '5h': { used: 80, resetsAt: NOW - 1000 },
          weekly: { used: 140, resetsAt: 0 },
          bad: null,
          worse: { used: 'x', resetsAt: NOW + H },
        },
      },
      nullProvider: null,
    },
  });
  writeJsonAtomic(cacheFile('codex'), [1, 2, 3]);
  writeJsonAtomic(cacheFile('agy'), { providers: { gemini: { windows: null } }, error: 'boom', errorCode: 'cli_error' });

  const state = loadAll(NOW);
  assert.deepStrictEqual(state.providers.claude.windows['5h'], { used: null, lastUsed: 80, resetsAt: NOW - 1000, stale: true });
  assert.deepStrictEqual(state.providers.claude.windows.weekly, { used: 100, resetsAt: null });
  assert.ok(!('bad' in state.providers.claude.windows));
  assert.ok(!('worse' in state.providers.claude.windows));
  assert.ok(!('nullProvider' in state.providers));
  assert.deepStrictEqual(state.providers.gemini.windows, {});
  assert.strictEqual(state.sources.codex.fetchedAt, null);
  assert.strictEqual(state.sources.agy.errorCode, 'cli_error');

  // 만료된 창은 남은 막대를 – 로, maxUsed 계산에서도 빠진다.
  const r = render('{claude.5h.leftPill} {claude.5h.left}% {claude.weekly.used}%', state.providers, NOW, { icons: true });
  assert.strictEqual(r.text, '– –% 100%');
  assert.strictEqual(r.maxUsed, 100);
});

// ---------- Claude 병합 ----------

test('mergeClaude: 값이 같아도 1분마다 fetchedAt 갱신, 리셋/TTL 이 지나면 max-wins 를 풀어 준다', () => {
  const reset = (NOW + 2 * H) / 1000;
  const first = mergeClaude(null, { five_hour: { used_percentage: 50, resets_at: reset } }, NOW);
  assert.strictEqual(mergeClaude(first, { five_hour: { used_percentage: 50, resets_at: reset } }, NOW + 30000), null);
  const later = mergeClaude(first, { five_hour: { used_percentage: 50, resets_at: reset } }, NOW + 61000);
  assert.ok(later);
  assert.strictEqual(later.fetchedAt, NOW + 61000);

  // 다른 세션의 옛 낮은 값은 무시(최근 확인된 큰 값 유지)
  assert.strictEqual(mergeClaude(first, { five_hour: { used_percentage: 10, resets_at: reset } }, NOW + 1000), null);
  // 큰 값이 10분 넘게 확인되지 않으면 중간 리셋으로 보고 낮은 값을 받아들인다.
  const midReset = mergeClaude(first, { five_hour: { used_percentage: 10, resets_at: reset } }, NOW + 11 * 60000);
  assert.strictEqual(midReset.providers.claude.windows['5h'].used, 10);

  // 이전 창의 리셋 시각이 지났으면 새 값이 이긴다.
  const expired = mergeClaude(first, { five_hour: { used_percentage: 5, resets_at: reset } }, NOW + 3 * H);
  assert.strictEqual(expired.providers.claude.windows['5h'].used, 5);

  // 사용률은 0~100 으로 자른다.
  const clamped = mergeClaude(null, { seven_day: { used_percentage: 130, resets_at: reset } }, NOW);
  assert.strictEqual(clamped.providers.claude.windows.weekly.used, 100);
  // 채택할 창이 없으면 갱신으로 치지 않는다(허위 "방금 갱신" 방지).
  assert.strictEqual(mergeClaude([], null, NOW), null);
  assert.strictEqual(mergeClaude(first, {}, NOW + 5 * 60000), null);
  assert.strictEqual(mergeClaude(first, { five_hour: { used_percentage: 'x' } }, NOW + 5 * 60000), null);
  // 옛 값이라 버린 관측도 fetchedAt 을 새로 고치지 않는다.
  assert.strictEqual(mergeClaude(first, { five_hour: { used_percentage: 10, resets_at: reset } }, NOW + 5 * 60000), null);
});

function runStatusline(input, env = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(ROOT, 'bin', 'claude-statusline.js')], {
      env: { ...process.env, LANG: 'en_US.UTF-8', LC_ALL: '', LC_MESSAGES: '', AI_USAGE_LANG: '', ...env },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let out = '';
    child.stdout.on('data', (c) => (out += c));
    child.on('error', reject);
    child.on('close', () => resolve(out));
    child.stdin.end(JSON.stringify(input));
  });
}

test('claude-statusline: 동시에 여러 세션이 써도 갱신을 잃지 않고, 로캘에 맞춰 출력한다', async () => {
  resetCache();
  const reset = Math.floor((Date.now() + 2 * H) / 1000);
  const jobs = [];
  for (let i = 0; i < 6; i++) {
    jobs.push(runStatusline({ rate_limits: { five_hour: { used_percentage: 10 + i, resets_at: reset } } }));
    jobs.push(runStatusline({ rate_limits: { seven_day: { used_percentage: 40 + i, resets_at: reset + 86400 } } }));
  }
  await Promise.all(jobs);
  const saved = readJson(cacheFile('claude'));
  assert.strictEqual(saved.providers.claude.windows['5h'].used, 15);
  assert.strictEqual(saved.providers.claude.windows.weekly.used, 45);
  assert.ok(!fs.existsSync(lockFile('claude')), '잠금 파일이 남으면 안 된다');
  assert.deepStrictEqual(fs.readdirSync(process.env.AI_USAGE_CACHE_DIR).filter((f) => f.endsWith('.tmp')), []);

  const en = await runStatusline({});
  assert.match(en, /5h 15% \(.+\) · 7d 45%/);
  const ko = await runStatusline({}, { AI_USAGE_LANG: 'ko' });
  assert.match(ko, /주간 45%/);
  assert.strictEqual(detectProcessLang({ LANG: 'ko_KR.UTF-8' }), 'ko');
  assert.strictEqual(detectProcessLang({ LANG: 'de_DE.UTF-8' }), 'en');
});

test('claude-statusline E2E: stdin JSON → 캐시 파일과 색이 입혀진 한 줄 출력, 이상한 입력에도 죽지 않는다', async () => {
  resetCache();
  // rate_limits 가 오기 전에는 대기 문구만 출력하고 파일을 만들지 않는다.
  const waiting = await runStatusline({ session_id: 'x', model: { id: 'claude' } });
  assert.strictEqual(waiting, `${getStrings('en').statuslineWaiting}\n`);
  assert.ok(!fs.existsSync(cacheFile('claude')));

  const reset = Math.floor((Date.now() + 2 * H) / 1000);
  const out = await runStatusline({ rate_limits: { five_hour: { used_percentage: 95, resets_at: reset }, seven_day: { used_percentage: 20, resets_at: reset + 3 * 86400 } } });
  const saved = readJson(cacheFile('claude'));
  assert.strictEqual(saved.providers.claude.windows['5h'].used, 95);
  assert.strictEqual(saved.providers.claude.windows['5h'].resetsAt, reset * 1000);
  assert.strictEqual(saved.providers.claude.windows.weekly.used, 20);
  assert.strictEqual(saved.error, null);
  assert.ok(out.startsWith('\x1b[31m'), '90% 이상은 빨간색'); // DANGER_AT
  assert.ok(out.endsWith('\x1b[0m\n'));
  assert.match(out, /5h 95%/);

  // 깨진 JSON·배열·빈 입력: 오류 없이 마지막 값을 그대로 그린다.
  const before = fs.readFileSync(cacheFile('claude'), 'utf8');
  for (const raw of ['{not json', '[]', '', 'null']) {
    const res = await new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [path.join(ROOT, 'bin', 'claude-statusline.js')], {
        env: { ...process.env, LANG: 'en_US.UTF-8', LC_ALL: '', LC_MESSAGES: '', AI_USAGE_LANG: '' },
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (c) => (stdout += c));
      child.stderr.on('data', (c) => (stderr += c));
      child.on('error', reject);
      child.on('close', (code) => resolve({ code, stdout, stderr }));
      child.stdin.end(raw);
    });
    assert.strictEqual(res.code, 0, `${JSON.stringify(raw)}: ${res.stderr}`);
    assert.match(res.stdout, /5h 95%/, JSON.stringify(raw));
    assert.strictEqual(res.stderr, '');
  }
  assert.strictEqual(fs.readFileSync(cacheFile('claude'), 'utf8'), before, '이상한 입력은 캐시를 바꾸면 안 된다');
});

// ---------- 실행 파일 경로 검증과 Windows 인용 ----------

test('validateExecutablePath: 상대 경로·따옴표·없는 파일·폴더는 거부한다', () => {
  assert.strictEqual(validateExecutablePath('codex').ok, false);
  assert.strictEqual(validateExecutablePath('/usr/bin/"evil"').ok, false);
  assert.strictEqual(validateExecutablePath('/tmp/a\nb').ok, false);
  assert.strictEqual(validateExecutablePath(path.join(SANDBOX, 'nope')).ok, false);
  assert.strictEqual(validateExecutablePath(SANDBOX).ok, false);
  assert.strictEqual(validateExecutablePath('C:\\tools\\codex.ps1', 'win32').ok, false);
  assert.strictEqual(validateExecutablePath(process.execPath).ok, true);
});

test('Windows .cmd 실행: cmd.exe /d /s /c 와 이스케이프된 명령줄, shell:true 를 쓰지 않는다', () => {
  assert.strictEqual(escapeCmdArgument('plain', false), '^"plain^"');
  assert.strictEqual(escapeCmdArgument('a&b', false), '^"a^&b^"');
  assert.strictEqual(escapeCmdArgument('say "hi"', false), '^"say^ \\^"hi\\^"^"');
  assert.strictEqual(escapeCmdArgument('dir\\', false), '^"dir\\\\^"');
  assert.strictEqual(escapeCmdArgument('%PATH%', true), '^^^"^^^%PATH^^^%^^^"');

  const spec = spawnSpec('C:\\Program Files\\npm\\codex.cmd', ['--log-file', 'NUL', 'a&calc'], 'win32', { ComSpec: 'C:\\Windows\\cmd.exe' });
  assert.strictEqual(spec.command, 'C:\\Windows\\cmd.exe');
  assert.deepStrictEqual(spec.args.slice(0, 3), ['/d', '/s', '/c']);
  assert.strictEqual(spec.options.windowsVerbatimArguments, true);
  assert.ok(!('shell' in spec.options));
  const line = spec.args[3];
  assert.ok(line.startsWith('"C:\\Program^ Files\\npm\\codex.cmd '));
  assert.ok(line.endsWith('"'));
  assert.ok(!/[^^]&/.test(line), '& 는 반드시 ^ 로 이스케이프되어야 한다');

  const exe = spawnSpec('C:\\bin\\agy.exe', ['usage'], 'win32', {});
  assert.deepStrictEqual(exe, { command: 'C:\\bin\\agy.exe', args: ['usage'], options: {}, viaShell: false });
  const posix = spawnSpec('/usr/local/bin/codex.cmd', ['x'], 'darwin', {});
  assert.strictEqual(posix.command, '/usr/local/bin/codex.cmd');
});

// ---------- refreshSource: claim, 늦은 실패, 오류 코드 ----------

// Windows 에서는 .cmd 래퍼를 만들어 cmd.exe 실행 경로까지 실제로 거친다(test/helpers/fake-cli.js).
function fakeCli(name, body) {
  return makeFakeCli(freshDir(`fake-${name}`), name, body);
}

test('refreshSource: 잘못된 경로 설정은 invalid_path 로 기록하고, 다른 창이 막 claim 했으면 건너뛴다', async () => {
  resetCache();
  const changed = await refreshSource('codex', { force: true, bins: { codex: 'relative/codex' } });
  assert.strictEqual(changed, true);
  const saved = readJson(cacheFile('codex'));
  assert.strictEqual(saved.errorCode, ERROR_CODES.INVALID_PATH);
  assert.match(saved.error, /codex path/);

  // 방금 확인했으므로(checkedAt) force 가 아니면 다시 조회하지 않는다.
  assert.strictEqual(await refreshSource('codex', { refreshMs: 60000, bins: { codex: 'relative/codex' } }), false);
  // 다른 프로세스가 잠금을 잡고 있으면 기다리지 않고 건너뛴다.
  const release = tryAcquireLock(lockFile('codex'));
  try {
    assert.strictEqual(await refreshSource('codex', { refreshMs: 1 }), false);
  } finally {
    release();
  }
});

test('refreshSource: 성공하면 providers 를 쓰고, 늦게 끝난 실패는 더 새 성공 값을 덮지 않는다', async () => {
  resetCache();
  const okCodex = fakeCli(
    'codex',
    `let b='';process.stdin.on('data',c=>{b+=c;let i;while((i=b.indexOf('\\n'))>=0){const l=b.slice(0,i);b=b.slice(i+1);const m=JSON.parse(l);` +
      `if(m.id===0)console.log(JSON.stringify({id:0,result:{}}));` +
      `if(m.id===1)console.log(JSON.stringify({id:1,result:{rateLimits:{primary:{usedPercent:42,windowDurationMins:300,resetsAt:${Math.floor((Date.now() + 3 * H) / 1000)}}}}}));}});`
  );
  assert.strictEqual(await refreshSource('codex', { force: true, bins: { codex: okCodex } }), true);
  let saved = readJson(cacheFile('codex'));
  assert.strictEqual(saved.errorCode, null);
  assert.strictEqual(saved.providers.codex.windows['5h'].used, 42);

  // 느리게 실패하는 agy. 그 사이 다른 프로세스가 새 성공 값을 쓴다.
  // cmd.exe 를 거치는 Windows 는 시작이 느리므로 간격을 넓힌다.
  const failAfter = IS_WIN ? 1500 : 300;
  const slowFail = fakeCli('agy', `setTimeout(()=>{process.stderr.write('nope\\n');process.exit(3)},${failAfter});`);
  const pending = refreshSource('agy', { force: true, bins: { agy: slowFail } });
  await new Promise((r) => setTimeout(r, failAfter / 3));
  const newer = { checkedAt: Date.now(), fetchedAt: Date.now(), error: null, errorCode: null, providers: { gemini: { windows: { '5h': { used: 7, resetsAt: null } } } } };
  writeJsonAtomic(cacheFile('agy'), newer);
  assert.strictEqual(await pending, true);
  saved = readJson(cacheFile('agy'));
  assert.strictEqual(saved.error, null, '늦은 실패가 새 성공 값을 덮으면 안 된다');
  assert.strictEqual(saved.providers.gemini.windows['5h'].used, 7);

  // 경쟁이 없으면 실패는 errorCode 와 함께 기록되고 마지막 성공 값은 남는다.
  assert.strictEqual(await refreshSource('agy', { force: true, bins: { agy: slowFail } }), true);
  saved = readJson(cacheFile('agy'));
  assert.strictEqual(saved.errorCode, ERROR_CODES.CLI_ERROR);
  assert.match(saved.error, /nope/);
  assert.strictEqual(saved.providers.gemini.windows['5h'].used, 7);
  assert.ok(!fs.existsSync(lockFile('agy')));
});

test('errorText: 오류 코드는 화면 언어로, 코드 없는 예전 캐시는 원문 그대로', () => {
  const en = getStrings('en');
  const ko = getStrings('ko');
  assert.strictEqual(errorText(en, 'timeout', 'codex app-server timed out'), 'CLI did not respond in time');
  assert.strictEqual(errorText(ko, 'cli_error', 'agy usage failed: x'), 'CLI 오류: agy usage failed: x');
  assert.strictEqual(errorText(ko, null, '옛 오류'), '옛 오류');
  assert.deepStrictEqual(Object.keys(en.errors).sort(), Object.keys(ko.errors).sort());
  for (const code of Object.values(ERROR_CODES)) assert.ok(en.errors[code], `번역 없는 오류 코드: ${code}`);
});

// ---------- Claude 훅 설치 ----------

function hookOpts(name) {
  const home = freshDir(name);
  const hookDir = path.join(home, 'data', 'hook');
  return {
    home,
    hookDir,
    hookScript: path.join(hookDir, 'bin', 'claude-statusline.js'),
    settingsFile: path.join(home, '.claude', 'settings.json'),
    backupFile: path.join(home, '.claude', 'settings.json.ai-usage-bar.bak'),
    legacyHookScripts: [path.join(home, '.cache', 'ai-usage-bar', 'hook', 'bin', 'claude-statusline.js')],
    // 실제로 있는 node 를 써야 "node 경로가 사라짐(outdated)" 으로 분류되지 않는다.
    nodeBin: process.execPath,
  };
}

function writeSettings(opts, data) {
  fs.mkdirSync(path.dirname(opts.settingsFile), { recursive: true });
  fs.writeFileSync(opts.settingsFile, typeof data === 'string' ? data : JSON.stringify(data));
}

test('claude-setup: 기본 설치 위치는 영구 데이터 폴더이고 버전 표시가 스크립트와 일치한다', () => {
  assert.strictEqual(setup.defaultPaths().hookDir, path.join(process.env.AI_USAGE_DATA_DIR, 'hook'));
  assert.strictEqual(setup.dataDir({ AI_USAGE_HOME: '/h' }, 'linux'), path.join('/h', '.local', 'share', 'ai-usage-bar'));
  assert.strictEqual(setup.dataDir({ LOCALAPPDATA: 'C:\\L' }, 'win32'), path.join('C:\\L', 'ai-usage-bar'));
  assert.strictEqual(setup.readHookVersion(path.join(ROOT, 'bin', 'claude-statusline.js')), setup.HOOK_VERSION);
});

test('claude-setup: 이름만 같은 사용자 스크립트는 other, 파일이 없으면 missing, 예전 위치는 outdated 후 자동 이전', () => {
  const opts = hookOpts('hook-classify');
  // 사용자가 직접 만든 같은 이름의 스크립트 → 우리 것이 아니다.
  writeSettings(opts, { statusLine: { type: 'command', command: `node ${path.join(opts.home, 'my', 'claude-statusline.js')}` } });
  assert.strictEqual(setup.getClaudeHookStatus(opts).status, 'other');
  writeSettings(opts, { statusLine: { type: 'command', command: `node ${opts.hookScript}; rm -rf ~` } });
  assert.strictEqual(setup.getClaudeHookStatus(opts).status, 'other');

  // 우리 경로지만 파일이 없다 → missing (연결됨으로 보지 않는다)
  writeSettings(opts, { statusLine: { type: 'command', command: `node ${opts.hookScript}` } });
  assert.strictEqual(setup.getClaudeHookStatus(opts).status, 'missing');

  // 예전 위치(~/.cache/ai-usage-bar/hook)에 설치된 훅 → outdated, ensure 가 새 위치로 옮긴다.
  const legacy = opts.legacyHookScripts[0];
  fs.mkdirSync(path.dirname(legacy), { recursive: true });
  fs.writeFileSync(legacy, '// old hook\n');
  writeSettings(opts, { theme: 'dark', statusLine: { type: 'command', command: `"/usr/bin/node" "${legacy}"`, padding: 1 } });
  const st = setup.getClaudeHookStatus(opts);
  assert.strictEqual(st.status, 'outdated');
  assert.strictEqual(st.legacy, true);
  const res = setup.ensureClaudeHookCurrent(ROOT, opts);
  assert.strictEqual(res.updated, true);
  assert.strictEqual(setup.getClaudeHookStatus(opts).status, 'connected');
  const saved = JSON.parse(fs.readFileSync(opts.settingsFile, 'utf8'));
  assert.strictEqual(saved.theme, 'dark');
  assert.strictEqual(saved.statusLine.padding, 1);
  const expectedScript = IS_WIN ? opts.hookScript.replace(/\\/g, '/') : opts.hookScript;
  assert.ok(saved.statusLine.command.includes(expectedScript));

  // 현재 위치지만 내용이 다르면(예전 버전) 파일만 다시 복사한다.
  fs.writeFileSync(opts.hookScript, '// @ai-usage-bar-hook-version 1\n');
  assert.strictEqual(setup.getClaudeHookStatus(opts).status, 'outdated');
  assert.strictEqual(setup.ensureClaudeHookCurrent(ROOT, opts).updated, true);
  assert.strictEqual(setup.getClaudeHookStatus(opts).status, 'connected');
  assert.strictEqual(setup.hookFilesDiffer(ROOT, opts.hookDir), false);
  for (const [sub, file] of setup.HOOK_FILES) assert.ok(fs.existsSync(path.join(opts.hookDir, sub, file)));
});

test('claude-setup: JSON 객체가 아닌 settings.json 은 TypeError 없이 거부한다', () => {
  const opts = hookOpts('hook-shape');
  for (const bad of ['null', '[]', '5', '"str"']) {
    writeSettings(opts, bad);
    assert.strictEqual(setup.getClaudeHookStatus(opts).status, 'invalid_shape');
    const r = setup.installClaudeHook(ROOT, opts);
    assert.strictEqual(r.ok, false);
    assert.strictEqual(r.reason, 'invalid_shape');
  }
});

test('claude-setup: 심볼릭 링크는 그대로 두고 실제 파일을 고치며, 백업은 0600, 권한 유지', { skip: IS_WIN }, () => {
  const opts = hookOpts('hook-symlink');
  const realDir = path.join(opts.home, 'dotfiles');
  fs.mkdirSync(realDir, { recursive: true });
  const realFile = path.join(realDir, 'claude-settings.json');
  fs.writeFileSync(realFile, JSON.stringify({ model: 'x', statusLine: { type: 'command', command: 'echo mine' } }), { mode: 0o640 });
  fs.chmodSync(realFile, 0o640);
  fs.mkdirSync(path.dirname(opts.settingsFile), { recursive: true });
  fs.symlinkSync(realFile, opts.settingsFile);

  const r = setup.installClaudeHook(ROOT, { ...opts, overwrite: true });
  assert.strictEqual(r.ok, true);
  assert.ok(fs.lstatSync(opts.settingsFile).isSymbolicLink(), '심볼릭 링크가 일반 파일로 바뀌면 안 된다');
  assert.strictEqual(fs.statSync(realFile).mode & 0o777, 0o640);
  const saved = JSON.parse(fs.readFileSync(realFile, 'utf8'));
  assert.strictEqual(saved.model, 'x');
  assert.ok(setup.classifyHookCommand(saved.statusLine.command, { ...opts }));
  assert.strictEqual(fs.statSync(opts.backupFile).mode & 0o777, 0o600);
  assert.match(fs.readFileSync(opts.backupFile, 'utf8'), /echo mine/);
});

test('claude-setup: 경로의 공백·따옴표·셸 문자를 안전하게 인용한다', () => {
  assert.strictEqual(setup.quoteShellArg('/usr/local/bin/node', 'darwin'), '/usr/local/bin/node');
  assert.strictEqual(setup.quoteShellArg("/Users/o'neil/a b/$x.js", 'darwin'), `'/Users/o'\\''neil/a b/$x.js'`);
  // Windows: Git Bash 가 \ 를 먹지 않도록 / 로 바꾸고, \ 는 따옴표 없이 쓰는 안전 글자가 아니다.
  assert.strictEqual(setup.quoteShellArg('C:\\Program Files\\nodejs\\node.exe', 'win32'), '"C:/Program Files/nodejs/node.exe"');
  assert.strictEqual(setup.quoteShellArg('C:\\nodejs\\node.exe', 'win32'), 'C:/nodejs/node.exe');
  assert.throws(() => setup.quoteShellArg('C:\\a"b', 'win32'));
  assert.throws(() => setup.quoteShellArg('C:\\%TEMP%\\x', 'win32'));

  const weird = "/tmp/we ird/o'q;$(x)/claude-statusline.js";
  const cmd = setup.buildHookCommand('/opt/node bin/node', weird, 'darwin');
  assert.deepStrictEqual(setup.splitCommand(cmd, 'darwin'), ['/opt/node bin/node', weird]);
  const winCmd = setup.buildHookCommand('C:\\Program Files\\nodejs\\node.exe', 'C:\\Users\\a b\\hook\\bin\\claude-statusline.js', 'win32');
  assert.strictEqual(winCmd, '"C:/Program Files/nodejs/node.exe" "C:/Users/a b/hook/bin/claude-statusline.js"');
  assert.ok(!winCmd.includes('\\'));
  assert.deepStrictEqual(setup.splitCommand(winCmd, 'win32'), ['C:/Program Files/nodejs/node.exe', 'C:/Users/a b/hook/bin/claude-statusline.js']);
  // Git Bash 처럼 POSIX 규칙으로 나눠도 경로가 그대로 남는다(역슬래시가 없으므로).
  assert.deepStrictEqual(setup.splitCommand(winCmd, 'linux'), ['C:/Program Files/nodejs/node.exe', 'C:/Users/a b/hook/bin/claude-statusline.js']);
});

test('claude-setup: Windows 경로(C:\\Users\\…\\AppData\\Local) — 새 / 형식은 현재 훅, 예전 \\ 형식은 다시 써야 함', () => {
  const hookScript = 'C:\\Users\\ys\\AppData\\Local\\ai-usage-bar\\hook\\bin\\claude-statusline.js';
  const paths = { hookScript, legacyHookScripts: ['C:\\Users\\ys\\.cache\\ai-usage-bar\\hook\\bin\\claude-statusline.js'] };
  const node = 'C:\\Program Files\\nodejs\\node.exe';

  const fresh = setup.buildHookCommand(node, hookScript, 'win32');
  assert.strictEqual(fresh, '"C:/Program Files/nodejs/node.exe" C:/Users/ys/AppData/Local/ai-usage-bar/hook/bin/claude-statusline.js');
  const k1 = setup.classifyHookCommand(fresh, paths, 'win32');
  assert.strictEqual(k1.kind, 'current');
  assert.strictEqual(k1.needsRewrite, false);
  assert.strictEqual(k1.node, 'C:/Program Files/nodejs/node.exe');

  // 예전 버전이 쓴 \ 형식(따옴표 없음·있음 모두)도 우리 훅으로 알아보되, 다시 써야 한다고 표시한다.
  for (const old of [`"${node}" ${hookScript}`, `C:\\nodejs\\node.exe ${hookScript}`, `"${node}" "${hookScript}"`]) {
    const k = setup.classifyHookCommand(old, paths, 'win32');
    assert.ok(k, old);
    assert.strictEqual(k.kind, 'current', old);
    assert.strictEqual(k.needsRewrite, true, old);
  }
  // 대소문자·구분자가 달라도 같은 경로, 예전 위치는 legacy
  assert.strictEqual(setup.classifyHookCommand('node c:/users/YS/appdata/local/ai-usage-bar/hook/bin/claude-statusline.js', paths, 'win32').kind, 'current');
  assert.strictEqual(setup.classifyHookCommand('node C:/Users/ys/.cache/ai-usage-bar/hook/bin/claude-statusline.js', paths, 'win32').kind, 'legacy');
  assert.strictEqual(setup.classifyHookCommand('node C:/Users/ys/other/claude-statusline.js', paths, 'win32'), null);

  // node 경로: 절대 경로인데 없으면 missing, PATH 이름은 검사하지 않는다.
  assert.strictEqual(setup.nodeBinMissing('C:/definitely/missing/node.exe', 'win32'), true);
  assert.strictEqual(setup.nodeBinMissing('node', 'win32'), false);
  assert.strictEqual(setup.nodeBinMissing('node.exe', 'win32'), false);
  assert.strictEqual(setup.nodeBinMissing(process.execPath), false);
});

test('claude-setup: 명령의 node 절대 경로가 사라지면 outdated 로 보고, ensure 가 지금의 node 로 다시 쓴다', () => {
  const opts = hookOpts('hook-node-missing');
  assert.strictEqual(setup.installClaudeHook(ROOT, opts).ok, true);
  assert.strictEqual(setup.getClaudeHookStatus(opts).status, 'connected');

  const goneNode = path.join(opts.home, 'nvm', 'v18.0.0', 'bin', IS_WIN ? 'node.exe' : 'node');
  const cmd = setup.buildHookCommand(goneNode, opts.hookScript);
  writeSettings(opts, { statusLine: { type: 'command', command: cmd, padding: 2 } });
  const st = setup.getClaudeHookStatus(opts);
  assert.strictEqual(st.status, 'outdated');
  assert.strictEqual(st.nodeMissing, true);
  assert.strictEqual(st.legacy, false);

  // "node" 처럼 PATH 로 찾는 이름은 검사하지 않는다.
  writeSettings(opts, { statusLine: { type: 'command', command: setup.buildHookCommand('node', opts.hookScript) } });
  assert.strictEqual(setup.getClaudeHookStatus(opts).status, 'connected');

  writeSettings(opts, { statusLine: { type: 'command', command: cmd, padding: 2 } });
  const res = setup.ensureClaudeHookCurrent(ROOT, opts);
  assert.strictEqual(res.updated, true);
  const saved = JSON.parse(fs.readFileSync(opts.settingsFile, 'utf8'));
  assert.strictEqual(saved.statusLine.padding, 2);
  assert.ok(!saved.statusLine.command.includes(goneNode));
  assert.strictEqual(setup.getClaudeHookStatus(opts).status, 'connected');
});

test('claude-setup: 잠금 안에서 다시 분류 — 승인 뒤 바뀐 다른 statusLine·잠금 경합은 덮어쓰지 않는다', () => {
  const opts = hookOpts('hook-txn');
  const { tryAcquireLock } = require('../lib/providers');
  writeSettings(opts, { statusLine: { type: 'command', command: 'echo first' } });
  const r1 = setup.installClaudeHook(ROOT, opts);
  assert.strictEqual(r1.reason, 'has_other');
  assert.strictEqual(r1.existingCommand, 'echo first');

  // 사용자가 "echo first" 교체를 승인한 사이 다른 도구가 "echo second" 로 바꿨다 → 다시 물어야 한다.
  writeSettings(opts, { statusLine: { type: 'command', command: 'echo second' } });
  const r2 = setup.installClaudeHook(ROOT, { ...opts, overwrite: true, expectedCommand: 'echo first' });
  assert.strictEqual(r2.ok, false);
  assert.strictEqual(r2.reason, 'has_other');
  assert.strictEqual(r2.existingCommand, 'echo second');
  assert.match(fs.readFileSync(opts.settingsFile, 'utf8'), /echo second/);
  assert.ok(!fs.existsSync(opts.backupFile), '승인받지 않은 설정은 백업·교체하지 않는다');

  // 다른 프로세스가 settings 잠금을 잡고 있으면 기다리다 실패하고 아무것도 바꾸지 않는다.
  const lockPath = path.join(path.dirname(opts.hookDir), 'claude-settings.lock');
  const release = tryAcquireLock(lockPath);
  assert.ok(release);
  try {
    const r3 = setup.installClaudeHook(ROOT, { ...opts, overwrite: true, expectedCommand: 'echo second', lockTimeoutMs: 50 });
    assert.strictEqual(r3.ok, false);
    assert.strictEqual(r3.reason, 'write_failed');
    assert.match(fs.readFileSync(opts.settingsFile, 'utf8'), /echo second/);
  } finally {
    release();
  }

  // 승인한 명령 그대로면 백업 후 교체하고, 잠금 파일은 남기지 않는다.
  const r4 = setup.installClaudeHook(ROOT, { ...opts, overwrite: true, expectedCommand: 'echo second' });
  assert.strictEqual(r4.ok, true, JSON.stringify(r4));
  assert.match(fs.readFileSync(opts.backupFile, 'utf8'), /echo second/);
  assert.ok(!fs.existsSync(lockPath));
  assert.strictEqual(setup.getClaudeHookStatus(opts).status, 'connected');

  // 승인 명령을 따로 주지 않으면 호출 시점에 확인한 명령을 승인한 것으로 본다(이전 동작과 같음).
  writeSettings(opts, { statusLine: { type: 'command', command: 'echo third' } });
  assert.strictEqual(setup.installClaudeHook(ROOT, { ...opts, overwrite: true }).ok, true);
});

test('claude-setup: CLAUDE_CONFIG_DIR 은 AI_USAGE_HOME 이 없을 때만 따른다', () => {
  const { claudeConfigDir, claudeConfigFile } = providers;
  const dir = path.join(SANDBOX, 'custom-claude');
  assert.strictEqual(claudeConfigDir({ CLAUDE_CONFIG_DIR: dir }), dir);
  assert.strictEqual(claudeConfigFile({ CLAUDE_CONFIG_DIR: dir }), path.join(dir, '.claude.json'));
  assert.strictEqual(claudeConfigDir({ CLAUDE_CONFIG_DIR: dir, AI_USAGE_HOME: '/h' }), path.join('/h', '.claude'));
  assert.strictEqual(claudeConfigFile({ AI_USAGE_HOME: '/h' }), path.join('/h', '.claude.json'));
  assert.strictEqual(claudeConfigFile({ AI_USAGE_CLAUDE_CONFIG_FILE: '/x/c.json', AI_USAGE_HOME: '/h' }), '/x/c.json');

  const savedHome = process.env.AI_USAGE_HOME;
  const savedDir = process.env.CLAUDE_CONFIG_DIR;
  try {
    delete process.env.AI_USAGE_HOME;
    process.env.CLAUDE_CONFIG_DIR = dir;
    assert.strictEqual(setup.defaultPaths().settingsFile, path.join(dir, 'settings.json'));
    assert.strictEqual(setup.defaultPaths().backupFile, path.join(dir, 'settings.json.ai-usage-bar.bak'));
  } finally {
    process.env.AI_USAGE_HOME = savedHome;
    if (savedDir === undefined) delete process.env.CLAUDE_CONFIG_DIR;
    else process.env.CLAUDE_CONFIG_DIR = savedDir;
  }
});

test('claude-setup: 딸린 파일이 빠지면 연결됨이 아니고 ensure 가 채우며, 더 새 버전의 훅은 되돌리지 않는다', () => {
  const opts = hookOpts('hook-files');
  assert.strictEqual(setup.installClaudeHook(ROOT, opts).ok, true);
  if (!IS_WIN) assert.strictEqual(fs.statSync(opts.settingsFile).mode & 0o777, 0o600, '새 settings.json 은 0600');
  const lib = path.join(opts.hookDir, 'lib', 'format.js');
  fs.rmSync(lib);
  const st = setup.getClaudeHookStatus(opts);
  assert.strictEqual(st.status, 'outdated');
  assert.strictEqual(st.filesMissing, true);
  assert.strictEqual(setup.ensureClaudeHookCurrent(ROOT, opts).updated, true);
  assert.ok(fs.existsSync(lib));
  assert.strictEqual(setup.getClaudeHookStatus(opts).status, 'connected');

  // 더 새 앱이 설치한 훅: 연결됨으로 보고, ensure 도 install 도 파일을 덮어쓰지 않는다.
  const newer = `// @ai-usage-bar-hook-version ${setup.HOOK_VERSION + 1}\n`;
  fs.writeFileSync(opts.hookScript, newer);
  assert.strictEqual(setup.getClaudeHookStatus(opts).status, 'connected');
  assert.strictEqual(setup.ensureClaudeHookCurrent(ROOT, opts).updated, false);
  assert.strictEqual(setup.installClaudeHook(ROOT, opts).ok, true);
  assert.strictEqual(fs.readFileSync(opts.hookScript, 'utf8'), newer);

  // 버전 표시가 없으면 예전 것으로 본다. 잠금을 못 잡으면 파일을 건드리지 않는다.
  fs.writeFileSync(opts.hookScript, '// no marker\n');
  assert.strictEqual(setup.getClaudeHookStatus(opts).status, 'outdated');
  const release = tryAcquireLock(path.join(path.dirname(opts.hookDir), 'claude-settings.lock'));
  try {
    const res = setup.ensureClaudeHookCurrent(ROOT, { ...opts, lockTimeoutMs: 30 });
    assert.strictEqual(res.updated, false);
    assert.match(res.error, /locked/);
    assert.strictEqual(fs.readFileSync(opts.hookScript, 'utf8'), '// no marker\n');
  } finally {
    release();
  }
});

test('claude-setup: 이름만 적힌 node 를 어디에서도 찾을 수 없으면 outdated 로 본다', { skip: IS_WIN }, () => {
  const opts = hookOpts('hook-bare-node');
  assert.strictEqual(setup.installClaudeHook(ROOT, opts).ok, true);
  writeSettings(opts, { statusLine: { type: 'command', command: setup.buildHookCommand('node', opts.hookScript) } });
  const empty = freshDir('empty-bin');
  const savedPath = process.env.PATH;
  const realStat = fs.statSync;
  try {
    // 흔한 설치 위치(/opt/homebrew/bin 등)에 진짜 node 가 있어도 없는 것처럼 보이게 한다.
    process.env.PATH = empty;
    fs.statSync = (p, ...rest) => {
      if (path.basename(String(p)) === 'node') throw Object.assign(new Error('gone'), { code: 'ENOENT' });
      return realStat(p, ...rest);
    };
    const st = setup.getClaudeHookStatus(opts);
    assert.strictEqual(st.status, 'outdated');
    assert.strictEqual(st.nodeMissing, true);
  } finally {
    fs.statSync = realStat;
    process.env.PATH = savedPath;
  }
});

// ---------- 항목 빌더 ----------

test('item-builder: 간편 편집 필드 ⇄ 템플릿 왕복이 원문을 보존한다', () => {
  const samples = [
    '$(aiusage-claude) Claude {claude.weekly.leftPill} {claude.weekly.left}%({claude.weekly.resetAt})',
    '$(aiusage-codex) {codex.5h.leftRing} {codex.5h.left}%',
    'Claude(5h) {claude.5h.leftPill} {claude.5h.left}%({claude.5h.resetAt})',
    '{gemini.daily.pill}',
    'GPT {codex.weekly.used}%({codex.weekly.reset})',
  ];
  for (const text of samples) {
    const parsed = parseItemBuilder(text);
    assert.ok(parsed, `간편 편집으로 열려야 한다: ${text}`);
    assert.strictEqual(buildItemText(parsed), text);
  }
  // 표현할 수 없는 템플릿은 null(직접입력 모드)
  for (const text of [
    'C {claude.5h.used}/{claude.weekly.used}%',
    'Claude {claude.5h.left}% ({claude.5h.reset})',
    'X {foo.5h.used}%',
    '$(aiusage-codex) Claude {claude.5h.used}%',
    'no tokens',
    '{claude.5h.used}% {claude.5h.leftPill}',
  ]) {
    assert.strictEqual(parseItemBuilder(text), null, text);
  }
  assert.strictEqual(
    buildItemText({ provider: 'agy3p', window: '5h', icon: true, label: ' 3P ', bar: 'leftPill', pct: 'left', reset: 'none' }),
    '$(aiusage-agy3p) 3P {agy3p.5h.leftPill} {agy3p.5h.left}%'
  );
});

test('item-builder: 모든 내장 프로필 항목이 간편 편집으로 왕복되거나, 명시된 직접입력 전용 항목이다', () => {
  // 간편 편집으로 표현할 수 없어 직접입력(Raw) 모드로 열려야 하는 내장 프로필.
  const RAW_ONLY = new Set(['remaining', 'compact']);
  assert.strictEqual(profiles.BUILTIN_PROFILES.length, 14);
  let roundTripped = 0;
  for (const profile of profiles.BUILTIN_PROFILES) {
    assert.ok(profile.items.length > 0, profile.id);
    for (const item of profile.items) {
      const text = typeof item === 'string' ? item : item.text;
      const parsed = parseItemBuilder(text);
      if (RAW_ONLY.has(profile.id)) {
        assert.strictEqual(parsed, null, `${profile.id}: ${text}`);
        continue;
      }
      assert.ok(parsed, `${profile.id}: 간편 편집으로 열려야 한다: ${text}`);
      assert.strictEqual(buildItemText(parsed), text, `${profile.id}: 왕복이 원문을 보존해야 한다`);
      // 파싱 결과를 다시 파싱해도 같은 필드(멱등)
      assert.deepStrictEqual(parseItemBuilder(buildItemText(parsed)), parsed, profile.id);
      roundTripped++;
    }
  }
  assert.ok(roundTripped >= 40, `왕복된 항목 수: ${roundTripped}`);
});

// ---------- 프로필 설정 ----------

test('profiles: 프로필 기본값은 package.json 과 같고, 설정이 다르면 수정됨으로 본다', () => {
  const props = pkg.contributes.configuration.properties;
  for (const [key, def] of Object.entries(profiles.PROFILE_SETTING_DEFAULTS)) {
    assert.strictEqual(props[`aiUsage.${key}`].default, def, key);
  }
  const ringsFocus = profiles.BUILTIN_PROFILES.find((p) => p.id === 'rings-focus');
  const compact = profiles.BUILTIN_PROFILES.find((p) => p.id === 'compact');
  assert.strictEqual(profiles.profileSettings(ringsFocus).tooltip, 'rings');
  assert.strictEqual(profiles.profileSettings(compact).tooltip, 'bars');

  const current = { ...profiles.profileSettings(compact) };
  assert.strictEqual(profiles.resolveActiveProfile('compact', compact.items, {}, 'en', current).matched, true);
  assert.strictEqual(profiles.resolveActiveProfile('compact', compact.items, {}, 'en', { ...current, tooltip: 'rings' }).matched, false);
  // 설정을 넘기지 않으면 예전처럼 items 만 비교한다.
  assert.strictEqual(profiles.resolveActiveProfile('compact', compact.items, {}, 'en').matched, true);
});
