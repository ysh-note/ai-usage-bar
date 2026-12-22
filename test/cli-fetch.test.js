'use strict';
// 실제 자식 프로세스(가짜 codex / agy CLI)를 띄워 fetchCodex·fetchAgy·resolveBin·refreshSource 를 확인한다.
// Windows 에서는 가짜 CLI 가 .cmd 이므로 cmd.exe 인용·PATHEXT·NUL·taskkill 분기까지 실제로 지난다.
// 모든 파일 작업은 임시 폴더 안에서만 한다.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const SANDBOX = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-usage-cli-'));
process.env.AI_USAGE_HOME = path.join(SANDBOX, 'home');
process.env.AI_USAGE_CACHE_DIR = path.join(SANDBOX, 'cache');
process.env.AI_USAGE_DATA_DIR = path.join(SANDBOX, 'data');
fs.mkdirSync(process.env.AI_USAGE_HOME, { recursive: true });
process.on('exit', () => fs.rmSync(SANDBOX, { recursive: true, force: true }));

const providers = require('../lib/providers');
const { fetchCodex, fetchAgy, resolveBin, refreshSource, readJson, writeJsonAtomic, cacheFile, lockFile, tryAcquireLock, classifyError, ERROR_CODES } =
  providers;
const { makeFakeCli, IS_WIN } = require('./helpers/fake-cli');
const pkg = require('../package.json');

const H = 3600000;
// cmd.exe 를 거치는 Windows 는 프로세스 시작이 느리다.
const TIMEOUT_MS = IS_WIN ? 4000 : 1000;
let seq = 0;

function freshDir(name) {
  const dir = path.join(SANDBOX, `${name}-${++seq}`);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function resetCache() {
  fs.rmSync(process.env.AI_USAGE_CACHE_DIR, { recursive: true, force: true });
  fs.mkdirSync(process.env.AI_USAGE_CACHE_DIR, { recursive: true });
}

// ---------- 가짜 CLI 본문 ----------

// app-server 흉내. cfg: { record, pidFile, result, initError, readError, noise, split, hang, exitEarly, delayMs }
function fakeCodex(cfg = {}) {
  const body = `
const fs = require('fs');
const CFG = ${JSON.stringify(cfg)};
const msgs = [];
const save = () => CFG.record && fs.writeFileSync(CFG.record, JSON.stringify({ argv: process.argv.slice(2), msgs }));
if (CFG.pidFile) fs.writeFileSync(CFG.pidFile, String(process.pid));
save();
if (CFG.exitEarly !== undefined) process.exit(CFG.exitEarly);
const out = (o) => {
  const s = JSON.stringify(o);
  if (!CFG.split) return process.stdout.write(s + '\\n');
  process.stdout.write(s.slice(0, 7));
  setTimeout(() => process.stdout.write(s.slice(7) + '\\n'), 30);
};
if (CFG.noise) process.stdout.write('booting codex...\\n\\n{not json\\n[1,2]\\n"str"\\n');
if (CFG.hang) setInterval(() => {}, 1000);
let buf = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (c) => {
  buf += c;
  let i;
  while ((i = buf.indexOf('\\n')) >= 0) {
    const line = buf.slice(0, i);
    buf = buf.slice(i + 1);
    const m = JSON.parse(line);
    msgs.push(m);
    save();
    if (CFG.hang) continue;
    if (m.id === 0) out(CFG.initError ? { id: 0, error: { message: CFG.initError } } : { id: 0, result: {} });
    if (m.id === 1) {
      const reply = () => out(CFG.readError ? { id: 1, error: { message: CFG.readError } } : { id: 1, result: CFG.result });
      if (CFG.delayMs) setTimeout(reply, CFG.delayMs); else reply();
    }
  }
});
`;
  return makeFakeCli(freshDir('codex'), 'codex', body);
}

// `agy usage --json` 흉내. cfg: { record, pidFile, stdout, stderr, code, hang, bigOutput, delayMs }
function fakeAgy(cfg = {}) {
  const body = `
const fs = require('fs');
const CFG = ${JSON.stringify(cfg)};
if (CFG.pidFile) fs.writeFileSync(CFG.pidFile, String(process.pid));
if (CFG.record) fs.writeFileSync(CFG.record, JSON.stringify({ argv: process.argv.slice(2) }));
function run() {
  if (CFG.bigOutput) process.stdout.write(' '.repeat(5 * 1024 * 1024));
  if (CFG.stderr) process.stderr.write(CFG.stderr);
  if (CFG.stdout !== undefined) process.stdout.write(CFG.stdout);
  process.exitCode = CFG.code || 0;
}
if (CFG.hang) setInterval(() => {}, 1000);
else if (CFG.delayMs) setTimeout(run, CFG.delayMs);
else run();
`;
  return makeFakeCli(freshDir('agy'), 'agy', body);
}

function codexResult(usedPercent = 42, mins = 300) {
  return {
    rateLimits: {
      planType: 'plus',
      primary: { usedPercent, windowDurationMins: mins, resetsAt: Math.floor((Date.now() + 3 * H) / 1000) },
      secondary: { usedPercent: 9, windowDurationMins: 10080, resetsAt: Math.floor((Date.now() + 90 * H) / 1000) },
    },
  };
}

function agyJson() {
  const reset = new Date(Date.now() + 2 * H).toISOString();
  return {
    status: 'SUCCESS',
    command: {
      data: {
        groups: [
          { name: 'Gemini', buckets: [{ id: 'gemini-5h', window: '5h', remaining_fraction: 0.25, reset_time: reset }] },
          { name: '3P', buckets: [{ id: '3p-weekly', window: 'weekly', remaining_fraction: 1, reset_time: '1970-01-01T00:00:00Z' }] },
        ],
      },
    },
  };
}

async function rejects(promise) {
  try {
    await promise;
  } catch (e) {
    return e;
  }
  assert.fail('promise should have rejected');
}

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === 'EPERM';
  }
}

async function waitGone(pid, ms = 5000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (!alive(pid)) return true;
    await new Promise((r) => setTimeout(r, 25));
  }
  return !alive(pid);
}

// ---------- fetchCodex ----------

test('fetchCodex: initialize → initialized → rateLimits/read 순서로 묻고, clientInfo 버전은 package.json 과 같다', async () => {
  const record = path.join(freshDir('rec'), 'codex.json');
  const bin = fakeCodex({ record, result: codexResult(42), noise: true, split: true });
  const parsed = await fetchCodex(bin, TIMEOUT_MS * 5);
  assert.strictEqual(parsed.codex.plan, 'plus');
  assert.strictEqual(parsed.codex.windows['5h'].used, 42);
  assert.strictEqual(parsed.codex.windows.weekly.used, 9);
  assert.ok(parsed.codex.windows['5h'].resetsAt > Date.now());

  const seen = JSON.parse(fs.readFileSync(record, 'utf8'));
  assert.deepStrictEqual(seen.argv, ['app-server']);
  assert.deepStrictEqual(
    seen.msgs.map((m) => m.method),
    ['initialize', 'initialized', 'account/rateLimits/read']
  );
  assert.strictEqual(seen.msgs[0].params.clientInfo.version, pkg.version);
  assert.strictEqual(providers.clientVersion(), pkg.version);
});

test('fetchCodex: 오류 응답·빈 응답·조기 종료·실행 파일 없음을 각 오류 코드로 돌려준다', async () => {
  let e = await rejects(fetchCodex(fakeCodex({ initError: 'not logged in' }), TIMEOUT_MS * 5));
  assert.strictEqual(e.errorCode, ERROR_CODES.CLI_ERROR);
  assert.match(e.message, /not logged in/);

  e = await rejects(fetchCodex(fakeCodex({ readError: 'rate limit endpoint down' }), TIMEOUT_MS * 5));
  assert.strictEqual(e.errorCode, ERROR_CODES.CLI_ERROR);
  assert.match(e.message, /endpoint down/);

  e = await rejects(fetchCodex(fakeCodex({ result: { rateLimits: {} } }), TIMEOUT_MS * 5));
  assert.strictEqual(e.errorCode, ERROR_CODES.NO_DATA);

  e = await rejects(fetchCodex(fakeCodex({ exitEarly: 4 }), TIMEOUT_MS * 5));
  assert.strictEqual(e.errorCode, ERROR_CODES.CLI_ERROR);
  assert.match(e.message, /exited before responding/);

  e = await rejects(fetchCodex(path.join(SANDBOX, 'missing', IS_WIN ? 'codex.exe' : 'codex'), TIMEOUT_MS));
  assert.strictEqual(e.code, 'ENOENT');
  assert.strictEqual(classifyError(e), ERROR_CODES.NOT_INSTALLED);
});

test('fetchCodex: 응답이 없으면 시간 초과로 실패하고 자식 프로세스를 정리한다', async () => {
  const pidFile = path.join(freshDir('pid'), 'codex.pid');
  const started = Date.now();
  const e = await rejects(fetchCodex(fakeCodex({ hang: true, pidFile }), TIMEOUT_MS));
  assert.strictEqual(e.errorCode, ERROR_CODES.TIMEOUT);
  assert.ok(Date.now() - started >= TIMEOUT_MS - 50);
  const pid = Number(fs.readFileSync(pidFile, 'utf8'));
  assert.ok(await waitGone(pid), `가짜 codex(${pid}) 가 종료되어야 한다`);
});

// ---------- fetchAgy ----------

test('fetchAgy: 로그 파일을 null 장치로 보내는 인자로 실행하고 버킷을 묶음별로 나눈다', async () => {
  const record = path.join(freshDir('rec'), 'agy.json');
  const res = await fetchAgy(fakeAgy({ record, stdout: JSON.stringify(agyJson()) }), TIMEOUT_MS * 5);
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(record, 'utf8')).argv, ['--log-file', IS_WIN ? 'NUL' : '/dev/null', 'usage', '--json']);
  assert.strictEqual(res.gemini.windows['5h'].used, 75);
  assert.strictEqual(res.gemini.group, 'Gemini');
  assert.ok(res.gemini.windows['5h'].resetsAt > Date.now());
  assert.deepStrictEqual(res.agy3p.windows.weekly, { used: 0, resetsAt: null });
});

test('fetchAgy: 잘못된 JSON·실패 상태·빈 출력·빈 버킷·너무 큰 출력을 오류 코드로 구분한다', async () => {
  let e = await rejects(fetchAgy(fakeAgy({ stdout: '{"status":' }), TIMEOUT_MS * 5));
  assert.strictEqual(e.errorCode, ERROR_CODES.PARSE_ERROR);

  e = await rejects(fetchAgy(fakeAgy({ stdout: JSON.stringify({ status: 'UNAUTHENTICATED', response: 'please sign in' }) }), TIMEOUT_MS * 5));
  assert.strictEqual(e.errorCode, ERROR_CODES.CLI_ERROR);
  assert.match(e.message, /please sign in/);

  e = await rejects(fetchAgy(fakeAgy({ stderr: 'boom: no session\nmore detail\n', code: 3 }), TIMEOUT_MS * 5));
  assert.strictEqual(e.errorCode, ERROR_CODES.CLI_ERROR);
  assert.match(e.message, /code 3: boom: no session$/);

  e = await rejects(fetchAgy(fakeAgy({ stdout: JSON.stringify({ status: 'SUCCESS', command: { data: { groups: [] } } }) }), TIMEOUT_MS * 5));
  assert.strictEqual(e.errorCode, ERROR_CODES.NO_DATA);

  e = await rejects(fetchAgy(fakeAgy({ bigOutput: true }), TIMEOUT_MS * 5));
  assert.strictEqual(e.errorCode, ERROR_CODES.PARSE_ERROR);
  assert.match(e.message, /too large/);
});

test('fetchAgy: 끝나지 않으면 시간 초과로 실패하고 자식 프로세스를 정리한다', async () => {
  const pidFile = path.join(freshDir('pid'), 'agy.pid');
  const e = await rejects(fetchAgy(fakeAgy({ hang: true, pidFile }), TIMEOUT_MS));
  assert.strictEqual(e.errorCode, ERROR_CODES.TIMEOUT);
  const pid = Number(fs.readFileSync(pidFile, 'utf8'));
  assert.ok(await waitGone(pid), `가짜 agy(${pid}) 가 종료되어야 한다`);
});

// ---------- resolveBin ----------

// Windows 는 PATHEXT 의 대문자 확장자(.CMD)로 찾으므로 대소문자를 무시하고 비교한다.
function assertSameBin(actual, expected) {
  if (process.platform === 'win32' && typeof actual === 'string' && typeof expected === 'string') {
    assert.strictEqual(actual.toLowerCase(), expected.toLowerCase());
  } else {
    assert.strictEqual(actual, expected);
  }
}

test('resolveBin: PATH 순서대로 찾고, 실행 권한이 없는 파일은 건너뛰며, 없으면 null', async (t) => {
  const savedPath = process.env.PATH;
  t.after(() => {
    process.env.PATH = savedPath;
  });
  const name = `aub-fake-tool-${process.pid}`;
  const first = freshDir('path-a');
  const second = freshDir('path-b');
  const real = makeFakeCli(second, name, 'process.exit(0)');
  if (!IS_WIN) fs.writeFileSync(path.join(first, name), '#!/bin/sh\n', { mode: 0o644 }); // 실행 권한 없음
  process.env.PATH = [path.join(SANDBOX, 'nope'), first, second].join(path.delimiter);
  assertSameBin(resolveBin(name), real);

  // 앞쪽 폴더에 실행 가능한 같은 이름이 생기면 그쪽이 이긴다.
  const earlier = makeFakeCli(freshDir('path-c'), name, 'process.exit(0)');
  process.env.PATH = [path.dirname(earlier), second].join(path.delimiter);
  assertSameBin(resolveBin(name), earlier);

  assert.strictEqual(resolveBin(`aub-definitely-missing-${process.pid}`), null);
});

test('resolveBin: 직접 지정한 경로는 검증을 통과해야만 쓰고, PATH 로 대체하지 않는다', () => {
  const dir = path.join(process.env.AI_USAGE_HOME, 'tools');
  const tool = makeFakeCli(dir, 'mytool', 'process.exit(0)');
  assert.strictEqual(resolveBin('codex', tool), tool);
  // ~ 는 (격리된) 홈 폴더로 펼친다.
  const viaTilde = resolveBin('codex', `~/tools/${path.basename(tool)}`);
  assert.strictEqual(path.resolve(viaTilde), path.resolve(tool));

  for (const bad of [
    'codex', // 상대 경로
    'tools/mytool',
    `${tool}"`, // 따옴표
    `${tool}\nrm -rf x`, // 줄바꿈(앞뒤 공백은 trim 되므로 중간에 넣는다)
    path.join(SANDBOX, 'missing-tool'), // 없는 파일
    dir, // 폴더
  ]) {
    assert.strictEqual(resolveBin('codex', bad), null, JSON.stringify(bad));
  }
  if (!IS_WIN) {
    const noExec = path.join(dir, 'noexec');
    fs.writeFileSync(noExec, '#!/bin/sh\n', { mode: 0o644 });
    assert.strictEqual(resolveBin('codex', noExec), null);
  } else {
    const ps1 = path.join(dir, 'tool.ps1');
    fs.writeFileSync(ps1, '');
    assert.strictEqual(resolveBin('codex', ps1), null);
  }
});

// ---------- refreshSource ----------

test('refreshSource: 알 수 없는 source 와 자동 조회를 끈 claude 는 조회하지 않는다', async () => {
  resetCache();
  const mustNotResolve = () => assert.fail('CLI 를 찾으면 안 된다');
  assert.strictEqual(await refreshSource('claude', { claudeCliPoll: false, resolveBin: mustNotResolve }), false);
  assert.strictEqual(await refreshSource('nope', { force: true, resolveBin: mustNotResolve }), false);
  assert.deepStrictEqual(fs.readdirSync(process.env.AI_USAGE_CACHE_DIR), []);
});

test('refreshSource: 주기 안이면 CLI 를 띄우지 않고, 미래 checkedAt(시계 어긋남)은 무시하고 조회한다', async () => {
  resetCache();
  const record = path.join(freshDir('rec'), 'codex.json');
  const bin = fakeCodex({ record, result: codexResult(30) });
  writeJsonAtomic(cacheFile('codex'), { checkedAt: Date.now() - 1000 });
  assert.strictEqual(await refreshSource('codex', { refreshMs: 60000, bins: { codex: bin } }), false);
  assert.ok(!fs.existsSync(record), '주기 안에서는 CLI 를 실행하면 안 된다');

  writeJsonAtomic(cacheFile('codex'), { checkedAt: Date.now() + 10 * H });
  assert.strictEqual(await refreshSource('codex', { refreshMs: 60000, bins: { codex: bin } }), true);
  assert.ok(fs.existsSync(record));
  const saved = readJson(cacheFile('codex'));
  assert.strictEqual(saved.providers.codex.windows['5h'].used, 30);
  assert.strictEqual(saved.errorCode, null);
  assert.strictEqual(saved.notInstalled, false);

  // 주기가 지나면 다시 조회한다.
  fs.rmSync(record);
  writeJsonAtomic(cacheFile('codex'), { ...saved, checkedAt: Date.now() - 2 * 60000 });
  assert.strictEqual(await refreshSource('codex', { refreshMs: 60000, bins: { codex: bin } }), true);
  assert.ok(fs.existsSync(record));
  assert.ok(!fs.existsSync(lockFile('codex')));
});

test('refreshSource: 잠금이 잡혀 있으면 평소엔 건너뛰고, force 면 풀릴 때까지 기다린다', async () => {
  resetCache();
  const bin = fakeCodex({ result: codexResult(55) });
  const release = tryAcquireLock(lockFile('codex'));
  assert.ok(release);
  assert.strictEqual(await refreshSource('codex', { refreshMs: 1, bins: { codex: bin } }), false);
  assert.strictEqual(readJson(cacheFile('codex')), null, '건너뛴 경우 파일을 건드리면 안 된다');

  setTimeout(release, 200);
  assert.strictEqual(await refreshSource('codex', { force: true, bins: { codex: bin } }), true);
  assert.strictEqual(readJson(cacheFile('codex')).providers.codex.windows['5h'].used, 55);
  assert.ok(!fs.existsSync(lockFile('codex')));
});

test('refreshSource: 설치되지 않았으면 notInstalled 로 기록하고 마지막 성공 값은 지우지 않는다', async () => {
  resetCache();
  const good = { checkedAt: 1, fetchedAt: Date.now() - H, error: 'old', errorCode: 'cli_error', providers: { gemini: { windows: { '5h': { used: 12, resetsAt: null } } } } };
  writeJsonAtomic(cacheFile('agy'), good);
  const asked = [];
  const changed = await refreshSource('agy', {
    force: true,
    resolveBin: (name) => {
      asked.push(name);
      return null;
    },
  });
  assert.strictEqual(changed, true);
  assert.deepStrictEqual(asked, ['agy']);
  const saved = readJson(cacheFile('agy'));
  assert.strictEqual(saved.notInstalled, true);
  assert.strictEqual(saved.error, null);
  assert.strictEqual(saved.errorCode, null);
  assert.strictEqual(saved.fetchedAt, good.fetchedAt);
  assert.deepStrictEqual(saved.providers, good.providers);
  assert.ok(saved.checkedAt > good.checkedAt);
});

test('refreshSource: 실패는 오류 코드만 남기고 마지막 성공 값(providers·fetchedAt)은 유지한다', async () => {
  resetCache();
  assert.strictEqual(await refreshSource('codex', { force: true, bins: { codex: fakeCodex({ result: codexResult(61) }) } }), true);
  const ok = readJson(cacheFile('codex'));
  assert.strictEqual(ok.providers.codex.windows['5h'].used, 61);

  assert.strictEqual(await refreshSource('codex', { force: true, bins: { codex: fakeCodex({ readError: 'quota service unavailable' }) } }), true);
  const failed = readJson(cacheFile('codex'));
  assert.strictEqual(failed.errorCode, ERROR_CODES.CLI_ERROR);
  assert.match(failed.error, /quota service unavailable/);
  assert.strictEqual(failed.fetchedAt, ok.fetchedAt);
  assert.deepStrictEqual(failed.providers, ok.providers);
  assert.strictEqual(failed.notInstalled, false);

  // 다음 성공이 오류를 지운다.
  assert.strictEqual(await refreshSource('codex', { force: true, bins: { codex: fakeCodex({ result: codexResult(62) }) } }), true);
  const recovered = readJson(cacheFile('codex'));
  assert.strictEqual(recovered.error, null);
  assert.strictEqual(recovered.errorCode, null);
  assert.strictEqual(recovered.providers.codex.windows['5h'].used, 62);
});

test('refreshSource: 늦게 끝난 성공도 그 사이 다른 프로세스가 쓴 더 새 성공 값을 덮지 않는다', async () => {
  resetCache();
  const slow = fakeCodex({ result: codexResult(10), delayMs: IS_WIN ? 1500 : 400 });
  const pending = refreshSource('codex', { force: true, bins: { codex: slow } });
  await new Promise((r) => setTimeout(r, IS_WIN ? 700 : 150));
  const newer = {
    checkedAt: Date.now(),
    fetchedAt: Date.now() + 60000,
    error: null,
    errorCode: null,
    providers: { codex: { windows: { '5h': { used: 99, resetsAt: null } } } },
  };
  writeJsonAtomic(cacheFile('codex'), newer);
  assert.strictEqual(await pending, true);
  const saved = readJson(cacheFile('codex'));
  assert.strictEqual(saved.providers.codex.windows['5h'].used, 99);
  assert.strictEqual(saved.fetchedAt, newer.fetchedAt);
});

test('refreshSource: 먼저 claim 한 느린 조회는 나중에 claim 해 먼저 끝난 조회의 결과를 덮지 않는다(claimGen)', async () => {
  resetCache();
  const slow = fakeCodex({ result: codexResult(10), delayMs: IS_WIN ? 2000 : 500 });
  const fast = fakeCodex({ result: codexResult(20) });
  const first = refreshSource('codex', { force: true, bins: { codex: slow } });
  await new Promise((r) => setTimeout(r, IS_WIN ? 300 : 100));
  const firstGen = readJson(cacheFile('codex')).claimGen;
  assert.ok(Number.isInteger(firstGen) && firstGen > 0, 'claim 때 claimGen 을 기록해야 한다');
  // 두 번째 조회가 나중에 claim 하고 먼저 끝난다.
  assert.strictEqual(await refreshSource('codex', { force: true, bins: { codex: fast } }), true);
  const afterFast = readJson(cacheFile('codex'));
  assert.strictEqual(afterFast.providers.codex.windows['5h'].used, 20);
  assert.strictEqual(afterFast.fetchedGen, firstGen + 1);
  // 늦게 끝난 첫 조회는 fetchedAt 이 더 늦어도 더 오래된 claim 이므로 버린다.
  assert.strictEqual(await first, true);
  const saved = readJson(cacheFile('codex'));
  assert.strictEqual(saved.providers.codex.windows['5h'].used, 20);
  assert.strictEqual(saved.fetchedGen, firstGen + 1);
  assert.strictEqual(saved.fetchedAt, afterFast.fetchedAt);

  // 다음 claim 은 세대를 이어서 올린다.
  assert.strictEqual(await refreshSource('codex', { force: true, bins: { codex: fast } }), true);
  assert.strictEqual(readJson(cacheFile('codex')).fetchedGen, firstGen + 2);
});

test('refreshSource: 성공 기록도 모르는 최상위 필드를 지우지 않는다(providers.rs 와 같음)', async () => {
  resetCache();
  writeJsonAtomic(cacheFile('codex'), { checkedAt: 1, customField: { keep: true }, providers: {} });
  assert.strictEqual(await refreshSource('codex', { force: true, bins: { codex: fakeCodex({ result: codexResult(33) }) } }), true);
  const saved = readJson(cacheFile('codex'));
  assert.deepStrictEqual(saved.customField, { keep: true });
  assert.strictEqual(saved.providers.codex.windows['5h'].used, 33);
  assert.strictEqual(saved.errorCode, null);
});

test('refreshSource: 늦게 끝난 실패는 조회 시작 뒤에 쓰인 성공 값을 덮지 않는다(agy)', async () => {
  resetCache();
  const slowFail = fakeAgy({ stderr: 'nope\n', code: 3, delayMs: IS_WIN ? 1500 : 400 });
  const pending = refreshSource('agy', { force: true, bins: { agy: slowFail } });
  await new Promise((r) => setTimeout(r, IS_WIN ? 700 : 150));
  const newer = { checkedAt: Date.now(), fetchedAt: Date.now(), error: null, errorCode: null, providers: { gemini: { windows: { '5h': { used: 7, resetsAt: null } } } } };
  writeJsonAtomic(cacheFile('agy'), newer);
  assert.strictEqual(await pending, true);
  const saved = readJson(cacheFile('agy'));
  assert.strictEqual(saved.error, null);
  assert.strictEqual(saved.providers.gemini.windows['5h'].used, 7);
});
