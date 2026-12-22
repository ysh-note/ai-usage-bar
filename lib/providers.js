'use strict';
// 세 도구의 사용량을 읽어 ~/.cache/ai-usage-bar/*.json 에 같은 모양으로 저장한다.
// vscode 모듈에 의존하지 않으므로 터미널(bin/ai-usage.js)과 Claude 훅에서도 그대로 쓸 수 있다.
//
//   claude.json  세 경로를 합친다: 상태줄 훅(bin/claude-statusline.js), 공식 CLI(`claude -p /usage`),
//                Claude Code 가 남긴 .claude.json 의 cachedUsageUtilization(보조, 읽기 전용).
//                로그인 토큰·쿠키는 읽지 않는다.
//   claude-gate.json  claude.json 이 손상돼도 남아야 하는 자동 조회 차단(backoffUntil, unsupportedCli*)의 사본
//   codex.json   `codex app-server` 의 account/rateLimits/read 결과
//   agy.json     `agy usage --json` 결과 (gemini, agy3p 두 묶음)
//
// 파일 모양: { checkedAt, fetchedAt, error, errorCode, notInstalled, providers: { <id>: { windows: { <구간>: { used, resetsAt } } } } }
//   used = 사용률(0~100), resetsAt = 리셋 시각(ms) 또는 null
//   error = 영어 원문(대체 표시용, 한 줄 200자 이내), errorCode = 화면에서 번역할 구조화 코드(ERROR_CODES)
//   claude.json 추가 필드: 창별 sampledAt(관측 시각), backoffUntil(이때까지 자동 조회를 쉼),
//   unsupportedCli/unsupportedCliSigs(/usage 를 일반 프롬프트로 처리한 구버전 CLI 들의 실행 파일 식별값),
//   cliSig(마지막으로 조회에 쓴 CLI 의 식별값), versionCheckedAt(차단된 CLI 의 버전을 마지막으로 확인한 시각)
//
// 환경 변수(테스트를 완전히 격리할 때 사용):
//   AI_USAGE_CACHE_DIR  캐시 폴더 자체를 바꾼다
//   AI_USAGE_HOME       홈 폴더를 바꾼다(~/.cache, ~/.claude 등이 모두 그 아래로 간다)
//   AI_USAGE_CLAUDE_CONFIG_FILE  .claude.json 파일 경로를 직접 지정한다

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
  RATE_LIMITED: 'rate_limited',
  UNSUPPORTED_CLI: 'unsupported_cli',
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

// 캐시에 남길 오류 문구. CLI 가 쏟아 낸 긴 출력(계정 정보가 섞일 수 있음)을 그대로 저장하지 않는다.
const MAX_ERROR_LEN = 200;

function shortError(message) {
  const line = String(message === undefined || message === null ? '' : message)
    .replace(/\s+/g, ' ')
    .trim();
  return line.length > MAX_ERROR_LEN ? `${line.slice(0, MAX_ERROR_LEN - 1)}…` : line;
}

// ---------- 경로 ----------

function homeDir() {
  return process.env.AI_USAGE_HOME || os.homedir();
}

function cacheDir() {
  return process.env.AI_USAGE_CACHE_DIR || path.join(homeDir(), '.cache', 'ai-usage-bar');
}

// Claude Code 설정 폴더. AI_USAGE_HOME(격리용)이 있으면 그 아래, 없으면 CLAUDE_CONFIG_DIR 을 따른다.
function claudeConfigDir(env = process.env) {
  if (!env.AI_USAGE_HOME && env.CLAUDE_CONFIG_DIR) return env.CLAUDE_CONFIG_DIR;
  return path.join(env.AI_USAGE_HOME || os.homedir(), '.claude');
}

// Claude Code 의 상태 파일. CLAUDE_CONFIG_DIR 을 쓰면 그 폴더 안에, 아니면 홈 바로 아래에 있다.
function claudeConfigFile(env = process.env) {
  if (env.AI_USAGE_CLAUDE_CONFIG_FILE) return env.AI_USAGE_CLAUDE_CONFIG_FILE;
  if (!env.AI_USAGE_HOME && env.CLAUDE_CONFIG_DIR) return path.join(env.CLAUDE_CONFIG_DIR, '.claude.json');
  return path.join(env.AI_USAGE_HOME || os.homedir(), '.claude.json');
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

// "파일 없음"과 "있는데 못 읽음"을 구분한다. 못 읽은 파일을 빈 값으로 보고 덮어쓰면 기존 데이터를 잃는다.
//   status: 'missing' | 'ok' | 'corrupt_or_error' (JSON 객체가 아닌 값도 손상으로 본다, providers.rs 와 같음)
function readJsonDetailed(file) {
  let raw;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch (e) {
    if (e && e.code === 'ENOENT') return { status: 'missing', data: null };
    return { status: 'corrupt_or_error', data: null, error: String((e && e.message) || e) };
  }
  try {
    const data = JSON.parse(raw);
    if (isObj(data)) return { status: 'ok', data };
    return { status: 'corrupt_or_error', data: null, error: 'not a JSON object' };
  } catch {
    return { status: 'corrupt_or_error', data: null, error: 'invalid JSON' };
  }
}

// 읽을 수 없는 캐시를 새 값으로 바꾸기 전에 <파일>.corrupt 로 남긴다. 복사에 실패하면 오류를 던져 교체를 막는다.
function backupCorrupt(file) {
  const backup = `${file}.corrupt`;
  fs.copyFileSync(file, backup);
  if (!IS_WIN) fs.chmodSync(backup, 0o600);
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
//   opts.mode: 파일 권한. 없으면 기존 파일의 권한을 유지하고, 새 파일은 0600
//   실패하면 임시 파일을 지우고 오류를 그대로 던진다.
function writeJsonAtomic(file, obj, opts = {}) {
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true });
  const data = typeof obj === 'string' ? obj : JSON.stringify(obj, null, opts.indent === undefined ? 1 : opts.indent);
  let mode = opts.mode;
  if (typeof mode !== 'number') {
    try {
      mode = fs.statSync(file).mode & 0o777;
    } catch {
      mode = 0o600;
    }
  }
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
    if (process.platform !== 'win32') fs.chmodSync(tmp, mode); // umask 로 깎인 권한을 맞춘다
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

function isDir(p) {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}

// nvm 으로 설치한 node 의 bin. current 링크가 있으면 그것을, 없으면 가장 높은 버전을 쓴다(providers.rs 와 같음).
function nvmBinDirs(home) {
  const current = path.join(home, '.nvm', 'current', 'bin');
  if (isDir(current)) return [current];
  const root = path.join(home, '.nvm', 'versions', 'node');
  let names;
  try {
    names = fs.readdirSync(root);
  } catch {
    return [];
  }
  const found = names
    .filter((n) => /^v?\d+\.\d+\.\d+$/.test(n) && isDir(path.join(root, n, 'bin')))
    .map((n) => ({ ver: n.replace(/^v/, '').split('.').map(Number), bin: path.join(root, n, 'bin') }))
    .sort((a, b) => b.ver[0] - a.ver[0] || b.ver[1] - a.ver[1] || b.ver[2] - a.ver[2]);
  return found.length ? [found[0].bin] : [];
}

// GUI 로 띄운 앱의 PATH 에 빠지기 쉬운 흔한 설치 위치.
function extraBinDirs(home = homeDir()) {
  if (IS_WIN) {
    return [
      process.env.APPDATA ? path.join(process.env.APPDATA, 'npm') : '',
      process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'Programs') : '',
      path.join(home, '.local', 'bin'),
      path.join(home, '.gemini', 'bin'),
      path.join(home, '.volta', 'bin'),
      path.join(home, '.npm-global'),
    ].filter(Boolean);
  }
  return [
    '/opt/homebrew/bin',
    '/usr/local/bin',
    path.join(home, '.local', 'bin'),
    path.join(home, '.gemini', 'bin'),
    path.join(home, '.volta', 'bin'),
    path.join(home, '.npm-global', 'bin'),
    ...nvmBinDirs(home),
  ];
}

// 자식 프로세스 환경. CLI 가 "#!/usr/bin/env node" 스크립트여도 node 를 찾도록
// 실행 파일 폴더 → 물려받은 PATH → 흔한 설치 위치 순으로 PATH 를 넓힌다(POSIX 만).
function childEnv(bin, extra = {}) {
  const env = { ...process.env, ...extra };
  if (IS_WIN) return env;
  const dirs = [path.isAbsolute(bin) ? path.dirname(bin) : '', ...(process.env.PATH || '').split(path.delimiter), ...extraBinDirs()];
  env.PATH = [...new Set(dirs.filter(Boolean))].join(path.delimiter);
  return env;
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
    ...extraBinDirs(home),
    // Claude Code 의 예전 로컬 설치 위치(셸 alias 로만 연결되어 PATH 에는 없다)
    ...(name === 'claude' ? [path.join(home, '.claude', 'local')] : []),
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
    env: childEnv(bin),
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

// CLI 를 끝까지 실행해 { code, stdout, stderr } 를 돌려준다(시간·크기 제한, 끝나면 프로세스 정리).
const MAX_CLI_OUTPUT = 4 * 1024 * 1024;

function runCli(bin, args, { label, timeoutMs, spawnOpts = {} }) {
  return new Promise((resolve, reject) => {
    const child = spawnCli(bin, args, { ...spawnOpts, stdio: ['ignore', 'pipe', 'pipe'] });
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
    const timer = setTimeout(() => finish(new UsageError(ERROR_CODES.TIMEOUT, `${label} timed out`)), timeoutMs);
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (c) => {
      stdout += c;
      if (stdout.length > MAX_CLI_OUTPUT) finish(new UsageError(ERROR_CODES.PARSE_ERROR, `${label} output too large`));
    });
    child.stderr.on('data', (c) => {
      if (stderr.length < 4096) stderr += c;
    });
    child.on('error', (e) => finish(e));
    child.on('close', (code) => finish(null, { code, stdout, stderr }));
  });
}

function exitMessage(label, code, stderr) {
  const first = stderr.trim().split('\n')[0];
  return `${label} exited with code ${code}${first ? `: ${first}` : ''}`;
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

async function fetchAgy(bin, timeoutMs = 30000) {
  // --log-file /dev/null: 안 주면 호출할 때마다 ~/.gemini/antigravity-cli/log 에 파일이 하나씩 쌓인다.
  const { code, stdout, stderr } = await runCli(bin, ['--log-file', NULL_DEVICE, 'usage', '--json'], { label: 'agy usage', timeoutMs });
  if (!stdout.trim()) throw new UsageError(ERROR_CODES.CLI_ERROR, exitMessage('agy usage', code, stderr));
  let json;
  try {
    json = JSON.parse(stdout);
  } catch {
    throw new UsageError(ERROR_CODES.PARSE_ERROR, 'agy usage returned invalid JSON');
  }
  const providers = parseAgy(json);
  if (!Object.keys(providers).length) throw new UsageError(ERROR_CODES.NO_DATA, 'agy usage returned no quota buckets');
  return providers;
}

// ---------- Claude ----------

// 같은 창에서 "큰 값 유지"를 믿는 기간. 이보다 오래 확인되지 않은 높은 값은
// 중간 리셋(한도 초기화)일 수 있으므로 새로 들어온 낮은 값으로 바꾼다.
const CLAUDE_MAX_WINS_TTL_MS = 10 * 60000;
// 값이 그대로여도 fetchedAt 은 최소 이 간격으로 갱신한다.
const CLAUDE_FETCHED_REFRESH_MS = 60000;

// 자동 조회 간격과, 실패 뒤 자동 조회를 쉬는 시간.
const CLAUDE_REFRESH_MS = 5 * 60000;
const CLAUDE_RATE_LIMIT_BACKOFF_MS = 15 * 60000;
const CLAUDE_UNSUPPORTED_BACKOFF_MS = 6 * 3600000;
const CLAUDE_MAX_BLOCKED_SIGS = 16;
// 시간 초과는 구버전 CLI 가 /usage 를 프롬프트로 처리하던 중이었을 수도 있어(토큰 소모) 길게 쉰다.
const CLAUDE_TIMEOUT_BACKOFF_MS = 30 * 60000;
// 이보다 더 미래인 관측 시각은 시계 어긋남으로 보고 믿지 않는다.
const CLOCK_SKEW_MS = 5 * 60000;
// 보조 값은 기존 관측보다 이만큼은 더 새로워야 쓴다.
const LOCAL_NEWER_MARGIN_MS = 1000;

const CLAUDE_WINDOWS = [
  ['five_hour', '5h'],
  ['seven_day', 'weekly'],
];

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);

// utilization(0~100). 더 정밀한 utilization_precise 는 같은 단위로 보일 때만 쓴다.
function utilizationOf(w) {
  const base = isNum(w.utilization) ? w.utilization : null;
  const precise = isNum(w.utilization_precise) ? w.utilization_precise : null;
  if (precise !== null && (base === null || Math.abs(precise - base) <= 1)) return clampPct(precise);
  return clampPct(base);
}

// .claude.json 에서 사용률·리셋 시각·조회 시각만 뽑는다. 계정 식별자·금액 등 다른 필드는 절대 옮기지 않는다.
function extractClaudeLocalUsage(json) {
  const cached = isObj(json) ? json.cachedUsageUtilization : null;
  if (!isObj(cached) || !isObj(cached.utilization)) return null;
  const fetchedAtMs = normalizeTs(cached.fetchedAtMs);
  if (!fetchedAtMs) return null;
  const windows = {};
  for (const [key, name] of CLAUDE_WINDOWS) {
    const w = cached.utilization[key];
    if (!isObj(w)) continue;
    const used = utilizationOf(w);
    if (used === null) continue;
    windows[name] = { used, resetsAt: typeof w.resets_at === 'string' ? normalizeTs(Date.parse(w.resets_at)) : null };
  }
  return Object.keys(windows).length ? { fetchedAtMs, windows } : null;
}

// 파일이 그대로면(수정 시각·크기) 다시 파싱하지 않는다. 뽑아낸 값만 기억한다.
let localUsageMemo = null;

function readClaudeLocalUsage(opts = {}) {
  const file = claudeConfigFile();
  try {
    const st = fs.statSync(file);
    const key = `${file}|${st.mtimeMs}|${st.size}`;
    // Windows 파일 mtime 해상도(~15ms) 안의 연속 덮어쓰기에서 옛 캐시를 재사용하지 않도록 최근 변경 파일은 건너뛴다.
    const stable = Date.now() - st.mtimeMs >= 1500;
    if (!opts.fresh && stable && localUsageMemo && localUsageMemo.key === key) return localUsageMemo.value;
    const value = extractClaudeLocalUsage(readJson(file));
    localUsageMemo = stable ? { key, value } : null;
    return value;
  } catch {
    return null;
  }
}

// `/usage` 결과 글에서 사용률만 읽는다(리셋 시각은 사람이 읽는 형식이라 쓰지 않는다).
function parseClaudeUsageText(text) {
  // eslint-disable-next-line no-control-regex
  const plain = String(text || '').replace(/\u001b\[[0-9;]*m/g, '');
  const windows = {};
  const session = /Current session:\s*(\d+(?:\.\d+)?)\s*%\s*used/i.exec(plain);
  const week = /Current week \(all models\):\s*(\d+(?:\.\d+)?)\s*%\s*used/i.exec(plain);
  if (session) windows['5h'] = { used: clampPct(Number(session[1])), resetsAt: null };
  if (week) windows.weekly = { used: clampPct(Number(week[1])), resetsAt: null };
  return windows;
}

const CLAUDE_USAGE_ARGS = ['-p', '/usage', '--output-format', 'json', '--no-session-persistence'];
// `/usage` 를 모델 호출 없이 처리하는 것을 실측으로 확인한 최소 버전. 이보다 낮으면 아예 실행하지 않는다.
const MIN_CLAUDE_USAGE_VERSION = [2, 1, 296];
const CLAUDE_VERSION_TIMEOUT_MS = 3000;
const RATE_LIMIT_RE = /\b429\b|rate[\s_-]?limit/i;

const rateLimitedError = () => new UsageError(ERROR_CODES.RATE_LIMITED, 'claude usage is rate limited');
const unsupportedCliError = () =>
  new UsageError(ERROR_CODES.UNSUPPORTED_CLI, 'this claude CLI version handles /usage as a regular prompt; update Claude Code');

// --output-format json 의 result 객체. 앞에 다른 출력이 섞이면 마지막 JSON 줄을 쓴다.
function parseClaudeResultJson(stdout) {
  const lines = stdout
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.startsWith('{') || l.startsWith('['));
  for (const candidate of [stdout, ...lines.reverse()]) {
    try {
      const v = JSON.parse(candidate);
      const found = Array.isArray(v) ? v.filter((m) => isObj(m) && m.type === 'result').pop() : v;
      if (isObj(found)) return found;
    } catch {
      // 다음 후보
    }
  }
  return null;
}

function parseClaudeOutput({ code, stdout, stderr }, startedAt) {
  const json = parseClaudeResultJson(stdout);
  if (!json) {
    if (RATE_LIMIT_RE.test(stderr) || RATE_LIMIT_RE.test(stdout)) throw rateLimitedError();
    if (!stdout.trim() || code) throw new UsageError(ERROR_CODES.CLI_ERROR, exitMessage('claude usage', code, stderr));
    throw new UsageError(ERROR_CODES.PARSE_ERROR, 'claude usage returned invalid JSON');
  }
  const { num_turns: turns, total_cost_usd: cost } = json;
  // 토큰을 썼다면 /usage 가 일반 프롬프트로 처리된 것이다. 다른 어떤 판정보다 먼저 막는다.
  if (turns > 0 || cost > 0) throw unsupportedCliError();
  const text = typeof json.result === 'string' ? json.result : '';
  const limited = () => json.api_error_status === 429 || RATE_LIMIT_RE.test(text) || RATE_LIMIT_RE.test(stderr);
  if (json.is_error === true) {
    if (limited()) throw rateLimitedError();
    throw new UsageError(ERROR_CODES.CLI_ERROR, shortError(`claude usage failed: ${text || stderr || `code ${code}`}`));
  }
  // 토큰을 쓰지 않았다고 확인되지 않으면(필드 없음 등) 되풀이하지 않도록 같은 방식으로 막는다.
  if (turns !== 0 || (cost !== undefined && cost !== null && cost !== 0)) throw unsupportedCliError();

  const windows = parseClaudeUsageText(text);
  const empty = !Object.keys(windows).length;
  // 실패 응답은 방금 갱신된 로컬 캐시가 있어도 성공으로 치지 않는다.
  if (empty) {
    if (limited()) throw rateLimitedError();
    if (/failed to load usage data/i.test(text)) throw new UsageError(ERROR_CODES.CLI_ERROR, shortError(`claude usage failed: ${text}`));
  }

  const local = readFreshClaudeLocal();
  if (local && local.fetchedAtMs >= startedAt - 5000 && local.fetchedAtMs <= Date.now() + CLOCK_SKEW_MS) {
    // 창별 병합: 정밀한 로컬 값이 우선이고, 로컬에 없는 창은 결과 글에서 채운다.
    return { claude: { windows: { ...windows, ...local.windows }, sampledAt: Math.min(local.fetchedAtMs, Date.now()), via: 'config' } };
  }
  if (empty) throw new UsageError(ERROR_CODES.NO_DATA, 'claude usage returned no limits');
  // 정확한 관측 시각을 모르므로 시작 시각으로 둔다(실행 중 훅이 쓴 값이 더 새것으로 남는다).
  return { claude: { windows, sampledAt: startedAt, via: 'text' } };
}

// claude 는 작업 폴더의 .claude/settings.json·.mcp.json 등을 읽는다. 다른 사용자도 쓸 수 있는
// 공용 임시 폴더(/tmp) 대신 이 앱만 쓰는 빈 폴더에서 실행한다.
function claudeWorkDir() {
  const dir = path.join(cacheDir(), 'claude-cli');
  try {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    return dir;
  } catch {
    return homeDir();
  }
}

// 방금 실행한 CLI 가 갱신했을 .claude.json 값. 격리 환경의 CLI 는 CLAUDE_CONFIG_DIR 안에 쓴다.
function readFreshClaudeLocal() {
  const found = [readClaudeLocalUsage({ fresh: true })];
  if (process.env.AI_USAGE_HOME && !process.env.AI_USAGE_CLAUDE_CONFIG_FILE) {
    found.push(extractClaudeLocalUsage(readJson(path.join(claudeConfigDir(), '.claude.json'))));
  }
  return found.filter(Boolean).sort((a, b) => b.fetchedAtMs - a.fetchedAtMs)[0] || null;
}

function claudeEnv(bin) {
  // AI_USAGE_BAR_NO_HOOK: 이 실행에서 우리 상태줄 훅이 불려도 캐시를 쓰지 않게 한다.
  const env = childEnv(bin, { AI_USAGE_BAR_NO_HOOK: '1' });
  // Claude Code 세션 안의 터미널에서 실행해도 "중첩 세션"으로 거부되지 않게 한다.
  delete env.CLAUDECODE;
  // 격리 환경에서는 실제 사용자의 로그인 계정을 조회하거나 건드리지 않는다.
  const home = process.env.AI_USAGE_HOME;
  if (home) {
    env.HOME = home;
    env.CLAUDE_CONFIG_DIR = path.join(home, '.claude');
    if (IS_WIN) env.USERPROFILE = home;
  }
  return env;
}

// `claude --version` 출력 → [major, minor, patch] | null
function parseClaudeVersion(text) {
  const m = /(\d+)\.(\d+)\.(\d+)[^\r\n]*\(Claude Code\)/.exec(text) || /^\s*v?(\d+)\.(\d+)\.(\d+)/.exec(text);
  return m ? m.slice(1, 4).map(Number) : null;
}

// 모델을 부르지 않는 버전 확인. 알 수 없으면 null(사후 검사에 맡긴다).
async function probeClaudeVersion(bin) {
  try {
    const out = await runCli(bin, ['--version'], {
      label: 'claude version',
      timeoutMs: CLAUDE_VERSION_TIMEOUT_MS,
      spawnOpts: { cwd: claudeWorkDir(), env: claudeEnv(bin) },
    });
    return out.code === 0 ? parseClaudeVersion(out.stdout) : null;
  } catch {
    return null;
  }
}

function claudeTooOld(version) {
  if (!version) return false;
  const i = MIN_CLAUDE_USAGE_VERSION.findIndex((min, n) => version[n] !== min);
  return i >= 0 && version[i] < MIN_CLAUDE_USAGE_VERSION[i];
}

// 공식 CLI 로 사용량을 한 번 묻는다. { claude: { windows, sampledAt, via: 'config' | 'text' } }
// version 은 이미 확인한 값(null = 알 수 없음). 생략하면 여기서 확인한다.
async function fetchClaude(bin, timeoutMs = 25000, version = undefined) {
  if (claudeTooOld(version === undefined ? await probeClaudeVersion(bin) : version)) throw unsupportedCliError();
  const startedAt = Date.now();
  const out = await runCli(bin, CLAUDE_USAGE_ARGS, { label: 'claude usage', timeoutMs, spawnOpts: { cwd: claudeWorkDir(), env: claudeEnv(bin) } });
  return parseClaudeOutput(out, startedAt);
}

// 상태줄(used_percentage, 초 단위 resets_at)과 사용량 API(utilization, ISO resets_at) 형식을
// { <구간>: { used, resetsAt } } 로 맞춘다. 숫자가 아닌 창은 버린다.
function claudeWindowsOf(rateLimits) {
  const windows = {};
  for (const [key, name] of CLAUDE_WINDOWS) {
    const w = isObj(rateLimits) ? rateLimits[key] : null;
    if (!isObj(w)) continue;
    const used = isNum(w.used_percentage) ? clampPct(w.used_percentage) : utilizationOf(w);
    if (used === null) continue;
    const resetsAt = typeof w.resets_at === 'string' ? Date.parse(w.resets_at) : w.resets_at ? w.resets_at * 1000 : null;
    windows[name] = { used, resetsAt: normalizeTs(resetsAt) };
  }
  return windows;
}

// 새로 관측한 창들을 기존 파일 내용에 합친다. 채택한 창이 없으면 null(fetchedAt 을 거짓으로 새로 고치지 않는다).
//   opts.sourceType
//     'hook'  세션이 여러 개면 오래 쉬던 세션이 옛 값을 다시 쓸 수 있으므로, 같은 창(리셋 시각이 같음)이면
//             최근에 확인된 큰 값을, 다른 창이면 리셋이 더 늦은 쪽을 남긴다.
//     'cli'   서버에 직접 물은 값. 낮아졌어도 그대로 쓰되, 더 늦게 관측된 창은 남긴다.
//     'local' .claude.json 보조 값. 기존 관측 전체보다 확실히 새로울 때만 쓴다.
//   opts.sampledAt     관측 시각(없으면 now)
//   opts.approximate   리셋 시각을 알 수 없는 값(글 파싱)
// 최상위의 다른 필드(claimGen, fetchedGen, checkedAt, backoffUntil, 모르는 필드)는 그대로 둔다.
function mergeClaudeWindows(prev, incomingWindows, now, opts = {}) {
  const sourceType = opts.sourceType || 'hook';
  const observedAt = sourceType === 'hook' ? now : normalizeTs(opts.sampledAt) || now;
  const prevObj = isObj(prev) ? prev : {};
  const prevProviders = isObj(prevObj.providers) ? prevObj.providers : {};
  const prevClaude = isObj(prevProviders.claude) ? prevProviders.claude : {};
  const windows = {};
  for (const [name, w] of Object.entries(isObj(prevClaude.windows) ? prevClaude.windows : {})) if (isObj(w)) windows[name] = w;

  const sane = (ts) => (isNum(ts) && ts <= now + CLOCK_SKEW_MS ? ts : 0);
  const lastFetched = sane(prevObj.fetchedAt);
  const seenAt = (w) => (isNum(w.sampledAt) ? sane(w.sampledAt) : lastFetched);
  if (sourceType === 'local') {
    const latest = Math.max(lastFetched, ...Object.values(windows).map(seenAt));
    if (observedAt > now + CLOCK_SKEW_MS || observedAt < latest + LOCAL_NEWER_MARGIN_MS) return null;
  }

  let accepted = 0;
  let changed = false;
  for (const [name, w] of Object.entries(incomingWindows)) {
    const incoming = { used: w.used, resetsAt: w.resetsAt, sampledAt: observedAt };
    const old = windows[name];
    const oldLive = Boolean(old) && isNum(old.used) && (!normalizeTs(old.resetsAt) || old.resetsAt > now);
    let pick = incoming;
    if (sourceType === 'hook') {
      if (oldLive && old.resetsAt && incoming.resetsAt) {
        if (Math.abs(old.resetsAt - incoming.resetsAt) < 60000) {
          const oldFresh = now - seenAt(old) < CLAUDE_MAX_WINS_TTL_MS;
          if (old.used > incoming.used && oldFresh) pick = old;
          else if (old.used === incoming.used) pick = { ...old, sampledAt: now };
        } else if (old.resetsAt > incoming.resetsAt) {
          pick = old;
        }
      }
    } else if (sourceType === 'cli') {
      if (oldLive && seenAt(old) > observedAt) pick = old;
      else if (!incoming.resetsAt && oldLive && old.resetsAt && (opts.approximate || incoming.used > 0)) incoming.resetsAt = old.resetsAt;
    } else if (incoming.resetsAt ? incoming.resetsAt <= now : oldLive) {
      continue; // 이미 끝난 창이거나, 리셋 시각 없는 보조 값이 실측 창을 덮으려 한다
    }
    if (pick === old) continue;
    accepted++;
    if (!old || old.used !== pick.used || old.resetsAt !== pick.resetsAt) changed = true;
    windows[name] = pick;
  }
  if (!accepted) return null;
  if (sourceType === 'hook' && !changed && now - lastFetched < CLAUDE_FETCHED_REFRESH_MS && now >= lastFetched) return null;
  return {
    ...prevObj,
    fetchedAt: sourceType === 'hook' ? now : Math.max(lastFetched, observedAt),
    ...(sourceType === 'local' ? {} : { error: null, errorCode: null }),
    // CLI 를 실제로 실행해 본 결과만 '설치됨' 을 증명한다(훅은 VS Code 확장 등에서도 온다).
    ...(sourceType === 'cli' ? { notInstalled: false } : {}),
    providers: { ...prevProviders, claude: { ...prevClaude, windows } },
  };
}

// rate_limits 객체(상태줄 JSON 형식)를 기존 파일 내용에 합친다. 바꿀 것이 없으면 null.
function mergeClaude(prev, rateLimits, now, opts = {}) {
  return mergeClaudeWindows(prev, claudeWindowsOf(rateLimits), now, opts);
}

// 잠금을 잡고 claude.json 을 읽고-합치고-쓴다(상태줄 훅이 여러 세션에서 동시에 불려도 값을 잃지 않게).
function saveClaudeWindows(windows, now, opts, timeoutMs) {
  const file = cacheFile('claude');
  const release = acquireLockSync(lockFile('claude'), { timeoutMs });
  if (!release) return false;
  try {
    const cur = readJsonDetailed(file);
    const corrupt = cur.status === 'corrupt_or_error';
    if (corrupt && opts.sourceType === 'local') return false;
    const next = mergeClaudeWindows(cur.data, windows, now, opts);
    if (!next) return false;
    if (corrupt) backupCorrupt(file);
    writeJsonAtomic(file, next);
    return true;
  } finally {
    release();
  }
}

function updateClaudeCache(rateLimits, now = Date.now(), opts = {}) {
  return saveClaudeWindows(claudeWindowsOf(rateLimits), now, { sourceType: 'hook' }, opts.timeoutMs === undefined ? 2000 : opts.timeoutMs);
}

// .claude.json 에 더 새로운 값이 있으면 claude.json 에 옮긴다. 바뀌었으면 true.
function syncClaudeLocalCache(now = Date.now()) {
  const local = readClaudeLocalUsage();
  if (!local) return false;
  const opts = { sourceType: 'local', sampledAt: local.fetchedAtMs };
  // 대부분은 바꿀 것이 없으므로 잠금 없이 먼저 확인한다.
  if (!mergeClaudeWindows(readJson(cacheFile('claude')), local.windows, now, opts)) return false;
  return saveClaudeWindows(local.windows, now, opts, 0);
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

// source 별 실행 파일 이름과 조회 함수.
const SOURCE_CLI = {
  codex: { bin: 'codex', fetch: (bin) => fetchCodex(bin) },
  agy: { bin: 'agy', fetch: (bin) => fetchAgy(bin) },
  claude: { bin: 'claude', fetch: (bin, version) => fetchClaude(bin, undefined, version) },
};

// 실행 파일을 찾는다: { bin } | { error } | { notInstalled: true }
function locateCli(source, opts) {
  const binName = SOURCE_CLI[source].bin;
  const override = opts.bins && typeof opts.bins[source] === 'string' ? opts.bins[source].trim() : '';
  if (override) {
    const v = validateExecutablePath(override);
    if (v.ok) return { bin: v.path };
    return { error: new UsageError(ERROR_CODES.INVALID_PATH, `Configured ${binName} path is not usable (${v.reason}): ${override}`) };
  }
  const bin = (typeof opts.resolveBin === 'function' ? opts.resolveBin : resolveBin)(binName);
  return bin ? { bin } : { notInstalled: true };
}

// 실행 파일이 바뀌었는지(CLI 업데이트) 알아보는 값. 경로 자체는 저장하지 않는다.
// 버전을 알면 '@x.y.z' 를 붙인다(래퍼·Volta shim 은 파일이 그대로여도 버전이 바뀐다).
function binSignature(bin, version = null) {
  try {
    const real = fs.realpathSync(bin);
    const st = fs.statSync(real);
    const file = crypto.createHash('sha256').update(`${real}|${st.mtimeMs}|${st.size}`).digest('hex').slice(0, 16);
    return version ? `${file}@${version.join('.')}` : file;
  } catch {
    return null;
  }
}

// 차단 목록에 있는 CLI 인지. 이번에 버전 확인에 실패했으면 같은 파일의 기록도 차단으로 본다.
function sigListed(sigs, sig) {
  return Boolean(sig) && sigs.some((s) => s === sig || (!sig.includes('@') && s.startsWith(`${sig}@`)));
}

// 자동 조회를 쉬는 시간 안인지. 터무니없이 먼 값은 무시한다.
function backoffWaiting(prev, now) {
  const until = prev.backoffUntil;
  return isNum(until) && until > now && until - now <= CLAUDE_UNSUPPORTED_BACKOFF_MS + CLOCK_SKEW_MS;
}

// 차단된 CLI 의 버전을 조회 간격 안에 이미 확인했고 파일도 그대로인지(그러면 --version 도 띄우지 않는다).
function blockedProbeFresh(data, bin, now, refreshMs) {
  const at = data.versionCheckedAt;
  if (!bin || data.unsupportedCli !== true || data.notInstalled === true) return false;
  if (!isNum(at) || now < at || now - at >= refreshMs) return false;
  const cli = data.cliSig;
  return typeof cli === 'string' && sigListed(blockedSigs(data), cli) && cli.split('@')[0] === binSignature(bin);
}

// Claude 조회를 지금 해도 되는지.
//   'run'     조회한다
//   'skip'    자동 조회를 쉬는 중이다
//   'replay'  수동 요청이지만 토큰을 태운 적이 있는 그 CLI 이므로, 실행하지 않고 같은 오류만 다시 알린다
// sig 는 지금 실행하려는 CLI 의 식별값. 차단 목록에 없는 CLI(업그레이드한 새 버전)도 429·시간 초과 대기는 지킨다.
function claudeGate(prev, sig, force, now) {
  const waiting = backoffWaiting(prev, now);
  if (prev.unsupportedCli === true) {
    const sigs = blockedSigs(prev);
    const blocked = sigs.length ? sigListed(sigs, sig) : waiting;
    if (blocked) {
      if (!force) return 'skip'; // CLI 가 바뀌기 전에는 자동으로 다시 시도하지 않는다
      // backoffUntil 이 비어 있으면 다른 CLI 의 성공이 지운 것이므로 여전히 다시 실행하지 않는다.
      // 다른 CLI 의 429·시간 초과가 남긴 대기가 만료된 것도 이 CLI 를 풀어 주지 않는다.
      const ownPause = prev.backoffCode == null || prev.backoffCode === ERROR_CODES.UNSUPPORTED_CLI;
      return !waiting && prev.backoffUntil != null && ownPause ? 'run' : 'replay';
    }
  }
  // 구버전 CLI 가 남긴 대기는 업그레이드한 CLI 를 막지 않는다. 429·시간 초과 대기는 누구에게나 적용한다.
  const sigs = blockedSigs(prev);
  const upgraded = prev.backoffCode === ERROR_CODES.UNSUPPORTED_CLI && sigs.length > 0 && Boolean(sig) && !sigListed(sigs, sig);
  return waiting && !force && !upgraded ? 'skip' : 'run';
}

// 구버전 CLI 때문에 생긴 대기인지. CLI 가 사라졌으면 이 대기를 기다리지 않고 바로 알린다.
function unsupportedPause(prev) {
  return prev.backoffCode === ERROR_CODES.UNSUPPORTED_CLI || (prev.backoffCode == null && prev.unsupportedCli === true);
}

// 토큰을 태운 CLI 식별값 목록(오래된 것부터). 예전 단일 필드 unsupportedCliSig 도 합쳐 읽는다.
function blockedSigs(...records) {
  const sigs = new Set();
  for (const r of records) {
    if (!isObj(r)) continue;
    for (const s of [r.unsupportedCliSig, ...(Array.isArray(r.unsupportedCliSigs) ? r.unsupportedCliSigs : [])]) {
      if (typeof s === 'string' && s) sigs.add(s);
    }
  }
  return [...sigs].slice(-CLAUDE_MAX_BLOCKED_SIGS);
}

// 화면에 "구버전 CLI 차단 중" 으로 보일지. cliSig 는 마지막으로 조회에 쓴 CLI 다.
function claudeBlocked(gated, now) {
  // cliSig: null 은 마지막 확인 때 실행할 CLI 가 없었다는 뜻이다(필드가 없으면 아직 모르는 것).
  if (gated.unsupportedCli !== true || gated.notInstalled === true || gated.cliSig === null) return false;
  const sigs = blockedSigs(gated);
  if (!sigs.length) return gated.backoffUntil > now;
  return !gated.cliSig || sigListed(sigs, gated.cliSig);
}

// 실패한 Claude 조회 뒤 자동 조회를 쉬게 하는 필드. prior 는 이미 차단된 식별값 목록.
function claudeBackoffFields(code, sig, prior, now) {
  if (code === ERROR_CODES.UNSUPPORTED_CLI) {
    const sigs = sig ? [...prior.filter((s) => s !== sig), sig].slice(-CLAUDE_MAX_BLOCKED_SIGS) : prior;
    return { unsupportedCli: true, unsupportedCliSigs: sigs, unsupportedCliSig: null, backoffUntil: now + CLAUDE_UNSUPPORTED_BACKOFF_MS, backoffCode: code };
  }
  if (code === ERROR_CODES.RATE_LIMITED) return { backoffUntil: now + CLAUDE_RATE_LIMIT_BACKOFF_MS, backoffCode: code };
  if (code === ERROR_CODES.TIMEOUT) return { backoffUntil: now + CLAUDE_TIMEOUT_BACKOFF_MS, backoffCode: code };
  return {};
}

// claude.json 을 쓸 수 없을 때도 프로세스를 넘어 차단이 남도록 두는 보조 파일.
const claudeGateFile = () => path.join(cacheDir(), 'claude-gate.json');

// claude.json 에 없는 차단 필드(손상, 훅이 새로 만든 파일)만 보조 파일 값이 쓰이도록 먼저 펼친다.
// 차단 목록만은 두 파일을 합친다.
function withClaudeGate(data) {
  const gate = sanitizeCache(readJson(claudeGateFile()));
  const sigs = blockedSigs(gate, data);
  return { ...gate, ...data, ...(sigs.length ? { unsupportedCli: true, unsupportedCliSigs: sigs, unsupportedCliSig: null } : {}) };
}

// patch 가 있으면 기존 내용에 합쳐 기록하고(429·시간 초과가 구버전 차단을 지우지 않게) null 이면 지운다.
// 보조 파일이라 실패해도 본 흐름을 막지 않는다.
function saveClaudeGate(patch) {
  try {
    if (patch) writeJsonAtomic(claudeGateFile(), { ...sanitizeCache(readJson(claudeGateFile())), ...patch }, { mode: 0o600 });
    else fs.rmSync(claudeGateFile(), { force: true });
  } catch {
    // claude.json 과 이 프로세스의 기억만으로 동작한다
  }
}

// 손상된 캐시에는 claim 을 기록할 수 없으므로 조회 간격·쉬는 시간을 이 프로세스 안에서만 기억한다.
const memoryClaims = new Map();

// 주기가 된 source 만 새로 조회해 캐시 파일을 갱신한다.
//   1) 잠금 안에서 checkedAt 을 확인·기록(claim)하고 claimGen 을 1 올린다 → VS Code 창이 여러 개여도 한 창만 조회한다
//   2) 잠금 밖에서 CLI 조회(Claude 훅이 잠금을 2초만 기다리므로 실행 중에는 잡지 않는다)
//   3) 다시 잠금 안에서 최신 파일을 읽고 기록. 그 사이 다른 프로세스가 더 새 성공 값을 썼으면
//      (fetchedAt 이 더 늦거나, 더 나중에 claim 한 조회(fetchedGen 이 더 큼)의 결과면)
//      늦게 끝난 실패/옛 결과로 덮어쓰지 않는다. 모르는 최상위 필드는 그대로 둔다(providers.rs 와 같음).
//      Claude 는 훅도 같은 파일을 쓰므로 파일 전체가 아니라 창별 관측 시각으로 합친다.
//   손상되었거나 읽지 못한 캐시는 새 값을 얻었을 때만 .corrupt 로 백업하고 바꾼다.
// opts: { force, refreshMs, claudeRefreshMs, claudeCliPoll, bins: { codex, agy, claude },
//         resolveBin(name) — 테스트용 실행 파일 찾기 대체 }
async function refreshSource(source, opts = {}) {
  if (!SOURCES.includes(source)) return false;
  const isClaude = source === 'claude';
  let synced = false;
  if (isClaude) {
    try {
      synced = syncClaudeLocalCache();
    } catch {
      // 보조 값이라 실패해도 CLI 조회를 이어 간다
    }
    if (opts.claudeCliPoll === false && !opts.force) return synced;
  }
  const file = cacheFile(source);
  const lock = lockFile(source);
  const refreshMs = isClaude ? opts.claudeRefreshMs || CLAUDE_REFRESH_MS : opts.refreshMs || 60000;
  const recent = (data, now) => !opts.force && isNum(data.checkedAt) && data.checkedAt > 0 && now >= data.checkedAt && now - data.checkedAt < refreshMs;

  // 버전 확인은 프로세스를 띄우므로 잠금 밖에서 한다(훅은 잠금을 2초만 기다린다).
  let located = null;
  let version = null;
  if (isClaude) {
    const peek = readJsonDetailed(file);
    const seen = (peek.status === 'corrupt_or_error' ? memoryClaims.get(file) : peek.data) || {};
    const gated = withClaudeGate(seen);
    const now = Date.now();
    if (recent(gated, now)) return synced;
    // 429·시간 초과 대기 중에는 프로세스를 하나도 띄우지 않는다. 구버전 대기는 업그레이드를 알아봐야 한다.
    if (!opts.force && backoffWaiting(gated, now) && !unsupportedPause(gated)) return synced;
    located = locateCli(source, opts);
    if (!opts.force && blockedProbeFresh(gated, located.bin, now, refreshMs)) return synced;
    if (located.bin) version = await probeClaudeVersion(located.bin);
  }

  let release = await acquireLock(lock, { timeoutMs: opts.force ? 3000 : 0 });
  if (!release) return synced; // 다른 프로세스가 지금 claim 중
  let startedAt;
  let myGen;
  let replay = false;
  let sig = null; // 이번에 쓰는 claude 실행 파일의 식별값
  try {
    const read = readJsonDetailed(file);
    const corrupt = read.status === 'corrupt_or_error';
    let prev = (corrupt ? memoryClaims.get(file) : read.data) || {};
    if (isClaude) prev = withClaudeGate(prev);
    startedAt = Date.now();
    if (recent(prev, startedAt)) return synced;
    located = located || locateCli(source, opts);
    if (isClaude) {
      sig = located.bin ? binSignature(located.bin, version) : null;
      // 실행 파일이 없으면 실행할 것도 없으므로 notInstalled / invalid_path 를 바로 기록한다.
      const gate = !located.bin && unsupportedPause(prev) ? 'run' : claudeGate(prev, sig, Boolean(opts.force), startedAt);
      if (gate === 'skip') {
        if (!sigListed(blockedSigs(prev), sig)) return synced;
        // 차단된 CLI: 화면의 blocked·미설치 표시를 바로 맞추고, 버전을 확인한 시각을 남긴다.
        const patch = { cliSig: sig, notInstalled: false, versionCheckedAt: startedAt };
        if (corrupt) {
          memoryClaims.set(file, { ...memoryClaims.get(file), ...patch });
          return synced;
        }
        const changed = !read.data || read.data.cliSig !== sig || read.data.notInstalled === true;
        writeJsonAtomic(file, { ...read.data, ...patch });
        return changed || synced;
      }
      replay = gate === 'replay';
    }
    myGen = Math.max(genOf(prev, 'claimGen'), genOf(prev, 'fetchedGen')) + 1;
    const claim = { ...prev, checkedAt: startedAt, claimGen: myGen, ...(isClaude ? { cliSig: sig } : {}) };
    if (corrupt) memoryClaims.set(file, claim);
    else writeJsonAtomic(file, claim);
  } finally {
    release();
  }

  let outcome = located;
  if (replay) {
    outcome = { error: unsupportedCliError() };
  } else if (located.bin) {
    try {
      const providers = await SOURCE_CLI[source].fetch(located.bin, version);
      outcome = { providers, fetchedAt: Date.now() };
    } catch (e) {
      if (classifyError(e) === ERROR_CODES.NOT_INSTALLED) outcome = { notInstalled: true };
      else outcome = { error: e };
    }
  }

  release = await acquireLock(lock, { timeoutMs: 5000 });
  if (!release) throw new UsageError(ERROR_CODES.WRITE_ERROR, `could not lock ${path.basename(lock)} to save results`);
  try {
    const read = readJsonDetailed(file);
    const now = Date.now();
    const known = read.status === 'corrupt_or_error' ? memoryClaims.get(file) : read.data;
    const blocked = isClaude ? blockedSigs(withClaudeGate(known || {})) : [];
    const backoff = isClaude && outcome.error && !replay ? claudeBackoffFields(classifyError(outcome.error), sig, blocked, now) : {};
    if (Object.keys(backoff).length) saveClaudeGate(backoff);
    if (read.status === 'corrupt_or_error') {
      if (!outcome.providers) {
        memoryClaims.set(file, { ...memoryClaims.get(file), checkedAt: now, claimGen: myGen, ...backoff });
        return true; // 읽지 못한 파일은 그대로 둔다
      }
      backupCorrupt(file);
    }
    memoryClaims.delete(file);
    const cur = read.data || {};
    const checkedAt = Math.max(now, typeof cur.checkedAt === 'number' ? cur.checkedAt : 0);
    const curFetched = typeof cur.fetchedAt === 'number' ? cur.fetchedAt : 0;
    const curFetchedGen = genOf(cur, 'fetchedGen');
    const claimGen = Math.max(genOf(cur, 'claimGen'), myGen);
    if (outcome.providers) {
      if (curFetchedGen > myGen) return true; // 더 나중에 claim 한 조회가 먼저 끝났다
      const done = { checkedAt, claimGen, fetchedGen: myGen, error: null, errorCode: null, notInstalled: false };
      if (isClaude) {
        // 성공한 CLI 파일의 기록(다른 '@버전' 포함)만 차단 목록에서 뺀다. 다른 파일의 기록은 남긴다.
        const base = sig && sig.split('@')[0];
        const remaining = blocked.filter((s) => s.split('@')[0] !== base);
        const gate = { unsupportedCli: remaining.length > 0, unsupportedCliSigs: remaining, unsupportedCliSig: null };
        saveClaudeGate(null);
        if (remaining.length) saveClaudeGate(gate);
        const { windows, sampledAt, via } = outcome.providers.claude;
        const merged = mergeClaudeWindows(cur, windows, now, { sourceType: 'cli', sampledAt, approximate: via === 'text' });
        writeJsonAtomic(file, { ...(merged || cur), ...done, ...gate, backoffUntil: null, backoffCode: null });
        return true;
      }
      if (curFetched > outcome.fetchedAt) return true; // 다른 프로세스가 더 늦게 받은 값을 이미 씀
      writeJsonAtomic(file, { ...cur, ...done, fetchedAt: outcome.fetchedAt, providers: outcome.providers });
      return true;
    }
    // 실패/미설치: 조회를 시작한 뒤 다른 프로세스가 성공 값을 썼다면 그대로 둔다.
    // 단, 훅이 값을 썼더라도 자동 조회를 쉬게 하는 표시는 남겨야 토큰 소모·429 가 되풀이되지 않는다.
    if (curFetchedGen > myGen) return true;
    if (curFetched > startedAt) {
      if (Object.keys(backoff).length) writeJsonAtomic(file, { ...cur, checkedAt, ...backoff });
      return true;
    }
    if (outcome.notInstalled) {
      writeJsonAtomic(file, { ...cur, checkedAt, error: null, errorCode: null, notInstalled: true });
    } else {
      const e = outcome.error;
      writeJsonAtomic(file, {
        ...cur,
        checkedAt,
        ...backoff,
        error: shortError((e && e.message) || e),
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
    if (source === 'claude') {
      // 구버전 CLI 차단 중인지(claudeGate 와 같은 기준. 실행 파일 비교는 조회할 때 한다).
      sources[source].blocked = claudeBlocked(withClaudeGate(data), now);
    }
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
  shortError,
  homeDir,
  cacheDir,
  claudeConfigDir,
  claudeConfigFile,
  clientVersion,
  cacheFile,
  lockFile,
  readJson,
  readJsonDetailed,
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
  extraBinDirs,
  childEnv,
  escapeCmdArgument,
  escapeCmdCommand,
  buildWindowsCmdLine,
  spawnSpec,
  parseCodex,
  parseAgy,
  fetchCodex,
  fetchAgy,
  fetchClaude,
  extractClaudeLocalUsage,
  readClaudeLocalUsage,
  parseClaudeUsageText,
  mergeClaude,
  updateClaudeCache,
  syncClaudeLocalCache,
  refreshSource,
  normalizeWindow,
  loadAll,
};
