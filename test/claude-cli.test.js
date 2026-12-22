'use strict';
// Claude 하이브리드 수집: 공식 CLI(가짜 claude), .claude.json 보조 값, 상태줄 훅과의 합치기.
// 진짜 claude 는 절대 실행하지 않는다. 모든 파일 작업은 임시 폴더 안에서만 한다.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const SANDBOX = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-usage-claude-'));
process.env.AI_USAGE_HOME = path.join(SANDBOX, 'home');
process.env.AI_USAGE_CACHE_DIR = path.join(SANDBOX, 'cache');
process.env.AI_USAGE_DATA_DIR = path.join(SANDBOX, 'data');
delete process.env.AI_USAGE_CLAUDE_CONFIG_FILE;
fs.mkdirSync(process.env.AI_USAGE_HOME, { recursive: true });
process.on('exit', () => fs.rmSync(SANDBOX, { recursive: true, force: true }));

const providers = require('../lib/providers');
const { fetchClaude, refreshSource, mergeClaude, updateClaudeCache, syncClaudeLocalCache, extractClaudeLocalUsage, readJson, readJsonDetailed, writeJsonAtomic, cacheFile, lockFile, ERROR_CODES } =
  providers;
const { makeFakeCli, IS_WIN } = require('./helpers/fake-cli');

const ROOT = path.join(__dirname, '..');
const H = 3600000;
const MIN = 60000;
const TIMEOUT_MS = 10000;
const CONFIG = path.join(process.env.AI_USAGE_HOME, '.claude.json');
const CACHE = cacheFile('claude');
let seq = 0;

function reset() {
  fs.rmSync(process.env.AI_USAGE_CACHE_DIR, { recursive: true, force: true });
  fs.mkdirSync(process.env.AI_USAGE_CACHE_DIR, { recursive: true });
  fs.rmSync(CONFIG, { force: true });
}

function newDir(name) {
  const dir = path.join(SANDBOX, `${name}-${++seq}`);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

const iso = (ms) => new Date(ms).toISOString();

// 실제 파일처럼 옮기면 안 되는 값(계정·금액)을 섞어 둔다.
function configOf(fetchedAtMs, session = 21, week = 43) {
  return {
    oauthAccount: { accountUuid: 'SECRET-UUID', emailAddress: 'secret@example.com' },
    cachedUsageUtilization: {
      fetchedAtMs,
      accountUuid: 'SECRET-UUID',
      utilization: {
        five_hour: { utilization: session, resets_at: iso(Date.now() + 2 * H), limit_dollars: 999 },
        seven_day: { utilization: week, utilization_precise: week + 0.4, resets_at: iso(Date.now() + 50 * H) },
        seven_day_opus: { utilization: 77, resets_at: null },
        extra_usage: { used_credits: 12345 },
      },
    },
  };
}

// cfg: { record, stdout, stderr, code, delayMs, config, stampConfig, version } — config 는 끝날 때 .claude.json 에 쓴다.
function fakeClaude(cfg = {}) {
  const body = `
const fs = require('fs');
const CFG = ${JSON.stringify(cfg)};
if (CFG.record) fs.appendFileSync(CFG.record, JSON.stringify({ argv: process.argv.slice(2), noHook: process.env.AI_USAGE_BAR_NO_HOOK, claudecode: process.env.CLAUDECODE || null, cwd: process.cwd(), path: process.env.PATH, home: process.env.HOME, configDir: process.env.CLAUDE_CONFIG_DIR }) + '\\n');
setTimeout(() => {
  if (CFG.config) {
    if (CFG.stampConfig) CFG.config.cachedUsageUtilization.fetchedAtMs = Date.now();
    fs.writeFileSync(${JSON.stringify(CONFIG)}, JSON.stringify(CFG.config));
  }
  if (CFG.stderr) process.stderr.write(CFG.stderr);
  if (CFG.stdout) process.stdout.write(CFG.stdout);
  process.exitCode = CFG.code || 0;
}, CFG.delayMs || 0);
`;
  return makeFakeCli(newDir('claude'), 'claude', body, { version: cfg.version });
}

const result = (over = {}) =>
  JSON.stringify({ type: 'result', subtype: 'success', is_error: false, num_turns: 0, total_cost_usd: 0, result: 'Current session: 12% used\nCurrent week (all models): 34.5% used\nCurrent week (Opus): 90% used', ...over });

const runs = (record) => (fs.existsSync(record) ? fs.readFileSync(record, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []);

async function rejects(promise) {
  try {
    await promise;
  } catch (e) {
    return e;
  }
  return assert.fail('promise should have rejected');
}

// ---------- fetchClaude ----------

test('fetchClaude: 정해진 인자·훅 차단 환경으로 실행하고, 방금 갱신된 .claude.json 값을 우선 쓴다', async () => {
  reset();
  const record = path.join(newDir('rec'), 'runs');
  const bin = fakeClaude({ record, stdout: result(), config: configOf(0), stampConfig: true });
  process.env.CLAUDECODE = '1';
  let out;
  try {
    out = await fetchClaude(bin, TIMEOUT_MS);
  } finally {
    delete process.env.CLAUDECODE;
  }
  const [run] = runs(record);
  assert.deepStrictEqual(run.argv, ['-p', '/usage', '--output-format', 'json', '--no-session-persistence']);
  assert.strictEqual(run.noHook, '1');
  assert.strictEqual(run.claudecode, null);
  assert.strictEqual(fs.realpathSync(run.cwd), fs.realpathSync(path.join(process.env.AI_USAGE_CACHE_DIR, 'claude-cli')), '공용 임시 폴더에서 실행하지 않는다');
  if (!IS_WIN) {
    const dirs = run.path.split(':');
    assert.strictEqual(dirs[0], path.dirname(bin));
    for (const d of ['/opt/homebrew/bin', '/usr/local/bin', path.join(process.env.AI_USAGE_HOME, '.volta', 'bin')]) assert.ok(dirs.includes(d), d);
  }
  assert.strictEqual(out.claude.via, 'config');
  assert.strictEqual(out.claude.windows['5h'].used, 21);
  assert.strictEqual(out.claude.windows.weekly.used, 43.4);
  assert.ok(out.claude.windows['5h'].resetsAt > Date.now());
});

test('fetchClaude: .claude.json 이 없거나 호출 전의 옛 값이면 결과 글에서 읽는다', async () => {
  reset();
  for (const config of [undefined, configOf(Date.now() - H, 99, 99)]) {
    const out = await fetchClaude(fakeClaude({ stdout: result(), config }), TIMEOUT_MS);
    assert.strictEqual(out.claude.via, 'text');
    assert.deepStrictEqual(out.claude.windows, { '5h': { used: 12, resetsAt: null }, weekly: { used: 34.5, resetsAt: null } });
  }
});

test('fetchClaude: 토큰을 쓴 구버전 CLI·429·오류·빈 결과를 각각 구분한다', async () => {
  reset();
  const code = async (cfg) => (await rejects(fetchClaude(fakeClaude(cfg), TIMEOUT_MS))).errorCode;
  assert.strictEqual(await code({ stdout: result({ num_turns: 1 }) }), ERROR_CODES.UNSUPPORTED_CLI);
  assert.strictEqual(await code({ stdout: result({ total_cost_usd: 0.01 }) }), ERROR_CODES.UNSUPPORTED_CLI);
  assert.strictEqual(await code({ stdout: result({ num_turns: 1, is_error: true, result: '429' }) }), ERROR_CODES.UNSUPPORTED_CLI);
  assert.strictEqual(await code({ stdout: result({ num_turns: undefined }) }), ERROR_CODES.UNSUPPORTED_CLI, '토큰을 안 썼다고 확인되지 않으면 막는다');
  assert.strictEqual(await code({ stdout: result({ is_error: true, result: 'API Error: 429 rate_limit_error' }) }), ERROR_CODES.RATE_LIMITED);
  assert.strictEqual(await code({ stdout: result({ result: 'Failed to load usage data: rate limited' }) }), ERROR_CODES.RATE_LIMITED);
  assert.strictEqual(await code({ stderr: 'Error: 429 Too Many Requests\n', code: 1 }), ERROR_CODES.RATE_LIMITED);
  assert.strictEqual(await code({ stdout: result({ is_error: true, result: 'Please run /login' }) }), ERROR_CODES.CLI_ERROR);
  assert.strictEqual(await code({ stderr: 'unknown option --no-session-persistence\n', code: 1 }), ERROR_CODES.CLI_ERROR);
  assert.strictEqual(await code({ stdout: 'hello' }), ERROR_CODES.PARSE_ERROR);
  assert.strictEqual(await code({ stdout: result({ result: 'Unknown command' }) }), ERROR_CODES.NO_DATA);
  // 숫자 429 가 결과와 무관한 필드에 있어도 429 로 오해하지 않는다. cost 필드가 없는 것은 괜찮다.
  const ok = await fetchClaude(fakeClaude({ stdout: result({ duration_ms: 429, total_cost_usd: undefined }) }), TIMEOUT_MS);
  assert.strictEqual(ok.claude.windows['5h'].used, 12);
});

// ---------- refreshSource('claude') ----------

test('refreshSource(claude): 성공 값을 저장하고, 5분 간격과 자동 조회 끄기를 지킨다', async () => {
  reset();
  const record = path.join(newDir('rec'), 'runs');
  const bins = { claude: fakeClaude({ record, stdout: result(), config: configOf(0), stampConfig: true }) };
  assert.strictEqual(await refreshSource('claude', { bins }), true);
  const saved = readJson(CACHE);
  assert.strictEqual(saved.providers.claude.windows['5h'].used, 21);
  assert.strictEqual(saved.fetchedGen, saved.claimGen);
  assert.strictEqual(saved.errorCode, null);
  assert.ok(!/SECRET|secret@|accountUuid|emailAddress|limit_dollars|used_credits|extra_usage|oauthAccount/.test(fs.readFileSync(CACHE, 'utf8')), '계정·금액 필드가 캐시에 들어가면 안 된다');
  if (!IS_WIN) assert.strictEqual(fs.statSync(CACHE).mode & 0o777, 0o600);

  await refreshSource('claude', { bins });
  assert.strictEqual(runs(record).length, 1, '간격 안에서는 다시 실행하지 않는다');
  writeJsonAtomic(CACHE, { ...saved, checkedAt: Date.now() - 6 * MIN });
  await refreshSource('claude', { bins, claudeCliPoll: false });
  assert.strictEqual(runs(record).length, 1, '자동 조회를 끄면 간격이 지나도 실행하지 않는다');
  await refreshSource('claude', { bins });
  assert.strictEqual(runs(record).length, 2);
  await refreshSource('claude', { bins, claudeCliPoll: false, force: true });
  assert.strictEqual(runs(record).length, 3, '수동 새로고침은 실행한다');
});

test('refreshSource(claude): 구버전 CLI 는 한 번만 토큰을 쓰고 자동·수동 모두 막히며, CLI 가 바뀌면 다시 조회한다', async () => {
  reset();
  const record = path.join(newDir('rec'), 'runs');
  const bins = { claude: fakeClaude({ record, stdout: result({ num_turns: 1, total_cost_usd: 0.02 }) }) };
  await refreshSource('claude', { bins });
  let saved = readJson(CACHE);
  assert.strictEqual(saved.errorCode, ERROR_CODES.UNSUPPORTED_CLI);
  assert.strictEqual(saved.unsupportedCli, true);
  assert.ok(saved.backoffUntil > Date.now() + 5 * H);

  // 훅이 값을 써서 오류 표시가 지워져도 차단은 남는다.
  updateClaudeCache({ five_hour: { used_percentage: 5, resets_at: Math.floor((Date.now() + H) / 1000) } });
  writeJsonAtomic(CACHE, { ...readJson(CACHE), checkedAt: 1 });
  await refreshSource('claude', { bins });
  assert.strictEqual(runs(record).length, 1, '자동 조회가 토큰을 다시 태우면 안 된다');
  await refreshSource('claude', { bins, force: true });
  assert.strictEqual(runs(record).length, 1, '같은 CLI 는 수동으로 눌러도 실행하지 않는다');
  assert.strictEqual(readJson(CACHE).errorCode, ERROR_CODES.UNSUPPORTED_CLI);
  // 대기 시간이 끝나도 같은 CLI 를 자동으로 다시 부르지 않는다.
  writeJsonAtomic(CACHE, { ...readJson(CACHE), checkedAt: 1, backoffUntil: Date.now() - 1 });
  await refreshSource('claude', { bins });
  assert.strictEqual(runs(record).length, 1);

  writeJsonAtomic(CACHE, { ...readJson(CACHE), checkedAt: 1, backoffUntil: Date.now() + H });
  await refreshSource('claude', { bins: { claude: fakeClaude({ stdout: result() }) } });
  saved = readJson(CACHE);
  assert.strictEqual(saved.errorCode, null);
  assert.strictEqual(saved.unsupportedCli, true, '다른 구버전 CLI 의 기록은 남는다');
  assert.strictEqual(saved.unsupportedCliSigs.length, 1);
  assert.strictEqual(providers.loadAll().sources.claude.blocked, false);
  assert.strictEqual(saved.providers.claude.windows.weekly.used, 34.5);
});

test('refreshSource(claude): 429 면 15분 동안 자동 조회를 쉬고 마지막 값은 남기며, 수동은 시도한다', async () => {
  reset();
  const good = { checkedAt: 1, fetchedAt: Date.now() - H, claimGen: 4, custom: 'keep', providers: { claude: { windows: { '5h': { used: 8, resetsAt: Date.now() + H } } } } };
  writeJsonAtomic(CACHE, good);
  const record = path.join(newDir('rec'), 'runs');
  const bins = { claude: fakeClaude({ record, stdout: result({ is_error: true, result: '429' }) }) };
  await refreshSource('claude', { bins });
  const saved = readJson(CACHE);
  assert.strictEqual(saved.errorCode, ERROR_CODES.RATE_LIMITED);
  assert.ok(Math.abs(saved.backoffUntil - Date.now() - 15 * MIN) < 30000);
  assert.strictEqual(saved.fetchedAt, good.fetchedAt);
  assert.strictEqual(saved.custom, 'keep');
  assert.deepStrictEqual(saved.providers, good.providers);

  writeJsonAtomic(CACHE, { ...saved, checkedAt: Date.now() - 10 * MIN });
  await refreshSource('claude', { bins });
  assert.strictEqual(runs(record).length, 1, '대기 중에는 간격이 지나도 쉰다');
  await refreshSource('claude', { force: true, bins: { claude: fakeClaude({ record, stdout: result() }) } });
  assert.strictEqual(runs(record).length, 2);
  assert.strictEqual(readJson(CACHE).errorCode, null);
  assert.ok(!readJson(CACHE).backoffUntil);
});

test('refreshSource(claude): 실행 중 잠금을 잡지 않아 훅이 쓸 수 있고, 창별로 더 늦은 관측이 남는다', async () => {
  reset();
  const delayMs = IS_WIN ? 2500 : 700;
  const record = path.join(newDir('rec'), 'runs');
  const pending = refreshSource('claude', { force: true, bins: { claude: fakeClaude({ record, stdout: result(), delayMs }) } });
  // 버전 확인 뒤 /usage 가 실제로 시작될 때까지 기다린다.
  while (!fs.existsSync(record)) await new Promise((r) => setTimeout(r, 10));
  assert.ok(!fs.existsSync(lockFile('claude')), 'CLI 실행 중에는 잠금이 없어야 한다');
  assert.strictEqual(updateClaudeCache({ five_hour: { used_percentage: 66, resets_at: Math.floor((Date.now() + H) / 1000) } }), true);
  await pending;
  const saved = readJson(CACHE);
  assert.strictEqual(saved.providers.claude.windows['5h'].used, 66, '실행 중 훅이 쓴 더 새 값이 남아야 한다');
  assert.strictEqual(saved.providers.claude.windows.weekly.used, 34.5);
  assert.ok(saved.claimGen >= 1 && saved.fetchedGen === saved.claimGen);
});

// ---------- 합치기 규칙 ----------

test('mergeClaude: 훅은 세대·checkedAt·모르는 필드를 지우지 않고, cli 값은 낮아져도 반영한다', () => {
  const now = Date.now();
  const resets = Math.floor((now + 2 * H) / 1000);
  const prev = { checkedAt: now - 9000, claimGen: 7, fetchedGen: 6, backoffUntil: 123, custom: { a: 1 }, fetchedAt: now - 2 * MIN, providers: { claude: { plan: 'max', windows: { '5h': { used: 80, resetsAt: resets * 1000, sampledAt: now - 2 * MIN } } } } };
  const hook = mergeClaude(prev, { five_hour: { used_percentage: 81, resets_at: resets } }, now);
  for (const k of ['checkedAt', 'claimGen', 'fetchedGen', 'backoffUntil', 'custom']) assert.deepStrictEqual(hook[k], prev[k], k);
  assert.strictEqual(hook.providers.claude.plan, 'max');
  assert.strictEqual(hook.fetchedAt, now);

  const lower = { five_hour: { used_percentage: 3, resets_at: resets } };
  assert.strictEqual(mergeClaude(prev, lower, now), null, '훅의 낮은 값은 옛 세션일 수 있어 버린다');
  assert.strictEqual(mergeClaude(prev, lower, now, { sourceType: 'cli', sampledAt: now }).providers.claude.windows['5h'].used, 3);
  assert.strictEqual(mergeClaude(prev, lower, now, { sourceType: 'cli', sampledAt: now - 5 * MIN }), null, '더 옛 관측이면 cli 값도 버린다');
});

test('mergeClaude: notInstalled 는 CLI 조회 결과만 해제한다', () => {
  const now = Date.now();
  const rate = { five_hour: { used_percentage: 10, resets_at: Math.floor((now + H) / 1000) } };
  const prev = { notInstalled: true };
  assert.strictEqual(mergeClaude(prev, rate, now).notInstalled, true);
  assert.strictEqual(mergeClaude(prev, rate, now, { sourceType: 'local', sampledAt: now }).notInstalled, true);
  assert.strictEqual(mergeClaude(prev, rate, now, { sourceType: 'cli', sampledAt: now }).notInstalled, false);
});

test('refreshSource(claude): 429 기록이 claude-gate.json 의 구버전 차단을 지우지 않는다', async () => {
  reset();
  const gateFile = path.join(process.env.AI_USAGE_CACHE_DIR, 'claude-gate.json');
  writeJsonAtomic(gateFile, { unsupportedCli: true, unsupportedCliSig: 'old-cli', backoffUntil: 1 });
  await refreshSource('claude', { force: true, bins: { claude: fakeClaude({ stdout: result({ is_error: true, result: '429' }) }) } });
  const gate = readJson(gateFile);
  assert.strictEqual(gate.unsupportedCli, true);
  assert.strictEqual(gate.unsupportedCliSig, 'old-cli');
  assert.ok(gate.backoffUntil > Date.now());
});

const gateFileOf = () => path.join(process.env.AI_USAGE_CACHE_DIR, 'claude-gate.json');
const oldCli = (record) => fakeClaude({ record, stdout: result({ num_turns: 1 }) });
// 조회 간격이 지난 것처럼 만든다.
const expire = (over = {}) => {
  const cur = readJson(CACHE);
  writeJsonAtomic(CACHE, { ...cur, checkedAt: 1, ...(cur.versionCheckedAt ? { versionCheckedAt: 1 } : {}), ...over });
};

test('refreshSource(claude): 구버전 차단 뒤 새 CLI 의 429·시간 초과 대기를 지킨다', async () => {
  reset();
  const record = path.join(newDir('rec'), 'runs');
  await refreshSource('claude', { bins: { claude: oldCli() } });
  const bins = { claude: fakeClaude({ record, stdout: result({ is_error: true, result: '429' }) }) };
  expire();
  await refreshSource('claude', { bins });
  assert.strictEqual(runs(record).length, 1, '업그레이드한 CLI 는 바로 조회한다');
  assert.ok(Math.abs(readJson(CACHE).backoffUntil - Date.now() - 15 * MIN) < 30000);
  assert.strictEqual(providers.loadAll().sources.claude.blocked, false, '새 CLI 는 차단 상태가 아니다');
  expire();
  await refreshSource('claude', { bins });
  assert.strictEqual(runs(record).length, 1, '15분 대기 중에는 자동 조회하지 않는다');
  // 시간 초과 뒤의 30분 대기(실제 시간 초과는 25초가 걸리므로 상태만 만든다)
  expire({ backoffUntil: Date.now() + 30 * MIN });
  await refreshSource('claude', { bins });
  assert.strictEqual(runs(record).length, 1);
  expire({ backoffUntil: Date.now() - 1 });
  await refreshSource('claude', { bins });
  assert.strictEqual(runs(record).length, 2);
});

test('refreshSource(claude): 새 CLI 가 성공해도 다른 구버전 CLI 의 차단은 남는다', async () => {
  reset();
  const [recA, recC] = [path.join(newDir('rec'), 'a'), path.join(newDir('rec'), 'c')];
  const a = { claude: oldCli(recA) };
  const c = { claude: oldCli(recC) };
  const b = { claude: fakeClaude({ stdout: result() }) };
  await refreshSource('claude', { bins: a });
  expire();
  await refreshSource('claude', { bins: c });
  assert.strictEqual(readJson(CACHE).unsupportedCliSigs.length, 2);

  await refreshSource('claude', { bins: b, force: true });
  let saved = readJson(CACHE);
  assert.strictEqual(saved.unsupportedCli, true);
  assert.strictEqual(saved.unsupportedCliSigs.length, 2);
  assert.ok(!saved.backoffUntil);
  assert.strictEqual(readJson(gateFileOf()).unsupportedCliSigs.length, 2);
  assert.ok(!readJson(gateFileOf()).backoffUntil);
  assert.strictEqual(providers.loadAll().sources.claude.blocked, false);

  for (const bins of [a, c]) {
    expire();
    await refreshSource('claude', { bins });
    await refreshSource('claude', { bins, force: true });
  }
  assert.strictEqual(runs(recA).length, 1, '구버전 A 는 여전히 막힌다');
  assert.strictEqual(runs(recC).length, 1, '구버전 C 는 여전히 막힌다');
  assert.strictEqual(providers.loadAll().sources.claude.blocked, true);
});

test('refreshSource(claude): 차단 목록은 최대 16개이고 마지막 항목이 빠지면 해제한다', async () => {
  reset();
  const many = Array.from({ length: 20 }, (_, i) => `old-${i}`);
  writeJsonAtomic(gateFileOf(), { unsupportedCli: true, unsupportedCliSigs: many });
  await refreshSource('claude', { bins: { claude: oldCli() } });
  const sigs = readJson(CACHE).unsupportedCliSigs;
  assert.strictEqual(sigs.length, 16);
  assert.strictEqual(sigs[0], 'old-5');

  // 목록의 유일한 CLI 가 (대기 뒤 수동 조회에서) 성공하면 해제하고 gate 파일을 지운다.
  reset();
  const flag = path.join(newDir('flag'), 'fixed');
  const bin = makeFakeCli(newDir('claude'), 'claude', `process.stdout.write(require('fs').existsSync(${JSON.stringify(flag)}) ? ${JSON.stringify(result())} : ${JSON.stringify(result({ num_turns: 1 }))});`);
  await refreshSource('claude', { bins: { claude: bin } });
  fs.writeFileSync(flag, '');
  expire({ backoffUntil: Date.now() - 1 });
  await refreshSource('claude', { bins: { claude: bin }, force: true });
  assert.strictEqual(readJson(CACHE).unsupportedCli, false);
  assert.deepStrictEqual(readJson(CACHE).unsupportedCliSigs, []);
  assert.ok(!fs.existsSync(gateFileOf()));
});

test('구버전 CLI: 다른 CLI 의 만료된 429 대기로 풀리지 않고, 돌아오면 blocked 가 바로 켜지며, CLI 가 없어지면 바로 알린다', async () => {
  reset();
  const oldRuns = path.join(newDir('rec'), 'runs');
  const old = { claude: oldCli(oldRuns) };
  const next = { claude: fakeClaude({ stdout: result({ is_error: true, result: '429' }) }) };
  await refreshSource('claude', { bins: old });
  const oldSig = readJson(CACHE).cliSig;
  await refreshSource('claude', { force: true, bins: next });
  assert.strictEqual(readJson(CACHE).backoffCode, ERROR_CODES.RATE_LIMITED);

  expire({ backoffUntil: Date.now() - 1 });
  await refreshSource('claude', { force: true, bins: old });
  assert.strictEqual(runs(oldRuns).length, 1, '구버전 CLI 는 다시 실행하지 않는다');

  // 새 CLI 를 쓰던 상태에서 구버전으로 돌아옴: 자동 조회는 건너뛰되 cliSig 만 갱신한다.
  expire({ cliSig: 'newer', unsupportedCli: false });
  assert.strictEqual(providers.loadAll().sources.claude.blocked, false);
  assert.strictEqual(await refreshSource('claude', { bins: old }), true);
  assert.strictEqual(readJson(CACHE).cliSig, oldSig);
  assert.strictEqual(readJson(CACHE).checkedAt, 1);
  assert.strictEqual(providers.loadAll().sources.claude.blocked, true);
  assert.strictEqual(runs(oldRuns).length, 1);

  const pause = { backoffUntil: Date.now() + H, backoffCode: ERROR_CODES.UNSUPPORTED_CLI };
  expire(pause);
  await refreshSource('claude', { resolveBin: () => null });
  assert.strictEqual(readJson(CACHE).notInstalled, true);
  expire(pause);
  await refreshSource('claude', { bins: { claude: path.join(SANDBOX, 'no-such-claude') } });
  assert.strictEqual(readJson(CACHE).errorCode, ERROR_CODES.INVALID_PATH);
});

test('cachedUsageUtilization: 허용한 필드만 뽑고, 기존 관측보다 새로울 때만 합친다', () => {
  reset();
  const now = Date.now();
  const picked = extractClaudeLocalUsage(configOf(now));
  assert.deepStrictEqual(Object.keys(picked).sort(), ['fetchedAtMs', 'windows']);
  assert.deepStrictEqual(Object.keys(picked.windows).sort(), ['5h', 'weekly']);
  assert.deepStrictEqual(Object.keys(picked.windows['5h']).sort(), ['resetsAt', 'used']);
  assert.strictEqual(extractClaudeLocalUsage({ cachedUsageUtilization: { utilization: { five_hour: { utilization: 1 } } } }), null, '관측 시각이 없으면 쓰지 않는다');

  const measured = (at) => ({ checkedAt: at, fetchedAt: at, claimGen: 2, providers: { claude: { windows: { '5h': { used: 50, resetsAt: now + H, sampledAt: at } } } } });
  // 옛 보조 값 → 그대로
  writeJsonAtomic(CACHE, measured(now - MIN));
  fs.writeFileSync(CONFIG, JSON.stringify(configOf(now - 10 * MIN)));
  const before = fs.readFileSync(CACHE, 'utf8');
  assert.strictEqual(syncClaudeLocalCache(), false);
  assert.strictEqual(fs.readFileSync(CACHE, 'utf8'), before);
  // 미래 시각(시계 어긋남) → 쓰지 않는다
  fs.writeFileSync(CONFIG, JSON.stringify(configOf(now + H)));
  assert.strictEqual(syncClaudeLocalCache(), false);

  // 새 보조 값 → 합치되, 관측 시각은 지금이 아니라 그 값이 조회된 시각
  const at = now - 5000;
  fs.writeFileSync(CONFIG, JSON.stringify(configOf(at)));
  assert.strictEqual(syncClaudeLocalCache(), true);
  let saved = readJson(CACHE);
  assert.strictEqual(saved.providers.claude.windows['5h'].used, 21);
  assert.strictEqual(saved.providers.claude.windows['5h'].sampledAt, at);
  assert.strictEqual(saved.fetchedAt, at);
  assert.strictEqual(saved.claimGen, 2);
  assert.ok(!/SECRET|secret@/.test(fs.readFileSync(CACHE, 'utf8')));

  // 리셋 시각이 없는 보조 값은 새로워도 유효한 실측 창을 덮지 않는다.
  writeJsonAtomic(CACHE, measured(now - MIN));
  const noReset = configOf(now - 2000, 1, 2);
  noReset.cachedUsageUtilization.utilization.five_hour.resets_at = null;
  fs.writeFileSync(CONFIG, JSON.stringify(noReset));
  syncClaudeLocalCache();
  saved = readJson(CACHE);
  assert.strictEqual(saved.providers.claude.windows['5h'].used, 50);
  assert.strictEqual(saved.providers.claude.windows.weekly.used, 2.4);
});

// ---------- 손상 캐시·권한·오류 문구 ----------

test('손상된 캐시: 실패로는 건드리지 않고, 성공한 값이 있을 때만 .corrupt 로 백업하고 바꾼다', async () => {
  reset();
  assert.strictEqual(readJsonDetailed(CACHE).status, 'missing');
  const garbage = '{"providers": {"claude"';
  fs.writeFileSync(CACHE, garbage);
  assert.strictEqual(readJsonDetailed(CACHE).status, 'corrupt_or_error');
  const record = path.join(newDir('rec'), 'runs');
  const bad = { claude: fakeClaude({ record, stdout: result({ is_error: true, result: '429' }) }) };
  await refreshSource('claude', { bins: bad });
  assert.strictEqual(fs.readFileSync(CACHE, 'utf8'), garbage);
  await refreshSource('claude', { bins: bad, claudeRefreshMs: 1 });
  assert.strictEqual(runs(record).length, 1, '기록할 수 없어도 같은 프로세스에서는 대기를 지킨다');

  await refreshSource('claude', { force: true, bins: { claude: fakeClaude({ stdout: result() }) } });
  assert.strictEqual(readJson(CACHE).providers.claude.windows['5h'].used, 12);
  assert.strictEqual(fs.readFileSync(`${CACHE}.corrupt`, 'utf8'), garbage);
  if (!IS_WIN) assert.strictEqual(fs.statSync(`${CACHE}.corrupt`).mode & 0o777, 0o600);

  // 훅도 같은 규칙을 따른다.
  fs.writeFileSync(CACHE, '[1,2]');
  assert.strictEqual(updateClaudeCache({}), false);
  assert.strictEqual(fs.readFileSync(CACHE, 'utf8'), '[1,2]');
  assert.strictEqual(updateClaudeCache({ five_hour: { used_percentage: 9 } }), true);
  assert.strictEqual(fs.readFileSync(`${CACHE}.corrupt`, 'utf8'), '[1,2]');
});

test('손상된 캐시: 차단·대기는 claude-gate.json 에 남아 다른 프로세스와 훅이 새로 만든 캐시에도 적용된다', async () => {
  for (const [out, code] of [
    [result({ num_turns: 1 }), ERROR_CODES.UNSUPPORTED_CLI],
    [result({ is_error: true, result: '429' }), ERROR_CODES.RATE_LIMITED],
  ]) {
    reset();
    fs.writeFileSync(CACHE, '{broken');
    const record = path.join(newDir('rec'), 'runs');
    const bin = fakeClaude({ record, stdout: out });
    await refreshSource('claude', { bins: { claude: bin } });
    const gateFile = path.join(process.env.AI_USAGE_CACHE_DIR, 'claude-gate.json');
    assert.ok(readJson(gateFile).backoffUntil > Date.now(), code);
    if (!IS_WIN) assert.strictEqual(fs.statSync(gateFile).mode & 0o777, 0o600);
    assert.strictEqual(providers.loadAll().sources.claude.blocked, code === ERROR_CODES.UNSUPPORTED_CLI);
    // 새 프로세스(메모리 기억 없음)
    const again = () => {
      const script = `require(${JSON.stringify(path.join(ROOT, 'lib', 'providers'))}).refreshSource('claude', { claudeRefreshMs: 1, bins: { claude: ${JSON.stringify(bin)} } })`;
      assert.strictEqual(spawnSync(process.execPath, ['-e', script], { env: process.env, timeout: TIMEOUT_MS }).status, 0);
    };
    again();
    assert.strictEqual(runs(record).length, 1, code);
    // 훅이 차단 필드 없는 새 캐시를 만든 뒤에도 유지된다.
    updateClaudeCache({ five_hour: { used_percentage: 9 } });
    again();
    assert.strictEqual(runs(record).length, 1, code);
    await refreshSource('claude', { force: true, bins: { claude: fakeClaude({ stdout: result() }) } });
    if (code === ERROR_CODES.RATE_LIMITED) assert.ok(!fs.existsSync(gateFile), '성공하면 지운다');
    else {
      assert.strictEqual(readJson(gateFile).unsupportedCliSigs.length, 1, '다른 구버전 CLI 의 차단은 남는다');
      assert.ok(!readJson(gateFile).backoffUntil);
    }
  }
});

test('fetchClaude: 사용률을 읽을 수 있으면 글에 429·rate limit 이 있어도 성공이다', async () => {
  reset();
  const text = 'Current session: 12% used\nTip: rate limit details (429)';
  const out = await fetchClaude(fakeClaude({ stdout: result({ result: text }) }), TIMEOUT_MS);
  assert.strictEqual(out.claude.windows['5h'].used, 12);
});

test('writeJsonAtomic: 새 파일은 0600, 기존 파일의 권한은 유지한다', { skip: IS_WIN }, () => {
  const file = path.join(newDir('mode'), 'x.json');
  writeJsonAtomic(file, { a: 1 });
  assert.strictEqual(fs.statSync(file).mode & 0o777, 0o600);
  fs.chmodSync(file, 0o644);
  writeJsonAtomic(file, { a: 2 });
  assert.strictEqual(fs.statSync(file).mode & 0o777, 0o644);
});

test('오류 문구는 한 줄 200자 이내로 줄여 저장한다', async () => {
  reset();
  const dump = `line1\nline2 ${'x'.repeat(2000)}`;
  await refreshSource('claude', { force: true, bins: { claude: fakeClaude({ stdout: result({ is_error: true, result: dump }) }) } });
  const { error } = readJson(CACHE);
  assert.match(error, /line1 line2/);
  assert.ok(error.length <= 200 && !error.includes('\n'));
});

// ---------- 터미널 도구·훅 ----------

test('bin: --source 는 고른 도구만 조회하고, 모르는 이름은 거부하며, 훅은 재귀 방지 환경에서 쓰지 않는다', () => {
  reset();
  const record = path.join(newDir('rec'), 'runs');
  const bin = fakeClaude({ record, stdout: result() });
  const env = { ...process.env, PATH: [path.dirname(bin), process.env.PATH].join(path.delimiter), AI_USAGE_LANG: 'en' };
  const run = (args, extra = {}) => spawnSync(process.execPath, [path.join(ROOT, 'bin', 'ai-usage.js'), ...args], { env: { ...env, ...extra }, encoding: 'utf8' });

  const one = run(['--source', 'claude']);
  assert.strictEqual(one.status, 0, one.stderr);
  assert.match(one.stdout, /claude\s+5h\s+Used\s+12%/);
  assert.strictEqual(runs(record).length, 1);
  assert.ok(!fs.existsSync(cacheFile('codex')) && !fs.existsSync(cacheFile('agy')), '고르지 않은 도구는 조회하지 않는다');
  // --auto: 간격이 지나지 않았으므로 실행하지 않는다. 자동 조회를 끄면 간격이 지나도 마찬가지다.
  run(['--source', 'claude', '--auto']);
  writeJsonAtomic(CACHE, { ...readJson(CACHE), checkedAt: 1 });
  run(['--source=claude', '--auto'], { AI_USAGE_CLAUDE_CLI_POLL: '0' });
  assert.strictEqual(runs(record).length, 1);
  const bad = run(['--source', 'nope']);
  assert.strictEqual(bad.status, 1);
  assert.match(bad.stderr, /--source must be one of/);

  reset();
  const input = JSON.stringify({ rate_limits: { five_hour: { used_percentage: 40, resets_at: Math.floor((Date.now() + H) / 1000) } } });
  const hook = (extra) => spawnSync(process.execPath, [path.join(ROOT, 'bin', 'claude-statusline.js')], { env: { ...env, ...extra }, input, encoding: 'utf8' });
  assert.strictEqual(hook({ AI_USAGE_BAR_NO_HOOK: '1' }).status, 0);
  assert.ok(!fs.existsSync(CACHE));
  hook({});
  assert.strictEqual(readJson(CACHE).providers.claude.windows['5h'].used, 40);
});

// ---------- 버전 사전 검사·실패 판정·격리 ----------

test('구버전 CLI(--version < 2.1.296)는 /usage 를 한 번도 실행하지 않고 차단한다', async () => {
  reset();
  const record = path.join(newDir('rec'), 'runs');
  for (const version of ['2.1.145', '2.1.295', '1.9.999']) {
    const e = await rejects(fetchClaude(fakeClaude({ record, stdout: result(), version }), TIMEOUT_MS));
    assert.strictEqual(e.errorCode, ERROR_CODES.UNSUPPORTED_CLI, version);
  }
  await refreshSource('claude', { bins: { claude: fakeClaude({ record, stdout: result(), version: '2.1.145' }) } });
  assert.strictEqual(runs(record).length, 0);
  const saved = readJson(CACHE);
  assert.strictEqual(saved.errorCode, ERROR_CODES.UNSUPPORTED_CLI);
  assert.strictEqual(saved.unsupportedCliSigs.length, 1);
  assert.ok(saved.backoffUntil > Date.now() + 5 * H);
  assert.strictEqual(providers.loadAll().sources.claude.blocked, true);
  for (const version of ['2.1.296', '2.2.0', '3.0.0']) await fetchClaude(fakeClaude({ record, stdout: result(), version }), TIMEOUT_MS);
  assert.strictEqual(runs(record).length, 3);
});

test('파일이 그대로인 래퍼라도 --version 이 오르면 차단을 바로 푼다', async () => {
  reset();
  const flag = path.join(newDir('flag'), 'version');
  const record = path.join(newDir('rec'), 'runs');
  const body = `
const fs = require('fs');
if (process.argv[2] === '--version') fs.writeSync(1, fs.readFileSync(${JSON.stringify(flag)}, 'utf8') + ' (Claude Code)\\n');
else { fs.appendFileSync(${JSON.stringify(record)}, '{}\\n'); process.stdout.write(${JSON.stringify(result())}); }`;
  const bins = { claude: makeFakeCli(newDir('claude'), 'claude', body, { version: null }) };
  fs.writeFileSync(flag, '2.1.145');
  await refreshSource('claude', { bins });
  expire();
  await refreshSource('claude', { bins });
  assert.strictEqual(runs(record).length, 0);
  fs.writeFileSync(flag, '2.1.354');
  expire();
  await refreshSource('claude', { bins });
  assert.strictEqual(runs(record).length, 1);
  assert.strictEqual(readJson(CACHE).errorCode, null);
  assert.strictEqual(providers.loadAll().sources.claude.blocked, false);
});

test('실패 응답은 방금 갱신된 .claude.json 이 있어도 성공이 아니고, 정상 응답은 창별로 합친다', async () => {
  reset();
  const fail = async (text) => (await rejects(fetchClaude(fakeClaude({ stdout: result({ result: text }), config: configOf(0), stampConfig: true }), TIMEOUT_MS))).errorCode;
  assert.strictEqual(await fail('Failed to load usage data: rate limited'), ERROR_CODES.RATE_LIMITED);
  assert.strictEqual(await fail('Failed to load usage data'), ERROR_CODES.CLI_ERROR);

  const weeklyOnly = configOf(0);
  delete weeklyOnly.cachedUsageUtilization.utilization.five_hour;
  const out = await fetchClaude(fakeClaude({ stdout: result(), config: weeklyOnly, stampConfig: true }), TIMEOUT_MS);
  assert.strictEqual(out.claude.via, 'config');
  assert.strictEqual(out.claude.windows['5h'].used, 12);
  assert.strictEqual(out.claude.windows.weekly.used, 43.4);
});

test('AI_USAGE_HOME 격리 환경은 자식 claude 의 HOME·CLAUDE_CONFIG_DIR 에도 적용된다', async () => {
  reset();
  const record = path.join(newDir('rec'), 'runs');
  await fetchClaude(fakeClaude({ record, stdout: result() }), TIMEOUT_MS);
  const [run] = runs(record);
  assert.strictEqual(run.home, process.env.AI_USAGE_HOME);
  assert.strictEqual(run.configDir, path.join(process.env.AI_USAGE_HOME, '.claude'));
});

// --version 호출까지 세는 가짜 claude.
function countingCli(version) {
  const log = path.join(newDir('rec'), 'probes');
  const body = `
if (process.argv[2] === '--version') { const fs = require('fs'); fs.appendFileSync(${JSON.stringify(log)}, 'v\\n'); fs.writeSync(1, ${JSON.stringify(`${version} (Claude Code)\n`)}); }
else process.stdout.write(${JSON.stringify(result())});`;
  const bin = makeFakeCli(newDir('claude'), 'claude', body, { version: null });
  const probes = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').length : 0);
  return { bins: { claude: bin }, bin, probes };
}

test('429 대기 중에는 --version 도 실행하지 않고, 정상 조회는 한 번만 확인한다', async () => {
  reset();
  const cli = countingCli('2.1.354');
  await refreshSource('claude', { bins: cli.bins });
  assert.strictEqual(cli.probes(), 1);
  expire({ backoffUntil: Date.now() + H, backoffCode: ERROR_CODES.RATE_LIMITED });
  await refreshSource('claude', { bins: cli.bins });
  assert.strictEqual(cli.probes(), 1);
});

test('차단된 CLI 는 간격당 한 번만 버전을 확인하고, 미설치에서 돌아오면 바로 복구하며, 파일이 바뀌면 알아챈다', async () => {
  reset();
  const cli = countingCli('2.1.145');
  await refreshSource('claude', { bins: cli.bins });
  expire({ notInstalled: true, cliSig: null });
  assert.strictEqual(await refreshSource('claude', { bins: cli.bins }), true);
  assert.strictEqual(readJson(CACHE).notInstalled, false);
  assert.strictEqual(providers.loadAll().sources.claude.blocked, true);
  for (let i = 0; i < 3; i++) assert.strictEqual(await refreshSource('claude', { bins: cli.bins }), false);
  assert.strictEqual(cli.probes(), 2);
  fs.appendFileSync(cli.bin, IS_WIN ? '\r\nrem updated\r\n' : '\n// updated\n');
  await refreshSource('claude', { bins: cli.bins });
  assert.ok(cli.probes() > 2);
});

test('성공하면 같은 파일의 다른 @버전 차단 기록도 지운다', async () => {
  reset();
  const cli = countingCli('2.1.354');
  await refreshSource('claude', { bins: cli.bins });
  const base = readJson(CACHE).cliSig.split('@')[0];
  expire({ unsupportedCli: true, unsupportedCliSigs: [`${base}@2.1.145`, 'other@2.1.145'] });
  await refreshSource('claude', { bins: cli.bins, force: true });
  assert.deepStrictEqual(readJson(CACHE).unsupportedCliSigs, ['other@2.1.145']);
});

test('CLI 가 없으면 구버전 차단 기록이 있어도 blocked 로 표시하지 않는다', async () => {
  reset();
  await refreshSource('claude', { bins: { claude: oldCli() } });
  expire();
  await refreshSource('claude', { resolveBin: () => null });
  assert.strictEqual(readJson(CACHE).notInstalled, true);
  assert.strictEqual(providers.loadAll().sources.claude.blocked, false);
  writeJsonAtomic(CACHE, { ...readJson(CACHE), notInstalled: false, cliSig: null });
  assert.strictEqual(providers.loadAll().sources.claude.blocked, false);
});
