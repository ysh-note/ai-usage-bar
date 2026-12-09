'use strict';
// 세 도구의 사용량을 읽어 ~/.cache/ai-usage-bar/*.json 에 같은 모양으로 저장한다.
// vscode 모듈에 의존하지 않으므로 터미널(bin/ai-usage.js)과 Claude 훅에서도 그대로 쓸 수 있다.
//
//   claude.json  Claude Code 상태줄 스크립트(bin/claude-statusline.js)가 쓴다
//   codex.json   `codex app-server` 의 account/rateLimits/read 결과
//   agy.json     `agy usage --json` 결과 (gemini, agy3p 두 묶음)
//
// 파일 모양: { checkedAt, fetchedAt, error, errorCode, notInstalled, providers: { <id>: { windows: { <구간>: { used, resetsAt } } } } }
//   used = 사용률(0~100), resetsAt = 리셋 시각(ms) 또는 null
//   error = 영어 원문(대체 표시용), errorCode = 화면에서 번역할 구조화 코드(ERROR_CODES)
//
// 환경 변수(테스트를 완전히 격리할 때 사용):
//   AI_USAGE_CACHE_DIR  캐시 폴더 자체를 바꾼다
//   AI_USAGE_HOME       홈 폴더를 바꾼다(~/.cache, ~/.claude 등이 모두 그 아래로 간다)

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');

const SOURCES = ['claude', 'codex', 'agy'];
const IS_WIN = process.platform === 'win32';
const NULL_DEVICE = IS_WIN ? 'NUL' : '/dev/null';
const LOCK_TTL_MS = 45000;
// 이보다 이른 시각은 "아직 리셋 시각 없음"(예: 0, 1970년)으로 본다.
const MIN_VALID_TS = Date.UTC(2000, 0, 1);

const ERROR_CODES = Object.freeze({
  NOT_INSTALLED: 'not_installed',
  INVALID_PATH: 'invalid_path',
  TIMEOUT: 'timeout',
  CLI_ERROR: 'cli_error',
  PARSE_ERROR: 'parse_error',
  NO_DATA: 'no_data',
  WRITE_ERROR: 'write_error',
});

class UsageError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'UsageError';
    this.errorCode = code;
  }
}

// 실패 원인을 ERROR_CODES 중 하나로 분류한다.
function classifyError(e) {
  if (e && typeof e.errorCode === 'string') return e.errorCode;
  if (e && e.code === 'ENOENT') return ERROR_CODES.NOT_INSTALLED;
  if (e && (e.code === 'ETIMEDOUT' || e.killed)) return ERROR_CODES.TIMEOUT;
  if (e instanceof SyntaxError) return ERROR_CODES.PARSE_ERROR;
  return ERROR_CODES.CLI_ERROR;
}

// ---------- 경로 ----------

function homeDir() {
  return process.env.AI_USAGE_HOME || os.homedir();
}

function cacheDir() {
  return process.env.AI_USAGE_CACHE_DIR || path.join(homeDir(), '.cache', 'ai-usage-bar');
}

// 모듈을 불러온 시점의 캐시 폴더(감시용). 경로 계산은 항상 cacheDir() 로 한다.
const CACHE_DIR = cacheDir();

function cacheFile(source) {
  return path.join(cacheDir(), `${source}.json`);
}

function lockFile(source) {
  return path.join(cacheDir(), `${source}.lock`);
}

// ---------- 파일 입출력 ----------

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

function sleepSync(ms) {
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  } catch {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      // Atomics.wait 를 못 쓰는 환경용 대체 대기
    }
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Windows 에서는 다른 프로세스(백신, 검색 색인, 다른 VS Code 창)가 파일을 잠깐 잡고 있으면
// rename 이 EPERM/EBUSY/EACCES 로 실패한다. 잠시 기다렸다가 몇 번 더 시도한다.
const RETRYABLE_RENAME = new Set(['EPERM', 'EBUSY', 'EACCES']);

function renameWithRetry(from, to, platform = process.platform) {
  const attempts = platform === 'win32' ? 8 : 1;
  for (let i = 0; ; i++) {
    try {
      fs.renameSync(from, to);
      return;
    } catch (e) {
      if (i + 1 >= attempts || !RETRYABLE_RENAME.has(e && e.code)) throw e;
      sleepSync(Math.min(250, 15 * 2 ** i));
    }
  }
}

// 같은 폴더의 고유한 임시 파일에 쓴 뒤 rename 으로 바꿔 끼운다.
//   opts.mode: 새 파일 권한(예: 0o600). 없으면 기본값(umask 적용)
//   실패하면 임시 파일을 지우고 오류를 그대로 던진다.
function writeJsonAtomic(file, obj, opts = {}) {
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true });
  const data = typeof obj === 'string' ? obj : JSON.stringify(obj, null, opts.indent === undefined ? 1 : opts.indent);
  const mode = typeof opts.mode === 'number' ? opts.mode : 0o666;
  let tmp = null;
  let fd = null;
  for (let i = 0; fd === null; i++) {
    tmp = path.join(dir, `.${path.basename(file)}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`);
    try {
      fd = fs.openSync(tmp, 'wx', mode);
    } catch (e) {
      if (e.code !== 'EEXIST' || i >= 5) throw e;
    }
  }
  try {
    fs.writeFileSync(fd, data);
    fs.closeSync(fd);
    fd = null;
    if (typeof opts.mode === 'number' && process.platform !== 'win32') fs.chmodSync(tmp, opts.mode);
    renameWithRetry(tmp, file);
    tmp = null;
  } finally {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        // 이미 닫힘
      }
    }
    if (tmp !== null) {
      try {
        fs.unlinkSync(tmp);
      } catch {
        // 임시 파일이 이미 없음
      }
    }
  }
}

// ---------- 프로세스 간 잠금 ----------
// <source>.lock 을 O_CREAT|O_EXCL 로 만들어 잡는다. 주인이 죽어 남은 잠금은 ttlMs 뒤 회수한다.

function readLockToken(file) {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
}

function tryAcquireLock(file, opts = {}) {
  const ttlMs = opts.ttlMs || LOCK_TTL_MS;
  const token = `${process.pid}:${crypto.randomBytes(8).toString('hex')}:${Date.now()}`;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const fd = fs.openSync(file, 'wx', 0o644);
      try {
        fs.writeFileSync(fd, token);
      } finally {
        fs.closeSync(fd);
      }
      return () => {
        if (readLockToken(file) === token) {
          try {
            fs.unlinkSync(file);
          } catch {
            // 이미 회수됨
          }
        }
      };
    } catch (e) {
      // Windows 는 지워지는 중(delete pending)이거나 다른 프로세스가 연 잠금 파일을 EPERM/EACCES 로 알린다.
      // providers.rs 와 같이 경합으로 보고 다시 시도한다.
      if (process.platform === 'win32' && (e.code === 'EPERM' || e.code === 'EACCES')) continue;
      if (e.code !== 'EEXIST') throw e;
    }
    // 이미 누가 잡고 있다. 오래된 잠금이면 회수하고 다시 시도한다.
    let stat;
    try {
      stat = fs.statSync(file);
    } catch {
      continue; // 그 사이 풀렸다
    }
    if (Date.now() - stat.mtimeMs < ttlMs) return null;
    const staleToken = readLockToken(file);
    const aside = `${file}.stale.${process.pid}.${crypto.randomBytes(4).toString('hex')}`;
    try {
      fs.renameSync(file, aside);
    } catch {
      continue; // 다른 프로세스가 먼저 회수했다
    }
    // 판단과 rename 사이에 다른 프로세스가 새 잠금을 만들었다면 되돌려 놓는다(덮어쓰지 않는 link 사용).
    if (readLockToken(aside) !== staleToken) {
      try {
        fs.linkSync(aside, file);
      } catch {
        // 이미 새 잠금이 있다
      }
      try {
        fs.unlinkSync(aside);
      } catch {
        // 무시
      }
      return null;
    }
    try {
      fs.unlinkSync(aside);
    } catch {
      // 무시
    }
  }
  return null;
}

async function acquireLock(file, opts = {}) {
  const deadline = Date.now() + (opts.timeoutMs || 0);
  for (;;) {
    const release = tryAcquireLock(file, opts);
    if (release) return release;
    if (Date.now() >= deadline) return null;
    await sleep(25 + Math.floor(Math.random() * 25));
  }
}

function acquireLockSync(file, opts = {}) {
  const deadline = Date.now() + (opts.timeoutMs || 0);
  for (;;) {
    const release = tryAcquireLock(file, opts);
    if (release) return release;
    if (Date.now() >= deadline) return null;
    sleepSync(20 + Math.floor(Math.random() * 20));
  }
}

// ---------- 공통 ----------

// 분 단위 창 길이를 템플릿에서 쓰는 이름으로 바꾼다.
function windowName(mins) {
  if (mins === 300) return '5h';
  if (mins === 1440) return 'daily';
  if (mins === 10080) return 'weekly';
  if (mins % 1440 === 0) return `${mins / 1440}d`;
  if (mins % 60 === 0) return `${mins / 60}h`;
  return `${mins}m`;
}

// 어느 provider 가 어느 수집 경로(source)에서 오는지.
function sourceOf(provider) {
  if (provider === 'claude') return 'claude';
  if (provider === 'codex') return 'codex';
  return 'agy';
}

function clampPct(v) {
  return typeof v === 'number' && Number.isFinite(v) ? Math.max(0, Math.min(100, v)) : null;
}

// 0, 1970년, 숫자가 아닌 값은 "리셋 시각 없음"(null).
function normalizeTs(v) {
  return typeof v === 'number' && Number.isFinite(v) && v > MIN_VALID_TS ? v : null;
}

// ---------- 실행 파일 찾기 ----------

const WIN_EXEC_EXT = /\.(exe|cmd|bat|com)$/i;

// 사용자가 설정에 넣은 실행 파일 경로를 검사한다. 셸에 그대로 넘기지 않으므로
// 경로 자체가 실제 실행 파일인지, 제어 문자·따옴표가 없는지만 확인하면 된다.
function validateExecutablePath(raw, platform = process.platform) {
  if (typeof raw !== 'string' || !raw.trim()) return { ok: false, reason: 'empty' };
  const p = raw.trim().replace(/^~(?=$|[\\/])/, homeDir());
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f"]/.test(p)) return { ok: false, reason: 'invalid characters' };
  const isAbs = platform === 'win32' ? path.win32.isAbsolute(p) : path.posix.isAbsolute(p);
  if (!isAbs) return { ok: false, reason: 'path must be absolute' };
  if (platform === 'win32' && !WIN_EXEC_EXT.test(p)) return { ok: false, reason: 'unsupported file type' };
  let stat;
  try {
    stat = fs.statSync(p);
  } catch {
    return { ok: false, reason: 'file not found' };
  }
  if (!stat.isFile()) return { ok: false, reason: 'not a file' };
  if (platform !== 'win32') {
    try {
      fs.accessSync(p, fs.constants.X_OK);
    } catch {
      return { ok: false, reason: 'not executable' };
    }
  }
  return { ok: true, path: p };
}

function isFile(p) {
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
}

// VS Code 를 Dock 에서 띄우면 PATH 가 짧을 수 있어 흔한 설치 위치를 같이 뒤진다.
// override 가 있으면 그 경로만 검사하고, 쓸 수 없으면 null.
function resolveBin(name, override) {
  if (override) {
    const v = validateExecutablePath(override);
    return v.ok ? v.path : null;
  }
  const home = homeDir();
  const dirs = [
    ...(process.env.PATH || '').split(path.delimiter),
    ...(IS_WIN
      ? [
          process.env.APPDATA ? path.join(process.env.APPDATA, 'npm') : '',
          process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'Programs') : '',
          path.join(home, '.local', 'bin'),
          path.join(home, '.gemini', 'bin'),
          path.join(home, '.volta', 'bin'),
          path.join(home, '.npm-global'),
        ]
      : [
          '/opt/homebrew/bin',
          '/usr/local/bin',
          path.join(home, '.local', 'bin'),
          path.join(home, '.gemini', 'bin'),
          path.join(home, '.volta', 'bin'),
          path.join(home, '.npm-global', 'bin'),
        ]),
  ];
  const exts = IS_WIN
    ? (process.env.PATHEXT || '.EXE;.CMD;.BAT;.COM')
        .split(';')
        .filter(Boolean)
        .concat([''])
    : [''];
  for (const dir of dirs) {
    if (!dir) continue;
    for (const ext of exts) {
      const candidate = path.join(dir, name.toLowerCase().endsWith(ext.toLowerCase()) ? name : name + ext);
      if (!isFile(candidate)) continue;
      if (!IS_WIN) {
        try {
          fs.accessSync(candidate, fs.constants.X_OK);
        } catch {
          continue;
        }
      }
      return candidate;
    }
  }
  return null;
}

// ---------- Windows .cmd/.bat 실행 ----------
// .cmd/.bat 은 cmd.exe 를 거쳐야만 실행된다. shell:true 에 인자를 그대로 붙이면
// 경로·인자에 든 & | ^ % 등이 명령으로 해석되므로, cross-spawn 과 같은 방식으로
// 직접 따옴표·캐럿 이스케이프를 한 명령줄을 만들어 windowsVerbatimArguments 로 넘긴다.

const CMD_META = /([()\][%!^"`<>&|;, *?])/g;

function escapeCmdCommand(cmd) {
  return String(cmd).replace(CMD_META, '^$1');
}

function escapeCmdArgument(arg, doubleEscape) {
  let a = String(arg);
  // 따옴표 앞 역슬래시는 두 배로, 따옴표는 \" 로 (MSVCRT 인자 규칙)
  a = a.replace(/(\\*)"/g, '$1$1\\"');
  // 끝 역슬래시는 닫는 따옴표를 먹지 않도록 두 배로
  a = a.replace(/(\\*)$/, '$1$1');
  a = `"${a}"`;
  a = a.replace(CMD_META, '^$1');
  // .cmd 배치 파일은 %* 로 인자를 다시 한 번 펼치므로 메타 문자를 한 번 더 이스케이프한다.
  if (doubleEscape) a = a.replace(CMD_META, '^$1');
  return a;
}

function buildWindowsCmdLine(bin, args) {
  const cmd = escapeCmdCommand(path.win32.normalize(bin));
  return [cmd, ...args.map((a) => escapeCmdArgument(a, true))].join(' ');
}

// spawn 에 넘길 { command, args, options } 를 만든다.
function spawnSpec(bin, args, platform = process.platform, env = process.env) {
  if (platform === 'win32' && /\.(cmd|bat)$/i.test(bin)) {
    return {
      command: env.ComSpec || env.COMSPEC || 'cmd.exe',
      args: ['/d', '/s', '/c', `"${buildWindowsCmdLine(bin, args)}"`],
      options: { windowsVerbatimArguments: true },
      viaShell: true,
    };
  }
  return { command: bin, args: [...args], options: {}, viaShell: false };
}

function spawnCli(bin, args, opts = {}) {
  const spec = spawnSpec(bin, args);
  const child = spawn(spec.command, spec.args, {
    cwd: os.tmpdir(),
    windowsHide: true,
    ...spec.options,
    ...opts,
  });
  child.viaShell = spec.viaShell;
  return child;
}

// cmd.exe 를 거쳐 띄웠으면 손자 프로세스까지 정리한다.
function killTree(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  if (IS_WIN && child.viaShell && child.pid) {
    try {
      spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }).on('error', () => {});
      return;
    } catch {
      // 아래 kill 로 대체
    }
  }
  try {
    child.kill();
  } catch {
    // 이미 종료됨
  }
}

// ---------- Codex ----------

function parseCodex(result) {
  const snap = (result && result.rateLimits) || {};
  const windows = {};
  for (const key of ['primary', 'secondary']) {
    const w = snap[key];
    if (!w || typeof w.usedPercent !== 'number' || !Number.isFinite(w.usedPercent)) continue;
    const name = typeof w.windowDurationMins === 'number' ? windowName(w.windowDurationMins) : key;
    windows[name] = { used: clampPct(w.usedPercent), resetsAt: normalizeTs(w.resetsAt ? w.resetsAt * 1000 : null) };
  }
  return { codex: { windows, plan: snap.planType || null } };
}

// app-server 에 알릴 클라이언트 버전. package.json 과 항상 같다.
// Claude 훅 설치본(bin/ + lib/ 일부만 복사)에는 package.json 이 없으므로 그때는 '0.0.0'.
function clientVersion() {
  try {
    const v = require('../package.json').version;
    return typeof v === 'string' && v ? v : '0.0.0';
  } catch {
    return '0.0.0';
  }
}

// Codex 확장이 쓰는 것과 같은 app-server 프로토콜로 한도만 한 번 묻고 끝낸다.
function fetchCodex(bin, timeoutMs = 20000) {
  return new Promise((resolve, reject) => {
    const child = spawnCli(bin, ['app-server'], { stdio: ['pipe', 'pipe', 'ignore'] });
    let buf = '';
    let done = false;
    const finish = (err, value) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      killTree(child);
      if (err) reject(err);
      else resolve(value);
    };
    const timer = setTimeout(
      () => finish(new UsageError(ERROR_CODES.TIMEOUT, 'codex app-server timed out')),
      timeoutMs
    );
    const send = (msg) => {
      if (done || !child.stdin || child.stdin.destroyed) return;
      child.stdin.write(JSON.stringify(msg) + '\n');
    };
    child.on('error', (e) => finish(e));
    // stdout 을 다 읽은 뒤에 오는 close 를 기다려야 마지막 줄을 놓치지 않는다.
    child.on('close', (code) =>
      finish(new UsageError(ERROR_CODES.CLI_ERROR, `codex app-server exited before responding (code ${code})`))
    );
    child.stdin.on('error', () => {});
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      buf += chunk;
      let nl;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line) continue;
        let msg;
        try {
          msg = JSON.parse(line);
        } catch {
          continue; // 프로토콜 외 출력은 건너뛴다
        }
        if (!isObj(msg)) continue;
        if (msg.id === 0) {
          if (msg.error) return finish(new UsageError(ERROR_CODES.CLI_ERROR, (msg.error && msg.error.message) || 'initialize failed'));
          send({ method: 'initialized' });
          send({ id: 1, method: 'account/rateLimits/read' });
        } else if (msg.id === 1) {
          if (msg.error) return finish(new UsageError(ERROR_CODES.CLI_ERROR, (msg.error && msg.error.message) || 'rate limit query failed'));
          const parsed = parseCodex(msg.result);
          if (!Object.keys(parsed.codex.windows).length) {
            return finish(new UsageError(ERROR_CODES.NO_DATA, 'codex returned no rate limit windows'));
          }
          return finish(null, parsed);
        }
      }
    });
    send({
      id: 0,
      method: 'initialize',
      params: { clientInfo: { name: 'ai-usage-bar', title: 'AI Usage Bar', version: clientVersion() } },
    });
  });
}

// ---------- Antigravity (agy) ----------

function parseAgy(json) {
  if (!isObj(json) || json.status !== 'SUCCESS') {
    const detail = (isObj(json) && (json.response || json.status)) || 'empty response';
    throw new UsageError(ERROR_CODES.CLI_ERROR, `agy usage failed: ${detail}`.trim());
  }
  const groups = (json.command && json.command.data && json.command.data.groups) || [];
  const providers = {};
  for (const group of Array.isArray(groups) ? groups : []) {
    if (!isObj(group)) continue;
    for (const bucket of Array.isArray(group.buckets) ? group.buckets : []) {
      if (!isObj(bucket)) continue;
      // 버킷 id 는 "gemini-weekly", "3p-5h" 꼴이다.
      const prefix = String(bucket.id || '').split('-')[0];
      const id = prefix === 'gemini' ? 'gemini' : prefix === '3p' ? 'agy3p' : `agy${prefix}`;
      if (typeof bucket.remaining_fraction !== 'number' || !Number.isFinite(bucket.remaining_fraction) || !bucket.window) continue;
      // 아직 안 쓴 창은 리셋 시각이 1970년으로 온다.
      const resetsAt = normalizeTs(Date.parse(bucket.reset_time));
      providers[id] = providers[id] || { windows: {}, group: group.name || null };
      providers[id].windows[bucket.window] = { used: clampPct((1 - bucket.remaining_fraction) * 100), resetsAt };
    }
  }
  return providers;
}

function fetchAgy(bin, timeoutMs = 30000) {
  return new Promise((resolve, reject) => {
    // --log-file /dev/null: 안 주면 호출할 때마다 ~/.gemini/antigravity-cli/log 에 파일이 하나씩 쌓인다.
    const child = spawnCli(bin, ['--log-file', NULL_DEVICE, 'usage', '--json'], { stdio: ['ignore', 'pipe', 'pipe'] });
    const MAX = 4 * 1024 * 1024;
    let stdout = '';
    let stderr = '';
    let done = false;
    const finish = (err, value) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      killTree(child);
      if (err) reject(err);
      else resolve(value);
    };
    const timer = setTimeout(() => finish(new UsageError(ERROR_CODES.TIMEOUT, 'agy usage timed out')), timeoutMs);
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (c) => {
      stdout += c;
      if (stdout.length > MAX) finish(new UsageError(ERROR_CODES.PARSE_ERROR, 'agy usage output too large'));
    });
    child.stderr.on('data', (c) => {
      if (stderr.length < 4096) stderr += c;
    });
    child.on('error', (e) => finish(e));
    child.on('close', (code) => {
      if (done) return;
      if (!stdout.trim()) {
        return finish(
          new UsageError(ERROR_CODES.CLI_ERROR, `agy usage exited with code ${code}${stderr.trim() ? `: ${stderr.trim().split('\n')[0]}` : ''}`)
        );
      }
      let json;
      try {
        json = JSON.parse(stdout);
      } catch {
        return finish(new UsageError(ERROR_CODES.PARSE_ERROR, 'agy usage returned invalid JSON'));
      }
      try {
        const providers = parseAgy(json);
        if (!Object.keys(providers).length) return finish(new UsageError(ERROR_CODES.NO_DATA, 'agy usage returned no quota buckets'));
        finish(null, providers);
      } catch (e) {
        finish(e);
      }
    });
  });
}

// ---------- Claude ----------

// 같은 창에서 "큰 값 유지"를 믿는 기간. 이보다 오래 확인되지 않은 높은 값은
// 중간 리셋(한도 초기화)일 수 있으므로 새로 들어온 낮은 값으로 바꾼다.
const CLAUDE_MAX_WINS_TTL_MS = 10 * 60000;
// 값이 그대로여도 fetchedAt 은 최소 이 간격으로 갱신한다.
const CLAUDE_FETCHED_REFRESH_MS = 60000;

// 상태줄 JSON 의 rate_limits 를 기존 파일에 합친다.
// 세션이 여러 개면 오래 쉬던 세션이 옛 값을 다시 쓸 수 있으므로,
// 같은 창(리셋 시각이 같음)이면 최근에 확인된 큰 값을, 다른 창이면 리셋이 더 늦은 쪽을 남긴다.
// 바꿀 것이 없으면 null.
function mergeClaude(prev, rateLimits, now) {
  const map = { five_hour: '5h', seven_day: 'weekly' };
  const prevObj = isObj(prev) ? prev : {};
  const prevClaude = isObj(prevObj.providers) && isObj(prevObj.providers.claude) ? prevObj.providers.claude : {};
  const base = isObj(prevClaude.windows) ? prevClaude.windows : {};
  const windows = {};
  for (const [name, w] of Object.entries(base)) if (isObj(w)) windows[name] = w;
  const lastFetched = typeof prevObj.fetchedAt === 'number' ? prevObj.fetchedAt : 0;
  let changed = false;
  for (const [key, name] of Object.entries(map)) {
    const w = isObj(rateLimits) ? rateLimits[key] : null;
    if (!isObj(w) || typeof w.used_percentage !== 'number' || !Number.isFinite(w.used_percentage)) continue;
    const incoming = {
      used: clampPct(w.used_percentage),
      resetsAt: normalizeTs(w.resets_at ? w.resets_at * 1000 : null),
      sampledAt: now,
    };
    const old = windows[name];
    let pick = incoming;
    if (old && typeof old.used === 'number' && old.resetsAt && incoming.resetsAt && old.resetsAt > now) {
      if (Math.abs(old.resetsAt - incoming.resetsAt) < 60000) {
        const oldSampled = typeof old.sampledAt === 'number' ? old.sampledAt : lastFetched;
        const oldFresh = now - oldSampled < CLAUDE_MAX_WINS_TTL_MS;
        if (old.used > incoming.used && oldFresh) pick = old;
        else if (old.used === incoming.used) pick = { ...old, sampledAt: now };
      } else if (old.resetsAt > incoming.resetsAt) {
        pick = old;
      }
    }
    if (!old || old.used !== pick.used || old.resetsAt !== pick.resetsAt) changed = true;
    windows[name] = pick;
  }
  if (!changed && now - lastFetched < CLAUDE_FETCHED_REFRESH_MS && now >= lastFetched) return null;
  return { checkedAt: now, fetchedAt: now, error: null, errorCode: null, providers: { claude: { windows } } };
}

// 잠금을 잡고 claude.json 을 읽고-합치고-쓴다(상태줄 훅이 여러 세션에서 동시에 불려도 값을 잃지 않게).
function updateClaudeCache(rateLimits, now = Date.now(), opts = {}) {
  const file = cacheFile('claude');
  const release = acquireLockSync(lockFile('claude'), { timeoutMs: opts.timeoutMs === undefined ? 2000 : opts.timeoutMs });
  if (!release) return false;
  try {
    const next = mergeClaude(readJson(file), rateLimits, now);
    if (!next) return false;
    writeJsonAtomic(file, next);
    return true;
  } finally {
    release();
  }
}

// ---------- 갱신과 읽기 ----------

function sanitizeCache(data) {
  return isObj(data) ? data : {};
}

// claim 세대 번호. 0 이상의 정수만 인정한다.
function genOf(data, key) {
  const v = data[key];
  return typeof v === 'number' && Number.isSafeInteger(v) && v > 0 ? v : 0;
}

// 주기가 된 source 만 새로 조회해 캐시 파일을 갱신한다.
//   1) 잠금 안에서 checkedAt 을 확인·기록(claim)하고 claimGen 을 1 올린다 → VS Code 창이 여러 개여도 한 창만 조회한다
//   2) 잠금 밖에서 CLI 조회
//   3) 다시 잠금 안에서 최신 파일을 읽고 기록. 그 사이 다른 프로세스가 더 새 성공 값을 썼으면
//      (fetchedAt 이 더 늦거나, 더 나중에 claim 한 조회(fetchedGen 이 더 큼)의 결과면)
//      늦게 끝난 실패/옛 결과로 덮어쓰지 않는다. 모르는 최상위 필드는 그대로 둔다(providers.rs 와 같음).
// opts: { force, refreshMs, bins: { codex, agy }, resolveBin(name) — 테스트용 실행 파일 찾기 대체 }
async function refreshSource(source, opts = {}) {
  if (source === 'claude' || !SOURCES.includes(source)) return false; // claude 는 상태줄 스크립트가 쓴다
  const file = cacheFile(source);
  const lock = lockFile(source);
  const refreshMs = opts.refreshMs || 60000;

  let release = await acquireLock(lock, { timeoutMs: opts.force ? 3000 : 0 });
  if (!release) return false; // 다른 프로세스가 지금 claim 중
  let startedAt;
  let myGen;
  try {
    const prev = sanitizeCache(readJson(file));
    startedAt = Date.now();
    const last = typeof prev.checkedAt === 'number' ? prev.checkedAt : 0;
    if (!opts.force && last && startedAt >= last && startedAt - last < refreshMs) return false;
    myGen = Math.max(genOf(prev, 'claimGen'), genOf(prev, 'fetchedGen')) + 1;
    writeJsonAtomic(file, { ...prev, checkedAt: startedAt, claimGen: myGen });
  } finally {
    release();
  }

  const binName = source === 'codex' ? 'codex' : 'agy';
  const override = opts.bins && typeof opts.bins[source] === 'string' ? opts.bins[source].trim() : '';
  let outcome;
  if (override) {
    const v = validateExecutablePath(override);
    outcome = v.ok
      ? { bin: v.path }
      : { error: new UsageError(ERROR_CODES.INVALID_PATH, `Configured ${binName} path is not usable (${v.reason}): ${override}`) };
  } else {
    const bin = (typeof opts.resolveBin === 'function' ? opts.resolveBin : resolveBin)(binName);
    outcome = bin ? { bin } : { notInstalled: true };
  }
  if (outcome.bin) {
    try {
      const providers = source === 'codex' ? await fetchCodex(outcome.bin) : await fetchAgy(outcome.bin);
      outcome = { providers, fetchedAt: Date.now() };
    } catch (e) {
      if (classifyError(e) === ERROR_CODES.NOT_INSTALLED) outcome = { notInstalled: true };
      else outcome = { error: e };
    }
  }

  release = await acquireLock(lock, { timeoutMs: 5000 });
  if (!release) throw new UsageError(ERROR_CODES.WRITE_ERROR, `could not lock ${path.basename(lock)} to save results`);
  try {
    const cur = sanitizeCache(readJson(file));
    const now = Date.now();
    const checkedAt = Math.max(now, typeof cur.checkedAt === 'number' ? cur.checkedAt : 0);
    const curFetched = typeof cur.fetchedAt === 'number' ? cur.fetchedAt : 0;
    const curFetchedGen = genOf(cur, 'fetchedGen');
    const claimGen = Math.max(genOf(cur, 'claimGen'), myGen);
    if (outcome.providers) {
      // 다른 프로세스가 더 새 값을 이미 씀(더 늦게 받았거나, 더 나중에 claim 한 조회가 먼저 끝남)
      if (curFetched > outcome.fetchedAt || curFetchedGen > myGen) return true;
      writeJsonAtomic(file, {
        ...cur,
        checkedAt,
        claimGen,
        fetchedGen: myGen,
        fetchedAt: outcome.fetchedAt,
        error: null,
        errorCode: null,
        notInstalled: false,
        providers: outcome.providers,
      });
      return true;
    }
    // 실패/미설치: 조회를 시작한 뒤 다른 프로세스가 성공 값을 썼다면 그대로 둔다.
    if (curFetched > startedAt || curFetchedGen > myGen) return true;
    if (outcome.notInstalled) {
      writeJsonAtomic(file, { ...cur, checkedAt, error: null, errorCode: null, notInstalled: true });
    } else {
      const e = outcome.error;
      writeJsonAtomic(file, {
        ...cur,
        checkedAt,
        error: String((e && e.message) || e),
        errorCode: classifyError(e),
        notInstalled: false,
      });
    }
    return true;
  } finally {
    release();
  }
}

// 창 하나를 검증·정리한다. 리셋 시각이 이미 지난 창은 새 값이 오기 전까지 알 수 없으므로
// used 를 null 로 두고 stale 표시를 한다(마지막 값은 lastUsed 에 남긴다).
function normalizeWindow(w, now) {
  if (!isObj(w)) return null;
  const used = clampPct(w.used);
  const resetsAt = normalizeTs(w.resetsAt);
  if (resetsAt && resetsAt <= now) return { used: null, lastUsed: used, resetsAt, stale: true };
  if (used === null) return null;
  return { used, resetsAt };
}

// 캐시 파일 셋을 읽어 { providers, sources } 로 돌려준다. 모양이 이상한 값은 걸러 낸다.
function loadAll(now = Date.now()) {
  const providers = {};
  const sources = {};
  for (const source of SOURCES) {
    const data = sanitizeCache(readJson(cacheFile(source)));
    sources[source] = {
      fetchedAt: typeof data.fetchedAt === 'number' && data.fetchedAt > 0 ? data.fetchedAt : null,
      checkedAt: typeof data.checkedAt === 'number' && data.checkedAt > 0 ? data.checkedAt : null,
      error: typeof data.error === 'string' && data.error ? data.error : null,
      errorCode: typeof data.errorCode === 'string' && data.errorCode ? data.errorCode : null,
      notInstalled: Boolean(data.notInstalled),
    };
    if (!isObj(data.providers)) continue;
    for (const [id, p] of Object.entries(data.providers)) {
      if (!isObj(p)) continue;
      const windows = {};
      if (isObj(p.windows)) {
        for (const [name, w] of Object.entries(p.windows)) {
          const nw = normalizeWindow(w, now);
          if (nw) windows[name] = nw;
        }
      }
      providers[id] = {
        ...p,
        plan: typeof p.plan === 'string' ? p.plan : null,
        group: typeof p.group === 'string' ? p.group : null,
        windows,
        source,
      };
    }
  }
  return { providers, sources };
}

module.exports = {
  CACHE_DIR,
  SOURCES,
  ERROR_CODES,
  LOCK_TTL_MS,
  UsageError,
  classifyError,
  homeDir,
  cacheDir,
  clientVersion,
  cacheFile,
  lockFile,
  readJson,
  writeJsonAtomic,
  renameWithRetry,
  tryAcquireLock,
  acquireLock,
  acquireLockSync,
  windowName,
  sourceOf,
  clampPct,
  normalizeTs,
  validateExecutablePath,
  resolveBin,
  escapeCmdArgument,
  escapeCmdCommand,
  buildWindowsCmdLine,
  spawnSpec,
  parseCodex,
  parseAgy,
  fetchCodex,
  fetchAgy,
  mergeClaude,
  updateClaudeCache,
  refreshSource,
  normalizeWindow,
  loadAll,
};
